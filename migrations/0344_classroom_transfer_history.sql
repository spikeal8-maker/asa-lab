CREATE FUNCTION public.classroom_transfer_project(p_account uuid,p_class uuid,p_seat uuid,p_work uuid)
RETURNS TABLE(submission_id uuid,project_id uuid,project_version_id uuid,payload_digest varchar,
 source_revision integer,module_key varchar,document_json jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT sub.id, project.id, version.id, sub.payload_digest,
   (sub.payload_manifest->>'sourceRevision')::int,project.module_key,version.document_json
 FROM public.classroom_teacher_access(p_account,p_class) access
 JOIN public.classroom_student_seats seat ON seat.id=p_seat AND seat.tenant_id=access.tenant_id
 JOIN public.learning_attempts attempt ON attempt.seat_id=seat.id AND attempt.tenant_id=seat.tenant_id
   AND attempt.invalidated_at IS NULL
 JOIN public.classroom_assignments task ON task.id=attempt.classroom_assignment_id AND task.tenant_id=seat.tenant_id
   AND task.classroom_id=attempt.classroom_id
 JOIN public.learning_submissions sub ON sub.attempt_id=attempt.id AND sub.project_id IS NOT NULL
 LEFT JOIN public.classroom_assignment_work w ON w.assignment_id=task.id AND w.project_id=sub.project_id
   AND w.tenant_id=seat.tenant_id AND w.seat_id=seat.id
 JOIN public.projects project ON project.id=sub.project_id AND project.tenant_id=sub.project_tenant_id
 JOIN public.project_versions version ON version.id=sub.project_version_id AND version.project_id=project.id
   AND version.tenant_id=project.tenant_id
 WHERE (p_work=sub.id OR p_work=w.id) AND (p_class=task.classroom_id OR (p_class=seat.classroom_id AND seat.status<>'removed'))
 AND EXISTS (SELECT 1 FROM public.classroom_seat_departures d WHERE d.tenant_id=seat.tenant_id
   AND d.seat_id=seat.id AND d.classroom_id=task.classroom_id AND sub.submitted_at<=d.departed_at)
 ORDER BY sub.submitted_at DESC,sub.id DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.classroom_transfer_project(uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_transfer_project(uuid,uuid,uuid,uuid) TO asalab_app;

-- Only the current teacher can follow the pupil across classes.
-- A former teacher can read records created in their own class.
CREATE FUNCTION public.classroom_transfer_history(p_actor uuid,p_class uuid,p_seat uuid,p_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
WITH allowed AS (
 SELECT DISTINCT d.classroom_id, d.tenant_id FROM public.classroom_seat_departures d
 JOIN public.classroom_student_seats s ON s.id=d.seat_id AND s.tenant_id=d.tenant_id
 JOIN public.principals viewer ON viewer.id=p_actor AND viewer.account_id IS NOT NULL
 JOIN public.classroom_teacher_access(viewer.account_id,p_class) a ON a.tenant_id=d.tenant_id
 WHERE d.seat_id=p_seat AND (d.classroom_id=p_class OR (s.classroom_id=p_class AND s.status<>'removed'))
), records AS (
 SELECT r.id,r.published_at AS occurred,'grade' AS kind,c.category AS title,r.value, a.classroom_id,false AS viewable
 FROM allowed a JOIN public.classroom_journal_revisions r USING(tenant_id,classroom_id)
 JOIN public.classroom_journal_columns c ON c.id=r.column_id WHERE r.seat_id=p_seat
 UNION ALL
 SELECT w.id,COALESCE(w.submitted_at,w.started_at),'work',COALESCE(task.title,lesson.assignment_title,'Практическая работа'),NULL,a.classroom_id,
 EXISTS(SELECT 1 FROM public.learning_attempts attempt JOIN public.learning_submissions sub ON sub.attempt_id=attempt.id
   WHERE attempt.tenant_id=a.tenant_id AND attempt.classroom_id=a.classroom_id AND attempt.seat_id=p_seat
   AND attempt.classroom_assignment_id=assignment.id AND sub.project_id=w.project_id AND sub.project_version_id IS NOT NULL
   AND attempt.invalidated_at IS NULL AND EXISTS (SELECT 1 FROM public.classroom_seat_departures d
     WHERE d.seat_id=p_seat AND d.classroom_id=a.classroom_id AND d.departed_at>=sub.submitted_at))
 FROM allowed a JOIN public.classroom_assignments assignment USING(tenant_id,classroom_id)
 JOIN public.classroom_assignment_work w ON w.assignment_id=assignment.id AND w.tenant_id=a.tenant_id
 LEFT JOIN public.teacher_assignments task ON task.id=assignment.assignment_id
 LEFT JOIN public.classroom_course_run_lessons lesson ON lesson.classroom_assignment_id=assignment.id
 WHERE w.seat_id=p_seat
 UNION ALL
 SELECT sub.id,sub.submitted_at,'work',COALESCE(version.title,'Практическая работа'),NULL,a.classroom_id,true
 FROM allowed a JOIN public.learning_attempts attempt ON attempt.tenant_id=a.tenant_id AND attempt.classroom_id=a.classroom_id
   AND attempt.seat_id=p_seat AND attempt.invalidated_at IS NULL
 JOIN public.classroom_assignments assignment ON assignment.id=attempt.classroom_assignment_id AND assignment.classroom_id=a.classroom_id
 JOIN public.learning_submissions sub ON sub.attempt_id=attempt.id AND sub.project_version_id IS NOT NULL
 LEFT JOIN public.learning_activity_versions version ON version.id=assignment.learning_activity_version_id
 WHERE NOT EXISTS (SELECT 1 FROM public.classroom_assignment_work w WHERE w.assignment_id=assignment.id
   AND w.seat_id=p_seat AND w.project_id=sub.project_id AND w.tenant_id=a.tenant_id)
 AND EXISTS (SELECT 1 FROM public.classroom_seat_departures d WHERE d.seat_id=p_seat
   AND d.classroom_id=a.classroom_id AND d.departed_at>=sub.submitted_at)
 UNION ALL
 SELECT sub.id,sub.submitted_at,version.canonical_kind,version.title,NULL,a.classroom_id,true
 FROM allowed a JOIN public.learning_attempts attempt ON attempt.tenant_id=a.tenant_id
   AND attempt.classroom_id=a.classroom_id AND attempt.seat_id=p_seat AND attempt.invalidated_at IS NULL
 JOIN public.learning_submissions sub ON sub.attempt_id=attempt.id AND sub.tenant_id=attempt.tenant_id
 JOIN public.learning_activity_versions version ON version.id=attempt.learning_activity_version_id AND version.tenant_id=a.tenant_id
 WHERE version.canonical_kind IN ('essay','file') AND sub.payload_manifest->>'kind'=version.canonical_kind
 AND EXISTS (SELECT 1 FROM public.classroom_seat_departures d WHERE d.seat_id=p_seat AND d.classroom_id=a.classroom_id
             AND d.departed_at>=sub.submitted_at)
 UNION ALL
 SELECT result.id,result.published_at,'result',
   COALESCE(version.title,task.title,lesson.assignment_title,quiz.title,'Учебное задание'),
   result.percentage_basis_points,a.classroom_id,false
 FROM allowed a JOIN public.learning_attempts attempt ON attempt.tenant_id=a.tenant_id
   AND attempt.classroom_id=a.classroom_id AND attempt.seat_id=p_seat
 JOIN public.assessment_results result ON result.tenant_id=a.tenant_id AND result.attempt_id=attempt.id
 JOIN public.classroom_assignments assignment ON assignment.id=attempt.classroom_assignment_id
   AND assignment.tenant_id=a.tenant_id AND assignment.classroom_id=a.classroom_id
 LEFT JOIN public.learning_activity_versions version ON version.id=assignment.learning_activity_version_id
 LEFT JOIN public.teacher_assignments task ON task.id=assignment.assignment_id
 LEFT JOIN public.classroom_course_run_lessons lesson ON lesson.classroom_assignment_id=assignment.id
 LEFT JOIN public.quiz_versions quiz ON quiz.id=assignment.quiz_version_id
 WHERE public.learning_quiz_feedback_released_internal(attempt.id)
), page AS (
 SELECT * FROM records ORDER BY occurred DESC,kind,id OFFSET greatest(0,p_offset) LIMIT 31
)
SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(to_jsonb(row_data) ORDER BY occurred DESC,kind,id)
 FROM (SELECT * FROM page ORDER BY occurred DESC,kind,id LIMIT 30) row_data),'[]'::jsonb),
 'nextOffset',CASE WHEN (SELECT count(*) FROM page)>30 THEN p_offset+30 END)
WHERE EXISTS(SELECT 1 FROM allowed) AND p_offset BETWEEN 0 AND 100000;
$$;
REVOKE ALL ON FUNCTION public.classroom_transfer_history(uuid,uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_transfer_history(uuid,uuid,uuid,integer) TO asalab_app;

CREATE FUNCTION public.classroom_departed_students(p_actor uuid,p_class uuid,p_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
WITH access AS (
 SELECT a.tenant_id FROM public.principals p
 CROSS JOIN LATERAL public.classroom_teacher_access(p.account_id,p_class) a
 WHERE p.id=p_actor
), page AS (
 SELECT d.seat_id, (array_agg(d.display_label ORDER BY d.departed_at DESC,d.id DESC))[1] AS display_label, max(d.departed_at) AS departed
 FROM access JOIN public.classroom_seat_departures d USING(tenant_id)
 JOIN public.classroom_student_seats s ON s.id=d.seat_id AND s.tenant_id=d.tenant_id
 WHERE d.classroom_id=p_class AND s.classroom_id<>p_class
 GROUP BY d.seat_id ORDER BY departed DESC,d.seat_id
 OFFSET greatest(0,p_offset) LIMIT 31
)
SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(jsonb_build_object(
 'seatId',seat_id,'label',display_label) ORDER BY departed DESC,seat_id)
 FROM (SELECT * FROM page ORDER BY departed DESC,seat_id LIMIT 30) visible),'[]'::jsonb),
 'nextOffset',CASE WHEN (SELECT count(*) FROM page)>30 THEN p_offset+30 END)
WHERE EXISTS(SELECT 1 FROM access);
$$;
REVOKE ALL ON FUNCTION public.classroom_departed_students(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_departed_students(uuid,uuid,integer) TO asalab_app;

-- Downloads and the inline text reader resolve the same immutable submission.
CREATE FUNCTION public.classroom_transfer_answer(p_account uuid,p_class uuid,p_seat uuid,p_submission uuid)
RETURNS TABLE(tenant_id uuid,attempt_id uuid,response_text text,file_descriptor jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE authorized_tenant uuid;
BEGIN
 SELECT access.tenant_id INTO authorized_tenant FROM public.classroom_teacher_access(p_account,p_class) access;
 IF authorized_tenant IS NULL THEN RETURN; END IF;
 PERFORM set_config('app.tenant_id',authorized_tenant::text,true);
 RETURN QUERY SELECT attempt.tenant_id,attempt.id,CASE WHEN version.canonical_kind='essay' THEN sub.payload_manifest->>'text' END,
   CASE WHEN version.canonical_kind='file' THEN public.learning_file_descriptor(file) END
 FROM public.classroom_student_seats seat
 JOIN public.learning_attempts attempt ON attempt.seat_id=seat.id AND attempt.tenant_id=seat.tenant_id AND attempt.invalidated_at IS NULL
 JOIN public.learning_submissions sub ON sub.attempt_id=attempt.id AND sub.tenant_id=attempt.tenant_id AND sub.id=p_submission
 JOIN public.activity_participations part ON part.id=attempt.activity_participation_id AND part.tenant_id=attempt.tenant_id
   AND part.learner_identity_id=attempt.learner_identity_id
 JOIN public.activity_runs run ON run.id=part.activity_run_id AND run.tenant_id=attempt.tenant_id AND run.classroom_id=attempt.classroom_id
   AND run.learning_activity_version_id=attempt.learning_activity_version_id
 JOIN public.learning_activity_versions version ON version.id=run.learning_activity_version_id AND version.tenant_id=run.tenant_id AND version.module_key IS NULL
 LEFT JOIN public.learning_file_versions file ON version.canonical_kind='file' AND file.tenant_id=attempt.tenant_id
   AND file.attempt_id=attempt.id AND file.id::text=sub.payload_manifest#>>'{file,id}'
 WHERE seat.id=p_seat AND seat.tenant_id=authorized_tenant
 AND (attempt.classroom_id=p_class OR (seat.classroom_id=p_class AND seat.status<>'removed'))
 AND EXISTS (SELECT 1 FROM public.classroom_seat_departures d WHERE d.tenant_id=seat.tenant_id AND d.seat_id=p_seat
   AND d.classroom_id=attempt.classroom_id AND d.departed_at>=sub.submitted_at)
 AND sub.payload_manifest->>'kind'=version.canonical_kind AND (
   (version.canonical_kind='essay' AND jsonb_typeof(sub.payload_manifest->'text')='string'
    AND sub.payload_digest=encode(pg_catalog.sha256(convert_to(sub.payload_manifest->>'text','UTF8')),'hex'))
   OR (version.canonical_kind='file' AND sub.payload_manifest->'file'=public.learning_file_descriptor(file) AND sub.payload_digest=file.sha256));
END;
$$;
REVOKE ALL ON FUNCTION public.classroom_transfer_answer(uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_transfer_answer(uuid,uuid,uuid,uuid) TO asalab_app;
