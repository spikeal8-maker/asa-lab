-- Private read-only robotics presentation attached to an existing written
-- response. No publication, project ownership transfer or auto-grading.
CREATE TABLE public.learning_robotics_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  title varchar(255) NOT NULL,
  source_hash bytea NOT NULL CHECK (octet_length(source_hash)=32),
  review_artifact jsonb NOT NULL CHECK (
    review_artifact @> '{"schemaVersion":7,"status":"simulation","viewerFamily":"robotics","capabilities":{"readOnly":true,"interactive":true,"download":false}}'
    AND octet_length(review_artifact::text)<=8388608
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,attempt_id) REFERENCES public.learning_attempts(tenant_id,id) ON DELETE CASCADE,
  UNIQUE (attempt_id,project_id,revision)
);
ALTER TABLE public.learning_robotics_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_robotics_snapshots FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.learning_robotics_snapshots FROM PUBLIC,asalab_app;

-- A revision may reuse exactly the snapshot in its predecessor's submitted
-- essay. Keep a private reference instead of copying a multi-megabyte model or
-- rewriting the learner's frozen text. No endpoint accepts a link from a client.
CREATE TABLE public.learning_robotics_revisions (
  tenant_id uuid NOT NULL,
  attempt_id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL REFERENCES public.learning_robotics_snapshots(id),
  FOREIGN KEY (tenant_id,attempt_id) REFERENCES public.learning_attempts(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE public.learning_robotics_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_robotics_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.learning_robotics_revisions FROM PUBLIC,asalab_app;

CREATE FUNCTION public.learning_robotics_snapshot_ids(p_attempt uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT id FROM public.learning_robotics_snapshots WHERE attempt_id=p_attempt
  UNION ALL
  SELECT snapshot_id FROM public.learning_robotics_revisions WHERE attempt_id=p_attempt;
$$;
REVOKE ALL ON FUNCTION public.learning_robotics_snapshot_ids(uuid) FROM PUBLIC,asalab_app;

-- Only the standard revision-start transaction seeds this relation. Updating
-- draft text, including pasting the ID of a real receipt, cannot seed it.
CREATE FUNCTION public.learning_inherit_robotics_snapshot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  INSERT INTO public.learning_robotics_revisions(tenant_id,attempt_id,snapshot_id)
  SELECT current_attempt.tenant_id,current_attempt.id,s.id
    FROM public.learning_attempts current_attempt
    JOIN public.learning_attempts prior ON prior.id=current_attempt.revision_of_attempt_id
      AND prior.tenant_id=current_attempt.tenant_id AND prior.classroom_id=current_attempt.classroom_id
      AND prior.classroom_assignment_id=current_attempt.classroom_assignment_id
      AND prior.activity_participation_id=current_attempt.activity_participation_id
      AND prior.learner_identity_id=current_attempt.learner_identity_id
      AND prior.learning_activity_version_id=current_attempt.learning_activity_version_id
      AND prior.attempt_number=current_attempt.attempt_number-1
      AND prior.state='closed' AND prior.invalidated_at IS NULL
    JOIN public.learning_submissions submitted ON submitted.tenant_id=prior.tenant_id
      AND submitted.attempt_id=prior.id AND submitted.payload_manifest->>'kind'='essay'
      AND submitted.payload_manifest->>'text'=NEW.response_text
      AND submitted.payload_digest=encode(sha256(convert_to(NEW.response_text,'UTF8')),'hex')
    CROSS JOIN LATERAL public.learning_robotics_snapshot_ids(prior.id) available(snapshot_id)
    JOIN public.learning_robotics_snapshots s ON s.id=available.snapshot_id AND s.tenant_id=NEW.tenant_id
   WHERE current_attempt.tenant_id=NEW.tenant_id AND current_attempt.id=NEW.attempt_id
     AND current_attempt.state='in_progress' AND current_attempt.invalidated_at IS NULL
     AND (SELECT result.review_decision FROM public.assessment_results result
           WHERE result.tenant_id=prior.tenant_id AND result.attempt_id=prior.id
           ORDER BY result.revision_number DESC LIMIT 1)='changes_requested'
     AND position(('[Робот ASA Lab · '||s.id::text||']') in NEW.response_text)>0;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_inherit_robotics_snapshot() FROM PUBLIC,asalab_app;
CREATE TRIGGER learning_inherit_robotics_snapshot AFTER INSERT ON public.learning_essay_drafts
FOR EACH ROW WHEN (NEW.revision=0 AND position('[Робот ASA Lab · ' in NEW.response_text)>0)
EXECUTE FUNCTION public.learning_inherit_robotics_snapshot();

CREATE FUNCTION public.learning_robotics_projects(p_actor uuid,p_run uuid,p_attempt uuid)
RETURNS TABLE(project_id uuid,title varchar,revision integer,updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE scope jsonb;
BEGIN
  scope:=public.learning_essay_access(p_actor,p_run);
  IF (scope->>'writable')::boolean IS NOT TRUE THEN RETURN; END IF;
  PERFORM FROM public.learning_attempts a
    JOIN public.learning_activity_versions v ON v.tenant_id=a.tenant_id AND v.id=a.learning_activity_version_id
    WHERE a.id=p_attempt AND a.tenant_id=(scope->>'tenantId')::uuid
      AND a.classroom_id=(scope->>'classroomId')::uuid AND a.activity_participation_id=(scope->>'participationId')::uuid
      AND a.learner_identity_id=(scope->>'learnerId')::uuid AND v.id=(scope->>'versionId')::uuid
      AND a.state='in_progress' AND a.invalidated_at IS NULL AND v.canonical_kind='essay'
      AND position('Инструмент ASA Lab · Робототехника' in v.instructions)>0
      FOR UPDATE OF a;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY
    SELECT p.id,p.title,d.revision,d.updated_at
      FROM public.projects p
      JOIN public.project_drafts d ON d.project_id=p.id AND d.tenant_id=p.tenant_id
     WHERE p.owner_principal_id=p_actor AND p.module_key='robotics' AND p.status='active'
       AND (p.project_scope='personal' OR (p.project_scope='classroom' AND p.classroom_id=(scope->>'classroomId')::uuid))
       AND EXISTS(SELECT FROM public.project_context_for_principal(p_actor,p.id))
       AND public.learning_original_project_action_allowed(p.id,'generic_status')
       AND NOT EXISTS(SELECT FROM public.learning_submissions s WHERE s.project_id=p.id)
     ORDER BY d.updated_at DESC,p.id;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_robotics_projects(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_robotics_projects(uuid,uuid,uuid) TO asalab_app;

CREATE FUNCTION public.learning_robotics_source(p_actor uuid,p_run uuid,p_attempt uuid,p_project uuid,p_revision integer)
RETURNS TABLE(document_json jsonb,source_hash bytea)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT d.document_json,sha256(convert_to(d.document_json::text,'UTF8'))
    FROM public.learning_robotics_projects(p_actor,p_run,p_attempt) p
    JOIN public.project_drafts d ON d.project_id=p.project_id AND d.revision=p.revision
   WHERE p.project_id=p_project AND p.revision=p_revision AND octet_length(d.document_json::text)<=8388608;
$$;
REVOKE ALL ON FUNCTION public.learning_robotics_source(uuid,uuid,uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_robotics_source(uuid,uuid,uuid,uuid,integer) TO asalab_app;

-- Only the server constructs p_artifact. Recheck actor, attempt state, document
-- hash and exact revision under lock after validation and before freezing.
CREATE FUNCTION public.learning_robotics_attach(p_actor uuid,p_run uuid,p_attempt uuid,p_project uuid,p_revision integer,
                                               p_source_hash bytea,p_artifact jsonb)
RETURNS TABLE(snapshot_id uuid,title varchar,revision integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item record;
BEGIN
  IF p_artifact IS NULL OR NOT (p_artifact @> '{"schemaVersion":7,"status":"simulation","viewerFamily":"robotics","capabilities":{"readOnly":true,"interactive":true,"download":false}}')
    OR p_artifact#>>'{provenance,publicationId}' IS DISTINCT FROM p_project::text
    OR p_artifact#>>'{provenance,revisionNumber}' IS DISTINCT FROM p_revision::text
    OR octet_length(p_artifact::text)>8388608 THEN RETURN; END IF;
  PERFORM FROM public.learning_robotics_projects(p_actor,p_run,p_attempt) p
    WHERE p.project_id=p_project AND p.revision=p_revision;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT a.tenant_id,p.title INTO item
    FROM public.projects p
    JOIN public.project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
    JOIN public.learning_attempts a ON a.id=p_attempt AND a.state='in_progress'
   WHERE p.id=p_project AND p.owner_principal_id=p_actor AND p.status='active'
     AND p.module_key='robotics' AND d.revision=p_revision
     AND sha256(convert_to(d.document_json::text,'UTF8'))=p_source_hash
     FOR SHARE OF p,d;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT s.id,s.title,s.revision FROM public.learning_robotics_snapshots s
    WHERE s.id IN (SELECT public.learning_robotics_snapshot_ids(p_attempt))
      AND s.tenant_id=item.tenant_id AND s.project_id=p_project AND s.revision=p_revision AND s.source_hash=p_source_hash;
  IF FOUND THEN RETURN; END IF;
  -- Another browser tab can still be editing an unsaved marker. Never
  -- evict its snapshot. Replays above still work when the limit is reached.
  IF (SELECT count(*) FROM public.learning_robotics_snapshot_ids(p_attempt))>=4 THEN
    RAISE EXCEPTION 'robotics_snapshot_limit' USING ERRCODE='P7R02';
  END IF;
  RETURN QUERY INSERT INTO public.learning_robotics_snapshots AS s
    (tenant_id,attempt_id,project_id,revision,title,source_hash,review_artifact)
    VALUES(item.tenant_id,p_attempt,p_project,p_revision,item.title,p_source_hash,p_artifact)
    RETURNING s.id,s.title,s.revision;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_robotics_attach(uuid,uuid,uuid,uuid,integer,bytea,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_robotics_attach(uuid,uuid,uuid,uuid,integer,bytea,jsonb) TO asalab_app;

CREATE FUNCTION public.learning_robotics_review(p_account uuid,p_class uuid,p_attempt uuid,p_snapshot uuid)
RETURNS TABLE(title varchar,revision integer,created_at timestamptz,review_artifact jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT s.title,s.revision,s.created_at,s.review_artifact
    FROM public.learning_robotics_snapshots s
    JOIN public.learning_attempts a ON a.id=p_attempt AND a.tenant_id=s.tenant_id
    CROSS JOIN public.learning_teacher_exact_essay_submission(p_account,p_class,p_attempt) frozen
   WHERE s.id=p_snapshot AND s.id IN (SELECT public.learning_robotics_snapshot_ids(p_attempt))
     AND a.invalidated_at IS NULL
     AND position(('[Робот ASA Lab · '||s.id::text||']') in frozen.response_text)>0;
$$;
REVOKE ALL ON FUNCTION public.learning_robotics_review(uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_robotics_review(uuid,uuid,uuid,uuid) TO asalab_app;

-- Only this attempt’s own or inherited snapshot may be submitted. The marker is a user-editable
-- reference, never proof. Check the exact text being frozen (not a previous
-- draft). Throwing here rolls back the submission and leaves the draft editable.
-- The games receipt trigger in 0371 runs later in the same transaction.
CREATE FUNCTION public.learning_verify_robotics_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE body text:=NEW.payload_manifest->>'text'; snapshot uuid; references_count integer;
BEGIN
  SELECT count(*) INTO references_count
    FROM regexp_matches(body,'\[[[:space:]]*Робот[[:space:]]+ASA[[:space:]]+Lab','gi');
  IF references_count>0 THEN
    IF references_count=1 THEN
      SELECT s.id INTO snapshot FROM public.learning_robotics_snapshots s
       JOIN public.learning_attempts a ON a.id=NEW.attempt_id AND a.tenant_id=s.tenant_id
       JOIN public.learning_activity_versions v ON v.id=a.learning_activity_version_id AND v.tenant_id=a.tenant_id
       WHERE s.tenant_id=NEW.tenant_id AND s.id IN (SELECT public.learning_robotics_snapshot_ids(NEW.attempt_id))
         AND a.state='in_progress'
         AND a.invalidated_at IS NULL AND v.canonical_kind='essay'
         AND position('Инструмент ASA Lab · Робототехника' in v.instructions)>0
         AND position(('[Робот ASA Lab · '||s.id::text||']') in body)>0
         AND s.review_artifact#>>'{provenance,publicationId}'=s.project_id::text
         AND s.review_artifact#>>'{provenance,revisionNumber}'=s.revision::text
       FOR KEY SHARE OF s;
    END IF;
    IF snapshot IS NULL THEN
      RAISE EXCEPTION 'robotics_snapshot_invalid' USING ERRCODE='P7R01';
    END IF;
  END IF;
  -- The essay command holds the same attempt lock as attachment creation.
  -- Release unused private snapshots only when the submission commits.
  DELETE FROM public.learning_robotics_revisions r
    WHERE r.tenant_id=NEW.tenant_id AND r.attempt_id=NEW.attempt_id AND r.snapshot_id IS DISTINCT FROM snapshot;
  DELETE FROM public.learning_robotics_snapshots s
    WHERE s.tenant_id=NEW.tenant_id AND s.attempt_id=NEW.attempt_id AND s.id IS DISTINCT FROM snapshot;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_verify_robotics_submission() FROM PUBLIC,asalab_app;
CREATE TRIGGER learning_verify_robotics_submission BEFORE INSERT ON public.learning_submissions
FOR EACH ROW WHEN (NEW.payload_manifest->>'kind'='essay')
EXECUTE FUNCTION public.learning_verify_robotics_submission();

CREATE FUNCTION public.learning_robotics_pending(p_actor uuid,p_run uuid,p_attempt uuid)
RETURNS TABLE(snapshot_id uuid,title varchar,revision integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE scope jsonb;
BEGIN
  scope:=public.learning_essay_access(p_actor,p_run);
  IF (scope->>'writable')::boolean IS NOT TRUE THEN RETURN; END IF;
  RETURN QUERY
    SELECT s.id,s.title,s.revision FROM public.learning_robotics_snapshots s
      JOIN public.learning_attempts a ON a.id=p_attempt AND a.tenant_id=s.tenant_id
     WHERE s.id IN (SELECT public.learning_robotics_snapshot_ids(p_attempt))
       AND a.tenant_id=(scope->>'tenantId')::uuid
       AND a.activity_participation_id=(scope->>'participationId')::uuid
       AND a.learner_identity_id=(scope->>'learnerId')::uuid AND a.state='in_progress'
       AND a.invalidated_at IS NULL
     ORDER BY s.created_at DESC,s.id;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_robotics_pending(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_robotics_pending(uuid,uuid,uuid) TO asalab_app;
