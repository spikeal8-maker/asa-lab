-- Keep personal profile names private. A chosen game nickname takes precedence.
ALTER TABLE games.schulte_times DROP CONSTRAINT schulte_times_size_check,
 ADD CONSTRAINT schulte_times_size_check CHECK (size BETWEEN 3 AND 8);

CREATE OR REPLACE FUNCTION games.profile_face(p_id uuid,p_game text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE seat uuid; face text; source uuid; nick text; own_name text;
BEGIN
 SELECT s.id,s.avatar_key INTO seat,face FROM public.classroom_student_seats s
 WHERE s.id IN(SELECT games.pupil_seats(p_id))
 ORDER BY (s.id::text=current_setting('app.games_source_id',true)) DESC,s.id LIMIT 1;
 IF seat IS NULL THEN
   SELECT src.source_id,pr.avatar_data_url,CASE WHEN p_id=games.actor_id() THEN coalesce(nullif(btrim(pr.display_name),''),nullif(btrim(pr.username),'')) END INTO source,face,own_name FROM games.player_sources src
   LEFT JOIN public.profiles pr ON pr.account_id=src.source_id
   WHERE src.player_id IN(SELECT games.lineage(p_id)) AND src.source_kind='account' ORDER BY src.source_id LIMIT 1;
 END IF;
 nick:=games.game_name(p_id,p_game,NULL);
 RETURN jsonb_build_object('alias',coalesce(nick,own_name,(SELECT alias FROM games.players WHERE id=p_id)),
    'custom',nick IS NOT NULL,'avatarOnly',seat IS NOT NULL AND nick IS NULL,'seed',coalesce(seat,source,p_id),'face',face);
END $$;

-- Keep distinct challenges across tabs and reconnects. A receipt and its score
-- commit together. The original board uniquely determines the valid steps.
ALTER TABLE games.schulte_attempts DROP CONSTRAINT schulte_attempts_pkey,
 ADD PRIMARY KEY(player_id,token), ADD COLUMN receipt jsonb, ADD COLUMN local_ms int;
CREATE INDEX schulte_attempt_age ON games.schulte_attempts(player_id,started);
ALTER TABLE games.schulte_times ADD COLUMN local_ms int;

CREATE FUNCTION games.schulte_round(p_scope text,p_token uuid,p_steps integer[],p_size int,p_local_ms int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; attempt games.schulte_attempts; ms integer; best integer; result jsonb;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_size IS NULL OR p_size NOT BETWEEN 3 AND 8 THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 IF p_token IS NULL THEN
   DELETE FROM games.schulte_attempts WHERE player_id=actor AND started<now()-interval '336 hours';
   INSERT INTO games.schulte_attempts(player_id,token,board,started,circle,affiliations)
   VALUES(actor,gen_random_uuid(),ARRAY(SELECT i FROM generate_series(1,p_size*p_size) i ORDER BY random()),
     clock_timestamp(),p_scope,a->'affiliations') RETURNING * INTO attempt;
   RETURN jsonb_build_object('token',attempt.token,'board',attempt.board);
 END IF;
 SELECT * INTO attempt FROM games.schulte_attempts
   WHERE player_id=actor AND token=p_token AND circle=p_scope FOR UPDATE;
 IF NOT FOUND OR attempt.affiliations IS DISTINCT FROM a->'affiliations' OR attempt.started<clock_timestamp()-interval '336 hours'
 THEN RETURN '{"ranked":false}'; END IF;
 IF cardinality(attempt.board)<>p_size*p_size OR cardinality(p_steps) IS DISTINCT FROM p_size*p_size OR EXISTS(
   SELECT 1 FROM generate_series(1,p_size*p_size) i WHERE attempt.board[p_steps[i]+1] IS DISTINCT FROM i
 ) THEN
   DELETE FROM games.schulte_attempts WHERE player_id=actor AND token=p_token AND receipt IS NULL;
   RETURN '{"ranked":false}';
 END IF;
 IF attempt.receipt IS NOT NULL THEN
   IF attempt.local_ms IS DISTINCT FROM p_local_ms THEN RETURN '{"ranked":false}'; END IF;
   RETURN attempt.receipt;
 END IF;
 -- Preserve the device time separately. An untrusted clock cannot lower the public score.
 ms:=floor(extract(epoch FROM clock_timestamp()-attempt.started)*1000);
 IF ms<60*p_size*p_size OR coalesce(p_local_ms,ms) NOT BETWEEN 60*p_size*p_size AND 600000
   OR p_local_ms>ms+1000 THEN
   DELETE FROM games.schulte_attempts WHERE player_id=actor AND token=p_token;
   RETURN '{"ranked":false}';
 END IF;
 DELETE FROM games.schulte_times WHERE player_id=actor AND played_at<now()-interval '720 hours';
 INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations,local_ms,played_at)
 VALUES(actor,p_size,ms,p_scope,attempt.affiliations,p_local_ms,least(clock_timestamp(),attempt.started+coalesce(p_local_ms,ms)*interval '1 millisecond'));
 INSERT INTO games.schulte_records AS old VALUES(actor,p_size,ms) ON CONFLICT(player_id,size)
 DO UPDATE SET elapsed=least(old.elapsed,excluded.elapsed) RETURNING elapsed INTO best;
 result:=jsonb_build_object('ranked',true,'elapsed',ms,'best',best);
 UPDATE games.schulte_attempts SET receipt=result,local_ms=p_local_ms WHERE player_id=actor AND token=p_token;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION games.schulte_round(text,uuid,int[],int,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.schulte_round(text,uuid,int[],int,int) TO asalab_app;

CREATE OR REPLACE FUNCTION games.schulte_round(p_scope text,p_token uuid,p_steps integer[],p_size int) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT games.schulte_round(p_scope,p_token,p_steps,p_size,NULL)
$$;

CREATE OR REPLACE FUNCTION games.rank_data(p_game text,p_scope text,p_size int,p_days integer,p_live boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; peer jsonb; candidate record; leaders jsonb:='[]';
 -- Only award names leave this function, never the map of internal player IDs.
 awards jsonb:='{}'; ladder text; place_no int; sport text; decorated jsonb;
 -- Reuse the eligibility decision across ladders within this single request.
 eligibility jsonb:='{}'; allowed boolean;
 selected text:=CASE WHEN p_game='schulte' THEN 'schulte-'||p_size ELSE p_game END;
 since_time timestamptz:=now()-make_interval(hours=>24*p_days);
 since_ms bigint:=floor(extract(epoch FROM since_time)*1000);
 own jsonb; rank_no integer:=0; base_game text:=split_part(p_game,'-',1); personal int; recent bigint; badges jsonb; own_wins bigint;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 IF p_days NOT IN(7,30) OR p_size NOT BETWEEN 3 AND 8 OR p_game NOT IN('chess','checkers','chess-bots','checkers-bots','schulte') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_live THEN
   selected:='live';
 ELSE
 own:=games.profile_face(actor,base_game)||jsonb_build_object('editable',games.can_name(actor),'me',true,'wins',0,'games',0);
 IF p_game='schulte' THEN
   SELECT min(elapsed) INTO personal FROM games.schulte_records WHERE player_id IN(SELECT games.lineage(actor)) AND size=p_size;
   SELECT min(elapsed) INTO recent FROM games.schulte_times WHERE player_id IN(SELECT games.lineage(actor))
    AND size=p_size AND circle=p_scope AND played_at>=since_time;
 ELSIF p_game IN ('chess-bots','checkers-bots') THEN
   SELECT sum(points),count(*),jsonb_agg(DISTINCT opponent) INTO recent,own_wins,badges
    FROM games.bot_wins WHERE game=split_part(p_game,'-',1) AND player_id IN(SELECT games.lineage(actor))
    AND played_at>=since_time AND p_scope=ANY(circles) AND (p_scope='platform' OR affiliations=a->'affiliations');
 END IF;
 END IF;
 FOR candidate IN
 -- Process other ladders first. One pass over each source for the same scope and time window.
 WITH results AS (
   SELECT 'chess' category,p.player_id, m.scope_bindings bindings,
     (m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END) ::int points
   FROM games.chess_matches m JOIN games.chess_participants p ON p.match_id=m.id
   WHERE m.status='finished' AND m.scope=p_scope AND m.updated_at>=since_ms
   UNION ALL
   SELECT 'checkers',p.player_id,m.scope_bindings,
     (m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END)::int
   FROM games.checkers_matches m JOIN games.checkers_participants p ON p.match_id=m.id
   WHERE m.status='finished' AND m.scope=p_scope AND m.updated_at>=since_ms
   UNION ALL
   SELECT 'schulte-'||size,player_id,affiliations,elapsed FROM games.schulte_times
   WHERE played_at>=since_time AND circle=p_scope
   UNION ALL
   SELECT game||'-bots',player_id,affiliations,points FROM games.bot_wins
   WHERE played_at>=since_time AND p_scope=ANY(circles)
 ), by_player AS (
   -- Filter each result before grouping. Membership can change between matches.
   SELECT category,player_id,
     CASE WHEN category LIKE 'schulte-%' THEN min(points) ELSE sum(coalesce(points,0)) END score,
     count(*) total,count(*) FILTER(WHERE points>0) wins
   FROM results WHERE p_scope='platform' OR EXISTS (
     SELECT 1 FROM jsonb_array_elements(bindings) x CROSS JOIN jsonb_array_elements(a->'affiliations') y
     WHERE CASE WHEN p_scope='classroom' THEN x->>'classroomId'=y->>'classroomId' ELSE x->>'schoolId'=y->>'schoolId' END
   ) GROUP BY 1,2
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
