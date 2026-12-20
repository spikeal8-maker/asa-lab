-- A discarded draft is also archived so all existing delivery and publication
-- guards apply. Only roots are moved. Published snapshots and classroom history
-- are never deleted or rewritten by these commands.
ALTER TABLE public.learning_activities
  ADD COLUMN trashed_at timestamptz,
  ADD CONSTRAINT learning_activity_trash_draft CHECK (
    trashed_at IS NULL OR (archived_at IS NOT NULL AND reusable_authored_content
      AND current_published_version_id IS NULL AND draft_base_version_id IS NULL)
  );
ALTER TABLE public.courses
  ADD COLUMN trashed_at timestamptz,
  ADD CONSTRAINT course_trash_draft CHECK (
    trashed_at IS NULL OR (archived_at IS NOT NULL AND draft_active AND draft_base_version_id IS NULL)
  );

-- The destructive, pre-versioning procedure has no application callers.
-- DELETE /api/courses/:id remains a compatibility archive action.
REVOKE ALL ON FUNCTION public.course_delete(uuid,uuid) FROM PUBLIC,asalab_app;

CREATE OR REPLACE FUNCTION public.course_library_list_v3(p_principal_id uuid)
RETURNS TABLE(
  id uuid,title varchar,summary varchar,visibility varchar,age_band varchar,
  section_count integer,lesson_count integer,assignment_count integer,shared_with integer,
  copied_from_course_id uuid,publication_state varchar,published_version integer,
  published_at timestamptz,created_at timestamptz,updated_at timestamptz,
  draft_revision integer,archived_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT base.id,base.title,base.summary,base.visibility,base.age_band,
         base.section_count,base.lesson_count,base.assignment_count,base.shared_with,
         base.copied_from_course_id,base.publication_state,base.published_version,
         base.published_at,base.created_at,base.updated_at,base.draft_revision,course.archived_at
    FROM public.course_library_list_v2(p_principal_id) base
    JOIN public.courses course ON course.id=base.id
   WHERE course.trashed_at IS NULL
   ORDER BY (course.archived_at IS NOT NULL), base.updated_at DESC, base.id;
$$;

-- Keep the existing archive/restore contract, but a discarded course must be
-- restored explicitly from Trash. Lock on the same row as course assignment.
ALTER FUNCTION public.course_archive_set(uuid,uuid,boolean,integer)
  RENAME TO course_archive_set_before_trash;
REVOKE ALL ON FUNCTION public.course_archive_set_before_trash(uuid,uuid,boolean,integer)
  FROM PUBLIC,asalab_app;
CREATE FUNCTION public.course_archive_set(
  p_principal uuid,p_course uuid,p_archived boolean,p_expected_revision integer
)
RETURNS TABLE(result_code varchar,draft_revision integer,archived_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.courses c
   WHERE c.id=p_course AND c.owner_principal_id=p_principal AND c.trashed_at IS NULL
     AND public.learning_author_can_use_tenant(p_principal,c.tenant_id)
   FOR UPDATE;
  IF NOT FOUND OR p_archived IS NULL THEN
    RETURN QUERY SELECT 'course_not_found'::varchar,NULL::integer,NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM public.course_archive_set_before_trash(
    p_principal,p_course,p_archived,p_expected_revision);
END;
$$;

-- Reject edits from a stale tab, including edits with a freshly fetched
-- revision. Both the metadata and outline paths take this row lock.
CREATE OR REPLACE FUNCTION public.course_draft_lock(p_principal uuid,p_course uuid,p_expected integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.courses c
   WHERE c.id=p_course AND c.owner_principal_id=p_principal
     AND c.trashed_at IS NULL AND c.draft_revision=p_expected
   FOR UPDATE;
  RETURN FOUND;
END;
$$;

ALTER FUNCTION public.course_save_v2(uuid,uuid,uuid,varchar,varchar,varchar,varchar,integer,varchar)
  RENAME TO course_save_v2_before_trash;
REVOKE ALL ON FUNCTION public.course_save_v2_before_trash(uuid,uuid,uuid,varchar,varchar,varchar,varchar,integer,varchar)
  FROM PUBLIC,asalab_app;
CREATE FUNCTION public.course_save_v2(
  p_principal uuid,p_tenant uuid,p_course uuid,p_title varchar,p_summary varchar,p_age varchar,
  p_visibility varchar,p_expected_revision integer,p_request varchar
)
RETURNS TABLE(result_code varchar,id uuid,draft_revision integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_trashed boolean;
BEGIN
  IF p_course IS NOT NULL THEN
    SELECT c.trashed_at IS NOT NULL INTO v_trashed FROM public.courses c
     WHERE c.id=p_course AND c.owner_principal_id=p_principal FOR UPDATE;
    IF v_trashed THEN
      RETURN QUERY SELECT 'draft_conflict'::varchar,NULL::uuid,NULL::integer;
      RETURN;
    END IF;
  END IF;
  RETURN QUERY SELECT * FROM public.course_save_v2_before_trash(
    p_principal,p_tenant,p_course,p_title,p_summary,p_age,p_visibility,p_expected_revision,p_request);
END;
$$;

-- content_shares uses polymorphic IDs rather than a foreign key. Serialize
-- concurrent grants with trash/purge as an FK would, and disallow stale IDs.
ALTER FUNCTION public.content_share_add(uuid,varchar,uuid,varchar)
  RENAME TO content_share_add_before_trash;
REVOKE ALL ON FUNCTION public.content_share_add_before_trash(uuid,varchar,uuid,varchar)
  FROM PUBLIC,asalab_app;
CREATE FUNCTION public.content_share_add(
  p_principal_id uuid,p_kind varchar,p_subject_id uuid,p_email varchar
)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_kind='course' THEN
    PERFORM 1 FROM public.courses c
     WHERE c.id=p_subject_id AND c.owner_principal_id=p_principal_id AND c.trashed_at IS NULL
     FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  RETURN public.content_share_add_before_trash(p_principal_id,p_kind,p_subject_id,p_email);
END;
$$;

-- Read only minimal metadata. The existing course list still includes its
-- archive; this endpoint supplies the two bins without exposing draft bodies.
CREATE FUNCTION public.author_lifecycle_list(p_principal uuid,p_tenant uuid,p_kind varchar)
RETURNS TABLE(id uuid,title varchar,draft_revision integer,area varchar,changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT a.id,a.title,a.draft_revision,
         (CASE WHEN a.trashed_at IS NULL THEN 'archive' ELSE 'trash' END)::varchar,
         coalesce(a.trashed_at,a.archived_at) AS changed_at
    FROM public.learning_activities a
   WHERE p_kind='activity' AND a.archived_at IS NOT NULL
     AND a.owner_principal_id=p_principal AND a.tenant_id=p_tenant
     AND public.learning_author_can_use_tenant(p_principal,p_tenant)
     AND a.reusable_authored_content AND a.authoring_origin<>'legacy_runtime'
     AND NOT EXISTS (
       SELECT 1 FROM public.learning_migration_compatibility_activity_versions m
        WHERE m.learning_activity_version_id=a.current_published_version_id)
  UNION ALL
  SELECT c.id,c.title,c.draft_revision,'trash'::varchar,c.trashed_at
    FROM public.courses c
   WHERE p_kind='course' AND c.trashed_at IS NOT NULL
     AND c.owner_principal_id=p_principal AND c.tenant_id=p_tenant
     AND public.learning_author_can_use_tenant(p_principal,p_tenant)
   ORDER BY changed_at DESC,id;
$$;

CREATE FUNCTION public.author_lifecycle_set(
  p_principal uuid,p_tenant uuid,p_kind varchar,p_id uuid,p_action varchar,p_expected integer
)
RETURNS varchar
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  a public.learning_activities%ROWTYPE;
  c public.courses%ROWTYPE;
  v_revision integer;
  v_archived boolean;
  v_trashed boolean;
  v_next_archived timestamptz;
  v_next_trashed timestamptz;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('archive','trash','restore','purge')
     OR p_kind IS NULL OR p_kind NOT IN ('activity','course')
     OR (p_action='archive' AND p_kind='course') THEN
    RETURN 'invalid_request';
  END IF;
  IF NOT public.learning_author_can_use_tenant(p_principal,p_tenant) THEN
    RETURN 'not_found';
  END IF;

  IF p_kind='activity' THEN
    -- Same lock order as draft edits, media updates and publication.
    PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text,9001));
    SELECT * INTO a FROM public.learning_activities root
     WHERE root.id=p_id AND root.tenant_id=p_tenant AND root.owner_principal_id=p_principal
       AND root.reusable_authored_content AND root.authoring_origin<>'legacy_runtime'
       AND NOT EXISTS (
         SELECT 1 FROM public.learning_migration_compatibility_activity_versions m
          WHERE m.learning_activity_version_id=root.current_published_version_id)
     FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    v_revision:=a.draft_revision;
    v_archived:=a.archived_at IS NOT NULL;
    v_trashed:=a.trashed_at IS NOT NULL;
  ELSE
    SELECT * INTO c FROM public.courses root
     WHERE root.id=p_id AND root.tenant_id=p_tenant AND root.owner_principal_id=p_principal
     FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    v_revision:=c.draft_revision;
    v_archived:=c.archived_at IS NOT NULL;
    v_trashed:=c.trashed_at IS NOT NULL;
  END IF;

  IF v_revision IS DISTINCT FROM p_expected OR p_expected IS NULL THEN RETURN 'revision_conflict'; END IF;
  IF (p_action IN ('archive','trash') AND v_archived)
     OR (p_action='purge' AND NOT v_trashed)
     OR (p_action='restore' AND (NOT v_archived OR (p_kind='course' AND NOT v_trashed))) THEN
    RETURN 'state_conflict';
  END IF;

  -- Recheck under the root lock on BOTH transitions. Every student-facing
  -- attempt/result and every pinned activity has an immutable version upstream.
  IF p_action IN ('trash','purge') THEN
    IF p_kind='activity' THEN
      IF a.current_published_version_id IS NOT NULL OR a.draft_base_version_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM public.learning_activity_versions v WHERE v.activity_id=p_id)
      THEN RETURN 'in_use'; END IF;
    ELSE
      IF NOT c.draft_active OR c.draft_base_version_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM public.course_versions v WHERE v.course_id=p_id)
         OR EXISTS (SELECT 1 FROM public.classroom_course_runs r WHERE r.course_id=p_id)
         OR EXISTS (SELECT 1 FROM public.courses copy WHERE copy.copied_from_course_id=p_id)
         OR EXISTS (SELECT 1 FROM public.course_catalogue_copy_receipts receipt
                      WHERE receipt.source_course_id=p_id OR receipt.target_course_id=p_id)
         OR EXISTS (SELECT 1 FROM public.content_shares s
                      WHERE s.subject_kind='course' AND s.subject_id=p_id)
      THEN RETURN 'in_use'; END IF;
    END IF;
  END IF;

  IF p_action='purge' THEN
    BEGIN
      IF p_kind='activity' THEN
        DELETE FROM public.learning_activities WHERE id=p_id;
      ELSE
        DELETE FROM public.courses WHERE id=p_id;
      END IF;
    EXCEPTION WHEN foreign_key_violation THEN
      RETURN 'in_use';
    END;
  ELSE
    v_next_archived:=CASE WHEN p_action<>'restore' THEN now() END;
    v_next_trashed:=CASE WHEN p_action='trash' THEN now() END;
    IF p_kind='activity' THEN
      -- For published content a new source_draft_revision would falsely report
      -- edits. A standalone draft can advance its revision on every transition
      -- so a stale purge confirmation cannot delete a restored draft.
      UPDATE public.learning_activities
         SET archived_at=v_next_archived,trashed_at=v_next_trashed,
             draft_revision=v_revision + CASE WHEN a.current_published_version_id IS NULL THEN 1 ELSE 0 END
       WHERE id=p_id;
    ELSE
      -- The existing course trigger increments draft_revision.
      UPDATE public.courses
         SET archived_at=v_next_archived,trashed_at=v_next_trashed,updated_at=now()
       WHERE id=p_id;
    END IF;
  END IF;
  INSERT INTO public.audit_events(tenant_id,entity_type,entity_id,action,payload_json)
  VALUES(p_tenant,p_kind,p_id,p_kind||'.'||CASE p_action
    WHEN 'archive' THEN 'archived' WHEN 'restore' THEN 'restored'
    WHEN 'trash' THEN 'trashed' WHEN 'purge' THEN 'purged' END,
    jsonb_build_object('actorPrincipalId',p_principal,'draftRevision',v_revision));
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION
  public.course_archive_set(uuid,uuid,boolean,integer),
  public.course_save_v2(uuid,uuid,uuid,varchar,varchar,varchar,varchar,integer,varchar),
  public.content_share_add(uuid,varchar,uuid,varchar),
  public.author_lifecycle_list(uuid,uuid,varchar),
  public.author_lifecycle_set(uuid,uuid,varchar,uuid,varchar,integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  public.course_archive_set(uuid,uuid,boolean,integer),
  public.course_save_v2(uuid,uuid,uuid,varchar,varchar,varchar,varchar,integer,varchar),
  public.content_share_add(uuid,varchar,uuid,varchar),
  public.author_lifecycle_list(uuid,uuid,varchar),
  public.author_lifecycle_set(uuid,uuid,varchar,uuid,varchar,integer)
  TO asalab_app;

-- A late retry of a successful create must not resurrect a purged draft.
-- Keep only a digest, never the title, payload, media or classroom identity.
CREATE TABLE public.author_retired_creations(
  request_digest varchar(64) PRIMARY KEY
);
ALTER TABLE public.author_retired_creations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.author_retired_creations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.author_retired_creations FROM PUBLIC,asalab_app;
CREATE FUNCTION public.author_creation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_item record; v_digest varchar;
BEGIN
  IF TG_OP='DELETE' THEN v_item:=OLD; ELSE v_item:=NEW; END IF;
  IF v_item.creation_request_id IS NOT NULL THEN
    v_digest:=public.learning_activity_snapshot_digest(jsonb_build_array(
      TG_TABLE_NAME,v_item.owner_principal_id,
      CASE WHEN TG_TABLE_NAME='learning_activities' THEN v_item.tenant_id END,
      v_item.creation_request_id));
    IF TG_OP='DELETE' THEN
      INSERT INTO public.author_retired_creations VALUES (v_digest) ON CONFLICT DO NOTHING;
    ELSIF EXISTS(SELECT 1 FROM public.author_retired_creations WHERE request_digest=v_digest) THEN
      RAISE EXCEPTION 'Author creation request retired' USING ERRCODE='PZ368';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.author_creation_guard() FROM PUBLIC,asalab_app;
CREATE TRIGGER course_creation_guard AFTER INSERT OR DELETE ON public.courses
  FOR EACH ROW EXECUTE FUNCTION public.author_creation_guard();
CREATE TRIGGER activity_creation_guard AFTER INSERT OR DELETE ON public.learning_activities
  FOR EACH ROW EXECUTE FUNCTION public.author_creation_guard();

-- Enforce archive on fresh deliveries from any published course, including
-- legacy adapters. Exact replay returns the prior run before any INSERT.
CREATE FUNCTION public.course_activity_archive_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_pin record;
BEGIN
  FOR v_pin IN
    SELECT root.archived_at FROM public.learning_activities root
    JOIN public.course_author_version_pins(
      NEW.assigned_by_principal_id,NEW.course_id,NEW.course_version_id
    ) pin ON pin.activity_id=root.id
    ORDER BY root.id FOR SHARE OF root
  LOOP
    IF v_pin.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'Archived course activity' USING ERRCODE='PZ369';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.course_activity_archive_guard() FROM PUBLIC,asalab_app;
CREATE TRIGGER course_activity_archive_guard BEFORE INSERT ON public.classroom_course_runs
  FOR EACH ROW EXECUTE FUNCTION public.course_activity_archive_guard();

-- Serialize direct delivery against archive. If already archived, only return
-- an authorized receipt matching the original version, group, audience and due
-- date. Nothing is inserted, reopened or reissued along this path.
ALTER FUNCTION public.learning_direct_assignment_create(uuid,uuid,uuid,uuid,timestamptz,varchar,uuid[],varchar)
  RENAME TO learning_direct_assignment_before_archive;
REVOKE ALL ON FUNCTION public.learning_direct_assignment_before_archive(uuid,uuid,uuid,uuid,timestamptz,varchar,uuid[],varchar)
  FROM PUBLIC,asalab_app;
CREATE FUNCTION public.learning_direct_assignment_create(
  p_actor_principal_id uuid,p_tenant_id uuid,p_classroom_id uuid,
  p_learning_activity_version_id uuid,p_due_at timestamptz,
  p_audience_type varchar,p_named_seat_ids uuid[],p_request_id varchar
)
RETURNS TABLE (
  result_code varchar,classroom_assignment_id uuid,activity_run_id uuid,
  audience_id uuid,assigned_count integer,reused boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_archived timestamptz;
BEGIN
  SELECT root.archived_at INTO v_archived
    FROM public.learning_activity_versions version
    JOIN public.learning_activities root ON root.id=version.activity_id
   WHERE version.id=p_learning_activity_version_id AND root.tenant_id=p_tenant_id
     AND root.owner_principal_id=p_actor_principal_id AND root.reusable_authored_content
   FOR SHARE OF root;
  IF v_archived IS NULL THEN
    RETURN QUERY SELECT * FROM public.learning_direct_assignment_before_archive(
      p_actor_principal_id,p_tenant_id,p_classroom_id,p_learning_activity_version_id,
      p_due_at,p_audience_type,p_named_seat_ids,p_request_id);
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'ok'::varchar,run.source_classroom_assignment_id,run.id,aud.id,
           (SELECT count(*)::integer FROM public.learning_audience_membership_claims claim
             WHERE claim.audience_id=aud.id),true
      FROM public.activity_runs run
      JOIN public.learning_audience_definitions aud ON aud.target_activity_run_id=run.id
       AND aud.created_by_principal_id=p_actor_principal_id
       AND aud.creation_request_id='vsaudience:'||p_request_id
      JOIN public.principals actor ON actor.id=p_actor_principal_id AND actor.kind='account'
      JOIN public.classroom_memberships member ON member.account_id=actor.account_id
       AND member.classroom_id=run.classroom_id AND member.member_role IN ('owner','co_teacher')
      JOIN public.classrooms room ON room.id=run.classroom_id AND room.status='active'
     WHERE run.tenant_id=p_tenant_id AND run.created_by_principal_id=p_actor_principal_id
       AND run.source_kind='direct' AND run.creation_request_id='vsrun:'||p_request_id
       AND run.learning_activity_version_id=p_learning_activity_version_id
       AND run.classroom_id=p_classroom_id AND run.due_at IS NOT DISTINCT FROM p_due_at
       AND aud.audience_type=p_audience_type
       AND ((p_audience_type='whole_class' AND coalesce(cardinality(p_named_seat_ids),0)=0)
         OR (p_audience_type='named_learners' AND cardinality(p_named_seat_ids)>0
           AND cardinality(p_named_seat_ids)=(SELECT count(DISTINCT id) FROM unnest(p_named_seat_ids) id)
           -- Compare the initial audience. A withdrawn or ineligible seat
           -- yields NULL and cannot accidentally match a shorter new request.
           AND ARRAY(SELECT id FROM unnest(p_named_seat_ids) id ORDER BY id)=ARRAY(
             SELECT seat.id FROM public.learning_audience_named_members target
               JOIN public.learning_audience_operations op ON op.id=target.added_by_operation_id
                AND op.operation_kind='initial_materialization'
               LEFT JOIN public.learner_identity_links link
                 ON link.learner_identity_id=target.learner_identity_id AND link.status='active'
                AND target.removed_at IS NULL AND link.seat_id IN (
                  SELECT s.id FROM public.classroom_student_seats s WHERE s.classroom_id=run.classroom_id)
               LEFT JOIN public.classroom_student_seats seat ON seat.id=link.seat_id
                AND seat.status IN ('issued','active')
              WHERE target.audience_id=aud.id
              ORDER BY seat.id)));
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'forbidden'::varchar,NULL::uuid,NULL::uuid,NULL::uuid,0,false;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_direct_assignment_create(uuid,uuid,uuid,uuid,timestamptz,varchar,uuid[],varchar)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_direct_assignment_create(uuid,uuid,uuid,uuid,timestamptz,varchar,uuid[],varchar)
  TO asalab_app;
