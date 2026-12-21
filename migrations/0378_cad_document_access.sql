-- Extend existing admission for free CAD work. Assignment, submission, project
-- ownership, publication review, draft CAS, RLS and all grants stay unchanged.
ALTER TABLE public.projects
    DROP CONSTRAINT projects_module_key_check,
    ADD CONSTRAINT projects_module_key_check CHECK (
        module_key IN ('electronics', 'chess', 'three-d', 'checkers', 'blocks', 'robotics', 'cad')
    );

-- The HTTP registry still requires ASA_CAD_ENABLED for new projects.
-- Reuse the exact classroom visibility and publication predicates in 0306,
-- 0336 and 0339. Stop on a changed baseline rather than broadening a predicate.
DO $migration$
DECLARE
    target regprocedure;
    definition text;
    expanded text;
BEGIN
    FOREACH target IN ARRAY ARRAY[
        'public.classroom_participant_projects(uuid)'::regprocedure,
        'public.classroom_participant_works(uuid,uuid,uuid,varchar,boolean,boolean,integer)'::regprocedure,
        'public.classroom_observation_projects(uuid,uuid,text,uuid,text,text,boolean,integer,integer)'::regprocedure,
        'public.classroom_observation_free_project_preview(uuid,uuid,uuid,uuid)'::regprocedure,
        'public.public_projects_catalog_read(uuid,text,varchar,integer,integer,text)'::regprocedure,
        'public.classroom_publication_author_source(uuid,uuid,varchar,integer)'::regprocedure
    ] LOOP
        definition := pg_get_functiondef(target);
        expanded := replace(definition,
            $old$IN('three-d','electronics','blocks','robotics')$old$,
            $new$IN('three-d','electronics','blocks','robotics','cad')$new$);
        expanded := replace(expanded,
            $old$IN ('three-d', 'electronics', 'robotics')$old$,
            $new$IN ('three-d', 'electronics', 'robotics', 'cad')$new$);
        expanded := replace(expanded,
            $old$IN ('three-d','electronics','robotics','blocks')$old$,
            $new$IN ('three-d','electronics','robotics','blocks','cad')$new$);
        IF definition = expanded THEN
            RAISE EXCEPTION 'Unexpected project module allowlist in %', target;
        END IF;
        -- The teacher's existing 3D filter combines both saved formats.
        -- Keep the original row's module_key for the correct viewer.
        IF target IN (
            'public.classroom_participant_works(uuid,uuid,uuid,varchar,boolean,boolean,integer)'::regprocedure,
            'public.classroom_observation_projects(uuid,uuid,text,uuid,text,text,boolean,integer,integer)'::regprocedure
        ) THEN
            definition := expanded;
            expanded := replace(definition,
                $old$(p_module IS NULL OR module_key=p_module)$old$,
                $new$(p_module IS NULL OR module_key=p_module OR (p_module='three-d' AND module_key='cad'))$new$);
            IF expanded = definition THEN
                RAISE EXCEPTION 'Unexpected classroom module filter in %', target;
            END IF;
        END IF;
        EXECUTE expanded;
    END LOOP;
END;
$migration$;

-- 0339 declares this check inline and PostgreSQL allocates its name.
-- Locate only the multi-column review-artifact check, leaving every other
-- constraint intact. Reviewers see a closed v9 display projection.
DO $migration$
DECLARE
    check_name name;
BEGIN
    SELECT conname INTO STRICT check_name
      FROM pg_constraint
     WHERE conrelid = 'public.classroom_publication_requests'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%review_artifact%'
       AND pg_get_constraintdef(oid) LIKE '%viewerFamily%';
    EXECUTE format('ALTER TABLE public.classroom_publication_requests DROP CONSTRAINT %I', check_name);
END;
$migration$;

ALTER TABLE public.classroom_publication_requests
    ADD CONSTRAINT classroom_publication_requests_review_artifact_check CHECK (
        jsonb_typeof(review_artifact) = 'object'
        AND octet_length(review_artifact::text) <= CASE WHEN module_key = 'blocks' THEN 5242880 ELSE 1048576 END
        AND (
            (module_key = 'three-d' AND review_artifact @> '{"schemaVersion":4,"status":"display","viewerFamily":"three-d"}')
            OR (module_key = 'cad' AND review_artifact @> '{"schemaVersion":9,"status":"display","viewerFamily":"cad"}'
                AND review_artifact ? 'document' AND jsonb_typeof(review_artifact->'document') = 'object')
            OR (module_key = 'electronics' AND review_artifact @> '{"schemaVersion":3,"status":"simulation","viewerFamily":"electronics"}')
            OR (module_key = 'robotics' AND review_artifact @> '{"schemaVersion":7,"status":"simulation","viewerFamily":"robotics"}')
            OR (module_key = 'blocks' AND review_artifact @> '{"schemaVersion":8,"status":"player","viewerFamily":"scratch"}'
                AND jsonb_typeof(review_artifact#>'{runtime,assets}') = 'array')
        )
        AND review_artifact @> '{"capabilities":{"readOnly":true,"interactive":true,"download":false}}'
    );
