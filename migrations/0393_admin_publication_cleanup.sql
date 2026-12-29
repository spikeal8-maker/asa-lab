-- Keep retired publications, immutable revisions and their moderation history.
-- The working list excludes removals before paging. The separate removed list
-- remains accessible to platform administrators for review and unlocking.
-- CREATE OR REPLACE preserves the grants and private helpers from 0236/0392.
CREATE OR REPLACE FUNCTION public.admin_publication_remove(
    p_actor uuid, p_publication uuid, p_revision uuid, p_version integer, p_reason text, p_request varchar
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_project uuid;
    v_state public.project_publication_state;
    v_moderation public.project_publication_moderation;
    v_at timestamptz;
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
        WHERE r.id=v_state.current_revision_id AND r.publication_id=v_state.id AND r.schema_version IN (1,2)
    ) THEN RAISE EXCEPTION 'unsupported publication' USING ERRCODE='P5P04'; END IF;
    -- Publish, withdraw and moderation all serialize on the same project and state.
    -- A hidden listing can already have been withdrawn or changed to link-only.
    -- Never turn an ordinary private project into a moderation case.
    SELECT * INTO v_moderation FROM public.project_publication_moderation
     WHERE publication_id=p_publication;
    IF NOT (v_state.state='public'
            OR (v_state.state IN ('revoked','unlisted') AND COALESCE(v_moderation.hidden,false)))
        OR (v_moderation.hidden AND v_moderation.removed_version=v_moderation.moderation_version)
        OR v_state.current_revision_id IS DISTINCT FROM p_revision
        OR p_version <> COALESCE(v_moderation.moderation_version,0)
        OR EXISTS (
            SELECT 1 FROM public.administrative_audit_events
             WHERE actor_principal_id=p_actor AND request_id=trim(p_request)
               AND action IN ('publication.hide','publication.restore','publication.remove')
        )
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

CREATE OR REPLACE FUNCTION public.admin_publication_transition(
    p_actor uuid, p_publication uuid, p_hidden boolean, p_reason text,
    p_request_id varchar, p_expected_version integer, p_expected_revision uuid
)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_project uuid; v_revision uuid; v_before boolean; v_version integer; v_at timestamptz;
    v_public boolean;
BEGIN
    IF public.admin_authorized_role(p_actor, 'platform', NULL) IS DISTINCT FROM 'platform_admin' THEN
        RAISE EXCEPTION 'administrative scope denied' USING ERRCODE = '42501';
    END IF;
    IF p_hidden IS NULL OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500
       OR p_request_id IS NULL OR length(trim(p_request_id)) NOT BETWEEN 1 AND 128
       OR p_expected_version IS NULL OR p_expected_version NOT BETWEEN 0 AND 2147483646
       OR p_expected_revision IS NULL THEN
        RAISE EXCEPTION 'invalid moderation input' USING ERRCODE = '22023';
    END IF;
    -- Initial lookup acquires no state lock. Publish/revoke/copy lock Project first.
    SELECT project_id INTO v_project FROM public.project_publication_state WHERE id = p_publication;
    IF v_project IS NULL THEN RAISE EXCEPTION 'not available' USING ERRCODE = 'P5P04'; END IF;
    PERFORM 1 FROM public.projects WHERE id = v_project FOR UPDATE;
    SELECT state.state = 'public' INTO v_public
      FROM public.project_publication_state state
      JOIN public.project_publication_revisions revision
        ON revision.id = state.current_revision_id AND revision.publication_id = state.id
     WHERE state.id = p_publication
       AND (revision.schema_version = 2 OR (
           -- For v1 only release an existing removal lock. No legacy hide,
           -- preview, re-publication or conversion to the current format.
           revision.schema_version = 1 AND NOT p_hidden AND state.state = 'revoked'
           AND EXISTS (
               SELECT 1 FROM public.project_publication_moderation m
                WHERE m.publication_id = state.id AND m.hidden
                  AND m.removed_version = m.moderation_version
           )
       ))
     FOR UPDATE OF state;
    IF NOT FOUND THEN RAISE EXCEPTION 'not available' USING ERRCODE = 'P5P04'; END IF;
    SELECT state.current_revision_id, COALESCE(moderation.hidden, false),
           COALESCE(moderation.moderation_version, 0)
      INTO v_revision, v_before, v_version
      FROM public.project_publication_state state
      LEFT JOIN public.project_publication_moderation moderation ON moderation.publication_id = state.id
     WHERE state.id = p_publication;
    -- The expected revision is checked while holding the same Project/state lock
    -- as publish/revoke. An ABA hide/restore/hide cycle cannot reopen hidden content.
    -- Withdrawal may keep both versions. Do not hide private/link-only work
    -- from a stale list, but still allow releasing an existing moderation lock.
    IF (p_hidden AND NOT v_public) OR v_revision IS DISTINCT FROM p_expected_revision OR
       v_version <> p_expected_version OR v_before = p_hidden OR EXISTS (
        SELECT 1 FROM public.administrative_audit_events
         WHERE actor_principal_id = p_actor AND request_id = trim(p_request_id)
           AND action IN ('publication.hide', 'publication.restore', 'publication.remove')
    ) THEN RAISE EXCEPTION 'moderation state changed' USING ERRCODE = 'P5M09'; END IF;
    v_at := clock_timestamp();
    INSERT INTO public.project_publication_moderation
        (publication_id, hidden, moderation_version, reason, acted_at, actor_principal_id)
    VALUES (p_publication, p_hidden, v_version + 1,
        CASE WHEN p_hidden THEN trim(p_reason) END, v_at, p_actor)
    ON CONFLICT (publication_id) DO UPDATE SET
        hidden = EXCLUDED.hidden, moderation_version = EXCLUDED.moderation_version,
        reason = EXCLUDED.reason, acted_at = EXCLUDED.acted_at,
        actor_principal_id = EXCLUDED.actor_principal_id;
    PERFORM public.admin_append_audit_event(p_actor, 'platform', NULL,
        CASE WHEN p_hidden THEN 'publication.hide' ELSE 'publication.restore' END,
        'project_publication', p_publication::varchar, 'publication_moderation', trim(p_reason)::varchar,
        NULL, p_request_id, NULL, 'succeeded', v_version::bigint, (v_version + 1)::bigint);
    RETURN jsonb_build_object('publicationId', p_publication, 'hidden', p_hidden,
        'moderationVersion', v_version + 1,
        'reason', CASE WHEN p_hidden THEN trim(p_reason) END, 'moderatedAt', v_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_publication_page(p_actor uuid, p_offset integer, p_limit integer,p_query text,p_filter text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_items jsonb; v_more boolean;
BEGIN
    IF public.admin_authorized_role(p_actor, 'platform', NULL) IS DISTINCT FROM 'platform_admin' THEN
        RAISE EXCEPTION 'administrative scope denied' USING ERRCODE = '42501';
    END IF;
    IF p_query IS NULL OR length(p_query)>120 OR p_filter IS NULL
       OR p_filter NOT IN ('all','visible','unavailable','hidden','removed') OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 1000000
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
               WHEN 'all' THEN NOT COALESCE(moderation.hidden AND moderation.removed_version=moderation.moderation_version,false)
               WHEN 'visible' THEN public.project_publication_readable(state.id)
               WHEN 'unavailable' THEN state.state='public' AND NOT COALESCE(moderation.hidden,false)
                    AND NOT public.project_publication_readable(state.id)
               WHEN 'hidden' THEN moderation.hidden AND moderation.removed_version IS DISTINCT FROM moderation.moderation_version
               WHEN 'removed' THEN moderation.hidden AND moderation.removed_version=moderation.moderation_version
               ELSE false END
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
