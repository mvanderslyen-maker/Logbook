// easyJet France pilot pay (SNPL Pilot Booklet France, rev 26-04 / NAO2024).
// Amounts are gross euros. Everything here is an ESTIMATE: the payslip remains the reference.
import { airport } from './airports.js';

export const RANKS = ['SO', 'FO', 'SFO', 'CPT', 'LTC', 'TRI', 'TRE'];
export const RANK_LABEL = { SO: 'Second Officer', FO: 'First Officer', SFO: 'Senior First Officer', CPT: 'Captain', LTC: 'Captain LTC', TRI: 'Captain TRI', TRE: 'Captain TRE' };
const CPT_LIKE = new Set(['CPT', 'LTC', 'TRI', 'TRE']);

// Full-time gross monthly basic salary (NAO2024). Captain hourly rate taken from 2026 payslips (138.4925 €/h).
export const BASIC_FT = { SO: 4413.04, FO: 6442.38, SFO: 7902.86, CPT: 138.4925 * 93.75 };

// Alternate-time regimes: share of basic salary (LIFE - Alternate Time) and payslip hours.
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

// Sector pay (NAO2024). Distance = great circle aerodrome to aerodrome.
const SECTOR = {
  CPT: { NOM: 52.37, S: 41.9, M: 62.84, L: 78.56, XL: 130.93 },
  FO: { NOM: 31.15, S: 24.92, M: 37.38, L: 46.73, XL: 77.88 },
  SO: { NOM: 31.15, S: 0, M: 0, L: 0, XL: 0 }, // SO: night stop, positioning and ADTY only
};
export const sectorRates = (rank) => (CPT_LIKE.has(rank) ? SECTOR.CPT : rank === 'SO' ? SECTOR.SO : SECTOR.FO);
export const BAND_LABEL = { S: 'Short (≤ 400 NM)', M: 'Medium (401-1000 NM)', L: 'Long (1001-1500 NM)', XL: 'Extra long (≥ 1501 NM)' };

// WIDO / WFLY (PAY - WIDO / WFLY)
export const WIDO = {
  TRE: { DDO: 731.96, IDO: 1463.92, WFLY: 1829.9 }, TRI: { DDO: 716.38, IDO: 1432.77, WFLY: 1790.96 },
  LTC: { DDO: 700.81, IDO: 1401.62, WFLY: 1752.03 }, CPT: { DDO: 622.94, IDO: 1245.89, WFLY: 1557.36 },
  SFO: { DDO: 379.34, IDO: 758.67, WFLY: 948.34 }, FO: { DDO: 309.23, IDO: 618.47, WFLY: 773.09 },
  SO: { DDO: 211.83, IDO: 423.65, WFLY: 529.56 },
};
export const SNC_PAY = 68.83; // Prime de disponibilité immédiate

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

export function profileBasic(p) {
  const rank = p.rank || 'CPT';
  const reg = REGIMES[p.regime] || REGIMES.FT;
  const full = BASIC_FT[CPT_LIKE.has(rank) ? 'CPT' : rank] || BASIC_FT.CPT;
  const hourly = full / 93.75;
  const [h1, h2] = reg.hours || [Math.round(75 * reg.pct * 100) / 100, Math.round(15 * reg.pct * 100) / 100];
  let basic = Math.round(h1 * hourly * 100) / 100 + Math.round(h2 * hourly * 1.25 * 100) / 100;
  if (p.newCommand90) basic *= 0.9;
  if (p.basicOverride) basic = +p.basicOverride;
  return { hourly, h1, h2, basic: Math.round(basic * 100) / 100, line1: Math.round(h1 * hourly * 100) / 100, line2: Math.round(h2 * hourly * 1.25 * 100) / 100 };
}

const r2 = (x) => Math.round(x * 100) / 100;

/**
 * Estimate a payslip.
 * payMonth 'YYYY-MM' = month of the payslip: basic of that month + variable pay of the previous month.
 * flights: logbook entries of the activity month (previous month). extras: manual counts.
 */
export function computePayslip({ profile, payMonth, flights, extras = {}, auto = {} }) {
  const rank = profile.rank || 'CPT';
  const rates = sectorRates(rank);
  const wido = WIDO[rank] || WIDO.CPT;
  const b = profileBasic(profile);
  const lines = [];
  const add = (label, amount, detail = '', kind = 'gross') => { if (amount) lines.push({ label, amount: r2(amount), detail, kind }); };

  add('Salaire de base', b.line1, `${b.h1.toFixed(2)} h × ${b.hourly.toFixed(4)}`);
  add('Heures mensuelles majorées 25%', b.line2, `${b.h2.toFixed(2)} h × ${(b.hourly * 1.25).toFixed(4)}`);
  if (profile.basicOverride || profile.newCommand90) {
    lines.length = 0;
    add('Salaire de base (total)', b.basic, profile.newCommand90 ? '90 % nouveau commandant' : 'montant saisi');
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

  const nom = rates.NOM;
  const n = (k) => Math.max(0, +(extras[k] ?? auto[k] ?? 0) || 0);
  const activity = (() => { const [y, m] = payMonth.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); })();
  // RAK-based pilots: flat 30.5 night stops per month, replacing actual night stops.
  const monthBase = String(auto.base || profile.base || '').toUpperCase();
  const forfait = monthBase === 'RAK' ? (profile.nsForfait === '' || profile.nsForfait == null ? 30.5 : +profile.nsForfait) : 0;
  if (forfait) {
    add('Indemnité arrêt de nuit (forfait base RAK)', forfait * 2 * nom, `forfait ${forfait} nuits × 2 × ${nom.toFixed(2)} — remplace les découchés réels`);
  } else {
    add('Indemnité arrêt de nuit', n('nightStops') * 2 * nom, `${n('nightStops')} nuit(s) × 2 × ${nom.toFixed(2)}`);
  }
  add('Indemnité de positionnement', n('positioning') * nom, `${n('positioning')} × ${nom.toFixed(2)}`);
  const adtyNom = n('adtyShort') + 2 * n('adtyLong');
  add('Airport duty (ADTY)', adtyNom * nom, `${n('adtyShort')} < 4 h, ${n('adtyLong')} ≥ 4 h`);
  add('Indemnité au sol', n('ground') * nom, `${n('ground')} × ${nom.toFixed(2)}`);
  add('Formation au sol', n('training') * nom, `${n('training')} × ${nom.toFixed(2)}`);
  add('Prime de disponibilité immédiate', n('snc') * SNC_PAY, `${n('snc')} × ${SNC_PAY.toFixed(2)}`);
  add('Prime de remplacement DDO', n('ddo') * wido.DDO, `${n('ddo')} × ${wido.DDO.toFixed(2)}`);
  add('Prime de remplacement IDO', n('ido') * wido.IDO, `${n('ido')} × ${wido.IDO.toFixed(2)}`);
  add('Rachat jours repos (WFLY)', n('wfly') * wido.WFLY, `${n('wfly')} × ${wido.WFLY.toFixed(2)}`);
  // Congés payés (variables of the previous month): deduction + indemnity, plus the better of maintien / dixième
  const cp = n('cpDays');
  if (cp) {
    const reg = REGIMES[profile.regime] || REGIMES.FT;
    const div = +profile.cpDiv || reg.cpDiv || Math.round(25 * reg.pct * 10) / 10;
    const dayVal = b.basic / div;
    add(`Congés payés pris (${cp} j)`, -cp * dayVal, `${cp} × ${dayVal.toFixed(4)} (1/${div} du salaire de base)`);
    add(`Indemnité congés payés (${cp} j)`, cp * dayVal, '');
    const maintien = 2.7 * nom;
    const ref = +profile.cpRefIncome || 0;
    const dixieme = ref ? ref / (10 * div) - dayVal : 0;
    const per = Math.max(maintien, dixieme);
    add('Complément indemnité congés payés', cp * per, `${cp} j × ${per.toFixed(2)} (${dixieme > maintien ? `dixième : revenu de référence / ${10 * div}` : 'maintien : 2,7 secteurs nominaux'}${ref ? '' : ' — revenu de référence non saisi'})`);
  }
  if (mayDay) add('Indemnité 1er mai', mayDay + b.basic / 30, 'secteurs doublés + 1/30 du salaire de base');

  const years = seniorityYears(profile.seniority, payMonth);
  const lp = profile.loyaltyOverride !== '' && profile.loyaltyOverride != null ? +profile.loyaltyOverride : loyaltyPct(rank, years);
  const basicForLoyalty = profile.newCommand90 ? b.basic / 0.9 : b.basic;
  add('Bonus de loyauté', basicForLoyalty * lp / 100, `${lp} % du salaire de base (${years} an(s) d'ancienneté)`);
  add('Autres éléments bruts', +extras.otherGross || 0, 'saisie manuelle');

  const gross = r2(lines.reduce((s, l) => s + l.amount, 0));
  const netRatio = (+profile.netRatio || 81) / 100;
  const taxRatio = (+profile.taxableRatio || 84.4) / 100;
  const net = r2(gross * netRatio);
  const pas = r2(gross * taxRatio * (+profile.pasRate || 0) / 100);
  const bottom = r2((+profile.uniform || 0) - (+profile.saye || 0) + (+extras.otherNet || 0));
  return { lines, gross, net, pas, bottom, paid: r2(net - pas + bottom), sectors, bands, basic: b, loyalty: lp, years };
}

const NOT_GROUND = /^(FLT|D\/O|DO|LVE|ALVE|P\/T|PT|REST|RESF|LABF|WFLY|WFNL|TFER|SICK|SIDO|GDO|OWED|ZMED|[A-Z]?SB[A-Z]|[A-Z]SBY|[CEPL]S[A-Z]{2}|ADTY|CTB|TCB.|HCT.)$/i;

/** Night stops / positioning / ground days from roster duties (legs include positioning '*' legs). */
function fromDuties(duties) {
  const ds = duties.filter((d) => d.date).sort((a, b) => a.date.localeCompare(b.date));
  const withLegs = ds.filter((d) => d.legs && d.legs.length);
  if (!withLegs.length) return null;
  const c = {};
  withLegs.forEach((d) => { c[d.legs[0].dep] = (c[d.legs[0].dep] || 0) + 1; });
  const base = Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];
  let loc = base, nightStops = 0, positioning = 0, groundDays = 0;
  for (const d of ds) {
    if (d.legs && d.legs.length) {
      loc = d.legs[d.legs.length - 1].arr;
      if (d.legs.some((l) => l.dh)) positioning++;
    } else if (d.start && d.end && !NOT_GROUND.test(d.code || '')) groundDays++;
    if (loc !== base) nightStops++;
  }
  return { nightStops, positioning, ground: groundDays, training: groundDays, base };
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
  if (fd) return { ...fd, adtyShort: adtyS, adtyLong: adtyL, cpDays: cpD, source: 'roster' };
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
  const cpDays = duties.filter((d) => /^A?LVE$/i.test(d.code || '')).length;
  return { nightStops, adtyShort, adtyLong, positioning, cpDays, base };
}
