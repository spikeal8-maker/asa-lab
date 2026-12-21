-- 0378 admits free CAD work in the classroom and catalogue. Keep the existing
-- rating period, weights, edit history, visibility and session checks.
-- A verified conversion counts once, on the source date. Keep both project
-- IDs available to the activity calculation, preview and access checks.
DO $migration$
DECLARE
    target regprocedure;
    original text;
    revised text;
    definition text;
BEGIN
    FOR target, original, revised IN
        VALUES
        ('public.classroom_participant_metrics(uuid)'::regprocedure,
         $old$p.module_key IN('three-d','electronics','blocks')$old$,
         $new$p.module_key IN('three-d','electronics','blocks','cad')$new$),
        ('public.classroom_participant_metrics(uuid)'::regprocedure,
         $old$FROM projects CROSS JOIN period GROUP BY seat_id$old$,
         $new$FROM projects CROSS JOIN period
          WHERE NOT EXISTS (SELECT 1 FROM public.cad_active_legacy_copies link
            WHERE link.cad_project_id=projects.id AND link.source_revision=link.current_revision)
          GROUP BY seat_id$new$),
        ('public.classroom_participant_summary(uuid,uuid[])'::regprocedure,
         $old$JOIN public.projects p ON p.id=ids.id)$old$,
         $new$JOIN public.projects p ON p.id=ids.id
          WHERE NOT EXISTS (SELECT 1 FROM public.cad_active_legacy_copies link
            WHERE link.cad_project_id=p.id AND link.source_revision=link.current_revision))$new$),
        ('public.classroom_observation_summary(uuid,uuid[])'::regprocedure,
         $old$public.classroom_participant_projects(s.id) p)$old$,
         $new$public.classroom_participant_projects(s.id) p
          WHERE NOT EXISTS (SELECT 1 FROM public.cad_active_legacy_copies link
            WHERE link.cad_project_id=p.id AND link.source_revision=link.current_revision))$new$),
        ('public.personal_progress_summary(text,uuid,uuid,text,uuid)'::regprocedure,
         $old$revision.module_key IN('three-d','electronics','blocks','robotics')$old$,
         $new$revision.module_key IN('three-d','electronics','blocks','robotics','cad')$new$)
    LOOP
        definition := pg_get_functiondef(target);
        IF cardinality(string_to_array(definition,original)) <> 2 THEN
            RAISE EXCEPTION 'Unexpected CAD metrics definition in %', target;
        END IF;
        EXECUTE replace(definition,original,revised);
    END LOOP;
END;
$migration$;
