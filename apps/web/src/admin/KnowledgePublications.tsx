import { useState } from 'react';
import { api, type PublicKnowledgeItem } from '../api';
import { PortalLink } from '../components/PortalLink';

export function KnowledgePublications() {
  const [page, setPage] = useState<{
    items: PublicKnowledgeItem[];
    offset: number;
    next: number | null;
  }>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load(offset: number) {
    setBusy(true);
    setFailed(false);
    const result = await api.publicKnowledge(offset);
    if (result.ok) setPage({ items: result.data.items, offset, next: result.data.nextOffset });
    else setFailed(true);
    setBusy(false);
  }
  return (
    <details
      className="admin-knowledge"
      onToggle={(event) => {
        if (event.currentTarget.open && !busy && !page) void load(0);
      }}
    >
      <summary>Знания · публичные курсы</summary>
      <p>
        Показаны только опубликованные курсы с доступом «Всем». Автор управляет записью в разделе
        «Курсы и задания».
      </p>
      {busy ? <p role="status">Загружаем курсы…</p> : null}
      {failed ? <p role="alert">Не удалось загрузить курсы.</p> : null}
      {!busy && !failed && page?.items.length === 0 ? <p>Публичных курсов пока нет.</p> : null}
      <ul>
        {page?.items.map((item) => (
          <li key={item.id}>
            <PortalLink href={'/#/knowledge/' + encodeURIComponent(item.id)}>
              {item.title}
            </PortalLink>
            <span>
              {item.authorName} · Уроков {item.lessonCount} ·{' '}
              {item.enrollmentOpen ? 'Бесплатная запись' : 'Только просмотр'}
            </span>
          </li>
        ))}
      </ul>
      <div>
        {page?.offset ? (
          <button
            className="btn-secondary"
            type="button"
            disabled={busy}
            onClick={() => void load(Math.max(0, page.offset - 24))}
          >
            Предыдущие
          </button>
        ) : null}
        <button
          className="btn-secondary"
          type="button"
          disabled={busy}
          onClick={() => void load(0)}
        >
          Обновить курсы
        </button>
        {page?.next != null ? (
          <button
            className="btn-secondary"
            type="button"
            disabled={busy}
            onClick={() => void load(page.next ?? 0)}
          >
            Следующие
          </button>
        ) : null}
      </div>
    </details>
  );
}
