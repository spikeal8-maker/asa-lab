-- Share existing web settings, revision check, authorization and audit.
ALTER TABLE public.ai_web_search_settings
 ADD COLUMN read_search_pages boolean NOT NULL DEFAULT true,
 ADD COLUMN vision_results integer NOT NULL DEFAULT 2 CHECK (vision_results BETWEEN 0 AND 2);

CREATE FUNCTION public.ai_web_search_media_set(
 p_actor uuid,p_enabled boolean,p_weather boolean,p_limit integer,p_revision bigint,p_request varchar,
 p_allowed jsonb,p_blocked jsonb,p_instructions varchar,p_results integer,p_pages integer,p_chars integer,
 p_read boolean,p_vision integer
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_read IS NULL OR p_vision IS NULL OR p_vision NOT BETWEEN 0 AND 2 THEN
  RAISE EXCEPTION 'AI_WEB_CONFIG_INVALID' USING ERRCODE='22023';
 END IF;
 PERFORM public.ai_web_search_retrieval_set(p_actor,p_enabled,p_weather,p_limit,p_revision,p_request,
   p_allowed,p_blocked,p_instructions,p_results,p_pages,p_chars);
 UPDATE public.ai_web_search_settings SET read_search_pages=p_read,vision_results=p_vision WHERE singleton_key;
 PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'administration.ai_web_search.media.update','integration','searxng',
  'admin_console',format('Read first pages %s, vision results %s',p_read,p_vision),NULL,p_request,p_request,'succeeded',p_revision,p_revision+1);
END;
$$;
REVOKE ALL ON FUNCTION public.ai_web_search_media_set(uuid,boolean,boolean,integer,bigint,varchar,jsonb,jsonb,varchar,integer,integer,integer,boolean,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_web_search_media_set(uuid,boolean,boolean,integer,bigint,varchar,jsonb,jsonb,varchar,integer,integer,integer,boolean,integer) TO asalab_app;
