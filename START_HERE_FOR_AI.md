# START_HERE_FOR_AI — вход coding-агента в ASA Lab

Этот файл постоянный. В нём никогда не должно появляться конкретной задачи,
ветки, Issue, PR или SHA — только порядок действий. Актуальное состояние живёт
в одном месте: [`docs/execution/current.yaml`](docs/execution/current.yaml).

Если ты нашёл здесь захардкоженный `TASK-…` или SHA — это дефект управляющей
инфраструктуры. Исправь его вместе с текущей работой.

## 1. Прочитай политику

```text
AGENTS.md
→ docs/delivery/GITHUB_FIRST_DEVELOPMENT_PROTOCOL.md
```

`AGENTS.md` задаёт правила Git, безопасности, портов, данных и критерии остановки.
Для установки, расписания обновлений и полного экспорта данных входная точка —
[`PORTABLE_OPERATIONS.md`](docs/deployment/PORTABLE_OPERATIONS.md). Сначала найдите
канонический каталог PostgreSQL; не разворачивайте вторую копию из worktree.
Для любых изменений install/update/backup/restore, сетевого входа, origin/ports,
переноса на другой host или добавления нового self-hosted сервиса также обязательны
[Portable Self-Hosted Deployment Standard](docs/architecture/PORTABLE_SELF_HOSTED_DEPLOYMENT_STANDARD.md)
и компактный [deployment contract](docs/agent/contracts/deployment.yaml). Они отделяют
application identity от machine/network identity и запрещают лечить переносимость
ручной прошивкой IP/домена или отключением browser security.
Текущий ASA baseline пока имеет `COMPLIANCE_STATUS: TRANSITIONAL_NON_COMPLIANT`;
известные MUST-исключения и временные компенсирующие controls зафиксированы в
[transition ADR](docs/architecture/ADR-PORTABLE-DEPLOYMENT-TRANSITION-001.md).
Targeted context не подмешивает глобальный deployment contract автоматически:
для deployment-sensitive изменения root policy выше остаётся обязательной даже
если `--path/--surface/--control` показывает только локальные invariants.
GitHub-first protocol задаёт рабочую модель: GitHub хранит каноническое состояние и
изменения, локальный компьютер используется только как короткий runner, а тяжёлые
production Docker/browser/data evidence выполняются в GitHub Actions. Политика не
зависит от того, какая задача активна.

Для ComfyUI («Config UI»), локальных изображений, моделей, 12-ГБ GPU и подключения
по IP сначала читать [COMFYUI_LOCAL_IMAGES.md](docs/deployment/COMFYUI_LOCAL_IMAGES.md).
Там разделены проверенный профиль ИЗО и текущий recipe ASA; не считать их одинаковыми.

## 2. Выполни один preflight

Обычный вход нового coding-агента — одна команда:

```bash
pnpm agent:preflight --check
```

Для известного направления или локальной правки выбери одну подходящую команду:

```bash
pnpm agent:preflight --scope <lane> --check
pnpm agent:preflight --path <repo-path> --check
pnpm agent:preflight --surface <SURF-ID> --check
pnpm agent:preflight --control <CTRL-ID> --check
```

Если план файлов уже известен, передай каждый точный repository-relative путь
отдельным `--planned-path` в той же команде:

```bash
pnpm agent:preflight --scope <lane> --check --planned-path <file-a> --planned-path <file-b>
```

Это сужает проверку пересечений до полного плана изменения. Физическое пересечение,
неизвестное состояние чужого worktree, recovery и blockers по-прежнему запрещают
запись. Совпадение логического пути допускается только при точном согласовании
из принятого `origin/main` и подтверждённой физической изоляции по `AGENTS.md` §1.
При изменении плана проверь его до записи новых путей.

Preflight безопасно обновляет только remote-tracking `origin/main`, затем одним
пакетом показывает branch/HEAD/divergence, dirty paths, blockers, gates,
пересечения с грязными worktree, результат control-plane check и тот же scoped
context, который раньше приходилось получать отдельной командой. Он не делает
checkout/reset/clean/kill, не редактирует продукт и не создаёт вторую копию
execution state.

Код `0` при `--check` означает `SAFE_TO_START`. Код `2` означает, что
писать пока нельзя: результат точно различает `RECOVERY_REQUIRED`,
`WAITING_HANDOFF`, execution blocker, неактуальный Git snapshot или повреждение
control plane. Сначала выполни указанное `SAFE_ACTION`; не повторяй прерванную
команду автоматически. Другой ненулевой exit code также не разрешает запись.

Перед публикацией используй отдельный `--verify-plan --diff-base <known-ancestor>`
с полным тем же списком `--planned-path`, как описано в
[`AGENT_CHANGE_WORKFLOW.md` §3](docs/delivery/AGENT_CHANGE_WORKFLOW.md).
`--check` и `--verify-plan` взаимоисключающие. Результат `PLAN_VALID` проверяет
только scope diff: он не разрешает новые edits, не очищает recovery и не отменяет
`WAITING_HANDOFF` или другие blockers.

Низкоуровневые `pnpm agent:context` и `pnpm agent:recover` остаются для
диагностики и повторного запроса, но больше не являются обязательной цепочкой
старта. Targeted context берёт Domain Contract и Surface Map из `docs/agent/`,
показывает только связанные implementation paths, invariant IDs и исполнимые
tests, а полный Master оставляет как точечную escalation-ссылку. Если path ещё не
картирован, команда останавливается вместо догадки — используй `--scope` и
добавь отсутствующую карту вместе с изменением.

Значения branch/revisions определены в [контракте revision state](docs/execution/REVISION_STATE_CONTRACT.md). `split_history` показывает датированный snapshot отдельных main/recovery/review refs, а не единый интегрированный HEAD; перед записью обнови GitHub snapshot. Наблюдение не выбирает задачу и не даёт owner acceptance.

Поле `development_policy` определяет способ работы. При `mode: direct_main`
единая актуальная версия разрабатывается непосредственно в `main`. Исторические
`execution_lease`, branch, PR и `owned_paths` не являются разрешениями и не
блокируют работу.

Even in `direct_main`, a feature branch MUST NOT select its own execution task:
`docs/execution/current.yaml` is changed and accepted on `main` first, then product
branches inherit that canonical state. A product branch editing `current.yaml` to
authorize itself is a governance failure.

Ни один другой файл не является источником этих значений. Если
`EXECUTION_MANIFEST.yaml`, `project-map.yaml`, `QUALITY_MAP.md`, тело PR или
комментарий в чате противоречат `current.yaml` — прав `current.yaml`, а
расхождение является ошибкой, которую нужно устранить, а не обойти.

## 3. Control plane уже входит в preflight

Отдельный `pnpm control-plane:check` нужен только для диагностики самого control
plane. Стандартный preflight уже запускает эту проверку и не возвращает
`SAFE_TO_START`, если она красная.

## 4. Проверь Git

Preflight уже обновил `origin/main` и показал branch/HEAD/divergence и dirty paths.
Используй этот snapshot; повторное чтение нужно при изменении состояния или для
диагностики. Для выбранной работы в `main` обнови саму рабочую ветку fast-forward:

```bash
git switch main
git pull --ff-only origin main
```

Для существующей feature-ветки оставайся в её checkout, получи её удалённый ref
через fetch и проверь divergence и пересечения; не переключайся в `main`
автоматически. После изменения Git-состояния восстанови актуальный snapshot.

Не удалять untracked backups, credentials и owner screenshots. Не использовать
force-push, reset --hard, rebase опубликованной истории или tag без отдельного
поручения владельца.

Если задача выполняется в отдельной feature-ветке, перед изменением общих файлов
(`package.json`, lockfile, execution/control-plane, shared infrastructure) обязательно
сравни её с текущим `main`. Если ветка отстаёт или разошлась, сначала выполни
неразрушающую конвергенцию с `main`, сохрани актуальное состояние `main` и повтори gates.
Не регенерируй lockfile из устаревшей базы и не откатывай security-fix, уже принятый в
`main`.

## 5. Проверь параллельную работу

Проверь из результата preflight рабочее дерево, существующие worktree и
пересечения с точным планом файлов. Не удаляй и не перезаписывай чужие
незавершённые изменения. Lane и `owned_paths` можно использовать как подсказки
о расположении модулей, но не как запрет записи.

`coordinated_isolated` в preflight сохраняет видимость согласованного совпадения
логического пути. Согласие привязано к текущей задаче, origin, точным каталогам и
веткам, чужому HEAD и SHA-256 файлов; оно читается из свежего `origin/main`,
а не из редактируемого `current.yaml` своей ветки. Не изменяй чужие файлы,
индекс или HEAD. `integration_ready: false` и `release_ready: false` означают,
что обычные проверки объединённого кандидата и review ещё обязательны.

## 6. Чтение по задаче

```text
AGENTS.md
→ scoped context из уже выполненного preflight
→ документы и точные разделы из его вывода
→ GitHub Issue только если нужен полный scope
```

Для локальных изменений Account/Auth/Profile/StudentSeat выбери preflight с одним
узким selector `--path`, `--surface` или `--control` и `--check`. Его context подаёт компактный
`docs/agent/contracts/identity.yaml`; полный `ASA_USERS_ACCESS_AND_SETTINGS_SPEC.md` читается
только по указанным escalation-разделам. P/U/R обозначения — сценарии, способы входа и
scoped обязанности, а не глобальные типы аккаунта. Личный Account не требует школы, а
StudentSeat не требует предварительной регистрации Account.

### Electronics / Arduino

`pnpm agent:preflight --scope electronics --check` →
[`docs/product/electronics/START_HERE.md`](docs/product/electronics/START_HERE.md).

Preflight является единственным обычным стартом. Если он возвращает
`RECOVERY_REQUIRED`, `WAITING_HANDOFF`, blocker или targeted follow-up, выполни
указанный `SAFE_ACTION`; низкоуровневые `agent:recover` и `agent:context`
используются только для такой диагностики, а не как параллельный порядок старта.

Дальше: component ID → одна subsystem entry → выбранная task card → точные
contracts/symbols/tests. Полный Electronics README не загружается по умолчанию.
Review определяется семантикой выбранного изменения по `AGENT_GUIDE.md` §13;
высокий риск области сам по себе не требует второго агента для inventory.

### Visual Programming / Scratch

Открой [Scratch router](docs/product/visual-programming/README.md), затем точную
task card из context уже выполненного preflight для visual-programming. Card ведёт прямо к
одному component entry, нужной секции D0 и source/tests. Master, ADR, roadmap,
AGENT_GUIDE и остальные cards читаются только для конкретного нерешённого вопроса.

Для install/update/repair сначала прочитай
[единый порядок развёртывания Scratch в ASA](docs/deployment/SCRATCH_INSTALLATION.md).
Не начинай с standalone/preview-рецепта: `scratch` уже входит в основной Compose.
Сначала установи, где работает существующая ASA Lab; новый порт или второй
Compose project не являются способом повторного развёртывания её модуля.

Readiness сама не расширяет поручение. Следующий срез выбирается только внутри проверенной owner-authorized программы по AGENTS.md §2.1; новая canonical task начинает работу лишь после выбора в `current.yaml` на main и проверки зависимостей и ограничений.
Обычное исправление tooling/docs выполняется в разрешённом владельцем объёме;
для него не нужен новый продуктовый milestone. Принятые A/C и pin сохраняются.

Scratch сохраняет делегированный router в общем Document Registry; внутренние
component/task cards не копируются в глобальный Surface Map.

Проверка: `pnpm gate:blocks`; браузер против собранного standalone runtime:
`pnpm gate:blocks --browser`. Общий `gate:repository` остаётся отдельным.

Этот документ определяет TARGET пользователей. Auth определяет протоколы,
Learning Master — академическую семантику, ADR — принятую архитектуру,
`AGENTS.md` — инженерные ограничения. Ни один продуктовый документ не заменяет
разрешение на конкретную работу, tenant/RLS-изменение или deployment.

[`docs/delivery/EXECUTION_MANIFEST.yaml`](docs/delivery/EXECUTION_MANIFEST.yaml),
project map и test catalogs являются справочниками программы, архитектуры и
проверок. Они читаются только когда этого требует конкретная работа; из них
запрещено восстанавливать активную задачу или checkpoint.

Планируемые, ещё не исполнимые тесты лежат отдельно в
[`docs/testing/planned-test-catalog.yaml`](docs/testing/planned-test-catalog.yaml)
и не являются gate.
`current.yaml` остаётся единственным источником выбранной задачи. Readiness, Master, ADR,
roadmap или текст запроса сами по себе не разрешают следующий Scratch slice. Глобальный
`docs/agent/review-protocol.md` остаётся authority review; Scratch provider может только
усиливать component-specific ownership/risk checks.

Продуктовые TARGET/master документы не являются разрешением на tenant/RLS redesign,
destructive migration, deployment или автоматический старт следующего milestone.
`EXECUTION_MANIFEST.yaml`, project map и test catalogs читаются только когда этого требует
конкретная работа и не используются для восстановления active task/checkpoint. Planned tests
не являются gate.

## 7. Работай и проверяй одним gate

У каждого результата — один скрипт. Локальный агент, focused CI и owner evidence
запускают **одну и ту же** команду; расхождение между ними запрещено.

```bash
pnpm gate:electronics-m1         # focused gate задачи, без браузера
pnpm gate:electronics-m1:browser # браузерный journey — нужен стек
pnpm gate:repository             # governance + code + data, нужен PostgreSQL
```

Список доступных gates читается из `package.json` и `current.yaml`. Не подменяй
gate его частью: `gate:code` без PostgreSQL не равен `gate:repository`, а
focused gate конкретного модуля не заменяет repository gate при изменении shared baseline.

Для owner evidence кэш Nx обязан быть отключён. Значение обязано быть буквально
`true`: Nx сравнивает строку, поэтому `NX_SKIP_NX_CACHE=1` тихо берёт результат
из кэша и доказательством не является.

```bash
NX_SKIP_NX_CACHE=true pnpm gate:repository
```

Убедись по выводу, что задачи выполнились: `Cache: N/N hit (100%)` означает, что
не проверялось ничего.

## 8. Публикация и развёртывание

Перед коммитом, публикацией, обновлением Docker или работой с backup обязательно
следуй единому маршруту
[`docs/delivery/AGENT_CHANGE_WORKFLOW.md`](docs/delivery/AGENT_CHANGE_WORKFLOW.md).
Он разделяет локальную проверку, commit, push, CI, deployment и owner acceptance
и не позволяет принять одно за другое.

## 9. Stop

Останавливайся на условиях из `AGENTS.md` и из `blocking` в `current.yaml`.
В режиме `direct_main` execution lease, product branch, PR и lane ownership не
являются условиями остановки.
