-- Pin new tool writes to the admitting request. Manual edits never become
-- model responses. No user content or historical rows are rewritten.
ALTER TABLE public.ai_working_file_versions ADD COLUMN request_id uuid;
DO $migration$
DECLARE
  definition text:=pg_get_functiondef('public.ai_working_file_write_internal(uuid,uuid,text,integer,text,uuid,uuid,uuid,uuid,integer,text)'::regprocedure);
  before_write text:='operation_id,content,summary) VALUES(f.id,p_owner,n,p_expected,p_operation,p_content,p_summary)';
BEGIN
  IF strpos(definition,before_write)=0 THEN RAISE EXCEPTION 'Unexpected file writer'; END IF;
  EXECUTE replace(definition,before_write,'operation_id,content,summary,request_id) VALUES(f.id,p_owner,n,p_expected,p_operation,p_content,p_summary,p_request)');
END
$migration$;

-- Before 0349 the deterministic receipt (request + tool round) is the
-- only durable evidence of an edit. Never infer it from timestamps or head.
CREATE FUNCTION public.crm_file_revisions(p_owner uuid,p_thread uuid,p_id uuid)
RETURNS TABLE(file_id uuid,name varchar,version integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH receipts AS MATERIALIZED (
   SELECT (substr(hex,1,12)||'4'||substr(hex,14,3)||'8'||substr(hex,18,15))::uuid AS operation_id
   FROM (SELECT encode(sha256(convert_to(p_id::text||':working-file:'||i,'UTF8')),'hex') hex FROM generate_series(0,7) i) hashes
 )
 SELECT w.id,w.name,v.version
 FROM public.ai_working_files w
 JOIN public.ai_working_file_versions v ON v.file_id=w.id AND v.owner_principal_id=p_owner
 WHERE w.owner_principal_id=p_owner AND w.thread_id=p_thread AND (
   v.request_id=p_id OR (v.request_id IS NULL AND (
     (v.version=1 AND w.anchor_request_id=p_id AND w.source_message_id IS NULL)
     OR v.operation_id IN (SELECT operation_id FROM receipts)
     OR EXISTS(SELECT 1 FROM public.ai_image_file_bindings b WHERE b.owner_principal_id=p_owner AND b.thread_id=p_thread
         AND b.parent_request_id=p_id AND b.state='applied' AND b.operation_id=v.operation_id AND b.applied_version=v.version)
   ))
 )
$$;
REVOKE ALL ON FUNCTION public.crm_file_revisions(uuid,uuid,uuid) FROM PUBLIC,asalab_app;

DO $migration$
DECLARE
  definition text:=pg_get_functiondef('public.crm_request_read(uuid,varchar,uuid,uuid,boolean,text)'::regprocedure);
  before_files text:=$old$'version',w.head) ORDER BY w.name)
        FROM public.ai_working_files w WHERE w.owner_principal_id=p.id AND w.thread_id=t.id AND w.anchor_request_id=j.request_id$old$;
BEGIN
  IF strpos(definition,before_files)=0 THEN RAISE EXCEPTION 'Unexpected request reader'; END IF;
  EXECUTE replace(definition,before_files,$new$'version',w.version) ORDER BY w.name,w.version)
        FROM public.crm_file_revisions(p.id,t.id,j.request_id) w$new$);
END
$migration$;

CREATE FUNCTION public.crm_request_file(p_actor uuid,p_kind varchar,p_target uuid,p_id uuid,p_name text,p_version integer,p_request text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin'
 OR public.crm_subject_allowed(p_actor,p_kind,p_target,NULL) IS NOT TRUE THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 SELECT jsonb_build_object('name',w.name,'version',w.version,'content',v.content) INTO result
 FROM public.ai_usage_journal j JOIN public.principals p ON p.id=j.owner_principal_id
 JOIN public.ai_assistant_threads t ON t.id=j.thread_id AND t.owner_principal_id=p.id
 CROSS JOIN LATERAL public.crm_file_revisions(p.id,t.id,j.request_id) w
 JOIN public.ai_working_file_versions v ON v.file_id=w.file_id AND v.owner_principal_id=p.id AND v.version=w.version
 WHERE j.request_id=p_id AND w.name=p_name AND w.version=p_version AND (
   (p_kind='account' AND p.kind='account' AND p.account_id=p_target AND j.account_id=p_target)
   OR (p_kind='student' AND p.kind='student_seat' AND p.seat_id=p_target AND j.seat_id=p_target));
 IF result IS NULL THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 PERFORM public.crm_audit(p_actor,p_kind,p_target,NULL,'crm.request.file.read',NULL,p_request,NULL,jsonb_build_object('requestId',p_id,'version',p_version));
 RETURN result;
END
$$;
REVOKE ALL ON FUNCTION public.crm_request_file(uuid,varchar,uuid,uuid,text,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_request_file(uuid,varchar,uuid,uuid,text,integer,text) TO asalab_app;

-- One current account plus its explicitly linked seats counts as one person.
-- Rows and project ownership remain distinct. Do not correlate by name or age.
DO $migration$
DECLARE
  usage_sql text:=pg_get_functiondef('public.ai_usage_analytics(uuid,date,date)'::regprocedure);
  catalog_sql text:=pg_get_functiondef('public.admin_user_catalog_v2(uuid,varchar,uuid,varchar,varchar,varchar,varchar,varchar,integer,jsonb,jsonb,varchar)'::regprocedure);
  person text:=$person$CASE WHEN kind='account' THEN 'a:'||id::text ELSE coalesce((SELECT 'a:'||cs.account_id::text FROM public.classroom_student_seats cs WHERE cs.id=filtered.id),'s:'||id::text) END$person$;
  event_gate text:=$old$e.occurred_at>v_at-interval '30 days'$old$;
  marker text:=$old$'accounts',(SELECT count(*) FROM filtered WHERE kind='account')$old$;
BEGIN
  IF strpos(usage_sql,'SELECT owner_principal_id,thread_id,request_id,admitted_at')=0
     OR strpos(catalog_sql,marker)=0 OR strpos(catalog_sql,event_gate)=0 THEN RAISE EXCEPTION 'Unexpected analytics query'; END IF;
  usage_sql:=replace(usage_sql,'SELECT owner_principal_id,thread_id,request_id,admitted_at',
    $new$SELECT coalesce('a:'||account_id::text,(SELECT 'a:'||cs.account_id::text FROM public.classroom_student_seats cs WHERE cs.id=ai_usage_journal.seat_id),'s:'||seat_id::text) person_key,
      owner_principal_id,thread_id,request_id,admitted_at$new$);
  usage_sql:=replace(replace(usage_sql,'count(DISTINCT e.owner_principal_id)','count(DISTINCT e.person_key)'),
      'count(DISTINCT owner_principal_id)','count(DISTINCT person_key)');
  EXECUTE usage_sql;
  catalog_sql:=replace(catalog_sql,marker,marker||format($new$,
      'people',CASE WHEN p_scope='platform' THEN (SELECT count(DISTINCT %1$s) FROM filtered) END,
      'activePeople',CASE WHEN p_scope='platform' THEN (SELECT count(DISTINCT %1$s) FROM filtered
         WHERE activity_at>v_at-make_interval(days=>coalesce((p_filters->>'days')::integer,30)) AND activity_at<=v_at) END$new$,person));
  -- The activity sort and its keyset must use the same window as the filter.
  catalog_sql:=replace(catalog_sql,event_gate,
    $new$e.occurred_at>v_at-make_interval(days=>coalesce((p_filters->>'days')::integer,30))$new$);
  EXECUTE catalog_sql;
END
$migration$;

-- The five-argument legacy read remains compatible with its UTC clients.
CREATE FUNCTION public.crm_user_dashboard(p_actor uuid,p_kind varchar,p_target uuid,p_class uuid,p_request varchar,p_from date,p_to date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET timezone='Europe/Moscow' AS $$
DECLARE v_at timestamptz:=statement_timestamp(); v_from timestamptz;
 v_class uuid; v_rating jsonb; v_result jsonb;
BEGIN
 IF NOT coalesce(public.crm_subject_allowed(p_actor,p_kind,p_target,p_class),false)
 THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 IF p_kind='student' THEN
   SELECT classroom_id INTO v_class FROM public.classroom_student_seats WHERE id=p_target;
   IF p_class IS NOT NULL AND p_class IS DISTINCT FROM v_class
   THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
   SELECT item INTO v_rating FROM public.classroom_participant_metrics(v_class)
    WHERE item->>'seatId'=p_target::text;
 END IF;
 IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
    OR p_from < DATE '2000-01-01' OR p_to > current_date OR p_to-p_from NOT BETWEEN 0 AND 364
 THEN RAISE EXCEPTION 'CRM_PERIOD_INVALID' USING ERRCODE='22023'; END IF;
 v_from:=p_from::timestamptz;
 v_at:=least(v_at,(p_to+1)::timestamptz-interval '1 microsecond');
 WITH actors AS MATERIALIZED (
   SELECT id FROM public.principals WHERE
    (p_kind='account' AND kind='account' AND account_id=p_target) OR
    (p_kind='student' AND kind='student_seat' AND seat_id=p_target)
 ), owned AS MATERIALIZED (
   SELECT p.id,COALESCE(d.updated_at,p.created_at) AS updated_at,p.module_key
   FROM public.projects p JOIN actors a ON a.id=p.owner_principal_id
   LEFT JOIN public.project_drafts d ON d.project_id=p.id AND d.tenant_id=p.tenant_id
    WHERE p_kind='account' OR p.classroom_id=v_class
 ), events AS MATERIALIZED (
   SELECT e.id,e.occurred_at,e.event_type,e.module_key
   FROM public.product_analytics_events e
   WHERE ((p_kind='account' AND e.actor_kind='account' AND e.account_id=p_target)
      OR (p_kind='student' AND e.actor_kind='student' AND e.seat_id=p_target))
    AND e.occurred_at>=v_from AND e.occurred_at<=v_at
    AND coalesce(e.persisted_at,e.received_at,e.occurred_at)<=v_at
 ), latest_events AS MATERIALIZED (
   SELECT e.id::text key,e.occurred_at,e.event_type,e.module_key
   FROM public.product_analytics_events e
   WHERE ((p_kind='account' AND e.actor_kind='account' AND e.account_id=p_target)
      OR (p_kind='student' AND e.actor_kind='student' AND e.seat_id=p_target))
    AND e.occurred_at>=v_from AND e.occurred_at<=v_at AND coalesce(e.persisted_at,e.received_at,e.occurred_at)<=v_at
   ORDER BY e.occurred_at DESC,e.id DESC LIMIT 5
 ), ai AS MATERIALIZED (
   SELECT u.request_id,u.admitted_at,u.status,u.error_code,u.input_tokens,u.output_tokens,true detailed
   FROM public.ai_usage_journal u JOIN actors a ON a.id=u.owner_principal_id
   WHERE ((p_kind='account' AND u.account_id=p_target AND u.seat_id IS NULL)
       OR (p_kind='student' AND u.seat_id=p_target AND u.account_id IS NULL))
    AND u.admitted_at>=v_from AND u.admitted_at<=v_at
   UNION ALL
   SELECT q.request_id,q.created_at,'legacy_unknown',NULL,NULL,NULL,false
   FROM public.ai_assistant_request_quota q JOIN actors a ON a.id=q.owner_principal_id
   WHERE q.created_at>=v_from AND q.created_at<=v_at
    AND NOT EXISTS(SELECT 1 FROM public.ai_usage_journal u
      WHERE u.owner_principal_id=q.owner_principal_id AND u.request_id=q.request_id)
 ), latest_ai AS (
   SELECT key,occurred_at,'ai.request'::varchar event_type,'ai'::varchar module_key FROM (
     (SELECT u.request_id::text key,u.admitted_at occurred_at
      FROM public.ai_usage_journal u JOIN actors a ON a.id=u.owner_principal_id
      WHERE u.admitted_at>=v_from AND u.admitted_at<=v_at ORDER BY u.admitted_at DESC,u.request_id DESC LIMIT 5)
     UNION ALL
     (SELECT q.request_id::text key,q.created_at occurred_at
      FROM public.ai_assistant_request_quota q JOIN actors a ON a.id=q.owner_principal_id
      WHERE q.created_at>=v_from AND q.created_at<=v_at AND NOT EXISTS(SELECT 1 FROM public.ai_usage_journal u
        WHERE u.owner_principal_id=q.owner_principal_id AND u.request_id=q.request_id)
      ORDER BY q.created_at DESC,q.request_id DESC LIMIT 5)
   ) retained ORDER BY occurred_at DESC,key LIMIT 5
 ), latest_projects AS (
   SELECT id::text key,updated_at occurred_at,'project.updated'::varchar event_type,module_key
   FROM owned WHERE updated_at>=v_from AND updated_at<=v_at ORDER BY updated_at DESC,id DESC LIMIT 5
 ), actions AS MATERIALIZED (
   SELECT * FROM (SELECT * FROM latest_events UNION ALL SELECT * FROM latest_ai
     UNION ALL SELECT * FROM latest_projects) facts
   ORDER BY occurred_at DESC,event_type,key LIMIT 5
 ), seen AS (
   SELECT max(last_seen_at) at FROM public.sessions_v2 s JOIN actors a ON a.id=s.principal_id
    WHERE p_kind='account' AND s.last_seen_at BETWEEN v_from AND v_at
   UNION ALL SELECT max(last_seen_at) FROM public.classroom_student_sessions
    WHERE p_kind='student' AND seat_id=p_target AND last_seen_at BETWEEN v_from AND v_at
 ), event_days AS (
   SELECT occurred_at::date AS day,count(*) n FROM events GROUP BY occurred_at::date
 ), ai_days AS (
   SELECT admitted_at::date AS day,count(*) n FROM ai GROUP BY admitted_at::date
 ), days AS (
   SELECT v_from::date+n AS day FROM generate_series(0,p_to-p_from) n
 )
 SELECT jsonb_build_object(
   'generatedAt',statement_timestamp(),'period',jsonb_build_object('days',p_to-p_from+1,'timeZone','Europe/Moscow','from',v_from,'to',v_at),
   'lastSeenAt',greatest((SELECT max(at) FROM seen),(SELECT max(occurred_at) FROM latest_events)),
   'lastActionAt',(SELECT max(occurred_at) FROM actions),
   'totals',jsonb_build_object('projects',(SELECT count(*) FROM owned),
     'publications',(SELECT count(*) FROM (
       SELECT s.project_id FROM public.project_publication_state s JOIN owned o ON o.id=s.project_id
       UNION SELECT g.project_id FROM public.project_publications g JOIN owned o ON o.id=g.project_id
     ) retained_publications),
     'events',(SELECT count(*) FROM events),'aiRequests',(SELECT count(*) FROM ai),
     'aiErrors',(SELECT count(*) FROM ai WHERE status='failed' OR error_code IS NOT NULL),
     'inputTokens',(SELECT sum(input_tokens)::text FROM ai),
     'outputTokens',(SELECT sum(output_tokens)::text FROM ai)),
   'activity',(SELECT jsonb_agg(jsonb_build_object('date',d.day,'events',coalesce(e.n,0),
     'aiRequests',coalesce(a.n,0)) ORDER BY d.day) FROM days d
     LEFT JOIN event_days e ON e.day=d.day LEFT JOIN ai_days a ON a.day=d.day),
   'latestActions',coalesce((SELECT jsonb_agg(jsonb_build_object('occurredAt',occurred_at,
     'eventType',event_type,'module',module_key) ORDER BY occurred_at DESC,event_type,key) FROM actions),'[]'::jsonb),
   'rating',CASE WHEN p_kind='student' THEN jsonb_build_object('kind','classroom','value',v_rating->'score',
     'rank',v_rating->'rank','label','Рейтинг в классе',
     'periodDays',(public.classroom_participant_settings_json(v_class)->>'periodDays')::integer)
     ELSE jsonb_build_object('kind','not_configured','value',NULL,'rank',NULL,'periodDays',NULL,'label','Общий рейтинг пока не настроен') END,
   'coverage',jsonb_build_object('activityFrom',(SELECT min(occurred_at) FROM events),'limited',true,
     'aiDetailedRequests',(SELECT count(*) FROM ai WHERE detailed),
     'tokenRequests',(SELECT count(*) FROM ai WHERE input_tokens IS NOT NULL AND output_tokens IS NOT NULL))
 ) INTO v_result;
 PERFORM public.crm_audit(p_actor,p_kind,p_target,p_class,'crm.dashboard.read',NULL,p_request,NULL,NULL);
 RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_user_dashboard(uuid,varchar,uuid,uuid,varchar,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_user_dashboard(uuid,varchar,uuid,uuid,varchar,date,date) TO asalab_app;

-- Reauthorize every private Scratch asset, pin tenant, owner, project, revision,
-- asset reference, format, digest and length. A changed draft is not a fallback.
CREATE FUNCTION public.crm_scratch_asset(p_actor uuid,p_kind varchar,p_target uuid,p_class uuid,p_project uuid,p_version uuid,p_revision integer,p_asset text,p_format text)
RETURNS TABLE(tenant_id uuid,asset_id varchar,data_format varchar,sha256 varchar,size_bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.tenant_id,a.asset_id,a.data_format,a.sha256,b.size_bytes
 FROM public.projects p
 JOIN public.principals owner ON owner.id=p.owner_principal_id
 JOIN public.blocks_asset_aliases a ON a.tenant_id=p.tenant_id AND a.asset_id=p_asset AND a.data_format=p_format
 JOIN public.blocks_blobs b ON b.tenant_id=p.tenant_id AND b.sha256=a.sha256 AND b.data_format=a.data_format
 JOIN LATERAL (
   SELECT d.document_json FROM public.project_drafts d WHERE p_version IS NULL AND d.project_id=p.id AND d.tenant_id=p.tenant_id AND d.revision=p_revision
   UNION ALL
   SELECT v.document_json FROM public.project_versions v WHERE p_version IS NOT NULL AND v.project_id=p.id AND v.tenant_id=p.tenant_id AND v.id=p_version AND v.version_no=p_revision
 ) exact ON true
 WHERE p.id=p_project AND p.module_key='blocks' AND public.crm_subject_allowed(p_actor,p_kind,p_target,p_class)
   AND (p_class IS NULL OR p.classroom_id=p_class)
   AND ((p_kind='account' AND owner.kind='account' AND owner.account_id=p_target)
      OR (p_kind='student' AND owner.kind='student_seat' AND owner.seat_id=p_target))
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(exact.document_json->'assets') ref
     WHERE ref->>'assetId'=a.asset_id AND ref->>'dataFormat'=a.data_format AND ref->>'sha256'=a.sha256 AND ref->>'sizeBytes'=b.size_bytes::text)
$$;
REVOKE ALL ON FUNCTION public.crm_scratch_asset(uuid,varchar,uuid,uuid,uuid,uuid,integer,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_scratch_asset(uuid,varchar,uuid,uuid,uuid,uuid,integer,text,text) TO asalab_app;
