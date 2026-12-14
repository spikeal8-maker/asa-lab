-- No writes on the match path. Read only completed games in the selected month.
CREATE INDEX chess_finished_month ON games.chess_matches(scope,updated_at)
 WHERE status='finished';
CREATE INDEX checkers_finished_month ON games.checkers_matches(scope,updated_at)
 WHERE status='finished';
CREATE TABLE games.schulte_attempts (
 player_id uuid PRIMARY KEY REFERENCES games.players(id), token uuid NOT NULL,
 board integer[] NOT NULL, started timestamptz NOT NULL, circle text NOT NULL, affiliations jsonb NOT NULL
);
CREATE TABLE games.schulte_bests (
 month_start date NOT NULL, circle text NOT NULL, player_id uuid NOT NULL REFERENCES games.players(id),
 affiliations jsonb NOT NULL, elapsed integer NOT NULL,
 PRIMARY KEY(month_start,circle,player_id)
);
ALTER TABLE games.schulte_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.schulte_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE games.schulte_bests ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.schulte_bests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON games.schulte_attempts,games.schulte_bests FROM PUBLIC,asalab_app;

CREATE FUNCTION games.schulte_round(p_scope text,p_token uuid,p_steps integer[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; attempt games.schulte_attempts; ms integer; best integer;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_token IS NULL THEN
   INSERT INTO games.schulte_attempts AS old VALUES(actor,gen_random_uuid(),
    ARRAY(SELECT i FROM generate_series(1,25) i ORDER BY random()),clock_timestamp(),p_scope,a->'affiliations')
   ON CONFLICT(player_id) DO UPDATE SET token=excluded.token,board=excluded.board,started=excluded.started,
    circle=excluded.circle,affiliations=excluded.affiliations
   RETURNING * INTO attempt;
   RETURN jsonb_build_object('token',attempt.token,'board',attempt.board);
 END IF;
 DELETE FROM games.schulte_attempts WHERE player_id=actor AND token=p_token AND circle=p_scope RETURNING * INTO attempt;
 IF NOT FOUND OR attempt.affiliations<>a->'affiliations' OR attempt.started<clock_timestamp()-interval '10 minutes'
 THEN RETURN '{"ranked":false}'; END IF;
 ms:=floor(extract(epoch FROM clock_timestamp()-attempt.started)*1000);
 IF ms<3000 OR cardinality(p_steps) IS DISTINCT FROM 25 OR EXISTS(
   SELECT 1 FROM generate_series(1,25) i WHERE attempt.board[p_steps[i]+1] IS DISTINCT FROM i
 ) THEN RETURN '{"ranked":false}'; END IF;
 INSERT INTO games.schulte_bests AS old VALUES(date_trunc('month',clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date,p_scope,actor,attempt.affiliations,ms)
 ON CONFLICT(month_start,circle,player_id) DO UPDATE SET
 elapsed=CASE WHEN old.affiliations=excluded.affiliations THEN least(old.elapsed,excluded.elapsed) ELSE excluded.elapsed END,
 affiliations=excluded.affiliations RETURNING elapsed INTO best;
 RETURN jsonb_build_object('ranked',true,'elapsed',ms,'best',best);
END $$;

CREATE FUNCTION games.champions(p_game text,p_scope text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; peer jsonb; candidate record; leaders jsonb:='[]';
 first_day date:=date_trunc('month',clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
 since_ms bigint:=extract(epoch FROM first_day::timestamp AT TIME ZONE 'Europe/Moscow')*1000;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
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
   SELECT player_id,affiliations,elapsed FROM games.schulte_bests
   WHERE p_game='schulte' AND month_start=first_day AND circle=p_scope
 ), scores AS (
   SELECT games.canonical(player_id) id, CASE WHEN p_game='schulte' THEN min(points) ELSE count(*) END score
   FROM results WHERE p_scope='platform' OR EXISTS (
     SELECT 1 FROM jsonb_array_elements(bindings) x CROSS JOIN jsonb_array_elements(a->'affiliations') y
     WHERE CASE WHEN p_scope='classroom' THEN x->>'classroomId'=y->>'classroomId' ELSE x->>'schoolId'=y->>'schoolId' END
   ) GROUP BY 1
 )
 SELECT s.id,s.score,p.alias FROM scores s JOIN games.players p ON p.id=s.id
 ORDER BY CASE WHEN p_game='schulte' THEN s.score ELSE -s.score END,s.id
 LOOP
   peer:=games.access(candidate.id);
   IF games.chess_scope_allowed(peer,p_scope) AND games.can_pair(a,peer,p_scope) THEN
     leaders:=leaders||jsonb_build_array(jsonb_build_object('alias',candidate.alias,'score',candidate.score,'me',candidate.id=actor));
     EXIT WHEN jsonb_array_length(leaders)=5;
   END IF;
 END LOOP;
 RETURN jsonb_build_object('leaders',leaders);
END $$;
REVOKE ALL ON FUNCTION games.schulte_round(text,uuid,integer[]),games.champions(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.schulte_round(text,uuid,integer[]),games.champions(text,text) TO asalab_app;

CREATE OR REPLACE FUNCTION games.chess_avatar(p_target uuid,p_scope text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; target record; image text; avatar text;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor); p_target:=games.canonical(p_target);
 IF NOT games.chess_scope_allowed(a,p_scope) THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 SELECT * INTO target FROM games.chess_presence p WHERE p.player_id IN(SELECT games.lineage(p_target)) AND p.seen_at>clock_timestamp()-interval '45 seconds' ORDER BY p.seen_at DESC LIMIT 1;
 -- A seated participant can reconnect long after leaving the 45-second lobby.
 IF NOT FOUND THEN
   SELECT p.* INTO target FROM games.chess_participants p
   JOIN games.chess_matches m ON m.id=p.match_id
   WHERE m.status='active' AND m.scope=p_scope AND p.player_id IN(SELECT games.lineage(p_target))
     AND EXISTS(SELECT 1 FROM games.chess_participants own WHERE own.match_id=m.id
                AND own.player_id IN(SELECT games.lineage(actor)))
     AND games.check_match_policy(m.id)
   LIMIT 1;
 END IF;
 IF NOT FOUND OR NOT games.source_active(target.source_kind,target.source_id,p_target,target.bindings,target.grant_marks)
 OR NOT games.chess_scope_allowed(games.access(p_target),p_scope) OR NOT games.can_pair(a,games.access(p_target),p_scope) THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 IF target.source_kind='account' THEN SELECT avatar_data_url INTO image FROM public.profiles WHERE account_id=target.source_id;
 ELSE SELECT avatar_key INTO avatar FROM public.classroom_student_seats WHERE id=target.source_id; END IF;
 RETURN jsonb_build_object('dataUrl',image,'avatarKey',avatar,'seed',target.source_id::text);
END $$;

CREATE OR REPLACE FUNCTION games.checkers_avatar(p_target uuid,p_scope text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; target record; image text; avatar text;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor); p_target:=games.canonical(p_target);
 IF NOT games.checkers_scope_allowed(a,p_scope) THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 SELECT * INTO target FROM games.checkers_presence p WHERE p.player_id IN(SELECT games.lineage(p_target)) AND p.seen_at>clock_timestamp()-interval '45 seconds' ORDER BY p.seen_at DESC LIMIT 1;
 -- A seated participant can reconnect long after leaving the 45-second lobby.
 IF NOT FOUND THEN
   SELECT p.* INTO target FROM games.checkers_participants p
   JOIN games.checkers_matches m ON m.id=p.match_id
   WHERE m.status='active' AND m.scope=p_scope AND p.player_id IN(SELECT games.lineage(p_target))
     AND EXISTS(SELECT 1 FROM games.checkers_participants own WHERE own.match_id=m.id
                AND own.player_id IN(SELECT games.lineage(actor)))
     AND games.checkers_check_match_policy(m.id)
   LIMIT 1;
 END IF;
 IF NOT FOUND OR NOT games.source_active(target.source_kind,target.source_id,p_target,target.bindings,target.grant_marks)
 OR NOT games.checkers_scope_allowed(games.access(p_target),p_scope) OR NOT games.can_pair(a,games.access(p_target),p_scope) THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 IF target.source_kind='account' THEN SELECT avatar_data_url INTO image FROM public.profiles WHERE account_id=target.source_id;
 ELSE SELECT avatar_key INTO avatar FROM public.classroom_student_seats WHERE id=target.source_id; END IF;
 RETURN jsonb_build_object('dataUrl',image,'avatarKey',avatar,'seed',target.source_id::text);
END $$;
