-- Historical totals only. Never cache profiles, authorization decisions,
-- per-viewer rank, or the source of truth for a game or score.
CREATE TABLE games.ranking_history (
  bucket text PRIMARY KEY, computed_at timestamptz NOT NULL, through_time timestamptz NOT NULL,
  totals jsonb NOT NULL
);
ALTER TABLE games.ranking_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.ranking_history FORCE ROW LEVEL SECURITY;
REVOKE ALL ON games.ranking_history FROM PUBLIC,asalab_app;

-- Existing finished-month indexes start with scope. The rolling indexes for
-- Schulte and bots start with size/game and cannot seek the all-ladder delta.
-- played_at can predate an offline submission by days. Keep the receipt
-- boundary separate from the event time, without rewriting historical rows.
ALTER TABLE games.schulte_times ADD COLUMN recorded_at timestamptz;
ALTER TABLE games.schulte_times ALTER COLUMN recorded_at SET DEFAULT clock_timestamp();
CREATE INDEX games_schulte_delta ON games.schulte_times(circle,coalesce(recorded_at,played_at));
CREATE INDEX games_schulte_expiry ON games.schulte_times(circle,played_at);
CREATE INDEX games_bot_delta ON games.bot_wins(played_at);

CREATE FUNCTION games.ranking_window(p_scope text,a jsonb,since_time timestamptz,until_time timestamptz,window_start timestamptz,receipt_end timestamptz)
RETURNS TABLE(category text,player_id uuid,score bigint,total bigint,wins bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH results AS (
   SELECT 'chess' category,p.player_id, m.scope_bindings bindings,
     (m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END) ::int points
   FROM games.chess_matches m JOIN games.chess_participants p ON p.match_id=m.id
   WHERE m.status='finished' AND m.scope=p_scope AND m.updated_at>=floor(extract(epoch FROM since_time)*1000)::bigint
     AND (until_time IS NULL OR m.updated_at<floor(extract(epoch FROM until_time)*1000)::bigint)
   UNION ALL
   SELECT 'checkers',p.player_id,m.scope_bindings,
     (m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END)::int
   FROM games.checkers_matches m JOIN games.checkers_participants p ON p.match_id=m.id
   WHERE m.status='finished' AND m.scope=p_scope AND m.updated_at>=floor(extract(epoch FROM since_time)*1000)::bigint
     AND (until_time IS NULL OR m.updated_at<floor(extract(epoch FROM until_time)*1000)::bigint)
   UNION ALL
   SELECT 'schulte-'||size,player_id,affiliations,elapsed FROM games.schulte_times
   WHERE played_at>=window_start AND coalesce(recorded_at,played_at)>=since_time
     AND (until_time IS NULL OR played_at<until_time)
     AND (receipt_end IS NULL OR coalesce(recorded_at,played_at)<receipt_end) AND circle=p_scope
   UNION ALL
   SELECT game||'-bots',player_id,affiliations,points FROM games.bot_wins
   WHERE played_at>=since_time AND (until_time IS NULL OR played_at<until_time) AND p_scope=ANY(circles)
 )
   -- Filter each result before grouping. Membership can change between matches.
   SELECT category,player_id,
     CASE WHEN category LIKE 'schulte-%' THEN min(points) ELSE sum(coalesce(points,0)) END score,
     count(*) total,count(*) FILTER(WHERE points>0) wins
   FROM results WHERE p_scope='platform' OR EXISTS (
     SELECT 1 FROM jsonb_array_elements(bindings) x CROSS JOIN jsonb_array_elements(a->'affiliations') y
     WHERE CASE WHEN p_scope='classroom' THEN x->>'classroomId'=y->>'classroomId' ELSE x->>'schoolId'=y->>'schoolId' END
   ) GROUP BY 1,2
$$;
REVOKE ALL ON FUNCTION games.ranking_window(text,jsonb,timestamptz,timestamptz,timestamptz,timestamptz) FROM PUBLIC,asalab_app;

-- A single room, a single school or the platform. Composite views take the
-- exact original path rather than caching arbitrary combinations of memberships.
CREATE FUNCTION games.ranking_totals(p_scope text,p_days int,a jsonb)
RETURNS TABLE(category text,player_id uuid,score bigint,total bigint,wins bigint)
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  key_name text; stamp timestamptz:=statement_timestamp();
  since_time timestamptz:=now()-make_interval(hours=>24*p_days);
  -- Keep the first 90s live even when another transaction refreshes the
  -- snapshot. No member of the cached interval can expire during its use.
  edge_end timestamptz;
  snap games.ranking_history%ROWTYPE; guard bigint; refresh boolean;
BEGIN
  IF p_scope='platform' THEN key_name:='platform';
  ELSIF jsonb_array_length(a->'affiliations')=1 THEN
    key_name:=p_scope||':'||CASE WHEN p_scope='classroom' THEN a#>>'{affiliations,0,classroomId}'
                                 WHEN p_scope='school' THEN a#>>'{affiliations,0,schoolId}' END;
  END IF;
  IF key_name IS NULL THEN
    RETURN QUERY SELECT * FROM games.ranking_window(p_scope,a,since_time,NULL,since_time,NULL);
    RETURN;
  END IF;
  key_name:=key_name||':'||p_days;
  SELECT * INTO snap FROM games.ranking_history WHERE bucket=key_name;
  IF snap.computed_at IS NULL OR snap.computed_at<=stamp-interval '60 seconds' THEN
    guard:=hashtextextended('games:history:'||key_name,0);
    refresh:=pg_try_advisory_xact_lock(guard);
    IF NOT refresh AND (snap.computed_at IS NULL OR snap.computed_at<=stamp-interval '90 seconds') THEN
      -- Only a missing or too-old snapshot needs to wait. Never raise the lock budget.
      PERFORM pg_advisory_xact_lock(guard);
      refresh:=true;
    END IF;
    IF refresh THEN
      SELECT * INTO snap FROM games.ranking_history WHERE bucket=key_name;
      IF snap.computed_at IS NULL OR snap.computed_at<=stamp-interval '60 seconds' THEN
        -- Keep a live tail for in-flight transactions and immediate read-after-score.
        snap.computed_at:=stamp;
        edge_end:=stamp-make_interval(hours=>24*p_days)+interval '90 seconds';
        snap.through_time:=date_trunc('milliseconds',stamp-interval '30 seconds');
        SELECT coalesce(jsonb_agg(t),'[]') INTO snap.totals
          FROM games.ranking_window(p_scope,a,edge_end,snap.through_time,edge_end,snap.through_time) t;
        INSERT INTO games.ranking_history VALUES(key_name,stamp,snap.through_time,snap.totals)
        ON CONFLICT(bucket) DO UPDATE SET computed_at=excluded.computed_at,
          through_time=excluded.through_time,totals=excluded.totals;
      END IF;
    END IF;
  END IF;
  -- Expiring results are selected by play time; receipts at/after through_time
  -- belong only to the live tail, including delayed Schulte submissions.
  edge_end:=snap.computed_at-make_interval(hours=>24*p_days)+interval '90 seconds';
  RETURN QUERY SELECT * FROM jsonb_to_recordset(snap.totals)
    AS h(category text,player_id uuid,score bigint,total bigint,wins bigint)
    UNION ALL SELECT * FROM games.ranking_window(p_scope,a,since_time,edge_end,since_time,snap.through_time)
    UNION ALL SELECT * FROM games.ranking_window(p_scope,a,snap.through_time,NULL,since_time,NULL);
END $$;
REVOKE ALL ON FUNCTION games.ranking_totals(text,int,jsonb) FROM PUBLIC,asalab_app;

-- Keep the existing six-argument contract and live scope/peer checks from 0363.
CREATE OR REPLACE FUNCTION games.rank_for_circle(p_game text,p_scope text,p_size int,p_days integer,p_live boolean,p_class uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; peer jsonb; candidate record; leaders jsonb:='[]';
 -- Only award names leave this function, never the map of internal player IDs.
 awards jsonb:='{}'; ladder text; place_no int; sport text; decorated jsonb;
 -- Reuse the eligibility decision across ladders within this single request.
 eligibility jsonb:='{}'; allowed boolean;
 selected text:=CASE WHEN p_game='schulte' THEN 'schulte-'||p_size ELSE p_game END;
 since_time timestamptz:=now()-make_interval(hours=>24*p_days);
 own jsonb; rank_no integer:=0; base_game text:=split_part(p_game,'-',1); personal int; recent bigint; badges jsonb; own_wins bigint;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 IF p_days NOT IN(7,30) OR p_size NOT BETWEEN 3 AND 8 OR p_game NOT IN('chess','checkers','chess-bots','checkers-bots','schulte') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_class IS NOT NULL THEN
   IF p_scope<>'classroom' OR NOT (a->'affiliations' @> jsonb_build_array(jsonb_build_object('classroomId',p_class))) THEN
     RETURN '{"error":"POLICY_DENIED"}';
   END IF;
   a:=jsonb_set(a,'{affiliations}',(SELECT jsonb_agg(x) FROM jsonb_array_elements(a->'affiliations') x WHERE x->>'classroomId'=p_class::text));
 END IF;
 IF p_live THEN
   selected:='live';
 ELSE
 own:=games.profile_face(actor,base_game)||jsonb_build_object('editable',games.can_name(actor),'me',true,'wins',0,'games',0);
 IF p_game='schulte' THEN
   SELECT min(elapsed) INTO personal FROM games.schulte_records WHERE player_id IN(SELECT games.lineage(actor)) AND size=p_size;
   SELECT min(elapsed) INTO recent FROM games.schulte_times WHERE player_id IN(SELECT games.lineage(actor))
    AND size=p_size AND circle=p_scope AND played_at>=since_time
    AND (p_class IS NULL OR affiliations @> jsonb_build_array(jsonb_build_object('classroomId',p_class)));
 ELSIF p_game IN ('chess-bots','checkers-bots') THEN
   SELECT sum(points),count(*),jsonb_agg(DISTINCT opponent) INTO recent,own_wins,badges
    FROM games.bot_wins WHERE game=split_part(p_game,'-',1) AND player_id IN(SELECT games.lineage(actor))
    AND played_at>=since_time AND p_scope=ANY(circles) AND (p_scope='platform' OR
      CASE WHEN p_class IS NULL THEN affiliations=a->'affiliations'
           ELSE affiliations @> jsonb_build_array(jsonb_build_object('classroomId',p_class)) END);
 END IF;
 END IF;
 FOR candidate IN
 -- Combine recent results and historical totals before resolving canonical IDs.
 WITH by_player AS (
   SELECT * FROM games.ranking_totals(p_scope,p_days,a)
 ), scores AS (
   -- Resolve merged accounts once per player and ladder, never per move or attempt.
   -- Most IDs are already canonical and need no lineage traversal.
   SELECT b.category, CASE WHEN p.canonical_id IS NULL THEN p.id ELSE games.canonical(p.id) END id,
     CASE WHEN b.category LIKE 'schulte-%' THEN min(b.score) ELSE sum(b.score)::bigint END score,
     sum(b.total)::bigint total, sum(b.wins)::bigint wins
   FROM by_player b JOIN games.players p ON p.id=b.player_id GROUP BY 1,2
 )
 SELECT s.*,bool_or(s.id=actor AND s.score>0) OVER(PARTITION BY category) has_own,
   max(s.total) FILTER(WHERE s.id=actor) OVER(PARTITION BY category) own_total FROM scores s
 ORDER BY (category=selected),category,CASE WHEN category LIKE 'schulte-%' THEN s.score ELSE -s.score END,
   CASE WHEN category NOT LIKE 'schulte-%' THEN -s.wins END,s.id
 LOOP
   IF ladder IS DISTINCT FROM candidate.category THEN
     ladder:=candidate.category; place_no:=0; sport:=split_part(ladder,'-',1);
     IF ladder=selected AND candidate.own_total IS NOT NULL THEN
       own:=own||jsonb_build_object('games',candidate.own_total);
     END IF;
   END IF;
   IF candidate.score=0 OR (ladder<>selected AND place_no>=10) THEN CONTINUE; END IF;
   allowed:=(eligibility->>(candidate.id::text))::boolean;
   IF allowed IS NULL THEN
     peer:=games.access(candidate.id);
     allowed:=coalesce(games.chess_scope_allowed(peer,p_scope) AND games.can_pair(a,peer,p_scope),false);
     IF place_no<10 AND allowed THEN
       eligibility:=jsonb_set(eligibility,ARRAY[candidate.id::text],'true'::jsonb);
     END IF;
   END IF;
   IF allowed THEN
     IF place_no<10 THEN
       place_no:=place_no+1;
       decorated:=coalesce(awards->(candidate.id::text),'[]'::jsonb);
       -- One tier per sport. A podium supersedes a top-ten finish in any other mode.
       IF NOT (decorated ? sport) THEN
         decorated:=decorated - (sport||'-10');
         awards:=jsonb_set(awards,ARRAY[candidate.id::text],decorated||
           jsonb_build_array(CASE WHEN place_no<=3 THEN sport ELSE sport||'-10' END));
       END IF;
     END IF;
     IF ladder<>selected THEN CONTINUE; END IF;
     rank_no:=rank_no+1;
     IF candidate.id=actor THEN
       own:=own||jsonb_build_object('rank',rank_no,'score',candidate.score,'games',candidate.total,'wins',candidate.wins);
     END IF;
     IF rank_no<=10 THEN
       leaders:=leaders||jsonb_build_array((CASE WHEN candidate.id=actor THEN own ELSE games.profile_face(candidate.id,base_game) END)||
          jsonb_build_object('honors',coalesce(awards->(candidate.id::text),'[]'::jsonb),'score',candidate.score,'me',candidate.id=actor,'wins',candidate.wins,'games',candidate.total,'rank',rank_no));
     END IF;
     EXIT WHEN rank_no>=10 AND (NOT candidate.has_own OR own ? 'rank');
   END IF;
 END LOOP;
 IF p_live THEN RETURN awards; END IF;
 own:=own||jsonb_build_object('honors',coalesce(awards->(actor::text),'[]'::jsonb));
 RETURN jsonb_build_object('self',own,'leaders',leaders,'personal',personal,'recent',recent,'badges',badges,'wins',own_wins);
END $$;

-- Include late Schulte receipts when invalidating the viewer’s header.
CREATE OR REPLACE FUNCTION games.cached_awards(p_scope text,a jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; viewer uuid:=games.actor_id(); bucket text; prior timestamptz; lock_id bigint;
BEGIN
 IF viewer IS NULL OR games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{}'::jsonb; END IF;
 IF p_scope='platform' THEN bucket:='platform';
 ELSIF jsonb_array_length(a->'affiliations')=1 AND jsonb_array_length(a->'rules')=1
   AND a#>>'{rules,0,scope}'=p_scope THEN
   -- Single-seat peers with the same scope share eligibility. Never pool
   -- different classrooms or the combined circles of linked identities.
   bucket:=p_scope||':'||(a#>>'{affiliations,0,classroomId}');
 END IF;
 IF bucket IS NULL THEN RETURN games.rank_data('chess',p_scope,5,30,true); END IF;
 SELECT computed_at,medals INTO prior,result FROM games.award_snapshots WHERE circle_key=bucket;
 IF prior>now()-interval '5 minutes'
   AND NOT EXISTS(SELECT 1 FROM games.bot_wins WHERE player_id=viewer AND played_at>prior AND p_scope=ANY(circles))
   AND NOT EXISTS(SELECT 1 FROM games.schulte_times WHERE player_id=viewer AND coalesce(recorded_at,played_at)>prior AND circle=p_scope)
   AND NOT EXISTS(SELECT 1 FROM games.chess_matches m JOIN games.chess_participants p ON p.match_id=m.id
     WHERE p.player_id=viewer AND m.status='finished' AND m.scope=p_scope AND m.updated_at>=extract(epoch FROM prior)*1000)
   AND NOT EXISTS(SELECT 1 FROM games.checkers_matches m JOIN games.checkers_participants p ON p.match_id=m.id
     WHERE p.player_id=viewer AND m.status='finished' AND m.scope=p_scope AND m.updated_at>=extract(epoch FROM prior)*1000)
 THEN RETURN result; END IF;
 lock_id:=hashtextextended('games:medals:'||bucket,0);
 IF NOT pg_try_advisory_xact_lock(lock_id) THEN
   IF prior>now()-interval '6 minutes' THEN RETURN result; END IF;
   -- Only on the first fill, share the in-flight calculation instead of
   -- returning a false empty podium. The ranking lock timeout bounds the wait.
   PERFORM pg_advisory_xact_lock(lock_id);
 END IF;
 SELECT medals INTO result FROM games.award_snapshots WHERE circle_key=bucket
   AND (prior IS NULL OR computed_at>prior);
 IF FOUND THEN RETURN result; END IF;
 result:=games.rank_data('chess',p_scope,5,30,true);
 IF result ? 'error' THEN RETURN '{}'::jsonb; END IF;
 INSERT INTO games.award_snapshots VALUES(bucket,statement_timestamp(),result)
 ON CONFLICT(circle_key) DO UPDATE SET computed_at=excluded.computed_at,medals=excluded.medals;
 RETURN result;
END $$;
