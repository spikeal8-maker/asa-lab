-- One-way metadata upgrade for catalog rows saved before 0365. No new models,
-- scope changes, credential changes or job mutations. Keep administrator choices.
CREATE FUNCTION public.ai_polza_fill_media_options(p_version bigint,p_revision bigint,p_updates jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  s public.ai_polza_settings%ROWTYPE;
  c public.ai_polza_catalog_state%ROWTYPE;
  changed integer;
BEGIN
  SELECT * INTO s FROM public.ai_polza_settings WHERE singleton_key FOR SHARE;
  SELECT * INTO c FROM public.ai_polza_catalog_state WHERE singleton_key FOR UPDATE;
  IF s.enabled IS NOT TRUE OR s.api_key_ciphertext IS NULL OR s.revision IS DISTINCT FROM p_revision
    OR c.revision IS DISTINCT FROM p_version OR c.credential_fingerprint IS DISTINCT FROM s.key_fingerprint
  THEN RETURN 0; END IF;
  IF jsonb_typeof(p_updates) IS DISTINCT FROM 'array' OR jsonb_array_length(p_updates)>1200
    OR octet_length(p_updates::text)>2097152 THEN RAISE EXCEPTION 'AI_POLZA_INVALID'; END IF;

  UPDATE public.ai_polza_models m
  SET media_profile=m.media_profile || jsonb_build_object(
    'options',u->'options','images',coalesce(m.media_profile->'images','false'::jsonb)='true'::jsonb
      OR (u->'images'='true'::jsonb AND m.kind IN ('image','video') AND m.media_profile->>'source'='prompt'))
  FROM jsonb_array_elements(p_updates) u
  WHERE m.id=u->>'id' AND m.kind=u->>'kind' AND m.selected AND m.active
    AND c.media_kinds ? m.kind AND m.kind IN ('image','video','audio','3d')
    AND m.media_profile->>'source'=u->>'source' AND NOT (m.media_profile ? 'options')
    AND jsonb_typeof(u->'options')='array' AND jsonb_array_length(u->'options')<=32
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(u->'options') o
      WHERE coalesce(o->>'key','') NOT IN (
        'aspect_ratio','resolution','image_resolution','size','duration','generate_audio','sound','quality','output_format',
        'geometry_quality','texture_quality','topology','texture','should_texture','pbr','enable_pbr','voice',
        'instrumental','soundLoop','response_format'
      ) OR jsonb_typeof(o->'values') IS DISTINCT FROM 'array' OR jsonb_array_length(o->'values') NOT BETWEEN 1 AND 100
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(o->'values') v
          WHERE jsonb_typeof(v) NOT IN ('string','boolean','number') OR length(v::text)>66)
    );
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed>0 THEN
    UPDATE public.ai_polza_catalog_state SET revision=revision+1 WHERE singleton_key;
  END IF;
  RETURN changed;
END;$$;
REVOKE ALL ON FUNCTION public.ai_polza_fill_media_options(bigint,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_polza_fill_media_options(bigint,bigint,jsonb) TO asalab_app;
