-- Only explicitly created friend rooms have a human-readable PIN. Direct
-- challenges retain their recipient binding and never enter this namespace.
CREATE TABLE games.friend_pins (
 game text NOT NULL CHECK(game IN ('chess','checkers')),
 pin text NOT NULL CHECK(pin ~ '^[0-9]{4}$'),
 invite_id uuid NOT NULL,
 valid_until bigint NOT NULL,
 PRIMARY KEY(game,pin), UNIQUE(game,invite_id)
);
ALTER TABLE games.friend_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE games.friend_pins FORCE ROW LEVEL SECURITY;
REVOKE ALL ON games.friend_pins FROM PUBLIC,asalab_app;

CREATE FUNCTION games.friend_create(p_game text,p_command varchar,p_fingerprint text,p_id uuid,p_code varchar,
 p_scope text,p_initial integer,p_increment integer,p_color text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; candidate text; until_ms bigint; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF p_game='chess' THEN
   result:=games.chess_create(p_command,p_fingerprint,p_id,p_code,p_scope,p_initial,p_increment,p_color);
   SELECT expires_at INTO until_ms FROM games.chess_invites WHERE id=p_id;
 ELSIF p_game='checkers' THEN
   result:=games.checkers_create(p_command,p_fingerprint,p_id,p_code,p_scope,p_initial,p_increment,p_color);
   SELECT expires_at INTO until_ms FROM games.checkers_invites WHERE id=p_id;
 ELSE RETURN '{"error":"INVALID_COMMAND"}'; END IF;
 IF result ? 'error' OR result->>'inviteId' IS DISTINCT FROM p_id::text OR until_ms IS NULL OR result ? 'replayed' THEN RETURN result; END IF;
 -- A cancelled PIN remains reserved until its advertised expiration. Bounded
 -- probes under a unique constraint, never recycle an active invitation.
 FOR i IN 0..31 LOOP
   candidate:=lpad(((('x'||substr(md5(p_code||':'||i),1,8))::bit(32)::bigint)%10000)::text,4,'0');
   INSERT INTO games.friend_pins VALUES(p_game,candidate,p_id,until_ms)
   ON CONFLICT(game,pin) DO UPDATE SET invite_id=excluded.invite_id,valid_until=excluded.valid_until
     WHERE games.friend_pins.valid_until<=now_ms;
   IF FOUND THEN RETURN result; END IF;
 END LOOP;
 RETURN '{"error":"RATE_LIMITED"}';
END $$;

CREATE FUNCTION games.friend_context(p_game text,p_pin text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE target uuid; secret varchar;
BEGIN
 IF games.actor_id() IS NULL THEN RETURN '{"error":"UNAUTHORIZED"}'; END IF;
 SELECT invite_id INTO target FROM games.friend_pins WHERE game=p_game AND pin=p_pin
   AND valid_until>floor(extract(epoch FROM clock_timestamp())*1000);
 IF target IS NULL THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
 IF p_game='chess' THEN
   SELECT code INTO secret FROM games.chess_invites i WHERE i.id=target AND status='open'
     AND NOT EXISTS(SELECT 1 FROM games.chess_challenges WHERE invite_id=i.id);
   IF FOUND THEN RETURN games.chess_redeem_context(secret); END IF;
 ELSIF p_game='checkers' THEN
   SELECT code INTO secret FROM games.checkers_invites i WHERE i.id=target AND status='open'
     AND NOT EXISTS(SELECT 1 FROM games.checkers_challenges WHERE invite_id=i.id);
   IF FOUND THEN RETURN games.checkers_redeem_context(secret); END IF;
 END IF;
 RETURN '{"error":"NOT_FOUND"}';
END $$;
REVOKE ALL ON FUNCTION games.friend_create(text,varchar,text,uuid,varchar,text,integer,integer,text),games.friend_context(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION games.friend_create(text,varchar,text,uuid,varchar,text,integer,integer,text),games.friend_context(text,text) TO asalab_app;

CREATE OR REPLACE FUNCTION games.invite_view(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',i.id,'code',i.code,'scope',i.scope,'status',
   CASE WHEN i.status='open' AND i.expires_at<=floor(extract(epoch FROM clock_timestamp())*1000) THEN 'expired' ELSE i.status END,
   'initialMs',i.initial_ms,'incrementMs',i.increment_ms,'colorPreference',i.color_preference,
   'expiresAt',i.expires_at,'matchId',i.match_id,'version',i.version,
   'direct',EXISTS(SELECT 1 FROM games.chess_challenges WHERE invite_id=i.id))
   ||CASE WHEN pin.pin IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('pin',pin.pin) END
 FROM games.chess_invites i LEFT JOIN games.friend_pins pin ON pin.game='chess' AND pin.invite_id=i.id
 WHERE i.id=p_id;
$$;

CREATE OR REPLACE FUNCTION games.checkers_invite_view(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',i.id,'code',i.code,'scope',i.scope,'status',
   CASE WHEN i.status='open' AND i.expires_at<=floor(extract(epoch FROM clock_timestamp())*1000) THEN 'expired' ELSE i.status END,
   'initialMs',i.initial_ms,'incrementMs',i.increment_ms,'colorPreference',i.color_preference,
   'expiresAt',i.expires_at,'matchId',i.match_id,'version',i.version,
   'direct',EXISTS(SELECT 1 FROM games.checkers_challenges WHERE invite_id=i.id))
   ||CASE WHEN pin.pin IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('pin',pin.pin) END
 FROM games.checkers_invites i LEFT JOIN games.friend_pins pin ON pin.game='checkers' AND pin.invite_id=i.id
 WHERE i.id=p_id;
$$;
