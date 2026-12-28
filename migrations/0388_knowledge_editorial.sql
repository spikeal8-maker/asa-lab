-- Editorial records are separate from teachers' drafts, class runs and read progress.
CREATE TABLE public.knowledge_editions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('course','article','news')),
 author uuid NOT NULL REFERENCES public.principals(id),
 version_id uuid,
 title text NOT NULL,
 summary text,
 body text,
 state text NOT NULL CHECK(state IN ('draft','published','hidden','revision','blocked','removed')),
 featured boolean NOT NULL DEFAULT false,
 confirmed boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((kind='course')=(version_id IS NOT NULL)),
 CHECK(NOT featured OR state='published')
);
CREATE INDEX knowledge_desk_order ON public.knowledge_editions(featured DESC,changed_at DESC,id);
CREATE INDEX knowledge_desk_author ON public.knowledge_editions(author,changed_at DESC);
CREATE TABLE public.knowledge_decisions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 edition uuid NOT NULL REFERENCES public.knowledge_editions(id) ON DELETE CASCADE,
 actor uuid NOT NULL REFERENCES public.principals(id),
 action text NOT NULL, reason text NOT NULL,
 revision integer NOT NULL, happened timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX knowledge_event_time ON public.knowledge_decisions(edition,happened DESC);
CREATE TABLE public.knowledge_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 edition uuid NOT NULL REFERENCES public.knowledge_editions(id) ON DELETE CASCADE,
 reporter uuid NOT NULL REFERENCES public.principals(id),
 reason text NOT NULL CHECK(char_length(reason) BETWEEN 3 AND 1000),
 revision integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 resolved_at timestamptz
);
CREATE UNIQUE INDEX one_open_knowledge_report ON public.knowledge_reports(edition,reporter) WHERE resolved_at IS NULL;
REVOKE ALL ON public.knowledge_editions, public.knowledge_reports, public.knowledge_decisions FROM PUBLIC, asalab_app;

-- Derive the review candidate from the immutable version, never from draft fields.
CREATE FUNCTION public.knowledge_candidate(p_course uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE candidate record;
BEGIN
 SELECT c.id,c.owner_principal_id AS author,v.id AS version_id,v.title,v.summary
 INTO candidate FROM public.courses c JOIN public.course_versions v ON v.course_id=c.id
 WHERE c.id=p_course AND c.visibility='public' AND c.archived_at IS NULL
 ORDER BY v.version_number DESC LIMIT 1;
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO public.knowledge_editions AS e(id,kind,author,version_id,title,summary,state)
 VALUES(candidate.id,'course',candidate.author,candidate.version_id,candidate.title,candidate.summary,
  'published')
 ON CONFLICT(id) DO UPDATE SET version_id=EXCLUDED.version_id,title=EXCLUDED.title,summary=EXCLUDED.summary,
   state=CASE WHEN e.state IN ('blocked','hidden','removed','draft') THEN e.state ELSE EXCLUDED.state END,
   featured=false,confirmed=false,revision=e.revision+1,changed_at=clock_timestamp()
 WHERE e.kind='course' AND e.version_id IS DISTINCT FROM EXCLUDED.version_id;
END $$;
CREATE FUNCTION public.knowledge_candidate_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='course_versions' THEN PERFORM public.knowledge_candidate(NEW.course_id);
 ELSE PERFORM public.knowledge_candidate(NEW.id); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.knowledge_candidate(uuid),public.knowledge_candidate_trigger() FROM PUBLIC;
CREATE TRIGGER knowledge_candidate_version AFTER INSERT ON public.course_versions
 FOR EACH ROW EXECUTE FUNCTION public.knowledge_candidate_trigger();
CREATE TRIGGER knowledge_candidate_access AFTER UPDATE OF visibility,archived_at ON public.courses
 FOR EACH ROW WHEN(NEW.visibility='public' AND NEW.archived_at IS NULL)
 EXECUTE FUNCTION public.knowledge_candidate_trigger();
DO $$ DECLARE cid uuid;
BEGIN
 FOR cid IN SELECT id FROM public.courses WHERE visibility='public' AND archived_at IS NULL
 LOOP PERFORM public.knowledge_candidate(cid); END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_visible(p_course uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM public.courses c JOIN public.knowledge_editions e ON e.id=c.id
 WHERE c.id=p_course AND p_actor IS NOT NULL AND c.visibility='public' AND c.archived_at IS NULL
 AND e.kind='course' AND e.state='published'
 AND e.version_id=(SELECT v.id FROM public.course_versions v WHERE v.course_id=c.id ORDER BY v.version_number DESC LIMIT 1)
 AND public.content_is_visible('course',c.id,c.visibility,c.owner_principal_id,c.tenant_id,p_actor,NULL,NULL));
$$;
CREATE FUNCTION public.knowledge_pick(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM public.knowledge_editions e WHERE e.id=p_id AND e.featured AND e.state='published');
$$;

-- Match the existing authoring grants. A class seat alone cannot publish.
CREATE FUNCTION public.knowledge_can_write(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM public.principals p JOIN public.workspace_memberships m ON m.account_id=p.account_id
     JOIN public.workspaces w ON w.id=m.workspace_id
    WHERE p.id=p_actor AND public.learning_author_can_use_tenant(p_actor,w.tenant_id));
$$;
REVOKE ALL ON FUNCTION public.knowledge_can_write(uuid) FROM PUBLIC;

CREATE FUNCTION public.knowledge_desk(p_actor uuid,p_mode text,p_id uuid,p_filter text,p_search text,p_skip integer)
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
   ORDER BY a.id DESC LIMIT 30) m),'[]'::jsonb));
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
    AND (p_filter='all' OR e.kind=p_filter OR (p_mode IN ('mine','desk') AND e.state=p_filter)
       OR (p_mode='desk' AND p_filter='unconfirmed' AND NOT e.confirmed AND e.state='published')
       OR (p_filter='featured' AND e.featured) OR (p_mode='desk' AND p_filter='reports' AND EXISTS(
         SELECT FROM public.knowledge_reports r WHERE r.edition=e.id AND r.resolved_at IS NULL)))
    AND (p_search='' OR strpos(lower(e.title||' '||COALESCE(a.display_name,'')),lower(p_search))>0
       OR (p_mode='desk' AND p.account_id::text=p_search))
   ORDER BY e.featured DESC,e.changed_at DESC,e.id LIMIT 21 OFFSET greatest(0,p_skip)
 ) q),'[]'::jsonb));
END $$;

CREATE FUNCTION public.knowledge_command(p_actor uuid,p_action text,p_id uuid,p_revision integer,p_data jsonb)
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
       VALUES(e.id,p_actor,e.revision,why) ON CONFLICT DO NOTHING;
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
REVOKE ALL ON FUNCTION public.knowledge_command(uuid,text,uuid,integer,jsonb),
 public.knowledge_desk(uuid,text,uuid,text,text,integer),public.knowledge_pick(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_command(uuid,text,uuid,integer,jsonb),
 public.knowledge_desk(uuid,text,uuid,text,text,integer),public.knowledge_pick(uuid) TO asalab_app;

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
    WHEN p_kind='course' AND p_visibility='public' AND EXISTS (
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

-- Moderators inspect the exact candidate without enrolling or exposing a private draft.
CREATE FUNCTION public.knowledge_inspect(p_course uuid,p_actor uuid)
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
    LEFT JOIN public.knowledge_readings r ON r.principal_id=p_actor AND r.course_id=p_course AND false
    JOIN public.course_versions v ON v.course_id=p_course AND v.id=COALESCE(r.version_id,latest.id)
    CROSS JOIN LATERAL (SELECT public.knowledge_outline(v.outline) AS body OFFSET 0) visible
   WHERE public.admin_authorized_role(p_actor,'platform',NULL)='platform_admin'
      AND EXISTS(SELECT FROM public.courses c JOIN public.knowledge_editions e ON c.id=e.id
        WHERE c.id=p_course AND e.version_id=latest.id AND c.visibility='public' AND c.archived_at IS NULL);
$$;
CREATE FUNCTION public.knowledge_inspect_media(p_course uuid,p_actor uuid,p_version uuid,p_pin uuid,
                                        p_role varchar,p_hash varchar)
RETURNS TABLE(media_bytes bytea,content_type varchar,content_hash varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT m.bytes,m.content_type::varchar,m.content_hash::varchar
    FROM public.knowledge_inspect(p_course,p_actor) study
    CROSS JOIN LATERAL jsonb_array_elements(study.pins) pin
    JOIN public.learning_activity_version_media m ON m.activity_version_id=p_pin
     AND m.role=p_role AND m.content_hash=p_hash
   WHERE study.version_id=p_version AND pin->>'version_id'=p_pin::text
     AND ((p_role='sample' AND pin->>'sample_hash'=p_hash)
       OR (p_role IN ('task-image','task-file') AND pin->'blocks' @>
          jsonb_build_array(jsonb_build_object('type',CASE WHEN p_role='task-image' THEN 'image' ELSE 'file' END,
                                               'contentHash',p_hash))));
$$;
REVOKE ALL ON FUNCTION public.knowledge_inspect(uuid,uuid),
 public.knowledge_inspect_media(uuid,uuid,uuid,uuid,varchar,varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_inspect(uuid,uuid),
 public.knowledge_inspect_media(uuid,uuid,uuid,uuid,varchar,varchar) TO asalab_app;

-- Display text belongs to this public edition only. Do not rewrite course history.
CREATE OR REPLACE FUNCTION public.knowledge_catalogue(p_actor uuid,p_course uuid)
RETURNS TABLE(id uuid,title text,summary text,author_name text,created_at timestamptz,
              item_count integer,is_author boolean,enrollment_open boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT c.id,e.title,e.summary,COALESCE(a.display_name,'Преподаватель')::text,
    v.published_at,(
      SELECT count(*)::integer FROM jsonb_array_elements(v.outline->'sections') s,
        jsonb_array_elements(s->'lessons') l
      WHERE s->>'hidden' IS DISTINCT FROM 'true' AND l->>'hidden' IS DISTINCT FROM 'true'
    ),c.owner_principal_id=p_actor,c.enrollment_open
  FROM public.courses c
  JOIN public.knowledge_editions e ON e.id=c.id
  JOIN LATERAL (
    SELECT cv.title,cv.summary,cv.published_at,cv.outline FROM public.course_versions cv
    WHERE cv.course_id=c.id ORDER BY cv.version_number DESC LIMIT 1
  ) v ON true
  JOIN public.principals p ON p.id=c.owner_principal_id
  LEFT JOIN public.profiles a ON a.account_id=p.account_id
  WHERE (p_course IS NULL OR c.id=p_course) AND c.visibility='public'
    AND c.archived_at IS NULL AND public.knowledge_visible(c.id,p_actor);
$$;
CREATE OR REPLACE FUNCTION public.knowledge_course(p_course uuid,p_actor uuid)
RETURNS TABLE(version_id uuid,version_number integer,title varchar,summary varchar,age_band varchar,
              published_at timestamptz,outline jsonb,pins jsonb,latest_id uuid,latest_number integer,
              enrolled boolean,last_lesson_id uuid,read_lesson_ids uuid[],readable_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT v.id,v.version_number,
         (CASE WHEN e.version_id=v.id THEN e.title ELSE v.title END)::varchar,
         (CASE WHEN e.version_id=v.id THEN e.summary ELSE v.summary END)::varchar,v.age_band,v.published_at,visible.body,
         COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM public.knowledge_pins(p_course,visible.body) x),'[]'),
         latest.id,latest.version_number,r.version_id IS NOT NULL,r.last_lesson_id,
         COALESCE(r.read_lesson_ids,'{}'),ARRAY(SELECT l.lesson_id FROM public.knowledge_lessons(visible.body) l
                                               WHERE l.readable)
    FROM (
      SELECT cv.id,cv.version_number FROM public.course_versions cv
      WHERE cv.course_id=p_course ORDER BY cv.version_number DESC LIMIT 1
    ) latest
    JOIN public.knowledge_editions e ON e.id=p_course
    LEFT JOIN public.knowledge_readings r ON r.principal_id=p_actor AND r.course_id=p_course AND r.active
    JOIN public.course_versions v ON v.course_id=p_course AND v.id=COALESCE(r.version_id,latest.id)
    CROSS JOIN LATERAL (SELECT public.knowledge_outline(v.outline) AS body OFFSET 0) visible
   WHERE public.knowledge_visible(p_course,p_actor);
$$;
