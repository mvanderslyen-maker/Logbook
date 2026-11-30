// Flight duty period limits and commander's discretion (easyJet France, DGAC FTL 2009).
// Max FDP = FRMS Table I.3 (DocuNet, below). Commander may extend by up to 2 h.
// Extended FDP (e): Table J.2 (DocuNet), 1 & 2 sectors only; discretion max 2 h based on J.2.
//
// Table I.3 — easyJet "Maximum Daily FDP Document" (DocuNet), flight crew based in France,
// Germany and Italy. Columns = sectors: 1&2, 3, 4, 5, 6, 7, 8, 9, 10. Start of FDP in local time.
export const I3_SECTORS = ['1 & 2', '3', '4', '5', '6', '7', '8', '9', '10'];
export const DEFAULT_I3 = [
  { from: '06:00', to: '07:59', fdp: ['12:15', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '08:00', to: '12:59', fdp: ['13:00', '12:30', '11:45', '11:00', '10:30', '10:00', '09:30', '09:30', '09:00'] },
  { from: '13:00', to: '13:29', fdp: ['12:15', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '13:30', to: '13:59', fdp: ['12:15', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '14:00', to: '14:29', fdp: ['12:15', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '14:30', to: '14:59', fdp: ['12:15', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '15:00', to: '15:29', fdp: ['12:00', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '15:30', to: '15:59', fdp: ['11:45', '11:15', '10:45', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '16:00', to: '16:29', fdp: ['11:30', '11:00', '10:30', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00'] },
  { from: '16:30', to: '16:59', fdp: ['11:15', '10:45', '10:15', '09:45', '09:15', '09:00', '09:00', '09:00', '09:00'] },
  { from: '17:00', to: '17:59', fdp: ['11:00', '10:30', '10:00', '09:30', '09:00', '09:00', '09:00', '09:00', '09:00'] },
  { from: '18:00', to: '21:59', fdp: ['11:00', '10:30', '09:45', '09:00', '09:00', '09:00', '09:00', '09:00', '09:00'] },
  { from: '22:00', to: '05:59', fdp: ['10:15', '09:30', '09:00', '09:00', '09:00', '09:00', '09:00', '09:00', '09:00'] },
];

// Table J.2 — extended FDP ("e"), France and Germany: only 1 & 2 sectors; null = N/A (no extended FDP).
export const DEFAULT_J2 = [
  { from: '06:00', to: '06:14', fdp: null },
  { from: '06:15', to: '06:29', fdp: '13:15' },
  { from: '06:30', to: '06:44', fdp: '13:15' },
  { from: '06:45', to: '06:59', fdp: '13:15' },
  { from: '07:00', to: '07:59', fdp: '13:15' },
  { from: '08:00', to: '12:59', fdp: '14:00' },
  { from: '13:00', to: '14:29', fdp: '13:15' },
  { from: '14:30', to: '14:59', fdp: '13:15' },
  { from: '15:00', to: '15:29', fdp: '13:00' },
  { from: '15:30', to: '15:59', fdp: '12:45' },
  { from: '16:00', to: '16:29', fdp: '12:30' },
  { from: '16:30', to: '16:59', fdp: '12:15' },
  { from: '17:00', to: '17:29', fdp: '12:00' },
  { from: '17:30', to: '17:59', fdp: '11:45' },
  { from: '18:00', to: '18:29', fdp: '11:30' },
  { from: '18:30', to: '18:59', fdp: '11:15' },
  { from: '19:00', to: '05:59', fdp: null },
];

export const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
export const fmt = (min) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;

const rowFor = (table, t) => table.find((r) => {
  const a = hm(r.from), b = hm(r.to);
  return a <= b ? t >= a && t <= b + 0.99 : t >= a || t <= b + 0.99;
}) || table[table.length - 1];

/** Max FDP (minutes) for a local report time (minutes after midnight) and number of sectors.
 * extended = Table J.2 (1 & 2 sectors only); when J.2 says N/A, returns the I.3 value with `na: true`. */
export function maxFdp(table, localMin, sectors, extended = false, j2 = DEFAULT_J2) {
  const t = ((localMin % 1440) + 1440) % 1440;
  const row = rowFor(table, t);
  const col = Math.min(Math.max(2, sectors || 1), row.fdp.length + 1) - 2; // column 0 = 1 & 2 sectors
  const std = hm(row.fdp[col]);
  if (!extended) return { min: std, row };
  const jr = rowFor(j2, t);
  if ((sectors || 1) > 2 || !jr.fdp) return { min: std, row, na: true, jrow: jr };
  return { min: hm(jr.fdp), row, jrow: jr };
}

/** Local minutes after midnight of a UTC timestamp in an IANA time zone. */
export function localMinutes(ms, tz) {
  try {
    const p = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz || undefined }).formatToParts(new Date(ms));
    const g = (t) => +p.find((x) => x.type === t).value;
    return (g('hour') % 24) * 60 + g('minute');
  } catch (e) {
    const d = new Date(ms);
    return d.getHours() * 60 + d.getMinutes();
  }
}

export const DISCRETION_MAX = 120;
export const POST_FLIGHT = 30; // duty ends 30 min after last on-block (roster)
