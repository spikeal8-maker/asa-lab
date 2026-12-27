-- An educator may belong to a handful of classrooms among thousands. Membership
-- is necessary (classroom_journal_teacher, 0201) but never sufficient. Keep
-- classroom_games_teacher (0222) as the final check for every candidate.
CREATE OR REPLACE FUNCTION games.access(p_player uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_rules jsonb:='[]'; v_affiliations jsonb:='[]'; v_bindings jsonb:='[]'; v_marks jsonb:='[]'; v_revision bigint; v_seat record; v_policy record; v_override text; v_score numeric; v_offline boolean; v_allowed boolean:=true; v_found boolean:=false;
BEGIN
 p_player:=games.canonical(p_player);
 IF p_player IS NULL THEN RETURN jsonb_build_object('allowed',false,'reason','access_unavailable'); END IF;
 IF EXISTS(SELECT 1 FROM games.player_sources src JOIN public.accounts a ON a.id=src.source_id AND a.status='active' WHERE src.source_kind='account' AND src.player_id IN(SELECT games.lineage(p_player))) THEN v_found:=true; END IF;
 -- Shared locks serialize teacher policy changes with admitted network operations.
 PERFORM 1 FROM public.classrooms c WHERE c.id IN(SELECT s.classroom_id FROM public.classroom_student_seats s WHERE s.id IN(SELECT games.pupil_seats(p_player))) ORDER BY c.id FOR SHARE;
 FOR v_seat IN SELECT s.*,c.school_id FROM public.classroom_student_seats s JOIN public.classrooms c ON c.id=s.classroom_id WHERE s.id IN(SELECT games.pupil_seats(p_player)) ORDER BY s.id LOOP
 v_found:=true;
 SELECT COALESCE(p.mode,'allow') mode,p.threshold,COALESCE(p.state,'active') state,COALESCE(n.enabled,false) enabled,COALESCE(n.scope,'classroom') scope,COALESCE(n.version,0) network_version INTO v_policy
 FROM public.classrooms c LEFT JOIN public.classroom_games_policies p ON p.classroom_id=c.id LEFT JOIN games.classroom_network_policies n ON n.classroom_id=c.id WHERE c.id=v_seat.classroom_id;
 SELECT COALESCE((SELECT override FROM public.classroom_games_seat_overrides WHERE seat_id=v_seat.id),'inherit') INTO v_override;
 v_offline:=v_policy.state='active' AND (v_override='allow' OR (v_override='inherit' AND v_policy.mode='allow'));
 IF v_policy.state='active' AND v_override='inherit' AND v_policy.mode='rating_threshold' THEN
 SELECT (metric.item->>'score')::numeric INTO v_score FROM public.classroom_participant_metrics(v_seat.classroom_id) metric WHERE metric.item->>'seatId'=v_seat.id::text;
 v_offline:=v_score IS NOT NULL AND v_score>=v_policy.threshold;
 END IF;
 v_allowed:=v_allowed AND v_seat.status='active' AND COALESCE(v_offline,false) AND v_policy.enabled
 AND EXISTS(SELECT 1 FROM public.learner_identity_links sl JOIN public.learner_identities learner ON learner.id=sl.learner_identity_id AND learner.state='active' AND learner.tenant_id=v_seat.tenant_id AND learner.school_id=v_seat.school_id WHERE sl.seat_id=v_seat.id AND sl.link_kind='student_seat' AND sl.status='active' AND sl.disabled_at IS NULL AND sl.tenant_id=v_seat.tenant_id AND sl.school_id=v_seat.school_id);
 v_rules:=v_rules||jsonb_build_array(jsonb_build_object('seatId',v_seat.id,'classroomId',v_seat.classroom_id,'schoolId',v_seat.school_id,'scope',v_policy.scope));
 v_affiliations:=v_affiliations||jsonb_build_array(jsonb_build_object('tenantId',v_seat.tenant_id,'classroomId',v_seat.classroom_id,'schoolId',v_seat.school_id));
 v_bindings:=v_bindings||jsonb_build_array(v_seat.id);
 SELECT COALESCE(max(e.id),0) INTO v_revision FROM public.audit_events e WHERE
 (e.entity_id=v_seat.classroom_id AND (e.action IN('classroom.games.class','classroom.games.revoke') OR (e.action='classroom.games.seat' AND e.payload_json->>'seatId'=v_seat.id::text) OR (e.action='classroom.status_changed' AND e.payload_json->>'status'<>'active')))
 OR (e.entity_id=v_seat.id AND (e.action='classroom.student_seat_removed' OR (e.action='classroom.student_seat_updated' AND e.payload_json->>'status'<>'active')));
 v_marks:=v_marks||jsonb_build_array(jsonb_build_object('seatId',v_seat.id,'networkVersion',v_policy.network_version,'accessRevision',v_revision));
 END LOOP;
 -- Educators can play within their verified classes as well as platform-wide.
 -- Materialize only eligible pairs before invoking the full access predicate.
 FOR v_seat IN
   WITH candidates AS MATERIALIZED (
     SELECT DISTINCT actor.id AS principal_id,c.id AS classroom_id,c.school_id,c.tenant_id
     FROM games.player_sources src
     JOIN public.principals actor ON actor.account_id=src.source_id AND actor.kind='account'
     JOIN public.classroom_memberships m ON m.account_id=actor.account_id AND m.member_role IN ('owner','co_teacher')
     JOIN public.classrooms c ON c.id=m.classroom_id AND c.tenant_id=m.tenant_id AND c.status='active'
     WHERE src.source_kind='account' AND src.player_id IN(SELECT games.lineage(p_player))
   )
   SELECT DISTINCT candidate.classroom_id,candidate.school_id,candidate.tenant_id
   FROM candidates candidate
   WHERE public.classroom_games_teacher(candidate.principal_id,candidate.tenant_id,candidate.classroom_id)
 LOOP
 v_affiliations:=v_affiliations||jsonb_build_array(jsonb_build_object('tenantId',v_seat.tenant_id,'classroomId',v_seat.classroom_id,'schoolId',v_seat.school_id));
 END LOOP;
 IF p_player=games.canonical(NULLIF(current_setting('app.game_player_id',true),'')::uuid) AND current_setting('app.games_source_kind',true)='student_seat' AND NOT(v_bindings ? current_setting('app.games_source_id',true)) THEN v_allowed:=false; END IF;
 RETURN jsonb_build_object('allowed',v_found AND v_allowed,'reason',CASE WHEN NOT v_found THEN 'access_unavailable' WHEN NOT v_allowed THEN 'teacher_restricted' ELSE 'allowed' END,'rules',v_rules,'affiliations',v_affiliations,'bindings',v_bindings,'marks',v_marks);
END $$;
