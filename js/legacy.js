// Import of the existing logbook (Numbers/Excel export, CSV or XLSX rows).
// The sheet changed layout over the years, so columns are detected by content:
//   [1] date d/mm/yy  [8] type  [9] flight n°  [10] registration
//   then, from column 11: two airport codes and two clock times in any order
//   (2005-2017: DEP;ARR;OFF;ON  — 2019+: DEP;OFF;ARR;ON).
//   Emirates era rows also carry a training flag ("T", col 19) and the crew list
//   "Mark Hess (172804 - CA), Marc Vanderslyen (343420 - FO)" (col 20).
import { parseDateAny, validYMD, parseClock, parseDuration, utc, nameKey, uid } from './util.js';
import { canonType, fleetLookup, prettyReg, typeInfo } from './types.js';

const APT = /^[A-Z]{3,4}$/;
const CREW_RE = /([^,(]+?)\s*\(\s*(\d+)\s*-\s*([A-Z]{2,3})\s*\)/g;

export function parseCrew(s) {
  const out = [];
  if (!s) return out;
  let m;
  CREW_RE.lastIndex = 0;
  while ((m = CREW_RE.exec(s))) out.push({ name: m[1].trim(), id: m[2], role: m[3] });
  return out;
}

/** Most frequent crew member across the file = the logbook owner. */
export function detectSelf(rows) {
  const count = new Map();
  for (const r of rows) {
    for (const c of parseCrew(String(r[20] || ''))) {
      const k = c.id || nameKey(c.name);
      const e = count.get(k) || { n: 0, name: c.name, id: c.id };
      e.n++;
      count.set(k, e);
    }
  }
  let best = null;
  for (const e of count.values()) if (!best || e.n > best.n) best = e;
  return best && best.n >= 3 ? { name: best.name, id: best.id } : null;
}

function cell(r, i) {
  const v = r[i];
  return v == null ? '' : String(v).trim();
}

/**
 * rows: array of arrays (strings). options.self: {name,id} (auto-detected if absent),
 * options.rolePIC(f, row): default role decision.
 * Returns { flights, self, skipped: [{line, reason, text}] }.
 */
export function parseLegacy(rows, options = {}) {
  const self = options.self || detectSelf(rows);
  const selfKey = self ? nameKey(self.name) : null;
  const flights = [];
  const skipped = [];

  rows.forEach((r, idx) => {
    const line = idx + 1;
    const typeRaw = cell(r, 8);
    const dateP = parseDateAny(r[1]) || parseDateAny(r[0]);
    if (!validYMD(dateP)) {
      if (cell(r, 9) || cell(r, 10)) skipped.push({ line, reason: 'date illisible', text: r.slice(0, 16).join(';') });
      return;
    }
    // Collect airports & times from columns 11..15
    const apts = [], clocks = [];
    for (let i = 11; i <= 15; i++) {
      const v = cell(r, i).toUpperCase();
      if (APT.test(v) && apts.length < 2) apts.push(v);
      else {
        const c = parseClock(v);
        if (c && clocks.length < 2 && /^\d{1,2}:\d{2}$/.test(v)) clocks.push(c);
      }
    }
    const newLayout = parseClock(cell(r, 12)) != null; // DEP;OFF;ARR;ON
    const durCol = newLayout ? cell(r, 16) || cell(r, 19) : cell(r, 15) || cell(r, 16);

    if (typeRaw.toUpperCase() === 'SIM') {
      const start = clocks[0] ? utc(dateP.y, dateP.m, dateP.d, clocks[0].h, clocks[0].m).getTime()
        : utc(dateP.y, dateP.m, dateP.d).getTime();
      let simMin = null;
      if (clocks.length === 2) {
        simMin = (clocks[1].h * 60 + clocks[1].m) - (clocks[0].h * 60 + clocks[0].m);
        if (simMin < 0) simMin += 1440;
      } else simMin = parseDuration(durCol);
      flights.push({
        id: uid(), kind: 'sim', off: start, on: start + (simMin || 0) * 60000, simMin: simMin || 0,
        simType: apts[0] || '', dep: apts[0] || '', arr: apts[1] || '', remarks: '', source: 'import', crew: [],
      });
      return;
    }

    const reg = prettyReg(cell(r, 10));
    let type = canonType(typeRaw);
    if (!type) {
      const fl = fleetLookup(reg);
      if (fl) type = fl.type;
    }
    if (!type || apts.length < 2) {
      if (type || apts.length) skipped.push({ line, reason: 'type ou aéroports manquants', text: r.slice(0, 16).join(';') });
      return;
    }
    let off, on;
    if (clocks.length === 2) {
      off = utc(dateP.y, dateP.m, dateP.d, clocks[0].h, clocks[0].m).getTime();
      on = utc(dateP.y, dateP.m, dateP.d, clocks[1].h, clocks[1].m).getTime();
      if (on <= off) on += 86400000;
    } else {
      const d = parseDuration(durCol);
      if (d == null) {
        skipped.push({ line, reason: 'heures manquantes', text: r.slice(0, 16).join(';') });
        return;
      }
      off = utc(dateP.y, dateP.m, dateP.d, 12, 0).getTime();
      on = off + d * 60000;
    }

    const crewAll = newLayout ? [] : parseCrew(cell(r, 20));
    let role = 'PIC', picName = 'SELF';
    const me = crewAll.find((c) => (self && c.id && c.id === self.id) || (selfKey && nameKey(c.name) === selfKey));
    if (me) {
      if (me.role === 'FO' || me.role === 'SO' || me.role === 'CO') {
        role = 'COP';
        const cpt = crewAll.find((c) => c !== me && (c.role === 'CA' || c.role === 'CP'));
        picName = cpt ? cpt.name : '';
      }
    }
    const crew = crewAll.filter((c) => c !== me);
    const training = !newLayout && /^T$/i.test(cell(r, 19));

    flights.push({
      id: uid(), kind: 'flight', off, on, dep: apts[0], arr: apts[1], flightNo: cell(r, 9), reg, type,
      role, picName, crew, tkoff: false, ldg: false, training, ifr: typeInfo(type).mp,
      nightManual: null, remarks: '', source: 'import', planned: false,
    });
  });
  return { flights, self, skipped };
}

/** CSV text (Numbers export uses ";") -> rows. Handles quoted fields with newlines. */
export function csvToRows(text) {
  const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}
