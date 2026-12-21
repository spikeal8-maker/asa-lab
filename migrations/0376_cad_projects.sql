-- Personal ASA-CAD pilot. No existing project, draft, version, snapshot,
-- ownership or RLS policy is rewritten. three-d keeps its original provider.
ALTER TABLE public.projects
    DROP CONSTRAINT projects_module_key_check,
    ADD CONSTRAINT projects_module_key_check
    CHECK (module_key IN ('electronics', 'chess', 'three-d', 'checkers', 'blocks', 'robotics')
           OR (module_key = 'cad' AND project_scope = 'personal'));

-- The default registry has the pilot disabled. An installation may opt into
-- personal creation without opting into coursework, submissions or publishing.
INSERT INTO public.module_learning_capabilities
    (module_key, creatable, assignable, editable_evidence, submit_project_version, preview)
VALUES ('cad', false, false, false, false, 'none');
