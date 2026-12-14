-- Profiles are game-specific. Account and pupil identities never appear on the public card.
CREATE TABLE games.nick_permissions (
 classroom_id uuid PRIMARY KEY REFERENCES public.classrooms(id),
 enabled boolean NOT NULL DEFAULT false, version integer NOT NULL
);
CREATE TABLE games.nicknames (
 player_id uuid NOT NULL REFERENCES games.players(id),
 game text NOT NULL CHECK(game IN ('chess','checkers','schulte')),
 nickname text NOT NULL CHECK(length(nickname) BETWEEN 2 AND 20),
 PRIMARY KEY(player_id,game)
);
ALTER TABLE games.nick_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.nick_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE games.nicknames ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.nicknames FORCE ROW LEVEL SECURITY;
REVOKE ALL ON games.nick_permissions,games.nicknames FROM PUBLIC,asalab_app;

CREATE FUNCTION games.nick_policy(p_kind text,p_hash varchar,p_class uuid,p_enabled boolean,p_version integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior integer; permitted boolean;
BEGIN
 -- Reuse the authoritative account, active class and teacher checks.
 IF games.network_policy(p_kind,p_hash,p_class) IS NULL THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
 IF p_enabled IS NOT NULL THEN PERFORM 1 FROM public.classrooms WHERE id=p_class FOR UPDATE; END IF;
 SELECT enabled,version INTO permitted,prior FROM games.nick_permissions WHERE classroom_id=p_class;
 prior:=coalesce(prior,0);
 IF p_enabled IS NOT NULL THEN
   IF prior IS DISTINCT FROM p_version THEN RETURN '{"error":"VERSION_CONFLICT"}'; END IF;
   prior:=prior+1; permitted:=p_enabled;
   INSERT INTO games.nick_permissions VALUES(p_class,p_enabled,prior)
   ON CONFLICT(classroom_id) DO UPDATE SET enabled=excluded.enabled,version=excluded.version;
 END IF;
 RETURN jsonb_build_object('enabled',coalesce(permitted,false),'version',prior);
END $$;

CREATE FUNCTION games.can_name(p_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS (
   SELECT 1 FROM public.classroom_student_seats s LEFT JOIN games.nick_permissions n ON n.classroom_id=s.classroom_id
   WHERE s.id IN(SELECT games.pupil_seats(p_id)) AND n.enabled IS NOT TRUE
 ) AND (EXISTS(SELECT 1 FROM games.pupil_seats(p_id)) OR EXISTS(
   SELECT 1 FROM games.player_sources WHERE player_id IN(SELECT games.lineage(p_id)) AND source_kind='account'
   AND NOT EXISTS(SELECT 1 FROM games.player_sources WHERE player_id IN(SELECT games.lineage(p_id)) AND source_kind='student_seat')
 ));
$$;

CREATE FUNCTION games.game_name(p_id uuid,p_game text,p_fallback text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN games.can_name(p_id) THEN nickname END FROM games.nicknames
   WHERE player_id=p_id AND game=p_game),p_fallback);
$$;

CREATE FUNCTION games.rename_player(p_game text,p_nick text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 a:=games.access(actor);
 IF (a->>'allowed')::boolean IS NOT TRUE OR NOT games.can_name(actor) THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 IF p_game NOT IN ('chess','checkers','schulte') OR (p_nick<>'' AND p_nick!~'^[a-zA-Zа-яА-ЯёЁ0-9_-]{2,20}$') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 IF p_nick='' THEN DELETE FROM games.nicknames WHERE game=p_game AND player_id=actor;
 ELSE INSERT INTO games.nicknames VALUES(actor,p_game,p_nick) ON CONFLICT(player_id,game) DO UPDATE SET nickname=excluded.nickname;
 END IF;
 RETURN '{"saved":true}';
END $$;

-- Internal source IDs are used only by the API to compute the standard avatar fallback.
CREATE FUNCTION games.profile_face(p_id uuid,p_game text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE seat uuid; face text; source uuid; nick text;
BEGIN
 SELECT s.id,s.avatar_key INTO seat,face FROM public.classroom_student_seats s
 WHERE s.id IN(SELECT games.pupil_seats(p_id))
 ORDER BY (s.id::text=current_setting('app.games_source_id',true)) DESC,s.id LIMIT 1;
 IF seat IS NULL THEN
   SELECT src.source_id,pr.avatar_data_url INTO source,face FROM games.player_sources src
   LEFT JOIN public.profiles pr ON pr.account_id=src.source_id
   WHERE src.player_id IN(SELECT games.lineage(p_id)) AND src.source_kind='account' ORDER BY src.source_id LIMIT 1;
 END IF;
 nick:=games.game_name(p_id,p_game,NULL);
 RETURN jsonb_build_object('alias',coalesce(nick,(SELECT alias FROM games.players WHERE id=p_id)),
    'custom',nick IS NOT NULL,'avatarOnly',seat IS NOT NULL AND nick IS NULL,'seed',coalesce(seat,source,p_id),'face',face);
END $$;

REVOKE ALL ON FUNCTION games.nick_policy(text,varchar,uuid,boolean,integer),games.can_name(uuid),
 games.game_name(uuid,text,text),games.rename_player(text,text),games.profile_face(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.nick_policy(text,varchar,uuid,boolean,integer),games.rename_player(text,text) TO asalab_app;

CREATE FUNCTION games.champions(p_game text,p_scope text,p_size int,p_days integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); a jsonb; peer jsonb; candidate record; leaders jsonb:='[]';
 since_time timestamptz:=now()-make_interval(hours=>24*p_days);
 since_ms bigint:=floor(extract(epoch FROM since_time)*1000);
 own jsonb; rank_no integer:=0; base_game text:=split_part(p_game,'-',1); personal int; recent bigint; badges jsonb; own_wins bigint;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 IF p_days NOT IN(7,30) OR p_size NOT BETWEEN 3 AND 6 OR p_game NOT IN('chess','checkers','chess-bots','checkers-bots','schulte') THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 a:=games.access(actor);
 IF games.chess_scope_allowed(a,p_scope) IS NOT TRUE THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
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
 FOR candidate IN
 WITH results AS (
   SELECT p.player_id, m.scope_bindings bindings, CASE WHEN m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END THEN 1 ELSE 0 END points
   FROM games.chess_matches m JOIN games.chess_participants p ON p.match_id=m.id
   WHERE p_game='chess' AND m.status='finished' AND m.scope=p_scope AND m.updated_at>=since_ms
   UNION ALL
   SELECT p.player_id, m.scope_bindings bindings, CASE WHEN m.state#>>'{document,result}'=CASE p.color WHEN 'white' THEN '1-0' ELSE '0-1' END THEN 1 ELSE 0 END points
   FROM games.checkers_matches m JOIN games.checkers_participants p ON p.match_id=m.id
   WHERE p_game='checkers' AND m.status='finished' AND m.scope=p_scope AND m.updated_at>=since_ms
   UNION ALL
   SELECT player_id,affiliations,elapsed FROM games.schulte_times
   WHERE p_game='schulte' AND size=p_size AND played_at>=since_time AND circle=p_scope
   UNION ALL
   SELECT player_id,affiliations,points FROM games.bot_wins
   WHERE p_game IN ('chess-bots','checkers-bots') AND game=split_part(p_game,'-',1)
    AND played_at>=since_time AND p_scope=ANY(circles)
 ), scores AS (
   SELECT games.canonical(player_id) id, CASE WHEN p_game='schulte' THEN min(points) ELSE sum(points) END score,count(*) total,count(*) FILTER(WHERE points>0) wins
   FROM results WHERE p_scope='platform' OR EXISTS (
     SELECT 1 FROM jsonb_array_elements(bindings) x CROSS JOIN jsonb_array_elements(a->'affiliations') y
     WHERE CASE WHEN p_scope='classroom' THEN x->>'classroomId'=y->>'classroomId' ELSE x->>'schoolId'=y->>'schoolId' END
   ) GROUP BY 1
 )
 SELECT s.*,bool_or(s.id=actor AND s.score>0) OVER() has_own,max(s.total) FILTER(WHERE s.id=actor) OVER() own_total FROM scores s
 ORDER BY CASE WHEN p_game='schulte' THEN s.score ELSE -s.score END,CASE WHEN p_game<>'schulte' THEN -s.wins END,s.id
 LOOP
   IF candidate.own_total IS NOT NULL AND rank_no=0 THEN own:=own||jsonb_build_object('games',candidate.own_total); END IF;
   IF candidate.score=0 THEN
     IF candidate.id=actor THEN own:=own||jsonb_build_object('games',candidate.total); END IF;
     CONTINUE;
   END IF;
   peer:=games.access(candidate.id);
   IF games.chess_scope_allowed(peer,p_scope) AND games.can_pair(a,peer,p_scope) THEN
     rank_no:=rank_no+1;
     IF candidate.id=actor THEN
       own:=own||jsonb_build_object('rank',rank_no,'score',candidate.score,'games',candidate.total,'wins',candidate.wins);
     END IF;
     IF rank_no<=5 THEN
       leaders:=leaders||jsonb_build_array((CASE WHEN candidate.id=actor THEN own ELSE games.profile_face(candidate.id,base_game) END)||
          jsonb_build_object('score',candidate.score,'me',candidate.id=actor,'wins',candidate.wins,'games',candidate.total,'rank',rank_no));
     END IF;
     EXIT WHEN rank_no>=5 AND (NOT candidate.has_own OR own ? 'rank');
   END IF;
 END LOOP;
 RETURN jsonb_build_object('self',own,'leaders',leaders,'personal',personal,'recent',recent,'badges',badges,'wins',own_wins);
END $$;

REVOKE ALL ON FUNCTION games.champions(text,text,int,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.champions(text,text,int,int) TO asalab_app;

-- Preserve existing game admission and history logic. Resolve aliases at read time,
-- so revoking a permission does not require updates to saved matches.
CREATE OR REPLACE FUNCTION games.match_record(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',m.id,'status',m.status,'version',m.version,'sequence',m.sequence,'scope',m.scope,'state',CASE WHEN m.state->>'drawOfferedBy' IS NULL THEN m.state ELSE jsonb_set(m.state,'{drawOfferedBy}',to_jsonb(games.canonical((m.state->>'drawOfferedBy')::uuid))) END,'updatedAt',m.updated_at,'termination',m.termination,
 'white',jsonb_build_object('playerId',games.canonical(w.player_id),'displayAlias',games.game_name(wp.id,'chess',wp.alias)),
 'black',jsonb_build_object('playerId',games.canonical(b.player_id),'displayAlias',games.game_name(bp.id,'chess',bp.alias)))
 FROM games.chess_matches m
 JOIN games.chess_participants w ON w.match_id=m.id AND w.color='white'
 JOIN games.chess_participants b ON b.match_id=m.id AND b.color='black'
 JOIN games.players wp ON wp.id=games.canonical(w.player_id)
 JOIN games.players bp ON bp.id=games.canonical(b.player_id)
 WHERE m.id=p_id;
$$;
CREATE OR REPLACE FUNCTION games.chess_read(p_action text,p_target text DEFAULT NULL,p_cursor jsonb DEFAULT NULL,p_limit integer DEFAULT 25) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); result jsonb; i games.chess_invites; target uuid;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 IF p_action='access' THEN
 RETURN jsonb_build_object('player',jsonb_build_object('playerId',actor,'displayAlias',(SELECT games.game_name(id,'chess',alias) FROM games.players WHERE id=actor)),'access',games.access(actor));
 ELSIF p_action='match' THEN
 target:=p_target::uuid;
 IF NOT EXISTS(SELECT 1 FROM games.chess_participants p WHERE match_id=target AND p.player_id IN(SELECT games.lineage(actor))) THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 PERFORM games.abort_if_revoked(target);
 RETURN jsonb_build_object('match',games.match_record(target));
 ELSIF p_action='invite' THEN
 SELECT * INTO i FROM games.chess_invites WHERE code=p_target FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 IF games.canonical(i.creator_id)<>actor AND NOT EXISTS(SELECT 1 FROM games.chess_participants p WHERE p.match_id=i.match_id AND p.player_id IN(SELECT games.lineage(actor))) THEN
 -- Possession permits redemption only; no read-side source/profile disclosure.
 RETURN '{"error":"NOT_FOUND"}';
 END IF;
 RETURN jsonb_build_object('invite',games.invite_view(i.id));
 ELSIF p_action='own-invite' THEN
 SELECT * INTO i FROM games.chess_invites WHERE id=p_target::uuid;
 IF NOT FOUND OR games.canonical(i.creator_id)<>actor THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 RETURN jsonb_build_object('invite',games.invite_view(i.id));
 ELSIF p_action='history' THEN
 IF p_limit<1 OR p_limit>100 THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 SELECT COALESCE(jsonb_agg(item ORDER BY updated_at DESC,id DESC),'[]') INTO result FROM (
 SELECT games.match_record(m.id) item,m.updated_at,m.id FROM games.chess_matches m
 WHERE EXISTS(SELECT 1 FROM games.chess_participants p WHERE p.match_id=m.id AND p.player_id IN(SELECT games.lineage(actor)))
 AND (p_cursor IS NULL OR (m.updated_at,m.id)<((p_cursor->>'updatedAt')::bigint,(p_cursor->>'id')::uuid))
 ORDER BY m.updated_at DESC,m.id DESC LIMIT p_limit
 ) page;
 RETURN jsonb_build_object('matches',result,'invites',(SELECT COALESCE(jsonb_agg(games.invite_view(id) ORDER BY created_at DESC),'[]'::jsonb) FROM (SELECT id,created_at FROM games.chess_invites WHERE games.canonical(creator_id)=actor AND status='open' AND expires_at>floor(extract(epoch FROM clock_timestamp())*1000) ORDER BY created_at DESC LIMIT 8) own_invites));
 END IF;
 RETURN '{"error":"INVALID_COMMAND"}';
END $$;
CREATE OR REPLACE FUNCTION games.chess_lobby(p_scope text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); own_access jsonb; peers jsonb; incoming jsonb; outgoing jsonb;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 own_access:=games.access(actor);
 IF NOT games.chess_scope_allowed(own_access,p_scope) THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 -- Re-enabling a class creates a new grant. Obsolete directed invitations must
 -- neither reappear nor consume the recipient/creator's bounded inbox slots.
 UPDATE games.chess_invites i SET status='cancelled',version=i.version+1
 FROM games.chess_challenges c WHERE c.invite_id=i.id AND i.status='open'
 AND (i.creator_id IN(SELECT games.lineage(actor)) OR c.recipient_id IN(SELECT games.lineage(actor)))
 AND (games.canonical(i.creator_id)=games.canonical(c.recipient_id)
 OR NOT games.source_active(i.source_kind,i.source_id,i.creator_id,i.bindings,i.grant_marks)
 OR NOT games.source_active(c.source_kind,c.source_id,c.recipient_id,c.bindings,c.grant_marks)
 OR NOT games.chess_scope_allowed(games.access(i.creator_id),i.scope)
 OR NOT games.chess_scope_allowed(games.access(c.recipient_id),i.scope)
 OR NOT games.can_pair(games.access(i.creator_id),games.access(c.recipient_id),i.scope));
 UPDATE games.chess_invites i SET status='cancelled',version=i.version+1 WHERE i.creator_id IN(SELECT games.lineage(actor)) AND i.status='open' AND NOT games.chess_scope_allowed(own_access,i.scope);
 INSERT INTO games.chess_presence(player_id,source_kind,source_id,bindings,grant_marks,affiliations)
 VALUES(actor,current_setting('app.games_source_kind'),current_setting('app.games_source_id')::uuid,
 own_access->'bindings',own_access->'marks',own_access->'affiliations')
 ON CONFLICT(player_id) DO UPDATE SET source_kind=excluded.source_kind,source_id=excluded.source_id,
 bindings=excluded.bindings,grant_marks=excluded.grant_marks,affiliations=excluded.affiliations,seen_at=clock_timestamp();
 -- Bounded discovery. No education identifiers, names, emails or roster are projected.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('playerId',p.id,'displayAlias',games.game_name(p.id,'chess',p.alias),'avatarRevision',games.chess_avatar_revision(p.id)) ORDER BY p.alias,p.id),'[]') INTO peers
 FROM games.players p WHERE p.id IN (
 SELECT DISTINCT games.canonical(pres.player_id) FROM (
 SELECT * FROM games.chess_presence recent
 WHERE recent.seen_at>clock_timestamp()-interval '45 seconds' AND games.canonical(recent.player_id)<>actor
 AND (p_scope='platform' OR EXISTS(SELECT 1 FROM jsonb_array_elements(recent.affiliations) a CROSS JOIN jsonb_array_elements(own_access->'affiliations') b
 WHERE CASE p_scope WHEN 'classroom' THEN a->>'classroomId'=b->>'classroomId' ELSE a->>'schoolId'=b->>'schoolId' END))
 ORDER BY recent.seen_at DESC,recent.player_id LIMIT 200
 ) pres CROSS JOIN LATERAL (SELECT games.access(pres.player_id) a OFFSET 0) current_access
 WHERE true
 AND games.source_active(pres.source_kind,pres.source_id,pres.player_id,pres.bindings,pres.grant_marks)
 AND games.chess_player_free(games.canonical(pres.player_id))
 AND games.chess_scope_allowed(current_access.a,p_scope)
 AND games.can_pair(own_access,current_access.a,p_scope)
 ORDER BY games.canonical(pres.player_id) LIMIT 100
 );
 SELECT COALESCE(jsonb_agg(jsonb_build_object('invite',games.invite_view(i.id),'from',jsonb_build_object('playerId',p.id,'displayAlias',games.game_name(p.id,'chess',p.alias),'avatarRevision',games.chess_avatar_revision(p.id))) ORDER BY i.created_at DESC),'[]') INTO incoming
 FROM games.chess_challenges c JOIN games.chess_invites i ON i.id=c.invite_id JOIN games.players p ON p.id=games.canonical(i.creator_id)
 WHERE c.recipient_id IN(SELECT games.lineage(actor)) AND p.id<>actor AND i.status='open' AND i.expires_at>floor(extract(epoch FROM clock_timestamp())*1000)
 AND games.source_active(c.source_kind,c.source_id,c.recipient_id,c.bindings,c.grant_marks)
 AND games.source_active(i.source_kind,i.source_id,i.creator_id,i.bindings,i.grant_marks)
 AND games.chess_player_free(p.id)
 AND games.chess_scope_allowed(own_access,i.scope)
 AND EXISTS(SELECT 1 FROM games.chess_presence pres WHERE games.canonical(pres.player_id)=p.id AND pres.seen_at>clock_timestamp()-interval '45 seconds')
 AND games.can_pair(own_access,games.access(i.creator_id),i.scope);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('invite',games.invite_view(i.id),'to',jsonb_build_object('playerId',p.id,'displayAlias',games.game_name(p.id,'chess',p.alias),'avatarRevision',games.chess_avatar_revision(p.id))) ORDER BY i.created_at DESC),'[]') INTO outgoing
 FROM games.chess_challenges c JOIN games.chess_invites i ON i.id=c.invite_id JOIN games.players p ON p.id=games.canonical(c.recipient_id)
 WHERE i.creator_id IN(SELECT games.lineage(actor)) AND i.status='open' AND i.expires_at>floor(extract(epoch FROM clock_timestamp())*1000)
 AND games.source_active(c.source_kind,c.source_id,c.recipient_id,c.bindings,c.grant_marks)
 AND games.source_active(i.source_kind,i.source_id,i.creator_id,i.bindings,i.grant_marks)
 AND games.can_pair(own_access,games.access(c.recipient_id),i.scope);
 RETURN jsonb_build_object('available',games.chess_player_free(actor),'players',peers,'incoming',incoming,'outgoing',outgoing,'limit',100);
END $$;
CREATE OR REPLACE FUNCTION games.checkers_match_record(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',m.id,'status',m.status,'version',m.version,'sequence',m.sequence,'scope',m.scope,'state',CASE WHEN m.state->>'drawOfferedBy' IS NULL THEN m.state ELSE jsonb_set(m.state,'{drawOfferedBy}',to_jsonb(games.canonical((m.state->>'drawOfferedBy')::uuid))) END,'updatedAt',m.updated_at,'termination',m.termination,
 'white',jsonb_build_object('playerId',games.canonical(w.player_id),'displayAlias',games.game_name(wp.id,'checkers',wp.alias)),
 'black',jsonb_build_object('playerId',games.canonical(b.player_id),'displayAlias',games.game_name(bp.id,'checkers',bp.alias)))
 FROM games.checkers_matches m
 JOIN games.checkers_participants w ON w.match_id=m.id AND w.color='white'
 JOIN games.checkers_participants b ON b.match_id=m.id AND b.color='black'
 JOIN games.players wp ON wp.id=games.canonical(w.player_id)
 JOIN games.players bp ON bp.id=games.canonical(b.player_id)
 WHERE m.id=p_id;
$$;
CREATE OR REPLACE FUNCTION games.checkers_read(p_action text,p_target text DEFAULT NULL,p_cursor jsonb DEFAULT NULL,p_limit integer DEFAULT 25) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); result jsonb; i games.checkers_invites; target uuid;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 IF p_action='access' THEN
 RETURN jsonb_build_object('player',jsonb_build_object('playerId',actor,'displayAlias',(SELECT games.game_name(id,'checkers',alias) FROM games.players WHERE id=actor)),'access',games.access(actor));
 ELSIF p_action='match' THEN
 target:=p_target::uuid;
 IF NOT EXISTS(SELECT 1 FROM games.checkers_participants p WHERE match_id=target AND p.player_id IN(SELECT games.lineage(actor))) THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 PERFORM games.checkers_abort_if_revoked(target);
 RETURN jsonb_build_object('match',games.checkers_match_record(target));
 ELSIF p_action='invite' THEN
 SELECT * INTO i FROM games.checkers_invites WHERE code=p_target FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 IF games.canonical(i.creator_id)<>actor AND NOT EXISTS(SELECT 1 FROM games.checkers_participants p WHERE p.match_id=i.match_id AND p.player_id IN(SELECT games.lineage(actor))) THEN
 -- Possession permits redemption only; no read-side source/profile disclosure.
 RETURN '{"error":"NOT_FOUND"}';
 END IF;
 RETURN jsonb_build_object('invite',games.checkers_invite_view(i.id));
 ELSIF p_action='own-invite' THEN
 SELECT * INTO i FROM games.checkers_invites WHERE id=p_target::uuid;
 IF NOT FOUND OR games.canonical(i.creator_id)<>actor THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 RETURN jsonb_build_object('invite',games.checkers_invite_view(i.id));
 ELSIF p_action='history' THEN
 IF p_limit<1 OR p_limit>100 THEN RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 SELECT COALESCE(jsonb_agg(item ORDER BY updated_at DESC,id DESC),'[]') INTO result FROM (
 SELECT games.checkers_match_record(m.id) item,m.updated_at,m.id FROM games.checkers_matches m
 WHERE EXISTS(SELECT 1 FROM games.checkers_participants p WHERE p.match_id=m.id AND p.player_id IN(SELECT games.lineage(actor)))
 AND (p_cursor IS NULL OR (m.updated_at,m.id)<((p_cursor->>'updatedAt')::bigint,(p_cursor->>'id')::uuid))
 ORDER BY m.updated_at DESC,m.id DESC LIMIT p_limit
 ) page;
 RETURN jsonb_build_object('matches',result,'invites',(SELECT COALESCE(jsonb_agg(games.checkers_invite_view(id) ORDER BY created_at DESC),'[]'::jsonb) FROM (SELECT id,created_at FROM games.checkers_invites WHERE games.canonical(creator_id)=actor AND status='open' AND expires_at>floor(extract(epoch FROM clock_timestamp())*1000) ORDER BY created_at DESC LIMIT 8) own_invites));
 END IF;
 RETURN '{"error":"INVALID_COMMAND"}';
END $$;
CREATE OR REPLACE FUNCTION games.checkers_lobby(p_scope text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=games.actor_id(); own_access jsonb; peers jsonb; incoming jsonb; outgoing jsonb;
BEGIN
 IF actor IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 own_access:=games.access(actor);
 IF NOT games.checkers_scope_allowed(own_access,p_scope) THEN RETURN '{"error":"POLICY_DENIED"}'; END IF;
 -- Re-enabling a class creates a new grant. Obsolete directed invitations must
 -- neither reappear nor consume the recipient/creator's bounded inbox slots.
 UPDATE games.checkers_invites i SET status='cancelled',version=i.version+1
 FROM games.checkers_challenges c WHERE c.invite_id=i.id AND i.status='open'
 AND (i.creator_id IN(SELECT games.lineage(actor)) OR c.recipient_id IN(SELECT games.lineage(actor)))
 AND (games.canonical(i.creator_id)=games.canonical(c.recipient_id)
 OR NOT games.source_active(i.source_kind,i.source_id,i.creator_id,i.bindings,i.grant_marks)
 OR NOT games.source_active(c.source_kind,c.source_id,c.recipient_id,c.bindings,c.grant_marks)
 OR NOT games.checkers_scope_allowed(games.access(i.creator_id),i.scope)
 OR NOT games.checkers_scope_allowed(games.access(c.recipient_id),i.scope)
 OR NOT games.can_pair(games.access(i.creator_id),games.access(c.recipient_id),i.scope));
 UPDATE games.checkers_invites i SET status='cancelled',version=i.version+1 WHERE i.creator_id IN(SELECT games.lineage(actor)) AND i.status='open' AND NOT games.checkers_scope_allowed(own_access,i.scope);
 INSERT INTO games.checkers_presence(player_id,source_kind,source_id,bindings,grant_marks,affiliations)
 VALUES(actor,current_setting('app.games_source_kind'),current_setting('app.games_source_id')::uuid,
 own_access->'bindings',own_access->'marks',own_access->'affiliations')
 ON CONFLICT(player_id) DO UPDATE SET source_kind=excluded.source_kind,source_id=excluded.source_id,
 bindings=excluded.bindings,grant_marks=excluded.grant_marks,affiliations=excluded.affiliations,seen_at=clock_timestamp();
 -- Bounded discovery. No education identifiers, names, emails or roster are projected.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('playerId',p.id,'displayAlias',games.game_name(p.id,'checkers',p.alias),'avatarRevision',games.checkers_avatar_revision(p.id)) ORDER BY p.alias,p.id),'[]') INTO peers
 FROM games.players p WHERE p.id IN (
 SELECT DISTINCT games.canonical(pres.player_id) FROM (
 SELECT * FROM games.checkers_presence recent
 WHERE recent.seen_at>clock_timestamp()-interval '45 seconds' AND games.canonical(recent.player_id)<>actor
 AND (p_scope='platform' OR EXISTS(SELECT 1 FROM jsonb_array_elements(recent.affiliations) a CROSS JOIN jsonb_array_elements(own_access->'affiliations') b
 WHERE CASE p_scope WHEN 'classroom' THEN a->>'classroomId'=b->>'classroomId' ELSE a->>'schoolId'=b->>'schoolId' END))
 ORDER BY recent.seen_at DESC,recent.player_id LIMIT 200
 ) pres CROSS JOIN LATERAL (SELECT games.access(pres.player_id) a OFFSET 0) current_access
 WHERE true
 AND games.source_active(pres.source_kind,pres.source_id,pres.player_id,pres.bindings,pres.grant_marks)
 AND games.checkers_player_free(games.canonical(pres.player_id))
 AND games.checkers_scope_allowed(current_access.a,p_scope)
 AND games.can_pair(own_access,current_access.a,p_scope)
 ORDER BY games.canonical(pres.player_id) LIMIT 100
 );
 SELECT COALESCE(jsonb_agg(jsonb_build_object('invite',games.checkers_invite_view(i.id),'from',jsonb_build_object('playerId',p.id,'displayAlias',games.game_name(p.id,'checkers',p.alias),'avatarRevision',games.checkers_avatar_revision(p.id))) ORDER BY i.created_at DESC),'[]') INTO incoming
 FROM games.checkers_challenges c JOIN games.checkers_invites i ON i.id=c.invite_id JOIN games.players p ON p.id=games.canonical(i.creator_id)
 WHERE c.recipient_id IN(SELECT games.lineage(actor)) AND p.id<>actor AND i.status='open' AND i.expires_at>floor(extract(epoch FROM clock_timestamp())*1000)
 AND games.source_active(c.source_kind,c.source_id,c.recipient_id,c.bindings,c.grant_marks)
 AND games.source_active(i.source_kind,i.source_id,i.creator_id,i.bindings,i.grant_marks)
 AND games.checkers_player_free(p.id)
 AND games.checkers_scope_allowed(own_access,i.scope)
 AND EXISTS(SELECT 1 FROM games.checkers_presence pres WHERE games.canonical(pres.player_id)=p.id AND pres.seen_at>clock_timestamp()-interval '45 seconds')
 AND games.can_pair(own_access,games.access(i.creator_id),i.scope);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('invite',games.checkers_invite_view(i.id),'to',jsonb_build_object('playerId',p.id,'displayAlias',games.game_name(p.id,'checkers',p.alias),'avatarRevision',games.checkers_avatar_revision(p.id))) ORDER BY i.created_at DESC),'[]') INTO outgoing
 FROM games.checkers_challenges c JOIN games.checkers_invites i ON i.id=c.invite_id JOIN games.players p ON p.id=games.canonical(c.recipient_id)
 WHERE i.creator_id IN(SELECT games.lineage(actor)) AND i.status='open' AND i.expires_at>floor(extract(epoch FROM clock_timestamp())*1000)
 AND games.source_active(c.source_kind,c.source_id,c.recipient_id,c.bindings,c.grant_marks)
 AND games.source_active(i.source_kind,i.source_id,i.creator_id,i.bindings,i.grant_marks)
 AND games.can_pair(own_access,games.access(c.recipient_id),i.scope);
 RETURN jsonb_build_object('available',games.checkers_player_free(actor),'players',peers,'incoming',incoming,'outgoing',outgoing,'limit',100);
END $$;
