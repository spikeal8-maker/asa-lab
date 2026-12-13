"""Report release progress without granting installation authority."""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.request

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from deployment.contracts import REPOSITORY, require, validate_release

VERIFY_STEP = "Verify published stable manifest"
WORKFLOW = "portable-release.yml"
GENERAL = "spec-validation.yml"
SHA = re.compile("[0-9a-f]{40}")


def public_api(path):
    # No credentials on the operator's advisory path. Never block a no-op on CI.
    request = urllib.request.Request(f"https://api.github.com/repos/{REPOSITORY}/{path}",
                                     headers={"User-Agent": "asa-release-progress"})
    with urllib.request.urlopen(request, timeout=3) as response:
        return json.loads(response.read(1024 * 1024))


def latest(get, workflow, sha):
    query = "branch=main&per_page=20"
    if workflow == GENERAL:
        query += f"&event=push&head_sha={sha}"
    runs = get(f"actions/workflows/{workflow}/runs?{query}")["workflow_runs"]
    # workflow_run.head_sha is the workflow checkout. Only the exact release
    # title identifies the source when several merges arrive in quick succession.
    for run in runs:
        if run["path"] != f".github/workflows/{workflow}" or run["head_branch"] != "main":
            continue
        if workflow == GENERAL:
            if run["event"] == "push" and run["head_sha"] == sha:
                return run
        elif (run["event"] in ("workflow_run", "workflow_dispatch")
              and run["display_title"] == f"Release {sha}"):
            return run
    return None


def progress(stable):
    """Informational only. The installed version and selected digest stay fixed."""
    try:
        branch = public_api("branches/main")
        sha = branch["commit"]["sha"]
        if branch["name"] != "main" or not SHA.fullmatch(sha):
            raise ValueError("Unexpected branch")
        if sha == stable:
            return None
        general = latest(public_api, GENERAL, sha)
        if not general or general["status"] != "completed":
            return f"Изменения {sha[:8]} проходят проверку. Выпуск ещё не готов."
        if general["conclusion"] != "success":
            return f"Проверка изменений {sha[:8]} не завершилась успешно. Выпуск не готов."
        release = latest(public_api, WORKFLOW, sha)
        if not release:
            return f"Изменения {sha[:8]} проверены. Публикация пока не подтверждена."
        if release["status"] != "completed":
            return f"Готовится обновление {sha[:8]}. Сборка или публикация ещё идёт."
        if release["conclusion"] == "success":
            return f"Выпуск {sha[:8]} завершён, но канал обновлений ещё его не подтвердил. Повторите проверку."
        return f"Выпуск {sha[:8]} не завершился успешно. Доступна предыдущая версия."
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError, RecursionError):
        return "Не удалось узнать состояние следующего выпуска. Проверьте позже."


def verify_channel():
    """Called by the publish job, including when a later release won the race."""
    from deployment.publication import canonical_main, is_ancestor
    from deployment.releases import discover_release

    candidate = validate_release(json.loads(Path(".asa/release/release.json").read_text(encoding="utf-8")))
    target = os.environ["ASA_BUILD_REVISION"]
    require(candidate["revision"] == target, "RELEASE_SOURCE", "Unexpected build revision.")
    stable = discover_release()
    published = stable["revision"]
    if os.environ["PROMOTED"] == "true":
        require(stable == candidate, "RELEASE_SOURCE", "Published manifest differs from the verified build.")
    else:
        require(os.environ["PROMOTED"] == "false" and is_ancestor(target, published)
                and is_ancestor(published, canonical_main()), "RELEASE_SOURCE",
                "The stable channel does not include this change.")
    message = f"Verified stable `{published}` covers main revision `{target}`."
    print(message)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as report:
        print(message, file=report)


def agent_api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{REPOSITORY}/{path}"], timeout=30))


def confirmed(run, get):
    if not run or run["status"] != "completed" or run["conclusion"] != "success":
        return False
    jobs = get(f"actions/runs/{int(run['id'])}/attempts/{int(run['run_attempt'])}/jobs?per_page=100")
    return any(job["name"] == "publish" and job["conclusion"] == "success"
               and any(step["name"] == VERIFY_STEP and step["conclusion"] == "success"
                       for step in job["steps"]) for job in jobs["jobs"])


def check_agent(sha):
    if not SHA.fullmatch(sha):
        raise ValueError("Expected the full main SHA")
    run = latest(agent_api, WORKFLOW, sha)
    if confirmed(run, agent_api):
        print(f"STABLE_VERIFIED {sha} https://github.com/{REPOSITORY}/actions/runs/{run['id']}")
        return 0
    general = latest(agent_api, GENERAL, sha)
    for name, item in (("general", general), ("release", run)):
        if item:
            print(name, item.get("conclusion") or item["status"],
                  f"https://github.com/{REPOSITORY}/actions/runs/{item['id']}")
        else:
            print(name, "not found")
    print("STABLE_UNCONFIRMED", sha)
    return 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--verify-channel", action="store_true")
    mode.add_argument("--check", metavar="MAIN_SHA")
    arguments = parser.parse_args()
    if arguments.verify_channel:
        verify_channel()
    else:
        sys.exit(check_agent(arguments.check))
