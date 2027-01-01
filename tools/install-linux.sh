#!/bin/bash
# Standalone first install only. Never source an existing checkout, .env or shell profile.
set -eu
exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 \
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 \
  /bin/bash --noprofile --norc -s -- "$@" <<'ASA_BOOTSTRAP'
set -euo pipefail
umask 077
stop() { echo "ASA · $*" >&2; exit 2; }
absent() { [[ ! -e "$1" && ! -L "$1" ]] || stop "Уже существует $1. Ничего не заменяю."; }
trusted() {
  [[ -d "$1" && ! -L "$1" && $(stat -c %u "$1") == 0 ]] &&
    (( (8#$(stat -c %a "$1") & 0022) == 0 )) || stop "Небезопасный каталог $1."
}
preflight() {
  [[ $EUID == 0 && $(id -g) == 0 ]] || stop 'Запустите через sudo.'
  [[ $(uname -m) == x86_64 && $(dpkg --print-architecture) == amd64 ]] ||
    stop 'Нужна архитектура amd64.'
  grep -qx 'ID=ubuntu' /etc/os-release && grep -qx 'VERSION_ID="24.04"' /etc/os-release ||
    stop 'Поддерживается Ubuntu Server 24.04 LTS.'
  [[ $(cat /proc/1/comm) == systemd && -d /run/systemd/system ]] ||
    stop 'Требуется загруженная система с systemd.'
  if systemd-detect-virt --container --quiet; then stop 'Установка внутри контейнера не поддерживается.'; fi
  for folder in / /root /opt /srv /usr /usr/local /usr/local/bin /var /var/lib /run; do trusted "$folder"; done
  for path in /srv/asa-lab /opt/asa-approved-tools /usr/local/bin/asa /usr/local/bin/asa-school \
    /usr/local/bin/asa-test /etc/systemd/system/asa-log-collector*.service /etc/asa-lab \
    /var/lib/docker /var/lib/containerd /var/lib/containers /var/snap/docker /etc/docker \
    /etc/containerd /root/.docker /run/docker.sock /run/docker /run/containerd /snap/bin/docker \
    /etc/systemd/system/docker.* /etc/systemd/system/containerd.*; do absent "$path"; done
  for tool in docker dockerd containerd podman asa; do
    if PATH="$PATH:/usr/local/bin:/usr/local/sbin" command -v "$tool" >/dev/null; then
      stop "На хосте уже есть $tool. Нужна чистая машина."
    fi
  done
  for group in docker asa-log-readers; do
    if getent group "$group" >/dev/null; then stop "Уже есть группа $group."; fi
  done
  for port in 4610 4611 4613 4615; do
    printf -v key ':%04X$' "$port"
    for table in /proc/net/tcp /proc/net/tcp6; do
      if [[ -e "$table" ]]; then
        awk -v key="$key" '$2 ~ key {busy=1} END {exit busy}' "$table" ||
          stop "TCP-порт $port занят или недоступен."
      fi
    done
  done
}

install() {
  export DEBIAN_FRONTEND=noninteractive
  echo 'ASA · Подготавливаю Git, Python, Docker и Compose из репозиториев Ubuntu.'
  (
    umask 022
    apt-get -o APT::Update::Error-Mode=any -o Acquire::Retries=2 update
    apt-get -y --no-install-recommends --no-upgrade --no-remove install \
      ca-certificates git python3 docker.io docker-compose-v2
  )
  systemctl enable --now docker.service
  busctl --system --json=short --version >/dev/null
  /usr/bin/python3 -I -B - <<'PY'
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path('/srv/asa-lab')
TOOLS = Path('/opt/asa-approved-tools')
PROJECT = 'asa-lab-production'
REPO = 'https://github.com/spikeal8-maker/asa-lab.git'
DEPLOYMENT = 'ghcr.io/spikeal8-maker/asa-lab/deployment'


def require(ok, message):
    if not ok:
        raise SystemExit('ASA · ' + message)


def read(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE).strip()


def call(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def check_engine():
    require(sys.version_info >= (3, 11), 'Нужен Python 3.11 или новее.')
    engine = read('docker', 'version', '--format', '{{.Server.Os}}/{{.Server.Arch}} {{.Server.Version}}')
    version = re.fullmatch(r'linux/amd64 (\d+)\..+', engine)
    require(version and int(version[1]) >= 28, 'Нужен Docker Engine 28+ на Linux amd64.')
    require(read('docker', 'compose', 'version', '--short').lstrip('v').startswith('2.'),
            'Нужен Docker Compose v2.')
    for args in (('ps', '-aq'), ('volume', 'ls', '-q'), ('image', 'ls', '-aq'),
                 ('network', 'ls', '-q', '--filter', 'type=custom')):
        require(not read('docker', *args), 'Docker не пуст. Установка остановлена.')


def select():
    output = read('docker', 'pull', DEPLOYMENT + ':stable')
    digests = re.findall(r'^Digest: (sha256:[0-9a-f]{64})$', output, re.MULTILINE)
    require(len(digests) == 1, 'Не удалось однозначно определить digest stable.')
    digest, = digests
    # Read the manifest by digest. Never execute the manifest container.
    cid = read('docker', 'create', '--network', 'none', DEPLOYMENT + '@' + digest, '/not-executed')
    require(re.fullmatch('[a-f0-9]{64}', cid), 'Неожиданный идентификатор контейнера манифеста.')
    try:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'release.json'
            read('docker', 'cp', cid + ':/release.json', path)
            require(not path.is_symlink() and path.is_file() and path.stat().st_size < 65536,
                    'Файл выпуска не прошёл проверку.')
            release = json.loads(path.read_bytes())
    finally:
        read('docker', 'rm', cid)
    require(release.get('repository') == 'spikeal8-maker/asa-lab'
            and release.get('platform') == 'linux/amd64'
            and re.fullmatch('[a-f0-9]{40}', release.get('revision', '')),
            'Неверный источник, платформа или SHA выпуска.')
    return digest, release


def checkout(path, revision):
    # No shallow history. Future updates must be able to prove ancestry.
    path.mkdir(mode=0o700)
    call('git', 'clone', '--quiet', '--single-branch', '--branch', 'main', '--filter=blob:none',
         '--no-checkout', '--no-tags', REPO, path)
    call('git', '-C', path, 'merge-base', '--is-ancestor', revision, 'refs/remotes/origin/main')
    if path == TOOLS:
        call('git', '-C', path, 'sparse-checkout', 'set', '--cone', 'tools')
    call('git', '-C', path, 'switch', '--quiet', '--detach', revision)
    require(read('git', '-C', path, 'rev-parse', 'HEAD') == revision, 'Не совпал SHA исходников.')


def check_ports(config):
    expected = {('web', '4610', 8080), ('web', '4615', 8081), ('scratch', '4613', 8080)}
    for name, service in config['services'].items():
        require('network_mode' not in service, 'Неподдерживаемый режим сети Compose.')
        for port in service.get('ports', []):
            binding = (name, str(port.get('published')), port.get('target'))
            require(port.get('host_ip') == '127.0.0.1' and port.get('protocol', 'tcp') == 'tcp'
                    and binding in expected, 'Публикация порта выходит за пределы локальной установки.')
            expected.remove(binding)
    require(not expected, 'Не найдены обязательные локальные порты веб-сервера и Scratch.')


def setup():
    check_engine()
    digest, release = select()
    revision = release['revision']
    print('ASA · stable', revision, digest, flush=True)
    checkout(TOOLS, revision)
    sys.path.insert(0, str(TOOLS / 'tools'))
    from deployment.contracts import validate_release
    from deployment.releases import assert_ci
    from deployment.fresh_install import check_reserved_port
    from asa_manager import first_environment

    assert_ci(validate_release(release))
    checkout(ROOT, revision)
    os.chdir(ROOT)
    # Evaluate the real production overlay without writing real credentials or
    # rendering resolved Compose secrets to the terminal.
    with tempfile.TemporaryDirectory() as directory:
        first_environment(Path(directory), 'production', project=PROJECT)
        config = read('docker', 'compose', '--env-file', Path(directory) / '.env',
                      '-f', 'compose.yaml', '-f', 'compose.production.yaml', 'config', '--format', 'json')
        check_ports(json.loads(config))
    for port in (4610, 4611, 4613, 4615):
        check_reserved_port(port)
    call('groupadd', '--system', 'asa-log-readers')
    import grp
    gid = grp.getgrnam('asa-log-readers').gr_gid
    require(gid > 0 and gid != os.stat('/run/docker.sock').st_gid, 'Ошибка группы чтения журналов.')
    require(not os.path.lexists('.env') and not os.path.lexists('.asa'), 'Найдены настройки ASA Lab.')
    call('/usr/bin/python3', '-E', '-s', '-B', TOOLS / 'tools/asa_manager.py', 'install',
         '--root', ROOT, '--profile', 'production', '--install-project', PROJECT,
         '--install-web-port', '4610', '--install-blocks-port', '4613',
         '--collector-mode', 'system-root', '--collector-reader-gid', str(gid),
         '--deployment-digest', digest, '--human')
    installed = json.loads((ROOT / '.asa/installed-release.json').read_bytes())
    require(installed == release, 'Проверка установленного манифеста не пройдена.')
    require(not os.path.lexists('/usr/local/bin/asa'), 'Команда asa уже занята.')
    call('/bin/sh', TOOLS / 'tools/install-asa-command.sh', '--production',
         env={**os.environ, 'ASA_INSTALL_ROOT': str(ROOT)})
    require(read('/usr/local/bin/asa', '--launcher-verify', ROOT) == 'ASA_LAUNCHER_FORWARD_V1',
            'Не подтверждена привязка команды asa.')
    print('ASA · Установлен', revision, '· http://127.0.0.1:4610 · sudo asa status')


try:
    setup()
except subprocess.CalledProcessError as e:
    raise SystemExit(f'ASA · Сбой {Path(e.cmd[0]).name}, код {e.returncode}. Проверьте предыдущий этап.') from None
except Exception as e:
    raise SystemExit('ASA · Проверка не пройдена. Код ' + str(getattr(e, 'code', type(e).__name__))) from None
PY
}

case "$#:${1:-}" in
  0:|1:--plan) mode=plan ;;
  1:--apply) mode=apply ;;
  *) stop 'Используйте sudo bash install-linux.sh [--plan|--apply].' ;;
esac
cd /
preflight
if [[ $mode == plan ]]; then
  echo 'ASA · Хост прошёл предварительную проверку. С --apply будут установлены пакеты и локальный выпуск.'
  exit 0
fi
exec 9>/run/asa-linux-install.lock
flock -n 9 || stop 'Установка уже выполняется.'
preflight
trap 'echo "ASA · Установка прервана. Сохраните каталоги и данные, не запускайте повторно вслепую." >&2' ERR
install </dev/null
ASA_BOOTSTRAP
