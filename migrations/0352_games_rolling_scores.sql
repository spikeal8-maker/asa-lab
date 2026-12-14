-- Only completed, server-checked bot wins and timed rounds enter the rolling tables.
CREATE TABLE games.bot_wins(
 player_id uuid NOT NULL REFERENCES games.players(id), game text NOT NULL CHECK(game IN ('chess','checkers')),
 fingerprint text NOT NULL, opponent text NOT NULL, points int NOT NULL CHECK(points BETWEEN 1 AND 20),
 played_at timestamptz NOT NULL DEFAULT clock_timestamp(), affiliations jsonb NOT NULL, circles text[] NOT NULL,
 PRIMARY KEY(player_id,game,fingerprint)
);
CREATE INDEX bot_recent ON games.bot_wins(game,played_at);
CREATE TABLE games.schulte_times(
 player_id uuid NOT NULL REFERENCES games.players(id), size int NOT NULL CHECK(size BETWEEN 3 AND 6),
 played_at timestamptz NOT NULL DEFAULT clock_timestamp(), elapsed int NOT NULL,
 circle text NOT NULL, affiliations jsonb NOT NULL
);
CREATE INDEX schulte_recent ON games.schulte_times(circle,size,played_at);
CREATE INDEX schulte_personal ON games.schulte_times(player_id,played_at);
CREATE TABLE games.schulte_records(
 player_id uuid NOT NULL REFERENCES games.players(id), size int NOT NULL, elapsed int NOT NULL,
 PRIMARY KEY(player_id,size)
);
-- Old monthly scores have no precise time of play. Preserve them as personal records only.
INSERT INTO games.schulte_records SELECT player_id,5,min(elapsed) FROM games.schulte_bests GROUP BY player_id;
ALTER TABLE games.bot_wins ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.bot_wins FORCE ROW LEVEL SECURITY;
ALTER TABLE games.schulte_times ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.schulte_times FORCE ROW LEVEL SECURITY;
ALTER TABLE games.schulte_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.schulte_records FORCE ROW LEVEL SECURITY;
REVOKE ALL ON games.bot_wins,games.schulte_times,games.schulte_records FROM PUBLIC,asalab_app;

CREATE FUNCTION games.record_bot_win(p_game text,p_fingerprint text,p_bot text,p_points integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; circles text[];
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 SELECT array_agg(s) INTO circles FROM unnest(ARRAY['classroom','school','platform']) s WHERE games.chess_scope_allowed(a,s);
 IF circles IS NULL THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 INSERT INTO games.bot_wins(player_id,game,fingerprint,opponent,points,affiliations,circles)
 VALUES(actor,p_game,p_fingerprint,p_bot,p_points,a->'affiliations',circles) ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('added',FOUND,'points',p_points);
END $$;

CREATE FUNCTION games.schulte_round(p_scope text,p_token uuid,p_steps integer[],p_size int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; attempt games.schulte_attempts; ms integer; best integer;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_size IS NULL OR p_size NOT BETWEEN 3 AND 6 THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 IF p_token IS NULL THEN
   INSERT INTO games.schulte_attempts AS old VALUES(actor,gen_random_uuid(),
    ARRAY(SELECT i FROM generate_series(1,p_size*p_size) i ORDER BY random()),clock_timestamp(),p_scope,a->'affiliations')
   ON CONFLICT(player_id) DO UPDATE SET token=excluded.token,board=excluded.board,started=excluded.started,
    circle=excluded.circle,affiliations=excluded.affiliations
   RETURNING * INTO attempt;
   RETURN jsonb_build_object('token',attempt.token,'board',attempt.board);
 END IF;
 DELETE FROM games.schulte_attempts WHERE player_id=actor AND token=p_token AND circle=p_scope RETURNING * INTO attempt;
 IF NOT FOUND OR attempt.affiliations<>a->'affiliations' OR attempt.started<clock_timestamp()-interval '10 minutes'
 THEN RETURN '{"ranked":false}'; END IF;
 ms:=floor(extract(epoch FROM clock_timestamp()-attempt.started)*1000);
 IF ms<60*p_size*p_size OR cardinality(attempt.board)<>p_size*p_size OR cardinality(p_steps) IS DISTINCT FROM p_size*p_size OR EXISTS(
   SELECT 1 FROM generate_series(1,p_size*p_size) i WHERE attempt.board[p_steps[i]+1] IS DISTINCT FROM i
 ) THEN RETURN '{"ranked":false}'; END IF;
 DELETE FROM games.schulte_times WHERE player_id=actor AND played_at<now()-interval '720 hours';
 INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations) VALUES(actor,p_size,ms,p_scope,attempt.affiliations);
 INSERT INTO games.schulte_records AS old VALUES(actor,p_size,ms) ON CONFLICT(player_id,size)
 DO UPDATE SET elapsed=least(old.elapsed,excluded.elapsed) RETURNING elapsed INTO best;
 RETURN jsonb_build_object('ranked',true,'elapsed',ms,'best',best);
END $$;

CREATE FUNCTION games.champions(p_game text,p_scope text,p_size int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; peer jsonb; candidate record; leaders jsonb:='[]';
 since_time timestamptz:=now()-interval '720 hours';
 since_ms bigint:=floor(extract(epoch FROM since_time)*1000);
 personal int; recent bigint; badges jsonb; own_wins bigint;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_game='schulte' THEN
   SELECT min(elapsed) INTO personal FROM games.schulte_records WHERE player_id IN(SELECT games.lineage(actor)) AND size=p_size;
   SELECT min(elapsed) INTO recent FROM games.schulte_times WHERE player_id IN(SELECT games.lineage(actor))
    AND size=p_size AND circle=p_scope AND played_at>=since_time;
 ELSIF p_game IN ('chess-bots','checkers-bots') THEN
   SELECT sum(points),count(*),jsonb_agg(DISTINCT opponent) INTO recent,own_wins,badges
    FROM games.bot_wins WHERE game=split_part(p_game,'-',1) AND player_id IN(SELECT games.lineage(actor))
    AND played_at>=since_time AND p_scope=ANY(circles) AND (p_scope='platform' OR affiliations=a->'affiliations');
 END IF;
 FOR candidate IN
 WITH results AS (
   SELECT p.player_id, m.scope_bindings bindings, 1 points
   FROM games.chess_matches m JOIN games.chess_participants p ON p.match_id=m.id
   WHERE p_game='chess' AND m.status='finished' AND m.scope=p_scope AND m.updated_at>=since_ms
   AND m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END
   UNION ALL
   SELECT p.player_id, m.scope_bindings bindings, 1 points
   FROM games.checkers_matches m JOIN games.checkers_participants p ON p.match_id=m.id
   WHERE p_game='checkers' AND m.status='finished' AND m.scope=p_scope AND m.updated_at>=since_ms
   AND m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END
   UNION ALL
   SELECT player_id,affiliations,elapsed FROM games.schulte_times
   WHERE p_game='schulte' AND size=p_size AND played_at>=since_time AND circle=p_scope
   UNION ALL
   SELECT player_id,affiliations,points FROM games.bot_wins
   WHERE p_game IN ('chess-bots','checkers-bots') AND game=split_part(p_game,'-',1)
    AND played_at>=since_time AND p_scope=ANY(circles)
 ), scores AS (
   SELECT games.canonical(player_id) id, CASE WHEN p_game='schulte' THEN min(points) ELSE sum(points) END score,count(*) wins
   FROM results WHERE p_scope='platform' OR EXISTS (
     SELECT 1 FROM jsonb_array_elements(bindings) x CROSS JOIN jsonb_array_elements(a->'affiliations') y
     WHERE CASE WHEN p_scope='classroom' THEN x->>'classroomId'=y->>'classroomId' ELSE x->>'schoolId'=y->>'schoolId' END
   ) GROUP BY 1
 )
 SELECT s.id,s.score,s.wins,p.alias FROM scores s JOIN games.players p ON p.id=s.id
 ORDER BY CASE WHEN p_game='schulte' THEN s.score ELSE -s.score END,CASE WHEN p_game<>'schulte' THEN -s.wins END,s.id
 LOOP
   peer:=games.access(candidate.id);
   IF games.chess_scope_allowed(peer,p_scope) AND games.can_pair(a,peer,p_scope) THEN
     leaders:=leaders||jsonb_build_array(jsonb_build_object('alias',candidate.alias,'score',candidate.score,'me',candidate.id=actor,'wins',candidate.wins));
     EXIT WHEN jsonb_array_length(leaders)=5;
   END IF;
 END LOOP;
 RETURN jsonb_build_object('leaders',leaders,'personal',personal,'recent',recent,'badges',badges,'wins',own_wins);
END $$;

-- Keep old clients on the new 5x5 and rolling rules.
CREATE OR REPLACE FUNCTION games.schulte_round(p_scope text,p_token uuid,p_steps integer[]) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT games.schulte_round(p_scope,p_token,p_steps,5) $$;
CREATE OR REPLACE FUNCTION games.champions(p_game text,p_scope text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT games.champions(p_game,p_scope,5) $$;
REVOKE ALL ON FUNCTION games.champions(text,text,int),games.schulte_round(text,uuid,int[],int),games.record_bot_win(text,text,text,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.champions(text,text,int),games.schulte_round(text,uuid,int[],int),games.record_bot_win(text,text,text,int) TO asalab_app;
