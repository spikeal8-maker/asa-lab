const paths = {
  next: 'm9 5 7 7-7 7',
  tune: 'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm7 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  pilot: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  follow: 'M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M7 10h10v6H7zM9 13h.1m5.9 0h.1M12 7v3',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  line: 'M4 20 20 4M3 16v5h5M16 3h5v5',
  field: 'M3 5h18v14H3zM3 10h18M3 14h18M9 5v14M15 5v14',
  image: 'M3 3h18v18H3zM3 16l5-5 4 4 3-3 6 6M16 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
  perspective: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm-8 4.5 8 4.5 8-4.5M12 12v9',
  robot:
    'M9 7h6a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4ZM12 3v4M2 11v5M22 11v5M9 16h6M9 11v1m6-1v1',
  snap: 'M5 3v10a7 7 0 0 0 14 0V3h-4v10a3 3 0 0 1-6 0V3H5Zm0 5h4m6 0h4',
  undo: 'm7 4-5 5 5 5M2 9h12a6 6 0 0 1 0 12h-3',
  redo: 'm17 4 5 5-5 5M22 9H10a6 6 0 0 0 0 12h3',
  duplicate: 'M8 8h13v13H8zM16 8V3H3v13h5M11 14.5h7M14.5 11v7',
  remove: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  trace: 'M5.5 18.5l13-13M6 20a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM22 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
};

export function FieldPanelIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
