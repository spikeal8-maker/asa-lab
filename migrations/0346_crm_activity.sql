-- Narrow CRM readers. Scope comes exclusively from the authenticated actor.
CREATE INDEX crm_ai_recent ON public.ai_usage_journal(admitted_at DESC,owner_principal_id DESC,request_id DESC);
CREATE FUNCTION public.crm_requests(p_actor uuid,p_kind varchar,p_target uuid,p_from date,p_to date,p_model text,p_limit integer,p_cursor jsonb,p_request text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='Europe/Moscow' AS $$
DECLARE v_at timestamptz:=statement_timestamp(); v_time timestamptz; v_person uuid; v_id uuid; fingerprint text; result jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin'
 OR (p_target IS NULL)<>(p_kind IS NULL) OR (p_target IS NOT NULL AND public.crm_subject_allowed(p_actor,p_kind,p_target,NULL) IS NOT TRUE)
 THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 IF (p_from IS NULL)<>(p_to IS NULL) OR (p_from IS NOT NULL AND (NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_from<DATE '2000-01-01' OR p_to>current_date OR p_to-p_from NOT BETWEEN 0 AND 364))
 OR p_limit IS NULL OR p_limit NOT IN (20,50,100,150) OR length(p_model)>200 THEN RAISE EXCEPTION 'CRM_INVALID' USING ERRCODE='22023'; END IF;
 fingerprint:=md5(jsonb_build_array('requests',p_actor,p_kind,p_target,p_from,p_to,p_model,p_limit)::text);
 IF p_cursor IS NOT NULL THEN
  BEGIN
   v_at:=(p_cursor->>'asOf')::timestamptz; v_time:=(p_cursor->>'at')::timestamptz;
   v_person:=(p_cursor->>'person')::uuid; v_id:=(p_cursor->>'id')::uuid;
   IF jsonb_typeof(p_cursor)<>'object' OR p_cursor-ARRAY['asOf','at','person','id','key']<>'{}'::jsonb OR p_cursor->>'key' IS DISTINCT FROM fingerprint
     OR v_person IS NULL OR v_id IS NULL OR v_at IS NULL OR v_time IS NULL OR NOT isfinite(v_time) OR v_time>v_at
     OR v_at NOT BETWEEN statement_timestamp()-interval '1 hour' AND statement_timestamp() THEN RAISE EXCEPTION 'cursor'; END IF;
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'CRM_CURSOR_INVALID' USING ERRCODE='22023'; END;
 END IF;
 WITH batch AS MATERIALIZED (
  SELECT j.* FROM public.ai_usage_journal j
  WHERE admitted_at<=v_at AND (p_from IS NULL OR (admitted_at>=p_from::timestamptz AND admitted_at<(p_to+1)::timestamptz))
   AND (p_target IS NULL OR (p_kind='account' AND j.account_id=p_target) OR (p_kind='student' AND j.seat_id=p_target))
   AND (p_model IS NULL OR j.requested_model=p_model)
   AND (v_time IS NULL OR (j.admitted_at,j.owner_principal_id,j.request_id)<(v_time,v_person,v_id))
  ORDER BY j.admitted_at DESC,j.owner_principal_id DESC,j.request_id DESC LIMIT p_limit+1
 ), page AS MATERIALIZED (
  SELECT * FROM batch ORDER BY admitted_at DESC,owner_principal_id DESC,request_id DESC LIMIT p_limit
 )
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object(
   'id',j.request_id,'at',j.admitted_at,'kind',CASE WHEN j.seat_id IS NULL THEN 'account' ELSE 'student' END,
   'targetId',coalesce(j.account_id,j.seat_id),'name',coalesce(f.display_name,s.display_label,'Без имени'),
   'username',f.username,'status',coalesce(a.status,s.status),'isPlatformAdmin',EXISTS(SELECT 1 FROM public.capability_grants WHERE account_id=a.id AND capability='platform_admin' AND state='verified'),
   'classTitle',c.title,'title',t.title,'model',j.requested_model,'actual',j.actual_model,'state',j.status,'operation',j.operation,'provider',j.provider,
   'input',j.input_tokens::text,'output',j.output_tokens::text,'durationMs',j.duration_ms,'error',CASE WHEN j.error_code ~ '^ai_[a-z0-9_]{1,61}$' THEN j.error_code END,
   'image',EXISTS(SELECT 1 FROM public.ai_tool_image_receipts r WHERE r.parent_request_id=j.request_id AND r.owner_principal_id=j.owner_principal_id AND t.id=r.thread_id)
  ) ORDER BY j.admitted_at DESC,j.owner_principal_id DESC,j.request_id DESC),'[]'::jsonb),
  'next',CASE WHEN (SELECT count(*) FROM batch)>p_limit THEN
    (SELECT jsonb_build_object('key',fingerprint,'asOf',v_at,'at',admitted_at,'person',owner_principal_id,'id',request_id) FROM page
     ORDER BY admitted_at,owner_principal_id,request_id LIMIT 1) END) INTO result
 FROM page j LEFT JOIN public.accounts a ON a.id=j.account_id LEFT JOIN public.profiles f ON f.account_id=a.id
 LEFT JOIN public.classroom_student_seats s ON s.id=j.seat_id LEFT JOIN public.classrooms c ON c.id=s.classroom_id AND s.tenant_id=c.tenant_id
 LEFT JOIN public.ai_assistant_threads t ON t.id=j.thread_id AND t.owner_principal_id=j.owner_principal_id
   AND EXISTS(SELECT 1 FROM public.principals p WHERE p.id=j.owner_principal_id AND ((p.kind='account' AND p.account_id=j.account_id) OR (p.kind='student_seat' AND p.seat_id=j.seat_id)));
 IF p_target IS NULL THEN
   PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'crm.requests.read','crm_requests','page','admin_console','Просмотр журнала запросов ИИ',NULL,p_request,p_request,'succeeded',NULL,NULL);
 ELSE PERFORM public.crm_audit(p_actor,p_kind,p_target,NULL,'crm.requests.read',NULL,p_request,NULL,NULL); END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.crm_request_read(p_actor uuid,p_kind varchar,p_target uuid,p_id uuid,p_image boolean,p_request text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin'
 OR public.crm_subject_allowed(p_actor,p_kind,p_target,NULL) IS NOT TRUE THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 SELECT CASE WHEN p_image THEN CASE WHEN i.state='complete' AND i.cancel_requested=false THEN
    jsonb_build_object('owner',p.id,'thread',t.id,'image',i.request_id) END
 ELSE jsonb_build_object('question',coalesce(u.content,src.content,i.prompt),'answer',b.content,'title',t.title,
      'imageState',i.state,'size',i.size,'imageReady',coalesce(i.state='complete' AND NOT i.cancel_requested,false),
      'files',coalesce((SELECT jsonb_agg(jsonb_build_object('name',w.name,'version',w.head) ORDER BY w.name)
        FROM public.ai_working_files w WHERE w.owner_principal_id=p.id AND w.thread_id=t.id AND w.anchor_request_id=j.request_id),'[]'::jsonb)) END INTO result
 FROM public.ai_usage_journal j JOIN public.principals p ON p.id=j.owner_principal_id
 JOIN public.ai_assistant_threads t ON t.owner_principal_id=p.id AND t.id=j.thread_id
 LEFT JOIN public.ai_assistant_messages u ON u.owner_principal_id=p.id AND u.thread_id=t.id AND u.request_id=j.request_id AND u.role='user'
 LEFT JOIN public.ai_assistant_messages b ON b.owner_principal_id=p.id AND b.thread_id=t.id AND b.request_id=j.request_id AND b.role='assistant'
 LEFT JOIN public.ai_tool_image_receipts r ON r.owner_principal_id=p.id AND r.thread_id=t.id AND (r.parent_request_id=j.request_id OR r.child_request_id=j.request_id)
 LEFT JOIN public.ai_assistant_messages src ON src.owner_principal_id=p.id AND src.thread_id=t.id AND src.id=coalesce(b.source_user_message_id,r.source_user_message_id) AND src.role='user'
 LEFT JOIN public.ai_image_jobs i ON i.owner_principal_id=p.id AND i.thread_id=t.id AND i.request_id=coalesce(r.child_request_id,j.request_id) AND i.deleted_at IS NULL
 WHERE j.request_id=p_id AND ((p_kind='account' AND p.kind='account' AND p.account_id=p_target AND j.account_id=p_target)
 OR (p_kind='student' AND p.kind='student_seat' AND p.seat_id=p_target AND j.seat_id=p_target));
 IF result IS NULL THEN RETURN '{}'::jsonb; END IF;
 PERFORM public.crm_audit(p_actor,p_kind,p_target,NULL,CASE WHEN p_image THEN 'crm.request.image.read' ELSE 'crm.request.read' END,NULL,p_request,NULL,jsonb_build_object('requestId',p_id));
 RETURN result;
END $$;

CREATE FUNCTION public.crm_classes(p_actor uuid,p_kind varchar,p_target uuid,p_request text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin'
 OR public.crm_subject_allowed(p_actor,p_kind,p_target,NULL) IS NOT TRUE THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 WITH links AS (
  SELECT c.id,c.title,c.status,c.tenant_id,s.id seat,s.display_label label,s.status access,'student'::text relation
   FROM public.classroom_student_seats s JOIN public.classrooms c ON c.id=s.classroom_id AND c.tenant_id=s.tenant_id
   WHERE (p_kind='student' AND s.id=p_target) OR (p_kind='account' AND s.account_id=p_target)
  UNION ALL
  SELECT c.id,c.title,c.status,c.tenant_id,NULL::uuid,NULL,NULL,m.member_role
   FROM public.classroom_memberships m JOIN public.classrooms c ON c.id=m.classroom_id AND c.tenant_id=m.tenant_id
   WHERE p_kind='account' AND m.account_id=p_target AND (m.member_role<>'student' OR NOT EXISTS(
    SELECT 1 FROM public.classroom_student_seats s WHERE s.classroom_id=c.id AND s.account_id=p_target))
 ), expanded AS (
  SELECT l.*,p.id principal FROM links l LEFT JOIN public.principals p ON (l.seat IS NOT NULL AND p.kind='student_seat' AND p.seat_id=l.seat)
   OR (l.seat IS NULL AND p.kind='account' AND p.account_id=p_target)
 ), work AS MATERIALIZED (
  -- A seat's own projects are personal projects, often without a classroom_id.
  -- Resolve assignments by their exact seat and handout, including course runs.
  SELECT l.seat,w.project_id,coalesce(t.title,pr.title) title,pr.module_key,owner.kind='account' personal,
         coalesce(w.submitted_at,w.started_at) at_time,w.submitted_at IS NOT NULL submitted
    FROM expanded l CROSS JOIN LATERAL (
     SELECT old.project_id,old.assignment_id,old.started_at,old.submitted_at
       FROM public.classroom_assignment_work old
       WHERE old.seat_id=l.seat AND old.tenant_id=l.tenant_id
         AND NOT EXISTS (SELECT 1 FROM public.learning_project_origins o WHERE o.project_id=old.project_id)
     UNION ALL
     SELECT o.project_id,r.source_classroom_assignment_id,o.created_at,sub.submitted_at
       FROM public.learning_project_origins o
       JOIN public.activity_runs r ON r.id=o.activity_run_id AND r.tenant_id=o.school_tenant_id
          AND r.school_id=o.school_id AND r.classroom_id=l.id AND r.learning_activity_version_id=o.learning_activity_version_id
       JOIN public.activity_participations part ON part.id=o.participation_id AND part.tenant_id=r.tenant_id
          AND part.school_id=r.school_id AND part.activity_run_id=r.id AND part.learner_identity_id=o.learner_identity_id
       JOIN public.principals actor ON actor.id=o.owner_principal_id
       LEFT JOIN LATERAL (
         SELECT s.submitted_at FROM public.learning_attempts a
          JOIN public.learning_submissions s ON s.attempt_id=a.id AND s.tenant_id=a.tenant_id
          WHERE a.activity_participation_id=part.id AND a.tenant_id=l.tenant_id AND a.seat_id=l.seat
            AND a.classroom_id=l.id AND a.classroom_assignment_id=r.source_classroom_assignment_id
            AND a.learner_identity_id=o.learner_identity_id AND a.state<>'invalidated'
            AND s.project_id=o.project_id AND s.project_tenant_id=o.project_tenant_id
          ORDER BY s.submitted_at DESC LIMIT 1
       ) sub ON true
       WHERE o.school_tenant_id=l.tenant_id AND l.seat IS NOT NULL AND (
         (actor.kind='student_seat' AND actor.seat_id=l.seat)
         OR (p_kind='account' AND actor.kind='account' AND actor.account_id=p_target AND EXISTS (
           SELECT 1 FROM public.learner_identity_links sl JOIN public.learner_identity_links al
             ON al.learner_identity_id=sl.learner_identity_id AND al.tenant_id=sl.tenant_id AND al.school_id=sl.school_id
           WHERE sl.tenant_id=l.tenant_id AND sl.school_id=o.school_id AND sl.learner_identity_id=o.learner_identity_id
             AND sl.seat_id=l.seat AND sl.status='active' AND al.account_id=p_target AND al.status='active')))
    ) w JOIN public.classroom_assignments a ON a.id=w.assignment_id AND a.tenant_id=l.tenant_id AND a.classroom_id=l.id
    JOIN public.projects pr ON pr.id=w.project_id
    JOIN public.principals owner ON owner.id=pr.owner_principal_id
    LEFT JOIN public.teacher_assignments t ON t.id=a.assignment_id AND t.tenant_id=a.tenant_id
    WHERE l.seat IS NOT NULL AND ((owner.kind='student_seat' AND owner.seat_id=l.seat
       AND pr.tenant_id=l.tenant_id AND (pr.classroom_id IS NULL OR pr.classroom_id=l.id))
       OR (p_kind='account' AND owner.kind='account' AND owner.account_id=p_target))
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'title',l.title,'status',l.status,'role',l.relation,'seatId',l.seat,'name',l.label,'access',l.access,
   'projects',(SELECT count(*) FROM public.projects p WHERE p.owner_principal_id=l.principal AND p.tenant_id=l.tenant_id
        AND (p.classroom_id=l.id OR (l.seat IS NOT NULL AND p.classroom_id IS NULL)))
        +(SELECT count(*) FROM work w WHERE w.seat=l.seat AND w.personal),
   'requests',CASE WHEN l.seat IS NOT NULL THEN (SELECT count(*) FROM public.ai_usage_journal j WHERE j.owner_principal_id=l.principal AND j.seat_id=l.seat) END,
   'assignments',(SELECT count(*) FROM public.classroom_assignments a WHERE a.tenant_id=l.tenant_id AND a.classroom_id=l.id),
   'work',coalesce((SELECT jsonb_agg(jsonb_build_object('projectId',w.project_id,'title',w.title,'module',w.module_key,
             'personal',w.personal,'at',w.at_time,'submitted',w.submitted) ORDER BY w.at_time DESC,w.project_id)
       FROM work w WHERE w.seat=l.seat),'[]'::jsonb),
   'actions',coalesce((SELECT jsonb_agg(jsonb_build_object('at',e.occurred_at,'action',e.action,'title',e.project_title,'count',e.occurrence_count) ORDER BY e.occurred_at DESC,e.id)
     FROM (SELECT e.id,e.occurred_at,e.action,e.project_title,e.occurrence_count
       FROM public.classroom_activity_events e WHERE e.classroom_id=l.id AND e.tenant_id=l.tenant_id
     AND ((l.seat IS NOT NULL AND e.seat_id=l.seat AND (e.actor_principal_id=l.principal
        OR (p_kind='account' AND EXISTS (SELECT 1 FROM public.principals actor WHERE actor.id=e.actor_principal_id
             AND actor.kind='account' AND actor.account_id=p_target))))
        OR (l.seat IS NULL AND e.actor_principal_id=l.principal))
     UNION ALL
     SELECT a.id,coalesce(a.invalidated_at,a.evaluated_at,a.submitted_at,a.started_at),'attempt.'||a.state,
            v.title||' · попытка '||a.attempt_number,1
       FROM public.learning_attempts a JOIN public.learning_activity_versions v
         ON v.tenant_id=a.tenant_id AND v.id=a.learning_activity_version_id
       WHERE a.tenant_id=l.tenant_id AND a.classroom_id=l.id AND a.seat_id=l.seat
     ORDER BY occurred_at DESC,id LIMIT 20) e),'[]'::jsonb)
 ) ORDER BY l.title,l.id,l.seat),'[]'::jsonb) INTO result FROM expanded l;
 PERFORM public.crm_audit(p_actor,p_kind,p_target,NULL,'crm.classes.read',NULL,p_request,NULL,NULL);
 RETURN jsonb_build_object('items',result);
END $$;

-- Enrich only the already authorized page. Do not copy message text into analytics.
CREATE FUNCTION public.crm_content_named(p_actor uuid,p_kind varchar,p_target uuid,p_class uuid,p_category varchar,p_limit integer,p_cursor jsonb,p_request varchar,p_module text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; v_at timestamptz:=statement_timestamp(); v_time timestamptz; v_id uuid; fingerprint text; v_owner uuid; v_counts jsonb;
BEGIN
 IF p_category IS DISTINCT FROM 'projects' OR p_module IS NULL THEN
  result:=public.crm_content_page(p_actor,p_kind,p_target,p_class,p_category,p_limit,p_cursor,p_request);
 END IF;
 IF p_category='projects' THEN
   IF public.crm_subject_allowed(p_actor,p_kind,p_target,p_class) IS NOT TRUE THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
   SELECT id INTO v_owner FROM public.principals p WHERE (p_kind='account' AND p.kind='account' AND p.account_id=p_target)
      OR (p_kind='student' AND p.kind='student_seat' AND p.seat_id=p_target);
   SELECT coalesce(jsonb_object_agg(module_key,n),'{}'::jsonb) INTO v_counts FROM
     (SELECT module_key,count(*) n FROM public.projects WHERE owner_principal_id=v_owner
       AND (p_class IS NULL OR classroom_id=p_class) GROUP BY module_key) AS modules;
   IF p_module IS NOT NULL THEN
    IF p_module !~ '^[a-z0-9_-]{1,64}$' OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'CRM_INVALID' USING ERRCODE='22023'; END IF;
    fingerprint:=md5(jsonb_build_array('projects',p_actor,p_kind,p_target,p_class,p_module,p_limit)::text);
    IF p_cursor IS NOT NULL THEN
     BEGIN
      v_at:=(p_cursor->>'asOf')::timestamptz; v_time:=(p_cursor->>'at')::timestamptz;v_id:=(p_cursor->>'id')::uuid;
      IF jsonb_typeof(p_cursor)<>'object' OR p_cursor-ARRAY['asOf','at','id','key']<>'{}'::jsonb OR p_cursor->>'key' IS DISTINCT FROM fingerprint
       OR v_id IS NULL OR v_at IS NULL OR v_time IS NULL OR NOT isfinite(v_time) OR v_time>v_at
       OR v_at NOT BETWEEN statement_timestamp()-interval '1 hour' AND statement_timestamp() THEN RAISE EXCEPTION 'cursor'; END IF;
     EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'CRM_CURSOR_INVALID' USING ERRCODE='22023'; END;
    END IF;
    WITH batch AS MATERIALIZED (
      SELECT p.id,p.tenant_id,p.title,p.created_at,p.status,p.classroom_id
      FROM public.projects p WHERE p.owner_principal_id=v_owner AND p.module_key=p_module
      AND (p_class IS NULL OR p.classroom_id=p_class) AND p.created_at<=v_at AND (v_time IS NULL OR (p.created_at,p.id)<(v_time,v_id))
      ORDER BY p.created_at DESC,p.id DESC LIMIT p_limit+1
    ), page AS MATERIALIZED (SELECT * FROM batch ORDER BY created_at DESC,id DESC LIMIT p_limit)
    SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('id',p.id,'title',p.title,'module',p_module,
      'status',p.status,'classId',p.classroom_id,'occurredAt',p.created_at,'updatedAt',coalesce(d.updated_at,p.created_at),
      'snapshotRevision',s.source_revision,'usage',public.project_card_usage(p.id,p.tenant_id,v_owner)) ORDER BY p.created_at DESC,p.id DESC),'[]'::jsonb),
      'next',CASE WHEN (SELECT count(*) FROM batch)>p_limit THEN
        (SELECT jsonb_build_object('key',fingerprint,'asOf',v_at,'at',created_at,'id',id) FROM page ORDER BY created_at,id LIMIT 1) END) INTO result
     FROM page p LEFT JOIN public.project_drafts d ON d.project_id=p.id AND d.tenant_id=p.tenant_id
     LEFT JOIN public.project_snapshots s ON s.project_id=p.id AND s.tenant_id=p.tenant_id;
    PERFORM public.crm_audit(p_actor,p_kind,p_target,p_class,'crm.projects.read',NULL,p_request,NULL,jsonb_build_object('module',p_module));
   END IF;
   result:=result||jsonb_build_object('modules',v_counts);
 END IF;
 IF p_category='messages' THEN
   result:=jsonb_set(result,'{items}',coalesce((SELECT jsonb_agg(v.item||jsonb_build_object('title',t.title) ORDER BY v.idx)
   FROM jsonb_array_elements(result->'items') WITH ORDINALITY AS v(item,idx)
   LEFT JOIN public.ai_assistant_threads t ON t.id=(v.item->>'threadId')::uuid),'[]'::jsonb));
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.crm_requests(uuid,varchar,uuid,date,date,text,integer,jsonb,text), public.crm_request_read(uuid,varchar,uuid,uuid,boolean,text),public.crm_classes(uuid,varchar,uuid,text),public.crm_content_named(uuid,varchar,uuid,uuid,varchar,integer,jsonb,varchar,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_requests(uuid,varchar,uuid,date,date,text,integer,jsonb,text), public.crm_request_read(uuid,varchar,uuid,uuid,boolean,text),public.crm_classes(uuid,varchar,uuid,text),public.crm_content_named(uuid,varchar,uuid,uuid,varchar,integer,jsonb,varchar,text) TO asalab_app;
