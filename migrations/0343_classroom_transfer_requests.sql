-- Requests stay private until a teacher of the destination classroom reads them.
CREATE TABLE public.classroom_transfer_requests (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    seat_id uuid NOT NULL REFERENCES public.classroom_student_seats(id),
    source_classroom_id uuid NOT NULL,
    destination_classroom_id uuid NOT NULL,
    requested_by uuid NOT NULL REFERENCES public.accounts(id),
    status varchar NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    decided_by uuid REFERENCES public.accounts(id),
    FOREIGN KEY (tenant_id, source_classroom_id) REFERENCES public.classrooms(tenant_id,id),
    FOREIGN KEY (tenant_id, destination_classroom_id) REFERENCES public.classrooms(tenant_id,id),
    CHECK (source_classroom_id <> destination_classroom_id),
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    CHECK ((status = 'pending') = (decided_by IS NULL))
);
CREATE UNIQUE INDEX classroom_transfer_one_pending ON public.classroom_transfer_requests(seat_id)
    WHERE status = 'pending';
CREATE INDEX classroom_transfer_incoming ON public.classroom_transfer_requests(destination_classroom_id,created_at,id)
    WHERE status = 'pending';
REVOKE ALL ON public.classroom_transfer_requests FROM PUBLIC, asalab_app;
ALTER TABLE public.classroom_transfer_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classroom_transfer_requests FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.classroom_transfer_incoming(p_account uuid,p_classroom uuid)
RETURNS TABLE(id uuid, display_label varchar, source_classroom_title varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT request.id, seat.display_label, source.title
      FROM public.classroom_teacher_access(p_account,p_classroom) access
      JOIN public.classroom_transfer_requests request
        ON request.tenant_id = access.tenant_id AND request.destination_classroom_id = p_classroom
      JOIN public.classrooms source ON source.id = request.source_classroom_id
      JOIN public.classroom_student_seats seat
        ON seat.id = request.seat_id AND seat.tenant_id = request.tenant_id
       AND seat.classroom_id = source.id AND seat.status IN ('issued','active')
     WHERE request.status = 'pending'
     ORDER BY request.created_at, request.id;
$$;
REVOKE ALL ON FUNCTION public.classroom_transfer_incoming(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_transfer_incoming(uuid,uuid) TO asalab_app;

CREATE FUNCTION public.classroom_transfer_request(
    p_account uuid,p_source uuid,p_seat uuid,p_target_hash varchar,p_request uuid
) RETURNS TABLE(request_status varchar, destination_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_tenant uuid;
    v_destination uuid;
    v_existing public.classroom_transfer_requests%ROWTYPE;
BEGIN
    SELECT access.tenant_id INTO v_tenant FROM public.classroom_teacher_access(p_account,p_source) access;
    IF v_tenant IS NULL THEN RETURN; END IF;
    SELECT resolved.classroom_id INTO v_destination FROM public.classroom_public_resolve_join_code(p_target_hash) resolved
      WHERE resolved.tenant_id=v_tenant AND resolved.classroom_id<>p_source;
    IF v_destination IS NULL THEN RETURN; END IF;
    PERFORM 1 FROM public.classroom_student_seats s WHERE s.id=p_seat AND s.tenant_id=v_tenant FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT * INTO v_existing FROM public.classroom_transfer_requests r WHERE r.id=p_request;
    IF FOUND THEN
        IF v_existing.requested_by=p_account AND v_existing.source_classroom_id=p_source
            AND v_existing.seat_id=p_seat AND v_existing.destination_classroom_id=v_destination THEN
            RETURN QUERY SELECT v_existing.status,v_destination;
        END IF;
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.classroom_student_seats s WHERE s.id=p_seat
        AND s.classroom_id=p_source AND s.status IN ('issued','active')) THEN RETURN; END IF;
    -- A destination that was archived cannot decide its outstanding requests.
    UPDATE public.classroom_transfer_requests r
       SET status='rejected', decided_at=now(), decided_by=p_account
      FROM public.classrooms previous
     WHERE r.seat_id=p_seat AND r.source_classroom_id=p_source AND r.tenant_id=v_tenant
       AND r.status='pending' AND previous.tenant_id=r.tenant_id
       AND previous.id=r.destination_classroom_id AND previous.id<>v_destination
       AND previous.archived_at IS NOT NULL;
    INSERT INTO public.classroom_transfer_requests(id,tenant_id,seat_id,source_classroom_id,destination_classroom_id,requested_by)
      VALUES(p_request,v_tenant,p_seat,p_source,v_destination,p_account) ON CONFLICT DO NOTHING;
    IF FOUND THEN RETURN QUERY SELECT 'pending'::varchar,v_destination; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.classroom_transfer_request(uuid,uuid,uuid,varchar,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_transfer_request(uuid,uuid,uuid,varchar,uuid) TO asalab_app;

CREATE FUNCTION public.classroom_transfer_decide(p_account uuid,p_class uuid,p_id uuid,p_decision varchar,
    p_version integer,p_encryption_key varchar,p_nonce bytea,p_cipher bytea,p_tag bytea,
    p_lookup_key varchar,p_digest varchar,p_candidates jsonb)
RETURNS varchar LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    r public.classroom_transfer_requests%ROWTYPE;
    cred public.classroom_student_code_protected%ROWTYPE;
BEGIN
    SELECT request.* INTO r FROM public.classroom_transfer_requests request
      JOIN public.classroom_teacher_access(p_account,p_class) access ON access.tenant_id=request.tenant_id
      WHERE request.destination_classroom_id=p_class AND request.id=p_id FOR UPDATE OF request;
    IF NOT FOUND OR p_decision IS NULL OR p_decision NOT IN ('approved','rejected') THEN RETURN 'unavailable'; END IF;
    IF r.status <> 'pending' THEN RETURN r.status; END IF;
    IF p_decision='approved' THEN
        IF NOT EXISTS (SELECT 1 FROM public.classroom_teacher_access(r.requested_by,r.source_classroom_id))
          THEN RETURN 'unavailable'; END IF;
        PERFORM 1 FROM public.classroom_student_seats s WHERE s.id=r.seat_id AND s.tenant_id=r.tenant_id
          AND s.classroom_id=r.source_classroom_id AND s.status IN ('issued','active') FOR UPDATE;
        IF NOT FOUND THEN RETURN 'unavailable'; END IF;
        SELECT * INTO cred FROM public.classroom_student_code_protected WHERE seat_id=r.seat_id FOR UPDATE;
        IF FOUND THEN
            IF p_version IS DISTINCT FROM cred.credential_version OR p_digest IS NULL OR
               NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) k
                WHERE k->>'keyId'=p_lookup_key AND k->>'digest'=p_digest)
                THEN RETURN 'credential_conflict'; END IF;
            IF EXISTS (SELECT 1 FROM public.classroom_student_code_retired_digests old
                JOIN jsonb_array_elements(p_candidates) k ON old.lookup_key_id=k->>'keyId' AND old.lookup_digest=k->>'digest'
                WHERE old.tenant_id=r.tenant_id AND old.classroom_id=p_class)
              OR EXISTS (SELECT 1 FROM public.classroom_student_code_protected other
                JOIN jsonb_array_elements(p_candidates) k ON other.lookup_key_id=k->>'keyId' AND other.lookup_digest=k->>'digest'
                WHERE other.tenant_id=r.tenant_id AND other.classroom_id=p_class)
              THEN RETURN 'code_in_use'; END IF;
            UPDATE public.classroom_student_code_protected SET classroom_id=p_class,encryption_key_id=p_encryption_key,
              encryption_nonce=p_nonce,encryption_ciphertext=p_cipher,encryption_tag=p_tag,lookup_key_id=p_lookup_key,
              lookup_digest=p_digest,updated_at=now() WHERE seat_id=r.seat_id;
        ELSIF p_version IS NOT NULL THEN RETURN 'credential_conflict';
        END IF;
        UPDATE public.classroom_student_seats SET classroom_id=p_class, updated_at=now() WHERE id=r.seat_id;
        UPDATE public.classroom_student_sessions SET revoked_at=now() WHERE seat_id=r.seat_id AND revoked_at IS NULL;
    END IF;
    UPDATE public.classroom_transfer_requests SET status=p_decision,decided_by=p_account,decided_at=now() WHERE id=r.id;
    RETURN p_decision;
EXCEPTION WHEN unique_violation THEN RETURN 'code_in_use';
END;
$$;
REVOKE ALL ON FUNCTION public.classroom_transfer_decide(uuid,uuid,uuid,varchar,integer,varchar,bytea,bytea,bytea,varchar,varchar,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_transfer_decide(uuid,uuid,uuid,varchar,integer,varchar,bytea,bytea,bytea,varchar,varchar,jsonb) TO asalab_app;

CREATE FUNCTION public.classroom_transfer_context(p_account uuid,p_class uuid,p_id uuid)
RETURNS TABLE(source_id uuid,requested_by uuid,seat_id uuid,status varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT r.source_classroom_id,r.requested_by,r.seat_id,r.status FROM public.classroom_transfer_requests r
      JOIN public.classroom_teacher_access(p_account,p_class) access ON access.tenant_id=r.tenant_id
      WHERE r.destination_classroom_id=p_class AND r.id=p_id;
$$;
REVOKE ALL ON FUNCTION public.classroom_transfer_context(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_transfer_context(uuid,uuid,uuid) TO asalab_app;
