# AGENT_CHANGE_WORKFLOW — изменение, публикация и развёртывание

Это постоянный маршрут coding-агента ASA Lab. Он не хранит активную задачу,
ветку, Issue, checkpoint или SHA. Текущее состояние всегда читается только из
[`../execution/current.yaml`](../execution/current.yaml).

Для серверов с готовыми образами применяется
[`PORTABLE_OPERATIONS.md`](../deployment/PORTABLE_OPERATIONS.md): единый менеджер,
полный backup и проверенный выпуск. Публикация кода не включает расписание сама.
Явное разрешение владельца на еженедельное обслуживание действует в настроенном
окне; повторного вопроса перед каждым запуском не требуется.

## 1. Сначала получи минимальный контекст

Выполни одну команду preflight; если план известен, перечисли каждый точный
repository-relative файл отдельным `--planned-path`:

```bash
pnpm agent:preflight --scope <lane> --check --planned-path <file-a> --planned-path <file-b>
```

Для картированного локального изменения вместо широкого `--scope` выбери один
из `--path`, `--surface` или `--control`. Когда план ещё неизвестен, получи
контекст без `--planned-path`, затем проверь полный точный план до первой записи.

Preflight уже обновляет `origin/main`, показывает Git snapshot, чужие dirty
worktree, пересечения, blockers, control-plane и scoped context. Читай только
документы и разделы из этого context. Отдельные `agent:context`, `agent:recover`
и `control-plane:check` нужны для диагностики или выполнения `SAFE_ACTION`,
а не как повторная обязательная цепочка. Политика Git и обновления рабочей
`main` из [`START_HERE_FOR_AI.md`](../../START_HERE_FOR_AI.md) сохраняется.

Если выданный `SAFE_ACTION` требует повторно получить scoped context, используй
диагностическую команду `pnpm agent:context --scope <lane>`. Это не второй
обязательный старт и не разрешение записи.

Запись начинается только при фактическом `SAFE_TO_START`. Физические пересечения
и неизвестное состояние чужого worktree блокируют её даже при точном плане.
Явно согласованное совпадение логического пути в разных физических worktree
допускается по `AGENTS.md` §1. Preflight использует единственную
ограниченную запись `task.shared_path_coordination` из принятого свежего Main:
`status: owner_approved`, `purpose: isolated_development_only`, `repository_origin`,
`author.worktree/branch`, точные `paths` и одну из форм `peer` или `peers`.
Каждый peer фиксирует собственные `worktree`, `branch`, `head` и `path_sha256`.
Согласие владельца сохраняется в существующем `task.owner_authorization`.
`path_sha256` сопоставляет каждый разрешённый путь пересечения с SHA-256 его
фактических байтов. В форме `peers` явный `null` для точного пути требует
unstaged-статус Git ` D` и `ENOENT` в указанном worktree. Для такого случая
`branch: null` допускает только явно detached HEAD, сверяемый по точному SHA.
Preflight повторно проверяет статус после проверки отсутствия файла и сверяет
идентичность и содержимое индекса, ветку и HEAD в пределах проверки. Чтение
без блокировки не гарантирует состояние после возврата. Изменение пути, ветки,
чужого HEAD либо ожидаемого содержимого или статуса требует нового согласования
на Main. Своя feature-ветка не может разрешить сама себя.
При ненулевом exit code или ином статусе новый срез не начинается: разбери
ошибку и выполни выданный `SAFE_ACTION`. Для recovery определи,
какие dirty paths и процессы относятся к прерванной работе, что уже было
committed/pushed/tested и можно ли безопасно завершить текущий срез. Запрещено
повторять migration, build, push, deployment или другую потенциально повторную
операцию только потому, что предыдущий tool-call не вернул ответ.

Для измерения стоимости маршрута на одном SHA сохраняй число команд, elapsed
и UTF-8 bytes фактических stdout+stderr. Это показатели вызовов и объёма
контекста, не model tokens. Недоступный расход токенов остаётся неизвестным;
снижение объёма вывода само по себе не доказывает экономию токенов или времени.

### 1.1. Owner-authorized продолжение между задачами

Авторизация программы сначала отдельно принимается в `current.yaml` на `main`.
`program_authorizations` содержит `id`, `status`, `goal`, `allowed_actions`,
`excluded_task_ids`, граф `tasks` с `lane`, `issue`, `depends_on`,
`allowed_paths`, `required_checks`, `resolves_blockers`, `reopen_requires` и
`reviewer_logins`, а также
`owner_evidence.url`. Границы задачи допускают точный относительный путь или
директорию с суффиксом `/**`; `lane` должен существовать в canonical registry на
main, а каждая задача сохраняет проверку `ASA / required`
и добавляет свои обязательные проверки. Для выбора задачи разрешение `select_task` и путь
`docs/execution/current.yaml` должны входить в утверждённые границы. Для любого
изменяющего действия полный список точных путей обязателен.

Переход canonical state проверяет validator из точной revision base/main через
base-branch workflow `.github/workflows/program-authorization.yml`
(`pull_request_target`), а не код кандидата. Кандидат не может изменить verifier,
этот workflow или `gate-governance.sh` вместе с переходом состояния: state diff
обязан содержать только `docs/execution/current.yaml`. Изменение самого механизма
— отдельный reviewed slice; его оценивает версия механизма из base.
Workflow существует только на base после merge. Владелец обязан добавить его
статус `asa/trusted-authorization` (и, если настроено, сам job
`ASA / trusted-authorization`) в branch protection required checks; до этого
trusted evidence отсутствует и переход к следующей задаче не принимается.
`pull_request_target` создаёт check run на base SHA, поэтому вердикт для
кандидата публикуется отдельным status на exact head SHA.

Владелец проверяет полный контракт и публикует в issue этого репозитория явное
решение: точный канонический JSON в блоке `json` и отдельный маркер
`<!-- asa-program-authorization-v1 sha256:<digest> -->`.
`<digest>` — SHA-256 UTF-8 канонического JSON пяти полей `id`, `goal`,
`allowed_actions`, `tasks`, `excluded_task_ids`: ключи отсортированы,
разделители `,` и `:`, Unicode не экранируется. Используй
`python tools/program_authorization.py --owner-contract <contract.yaml>`, не
вычисляй digest по тексту YAML. Владелец должен видеть и одобрить выведенный JSON,
а не только непрозрачный digest.
GitHub `author.login`, URL и digest проверяются, когда авторизация применяется.
Ссылка или статус, самостоятельно написанные агентом, не заменяют owner decision.
Сначала отдельным принятым изменением добавь подписанную авторизацию и
`program_progress` на main, не меняя выбор задачи. Только после этого проверяй
следующий выбор; добавление авторизации и выбор нельзя объединить.

Перед выбором следующей задачи на свежем main:

```bash
python tools/program_authorization.py --program <program-id> --task <task-id> --action <action> --planned-path <file-a>
python tools/program_authorization.py --program <program-id> --task <task-id> --action select_task --planned-path docs/execution/current.yaml
```

`AUTHORIZED_NOT_SELECTED` означает только проверку границ; до работы запись
нового выбора отдельно принимается в `current.yaml` на `main`; фактический diff
такого перехода должен содержать только этот файл, включая rename/delete пути.
Schema `2.0.0`
требует `selection_type: program_continuation`, `program_authorization_id`,
`selection_reason`, `selection_action` и `planned_paths` для изменения. Для
уже выбранной задачи preflight требует `--program-action <action>` и сверяет её
с актуальным `origin/main`; для изменяющего действия передавай все
`--planned-path`. Действие и список путей должны точно совпадать с выбранными
на main; для изменения выбора нужен новый канонический переход.
Любое изменение `current.yaml` выполняется отдельным diff только этого файла;
реальный commit/index/worktree diff реализации сверяется с подписанным планом,
а не только с его декларацией. Diff считается от фиксированного
`merge-base(origin/main, HEAD)`, а не от движущегося tip: code-only slice не
превращается в phantom state transition из-за чужих коммитов. Сам control-state
переход обязан быть основан на текущем `origin/main`; если main уже изменил
`current.yaml`, сначала выполняется контролируемая конвергенция.
`program_progress` хранит состояние каждой разрешённой задачи
в том же canonical `current.yaml` как отображение `program_id → task_id →
{status, ...}`. Допустимы `pending`, `in_progress`, `accepted`, `blocked`,
`deferred`; `accepted` требует `candidate_sha` и `evidence_url` слитого PR.
После выбора задачи сначала отдельно запиши её `in_progress` на main; до этого
preflight не разрешает реализацию, ремонт или интеграцию. При выборе
`task.status: ready` соответствует прогрессу `pending`; при старте обновляй
оба статуса до `in_progress` одной канонической записью.
Для каждой принятой зависимости проверяются слитый в main PR,
точный SHA, ссылка PR на issue задачи, изменённые пути, обязательные проверки и
независимая рецензия через GitHub. Независимый рецензент подтверждает конкретную
задачу и SHA маркером из команды
`python tools/program_authorization.py --review-contract <contract.yaml> --task <task-id> --head-sha <sha>`;
маркер публикуется в формальном exact-SHA review от заранее указанной владельцем
в `reviewer_logins`, отличной от авторов PR GitHub identity. Отдельный issue
comment без exact-SHA review не заменяет рецензию. Отозванная рецензия не
становится действительной за счёт старого комментария.
Дополнительно требуется успешный запуск trusted workflow
`.github/workflows/program-authorization.yml` на точном head SHA: его
`pull_request_target` evidence привязан к номеру PR и head commit, а не к
candidate-side workflow.
Ссылка `PR → issue` в теле PR остаётся изменяемой corroborative evidence.
Семантическую привязку задачи, issue, программы, contract digest и SHA даёт
review attestation; одна текстовая ссылка без review не принимается.
Неполный ответ GitHub, недоступная проверка либо непроверяемая рецензия
блокируют переход. Не записывай `accepted` без фактически подтверждённых условий.
Merge commit обязан иметь ровно два родителя: проверенные base и head; фактический
Git diff base→head и base→merge должен совпадать со списком файлов PR, а итоговые версии изменённых путей — с
проверенным head. На merge SHA обязателен успешный `ASA / required`. Squash
или изменивший эти файлы merge без доказуемой связи не принимается.
Для программы `control-plane:check` также fail-closed при недоступном GitHub,
даже без `--require-github`; legacy offline-check вне программы сохраняется.
Проверки не запускаются с `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`,
`GIT_OBJECT_DIRECTORY`, `GIT_COMMON_DIR`, `GIT_ALTERNATE_OBJECT_DIRECTORIES` или
`GIT_NAMESPACE`: такие переменные подменяют repository/index и делают evidence
недостоверным. Проверка завершается fail-closed, а не угадывает checkout.

Отсутствие полей в старой schema означает legacy single-task, а не разрешение
перейти к другой задаче. Не изменяй авторизацию и выбор задачи одной операцией.
Миграция legacy blocker в типизированный scope и повторная проверка owner
evidence всех активных программ выполняются отдельной canonical записью до
продолжения; смешивать миграцию с новым task selection нельзя.
Принятый прогресс и evidence закрытия blocker неизменяемы. Удаление blocker или
изменение его scope требует записи `closed_program_blockers` с digest исходного
blocker (`blocker_sha256`), ID программы (`program_id`) и ID ранее принятой
задачи-исправления (`resolver_task_id`), для которой owner
заранее разрешил именно этот blocker и SHA-256 его исходной записи в
`resolves_blockers: [{id, blocker_sha256}]`. Закрытый ID удаляется из
активных blockers; новый scope получает новый ID. Возобновление `blocked` или
`deferred` допускается только после ранее принятых задач из `reopen_requires`,
проверки их CI/review и закрытия применимого execution blocker.
При unavailable/stale main, неизвестном blocker или неразрешённой зависимости
останови только соответствующий переход.
Execution blocker с известным `blocks` запрещает перечисленные действия;
неизвестная область действий и legacy blocker без `kind` остаются fail-closed,
а `allows` не отменяет запрет.

## 2. Сделай один цельный пакет

- Исправляй один проверяемый срез за раз; после checkpoint продолжай owner-authorized программу по AGENTS.md §2.1. Новая задача требует проверки подписанных границ, зависимостей и канонического выбора на main.
- Не перезаписывай чужие незавершённые изменения.
- Запускай focused gate из контекста задачи. Полный gate нужен только там, где
  он действительно является критерием результата.
- Не создавай отдельный коммит после каждой мелкой правки. Сначала доведи срез
  до зелёного состояния, затем создай один осмысленный коммит.
- Добавляй в индекс только проверенные пути: `git add <file> ...`. Команда
  `git add .` запрещена при параллельной работе.

## 3. Опубликуй без потери параллельной работы

После focused gate проверь полный dirty и committed diff выбранного среза:

```bash
pnpm agent:preflight --scope <lane> --verify-plan --diff-base <known-ancestor> --planned-path <file-a> --planned-path <file-b>
```

Укажи весь план и известный commit, который является предком текущего `HEAD`.
`--check` и `--verify-plan` взаимоисключающие: первый требует `SAFE_TO_START`,
второй возвращает `PLAN_VALID` только для проверки scope. `PLAN_VALID` не
разрешает новые edits или публикацию сам по себе, не очищает recovery и не
отменяет handoff или blockers. Выполни соответствующий `SAFE_ACTION`; сохрани
разрешение и evidence выбранного среза. Если до публикации изменился состав
файлов или Git-состояние, повтори применимую проверку.

Согласованный overlap остаётся в отчёте как `coordinated_isolated`; он не создаёт
бессрочный handoff перед публикацией изолированной ветки. `PLAN_VALID` проверяет
scope, но `integration_ready` и `release_ready` остаются `false`: для принятия
нужны применимые CI и review точного объединённого кандидата. При пересечении с
актуальным Main согласуй композицию; конфликт не разрешается автоматически.

Перед коммитом и публикацией:

```bash
git diff --check
git status --short
git diff --cached --name-only
git commit -m "type(scope): coherent result"
git fetch origin refs/heads/main:refs/remotes/origin/main
git log --oneline --decorate --max-count=8 --all
git diff --name-only HEAD...origin/main
git diff --name-only origin/main...HEAD
```

Первая трёхточечная команда показывает новые удалённые пути после общей базы,
вторая — пути локального коммита. Так пересечение проверяется до изменения
истории.

Если `origin/main` не сдвинулся, отправь обычным `git push origin main`.

Эта команда применяется только для работы в `main`. Для выбранной существующей
feature-ветки fetch/check выполняется также для её remote ref, а обычный push
отправляет `HEAD` именно в неё; PR не означает разрешение публиковать в `main`.
Ограниченный цикл сближения feature-ветки описан в `AGENTS.md` §2.1.

Если он сдвинулся:

1. Сравни удалённые пути со своими.
2. При пересечении остановись и согласуй изменения; не выбирай победителя
   автоматически.
3. При отсутствии пересечений разрешено перенести только ещё не опубликованный
   локальный коммит поверх `origin/main`, затем повторить focused gate.
4. При конфликте отмени перенос, сохрани рабочие файлы и останови только конфликтующее действие по AGENTS.md §7.
5. Force-push, переписывание опубликованной истории и автоматическое разрешение
   конфликтов запрещены.

После push дождись CI именно для финального SHA. Новый push может отменить
промежуточный workflow, поэтому отменённый запуск не является ошибкой продукта,
но и не является доказательством. Один зелёный workflow на точном финальном SHA
достаточен.

## 4. Не смешивай уровни готовности

Каждый уровень фиксируется отдельно:

1. `edited` — файлы изменены;
2. `tested locally` — перечисленные команды действительно выполнены;
3. `committed` — создан локальный коммит;
4. `pushed` — SHA доступен в выбранной удалённой ветке (`main` либо task branch);
5. `CI success` — workflow зелёный на том же SHA;
6. `stable verified` — доступный пакет содержит принятый коммит main;
7. `deployed` — конкретная установка обновлена и readiness подтверждён;
8. `owner accepted` — владелец принял видимый результат.

Для доставки в main сохрани итоговый SHA из GitHub после слияния. Запусти
`python tools/deployment/release_status.py --check <main-sha>` с настроенным
GitHub CLI. Команда только читает GitHub. По ссылкам дождись завершения General
и автоматического ASA Portable Release, повтори проверку после смены состояния.
Запуск выпуска привязан к исходникам по заголовку `Release <main-sha>`.
Поле head_sha у workflow_run может указывать на другую версию описания процесса.
Пока нет подтверждения, не объявляй выпуск доступным.

GitHub после публикации заново получает манифест stable и сверяет его с собранным.
Если канал уже ушёл вперёд, проверяется вхождение изменений без отката.
При отсутствии запуска для исходного SHA можно подтвердить последующий
успешный выпуск той же командой с его SHA. После `git fetch origin main`
обе команды `git merge-base --is-ancestor <main-sha> <release-sha>` и
`git merge-base --is-ancestor <release-sha> origin/main` должны вернуть 0.
Укажи оба SHA и ссылку на проверенный выпуск. Для конкретного сервера отдельно
проверь `asa check`, если это входит в поручение. Сохрани ручной выбор момента установки.

Push в GitHub не обновляет Docker и не означает deployment. Продуктовый бот не
перезапускает локальный или production runtime без прямого поручения владельца.
В отчёте нельзя использовать неоднозначное «опубликовано»: укажи отдельно
`pushed` (SHA находится в GitHub) и `deployed` (конкретная Docker-установка
подтвердила тот же SHA).

## 5. Обнови существующую Docker-установку

Scratch — сервис того же Compose project, не отдельная установка. До любых
команд найди каталог работающей PostgreSQL, проверь Web/API/Scratch, существующие
порты и overlays по [единому deployment-маршруту](../deployment/SCRATCH_INSTALLATION.md).
Занятый порт не разрешает создать новую установку или новый endpoint.

Сначала только проверка, без изменения runtime:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\docker-update.ps1 -Profile production -EntryOrigin https://asa-lab.ru -CheckOnly
```

```bash
ASA_COMPOSE_PROFILE=production ASA_UPDATE_ENTRY_ORIGIN=https://asa-lab.ru bash tools/docker-update.sh --check
```

Вместо примерного HTTPS-адреса укажи фактический URL входа владельца; для
локальной сети это может быть `http://172.23.104.170:4610` в `dev`. Не
используй `localhost`, если владелец входит по IP. Только после прямого
поручения на обновление запусти ту же команду без `-CheckOnly` или `--check`.
Защищённый updater проверяет чистоту checkout,
fast-forward, зелёный CI точного SHA, создаёт проверенный backup, обновляет
Compose и ждёт `/health/ready`. Дополнительно он привязывает запуск к каталогу
работающей PostgreSQL, запрещает смешение контейнеров из разных checkout и
требует одинаковый точный SHA от API, Web `build-metadata.json` и Scratch
`asa-commit.txt`. Он также проверяет ASA и `/internal/blocks/` через указанный
адрес. Браузерный вход, сохранение и повторное открытие проекта остаются
`NOT_RUN` до отдельной приёмки; HTTP-health не заменяет этот путь. Подробности:
[`../deployment/GUARDED_UPDATE.md`](../deployment/GUARDED_UPDATE.md).

Не меняй `COMPOSE_PROJECT_NAME`: другое имя подключит другой PostgreSQL volume
и может выглядеть как потеря пользователей.

Не обновляй эту установку из другой копии репозитория. Если preflight сообщает
`CHECK BLOCKED` и перечисляет разные working directories, перейди в каталог,
которому принадлежит контейнер PostgreSQL, и только оттуда выполни полный
защищённый updater. Он пересоберёт Scratch, API и Web из одного `origin/main`.

## 6. Разверни на новом компьютере

Только на действительно новом целевом компьютере без выбранной ASA-установки
новая установка начинается с чистого клона `main`, приватного `.env` и
[`../deployment/QUICK_START.md`](../deployment/QUICK_START.md). Git содержит код
и миграции, но не содержит пользователей, токены, `.env` или дамп базы.
Общий startup включает Scratch автоматически. Не создавай для него второй
Compose project, отдельный backend или новый набор пользователей.

Если нужна история пользователей, сначала перенеси проверенный внешний backup,
а восстановление проверь в отдельной базе. Не копируй старую рабочую директорию
поверх нового клона и не коммить локальные секреты.

## 7. Резервная копия и восстановление

Создание проверенного backup:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\docker-backup.ps1 -Profile production -Output backups/asa-lab-production.dump
```

```bash
ASA_COMPOSE_PROFILE=production bash tools/docker-backup.sh backups/asa-lab-production.dump
```

Проверочное восстановление всегда выполняется только в базу с суффиксом
`_test`:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\docker-restore.ps1 -Profile production -Backup backups/asa-lab-production.dump -RestoreDatabase asalab_restore_test
```

```bash
ASA_COMPOSE_PROFILE=production bash tools/docker-restore.sh backups/asa-lab-production.dump asalab_restore_test
```

Эти helpers принципиально не восстанавливают рабочую базу. Восстановление live
БД — отдельная аварийная операция: требуется прямое решение владельца, свежий
backup текущего состояния, точное имя установки и БД, окно обслуживания и
план отката. Полные правила:
[`../deployment/DOCKER_BACKUP_RESTORE.md`](../deployment/DOCKER_BACKUP_RESTORE.md).

## 8. Итоговый отчёт

Отчёт обязан разделять:

```text
TASK, ISSUE, STATUS, COMMIT_SHA, CI, DEPLOYMENT, DATABASE_ACTIONS,
VISIBLE_RESULT, USER_FLOW, PORTS, DEMO_URLS, SCREENSHOTS, TESTS_RUN,
MAP_NODES_CHANGED, WORKING_TREE, NEXT_ALLOWED_TASK
```

Для `CI`, `DEPLOYMENT` и `DATABASE_ACTIONS` допустимо честное `not run` или
`not requested`. Нельзя заменять отсутствующее доказательство предположением.
