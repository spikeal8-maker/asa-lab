#!/usr/bin/python3 -I
"""One terminal for the two ASA Lab operators. No network listener or Docker access."""
import hashlib
import http.client
import json
import stat
import tempfile
import datetime
from functools import lru_cache
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import textwrap
import threading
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
CACHE = Path("/var/cache/asa-panel")
REPO = "spikeal8-maker/asa-lab"
REV = re.compile(r"[a-f0-9]{8,40}")
FULL_REV = re.compile(r"[a-f0-9]{40}")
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


def revisions(body):
    current = field(r"^\s*Текущая сборка · ([a-f0-9]{8,40})\b", body)
    current = current or field(r"^Установлено +([a-f0-9]{12})\b", body)
    target = field(r"^\s*Сборка выпуска · ([a-f0-9]{8,40})\b", body)
    target = target or field(r"^Опубликовано +([a-f0-9]{12})\b", body)
    target = target or field(r"^UPDATED ([a-f0-9]{40})\b", body)
    return current, target


def describe(body):
    """Render only known fields. Never replay arbitrary terminal bytes or log lines."""
    current, target = revisions(body)
    old = field(r"^Установлено[^\n]*?(?:Версия базы|схема) (\d+)", body)
    new = field(r"^(?:Выпуск |Опубликовано |UPDATED )[^\n]*?(?:Версия базы |схема |schema=)(\d+)", body)
    def version(sha, schema):
        return sha[:8] + ("  ·  БД " + schema if schema else "")
    return version(current, old) if current else "", version(target, new) if target else ""


class Changes(NamedTuple):
    previous: str
    target: str
    titles: tuple = ()
    # A missing first parent marks a partial range. Never label this list complete.
    missing: str = ""
    label: str = "Изменения"


def title(message, revision):
    subject, _, body = message.partition("\n")
    merge = re.fullmatch(r"Merge pull request #([0-9]+) from .+", subject.strip())
    if merge:
        heading = next((part.strip() for part in body.splitlines() if part.strip()), "")
        subject = f"{heading or 'Изменение'} (#{merge[1]})"
    clean = " ".join("".join(ch for ch in subject if ch.isprintable()).split())
    return clean or "Коммит " + revision[:12]


def local_changes(changes):
    # Only the managed checkout. No shell, fetch, user Git settings or signing helpers.
    result = subprocess.run(
        ["/usr/bin/git", "--no-replace-objects", "-C", "/srv/asa-lab", "log",
         "--first-parent", "--no-show-signature", "--no-notes", "-z", "--format=%H%x00%P%x00%B",
         f"{changes.previous}..{changes.target}", "--"],
        env={"PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
             "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": "", "GIT_OPTIONAL_LOCKS": "0"},
        stdin=subprocess.DEVNULL, capture_output=True, timeout=2, check=True,
    )
    fields = result.stdout.decode("utf-8", "replace").split("\0")
    cursor, titles = changes.target, []
    for i in range(0, len(fields) - 1, 3):
        sha, parents, message = fields[i:i + 3]
        cursor_ok = FULL_REV.fullmatch(sha) and sha.startswith(cursor)
        cursor = parents.partition(" ")[0]
        if not cursor_ok or not FULL_REV.fullmatch(cursor):
            raise ValueError("unexpected Git history")
        titles.append(title(message, sha))
    if not titles or not cursor.startswith(changes.previous):
        raise ValueError("incomplete Git history")
    return Changes(changes.previous, changes.target, tuple(reversed(titles)))


def github_page(revision):
    if not REV.fullmatch(revision):
        raise ValueError("unexpected revision")
    # Fixed public API. No credentials, proxies, redirects, file diffs or per-PR requests.
    client = http.client.HTTPSConnection("api.github.com", timeout=2)
    try:
        client.request("GET", f"/repos/{REPO}/commits?sha={revision}&per_page=100",
                       headers={"User-Agent": "asa-panel"})
        response = client.getresponse()
        if response.status != 200:
            raise ValueError("commit history unavailable")
        rows = json.loads(response.read(2_000_000))
        if not isinstance(rows, list) or not 1 <= len(rows) <= 100:
            raise ValueError("unexpected history")
        return rows, int(response.getheader("X-RateLimit-Remaining", "0"))
    finally:
        client.close()


def extend_changes(changes, rows):
    """Follow parents[0], ignoring unrelated branch commits in the same API page."""
    cursor = changes.missing
    records = {row["sha"]: row for row in rows}
    start = rows[0]["sha"]
    if not FULL_REV.fullmatch(start) or not start.startswith(cursor):
        raise ValueError("different release")
    cursor, titles = start, []
    while cursor in records and not cursor.startswith(changes.previous):
        record = records.pop(cursor)
        titles.append(title(record["commit"]["message"], cursor))
        cursor = record["parents"][0]["sha"]
        if not FULL_REV.fullmatch(cursor):
            raise ValueError("invalid parent")
    missing = "" if cursor.startswith(changes.previous) else cursor
    return changes._replace(titles=tuple(reversed(titles)) + changes.titles, missing=missing)


@lru_cache(maxsize=4)
def lookup(site, changes):
    if site == SCHOOL:
        try:
            return local_changes(changes)
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    # A slow DNS resolver must not stall status, installer self-test or the observer.
    deadline = time.monotonic() + 4
    result = [changes]

    def collect():
        try:
            for _ in range(3):
                if time.monotonic() >= deadline:
                    break
                rows, remaining = github_page(result[-1].missing)
                result.append(extend_changes(result[-1], rows))
                if not result[-1].missing or remaining < 15:
                    break
        except (OSError, http.client.HTTPException, ValueError, TypeError, KeyError,
                IndexError, AttributeError, RecursionError):
            pass

    worker = threading.Thread(target=collect, daemon=True)
    worker.start()
    worker.join(4)
    return result[-1]


def cache_file(site, key):
    trusted(CACHE.parent, True)
    CACHE.mkdir(mode=0o700, exist_ok=True)
    trusted(CACHE, True)
    if CACHE.stat().st_mode & 0o077:
        raise RuntimeError("public cache")
    return CACHE / f"{site.command}-{key}.json"


def cached(site, key):
    try:
        path = cache_file(site, key)
        trusted(path)
        meta = path.stat()
        if meta.st_size <= 2_000_000 and not meta.st_mode & 0o077:
            previous, target, titles, missing = json.loads(path.read_text(encoding="utf-8"))
            if (REV.fullmatch(previous) and REV.fullmatch(target) and previous != target
                    and (missing == "" or REV.fullmatch(missing)) and isinstance(titles, list)
                    and (titles or missing) and all(t and t.isprintable() for t in titles)):
                return Changes(previous, target, tuple(titles), missing), time.time() - meta.st_mtime
    except (OSError, RuntimeError, TypeError, ValueError, AttributeError):
        pass
    return None, None


def remember(site, key, changes):
    temporary = None
    try:
        path = cache_file(site, key)
        data = json.dumps(changes[:4], ensure_ascii=False).encode("utf-8")
        if len(data) <= 2_000_000:
            with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, path)
    except (OSError, RuntimeError):
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass  # The cache is optional and never controls installation.


def release_titles(site, body, state, *, preview=False):
    previous, target = revisions(body)
    latest = up_to_date(body) and state in ("done", "checked")
    if not (latest or preview or (previous and target and previous != target)):
        return None
    applied, applied_age = cached(site, "applied")
    if latest:
        # A later no-op can overwrite the service log, but not the last successful range.
        if applied and previous and applied.target == previous and not applied.missing:
            return applied._replace(label="Последнее обновление")
        _, log = snapshot(site)
        start, end = revisions(log)
        if start and end == previous and start != end and outcome(site, log, "idle") == "done":
            previous, target = start, end
        elif applied and previous and applied.target == previous:
            previous, target = applied.previous, applied.target
        else:
            return None
    if not previous or not target or previous == target:
        if preview and state == "running":
            pending, age = cached(site, "pending")
            if (pending and 0 <= age < 1800 and (applied_age is None or age < applied_age)
                    and (not previous or previous == pending.previous)
                    and (not target or target == pending.target)):
                return pending._replace(label=f"По последней проверке · {pending.target}")
        return None
    if applied and applied[:2] == (previous, target):
        changes, age = applied, applied_age
    else:
        changes, age = cached(site, "pending")
        if not changes or changes[:2] != (previous, target):
            changes, age = Changes(previous, target, (), target), None
    refresh = changes.missing and (age is None or age >= 900)
    if refresh:
        changes = lookup(site, changes)
    if latest or state == "done":
        if refresh or changes != applied:
            remember(site, "applied", changes)
    elif refresh or (state == "checked" and not changes.missing and age >= 1800):
        remember(site, "pending", changes)
    return changes._replace(label="Последнее обновление") if latest else changes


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


def render(site, body, state, *, color=False, width=64, stamp="", changes=None):
    width = max(28, min(width - 1, 68))
    lines = []
    def line(text, style="", *, indent=""):
        for part in textwrap.wrap(text, width, subsequent_indent=indent) or [""]:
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
    if changes:
        titles = changes.titles
        if changes.missing and not titles:
            notes = field(r"^Изменения в этом обновлении\r?\n((?:  • [^\r\n]+(?:\r?\n|$))+)", body)
            titles = tuple(title(note[4:], changes.target) for note in notes.split("\n") if note)
        if titles:
            count = f"  ·  {len(titles)}" if not changes.missing else "  ·  неполный список"
            line(changes.label + count, "1")
            for number, name in enumerate(titles, 1):
                line(f"{number}. {name}", indent=" " * (len(str(number)) + 2))
        if changes.missing:
            line("Полный список названий пока недоступен. Сравнить версии на GitHub", "33")
            lines.append(f"https://github.com/{REPO}/compare/{changes.previous}...{changes.target}")
    elif state == "running" and not target:
        line("Названия изменений появятся после выбора выпуска.", "2")
    if state == "available":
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
                head = stream.read(32768)
                stream.seek(-32768, os.SEEK_END)
                data = head + b"\n...\n" + stream.read(32768)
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


def show(site, body, state, stamp="", *, preview=False):
    color = sys.stdout.isatty() and os.getenv("TERM", "") not in ("", "dumb") and "NO_COLOR" not in os.environ
    size = shutil.get_terminal_size((64, 24)).columns
    try:
        changes = release_titles(site, body, state, preview=preview)
    except (OSError, RuntimeError, subprocess.SubprocessError):
        previous, target = revisions(body)
        changes = (Changes(previous, target, (), target)
                   if previous and target and previous != target and not up_to_date(body) else None)
    print(render(site, body, state, color=color, width=size, stamp=stamp, changes=changes), flush=True)


def report(site, previous=None, job="", follow=False, *, preview=False):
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
            if preview and last is None:
                show(site, "", "running", preview=True)
                last = (phase(""), ("", ""))
            time.sleep(1)
            continue
        if follow and state == "empty":
            state = "unknown"
        pair = revisions(body)
        if state != "running" or last is None or (all(pair) and pair != last[1]):
            stamp = ""
            if mark and body:
                msk = datetime.timezone(datetime.timedelta(hours=3))
                # Windows strftime can only encode its format in the active locale.
                modified = datetime.datetime.fromtimestamp(mark[1] / 1e9, msk)
                stamp = f"Журнал  {modified:%d.%m.%Y  %H:%M} МСК"
            show(site, body, state, stamp, preview=preview and last is None)
        elif last[0] != phase(body):
            elapsed = int(time.monotonic() - start)
            print(f"  {elapsed // 60:02d}:{elapsed % 60:02d}  →  {phase(body)}", flush=True)
        if state != "running" or not follow:
            return int(state in ("failed", "unknown"))
        last = (phase(body), pair)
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
    return report(site, previous, job, follow=True, preview=args == ["update"])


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
