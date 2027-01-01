import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { PersonalRatingCategoryV2, PersonalRatingV2 } from '@asa-lab/contracts';
import { call, type ApiResult } from '../api-call';
import { lifecycleCancellation } from '../auth-request';
import { onPortalMutation } from '../portal-requests';
import {
  matchesProgressScope,
  progressNumber,
  type OwnProgressActor,
  type ProgressLifetime,
} from './personal-progress';
import { useSharedPersonalRead } from './personal-progress-core';
import './personal-rating.css';

const rules = {
  projects: [
    'Проекты',
    'По 10 за самостоятельный проект, до 10 разных работ. Пустые проекты, копии и работы по заданию не учитываются.',
  ],
  publications: ['Публикации', 'По 20 за доступную публикацию своего проекта, до 10 разных работ.'],
  reactions: [
    'Отметки «Нравится»',
    'По 8 за отметку другого подтверждённого участника, до 5 отметок на работу. Предел в 80 баллов растёт на 40 за каждое зачтённое задание.',
  ],
  learning: ['Учёба', 'По 100 за каждое зачтённое задание. Повторные попытки не добавляют баллов.'],
  teaching: [
    'Свои задания',
    'По 25 за задание, которое успешно выполнил другой человек. До 10 заданий.',
  ],
} satisfies Record<PersonalRatingCategoryV2, [string, string]>;
const categories = Object.keys(rules) as PersonalRatingCategoryV2[];
const reasons = {
  earned: 'Начисление',
  restored: 'Восстановление',
  corrected: 'Пересчёт',
  withdrawn: 'Снятие',
} satisfies Record<PersonalRatingV2['history'][number]['reason'], string>;
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const plural = new Intl.PluralRules('ru-RU');
function scoreUnit(value: number) {
  const form = plural.select(value);
  return form === 'one' ? 'балл' : form === 'few' ? 'балла' : 'баллов';
}

async function readRating(
  actor: OwnProgressActor,
  signal: AbortSignal,
  cursor?: string,
): Promise<ApiResult<PersonalRatingV2>> {
  const path = actor.kind === 'seat' ? '/api/class-join/progress/rating' : '/api/progress/rating';
  const response = await call<PersonalRatingV2>(path, {
    method: 'POST',
    body: JSON.stringify(cursor ? { cursor } : {}),
    ...(!cursor && actor.kind === 'account' ? { retryAfterRefresh: 'idempotent' as const } : {}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (response.ok && !matchesProgressScope(actor, response.data?.scope))
    return {
      ok: false,
      status: 403,
      error: { code: 'rating_scope_changed', message: 'Контекст рейтинга изменился.' },
    };
  return response;
}

// Only refresh on writes that can affect this person's score. Rating reads
// themselves, opening the dialog and normal navigation within Home are inert.
const observeRatingChanges = (refresh: () => void) =>
  onPortalMutation((path) => {
    if (
      /^\/api\/(?:projects\/[^/]+\/(?:status|draft|versions\/[^/]+\/restore|publication(?:\/.*)?)|(?:class-join\/)?(?:assignments|classrooms|courses|learning)\/(?!notifications(?:\/|$)).+)$/.test(
        path,
      )
    )
      refresh();
  });

export function usePersonalRating(actor: OwnProgressActor, lifetime: ProgressLifetime) {
  const kind = actor.kind;
  const id = actor.kind === 'account' ? actor.accountId : actor.seatId;
  const classroom = actor.kind === 'seat' ? actor.classroomId : undefined;
  const read = useCallback(
    (signal: AbortSignal) => readRating(actor, signal),
    [kind, id, classroom],
  );
  return useSharedPersonalRead(lifetime, 'rating', read, observeRatingChanges);
}

interface RatingProps {
  readonly actor: OwnProgressActor;
  readonly lifetime: ProgressLifetime;
  readonly rating: ReturnType<typeof usePersonalRating>;
}

export function PersonalRating({ actor, lifetime, rating }: RatingProps): JSX.Element | null {
  const [opened, setOpened] = useState(false);
  const score = rating.data;
  const trigger = useRef<HTMLButtonElement>(null);
  const restoringFocus = useRef(false);
  useLayoutEffect(() => {
    if (opened && !score) {
      setOpened(false);
      restoringFocus.current = true;
    }
    if (!rating.settled || !restoringFocus.current) return;
    restoringFocus.current = false;
    if (document.activeElement === document.body)
      (trigger.current ?? document.getElementById('main-content'))?.focus({ preventScroll: true });
  }, [opened, score, rating.settled]);
  if (
    !lifetime.key ||
    lifetime.key !== lifetime.current() ||
    score?.version !== 'v2' ||
    !(score.value > 0)
  )
    return null;
  const label = progressNumber(score.value) + ' ' + scoreUnit(score.value);
  return (
    <div className="personal-rating-line">
      <button
        type="button"
        className="personal-rating-trigger"
        ref={trigger}
        data-testid="personal-rating-trigger"
        aria-haspopup="dialog"
        aria-label={'Личный рейтинг, ' + label}
        onClick={() => setOpened(true)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2.8 15 9l6.8 1-4.9 4.8 1.2 6.7L12 18.3l-6.1 3.2 1.2-6.7L2.2 10 9 9Z" />
        </svg>
        <span>Личный рейтинг</span>
        <strong>{label}</strong>
      </button>
      {opened ? (
        <RatingDialog
          actor={actor}
          lifetime={lifetime}
          first={score}
          onRefresh={rating.reload}
          onDismiss={() => setOpened(false)}
        />
      ) : null}
    </div>
  );
}

function RatingDialog({
  actor,
  lifetime,
  first,
  onRefresh,
  onDismiss,
}: Omit<RatingProps, 'rating'> & {
  readonly first: PersonalRatingV2;
  readonly onRefresh: () => void;
  readonly onDismiss: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [page, setPage] = useState(first);
  const history = useRef<HTMLOListElement>(null);
  const focusRow = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusRow.current !== null) {
      const row = history.current?.children.item(focusRow.current);
      if (row instanceof HTMLElement) row.focus();
      focusRow.current = null;
    }
  }, [page]);
  const [status, setStatus] = useState<'ready' | 'loading' | 'error'>('ready');
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      pending.current?.abort(lifecycleCancellation());
      element?.close();
    };
  }, []);

  const more = async () => {
    const cursor = page.nextCursor;
    if (!cursor || pending.current || !lifetime.key || lifetime.current() !== lifetime.key) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && lifetime.current() === lifetime.key;
    pending.current = controller;
    setStatus('loading');
    try {
      const result = await readRating(actor, controller.signal, cursor);
      if (!current()) return;
      if (!result.ok) {
        if ([400, 401, 403, 409].includes(result.status)) onRefresh();
        else setStatus('error');
        return;
      }
      const next = result.data;
      if (
        next.value !== first.value ||
        categories.some((category) => first.points[category] !== next.points[category])
      ) {
        onRefresh();
        return;
      }
      if (next.nextCursor === cursor) {
        setStatus('error');
        return;
      }
      if (next.history.length > 0) focusRow.current = page.history.length;
      setPage({ ...next, history: [...page.history, ...next.history] });
      setStatus('ready');
    } catch {
      if (current()) setStatus('error');
    } finally {
      pending.current = null;
    }
  };

  return (
    <dialog
      className="personal-rating-dialog"
      ref={dialog}
      aria-labelledby="personal-rating-title"
      onCancel={onDismiss}
    >
      <div className="personal-rating-heading">
        <h2 id="personal-rating-title">Личный рейтинг</h2>
        <button type="button" aria-label="Закрыть" onClick={onDismiss}>
          ×
        </button>
      </div>
      <div className="personal-rating-body">
        <p>
          <strong data-testid="personal-rating-total">{progressNumber(first.value)}</strong>{' '}
          {scoreUnit(first.value)}
        </p>
        <p>
          Баллы за всё время видите только вы. На место в классе они не влияют.{' '}
          {actor.kind === 'seat'
            ? 'Здесь учтена ваша работа под кодом ученика этого класса.'
            : 'Здесь учтены ваши работы и результаты из связанных с аккаунтом классов.'}
        </p>
        <dl>
          {categories.map((category) => {
            const [name, hint] = rules[category];
            return (
              <div key={category}>
                <dt>{name}</dt>
                <dd data-testid={'rating-points-' + category}>
                  {progressNumber(first.points[category])}
                </dd>
                <dd>{hint}</dd>
              </div>
            );
          })}
        </dl>
        <h3>История баллов</h3>
        <ol ref={history} data-testid="personal-rating-history">
          {page.history.map((item, index) => (
            <li key={index} tabIndex={-1}>
              <span>
                {rules[item.category][0]}
                <small>
                  {reasons[item.reason]} ·{' '}
                  <time dateTime={item.at}>{dateFormat.format(new Date(item.at))}</time>
                </small>
              </span>
              <strong>
                {item.delta > 0 ? '+' : ''}
                {progressNumber(item.delta)}
              </strong>
            </li>
          ))}
        </ol>
        {page.history.length === 0 ? <p>Изменений пока нет.</p> : null}
        {status === 'error' ? <p role="alert">Не удалось загрузить историю.</p> : null}
        {page.nextCursor ? (
          <button
            className="btn-secondary"
            type="button"
            aria-disabled={status === 'loading'}
            onClick={() => void more()}
          >
            {status === 'error'
              ? 'Повторить загрузку'
              : status === 'loading'
                ? 'Загрузка…'
                : 'Показать ещё'}
          </button>
        ) : null}
      </div>
    </dialog>
  );
}
