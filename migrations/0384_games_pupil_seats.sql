-- Both inboxes, live leaderboard eligibility and public profile cards use this
-- resolver. Start from this player's aliases once, not a correlated source lookup
-- over every seat. Only plans are reusable; membership is read on every call.
-- Preserve 0294's distinction between candidate seats and active permission:
-- inactive pupil links still reach games.access so a revoked binding fails closed.
CREATE OR REPLACE FUNCTION games.pupil_seats(p_player uuid) RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  seat_ids uuid[];
  account_ids uuid[];
BEGIN
  SELECT array_agg(src.source_id) FILTER (WHERE src.source_kind='student_seat'),
         array_agg(src.source_id) FILTER (WHERE src.source_kind='account')
    INTO seat_ids,account_ids
  FROM games.player_sources src
  WHERE src.player_id=ANY(ARRAY(SELECT games.lineage(games.canonical(p_player))));

  IF account_ids IS NOT NULL THEN
    -- Either a direct account binding or the exact verified account link can
    -- confer a candidate seat. Do not use the narrower login resolution here.
    WITH active AS MATERIALIZED (
      SELECT a.id FROM public.accounts a WHERE a.id=ANY(account_ids) AND a.status='active'
    ), linked AS (
      SELECT s.id FROM active a JOIN public.classroom_student_seats s ON s.account_id=a.id
      UNION ALL
      SELECT sl.seat_id FROM active a
      JOIN public.learner_identity_links al ON al.account_id=a.id AND al.link_kind='account'
        AND al.status='active' AND al.disabled_at IS NULL
      JOIN public.learner_identity_links sl ON sl.tenant_id=al.tenant_id AND sl.school_id=al.school_id
        AND sl.learner_identity_id=al.learner_identity_id AND sl.link_kind='student_seat'
    )
    SELECT seat_ids || ARRAY(SELECT id FROM linked) INTO seat_ids;
  END IF;

  IF coalesce(cardinality(seat_ids),0)=0 THEN RETURN; END IF;
  -- 0086 enforces one link per seat. Join only that player's seat links to
  -- classrooms and learners. A stale classroom row count must not turn these
  -- checks into a scan of unrelated pairs when the class directory grows.
  RETURN QUERY
  WITH bound AS MATERIALIZED (
    SELECT s.id,s.classroom_id,s.tenant_id,sl.school_id,sl.learner_identity_id
    FROM public.classroom_student_seats s
    JOIN public.learner_identity_links sl ON sl.seat_id=s.id AND sl.link_kind='student_seat'
      AND sl.tenant_id=s.tenant_id
    WHERE s.id=ANY(seat_ids) AND s.status<>'removed'
  )
  SELECT DISTINCT b.id FROM bound b
  JOIN public.classrooms c ON c.id=b.classroom_id AND c.tenant_id=b.tenant_id
    AND c.school_id=b.school_id AND c.status='active'
  JOIN public.learner_identities learner ON learner.id=b.learner_identity_id
    AND learner.tenant_id=b.tenant_id AND learner.school_id=b.school_id;
END $$;
