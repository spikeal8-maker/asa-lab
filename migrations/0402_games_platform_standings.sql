-- One platform ladder for simultaneous viewers. No persistent cache of rights,
-- standings or cards. Class and school pairing remains in rank_for_circle.
-- Platform does not need the per-seat audit revision, affiliation list or
-- teacher roster used by matches. For exactly one pupil seat, project only
-- the live boolean checks of 0395. Let the original predicate handle every
-- ambiguous, linked multi-seat or non-pupil case. Never trust a client seat.
CREATE FUNCTION games.standings_allowed(p_game text,p_player uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE seats uuid[]; seat uuid; classroom uuid; access_row jsonb;
BEGIN
 p_player:=games.canonical(p_player);
 IF p_player IS NULL OR p_game IS NULL OR p_game NOT IN ('chess','checkers','schulte','memory') THEN RETURN false; END IF;
 -- An authenticated seat identifies the lock target, never the permission.
 -- Verify the entire current set after taking the lock in either path.
 IF current_setting('app.games_source_kind',true)='student_seat' AND games.actor_id()=p_player THEN
   seats:=ARRAY[NULLIF(current_setting('app.games_source_id',true),'')::uuid];
 ELSE
   seats:=ARRAY(SELECT games.pupil_seats(p_player));
   IF cardinality(seats)<>1 THEN
     RETURN games.chess_scope_allowed(games.access_for(p_game,p_player),'platform');
   END IF;
 END IF;
 seat:=seats[1];
 SELECT c.id INTO classroom FROM public.classrooms c JOIN public.classroom_student_seats s
   ON s.classroom_id=c.id AND s.tenant_id=c.tenant_id
   WHERE s.id=seat AND c.status='active' FOR SHARE OF c;
 IF NOT FOUND THEN RETURN false; END IF;
 IF ARRAY(SELECT games.pupil_seats(p_player)) IS DISTINCT FROM seats THEN
   RETURN games.chess_scope_allowed(games.access_for(p_game,p_player),'platform');
 END IF;
 -- Re-read eligibility after the class lock, including any policy change
 -- that committed during the wait. An inactive linked seat is a denial.
 IF NOT EXISTS (
   SELECT 1 FROM public.classrooms c
   JOIN public.classroom_student_seats s ON s.classroom_id=c.id AND s.tenant_id=c.tenant_id
   JOIN games.classroom_network_policies n ON n.classroom_id=c.id AND n.enabled AND n.scope='platform'
   JOIN public.learner_identity_links sl ON sl.seat_id=s.id AND sl.tenant_id=s.tenant_id AND sl.school_id=c.school_id
   JOIN public.learner_identities l ON l.id=sl.learner_identity_id AND l.tenant_id=s.tenant_id AND l.school_id=c.school_id
   WHERE c.id=classroom AND c.status='active' AND s.id=seat AND s.status='active'
     AND sl.link_kind='student_seat' AND sl.status='active' AND sl.disabled_at IS NULL AND l.state='active'
 ) THEN RETURN false; END IF;
 access_row:=public.classroom_game_snapshot(classroom,seat,p_game);
 RETURN coalesce(access_row->>'state'='active' AND (access_row->>'override'='allow'
   OR (access_row->>'override'='inherit' AND (access_row->>'mode'='allow'
     OR (access_row->>'mode'='rating_threshold' AND (access_row->>'rating')::numeric>=(access_row->>'threshold')::numeric)))),false);
END $$;
REVOKE ALL ON FUNCTION games.standings_allowed(text,uuid) FROM PUBLIC,asalab_app;

-- Resolve the pupil's seats just once for profile, nickname and editability
-- (0353, 0358). Accounts and multi-seat aliases retain their original selection.
CREATE FUNCTION games.standings_card(p_player uuid,p_game text,p_own boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE seats uuid[]:=ARRAY(SELECT games.pupil_seats(p_player)); card jsonb;
BEGIN
 IF cardinality(seats)=1 THEN
   SELECT jsonb_build_object('alias',coalesce(n.nickname,p.alias),'custom',n.nickname IS NOT NULL,
     'avatarOnly',n.nickname IS NULL,'seed',seat.id,'face',seat.avatar_key)
     || CASE WHEN p_own THEN jsonb_build_object('editable',perm.enabled IS TRUE) ELSE '{}'::jsonb END
   INTO card FROM public.classroom_student_seats seat
   JOIN games.players p ON p.id=p_player
   LEFT JOIN games.nick_permissions perm ON perm.classroom_id=seat.classroom_id
   LEFT JOIN games.nicknames n ON n.player_id=p.id AND n.game=p_game AND perm.enabled IS TRUE
   WHERE seat.id=seats[1];
   IF card IS NOT NULL THEN RETURN card; END IF;
 END IF;
 RETURN games.profile_face(p_player,p_game)||
   CASE WHEN p_own THEN jsonb_build_object('editable',games.can_name(p_player)) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION games.standings_card(uuid,text,boolean) FROM PUBLIC,asalab_app;

CREATE FUNCTION games.platform_honors(p_awards jsonb,p_visible text[]) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(badge ORDER BY i),'[]'::jsonb)
 FROM jsonb_array_elements_text(p_awards) WITH ORDINALITY AS b(badge,i)
 WHERE split_part(badge,'-',1)=ANY(p_visible)
$$;
REVOKE ALL ON FUNCTION games.platform_honors(jsonb,text[]) FROM PUBLIC,asalab_app;

CREATE FUNCTION games.platform_standings(p_game text,p_size int,p_days int,p_kind text,p_hashes text[],p_expected uuid[])
RETURNS TABLE(pos integer,data jsonb,public_cards jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 n int:=cardinality(p_hashes); i int; j int; auth jsonb; actor uuid;
 actors uuid[]; sources text[]; denied jsonb[]; visible text[]; sports text[]:='{}';
 selected text:=CASE WHEN p_game='schulte' THEN 'schulte-'||p_size ELSE p_game END;
 base_game text:=split_part(p_game,'-',1); since_time timestamptz;
 candidate record; ladder text; sport text; place_no int; remaining int;
 eligibility jsonb:='{}'; allowed boolean; awards jsonb:='{}'; decorated jsonb;
 places jsonb:='{}'; top_ids uuid[]:='{}'; faces jsonb[]; peer_id uuid;
 public_leaders jsonb:='[]'; leaders jsonb; own jsonb; personal int; recent bigint; badges jsonb; own_wins bigint;
BEGIN
 IF n IS NULL OR n NOT BETWEEN 1 AND 64 OR array_ndims(p_hashes)<>1
    OR array_lower(p_hashes,1)<>1 OR array_dims(p_hashes) IS DISTINCT FROM array_dims(p_expected)
 THEN RAISE EXCEPTION 'Invalid platform group'; END IF;
 FOR i IN 1..n LOOP
   -- Neither the previous viewer nor the budget check is an authorization.
   auth:=games.authenticate(p_kind,p_hashes[i]);
   actor:=(auth->>'playerId')::uuid;
   IF actor IS NULL OR actor IS DISTINCT FROM p_expected[i] THEN
     denied[i]:='{"error":"UNAUTHORIZED"}';
   ELSIF p_days IS NULL OR p_days NOT IN(7,30) OR p_size IS NULL OR p_size NOT BETWEEN 3 AND 8
     OR p_game IS NULL OR p_game NOT IN('chess','checkers','chess-bots','checkers-bots','schulte','memory') THEN
     denied[i]:='{"error":"INVALID_COMMAND"}';
   ELSE
     IF games.standings_allowed(base_game,actor) IS NOT TRUE THEN
       denied[i]:='{"error":"POLICY_DENIED"}';
     ELSE
       actors[i]:=actor;
       sources[i]:=auth->>'sourceId';
       eligibility:=eligibility||jsonb_build_object(base_game||actor::text,true);
     END IF;
   END IF;
 END LOOP;

 -- The public side of a card must never inherit a private account name or
 -- a preferred seat from the last authentication in the group.
 PERFORM set_config('app.game_player_id','',true),set_config('app.games_source_kind','',true),
         set_config('app.games_source_id','',true);
 IF actors IS NOT NULL THEN
   since_time:=now()-make_interval(hours=>24*p_days);
   FOR candidate IN
     -- Match rank_for_circle's live tail, merged IDs, mode-specific totals
     -- and tie order. Platform totals do not use viewer affiliations.
     WITH scores AS (
       SELECT b.category, CASE WHEN p.canonical_id IS NULL THEN p.id ELSE games.canonical(p.id) END id,
         CASE WHEN b.category LIKE 'schulte-%' THEN min(b.score) WHEN b.category='memory' THEN max(b.score) ELSE sum(b.score)::bigint END score,
         CASE WHEN b.category='memory' THEN 0 ELSE sum(b.total)::bigint END total,
         CASE WHEN b.category='memory' THEN 0 ELSE sum(b.wins)::bigint END wins
       FROM games.ranking_totals('platform',p_days,'{}') b JOIN games.players p ON p.id=b.player_id GROUP BY 1,2
     )
     SELECT s.*,count(*) FILTER(WHERE s.id=ANY(actors) AND s.score>0) OVER(PARTITION BY category) requested
     FROM scores s ORDER BY (category=selected),category,
       CASE WHEN category LIKE 'schulte-%' THEN s.score ELSE -s.score END,
       CASE WHEN category NOT LIKE 'schulte-%' AND category<>'memory' THEN -s.wins END,s.id
   LOOP
     IF ladder IS DISTINCT FROM candidate.category THEN
       ladder:=candidate.category; place_no:=0; sport:=split_part(ladder,'-',1);
       remaining:=CASE WHEN ladder=selected THEN candidate.requested ELSE 0 END;
       IF NOT sport=ANY(sports) THEN sports:=array_append(sports,sport); END IF;
     END IF;
     -- A loss/draw still contributes to the viewer's game count. It must
     -- not force admission checks down the entire positive-score ladder.
     IF candidate.score=0 THEN
       IF ladder=selected AND candidate.id=ANY(actors) THEN
         places:=places||jsonb_build_object(candidate.id,jsonb_build_object('games',candidate.total));
       END IF;
       CONTINUE;
     END IF;
     IF place_no>=10 AND remaining=0 THEN CONTINUE; END IF;
     IF ladder=selected AND candidate.id=ANY(actors) THEN remaining:=remaining-1; END IF;
     -- On platform, chess_scope_allowed on both sides implies can_pair:
     -- neither side can have a class or school restriction (0294,0301).
     allowed:=(eligibility->>(sport||candidate.id::text))::boolean;
     IF allowed IS NULL THEN
       allowed:=games.standings_allowed(sport,candidate.id);
       IF place_no<10 THEN
         eligibility:=eligibility||jsonb_build_object(sport||candidate.id::text,allowed);
       END IF;
     END IF;
     IF allowed IS NOT TRUE THEN CONTINUE; END IF;
     place_no:=place_no+1;
     IF place_no<=10 THEN
       decorated:=coalesce(awards->(candidate.id::text),'[]'::jsonb);
       IF NOT (decorated ? sport) THEN
         decorated:=decorated - (sport||'-10');
         awards:=jsonb_set(awards,ARRAY[candidate.id::text],decorated||
           jsonb_build_array(CASE WHEN place_no<=3 THEN sport ELSE sport||'-10' END));
       END IF;
     END IF;
     IF ladder=selected THEN
       IF place_no<=10 OR candidate.id=ANY(actors) THEN
         places:=places||jsonb_build_object(candidate.id,jsonb_build_object(
           'rank',place_no,'score',candidate.score,'games',candidate.total,'wins',candidate.wins));
       END IF;
       IF place_no<=10 THEN
         top_ids:=array_append(top_ids,candidate.id);
         faces[place_no]:=games.standings_card(candidate.id,base_game,false);
       END IF;
     END IF;
   END LOOP;
 END IF;

 -- The common case sees every discipline. Build its public rows once.
 -- No source binding, private field or viewer-specific mask is stored here.
 FOR j IN 1..cardinality(top_ids) LOOP
   peer_id:=top_ids[j];
   public_leaders:=public_leaders||jsonb_build_array((places->(peer_id::text))||jsonb_build_object(
     'me',false,'honors',coalesce(awards->(peer_id::text),'[]'::jsonb)));
 END LOOP;

 FOR i IN 1..n LOOP
   pos:=i;
   IF denied[i] IS NOT NULL THEN data:=denied[i]; RETURN NEXT; CONTINUE; END IF;
   actor:=actors[i];
   PERFORM set_config('app.game_player_id',actor::text,true),set_config('app.games_source_kind',p_kind,true),
           set_config('app.games_source_id',sources[i],true);
   visible:=ARRAY[base_game];
   FOREACH sport IN ARRAY sports LOOP
     IF sport<>base_game AND games.standings_allowed(sport,actor) THEN
       visible:=array_append(visible,sport);
     END IF;
   END LOOP;
   own:=games.standings_card(actor,base_game,true)||jsonb_build_object(
       'me',true,'wins',0,'games',0,
       'honors',games.platform_honors(awards->(actor::text),visible))
       ||coalesce(places->(actor::text),'{}'::jsonb);
   personal:=NULL; recent:=NULL; badges:=NULL; own_wins:=NULL;
   IF p_game='schulte' THEN
     SELECT min(elapsed) INTO personal FROM games.schulte_records WHERE player_id IN(SELECT games.lineage(actor)) AND size=p_size;
     SELECT min(elapsed) INTO recent FROM games.schulte_times WHERE player_id IN(SELECT games.lineage(actor))
       AND size=p_size AND circle='platform' AND played_at>=since_time;
   ELSIF p_game='memory' THEN
     SELECT max(points) INTO personal FROM games.memory_records WHERE player_id IN(SELECT games.lineage(actor));
     recent:=(own->>'score')::bigint;
   ELSIF p_game IN ('chess-bots','checkers-bots') THEN
     SELECT sum(points),count(*),jsonb_agg(DISTINCT opponent) INTO recent,own_wins,badges
       FROM games.bot_wins WHERE game=base_game AND player_id IN(SELECT games.lineage(actor))
       AND played_at>=since_time AND 'platform'=ANY(circles);
   END IF;
   IF sports <@ visible THEN
     leaders:=public_leaders;
     IF (own->>'rank')::int BETWEEN 1 AND 10 THEN
       leaders:=jsonb_set(leaders,ARRAY[((own->>'rank')::int-1)::text],own,false);
     END IF;
   ELSE
     leaders:='[]';
     FOR j IN 1..cardinality(top_ids) LOOP
       peer_id:=top_ids[j];
       leaders:=leaders||jsonb_build_array(CASE WHEN peer_id=actor THEN own ELSE
         (places->(peer_id::text))||jsonb_build_object(
           'me',false,'honors',games.platform_honors(awards->(peer_id::text),visible)) END);
     END LOOP;
   END IF;
   data:=jsonb_build_object('self',own,'leaders',leaders,'personal',personal,'recent',recent,'badges',badges,'wins',own_wins);
   -- Send public profiles (including potentially large inline avatars)
   -- only once. The caller never uses a private self as another viewer's card.
   public_cards:=to_jsonb(faces);
   RETURN NEXT;
   public_cards:=NULL;
   faces:=NULL;
 END LOOP;
 PERFORM set_config('app.game_player_id','',true),set_config('app.games_source_kind','',true),
         set_config('app.games_source_id','',true);
END $$;
REVOKE ALL ON FUNCTION games.platform_standings(text,int,int,text,text[],uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.platform_standings(text,int,int,text,text[],uuid[]) TO asalab_app;
