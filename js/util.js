// Small helpers shared by every module (pure functions, usable in Node tests).

export const MIN = 60000;
export const DAY = 86400000;

/** "2: 33", "2:33", "1", "31", "2,55" -> minutes (null if empty). */
export function parseDuration(s) {
  if (s == null) return null;
  s = String(s).trim().replace(/\s+/g, '');
  if (!s) return null;
  let m = s.match(/^(\d+):(\d{1,2})$/);
  if (m) return +m[1] * 60 + +m[2];
  m = s.match(/^(\d+)[,.](\d+)$/);
  if (m) return Math.round(parseFloat(m[1] + '.' + m[2]) * 60);
  if (/^\d+$/.test(s)) return +s * 60;
  return null;
}

/** "7:36", "07:36", "07:36​" -> {h, m} or null. */
export function parseClock(s) {
  if (s == null) return null;
  const m = String(s).replace(/[​\s]/g, '').match(/^(\d{1,2})[:h](\d{2})$/);
  if (!m || +m[1] > 24 || +m[2] > 59) return null;
  return { h: +m[1] % 24, m: +m[2] };
}

/** minutes -> "H:MM" */
export function fmtHM(min) {
  if (min == null || isNaN(min)) return '';
  const neg = min < 0;
  min = Math.round(Math.abs(min));
  const s = Math.floor(min / 60) + ':' + String(min % 60).padStart(2, '0');
  return neg ? '-' + s : s;
}

/** minutes -> "1 234:05" with thin grouping, for big totals */
export function fmtHMBig(min) {
  const s = fmtHM(min);
  const [h, m] = s.split(':');
  if (m == null) return s;
  return h.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ':' + m;
}

export const pad2 = (n) => String(n).padStart(2, '0');

/** Date -> "YYYY-MM-DD" (UTC) */
export function isoDate(d) {
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}
/** Date -> "HH:MM" (UTC) */
export function isoClock(d) {
  return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}
/** "YYYY-MM-DD" -> "dd/mm/yy" */
export function fmtDateShort(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return d + '/' + m + '/' + y.slice(2);
}
/** "YYYY-MM-DD" -> "dd/mm/yyyy" */
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return d + '/' + m + '/' + y;
}

/** Build a UTC Date from y,mo(1-12),d,h,mi */
export function utc(y, mo, d, h = 0, mi = 0) {
  return new Date(Date.UTC(y, mo - 1, d, h, mi));
}

/** Parse many date spellings into {y,m,d}. Accepts d/m/yy, d/m/yyyy, yyyy-mm-dd,
 * 03-AUG-2005, "1 févr. 2018", Excel serial numbers. */
const MONTHS = {
  jan: 1, janv: 1, feb: 2, fev: 2, 'fév': 2, fevr: 2, 'févr': 2, mar: 3, mars: 3, apr: 4, avr: 4,
  may: 5, mai: 5, jun: 6, juin: 6, jul: 7, juil: 7, aug: 8, 'aoû': 8, aou: 8, 'août': 8, aout: 8,
  sep: 9, sept: 9, oct: 10, nov: 11, dec: 12, 'déc': 12,
};
export function parseDateAny(s) {
  if (s == null) return null;
  if (typeof s === 'number' && s > 20000 && s < 80000) {
    const d = new Date(Math.round((s - 25569) * DAY));
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
  }
  s = String(s).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += y < 70 ? 2000 : 1900;
    return { y, m: +m[2], d: +m[1] };
  }
  m = s.match(/^(\d{1,2})[-\s]+([A-Za-zéûô]+)\.?[-\s]+(\d{2,4})$/);
  if (m) {
    const mo = MONTHS[m[2].toLowerCase().replace(/\.$/, '')];
    let y = +m[3];
    if (y < 100) y += 2000;
    if (mo) return { y, m: mo, d: +m[1] };
  }
  return null;
}

export function validYMD(p) {
  if (!p) return false;
  const d = utc(p.y, p.m, p.d);
  return d.getUTCFullYear() === p.y && d.getUTCMonth() + 1 === p.m && d.getUTCDate() === p.d && p.y > 1950 && p.y < 2100;
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function normReg(r) {
  return String(r || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function titleCase(s) {
  return String(s || '').toLowerCase().replace(/(^|[\s\-'])([a-zà-ÿ])/g, (a, b, c) => b + c.toUpperCase());
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Simple normalisation used for name search / matching. */
export function normName(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
}
/** Same person whatever the order ("Marc Vanderslyen" vs "VANDERSLYEN MARC"). */
export function nameKey(s) {
  return normName(s).split(' ').filter(Boolean).sort().join(' ');
}
