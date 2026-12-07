#!/usr/bin/env python3
"""Fail-closed authorization checks for owner-approved program continuations.

The caller must supply the state from fresh origin/main and an authenticated
GitHub API response for the owner's approval comment. This module never writes
execution state and never grants deployment or database permissions.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import yaml

TASK_ID = re.compile(r"(?:TASK-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]{3}|VSCR-M[0-9]+-[0-9]{3}[A-Z]?)\Z")
PROGRAM_ID = re.compile(r"PROGRAM-AUTH-[A-Z0-9][A-Z0-9-]*\Z")
SHA = re.compile(r"[0-9a-f]{40}\Z")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
REPOSITORY = "spikeal8-maker/asa-lab"
OWNER_COMMENT = re.compile(
    r"https://github\.com/([^/]+)/([^/]+)/issues/([1-9][0-9]*)#issuecomment-([1-9][0-9]*)\Z"
)
PULL_URL = re.compile(r"https://github\.com/spikeal8-maker/asa-lab/pull/([1-9][0-9]*)\Z")
ALLOWED_ACTIONS = frozenset({"read", "implement", "test", "bounded_repair", "source_integration", "select_task"})
RESERVED_ACTIONS = frozenset({"deployment", "live_database", "destructive_migration", "owner_acceptance"})
STATUSES = frozenset({"pending", "in_progress", "accepted", "blocked", "deferred"})
MUTATING_ACTIONS = frozenset({"implement", "bounded_repair", "source_integration", "select_task"})
GITHUB_LOGIN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?\Z")
ACTION_BLOCK_ALIASES = {
    "read": {"read", "readonly_diagnostics"},
    "implement": {"implement", "implementation", "source_changes", "mutation", "write"},
    "test": {"test", "tests", "focused_verification", "exact_sha_ci"},
    "bounded_repair": {"bounded_repair", "repair", "implementation", "implement", "mutation", "write"},
    "source_integration": {"source_integration", "integration", "merge", "source_publication", "mutation", "write"},
    "select_task": {"select_task", "task_selection", "activation", "selection", "mutation", "write"},
}
NON_PROGRAM_BLOCKS = {
    "deployment", "production_update", "production_deployment", "live_database",
    "working_database_actions", "destructive_migration", "owner_acceptance",
    "release_claim", "technical_acceptance", "close_issue", "closeout",
}
KNOWN_EXECUTION_BLOCKS = NON_PROGRAM_BLOCKS | set().union(*ACTION_BLOCK_ALIASES.values())

REPOSITORY_REQUIRED_CHECK = "ASA / required"
TRUSTED_AUTHORIZATION_WORKFLOW = ".github/workflows/program-authorization.yml"
STATE_PATH = "docs/execution/current.yaml"
# A state transition may never ship the code that judges it. Mechanism changes
# are allowed only in their own reviewed slice, evaluated by the trusted base.
AUTHORIZATION_MECHANISM_PATHS = frozenset({
    STATE_PATH,
    "tools/program_authorization.py",
    "tools/validate_control_plane.py",
    "tools/agent_preflight.py",
    "tools/gate-governance.sh",
    "tools/requirements.txt",
    ".github/workflows/spec-validation.yml",
    TRUSTED_AUTHORIZATION_WORKFLOW,
})
# These relocate Git's view of the repository. Authorization evidence must read
# the checkout the caller names, never an environment-selected one.
UNSAFE_GIT_ENVIRONMENT = (
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_COMMON_DIR",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
)


def reject_unsafe_git_environment() -> None:
    """Fail closed when custom Git location variables could redirect evidence."""
    present = sorted(name for name in UNSAFE_GIT_ENVIRONMENT if name in os.environ)
    if not present:
        return
    if "GIT_INDEX_FILE" in present:
        raise ValueError(
            "GIT_INDEX_FILE is set; unset it and rerun so each worktree uses its own "
            "index (custom Git index is not permitted for authorization evidence)"
        )
    raise ValueError(
        f"{', '.join(present)} is set; unset custom Git environment and rerun "
        "so authorization evidence reads the real repository"
    )


def _strings(value: Any, field: str) -> list[str]:
    if not isinstance(value, list) or any(not isinstance(v, str) or not v.strip() for v in value):
        raise ValueError(f"{field} must be a list of nonempty strings")
    if len(value) != len(set(value)):
        raise ValueError(f"{field} contains duplicates")
    return value


def signed_contract(program: dict[str, Any]) -> dict[str, Any]:
    """Return only the immutable owner-approved bounds, never mutable progress."""
    keys = ("id", "goal", "allowed_actions", "tasks", "excluded_task_ids")
    return {key: program.get(key) for key in keys}


def contract_digest(program: dict[str, Any]) -> str:
    encoded = contract_json(program).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def contract_json(program: dict[str, Any]) -> str:
    return json.dumps(signed_contract(program), sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def blocker_digest(blocker: dict[str, Any]) -> str:
    try:
        raw = json.dumps(blocker, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise ValueError("blocker cannot be canonically hashed") from exc
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def blocker_resolution_bounds(value: Any) -> list[dict[str, str]]:
    if not isinstance(value, list):
        raise ValueError("resolves_blockers must be a list")
    seen: set[str] = set()
    for item in value:
        if (
            not isinstance(item, dict) or set(item) != {"id", "blocker_sha256"}
            or not isinstance(item["id"], str) or not item["id"].strip()
            or not isinstance(item["blocker_sha256"], str) or not SHA256.fullmatch(item["blocker_sha256"])
            or item["id"] in seen
        ):
            raise ValueError("resolver bounds require unique blocker IDs and exact SHA-256 digests")
        seen.add(item["id"])
    return value


def check_owner_evidence(program: dict[str, Any], repository: str, owner: str, comment: Any) -> None:
    evidence = program.get("owner_evidence")
    if not isinstance(evidence, dict) or not isinstance(evidence.get("url"), str):
        raise ValueError("owner evidence URL is required")
    match = OWNER_COMMENT.fullmatch(evidence["url"])
    if not match or "/".join(match.group(1, 2)) != repository:
        raise ValueError("owner evidence must be an issue comment in the exact repository")
    if not isinstance(comment, dict) or str(comment.get("id")) != match.group(4):
        raise ValueError("owner comment identity could not be verified")
    user = comment.get("user")
    if not isinstance(user, dict) or user.get("login") != owner or owner != match.group(1):
        raise ValueError("owner comment author does not match repository owner")
    if comment.get("html_url") != evidence["url"]:
        raise ValueError("owner comment URL mismatch")
    marker = f"<!-- asa-program-authorization-v1 sha256:{contract_digest(program)} -->"
    body = str(comment.get("body") or "").replace("\r\n", "\n")
    if marker not in body or f"```json\n{contract_json(program)}\n```" not in body:
        raise ValueError("owner comment does not approve the exact program bounds")


def _scope_path(value: str, *, pattern: bool) -> str:
    if not isinstance(value, str) or not value or "\\" in value or value.startswith("/"):
        raise ValueError("program paths must be relative POSIX paths")
    suffix = pattern and value.endswith("/**")
    core = value[:-3] if suffix else value
    parts = core.split("/")
    if any(
        not part or part in (".", "..") or part.casefold() == ".git"
        or part.endswith((".", " "))
        or re.fullmatch(r"(?i:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])", part.split(".", 1)[0])
        for part in parts
    ):
        raise ValueError("invalid program path")
    if any(any(ch in part for ch in "*?[]:") for part in parts):
        raise ValueError("program paths allow only exact files or a final /** directory")
    if any(any(ord(ch) < 32 or ch in '<>|"' for ch in part) for part in parts):
        raise ValueError("invalid program path characters")
    return core + ("/**" if suffix else "")


def canonical_task_registry(canonical: dict[str, Any]) -> tuple[dict[str, set[str]], set[str]]:
    """Collect only supported canonical task-record fields, never arbitrary metadata."""
    lane_tasks: dict[str, set[str]] = {}

    def register_task(item: Any, lane: str, *, allow_wrapper: bool = False) -> None:
        if not isinstance(item, dict):
            raise ValueError("canonical task record is invalid")
        task = item.get("id") or item.get("task_id")
        if item.get("id") and item.get("task_id") and item["id"] != item["task_id"]:
            raise ValueError("canonical task record has conflicting identities")
        if (
            isinstance(task, str) and TASK_ID.fullmatch(task)
            and isinstance(item.get("issue"), int) and not isinstance(item.get("issue"), bool)
            and item["issue"] > 0 and isinstance(item.get("status"), str)
        ):
            lane_tasks.setdefault(task, set()).add(lane)
        if allow_wrapper:
            for field in ("task", "accepted_task_snapshot"):
                if field not in item:
                    continue
                child = item[field]
                if not isinstance(child, dict):
                    raise ValueError("canonical task wrapper is invalid")
                child_id = child.get("id") or child.get("task_id")
                if task and child_id and task != child_id:
                    raise ValueError("canonical task wrapper has conflicting identities")
                register_task(child, lane)

    lanes = canonical.get("parallel_lanes", [])
    primary = canonical.get("primary_lane")
    if not isinstance(lanes, list):
        raise ValueError("canonical lane registry is invalid")
    lane_ids: set[str] = set()
    if isinstance(primary, dict) and isinstance(primary.get("id"), str):
        lane_ids.add(primary["id"])
        register_task(canonical.get("task"), primary["id"])
    # Explicit compatibility fields from the accepted legacy state. These are
    # field names, not task IDs or status assertions. Other lane metadata is
    # intentionally never treated as an authoritative task record.
    single_fields = (
        "task", "previous_task", "historical_e1_task",
        "sp03_accepted_task_snapshot_2026_11_13",
    )
    list_fields = ("suspended_slices", "suspended_tasks", "previous_tasks")
    for lane in lanes:
        if not isinstance(lane, dict) or not isinstance(lane.get("id"), str) or not lane["id"]:
            raise ValueError("canonical lane registry is invalid")
        if lane["id"] in lane_ids:
            raise ValueError("canonical lane registry contains duplicates")
        lane_ids.add(lane["id"])
        for field in single_fields:
            if field in lane:
                register_task(lane[field], lane["id"])
        for field in list_fields:
            if field not in lane:
                continue
            if not isinstance(lane[field], list):
                raise ValueError("canonical task record list is invalid")
            for item in lane[field]:
                register_task(item, lane["id"], allow_wrapper=True)
    return lane_tasks, lane_ids


def scope_registry(canonical: dict[str, Any], tasks: dict[str, Any]) -> tuple[dict[str, set[str]], set[str], dict[str, Any]]:
    """Resolve task/lane/program identities only from accepted canonical state."""
    lane_tasks, lane_ids = canonical_task_registry(canonical)
    canonical_task_lanes = {key: set(value) for key, value in lane_tasks.items()}
    for task_id, item in tasks.items():
        if not isinstance(item, dict) or not isinstance(item.get("lane"), str) or item["lane"] not in lane_ids:
            raise ValueError("program task lane is absent from the canonical lane registry")
        actual_lanes = canonical_task_lanes.get(task_id)
        if actual_lanes and actual_lanes != {item["lane"]}:
            raise ValueError("program task lane conflicts with the canonical task registry")
        lane_tasks.setdefault(task_id, set()).add(item["lane"])
    authorizations = canonical.get("program_authorizations")
    if not isinstance(authorizations, list):
        raise ValueError("canonical program registry is invalid")
    all_programs = {
        p.get("id"): p for p in authorizations
        if isinstance(p, dict) and isinstance(p.get("id"), str) and p.get("status") == "active"
    }
    active_count = sum(1 for p in authorizations if isinstance(p, dict) and p.get("status") == "active")
    if len(all_programs) != active_count:
        raise ValueError("canonical active program registry is invalid or duplicated")
    for other in all_programs.values():
        graph = other.get("tasks")
        if isinstance(graph, dict):
            for task_id, item in graph.items():
                if isinstance(item, dict) and isinstance(item.get("lane"), str) and item["lane"] in lane_ids:
                    actual_lanes = lane_tasks.get(task_id)
                    if actual_lanes and actual_lanes != {item["lane"]}:
                        raise ValueError("program task lane conflicts with the canonical task registry or another program")
                    lane_tasks.setdefault(task_id, set()).add(item["lane"])
    return lane_tasks, lane_ids, all_programs


def scoped_blocker(
    blocker: Any, registry: tuple[dict[str, set[str]], set[str], dict[str, Any]],
    program_id: str, tasks: dict[str, Any], relevant_tasks: set[str]
) -> tuple[str, bool]:
    if not isinstance(blocker, dict):
        raise ValueError("unknown blocker")
    kind = "execution_blocker" if blocker.get("kind") is None else blocker.get("kind")
    if kind not in ("execution_blocker", "acceptance_blocker", "deployment_blocker"):
        raise ValueError("unknown blocker kind")
    task_id, scoped_program, scoped_lane = blocker.get("task_id"), blocker.get("program_id"), blocker.get("lane")
    if any(value is not None and not isinstance(value, str) for value in (task_id, scoped_program, scoped_lane)):
        raise ValueError("blocker scope is invalid")
    lane_tasks, lane_ids, all_programs = registry
    if task_id is not None and task_id not in lane_tasks:
        raise ValueError("blocker task scope is unknown")
    if scoped_program is not None and scoped_program not in all_programs:
        raise ValueError("blocker program scope is unknown")
    if scoped_lane is not None and scoped_lane not in lane_ids:
        raise ValueError("blocker lane scope is unknown")
    if task_id is not None and scoped_lane is not None and scoped_lane not in lane_tasks[task_id]:
        raise ValueError("blocker task and lane scopes disagree")
    if task_id is not None and scoped_program is not None:
        scoped_tasks = all_programs[scoped_program].get("tasks")
        if not isinstance(scoped_tasks, dict) or task_id not in scoped_tasks:
            raise ValueError("blocker task and program scopes disagree")
    relevant_lanes = {tasks[key]["lane"] for key in relevant_tasks}
    applicable = (
        (task_id is None or task_id in relevant_tasks)
        and (scoped_program is None or scoped_program == program_id)
        and (scoped_lane is None or scoped_lane in relevant_lanes or task_id in relevant_tasks)
    )
    return kind, applicable


def execution_blocker_blocks(blocker: dict[str, Any], action: str) -> bool:
    """Legacy/unknown restrictions fail closed; known actions remain scoped."""
    if blocker.get("kind") is None:
        return True
    if blocker.get("kind") != "execution_blocker":
        raise ValueError("unknown execution blocker kind")
    if action not in ACTION_BLOCK_ALIASES:
        raise ValueError("unknown execution action")
    blocks = blocker.get("blocks")
    if not isinstance(blocks, list) or not blocks:
        return True
    listed = _strings(blocks, "blocker.blocks")
    if not set(listed) <= KNOWN_EXECUTION_BLOCKS:
        raise ValueError("applicable execution blocker has unknown action scope")
    return bool(ACTION_BLOCK_ALIASES[action].intersection(listed))


def authorize_transition(
    canonical: Any,
    program_id: str,
    target_task: str,
    action: str,
    *,
    repository: str,
    owner: str,
    owner_comment: Any,
    planned_paths: list[str] | None = None,
    other_owner_comments: dict[str, Any] | None = None,
) -> None:
    """Validate a proposed continuation, raising ValueError on any uncertainty.

    ``canonical`` must be the accepted, fresh origin/main state; this pure
    function does not establish its provenance. Dependencies and blockers are
    read only from that same state. An authorization does not itself select a
    task or waive exact-SHA CI, independent review, or branch protection.
    """
    if not isinstance(canonical, dict):
        raise ValueError("canonical state is unavailable")
    if not PROGRAM_ID.fullmatch(program_id or "") or not TASK_ID.fullmatch(target_task or ""):
        raise ValueError("invalid program or task ID")
    if action in RESERVED_ACTIONS or action not in ALLOWED_ACTIONS:
        raise ValueError("action requires a separate authorization")
    authorizations = canonical.get("program_authorizations")
    if not isinstance(authorizations, list):
        raise ValueError("no canonical program authorizations")
    matches = [p for p in authorizations if isinstance(p, dict) and p.get("id") == program_id]
    if len(matches) != 1 or matches[0].get("status") != "active":
        raise ValueError("program authorization is absent, ambiguous, or inactive")
    program = matches[0]
    if not isinstance(program.get("goal"), str) or not program["goal"].strip():
        raise ValueError("program goal is required")
    actions = _strings(program.get("allowed_actions"), "allowed_actions")
    if not actions or not set(actions) <= ALLOWED_ACTIONS or action not in actions:
        raise ValueError("action is outside the owner-approved program")
    excluded = _strings(program.get("excluded_task_ids"), "excluded_task_ids")
    if any(not TASK_ID.fullmatch(item) for item in excluded):
        raise ValueError("invalid excluded task ID")
    tasks = program.get("tasks")
    if not isinstance(tasks, dict) or not tasks:
        raise ValueError("explicit owner-approved task graph is required")
    if any(not isinstance(key, str) or not TASK_ID.fullmatch(key) for key in tasks):
        raise ValueError("invalid allowed task ID")
    if set(tasks) & set(excluded) or target_task in excluded or target_task not in tasks:
        raise ValueError("task is outside program bounds or explicitly excluded")
    check_owner_evidence(program, repository, owner, owner_comment)
    for other in authorizations:
        if not isinstance(other, dict) or other.get("status") not in ("active", "revoked"):
            raise ValueError("canonical program registry contains an invalid authorization")
        if other.get("status") == "active" and other is not program:
            other_id = other.get("id")
            if not isinstance(other_id, str):
                raise ValueError("canonical program authorization has no ID")
            check_owner_evidence(other, repository, owner, (other_owner_comments or {}).get(other_id))

    graph: dict[str, list[str]] = {}
    for key, item in tasks.items():
        if not isinstance(item, dict) or set(item) != {
            "lane", "issue", "depends_on", "allowed_paths", "required_checks",
            "resolves_blockers", "reopen_requires", "reviewer_logins",
        }:
            raise ValueError("each program task must declare its issue, lane, dependencies, paths, checks and recovery bounds")
        if not isinstance(item["lane"], str) or not re.fullmatch(r"[a-z][a-z0-9-]*", item["lane"]):
            raise ValueError("each program task must have a valid lane")
        if not isinstance(item["issue"], int) or isinstance(item["issue"], bool) or item["issue"] <= 0:
            raise ValueError("each program task must have a positive issue number")
        deps = _strings(item["depends_on"], f"{key}.depends_on")
        paths = _strings(item["allowed_paths"], f"{key}.allowed_paths")
        required = _strings(item["required_checks"], f"{key}.required_checks")
        reopen = _strings(item["reopen_requires"], f"{key}.reopen_requires")
        reviewers = _strings(item["reviewer_logins"], f"{key}.reviewer_logins")
        if (
            not reviewers or any(not GITHUB_LOGIN.fullmatch(login) for login in reviewers)
            or len({login.casefold() for login in reviewers}) != len(reviewers)
        ):
            raise ValueError("each task requires explicit trusted independent reviewer identities")
        blocker_resolution_bounds(item["resolves_blockers"])
        if REPOSITORY_REQUIRED_CHECK not in required:
            raise ValueError("each task must retain the repository required check")
        for path in paths:
            _scope_path(path, pattern=True)
        if key in deps or any(dep not in tasks for dep in deps):
            raise ValueError("dependency is unknown or self-referential")
        if key in reopen or any(dep not in tasks for dep in reopen):
            raise ValueError("reopen dependency is unknown or self-referential")
        graph[key] = deps
    if action in MUTATING_ACTIONS:
        if not planned_paths:
            raise ValueError("mutating action requires an exact planned path list")
        paths = _strings(planned_paths, "planned_paths")
        if action == "select_task" and paths != ["docs/execution/current.yaml"]:
            raise ValueError("task selection must change only docs/execution/current.yaml")
        allowed = tasks[target_task]["allowed_paths"]
        for path in paths:
            path = _scope_path(path, pattern=False)
            if not any(
                path == scope or (scope.endswith("/**") and path.startswith(scope[:-2]))
                for scope in allowed
            ):
                raise ValueError(f"planned path is outside owner-approved task bounds: {path}")
    visiting: set[str] = set()
    visited: set[str] = set()

    for key in graph:
        stack = [(key, False)]
        while stack:
            current, expanded = stack.pop()
            if expanded:
                visiting.remove(current)
                visited.add(current)
            elif current in visiting:
                raise ValueError("program dependency graph has a cycle")
            elif current not in visited:
                visiting.add(current)
                stack.append((current, True))
                stack.extend((dep, False) for dep in reversed(graph[current]))

    progress = canonical.get("program_progress")
    if not isinstance(progress, dict) or not isinstance(progress.get(program_id), dict):
        raise ValueError("canonical program progress is unavailable")
    progress = progress[program_id]
    if set(progress) != set(tasks):
        raise ValueError("canonical progress must cover the exact approved task graph")
    for key, item in progress.items():
        if not isinstance(item, dict) or item.get("status") not in STATUSES:
            raise ValueError(f"{key}: invalid or missing canonical status")
        if item["status"] == "accepted":
            sha = item.get("candidate_sha")
            if not isinstance(sha, str) or not SHA.fullmatch(sha):
                raise ValueError(f"{key}: accepted dependency requires exact candidate SHA")
            if not isinstance(item.get("evidence_url"), str) or not item["evidence_url"].startswith(
                f"https://github.com/{repository}/"
            ):
                raise ValueError(f"{key}: accepted dependency requires repository evidence")
    if progress[target_task]["status"] not in ("pending", "in_progress"):
        raise ValueError("target task is blocked, deferred, or already accepted")
    ancestors: set[str] = set()
    pending = list(graph[target_task])
    while pending:
        dep = pending.pop()
        if dep not in ancestors:
            ancestors.add(dep)
            pending.extend(graph[dep])
    for dep in ancestors:
        if progress[dep]["status"] != "accepted":
            raise ValueError(f"dependency {dep} is not accepted")

    blockers = canonical.get("blocking")
    if not isinstance(blockers, list):
        raise ValueError("canonical blockers are unavailable")
    registry = scope_registry(canonical, tasks)
    for blocker in blockers:
        kind, applicable = scoped_blocker(blocker, registry, program_id, tasks, {target_task} | ancestors)
        if not applicable:
            continue
        if kind == "execution_blocker" and execution_blocker_blocks(blocker, action):
            raise ValueError("an applicable execution blocker prevents transition")
        if kind == "execution_blocker":
            continue
        blocked_actions = _strings(blocker.get("blocks"), "blocker.blocks")
        if not blocked_actions:
            raise ValueError("blocker.blocks must not be empty")
        aliases = {action}
        if action == "source_integration":
            aliases.add("integration")
        if aliases.intersection(blocked_actions):
            raise ValueError("an applicable acceptance or deployment blocker prevents action")


def _run(root: Path, args: list[str]) -> str:
    reject_unsafe_git_environment()
    try:
        completed = subprocess.run(
            args, cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=30, check=False
        )
    except (OSError, UnicodeError, subprocess.SubprocessError) as exc:
        raise ValueError(f"cannot verify {args[0]}: {exc}") from exc
    if completed.returncode:
        raise ValueError(f"cannot verify {args[0]}: {completed.stderr.strip()}")
    return completed.stdout.strip()


def _git_paths(root: Path, args: list[str]) -> set[str]:
    """Read NUL-separated Git paths without trimming or interpreting renames."""
    reject_unsafe_git_environment()
    try:
        result = subprocess.run(
            ["git", *args], cwd=root, capture_output=True, timeout=30, check=False
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError(f"cannot inspect actual Git diff: {exc}") from exc
    if result.returncode:
        raise ValueError("cannot inspect actual Git diff")
    raw = result.stdout
    if not raw:
        return set()
    if not raw.endswith(b"\0"):
        raise ValueError("actual Git path list is incomplete")
    try:
        paths = [item.decode("utf-8", errors="strict") for item in raw[:-1].split(b"\0")]
    except UnicodeError as exc:
        raise ValueError("actual Git diff contains undecodable paths") from exc
    if any(not path for path in paths):
        raise ValueError("actual Git path list is malformed")
    return set(paths)


def candidate_diff_paths(root: Path, base_sha: str) -> set[str]:
    """Union the real commit, index, worktree and non-ignored untracked paths."""
    if not SHA.fullmatch(base_sha or ""):
        raise ValueError("candidate diff requires an exact base SHA")
    paths = _git_paths(root, ["diff", "--no-renames", "--name-only", "-z", base_sha])
    paths |= _git_paths(root, ["diff", "--cached", "--no-renames", "--name-only", "-z", base_sha])
    paths |= _git_paths(root, ["diff", "--no-renames", "--name-only", "-z", base_sha, "HEAD"])
    paths |= _git_paths(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    return paths


def candidate_commit_diff_paths(root: Path, base_sha: str, head_sha: str) -> set[str]:
    """Read only the committed candidate diff between two exact commits."""
    if not SHA.fullmatch(base_sha or "") or not SHA.fullmatch(head_sha or ""):
        raise ValueError("candidate commit diff requires exact base and head SHAs")
    return _git_paths(root, ["diff", "--no-renames", "--name-only", "-z", base_sha, head_sha])


def merge_base(root: Path, main_sha: str, head: str = "HEAD") -> str:
    """Pin the candidate diff to the fork point, not the moving main tip."""
    if not SHA.fullmatch(main_sha or ""):
        raise ValueError("merge base requires an exact main SHA")
    base = _run(root, ["git", "merge-base", main_sha, head])
    if not SHA.fullmatch(base):
        raise ValueError("candidate has no exact merge base with main")
    return base


def state_base_is_current(root: Path, main_sha: str, merge_base_sha: str) -> bool:
    """A state transition must start from the exact state accepted on current main."""
    current = _run(root, ["git", "show", f"{main_sha}:{STATE_PATH}"])
    forked = _run(root, ["git", "show", f"{merge_base_sha}:{STATE_PATH}"])
    return current == forked


def verify_selection_diff(root: Path, base_sha: str) -> None:
    """A canonical selection PR must contain no other tracked or untracked path."""
    paths = candidate_diff_paths(root, base_sha)
    if paths != {STATE_PATH}:
        raise ValueError(f"actual selection diff must contain only {STATE_PATH}")


def verify_program_candidate_diff(
    root: Path, base_sha: str, base: dict[str, Any], candidate: dict[str, Any],
    *, paths: set[str] | None = None,
) -> bool:
    """Keep state transitions isolated and source diffs inside the selected plan.

    Returns whether this candidate carries a canonical state transition. The diff
    base must be the fixed merge base so unrelated movement of main cannot turn an
    unchanged control state into a phantom transition.
    """
    paths = candidate_diff_paths(root, base_sha) if paths is None else set(paths)
    state_changed = STATE_PATH in paths
    if state_changed:
        if paths != {STATE_PATH}:
            raise ValueError(
                f"canonical state transition must contain only {STATE_PATH}; "
                "the authorization mechanism cannot change in the same transition"
            )
        return True
    if candidate.get("schema_version") != "2.0.0":
        return False  # An unchanged legacy selection retains its existing gate.
    selected = candidate.get("task")
    if not isinstance(selected, dict):
        raise ValueError("canonical program selection is missing")
    action = selected.get("selection_action")
    if action not in MUTATING_ACTIONS:
        if paths:
            raise ValueError("read/test selection cannot carry a source mutation")
        return False
    planned = set(_strings(selected.get("planned_paths"), "planned_paths"))
    if not paths <= planned:
        raise ValueError("actual implementation diff exceeds the canonical planned paths")
    return False


def verify_program_owner(root: Path, program: dict[str, Any]) -> dict[str, Any]:
    """Verify that GitHub's repository owner approved the exact signed bounds."""
    evidence = program.get("owner_evidence")
    url = evidence.get("url") if isinstance(evidence, dict) else None
    match = OWNER_COMMENT.fullmatch(url) if isinstance(url, str) else None
    if not match or "/".join(match.group(1, 2)) != REPOSITORY:
        raise ValueError("invalid canonical owner evidence URL")
    try:
        repository = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}"]))
        comment = json.loads(
            _run(root, ["gh", "api", f"repos/{REPOSITORY}/issues/comments/{match.group(4)}"])
        )
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError("GitHub owner evidence is unreadable") from exc
    if not isinstance(repository, dict):
        raise ValueError("GitHub repository owner evidence is unreadable")
    owner_data = repository.get("owner")
    owner = owner_data.get("login") if isinstance(owner_data, dict) else None
    if repository.get("full_name") != REPOSITORY or owner != REPOSITORY.split("/")[0]:
        raise ValueError("GitHub repository owner identity mismatch")
    check_owner_evidence(program, REPOSITORY, owner, comment)
    return comment


def authorize_from_state(
    root: Path, canonical: dict[str, Any], main_sha: str, program_id: str, target_task: str,
    action: str, *, planned_paths: list[str] | None = None,
) -> dict[str, str]:
    """Authorize against an accepted exact main commit, verified by trusted code.

    The caller must have established that ``main_sha`` is the accepted base (for
    example the base commit of a pull request taken from the GitHub event and
    confirmed to be on ``origin/main``). This function never reads the candidate
    checkout as authority: ``canonical`` and the owner evidence are the only
    inputs to the pure transition check.
    """
    if not SHA.fullmatch(main_sha or "") or not isinstance(canonical, dict):
        raise ValueError("accepted main state or exact SHA is unavailable")
    programs = canonical.get("program_authorizations")
    if not isinstance(programs, list):
        raise ValueError("no canonical program authorizations")
    matches = [p for p in programs if isinstance(p, dict) and p.get("id") == program_id]
    if len(matches) != 1:
        raise ValueError("program authorization is absent or ambiguous")
    comment = verify_program_owner(root, matches[0])
    other_comments: dict[str, Any] = {}
    for other in programs:
        if isinstance(other, dict) and other is not matches[0] and other.get("status") == "active":
            other_id = other.get("id")
            if not isinstance(other_id, str) or not PROGRAM_ID.fullmatch(other_id):
                raise ValueError("canonical program authorization has an invalid ID")
            other_comments[other_id] = verify_program_owner(root, other)
    authorize_transition(
        canonical, program_id, target_task, action,
        repository=REPOSITORY, owner=REPOSITORY.split("/")[0], owner_comment=comment,
        planned_paths=planned_paths, other_owner_comments=other_comments,
    )
    return {"main_sha": main_sha}


def verify_trusted_workflow(root: Path, base_sha: str) -> None:
    """Require the base revision to expose a base-branch pull_request_target judge."""
    if not SHA.fullmatch(base_sha or ""):
        raise ValueError("trusted workflow requires an exact base SHA")
    try:
        document = yaml.safe_load(_run(root, ["git", "show", f"{base_sha}:{TRUSTED_AUTHORIZATION_WORKFLOW}"]))
    except yaml.YAMLError as exc:
        raise ValueError("trusted authorization workflow is invalid YAML") from exc
    if not isinstance(document, dict):
        raise ValueError("trusted authorization workflow is missing")
    triggers = document.get("on", document.get(True))
    if not isinstance(triggers, dict) or "pull_request_target" not in triggers:
        raise ValueError("trusted authorization must run from the base branch via pull_request_target")
    jobs = document.get("jobs")
    job = jobs.get("trusted-authorization") if isinstance(jobs, dict) else None
    steps = job.get("steps") if isinstance(job, dict) else None
    if not isinstance(steps, list):
        raise ValueError("trusted authorization job is missing")
    commands = [str(step.get("run") or "") for step in steps if isinstance(step, dict)]
    if not any("trusted/tools/program_authorization.py" in command for command in commands):
        raise ValueError("trusted authorization must execute the trusted validator")
    if any("candidate/tools" in command for command in commands):
        raise ValueError("trusted authorization must not execute candidate code")


def review_attestation(program: dict[str, Any], task_id: str, sha: str) -> dict[str, Any]:
    return {
        "program_id": program["id"],
        "task_id": task_id,
        "issue": program["tasks"][task_id]["issue"],
        "contract_sha256": contract_digest(program),
        "head_sha": sha,
        "decision": "APPROVED",
    }


def verify_exact_checks(
    task_id: str, sha: str, checks: Any, required_checks: list[str]
) -> list[str]:
    """Require the trusted contract's checks; report, but do not invent, others.

    ``required_checks`` comes from the owner-approved task contract, never from
    the candidate. A failing check that the contract does not require belongs to
    another module or diagnostic lane: it is returned as a visible diagnostic,
    while every required check must be an exact-SHA, completed success. ``ASA /
    required`` additionally has to come from the repository protection app.
    """
    if not isinstance(checks, dict) or not isinstance(checks.get("check_runs"), list):
        raise ValueError(f"{task_id}: exact-SHA check runs are unavailable")
    runs = checks["check_runs"]
    if not isinstance(checks.get("total_count"), int) or checks["total_count"] > len(runs):
        raise ValueError(f"{task_id}: check-run response is incomplete")
    required = _strings(required_checks, f"{task_id}.required_checks")
    latest: dict[str, dict[str, Any]] = {}
    for run in runs:
        if not isinstance(run, dict) or not isinstance(run.get("name"), str):
            raise ValueError(f"{task_id}: check-run record is invalid")
        if run.get("head_sha") != sha:
            raise ValueError(f"{task_id}: check-run evidence is not for the exact SHA")
        name = run["name"]
        order = (run.get("started_at") or "", run.get("id") or 0)
        previous = latest.get(name)
        if previous is None or order > (previous.get("started_at") or "", previous.get("id") or 0):
            latest[name] = run
    for name in required:
        check = latest.get(name)
        if check is None or check.get("status") != "completed" or check.get("conclusion") != "success":
            raise ValueError(f"{task_id}: required exact-SHA check is not successful: {name}")
        if name == REPOSITORY_REQUIRED_CHECK and (check.get("app") or {}).get("id") != 15368:
            # Only the repository-protection check must come from the protection
            # app; other signed required checks may belong to any GitHub App.
            raise ValueError(f"{task_id}: required exact-SHA check is not successful: {name}")
    diagnostics: list[str] = []
    for name, run in latest.items():
        if name in required:
            continue
        conclusion = run.get("conclusion")
        if run.get("status") != "completed" or conclusion not in ("success", "skipped", "neutral"):
            diagnostics.append(f"{task_id}: non-required check {name!r} is {run.get('status')}/{conclusion}")
    return diagnostics


def verify_trusted_authorization_run(root: Path, pull_number: str, sha: str) -> None:
    """Require the base-branch trusted workflow to have judged this exact head.

    The workflow file is read from the base branch under ``pull_request_target``,
    so the candidate cannot redefine the judge. A bare issue comment or a
    candidate-side workflow run is not evidence.
    """
    try:
        runs = json.loads(_run(root, [
            "gh", "api",
            f"repos/{REPOSITORY}/actions/workflows/program-authorization.yml/runs"
            "?event=pull_request_target&per_page=100",
        ]))
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError("trusted authorization evidence is unreadable") from exc
    items = runs.get("workflow_runs") if isinstance(runs, dict) else None
    total = runs.get("total_count") if isinstance(runs, dict) else None
    if not isinstance(items, list) or not isinstance(total, int) or total != len(items):
        raise ValueError("trusted authorization evidence is incomplete")
    for run in items:
        if not isinstance(run, dict) or run.get("event") != "pull_request_target":
            continue
        if run.get("path") not in (
            TRUSTED_AUTHORIZATION_WORKFLOW, "/" + TRUSTED_AUTHORIZATION_WORKFLOW,
        ):
            continue
        pulls = run.get("pull_requests")
        if not isinstance(pulls, list):
            continue
        bound = any(
            isinstance(pr, dict) and pr.get("number") == int(pull_number)
            and (pr.get("head") or {}).get("sha") == sha
            for pr in pulls
        )
        if bound and run.get("status") == "completed" and run.get("conclusion") == "success":
            return
    raise ValueError(
        "trusted base-branch authorization did not succeed for the exact PR head"
    )


def verify_accepted_dependency(
    root: Path, main_sha: str, task_id: str, evidence: dict[str, Any], program: dict[str, Any]
) -> None:
    """Verify a dependency's actual merged source, checks and independent review."""
    match = PULL_URL.fullmatch(evidence.get("evidence_url", ""))
    sha = evidence.get("candidate_sha")
    if not match or not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise ValueError(f"{task_id}: accepted dependency requires an exact merged PR and SHA")
    task = (program.get("tasks") or {}).get(task_id)
    if not isinstance(task, dict):
        raise ValueError(f"{task_id}: accepted task is outside the signed program")
    issue = task.get("issue")
    if not isinstance(issue, int) or isinstance(issue, bool) or issue <= 0:
        raise ValueError(f"{task_id}: signed task issue is missing")
    required_checks = _strings(task.get("required_checks"), f"{task_id}.required_checks")
    allowed_paths = _strings(task.get("allowed_paths"), f"{task_id}.allowed_paths")
    reviewers = _strings(task.get("reviewer_logins"), f"{task_id}.reviewer_logins")
    if (
        not reviewers or any(not GITHUB_LOGIN.fullmatch(login) for login in reviewers)
        or len({login.casefold() for login in reviewers}) != len(reviewers)
    ):
        raise ValueError(f"{task_id}: trusted reviewer identities are missing")
    trusted_reviewers = {login.casefold() for login in reviewers}
    if REPOSITORY_REQUIRED_CHECK not in required_checks:
        raise ValueError(f"{task_id}: repository required check is missing")
    number = match.group(1)
    try:
        pull = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/pulls/{number}"]))
        issue_record = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/issues/{issue}"]))
        commits = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/pulls/{number}/commits?per_page=100"]))
        files = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/pulls/{number}/files?per_page=100"]))
        checks = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/commits/{sha}/check-runs?per_page=100"]))
        reviews = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/pulls/{number}/reviews?per_page=100"]))
        comments = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/issues/{number}/comments?per_page=100"]))
        thread_query = (
            "query($owner:String!,$name:String!,$number:Int!){"
            "repository(owner:$owner,name:$name){pullRequest(number:$number){"
            "reviewThreads(first:100){totalCount nodes{isResolved}}}}}"
        )
        thread_data = json.loads(_run(root, [
            "gh", "api", "graphql", "-f", f"query={thread_query}",
            "-f", "owner=spikeal8-maker", "-f", "name=asa-lab", "-F", f"number={number}",
        ]))
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError(f"{task_id}: dependency evidence is unreadable") from exc
    if (
        not isinstance(pull, dict) or not pull.get("merged_at")
        or (pull.get("base") or {}).get("ref") != "main"
        or not SHA.fullmatch(str((pull.get("base") or {}).get("sha") or ""))
        or (pull.get("head") or {}).get("sha") != sha
        or not SHA.fullmatch(str(pull.get("merge_commit_sha") or ""))
    ):
        raise ValueError(f"{task_id}: dependency is not merged on main at the exact reviewed SHA")
    if not isinstance(issue_record, dict) or issue_record.get("number") != issue or "pull_request" in issue_record:
        raise ValueError(f"{task_id}: signed task issue is unavailable or is not an issue")
    try:
        threads = thread_data["data"]["repository"]["pullRequest"]["reviewThreads"]
        nodes = threads["nodes"]
        total = threads["totalCount"]
    except (TypeError, KeyError):
        raise ValueError(f"{task_id}: review thread evidence is unavailable") from None
    if not isinstance(nodes, list) or not isinstance(total, int) or total != len(nodes):
        raise ValueError(f"{task_id}: review thread evidence is incomplete")
    if any(not isinstance(node, dict) or node.get("isResolved") is not True for node in nodes):
        raise ValueError(f"{task_id}: unresolved review thread blocks acceptance")
    if not re.search(rf"(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#{issue}\b", str(pull.get("body") or "")):
        raise ValueError(f"{task_id}: merged PR does not identify the signed task issue")
    if (
        not isinstance(files, list) or not files or len(files) >= 100
        or pull.get("changed_files") != len(files)
    ):
        raise ValueError(f"{task_id}: merged PR file list is missing or incomplete")
    changed_paths: set[str] = set()
    for file in files:
        if not isinstance(file, dict) or not isinstance(file.get("filename"), str):
            raise ValueError(f"{task_id}: merged PR file entry is invalid")
        paths = [file["filename"]]
        if file.get("status") == "renamed":
            if not isinstance(file.get("previous_filename"), str):
                raise ValueError(f"{task_id}: renamed PR file has no previous path")
            paths.append(file["previous_filename"])
        for path in paths:
            path = _scope_path(path, pattern=False)
            changed_paths.add(path)
            if not any(path == scope or (scope.endswith("/**") and path.startswith(scope[:-2])) for scope in allowed_paths):
                raise ValueError(f"{task_id}: merged PR changes a path outside signed task bounds: {path}")
    base_sha = pull["base"]["sha"]
    merge_sha = pull["merge_commit_sha"]
    parents = _run(root, ["git", "rev-list", "--parents", "-n", "1", merge_sha]).split()
    if parents != [merge_sha, base_sha, sha]:
        raise ValueError(f"{task_id}: integrated merge parents do not match the reviewed PR base and head")
    _run(root, ["git", "merge-base", "--is-ancestor", base_sha, sha])
    _run(root, ["git", "merge-base", "--is-ancestor", sha, merge_sha])
    _run(root, ["git", "merge-base", "--is-ancestor", merge_sha, main_sha])
    actual_paths = _git_paths(root, ["diff", "--no-renames", "--name-only", "-z", base_sha, sha])
    if actual_paths != changed_paths:
        raise ValueError(f"{task_id}: GitHub PR file list differs from the actual source diff")
    integrated_paths = _git_paths(root, ["diff", "--no-renames", "--name-only", "-z", base_sha, merge_sha])
    if integrated_paths != changed_paths:
        raise ValueError(f"{task_id}: integrated merge changes paths outside the reviewed PR")
    try:
        _run(root, ["git", "diff", "--quiet", "--no-ext-diff", sha, merge_sha, "--", *sorted(changed_paths)])
    except ValueError as exc:
        raise ValueError(f"{task_id}: reviewed task source differs from the integrated merge") from exc
    diagnostics = verify_exact_checks(task_id, sha, checks, required_checks)
    for message in diagnostics:
        print(f"CHECK_DIAGNOSTIC: {message}", file=sys.stderr)
    try:
        merge_checks = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/commits/{merge_sha}/check-runs?per_page=100"]))
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError(f"{task_id}: integrated merge checks are unreadable") from exc
    for message in verify_exact_checks(task_id, merge_sha, merge_checks, [REPOSITORY_REQUIRED_CHECK]):
        print(f"CHECK_DIAGNOSTIC: {message}", file=sys.stderr)
    if (
        not isinstance(reviews, list) or not isinstance(comments, list)
        or not isinstance(commits, list) or not commits
        or len(reviews) >= 100 or len(comments) >= 100 or len(commits) >= 100
    ):
        raise ValueError(f"{task_id}: independent review evidence is unavailable or incomplete")
    pull_author = (pull.get("user") or {}).get("login")
    if not isinstance(pull_author, str) or not pull_author:
        raise ValueError(f"{task_id}: PR author identity is unavailable")
    authors = {pull_author.casefold()}
    for commit in commits:
        author = (commit.get("author") or {}).get("login") if isinstance(commit, dict) else None
        committer = (commit.get("committer") or {}).get("login") if isinstance(commit, dict) else None
        if not isinstance(author, str) or not author or not isinstance(committer, str) or not committer:
            raise ValueError(f"{task_id}: commit author or committer identity is unavailable")
        authors.add(author.casefold())
        authors.add(committer.casefold())
    latest_reviews: dict[str, dict[str, Any]] = {}
    for review in reviews:
        user = review.get("user") if isinstance(review, dict) else None
        if not isinstance(user, dict) or not isinstance(user.get("login"), str):
            raise ValueError(f"{task_id}: review author identity is unavailable")
        latest_reviews[user["login"].casefold()] = review
    if any(
        review.get("state") == "CHANGES_REQUESTED" and review.get("commit_id") == sha
        for review in latest_reviews.values()
    ):
        raise ValueError(f"{task_id}: exact-SHA review still requests changes")
    approved = False
    for login, review in latest_reviews.items():
        if login not in trusted_reviewers or login in authors or review.get("state") != "APPROVED" or review.get("commit_id") != sha:
            continue
        marker = re.search(r"<!-- asa-program-review:v1 (\{[^\n]*\}) -->", str(review.get("body") or ""))
        try:
            attestation = json.loads(marker.group(1)) if marker else None
        except json.JSONDecodeError:
            attestation = None
        if attestation == review_attestation(program, task_id, sha):
            approved = True
            break
    if not approved:
        raise ValueError(f"{task_id}: independent exact-SHA review is unavailable")
    verify_trusted_authorization_run(root, number, sha)


def authorize_from_origin_main(
    root: Path, program_id: str, target_task: str, action: str, *, require_selected: bool = False,
    planned_paths: list[str] | None = None,
) -> dict[str, str]:
    """Use only freshly verified canonical main and GitHub's owner identity."""
    root = root.resolve()
    remote_url = _run(root, ["git", "remote", "get-url", "origin"])
    if remote_url not in (
        f"https://github.com/{REPOSITORY}",
        f"https://github.com/{REPOSITORY}.git",
        f"git@github.com:{REPOSITORY}.git",
    ):
        raise ValueError("origin does not identify the canonical ASA Lab repository")
    main_sha = _run(root, ["git", "rev-parse", "refs/remotes/origin/main"])
    if not SHA.fullmatch(main_sha):
        raise ValueError("origin/main does not identify an exact commit")
    advertised = _run(root, ["git", "ls-remote", "--exit-code", "origin", "refs/heads/main"]).split()
    if len(advertised) != 2 or advertised != [main_sha, "refs/heads/main"]:
        raise ValueError("origin/main is stale or the remote main is unavailable")
    raw = _run(root, ["git", "show", f"{main_sha}:docs/execution/current.yaml"])
    try:
        canonical = yaml.safe_load(raw)
    except yaml.YAMLError as exc:
        raise ValueError("canonical execution state is invalid YAML") from exc
    if not isinstance(canonical, dict):
        raise ValueError("canonical execution state is not a mapping")
    if require_selected:
        selected = canonical.get("task")
        if (
            canonical.get("schema_version") != "2.0.0"
            or not isinstance(selected, dict)
            or selected.get("selection_type") != "program_continuation"
            or selected.get("program_authorization_id") != program_id
            or selected.get("id") != target_task
        ):
            raise ValueError("the exact program task has not been selected on canonical main")
        if selected.get("status") not in ("ready", "in_progress", "in_review"):
            raise ValueError("the canonical program task is blocked or not active")
        if selected.get("status") == "in_review" and action in ("implement", "bounded_repair"):
            raise ValueError("return the task to in_progress before changing reviewed work")
        selected_action = selected.get("selection_action")
        if selected_action != action:
            raise ValueError("requested action differs from the canonical task selection")
        selected_paths = selected.get("planned_paths", [])
        requested_paths = [] if planned_paths is None else planned_paths
        _strings(selected_paths, "canonical planned_paths")
        _strings(requested_paths, "requested planned_paths")
        if sorted(_scope_path(path, pattern=False) for path in selected_paths) != sorted(
            _scope_path(path, pattern=False) for path in requested_paths
        ):
            raise ValueError("requested paths differ from the canonical task selection")
    programs = canonical.get("program_authorizations")
    if not isinstance(programs, list):
        raise ValueError("no canonical program authorizations")
    matches = [p for p in programs if isinstance(p, dict) and p.get("id") == program_id]
    if len(matches) != 1:
        raise ValueError("program authorization is absent or ambiguous")
    comment = verify_program_owner(root, matches[0])
    other_comments = {}
    for other in programs:
        if isinstance(other, dict) and other is not matches[0] and other.get("status") == "active":
            other_id = other.get("id")
            if not isinstance(other_id, str) or not PROGRAM_ID.fullmatch(other_id):
                raise ValueError("canonical program authorization has an invalid ID")
            other_comments[other_id] = verify_program_owner(root, other)
    authorize_transition(
        canonical, program_id, target_task, action,
        repository=REPOSITORY, owner=REPOSITORY.split("/")[0], owner_comment=comment,
        planned_paths=planned_paths,
        other_owner_comments=other_comments,
    )
    if require_selected and action in ("implement", "bounded_repair", "source_integration"):
        selected_progress = canonical["program_progress"][program_id][target_task]
        if selected_progress.get("status") != "in_progress":
            raise ValueError("canonical program progress must be in_progress for this action")
    graph = matches[0]["tasks"]
    ancestors: set[str] = set()
    pending = list(graph[target_task]["depends_on"])
    while pending:
        dep = pending.pop()
        if dep not in ancestors:
            ancestors.add(dep)
            pending.extend(graph[dep]["depends_on"])
    for dep in sorted(ancestors):
        verify_accepted_dependency(
            root, main_sha, dep, canonical["program_progress"][program_id][dep], matches[0],
        )
    for program in programs:
        if isinstance(program, dict) and program.get("status") == "active":
            verify_program_owner(root, program)
    if _run(root, ["git", "ls-remote", "--exit-code", "origin", "refs/heads/main"]).split() != [
        main_sha, "refs/heads/main"
    ]:
        raise ValueError("remote main moved while checking program authorization")
    return {"main_sha": main_sha, "program_id": program_id, "task_id": target_task, "action": action}


def check_candidate_transition(
    base: Any, candidate: Any, *, base_sha: str, verify_owner, verify_selection, verify_progress=None
) -> None:
    """Reject self-authorization and downgrade in a proposed canonical state.

    ``base`` is the immutable accepted main snapshot. Callbacks must actually
    verify GitHub owner evidence and the source SHA, respectively.
    """
    if not isinstance(base, dict) or not isinstance(candidate, dict) or not SHA.fullmatch(base_sha or ""):
        raise ValueError("accepted main state or SHA is unavailable")
    old_version, new_version = base.get("schema_version"), candidate.get("schema_version")
    if old_version == "2.0.0" and new_version != "2.0.0":
        raise ValueError("canonical program schema cannot be downgraded")
    old_programs = base.get("program_authorizations", [])
    new_programs = candidate.get("program_authorizations", [])
    if not isinstance(old_programs, list) or not isinstance(new_programs, list):
        raise ValueError("program authorizations must be lists")
    for items in (old_programs, new_programs):
        if any(not isinstance(p, dict) or not isinstance(p.get("id"), str) for p in items):
            raise ValueError("program authorizations must have string IDs")
    old_by_id = {p.get("id"): p for p in old_programs if isinstance(p, dict)}
    new_by_id = {p.get("id"): p for p in new_programs if isinstance(p, dict)}
    if len(old_by_id) != len(old_programs) or len(new_by_id) != len(new_programs):
        raise ValueError("program authorizations are invalid or duplicated")
    if not old_by_id and not new_by_id and (base.get("closed_program_blockers") or candidate.get("closed_program_blockers")):
        raise ValueError("blocker closure evidence requires an authorized program")
    if set(old_by_id) - set(new_by_id):
        raise ValueError("program authorizations cannot be removed to bypass their bounds")
    for previous in old_by_id.values():
        if previous.get("status") == "active":
            verify_owner(previous)
    for ident, program in new_by_id.items():
        if not isinstance(ident, str) or not PROGRAM_ID.fullmatch(ident):
            raise ValueError("invalid program authorization ID")
        if program.get("status") not in ("active", "revoked"):
            raise ValueError("invalid program authorization status")
        if old_by_id.get(ident) != program:
            previous = old_by_id.get(ident)
            if previous and previous.get("status") == "revoked" and program.get("status") == "active":
                if previous.get("owner_evidence") == program.get("owner_evidence"):
                    raise ValueError("reactivation requires new owner evidence")
            verify_owner(program)
    old_registry, _ = canonical_task_registry(base)
    new_registry, _ = canonical_task_registry(candidate)
    old_pairs = {(task, lane) for task, lanes in old_registry.items() for lane in lanes}
    new_pairs = {(task, lane) for task, lanes in new_registry.items() for lane in lanes}
    for task_id, lane in old_pairs - new_pairs:
        for blocker in base.get("blocking", []):
            if (
                isinstance(blocker, dict) and blocker.get("task_id") == task_id
                and (blocker.get("lane") is None or blocker.get("lane") == lane)
            ):
                raise ValueError("canonical task registry cannot remove an open blocker scope")
    signed_pairs: set[tuple[str, str]] = set()
    for program in new_by_id.values():
        graph = program.get("tasks")
        if program.get("status") != "active" or not isinstance(graph, dict):
            continue
        for task_id, item in graph.items():
            if isinstance(task_id, str) and isinstance(item, dict) and isinstance(item.get("lane"), str):
                signed_pairs.add((task_id, item["lane"]))
    if not (new_pairs - old_pairs) <= signed_pairs:
        raise ValueError("canonical task registry additions are outside verified program bounds")
    old_progress = base.get("program_progress", {})
    new_progress = candidate.get("program_progress", {})
    if not isinstance(old_progress, dict) or not isinstance(new_progress, dict):
        raise ValueError("canonical program progress must be a mapping")
    if set(new_progress) - set(new_by_id):
        raise ValueError("program progress has no corresponding authorization")
    for ident, program in new_by_id.items():
        graph = program.get("tasks")
        progress = new_progress.get(ident)
        if not isinstance(graph, dict) or not isinstance(progress, dict) or set(graph) != set(progress):
            raise ValueError("program progress must cover the exact approved task graph")
        previous_progress = old_progress.get(ident, {})
        if not isinstance(previous_progress, dict):
            raise ValueError("previous program progress is invalid")
        for task_id, entry in progress.items():
            if not isinstance(entry, dict) or entry.get("status") not in STATUSES:
                raise ValueError("program progress status is invalid")
            previous = previous_progress.get(task_id)
            if isinstance(previous, dict) and previous.get("status") == "accepted" and previous != entry:
                raise ValueError("accepted program progress cannot change or be removed")
            if entry.get("status") == "in_progress" and (
                not isinstance(previous, dict) or previous.get("status") != "in_progress"
            ):
                selected = candidate.get("task")
                if (
                    candidate.get("schema_version") != "2.0.0" or not isinstance(selected, dict)
                    or selected.get("id") != task_id
                    or selected.get("selection_type") != "program_continuation"
                    or selected.get("program_authorization_id") != ident
                ):
                    raise ValueError("program progress cannot start a task that is not canonically selected")
                verify_owner(program)
            if isinstance(previous, dict) and (
                (previous.get("status") == "blocked" and entry.get("status") not in ("blocked", "deferred"))
                or (previous.get("status") == "deferred" and entry.get("status") != "deferred")
            ):
                item = graph.get(task_id)
                if not isinstance(item, dict):
                    raise ValueError("blocked task is absent from the approved program")
                reopen = _strings(item.get("reopen_requires"), f"{task_id}.reopen_requires")
                if not reopen or task_id in reopen or verify_progress is None:
                    raise ValueError("reopening blocked or deferred task requires approved resolution evidence")
                verify_owner(program)
                for resolver in reopen:
                    resolved = previous_progress.get(resolver)
                    if (
                        not isinstance(resolved, dict) or resolved.get("status") != "accepted"
                        or not isinstance(graph.get(resolver), dict)
                    ):
                        raise ValueError("reopening requires previously accepted resolution tasks")
                    verify_progress(resolver, resolved, program)
                base_blockers = base.get("blocking")
                if not isinstance(base_blockers, list):
                    raise ValueError("canonical blockers are unavailable")
                registry = scope_registry(base, graph)
                relevant_tasks = {task_id}
                pending_dependencies = list(_strings(item.get("depends_on"), f"{task_id}.depends_on"))
                while pending_dependencies:
                    dependency = pending_dependencies.pop()
                    if dependency not in graph:
                        raise ValueError("reopening dependency is unknown")
                    if dependency not in relevant_tasks:
                        relevant_tasks.add(dependency)
                        dependency_item = graph[dependency]
                        if not isinstance(dependency_item, dict):
                            raise ValueError("reopening dependency is invalid")
                        pending_dependencies.extend(_strings(dependency_item.get("depends_on"), f"{dependency}.depends_on"))
                for blocker in base_blockers:
                    kind, applicable = scoped_blocker(blocker, registry, ident, graph, relevant_tasks)
                    if kind == "execution_blocker" and applicable and execution_blocker_blocks(blocker, "select_task"):
                        raise ValueError("execution blocker must be closed before reopening")
            if entry.get("status") == "accepted" and entry != previous:
                item = graph.get(task_id)
                if not isinstance(item, dict) or verify_progress is None:
                    raise ValueError("accepted program progress requires verified CI and independent review")
                required_checks = _strings(item.get("required_checks"), f"{task_id}.required_checks")
                if REPOSITORY_REQUIRED_CHECK not in required_checks:
                    raise ValueError("accepted task must retain the repository required check")
                verify_progress(task_id, entry, program)
    if old_by_id or new_by_id or base.get("blocking") != candidate.get("blocking"):
        old_blockers = base.get("blocking") or []
        new_blockers = candidate.get("blocking") or []
        if not isinstance(old_blockers, list) or not isinstance(new_blockers, list):
            raise ValueError("canonical blockers must be lists")

        def blockers_by_id(entries: list[Any]) -> dict[str, dict[str, Any]]:
            if any(not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not entry["id"] for entry in entries):
                raise ValueError("canonical blocker identity is unknown")
            indexed = {entry["id"]: entry for entry in entries}
            if len(indexed) != len(entries):
                raise ValueError("canonical blocker identities must be unique")
            return indexed

        old_blocks = blockers_by_id(old_blockers)
        new_blocks = blockers_by_id(new_blockers)
        old_closed = base.get("closed_program_blockers", {})
        new_closed = candidate.get("closed_program_blockers", {})
        if not isinstance(old_closed, dict) or not isinstance(new_closed, dict):
            raise ValueError("closed program blocker evidence must be a mapping")
        if any(new_closed.get(key) != value for key, value in old_closed.items()):
            raise ValueError("accepted blocker closure evidence is immutable")
        if set(new_blocks) & set(old_closed):
            raise ValueError("a closed program blocker ID cannot be reused")
        scope_fields = ("kind", "lane", "task_id", "program_id", "blocks", "allows")
        changed = {
            key for key, blocker in old_blocks.items()
            if key not in new_blocks or any(blocker.get(field) != new_blocks[key].get(field) for field in scope_fields)
        }
        if changed & set(new_blocks):
            raise ValueError("a closed blocker ID cannot remain active; use a new ID for a new scope")
        if set(new_closed) - set(old_closed) != changed:
            raise ValueError("blocker removal or scope changes require matching closure evidence")
        for key in changed:
            closure = new_closed[key]
            if not isinstance(closure, dict) or set(closure) != {"blocker_sha256", "program_id", "resolver_task_id"}:
                raise ValueError("blocker closure evidence is invalid")
            if closure["blocker_sha256"] != blocker_digest(old_blocks[key]):
                raise ValueError("blocker closure evidence does not match the previous blocker")
            program_id = closure["program_id"]
            resolver = closure["resolver_task_id"]
            approved = old_by_id.get(program_id)
            if not isinstance(approved, dict) or approved.get("status") != "active":
                raise ValueError("blocker closure requires previously approved program bounds")
            signed_tasks = approved.get("tasks")
            task_contract = signed_tasks.get(resolver) if isinstance(signed_tasks, dict) else None
            if not isinstance(task_contract, dict) or {
                "id": key, "blocker_sha256": blocker_digest(old_blocks[key])
            } not in blocker_resolution_bounds(task_contract.get("resolves_blockers")):
                raise ValueError("blocker closure is outside signed resolver bounds")
            verify_owner(approved)
            registry = scope_registry(base, signed_tasks)
            scoped_blocker(old_blocks[key], registry, program_id, signed_tasks, {resolver})
            previously = old_progress.get(program_id)
            resolution = previously.get(resolver) if isinstance(previously, dict) else None
            if not isinstance(resolution, dict) or resolution.get("status") != "accepted" or verify_progress is None:
                raise ValueError("blocker closure requires a previously accepted resolution task")
            verify_progress(resolver, resolution, approved)
    old_task, new_task = base.get("task"), candidate.get("task")
    if not isinstance(old_task, dict) or not isinstance(new_task, dict):
        raise ValueError("canonical task selection is missing")
    old_selection = (
        old_version, old_task.get("id"), old_task.get("selection_type"),
        old_task.get("program_authorization_id"), old_task.get("selection_action"),
        old_task.get("planned_paths"),
    )
    new_selection = (
        new_version, new_task.get("id"), new_task.get("selection_type"),
        new_task.get("program_authorization_id"), new_task.get("selection_action"),
        new_task.get("planned_paths"),
    )
    has_active = any(p.get("status") == "active" for p in old_by_id.values())
    if old_selection == new_selection:
        return
    if new_version != "2.0.0":
        if has_active and old_task.get("id") != new_task.get("id"):
            raise ValueError("legacy selection cannot bypass an active program authorization")
        return
    if new_task.get("selection_type") != "program_continuation":
        raise ValueError("program selection_type is required")
    program_id = new_task.get("program_authorization_id")
    if program_id not in old_by_id or old_by_id[program_id].get("status") != "active":
        raise ValueError("program authorization must already exist on accepted main")
    if old_by_id != new_by_id or base.get("program_progress") != candidate.get("program_progress"):
        raise ValueError("program bounds and progress cannot change in the task-selection transition")
    selection_permission = verify_selection(
        program_id, new_task.get("id"), "select_task", [STATE_PATH]
    )
    if not isinstance(selection_permission, dict) or selection_permission.get("main_sha") != base_sha:
        raise ValueError("task selection permission was checked against a different main SHA")
    result = verify_selection(
        program_id, new_task.get("id"), new_task.get("selection_action"), new_task.get("planned_paths")
    )
    if not isinstance(result, dict) or result.get("main_sha") != base_sha:
        raise ValueError("program selection was checked against a different main SHA")


def verify_candidate_against_trusted_base(
    trusted_root: Path, candidate_root: Path, base_sha: str, head_sha: str, pull_number: str,
) -> dict[str, str]:
    """Judge a candidate's canonical state with the base revision's own validator.

    ``trusted_root`` is a checkout of the accepted base commit; ``candidate_root``
    is a read-only checkout of the candidate. Only the trusted checkout supplies
    code and authority. The candidate supplies its proposed ``current.yaml`` and
    its committed diff. A control-state transition is isolated to that file, so
    the candidate can never ship a weakened verifier together with a state change.
    """
    reject_unsafe_git_environment()
    if not SHA.fullmatch(base_sha or "") or not SHA.fullmatch(head_sha or ""):
        raise ValueError("trusted verification requires exact base and head SHAs")
    if _run(trusted_root, ["git", "rev-parse", "HEAD"]) != base_sha:
        raise ValueError("trusted checkout is not the exact base commit")
    if _run(candidate_root, ["git", "rev-parse", "HEAD"]) != head_sha:
        raise ValueError("candidate checkout is not the exact head commit")
    _run(trusted_root, ["git", "merge-base", "--is-ancestor", base_sha, "refs/remotes/origin/main"])
    verify_trusted_workflow(trusted_root, base_sha)
    try:
        base = yaml.safe_load(_run(trusted_root, ["git", "show", f"{base_sha}:{STATE_PATH}"]))
        candidate = yaml.safe_load(_run(candidate_root, ["git", "show", f"{head_sha}:{STATE_PATH}"]))
    except yaml.YAMLError as exc:
        raise ValueError("canonical execution state is invalid YAML") from exc
    if not isinstance(base, dict) or not isinstance(candidate, dict):
        raise ValueError("canonical execution state is not a mapping")
    # Judge only the candidate's own changes: ``base`` may have moved past the
    # fork point, and a two-dot diff would report main's commits as reversals.
    fork = merge_base(candidate_root, base_sha, head_sha)
    paths = candidate_commit_diff_paths(candidate_root, fork, head_sha)
    state_changed = verify_program_candidate_diff(candidate_root, fork, base, candidate, paths=paths)
    if not state_changed:
        return {
            "status": "NO_STATE_TRANSITION", "base_sha": base_sha, "head_sha": head_sha,
            "paths": ",".join(sorted(paths)),
        }
    if not state_base_is_current(candidate_root, base_sha, fork):
        raise ValueError(
            "control-state transition must be based on current origin/main; "
            "converge with main before proposing a new canonical state"
        )

    def verify_selection(program_id: str, task_id: str, action: str, planned: list[str]) -> dict[str, str]:
        if action == "select_task":
            verify_selection_diff(candidate_root, fork)
        return authorize_from_state(
            trusted_root, base, base_sha, program_id, task_id, action, planned_paths=planned
        )

    def verify_progress(task_id: str, entry: dict[str, Any], program: dict[str, Any]) -> None:
        verify_accepted_dependency(candidate_root, base_sha, task_id, entry, program)

    check_candidate_transition(
        base, candidate, base_sha=base_sha,
        verify_owner=lambda program: verify_program_owner(trusted_root, program),
        verify_selection=verify_selection,
        verify_progress=verify_progress,
    )
    return {
        "status": "AUTHORIZED_STATE_TRANSITION", "base_sha": base_sha, "head_sha": head_sha,
        "pull": pull_number,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program")
    parser.add_argument("--task")
    parser.add_argument("--action")
    parser.add_argument("--planned-path", action="append")
    parser.add_argument("--owner-contract", type=Path, help="print canonical JSON and owner approval marker")
    parser.add_argument("--review-contract", type=Path, help="print the exact-task independent review marker")
    parser.add_argument("--head-sha", help="exact reviewed candidate SHA")
    parser.add_argument("--verify-candidate", action="store_true", help="judge a candidate from the trusted base revision")
    parser.add_argument("--trusted-root", type=Path, help="checkout of the accepted base commit")
    parser.add_argument("--candidate-root", type=Path, help="read-only checkout of the candidate head")
    parser.add_argument("--base-sha", help="exact pull request base commit")
    parser.add_argument("--pull-number", help="pull request number bound to the evidence")
    args = parser.parse_args()
    try:
        if args.verify_candidate:
            if (
                args.owner_contract or args.review_contract or args.program or args.task
                or args.action or args.planned_path
            ):
                raise ValueError("--verify-candidate cannot be combined with a transition check")
            if (
                args.trusted_root is None or args.candidate_root is None
                or not args.base_sha or not args.head_sha
                or not args.pull_number or not re.fullmatch(r"[1-9][0-9]*", args.pull_number)
            ):
                raise ValueError("--verify-candidate requires trusted/candidate roots, SHAs and pull number")
            result = verify_candidate_against_trusted_base(
                args.trusted_root.resolve(), args.candidate_root.resolve(),
                args.base_sha, args.head_sha, args.pull_number,
            )
            print(json.dumps(result, sort_keys=True))
            return 0
        if args.owner_contract:
            if args.program or args.task or args.action or args.planned_path or args.review_contract or args.head_sha:
                raise ValueError("--owner-contract cannot be combined with a transition check")
            try:
                program = yaml.safe_load(args.owner_contract.read_text(encoding="utf-8"))
            except (OSError, yaml.YAMLError) as exc:
                raise ValueError("cannot read the proposed owner contract") from exc
            if not isinstance(program, dict):
                raise ValueError("proposed owner contract must be a mapping")
            print(f"```json\n{contract_json(program)}\n```")
            print(f"<!-- asa-program-authorization-v1 sha256:{contract_digest(program)} -->")
            return 0
        if args.review_contract:
            if args.owner_contract or args.program or args.action or args.planned_path:
                raise ValueError("--review-contract cannot be combined with a transition check")
            try:
                program = yaml.safe_load(args.review_contract.read_text(encoding="utf-8"))
            except (OSError, yaml.YAMLError) as exc:
                raise ValueError("cannot read the reviewed owner contract") from exc
            if (
                not isinstance(program, dict) or not isinstance(program.get("tasks"), dict)
                or args.task not in program["tasks"] or not isinstance(args.head_sha, str)
                or not SHA.fullmatch(args.head_sha)
            ):
                raise ValueError("review marker requires a signed task and exact candidate SHA")
            marker = json.dumps(review_attestation(program, args.task, args.head_sha), sort_keys=True, separators=(",", ":"))
            print(f"<!-- asa-program-review:v1 {marker} -->")
            return 0
        if args.head_sha:
            raise ValueError("--head-sha requires --review-contract or --verify-candidate")
        if not args.program or not args.task or not args.action:
            raise ValueError("--program, --task and --action are required for a transition check")
        result = authorize_from_origin_main(
            Path(__file__).resolve().parent.parent, args.program, args.task, args.action,
            planned_paths=args.planned_path,
        )
    except ValueError as exc:
        print(f"PROGRAM_TRANSITION_BLOCKED: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({"status": "AUTHORIZED_NOT_SELECTED", **result}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
