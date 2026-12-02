-- Retain past class membership without copying the learner or their work.
CREATE TABLE public.classroom_seat_departures (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id uuid NOT NULL,
    seat_id uuid NOT NULL REFERENCES public.classroom_student_seats(id),
    classroom_id uuid NOT NULL,
    destination_classroom_id uuid NOT NULL,
    display_label varchar(120) NOT NULL,
    departed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (tenant_id, classroom_id) REFERENCES public.classrooms(tenant_id, id),
    FOREIGN KEY (tenant_id, destination_classroom_id) REFERENCES public.classrooms(tenant_id, id),
    CHECK (classroom_id <> destination_classroom_id)
);
CREATE INDEX classroom_seat_departures_history_idx
    ON public.classroom_seat_departures(seat_id, classroom_id, departed_at);
REVOKE ALL ON public.classroom_seat_departures FROM PUBLIC, asalab_app;
ALTER TABLE public.classroom_seat_departures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classroom_seat_departures FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.classroom_record_seat_departure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF OLD.tenant_id <> NEW.tenant_id THEN
        RAISE EXCEPTION 'cross-tenant seat transfer is unavailable';
    END IF;
    INSERT INTO public.classroom_seat_departures (tenant_id, seat_id, classroom_id, destination_classroom_id, display_label)
    VALUES (OLD.tenant_id, OLD.id, OLD.classroom_id, NEW.classroom_id, OLD.display_label);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.classroom_record_seat_departure() FROM PUBLIC, asalab_app;
CREATE TRIGGER classroom_record_seat_departure AFTER UPDATE OF classroom_id ON public.classroom_student_seats
FOR EACH ROW WHEN (OLD.classroom_id IS DISTINCT FROM NEW.classroom_id)
EXECUTE FUNCTION public.classroom_record_seat_departure();

-- Review receipts return before these write boundaries. New grading must
-- serialize with removal of the exact classroom seat behind the attempt.
CREATE OR REPLACE FUNCTION public.learning_reject_removed_seat_assessment()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_attempt_id uuid;
    v_participation_id uuid;
    v_classroom_id uuid;
    v_seat_status varchar;
BEGIN
    IF TG_RELID = 'public.learning_evaluations'::regclass THEN
        v_attempt_id := NEW.attempt_id;
    ELSE
        v_attempt_id := NEW.teacher_selected_attempt_id;
        v_participation_id := NEW.id;
        SELECT run.classroom_id INTO v_classroom_id
          FROM public.activity_runs run
         WHERE run.id = NEW.activity_run_id AND run.tenant_id = NEW.tenant_id;
    END IF;

    SELECT CASE WHEN seat.classroom_id <> attempt.classroom_id OR EXISTS (
          SELECT 1 FROM public.classroom_seat_departures departure
           WHERE departure.seat_id = seat.id AND departure.classroom_id = attempt.classroom_id
             AND attempt.started_at <= departure.departed_at
        ) THEN 'removed' ELSE seat.status END INTO v_seat_status
      FROM public.learning_attempts attempt
      JOIN public.classroom_student_seats seat
        ON seat.id = attempt.seat_id AND seat.tenant_id = attempt.tenant_id
     WHERE attempt.id = v_attempt_id AND attempt.tenant_id = NEW.tenant_id
       AND (v_participation_id IS NULL OR (
           attempt.activity_participation_id = v_participation_id
           AND attempt.classroom_id = v_classroom_id
       ))
     FOR SHARE OF seat;
    IF v_seat_status = 'removed' THEN
        RAISE EXCEPTION USING ERRCODE = 'P5L03', MESSAGE = 'classroom seat removed';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_reject_removed_seat_assessment() FROM PUBLIC, asalab_app;
