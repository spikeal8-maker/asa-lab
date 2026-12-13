-- Preserve the existing permission checks, candidate set, keyset and export paths.
-- Both the count and the filter use the same snapshot cutoff as last_activity.
DO $migration$
DECLARE
  definition text := pg_get_functiondef(
    'public.admin_user_catalog_v2(uuid,varchar,uuid,varchar,varchar,varchar,varchar,varchar,integer,jsonb,jsonb,varchar)'::regprocedure
  );
  gate text := $old$coalesce(p_filters->>'activity','all') NOT IN('all','observed','unknown')$old$;
  predicate text := $old$AND (coalesce(p_filters->>'activity','all')='all' OR (p_filters->>'activity'='observed')=(activity_at IS NOT NULL))$old$;
  counter text := $old$'activeObserved',(SELECT count(*) FROM filtered WHERE activity_at IS NOT NULL)$old$;
  recent text := $sql$coalesce(activity_at > v_at - make_interval(days => coalesce((p_filters->>'days')::integer,30)) AND activity_at <= v_at, false)$sql$;
BEGIN
  IF strpos(definition,gate)=0 OR strpos(definition,predicate)=0 OR strpos(definition,counter)=0 THEN
    RAISE EXCEPTION 'Unexpected admin_user_catalog_v2 activity projection';
  END IF;
  definition := replace(definition,gate,
    $new$coalesce(p_filters->>'activity','all') NOT IN('all','observed','unknown','recent','quiet')$new$);
  definition := replace(definition,predicate,format($new$AND CASE coalesce(p_filters->>'activity','all')
        WHEN 'all' THEN true
        WHEN 'observed' THEN activity_at IS NOT NULL
        WHEN 'unknown' THEN activity_at IS NULL
        WHEN 'recent' THEN %1$s
        WHEN 'quiet' THEN NOT %1$s
        ELSE false
      END$new$,recent));
  definition := replace(definition,counter,
    counter || $new$,'activeInPeriod',(SELECT count(*) FROM filtered WHERE $new$ || recent || ')');
  EXECUTE definition;
END
$migration$;
