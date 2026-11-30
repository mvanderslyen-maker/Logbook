// Flight duty period limits and commander's discretion (easyJet France, DGAC FTL 2009).
// Booklet: max FDP = FRMS Table I.3 (DocuNet). Commander may extend by up to 2 h.
// Extended FDP (e): Table J.2 = standard + 1 h, 2 sectors planned; discretion max 2 h based on J.2.
//
// DEFAULT TABLE BELOW = CAP 371 Table A (the UK scheme Table I.3 derives from). It MUST be checked
// against the real Table I.3 and can be edited in the app.

export const DEFAULT_I3 = [
  { from: '06:00', to: '07:59', fdp: ['13:00', '12:15', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00'] },
  { from: '08:00', to: '12:59', fdp: ['14:00', '13:15', '12:30', '11:45', '11:00', '10:30', '10:00', '09:30'] },
  { from: '13:00', to: '17:59', fdp: ['13:00', '12:15', '11:30', '10:45', '10:00', '09:30', '09:00', '09:00'] },
  { from: '18:00', to: '21:59', fdp: ['11:00', '10:15', '09:30', '09:00', '09:00', '09:00', '09:00', '09:00'] },
  { from: '22:00', to: '05:59', fdp: ['10:00', '09:15', '09:00', '09:00', '09:00', '09:00', '09:00', '09:00'] },
];

export const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
export const fmt = (min) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;

/** Max FDP (minutes) for a local report time (minutes after midnight) and number of sectors. */
export function maxFdp(table, localMin, sectors, extended = false) {
  const t = ((localMin % 1440) + 1440) % 1440;
  const row = table.find((r) => {
    const a = hm(r.from), b = hm(r.to);
    return a <= b ? t >= a && t <= b + 0.99 : t >= a || t <= b + 0.99;
  }) || table[table.length - 1];
  const col = Math.min(Math.max(1, sectors || 1), row.fdp.length) - 1;
  let m = hm(row.fdp[col]);
  if (extended) m += 60;
  return { min: m, row };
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
