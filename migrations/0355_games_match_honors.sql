-- Keep cross-game IDs private. Match clients receive only two lists of sports.
CREATE FUNCTION games.rank_data(p_game text,p_scope text,p_size int,p_days integer,p_live boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; peer jsonb; candidate record; leaders jsonb:='[]';
 -- Only award names leave this function, never the map of internal player IDs.
 awards jsonb:='{}'; ladder text; podium_count int; sport text; decorated jsonb;
 selected text:=CASE WHEN p_game='schulte' THEN 'schulte-'||p_size ELSE p_game END;
 since_time timestamptz:=now()-make_interval(hours=>24*p_days);
 since_ms bigint:=floor(extract(epoch FROM since_time)*1000);
 own jsonb; rank_no integer:=0; base_game text:=split_part(p_game,'-',1); personal int; recent bigint; badges jsonb; own_wins bigint;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 IF p_days NOT IN(7,30) OR p_size NOT BETWEEN 3 AND 6 OR p_game NOT IN('chess','checkers','chess-bots','checkers-bots','schulte') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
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
 ), scores AS (
   SELECT category,games.canonical(player_id) id,
     CASE WHEN category LIKE 'schulte-%' THEN min(points) ELSE sum(coalesce(points,0)) END score,
     count(*) total,count(*) FILTER(WHERE points>0) wins
   FROM results WHERE p_scope='platform' OR EXISTS (
     SELECT 1 FROM jsonb_array_elements(bindings) x CROSS JOIN jsonb_array_elements(a->'affiliations') y
     WHERE CASE WHEN p_scope='classroom' THEN x->>'classroomId'=y->>'classroomId' ELSE x->>'schoolId'=y->>'schoolId' END
   ) GROUP BY 1,2
 )
 SELECT s.*,bool_or(s.id=actor AND s.score>0) OVER(PARTITION BY category) has_own,
   max(s.total) FILTER(WHERE s.id=actor) OVER(PARTITION BY category) own_total FROM scores s
 ORDER BY (category=selected),category,CASE WHEN category LIKE 'schulte-%' THEN s.score ELSE -s.score END,
   CASE WHEN category NOT LIKE 'schulte-%' THEN -s.wins END,s.id
 LOOP
   IF ladder IS DISTINCT FROM candidate.category THEN
     ladder:=candidate.category; podium_count:=0; sport:=split_part(ladder,'-',1);
     IF ladder=selected AND candidate.own_total IS NOT NULL THEN
       own:=own||jsonb_build_object('games',candidate.own_total);
     END IF;
   END IF;
   IF candidate.score=0 OR (ladder<>selected AND podium_count>=3) THEN CONTINUE; END IF;
   peer:=games.access(candidate.id);
   IF games.chess_scope_allowed(peer,p_scope) AND games.can_pair(a,peer,p_scope) THEN
     IF podium_count<3 THEN
       podium_count:=podium_count+1;
       decorated:=coalesce(awards->(candidate.id::text),'[]'::jsonb);
       IF NOT (decorated ? sport) THEN
         awards:=jsonb_set(awards,ARRAY[candidate.id::text],decorated||jsonb_build_array(sport));
       END IF;
     END IF;
     IF ladder<>selected THEN CONTINUE; END IF;
     rank_no:=rank_no+1;
     IF candidate.id=actor THEN
       own:=own||jsonb_build_object('rank',rank_no,'score',candidate.score,'games',candidate.total,'wins',candidate.wins);
     END IF;
     IF rank_no<=5 THEN
       leaders:=leaders||jsonb_build_array((CASE WHEN candidate.id=actor THEN own ELSE games.profile_face(candidate.id,base_game) END)||
          jsonb_build_object('honors',coalesce(awards->(candidate.id::text),'[]'::jsonb),'score',candidate.score,'me',candidate.id=actor,'wins',candidate.wins,'games',candidate.total,'rank',rank_no));
     END IF;
     EXIT WHEN rank_no>=5 AND (NOT candidate.has_own OR own ? 'rank');
   END IF;
 END LOOP;
 IF p_live THEN RETURN awards; END IF;
 own:=own||jsonb_build_object('honors',coalesce(awards->(actor::text),'[]'::jsonb));
 RETURN jsonb_build_object('self',own,'leaders',leaders,'personal',personal,'recent',recent,'badges',badges,'wins',own_wins);
END $$;

REVOKE ALL ON FUNCTION games.rank_data(text,text,int,int,boolean) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION games.champions(p_game text,p_scope text,p_size int,p_days integer) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT games.rank_data(p_game,p_scope,p_size,p_days,false)
$$;

CREATE FUNCTION games.match_honors(p_game text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); w uuid; b uuid; circle text; awards jsonb; a jsonb; peer jsonb;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 IF p_game='chess' THEN
   SELECT games.canonical(x.player_id),games.canonical(y.player_id),m.scope INTO w,b,circle
   FROM games.chess_matches m
   JOIN games.chess_participants x ON x.match_id=m.id AND x.color='white'
   JOIN games.chess_participants y ON y.match_id=m.id AND y.color='black'
   WHERE m.id=p_id AND m.status='active';
 ELSIF p_game='checkers' THEN
   SELECT games.canonical(x.player_id),games.canonical(y.player_id),m.scope INTO w,b,circle
   FROM games.checkers_matches m
   JOIN games.checkers_participants x ON x.match_id=m.id AND x.color='white'
   JOIN games.checkers_participants y ON y.match_id=m.id AND y.color='black'
   WHERE m.id=p_id AND m.status='active';
 END IF;
 IF w IS NULL OR b IS NULL OR w=b OR actor NOT IN(w,b) THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 a:=games.access(actor);
 peer:=games.access(CASE WHEN actor=w THEN b ELSE w END);
 IF games.chess_scope_allowed(a,circle) IS NOT TRUE OR games.chess_scope_allowed(peer,circle) IS NOT TRUE
    OR games.can_pair(a,peer,circle) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 awards:=games.rank_data(p_game,circle,5,30,true);
 IF awards ? 'error' THEN RETURN awards; END IF;
 RETURN jsonb_build_object('white',coalesce(awards->(w::text),'[]'::jsonb),'black',coalesce(awards->(b::text),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION games.match_honors(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.match_honors(text,uuid) TO asalab_app;
