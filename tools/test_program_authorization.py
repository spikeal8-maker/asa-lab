#!/usr/bin/env python3
"""Adversarial tests for bounded owner-authorized program continuation."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import yaml

import program_authorization as auth

REPOSITORY = "spikeal8-maker/asa-lab"
OWNER = "spikeal8-maker"
URL = f"https://github.com/{REPOSITORY}/issues/42#issuecomment-123"
PROGRAM = "PROGRAM-AUTH-TEST"
FIRST = "TASK-TEST-001"
SECOND = "TASK-TEST-002"
INDEPENDENT = "TASK-TEST-003"
DEFERRED = "TASK-TEST-004"


def fixture():
    program = {
        "id": PROGRAM,
        "status": "active",
        "goal": "Complete explicitly approved tasks",
        "allowed_actions": ["implement", "test", "source_integration", "select_task"],
        "excluded_task_ids": [DEFERRED],
        "tasks": {
            FIRST: {"depends_on": [], "allowed_paths": ["src/**", "docs/execution/current.yaml"], "required_checks": ["ASA / required"]},
            SECOND: {"depends_on": [FIRST], "allowed_paths": ["src/**", "docs/execution/current.yaml"], "required_checks": ["ASA / required"]},
            INDEPENDENT: {"depends_on": [], "allowed_paths": ["src/**", "docs/execution/current.yaml"], "required_checks": ["ASA / required"]},
        },
        "owner_evidence": {"url": URL},
    }
    canonical = {
        "program_authorizations": [program],
        "program_progress": {
            PROGRAM: {
                FIRST: {
                    "status": "accepted",
                    "candidate_sha": "a" * 40,
                    "evidence_url": f"https://github.com/{REPOSITORY}/pull/10",
                },
                SECOND: {"status": "pending"},
                INDEPENDENT: {"status": "pending"},
            }
        },
        "blocking": [],
    }
    comment = {
        "id": 123,
        "html_url": URL,
        "user": {"login": OWNER},
        "body": owner_body(program),
    }
    return canonical, comment


def owner_body(program):
    return (
        f"Approved program bounds.\n```json\n{auth.contract_json(program)}\n```\n"
        f"<!-- asa-program-authorization-v1 sha256:{auth.contract_digest(program)} -->"
    )


class ProgramAuthorizationTests(unittest.TestCase):
    def setUp(self):
        self.state, self.comment = fixture()

    def check(self, task=SECOND, action="implement", state=None, comment=None, planned_paths=None):
        return auth.authorize_transition(
            self.state if state is None else state,
            PROGRAM,
            task,
            action,
            repository=REPOSITORY,
            owner=OWNER,
            owner_comment=self.comment if comment is None else comment,
            planned_paths=["src/file.ts"] if planned_paths is None else planned_paths,
        )

    def rejected(self, text, **kwargs):
        with self.assertRaisesRegex(ValueError, text):
            self.check(**kwargs)

    def test_approved_task_with_accepted_dependency(self):
        self.check()

    def test_unknown_task_and_deferred_are_never_authorized(self):
        self.rejected("outside program bounds", task="TASK-TEST-999")
        self.rejected("outside program bounds", task=DEFERRED)
        self.state["program_progress"][PROGRAM][SECOND]["status"] = "deferred"
        self.rejected("blocked, deferred", task=SECOND)

    def test_ready_or_dependency_alone_cannot_authorize(self):
        self.state["program_progress"][PROGRAM][FIRST] = {"status": "pending"}
        self.rejected("dependency .* not accepted")
        self.rejected("no canonical program", state={})

    def test_failed_blocked_task_does_not_block_independent_task(self):
        self.state["program_progress"][PROGRAM][FIRST]["status"] = "blocked"
        self.state["blocking"] = [
            {"kind": "execution_blocker", "task_id": FIRST, "allows": ["implement"]}
        ]
        self.rejected("dependency .* not accepted", task=SECOND)
        self.check(task=INDEPENDENT)

    def test_blocker_on_accepted_dependency_still_blocks_its_descendant(self):
        self.state["blocking"] = [
            {"kind": "execution_blocker", "task_id": FIRST, "allows": ["implement"]}
        ]
        self.rejected("applicable execution blocker", task=SECOND)
        self.check(task=INDEPENDENT)

    def test_legacy_and_unknown_blockers_fail_closed(self):
        self.state["blocking"] = [{"id": "legacy"}]
        self.rejected("unknown blocker kind")
        self.state["blocking"] = [{"kind": "execution_blocker", "allows": ["implement"]}]
        self.rejected("applicable execution blocker")

    def test_acceptance_blocker_blocks_only_its_declared_action(self):
        self.state["blocking"] = [{
            "kind": "acceptance_blocker",
            "task_id": SECOND,
            "blocks": ["integration"],
            "allows": ["source_integration"],
        }]
        self.rejected("applicable acceptance", action="source_integration")
        self.check(action="implement")
        self.check(task=INDEPENDENT, action="source_integration")

    def test_foreign_owner_repository_comment_and_mutation_are_rejected(self):
        comment = deepcopy(self.comment)
        comment["user"]["login"] = "other"
        self.rejected("comment author", comment=comment)
        comment = deepcopy(self.comment)
        comment["id"] = 999
        self.rejected("comment identity", comment=comment)
        comment = deepcopy(self.comment)
        comment["body"] = "approved"
        self.rejected("exact program bounds", comment=comment)
        self.state["program_authorizations"][0]["goal"] = "new unapproved goal"
        self.rejected("exact program bounds")

    def test_exact_sha_and_local_evidence_required_for_accepted_dependency(self):
        accepted = self.state["program_progress"][PROGRAM][FIRST]
        accepted["candidate_sha"] = "bad"
        self.rejected("exact candidate SHA")
        accepted["candidate_sha"] = "a" * 40
        accepted["evidence_url"] = "https://evil.example/anything"
        self.rejected("repository evidence")

    def test_unsafe_actions_are_not_inherited(self):
        for action in ("deployment", "live_database", "destructive_migration", "owner_acceptance"):
            with self.subTest(action=action):
                self.rejected("separate authorization", action=action)
        self.rejected("outside the owner-approved program", action="bounded_repair")

    def test_mutation_rejects_missing_or_unapproved_path(self):
        self.rejected("requires an exact planned path", planned_paths=[])
        self.rejected("outside owner-approved task bounds", planned_paths=["outside/file.ts"])
        self.rejected("invalid program path", planned_paths=["src/../secret"])
        self.rejected("outside owner-approved task bounds", planned_paths=["src-sibling/file.ts"])

    def test_cycles_and_foreign_dependencies_are_rejected(self):
        program = self.state["program_authorizations"][0]
        program["tasks"][FIRST]["depends_on"] = [SECOND]
        self.comment["body"] = owner_body(program)
        self.rejected("cycle")
        program["tasks"][FIRST]["depends_on"] = ["TASK-OTHER-001"]
        self.comment["body"] = owner_body(program)
        self.rejected("dependency is unknown")

    def test_diamond_dependencies_are_not_a_cycle(self):
        program = self.state["program_authorizations"][0]
        task = "TASK-TEST-005"
        program["tasks"][INDEPENDENT]["depends_on"] = [FIRST]
        program["tasks"][task] = {
            "depends_on": [SECOND, INDEPENDENT],
            "allowed_paths": ["src/**"],
            "required_checks": ["ASA / required"],
        }
        accepted = {
            "status": "accepted", "candidate_sha": "a" * 40,
            "evidence_url": f"https://github.com/{REPOSITORY}/pull/10",
        }
        self.state["program_progress"][PROGRAM][SECOND] = deepcopy(accepted)
        self.state["program_progress"][PROGRAM][INDEPENDENT] = deepcopy(accepted)
        self.state["program_progress"][PROGRAM][task] = {"status": "pending"}
        self.comment["body"] = owner_body(program)
        self.check(task=task)

    def test_missing_or_inactive_state_never_falls_back(self):
        self.state["program_authorizations"][0]["status"] = "inactive"
        self.rejected("inactive")
        self.state["program_authorizations"][0]["status"] = "active"
        del self.state["program_progress"][PROGRAM][FIRST]
        self.rejected("exact approved task graph")

    def test_fresh_origin_main_and_github_owner_are_required(self):
        sha = "b" * 40
        def read(_root, args):
            if args == ["git", "remote", "get-url", "origin"]:
                return f"https://github.com/{REPOSITORY}.git"
            if args == ["git", "rev-parse", "refs/remotes/origin/main"]:
                return sha
            if args == ["git", "ls-remote", "--exit-code", "origin", "refs/heads/main"]:
                return f"{sha}\trefs/heads/main"
            if args == ["git", "show", f"{sha}:docs/execution/current.yaml"]:
                return yaml.safe_dump(self.state)
            if args == ["gh", "api", f"repos/{REPOSITORY}"]:
                return json.dumps({"full_name": REPOSITORY, "owner": {"login": OWNER}})
            if args == ["gh", "api", f"repos/{REPOSITORY}/issues/comments/123"]:
                return json.dumps(self.comment)
            if args == ["gh", "api", f"repos/{REPOSITORY}/pulls/10"]:
                return json.dumps({"merged_at": "2026-01-01", "base": {"ref": "main"},
                                   "head": {"sha": "a" * 40}, "merge_commit_sha": "e" * 40,
                                   "user": {"login": OWNER}})
            if args == ["gh", "api", f"repos/{REPOSITORY}/pulls/10/commits?per_page=100"]:
                return json.dumps([{"author": {"login": OWNER}}])
            if args == ["git", "merge-base", "--is-ancestor", "e" * 40, sha]:
                return ""
            if args == ["gh", "api", f"repos/{REPOSITORY}/commits/{'a' * 40}/check-runs?per_page=100"]:
                return json.dumps({"total_count": 1, "check_runs": [{
                    "name": "ASA / required", "status": "completed", "conclusion": "success",
                    "head_sha": "a" * 40, "app": {"id": 15368},
                }]})
            if args == ["gh", "api", f"repos/{REPOSITORY}/pulls/10/reviews?per_page=100"]:
                return json.dumps([{"user": {"login": "reviewer"}, "state": "APPROVED", "commit_id": "a" * 40}])
            if args == ["gh", "api", f"repos/{REPOSITORY}/issues/10/comments?per_page=100"]:
                return "[]"
            raise AssertionError(args)
        with patch.object(auth, "_run", side_effect=read):
            result = auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement", planned_paths=["src/file.ts"])
        self.assertEqual(result["main_sha"], sha)
        with patch.object(auth, "_run", side_effect=read):
            with self.assertRaisesRegex(ValueError, "not been selected"):
                auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement", require_selected=True, planned_paths=["src/file.ts"])
        self.state["schema_version"] = "2.0.0"
        self.state["task"] = {
            "id": SECOND,
            "selection_type": "program_continuation",
            "program_authorization_id": PROGRAM,
            "status": "in_progress",
        }
        with patch.object(auth, "_run", side_effect=read):
            auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement", require_selected=True, planned_paths=["src/file.ts"])
        self.state["task"]["status"] = "blocked"
        with patch.object(auth, "_run", side_effect=read):
            with self.assertRaisesRegex(ValueError, "blocked or not active"):
                auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement", require_selected=True, planned_paths=["src/file.ts"])
        self.state["task"]["status"] = "in_review"
        with patch.object(auth, "_run", side_effect=read):
            with self.assertRaisesRegex(ValueError, "return the task to in_progress"):
                auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement", require_selected=True, planned_paths=["src/file.ts"])

        def stale(root, args):
            if args[:2] == ["git", "ls-remote"]:
                return f'{"c" * 40}\trefs/heads/main'
            return read(root, args)
        with patch.object(auth, "_run", side_effect=stale):
            with self.assertRaisesRegex(ValueError, "stale"):
                auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement")

        def foreign(root, args):
            if args[:3] == ["git", "remote", "get-url"]:
                return "https://github.com/other/repository.git"
            return read(root, args)
        with patch.object(auth, "_run", side_effect=foreign):
            with self.assertRaisesRegex(ValueError, "canonical ASA Lab"):
                auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement")

    def test_canonical_selection_requires_existing_authority_and_exact_source(self):
        sha = "c" * 40
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        base["task"] = {"id": FIRST}
        candidate = deepcopy(base)
        candidate["schema_version"] = "2.0.0"
        candidate["task"] = {
            "id": SECOND,
            "selection_type": "program_continuation",
            "program_authorization_id": PROGRAM,
            "selection_action": "implement",
            "planned_paths": ["src/file.ts"],
        }
        def select(program, task, action, paths):
            auth.authorize_transition(base, program, task, action, repository=REPOSITORY,
                                      owner=OWNER, owner_comment=self.comment, planned_paths=paths)
            return {"main_sha": sha}
        auth.check_candidate_transition(base, candidate, base_sha=sha, verify_owner=lambda _: None,
                                        verify_selection=select)
        with self.assertRaisesRegex(ValueError, "different main SHA"):
            auth.check_candidate_transition(base, candidate, base_sha="d" * 40, verify_owner=lambda _: None,
                                            verify_selection=select)
        candidate["program_progress"][PROGRAM][FIRST]["status"] = "blocked"
        with self.assertRaisesRegex(ValueError, "cannot change"):
            auth.check_candidate_transition(base, candidate, base_sha=sha, verify_owner=lambda _: None,
                                            verify_selection=select)

    def test_new_authority_cannot_select_itself_in_same_transition(self):
        base = {"schema_version": "1.2.0", "task": {"id": FIRST}, "blocking": []}
        candidate = deepcopy(self.state)
        candidate["schema_version"] = "2.0.0"
        candidate["task"] = {
            "id": SECOND,
            "selection_type": "program_continuation",
            "program_authorization_id": PROGRAM,
        }
        with self.assertRaisesRegex(ValueError, "already exist on accepted main"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=lambda _: None, verify_selection=lambda *_: {},
                                            verify_progress=lambda *_: None)

    def test_legacy_cannot_strip_program_and_select_outside_task(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        base["task"] = {"id": FIRST}
        candidate = deepcopy(base)
        candidate["task"]["id"] = "TASK-OTHER-001"
        with self.assertRaisesRegex(ValueError, "cannot bypass"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=lambda _: None, verify_selection=lambda *_: {})
        candidate["program_authorizations"] = []
        with self.assertRaisesRegex(ValueError, "cannot be removed"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=lambda _: None, verify_selection=lambda *_: {})

    def test_program_schema_cannot_be_downgraded(self):
        base = deepcopy(self.state)
        base["schema_version"] = "2.0.0"
        base["task"] = {"id": FIRST}
        candidate = deepcopy(base)
        candidate["schema_version"] = "1.2.0"
        with self.assertRaisesRegex(ValueError, "cannot be downgraded"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=lambda _: None, verify_selection=lambda *_: {})

    def test_registration_requires_verified_owner(self):
        base = {"schema_version": "1.2.0", "task": {"id": FIRST}}
        candidate = deepcopy(base)
        candidate["program_authorizations"] = self.state["program_authorizations"]
        def reject(_):
            raise ValueError("not owner-approved")
        with self.assertRaisesRegex(ValueError, "not owner-approved"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=reject, verify_selection=lambda *_: {})

    def test_orphan_progress_cannot_be_inserted_in_legacy_state(self):
        base = {"schema_version": "1.2.0", "task": {"id": FIRST}}
        candidate = deepcopy(base)
        candidate["program_progress"] = self.state["program_progress"]
        with self.assertRaisesRegex(ValueError, "no corresponding authorization"):
            auth.check_candidate_transition(
                base, candidate, base_sha="c" * 40,
                verify_owner=lambda _: None, verify_selection=lambda *_: {},
            )

    def test_accepted_progress_requires_verified_checks_even_without_new_selection(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        base["task"] = {"id": FIRST}
        base["program_progress"][PROGRAM][SECOND] = {"status": "pending"}
        candidate = deepcopy(base)
        candidate["program_progress"][PROGRAM][SECOND] = {
            "status": "accepted",
            "candidate_sha": "d" * 40,
            "evidence_url": f"https://github.com/{REPOSITORY}/pull/11",
        }
        with self.assertRaisesRegex(ValueError, "verified CI and independent review"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=lambda _: None, verify_selection=lambda *_: {})
        def reject(*_):
            raise ValueError("CI is red")
        with self.assertRaisesRegex(ValueError, "CI is red"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=lambda _: None, verify_selection=lambda *_: {},
                                            verify_progress=reject)

    def test_accepted_progress_is_immutable_even_without_new_selection(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        base["task"] = {"id": FIRST}
        for replacement in ({"status": "pending"}, {"status": "blocked"}, {
            **base["program_progress"][PROGRAM][FIRST], "candidate_sha": "f" * 40
        }):
            with self.subTest(replacement=replacement):
                candidate = deepcopy(base)
                candidate["program_progress"][PROGRAM][FIRST] = replacement
                with self.assertRaisesRegex(ValueError, "accepted program progress cannot change"):
                    auth.check_candidate_transition(
                        base, candidate, base_sha="c" * 40, verify_owner=lambda _: None,
                        verify_selection=lambda *_: {}, verify_progress=lambda *_: None,
                    )
        candidate = deepcopy(base)
        del candidate["program_progress"][PROGRAM][FIRST]
        with self.assertRaisesRegex(ValueError, "exact approved task graph"):
            auth.check_candidate_transition(
                base, candidate, base_sha="c" * 40, verify_owner=lambda _: None,
                verify_selection=lambda *_: {}, verify_progress=lambda *_: None,
            )

    def test_dependency_rejects_failed_ci_and_self_review(self):
        sha = "a" * 40
        evidence = self.state["program_progress"][PROGRAM][FIRST]
        pull = {"merged_at": "2026-01-01", "base": {"ref": "main"}, "head": {"sha": sha},
                "merge_commit_sha": "e" * 40, "user": {"login": OWNER}}
        rows = {"total_count": 1, "check_runs": [{"name": "ASA / required", "status": "completed",
                                                   "conclusion": "failure", "head_sha": sha,
                                                   "app": {"id": 15368}}]}
        reviews = [{"user": {"login": OWNER}, "state": "APPROVED", "commit_id": sha}]
        def read(_root, args):
            if args[0] == "git":
                return ""
            endpoint = args[-1]
            if "/check-runs?" in endpoint:
                return json.dumps(rows)
            if "/commits?" in endpoint:
                return json.dumps([{"author": {"login": OWNER}}])
            if "/reviews?" in endpoint:
                return json.dumps(reviews)
            if "/comments?" in endpoint:
                return "[]"
            return json.dumps(pull)
        with patch.object(auth, "_run", side_effect=read):
            with self.assertRaisesRegex(ValueError, "non-success result"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, ["ASA / required"])
            rows["check_runs"][0]["conclusion"] = "success"
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, ["ASA / required"])
            reviews[0]["user"]["login"] = "independent"
            auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, ["ASA / required"])

    def test_dependency_bot_review_must_be_latest_and_exact_sha(self):
        sha = "a" * 40
        evidence = self.state["program_progress"][PROGRAM][FIRST]
        pull = {"merged_at": "2026-01-01", "base": {"ref": "main"}, "head": {"sha": sha},
                "merge_commit_sha": "e" * 40, "user": {"login": OWNER}}
        review = {"code_review": {"commit_sha": sha, "status": "completed",
                                  "has_unresolved_findings": False, "has_any_findings": False}}
        comments = [{"id": 1, "user": {"login": "chatgpt-codex-connector[bot]"},
                     "body": f"<!-- codex-review-state:v1 {json.dumps(review)} -->"}]
        def read(_root, args):
            if args[0] == "git":
                return ""
            endpoint = args[-1]
            if "/check-runs?" in endpoint:
                return json.dumps({"total_count": 1, "check_runs": [{
                    "name": "ASA / required", "status": "completed", "conclusion": "success",
                    "head_sha": sha, "app": {"id": 15368},
                }]})
            if "/commits?" in endpoint:
                return json.dumps([{"author": {"login": OWNER}}])
            if "/reviews?" in endpoint:
                return "[]"
            if "/comments?" in endpoint:
                return json.dumps(comments)
            return json.dumps(pull)
        with patch.object(auth, "_run", side_effect=read):
            auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, ["ASA / required"])
            failed = deepcopy(review)
            failed["code_review"]["status"] = "failed"
            comments.append({"id": 2, "user": {"login": "chatgpt-codex-connector[bot]"},
                             "body": f"<!-- codex-review-state:v1 {json.dumps(failed)} -->"})
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, ["ASA / required"])


if __name__ == "__main__":
    unittest.main()
