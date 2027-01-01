-- SP-06. Derive only from trusted server writers and current project visibility.
-- Two slots per project at most. A NULL fingerprint is a cached negative result.
-- Never cache documents, titles, permissions, reactions, or the user's balance.
CREATE TABLE public.personal_rating_project_cache (
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    frozen boolean NOT NULL,
    draft_revision integer,
    publication_id uuid,
    version_id uuid,
    fingerprint bytea,
    PRIMARY KEY (project_id, frozen),
    CHECK (CASE WHEN frozen THEN draft_revision IS NULL AND publication_id IS NOT NULL AND version_id IS NOT NULL
                ELSE draft_revision IS NOT NULL AND publication_id IS NULL AND version_id IS NULL END),
    CHECK (octet_length(fingerprint) = 32)
);
ALTER TABLE public.personal_rating_project_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.personal_rating_project_cache FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.personal_rating_project_cache FROM PUBLIC, asalab_app;

-- Walk the scripts of one Scratch target from root blocks. A child must
-- name its parent. Visit each child at most once, even if a malformed block
-- repeats a reference. Cycles cannot be reached from a parentless root.
-- The fixed-size address describes a path of input names/positions, not IDs.
CREATE FUNCTION public.personal_rating_scratch_scripts(script jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER
SET search_path=pg_catalog,pg_temp AS $$
 WITH RECURSIVE tree(root,id,block,address) AS (
   SELECT id,id,block,''::bytea
   FROM jsonb_each(CASE WHEN jsonb_typeof(script)='object' THEN script ELSE '{}' END) b(id,block)
   WHERE block->>'parent' IS NULL AND block->'shadow'='false' AND nullif(block->>'opcode','') IS NOT NULL
   UNION ALL
   SELECT t.root,link.child,script->link.child,sha256(t.address||convert_to(link.slot,'UTF8'))
   FROM tree t CROSS JOIN LATERAL (
     SELECT DISTINCT ON (child) child,slot FROM (
       SELECT t.block->>'next' AS child,'next' AS slot
       UNION ALL
       SELECT value->>idx,key||':'||idx
       FROM jsonb_each(CASE WHEN jsonb_typeof(t.block->'inputs')='object' THEN t.block->'inputs' ELSE '{}' END)
       CROSS JOIN (VALUES(1),(2)) inputs(idx)
       WHERE jsonb_typeof(value->idx)='string'
     ) links WHERE child IS NOT NULL ORDER BY child,slot
   ) link
   WHERE script->link.child->>'parent'=t.id AND nullif(script->link.child->>'opcode','') IS NOT NULL
 ), scripts AS (
   SELECT root,jsonb_agg(jsonb_build_array(encode(address,'hex'),block->'opcode',
     block#>'{mutation,proccode}',fields.names,inputs.values) ORDER BY address) AS content
   FROM tree
   -- Keep variable/broadcast names and literal values. Editor-generated
   -- field IDs and references to other blocks must not enter the fingerprint.
   CROSS JOIN LATERAL (
     SELECT jsonb_object_agg(key,value->0) AS names FROM jsonb_each(
       CASE WHEN jsonb_typeof(block->'fields')='object' THEN block->'fields' ELSE '{}' END)
   ) fields
   CROSS JOIN LATERAL (
     SELECT jsonb_object_agg(key,jsonb_build_array(value->0,
       CASE WHEN jsonb_typeof(value->1)='array' THEN jsonb_build_array(value#>'{1,0}',value#>'{1,1}') END,
       CASE WHEN jsonb_typeof(value->2)='array' THEN jsonb_build_array(value#>'{2,0}',value#>'{2,1}') END)) AS values
     FROM jsonb_each(CASE WHEN jsonb_typeof(block->'inputs')='object' THEN block->'inputs' ELSE '{}' END)
   ) inputs
   GROUP BY root HAVING count(*) FILTER(WHERE block->'shadow'='false')>=2
 )
 SELECT jsonb_agg(content ORDER BY content) FROM scripts;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_scratch_scripts(jsonb) FROM PUBLIC,asalab_app;

-- Module writers already validate documents. Here we require actual subject
-- content, ignoring the project title, preview, editor camera and empty shells.
-- A content fingerprint also collapses repeated saves under new project IDs.
CREATE FUNCTION public.personal_rating_project_fingerprint(p_module text, doc jsonb)
RETURNS bytea LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    body jsonb;
    drive jsonb;
    program text;
BEGIN
    IF p_module = 'three-d' AND doc->'schemaVersion' = '1'
       AND jsonb_typeof(doc->'nodes') = 'array' THEN
        SELECT jsonb_agg(shape ORDER BY shape) INTO body
        FROM (
            SELECT node - ARRAY['id','name','locked','visible','bundleId','groupId'] AS shape
            FROM jsonb_array_elements(doc->'nodes') node
            WHERE node->>'kind' = 'primitive' AND node->>'operation' IN ('solid','hole')
              AND nullif(node->>'primitive','') IS NOT NULL AND nullif(node->>'id','') IS NOT NULL
              AND jsonb_typeof(node->'dimensions') = 'object'
        ) shapes
        HAVING bool_or(shape->>'operation' = 'solid');
    ELSIF p_module = 'electronics' AND doc->'schemaVersion' IN ('1','4','5')
       AND jsonb_typeof(doc->'components') = 'array' AND jsonb_typeof(doc->'connections') = 'array' THEN
        -- Preserve separate vertices for identical parts. Sort by connected
        -- pins and neighbouring parts before using document order to break ties.
        -- Renaming component IDs or reversing wires cannot change the result.
        WITH parts AS MATERIALIZED (
            SELECT c->>'id' AS id,ordinality,
              jsonb_build_array(c->'kind',c->'componentTypeId',c->'variantId',c->'value',c->'stateProperties') AS shape
            FROM jsonb_array_elements(doc->'components') WITH ORDINALITY components(c,ordinality)
            WHERE nullif(c->>'id','') IS NOT NULL AND nullif(c->>'kind','') IS NOT NULL
        ), unique_parts AS (
            SELECT * FROM parts WHERE id IN (SELECT id FROM parts GROUP BY id HAVING count(*)=1)
        ), links AS MATERIALIZED (
            SELECT a.id AS left_id,b.id AS right_id,wire#>>'{from,terminal}' AS lpin,wire#>>'{to,terminal}' AS rpin
            FROM jsonb_array_elements(doc->'connections') wire
            JOIN unique_parts a ON a.id=wire#>>'{from,componentId}'
            JOIN unique_parts b ON b.id=wire#>>'{to,componentId}' AND b.id<>a.id
            WHERE nullif(wire#>>'{from,terminal}','') IS NOT NULL AND nullif(wire#>>'{to,terminal}','') IS NOT NULL
        ), neighbourhood AS (
            SELECT part.id,part.shape,part.ordinality,jsonb_agg(DISTINCT adjacent ORDER BY adjacent) AS pins
            FROM (
              SELECT left_id AS id,lpin AS pin,right_id AS other,rpin AS other_pin FROM links
              UNION ALL SELECT right_id,rpin,left_id,lpin FROM links
            ) ends JOIN unique_parts part ON part.id=ends.id
            JOIN unique_parts neighbour ON neighbour.id=ends.other
            CROSS JOIN LATERAL (SELECT jsonb_build_array(pin,neighbour.shape,other_pin) AS adjacent) link
            GROUP BY part.id,part.shape,part.ordinality
        ), vertices AS MATERIALIZED (
            SELECT id,jsonb_build_array(shape,row_number() OVER (PARTITION BY shape ORDER BY pins,ordinality)) AS vertex
            FROM neighbourhood
        )
        SELECT jsonb_agg(DISTINCT edge ORDER BY edge) INTO body
        FROM links JOIN vertices a ON a.id=left_id JOIN vertices b ON b.id=right_id
        CROSS JOIN LATERAL (SELECT jsonb_build_array(a.vertex,lpin) AS p,jsonb_build_array(b.vertex,rpin) AS q) pair
        CROSS JOIN LATERAL (SELECT jsonb_build_array(least(p,q),greatest(p,q)) AS edge) normalized;
    ELSIF p_module = 'cad' AND doc->'schemaVersion' = '4' THEN
        -- Empty sheets and inactive features are present in valid empty CAD files.
        SELECT jsonb_agg(item - ARRAY['id','name'] ORDER BY item - ARRAY['id','name']) INTO body
        FROM (
            SELECT feature AS item FROM jsonb_path_query(doc,'strict $.features[*]','{}',true) feature
            WHERE doc->>'kind' = 'part' AND feature->'suppressed' = 'false'
              AND nullif(feature->>'type','') IS NOT NULL AND jsonb_typeof(feature->'parameters') = 'object'
              AND (feature->>'type' <> 'objects' OR feature @? 'strict $.parameters.objects[0]')
            UNION ALL
            SELECT entity FROM jsonb_path_query(doc,'strict $.sketches[*].entities[*]','{}',true) entity
            WHERE doc->>'kind' = 'part' AND entity->>'type' IN ('line','circle','arc')
              AND jsonb_typeof(entity->'data') = 'object'
            UNION ALL
            SELECT component FROM jsonb_path_query(doc,'strict $.occurrences[*]','{}',true) component
            WHERE doc->>'kind' = 'assembly' AND nullif(component#>>'{source,documentId}','') IS NOT NULL
            UNION ALL
            SELECT drawing FROM jsonb_path_query(doc,'strict $.sheets[*].entities[*]','{}',true) drawing
            WHERE doc->>'kind' = 'drawing' AND nullif(drawing->>'type','') IS NOT NULL
        ) parts WHERE nullif(item->>'id','') IS NOT NULL;
    ELSIF p_module = 'blocks' AND doc->'schemaVersion' = '1' AND doc->>'format' = 'scratch-3' THEN
        SELECT jsonb_agg(content ORDER BY content) INTO body
        FROM jsonb_path_query(doc,'strict $.projectJson.targets[*].blocks','{}',true) script
        CROSS JOIN LATERAL public.personal_rating_scratch_scripts(script) content
        WHERE content IS NOT NULL;
    ELSIF p_module = 'robotics' AND doc->'schemaVersion' IN ('2','3') THEN
        -- Stock robot, Arduino sketch, empty start/forever hats, calibration,
        -- and the legacy barrier are already present before the first edit.
        drive := doc->'studioDrive';
        SELECT jsonb_agg(action ORDER BY action) INTO body
        FROM (
            -- Studio can regenerate every block ID on import. Walk the
            -- object tree once, retaining command order, input names and
            -- actual values but omitting editor-assigned block identifiers.
            SELECT jsonb_build_array(hat->'type',(
                WITH RECURSIVE commands(path,node) AS (
                    SELECT ARRAY[]::text[],hat#>'{inputs,DO,block}'
                    UNION ALL
                    SELECT path || k,v FROM commands
                    CROSS JOIN LATERAL jsonb_each(
                        CASE WHEN jsonb_typeof(node) = 'object' THEN node ELSE '{}' END
                    ) field(k,v)
                    WHERE k <> 'id'
                )
                SELECT jsonb_agg(jsonb_build_array(path,node) ORDER BY path)
                FROM commands WHERE jsonb_typeof(node) <> 'object'
            )) AS action
            FROM jsonb_path_query(drive,'strict $.workspace.blocks.blocks[*]','{}',true) hat
            WHERE hat->>'type' IN ('robot_start','robot_forever')
              AND nullif(hat#>>'{inputs,DO,block,type}','') IS NOT NULL
            UNION ALL
            SELECT object - 'id' FROM jsonb_path_query(doc,
                'strict $.world.field.* ? (@.type() == "array")[*]','{}',true) object
            WHERE nullif(object->>'id','') IS NOT NULL AND object->>'id' <> 'barrier'
              AND object ? 'xMeters' AND object ? 'yMeters'
            UNION ALL
            SELECT fitting FROM jsonb_path_query(doc,'strict $.studioAssembly.rovers.*.fittings[*]','{}',true) fitting
            WHERE jsonb_typeof(fitting) = 'object' AND fitting <> '{}'
        ) changes;
        program := CASE WHEN drive->'cppEdited' = 'true' AND drive->>'mode' = 'cpp' THEN drive->>'cppSource'
                        WHEN drive->'pythonEdited' = 'true' THEN drive->>'source' END;
        -- Empty generated setup/loop functions and comment-only edits do not count.
        program := regexp_replace(program,'(//|#)[^\n]*','','g');
        IF program ~ '(^|[;{}\n])[[:space:]]*((motors|arm|robot|Serial)\.[[:alpha:]_]+|analogWrite|digitalWrite|print)[[:space:]]*\(' THEN
            body := jsonb_build_array(body,regexp_replace(program,'[[:space:]]+','','g'));
        END IF;
    END IF;
    RETURN sha256(convert_to(p_module || ':' || body::text,'UTF8'));
END;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_project_fingerprint(text,jsonb) FROM PUBLIC, asalab_app;

-- An active school identity without a linked Account is its own person.
-- Once linked, all active Seat aliases share the same verified Account key.
-- Missing, ambiguous, disabled and unconfirmed identities do not qualify.
CREATE FUNCTION public.personal_rating_reaction_person(actor_id uuid)
RETURNS text LANGUAGE sql STABLE STRICT SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $$
    WITH actor AS (
        SELECT p.kind,p.seat_id,p.account_id FROM public.principals p WHERE p.id = actor_id
    ), identity AS (
        SELECT account_id, NULL::uuid AS learner_id FROM actor WHERE kind = 'account'
        UNION ALL
        SELECT min(al.account_id::text)::uuid, learner.id
        FROM actor
        JOIN public.classroom_student_seats seat ON seat.id = actor.seat_id AND seat.status = 'active'
        JOIN public.classrooms room ON room.id = seat.classroom_id
            AND room.tenant_id = seat.tenant_id AND room.status = 'active'
        JOIN public.learner_identity_links sl ON sl.seat_id = seat.id AND sl.link_kind = 'student_seat'
            AND sl.tenant_id = room.tenant_id AND sl.school_id = room.school_id
            AND sl.status = 'active' AND sl.disabled_at IS NULL
        JOIN public.learner_identities learner ON learner.id = sl.learner_identity_id
            AND learner.tenant_id = sl.tenant_id AND learner.school_id = sl.school_id AND learner.state = 'active'
        LEFT JOIN public.learner_identity_links al ON al.learner_identity_id = learner.id
            AND al.tenant_id = learner.tenant_id AND al.school_id = learner.school_id
            AND al.link_kind = 'account'
        WHERE actor.kind = 'student_seat'
        GROUP BY learner.id,seat.account_id
        HAVING (count(al.account_id) = 0 AND seat.account_id IS NULL)
            OR (count(al.account_id) = 1 AND bool_and(al.status = 'active' AND al.disabled_at IS NULL)
                AND bool_and(seat.account_id IS NULL OR seat.account_id = al.account_id))
    )
    SELECT CASE WHEN account_id IS NULL THEN 'learner:' || learner_id
                WHEN EXISTS (SELECT 1 FROM public.auth_account_verification_state(account_id)
                             WHERE verified_provider IS NOT NULL)
                THEN 'account:' || account_id END
    FROM identity;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_reaction_person(uuid) FROM PUBLIC, asalab_app;

-- Private adapter. The caller authenticates the owner and supplies only proven
-- principal IDs. Re-evaluate provenance, visibility, actor links and withdrawals
-- on every pass; a hit only replaces expensive document inspection.
CREATE FUNCTION public.personal_rating_project_sources(p_principals uuid[])
RETURNS TABLE(source_kind text, source_key text, source_at timestamptz, points integer, evidence text)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp SET jit = off AS $$
    WITH originals AS MATERIALIZED (
        SELECT p.id, p.tenant_id, p.owner_principal_id, p.module_key, p.status, p.created_at
        FROM public.projects p
        JOIN public.project_writer_evidence w ON w.project_id = p.id
            AND w.writer_operation = 'native' AND w.writer_lineage_coverage = 'v1'
        WHERE p.owner_principal_id = ANY(p_principals)
          AND p.module_key IN ('three-d','cad','electronics','blocks','robotics')
          AND ROW(p.copied_from_project_id,p.copied_from_author,p.copied_from_title,p.copied_at,
                  p.copied_from_publication_id,p.copied_from_revision_id,p.copied_from_version_id,
                  p.copied_from_license) IS NULL
          AND NOT EXISTS (SELECT 1 FROM public.learning_project_origins o WHERE o.project_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM public.learning_legacy_project_origins o WHERE o.project_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM public.classroom_assignment_work o WHERE o.project_id = p.id)
    ), candidates AS (
        SELECT p.*, false AS frozen, d.revision AS draft_revision, NULL::uuid AS publication_id,
               NULL::uuid AS version_id, NULL::timestamptz AS published_at
        FROM originals p
        JOIN public.project_drafts d ON d.project_id = p.id AND d.tenant_id = p.tenant_id
        WHERE p.status IN ('active','archived') AND d.revision > 1
          AND d.updated_by_principal_id = p.owner_principal_id
        UNION ALL
        -- A retained public version remains an independent source after trashing
        -- the private draft. Metadata revisions keep the original version.
        SELECT p.*, true, NULL, s.id, v.id, s.published_at
        FROM originals p
        JOIN public.project_publication_state s ON s.project_id = p.id AND s.tenant_id = p.tenant_id
            AND s.owner_principal_id = p.owner_principal_id AND s.state = 'public'
        JOIN public.project_publication_revisions r ON r.publication_id = s.id AND r.id = s.current_revision_id
            AND r.project_id = p.id AND r.tenant_id = p.tenant_id AND r.module_key = p.module_key
        JOIN public.project_versions v ON v.id = r.project_version_id
            AND v.project_id = p.id AND v.tenant_id = p.tenant_id
        WHERE r.preview_snapshot_revision > 1 AND v.created_by_principal_id = p.owner_principal_id
          AND s.published_at IS NOT NULL AND public.project_publication_readable(s.id)
    ), checked AS MATERIALIZED (
        SELECT x.*, c.project_id IS NULL AS cache_miss,
            CASE WHEN c.project_id IS NOT NULL THEN c.fingerprint
                 WHEN x.frozen THEN (SELECT public.personal_rating_project_fingerprint(x.module_key,v.document_json)
                                     FROM public.project_versions v WHERE v.id = x.version_id)
                 ELSE (SELECT public.personal_rating_project_fingerprint(x.module_key,d.document_json)
                       FROM public.project_drafts d WHERE d.project_id = x.id AND d.revision = x.draft_revision)
            END AS fingerprint
        FROM candidates x
        LEFT JOIN public.personal_rating_project_cache c ON c.project_id = x.id AND c.frozen = x.frozen
            AND c.draft_revision IS NOT DISTINCT FROM x.draft_revision
            AND c.publication_id IS NOT DISTINCT FROM x.publication_id
            AND c.version_id IS NOT DISTINCT FROM x.version_id
    ), refresh AS (
        INSERT INTO public.personal_rating_project_cache AS existing
            (project_id,frozen,draft_revision,publication_id,version_id,fingerprint)
        SELECT id,frozen,draft_revision,publication_id,version_id,fingerprint
        FROM checked WHERE cache_miss ORDER BY id,frozen
        ON CONFLICT (project_id,frozen) DO UPDATE
        SET draft_revision = excluded.draft_revision, publication_id = excluded.publication_id,
            version_id = excluded.version_id, fingerprint = excluded.fingerprint
        WHERE (existing.draft_revision,existing.publication_id,existing.version_id)
          IS DISTINCT FROM (excluded.draft_revision,excluded.publication_id,excluded.version_id)
    ), works AS (
        SELECT DISTINCT ON (id) id, created_at, fingerprint, draft_revision, version_id
        FROM checked WHERE fingerprint IS NOT NULL ORDER BY id,frozen
    ), original_work AS (
        SELECT DISTINCT ON (fingerprint) id, created_at, fingerprint, draft_revision, version_id
        FROM works ORDER BY fingerprint,created_at,id
    ), published AS MATERIALIZED (
        SELECT DISTINCT ON (fingerprint) publication_id, owner_principal_id, published_at, version_id
        FROM checked WHERE frozen AND fingerprint IS NOT NULL
        ORDER BY fingerprint,published_at,publication_id
    ), reactions AS MATERIALIZED (
        SELECT p.publication_id,p.owner_principal_id,r.reactor_principal_id,r.created_at
        FROM published p
        JOIN public.project_reactions r ON r.publication_id = p.publication_id AND r.kind = 'like'
        WHERE NOT (r.reactor_principal_id = ANY(p_principals))
    ), persons AS MATERIALIZED (
        SELECT actor_id,public.personal_rating_reaction_person(actor_id) AS person
        FROM (SELECT reactor_principal_id AS actor_id FROM reactions
              UNION SELECT unnest(p_principals)) actors
    ), unique_likes AS (
        SELECT r.publication_id,actor.person,min(r.created_at) AS liked_at
        FROM reactions r
        JOIN persons actor ON actor.actor_id = r.reactor_principal_id AND actor.person IS NOT NULL
        WHERE NOT EXISTS (SELECT 1 FROM persons own WHERE own.actor_id = ANY(p_principals)
                          AND own.person = actor.person)
          AND NOT public.publication_reaction_same_identity(r.owner_principal_id,r.reactor_principal_id)
        GROUP BY r.publication_id,actor.person
    ), ranked_likes AS (
        SELECT *,row_number() OVER (PARTITION BY publication_id ORDER BY liked_at,person) AS position
        FROM unique_likes
    ), qualified_likes AS (
        SELECT publication_id || ':' || encode(sha256(convert_to(person,'UTF8')),'hex') AS reaction_key, liked_at
        FROM ranked_likes WHERE position <= 5
    )
    (SELECT 'projects',id::text,created_at,10,
            CASE WHEN version_id IS NULL THEN 'draft:' || draft_revision || ':' || encode(fingerprint,'hex')
                 ELSE 'version:' || version_id END
     FROM original_work ORDER BY created_at,id LIMIT 10)
    UNION ALL
    (SELECT 'publications',publication_id::text,published_at,20,'version:' || version_id FROM published
     ORDER BY published_at,publication_id LIMIT 10)
    UNION ALL
    SELECT 'reactions',reaction_key,liked_at,8,reaction_key FROM qualified_likes;
$$;
REVOKE ALL ON FUNCTION public.personal_rating_project_sources(uuid[]) FROM PUBLIC, asalab_app;
