-- Teacher-only read model. Keep the published course snapshot and all existing
-- attempts intact. An issued seat belongs to the audience even before first login.
CREATE FUNCTION public.learning_teacher_course_progress(p_account uuid, p_class uuid)
RETURNS TABLE (
    lesson_id uuid, audience_count integer, read_count integer,
    learners_started integer, learners_submitted integer, practices jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
WITH courses AS MATERIALIZED (
    SELECT course.id, course.tenant_id, course.creation_request_id, classroom.school_id
      FROM public.classroom_course_runs course
      JOIN public.classrooms classroom ON classroom.id = course.classroom_id
       AND classroom.tenant_id = course.tenant_id
     WHERE course.classroom_id = p_class
       AND EXISTS (
           SELECT 1 FROM public.classroom_memberships m
            WHERE m.classroom_id = p_class AND m.tenant_id = course.tenant_id
              AND m.account_id = p_account AND m.member_role IN ('owner','co_teacher')
       )
), audience AS MATERIALIZED (
    SELECT DISTINCT course.id AS course_id, seat.id AS seat_id
      FROM courses course
      JOIN public.classroom_student_seats seat
        ON seat.classroom_id = p_class AND seat.tenant_id = course.tenant_id
       AND seat.status IN ('issued','active','suspended')
     WHERE course.creation_request_id IS NULL OR EXISTS (
        SELECT 1 FROM public.course_enrollments enrollment
        JOIN public.learner_identity_links link
          ON link.tenant_id = enrollment.tenant_id AND link.school_id = enrollment.school_id
         AND link.learner_identity_id = enrollment.learner_identity_id
         AND link.link_kind = 'student_seat' AND link.seat_id = seat.id
         AND link.status = 'active' AND link.disabled_at IS NULL
        JOIN public.learner_identities learner
          ON learner.id = link.learner_identity_id AND learner.tenant_id = link.tenant_id
         AND learner.school_id = link.school_id AND learner.state = 'active'
       WHERE enrollment.course_run_id = course.id AND enrollment.tenant_id = course.tenant_id
         AND enrollment.school_id = course.school_id AND enrollment.status IN ('assigned','active')
     )
), lessons AS MATERIALIZED (
    SELECT lesson.id, lesson.run_id, lesson.tenant_id, lesson.blocks, lesson.classroom_assignment_id
      FROM courses course JOIN public.classroom_course_run_lessons lesson
        ON lesson.run_id = course.id AND lesson.tenant_id = course.tenant_id
), handouts AS MATERIALIZED (
    -- A shared historical handout cannot select one student's exact work by
    -- (assignment, seat). Do not advertise a link to an arbitrary sibling.
    SELECT lesson.run_id, lesson.id AS lesson_id, lesson.tenant_id,
           runtime.id AS activity_id, runtime.source_course_block_id AS block_id,
           version.id AS version_id, version.title, version.canonical_kind, version.module_key,
           handout.id AS assignment_id, block.position,
           NOT EXISTS (SELECT 1 FROM public.activity_runs sibling
                        WHERE sibling.source_classroom_assignment_id = handout.id
                          AND sibling.id <> runtime.id) AS unambiguous
      FROM lessons lesson
      JOIN LATERAL jsonb_array_elements(lesson.blocks) WITH ORDINALITY AS block(value,position)
        ON block.value ->> 'type' = 'activity' AND block.value -> 'hidden' IS DISTINCT FROM 'true'::jsonb
      JOIN public.activity_runs runtime
        ON runtime.tenant_id = lesson.tenant_id AND runtime.classroom_id = p_class
       AND runtime.source_kind = 'course' AND runtime.source_course_run_id = lesson.run_id
       AND runtime.source_course_lesson_id = lesson.id
       AND runtime.source_course_block_id = block.value ->> 'id'
       AND runtime.learning_activity_version_id::text = block.value ->> 'learningActivityVersionId'
      JOIN public.learning_activity_versions version
        ON version.tenant_id = runtime.tenant_id AND version.id = runtime.learning_activity_version_id
      JOIN public.classroom_assignments handout
        ON handout.id = runtime.source_classroom_assignment_id AND handout.classroom_id = p_class
       AND handout.tenant_id = lesson.tenant_id AND handout.course_run_id = lesson.run_id
), assignments AS (
    SELECT run_id, tenant_id, assignment_id, activity_id, unambiguous FROM handouts
    UNION ALL
    SELECT lesson.run_id, lesson.tenant_id, assignment.id, NULL::uuid, true
      FROM lessons lesson JOIN public.classroom_assignments assignment
        ON assignment.id = lesson.classroom_assignment_id AND assignment.classroom_id = p_class
       AND assignment.tenant_id = lesson.tenant_id
), evidence AS MATERIALIZED (
    SELECT a.run_id, a.activity_id, audience.seat_id,
           bool_or(submission.id IS NOT NULL OR (a.activity_id IS NULL
             AND attempt.id IS NULL AND work.submitted_at IS NOT NULL)) AS submitted
      FROM assignments a
      JOIN audience ON audience.course_id = a.run_id
      LEFT JOIN public.classroom_assignment_work work
        ON a.unambiguous AND work.tenant_id = a.tenant_id AND work.assignment_id = a.assignment_id
       AND work.seat_id = audience.seat_id
      LEFT JOIN public.learning_attempts attempt
        ON attempt.classroom_assignment_id = a.assignment_id AND attempt.tenant_id = a.tenant_id
       AND attempt.seat_id = audience.seat_id AND (a.activity_id IS NULL OR EXISTS (
          SELECT 1 FROM public.activity_participations part
           WHERE part.id = attempt.activity_participation_id AND part.tenant_id = a.tenant_id
             AND part.activity_run_id = a.activity_id
       ))
      LEFT JOIN public.learning_submissions submission ON submission.attempt_id = attempt.id
     WHERE work.project_id IS NOT NULL OR attempt.id IS NOT NULL
     GROUP BY a.run_id, a.activity_id, audience.seat_id
), material AS MATERIALIZED (
    SELECT lesson.id, lesson.run_id, audience.seat_id
      FROM lessons lesson JOIN audience ON audience.course_id = lesson.run_id
      JOIN public.classroom_course_lesson_progress progress
        ON progress.tenant_id = lesson.tenant_id AND progress.run_id = lesson.run_id
       AND progress.lesson_id = lesson.id AND progress.seat_id = audience.seat_id
       AND progress.completed_at IS NOT NULL
), totals AS (
    SELECT run_id, count(DISTINCT seat_id)::integer AS started,
           (count(DISTINCT seat_id) FILTER (WHERE submitted))::integer AS submitted
      FROM (SELECT run_id, seat_id, submitted FROM evidence
            UNION ALL SELECT run_id, seat_id, false FROM material) events
     GROUP BY run_id
)
SELECT lesson.id,
       (SELECT count(*)::integer FROM audience WHERE audience.course_id = lesson.run_id),
       (SELECT count(*)::integer FROM material WHERE material.id = lesson.id),
       COALESCE(totals.started,0), COALESCE(totals.submitted,0),
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'blockId', h.block_id, 'learningActivityVersionId', h.version_id,
           'classroomAssignmentId', CASE WHEN h.unambiguous THEN h.assignment_id END,
           'title', h.title, 'kind', h.canonical_kind, 'moduleKey', h.module_key,
           'startedCount', (SELECT count(*) FROM evidence e WHERE e.activity_id = h.activity_id),
           'submittedCount', (SELECT count(*) FROM evidence e WHERE e.activity_id = h.activity_id AND e.submitted)
       ) ORDER BY h.position) FROM handouts h WHERE h.lesson_id = lesson.id), '[]'::jsonb)
  FROM lessons lesson LEFT JOIN totals ON totals.run_id = lesson.run_id;
$$;
REVOKE ALL ON FUNCTION public.learning_teacher_course_progress(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_teacher_course_progress(uuid,uuid) TO asalab_app;

-- Include embedded handouts in the same journal filter as standalone course lessons.
CREATE OR REPLACE FUNCTION public.learning_gradebook_course_columns(p_account uuid,p_class uuid)
RETURNS TABLE(assignment_id uuid,course_run_id uuid,course_title varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT assignment.id,course.id,course.title
   FROM public.classroom_course_runs course
   JOIN public.classroom_assignments assignment
     ON assignment.tenant_id = course.tenant_id AND assignment.classroom_id = course.classroom_id
    AND (assignment.course_run_id = course.id OR (assignment.course_run_id IS NULL AND EXISTS (
         SELECT 1 FROM public.classroom_course_run_lessons lesson WHERE lesson.run_id = course.id
           AND lesson.tenant_id = course.tenant_id AND lesson.classroom_assignment_id = assignment.id)))
  WHERE course.classroom_id = p_class
    AND EXISTS (SELECT 1 FROM public.classroom_memberships m
                 WHERE m.classroom_id = p_class AND m.account_id = p_account
                   AND m.tenant_id = course.tenant_id AND m.member_role IN ('owner','co_teacher'));
$$;
REVOKE ALL ON FUNCTION public.learning_gradebook_course_columns(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_gradebook_course_columns(uuid,uuid) TO asalab_app;
