-- Authentication holds a source lock. Enumerate only seats that can belong
-- to this account before performing the full, unambiguous binding check.
-- Keep both direct membership and verified school links from games.seat_accounts.
CREATE FUNCTION games.unique_seats_for_account(p_account uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH candidates AS MATERIALIZED (
   SELECT id FROM public.classroom_student_seats WHERE account_id=p_account
   UNION
   SELECT sl.seat_id FROM public.learner_identity_links al
   JOIN public.learner_identity_links sl
     ON sl.tenant_id=al.tenant_id AND sl.school_id=al.school_id
     AND sl.learner_identity_id=al.learner_identity_id AND sl.link_kind='student_seat'
   WHERE al.link_kind='account' AND al.account_id=p_account
     AND al.status='active' AND al.disabled_at IS NULL
 )
 SELECT id FROM candidates WHERE games.seat_accounts(id)=ARRAY[p_account];
$$;
REVOKE ALL ON FUNCTION games.unique_seats_for_account(uuid) FROM PUBLIC,asalab_app;

-- Preserve the session checks, lock order, canonicalization and grants of 0294.
CREATE OR REPLACE FUNCTION games.ensure_player(p_kind text,p_source uuid) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('games-source:'||p_kind||':'||p_source::text,0));
 SELECT player_id INTO result FROM games.player_sources WHERE source_kind=p_kind AND source_id=p_source;
 IF result IS NULL THEN
 IF p_kind='account' THEN
 SELECT games.canonical(source.player_id) INTO result FROM games.player_sources source
 JOIN games.players profile ON profile.id=games.canonical(source.player_id)
 WHERE source.source_kind='student_seat' AND source.source_id IN (SELECT games.unique_seats_for_account(p_source))
 ORDER BY profile.created_at,profile.id LIMIT 1;
 END IF;
 IF result IS NULL THEN
 result:=gen_random_uuid();
 INSERT INTO games.players(id,alias) VALUES(result,'Игрок '||substr(result::text,1,6));
 END IF;
 INSERT INTO games.player_sources(source_kind,source_id,player_id) VALUES(p_kind,p_source,result);
 END IF;
 RETURN games.canonical(result);
END $$;
CREATE OR REPLACE FUNCTION games.authenticate(p_kind text,p_hash varchar) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_source uuid; v_account uuid; v_player uuid; v_seat_player uuid; v_seat record; v_accounts uuid[]; v_linked_seat uuid; v_existing_player uuid;
BEGIN
 IF p_kind='account' THEN
 SELECT account_id INTO v_account FROM public.session_v2_context(p_hash);
 IF v_account IS NULL THEN
 SELECT l.account_id INTO v_account FROM public.auth_resolve_session(p_hash) s
 JOIN public.legacy_user_account_links l ON l.tenant_id=s.tenant_id AND l.user_id=s.user_id;
 END IF;
 IF v_account IS NULL OR NOT EXISTS(SELECT 1 FROM public.accounts WHERE id=v_account AND status='active') THEN RETURN NULL; END IF;
 v_source:=v_account;
 ELSIF p_kind='student_seat' THEN
 SELECT s.* INTO v_seat FROM public.classroom_student_session_context(p_hash) context
 JOIN public.classroom_student_seats s ON s.id=context.seat_id AND s.status='active'
 JOIN public.classrooms c ON c.id=s.classroom_id AND c.tenant_id=s.tenant_id AND c.status='active'
 WHERE EXISTS(SELECT 1 FROM public.learner_identity_links sl JOIN public.learner_identities learner ON learner.id=sl.learner_identity_id AND learner.state='active' AND learner.tenant_id=c.tenant_id AND learner.school_id=c.school_id WHERE sl.seat_id=s.id AND sl.link_kind='student_seat' AND sl.status='active' AND sl.disabled_at IS NULL AND sl.tenant_id=c.tenant_id AND sl.school_id=c.school_id);
 IF NOT FOUND THEN RETURN NULL; END IF;
 v_source:=v_seat.id;
 v_accounts:=games.seat_accounts(v_source);
 IF cardinality(v_accounts)>1 THEN RETURN NULL; END IF;
 v_account:=v_accounts[1];
 IF v_account IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.accounts WHERE id=v_account AND status='active') THEN RETURN NULL; END IF;
 ELSE RETURN NULL;
 END IF;
 IF v_account IS NOT NULL THEN
 v_player:=games.ensure_player('account',v_account);
 -- Attach verified source links immediately from either entry path. Keep the
 -- only pre-existing subject; when both existed, retain Account and audit aliases.
 FOR v_linked_seat IN SELECT id FROM games.unique_seats_for_account(v_account) AS linked(id) ORDER BY id LOOP
 PERFORM pg_advisory_xact_lock(hashtextextended('games-source:student_seat:'||v_linked_seat::text,0));
 SELECT games.canonical(player_id) INTO v_existing_player FROM games.player_sources WHERE source_kind='student_seat' AND source_id=v_linked_seat;
 IF v_existing_player IS NULL THEN
 INSERT INTO games.player_sources(source_kind,source_id,player_id) VALUES('student_seat',v_linked_seat,v_player);
 ELSIF v_existing_player<>v_player THEN
 PERFORM 1 FROM games.players WHERE id IN(v_player,v_existing_player) ORDER BY id FOR UPDATE;
 UPDATE games.players SET canonical_id=v_player WHERE id=v_existing_player;
 INSERT INTO games.player_alias_events(old_player_id,canonical_player_id,reason) VALUES(v_existing_player,v_player,'verified_account_link') ON CONFLICT DO NOTHING;
 END IF;
 END LOOP;
 IF p_kind='student_seat' THEN
 v_seat_player:=games.ensure_player('student_seat',v_source);
 IF v_seat_player<>v_player THEN
 PERFORM 1 FROM games.players WHERE id IN(v_player,v_seat_player) ORDER BY id FOR UPDATE;
 UPDATE games.players SET canonical_id=v_player WHERE id=v_seat_player;
 INSERT INTO games.player_alias_events(old_player_id,canonical_player_id,reason) VALUES(v_seat_player,v_player,'verified_account_link') ON CONFLICT DO NOTHING;
 END IF;
 END IF;
 ELSE v_player:=games.ensure_player(p_kind,v_source);
 END IF;
 PERFORM set_config('app.game_player_id',v_player::text,true);
 PERFORM set_config('app.games_source_kind',p_kind,true);
 PERFORM set_config('app.games_source_id',v_source::text,true);
 RETURN jsonb_build_object('playerId',v_player,'sourceKind',p_kind,'sourceId',v_source);
END $$;
