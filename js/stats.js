// Totals, rolling windows, per-type / per-registration / per-pilot aggregations.
import { DAY, nameKey } from './util.js';
import { typeInfo } from './types.js';
import { functionTimes, engineTimes, isPast } from './flight.js';

export function emptyTotals() {
  return { n: 0, block: 0, night: 0, ifr: 0, pic: 0, cop: 0, dual: 0, ins: 0, se: 0, me: 0, mp: 0,
    toDay: 0, toNight: 0, ldgDay: 0, ldgNight: 0, sim: 0, simN: 0 };
}

export function addFlight(t, f) {
  if (f.kind === 'sim') { t.sim += f.simMin || 0; t.simN++; return t; }
  const b = f.block || 0;
  t.n++; t.block += b; t.night += f.night || 0; t.ifr += f.ifr ? b : 0;
  const ft = functionTimes(f); t.pic += ft.pic; t.cop += ft.cop; t.dual += ft.dual; t.ins += ft.ins;
  const et = engineTimes(f); t.se += et.se; t.me += et.me; t.mp += et.mp;
  t.toDay += f.toDay || 0; t.toNight += f.toNight || 0; t.ldgDay += f.ldgDay || 0; t.ldgNight += f.ldgNight || 0;
  return t;
}

export function addTotals(a, b) {
  const r = { ...a };
  for (const k of Object.keys(b)) if (typeof b[k] === 'number') r[k] = (r[k] || 0) + b[k];
  return r;
}

export function totals(flights) {
  const t = emptyTotals();
  for (const f of flights) addFlight(t, f);
  return t;
}

/** Flights done (block-on) in the `days` days before `now`. */
export function windowFlights(flights, days, now = Date.now()) {
  const from = now - days * DAY;
  return flights.filter((f) => f.kind !== 'sim' && (f.on || f.off) > from && isPast(f, now));
}

/** Block minutes flown in [from, to) — prorates a flight that straddles the boundary. */
export function blockBetween(flights, from, to) {
  let m = 0;
  for (const f of flights) {
    if (f.kind === 'sim' || !f.off || !f.on) continue;
    const a = Math.max(f.off, from), b = Math.min(f.on, to);
    if (b > a) m += (b - a) / 60000;
  }
  return Math.round(m);
}

/** EASA ORO.FTL.210 flight-time limits (block time). */
export function ftlStatus(flights, now = Date.now()) {
  const y = new Date(now).getUTCFullYear();
  return [
    { label: '28 jours consécutifs', used: blockBetween(flights, now - 28 * DAY, now), limit: 100 * 60 },
    { label: '12 mois consécutifs', used: blockBetween(flights, now - 365 * DAY, now), limit: 900 * 60 },
    { label: 'Année civile ' + y, used: blockBetween(flights, Date.UTC(y, 0, 1), now), limit: 1000 * 60 },
  ];
}

/** FCL.060 recency: 3 take-offs & 3 landings in the preceding 90 days. */
export function recency(flights, now = Date.now()) {
  const fl = windowFlights(flights, 90, now);
  const to = fl.reduce((s, f) => s + (f.toDay || 0) + (f.toNight || 0), 0);
  const ldg = fl.reduce((s, f) => s + (f.ldgDay || 0) + (f.ldgNight || 0), 0);
  // date when recency expires: 90 days after the 3rd most recent landing
  const lands = flights.filter((f) => f.ldg && isPast(f, now)).map((f) => f.on).sort((a, b) => b - a);
  const tos = flights.filter((f) => f.tkoff && isPast(f, now)).map((f) => f.off).sort((a, b) => b - a);
  const exp = lands.length >= 3 && tos.length >= 3 ? Math.min(lands[2], tos[2]) + 90 * DAY : null;
  return { to, ldg, ok: to >= 3 && ldg >= 3, expires: exp };
}

export function byType(flights) {
  const m = new Map();
  for (const f of flights) {
    if (f.kind === 'sim') continue;
    const name = typeInfo(f.type).name;
    if (!m.has(name)) m.set(name, { name, ...emptyTotals(), first: f.date, last: f.date, regs: new Set() });
    const e = m.get(name);
    addFlight(e, f);
    if (f.date < e.first) e.first = f.date;
    if (f.date > e.last) e.last = f.date;
    if (f.reg) e.regs.add(f.reg);
  }
  return [...m.values()].sort((a, b) => b.block - a.block);
}

export function byReg(flights) {
  const m = new Map();
  for (const f of flights) {
    if (f.kind === 'sim' || !f.reg) continue;
    if (!m.has(f.reg)) m.set(f.reg, { reg: f.reg, type: typeInfo(f.type).name, n: 0, block: 0, first: f.date, last: f.date });
    const e = m.get(f.reg);
    e.n++; e.block += f.block || 0;
    if (f.date < e.first) e.first = f.date;
    if (f.date > e.last) { e.last = f.date; e.type = typeInfo(f.type).name; }
  }
  return [...m.values()];
}

/** Pilots flown with: from crew lists and PIC names. */
export function pilots(flights) {
  const m = new Map();
  const add = (name, id, role, f) => {
    if (!name || name === 'SELF') return;
    const k = id ? 'id:' + id : 'n:' + nameKey(name);
    if (!m.has(k)) m.set(k, { key: k, name, id: id || '', roles: new Set(), n: 0, block: 0, first: f.date, last: f.date, flights: [] });
    const e = m.get(k);
    if (role) e.roles.add(role);
    e.n++; e.block += f.block || 0; e.flights.push(f.id);
    if (f.date < e.first) e.first = f.date;
    if (f.date > e.last) e.last = f.date;
  };
  for (const f of flights) {
    if (f.kind === 'sim') continue;
    const seen = new Set();
    for (const c of f.crew || []) {
      add(c.name, c.id, c.role, f);
      seen.add(nameKey(c.name));
    }
    if (f.picName && f.picName !== 'SELF' && !seen.has(nameKey(f.picName))) add(f.picName, '', 'CA', f);
  }
  // merge "id:" and "n:" entries for the same name
  const byName = new Map();
  for (const e of m.values()) {
    const nk = nameKey(e.name);
    const o = byName.get(nk);
    if (!o) { byName.set(nk, e); continue; }
    o.n += e.n; o.block += e.block; o.flights.push(...e.flights);
    e.roles.forEach((r) => o.roles.add(r));
    if (e.first < o.first) o.first = e.first;
    if (e.last > o.last) o.last = e.last;
    if (!o.id) o.id = e.id;
  }
  return [...byName.values()].sort((a, b) => b.n - a.n);
}
