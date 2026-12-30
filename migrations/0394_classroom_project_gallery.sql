-- Preserve the existing profile, participant permissions, counts and function-local JIT setting.
-- A code login issues a new seat session. Heartbeats, logout and credential revocation
-- must not move its start date. Only the class teacher can see a linked ASA sign-in.
CREATE OR REPLACE FUNCTION public.classroom_participant_profile(p_actor uuid,p_class uuid,p_seat uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET jit=off AS $$
 WITH seat AS MATERIALIZED (
   SELECT s.id,s.tenant_id,s.created_at
   FROM public.classroom_student_seats s
   WHERE s.id=p_seat AND s.classroom_id=p_class
     AND public.classroom_participant_allowed(p_actor,p_class,p_seat)
 )
 SELECT jsonb_set(
   public.classroom_participant_profile_before_observation(p_actor,p_class,p_seat),
   '{student,lastLoginAt}',COALESCE(to_jsonb(logins.last_login),'null'::jsonb)
 ) || jsonb_build_object(
   'assignedCount',counts.assigned,'submittedCount',counts.submitted,'awaitingReview',counts.waiting,
   'notSubmitted',CASE WHEN counts.assigned>0 AND counts.submitted=0 THEN 1 ELSE 0 END
 )
 FROM seat s
 JOIN public.classroom_observation_seat_counts(p_class) counts ON counts.seat_id=s.id
 CROSS JOIN LATERAL (
   SELECT greatest(
     (SELECT max(session.created_at) FROM public.classroom_student_sessions session
       WHERE session.seat_id=s.id AND session.created_at BETWEEN s.created_at AND now()),
     CASE WHEN public.classroom_journal_teacher(p_actor,p_class) THEN (
       -- Same explicit sign-in events as class history, including Telegram.
       -- Use only the period for which both canonical identity links exist.
       SELECT max(e.occurred_at)
       FROM public.classroom_participant_principals(s.id) identity
       JOIN public.principals p ON p.id=identity.id AND p.kind='account'
       JOIN public.learner_identity_links sl ON sl.seat_id=s.id AND sl.tenant_id=s.tenant_id
         AND sl.link_kind='student_seat' AND sl.status='active' AND sl.disabled_at IS NULL
       JOIN public.learner_identity_links al ON al.learner_identity_id=sl.learner_identity_id
         AND al.school_id=sl.school_id AND al.tenant_id=sl.tenant_id
         AND al.account_id=p.account_id AND al.link_kind='account'
         AND al.status='active' AND al.disabled_at IS NULL
       JOIN public.product_analytics_events e ON e.principal_id=p.id AND e.account_id=p.account_id
       WHERE e.actor_kind='account' AND e.outcome='succeeded'
         AND e.event_type IN ('auth.login','auth.max','auth.telegram')
         AND e.occurred_at BETWEEN greatest(s.created_at,sl.created_at,al.created_at) AND now()
     ) END
   ) AS last_login
 ) logins;
$$;

-- One durable receipt per editor visit, never per GET, save, input burst or idle resume.
-- Only the owner or their canonical Learning identity can generate a receipt.
-- A teacher's inspection never counts as a pupil visit.
CREATE TABLE public.classroom_project_editor_opens (
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES public.principals(id) ON DELETE CASCADE,
  open_id uuid NOT NULL,
  PRIMARY KEY (project_id,principal_id,open_id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE public.classroom_project_editor_opens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.classroom_project_editor_opens FROM PUBLIC,asalab_app;

CREATE FUNCTION public.record_project_editor_open(p_actor uuid,p_project uuid,p_open uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET jit=off AS $$
  INSERT INTO public.classroom_project_editor_opens(tenant_id,project_id,principal_id,open_id)
  SELECT p.tenant_id,p.id,p.owner_principal_id,p_open
  FROM public.projects p
  WHERE p.id=p_project AND p.status IN ('active','archived')
    AND (p.owner_principal_id=p_actor OR public.learning_linked_project_access(p_actor,p_project))
    AND p.module_key IN ('electronics','three-d','blocks','robotics')
    AND EXISTS (SELECT 1 FROM public.project_context_for_principal(p_actor,p_project) context
                WHERE context.tenant_id=p.tenant_id)
    AND EXISTS (SELECT 1 FROM public.project_drafts draft
                WHERE draft.project_id=p.id AND draft.tenant_id=p.tenant_id)
  ON CONFLICT DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.record_project_editor_open(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_project_editor_open(uuid,uuid,uuid) TO asalab_app;

-- Historical activity sessions cannot establish an opening count. Share this
-- inexpensive index lookup with the ranking query, leaving CRM unchanged.
CREATE FUNCTION public.classroom_project_open_count(p_project uuid,p_tenant uuid,p_owner uuid)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT nullif(count(*),0) FROM public.classroom_project_editor_opens
  WHERE project_id=p_project AND tenant_id=p_tenant AND principal_id=p_owner;
$$;
REVOKE ALL ON FUNCTION public.classroom_project_open_count(uuid,uuid,uuid) FROM PUBLIC,asalab_app;

-- Bound time ranking to the sessions of each project, including linked learners.
CREATE INDEX product_module_sessions_classroom_usage_idx
  ON public.product_module_sessions(project_id,tenant_id) INCLUDE(id,principal_id)
  WHERE project_id IS NOT NULL;

-- As in 0340, merge overlapping active intervals before summing. The two
-- authenticated identities of one learner can work on the same Learning project.
CREATE FUNCTION public.classroom_project_usage(p_project uuid,p_tenant uuid,p_owner uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH sessions AS MATERIALIZED (
    SELECT id, principal_id FROM public.product_module_sessions
    WHERE project_id=p_project AND tenant_id=p_tenant
  ), authors AS MATERIALIZED (
    SELECT principal_id FROM (SELECT DISTINCT principal_id FROM sessions) identities
    WHERE principal_id=p_owner OR public.learning_linked_project_access(principal_id,p_project)
  ), active AS (
    SELECT range_agg(tstzrange(slice.started_at,
        least(slice.ended_at, slice.started_at + make_interval(secs=>slice.active_seconds)), '[)')) segments
    FROM sessions JOIN authors USING (principal_id)
    JOIN public.product_module_activity_slices slice ON slice.session_id=sessions.id
  )
  SELECT jsonb_build_object(
    'openCount',public.classroom_project_open_count(p_project,p_tenant,p_owner),
    'activeSeconds',(SELECT floor(sum(extract(epoch FROM upper(segment)-lower(segment))))
                     FROM active CROSS JOIN LATERAL unnest(active.segments) segment)
  );
$$;
REVOKE ALL ON FUNCTION public.classroom_project_usage(uuid,uuid,uuid) FROM PUBLIC,asalab_app;

-- The project lists use the same class-specific choice and eligibility check
-- as the pupil profile. Only an authenticated image URL leaves the database.
CREATE FUNCTION public.classroom_work_avatar(p_class uuid,p_seat uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT '/api/classrooms/'||p_class||'/participants/'||p_seat||'/avatars/'||avatar.id||'/image'
  FROM public.classroom_custom_avatar_choices choice
  JOIN public.classroom_custom_avatars avatar ON avatar.id=choice.avatar_id
  WHERE choice.seat_id=p_seat AND avatar.classroom_id=p_class
    AND public.classroom_participant_avatar_available(p_seat,avatar.id);
$$;
REVOKE ALL ON FUNCTION public.classroom_work_avatar(uuid,uuid) FROM PUBLIC,asalab_app;

DO $migration$
DECLARE target regprocedure; definition text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.classroom_observation_projects(uuid,uuid,text,uuid,text,text,boolean,integer,integer)'::regprocedure,
    'public.classroom_participant_works(uuid,uuid,uuid,varchar,boolean,boolean,integer)'::regprocedure
  ] LOOP
    definition:=pg_get_functiondef(target);
    IF cardinality(string_to_array(definition,'public.project_card_usage(')) <> 2 THEN
      RAISE EXCEPTION 'Unexpected classroom project usage projection in %',target;
    END IF;
    IF target='public.classroom_observation_projects(uuid,uuid,text,uuid,text,text,boolean,integer,integer)'::regprocedure THEN
      IF cardinality(string_to_array(definition,$old$'avatarKey',avatar_key$old$)) <> 2 THEN
        RAISE EXCEPTION 'Unexpected classroom avatar projection in %',target;
      END IF;
      definition:=replace(definition,$old$'avatarKey',avatar_key$old$,
        $new$'avatarKey',avatar_key,'avatarUrl',public.classroom_work_avatar(p_class,seat_id)$new$);
    END IF;
    EXECUTE replace(definition,'public.project_card_usage(','public.classroom_project_usage(');
  END LOOP;
END;
$migration$;

-- One authorized working set, one global order before paging. Class IDs in
-- filters are selectors only; permission and learner linkage come from SQL.
CREATE FUNCTION public.classroom_project_gallery(
    p_actor uuid, p_class uuid, p_group text, p_module text, p_search text,
    p_assignment text, p_archive boolean, p_sort text, p_offset integer, p_limit integer
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET jit=off AS $$
 WITH classes AS MATERIALIZED (
   SELECT c.id,c.title,c.status
   FROM public.principals teacher
   JOIN public.classroom_memberships m ON m.account_id=teacher.account_id
     AND m.member_role IN ('owner','co_teacher')
   JOIN public.classrooms c ON c.id=m.classroom_id AND c.tenant_id=m.tenant_id
   WHERE teacher.id=p_actor AND teacher.kind='account'
     AND c.status IN ('active','archived') AND public.classroom_journal_teacher(p_actor,c.id)
     AND (p_class IS NULL OR c.id=p_class)
     AND CASE p_group WHEN 'all' THEN true WHEN 'active' THEN c.status='active'
       WHEN 'archived' THEN c.status='archived' WHEN 'shared' THEN m.member_role='co_teacher'
       WHEN 'own' THEN m.member_role='owner' ELSE false END
 ), seats AS MATERIALIZED (
   SELECT s.id,s.classroom_id,s.display_label,s.avatar_key,c.title AS class_title,c.status AS class_status
   FROM classes c JOIN public.classroom_student_seats s ON s.classroom_id=c.id AND s.status<>'removed'
 ), candidates AS MATERIALIZED (
   SELECT p.id,p.tenant_id,p.owner_principal_id,p.title,p.module_key,p.status,
     p.created_at,coalesce(d.updated_at,p.created_at) AS updated_at,
     s.id seat_id,s.classroom_id,s.class_title,s.class_status,s.display_label,s.avatar_key,
     (EXISTS(SELECT 1 FROM public.classroom_assignment_work w
       JOIN public.classroom_assignments a ON a.id=w.assignment_id AND a.tenant_id=w.tenant_id
       WHERE w.project_id=p.id AND w.seat_id=s.id AND a.classroom_id=s.classroom_id
         AND a.learning_activity_version_id IS NULL
         AND NOT EXISTS(SELECT 1 FROM public.activity_runs r WHERE r.source_classroom_assignment_id=a.id))
      OR EXISTS(SELECT 1 FROM public.learning_project_origins o
       JOIN public.activity_runs r ON r.id=o.activity_run_id AND r.tenant_id=o.school_tenant_id
       WHERE o.project_id=p.id AND r.classroom_id=s.classroom_id)) AS assigned
   FROM seats s CROSS JOIN LATERAL public.classroom_participant_projects(s.id) ids
   JOIN public.projects p ON p.id=ids.id AND (p.classroom_id IS NULL OR p.classroom_id=s.classroom_id)
   LEFT JOIN public.project_drafts d ON d.project_id=p.id
   WHERE (p_archive OR p.status='active')
     AND (p_module IS NULL OR p.module_key=p_module OR (p_module='three-d' AND p.module_key='cad'))
 ), unique_works AS MATERIALIZED (
   -- A linked account can occur in two classes. Prefer the actual assignment.
   SELECT DISTINCT ON(id) * FROM candidates
   WHERE p_search IS NULL OR strpos(lower(title),lower(p_search))>0
      OR strpos(lower(display_label),lower(p_search))>0 OR strpos(lower(class_title),lower(p_search))>0
   ORDER BY id,assigned DESC,(class_status='active') DESC,classroom_id,seat_id
 ), matches AS MATERIALIZED (
   SELECT w.*,CASE WHEN p_sort='time' THEN
     public.classroom_project_usage(id,tenant_id,owner_principal_id) END AS measured
   FROM unique_works w
   -- A materialization boundary keeps the expensive authorisation subplan
   -- off unrelated rows of projects even when PostgreSQL selects a hash join.
   WHERE (p_assignment IS NULL OR assigned=(p_assignment='assigned'))
     AND EXISTS(SELECT 1 FROM public.project_context_for_principal(p_actor,w.id))
 ), ranked AS (
   SELECT m.*,row_number() OVER (ORDER BY
     CASE WHEN p_sort='title' THEN lower(title) WHEN p_sort='student' THEN lower(display_label)
          WHEN p_sort='class' THEN lower(class_title) END,
     CASE WHEN p_sort='time' THEN (measured->>'activeSeconds')::bigint
          WHEN p_sort='opens' THEN public.classroom_project_open_count(id,tenant_id,owner_principal_id) END DESC NULLS LAST,
     CASE WHEN p_sort='created' THEN created_at END DESC,
     CASE WHEN p_sort='oldest' THEN updated_at END ASC,
     updated_at DESC,id DESC) AS position
   FROM matches m
 ), page AS (
   SELECT * FROM ranked ORDER BY position OFFSET p_offset LIMIT p_limit
 ), amount AS (SELECT count(*) AS total FROM matches)
 SELECT jsonb_build_object('total',total,
   'nextOffset',CASE WHEN p_offset+p_limit<total THEN p_offset+p_limit END,
   'items',COALESCE((SELECT jsonb_agg(jsonb_build_object(
       'id',id,'title',title,'moduleKey',module_key,'seatId',seat_id,
       'student',display_label,'avatarKey',avatar_key,'avatarUrl',public.classroom_work_avatar(classroom_id,seat_id),
       'classroomId',classroom_id,
       'classroomTitle',class_title,'classroomArchived',class_status='archived',
       'createdAt',created_at,'updatedAt',updated_at,'status',status,'assigned',assigned,
       'usage',COALESCE(measured,public.classroom_project_usage(id,tenant_id,owner_principal_id))
     ) ORDER BY position) FROM page),'[]'::jsonb))
 FROM amount
 WHERE p_offset BETWEEN 0 AND 1000000 AND p_limit IN(30,50) AND p_archive IS NOT NULL
   AND p_group IN('all','active','archived','shared','own')
   AND (p_module IS NULL OR p_module IN('three-d','cad','electronics','robotics','blocks'))
   AND (p_assignment IS NULL OR p_assignment IN('assigned','unassigned'))
   AND p_sort IN('updated','created','oldest','student','class','title','time','opens')
   AND length(coalesce(p_search,''))<=100 AND EXISTS(SELECT 1 FROM classes);
$$;
REVOKE ALL ON FUNCTION public.classroom_project_gallery(uuid,uuid,text,text,text,text,boolean,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_project_gallery(uuid,uuid,text,text,text,text,boolean,text,integer,integer) TO asalab_app;
