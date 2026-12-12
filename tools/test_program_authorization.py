#!/usr/bin/env python3
"""Adversarial tests for bounded owner-authorized program continuation."""
from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import tempfile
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
            FIRST: {"lane": "electronics", "issue": 10, "depends_on": [], "allowed_paths": ["src/**", "docs/execution/current.yaml"], "required_checks": ["ASA / required"], "resolves_blockers": [], "reopen_requires": [], "reviewer_logins": ["reviewer", "independent"]},
            SECOND: {"lane": "electronics", "issue": 11, "depends_on": [FIRST], "allowed_paths": ["src/**", "docs/execution/current.yaml"], "required_checks": ["ASA / required"], "resolves_blockers": [], "reopen_requires": [], "reviewer_logins": ["reviewer", "independent"]},
            INDEPENDENT: {"lane": "other", "issue": 12, "depends_on": [], "allowed_paths": ["src/**", "docs/execution/current.yaml"], "required_checks": ["ASA / required"], "resolves_blockers": [], "reopen_requires": [], "reviewer_logins": ["reviewer", "independent"]},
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
        "primary_lane": {"id": "electronics"},
        "task": {"id": FIRST, "issue": 1, "status": "in_progress"},
        "parallel_lanes": [{"id": "other", "task": {"id": INDEPENDENT, "issue": 2, "status": "in_progress"}}],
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


def review_body(program, task, sha):
    return f"<!-- asa-program-review:v1 {json.dumps(auth.review_attestation(program, task, sha))} -->"


def trusted_runs(sha, number=10):
    return json.dumps({"total_count": 1, "workflow_runs": [{
        "event": "pull_request_target",
        "path": ".github/workflows/program-authorization.yml",
        "status": "completed",
        "conclusion": "success",
        "pull_requests": [{"number": number, "head": {"sha": sha}}],
    }]})


TRUSTED_WORKFLOW_TEXT = """\
on:
  pull_request_target: {}
jobs:
  trusted-authorization:
    steps:
      - run: python trusted/tools/program_authorization.py --verify-candidate
"""


def init_fixture_repo(repo):
    def git(*args):
        return subprocess.run(
            ["git", *args], cwd=repo, capture_output=True, check=True, text=True
        ).stdout.strip()
    git("init", "-q")
    git("config", "user.email", "fixture@example.test")
    git("config", "user.name", "Fixture")
    (repo / "docs/execution").mkdir(parents=True)
    (repo / "tools").mkdir()
    (repo / ".github/workflows").mkdir(parents=True)
    (repo / "src").mkdir()
    (repo / "docs/execution/current.yaml").write_text(
        "schema_version: 1.2.0\ntask:\n  id: TASK-TEST-001\n", encoding="utf-8"
    )
    (repo / "tools/program_authorization.py").write_text("# trusted\n", encoding="utf-8")
    (repo / ".github/workflows/program-authorization.yml").write_text(
        TRUSTED_WORKFLOW_TEXT, encoding="utf-8"
    )
    (repo / "src/file.ts").write_text("base\n", encoding="utf-8")
    git("add", "-A")
    git("commit", "-q", "-m", "base")
    git("branch", "-M", "main")
    base = git("rev-parse", "HEAD")
    git("update-ref", "refs/remotes/origin/main", base)
    return git, base


class ProgramAuthorizationTests(unittest.TestCase):
    def setUp(self):
        self.state, self.comment = fixture()
        self.other_comments = {}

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
            other_owner_comments=self.other_comments,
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
        self.rejected("applicable execution blocker")
        self.state["blocking"] = [{"kind": "execution_blocker", "allows": ["implement"]}]
        self.rejected("applicable execution blocker")
        self.state["blocking"] = [{"kind": "", "blocks": ["deployment"]}]
        self.rejected("unknown blocker kind")

    def test_execution_blocker_respects_action_without_allows_override(self):
        self.state["blocking"] = [{
            "kind": "execution_blocker", "task_id": SECOND, "blocks": ["deployment"]
        }]
        self.check(task=SECOND, action="implement")
        self.state["blocking"][0]["blocks"] = ["implementation"]
        self.state["blocking"][0]["allows"] = ["implement"]
        self.rejected("applicable execution blocker", task=SECOND, action="implement")
        for action in ("source_integration", "select_task"):
            for general_block in ("mutation", "write"):
                with self.subTest(action=action, general_block=general_block):
                    self.state["blocking"][0]["blocks"] = [general_block]
                    paths = ["docs/execution/current.yaml"] if action == "select_task" else ["src/file.ts"]
                    self.rejected("applicable execution blocker", task=SECOND, action=action, planned_paths=paths)
        self.state["blocking"][0]["blocks"] = ["unknown-restriction"]
        self.rejected("unknown action scope", task=SECOND, action="implement")

    def test_unknown_or_contradictory_blocker_scope_is_not_ignored(self):
        for scope in ({"task_id": "TASK-UNKNOWN-999"}, {"program_id": "PROGRAM-AUTH-UNKNOWN"},
                      {"lane": "unknown-lane"}, {"task_id": FIRST, "lane": "other"}):
            with self.subTest(scope=scope):
                self.state["blocking"] = [{"kind": "execution_blocker", **scope}]
                self.rejected("scope", task=INDEPENDENT)
        self.state["blocking"] = [{"kind": "execution_blocker", "lane": "electronics"}]
        self.check(task=INDEPENDENT)

    def test_unapproved_task_shaped_metadata_cannot_launder_blocker_scope(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        base["blocking"] = [{"id": "UNKNOWN", "kind": "execution_blocker", "task_id": "TASK-FAKE-999"}]
        with self.assertRaisesRegex(ValueError, "scope is unknown"):
            self.check(task=INDEPENDENT, state=base)
        candidate = deepcopy(base)
        candidate["parallel_lanes"][0]["metadata"] = {
            "task_id": "TASK-FAKE-999", "issue": 999, "status": "pending",
        }
        auth.check_candidate_transition(
            base, candidate, base_sha="c" * 40,
            verify_owner=lambda _: None, verify_selection=lambda *_: {}, verify_progress=lambda *_: None,
        )
        with self.assertRaisesRegex(ValueError, "scope is unknown"):
            self.check(task=INDEPENDENT, state=candidate)

    def test_legacy_registry_addition_requires_verified_owner_program(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        del base["program_authorizations"]
        del base["program_progress"]
        candidate = deepcopy(base)
        candidate["parallel_lanes"][0]["previous_task"] = {
            "id": "TASK-FAKE-999", "issue": 999, "status": "pending",
        }
        with self.assertRaisesRegex(ValueError, "registry additions are outside"):
            auth.check_candidate_transition(
                base, candidate, base_sha="c" * 40,
                verify_owner=lambda _: None, verify_selection=lambda *_: {}, verify_progress=lambda *_: None,
            )

    def test_legacy_blocker_cannot_be_removed_or_weakened_before_program_registration(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        del base["program_authorizations"]
        del base["program_progress"]
        base["blocking"] = [{
            "id": "LEGACY-BLOCKER", "kind": "execution_blocker",
            "task_id": SECOND, "blocks": ["implementation"],
        }]
        kwargs = {"base_sha": "c" * 40, "verify_owner": lambda _: None,
                  "verify_selection": lambda *_: {}, "verify_progress": lambda *_: None}
        removed = deepcopy(base)
        removed["blocking"] = []
        with self.assertRaisesRegex(ValueError, "require matching closure evidence"):
            auth.check_candidate_transition(base, removed, **kwargs)
        weakened = deepcopy(base)
        weakened["blocking"][0]["kind"] = "acceptance_blocker"
        with self.assertRaisesRegex(ValueError, "closed blocker ID cannot remain active"):
            auth.check_candidate_transition(base, weakened, **kwargs)
        added = deepcopy(base)
        added["blocking"].append({"id": "NEW-BLOCKER", "kind": "execution_blocker"})
        auth.check_candidate_transition(base, added, **kwargs)

    def test_pre_authorization_metadata_cannot_poison_later_scope(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        del base["program_authorizations"]
        del base["program_progress"]
        base["blocking"] = [{"id": "UNKNOWN", "kind": "execution_blocker", "task_id": "TASK-FAKE-999"}]
        base["parallel_lanes"][0]["metadata"] = {
            "task_id": "TASK-FAKE-999", "issue": 999, "status": "pending",
        }
        candidate = deepcopy(base)
        candidate["program_authorizations"] = deepcopy(self.state["program_authorizations"])
        candidate["program_progress"] = deepcopy(self.state["program_progress"])
        auth.check_candidate_transition(
            base, candidate, base_sha="c" * 40,
            verify_owner=lambda _: None, verify_selection=lambda *_: {}, verify_progress=lambda *_: None,
        )
        with self.assertRaisesRegex(ValueError, "scope is unknown"):
            self.check(task=INDEPENDENT, state=candidate)

    def test_program_task_cannot_change_its_canonical_lane(self):
        program = self.state["program_authorizations"][0]
        program["tasks"][FIRST]["lane"] = "other"
        self.state["program_progress"][PROGRAM][FIRST] = {"status": "pending"}
        self.state["blocking"] = [{"kind": "execution_blocker", "lane": "electronics"}]
        self.comment["body"] = owner_body(program)
        self.rejected("program task lane conflicts", task=FIRST)

    def test_duplicate_canonical_lane_mapping_fails_closed(self):
        self.state["parallel_lanes"][0]["task"] = {"id": FIRST, "issue": 1, "status": "in_progress"}
        self.rejected("program task lane conflicts", task=SECOND)

    def test_conflicting_program_lane_mappings_fail_closed(self):
        task = "TASK-TEST-005"
        program = self.state["program_authorizations"][0]
        program["tasks"][task] = {
            "lane": "electronics", "issue": 15, "depends_on": [], "allowed_paths": ["src/**"],
            "required_checks": ["ASA / required"], "resolves_blockers": [], "reopen_requires": [], "reviewer_logins": ["reviewer"],
        }
        self.state["program_progress"][PROGRAM][task] = {"status": "pending"}
        other = deepcopy(program)
        other["id"] = "PROGRAM-AUTH-OTHER"
        other["tasks"] = {task: {**program["tasks"][task], "lane": "other"}}
        other["owner_evidence"]["url"] = URL.replace("123", "124")
        self.state["program_authorizations"].append(other)
        self.other_comments[other["id"]] = {
            "id": 124, "html_url": other["owner_evidence"]["url"], "user": {"login": OWNER},
            "body": owner_body(other),
        }
        self.comment["body"] = owner_body(program)
        self.rejected("program task lane conflicts", task=task)

    def test_revoked_or_unsigned_program_cannot_launder_unknown_blocker_scope(self):
        fake = {
            "id": "PROGRAM-AUTH-FAKE", "status": "revoked",
            "tasks": {"TASK-FAKE-001": {"lane": "electronics"}},
        }
        self.state["program_authorizations"].append(fake)
        self.state["blocking"] = [{"kind": "execution_blocker", "program_id": fake["id"]}]
        self.rejected("program scope is unknown", task=INDEPENDENT)
        fake["status"] = "active"
        self.rejected("owner evidence URL is required", task=INDEPENDENT)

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
        self.rejected("task selection must change only", action="select_task", planned_paths=["src/file.ts"])
        self.check(action="select_task", planned_paths=["docs/execution/current.yaml"])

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
            "lane": "electronics",
            "issue": 15,
            "depends_on": [SECOND, INDEPENDENT],
            "allowed_paths": ["src/**"],
            "required_checks": ["ASA / required"],
            "resolves_blockers": [],
            "reopen_requires": [],
            "reviewer_logins": ["reviewer"],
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
        self.enterContext(patch.object(auth, "_git_paths", return_value={"src/file.ts"}))
        def read(_root, args):
            if args[:3] == ["gh", "api", "graphql"]:
                return json.dumps({"data": {"repository": {"pullRequest": {"reviewThreads": {"totalCount": 0, "nodes": []}}}}})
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
                return json.dumps({"merged_at": "2026-01-01", "base": {"ref": "main", "sha": "d" * 40},
                                   "head": {"sha": "a" * 40}, "merge_commit_sha": "e" * 40,
                                   "user": {"login": OWNER}, "changed_files": 1, "body": "Fixes #10"})
            if args == ["gh", "api", f"repos/{REPOSITORY}/issues/10"]:
                return json.dumps({"number": 10})
            if args == ["gh", "api", f"repos/{REPOSITORY}/pulls/10/commits?per_page=100"]:
                return json.dumps([{"author": {"login": OWNER}, "committer": {"login": OWNER}}])
            if args == ["gh", "api", f"repos/{REPOSITORY}/pulls/10/files?per_page=100"]:
                return json.dumps([{"filename": "src/file.ts", "status": "modified"}])
            if args == ["git", "merge-base", "--is-ancestor", "e" * 40, sha]:
                return ""
            if args[:2] == ["git", "rev-list"]:
                return f'{"e" * 40} {"d" * 40} {"a" * 40}'
            if args[:3] == ["git", "merge-base", "--is-ancestor"]:
                return ""
            if args[:3] == ["git", "diff", "--quiet"]:
                return ""
            if args == ["gh", "api", f"repos/{REPOSITORY}/commits/{'a' * 40}/check-runs?per_page=100"]:
                return json.dumps({"total_count": 1, "check_runs": [{
                    "name": "ASA / required", "status": "completed", "conclusion": "success",
                    "head_sha": "a" * 40, "app": {"id": 15368},
                }]})
            if args == ["gh", "api", f"repos/{REPOSITORY}/commits/{'e' * 40}/check-runs?per_page=100"]:
                return json.dumps({"total_count": 1, "check_runs": [{
                    "name": "ASA / required", "status": "completed", "conclusion": "success",
                    "head_sha": "e" * 40, "app": {"id": 15368},
                }]})
            if args == ["gh", "api", f"repos/{REPOSITORY}/pulls/10/reviews?per_page=100"]:
                return json.dumps([{"user": {"login": "reviewer"}, "state": "APPROVED", "commit_id": "a" * 40,
                                    "body": review_body(self.state["program_authorizations"][0], FIRST, "a" * 40)}])
            if args == ["gh", "api", f"repos/{REPOSITORY}/issues/10/comments?per_page=100"]:
                return "[]"
            if "actions/workflows/program-authorization.yml/runs" in args[-1]:
                return trusted_runs("a" * 40)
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
            "selection_action": "implement",
            "planned_paths": ["src/file.ts"],
        }
        self.state["program_progress"][PROGRAM][SECOND]["status"] = "in_progress"
        with patch.object(auth, "_run", side_effect=read):
            auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement", require_selected=True, planned_paths=["src/file.ts"])
        with patch.object(auth, "_run", side_effect=read):
            with self.assertRaisesRegex(ValueError, "action differs"):
                auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "test", require_selected=True, planned_paths=["src/file.ts"])
        with patch.object(auth, "_run", side_effect=read):
            with self.assertRaisesRegex(ValueError, "paths differ"):
                auth.authorize_from_origin_main(Path("."), PROGRAM, SECOND, "implement", require_selected=True, planned_paths=["src/other.ts"])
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

    def test_actual_selection_diff_rejects_extra_and_renamed_paths(self):
        state = {"docs/execution/current.yaml"}
        with patch.object(auth, "_git_paths", side_effect=[state, state, set(), set()]):
            auth.verify_selection_diff(Path("."), "c" * 40)
        for extra in ("src/other.ts", "docs/renamed-from.md"):
            with self.subTest(extra=extra), \
                    patch.object(auth, "_git_paths", side_effect=[state | {extra}, state, set(), set()]):
                with self.assertRaisesRegex(ValueError, "actual selection diff"):
                    auth.verify_selection_diff(Path("."), "c" * 40)
        with patch.object(auth, "_git_paths", side_effect=[state, state | {"staged-only.txt"}, set(), set()]):
            with self.assertRaisesRegex(ValueError, "actual selection diff"):
                auth.verify_selection_diff(Path("."), "c" * 40)
        with patch.object(auth, "_git_paths", side_effect=[state, state, set(), {"untracked.txt"}]):
            with self.assertRaisesRegex(ValueError, "actual selection diff"):
                auth.verify_selection_diff(Path("."), "c" * 40)
        with patch.dict(os.environ, {"GIT_INDEX_FILE": "fake-index"}):
            with self.assertRaisesRegex(ValueError, "custom Git index"):
                auth._git_paths(Path("."), ["status", "--porcelain"])

    def test_actual_selection_diff_detects_real_git_rename(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            def git(*args):
                return subprocess.run(["git", *args], cwd=root, capture_output=True, check=True).stdout.decode().strip()
            git("init", "-q")
            git("config", "user.email", "fixture@example.test")
            git("config", "user.name", "Fixture")
            (root / "docs/execution").mkdir(parents=True)
            (root / "src").mkdir()
            (root / "docs/execution/current.yaml").write_text("old\n", encoding="utf-8")
            (root / "src/old.ts").write_text("old\n", encoding="utf-8")
            git("add", "docs/execution/current.yaml", "src/old.ts")
            git("commit", "-q", "-m", "fixture")
            sha = git("rev-parse", "HEAD")
            (root / "docs/execution/current.yaml").write_text("new\n", encoding="utf-8")
            auth.verify_selection_diff(root, sha)
            git("mv", "src/old.ts", "src/new.ts")
            with self.assertRaisesRegex(ValueError, "actual selection diff"):
                auth.verify_selection_diff(root, sha)

    def test_mechanism_cannot_change_with_state(self):
        base = {
            "schema_version": "2.0.0",
            "task": {"selection_action": "implement", "planned_paths": ["src/file.ts"]},
        }
        paths = {auth.STATE_PATH, "tools/program_authorization.py"}
        with self.assertRaisesRegex(ValueError, "authorization mechanism cannot change"):
            auth.verify_program_candidate_diff(
                Path("."), "c" * 40, base, deepcopy(base), paths=paths
            )

    def test_exact_checks_classifies_by_trusted_contract(self):
        sha = "a" * 40
        def run(name, conclusion, *, status="completed", app=15368):
            return {
                "name": name, "head_sha": sha, "status": status,
                "conclusion": conclusion, "app": {"id": app},
            }
        checks = {
            "total_count": 3,
            "check_runs": [
                run(auth.REPOSITORY_REQUIRED_CHECK, "success"),
                run("Electronics focused", "failure"),
                run("Another diagnostic", None, status="in_progress"),
            ],
        }
        diagnostics = auth.verify_exact_checks("TASK-TEST-001", sha, checks, [auth.REPOSITORY_REQUIRED_CHECK])
        self.assertEqual(len(diagnostics), 2)
        self.assertTrue(any("Electronics focused" in item for item in diagnostics))
        with self.assertRaisesRegex(ValueError, "required exact-SHA check"):
            auth.verify_exact_checks(
                "TASK-TEST-001", sha,
                {"total_count": 1, "check_runs": [run(auth.REPOSITORY_REQUIRED_CHECK, "failure")]},
                [auth.REPOSITORY_REQUIRED_CHECK],
            )
        with self.assertRaisesRegex(ValueError, "required exact-SHA check"):
            auth.verify_exact_checks(
                "TASK-TEST-001", sha,
                {"total_count": 1, "check_runs": [run(auth.REPOSITORY_REQUIRED_CHECK, "success", app=999)]},
                [auth.REPOSITORY_REQUIRED_CHECK],
            )
        with self.assertRaisesRegex(ValueError, "required exact-SHA check"):
            auth.verify_exact_checks(
                "TASK-TEST-001", sha,
                {"total_count": 1, "check_runs": [run(auth.REPOSITORY_REQUIRED_CHECK, None, status="in_progress")]},
                [auth.REPOSITORY_REQUIRED_CHECK],
            )

    def test_unsafe_git_environment_is_rejected(self):
        for name in auth.UNSAFE_GIT_ENVIRONMENT:
            with self.subTest(name=name), patch.dict(os.environ, {name: "redirect"}):
                with self.assertRaisesRegex(ValueError, name):
                    auth.reject_unsafe_git_environment()

    def test_trusted_workflow_must_be_a_base_branch_judge(self):
        good = yaml.safe_dump({
            "on": {"pull_request_target": {}},
            "jobs": {"trusted-authorization": {"steps": [
                {"run": "python trusted/tools/program_authorization.py --verify-candidate"},
            ]}},
        })
        with patch.object(auth, "_run", return_value=good):
            auth.verify_trusted_workflow(Path("."), "a" * 40)
        bad_trigger = yaml.safe_dump({
            "on": {"pull_request": {}},
            "jobs": {"trusted-authorization": {"steps": [
                {"run": "python trusted/tools/program_authorization.py --verify-candidate"},
            ]}},
        })
        with patch.object(auth, "_run", return_value=bad_trigger):
            with self.assertRaisesRegex(ValueError, "pull_request_target"):
                auth.verify_trusted_workflow(Path("."), "a" * 40)
        executes_candidate = yaml.safe_dump({
            "on": {"pull_request_target": {}},
            "jobs": {"trusted-authorization": {"steps": [
                {"run": "python trusted/tools/program_authorization.py --verify-candidate"},
                {"run": "python candidate/tools/program_authorization.py"},
            ]}},
        })
        with patch.object(auth, "_run", return_value=executes_candidate):
            with self.assertRaisesRegex(ValueError, "must not execute candidate code"):
                auth.verify_trusted_workflow(Path("."), "a" * 40)

    def test_trusted_authorization_run_is_bound_to_the_exact_head(self):
        sha = "a" * 40
        good = {
            "total_count": 1,
            "workflow_runs": [{
                "event": "pull_request_target",
                "path": auth.TRUSTED_AUTHORIZATION_WORKFLOW,
                "status": "completed", "conclusion": "success",
                "pull_requests": [{"number": 10, "head": {"sha": sha}}],
            }],
        }
        with patch.object(auth, "_run", return_value=json.dumps(good)):
            auth.verify_trusted_authorization_run(Path("."), "10", sha)
        bad = deepcopy(good)
        bad["workflow_runs"][0]["pull_requests"][0]["head"]["sha"] = "b" * 40
        with patch.object(auth, "_run", return_value=json.dumps(bad)):
            with self.assertRaisesRegex(ValueError, "trusted base-branch authorization"):
                auth.verify_trusted_authorization_run(Path("."), "10", sha)
        bad = deepcopy(good)
        bad["workflow_runs"][0]["event"] = "pull_request"
        with patch.object(auth, "_run", return_value=json.dumps(bad)):
            with self.assertRaisesRegex(ValueError, "trusted base-branch authorization"):
                auth.verify_trusted_authorization_run(Path("."), "10", sha)

    def test_trusted_base_rejects_candidate_that_ships_its_own_verifier(self):
        with tempfile.TemporaryDirectory() as raw:
            repo = Path(raw) / "repo"
            repo.mkdir()
            git, base = init_fixture_repo(repo)
            (repo / "docs/execution/current.yaml").write_text(
                "schema_version: 2.0.0\ntask:\n  id: TASK-TEST-001\n  status: ready\n",
                encoding="utf-8",
            )
            (repo / "tools/program_authorization.py").write_text("# weakened\n", encoding="utf-8")
            git("add", "-A")
            git("commit", "-q", "-m", "candidate")
            head = git("rev-parse", "HEAD")
            trusted = Path(raw) / "trusted"
            candidate = Path(raw) / "candidate"
            git("worktree", "add", "--detach", str(trusted), base)
            git("worktree", "add", "--detach", str(candidate), head)
            with self.assertRaisesRegex(ValueError, "authorization mechanism cannot change"):
                auth.verify_candidate_against_trusted_base(trusted, candidate, base, head, "10")

    def test_trusted_base_accepts_code_only_candidate_when_main_moved(self):
        with tempfile.TemporaryDirectory() as raw:
            repo = Path(raw) / "repo"
            repo.mkdir()
            git, base = init_fixture_repo(repo)
            (repo / "src/file.ts").write_text("candidate\n", encoding="utf-8")
            git("add", "-A")
            git("commit", "-q", "-m", "candidate")
            head = git("rev-parse", "HEAD")
            # Main moves after the candidate forked; the fork point still has the
            # same control state, so this is not a phantom transition.
            (repo / "docs/execution/current.yaml").write_text(
                "schema_version: 2.0.0\ntask:\n  id: TASK-TEST-001\n  status: ready\n",
                encoding="utf-8",
            )
            git("add", "-A")
            git("commit", "-q", "-m", "main moved")
            moved = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", moved)
            trusted = Path(raw) / "trusted"
            candidate = Path(raw) / "candidate"
            git("worktree", "add", "--detach", str(trusted), base)
            git("worktree", "add", "--detach", str(candidate), head)
            result = auth.verify_candidate_against_trusted_base(trusted, candidate, base, head, "10")
            self.assertEqual(result["status"], "NO_STATE_TRANSITION")

    def test_trusted_base_diffs_from_the_fork_point_when_pr_base_is_newer(self):
        with tempfile.TemporaryDirectory() as raw:
            repo = Path(raw) / "repo"
            repo.mkdir()
            git, base = init_fixture_repo(repo)
            git("checkout", "-q", "-b", "candidate")
            (repo / "src/file.ts").write_text("candidate\n", encoding="utf-8")
            git("add", "-A")
            git("commit", "-q", "-m", "candidate")
            head = git("rev-parse", "HEAD")
            git("checkout", "-q", "main")
            (repo / "docs/execution/current.yaml").write_text(
                "schema_version: 2.0.0\ntask:\n  id: TASK-TEST-001\n  status: ready\n",
                encoding="utf-8",
            )
            git("add", "-A")
            git("commit", "-q", "-m", "main advanced past the fork")
            moved = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", moved)
            trusted = Path(raw) / "trusted"
            candidate = Path(raw) / "candidate"
            git("worktree", "add", "--detach", str(trusted), moved)
            git("worktree", "add", "--detach", str(candidate), head)
            # The PR base (moved) is not an ancestor of the candidate head. A
            # two-dot diff would report main's state edit as a candidate change.
            result = auth.verify_candidate_against_trusted_base(trusted, candidate, moved, head, "10")
            self.assertEqual(result["status"], "NO_STATE_TRANSITION")

    def test_trusted_base_rejects_state_based_on_stale_main(self):
        with tempfile.TemporaryDirectory() as raw:
            repo = Path(raw) / "repo"
            repo.mkdir()
            git, base = init_fixture_repo(repo)
            git("checkout", "-q", "-b", "candidate")
            (repo / "docs/execution/current.yaml").write_text(
                "schema_version: 2.0.0\ntask:\n  id: TASK-TEST-001\n  status: ready\n",
                encoding="utf-8",
            )
            git("add", "-A")
            git("commit", "-q", "-m", "candidate state")
            head = git("rev-parse", "HEAD")
            git("checkout", "-q", "main")
            (repo / "docs/execution/current.yaml").write_text(
                "schema_version: 2.0.0\ntask:\n  id: TASK-TEST-001\n  status: in_progress\n",
                encoding="utf-8",
            )
            git("add", "-A")
            git("commit", "-q", "-m", "main changed state")
            moved = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", moved)
            trusted = Path(raw) / "trusted"
            candidate = Path(raw) / "candidate"
            git("worktree", "add", "--detach", str(trusted), moved)
            git("worktree", "add", "--detach", str(candidate), head)
            with self.assertRaisesRegex(ValueError, "must be based on current origin/main"):
                auth.verify_candidate_against_trusted_base(trusted, candidate, moved, head, "10")

    def test_program_candidate_diff_enforces_state_isolation_and_signed_paths(self):
        base = {
            "schema_version": "2.0.0",
            "task": {"selection_action": "implement", "planned_paths": ["src/file.ts"]},
        }
        with patch.object(auth, "_git_paths", side_effect=[{"src/file.ts"}, set(), set(), set()]):
            auth.verify_program_candidate_diff(Path("."), "c" * 40, base, deepcopy(base))
        with patch.object(auth, "_git_paths", side_effect=[{"src/other.ts"}, set(), set(), set()]):
            with self.assertRaisesRegex(ValueError, "exceeds the canonical planned paths"):
                auth.verify_program_candidate_diff(Path("."), "c" * 40, base, deepcopy(base))
        state_changed = deepcopy(base)
        state_changed["task"]["status"] = "in_progress"
        with patch.object(auth, "_git_paths", side_effect=[
            {"docs/execution/current.yaml", "src/file.ts"}, set(), set(), set()
        ]):
            with self.assertRaisesRegex(ValueError, "state transition must contain only"):
                auth.verify_program_candidate_diff(Path("."), "c" * 40, base, state_changed)
        with patch.object(auth, "_git_paths", side_effect=[{"docs/execution/current.yaml"}, set(), set(), set()]):
            auth.verify_program_candidate_diff(Path("."), "c" * 40, base, state_changed)
        read_only = {"schema_version": "2.0.0", "task": {"selection_action": "test", "planned_paths": []}}
        with patch.object(auth, "_git_paths", side_effect=[{"src/file.ts"}, set(), set(), set()]):
            with self.assertRaisesRegex(ValueError, "cannot carry a source mutation"):
                auth.verify_program_candidate_diff(Path("."), "c" * 40, read_only, deepcopy(read_only))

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

    def test_new_revoked_authorization_still_needs_verified_owner(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        candidate = deepcopy(base)
        fake = deepcopy(candidate["program_authorizations"][0])
        fake["id"] = "PROGRAM-AUTH-FAKE"
        fake["status"] = "revoked"
        fake["tasks"] = {}
        candidate["program_authorizations"].append(fake)
        candidate["program_progress"][fake["id"]] = {}
        def check_owner(program):
            if program["id"] == fake["id"]:
                raise ValueError("revoked program has no owner evidence")
        with self.assertRaisesRegex(ValueError, "no owner evidence"):
            auth.check_candidate_transition(base, candidate, base_sha="c" * 40,
                                            verify_owner=check_owner, verify_selection=lambda *_: {})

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

    def test_progress_cannot_start_an_unselected_task(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        candidate = deepcopy(base)
        candidate["program_progress"][PROGRAM][SECOND] = {"status": "in_progress"}
        kwargs = {"base_sha": "c" * 40, "verify_owner": lambda _: None,
                  "verify_selection": lambda *_: {}, "verify_progress": lambda *_: None}
        with self.assertRaisesRegex(ValueError, "not canonically selected"):
            auth.check_candidate_transition(base, candidate, **kwargs)
        base["schema_version"] = "2.0.0"
        base["task"] = {
            "id": SECOND, "selection_type": "program_continuation",
            "program_authorization_id": PROGRAM, "selection_action": "implement",
            "planned_paths": ["src/file.ts"],
        }
        candidate["schema_version"] = "2.0.0"
        candidate["task"] = deepcopy(base["task"])
        auth.check_candidate_transition(base, candidate, **kwargs)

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

    def test_blocker_removal_requires_prior_approved_and_verified_resolver(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        base["task"] = {"id": FIRST}
        blocker = {"id": "BLOCKER-1", "kind": "execution_blocker", "task_id": SECOND}
        base["blocking"] = [blocker]
        base["program_authorizations"][0]["tasks"][FIRST]["resolves_blockers"] = [{
            "id": "BLOCKER-1", "blocker_sha256": auth.blocker_digest(blocker)
        }]
        candidate = deepcopy(base)
        candidate["blocking"] = []
        kwargs = {"base_sha": "c" * 40, "verify_owner": lambda _: None,
                  "verify_selection": lambda *_: {}, "verify_progress": lambda *_: None}
        with self.assertRaisesRegex(ValueError, "require matching closure"):
            auth.check_candidate_transition(base, candidate, **kwargs)
        candidate["closed_program_blockers"] = {
            "BLOCKER-1": {"blocker_sha256": auth.blocker_digest(blocker),
                          "program_id": PROGRAM, "resolver_task_id": FIRST}
        }
        calls = []
        kwargs["verify_progress"] = lambda *args: calls.append(args)
        rescope = deepcopy(candidate)
        rescope["blocking"] = [{**blocker, "kind": "acceptance_blocker"}]
        with self.assertRaisesRegex(ValueError, "closed blocker ID cannot remain active"):
            auth.check_candidate_transition(base, rescope, **kwargs)
        auth.check_candidate_transition(base, candidate, **kwargs)
        self.assertEqual(calls[0][0], FIRST)
        candidate["closed_program_blockers"]["BLOCKER-1"]["blocker_sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "does not match"):
            auth.check_candidate_transition(base, candidate, **kwargs)
        candidate["closed_program_blockers"]["BLOCKER-1"]["blocker_sha256"] = auth.blocker_digest(blocker)
        base["program_authorizations"][0]["tasks"][FIRST]["resolves_blockers"][0]["blocker_sha256"] = "f" * 64
        candidate["program_authorizations"][0]["tasks"][FIRST]["resolves_blockers"][0]["blocker_sha256"] = "f" * 64
        with self.assertRaisesRegex(ValueError, "outside signed resolver bounds"):
            auth.check_candidate_transition(base, candidate, **kwargs)

    def test_blocked_or_deferred_reopening_needs_verified_resolution(self):
        base = deepcopy(self.state)
        base["schema_version"] = "1.2.0"
        base["task"] = {"id": FIRST}
        base["program_progress"][PROGRAM][SECOND] = {"status": "blocked"}
        candidate = deepcopy(base)
        candidate["program_progress"][PROGRAM][SECOND] = {"status": "pending"}
        kwargs = {"base_sha": "c" * 40, "verify_owner": lambda _: None,
                  "verify_selection": lambda *_: {}, "verify_progress": lambda *_: None}
        with self.assertRaisesRegex(ValueError, "requires approved resolution"):
            auth.check_candidate_transition(base, candidate, **kwargs)
        base["program_authorizations"][0]["tasks"][SECOND]["reopen_requires"] = [FIRST]
        candidate["program_authorizations"][0]["tasks"][SECOND]["reopen_requires"] = [FIRST]
        auth.check_candidate_transition(base, candidate, **kwargs)
        base["blocking"] = [{"id": "BLOCKER-2", "kind": "execution_blocker", "task_id": SECOND}]
        candidate["blocking"] = deepcopy(base["blocking"])
        with self.assertRaisesRegex(ValueError, "blocker must be closed"):
            auth.check_candidate_transition(base, candidate, **kwargs)
        base["program_progress"][PROGRAM][SECOND] = {"status": "deferred"}
        candidate["program_progress"][PROGRAM][SECOND] = {"status": "blocked"}
        base["program_authorizations"][0]["tasks"][SECOND]["reopen_requires"] = []
        candidate["program_authorizations"][0]["tasks"][SECOND]["reopen_requires"] = []
        with self.assertRaisesRegex(ValueError, "requires approved resolution"):
            auth.check_candidate_transition(base, candidate, **kwargs)

    def test_dependency_rejects_failed_ci_and_self_review(self):
        sha = "a" * 40
        self.enterContext(patch.object(auth, "_git_paths", return_value={"src/file.ts"}))
        evidence = self.state["program_progress"][PROGRAM][FIRST]
        pull = {"merged_at": "2026-01-01", "base": {"ref": "main", "sha": "d" * 40}, "head": {"sha": sha},
                "merge_commit_sha": "e" * 40, "user": {"login": OWNER}, "changed_files": 1, "body": "Fixes #10"}
        rows = {"total_count": 1, "check_runs": [{"name": "ASA / required", "status": "completed",
                                                   "conclusion": "failure", "head_sha": sha,
                                                   "app": {"id": 15368}}]}
        program = self.state["program_authorizations"][0]
        reviews = [{"user": {"login": OWNER}, "state": "APPROVED", "commit_id": sha,
                    "body": review_body(program, FIRST, sha)}]
        commits = [{"author": {"login": OWNER}, "committer": {"login": OWNER}}]
        def read(_root, args):
            if args[0] == "git":
                if args[1] == "rev-list":
                    return f'{"e" * 40} {"d" * 40} {"a" * 40}'
                return ""
            if args[:3] == ["gh", "api", "graphql"]:
                return json.dumps({"data": {"repository": {"pullRequest": {"reviewThreads": {"totalCount": 0, "nodes": []}}}}})
            endpoint = args[-1]
            if endpoint == f"repos/{REPOSITORY}/issues/10":
                return json.dumps({"number": 10})
            if "/check-runs?" in endpoint:
                if "e" * 40 in endpoint:
                    return json.dumps({"total_count": 1, "check_runs": [{
                        "name": "ASA / required", "status": "completed", "conclusion": "success",
                        "head_sha": "e" * 40, "app": {"id": 15368},
                    }]})
                return json.dumps(rows)
            if "/commits?" in endpoint:
                return json.dumps(commits)
            if "/files?" in endpoint:
                return json.dumps([{"filename": "src/file.ts", "status": "modified"}])
            if "/reviews?" in endpoint:
                return json.dumps(reviews)
            if "/comments?" in endpoint:
                return "[]"
            if "actions/workflows/program-authorization.yml/runs" in endpoint:
                return trusted_runs(sha)
            return json.dumps(pull)
        with patch.object(auth, "_run", side_effect=read):
            with self.assertRaisesRegex(ValueError, "required exact-SHA check is not successful"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            rows["check_runs"][0]["conclusion"] = "success"
            rows["check_runs"][0]["app"]["id"] = 999
            with self.assertRaisesRegex(ValueError, "check is not successful"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            rows["check_runs"][0]["app"]["id"] = 15368
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            reviews[0]["user"]["login"] = "untrusted"
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            reviews[0]["user"]["login"] = "independent"
            auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            commits[0]["committer"]["login"] = "INDEPENDENT"
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            commits[0]["committer"] = None
            with self.assertRaisesRegex(ValueError, "committer identity is unavailable"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)

    def test_dependency_must_match_signed_task_issue_paths_and_review(self):
        sha = "a" * 40
        self.enterContext(patch.object(auth, "_git_paths", return_value={"src/file.ts"}))
        evidence = self.state["program_progress"][PROGRAM][FIRST]
        program = self.state["program_authorizations"][0]
        pull = {"merged_at": "2026-01-01", "base": {"ref": "main", "sha": "d" * 40}, "head": {"sha": sha},
                "merge_commit_sha": "e" * 40, "user": {"login": OWNER}, "changed_files": 1, "body": "Fixes #10"}
        files = [{"filename": "src/file.ts", "status": "modified"}]
        reviews = [{"user": {"login": "independent"}, "state": "APPROVED", "commit_id": sha,
                    "body": review_body(program, FIRST, sha)}]
        thread_nodes = []
        comments = []
        faults = {
        "unrelated_merge": False, "wrong_parents": False, "changed_merge_tree": False,
        "merge_ci_failed": False, "no_trusted_run": False,
    }
        def read(_root, args):
            if args[0] == "git":
                if args[1] == "rev-list":
                    return f'{"e" * 40} {"d" * 40} {"f" * 40 if faults["wrong_parents"] else sha}'
                if args[:3] == ["git", "merge-base", "--is-ancestor"] and args[3] == sha and faults["unrelated_merge"]:
                    raise ValueError("reviewed head is not an ancestor")
                if args[:3] == ["git", "diff", "--quiet"] and faults["changed_merge_tree"]:
                    raise ValueError("merge tree differs")
                return ""
            if args[:3] == ["gh", "api", "graphql"]:
                return json.dumps({"data": {"repository": {"pullRequest": {"reviewThreads": {"totalCount": len(thread_nodes), "nodes": thread_nodes}}}}})
            endpoint = args[-1]
            if endpoint == f"repos/{REPOSITORY}/issues/10":
                return json.dumps({"number": 10})
            if "/check-runs?" in endpoint:
                return json.dumps({"total_count": 1, "check_runs": [{
                    "name": "ASA / required", "status": "completed",
                    "conclusion": "failure" if "e" * 40 in endpoint and faults["merge_ci_failed"] else "success",
                    "head_sha": "e" * 40 if "e" * 40 in endpoint else sha, "app": {"id": 15368},
                }]})
            if "/commits?" in endpoint:
                return json.dumps([{"author": {"login": OWNER}, "committer": {"login": OWNER}}])
            if "/files?" in endpoint:
                return json.dumps(files)
            if "/reviews?" in endpoint:
                return json.dumps(reviews)
            if "/comments?" in endpoint:
                return json.dumps(comments)
            if "actions/workflows/program-authorization.yml/runs" in endpoint:
                if faults["no_trusted_run"]:
                    return json.dumps({"total_count": 0, "workflow_runs": []})
                return trusted_runs(sha)
            return json.dumps(pull)
        with patch.object(auth, "_run", side_effect=read):
            auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            faults["wrong_parents"] = True
            with self.assertRaisesRegex(ValueError, "merge parents"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            faults["wrong_parents"] = False
            faults["unrelated_merge"] = True
            with self.assertRaisesRegex(ValueError, "not an ancestor"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            faults["unrelated_merge"] = False
            faults["changed_merge_tree"] = True
            with self.assertRaisesRegex(ValueError, "reviewed task source differs"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            faults["changed_merge_tree"] = False
            faults["merge_ci_failed"] = True
            with self.assertRaisesRegex(ValueError, "required exact-SHA check is not successful"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            faults["merge_ci_failed"] = False
            with patch.object(auth, "_git_paths", return_value={"src/unreported.ts"}):
                with self.assertRaisesRegex(ValueError, "PR file list differs"):
                    auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            with patch.object(auth, "_git_paths", side_effect=[{"src/file.ts"}, {"src/file.ts", "src/extra.ts"}]):
                with self.assertRaisesRegex(ValueError, "merge changes paths"):
                    auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            thread_nodes.append({"isResolved": False})
            with self.assertRaisesRegex(ValueError, "unresolved review thread"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            thread_nodes.clear()
            pull["body"] = "Fixes #999"
            with self.assertRaisesRegex(ValueError, "does not identify"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            pull["body"] = "Fixes #10"
            files[0]["filename"] = "outside/file.ts"
            with self.assertRaisesRegex(ValueError, "outside signed task bounds"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            files[0] = {"filename": "src/file.ts", "status": "renamed", "previous_filename": "outside/file.ts"}
            with self.assertRaisesRegex(ValueError, "outside signed task bounds"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            files[0] = {"filename": "src/file.ts", "status": "modified"}
            reviews[0]["body"] = review_body(program, SECOND, sha)
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            reviews.clear()
            comments.append({"user": {"login": "independent"}, "body": review_body(program, FIRST, sha)})
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            comments[0]["user"]["login"] = OWNER
            with self.assertRaisesRegex(ValueError, "independent exact-SHA review"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            reviews.append({
                "user": {"login": "independent"}, "state": "APPROVED", "commit_id": sha,
                "body": review_body(program, FIRST, sha),
            })
            auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)
            faults["no_trusted_run"] = True
            with self.assertRaisesRegex(ValueError, "trusted base-branch authorization"):
                auth.verify_accepted_dependency(Path("."), "b" * 40, FIRST, evidence, program)


if __name__ == "__main__":
    unittest.main()
