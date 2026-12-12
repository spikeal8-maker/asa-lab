#!/usr/bin/env python3
"""Each rule the control-plane validator exists to enforce, exercised deliberately.

This validator guards the record of what the project is doing, and until now it
had no tests of its own. Both defects found in it during the August 2026
stabilisation surfaced only because something went red at an awkward moment: it
compared the state file against the tip of main rather than the merge base, so a
branch that had never touched the file failed for it; and it read a git blob
through a helper that strips trailing whitespace, so the comparison could only
ever have succeeded by accident.

Every case below is a violation that must be rejected, or a legitimate
arrangement that must be accepted. A suite that only checks the happy path would
have passed against both defects.

Run: python tools/test_validate_control_plane.py
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("cp", HERE / "validate_control_plane.py")
cp = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(cp)

EXECUTOR = "assistant-stabilisation"


def stamp(offset_hours: float) -> str:
    moment = datetime.now(timezone.utc) + timedelta(hours=offset_hours)
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def lease(**overrides) -> dict:
    held = {
        "executor_id": EXECUTOR,
        "holder": EXECUTOR,
        "acquired_at": stamp(-1),
        "expires_at": stamp(+7),
    }
    held.update(overrides)
    return held


def gates(**overrides) -> dict:
    declared = {"governance": {"workflow": "spec-validation.yml", "command": "pnpm gate:governance"}}
    declared.update(overrides)
    return declared


CASES: list[tuple[str, object, str]] = []


def case(name: str, expect: str = ""):
    def decorate(fn):
        CASES.append((name, fn, expect))
        return fn
    return decorate


def program_selection_fixture() -> tuple[dict, dict]:
    task = {
        "id": "TASK-TEST-PROGRAM-001",
        "issue": 1,
        "status": "ready",
        "selection_type": "program_continuation",
        "program_authorization_id": "PROGRAM-AUTH-TEST",
        "selection_reason": "Previously approved dependency accepted",
        "selection_action": "implement",
        "planned_paths": ["src/file.ts"],
    }
    current = {
        "task": task,
        "primary_lane": {"id": "electronics"},
        "parallel_lanes": [],
        "program_authorizations": [{
            "id": "PROGRAM-AUTH-TEST",
            "status": "active",
            "tasks": {task["id"]: {
                "lane": "electronics", "issue": 1, "depends_on": [], "allowed_paths": ["src/**"],
                "required_checks": ["ASA / required"], "resolves_blockers": [], "reopen_requires": [],
                "reviewer_logins": ["reviewer"],
            }},
            "excluded_task_ids": [],
        }],
        "program_progress": {"PROGRAM-AUTH-TEST": {task["id"]: {"status": "pending"}}},
    }
    return current, task


@case("schema 2 requires an explicit selected program", expect="")
def schema2_program_selection(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 cannot omit selection type", expect="selection_type")
def schema2_no_legacy_fallback(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    del task["selection_type"]
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects unknown program", expect="must exist once and be active")
def schema2_missing_program(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    current["program_authorizations"] = []
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects outside program task", expect="must belong")
def schema2_outside_task(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    task["id"] = "TASK-TEST-OUTSIDE-001"
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects explicitly excluded task", expect="must not be excluded")
def schema2_excluded_task(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    current["program_authorizations"][0]["excluded_task_ids"] = [task["id"]]
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects path traversal before canonical selection", expect="planned_paths")
def schema2_unsafe_path(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    task["planned_paths"] = ["../../escape"]
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects paths outside the signed task scope", expect="outside signed task bounds")
def schema2_outside_path(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    task["planned_paths"] = ["unapproved/file.ts"]
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 selects a task only through canonical current.yaml", expect="task selection must change only")
def schema2_selection_path(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    task["selection_action"] = "select_task"
    task["planned_paths"] = ["src/file.ts"]
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 accepts selection of canonical current.yaml within signed bounds", expect="")
def schema2_selection_path_allowed(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    current["program_authorizations"][0]["tasks"][task["id"]]["allowed_paths"].append(
        "docs/execution/current.yaml"
    )
    task["selection_action"] = "select_task"
    task["planned_paths"] = ["docs/execution/current.yaml"]
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects a selected lane not in the canonical registry", expect="selected lane")
def schema2_unknown_lane(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    current["program_authorizations"][0]["tasks"][task["id"]]["lane"] = "unknown-lane"
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects task status that disagrees with progress", expect="must match canonical program progress")
def schema2_status_mismatch(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    task["status"] = "in_progress"
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("schema 2 rejects a selected issue outside signed task bounds", expect="selected issue")
def schema2_issue_mismatch(_):
    errors: list[str] = []
    current, task = program_selection_fixture()
    task["issue"] = 999
    cp.check_program_selection_shape(current, task, errors)
    return errors


@case("program provenance prevents schema downgrade", expect="cannot be downgraded")
def program_provenance_downgrade(_):
    errors: list[str] = []
    notes: list[str] = []
    sha = "a" * 40
    base = {"schema_version": "2.0.0", "task": {"id": "TASK-TEST-PROGRAM-001"}}
    candidate = {"schema_version": "1.2.0", "task": {"id": "TASK-TEST-PROGRAM-001"}}
    def git_run(args, cwd=None):
        return (0, sha) if args[1] == "rev-parse" else (0, cp.yaml.safe_dump(base))
    def external(_root, args):
        if args[1] == "remote":
            return "https://github.com/spikeal8-maker/asa-lab.git"
        return f"{sha}\trefs/heads/main"
    with patch.object(cp, "run", side_effect=git_run), \
            patch.object(cp.program_authorization, "_run", side_effect=external), \
            patch.object(cp.program_authorization, "merge_base", return_value=sha), \
            patch.object(cp.program_authorization, "candidate_diff_paths",
                         return_value={cp.program_authorization.STATE_PATH}), \
            patch.object(cp.program_authorization, "state_base_is_current", return_value=True), \
            patch.object(cp.program_authorization, "verify_program_candidate_diff", return_value=True):
        cp.check_program_provenance(candidate, errors, notes, require_remote=True)
    return errors


@case("schema 2 missing canonical main fails closed", expect="requires exact origin/main")
def program_provenance_missing_main(_):
    errors: list[str] = []
    with patch.object(cp, "run", return_value=(1, "")):
        cp.check_program_provenance({"schema_version": "2.0.0"}, errors, [], require_remote=True)
    return errors


@case("legacy blocker removal requires closure evidence", expect="require matching closure evidence")
def program_provenance_legacy_blocker(_):
    errors: list[str] = []
    sha = "a" * 40
    base = {
        "schema_version": "1.2.0", "task": {"id": "TASK-TEST-PROGRAM-001"},
        "blocking": [{"id": "TEST", "kind": "execution_blocker"}],
    }
    candidate = {"schema_version": "1.2.0", "task": base["task"], "blocking": []}
    def git_run(args, cwd=None):
        return (0, sha) if args[1] == "rev-parse" else (0, cp.yaml.safe_dump(base))
    def external(_root, args):
        if args[1] == "remote":
            return "https://github.com/spikeal8-maker/asa-lab.git"
        return f"{sha}\trefs/heads/main"
    with patch.object(cp, "run", side_effect=git_run), \
            patch.object(cp.program_authorization, "_run", side_effect=external), \
            patch.object(cp.program_authorization, "merge_base", return_value=sha), \
            patch.object(cp.program_authorization, "candidate_diff_paths",
                         return_value={cp.program_authorization.STATE_PATH}), \
            patch.object(cp.program_authorization, "state_base_is_current", return_value=True), \
            patch.object(cp.program_authorization, "verify_program_candidate_diff", return_value=True):
        cp.check_program_provenance(candidate, errors, [], require_remote=True)
    return errors


@case("main moving without a state edit is not a phantom transition", expect="")
def program_provenance_code_only_when_main_moved(_):
    errors: list[str] = []
    sha = "a" * 40
    base = {
        "schema_version": "2.0.0", "task": {"id": "TASK-TEST-PROGRAM-001"},
        "program_authorizations": [{"id": "PROGRAM-AUTH-TEST", "status": "active", "tasks": {}}],
    }
    candidate = {"schema_version": "1.2.0", "task": {"id": "TASK-TEST-PROGRAM-001"}}
    def git_run(args, cwd=None):
        return (0, sha) if args[1] == "rev-parse" else (0, cp.yaml.safe_dump(base))
    def external(_root, args):
        if args[1] == "remote":
            return "https://github.com/spikeal8-maker/asa-lab.git"
        return f"{sha}\trefs/heads/main"
    with patch.object(cp, "run", side_effect=git_run), \
            patch.object(cp.program_authorization, "_run", side_effect=external), \
            patch.object(cp.program_authorization, "merge_base", return_value="b" * 40), \
            patch.object(cp.program_authorization, "candidate_diff_paths",
                         return_value={"src/file.ts"}), \
            patch.object(cp.program_authorization, "verify_program_candidate_diff", return_value=False):
        cp.check_program_provenance(candidate, errors, [], require_remote=True)
    return errors


@case("a state transition cannot ship its own verifier", expect="cannot change the authorization mechanism")
def program_provenance_mechanism_with_state(_):
    errors: list[str] = []
    sha = "a" * 40
    base = {"schema_version": "2.0.0", "task": {"id": "TASK-TEST-PROGRAM-001"}}
    candidate = {"schema_version": "2.0.0", "task": {"id": "TASK-TEST-PROGRAM-001", "status": "ready"}}
    def git_run(args, cwd=None):
        return (0, sha) if args[1] == "rev-parse" else (0, cp.yaml.safe_dump(base))
    def external(_root, args):
        if args[1] == "remote":
            return "https://github.com/spikeal8-maker/asa-lab.git"
        return f"{sha}\trefs/heads/main"
    with patch.object(cp, "run", side_effect=git_run), \
            patch.object(cp.program_authorization, "_run", side_effect=external), \
            patch.object(cp.program_authorization, "merge_base", return_value="b" * 40), \
            patch.object(cp.program_authorization, "candidate_diff_paths", return_value={
                cp.program_authorization.STATE_PATH, "tools/program_authorization.py",
            }):
        cp.check_program_provenance(candidate, errors, [], require_remote=True)
    return errors


@case("a stale control-state transition waits for current main", expect="must be based on current origin/main")
def program_provenance_stale_state_rejected(_):
    errors: list[str] = []
    sha = "a" * 40
    base = {"schema_version": "2.0.0", "task": {"id": "TASK-TEST-PROGRAM-001"}}
    candidate = {"schema_version": "2.0.0", "task": {"id": "TASK-TEST-PROGRAM-001", "status": "ready"}}
    def git_run(args, cwd=None):
        return (0, sha) if args[1] == "rev-parse" else (0, cp.yaml.safe_dump(base))
    def external(_root, args):
        if args[1] == "remote":
            return "https://github.com/spikeal8-maker/asa-lab.git"
        return f"{sha}\trefs/heads/main"
    with patch.object(cp, "run", side_effect=git_run), \
            patch.object(cp.program_authorization, "_run", side_effect=external), \
            patch.object(cp.program_authorization, "merge_base", return_value="b" * 40), \
            patch.object(cp.program_authorization, "candidate_diff_paths",
                         return_value={cp.program_authorization.STATE_PATH}), \
            patch.object(cp.program_authorization, "verify_program_candidate_diff", return_value=True), \
            patch.object(cp.program_authorization, "state_base_is_current", return_value=False):
        cp.check_program_provenance(candidate, errors, [], require_remote=True)
    return errors


@case("program provenance fails closed offline even without --require-github", expect="program provenance:")
def program_provenance_offline(_):
    errors: list[str] = []
    sha = "a" * 40
    base = {
        "schema_version": "2.0.0", "task": {"id": "TASK-TEST-PROGRAM-001"},
        "program_authorizations": [{"id": "PROGRAM-AUTH-TEST", "status": "active"}],
    }
    def git_run(args, cwd=None):
        return (0, sha) if args[1] == "rev-parse" else (0, cp.yaml.safe_dump(base))
    with patch.object(cp, "run", side_effect=git_run), \
            patch.object(cp.program_authorization, "_run", side_effect=ValueError("github unavailable")):
        cp.check_program_provenance(base, errors, [], require_remote=False)
    return errors


# ── the lease: who may write ─────────────────────────────────────────────────


@case("a lease held by its declared executor", expect="")
def lease_healthy(_):
    errors: list[str] = []
    cp.check_lease(lease(), errors)
    return errors


@case("a second agent granting itself the lease", expect="cannot grant itself")
def lease_second_writer(_):
    errors: list[str] = []
    cp.check_lease(lease(holder="some-other-agent"), errors)
    return errors


@case("an unassigned lease still carrying timestamps", expect="must be null while holder is unassigned")
def lease_released_but_dated(_):
    errors: list[str] = []
    cp.check_lease(lease(holder="unassigned"), errors)
    return errors


@case("a lease whose window has passed", expect="expired at")
def lease_expired(_):
    errors: list[str] = []
    cp.check_lease(lease(acquired_at=stamp(-9), expires_at=stamp(-1)), errors)
    return errors


@case("a lease that expires before it was acquired", expect="must be after acquired_at")
def lease_inverted(_):
    errors: list[str] = []
    cp.check_lease(lease(acquired_at=stamp(+3), expires_at=stamp(+1)), errors)
    return errors


@case("a lease timestamp with no UTC offset", expect="ISO-8601")
def lease_naive(_):
    errors: list[str] = []
    cp.check_lease(lease(acquired_at="2026-08-07 03:24:35"), errors)
    return errors


@case("a released lease, properly cleared", expect="")
def lease_released(_):
    errors: list[str] = []
    cp.check_lease({"executor_id": EXECUTOR, "holder": "unassigned",
                    "acquired_at": None, "expires_at": None}, errors)
    return errors


# ── gates: outcomes are not stored here ──────────────────────────────────────


@case("a gate recording a status", expect="outcomes are read from")
def gate_status(_):
    errors: list[str] = []
    cp.check_gate_shape(gates(governance={"workflow": "w.yml", "status": "PASS"}), errors)
    return errors


@case("a gate recording a verified_sha", expect="outcomes are read from")
def gate_verified_sha(_):
    errors: list[str] = []
    cp.check_gate_shape(gates(governance={"workflow": "w.yml", "verified_sha": "a" * 40}), errors)
    return errors


@case("a gate that names no workflow", expect="must name a GitHub workflow")
def gate_no_workflow(_):
    errors: list[str] = []
    cp.check_gate_shape({"governance": {"command": "pnpm gate:governance"}}, errors)
    return errors


@case("gates declared with a workflow and nothing else", expect="")
def gate_healthy(_):
    errors: list[str] = []
    cp.check_gate_shape(gates(), errors)
    return errors


# ── the task record ──────────────────────────────────────────────────────────


@case("typed acceptance blocker allows bounded repair", expect="")
def blocker_acceptance_healthy(_):
    errors: list[str] = []
    cp.check_blocking([{
        "id": "B-1", "kind": "acceptance_blocker",
        "blocks": ["owner_acceptance", "release_claim"],
        "allows": ["bounded_repair"],
        "reason": "open defects", "evidence": "docs/evidence.md",
    }], errors)
    return errors


@case("unknown blocker kind is rejected", expect="kind invalid")
def blocker_unknown_kind(_):
    errors: list[str] = []
    cp.check_blocking([{
        "id": "B-1", "kind": "magic_blocker", "blocks": ["release_claim"],
        "reason": "open defects", "evidence": "docs/evidence.md",
    }], errors)
    return errors


@case("blocker cannot allow what it blocks", expect="cannot both block and allow")
def blocker_overlap(_):
    errors: list[str] = []
    cp.check_blocking([{
        "id": "B-1", "kind": "acceptance_blocker",
        "blocks": ["owner_acceptance"], "allows": ["owner_acceptance"],
        "reason": "open defects", "evidence": "docs/evidence.md",
    }], errors)
    return errors


@case("legacy untyped blocker stays fail-closed compatible", expect="")
def blocker_legacy(_):
    errors: list[str] = []
    cp.check_blocking([{
        "id": "LEGACY", "reason": "old state", "evidence": "docs/evidence.md",
    }], errors)
    return errors


def task_document(**overrides) -> dict:
    task = {
        "id": "TASK-ELECTRONICS-M1-001",
        "issue": 63,
        "branch": "agent/r4-electronics-m1",
        "base_branch": "main",
        "pr": 72,
        "status": "in_progress",
        "checkpoint": "phase_5_asset_separation",
    }
    task.update(overrides)
    return {"task": task, "execution_lease": lease(), "gates": gates()}


@case("a status outside the allowed set", expect="task.status invalid")
def task_bad_status(_):
    errors: list[str] = []
    cp.check_current(task_document(status="nearly_done"), errors)
    return errors


# ── the pull request a task points at ────────────────────────────────────────
#
# The rule demanded OPEN whatever the status, which made a finished task
# impossible to record: merging its pull request turned main's own gate red, so
# the only way to stay green was never to complete anything. It also sat inside
# the function that talks to GitHub, where no test could reach it.


def state_error(status: str, state: str) -> list[str]:
    problem = cp.pull_request_state_error(
        status=status, state=state, task_id="TASK-ELECTRONICS-M1-001", pr=72
    )
    return [problem] if problem else []


@case("work in flight pointing at a merged pull request", expect="still names it")
def pr_merged_while_in_flight(_):
    return state_error("in_progress", "MERGED")


@case("work in flight pointing at a closed pull request", expect="still names it")
def pr_closed_while_in_flight(_):
    return state_error("in_review", "CLOSED")


@case("work in flight with its pull request open", expect="")
def pr_open_while_in_flight(_):
    return state_error("in_progress", "OPEN")


@case("a task called done whose pull request never landed", expect="a merged one")
def pr_open_while_done(_):
    return state_error("done", "OPEN")


@case("a task called done whose pull request was merged", expect="")
def pr_merged_while_done(_):
    return state_error("done", "MERGED")


def recorded_pr_dispatch_case(
    *, pr: int | None, status: str = "in_progress", state: str = "OPEN",
    require_remote: bool = False, unavailable: bool = False,
    malformed: bool = False, returned_number: int | None = None,
) -> tuple[list[str], list[str]]:
    calls: list[list[str]] = []
    saved_run = cp.run
    saved_canonical = cp.check_state_file_is_canonical

    def fake_run(command: list[str], cwd=None) -> tuple[int, str]:
        calls.append(command)
        assert command[:3] == ["gh", "pr", "view"], command
        if unavailable:
            return 1, "GitHub unavailable"
        if malformed:
            return 0, "{unreadable"
        return 0, json.dumps({
            "number": pr if returned_number is None else returned_number,
            "state": state,
        })

    try:
        cp.run = fake_run
        cp.check_state_file_is_canonical = lambda *_args, **_kwargs: None
        errors: list[str] = []
        notes: list[str] = []
        cp.check_execution_branch_policy(
            True,
            [{"id": "TASK-ELECTRONICS-GOVERNANCE-004", "branch": "main", "pr": pr,
              "status": status}],
            [], errors, notes, require_remote,
        )
        assert len(calls) == (0 if pr is None else 1), calls
        return errors, notes
    finally:
        cp.run = saved_run
        cp.check_state_file_is_canonical = saved_canonical


@case("direct main without recorded PR skips remote lookup")
def direct_main_null_pr_skips_remote(_):
    errors, _ = recorded_pr_dispatch_case(pr=None, require_remote=True)
    return errors


@case("direct main rejects in-progress merged recorded PR", expect="still names it")
def direct_main_in_progress_merged(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, state="MERGED")
    return errors


@case("direct main accepts in-progress open recorded PR")
def direct_main_in_progress_open(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, state="OPEN")
    return errors


@case("direct main rejects in-review closed recorded PR", expect="still names it")
def direct_main_in_review_closed(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, status="in_review", state="CLOSED")
    return errors


@case("direct main accepts in-review open recorded PR")
def direct_main_in_review_open(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, status="in_review", state="OPEN")
    return errors


@case("direct main accepts done merged recorded PR")
def direct_main_done_merged(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, status="done", state="MERGED")
    return errors


@case("direct main rejects done open recorded PR", expect="a merged one")
def direct_main_done_open(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, status="done", state="OPEN")
    return errors


@case("direct main required recorded PR fails when GitHub is unavailable", expect="cannot verify")
def direct_main_required_pr_unavailable(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, unavailable=True, require_remote=True)
    return errors


@case("direct main required recorded PR fails on unreadable response", expect="cannot verify")
def direct_main_required_pr_unreadable(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, malformed=True, require_remote=True)
    return errors


@case("direct main optional remote check skips unavailable GitHub")
def direct_main_optional_pr_unavailable(_):
    errors, notes = recorded_pr_dispatch_case(pr=123, unavailable=True)
    assert any("skipped" in note for note in notes), notes
    return errors


@case("direct main rejects mismatched recorded PR identity", expect="returned PR #124")
def direct_main_wrong_pr_number(_):
    errors, _ = recorded_pr_dispatch_case(pr=123, returned_number=124)
    return errors


def gate_result_case(status: str) -> list[str]:
    saved_run = cp.run
    try:
        cp.run = lambda _command: (1, "workflow not registered")
        errors: list[str] = []
        notes: list[str] = []
        cp.check_gate_results(
            {
                "id": "TASK-CHESS-R1-001",
                "branch": "agent/chess-r1-foundation",
                "status": status,
                "_gates": {"focused": {"workflow": "Chess R1 Focused"}},
            },
            "a" * 40,
            errors,
            notes,
            require=True,
        )
        return errors
    finally:
        cp.run = saved_run


@case("an in-progress lane need not have a workflow conclusion yet", expect="")
def gate_result_in_progress(_):
    return gate_result_case("in_progress")


@case("an in-review lane must have a workflow conclusion", expect="cannot read runs")
def gate_result_in_review(_):
    return gate_result_case("in_review")


@case("a task id that does not match the scheme", expect="task.id invalid")
def task_bad_id(_):
    errors: list[str] = []
    cp.check_current(task_document(id="ELECTRONICS-1"), errors)
    return errors


@case("a canonical VSCR milestone task id", expect="")
def task_vscr_milestone_id(_):
    errors: list[str] = []
    cp.check_current(task_document(id="VSCR-M1-001"), errors)
    return errors


@case("a canonical VSCR sub-slice task id", expect="")
def task_vscr_subslice_id(_):
    errors: list[str] = []
    cp.check_current(task_document(id="VSCR-M1-002A"), errors)
    return errors


@case("a malformed VSCR task id", expect="task.id invalid")
def task_bad_vscr_id(_):
    errors: list[str] = []
    cp.check_current(task_document(id="VSCR-M1-01"), errors)
    return errors


@case("a complete task record", expect="")
def task_healthy(_):
    errors: list[str] = []
    cp.check_current(task_document(), errors)
    return errors


# ── structural registries: no second live-state copy ───────────────────────


def registry_case(relative: str, document: dict, check) -> list[str]:
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw)
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        import yaml

        path.write_text(yaml.safe_dump(document, sort_keys=False), encoding="utf-8")
        saved = cp.ROOT
        try:
            cp.bind_root(root)
            errors: list[str] = []
            check(errors)
            return errors
        finally:
            cp.bind_root(saved)


@case("the architecture map cannot copy current focus", expect="duplicates execution state")
def project_map_live_focus(_):
    return registry_case(
        "docs/project-map/project-map.yaml",
        {
            "project": {
                "current_focus": "TASK-PRIMARY-001",
                "execution_state_source": "docs/execution/current.yaml",
            }
        },
        cp.check_project_map,
    )


@case("a structural architecture map points to current.yaml", expect="")
def project_map_structural(_):
    return registry_case(
        "docs/project-map/project-map.yaml",
        {"project": {"execution_state_source": "docs/execution/current.yaml"}},
        cp.check_project_map,
    )


@case("the historical queue cannot instruct the current agent", expect="imperative")
def project_map_imperative_history(_):
    return registry_case(
        "docs/project-map/project-map.yaml",
        {
            "project": {"execution_state_source": "docs/execution/current.yaml"},
            "execution_queue": [
                {
                    "position": 1,
                    "task_id": "TASK-PORTAL-001",
                    "instruction": (
                        "Implement only the old portal on agent/r2-creator-portal"
                    ),
                    "gate": "historical receipt",
                }
            ],
        },
        cp.check_project_map,
    )


@case("neutral historical queue descriptions are accepted", expect="")
def project_map_neutral_history(_):
    return registry_case(
        "docs/project-map/project-map.yaml",
        {
            "project": {"execution_state_source": "docs/execution/current.yaml"},
            "execution_queue": [
                {
                    "position": 1,
                    "task_id": "TASK-PORTAL-001",
                    "instruction": "Historical result: Creator Portal shell delivered.",
                    "gate": "historical receipt",
                }
            ],
        },
        cp.check_project_map,
    )


@case("a historical queue cannot say Build only", expect="imperative")
def project_map_build_only_history(_):
    return registry_case(
        "docs/project-map/project-map.yaml",
        {
            "project": {"execution_state_source": "docs/execution/current.yaml"},
            "execution_queue": [
                {
                    "position": 1,
                    "task_id": "TASK-CHECKERS-M1-001",
                    "instruction": "Historical result: Build only the old draughts task.",
                    "gate": "historical receipt",
                }
            ],
        },
        cp.check_project_map,
    )


@case("a historical result cannot point to an old product branch", expect="product-branch")
def project_map_old_branch_history(_):
    return registry_case(
        "docs/project-map/project-map.yaml",
        {
            "project": {"execution_state_source": "docs/execution/current.yaml"},
            "execution_queue": [
                {
                    "position": 1,
                    "task_id": "TASK-PORTAL-001",
                    "instruction": (
                        "Historical result: Portal delivered on "
                        "agent/r2-creator-portal."
                    ),
                    "gate": "historical receipt",
                }
            ],
        },
        cp.check_project_map,
    )


@case("the execution test registry cannot copy active_task", expect="must not duplicate")
def active_tests_live_task(_):
    return registry_case(
        "docs/testing/active-task-tests.yaml",
        {
            "active_task": "TASK-PRIMARY-001",
            "task_selection_source": "docs/execution/current.yaml",
        },
        cp.check_active_tests,
    )


@case("the execution test registry delegates task selection", expect="")
def active_tests_structural(_):
    return registry_case(
        "docs/testing/active-task-tests.yaml",
        {"task_selection_source": "docs/execution/current.yaml"},
        cp.check_active_tests,
    )


@case("direct main ignores expired legacy leases", expect="")
def direct_main_ignores_expired_lease(_):
    document = task_document()
    document["development_policy"] = {
        "mode": "direct_main",
        "branch": "main",
        "feature_branches": "optional",
        "pull_requests": "optional",
        "execution_leases": "disabled",
        "lane_path_ownership": "advisory",
    }
    document["execution_lease"] = lease(
        acquired_at=stamp(-9), expires_at=stamp(-1)
    )
    errors: list[str] = []
    cp.check_current(document, errors)
    return errors


@case("direct main task may omit a pull request", expect="")
def direct_main_without_pr(_):
    document = task_document(branch="main", pr=None)
    document["development_policy"] = {
        "mode": "direct_main",
        "branch": "main",
        "feature_branches": "optional",
        "pull_requests": "optional",
        "execution_leases": "disabled",
        "lane_path_ownership": "advisory",
    }
    errors: list[str] = []
    cp.check_current(document, errors)
    return errors


# ── schema 1.1 lanes: identity and portable disjoint scopes ─────────────────

@case("optional codex branch can exist before PR in direct main", expect="")
def direct_main_unpublished_codex_branch(_):
    errors: list[str] = []
    cp.check_task_record(task_document(branch="codex/access-result-a", pr=None)["task"], errors, optional_pr=True)
    return errors


@case("coordinated codex branch still requires a PR", expect="pr must be a positive integer")
def coordinated_codex_branch_requires_pr(_):
    errors: list[str] = []
    cp.check_task_record(task_document(branch="codex/access-result-a", pr=None)["task"], errors)
    return errors


@case("optional PR does not accept a boolean ID", expect="pr must be null or a positive integer")
def optional_pr_rejects_boolean(_):
    errors: list[str] = []
    cp.check_task_record(task_document(branch="codex/access-result-a", pr=True)["task"], errors, optional_pr=True)
    return errors


def chess_task(**overrides) -> dict:
    task = {
        "id": "TASK-CHESS-R1-001",
        "issue": 97,
        "branch": "agent/chess-r1-foundation",
        "base_branch": "main",
        "pr": 103,
        "status": "in_progress",
        "checkpoint": "engine_contract",
    }
    task.update(overrides)
    return task


def multilane_document(**overrides) -> dict:
    document = task_document()
    document.update(
        {
            "schema_version": "1.1.0",
            "primary_lane": {
                "id": "electronics",
                "worktree_id": "electronics-m1",
                "owned_paths": ["contexts/electronics/**"],
            },
            "parallel_lanes": [
                {
                    "id": "chess",
                    "worktree_id": "chess-r1",
                    "owned_paths": ["contexts/chess/**"],
                    "task": chess_task(),
                    "revisions": {
                        "convergence_baseline_sha": "a" * 40,
                        "head_sha": "a" * 40,
                    },
                    "execution_lease": lease(
                        executor_id="assistant-chess", holder="assistant-chess"
                    ),
                    "gates": gates(),
                }
            ],
            "integration": {
                "owner_lane": "electronics",
                "shared_paths": ["package.json", "docs/execution/current.yaml"],
            },
        }
    )
    document.update(overrides)
    return document


def collect_errors(document: dict) -> list[str]:
    errors: list[str] = []
    primary = cp.check_current(document, errors)
    cp.collect_lanes(document, primary, errors)
    return errors


@case("schema 1.0 remains a valid single-lane document", expect="")
def lane_schema_1_0(_):
    return collect_errors(task_document())


@case("schema 1.1 accepts two disjoint leased lanes", expect="")
def lane_schema_1_1(_):
    return collect_errors(multilane_document())


@case("a parallel lane reusing the primary branch", expect="unique branch")
def lane_duplicate_branch(_):
    document = multilane_document()
    document["parallel_lanes"][0]["task"]["branch"] = document["task"]["branch"]
    return collect_errors(document)


@case("direct main accepts multiple lanes on main without PRs", expect="")
def lane_direct_main_shared_branch(_):
    document = multilane_document()
    document["development_policy"] = {
        "mode": "direct_main",
        "branch": "main",
        "feature_branches": "optional",
        "pull_requests": "optional",
        "execution_leases": "disabled",
        "lane_path_ownership": "advisory",
    }
    document["task"].update({"branch": "main", "pr": None})
    document["parallel_lanes"][0]["task"].update({"branch": "main", "pr": None})
    return collect_errors(document)


@case("direct main permits missing advisory parallel execution lease", expect="")
def lane_direct_main_missing_optional_lease(_):
    document = multilane_document()
    document["development_policy"] = {
        "mode": "direct_main",
        "branch": "main",
        "feature_branches": "optional",
        "pull_requests": "optional",
        "execution_leases": "disabled",
        "lane_path_ownership": "advisory",
    }
    document["task"].update({"branch": "main", "pr": None})
    document["parallel_lanes"][0]["task"].update({"branch": "main", "pr": None})
    document["parallel_lanes"][0].pop("execution_lease")
    return collect_errors(document)


@case("direct main permits null advisory execution lease", expect="")
def lane_direct_main_null_optional_lease(_):
    document = multilane_document()
    document["development_policy"] = {
        "mode": "direct_main",
        "branch": "main",
        "feature_branches": "optional",
        "pull_requests": "optional",
        "execution_leases": "disabled",
        "lane_path_ownership": "advisory",
    }
    document["task"].update({"branch": "main", "pr": None})
    document["parallel_lanes"][0]["task"].update({"branch": "main", "pr": None})
    document["parallel_lanes"][0]["execution_lease"] = None
    return collect_errors(document)


@case("coordinated lanes reject missing execution lease without crashing", expect="execution_lease")
def lane_coordinated_missing_required_lease(_):
    document = multilane_document()
    document["parallel_lanes"][0].pop("execution_lease")
    return collect_errors(document)


@case("a parallel lane reusing the primary executor", expect="unique executor_id")
def lane_duplicate_executor(_):
    document = multilane_document()
    document["parallel_lanes"][0]["execution_lease"] = lease()
    return collect_errors(document)


@case("an integration owner that is not a lane", expect="must name a declared lane")
def lane_unknown_integration_owner(_):
    document = multilane_document()
    document["integration"]["owner_lane"] = "ghost"
    return collect_errors(document)


@case("an absolute scope is rejected", expect="not a portable repository-relative path")
def lane_absolute_scope(_):
    document = multilane_document()
    document["parallel_lanes"][0]["owned_paths"] = ["/contexts/chess/**"]
    return collect_errors(document)


@case("a Windows scope is rejected", expect="not a portable repository-relative path")
def lane_windows_scope(_):
    document = multilane_document()
    document["parallel_lanes"][0]["owned_paths"] = ["contexts\\chess\\**"]
    return collect_errors(document)


@case("a traversal scope is rejected", expect="traversal segment")
def lane_traversal_scope(_):
    document = multilane_document()
    document["parallel_lanes"][0]["owned_paths"] = ["contexts/../chess/**"]
    return collect_errors(document)


@case("a partial glob scope is rejected", expect="unsupported glob")
def lane_partial_glob(_):
    document = multilane_document()
    document["parallel_lanes"][0]["owned_paths"] = ["apps/api/chess*.ts"]
    return collect_errors(document)


@case("two lanes cannot own overlapping prefixes", expect="lane scopes overlap")
def lane_owned_overlap(_):
    document = multilane_document()
    document["parallel_lanes"][0]["owned_paths"] = ["contexts/electronics/solver/**"]
    return collect_errors(document)


@case("a lane cannot relabel a shared path as owned", expect="overlaps shared scope")
def lane_shared_overlap(_):
    document = multilane_document()
    document["parallel_lanes"][0]["owned_paths"] = ["docs/**"]
    return collect_errors(document)


@case("similarly named sibling scopes do not overlap", expect="")
def lane_sibling_prefixes(_):
    document = multilane_document()
    document["primary_lane"]["owned_paths"] = ["contexts/chess-live/**"]
    return collect_errors(document)


# ── the state file, against a real repository ────────────────────────────────


def git(*args: str, cwd: Path) -> str:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True).stdout


def build_repo(root: Path, *, main_state: str, branch_state: str | None) -> None:
    """A repository with main, an origin that tracks it, and a task branch.

    branch_state None means the task branch leaves the file exactly as inherited.
    """
    root.mkdir(parents=True, exist_ok=True)
    state = root / "docs/execution/current.yaml"
    state.parent.mkdir(parents=True, exist_ok=True)

    git("init", "-q", "-b", "main", cwd=root)
    git("config", "user.email", "test@example.invalid", cwd=root)
    git("config", "user.name", "test", cwd=root)

    state.write_text(main_state, encoding="utf-8")
    git("add", "-A", cwd=root)
    git("commit", "-q", "-m", "main state", cwd=root)

    git("checkout", "-q", "-b", "agent/r4-electronics-m1", cwd=root)
    if branch_state is not None:
        state.write_text(branch_state, encoding="utf-8")
        git("add", "-A", cwd=root)
        git("commit", "-q", "-m", "branch touches state", cwd=root)

    # An origin that points at this repository gives a real origin/main ref.
    git("remote", "add", "origin", str(root), cwd=root)
    git("fetch", "-q", "origin", cwd=root)


BASE_STATE = "task:\n  id: TASK-ELECTRONICS-M1-001\n  branch: agent/r4-electronics-m1\n"
UNICODE_STATE = BASE_STATE + "# ── Каноническое состояние ──\n"


def state_file_case(main_state: str, branch_state: str | None, advance_main: str | None = None):
    """Run the canonical-copy check against a fixture repository."""
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw) / "repo"
        build_repo(root, main_state=main_state, branch_state=branch_state)
        if advance_main is not None:
            git("checkout", "-q", "main", cwd=root)
            (root / "docs/execution/current.yaml").write_text(advance_main, encoding="utf-8")
            git("add", "-A", cwd=root)
            git("commit", "-q", "-m", "main moves on", cwd=root)
            git("checkout", "-q", "agent/r4-electronics-m1", cwd=root)
            git("fetch", "-q", "origin", cwd=root)

        saved = cp.ROOT
        try:
            cp.bind_root(root)
            errors: list[str] = []
            notes: list[str] = []
            cp.check_state_file_is_canonical(
                {"branch": "agent/r4-electronics-m1"}, errors, notes
            )
            return errors, notes
        finally:
            cp.bind_root(saved)


@case("the task branch edits the state file", expect="modifies docs/execution/current.yaml")
def state_edited(_):
    errors, _ = state_file_case(BASE_STATE, BASE_STATE + "  pr: 72\n")
    return errors


@case(
    "direct main product branch cannot self-select execution state",
    expect="modifies docs/execution/current.yaml",
)
def direct_main_state_edited(_):
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw) / "repo"
        build_repo(root, main_state=BASE_STATE, branch_state=BASE_STATE + "  pr: 72\n")
        saved = cp.ROOT
        try:
            cp.bind_root(root)
            errors: list[str] = []
            notes: list[str] = []
            cp.check_execution_branch_policy(
                True,
                [{"branch": "agent/r4-electronics-m1"}],
                [],
                errors,
                notes,
            )
            return errors
        finally:
            cp.bind_root(saved)


@case("direct main may update execution state on main", expect="")
def direct_main_main_state_edited(_):
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw) / "repo"
        build_repo(root, main_state=BASE_STATE, branch_state=None)
        git("checkout", "-q", "main", cwd=root)
        (root / "docs/execution/current.yaml").write_text(BASE_STATE + "  pr: 72\n", encoding="utf-8")
        saved = cp.ROOT
        try:
            cp.bind_root(root)
            errors: list[str] = []
            notes: list[str] = []
            cp.check_execution_branch_policy(True, [{"branch": "main"}], [], errors, notes)
            assert any("updated in place" in note for note in notes), notes
            return errors
        finally:
            cp.bind_root(saved)


@case("the task branch leaves the state file alone", expect="")
def state_untouched(_):
    errors, notes = state_file_case(BASE_STATE, None)
    assert any("byte for byte" in n for n in notes), notes
    return errors


@case("the canonical copy preserves UTF-8 on every platform", expect="")
def state_unicode_untouched(_):
    errors, notes = state_file_case(UNICODE_STATE, None)
    assert any("byte for byte" in n for n in notes), notes
    return errors


@case("main moves on and the branch is merely behind", expect="")
def state_behind(_):
    errors, notes = state_file_case(BASE_STATE, None, advance_main=BASE_STATE + "  pr: 72\n")
    assert any("behind origin/main" in n for n in notes), notes
    return errors


@case("the state file is protected on every product lane", expect="modifies docs/execution/current.yaml")
def state_parallel_lane_edited(_):
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw) / "repo"
        build_repo(root, main_state=BASE_STATE, branch_state=BASE_STATE + "  pr: 72\n")
        saved = cp.ROOT
        try:
            cp.bind_root(root)
            errors: list[str] = []
            notes: list[str] = []
            cp.check_state_file_is_canonical(
                [
                    {"branch": "agent/some-other-product"},
                    {"branch": "agent/r4-electronics-m1"},
                ],
                errors,
                notes,
            )
            return errors
        finally:
            cp.bind_root(saved)


# ── branch scope: committed, staged, unstaged and untracked ──────────────────


def build_scope_repo(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / "docs/execution").mkdir(parents=True, exist_ok=True)
    (root / "contexts/chess").mkdir(parents=True, exist_ok=True)
    (root / "docs/execution/current.yaml").write_text("schema_version: 1.1.0\n", encoding="utf-8")
    (root / "contexts/chess/base.ts").write_text("export const base = 1;\n", encoding="utf-8")
    (root / "README.md").write_text("base\n", encoding="utf-8")
    git("init", "-q", "-b", "main", cwd=root)
    git("config", "user.email", "test@example.invalid", cwd=root)
    git("config", "user.name", "test", cwd=root)
    git("add", "-A", cwd=root)
    git("commit", "-q", "-m", "main", cwd=root)
    git("checkout", "-q", "-b", "agent/chess-r1-foundation", cwd=root)
    git("remote", "add", "origin", str(root), cwd=root)
    git("fetch", "-q", "origin", cwd=root)


def scope_lane(*, integration_owner: bool = False) -> dict:
    return {
        "id": "chess",
        "owned_paths": ["contexts/chess/**"],
        "shared_paths": ["package.json", "docs/execution/current.yaml"],
        "integration_owner": integration_owner,
        "scoped": True,
        "task": chess_task(),
    }


def branch_scope_case(change, *, integration_owner: bool = False):
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw) / "repo"
        build_scope_repo(root)
        change(root)
        saved = cp.ROOT
        try:
            cp.bind_root(root)
            errors: list[str] = []
            notes: list[str] = []
            cp.check_lane_branch_scopes(
                [scope_lane(integration_owner=integration_owner)], errors, notes
            )
            return errors
        finally:
            cp.bind_root(saved)


def commit_path(root: Path, relative: str, content: str = "changed\n") -> None:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    git("add", relative, cwd=root)
    git("commit", "-q", "-m", f"change {relative}", cwd=root)


@case("a committed owned path is accepted", expect="")
def scope_committed_owned(_):
    return branch_scope_case(
        lambda root: commit_path(root, "contexts/chess/move.ts")
    )


@case("scope validation refreshes a stale remote-tracking ref", expect="")
def scope_refreshes_remote_ref(_):
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw) / "repo"
        build_scope_repo(root)
        commit_path(root, "contexts/chess/move.ts")
        product_head = git("rev-parse", "HEAD", cwd=root).strip()
        git("checkout", "-q", "main", cwd=root)
        git("checkout", "-q", "-b", "governance", cwd=root)
        saved = cp.ROOT
        try:
            cp.bind_root(root)
            errors: list[str] = []
            notes: list[str] = []
            cp.check_lane_branch_scopes(
                [scope_lane()], errors, notes, require_remote=True
            )
            tracked = git(
                "rev-parse", "origin/agent/chess-r1-foundation", cwd=root
            ).strip()
            assert tracked == product_head, (tracked, product_head)
            assert any("refreshed" in note for note in notes), notes
            return errors
        finally:
            cp.bind_root(saved)


@case("a committed foreign path is rejected", expect="out-of-scope path README.md")
def scope_committed_foreign(_):
    return branch_scope_case(lambda root: commit_path(root, "README.md"))


@case("a committed foreign deletion is rejected", expect="out-of-scope path README.md")
def scope_deleted_foreign(_):
    def change(root: Path) -> None:
        (root / "README.md").unlink()
        git("add", "-A", cwd=root)
        git("commit", "-q", "-m", "delete foreign path", cwd=root)

    return branch_scope_case(change)


@case("a rename cannot move an owned file outside its lane", expect="out-of-scope path moved.ts")
def scope_rename_out(_):
    def change(root: Path) -> None:
        (root / "contexts/chess/base.ts").rename(root / "moved.ts")
        git("add", "-A", cwd=root)

    return branch_scope_case(change)


@case("a staged foreign path is rejected", expect="out-of-scope path staged.txt")
def scope_staged_foreign(_):
    def change(root: Path) -> None:
        (root / "staged.txt").write_text("staged\n", encoding="utf-8")
        git("add", "staged.txt", cwd=root)

    return branch_scope_case(change)


@case("an unstaged foreign path is rejected", expect="out-of-scope path README.md")
def scope_unstaged_foreign(_):
    def change(root: Path) -> None:
        (root / "README.md").write_text("unstaged\n", encoding="utf-8")

    return branch_scope_case(change)


@case("an untracked foreign path is rejected", expect="out-of-scope path untracked.txt")
def scope_untracked_foreign(_):
    def change(root: Path) -> None:
        (root / "untracked.txt").write_text("untracked\n", encoding="utf-8")

    return branch_scope_case(change)


@case("a non-owner cannot stage a shared path", expect="only integration owner")
def scope_shared_non_owner(_):
    def change(root: Path) -> None:
        (root / "package.json").write_text("{}\n", encoding="utf-8")
        git("add", "package.json", cwd=root)

    return branch_scope_case(change)


@case("the integration owner may stage a shared path", expect="")
def scope_shared_owner(_):
    def change(root: Path) -> None:
        (root / "package.json").write_text("{}\n", encoding="utf-8")
        git("add", "package.json", cwd=root)

    return branch_scope_case(change, integration_owner=True)


@case("even the integration owner cannot edit state on a product branch", expect="protected docs/execution/current.yaml")
def scope_state_always_protected(_):
    def change(root: Path) -> None:
        (root / "docs/execution/current.yaml").write_text(
            "schema_version: 1.1.0\nchanged: true\n", encoding="utf-8"
        )

    return branch_scope_case(change, integration_owner=True)


@case("a docs/agent repository path is not a product branch", expect="")
def docs_agent_path_not_branch(_):
    match = cp.PRODUCT_BRANCH_PATTERN.search("docs/agent/contracts/identity.yaml")
    return [] if match is None else [f"false product branch: {match.group(0)}"]


@case("a standalone agent product branch is still detected", expect="detected product branch")
def standalone_agent_branch_detected(_):
    match = cp.PRODUCT_BRANCH_PATTERN.search("use agent/example-feature for this work")
    return ["detected product branch"] if match and match.group(0) == "agent/example-feature" else []


@case("an origin agent product branch is still detected", expect="detected origin product branch")
def origin_agent_branch_detected(_):
    match = cp.PRODUCT_BRANCH_PATTERN.search("compare origin/agent/example-feature")
    return ["detected origin product branch"] if match and match.group(0) == "origin/agent/example-feature" else []


def split_document():
    document = multilane_document(schema_version="1.2.0")
    document["development_policy"] = {
        "mode": "direct_main", "branch": "main", "feature_branches": "optional",
        "pull_requests": "optional", "execution_leases": "disabled", "lane_path_ownership": "advisory",
    }
    lane = document["parallel_lanes"][0]
    lane["task"].update(branch="main", pr=None)
    lane["revisions"] = {
        "kind": "split_history", "convergence_baseline_sha": "a" * 40, "head_sha": None,
        "observed_at": "2026-09-13T12:00:00Z",
        "main": {"branch": "main", "sha": "b" * 40},
        "recovery": {"branch": "recovery/example", "sha": "c" * 40},
        "bounded_review": {"branch": "codex/preview", "sha": "d" * 40,
                           "base_branch": "recovery/example", "base_sha": "c" * 40},
    }
    return document


@case("split history records multiple refs without inventing one HEAD", expect="")
def split_valid(_):
    return collect_errors(split_document())


@case("split history rejects the historical baseline as current HEAD", expect="head_sha null")
def split_false_head(_):
    document = split_document()
    document["parallel_lanes"][0]["revisions"]["head_sha"] = "a" * 40
    return collect_errors(document)


@case("split history cannot silently use older schema", expect="requires schema 1.2.0")
def split_old_schema(_):
    document = split_document()
    document["schema_version"] = "1.1.0"
    return collect_errors(document)


@case("split review must be bounded to the pinned recovery", expect="base must equal pinned recovery")
def split_wrong_base(_):
    document = split_document()
    document["parallel_lanes"][0]["revisions"]["bounded_review"]["base_sha"] = "b" * 40
    return collect_errors(document)


@case("split history requires a dated observation", expect="observed_at must be")
def split_bad_date(_):
    document = split_document()
    document["parallel_lanes"][0]["revisions"]["observed_at"] = "2026-99-13T12:00:00Z"
    return collect_errors(document)


@case("split observation is not an acceptance record", expect="must contain exactly")
def split_authority_field(_):
    document = split_document()
    document["parallel_lanes"][0]["revisions"]["bounded_review"]["owner_acceptance"] = "accepted"
    return collect_errors(document)


@case("split history needs full observed SHA", expect="sha must be a full SHA")
def split_short_sha(_):
    document = split_document()
    document["parallel_lanes"][0]["revisions"]["main"]["sha"] = "b963ef8"
    return collect_errors(document)


@case("split history keeps main as delivery target", expect="task.branch main")
def split_feature_self_selection(_):
    document = split_document()
    document["parallel_lanes"][0]["task"]["branch"] = "codex/preview"
    return collect_errors(document)


@case("bounded observation branch cannot edit execution state", expect="modifies docs/execution/current.yaml")
def split_branch_state_edited(_):
    with tempfile.TemporaryDirectory() as raw:
        root = Path(raw)
        build_repo(root, main_state=BASE_STATE, branch_state=BASE_STATE + "  pr: 72\n")
        previous = cp.ROOT
        try:
            cp.bind_root(root)
            errors, notes = [], []
            revisions = split_document()["parallel_lanes"][0]["revisions"]
            revisions["bounded_review"]["branch"] = "agent/r4-electronics-m1"
            cp.check_execution_branch_policy(True, [{"branch": "main"}],
                [{"revisions": revisions}], errors, notes)
            return errors
        finally:
            cp.bind_root(previous)


def observed_document():
    document = multilane_document(schema_version="1.2.0")
    document["development_policy"] = {
        "mode": "direct_main", "branch": "main", "feature_branches": "optional",
        "pull_requests": "optional", "execution_leases": "disabled", "lane_path_ownership": "advisory",
    }
    lane = document["parallel_lanes"][0]
    lane["task"].update(branch="main", pr=None)
    lane["revisions"] = {
        "kind": "observed_snapshot",
        "convergence_baseline_sha": "a" * 40,
        "head_sha": None,
        "observed_at": "2026-09-17T12:00:00Z",
        "main": {"branch": "main", "sha": "b" * 40},
        "observation_note": "Recorded observation; fetch main before writes.",
    }
    return document


@case("observed snapshot is a dated main observation without a static HEAD", expect="")
def observed_valid(_):
    return collect_errors(observed_document())


@case("observed snapshot rejects a fake static HEAD", expect="head_sha null")
def observed_false_head(_):
    document = observed_document()
    document["parallel_lanes"][0]["revisions"]["head_sha"] = "b" * 40
    return collect_errors(document)


@case("observed snapshot requires a fresh-fetch note", expect="fresh fetch main")
def observed_missing_fetch_note(_):
    document = observed_document()
    document["parallel_lanes"][0]["revisions"]["observation_note"] = "This looks current forever."
    return collect_errors(document)


@case("observed snapshot requires observed main branch", expect="main.branch must be main")
def observed_wrong_main_branch(_):
    document = observed_document()
    document["parallel_lanes"][0]["revisions"]["main"]["branch"] = "feature/example"
    return collect_errors(document)


@case("stable gate accepts mode arguments")
def gate_mode_arguments(_):
    errors = []
    cp.check_gate_scripts({"gates": {"browser": {"commands": ["pnpm gate:blocks --browser"]}}}, errors)
    return errors


@case("unknown parameterized gate is rejected", expect="not a package.json script")
def gate_unknown_script(_):
    errors = []
    cp.check_gate_scripts({"gates": {"browser": {"commands": ["pnpm nonexistent-gate --browser"]}}}, errors)
    return errors


@case("gate mode cannot hide a shell chain", expect="not a package.json script")
def gate_shell_chain(_):
    errors = []
    cp.check_gate_scripts({"gates": {"browser": {"commands": ["pnpm gate:blocks && arbitrary-command"]}}}, errors)
    return errors


def main() -> int:
    failures = 0
    for name, prepare, expect in CASES:
        try:
            errors = prepare(None)
        except AssertionError as exc:
            print(f"  FAIL {name:56} note missing: {exc}")
            failures += 1
            continue
        if expect:
            ok = any(expect in error for error in errors)
            verdict = "rejected" if ok else "ACCEPTED"
        else:
            ok = not errors
            verdict = "accepted" if ok else "REJECTED"
        print(f"  {'ok  ' if ok else 'FAIL'} {name:56} {verdict}")
        if not ok:
            failures += 1
            for error in errors[:3]:
                print(f"         {error}")

    print()
    if failures:
        print(f"control plane validator tests: FAIL ({failures} of {len(CASES)})")
        return 1
    print(f"control plane validator tests: PASS ({len(CASES)} cases)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
