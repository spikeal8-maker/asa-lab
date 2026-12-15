import type { ReactNode } from 'react';

const symbols = {
  course: 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14',
  library: 'M4 4v16M8 4v16M12 8v12M15 5l5 14',
  project: 'm12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8M12 13v9',
  quiz: 'm3 6 2 2 4-5M12 6h9M3 13h5M12 13h9M3 20h5M12 20h9',
  essay: 'm16 4 4 4M5 15 17 3a1.4 1.4 0 0 1 2 0l2 2a1.4 1.4 0 0 1 0 2L9 19l-6 2 2-6ZM14 21h7',
  file: 'M14 3H5v18h14V8l-5-5v5h5M8 13h8M8 17h5',
  manual: 'M6 3h12v18l-6-4-6 4V3Z',
};
export type MaterialKind = Exclude<keyof typeof symbols, 'course' | 'library'>;

export const materialNames: Record<MaterialKind, string> = {
  project: 'Проектная практика',
  quiz: 'Тест',
  essay: 'Письменный ответ',
  file: 'Файловый ответ',
  manual: 'Материал курса',
};

export function materialKind(kind: string): MaterialKind | null {
  return Object.hasOwn(materialNames, kind) ? (kind as MaterialKind) : null;
}

export function MaterialIcon({ kind }: { readonly kind: keyof typeof symbols }) {
  return (
    <span className={`author-icon is-${kind}`} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        width="21"
        height="21"
      >
        <path d={symbols[kind]} />
      </svg>
    </span>
  );
}

export function AuthoringStart({
  kind,
  title,
  description,
  children,
}: {
  readonly kind: keyof typeof symbols;
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="author-start">
      <MaterialIcon kind={kind} />
      <div>
        <h2>{title}</h2>
        <p>{description}</p>
        <div className="author-actions">{children}</div>
      </div>
    </div>
  );
}

export interface LessonSource {
  readonly title: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly manual: boolean;
}
