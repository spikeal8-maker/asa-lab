-- Compact MinIO descriptors in the existing immutable media envelope.
-- 6-byte binary tag + uploading tenant UUID + SHA-256 + uint32 BE length.
-- Preserve original content hashes, optimistic revisions and legacy bytea reads.
-- Only the trusted uploader can mint a reference for its own tenant. An
-- authorized catalogue copy retains the source scope, never a caller-supplied key.
CREATE FUNCTION public.learning_media_reference(data bytea, scope uuid)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT octet_length(data)=58 AND substring(data FROM 1 FOR 6)=decode('004153414d01','hex')
    AND substring(data FROM 7 FOR 16)=uuid_send(scope)
    AND substring(data FROM 55 FOR 4) BETWEEN int4send(1) AND int4send(50000000)
$$;
CREATE FUNCTION public.learning_media_hash(data bytea)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT encode(CASE WHEN octet_length(data)=58 AND substring(data FROM 1 FOR 6)=decode('004153414d01','hex')
   THEN substring(data FROM 23 FOR 32) ELSE public.digest(data,'sha256') END,'hex')
$$;
REVOKE ALL ON FUNCTION public.learning_media_reference(bytea,uuid),public.learning_media_hash(bytea) FROM PUBLIC;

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
    IF octet_length(p_bytes)=58 AND substring(p_bytes FROM 1 FOR 6)=decode('004153414d01','hex')
       AND (NOT public.learning_media_reference(p_bytes,p_tenant_id)
            OR substring(p_bytes FROM 55 FOR 4)>int4send(400000)) THEN
       RETURN QUERY SELECT 'invalid_media'::varchar,NULL::integer,NULL::varchar; RETURN;
    END IF;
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

    v_hash := public.learning_media_hash(p_bytes);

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
      public.learning_media_hash(media.bytes) THEN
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
    IF octet_length(p_bytes)=58 AND substring(p_bytes FROM 1 FOR 6)=decode('004153414d01','hex')
       AND (NOT public.learning_media_reference(p_bytes,p_tenant_id)
            OR substring(p_bytes FROM 55 FOR 4)>int4send(20000000)) THEN
       RETURN QUERY SELECT 'invalid_media'::varchar,NULL::integer,NULL::varchar; RETURN;
    END IF;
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

    v_hash := public.learning_media_hash(p_bytes);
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

CREATE OR REPLACE FUNCTION public.learning_activity_draft_task_file_set(
    p_principal_id uuid,p_tenant_id uuid,p_activity_id uuid,
    p_expected_revision integer,p_bytes bytea,p_name varchar,p_content_type varchar, p_slot integer)
RETURNS TABLE(result_code varchar,draft_revision integer,content_hash varchar)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_activity record; v_hash varchar; v_blocks jsonb;
        v_position integer; v_revision integer;
BEGIN
    IF octet_length(p_bytes)=58 AND substring(p_bytes FROM 1 FOR 6)=decode('004153414d01','hex')
       AND (NOT public.learning_media_reference(p_bytes,p_tenant_id)
            OR substring(p_bytes FROM 55 FOR 4)>int4send(CASE WHEN p_content_type='application/pdf' THEN 25000000 ELSE 50000000 END)) THEN
       RETURN QUERY SELECT 'invalid_media'::varchar,NULL::integer,NULL::varchar; RETURN;
    END IF;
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
     OR (NOT public.learning_media_reference(p_bytes,p_tenant_id) AND (
        (p_content_type='video/mp4' AND (octet_length(p_bytes)<32 OR substring(p_bytes FROM 5 FOR 4) <> decode('66747970','hex')))
     OR (p_content_type='audio/wav' AND (octet_length(p_bytes)<46 OR substring(p_bytes FROM 1 FOR 4) <> decode('52494646','hex') OR substring(p_bytes FROM 9 FOR 4) <> decode('57415645','hex')))
     OR (p_content_type='audio/mpeg' AND (octet_length(p_bytes)<32 OR (substring(p_bytes FROM 1 FOR 3) <> decode('494433','hex') AND substring(p_bytes FROM 1 FOR 1) <> decode('ff','hex'))))
     OR p_content_type='application/pdf' AND substring(p_bytes FROM 1 FOR 5) <> decode('255044462d','hex')))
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
  v_hash := public.learning_media_hash(p_bytes);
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
