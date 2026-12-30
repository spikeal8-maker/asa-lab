-- Server elapsed time is authoritative. A stable offset at the first event
-- lets a learner's clock differ from the server without granting extra time.
ALTER TABLE public.product_module_sessions ADD COLUMN client_started_at timestamptz;

-- Same class rule as the copy transaction, read once per public page.
-- Never accept a seat ID supplied by the browser or expose its score.
CREATE FUNCTION public.classroom_public_copy_allowed(p_hash varchar)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (
   SELECT 1 FROM public.classroom_student_session_context(p_hash) s
   WHERE public.classroom_project_permission(s.classroom_id,s.seat_id,'download')
 );
$$;
REVOKE ALL ON FUNCTION public.classroom_public_copy_allowed(varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classroom_public_copy_allowed(varchar) TO asalab_app;

-- If the duration and stored integer agree to within the truncated fraction,
-- retain the exact interval. Respect shorter explicit caps (including legacy
-- records) and never manufacture time beyond ended_at.
CREATE FUNCTION public.editor_slice_end(p_from timestamptz,p_to timestamptz,p_seconds integer)
RETURNS timestamptz LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $slice$
 SELECT CASE WHEN p_to-p_from < make_interval(secs=>p_seconds+1)
             THEN p_to ELSE p_from+make_interval(secs=>p_seconds) END
$slice$;
REVOKE ALL ON FUNCTION public.editor_slice_end(timestamptz,timestamptz,integer) FROM PUBLIC,asalab_app;

-- Keep the existing identity checks, locks, admission, deduplication and
-- receipts. Preserve the integer rollup, with the minimum 1 for a positive
-- sub-second close. For precise reporting, merge the actual timestamp ranges
-- and round just once. The API still returns completed whole seconds.
-- Coalesce rapid non-final touches, but keep the final partial interval.
DO $precision$
DECLARE
  src text;
  updated text;
BEGIN
  src:=pg_get_functiondef('public.analytics_touch_module_session(uuid,varchar,uuid,uuid,boolean)'::regprocedure);
  updated:=replace(src,
    $old$IF v_seconds BETWEEN 5 AND 90 THEN$old$,
    $new$IF v_session.module_key IN ('cad','three-d','blocks','electronics','robotics') THEN
        IF v_now <= v_session.last_seen_at THEN
            v_now := v_session.last_seen_at;
            v_seconds := 0;
        ELSIF v_now - v_session.last_seen_at > interval '90 seconds' THEN
            v_seconds := 0;
        ELSIF NOT p_closed AND v_seconds < 5 THEN
            RETURN 0;
        ELSE
            INSERT INTO public.product_module_activity_slices
                (session_id,started_at,ended_at,active_seconds)
            VALUES (v_session.id,v_session.last_seen_at,v_now,
                    greatest(1,v_seconds));
        END IF;
    ELSIF v_seconds BETWEEN 5 AND 90 THEN$new$);
  IF src=updated THEN RAISE EXCEPTION 'Unexpected module clock v1'; END IF;
  EXECUTE updated;

  src:=pg_get_functiondef('public.analytics_ingest_v2(uuid,varchar,uuid,uuid,uuid,uuid,uuid,varchar,jsonb,jsonb,timestamptz)'::regprocedure);
  updated:=replace(src,
    'SET started_at=p_received_at,last_seen_at=p_received_at,',
    'SET started_at=p_received_at,last_seen_at=p_received_at,client_started_at=v_client,');
  IF src=updated THEN RAISE EXCEPTION 'Unexpected v2 module start'; END IF;
  src:=updated;
  updated:=replace(src,
    $old$IF v_client BETWEEN p_received_at-interval '90 seconds' AND p_received_at THEN$old$,
    $new$IF s.module_key IN ('cad','three-d','blocks','electronics','robotics') THEN
     -- Reject old replays and sudden forward jumps. Only a consistent
     -- start-to-event offset can qualify a clock outside the normal window.
     IF v_time>s.last_seen_at AND v_time-s.last_seen_at<=interval '90 seconds'
       AND (v_client BETWEEN p_received_at-interval '90 seconds' AND p_received_at
            OR (s.client_started_at IS NOT NULL AND isfinite(s.client_started_at) AND isfinite(v_client)
                AND abs(extract(epoch FROM ((v_client-s.client_started_at)-(p_received_at-s.started_at))))<=2)) THEN
      IF p_operation='close' OR v_time-s.last_seen_at>=interval '5 seconds' THEN
       v_from:=s.last_seen_at; v_to:=v_time;
       v_seconds:=floor(extract(epoch FROM v_to-v_from))::integer;
       INSERT INTO public.product_module_activity_slices(session_id,started_at,ended_at,active_seconds)
        VALUES(v_session,v_from,v_to,greatest(1,v_seconds));
       -- Preserve the receipt contract for a close shorter than one second.
       IF v_seconds=0 THEN v_from:=NULL; v_to:=NULL; END IF;
      ELSE
       v_time:=s.last_seen_at;
      END IF;
     END IF;
    ELSIF v_client BETWEEN p_received_at-interval '90 seconds' AND p_received_at THEN$new$);
  IF src=updated THEN RAISE EXCEPTION 'Unexpected v2 module receipt'; END IF;
  EXECUTE updated;

  src:=pg_get_functiondef('public.classroom_project_usage(uuid,uuid,uuid)'::regprocedure);
  updated:=replace(src,
    'least(slice.ended_at, slice.started_at + make_interval(secs=>slice.active_seconds))',
    'public.editor_slice_end(slice.started_at,slice.ended_at,slice.active_seconds)');
  IF src=updated THEN RAISE EXCEPTION 'Unexpected classroom project clock'; END IF;
  EXECUTE updated;

  src:=pg_get_functiondef('public.classroom_participant_metrics(uuid)'::regprocedure);
  updated:=replace(src,
    'least(slice.ended_at,slice.started_at+make_interval(secs=>slice.active_seconds),now())',
    'least(public.editor_slice_end(slice.started_at,slice.ended_at,slice.active_seconds),now())');
  IF src=updated THEN RAISE EXCEPTION 'Unexpected classroom rating clock'; END IF;
  EXECUTE updated;

  -- The legacy summary used to add integer counters directly.
  src:=pg_get_functiondef('public.admin_get_account_crm_v2(uuid,varchar,uuid,uuid)'::regprocedure);
  updated:=replace(src,
    'COALESCE(sum(slice.active_seconds), 0)::bigint AS active_seconds',
    $new$COALESCE(floor(sum(extract(epoch FROM
                      public.editor_slice_end(slice.started_at,slice.ended_at,slice.active_seconds)-slice.started_at))),0)::bigint AS active_seconds$new$);
  IF src=updated THEN RAISE EXCEPTION 'Unexpected CRM module time'; END IF;
  EXECUTE updated;
END;
$precision$;
