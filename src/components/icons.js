// @ts-check
/**
 * Единый набор минималистичных inline SVG-иконок одного стиля (24×24, линия 1,8, скруглённые концы).
 * Иконки сопровождаются видимым текстом важных действий и показателей (13.8, 13.9).
 */

const PATHS = {
  lamp: '<path d="M8 21h8"/><path d="M12 21v-7"/><path d="M9 14h6l2.5-6.5h-11L9 14z"/><path d="M12 7.5V4"/><circle cx="12" cy="4" r="0.9"/>',
  brand: '<rect x="3" y="3" width="18" height="18" rx="4" fill="#E6F0EC" stroke="#21685F"/><path d="M9 16h6M12 16v-3" stroke="#21685F"/><path d="M9.2 13h5.6l2-5.5H7.2l2 5.5z" fill="#D99A35" stroke="#24312D"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="2.5"/><path d="M3 10h18"/><path d="M16 14.5h2"/><path d="M6 6l8-2.5V6"/>',
  shield: '<path d="M12 3l7.5 3v5.5c0 4.6-3.1 8.1-7.5 9.5-4.4-1.4-7.5-4.9-7.5-9.5V6L12 3z"/><path d="M9 12l2.2 2.2L15.5 9.7"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.3l3.2 2"/>',
  clients: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19c.4-3.2 2.5-5 5.5-5s5.1 1.8 5.5 5"/><circle cx="16.5" cy="9" r="2.3"/><path d="M16 14.2c2.4.2 4 1.7 4.4 4.3"/>',
  boxes: '<path d="M12 3l8 4.2v9.6L12 21l-8-4.2V7.2L12 3z"/><path d="M4 7.2l8 4.3 8-4.3M12 11.5V21"/>',
  boxRaw: '<path d="M4 7h16v12H4z"/><path d="M3 4h18v3H3z"/><path d="M9 11h6"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>',
  chart: '<path d="M4 4v16h16"/><path d="M7.5 15l3.5-4 3 2.5 5-6"/>',
  journal: '<path d="M5 4h11l3 3v13H5z"/><path d="M16 4v4h4M8.5 11h7M8.5 14.5h7M8.5 18h4"/>',
  book: '<path d="M4 5.5A2 2 0 0 1 6 3.5h5.5V20H6a2 2 0 0 0-2 2V5.5z"/><path d="M20 5.5a2 2 0 0 0-2-2h-4.5V20H18a2 2 0 0 1 2 2V5.5z"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.8c0 1.8-2.4 2-2.4 3.7"/><circle cx="12" cy="17" r="0.5" fill="currentColor"/>',
  settings: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.2 5.2l2.2 2.2M16.6 16.6l2.2 2.2M18.8 5.2l-2.2 2.2M7.4 16.6l-2.2 2.2"/>',
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  alert: '<path d="M12 3.5L2.8 20h18.4L12 3.5z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="17" r="0.6" fill="currentColor"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.6" r="0.6" fill="currentColor"/>',
  arrowRight: '<path d="M4.5 12h15M13.5 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19.5 12h-15M10.5 6l-6 6 6 6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4.5V11h-6.5"/>',
  loan: '<circle cx="12" cy="12" r="8.5"/><path d="M15 9h-4.5v6H15M10.5 12H14"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3.5v4M16 3.5v4"/>',
  home: '<path d="M3.5 11L12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h8V4M8.5 20v-6h7v6"/>',
  flask: '<path d="M9.5 3h5M10.5 3v5.5L5 18.5A1.6 1.6 0 0 0 6.4 21h11.2a1.6 1.6 0 0 0 1.4-2.5L13.5 8.5V3"/><path d="M7.5 15h9"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M8.5 14.5C7.2 13.5 6.5 12 6.5 10.3a5.5 5.5 0 0 1 11 0c0 1.7-.7 3.2-2 4.2-.6.5-1 1.2-1 1.5h-5c0-.3-.4-1-1-1.5z"/>',
};

export function icon(name, size = 20) {
  const body = PATHS[name] || PATHS.info;
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function brandMark(size = 36) {
  const body = PATHS.brand;
  return `<svg class="brand-mark" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
}
