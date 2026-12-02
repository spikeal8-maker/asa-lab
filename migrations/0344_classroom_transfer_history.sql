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
 SELECT r.id,r.published_at AS occurred,'grade' AS kind,c.category AS title,r.value, a.classroom_id
 FROM allowed a JOIN public.classroom_journal_revisions r USING(tenant_id,classroom_id)
 JOIN public.classroom_journal_columns c ON c.id=r.column_id WHERE r.seat_id=p_seat
 UNION ALL
 SELECT w.id,COALESCE(w.submitted_at,w.started_at),'work',COALESCE(task.title,lesson.assignment_title,'Практическая работа'),NULL,a.classroom_id
 FROM allowed a JOIN public.classroom_assignments assignment USING(tenant_id,classroom_id)
 JOIN public.classroom_assignment_work w ON w.assignment_id=assignment.id AND w.tenant_id=a.tenant_id
 LEFT JOIN public.teacher_assignments task ON task.id=assignment.assignment_id
 LEFT JOIN public.classroom_course_run_lessons lesson ON lesson.classroom_assignment_id=assignment.id
 WHERE w.seat_id=p_seat
 UNION ALL
 SELECT result.id,result.published_at,'result',
   COALESCE(version.title,task.title,lesson.assignment_title,quiz.title,'Учебное задание'),
   result.percentage_basis_points,a.classroom_id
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
