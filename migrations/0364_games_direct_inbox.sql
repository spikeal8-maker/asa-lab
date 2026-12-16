-- Bind a card only to an invitation already admitted by the private inbox.
-- No discovery scan and no profile data for other players.
CREATE FUNCTION games.inbox_cards(p_game text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE inbox jsonb; item jsonb; invitation jsonb; sender uuid; sender_name text; cards jsonb:='[]';
BEGIN
 IF p_game='chess' THEN inbox:=games.chess_notifications();
 ELSIF p_game='checkers' THEN inbox:=games.checkers_notifications();
 ELSE RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 IF inbox ? 'error' OR inbox->'incoming'='[]'::jsonb THEN RETURN inbox; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(inbox->'incoming') LIMIT 8 LOOP
   IF p_game='chess' THEN
     SELECT games.invite_view(id),games.canonical(creator_id) INTO invitation,sender
       FROM games.chess_invites WHERE id=(item->>'id')::uuid AND status='open';
   ELSE
     SELECT games.checkers_invite_view(id),games.canonical(creator_id) INTO invitation,sender
       FROM games.checkers_invites WHERE id=(item->>'id')::uuid AND status='open';
   END IF;
   IF invitation->>'status'='open' AND (invitation->>'direct')::boolean THEN
     SELECT games.game_name(id,p_game,alias) INTO sender_name FROM games.players WHERE id=sender;
     cards:=cards||jsonb_build_array(item||jsonb_build_object('card',jsonb_build_object(
       'invite',invitation,'from',jsonb_build_object('playerId',sender,'displayAlias',sender_name,
       'avatarUrl','/api/games/'||p_game||'/players/'||sender||'/avatar?scope='||(invitation->>'scope')))));
   END IF;
 END LOOP;
 RETURN jsonb_set(inbox,'{incoming}',cards);
END $$;

CREATE FUNCTION games.may_edit_nick() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT games.actor_id() IS NOT NULL AND games.can_name(games.actor_id())
$$;
REVOKE ALL ON FUNCTION games.inbox_cards(text),games.may_edit_nick() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.inbox_cards(text),games.may_edit_nick() TO asalab_app;
