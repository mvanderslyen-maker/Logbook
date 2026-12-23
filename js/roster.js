// Parser for the "Personal Crew Schedule Report" roster PDF (all times UTC).
// Works on positioned text items: pages = [[{str, x0, x1, top}]] (top grows downward).
//
// Page 1 is a grid: one column per day (header "dd/mm"), and in each column, top to
// bottom: report time or activity code (D/O, CSEK...), then for each sector:
// flight n°, STD, DEP, ARR, STA, [type], and finally the duty end time.
// Following pages list "Other Crew" per date + flight.
import { utc, uid, parseClock } from './util.js';
import { canonType } from './types.js';

const ZW = /[​‌‍﻿]/g;
const FLT = /^[A-Z0-9]{2}[A-Z]?\d{1,4}[A-Z]?$/;
const TIME = /^\d{2}:\d{2}$/;
const DOW = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Lun|Mar|Mer|Jeu|Ven|Sam|Dim)\.?$/i;
const APT = /^[A-Z]{3}$/;
const TYPE = /^\[([A-Z0-9]{2,4})\]$/;
/** Simulator / FSTD activity codes. */
export const isSimCode = (c) => /^(SIM|FFS|FSTD|OPC|LPC|LOE|LOFT|LST|FTD)/i.test(String(c || ''));
export const OFF_CODES = new Set(['D/O', 'OFF', 'DO', 'LVE', 'AL', 'ALV', 'SICK', 'SIC', 'X', 'ROFF', 'BLK', 'UL', 'PL', 'PART', 'FREE', 'RDO', 'GD', 'NA', 'N', 'DECL']);
const CABIN = new Set(['PU', 'FA', 'SC', 'CC', 'CSD', 'CS', 'FS', 'PUR', 'SCCM', 'CCM', 'SA', 'FAX']);

function rowsOf(items, tol = 2) {
  const rows = [];
  for (const it of [...items].sort((a, b) => a.top - b.top || a.x0 - b.x0)) {
    const r = rows.find((r) => Math.abs(r.top - it.top) <= tol);
    if (r) r.items.push(it);
    else rows.push({ top: it.top, items: [it] });
  }
  rows.forEach((r) => r.items.sort((a, b) => a.x0 - b.x0));
  return rows;
}

export function parseRoster(pages) {
  const all = pages.flat();
  const textAll = all.map((i) => i.str.replace(ZW, '')).join(' ');
  const per = textAll.match(/(\d{2})\/(\d{2})\/(\d{4})\s*-\s*(\d{2})\/(\d{2})\/(\d{4})/);
  if (!per) throw new Error('Période du roster introuvable (format non reconnu).');
  const period = { from: `${per[3]}-${per[2]}-${per[1]}`, to: `${per[6]}-${per[5]}-${per[4]}` };
  const startYear = +per[3], startMonth = +per[2];

  // Owner line: "870448 VANDERSLYEN MARC RAK-CP-319"
  let owner = null;
  const p1 = pages[0];
  const p1rows = rowsOf(p1);
  for (const r of p1rows) {
    const line = r.items.map((i) => i.str.replace(ZW, '').trim()).join(' ');
    const m = line.match(/(\d{4,8})\s+([A-Z][A-Z' -]+?)\s+([A-Z]{3})-([A-Z]{2,3})-([A-Z0-9]{2,4})\b/);
    if (m) {
      owner = { id: m[1], name: m[2].trim(), base: m[3], rank: m[4], type: m[5] };
      break;
    }
  }

  // Grid columns
  const headRow = p1rows.find((r) => r.items.filter((i) => /^\d{2}\/\d{2}$/.test(i.str.trim())).length >= 5);
  if (!headRow) throw new Error('Grille des jours introuvable dans le PDF.');
  const cols = headRow.items.filter((i) => /^\d{2}\/\d{2}$/.test(i.str.trim())).map((i) => {
    const [d, m] = i.str.trim().split('/').map(Number);
    const y = m < startMonth ? startYear + 1 : startYear;
    return { d, m, y, cx: (i.x0 + i.x1) / 2, tokens: [] };
  });
  const colOf = (x) => {
    let best = null, bd = Infinity;
    for (const c of cols) {
      const dd = Math.abs(c.cx - x);
      if (dd < bd) { bd = dd; best = c; }
    }
    return bd < 20 ? best : null;
  };
  const labelF = p1.find((i) => /^[FD]$/.test(i.str.trim()) && i.x0 < cols[0].cx - 5 && i.top > headRow.top);
  const stats = p1.find((i) => /^Total$/.test(i.str.trim()) && i.top > headRow.top);
  const bottom = labelF ? labelF.top - 3 : stats ? stats.top - 3 : Infinity;
  const gridTop = headRow.top + 3;

  for (const it of p1) {
    if (it.top <= gridTop + 6 || it.top >= bottom) continue; // skip day-name row
    const raw = it.str;
    const parts = raw.split(ZW).map((s) => s.trim()).filter(Boolean);
    if (!parts.length || (parts.length === 1 && DOW.test(parts[0]))) continue;
    if (parts.length > 1) {
      // several flight numbers glued together across adjacent columns: split evenly
      const w = (it.x1 - it.x0) / parts.length;
      parts.forEach((p, k) => {
        const c = colOf(it.x0 + w * (k + 0.5));
        if (c) c.tokens.push({ s: p, top: it.top });
      });
    } else {
      const c = colOf((it.x0 + it.x1) / 2);
      if (c) c.tokens.push({ s: parts[0], top: it.top });
    }
  }

  const duties = [], flights = [];
  for (const c of cols) {
    // Rosters prefix actual times with "A" (A06:39), estimated times with "E", and may flag airports with "*".
    const act = [], star = [];
    const tk = c.tokens.sort((a, b) => a.top - b.top).map((t) => {
      let x = t.s;
      let a = false;
      if (/^A\d{2}:\d{2}$/.test(x)) { x = x.slice(1); a = true; } // A = actual
      else if (/^E\d{2}:\d{2}$/.test(x)) x = x.slice(1); // E = estimated (still planned)
      let st = false;
      if (/^\*[A-Z]{3}$/.test(x)) { x = x.slice(1); st = true; }
      act.push(a); star.push(st);
      return x;
    });
    if (!tk.length) continue;
    const cse = tk.some((t) => /^(FUMT|CSE|CSSCT|UNION|SYND)$/i.test(t)); // staff-representative (CSE) day
    const day = (hm, plus = 0) => {
      const t = parseClock(hm);
      return utc(c.y, c.m, c.d, t.h, t.m).getTime() + plus * 86400000;
    };
    let i = 0, code = '', start = null;
    if (!TIME.test(tk[0])) { code = tk[0]; i = 1; }
    // leading times before any sector = report (and end for ground duties)
    const lead = [], trail = [];
    while (i < tk.length && TIME.test(tk[i]) && !(i + 2 < tk.length && APT.test(tk[i + 1]) && APT.test(tk[i + 2]))) lead.push(tk[i++]);
    const legs = [];
    let pendingFlt = '';
    while (i < tk.length) {
      const s = tk[i];
      if (FLT.test(s) && !TIME.test(s) && !APT.test(s)) { pendingFlt = s; i++; continue; }
      if (TIME.test(s) && APT.test(tk[i + 1] || '') && APT.test(tk[i + 2] || '') && TIME.test(tk[i + 3] || '')) {
        const leg = { flightNo: pendingFlt, std: s, dep: tk[i + 1], arr: tk[i + 2], sta: tk[i + 3], type: '', actual: act[i] && act[i + 3], dh: star[i + 1] || star[i + 2] };
        i += 4;
        const m = (tk[i] || '').match(TYPE);
        if (m) { leg.type = m[1]; i++; }
        legs.push(leg);
        pendingFlt = '';
        continue;
      }
      if (TIME.test(s)) (legs.length ? trail : lead).push(s);
      i++;
    }
    if (lead.length) start = lead[0];

    let startMs = start ? day(start) : null;
    let endMs = !legs.length && lead.length > 1 ? day(lead[lead.length - 1]) : null;
    if (startMs != null && endMs != null && endMs < startMs) endMs += 86400000;

    let prev = startMs || day('00:00');
    let positioning = 0;
    for (const l of legs) {
      let off = day(l.std);
      while (off < prev - 3600000) off += 86400000;
      let on = day(l.sta);
      while (on < off) on += 86400000;
      prev = on;
      if (l.dh) { positioning++; continue; } // "*" = positioning as passenger: not logged
      flights.push({
        id: uid(), kind: 'flight', off, on, dep: l.dep, arr: l.arr, flightNo: l.flightNo,
        reg: '', type: canonType(l.type || (owner && owner.type) || ''), role: owner && /^(CP|CPT|CA|CMD|TRI|TRE|LTC)$/.test(owner.rank) ? 'PIC' : 'COP',
        picName: '', crew: [], tkoff: false, ldg: false, training: false, ifr: true, nightManual: null,
        remarks: '', source: 'roster', planned: !l.actual,
      });
    }
    if (legs.length && trail.length) {
      // duty end = trailing time closest to last on-block + 30 min (others are delay figures)
      const target = prev + 30 * 60000;
      let best = null;
      for (const tt of trail) {
        let ms = day(tt);
        while (ms < prev - 3600000) ms += 86400000;
        if (best == null || Math.abs(ms - target) < Math.abs(best - target)) best = ms;
      }
      endMs = best;
    }
    if (endMs != null && legs.length && endMs < prev) endMs += 86400000;
    duties.push({
      id: `${c.y}-${String(c.m).padStart(2, '0')}-${String(c.d).padStart(2, '0')}`,
      date: `${c.y}-${String(c.m).padStart(2, '0')}-${String(c.d).padStart(2, '0')}`,
      code: legs.length ? 'FLT' : code || (startMs ? 'DUTY' : ''),
      first: code, // activity code printed at the top of the day (e.g. WFLY), kept even when flights follow
      start: startMs, end: endMs,
      sectors: legs.map((l) => `${l.flightNo} ${l.dep}-${l.arr}`),
      off: !legs.length && OFF_CODES.has(code.toUpperCase()),
      positioning,
      cse,
      legs: legs.map((l) => ({ dep: l.dep, arr: l.arr, dh: !!l.dh })),
    });
  }

  // Crew section
  const crewByKey = parseCrewSection(pages);
  for (const f of flights) {
    const key = isoD(f.off) + '|' + f.flightNo;
    const crew = crewByKey.get(key);
    if (!crew) continue;
    const pilots = crew.filter((c) => !CABIN.has(c.role));
    const me = pilots.find((c) => owner && c.id === owner.id);
    f.crew = pilots.filter((c) => c !== me);
    f.cabin = crew.filter((c) => CABIN.has(c.role)).map((c) => c.name);
    if (me) f.role = /^(CP|CPT|CA|CMD)$/.test(me.role) ? 'PIC' : 'COP';
    if (f.role === 'PIC') f.picName = 'SELF';
    else {
      const cp = pilots.find((c) => /^(CP|CPT|CA|CMD)$/.test(c.role));
      f.picName = cp ? cp.name : '';
    }
  }
  return { period, owner, duties, flights };
}

function isoD(ms) {
  const d = new Date(ms);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

/** "Other Crew" table -> Map("YYYY-MM-DD|EJU6009" -> [{role,id,name}]) */
export function parseCrewSection(pages) {
  let text = '';
  for (const p of pages) {
    for (const r of rowsOf(p)) text += ' ' + r.items.map((i) => i.str.replace(ZW, '')).join(' ');
  }
  const k = text.indexOf('Other Crew');
  if (k < 0) return new Map();
  text = text.slice(k + 10)
    .replace(/Generated on .*?Page \d+ of \d+/g, ' ')
    .replace(/Personal Crew Schedule Report/g, ' ')
    .replace(/\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}\/\d{2}\/\d{4}\s*\(All times in UTC\)/g, ' ')
    .replace(/Date Duty Details/g, ' ')
    .replace(/Evolution code.*$/, ' ');
  // Remove "dd/mm/yyyy FLT" marks (they can sit in the middle of a wrapped crew list),
  // remembering where they were in the cleaned text.
  const DATE = /(\d{2})\/(\d{2})\/(\d{4})\s+([A-Z0-9]{2,3}\d{1,4}[A-Z]?)/g;
  const marks = [];
  let clean = '', last = 0, m;
  while ((m = DATE.exec(text))) {
    clean += text.slice(last, m.index) + ' ';
    marks.push({ pos: clean.length, key: `${m[3]}-${m[2]}-${m[1]}|${m[4]}` });
    last = m.index + m[0].length;
  }
  clean += text.slice(last);
  clean = clean.replace(/\*{3}/g, '   ');
  // A record starts at a crew entry that is not preceded by "|".
  const starts = [];
  const E = /([A-Z]{2,4}) - (\d{4,8}) - /g;
  while ((m = E.exec(clean))) {
    if (!/\|\s*$/.test(clean.slice(Math.max(0, m.index - 4), m.index))) starts.push(m.index);
  }
  const out = new Map();
  for (let s = 0; s < starts.length; s++) {
    const a = starts[s], b = s + 1 < starts.length ? starts[s + 1] : clean.length;
    const mk = marks.find((x) => x.pos >= a - 1 && x.pos <= b);
    if (!mk) continue;
    const crew = [];
    const R = /([A-Z]{2,4})\s*-\s*(\d{4,8})\s*-\s*([^|]+)/g;
    let e;
    const seg = clean.slice(a, b);
    while ((e = R.exec(seg))) crew.push({ role: e[1], id: e[2], name: e[3].replace(/\s+/g, ' ').trim() });
    if (crew.length) out.set(mk.key, crew);
  }
  return out;
}

/** Browser helper: PDF ArrayBuffer -> pages of positioned items (needs pdf.js). */
export async function pdfToItems(pdfjs, data) {
  const doc = await pdfjs.getDocument({ data }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      const h = Math.abs(it.transform[3]) || it.height || 8;
      items.push({ str: it.str, x0: x, x1: x + it.width, top: vp.height - y - h });
    }
    pages.push(items);
  }
  return pages;
}
