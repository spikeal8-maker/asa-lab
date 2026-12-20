import type { AiAnalytics } from '@asa-lab/contracts';
import './ai-analytics.css';

export const operationNames: Record<string, string> = {
  chat: 'Чат',
  image: 'Изображения',
  video: 'Видео',
  '3d': '3D-модели',
  audio: 'Звук',
  stt: 'Транскрибация',
  other: 'Другие',
  regeneration: 'Повтор ответа',
};
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 8 });
export function rubles(amount: string | number | null | undefined) {
  if (amount == null || !Number.isFinite(Number(amount))) return '—';
  const n = Number(amount);
  return n > 0 && n < 1e-8 ? '< 0,00000001 ₽' : format.format(n) + ' ₽';
}

type Billing = AiAnalytics['billing'];
export function knownCost(items: Billing) {
  const costs = items?.filter((row) => row.costRub != null);
  return costs?.length ? costs.reduce((total, row) => total + Number(row.costRub), 0) : null;
}
export function AiBilling({ items }: { items: Billing }) {
  if (!items?.length) return null;
  const missing = items.reduce((total, row) => total + row.unpriced, 0);
  const local = items.reduce((total, row) => total + row.local, 0);
  const max = Math.max(1, ...items.map((row) => row.requests));
  return (
    <section className="ai-spend" aria-label="Генерации и расходы ИИ">
      <header>
        <h3>Использование ИИ</h3>
        <span>
          Подтверждённые расходы <strong>{rubles(knownCost(items))}</strong>
        </span>
      </header>
      <div className="ai-spend-labels" aria-hidden="true">
        <span>Вид работы</span>
        <span>Готово / всего</span>
        <span>Ошибки</span>
        <span>Вход → выход, токены</span>
        <span>Расходы</span>
      </div>
      {items.map((item) => (
        <div key={item.kind} className="ai-spend-item">
          <span>
            <b>{operationNames[item.kind] ?? 'Другие'}</b>
            <i aria-hidden="true">
              <i style={{ width: (100 * item.requests) / max + '%' }} />
            </i>
          </span>
          <span title="Успешно / запросов">
            {item.completed.toLocaleString('ru-RU')} / {item.requests.toLocaleString('ru-RU')}
          </span>
          <span>
            <small>Ошибки </small>
            {item.failed}
          </span>
          <span>
            <small>Токены </small>
            {item.input !== null || item.output !== null
              ? [item.input, item.output]
                  .map((x) => (x === null ? '—' : BigInt(x).toLocaleString('ru-RU')))
                  .join(' → ')
              : '—'}
          </span>
          <strong title={item.unpriced ? 'Сумма получена не для всех запросов' : undefined}>
            {rubles(item.costRub)}
            {item.unpriced && item.costRub !== null ? '*' : ''}
          </strong>
        </div>
      ))}
      {!!(missing || local) && (
        <footer>
          {missing > 0 && <span>* Без суммы от провайдера · {missing}</span>}
          {local > 0 && <span>Локальные запросы · {local}</span>}
        </footer>
      )}
    </section>
  );
}
