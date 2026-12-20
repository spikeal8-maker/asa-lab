-- Direct reading can also carry an immutable rich manual and its protected media.
-- Both entry points share the same receipt lock, digest and transaction.
CREATE FUNCTION public.issue_study_material(
 p_actor uuid,p_tenant uuid,p_class uuid,p_title varchar,p_text text,p_seats uuid[],
 p_due timestamptz,p_zone varchar,p_key varchar,p_version uuid
) RETURNS TABLE(result_code varchar,course_id uuid,run_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_digest text; v_receipt public.study_material_receipts%ROWTYPE; v_course record;
 v_publish record; v_assign record; v_section uuid; v_lesson uuid; v_error varchar;
 v_request varchar := 'study:' || p_key;
 v_blocks jsonb; v_payload jsonb;
BEGIN
 IF NOT public.learning_author_can_use_tenant(p_actor,p_tenant) OR NOT EXISTS(
   SELECT 1 FROM public.classroom_memberships m JOIN public.principals p ON p.account_id=m.account_id
   WHERE p.id=p_actor AND m.classroom_id=p_class AND m.member_role IN ('owner','co_teacher')
 ) THEN RETURN QUERY SELECT 'forbidden'::varchar,NULL::uuid,NULL::uuid; RETURN; END IF;
 IF coalesce(p_key,'') !~ '^[A-Za-z0-9._:-]{8,64}$'
    OR length(trim(coalesce(p_title,''))) NOT BETWEEN 1 AND 160
    OR (p_version IS NULL AND length(trim(coalesce(p_text,''))) NOT BETWEEN 1 AND 6000)
    OR (p_version IS NOT NULL AND coalesce(trim(p_text),'')<>'')
    OR (p_seats IS NOT NULL AND cardinality(p_seats) NOT BETWEEN 1 AND 500) THEN
    RETURN QUERY SELECT 'invalid_request'::varchar,NULL::uuid,NULL::uuid; RETURN;
 END IF;
 -- Keep the legacy digest for text receipts. A pin is a different payload
 -- even when the version title, audience and time have not changed.
 v_payload:=jsonb_build_array(p_tenant,p_class,p_title,CASE WHEN p_version IS NULL THEN p_text END,
    p_seats,extract(epoch FROM p_due),p_zone);
 IF p_version IS NOT NULL THEN
   v_payload:=v_payload || jsonb_build_array(p_version);
 END IF;
 v_digest:=public.learning_activity_snapshot_digest(v_payload);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||v_request,1109));
 SELECT * INTO v_receipt FROM public.study_material_receipts s
   WHERE s.actor=p_actor AND s.request_key=p_key;
 IF FOUND THEN
   IF v_receipt.payload_digest<>v_digest THEN
     RETURN QUERY SELECT 'request_conflict'::varchar,NULL::uuid,NULL::uuid;
   ELSE RETURN QUERY SELECT 'ok'::varchar,v_receipt.course_id,v_receipt.run_id; END IF;
   RETURN;
 END IF;
 IF p_version IS NULL THEN
   v_blocks:=jsonb_build_array(jsonb_build_object('type','paragraph','id','reading','text',p_text));
 ELSE
   v_blocks:=jsonb_build_array(jsonb_build_object(
     'type','manual-material','id','reading','learningActivityVersionId',p_version));
   -- A delivery may use only the author's own private publication. Keep the
   -- course pin guard authoritative for kind, tenant and canonical snapshot.
   PERFORM 1 FROM public.learning_activity_versions version
     JOIN public.learning_activities activity ON activity.id=version.activity_id
      AND activity.tenant_id=version.tenant_id
     WHERE version.id=p_version AND version.tenant_id=p_tenant
      AND activity.owner_principal_id=p_actor AND activity.visibility_policy='private'
      AND activity.source_teacher_assignment_id IS NULL AND activity.archived_at IS NULL
      AND jsonb_array_length(version.blocks)>0
     FOR SHARE OF activity;
   IF NOT FOUND OR NOT public.course_manual_material_blocks_authorized(p_actor,p_tenant,v_blocks) THEN
     RETURN QUERY SELECT 'material_unavailable'::varchar,NULL::uuid,NULL::uuid; RETURN;
   END IF;
 END IF;
 BEGIN
   SELECT * INTO v_course FROM public.course_save_v2(p_actor,p_tenant,NULL,p_title,NULL,NULL,'private',NULL,
     'study:'||gen_random_uuid()::text);
   v_error:=v_course.result_code;
   IF v_course.id IS NULL THEN RAISE SQLSTATE 'P0370'; END IF;
   SELECT s.id INTO v_section FROM public.course_sections s
     WHERE s.course_id=v_course.id ORDER BY s.position,s.id LIMIT 1;
   v_lesson:=public.course_lesson_save_v3(p_actor,v_course.id,v_section,NULL,p_title,NULL,
     v_blocks,'material',NULL,NULL,NULL);
   IF v_lesson IS NULL THEN v_error:='invalid_lesson'; RAISE SQLSTATE 'P0370'; END IF;
   SELECT * INTO v_publish FROM public.course_publish_v4(p_actor,v_course.id,
     public.course_draft_revision(p_actor,v_course.id),v_request);
   v_error:=v_publish.result_code;
   IF v_publish.version_id IS NULL THEN RAISE SQLSTATE 'P0370'; END IF;
   SELECT * INTO v_assign FROM public.classroom_course_run_assign_v4(
     p_actor,p_class,v_course.id,p_due,v_publish.version_number,
     (CASE WHEN p_seats IS NULL THEN 'whole_class' ELSE 'named_learners' END)::varchar,
     coalesce(p_seats,ARRAY[]::uuid[]),v_request,p_zone);
   v_error:=v_assign.result_code;
   IF v_assign.run_id IS NULL THEN RAISE SQLSTATE 'P0370'; END IF;
   INSERT INTO public.study_material_receipts VALUES(p_actor,p_key,v_digest,v_course.id,v_assign.run_id);
   RETURN QUERY SELECT 'ok'::varchar,v_course.id,v_assign.run_id;
 EXCEPTION WHEN SQLSTATE 'P0370' THEN
   RETURN QUERY SELECT v_error,NULL::uuid,NULL::uuid;
 END;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_study_material(uuid,uuid,uuid,varchar,text,uuid[],timestamptz,varchar,varchar,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.issue_study_material(uuid,uuid,uuid,varchar,text,uuid[],timestamptz,varchar,varchar,uuid) TO asalab_app;

-- Existing clients can retry a nine-argument request during a rolling upgrade.
CREATE OR REPLACE FUNCTION public.issue_study_material(
 p_actor uuid,p_tenant uuid,p_class uuid,p_title varchar,p_text text,p_seats uuid[],
 p_due timestamptz,p_zone varchar,p_key varchar
) RETURNS TABLE(result_code varchar,course_id uuid,run_id uuid)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT * FROM public.issue_study_material(
   p_actor,p_tenant,p_class,p_title,p_text,p_seats,p_due,p_zone,p_key,NULL::uuid);
$$;
