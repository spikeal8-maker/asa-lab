-- Keep admission, locking, student checks and the exclusion of image jobs in place.
ALTER TABLE public.ai_generation_policy
 ADD COLUMN messages_per_hour integer NOT NULL DEFAULT 30 CHECK (messages_per_hour BETWEEN 1 AND 10000),
 ADD COLUMN preview_repair_attempts integer NOT NULL DEFAULT 2 CHECK (preview_repair_attempts BETWEEN 0 AND 3);

DO $$
DECLARE sig text; src text; updated text;
BEGIN
 FOREACH sig IN ARRAY ARRAY[
  'ai_chat_begin_paid(uuid,uuid,uuid,varchar,bigint)',
  'ai_text_regenerate_begin(uuid,uuid,uuid,uuid,bigint)',
  'ai_text_begin_local(uuid,uuid,uuid,varchar,bigint)',
  'ai_text_regenerate_begin_local(uuid,uuid,uuid,uuid,bigint)',
  'ai_text_begin_llamacpp(uuid,uuid,uuid,varchar,bigint)',
  'ai_text_regenerate_begin_llamacpp(uuid,uuid,uuid,uuid,bigint)'
 ] LOOP
  src:=pg_get_functiondef(('public.'||sig)::regprocedure);
  updated:=regexp_replace(src, $re$('1 hour'\)\s*>=\s*)30(\s+THEN)$re$,
   $new$\1(SELECT messages_per_hour FROM public.ai_generation_policy WHERE singleton_key)\2$new$);
  IF src=updated OR position('AI_RATE_LIMIT' in src)=0 THEN
   RAISE EXCEPTION 'Unexpected chat quota definition %',sig;
  END IF;
  EXECUTE updated;
 END LOOP;
END $$;

ALTER FUNCTION public.ai_generation_policy_runtime() RENAME TO ai_generation_policy_runtime_before_chat_limits;
ALTER FUNCTION public.ai_generation_policy_set(uuid,jsonb,uuid) RENAME TO ai_generation_policy_set_before_chat_limits;
REVOKE ALL ON FUNCTION public.ai_generation_policy_runtime_before_chat_limits(),
 public.ai_generation_policy_set_before_chat_limits(uuid,jsonb,uuid) FROM PUBLIC,asalab_app;

CREATE FUNCTION public.ai_generation_policy_runtime() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT public.ai_generation_policy_runtime_before_chat_limits() ||
  jsonb_build_object('messagesPerHour',messages_per_hour,'previewRepairAttempts',preview_repair_attempts)
 FROM public.ai_generation_policy WHERE singleton_key;
$$;

CREATE FUNCTION public.ai_generation_policy_set(p_actor uuid,p_input jsonb,p_request uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior bigint;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN
  RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';
 END IF;
 IF (p_input?'messagesPerHour' AND (jsonb_typeof(p_input->'messagesPerHour')<>'number'
    OR p_input->>'messagesPerHour' !~ '^[1-9][0-9]{0,4}$' OR (p_input->>'messagesPerHour')::numeric>10000))
    OR (p_input?'previewRepairAttempts' AND (p_input->'previewRepairAttempts') NOT IN ('0'::jsonb,'1'::jsonb,'2'::jsonb,'3'::jsonb))
 THEN RAISE EXCEPTION 'AI_POLICY_INVALID' USING ERRCODE='22023'; END IF;
 SELECT revision INTO STRICT prior FROM public.ai_generation_policy WHERE singleton_key FOR UPDATE;
 PERFORM public.ai_generation_policy_set_before_chat_limits(p_actor,p_input,p_request);
 IF p_input?'messagesPerHour' OR p_input?'previewRepairAttempts' THEN
  UPDATE public.ai_generation_policy SET
   messages_per_hour=coalesce((p_input->>'messagesPerHour')::integer,messages_per_hour),
   preview_repair_attempts=coalesce((p_input->>'previewRepairAttempts')::integer,preview_repair_attempts)
  WHERE singleton_key AND revision=prior+1;
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.ai_generation_policy_set(uuid,jsonb,uuid),public.ai_generation_policy_runtime() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_generation_policy_set(uuid,jsonb,uuid),public.ai_generation_policy_runtime() TO asalab_app;
