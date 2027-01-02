-- Reactions are attached to a Knowledge publication, never a draft course,
-- a user's project or a particular classroom. Only the authenticated gateway
-- below is granted to the application role.
CREATE TABLE public.knowledge_likes (
 edition uuid NOT NULL REFERENCES public.knowledge_editions(id) ON DELETE CASCADE,
 actor uuid NOT NULL REFERENCES public.principals(id),
 PRIMARY KEY(edition,actor)
);
CREATE TABLE public.knowledge_comments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 edition uuid NOT NULL REFERENCES public.knowledge_editions(id) ON DELETE CASCADE,
 author uuid NOT NULL REFERENCES public.principals(id),
 mutation_id uuid NOT NULL,
 body text NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 edited_at timestamptz,
 deleted_at timestamptz,
 revision integer NOT NULL DEFAULT 1,
 report_count integer NOT NULL DEFAULT 0 CHECK(report_count>=0),
 UNIQUE(author,mutation_id)
);
CREATE INDEX knowledge_comments_page ON public.knowledge_comments(edition,created_at DESC,id DESC)
 WHERE deleted_at IS NULL;
CREATE INDEX knowledge_report_queue ON public.knowledge_comments(created_at DESC,id DESC)
 WHERE deleted_at IS NULL AND report_count>0;
CREATE TABLE public.knowledge_comment_reports (
 comment_id uuid NOT NULL REFERENCES public.knowledge_comments(id) ON DELETE CASCADE,
 actor uuid NOT NULL REFERENCES public.principals(id),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 resolved_at timestamptz,
 PRIMARY KEY(comment_id,actor)
);
CREATE INDEX knowledge_report_reasons ON public.knowledge_comment_reports(comment_id,created_at DESC)
 WHERE resolved_at IS NULL;

-- Only changed rows update totals, in the same transaction under the publication
-- lock. A feed of 50 cards never needs to scan comment bodies or reaction lists.
CREATE TABLE public.knowledge_community_totals (
 edition uuid PRIMARY KEY REFERENCES public.knowledge_editions(id) ON DELETE CASCADE,
 likes integer NOT NULL DEFAULT 0 CHECK(likes>=0),
 comments integer NOT NULL DEFAULT 0 CHECK(comments>=0)
);
CREATE TABLE public.knowledge_community_limits (
 actor uuid NOT NULL REFERENCES public.principals(id),
 bucket text NOT NULL,
 started timestamptz NOT NULL,
 used integer NOT NULL,
 PRIMARY KEY(actor,bucket)
);
REVOKE ALL ON public.knowledge_likes,public.knowledge_comments,public.knowledge_comment_reports,
 public.knowledge_community_totals,public.knowledge_community_limits FROM PUBLIC,asalab_app;

-- Same verified links as publication_reaction_same_identity, collected once
-- per request so a reader's account and their seat cannot both vote.
CREATE FUNCTION public.knowledge_community_aliases(p_actor uuid) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(
   SELECT p_actor UNION
   SELECT b.id FROM public.principals a
   JOIN public.learner_identity_links la ON
    ((la.link_kind='account' AND la.account_id=a.account_id) OR
     (la.link_kind='student_seat' AND la.seat_id=a.seat_id))
   JOIN public.learner_identities learner ON learner.id=la.learner_identity_id
    AND learner.tenant_id=la.tenant_id AND learner.school_id=la.school_id
   JOIN public.learner_identity_links lb ON lb.learner_identity_id=la.learner_identity_id
    AND lb.tenant_id=la.tenant_id AND lb.school_id=la.school_id
   JOIN public.principals b ON
    ((lb.link_kind='account' AND lb.account_id=b.account_id) OR
     (lb.link_kind='student_seat' AND lb.seat_id=b.seat_id))
   WHERE a.id=p_actor AND learner.state='active' AND la.status='active' AND la.disabled_at IS NULL
     AND lb.status='active' AND lb.disabled_at IS NULL);
$$;

CREATE FUNCTION public.knowledge_community_budget(p_actor uuid,p_bucket text)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 t timestamptz:=clock_timestamp();
 cutoff timestamptz:=t-CASE WHEN p_bucket='report' THEN interval '1 hour' ELSE interval '1 minute' END;
 capacity integer:=CASE p_bucket WHEN 'like' THEN 60 ELSE 10 END;
BEGIN
 INSERT INTO public.knowledge_community_limits AS l(actor,bucket,started,used)
 VALUES(p_actor,p_bucket,t,1) ON CONFLICT(actor,bucket) DO UPDATE SET
 started=CASE WHEN l.started<=cutoff THEN t ELSE l.started END,
 used=CASE WHEN l.started<=cutoff THEN 1 ELSE l.used+1 END
 WHERE l.started<=cutoff OR l.used<capacity;
 RETURN FOUND;
END;
$$;

CREATE FUNCTION public.knowledge_community_counts(p_actor uuid,p_ids uuid[],p_aliases uuid[])
RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',e.id,'likeCount',COALESCE(t.likes,0),'commentCount',COALESCE(t.comments,0),
   'liked',COALESCE(votes.liked,false),'canLike',COALESCE(votes.liked,false) OR NOT e.author=ANY(p_aliases))
 FROM public.knowledge_editions e LEFT JOIN public.knowledge_community_totals t ON t.edition=e.id
 LEFT JOIN (
   SELECT DISTINCT edition,true liked FROM public.knowledge_likes
   WHERE edition=ANY(p_ids) AND actor=ANY(p_aliases)
 ) votes ON votes.edition=e.id
 WHERE e.id=ANY(p_ids) AND e.state='published'
   AND (e.kind<>'course' OR public.knowledge_visible(e.id,p_actor));
$$;

CREATE FUNCTION public.knowledge_comment_item(c public.knowledge_comments,p_actor uuid,p_aliases uuid[],p_admin boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 -- School roster labels are private, including on a seat linked to an account.
 SELECT jsonb_build_object('id',c.id,'authorName',public.project_publication_author_label(c.author,'Участник'),
   'body',c.body,'date',c.created_at,'edited',c.edited_at IS NOT NULL,'revision',c.revision,
   'mine',c.author=p_actor,'canDelete',c.author=p_actor OR p_admin,'canReport',NOT c.author=ANY(p_aliases),
   'reported',EXISTS(SELECT FROM public.knowledge_comment_reports r
     WHERE r.comment_id=c.id AND r.actor=ANY(p_aliases) AND r.resolved_at IS NULL));
$$;

-- A cursor is the id of the last comment returned, not an offset. Keep its
-- position stable after deletion or dismissal; never expose closed publications.
CREATE FUNCTION public.knowledge_community_page(
 p_actor uuid,p_aliases uuid[],p_admin boolean,p_id uuid,p_before uuid,p_reports boolean
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 boundary timestamptz:='infinity';
 page jsonb;
 totals jsonb;
BEGIN
 IF p_reports THEN
   IF NOT p_admin THEN RETURN '{"error":"forbidden"}'; END IF;
 ELSE
   SELECT * INTO totals FROM public.knowledge_community_counts(p_actor,ARRAY[p_id],p_aliases);
   IF totals IS NULL THEN RETURN '{"error":"not_available"}'; END IF;
   totals:=totals||jsonb_build_object('admin',p_admin,'canComment',public.publication_comment_allowed(p_actor));
 END IF;
 IF p_before IS NOT NULL THEN
   SELECT c.created_at INTO boundary FROM public.knowledge_comments c
   JOIN public.knowledge_editions e ON e.id=c.edition
   WHERE c.id=p_before AND (p_reports OR c.edition=p_id) AND e.state='published'
     AND (e.kind<>'course' OR public.knowledge_visible(e.id,p_actor));
   IF NOT FOUND THEN RETURN '{"error":"validation_error"}'; END IF;
 END IF;
 -- Separate branches keep the page/queue partial indexes usable even after
 -- PostgreSQL switches to a generic cached plan.
 WITH candidates AS MATERIALIZED (
   (SELECT c AS entry,NULL::text AS title,NULL::text AS kind FROM public.knowledge_comments c
    WHERE NOT p_reports AND c.edition=p_id AND c.deleted_at IS NULL
      AND (c.created_at,c.id)<(boundary,p_before)
    ORDER BY c.created_at DESC,c.id DESC LIMIT 21)
   UNION ALL
   (SELECT c AS entry,e.title,e.kind FROM public.knowledge_comments c
    JOIN public.knowledge_editions e ON e.id=c.edition
    WHERE p_reports AND c.deleted_at IS NULL AND c.report_count>0
      AND (c.created_at,c.id)<(boundary,p_before) AND e.state='published'
      AND (e.kind<>'course' OR public.knowledge_visible(e.id,p_actor))
    ORDER BY c.created_at DESC,c.id DESC LIMIT 21)
 ), shown AS (
   SELECT * FROM candidates ORDER BY (entry).created_at DESC,(entry).id DESC LIMIT 20
 )
 SELECT jsonb_build_object('items',COALESCE(jsonb_agg(
    public.knowledge_comment_item(entry,p_actor,p_aliases,p_admin)
    ||CASE WHEN p_reports THEN jsonb_build_object(
      'editionId',(entry).edition,'title',title,'kind',kind,'reportCount',(entry).report_count,
      'reasons',ARRAY(SELECT r.reason FROM public.knowledge_comment_reports r
        WHERE r.comment_id=(entry).id AND r.resolved_at IS NULL ORDER BY r.created_at DESC LIMIT 10))
      ELSE '{}'::jsonb END ORDER BY (entry).created_at DESC,(entry).id DESC),'[]'),
   'nextBefore',CASE WHEN (SELECT count(*) FROM candidates)>20 THEN
      (array_agg((entry).id ORDER BY (entry).created_at,(entry).id))[1] END)
 INTO page FROM shown;
 RETURN COALESCE(totals,'{}'::jsonb)||page;
END;
$$;

CREATE FUNCTION public.knowledge_community_write(
 p_actor uuid,p_aliases uuid[],p_admin boolean,p_id uuid,p_data jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 e public.knowledge_editions%ROWTYPE;
 c public.knowledge_comments%ROWTYPE;
 action text:=p_data->>'action';
 content text:=btrim(p_data->>'body',E' \t\n\r');
 reason text:=btrim(p_data->>'reason',E' \t\n\r');
 vote boolean;
 expected integer;
 delta integer:=0;
 receipt jsonb:='{"ok":true}';
BEGIN
 IF action IS NULL OR action NOT IN ('like','add','edit','report','dismiss','delete') THEN
   RETURN '{"error":"validation_error"}';
 END IF;
 -- Course first, then its public projection, as for publication/moderation.
 PERFORM FROM public.courses WHERE id=p_id FOR SHARE;
 SELECT * INTO e FROM public.knowledge_editions WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR e.state<>'published' OR (e.kind='course' AND NOT public.knowledge_visible(p_id,p_actor))
   THEN RETURN '{"error":"not_available"}'; END IF;
 IF action IN ('add','edit') THEN
   IF NOT public.publication_comment_allowed(p_actor) THEN RETURN '{"error":"forbidden"}'; END IF;
   IF jsonb_typeof(p_data->'body') IS DISTINCT FROM 'string' OR length(content) NOT BETWEEN 1 AND 2000
     THEN RETURN '{"error":"validation_error"}'; END IF;
 END IF;
 IF action='like' THEN
   IF jsonb_typeof(p_data->'liked') IS DISTINCT FROM 'boolean' THEN RETURN '{"error":"validation_error"}'; END IF;
   vote:=(p_data->>'liked')::boolean;
   IF vote AND e.author=ANY(p_aliases) THEN RETURN '{"error":"forbidden"}'; END IF;
   IF vote IS DISTINCT FROM EXISTS(SELECT FROM public.knowledge_likes WHERE edition=p_id AND actor=ANY(p_aliases)) THEN
     IF NOT public.knowledge_community_budget(p_actor,'like') THEN RETURN '{"error":"too_many_requests"}'; END IF;
     IF vote THEN
       INSERT INTO public.knowledge_likes(edition,actor) VALUES(p_id,p_actor);
       INSERT INTO public.knowledge_community_totals AS t(edition,likes) VALUES(p_id,1)
         ON CONFLICT(edition) DO UPDATE SET likes=t.likes+1;
     ELSE
       DELETE FROM public.knowledge_likes WHERE edition=p_id AND actor=ANY(p_aliases);
       GET DIAGNOSTICS delta=ROW_COUNT;
       UPDATE public.knowledge_community_totals SET likes=likes-delta WHERE edition=p_id;
     END IF;
   END IF;
 ELSIF action='add' THEN
   IF p_data->>'mutationId' IS NULL THEN RETURN '{"error":"validation_error"}'; END IF;
   SELECT * INTO c FROM public.knowledge_comments
      WHERE author=p_actor AND mutation_id=(p_data->>'mutationId')::uuid;
   IF FOUND THEN
     IF c.edition<>p_id OR c.body<>content OR c.deleted_at IS NOT NULL THEN RETURN '{"error":"conflict"}'; END IF;
   ELSE
     IF NOT public.knowledge_community_budget(p_actor,'comment') THEN RETURN '{"error":"too_many_requests"}'; END IF;
     INSERT INTO public.knowledge_comments(edition,author,mutation_id,body)
       VALUES(p_id,p_actor,(p_data->>'mutationId')::uuid,content)
       ON CONFLICT(author,mutation_id) DO NOTHING RETURNING * INTO c;
     IF NOT FOUND THEN RETURN '{"error":"conflict"}'; END IF;
     INSERT INTO public.knowledge_community_totals AS t(edition,comments) VALUES(p_id,1)
       ON CONFLICT(edition) DO UPDATE SET comments=t.comments+1;
   END IF;
 ELSE
   expected:=(p_data->>'revision')::integer;
   IF expected IS NULL OR expected<1 THEN RETURN '{"error":"validation_error"}'; END IF;
   SELECT * INTO c FROM public.knowledge_comments
     WHERE edition=p_id AND id=(p_data->>'commentId')::uuid FOR UPDATE;
   IF NOT FOUND THEN RETURN '{"error":"not_available"}'; END IF;
   IF (action='edit' AND c.author<>p_actor) OR (action='delete' AND c.author<>p_actor AND NOT p_admin)
       OR (action='dismiss' AND NOT p_admin) OR (action='report' AND c.author=ANY(p_aliases))
      THEN RETURN '{"error":"forbidden"}'; END IF;
   IF c.deleted_at IS NOT NULL THEN
     IF action<>'delete' THEN RETURN '{"error":"not_available"}'; END IF;
   ELSIF action='report' AND EXISTS (SELECT FROM public.knowledge_comment_reports r
     WHERE r.comment_id=c.id AND r.actor=ANY(p_aliases) AND r.resolved_at IS NULL) THEN
     NULL; -- retry, no second report and no second charge
   ELSIF action='edit' AND c.body=content THEN
     NULL; -- retry of a successful edit
   ELSIF action='dismiss' AND c.report_count=0 THEN
     NULL;
   ELSIF c.revision<>expected THEN
     RETURN '{"error":"conflict"}';
   ELSIF action='edit' THEN
     IF NOT public.knowledge_community_budget(p_actor,'comment') THEN RETURN '{"error":"too_many_requests"}'; END IF;
     UPDATE public.knowledge_comments SET body=content,edited_at=clock_timestamp(),revision=revision+1
       WHERE id=c.id RETURNING * INTO c;
   ELSIF action='report' THEN
     IF jsonb_typeof(p_data->'reason') IS DISTINCT FROM 'string' OR length(reason) NOT BETWEEN 1 AND 500
       THEN RETURN '{"error":"validation_error"}'; END IF;
     IF NOT public.knowledge_community_budget(p_actor,'report') THEN RETURN '{"error":"too_many_requests"}'; END IF;
     INSERT INTO public.knowledge_comment_reports(comment_id,actor,reason) VALUES(c.id,p_actor,reason)
       ON CONFLICT(comment_id,actor) DO UPDATE
       SET reason=excluded.reason,created_at=excluded.created_at,resolved_at=NULL;
     UPDATE public.knowledge_comments SET report_count=report_count+1,revision=revision+1
       WHERE id=c.id RETURNING * INTO c;
   ELSE
     UPDATE public.knowledge_comment_reports SET resolved_at=clock_timestamp()
       WHERE comment_id=c.id AND resolved_at IS NULL;
     UPDATE public.knowledge_comments SET report_count=0,revision=revision+1,
       deleted_at=CASE WHEN action='delete' THEN clock_timestamp() END WHERE id=c.id;
     IF action='delete' THEN
       UPDATE public.knowledge_community_totals SET comments=comments-1 WHERE edition=p_id;
     END IF;
     IF p_admin THEN
       PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'knowledge.comment.'||action,
         'knowledge_comment',c.id::text,'admin_console',NULL,NULL,gen_random_uuid()::text,NULL,'succeeded');
     END IF;
   END IF;
 END IF;
 IF action IN ('add','edit','report') THEN
   receipt:=receipt||jsonb_build_object('item',public.knowledge_comment_item(c,p_actor,p_aliases,p_admin));
 END IF;
 RETURN receipt||(SELECT * FROM public.knowledge_community_counts(p_actor,ARRAY[p_id],p_aliases));
END;
$$;

CREATE FUNCTION public.knowledge_community(
 p_actor uuid,p_hash varchar,p_mode text,p_ids uuid[],p_before uuid,p_data jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 aliases uuid[];
 is_admin boolean;
BEGIN
 IF NOT public.publication_reaction_actor_lock(p_actor,p_hash) THEN RETURN '{"error":"unauthorized"}'; END IF;
 aliases:=public.knowledge_community_aliases(p_actor);
 IF p_mode='counts' AND cardinality(p_ids) BETWEEN 1 AND 50 THEN
   RETURN (SELECT jsonb_build_object('items',COALESCE(jsonb_agg(item),'[]'))
     FROM public.knowledge_community_counts(p_actor,p_ids,aliases) item);
 END IF;
 is_admin:=public.admin_authorized_role(p_actor,'platform',NULL) IS NOT DISTINCT FROM 'platform_admin';
 IF p_mode='reports' OR (p_mode='discussion' AND cardinality(p_ids)=1) THEN
   RETURN public.knowledge_community_page(p_actor,aliases,is_admin,p_ids[1],p_before,p_mode='reports');
 ELSIF p_mode='write' AND cardinality(p_ids)=1 THEN
   RETURN public.knowledge_community_write(p_actor,aliases,is_admin,p_ids[1],p_data);
 END IF;
 RETURN '{"error":"validation_error"}';
END;
$$;
REVOKE ALL ON FUNCTION public.knowledge_community_aliases(uuid),
 public.knowledge_community_budget(uuid,text),
 public.knowledge_community_counts(uuid,uuid[],uuid[]),
 public.knowledge_comment_item(public.knowledge_comments,uuid,uuid[],boolean),
 public.knowledge_community_page(uuid,uuid[],boolean,uuid,uuid,boolean),
 public.knowledge_community_write(uuid,uuid[],boolean,uuid,jsonb),
 public.knowledge_community(uuid,varchar,text,uuid[],uuid,jsonb) FROM PUBLIC,asalab_app;
GRANT EXECUTE ON FUNCTION public.knowledge_community(uuid,varchar,text,uuid[],uuid,jsonb) TO asalab_app;
