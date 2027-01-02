const paths = {
  write: 'M12 20H4v-8L15 1l8 8-11 11ZM12 4l8 8M4 13l7 7M16 20h6',
  person: 'M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2',
  all: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  course: 'M2 5q5-2 10 1 5-3 10-1v14q-5-2-10 1-5-3-10-1zM12 6v14',
  article:
    'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM9 8h6M9 12h6M9 16h3',
  news: 'M4 9h4l12-5v15L8 14H4a2 2 0 0 1-2-2v-1a2 2 0 0 1 2-2ZM8 9v5M5 14l2 6h3l-2-6',
  mine: 'M4 13v7h16v-7M8 15l1-4L18 2l4 4-9 9-5 1ZM15 5l4 4',
  messages: 'M4 17h16l-2-4V9a6 6 0 0 0-12 0v4zM10 20q2 2 4 0M12 2v1',
};
export function KnowledgeIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
