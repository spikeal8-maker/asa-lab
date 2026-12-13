-- Widen only the approved ranges. Existing installations retain their saved
-- limits until the platform administrator refreshes the catalogue and opts in.
ALTER TABLE public.ai_polza_models
  DROP CONSTRAINT ai_polza_models_max_output_tokens_check,
  ADD CONSTRAINT ai_polza_models_max_output_tokens_check CHECK(max_output_tokens BETWEEN 1 AND 32768);
ALTER TABLE public.ai_web_search_settings
  DROP CONSTRAINT ai_web_search_settings_pages_limit_check,
  ADD CONSTRAINT ai_web_search_settings_pages_limit_check CHECK(pages_limit BETWEEN 0 AND 4),
  DROP CONSTRAINT ai_web_search_settings_vision_results_check,
  ADD CONSTRAINT ai_web_search_settings_vision_results_check CHECK(vision_results BETWEEN 0 AND 4);
ALTER TABLE public.ai_web_search_receipts
  DROP CONSTRAINT ai_web_search_receipts_reserved_units_check,
  ADD CONSTRAINT ai_web_search_receipts_reserved_units_check CHECK(reserved_units BETWEEN 0 AND 5);

-- Keep the role checks, audit, CAS, receipt matching and request snapshot code
-- in the installed functions. Abort upgrade if any expected gate has changed.
DO $migration$
DECLARE
  change record;
  definition text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('public.ai_polza_catalog_apply(uuid,bigint,jsonb)', 'NOT BETWEEN 1 AND 8192', 'NOT BETWEEN 1 AND 32768'),
    ('public.ai_web_search_media_set(uuid,boolean,boolean,integer,bigint,varchar,jsonb,jsonb,varchar,integer,integer,integer,boolean,integer)',
      'p_vision NOT BETWEEN 0 AND 2','p_vision NOT BETWEEN 0 AND 4'),
    ('public.ai_web_search_retrieval_set(uuid,boolean,boolean,integer,bigint,varchar,jsonb,jsonb,varchar,integer,integer,integer)',
      'p_pages NOT BETWEEN 0 AND 2','p_pages NOT BETWEEN 0 AND 4'),
    ('public.ai_web_search_claim(uuid,uuid,uuid,varchar,varchar,integer)',
      'p_units NOT BETWEEN 1 AND 3','p_units NOT BETWEEN 1 AND 5'),
    ('public.ai_usage_finish_before_budgets(uuid,uuid,varchar,varchar,bigint,bigint,varchar)',
      $old$'ai_tool_call_invalid'$old$, $new$'ai_tool_call_invalid','ai_output_limit','ai_input_limit'$new$),
    ('public.ai_tool_policy_set(uuid,bigint,uuid,jsonb)',
      $old$(SELECT count(*) FROM jsonb_object_keys(v_item))<>3$old$,
      $new$(SELECT count(*) FROM jsonb_object_keys(v_item - 'outputTokens'))<>3 OR
      (v_item ? 'outputTokens' AND (v_item->>'id' NOT IN ('create_working_file','edit_working_file')
        OR jsonb_typeof(v_item->'outputTokens') IS DISTINCT FROM 'number'
        OR (v_item->>'outputTokens')::numeric NOT IN (2048,4096,8192,16384,32768)))$new$)
  ) AS changes(signature, before_gate, after_gate)
  LOOP
    definition := pg_get_functiondef(change.signature::regprocedure);
    IF strpos(definition,change.before_gate)=0 THEN
      RAISE EXCEPTION 'Unexpected gate in %',change.signature;
    END IF;
    EXECUTE replace(definition,change.before_gate,change.after_gate);
  END LOOP;
END
$migration$;
