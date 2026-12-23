// Calculated payslip as a real PDF file (A4, standard fonts, no library, works offline).
// It is laid out like a payslip but always says it is an estimate: it never names the employer.

// Helvetica widths (1/1000 em), characters 32 to 126
const W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const WIN = { '€': 0x80, '’': 0x92, '–': 0x96, '—': 0x97, '…': 0x85, 'œ': 0x9c, 'Œ': 0x8c };
const clean = (s) => String(s ?? '').replace(/[\u00a0\u2009\u202f]/g, ' ').replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/≈/g, 'env.').replace(/−/g, '-').replace(/→/g, '>');
const bytesOf = (s) => [...clean(s)].map((c) => WIN[c] ?? (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63));
const pdfStr = (s) => '(' + bytesOf(s).map((b) => (b === 40 || b === 41 || b === 92 ? '\\' + String.fromCharCode(b) : b < 32 || b > 126 ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b))).join('') + ')';
export const textWidth = (s, size, bold) => [...clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')].reduce((t, c) => t + (W[c.charCodeAt(0) - 32] ?? 556), 0) * size / 1000 * (bold && /[a-z]/i.test(s) ? 1.06 : 1);

function wrap(s, size, max) {
  const out = [];
  let cur = '';
  for (const w of clean(s).split(' ')) {
    if (cur && textWidth(cur + ' ' + w, size) > max) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) out.push(cur);
  return out;
}

const num = (x, d = 2) => {
  const [i, f] = Math.abs(x).toFixed(d).split('.');
  return (x < 0 ? '-' : '') + i.replace(/\B(?=(\d{3})+$)/g, ' ') + (f ? ',' + f : '');
};
const frNums = (s) => String(s || '').replace(/(\d)\.(\d)/g, '$1,$2');

/** "12 × 53.94", "15.00 h × 98.1" → number and rate columns, when they give the amount. */
export function columnsOf(line) {
  const m = String(line.detail || '').match(/^(\d+(?:\.\d+)?)(?: (?:h|nuit\(s\)))? × (\d+(?:\.\d+)?)(?![\d.]| ×)(.*)$/);
  if (!m || / × /.test(m[3]) || Math.abs(m[1] * m[2] - Math.abs(line.amount)) > 0.06) return { note: frNums(line.detail) };
  return { n: num(+m[1]), rate: num(+m[2], (m[2].split('.')[1] || '').length > 2 ? 4 : 2), note: frNums(m[3]).trim().replace(/^\(([^()]*)\)/, '$1').replace(/^— /, '') };
}
const OF_PAY_MONTH = /^(Salaire de base|Heures mensuelles|Bonus de loyauté|13e mois)/;

/**
 * r: result of computePayslip. info: { month, activity (names), from, to, name, job, regime, seniority, prof, otherNet, edited }.
 * Returns the PDF as a Uint8Array.
 */
export function payslipPdf(r, info) {
  const L = 36, R = 559, X = { n: 352, rate: 412, pay: 486, ret: R - 6 };
  const pages = [];
  let ops, y;
  const text = (s, x, yy, { size = 9, bold = false, right = false, grey = 0 } = {}) => {
    const x0 = right ? x - textWidth(s, size, bold) : x;
    ops.push(`${grey} g BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x0.toFixed(2)} ${yy.toFixed(2)} Td ${pdfStr(s)} Tj ET`);
  };
  const line = (x1, y1, x2, y2, w = 0.5) => ops.push(`0.55 G ${w} w ${x1} ${y1.toFixed(2)} m ${x2} ${y2.toFixed(2)} l S`);
  const fill = (x, yy, w, hh, grey) => ops.push(`${grey} g ${x} ${yy.toFixed(2)} ${w} ${hh.toFixed(2)} re f`);
  const box = (x, yy, w, hh) => ops.push(`0.55 G 0.5 w ${x} ${yy.toFixed(2)} ${w} ${hh.toFixed(2)} re S`);
  const tableHead = () => {
    fill(L, y - 5, R - L, 17, 0.88);
    text('Désignation', L + 6, y, { size: 8.5, bold: true });
    text('Nombre / base', X.n, y, { size: 8.5, bold: true, right: true });
    text('Taux', X.rate, y, { size: 8.5, bold: true, right: true });
    text('À payer', X.pay, y, { size: 8.5, bold: true, right: true });
    text('À retenir', X.ret, y, { size: 8.5, bold: true, right: true });
    y -= 19;
  };
  const newPage = () => {
    ops = []; pages.push(ops);
    text('FICHE DE PAYE — ESTIMATION', L, 796, { size: 15, bold: true });
    text(info.month, R, 796, { size: 13, bold: true, right: true });
    text('Calcul personnel de l\'application Carnet de vol. Ce n\'est pas le bulletin de salaire de l\'employeur.', L, 782, { size: 8, grey: 0.35 });
    y = 760;
  };
  const room = (need) => { if (y - need < 60) { newPage(); tableHead(); } };
  const row = (label, { n = '', rate = '', amount = 0, note = '', bold = false } = {}) => {
    const notes = note ? wrap(note, 7, 290) : [];
    const labels = wrap(label, 9, n ? X.n - textWidth(n, 9) - L - 14 : 300);
    room(labels.length * 11 + notes.length * 8.5 + 4);
    text(n, X.n, y, { right: true, bold }); text(rate, X.rate, y, { right: true, bold });
    text(num(Math.abs(amount)), amount < 0 ? X.ret : X.pay, y, { right: true, bold });
    labels.forEach((s, i) => { text(s, L + 6, y - i * 11, { bold }); });
    y -= (labels.length - 1) * 11;
    for (const s of notes) { y -= 8.5; text(s, L + 12, y, { size: 7, grey: 0.4 }); }
    y -= 13.5;
  };
  const section = (s) => { room(40); y -= 2; text(s, L + 6, y, { size: 9, bold: true }); y -= 4; line(L, y, R, y); y -= 11; };
  const total = (label, amount) => { room(26); fill(L, y - 5, R - L, 16, 0.94); text(label, L + 6, y, { size: 9.5, bold: true }); text(num(amount), X.pay, y, { size: 9.5, bold: true, right: true }); y -= 20; };

  newPage();
  const left = [['Salarié', info.name], ['Emploi', info.job], ['Régime', info.regime], ['Ancienneté', info.seniority]].filter(([, v]) => v);
  const right = [['Période de paie', `du ${info.from} au ${info.to}`], ['Activité payée', info.activity], ['Barème', r.versionBasic.id === r.versionVar.id ? r.versionBasic.id : `${r.versionBasic.id} (variables : ${r.versionVar.id})`], ['Taux horaire', num(r.basic.hourly, 4) + ' €']];
  const hh = Math.max(left.length, right.length) * 13 + 10;
  box(L, y - hh + 8, 257, hh); box(L + 266, y - hh + 8, 257, hh);
  left.forEach(([k, v], i) => { text(k, L + 6, y - 5 - i * 13, { size: 8.5, grey: 0.35 }); text(v, L + 70, y - 5 - i * 13, { size: 8.5, bold: true }); });
  right.forEach(([k, v], i) => { text(k, L + 272, y - 5 - i * 13, { size: 8.5, grey: 0.35 }); text(v, L + 346, y - 5 - i * 13, { size: 8.5, bold: true }); });
  y -= hh + 14;
  tableHead();

  const put = (l) => {
    const c = columnsOf(l);
    row(l.label, { ...c, amount: l.amount });
  };
  const de = (m) => (/^[aeiouyàâéèêîôû]/i.test(m) ? `d'${m}` : `de ${m}`);
  section(`Salaire ${de(info.month)}`);
  r.lines.filter((l) => OF_PAY_MONTH.test(l.label)).forEach(put);
  const act = r.lines.filter((l) => !OF_PAY_MONTH.test(l.label));
  if (act.length) { section(`Activité ${de(info.activity)}, payée le mois suivant`); act.forEach(put); }
  total('SALAIRE BRUT', r.gross);

  const p = info.prof, uniform = +p.uniform || 0, saye = +p.saye || 0, other = +info.otherNet || 0;
  row('Cotisations et contributions salariales (estimées)', { n: num(r.gross), rate: num(100 - (+p.netRatio || 81), 3) + ' %', amount: -(r.gross - r.net), note: 'Total estimé avec le ratio net / brut enregistré, sans le détail par cotisation.' });
  if (uniform) row('Uniforme', { amount: uniform });
  if (saye) row('SAYE / retenues nettes', { amount: -saye });
  if (other) row('Autres éléments nets', { amount: other });
  total('NET AVANT IMPÔT', r.net + r.bottom);
  row('Impôt sur le revenu prélevé à la source', { n: num(r.gross * (+p.taxableRatio || 84.4) / 100), rate: num(+p.pasRate || 0) + ' %', amount: -r.pas, note: 'Base : net imposable estimé.' });

  room(50);
  y -= 8;
  fill(L, y - 14, R - L, 32, 0.88); box(L, y - 14, R - L, 32);
  text('NET PAYÉ ESTIMÉ', L + 10, y - 3, { size: 12, bold: true });
  text(num(r.paid) + ' €', R - 10, y - 3, { size: 15, bold: true, right: true });
  pages.forEach((o, i) => { ops = o; line(L, 44, R, 44); text(`Édité le ${info.edited} — estimation sans valeur de bulletin de salaire`, L, 33, { size: 7.5, grey: 0.35 }); text(`Page ${i + 1} / ${pages.length}`, R, 33, { size: 7.5, right: true, grey: 0.35 }); });

  // file: catalog, page tree, two fonts, information, then a page and its content for each page
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title ${pdfStr(`Fiche de paye estimée — ${info.month}`)} /Creator ${pdfStr('Carnet de vol')} >>`];
  pages.forEach((o, i) => {
    const s = o.join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const k = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return k; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((k) => String(k).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0)); // everything is ASCII: other characters are written as octal escapes
}
