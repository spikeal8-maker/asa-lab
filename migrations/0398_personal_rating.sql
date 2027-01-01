-- Private earned rating v2. Applying this migration does not scan or award
-- historical work. A verified owner reconciles current evidence on demand.
CREATE TABLE public.personal_rating_entries (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 principal_id uuid NOT NULL REFERENCES public.principals(id),
 source_kind text NOT NULL CHECK (source_kind IN ('projects','publications','reactions','learning','teaching')),
 source_key text NOT NULL,
 source_at timestamptz NOT NULL,
 evidence text NOT NULL,
 rule_version text NOT NULL CHECK (rule_version='v2'),
 delta integer NOT NULL CHECK (delta<>0),
 balance integer NOT NULL CHECK (balance BETWEEN 0 AND 100),
 previous_id bigint UNIQUE REFERENCES public.personal_rating_entries(id),
 reason text NOT NULL CHECK (reason IN ('earned','restored','corrected','withdrawn')),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK ((previous_id IS NULL)=(reason='earned'))
);
CREATE UNIQUE INDEX personal_rating_first_credit ON public.personal_rating_entries
 (principal_id,source_kind,source_key) WHERE previous_id IS NULL;
CREATE INDEX personal_rating_latest_credit ON public.personal_rating_entries
 (principal_id,source_kind,source_key,id DESC);
CREATE INDEX personal_rating_history ON public.personal_rating_entries(principal_id,id DESC);
ALTER TABLE public.personal_rating_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.personal_rating_entries FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.personal_rating_entries FROM PUBLIC,asalab_app;
REVOKE ALL ON SEQUENCE public.personal_rating_entries_id_seq FROM PUBLIC,asalab_app;

-- Cache only the resolver's result ID, never its eligibility, points or access.
-- New revisions, attempt invalidation and teacher choice invalidate the basis.
CREATE TABLE public.personal_rating_selection (
 participation_id uuid PRIMARY KEY REFERENCES public.activity_participations(id) ON DELETE CASCADE,
 basis uuid[] NOT NULL,
 result_id uuid
);
ALTER TABLE public.personal_rating_selection ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.personal_rating_selection FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.personal_rating_selection FROM PUBLIC,asalab_app;

-- Same session binding as 0320 without calculating the summary or class ranks.
CREATE FUNCTION public.personal_rating_authorize(
 p_kind text, p_owner uuid, p_principal uuid, p_token_hash text
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_modern boolean;
 v_authorized boolean;
 v_class uuid;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN('account','seat') OR p_owner IS NULL
  OR p_principal IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
  RAISE EXCEPTION 'invalid progress session' USING ERRCODE='P6S01';
 END IF;

 IF p_kind='account' THEN
  -- Same modern authority joins as session_v2_context (0216), without its
  -- optional heartbeat. A valid modern identity takes precedence over legacy.
  WITH modern AS MATERIALIZED (
   SELECT principal.id principal_id,account.id account_id
   FROM public.sessions_v2 session
   JOIN public.principals principal ON principal.id=session.principal_id
   JOIN public.accounts account ON account.id=principal.account_id AND account.status='active'
   JOIN public.profiles profile ON profile.account_id=account.id
   JOIN public.workspaces workspace ON workspace.id=session.active_workspace_id AND workspace.status='active'
   JOIN public.workspace_memberships membership ON membership.account_id=account.id
    AND membership.workspace_id=workspace.id AND membership.state='active'
   WHERE session.token_hash=p_token_hash AND session.revoked_at IS NULL AND session.expires_at>clock_timestamp()
  ) SELECT EXISTS(SELECT 1 FROM modern),
    EXISTS(SELECT 1 FROM modern WHERE principal_id=p_principal AND account_id=p_owner)
   INTO v_modern,v_authorized;
  IF NOT v_modern THEN
   SELECT EXISTS(
    SELECT 1 FROM public.auth_resolve_session(p_token_hash::varchar) session
    CROSS JOIN LATERAL public.auth_account_for_user(session.tenant_id,session.user_id) identity
    JOIN public.accounts account ON account.id=identity.account_id AND account.status='active'
    JOIN public.principals principal ON principal.id=identity.principal_id
     AND principal.account_id=account.id AND principal.kind='account'
    WHERE identity.account_id=p_owner AND identity.principal_id=p_principal
   ) INTO v_authorized;
  END IF;
  IF NOT v_authorized THEN
   RAISE EXCEPTION 'invalid progress session' USING ERRCODE='P6S01';
  END IF;
 ELSE
  -- Same credentials, idle, expiry and active-state authority as 0237.
  SELECT classroom.id INTO v_class
  FROM public.classroom_student_sessions session
  JOIN public.classroom_seat_credentials credential
   ON credential.seat_id=session.seat_id AND credential.version=session.credential_version
  JOIN public.classroom_student_seats seat ON seat.id=session.seat_id
  JOIN public.classrooms classroom ON classroom.id=seat.classroom_id AND classroom.tenant_id=seat.tenant_id
  WHERE session.token_hash=p_token_hash AND session.revoked_at IS NULL
   AND session.expires_at>clock_timestamp() AND session.last_seen_at>clock_timestamp()-interval '60 minutes'
   AND seat.status='active' AND classroom.status='active' AND seat.id=p_owner;
  IF NOT FOUND THEN
   RAISE EXCEPTION 'invalid progress session' USING ERRCODE='P6S01';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ai_student_principal_existing(p_owner) owner
    WHERE owner.principal_id=p_principal AND owner.classroom_id=v_class) THEN
   RAISE EXCEPTION 'progress owner unavailable' USING ERRCODE='P6S02';
  END IF;
 END IF;
 RETURN v_class;
END;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_authorize(text,uuid,uuid,text) FROM PUBLIC,asalab_app;

-- Find only this account's active links across schools. The earlier unique
-- index has school_id first and cannot serve this lookup by account alone.
CREATE INDEX personal_rating_active_accounts ON public.learner_identity_links
 (account_id,tenant_id,school_id,learner_identity_id)
 WHERE link_kind='account' AND status='active' AND disabled_at IS NULL;

-- Verified Seat links extend Account scope, never the other way round.
CREATE FUNCTION public.personal_rating_owners(p_kind text,p_owner uuid,p_principal uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(
   SELECT p_principal AS id
   UNION
   SELECT principal.id FROM public.learner_identity_links al
   JOIN public.learner_identity_links sl USING (learner_identity_id,tenant_id,school_id)
   JOIN public.principals principal ON principal.kind='student_seat' AND principal.seat_id=sl.seat_id
   WHERE p_kind='account' AND al.link_kind='account' AND al.account_id=p_owner
    AND sl.link_kind='student_seat' AND sl.status='active' AND sl.disabled_at IS NULL
    AND al.status='active' AND al.disabled_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.learner_identity_links other
      WHERE other.tenant_id=al.tenant_id AND other.school_id=al.school_id
       AND other.learner_identity_id=al.learner_identity_id AND other.link_kind='account'
       AND other.status='active' AND other.disabled_at IS NULL AND other.account_id<>p_owner)
    AND EXISTS (SELECT 1 FROM public.classroom_student_seats verified WHERE verified.id=sl.seat_id
      AND (verified.account_id IS NULL OR verified.account_id=p_owner))
    AND EXISTS (SELECT 1 FROM public.classroom_participant_principals(sl.seat_id) proof
      WHERE proof.id=p_principal)
   ORDER BY id
 );
$$;
REVOKE ALL ON FUNCTION public.personal_rating_owners(text,uuid,uuid) FROM PUBLIC,asalab_app;

-- Look up only the actor's participations and their own authored activities.
-- Use the canonical result selector rather than an independent grading policy.
CREATE FUNCTION public.personal_rating_learning_sources(p_owners uuid[],p_class uuid)
RETURNS TABLE(source_kind text,source_key text,source_at timestamptz,points integer,evidence text)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp SET jit=off AS $$
 WITH mine AS MATERIALIZED (
   -- A school-wide account link alone never proves access to every class.
   SELECT DISTINCT link.learner_identity_id,link.school_id,link.tenant_id,seat.classroom_id
   FROM public.principals owner
   JOIN public.classroom_student_seats seat ON seat.id=owner.seat_id AND seat.status IN ('issued','active','suspended')
   JOIN public.classrooms room ON room.id=seat.classroom_id AND room.tenant_id=seat.tenant_id AND room.status<>'deleted'
   JOIN public.learner_identity_links link ON link.seat_id=seat.id AND link.link_kind='student_seat'
    AND link.tenant_id=room.tenant_id AND link.school_id=room.school_id
   JOIN public.learner_identities identity ON identity.id=link.learner_identity_id
    AND identity.school_id=link.school_id AND identity.tenant_id=link.tenant_id AND identity.state='active'
   WHERE owner.id=ANY(p_owners) AND link.status='active' AND link.disabled_at IS NULL
 ), relevant AS MATERIALIZED (
   SELECT part.id,'learning' AS category
   FROM mine JOIN public.activity_participations part USING(learner_identity_id,tenant_id,school_id)
   JOIN public.activity_runs own_run ON own_run.id=part.activity_run_id AND own_run.classroom_id=mine.classroom_id
   UNION ALL
   SELECT part.id,'teaching'
   FROM public.learning_activities activity
   JOIN public.learning_activity_versions version ON version.activity_id=activity.id AND version.tenant_id=activity.tenant_id
   JOIN public.activity_runs run ON run.learning_activity_version_id=version.id AND run.tenant_id=version.tenant_id
   JOIN public.activity_participations part ON part.activity_run_id=run.id
   JOIN public.learner_identities person ON person.id=part.learner_identity_id AND person.tenant_id=part.tenant_id
    AND person.school_id=part.school_id AND person.state='active'
   JOIN public.classrooms room ON room.id=run.classroom_id AND room.tenant_id=run.tenant_id
    AND room.school_id=run.school_id AND room.status<>'deleted'
   WHERE p_class IS NULL AND activity.owner_principal_id=ANY(p_owners)
    AND activity.reusable_authored_content AND activity.authoring_origin='canonical'
    AND activity.source_teacher_assignment_id IS NULL AND activity.creation_request_id NOT LIKE 'library:%'
    AND NOT EXISTS (SELECT 1 FROM public.learner_identity_links own_link
      JOIN public.principals author ON author.account_id=own_link.account_id
      WHERE own_link.tenant_id=person.tenant_id AND own_link.school_id=person.school_id
       AND own_link.learner_identity_id=person.id AND own_link.status='active' AND own_link.disabled_at IS NULL
       AND author.id=ANY(p_owners))
    AND EXISTS (SELECT 1 FROM public.learner_identity_links link
      JOIN public.classroom_student_seats seat ON seat.id=link.seat_id AND seat.classroom_id=run.classroom_id
      WHERE link.learner_identity_id=person.id AND link.tenant_id=person.tenant_id AND link.school_id=person.school_id
        AND link.status='active' AND link.disabled_at IS NULL AND link.link_kind='student_seat'
        AND seat.status IN ('active','suspended') AND NOT EXISTS (
          SELECT 1 FROM public.principals author WHERE author.id=ANY(p_owners)
            AND (author.account_id=seat.account_id OR author.seat_id=seat.id)))
 ), candidates AS MATERIALIZED (
   SELECT part.id,version.activity_id,relevant.category,
    array_prepend(part.teacher_selected_attempt_id,closed.revisions) AS basis
   FROM relevant
   JOIN public.activity_participations part ON part.id=relevant.id
   JOIN public.activity_runs run ON run.id=part.activity_run_id AND run.tenant_id=part.tenant_id
    AND run.school_id=part.school_id
   JOIN public.learning_activity_versions version ON version.id=run.learning_activity_version_id AND version.tenant_id=run.tenant_id
   JOIN public.learning_activities activity ON activity.id=version.activity_id
   CROSS JOIN LATERAL (
     SELECT array_agg(last_result.id ORDER BY attempt.id) revisions
     FROM public.learning_attempts attempt
     CROSS JOIN LATERAL (SELECT r.id FROM public.assessment_results r WHERE r.attempt_id=attempt.id
       ORDER BY r.revision_number DESC LIMIT 1) last_result
     WHERE attempt.activity_participation_id=part.id AND attempt.state='closed'
       AND attempt.invalidated_at IS NULL AND attempt.evaluated_at IS NOT NULL
   ) closed
   WHERE (p_class IS NULL OR run.classroom_id=p_class) AND run.cancelled_at IS NULL
    AND part.status IN ('assigned','active') AND NOT part.excused AND closed.revisions IS NOT NULL
    AND (relevant.category<>'learning' OR NOT EXISTS (
      SELECT 1 FROM unnest(p_owners) actor WHERE public.publication_reaction_same_identity(actor,activity.owner_principal_id)))
 ), resolved AS MATERIALIZED (
   SELECT candidate.*, cached.participation_id IS NULL AS changed,
     CASE WHEN cached.participation_id IS NULL THEN
       (SELECT selected.result_id FROM public.learning_selected_result_internal(candidate.id) selected)
       ELSE cached.result_id END AS selected_id
   FROM candidates candidate LEFT JOIN public.personal_rating_selection cached
    ON cached.participation_id=candidate.id AND cached.basis=candidate.basis
 ), remember AS (
   INSERT INTO public.personal_rating_selection(participation_id,basis,result_id)
    SELECT id,basis,selected_id FROM resolved WHERE changed ORDER BY id
   ON CONFLICT(participation_id) DO UPDATE SET basis=excluded.basis,result_id=excluded.result_id
    WHERE personal_rating_selection.basis IS DISTINCT FROM excluded.basis
 ), qualified AS (
   SELECT DISTINCT ON (resolved.category,resolved.activity_id)
     resolved.category, resolved.activity_id, result.published_at,result.id AS proof
   FROM resolved JOIN public.assessment_results result ON result.id=resolved.selected_id
   WHERE result.review_decision='accepted' AND result.completion_value IS TRUE
   ORDER BY resolved.category,resolved.activity_id,result.published_at,result.id
 ), ranked AS (
   SELECT *,row_number() OVER (PARTITION BY category ORDER BY published_at,activity_id) AS ordinal FROM qualified
 )
 SELECT category,activity_id::text,published_at,CASE WHEN category='learning' THEN 100 ELSE 25 END,proof::text
 FROM ranked WHERE category='learning' OR ordinal<=10;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_learning_sources(uuid[],uuid) FROM PUBLIC,asalab_app;

-- Reconstruct from authoritative rows on access, including withdrawals.
-- Concurrent callers for this actor are serialized by personal_rating_read.
CREATE FUNCTION public.personal_rating_reconcile(p_principal uuid,p_owners uuid[],p_class uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp SET jit=off AS $$
 WITH learning AS MATERIALIZED (
   SELECT * FROM public.personal_rating_learning_sources(p_owners,p_class)
 ), projects AS MATERIALIZED (
   SELECT *,row_number() OVER (PARTITION BY source_kind ORDER BY source_at,source_key) AS ordinal
   FROM public.personal_rating_project_sources(p_owners)
 ), credits AS (
   SELECT * FROM learning
   UNION ALL
   SELECT source_kind,source_key,source_at,points,evidence FROM projects
   WHERE source_kind<>'reactions' OR ordinal<=10+5*(SELECT count(*) FROM learning WHERE source_kind='learning')
 ), latest AS (
   SELECT DISTINCT ON (source_kind,source_key) source_kind,source_key,id,source_at,evidence,balance
   FROM public.personal_rating_entries WHERE principal_id=p_principal
   ORDER BY source_kind,source_key,id DESC
 )
 INSERT INTO public.personal_rating_entries
  (principal_id,source_kind,source_key,source_at,evidence,rule_version,delta,balance,previous_id,reason)
 SELECT p_principal,source_kind,source_key,coalesce(c.source_at,l.source_at),coalesce(c.evidence,l.evidence),
  'v2',coalesce(c.points,0)-coalesce(l.balance,0),coalesce(c.points,0),l.id,
  CASE WHEN c.points IS NULL THEN 'withdrawn' WHEN l.id IS NULL THEN 'earned'
       WHEN l.balance=0 THEN 'restored' ELSE 'corrected' END
 FROM credits c FULL JOIN latest l USING(source_kind,source_key)
 WHERE coalesce(c.points,0)<>coalesce(l.balance,0)
 ORDER BY c.source_at NULLS FIRST,source_kind,source_key;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_reconcile(uuid,uuid[],uuid) FROM PUBLIC,asalab_app;

-- No owner chosen by the client, arbitrary adjustments or class reads.
-- No raw ledger ID, project, group or learner identity in the public DTO.
CREATE FUNCTION public.personal_rating_read(
 p_kind text,p_owner uuid,p_principal uuid,p_token_hash text,
 p_before bigint DEFAULT NULL,p_expected bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_class uuid;
 v_owners uuid[];
 v_head bigint;
 v_result jsonb;
BEGIN
 v_class:=public.personal_rating_authorize(p_kind,p_owner,p_principal,p_token_hash);
 IF (p_before IS NULL)<>(p_expected IS NULL) OR p_before<=0 OR p_before>p_expected THEN
   RAISE EXCEPTION 'invalid rating page' USING ERRCODE='P6S03';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('personal-rating:'||p_principal::text,0));
 v_owners:=public.personal_rating_owners(p_kind,p_owner,p_principal);
 PERFORM public.personal_rating_reconcile(p_principal,v_owners,v_class);
 -- A logout or changed links while waiting must also roll back these writes.
 IF public.personal_rating_authorize(p_kind,p_owner,p_principal,p_token_hash) IS DISTINCT FROM v_class
  OR public.personal_rating_owners(p_kind,p_owner,p_principal) IS DISTINCT FROM v_owners THEN
   RAISE EXCEPTION 'progress scope changed' USING ERRCODE='P6S02';
 END IF;
 SELECT coalesce(max(id),0) INTO v_head FROM public.personal_rating_entries WHERE principal_id=p_principal;
 IF p_expected IS NOT NULL AND p_expected<>v_head THEN
   -- Keep the reconciliation; the caller will restart at page one.
   RETURN jsonb_build_object('stale',true);
 END IF;
 WITH totals AS (
   SELECT source_kind,sum(delta) points
   FROM public.personal_rating_entries WHERE principal_id=p_principal GROUP BY source_kind
 ), page AS MATERIALIZED (
   SELECT id,source_kind,delta,reason,recorded_at FROM public.personal_rating_entries
   WHERE principal_id=p_principal AND (p_before IS NULL OR id<p_before)
   ORDER BY id DESC LIMIT 11
 ), shown AS (
   SELECT * FROM page ORDER BY id DESC LIMIT 10
 )
 SELECT jsonb_build_object(
   'version','v2','head',v_head::text,
   'value',(SELECT coalesce(sum(points),0) FROM totals),
   'points',jsonb_build_object('projects',0,'publications',0,'reactions',0,'learning',0,'teaching',0)
    || coalesce((SELECT jsonb_object_agg(source_kind,points) FROM totals),'{}'::jsonb),
   'history',coalesce(jsonb_agg(jsonb_build_object('category',source_kind,'delta',delta,
      'at',recorded_at,'reason',reason) ORDER BY id DESC),'[]'::jsonb),
   'before',CASE WHEN (SELECT count(*) FROM page)>10 THEN min(id)::text END
 ) INTO v_result FROM shown;
 RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_read(text,uuid,uuid,text,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.personal_rating_read(text,uuid,uuid,text,bigint,bigint) TO asalab_app;
