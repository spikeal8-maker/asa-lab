-- Only the platform administrator sets article eligibility or assigns news editors.
-- This permission does not confer moderation, workspace or course authoring rights.
CREATE TABLE public.knowledge_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 article_threshold integer NOT NULL CHECK (article_threshold BETWEEN 0 AND 1000000)
);
INSERT INTO public.knowledge_policy(article_threshold) VALUES(10);
CREATE TABLE public.knowledge_news_editors (
 account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE
);
REVOKE ALL ON public.knowledge_policy, public.knowledge_news_editors FROM PUBLIC, asalab_app;

-- The caller has already resolved an active account from the session. Reconcile
-- only when a non-admin article is about to become visible or change in public.
-- Use the same actor lock, sources, current links and withdrawals as the profile.
CREATE FUNCTION public.knowledge_article_eligible(p_actor uuid,p_account uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 required integer;
 owners uuid[];
BEGIN
 SELECT article_threshold INTO STRICT required FROM public.knowledge_policy FOR SHARE;
 IF required=0 THEN RETURN true; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('personal-rating:'||p_actor::text,0));
 owners:=public.personal_rating_owners('account',p_account,p_actor);
 PERFORM public.personal_rating_reconcile(p_actor,owners,NULL);
 IF public.personal_rating_owners('account',p_account,p_actor) IS DISTINCT FROM owners THEN
   RAISE EXCEPTION 'progress scope changed' USING ERRCODE='P6S02';
 END IF;
 RETURN (SELECT COALESCE(sum(delta),0)>=required FROM public.personal_rating_entries WHERE principal_id=p_actor);
END $$;
REVOKE ALL ON FUNCTION public.knowledge_article_eligible(uuid,uuid) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION public.knowledge_desk(p_actor uuid,p_mode text,p_id uuid,p_filter text,p_search text,p_skip integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 is_admin boolean:=public.admin_authorized_role(p_actor,'platform',NULL) IS NOT DISTINCT FROM 'platform_admin';
 writer uuid;
 rights jsonb;
 score bigint;
 required integer;
BEGIN
 IF p_actor IS NULL OR (p_mode IN ('desk','detail','settings') AND NOT is_admin) THEN RETURN NULL; END IF;
 IF p_mode='settings' THEN
   RETURN jsonb_build_object(
     'articleThreshold',(SELECT article_threshold FROM public.knowledge_policy),
     'editors',COALESCE((SELECT jsonb_agg(editor) FROM (
       SELECT n.account_id AS id,COALESCE(a.display_name,'Без имени') AS name,a.username
       FROM public.knowledge_news_editors n LEFT JOIN public.profiles a ON a.account_id=n.account_id
       ORDER BY a.display_name,n.account_id) editor),'[]'::jsonb),
     'candidates',CASE WHEN length(btrim(p_search)) BETWEEN 2 AND 160 THEN
       COALESCE((SELECT jsonb_agg(candidate) FROM (
         SELECT a.account_id AS id,a.display_name AS name,a.username
         FROM public.profiles a JOIN public.accounts u ON u.id=a.account_id
         WHERE u.status='active' AND NOT EXISTS (
           SELECT FROM public.knowledge_news_editors n WHERE n.account_id=a.account_id)
           AND (a.account_id::text=lower(p_search) OR strpos(lower(a.display_name),lower(p_search))>0
                OR strpos(lower(a.username),lower(p_search))>0)
         ORDER BY a.display_name,a.account_id LIMIT 20) candidate),'[]'::jsonb)
       ELSE '[]'::jsonb END);
 END IF;
 IF p_mode='own' THEN
   RETURN (SELECT jsonb_build_object('body',e.body,'revision',e.revision,'cover',e.cover,'reports','[]'::jsonb,'history','[]'::jsonb)
     FROM public.knowledge_editions e WHERE e.id=p_id AND e.author=p_actor);
 END IF;
 IF p_mode='detail' THEN
   RETURN (SELECT jsonb_build_object('body',e.body,'revision',e.revision,'cover',e.cover,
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
    'body',e.body,'authorName',COALESCE(a.display_name,'Редакция ASA Lab'),
    'cover',public.knowledge_cover(e.id),'date',COALESCE((SELECT d.happened FROM public.knowledge_decisions d
      WHERE d.edition=e.id AND d.action='publish' ORDER BY d.happened DESC LIMIT 1),e.changed_at),'featured',e.featured)
    FROM public.knowledge_editions e JOIN public.principals p ON p.id=e.author LEFT JOIN public.profiles a ON a.account_id=p.account_id
    WHERE e.id=p_id AND e.kind IN ('article','news') AND e.state='published');
 END IF;
 IF p_mode NOT IN ('desk','feed','mine') THEN RETURN NULL; END IF;
 SELECT p.account_id INTO writer FROM public.principals p JOIN public.accounts a ON a.id=p.account_id
   WHERE p.id=p_actor AND p.kind='account' AND a.status='active';
 rights:=jsonb_build_object('canWrite',writer IS NOT NULL,
    'canNews',is_admin OR EXISTS (SELECT FROM public.knowledge_news_editors n WHERE n.account_id=writer));
 -- Public catalogue pages need only creation rights, never a private rating or its sources.
 IF p_mode IN ('mine','desk') THEN
   SELECT article_threshold INTO STRICT required FROM public.knowledge_policy;
   SELECT COALESCE(sum(delta),0) INTO score FROM public.personal_rating_entries WHERE principal_id=p_actor;
   rights:=rights || jsonb_build_object('admin',is_admin,'articleThreshold',required,'rating',score,
     'canPublishArticle',is_admin OR (writer IS NOT NULL AND score>=required));
 END IF;
 RETURN rights || jsonb_build_object('items',COALESCE((SELECT jsonb_agg(q.item) FROM (
   SELECT jsonb_build_object('id',e.id,'kind',e.kind,'title',e.title,'summary',e.summary,
      'date',CASE WHEN p_mode='feed' THEN COALESCE((SELECT d.happened FROM public.knowledge_decisions d
      WHERE d.edition=e.id AND d.action='publish' ORDER BY d.happened DESC LIMIT 1),e.changed_at) ELSE e.changed_at END,
      'orderDate',e.changed_at,'cover',public.knowledge_cover(e.id),
      'circuit',e.kind='article' AND strpos(e.body,'[[lamp]]')>0,
      'featured',e.featured,'authorName',COALESCE(a.display_name,'Автор ASA Lab'))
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
 writer uuid;
 selected_cover uuid;
BEGIN
 IF p_actor IS NULL OR p_action IS NULL THEN RETURN NULL; END IF;
 IF p_action IN ('threshold','appoint','revoke') THEN
   IF NOT is_admin THEN RETURN NULL; END IF;
   IF p_action='threshold' THEN
     IF jsonb_typeof(p_data->'threshold') IS DISTINCT FROM 'number'
       OR p_data->>'threshold' !~ '^[0-9]{1,7}$' THEN RETURN invalid; END IF;
     IF (p_data->>'threshold')::integer>1000000 THEN RETURN invalid; END IF;
     UPDATE public.knowledge_policy SET article_threshold=(p_data->>'threshold')::integer;
   ELSIF p_action='appoint' THEN
     IF NOT EXISTS(SELECT FROM public.accounts a JOIN public.profiles p ON p.account_id=a.id
       WHERE a.id=p_id AND a.status='active') THEN RETURN invalid; END IF;
     INSERT INTO public.knowledge_news_editors(account_id) VALUES(p_id) ON CONFLICT DO NOTHING;
   ELSE
     DELETE FROM public.knowledge_news_editors WHERE account_id=p_id;
   END IF;
   PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'knowledge.'||p_action,
     CASE WHEN p_action='threshold' THEN 'article_threshold' ELSE 'account' END,
     CASE WHEN p_action='threshold' THEN p_data->>'threshold' ELSE p_id::text END,
     'admin_console',NULL,NULL,gen_random_uuid()::text,NULL,'succeeded');
   RETURN public.knowledge_desk(p_actor,'settings',NULL,'all','',0);
 END IF;
 IF p_action<>'report' AND NOT is_admin THEN
   IF p_action NOT IN ('create','edit','publish','withdraw','describe') THEN RETURN NULL; END IF;
   SELECT p.account_id INTO writer FROM public.principals p JOIN public.accounts a ON a.id=p.account_id
     WHERE p.id=p_actor AND p.kind='account' AND a.status='active';
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 IF p_data ? 'cover' AND p_action IN ('create','edit','describe') THEN
   IF jsonb_typeof(p_data->'cover') IS DISTINCT FROM 'string' THEN RETURN invalid; END IF;
   IF p_data->>'cover'<>'' THEN
     IF p_data->>'cover' !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RETURN invalid; END IF;
     selected_cover:=(p_data->>'cover')::uuid;
   END IF;
 END IF;
 IF length(why)>1000 OR (p_action IN ('hide','block','remove','return','dismiss','report') AND length(why)<3)
 THEN RETURN invalid; END IF;
 IF p_action IN ('create','edit','describe') AND (length(heading) NOT BETWEEN 3 AND 180 OR length(intro)>400
    OR (p_action<>'describe' AND length(article) NOT BETWEEN 10 AND 50000)) THEN RETURN invalid; END IF;
 IF p_action='create' THEN
   IF NOT is_admin AND p_data->>'kind'='news' AND NOT EXISTS(
     SELECT FROM public.knowledge_news_editors n WHERE n.account_id=writer FOR SHARE)
   THEN RETURN NULL; END IF;
   IF COALESCE(p_data->>'kind','') NOT IN ('article','news') THEN RETURN invalid; END IF;
   IF public.knowledge_media_allowed(p_actor,NULL,selected_cover,article) IS NOT TRUE THEN RETURN invalid; END IF;
   INSERT INTO public.knowledge_editions(kind,author,title,summary,body,state,cover)
    VALUES(p_data->>'kind',p_actor,heading,intro,article,'draft',selected_cover) RETURNING * INTO e;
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
   IF NOT is_admin THEN
     IF e.author<>p_actor OR e.state IN ('removed','hidden','blocked') THEN RETURN NULL; END IF;
     IF p_action<>'withdraw' THEN
       IF e.kind='course' AND NOT public.knowledge_can_write(p_actor) THEN RETURN NULL; END IF;
       IF e.kind='news' AND NOT EXISTS(
         SELECT FROM public.knowledge_news_editors n WHERE n.account_id=writer FOR SHARE)
       THEN RETURN NULL; END IF;
     END IF;
   END IF;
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
   IF p_action IN ('edit','describe') THEN
     IF NOT (p_data ? 'cover') THEN selected_cover:=e.cover; END IF;
     IF public.knowledge_media_allowed(p_actor,e.id,selected_cover,
       CASE WHEN p_action='edit' THEN article ELSE NULL END) IS NOT TRUE THEN RETURN invalid; END IF;
   END IF;
   IF NOT is_admin AND e.kind='article' AND target='published' AND p_action IN ('publish','edit') THEN
     IF public.knowledge_article_eligible(p_actor,writer) IS NOT TRUE THEN
       RETURN '{"error":"rating"}'::jsonb;
     END IF;
   END IF;
   UPDATE public.knowledge_editions SET state=target,
     cover=CASE WHEN p_action IN ('edit','describe') THEN selected_cover ELSE e.cover END,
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

-- Start resolving references only once the permissions and input checks above
-- are in place. Earlier bodies without media must not gain access on upgrade.
CREATE TRIGGER knowledge_media_links_changed AFTER INSERT OR UPDATE OF cover,body ON public.knowledge_editions
 FOR EACH ROW EXECUTE FUNCTION public.knowledge_link_media();
