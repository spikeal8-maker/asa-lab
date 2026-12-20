-- A match is evidence for an existing essay attempt, never an automatic mark.
-- Two players may attach the same game. Each colour is bound to one participation.
CREATE INDEX chess_participant_learning_source ON games.chess_participants(source_kind,source_id,match_id);
CREATE INDEX checkers_participant_learning_source ON games.checkers_participants(source_kind,source_id,match_id);

CREATE TABLE public.learning_essay_game_evidence (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  participation_id uuid NOT NULL REFERENCES public.activity_participations(id),
  game_key text NOT NULL CHECK (game_key IN ('chess','checkers')),
  match_id uuid NOT NULL,
  colour text NOT NULL CHECK (colour IN ('white','black')),
  submission_ids uuid[] NOT NULL CHECK (cardinality(submission_ids)>0),
  snapshot jsonb NOT NULL,
  PRIMARY KEY (game_key,match_id,colour)
);
CREATE INDEX learning_essay_game_participation ON public.learning_essay_game_evidence(participation_id);
ALTER TABLE public.learning_essay_game_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_essay_game_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.learning_essay_game_evidence
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
REVOKE ALL ON public.learning_essay_game_evidence FROM PUBLIC,asalab_app;

-- Only the authenticated game source, a finished match and its final server event
-- qualify. The opponent's name, source, avatar and player ID never leave games.
CREATE FUNCTION public.learning_game_candidates_internal(
  p_actor uuid, p_part uuid, p_run uuid, p_answer text, p_match uuid
) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH scope AS (
    SELECT actor.kind::text AS source_kind,
      CASE WHEN actor.kind='student_seat' THEN actor.seat_id ELSE actor.account_id END AS source_id,
      part.assigned_at,
      (SELECT CASE btrim(line,E' \t\r')
         WHEN 'Инструмент ASA Lab · Шахматы' THEN 'chess'
         WHEN 'Инструмент ASA Lab · Шашки' THEN 'checkers' END
       FROM unnest(string_to_array(version.instructions,chr(10))) WITH ORDINALITY AS lines(line,n)
       WHERE btrim(line,E' \t\r') IN ('Инструмент ASA Lab · Шахматы','Инструмент ASA Lab · Шашки')
       ORDER BY n LIMIT 1) AS game
    FROM public.activity_participations part
    JOIN public.activity_runs run ON run.id=part.activity_run_id AND run.tenant_id=part.tenant_id
    JOIN public.learning_activity_versions version ON version.id=run.learning_activity_version_id
      AND version.tenant_id=run.tenant_id AND version.canonical_kind='essay'
    JOIN public.principals actor ON actor.id=p_actor AND actor.kind IN ('student_seat','account')
    WHERE part.id=p_part AND run.id=p_run
  ), matches AS (
    SELECT s.game,m.id,p.color,m.state#>>'{document,result}' AS result,
      m.state#>'{document,moves}' AS moves,e.created_at AS finished
    FROM scope s
    JOIN games.chess_participants p ON p.source_kind=s.source_kind AND p.source_id=s.source_id
    JOIN games.chess_matches m ON m.id=p.match_id
    JOIN games.chess_events e ON e.match_id=m.id AND e.sequence=m.sequence AND e.kind='match_finished'
    WHERE s.game='chess' AND m.created_at>=s.assigned_at AND m.status='finished'
    UNION ALL
    SELECT s.game,m.id,p.color,m.state#>>'{document,result}',
      m.state#>'{document,moveHistory}',e.created_at
    FROM scope s
    JOIN games.checkers_participants p ON p.source_kind=s.source_kind AND p.source_id=s.source_id
    JOIN games.checkers_matches m ON m.id=p.match_id
    JOIN games.checkers_events e ON e.match_id=m.id AND e.sequence=m.sequence AND e.kind='match_finished'
    WHERE s.game='checkers' AND m.created_at>=s.assigned_at AND m.status='finished'
  ), refs AS (
    SELECT m.*,'/api/learning/essay/runs/'||p_run::text||'/games/'||m.id::text AS href
    FROM matches m WHERE (p_match IS NULL OR m.id=p_match)
      AND m.result IN ('1-0','0-1','1/2-1/2') AND jsonb_typeof(m.moves)='array'
      AND NOT EXISTS (SELECT 1 FROM public.learning_essay_game_evidence saved
        WHERE saved.game_key=m.game AND saved.match_id=m.id AND saved.colour=m.color
          AND saved.participation_id<>p_part)
  ), selected AS (
    SELECT * FROM refs WHERE p_answer IS NULL OR href=ANY(string_to_array(replace(p_answer,chr(13),''),chr(10)))
    ORDER BY finished DESC,id LIMIT CASE WHEN p_answer IS NULL THEN 30 ELSE 3 END
  )
  SELECT jsonb_build_object('game',game,'id',id,'color',color,'result',result,'href',href,
    'finishedAt',finished,'moveCount',jsonb_array_length(moves),
    'notation',(SELECT string_agg(CASE WHEN game='chess' THEN step->>'san'
      ELSE array_to_string(ARRAY(SELECT jsonb_array_elements_text(step->'path')),'–') END,' ' ORDER BY n)
      FROM jsonb_array_elements(moves) WITH ORDINALITY AS move(step,n)))
  FROM selected ORDER BY finished DESC,id;
$$;
REVOKE ALL ON FUNCTION public.learning_game_candidates_internal(uuid,uuid,uuid,text,uuid) FROM PUBLIC,asalab_app;

CREATE FUNCTION public.learning_essay_game_options(p_actor uuid,p_run uuid,p_match uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE scope jsonb; items jsonb;
BEGIN
  scope:=public.learning_essay_access(p_actor,p_run);
  IF scope IS NULL THEN RETURN NULL; END IF;
  IF NOT (scope->>'writable')::boolean OR NOT EXISTS (
    SELECT 1 FROM public.learning_attempts attempt WHERE attempt.activity_participation_id=(scope->>'participationId')::uuid
      AND attempt.state='in_progress' AND attempt.tenant_id=(scope->>'tenantId')::uuid
  ) THEN
    -- Once editing is unavailable only the learner's own attached records remain visible.
    IF p_match IS NULL THEN RETURN NULL; END IF;
    SELECT jsonb_agg(snapshot) INTO items FROM public.learning_essay_game_evidence saved
      WHERE saved.tenant_id=(scope->>'tenantId')::uuid
        AND saved.participation_id=(scope->>'participationId')::uuid AND saved.match_id=p_match;
    RETURN jsonb_build_object('items',coalesce(items,'[]'::jsonb));
  END IF;
  SELECT coalesce(jsonb_agg(item),'[]'::jsonb) INTO items
    FROM public.learning_game_candidates_internal(p_actor,(scope->>'participationId')::uuid,p_run,NULL,p_match) item;
  RETURN jsonb_build_object('items',items);
END;
$$;
REVOKE ALL ON FUNCTION public.learning_essay_game_options(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_essay_game_options(uuid,uuid,uuid) TO asalab_app;

-- Receipt and submission are written atomically. A pasted or edited line is
-- rechecked against the real author and run at submit time, never trusted.
CREATE FUNCTION public.learning_capture_essay_games() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE answer record; match jsonb;
BEGIN
  SELECT submission.id,submission.payload_manifest->>'text' AS body,
    attempt.activity_participation_id AS participation_id INTO answer
  FROM public.learning_submissions submission
  JOIN public.learning_attempts attempt ON attempt.id=submission.attempt_id
    AND attempt.tenant_id=submission.tenant_id
  WHERE submission.id=(NEW.response#>>'{attempt,submissionId}')::uuid
    AND submission.tenant_id=NEW.tenant_id AND submission.client_request_id=NEW.request_id
    AND submission.payload_manifest->>'kind'='essay';
  IF answer.id IS NULL THEN RETURN NEW; END IF;
  FOR match IN SELECT item FROM public.learning_game_candidates_internal(
    NEW.actor_principal_id,answer.participation_id,NEW.activity_run_id,answer.body,NULL) item ORDER BY item->>'id'
  LOOP
    INSERT INTO public.learning_essay_game_evidence AS previous
      (tenant_id,participation_id,game_key,match_id,colour,submission_ids,snapshot)
    VALUES(NEW.tenant_id,answer.participation_id,match->>'game',(match->>'id')::uuid,
      match->>'color',ARRAY[answer.id],match)
    ON CONFLICT(game_key,match_id,colour) DO UPDATE
      SET submission_ids=array_append(previous.submission_ids,answer.id)
      WHERE previous.participation_id=answer.participation_id AND NOT (answer.id=ANY(previous.submission_ids));
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_capture_essay_games() FROM PUBLIC,asalab_app;
CREATE TRIGGER learning_capture_essay_games AFTER INSERT ON public.learning_essay_command_receipts
FOR EACH ROW WHEN (NEW.response#>>'{attempt,submissionId}' IS NOT NULL
  AND position('/api/learning/essay/runs/' IN (NEW.response#>>'{attempt,text}'))>0)
EXECUTE FUNCTION public.learning_capture_essay_games();

CREATE FUNCTION public.learning_teacher_essay_games(p_account uuid,p_class uuid,p_attempt uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('items',coalesce((
    SELECT jsonb_agg(saved.snapshot ORDER BY saved.snapshot->>'finishedAt' DESC)
    FROM public.learning_essay_game_evidence saved
    WHERE saved.tenant_id=attempt.tenant_id AND saved.participation_id=attempt.activity_participation_id
      AND exact.submission_id=ANY(saved.submission_ids)
  ),'[]'::jsonb))
  FROM public.learning_teacher_exact_essay_submission(p_account,p_class,p_attempt) exact
  JOIN public.learning_attempts attempt ON attempt.id=p_attempt;
$$;
REVOKE ALL ON FUNCTION public.learning_teacher_essay_games(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_teacher_essay_games(uuid,uuid,uuid) TO asalab_app;
