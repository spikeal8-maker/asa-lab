-- A chain keeps only the current challenge and one exact recovery receipt.
-- Its actor, circle and admission snapshot are fixed until it ends.
CREATE TABLE games.memory_rounds (
  player_id uuid NOT NULL REFERENCES games.players(id),
  circle text NOT NULL CHECK (circle IN ('classroom','school','platform')),
  affiliations jsonb NOT NULL, marks jsonb NOT NULL,
  token uuid NOT NULL, digits text NOT NULL CHECK (digits ~ '^[1-9][0-9]{2,17}$'),
  touched timestamptz NOT NULL DEFAULT clock_timestamp(),
  previous_token uuid, previous_answer text, receipt jsonb,
  PRIMARY KEY(player_id,token)
);
-- For each achieved length, only its latest occurrence can affect a rolling
-- maximum. Keep distinct memberships because each result has its own audience.
CREATE TABLE games.memory_scores (
  player_id uuid NOT NULL REFERENCES games.players(id),
  circle text NOT NULL CHECK (circle IN ('classroom','school','platform')),
  affiliations jsonb NOT NULL, points int NOT NULL CHECK (points BETWEEN 3 AND 18),
  played_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX memory_delta ON games.memory_scores(circle,played_at);
CREATE INDEX memory_personal ON games.memory_scores(player_id,played_at);
CREATE TABLE games.memory_records (
  player_id uuid PRIMARY KEY REFERENCES games.players(id),
  points int NOT NULL CHECK (points BETWEEN 3 AND 18)
);
ALTER TABLE games.memory_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.memory_rounds FORCE ROW LEVEL SECURITY;
ALTER TABLE games.memory_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.memory_scores FORCE ROW LEVEL SECURITY;
ALTER TABLE games.memory_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.memory_records FORCE ROW LEVEL SECURITY;
REVOKE ALL ON games.memory_rounds,games.memory_scores,games.memory_records FROM PUBLIC,asalab_app;

CREATE FUNCTION games.memory_round(p_scope text,p_token uuid,p_answer text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  actor uuid:=games.actor_id(); a jsonb; memberships jsonb; chain games.memory_rounds%ROWTYPE;
  n int:=3; scored int; best int; ticket uuid; challenge text; result jsonb;
BEGIN
  IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
  a:=games.access(actor);
  IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
  IF (p_token IS NULL)<>(p_answer IS NULL) OR p_answer !~ '^[0-9]{1,18}$' THEN
    RETURN '{"error":"INVALID_COMMAND"}';
  END IF;
  -- Teacher affiliations may be returned in arbitrary order.
  SELECT coalesce(jsonb_agg(DISTINCT value ORDER BY value),'[]') INTO memberships
    FROM jsonb_array_elements(a->'affiliations');
  -- Serialize starts, retries and writes only for this player. Memberships
  -- can be too large for a B-tree key, so compare them after the indexed seek.
  PERFORM pg_advisory_xact_lock(hashtextextended('games:memory:'||actor,0));
  IF p_token IS NOT NULL THEN
    SELECT * INTO chain FROM games.memory_rounds
      WHERE player_id=actor AND circle=p_scope AND (token=p_token OR previous_token=p_token)
        AND touched>=clock_timestamp()-interval '30 minutes' FOR UPDATE;
    IF NOT FOUND OR chain.affiliations IS DISTINCT FROM memberships OR chain.marks IS DISTINCT FROM a->'marks' THEN
      RETURN '{"error":"INVALID_COMMAND"}';
    END IF;
    IF chain.previous_token=p_token THEN
      IF chain.previous_answer IS DISTINCT FROM p_answer THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
      RETURN chain.receipt;
    END IF;
    scored:=CASE WHEN chain.digits=p_answer THEN length(chain.digits) ELSE 0 END;
    IF scored>0 THEN
      DELETE FROM games.memory_scores WHERE player_id=actor AND played_at<now()-interval '720 hours';
      UPDATE games.memory_scores SET played_at=clock_timestamp()
        WHERE player_id=actor AND circle=p_scope AND points=scored AND affiliations=memberships;
      IF NOT FOUND THEN
        INSERT INTO games.memory_scores(player_id,circle,affiliations,points)
          VALUES(actor,p_scope,memberships,scored);
      END IF;
      INSERT INTO games.memory_records AS old VALUES(actor,scored) ON CONFLICT(player_id)
        DO UPDATE SET points=excluded.points WHERE old.points<excluded.points;
    END IF;
    SELECT coalesce(max(points),0) INTO best FROM games.memory_records WHERE player_id IN(SELECT games.lineage(actor));
    result:=jsonb_build_object('correct',scored>0,'score',scored,'best',best);
    n:=scored+1;
  END IF;
  IF n BETWEEN 3 AND 18 THEN
    ticket:=gen_random_uuid();
    SELECT string_agg((CASE WHEN i=1 THEN 1+floor(random()*9) ELSE floor(random()*10) END)::int::text,'' ORDER BY i)
      INTO challenge FROM generate_series(1,n) i;
  END IF;
  IF p_token IS NULL THEN
    -- Limit abandoned chains without losing another tab's pending answer.
    DELETE FROM games.memory_rounds WHERE player_id=actor AND (touched<clock_timestamp()-interval '30 minutes'
      OR token IN(SELECT token FROM games.memory_rounds WHERE player_id=actor ORDER BY touched DESC,token OFFSET 7));
    INSERT INTO games.memory_rounds(player_id,circle,affiliations,marks,token,digits)
      VALUES(actor,p_scope,memberships,a->'marks',ticket,challenge);
    RETURN jsonb_build_object('token',ticket,'number',challenge);
  END IF;
  IF ticket IS NOT NULL THEN
    result:=result||jsonb_build_object('next',jsonb_build_object('token',ticket,'number',challenge));
  END IF;
  -- A terminal token matches only the receipt branch above, even on a miss.
  UPDATE games.memory_rounds SET previous_token=p_token,previous_answer=p_answer,receipt=result,
    token=coalesce(ticket,p_token),digits=coalesce(challenge,digits),touched=clock_timestamp()
    WHERE player_id=actor AND token=p_token;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION games.memory_round(text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.memory_round(text,uuid,text) TO asalab_app;

ALTER TABLE games.nicknames DROP CONSTRAINT nicknames_game_check,
 ADD CONSTRAINT nicknames_game_check CHECK (game IN ('chess','checkers','schulte','memory'));
CREATE OR REPLACE FUNCTION games.rename_player(p_game text,p_nick text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 IF (a->>'allowed')::boolean IS NOT TRUE OR NOT games.can_name(actor) THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_game NOT IN ('chess','checkers','schulte','memory') OR (p_nick<>'' AND p_nick!~'^[a-zA-Zа-яА-ЯёЁ0-9_-]{2,20}$') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 IF p_nick='' THEN DELETE FROM games.nicknames WHERE game=p_game AND player_id=actor;
 ELSE INSERT INTO games.nicknames VALUES(actor,p_game,p_nick) ON CONFLICT(player_id,game) DO UPDATE SET nickname=excluded.nickname;
 END IF;
 RETURN '{"saved":true}';
END $$;

-- Preserve the existing ranking windows and live admission checks from 0380.
CREATE OR REPLACE FUNCTION games.ranking_window(p_scope text,a jsonb,since_time timestamptz,until_time timestamptz,window_start timestamptz,receipt_end timestamptz)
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
   SELECT 'memory',player_id,affiliations,points FROM games.memory_scores
   WHERE played_at>=since_time AND (until_time IS NULL OR played_at<until_time) AND circle=p_scope
   UNION ALL
   SELECT game||'-bots',player_id,affiliations,points FROM games.bot_wins
   WHERE played_at>=since_time AND (until_time IS NULL OR played_at<until_time) AND p_scope=ANY(circles)
 )
   -- Filter each result before grouping. Membership can change between matches.
   SELECT category,player_id,
     CASE WHEN category LIKE 'schulte-%' THEN min(points) WHEN category='memory' THEN max(points) ELSE sum(coalesce(points,0)) END score,
     count(*) total,count(*) FILTER(WHERE points>0) wins
   FROM results WHERE p_scope='platform' OR EXISTS (
     SELECT 1 FROM jsonb_array_elements(bindings) x CROSS JOIN jsonb_array_elements(a->'affiliations') y
     WHERE CASE WHEN p_scope='classroom' THEN x->>'classroomId'=y->>'classroomId' ELSE x->>'schoolId'=y->>'schoolId' END
   ) GROUP BY 1,2
$$;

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
 IF p_days NOT IN(7,30) OR p_size NOT BETWEEN 3 AND 8 OR p_game NOT IN('chess','checkers','chess-bots','checkers-bots','schulte','memory') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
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
 ELSIF p_game='memory' THEN
   SELECT max(points) INTO personal FROM games.memory_records WHERE player_id IN(SELECT games.lineage(actor));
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
     CASE WHEN b.category LIKE 'schulte-%' THEN min(b.score) WHEN b.category='memory' THEN max(b.score) ELSE sum(b.score)::bigint END score,
     -- Memory keeps a maximum only. Cached and live rows may cover the same length.
     CASE WHEN b.category='memory' THEN 0 ELSE sum(b.total)::bigint END total,
     CASE WHEN b.category='memory' THEN 0 ELSE sum(b.wins)::bigint END wins
   FROM by_player b JOIN games.players p ON p.id=b.player_id GROUP BY 1,2
 )
 SELECT s.*,bool_or(s.id=actor AND s.score>0) OVER(PARTITION BY category) has_own,
   max(s.total) FILTER(WHERE s.id=actor) OVER(PARTITION BY category) own_total FROM scores s
 ORDER BY (category=selected),category,CASE WHEN category LIKE 'schulte-%' THEN s.score ELSE -s.score END,
   CASE WHEN category NOT LIKE 'schulte-%' AND category<>'memory' THEN -s.wins END,s.id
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
       -- Reuse the exact window, class filter and canonical IDs of the chosen ladder.
       IF p_game='memory' THEN recent:=candidate.score; END IF;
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
   AND NOT EXISTS(SELECT 1 FROM games.memory_scores WHERE player_id IN(SELECT games.lineage(viewer)) AND played_at>prior AND circle=p_scope)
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

CREATE OR REPLACE FUNCTION games.avatar_honors(p_class uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; room jsonb:='{}'; global_awards jsonb:='{}';
 seats jsonb:='{}'; teachers jsonb:='{}'; own jsonb; tenant uuid; source uuid:=current_setting('app.games_source_id',true)::uuid;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 -- Header opens for every portal user. Non-players have no leaderboard to compute.
 IF p_class IS NULL AND NOT EXISTS (
   SELECT 1 FROM games.lineage(actor) AS owned(owner_id) WHERE
     EXISTS (SELECT 1 FROM games.bot_wins WHERE player_id=owned.owner_id AND played_at>=now()-interval '720 hours')
     OR EXISTS (SELECT 1 FROM games.memory_scores WHERE player_id=owned.owner_id AND played_at>=now()-interval '720 hours')
     OR EXISTS (SELECT 1 FROM games.schulte_times WHERE player_id=owned.owner_id AND played_at>=now()-interval '720 hours')
     OR EXISTS (SELECT 1 FROM games.chess_participants WHERE player_id=owned.owner_id)
     OR EXISTS (SELECT 1 FROM games.checkers_participants WHERE player_id=owned.owner_id)
 ) THEN RETURN '{"self":[],"seats":{},"teachers":{}}'; END IF;
 a:=games.access(actor);
 IF p_class IS NOT NULL THEN
   SELECT c.tenant_id INTO tenant FROM public.classrooms c WHERE c.id=p_class AND c.status='active';
   IF tenant IS NULL OR current_setting('app.games_source_kind',true)<>'account'
     OR NOT EXISTS(SELECT 1 FROM public.principals p WHERE p.account_id=source AND p.kind='account'
       AND public.classroom_games_teacher(p.id,tenant,p_class)) THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 END IF;
 IF games.chess_scope_allowed(a,'platform') THEN
   global_awards:=games.cached_awards('platform',a);
 ELSIF p_class IS NULL AND games.chess_scope_allowed(a,'school') THEN
   room:=games.cached_awards('school',a);
 ELSIF p_class IS NULL AND games.chess_scope_allowed(a,'classroom') THEN
   room:=games.cached_awards('classroom',a);
 END IF;
 IF p_class IS NOT NULL AND games.chess_scope_allowed(a,'classroom') THEN
   room:=games.rank_for_circle('chess','classroom',5,30,true,p_class);
   IF room ? 'error' THEN RETURN room; END IF;
   -- Project onto the authorized roster. Never return the internal player map.
   WITH members AS MATERIALIZED (
     SELECT s.id, games.canonical(src.player_id) player FROM public.classroom_student_seats s
     JOIN games.player_sources src ON src.source_kind='student_seat' AND src.source_id=s.id
     WHERE s.classroom_id=p_class AND s.tenant_id=tenant AND s.status='active'
   ), decorated AS MATERIALIZED (
     SELECT id,player,games.access(player) peer FROM members
      WHERE room ? player::text OR global_awards ? player::text
   )
   SELECT coalesce(jsonb_object_agg(id,
     CASE WHEN games.chess_scope_allowed(peer,'platform') THEN coalesce(global_awards->player::text,'[]') ELSE '[]'::jsonb END
       ||coalesce(room->player::text,'[]')),'{}')
   INTO seats FROM decorated WHERE games.can_pair(a,peer,'classroom')
     AND (room ? player::text OR games.chess_scope_allowed(peer,'platform'));
   -- Start from at most ten decorated players per ladder, not the account directory.
   WITH winners AS (
     SELECT key::uuid player FROM jsonb_object_keys(global_awards||room) AS k(key)
   )
   SELECT coalesce(jsonb_object_agg(src.source_id,
      coalesce(global_awards->player::text,'[]')||coalesce(room->player::text,'[]')),'{}')
   INTO teachers FROM winners JOIN games.player_sources src ON src.player_id=player AND src.source_kind='account'
   JOIN public.principals p ON p.kind='account' AND p.account_id=src.source_id
   WHERE public.classroom_games_teacher(p.id,tenant,p_class);
 END IF;
 own:=coalesce(global_awards->actor::text,'[]')||coalesce(room->actor::text,'[]');
 RETURN jsonb_build_object('self',own,'seats',seats,'teachers',teachers);
END $$;
