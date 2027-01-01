#!/usr/bin/python3 -I
"""One terminal for the two ASA Lab operators. No network listener or Docker access."""
import hashlib
import stat
import tempfile
import datetime
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import textwrap
import time
from typing import NamedTuple


class Site(NamedTuple):
    name: str
    domain: str
    command: str
    unit: str
    log: Path


SCHOOL = Site("Основной", "asa-lab.ru", "asa-school", "asa-school-update.service",
              Path("/var/log/asa-school-update/current.log"))
TEST = Site("Тестовый", "test.asa-lab.ru", "asa-test", "asa101-panel-update.service",
            Path("/srv/asa-h03/updater/status.log"))
SITES = {"asa-school-01": SCHOOL, "asa-school-test-01": TEST}
BACKENDS = Path("/usr/local/libexec/asa-panel")
PHASES = (
    ("Проверка выпуска", ("Проверяю состояние", "Выбираю опубликованный", "Проверяю допуск",
                         "Проверяю стабильный", "Проверяю сборку", "Повторяю проверку GitHub")),
    ("Копия на Яндекс Диске", ("Проверяю полную копию", "Создаю копию на Яндекс")),
    ("Загрузка компонентов", ("Загружаю компоненты", "Проверки GitHub пройдены", "IMAGE ")),
    ("Проверка конфигурации", ("Проверяю совместимость", "Проверены образы", "Проверяю план")),
    ("Резервная копия", ("Создаю и проверяю резервную", "Создаю резервную", "BACKUP exporting")),
    ("Переключение сайта", ("Запускаю новую версию", "Обновляю тестовый", "BACKUP verified")),
    ("Проверка сервисов", ("Проверяю сервисы", "Проверяю сайт", "Проверяю сбор")),
)
HINTS = {
    "DIRTY": "Файлы установки изменены. Сверьте Git с установленной версией. Не очищайте каталог.",
    "LOCKED": "Дождитесь окончания другого обслуживания.",
    "BACKUP": "Проверьте свободное место и резервные копии.",
    "OFFSITE": "Проверьте полную копию и доступ к Яндекс Диску.",
    "CI": "GitHub не подтвердил проверки. Проверьте выпуск и доступный лимит.",
    "FAILED_SWITCH": "Проверьте версию сайта и базы перед повторной установкой.",
    "MAINTENANCE": "Проверьте незавершённое обслуживание.",
}


def field(pattern, body):
    match = re.search(pattern, body, re.M)
    return match[1] if match else ""


def describe(body):
    """Render only known fields. Never replay arbitrary terminal bytes or log lines."""
    current = field(r"^\s*Текущая сборка · ([a-f0-9]{8,40})\b", body)
    current = current or field(r"^Установлено +([a-f0-9]{12})\b", body)
    target = field(r"^\s*Сборка выпуска · ([a-f0-9]{8,40})\b", body)
    target = target or field(r"^Опубликовано +([a-f0-9]{12})\b", body)
    target = target or field(r"^UPDATED ([a-f0-9]{40})\b", body)
    old = field(r"^Установлено[^\n]*?(?:Версия базы|схема) (\d+)", body)
    new = field(r"^(?:Выпуск |Опубликовано |UPDATED )[^\n]*?(?:Версия базы |схема |schema=)(\d+)", body)
    def version(sha, schema):
        return sha[:8] + ("  ·  БД " + schema if schema else "")
    return version(current, old) if current else "", version(target, new) if target else ""


def phase(body):
    title = PHASES[0][0]
    for line in body.splitlines():
        message = re.sub(r"^\[\d+\] ", "", line)
        for label, prefixes in PHASES:
            if message.startswith(prefixes):
                title = label
        if message.startswith("Лимит GitHub"):
            title = "Ожидание GitHub " + field(r"(\d\d:\d\d:\d\d МСК)", message)
        if message.startswith("Установка прервана"):
            title = "Возврат предыдущей версии"
    return title


def up_to_date(body):
    return bool(re.search(
        r"^(?:Установлен актуальный выпуск\.|Сайт отвечает\. Установлен последний доступный выпуск\.|"
        r"Обновление не требуется|Обновлений нет\.|Этот выпуск уже установлен|NO_CHANGE )", body, re.M
    ))


def render(site, body, state, *, color=False, width=64, stamp=""):
    width = max(28, min(width - 1, 68))
    lines = []
    def line(text, style=""):
        for part in textwrap.wrap(text, width) or [""]:
            lines.append(f"\033[{style}m{part}\033[0m" if color and style else part)

    current, target = describe(body)
    latest = up_to_date(body)
    if state == "checked":
        state = "current" if latest else "available" if target else "unknown"
    if state == "done" and latest:
        state = "current"
    labels = {
        "checking": ("◌  Проверяем выпуск", "1;36"),
        "current": ("✓  Установлен актуальный выпуск", "1;32"),
        "available": ("↑  Доступно обновление", "1;36"),
        "running": ("●  " + phase(body), "1;36"),
        "done": ("✓  Обновление завершено", "1;32"),
        "failed": ("✕  Операция остановлена", "1;31"),
        "unknown": ("!  Итог не подтверждён", "1;33"),
        "empty": ("Нет истории установки", "2"),
    }
    line("ASA LAB   /   Обновления", "1;36")
    line(f"{site.name}  ·  {site.domain}", "1")
    line("─" * width, "2;36")
    line(*labels[state])
    if stamp:
        line(stamp, "2")
    if current:
        line(("Было         " if state == "done" else "Установлено  ") + current)
    if target and state != "current":
        line(("Установлено  " if state == "done" else "Выпуск       ") + target, "1")
    if state == "available":
        notes = re.findall(r"^  • ([^\r\n]+)$", body, re.M)
        for note in notes[:4]:
            line("• " + "".join(ch for ch in note if ch.isprintable())[:155])
        if "Полная облачная копия текущей версии подтверждена" in body:
            line("✓  Облачная копия проверена", "32")
        elif "Сначала обновлятор создаст" in body:
            line("Нужна новая облачная копия. Создадим при установке.", "33")
        elif site == TEST:
            line("Перед установкой проверим CI и создадим копию.")
        line("Выберите «Установить обновление».", "1;36")
    if state == "running":
        line("Можно закрыть терминал. Для просмотра хода выберите «Проверить обновления».", "2")
    if state == "done":
        line("Сайт ответил на проверку готовности.")
        if "Локальная резервная копия создана и проверена" in body or "BACKUP verified:" in body:
            line("✓  Локальная копия проверена", "32")
        if "подтвердить не удалось" in body:
            line("Проверьте сбор журналов через sudo asa report.", "33")
    if state == "current" and "последний доступный выпуск" in body:
        line("Проверен опубликованный выпуск. Более новая сборка может ещё проходить проверки.", "2")
    if state in ("unknown", "failed"):
        if body:
            line("Этап  ·  " + phase(body))
        code = field(r"^(?:Код для диагностики — |BLOCKED )([A-Z][A-Z_0-9]{1,48})", body)
        if code:
            line("Код  " + code)
        if site == TEST and ("Лимит GitHub" in body or "не подтвердил успешное" in body):
            code = "CI"
        if site == TEST and "Ошибка docker" in body:
            line("Проверьте PostgreSQL и журнал install.log на VM101.")
        if "Установка прервана" in body:
            line("Запрошен откат. Сверьте работающую версию с предыдущей.")
        line(next((msg for key, msg in HINTS.items() if code.startswith(key)),
                  "Проверьте состояние сайта до повторного запуска."))
        line("Последняя установка  ·  sudo " + site.command + " status", "2")
        line("Журнал установки  ·  " + str(site.log), "2")
    return "\n".join(lines)


def unit(site):
    result = subprocess.run(
        ["/usr/bin/systemctl", "show", site.unit, "-p", "ActiveState", "-p", "Result", "-p", "LoadState"],
        capture_output=True, timeout=10, text=True, check=True,
    )
    fields = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    if fields.get("LoadState") == "not-found" and site == SCHOOL:
        return "idle"
    if fields.get("LoadState") != "loaded" or "ActiveState" not in fields:
        raise RuntimeError("unit unavailable")
    if fields["ActiveState"] == "failed":
        return "failed"
    if fields["ActiveState"] != "inactive":
        return "running"
    return "idle" if fields.get("Result") == "success" else "failed"


def snapshot(site):
    try:
        with site.log.open("rb") as stream:
            meta = os.fstat(stream.fileno())
            if meta.st_size > 65536:
                head = stream.read(2048)
                stream.seek(-63488, os.SEEK_END)
                data = head + b"\n...\n" + stream.read(63488)
            else:
                data = stream.read(65536)
            body = data.decode("utf-8", "replace")
        return (meta.st_ino, meta.st_mtime_ns, meta.st_size), body
    except FileNotFoundError:
        return None, ""


def outcome(site, body, service):
    if service in ("running", "failed"):
        return service
    if not body:
        return "empty"
    if site == SCHOOL:
        match = re.search(r"^ASA_UPDATE_END exit=(\d+) ([0-9a-f-]{36}) ", body, re.M)
        if not match or body.count("ASA_UPDATE_START ") != 1 or body.count("ASA_UPDATE_END ") != 1:
            return "unknown"
        if not body.startswith("ASA_UPDATE_START " + match[2] + " "):
            return "unknown"
        return "done" if match[1] == "0" else "failed"
    if re.search(r"^(Ошибка\.|Установка прервана)", body, re.M):
        return "failed"
    return "done" if ("Обновление установлено." in body or "Обновлений нет." in body) else "unknown"


def show(site, body, state, stamp=""):
    color = sys.stdout.isatty() and os.getenv("TERM", "") not in ("", "dumb") and "NO_COLOR" not in os.environ
    size = shutil.get_terminal_size((64, 24)).columns
    print(render(site, body, state, color=color, width=size, stamp=stamp), flush=True)


def report(site, previous=None, job="", follow=False):
    """Observe the independent service. Losing this terminal cannot stop it."""
    last = None
    start = time.monotonic()
    while True:
        service = unit(site)
        mark, body = snapshot(site)
        fresh = (previous is None or mark != previous) and (not job or "ASA_UPDATE_START " + job + " " in body)
        if not fresh or (service == "running" and not follow
                         and outcome(site, body, "idle") in ("done", "failed")):
            body = ""
        state = outcome(site, body, service)
        if follow and not body and time.monotonic() - start < 8:
            time.sleep(1)
            continue
        if follow and state == "empty":
            state = "unknown"
        if state != "running" or last is None:
            stamp = ""
            if mark and body:
                msk = datetime.timezone(datetime.timedelta(hours=3))
                stamp = datetime.datetime.fromtimestamp(mark[1] / 1e9, msk).strftime("Журнал  %d.%m.%Y  %H:%M МСК")
            show(site, body, state, stamp)
        elif last != phase(body):
            elapsed = int(time.monotonic() - start)
            print(f"  {elapsed // 60:02d}:{elapsed % 60:02d}  →  {phase(body)}", flush=True)
        if state != "running" or not follow:
            return int(state in ("failed", "unknown"))
        last = phase(body)
        time.sleep(3)


def launch(site, args):
    previous, _ = snapshot(site)
    if site == SCHOOL:
        # The installed detached launcher retains the signed-off GFS and OCI path.
        cmd = [str(BACKENDS / site.command), *args]
    else:
        cmd = ["/usr/bin/systemctl", "start", "--no-block", site.unit]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    job = field(r"Задание ([a-f0-9-]{36}) принято", result.stdout) if site == SCHOOL else ""
    if result.returncode or (site == SCHOOL and not job):
        print("Запуск не подтверждён. Проверьте sudo " + site.command + " status.")
        return 1
    print("Задание принято. Установку выполняет сервер.", flush=True)
    return report(site, previous, job, follow=True)


LAUNCHERS = {
    SCHOOL: "e961a4e2abcc702a3733cc465822cd7462a749e5f1f510074f54d79a4f0984ef",
    TEST: "9db3a167d1b43f2c1fd5f9682ebf47855a7ab459f320abf67984f6bcd92b9f7f",
}


def trusted(path, directory=False):
    st = path.lstat()
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    if not kind(st.st_mode) or st.st_uid or st.st_mode & 0o022 or path.resolve() != path:
        raise RuntimeError("untrusted path")


def publish(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        stream.write(content)
        stream.flush()
        os.fchmod(stream.fileno(), 0o755)
        os.fsync(stream.fileno())
    os.replace(stream.name, path)


def replacement_allowed(site, old, driver, approved):
    digest = hashlib.sha256(old).hexdigest()
    if digest == LAUNCHERS[site]:
        return
    if not driver or digest != approved:
        raise RuntimeError("unknown launcher")


def install(site, apply, approved=None):
    """Keep the original host driver, replace just the two existing button entry points."""
    import fcntl
    source = Path(__file__).absolute()
    dest = Path("/usr/local/bin") / site.command
    driver = BACKENDS / site.command
    for parent in (Path("/usr"), Path("/usr/local"), dest.parent):
        trusted(parent, True)
    trusted(dest)
    if unit(site) == "running":
        raise RuntimeError("active update")
    old = dest.read_bytes()
    trusted(source)
    for parent in source.parents:
        trusted(parent, True)
    new = source.read_bytes()
    if not new.startswith(b"#!/usr/bin/python3 -I\n"):
        raise RuntimeError("unexpected script format")
    if driver.exists() or driver.is_symlink():
        trusted(BACKENDS.parent, True)
        trusted(BACKENDS, True)
        trusted(driver)
        if hashlib.sha256(driver.read_bytes()).hexdigest() != LAUNCHERS[site]:
            raise RuntimeError("unknown driver")
        if new == old:
            print("Уже установлено.")
            return 0
    replacement_allowed(site, old, driver.exists(), approved)
    print(f"{site.domain}  ·  {dest}  →  {driver}")
    if not apply:
        return 0
    with open("/run/asa-panel-submit.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for directory in (BACKENDS.parent, BACKENDS):
            directory.mkdir(mode=0o755, exist_ok=True)
            trusted(directory, True)
        if dest.read_bytes() != old or unit(site) == "running":
            raise RuntimeError("changed during install")
        if not driver.exists():
            publish(driver, old)
        if hashlib.sha256(driver.read_bytes()).hexdigest() != LAUNCHERS[site]:
            raise RuntimeError("conflict")
        publish(dest, new)
        try:
            if site == SCHOOL:
                subprocess.run([str(dest), "--launcher-verify", "/srv/asa-lab"], check=True, timeout=15)
            # A failed earlier update must remain visible and must not prevent UI installation.
            probe = subprocess.run([str(dest), "status"], capture_output=True, timeout=15)
            if probe.returncode not in (0, 1) or b"ASA LAB" not in probe.stdout:
                raise RuntimeError("installed UI failed its self-test")
        except BaseException:
            publish(dest, old)
            raise
    print("Команды 1Panel подключены.")
    return 0


def main(args):
    site = SITES.get(socket.gethostname())
    if site and os.geteuid() == 0 and Path(sys.argv[0]).name == "asa_panel.py":
        if args[:1] not in (["--plan"], ["--install"]):
            return 2
        if len(args) == 1:
            return install(site, args[0] == "--install")
        if len(args) == 3 and args[1] == "--from-sha256" and re.fullmatch(r"[a-f0-9]{64}", args[2]):
            return install(site, args[0] == "--install", args[2])
        return 2
    if not site or Path(sys.argv[0]).name != site.command or os.geteuid() != 0:
        print("Откройте терминал нужного сервера и используйте sudo.")
        return 2
    os.environ["PATH"] = "/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    if site == SCHOOL and args in (["--launcher-verify"], ["--launcher-verify", "/srv/asa-lab"],
                                   ["check", "--verbose"]):
        os.execv("/usr/local/bin/asa", ["asa", *args])
    if args == ["status"]:
        return report(site)
    advanced = site == SCHOOL and (args == ["update", "--verbose"] or
        (len(args) == 3 and args[:2] == ["update", "--deployment-digest"]
         and re.fullmatch(r"sha256:[a-f0-9]{64}", args[2])))
    if args not in (["check"], ["update"]) and not advanced:
        print(f"sudo {site.command} check | update | status")
        return 2
    if unit(site) == "running":
        return report(site)
    if args[0] == "update":
        import fcntl
        with open("/run/asa-panel-submit.lock", "a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("Установка уже запускается. Откройте «Проверить обновления».")
                return 1
            if unit(site) == "running":
                return report(site)
            return launch(site, args)
    print(f"Проверяем выпуск  ·  {site.domain} …", flush=True)
    result = subprocess.run([str(BACKENDS / site.command), "check"], text=True, capture_output=True)
    state = "failed" if result.returncode else "checked"
    show(site, result.stdout + "\n" + result.stderr, state)
    if not result.returncode and not describe(result.stdout)[1] and not up_to_date(result.stdout):
        return 1
    return result.returncode


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (BrokenPipeError, KeyboardInterrupt):
        sys.exit(130)
    except (OSError, RuntimeError, subprocess.SubprocessError):
        print("Не удалось проверить состояние. Не повторяйте установку до проверки службы.", file=sys.stderr)
        sys.exit(1)
