// easyJet France pilot pay. Rates are VERSIONED ("barèmes"): each version says which
// agreement / booklet it comes from and from which month it applies. Versions can be
// edited and added in the app when a new NAO / booklet is published.
// Everything here is an ESTIMATE: the payslip remains the reference.
import { airport } from './airports.js';

/** Lines that may include arrears on a real payslip (extras.arrears, see payslip.js). */
const ARREARS_LABEL = { detach: 'Indemnité de détachement opérationnel', nightStops: 'Indemnité arrêt de nuit', positioning: 'Indemnité de positionnement', adty: 'Airport duty (ADTY)', cse: 'Activité au sol CC1 (CSE)', ground: 'Indemnité au sol', training: 'Formation au sol', snc: 'Prime de disponibilité immédiate', ddo: 'Prime de remplacement DDO', ido: 'Prime de remplacement IDO', wfly: 'Rachat jours repos (WFLY)', mayDay: 'Indemnité 1er mai', thirteenth: '13e mois' };

export const RANKS = ['SO', 'FO', 'SFO', 'CPT', 'LTC', 'TRI', 'TRE'];
export const RANK_LABEL = { SO: 'Second Officer', FO: 'First Officer', SFO: 'Senior First Officer', CPT: 'Captain', LTC: 'Captain LTC', TRI: 'Captain TRI', TRE: 'Captain TRE' };
const CPT_LIKE = new Set(['CPT', 'LTC', 'TRI', 'TRE']);

// Alternate-time regimes: share of full-time basic salary (LIFE - Alternate Time) and payslip hours.
export const REGIMES = {
  FT: { label: 'Temps plein', pct: 1, hours: [75, 15], cpDiv: 25 },
  'AT14/14': { label: 'AT 14/14', pct: 0.5395 },
  'AT7/7': { label: 'AT 7/7', pct: 0.608, hours: [45.6, 9.1], cpDiv: 13 },
  'AT21/7': { label: 'AT 21/7', pct: 0.7738 },
  'AT4/4': { label: 'AT 4/4', pct: 0.9 },
  AT90: { label: 'AT90', pct: 0.9023 },
  ATS1: { label: 'ATS 1', pct: 0.5054 },
  ATS2: { label: 'ATS 2', pct: 0.8081 },
  ATS3: { label: 'ATS 3', pct: 0.75 },
};
export const BAND_LABEL = { S: 'Short (≤ 400 NM)', M: 'Medium (401-1000 NM)', L: 'Long (1001-1500 NM)', XL: 'Extra long (≥ 1501 NM)' };

const up3 = (x) => Math.round(x * 1.03 * 100) / 100;
const NAO2024 = {
  id: 'NAO2024', from: '2024-01',
  source: 'SNPL Pilot Booklet France rev 26-04 (avril 2026) — NAO2024',
  basicFT: { SO: 4413.04, FO: 6442.38, SFO: 7902.86, CPT: 12977.98 },
  sector: {
    CPT: { NOM: 52.37, S: 41.9, M: 62.84, L: 78.56, XL: 130.93 },
    FO: { NOM: 31.15, S: 24.92, M: 37.38, L: 46.73, XL: 77.88 },
    SO: { NOM: 31.15, S: 0, M: 0, L: 0, XL: 0 },
  },
  nightStopNom: 2, // a night stop pays 2 nominal sectors (checked on 2026 payslips)
  detachNights: 30.5, // RAK secondment: "Indemnité de détachement opérationnel"
  snc: 68.83,
  wido: {
    TRE: { DDO: 731.96, IDO: 1463.92, WFLY: 1829.9 }, TRI: { DDO: 716.38, IDO: 1432.77, WFLY: 1790.96 },
    LTC: { DDO: 700.81, IDO: 1401.62, WFLY: 1752.03 }, CPT: { DDO: 622.94, IDO: 1245.89, WFLY: 1557.36 },
    SFO: { DDO: 379.34, IDO: 758.67, WFLY: 948.34 }, FO: { DDO: 309.23, IDO: 618.47, WFLY: 773.09 },
    SO: { DDO: 211.83, IDO: 423.65, WFLY: 529.56 },
  },
  note: '',
};
const NAO2026 = {
  ...structuredClone(NAO2024),
  id: 'NAO2026', from: '2026-05',
  source: 'NAO 2026 — relevé sur les fiches de paie oct./nov. 2026 (booklet à paraître)',
  basicFT: Object.fromEntries(Object.entries(NAO2024.basicFT).map(([k, v]) => [k, up3(v)])),
  // Captain values read on the CVP supplement of October 2026; FO/SO values = +3 % (to confirm)
  sector: {
    CPT: { NOM: 53.94, S: 43.15, M: 64.73, L: 80.91, XL: up3(130.93) },
    FO: Object.fromEntries(Object.entries(NAO2024.sector.FO).map(([k, v]) => [k, up3(v)])),
    SO: { NOM: up3(31.15), S: 0, M: 0, L: 0, XL: 0 },
  },
  snc: 82.66,
  // 13th month: one full-time monthly basic salary × average working time of the 12 months ending in
  // September (checked to the cent on the November 2026 payslip)
  thirteenth: { month: 11, pct: 100, prorata: 1 },
  wido: Object.fromEntries(Object.entries(NAO2024.wido).map(([r, o]) => [r, Object.fromEntries(Object.entries(o).map(([k, v]) => [k, up3(v)]))])),
  note: 'Confirmé sur fiches : +3 % salaire de base Captain et secteurs, SNC 82,66 €, rappel depuis mai 2026. Non confirmé : autres grades et WIDO (+3 % supposé). 13e mois confirmé sur la fiche de novembre 2026 : salaire de base temps plein × temps de travail moyen des 12 mois (octobre à septembre).',
};
export const DEFAULT_RATE_VERSIONS = [NAO2024, NAO2026];

let VERSIONS = DEFAULT_RATE_VERSIONS;
export function setRateVersions(v) { VERSIONS = Array.isArray(v) && v.length ? v : DEFAULT_RATE_VERSIONS; }
export function rateVersions() { return VERSIONS; }
/** Version applicable to month ym ('YYYY-MM'). */
export function versionFor(ym) {
  const sorted = [...VERSIONS].sort((a, b) => a.from.localeCompare(b.from));
  let v = sorted[0];
  for (const x of sorted) if (x.from <= ym) v = x;
  return v;
}
export const sectorRates = (rank, ym, ver) => {
  const v = ver || versionFor(ym || new Date().toISOString().slice(0, 7));
  return CPT_LIKE.has(rank) ? v.sector.CPT : rank === 'SO' ? v.sector.SO : v.sector.FO;
};

const RAD = Math.PI / 180;
/** Great-circle distance in nautical miles between two airport codes (null if unknown). */
export function gcNm(a, b) {
  const A = airport(a), B = airport(b);
  if (!A || !B) return null;
  const h = Math.sin((B.lat - A.lat) * RAD / 2) ** 2 + Math.cos(A.lat * RAD) * Math.cos(B.lat * RAD) * Math.sin((B.lon - A.lon) * RAD / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}
export function band(nm) {
  if (nm == null) return null;
  return nm <= 400 ? 'S' : nm <= 1000 ? 'M' : nm <= 1500 ? 'L' : 'XL';
}

/** Completed years of seniority at the 1st of month ym ('YYYY-MM'). */
export function seniorityYears(since, ym) {
  if (!since) return 0;
  const [y, m] = ym.split('-').map(Number);
  const [sy, sm] = since.split('-').map(Number);
  return Math.max(0, y - sy - (m < sm ? 1 : 0));
}
/** Loyalty bonus % (paid monthly from 12 months before the anniversary month). */
export function loyaltyPct(rank, years) {
  const y = years + 1;
  if (CPT_LIKE.has(rank)) return y >= 10 ? 15 : y >= 5 ? 10 : y >= 2 ? 5 : 0;
  if (rank === 'FO' || rank === 'SFO') return y >= 3 ? 5 : 0;
  return 0;
}

/** Regime in force during month ym: current regime since `regimeSince`, `prevRegime` before. */
export function regimeFor(p, ym) {
  if (p.regimeSince && p.prevRegime && ym < p.regimeSince.slice(0, 7)) return p.prevRegime;
  return p.regime || 'FT';
}
/** Share of full time worked in month ym; the month of a change counts in 30ths when `regimeSince` has a day. */
export function workShare(p, ym) {
  const now = (REGIMES[regimeFor(p, ym)] || REGIMES.FT).pct;
  const day = +String(p.regimeSince || '').slice(8, 10) || 1;
  if (!p.prevRegime || String(p.regimeSince).slice(0, 7) !== ym) return now;
  const before = Math.min(30, day - 1) / 30;
  return now * (1 - before) + (REGIMES[p.prevRegime] || REGIMES.FT).pct * before;
}

const r2 = (x) => Math.round((x + (x >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
const r4 = (x) => Math.round((x + 1e-7) * 10000) / 10000;

export function profileBasic(p, ym, ver) {
  const rank = p.rank || 'CPT';
  const v = ver || versionFor(ym);
  const reg = REGIMES[regimeFor(p, ym)] || REGIMES.FT;
  const full = v.basicFT[CPT_LIKE.has(rank) ? 'CPT' : rank] || v.basicFT.CPT;
  const [h1, h2] = reg.hours || [r2(75 * reg.pct), r2(15 * reg.pct)];
  let basic = r2(full * reg.pct);
  if (p.newCommand90) basic = r2(basic * 0.9);
  if (p.basicOverride) basic = +p.basicOverride;
  const hourly = r4(basic / (h1 + 1.25 * h2));
  return { hourly, h1, h2, basic, line1: r2(h1 * hourly), line2: r2(h2 * r4(hourly * 1.25)), version: v };
}

const prevMonth = (ym) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); };

/**
 * Estimate a payslip.
 * payMonth 'YYYY-MM' = month of the payslip: basic of that month + variable pay of the previous month
 * (variables use the rates in force during the activity month).
 */
export function computePayslip({ profile, payMonth, flights, extras = {}, auto = {} }) {
  // `extras` may carry values read on the real payslip of that month: ratesId (barème really used), prof (net, tax…),
  // loyaltyPct, detachNights, cpDiv, cpComp, flightAdj
  profile = { ...profile, ...extras.prof };
  const rank = profile.rank || 'CPT';
  const activity = prevMonth(payMonth);
  const forcedV = extras.ratesId ? VERSIONS.find((x) => x.id === extras.ratesId) : null;
  const vA = forcedV || versionFor(activity);
  const rates = sectorRates(rank, activity, vA);
  const wido = vA.wido[rank] || vA.wido.CPT;
  const b = profileBasic(profile, payMonth, forcedV);
  const lines = [];
  const add = (label, amount, detail = '') => { if (amount) lines.push({ label, amount: r2(amount), detail }); };

  if (profile.basicOverride || profile.newCommand90) {
    add('Salaire de base (total)', b.basic, profile.newCommand90 ? '90 % nouveau commandant' : 'montant saisi');
  } else {
    add('Salaire de base', b.line1, `${b.h1.toFixed(2)} h × ${b.hourly.toFixed(4)}`);
    add('Heures mensuelles majorées 25%', b.line2, `${b.h2.toFixed(2)} h × ${(b.hourly * 1.25).toFixed(4)}`);
  }

  // Sector pay
  const bands = { S: 0, M: 0, L: 0, XL: 0 };
  let flightPay = 0, mayDay = 0;
  const sectors = [];
  for (const f of flights) {
    if (f.kind !== 'flight') continue;
    const nm = gcNm(f.dep, f.arr);
    const bd = band(nm);
    if (!bd) continue;
    bands[bd]++;
    flightPay += rates[bd];
    if (f.date.slice(5) === '05-01') mayDay += rates[bd];
    sectors.push({ f, nm, band: bd, amount: rates[bd] });
  }
  add('Activité de vol', flightPay, Object.entries(bands).filter(([, n]) => n).map(([k, n]) => `${n} ${k} × ${rates[k].toFixed(2)}`).join(' + '));

  add('Ajustement activité de vol', +extras.flightAdj || 0, 'écart repris de la fiche de paye réelle');

  const nom = rates.NOM;
  const nsRate = (vA.nightStopNom || 2) * nom;
  const n = (k) => Math.max(0, +(extras[k] ?? auto[k] ?? 0) || 0);
  // RAK secondment: flat allowance replacing actual night stops
  const monthBase = String(auto.base || profile.base || '').toUpperCase();
  const forfait = extras.detachNights != null ? +extras.detachNights : monthBase === 'RAK' ? (profile.nsForfait === '' || profile.nsForfait == null ? vA.detachNights : +profile.nsForfait) : 0;
  if (forfait) add('Indemnité de détachement opérationnel', forfait * nsRate, `${forfait} × ${nsRate.toFixed(2)} (night stop) — ${extras.detachNights != null ? 'repris de la fiche réelle' : 'base RAK'}, remplace les découchés réels`);
  else add('Indemnité arrêt de nuit', n('nightStops') * nsRate, `${n('nightStops')} nuit(s) × ${nsRate.toFixed(2)}`);
  add('Indemnité de positionnement', n('positioning') * nom, `${n('positioning')} × ${nom.toFixed(2)}`);
  const adtyNom = n('adtyShort') + 2 * n('adtyLong');
  add('Airport duty (ADTY)', adtyNom * nom, `${n('adtyShort')} < 4 h, ${n('adtyLong')} ≥ 4 h`);
  add('Indemnité au sol', n('ground') * nom, `${n('ground')} × ${nom.toFixed(2)}`);
  add('Formation au sol', n('training') * nom, `${n('training')} × ${nom.toFixed(2)}`);
  add('Activité au sol CC1 (CSE)', n('cse') * 3 * nom, `${n('cse')} jour(s) × 3 × ${nom.toFixed(2)}`);
  add('Prime de disponibilité immédiate', n('snc') * vA.snc, `${n('snc')} × ${vA.snc.toFixed(2)}`);
  add('Prime de remplacement DDO', n('ddo') * wido.DDO, `${n('ddo')} × ${wido.DDO.toFixed(2)}`);
  add('Prime de remplacement IDO', n('ido') * wido.IDO, `${n('ido')} × ${wido.IDO.toFixed(2)}`);
  add('Rachat jours repos (WFLY)', n('wfly') * wido.WFLY, `${n('wfly')} × ${wido.WFLY.toFixed(2)}`);

  // Congés payés (variables of the previous month)
  const cp = n('cpDays');
  if (cp) {
    const reg = REGIMES[regimeFor(profile, activity)] || REGIMES.FT;
    const div = +extras.cpDiv || +profile.cpDiv || reg.cpDiv || Math.round(25 * reg.pct * 10) / 10;
    const bA = profileBasic(profile, activity, forcedV).basic;
    const dayVal = extras.cpDay != null ? +extras.cpDay : bA / div;
    add(`Congés payés pris (${cp} j)`, -cp * dayVal, `${cp} × ${dayVal.toFixed(4)} (${extras.cpDay != null ? 'repris de la fiche réelle' : `1/${div} du salaire de base`})`);
    add(`Indemnité congés payés (${cp} j)`, cp * dayVal, '');
    const maintien = 2.7 * nom;
    const ref = +profile.cpRefIncome || 0;
    const dixieme = ref ? ref / (10 * div) - dayVal : 0;
    const per = Math.max(maintien, dixieme);
    if (extras.cpComp != null) add('Complément indemnité congés payés', +extras.cpComp, 'repris de la fiche réelle');
    else add('Complément indemnité congés payés', cp * per, `${cp} j × ${per.toFixed(2)} (${dixieme > maintien ? `dixième : revenu de référence / ${10 * div}` : 'maintien : 2,7 secteurs nominaux'}${ref ? '' : ' — revenu de référence non saisi'})`);
  }
  if (mayDay) add('Indemnité 1er mai', mayDay + b.basic / 30, 'secteurs doublés + 1/30 du salaire de base');

  const years = seniorityYears(profile.seniority, payMonth);
  const lp = extras.loyaltyPct != null ? +extras.loyaltyPct : profile.loyaltyOverride !== '' && profile.loyaltyOverride != null ? +profile.loyaltyOverride : loyaltyPct(rank, years);
  const basicForLoyalty = profile.newCommand90 ? b.basic / 0.9 : b.basic;
  add('Bonus de loyauté', basicForLoyalty * lp / 100, `${lp} % du salaire de base (${years} an(s) d'ancienneté)`);
  const vB = forcedV || versionFor(payMonth);
  if (vB.thirteenth && +vB.thirteenth.month === +payMonth.slice(5, 7) && +vB.thirteenth.pct) {
    const full = vB.basicFT[CPT_LIKE.has(rank) ? 'CPT' : rank] || vB.basicFT.CPT;
    if (+vB.thirteenth.prorata) {
      // average working time over the 12 months ending with the last September (financial year)
      let sum = 0, m = prevMonth(payMonth);
      while (+m.slice(5, 7) !== 9) m = prevMonth(m);
      const last = m, counts = {};
      for (let i = 0; i < 12; i++) {
        const w = workShare(profile, m);
        sum += w;
        const k = (w * 100).toFixed(2).replace(/\.?0+$/, '').replace('.', ',') + ' %';
        counts[k] = (counts[k] || 0) + 1;
        m = prevMonth(m);
      }
      add('13e mois (13th Month Bonus)', full * (sum / 12) * vB.thirteenth.pct / 100,
        `${full.toFixed(2)} × ${((sum / 12) * 100).toFixed(2)} % (temps de travail moyen des 12 mois jusqu'à ${last} : ${Object.entries(counts).map(([k, n]) => `${n} × ${k}`).join(', ')})`);
    } else {
      add('13e mois (13th Month Bonus)', b.basic * vB.thirteenth.pct / 100, `${vB.thirteenth.pct} % du salaire de base (${vB.id})`);
    }
  }
  for (const [k, x] of Object.entries(extras.arrears || {})) add(`${ARREARS_LABEL[k] || 'Autres éléments bruts'} — complément`, +x || 0, 'rappel ou écart repris de la fiche réelle');
  add('Autres éléments bruts', +extras.otherGross || 0, 'saisie manuelle (rappels, 13e mois…)');

  const gross = r2(lines.reduce((s, l) => s + l.amount, 0));
  const netRatio = (+profile.netRatio || 81) / 100;
  const taxRatio = (+profile.taxableRatio || 84.4) / 100;
  const net = r2(gross * netRatio);
  const pas = r2(gross * taxRatio * (+profile.pasRate || 0) / 100);
  const bottom = r2((+profile.uniform || 0) - (+profile.saye || 0) + (+extras.otherNet || 0));
  return { lines, gross, net, pas, bottom, paid: r2(net - pas + bottom), sectors, bands, basic: b, loyalty: lp, years, versionBasic: b.version, versionVar: vA, activity };
}

const NOT_GROUND = /^(FUMT|CSE|CSSCT|FLT|D\/O|DO|LVE|ALVE|P\/T|PT|REST|RESF|LABF|WFLY|WFNL|TFER|SICK|SIDO|GDO|OWED|ZMED|[A-Z]?SB[A-Z]|[A-Z]SBY|[CEPL]S[A-Z]{2}|ADTY|CTB|TCB.|HCT.)$/i;

/** Night stops / positioning / ground days from roster duties (legs include positioning '*' legs). */
function fromDuties(duties) {
  const ds = duties.filter((d) => d.date).sort((a, b) => a.date.localeCompare(b.date));
  const withLegs = ds.filter((d) => d.legs && d.legs.length);
  if (!withLegs.length) return null;
  const c = {};
  withLegs.forEach((d) => { c[d.legs[0].dep] = (c[d.legs[0].dep] || 0) + 1; });
  const base = Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];
  let loc = base, nightStops = 0, positioning = 0, groundDays = 0;
  const cse = ds.filter((d) => d.cse || /^(FUMT|CSE|CSSCT)$/i.test(d.code || '')).length;
  for (const d of ds) {
    if (d.legs && d.legs.length) {
      loc = d.legs[d.legs.length - 1].arr;
      if (d.legs.some((l) => l.dh)) positioning++;
    } else if (d.start && d.end && !NOT_GROUND.test(d.code || '')) groundDays++;
    if (loc !== base) nightStops++;
  }
  return { nightStops, positioning, ground: groundDays, training: groundDays, cse, base };
}

/** Auto-detected counts for an activity month. */
export function autoCounts(flights, duties, base) {
  let adtyS = 0, adtyL = 0;
  for (const d of duties) {
    if (!/^ADTY/i.test(d.code || '') || !d.start || !d.end) continue;
    if (d.end - d.start >= 4 * 3600000) adtyL++; else adtyS++;
  }
  const fd = fromDuties(duties);
  const cpD = duties.filter((d) => /^A?LVE$/i.test(d.code || '')).length;
  const sncN = duties.filter((d) => d.snc).length;
  if (fd) return { ...fd, adtyShort: adtyS, adtyLong: adtyL, cpDays: cpD, snc: sncN, source: 'roster' };
  const fl = flights.filter((f) => f.kind === 'flight').sort((a, b) => a.off - b.off);
  if (!base) {
    const c = {};
    fl.forEach((f) => { c[f.dep] = (c[f.dep] || 0) + 1; });
    base = Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0];
  }
  let nightStops = 0;
  for (let i = 0; i < fl.length; i++) {
    const f = fl[i], g = fl[i + 1];
    if (!g || f.arr === base || g.dep !== f.arr) continue;
    const nights = Math.round((Date.parse(g.date) - Date.parse(f.date)) / 86400000);
    if (nights >= 1) nightStops += nights;
  }
  let adtyShort = 0, adtyLong = 0;
  for (const d of duties) {
    if (!/^ADTY/i.test(d.code || '') || !d.start || !d.end) continue;
    if (d.end - d.start >= 4 * 3600000) adtyLong++; else adtyShort++;
  }
  const positioning = duties.reduce((n, d) => n + (d.positioning || 0), 0);
  const cse = duties.filter((d) => d.cse || /^(FUMT|CSE|CSSCT)$/i.test(d.code || '')).length;
  const cpDays = duties.filter((d) => /^A?LVE$/i.test(d.code || '')).length;
  return { nightStops, adtyShort, adtyLong, positioning, cpDays, cse, snc: duties.filter((d) => d.snc).length, base };
}
