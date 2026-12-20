-- Personal reading of a published course. This is not a classroom enrolment,
-- assessment attempt, proof of viewing time or a grade. Keep older editions on switch.
CREATE TABLE public.knowledge_readings (
  principal_id uuid NOT NULL REFERENCES public.principals(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  course_id uuid NOT NULL,
  version_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  last_lesson_id uuid,
  read_lesson_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id,course_id,version_id),
  FOREIGN KEY (tenant_id,course_id,version_id)
    REFERENCES public.course_versions(tenant_id,course_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX knowledge_readings_active
  ON public.knowledge_readings(principal_id,course_id) WHERE active;
ALTER TABLE public.knowledge_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_readings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.knowledge_readings FROM PUBLIC,asalab_app;

-- shared_catalogue also includes teacher shares and, in earlier versions, archived courses.
CREATE FUNCTION public.knowledge_visible(p_course uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM public.courses c
     WHERE c.id=p_course AND c.owner_principal_id<>p_actor
       AND c.visibility='public' AND c.archived_at IS NULL
       AND public.content_is_visible('course',c.id,c.visibility,c.owner_principal_id,
                                     c.tenant_id,p_actor,NULL,NULL)
  );
$$;
REVOKE ALL ON FUNCTION public.knowledge_visible(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_visible(uuid,uuid) TO asalab_app;

-- Return only reader-visible sections, lessons and blocks, including for legacy
-- snapshots. Do not use flattened legacy text if blocks were present: it may
-- still contain text from a hidden block. Never project the assignment payload.
CREATE FUNCTION public.knowledge_outline(p_outline jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('sections', COALESCE(jsonb_agg(
    jsonb_build_object('sourceSectionId',s->'sourceSectionId','title',s->'title',
      'summary',s->'summary','position',s->'position','lessons', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'sourceLessonId',l->'sourceLessonId','title',l->'title','summary',l->'summary',
          'position',l->'position','kind',l->'kind','estimatedMinutes',l->'estimatedMinutes',
          'learningActivityVersionId',COALESCE(l->>'learningActivityVersionId',
                                              l->'assignment'->>'learningActivityVersionId'),
          'content',CASE WHEN COALESCE(l->'blocks','[]') IN ('[]'::jsonb,'null'::jsonb) THEN l->'content' END,
          'blocks',COALESCE((
            SELECT jsonb_agg(b ORDER BY block_no)
              FROM jsonb_array_elements(NULLIF(l->'blocks','null')) WITH ORDINALITY blocks(b,block_no)
             WHERE b->>'hidden' IS DISTINCT FROM 'true'
          ),'[]'::jsonb)
        ) ORDER BY lesson_no)
        FROM jsonb_array_elements(s->'lessons') WITH ORDINALITY lessons(l,lesson_no)
        WHERE l->>'hidden' IS DISTINCT FROM 'true'
      ),'[]'::jsonb)
    ) ORDER BY section_no
  ),'[]'::jsonb))
  FROM jsonb_array_elements(p_outline->'sections') WITH ORDINALITY sections(s,section_no)
  WHERE s->>'hidden' IS DISTINCT FROM 'true';
$$;
REVOKE ALL ON FUNCTION public.knowledge_outline(jsonb) FROM PUBLIC,asalab_app;

-- This internal reader accepts only an outline derived by knowledge_outline.
-- Match the published author's exact immutable versions. Quiz configuration,
-- answers, rubrics, policies, drafts and project documents are deliberately absent.
CREATE FUNCTION public.knowledge_pins(p_course uuid,p_outline jsonb)
RETURNS TABLE(version_id uuid,version_number integer,title varchar,instructions varchar,
              goal varchar,blocks jsonb,module_key varchar,sample_hash varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH lessons AS (
    SELECT l FROM jsonb_array_elements(p_outline->'sections') s,
                  jsonb_array_elements(s->'lessons') l
  ), refs AS (
    SELECT l->>'learningActivityVersionId' AS version_ref,'project' AS pin_kind FROM lessons
    UNION
    SELECT b->>'learningActivityVersionId',
      CASE WHEN b->>'type'='manual-material' THEN 'manual' ELSE 'project' END
      FROM lessons,jsonb_array_elements(l->'blocks') b WHERE b->>'type' IN ('manual-material','activity')
  )
  SELECT DISTINCT v.id,v.version_number,v.title,v.instructions,v.goal,
         v.blocks,v.module_key,sample.content_hash::varchar
    FROM refs pin
    JOIN public.courses c ON c.id=p_course
    JOIN public.learning_activity_versions v ON v.id=CASE
       WHEN pin.version_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN pin.version_ref::uuid END AND v.tenant_id=c.tenant_id
     AND v.canonical_contract_version=1 AND v.published_at IS NOT NULL
     AND (v.canonical_kind=pin.pin_kind OR (pin.pin_kind='project'
       AND v.canonical_kind IN ('essay','quiz','file') AND v.module_key IS NULL))
    JOIN public.learning_activities a ON a.id=v.activity_id AND a.tenant_id=v.tenant_id
     AND a.owner_principal_id=c.owner_principal_id AND a.reusable_authored_content
     AND a.authoring_origin='canonical'
    LEFT JOIN public.learning_activity_version_media sample ON sample.activity_version_id=v.id
     AND sample.tenant_id=v.tenant_id AND sample.role='sample'
   WHERE public.learning_safe_task_blocks_valid(v.blocks);
$$;
REVOKE ALL ON FUNCTION public.knowledge_pins(uuid,jsonb) FROM PUBLIC,asalab_app;

CREATE FUNCTION public.knowledge_lessons(p_outline jsonb)
RETURNS TABLE(lesson_id uuid,readable boolean)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT (l->>'sourceLessonId')::uuid,
         l->>'kind'='material' AND l->>'learningActivityVersionId' IS NULL
         AND (NULLIF(btrim(l->>'content'),'') IS NOT NULL OR EXISTS (
           SELECT FROM jsonb_array_elements(l->'blocks') b WHERE b->>'type'<>'activity'
         ))
    FROM jsonb_array_elements(p_outline->'sections') s,
         jsonb_array_elements(s->'lessons') l;
$$;
REVOKE ALL ON FUNCTION public.knowledge_lessons(jsonb) FROM PUBLIC,asalab_app;

-- Every read selects the viewer's active edition, or the latest public preview
-- when not yet enrolled. No client-chosen arbitrary older version.
CREATE FUNCTION public.knowledge_course(p_course uuid,p_actor uuid)
RETURNS TABLE(version_id uuid,version_number integer,title varchar,summary varchar,age_band varchar,
              published_at timestamptz,outline jsonb,pins jsonb,latest_id uuid,latest_number integer,
              enrolled boolean,last_lesson_id uuid,read_lesson_ids uuid[],readable_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT v.id,v.version_number,v.title,v.summary,v.age_band,v.published_at,visible.body,
         COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM public.knowledge_pins(p_course,visible.body) x),'[]'),
         latest.id,latest.version_number,r.version_id IS NOT NULL,r.last_lesson_id,
         COALESCE(r.read_lesson_ids,'{}'),ARRAY(SELECT l.lesson_id FROM public.knowledge_lessons(visible.body) l
                                               WHERE l.readable)
    FROM public.course_catalogue_version_v2(p_course,NULL,p_actor,NULL,NULL) latest
    LEFT JOIN public.knowledge_readings r ON r.principal_id=p_actor AND r.course_id=p_course AND r.active
    JOIN public.course_versions v ON v.course_id=p_course AND v.id=COALESCE(r.version_id,latest.id)
    CROSS JOIN LATERAL (SELECT public.knowledge_outline(v.outline) AS body OFFSET 0) visible
   WHERE public.knowledge_visible(p_course,p_actor);
$$;
REVOKE ALL ON FUNCTION public.knowledge_course(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_course(uuid,uuid) TO asalab_app;

CREATE FUNCTION public.knowledge_media(p_course uuid,p_actor uuid,p_version uuid,p_pin uuid,
                                        p_role varchar,p_hash varchar)
RETURNS TABLE(media_bytes bytea,content_type varchar,content_hash varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT m.bytes,m.content_type::varchar,m.content_hash::varchar
    FROM public.knowledge_course(p_course,p_actor) study
    CROSS JOIN LATERAL jsonb_array_elements(study.pins) pin
    JOIN public.learning_activity_version_media m ON m.activity_version_id=p_pin
     AND m.role=p_role AND m.content_hash=p_hash
   WHERE study.version_id=p_version AND pin->>'version_id'=p_pin::text
     AND ((p_role='sample' AND pin->>'sample_hash'=p_hash)
       OR (p_role IN ('task-image','task-file') AND pin->'blocks' @>
          jsonb_build_array(jsonb_build_object('type',CASE WHEN p_role='task-image' THEN 'image' ELSE 'file' END,
                                               'contentHash',p_hash))));
$$;
REVOKE ALL ON FUNCTION public.knowledge_media(uuid,uuid,uuid,uuid,varchar,varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_media(uuid,uuid,uuid,uuid,varchar,varchar) TO asalab_app;

CREATE FUNCTION public.knowledge_list(p_actor uuid,p_account uuid)
RETURNS TABLE(course_id uuid,version_number integer,title varchar,updated_at timestamptz,
              read_count integer,material_count integer,last_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT r.course_id,v.version_number,v.title,r.updated_at,cardinality(r.read_lesson_ids),
    (SELECT count(*)::integer FROM public.knowledge_lessons(visible.body) l WHERE l.readable),
    (SELECT l->>'title' FROM jsonb_array_elements(visible.body->'sections') s,
             jsonb_array_elements(s->'lessons') l WHERE l->>'sourceLessonId'=r.last_lesson_id::text LIMIT 1)
    FROM public.knowledge_readings r
    JOIN public.principals p ON p.id=r.principal_id AND p.kind='account' AND p.account_id=p_account
    JOIN public.course_versions v ON v.id=r.version_id AND v.course_id=r.course_id
    CROSS JOIN LATERAL (SELECT public.knowledge_outline(v.outline) AS body OFFSET 0) visible
   WHERE r.principal_id=p_actor AND r.active AND public.knowledge_visible(r.course_id,p_actor)
   ORDER BY r.updated_at DESC,r.course_id;
$$;
REVOKE ALL ON FUNCTION public.knowledge_list(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_list(uuid,uuid) TO asalab_app;

-- p_lesson NULL starts or resumes. Switching is explicit and compare-and-set
-- against both the active and advertised latest release. Lesson writes can only
-- move the bookmark and add a material acknowledgement, never complete a task.
CREATE FUNCTION public.knowledge_save(p_actor uuid,p_account uuid,p_course uuid,p_version uuid,
                                      p_lesson uuid,p_read boolean,p_switch_from uuid)
RETURNS TABLE(last_lesson_id uuid,read_lesson_ids uuid[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_read public.knowledge_readings%ROWTYPE;
        selected public.course_versions%ROWTYPE;
        can_read boolean;
BEGIN
  PERFORM FROM public.principals p WHERE p.id=p_actor AND p.kind='account' AND p.account_id=p_account
    FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM FROM public.courses c WHERE c.id=p_course AND c.visibility='public' AND c.archived_at IS NULL
    AND c.owner_principal_id<>p_actor FOR SHARE;
  IF NOT FOUND OR NOT public.knowledge_visible(p_course,p_actor) THEN RETURN; END IF;
  SELECT * INTO current_read FROM public.knowledge_readings r
   WHERE r.principal_id=p_actor AND r.course_id=p_course AND r.active FOR UPDATE;
  IF p_lesson IS NULL THEN
    IF p_read THEN RETURN; END IF;
    IF current_read.version_id IS DISTINCT FROM p_version THEN
      IF current_read.version_id IS DISTINCT FROM p_switch_from THEN RETURN; END IF;
      SELECT * INTO selected FROM public.course_catalogue_version_v2(p_course,NULL,p_actor,NULL,NULL);
      IF NOT FOUND OR selected.id<>p_version OR p_version IS NULL THEN RETURN; END IF;
      UPDATE public.knowledge_readings r SET active=false
       WHERE r.principal_id=p_actor AND r.course_id=p_course AND r.active;
      INSERT INTO public.knowledge_readings AS r(principal_id,tenant_id,course_id,version_id,last_lesson_id)
        VALUES (p_actor,selected.tenant_id,p_course,p_version,
          (SELECT l.lesson_id FROM public.knowledge_lessons(public.knowledge_outline(selected.outline)) l LIMIT 1))
        RETURNING r.* INTO current_read;
    END IF;
  ELSE
    IF p_switch_from IS NOT NULL OR current_read.version_id IS DISTINCT FROM p_version THEN RETURN; END IF;
    SELECT l.readable INTO can_read FROM public.course_versions v
      CROSS JOIN LATERAL public.knowledge_lessons(public.knowledge_outline(v.outline)) l
     WHERE v.course_id=p_course AND v.id=p_version AND l.lesson_id=p_lesson;
    IF NOT FOUND OR (p_read AND can_read IS NOT TRUE) THEN RETURN; END IF;
    -- A missing or unauthorised embedded manual must not be acknowledged by
    -- bypassing the reader UI. This also covers broken historical pointers.
    IF p_read AND EXISTS (
      SELECT FROM public.course_versions v
      CROSS JOIN LATERAL (SELECT public.knowledge_outline(v.outline) AS body OFFSET 0) visible
      CROSS JOIN LATERAL jsonb_array_elements(visible.body->'sections') s
      CROSS JOIN LATERAL jsonb_array_elements(s->'lessons') l
      CROSS JOIN LATERAL jsonb_array_elements(l->'blocks') b
      WHERE v.id=p_version AND v.course_id=p_course AND l->>'sourceLessonId'=p_lesson::text
        AND b->>'type'='manual-material' AND NOT EXISTS (
          SELECT FROM public.knowledge_pins(p_course,visible.body) pin
          WHERE pin.version_id::text=b->>'learningActivityVersionId'
        )
    ) THEN RETURN; END IF;
    UPDATE public.knowledge_readings r SET last_lesson_id=p_lesson,updated_at=clock_timestamp(),
      read_lesson_ids=CASE WHEN p_read AND NOT (p_lesson=ANY(r.read_lesson_ids))
                             THEN array_append(r.read_lesson_ids,p_lesson) ELSE r.read_lesson_ids END
     WHERE r.principal_id=p_actor AND r.course_id=p_course AND r.version_id=p_version AND r.active
     RETURNING r.* INTO current_read;
  END IF;
  IF current_read.version_id IS NOT NULL THEN
    RETURN QUERY SELECT current_read.last_lesson_id,current_read.read_lesson_ids;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.knowledge_save(uuid,uuid,uuid,uuid,uuid,boolean,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_save(uuid,uuid,uuid,uuid,uuid,boolean,uuid) TO asalab_app;
