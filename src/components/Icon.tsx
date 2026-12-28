const paths = {
  refresh: 'M20 4v6h-6M4 20v-6h6M4 9a8.5 8.5 0 0 1 16 1M20 15a8.5 8.5 0 0 1-16-1',
  spark: 'M10 3q1 8 9 9-8 1-9 10Q9 13 1 12q8-1 9-9zM19 1v6m-3-3h6',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3Q4 12 12 21Q20 12 12 3',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  sidebar: 'M3 4h18v16H3zM9 4v16M5 8h2',
  arrowUp: 'M12 20V4m-7 7 7-7 7 7',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  copy: 'M9 8h11v13H9zM5 16H3V3h11v2',
  external: 'M9 5H4v15h15v-5M13 4h7v7M20 4 10 14',
  fund: 'M11 3a9 9 0 1 0 10 10H11zM15 3v6h6a8 8 0 0 0-6-6z',
  bank: 'M2 9l10-6 10 6H2zm3 3v6m5-6v6m4-6v6m5-6v6M3 21h18',
  home: 'M3 3h7v9H3zM14 3h7v5h-7zM3 16h7v5H3zM14 12h7v9h-7z',
  wallet: 'M20 8V5a2 2 0 0 0-2-2L5 6a3 3 0 0 0-2 3v9a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1H4m17 4h-5a2 2 0 0 0 0 4h5',
  chart: 'M4 20V10h3v10zm7 0V4h3v16zm7 0v-7h3v7z',
  trade: 'M3 7h17l-4-4M21 17H4l4 4',
  snapshot: 'M3 9a2 2 0 0 1 2-2h2l2-3h6l2 3h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  plus: 'M12 5v14M5 12h14',
  right: 'm9 6 6 6-6 6',
  date: 'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16',
  backup: 'M12 3v12m-5-5 5 5 5-5M4 14v6h16v-6',
  storage: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 1 0 16 0V6M4 12a8 3 0 1 0 16 0',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hidden: 'M3 3l18 18M10 5a12 12 0 0 1 12 7l-3 4m-3 2C9 21 4 16 2 12l4-5',
  shield: 'M12 2l8 3v7q0 6-8 10-8-4-8-10V5zM8 12l3 3 5-6',
  target: 'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 9-9m-4 0v4h4',
};
export type IconName = keyof typeof paths;
export default function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} className="shrink-0" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
