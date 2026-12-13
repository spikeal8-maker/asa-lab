-- No cleanup on upgrade. Only the explicit, confirmed support action below
-- may clear personal fields. Active and suspended identities still require both.
ALTER TABLE public.accounts
 ADD CONSTRAINT accounts_live_profile_required CHECK(status='closed' OR (birth_date IS NOT NULL AND country IS NOT NULL)),
 ALTER COLUMN birth_date DROP NOT NULL,
 ALTER COLUMN country DROP NOT NULL;

CREATE FUNCTION public.crm_account_erase(p_actor uuid,p_target uuid,p_session text,p_version text,p_confirm text,p_reason text,p_request text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_owner uuid; v_threads integer;
BEGIN
 -- Same session, admin role, self/privileged account guards, CAS, login,
 -- organization/class duties and recovery revocation as ordinary closure.
 PERFORM public.crm_account_access(p_actor,p_target,p_session,'close',p_version,p_confirm,NULL,p_reason,p_request);
 SELECT id INTO STRICT v_owner FROM public.principals WHERE kind='account' AND account_id=p_target;
 PERFORM 1 FROM public.ai_assistant_threads WHERE owner_principal_id=v_owner ORDER BY id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.ai_assistant_threads WHERE owner_principal_id=v_owner AND busy_until>clock_timestamp()) THEN
   RAISE EXCEPTION 'CRM_GENERATION_ACTIVE' USING ERRCODE='P0350';
 END IF;
 -- Use the chat deletion triggers for files, search and queued image cleanup.
 -- Never traverse a seat link. Leave audit, usage and learning records intact.
 DELETE FROM public.ai_assistant_threads WHERE owner_principal_id=v_owner AND account_id=p_target;
 GET DIAGNOSTICS v_threads=ROW_COUNT;
 UPDATE public.profiles SET username='closed_'||replace(gen_random_uuid()::text,'-',''),
   display_name='Удалённый пользователь',bio='',avatar_data_url=NULL,time_zone=NULL,
   presentation=DEFAULT,visibility='private',updated_at=clock_timestamp() WHERE account_id=p_target;
 UPDATE public.accounts SET birth_date=NULL,country=NULL WHERE id=p_target AND status='closed';
 UPDATE public.users u SET display_name='Удалённый пользователь' FROM public.legacy_user_account_links l
   WHERE l.account_id=p_target AND l.user_id=u.id AND l.tenant_id=u.tenant_id;
 UPDATE public.account_external_identities SET username=NULL,display_name=NULL,
   revoked_at=coalesce(revoked_at,clock_timestamp()),revoked_by_principal_id=coalesce(revoked_by_principal_id,p_actor)
   WHERE account_id=p_target;
 PERFORM public.crm_audit(p_actor,'account',p_target,NULL,'crm.account.erase',trim(p_reason),p_request,NULL,
   jsonb_build_object('status','closed','threadsRemoved',v_threads));
 RETURN jsonb_build_object('action','erase','expiresAt',NULL);
END
$$;
REVOKE ALL ON FUNCTION public.crm_account_erase(uuid,uuid,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_account_erase(uuid,uuid,text,text,text,text,text) TO asalab_app;
