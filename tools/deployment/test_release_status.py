import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deployment import release_status as status
from deployment.contracts import Blocked, REGISTRY, REPOSITORY, SERVICES

SOURCE = "a" * 40
OTHER = "b" * 40
GENERAL = dict(path=".github/workflows/spec-validation.yml", head_branch="main", event="push",
               head_sha=SOURCE, status="completed", conclusion="success", id=3)
RUN = dict(path=".github/workflows/portable-release.yml", head_branch="main", event="workflow_run",
           head_sha=OTHER, display_title="Release " + SOURCE, status="completed", conclusion="success",
           id=7, run_attempt=2)
BRANCH = {"name": "main", "commit": {"sha": SOURCE}}


class ReleaseProgress(unittest.TestCase):
    def test_operator(self):
        for general, release, message in (
            ([], [], "проходят проверку"),
            ([dict(GENERAL, conclusion="failure")], [], "не завершилась успешно"),
            ([GENERAL], [], "пока не подтверждена"),
            ([GENERAL], [dict(RUN, status="queued")], "Готовится"),
            ([GENERAL], [dict(RUN, status="in_progress")], "Готовится"),
            ([GENERAL], [dict(RUN, conclusion="failure")], "не завершился успешно"),
            ([GENERAL], [dict(RUN, conclusion="cancelled")], "не завершился успешно"),
            ([GENERAL], [RUN], "Повторите проверку"),
        ):
            with self.subTest(message=message), patch.object(status, "public_api", side_effect=[
                BRANCH, {"workflow_runs": general}, {"workflow_runs": release}
            ]):
                self.assertIn(message, status.progress(OTHER))

    def test_current_and_api_unavailable(self):
        with patch.object(status, "public_api", return_value=BRANCH) as get:
            self.assertIsNone(status.progress(SOURCE))
            get.assert_called_once_with("branches/main")
        for value in (TimeoutError(), {}, {"name": "main", "commit": {"sha": "short"}}):
            with patch.object(status, "public_api", side_effect=[value]):
                self.assertIn("Не удалось", status.progress(SOURCE))

    def test_release_source_is_bound_to_title_not_workflow_checkout(self):
        rows = [dict(RUN, display_title="Release " + OTHER, head_sha=SOURCE),
                dict(RUN, event="pull_request"), dict(RUN, head_branch="foreign"), RUN]
        with patch.object(status, "agent_api", return_value={"workflow_runs": rows}):
            self.assertEqual(status.latest(status.agent_api, status.WORKFLOW, SOURCE), RUN)

    def test_requires_readback_in_the_successful_attempt(self):
        for step, expected in (("skipped", 1), ("failure", 1), ("success", 0)):
            jobs = [{"name": "publish", "conclusion": "success",
                     "steps": [{"name": status.VERIFY_STEP, "conclusion": step}]}]
            with patch.object(status, "agent_api", side_effect=[
                {"workflow_runs": [RUN]}, {"jobs": jobs}, {"workflow_runs": [GENERAL]}
            ]) as get, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(status.check_agent(SOURCE), expected)
                self.assertIn("runs/7/attempts/2/jobs", get.call_args_list[1].args[0])
        self.assertFalse(status.confirmed(dict(RUN, conclusion="failure"), None))

    def test_readback_after_push_checks_every_image(self):
        manifest = {"format": "asa-deployment-v2", "repository": REPOSITORY, "revision": SOURCE,
                    "schema": 347, "platform": "linux/amd64", "publicationRunId": 7,
                    "images": {name: f"{REGISTRY}/{name}@sha256:{SOURCE + 'a'*24}" for name in SERVICES}}
        other = dict(manifest, images={**manifest["images"], "web": f"{REGISTRY}/web@sha256:{'b'*64}"})
        with tempfile.TemporaryDirectory() as directory:
            summary = Path(directory) / "summary"
            with (patch.dict(os.environ, ASA_BUILD_REVISION=SOURCE, PROMOTED="true",
                             GITHUB_STEP_SUMMARY=str(summary)),
                  patch.object(Path, "read_text", return_value=json.dumps(manifest)),
                  patch("deployment.releases.discover_release", return_value=other) as discover,
                  patch("deployment.publication.canonical_main", return_value=OTHER),
                  patch("deployment.publication.is_ancestor", return_value=False) as ancestor):
                with self.assertRaises(Blocked):
                    status.verify_channel()
                self.assertFalse(summary.exists())
                discover.return_value = manifest
                status.verify_channel()
                os.environ["PROMOTED"] = "false"
                discover.return_value = dict(manifest, revision=OTHER)
                with self.assertRaises(Blocked):
                    status.verify_channel()
                ancestor.return_value = True
                status.verify_channel()
                self.assertEqual(ancestor.call_args_list[-2].args, (SOURCE, OTHER))
            self.assertIn(OTHER, summary.read_text(encoding="utf-8"))

    def test_verification_runs_even_when_newer_stable_already_exists(self):
        source = (Path(__file__).resolve().parents[2] / ".github/workflows/portable-release.yml").read_text()
        publish = source.split("\n  publish:\n")[1]
        step = publish.split("/deployment:stable")[1].split("      - name: " + status.VERIFY_STEP)[1]
        self.assertNotIn("if:", step.split("run:")[0])
        self.assertIn("python -P -m deployment.release_status --verify-channel", step)
