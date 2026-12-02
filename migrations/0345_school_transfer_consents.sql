-- School-to-school consents authorize preparing a single transfer archive.
-- Neither consent alone changes membership or grants access to the other school.
CREATE TABLE public.school_transfer_consents (
    request_id uuid PRIMARY KEY,
    source_tenant_id uuid NOT NULL,
    source_classroom_id uuid NOT NULL,
    source_seat_id uuid NOT NULL REFERENCES public.classroom_student_seats(id),
    destination_tenant_id uuid NOT NULL,
    destination_classroom_id uuid NOT NULL,
    requested_by uuid NOT NULL REFERENCES public.accounts(id),
    status varchar NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
    decided_by uuid REFERENCES public.accounts(id),
    decided_at timestamptz,
    CHECK (source_tenant_id <> destination_tenant_id),
    CHECK ((status = 'pending') = (decided_by IS NULL)),
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    FOREIGN KEY (source_tenant_id, source_classroom_id) REFERENCES public.classrooms(tenant_id,id),
    FOREIGN KEY (destination_tenant_id, destination_classroom_id) REFERENCES public.classrooms(tenant_id,id)
);
CREATE UNIQUE INDEX school_transfer_consents_active ON public.school_transfer_consents(source_seat_id)
 WHERE status IN ('pending','accepted');
REVOKE ALL ON public.school_transfer_consents FROM PUBLIC, asalab_app;
ALTER TABLE public.school_transfer_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_transfer_consents FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.school_transfer_offer(p_actor uuid,p_class uuid,p_seat uuid,p_target_hash varchar,p_request uuid)
RETURNS varchar LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_source uuid; dest record; existing public.school_transfer_consents%ROWTYPE;
BEGIN
    SELECT a.tenant_id INTO v_source FROM public.classroom_teacher_access(p_actor,p_class) a;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    SELECT r.tenant_id,r.classroom_id INTO dest FROM public.classroom_public_resolve_join_code(p_target_hash) r
     WHERE r.tenant_id <> v_source;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    PERFORM 1 FROM public.classroom_student_seats s WHERE s.id=p_seat AND s.tenant_id=v_source
     AND s.classroom_id=p_class AND s.status IN ('issued','active') FOR UPDATE;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    INSERT INTO public.school_transfer_consents(request_id,source_tenant_id,source_classroom_id,source_seat_id,
      destination_tenant_id,destination_classroom_id,requested_by)
    VALUES(p_request,v_source,p_class,p_seat,dest.tenant_id,dest.classroom_id,p_actor) ON CONFLICT DO NOTHING;
    IF FOUND THEN RETURN 'pending'; END IF;
    SELECT * INTO existing FROM public.school_transfer_consents c WHERE c.request_id=p_request
     AND c.requested_by=p_actor AND c.source_seat_id=p_seat AND c.source_classroom_id=p_class
     AND c.destination_tenant_id=dest.tenant_id AND c.destination_classroom_id=dest.classroom_id;
    RETURN COALESCE(existing.status,'unavailable');
END; $$;

CREATE FUNCTION public.school_transfer_consent(p_actor uuid,p_class uuid,p_request uuid,p_accept boolean)
RETURNS varchar LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r public.school_transfer_consents%ROWTYPE;
BEGIN
    SELECT c.* INTO r FROM public.school_transfer_consents c
     JOIN public.classroom_teacher_access(p_actor,p_class) a ON a.tenant_id=c.destination_tenant_id
     WHERE c.destination_classroom_id=p_class AND c.request_id=p_request FOR UPDATE OF c;
    IF NOT FOUND OR p_accept IS NULL THEN RETURN 'unavailable'; END IF;
    IF r.status <> 'pending' THEN RETURN r.status; END IF;
    IF p_accept AND (NOT EXISTS (SELECT 1 FROM public.classroom_teacher_access(r.requested_by,r.source_classroom_id)
      a WHERE a.tenant_id=r.source_tenant_id) OR NOT EXISTS (SELECT 1 FROM public.classroom_student_seats s
      WHERE s.tenant_id=r.source_tenant_id AND s.id=r.source_seat_id AND s.classroom_id=r.source_classroom_id
      AND s.status IN ('issued','active'))) THEN RETURN 'unavailable'; END IF;
    UPDATE public.school_transfer_consents SET status=CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END,
      decided_at=now(), decided_by=p_actor WHERE request_id=p_request RETURNING status INTO r.status;
    RETURN r.status;
END; $$;

REVOKE ALL ON FUNCTION public.school_transfer_offer(uuid,uuid,uuid,varchar,uuid) FROM PUBLIC,asalab_app;
REVOKE ALL ON FUNCTION public.school_transfer_consent(uuid,uuid,uuid,boolean) FROM PUBLIC,asalab_app;
-- These internal operations will be reached by the atomic export/import coordinator.
