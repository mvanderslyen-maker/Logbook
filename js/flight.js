// Flight record helpers: derived values (block, night, day/night T/O & landings).
import { airport } from './airports.js';
import { nightMinutes, isNightAt } from './sun.js';
import { typeInfo, canonType } from './types.js';
import { isoDate } from './util.js';

/**
 * Flight record (stored in IndexedDB):
 * { id, kind:'flight'|'sim', date:'YYYY-MM-DD', off:ms, on:ms, dep, arr, flightNo, reg, type,
 *   role:'PIC'|'COP'|'PICUS'|'DUAL'|'INS', picName, crew:[{name,role,id}],
 *   tkoff:bool, ldg:bool, training:bool, ifr:bool, nightManual:min|null, remarks, source,
 *   planned:bool, simType, simMin,
 *   // derived (recomputed by finalize):
 *   block, night, toDay, toNight, ldgDay, ldgNight }
 */
export function finalize(f) {
  if (f.kind === 'sim') {
    f.block = 0;
    f.night = 0;
    f.toDay = f.toNight = f.ldgDay = f.ldgNight = 0;
    if (f.off) f.date = isoDate(new Date(f.off));
    return f;
  }
  f.type = canonType(f.type);
  let block = 0;
  if (f.off && f.on) {
    if (f.on < f.off) f.on += 86400000;
    block = Math.round((f.on - f.off) / 60000);
  }
  f.block = block;
  if (f.off) f.date = isoDate(new Date(f.off));
  const dep = airport(f.dep), arr = airport(f.arr);
  if (f.nightManual != null && f.nightManual !== '') {
    f.night = Math.min(block, Math.max(0, +f.nightManual));
  } else {
    const n = nightMinutes(f.off, f.on, dep, arr);
    f.night = n == null ? 0 : n;
    f.nightUnknown = n == null && block > 0;
  }
  const toN = f.tkoff ? isNightAt(f.off, dep) : false;
  const ldN = f.ldg ? isNightAt(f.on, arr) : false;
  f.toDay = f.tkoff && !toN ? 1 : 0;
  f.toNight = toN ? 1 : 0;
  f.ldgDay = f.ldg && !ldN ? 1 : 0;
  f.ldgNight = ldN ? 1 : 0;
  if (f.ifr == null) f.ifr = typeInfo(f.type).mp;
  return f;
}

export function isPast(f, now = Date.now()) {
  return (f.on || f.off || 0) <= now;
}

/** Function-time split used by the EASA logbook columns. */
export function functionTimes(f) {
  const b = f.block || 0;
  return {
    pic: f.role === 'PIC' || f.role === 'PICUS' ? b : 0,
    cop: f.role === 'COP' ? b : 0,
    dual: f.role === 'DUAL' ? b : 0,
    ins: f.role === 'INS' ? b : 0,
  };
}

export function engineTimes(f) {
  const t = typeInfo(f.type), b = f.block || 0;
  if (t.mp) return { se: 0, me: 0, mp: b };
  return t.engine === 'SE' ? { se: b, me: 0, mp: 0 } : { se: 0, me: b, mp: 0 };
}

export function dedupKey(f) {
  if (f.kind === 'sim') return 'S|' + f.date + '|' + (f.simType || '') + '|' + (f.off || '');
  const d = new Date(f.off || 0);
  return 'F|' + f.date + '|' + (f.dep || '') + '|' + (f.arr || '') + '|' + d.getUTCHours() + ':' + d.getUTCMinutes();
}
