#!/usr/bin/env python3
"""Read-only crash recovery snapshot for ASA Lab coding agents.

`build_snapshot()` only reads Git and the working tree. It never authorizes a
resume: a matching snapshot is a diagnostic fact, not permission. Only
`agent_preflight.py --check --resume-ref` can emit `SAFE_TO_RESUME`, and only
when an independent source confirms the snapshot's provenance.

The optional `--save-checkpoint` action is a separate, explicit write used to
publish a diagnostic snapshot before an interruption. The snapshot and its
`recorded_at` are agent-written and therefore cannot prove that they were saved
before the interruption; normal recovery never edits the repository, index,
working tree or refs.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import agent_context

DEFAULT_ROOT = Path(__file__).resolve().parents[1]
PROCESS_TOKENS = (
    "node",
    "pnpm",
    "npm",
    "nx",
    "vite",
    "playwright",
    "docker",
    "git",
    "python",
)

RESUME_REF_PREFIX = "refs/asa/resume/"
RESUME_MARKER = "ASA-RESUME-CHECKPOINT/v1"
RESUME_SCHEMA = "asa-session-checkpoint/1"
RESUME_PROVENANCE_REASON = "snapshot provenance is not confirmed"
RESUME_PROVENANCE_CHECKED = (
    "origin refs/asa/resume/* are agent-writable and can be published after the interruption",
    "recorded_at is written by the same agent and cannot prove ordering",
    "no trusted independent attestation binds this exact snapshot to the same session",
    "no trusted independent attestation proves the snapshot was saved before interruption",
)
RESUME_COMPARED_FIELDS = (
    "repository",
    "root",
    "scope",
    "task_id",
    "task_status",
    "checkpoint",
    "branch",
    "head",
    "origin_main",
    "base",
)


class ResumeError(ValueError):
    """A trusted checkpoint cannot be saved or confirmed."""


def _run(root: Path, *args: str) -> tuple[int, str]:
    try:
        result = subprocess.run(
            list(args), cwd=root, capture_output=True, check=False, timeout=20
        )
    except (FileNotFoundError, OSError, subprocess.SubprocessError):
        return 127, ""
    return result.returncode, result.stdout.decode("utf-8", errors="replace").strip()


def _git_bytes(root: Path, *args: str) -> bytes:
    """Read NUL-delimited Git output without collapsing empty or invalid bytes."""
    try:
        result = subprocess.run(
            ["git", *args], cwd=root, capture_output=True, check=False, timeout=30
        )
    except (FileNotFoundError, OSError, subprocess.SubprocessError) as exc:
        raise ResumeError(f"cannot run git {' '.join(args[:2])}: {exc}") from exc
    if result.returncode:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise ResumeError(f"git {' '.join(args[:2])} failed: {detail}")
    return result.stdout


def _git_value(root: Path, *args: str) -> str | None:
    code, value = _run(root, "git", *args)
    return value if code == 0 and value else None


def _divergence(root: Path, left: str, right: str) -> dict[str, int] | None:
    code, value = _run(root, "git", "rev-list", "--left-right", "--count", f"{left}...{right}")
    if code != 0:
        return None
    parts = value.split()
    if len(parts) != 2:
        return None
    try:
        return {"left_only": int(parts[0]), "right_only": int(parts[1])}
    except ValueError:
        return None


def _process_snapshot() -> list[str]:
    try:
        if os.name == "nt":
            result = subprocess.run(
                ["tasklist", "/FO", "CSV", "/NH"],
                capture_output=True,
                check=False,
                timeout=10,
            )
            text = result.stdout.decode("utf-8", errors="replace")
        else:
            result = subprocess.run(
                ["ps", "-eo", "pid=,comm=,args="],
                capture_output=True,
                check=False,
                timeout=10,
            )
            text = result.stdout.decode("utf-8", errors="replace")
    except (FileNotFoundError, OSError, subprocess.SubprocessError):
        return []

    matches = []
    for line in text.splitlines():
        lowered = line.lower()
        if any(token in lowered for token in PROCESS_TOKENS):
            matches.append(line.strip())
    return matches[:25]


def _lane_for_scope(document: dict[str, Any], scope: str | None) -> dict[str, Any] | None:
    lanes = agent_context.collect_lanes(document)
    if scope is None:
        return lanes[0]
    return next((lane for lane in lanes if lane.get("id") == scope), None)


def _normalized_path(value: str | Path) -> str:
    return os.path.normcase(os.path.realpath(str(value))).replace("\\", "/")


def _relative_key(value: str) -> str:
    return os.path.normcase(value.replace("\\", "/")).replace("\\", "/")


def _normalize_plan(paths: list[str] | None) -> list[str] | None:
    if paths is None:
        return None
    normalized: dict[str, str] = {}
    for raw in paths:
        value = str(raw).replace("\\", "/")
        parts = [part for part in value.split("/") if part != "."]
        if (
            not parts
            or value.startswith("/")
            or any(part in ("", "..") for part in parts)
            or parts[0].casefold() == ".git"
        ):
            raise ResumeError(f"invalid planned path: {raw!r}")
        value = "/".join(parts)
        normalized.setdefault(_relative_key(value), value)
    return sorted(normalized.values())


def _safe_target(root: Path, relative: str) -> Path:
    value = relative.replace("\\", "/")
    parts = value.split("/")
    if (
        not parts
        or value.startswith("/")
        or any(part in ("", ".", "..") for part in parts)
        or parts[0].casefold() == ".git"
    ):
        raise ResumeError(f"unsafe repository path: {relative!r}")
    target = root.joinpath(*parts)
    try:
        target.resolve().relative_to(root.resolve())
    except (OSError, ValueError) as exc:
        raise ResumeError(f"repository path escapes the checkout: {relative!r}") from exc
    return target


def _status_entries(root: Path) -> list[dict[str, str]]:
    """Return every dirty path with its porcelain status and both rename sides."""
    payload = _git_bytes(root, "status", "--porcelain=v1", "-z", "--untracked-files=all")
    records = payload.split(b"\0")
    entries: list[dict[str, str]] = []
    index = 0
    while index < len(records):
        record = records[index]
        index += 1
        if not record:
            continue
        if len(record) < 4:
            raise ResumeError("git status returned a malformed record")
        try:
            status = record[:2].decode("ascii")
            path = record[3:].decode("utf-8")
        except UnicodeError as exc:
            raise ResumeError("git status contains undecodable paths") from exc
        entries.append({"status": status, "path": path.replace("\\", "/")})
        if "R" in status or "C" in status:
            if index >= len(records) or not records[index]:
                raise ResumeError("git status returned incomplete rename data")
            try:
                paired = records[index].decode("utf-8")
            except UnicodeError as exc:
                raise ResumeError("git status contains undecodable paths") from exc
            index += 1
            entries.append({"status": status, "path": paired.replace("\\", "/")})
    return entries


def _index_fingerprint(root: Path) -> str:
    """Hash the exact staged index (mode, blob id, stage) without writing it."""
    payload = _git_bytes(root, "ls-files", "-s", "-z")
    digest = hashlib.sha256()
    for record in payload.split(b"\0"):
        if record:
            digest.update(record)
            digest.update(b"\0")
    return digest.hexdigest()


def _worktree_state(root: Path, entries: list[dict[str, str]]) -> dict[str, dict[str, Any]]:
    state: dict[str, dict[str, Any]] = {}
    for entry in entries:
        path = entry["path"]
        target = _safe_target(root, path)
        if target.is_symlink() or getattr(target, "is_junction", lambda: False)():
            raise ResumeError(f"dirty path is a filesystem alias: {path}")
        if target.is_file():
            data = target.read_bytes()
            state[path] = {
                "status": entry["status"],
                "sha256": hashlib.sha256(data).hexdigest(),
                "mode": stat.S_IMODE(target.stat().st_mode),
            }
        elif target.exists():
            raise ResumeError(f"dirty path is not a regular file: {path}")
        else:
            state[path] = {"status": entry["status"], "sha256": None, "mode": None}
    return dict(sorted(state.items()))


def _snapshot_record(
    root: Path, scope: str | None, planned_paths: list[str] | None
) -> dict[str, Any]:
    root = root.resolve()
    document = agent_context.load_current(root)
    lane = _lane_for_scope(document, scope)
    if scope is not None and lane is None:
        raise ResumeError(f"unknown lane: {scope}")
    task = (lane or {}).get("task") or {}
    plan = _normalize_plan(planned_paths)
    if not plan:
        raise ResumeError("a trusted checkpoint requires at least one planned path")
    worktree = _worktree_state(root, _status_entries(root))
    plan_keys = {_relative_key(path) for path in plan}
    outside = sorted(path for path in worktree if _relative_key(path) not in plan_keys)
    if outside:
        raise ResumeError(
            "the workspace has dirty paths outside the plan: " + ", ".join(outside[:5])
        )
    head = _git_value(root, "rev-parse", "HEAD")
    origin_main = _git_value(root, "rev-parse", "refs/remotes/origin/main")
    base = (
        _git_value(root, "merge-base", head, origin_main) if head and origin_main else None
    )
    record = {
        "schema": RESUME_SCHEMA,
        "repository": _git_value(root, "remote", "get-url", "origin"),
        "root": _normalized_path(root),
        "scope": (lane or {}).get("id"),
        "task_id": task.get("id"),
        "task_status": task.get("status"),
        "checkpoint": task.get("checkpoint"),
        "branch": _git_value(root, "branch", "--show-current"),
        "head": head,
        "origin_main": origin_main,
        "base": base,
        "plan": plan,
        "index": _index_fingerprint(root),
        "worktree": worktree,
        "recorded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    missing = [
        key
        for key in ("repository", "root", "task_id", "branch", "head", "origin_main", "base")
        if not record.get(key)
    ]
    if missing:
        raise ResumeError("cannot record checkpoint; missing " + ", ".join(missing))
    return record


def _validate_resume_ref(ref: str | None) -> str:
    if not isinstance(ref, str) or not ref.startswith(RESUME_REF_PREFIX):
        raise ResumeError(f"--resume-ref must be a full {RESUME_REF_PREFIX}<id> ref")
    if not re.fullmatch(r"refs/asa/resume/[A-Za-z0-9._/-]+", ref) or ".." in ref or ref.endswith("/"):
        raise ResumeError("--resume-ref contains unsupported characters")
    return ref


def _remote_checkpoint_sha(root: Path, ref: str) -> str:
    """The checkpoint must exist on origin; a local-only ref is not proof."""
    code, output = _run(root, "git", "ls-remote", "--exit-code", "origin", ref)
    if code != 0:
        raise ResumeError(
            "the checkpoint ref is not present on origin; a local-only checkpoint is not proof"
        )
    matches = [line.split("\t")[0] for line in output.splitlines() if line.split("\t")[-1:] == [ref]]
    if len(matches) != 1 or not re.fullmatch(r"[0-9a-f]{40}", matches[0]):
        raise ResumeError("origin does not expose exactly one checkpoint commit")
    return matches[0]


def _read_checkpoint(root: Path, sha: str) -> dict[str, Any]:
    if _git_value(root, "cat-file", "-t", sha) != "commit":
        raise ResumeError("the trusted checkpoint is not a commit")
    message = _git_value(root, "log", "-1", "--format=%B", sha)
    if not message:
        raise ResumeError("the trusted checkpoint has no message")
    lines = message.splitlines()
    if not lines or lines[0].strip() != RESUME_MARKER:
        raise ResumeError("the commit is not an ASA session checkpoint")
    try:
        record = json.loads("\n".join(lines[1:]).strip())
    except json.JSONDecodeError as exc:
        raise ResumeError(f"the checkpoint record is not valid JSON: {exc}") from exc
    if not isinstance(record, dict) or record.get("schema") != RESUME_SCHEMA:
        raise ResumeError("the checkpoint record has an unsupported schema")
    return record


def _compare_records(record: dict[str, Any], current: dict[str, Any]) -> list[str]:
    mismatches = [
        f"{key} differs"
        for key in RESUME_COMPARED_FIELDS
        if record.get(key) != current.get(key)
    ]
    if record.get("plan") != current.get("plan"):
        mismatches.append("plan differs")
    if record.get("index") != current.get("index"):
        mismatches.append("staged content differs")
    recorded = record.get("worktree")
    actual = current.get("worktree")
    if not isinstance(recorded, dict) or not isinstance(actual, dict):
        mismatches.append("the worktree record is malformed")
        return mismatches
    if set(recorded) != set(actual):
        added = sorted(set(actual) - set(recorded))
        removed = sorted(set(recorded) - set(actual))
        detail = []
        if added:
            detail.append("added " + ", ".join(added[:3]))
        if removed:
            detail.append("removed " + ", ".join(removed[:3]))
        mismatches.append("the dirty path set differs (" + "; ".join(detail) + ")")
    else:
        for path in sorted(recorded):
            if recorded.get(path) != actual.get(path):
                mismatches.append(f"content differs: {path}")
                break
    return mismatches


def _provenance(_record: dict[str, Any], _root: Path, _ref: str) -> dict[str, Any]:
    """Report whether an existing independent source confirms this snapshot.

    The repository currently has no trusted session-checkpoint attestation
    source. An agent-written ref, an agent-written ``recorded_at`` and file
    equality are all self-certifying: the same process can create them after the
    interruption. The only acceptable source would bind the exact snapshot
    digest to the same session and to a save time before the interruption.

    This function is intentionally fail-closed. A future external controller may
    replace it, but it must not be replaced by another agent-written artifact.
    """
    return {
        "status": "UNCONFIRMED",
        "source": None,
        "reason": RESUME_PROVENANCE_REASON,
        "checked": list(RESUME_PROVENANCE_CHECKED),
        "missing": [
            "an independent attestation of the exact snapshot digest for this session",
            "an independent attestation that the snapshot was saved before interruption",
        ],
    }


def verify_resume(
    root: Path,
    scope: str | None,
    ref: str | None,
    planned_paths: list[str] | None,
) -> dict[str, Any]:
    """Compare the workspace with a snapshot and report its untrusted provenance."""
    try:
        _validate_resume_ref(ref)
        plan = _normalize_plan(planned_paths)
        if not plan:
            raise ResumeError("--resume-ref requires at least one --planned-path")
        sha = _remote_checkpoint_sha(root, ref)  # type: ignore[arg-type]
        record = _read_checkpoint(root, sha)
        mismatches = _compare_records(record, _snapshot_record(root, scope, plan))
        provenance = _provenance(record, root, ref)  # type: ignore[arg-type]
        snapshot_match = not mismatches
        if mismatches:
            status = "MISMATCH"
            reason = "; ".join(mismatches[:3])
        elif provenance["status"] != "CONFIRMED":
            status = "UNCONFIRMED"
            reason = RESUME_PROVENANCE_REASON
        else:
            status = "CONFIRMED"
            reason = "the workspace matches an independently confirmed snapshot"
        return {
            "status": status,
            "snapshot_match": snapshot_match,
            "ref": ref,
            "checkpoint_sha": sha,
            "reason": reason,
            "mismatches": mismatches,
            "provenance": provenance,
            # Diagnostic only. This value is agent-written and never trusted.
            "recorded_at": record.get("recorded_at"),
        }
    except (ResumeError, ValueError, OSError) as exc:
        return {
            "status": "UNAVAILABLE",
            "snapshot_match": False,
            "ref": ref,
            "checkpoint_sha": None,
            "reason": str(exc),
            "mismatches": [],
            "provenance": {
                "status": "UNAVAILABLE",
                "source": None,
                "reason": RESUME_PROVENANCE_REASON,
            },
        }


def save_checkpoint(
    root: Path,
    scope: str | None,
    planned_paths: list[str] | None,
    ref: str,
    *,
    push: bool = False,
) -> dict[str, Any]:
    """Write a diagnostic snapshot. It is never a resume authorization."""
    _validate_resume_ref(ref)
    record = _snapshot_record(root, scope, planned_paths)
    message = (
        RESUME_MARKER
        + "\n"
        + json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    )
    tree = _git_value(root, "rev-parse", "HEAD^{tree}")
    if not tree:
        raise ResumeError("cannot resolve the HEAD tree")
    try:
        result = subprocess.run(
            ["git", "commit-tree", tree, "-p", record["head"]],
            cwd=root,
            input=message.encode("utf-8"),
            capture_output=True,
            check=False,
            timeout=30,
        )
    except (FileNotFoundError, OSError, subprocess.SubprocessError) as exc:
        raise ResumeError(f"cannot create the checkpoint commit: {exc}") from exc
    if result.returncode:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise ResumeError(f"cannot create the checkpoint commit: {detail}")
    commit = result.stdout.decode("ascii", errors="replace").strip()
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ResumeError("git commit-tree returned an invalid object id")
    code, output = _run(root, "git", "update-ref", ref, commit)
    if code != 0:
        raise ResumeError(f"cannot write the checkpoint ref: {output}")
    pushed = False
    if push:
        code, output = _run(root, "git", "push", "origin", ref)
        if code != 0:
            raise ResumeError(f"cannot push the checkpoint ref: {output}")
        pushed = True
    return {
        "status": "CHECKPOINT_SAVED",
        "trust": "DIAGNOSTIC_ONLY",
        "ref": ref,
        "checkpoint_sha": commit,
        "pushed": pushed,
        "note": (
            "Agent-written snapshot and timestamp. Not a resume authorization; "
            "preflight requires independent provenance."
        ),
    }


def build_snapshot(
    root: Path,
    scope: str | None,
    *,
    resume_ref: str | None = None,
    planned_paths: list[str] | None = None,
) -> dict[str, Any]:
    document = agent_context.load_current(root)
    lane = _lane_for_scope(document, scope)
    if scope is not None and lane is None:
        raise ValueError(f"unknown lane: {scope}")

    status = agent_context._git_status(root)
    dirty_paths = sorted(set(status.get("paths") or [])) if status.get("state") == "available" else None
    owned_paths = list((lane or {}).get("owned_paths") or [])
    dirty_in_scope = (
        [
            path
            for path in dirty_paths
            if any(agent_context._matches_scope(path, pattern) for pattern in owned_paths)
        ]
        if dirty_paths is not None
        else None
    )

    branch = _git_value(root, "branch", "--show-current")
    head = _git_value(root, "rev-parse", "HEAD")
    origin_main = _git_value(root, "rev-parse", "refs/remotes/origin/main")
    origin_branch = (
        _git_value(root, "rev-parse", f"refs/remotes/origin/{branch}") if branch else None
    )
    task = (lane or {}).get("task") or {}
    resume = (
        verify_resume(root, scope, resume_ref, planned_paths)
        if resume_ref is not None
        else None
    )

    if dirty_paths is None:
        recovery_state = "RECOVERY_REQUIRED"
        safe_action = "Git status is unavailable; do not edit or rerun interrupted commands."
    elif resume is not None and resume["status"] == "CONFIRMED":
        # A confirmed provenance would still not authorize edits from this
        # command. Only agent:preflight owns the resume allow decision.
        recovery_state = "RECOVERY_REQUIRED"
        safe_action = (
            "The snapshot and provenance match, but agent:recover never authorizes "
            "edits. Run `pnpm agent:preflight --check --resume-ref ...` for the only "
            "allow decision."
        )
    elif resume is not None and resume.get("snapshot_match"):
        recovery_state = "RECOVERY_REQUIRED"
        safe_action = (
            f"The snapshot matches, but {resume['reason']}. agent:recover never "
            "authorizes edits; run `pnpm agent:preflight --check --resume-ref ...` "
            "for the only allow decision."
        )
    elif resume is not None:
        recovery_state = "RECOVERY_REQUIRED"
        safe_action = f"Resume is not confirmed: {resume['reason']}. Inspect and classify the existing diff."
    elif dirty_paths:
        recovery_state = "RECOVERY_REQUIRED"
        safe_action = "Inspect and classify the existing diff before any new edit or command retry."
    else:
        recovery_state = "SAFE_TO_START"
        safe_action = "Worktree is clean; select one bounded task before editing."

    return {
        "mode": recovery_state,
        "scope": (lane or {}).get("id"),
        "task": {
            "id": task.get("id"),
            "status": task.get("status"),
            "checkpoint": task.get("checkpoint"),
        },
        "git": {
            "branch": branch,
            "head": head,
            "origin_main": origin_main,
            "origin_branch": origin_branch,
            "vs_origin_main": (
                _divergence(root, "HEAD", "refs/remotes/origin/main") if origin_main else None
            ),
            "vs_origin_branch": (
                _divergence(root, "HEAD", f"refs/remotes/origin/{branch}")
                if origin_branch and branch
                else None
            ),
            "dirty_paths": dirty_paths,
            "dirty_in_scope": dirty_in_scope,
        },
        "resume": resume,
        "running_processes": _process_snapshot(),
        "safe_action": safe_action,
    }


def render_text(snapshot: dict[str, Any]) -> str:
    git = snapshot["git"]
    task = snapshot["task"]
    lines = [
        snapshot["mode"],
        f"SCOPE: {snapshot.get('scope')}",
        f"TASK: {task.get('id')} ({task.get('status')})",
        f"CHECKPOINT: {task.get('checkpoint')}",
        f"BRANCH: {git.get('branch')}",
        f"HEAD: {git.get('head')}",
        f"ORIGIN_MAIN: {git.get('origin_main')}",
        f"ORIGIN_BRANCH: {git.get('origin_branch')}",
        f"DIRTY_PATHS: {len(git.get('dirty_paths') or []) if git.get('dirty_paths') is not None else 'UNKNOWN'}",
        f"DIRTY_IN_SCOPE: {len(git.get('dirty_in_scope') or []) if git.get('dirty_in_scope') is not None else 'UNKNOWN'}",
    ]
    for path in git.get("dirty_paths") or []:
        lines.append(f"  dirty: {path}")
    resume = snapshot.get("resume")
    if isinstance(resume, dict):
        lines.append(f"RESUME: {resume.get('status')} {resume.get('ref')}")
        lines.append(f"RESUME_MATCH: {bool(resume.get('snapshot_match'))}")
        provenance = resume.get("provenance") or {}
        lines.append(f"RESUME_PROVENANCE: {provenance.get('status')}")
        if resume.get("checkpoint_sha"):
            lines.append(f"RESUME_SHA: {resume.get('checkpoint_sha')}")
        if resume.get("reason"):
            lines.append(f"RESUME_REASON: {resume.get('reason')}")
        for missing in provenance.get("missing") or []:
            lines.append(f"  provenance_missing: {missing}")
    processes = snapshot.get("running_processes") or []
    lines.append(f"RUNNING_PROCESSES: {len(processes)}")
    for process in processes[:10]:
        lines.append(f"  process: {process}")
    lines.append(f"SAFE_ACTION: {snapshot['safe_action']}")
    return "\n".join(lines) + "\n"


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="ASA Lab crash recovery snapshot")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--scope", default=None)
    parser.add_argument("--json", action="store_true")
    parser.add_argument(
        "--check",
        action="store_true",
        help="return exit 2 unless the result is SAFE_TO_START; this command never authorizes a resume",
    )
    parser.add_argument(
        "--resume-ref",
        default=None,
        help="diagnostic refs/asa/resume/<id> snapshot; matching it never authorizes edits",
    )
    parser.add_argument(
        "--planned-path",
        action="append",
        default=None,
        help="exact planned repository-relative file; repeat for the full snapshot plan",
    )
    parser.add_argument(
        "--save-checkpoint",
        action="store_true",
        help="explicitly write a diagnostic snapshot commit and ref (never used by recovery)",
    )
    parser.add_argument(
        "--push",
        action="store_true",
        help="with --save-checkpoint, push the diagnostic ref to origin",
    )
    args = parser.parse_args()
    if args.save_checkpoint and args.check:
        parser.error("--save-checkpoint cannot be combined with --check")
    if args.push and not args.save_checkpoint:
        parser.error("--push requires --save-checkpoint")

    root = args.root.resolve()
    if args.save_checkpoint:
        if not args.resume_ref:
            print("agent recovery: FAIL: --save-checkpoint requires --resume-ref", file=sys.stderr)
            return 1
        try:
            summary = save_checkpoint(
                root, args.scope, args.planned_path, args.resume_ref, push=args.push
            )
        except (ResumeError, ValueError, OSError) as exc:
            print(f"agent recovery: FAIL: {exc}", file=sys.stderr)
            return 1
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    try:
        snapshot = build_snapshot(
            root,
            args.scope,
            resume_ref=args.resume_ref,
            planned_paths=args.planned_path,
        )
    except ValueError as exc:
        print(f"agent recovery: FAIL: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(snapshot, ensure_ascii=False, indent=2))
    else:
        print(render_text(snapshot), end="")
    if args.check and snapshot["mode"] != "SAFE_TO_START":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
