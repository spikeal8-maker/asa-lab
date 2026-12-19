-- Optional installation-wide ceilings. Missing fields leave the provider's limits in effect.
ALTER TABLE public.ai_generation_policy
 ADD COLUMN catalog_refresh_hours integer NOT NULL DEFAULT 6 CHECK (catalog_refresh_hours IN (0,1,6,24)),
 ADD COLUMN default_context_tokens integer CHECK (default_context_tokens BETWEEN 2048 AND 1048576),
 ADD COLUMN default_response_tokens integer CHECK (default_response_tokens BETWEEN 1 AND 32768),
 ADD CONSTRAINT ai_default_response_fits_context CHECK (default_response_tokens < default_context_tokens);

ALTER FUNCTION public.ai_generation_policy_runtime() RENAME TO ai_generation_policy_runtime_before_limits;
REVOKE ALL ON FUNCTION public.ai_generation_policy_runtime_before_limits() FROM PUBLIC, asalab_app;
CREATE FUNCTION public.ai_generation_policy_runtime() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT public.ai_generation_policy_runtime_before_limits() ||
  jsonb_build_object('catalogRefreshHours',catalog_refresh_hours,'defaultLimits', jsonb_strip_nulls(jsonb_build_object(
   'contextTokens', default_context_tokens, 'responseTokens', default_response_tokens)))
 FROM public.ai_generation_policy WHERE singleton_key;
$$;

-- Keep the model selection guard, optimistic lock, audit record and replay payload atomic.
ALTER FUNCTION public.ai_generation_policy_set(uuid,jsonb,uuid) RENAME TO ai_generation_policy_set_before_limits;
REVOKE ALL ON FUNCTION public.ai_generation_policy_set_before_limits(uuid,jsonb,uuid) FROM PUBLIC, asalab_app;
CREATE FUNCTION public.ai_generation_policy_set(p_actor uuid,p_input jsonb,p_request uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE before_revision bigint; limits jsonb:=p_input->'defaultLimits';
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN
  RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';
 END IF;
 IF p_input?'catalogRefreshHours' AND p_input->'catalogRefreshHours' NOT IN ('0'::jsonb,'1'::jsonb,'6'::jsonb,'24'::jsonb)
 THEN RAISE EXCEPTION 'AI_POLICY_INVALID' USING ERRCODE='22023'; END IF;
 IF limits IS NOT NULL AND (
   jsonb_typeof(limits) IS DISTINCT FROM 'object'
   OR limits-ARRAY['contextTokens','responseTokens']<>'{}'::jsonb
   OR EXISTS (SELECT 1 FROM jsonb_each(limits) WHERE jsonb_typeof(value)<>'number' OR value::text !~ '^[0-9]{1,7}$')
   OR (limits->>'contextTokens')::numeric NOT BETWEEN 2048 AND 1048576
   OR (limits->>'responseTokens')::numeric NOT BETWEEN 1 AND 32768
   OR (limits->>'responseTokens')::numeric >= (limits->>'contextTokens')::numeric
 ) THEN RAISE EXCEPTION 'AI_POLICY_INVALID' USING ERRCODE='22023'; END IF;
 SELECT revision INTO STRICT before_revision FROM public.ai_generation_policy WHERE singleton_key FOR UPDATE;
 PERFORM public.ai_generation_policy_set_before_limits(p_actor,p_input,p_request);
 -- A replay makes no revision change. Older clients omit this field and preserve both values.
 IF limits IS NOT NULL OR p_input?'catalogRefreshHours' THEN
  UPDATE public.ai_generation_policy SET
   catalog_refresh_hours=coalesce((p_input->>'catalogRefreshHours')::integer,catalog_refresh_hours),
   default_context_tokens=CASE WHEN limits IS NULL THEN default_context_tokens ELSE (limits->>'contextTokens')::integer END,
   default_response_tokens=CASE WHEN limits IS NULL THEN default_response_tokens ELSE (limits->>'responseTokens')::integer END
  WHERE singleton_key AND revision=before_revision+1;
 END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.ai_generation_policy_set(uuid,jsonb,uuid), public.ai_generation_policy_runtime() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_generation_policy_set(uuid,jsonb,uuid), public.ai_generation_policy_runtime() TO asalab_app;

-- Background discovery can only update unselected metadata. Activation, the first
-- credential binding and retiring missing models remain explicit admin operations.
CREATE FUNCTION public.ai_polza_discover(p_version bigint,p_revision bigint,p_models jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.ai_polza_catalog_state%ROWTYPE; s public.ai_polza_settings%ROWTYPE;
 hours integer; changed integer;
BEGIN
 SELECT catalog_refresh_hours INTO STRICT hours FROM public.ai_generation_policy WHERE singleton_key;
 SELECT * INTO STRICT s FROM public.ai_polza_settings WHERE singleton_key FOR UPDATE;
 SELECT * INTO STRICT c FROM public.ai_polza_catalog_state WHERE singleton_key FOR UPDATE;
 IF hours=0 OR NOT s.enabled OR s.api_key_ciphertext IS NULL OR s.revision IS DISTINCT FROM p_revision
    OR c.revision IS DISTINCT FROM p_version OR c.credential_fingerprint IS DISTINCT FROM s.key_fingerprint
    OR c.checked_at IS NULL OR c.checked_at>now()-make_interval(hours=>hours) THEN RETURN false; END IF;
 IF jsonb_typeof(p_models) IS DISTINCT FROM 'array' OR jsonb_array_length(p_models) NOT BETWEEN 1 AND 1200
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_models) m WHERE length(trim(m->>'label')) NOT BETWEEN 1 AND 120
       OR m->>'id' IS DISTINCT FROM 'polza/'||(m->>'upstream') OR m->>'upstream' !~ '^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$')
 THEN RAISE EXCEPTION 'AI_POLZA_INVALID' USING ERRCODE='22023'; END IF;
 INSERT INTO public.ai_polza_models AS old(id,upstream,label,kind,vision,tools,max_output_tokens,active,selected,catalog_month,media_profile)
 SELECT m->>'id',m->>'upstream',m->>'label',m->>'kind',(m->>'vision')::boolean,(m->>'tools')::boolean,
   (m->>'maxOutputTokens')::integer,true,false,m->>'catalogMonth',
   CASE WHEN m->>'kind' IN ('image','video','3d','audio') THEN m->'media' END
 FROM jsonb_array_elements(p_models) m
 ON CONFLICT(id) DO UPDATE SET label=excluded.label,kind=excluded.kind,vision=excluded.vision,tools=excluded.tools,
   max_output_tokens=excluded.max_output_tokens,active=true,catalog_month=coalesce(excluded.catalog_month,old.catalog_month),
   media_profile=excluded.media_profile
 WHERE NOT old.selected AND (old.label,old.kind,old.vision,old.tools,old.max_output_tokens,old.active,old.catalog_month,old.media_profile)
   IS DISTINCT FROM (excluded.label,excluded.kind,excluded.vision,excluded.tools,excluded.max_output_tokens,true,coalesce(excluded.catalog_month,old.catalog_month),excluded.media_profile);
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF (SELECT count(*) FROM public.ai_polza_models)>1200 THEN RAISE EXCEPTION 'AI_POLZA_CATALOG_LIMIT'; END IF;
 UPDATE public.ai_polza_catalog_state SET checked_at=clock_timestamp(),revision=revision+CASE WHEN changed>0 THEN 1 ELSE 0 END WHERE singleton_key;
 RETURN true;
END;$$;
REVOKE ALL ON FUNCTION public.ai_polza_discover(bigint,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_polza_discover(bigint,bigint,jsonb) TO asalab_app;

-- Some speech models return an inline recording instead of a hosted URL.
-- Keep it with the owner's media job. Never include audio bytes in thread history.
ALTER TABLE public.ai_polza_media_jobs ADD COLUMN recording bytea
 CHECK (recording IS NULL OR (kind='audio' AND status='completed' AND octet_length(recording) BETWEEN 1 AND 8388608));
CREATE FUNCTION public.ai_polza_recording_finish(p_owner uuid,p_thread uuid,p_request uuid,p_bytes bytea)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE public.ai_polza_media_jobs SET status='completed',recording=p_bytes,result_url=NULL
 WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_request AND kind='audio'
 AND status IN ('submitting','processing') AND p_bytes IS NOT NULL;
$$;
CREATE FUNCTION public.ai_polza_recording(p_owner uuid,p_thread uuid,p_request uuid)
RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT recording FROM public.ai_polza_media_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread
 AND request_id=p_request AND kind='audio' AND status='completed' AND public.ai_chat_owner_valid(p_owner);
$$;
REVOKE ALL ON FUNCTION public.ai_polza_recording_finish(uuid,uuid,uuid,bytea),public.ai_polza_recording(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_polza_recording_finish(uuid,uuid,uuid,bytea),public.ai_polza_recording(uuid,uuid,uuid) TO asalab_app;
