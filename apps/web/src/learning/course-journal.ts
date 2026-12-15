import type { GradebookEntry } from '../api';

export const reviewFilters = {
  waiting: 'Ждут проверки',
  all: 'Все ученики',
  started: 'В работе',
  returned: 'На доработке',
  checked: 'Проверены',
  untouched: 'Не начато',
} as const;
export type ReviewFilter = keyof typeof reviewFilters;
export function reviewState(item: GradebookEntry): ReviewFilter | null {
  if (
    item.removedFromClass ||
    item.state === 'not_applicable' ||
    item.canonicalState?.flags.includes('legacy_unresolved')
  )
    return null;
  switch (item.state) {
    case 'submitted':
    case 'waiting_review':
    case 'evaluating':
      return 'waiting';
    case 'in_progress':
      return 'started';
    case 'changes_requested':
      return 'returned';
    case 'not_started':
      return 'untouched';
    case 'completed':
    case 'closed':
      return 'checked';
    default:
      return 'all';
  }
}

// Keep the anchor in roster order after grading removes it from the selected filter.
export function reviewNeighbours(
  items: GradebookEntry[],
  opened: GradebookEntry,
  filter: ReviewFilter,
  query: string,
) {
  const relevant = items.filter(
    (item) =>
      item.assignmentId === opened.assignmentId &&
      item.courseRunId === opened.courseRunId &&
      reviewState(item) !== null &&
      (item.seatId === opened.seatId || item.displayLabel.toLowerCase().includes(query)),
  );
  const anchor = relevant.findIndex((item) => item.seatId === opened.seatId);
  const matches = (item: GradebookEntry) => filter === 'all' || reviewState(item) === filter;
  const filtered = relevant.filter(matches);
  const before = anchor < 0 ? [] : relevant.slice(0, anchor).filter(matches);
  const after = anchor < 0 ? [] : relevant.slice(anchor + 1).filter(matches);
  return {
    filtered,
    previous: before.at(-1),
    next: after[0] ?? (filter === 'waiting' && !matches(opened) ? before[0] : undefined),
  };
}

function escapeField(value: string | number | null) {
  let text = String(value ?? '');
  // Spreadsheet importers interpret formula prefixes even after whitespace.
  if (typeof value === 'string' && /^[=+@-]/u.test(text.trimStart())) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

// Count assigned practices only. Material readings and a course grade cannot
// be inferred from this matrix. A reviewed failure need not be complete.
export function practiceSummary(
  course: string,
  rows: [string, string][],
  columns: [string, string][],
  cells: Map<string, GradebookEntry>,
) {
  return rows.flatMap(([seat, name]) => {
    const totals = { seat, name, assigned: 0, completed: 0, waiting: 0, returned: 0, excused: 0 };
    for (const [assignment] of columns) {
      const item = cells.get(seat + ':' + assignment);
      if (
        !item ||
        item.courseRunId !== course ||
        item.removedFromClass ||
        item.state === 'not_applicable'
      )
        continue;
      const state = item.canonicalState;
      if (state?.flags.includes('excused') || item.outcome === 'excused') {
        totals.excused++;
        continue;
      }
      totals.assigned++;
      if (state?.flags.includes('legacy_unresolved')) continue;
      if (state?.selectedResult?.completionValue === true) totals.completed++;
      if (reviewState(item) === 'waiting') totals.waiting++;
      if (reviewState(item) === 'returned') totals.returned++;
    }
    return totals.assigned || totals.excused ? [totals] : [];
  });
}

function journalRows(
  rows: [string, string][],
  columns: [string, string][],
  cells: Map<string, GradebookEntry>,
  label: (item: GradebookEntry) => string,
) {
  const lines: (string | number | null)[][] = [
    ['Ученик', 'Курс', 'Работа', 'Статус', 'Баллы', 'Максимум', 'Оценка', 'Попытка', 'Сдано (UTC)'],
  ];
  for (const [seat, name] of rows) {
    for (const [assignment, title] of columns) {
      const item = cells.get(seat + ':' + assignment);
      if (!item || item.removedFromClass || item.state === 'not_applicable') continue;
      lines.push([
        name,
        item.courseTitle ?? '',
        title,
        label(item),
        item.points,
        item.maxPoints,
        item.displayGrade,
        item.attemptNumber,
        item.submittedAt,
      ]);
    }
  }
  return lines;
}

export function courseJournalCsv(...params: Parameters<typeof journalRows>) {
  return (
    '\ufeff' +
    journalRows(...params)
      .map((line) => line.map(escapeField).join(';'))
      .join('\r\n') +
    '\r\n'
  );
}

// Use inline strings, never formula cells, for all user-supplied values.
// Only load the bundled ZIP writer when the teacher requests this format.
export async function courseJournalXlsx(...params: Parameters<typeof journalRows>) {
  const { zipSync, strToU8 } = await import('three/addons/libs/fflate.module.js');
  const xml = (text: string) =>
    text
      .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  const rows = journalRows(...params).map((row, i) => {
    const cells = row
      .map((value, j) => {
        const ref = String.fromCharCode(65 + j) + (i + 1);
        if (value == null) return '';
        return typeof value === 'number' && Number.isFinite(value)
          ? `<c r="${ref}"><v>${value}</v></c>`
          : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(String(value))}</t></is></c>`;
      })
      .join('');
    return `<row r="${i + 1}">${cells}</row>`;
  });
  const doc = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relationship = (type: string, target: string) =>
    strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${doc}/${type}" Target="${target}"/></Relationships>`,
    );
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const data = zipSync(
    {
      '[Content_Types].xml':
        strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/></Types>`),
      '_rels/.rels': relationship('officeDocument', 'xl/workbook.xml'),
      'xl/workbook.xml': strToU8(
        `<workbook xmlns="${main}" xmlns:r="${doc}"><sheets><sheet name="Журнал" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': relationship('worksheet', 'worksheets/sheet1.xml'),
      'xl/worksheets/sheet1.xml':
        strToU8(`<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols><col min="1" max="4" width="32" customWidth="1"/><col min="5" max="8" width="13" customWidth="1"/><col min="9" max="9" width="29" customWidth="1"/></cols>
    <sheetData>${rows.join('')}</sheetData><autoFilter ref="A1:I${rows.length}"/></worksheet>`),
    },
    { level: 1 },
  );
  return new Blob([new Uint8Array(data)], { type: mime + '.sheet' });
}

export function downloadCourseJournal(content: string | Blob) {
  const isCsv = typeof content === 'string';
  const url = URL.createObjectURL(
    isCsv ? new Blob([content], { type: 'text/csv;charset=utf-8' }) : content,
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'Журнал-' + new Date().toISOString().slice(0, 10) + (isCsv ? '.csv' : '.xlsx');
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
