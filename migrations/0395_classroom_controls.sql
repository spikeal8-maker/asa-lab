-- Ordinary access is selected by a teacher. Old classes with independently
-- configured policies keep them on upgrade until the teacher opts in.
ALTER TABLE public.classrooms ADD COLUMN standard_student_access boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.classroom_new_access_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' OR OLD.safe_mode_default IS DISTINCT FROM NEW.safe_mode_default THEN
   NEW.standard_student_access := NOT NEW.safe_mode_default;
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.classroom_new_access_mode() FROM PUBLIC,asalab_app;
CREATE TRIGGER classroom_new_access_mode BEFORE INSERT OR UPDATE OF safe_mode_default
 ON public.classrooms FOR EACH ROW EXECUTE FUNCTION public.classroom_new_access_mode();

CREATE FUNCTION public.classroom_standard_access(p_class uuid,p_seat uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.classrooms c JOIN public.classroom_student_seats s
   ON (s.tenant_id,s.classroom_id)=(c.tenant_id,c.id)
  WHERE c.id=p_class AND c.status='active' AND s.id=p_seat AND s.status='active'
   AND c.standard_student_access AND NOT c.safe_mode_default AND NOT s.safe_mode);
$$;
REVOKE ALL ON FUNCTION public.classroom_standard_access(uuid,uuid) FROM PUBLIC,asalab_app;

-- Class-level toggle preserves individual protection by default. Batch removal
-- is a distinct, explicit, atomic operation. Never reactivate a suspended seat,
-- reset personal grants, or undo a publication revocation.
CREATE FUNCTION public.classroom_manage_protection(p_account uuid,p_class uuid,p_safe boolean,p_reset boolean)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_access record; changed integer := 0;
BEGIN
 IF p_safe IS NULL OR p_reset IS NULL OR (p_reset AND p_safe) THEN RETURN false; END IF;
 SELECT a.* INTO v_access FROM public.classroom_teacher_access(p_account,p_class) a
 JOIN public.classrooms c ON c.tenant_id=a.tenant_id AND c.id=p_class
 WHERE a.user_id IS NOT NULL AND c.status='active' FOR UPDATE OF c;
 IF NOT FOUND THEN RETURN false; END IF;
 IF public.classroom_management_update_policy(p_account,p_class,p_safe) IS NOT TRUE THEN RETURN false; END IF;
 UPDATE public.classrooms SET standard_student_access=NOT p_safe
 WHERE tenant_id=v_access.tenant_id AND id=p_class AND standard_student_access IS DISTINCT FROM (NOT p_safe);
 IF p_reset THEN
   UPDATE public.classroom_student_seats SET safe_mode=false,updated_at=now()
    WHERE tenant_id=v_access.tenant_id AND classroom_id=p_class AND status IN ('issued','active') AND safe_mode;
   GET DIAGNOSTICS changed=ROW_COUNT;
   INSERT INTO public.audit_events(tenant_id,actor_user_id,entity_type,entity_id,action,payload_json)
    VALUES(v_access.tenant_id,v_access.user_id,'classroom',p_class,'classroom.student_protection_reset',
      jsonb_build_object('count',changed,'teacherRole',v_access.teacher_role));
 END IF;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.classroom_manage_protection(uuid,uuid,boolean,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_manage_protection(uuid,uuid,boolean,boolean) TO asalab_app;

-- Do not advertise ordinary access on a migrated class until a teacher has
-- chosen it. No participant, school or personal information leaves this query.
CREATE FUNCTION public.classroom_legacy_protection(p_account uuid,p_class uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.classrooms c
  JOIN public.classroom_teacher_access(p_account,p_class) a ON a.tenant_id=c.tenant_id
  WHERE c.id=p_class AND NOT c.safe_mode_default AND NOT c.standard_student_access);
$$;
REVOKE ALL ON FUNCTION public.classroom_legacy_protection(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_legacy_protection(uuid,uuid) TO asalab_app;

-- Weights are multipliers. Existing selections keep equal weights. The same
-- SQL score drives the roster, class mean, game access and project controls.
CREATE FUNCTION public.classroom_valid_factor_weights(w jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(w) IS DISTINCT FROM 'object' THEN false ELSE
   w ?& ARRAY['projects','logins','days','time','grades']
   AND w-ARRAY['projects','logins','days','time','grades']='{}'::jsonb
   AND NOT EXISTS(SELECT 1 FROM jsonb_each(w) x
      WHERE jsonb_typeof(x.value)<>'number' OR x.value::text !~ '^([1-9]|10)$') END;
$$;
REVOKE ALL ON FUNCTION public.classroom_valid_factor_weights(jsonb) FROM PUBLIC,asalab_app;
ALTER TABLE public.classroom_participant_settings ADD COLUMN weights jsonb NOT NULL
 DEFAULT '{"projects":1,"logins":1,"days":1,"time":1,"grades":1}'
 CHECK(public.classroom_valid_factor_weights(weights));

CREATE OR REPLACE FUNCTION public.classroom_participant_settings_json(p_class uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE((SELECT jsonb_build_object('periodDays',period_days,'factors',factors,'weights',weights,'revision',revision)
 FROM public.classroom_participant_settings WHERE classroom_id=p_class),
 '{"periodDays":30,"factors":{"projects":true,"logins":false,"days":true,"time":false,"grades":true},
   "weights":{"projects":1,"logins":1,"days":1,"time":1,"grades":1},"revision":0}'::jsonb);
$$;

-- Preserve the audited/idempotent handler, manual and course scoring, CAD
-- conversion deduplication and function-local JIT settings from prior releases.
DO $rating$
DECLARE target regprocedure; original text; revised text; definition text;
BEGIN
 FOR target,original,revised IN VALUES
 ('public.classroom_participant_write(uuid,uuid,varchar,jsonb)'::regprocedure,
  $old$IF p_input-ARRAY['requestId','expectedRevision','periodDays','factors']$old$,
  $new$IF p_input ? 'weights' AND NOT public.classroom_valid_factor_weights(p_input->'weights') THEN RETURN '{"error":"invalid_settings"}'; END IF;
 IF p_input-ARRAY['requestId','expectedRevision','periodDays','factors','weights']$new$),
 ('public.classroom_participant_write(uuid,uuid,varchar,jsonb)'::regprocedure,
  $old$INSERT INTO public.classroom_participant_settings(classroom_id,period_days,factors,revision)
 VALUES(p_class,(p_input->>'periodDays')::integer,p_input->'factors',1)
 ON CONFLICT(classroom_id) DO UPDATE SET period_days=excluded.period_days,factors=excluded.factors,revision=classroom_participant_settings.revision+1;$old$,
  $new$INSERT INTO public.classroom_participant_settings(classroom_id,period_days,factors,weights,revision)
 VALUES(p_class,(p_input->>'periodDays')::integer,p_input->'factors',COALESCE(p_input->'weights',v_settings->'weights'),1)
 ON CONFLICT(classroom_id) DO UPDATE SET period_days=excluded.period_days,factors=excluded.factors,
 weights=excluded.weights,revision=classroom_participant_settings.revision+1;$new$),
 ('public.classroom_participant_metrics(uuid)'::regprocedure,
  $old$p.module_key IN('three-d','electronics','blocks','cad')$old$,
  $new$p.module_key IN('three-d','electronics','blocks','cad','robotics')$new$),
 ('public.classroom_participant_metrics(uuid)'::regprocedure,
  $old$logins AS(SELECT i.seat_id,count(DISTINCT (e.occurred_at AT TIME ZONE 'UTC')::date) days
 FROM identities i JOIN public.product_analytics_events e ON e.principal_id=i.principal_id CROSS JOIN period
 WHERE e.outcome='succeeded' AND e.event_type IN('auth.login','auth.max','auth.class_join') AND e.occurred_at>=period.since AND e.occurred_at<=now() GROUP BY i.seat_id)$old$,
  $new$login_events AS(
   SELECT i.seat_id,e.occurred_at FROM identities i
   JOIN public.product_analytics_events e ON e.principal_id=i.principal_id CROSS JOIN period
   WHERE e.outcome='succeeded' AND e.event_type IN('auth.login','auth.max','auth.telegram','auth.class_join')
    AND e.occurred_at BETWEEN period.since AND now()
   UNION ALL
   SELECT s.id,l.created_at FROM seats s JOIN public.classroom_student_sessions l ON l.seat_id=s.id CROSS JOIN period
   WHERE l.created_at BETWEEN greatest(s.created_at,period.since) AND now()
 ),
 logins AS(SELECT seat_id,count(DISTINCT (occurred_at AT TIME ZONE 'UTC')::date) days FROM login_events GROUP BY seat_id)$new$),
 ('public.classroom_participant_metrics(uuid)'::regprocedure,
  $old$round(avg((factors->>enabled.key)::numeric),2)$old$,
  $new$round(sum((factors->>enabled.key)::numeric*(settings->'weights'->>enabled.key)::numeric)
   /nullif(sum((settings->'weights'->>enabled.key)::numeric),0),2)$new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF cardinality(string_to_array(definition,original))<>2 THEN RAISE EXCEPTION 'Unexpected rating logic in %',target; END IF;
  EXECUTE replace(definition,original,revised);
 END LOOP;
END;
$rating$;

-- Independent limits for copying public work and posting comments.
-- NULL is unrestricted only when the corresponding permission is on.
ALTER TABLE public.classroom_project_policies
 ADD COLUMN download_min_rating smallint CHECK(download_min_rating IS NULL OR download_min_rating BETWEEN 0 AND 100 AND download),
 ADD COLUMN comments_min_rating smallint CHECK(comments_min_rating IS NULL OR comments_min_rating BETWEEN 0 AND 100 AND comments);

-- Keep the teacher/Seat ACL, class lock, version check, audit and overrides
-- in the same statement. An older client cannot clear a limit by omission.
DO $policy$
DECLARE target regprocedure; original text; revised text; definition text;
BEGIN
 FOR target,original,revised IN VALUES
 ('public.classroom_project_policy_read(uuid,uuid,uuid,uuid)'::regprocedure,
  $old$'publish',COALESCE(p.publish,false)$old$,
  $new$'publish',COALESCE(p.publish,c.standard_student_access AND NOT c.safe_mode_default)$new$),
 ('public.classroom_project_policy_read(uuid,uuid,uuid,uuid)'::regprocedure,
  $old$'comments',COALESCE(p.comments,false),'version',COALESCE(p.version,0)) INTO result$old$,
  $new$'comments',COALESCE(p.comments,false),'version',COALESCE(p.version,0))
 ||jsonb_strip_nulls(jsonb_build_object('downloadMinRating',p.download_min_rating,
   'commentsMinRating',p.comments_min_rating)) INTO result$new$),
 ('public.classroom_project_policy_write(uuid,uuid,uuid,uuid,jsonb,text)'::regprocedure,
  $old$IF p_input-ARRAY['publish','download','comments','expectedVersion']$old$,
  $new$IF EXISTS (
   SELECT 1 FROM unnest(ARRAY['download','comments']) action(key)
   CROSS JOIN LATERAL (SELECT p_input->(action.key||'MinRating') AS rating) limits
   WHERE rating IS NOT NULL AND rating<>'null'::jsonb AND
     (p_input->action.key IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(rating)<>'number'
      OR rating::text !~ '^(0|[1-9][0-9]?|100)$')
 ) THEN RETURN '{"error":"invalid_policy"}'; END IF;
 IF p_input-ARRAY['publish','download','comments','downloadMinRating','commentsMinRating','expectedVersion']$new$),
 ('public.classroom_project_policy_write(uuid,uuid,uuid,uuid,jsonb,text)'::regprocedure,
  $old$INSERT INTO public.classroom_project_policies(classroom_id,tenant_id) VALUES(p_class,p_tenant) ON CONFLICT DO NOTHING;$old$,
  $new$INSERT INTO public.classroom_project_policies(classroom_id,tenant_id,publish)
 VALUES(p_class,p_tenant,COALESCE((v_before->>'publish')::boolean,false)) ON CONFLICT DO NOTHING;$new$),
 ('public.classroom_project_policy_write(uuid,uuid,uuid,uuid,jsonb,text)'::regprocedure,
  $old$SET publish=(p_input->>'publish')::boolean,download=(p_input->>'download')::boolean,$old$,
  $new$SET publish=(p_input->>'publish')::boolean,download=(p_input->>'download')::boolean,
 download_min_rating=CASE WHEN NOT (p_input->>'download')::boolean THEN NULL
   WHEN p_input ? 'downloadMinRating' THEN (p_input->>'downloadMinRating')::smallint ELSE download_min_rating END,
 comments_min_rating=CASE WHEN p_input->'comments'='false'::jsonb THEN NULL
   WHEN p_input ? 'commentsMinRating' THEN (p_input->>'commentsMinRating')::smallint ELSE comments_min_rating END,
 $new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF cardinality(string_to_array(definition,original))<>2 THEN RAISE EXCEPTION 'Unexpected project permissions in %',target; END IF;
  EXECUTE replace(definition,original,revised);
 END LOOP;
END;
$policy$;

-- Resolve only the requested action. A missing/disabled score is not a zero.
-- Publishing still goes through review and the independent Safe Mode guards.
CREATE FUNCTION public.classroom_project_permission(p_class uuid,p_seat uuid,p_action text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE exception_key text; allowed boolean; cutoff smallint; score numeric;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('publish','download','comments') THEN RETURN false; END IF;
 SELECT CASE p_action WHEN 'publish' THEN o.publish WHEN 'download' THEN o.download ELSE o.comments END,
        CASE p_action WHEN 'publish' THEN p.publish WHEN 'download' THEN p.download ELSE p.comments END,
        CASE p_action WHEN 'download' THEN p.download_min_rating WHEN 'comments' THEN p.comments_min_rating END
 INTO exception_key,allowed,cutoff
 FROM public.classroom_student_seats s
 JOIN public.classrooms c ON c.id=s.classroom_id AND c.tenant_id=s.tenant_id AND c.status='active'
 LEFT JOIN public.classroom_project_policies p ON p.classroom_id=c.id AND p.tenant_id=c.tenant_id
 LEFT JOIN public.classroom_project_seat_overrides o ON o.seat_id=s.id AND o.tenant_id=c.tenant_id AND o.classroom_id=c.id
 WHERE s.id=p_seat AND s.classroom_id=p_class AND s.status='active';
 IF NOT FOUND OR exception_key='deny' THEN RETURN false; END IF;
 IF exception_key='allow' THEN RETURN true; END IF;
 IF (p_action<>'publish' OR allowed IS NULL) AND public.classroom_standard_access(p_class,p_seat) THEN RETURN true; END IF;
 IF allowed IS NOT TRUE THEN RETURN false; END IF;
 IF cutoff IS NULL THEN RETURN true; END IF;
 SELECT (item->>'score')::numeric INTO score FROM public.classroom_participant_metrics(p_class)
 WHERE item->>'seatId'=p_seat::text;
 RETURN COALESCE(score>=cutoff,false);
END;
$$;
REVOKE ALL ON FUNCTION public.classroom_project_permission(uuid,uuid,text) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION public.project_distribution_allowed(p_project uuid,p_action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.projects p JOIN public.principals actor ON actor.id=p.owner_principal_id
 LEFT JOIN public.classroom_student_seats seat ON seat.id=actor.seat_id AND seat.tenant_id=p.tenant_id
 WHERE p.id=p_project AND p_action IN ('publish','download') AND public.project_publication_policy_reason(p.id) IS NULL
 AND (actor.kind='account' OR (actor.kind='student_seat' AND
  public.classroom_project_permission(seat.classroom_id,seat.id,p_action))));
$$;

CREATE OR REPLACE FUNCTION public.classroom_project_admission_lock(p_actor uuid,p_tenant uuid,p_class uuid,p_seat uuid,p_hash varchar)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF public.project_distribution_identity_lock(p_actor,p_tenant,p_class,p_seat,p_hash) IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object(
   'publish',public.classroom_project_permission(p_class,p_seat,'publish'),
   'download',public.classroom_project_permission(p_class,p_seat,'download'),
   'version',COALESCE((SELECT version FROM public.classroom_project_policies
     WHERE classroom_id=p_class AND tenant_id=p_tenant),0));
END;
$$;

CREATE OR REPLACE FUNCTION public.publication_comment_allowed(p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.principals a JOIN public.accounts account ON account.id=a.account_id
 WHERE a.id=p_actor AND a.kind='account' AND account.status='active') OR EXISTS(
 SELECT 1 FROM public.principals a JOIN public.classroom_student_seats seat ON seat.id=a.seat_id
 WHERE a.id=p_actor AND a.kind='student_seat'
 AND public.project_publication_seat_active(p_actor,seat.tenant_id,seat.classroom_id)
 AND public.classroom_project_permission(seat.classroom_id,seat.id,'comments'));
$$;

CREATE OR REPLACE FUNCTION public.publication_comment_state(p_actor uuid,p_publication uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH state AS MATERIALIZED (
  SELECT s.*,
   CASE WHEN s.comments_enabled AND s.comments_admin_enabled AND p_actor IS NOT NULL
    THEN public.publication_comment_allowed(p_actor) ELSE false END allowed
  FROM public.project_publication_state s WHERE s.id=p_publication
 )
 SELECT jsonb_build_object('authenticated',p_actor IS NOT NULL,'enabled',s.comments_enabled,'adminEnabled',s.comments_admin_enabled,
 'version',s.comments_version,'revisionId',s.current_revision_id,'canManage',COALESCE(s.owner_principal_id=p_actor,false),
 'canPin',COALESCE(s.owner_principal_id=p_actor,false) OR public.admin_authorized_role(p_actor,'platform',NULL) IS NOT DISTINCT FROM 'platform_admin',
 'canComment',s.allowed,'reason',CASE WHEN NOT s.comments_enabled OR NOT s.comments_admin_enabled THEN 'closed'
 WHEN p_actor IS NULL THEN 'sign_in' WHEN NOT s.allowed THEN 'permission' ELSE NULL END) FROM state s;
$$;

-- Respect read-only archives. Exclude inactive links before evaluating a
-- deadline or looking up the current notification recipient.
DO $reminders$
DECLARE target regprocedure; original text; revised text; definition text;
BEGIN
 FOR target,original,revised IN VALUES
 ('public.learning_class_reminders(uuid,uuid,integer,boolean,boolean)'::regprocedure,
  $old$IF p_expected IS NOT NULL THEN$old$,
  $new$IF p_expected IS NOT NULL THEN
   IF v_class.status<>'active' THEN RETURN NULL; END IF;$new$),
 ('public.learning_notification_sweep()'::regprocedure,
  $old$link.learner_identity_id=part.learner_identity_id AND link.status='active' AND link.link_kind='student_seat'$old$,
  $new$link.learner_identity_id=part.learner_identity_id AND link.status='active' AND link.disabled_at IS NULL
    AND link.link_kind='student_seat' AND link.tenant_id=classroom.tenant_id AND link.school_id=classroom.school_id
   JOIN public.learner_identities identity ON identity.id=link.learner_identity_id AND identity.state='active'$new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF cardinality(string_to_array(definition,original))<>2 THEN RAISE EXCEPTION 'Unexpected reminder logic in %',target; END IF;
  EXECUTE replace(definition,original,revised);
 END LOOP;
END;
$reminders$;

-- Hosted CAD is a Project Core editor too. Retain the identity, document,
-- project-access and session checks from 0205, 0305, 0307 and 0394.
ALTER TABLE public.product_analytics_events
  DROP CONSTRAINT product_analytics_events_module_key_check,
  ADD CONSTRAINT product_analytics_events_module_key_check
  CHECK (module_key IS NULL OR module_key IN ('electronics','three-d','chess','checkers','blocks','robotics','cad'));
ALTER TABLE public.product_module_sessions
  DROP CONSTRAINT product_module_sessions_module_key_check,
  ADD CONSTRAINT product_module_sessions_module_key_check
  CHECK (module_key IN ('electronics','three-d','chess','checkers','blocks','robotics','cad'));

DO $editor_metrics$
DECLARE
  target regprocedure;
  definition text;
  expanded text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.analytics_record_event(character varying,uuid,uuid,uuid,uuid,character varying,character varying,character varying,character varying,uuid,inet,character varying)'::regprocedure,
    'public.analytics_start_module_session(uuid,character varying,uuid,uuid,uuid,uuid,character varying,uuid,inet,character varying,character varying)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(target);
    expanded := replace(definition,
      $old$'electronics', 'three-d', 'chess', 'checkers', 'blocks', 'robotics'$old$,
      $new$'electronics', 'three-d', 'chess', 'checkers', 'blocks', 'robotics', 'cad'$new$);
    IF definition = expanded THEN RAISE EXCEPTION 'Unexpected module allowlist in %',target; END IF;
    EXECUTE expanded;
  END LOOP;

  definition := pg_get_functiondef('public.analytics_ingest_v2(uuid,character varying,uuid,uuid,uuid,uuid,uuid,character varying,jsonb,jsonb,timestamp with time zone)'::regprocedure);
  expanded := replace(definition,
    $old$'electronics','three-d','chess','checkers','blocks','robotics'$old$,
    $new$'electronics','three-d','chess','checkers','blocks','robotics','cad'$new$);
  IF definition = expanded THEN RAISE EXCEPTION 'Unexpected V2 module allowlist'; END IF;
  definition := expanded;
  expanded := replace(definition,
    $old$'editor.blocks','editor.robotics','games'$old$,
    $new$'editor.blocks','editor.robotics','editor.cad','games'$new$);
  IF definition = expanded THEN RAISE EXCEPTION 'Unexpected V2 route allowlist'; END IF;
  EXECUTE expanded;

  definition := pg_get_functiondef('public.record_project_editor_open(uuid,uuid,uuid)'::regprocedure);
  expanded := replace(definition,
    $old$p.module_key IN ('electronics','three-d','blocks','robotics')$old$,
    $new$p.module_key IN ('electronics','three-d','blocks','robotics','cad')$new$);
  IF definition = expanded THEN RAISE EXCEPTION 'Unexpected project editor allowlist'; END IF;
  EXECUTE expanded;

  -- CRM project cards share the same deduplicated receipts and interval union
  -- as all classroom surfaces. Game sessions retain their own legacy semantics.
  definition := pg_get_functiondef('public.project_card_usage(uuid,uuid,uuid)'::regprocedure);
  expanded := replace(definition,
    $old$SELECT jsonb_build_object(
    'openCount', (SELECT NULLIF(count(*), 0) FROM sessions),$old$,
    $new$SELECT CASE WHEN EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id=p_project AND p.tenant_id=p_tenant AND p.owner_principal_id=p_owner
        AND p.module_key IN ('electronics','three-d','blocks','robotics','cad')
    ) THEN public.classroom_project_usage(p_project,p_tenant,p_owner)
    ELSE jsonb_build_object(
    'openCount', (SELECT NULLIF(count(*), 0) FROM sessions),$new$);
  IF definition = expanded THEN RAISE EXCEPTION 'Unexpected project card usage'; END IF;
  definition := expanded;
  expanded := replace(definition,
    $old$FROM active CROSS JOIN LATERAL unnest(active.segments) segment)
  );$old$,
    $new$FROM active CROSS JOIN LATERAL unnest(active.segments) segment)
  ) END;$new$);
  IF definition = expanded THEN RAISE EXCEPTION 'Unexpected project card time projection'; END IF;
  EXECUTE expanded;
END;
$editor_metrics$;

-- A classroom may narrow access for any of the four games. Omission means
-- inheritance, never an exception to a class-wide deny or an individual ban.
ALTER TABLE public.classroom_games_policies
  ADD COLUMN game_rules jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE FUNCTION public.classroom_game_rules_valid(rules jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE rule jsonb;
BEGIN
  IF jsonb_typeof(rules) IS DISTINCT FROM 'object'
    OR rules-ARRAY['chess','checkers','schulte','memory'] <> '{}'::jsonb THEN RETURN false; END IF;
  FOR rule IN SELECT value FROM jsonb_each(rules) LOOP
    IF jsonb_typeof(rule) IS DISTINCT FROM 'object'
      OR rule-ARRAY['mode','threshold'] <> '{}'::jsonb THEN RETURN false; END IF;
    IF rule->>'mode'='deny' THEN
      IF rule->'threshold' IS DISTINCT FROM 'null'::jsonb THEN RETURN false; END IF;
    ELSIF rule->>'mode'='rating_threshold' THEN
      IF jsonb_typeof(rule->'threshold') IS DISTINCT FROM 'number'
        OR (rule->>'threshold')::numeric NOT BETWEEN 0 AND 100 THEN RETURN false; END IF;
    ELSE RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.classroom_game_rules_valid(jsonb) FROM PUBLIC,asalab_app;
ALTER TABLE public.classroom_games_policies
  ADD CONSTRAINT classroom_game_rules_valid CHECK(public.classroom_game_rules_valid(game_rules));

-- Retain the original ACL, row locks, class-wide compare-and-swap and audit.
-- Older clients that omit gameRules must not erase a teacher's restrictions.
DO $policy$
DECLARE definition text;
BEGIN
  definition:=pg_get_functiondef('public.classroom_games_policy_read(uuid,uuid,uuid,uuid)'::regprocedure);
  IF strpos(definition,'COALESCE(p.version,0)) INTO result')=0 THEN RAISE EXCEPTION 'games_policy_read_changed'; END IF;
  EXECUTE replace(definition,'COALESCE(p.version,0)) INTO result',
    $read$COALESCE(p.version,0)) ||
     CASE WHEN p.game_rules <> '{}' THEN jsonb_build_object('gameRules',p.game_rules) ELSE '{}'::jsonb END INTO result$read$);
  definition:=pg_get_functiondef('public.classroom_games_policy_write(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure);
  IF strpos(definition,$a$p_input-ARRAY['mode','threshold','expectedVersion']$a$)=0
    OR strpos(definition,'threshold=v_threshold,')=0 THEN RAISE EXCEPTION 'games_policy_write_changed'; END IF;
  definition:=replace(definition,$a$p_input-ARRAY['mode','threshold','expectedVersion']$a$,
    $b$(p_input ? 'gameRules' AND NOT public.classroom_game_rules_valid(p_input->'gameRules'))
     OR p_input-ARRAY['mode','threshold','expectedVersion','gameRules']$b$);
  EXECUTE replace(definition,'threshold=v_threshold,',
    $write$threshold=v_threshold,game_rules=coalesce(p_input->'gameRules',game_rules),$write$);
END $policy$;

-- Reuse one evaluator input for the selected Seat, the teacher's preview and
-- multiplayer. No score, Seat identity or roster is exposed to the player.
CREATE FUNCTION public.classroom_game_snapshot(p_class uuid,p_seat uuid,p_game text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mode_key text; cutoff numeric; policy_state text; exception_key text;
  rules jsonb; rule jsonb; score numeric;
BEGIN
  SELECT coalesce(p.mode,'allow'),p.threshold,coalesce(p.state,'active'),
         coalesce(o.override,'inherit'),coalesce(p.game_rules,'{}')
    INTO mode_key,cutoff,policy_state,exception_key,rules
    FROM public.classroom_student_seats s
    LEFT JOIN public.classroom_games_policies p ON p.classroom_id=s.classroom_id AND p.tenant_id=s.tenant_id
    LEFT JOIN public.classroom_games_seat_overrides o ON o.seat_id=s.id AND o.tenant_id=s.tenant_id AND o.classroom_id=s.classroom_id
   WHERE s.id=p_seat AND s.classroom_id=p_class;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF (mode_key<>'allow' OR rules<>'{}') AND public.classroom_standard_access(p_class,p_seat) THEN
    mode_key:='allow'; cutoff:=NULL; rules:='{}';
  END IF;
  IF p_game IS NOT NULL THEN
    rule:=rules->p_game;
    IF rule->>'mode'='deny' THEN mode_key:='deny'; cutoff:=NULL;
    ELSIF mode_key<>'deny' AND rule->>'mode'='rating_threshold' THEN
      mode_key:='rating_threshold'; cutoff:=greatest(cutoff,(rule->>'threshold')::numeric);
    END IF;
    rules:='{}';
  END IF;
  IF policy_state='active' AND exception_key='inherit' AND mode_key<>'deny'
    AND (mode_key='rating_threshold' OR EXISTS (
      SELECT 1 FROM jsonb_each(rules) r WHERE r.value->>'mode'='rating_threshold'
    )) THEN
    SELECT (metric.item->>'score')::numeric INTO score
      FROM public.classroom_participant_metrics(p_class) metric WHERE metric.item->>'seatId'=p_seat::text;
  END IF;
  RETURN jsonb_build_object('eligible',true,'state',policy_state,'mode',mode_key,
    'threshold',cutoff,'override',exception_key,'rating',score) ||
    CASE WHEN rules<>'{}' THEN jsonb_build_object('gameRules',rules) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION public.classroom_game_snapshot(uuid,uuid,text) FROM PUBLIC,asalab_app;

-- Keep the trusted session, credential, link and exact-class authorization
-- checks from 0222/0223 before fetching rules or scores. Locking callers still
-- invoke the original public entry points.
DO $decisions$
DECLARE definition text; start_at int; stop_at int;
BEGIN
  definition:=pg_get_functiondef('public.classroom_games_admission_snapshot(uuid,uuid,uuid,uuid,varchar)'::regprocedure);
  start_at:=strpos(definition,' SELECT COALESCE(p.mode');
  stop_at:=strpos(definition,E'\nEND;');
  IF start_at=0 OR start_at>=stop_at THEN RAISE EXCEPTION 'games_admission_snapshot_changed'; END IF;
  EXECUTE left(definition,start_at-1)||' RETURN public.classroom_game_snapshot(p_class,p_seat);'||substr(definition,stop_at);
  definition:=pg_get_functiondef('public.classroom_games_teacher_seat_snapshot(uuid,uuid,uuid,uuid)'::regprocedure);
  start_at:=strpos(definition,' IF eligible AND policy');
  stop_at:=strpos(definition,E'\nEND;');
  IF start_at=0 OR start_at>=stop_at THEN RAISE EXCEPTION 'games_teacher_snapshot_changed'; END IF;
  EXECUTE left(definition,start_at-1)||$preview$
  IF NOT eligible THEN RETURN policy||jsonb_build_object('eligible',false,'rating',null); END IF;
  RETURN public.classroom_game_snapshot(p_class,p_seat);$preview$||substr(definition,stop_at);
END $decisions$;

-- Keep linked-account restrictions, network circles and membership revocation
-- from 0383. Bind a discipline to each operation on the server, including
-- both peers of invitations, matches and rankings.
CREATE FUNCTION games.access_for(p_game text,p_player uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_rules jsonb:='[]'; v_affiliations jsonb:='[]'; v_bindings jsonb:='[]'; v_marks jsonb:='[]'; v_revision bigint; v_seat record; v_policy record; v_access jsonb; v_offline boolean; v_allowed boolean:=true; v_found boolean:=false;
BEGIN
 p_player:=games.canonical(p_player);
 IF p_player IS NULL OR p_game IS NULL OR p_game NOT IN ('chess','checkers','schulte','memory') THEN RETURN jsonb_build_object('allowed',false,'reason','access_unavailable'); END IF;
 IF EXISTS(SELECT 1 FROM games.player_sources src JOIN public.accounts a ON a.id=src.source_id AND a.status='active' WHERE src.source_kind='account' AND src.player_id IN(SELECT games.lineage(p_player))) THEN v_found:=true; END IF;
 -- Shared locks serialize teacher policy changes with admitted network operations.
 PERFORM 1 FROM public.classrooms c WHERE c.id IN(SELECT s.classroom_id FROM public.classroom_student_seats s WHERE s.id IN(SELECT games.pupil_seats(p_player))) ORDER BY c.id FOR SHARE;
 FOR v_seat IN SELECT s.*,c.school_id FROM public.classroom_student_seats s JOIN public.classrooms c ON c.id=s.classroom_id WHERE s.id IN(SELECT games.pupil_seats(p_player)) ORDER BY s.id LOOP
 v_found:=true;
 SELECT COALESCE(n.enabled,false) enabled,COALESCE(n.scope,'classroom') scope,COALESCE(n.version,0) network_version
 INTO v_policy FROM public.classrooms c LEFT JOIN games.classroom_network_policies n ON n.classroom_id=c.id WHERE c.id=v_seat.classroom_id;
 v_access:=public.classroom_game_snapshot(v_seat.classroom_id,v_seat.id,p_game);
 v_offline:=v_access->>'state'='active' AND (v_access->>'override'='allow'
   OR (v_access->>'override'='inherit' AND (v_access->>'mode'='allow'
     OR (v_access->>'mode'='rating_threshold' AND (v_access->>'rating')::numeric>=(v_access->>'threshold')::numeric))));
 v_allowed:=v_allowed AND v_seat.status='active' AND COALESCE(v_offline,false) AND v_policy.enabled
 AND EXISTS(SELECT 1 FROM public.learner_identity_links sl JOIN public.learner_identities learner ON learner.id=sl.learner_identity_id AND learner.state='active' AND learner.tenant_id=v_seat.tenant_id AND learner.school_id=v_seat.school_id WHERE sl.seat_id=v_seat.id AND sl.link_kind='student_seat' AND sl.status='active' AND sl.disabled_at IS NULL AND sl.tenant_id=v_seat.tenant_id AND sl.school_id=v_seat.school_id);
 v_rules:=v_rules||jsonb_build_array(jsonb_build_object('seatId',v_seat.id,'classroomId',v_seat.classroom_id,'schoolId',v_seat.school_id,'scope',v_policy.scope));
 v_affiliations:=v_affiliations||jsonb_build_array(jsonb_build_object('tenantId',v_seat.tenant_id,'classroomId',v_seat.classroom_id,'schoolId',v_seat.school_id));
 v_bindings:=v_bindings||jsonb_build_array(v_seat.id);
 SELECT COALESCE(max(e.id),0) INTO v_revision FROM public.audit_events e WHERE
 (e.entity_id=v_seat.classroom_id AND (e.action IN('classroom.games.class','classroom.games.revoke') OR (e.action='classroom.games.seat' AND e.payload_json->>'seatId'=v_seat.id::text) OR (e.action='classroom.status_changed' AND e.payload_json->>'status'<>'active')))
 OR (e.entity_id=v_seat.id AND (e.action='classroom.student_seat_removed' OR (e.action='classroom.student_seat_updated' AND e.payload_json->>'status'<>'active')));
 v_marks:=v_marks||jsonb_build_array(jsonb_build_object('seatId',v_seat.id,'networkVersion',v_policy.network_version,'accessRevision',v_revision));
 END LOOP;
 -- Educators can play within their verified classes as well as platform-wide.
 -- Materialize only eligible pairs before invoking the full access predicate.
 FOR v_seat IN
   WITH candidates AS MATERIALIZED (
     SELECT DISTINCT actor.id AS principal_id,c.id AS classroom_id,c.school_id,c.tenant_id
     FROM games.player_sources src
     JOIN public.principals actor ON actor.account_id=src.source_id AND actor.kind='account'
     JOIN public.classroom_memberships m ON m.account_id=actor.account_id AND m.member_role IN ('owner','co_teacher')
     JOIN public.classrooms c ON c.id=m.classroom_id AND c.tenant_id=m.tenant_id AND c.status='active'
     WHERE src.source_kind='account' AND src.player_id IN(SELECT games.lineage(p_player))
   )
   SELECT DISTINCT candidate.classroom_id,candidate.school_id,candidate.tenant_id
   FROM candidates candidate
   WHERE public.classroom_games_teacher(candidate.principal_id,candidate.tenant_id,candidate.classroom_id)
 LOOP
 v_affiliations:=v_affiliations||jsonb_build_array(jsonb_build_object('tenantId',v_seat.tenant_id,'classroomId',v_seat.classroom_id,'schoolId',v_seat.school_id));
 END LOOP;
 IF p_player=games.canonical(NULLIF(current_setting('app.game_player_id',true),'')::uuid) AND current_setting('app.games_source_kind',true)='student_seat' AND NOT(v_bindings ? current_setting('app.games_source_id',true)) THEN v_allowed:=false; END IF;
 RETURN jsonb_build_object('allowed',v_found AND v_allowed,'reason',CASE WHEN NOT v_found THEN 'access_unavailable' WHEN NOT v_allowed THEN 'teacher_restricted' ELSE 'allowed' END,'rules',v_rules,'affiliations',v_affiliations,'bindings',v_bindings,'marks',v_marks);
END $$;
REVOKE ALL ON FUNCTION games.access_for(text,uuid) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION games.access(p_player uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT games.access_for('chess',p_player)
$$;
CREATE FUNCTION games.source_active_for(p_game text,p_kind text,p_source uuid,p_player uuid,p_bindings jsonb,p_marks jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_access jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM games.player_sources s WHERE s.source_kind=p_kind AND s.source_id=p_source AND games.canonical(s.player_id)=games.canonical(p_player)) THEN RETURN false; END IF;
 IF p_kind='student_seat' AND NOT EXISTS(SELECT 1 FROM games.pupil_seats(p_player) seat WHERE seat=p_source) THEN RETURN false; END IF;
 IF p_kind='account' AND NOT EXISTS(SELECT 1 FROM public.accounts WHERE id=p_source AND status='active') THEN RETURN false; END IF;
 current_access:=games.access_for(p_game,p_player);
 RETURN COALESCE((current_access->>'allowed')::boolean,false)
    AND COALESCE(current_access->'marks','[]'::jsonb) @> p_marks
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_bindings) old WHERE NOT (current_access->'bindings' ? old));
END $$;
REVOKE ALL ON FUNCTION games.source_active_for(text,text,uuid,uuid,jsonb,jsonb) FROM PUBLIC,asalab_app;
CREATE OR REPLACE FUNCTION games.source_active(p_kind text,p_source uuid,p_player uuid,p_bindings jsonb,p_marks jsonb)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT games.source_active_for('chess',p_kind,p_source,p_player,p_bindings,p_marks)
$$;

CREATE FUNCTION games.training_access(p_game text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; circles jsonb;
BEGIN
  IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
  IF p_game IS NULL OR p_game NOT IN('schulte','memory') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
  a:=games.access_for(p_game,actor);
  SELECT coalesce(jsonb_agg(s),'[]'::jsonb) INTO circles
    FROM unnest(ARRAY['classroom','school','platform']) s WHERE games.chess_scope_allowed(a,s);
  RETURN jsonb_build_object('allowed',a->'allowed','scopes',circles);
END $$;
REVOKE ALL ON FUNCTION games.training_access(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.training_access(text) TO asalab_app;

-- Only replace the access calls of these concrete server routines. The two
-- inboxes can share a transaction, so neither the client nor a session setting
-- chooses the discipline. Preserve the existing signatures, grants and bodies.
DO $bind_games$
DECLARE target regprocedure; original text; revised text; argument text;
BEGIN
  FOR target,argument IN SELECT * FROM (VALUES
    ('games.checkers_check_match_policy(uuid)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_avatar(uuid,text)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_challenge_create(varchar,text,uuid,varchar,uuid,text,integer,integer,text)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_create(varchar,text,uuid,varchar,text,integer,integer,text)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_lobby(text)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_notifications()'::regprocedure,quote_literal('checkers')),
    ('games.checkers_read(text,text,jsonb,integer)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_redeem_context(varchar)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_redeem_context_v1(varchar)'::regprocedure,quote_literal('checkers')),
    ('games.checkers_accept_v1(varchar,text,varchar,uuid,boolean,jsonb)'::regprocedure,quote_literal('checkers')),
    ('games.memory_round(text,uuid,text)'::regprocedure,quote_literal('memory')),
    ('games.schulte_round(text,uuid,int[],int,int)'::regprocedure,quote_literal('schulte')),
    ('games.record_bot_win(text,text,text,int)'::regprocedure,'p_game'),
    ('games.rename_player(text,text)'::regprocedure,'p_game'),
    ('games.match_honors(text,uuid)'::regprocedure,'p_game'),
    ('games.class_board(text,int,int,uuid)'::regprocedure,$discipline$split_part(p_game,'-',1)$discipline$),
    ('games.champions(text,text,int)'::regprocedure,$discipline$split_part(p_game,'-',1)$discipline$)
  ) AS operations(signature,discipline) LOOP
    original:=pg_get_functiondef(target);
    revised:=replace(original,'games.access(','games.access_for('||argument||',');
    revised:=replace(revised,'games.source_active(','games.source_active_for('||argument||',');
    IF revised=original THEN RAISE EXCEPTION 'Missing game permission in %',target; END IF;
    EXECUTE revised;
  END LOOP;
  -- Cross-discipline honours use each ladder's own admission, not the
  -- permission cached while calculating the previous ladder.
  original:=pg_get_functiondef('games.rank_for_circle(text,text,int,int,boolean,uuid)'::regprocedure);
  revised:=replace(original,'a:=games.access(actor);','a:=games.access_for(base_game,actor);');
  revised:=replace(revised,'peer:=games.access(candidate.id);','peer:=games.access_for(sport,candidate.id);');
  revised:=replace(revised,'eligibility->>(candidate.id::text)','eligibility->>(sport||candidate.id::text)');
  revised:=replace(revised,'ARRAY[candidate.id::text],''true''::jsonb','ARRAY[sport||candidate.id::text],''true''::jsonb');
  IF strpos(revised,'games.access(')<>0 OR strpos(revised,'sport||candidate.id::text')=0 THEN
    RAISE EXCEPTION 'games_rank_for_circle_changed';
  END IF;
  EXECUTE revised;
END $bind_games$;

-- An avatar spans all games. The first permitted discipline only identifies
-- the viewer's network circle. Each ladder checks both players independently.
CREATE FUNCTION games.award_access(player uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE discipline text; access_row jsonb;
BEGIN
  FOREACH discipline IN ARRAY ARRAY['chess','checkers','schulte','memory'] LOOP
    access_row:=games.access_for(discipline,player);
    IF (access_row->>'allowed')::boolean THEN
      RETURN access_row||jsonb_build_object('entryGame',discipline);
    END IF;
  END LOOP;
  RETURN '{"allowed":false}';
END $$;
REVOKE ALL ON FUNCTION games.award_access(uuid) FROM PUBLIC,asalab_app;

DO $honors$
DECLARE original text; revised text;
BEGIN
  -- A player allowed to view the checkers board must not see other people's
  -- chess awards there when the viewer's chess access is closed. Keep the
  -- selected class filter in a, since affiliations are discipline-independent.
  original:=pg_get_functiondef('games.rank_for_circle(text,text,int,int,boolean,uuid)'::regprocedure);
  revised:=replace(original,'sport text;', $vars$sport text; visible jsonb:='{}';$vars$);
  revised:=replace(revised,'IF candidate.score=0 OR',
    $gate$IF NOT (visible ? sport) THEN
     visible:=visible||jsonb_build_object(sport, sport=base_game
       OR games.chess_scope_allowed(games.access_for(sport,actor),p_scope));
   END IF;
   IF (visible->>sport)::boolean IS NOT TRUE OR candidate.score=0 OR$gate$);
  IF strpos(revised,'visible ? sport')=0 OR strpos(revised,'visible jsonb')=0 THEN
    RAISE EXCEPTION 'games_rank_visibility_changed';
  END IF;
  EXECUTE revised;

  -- Never read or seed a shared medal map with a viewer-specific selection.
  -- Reuse the ranking history, but evaluate the live top ten for customized
  -- classes, score gates and recent rule removals (including cache grace).
  original:=pg_get_functiondef('games.cached_awards(text,jsonb)'::regprocedure);
  revised:=replace(original,$entry$games.rank_data('chess',$entry$,$entry$games.rank_data(a->>'entryGame',$entry$);
  revised:=replace(revised,'IF bucket IS NULL THEN',
    $cache$IF bucket IS NULL OR EXISTS (
   SELECT 1 FROM jsonb_array_elements(a->'rules') r
   JOIN public.classroom_games_policies policy ON policy.classroom_id=(r->>'classroomId')::uuid
   WHERE policy.game_rules<>'{}' OR policy.mode='rating_threshold'
      OR policy.updated_at>=now()-interval '6 minutes'
 ) THEN$cache$);
  IF strpos(revised,'policy.game_rules')=0 OR strpos(revised,'entryGame')=0 THEN
    RAISE EXCEPTION 'games_cached_awards_changed';
  END IF;
  EXECUTE revised;

  -- The teacher sees current recipients and positions after a class rule
  -- changes, even when the previous platform snapshot is still warm.
  original:=pg_get_functiondef('games.avatar_honors(uuid)'::regprocedure);
  revised:=replace(original,'games.access(','games.award_access(');
  revised:=replace(revised,$entry$games.rank_for_circle('chess',$entry$,$entry$games.rank_for_circle(a->>'entryGame',$entry$);
  revised:=replace(revised,$old$global_awards:=games.cached_awards('platform',a);$old$,
    $new$global_awards:=CASE WHEN p_class IS NULL THEN games.cached_awards('platform',a)
     ELSE games.rank_data(a->>'entryGame','platform',5,30,true) END;
   IF global_awards ? 'error' THEN RETURN global_awards; END IF;$new$);
  IF strpos(revised,'games.award_access(player)')=0 OR strpos(revised,'games.rank_data(')=0
     OR strpos(revised,$entry$games.rank_for_circle(a->>'entryGame'$entry$)=0 THEN
    RAISE EXCEPTION 'games_avatar_honors_changed';
  END IF;
  EXECUTE revised;
END $honors$;
