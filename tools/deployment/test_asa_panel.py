"""Contract tests for the terminal client. No access to systemd or site data."""
import contextlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, mock_open, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import asa_panel as panel


JOB = "12345678-9abc-4def-8123-456789abcdef"
OTHER = "01234567-89ab-4cde-8567-89abcdef0123"
START = f"ASA_UPDATE_START {JOB} 2027-01-01T08:54:42Z\n"
END = f"ASA_UPDATE_END exit=0 {JOB} 2027-01-01T08:56:47Z\n"
SCHOOL_BODY = """Установлено 31.12.2026 в 11:41 МСК. Версия базы 396.
  Текущая сборка · ccbe002f
Выпуск от 01.01.2027 в 11:40 МСК. Версия базы 398.
  Сборка выпуска · 1df73e99
Готово · Полная облачная копия текущей версии подтверждена.
"""
TEST_BODY = """Установлено    e3a063c67d3c  ·  схема 396
Опубликовано   1df73e99f0d5  ·  схема 398
"""
MARK = (123, 1798793000000000000, 40)


class TerminalTests(unittest.TestCase):
    def test_followup_upgrade_needs_verified_driver_and_approved_prior_ui(self):
        old = b"previous ui"
        digest = panel.hashlib.sha256(old).hexdigest()
        panel.replacement_allowed(panel.TEST, old, True, digest)
        for driver, approved in ((False, digest), (True, None), (True, "b" * 64)):
            with self.assertRaises(RuntimeError):
                panel.replacement_allowed(panel.TEST, old, driver, approved)

    def test_commit_title_is_not_a_release_verdict(self):
        self.assertIn("Доступно обновление", panel.render(
            panel.SCHOOL, SCHOOL_BODY + "  • Обновление не требуется для архива", "checked"))


    def test_two_profiles_and_narrow_screen(self):
        for site, body, old in ((panel.SCHOOL, SCHOOL_BODY, "ccbe002f"),
                                (panel.TEST, TEST_BODY, "e3a063c6")):
            with self.subTest(site=site.name):
                text = panel.render(site, body, "checked", width=49)
                for expected in (site.domain, old, "1df73e99", "396", "398"):
                    self.assertIn(expected, text)
                self.assertNotIn("\033", text)
                self.assertTrue(all(len(line) <= 49 for line in text.splitlines()))
                self.assertIn("Установить обновление", " ".join(text.split()))

    def test_color_only_for_capable_terminal(self):
        for tty, term, no_color, expected in ((True, "xterm", False, True),
                                               (False, "xterm", False, False),
                                               (True, "dumb", False, False),
                                               (True, "xterm", True, False)):
            stream = io.StringIO()
            stream.isatty = lambda: tty
            with patch.dict(os.environ, {"TERM": term}), contextlib.redirect_stdout(stream):
                os.environ.pop("NO_COLOR", None)
                if no_color:
                    os.environ["NO_COLOR"] = "1"
                panel.show(panel.TEST, TEST_BODY, "checked")
            self.assertEqual("\033[" in stream.getvalue(), expected)

    def test_technical_lines_and_control_codes_are_not_replayed(self):
        body = SCHOOL_BODY + "PRIVATE-RAW-DIAGNOSTIC\n  • Заголовок\x1b[2J\u202e\n"
        for state in ("checked", "running", "failed", "unknown"):
            result = panel.render(panel.SCHOOL, body, state)
            for hidden in ("PRIVATE-RAW-DIAGNOSTIC", "\x1b", "\u202e"):
                self.assertNotIn(hidden, result)

    def test_failed_checks_do_not_invite_install(self):
        for site, body in ((panel.SCHOOL, SCHOOL_BODY + "Код для диагностики — DIRTY."),
                           (panel.TEST, TEST_BODY + "Ошибка. Не удалось завершить операцию.")):
            text = panel.render(site, body, "failed")
            self.assertNotIn("Установить обновление", text)
            if site == panel.SCHOOL:
                self.assertIn("DIRTY", text)

    def test_profiles_show_same_stage_for_equivalent_operations(self):
        self.assertEqual(panel.phase("[03] Загружаю компоненты выпуска."),
                         panel.phase("Проверки GitHub пройдены. Загружаю образы."))
        self.assertNotEqual(panel.phase("Загружаю компоненты выпуска."),
                            panel.phase("Создаю резервную копию данных VM101…"))

    def test_no_update_or_unrecognised_response(self):
        for site, message in ((panel.SCHOOL, "Обновление не требуется."),
                              (panel.TEST, "Обновлений нет. Установлена актуальная версия ASA Lab.")):
            for body in (message, "Unexpected output"):
                self.assertNotIn("Установить обновление", panel.render(site, body, "checked"))


class JobTests(unittest.TestCase):
    def test_result_must_match_job_and_service(self):
        for site, body, state, expected in (
            (panel.SCHOOL, START + END, "idle", "done"),
            (panel.SCHOOL, START + END.replace(JOB, OTHER), "idle", "unknown"),
            (panel.SCHOOL, START + END.replace("exit=0", "exit=17"), "idle", "failed"),
            (panel.SCHOOL, START, "idle", "unknown"),
            (panel.SCHOOL, END, "idle", "unknown"),
            (panel.SCHOOL, START + END + START + END, "idle", "unknown"),
            (panel.TEST, "Обновление установлено.", "idle", "done"),
            (panel.TEST, "Установка прервана. Возвращаю предыдущую версию.", "idle", "failed"),
            (panel.TEST, "Ошибка. Сбой резервирования.", "idle", "failed"),
            (panel.TEST, "Создаю резервную копию", "idle", "unknown"),
            (panel.TEST, "Обновление установлено.", "failed", "failed"),
            (panel.SCHOOL, START + END, "running", "running"),
        ):
            with self.subTest(body=body, state=state):
                self.assertEqual(panel.outcome(site, body, state), expected)

    def test_observer_rejects_stale_log_or_another_job(self):
        for site, previous, job, body in (
            (panel.SCHOOL, None, OTHER, START + END),
            (panel.TEST, MARK, "", "Обновление установлено."),
        ):
            with (patch.object(panel, "unit", return_value="idle"),
                  patch.object(panel, "snapshot", return_value=(MARK, body)),
                  patch.object(panel.time, "monotonic", side_effect=[0, 12, 24]),
                  patch.object(panel.time, "sleep", side_effect=AssertionError),
                  patch.object(panel, "show") as show):
                self.assertNotEqual(panel.report(site, previous, job, follow=True), 0)
                self.assertEqual(show.call_args.args[2], "unknown")
                self.assertNotIn(body, show.call_args.args)

    def test_read_missing_and_utf8_log(self):
        with tempfile.TemporaryDirectory() as root:
            site = panel.TEST._replace(log=Path(root) / "status.log")
            self.assertEqual(panel.snapshot(site), (None, ""))
            site.log.write_bytes(TEST_BODY.encode("utf-8"))
            mark, body = panel.snapshot(site)
            self.assertTrue(mark)
            self.assertEqual(TEST_BODY, body)

    def test_long_technical_log_keeps_both_job_markers(self):
        with tempfile.TemporaryDirectory() as root:
            site = panel.SCHOOL._replace(log=Path(root) / "current.log")
            site.log.write_bytes((START + "docker pull\n" * 20000 + END).encode())
            _, body = panel.snapshot(site)
            self.assertLess(len(body), 70000)
            self.assertEqual(panel.outcome(panel.SCHOOL, body, "idle"), "done")

    def test_active_service_hides_previous_result(self):
        for site, body in ((panel.SCHOOL, START + END), (panel.TEST, "Обновление установлено.")):
            with (patch.object(panel, "unit", return_value="running"),
                  patch.object(panel, "snapshot", return_value=(MARK, body)),
                  patch.object(panel, "show") as show):
                self.assertEqual(panel.report(site), 0)
                self.assertEqual(show.call_args.args[1:3], ("", "running"))

    def test_failed_submission_never_attaches_to_previous_job(self):
        for site, code in ((panel.SCHOOL, 0), (panel.SCHOOL, 1), (panel.TEST, 1)):
            with (patch.object(panel, "snapshot", return_value=(MARK, START + END)),
                  patch.object(panel.subprocess, "run", return_value=subprocess.CompletedProcess([], code, "", "")),
                  patch.object(panel, "report") as report, contextlib.redirect_stdout(io.StringIO())):
                self.assertNotEqual(panel.launch(site, ["update"]), 0)
                report.assert_not_called()

    def test_exit_of_observer_does_not_cancel_detached_job(self):
        for site in (panel.SCHOOL, panel.TEST):
            result = subprocess.CompletedProcess([], 0, f"Задание {JOB} принято, установка ещё не подтверждена.", "")
            with (patch.object(panel, "snapshot", return_value=(MARK, "")),
                  patch.object(panel.subprocess, "run", return_value=result) as run,
                  patch.object(panel, "report", side_effect=BrokenPipeError) as observe,
                  contextlib.redirect_stdout(io.StringIO())):
                with self.assertRaises(BrokenPipeError):
                    panel.launch(site, ["update"])
                run.assert_called_once()
                command = run.call_args.args[0]
                if site == panel.TEST:
                    self.assertIn("--no-block", command)
                    self.assertIn(site.unit, command)
                else:
                    self.assertEqual(command, [str(panel.BACKENDS / site.command), "update"])
                observe.assert_called_once_with(site, MARK, JOB if site == panel.SCHOOL else "", follow=True)


class EntryTests(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        stack.enter_context(patch.dict(os.environ))
        stack.enter_context(patch.object(sys, "argv", ["asa-school"]))
        self.hostname = stack.enter_context(patch.object(panel.socket, "gethostname", return_value="asa-school-01"))
        self.uid = stack.enter_context(patch.object(os, "geteuid", create=True, return_value=0))
        self.unit = stack.enter_context(patch.object(panel, "unit", return_value="idle"))
        self.launch = stack.enter_context(patch.object(panel, "launch", return_value=0))
        self.report = stack.enter_context(patch.object(panel, "report", return_value=0))
        self.run = stack.enter_context(patch.object(panel.subprocess, "run", side_effect=AssertionError))
        self.execv = stack.enter_context(patch.object(os, "execv", side_effect=AssertionError))
        self.flock = Mock()
        stack.enter_context(patch.dict(sys.modules, fcntl=SimpleNamespace(flock=self.flock, LOCK_EX=2, LOCK_NB=4)))
        stack.enter_context(patch("builtins.open", mock_open()))

    def test_plan_and_install_only_through_original_script(self):
        with patch.object(panel, "install", return_value=0) as install:
            self.assertEqual(panel.main(["--install"]), 2)
            install.assert_not_called()
            sys.argv[0] = "asa_panel.py"
            for args, apply in ((["--plan"], False), (["--install"], True)):
                self.assertEqual(panel.main(args), 0)
                install.assert_called_with(panel.SCHOOL, apply)
            self.assertEqual(panel.main(["update"]), 2)

    def test_reject_foreign_host_wrong_wrapper_and_nonroot(self):
        for host, uid in (("elsewhere", 0), ("asa-school-test-01", 0), ("asa-school-01", 1000)):
            self.hostname.return_value = host
            self.uid.return_value = uid
            self.assertEqual(panel.main(["update"]), 2)
        self.unit.assert_not_called()
        self.launch.assert_not_called()

    def test_reject_untrusted_flags(self):
        for args in ([], ["update", "--root", "/tmp"], ["update", "--deployment-digest", "sha256:bad"],
                     ["check", "--profile", "dev"], ["status", "extra"], ["--launcher-verify", "/tmp"]):
            self.assertEqual(panel.main(args), 2)
        self.unit.assert_not_called()
        self.launch.assert_not_called()

    def test_busy_before_or_after_lock_only_observes(self):
        for states in (["running"], ["idle", "running"]):
            self.unit.side_effect = states
            self.assertEqual(panel.main(["update"]), 0)
            self.report.assert_called_with(panel.SCHOOL)
            self.launch.assert_not_called()

    def test_duplicate_submitter_lock(self):
        self.flock.side_effect = BlockingIOError
        self.assertNotEqual(panel.main(["update"]), 0)
        self.launch.assert_not_called()

    def test_happy_path_and_test_profile_rejects_pinned_update(self):
        digest = ["update", "--deployment-digest", "sha256:" + "a" * 64]
        self.assertEqual(panel.main(digest), 0)
        self.launch.assert_called_once_with(panel.SCHOOL, digest)
        self.hostname.return_value = "asa-school-test-01"
        sys.argv[0] = "asa-test"
        self.assertEqual(panel.main(digest), 2)
        self.assertEqual(panel.main(["update"]), 0)
        self.launch.assert_called_with(panel.TEST, ["update"])


if __name__ == "__main__":
    unittest.main()
