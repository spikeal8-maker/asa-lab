#!/usr/bin/env python3
"""One-shot, read-only startup check for ASA Lab coding agents.

The preflight composes the existing canonical agent context and crash-recovery
logic. It does not create another execution state and never edits the repository.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path, PureWindowsPath
from typing import Any

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import agent_context
import agent_recover
import program_authorization

DEFAULT_ROOT = HERE.parent
CONTROL_PLANE_SCRIPT = "tools/validate_control_plane.py"


def _git_bytes(root: Path, arguments: list[str]) -> bytes:
    """Keep NUL-delimited Git paths intact, and never treat a failed read as empty."""
    program_authorization.reject_unsafe_git_environment()
    try:
        result = subprocess.run(
            ["git", *arguments], cwd=root, capture_output=True, check=False, timeout=30,
            env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError(f"cannot inspect Git paths: {exc}") from exc
    if result.returncode:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise ValueError(f"git {' '.join(arguments[:2])} failed: {detail}")
    return result.stdout


def _path_key(path: str) -> str:
    return os.path.normcase(path.replace("\\", "/")).replace("\\", "/")


def _paths_overlap(left: str, right: str) -> bool:
    left, right = _path_key(left), _path_key(right)
    # A file cannot coexist with another task's file below that same path.
    return left == right or left.startswith(right + "/") or right.startswith(left + "/")


def _physical_path(path: Path) -> Path:
    """Inspect raw ancestors before resolve can hide a junction or symlink."""
    absolute = path.absolute()
    for component in (*reversed(absolute.parents), absolute):
        if component.is_symlink() or getattr(component, "is_junction", lambda: False)():
            raise ValueError(f"filesystem alias: {component}")
        try:
            info = component.lstat()
        except FileNotFoundError:
            continue
        if getattr(info, "st_file_attributes", 0) & 0x400:
            raise ValueError(f"filesystem reparse point: {component}")
        if component.is_file() and info.st_nlink != 1:
            raise ValueError(f"shared physical file: {component}")
    resolved = absolute.resolve()
    if _path_key(str(absolute)) != _path_key(str(resolved)):
        raise ValueError(f"filesystem alias: {path}")
    return resolved


def _planned_paths(root: Path, paths: list[str] | None) -> list[str] | None:
    """Accept exact portable files, never directories, metadata or filesystem aliases."""
    if paths is None:
        return None
    if not paths:
        raise ValueError("the planned file set must not be empty")
    root = _physical_path(root)
    normalized: dict[str, str] = {}
    for raw in paths:
        path = raw.replace("\\", "/")
        windows = PureWindowsPath(path)
        if not path or windows.drive or windows.root or path.startswith("/"):
            raise ValueError(f"planned path must be repository-relative: {raw!r}")
        parts = [part for part in path.split("/") if part != "."]
        if not parts or any(
            not part or part == ".." or part.endswith((".", " "))
            or any(ord(char) < 32 or char in ':*?<>|"' for char in part)
            or part.casefold() == ".git"
            or re.fullmatch(r"con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]", part.split(".", 1)[0].rstrip(" "), re.I)
            for part in parts
        ):
            raise ValueError(f"invalid or ambiguous planned path: {raw!r}")
        candidate = root.joinpath(*parts)
        try:
            resolved = candidate.resolve()
            resolved.relative_to(root)
        except (OSError, RuntimeError, ValueError) as exc:
            raise ValueError(f"planned path escapes the repository: {raw!r}") from exc
        if _path_key(str(candidate)) != _path_key(str(resolved)):
            raise ValueError(f"planned path uses a filesystem alias: {raw!r}")
        cursor = root
        for part in parts:
            cursor = cursor / part
            if cursor.is_symlink() or getattr(cursor, "is_junction", lambda: False)():
                raise ValueError(f"planned path uses a filesystem alias: {raw!r}")
            if cursor != candidate and cursor.exists() and not cursor.is_dir():
                raise ValueError(f"planned path has a file as parent: {raw!r}")
        if candidate.is_dir():
            raise ValueError(f"planned path must name a file, not a directory: {raw!r}")
        _physical_path(candidate)
        value = "/".join(parts)
        normalized.setdefault(_path_key(value), value)
    return sorted(normalized.values())


def _check_git_path_separators(payload: bytes) -> None:
    # Git emits portable '/' separators on every host. A literal '\\' is a
    # distinct POSIX filename, never an alias for a planned directory separator.
    if b"\\" in payload:
        raise ValueError("Git paths contain non-portable literal backslashes")


def _worktree_status(root: Path) -> list[str]:
    # -uall is essential: default Git status collapses a new directory to dir/.
    payload = _git_bytes(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])
    _check_git_path_separators(payload)
    return agent_context._parse_porcelain(payload)


def _check_plan(root: Path, planned: list[str] | None, diff_base: str | None) -> dict[str, Any]:
    if planned is None:
        if diff_base is not None:
            raise ValueError("--diff-base requires --planned-path")
        return {"status": "NOT_APPLICABLE", "paths": [], "unplanned_paths": []}
    try:
        actual = _worktree_status(root)
        base_sha = None
        if diff_base is not None:
            if not diff_base or diff_base.startswith("-"):
                raise ValueError("--diff-base must name a known baseline commit")
            base_sha = _git_bytes(root, ["rev-parse", "--verify", f"{diff_base}^{{commit}}"])
            base_sha = base_sha.decode("ascii").strip()
            _git_bytes(root, ["merge-base", "--is-ancestor", base_sha, "HEAD"])
            # No rename folding: both the deleted and added paths must be planned.
            payload = _git_bytes(root, ["diff", "--name-only", "--no-renames", "-z", base_sha, "HEAD", "--"])
            _check_git_path_separators(payload)
            actual.extend(path for path in payload.decode("utf-8", errors="strict").split("\0") if path)
        keys = {_path_key(path) for path in planned}
        outside = sorted({path for path in actual if _path_key(path) not in keys})
        return {
            "status": "FAIL" if outside else "PASS",
            "paths": planned,
            "actual_paths": sorted(set(actual)),
            "unplanned_paths": outside,
            "diff_base": base_sha,
        }
    except (ValueError, UnicodeError) as exc:
        return {"status": "BLOCKED", "paths": planned, "unplanned_paths": [], "error": str(exc)}


def _run(
    root: Path,
    command: list[str],
    *,
    timeout: int = 120,
) -> tuple[int, str]:
    try:
        program_authorization.reject_unsafe_git_environment()
    except ValueError as exc:
        return 2, str(exc)
    try:
        result = subprocess.run(
            command,
            cwd=root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
            timeout=timeout,
        )
    except (FileNotFoundError, OSError, subprocess.SubprocessError) as exc:
        return 127, str(exc)
    output = "\n".join(
        item.strip()
        for item in (result.stdout, result.stderr)
        if item and item.strip()
    )
    return result.returncode, output


def _refresh_origin_main(root: Path) -> dict[str, Any]:
    code, output = _run(
        root,
        [
            "git",
            "fetch",
            "--quiet",
            "origin",
            "refs/heads/main:refs/remotes/origin/main",
        ],
        timeout=60,
    )
    return {
        "status": "PASS" if code == 0 else "FAIL",
        "exit_code": code,
        "output": output,
    }


def _resolve_context(
    root: Path,
    *,
    scope: str | None,
    surface: str | None,
    control: str | None,
    target_path: str | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    document = agent_context.load_current(root)
    lanes = agent_context.collect_lanes(document)
    targeted = any(value is not None for value in (surface, control, target_path))

    target: dict[str, Any] | None = None
    if targeted:
        target = agent_context._resolve_target(
            root,
            surface_id=surface,
            control_id=control,
            requested_path=target_path,
        )

    selected = scope or (
        str(target.get("lane")) if target is not None else str(lanes[0].get("id"))
    )
    lane = next((item for item in lanes if item.get("id") == selected), None)
    if lane is None:
        available = ", ".join(str(item.get("id")) for item in lanes)
        raise ValueError(f"unknown scope {selected!r}; available: {available}")

    context = (
        agent_context.build_targeted_context(root, document, lane, target)
        if target is not None
        else agent_context.build_context(root, document, lane)
    )
    return document, context


def _worktree_paths(root: Path) -> list[Path]:
    payload = _git_bytes(root, ["worktree", "list", "--porcelain", "-z"])
    try:
        output = payload.decode("utf-8", errors="strict")
    except UnicodeError as exc:
        raise ValueError("worktree list contains undecodable paths") from exc
    if not output.endswith("\0\0"):
        raise ValueError("worktree list is empty or malformed")
    result: list[Path] = []
    for record in output.rstrip("\0").split("\0\0"):
        fields = record.split("\0")
        if not fields[0].startswith("worktree ") or not fields[0][9:]:
            raise ValueError("worktree list contains a malformed record")
        result.append(Path(fields[0][9:]))
    if _path_key(str(root.absolute())) not in {_path_key(str(path.absolute())) for path in result}:
        raise ValueError("current checkout is absent from the worktree list")
    return result


def _matches_any(path: str, patterns: list[str]) -> bool:
    return any(agent_context._matches_scope(path, pattern) for pattern in patterns)


def _canonical_coordination(root: Path, context: dict[str, Any], main_sha: str | None) -> dict[str, Any] | None:
    """Only accepted Main can coordinate this task; local state cannot grant it."""
    try:
        if not main_sha or not re.fullmatch(r"[0-9a-f]{40}", main_sha):
            return None
        document = yaml.safe_load(_git_bytes(root, ["show", f"{main_sha}:docs/execution/current.yaml"]))
        lane = next(item for item in agent_context.collect_lanes(document)
                    if item.get("id") == context.get("scope"))
        task = lane.get("task") or {}
        selected = context.get("task") or {}
        if task.get("id") != selected.get("id") or task.get("status") != selected.get("status"):
            return None
        record = task.get("shared_path_coordination")
        if not isinstance(record, dict) or record.get("status") != "owner_approved":
            return None
        if record.get("purpose") != "isolated_development_only" or not task.get("owner_authorization"):
            return None
        return {**record, "canonical_main_sha": main_sha}
    except (ValueError, TypeError, KeyError, AttributeError, StopIteration, yaml.YAMLError):
        return None


def _isolated_coordination(
    root: Path, peer: Path, overlaps: list[str], planned: list[str] | None,
    record: dict[str, Any] | None,
) -> dict[str, Any] | None:
    if record is None or planned is None:
        return None
    try:
        author, other = record["author"], record["peer"]
        if not isinstance(record["paths"], list) or not all(isinstance(path, str) for path in record["paths"]):
            return None
        if not isinstance(record["repository_origin"], str) or not record["repository_origin"]:
            return None
        if not all(isinstance(side, dict) and all(isinstance(side.get(key), str) and side[key]
                   for key in ("worktree", "branch")) for side in (author, other)):
            return None
        approved = _planned_paths(root, record["paths"])
        if not approved or not set(overlaps).issubset(approved) or not set(approved).issubset(planned):
            return None
        for actual, expected in ((root, author), (peer, other)):
            if _physical_path(Path(expected["worktree"])) != actual:
                return None
            for args, wanted in ((["rev-parse", "--show-toplevel"], str(actual)),
                                 (["branch", "--show-current"], expected["branch"]),
                                 (["remote", "get-url", "origin"], record["repository_origin"])):
                observed = _git_bytes(actual, args).decode("utf-8", errors="strict").strip()
                if (_path_key(observed) if args[1] == "--show-toplevel" else observed) != (
                    _path_key(wanted) if args[1] == "--show-toplevel" else wanted
                ):
                    return None
        if author["branch"] == other["branch"] or root.is_relative_to(peer) or peer.is_relative_to(root):
            return None
        if _git_bytes(peer, ["rev-parse", "HEAD"]).decode("ascii").strip() != other["head"]:
            return None
        metadata = []
        for checkout in (root, peer):
            git_dir = Path(_git_bytes(checkout, ["rev-parse", "--absolute-git-dir"]).decode().strip())
            index = _physical_path(git_dir / "index")
            common = _physical_path(Path(_git_bytes(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).decode().strip()))
            metadata.append((git_dir, index, common))
        if metadata[0][2] != metadata[1][2] or metadata[0][0] == metadata[1][0]:
            return None
        if metadata[0][1] == metadata[1][1] or os.path.samefile(metadata[0][1], metadata[1][1]):
            return None
        for path in overlaps:
            own_file, peer_file = _physical_path(root / path), _physical_path(peer / path)
            if os.path.samefile(own_file, peer_file):
                return None
            if hashlib.sha256(peer_file.read_bytes()).hexdigest() != other["path_sha256"][path]:
                return None
        return {"canonical_main_sha": record["canonical_main_sha"],
                "purpose": "isolated_development_only"}
    except (ValueError, OSError, RuntimeError, TypeError, KeyError, UnicodeError):
        return None


def _other_worktree_overlaps(
    root: Path,
    context: dict[str, Any],
    shared_paths: list[str],
    planned_paths: list[str] | None = None,
    coordination: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    selected_files = [
        str(path)
        for path in (context.get("implementation_files") or [])
        if isinstance(path, str)
    ]
    selected_patterns = selected_files or [
        str(path)
        for path in (context.get("owned_paths") or [])
        if isinstance(path, str)
    ]
    overlap_patterns = list(dict.fromkeys(selected_patterns + shared_paths))

    result: list[dict[str, Any]] = []
    current = _physical_path(root)
    try:
        worktrees = _worktree_paths(root)
    except (ValueError, OSError, RuntimeError) as exc:
        return [{"worktree": None, "status": "unknown", "dirty_paths": None,
                 "overlap_paths": None, "error": str(exc)}]
    for worktree in worktrees:
        if _path_key(str(worktree.absolute())) == _path_key(str(current)):
            continue
        try:
            worktree = _physical_path(worktree)
            dirty = _worktree_status(worktree)
            # Recheck aliases in each checkout: the same logical path can be a
            # normal file here and an unsafe symlink/junction in another worktree.
            if planned_paths is not None:
                _planned_paths(worktree, planned_paths)
        except (ValueError, OSError, RuntimeError) as exc:
            result.append(
                {
                    "worktree": str(worktree),
                    "status": "unknown",
                    "dirty_paths": None,
                    "overlap_paths": None,
                    "error": str(exc),
                }
            )
            continue
        overlaps = sorted(
            {
                path
                for path in dirty
                if (
                    any(_paths_overlap(path, item) for item in planned_paths)
                    if planned_paths is not None
                    else _matches_any(path, overlap_patterns)
                )
            }
        )
        if overlaps:
            approval = _isolated_coordination(current, worktree, overlaps, planned_paths, coordination)
            result.append(
                {
                    "worktree": str(worktree),
                    "status": "coordinated_isolated" if approval else "overlap",
                    "dirty_paths": sorted(set(dirty)),
                    "overlap_paths": overlaps,
                    "coordination": approval,
                }
            )
    return result


def _execution_blockers(blockers: list[Any], *, program_action: str | None = None) -> list[Any]:
    result: list[Any] = []
    for blocker in blockers:
        if not isinstance(blocker, dict):
            result.append(blocker)
            continue
        kind = blocker.get("kind")
        if kind in ("acceptance_blocker", "deployment_blocker"):
            continue
        if kind == "execution_blocker" and program_action:
            try:
                if not program_authorization.execution_blocker_blocks(blocker, program_action):
                    continue
            except ValueError:
                pass
        result.append(blocker)
    return result


def _control_plane(root: Path, *, skip: bool) -> dict[str, Any]:
    if skip:
        try:
            origin = _git_bytes(root, ["remote", "get-url", "origin"]).decode("utf-8", errors="strict").strip()
        except (ValueError, UnicodeError):
            return {
                "status": "FAIL",
                "exit_code": 1,
                "output": "fixture-only control-plane skip requires a known non-production origin",
            }
        try:
            root.resolve().relative_to(Path(tempfile.gettempdir()).resolve())
            fixture_root = True
        except ValueError:
            fixture_root = False
        if root.resolve() == DEFAULT_ROOT.resolve() or not fixture_root or origin != ".":
            return {
                "status": "FAIL",
                "exit_code": 1,
                "output": "fixture-only control-plane skip is forbidden for the canonical repository",
            }
        return {
            "status": "SKIPPED_FOR_FIXTURE",
            "exit_code": 0,
            "output": "fixture requested --skip-control-plane",
        }
    script = root / CONTROL_PLANE_SCRIPT
    if not script.is_file():
        return {
            "status": "FAIL",
            "exit_code": 127,
            "output": f"missing {CONTROL_PLANE_SCRIPT}",
        }
    code, output = _run(root, [sys.executable, str(script)], timeout=180)
    return {
        "status": "PASS" if code == 0 else "FAIL",
        "exit_code": code,
        "output": output,
    }


def build_preflight(
    root: Path,
    *,
    scope: str | None = None,
    surface: str | None = None,
    control: str | None = None,
    target_path: str | None = None,
    skip_control_plane: bool = False,
    planned_paths: list[str] | None = None,
    verify_plan: bool = False,
    diff_base: str | None = None,
    program_action: str | None = None,
    resume_ref: str | None = None,
    check: bool = False,
) -> dict[str, Any]:
    program_authorization.reject_unsafe_git_environment()
    root = _physical_path(root)
    planned = _planned_paths(root, planned_paths)
    if verify_plan and (planned is None or diff_base is None):
        raise ValueError("--verify-plan requires --planned-path and --diff-base")
    if resume_ref is not None and planned is None:
        raise ValueError("--resume-ref requires --planned-path")
    if verify_plan and resume_ref is not None:
        raise ValueError("--verify-plan cannot be combined with --resume-ref")
    remote_refresh = _refresh_origin_main(root)
    document, context = _resolve_context(
        root,
        scope=scope,
        surface=surface,
        control=control,
        target_path=target_path,
    )
    resolved_scope = str(context.get("scope"))
    recovery = agent_recover.build_snapshot(
        root,
        resolved_scope,
        resume_ref=resume_ref,
        planned_paths=planned,
    )
    shared_paths = [
        str(path)
        for path in ((document.get("integration") or {}).get("shared_paths") or [])
        if isinstance(path, str)
    ]
    coordination = _canonical_coordination(root, context, (recovery.get("git") or {}).get("origin_main"))
    worktree_overlaps = _other_worktree_overlaps(root, context, shared_paths, planned, coordination)
    unresolved_overlaps = [item for item in worktree_overlaps if item.get("status") != "coordinated_isolated"]
    plan = _check_plan(root, planned, diff_base)
    blockers = list(context.get("blocking") or [])
    current_task = document.get("task")
    selected_program = (
        isinstance(current_task, dict)
        and current_task.get("selection_type") == "program_continuation"
    )
    execution_blockers = _execution_blockers(
        blockers, program_action=program_action if selected_program else None
    )
    control_plane = _control_plane(root, skip=skip_control_plane)
    program_check: dict[str, Any] = {"status": "NOT_APPLICABLE"}
    main_sha = (recovery.get("git") or {}).get("origin_main")
    if remote_refresh["status"] != "FAIL" and isinstance(main_sha, str) and re.fullmatch(r"[0-9a-f]{40}", main_sha):
        try:
            main_state = yaml.safe_load(
                _git_bytes(root, ["show", f"{main_sha}:docs/execution/current.yaml"])
            )
            if not isinstance(main_state, dict):
                raise ValueError("canonical execution state is not a mapping")
            if main_state.get("schema_version") == "2.0.0" and document.get("schema_version") != "2.0.0":
                program_check = {"status": "FAIL", "error": "canonical program schema cannot be downgraded"}
        except (ValueError, yaml.YAMLError) as exc:
            program_check = {"status": "FAIL", "error": f"cannot read canonical execution state: {exc}"}
    if program_check["status"] == "FAIL":
        pass
    elif selected_program:
        if document.get("schema_version") != "2.0.0" or not program_action:
            program_check = {
                "status": "FAIL",
                "error": "selected program continuation requires schema 2.0.0 and --program-action",
            }
        elif (context.get("task") or {}).get("id") != current_task.get("id"):
            program_check = {
                "status": "FAIL",
                "error": "selected scope does not match the canonical program task",
            }
        elif remote_refresh["status"] == "FAIL":
            program_check = {"status": "FAIL", "error": "canonical main refresh failed"}
        else:
            try:
                program_check = {
                    "status": "PASS",
                    **program_authorization.authorize_from_origin_main(
                        root,
                        current_task.get("program_authorization_id"),
                        current_task.get("id"),
                        program_action,
                        require_selected=True,
                        planned_paths=planned,
                    ),
                }
            except ValueError as exc:
                program_check = {"status": "FAIL", "error": str(exc)}
    elif document.get("schema_version") == "2.0.0":
        program_check = {
            "status": "FAIL",
            "error": "schema 2.0.0 requires an explicitly selected program continuation",
        }
    elif program_action:
        program_check = {
            "status": "FAIL",
            "error": "--program-action requires a canonically selected program task",
        }

    if remote_refresh["status"] == "FAIL":
        mode = "BLOCKED_GIT_FRESHNESS"
        safe_action = "Refresh origin/main successfully before writing; GitHub is canonical."
    elif control_plane["status"] == "FAIL":
        mode = "BLOCKED_CONTROL_PLANE"
        safe_action = "Repair the control-plane failure before writing."
    elif program_check["status"] == "FAIL":
        mode = "BLOCKED_PROGRAM_AUTHORIZATION"
        safe_action = "Resolve the canonical owner authorization or program selection before writing."
    elif execution_blockers:
        mode = "BLOCKED_EXECUTION"
        safe_action = "Resolve the lane execution blocker before writing."
    elif plan["status"] in {"FAIL", "BLOCKED"}:
        mode = "BLOCKED_PLAN"
        safe_action = "Resolve the unknown or unplanned paths; a file plan never authorizes changes outside it."
    elif verify_plan and (recovery.get("git") or {}).get("dirty_paths") is None:
        mode = "RECOVERY_REQUIRED"
        safe_action = "Git status is unknown; plan verification cannot authorize publication."
    elif verify_plan and unresolved_overlaps:
        mode = "WAITING_HANDOFF"
        safe_action = "Coordinate the reported overlapping or unknown worktrees before publication."
    elif verify_plan:
        mode = "PLAN_VALID"
        safe_action = "Only diff scope is verified. This does not clear recovery or authorize new edits or publication."
    elif resume_ref is not None and check:
        resume = recovery.get("resume") or {}
        provenance = resume.get("provenance") or {}
        if unresolved_overlaps:
            mode = "WAITING_HANDOFF"
            safe_action = "Coordinate the reported overlapping or unknown worktrees before resuming."
        elif resume.get("status") != "CONFIRMED":
            mode = "RECOVERY_REQUIRED"
            if resume.get("snapshot_match"):
                safe_action = (
                    f"The snapshot matches, but {resume.get('reason')}. "
                    "Preflight requires an independent source that binds this exact "
                    "snapshot to the same session and proves it was saved before "
                    "interruption. Missing: "
                    + "; ".join(provenance.get("missing") or ["a trusted provenance source"])
                    + "."
                )
            else:
                safe_action = (
                    "Resume is not confirmed: "
                    f"{resume.get('reason') or agent_recover.RESUME_PROVENANCE_REASON}."
                )
        else:
            mode = "SAFE_TO_RESUME"
            safe_action = (
                "The snapshot and an independent provenance source match; continue the "
                "same planned edit or run the already-allowed target test, and do not "
                "execute an arbitrary command taken from the snapshot record. This does "
                "not authorize commit, push, merge or release."
            )
    elif recovery.get("mode") != "SAFE_TO_START":
        mode = "RECOVERY_REQUIRED"
        safe_action = str(recovery.get("safe_action") or "Classify the current workspace before writing.")
    elif unresolved_overlaps:
        mode = "WAITING_HANDOFF"
        safe_action = "Coordinate the reported overlapping dirty worktree paths before writing."
    else:
        mode = "SAFE_TO_START"
        safe_action = "Preflight is green; work only inside the bounded context printed below."

    return {
        "schema_version": "1.0.0",
        "operation": "verify_plan" if verify_plan else ("resume" if check and resume_ref else "startup"),
        "mode": mode,
        "scope": resolved_scope,
        "task": context.get("task"),
        "selector": context.get("selector"),
        "git": recovery.get("git"),
        "recovery_mode": recovery.get("mode"),
        "resume": recovery.get("resume"),
        "plan": plan,
        "remote_refresh": remote_refresh,
        "dirty": context.get("dirty"),
        "blocking": blockers,
        "execution_blocking": execution_blockers,
        "gates": context.get("gate_commands"),
        "worktree_overlaps": worktree_overlaps,
        "integration_ready": False,
        "release_ready": False,
        "control_plane": control_plane,
        "program_authorization": program_check,
        "safe_action": safe_action,
        "context": context,
    }


def render_text(preflight: dict[str, Any]) -> str:
    git = preflight.get("git") or {}
    task = preflight.get("task") or {}
    lines = [
        f"ASA Lab agent preflight: {preflight.get('mode')}",
        f"SCOPE: {preflight.get('scope')}",
        f"TASK: {task.get('id')} ({task.get('status')})",
        f"CHECKPOINT: {task.get('checkpoint')}",
        f"BRANCH: {git.get('branch')}",
        f"HEAD: {git.get('head')}",
        f"ORIGIN_MAIN: {git.get('origin_main')}",
        f"DIRTY_PATHS: {len(git.get('dirty_paths') or []) if git.get('dirty_paths') is not None else 'UNKNOWN'}",
        f"BLOCKERS: {len(preflight.get('blocking') or [])}",
        f"EXECUTION_BLOCKERS: {len(preflight.get('execution_blocking') or [])}",
        f"WORKTREE_OVERLAPS: {len(preflight.get('worktree_overlaps') or [])}",
        f"REMOTE_REFRESH: {(preflight.get('remote_refresh') or {}).get('status')}",
        f"CONTROL_PLANE: {(preflight.get('control_plane') or {}).get('status')}",
        f"PROGRAM_AUTHORIZATION: {(preflight.get('program_authorization') or {}).get('status')}",
        "INTEGRATION_READY: false",
        "RELEASE_READY: false",
    ]
    plan = preflight.get("plan") or {}
    if plan.get("status") != "NOT_APPLICABLE":
        lines.append(f"PLAN: {plan.get('status')}")
        lines.extend(f"  planned: {path}" for path in plan.get("paths") or [])
        lines.extend(f"  unplanned: {path}" for path in plan.get("unplanned_paths") or [])
        if plan.get("error"):
            lines.append(f"  error: {plan['error']}")
    lines.append(f"RECOVERY_MODE: {preflight.get('recovery_mode')}")
    resume = preflight.get("resume")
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
    for overlap in preflight.get("worktree_overlaps") or []:
        lines.append(f"  worktree: {overlap.get('worktree')}")
        lines.append(f"    status: {overlap.get('status')}")
        if overlap.get("coordination"):
            lines.append(f"    canonical_main_sha: {overlap['coordination']['canonical_main_sha']}")
            lines.append("    development only; merge candidate CI/review and conflict checks remain required")
        if overlap.get("error"):
            lines.append(f"    error: {overlap['error']}")
        for path in overlap.get("overlap_paths") or []:
            lines.append(f"    overlap: {path}")
    lines.append("GATES:")
    for name, commands in (preflight.get("gates") or {}).items():
        lines.append(f"  {name}: {' && '.join(commands)}")
    lines.append(f"SAFE_ACTION: {preflight.get('safe_action')}")
    context = preflight.get("context") or {}
    lines.append("")
    lines.append("--- scoped context ---")
    if "bounded_context" in context:
        lines.append(agent_context.render_targeted_text(context).rstrip())
    else:
        lines.append(agent_context.render_text(context).rstrip())
    return "\n".join(lines) + "\n"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", help="execution lane; defaults to primary lane")
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--surface", help="stable SURF-* id")
    target.add_argument("--control", help="stable CTRL-* id")
    target.add_argument("--path", dest="target_path", help="repository path resolved through Surface Maps")
    parser.add_argument("--json", action="store_true", help="emit one machine-readable preflight package")
    operations = parser.add_mutually_exclusive_group()
    operations.add_argument(
        "--check",
        action="store_true",
        help="exit 2 unless the result is SAFE_TO_START",
    )
    operations.add_argument(
        "--verify-plan", action="store_true",
        help="validate dirty and committed diff scope only; never grants SAFE_TO_START",
    )
    parser.add_argument("--planned-path", action="append", help="exact repository-relative file; repeat for every intended write")
    parser.add_argument("--diff-base", help="known ancestor commit used to check the complete unpublished diff before commit/push")
    parser.add_argument(
        "--program-action",
        choices=sorted(program_authorization.ALLOWED_ACTIONS),
        help="action to verify against the selected owner-authorized program on origin/main",
    )
    parser.add_argument(
        "--resume-ref",
        help="diagnostic refs/asa/resume/<id> snapshot; requires --check and independent provenance",
    )
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT, help=argparse.SUPPRESS)
    parser.add_argument("--skip-control-plane", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.resume_ref and not args.check:
        parser.error("--resume-ref requires --check")
    if args.resume_ref and args.verify_plan:
        parser.error("--resume-ref cannot be combined with --verify-plan")
    return args


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    args = parse_args()
    try:
        preflight = build_preflight(
            args.root,
            scope=args.scope,
            surface=args.surface,
            control=args.control,
            target_path=args.target_path,
            skip_control_plane=args.skip_control_plane,
            planned_paths=args.planned_path,
            verify_plan=args.verify_plan,
            diff_base=args.diff_base,
            program_action=args.program_action,
            resume_ref=args.resume_ref,
            check=args.check,
        )
    except ValueError as exc:
        print(f"agent preflight: FAIL\n- {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(preflight, ensure_ascii=False, indent=2))
    else:
        print(render_text(preflight), end="")

    if args.check:
        allowed = {"SAFE_TO_START"}
        if args.resume_ref:
            allowed.add("SAFE_TO_RESUME")
        if preflight["mode"] not in allowed:
            return 2
    if args.verify_plan and preflight["mode"] != "PLAN_VALID":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
