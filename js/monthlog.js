// Monthly pay log: WFLY triggered, IDO / DDO (pure functions, usable in Node tests).
// Duties come from the roster parser: {id/date 'YYYY-MM-DD' (UTC day), code, first, start, end (ms UTC), off, legs}.

const ACTIVITY = (d) => !!d && !d.off && ((d.legs && d.legs.length) || !!d.start) && !/^WFLY/i.test(d.code || '');

/** Local {date:'YYYY-MM-DD', min: minutes after midnight} of a UTC instant in time zone tz. */
export function localParts(ms, tz) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, min: (+p.hour % 24) * 60 + +p.minute };
  } catch (e) {
    // time zone unknown to this browser: use the device's local time (the phone is set to the base time)
    const d = new Date(ms), z = (n) => String(n).padStart(2, '0');
    return { date: `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`, min: d.getHours() * 60 + d.getMinutes() };
  }
}

const nextDay = (iso) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/**
 * WIDO: a duty ending after 00:00 local (base time) the day before a day off.
 * DDO if it ends up to 01:29 local, IDO from 01:30. Dated on the day off that was encroached.
 */
export function widoEvents(duties, tz) {
  const byDate = new Map(duties.map((d) => [d.date, d]));
  const out = [];
  for (const d of duties) {
    if (!d.start || !d.end || d.off) continue;
    const s = localParts(d.start, tz), e = localParts(d.end, tz);
    if (e.date <= s.date) continue; // ended before local midnight
    const off = byDate.get(nextDay(d.date));
    if (!off || !off.off) continue;
    out.push({ date: off.date, dutyDate: d.date, kind: e.min <= 89 ? 'DDO' : 'IDO', end: d.end, endLocal: `${String(Math.floor(e.min / 60)).padStart(2, '0')}:${String(e.min % 60).padStart(2, '0')}` });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** WFLY days that carry an activity in the roster (WFLY printed on the day, then flights or a duty). */
export function wflyInRoster(duties) {
  return duties.filter((d) => /^WFLY/i.test(d.first || '') && ((d.legs && d.legs.length) || d.start) && !d.off)
    .map((d) => ({ date: d.date, what: d.code === 'FLT' ? (d.sectors || []).join(' · ') : d.code }));
}

/** WFLY triggered by a roster change: the day was WFLY in the previous import, it is now an activity. */
export function wflyFromChange(before, after) {
  if (!before || !after || !/^WFLY/i.test(before.code || '') || !ACTIVITY(after)) return null;
  return { date: after.date, what: after.code === 'FLT' ? (after.sectors || []).join(' · ') : after.code };
}
