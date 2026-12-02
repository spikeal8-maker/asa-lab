-- Server-side source enumeration for a consented, still-active learner.
-- Missing frozen data produce an unsupported row; the materializer must abort.
CREATE FUNCTION public.school_transfer_source_rows(p_request uuid,p_receiver uuid)
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.school_transfer_consents%ROWTYPE;
BEGIN
 SELECT c.* INTO r FROM public.school_transfer_consents c
 JOIN public.classroom_teacher_access(p_receiver,c.destination_classroom_id) dest ON dest.tenant_id=c.destination_tenant_id
 JOIN public.classroom_teacher_access(c.requested_by,c.source_classroom_id) src ON src.tenant_id=c.source_tenant_id
 JOIN public.classroom_student_seats s ON s.id=c.source_seat_id AND s.tenant_id=c.source_tenant_id AND s.classroom_id=c.source_classroom_id
 WHERE c.request_id=p_request AND c.status='accepted' AND c.decided_by=p_receiver AND s.status IN ('issued','active');
 IF NOT FOUND THEN RAISE EXCEPTION 'school transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN QUERY WITH attempts AS (
   SELECT a.* FROM public.learning_attempts a WHERE a.tenant_id=r.source_tenant_id AND a.seat_id=r.source_seat_id
    AND a.classroom_id=r.source_classroom_id AND a.invalidated_at IS NULL
 ), records AS (
   SELECT jsonb_build_object('kind','grade','id',g.id,'value',g.value,'title',c.category,'recordedAt',g.published_at,'revision',g.revision) row_data
    FROM public.classroom_journal_revisions g JOIN public.classroom_journal_columns c ON c.id=g.column_id AND c.tenant_id=g.tenant_id AND c.classroom_id=g.classroom_id
    WHERE g.tenant_id=r.source_tenant_id AND g.seat_id=r.source_seat_id AND g.classroom_id=r.source_classroom_id
   UNION ALL
   SELECT jsonb_build_object('kind','result','id',v.id,'percentageBasisPoints',v.percentage_basis_points,'recordedAt',v.published_at,'title',ver.title)
    FROM attempts a JOIN public.assessment_results v ON v.attempt_id=a.id AND v.tenant_id=a.tenant_id
    JOIN public.learning_activity_versions ver ON ver.id=a.learning_activity_version_id AND ver.tenant_id=a.tenant_id
    WHERE public.learning_quiz_feedback_released_internal(a.id)
   UNION ALL
   SELECT CASE WHEN ver.canonical_kind='essay' AND sub.payload_manifest->>'kind'='essay' AND jsonb_typeof(sub.payload_manifest->'text')='string'
      THEN jsonb_build_object('kind','essay','id',sub.id,'text',sub.payload_manifest->>'text','sha256',sub.payload_digest)
     WHEN ver.canonical_kind='file' AND sub.payload_manifest->>'kind'='file' AND file.id IS NOT NULL AND sub.payload_manifest->'file'=public.learning_file_descriptor(file) AND sub.payload_digest=file.sha256
      THEN jsonb_build_object('kind','file','id',sub.id,'attemptId',a.id,'file',public.learning_file_descriptor(file))
     WHEN project.id IS NOT NULL AND version.id IS NOT NULL THEN jsonb_build_object('kind','project','id',sub.id,'projectId',project.id,'versionId',version.id,'revision',version.version_no,'title',project.title,'moduleKey',project.module_key)
     ELSE jsonb_build_object('kind','unsupported','id',sub.id) END
    FROM attempts a JOIN public.learning_submissions sub ON sub.attempt_id=a.id AND sub.tenant_id=a.tenant_id
    LEFT JOIN public.learning_activity_versions ver ON ver.id=a.learning_activity_version_id AND ver.tenant_id=a.tenant_id
    LEFT JOIN public.projects project ON project.id=sub.project_id AND project.tenant_id=sub.tenant_id AND project.tenant_id=sub.project_tenant_id
    LEFT JOIN public.project_versions version ON version.id=sub.project_version_id AND version.project_id=project.id AND version.tenant_id=project.tenant_id
    LEFT JOIN public.learning_file_versions file ON file.tenant_id=a.tenant_id AND file.attempt_id=a.id AND file.id::text=sub.payload_manifest#>>'{file,id}'
   UNION ALL
   SELECT jsonb_build_object('kind',CASE WHEN draft.revision IS NULL THEN 'unsupported' ELSE 'project' END,'id',p.id,'projectId',p.id,'versionId',NULL,
     'revision',draft.revision,'moduleKey',p.module_key,'title',p.title)
   FROM public.projects p JOIN public.principals owner ON owner.id=p.owner_principal_id AND owner.seat_id=r.source_seat_id
   LEFT JOIN public.project_drafts draft ON draft.project_id=p.id AND draft.tenant_id=p.tenant_id
   WHERE p.tenant_id=r.source_tenant_id AND p.status IN ('active','archived')
 )
 SELECT records.row_data || jsonb_build_object('tenantId',r.source_tenant_id,'classroomId',r.source_classroom_id,'seatId',r.source_seat_id)
 FROM records;
END; $$;
REVOKE ALL ON FUNCTION public.school_transfer_source_rows(uuid,uuid) FROM PUBLIC,asalab_app;
