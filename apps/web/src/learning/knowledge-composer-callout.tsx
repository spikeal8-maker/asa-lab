import type { ReactNode } from 'react';
import './knowledge-composer-callout.css';

export const callouts = {
  tip: 'Совет',
  important: 'Важно',
  example: 'Пример',
  question: 'Вопрос',
};
export type CalloutKind = keyof typeof callouts;
export function isCallout(kind: string): kind is CalloutKind {
  return Object.hasOwn(callouts, kind);
}
export function calloutMarker(kind: CalloutKind) {
  return '[[aside:' + kind + ']] ';
}

// Recognise only the four exact markers. Unknown tags in old posts remain prose.
export function parseCallout(line: string) {
  const match = /^\[\[aside:([a-z]{1,16})\]\](?: (.*))?$/u.exec(line);
  const kind = match?.[1];
  return kind && isCallout(kind) ? { kind, text: match?.[2] ?? '' } : null;
}

const symbols = {
  tip: (
    <>
      <path d="M9 16c-.35-2.7-3-3.1-3-7a6 6 0 1 1 12 0c0 3.9-2.65 4.3-3 7ZM9.7 19h4.6M11 21.5h2" />
      <path d="m10 9 2 2 2-2m-2 2v5M3 5l-1-1m19 1 1-1M3 11l-1 .4m19-.4 1 .4" />
    </>
  ),
  important: (
    <>
      <path d="M10.3 4a2 2 0 0 1 3.4 0l8 13.3a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3ZM12 9v4" />
      <circle cx="12" cy="16.5" r="1" stroke="none" fill="currentColor" />
    </>
  ),
  example: (
    <>
      <path d="M8 3h8m-6 0v6L4.1 18a2 2 0 0 0 1.7 3h12.4a2 2 0 0 0 1.7-3L14 9V3M7 14c3-2.5 6 2.5 10 0" />
      <path d="M9 17h.1m3.3 1h.1" strokeWidth="2.2" />
    </>
  ),
  question: (
    <>
      <path d="M21 11a9 9 0 0 1-12 8.5L3 21l1.5-5.3A9 9 0 1 1 21 11Z" />
      <path d="M9.6 8.6a2.45 2.45 0 1 1 3.85 2.3c-.9.61-1.45.8-1.45 1.95" />
      <circle cx="12" cy="15.9" r="1" stroke="none" fill="currentColor" />
    </>
  ),
};

export function CalloutIcon({ kind }: { kind: CalloutKind }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      width="22"
      height="22"
      aria-hidden="true"
    >
      {symbols[kind]}
    </svg>
  );
}

export function StoryCallout({ kind, children }: { kind: CalloutKind; children: ReactNode }) {
  return (
    <aside className="kd-callout" data-callout={kind} aria-label={callouts[kind]}>
      <span className="kd-callout-icon">
        <CalloutIcon kind={kind} />
      </span>
      <div>
        <strong className="kd-callout-title">{callouts[kind]}</strong>
        <div className="kd-callout-copy">{children}</div>
      </div>
    </aside>
  );
}
