-- Media remains opt-in even when an administrator curated the old read-only catalog.
ALTER TABLE public.ai_polza_models
 DROP CONSTRAINT ai_polza_models_kind_check,
 DROP CONSTRAINT ai_polza_models_selected_kind_check,
 ADD CONSTRAINT ai_polza_models_kind_check CHECK(kind IN ('chat','stt','image','video','3d','other')),
 ADD CONSTRAINT ai_polza_models_selected_kind_check CHECK(NOT selected OR kind IN ('chat','stt','image','video','3d')),
 ADD COLUMN media_profile jsonb;
ALTER TABLE public.ai_polza_catalog_state ADD COLUMN media_kinds jsonb NOT NULL DEFAULT '[]';

-- Preserve the installed account checks, catalog CAS, limits and audit trail.
DO $migration$
DECLARE src text; updated text; old text; replacement text; signature text;
BEGIN
 FOR signature,old,replacement IN SELECT * FROM (VALUES
 ('public.ai_polza_catalog_apply(uuid,bigint,jsonb)', '''image'',''video'',''other''','''image'',''video'',''3d'',''other'''),
 ('public.ai_polza_catalog_apply(uuid,bigint,jsonb)', 'UPDATE public.ai_polza_models SET active=false;', 'UPDATE public.ai_polza_models SET active=false,media_profile=NULL;'),
 ('public.ai_polza_catalog_apply(uuid,bigint,jsonb)', 'END LOOP;'||chr(10)||' UPDATE public.ai_polza_catalog_state', ' UPDATE public.ai_polza_models SET media_profile=m->''media'' WHERE id=m->>''id'' AND kind IN (''image'',''video'',''3d''); END LOOP; UPDATE public.ai_polza_catalog_state'),
 ('public.ai_polza_models_select(uuid,bigint,jsonb)', '''stt'',''video''','''stt'',''video'',''3d'''),
 ('public.ai_polza_catalog_runtime()', '''checkedAt'',c.checked_at', '''checkedAt'',c.checked_at,''mediaKinds'',c.media_kinds'),
 ('public.ai_polza_catalog_runtime()', '''catalogMonth'',m.catalog_month','''catalogMonth'',m.catalog_month,''media'',m.media_profile')
 ) AS changes(signature,old,replacement) LOOP
   src:=replace(pg_get_functiondef(signature::regprocedure),chr(13),'');
   updated:=replace(src,old,replacement);
   IF updated=src THEN RAISE EXCEPTION 'Unexpected media catalog baseline %',signature; END IF;
   EXECUTE updated;
 END LOOP;
END;$migration$;

CREATE FUNCTION public.ai_polza_media_select(p_actor uuid,p_version bigint,p_ids jsonb,p_kinds jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jsonb_typeof(p_kinds) IS DISTINCT FROM 'array' OR NOT (p_kinds <@ '["image","video","3d"]'::jsonb) THEN
   RAISE EXCEPTION 'AI_POLZA_INVALID';
 END IF;
 PERFORM public.ai_polza_models_select(p_actor,p_version,p_ids);
 UPDATE public.ai_polza_catalog_state SET media_kinds=p_kinds WHERE singleton_key;
END;$$;

CREATE TABLE public.ai_polza_media_jobs (
 owner_principal_id uuid NOT NULL, thread_id uuid NOT NULL, request_id uuid NOT NULL,
 PRIMARY KEY(owner_principal_id,request_id),
 FOREIGN KEY(thread_id,owner_principal_id) REFERENCES public.ai_assistant_threads(id,owner_principal_id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('image','video','3d')), model text NOT NULL, label text NOT NULL,
 prompt varchar(3000) NOT NULL, source_id uuid, fingerprint text NOT NULL,
 status text NOT NULL DEFAULT 'submitting' CHECK(status IN ('submitting','processing','completed','failed','unknown')),
 remote_id varchar(192), result_url varchar(2048), preview_url varchar(2048), reason varchar(250),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), next_poll timestamptz
);
CREATE INDEX ai_polza_media_thread ON public.ai_polza_media_jobs(thread_id,created_at DESC);
ALTER TABLE public.ai_polza_media_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_polza_media_jobs FROM PUBLIC,asalab_app;

CREATE FUNCTION public.ai_polza_media_list(p_owner uuid,p_thread uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
   'requestId',j.request_id,'kind',j.kind,'model',j.model,'label',j.label,'prompt',j.prompt,'sourceId',j.source_id,
   'createdAt',j.created_at,'status',CASE WHEN j.status='submitting' AND j.created_at<now()-interval '2 min' THEN 'unknown' ELSE j.status END,
   'url',j.result_url,'preview',j.preview_url,'reason',j.reason
 )) ORDER BY j.created_at),'[]'::jsonb) FROM public.ai_polza_media_jobs j
 WHERE j.owner_principal_id=p_owner AND j.thread_id=p_thread AND public.ai_chat_owner_valid(p_owner)
$$;

CREATE FUNCTION public.ai_polza_media_begin(p_owner uuid,p_thread uuid,p_request uuid,p_model text,p_prompt text,p_source uuid,p_version bigint,p_revision bigint)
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
   IF j.thread_id<>p_thread OR j.model<>p_model OR j.prompt<>p_prompt OR j.source_id IS DISTINCT FROM p_source THEN RAISE EXCEPTION 'AI_MEDIA_CONFLICT'; END IF;
   RETURN jsonb_build_object('dispatch',false);
 END IF;
 SELECT * INTO m FROM public.ai_polza_models WHERE id=p_model AND active AND selected AND kind IN ('image','video','3d') AND media_profile IS NOT NULL;
 IF NOT FOUND OR s.enabled IS NOT TRUE OR s.api_key_ciphertext IS NULL OR s.revision IS DISTINCT FROM p_revision
   OR c.revision IS DISTINCT FROM p_version OR c.credential_fingerprint IS DISTINCT FROM s.key_fingerprint OR NOT(c.media_kinds ? m.kind)
 THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED';END IF;
 IF p_source IS NOT NULL THEN
  SELECT result_url INTO ref FROM public.ai_polza_media_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_source AND kind='image' AND status='completed';
  IF ref IS NULL THEN RAISE EXCEPTION 'AI_MEDIA_REFERENCE';END IF;
 END IF;
 IF (m.media_profile->>'source'='prompt' AND (ref IS NOT NULL OR length(trim(p_prompt))=0 OR length(p_prompt)>(m.media_profile->>'limit')::int))
 OR (m.media_profile->>'source'<>'prompt' AND (ref IS NULL OR p_prompt<>'')) THEN RAISE EXCEPTION 'AI_MEDIA_REFERENCE';END IF;
 ts:=clock_timestamp();
 IF coalesce(lim,0)=0 OR (SELECT count(*) FROM public.ai_paid_operation_quota WHERE created_at>ts-interval '1 hour')>=lim THEN RAISE EXCEPTION 'AI_PLATFORM_QUOTA_EXHAUSTED';END IF;
 IF EXISTS (SELECT 1 FROM public.ai_polza_media_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread AND
  ((status='submitting' AND created_at>ts-interval '2 min') OR (status='processing' AND created_at>ts-interval '30 min'))) THEN RAISE EXCEPTION 'AI_MEDIA_BUSY';END IF;
 INSERT INTO public.ai_paid_operation_quota(operation,created_at) VALUES('chat',ts);
 INSERT INTO public.ai_polza_media_jobs(owner_principal_id,thread_id,request_id,kind,model,label,prompt,source_id,fingerprint)
 VALUES(p_owner,p_thread,p_request,m.kind,m.id,m.label,p_prompt,p_source,s.key_fingerprint);
 UPDATE public.ai_assistant_threads SET updated_at=ts,title=CASE WHEN next_message_ordinal=0 AND title IN ('Новый чат','Новый диалог')
 THEN left(coalesce(nullif(p_prompt,''),'3D · '||m.label),110) ELSE title END WHERE id=p_thread;
 RETURN jsonb_build_object('dispatch',true,'reference',ref);
END;$$;

-- Read a provider job ID only after claiming a short polling lease. Never return it to the browser.
CREATE FUNCTION public.ai_polza_media_poll(p_owner uuid,p_thread uuid,p_request uuid,p_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.ai_polza_media_jobs%ROWTYPE;
BEGIN
 IF NOT public.ai_chat_owner_valid(p_owner) THEN RAISE EXCEPTION 'AI_SCOPE_DENIED';END IF;
 UPDATE public.ai_polza_media_jobs m SET next_poll=clock_timestamp()+interval '16 seconds'
 WHERE m.owner_principal_id=p_owner AND m.thread_id=p_thread AND m.request_id=p_request AND m.status='processing'
 AND m.next_poll<=clock_timestamp() AND EXISTS(SELECT 1 FROM public.ai_polza_settings WHERE singleton_key AND enabled
   AND revision=p_revision AND key_fingerprint=m.fingerprint) RETURNING m.* INTO j;
 IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
 RETURN jsonb_build_object('remoteId',j.remote_id,'kind',j.kind);
END;$$;

CREATE FUNCTION public.ai_polza_media_finish(p_owner uuid,p_thread uuid,p_request uuid,p_result jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE public.ai_polza_media_jobs j SET
  status=p_result->>'status',remote_id=coalesce(remote_id,p_result->>'remoteId'),
  result_url=p_result->>'url', preview_url=p_result->>'preview', reason=p_result->>'reason',
  next_poll=clock_timestamp()+interval '6 seconds'
 WHERE j.owner_principal_id=p_owner AND j.thread_id=p_thread AND j.request_id=p_request
 AND j.status IN ('submitting','processing') AND (p_result->>'status') IN ('processing','completed','failed','unknown');
END;$$;
REVOKE ALL ON FUNCTION public.ai_polza_media_select(uuid,bigint,jsonb,jsonb),
 public.ai_polza_media_list(uuid,uuid),public.ai_polza_media_begin(uuid,uuid,uuid,text,text,uuid,bigint,bigint),
 public.ai_polza_media_poll(uuid,uuid,uuid,bigint),public.ai_polza_media_finish(uuid,uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_polza_media_select(uuid,bigint,jsonb,jsonb),
 public.ai_polza_media_list(uuid,uuid),public.ai_polza_media_begin(uuid,uuid,uuid,text,text,uuid,bigint,bigint),
 public.ai_polza_media_poll(uuid,uuid,uuid,bigint),public.ai_polza_media_finish(uuid,uuid,uuid,jsonb) TO asalab_app;
