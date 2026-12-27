-- Existing public editions already offer free enrollment. Keep that choice on upgrade.
-- The flag never grants access to a closed, archived or unpublished course.
ALTER TABLE public.courses ADD COLUMN enrollment_open boolean NOT NULL DEFAULT true;

CREATE FUNCTION public.knowledge_access(p_actor uuid,p_course uuid)
RETURNS TABLE(enrollment_open boolean,published boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT c.enrollment_open, c.archived_at IS NULL AND EXISTS (
    SELECT FROM public.course_versions v WHERE v.course_id=c.id)
  FROM public.courses c WHERE c.id=p_course AND c.owner_principal_id=p_actor;
$$;
CREATE FUNCTION public.knowledge_publish_access(p_actor uuid,p_course uuid,p_open boolean)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH changed AS (
    UPDATE public.courses c SET visibility='public',enrollment_open=p_open,updated_at=now()
    WHERE c.id=p_course AND c.owner_principal_id=p_actor AND p_open IS NOT NULL
      AND c.archived_at IS NULL RETURNING 1
  ) SELECT EXISTS (SELECT FROM changed);
$$;
REVOKE ALL ON FUNCTION public.knowledge_access(uuid,uuid),
  public.knowledge_publish_access(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_access(uuid,uuid),
  public.knowledge_publish_access(uuid,uuid,boolean) TO asalab_app;

-- Knowledge is for reading. Unlike the teacher copy catalogue it includes the
-- author's own public edition, without granting self-copy or self-enrollment.
CREATE OR REPLACE FUNCTION public.knowledge_visible(p_course uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM public.courses c
     WHERE c.id=p_course AND p_actor IS NOT NULL
       AND c.visibility='public' AND c.archived_at IS NULL
       AND public.content_is_visible('course',c.id,c.visibility,c.owner_principal_id,
                                     c.tenant_id,p_actor,NULL,NULL)
  );
$$;

CREATE FUNCTION public.knowledge_catalogue(p_actor uuid,p_course uuid)
RETURNS TABLE(id uuid,title text,summary text,author_name text,created_at timestamptz,
              item_count integer,is_author boolean,enrollment_open boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT c.id,v.title::text,v.summary::text,COALESCE(a.display_name,'Преподаватель')::text,
    v.published_at,(
      SELECT count(*)::integer FROM jsonb_array_elements(v.outline->'sections') s,
        jsonb_array_elements(s->'lessons') l
      WHERE s->>'hidden' IS DISTINCT FROM 'true' AND l->>'hidden' IS DISTINCT FROM 'true'
    ),c.owner_principal_id=p_actor,c.enrollment_open
  FROM public.courses c
  JOIN LATERAL (
    SELECT cv.title,cv.summary,cv.published_at,cv.outline FROM public.course_versions cv
    WHERE cv.course_id=c.id ORDER BY cv.version_number DESC LIMIT 1
  ) v ON true
  JOIN public.principals p ON p.id=c.owner_principal_id
  LEFT JOIN public.profiles a ON a.account_id=p.account_id
  WHERE (p_course IS NULL OR c.id=p_course) AND c.visibility='public'
    AND c.archived_at IS NULL AND public.knowledge_visible(c.id,p_actor);
$$;
REVOKE ALL ON FUNCTION public.knowledge_catalogue(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_catalogue(uuid,uuid) TO asalab_app;

CREATE OR REPLACE FUNCTION public.knowledge_course(p_course uuid,p_actor uuid)
RETURNS TABLE(version_id uuid,version_number integer,title varchar,summary varchar,age_band varchar,
              published_at timestamptz,outline jsonb,pins jsonb,latest_id uuid,latest_number integer,
              enrolled boolean,last_lesson_id uuid,read_lesson_ids uuid[],readable_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT v.id,v.version_number,v.title,v.summary,v.age_band,v.published_at,visible.body,
         COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM public.knowledge_pins(p_course,visible.body) x),'[]'),
         latest.id,latest.version_number,r.version_id IS NOT NULL,r.last_lesson_id,
         COALESCE(r.read_lesson_ids,'{}'),ARRAY(SELECT l.lesson_id FROM public.knowledge_lessons(visible.body) l
                                               WHERE l.readable)
    FROM (
      SELECT cv.id,cv.version_number FROM public.course_versions cv
      WHERE cv.course_id=p_course ORDER BY cv.version_number DESC LIMIT 1
    ) latest
    LEFT JOIN public.knowledge_readings r ON r.principal_id=p_actor AND r.course_id=p_course AND r.active
    JOIN public.course_versions v ON v.course_id=p_course AND v.id=COALESCE(r.version_id,latest.id)
    CROSS JOIN LATERAL (SELECT public.knowledge_outline(v.outline) AS body OFFSET 0) visible
   WHERE public.knowledge_visible(p_course,p_actor);
$$;

CREATE OR REPLACE FUNCTION public.knowledge_save(p_actor uuid,p_account uuid,p_course uuid,p_version uuid,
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
    -- The course row is already locked FOR SHARE. Closing enrollment prevents
    -- new starts, while existing readers keep progress and edition switching.
    IF current_read.version_id IS NULL AND NOT EXISTS (
      SELECT FROM public.courses c WHERE c.id=p_course AND c.enrollment_open
    ) THEN RETURN; END IF;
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
