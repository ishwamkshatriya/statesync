// StateSync icon set. Every icon is drawn by hand for this project (24x24 grid,
// rounded 2px strokes). No third-party artwork: original work, released with
// the project under its own licence, so there is nothing to attribute.
const P = {
  note: '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4M10 12h6M10 16h6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="3"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="3"/><path d="M8 11V8a4 4 0 017.5-2"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0012 3z"/>',
  calendar: '<rect x="4" y="5" width="16" height="16" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  ticket: '<path d="M3 9V7a2 2 0 012-2h14a2 2 0 012 2v2a3 3 0 000 6v2a2 2 0 01-2 2H5a2 2 0 01-2-2v-2a3 3 0 000-6z"/><path d="M14 6v2M14 11v2M14 16v2"/>',
  cloud: '<path d="M7 18a4 4 0 01-.5-8 5.5 5.5 0 0110.6-1A4.5 4.5 0 0117 18z"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z"/>',
  book: '<path d="M5 4h9a4 4 0 014 4v12H9a4 4 0 01-4-4z"/><path d="M5 16a4 4 0 014-4h9"/>',
  code: '<path d="M9 8l-5 4 5 4M15 8l5 4-5 4M13 5l-2 14"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="3"/><path d="M9 7V5a2 2 0 012-2h2a2 2 0 012 2v2M3 13h18"/>',
  cart: '<path d="M3 4h3l2 11h10l2-8H7"/><circle cx="9" cy="19" r="1.3"/><circle cx="17" cy="19" r="1.3"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  plane: '<path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/>',
  dumbbell: '<path d="M6 8v8M18 8v8M3 10v4M21 10v4M6 12h12"/>',
  money: '<circle cx="12" cy="12" r="9"/><path d="M14.5 9.2a2.7 2 0 00-2.5-1.4c-1.5 0-2.5.8-2.5 2s1 1.6 2.5 2 2.5.8 2.5 2-1 2-2.5 2a2.7 2 0 01-2.5-1.4M12 5.5v2M12 16.5v2"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  // interface icons
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>',
  power: '<path d="M12 3v8M6.5 6.5a8 8 0 1011 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pen: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
};
const GRAD = {
  note: ['#22d3ee', '#3b82f6'], lock: ['#a78bfa', '#6366f1'], link: ['#34d399', '#06b6d4'],
  bulb: ['#fde047', '#fb923c'], calendar: ['#fb7185', '#f43f5e'], ticket: ['#f472b6', '#a855f7'],
  cloud: ['#93c5fd', '#818cf8'], star: ['#fbbf24', '#f97316'], heart: ['#fb7185', '#ec4899'],
  book: ['#4ade80', '#16a34a'], code: ['#38bdf8', '#2563eb'], briefcase: ['#fdba74', '#ea580c'],
  cart: ['#a3e635', '#22c55e'], music: ['#e879f9', '#7c3aed'], plane: ['#5eead4', '#0ea5e9'],
  dumbbell: ['#fb923c', '#ef4444'], money: ['#86efac', '#10b981'], spark: ['#f0abfc', '#6366f1'],
};
export const CATEGORY_ICONS = Object.keys(GRAD);
// first matching keyword wins
const KEYWORDS = [
  ['lock', ['private', 'secret', 'vault', 'password', 'locked']],
  ['calendar', ['daily', 'log', 'journal', 'diary', 'today', 'schedule', 'week']],
  ['bulb', ['idea', 'brain', 'brainstorm', 'invent', 'project']],
  ['ticket', ['reserv', 'booking', 'ticket', 'event', 'appointment', 'rsvp']],
  ['cloud', ['thought', 'mind', 'feel', 'vent', 'random', 'dream']],
  ['link', ['url', 'link', 'bookmark', 'web', 'read later', 'resource']],
  ['book', ['study', 'learn', 'course', 'class', 'school', 'college', 'book', 'exam']],
  ['code', ['code', 'dev', 'bug', 'hack', 'tech', 'program']],
  ['briefcase', ['work', 'job', 'career', 'office', 'meeting', 'client', 'intern']],
  ['cart', ['shop', 'buy', 'grocer', 'wishlist', 'order']],
  ['music', ['music', 'song', 'playlist', 'lyrics']],
  ['plane', ['travel', 'trip', 'flight', 'vacation', 'holiday']],
  ['dumbbell', ['gym', 'fit', 'health', 'workout', 'diet']],
  ['money', ['money', 'budget', 'finance', 'expense', 'bill', 'salary']],
  ['heart', ['love', 'friend', 'family', 'date', 'gift', 'wish']],
  ['star', ['fav', 'star', 'best', 'important', 'goal']],
  ['note', ['main', 'notes', 'general', 'inbox', 'misc']],
];
export function autoIcon(name) {
  const n = String(name || '').toLowerCase();
  for (const [key, words] of KEYWORDS) if (words.some((w) => n.includes(w))) return key;
  return 'spark';
}
export const folderIcon = (f) => (f.icon && P[f.icon] ? f.icon : autoIcon(f.name));
const svg = (key, size) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[key] || P.spark}</svg>`;
// Gradient "app tile" for categories.
export function tile(key, size = 28) {
  const el = document.createElement('span');
  const g = GRAD[key] || GRAD.spark;
  el.className = 'ico-tile';
  el.style.setProperty('--ico-size', size + 'px');
  el.style.background = `linear-gradient(135deg, ${g[0]}, ${g[1]})`;
  el.innerHTML = svg(key, Math.round(size * 0.58));
  return el;
}
// Plain line icon for interface buttons.
export function line(key, size = 18) {
  const el = document.createElement('span');
  el.className = 'ico-line';
  el.innerHTML = svg(key, size);
  return el;
}
// Any element with data-ico="trash" gets that icon in front of its text.
export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll('[data-ico]')) {
    if (el.querySelector('.ico-line')) continue;
    el.prepend(line(el.dataset.ico));
  }
}
