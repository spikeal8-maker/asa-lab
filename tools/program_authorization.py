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
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import yaml

TASK_ID = re.compile(r"(?:TASK-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]{3}|VSCR-M[0-9]+-[0-9]{3}[A-Z]?)\Z")
PROGRAM_ID = re.compile(r"PROGRAM-AUTH-[A-Z0-9][A-Z0-9-]*\Z")
SHA = re.compile(r"[0-9a-f]{40}\Z")
REPOSITORY = "spikeal8-maker/asa-lab"
OWNER_COMMENT = re.compile(
    r"https://github\.com/([^/]+)/([^/]+)/issues/([1-9][0-9]*)#issuecomment-([1-9][0-9]*)\Z"
)
PULL_URL = re.compile(r"https://github\.com/spikeal8-maker/asa-lab/pull/([1-9][0-9]*)\Z")
ALLOWED_ACTIONS = frozenset({"read", "implement", "test", "bounded_repair", "source_integration", "select_task"})
RESERVED_ACTIONS = frozenset({"deployment", "live_database", "destructive_migration", "owner_acceptance"})
STATUSES = frozenset({"pending", "in_progress", "accepted", "blocked", "deferred"})
MUTATING_ACTIONS = frozenset({"implement", "bounded_repair", "source_integration", "select_task"})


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

    graph: dict[str, list[str]] = {}
    for key, item in tasks.items():
        if not isinstance(item, dict) or set(item) != {"depends_on", "allowed_paths", "required_checks"}:
            raise ValueError("each program task must declare dependencies, paths and required checks")
        deps = _strings(item["depends_on"], f"{key}.depends_on")
        paths = _strings(item["allowed_paths"], f"{key}.allowed_paths")
        required = _strings(item["required_checks"], f"{key}.required_checks")
        if "ASA / required" not in required:
            raise ValueError("each task must retain the repository required check")
        for path in paths:
            _scope_path(path, pattern=True)
        if key in deps or any(dep not in tasks for dep in deps):
            raise ValueError("dependency is unknown or self-referential")
        graph[key] = deps
    if action in MUTATING_ACTIONS:
        if not planned_paths:
            raise ValueError("mutating action requires an exact planned path list")
        paths = _strings(planned_paths, "planned_paths")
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
    for blocker in blockers:
        if not isinstance(blocker, dict):
            raise ValueError("unknown blocker")
        kind = blocker.get("kind")
        if kind not in ("execution_blocker", "acceptance_blocker", "deployment_blocker"):
            raise ValueError("unknown blocker kind")
        task_id = blocker.get("task_id")
        scoped_program = blocker.get("program_id")
        if (task_id is not None and not isinstance(task_id, str)) or (
            scoped_program is not None and not isinstance(scoped_program, str)
        ):
            raise ValueError("blocker scope is invalid")
        # An unscoped execution blocker is global; allows never overrides it.
        applicable = (task_id is None and scoped_program is None) or (
            (task_id is None or task_id in ({target_task} | ancestors))
            and (scoped_program is None or scoped_program == program_id)
        )
        if not applicable:
            continue
        if kind == "execution_blocker":
            raise ValueError("an applicable execution blocker prevents transition")
        blocked_actions = _strings(blocker.get("blocks"), "blocker.blocks")
        if not blocked_actions:
            raise ValueError("blocker.blocks must not be empty")
        aliases = {action}
        if action == "source_integration":
            aliases.add("integration")
        if aliases.intersection(blocked_actions):
            raise ValueError("an applicable acceptance or deployment blocker prevents action")


def _run(root: Path, args: list[str]) -> str:
    try:
        completed = subprocess.run(
            args, cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=30, check=False
        )
    except (OSError, UnicodeError, subprocess.SubprocessError) as exc:
        raise ValueError(f"cannot verify {args[0]}: {exc}") from exc
    if completed.returncode:
        raise ValueError(f"cannot verify {args[0]}: {completed.stderr.strip()}")
    return completed.stdout.strip()


def verify_program_owner(root: Path, program: dict[str, Any]) -> None:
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


def verify_accepted_dependency(
    root: Path, main_sha: str, task_id: str, evidence: dict[str, Any], required_checks: list[str]
) -> None:
    """Verify a dependency's actual merged source, checks and independent review."""
    match = PULL_URL.fullmatch(evidence.get("evidence_url", ""))
    sha = evidence.get("candidate_sha")
    if not match or not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise ValueError(f"{task_id}: accepted dependency requires an exact merged PR and SHA")
    number = match.group(1)
    try:
        pull = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/pulls/{number}"]))
        commits = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/pulls/{number}/commits?per_page=100"]))
        checks = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/commits/{sha}/check-runs?per_page=100"]))
        reviews = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/pulls/{number}/reviews?per_page=100"]))
        comments = json.loads(_run(root, ["gh", "api", f"repos/{REPOSITORY}/issues/{number}/comments?per_page=100"]))
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError(f"{task_id}: dependency evidence is unreadable") from exc
    if (
        not isinstance(pull, dict) or not pull.get("merged_at")
        or (pull.get("base") or {}).get("ref") != "main"
        or (pull.get("head") or {}).get("sha") != sha
        or not SHA.fullmatch(str(pull.get("merge_commit_sha") or ""))
    ):
        raise ValueError(f"{task_id}: dependency is not merged on main at the exact reviewed SHA")
    _run(root, ["git", "merge-base", "--is-ancestor", pull["merge_commit_sha"], main_sha])
    if not isinstance(checks, dict) or not isinstance(checks.get("check_runs"), list):
        raise ValueError(f"{task_id}: exact-SHA check runs are unavailable")
    runs = checks["check_runs"]
    if not isinstance(checks.get("total_count"), int) or checks["total_count"] > len(runs):
        raise ValueError(f"{task_id}: check-run response is incomplete")
    latest: dict[str, dict[str, Any]] = {}
    for run in runs:
        if not isinstance(run, dict) or not isinstance(run.get("name"), str):
            raise ValueError(f"{task_id}: check-run record is invalid")
        name = run["name"]
        order = (run.get("started_at") or "", run.get("id") or 0)
        previous = latest.get(name)
        if previous is None or order > (previous.get("started_at") or "", previous.get("id") or 0):
            latest[name] = run
    for name, run in latest.items():
        if (
            run.get("head_sha") != sha or run.get("status") != "completed"
            or run.get("conclusion") not in ("success", "skipped")
        ):
            raise ValueError(f"{task_id}: exact-SHA check has a non-success result: {name}")
    for name in required_checks:
        check = latest.get(name)
        if (
            check is None or check.get("head_sha") != sha
            or check.get("status") != "completed" or check.get("conclusion") != "success"
            or (name == "ASA / required" and (check.get("app") or {}).get("id") != 15368)
        ):
            raise ValueError(f"{task_id}: required exact-SHA check is not successful: {name}")
    if (
        not isinstance(reviews, list) or not isinstance(comments, list)
        or not isinstance(commits, list) or not commits
        or len(reviews) >= 100 or len(comments) >= 100 or len(commits) >= 100
    ):
        raise ValueError(f"{task_id}: independent review evidence is unavailable or incomplete")
    authors = {(pull.get("user") or {}).get("login")}
    for commit in commits:
        author = (commit.get("author") or {}).get("login") if isinstance(commit, dict) else None
        if not isinstance(author, str) or not author:
            raise ValueError(f"{task_id}: commit author identity is unavailable")
        authors.add(author)
    latest_reviews: dict[str, dict[str, Any]] = {}
    for review in reviews:
        if isinstance(review, dict) and isinstance((review.get("user") or {}).get("login"), str):
            latest_reviews[review["user"]["login"]] = review
    approved = any(
        login not in authors and review.get("state") == "APPROVED" and review.get("commit_id") == sha
        for login, review in latest_reviews.items()
    )
    if not approved:
        bot_comments = [
            comment for comment in comments
            if isinstance(comment, dict)
            and (comment.get("user") or {}).get("login") == "chatgpt-codex-connector[bot]"
            and "codex-review-state:v1" in str(comment.get("body") or "")
        ]
        bot_comments.sort(key=lambda row: (row.get("updated_at") or row.get("created_at") or "", row.get("id") or 0))
        if bot_comments:
            marker = re.search(r"<!-- codex-review-state:v1 (\{[^\n]*\}) -->", str(bot_comments[-1].get("body") or ""))
            try:
                review = json.loads(marker.group(1)).get("code_review") or {} if marker else {}
            except (json.JSONDecodeError, AttributeError):
                review = {}
            if (
                "chatgpt-codex-connector[bot]" not in authors
                and review.get("commit_sha") == sha and review.get("status") == "completed"
                and review.get("has_unresolved_findings") is False
                and review.get("has_any_findings") is False
            ):
                approved = True
    if not approved:
        raise ValueError(f"{task_id}: independent exact-SHA review is unavailable")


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
    programs = canonical.get("program_authorizations")
    if not isinstance(programs, list):
        raise ValueError("no canonical program authorizations")
    matches = [p for p in programs if isinstance(p, dict) and p.get("id") == program_id]
    if len(matches) != 1:
        raise ValueError("program authorization is absent or ambiguous")
    evidence = matches[0].get("owner_evidence")
    url = evidence.get("url") if isinstance(evidence, dict) else None
    match = OWNER_COMMENT.fullmatch(url) if isinstance(url, str) else None
    verify_program_owner(root, matches[0])
    # Pass the independently fetched comment to the pure authorization oracle.
    # Never synthesize owner evidence from the checked-out state.
    try:
        comment = json.loads(
            _run(root, ["gh", "api", f"repos/{REPOSITORY}/issues/comments/{match.group(4)}"])
        )
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError("GitHub owner evidence is unreadable") from exc
    authorize_transition(
        canonical, program_id, target_task, action,
        repository=REPOSITORY, owner=REPOSITORY.split("/")[0], owner_comment=comment,
        planned_paths=planned_paths,
    )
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
            root, main_sha, dep, canonical["program_progress"][program_id][dep],
            graph[dep]["required_checks"],
        )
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
    if set(old_by_id) - set(new_by_id):
        raise ValueError("program authorizations cannot be removed to bypass their bounds")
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
            if program.get("status") == "active":
                verify_owner(program)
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
            if entry.get("status") == "accepted" and entry != previous:
                item = graph.get(task_id)
                if not isinstance(item, dict) or verify_progress is None:
                    raise ValueError("accepted program progress requires verified CI and independent review")
                required_checks = _strings(item.get("required_checks"), f"{task_id}.required_checks")
                if "ASA / required" not in required_checks:
                    raise ValueError("accepted task must retain the repository required check")
                verify_progress(task_id, entry, required_checks)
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
        program_id, new_task.get("id"), "select_task", ["docs/execution/current.yaml"]
    )
    if not isinstance(selection_permission, dict) or selection_permission.get("main_sha") != base_sha:
        raise ValueError("task selection permission was checked against a different main SHA")
    result = verify_selection(
        program_id, new_task.get("id"), new_task.get("selection_action"), new_task.get("planned_paths")
    )
    if not isinstance(result, dict) or result.get("main_sha") != base_sha:
        raise ValueError("program selection was checked against a different main SHA")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program")
    parser.add_argument("--task")
    parser.add_argument("--action")
    parser.add_argument("--planned-path", action="append")
    parser.add_argument("--owner-contract", type=Path, help="print canonical JSON and owner approval marker")
    args = parser.parse_args()
    try:
        if args.owner_contract:
            if args.program or args.task or args.action or args.planned_path:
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
