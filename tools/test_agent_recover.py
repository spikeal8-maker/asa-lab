#!/usr/bin/env python3
"""Regression tests for the read-only agent recovery command."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
SCRIPT = HERE / "agent_recover.py"
SPEC = importlib.util.spec_from_file_location("agent_recover", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


def git(root: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args], cwd=root, capture_output=True, text=True, check=True
    )
    return result.stdout.strip()


def build_repo(root: Path) -> None:
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test User")
    (root / "contexts/electronics").mkdir(parents=True)
    (root / "docs/execution").mkdir(parents=True)
    (root / "contexts/electronics/state.txt").write_text("stable\n", encoding="utf-8")
    document = {
        "task": {
            "id": "TASK-PRIMARY-001",
            "issue": 1,
            "branch": "main",
            "base_branch": "main",
            "status": "done",
            "checkpoint": "primary_done",
        },
        "primary_lane": {"id": "primary", "owned_paths": ["contexts/primary/**"]},
        "parallel_lanes": [
            {
                "id": "electronics",
                "owned_paths": ["contexts/electronics/**"],
                "task": {
                    "id": "TASK-ELECTRONICS-RECOVERY-001",
                    "issue": 2,
                    "branch": "main",
                    "base_branch": "main",
                    "status": "in_progress",
                    "checkpoint": "recovery_contract",
                },
            }
        ],
    }
    (root / "docs/execution/current.yaml").write_text(
        yaml.safe_dump(document, sort_keys=False), encoding="utf-8"
    )
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "baseline")
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD")


def build_repo_with_origin(root: Path) -> Path:
    """A real bare origin so 'published' and 'local-only' checkpoints differ."""
    origin = root.parent / f"{root.name}-origin.git"
    subprocess.run(
        ["git", "init", "--bare", "-q", str(origin)],
        check=True,
        capture_output=True,
    )
    build_repo(root)
    git(root, "remote", "add", "origin", str(origin))
    git(root, "push", "-q", "origin", "main")
    git(root, "fetch", "-q", "origin")
    return origin


RESUME_REF = "refs/asa/resume/recover-test-1"
RESUME_PLAN = ["contexts/electronics/state.txt"]


class AgentRecoverTests(unittest.TestCase):
    def snapshot(self, root: Path):
        with patch.object(MODULE, "_process_snapshot", return_value=[]):
            return MODULE.build_snapshot(root, "electronics")

    def test_clean_repo_is_safe_to_start(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            build_repo(root)
            snapshot = self.snapshot(root)
        self.assertEqual(snapshot["mode"], "SAFE_TO_START")
        self.assertEqual(snapshot["git"]["dirty_paths"], [])
        self.assertEqual(snapshot["task"]["id"], "TASK-ELECTRONICS-RECOVERY-001")
        self.assertEqual(snapshot["git"]["vs_origin_main"], {"left_only": 0, "right_only": 0})

    def test_dirty_lane_enters_recovery_without_mutating_head(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            build_repo(root)
            before = git(root, "rev-parse", "HEAD")
            path = root / "contexts/electronics/state.txt"
            path.write_text("interrupted\n", encoding="utf-8")
            snapshot = self.snapshot(root)
            after = git(root, "rev-parse", "HEAD")
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(snapshot["git"]["dirty_in_scope"], ["contexts/electronics/state.txt"])
        self.assertEqual(before, after)

    def test_foreign_dirty_path_still_requires_recovery(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            build_repo(root)
            (root / "outside.txt").write_text("partial\n", encoding="utf-8")
            snapshot = self.snapshot(root)
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(snapshot["git"]["dirty_in_scope"], [])
        self.assertIn("outside.txt", snapshot["git"]["dirty_paths"])

    def test_unknown_scope_is_rejected(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            build_repo(root)
            with self.assertRaisesRegex(ValueError, "unknown lane"):
                MODULE.build_snapshot(root, "missing")

    def test_check_mode_returns_two_for_dirty_repo(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            build_repo(root)
            (root / "outside.txt").write_text("partial\n", encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--root", str(root), "--scope", "electronics", "--check"],
                capture_output=True,
                check=False,
            )
        self.assertEqual(result.returncode, 2)
        self.assertIn(b"RECOVERY_REQUIRED", result.stdout)

    def resume_snapshot(self, root: Path, scope: str = "electronics"):
        with patch.object(MODULE, "_process_snapshot", return_value=[]):
            return MODULE.build_snapshot(
                root,
                scope,
                resume_ref=RESUME_REF,
                planned_paths=RESUME_PLAN,
            )

    def resume_repo(self, raw: str) -> Path:
        root = Path(raw) / "repo"
        root.mkdir()
        build_repo_with_origin(root)
        (root / RESUME_PLAN[0]).write_text("interrupted\n", encoding="utf-8")
        MODULE.save_checkpoint(root, "electronics", RESUME_PLAN, RESUME_REF, push=True)
        return root

    def test_matching_snapshot_is_diagnostic_and_never_resumes(self):
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            before = (
                git(root, "rev-parse", "HEAD"),
                (root / RESUME_PLAN[0]).read_bytes(),
                git(root, "status", "--porcelain=v1"),
            )
            snapshot = self.resume_snapshot(root)
            after = (
                git(root, "rev-parse", "HEAD"),
                (root / RESUME_PLAN[0]).read_bytes(),
                git(root, "status", "--porcelain=v1"),
            )
        # The files match, but agent-written snapshot provenance cannot be
        # trusted, so recovery stays closed and never grants a resume.
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(snapshot["resume"]["status"], "UNCONFIRMED")
        self.assertTrue(snapshot["resume"]["snapshot_match"])
        self.assertEqual(snapshot["resume"]["provenance"]["status"], "UNCONFIRMED")
        self.assertEqual(
            snapshot["resume"]["reason"], MODULE.RESUME_PROVENANCE_REASON
        )
        self.assertNotEqual(snapshot["mode"], "SAFE_TO_RESUME")
        self.assertEqual(before, after)

    def test_trusted_checkpoint_rejects_one_byte_change(self):
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            path = root / RESUME_PLAN[0]
            path.write_bytes(path.read_bytes().replace(b"interrupted", b"Interrupted"))
            snapshot = self.resume_snapshot(root)
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(snapshot["resume"]["status"], "MISMATCH")
        self.assertIn("content differs", snapshot["resume"]["reason"])

    def test_trusted_checkpoint_rejects_another_task(self):
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            snapshot = self.resume_snapshot(root, scope="primary")
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(snapshot["resume"]["status"], "MISMATCH")
        self.assertIn("task_id differs", snapshot["resume"]["reason"])

    def test_trusted_checkpoint_rejects_moved_head(self):
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            git(root, "commit", "-q", "--allow-empty", "-m", "moved")
            snapshot = self.resume_snapshot(root)
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertIn("head differs", snapshot["resume"]["reason"])

    def test_trusted_checkpoint_rejects_unplanned_edit(self):
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            (root / "outside.txt").write_text("outside\n", encoding="utf-8")
            snapshot = self.resume_snapshot(root)
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(snapshot["resume"]["status"], "UNAVAILABLE")
        self.assertIn("outside the plan", snapshot["resume"]["reason"])

    def test_local_only_checkpoint_is_not_proof(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw) / "repo"
            root.mkdir()
            build_repo_with_origin(root)
            (root / RESUME_PLAN[0]).write_text("interrupted\n", encoding="utf-8")
            MODULE.save_checkpoint(root, "electronics", RESUME_PLAN, RESUME_REF, push=False)
            snapshot = self.resume_snapshot(root)
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(snapshot["resume"]["status"], "UNAVAILABLE")
        self.assertIn("not proof", snapshot["resume"]["reason"])

    def test_ordinary_commit_is_not_a_session_checkpoint(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw) / "repo"
            root.mkdir()
            build_repo_with_origin(root)
            git(root, "commit", "-q", "--allow-empty", "-m", "ordinary")
            sha = git(root, "rev-parse", "HEAD")
            git(root, "update-ref", "refs/asa/resume/ordinary", sha)
            git(root, "push", "-q", "origin", "refs/asa/resume/ordinary")
            with patch.object(MODULE, "_process_snapshot", return_value=[]):
                snapshot = MODULE.build_snapshot(
                    root,
                    "electronics",
                    resume_ref="refs/asa/resume/ordinary",
                    planned_paths=RESUME_PLAN,
                )
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")
        self.assertIn("not an ASA session checkpoint", snapshot["resume"]["reason"])

    def test_checkpoint_requires_full_ref_and_plan_inside_the_plan(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw) / "repo"
            root.mkdir()
            build_repo_with_origin(root)
            with self.assertRaisesRegex(MODULE.ResumeError, "full refs/asa/resume"):
                MODULE.save_checkpoint(root, "electronics", RESUME_PLAN, "refs/heads/main")
            with self.assertRaisesRegex(MODULE.ResumeError, "at least one planned path"):
                MODULE.save_checkpoint(root, "electronics", [], RESUME_REF)
            (root / "outside.txt").write_text("outside\n", encoding="utf-8")
            with self.assertRaisesRegex(MODULE.ResumeError, "outside the plan"):
                MODULE.save_checkpoint(root, "electronics", RESUME_PLAN, RESUME_REF)

    def test_resume_cli_never_exits_zero_even_when_the_snapshot_matches(self):
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            command = [
                sys.executable,
                str(SCRIPT),
                "--root",
                str(root),
                "--scope",
                "electronics",
                "--check",
                "--resume-ref",
                RESUME_REF,
                "--planned-path",
                RESUME_PLAN[0],
                "--json",
            ]
            matched = subprocess.run(command, capture_output=True, text=True, check=False)
            path = root / RESUME_PLAN[0]
            path.write_bytes(path.read_bytes().replace(b"interrupted", b"Interrupted"))
            rejected = subprocess.run(command, capture_output=True, text=True, check=False)
        # Both a matching and a differing snapshot exit nonzero: only
        # agent:preflight may grant a resume.
        self.assertEqual(matched.returncode, 2, matched.stderr)
        self.assertEqual(json.loads(matched.stdout)["mode"], "RECOVERY_REQUIRED")
        self.assertNotEqual(json.loads(matched.stdout)["mode"], "SAFE_TO_RESUME")
        self.assertEqual(json.loads(matched.stdout)["resume"]["status"], "UNCONFIRMED")
        self.assertEqual(rejected.returncode, 2, rejected.stderr)
        self.assertEqual(json.loads(rejected.stdout)["mode"], "RECOVERY_REQUIRED")
        self.assertEqual(json.loads(rejected.stdout)["resume"]["status"], "MISMATCH")

    def test_late_snapshot_saved_after_the_interruption_is_refused(self):
        # `resume_repo` writes the checkpoint only after the dirty edit exists,
        # which is exactly the unprovable "saved after interruption" case.
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            snapshot = self.resume_snapshot(root)
        self.assertTrue(snapshot["resume"]["snapshot_match"])
        self.assertEqual(snapshot["resume"]["status"], "UNCONFIRMED")
        self.assertEqual(snapshot["mode"], "RECOVERY_REQUIRED")

    def test_forged_early_recorded_at_is_not_proof(self):
        with tempfile.TemporaryDirectory() as raw:
            root = self.resume_repo(raw)
            sha = git(root, "rev-parse", RESUME_REF)
            message = git(root, "log", "-1", "--format=%B", sha).splitlines()
            record = json.loads("\n".join(message[1:]))
            record["recorded_at"] = "2000-01-01T00:00:00+00:00"
            forged = (
                MODULE.RESUME_MARKER
                + "\n"
                + json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            )
            tree = git(root, "rev-parse", "HEAD^{tree}")
            commit = subprocess.run(
                ["git", "commit-tree", tree, "-p", record["head"]],
                cwd=root,
                input=forged.encode("utf-8"),
                capture_output=True,
                check=True,
            ).stdout.decode("ascii").strip()
            git(root, "update-ref", RESUME_REF, commit)
            git(root, "push", "-q", "-f", "origin", RESUME_REF)
            snapshot = self.resume_snapshot(root)
        # An agent can forge either timestamp, so a matching file set plus an
        # early recorded_at still cannot produce CONFIRMED.
        self.assertTrue(snapshot["resume"]["snapshot_match"])
        self.assertEqual(snapshot["resume"]["status"], "UNCONFIRMED")
        self.assertNotEqual(snapshot["mode"], "SAFE_TO_RESUME")


if __name__ == "__main__":
    unittest.main(verbosity=2)
