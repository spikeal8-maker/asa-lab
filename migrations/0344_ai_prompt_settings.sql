-- Prompt and model forms share optimistic locking and the existing replay ledger.
-- An empty stored template selects the current versioned application default.
CREATE FUNCTION public.ai_generation_section_set(p_actor uuid,p_input jsonb,p_request uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior public.ai_generation_policy%ROWTYPE; replay public.ai_generation_policy_writes%ROWTYPE;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN
  RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';
 END IF;
 IF p_request IS NULL OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
    OR p_input->>'requestId' IS DISTINCT FROM p_request::text
    OR coalesce(p_input->>'scope','') NOT IN ('prompt','models') THEN
  RAISE EXCEPTION 'AI_POLICY_INVALID' USING ERRCODE='22023';
 END IF;
 SELECT * INTO STRICT prior FROM public.ai_generation_policy WHERE singleton_key FOR UPDATE;
 SELECT * INTO replay FROM public.ai_generation_policy_writes WHERE actor=p_actor AND request_id=p_request;
 IF FOUND THEN
  IF replay.payload IS DISTINCT FROM p_input THEN RAISE EXCEPTION 'AI_POLICY_REQUEST_REUSED' USING ERRCODE='22023'; END IF;
  RETURN;
 END IF;
 IF (p_input->>'configurationVersion')::bigint IS DISTINCT FROM prior.revision THEN
  RAISE EXCEPTION 'AI_POLICY_CHANGED' USING ERRCODE='40001';
 END IF;
 IF p_input->>'scope'='models' THEN
  -- Apply all existing eligibility, provider, credential, ordering and audit rules.
  PERFORM public.ai_generation_policy_set(p_actor,p_input,p_request);
  UPDATE public.ai_generation_policy SET system_prompt=prior.system_prompt WHERE singleton_key
   AND system_prompt IS DISTINCT FROM prior.system_prompt;
  RETURN;
 END IF;
 IF p_input-ARRAY['scope','configurationVersion','requestId','systemPrompt','useDefault']<>'{}'::jsonb
    OR jsonb_typeof(p_input->'systemPrompt') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_input->'useDefault') IS DISTINCT FROM 'boolean'
    OR char_length(p_input->>'systemPrompt') NOT BETWEEN 1 AND 12000
    OR btrim(p_input->>'systemPrompt')='' THEN
  RAISE EXCEPTION 'AI_POLICY_INVALID' USING ERRCODE='22023';
 END IF;
 UPDATE public.ai_generation_policy SET revision=revision+1,
  system_prompt=CASE WHEN (p_input->>'useDefault')::boolean THEN '' ELSE p_input->>'systemPrompt' END
 WHERE singleton_key;
 INSERT INTO public.ai_generation_policy_writes VALUES(p_actor,p_request,p_input,prior.revision+1);
 PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'administration.ai_generation.prompt.update',
  'integration','ai','admin_console','System prompt',NULL,p_request::text,p_request::text,'succeeded',prior.revision,prior.revision+1);
END;
$$;
REVOKE ALL ON FUNCTION public.ai_generation_section_set(uuid,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_generation_section_set(uuid,jsonb,uuid) TO asalab_app;
