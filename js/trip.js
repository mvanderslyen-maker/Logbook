// "Voyage": easyJet flights from A to B, direct or with one stop, from public schedule data (AeroDataBox via RapidAPI).
// Budget-friendly: departures from A + arrivals at B (12 h windows), joined on the intermediate airport.

export const EZY_IATA = ['U2', 'DS', 'EC'];
export const EZY_ICAO = ['EZY', 'EZS', 'EJU'];
const HOST = 'aerodatabox.p.rapidapi.com';

export const isEasyJet = (f) => {
  const a = f.airline || {};
  return EZY_IATA.includes(a.iata) || EZY_ICAO.includes(a.icao) || /easyjet/i.test(a.name || '') || /^(U2|DS|EC|EZY|EZS|EJU)\s?\d/i.test(f.number || '');
};
const toMs = (s) => (s ? Date.parse(String(s).replace(' ', 'T')) : NaN);

/** Normalise one AeroDataBox flight (withLeg=true) into {no, dep, arr, off, on, offLocal, onLocal, model, status}. */
export function normFlight(f, queried, direction) {
  const d = f.departure || (direction === 'Departure' ? f.movement : null) || {};
  const a = f.arrival || (direction === 'Arrival' ? f.movement : null) || {};
  const ap = (m, fallback) => ((m.airport && (m.airport.iata || m.airport.icao)) || fallback || '').toUpperCase();
  const st = (m) => m.scheduledTime || m.scheduledTimeUtc && { utc: m.scheduledTimeUtc, local: m.scheduledTimeLocal } || {};
  const sd = st(d), sa = st(a);
  return {
    no: String(f.number || '').replace(/\s+/g, ' ').trim(),
    dep: ap(d, direction === 'Departure' ? queried : ''),
    arr: ap(a, direction === 'Arrival' ? queried : ''),
    off: toMs(sd.utc), on: toMs(sa.utc),
    offLocal: sd.local || '', onLocal: sa.local || '',
    model: (f.aircraft && f.aircraft.model) || '',
    status: f.status || '',
  };
}

/** Fetch one 12 h window of departures or arrivals (cached). */
export async function fetchWindow(code, fromLocal, toLocal, direction, key, cache) {
  const ck = `${code}|${direction}|${fromLocal}`;
  const hit = cache && cache[ck];
  if (hit && Date.now() - hit.t < 6 * 3600000) return { flights: hit.f, cached: true };
  const u = `https://${HOST}/flights/airports/iata/${code}/${fromLocal}/${toLocal}?withLeg=true&direction=${direction}&withCancelled=false&withCodeshared=false&withCargo=false&withPrivate=false&withLocation=false`;
  const r = await fetch(u, { headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': HOST } });
  if (r.status === 204) { if (cache) cache[ck] = { t: Date.now(), f: [] }; return { flights: [], cached: false }; }
  if (!r.ok) {
    const msg = r.status === 401 || r.status === 403 ? 'clé refusée (vérifiez l\'abonnement gratuit à AeroDataBox sur RapidAPI)' : r.status === 429 ? 'quota de requêtes atteint' : 'HTTP ' + r.status;
    throw new Error(msg);
  }
  const j = await r.json();
  const list = (direction === 'Departure' ? j.departures : j.arrivals) || [];
  const flights = list.filter(isEasyJet).map((f) => normFlight(f, code, direction)).filter((f) => f.dep && f.arr && !isNaN(f.off) && !isNaN(f.on));
  if (cache) cache[ck] = { t: Date.now(), f: flights };
  return { flights, cached: false };
}

const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const halves = (day) => [[`${day}T00:00`, `${day}T11:59`], [`${day}T12:00`, `${day}T23:59`]];

/** Windows needed for a search, so the caller can announce the request count. */
export function plan({ from, to, date, via, maxCx }) {
  const w = halves(date).map(([a, b]) => [from, a, b, 'Departure']);
  if (via) {
    const days = [date];
    if (maxCx > 6 * 60) days.push(addDays(date, 1));
    for (const d of days) for (const [a, b] of halves(d)) w.push([to, a, b, 'Arrival']);
  }
  return w;
}

/** Direct and one-stop itineraries, sorted by arrival time. */
export function itineraries({ from, to, deps, arrs, direct, via, minCx, maxCx }) {
  const out = [];
  if (direct) for (const f of deps) if (f.arr === to) out.push({ legs: [f] });
  if (via) {
    for (const a of deps) {
      if (a.arr === to || a.arr === from) continue;
      for (const b of arrs) {
        if (b.dep !== a.arr) continue;
        const cx = (b.off - a.on) / 60000;
        if (cx >= minCx && cx <= maxCx) out.push({ legs: [a, b], cx });
      }
    }
  }
  const seen = new Set();
  return out.filter((it) => { const k = it.legs.map((l) => l.no + l.off).join('|'); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((x, y) => x.legs[x.legs.length - 1].on - y.legs[y.legs.length - 1].on || x.legs[0].off - y.legs[0].off);
}
