// Real payslips (PDF "BULLETIN DE SALAIRE" easyJet France): reading, comparison with the
// estimate of pay.js, and proposed adjustments. Pure functions, usable in Node tests.
// Only amounts are kept: no name, address, social security number or IBAN.
import { computePayslip, regimeFor, sectorRates, profileBasic, REGIMES, loyaltyPct, seniorityYears, rateVersions } from './pay.js';

const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
const r2 = (x) => Math.round((x + (x >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const isNum = (s) => /^-?\s*\d[\d\s]*([.,]\d+)?$/.test(s.trim());
const toNum = (s) => +s.replace(/\s/g, '').replace(',', '.');

/** Families of pay lines, shared by the payslip and the estimate. Order matters. */
export const GROUPS = [
  ['other', 'Autres éléments bruts', /rappel|regul|ajustement(?! activite de vol)|avantage en nature|autres elements/],
  ['basic', 'Salaire de base', /^(salaire de base|heures mensuelles majorees)/],
  ['flight', 'Activité de vol', /activite de vol/],
  ['detach', 'Indemnité de détachement opérationnel', /detachement/],
  ['nightStops', 'Indemnité arrêt de nuit', /arrets? de nuit|night ?stop|decoucher/],
  ['positioning', 'Indemnité de positionnement', /positionnement/],
  ['adty', 'Airport duty (ADTY)', /airport duty|adty/],
  ['cse', 'Activité au sol CC1 (CSE)', /cc1|\bcse\b/],
  ['ground', 'Indemnité au sol', /^indemnite (activite )?au sol/],
  ['training', 'Formation au sol', /formation au sol/],
  ['snc', 'Prime de disponibilité immédiate (SNC)', /disponibilite immediate|\bsnc\b/],
  ['ddo', 'Prime de remplacement DDO', /\bddo\b/],
  ['ido', 'Prime de remplacement IDO', /\bido\b/],
  ['wfly', 'Rachat jours repos (WFLY)', /rachat|wfly/],
  ['cpTaken', 'Congés payés pris', /^conges payes pris/],
  ['cpComp', 'Complément indemnité congés payés', /^complement indemnite conges/],
  ['cpInd', 'Indemnité congés payés', /^indemnite conges/],
  ['mayDay', 'Indemnité 1er mai', /(1er|premier) mai/],
  ['loyalty', 'Bonus de loyauté', /loyaute/],
  ['thirteenth', '13e mois', /13 ?(e|eme|th)\b|treizieme/],
];
export function classify(label) {
  const p = plain(label);
  const g = GROUPS.find(([, , re]) => re.test(p));
  return g ? g[0] : 'other';
}

function rowsOf(items, tol = 2.5) {
  const rows = [];
  for (const it of [...items].sort((a, b) => a.top - b.top || a.x0 - b.x0)) {
    const r = rows.find((x) => Math.abs(x.top - it.top) <= tol);
    if (r) r.items.push(it); else rows.push({ top: it.top, items: [it] });
  }
  for (const r of rows) {
    r.items.sort((a, b) => a.x0 - b.x0);
    // some payslips store each word apart ("6" + "315.26"): join neighbours, columns are further away
    r.items = r.items.reduce((out, it) => {
      const p = out[out.length - 1];
      if (p && it.x0 - p.x1 < 4.5) { p.str = `${p.str.trimEnd()} ${it.str.trimStart()}`; p.x1 = Math.max(p.x1, it.x1); } else out.push({ ...it });
      return out;
    }, []);
  }
  return rows;
}

/** Read a payslip from positioned PDF text (pdfToItems). Throws a readable error when it cannot be trusted. */
export function parsePayslip(pages) {
  if (!pages.some((p) => p.length)) throw new Error("PDF sans texte (scan ou photo) : utilisez le PDF d'origine");
  const all = plain(pages.map((p) => rowsOf(p).map((r) => r.items.map((i) => i.str).join(' ')).join(' ')).join(' '));
  if (!/bulletin de (salaire|paie|paye)/.test(all)) throw new Error("ce n'est pas un bulletin de salaire easyJet reconnu");
  const per = all.match(new RegExp(`periode ?: ?(${MONTHS.join('|')}) (\\d{4})`));
  if (!per) throw new Error('mois de la fiche introuvable');
  const payMonth = `${per[2]}-${String(MONTHS.indexOf(per[1]) + 1).padStart(2, '0')}`;

  const table = [];
  let cols = null, taxCol = null, taxable = null;
  for (const items of pages) {
    let inTable = false;
    for (const row of rowsOf(items)) {
      const find = (re) => row.items.find((i) => re.test(plain(i.str)));
      const pay = find(/^a payer$/), ded = find(/^a deduire$/);
      if (pay && ded) {
        const base = find(/^base$/), rate = find(/^taux$/), chg = find(/^charges patronales$/);
        if (!base || !rate || !chg) throw new Error('colonnes de la fiche non reconnues');
        cols = [['base', base.x1], ['rate', rate.x1], ['pay', pay.x1], ['ded', ded.x1], ['chg', chg.x1]];
        inTable = true;
        continue;
      }
      const tx = find(/^net imposable$/);
      if (tx) { inTable = false; taxCol = tx; continue; }
      if (!inTable) {
        if (taxCol && plain(row.items[0].str) === 'mensuel') {
          const it = row.items.find((i) => isNum(i.str) && i.x1 > taxCol.x0 && i.x0 < taxCol.x1);
          if (it) taxable = toNum(it.str);
        }
        continue;
      }
      const l = { label: '' };
      for (const it of row.items) {
        if (it.x1 > cols[4][1] + 8) continue; // daily calendar, on the right of page 2
        if (isNum(it.str) && it.x0 > cols[0][1] - 30) {
          const c = cols.reduce((a, b) => (Math.abs(b[1] - it.x1) < Math.abs(a[1] - it.x1) ? b : a));
          l[c[0]] = toNum(it.str);
        } else l.label += (l.label ? ' ' : '') + it.str.trim();
      }
      if (l.label && ['base', 'rate', 'pay', 'ded', 'chg'].some((k) => l[k] != null)) table.push(l);
    }
  }
  const get = (re) => table.find((l) => re.test(plain(l.label)));
  const net = (l) => r2((l.pay || 0) - (l.ded || 0));
  const iGross = table.findIndex((l) => /^salaire brut$/.test(plain(l.label)));
  if (iGross < 0 || table[iGross].pay == null) throw new Error('salaire brut introuvable');
  const gross = table[iGross].pay;
  const lines = table.slice(0, iGross).filter((l) => !/^sous total/.test(plain(l.label)) && (l.pay != null || l.ded != null))
    .map((l) => ({ key: classify(l.label), label: l.label, amount: net(l), ...(l.base != null ? { base: l.base } : {}), ...(l.rate != null ? { rate: l.rate } : {}) }));
  if (Math.abs(sum(lines, (l) => l.amount) - gross) > 0.1) throw new Error('la somme des lignes ne correspond pas au salaire brut : lecture non fiable');

  const before = get(/^net a payer avant impot/), paid = get(/^net paye$/), pas = get(/^impot sur le revenu preleve/);
  if (!before || before.pay == null || !paid || paid.pay == null) throw new Error('net à payer introuvable');
  // Items paid or withheld after the social contributions
  const iTot = table.findIndex((l) => /^total des cotisations/.test(plain(l.label)));
  if (iTot < 0) throw new Error('total des cotisations introuvable');
  const netLines = table.slice(iTot + 1, table.indexOf(before)).filter((l) => (l.pay != null || l.ded != null) && !/^(exoneration|montant net|reintegration)/.test(plain(l.label)))
    .map((l) => ({ kind: /^saye/.test(plain(l.label)) ? 'saye' : /^indemnite uniforme/.test(plain(l.label)) ? 'uniform' : 'other', label: l.label, amount: net(l) }));
  const basicLines = lines.filter((l) => l.key === 'basic');
  const sub = get(/^sous total salaire de base/);
  const sen = all.match(/anciennete ?: ?.{0,40}?(\d{2})\/(\d{2})\/(\d{4})/);
  return {
    payMonth, lines, gross, netLines,
    basic: sub && sub.pay != null ? sub.pay : r2(sum(basicLines, (l) => l.amount)),
    hours: basicLines[0]?.base ?? null,
    netBefore: before.pay, paid: paid.pay,
    pas: pas ? pas.ded || 0 : 0, pasRate: pas && pas.rate != null ? Math.abs(pas.rate) : null,
    taxable: taxable ?? pas?.base ?? null,
    seniority: sen ? `${sen[3]}-${sen[2]}-${sen[1]}` : null,
  };
}

const estSum = (est, key) => sum(est.lines.filter((l) => classify(l.label) === key), (l) => l.amount);

/** One row per family: [{key, label, calc, real, detail}]. */
export function compareSlip(slip, est) {
  return GROUPS.map(([key, label]) => {
    const a = slip.lines.filter((l) => l.key === key);
    if (!a.length && !est.lines.some((l) => classify(l.label) === key)) return null;
    return { key, label, calc: r2(estSum(est, key)), real: r2(sum(a, (l) => l.amount)), detail: key === 'other' ? a.map((l) => l.label).join(', ') : '' };
  }).filter(Boolean).sort((x, y) => (x.key === 'other') - (y.key === 'other'));
}

const COUNTS = { nightStops: "Nuits d'arrêt", positioning: 'Positionnements', cse: 'Jours CSE', ground: 'Activité au sol', training: 'Formation au sol', snc: 'SNC acceptés', ddo: 'DDO', ido: 'IDO', wfly: 'WFLY' };
const hoursOf = (r) => (r.hours || [r2(75 * r.pct)])[0];

/**
 * Adjustments that bring the estimate to the payslip.
 * scope 'month' → payExtras of the activity month, 'settings' → pay settings, 'rates' → barème (path, from month).
 * Settings and new rates are only taken from the latest payslip; older ones keep their own values ('prof').
 */
export function proposeAdjustments({ slip, profile, flights, extras = {}, auto = {}, latest = true }) {
  const rank = profile.rank || 'CPT', payMonth = slip.payMonth;
  const out = [], warnings = [];
  const amt = (k) => r2(sum(slip.lines.filter((l) => l.key === k), (l) => l.amount));
  const has = (k) => slip.lines.some((l) => l.key === k);
  const cur = (k) => Math.max(0, +(extras[k] ?? auto[k] ?? 0) || 0);
  const month = (key, label, to, from = cur(key), on = true, hint = '') => { if (Math.abs(to - from) > 0.004) out.push({ scope: 'month', key, label, from, to, on, hint }); };
  const setting = (key, label, from, to) => out.push({ scope: 'settings', key, label, from, to, on: true, hint: '' });
  const rate = (path, label, from, to, since) => { if (latest) out.push({ scope: 'rates', key: path, label, from, to, since, on: false, hint: '' }); };
  const secKey = rank === 'SO' ? 'SO' : rank === 'FO' || rank === 'SFO' ? 'FO' : 'CPT';
  const bk = secKey === 'CPT' ? 'CPT' : rank;

  // --- working time, then the barème really used: a new agreement is often paid later, with a "rappel"
  const reg = REGIMES[regimeFor(profile, payMonth)] || REGIMES.FT;
  const sameRegime = slip.hours == null || Math.abs(slip.hours - hoursOf(reg)) < 0.3;
  const paidReg = sameRegime ? reg : Object.values(REGIMES).find((r) => Math.abs(slip.hours - hoursOf(r)) < 0.3);
  if (!sameRegime) warnings.push(`La fiche indique ${slip.hours} h de base${paidReg ? ` (${paidReg.label})` : ''}, l'app est réglée sur « ${reg.label} » pour ce mois. Corrigez sur l'écran Accueil (« Ce régime depuis » et « Régime précédent »), puis refaites « Ajuster le calcul ».`);
  let ex = { ...extras };
  let est = computePayslip({ profile, payMonth, flights, extras: ex, auto });
  if (paidReg && !profile.basicOverride && !profile.newCommand90) {
    const fits = (x) => Math.abs(r2(x.basicFT[bk] * paidReg.pct) - slip.basic) < 0.05;
    if (!fits(est.versionBasic)) {
      const m = [...rateVersions()].sort((a, b) => b.from.localeCompare(a.from)).find(fits);
      if (m) {
        out.push({ scope: 'month', key: 'ratesId', label: 'Barème utilisé sur cette fiche', from: est.versionBasic.id, to: m.id, on: true, hint: '' });
        ex = { ...ex, ratesId: m.id };
        est = computePayslip({ profile, payMonth, flights, extras: ex, auto });
      } else if (sameRegime) {
        const from = est.versionBasic.basicFT[bk], to = r2(slip.basic / reg.pct);
        if (Math.abs(to / from - 1) < 0.15) rate(`basicFT.${bk}`, 'Salaire de base temps plein (€)', from, to, payMonth);
        else warnings.push("Le salaire de base de la fiche est très différent du barème : vérifiez le grade et le régime sur l'écran Accueil.");
      }
    }
  } else if (profile.basicOverride && latest && Math.abs(slip.basic - +profile.basicOverride) > 0.05) setting('basicOverride', 'Salaire de base mensuel forcé (€)', +profile.basicOverride, slip.basic);
  const am = est.activity, v = est.versionVar;

  // --- RAK flat allowance (it also gives the exact nominal sector)
  let nom = sectorRates(rank, am, v).NOM;
  // what no counter explains, line by line (arrears are often merged into the usual lines)
  const arrears = {};
  const extra = (k, x) => { if (Math.abs(x) > 0.02) arrears[k] = r2(x); };
  const hasBackpay = slip.lines.some((l) => /rappel/.test(plain(l.label)));
  const nsNom = v.nightStopNom || 2;
  const nights = profile.nsForfait === '' || profile.nsForfait == null ? v.detachNights : +profile.nsForfait;
  const calcDetach = estSum(est, 'detach');
  const curNights = calcDetach ? +(extras.detachNights ?? nights) : 0;
  const DET = 'Forfait détachement RAK (nuits)';
  if (has('detach')) {
    const a = amt('detach'), n = Math.round((a / (nsNom * nom)) * 20) / 20, implied = a / (nights * nsNom);
    if (Math.abs(a - n * nsNom * nom) < 0.35) month('detachNights', DET, n, curNights); // 27,45 = 90 % of 30,5 seen in 2026
    else if (latest && Math.abs(implied / nom - 1) < 0.15) {
      rate(`sector.${secKey}.NOM`, 'Secteur nominal (€)', nom, r2(implied), am);
      nom = r2(implied);
      month('detachNights', DET, nights, curNights);
    } else { month('detachNights', DET, nights, curNights); extra('detach', a - nights * nsNom * nom); }
  } else month('detachNights', DET, 0, curNights);

  // --- counters
  const wk = v.wido[rank] ? rank : 'CPT', w = v.wido[wk];
  const unit = { nightStops: nsNom * nom, positioning: nom, cse: 3 * nom, ground: nom, training: nom, snc: v.snc, ddo: w.DDO, ido: w.IDO, wfly: w.WFLY };
  const ratePath = { snc: 'snc', ddo: `wido.${wk}.DDO`, ido: `wido.${wk}.IDO`, wfly: `wido.${wk}.WFLY` };
  for (const [k, label] of Object.entries(COUNTS)) {
    if (k === 'nightStops' && has('detach')) { extra(k, amt(k)); continue; } // replaced by the flat allowance
    const a = amt(k), u = unit[k], n = Math.round(a / u), c = cur(k);
    if (n >= 0 && Math.abs(a - n * u) <= 0.02 + 0.01 * n) month(k, label, n);
    else if (latest && ratePath[k] && c && Math.abs(a / c / u - 1) < 0.15) rate(ratePath[k], `${label} : montant unitaire (€)`, u, r2(a / c), am);
    else {
      const m = hasBackpay && a > 0 ? Math.floor(a / u) : c;
      month(k, label, m);
      extra(k, a - m * u);
    }
  }
  {
    const a = amt('adty'), n = Math.round(a / nom), now = cur('adtyShort') + 2 * cur('adtyLong');
    if (Math.abs(a - n * nom) > 0.02 + 0.01 * n) extra('adty', a - now * nom);
    else if (n !== now) { month('adtyShort', 'ADTY < 4 h (en nominaux)', n); month('adtyLong', 'ADTY ≥ 4 h', 0); }
  }

  // --- leave: the daily value and the complement follow no constant rule, they stay with the month
  const days = Math.abs(sum(slip.lines.filter((l) => l.key === 'cpTaken'), (l) => l.base || 0));
  month('cpDays', 'Jours de congés payés', days);
  if (days && sameRegime) {
    const aReg = REGIMES[regimeFor(profile, am)] || REGIMES.FT;
    const curDiv = +extras.cpDiv || +profile.cpDiv || aReg.cpDiv || Math.round(25 * aReg.pct * 10) / 10;
    const bA = profileBasic(profile, am, v).basic;
    const day = Math.abs(amt('cpTaken')) / days;
    const curDay = extras.cpDay != null ? +extras.cpDay : bA / curDiv;
    if (Math.abs(curDay - day) > 0.05) month('cpDay', "Valeur d'un jour de congé (€)", Math.round(day * 1e4) / 1e4, Math.round(curDay * 1e4) / 1e4);
  }

  // --- lines without a counter
  for (const k of ['mayDay', 'thirteenth']) {
    const d = amt(k) - (estSum(est, k) - (+extras.arrears?.[k] || 0));
    if (Math.abs(d) <= 1) continue;
    extra(k, d);
    if (k === 'thirteenth') warnings.push("Le 13e mois de la fiche diffère du calcul (moyenne du temps de travail d'octobre à septembre) : vérifiez la date exacte de changement de régime sur l'écran Accueil. L'écart est repris pour ce mois seulement.");
  }
  if (JSON.stringify(arrears) !== JSON.stringify(extras.arrears || {})) {
    out.push({ scope: 'month', key: 'arrears', label: 'Rappels et écarts inclus dans les lignes habituelles', from: null, to: arrears, on: true,
      hint: Object.entries(arrears).map(([k, x]) => `${GROUPS.find((g) => g[0] === k)[1]} ${x > 0 ? '+' : '−'}${Math.abs(x).toFixed(2).replace('.', ',')} €`).join(' · ') || 'aucun' });
  }
  month('otherGross', 'Autres éléments bruts (€)', amt('other'), +extras.otherGross || 0, true, slip.lines.filter((l) => l.key === 'other').map((l) => l.label).join(', '));

  // --- flying: not ticked by default, a gap usually means a missing flight
  const curAdj = +extras.flightAdj || 0;
  const gap = r2(amt('flight') - (estSum(est, 'flight') - curAdj));
  month('flightAdj', 'Ajustement activité de vol (€)', Math.abs(gap) <= 0.1 ? 0 : gap, curAdj, false, `${est.sectors.length} vol(s) dans le carnet pour ce mois. Vérifiez d'abord qu'il n'en manque pas.`);

  // --- seniority and loyalty bonus
  if (latest && slip.seniority && slip.seniority !== profile.seniority) setting('seniority', "Date d'ancienneté", profile.seniority || '—', slip.seniority);
  const forced = extras.loyaltyPct ?? (profile.loyaltyOverride === '' ? null : profile.loyaltyOverride);
  const lp = forced != null ? +forced : loyaltyPct(rank, seniorityYears(slip.seniority || profile.seniority, payMonth));
  const pct = slip.basic ? Math.round((amt('loyalty') / slip.basic) * 1000) / 10 : 0;
  if (!profile.newCommand90) month('loyaltyPct', 'Bonus de loyauté (%)', pct, lp);

  // --- from gross to net
  const nl = (k) => r2(sum(slip.netLines.filter((l) => l.kind === k), (l) => l.amount));
  const uniform = nl('uniform'), saye = r2(-nl('saye')), oNet = nl('other');
  month('otherNet', 'Autres éléments nets (€)', oNet, +extras.otherNet || 0, true, slip.netLines.filter((l) => l.kind === 'other').map((l) => l.label).join(', '));
  const prof = [
    ['uniform', 'Indemnité uniforme (€)', uniform, 0.004],
    ['saye', 'SAYE / retenues nettes (€)', saye, 0.004],
    ['netRatio', 'Net avant impôt / brut (%)', r3(((slip.netBefore - (uniform - saye + oNet)) / slip.gross) * 100), 0.0005],
    ...(slip.taxable ? [['taxableRatio', 'Net imposable / brut (%)', r3((slip.taxable / slip.gross) * 100), 0.0005]] : []),
    ...(slip.pasRate != null ? [['pasRate', 'Taux PAS (%)', slip.pasRate, 0.004]] : []),
  ];
  const now = latest ? profile : { ...profile, ...extras.prof };
  const differs = prof.filter(([k, , to, tol]) => Math.abs(to - (+now[k] || 0)) > tol);
  if (latest) differs.forEach(([k, label, to]) => setting(k, label, +profile[k] || 0, to));
  else if (differs.length) {
    out.push({ scope: 'month', key: 'prof', label: 'Net, impôt et retenues de cette fiche', from: null, to: Object.fromEntries(prof.map(([k, , to]) => [k, to])), on: true,
      hint: differs.map(([, label, to]) => `${label.replace(/ \((€|%)\)$/, '')} ${String(to).replace('.', ',')} ${/%\)$/.test(label) ? '%' : '€'}`).join(' · ') });
  }

  // --- leave complement: compared once everything above is applied
  if (days || has('cpComp')) {
    const ex2 = { ...ex };
    out.filter((p) => p.scope === 'month').forEach((p) => { ex2[p.key] = p.to; });
    const c = estSum(computePayslip({ profile, payMonth, flights, extras: ex2, auto }), 'cpComp');
    if (Math.abs(c - amt('cpComp')) > 0.1) month('cpComp', 'Complément congés payés (€)', amt('cpComp'), r2(c));
  }
  return { est, activity: am, proposals: out, warnings };
}

/** New barème list with the changes applied from month `since` only: earlier months keep their rates. */
export function applyRateChanges(versions, changes) {
  const list = structuredClone(versions);
  for (const since of [...new Set(changes.map((c) => c.since))].sort()) {
    const sorted = [...list].sort((a, b) => a.from.localeCompare(b.from));
    let t = sorted.filter((x) => x.from <= since).pop() || sorted[0];
    if (t.from !== since) {
      t = { ...structuredClone(t), id: `Fiche ${since}`, from: since, source: `${t.id} corrigé d'après une fiche de paye`, note: '' };
      list.push(t);
    }
    for (const c of changes.filter((x) => x.since === since)) {
      const ks = c.key.split('.'), last = ks.pop();
      ks.reduce((o, k) => o[k], t)[last] = c.to;
    }
  }
  return list;
}
