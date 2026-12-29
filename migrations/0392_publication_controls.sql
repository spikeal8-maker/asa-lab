-- The publication owns a frozen version and preview. Moving a private draft
-- to the trash must not unpublish it or invalidate editorial decisions.
-- Keep retention in the private lifecycle table, never on a writable draft.
ALTER TABLE public.project_publication_editorial_lifecycle
    ADD COLUMN retained_in_trash boolean NOT NULL DEFAULT false;

-- There is deliberately no backfill. Historical trash and archive → trash
-- transitions remain invisible until restored by their owner.
CREATE OR REPLACE FUNCTION public.project_publication_editorial_project_policy_bump()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_publication uuid;
BEGIN
    IF OLD.project_scope IS NOT DISTINCT FROM NEW.project_scope
       AND OLD.classroom_id IS NOT DISTINCT FROM NEW.classroom_id
       AND OLD.owner_principal_id IS NOT DISTINCT FROM NEW.owner_principal_id
       AND OLD.tenant_id = NEW.tenant_id
       AND ((OLD.status = 'active' AND NEW.status = 'trashed')
            OR (OLD.status = 'trashed' AND NEW.status = 'active')) THEN
        SELECT state.id INTO v_publication
          FROM public.project_publication_state state
          JOIN public.project_publication_revisions revision
            ON revision.id = state.current_revision_id AND revision.publication_id = state.id
         WHERE state.project_id = NEW.id AND state.tenant_id = NEW.tenant_id
           AND state.owner_principal_id = NEW.owner_principal_id
           AND state.state = 'public' AND revision.schema_version = 2
         FOR UPDATE OF state;
        IF FOUND THEN
            UPDATE public.project_publication_editorial_lifecycle
               SET retained_in_trash = (NEW.status = 'trashed')
             WHERE publication_id = v_publication
               AND (NEW.status = 'trashed' OR retained_in_trash);
            IF FOUND THEN RETURN NEW; END IF;
            IF NEW.status = 'trashed' THEN
                -- A publication predating 0238 may still have the implicit
                -- epoch zero. Carry only its matching decisions into epoch one.
                INSERT INTO public.project_publication_editorial_lifecycle
                    (publication_id, lifecycle_version, retained_in_trash)
                VALUES (v_publication, 1, true)
                ON CONFLICT (publication_id) DO NOTHING;
                IF FOUND THEN
                    UPDATE public.project_publication_pin SET lifecycle_version = 1
                     WHERE publication_id = v_publication AND lifecycle_version = 0;
                    UPDATE public.project_publication_editorial SET lifecycle_version = 1
                     WHERE publication_id = v_publication AND lifecycle_version = 0;
                ELSE
                    UPDATE public.project_publication_editorial_lifecycle SET retained_in_trash = true
                     WHERE publication_id = v_publication;
                END IF;
                RETURN NEW;
            END IF;
        END IF;
    END IF;
    INSERT INTO public.project_publication_editorial_lifecycle AS epoch
        (publication_id, lifecycle_version)
    SELECT state.id, 1 FROM public.project_publication_state state WHERE state.project_id = NEW.id
    ON CONFLICT (publication_id) DO UPDATE
       SET lifecycle_version = epoch.lifecycle_version + 1, retained_in_trash = false;
    RETURN NEW;
END;
$$;

-- Share the existing owner, Seat, Learning and classroom protections.
-- Only frozen public reads may follow a retained trash transition. Neither
-- publishing a new version nor distributing a private draft gets that option.
CREATE FUNCTION public.project_publication_source_reason(p_project_id uuid, p_frozen boolean)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE p record;
BEGIN
    SELECT project.*, actor.kind, account.status AS account_status INTO p
      FROM public.projects project
      JOIN public.principals actor ON actor.id = project.owner_principal_id
      LEFT JOIN public.accounts account ON account.id = actor.account_id
     WHERE project.id = p_project_id;
    IF NOT FOUND THEN RETURN 'not_available'; END IF;
    IF EXISTS (SELECT 1 FROM public.learning_project_origins WHERE project_id = p_project_id)
       OR EXISTS (SELECT 1 FROM public.learning_legacy_project_origins WHERE project_id = p_project_id)
       OR EXISTS (SELECT 1 FROM public.classroom_assignment_work WHERE project_id = p_project_id)
    THEN RETURN 'learning_work_protected'; END IF;
    IF EXISTS (SELECT 1 FROM public.project_writer_evidence evidence
               WHERE evidence.project_id = p_project_id AND evidence.writer_operation = 'classroom_private')
    THEN RETURN 'publication_forbidden'; END IF;
    IF p.status <> 'active' THEN
        IF p_frozen IS NOT TRUE OR p.status <> 'trashed' OR NOT EXISTS (
            SELECT 1 FROM public.project_publication_state state
            JOIN public.project_publication_editorial_lifecycle epoch ON epoch.publication_id = state.id
            WHERE state.project_id = p_project_id AND state.tenant_id = p.tenant_id
              AND state.owner_principal_id = p.owner_principal_id
              AND epoch.retained_in_trash
        ) THEN RETURN 'publication_forbidden'; END IF;
    END IF;
    IF p.kind = 'account' AND p.account_status = 'active'
       AND p.project_scope = 'personal' AND p.classroom_id IS NULL THEN RETURN NULL; END IF;
    IF p.kind = 'student_seat'
       AND ((p.project_scope = 'classroom' AND p.classroom_id IS NOT NULL)
            OR (p.project_scope = 'personal' AND p.classroom_id IS NULL))
       AND p.module_key NOT IN ('chess','checkers')
       AND public.project_publication_seat_active(p.owner_principal_id,p.tenant_id,p.classroom_id)
    THEN RETURN NULL; END IF;
    RETURN 'publication_forbidden';
END;
$$;

CREATE OR REPLACE FUNCTION public.project_publication_policy_reason(p_project_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT public.project_publication_source_reason(p_project_id, false);
$$;

CREATE FUNCTION public.project_publication_frozen_reason(p_project_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT public.project_publication_source_reason(p_project_id, true);
$$;

CREATE OR REPLACE FUNCTION public.project_publication_readable(p_publication_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.project_publication_state state
        JOIN public.project_publication_revisions revision
          ON revision.id = state.current_revision_id AND revision.publication_id = state.id
        JOIN public.projects project ON project.id = state.project_id AND project.tenant_id = state.tenant_id
          AND project.owner_principal_id = state.owner_principal_id
        WHERE state.id = p_publication_id AND state.state = 'public'
          AND revision.schema_version = 2
          AND NOT EXISTS (
              SELECT 1 FROM public.project_publication_moderation moderation
              WHERE moderation.publication_id = state.id AND moderation.hidden
          )
          AND public.project_publication_frozen_reason(state.project_id) IS NULL
          AND NOT public.classroom_gallery_project_safe_mode(state.project_id)
          AND NOT EXISTS (
              SELECT 1 FROM public.classroom_gallery_safe_mode_revocations revoked
              WHERE revoked.publication_id = state.id
          )
    );
$$;
REVOKE ALL ON FUNCTION public.project_publication_source_reason(uuid,boolean),
    public.project_publication_policy_reason(uuid), public.project_publication_frozen_reason(uuid),
    public.project_publication_readable(uuid) FROM PUBLIC, asalab_app;

-- An explicit admin removal revokes distribution and locks re-publication.
-- Restoring moderation only releases that lock, it never publishes on the owner's behalf.
ALTER TABLE public.project_publication_moderation ADD COLUMN removed_version integer;

-- Expose the removal lock to the owner without treating a temporary hide as a ban.
CREATE OR REPLACE FUNCTION public.project_publication_status(p_principal_id uuid, p_project_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_reason text; v_publication jsonb; v_moderation_reason text;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.projects project
        JOIN public.principals actor ON actor.id = project.owner_principal_id
        LEFT JOIN public.accounts account ON account.id = actor.account_id
        WHERE project.id = p_project_id AND actor.id = p_principal_id
 AND ((actor.kind='account' AND account.status='active') OR public.project_publication_seat_active(actor.id,project.tenant_id,project.classroom_id))
    ) THEN RETURN NULL; END IF;

    v_reason := public.project_publication_policy_reason(p_project_id);
    IF EXISTS (
        SELECT 1 FROM public.project_publication_state s
        JOIN public.project_publication_moderation m ON m.publication_id=s.id
        WHERE s.project_id=p_project_id AND s.owner_principal_id=p_principal_id
          AND m.hidden AND m.removed_version=m.moderation_version
    ) THEN v_reason := 'publication_removed'; END IF;
    -- Report the same eligibility as the canonical publication write guard.
    -- Existing revoked publications cannot be silently republished after OFF.
    IF v_reason IS NULL AND (
        public.classroom_gallery_project_safe_mode(p_project_id)
        OR EXISTS (
            SELECT 1 FROM public.classroom_gallery_safe_mode_revocations revoked
            WHERE revoked.project_id = p_project_id
        )
    ) THEN v_reason := 'classroom_safe_mode'; END IF;
    IF v_reason IS NULL AND NOT public.project_distribution_allowed(p_project_id,'publish') THEN v_reason:='publication_forbidden'; END IF;
    IF v_reason IS NULL AND NOT EXISTS (
        SELECT 1 FROM public.project_drafts draft
        JOIN public.project_snapshots snapshot
          ON snapshot.project_id = draft.project_id AND snapshot.tenant_id = draft.tenant_id
         AND snapshot.source_revision = draft.revision
        WHERE draft.project_id = p_project_id
    ) THEN v_reason := 'preview_required'; END IF;

    SELECT jsonb_build_object(
        'publicationId', state.id, 'revisionId', revision.id,
        'revisionNo', revision.revision_no, 'versionNo', version.version_no,
        'state', state.state, 'publishedAt', revision.published_at,
        'publicPath', CASE WHEN public.project_publication_readable(state.id)
                          THEN '#/public-projects/' || state.id::text ELSE NULL END
    ) INTO v_publication
    FROM public.project_publication_state state
    JOIN public.project_publication_revisions revision
      ON revision.id = state.current_revision_id AND revision.publication_id = state.id
    JOIN public.project_versions version ON version.id = revision.project_version_id
    WHERE state.project_id = p_project_id AND state.owner_principal_id = p_principal_id
      AND revision.schema_version = 2;

    v_moderation_reason := public.project_publication_owner_moderation_reason(p_principal_id, p_project_id);
    RETURN jsonb_build_object('publication', v_publication,
                              'canPublish', v_reason IS NULL, 'reasonCode', v_reason)
        || CASE WHEN v_publication IS NOT NULL THEN jsonb_build_object('acquisition', (SELECT jsonb_build_object('allowed',s.acquisition_allowed,'version',s.acquisition_version) FROM public.project_publication_state s WHERE s.project_id=p_project_id AND s.owner_principal_id=p_principal_id)) ELSE '{}'::jsonb END
        || CASE WHEN v_moderation_reason IS NOT NULL
                THEN jsonb_build_object('moderationReason', v_moderation_reason)
                ELSE '{}'::jsonb END;
END;
$$;

CREATE FUNCTION public.project_publication_check_removed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.state = 'public' AND EXISTS (
        SELECT 1 FROM public.project_publication_moderation
        WHERE publication_id = NEW.id AND hidden AND removed_version = moderation_version
    ) THEN RAISE EXCEPTION 'publication_forbidden' USING ERRCODE = 'P5P01'; END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.project_publication_check_removed() FROM PUBLIC, asalab_app;
CREATE TRIGGER project_publication_removed_guard
BEFORE UPDATE OF state, current_revision_id ON public.project_publication_state
FOR EACH ROW EXECUTE FUNCTION public.project_publication_check_removed();

CREATE FUNCTION public.admin_publication_remove(
    p_actor uuid, p_publication uuid, p_revision uuid, p_version integer, p_reason text, p_request varchar
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_project uuid; v_state public.project_publication_state; v_at timestamptz;
BEGIN
    IF public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin'
        THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    IF p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500
        OR p_request IS NULL OR length(trim(p_request)) NOT BETWEEN 1 AND 128
        OR p_version IS NULL OR p_version NOT BETWEEN 0 AND 2147483646 OR p_revision IS NULL
        THEN RAISE EXCEPTION 'invalid removal' USING ERRCODE='22023'; END IF;
    SELECT project_id INTO v_project FROM public.project_publication_state WHERE id=p_publication;
    PERFORM 1 FROM public.projects WHERE id=v_project FOR UPDATE;
    SELECT * INTO v_state FROM public.project_publication_state WHERE id=p_publication FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.project_publication_revisions r
        WHERE r.id=v_state.current_revision_id AND r.publication_id=v_state.id AND r.schema_version=2
    ) THEN RAISE EXCEPTION 'unsupported publication' USING ERRCODE='P5P04'; END IF;
    IF v_state.state <> 'public' OR v_state.current_revision_id IS DISTINCT FROM p_revision
        OR p_version <> COALESCE((SELECT moderation_version FROM public.project_publication_moderation
            WHERE publication_id=p_publication), 0)
        THEN RAISE EXCEPTION 'publication changed' USING ERRCODE='40001'; END IF;
    v_at:=clock_timestamp();
    INSERT INTO public.project_publication_moderation
        (publication_id,hidden,moderation_version,removed_version,reason,acted_at,actor_principal_id)
    VALUES(p_publication,true,p_version+1,p_version+1,trim(p_reason),v_at,p_actor)
    ON CONFLICT (publication_id) DO UPDATE SET
        hidden=true, moderation_version=EXCLUDED.moderation_version,
        removed_version=EXCLUDED.removed_version, reason=EXCLUDED.reason,
        acted_at=v_at, actor_principal_id=p_actor;
    UPDATE public.project_publication_state SET state='revoked',revoked_at=v_at WHERE id=p_publication;
    DELETE FROM public.project_publications WHERE project_id=v_project;
    PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'publication.remove',
        'project_publication',p_publication::varchar,'publication_moderation',trim(p_reason)::varchar,
        NULL,p_request,NULL,'succeeded',p_version::bigint,(p_version+1)::bigint);
    RETURN jsonb_build_object('publicationId',p_publication,'state','revoked','hidden',true,
        'removed',true,'moderationVersion',p_version+1,'reason',trim(p_reason),'moderatedAt',v_at);
END;
$$;

-- A private draft is never a source of metadata, geometry, runtime or preview for this operation.
CREATE FUNCTION public.project_publication_card_edit(
    p_actor uuid, p_publication uuid, p_revision uuid, p_version integer, p_metadata jsonb,
    p_admin boolean, p_reason text, p_request varchar
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_project uuid; s public.project_publication_state; r public.project_publication_revisions;
    v_id uuid; v_no integer; v_title text; v_description text; v_tags text[]; v_license text;
BEGIN
    IF p_admin IS NULL OR p_actor IS NULL OR (p_admin AND
        public.admin_authorized_role(p_actor,'platform',NULL) IS DISTINCT FROM 'platform_admin')
        THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    IF p_admin AND (p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500
        OR p_request IS NULL OR length(trim(p_request)) NOT BETWEEN 1 AND 128)
        THEN RAISE EXCEPTION 'invalid audit' USING ERRCODE='22023'; END IF;
    SELECT project_id INTO v_project FROM public.project_publication_state
      WHERE id=p_publication AND (p_admin OR owner_principal_id=p_actor);
    PERFORM 1 FROM public.projects WHERE id=v_project FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO s FROM public.project_publication_state WHERE id=p_publication FOR UPDATE;
    SELECT * INTO r FROM public.project_publication_revisions WHERE id=s.current_revision_id AND publication_id=s.id;
    IF NOT FOUND OR r.schema_version<>2 OR
        (NOT p_admin AND (s.owner_principal_id<>p_actor OR r.published_by_principal_id<>p_actor))
        THEN RETURN NULL; END IF;
    -- Learner approvals (including a reviewed Scratch runtime) bind the exact revision.
    IF NOT EXISTS (
        SELECT 1 FROM public.projects p JOIN public.principals a ON a.id=p.owner_principal_id
        WHERE p.id=s.project_id AND p.tenant_id=s.tenant_id AND p.owner_principal_id=s.owner_principal_id
        AND a.kind='account' AND a.id=r.published_by_principal_id
    ) OR public.project_publication_frozen_reason(v_project) IS NOT NULL
       OR public.classroom_gallery_project_safe_mode(v_project)
       OR EXISTS (SELECT 1 FROM public.classroom_gallery_safe_mode_revocations WHERE publication_id=s.id)
        THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    IF s.state<>'public' OR s.current_revision_id IS DISTINCT FROM p_revision
        OR p_version IS DISTINCT FROM COALESCE((SELECT moderation_version
            FROM public.project_publication_moderation WHERE publication_id=s.id),0)
        THEN RAISE EXCEPTION 'publication changed' USING ERRCODE='40001'; END IF;
    IF jsonb_typeof(p_metadata) IS DISTINCT FROM 'object'
        OR p_metadata - ARRAY['title','description','tags','license'] <> '{}'::jsonb
        OR jsonb_typeof(p_metadata->'title') IS DISTINCT FROM 'string'
        OR COALESCE(jsonb_typeof(p_metadata->'description'),'') NOT IN ('string','null')
        OR jsonb_typeof(p_metadata->'tags') IS DISTINCT FROM 'array'
        OR jsonb_typeof(p_metadata->'license') IS DISTINCT FROM 'string'
        THEN RAISE EXCEPTION 'invalid metadata' USING ERRCODE='22023'; END IF;
    v_title:=trim(p_metadata->>'title');
    v_description:=nullif(trim(p_metadata->>'description'),'');
    v_license:=p_metadata->>'license';
    IF length(v_title) NOT BETWEEN 1 AND 255 OR length(v_description)>2000
        OR v_license NOT IN ('reserved','public-domain','cc-by','cc-by-sa','cc-by-nc')
        OR jsonb_array_length(p_metadata->'tags')>10 OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_metadata->'tags') tag
            WHERE jsonb_typeof(tag)<>'string' OR length(trim(tag #>> '{}')) NOT BETWEEN 1 AND 32
        ) THEN RAISE EXCEPTION 'invalid metadata' USING ERRCODE='22023'; END IF;
    IF p_admin AND v_license IS DISTINCT FROM r.license
        THEN RAISE EXCEPTION 'owner license required' USING ERRCODE='42501'; END IF;
    SELECT ARRAY(SELECT DISTINCT lower(trim(value)) FROM jsonb_array_elements_text(p_metadata->'tags')
                 ORDER BY 1) INTO v_tags;
    IF (v_title,v_description,v_tags,v_license) IS NOT DISTINCT FROM (r.title::text,r.description,r.tags,r.license::text)
        THEN RETURN jsonb_build_object('revisionId',r.id); END IF;
    SELECT max(revision_no)+1 INTO v_no FROM public.project_publication_revisions WHERE publication_id=s.id;
    INSERT INTO public.project_publication_revisions
        (publication_id,tenant_id,project_id,revision_no,project_version_id,title,summary,description,
         tags,license,preview_snapshot_revision,published_by_principal_id,schema_version,module_key,
         author_label,preview_image,preview_content_type,preview_width,preview_height)
    VALUES(s.id,s.tenant_id,s.project_id,v_no,r.project_version_id,v_title,left(v_description,240),
        v_description,v_tags,v_license,r.preview_snapshot_revision,r.published_by_principal_id,2,
        r.module_key,r.author_label,r.preview_image,r.preview_content_type,r.preview_width,r.preview_height)
    RETURNING id INTO v_id;
    UPDATE public.project_publication_state SET current_revision_id=v_id WHERE id=s.id;
    UPDATE public.project_publications SET title=v_title WHERE project_id=s.project_id AND tenant_id=s.tenant_id;
    IF p_admin THEN
        PERFORM public.admin_append_audit_event(p_actor,'platform',NULL,'publication.edit',
            'project_publication',s.id::varchar,'publication_moderation',trim(p_reason)::varchar,
            NULL,p_request,NULL,'succeeded',r.revision_no::bigint,v_no::bigint);
    END IF;
    RETURN jsonb_build_object('revisionId',v_id);
END;
$$;

-- The active source is required only for a new snapshot. Never reveal project ids
-- in the public or moderation DTO. These two readers are owner projections.
CREATE OR REPLACE FUNCTION public.project_publication_owner_editor(p_principal_id uuid, p_publication_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object('projectId',p.id,'moduleKey',p.module_key,'sourceStatus',p.status,
        'moderationVersion',COALESCE(m.moderation_version,0),'canEdit',a.kind='account')
      FROM public.project_publication_state s
      JOIN public.project_publication_revisions r ON r.publication_id=s.id AND r.id=s.current_revision_id
      JOIN public.projects p ON p.id=s.project_id AND p.tenant_id=s.tenant_id
      JOIN public.principals a ON a.id=s.owner_principal_id
      LEFT JOIN public.project_publication_moderation m ON m.publication_id=s.id
     WHERE s.id=p_publication_id AND s.owner_principal_id=p_principal_id AND s.state='public'
       AND p.owner_principal_id=p_principal_id AND r.published_by_principal_id=p_principal_id
       AND public.project_publication_readable(s.id)
$$;

CREATE FUNCTION public.project_publication_mine(p_actor uuid,p_offset integer,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 1000000 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
        THEN RAISE EXCEPTION 'invalid page' USING ERRCODE='22023'; END IF;
    RETURN (WITH page AS (
        SELECT s.id,s.project_id,p.status AS source_status,s.state,r.id AS revision_id,
               r.revision_no,v.version_no,r.title,r.description,r.tags,r.license,r.module_key,
               r.published_at,m.hidden,m.moderation_version,m.reason,m.removed_version,
               a.kind='account' AND s.state='public' AND public.project_publication_frozen_reason(p.id) IS NULL
                   AND NOT public.classroom_gallery_project_safe_mode(p.id)
                   AND NOT EXISTS (SELECT 1 FROM public.classroom_gallery_safe_mode_revocations WHERE publication_id=s.id) AS editable
          FROM public.project_publication_state s
          JOIN public.projects p ON p.id=s.project_id AND p.tenant_id=s.tenant_id
          JOIN public.principals a ON a.id=p.owner_principal_id
          LEFT JOIN public.accounts account ON account.id=a.account_id
          JOIN public.project_publication_revisions r ON r.publication_id=s.id AND r.id=s.current_revision_id
          JOIN public.project_versions v ON v.id=r.project_version_id
          LEFT JOIN public.project_publication_moderation m ON m.publication_id=s.id
         WHERE s.owner_principal_id=p_actor AND p.owner_principal_id=p_actor
           AND r.published_by_principal_id=p_actor AND r.schema_version=2
           AND (s.state='public' OR (m.hidden AND m.removed_version=m.moderation_version))
           AND ((a.kind='account' AND account.status='active')
                OR public.project_publication_seat_active(a.id,p.tenant_id,p.classroom_id))
         ORDER BY r.published_at DESC,s.id LIMIT p_limit+1 OFFSET p_offset
    ), numbered AS (SELECT *,row_number() OVER (ORDER BY published_at DESC,id) AS n FROM page)
    SELECT jsonb_build_object('hasMore',count(*)>p_limit,'items',COALESCE(jsonb_agg(jsonb_build_object(
        'publicationId',id,'projectId',project_id,'sourceStatus',source_status,'state',state,
        'revisionId',revision_id,'revisionNo',revision_no,'versionNo',version_no,'title',title,
        'description',description,'tags',tags,'license',license,'moduleKey',module_key,
        'publicPath',CASE WHEN public.project_publication_readable(id) THEN '#/public-projects/' || id::text END,
        'moderationVersion',COALESCE(moderation_version,0),'hidden',COALESCE(hidden,false),
        'removed',COALESCE(hidden AND removed_version=moderation_version,false),
        'reason',reason,'canEdit',editable) ORDER BY n) FILTER (WHERE n<=p_limit),'[]'::jsonb)) FROM numbered);
END;
$$;

-- Compare the current public pointer under the same lock as the original
-- writers. A seat must acquire its identity locks before the project lock.
CREATE FUNCTION public.project_publication_publish_checked(
    p_actor uuid,p_project uuid,p_metadata jsonb,p_revision uuid,p_hash text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF p_hash IS NOT NULL THEN
        RETURN public.project_publication_publish_seat(p_actor,p_project,p_metadata,p_hash::varchar);
    END IF;
    PERFORM 1 FROM public.projects WHERE id=p_project AND owner_principal_id=p_actor FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_revision IS DISTINCT FROM (
        SELECT r.id FROM public.project_publication_state s
        JOIN public.project_publication_revisions r ON r.id=s.current_revision_id AND r.publication_id=s.id
        WHERE s.project_id=p_project AND s.owner_principal_id=p_actor AND r.schema_version=2 AND s.state='public'
    ) THEN RAISE EXCEPTION 'publication changed' USING ERRCODE='40001'; END IF;
    RETURN public.project_publication_publish(p_actor,p_project,p_metadata);
END;
$$;

CREATE FUNCTION public.project_publication_revoke_checked(
    p_actor uuid,p_project uuid,p_revision uuid,p_hash text
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_seat record;
BEGIN
    IF p_hash IS NOT NULL THEN
        SELECT p.tenant_id,t.classroom_id,t.id INTO v_seat FROM public.projects p
          JOIN public.principals a ON a.id=p.owner_principal_id AND a.kind='student_seat'
          JOIN public.classroom_student_seats t ON t.id=a.seat_id AND t.tenant_id=p.tenant_id
         WHERE p.id=p_project AND a.id=p_actor;
        IF NOT FOUND OR public.project_distribution_identity_lock(p_actor,v_seat.tenant_id,
            v_seat.classroom_id,v_seat.id,p_hash::varchar) IS NULL THEN RETURN false; END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.principals a JOIN public.accounts account ON account.id=a.account_id
        WHERE a.id=p_actor AND a.kind='account' AND account.status='active') THEN RETURN false; END IF;
    PERFORM 1 FROM public.projects WHERE id=p_project AND owner_principal_id=p_actor FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM 1 FROM public.project_publication_state WHERE project_id=p_project AND owner_principal_id=p_actor
        AND state='public' AND current_revision_id=p_revision FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'publication changed' USING ERRCODE='40001'; END IF;
    RETURN public.project_publication_revoke(p_actor,p_project);
END;
$$;

CREATE FUNCTION public.admin_publication_page(p_actor uuid, p_offset integer, p_limit integer,p_query text,p_filter text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_items jsonb; v_more boolean;
BEGIN
    IF public.admin_authorized_role(p_actor, 'platform', NULL) IS DISTINCT FROM 'platform_admin' THEN
        RAISE EXCEPTION 'administrative scope denied' USING ERRCODE = '42501';
    END IF;
    IF p_query IS NULL OR length(p_query)>120 OR p_filter IS NULL
       OR p_filter NOT IN ('all','visible','hidden','removed') OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 1000000
       OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
        RAISE EXCEPTION 'invalid page' USING ERRCODE = '22023';
    END IF;
    WITH page AS (
        SELECT state.id, revision.id AS revision_id, revision.title, public.project_publication_author_label(revision.published_by_principal_id, revision.author_label) AS author_label,
               COALESCE(revision.module_key, 'legacy') AS module_key,
               revision.published_at, revision.schema_version, state.state,
               revision.description, revision.tags, revision.license, revision.revision_no,
               COALESCE(moderation.hidden AND moderation.removed_version=moderation.moderation_version,false) AS removed,
               (revision.schema_version=2 AND state.state='public'
                AND revision.published_by_principal_id=state.owner_principal_id
                AND EXISTS (SELECT 1 FROM public.principals a WHERE a.id=state.owner_principal_id AND a.kind='account')
                AND public.project_publication_frozen_reason(state.project_id) IS NULL
                AND NOT public.classroom_gallery_project_safe_mode(state.project_id)
                AND NOT EXISTS (SELECT 1 FROM public.classroom_gallery_safe_mode_revocations WHERE publication_id=state.id)
               ) AS can_edit,
               COALESCE(moderation.hidden, false) AS hidden,
               COALESCE(moderation.moderation_version, 0) AS moderation_version, moderation.reason, moderation.acted_at,
               COALESCE(editorial.editorial_version,0) AS editorial_version,
               COALESCE(pin.pin_version,0) AS pin_version,
               COALESCE(epoch.lifecycle_version,0) AS lifecycle_version,
               (COALESCE(editorial.featured,false) AND editorial.revision_id = revision.id
                 AND editorial.moderation_version = COALESCE(moderation.moderation_version,0)
                 AND editorial.lifecycle_version = COALESCE(epoch.lifecycle_version,0)
                 AND NOT COALESCE(moderation.hidden,false)
                 AND public.project_publication_readable(state.id)) AS featured,
               public.project_publication_pinned(state.id, revision.id) AS pinned,
               (state.state = 'public' AND NOT COALESCE(moderation.hidden,false)
                 AND public.project_publication_readable(state.id)) AS editorial_eligible
          FROM public.project_publication_state state
          JOIN public.project_publication_revisions revision
            ON revision.id = state.current_revision_id AND revision.publication_id = state.id
          LEFT JOIN public.project_publication_moderation moderation ON moderation.publication_id = state.id
          LEFT JOIN public.project_publication_editorial editorial ON editorial.publication_id = state.id
          LEFT JOIN public.project_publication_pin pin ON pin.publication_id = state.id
          LEFT JOIN public.project_publication_editorial_lifecycle epoch ON epoch.publication_id = state.id
         WHERE (state.state = 'public' OR moderation.hidden)
           AND (trim(p_query)='' OR strpos(lower(revision.title),lower(trim(p_query)))>0
                OR strpos(lower(public.project_publication_author_label(
                    revision.published_by_principal_id, revision.author_label)),lower(trim(p_query)))>0
                OR state.id::text=lower(trim(p_query)))
           AND CASE p_filter
               WHEN 'visible' THEN public.project_publication_readable(state.id)
               WHEN 'hidden' THEN moderation.hidden AND moderation.removed_version IS DISTINCT FROM moderation.moderation_version
               WHEN 'removed' THEN moderation.hidden AND moderation.removed_version=moderation.moderation_version
               ELSE true END
         ORDER BY revision.published_at DESC, state.id
         LIMIT p_limit + 1 OFFSET p_offset
    ), numbered AS (
        SELECT *, row_number() OVER (ORDER BY published_at DESC, id) AS n FROM page
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'publicationId', id, 'revisionId', revision_id, 'title', title,
        'description',description,'tags',tags,'license',license,'revisionNo',revision_no,
        'removed',removed,'canEdit',can_edit,
        'schemaVersion', schema_version, 'moderationSupported', schema_version = 2,
        'authorLabel', author_label, 'moduleKey', module_key, 'publishedAt', published_at,
        'state', state, 'hidden', hidden, 'moderationVersion', moderation_version,
        'reason', reason, 'moderatedAt', acted_at,
        'featured', featured, 'editorialEligible', editorial_eligible,
        'pinned', pinned, 'pinVersion', pin_version,
        'editorialVersion', editorial_version, 'lifecycleVersion', lifecycle_version)
        ORDER BY n) FILTER (WHERE n <= p_limit), '[]'::jsonb), count(*) > p_limit
      INTO v_items, v_more FROM numbered;
    RETURN jsonb_build_object('items', v_items, 'nextOffset', CASE WHEN v_more THEN p_offset + p_limit END);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_publications_list(p_actor uuid,p_offset integer,p_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT public.admin_publication_page(p_actor,p_offset,p_limit,'','all')
$$;

CREATE FUNCTION public.admin_publications_filtered(p_actor uuid,p_offset integer,p_limit integer,p_query text,p_filter text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; stats jsonb;
BEGIN
    result:=public.admin_publication_page(p_actor,p_offset,p_limit,p_query,p_filter);
    stats:=public.admin_publication_reactions_read(p_actor,
        ARRAY(SELECT (item->>'publicationId')::uuid FROM jsonb_array_elements(result->'items') item));
    RETURN jsonb_set(result,'{items}',COALESCE((SELECT jsonb_agg(item || COALESCE(stats->(item->>'publicationId'),'{}'::jsonb) ORDER BY n)
        FROM jsonb_array_elements(result->'items') WITH ORDINALITY AS page(item,n)),'[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_publication_page(uuid,integer,integer,text,text) FROM PUBLIC,asalab_app;
REVOKE ALL ON FUNCTION public.admin_publication_remove(uuid,uuid,uuid,integer,text,varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_publication_remove(uuid,uuid,uuid,integer,text,varchar) TO asalab_app;
REVOKE ALL ON FUNCTION public.project_publication_card_edit(uuid,uuid,uuid,integer,jsonb,boolean,text,varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.project_publication_card_edit(uuid,uuid,uuid,integer,jsonb,boolean,text,varchar) TO asalab_app;
REVOKE ALL ON FUNCTION public.project_publication_mine(uuid,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.project_publication_mine(uuid,integer,integer) TO asalab_app;
REVOKE ALL ON FUNCTION public.project_publication_publish_checked(uuid,uuid,jsonb,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.project_publication_publish_checked(uuid,uuid,jsonb,uuid,text) TO asalab_app;
REVOKE ALL ON FUNCTION public.project_publication_revoke_checked(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.project_publication_revoke_checked(uuid,uuid,uuid,text) TO asalab_app;
REVOKE ALL ON FUNCTION public.admin_publications_filtered(uuid,integer,integer,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_publications_filtered(uuid,integer,integer,text,text) TO asalab_app;
