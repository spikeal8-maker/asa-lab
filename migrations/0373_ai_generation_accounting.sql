-- Public price lists are reference data. Charges are only accepted from
-- provider receipts, never inferred from today's rates or from a missing rate.
ALTER TABLE public.ai_polza_models ADD COLUMN prices jsonb;
ALTER TABLE public.ai_polza_catalog_state ADD COLUMN media_defaults jsonb NOT NULL DEFAULT '{}';

DO $catalog$
DECLARE sig text; marker text; insertion text; definition text;
BEGIN
 FOR sig,marker,insertion IN SELECT * FROM (VALUES
  ('public.ai_polza_catalog_runtime()', $x$'mediaKinds',c.media_kinds$x$, $x$'mediaKinds',c.media_kinds,'defaults',c.media_defaults$x$),
  ('public.ai_polza_catalog_runtime()', $x$'media',m.media_profile$x$, $x$'media',m.media_profile,'prices',m.prices$x$),
  ('public.ai_polza_catalog_apply(uuid,bigint,jsonb)', 'UPDATE public.ai_polza_models SET media_profile=m', $x$UPDATE public.ai_polza_models SET prices=m->'prices' WHERE id=m->>'id';
  UPDATE public.ai_polza_models SET media_profile=m$x$),
  ('public.ai_polza_discover(bigint,bigint,jsonb)', 'GET DIAGNOSTICS changed=ROW_COUNT;', $x$GET DIAGNOSTICS changed=ROW_COUNT;
  UPDATE public.ai_polza_models a SET prices=m->'prices' FROM jsonb_array_elements(p_models) m
   WHERE a.id=m->>'id' AND a.kind=m->>'kind' AND a.prices IS DISTINCT FROM m->'prices';
  IF FOUND THEN changed:=changed+1; END IF;$x$)
 ) changes LOOP
  definition:=pg_get_functiondef(sig::regprocedure);
  IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Unexpected catalogue function %',sig; END IF;
  EXECUTE replace(definition,marker,insertion);
 END LOOP;
END
$catalog$;

CREATE FUNCTION public.ai_polza_choose(p_actor uuid,p_version bigint,p_ids jsonb,p_kinds jsonb,p_defaults jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- Existing checks also lock the catalogue and audit the choice.
 PERFORM public.ai_polza_media_select(p_actor,p_version,p_ids,p_kinds);
 IF jsonb_typeof(p_defaults) IS DISTINCT FROM 'object' OR EXISTS(
   SELECT 1 FROM jsonb_each_text(p_defaults) d WHERE d.key NOT IN ('image','audio','video','3d')
   OR NOT EXISTS (SELECT 1 FROM public.ai_polza_models m WHERE m.kind=d.key AND m.id=d.value
     AND m.active AND m.selected AND m.media_profile IS NOT NULL))
 THEN RAISE EXCEPTION 'AI_POLZA_INVALID' USING ERRCODE='22023'; END IF;
 UPDATE public.ai_polza_catalog_state SET media_defaults=p_defaults WHERE singleton_key;
END $$;
REVOKE ALL ON FUNCTION public.ai_polza_choose(uuid,bigint,jsonb,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_polza_choose(uuid,bigint,jsonb,jsonb,jsonb) TO asalab_app;

ALTER TABLE public.ai_usage_journal ADD COLUMN cost_rub numeric(24,10) CHECK (cost_rub>=0);
CREATE FUNCTION public.ai_usage_finish_priced(p_owner uuid,p_request uuid,p_status varchar,p_error varchar,p_input bigint,p_output bigint,p_model varchar,p_cost numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF public.ai_usage_finish(p_owner,p_request,p_status,p_error,p_input,p_output,p_model) IS NOT TRUE THEN RETURN false; END IF;
 UPDATE public.ai_usage_journal SET cost_rub=p_cost
 WHERE owner_principal_id=p_owner AND request_id=p_request AND provider='polza' AND cost_rub IS NULL AND p_cost BETWEEN 0 AND 9999999999999;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ai_usage_finish_priced(uuid,uuid,varchar,varchar,bigint,bigint,varchar,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_usage_finish_priced(uuid,uuid,varchar,varchar,bigint,bigint,varchar,numeric) TO asalab_app;

-- Parallel ledger with independent request IDs so a client-supplied media UUID
-- can never shadow a chat. Survives deletion of the original prompt or thread.
-- No change to chat admission, quota or reservation queries.
CREATE TABLE public.ai_media_receipts (
 LIKE public.ai_usage_journal,
 source_id uuid NOT NULL,
 PRIMARY KEY(owner_principal_id,operation,source_id),
 UNIQUE (request_id),
 CHECK (operation IN ('image','video','audio','3d','stt')),
 CHECK ((account_id IS NOT NULL)<>(seat_id IS NOT NULL)),
 CHECK (cost_rub>=0)
);
CREATE INDEX ai_media_receipts_recent ON public.ai_media_receipts(admitted_at DESC,owner_principal_id,request_id);
CREATE INDEX ai_media_receipts_actor ON public.ai_media_receipts(owner_principal_id,admitted_at DESC);
ALTER TABLE public.ai_media_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_media_receipts FROM PUBLIC,asalab_app;

CREATE VIEW public.ai_report_journal AS
 SELECT j.*,NULL::uuid source_id FROM public.ai_usage_journal j
 UNION ALL SELECT r.* FROM public.ai_media_receipts r;
REVOKE ALL ON public.ai_report_journal FROM PUBLIC,asalab_app;

ALTER TABLE public.ai_polza_media_jobs ADD COLUMN usage_receipt jsonb;
CREATE FUNCTION public.ai_record_media() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE done boolean:=NEW.status IN ('completed','failed','unknown'); stamp timestamptz:=clock_timestamp();
BEGIN
 INSERT INTO public.ai_media_receipts AS r(owner_principal_id,account_id,seat_id,thread_id,source_id,request_id,
  admitted_at,started_at,operation,transport,provider,requested_model,actual_model,status,finished_at,duration_ms,cost_rub,input_tokens,output_tokens)
 SELECT p.id,p.account_id,p.seat_id,NEW.thread_id,NEW.request_id,gen_random_uuid(),
  NEW.created_at,NEW.created_at,NEW.kind,'json','polza',NEW.model,NEW.model,
  CASE NEW.status WHEN 'completed' THEN 'succeeded' WHEN 'failed' THEN 'failed' WHEN 'unknown' THEN 'stopped' ELSE 'running' END,
  CASE WHEN done THEN stamp END,CASE WHEN done THEN greatest(0,round(extract(epoch FROM (stamp-NEW.created_at))*1000)) END,
  (NEW.usage_receipt->>'costRub')::numeric,(NEW.usage_receipt->>'inputTokens')::bigint,(NEW.usage_receipt->>'outputTokens')::bigint
 FROM public.principals p WHERE p.id=NEW.owner_principal_id
 ON CONFLICT(owner_principal_id,operation,source_id) DO UPDATE
 SET status=excluded.status,finished_at=excluded.finished_at,duration_ms=excluded.duration_ms,
     cost_rub=coalesce(excluded.cost_rub,r.cost_rub),input_tokens=coalesce(excluded.input_tokens,r.input_tokens),
     output_tokens=coalesce(excluded.output_tokens,r.output_tokens);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ai_record_media() FROM PUBLIC;
CREATE TRIGGER ai_record_media AFTER INSERT OR UPDATE OF status,usage_receipt ON public.ai_polza_media_jobs
FOR EACH ROW EXECUTE FUNCTION public.ai_record_media();

-- Backfill metadata without touching originals. Old speech admissions lack a
-- result, a known model and a charge, so they are not counted as successful.
INSERT INTO public.ai_media_receipts(owner_principal_id,account_id,seat_id,thread_id,source_id,request_id,
 admitted_at,started_at,operation,transport,provider,requested_model,actual_model,status)
 SELECT p.id,p.account_id,p.seat_id,j.thread_id,j.request_id,gen_random_uuid(),j.created_at,j.created_at,
 j.kind,'json','polza',j.model,j.model,
 CASE j.status WHEN 'completed' THEN 'succeeded' WHEN 'failed' THEN 'failed' WHEN 'unknown' THEN 'stopped' ELSE 'running' END
 FROM public.ai_polza_media_jobs j JOIN public.principals p ON p.id=j.owner_principal_id;
INSERT INTO public.ai_media_receipts(owner_principal_id,account_id,seat_id,source_id,request_id,admitted_at,operation,transport,provider,status)
 SELECT p.id,p.account_id,p.seat_id,j.request_id,gen_random_uuid(),j.admitted_at,'stt','json','polza','stopped'
 FROM public.ai_polza_stt_attempts j JOIN public.principals p ON p.id=j.owner_principal_id;

DO $receipt$
DECLARE src text:=pg_get_functiondef('public.ai_polza_media_finish(uuid,uuid,uuid,jsonb)'::regprocedure);
BEGIN
 IF strpos(src,'status=p_result')=0 THEN RAISE EXCEPTION 'Unexpected media finish'; END IF;
 EXECUTE replace(src,'status=p_result',$inject$usage_receipt=coalesce(j.usage_receipt,'{}'::jsonb)||jsonb_strip_nulls(jsonb_build_object(
   'costRub',p_result->'costRub','inputTokens',p_result->'inputTokens','outputTokens',p_result->'outputTokens')),
  status=p_result$inject$);
END
$receipt$;

CREATE FUNCTION public.ai_polza_recording_priced(p_owner uuid,p_thread uuid,p_request uuid,p_bytes bytea,p_receipt jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE public.ai_polza_media_jobs SET status='completed',recording=p_bytes,result_url=NULL,
 usage_receipt=jsonb_build_object('costRub',p_receipt->'costRub','inputTokens',p_receipt->'inputTokens','outputTokens',p_receipt->'outputTokens')
 WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_request AND kind='audio'
 AND status IN ('submitting','processing') AND p_bytes IS NOT NULL;
$$;
CREATE FUNCTION public.ai_polza_stt_finish(p_owner uuid,p_request uuid,p_model text,p_ok boolean,p_cost numeric)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO public.ai_media_receipts(owner_principal_id,account_id,seat_id,source_id,request_id,admitted_at,started_at,finished_at,
  duration_ms,operation,transport,provider,requested_model,actual_model,status,cost_rub)
 SELECT p.id,p.account_id,p.seat_id,j.request_id,gen_random_uuid(),j.admitted_at,j.admitted_at,statement_timestamp(),
 greatest(0,round(extract(epoch FROM (statement_timestamp()-j.admitted_at))*1000)),'stt','json','polza','polza/'||p_model,'polza/'||p_model,
 CASE WHEN p_ok THEN 'succeeded' ELSE 'failed' END,p_cost
 FROM public.ai_polza_stt_attempts j JOIN public.principals p ON p.id=j.owner_principal_id
 WHERE p.id=p_owner AND j.request_id=p_request ON CONFLICT DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.ai_polza_recording_priced(uuid,uuid,uuid,bytea,jsonb),public.ai_polza_stt_finish(uuid,uuid,text,boolean,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_polza_recording_priced(uuid,uuid,uuid,bytea,jsonb),public.ai_polza_stt_finish(uuid,uuid,text,boolean,numeric) TO asalab_app;

-- Aggregate only the caller's time window and, for individual cards, only the
-- requested principal type. A linked seat never opens a personal account.
CREATE FUNCTION public.ai_charge_groups(lo timestamptz,hi timestamptz,subject_kind text DEFAULT NULL,subject uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.requests DESC,b.kind),'[]'::jsonb) FROM (
   SELECT CASE WHEN operation IN ('chat','regeneration') THEN 'chat' ELSE coalesce(operation,'other') END kind,
      count(*) requests,count(*) FILTER(WHERE status='succeeded') completed,count(*) FILTER(WHERE status='failed') failed,
      sum(input_tokens)::text input,sum(output_tokens)::text output,sum(cost_rub)::text "costRub",
      count(*) FILTER(WHERE cost_rub IS NULL AND coalesce(provider,'') NOT IN ('comfyui','llamacpp-local','ollama')) unpriced,
      count(*) FILTER(WHERE provider IN ('comfyui','llamacpp-local','ollama')) local
   FROM public.ai_report_journal
   WHERE admitted_at>=lo AND admitted_at<hi AND admitted_at<=statement_timestamp()
     AND (subject IS NULL OR (subject_kind='account' AND account_id=subject AND seat_id IS NULL)
       OR (subject_kind='student' AND seat_id=subject AND account_id IS NULL))
   GROUP BY 1
 ) b
$$;
REVOKE ALL ON FUNCTION public.ai_charge_groups(timestamptz,timestamptz,text,uuid) FROM PUBLIC,asalab_app;

-- Recheck class membership on every page and detail read. Only the platform
-- administrator may request a global page or an account's private history.
CREATE FUNCTION public.crm_ai_reader(actor uuid,kind varchar,target uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN public.admin_authorized_role(actor,'platform',NULL)='platform_admin'
   THEN (kind IS NULL AND target IS NULL) OR public.crm_subject_allowed(actor,kind,target,NULL)
   ELSE kind='student' AND target IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.classroom_student_seats s WHERE s.id=target
      AND public.ai_classroom_access_teacher(actor,s.classroom_id,false) IS TRUE
      AND public.crm_subject_allowed(actor,'student',target,s.classroom_id) IS TRUE)
 END;
$$;
REVOKE ALL ON FUNCTION public.crm_ai_reader(uuid,varchar,uuid) FROM PUBLIC,asalab_app;

CREATE FUNCTION public.crm_avatar(p_actor uuid,p_kind varchar,p_target uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_kind NOT IN ('student','account') OR p_target IS NULL OR public.crm_subject_allowed(p_actor,p_kind,p_target,
   (SELECT classroom_id FROM public.classroom_student_seats WHERE id=p_target AND p_kind='student')) IS NOT TRUE
 THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 IF p_kind='account' THEN
   SELECT jsonb_build_object('dataUrl',avatar_data_url) INTO result FROM public.profiles WHERE account_id=p_target;
 ELSE
   SELECT jsonb_build_object('builtinKey',avatar_key) INTO result FROM public.classroom_student_seats WHERE id=p_target;
 END IF;
 RETURN coalesce(result,'{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.crm_avatar(uuid,varchar,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_avatar(uuid,varchar,uuid) TO asalab_app;

-- Keep the original authorization, bounded time ranges, audit, keysets and
-- deduplication of linked accounts in the established read models.
DO $reports$
DECLARE sig text; src text; before_sql text; after_sql text;
BEGIN
 FOREACH sig IN ARRAY ARRAY[
 'ai_usage_analytics(uuid,date,date)',
 'ai_usage_overview(uuid,timestamptz)',
 'admin_get_ai_dashboard_usage(uuid,timestamptz,timestamptz,integer)',
 'admin_user_catalog_v2(uuid,varchar,uuid,varchar,varchar,varchar,varchar,varchar,integer,jsonb,jsonb,varchar)',
 'crm_user_dashboard(uuid,varchar,uuid,uuid,varchar,date,date)',
 'crm_seat_history(uuid,uuid,uuid,varchar,integer,jsonb,varchar)',
 'crm_classes(uuid,varchar,uuid,text)',
 'crm_requests(uuid,varchar,uuid,date,date,text,integer,jsonb,text)',
 'crm_request_read(uuid,varchar,uuid,uuid,boolean,text)',
 'crm_request_file(uuid,varchar,uuid,uuid,text,integer,text)'
 ] LOOP
   src:=pg_get_functiondef(('public.'||sig)::regprocedure);
   IF strpos(src,'public.ai_usage_journal')=0 THEN RAISE EXCEPTION 'Missing read model %',sig; END IF;
   src:=replace(src,'ai_usage_journal','ai_report_journal');
   IF split_part(sig,'(',1) IN ('crm_requests','crm_request_read','crm_request_file') THEN
     before_sql:=CASE WHEN sig LIKE 'crm_requests(%' THEN $old$public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin'
 OR (p_target IS NULL)<>(p_kind IS NULL) OR (p_target IS NOT NULL AND public.crm_subject_allowed(p_actor,p_kind,p_target,NULL) IS NOT TRUE)$old$
     ELSE $old$public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin'
 OR public.crm_subject_allowed(p_actor,p_kind,p_target,NULL) IS NOT TRUE$old$ END;
     IF strpos(src,before_sql)=0 THEN RAISE EXCEPTION 'Unexpected CRM gate %',sig; END IF;
     src:=replace(src,before_sql,'public.crm_ai_reader(p_actor,p_kind,p_target) IS NOT TRUE');
     src:=replace(src,'crm_audit(p_actor,p_kind,p_target,NULL,',
       $q$crm_audit(p_actor,p_kind,p_target,(SELECT classroom_id FROM public.classroom_student_seats WHERE id=p_target AND p_kind='student'),$q$);
   END IF;
   EXECUTE src;
 END LOOP;
 FOR sig,before_sql,after_sql IN SELECT * FROM (VALUES
 -- A school administrator can have correspondence access through an organization
 -- binding without the teaching permission required for the detailed journal.
 ('crm_card(uuid,varchar,uuid,uuid,varchar)', $q$'canEdit',v_platform$q$,
  $q$'canEdit',v_platform,'canReadAiRequests',public.crm_ai_reader(p_actor,p_kind,p_target) IS TRUE$q$),
 ('ai_usage_analytics(uuid,date,date)','RETURN result;', $q$RETURN result || jsonb_build_object('billing',public.ai_charge_groups(lo,hi));$q$),
 ('ai_usage_analytics(uuid,date,date)','count(*)-count(input_tokens)', $q$count(*) FILTER(WHERE input_tokens IS NULL AND coalesce(operation,'chat') IN ('chat','regeneration','image') AND (operation IS DISTINCT FROM 'image' OR provider IS DISTINCT FROM 'polza'))$q$),
 ('ai_usage_analytics(uuid,date,date)','count(*)-count(output_tokens)', $q$count(*) FILTER(WHERE output_tokens IS NULL AND coalesce(operation,'chat') IN ('chat','regeneration','image') AND (operation IS DISTINCT FROM 'image' OR provider IS DISTINCT FROM 'polza'))$q$),
 ('ai_usage_analytics(uuid,date,date)','requested_model model,actual_model,','requested_model model,actual_model,cost_rub,'),
 ('ai_usage_analytics(uuid,date,date)','sum(e.input_tokens)::text inp','sum(e.cost_rub)::text rub,sum(e.input_tokens)::text inp'),
 ('ai_usage_analytics(uuid,date,date)','sum(input_tokens)::text inp','sum(cost_rub)::text rub,count(*) FILTER(WHERE cost_rub IS NULL AND coalesce(provider,'''') NOT IN (''comfyui'',''llamacpp-local'',''ollama'')) unpriced,sum(input_tokens)::text inp'),
 ('ai_usage_analytics(uuid,date,date)', $q$'input',inp,$q$, $q$'costRub',rub,'input',inp,$q$),
 ('ai_usage_analytics(uuid,date,date)', $q$'input',m.inp,$q$, $q$'costRub',m.rub,'unpriced',m.unpriced,'input',m.inp,$q$),
 ('ai_usage_analytics(uuid,date,date)','requests DESC,model LIMIT 100','requests DESC,model'),
 ('admin_get_ai_dashboard_usage(uuid,timestamptz,timestamptz,integer)','RETURN v_result;', $q$RETURN v_result || jsonb_build_object('billing',public.ai_charge_groups(p_from,p_to));$q$),
 ('admin_get_ai_dashboard_usage(uuid,timestamptz,timestamptz,integer)','owner_principal_id, status',
   $q$coalesce('a:'||account_id::text,(SELECT 'a:'||cs.account_id::text FROM public.classroom_student_seats cs WHERE cs.id=ai_report_journal.seat_id),'s:'||seat_id::text) owner_principal_id, status$q$),
 ('crm_user_dashboard(uuid,varchar,uuid,uuid,varchar,date,date)','RETURN v_result;', $q$RETURN v_result || jsonb_build_object('billing',public.ai_charge_groups(v_from,v_at+interval '1 microsecond',p_kind,p_target));$q$),
 ('crm_requests(uuid,varchar,uuid,date,date,text,integer,jsonb,text)', $q$'input',j.input_tokens$q$, $q$'costRub',j.cost_rub::text,'input',j.input_tokens$q$),
 ('crm_seat_history(uuid,uuid,uuid,varchar,integer,jsonb,varchar)', $q$'inputTokens',u.input_tokens$q$, $q$'costRub',u.cost_rub::text,'inputTokens',u.input_tokens$q$),
 ('crm_request_read(uuid,varchar,uuid,uuid,boolean,text)', 'src.content,i.prompt)', $q$src.content,i.prompt,media.prompt),
   'media',CASE WHEN media.request_id IS NOT NULL THEN jsonb_build_object('kind',media.kind,'settings',media.settings,
     'url',CASE WHEN media.status='completed' AND media.result_url LIKE 'https://%' THEN media.result_url END,
     'preview',CASE WHEN media.status='completed' AND media.preview_url LIKE 'https://%' THEN media.preview_url END,
     'recording',media.recording IS NOT NULL) END$q$),
 ('crm_request_read(uuid,varchar,uuid,uuid,boolean,text)', 'LEFT JOIN public.ai_assistant_messages u ON',
   $q$LEFT JOIN public.ai_polza_media_jobs media ON media.owner_principal_id=p.id AND media.thread_id=t.id AND media.request_id=j.source_id AND media.kind=j.operation
 LEFT JOIN public.ai_assistant_messages u ON$q$)
 ) changes LOOP
   src:=pg_get_functiondef(('public.'||sig)::regprocedure);
   IF strpos(src,before_sql)=0 THEN RAISE EXCEPTION 'Unexpected report % at %',sig,before_sql; END IF;
   EXECUTE replace(src,before_sql,after_sql);
 END LOOP;
END
$reports$;

CREATE FUNCTION public.crm_ai_recording(p_actor uuid,p_kind varchar,p_target uuid,p_id uuid,p_request text)
RETURNS bytea LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb; audio bytea;
BEGIN
 info:=public.crm_request_read(p_actor,p_kind,p_target,p_id,false,p_request);
 IF info#>>'{media,recording}'='true' THEN
  SELECT public.ai_polza_recording(r.owner_principal_id,r.thread_id,r.source_id) INTO audio
  FROM public.ai_media_receipts r WHERE r.request_id=p_id AND r.operation='audio'
    AND ((p_kind='student' AND r.seat_id=p_target) OR (p_kind='account' AND r.account_id=p_target));
 END IF;
 RETURN coalesce(audio,''::bytea);
END $$;
REVOKE ALL ON FUNCTION public.crm_ai_recording(uuid,varchar,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_ai_recording(uuid,varchar,uuid,uuid,text) TO asalab_app;

-- Return the selected period's costs beside token counts only when the directory
-- was opened with AI filters. Ordinary directory rows remain people-only.
DO $directory$
DECLARE sig regprocedure:='public.admin_user_catalog_v2(uuid,varchar,uuid,varchar,varchar,varchar,varchar,varchar,integer,jsonb,jsonb,varchar)'::regprocedure;
 src text:=pg_get_functiondef(sig);
 before_sql text; after_sql text;
BEGIN
 FOR before_sql,after_sql IN SELECT * FROM (VALUES
 ('ai.covered ai_token_covered,','ai.covered ai_token_covered,ai.rub,ai.unpriced,'),
 ('sum(x.input_tokens)::text input_tokens', $x$sum(x.cost_rub)::text rub,count(*) FILTER (WHERE x.cost_rub IS NULL AND (x.legacy OR coalesce(x.provider,'') NOT IN ('ollama','llamacpp-local','comfyui'))) unpriced,sum(x.input_tokens)::text input_tokens$x$),
 ('false legacy,j.admitted_at at FROM','false legacy,j.admitted_at at,j.cost_rub,j.provider FROM'),
 ('true,q.created_at FROM','true,q.created_at,NULL::numeric,NULL::varchar FROM'),
 ($x$'aiInputTokens',input_tokens$x$, $x$'aiCharge',CASE WHEN p_scope='platform' AND (p_filters ?| ARRAY['aiFrom','aiModel','aiUse']) THEN jsonb_build_object('costRub',rub,'unpriced',unpriced) END,'aiInputTokens',input_tokens$x$)
 ) markers LOOP
   IF strpos(src,before_sql)=0 THEN RAISE EXCEPTION 'Unexpected directory field %',before_sql; END IF;
   src:=replace(src,before_sql,after_sql);
 END LOOP;
 EXECUTE src;
END
$directory$;
