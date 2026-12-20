-- Keep existing bytes and access policies. One row per distinct content hash
-- within a role; repeating an attachment in two blocks does not copy the bytes.
-- Samples still have a single replacement slot.
DO $$
DECLARE obj regclass; key_name name;
BEGIN
  FOREACH obj IN ARRAY ARRAY['public.learning_activity_draft_media'::regclass,
                             'public.learning_activity_version_media'::regclass] LOOP
    SELECT conname INTO STRICT key_name FROM pg_catalog.pg_constraint
     WHERE conrelid=obj AND contype='u' AND conkey=ARRAY[1,2,3]::smallint[];
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',obj,key_name);
  END LOOP;
END $$;
ALTER TABLE public.learning_activity_draft_media
  DROP CONSTRAINT learning_activity_draft_media_pkey,
  ADD PRIMARY KEY (activity_id,role,content_hash),
  ADD UNIQUE (tenant_id,activity_id,role,content_hash);
ALTER TABLE public.learning_activity_version_media
  DROP CONSTRAINT learning_activity_version_media_pkey,
  ADD PRIMARY KEY (activity_version_id,role,content_hash),
  ADD UNIQUE (tenant_id,activity_version_id,role,content_hash);
CREATE UNIQUE INDEX learning_single_draft_sample ON public.learning_activity_draft_media(activity_id,role) WHERE role='sample';
CREATE UNIQUE INDEX learning_single_version_sample ON public.learning_activity_version_media(activity_version_id,role) WHERE role='sample';

CREATE OR REPLACE FUNCTION public.learning_activity_draft_sample_set(
    p_principal_id uuid,
    p_tenant_id uuid,
    p_activity_id uuid,
    p_expected_revision integer,
    p_bytes bytea,
    p_content_type varchar
)
RETURNS TABLE (
    result_code varchar,
    draft_revision integer,
    content_hash varchar
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_activity record;
    v_revision integer;
    v_hash varchar;
BEGIN
    IF p_content_type NOT IN ('image/png', 'image/jpeg', 'image/webp')
       OR p_bytes IS NULL
       OR octet_length(p_bytes) < 1
       OR octet_length(p_bytes) > 400000 THEN
        RETURN QUERY SELECT 'invalid_media'::varchar, NULL::integer, NULL::varchar;
        RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_activity_id::text, 9162));

    SELECT activity.id, activity.draft_revision
      INTO v_activity
      FROM public.learning_activities activity
     WHERE activity.id = p_activity_id
       AND activity.tenant_id = p_tenant_id
       AND activity.owner_principal_id = p_principal_id
       AND activity.archived_at IS NULL
       AND activity.reusable_authored_content = true
       AND activity.authoring_origin = 'canonical'
       AND activity.source_teacher_assignment_id IS NULL
       AND public.learning_author_can_use_tenant(p_principal_id, p_tenant_id)
     FOR UPDATE;

    IF v_activity.id IS NULL THEN
        RETURN QUERY SELECT 'activity_not_found'::varchar, NULL::integer, NULL::varchar;
        RETURN;
    END IF;

    IF p_expected_revision IS NULL OR v_activity.draft_revision <> p_expected_revision THEN
        RETURN QUERY SELECT 'revision_conflict'::varchar, v_activity.draft_revision, NULL::varchar;
        RETURN;
    END IF;

    v_hash := encode(public.digest(p_bytes, 'sha256'), 'hex');

    INSERT INTO public.learning_activity_draft_media (
        tenant_id, activity_id, role, content_type, bytes, content_hash, updated_at
    ) VALUES (
        p_tenant_id, p_activity_id, 'sample', p_content_type, p_bytes, v_hash, now()
    )
    ON CONFLICT (activity_id, role) WHERE role='sample' DO UPDATE SET
        tenant_id = EXCLUDED.tenant_id,
        content_type = EXCLUDED.content_type,
        bytes = EXCLUDED.bytes,
        content_hash = EXCLUDED.content_hash,
        updated_at = now();

    UPDATE public.learning_activities activity
       SET draft_revision = activity.draft_revision + 1
     WHERE activity.id = p_activity_id
     RETURNING activity.draft_revision INTO v_revision;

    RETURN QUERY SELECT 'ok'::varchar, v_revision, v_hash;
END;
$$;

CREATE OR REPLACE FUNCTION public.learning_safe_task_blocks_valid(p_blocks jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_block jsonb; v_item jsonb; v_type text; v_text text; v_name text;
BEGIN
    IF p_blocks IS NULL OR jsonb_typeof(p_blocks) <> 'array' THEN RETURN false; END IF;
    IF jsonb_array_length(p_blocks) > 32 THEN RETURN false; END IF;
    FOR v_block IN SELECT value FROM jsonb_array_elements(p_blocks) LOOP
        IF jsonb_typeof(v_block) <> 'object' THEN RETURN false; END IF;
        v_type := v_block ->> 'type';
        IF v_type IS NULL OR v_type NOT IN ('heading','paragraph','list','callout','link','image','file') THEN RETURN false; END IF;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_block) AS fields(name)
                    WHERE fields.name NOT IN ('type','text','items','href','alt','name','contentHash')) THEN RETURN false; END IF;
        IF v_type = 'file' THEN
            v_name := v_block ->> 'name';
            IF (SELECT count(*) FROM jsonb_object_keys(v_block)) <> 3
               OR NOT (v_block ? 'name') OR jsonb_typeof(v_block -> 'name') <> 'string'
               OR length(trim(v_name)) NOT BETWEEN 5 AND 160
               OR v_name !~* '[.](pdf|docx|pptx|xlsx|txt|csv|sb3|stl|ino|zip|mp4|mp3|wav)$'
               OR v_name ~ '[[:cntrl:]]' OR position('/' IN v_name)>0
               OR position(chr(92) IN v_name)>0
               OR NOT (v_block ? 'contentHash')
               OR jsonb_typeof(v_block -> 'contentHash') <> 'string'
               OR (v_block ->> 'contentHash') !~ '^[0-9a-f]{64}$'
               THEN RETURN false; END IF;
        ELSIF v_type = 'image' THEN
            IF v_block ? 'text' OR v_block ? 'items' OR v_block ? 'href'
               OR v_block ? 'name'
               OR NOT (v_block ? 'alt') OR jsonb_typeof(v_block -> 'alt') <> 'string'
               OR length(trim(v_block ->> 'alt')) NOT BETWEEN 1 AND 160
               OR NOT (v_block ? 'contentHash')
               OR jsonb_typeof(v_block -> 'contentHash') <> 'string'
               OR (v_block ->> 'contentHash') !~ '^[0-9a-f]{64}$'
               THEN RETURN false; END IF;
        ELSIF v_type = 'list' THEN
            IF v_block ? 'alt' OR v_block ? 'name' OR v_block ? 'contentHash' THEN RETURN false; END IF;
            IF v_block ? 'text' OR v_block ? 'href' OR NOT (v_block ? 'items')
               OR jsonb_typeof(v_block -> 'items') <> 'array' THEN RETURN false; END IF;
            IF jsonb_array_length(v_block -> 'items') NOT BETWEEN 1 AND 20 THEN RETURN false; END IF;
            FOR v_item IN SELECT value FROM jsonb_array_elements(v_block -> 'items') LOOP
                IF jsonb_typeof(v_item) <> 'string' OR length(trim(v_item #>> '{}')) NOT BETWEEN 1 AND 500
                   THEN RETURN false; END IF;
            END LOOP;
        ELSE
            IF v_block ? 'alt' OR v_block ? 'name' OR v_block ? 'contentHash' THEN RETURN false; END IF;
            IF v_block ? 'items' OR NOT (v_block ? 'text')
               OR jsonb_typeof(v_block -> 'text') <> 'string' THEN RETURN false; END IF;
            v_text := trim(v_block ->> 'text');
            IF length(v_text) < 1 THEN RETURN false; END IF;
            IF v_type IN ('heading','link') AND length(v_text) > 160 THEN RETURN false; END IF;
            IF v_type IN ('paragraph','callout') AND length(v_text) > 12000 THEN RETURN false; END IF;
            IF v_type = 'link' THEN
                IF NOT (v_block ? 'href') OR jsonb_typeof(v_block -> 'href') <> 'string'
                   OR length(v_block ->> 'href') > 2048
                   OR (v_block ->> 'href') !~* '^https?://[^[:space:]]+$' THEN RETURN false; END IF;
            ELSIF v_block ? 'href' THEN RETURN false;
            END IF;
        END IF;
    END LOOP;
    RETURN true;
END;
$$;

-- A hash never authorizes reuse from a different tenant, draft or role.
CREATE FUNCTION public.learning_task_media_complete(t uuid,a uuid,blocks jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS (
   SELECT 1 FROM jsonb_array_elements(blocks) b
   WHERE b->>'type' IN ('image','file') AND NOT EXISTS (
     SELECT 1 FROM public.learning_activity_draft_media m
      WHERE m.tenant_id=t AND m.activity_id=a AND m.role='task-'||(b->>'type')
        AND m.content_hash=b->>'contentHash'))
$$;
REVOKE ALL ON FUNCTION public.learning_task_media_complete(uuid,uuid,jsonb) FROM PUBLIC,asalab_app;

CREATE FUNCTION public.learning_prune_task_media(t uuid,a uuid,blocks jsonb)
RETURNS void LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM public.learning_activity_draft_media m
 WHERE m.tenant_id=t AND m.activity_id=a AND m.role IN ('task-image','task-file')
 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(blocks) b
   WHERE m.role='task-'||(b->>'type') AND m.content_hash=b->>'contentHash')
$$;
REVOKE ALL ON FUNCTION public.learning_prune_task_media(uuid,uuid,jsonb) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION public.learning_activity_draft_put(
    p_principal_id uuid,p_tenant_id uuid,p_activity_id uuid,
    p_expected_revision integer,p_title varchar,p_instructions varchar,
    p_result_mode varchar,p_max_points integer,p_policy_snapshot jsonb,
    p_module_key varchar,p_quiz_version_id uuid,p_starter_project_version_id uuid,
    p_goal jsonb,p_blocks jsonb)
RETURNS TABLE(result_code varchar,draft_revision integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_result record;
BEGIN
  IF p_blocks IS NOT NULL AND jsonb_typeof(p_blocks)<>'array' THEN
    RETURN QUERY SELECT 'invalid_draft'::varchar,NULL::integer; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_activity_id::text,9001));
  IF p_blocks IS NOT NULL AND NOT public.learning_task_media_complete(p_tenant_id,p_activity_id,p_blocks) THEN
    RETURN QUERY SELECT 'invalid_draft'::varchar,NULL::integer; RETURN;
  END IF;
  SELECT * INTO v_result FROM public.learning_activity_draft_put_without_file(
    p_principal_id,p_tenant_id,p_activity_id,p_expected_revision,p_title,p_instructions,
    p_result_mode,p_max_points,p_policy_snapshot,p_module_key,p_quiz_version_id,
    p_starter_project_version_id,p_goal,p_blocks);
  IF v_result.result_code='ok' AND p_blocks IS NOT NULL THEN
    PERFORM public.learning_prune_task_media(p_tenant_id,p_activity_id,p_blocks);
  END IF;
  RETURN QUERY SELECT v_result.result_code::varchar,v_result.draft_revision::integer;
END;
$$;

CREATE OR REPLACE FUNCTION public.learning_activity_publish_before_quiz(
    p_principal_id uuid,p_tenant_id uuid,p_activity_id uuid,
    p_expected_revision integer,p_request_id varchar)
RETURNS TABLE(result_code varchar,activity_version_id uuid,version_number integer,
              content_digest varchar,reused boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_activity record; v_result record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_activity_id::text,9001));
  SELECT activity.draft_revision,activity.draft_payload INTO v_activity
    FROM public.learning_activities activity
   WHERE activity.id=p_activity_id AND activity.tenant_id=p_tenant_id
     AND activity.owner_principal_id=p_principal_id
     AND public.learning_author_can_use_tenant(p_principal_id,p_tenant_id)
     AND activity.reusable_authored_content AND activity.archived_at IS NULL
   FOR UPDATE;
  IF v_activity.draft_revision=p_expected_revision AND NOT public.learning_task_media_complete(
    p_tenant_id,p_activity_id,v_activity.draft_payload->'blocks') THEN
    RETURN QUERY SELECT 'invalid_draft'::varchar,NULL::uuid,NULL::integer,NULL::varchar,false;
    RETURN;
  END IF;
  -- The inner publisher still owns capability checks, replay, digest and the
  -- first image for old snapshot readers. Copy every other referenced pin.
  SELECT * INTO v_result FROM public.learning_activity_publish_without_file(
    p_principal_id,p_tenant_id,p_activity_id,p_expected_revision,p_request_id);
  IF v_result.result_code='ok' AND NOT v_result.reused THEN
    INSERT INTO public.learning_activity_version_media
      (tenant_id,activity_version_id,role,content_type,bytes,content_hash)
    SELECT p_tenant_id,v_result.activity_version_id,m.role,m.content_type,m.bytes,m.content_hash
      FROM public.learning_activity_draft_media m
     WHERE m.tenant_id=p_tenant_id AND m.activity_id=p_activity_id
       AND m.role IN ('task-image','task-file')
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_activity.draft_payload->'blocks') b
         WHERE m.role='task-'||(b->>'type') AND m.content_hash=b->>'contentHash')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN QUERY SELECT v_result.result_code::varchar,v_result.activity_version_id::uuid,
                      v_result.version_number::integer,v_result.content_digest::varchar,
                      v_result.reused::boolean;
END;
$$;

CREATE OR REPLACE FUNCTION public.course_catalogue_clone_pin(
  p_source uuid,p_principal uuid,p_tenant uuid,p_request varchar
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE source public.learning_activity_versions%ROWTYPE; created record; saved record;
        published record; block jsonb; media record; snapshot jsonb; draft_blocks jsonb;
BEGIN
  SELECT * INTO source FROM public.learning_activity_versions WHERE id=p_source;
  IF source.id IS NULL OR source.canonical_contract_version<>1
    OR NOT EXISTS (SELECT 1 FROM public.learning_activities activity WHERE activity.id=source.activity_id
      AND activity.reusable_authored_content AND activity.authoring_origin='canonical' AND activity.archived_at IS NULL)
    OR source.canonical_kind NOT IN ('manual','project')
    OR source.starter_project_version_id IS NOT NULL OR source.quiz_version_id IS NOT NULL
    OR source.canonical_kind='project' AND NOT public.module_learning_assignable(source.module_key)
    OR source.canonical_kind='manual' AND source.module_key IS NOT NULL
    OR NOT source.blocks_snapshot_present OR NOT source.goal_snapshot_present
    OR NOT public.learning_safe_task_blocks_valid(source.blocks)
  THEN RAISE EXCEPTION 'unsupported exact Library pin' USING ERRCODE='PZ201'; END IF;
  FOR block IN SELECT value FROM jsonb_array_elements(source.blocks)
    WHERE value->>'type' IN ('image','file') LOOP
    IF NOT EXISTS (SELECT 1 FROM public.learning_activity_version_media item
      WHERE item.activity_version_id=source.id AND item.tenant_id=source.tenant_id
        AND item.role=CASE WHEN block->>'type'='image' THEN 'task-image' ELSE 'task-file' END
        AND item.content_hash=block->>'contentHash') THEN
      RAISE EXCEPTION 'missing exact Library media' USING ERRCODE='PZ201';
    END IF;
  END LOOP;
  -- Reconstruct the published digest, including sample metadata. A missing sample
  -- must fail rather than becoming a new empty-sample publication in the copy.
  snapshot:=jsonb_build_object('activityId',source.activity_id,'versionNumber',source.version_number,
    'kind',source.canonical_kind,'title',source.title,'instructions',source.instructions,
    'goal',source.goal,'blocks',source.blocks,'resultMode',source.result_mode,'maxPoints',source.max_points,
    'policies',source.policy_snapshot,'moduleKey',source.module_key,'quizVersionId',source.quiz_version_id,
    'starterProjectVersionId',source.starter_project_version_id,'provenance',source.provenance,
    'sample',(SELECT jsonb_build_object('contentType',content_type,'contentHash',content_hash)
      FROM public.learning_activity_version_media WHERE activity_version_id=source.id AND role='sample'));
  SELECT * INTO media FROM public.learning_activity_version_media
    WHERE activity_version_id=source.id AND role='task-image'
      AND content_hash=(SELECT b->>'contentHash' FROM jsonb_array_elements(source.blocks)
                       WITH ORDINALITY x(b,i) WHERE b->>'type'='image' ORDER BY i LIMIT 1);
  IF media.content_hash IS NOT NULL THEN snapshot:=snapshot||jsonb_build_object('taskImage',
    jsonb_build_object('contentType',media.content_type,'contentHash',media.content_hash)); END IF;
  IF public.learning_activity_snapshot_digest(snapshot)<>source.content_digest THEN
    RAISE EXCEPTION 'incomplete exact Library snapshot' USING ERRCODE='PZ201';
  END IF;
  -- Published blocks already contain the leading instructions paragraph. The
  -- normal publisher adds it again from the draft instructions, so unwrap only
  -- that proven prefix before putting the recipient draft.
  draft_blocks:=source.blocks;
  IF length(trim(COALESCE(source.instructions,'')))>0 THEN
    IF source.blocks->0<>jsonb_build_object('type','paragraph','text',source.instructions) THEN
      RAISE EXCEPTION 'invalid exact Library instructions prefix' USING ERRCODE='PZ201';
    END IF;
    draft_blocks:=source.blocks-0;
  END IF;
  SELECT * INTO created FROM public.learning_activity_create(p_principal,p_tenant,
    CASE WHEN EXISTS (SELECT 1 FROM public.workspaces workspace WHERE workspace.tenant_id=p_tenant
      AND workspace.kind='personal') THEN 'personal' ELSE 'school' END::varchar,'private',
    source.canonical_kind,source.title,source.instructions,source.result_mode,source.max_points,
    source.policy_snapshot,source.module_key,NULL,NULL,NULL,p_request,to_jsonb(source.goal),'[]'::jsonb);
  IF created.result_code<>'ok' THEN RAISE EXCEPTION 'Library root unavailable' USING ERRCODE='PZ201'; END IF;
  FOR media IN SELECT * FROM public.learning_activity_version_media WHERE activity_version_id=source.id LOOP
    IF media.tenant_id<>source.tenant_id OR media.content_hash<>
      encode(public.digest(media.bytes,'sha256'),'hex') THEN
      RAISE EXCEPTION 'Library media integrity failed' USING ERRCODE='PZ201';
    END IF;
    INSERT INTO public.learning_activity_draft_media(tenant_id,activity_id,role,content_type,bytes,content_hash)
    VALUES(p_tenant,created.activity_id,media.role,media.content_type,media.bytes,media.content_hash);
  END LOOP;
  SELECT * INTO saved FROM public.learning_activity_draft_put(p_principal,p_tenant,created.activity_id,
    created.draft_revision,source.title,source.instructions,source.result_mode,source.max_points,
    source.policy_snapshot,source.module_key,NULL,NULL,to_jsonb(source.goal),draft_blocks);
  IF saved.result_code<>'ok' THEN RAISE EXCEPTION 'Library draft unavailable' USING ERRCODE='PZ201'; END IF;
  SELECT * INTO published FROM public.learning_activity_publish(p_principal,p_tenant,created.activity_id,
    saved.draft_revision,p_request||':publish');
  IF published.result_code<>'ok' THEN RAISE EXCEPTION 'Library publication unavailable' USING ERRCODE='PZ201'; END IF;
  RETURN published.activity_version_id;
END;
$$;

-- NULL preserves the old single-item API, -1 appends. A replacement is
-- bound to a block index in the exact optimistic revision, never to a role.
CREATE FUNCTION public.learning_task_media_slot(blocks jsonb,kind text,slot integer)
RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF slot IS NULL THEN
    RETURN (SELECT (i-1)::integer FROM jsonb_array_elements(blocks) WITH ORDINALITY x(b,i)
             WHERE b->>'type'=kind ORDER BY i LIMIT 1);
  END IF;
  IF slot=-1 THEN RETURN NULL; END IF;
  IF slot<0 OR (blocks->slot->>'type') IS DISTINCT FROM kind THEN RETURN -1; END IF;
  RETURN slot;
END $$;
REVOKE ALL ON FUNCTION public.learning_task_media_slot(jsonb,text,integer) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION public.learning_activity_draft_task_image_set(
    p_principal_id uuid,
    p_tenant_id uuid,
    p_activity_id uuid,
    p_expected_revision integer,
    p_bytes bytea,
    p_content_type varchar, p_slot integer)
RETURNS TABLE (
    result_code varchar,
    draft_revision integer,
    content_hash varchar
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_activity record;
    v_revision integer;
    v_hash varchar;
    v_blocks jsonb;
    v_position integer;
BEGIN
    IF p_content_type NOT IN ('image/png', 'image/jpeg', 'image/webp')
       OR p_bytes IS NULL
       OR octet_length(p_bytes) < 1
       OR octet_length(p_bytes) > 20000000 THEN
        RETURN QUERY SELECT 'invalid_media'::varchar, NULL::integer, NULL::varchar;
        RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_activity_id::text, 9001));

    SELECT activity.id, activity.draft_revision, activity.draft_payload
      INTO v_activity
      FROM public.learning_activities activity
     WHERE activity.id = p_activity_id
       AND activity.tenant_id = p_tenant_id
       AND activity.owner_principal_id = p_principal_id
       AND activity.archived_at IS NULL
       AND activity.reusable_authored_content = true
       AND activity.authoring_origin = 'canonical'
       AND activity.source_teacher_assignment_id IS NULL
       AND public.learning_author_can_use_tenant(p_principal_id, p_tenant_id)
     FOR UPDATE;

    IF v_activity.id IS NULL THEN
        RETURN QUERY SELECT 'activity_not_found'::varchar, NULL::integer, NULL::varchar;
        RETURN;
    END IF;

    IF p_expected_revision IS NULL OR v_activity.draft_revision <> p_expected_revision THEN
        RETURN QUERY SELECT 'revision_conflict'::varchar, v_activity.draft_revision, NULL::varchar;
        RETURN;
    END IF;

    v_hash := encode(public.digest(p_bytes, 'sha256'), 'hex');
    v_blocks := COALESCE(v_activity.draft_payload -> 'blocks','[]'::jsonb);
    v_position := public.learning_task_media_slot(v_blocks,'image',p_slot);
  IF v_position = -1 THEN
    RETURN QUERY SELECT 'invalid_draft'::varchar,NULL::integer,NULL::varchar; RETURN;
  END IF;
  IF v_position IS NULL THEN
        v_blocks := v_blocks || jsonb_build_array(jsonb_build_object(
            'type','image','alt','Изображение задания','contentHash',v_hash));
    ELSE
        v_blocks := jsonb_set(v_blocks,ARRAY[v_position::text,'contentHash'],to_jsonb(v_hash));
    END IF;
    IF NOT public.learning_safe_task_blocks_valid(
        public.learning_activity_task_blocks(v_blocks,
            NULLIF(v_activity.draft_payload ->> 'instructions','')::varchar)
    ) THEN
        RETURN QUERY SELECT 'invalid_draft'::varchar,NULL::integer,NULL::varchar; RETURN;
    END IF;

    INSERT INTO public.learning_activity_draft_media (
        tenant_id, activity_id, role, content_type, bytes, content_hash, updated_at
    ) VALUES (
        p_tenant_id, p_activity_id, 'task-image', p_content_type, p_bytes, v_hash, now()
    )
    ON CONFLICT DO NOTHING;
  PERFORM public.learning_prune_task_media(p_tenant_id,p_activity_id,v_blocks);

    UPDATE public.learning_activities activity
       SET draft_payload = activity.draft_payload || jsonb_build_object('blocks',v_blocks),
           draft_revision = activity.draft_revision + 1
     WHERE activity.id = p_activity_id
     RETURNING activity.draft_revision INTO v_revision;

    RETURN QUERY SELECT 'ok'::varchar, v_revision, v_hash;
END;
$$;

REVOKE ALL ON FUNCTION public.learning_activity_draft_task_image_set(uuid,uuid,uuid,integer,bytea,varchar,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_activity_draft_task_image_set(uuid,uuid,uuid,integer,bytea,varchar,integer) TO asalab_app;

CREATE OR REPLACE FUNCTION public.learning_activity_draft_task_image_set(
    p_principal_id uuid,
    p_tenant_id uuid,
    p_activity_id uuid,
    p_expected_revision integer,
    p_bytes bytea,
    p_content_type varchar
)
RETURNS TABLE(result_code varchar,draft_revision integer,content_hash varchar)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.learning_activity_draft_task_image_set($1,$2,$3,$4,$5,$6,NULL::integer)
$$;

CREATE OR REPLACE FUNCTION public.learning_activity_draft_task_file_set(
    p_principal_id uuid,p_tenant_id uuid,p_activity_id uuid,
    p_expected_revision integer,p_bytes bytea,p_name varchar,p_content_type varchar, p_slot integer)
RETURNS TABLE(result_code varchar,draft_revision integer,content_hash varchar)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_activity record; v_hash varchar; v_blocks jsonb;
        v_position integer; v_revision integer;
BEGIN
  IF p_bytes IS NULL OR octet_length(p_bytes) < 1
     OR octet_length(p_bytes) > (CASE WHEN p_content_type='application/pdf' THEN 25000000 ELSE 50000000 END)
     OR p_content_type IS NULL OR p_content_type IS DISTINCT FROM (CASE lower(substring(p_name FROM '[.]([^.]+)$'))
       WHEN 'mp4' THEN 'video/mp4'
       WHEN 'mp3' THEN 'audio/mpeg'
       WHEN 'wav' THEN 'audio/wav'
       WHEN 'pdf' THEN 'application/pdf'
       WHEN 'docx' THEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
       WHEN 'pptx' THEN 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
       WHEN 'xlsx' THEN 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
       WHEN 'txt' THEN 'text/plain'
       WHEN 'ino' THEN 'text/plain'
       WHEN 'csv' THEN 'text/csv'
       WHEN 'zip' THEN 'application/zip'
       WHEN 'sb3' THEN 'application/x.scratch.sb3'
       WHEN 'stl' THEN 'model/stl' END)
     OR (p_content_type='video/mp4' AND (octet_length(p_bytes)<32 OR substring(p_bytes FROM 5 FOR 4) <> decode('66747970','hex')))
     OR (p_content_type='audio/wav' AND (octet_length(p_bytes)<46 OR substring(p_bytes FROM 1 FOR 4) <> decode('52494646','hex') OR substring(p_bytes FROM 9 FOR 4) <> decode('57415645','hex')))
     OR (p_content_type='audio/mpeg' AND (octet_length(p_bytes)<32 OR (substring(p_bytes FROM 1 FOR 3) <> decode('494433','hex') AND substring(p_bytes FROM 1 FOR 1) <> decode('ff','hex'))))
     OR p_content_type='application/pdf' AND substring(p_bytes FROM 1 FOR 5) <> decode('255044462d','hex')
     OR p_name IS NULL OR length(trim(p_name)) NOT BETWEEN 5 AND 160
     OR p_name !~* '[.](pdf|docx|pptx|xlsx|txt|csv|sb3|stl|ino|zip|mp4|mp3|wav)$' OR p_name ~ '[[:cntrl:]]'
     OR position('/' IN p_name)>0 OR position(chr(92) IN p_name)>0 THEN
    RETURN QUERY SELECT 'invalid_media'::varchar,NULL::integer,NULL::varchar; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_activity_id::text,9001));
  SELECT activity.id,activity.draft_revision,activity.draft_payload INTO v_activity
    FROM public.learning_activities activity
   WHERE activity.id=p_activity_id AND activity.tenant_id=p_tenant_id
     AND activity.owner_principal_id=p_principal_id AND activity.archived_at IS NULL
     AND activity.reusable_authored_content AND activity.authoring_origin='canonical'
     AND activity.source_teacher_assignment_id IS NULL
     AND public.learning_author_can_use_tenant(p_principal_id,p_tenant_id)
   FOR UPDATE;
  IF v_activity.id IS NULL THEN
    RETURN QUERY SELECT 'activity_not_found'::varchar,NULL::integer,NULL::varchar; RETURN;
  END IF;
  IF p_expected_revision IS NULL OR v_activity.draft_revision<>p_expected_revision THEN
    RETURN QUERY SELECT 'revision_conflict'::varchar,v_activity.draft_revision,NULL::varchar; RETURN;
  END IF;
  v_hash := encode(public.digest(p_bytes,'sha256'),'hex');
  v_blocks := COALESCE(v_activity.draft_payload -> 'blocks','[]'::jsonb);
  v_position := public.learning_task_media_slot(v_blocks,'file',p_slot);
  IF v_position = -1 THEN
    RETURN QUERY SELECT 'invalid_draft'::varchar,NULL::integer,NULL::varchar; RETURN;
  END IF;
  IF v_position IS NULL THEN
    v_blocks := v_blocks || jsonb_build_array(jsonb_build_object(
      'type','file','name',p_name,'contentHash',v_hash));
  ELSE
    v_blocks := jsonb_set(v_blocks,ARRAY[v_position::text],jsonb_build_object(
      'type','file','name',p_name,'contentHash',v_hash));
  END IF;
  IF NOT public.learning_safe_task_blocks_valid(public.learning_activity_task_blocks(
    v_blocks,NULLIF(v_activity.draft_payload ->> 'instructions','')::varchar)) THEN
    RETURN QUERY SELECT 'invalid_draft'::varchar,NULL::integer,NULL::varchar; RETURN;
  END IF;
  INSERT INTO public.learning_activity_draft_media
    (tenant_id,activity_id,role,content_type,bytes,content_hash,updated_at)
  VALUES (p_tenant_id,p_activity_id,'task-file',p_content_type,p_bytes,v_hash,now())
  ON CONFLICT DO NOTHING;
  PERFORM public.learning_prune_task_media(p_tenant_id,p_activity_id,v_blocks);
  UPDATE public.learning_activities activity
     SET draft_payload=activity.draft_payload || jsonb_build_object('blocks',v_blocks),
         draft_revision=activity.draft_revision+1
   WHERE activity.id=p_activity_id RETURNING activity.draft_revision INTO v_revision;
  RETURN QUERY SELECT 'ok'::varchar,v_revision,v_hash;
END;
$$;

REVOKE ALL ON FUNCTION public.learning_activity_draft_task_file_set(uuid,uuid,uuid,integer,bytea,varchar,varchar,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_activity_draft_task_file_set(uuid,uuid,uuid,integer,bytea,varchar,varchar,integer) TO asalab_app;

CREATE OR REPLACE FUNCTION public.learning_activity_draft_task_file_set(
    p_principal_id uuid,p_tenant_id uuid,p_activity_id uuid,
    p_expected_revision integer,p_bytes bytea,p_name varchar,p_content_type varchar)
RETURNS TABLE(result_code varchar,draft_revision integer,content_hash varchar)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.learning_activity_draft_task_file_set($1,$2,$3,$4,$5,$6,$7,NULL::integer)
$$;

CREATE OR REPLACE FUNCTION public.learning_activity_draft_task_file_set(
    p_principal_id uuid,p_tenant_id uuid,p_activity_id uuid,
    p_expected_revision integer,p_bytes bytea,p_name varchar)
RETURNS TABLE(result_code varchar,draft_revision integer,content_hash varchar)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT * FROM public.learning_activity_draft_task_file_set($1,$2,$3,$4,$5,$6,'application/pdf'::varchar,NULL::integer)
$$;

CREATE OR REPLACE FUNCTION public.learning_activity_draft_task_image_get(
    p_principal_id uuid,
    p_tenant_id uuid,
    p_activity_id uuid,
    p_hash varchar
)
RETURNS TABLE (
    result_code varchar,
    content_type varchar,
    bytes bytea,
    content_hash varchar,
    draft_revision integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_activity record;
    v_media record;
BEGIN
    SELECT activity.id, activity.draft_revision
      INTO v_activity
      FROM public.learning_activities activity
     WHERE activity.id = p_activity_id
       AND activity.tenant_id = p_tenant_id
       AND activity.owner_principal_id = p_principal_id
       AND activity.archived_at IS NULL
       AND activity.reusable_authored_content = true
       AND activity.authoring_origin = 'canonical'
       AND activity.source_teacher_assignment_id IS NULL
       AND public.learning_author_can_use_tenant(p_principal_id, p_tenant_id);

    IF v_activity.id IS NULL THEN
        RETURN QUERY SELECT 'activity_not_found'::varchar, NULL::varchar, NULL::bytea,
                            NULL::varchar, NULL::integer;
        RETURN;
    END IF;

    SELECT media.content_type, media.bytes, media.content_hash
      INTO v_media
      FROM public.learning_activity_draft_media media
     WHERE media.tenant_id = p_tenant_id
       AND media.activity_id = p_activity_id
       AND media.role = 'task-image' AND media.content_hash=p_hash;

    IF v_media.content_hash IS NULL THEN
        RETURN QUERY SELECT 'sample_not_found'::varchar, NULL::varchar, NULL::bytea,
                            NULL::varchar, v_activity.draft_revision;
        RETURN;
    END IF;

    RETURN QUERY SELECT 'ok'::varchar, v_media.content_type::varchar, v_media.bytes::bytea,
                        v_media.content_hash::varchar, v_activity.draft_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.learning_activity_draft_task_image_get(uuid,uuid,uuid,varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_activity_draft_task_image_get(uuid,uuid,uuid,varchar) TO asalab_app;

CREATE OR REPLACE FUNCTION public.learning_activity_version_task_image_get(
    p_principal_id uuid,
    p_tenant_id uuid,
    p_activity_id uuid,
    p_activity_version_id uuid,
    p_hash varchar
)
RETURNS TABLE (
    result_code varchar,
    content_type varchar,
    bytes bytea,
    content_hash varchar
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_activity_id uuid;
    v_version_id uuid;
    v_media record;
BEGIN
    SELECT activity.id
      INTO v_activity_id
      FROM public.learning_activities activity
     WHERE activity.id = p_activity_id
       AND activity.tenant_id = p_tenant_id
       AND activity.owner_principal_id = p_principal_id
       AND activity.reusable_authored_content = true
       AND activity.authoring_origin <> 'legacy_runtime'
       AND public.learning_author_can_use_tenant(p_principal_id, p_tenant_id);

    IF v_activity_id IS NULL THEN
        RETURN QUERY SELECT 'activity_not_found'::varchar, NULL::varchar, NULL::bytea, NULL::varchar;
        RETURN;
    END IF;

    SELECT version.id
      INTO v_version_id
      FROM public.learning_activity_versions version
     WHERE version.id = p_activity_version_id
       AND version.tenant_id = p_tenant_id
       AND version.activity_id = p_activity_id
       AND version.canonical_contract_version = 1;

    IF v_version_id IS NULL THEN
        RETURN QUERY SELECT 'version_not_found'::varchar, NULL::varchar, NULL::bytea, NULL::varchar;
        RETURN;
    END IF;

    SELECT media.content_type, media.bytes, media.content_hash
      INTO v_media
      FROM public.learning_activity_version_media media
     WHERE media.tenant_id = p_tenant_id
       AND media.activity_version_id = p_activity_version_id
       AND media.role = 'task-image' AND media.content_hash=p_hash;

    IF v_media.content_hash IS NULL THEN
        RETURN QUERY SELECT 'sample_not_found'::varchar, NULL::varchar, NULL::bytea, NULL::varchar;
        RETURN;
    END IF;

    RETURN QUERY SELECT 'ok'::varchar, v_media.content_type::varchar, v_media.bytes::bytea,
                        v_media.content_hash::varchar;
END;
$$;

REVOKE ALL ON FUNCTION public.learning_activity_version_task_image_get(uuid,uuid,uuid,uuid,varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_activity_version_task_image_get(uuid,uuid,uuid,uuid,varchar) TO asalab_app;
