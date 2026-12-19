-- Extend the existing catalog. New categories remain off until explicitly enabled.
ALTER TABLE public.ai_polza_models
 DROP CONSTRAINT ai_polza_models_kind_check,
 DROP CONSTRAINT ai_polza_models_selected_kind_check,
 ADD CONSTRAINT ai_polza_models_kind_check CHECK(kind IN ('chat','stt','image','video','3d','audio','other')),
 ADD CONSTRAINT ai_polza_models_selected_kind_check CHECK(NOT selected OR kind IN ('chat','stt','image','video','3d','audio'));
ALTER TABLE public.ai_polza_media_jobs
 DROP CONSTRAINT ai_polza_media_jobs_kind_check,
 ADD CONSTRAINT ai_polza_media_jobs_kind_check CHECK(kind IN ('image','video','3d','audio')),
 ADD COLUMN settings jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN edit_id uuid;

DO $migration$
DECLARE src text; updated text; signature text;
BEGIN
 FOREACH signature IN ARRAY ARRAY['public.ai_polza_catalog_apply(uuid,bigint,jsonb)',
   'public.ai_polza_models_select(uuid,bigint,jsonb)','public.ai_polza_media_select(uuid,bigint,jsonb,jsonb)'] LOOP
   src:=pg_get_functiondef(signature::regprocedure);
   updated:=replace(replace(src,'''video'',''3d''','''video'',''3d'',''audio'''),'"video","3d"','"video","3d","audio"');
   IF updated=src THEN RAISE EXCEPTION 'Unexpected media catalog baseline %',signature; END IF;
   EXECUTE updated;
 END LOOP;
END;$migration$;

CREATE OR REPLACE FUNCTION public.ai_polza_media_list(p_owner uuid,p_thread uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
   'requestId',j.request_id,'kind',j.kind,'model',j.model,'label',j.label,'prompt',j.prompt,'sourceId',j.source_id,
   'settings',j.settings,'editId',j.edit_id,'createdAt',j.created_at,'status',CASE WHEN j.status='submitting' AND j.created_at<now()-interval '2 min' THEN 'unknown' ELSE j.status END,
   'url',j.result_url,'preview',j.preview_url,'reason',j.reason
 )) ORDER BY j.created_at),'[]'::jsonb) FROM public.ai_polza_media_jobs j
 WHERE j.owner_principal_id=p_owner AND j.thread_id=p_thread AND public.ai_chat_owner_valid(p_owner)
$$;

CREATE FUNCTION public.ai_chat_media_begin(p_owner uuid,p_thread uuid,p_request uuid,p_model text,p_prompt text,p_source uuid,p_version bigint,p_revision bigint,p_settings jsonb,p_edit uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m public.ai_polza_models%ROWTYPE; s public.ai_polza_settings%ROWTYPE; c public.ai_polza_catalog_state%ROWTYPE;
 j public.ai_polza_media_jobs%ROWTYPE; lim integer; ref text; ts timestamptz;
BEGIN
 PERFORM public.ai_chat_require_generation(p_owner);
 SELECT paid_operations_per_hour INTO lim FROM public.ai_assistant_config WHERE singleton_key FOR UPDATE;
 SELECT * INTO s FROM public.ai_polza_settings WHERE singleton_key FOR SHARE;
 SELECT * INTO c FROM public.ai_polza_catalog_state WHERE singleton_key FOR SHARE;
 PERFORM 1 FROM public.ai_assistant_threads WHERE id=p_thread AND owner_principal_id=p_owner AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AI_SCOPE_DENIED';END IF;
 SELECT * INTO j FROM public.ai_polza_media_jobs WHERE owner_principal_id=p_owner AND request_id=p_request;
 IF FOUND THEN
   IF j.thread_id<>p_thread OR j.model<>p_model OR j.prompt<>p_prompt OR j.source_id IS DISTINCT FROM p_source OR j.settings IS DISTINCT FROM p_settings OR j.edit_id IS DISTINCT FROM p_edit THEN RAISE EXCEPTION 'AI_MEDIA_CONFLICT'; END IF;
   RETURN jsonb_build_object('dispatch',false);
 END IF;
 SELECT * INTO m FROM public.ai_polza_models WHERE id=p_model AND active AND selected AND kind IN ('image','video','3d','audio') AND media_profile IS NOT NULL;
 IF NOT FOUND OR s.enabled IS NOT TRUE OR s.api_key_ciphertext IS NULL OR s.revision IS DISTINCT FROM p_revision
   OR c.revision IS DISTINCT FROM p_version OR c.credential_fingerprint IS DISTINCT FROM s.key_fingerprint OR NOT(c.media_kinds ? m.kind)
 THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED';END IF;
 IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' OR EXISTS (
   SELECT 1 FROM jsonb_each(p_settings) setting WHERE NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(m.media_profile->'options') opt
     WHERE opt->>'key'=setting.key AND opt->'values' @> jsonb_build_array(setting.value)
   )
 ) THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED'; END IF;
 IF p_edit IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM public.ai_polza_media_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread
    AND request_id=p_edit AND kind=m.kind AND status='completed'
 ) THEN RAISE EXCEPTION 'AI_MEDIA_REFERENCE'; END IF;
 IF p_source IS NOT NULL THEN
  SELECT result_url INTO ref FROM public.ai_polza_media_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_source AND kind='image' AND status='completed';
  IF ref IS NULL THEN RAISE EXCEPTION 'AI_MEDIA_REFERENCE';END IF;
 END IF;
 IF (m.media_profile->>'source'='prompt' AND ((ref IS NOT NULL AND (m.media_profile->>'images') IS DISTINCT FROM 'true') OR length(trim(p_prompt))=0 OR length(p_prompt)>(m.media_profile->>'limit')::int))
 OR (m.media_profile->>'source'<>'prompt' AND (ref IS NULL OR p_prompt<>'')) THEN RAISE EXCEPTION 'AI_MEDIA_REFERENCE';END IF;
 ts:=clock_timestamp();
 IF coalesce(lim,0)=0 OR (SELECT count(*) FROM public.ai_paid_operation_quota WHERE created_at>ts-interval '1 hour')>=lim THEN RAISE EXCEPTION 'AI_PLATFORM_QUOTA_EXHAUSTED';END IF;
 IF EXISTS (SELECT 1 FROM public.ai_polza_media_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread AND
  ((status='submitting' AND created_at>ts-interval '2 min') OR (status='processing' AND created_at>ts-interval '30 min'))) THEN RAISE EXCEPTION 'AI_MEDIA_BUSY';END IF;
 INSERT INTO public.ai_paid_operation_quota(operation,created_at) VALUES('chat',ts);
 INSERT INTO public.ai_polza_media_jobs(owner_principal_id,thread_id,request_id,kind,model,label,prompt,source_id,fingerprint,settings,edit_id)
 VALUES(p_owner,p_thread,p_request,m.kind,m.id,m.label,p_prompt,p_source,s.key_fingerprint,p_settings,p_edit);
 UPDATE public.ai_assistant_threads SET updated_at=ts,title=CASE WHEN next_message_ordinal=0 AND title IN ('Новый чат','Новый диалог')
 THEN left(coalesce(nullif(p_prompt,''),'3D · '||m.label),110) ELSE title END WHERE id=p_thread;
 RETURN jsonb_build_object('dispatch',true,'reference',ref);
END;$$;

REVOKE ALL ON FUNCTION public.ai_chat_media_begin(uuid,uuid,uuid,text,text,uuid,bigint,bigint,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_chat_media_begin(uuid,uuid,uuid,text,text,uuid,bigint,bigint,jsonb,uuid) TO asalab_app;

-- Keep older API workers on the same atomic reservation and idempotency checks.
CREATE OR REPLACE FUNCTION public.ai_polza_media_begin(p_owner uuid,p_thread uuid,p_request uuid,p_model text,p_prompt text,p_source uuid,p_version bigint,p_revision bigint)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT public.ai_chat_media_begin(p_owner,p_thread,p_request,p_model,p_prompt,p_source,p_version,p_revision,'{}',NULL)
$$;
