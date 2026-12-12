-- Platform support. A closed identity retains its history and may not be reopened by a status toggle.
CREATE TABLE public.crm_account_recovery (
  token_digest varchar(64) PRIMARY KEY CHECK(token_digest ~ '^[0-9a-f]{64}$'),
  target uuid NOT NULL REFERENCES public.accounts(id),
  issuer uuid NOT NULL REFERENCES public.principals(id),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz
);
CREATE UNIQUE INDEX crm_account_recovery_active ON public.crm_account_recovery(target) WHERE ended_at IS NULL;
CREATE INDEX crm_account_recovery_issues ON public.crm_account_recovery(issuer,issued_at);
ALTER TABLE public.crm_account_recovery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_account_recovery FROM PUBLIC,asalab_app;

CREATE FUNCTION public.crm_end_sessions(p_target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE public.session_refresh_tokens t SET revoked_at=clock_timestamp()
 FROM public.session_refresh_families f JOIN public.sessions_v2 s ON s.id=f.session_id
 JOIN public.principals p ON p.id=s.principal_id
 WHERE t.family_id=f.id AND p.account_id=p_target AND t.revoked_at IS NULL;
 UPDATE public.session_refresh_families f SET revoked_at=clock_timestamp()
 FROM public.sessions_v2 s JOIN public.principals p ON p.id=s.principal_id
 WHERE f.session_id=s.id AND p.account_id=p_target AND f.revoked_at IS NULL;
 UPDATE public.sessions_v2 s SET revoked_at=clock_timestamp() FROM public.principals p
 WHERE s.principal_id=p.id AND p.account_id=p_target AND s.revoked_at IS NULL;
 UPDATE public.sessions s SET revoked_at=clock_timestamp() FROM public.legacy_user_account_links l
 WHERE l.account_id=p_target AND s.tenant_id=l.tenant_id AND s.user_id=l.user_id AND s.revoked_at IS NULL;
 UPDATE public.auth_provider_pairings SET invalidated_at=clock_timestamp()
 WHERE requested_account_id=p_target AND invalidated_at IS NULL AND consumed_at IS NULL;
 UPDATE public.account_email_intents SET state='cancelled' WHERE account_id=p_target AND state IN('sending','sent');
END $$;

CREATE FUNCTION public.crm_invalidate_recovery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.email IS DISTINCT FROM NEW.email OR OLD.password_hash IS DISTINCT FROM NEW.password_hash OR OLD.status<>NEW.status THEN
   UPDATE public.crm_account_recovery SET ended_at=clock_timestamp() WHERE target=NEW.id AND ended_at IS NULL;
 END IF;
 IF NEW.status='suspended' AND OLD.status IS DISTINCT FROM NEW.status THEN
   PERFORM public.crm_end_sessions(NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER crm_changed_account AFTER UPDATE OF email,password_hash,status ON public.accounts
 FOR EACH ROW EXECUTE FUNCTION public.crm_invalidate_recovery();

CREATE FUNCTION public.crm_support_allowed(p_actor uuid,p_target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT public.admin_authorized_role(p_actor,'platform',NULL) IS NOT DISTINCT FROM 'platform_admin'
 AND EXISTS(SELECT 1 FROM public.principals p JOIN public.accounts a ON a.id=p.account_id
            WHERE p.id=p_actor AND a.id<>p_target AND a.status='active')
 AND NOT EXISTS(SELECT 1 FROM public.capability_grants WHERE account_id=p_target AND capability='platform_admin' AND state='verified')
$$;
CREATE FUNCTION public.crm_account_access(p_actor uuid,p_target uuid,p_session text,p_action text,p_version text,p_confirm text,p_digest text,p_reason text,p_request text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_account public.accounts; v_until timestamptz; v_version text;
BEGIN
 PERFORM pg_advisory_xact_lock(68174329,247);
 IF public.crm_support_allowed(p_actor,p_target) IS NOT TRUE OR NOT EXISTS(
  SELECT 1 FROM public.sessions_v2 WHERE principal_id=p_actor AND token_hash=p_session AND expires_at>clock_timestamp() AND revoked_at IS NULL
 ) THEN RAISE EXCEPTION 'CRM_DENIED' USING ERRCODE='42501'; END IF;
 IF p_action IS NULL OR p_action NOT IN('issue','cancel','close') OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 3 AND 500
 OR p_request IS NULL OR length(p_request) NOT BETWEEN 1 AND 128 THEN RAISE EXCEPTION 'Invalid support operation' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_account FROM public.accounts WHERE id=p_target FOR UPDATE;
 IF NOT FOUND OR v_account.status='closed' THEN RAISE EXCEPTION 'Account unavailable' USING ERRCODE='40001'; END IF;
 SELECT encode(public.digest(convert_to(public.crm_profile_value('account',p_target)::text,'UTF8'),'sha256'),'hex') INTO v_version;
 IF p_version IS DISTINCT FROM v_version THEN RAISE EXCEPTION 'Account changed' USING ERRCODE='40001'; END IF;
 UPDATE public.crm_account_recovery SET ended_at=clock_timestamp() WHERE target=p_target AND ended_at IS NULL;
 IF p_action='issue' THEN
   IF v_account.status<>'active' OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Account unavailable' USING ERRCODE='22023'; END IF;
   IF (SELECT count(*) FROM public.crm_account_recovery WHERE issued_at>clock_timestamp()-interval '1 hour' AND issuer=p_actor)>=30
   THEN RAISE EXCEPTION 'CRM_LIMIT' USING ERRCODE='54000'; END IF;
   v_until:=clock_timestamp()+interval '15 minutes';
   INSERT INTO public.crm_account_recovery(token_digest,target,issuer,expires_at) VALUES(p_digest,p_target,p_actor,v_until);
 ELSIF p_action='close' THEN
   IF p_confirm IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE account_id=p_target AND username=p_confirm)
   THEN RAISE EXCEPTION 'Account confirmation required' USING ERRCODE='22023'; END IF;
   -- No implicit transfer of a class or the last responsible organization administrator.
   PERFORM 1 FROM public.workspaces w JOIN public.workspace_memberships m ON m.workspace_id=w.id
     WHERE w.kind='organization' AND m.account_id=p_target ORDER BY w.id FOR UPDATE OF w;
   IF EXISTS(SELECT 1 FROM public.classroom_memberships m JOIN public.classrooms c ON c.id=m.classroom_id
      WHERE m.account_id=p_target AND m.member_role='owner' AND c.status='active')
   OR EXISTS(SELECT 1 FROM public.workspace_memberships m JOIN public.workspaces w ON w.id=m.workspace_id
      WHERE m.account_id=p_target AND w.kind='organization' AND m.role IN('owner','school_admin') AND m.state='active'
       AND NOT EXISTS(SELECT 1 FROM public.workspace_memberships n JOIN public.accounts a ON a.id=n.account_id
          WHERE n.workspace_id=m.workspace_id AND n.state='active' AND a.status='active' AND n.account_id<>p_target
            AND (n.role='owner' OR (m.role='school_admin' AND n.role='school_admin'))))
   THEN RAISE EXCEPTION 'CRM_RESPONSIBILITY' USING ERRCODE='P0345'; END IF;
   PERFORM public.crm_end_sessions(p_target);
   UPDATE public.accounts SET status='closed',email=NULL,password_hash=NULL,password_configured=false,email_verification_state='unverified' WHERE id=p_target;
   UPDATE public.users u SET email=NULL,password_hash=NULL FROM public.legacy_user_account_links l
      WHERE l.account_id=p_target AND l.tenant_id=u.tenant_id AND l.user_id=u.id;
   UPDATE public.profiles SET visibility='private',updated_at=clock_timestamp() WHERE account_id=p_target;
 END IF;
 PERFORM public.crm_audit(p_actor,'account',p_target,NULL,'crm.account.'||p_action,trim(p_reason),p_request,
   jsonb_build_object('status',v_account.status),jsonb_build_object('status',CASE WHEN p_action='close' THEN 'closed' ELSE v_account.status END,'expiresAt',v_until));
 RETURN jsonb_build_object('action',p_action,'expiresAt',v_until);
END $$;

CREATE FUNCTION public.crm_recover_password(p_digest text,p_hash text,p_request text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_target uuid; v_issuer uuid;
BEGIN
 IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_hash IS NULL OR length(p_hash) NOT BETWEEN 32 AND 512 OR p_request IS NULL THEN RETURN false; END IF;
 SELECT target INTO v_target FROM public.crm_account_recovery WHERE token_digest=p_digest AND ended_at IS NULL AND expires_at>clock_timestamp();
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(68174329,247);
 PERFORM 1 FROM public.accounts WHERE id=v_target AND status='active' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT issuer INTO v_issuer FROM public.crm_account_recovery WHERE token_digest=p_digest AND target=v_target AND ended_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE;
 IF NOT FOUND OR public.crm_support_allowed(v_issuer,v_target) IS NOT TRUE THEN RETURN false; END IF;
 UPDATE public.crm_account_recovery SET ended_at=clock_timestamp() WHERE token_digest=p_digest;
 UPDATE public.accounts SET password_hash=p_hash,password_configured=true WHERE id=v_target;
 UPDATE public.users u SET password_hash=NULL FROM public.legacy_user_account_links l
    WHERE l.account_id=v_target AND u.tenant_id=l.tenant_id AND u.id=l.user_id;
 PERFORM public.crm_end_sessions(v_target);
 PERFORM public.crm_audit(v_issuer,'account',v_target,NULL,'crm.account.recovery.redeemed','Одноразовая ссылка использована получателем',p_request,NULL,jsonb_build_object('sessionsRevoked',true));
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.crm_invalidate_recovery(),public.crm_end_sessions(uuid),public.crm_support_allowed(uuid,uuid) FROM PUBLIC,asalab_app;
REVOKE ALL ON FUNCTION public.crm_account_access(uuid,uuid,text,text,text,text,text,text,text),public.crm_recover_password(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_account_access(uuid,uuid,text,text,text,text,text,text,text),public.crm_recover_password(text,text,text) TO asalab_app;
