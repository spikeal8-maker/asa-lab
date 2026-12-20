import {
  PROFILE_AVATAR_CHANGED_EVENT,
  defaultAvatarForAccount,
} from '../creator-portal/default-avatars';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import './crm-people.css';

// Original line icons on a 24px grid.
const paths = {
  search: 'M20 20l-4.8-4.8 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  close: 'M6 6l12 12M6 18L18 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  filter:
    'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0m8 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-8v.15',
  up: 'M12 20V4m-6 6 6-6 6 6',
  down: 'M12 4v16m6-6-6 6-6-6',
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  profile: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a6 5 0 0 1 6-5h4a6 5 0 0 1 6 5v2',
  classes: 'M2 9l10-5 10 5-10 5zM6 11v6q6 5 12 0v-6m4-2v7',
  projects: 'M3 5h7l2 3h9v12H3zM3 11h18',
  messages: 'M4 17H3V4h18v13H10l-6 4zM8 9h8m-8 4h5',
  history: 'M3 5h7q2 0 2 2 0-2 2-2h7v14h-7q-2 0-2 2 0-2-2-2H3zM12 7v14',
  activity: 'M2 12h5l3-8 4 16 3-8h5',
  security: 'M12 3 4 6v6q0 6 8 10 8-4 8-10V6zM9 12l2 2 4-5',
  notes: 'M4 3h16v12l-6 6H4zM14 21v-6h6M8 8h8m-8 4h5',
  refresh: 'M20 9a8 8 0 1 0 0 6m0-11v5h-5',
  image: 'M3 4h18v16H3zM4 18l6-6 3 3 3-3 5 5M10 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0',
  key: 'M13 11a5 5 0 1 0-1-2L3 18v3h4v-3h3v-3zM17 7h.1',
  check: 'M4 12l5 5L20 6',
  sort: 'M8 20V4L4 8m12-4v16l4-4',
};
export type CrmGlyph = keyof typeof paths;
export function CrmIcon({ name, size = 18 }: { name: CrmGlyph; size?: number }) {
  return (
    <svg
      className="cp-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function CrmAvatar({ id, kind = 'account' }: { id: string; kind?: 'student' | 'account' }) {
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh((n) => n + 1);
    window.addEventListener(PROFILE_AVATAR_CHANGED_EVENT, update);
    return () => window.removeEventListener(PROFILE_AVATAR_CHANGED_EVENT, update);
  }, []);
  const url =
    '/api/crm/v1/users/' +
    kind +
    '/' +
    encodeURIComponent(id) +
    '/avatar' +
    (revision ? '?v=' + revision : '');
  return (
    <img
      key={url}
      className="cp-avatar"
      alt=""
      loading="lazy"
      src={url}
      onError={(event) => {
        const img = event.currentTarget;
        const fallback = defaultAvatarForAccount(id).src;
        if (img.getAttribute('src') !== fallback) img.src = fallback;
      }}
    />
  );
}
export function CrmInfo({
  title,
  children,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  const [open, show] = useState(false);
  useEffect(() => {
    if (open) ref.current?.showModal?.();
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="cp-icon-button"
        aria-label={title}
        title={title}
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        <CrmIcon name="info" />
      </button>
      {open && (
        <dialog
          ref={ref}
          className={'cp-info' + (wide ? ' cp-wide' : '')}
          aria-labelledby={id}
          onCancel={(event) => event.stopPropagation()}
          onClose={(event) => {
            event.stopPropagation();
            show(false);
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) ref.current?.close?.();
          }}
        >
          <div>
            <header>
              <h3 id={id}>{title}</h3>
              <button
                type="button"
                className="cp-icon-button"
                aria-label="Закрыть справку"
                onClick={() => ref.current?.close?.()}
              >
                <CrmIcon name="close" />
              </button>
            </header>
            {children}
          </div>
        </dialog>
      )}
    </>
  );
}
