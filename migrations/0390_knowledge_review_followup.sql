-- Leave the student's active bookmark intact until they choose the corrected
-- edition. An ordinary author update does not invalidate a pinned edition.
ALTER TABLE public.knowledge_editions ADD COLUMN minimum_version integer NOT NULL DEFAULT 0;

-- 0388 decisions did not record version IDs. Where moderation already took
-- place, the current edition is the earliest one we can establish as safe.
UPDATE public.knowledge_editions e SET minimum_version=v.version_number
FROM public.course_versions v
WHERE e.kind='course' AND v.course_id=e.id AND v.id=e.version_id
 AND EXISTS (SELECT FROM public.knowledge_decisions d WHERE d.edition=e.id
             AND d.action IN ('hide','return','block','remove'));

CREATE FUNCTION public.knowledge_moderated_version()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 SELECT v.version_number INTO STRICT NEW.minimum_version
 FROM public.course_versions v WHERE v.course_id=NEW.id AND v.id=NEW.version_id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.knowledge_moderated_version() FROM PUBLIC;
CREATE TRIGGER knowledge_moderated_version BEFORE UPDATE ON public.knowledge_editions
 FOR EACH ROW WHEN (NEW.kind='course' AND NEW.state='published'
   AND OLD.state IN ('revision','hidden','blocked','removed'))
 EXECUTE FUNCTION public.knowledge_moderated_version();

CREATE OR REPLACE FUNCTION public.content_is_visible(
  p_kind varchar, p_subject_id uuid, p_visibility varchar, p_owner uuid,
  p_tenant uuid, p_principal uuid, p_account uuid, p_viewer_tenant uuid
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN p_kind='course' AND EXISTS (
      SELECT 1 FROM public.courses archived
       WHERE archived.id=p_subject_id AND archived.archived_at IS NOT NULL
    ) THEN p_owner=p_principal
    WHEN p_owner=p_principal THEN true
    WHEN p_kind='course' AND EXISTS (
      -- Withdrawing from Knowledge does not change the author's separate library share.
      SELECT FROM public.knowledge_editions e WHERE e.id=p_subject_id AND e.state IN ('hidden','blocked','removed','revision')
    ) THEN false
    WHEN p_visibility='public' THEN true
    WHEN p_visibility='school' THEN p_tenant=p_viewer_tenant
    WHEN p_visibility='teachers' THEN EXISTS (
      SELECT 1 FROM public.content_shares share
       WHERE share.subject_kind=p_kind AND share.subject_id=p_subject_id
         AND share.account_id=p_account
    )
    ELSE false
  END;
$$;

-- The copy catalogue and its pin URLs can request a particular version too.
CREATE OR REPLACE FUNCTION public.course_catalogue_version_v2(
  p_course uuid,p_version uuid,p_principal uuid,p_account uuid,p_tenant uuid
) RETURNS SETOF public.course_versions
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT version.* FROM public.courses course
  JOIN public.course_versions version ON version.course_id=course.id
  WHERE course.id=p_course AND course.owner_principal_id<>p_principal
    AND course.archived_at IS NULL
    AND NOT EXISTS (SELECT FROM public.knowledge_editions e
       WHERE e.id=course.id AND version.version_number<e.minimum_version)
    AND (p_version IS NULL OR version.id=p_version)
    AND public.content_is_visible('course',course.id,course.visibility,
      course.owner_principal_id,course.tenant_id,p_principal,p_account,p_tenant)
  ORDER BY version.version_number DESC LIMIT 1;
$$;

-- Open one decision from the inbox through the same author / admin filters.
CREATE OR REPLACE FUNCTION public.knowledge_desk(p_actor uuid,p_mode text,p_id uuid,p_filter text,p_search text,p_skip integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE is_admin boolean:=public.admin_authorized_role(p_actor,'platform',NULL) IS NOT DISTINCT FROM 'platform_admin';
BEGIN
 IF p_actor IS NULL OR (p_mode IN ('desk','detail') AND NOT is_admin) THEN RETURN NULL; END IF;
 IF p_mode='own' THEN
   RETURN (SELECT jsonb_build_object('body',e.body,'revision',e.revision,'reports','[]'::jsonb,'history','[]'::jsonb)
     FROM public.knowledge_editions e WHERE e.id=p_id AND e.author=p_actor);
 END IF;
 IF p_mode='detail' THEN
   RETURN (SELECT jsonb_build_object('body',e.body,'revision',e.revision,
    'reports',COALESCE((SELECT jsonb_agg(r) FROM (SELECT reason,revision,created_at AS date FROM public.knowledge_reports
       WHERE edition=e.id AND resolved_at IS NULL ORDER BY created_at DESC,id LIMIT 100) r),'[]'::jsonb),
    'history',COALESCE((SELECT jsonb_agg(h) FROM (SELECT action,reason,revision,actor,happened AS date FROM public.knowledge_decisions
       WHERE edition=e.id ORDER BY id DESC LIMIT 50) h),'[]'::jsonb))
    FROM public.knowledge_editions e WHERE e.id=p_id AND (e.state<>'draft' OR e.author=p_actor OR EXISTS (
      SELECT FROM public.knowledge_reports r WHERE r.edition=e.id AND r.resolved_at IS NULL)));
 END IF;
 IF p_mode='messages' THEN
  RETURN jsonb_build_object('items',COALESCE((SELECT jsonb_agg(m) FROM (
   SELECT e.id,e.kind,e.title,e.state,a.action,a.reason,a.happened AS date FROM public.knowledge_editions e
   JOIN public.knowledge_decisions a ON a.edition=e.id
   WHERE e.author=p_actor AND a.action NOT IN ('dismiss','create') AND a.actor<>p_actor
   ORDER BY a.id DESC LIMIT 21 OFFSET greatest(0,p_skip)) m),'[]'::jsonb));
 END IF;
 IF p_mode='status' THEN
  RETURN jsonb_build_object('admin',is_admin,'state',(SELECT e.state FROM public.knowledge_editions e
    WHERE e.id=p_id AND e.kind='course' AND e.author=p_actor));
 END IF;
 IF p_mode='item' THEN
   RETURN (SELECT jsonb_build_object('id',e.id,'kind',e.kind,'title',e.title,'summary',e.summary,
    'body',e.body,'authorName',COALESCE(a.display_name,'Редакция ASA Lab'),'date',e.changed_at,'featured',e.featured)
    FROM public.knowledge_editions e JOIN public.principals p ON p.id=e.author LEFT JOIN public.profiles a ON a.account_id=p.account_id
    WHERE e.id=p_id AND e.kind IN ('article','news') AND e.state='published');
 END IF;
 IF p_mode NOT IN ('desk','feed','mine') THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('canWrite',CASE WHEN p_mode='mine' THEN is_admin OR public.knowledge_can_write(p_actor)
    ELSE false END,'items',COALESCE((SELECT jsonb_agg(q.item) FROM (
   SELECT jsonb_build_object('id',e.id,'kind',e.kind,'title',e.title,'summary',e.summary,
      'date',e.changed_at,'featured',e.featured,'authorName',COALESCE(a.display_name,'Автор ASA Lab'))
    || CASE WHEN p_mode IN ('desk','mine') THEN jsonb_build_object('authorId',p.account_id,'state',e.state,'revision',e.revision,
      'confirmed',e.confirmed,'isAuthor',e.author=p_actor,
      'withdrawn',e.kind='course' AND (c.visibility IS DISTINCT FROM 'public' OR c.archived_at IS NOT NULL),
      'reports',CASE WHEN p_mode='desk' THEN (SELECT count(*) FROM public.knowledge_reports r WHERE r.edition=e.id AND r.resolved_at IS NULL) ELSE 0 END)
       ELSE '{}'::jsonb END AS item
   FROM public.knowledge_editions e JOIN public.principals p ON p.id=e.author
   LEFT JOIN public.profiles a ON a.account_id=p.account_id LEFT JOIN public.courses c ON e.kind='course' AND c.id=e.id
   WHERE ((p_mode='desk' AND (e.state<>'draft' OR e.author=p_actor OR EXISTS (
      SELECT FROM public.knowledge_reports r WHERE r.edition=e.id AND r.resolved_at IS NULL)))
     OR (p_mode='mine' AND e.author=p_actor) OR (p_mode='feed' AND e.kind IN ('article','news') AND e.state='published'))
    AND (p_id IS NULL OR e.id=p_id)
    AND (p_filter='all' OR e.kind=p_filter OR (p_mode IN ('mine','desk') AND e.state=p_filter)
       OR (p_mode='desk' AND p_filter='unconfirmed' AND NOT e.confirmed AND e.state='published')
       OR (p_filter='featured' AND e.featured) OR (p_mode='desk' AND p_filter='reports' AND EXISTS(
         SELECT FROM public.knowledge_reports r WHERE r.edition=e.id AND r.resolved_at IS NULL)))
    AND (p_search='' OR strpos(lower(e.title||' '||COALESCE(a.display_name,'')),lower(p_search))>0
       OR (p_mode='desk' AND p.account_id::text=p_search))
   ORDER BY e.featured DESC,e.changed_at DESC,e.id LIMIT 21 OFFSET greatest(0,p_skip)
 ) q),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_command(p_actor uuid,p_action text,p_id uuid,p_revision integer,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 e public.knowledge_editions%ROWTYPE;
 why text:=btrim(COALESCE(p_data->>'reason',''));
 heading text:=btrim(COALESCE(p_data->>'title',''));
 intro text:=btrim(COALESCE(p_data->>'summary',''));
 article text:=btrim(COALESCE(p_data->>'body',''));
 target text;
 is_admin boolean:=public.admin_authorized_role(p_actor,'platform',NULL) IS NOT DISTINCT FROM 'platform_admin';
 invalid constant jsonb:='{"error":"invalid"}';
 stale constant jsonb:='{"error":"conflict"}';
BEGIN
 IF p_actor IS NULL OR p_action IS NULL THEN RETURN NULL; END IF;
 IF p_action<>'report' AND NOT is_admin AND (
    p_action NOT IN ('create','edit','publish','withdraw','describe') OR NOT EXISTS(
       SELECT FROM public.principals p JOIN public.accounts a ON a.id=p.account_id
       WHERE p.id=p_actor AND p.kind='account' AND a.status='active'))
 THEN RETURN NULL; END IF;
 IF p_action IN ('create','publish','edit','describe') AND NOT is_admin AND NOT public.knowledge_can_write(p_actor)
 THEN RETURN NULL; END IF;
 IF length(why)>1000 OR (p_action IN ('hide','block','remove','return','dismiss','report') AND length(why)<3)
 THEN RETURN invalid; END IF;
 IF p_action IN ('create','edit','describe') AND (length(heading) NOT BETWEEN 3 AND 180 OR length(intro)>400
    OR (p_action<>'describe' AND length(article) NOT BETWEEN 10 AND 50000)) THEN RETURN invalid; END IF;
 IF p_action='create' THEN
   IF NOT is_admin AND (p_data->>'kind') IS DISTINCT FROM 'article' THEN RETURN NULL; END IF;
   IF COALESCE(p_data->>'kind','') NOT IN ('article','news') THEN RETURN invalid; END IF;
   INSERT INTO public.knowledge_editions(kind,author,title,summary,body,state)
    VALUES(p_data->>'kind',p_actor,heading,intro,article,'draft') RETURNING * INTO e;
 ELSE
   SELECT * INTO e FROM public.knowledge_editions WHERE id=p_id FOR UPDATE;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF p_action='report' THEN
     IF e.state<>'published' OR (e.kind='course' AND NOT public.knowledge_visible(p_id,p_actor))
     THEN RETURN NULL; END IF;
     INSERT INTO public.knowledge_reports(edition,reporter,revision,reason)
       VALUES(e.id,p_actor,e.revision,why)
       ON CONFLICT (edition,reporter) WHERE resolved_at IS NULL DO UPDATE SET
         reason=EXCLUDED.reason,revision=EXCLUDED.revision,created_at=clock_timestamp()
       WHERE knowledge_reports.reason IS DISTINCT FROM EXCLUDED.reason;
     -- A decision based on an older list of reports cannot close a new report.
     IF FOUND THEN UPDATE public.knowledge_editions SET revision=revision+1 WHERE id=e.id; END IF;
     RETURN jsonb_build_object('id',p_id);
   END IF;
   IF NOT is_admin AND (e.author<>p_actor OR e.kind='news' OR e.state IN ('removed','hidden','blocked'))
     THEN RETURN NULL; END IF;
   IF e.state='draft' AND e.author<>p_actor AND p_action NOT IN ('block','dismiss','remove','return')
     THEN RETURN NULL; END IF;
   IF p_revision IS DISTINCT FROM e.revision THEN RETURN stale; END IF;
   IF p_action IN ('publish','feature','confirm','describe') AND e.kind='course' AND NOT EXISTS(
      SELECT FROM public.courses c WHERE c.id=e.id AND c.archived_at IS NULL AND c.visibility='public'
      AND e.version_id=(SELECT v.id FROM public.course_versions v WHERE v.course_id=c.id ORDER BY v.version_number DESC LIMIT 1))
   THEN RETURN stale; END IF;
   target:=CASE
     WHEN p_action='publish' AND e.state IN ('draft','hidden') THEN 'published'
     WHEN p_action='confirm' AND e.state='published' AND NOT e.confirmed THEN 'published'
     WHEN p_action='withdraw' AND e.state='published' AND e.author=p_actor THEN 'draft'
     WHEN p_action='describe' AND e.kind='course' AND e.state IN ('draft','published','hidden') THEN e.state
     WHEN p_action='edit' AND e.kind<>'course' AND e.state IN ('draft','hidden','revision','published')
       THEN CASE WHEN e.state IN ('published','hidden') THEN e.state WHEN e.author<>p_actor THEN 'hidden' ELSE 'draft' END
     WHEN p_action='hide' AND e.state='published' THEN 'hidden'
     WHEN p_action='return' AND e.state IN ('published','hidden','draft') THEN 'revision'
     WHEN p_action='block' AND e.state NOT IN ('blocked','removed') THEN 'blocked'
     WHEN p_action='unblock' AND e.state='blocked' THEN 'hidden'
     WHEN p_action='remove' AND e.state<>'removed' THEN 'removed'
     WHEN p_action='restore' AND e.state='removed' THEN 'hidden'
     WHEN p_action='feature' AND e.state='published' AND NOT e.featured THEN 'published'
     WHEN p_action='unfeature' AND e.featured THEN 'published'
     WHEN p_action='dismiss' AND EXISTS(SELECT FROM public.knowledge_reports WHERE edition=p_id AND resolved_at IS NULL)
       THEN e.state END;
   IF target IS NULL THEN RETURN invalid; END IF;
   UPDATE public.knowledge_editions SET state=target,
     title=CASE WHEN p_action IN ('edit','describe') THEN heading ELSE e.title END,
     summary=CASE WHEN p_action IN ('edit','describe') THEN intro ELSE e.summary END,
     body=CASE WHEN p_action='edit' THEN article ELSE e.body END,
     confirmed=target='published' AND (p_action='confirm' OR (e.confirmed AND p_action NOT IN ('edit','describe'))),
     featured=target='published' AND p_action NOT IN ('edit','describe') AND (p_action='feature' OR (p_action<>'unfeature' AND e.featured)),
     changed_at=CASE WHEN p_action='dismiss' THEN e.changed_at ELSE clock_timestamp() END,
     revision=e.revision+1 WHERE id=p_id RETURNING * INTO e;
   IF p_action IN ('dismiss','hide','block','remove','return') THEN
     UPDATE public.knowledge_reports SET resolved_at=clock_timestamp() WHERE id IN (
       SELECT id FROM public.knowledge_reports WHERE edition=p_id AND resolved_at IS NULL ORDER BY created_at DESC,id LIMIT 100);
   END IF;
 END IF;
 INSERT INTO public.knowledge_decisions(edition,actor,action,reason,revision)
   VALUES(e.id,p_actor,p_action,why,e.revision);
 RETURN jsonb_build_object('id',e.id,'revision',e.revision);
END $$;

-- Keep the old id solely for the explicit switch. An empty outline also
-- prevents knowledge_media from finding any pins belonging to this version.
CREATE OR REPLACE FUNCTION public.knowledge_course(p_course uuid,p_actor uuid)
RETURNS TABLE(version_id uuid,version_number integer,title varchar,summary varchar,age_band varchar,
              published_at timestamptz,outline jsonb,pins jsonb,latest_id uuid,latest_number integer,
              enrolled boolean,last_lesson_id uuid,read_lesson_ids uuid[],readable_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT v.id,v.version_number,
         (CASE WHEN e.version_id=v.id OR v.version_number<e.minimum_version THEN e.title ELSE v.title END)::varchar,
         (CASE WHEN e.version_id=v.id OR v.version_number<e.minimum_version THEN e.summary ELSE v.summary END)::varchar,CASE WHEN v.version_number>=e.minimum_version THEN v.age_band END,v.published_at,visible.body,
         COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM public.knowledge_pins(p_course,visible.body) x),'[]'),
         latest.id,latest.version_number,r.version_id IS NOT NULL,
         CASE WHEN v.version_number>=e.minimum_version THEN r.last_lesson_id END,
         CASE WHEN v.version_number>=e.minimum_version THEN COALESCE(r.read_lesson_ids,'{}') ELSE '{}' END,ARRAY(SELECT l.lesson_id FROM public.knowledge_lessons(visible.body) l
                                               WHERE l.readable)
    FROM (
      SELECT cv.id,cv.version_number FROM public.course_versions cv
      WHERE cv.course_id=p_course ORDER BY cv.version_number DESC LIMIT 1
    ) latest
    JOIN public.knowledge_editions e ON e.id=p_course
    LEFT JOIN public.knowledge_readings r ON r.principal_id=p_actor AND r.course_id=p_course AND r.active
    JOIN public.course_versions v ON v.course_id=p_course AND v.id=COALESCE(r.version_id,latest.id)
    CROSS JOIN LATERAL (SELECT CASE WHEN v.version_number<e.minimum_version
      THEN '{"sections":[]}'::jsonb ELSE public.knowledge_outline(v.outline) END AS body OFFSET 0) visible
   WHERE public.knowledge_visible(p_course,p_actor);
$$;

CREATE OR REPLACE FUNCTION public.knowledge_list(p_actor uuid,p_account uuid)
RETURNS TABLE(course_id uuid,version_number integer,title varchar,updated_at timestamptz,
              read_count integer,material_count integer,last_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT r.course_id,v.version_number,
    (CASE WHEN e.version_id=v.id OR v.version_number<e.minimum_version THEN e.title ELSE v.title END)::varchar,
    r.updated_at,CASE WHEN v.version_number<e.minimum_version THEN 0 ELSE cardinality(r.read_lesson_ids) END,
    (SELECT count(*)::integer FROM public.knowledge_lessons(visible.body) l WHERE l.readable),
    (SELECT l->>'title' FROM jsonb_array_elements(visible.body->'sections') s,
             jsonb_array_elements(s->'lessons') l WHERE l->>'sourceLessonId'=r.last_lesson_id::text LIMIT 1)
    FROM public.knowledge_readings r
    JOIN public.principals p ON p.id=r.principal_id AND p.kind='account' AND p.account_id=p_account
    JOIN public.knowledge_editions e ON e.id=r.course_id
    JOIN public.course_versions v ON v.id=r.version_id AND v.course_id=r.course_id
    CROSS JOIN LATERAL (SELECT CASE WHEN v.version_number<e.minimum_version
      THEN '{"sections":[]}'::jsonb ELSE public.knowledge_outline(v.outline) END AS body OFFSET 0) visible
   WHERE r.principal_id=p_actor AND r.active AND public.knowledge_visible(r.course_id,p_actor)
   ORDER BY r.updated_at DESC,r.course_id;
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
  -- The old URL cannot mark lessons or restart the withdrawn edition.
  PERFORM FROM public.knowledge_editions e JOIN public.course_versions v ON v.course_id=e.id
   WHERE e.id=p_course AND e.state='published' AND v.id=p_version
     AND v.version_number>=e.minimum_version FOR SHARE OF e;
  IF NOT FOUND THEN RETURN; END IF;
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
