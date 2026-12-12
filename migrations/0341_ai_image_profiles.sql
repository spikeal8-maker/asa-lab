-- Validated, immutable templates. Runtime prompts remain only in erasable jobs.
-- canonical_definition is the kernel's canonical JSON text: SQL hashes exactly
-- those UTF-8 bytes, never PostgreSQL's different jsonb::text serialization.
CREATE TABLE public.ai_image_profile_versions (
 recipe_key varchar(96) PRIMARY KEY,
 profile_id varchar(64) NOT NULL,
 version integer NOT NULL CHECK(version BETWEEN 1 AND 999999),
 canonical_definition text NOT NULL CHECK(octet_length(canonical_definition) BETWEEN 2 AND 65536),
 manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object'),
 definition_digest varchar(64) NOT NULL CHECK(definition_digest~'^[a-f0-9]{64}$'),
 builtin boolean NOT NULL DEFAULT false,
 created_by uuid,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(profile_id,version),
 CHECK(profile_id~'^[a-z][a-z0-9._-]{0,63}$'),
 CHECK(recipe_key=profile_id||'@'||version::text OR recipe_key IN('flux2-klein-4b-v1','flux2-klein-4b-fp8-izo-v1')),
 CHECK(manifest=canonical_definition::jsonb),
 CHECK(definition_digest=encode(sha256(convert_to(canonical_definition,'UTF8')),'hex')),
 CHECK(manifest->>'id'=profile_id AND (manifest->>'version')::integer=version AND manifest->>'schemaVersion'='1')
);
CREATE TABLE public.ai_image_profile_visibility (
 recipe_key varchar(96) PRIMARY KEY REFERENCES public.ai_image_profile_versions(recipe_key),
 available boolean NOT NULL DEFAULT false,
 sizes jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(sizes)='array'),
 legacy_allowance boolean NOT NULL DEFAULT false,
 endpoint_revision bigint,
 endpoint_fingerprint varchar(64) CHECK(endpoint_fingerprint~'^[a-f0-9]{64}$')
);
CREATE TABLE public.ai_image_profile_writes (
 actor uuid NOT NULL,
 request_id uuid NOT NULL,
 payload jsonb NOT NULL,
 PRIMARY KEY(actor,request_id)
);
ALTER TABLE public.ai_image_settings ADD COLUMN profile_registry_revision bigint NOT NULL DEFAULT 1;
ALTER TABLE public.ai_image_settings DROP CONSTRAINT ai_image_settings_recipe_check;
ALTER TABLE public.ai_image_jobs DROP CONSTRAINT ai_image_jobs_recipe_check;
ALTER TABLE public.ai_tool_image_receipts DROP CONSTRAINT ai_tool_image_receipts_recipe_check;
ALTER TABLE public.ai_image_settings ALTER COLUMN recipe TYPE varchar(96);
ALTER TABLE public.ai_image_jobs ALTER COLUMN recipe TYPE varchar(96);
ALTER TABLE public.ai_tool_image_receipts ALTER COLUMN recipe TYPE varchar(96);
ALTER TABLE public.ai_image_jobs
 ADD COLUMN profile_snapshot jsonb,
 ADD COLUMN profile_name varchar(120),
 ADD COLUMN endpoint_revision bigint,
 ADD COLUMN endpoint_fingerprint varchar(64) CHECK(endpoint_fingerprint~'^[a-f0-9]{64}$'),
 ADD COLUMN purpose varchar(16) NOT NULL DEFAULT 'generation' CHECK(purpose IN('generation','profile_test')),
 ADD COLUMN request_profile varchar(96),
 ADD COLUMN request_schema smallint NOT NULL DEFAULT 1 CHECK(request_schema IN(1,2));
ALTER TABLE public.ai_tool_request_receipts
 ADD COLUMN image_recipe varchar(96),
 ADD COLUMN image_profile_digest varchar(64),
 ADD COLUMN image_admission_context jsonb;
CREATE TABLE public.ai_image_profile_tests (
 owner_principal_id uuid NOT NULL,
 request_id uuid NOT NULL,
 recipe_key varchar(96) NOT NULL REFERENCES public.ai_image_profile_versions(recipe_key),
 profile_digest varchar(64) NOT NULL,
 endpoint_revision bigint NOT NULL,
 endpoint_fingerprint varchar(64) NOT NULL,
 size integer NOT NULL CHECK(size IN(768,1024,1280,1536,720,864)),
 PRIMARY KEY(owner_principal_id,request_id),
 FOREIGN KEY(owner_principal_id,request_id) REFERENCES public.ai_image_jobs(owner_principal_id,request_id)
);
CREATE TABLE public.ai_image_profile_approvals (
 recipe_key varchar(96) NOT NULL REFERENCES public.ai_image_profile_versions(recipe_key),
 profile_digest varchar(64) NOT NULL,
 endpoint_revision bigint NOT NULL,
 endpoint_fingerprint varchar(64) NOT NULL,
 size integer NOT NULL,
 probe_owner uuid NOT NULL,
 probe_request uuid NOT NULL,
 image_sha256 varchar(64) NOT NULL,
 image_size_bytes integer NOT NULL,
 approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(recipe_key,endpoint_revision,endpoint_fingerprint,size)
);
ALTER TABLE public.ai_image_profile_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_image_profile_visibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_image_profile_writes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_image_profile_tests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_image_profile_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_image_profile_versions,public.ai_image_profile_visibility,public.ai_image_profile_writes,public.ai_image_profile_tests,public.ai_image_profile_approvals FROM PUBLIC,asalab_app;

-- Canonical definitions frozen from the versioned kernel built-ins.
WITH definition AS (SELECT $asa_profile${"architecture":"flux2","defaults":{"sampler":"euler","steps":4},"id":"flux2-klein-4b","models":[{"filename":"flux-2-klein-4b-fp8.safetensors","input":"unet_name","nodeId":"1","role":"diffusion"},{"filename":"qwen_3_4b_fp4_flux2.safetensors","input":"clip_name","nodeId":"2","role":"text_encoder"},{"filename":"flux2-vae.safetensors","input":"vae_name","nodeId":"3","role":"vae"}],"name":"FLUX.2 Klein 4B — FP4 encoder","outputNode":"12","schemaVersion":1,"sizes":[768,1024,1280,1536,720,864],"slots":{"filenamePrefix":[{"input":"filename_prefix","nodeId":"12"}],"height":[{"input":"height","nodeId":"6"},{"input":"height","nodeId":"8"}],"prompt":[{"input":"text","nodeId":"4"}],"sampler":[{"input":"sampler_name","nodeId":"9"}],"seed":[{"input":"noise_seed","nodeId":"7"}],"steps":[{"input":"steps","nodeId":"8"}],"width":[{"input":"width","nodeId":"6"},{"input":"width","nodeId":"8"}]},"version":1,"workflow":{"1":{"class_type":"UNETLoader","inputs":{"unet_name":"flux-2-klein-4b-fp8.safetensors","weight_dtype":"default"}},"10":{"class_type":"SamplerCustomAdvanced","inputs":{"guider":["5",0],"latent_image":["6",0],"noise":["7",0],"sampler":["9",0],"sigmas":["8",0]}},"11":{"class_type":"VAEDecode","inputs":{"samples":["10",0],"vae":["3",0]}},"12":{"class_type":"SaveImage","inputs":{"filename_prefix":"","images":["11",0]}},"2":{"class_type":"CLIPLoader","inputs":{"clip_name":"qwen_3_4b_fp4_flux2.safetensors","device":"default","type":"flux2"}},"3":{"class_type":"VAELoader","inputs":{"vae_name":"flux2-vae.safetensors"}},"4":{"class_type":"CLIPTextEncode","inputs":{"clip":["2",0],"text":""}},"5":{"class_type":"BasicGuider","inputs":{"conditioning":["4",0],"model":["1",0]}},"6":{"class_type":"EmptyFlux2LatentImage","inputs":{"batch_size":1,"height":768,"width":768}},"7":{"class_type":"RandomNoise","inputs":{"noise_seed":0}},"8":{"class_type":"Flux2Scheduler","inputs":{"height":768,"steps":4,"width":768}},"9":{"class_type":"KSamplerSelect","inputs":{"sampler_name":"euler"}}}}$asa_profile$::text AS canonical)
INSERT INTO public.ai_image_profile_versions(recipe_key,profile_id,version,canonical_definition,manifest,definition_digest,builtin)
SELECT 'flux2-klein-4b-v1', 'flux2-klein-4b', 1, canonical, canonical::jsonb, encode(sha256(convert_to(canonical,'UTF8')),'hex'), true FROM definition;
WITH definition AS (SELECT $asa_profile${"architecture":"flux2","defaults":{"cfg":1,"negativePrompt":"","sampler":"er_sde","scheduler":"simple","steps":4},"id":"flux2-klein-4b-fp8-izo","models":[{"filename":"flux-2-klein-4b-fp8.safetensors","input":"unet_name","nodeId":"1","role":"diffusion"},{"filename":"qwen_3_4b.safetensors","input":"clip_name","nodeId":"2","role":"text_encoder"},{"filename":"flux2-vae.safetensors","input":"vae_name","nodeId":"3","role":"vae"}],"name":"FLUX.2 Klein 4B — ИЗО FP8","outputNode":"12","schemaVersion":1,"sizes":[768,1024,1280,1536,720,864],"slots":{"cfg":[{"input":"cfg","nodeId":"7"}],"filenamePrefix":[{"input":"filename_prefix","nodeId":"12"}],"height":[{"input":"height","nodeId":"6"}],"negativePrompt":[{"input":"text","nodeId":"5"}],"prompt":[{"input":"text","nodeId":"4"}],"sampler":[{"input":"sampler_name","nodeId":"7"}],"scheduler":[{"input":"scheduler","nodeId":"7"}],"seed":[{"input":"seed","nodeId":"7"}],"steps":[{"input":"steps","nodeId":"7"}],"width":[{"input":"width","nodeId":"6"}]},"version":1,"workflow":{"1":{"class_type":"UNETLoader","inputs":{"unet_name":"flux-2-klein-4b-fp8.safetensors","weight_dtype":"default"}},"11":{"class_type":"VAEDecode","inputs":{"samples":["7",0],"vae":["3",0]}},"12":{"class_type":"SaveImage","inputs":{"filename_prefix":"","images":["11",0]}},"2":{"class_type":"CLIPLoader","inputs":{"clip_name":"qwen_3_4b.safetensors","device":"default","type":"flux2"}},"3":{"class_type":"VAELoader","inputs":{"vae_name":"flux2-vae.safetensors"}},"4":{"class_type":"CLIPTextEncode","inputs":{"clip":["2",0],"text":""}},"5":{"class_type":"CLIPTextEncode","inputs":{"clip":["2",0],"text":""}},"6":{"class_type":"EmptyFlux2LatentImage","inputs":{"batch_size":1,"height":768,"width":768}},"7":{"class_type":"KSampler","inputs":{"cfg":1,"denoise":1,"latent_image":["6",0],"model":["8",0],"negative":["5",0],"positive":["4",0],"sampler_name":"er_sde","scheduler":"simple","seed":0,"steps":4}},"8":{"class_type":"ModelSamplingAuraFlow","inputs":{"model":["1",0],"shift":3}}}}$asa_profile$::text AS canonical)
INSERT INTO public.ai_image_profile_versions(recipe_key,profile_id,version,canonical_definition,manifest,definition_digest,builtin)
SELECT 'flux2-klein-4b-fp8-izo-v1', 'flux2-klein-4b-fp8-izo', 1, canonical, canonical::jsonb, encode(sha256(convert_to(canonical,'UTF8')),'hex'), true FROM definition;
WITH definition AS (SELECT $asa_profile${"architecture":"sdxl","defaults":{"cfg":7,"negativePrompt":"","sampler":"euler","scheduler":"normal","steps":20},"id":"sdxl-base-1.0","models":[{"filename":"sd_xl_base_1.0.safetensors","input":"ckpt_name","nodeId":"checkpoint","role":"checkpoint"}],"name":"SDXL Base 1.0","outputNode":"output","schemaVersion":1,"sizes":[768,1024,1280,1536,720,864],"slots":{"cfg":[{"input":"cfg","nodeId":"sampler"}],"filenamePrefix":[{"input":"filename_prefix","nodeId":"output"}],"height":[{"input":"height","nodeId":"latent"}],"negativePrompt":[{"input":"text","nodeId":"negative"}],"prompt":[{"input":"text","nodeId":"positive"}],"sampler":[{"input":"sampler_name","nodeId":"sampler"}],"scheduler":[{"input":"scheduler","nodeId":"sampler"}],"seed":[{"input":"seed","nodeId":"sampler"}],"steps":[{"input":"steps","nodeId":"sampler"}],"width":[{"input":"width","nodeId":"latent"}]},"version":1,"workflow":{"checkpoint":{"class_type":"CheckpointLoaderSimple","inputs":{"ckpt_name":"sd_xl_base_1.0.safetensors"}},"decode":{"class_type":"VAEDecode","inputs":{"samples":["sampler",0],"vae":["checkpoint",2]}},"latent":{"class_type":"EmptyLatentImage","inputs":{"batch_size":1,"height":768,"width":768}},"negative":{"class_type":"CLIPTextEncode","inputs":{"clip":["checkpoint",1],"text":""}},"output":{"class_type":"SaveImage","inputs":{"filename_prefix":"","images":["decode",0]}},"positive":{"class_type":"CLIPTextEncode","inputs":{"clip":["checkpoint",1],"text":""}},"sampler":{"class_type":"KSampler","inputs":{"cfg":7,"denoise":1,"latent_image":["latent",0],"model":["checkpoint",0],"negative":["negative",0],"positive":["positive",0],"sampler_name":"euler","scheduler":"normal","seed":0,"steps":20}}}}$asa_profile$::text AS canonical)
INSERT INTO public.ai_image_profile_versions(recipe_key,profile_id,version,canonical_definition,manifest,definition_digest,builtin)
SELECT 'sdxl-base-1.0@1', 'sdxl-base-1.0', 1, canonical, canonical::jsonb, encode(sha256(convert_to(canonical,'UTF8')),'hex'), true FROM definition;
INSERT INTO public.ai_image_profile_visibility(recipe_key,available,sizes,legacy_allowance)
SELECT p.recipe_key,p.recipe_key=c.recipe,CASE WHEN p.recipe_key=c.recipe THEN c.sizes ELSE '[]'::jsonb END,p.recipe_key IN('flux2-klein-4b-v1','flux2-klein-4b-fp8-izo-v1')
FROM public.ai_image_profile_versions p CROSS JOIN public.ai_image_settings c WHERE c.singleton_key;

ALTER TABLE public.ai_image_settings ADD CONSTRAINT ai_image_settings_profile_fk FOREIGN KEY(recipe) REFERENCES public.ai_image_profile_versions(recipe_key);
ALTER TABLE public.ai_image_jobs ADD CONSTRAINT ai_image_jobs_profile_fk FOREIGN KEY(recipe) REFERENCES public.ai_image_profile_versions(recipe_key);
ALTER TABLE public.ai_tool_image_receipts ADD CONSTRAINT ai_tool_image_receipts_profile_fk FOREIGN KEY(recipe) REFERENCES public.ai_image_profile_versions(recipe_key);

CREATE FUNCTION public.ai_image_profile_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'AI_IMAGE_PROFILE_IMMUTABLE' USING ERRCODE='55000'; END;$$;
CREATE TRIGGER ai_image_profile_immutable BEFORE UPDATE OR DELETE ON public.ai_image_profile_versions FOR EACH ROW EXECUTE FUNCTION public.ai_image_profile_immutable();
REVOKE ALL ON FUNCTION public.ai_image_profile_immutable() FROM PUBLIC,asalab_app;

CREATE FUNCTION public.ai_image_profile_job_frozen() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (NEW.profile_snapshot,NEW.profile_name,NEW.recipe,NEW.size,NEW.provider_id,NEW.marker,NEW.seed,NEW.graph_digest,NEW.endpoint_revision,NEW.endpoint_fingerprint,NEW.purpose,NEW.request_profile,NEW.request_schema,NEW.settings_snapshot)
 IS DISTINCT FROM (OLD.profile_snapshot,OLD.profile_name,OLD.recipe,OLD.size,OLD.provider_id,OLD.marker,OLD.seed,OLD.graph_digest,OLD.endpoint_revision,OLD.endpoint_fingerprint,OLD.purpose,OLD.request_profile,OLD.request_schema,OLD.settings_snapshot)
 THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_IMMUTABLE' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER ai_image_profile_job_frozen BEFORE UPDATE ON public.ai_image_jobs FOR EACH ROW EXECUTE FUNCTION public.ai_image_profile_job_frozen();
REVOKE ALL ON FUNCTION public.ai_image_profile_job_frozen() FROM PUBLIC,asalab_app;

CREATE FUNCTION public.ai_image_profile_snapshot(p_recipe varchar) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('recipeKey',recipe_key,'digest',definition_digest,'manifest',manifest)
 FROM public.ai_image_profile_versions WHERE recipe_key=p_recipe
$$;
CREATE FUNCTION public.ai_image_profile_allowed(p_recipe varchar,p_size integer,p_fingerprint varchar) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.ai_image_profile_visibility v JOIN public.ai_image_settings c ON c.singleton_key
 WHERE v.recipe_key=p_recipe AND v.available AND v.sizes@>to_jsonb(ARRAY[p_size])
 AND (v.legacy_allowance OR (v.endpoint_revision=c.comfy_revision AND v.endpoint_fingerprint=p_fingerprint)))
$$;
REVOKE ALL ON FUNCTION public.ai_image_profile_snapshot(varchar),public.ai_image_profile_allowed(varchar,integer,varchar) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION public.ai_image_config(p_actor uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_actor IS NOT NULL AND public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 RETURN (SELECT jsonb_build_object('configurationVersion',revision,'enabled',enabled,'dailyLimit',daily_limit,'globalConcurrency',global_concurrency,'sizes',sizes,'recipe',recipe,
 'registryVersion',profile_registry_revision,'endpointRevision',comfy_revision,'profileSnapshot',public.ai_image_profile_snapshot(recipe)) FROM public.ai_image_settings WHERE singleton_key);
END;$$;

CREATE FUNCTION public.ai_image_profiles_state(p_actor uuid,p_owner uuid,p_fingerprint varchar) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.ai_image_settings%ROWTYPE; items jsonb;
BEGIN
 IF p_actor IS NOT NULL THEN
  IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 ELSE
  IF p_owner IS NULL OR NOT public.ai_chat_owner_valid(p_owner) THEN RAISE EXCEPTION 'AI_SCOPE_DENIED' USING ERRCODE='42501';END IF;
 END IF;
 SELECT * INTO STRICT c FROM public.ai_image_settings WHERE singleton_key;
 SELECT coalesce(jsonb_agg(jsonb_build_object('snapshot',public.ai_image_profile_snapshot(p.recipe_key),'availableToUsers',v.available,
 'publishedSizes',v.sizes,'legacyEnabled',v.legacy_allowance,
 'endpointCurrent',v.legacy_allowance OR (v.endpoint_revision=c.comfy_revision AND v.endpoint_fingerprint=p_fingerprint),
 'approvedSizes',coalesce((SELECT jsonb_agg(DISTINCT t.size ORDER BY t.size) FROM public.ai_image_profile_tests t JOIN public.ai_image_jobs j USING(owner_principal_id,request_id)
 WHERE t.recipe_key=p.recipe_key AND t.profile_digest=p.definition_digest AND t.owner_principal_id=p_actor AND t.endpoint_revision=c.comfy_revision AND t.endpoint_fingerprint=p_fingerprint
 AND j.state='complete' AND j.sha256 IS NOT NULL AND j.put_started AND NOT j.put_uncertain AND NOT j.cancel_requested AND j.deleted_at IS NULL),'[]'::jsonb)) ORDER BY p.created_at,p.recipe_key),'[]'::jsonb)
 INTO items FROM public.ai_image_profile_versions p JOIN public.ai_image_profile_visibility v USING(recipe_key)
 WHERE p_actor IS NOT NULL OR v.available;
 RETURN public.ai_image_config()||jsonb_build_object('profiles',items,'remainingToday',greatest(0,c.daily_limit-(SELECT count(*) FROM public.ai_image_jobs WHERE owner_principal_id=coalesce(p_actor,p_owner) AND created_at>=date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')));
END;$$;

CREATE FUNCTION public.ai_image_profile_import(p_actor uuid,p_request uuid,p_revision bigint,p_canonical text) RETURNS varchar
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.ai_image_settings%ROWTYPE;m jsonb;d text;k varchar;payload jsonb;prior jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 IF p_request IS NULL OR p_revision IS NULL OR p_canonical IS NULL OR octet_length(p_canonical) NOT BETWEEN 2 AND 65536 THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_INVALID' USING ERRCODE='22023';END IF;
 m:=p_canonical::jsonb;d:=encode(sha256(convert_to(p_canonical,'UTF8')),'hex');
 IF jsonb_typeof(m) IS DISTINCT FROM 'object' OR m->>'schemaVersion' IS DISTINCT FROM '1' OR m->>'id'!~'^[a-z][a-z0-9._-]{0,63}$' OR m->>'version'!~'^[1-9][0-9]{0,5}$'
 OR char_length(m->>'name') NOT BETWEEN 1 AND 120 OR jsonb_typeof(m->'workflow') IS DISTINCT FROM 'object' OR jsonb_typeof(m->'slots') IS DISTINCT FROM 'object'
 OR jsonb_typeof(m->'sizes') IS DISTINCT FROM 'array' OR jsonb_array_length(m->'sizes') NOT BETWEEN 1 AND 6 THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_INVALID' USING ERRCODE='22023';END IF;
 k:=(m->>'id')||'@'||(m->>'version');
 payload:=jsonb_build_object('kind','import','recipe',k,'digest',d,'registryVersion',p_revision);
 SELECT * INTO STRICT c FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 SELECT w.payload INTO prior FROM public.ai_image_profile_writes w WHERE actor=p_actor AND request_id=p_request;
 IF FOUND THEN IF prior<>payload THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;RETURN k;END IF;
 IF c.profile_registry_revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
 IF EXISTS(SELECT 1 FROM public.ai_image_profile_versions WHERE recipe_key=k OR (profile_id=m->>'id' AND version=(m->>'version')::integer)) THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_EXISTS' USING ERRCODE='23505';END IF;
 IF (SELECT count(*) FROM public.ai_image_profile_versions)>=100 THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_LIMIT';END IF;
 INSERT INTO public.ai_image_profile_versions(recipe_key,profile_id,version,canonical_definition,manifest,definition_digest,created_by)
 VALUES(k,m->>'id',(m->>'version')::integer,p_canonical,m,d,p_actor);
 INSERT INTO public.ai_image_profile_visibility(recipe_key) VALUES(k);
 INSERT INTO public.ai_image_profile_writes VALUES(p_actor,p_request,payload);
 UPDATE public.ai_image_settings SET profile_registry_revision=profile_registry_revision+1 WHERE singleton_key;
 PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'administration.ai_images.profile_import','integration','ai','admin_console','Validated image profile imported',NULL,p_request::text,p_request::text,'succeeded',c.profile_registry_revision,c.profile_registry_revision+1);
 RETURN k;
END;$$;

CREATE FUNCTION public.ai_image_profile_publish(p_actor uuid,p_recipe varchar,p_input jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.ai_image_settings%ROWTYPE;p public.ai_image_profile_versions%ROWTYPE;prior jsonb;r uuid;s integer;j public.ai_image_jobs%ROWTYPE;fp varchar;payload jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 r:=(p_input->>'requestId')::uuid;fp:=p_input->>'endpointFingerprint';payload:=p_input||jsonb_build_object('kind','publish','recipe',p_recipe);
 SELECT * INTO STRICT c FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 SELECT w.payload INTO prior FROM public.ai_image_profile_writes w WHERE actor=p_actor AND request_id=r;
 IF FOUND THEN IF prior<>payload THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;RETURN;END IF;
 IF c.profile_registry_revision IS DISTINCT FROM (p_input->>'registryVersion')::bigint OR c.comfy_revision IS DISTINCT FROM (p_input->>'endpointRevision')::bigint THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
 SELECT * INTO p FROM public.ai_image_profile_versions WHERE recipe_key=p_recipe;
 IF NOT FOUND OR p.definition_digest IS DISTINCT FROM p_input->>'profileDigest' THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_CHANGED' USING ERRCODE='40001';END IF;
 IF r IS NULL OR fp IS NULL OR fp!~'^[a-f0-9]{64}$' OR jsonb_typeof(p_input->'availableToUsers') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_input->'sizes') IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_input->'sizes')>6 OR ((p_input->>'availableToUsers')::boolean AND jsonb_array_length(p_input->'sizes')=0)
 OR NOT p.manifest->'sizes'@>(p_input->'sizes') OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'sizes') x WHERE jsonb_typeof(x)<>'number')
 OR (SELECT count(DISTINCT x) FROM jsonb_array_elements(p_input->'sizes') x)<>jsonb_array_length(p_input->'sizes') THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_INVALID' USING ERRCODE='22023';END IF;
 IF c.comfy_base_url IS NOT NULL AND fp<>encode(sha256(convert_to(c.comfy_base_url,'UTF8')),'hex') THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
 IF (p_input->>'availableToUsers')::boolean THEN
  FOR s IN SELECT value::integer FROM jsonb_array_elements_text(p_input->'sizes') LOOP
   SELECT candidate.* INTO j FROM public.ai_image_profile_tests t JOIN public.ai_image_jobs candidate USING(owner_principal_id,request_id)
   WHERE t.owner_principal_id=p_actor AND t.recipe_key=p_recipe AND t.profile_digest=p.definition_digest AND t.endpoint_revision=c.comfy_revision AND t.endpoint_fingerprint=fp AND t.size=s
   AND candidate.state='complete' AND candidate.sha256 IS NOT NULL AND candidate.size_bytes IS NOT NULL AND candidate.put_started AND NOT candidate.put_uncertain AND NOT candidate.cancel_requested AND candidate.deleted_at IS NULL
   ORDER BY candidate.created_at DESC LIMIT 1 FOR SHARE OF candidate;
   IF NOT FOUND THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_TEST_REQUIRED';END IF;
   INSERT INTO public.ai_image_profile_approvals(recipe_key,profile_digest,endpoint_revision,endpoint_fingerprint,size,probe_owner,probe_request,image_sha256,image_size_bytes)
   VALUES(p_recipe,p.definition_digest,c.comfy_revision,fp,s,p_actor,j.request_id,j.sha256,j.size_bytes)
   ON CONFLICT(recipe_key,endpoint_revision,endpoint_fingerprint,size) DO NOTHING;
  END LOOP;
 END IF;
 UPDATE public.ai_image_profile_visibility SET available=(p_input->>'availableToUsers')::boolean,sizes=p_input->'sizes',legacy_allowance=false,endpoint_revision=c.comfy_revision,endpoint_fingerprint=fp WHERE recipe_key=p_recipe;
 UPDATE public.ai_image_settings SET profile_registry_revision=profile_registry_revision+1 WHERE singleton_key;
 INSERT INTO public.ai_image_profile_writes VALUES(p_actor,r,payload);
 PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'administration.ai_images.profile_publish','integration','ai','admin_console','Image profile availability changed',NULL,r::text,r::text,'succeeded',c.profile_registry_revision,c.profile_registry_revision+1);
END;$$;

CREATE FUNCTION public.ai_image_replay(p_owner uuid,p_thread uuid,p_request uuid,p_prompt varchar,p_size integer,p_recipe varchar DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.ai_image_jobs%ROWTYPE;d text;
BEGIN
 IF NOT public.ai_chat_owner_valid(p_owner) THEN RAISE EXCEPTION 'AI_SCOPE_DENIED' USING ERRCODE='42501';END IF;
 SELECT * INTO j FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND request_id=p_request;
 IF NOT FOUND THEN RETURN NULL;END IF;
 d:=encode(sha256(convert_to(CASE WHEN j.request_schema=1 THEN jsonb_build_array(p_prompt,p_size)::text ELSE jsonb_build_array('profile-v2',p_prompt,p_size,p_recipe)::text END,'UTF8')),'hex');
 IF (p_thread IS NOT NULL AND j.thread_id<>p_thread) OR j.payload_digest<>d OR j.deleted_at IS NOT NULL OR (j.request_schema=1 AND p_recipe IS NOT NULL AND p_recipe<>j.recipe) THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
 RETURN public.ai_image_get(p_owner,j.thread_id,p_request);
END;$$;

CREATE FUNCTION public.ai_image_begin_profile(p_owner uuid,p_thread uuid,p_request uuid,p_prompt varchar,p_size integer,p_provider uuid,p_seed bigint,p_ready boolean,p_graph_digest varchar,p_recipe varchar,p_context jsonb,p_purpose varchar DEFAULT 'generation') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.ai_image_settings%ROWTYPE;p public.ai_image_profile_versions%ROWTYPE;a uuid;d text;snapshot jsonb;replay jsonb;fp varchar;requested varchar;t uuid:=p_thread;model text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,7312));
 requested:=p_context->>'requestedRecipe';
 replay:=public.ai_image_replay(p_owner,p_thread,p_request,p_prompt,p_size,requested);
 IF replay IS NOT NULL THEN
  IF replay->>'purpose' IS DISTINCT FROM p_purpose THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
  IF p_purpose='profile_test' AND ((replay->>'endpoint_revision')::bigint IS DISTINCT FROM (p_context->>'endpointRevision')::bigint
   OR replay->>'endpoint_fingerprint' IS DISTINCT FROM p_context->>'endpointFingerprint'
   OR replay->'profile_snapshot'->>'digest' IS DISTINCT FROM p_context->>'definitionDigest') THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
  RETURN replay;
 END IF;
 IF EXISTS(SELECT 1 FROM public.ai_assistant_request_quota WHERE owner_principal_id=p_owner AND request_id=p_request) THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
 SELECT * INTO STRICT c FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 IF c.revision IS DISTINCT FROM (p_context->>'configurationVersion')::bigint OR c.comfy_revision IS DISTINCT FROM (p_context->>'endpointRevision')::bigint THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
 fp:=p_context->>'endpointFingerprint';
 IF fp IS NULL OR fp!~'^[a-f0-9]{64}$' OR (c.comfy_base_url IS NOT NULL AND fp<>encode(sha256(convert_to(c.comfy_base_url,'UTF8')),'hex')) THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
 SELECT * INTO p FROM public.ai_image_profile_versions WHERE recipe_key=p_recipe;
 IF NOT FOUND OR p.definition_digest IS DISTINCT FROM p_context->>'definitionDigest' THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_CHANGED' USING ERRCODE='40001';END IF;
 IF requested IS NOT NULL AND requested<>p_recipe THEN RAISE EXCEPTION 'AI_IMAGE_INPUT_INVALID';END IF;
 IF p_purpose='profile_test' THEN
  IF public.admin_authorized_role(p_owner,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 ELSIF p_purpose='generation' THEN
  IF NOT c.enabled THEN RAISE EXCEPTION 'AI_IMAGE_DISABLED';END IF;
  IF requested IS NULL AND p_recipe<>c.recipe THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
  IF requested IS NULL AND NOT c.sizes@>to_jsonb(ARRAY[p_size]) THEN RAISE EXCEPTION 'AI_IMAGE_INPUT_INVALID';END IF;
  IF NOT public.ai_image_profile_allowed(p_recipe,p_size,fp) THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_UNAVAILABLE';END IF;
 ELSE RAISE EXCEPTION 'AI_IMAGE_INPUT_INVALID';END IF;
 IF p_ready IS DISTINCT FROM true THEN RAISE EXCEPTION 'AI_IMAGE_UNAVAILABLE';END IF;
 a:=public.ai_chat_require_generation(p_owner);
 IF p_prompt IS NULL OR char_length(btrim(p_prompt)) NOT BETWEEN 1 AND 3000 OR p_prompt~'[[:cntrl:]]' OR NOT p.manifest->'sizes'@>to_jsonb(ARRAY[p_size]) THEN RAISE EXCEPTION 'AI_IMAGE_INPUT_INVALID';END IF;
 IF p_purpose='profile_test' AND t IS NULL THEN t:=public.ai_chat_create(p_owner);END IF;
 PERFORM 1 FROM public.ai_assistant_threads WHERE id=t AND owner_principal_id=p_owner AND archived_at IS NULL AND (busy_until IS NULL OR busy_until<clock_timestamp()) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AI_THREAD_DENIED';END IF;
 IF (SELECT count(*) FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND created_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')>=c.daily_limit THEN RAISE EXCEPTION 'AI_IMAGE_QUOTA_EXHAUSTED';END IF;
 IF (SELECT count(*) FROM public.ai_image_jobs WHERE state IN('admitted','submitting','unknown','running','storing'))>=200 THEN RAISE EXCEPTION 'AI_IMAGE_QUEUE_FULL';END IF;
 IF (SELECT count(*) FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND state IN('admitted','submitting','unknown','running','storing'))>=2 THEN RAISE EXCEPTION 'AI_IMAGE_OWNER_QUEUE_FULL';END IF;
 d:=encode(sha256(convert_to(jsonb_build_array('profile-v2',p_prompt,p_size,requested)::text,'UTF8')),'hex');
 snapshot:=public.ai_image_profile_snapshot(p_recipe);
 INSERT INTO public.ai_image_jobs(owner_principal_id,request_id,thread_id,provider_id,marker,seed,prompt,payload_digest,graph_digest,size,settings_snapshot,recipe,profile_snapshot,profile_name,endpoint_revision,endpoint_fingerprint,purpose,request_profile,request_schema)
 VALUES(p_owner,p_request,t,p_provider,'ASA_'||replace(p_provider::text,'-',''),p_seed,p_prompt,d,p_graph_digest,p_size,public.ai_image_config()||jsonb_build_object('recipe',p_recipe,'profileSnapshot',snapshot,'endpointFingerprint',fp),p_recipe,snapshot,p.manifest->>'name',c.comfy_revision,fp,p_purpose,requested,2);
 INSERT INTO public.ai_assistant_request_quota(account_id,owner_principal_id,request_id) VALUES(a,p_owner,p_request);
 SELECT value->>'filename' INTO model FROM jsonb_array_elements(p.manifest->'models') WHERE value->>'role' IN('checkpoint','diffusion') LIMIT 1;
 UPDATE public.ai_usage_journal SET thread_id=t,operation='image',transport='json',provider='comfyui',requested_model=coalesce(model,p_recipe) WHERE owner_principal_id=p_owner AND request_id=p_request;
 INSERT INTO public.ai_assistant_messages(thread_id,account_id,owner_principal_id,request_id,role,content) VALUES(t,a,p_owner,p_request,'user',p_prompt);
 UPDATE public.ai_assistant_threads SET updated_at=clock_timestamp() WHERE id=t;
 IF p_purpose='profile_test' THEN
  INSERT INTO public.ai_image_profile_tests VALUES(p_owner,p_request,p_recipe,p.definition_digest,c.comfy_revision,fp,p_size);
 END IF;
 RETURN public.ai_image_get(p_owner,t,p_request)||jsonb_build_object('fresh_admission',true);
END;$$;

CREATE FUNCTION public.ai_image_profile_probe_get(p_actor uuid,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.ai_image_profile_tests%ROWTYPE;j jsonb;elapsed bigint;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 SELECT * INTO t FROM public.ai_image_profile_tests WHERE owner_principal_id=p_actor AND request_id=p_request;
 IF NOT FOUND THEN RAISE EXCEPTION 'AI_IMAGE_NOT_FOUND';END IF;
 SELECT public.ai_image_get(p_actor,thread_id,p_request) INTO j FROM public.ai_image_jobs WHERE owner_principal_id=p_actor AND request_id=p_request;
 SELECT duration_ms INTO elapsed FROM public.ai_usage_journal WHERE owner_principal_id=p_actor AND request_id=p_request;
 RETURN jsonb_build_object('recipe',t.recipe_key,'profileDigest',t.profile_digest,'endpointRevision',t.endpoint_revision,'endpointFingerprint',t.endpoint_fingerprint,'size',t.size,'job',j,'elapsedMs',elapsed,'imageSha256',CASE WHEN j->>'state'='complete' THEN j->>'sha256' ELSE NULL END);
END;$$;

-- Only a positively validated ComfyUI rejection before queue insertion reaches
-- this own-provider CAS. Timeouts, malformed responses and missing history do not.
CREATE FUNCTION public.ai_image_submission_rejected(p_owner uuid,p_request uuid,p_provider uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(731289);
 UPDATE public.ai_image_jobs SET state=CASE WHEN cancel_requested OR deleted_at IS NOT NULL THEN 'cancelled' ELSE 'failed' END,error_code='ai_image_dispatch_rejected',lease_id=NULL,lease_until=NULL
 WHERE owner_principal_id=p_owner AND request_id=p_request AND provider_id=p_provider AND state IN('submitting','unknown') AND NOT put_started;
 IF NOT FOUND THEN RETURN false;END IF;
 UPDATE public.ai_usage_journal u SET status=j.state,error_code='ai_image_dispatch_rejected',finished_at=clock_timestamp(),duration_ms=greatest(0,floor(extract(epoch FROM(clock_timestamp()-u.started_at))*1000)::bigint)
 FROM public.ai_image_jobs j WHERE j.owner_principal_id=p_owner AND j.request_id=p_request AND u.owner_principal_id=p_owner AND u.request_id=p_request AND u.status IN('admitted','running');
 RETURN true;
END;$$;

REVOKE ALL ON FUNCTION public.ai_image_profiles_state(uuid,uuid,varchar),public.ai_image_profile_import(uuid,uuid,bigint,text),public.ai_image_profile_publish(uuid,varchar,jsonb),public.ai_image_replay(uuid,uuid,uuid,varchar,integer,varchar),public.ai_image_begin_profile(uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar,jsonb,varchar),public.ai_image_profile_probe_get(uuid,uuid),public.ai_image_submission_rejected(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_image_profiles_state(uuid,uuid,varchar),public.ai_image_profile_import(uuid,uuid,bigint,text),public.ai_image_profile_publish(uuid,varchar,jsonb),public.ai_image_replay(uuid,uuid,uuid,varchar,integer,varchar),public.ai_image_begin_profile(uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar,jsonb,varchar),public.ai_image_profile_probe_get(uuid,uuid),public.ai_image_submission_rejected(uuid,uuid,uuid) TO asalab_app;


CREATE OR REPLACE FUNCTION public.ai_generation_admission_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.ai_generation_policy WHERE singleton_key AND customized)
 AND NOT EXISTS(SELECT 1 FROM public.ai_generation_receipts WHERE owner_principal_id=NEW.owner_principal_id AND request_id=NEW.request_id)
 AND NOT EXISTS(SELECT 1 FROM public.ai_image_jobs j JOIN public.ai_assistant_threads t ON t.id=j.thread_id AND t.owner_principal_id=j.owner_principal_id
 WHERE j.owner_principal_id=NEW.owner_principal_id AND j.request_id=NEW.request_id AND j.state='admitted' AND j.deleted_at IS NULL
 AND EXISTS(SELECT 1 FROM public.ai_image_profile_versions p WHERE p.recipe_key=j.recipe AND (j.request_schema=1 OR p.definition_digest=j.profile_snapshot->>'digest')) AND j.prompt IS NOT NULL AND public.ai_chat_owner_valid(j.owner_principal_id))
 THEN RAISE EXCEPTION 'AI_POLICY_WORKER_REQUIRED' USING ERRCODE='42501';END IF;RETURN NEW;
END;$$;

CREATE OR REPLACE FUNCTION public.ai_image_config_set(p_actor uuid,p_input jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old public.ai_image_settings%ROWTYPE;r uuid;prior jsonb;v text;selected varchar;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;r:=(p_input->>'requestId')::uuid;
 SELECT * INTO STRICT old FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 SELECT payload INTO prior FROM public.ai_image_settings_writes WHERE actor=p_actor AND request_id=r;
 IF FOUND THEN IF prior<>p_input THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;RETURN;END IF;
 IF (p_input->>'configurationVersion')::bigint<>old.revision THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
 IF jsonb_typeof(p_input->'enabled') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_input->'sizes') IS DISTINCT FROM 'array'
 OR jsonb_array_length(p_input->'sizes') NOT BETWEEN 1 AND 6 OR (p_input->>'dailyLimit')::integer NOT BETWEEN 1 AND 100
 OR (p_input->>'globalConcurrency')::integer IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'AI_IMAGE_CONFIG_INVALID';END IF;
 FOR v IN SELECT jsonb_array_elements_text(p_input->'sizes') LOOP IF v NOT IN('768','1024','1280','1536','720','864') THEN RAISE EXCEPTION 'AI_IMAGE_CONFIG_INVALID';END IF;END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'sizes') AS x(value) WHERE jsonb_typeof(x.value)<>'number') OR (SELECT count(DISTINCT value) FROM jsonb_array_elements(p_input->'sizes') AS x(value))<>jsonb_array_length(p_input->'sizes') THEN RAISE EXCEPTION 'AI_IMAGE_CONFIG_INVALID';END IF;
 selected:=coalesce(p_input->>'recipe',old.recipe);
 IF NOT EXISTS(SELECT 1 FROM public.ai_image_profile_versions WHERE recipe_key=selected) THEN RAISE EXCEPTION 'AI_IMAGE_CONFIG_INVALID';END IF;
 IF EXISTS(SELECT 1 FROM public.ai_image_profile_visibility WHERE recipe_key=selected AND legacy_allowance) THEN
  UPDATE public.ai_image_profile_visibility SET available=true,sizes=p_input->'sizes' WHERE recipe_key=selected;
 ELSIF (p_input->>'enabled')::boolean THEN
  IF old.comfy_revision IS DISTINCT FROM (p_input->>'endpointRevision')::bigint THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
  FOR v IN SELECT jsonb_array_elements_text(p_input->'sizes') LOOP
   IF NOT public.ai_image_profile_allowed(selected,v::integer,p_input->>'endpointFingerprint') THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_UNAVAILABLE';END IF;
  END LOOP;
 END IF;
 IF p_input ? 'recipe' AND p_input->>'recipe'<>old.recipe AND (
 EXISTS(SELECT 1 FROM public.ai_image_jobs WHERE state IN('admitted','submitting','unknown','running','storing')) OR
 EXISTS(SELECT 1 FROM public.ai_tool_request_receipts r JOIN public.ai_assistant_threads t ON t.owner_principal_id=r.owner_principal_id AND t.id=r.thread_id AND t.active_request_id=r.request_id WHERE t.busy_until>clock_timestamp() AND r.payload->'nativeImage'->>'mode'='auto')
 ) THEN RAISE EXCEPTION 'AI_IMAGE_BUSY';END IF;
 UPDATE public.ai_image_settings SET recipe=coalesce(p_input->>'recipe',old.recipe), enabled=(p_input->>'enabled')::boolean,daily_limit=(p_input->>'dailyLimit')::integer,
 global_concurrency=(p_input->>'globalConcurrency')::integer,sizes=p_input->'sizes',revision=revision+1,profile_registry_revision=profile_registry_revision+1 WHERE singleton_key;
 INSERT INTO public.ai_image_settings_writes VALUES(p_actor,r,p_input);
 PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'administration.ai_images.update','integration','ai','admin_console','Local image generation',NULL,r::text,r::text,'succeeded',old.revision,old.revision+1);
END;$$;

CREATE OR REPLACE FUNCTION public.ai_image_dispatch(p_owner uuid,p_request uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.ai_image_jobs%ROWTYPE;head public.ai_image_jobs%ROWTYPE;allowed boolean:=true;
BEGIN
 PERFORM pg_advisory_xact_lock(731289);
 -- Unknown submission and uncertain storage keep their permit. A missing
 -- provider UUID is never evidence that a delayed submission cannot arrive.
 IF EXISTS(SELECT 1 FROM public.ai_image_jobs WHERE state IN('submitting','unknown','running','storing')) THEN RETURN false;END IF;
 SELECT * INTO head FROM public.ai_image_queue_head();
 IF NOT FOUND OR head.owner_principal_id<>p_owner OR head.request_id<>p_request THEN RETURN false;END IF;
 SELECT * INTO j FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND request_id=p_request AND state='admitted' AND deleted_at IS NULL AND NOT cancel_requested FOR UPDATE;
 IF NOT FOUND THEN RETURN false;END IF;
 BEGIN
  PERFORM public.ai_chat_require_generation(p_owner);
 EXCEPTION WHEN SQLSTATE '42501' THEN allowed:=false;
 END;
 IF NOT allowed OR (j.purpose='generation' AND NOT EXISTS(SELECT 1 FROM public.ai_image_settings WHERE singleton_key AND enabled))
 OR (j.purpose='profile_test' AND public.admin_authorized_role(p_owner,'platform',NULL) IS DISTINCT FROM 'platform_admin')
 OR NOT EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE id=j.thread_id AND owner_principal_id=p_owner AND archived_at IS NULL) THEN
  UPDATE public.ai_image_jobs SET state='cancelled',cancel_requested=true,error_code='ai_image_denied',lease_id=NULL,lease_until=NULL WHERE owner_principal_id=p_owner AND request_id=p_request;
  UPDATE public.ai_usage_journal SET status='cancelled',finished_at=clock_timestamp(),error_code='ai_image_denied' WHERE owner_principal_id=p_owner AND request_id=p_request AND status IN('admitted','running');
  RETURN false;
 END IF;
 UPDATE public.ai_image_jobs SET state='submitting',lease_id=NULL,lease_until=NULL WHERE owner_principal_id=p_owner AND request_id=p_request;
 UPDATE public.ai_usage_journal SET status='running',started_at=clock_timestamp() WHERE owner_principal_id=p_owner AND request_id=p_request;
 RETURN true;
END;$$;

ALTER FUNCTION public.ai_image_begin(uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar) RENAME TO ai_image_begin_legacy;
REVOKE ALL ON FUNCTION public.ai_image_begin_legacy(uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar) FROM PUBLIC,asalab_app;
CREATE FUNCTION public.ai_image_begin(p_owner uuid,p_thread uuid,p_request uuid,p_prompt varchar,p_size integer,p_provider uuid,p_seed bigint,p_ready boolean,p_graph_digest varchar,p_recipe varchar) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.ai_image_settings%ROWTYPE;v public.ai_image_profile_visibility%ROWTYPE;
BEGIN
 IF p_recipe NOT IN('flux2-klein-4b-v1','flux2-klein-4b-fp8-izo-v1') OR p_recipe IS NULL THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_REQUIRED';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,7312));
 IF EXISTS(SELECT 1 FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND request_id=p_request) THEN
  RETURN public.ai_image_begin_legacy(p_owner,p_thread,p_request,p_prompt,p_size,p_provider,p_seed,p_ready,p_graph_digest,p_recipe);
 END IF;
 SELECT * INTO STRICT c FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 IF p_recipe IS DISTINCT FROM c.recipe THEN RAISE EXCEPTION 'AI_CONFIG_CHANGED' USING ERRCODE='40001';END IF;
 SELECT * INTO v FROM public.ai_image_profile_visibility WHERE recipe_key=p_recipe;
 IF NOT FOUND OR NOT v.available OR NOT v.sizes@>to_jsonb(ARRAY[p_size]) THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_UNAVAILABLE';END IF;
 -- This released signature cannot attest the caller's effective origin. Once
 -- explicit publication replaces legacy allowance, only the contextual API may
 -- admit fresh work; exact historical replay above remains available.
 IF NOT v.legacy_allowance THEN RAISE EXCEPTION 'AI_IMAGE_PROFILE_REQUIRED';END IF;
 RETURN public.ai_image_begin_legacy(p_owner,p_thread,p_request,p_prompt,p_size,p_provider,p_seed,p_ready,p_graph_digest,p_recipe);
END;$$;
REVOKE ALL ON FUNCTION public.ai_image_begin(uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_image_begin(uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar) TO asalab_app;

CREATE OR REPLACE FUNCTION public.ai_tool_request_options(p_owner uuid,p_thread uuid,p_request uuid,p_payload jsonb,p_create boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.ai_tool_request_receipts%ROWTYPE;selected varchar;definition varchar;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,7312));
 IF NOT public.ai_chat_owner_valid(p_owner) OR NOT EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE id=p_thread AND owner_principal_id=p_owner) THEN RAISE EXCEPTION 'AI_SCOPE_DENIED' USING ERRCODE='42501';END IF;
 SELECT * INTO r FROM public.ai_tool_request_receipts WHERE owner_principal_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF r.thread_id<>p_thread OR r.payload<>p_payload THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED' USING ERRCODE='22023';END IF;
  RETURN true;
 END IF;
 IF NOT p_create THEN RETURN false;END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE id=p_thread AND owner_principal_id=p_owner AND active_request_id=p_request AND busy_until>clock_timestamp()) THEN RAISE EXCEPTION 'AI_THREAD_DENIED' USING ERRCODE='42501';END IF;
 IF p_payload->'nativeImage'->>'mode' NOT IN('auto','off') OR (p_payload->'nativeImage'->>'size')::integer NOT IN(768,1024,1280,1536,720,864) THEN RAISE EXCEPTION 'AI_TOOL_ADMISSION_INVALID';END IF;
 -- Serialize new native intents with profile changes; historical replay stays read-only.
 PERFORM 1 FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 SELECT c.recipe,p.definition_digest INTO selected,definition FROM public.ai_image_settings c JOIN public.ai_image_profile_versions p ON p.recipe_key=c.recipe WHERE c.singleton_key;
 INSERT INTO public.ai_tool_request_receipts(owner_principal_id,request_id,thread_id,payload,image_recipe,image_profile_digest)
 VALUES(p_owner,p_request,p_thread,p_payload,selected,definition);
 RETURN true;
END;$$;

CREATE OR REPLACE FUNCTION public.ai_tool_image_begin(p_owner uuid,p_thread uuid,p_parent uuid,p_child uuid,p_prompt varchar,p_size integer,p_provider uuid,p_seed bigint,p_ready boolean,p_graph_digest varchar,p_recipe varchar)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.ai_tool_image_receipts%ROWTYPE;j public.ai_image_jobs%ROWTYPE;source uuid;inserted uuid;intent public.ai_tool_request_receipts%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,7312));
 IF NOT public.ai_chat_owner_valid(p_owner) OR NOT EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE id=p_thread AND owner_principal_id=p_owner AND archived_at IS NULL) THEN RAISE EXCEPTION 'AI_SCOPE_DENIED' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 SELECT * INTO r FROM public.ai_tool_image_receipts WHERE owner_principal_id=p_owner AND parent_request_id=p_parent;
 IF FOUND THEN
  IF r.thread_id<>p_thread OR r.prompt<>p_prompt OR r.size<>p_size OR (EXISTS(SELECT 1 FROM public.ai_image_jobs oldjob WHERE oldjob.owner_principal_id=p_owner AND oldjob.request_id=r.child_request_id AND oldjob.request_schema=2) AND r.recipe IS DISTINCT FROM p_recipe) THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
  SELECT * INTO j FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=r.child_request_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'AI_SCOPE_DENIED' USING ERRCODE='42501';END IF;
  RETURN to_jsonb(j);
 END IF;
 PERFORM 1 FROM public.ai_assistant_threads WHERE id=p_thread AND owner_principal_id=p_owner AND active_request_id=p_parent AND busy_until>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AI_THREAD_DENIED' USING ERRCODE='42501';END IF;
 SELECT m.id INTO source FROM public.ai_assistant_messages m WHERE m.owner_principal_id=p_owner AND m.thread_id=p_thread AND m.role='user'
 AND (m.request_id=p_parent OR m.id=(SELECT source_user_message_id FROM public.ai_assistant_regenerations WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_parent)) LIMIT 1;
 IF source IS NULL OR p_child=p_parent OR EXISTS(SELECT 1 FROM public.ai_assistant_request_quota WHERE owner_principal_id=p_owner AND request_id=p_child) OR EXISTS(SELECT 1 FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND request_id=p_child) THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ai_tool_request_receipts WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_parent AND payload->'nativeImage'->>'mode'='auto' AND (payload->'nativeImage'->>'size')::integer=p_size) THEN RAISE EXCEPTION 'AI_TOOL_ADMISSION_INVALID';END IF;
 SELECT * INTO intent FROM public.ai_tool_request_receipts WHERE owner_principal_id=p_owner AND request_id=p_parent;
 IF intent.image_recipe IS NOT NULL AND intent.image_recipe IS DISTINCT FROM p_recipe THEN RAISE EXCEPTION 'AI_TOOL_ADMISSION_INVALID';END IF;
 INSERT INTO public.ai_tool_image_receipts(owner_principal_id,parent_request_id,thread_id,source_user_message_id,child_request_id,prompt,size,recipe)
 VALUES(p_owner,p_parent,p_thread,source,p_child,p_prompt,p_size,p_recipe);
 -- Parent acknowledgement and child admission commit together. Any failure rolls both back.
 PERFORM public.ai_chat_finish(p_owner,p_thread,p_parent,'Задание на создание изображения принято.','complete');
 IF intent.image_admission_context IS NOT NULL THEN
  PERFORM public.ai_image_begin_profile(p_owner,p_thread,p_child,p_prompt,p_size,p_provider,p_seed,p_ready,p_graph_digest,p_recipe,intent.image_admission_context,'generation');
 ELSE
  PERFORM public.ai_image_begin(p_owner,p_thread,p_child,p_prompt,p_size,p_provider,p_seed,p_ready,p_graph_digest,p_recipe);
 END IF;
 SELECT id INTO inserted FROM public.ai_assistant_messages WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_child AND role='user' AND content=p_prompt;
 IF inserted IS NULL THEN RAISE EXCEPTION 'AI_TOOL_ADMISSION_INVALID';END IF;
 -- This row was inserted above in this transaction, never an existing/replayed user message.
 DELETE FROM public.ai_assistant_messages WHERE id=inserted AND owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_child AND role='user';
 SELECT * INTO STRICT j FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=p_child;
 RETURN to_jsonb(j);
END;$$;

CREATE OR REPLACE FUNCTION public.ai_image_transition(p_owner uuid,p_request uuid,p_lease uuid,p_state varchar,p_sha varchar DEFAULT NULL,p_bytes integer DEFAULT NULL,p_error varchar DEFAULT NULL) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.ai_image_jobs%ROWTYPE;a uuid;
BEGIN
 SELECT * INTO j FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND request_id=p_request AND lease_id=p_lease AND lease_until>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN false;END IF;
 IF p_state NOT IN('unknown','running','storing','complete','failed','cancelled') THEN RAISE EXCEPTION 'AI_IMAGE_STATE_INVALID';END IF;
 IF j.state IN('complete','failed','cancelled') AND (NOT j.cleanup_required OR p_state NOT IN('complete','failed','cancelled')) THEN RETURN false;END IF;
 IF p_state='storing' THEN
  IF j.put_started THEN UPDATE public.ai_image_jobs SET lease_id=NULL,lease_until=clock_timestamp()+interval '3 seconds' WHERE owner_principal_id=p_owner AND request_id=p_request;RETURN false;END IF;
  IF j.cancel_requested OR j.deleted_at IS NOT NULL OR p_sha IS NULL OR p_bytes IS NULL OR p_sha!~'^[a-f0-9]{64}$' OR p_bytes NOT BETWEEN 1 AND 8388608 THEN RETURN false;END IF;
  UPDATE public.ai_image_jobs SET state='storing',sha256=p_sha,size_bytes=p_bytes,put_started=true,put_uncertain=true WHERE owner_principal_id=p_owner AND request_id=p_request;RETURN true;
 END IF;
 IF p_state='complete' AND (j.sha256 IS NULL OR NOT j.put_started) THEN RAISE EXCEPTION 'AI_IMAGE_STATE_INVALID';END IF;
 IF j.cancel_requested OR j.deleted_at IS NOT NULL THEN p_state:=CASE WHEN p_state IN('complete','failed','cancelled') THEN 'cancelled' ELSE p_state END;END IF;
 UPDATE public.ai_image_jobs SET state=p_state,error_code=p_error,put_uncertain=CASE WHEN p_state='complete' THEN false ELSE put_uncertain END,
 cleanup_required=cleanup_required OR (p_state='cancelled' AND sha256 IS NOT NULL),lease_id=NULL,lease_until=clock_timestamp()+interval '3 seconds' WHERE owner_principal_id=p_owner AND request_id=p_request;
 IF p_state IN('complete','failed','cancelled') THEN
  UPDATE public.ai_usage_journal SET status=CASE p_state WHEN 'complete' THEN 'succeeded' ELSE p_state END,error_code=p_error,actual_model=CASE WHEN p_state='complete' THEN coalesce((SELECT value->>'filename' FROM jsonb_array_elements(j.profile_snapshot->'manifest'->'models') WHERE value->>'role' IN('checkpoint','diffusion') LIMIT 1),'flux-2-klein-4b-fp8.safetensors') ELSE actual_model END,finished_at=clock_timestamp(),duration_ms=greatest(0,floor(extract(epoch FROM(clock_timestamp()-started_at))*1000)::bigint) WHERE owner_principal_id=p_owner AND request_id=p_request AND status IN('admitted','running');
 END IF;
 IF p_state='complete' AND j.deleted_at IS NULL AND NOT j.cancel_requested AND EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE id=j.thread_id AND owner_principal_id=p_owner) THEN
  SELECT account_id INTO a FROM public.principals WHERE id=p_owner;
  INSERT INTO public.ai_assistant_messages(thread_id,account_id,owner_principal_id,request_id,role,content) VALUES(j.thread_id,a,p_owner,p_request,'assistant','Изображение создано.') ON CONFLICT(thread_id,role,request_id) DO NOTHING;
 END IF;
 RETURN true;
END;$$;

CREATE OR REPLACE FUNCTION public.ai_image_history(p_owner uuid,p_thread uuid,p_request uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE child uuid;
BEGIN
 IF NOT public.ai_chat_owner_valid(p_owner) OR NOT EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE id=p_thread AND owner_principal_id=p_owner) THEN RETURN '[]';END IF;
 SELECT coalesce((SELECT r.child_request_id FROM public.ai_tool_image_receipts r WHERE r.owner_principal_id=p_owner AND r.thread_id=p_thread AND r.parent_request_id=p_request),p_request) INTO child;
 RETURN coalesce((SELECT jsonb_build_array(jsonb_build_object('requestId',request_id,'recipe',recipe,'profileName',profile_name,'width',size,'height',public.ai_image_height(size),'mimeType','image/png','sizeBytes',size_bytes,'downloadUrl','/api/ai/threads/'||thread_id||'/image-generations/'||request_id||'/image')) FROM public.ai_image_jobs WHERE owner_principal_id=p_owner AND thread_id=p_thread AND request_id=child AND state='complete' AND deleted_at IS NULL AND NOT cancel_requested),'[]');
END;$$;

CREATE FUNCTION public.ai_tool_image_selection(p_owner uuid,p_thread uuid,p_parent uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.ai_tool_request_receipts%ROWTYPE;selected varchar;
BEGIN
 IF NOT public.ai_chat_owner_valid(p_owner) OR NOT EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE id=p_thread AND owner_principal_id=p_owner) THEN RAISE EXCEPTION 'AI_SCOPE_DENIED' USING ERRCODE='42501';END IF;
 SELECT * INTO r FROM public.ai_tool_request_receipts WHERE owner_principal_id=p_owner AND request_id=p_parent AND thread_id=p_thread;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT coalesce(r.image_recipe,recipe) INTO selected FROM public.ai_image_settings WHERE singleton_key;
 RETURN jsonb_build_object('recipe',selected,'profileDigest',coalesce(r.image_profile_digest,(public.ai_image_profile_snapshot(selected)->>'digest')));
END;$$;

CREATE FUNCTION public.ai_tool_image_begin_profile(p_owner uuid,p_thread uuid,p_parent uuid,p_child uuid,p_prompt varchar,p_size integer,p_provider uuid,p_seed bigint,p_ready boolean,p_graph_digest varchar,p_recipe varchar,p_context jsonb,p_target jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.ai_tool_request_receipts%ROWTYPE;c public.ai_image_settings%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,7312));
 IF NOT public.ai_chat_owner_valid(p_owner) THEN RAISE EXCEPTION 'AI_SCOPE_DENIED' USING ERRCODE='42501';END IF;
 -- Historical replay reaches the original payload/file-binding checks before
 -- consulting current visibility, default profile or endpoint configuration.
 IF NOT EXISTS(SELECT 1 FROM public.ai_tool_image_receipts WHERE owner_principal_id=p_owner AND parent_request_id=p_parent) THEN
  SELECT * INTO STRICT c FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
  SELECT * INTO r FROM public.ai_tool_request_receipts WHERE owner_principal_id=p_owner AND request_id=p_parent AND thread_id=p_thread FOR UPDATE;
  IF NOT FOUND OR coalesce(r.image_recipe,c.recipe) IS DISTINCT FROM p_recipe OR p_context->>'requestedRecipe' IS DISTINCT FROM p_recipe
  OR (r.image_profile_digest IS NOT NULL AND r.image_profile_digest IS DISTINCT FROM p_context->>'definitionDigest') THEN RAISE EXCEPTION 'AI_TOOL_ADMISSION_INVALID';END IF;
  UPDATE public.ai_tool_request_receipts SET image_admission_context=p_context WHERE owner_principal_id=p_owner AND request_id=p_parent;
 END IF;
 IF p_target IS NOT NULL THEN
  RETURN public.ai_tool_image_file_begin(p_owner,p_thread,p_parent,p_child,p_prompt,p_size,p_provider,p_seed,p_ready,p_graph_digest,p_recipe,p_target);
 END IF;
 RETURN public.ai_tool_image_begin(p_owner,p_thread,p_parent,p_child,p_prompt,p_size,p_provider,p_seed,p_ready,p_graph_digest,p_recipe);
END;$$;
REVOKE ALL ON FUNCTION public.ai_tool_image_selection(uuid,uuid,uuid),public.ai_tool_image_begin_profile(uuid,uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_tool_image_selection(uuid,uuid,uuid),public.ai_tool_image_begin_profile(uuid,uuid,uuid,uuid,varchar,integer,uuid,bigint,boolean,varchar,varchar,jsonb,jsonb) TO asalab_app;

-- Recovery of acknowledged-or-lost administrative writes precedes current
-- endpoint lookup. Only server enrichment is removed from the original intent.
CREATE FUNCTION public.ai_image_settings_replay(p_actor uuid,p_input jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 SELECT payload INTO prior FROM public.ai_image_settings_writes WHERE actor=p_actor AND request_id=(p_input->>'requestId')::uuid;
 IF NOT FOUND THEN RETURN false;END IF;
 IF (prior-'endpointRevision'-'endpointFingerprint') IS DISTINCT FROM p_input THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
 RETURN true;
END;$$;
CREATE FUNCTION public.ai_image_profile_publish_replay(p_actor uuid,p_recipe varchar,p_input jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior jsonb;
BEGIN
 IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin' THEN RAISE EXCEPTION 'AI_ADMIN_DENIED' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM public.ai_image_settings WHERE singleton_key FOR UPDATE;
 SELECT payload INTO prior FROM public.ai_image_profile_writes WHERE actor=p_actor AND request_id=(p_input->>'requestId')::uuid;
 IF NOT FOUND THEN RETURN false;END IF;
 IF prior IS DISTINCT FROM (p_input||jsonb_build_object('kind','publish','recipe',p_recipe)) THEN RAISE EXCEPTION 'AI_REQUEST_ID_REUSED';END IF;
 RETURN true;
END;$$;
REVOKE ALL ON FUNCTION public.ai_image_settings_replay(uuid,jsonb),public.ai_image_profile_publish_replay(uuid,varchar,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_image_settings_replay(uuid,jsonb),public.ai_image_profile_publish_replay(uuid,varchar,jsonb) TO asalab_app;
