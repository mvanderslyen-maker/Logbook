// Invented payslip (no real data) laid out like the easyJet France one.
import { buildSlip, leaveRuns, payslipPdf } from '../js/slippdf.js';
import assert from 'node:assert/strict';
import { parsePayslip, proposeAdjustments, applyRateChanges, classify } from '../js/payslip.js';
import { computePayslip, DEFAULT_RATE_VERSIONS } from '../js/pay.js';

const R = { base: 216, rate: 259, pay: 308, ded: 360, chg: 446 };
const fmt = (x) => (x < 0 ? '- ' : '') + Math.abs(x).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const build = (rows, taxable) => {
  let top = 222;
  const it = (str, x1, t = top) => ({ str, x0: x1 - str.length * 4, x1, top: t });
  const p = [{ str: 'BULLETIN DE SALAIRE', x0: 317, x1: 477, top: 8 }, { str: 'Période : ', x0: 317, x1: 349, top: 27 }, { str: 'Juin 2026', x0: 351, x1: 410, top: 27 },
    { str: '11/09/2015', x0: 159, x1: 200, top: 193 }, { str: 'Ancienneté : ', x0: 49, x1: 90, top: 193 }, { str: '10 ans et 9 mois', x0: 94, x1: 150, top: 193 },
    { str: 'Base', x0: 187, x1: 205, top }, { str: 'Taux', x0: 229, x1: 249, top }, { str: 'A payer', x0: 269, x1: 300, top }, { str: 'A déduire', x0: 317, x1: 355, top }, { str: 'Charges patronales', x0: 367, x1: 442, top }];
  for (const [label, o] of rows) { top += 10; p.push({ str: label, x0: 7, x1: 150, top }); for (const [k, v] of Object.entries(o)) p.push(it(fmt(v), R[k])); }
  top = 720; p.push({ str: 'Net imposable', x0: 327, x1: 379, top }); top = 732; p.push({ str: 'Mensuel', x0: 4, x1: 35, top }, it(fmt(taxable), 378));
  return [p];
};
const B = 13367.32, snc = 82.66 * 2;
const gross = B + snc + 100 + B * 0.15;
const rows = [['Salaire de base', { base: 75, rate: 142.5848, pay: 10693.86 }], ['Heures mensuelles majorées 25%', { base: 15, rate: 178.231, pay: 2673.46 }], ['Sous total Salaire de base', { base: 90, pay: B }],
  ['Prime de disponibilité immédiate', { pay: snc }], ['Rappel divers', { pay: 100 }], ['Bonus de Loyauté', { pay: B * 0.15 }], ['Salaire brut', { pay: gross }],
  ['Total des cotisations et contributions', { ded: 3000, chg: 6000 }], ['Exonération cotisation sur HC/HS', { base: 2000, rate: -10.18, ded: -200 }], ['SAYE 2026 - Euro', { ded: 50 }], ['Indemnité Uniforme', { pay: 180 }],
  ['Net à payer avant impôt sur le revenu', { pay: gross - 2800 + 130 }], ['Impôt sur le revenu prélevé à la source - PAS', { base: 13000, rate: -10, ded: 1300 }], ['Net payé', { pay: gross - 2800 + 130 - 1300 }]];
const slip = parsePayslip(build(rows, 13000));
assert.equal(slip.payMonth, '2026-06'); assert.equal(slip.basic, B); assert.equal(slip.pasRate, 10); assert.equal(slip.taxable, 13000); assert.equal(slip.seniority, '2015-09-11');

const profile = { rank: 'CPT', regime: 'FT', netRatio: 81, taxableRatio: 84.4, pasRate: 0, uniform: 0, saye: 0 }, extras = {};
const args = { slip, profile, flights: [], extras, auto: { snc: 1 } };
const { proposals } = proposeAdjustments(args);
assert.equal(proposals.find((p) => p.key === 'snc').to, 2);
assert.equal(proposals.find((p) => p.key === 'otherGross').to, 100);
for (const p of proposals) { if (p.scope === 'month') extras[p.key] = p.to; if (p.scope === 'settings') profile[p.key] = p.to; }
const r = computePayslip({ profile, payMonth: '2026-06', flights: [], extras, auto: {} });
assert.ok(Math.abs(r.gross - slip.gross) < 0.05, 'brut'); assert.ok(Math.abs(r.paid - slip.paid) < 0.2, 'net');
assert.deepEqual(proposeAdjustments(args).proposals, []);

// a wrong regime is reported, never turned into a new rate
const at = proposeAdjustments({ ...args, profile: { ...profile, regime: 'AT7/7' } });
assert.ok(at.warnings.length); assert.ok(!at.proposals.some((p) => p.scope === 'rates'));
// new rates apply from their month only
const v = applyRateChanges(DEFAULT_RATE_VERSIONS, [{ key: 'snc', to: 90, since: '2026-09' }, { key: 'basicFT.CPT', to: 14000, since: '2026-10' }]);
const at2 = (m) => v.filter((x) => x.from <= m).sort((a, b) => a.from.localeCompare(b.from)).pop();
assert.equal(at2('2026-08').snc, 82.66); assert.equal(at2('2026-09').snc, 90); assert.equal(at2('2026-10').snc, 90); assert.equal(at2('2026-10').basicFT.CPT, 14000); assert.equal(at2('2026-09').basicFT.CPT, DEFAULT_RATE_VERSIONS[1].basicFT.CPT);
assert.equal(classify('Rappel Salaire de base'), 'other'); assert.equal(classify('Ajustement activité de vol'), 'flight');
// unreadable documents are refused
assert.throws(() => parsePayslip([[]]), /scan/);
const bad = structuredClone(rows); bad[3][1].pay += 50; assert.throws(() => parsePayslip(build(bad, 13000)), /non fiable/);
// each word stored apart (payslips before October 2026): same reading
const split = build(rows, 13000).map((p) => p.flatMap((i) => {
  const words = i.str.trim().split(' '), w = (i.x1 - i.x0) / i.str.length;
  let x = i.x0;
  return words.map((str) => { const o = { ...i, str, x0: x, x1: x + str.length * w }; x = o.x1 + w; return o; });
}));
assert.deepEqual(parsePayslip(split), slip);
// paid with the previous barème, not the latest payslip: values stay with that month, nothing global changes
{
  const o = structuredClone(slip), f = 12977.98 / B;
  o.lines.forEach((l) => { if (l.key === 'basic' || l.key === 'loyalty') l.amount *= f; if (l.key === 'snc') l.amount = 68.83 * 2; });
  o.basic = 12977.98; o.gross = o.lines.reduce((t, l) => t + l.amount, 0);
  const a = proposeAdjustments({ slip: o, profile, flights: [], extras: {}, auto: {}, latest: false });
  assert.ok(a.proposals.every((p) => p.scope === 'month'));
  assert.equal(a.proposals.find((p) => p.key === 'ratesId').to, 'NAO2024');
  assert.equal(a.proposals.find((p) => p.key === 'snc').to, 2);
  const ex = Object.fromEntries(a.proposals.map((p) => [p.key, p.to]));
  assert.ok(Math.abs(computePayslip({ profile, payMonth: '2026-06', flights: [], extras: ex, auto: {} }).gross - o.gross) < 0.05);
}
// arrears merged into a usual line stay on that line; same for night stops under the RAK flat allowance
{
  const o = structuredClone(slip), nm = 53.94;
  o.lines.push({ key: 'positioning', label: 'Indemnité de positionnement', amount: 5 * nm + 20.41 }, { key: 'nightStops', label: 'Indemnité arrêt de nuit', amount: 28.26 }, { key: 'detach', label: 'Indemnité de détachement opérationnel', amount: 3290.34 });
  o.gross = o.lines.reduce((s, l) => s + l.amount, 0);
  const a = proposeAdjustments({ slip: o, profile, flights: [], extras: {}, auto: { base: 'RAK' } });
  assert.deepEqual(a.proposals.find((p) => p.key === 'arrears').to, { nightStops: 28.26, positioning: 20.41 });
  assert.equal(a.proposals.find((p) => p.key === 'positioning').to, 5);
  const ex = Object.fromEntries(a.proposals.filter((p) => p.scope === 'month').map((p) => [p.key, p.to]));
  assert.ok(Math.abs(computePayslip({ profile, payMonth: '2026-06', flights: [], extras: ex, auto: { base: 'RAK' } }).gross - o.gross) < 0.05);
  assert.ok(!proposeAdjustments({ slip: o, profile, flights: [], extras: ex, auto: { base: 'RAK' } }).proposals.some((p) => p.scope === 'month'));
}
// 13th month: average working time from October to September, regime changed on the 4th of September
{
  const b13 = (regimeSince) => computePayslip({ profile: { ...profile, regime: 'FT', prevRegime: 'AT7/7', regimeSince }, payMonth: '2026-11', flights: [], extras: {}, auto: {} }).lines.find((l) => /^13e/.test(l.label)).amount;
  assert.equal(b13('2026-09-04'), 8520.33);
  assert.equal(b13('2026-09'), b13('2026-09-01'));
}
// calculated payslip as a PDF: contributions, lines paid the month after, always marked as an estimate
{
  const prof = { ...profile, uniform: 180, saye: 100, pasRate: 10 };
  const extras = { positioning: 2, snc: 2, cpDays: 3, flightAdj: 1000 };
  const r = computePayslip({ profile: prof, payMonth: '2026-10', flights: [], extras, auto: {} });
  const info = { payMonth: '2026-10', prof, regime: 'FT', job: 'Captain', leave: ['2026-09-10', '2026-09-11', '2026-09-20'], cum: { hs: 7500 } };
  const s = buildSlip(r, info), row = (re) => s.rows.find((l) => re.test(l.label || ''));
  assert.deepEqual(leaveRuns(info.leave).map((x) => x.n), [2, 1]);
  assert.ok(row(/^Congés payés pris 100926-110926 \(2 jours\)/) && row(/^Congés payés pris 200926 \(1 jour\)/));
  assert.equal(row(/^Activité de vol/).pay, 1000);
  assert.equal(row(/plafonnée/).ded, 276.35);
  const tot = row(/^Total des cotisations/), i = s.rows.indexOf(tot), j = s.rows.indexOf(row(/^Abattement/));
  assert.ok(Math.abs(s.rows.slice(j + 1, i).reduce((x, l) => x + (l.ded || 0), 0) - tot.ded) < 0.005);
  assert.ok(Math.abs(s.gross - tot.ded - row(/^Exonération cotisation/).ded - 100 + 180 - s.before) < 0.011);
  assert.ok(Math.abs(s.before - s.pas - s.paid) < 0.011);
  const f = Buffer.from(payslipPdf(s, { ...info, month: 'Octobre 2026', activity: '2026-09', actFrom: '01/09/2026', actTo: '30/09/2026', name: 'Pilote (Exemple)', edited: '01/11/2026' })).toString('latin1');
  assert.ok(f.startsWith('%PDF-1.4') && f.trimEnd().endsWith('%%EOF'));
  const xr = +f.match(/startxref\n(\d+)/)[1];
  assert.equal(f.slice(xr, xr + 4), 'xref');
  [...f.slice(xr).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, k) => assert.ok(f.slice(+m[1]).startsWith(`${k + 1} 0 obj`)));
  assert.equal(f.match(/ESTIMATION DE SALAIRE/g).length, 2);
  assert.ok(f.includes('Pilote \\(Exemple\\)') && !/easyjet|siret/i.test(f));
}
console.log('payslip OK');
