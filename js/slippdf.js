// Calculated payslip as a real PDF file (standard fonts, no library, works offline).
// Same lines, order, columns and pages as the payslips of the company, with each social contribution computed.
// It is always marked as an estimate and never carries the employer's identity (name, logo, SIRET):
// it must not be mistaken for the payslip issued by the employer.
import { classify } from './payslip.js';
import { REGIMES } from './pay.js';

const r2 = (x) => Math.round((x + (x >= 0 ? 1e-7 : -1e-7)) * 100) / 100;
const r4 = (x) => Math.round((x + 1e-9) * 10000) / 10000;
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);

// ---------------------------------------------------------------- CONTENT
/** Monthly social security ceiling (full time). */
const PLAFOND = { 2024: 3864, 2025: 3925, 2026: 4005 };
/** Hourly rates printed on the payslips where rounding the monthly salary gives another last digit. */
const HOURLY = { 13367.32: 142.5848, 12977.98: 138.4317 };
const HS_CAP = 7500; // yearly tax exemption of overtime
const LABELS = {
  detach: 'Indemnité de détachement opérationnel', nightStops: 'Indemnité arrêt de nuit', positioning: 'Indemnité de positionnement', cse: 'Activite au sol CC1',
  ground: 'Indemnité au sol', training: 'Formation au sol', snc: 'Prime de disponibilite immediate', wfly: 'Rachat Jours Repos', flight: 'Activité de vol',
  loyalty: 'Bonus de Loyauté', thirteenth: '13th Month Bonus', cpComp: 'Complément Indemnité congés payés',
};
const ORDER = ['cpInd', /heures suppl/i, 'cpComp', 'thirteenth', /1\/10th/i, 'cse', 'nightStops', 'snc', 'positioning', 'ground', /^rappel de salaire/i, 'flight', 'loyalty', /loyaut/i, 'detach', 'training', 'wfly', 'ddo', 'ido', 'adty', 'mayDay'];
const rankOf = (l) => { const i = ORDER.findIndex((o) => (typeof o === 'string' ? l.key === o : l.key === 'other' && o.test(l.label))); return i < 0 ? ORDER.length : i; };
const days = (n) => `${n} jour${n > 1 ? 's' : ''}`;
const ddmmyy = (d) => d.slice(8, 10) + d.slice(5, 7) + d.slice(2, 4);

/** Consecutive leave days → [{from, to, n}]. */
export function leaveRuns(dates) {
  const runs = [];
  for (const d of [...new Set(dates)].sort()) {
    const p = runs[runs.length - 1];
    if (p && Date.parse(d) - Date.parse(p.to) === 86400000) { p.to = d; p.n++; } else runs.push({ from: d, to: d, n: 1 });
  }
  return runs;
}

/**
 * r: result of computePayslip. info: { payMonth, regime (key), rank, prof, otherGross, otherNet, leave: [dates], real (loaded payslip of the
 * month, used only to name the amounts taken from it), fitted (net and tax ratios come from the real payslip of this month), cum }.
 * Returns { rows, totals, cum }; rows: { label, base, rate, pay, ded, crate, chg, bold, blank, big, sub }.
 */
export function buildSlip(r, info) {
  const { prof, cum: c0 = {} } = info;
  const cum = { hours: 0, gross: 0, plafond: 0, taxable: 0, charges: 0, total: 0, hs: 0, ...c0 };
  const rows = [], add = (label, x = {}) => rows.push({ label, ...x }), blank = () => rows.push({ blank: true });
  const money = (label, amount, x = {}) => add(label, amount < 0 ? { ...x, ded: r2(-amount) } : { ...x, pay: r2(amount) });

  // basic salary
  const b = r.basic, split = r.lines.some((l) => /^Heures mensuelles/.test(l.label));
  const hourly = HOURLY[b.basic] || r4(b.basic / (b.h1 + 1.25 * b.h2)), hours = r2(b.h1 + b.h2), overtime = split ? r2(b.h2 * r4(hourly * 1.25)) : 0;
  if (split) {
    add('Salaire de base', { base: b.h1, rate: hourly, pay: r2(b.h1 * hourly) });
    add('Heures mensuelles majorées 25%', { base: b.h2, rate: r4(hourly * 1.25), pay: overtime });
  } else add('Salaire de base', { base: hours, pay: b.basic });
  add('Sous total Salaire de base', { base: hours, pay: b.basic });
  blank();

  // variable pay of the previous month: one line per item, arrears included as on the payslip
  const items = [];
  const put = (key, label, amount) => { const l = key !== 'other' && items.find((x) => x.key === key); if (l) l.amount += amount; else items.push({ key, label, amount }); };
  for (const l of r.lines) {
    const key = classify(l.label);
    if (key === 'basic') continue;
    if (key === 'cpTaken') {
      const m = l.detail.match(/^([\d.]+) × ([\d.]+)/), n = +m[1], rate = +m[2];
      const runs = leaveRuns(info.leave || []);
      const list = sum(runs, (x) => x.n) === n ? runs : [{ n }];
      let left = r2(-l.amount);
      list.forEach((x, i) => {
        const ded = i === list.length - 1 ? r2(left) : r2(x.n * rate);
        left -= ded;
        add(`Congés payés pris ${x.from ? ddmmyy(x.from) + (x.n > 1 ? '-' + ddmmyy(x.to) : '') + ' ' : ''}(${days(x.n)})`, { base: -x.n, rate, ded });
      });
    } else if (key === 'cpInd') put(key, `Indemnité congés payés (${days(+(l.label.match(/\((\d+)/) || [])[1] || 0)})`, l.amount);
    else if (key !== 'other') put(key, LABELS[key] || l.label.replace(/ — complément$/, ''), l.amount);
    else {
      const named = l.label === 'Autres éléments bruts' && info.real ? info.real.lines.filter((x) => x.key === 'other') : [];
      if (named.length && Math.abs(sum(named, (x) => x.amount) - l.amount) < 0.02) named.forEach((x) => put('other', x.label, x.amount));
      else put('other', l.label, l.amount);
    }
  }
  items.sort((x, y) => rankOf(x) - rankOf(y)).forEach((l) => money(l.label, l.amount));
  const of = (key) => sum(items.filter((l) => l.key === key), (l) => l.amount);
  const gross = r2(b.basic + sum(r.lines.filter((l) => classify(l.label) !== 'basic'), (l) => l.amount));

  // social contributions
  const full = PLAFOND[info.payMonth.slice(0, 4)] || PLAFOND[2026];
  const reg = REGIMES[info.regime] || REGIMES.FT;
  const P = info.regime === 'FT' ? full : r2(full * (reg.hours ? (reg.hours[0] + reg.hours[1]) / 90 : reg.pct));
  const compl = r2(full * 0.0135), sur = r2(full * 0.00084), prev = info.regime === 'FT' ? 212 : info.regime === 'AT7/7' ? 147 : r2(212 * reg.pct);
  const ss = r2(gross + sur), abated = Math.min(gross, 4 * P), csg = r2(gross - 0.0175 * abated + prev + compl + sur);
  let ded = 0, chg = 0;
  const cot = (label, base, rate, crate, x = {}) => {
    const o = { base, ...x };
    if (rate) { o.rate = rate; o.ded = r2(base * rate / 100); ded += o.ded; }
    if (crate) { o.crate = crate; o.chg = r2(sum(x.parts || [crate], (p) => r2(base * p / 100))); delete o.parts; chg += o.chg; }
    add(label, o);
    return o.ded || 0;
  };
  add('Réintégration sociale', { base: sur });
  add('Salaire brut', { pay: gross, bold: true });
  blank();
  add('Abattement 26%', { base: gross, rate: 26, ded: gross });
  blank();
  add('Santé', { bold: true });
  cot('Sécurité Sociale - Mal. Mat. Inval. Décès', ss, 0, 13, { parts: [7, 6] });
  cot('Complémentaire - Santé', full, 0.9, 1.35);
  const surEmp = cot('Sur Complémentaire - Santé', full, 0.056, 0.084);
  add(`Prévoyance APPN - ${info.job} ${info.regime === 'FT' ? 'Full time' : reg.label}`, { chg: prev }); chg += prev;
  cot('Accidents du travail & mal. professionnelles', ss, 0, 1.29, { bold: true });
  add('Retraite', { bold: true });
  let old = cot('Sécurité Sociale plafonnée', Math.min(P, ss), 6.9, 8.55);
  old += cot('Sécurité Sociale déplafonnée', ss, 0.4, 2.11);
  cot('Famille', ss, 0, 5.25, { bold: true, parts: [3.45, 1.8] });
  add('Assurance chômage', { bold: true });
  cot('Chômage', Math.min(4 * P, ss), 0, 3.2);
  const others = r2(ss * 0.03946 + 0.08 * (prev + compl));
  add("Autres contributions dues par l'employeur", { chg: others, bold: true }); chg += others;
  cot("CSG déduct. de l'impôt sur le revenu", csg, 6.8, 0, { bold: true });
  const csgNd = cot("CSG/CRDS non déduct. de l'impôt sur le revenu", csg, 2.9, 0, { bold: true });
  blank();
  old += cot('Fonds de retraite CRPN TrA+TrB+TrC', gross, 8.51, 15.13);
  cot('Fonds de majoration TrA', Math.min(P, gross), 0.54, 0.54);
  cot('Fonds de majoration TrA', Math.min(P, gross), 0.01, 0.19);
  cot("Fonds d'assurance TrA+TrB+TrC", gross, 0.05, 0.05);
  blank();

  // overtime: 25 % hours of the month, 25 % premium included in flight and positioning pay, overtime arrears
  const hsBase = r2(overtime + 0.2 * (of('flight') + of('positioning')) + sum(items.filter((l) => l.key === 'other' && /heures suppl/i.test(l.label)), (l) => l.amount));
  const hsRate = ss ? r2(old / ss * 100) : 0, hs = r2(hsBase * hsRate / 100);

  const saye = +prof.saye || 0, uniform = +prof.uniform || 0, other = +info.otherNet || 0;
  const bottom = uniform - saye + other;
  // month adjusted on its real payslip: the remaining difference is a one-off adjustment of contributions made that month
  let before = r2(gross - ded + hs + bottom);
  const adj = info.fitted ? r2(before - (r.net + r.bottom)) : 0;
  if (Math.abs(adj) > 0.2) { rows.splice(rows.length - 1, 0, { label: 'Régularisation de cotisations', ...(adj > 0 ? { ded: adj } : { pay: -adj }) }); ded += adj; before = r2(before - adj); }
  ded = r2(ded); chg = r2(chg);
  add('Total des cotisations et contributions', { ded, chg, bold: true });
  if (hsBase > 0) add('Exonération cotisation sur HC/HS', { base: hsBase, rate: -hsRate, ded: -hs });
  blank();
  const plans = (info.real?.netLines || []).filter((l) => l.kind === 'saye');
  if (plans.length && Math.abs(sum(plans, (l) => l.amount) + saye) < 0.02) plans.forEach((l) => money(l.label, l.amount));
  else if (saye) add('SAYE - Euro', { ded: saye });
  if (uniform) add('Indemnité Uniforme', { pay: uniform });
  if (other) {
    const named = info.real ? info.real.netLines.filter((l) => l.kind === 'other') : [];
    if (named.length && Math.abs(sum(named, (l) => l.amount) - other) < 0.02) named.forEach((l) => money(l.label, l.amount, /avantage en nature/i.test(l.label) ? { base: l.amount } : {}));
    else money('Autres éléments nets', other);
  }
  const reint = r2(compl + sur);
  add('Réintégration fiscale', { base: reint });
  // overtime is free of income tax up to a yearly cap
  const taxAll = r2(gross - ded + hs + csgNd + reint + surEmp);
  let exempt = r2(Math.min(HS_CAP - cum.hs, Math.max(0, hsBase * (1 - 0.068 * 0.9825)))), capped = cum.hs + exempt >= HS_CAP - 0.01;
  if (info.fitted) {
    const e = r2(taxAll - r.gross * (+prof.taxableRatio || 0) / 100);
    capped = e < 0.9 * hsBase * 0.93; exempt = e > 1 ? e : 0;
  }
  cum.hs = capped ? HS_CAP : r2(cum.hs + exempt);
  if (exempt) add('Exonération sur HC/HS/RTT : montant net fiscal', { base: exempt });
  add('Exonération sur HC/HS/RTT : cumul net fiscal annuel', { base: cum.hs });
  add('Montant net social', { base: r2(before - bottom) });
  blank();
  const taxable = r2(taxAll - exempt), pasRate = +prof.pasRate || 0, pas = r2(taxable * pasRate / 100), paid = r2(before - pas);
  add('Net à payer avant impôt sur le revenu', { pay: before, big: true });
  add('Impôt sur le revenu prélevé à la source - PAS', { base: taxable, rate: -pasRate, ded: pas });
  add('Taux personnalisé', { sub: true });
  cum.pas = r2((c0.pas || 0) + pas);
  add('Impôt sur le revenu : cumul PAS annuel', { base: cum.pas });
  add('Net payé', { pay: paid, bold: true });

  const total = r2(gross + chg + uniform + Math.min(0, other));
  const month = { hours, gross, plafond: Math.min(P, ss), taxable, charges: chg, total };
  for (const k of Object.keys(month)) cum[k] = r2(cum[k] + month[k]);
  return { rows, month, cum, gross, before, taxable, pas, paid };
}

// ---------------------------------------------------------------- PDF
// Times widths (1/1000 em), characters 32 to 126: regular, bold
const D = Array(10).fill(500);
const TR = [250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, ...D, 278, 278, 564, 564, 564, 444,
  921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500,
  333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541];
const TB = [250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278, ...D, 333, 333, 570, 570, 570, 500,
  930, 722, 667, 722, 722, 667, 611, 778, 778, 389, 500, 778, 667, 944, 722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722, 722, 667, 333, 278, 333, 581, 500,
  333, 500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833, 556, 500, 556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444, 394, 220, 394, 520];
const WIN = { '€': 0x80, '’': 0x92, '–': 0x96, '—': 0x97, '…': 0x85, 'œ': 0x9c, 'Œ': 0x8c };
const clean = (s) => String(s ?? '').replace(/[\u00a0\u2009\u202f]/g, ' ').replace(/≥/g, '>=').replace(/≤/g, '<=');
const bytesOf = (s) => [...clean(s)].map((c) => WIN[c] ?? (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63));
const pdfStr = (s) => '(' + bytesOf(s).map((b) => (b === 40 || b === 41 || b === 92 ? '\\' + String.fromCharCode(b) : b < 32 || b > 126 ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b))).join('') + ')';
export const textWidth = (s, size, bold) => [...clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')].reduce((t, c) => t + ((bold ? TB : TR)[c.charCodeAt(0) - 32] ?? 500), 0) * size / 1000;
/** 10693.86 → "10 693.86", negative "- 5.00" as on the payslip. */
const num = (x, d = 2) => {
  const [i, f] = Math.abs(x).toFixed(d).split('.');
  return (x < 0 ? '- ' : '') + i.replace(/\B(?=(\d{3})+$)/g, ' ') + '.' + f;
};

const PW = 568.8, PH = 812.88, COLS = [1.4, 179.6, 217.4, 260.6, 309.6, 361.4, 447.8, 560.2];
const RIGHT = { base: 216, rate: 259, pay: 308, ded: 360, crate: 403, chg: 446 };
const HEAD = '0.29 0.36 0.46', SOFT = '0.90 0.92 0.95';

/** info of buildSlip plus { month, from, to, activity: 'YYYY-MM', actFrom, actTo, name, id, seniority, entry, edited }. */
export function payslipPdf(slip, info) {
  // rows → pages, same line spacing as the original
  const pages = [[]];
  let y = 244;
  for (const row of slip.rows) {
    if (row.blank) { y += 9.55; continue; }
    if (y > 697 || (row.big && y > 690)) { pages.push([]); y = 243; }
    if (row.big) y -= 2;
    pages[pages.length - 1].push({ ...row, y });
    y += row.big ? 12 : 9.55;
  }
  if (pages.length === 1) pages.push([]);

  let ops;
  const Y = (top) => PH - top;
  const text = (s, x, top, { size = 8, bold = false, align = 'l', color = '0 0 0' } = {}) => {
    const w = align === 'l' ? 0 : textWidth(s, size, bold);
    ops.push(`${color} rg BT /${bold ? 'F2' : 'F1'} ${size} Tf ${(align === 'r' ? x - w : align === 'c' ? x - w / 2 : x).toFixed(2)} ${Y(top + size * 0.8).toFixed(2)} Td ${pdfStr(s)} Tj ET`);
  };
  const line = (x1, t1, x2, t2, color = '0 0 0') => ops.push(`${color} RG 0.5 w ${x1.toFixed(2)} ${Y(t1).toFixed(2)} m ${x2.toFixed(2)} ${Y(t2).toFixed(2)} l S`);
  const rect = (x1, t1, x2, t2, color) => ops.push(`${color ? `${color} rg` : '0 0 0 RG 0.5 w'} ${x1.toFixed(2)} ${Y(t2).toFixed(2)} ${(x2 - x1).toFixed(2)} ${(t2 - t1).toFixed(2)} re ${color ? 'f' : 'S'}`);
  const white = '1 1 1';

  const out = pages.map((list, pi) => {
    ops = [];
    const last = pi === pages.length - 1;
    ops.push(`0.93 g BT /F2 74 Tf 0.7071 0.7071 -0.7071 0.7071 130 190 Tm ${pdfStr('ESTIMATION')} Tj ET`);
    text('ESTIMATION DE SALAIRE', 317, 9, { size: 13.5, bold: true });
    text('Période : ', 317, 27, { size: 9 }); text(info.month, 317 + textWidth('Période : ', 9), 27, { size: 9, bold: true });
    text('Carnet de vol', 5, 70, { size: 9, bold: true });
    text('Calcul personnel, document non émis par l\'employeur', 5, 79);
    text('Ne remplace pas le bulletin de salaire', 5, 87);
    const field = (k, v, top, v2) => { if (!v) return; text(k + ' :', 90, top, { align: 'r' }); text(v, 94, top, { bold: true }); if (v2) text(v2, 102 + textWidth(v, 8, true), top, { bold: true }); };
    field('Matricule', info.id, 122);
    field('Emploi', info.job, 129.5);
    field('Statut professionnel', 'Cadre', 137);
    field('Ancienneté', info.seniority, 193, info.entry);
    field('Convention collective', 'code de l\'aviation civile', 200.5);
    rect(280, 98, 525, 183, SOFT);
    text(info.name || '', 287, 117, { size: 9, bold: true });

    // main table
    rect(1.4, 216, 560.2, 240, HEAD); rect(1.4, 216, 560.2, 240);
    ['Eléments de paie', 'Base', 'Taux', 'A payer', 'A déduire', 'Charges patronales', last ? 'Informations journalières' : ''].forEach((s, i) => text(s, (COLS[i] + COLS[i + 1]) / 2, 224, { size: 9, bold: true, align: 'c', color: white }));
    COLS.slice(1, 7).forEach((x) => line(x, 216.5, x, 239.5, white));
    COLS.forEach((x) => line(x, 240, x, 720));
    for (const w of list) {
      const size = w.big ? 10.5 : 8, bold = !!(w.bold || w.big);
      let s = size;
      while (textWidth(w.label, s, bold) > 171 && s > 6) s -= 0.1;
      text(w.label, w.sub ? 71 : 7, w.y, { size: s, bold });
      for (const k of Object.keys(RIGHT)) if (w[k] != null) text(num(w[k], /rate/.test(k) ? 4 : 2), RIGHT[k], w.y, { size, bold: bold && k === 'pay', align: 'r' });
    }
    if (last) {
      text(`Du ${info.actFrom} au ${info.actTo}`, 504, 243, { align: 'c' });
      line(447.8, 255.6, 560.2, 255.6); line(447.8, 267.8, 560.2, 267.8);
      line(475.2, 255.6, 475.2, 720); line(499.7, 255.6, 499.7, 576);
      text('Jour', 461.5, 257, { align: 'c' }); text('Incidents', 530, 257, { align: 'c' });
      const [yy, mm] = info.activity.split('-').map(Number), n = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      for (let d = 1; d <= n; d++) {
        const iso = `${info.activity}-${String(d).padStart(2, '0')}`, top = 273 + (d - 1) * 9.6;
        text(['Di', 'Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa'][new Date(iso + 'T00:00Z').getUTCDay()], 451, top); text(iso.slice(8), 464, top);
        if ((info.leave || []).includes(iso)) text('CP', 532, top, { align: 'c' });
      }
      line(447.8, 576, 560.2, 576);
      if ((info.leave || []).length) { text('CP', 451, 590); text('Congés payés', 479, 590); }
    }

    // totals
    const T1 = [1.4, 36, 72, 108, 151.2, 208.8, 266.4, 324, 381.6, 439.2, 496.8, 560.2], T2 = [36, 93.6, 151.2, 208.8, 266.4, 324, 381.6];
    rect(1.4, 720, 560.2, 732, HEAD);
    ['', 'Heures', 'H suppl.', 'Abattement', 'Brut', 'Base S.S.', 'Plafond S.S.', 'Net imposable', 'Ch. patronales', 'Total versé', 'Allègements'].forEach((s, i) => text(s, (T1[i] + T1[i + 1]) / 2, 721.5, { size: 8.3, align: 'c', color: white }));
    rect(1.4, 720, 560.2, 756); line(1.4, 744, 560.2, 744);
    T1.slice(1, 11).forEach((x) => { line(x, 720.5, x, 732, white); line(x, 732, x, 756); });
    text('Mensuel', 34, 733.5, { size: 8.5, align: 'r' }); text('Annuel', 34, 745.5, { size: 8.5, align: 'r' });
    rect(1.4, 756, 560.2, 768, HEAD); rect(1.4, 756, 560.2, 804); line(1.4, 792, 560.2, 792);
    T2.forEach((x) => { line(x, 756.5, x, 768, white); line(x, 768, x, 804); });
    ['Acquis', 'Pris', 'Solde'].forEach((s, i) => text(s, 7, 769.5 + i * 12, { size: 8.5 }));
    if (last) {
      [[slip.month, 733.5], [slip.cum, 745.5]].forEach(([m, top]) => [m.hours, null, null, m.gross, m.plafond, m.plafond, m.taxable, m.charges, m.total, 0].forEach((x, i) => { if (x != null) text(num(x), T1[i + 2] - 3, top, { align: 'r' }); }));
      text(`Net payé estimé : ${num(slip.paid)} euros`, 471, 773, { size: 11, bold: true, align: 'c' });
      text('Montant calculé, aucun paiement attesté', 471, 793.5, { align: 'c' });
    }
    text(`Estimation établie le ${info.edited} par l'application Carnet de vol, sans valeur de bulletin de paie. Cotisations calculées d'après les taux relevés en 2026.`, 281, 804.5, { size: 7.6, align: 'c' });
    return ops.join('\n');
  });

  // file: catalog, page tree, two fonts, information, then a page and its content for each page
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${out.length} /Kids [${out.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title ${pdfStr(`Estimation de salaire — ${info.month}`)} /Creator ${pdfStr('Carnet de vol')} >>`];
  out.forEach((s, i) => objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`));
  let file = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const k = file.length; file += `${i + 1} 0 obj\n${o}\nendobj\n`; return k; });
  const xref = file.length;
  file += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((k) => String(k).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(file, (c) => c.charCodeAt(0)); // everything is ASCII: other characters are written as octal escapes
}
