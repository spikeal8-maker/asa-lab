-- Only the link to a verified, immutable CAD checkpoint lives here.
-- Creating this table does not convert a single project.
CREATE TABLE public.cad_legacy_copies (
    tenant_id uuid NOT NULL,
    owner_principal_id uuid NOT NULL REFERENCES public.principals(id),
    source_project_id uuid PRIMARY KEY,
    source_revision integer NOT NULL CHECK (source_revision > 0),
    source_digest bytea NOT NULL CHECK (octet_length(source_digest) = 32),
    cad_project_id uuid NOT NULL UNIQUE CHECK (cad_project_id <> source_project_id),
    cad_version_id uuid NOT NULL,
    verified_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    FOREIGN KEY (tenant_id,source_project_id) REFERENCES public.projects(tenant_id,id),
    FOREIGN KEY (tenant_id,cad_project_id,cad_version_id)
        REFERENCES public.project_versions(tenant_id,project_id,id)
);
CREATE INDEX cad_legacy_copies_owner ON public.cad_legacy_copies(tenant_id,owner_principal_id);
ALTER TABLE public.cad_legacy_copies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cad_legacy_copies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.cad_legacy_copies FROM PUBLIC,asalab_app;
GRANT SELECT ON public.cad_legacy_copies TO asalab_app;
CREATE POLICY cad_legacy_copies_read ON public.cad_legacy_copies FOR SELECT TO asalab_app
    USING (tenant_id::text = current_setting('app.tenant_id',true)
       AND owner_principal_id::text = current_setting('app.cad_legacy_owner',true));

-- One predicate for both the owner's link and the paginated project list.
-- Run every underlying query with the caller's grants and tenant policies.
CREATE VIEW public.cad_active_legacy_copies WITH (security_invoker = true) AS
    SELECT link.tenant_id,link.owner_principal_id,link.source_project_id,link.cad_project_id,
           link.source_revision,sd.revision AS current_revision
      FROM public.cad_legacy_copies link
      JOIN public.projects src ON src.id=link.source_project_id AND src.tenant_id=link.tenant_id
      JOIN public.projects cad ON cad.id=link.cad_project_id AND cad.tenant_id=link.tenant_id
      JOIN public.project_drafts sd ON sd.project_id=src.id AND sd.tenant_id=link.tenant_id
      JOIN public.project_drafts cd ON cd.project_id=cad.id AND cd.tenant_id=link.tenant_id
      JOIN public.project_versions v ON v.id=link.cad_version_id AND v.project_id=cad.id
       AND v.tenant_id=link.tenant_id
     WHERE src.owner_principal_id=link.owner_principal_id AND cad.owner_principal_id=link.owner_principal_id
       AND src.status='active' AND cad.status='active'
       AND src.project_scope='personal' AND cad.project_scope='personal'
       AND src.module_key='three-d' AND cad.module_key='cad'
       AND (sd.revision>link.source_revision OR (sd.revision=link.source_revision
            AND sha256(convert_to(sd.document_json::text,'UTF8'))=link.source_digest))
       AND cd.document_json->>'documentId'=v.document_json->>'documentId'
       AND (cd.revision>1 OR cd.document_json=v.document_json);
REVOKE ALL ON public.cad_active_legacy_copies FROM PUBLIC;
GRANT SELECT ON public.cad_active_legacy_copies TO asalab_app;

-- A cross-module copy must not claim native authorship. As in 0323/0338,
-- require an actual INSERT in this transaction and consume only its witness.
-- The ordinary duplicate writer itself intentionally requires equal modules.
CREATE FUNCTION public.record_cad_legacy_copy(
    p_actor uuid, p_source uuid, p_revision integer, p_cad uuid
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE evidence record;
BEGIN
    SELECT src.tenant_id, sd.document_json, version.id AS version_id,
           COALESCE(origin.writer_lineage_coverage, 'unknown') AS coverage
      INTO evidence
      FROM public.projects src
      JOIN public.principals actor ON actor.id = src.owner_principal_id AND actor.kind = 'account'
      JOIN public.accounts account ON account.id = actor.account_id AND account.status = 'active'
      JOIN public.project_drafts sd ON sd.project_id = src.id AND sd.tenant_id = src.tenant_id
      LEFT JOIN public.project_writer_evidence origin ON origin.project_id = src.id
      JOIN public.projects cad ON cad.id = p_cad AND cad.tenant_id = src.tenant_id
      JOIN public.project_writer_insert_witness witness ON witness.project_id = cad.id
       AND witness.inserting_xid = txid_current()
      JOIN public.project_drafts cd ON cd.project_id = cad.id AND cd.tenant_id = cad.tenant_id
      JOIN public.project_versions version ON version.tenant_id = cad.tenant_id
       AND version.project_id = cad.id AND version.version_no = 1
       AND version.document_json = cd.document_json AND version.created_by_principal_id = p_actor
     WHERE src.id = p_source AND src.module_key = 'three-d' AND cad.module_key = 'cad'
       AND src.tenant_id::text = current_setting('app.tenant_id',true)
       AND p_actor::text = current_setting('app.cad_legacy_owner',true)
       AND src.owner_principal_id = p_actor AND cad.owner_principal_id = p_actor
       AND src.created_by IS NOT DISTINCT FROM cad.created_by
       AND src.status = 'active' AND cad.status = 'active'
       AND src.project_scope = 'personal' AND cad.project_scope = 'personal'
       AND src.classroom_id IS NULL AND cad.classroom_id IS NULL
       AND src.copied_from_project_id IS NULL AND cad.copied_from_project_id IS NULL
       AND src.copied_from_publication_id IS NULL AND cad.copied_from_publication_id IS NULL
       AND origin.writer_operation IS DISTINCT FROM 'classroom_private'
       AND public.learning_original_project_duplicate_allowed(p_actor,src.id)
       AND sd.revision = p_revision AND cd.revision = 1
       AND cd.document_json->>'documentId' = 'doc_' || p_cad::text
       AND cd.document_json @> '{"kind":"part","schemaVersion":4,"units":"mm","metadata":{"cadEditor":"vassalite"}}'
     FOR SHARE OF src,sd;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'CAD copy evidence forbidden' USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.cad_legacy_copies
        (tenant_id, owner_principal_id, source_project_id, source_revision, source_digest,
         cad_project_id, cad_version_id)
    VALUES (evidence.tenant_id, p_actor, p_source, p_revision,
            sha256(convert_to(evidence.document_json::text,'UTF8')), p_cad, evidence.version_id);

    INSERT INTO public.project_writer_evidence(project_id,writer_lineage_coverage,writer_operation)
    VALUES(p_cad,evidence.coverage,'ordinary_duplicate');
    DELETE FROM public.project_writer_insert_witness WHERE project_id = p_cad;
END;
$$;
REVOKE ALL ON FUNCTION public.record_cad_legacy_copy(uuid,uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_cad_legacy_copy(uuid,uuid,integer,uuid) TO asalab_app;
