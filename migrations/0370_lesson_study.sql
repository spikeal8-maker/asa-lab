-- Reading without an answer uses a normal immutable one-lesson course.
-- A failed audience check must not leave orphan drafts or versions behind.
CREATE TABLE public.study_material_receipts (
  actor uuid NOT NULL REFERENCES public.principals(id),
  request_key varchar(64) NOT NULL,
  payload_digest text NOT NULL,
  course_id uuid NOT NULL REFERENCES public.courses(id),
  run_id uuid NOT NULL REFERENCES public.classroom_course_runs(id),
  PRIMARY KEY (actor,request_key)
);
REVOKE ALL ON public.study_material_receipts FROM PUBLIC, asalab_app;
ALTER TABLE public.study_material_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_material_receipts FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.issue_study_material(
 p_actor uuid,p_tenant uuid,p_class uuid,p_title varchar,p_text text,p_seats uuid[],
 p_due timestamptz,p_zone varchar,p_key varchar
) RETURNS TABLE(result_code varchar,course_id uuid,run_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_digest text; v_receipt public.study_material_receipts%ROWTYPE; v_course record;
 v_publish record; v_assign record; v_section uuid; v_lesson uuid; v_error varchar;
 v_request varchar := 'study:' || p_key;
BEGIN
 IF NOT public.learning_author_can_use_tenant(p_actor,p_tenant) OR NOT EXISTS(
   SELECT 1 FROM public.classroom_memberships m JOIN public.principals p ON p.account_id=m.account_id
   WHERE p.id=p_actor AND m.classroom_id=p_class AND m.member_role IN ('owner','co_teacher')
 ) THEN RETURN QUERY SELECT 'forbidden'::varchar,NULL::uuid,NULL::uuid; RETURN; END IF;
 IF coalesce(p_key,'') !~ '^[A-Za-z0-9._:-]{8,64}$'
    OR length(trim(coalesce(p_title,''))) NOT BETWEEN 1 AND 160
    OR length(trim(coalesce(p_text,''))) NOT BETWEEN 1 AND 6000
    OR (p_seats IS NOT NULL AND cardinality(p_seats) NOT BETWEEN 1 AND 500) THEN
    RETURN QUERY SELECT 'invalid_request'::varchar,NULL::uuid,NULL::uuid; RETURN;
 END IF;
 v_digest:=public.learning_activity_snapshot_digest(jsonb_build_array(
    p_tenant,p_class,p_title,p_text,p_seats,extract(epoch FROM p_due),p_zone));
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||v_request,1109));
 SELECT * INTO v_receipt FROM public.study_material_receipts s
   WHERE s.actor=p_actor AND s.request_key=p_key;
 IF FOUND THEN
   IF v_receipt.payload_digest<>v_digest THEN
     RETURN QUERY SELECT 'request_conflict'::varchar,NULL::uuid,NULL::uuid;
   ELSE RETURN QUERY SELECT 'ok'::varchar,v_receipt.course_id,v_receipt.run_id; END IF;
   RETURN;
 END IF;
 BEGIN
   SELECT * INTO v_course FROM public.course_save_v2(p_actor,p_tenant,NULL,p_title,NULL,NULL,'private',NULL,
     'study:'||gen_random_uuid()::text);
   v_error:=v_course.result_code;
   IF v_course.id IS NULL THEN RAISE SQLSTATE 'P0370'; END IF;
   SELECT s.id INTO v_section FROM public.course_sections s
     WHERE s.course_id=v_course.id ORDER BY s.position,s.id LIMIT 1;
   v_lesson:=public.course_lesson_save_v3(p_actor,v_course.id,v_section,NULL,p_title,NULL,
     jsonb_build_array(jsonb_build_object('type','paragraph','id','reading','text',p_text)),
     'material',NULL,NULL,NULL);
   IF v_lesson IS NULL THEN v_error:='invalid_lesson'; RAISE SQLSTATE 'P0370'; END IF;
   SELECT * INTO v_publish FROM public.course_publish_v4(p_actor,v_course.id,
     public.course_draft_revision(p_actor,v_course.id),v_request);
   v_error:=v_publish.result_code;
   IF v_publish.version_id IS NULL THEN RAISE SQLSTATE 'P0370'; END IF;
   SELECT * INTO v_assign FROM public.classroom_course_run_assign_v4(
     p_actor,p_class,v_course.id,p_due,v_publish.version_number,
     (CASE WHEN p_seats IS NULL THEN 'whole_class' ELSE 'named_learners' END)::varchar,
     coalesce(p_seats,ARRAY[]::uuid[]),v_request,p_zone);
   v_error:=v_assign.result_code;
   IF v_assign.run_id IS NULL THEN RAISE SQLSTATE 'P0370'; END IF;
   INSERT INTO public.study_material_receipts VALUES(p_actor,p_key,v_digest,v_course.id,v_assign.run_id);
   RETURN QUERY SELECT 'ok'::varchar,v_course.id,v_assign.run_id;
 EXCEPTION WHEN SQLSTATE 'P0370' THEN
   RETURN QUERY SELECT v_error,NULL::uuid,NULL::uuid;
 END;
END;
$$;

-- Only aggregates and resume positions. No keystrokes, mouse trails or message content.
CREATE TABLE public.lesson_study (
  lesson_id uuid NOT NULL REFERENCES public.classroom_course_run_lessons(id) ON DELETE CASCADE,
  seat_id uuid NOT NULL REFERENCES public.classroom_student_seats(id) ON DELETE CASCADE,
  first_opened timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen timestamptz NOT NULL DEFAULT clock_timestamp(),
  active_seconds integer NOT NULL DEFAULT 0 CHECK(active_seconds>=0),
  clock_fraction numeric NOT NULL DEFAULT 0,
  current_session uuid NOT NULL,
  last_seq integer NOT NULL DEFAULT 0,
  last_seconds integer NOT NULL DEFAULT 0,
  PRIMARY KEY(lesson_id,seat_id)
);
CREATE TABLE public.lesson_study_video (
  lesson_id uuid NOT NULL, seat_id uuid NOT NULL, block_id varchar(100) NOT NULL,
  provider varchar(10) NOT NULL, duration integer NOT NULL, playback integer NOT NULL,
  watched int4multirange NOT NULL,
  PRIMARY KEY(lesson_id,seat_id,block_id),
  FOREIGN KEY(lesson_id,seat_id) REFERENCES public.lesson_study ON DELETE CASCADE
);
REVOKE ALL ON public.lesson_study,public.lesson_study_video FROM PUBLIC,asalab_app;
ALTER TABLE public.lesson_study ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_study FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_study_video ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_study_video FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.lesson_study_record(
 p_seat uuid,p_account uuid,p_run uuid,p_lesson uuid,p_session uuid,p_seq integer,
 p_seconds integer,p_videos jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_seat uuid; v_blocks jsonb; v_status varchar; v_study public.lesson_study%ROWTYPE;
 v_media jsonb; v_elapsed numeric; v_added integer; v_allowance bigint;
 v_previous int4multirange; v_total bigint;
 v_video jsonb; v_id text; v_duration integer; v_ranges int4multirange; v_now timestamptz;
BEGIN
 IF num_nonnulls(p_seat,p_account)<>1 OR p_session IS NULL OR p_seq NOT BETWEEN 0 AND 1000000
    OR p_seconds NOT BETWEEN 0 AND 604800 OR jsonb_array_length(p_videos)>12 THEN RETURN NULL; END IF;
 SELECT s.id,lesson.blocks,r.status INTO v_seat,v_blocks,v_status
 FROM public.classroom_course_runs r
 JOIN public.classroom_student_seats s ON s.classroom_id=r.classroom_id AND s.tenant_id=r.tenant_id
 JOIN public.classroom_course_run_lessons lesson ON lesson.run_id=r.id AND lesson.tenant_id=r.tenant_id
 WHERE r.id=p_run AND lesson.id=p_lesson AND s.status='active'
   AND (r.opens_at IS NULL OR r.opens_at<=now())
   AND EXISTS(SELECT 1 FROM public.classrooms c
       WHERE c.id=r.classroom_id AND c.tenant_id=r.tenant_id AND c.status='active')
   AND (s.id=p_seat OR (s.account_id=p_account AND EXISTS(
       SELECT 1 FROM public.principals actor WHERE actor.account_id=p_account
       AND actor.kind='account' AND public.classroom_participant_owns(actor.id,s.id))))
   AND public.learning_course_seat_visible(s.id,r.id)
 LIMIT 1 FOR SHARE OF r,s;
 IF v_seat IS NULL THEN RETURN NULL; END IF;
 IF v_status='open' THEN
   IF p_seq=0 THEN
     INSERT INTO public.lesson_study AS old(lesson_id,seat_id,current_session)
       VALUES(p_lesson,v_seat,p_session)
     ON CONFLICT(lesson_id,seat_id) DO UPDATE SET
       current_session=p_session,last_seen=clock_timestamp(),last_seq=0,last_seconds=0
       WHERE old.current_session<>p_session;
   END IF;
   SELECT * INTO v_study FROM public.lesson_study
    WHERE lesson_id=p_lesson AND seat_id=v_seat FOR UPDATE;
   IF v_study.current_session=p_session AND p_seq>v_study.last_seq AND p_seconds>=v_study.last_seconds THEN
     v_now:=clock_timestamp();
     -- Carry fractions instead of awarding a second for every fast request.
     v_elapsed:=greatest(0,extract(epoch FROM v_now-v_study.last_seen))+v_study.clock_fraction;
     v_added:=least(p_seconds-v_study.last_seconds,floor(v_elapsed),90)::integer;
     UPDATE public.lesson_study SET active_seconds=active_seconds+v_added,
       clock_fraction=v_elapsed-floor(v_elapsed),
       last_seen=v_now,last_seq=p_seq,last_seconds=p_seconds
     WHERE lesson_id=p_lesson AND seat_id=v_seat;
     -- Coverage across all players is bounded by observed foreground time at 2x.
     IF jsonb_array_length(p_videos)>0 THEN
       SELECT coalesce(sum(upper(i)-lower(i)),0) INTO v_total
         FROM public.lesson_study_video saved CROSS JOIN LATERAL unnest(saved.watched) i
         WHERE saved.lesson_id=p_lesson AND saved.seat_id=v_seat;
       v_allowance:=greatest(0,2::bigint*(v_study.active_seconds+v_added)-v_total);
     END IF;
     FOR v_video IN SELECT value FROM jsonb_array_elements(p_videos) LOOP
       v_id:=v_video->>'blockId';
       v_duration:=(v_video->>'durationSeconds')::integer;
       -- Resolve the exact frozen resource, including the index inside a pinned activity.
       SELECT b INTO v_media FROM jsonb_array_elements(v_blocks) b
        WHERE b->>'id'=split_part(v_id,':',1) AND b->>'hidden' IS DISTINCT FROM 'true' LIMIT 1;
       IF v_id ~ '^[A-Za-z0-9_-]{1,80}:[0-9]{1,2}$' AND v_media->>'type' IN ('manual-material','activity') THEN
         SELECT ver.blocks->(split_part(v_id,':',2)::int) INTO v_media
           FROM public.learning_activity_versions ver
           JOIN public.classroom_course_runs r ON r.tenant_id=ver.tenant_id AND r.id=p_run
          WHERE ver.id::text=v_media->>'learningActivityVersionId'
            AND ver.blocks_snapshot_present AND ver.published_at IS NOT NULL;
       ELSIF v_id IS DISTINCT FROM v_media->>'id' THEN CONTINUE;
       END IF;
       IF NOT coalesce((
          (v_video->>'provider'='local' AND
           ((v_media->>'type'='video' AND v_media->>'url' ~* '[.]mp4($|[?#])')
            OR (v_media->>'type'='file' AND v_media->>'name' ~* '[.]mp4$')))
          OR (v_video->>'provider'='rutube' AND v_media->>'type' IN ('video','file','link')
             AND coalesce(v_media->>'url',v_media->>'href') ~* '^https://(www[.])?rutube[.]ru/(video/|shorts/|play/embed/)[a-f0-9]{32}(/|[?]|$)')
       ),false) OR v_duration NOT BETWEEN 1 AND 86400 THEN CONTINUE; END IF;
       SELECT coalesce(range_agg(int4range((x->>0)::integer,(x->>1)::integer,'[)')),'{}'::int4multirange)
         INTO v_ranges FROM jsonb_array_elements(v_video->'ranges') x
         WHERE (x->>0)::integer>=0 AND (x->>1)::integer<=v_duration AND (x->>0)::integer<(x->>1)::integer;
       SELECT watched INTO v_previous FROM public.lesson_study_video
        WHERE lesson_id=p_lesson AND seat_id=v_seat AND block_id=v_id
          AND provider=v_video->>'provider' AND abs(duration-v_duration)<=1;
       IF NOT FOUND AND EXISTS(SELECT 1 FROM public.lesson_study_video
          WHERE lesson_id=p_lesson AND seat_id=v_seat AND block_id=v_id) THEN CONTINUE; END IF;
       v_previous:=coalesce(v_previous,'{}'::int4multirange);
       SELECT coalesce(sum(upper(i)-lower(i)),0) INTO v_added FROM unnest(v_ranges-v_previous) i;
       IF v_added>v_allowance THEN CONTINUE; END IF;
       v_allowance:=v_allowance-v_added;
       INSERT INTO public.lesson_study_video
         VALUES(p_lesson,v_seat,v_id,v_video->>'provider',v_duration,(v_video->>'positionSeconds')::integer,v_previous+v_ranges)
       ON CONFLICT(lesson_id,seat_id,block_id) DO UPDATE SET playback=excluded.playback,
         watched=excluded.watched, duration=excluded.duration;
     END LOOP;
   END IF;
 END IF;
 RETURN jsonb_build_object('positions',coalesce((
   SELECT jsonb_object_agg(v.block_id,jsonb_build_object('positionSeconds',v.playback))
   FROM public.lesson_study_video v WHERE v.lesson_id=p_lesson AND v.seat_id=v_seat),'{}'::jsonb),
   'writable',v_status='open' AND v_study.current_session=p_session);
END;
$$;

-- A learner can raise one hand per frozen lesson. Never store a message, a
-- chat identifier or a score. A revision prevents resolving a newer request.
CREATE TABLE public.lesson_help (
 lesson_id uuid NOT NULL REFERENCES public.classroom_course_run_lessons(id) ON DELETE CASCADE,
 seat_id uuid NOT NULL REFERENCES public.classroom_student_seats(id) ON DELETE CASCADE,
 status text NOT NULL CHECK(status IN ('requested','withdrawn','resolved')),
 revision integer NOT NULL CHECK(revision>0),
 requested_at timestamptz NOT NULL,
 PRIMARY KEY(lesson_id,seat_id)
);
REVOKE ALL ON public.lesson_help FROM PUBLIC,asalab_app;
ALTER TABLE public.lesson_help ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_help FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.lesson_help_command(
 p_seat uuid,p_account uuid,p_teacher uuid,p_class uuid,p_run uuid,p_lesson uuid,
 p_action text,p_revision integer
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_seat uuid; v_help public.lesson_help%ROWTYPE;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('read','request','withdraw','resolve')
    OR (p_action<>'read' AND (p_revision IS NULL OR p_revision<0)) THEN RETURN NULL; END IF;
 IF p_action='resolve' THEN
   IF p_account IS NOT NULL OR p_seat IS NULL OR p_class IS NULL OR p_teacher IS NULL THEN RETURN NULL; END IF;
 ELSIF num_nonnulls(p_seat,p_account)<>1 OR p_teacher IS NOT NULL OR p_class IS NOT NULL THEN RETURN NULL;
 END IF;
 SELECT s.id INTO v_seat FROM public.classroom_course_runs r
 JOIN public.classrooms c ON c.id=r.classroom_id AND c.tenant_id=r.tenant_id AND c.status='active'
 JOIN public.classroom_student_seats s ON s.classroom_id=c.id AND s.tenant_id=c.tenant_id AND s.status='active'
 JOIN public.classroom_course_run_lessons l ON l.run_id=r.id AND l.tenant_id=r.tenant_id
 WHERE r.id=p_run AND l.id=p_lesson AND r.status='open' AND (r.opens_at IS NULL OR r.opens_at<=now())
   AND (s.id=p_seat OR (s.account_id=p_account AND EXISTS(
      SELECT 1 FROM public.principals actor WHERE actor.account_id=p_account
       AND actor.kind='account' AND public.classroom_participant_owns(actor.id,s.id))))
   AND public.learning_course_seat_visible(s.id,r.id)
   AND (r.creation_request_id IS NULL OR EXISTS(
       SELECT 1 FROM public.course_enrollments e
       JOIN public.learner_identity_links link ON link.learner_identity_id=e.learner_identity_id
          AND link.tenant_id=e.tenant_id AND link.school_id=e.school_id AND link.status='active'
          AND link.disabled_at IS NULL AND link.link_kind='student_seat' AND link.seat_id=s.id
       JOIN public.learner_identities li ON li.id=link.learner_identity_id AND li.tenant_id=link.tenant_id
          AND li.school_id=link.school_id AND li.state='active'
       WHERE e.course_run_id=r.id AND e.tenant_id=c.tenant_id AND e.school_id=c.school_id
         AND e.status IN ('assigned','active')))
   AND (p_action<>'resolve' OR (p_class=c.id AND EXISTS(
      SELECT 1 FROM public.classroom_memberships m WHERE m.classroom_id=c.id AND m.tenant_id=c.tenant_id
        AND m.account_id=p_teacher AND m.member_role IN ('owner','co_teacher') FOR SHARE)))
 FOR SHARE OF c,r,s;
 IF v_seat IS NULL THEN RETURN NULL; END IF;
 IF p_action='read' THEN
   SELECT * INTO v_help FROM public.lesson_help WHERE lesson_id=p_lesson AND seat_id=v_seat;
 ELSE
   IF p_action='request' AND p_revision=0 THEN
     INSERT INTO public.lesson_help VALUES(p_lesson,v_seat,'requested',1,clock_timestamp())
       ON CONFLICT DO NOTHING RETURNING * INTO v_help;
   ELSE
     UPDATE public.lesson_help SET revision=revision+1,
       status=CASE p_action WHEN 'request' THEN 'requested' WHEN 'withdraw' THEN 'withdrawn' ELSE 'resolved' END,
       requested_at=CASE WHEN p_action='request' THEN clock_timestamp() ELSE requested_at END
     WHERE lesson_id=p_lesson AND seat_id=v_seat AND revision=p_revision
       AND (status='requested')=(p_action<>'request') RETURNING * INTO v_help;
   END IF;
   IF NOT FOUND THEN RETURN jsonb_build_object('conflict',true); END IF;
 END IF;
 RETURN jsonb_build_object('status',coalesce(v_help.status,'none'),'revision',coalesce(v_help.revision,0));
END;
$$;
REVOKE ALL ON FUNCTION public.lesson_help_command(uuid,uuid,uuid,uuid,uuid,uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lesson_help_command(uuid,uuid,uuid,uuid,uuid,uuid,text,integer) TO asalab_app;

CREATE FUNCTION public.lesson_study_report(p_account uuid,p_class uuid,p_run uuid)
RETURNS TABLE(lesson_id uuid,seat_id uuid,label varchar,first_opened timestamptz,
 last_seen timestamptz,active_seconds integer,completed_at timestamptz,videos jsonb,help jsonb,practices jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT l.id,s.id,s.display_label,a.first_opened,a.last_seen,coalesce(a.active_seconds,0),p.completed_at,
    coalesce((SELECT jsonb_agg(jsonb_build_object(
      'blockId',v.block_id,'provider',v.provider,'durationSeconds',v.duration,
      'watchedSeconds',least(v.duration,(SELECT coalesce(sum(upper(i)-lower(i)),0) FROM unnest(v.watched) i)))
      ORDER BY v.block_id)
      FROM public.lesson_study_video v WHERE v.lesson_id=l.id AND v.seat_id=s.id),'[]'::jsonb),
    CASE WHEN h.status IN ('requested','resolved') THEN jsonb_build_object(
      'status',h.status,'revision',h.revision,'requestedAt',h.requested_at,
      'canResolve',c.status='active' AND r.status='open' AND s.status='active') END,
    coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id',ar.id,'title',v.title,'assignmentId',ar.source_classroom_assignment_id)
      ORDER BY ar.source_course_block_id NULLS FIRST,ar.id)
      FROM public.activity_runs ar JOIN public.learning_activity_versions v
        ON v.id=ar.learning_activity_version_id AND v.tenant_id=ar.tenant_id
      WHERE ar.source_kind='course' AND ar.source_course_run_id=r.id AND ar.source_course_lesson_id=l.id
        AND ar.tenant_id=r.tenant_id AND ar.classroom_id=c.id
        AND ((ar.source_course_block_id IS NULL AND ar.source_classroom_assignment_id=l.classroom_assignment_id)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(l.blocks) b
            WHERE b->>'type'='activity' AND b->>'hidden' IS DISTINCT FROM 'true'
              AND b->>'id'=ar.source_course_block_id AND b->>'learningActivityVersionId'=v.id::text))
    ),'[]'::jsonb)
 FROM public.classroom_course_runs r JOIN public.classrooms c ON c.id=r.classroom_id AND c.tenant_id=r.tenant_id
 JOIN public.classroom_course_run_lessons l ON l.run_id=r.id AND l.tenant_id=r.tenant_id
 JOIN public.classroom_student_seats s ON s.classroom_id=c.id AND s.tenant_id=c.tenant_id
 LEFT JOIN public.lesson_help h ON h.lesson_id=l.id AND h.seat_id=s.id
 LEFT JOIN public.lesson_study a ON a.lesson_id=l.id AND a.seat_id=s.id
 LEFT JOIN public.classroom_course_lesson_progress p ON p.lesson_id=l.id AND p.run_id=r.id AND p.seat_id=s.id
 WHERE r.id=p_run AND c.id=p_class AND s.status IN ('issued','active','suspended')
 AND EXISTS(SELECT 1 FROM public.classroom_memberships m WHERE m.classroom_id=c.id AND m.tenant_id=c.tenant_id
    AND m.account_id=p_account AND m.member_role IN ('owner','co_teacher'))
 AND (r.creation_request_id IS NULL OR EXISTS(
    SELECT 1 FROM public.course_enrollments e
    JOIN public.learner_identity_links link ON link.learner_identity_id=e.learner_identity_id
       AND link.tenant_id=e.tenant_id AND link.school_id=e.school_id AND link.status='active'
       AND link.disabled_at IS NULL AND link.link_kind='student_seat' AND link.seat_id=s.id
    JOIN public.learner_identities li ON li.id=link.learner_identity_id AND li.tenant_id=link.tenant_id
       AND li.school_id=link.school_id AND li.state='active'
    WHERE e.course_run_id=r.id AND e.tenant_id=c.tenant_id AND e.school_id=c.school_id
      AND e.status IN ('assigned','active')))
 ORDER BY s.display_label,s.id,l.section_position,l.lesson_position;
$$;
REVOKE ALL ON FUNCTION public.issue_study_material(uuid,uuid,uuid,varchar,text,uuid[],timestamptz,varchar,varchar),
 public.lesson_study_record(uuid,uuid,uuid,uuid,uuid,integer,integer,jsonb),public.lesson_study_report(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_study_material(uuid,uuid,uuid,varchar,text,uuid[],timestamptz,varchar,varchar),
 public.lesson_study_record(uuid,uuid,uuid,uuid,uuid,integer,integer,jsonb),public.lesson_study_report(uuid,uuid,uuid) TO asalab_app;
