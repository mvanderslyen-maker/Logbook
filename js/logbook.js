// "Pilot LogBook report" CSV from eCrew (sent monthly by the home computer) -> aircraft registrations.
// Header: Date,Flight,DepPlace,DepTime,ArrPlace,ArrTime,ACType,Reg,FltTime,PicName,... (dates dd/mm/yy, UTC)

function splitCsv(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** CSV text -> [{date:'YYYY-MM-DD', flight:'6027', dep, arr, reg}] */
export function parseLogbookCsv(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const head = splitCsv(lines[0]).map((h) => h.toLowerCase());
  const col = (n) => head.indexOf(n);
  const iD = col('date'), iF = col('flight'), iDep = col('depplace'), iArr = col('arrplace'), iReg = col('reg');
  if (iD < 0 || iReg < 0) throw new Error('récap carnet de vol : colonnes inattendues');
  const rows = [];
  for (const l of lines.slice(1)) {
    const c = splitCsv(l);
    const m = (c[iD] || '').match(/^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/);
    if (!m || !c[iReg]) continue;
    const y = m[3].length === 2 ? '20' + m[3] : m[3];
    rows.push({ date: `${y}-${m[2]}-${m[1]}`, flight: (c[iF] || '').toUpperCase(), dep: (c[iDep] || '').toUpperCase(), arr: (c[iArr] || '').toUpperCase(), reg: c[iReg].toUpperCase() });
  }
  return rows;
}

const fltCore = (s) => String(s || '').toUpperCase().replace(/^[A-Z]{2,3}(?=\d)/, ''); // EJU6027 -> 6027

/**
 * Which flights get a registration. Only flights without one are filled (a registration typed by
 * the pilot is never overwritten). Returns {fill:[{id, reg}], already, differ, unmatched}.
 */
export function matchLogbook(flights, rows) {
  const fill = [];
  let already = 0, differ = 0, unmatched = 0;
  for (const r of rows) {
    const cands = flights.filter((f) => f.kind === 'flight' && f.date === r.date && f.dep === r.dep && f.arr === r.arr);
    const f = cands.find((x) => fltCore(x.flightNo) === fltCore(r.flight)) || (cands.length === 1 ? cands[0] : null);
    if (!f) { unmatched++; continue; }
    const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!f.reg) fill.push({ id: f.id, reg: r.reg });
    else if (norm(f.reg) === norm(r.reg)) already++;
    else differ++;
  }
  return { fill, already, differ, unmatched };
}
