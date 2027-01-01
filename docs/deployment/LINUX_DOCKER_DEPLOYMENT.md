# Linux Docker deployment

## Первая установка на чистую Ubuntu одной командой

В проверенной копии репозитория запустите из корня

```bash
sudo bash tools/install-linux.sh --apply
```

Для проверки хоста без изменений замените `--apply` на `--plan`. Если на целевом
сервере нет Git, достаточно передать ему один файл [install-linux.sh](../../tools/install-linux.sh).
На компьютере с доверенной копией репозитория закрепите полный SHA проверенного
коммита установщика и выгрузите файл из Git, исключая местные правки.

```bash
revision=$(git rev-parse --verify 'HEAD^{commit}') &&
git show "$revision:tools/install-linux.sh" > install-linux.sh &&
printf 'Коммит установщика %s\n' "$revision" && sha256sum install-linux.sh
```

После публикации этого коммита можно получить файл по HTTPS на новом сервере.
Укажите полный SHA коммита и контрольную сумму из доверенной копии. Этот вариант
требует `curl` и доступа к исходному файлу на GitHub.

```bash
revision='ВСТАВЬТЕ_40_СИМВОЛОВ_SHA_КОММИТА'
checksum='ВСТАВЬТЕ_64_СИМВОЛА_SHA256_ФАЙЛА'
(
  set -eu
  dir=$(mktemp -d)
  cd "$dir"
  curl -fsS "https://raw.githubusercontent.com/spikeal8-maker/asa-lab/$revision/tools/install-linux.sh" -o install-linux.sh
  printf '%s  install-linux.sh\n' "$checksum" | sha256sum -c -
  sudo bash install-linux.sh --apply
)
```

**Границы поддержки.** Выделенный чистый сервер Ubuntu Server 24.04 LTS amd64
с systemd, правами sudo и штатными репозиториями Ubuntu, включая universe.
Нужны доступ к GitHub, GitHub API, GHCR и Docker Hub, актуальные часы и DNS.
Для первой проверки заложите хотя бы 8 ГиБ RAM и 30 ГиБ свободного места на
SSD, затем добавьте место для данных и резервных копий. Ёмкость под класс
проверяют отдельно. Для входа используйте современный Chrome или Edge.
Установщик откажется работать при обнаружении существующего Docker, ASA Lab
или занятых портов. Не запускайте его на действующих узлах и в контейнере.

**Что будет установлено.** Скрипт ставит Git, Python 3.11+, Docker Engine 28+
и Compose v2 из пакетов Ubuntu, включает автозапуск Docker. Docker создаёт свои
локальные сети и правила маршрутизации. Скрипт фиксирует digest готового
`deployment:stable`, проверяет SHA в истории `origin/main` и результаты CI,
устанавливает production без демонстрационных данных. Коммит установщика и выпуск
приложения могут различаться. В конце проверьте напечатанный SHA и `sudo asa status`.

- Приложение находится в `/srv/asa-lab`, закреплённый менеджер в `/opt/asa-approved-tools`.
  Секреты генерируются автоматически в закрытом `.env`. Сборщик журналов использует
  systemd и отдельную группу `asa-log-readers`. Планировщик обновлений отключён.
- Вход на самом сервере через <http://127.0.0.1:4610>. Scratch использует тот же
  адрес входа. Порты 4613 и 4615 привязаны к loopback, 4611 зарезервирован.
  Скрипт не настраивает публичный домен, TLS, 1Panel и школьные профили.
  Для проверки с ноутбука через уже работающий SSH откройте
  `ssh -N -L 127.0.0.1:4610:127.0.0.1:4610 пользователь@сервер`.
  Проверьте вход, сохранение проекта и повторное открытие в браузере.
- Во время установки держите терминал открытым. При ошибке сохраните код и
  этап, каталог установки, `.env`, `.asa` и тома. Повторный запуск блокируется
  при обнаружении уже созданной установки или Docker. Для диагностики прерванного
  переключения используйте `sudo asa repair-plan`, если команда уже подключена.
  Для штатных обновлений используйте `sudo asa check` и `sudo asa update`.
  См. [эксплуатацию](PORTABLE_OPERATIONS.md) и [резервные копии](DOCKER_BACKUP_RESTORE.md).

Далее приведены отдельные сценарии ручного развёртывания. После автоматической
установки переходить к ним не требуется.

The same Compose model used through WSL2 is portable to a regular x86-64 Linux
Docker host. The production profile serves the Web build through Caddy; it does
not run the Vite development server or publish PostgreSQL and API host ports.

## Host and checkout

Install a current Docker Engine with the Compose plugin and Git. Keep the
checkout on a local Linux filesystem. Node.js, Corepack and PostgreSQL are not
required on the host for a Docker deployment.

```bash
git clone https://github.com/spikeal8-maker/asa-lab.git
cd asa-lab
docker version
docker compose version
```

## Staging environment

Create a private `.env` from `.env.docker.example`, set
`COMPOSE_PROJECT_NAME=asa-lab-staging`, and replace all secrets. Staging
validation fails closed unless these variables are set:

```text
POSTGRES_PASSWORD
MIGRATION_DATABASE_URL
MIGRATION_EXPECT_DATABASE
MIGRATION_CONFIRM
ASA_APP_DB_PASSWORD
APP_DATABASE_URL
```

Use URL-safe passwords. `MIGRATION_DATABASE_URL` must target the exact database
named by `MIGRATION_EXPECT_DATABASE`, and `MIGRATION_CONFIRM` must equal
`APPLY:<that-name>`. The migration runner verifies the connected database before
creating its tracking table or applying SQL. The migration container does not
receive generic `DATABASE_URL`; provisioning and optional dev seed use the same
attested `MIGRATION_DATABASE_URL`. Keep runtime `APP_DATABASE_URL` consistent
with the provisioned runtime-role password. Protect the file:

```bash
cp .env.docker.example .env
chmod 600 .env
```

For a local single-computer installation, use [`QUICK_START.md`](QUICK_START.md)
instead; its helper generates consistent private credentials automatically.

## Production environment

Use the tracked `compose.production.yaml` overlay. In the private `.env`, set a
stable `COMPOSE_PROJECT_NAME` once, set `ASA_SEED_DEV=false`, and configure
`ASA_PUBLIC_WEB_ORIGINS` with the HTTPS origins accepted by the API. Never
rename an existing Compose project during an upgrade: a new name selects a new
PostgreSQL volume and can look like data loss.

The repository contains no production passwords, bot tokens, tunnel credentials
or database dumps. Keep those values in the host-owned `.env` or the deployment
platform's secret store. A local transport overlay such as `compose.frp.yaml`
is ignored by Git and is not part of the portable application stack.

## Deploy

```bash
ASA_COMPOSE_PROFILE=production ./tools/asa-lab.sh doctor
ASA_COMPOSE_PROFILE=production ./tools/asa-lab.sh up
ASA_COMPOSE_PROFILE=production ./tools/asa-lab.sh health
```

The helper records the exact Git revision in the image and derives the expected
schema from the checked-out migration files. `/health/ready` then fails closed
when the running database schema does not match that checkout.

Only Web is published, by default on `127.0.0.1:4610`. PostgreSQL and API stay
on private Compose networks. Put an operator-managed TLS reverse proxy in front
of 4610 when remote access is required; do not switch to host networking and do
not publish PostgreSQL.

The lifecycle is:

1. PostgreSQL becomes healthy.
2. The one-shot migration service applies migrations and provisions the
   least-privileged runtime role.
3. API starts only after migration succeeds.
4. Web starts only after API is healthy.

All application containers are non-root, drop all Linux capabilities, enable
`no-new-privileges`, and use read-only root filesystems. PostgreSQL is non-root,
drops all capabilities, and writes only to its named data volume.

## Upgrade and rollback preparation

Before changing images or source:

```bash
ASA_COMPOSE_PROFILE=production bash tools/docker-update.sh --check
ASA_COMPOSE_PROFILE=production bash tools/docker-update.sh
```

The first command is read-only. The second is run only after an explicit update
decision; it verifies a clean checkout, fast-forward eligibility and exact-SHA
GitHub CI, creates and validates a database backup, updates the stack, and waits
for `/health/ready`. See [`GUARDED_UPDATE.md`](GUARDED_UPDATE.md). Do not replace
this sequence with a bare `git pull` plus `compose up`.

Review the migration job and health output:

```bash
docker compose -f compose.yaml -f compose.production.yaml logs --tail=200 migration api web
docker compose -f compose.yaml -f compose.production.yaml run --rm migration
```

A repeated migration must report zero newly applied migrations.

Stop without deleting persistent data:

```bash
bash tools/docker-down.sh production
```
