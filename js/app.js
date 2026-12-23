// Carnet de vol — application (PWA, hors ligne, données stockées sur le téléphone).
import { db, hooks, requestPersistence } from './db.js';
import { loadAirportsText, airport } from './airports.js';
import { sunElevation } from './sun.js';
import * as EFB from './efb.js';
import * as TRIP from './trip.js';
import { setFleet, fleetList, fleetLookup, typeInfo, canonType, prettyReg, TYPES } from './types.js';
import { finalize, isPast, functionTimes, engineTimes, dedupKey } from './flight.js';
import { parseLogbookCsv, matchLogbook } from './logbook.js';
import { widoEvents, wflyInRoster, wflyFromChange } from './monthlog.js';
import { parseLegacy, csvToRows } from './legacy.js';
import { parseRoster, pdfToItems, isSimCode } from './roster.js';
import * as ST from './stats.js';
import { RANKS, RANK_LABEL, REGIMES, BAND_LABEL, computePayslip, autoCounts, regimeFor, gcNm, band, sectorRates, setRateVersions, rateVersions, versionFor } from './pay.js';
import { parsePayslip, compareSlip, proposeAdjustments, applyRateChanges } from './payslip.js';
import { buildSlip, payslipPdf } from './slippdf.js';
import { DEFAULT_I3, DEFAULT_J2, I3_SECTORS, maxFdp, localMinutes, hm, DISCRETION_MAX, POST_FLIGHT } from './ftl.js';
import {
  fmtHM, fmtHMBig, fmtDate, fmtDateShort, isoDate, isoClock, escapeHtml as h, uid, DAY,
  parseClock, parseDuration, nameKey, normName, titleCase, pad2,
} from './util.js';

export const APP_VERSION = '66';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const S = {
  flights: [],
  duties: [],
  expenses: [],
  expYear: null,
  settings: { fyStart: 1, currency: 'EUR', selfName: '', selfId: '', base: '', easaLines: 14, aptCode: 'IATA', theme: 'auto', window: 28, customDays: 60 },
  prior: null, // previous experience brought forward
  tab: 'home',
  flightsQuery: '',
  flightsShown: 150,
  easaPage: null,
  statsTab: 'records',
  pilotQuery: '',
  regQuery: '',
};

// ---------------------------------------------------------------- boot
async function boot() {
  const [apt, fleet] = await Promise.all([
    fetch('data/airports.csv').then((r) => r.text()),
    fetch('data/fleet.json').then((r) => r.json()),
  ]);
  loadAirportsText(apt);
  setFleet(fleet);
  S.flights = await db.all('flights');
  S.duties = await db.all('duties');
  S.expenses = await db.all('expenses');
  S.settings = { ...S.settings, ...(await db.getMeta('settings', {})) };
  S.prior = await db.getMeta('prior', null);
  S.payExtras = await db.getMeta('payExtras', {});
  S.payslips = await db.getMeta('payslips', {});
  S.ftlTable = await db.getMeta('ftlTable', null);
  S.rateVersions = await db.getMeta('rateVersions', null);
  S.sncLog = await db.getMeta('sncLog', {});
  S.wflyLog = await db.getMeta('wflyLog', {});
  S.lastBackup = await db.getMeta('lastBackup', 0);
  S.changesSinceBackup = await db.getMeta('changesSinceBackup', 0);
  hooks.onChange = onDataChange;
  setRateVersions(S.rateVersions);
  const extraFleet = await db.getMeta('fleetExtra', {});
  setFleet({ ...fleet, ...extraFleet });
  if (!S.settings.themeV2) { if (!S.settings.theme || S.settings.theme === 'auto') S.settings.theme = 'time'; S.settings.themeV2 = 1; await saveSettings(); }
  applyTheme();
  setInterval(applyTheme, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) applyTheme(); });
  sortFlights();
  $$('#tabbar button').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab)));
  go(location.hash.slice(1) || 'home');
  importSharedFiles();
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
    // a new version took over: reload once to use it
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !sessionStorage.getItem('reloaded')) { sessionStorage.setItem('reloaded', '1'); location.reload(); }
    });
  }
  requestPersistence();
  setTimeout(() => syncCheck(false), 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncCheck(false); });
  setInterval(() => { if (S.tab === 'home') render(); }, 60000);
}

/** 'time' theme: dark between sunset and sunrise at the base airport (or 20:00-07:00 phone time if no base). */
function isNightNow() {
  const a = S.settings.base && airport(S.settings.base);
  if (a && a.lat != null) return sunElevation(Date.now(), a.lat, a.lon) < -0.833;
  const hr = new Date().getHours();
  return hr >= 20 || hr < 7;
}
function applyTheme() {
  const t = S.settings.theme;
  const eff = t === 'time' ? (isNightNow() ? 'dark' : 'light') : t;
  if (eff === 'light' || eff === 'dark') document.documentElement.dataset.theme = eff;
  else delete document.documentElement.dataset.theme;
}

function sortFlights() {
  S.flights.sort((a, b) => (a.off || 0) - (b.off || 0));
}

async function saveSettings() {
  await db.setMeta('settings', S.settings);
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('on'), ms);
}

function go(tab) {
  S.tab = tab;
  history.replaceState(null, '', '#' + tab);
  $$('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  render();
  window.scrollTo(0, 0);
}

function render() {
  const v = $('#view');
  $('#topActions').innerHTML = '';
  ({ home: viewHome, flights: viewFlights, easa: viewEasa, stats: viewStats, more: viewMore, expenses: viewPay, pay: viewPay, ftl: viewTools, efb: viewTools }[S.tab] || viewHome)(v);
  if (S.tab === 'home' || !S.tab) showSyncAlert();
}

const now = () => Date.now();
const done = () => S.flights.filter((f) => isPast(f));
const aptCode = (c) => {
  if (S.settings.aptCode !== 'ICAO') return c || '';
  const a = airport(c);
  return a ? a.icao : c || '';
};
const typeName = (f) => typeInfo(f.type).name;
const tzName = (iata) => { const a = airport(iata); return a && a.tz ? a.tz : null; };
function fmtLocal(ms, tz) {
  try {
    return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: tz || undefined }).format(new Date(ms));
  } catch (e) { return ''; }
}
function fmtDay(ms, tz) {
  try {
    return new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz || 'UTC' }).format(new Date(ms));
  } catch (e) { return isoDate(new Date(ms)); }
}
function until(ms) {
  const d = ms - now();
  if (d <= 0) return 'maintenant';
  const days = Math.floor(d / DAY), hrs = Math.floor((d % DAY) / 3600000), min = Math.floor((d % 3600000) / 60000);
  if (days > 0) return `dans ${days} j ${hrs} h`;
  if (hrs > 0) return `dans ${hrs} h ${pad2(min)}`;
  return `dans ${min} min`;
}

// ---------------------------------------------------------------- HOME
function viewHome(v) {
  const fl = S.flights;
  if (!fl.length && !S.duties.length) {
    v.innerHTML = `
      <div class="card">
        <h3>Bienvenue 👋</h3>
        <p class="muted">Votre carnet est vide. Restaurez une sauvegarde (fichier .json), ou commencez par importer votre carnet existant (CSV ou Excel exporté depuis Numbers), puis votre roster PDF.</p>
        <div class="grid2">
          <label class="btn primary">⬆ Restaurer une sauvegarde<input type="file" id="homeRestore" hidden></label>
          <button class="btn" id="goImport">Importer un carnet / roster</button>
        </div>
      </div>`;
    $('#goImport').onclick = () => go('more');
    $('#homeRestore').onchange = (e) => restoreJson(e.target.files[0]);
    return;
  }
  const t = now();
  const base = S.settings.base;
  const baseTz = base ? tzName(base) : null;
  // next duty
  const upcoming = S.duties.filter((d) => (d.code === 'FLT' || isSimCode(d.code)) && d.start && (d.end || d.start) > t).sort((a, b) => a.start - b.start);
  const cur = upcoming.find((d) => d.start <= t);
  const next = upcoming.find((d) => d.start > t);
  const dutyCard = (d, label) => {
    if (!d) return '';
    const fls = S.flights.filter((f) => f.off >= d.start - 3 * 3600000 && f.off <= (d.end || d.start + 14 * 3600000) && f.source === 'roster');
    const tzB = baseTz || undefined;
    const lt = (ms, tz) => fmtLocal(ms, tz || tzB);
    const ltDay = (ms) => { try { return new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: tzB }).format(new Date(ms)); } catch (e) { return fmtDay(ms, 'UTC'); } };
    return `<div class="card">
      <h2>${label}</h2>
      <div class="spread"><div>
        <div class="big">${lt(d.start)} <span class="small muted">LT${base ? ' ' + h(base) : ''}</span></div>
        <div style="font-size:18px;font-weight:600" class="num">${isoClock(new Date(d.start))} <span class="small muted">UTC</span></div>
        <div class="small">${h(ltDay(d.start))}${!tzB ? '' : ` · ${fmtLocal(d.start)} heure du téléphone`}</div>
      </div><div style="text-align:right"><span class="badge ${d.code === 'FLT' ? 'ok' : ''}">${h(d.code === 'FLT' ? 'VOL' : 'SIMU ' + d.code)}</span><div class="small muted" style="margin-top:4px">${d.start > now() ? until(d.start) : d.end && d.end < now() ? 'terminé' : 'en cours'}</div></div></div>
      ${fls.length ? `<div class="scrollx" style="margin-top:8px"><table class="t"><tr><th>Vol</th><th>Départ LT / UTC</th><th>Arrivée LT / UTC</th></tr>${fls.map((f) => `<tr><td>${h(f.flightNo)} ${h(f.dep)}→${h(f.arr)}</td><td><b>${lt(f.off, tzName(f.dep))}</b> / ${isoClock(new Date(f.off))}</td><td><b>${lt(f.on, tzName(f.arr))}</b> / ${isoClock(new Date(f.on))}</td></tr>`).join('')}</table></div>` : ''}
      ${d.end ? `<div class="small muted" style="margin-top:6px">Fin de service prévue ${lt(d.end)} LT · ${isoClock(new Date(d.end))} UTC</div>` : ''}
      ${d.code === 'FLT' ? fdpHtml(d) : ''}
      ${d.code === 'FLT' ? '<button class="btn block" data-wx style="margin-top:8px">🌦 Météo et NOTAM de ce duty</button>' : ''}
    </div>`;
  };
  let dutyHtml = '';
  const lastDone = S.duties.filter((d) => d.code === 'FLT' && d.start && (d.end || d.start) <= t && (d.end || d.start) > t - 20 * 3600000).sort((a, b) => b.start - a.start)[0];
  if (lastDone && !cur) dutyHtml += dutyCard(lastDone, 'Duty du jour (terminé)');
  if (cur) dutyHtml += dutyCard(cur, 'En service');
  if (next) dutyHtml += dutyCard(next, 'Prochain duty');
  if (!cur && !next) dutyHtml = `<div class="card"><h2>Prochain duty</h2><div class="muted">Aucun vol ni simulateur à venir. Importez votre prochain roster (onglet Plus).</div></div>`;

  // window totals
  const w = S.settings.window === 'custom' ? +S.settings.customDays || 30 : S.settings.window;
  const wf = ST.windowFlights(fl, w, t);
  const wt = ST.totals(wf);
  const winHtml = `<div class="card">
    <div class="spread" style="margin-bottom:10px"><h2 style="margin:0">Heures des ${w} derniers jours</h2></div>
    <div class="seg" id="winSeg">${[28, 90, 365].map((d) => `<button data-w="${d}" class="${S.settings.window === d ? 'on' : ''}">${d} j</button>`).join('')}<button data-w="custom" class="${S.settings.window === 'custom' ? 'on' : ''}">Autre</button></div>
    ${S.settings.window === 'custom' ? `<div class="row" style="margin-top:8px"><input id="customDays" type="number" min="1" max="3650" value="${S.settings.customDays}" style="width:110px"> <span class="muted">jours</span></div>` : ''}
    <div class="grid3" style="margin-top:12px">
      <div class="kpi"><div class="v">${fmtHM(wt.block)}</div><div class="l">Block</div></div>
      <div class="kpi"><div class="v">${fmtHM(wt.night)}</div><div class="l">dont nuit</div></div>
      <div class="kpi"><div class="v">${wt.n}</div><div class="l">Étapes</div></div>
      <div class="kpi"><div class="v">${fmtHM(wt.pic)}</div><div class="l">PIC</div></div>
      <div class="kpi"><div class="v">${fmtHM(wt.cop)}</div><div class="l">Copilote</div></div>
      <div class="kpi"><div class="v">${wt.toDay + wt.toNight}/${wt.ldgDay + wt.ldgNight}</div><div class="l">Déc./Att.</div></div>
    </div></div>`;

  // FTL limits
  const ftl = ST.ftlStatus(fl, t);
  const ftlHtml = `<div class="card"><h2>Limites de temps de vol (ORO.FTL.210)</h2>
    ${ftl.map((x) => {
      const p = Math.min(100, (x.used / x.limit) * 100);
      const cls = p >= 95 ? 'bad' : p >= 80 ? 'warn' : '';
      return `<div style="margin-bottom:10px"><div class="spread small"><span>${x.label}</span><span class="num"><b>${fmtHM(x.used)}</b> / ${x.limit / 60} h</span></div><div class="bar ${cls}"><i style="width:${p}%"></i></div></div>`;
    }).join('')}</div>`;

  // recency
  const rc = ST.recency(fl, t);
  const recHtml = `<div class="card"><h2>Expérience récente (90 j)</h2>
    <div class="spread"><div class="small">${rc.to} décollage(s) · ${rc.ldg} atterrissage(s) sur 90 jours${rc.expires ? `<br><span class="muted">Valable jusqu'au ${fmtDate(isoDate(new Date(rc.expires)))}</span>` : ''}</div>
    <span class="badge ${rc.ok ? 'ok' : 'p'}">${rc.ok ? 'OK' : 'À vérifier'}</span></div>
    <div class="small muted" style="margin-top:6px">Basé sur les cases Décollage / Atterrissage cochées dans vos vols.</div></div>`;

  // to complete
  const todo = fl.filter((f) => f.kind === 'flight' && isPast(f, t) && (f.planned || !f.reg));
  const todoHtml = todo.length ? `<div class="card"><h2>Vols à compléter (${todo.length})</h2>
    <div class="small muted" style="margin-bottom:6px">Vols du roster passés : ajoutez l'immatriculation, les heures réelles, décollage/atterrissage.</div>
    <ul class="list">${todo.slice(-8).reverse().map(flightLi).join('')}</ul>
    ${todo.length > 1 ? `<button class="btn block" id="bulk">Compléter en série</button>` : ''}</div>` : '';

  // grand totals
  const all = ST.addTotals(ST.totals(done()), S.prior || {});
  const totHtml = `<div class="card"><h2>Totaux${S.prior ? ' (avec heures antérieures)' : ''}</h2>
    <div class="grid3">
      <div class="kpi"><div class="v">${fmtHMBig(all.block)}</div><div class="l">Total</div></div>
      <div class="kpi"><div class="v">${fmtHMBig(all.pic)}</div><div class="l">PIC</div></div>
      <div class="kpi"><div class="v">${fmtHMBig(all.cop)}</div><div class="l">Copilote</div></div>
      <div class="kpi"><div class="v">${fmtHMBig(all.night)}</div><div class="l">Nuit</div></div>
      <div class="kpi"><div class="v">${fmtHMBig(all.mp)}</div><div class="l">Multi-pilote</div></div>
      <div class="kpi"><div class="v">${fmtHMBig(all.sim)}</div><div class="l">Simulateur</div></div>
    </div></div>`;

  v.innerHTML = backupBannerHtml() + (S.settings.rank ? '' : profileCardHtml()) + dutyHtml + todoHtml + winHtml + ftlHtml + recHtml + totHtml + (S.settings.rank ? profileCardHtml() : '');
  bindProfileCard();
  if ($('#bkNow')) $('#bkNow').onclick = shareBackup;
  $$('[data-wx]').forEach((b) => b.onclick = () => { S.toolsSub = 'wx'; try { localStorage.setItem('toolsSub', 'wx'); } catch (e) { /* */ } go('ftl'); });
  $$('#winSeg button').forEach((b) => b.onclick = async () => {
    S.settings.window = b.dataset.w === 'custom' ? 'custom' : +b.dataset.w;
    await saveSettings(); render();
  });
  const cd = $('#customDays');
  if (cd) cd.onchange = async () => { S.settings.customDays = Math.max(1, +cd.value || 30); await saveSettings(); render(); };
  bindFlightLis(v);
  const bulk = $('#bulk');
  if (bulk) bulk.onclick = () => bulkComplete(todo.map((f) => f.id));
}

const MON = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];
const monAbbr = (d) => MON[+d.slice(5, 7) - 1] + ' ' + d.slice(2, 4);
/** Who did the take-off / landing: 'SELF', a colleague's name, 'OTHER' or '' (not recorded). */
function pfValue(f, kind) {
  const by = kind === 'to' ? f.toBy : f.ldgBy;
  if (by) return by;
  return (kind === 'to' ? f.tkoff : f.ldg) ? 'SELF' : '';
}
function pfSelect(id, f, kind) {
  const cur = pfValue(f, kind);
  const names = [...new Set([...(f.crew || []).map((c) => titleCase(c.name)), ...(f.picName && f.picName !== 'SELF' ? [titleCase(f.picName)] : [])])];
  if (cur && !['SELF', 'OTHER', ''].includes(cur) && !names.includes(cur)) names.push(cur);
  const opt = (v, l) => `<option value="${h(v)}" ${cur === v ? 'selected' : ''}>${h(l)}</option>`;
  return `<select id="${id}">${opt('', '—')}${opt('SELF', 'Moi')}${names.map((n) => opt(n, n)).join('')}${opt('OTHER', 'Autre pilote')}</select>`;
}
/** Checkbox "c'est moi" (unchecked = the colleague did it). */
function pfField(prefix, f, kind, label) {
  return `<label class="check"><input type="checkbox" id="${prefix}Me" ${pfValue(f, kind) === 'SELF' ? 'checked' : ''}> ✈ ${label} : c'est moi</label>`;
}
function bindPf() {}
const pfRead = (prefix) => ($('#' + prefix + 'Me').checked ? 'SELF' : '');
const pfShort = (v) => (v === 'SELF' ? '' : v === 'OTHER' ? 'autre' : v.split(' ')[0]);

/** Names of the other pilots on the flight (PIC excluded when already in column 8). */
function otherPilots(f) {
  return (f.crew || []).filter((c) => !(f.picName && f.picName !== 'SELF' && nameKey(c.name) === nameKey(f.picName)))
    .map((c) => titleCase(c.name) + (c.role ? ` (${c.role})` : '')).join(', ');
}
function flightLi(f) {
  if (f.kind === 'sim') {
    return `<li><div class="fl" data-id="${f.id}"><div class="d"><b>${f.date.slice(8)}</b>${monAbbr(f.date)}</div>
      <div><div class="r">Simulateur ${h(f.simType || '')}</div><div class="s">${h(f.remarks || '')}</div></div><div class="t">${fmtHM(f.simMin)}</div></div></li>`;
  }
  const badges = [];
  if (f.night) badges.push(`<span class="badge n" title="nuit">☾ ${fmtHM(f.night)}</span>`);
  if (pfValue(f, 'to') === 'SELF') badges.push('<span class="badge">T/O</span>');
  if (pfValue(f, 'ldg') === 'SELF') badges.push('<span class="badge">LDG</span>');
  if (f.planned) badges.push('<span class="badge p">prévu</span>');
  if (f.training) badges.push('<span class="badge">TRG</span>');
  const bd = band(gcNm(f.dep, f.arr));
  if (bd && f.date >= '2018') badges.push(`<span class="badge" title="sector pay">${bd} ${Math.round(sectorRates(S.settings.rank || 'CPT', f.date.slice(0, 7))[bd])}€</span>`);
  return `<li><div class="fl" data-id="${f.id}">
    <div class="d"><b>${f.date.slice(8)}</b>${monAbbr(f.date)}</div>
    <div><div class="r">${h(f.dep)} → ${h(f.arr)} <span class="muted small">${h(f.flightNo || '')}</span></div>
      <div class="s">${isoClock(new Date(f.off))}–${isoClock(new Date(f.on))} · ${h(f.reg || '—')} · ${h(typeName(f))} · ${f.role === 'PIC' ? 'PIC' : f.role === 'COP' ? 'F/O' : h(f.role)}${badges.join('')}</div>${otherPilots(f) ? `<div class="s">👥 ${h(otherPilots(f))}</div>` : ''}</div>
    <div class="t">${fmtHM(f.block)}</div></div></li>`;
}
function bindFlightLis(root) {
  $$('.fl[data-id]', root).forEach((el) => el.onclick = () => editFlight(el.dataset.id));
}

// ---------------------------------------------------------------- FLIGHTS
function matchFlight(f, q) {
  if (!q) return true;
  const hay = [f.date, fmtDate(f.date), f.dep, f.arr, f.flightNo, f.reg, typeName(f), f.picName, f.remarks, f.simType,
    ...(f.crew || []).map((c) => c.name)].join(' ').toUpperCase();
  const strip = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const H = strip(hay);
  return strip(q).split(/\s+/).filter(Boolean).every((w) => H.includes(w));
}

function viewFlights(v) {
  $('#topActions').innerHTML = '';
  const q = S.flightsQuery;
  const list = S.flights.filter((f) => matchFlight(f, q)).reverse();
  const shown = list.slice(0, S.flightsShown);
  let html = `<div class="search"><input id="q" type="search" placeholder="Rechercher : date, aéroport, vol, immat, pilote…" value="${h(q)}"></div>
    <div class="small muted" style="margin:-2px 2px 6px">${list.length} entrée(s) · ${fmtHM(list.reduce((s, f) => s + (f.block || 0), 0))} block</div>`;
  let month = '';
  html += '<ul class="list card" style="padding:0 12px">';
  for (const f of shown) {
    const m = f.date.slice(0, 7);
    if (m !== month) {
      month = m;
      const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1, 1));
      html += `<li class="month">${d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</li>`;
    }
    html += flightLi(f);
  }
  html += '</ul>';
  if (!list.length) html += '<div class="empty">Aucun vol.</div>';
  if (list.length > shown.length) html += `<button class="btn block" id="more">Afficher plus (${list.length - shown.length} restants)</button>`;
  html += '<button class="fab" id="add" aria-label="Ajouter un vol">+</button>';
  v.innerHTML = html;
  const qi = $('#q');
  qi.oninput = () => {
    S.flightsQuery = qi.value; S.flightsShown = 150;
    clearTimeout(qi._t); qi._t = setTimeout(() => { render(); const n = $('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250);
  };
  bindFlightLis(v);
  const more = $('#more');
  if (more) more.onclick = () => { S.flightsShown += 300; render(); };
  $('#add').onclick = () => addMenu();
}

function addMenu() {
  openDlg('Ajouter', `<div class="dlg-b"><div class="grid2">
    <button class="btn primary" id="aF">✈ Vol</button><button class="btn" id="aS">🖥 Séance simulateur</button></div></div>`, '');
  $('#aF').onclick = () => { closeDlg(); editFlight(null); };
  $('#aS').onclick = () => { closeDlg(); editFlight(null, 'sim'); };
}

// ---------------------------------------------------------------- DIALOG
function openDlg(title, body, foot) {
  const d = $('#dlg');
  d.innerHTML = `<div class="dlg-h"><h3>${h(title)}</h3><button class="x" id="dlgX" aria-label="Fermer">×</button></div>${body}${foot ? `<div class="dlg-f">${foot}</div>` : ''}`;
  $('#dlgX').onclick = closeDlg;
  if (!d.open) d.showModal();
  return d;
}
function closeDlg() { const d = $('#dlg'); if (d.open) d.close(); }

/** Registrations flown recently, most recent first (no duplicates). */
function recentRegs(limit = 40) {
  const seen = new Map();
  for (let i = S.flights.length - 1; i >= 0 && seen.size < limit; i--) {
    const f = S.flights[i];
    if (f.kind === 'flight' && f.reg && !seen.has(f.reg)) seen.set(f.reg, f);
  }
  return [...seen.values()];
}
function regDatalist() {
  const opts = new Map();
  for (const f of recentRegs()) opts.set(f.reg, `${typeInfo(f.type).name} · volé le ${fmtDateShort(f.date)}`);
  for (const f of fleetList()) if (!opts.has(f.reg)) opts.set(f.reg, typeInfo(f.type).name);
  for (const r of new Set(S.flights.map((f) => f.reg).filter(Boolean))) if (!opts.has(r)) opts.set(r, '');
  return `<datalist id="regs">${[...opts].map(([r, t]) => `<option value="${h(r)}">${h(t)}</option>`).join('')}</datalist>`;
}

/** Previous leg of the same duty (arrives where this one leaves, same day, within 12 h). */
function prevLeg(f) {
  let best = null;
  for (const x of S.flights) {
    if (x.kind !== 'flight' || x.id === f.id || !x.on || !f.off) continue;
    if (x.on <= f.off && f.off - x.on < 12 * 3600000 && x.arr === f.dep && (!best || x.on > best.on)) best = x;
  }
  return best;
}
/** Following legs of the same duty chain (each departs where the previous arrived, within 12 h). */
function nextLegs(f) {
  const out = [];
  let cur = f;
  for (;;) {
    let nx = null;
    for (const x of S.flights) {
      if (x.kind !== 'flight' || x.id === cur.id || out.includes(x) || x === f || !x.off) continue;
      if (x.off >= cur.on && x.off - cur.on < 12 * 3600000 && x.dep === cur.arr && (!nx || x.off < nx.off)) nx = x;
    }
    if (!nx) return out;
    out.push(nx);
    cur = nx;
  }
}
/** Copy a registration to the following legs that have none (or still had the old one). */
async function propagateReg(g, oldReg) {
  const changed = [];
  for (const x of nextLegs(g)) {
    if (x.reg && x.reg !== oldReg) break; // swap already entered on that leg: stop there
    if (x.reg === g.reg) continue;
    const y = { ...x, reg: g.reg, type: g.type || x.type };
    finalize(y);
    changed.push(y);
  }
  if (changed.length) {
    await db.putMany('flights', changed);
    for (const y of changed) S.flights[S.flights.findIndex((z) => z.id === y.id)] = y;
  }
  return changed.length;
}

function crewToText(crew) {
  return (crew || []).map((c) => `${c.name}${c.role ? ' (' + c.role + ')' : ''}`).join('; ');
}
function textToCrew(s) {
  return String(s || '').split(/[;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^(.*?)\s*\(([A-Z]{2,4})\)$/);
    return m ? { name: m[1].trim(), role: m[2], id: '' } : { name: x, role: '', id: '' };
  });
}

function editFlight(id, kind = 'flight') {
  const orig = id ? S.flights.find((x) => x.id === id) : null;
  const f = orig ? structuredClone(orig) : {
    id: uid(), kind, off: null, on: null, dep: S.settings.base || '', arr: '', flightNo: '', reg: '', type: '',
    role: 'PIC', picName: 'SELF', crew: [], tkoff: false, ldg: false, training: false, ifr: true,
    nightManual: null, remarks: '', source: 'manual', planned: false, simType: '', simMin: 0,
  };
  const date = f.off ? isoDate(new Date(f.off)) : isoDate(new Date());
  if (f.kind === 'sim') {
    openDlg(orig ? 'Séance simulateur' : 'Nouvelle séance simulateur', `<div class="dlg-b">
      <div class="grid2"><label class="f">Date<input type="date" id="fDate" value="${date}"></label>
      <label class="f">Début (UTC)<input type="time" id="fOff" value="${f.off ? isoClock(new Date(f.off)) : ''}"></label></div>
      <div class="grid2"><label class="f">Type / centre FSTD<input id="fSimType" value="${h(f.simType || '')}"></label>
      <label class="f">Durée (h:mm)<input id="fSimMin" value="${fmtHM(f.simMin)}" inputmode="numeric"></label></div>
      <label class="f">Remarques<textarea id="fRem" rows="2">${h(f.remarks || '')}</textarea></label></div>`,
    `${orig ? '<button class="btn danger" id="fDel">Supprimer</button>' : ''}<button class="btn primary" id="fSave">Enregistrer</button>`);
    $('#fSave').onclick = async () => {
      const t = parseClock($('#fOff').value) || { h: 0, m: 0 };
      const [y, mo, d] = $('#fDate').value.split('-').map(Number);
      f.off = Date.UTC(y, mo - 1, d, t.h, t.m);
      f.simMin = parseDuration($('#fSimMin').value) || 0;
      f.on = f.off + f.simMin * 60000;
      f.simType = $('#fSimType').value.trim();
      f.remarks = $('#fRem').value.trim();
      await saveFlight(f);
    };
    if (orig) $('#fDel').onclick = () => deleteFlight(f.id);
    return;
  }
  const typeOpts = Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${canonType(f.type) === k ? 'selected' : ''}>${t.name} (${k})</option>`).join('')
    + (f.type && !TYPES[canonType(f.type)] ? `<option value="${h(f.type)}" selected>${h(f.type)}</option>` : '');
  openDlg(orig ? `Vol ${f.flightNo || ''} ${f.dep}→${f.arr}` : 'Nouveau vol', `<div class="dlg-b">
    ${f.planned ? '<div class="warnbox" style="margin-bottom:10px">Vol importé du roster : heures prévues. Corrigez avec les heures réelles (OFF/ON block).</div>' : ''}
    <div class="grid2"><label class="f">Date (UTC)<input type="date" id="fDate" value="${date}"></label>
      <label class="f">N° de vol<input id="fNo" value="${h(f.flightNo || '')}" autocapitalize="characters"></label></div>
    <div class="grid2"><label class="f">Départ<input id="fDep" value="${h(f.dep || '')}" autocapitalize="characters" maxlength="4"></label>
      <label class="f">Arrivée<input id="fArr" value="${h(f.arr || '')}" autocapitalize="characters" maxlength="4"></label></div>
    <div class="grid2"><label class="f">Off block (UTC)<input type="time" id="fOff" value="${f.off ? isoClock(new Date(f.off)) : ''}"></label>
      <label class="f">On block (UTC)<input type="time" id="fOn" value="${f.on ? isoClock(new Date(f.on)) : ''}"></label></div>
    <div class="grid2"><label class="f">Immatriculation${!f.reg && prevLeg(f) && prevLeg(f).reg ? ' <span class="muted">(reprise du vol aller, modifiable)</span>' : ''}<input id="fReg" list="regs" value="${h(f.reg || (prevLeg(f) && prevLeg(f).reg) || '')}" autocapitalize="characters"></label>
      <label class="f">Type<select id="fType"><option value=""></option>${typeOpts}</select></label></div>
    ${regDatalist()}
    <div class="grid2">
      <div>${pfField('fTo', f, 'to', 'Décollage')}</div>
      <div>${pfField('fLdg', f, 'ldg', 'Atterrissage')}</div>
    </div>
    <div class="small muted" id="fCalc" style="margin:8px 2px"></div>
    <div class="grid2"><label class="f">Fonction<select id="fRole">
        ${[['PIC', 'PIC (commandant)'], ['COP', 'Copilote'], ['PICUS', 'PICUS'], ['DUAL', 'Double commande'], ['INS', 'Instructeur']].map(([k, l]) => `<option value="${k}" ${f.role === k ? 'selected' : ''}>${l}</option>`).join('')}
      </select></label>
      <label class="f">Nom du PIC<input id="fPic" value="${h(f.picName || '')}"></label></div>
    <label class="f">Pilotes (séparés par ; — ex. « Cohen Steven (FO) »)<textarea id="fCrew" rows="2">${h(crewToText(f.crew))}</textarea></label>
    ${!(f.crew || []).length && f.date >= '2018' ? `<div class="small muted" style="margin:-4px 2px 8px">Aucun pilote enregistré pour ce vol : importez le roster de ${h(f.date.slice(5, 7) + '/' + f.date.slice(0, 4))} (Plus › Roster PDF) pour le compléter.</div>` : ''}
    <div class="grid2"><label class="f">Nuit (h:mm) — vide = calcul auto<input id="fNight" value="${f.nightManual != null && f.nightManual !== '' ? fmtHM(f.nightManual) : ''}" placeholder="auto"></label>
      <div><label class="check" style="margin-top:17px"><input type="checkbox" id="fIfr" ${f.ifr ? 'checked' : ''}> IFR</label></div></div>
    <div class="grid2"><label class="check"><input type="checkbox" id="fTrg" ${f.training ? 'checked' : ''}> Training</label>
      <label class="check"><input type="checkbox" id="fPlan" ${f.planned ? 'checked' : ''}> Prévu (non confirmé)</label></div>
    <label class="f" style="margin-top:8px">Remarques<textarea id="fRem" rows="2">${h(f.remarks || '')}</textarea></label>
  </div>`, `${orig ? '<button class="btn danger" id="fDel">Supprimer</button>' : ''}<button class="btn primary" id="fSave">Enregistrer</button>`);

  const read = () => {
    const [y, mo, d] = ($('#fDate').value || date).split('-').map(Number);
    const a = parseClock($('#fOff').value), b = parseClock($('#fOn').value);
    const g = structuredClone(f);
    g.flightNo = $('#fNo').value.trim().toUpperCase();
    g.dep = $('#fDep').value.trim().toUpperCase();
    g.arr = $('#fArr').value.trim().toUpperCase();
    g.off = a ? Date.UTC(y, mo - 1, d, a.h, a.m) : Date.UTC(y, mo - 1, d, 12, 0);
    g.on = b ? Date.UTC(y, mo - 1, d, b.h, b.m) : g.off;
    if (g.on < g.off) g.on += DAY;
    g.reg = prettyReg($('#fReg').value.trim());
    g.type = $('#fType').value;
    g.toBy = pfRead('fTo'); g.tkoff = g.toBy === 'SELF';
    g.ldgBy = pfRead('fLdg'); g.ldg = g.ldgBy === 'SELF';
    g.role = $('#fRole').value;
    g.picName = $('#fPic').value.trim() || (g.role === 'PIC' ? 'SELF' : '');
    g.crew = textToCrew($('#fCrew').value);
    const nm = $('#fNight').value.trim();
    g.nightManual = nm ? parseDuration(nm) : null;
    g.ifr = $('#fIfr').checked;
    g.training = $('#fTrg').checked;
    g.planned = $('#fPlan').checked;
    g.remarks = $('#fRem').value.trim();
    return finalize(g);
  };
  const calc = () => {
    const g = read();
    const ad = airport(g.dep), aa = airport(g.arr);
    const nmv = gcNm(g.dep, g.arr), bd = band(nmv);
    $('#fCalc').innerHTML = (bd ? `Sector pay <b>${fmtMoney(sectorRates(S.settings.rank || 'CPT', (g.date || '').slice(0, 7))[bd], 'EUR')}</b> (${bd}, ${Math.round(nmv)} NM) · ` : '') + `Block <b>${fmtHM(g.block)}</b> · Nuit <b>${fmtHM(g.night)}</b> · Jour ${fmtHM(g.block - g.night)}`
      + (g.tkoff ? ` · Déc. ${g.toNight ? 'nuit' : 'jour'}` : '') + (g.ldg ? ` · Att. ${g.ldgNight ? 'nuit' : 'jour'}` : '')
      + ((g.dep && !ad) || (g.arr && !aa) ? ' · <span style="color:var(--bad)">aéroport inconnu</span>' : '');
  };
  if (!f.reg && $('#fReg').value) { const fl0 = fleetLookup($('#fReg').value); if (fl0) $('#fType').value = fl0.type; else { const pl = prevLeg(f); if (pl && pl.type) $('#fType').value = pl.type; } }
  $('#fReg').addEventListener('change', () => {
    const fl = fleetLookup($('#fReg').value);
    if (fl) {
      $('#fType').value = fl.type;
      $('#fReg').value = fl.reg;
    }
  });
  $('#fRole').addEventListener('change', () => {
    if ($('#fRole').value === 'PIC' && !$('#fPic').value) $('#fPic').value = 'SELF';
    if ($('#fRole').value !== 'PIC' && $('#fPic').value === 'SELF') $('#fPic').value = '';
  });
  $$('#dlg input, #dlg select').forEach((el) => el.addEventListener('input', calc));
  bindPf('fTo'); bindPf('fLdg');
  calc();
  $('#fSave').onclick = async () => {
    const g = read();
    if (!g.dep || !g.arr) return toast('Départ et arrivée requis');
    if (f.planned && !$('#fPlan').checked) g.planned = false;
    // once the user edits a past roster flight, it is confirmed unless they keep "Prévu"
    const oldReg = orig ? orig.reg : '';
    await saveFlight(g);
    if (g.reg && g.reg !== oldReg) {
      const n = await propagateReg(g, oldReg);
      if (n) { toast(`Immatriculation ${g.reg} reportée sur ${n} vol(s) suivant(s) — modifiable en cas de swap`, 4000); render(); }
    }
  };
  if (orig) $('#fDel').onclick = () => deleteFlight(f.id);
}

async function saveFlight(f) {
  finalize(f);
  await db.put('flights', f);
  const i = S.flights.findIndex((x) => x.id === f.id);
  if (i >= 0) S.flights[i] = f; else S.flights.push(f);
  sortFlights();
  closeDlg();
  toast('Enregistré');
  render();
}

async function deleteFlight(id) {
  if (!confirm('Supprimer cette entrée ?')) return;
  await db.del('flights', id);
  S.flights = S.flights.filter((x) => x.id !== id);
  closeDlg();
  toast('Supprimé');
  render();
}

/** Quick completion of several roster flights: registration + T/O + LDG + actual times. */
function bulkComplete(ids) {
  let i = 0;
  const step = () => {
    if (i >= ids.length) { closeDlg(); render(); return; }
    const f = S.flights.find((x) => x.id === ids[i]);
    if (!f) { i++; return step(); }
    const pl = prevLeg(f);
    const prevReg = (pl && pl.reg) || (i > 0 ? (S.flights.find((x) => x.id === ids[i - 1]) || {}).reg : '');
    openDlg(`${i + 1}/${ids.length} · ${f.flightNo} ${f.dep}→${f.arr}`, `<div class="dlg-b">
      <div class="small muted" style="margin-bottom:8px">${fmtDate(f.date)} · prévu ${isoClock(new Date(f.off))}–${isoClock(new Date(f.on))} UTC</div>
      <div class="grid2"><label class="f">Off block réel<input type="time" id="bOff" value="${isoClock(new Date(f.off))}"></label>
      <label class="f">On block réel<input type="time" id="bOn" value="${isoClock(new Date(f.on))}"></label></div>
      <label class="f">Immatriculation<input id="bReg" list="regs" value="${h(f.reg || prevReg || '')}" autocapitalize="characters"></label>${regDatalist()}
      <div class="grid2"><div>${pfField('bTo', f, 'to', 'Décollage')}</div><div>${pfField('bLdg', f, 'ldg', 'Atterrissage')}</div></div></div>`,
    `<button class="btn" id="bSkip">Passer</button><button class="btn primary" id="bOk">Valider</button>`);
    $('#bSkip').onclick = () => { i++; step(); };
    bindPf('bTo'); bindPf('bLdg');
    $('#bOk').onclick = async () => {
      const a = parseClock($('#bOff').value), b = parseClock($('#bOn').value);
      const d0 = new Date(f.off);
      const g = structuredClone(f);
      if (a) g.off = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate(), a.h, a.m);
      if (b) { g.on = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate(), b.h, b.m); while (g.on < g.off) g.on += DAY; }
      const reg = $('#bReg').value.trim();
      g.reg = prettyReg(reg);
      const fl = fleetLookup(reg);
      if (fl) g.type = fl.type;
      g.toBy = pfRead('bTo'); g.tkoff = g.toBy === 'SELF'; g.ldgBy = pfRead('bLdg'); g.ldg = g.ldgBy === 'SELF'; g.planned = false;
      finalize(g);
      await db.put('flights', g);
      S.flights[S.flights.findIndex((x) => x.id === g.id)] = g;
      sortFlights();
      i++; step();
    };
  };
  step();
}

// ---------------------------------------------------------------- EASA LOGBOOK
function easaEntries() {
  return done().filter((f) => !f.planned || f.reg);
}
function easaPages() {
  const ent = easaEntries();
  const n = Math.max(5, +S.settings.easaLines || 14);
  const pages = [];
  for (let i = 0; i < ent.length; i += n) pages.push(ent.slice(i, i + n));
  return pages;
}
function easaTotals(list) {
  const t = ST.totals(list);
  return t;
}
function easaPageHtml(pages, p, cum) {
  const list = pages[p] || [];
  const tp = easaTotals(list);
  const prev = cum[p];
  const tot = ST.addTotals(prev, tp);
  const tm = (m) => (m ? fmtHM(m) : '');
  const rows = list.map((f) => {
    if (f.kind === 'sim') {
      return `<tr class="sim"><td>${fmtDateShort(f.date)}</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>
      <td>${fmtDateShort(f.date)}</td><td>${h(f.simType || 'FSTD')}</td><td>${fmtHM(f.simMin)}</td><td class="l">${h(f.remarks || '')}</td></tr>`;
    }
    const et = engineTimes(f), ft = functionTimes(f);
    const rem = [otherPilots(f), f.remarks].filter(Boolean).join(' · ');
    return `<tr><td>${fmtDateShort(f.date)}</td>
      <td>${h(aptCode(f.dep))}</td><td>${isoClock(new Date(f.off)).replace(':', '')}</td>
      <td>${h(aptCode(f.arr))}</td><td>${isoClock(new Date(f.on)).replace(':', '')}</td>
      <td class="l">${h(typeName(f))}</td><td class="l">${h(f.reg || '')}</td>
      <td>${tm(et.se)}</td><td>${tm(et.me)}</td><td>${tm(et.mp)}</td><td>${tm(f.block)}</td>
      <td class="l nm">${h(f.picName === 'SELF' ? 'SELF' : titleCase(f.picName || ''))}</td>
      <td>${f.ldgDay || ''}</td><td>${f.ldgNight || ''}</td>
      <td>${tm(f.night)}</td><td>${tm(f.ifr ? f.block : 0)}</td>
      <td>${tm(ft.pic)}</td><td>${tm(ft.cop)}</td><td>${tm(ft.dual)}</td><td>${tm(ft.ins)}</td>
      <td></td><td></td><td></td><td class="l rem">${h(rem)}</td></tr>`;
  }).join('');
  const blanks = Math.max(0, (+S.settings.easaLines || 14) - list.length);
  const blank = '<tr>' + '<td>&nbsp;</td>'.repeat(24) + '</tr>';
  const foot = (label, t) => `<tr><td colspan="7" class="l">${label}</td>
    <td>${tm(t.se)}</td><td>${tm(t.me)}</td><td>${tm(t.mp)}</td><td>${fmtHM(t.block)}</td><td></td>
    <td>${t.ldgDay || ''}</td><td>${t.ldgNight || ''}</td><td>${tm(t.night)}</td><td>${tm(t.ifr)}</td>
    <td>${tm(t.pic)}</td><td>${tm(t.cop)}</td><td>${tm(t.dual)}</td><td>${tm(t.ins)}</td>
    <td></td><td></td><td>${tm(t.sim)}</td><td></td></tr>`;
  return `<table class="easa">
    <thead>
      <tr><th rowspan="2">1<br>DATE<br>(dd/mm/yy)</th><th colspan="2">2<br>DEPARTURE</th><th colspan="2">3<br>ARRIVAL</th>
        <th colspan="2">4<br>AIRCRAFT</th><th colspan="2">5<br>SINGLE PILOT TIME</th><th rowspan="2">6<br>MULTI-<br>PILOT<br>TIME</th>
        <th rowspan="2">7<br>TOTAL<br>TIME OF<br>FLIGHT</th><th rowspan="2">8<br>NAME(S)<br>PIC</th><th colspan="2">9<br>LANDINGS</th>
        <th colspan="2">10<br>OPERATIONAL<br>CONDITION TIME</th><th colspan="4">11<br>PILOT FUNCTION TIME</th>
        <th colspan="3">12<br>FSTD SESSION</th><th rowspan="2">13<br>REMARKS AND<br>ENDORSEMENTS</th></tr>
      <tr><th>PLACE</th><th>TIME</th><th>PLACE</th><th>TIME</th><th>MAKE, MODEL,<br>VARIANT</th><th>REGISTRATION</th>
        <th>SE</th><th>ME</th><th>DAY</th><th>NIGHT</th><th>NIGHT</th><th>IFR</th><th>PILOT-IN-<br>COMMAND</th><th>CO-<br>PILOT</th><th>DUAL</th><th>INSTRUC-<br>TOR</th>
        <th>DATE</th><th>TYPE</th><th>TOTAL<br>TIME</th></tr>
    </thead>
    <tbody>${rows}${blank.repeat(blanks)}</tbody>
    <tfoot>${foot('TOTAL THIS PAGE', tp)}${foot('TOTAL FROM PREVIOUS PAGES', prev)}${foot('TOTAL TIME', tot)}</tfoot>
  </table>`;
}
function cumulative(pages) {
  const cum = [];
  let acc = ST.addTotals(ST.emptyTotals(), S.prior || {});
  for (let i = 0; i < pages.length; i++) {
    cum.push(acc);
    acc = ST.addTotals(acc, easaTotals(pages[i]));
  }
  cum.push(acc);
  return cum;
}

function viewEasa(v) {
  const pages = easaPages();
  if (!pages.length) { v.innerHTML = '<div class="empty">Aucun vol dans le carnet.</div>'; return; }
  if (S.easaPage == null || S.easaPage >= pages.length) S.easaPage = pages.length - 1;
  const p = S.easaPage;
  const cum = cumulative(pages);
  const first = pages[p][0], last = pages[p][pages[p].length - 1];
  $('#topActions').innerHTML = '<button id="pr">Imprimer / PDF</button>';
  v.innerHTML = `
    <div class="pager">
      <button class="btn" id="pPrev" ${p === 0 ? 'disabled' : ''}>‹</button>
      <div style="text-align:center"><b>Page ${p + 1}</b> / ${pages.length}<div class="small muted">${fmtDate(first.date)} – ${fmtDate(last.date)}</div></div>
      <button class="btn" id="pNext" ${p >= pages.length - 1 ? 'disabled' : ''}>›</button>
    </div>
    <div class="row" style="margin-bottom:8px"><input type="range" id="pRange" min="1" max="${pages.length}" value="${p + 1}" style="flex:1"><input type="date" id="pDate" style="width:150px" title="Aller à la date"></div>
    <div class="scrollx card" style="padding:0">${easaPageHtml(pages, p, cum)}</div>
    <div class="small muted">Format EASA (AMC1 FCL.050). Heures en UTC, temps en h:mm. ${S.prior ? 'Page 1 : report des heures antérieures inclus.' : ''} Faites défiler horizontalement.</div>`;
  $('#pPrev').onclick = () => { S.easaPage--; render(); };
  $('#pNext').onclick = () => { S.easaPage++; render(); };
  $('#pRange').onchange = (e) => { S.easaPage = +e.target.value - 1; render(); };
  $('#pDate').onchange = (e) => {
    const d = e.target.value;
    const idx = pages.findIndex((pg) => pg[pg.length - 1].date >= d);
    if (idx >= 0) { S.easaPage = idx; render(); }
  };
  $('#pr').onclick = () => printDialog(pages, cum);
}

function printDialog(pages, cum) {
  const years = [...new Set(pages.map((pg) => pg[0].date.slice(0, 4)))];
  openDlg('Imprimer / enregistrer en PDF', `<div class="dlg-b">
    <p class="small muted">Choisissez les pages, puis dans la fenêtre d'impression Android choisissez « Enregistrer au format PDF ». Format A4 paysage.</p>
    <div class="grid2"><label class="f">De la page<input type="number" id="prFrom" min="1" max="${pages.length}" value="${S.easaPage + 1}"></label>
    <label class="f">À la page<input type="number" id="prTo" min="1" max="${pages.length}" value="${S.easaPage + 1}"></label></div>
    <label class="f">…ou une année<select id="prYear"><option value="">—</option>${years.map((y) => `<option>${y}</option>`).join('')}</select></label>
    <label class="f">Nom du titulaire (en-tête)<input id="prName" value="${h(S.settings.selfName || '')}"></label></div>`,
  `<button class="btn primary" id="prGo">Imprimer</button>`);
  $('#prYear').onchange = (e) => {
    const y = e.target.value;
    if (!y) return;
    const a = pages.findIndex((pg) => pg[pg.length - 1].date.slice(0, 4) >= y);
    let b = pages.length - 1;
    for (let i = pages.length - 1; i >= 0; i--) if (pages[i][0].date.slice(0, 4) <= y) { b = i; break; }
    $('#prFrom').value = a + 1; $('#prTo').value = b + 1;
  };
  $('#prGo').onclick = () => {
    const a = Math.max(1, +$('#prFrom').value) - 1, b = Math.min(pages.length, +$('#prTo').value) - 1;
    if (b - a > 400 && !confirm(`${b - a + 1} pages — continuer ?`)) return;
    const name = $('#prName').value;
    let html = '';
    for (let i = a; i <= b; i++) {
      html += `<div class="pg"><div class="ph"><b>PILOT LOGBOOK — ${h(name)}</b><span>Page ${i + 1}</span></div>${easaPageHtml(pages, i, cum)}
        <div class="sig"><span>I certify that the entries in this log are true.</span><span>Pilot's signature: ______________________</span></div></div>`;
    }
    $('#print').innerHTML = html;
    closeDlg();
    setTimeout(() => window.print(), 100);
  };
}

// ---------------------------------------------------------------- STATS
function viewStats(v) {
  const tabs = [['records', 'Records'], ['types', 'Types'], ['regs', 'Immatriculations'], ['pilots', 'Pilotes'], ['years', 'Années']];
  let html = `<div class="seg" style="margin-bottom:12px">${tabs.map(([k, l]) => `<button data-s="${k}" class="${S.statsTab === k ? 'on' : ''}">${l}</button>`).join('')}</div><div id="sv"></div>`;
  v.innerHTML = html;
  $$('[data-s]').forEach((b) => b.onclick = () => { S.statsTab = b.dataset.s; render(); });
  const sv = $('#sv');
  const fl = done();
  if (S.statsTab === 'types') {
    const rows = ST.byType(fl);
    const tot = ST.totals(fl);
    sv.innerHTML = `<div class="card scrollx"><h2>Total par type d'avion</h2><table class="t">
      <tr><th>Type</th><th>Étapes</th><th>Block</th><th>PIC</th><th>Copilote</th><th>Nuit</th><th>Immat.</th><th>Période</th></tr>
      ${rows.map((r) => `<tr class="click" data-type="${h(r.name)}"><td><b>${h(r.name)}</b></td><td>${r.n}</td><td><b>${fmtHM(r.block)}</b></td><td>${fmtHM(r.pic)}</td><td>${fmtHM(r.cop)}</td><td>${fmtHM(r.night)}</td><td>${r.regs.size}</td><td>${r.first.slice(0, 4)}–${r.last.slice(0, 4)}</td></tr>`).join('')}
      <tr><td><b>Total</b></td><td><b>${tot.n}</b></td><td><b>${fmtHM(tot.block)}</b></td><td><b>${fmtHM(tot.pic)}</b></td><td><b>${fmtHM(tot.cop)}</b></td><td><b>${fmtHM(tot.night)}</b></td><td></td><td></td></tr>
      </table>${tot.sim ? `<div class="small muted" style="margin-top:8px">Simulateur : ${tot.simN} séances, ${fmtHM(tot.sim)}</div>` : ''}</div>`;
    $$('[data-type]', sv).forEach((tr) => tr.onclick = () => { S.statsTab = 'regs'; S.regQuery = tr.dataset.type; render(); });
  } else if (S.statsTab === 'regs') {
    const regs = ST.byReg(fl);
    const q = S.regQuery.toUpperCase();
    const groups = new Map();
    for (const r of regs) {
      if (q && !(r.reg.toUpperCase().includes(q) || r.type.toUpperCase() === q || r.type.toUpperCase().includes(q))) continue;
      if (!groups.has(r.type)) groups.set(r.type, []);
      groups.get(r.type).push(r);
    }
    let out = `<div class="search"><input id="rq" type="search" placeholder="Filtrer (immat ou type)" value="${h(S.regQuery)}"></div>
      <div class="small muted" style="margin:0 2px 8px">${regs.length} immatriculations différentes volées</div>`;
    for (const [type, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      list.sort((a, b) => a.reg.localeCompare(b.reg));
      out += `<div class="card scrollx"><h2>${h(type)} — ${list.length} avion(s)</h2><table class="t">
        <tr><th>Immat.</th><th>Vols</th><th>Block</th><th>Premier</th><th>Dernier</th></tr>
        ${list.map((r) => `<tr class="click" data-reg="${h(r.reg)}"><td><b>${h(r.reg)}</b></td><td>${r.n}</td><td>${fmtHM(r.block)}</td><td>${fmtDateShort(r.first)}</td><td>${fmtDateShort(r.last)}</td></tr>`).join('')}
        </table></div>`;
    }
    sv.innerHTML = out;
    const rq = $('#rq');
    rq.oninput = () => { S.regQuery = rq.value; clearTimeout(rq._t); rq._t = setTimeout(() => { render(); const n = $('#rq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
    $$('[data-reg]', sv).forEach((tr) => tr.onclick = () => { S.flightsQuery = tr.dataset.reg; S.flightsShown = 150; go('flights'); });
  } else if (S.statsTab === 'records') {
    viewRecords(sv, fl);
  } else if (S.statsTab === 'pilots') {
    const all = ST.pilots(fl);
    const q = normName(S.pilotQuery);
    const list = q ? all.filter((p) => q.split(' ').every((w) => normName(p.name + ' ' + p.id).includes(w))) : all;
    sv.innerHTML = `<div class="search"><input id="pq" type="search" placeholder="Nom ou matricule du pilote" value="${h(S.pilotQuery)}"></div>
      <div class="small muted" style="margin:0 2px 8px">${all.length} pilotes · ${list.length} affiché(s)</div>
      <div class="card" style="padding:0 12px"><ul class="list">${list.slice(0, 300).map((p) => `
        <li><div class="fl" data-p="${h(p.key)}" style="grid-template-columns:1fr auto">
          <div><div class="r">${h(titleCase(p.name))} <span class="muted small">${h(p.id)}</span></div>
          <div class="s">${[...p.roles].join('/')} · dernier vol ${fmtDate(p.last)}</div></div>
          <div class="t">${p.n} vol${p.n > 1 ? 's' : ''}<div class="s">${fmtHM(p.block)}</div></div></div></li>`).join('')}</ul></div>`;
    const pq = $('#pq');
    pq.oninput = () => { S.pilotQuery = pq.value; clearTimeout(pq._t); pq._t = setTimeout(() => { render(); const n = $('#pq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
    $$('[data-p]', sv).forEach((el) => el.onclick = () => {
      const p = all.find((x) => x.key === el.dataset.p);
      const ids = new Set(p.flights);
      const fls = S.flights.filter((f) => ids.has(f.id)).reverse();
      openDlg(titleCase(p.name), `<div class="dlg-b"><div class="small muted" style="margin-bottom:6px">${p.n} vol(s) ensemble · ${fmtHM(p.block)} · ${fmtDate(p.first)} → ${fmtDate(p.last)}</div>
        <ul class="list">${fls.map(flightLi).join('')}</ul></div>`, `<button class="btn" id="csvP">Exporter CSV</button>`);
      bindFlightLis($('#dlg'));
      $('#csvP').onclick = () => downloadCsv(fls, `vols-${normName(p.name).replace(/ /g, '_')}.csv`);
    });
  } else {
    const years = new Map();
    for (const f of fl) {
      const y = f.date.slice(0, 4);
      if (!years.has(y)) years.set(y, ST.emptyTotals());
      ST.addFlight(years.get(y), f);
    }
    sv.innerHTML = `<div class="card scrollx"><h2>Par année</h2><table class="t">
      <tr><th>Année</th><th>Étapes</th><th>Block</th><th>PIC</th><th>Copilote</th><th>Nuit</th><th>SIM</th></tr>
      ${[...years].sort((a, b) => b[0].localeCompare(a[0])).map(([y, t]) => `<tr><td><b>${y}</b></td><td>${t.n}</td><td><b>${fmtHM(t.block)}</b></td><td>${fmtHM(t.pic)}</td><td>${fmtHM(t.cop)}</td><td>${fmtHM(t.night)}</td><td>${fmtHM(t.sim)}</td></tr>`).join('')}
      </table></div>`;
  }
}

// ---------------------------------------------------------------- PROFILE (grade) / FDP helpers
function payProfile() {
  const s = S.settings;
  return {
    rank: s.rank || 'CPT', regime: s.regime || 'FT', regimeSince: s.regimeSince || '', prevRegime: s.prevRegime || '', seniority: s.seniority || '', newCommand90: !!s.newCommand90,
    basicOverride: s.basicOverride || '', loyaltyOverride: s.loyaltyOverride ?? '', netRatio: s.netRatio || 81,
    taxableRatio: s.taxableRatio || 84.4, pasRate: s.pasRate ?? 0, uniform: s.uniform ?? 180, saye: s.saye ?? 0,
    nsForfait: s.nsForfait ?? '', base: s.base || '', cpRefIncome: s.cpRefIncome || '', cpDiv: s.cpDiv || '',
  };
}

function profileCardHtml() {
  const s = S.settings;
  const set = !!s.rank;
  return `<div class="card"><h2>Mon grade</h2>
    ${set ? '' : '<div class="warnbox small" style="margin-bottom:8px">Choisissez votre grade et votre régime : ils servent au calcul de la paye.</div>'}
    <div class="grid2">
      <label class="f">Grade<select id="hRank">${RANKS.map((r) => `<option value="${r}" ${(s.rank || '') === r ? 'selected' : ''}>${RANK_LABEL[r]}</option>`).join('')}${set ? '' : '<option value="" selected>—</option>'}</select></label>
      <label class="f">Régime<select id="hRegime">${Object.entries(REGIMES).map(([k, r]) => `<option value="${k}" ${(s.regime || 'FT') === k ? 'selected' : ''}>${r.label}</option>`).join('')}</select></label>
    </div>
    <div class="grid2">
      <label class="f">Ce régime depuis le<input type="date" id="hSince" value="${h(s.regimeSince ? (s.regimeSince + '-01').slice(0, 10) : '')}"></label>
      <label class="f">Régime précédent<select id="hPrev"><option value="">—</option>${Object.entries(REGIMES).map(([k, r]) => `<option value="${k}" ${(s.prevRegime || '') === k ? 'selected' : ''}>${r.label}</option>`).join('')}</select></label>
    </div>
    <label class="f">Date d'ancienneté (bonus de loyauté)<input type="date" id="hSen" value="${h(s.seniority || '')}"></label>
    <div class="small muted">Le régime précédent sert aux fiches des mois passés et au 13e mois (temps de travail moyen d'octobre à septembre, au jour près).</div>
  </div>`;
}
function bindProfileCard() {
  const save = async () => {
    S.settings.rank = $('#hRank').value;
    S.settings.regime = $('#hRegime').value;
    S.settings.seniority = $('#hSen').value;
    S.settings.regimeSince = $('#hSince').value;
    S.settings.prevRegime = $('#hPrev').value;
    await saveSettings();
    toast('Grade enregistré');
  };
  ['#hRank', '#hRegime', '#hSen', '#hSince', '#hPrev'].forEach((k) => { const el = $(k); if (el) el.onchange = save; });
}

function ftlTable() { const t = S.ftlTable; return Array.isArray(t) && t.length && t[0].fdp && t[0].fdp.length === 9 ? t : DEFAULT_I3; }
function baseTz() { return (S.settings.base && tzName(S.settings.base)) || undefined; }

/** FDP figures for a roster flight duty. */
function fdpInfo(d) {
  const fls = S.flights.filter((f) => f.kind === 'flight' && f.off >= d.start && f.off <= (d.end || d.start + 16 * 3600000) + 3600000);
  if (!fls.length) return null;
  const sectors = fls.length;
  const lm = localMinutes(d.start, baseTz());
  const ext = !!d.extended;
  const mx = maxFdp(ftlTable(), lm, sectors, ext).min;
  const limit = d.start + mx * 60000;
  const last = fls[fls.length - 1];
  const actualDone = fls.every((f) => !f.planned);
  const fdpActual = actualDone ? Math.round((last.on - d.start) / 60000) : null;
  const fdpPlanned = Math.round((last.on - d.start) / 60000);
  return { sectors, max: mx, limit, discretionEnd: limit + DISCRETION_MAX * 60000, fdpActual, fdpPlanned, dutyActual: fdpActual != null ? fdpActual + POST_FLIGHT : null, last };
}
function fdpHtml(d) {
  const x = fdpInfo(d);
  if (!x) return '';
  const used = x.fdpActual ?? x.fdpPlanned;
  const pct = Math.min(100, (used / x.max) * 100);
  const over = used > x.max;
  return `<div style="margin-top:10px;border-top:1px solid var(--line);padding-top:8px">
    <div class="spread small"><span>FDP max (${x.sectors} secteur${x.sectors > 1 ? 's' : ''})</span><b class="num">${fmtHM(x.max)} → on-block au plus tard ${fmtLocal(x.limit, baseTz())} LT / ${isoClock(new Date(x.limit))} UTC</b></div>
    <div class="spread small"><span>Avec discrétion commandant (+2 h)</span><span class="num">${fmtLocal(x.discretionEnd, baseTz())} LT / ${isoClock(new Date(x.discretionEnd))} UTC</span></div>
    <div class="spread small" style="margin-top:4px"><span>${x.fdpActual != null ? 'FDP réellement effectué' : 'FDP prévu'}</span><b class="num" style="color:${over ? 'var(--bad)' : 'inherit'}">${fmtHM(used)}${over ? ' (discrétion ' + fmtHM(used - x.max) + ')' : ''}</b></div>
    ${x.dutyActual != null ? `<div class="spread small"><span>Duty réellement effectué (+30 min)</span><b class="num">${fmtHM(x.dutyActual)}</b></div>` : ''}
    <div class="bar ${over ? 'bad' : pct > 90 ? 'warn' : ''}"><i style="width:${pct}%"></i></div>
  </div>`;
}

// ---------------------------------------------------------------- PAY
function viewPay(v) {
  const sub = S.paySub || 'slip';
  v.innerHTML = `<div class="seg" style="margin-bottom:12px"><button data-ps="slip" class="${sub === 'slip' ? 'on' : ''}">Fiche de paye</button><button data-ps="log" class="${sub === 'log' ? 'on' : ''}">Journal du mois</button><button data-ps="exp" class="${sub === 'exp' ? 'on' : ''}">Frais réels</button></div><div id="pv"></div>`;
  $$('[data-ps]').forEach((b) => b.onclick = () => { S.paySub = b.dataset.ps; render(); });
  if (sub === 'exp') return viewExpenses($('#pv'));
  if (sub === 'log') return viewMonthLog($('#pv'));
  viewPayslip($('#pv'));
}

// ---------------------------------------------------------------- MONTHLY LOG (SNC, sector pay, WFLY, IDO, DDO)
/** Everything paid as a variable for activity month ym ('YYYY-MM'), each list sorted by date. */
function monthLogData(ym) {
  const rank = payProfile().rank;
  const ver = versionFor(ym);
  const wido = (ver.wido && (ver.wido[rank] || ver.wido.CPT)) || {};
  const snc = Object.values(S.sncLog || {}).filter((x) => String(x.date).startsWith(ym)).sort((a, b) => a.date.localeCompare(b.date));
  const sectors = S.flights.filter((f) => f.kind === 'flight' && (f.date || '').startsWith(ym)).sort((a, b) => (a.off || 0) - (b.off || 0))
    .map((f) => { const bd = band(gcNm(f.dep, f.arr)); return { f, bd, amount: bd ? sectorRates(rank, ym)[bd] || 0 : 0 }; });
  // duties of the month plus the first day of the next one (a duty on the last day can encroach on it)
  const next = addMonths(ym, 1) + '-01';
  const du = S.duties.filter((d) => (d.date || '').startsWith(ym) || d.date === next || d.date === addMonths(ym, -1) + '-' + String(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 0)).getUTCDate()).padStart(2, '0'));
  const w = widoEvents(du, tzName(S.settings.base) || 'UTC').filter((x) => x.date.startsWith(ym));
  const wfly = new Map();
  for (const x of wflyInRoster(du.filter((d) => d.date.startsWith(ym)))) wfly.set(x.date, { ...x, source: 'roster' });
  for (const x of Object.values(S.wflyLog || {})) if (x.date.startsWith(ym)) wfly.set(x.date, { ...wfly.get(x.date), ...x, source: 'changement' });
  return {
    rank, ver, wido,
    snc, sncAccepted: snc.filter((x) => x.decision === 'accept').length,
    sectors,
    wfly: [...wfly.values()].sort((a, b) => a.date.localeCompare(b.date)),
    ddo: w.filter((x) => x.kind === 'DDO'),
    ido: w.filter((x) => x.kind === 'IDO'),
  };
}

function viewMonthLog(v) {
  if (!S.logMonth) S.logMonth = isoDate(new Date()).slice(0, 7);
  const ym = S.logMonth;
  const L = monthLogData(ym);
  const money = (x) => fmtMoney(x, 'EUR');
  const sec = (title, n, total, body, empty) => `<div class="card"><div class="spread"><h2 style="margin:0">${title} (${n})</h2>${total != null ? `<b>${money(total)}</b>` : ''}</div>
    ${n ? `<div class="scrollx" style="margin-top:8px"><table class="t">${body}</table></div>` : `<div class="small muted" style="margin-top:6px">${empty}</div>`}</div>`;
  const year = ym.slice(0, 4);
  const sncBody = L.snc.map((x, i) => `<tr><td style="text-align:left;white-space:nowrap"><b>${fmtDateShort(x.date)}</b></td>
    <td style="text-align:left">${h(x.reason || '')}<div class="small muted">reçu le ${x.received ? new Date(x.received).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '?'}</div></td>
    <td><select data-snc="${h(x.date)}"><option value="accept"${x.decision === 'accept' ? ' selected' : ''}>Accepté</option><option value="refuse"${x.decision !== 'accept' ? ' selected' : ''}>Refusé</option><option value="none">Pas un SNC (retirer)</option></select></td></tr>`).join('');
  const secBody = L.sectors.map((s) => `<tr><td style="text-align:left;white-space:nowrap">${fmtDateShort(s.f.date)}</td><td style="text-align:left">${h(s.f.flightNo || '')} ${h(s.f.dep)}-${h(s.f.arr)}${s.f.planned ? ' <span class="badge p">prévu</span>' : ''}</td><td>${s.bd || '?'}</td><td>${money(s.amount)}</td></tr>`).join('');
  const wflyBody = L.wfly.map((x) => `<tr><td style="text-align:left;white-space:nowrap">${fmtDateShort(x.date)}</td><td style="text-align:left">${h(x.what || '')}<div class="small muted">${x.source === 'changement' ? 'WFLY remplacé par une activité' + (x.detected ? ', vu le ' + new Date(x.detected).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '') : 'jour WFLY avec activité au roster'}</div></td><td>${money(L.wido.WFLY || 0)}</td></tr>`).join('');
  const wBody = (list, amt) => list.map((x) => `<tr><td style="text-align:left;white-space:nowrap">${fmtDateShort(x.date)}</td><td style="text-align:left">duty du ${fmtDateShort(x.dutyDate)} terminé à ${x.endLocal} (heure locale base)</td><td>${money(amt || 0)}</td></tr>`).join('');
  const secTotal = L.sectors.reduce((s, x) => s + x.amount, 0);
  v.innerHTML = `
    <div class="pager">
      <button class="btn" id="lgPrev">‹</button>
      <div style="text-align:center"><b>Journal de ${monthName(ym)}</b><div class="small muted">activité du mois, payée sur la fiche du mois suivant</div></div>
      <button class="btn" id="lgNext">›</button>
    </div>
    ${sec('SNC', L.snc.length, L.sncAccepted * (L.ver.snc || 0), sncBody, 'Aucun SNC détecté ce mois-ci.')}
    <div class="small muted" style="margin:-6px 2px 12px">Acceptés : <b>${L.sncAccepted}</b> · refus utilisés en ${year} : <b>${sncRefusalsUsed(year)}/12</b>. Un SNC n'est payé que s'il est marqué « Accepté ».</div>
    ${sec('Sector pay', L.sectors.length, secTotal, secBody, 'Aucun vol ce mois-ci.')}
    ${sec('WFLY déclenchés', L.wfly.length, L.wfly.length * (L.wido.WFLY || 0), wflyBody, 'Aucun WFLY déclenché ce mois-ci.')}
    ${sec('IDO', L.ido.length, L.ido.length * (L.wido.IDO || 0), wBody(L.ido, L.wido.IDO), 'Aucun IDO ce mois-ci.')}
    ${sec('DDO', L.ddo.length, L.ddo.length * (L.wido.DDO || 0), wBody(L.ddo, L.wido.DDO), 'Aucun DDO ce mois-ci.')}
    <div class="small muted" style="margin:0 2px 70px">Mis à jour à chaque roster reçu. IDO / DDO : fin de duty après 00:00 (heure locale de la base) la veille d'un jour off — DDO jusqu'à 01:29, IDO à partir de 01:30, heures réelles quand le roster les donne. Montants d'après le barème ${h(L.ver.id || '')} (${h(RANK_LABEL[L.rank] || L.rank)}). Ces nombres sont repris en « auto » sur la fiche de paye.</div>`;
  $('#lgPrev').onclick = () => { S.logMonth = addMonths(ym, -1); render(); };
  $('#lgNext').onclick = () => { S.logMonth = addMonths(ym, 1); render(); };
  $$('[data-snc]').forEach((el) => el.onchange = async () => {
    const x = S.sncLog[el.dataset.snc];
    if (!x) return;
    const d = S.duties.find((y) => y.id === x.date);
    if (el.value === 'none') {
      if (!confirm(`Retirer le SNC du ${fmtDateShort(x.date)} du journal ?`)) { render(); return; }
      delete S.sncLog[x.date];
      await db.setMeta('sncLog', S.sncLog);
      if (d) { d.snc = false; await db.put('duties', d); }
      toast('SNC retiré du journal'); render(); return;
    }
    x.decision = el.value;
    await db.setMeta('sncLog', S.sncLog);
    if (d) { d.snc = x.decision === 'accept'; await db.put('duties', d); }
    toast(x.decision === 'accept' ? 'SNC accepté' : 'SNC refusé');
    render();
  });
}

function addMonths(ym, k) {
  const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + k, 1));
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1);
}
const monthName = (ym) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1)).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const EXTRA_FIELDS = [
  ['nightStops', "Nuits d'arrêt (night stop)"], ['positioning', 'Positionnements'], ['adtyShort', 'ADTY < 4 h'], ['adtyLong', 'ADTY ≥ 4 h'],
  ['cse', 'Jours CSE (3 nominaux)'], ['ground', 'Activité au sol (nominal)'], ['training', 'Formation au sol (nominal)'], ['snc', 'SNC acceptés'],
  ['ddo', 'DDO'], ['ido', 'IDO'], ['wfly', 'WFLY / rachat jour de repos'], ['cpDays', 'Jours de congés payés'],
];

/** Everything the estimate of month pm needs. */
function slipInputs(pm) {
  const am = addMonths(pm, -1);
  const fl = S.flights.filter((f) => f.date.startsWith(am) && isPast(f));
  const du = S.duties.filter((d) => (d.date || '').startsWith(am));
  const auto = autoCounts(fl, du, S.settings.base);
  {
    // counts from the monthly log (Paye › Journal du mois)
    const L = monthLogData(am);
    auto.ddo = L.ddo.length; auto.ido = L.ido.length; auto.wfly = L.wfly.length;
    if (L.snc.length) auto.snc = L.sncAccepted;
  }
  return { profile: payProfile(), flights: fl, extras: (S.payExtras || {})[am] || {}, auto };
}

function viewPayslip(v) {
  if (!S.payMonth) S.payMonth = isoDate(new Date()).slice(0, 7);
  const pm = S.payMonth, am = addMonths(pm, -1);
  const inp = slipInputs(pm);
  const { extras, auto } = inp;
  const prof = { ...inp.profile, ...extras.prof };
  const r = computePayslip({ ...inp, payMonth: pm });
  const real = (S.payslips || {})[pm];
  const money = (x) => fmtMoney(x, 'EUR');
  v.innerHTML = `
    <div class="pager">
      <button class="btn" id="pmPrev">‹</button>
      <div style="text-align:center"><b>Fiche de ${monthName(pm)}</b><div class="small muted">salaire de base de ${monthName(pm)}<br>+ variables de ${monthName(am)} (sector pay, découchés, congés…)</div></div>
      <button class="btn" id="pmNext">›</button>
    </div>
    ${S.settings.rank ? '' : '<div class="warnbox" style="margin-bottom:10px">Grade non choisi : choisissez-le sur l\'écran Accueil (calcul fait en Captain par défaut).</div>'}
    <div class="card">
      <div class="spread"><div><h2 style="margin:0">Brut estimé</h2><div class="big">${money(r.gross)}</div></div>
      <div style="text-align:right"><div class="small muted">Net payé estimé</div><div style="font-size:20px;font-weight:700" class="num">${money(r.paid)}</div></div></div>
      <div class="small muted" style="margin-top:4px">${h(RANK_LABEL[prof.rank])} · ${h(REGIMES[regimeFor(prof, pm)]?.label || '')} · bonus de loyauté ${r.loyalty} %</div>
      <div class="small" style="margin-top:6px">📘 Barème salaire : <b>${h(r.versionBasic.id)}</b>${r.versionVar.id !== r.versionBasic.id ? ` · variables : <b>${h(r.versionVar.id)}</b>` : ''}<div class="muted">${h(r.versionVar.source || '')}</div></div>
    </div>
    <label class="btn primary block" style="margin-bottom:12px">📄 Charger mes fiches de paye<input type="file" id="slipFiles" multiple hidden></label>
    <button class="btn block" id="slipView" style="margin-bottom:12px">👁 Visionner la fiche (PDF)</button>
    ${real ? realSlipHtml(real, r) : ''}
    <div class="card scrollx"><h2>Éléments de paie</h2><table class="t">
      ${r.lines.map((l) => `<tr><td>${h(l.label)}<div class="small muted">${h(l.detail)}</div></td><td><b>${money(l.amount)}</b></td></tr>`).join('')}
      <tr><td><b>Salaire brut</b></td><td><b>${money(r.gross)}</b></td></tr>
      <tr><td>Net avant impôt (≈ ${prof.netRatio} % du brut)</td><td>${money(r.net)}</td></tr>
      <tr><td>Prélèvement à la source <span style="white-space:nowrap"><input id="slipPas" inputmode="decimal" style="width:4.5em;padding:2px 6px;font:inherit" value="${h(String(prof.pasRate).replace('.', ','))}"> %</span></td><td>− ${money(r.pas)}</td></tr>
      <tr><td>Uniforme / SAYE / autres nets</td><td>${money(r.bottom)}</td></tr>
      <tr><td><b>Net payé estimé</b></td><td><b>${money(r.paid)}</b></td></tr>
    </table>
    <div class="small muted" style="margin-top:6px">Estimation d'après le barème indiqué en haut (modifiable dans Plus › Barèmes). Les rappels rétroactifs n'apparaissent pas ici. Les cotisations sont estimées avec les ratios de vos fiches (réglables dans Plus). Congés payés et régularisations non calculés.</div></div>
    <div class="card"><h2>Activité de ${monthName(am)}</h2>
      <div class="small muted" style="margin-bottom:8px">${r.sectors.length} secteur(s) volé(s) : ${Object.entries(r.bands).filter(([, n]) => n).map(([k, n]) => `${n} ${BAND_LABEL[k]}`).join(', ') || 'aucun'}. ${auto.source === 'roster' ? 'Découchés, positionnements et jours sol calculés depuis le roster importé (base du mois : ' + h(auto.base || '') + (String(auto.base).toUpperCase() === 'RAK' ? ' → forfait 30,5 night stops, découchés réels non payés' : ' ; découché = 2 secteurs nominaux par nuit hors base') + ').' : 'Importez le roster de ce mois pour calculer automatiquement découchés, positionnements et jours sol.'} Modifiez si besoin.</div>
      <div class="grid2">${EXTRA_FIELDS.map(([k, l]) => `<label class="f">${l}${auto[k] != null ? ` <span class="muted">(auto ${auto[k]})</span>` : ''}<input type="number" min="0" step="1" data-x="${k}" value="${extras[k] ?? auto[k] ?? 0}"></label>`).join('')}
        ${extras.detachNights != null ? `<label class="f">Forfait détachement (nuits)<input data-x="detachNights" inputmode="decimal" value="${extras.detachNights}"></label>` : ''}
        ${extras.flightAdj ? `<label class="f">Ajustement activité de vol (€)<input data-x="flightAdj" inputmode="decimal" value="${extras.flightAdj}"></label>` : ''}
        <label class="f">Autres éléments bruts (€)<input data-x="otherGross" inputmode="decimal" value="${extras.otherGross ?? ''}"></label>
        <label class="f">Autres éléments nets (€)<input data-x="otherNet" inputmode="decimal" value="${extras.otherNet ?? ''}"></label></div>
      <details style="margin-top:8px"><summary class="small">Détail des secteurs (distance grand cercle)</summary>
        <table class="t">${r.sectors.map((s) => `<tr><td>${fmtDateShort(s.f.date)} ${h(s.f.dep)}-${h(s.f.arr)}</td><td>${Math.round(s.nm)} NM</td><td>${s.band}</td><td>${money(s.amount)}</td></tr>`).join('')}</table></details>
    </div>`;
  $('#pmPrev').onclick = () => { S.payMonth = addMonths(pm, -1); render(); };
  $('#slipFiles').onchange = (e) => importPayslips(e.target.files);
  $('#slipView').onclick = () => showSlipPdf(pm);
  if (real) {
    $('#slipAdj').onclick = () => adjustDlg([pm]);
    $('#slipUndo').onclick = async () => {
      if (!Object.keys(extras).length) return toast('Aucun ajustement sur ce mois');
      if (!confirm(`Revenir au calcul automatique pour la fiche de ${monthName(pm)} ? Les valeurs saisies à la main pour ce mois sont aussi effacées.`)) return;
      delete S.payExtras[am]; await db.setMeta('payExtras', S.payExtras); toast('Ajustements du mois annulés'); render();
    };
    $('#slipDel').onclick = async () => {
      if (!confirm(`Retirer la fiche réelle de ${monthName(pm)} ? Les ajustements déjà appliqués sont conservés.`)) return;
      delete S.payslips[pm]; await db.setMeta('payslips', S.payslips); toast('Fiche retirée'); render();
    };
  }
  $('#slipPas').onchange = async (ev) => {
    const x = parseFloat(String(ev.target.value).trim().replace(',', '.'));
    S.settings.pasRate = isNaN(x) ? 0 : Math.max(0, Math.min(60, x));
    if (extras.prof) { S.payExtras[am] = { ...extras, prof: { ...extras.prof, pasRate: S.settings.pasRate } }; await db.setMeta('payExtras', S.payExtras); }
    await saveSettings(); toast(`Taux PAS enregistré : ${String(S.settings.pasRate).replace('.', ',')} %`); render();
  };
  $('#pmNext').onclick = () => { S.payMonth = addMonths(pm, 1); render(); };
  $$('[data-x]').forEach((el) => el.onchange = async () => {
    S.payExtras = S.payExtras || {};
    const e = { ...(S.payExtras[am] || {}) };
    const val = String(el.value).replace(',', '.');
    e[el.dataset.x] = val === '' ? undefined : +val;
    S.payExtras[am] = e;
    await db.setMeta('payExtras', S.payExtras);
    render();
  });
}

// ---------------------------------------------------------------- CALCULATED PAYSLIP AS A PDF
/** Payslip of month pm with its contributions; the yearly totals are those of the months calculated since January. */
function slipContent(pm) {
  let cum = {}, out;
  for (let m = pm.slice(0, 5) + '01'; m <= pm; m = addMonths(m, 1)) {
    const am = addMonths(m, -1), inp = slipInputs(m), prof = { ...inp.profile, ...inp.extras.prof }, real = (S.payslips || {})[m];
    const info = {
      payMonth: m, prof, regime: regimeFor(prof, m), job: RANK_LABEL[prof.rank] || '', otherNet: inp.extras.otherNet, real, fitted: !!(real && inp.extras.prof), cum,
      leave: S.duties.filter((d) => (d.date || '').startsWith(am) && /^A?LVE$/i.test(d.code || '')).map((d) => d.date),
    };
    const slip = buildSlip(computePayslip({ ...inp, payMonth: m }), info);
    cum = slip.cum; out = { slip, info, am };
  }
  return out;
}
async function showSlipPdf(pm) {
  const { slip, info, am } = slipContent(pm);
  const end = (m) => fmtDate(isoDate(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0))));
  const sen = info.prof.seniority;
  let years = '';
  if (sen) {
    const n = (+pm.slice(0, 4) - +sen.slice(0, 4)) * 12 + (+pm.slice(5, 7) - +sen.slice(5, 7));
    years = `${Math.floor(n / 12)} an${n >= 24 ? 's' : ''} et ${n % 12} mois`;
  }
  const title = monthName(pm);
  const bytes = payslipPdf(slip, {
    ...info, month: title[0].toUpperCase() + title.slice(1), activity: am, actFrom: fmtDate(am + '-01'), actTo: end(am),
    name: S.settings.selfName || '', id: S.settings.selfId || '', seniority: years, entry: sen ? fmtDate(sen) : '', edited: fmtDate(isoDate(new Date())),
  });
  const file = new File([bytes], `fiche-de-paye-estimee-${pm}.pdf`, { type: 'application/pdf' });
  const share = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  openDlg(`Fiche de ${monthName(pm)}`, '<div class="dlg-b" id="pdfView"><div class="small muted">Préparation…</div></div>',
    `${share ? '<button class="btn" id="pdfShare">Partager</button>' : ''}<button class="btn primary" id="pdfSave">Enregistrer le PDF</button>`);
  $('#pdfSave').onclick = () => { download(file, file.name); toast('PDF enregistré dans les téléchargements'); };
  if (share) $('#pdfShare').onclick = () => navigator.share({ files: [file], title: file.name }).catch(() => {});
  const box = $('#pdfView');
  try {
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise; // pdf.js takes the buffer over
    const done = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), vp = page.getViewport({ scale: 2.4 });
      const cv = document.createElement('canvas');
      cv.width = vp.width; cv.height = vp.height; cv.className = 'pdfpage';
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      done.push(cv);
    }
    box.replaceChildren(...done);
  } catch (e) { box.innerHTML = '<div class="warnbox">Aperçu impossible ici : enregistrez le PDF pour l\'ouvrir.</div>'; }
}

// ---------------------------------------------------------------- REAL PAYSLIPS (PDF)
function realSlipHtml(p, r) {
  const money = (x) => fmtMoney(x, 'EUR');
  const row = (label, calc, real, bold) => {
    const d = Math.round((real - calc) * 100) / 100, t = bold ? 'b' : 'span';
    const diff = Math.abs(d) < 0.1 ? '<span style="color:var(--ok)">✓</span>' : `<b style="color:var(--bad)">${d > 0 ? '+' : '−'} ${money(Math.abs(d))}</b>`;
    return `<tr><td style="white-space:normal"><${t}>${label}</${t}></td><td>${money(calc)}</td><td><${t}>${money(real)}</${t}></td><td>${diff}</td></tr>`;
  };
  return `<div class="card scrollx"><h2>Fiche réelle de ${monthName(p.payMonth)}</h2><table class="t">
    <tr><th></th><th>Calculé</th><th>Réel</th><th>Écart</th></tr>
    ${compareSlip(p, r).map((x) => row(h(x.label) + (x.detail ? `<div class="small muted">${h(x.detail)}</div>` : ''), x.calc, x.real)).join('')}
    ${row('Salaire brut', r.gross, p.gross, true)}
    ${row('Net avant impôt', r.net + r.bottom, p.netBefore)}
    ${row(`Impôt (PAS${p.pasRate != null ? ' ' + String(p.pasRate).replace('.', ',') + ' %' : ''})`, r.pas, p.pas)}
    ${row('Net payé', r.paid, p.paid, true)}
    </table>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px"><button class="btn" id="slipAdj">Ajuster le calcul</button><button class="btn" id="slipUndo">Annuler les ajustements du mois</button><button class="btn danger" id="slipDel">Retirer la fiche</button></div></div>`;
}

async function importPayslips(files) {
  files = [...(files || [])];
  if (!files.length) return;
  const done = [], errors = [];
  toast('Lecture des fiches de paye…', 8000);
  const pdfjs = await loadPdfjs();
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (String.fromCharCode(...bytes.slice(0, 4)) !== '%PDF') throw new Error("ce n'est pas un PDF");
      const p = parsePayslip(await pdfToItems(pdfjs, bytes));
      S.payslips = { ...(S.payslips || {}), [p.payMonth]: p };
      if (!done.includes(p.payMonth)) done.push(p.payMonth);
    } catch (e) { errors.push(`${file.name} : ${e.message}`); }
  }
  if ($('#slipFiles')) $('#slipFiles').value = '';
  if (!done.length) { toast('Aucune fiche lue'); alert('Lecture impossible :\n' + errors.join('\n')); return; }
  await db.setMeta('payslips', S.payslips);
  done.sort();
  S.payMonth = done[done.length - 1];
  toast(`${done.length} fiche(s) lue(s)`);
  render();
  adjustDlg(done, errors);
}

/** Proposed adjustments, ticked one by one. Settings come from the most recent payslip only. */
function adjustDlg(months, errors = []) {
  const latest = Object.keys(S.payslips).sort().pop();
  const list = [], warn = [];
  for (const pm of months) {
    const { proposals, warnings, activity } = proposeAdjustments({ slip: S.payslips[pm], ...slipInputs(pm), latest: pm === latest });
    warnings.forEach((w) => warn.push(`${monthName(pm)} : ${w}`));
    for (const p of proposals) list.push({ ...p, pm, activity });
  }
  const val = (x) => (typeof x === 'number' ? x.toLocaleString('fr-FR', { maximumFractionDigits: 4 }) : /^\d{4}-\d{2}-\d{2}$/.test(x) ? fmtDate(x) : h(String(x)));
  const sec = (title, note, f) => {
    const rows = list.map((p, i) => [p, i]).filter(([p]) => f(p));
    return rows.length ? `<h3 style="font-size:14px;margin:14px 0 2px">${title}</h3><div class="small muted" style="margin-bottom:6px">${note}</div>${rows.map(([p, i]) => `<label class="check" style="margin-bottom:6px"><input type="checkbox" style="flex:none" data-adj="${i}" ${p.on ? 'checked' : ''}><span>${h(p.label)}${p.from == null ? '' : ` : ${val(p.from)} → <b>${val(p.to)}</b>`}${p.since ? ` <span class="small muted">à partir de ${monthName(p.since)}</span>` : ''}${p.hint ? `<br><span class="small muted">${h(p.hint)}</span>` : ''}</span></label>`).join('')}` : '';
  };
  openDlg('Ajuster le calcul', `<div class="dlg-b">
    ${errors.length ? `<div class="warnbox small" style="margin-bottom:8px">Non lus :<br>${errors.map(h).join('<br>')}</div>` : ''}
    ${warn.length ? `<div class="warnbox small" style="margin-bottom:8px">${warn.map(h).join('<br>')}</div>` : ''}
    ${list.length ? `<button class="btn primary block" id="adjTop">Appliquer les ajustements cochés</button>` : '<p>✓ Aucun ajustement à proposer : le calcul correspond déjà à la fiche, il n\'y a rien à appliquer.</p>'}
    ${months.map((pm) => sec(`Fiche de ${monthName(pm)}`, 'Pour ce mois seulement.', (p) => p.scope === 'month' && p.pm === pm)).join('')}
    ${sec('Réglages', `D'après la fiche de ${monthName(latest)}. Ils servent à l'estimation des mois sans fiche réelle.`, (p) => p.scope === 'settings')}
    ${sec('Barème', 'Un nouveau barème est créé à partir du mois indiqué ; les mois précédents ne changent pas.', (p) => p.scope === 'rates')}
  </div>`, list.length ? '<button class="btn" id="adjNo">Plus tard</button><button class="btn primary" id="adjOk">Appliquer</button>' : '<button class="btn primary" id="adjNo">Fermer</button>');
  $('#adjNo').onclick = closeDlg;
  if ($('#adjOk')) $('#adjOk').onclick = $('#adjTop').onclick = async () => {
    const sel = $$('[data-adj]').filter((e) => e.checked).map((e) => list[+e.dataset.adj]);
    if (!sel.length) return toast('Rien de coché');
    const of = (s) => sel.filter((p) => p.scope === s);
    if (of('month').length) {
      S.payExtras = { ...(S.payExtras || {}) };
      for (const p of of('month')) S.payExtras[p.activity] = { ...(S.payExtras[p.activity] || {}), [p.key]: p.to };
      await db.setMeta('payExtras', S.payExtras);
    }
    if (of('settings').length) {
      for (const p of of('settings')) S.settings[p.key] = p.to;
      await saveSettings();
      // also kept with the month, so that the next payslip does not change this one
      const { activity } = of('settings')[0];
      const own = Object.fromEntries(['uniform', 'saye', 'netRatio', 'taxableRatio', 'pasRate'].map((k) => [k, payProfile()[k]]));
      S.payExtras = { ...(S.payExtras || {}), [activity]: { ...((S.payExtras || {})[activity] || {}), prof: own } };
      await db.setMeta('payExtras', S.payExtras);
    }
    if (of('rates').length) await saveRates(applyRateChanges(rateVersions(), of('rates')));
    closeDlg(); toast(`${sel.length} ajustement(s) appliqué(s)`); render();
  };
}

// ---------------------------------------------------------------- FTL / DISCRETION

// ---------------------------------------------------------------- TOOLS: FTL + EFB
function viewTools(v) {
  if (S.toolsSub == null) { try { S.toolsSub = localStorage.getItem('toolsSub'); S.wxIds = localStorage.getItem('wxIds') || ''; } catch (e) { /* */ } }
  const sub = S.tab === 'efb' ? 'efb' : (S.toolsSub || 'ftl');
  S.toolsSub = sub;
  try { localStorage.setItem('toolsSub', sub); } catch (e) { /* */ }
  v.innerHTML = `<div class="seg" style="margin-bottom:12px"><button data-ts="ftl" class="${sub === 'ftl' ? 'on' : ''}">⏱ FTL</button><button data-ts="efb" class="${sub === 'efb' ? 'on' : ''}">🧮 EFB</button><button data-ts="wx" class="${sub === 'wx' ? 'on' : ''}">🌦 Météo / NOTAM</button><button data-ts="trip" class="${sub === 'trip' ? 'on' : ''}">✈ Voyage</button></div><div id="tv"></div>`;
  $$('[data-ts]').forEach((b) => b.onclick = () => { S.toolsSub = b.dataset.ts; S.tab = 'ftl'; history.replaceState(null, '', '#ftl'); render(); });
  ({ efb: viewEfb, wx: viewWx, trip: viewTrip }[sub] || viewFtl)($('#tv'));
}


// ---------------------------------------------------------------- WEATHER / NOTAM for the next duty
const WX_API = 'https://aviationweather.gov/api/data';
const icaoOf = (c) => { c = String(c || '').trim().toUpperCase(); if (c.length === 4) return c; const a = airport(c); return a && a.icao ? a.icao : c; };
/** Airports of the current / next flight duty, in order (dep of each leg, then last arrival). */
function wxDutyAirports() {
  const t = now();
  const d = S.duties.filter((x) => x.code === 'FLT' && x.start && (x.end || x.start + 14 * 3600000) > t).sort((a, b) => a.start - b.start)[0];
  if (!d) return { d: null, list: [] };
  let legs = (d.legs || []).map((l) => [l.dep, l.arr]);
  if (!legs.length) legs = S.flights.filter((f) => f.off >= d.start - 3 * 3600000 && f.off <= (d.end || d.start + 14 * 3600000)).sort((a, b) => a.off - b.off).map((f) => [f.dep, f.arr]);
  const list = [];
  for (const [a, b] of legs) for (const x of [a, b]) if (x && !list.includes(x)) list.push(x);
  return { d, list };
}
function wxCache() { try { return JSON.parse(localStorage.getItem('wxCache') || '{}'); } catch (e) { return {}; } }
function wxCacheSave(c) { try { localStorage.setItem('wxCache', JSON.stringify(c)); } catch (e) { /* full / private */ } }
// aviationweather.gov does not allow direct reads from a web page (CORS): try it directly, then through public relays.
// Only the airport codes go through the relay.
const WX_ROUTES = [
  ['direct', (u) => u],
  ['corsproxy.io', (u) => 'https://corsproxy.io/?url=' + encodeURIComponent(u)],
  ['allorigins', (u) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u)],
  ['codetabs', (u) => 'https://api.codetabs.com/v1/proxy/?quest=' + encodeURIComponent(u)],
];
async function wxGetJson(u) {
  let best = null;
  try { best = localStorage.getItem('wxRoute'); } catch (e) { /* */ }
  const routes = [...WX_ROUTES].sort((a, b) => (b[0] === best) - (a[0] === best));
  let last;
  for (const [name, f] of routes) {
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 9000);
      const r = await fetch(f(u), { cache: 'no-store', signal: ctl.signal });
      clearTimeout(tm);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const tx = (await r.text()).trim();
      const j = tx ? JSON.parse(tx) : [];
      if (!Array.isArray(j)) throw new Error('réponse inattendue');
      try { localStorage.setItem('wxRoute', name); } catch (e) { /* */ }
      S.wxRoute = name;
      return j;
    } catch (e) { last = e; }
  }
  throw last || new Error('indisponible');
}
/** CheckWX (free personal API key, allows web apps): raw METAR / TAF only. */
async function wxFetchCheckWx(icaos, key) {
  const get = async (k) => { const r = await fetch(`https://api.checkwx.com/${k}/${icaos.join(',')}`, { headers: { 'X-API-Key': key } }); if (!r.ok) throw new Error('CheckWX HTTP ' + r.status); return (await r.json()).data || []; };
  const [ms, ts] = await Promise.all([get('metar'), get('taf')]);
  const pick = (arr, i) => arr.find((x) => new RegExp('(^|\\s)' + i + '\\s').test(String(x).slice(0, 20)));
  const out = {};
  for (const i of icaos) { const m = pick(ms, i); out[i] = { metar: m ? { rawOb: m } : null, prev: [], taf: pick(ts, i) || null, name: '' }; }
  S.wxRoute = 'CheckWX';
  return out;
}
/** met.no (Norwegian Meteorological Institute): worldwide raw METAR / TAF, no key, readable from a web page. */
async function wxFetchMetNo(icaos) {
  const get = async (kind, i) => {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetch(`https://api.met.no/weatherapi/tafmetar/1.0/${kind}.txt?icao=${encodeURIComponent(i)}`, { cache: 'no-store', signal: ctl.signal });
      if (!r.ok) throw new Error('met.no HTTP ' + r.status);
      return (await r.text()).split('\n').map((l) => l.trim().replace(/=+$/, '').trim()).filter(Boolean);
    } finally { clearTimeout(tm); }
  };
  const out = {};
  await Promise.all(icaos.map(async (i) => {
    const [ms, ts] = await Promise.all([get('metar', i), get('taf', i)]);
    const m = ms.filter((l) => l.startsWith(i) || /^(METAR|SPECI)\s/.test(l));
    const obsTime = (raw) => {
      const x = /\s(\d{2})(\d{2})(\d{2})Z\s/.exec(raw + ' ');
      if (!x) return undefined;
      const n = new Date(); let t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), +x[1], +x[2], +x[3]);
      if (t > Date.now() + 86400000) t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - 1, +x[1], +x[2], +x[3]);
      return t / 1000;
    };
    out[i] = { metar: m.length ? { rawOb: m[m.length - 1], obsTime: obsTime(m[m.length - 1]) } : null, prev: m.slice(-3, -1).reverse(), taf: ts.length ? ts[ts.length - 1] : null, name: '' };
  }));
  if (!icaos.some((i) => out[i].metar || out[i].taf)) throw new Error('met.no : aucune donnée');
  S.wxRoute = 'met.no';
  return out;
}
async function wxFetch(icaos) {
  const ids = icaos.join(',');
  const key = (S.settings.checkwxKey || '').trim();
  if (key) { try { return await wxFetchCheckWx(icaos, key); } catch (e) { /* fall back */ } }
  try { return await wxFetchMetNo(icaos); } catch (e) { /* fall back to NOAA */ }
  const get = wxGetJson;
  const [metars, tafs] = await Promise.all([
    get(`${WX_API}/metar?ids=${ids}&format=json&hours=3`),
    get(`${WX_API}/taf?ids=${ids}&format=json`),
  ]);
  const out = {};
  for (const i of icaos) {
    const ms = metars.filter((m) => m.icaoId === i).sort((a, b) => (b.obsTime || 0) - (a.obsTime || 0));
    const tf = tafs.filter((x) => x.icaoId === i).sort((a, b) => String(b.issueTime).localeCompare(String(a.issueTime)))[0];
    out[i] = { metar: ms[0] || null, prev: ms.slice(1, 3).map((m) => m.rawOb), taf: tf ? tf.rawTAF : null, name: (ms[0] && ms[0].name) || (tf && tf.name) || '' };
  }
  return out;
}
const CAT_COL = { VFR: 'var(--ok)', MVFR: '#3b82f6', IFR: 'var(--danger)', LIFR: '#c026d3' };
function wxMetarHtml(m) {
  if (!m) return '<div class="muted small">Pas de METAR récent.</div>';
  const age = m.obsTime ? Math.round((Date.now() / 1000 - m.obsTime) / 60) : null;
  const wind = m.wdir == null ? '' : `${m.wdir === 'VRB' ? 'VRB' : String(m.wdir).padStart(3, '0') + '°'} / ${m.wspd ?? 0} kt${m.wgst ? ' rafales ' + m.wgst : ''}`;
  const clouds = (m.clouds || []).map((c) => c.cover + (c.base != null ? String(Math.round(c.base / 100)).padStart(3, '0') : '')).join(' ');
  const facts = [wind && '💨 ' + wind, m.visib != null && '👁 ' + (m.visib === '10+' || m.visib === '6+' ? '≥ 10 km' : m.visib + ' SM'), clouds && '☁ ' + clouds,
    m.temp != null && `🌡 ${m.temp}/${m.dewp ?? '—'} °C`, m.altim != null && `QNH ${Math.round(m.altim)}`].filter(Boolean);
  return `<div class="small" style="margin-bottom:4px">${m.fltCat ? `<span class="badge" style="background:${CAT_COL[m.fltCat] || 'var(--chip)'};color:#fff">${m.fltCat}</span> ` : ''}${age != null ? `<span class="muted">il y a ${age < 120 ? age + ' min' : fmtHM(age)}</span>` : ''}</div>
    <div class="pre" style="max-height:none;white-space:pre-wrap">${h(m.rawOb)}</div>
    <div class="small" style="margin-top:4px">${facts.map(h).join(' · ')}</div>`;
}
const tafFmt = (t) => h(t).replace(/\s+(FM\d{6}|BECMG|TEMPO|PROB\d{2}(?:\s+TEMPO)?)/g, '\n  $1');
const notamUrl = (icaos) => `https://www.notams.faa.gov/dinsQueryWeb/queryRetrievalMapAction.do?reportType=Raw&retrieveLocId=${icaos.join('+')}&actionType=notamRetrievalbyICAOs&submit=View+NOTAMs`;

function viewWx(v) {
  const { d, list } = wxDutyAirports();
  if (S.wxIds == null) S.wxIds = '';
  const extra = S.wxIds.split(/[\s,;]+/).filter(Boolean);
  const icaos = [...new Set([...list.map(icaoOf), ...extra.map(icaoOf)])].filter((x) => /^[A-Z0-9]{4}$/.test(x));
  const cache = wxCache();
  const tz = (S.settings.base && tzName(S.settings.base)) || undefined;
  v.innerHTML = `<div class="card"><h2>${d ? 'Duty du ' + h(fmtDay(d.start, tz)) : 'Aucun vol à venir'}</h2>
      ${d ? `<div class="small">Report ${fmtLocal(d.start, tz)} LT · ${isoClock(new Date(d.start))} UTC · ${list.map((x) => `<b>${h(x)}</b>`).join(' → ')}</div>` : '<div class="small muted">Importez votre roster, ou tapez des terrains ci-dessous.</div>'}
      <label class="f" style="margin-top:8px">Autres terrains (dégagements…), OACI ou IATA<input id="wxIds" autocapitalize="characters" placeholder="ex. GMMN LFML" value="${h(S.wxIds)}"></label>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn primary" id="wxGo">↻ Actualiser METAR / TAF</button>
        <a class="btn" href="${notamUrl(icaos)}" target="_blank" rel="noopener">📋 NOTAM (FAA)</a></div>
      <div class="small muted" id="wxState" style="margin-top:6px">${cache._t ? 'Dernière mise à jour : ' + new Date(cache._t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) + (cache._r ? ' · via ' + h(cache._r) : '') : ''}</div>
      <details class="small" style="margin-top:6px"><summary>Clé CheckWX (facultatif, plus fiable)</summary>
        <div class="muted" style="margin:4px 0">Facultatif : si la météo ne se charge pas, créez un compte gratuit sur checkwx.com (API › clé personnelle) et collez la clé ici. Elle reste dans votre téléphone.</div>
        <input id="wxKey" autocomplete="off" spellcheck="false" placeholder="clé API CheckWX" value="${h(S.settings.checkwxKey || '')}"></details></div>
    ${icaos.map((i) => {
      const a = airport(i), c = cache[i];
      return `<div class="card"><div class="spread"><h2 style="margin:0">${h(i)}${a && a.iata ? ' · ' + h(a.iata) : ''}</h2>
          <a class="small" href="https://www.notams.faa.gov/dinsQueryWeb/queryRetrievalMapAction.do?reportType=Raw&retrieveLocId=${i}&actionType=notamRetrievalbyICAOs&submit=View+NOTAMs" target="_blank" rel="noopener">NOTAM ›</a></div>
        ${c && c.name ? `<div class="small muted">${h(c.name)}</div>` : ''}
        <div style="margin-top:8px"><b class="small">METAR</b>${c ? wxMetarHtml(c.metar) : '<div class="muted small">Appuyez sur Actualiser.</div>'}
          ${c && c.prev && c.prev.length ? `<details class="small"><summary>METAR précédents</summary><div class="pre" style="max-height:none">${c.prev.map(h).join('\n')}</div></details>` : ''}</div>
        <div style="margin-top:8px"><b class="small">TAF</b>${c ? (c.taf ? `<div class="pre" style="max-height:none">${tafFmt(c.taf)}</div>` : '<div class="muted small">Pas de TAF.</div>') : ''}</div></div>`;
    }).join('')}
    <div class="small muted" style="margin:0 2px 20px">Source METAR / TAF : met.no (institut météorologique norvégien), sinon aviationweather.gov (NOAA) ; données gardées pour consultation hors ligne. Les NOTAM s'ouvrent sur le site FAA (couverture mondiale). Information complémentaire : le dossier de vol de la compagnie fait foi.</div>`;
  $('#wxKey').onchange = async (e) => { S.settings.checkwxKey = e.target.value.trim(); await saveSettings(); toast('Clé enregistrée'); $('#wxGo').click(); };
  $('#wxIds').onchange = (e) => { S.wxIds = e.target.value.toUpperCase(); try { localStorage.setItem('wxIds', S.wxIds); } catch (x) { /* */ } render(); };
  $('#wxGo').onclick = async () => {
    if (!icaos.length) { toast('Aucun terrain'); return; }
    $('#wxState').textContent = 'Téléchargement…';
    try {
      const r = await wxFetch(icaos);
      wxCacheSave({ ...wxCache(), ...r, _t: Date.now(), _r: S.wxRoute || '' });
      render();
    } catch (err) {
      $('#wxState').innerHTML = `Météo indisponible (${h(err.message)}). Pas de réseau, ou relais bloqués : essayez une clé CheckWX ci-dessous, ou <a href="https://aviationweather.gov/data/metar/?ids=${icaos.join('+')}&taf=1" target="_blank" rel="noopener">Ouvrir sur aviationweather.gov</a>`;
    }
  };
  // fetch automatically when the data is older than 15 min and we are online
  if (icaos.length && navigator.onLine && (!cache._t || Date.now() - cache._t > 15 * 60000 || icaos.some((i) => !cache[i])) && !S.wxAuto) { S.wxAuto = 1; setTimeout(() => { S.wxAuto = 0; $('#wxGo') && $('#wxGo').click(); }, 50); }
}


// ---------------------------------------------------------------- VOYAGE: easyJet flights A → B (public schedules)
function tripStore() {
  if (!S.tripIn) { try { S.tripIn = JSON.parse(localStorage.getItem('tripIn') || '{}'); } catch (e) { S.tripIn = {}; } }
  return S.tripIn;
}
function tripCache() { try { return JSON.parse(localStorage.getItem('tripCache') || '{}'); } catch (e) { return {}; } }
function tripCacheSave(c) {
  for (const k of Object.keys(c)) if (Date.now() - c[k].t > 6 * 3600000) delete c[k];
  try { localStorage.setItem('tripCache', JSON.stringify(c)); } catch (e) { /* full */ }
}
const hhmm = (min) => `${Math.floor(min / 60)}:${pad2(Math.round(min % 60))}`;
const parseHM = (s, d) => { const m = String(s || '').trim().match(/^(\d{1,2})(?:[:h.,](\d{1,2}))?$/); return m ? +m[1] * 60 + (+m[2] || 0) : d; };
const locClock = (s) => { const m = String(s).match(/[ T](\d{2}:\d{2})/); return m ? m[1] : ''; };
const locDay = (s) => String(s).slice(0, 10);

function viewTrip(v) {
  const st = tripStore();
  const iata = (x) => { x = String(x || '').trim().toUpperCase(); if (x.length === 4) { const a = airport(x); return a && a.iata ? a.iata : x; } return x; };
  const tomorrow = isoDate(new Date(Date.now() + 86400000));
  const q = { from: st.from || S.settings.base || 'RAK', to: st.to || '', date: st.date && st.date >= isoDate(new Date()) ? st.date : tomorrow,
    direct: st.direct !== false, via: st.via !== false, minCx: st.minCx || '1:00', maxCx: st.maxCx || '5:00' };
  const key = S.settings.adbKey || '';
  v.innerHTML = `<div class="card"><h2>Trouver un vol easyJet</h2>
      <div class="grid2"><label class="f">Départ<input id="tFrom" autocapitalize="characters" maxlength="4" value="${h(q.from)}"></label>
        <label class="f">Arrivée<input id="tTo" autocapitalize="characters" maxlength="4" value="${h(q.to)}" placeholder="ex. CDG"></label></div>
      <label class="f">Date de départ<input type="date" id="tDate" value="${q.date}"></label>
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px"><label class="check"><input type="checkbox" id="tDirect" ${q.direct ? 'checked' : ''}> Direct</label>
        <label class="check"><input type="checkbox" id="tVia" ${q.via ? 'checked' : ''}> Avec 1 escale</label></div>
      <div class="grid2" id="tCxBox"><label class="f">Correspondance mini (h:mm)<input id="tMin" inputmode="decimal" value="${h(q.minCx)}"></label>
        <label class="f">Correspondance maxi (h:mm)<input id="tMax" inputmode="decimal" value="${h(q.maxCx)}"></label></div>
      <button class="btn primary block" id="tGo">Rechercher</button>
      <div class="small muted" id="tState" style="margin-top:6px"></div>
      <details class="small" style="margin-top:8px" ${key ? '' : 'open'}><summary>Clé AeroDataBox (RapidAPI)${key ? ' : enregistrée' : ' : à configurer'}</summary>
        <div class="muted" style="margin:4px 0">Horaires publics des vols. Gratuit : créez un compte sur rapidapi.com, cherchez « AeroDataBox », abonnez-vous à l'offre gratuite (Basic), puis copiez votre « X-RapidAPI-Key ». Elle reste dans votre téléphone.</div>
        <input id="tKey" autocomplete="off" spellcheck="false" placeholder="X-RapidAPI-Key" value="${h(key)}"></details></div>
    <div id="tRes"></div>
    <div class="small muted" style="margin:0 2px 20px">Vols programmés easyJet (U2, EC, DS) d'après les horaires publics (AeroDataBox). Une escale au maximum ; correspondance non garantie (vols séparés). Heures locales de chaque aéroport, UTC en dessous.</div>`;
  const save = () => {
    Object.assign(st, { from: iata($('#tFrom').value), to: iata($('#tTo').value), date: $('#tDate').value, direct: $('#tDirect').checked, via: $('#tVia').checked, minCx: $('#tMin').value, maxCx: $('#tMax').value });
    try { localStorage.setItem('tripIn', JSON.stringify(st)); } catch (e) { /* */ }
  };
  const showCx = () => { $('#tCxBox').hidden = !$('#tVia').checked; };
  ['#tFrom', '#tTo', '#tDate', '#tMin', '#tMax'].forEach((k) => $(k).onchange = save);
  $('#tDirect').onchange = save;
  $('#tVia').onchange = () => { save(); showCx(); };
  showCx();
  $('#tKey').onchange = async (e) => { S.settings.adbKey = e.target.value.trim(); await saveSettings(); toast('Clé enregistrée'); };
  $('#tGo').onclick = async () => {
    save();
    const k = S.settings.adbKey;
    if (!k) { toast('Collez d\'abord votre clé AeroDataBox'); $('#tKey').focus(); return; }
    const from = st.from, to = st.to, date = st.date;
    if (!/^[A-Z0-9]{3}$/.test(from) || !/^[A-Z0-9]{3}$/.test(to) || from === to) { toast('Départ et arrivée : codes IATA (ex. RAK, CDG)'); return; }
    if (!st.direct && !st.via) { toast('Cochez direct et/ou escale'); return; }
    const minCx = parseHM(st.minCx, 60), maxCx = Math.max(parseHM(st.maxCx, 300), minCx);
    const wins = TRIP.plan({ from, to, date, via: st.via, maxCx });
    const cache = tripCache();
    const need = wins.filter(([c, a, , d]) => !cache[`${c}|${d}|${a}`]).length;
    $('#tState').textContent = `Recherche… (${need} requête${need > 1 ? 's' : ''}${need < wins.length ? `, ${wins.length - need} déjà en mémoire` : ''})`;
    $('#tRes').innerHTML = '';
    try {
      const deps = [], arrs = [];
      for (const [c, a, b, d] of wins) {
        const r = await TRIP.fetchWindow(c, a, b, d, k, cache);
        (d === 'Departure' ? deps : arrs).push(...r.flights);
      }
      tripCacheSave(cache);
      const its = TRIP.itineraries({ from, to, deps, arrs, direct: st.direct, via: st.via, minCx, maxCx });
      $('#tState').textContent = `${its.length} possibilité${its.length > 1 ? 's' : ''} · ${deps.length} départ(s) easyJet de ${from} ce jour-là`;
      $('#tRes').innerHTML = its.length ? its.map((it) => {
        const first = it.legs[0], last = it.legs[it.legs.length - 1];
        const tot = (last.on - first.off) / 60000;
        return `<div class="card"><div class="spread"><b>${locClock(first.offLocal)} → ${locClock(last.onLocal)}${locDay(last.onLocal) > locDay(first.offLocal) ? ' <span class="badge">J+1</span>' : ''}</b>
            <span class="badge ${it.legs.length === 1 ? 'ok' : ''}">${it.legs.length === 1 ? 'Direct' : '1 escale · ' + h(first.arr)}</span></div>
          <div class="small muted">Durée totale ${hhmm(tot)}${it.cx != null ? ` · correspondance ${hhmm(it.cx)} à ${h(first.arr)}` : ''}</div>
          <table class="t" style="margin-top:6px">${it.legs.map((l) => `<tr><td><b>${h(l.no)}</b><div class="small muted">${h(l.model)}</div></td>
            <td>${h(l.dep)} <b>${locClock(l.offLocal)}</b><div class="small muted">${isoClock(new Date(l.off))} UTC</div></td>
            <td>${h(l.arr)} <b>${locClock(l.onLocal)}</b><div class="small muted">${isoClock(new Date(l.on))} UTC</div></td></tr>`).join('')}</table></div>`;
      }).join('') : `<div class="card"><div class="empty">Aucun vol easyJet trouvé${st.via ? ' (direct ou avec une escale dans la fenêtre de correspondance)' : ' en direct'} le ${fmtDate(date)}.<br>Essayez une autre date${st.via ? ' ou élargissez la correspondance' : ' ou cochez « Avec 1 escale »'}.</div></div>`;
    } catch (e) {
      tripCacheSave(cache);
      $('#tState').textContent = 'Recherche impossible : ' + e.message + (navigator.onLine ? '' : ' (pas de réseau)');
    }
  };
}

const EFB_SECS = [['conv', 'Conversions'], ['alt', 'Altimétrie'], ['tab', 'Tables'], ['spd', 'Vitesses / Mach'], ['wind', 'Vent'], ['desc', 'Descente'], ['fuel', 'Carburant']];
function efbStore() {
  if (!S.efbIn) { try { S.efbIn = JSON.parse(localStorage.getItem('efbIn') || '{}'); } catch (e) { S.efbIn = {}; } }
  return S.efbIn;
}
function efbSave() { try { localStorage.setItem('efbIn', JSON.stringify(S.efbIn)); } catch (e) { /* private mode */ } }
const efbNum = (x) => { const n = parseFloat(String(x ?? '').trim().replace(',', '.')); return isNaN(n) ? null : n; };
const fx = (n, d = 0) => n == null || !isFinite(n) ? '—' : n.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

/** A calculator card: fields [[key, label, default, placeholder]], calc(values) → html of results. */
function efbCard(id, title, fields, calc, note) {
  const st = efbStore();
  return { id, calc, fields, html: `<div class="card" data-efb="${id}"><h2>${title}</h2>
    <div class="grid2">${fields.map(([k, l, def]) => `<label class="f">${l}<input inputmode="decimal" data-k="${id}.${k}" value="${h(String(st[id + '.' + k] ?? def))}"></label>`).join('')}</div>
    <div class="efbr" id="r-${id}"></div>${note ? `<div class="small muted" style="margin-top:6px">${note}</div>` : ''}</div>` };
}
function efbBind(cards) {
  const st = efbStore();
  const run = (c) => {
    const val = {};
    for (const [k, , def] of c.fields) val[k] = efbNum(st[c.id + '.' + k] ?? def);
    let out;
    try { out = c.calc(val); } catch (e) { out = '<span class="muted">Valeurs incomplètes</span>'; }
    $('#r-' + c.id).innerHTML = out;
  };
  cards.forEach(run);
  $$('[data-k]').forEach((el) => el.oninput = () => {
    st[el.dataset.k] = el.value; efbSave();
    const c = cards.find((x) => x.id === el.dataset.k.split('.')[0]);
    if (c) run(c);
  });
}
const resRows = (rows) => `<table class="t" style="margin-top:4px">${rows.map(([l, v]) => `<tr><td>${l}</td><td><b>${v}</b></td></tr>`).join('')}</table>`;

function viewEfb(v) {
  if (S.efbSec == null) { try { S.efbSec = localStorage.getItem('efbSec'); } catch (e) { /* */ } }
  const sec = S.efbSec || 'conv';
  try { localStorage.setItem('efbSec', sec); } catch (e) { /* */ }
  let body = '', cards = [];
  if (sec === 'conv') {
    const cat = S.efbCat || 'masse';
    const st = efbStore();
    const U = EFB.UNITS[cat];
    const base = st['conv.' + cat] || { u: U.units[0][0], v: '1' };
    body = `<div class="card"><label class="f">Grandeur<select id="convCat">${Object.entries(EFB.UNITS).map(([k, x]) => `<option value="${k}" ${k === cat ? 'selected' : ''}>${x.label}</option>`).join('')}</select></label>
      ${U.units.map(([u, l]) => `<label class="f">${l}${l === u || l.startsWith('°') ? '' : ` (${u})`}<input inputmode="decimal" data-u="${u}"></label>`).join('')}
      <div class="small muted">Tapez une valeur dans n'importe quelle case : les autres se convertissent.</div></div>`;
    v.innerHTML = efbHead(sec) + body;
    const fill = (from, val) => {
      const n = efbNum(val);
      $$('[data-u]').forEach((el) => {
        if (el.dataset.u === from) return;
        const r = EFB.convert(cat, n, from, el.dataset.u);
        el.value = n == null ? '' : String(+r.toPrecision(Math.abs(r) >= 1e5 ? 8 : 6)).replace('.', ',');
      });
    };
    $(`[data-u="${base.u}"]`).value = base.v;
    fill(base.u, base.v);
    $$('[data-u]').forEach((el) => el.oninput = () => { st['conv.' + cat] = { u: el.dataset.u, v: el.value }; efbSave(); fill(el.dataset.u, el.value); });
    $('#convCat').onchange = (e) => { S.efbCat = e.target.value; render(); };
    efbHeadBind();
    return;
  }
  if (sec === 'tab') {
    const st = efbStore();
    const g = (k, d) => { const n = efbNum(st['tab.' + k]); return n == null ? d : n; };
    const elev = g('elev', 0), lvl = g('lvl', 3000);
    const devs = [-30, -20, -10, 0, 10, 20, 30];
    const heights = [200, 300, 500, 700, 1000, 1500, 2000, 3000, 4000, 5000];
    const temps = [30, 20, 10, 0, -10, -20, -30, -40, -50];
    const qnhs = [1050, 1045, 1040, 1035, 1030, 1025, 1020, 1015, 1010, 1005, 1000, 995, 990, 985, 980, 975, 970, 965, 960];
    const sg = (n) => { n = Math.round(n) || 0; return (n > 0 ? '+' : '') + fx(n); };
    const tbl = (head, rows) => `<div class="scrollx"><table class="t efbt"><tr>${head.map((x) => `<th>${x}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c, i) => i ? `<td>${c}</td>` : `<th>${c}</th>`).join('')}</tr>`).join('')}</table></div>`;
    const isaAero = EFB.isaTemp(elev);
    body = `<div class="card"><h2>Correction de température (ft à ajouter)</h2>
      <label class="f">Élévation du terrain (ft)<input inputmode="decimal" data-t="elev" value="${h(String(st['tab.elev'] ?? 0))}"></label>
      <div class="small muted" style="margin-bottom:6px">Lignes : température au terrain. Colonnes : hauteur au-dessus du terrain (altitude publiée − élévation). Formule OACI PANS-OPS. ISA au terrain : ${fx(isaAero, 1)} °C.</div>
      ${tbl(['T° terrain', ...heights.map((x) => fx(x))], temps.map((tt) => [`${tt > 0 ? '+' : ''}${tt} °C`, ...heights.map((hh) => { const c = EFB.tempCorrection(hh, tt, elev); return `<span style="color:${c > 0.5 ? 'var(--danger)' : c < -0.5 ? 'var(--ok)' : 'inherit'}">${sg(Math.round(c / 10) * 10)}</span>`; })]))}
      <div class="small muted" style="margin-top:6px">Rouge (+) : plus froid qu'ISA, vous êtes plus bas que l'altimètre : ajoutez la valeur aux altitudes minimales. Vert (−) : plus chaud qu'ISA, vous êtes plus haut (ne rien retrancher des minimums). Arrondi à 10 ft.</div></div>
    <div class="card"><h2>Passage 1013 → QNH et température (Δh)</h2>
      <label class="f">Lecture altimètre calé 1013 (ft)<input inputmode="decimal" data-t="lvl" value="${h(String(st['tab.lvl'] ?? 3000))}"></label>
      <div class="small muted" style="margin-bottom:6px">Lignes : QNH. Colonnes : écart ISA (SAT à ce niveau entre parenthèses). Valeur : altitude vraie au-dessus de la mer − lecture à 1013. La colonne ISA 0 est le simple changement de calage (identique à tous les niveaux).</div>
      ${tbl(['QNH', ...devs.map((d) => `ISA ${d > 0 ? '+' : ''}${d}<div class="small muted">(${fx(EFB.isaTemp(lvl) + d)} °C)</div>`)], qnhs.map((q) => [String(q), ...devs.map((d) => {
        const zq = EFB.altimeterReset(lvl, 1013.25, q);
        const r = EFB.trueAltitude(zq, q, EFB.isaTemp(lvl) + d);
        const dv = Math.round((r.alt - lvl) / 10) * 10;
        return `<span style="color:${dv < 0 ? 'var(--danger)' : 'inherit'}">${sg(dv)}</span>`;
      })]))}
      <div class="small muted" style="margin-top:6px">+ : vous êtes plus haut que la lecture à 1013. Rouge (−) : plus bas que lu, attention au relief. Arrondi à 10 ft. Pour 1 500 ft lus à 1013 avec QNH 1033 en ISA : ${sg(Math.round((EFB.altimeterReset(1500, 1013.25, 1033) - 1500) / 10) * 10)} ft.</div></div>`;
    v.innerHTML = efbHead(sec) + body;
    $$('[data-t]').forEach((el) => el.onchange = () => { st['tab.' + el.dataset.t] = el.value; efbSave(); render(); });
    efbHeadBind();
    return;
  }
  if (sec === 'alt') {
    cards = [
      efbCard('pa', 'Altitude pression / densité', [['elev', 'Altitude / élévation (ft)', 0], ['qnh', 'QNH (hPa)', 1013], ['oat', 'Température (°C)', 15]], (x) => {
        const pa = EFB.paFromQnh(x.elev, x.qnh), isa = EFB.isaTemp(pa);
        return resRows([['Altitude pression', fx(pa) + ' ft'], ['QFE', fx(EFB.qfeFromQnh(x.qnh, x.elev), 1) + ' hPa'], ['Température ISA', fx(isa, 1) + ' °C'],
          ['Écart ISA', (x.oat - isa >= 0 ? 'ISA +' : 'ISA ') + fx(x.oat - isa, 1)], ['Altitude densité', fx(EFB.densityAltitude(pa, x.oat)) + ' ft']]);
      }),
      efbCard('ta', 'Altitude vraie', [['read', 'Lecture altimètre (ft)', 1500], ['set', 'Calage affiché (hPa)', 1013], ['qnh', 'QNH réel (hPa)', 1033], ['oat', 'Température extérieure SAT (°C)', 15]], (x) => {
        const std = (v) => (v === 1013 ? 1013.25 : v);
        const zq = EFB.altimeterReset(x.read, std(x.set), std(x.qnh));
        const r = EFB.trueAltitude(zq, std(x.qnh), x.oat);
        const rows = [];
        if (Math.abs(x.set - x.qnh) >= 0.5) rows.push(['Effet du calage (' + fx(x.set) + ' → ' + fx(x.qnh) + ')', (zq - x.read >= 0 ? '+' : '') + fx(zq - x.read) + ' ft  (= ' + fx(zq) + ' ft en ISA)']);
        rows.push(['Effet de la température (ISA ' + (r.dT >= 0 ? '+' : '') + fx(r.dT, 1) + ')', (r.corr >= 0 ? '+' : '') + fx(r.corr) + ' ft']);
        rows.push(['Altitude pression', fx(r.pa) + ' ft']);
        rows.push(['Règles pratiques (30 ft/hPa, 4 %/10 °C)', fx((x.read + (x.qnh - x.set) * 30) * (1 + 0.004 * r.dT)) + ' ft']);
        return `<div class="big" style="margin-top:6px">${fx(r.alt)} ft <span class="small muted">au-dessus de la mer</span></div>` + resRows(rows);
      }, 'Calage affiché = ce qui est réglé sur l\'altimètre (1013 si calage standard, ou le QNH). Si vous êtes calé au bon QNH, mettez la même valeur dans les deux cases : seule la température corrige alors la lecture. On suppose le même écart ISA (mesuré à votre niveau) jusqu\'à la mer.'),
      efbCard('qfe', 'QFE → QNH', [['qfe', 'QFE (hPa)', 990], ['elev', 'Élévation (ft)', 500]], (x) =>
        resRows([['QNH', fx(EFB.qnhFromQfe(x.qfe, x.elev), 1) + ' hPa'], ['QNH (inHg)', fx(EFB.qnhFromQfe(x.qfe, x.elev) / EFB.INHG, 2)]])),
      efbCard('fl', 'Niveau de vol en ISA', [['fl', 'Niveau de vol (FL)', 350], ['oat', 'SAT réelle (°C, facultatif)', '']], (x) => {
        const pa = x.fl * 100, isa = EFB.isaTemp(pa);
        const rows = [['Altitude pression', fx(pa) + ' ft · ' + fx(pa * EFB.FT) + ' m'], ['Pression statique', fx(EFB.isaPressure(pa), 1) + ' hPa'], ['Température ISA', fx(isa, 1) + ' °C']];
        if (x.oat != null) rows.push(['Écart ISA', (x.oat - isa >= 0 ? 'ISA +' : 'ISA ') + fx(x.oat - isa, 1)]);
        return resRows(rows);
      }),
      efbCard('cold', 'Correction de température froide (OACI)', [['elev', 'Élévation terrain (ft)', 0], ['t', 'Température terrain (°C)', -10], ['alt', 'Altitude publiée (ft)', 3000]], (x) => {
        const hgt = Math.max(0, x.alt - x.elev), c = EFB.coldTempCorrection(hgt, x.t, x.elev);
        return resRows([['Hauteur au-dessus du terrain', fx(hgt) + ' ft'], ['Correction', '+ ' + fx(c) + ' ft'], ['Altitude corrigée', fx(x.alt + c) + ' ft (arrondir au-dessus)']]);
      }, 'Formule PANS-OPS (Doc 8168). Appliquez la procédure de l\'exploitant (OM-A / OM-B) pour le seuil de température et l\'arrondi.'),
    ];
  }
  if (sec === 'spd') {
    cards = [
      efbCard('cas', 'CAS → TAS / Mach', [['cas', 'CAS (kt)', 250], ['fl', 'Niveau (FL)', 100], ['sat', 'SAT (°C, vide = ISA)', '']], (x) => {
        const pa = x.fl * 100, sat = x.sat ?? EFB.isaTemp(pa), m = EFB.machFromCas(x.cas, pa);
        return resRows([['Mach', fx(m, 3)], ['TAS', fx(EFB.tasFromMach(m, sat)) + ' kt'], ['EAS', fx(EFB.easFromCas(x.cas, pa)) + ' kt'], ['TAT', fx(EFB.tatFromSat(sat, m), 1) + ' °C']]);
      }),
      efbCard('mach', 'Mach → TAS / CAS', [['m', 'Mach', 0.78], ['fl', 'Niveau (FL)', 370], ['sat', 'SAT (°C, vide = ISA)', '']], (x) => {
        const pa = x.fl * 100, sat = x.sat ?? EFB.isaTemp(pa);
        return resRows([['TAS', fx(EFB.tasFromMach(x.m, sat)) + ' kt'], ['CAS', fx(EFB.casFromMach(x.m, pa)) + ' kt'], ['Vitesse du son', fx(EFB.soundSpeed(sat)) + ' kt'], ['TAT', fx(EFB.tatFromSat(sat, x.m), 1) + ' °C']]);
      }),
      efbCard('tas', 'TAS → Mach / CAS', [['tas', 'TAS (kt)', 450], ['fl', 'Niveau (FL)', 350], ['sat', 'SAT (°C, vide = ISA)', '']], (x) => {
        const pa = x.fl * 100, sat = x.sat ?? EFB.isaTemp(pa);
        return resRows([['Mach', fx(EFB.machFromTas(x.tas, sat), 3)], ['CAS', fx(EFB.casFromTas(x.tas, pa, sat)) + ' kt']]);
      }),
      efbCard('tat', 'TAT ↔ SAT ↔ Mach', [['tat', 'TAT (°C)', -30], ['sat', 'SAT (°C, vide = calculée)', ''], ['m', 'Mach (vide = calculé)', 0.78]], (x) => {
        if (x.tat != null && x.sat != null) {
          const m = EFB.machFromTatSat(x.tat, x.sat);
          return resRows([['Mach', fx(m, 3)], ['TAS', fx(EFB.tasFromMach(m, x.sat)) + ' kt']]);
        }
        const sat = EFB.satFromTat(x.tat, x.m);
        return resRows([['SAT', fx(sat, 1) + ' °C'], ['TAS', fx(EFB.tasFromMach(x.m, sat)) + ' kt']]);
      }, 'TAT / SAT = 1 + 0,2 × M² (températures en kelvin), soit M = √(5 × (TAT / SAT − 1)) et SAT = TAT / (1 + 0,2 M²). Avec TAT et SAT remplies, le Mach est calculé ; sinon la SAT à partir de TAT et Mach. Facteur de récupération pris égal à 1.'),
      efbCard('xover', 'Altitude de transition CAS / Mach (crossover)', [['cas', 'CAS (kt)', 300], ['m', 'Mach', 0.78]], (x) => {
        const a = EFB.crossoverAltitude(x.cas, x.m);
        return resRows([['Crossover', fx(a) + ' ft (FL' + String(Math.round(a / 100)).padStart(3, '0') + ')']]);
      }),
    ];
  }
  if (sec === 'wind') {
    cards = [
      efbCard('rw', 'Composantes de vent piste', [['rwy', 'QFU / cap piste (°)', 270], ['dir', 'Vent de (°)', 300], ['spd', 'Vitesse vent (kt)', 20], ['gust', 'Rafales (kt, facultatif)', '']], (x) => {
        const c = EFB.windComponents(x.rwy, x.dir, x.spd);
        const rows = [[c.head >= 0 ? 'Vent de face' : 'Vent arrière', fx(Math.abs(c.head)) + ' kt'], ['Vent traversier', fx(Math.abs(c.cross)) + ' kt ' + (c.cross >= 0 ? 'de la droite' : 'de la gauche')]];
        if (x.gust) { const g = EFB.windComponents(x.rwy, x.dir, x.gust); rows.push(['Traversier en rafale', fx(Math.abs(g.cross)) + ' kt']); rows.push([g.head >= 0 ? 'Face en rafale' : 'Arrière en rafale', fx(Math.abs(g.head)) + ' kt']); }
        return resRows(rows);
      }, 'Le QFU à utiliser est le cap magnétique de la piste si le vent est donné magnétique (ATIS / tour), vrai si METAR / TAF.'),
      efbCard('tri', 'Triangle des vitesses', [['crs', 'Route (°)', 0], ['tas', 'TAS (kt)', 450], ['dir', 'Vent de (°)', 270], ['spd', 'Vitesse vent (kt)', 80]], (x) => {
        const r = EFB.windTriangle(x.crs, x.tas, x.dir, x.spd);
        return resRows([['Cap à tenir', fx(r.hdg) + '°'], ['Dérive', fx(Math.abs(r.wca), 1) + '° ' + (r.wca >= 0 ? 'à droite' : 'à gauche')], ['Vitesse sol', fx(r.gs) + ' kt']]);
      }),
    ];
  }
  if (sec === 'desc') {
    cards = [
      efbCard('rod', 'Taux de descente', [['gs', 'Vitesse sol (kt)', 140], ['ang', 'Pente (°)', 3]], (x) =>
        resRows([['Vz', fx(EFB.rodFor(x.gs, x.ang)) + ' ft/min'], ['Pente', fx(Math.tan(x.ang * Math.PI / 180) * 100, 1) + ' %'], ['Par NM', fx(EFB.rodFor(60, x.ang)) + ' ft/NM']])),
      efbCard('tod', 'Début de descente', [['from', 'Altitude actuelle (ft)', 37000], ['to', 'Altitude visée (ft)', 3000], ['ang', 'Pente (°)', 3], ['gs', 'Vitesse sol moyenne (kt)', 300]], (x) => {
        const hgt = x.from - x.to, d = EFB.distanceFor(hgt, x.ang);
        return resRows([['Distance', fx(d) + ' NM'], ['Règle des 3', fx(hgt / 1000 * 3) + ' NM'], ['Durée', fmtHM(Math.round(d / x.gs * 60))], ['Vz moyenne', fx(EFB.rodFor(x.gs, x.ang)) + ' ft/min']]);
      }),
      efbCard('path', 'Pente requise', [['hgt', 'Hauteur à perdre (ft)', 10000], ['dist', 'Distance (NM)', 30], ['gs', 'Vitesse sol (kt)', 250]], (x) => {
        const a = EFB.pathAngle(x.hgt, x.dist);
        return resRows([['Pente', fx(a, 2) + '°'], ['Vz nécessaire', fx(EFB.rodFor(x.gs, a)) + ' ft/min']]);
      }),
      efbCard('tsd', 'Temps, vitesse, distance', [['dist', 'Distance (NM)', 100], ['gs', 'Vitesse sol (kt)', 420]], (x) =>
        resRows([['Temps', fmtHM(Math.round(x.dist / x.gs * 60))], ['NM / min', fx(x.gs / 60, 2)]])),
    ];
  }
  if (sec === 'fuel') {
    cards = [
      efbCard('upl', 'Contrôle d\'avitaillement', [['req', 'Carburant au départ (kg)', 8000], ['rem', 'Restant avant plein (kg)', 2500], ['dens', 'Densité (kg/L)', 0.8], ['upl', 'Avitaillé (L, facultatif)', '']], (x) => {
        const need = x.req - x.rem, l = need / x.dens;
        const rows = [['À avitailler', fx(need) + ' kg'], ['Soit', fx(l) + ' L · ' + fx(l / EFB.USG) + ' USG']];
        if (x.upl) { const kg = x.upl * x.dens, diff = (kg - need) / need * 100; rows.push(['Avitaillé', fx(kg) + ' kg']); rows.push(['Écart', (diff >= 0 ? '+' : '') + fx(diff, 1) + ' %']); }
        return resRows(rows);
      }, 'Comparez l\'écart à la tolérance de l\'OM-B / FCOM.'),
      efbCard('dens', 'Masse ↔ volume', [['kg', 'Masse (kg)', 1000], ['dens', 'Densité (kg/L)', 0.8]], (x) =>
        resRows([['Volume', fx(x.kg / x.dens) + ' L'], ['', fx(x.kg / x.dens / EFB.USG) + ' USG · ' + fx(x.kg / x.dens / EFB.IMPG) + ' IG'], ['Masse', fx(x.kg / EFB.LB) + ' lb']])),
    ];
  }
  v.innerHTML = efbHead(sec) + cards.map((c) => c.html).join('') + '<div class="small muted" style="margin:0 2px 20px">Atmosphère standard OACI. Outil d\'aide : en opération, les documents et le FMS / EFB de la compagnie font foi.</div>';
  efbHeadBind();
  efbBind(cards);
}
function efbHead(sec) {
  return `<div class="seg" style="margin-bottom:10px">${EFB_SECS.map(([k, l]) => `<button data-es="${k}" class="${sec === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}
function efbHeadBind() { $$('[data-es]').forEach((b) => b.onclick = () => { S.efbSec = b.dataset.es; render(); }); }

function viewFtl(v) {
  const t = now();
  const flt = S.duties.filter((d) => d.code === 'FLT' && d.start).sort((a, b) => a.start - b.start);
  const cand = flt.find((d) => (d.end || d.start) > t - 6 * 3600000) || flt[flt.length - 1];
  const A = S.ftlAns || (S.ftlAns = {});
  if (A.report == null && cand) {
    A.report = pad2(Math.floor(localMinutes(cand.start, baseTz()) / 60)) + ':' + pad2(localMinutes(cand.start, baseTz()) % 60);
    A.reportUtc = cand.start;
    const x = fdpInfo(cand);
    A.sectors = x ? x.sectors : 2;
  }
  const q = (id, label, opts) => `<div class="card"><div style="font-weight:600;margin-bottom:8px">${label}</div><div class="seg">${opts.map(([v2, l]) => `<button data-q="${id}" data-v="${v2}" class="${A[id] === v2 ? 'on' : ''}">${l}</button>`).join('')}</div></div>`;
  let html = `<div class="card"><h2>Captain discretion</h2><div class="small muted">Répondez aux questions : le calcul s'affine à chaque réponse. Base : Pilot Booklet SNPL (OMA 7.2, Table I.3 / J.2).</div></div>`;
  html += `<div class="card"><div style="font-weight:600;margin-bottom:8px">1. Heure de report (heure locale du lieu de report) et nombre de secteurs</div>
    <div class="grid2"><label class="f">Report (local)<input type="time" id="fqRep" value="${h(A.report || '')}"></label>
    <label class="f">Secteurs (prévus + ajoutés)<input type="number" id="fqSec" min="1" max="10" value="${A.sectors || 2}"></label></div>
    ${cand ? `<div class="small muted">Prérempli avec votre duty du ${fmtDate(cand.date)} (report ${isoClock(new Date(cand.start))} UTC).</div>` : ''}</div>`;
  html += q('ext', '2. Le FDP est-il un FDP étendu (lettre « e » sur le roster) ?', [['no', 'Non'], ['yes', 'Oui (Table J.2)']]);
  let verdict = '', stop = false;
  if (A.ext) {
    html += q('known', '3. Le retard était-il connu au moment du report (visible dans AIMS / eCrew) ?', [['no', 'Non, imprévu'], ['yes', 'Oui, connu']]);
    if (A.known === 'yes') { stop = true; verdict = `<div class="warnbox"><b>Discrétion impossible.</b> Un retard connu au report ne permet pas d'étendre le FDP max. Demandez un report différé (delayed reporting) ou une modification ; un équipage ne doit pas se présenter en sachant que la discrétion sera nécessaire.</div>`; }
  }
  if (A.known === 'no') {
    html += q('fit', "4. L'équipage est-il apte (pas de fatigue excessive) ?", [['yes', 'Oui'], ['no', 'Non']]);
    if (A.fit === 'no') { stop = true; verdict = `<div class="warnbox"><b>Pas de discrétion.</b> Annoncez à crewing : « The crew is not fit to extend FDP, I can not exercise my commander's discretion today. » Fatigue report recommandé.</div>`; }
  }
  if (A.fit === 'yes') {
    html += q('sb', '5. Le duty a-t-il commencé par une réserve ?', [['none', 'Non'], ['home', 'Réserve domicile'], ['astb', 'Airport standby (salle de repos)'], ['adty', 'Airport duty (ADTY)']]);
    if (A.sb && A.sb !== 'none') {
      html += `<div class="card"><div style="font-weight:600;margin-bottom:8px">5 bis. Début de la ${A.sb === 'home' ? 'réserve domicile' : A.sb === 'astb' ? 'réserve aéroport' : 'airport duty'} (heure locale)</div>
        <label class="f">Début<input type="time" id="fqSbStart" value="${h(A.sbStart || '')}"></label>
        ${A.sb === 'home' ? `<label class="check"><input type="checkbox" id="fqSbShort" ${A.sbShort ? 'checked' : ''}> Appelé 2 h ou moins avant le report, réserve et report entre 22:00 et 08:00</label>` : ''}</div>`;
    }
  }
  if (A.sb) {
    html += q('air', "6. Au moment où le dépassement apparaît, êtes-vous déjà en vol sur le dernier secteur ?", [['no', 'Non (au sol)'], ['yes', 'Oui, après décollage']]);
  }
  // computation
  const rep = A.report ? hm(A.report) : null;
  const sec = +A.sectors || 2;
  let calc = '';
  if (rep != null && A.ext) {
    const ext = A.ext === 'yes';
    const m0 = maxFdp(ftlTable(), rep, sec, ext);
    const m = { ...m0 };
    // OM-A 7.1.9 (Austrian AOC): standby before the FDP
    let base = rep, sbNote = '';
    const S0 = A.sbStart ? hm(A.sbStart) : null;
    if (A.sb && A.sb !== 'none' && S0 != null) {
      const D = ((rep - S0) % 1440 + 1440) % 1440; // standby duration until report
      const inNight = (t) => { const x = ((t % 1440) + 1440) % 1440; return x >= 1320 || x < 480; };
      if (A.sb === 'home') {
        let counted = D;
        const nightCase = A.sbShort && inNight(S0) && inNight(rep);
        if (nightCase) {
          // time between 23:00 and 07:00 does not count towards the reduction (OM-A 7.1.9.3 §9)
          let night = 0;
          for (let t = 0; t < D; t++) { const x = (S0 + t) % 1440; if (x >= 1380 || x < 420) night++; }
          counted = D - night;
        }
        const band = nightCase ? m0.min : Math.min(m0.min, maxFdp(ftlTable(), S0, sec, ext).min);
        const red = Math.max(0, counted - 360);
        m.min = band - red;
        sbNote = `Réserve domicile depuis ${A.sbStart} (${fmtHM(D)} jusqu'au report). ${nightCase ? 'Appel court de nuit : le FDP est déterminé par l\'heure de report et les heures 23:00-07:00 ne comptent pas. ' : `Tranche horaire : la plus limitante entre le début de réserve et le report (${fmtHM(band)}). `}${red ? `Réserve au-delà de 6 h : FDP max réduit de ${fmtHM(red)}.` : 'Report dans les 6 premières heures : pas de réduction.'}${D > 480 ? ' Attention : réserve domicile planifiée 8 h maximum.' : ''} Limite : réserve domicile + airport duty 12 h 30, et pas plus de 18 h éveillé.`;
      } else if (A.sb === 'astb') {
        const red = Math.max(0, D - 240);
        const cap = 960 - D;
        m.min = Math.min(m0.min - red, cap);
        sbNote = `Airport standby depuis ${A.sbStart} (${fmtHM(D)}). ${red ? `Au-delà de 4 h : FDP max réduit de ${fmtHM(red)}. ` : 'Moins de 4 h : pas de réduction. '}Airport standby + FDP limités à 16 h${m.min === cap ? ' : c\'est cette limite qui s\'applique' : ''}.`;
      } else {
        base = S0 <= rep ? S0 : S0 - 1440;
        m.min = maxFdp(ftlTable(), S0, sec, ext).min;
        sbNote = `Airport duty depuis ${A.sbStart} : le FDP compte en entier depuis le début de l'ADTY et sa tranche horaire est celle du début de l'ADTY (OM-A 7.1.9.2 / 7.1.9.4.1.2).`;
      }
    }
    const endMax = base + m.min, endDisc = endMax + DISCRETION_MAX;
    const clk = (x) => pad2(Math.floor(((x % 1440) + 1440) % 1440 / 60)) + ':' + pad2(((x % 1440) + 1440) % 1440 % 60) + (x >= 1440 ? ' (J+1)' : '');
    calc = `<div class="card"><h2>Résultat</h2>
      <div class="spread"><span>FDP max ${ext && !m.na ? '(J.2 étendu)' : '(I.3)'} · report ${A.report} · ${sec} secteur(s)${m.min !== m0.min ? ` · après réserve (table : ${fmtHM(m0.min)})` : ''}</span><b class="num">${fmtHM(m.min)}</b></div>
      ${sbNote ? `<div class="small muted" style="margin:4px 0 6px">${h(sbNote)}</div>` : ''}
      <div class="spread"><span>Entrée en discrétion à (on-block)</span><b class="num">${clk(endMax)} local</b></div>
      <div class="spread"><span>Fin de la discrétion max (+2 h)</span><b class="num">${clk(endDisc)} local</b></div>
      <div class="spread"><span>Fin de duty correspondante (+30 min)</span><span class="num">${clk(endDisc + POST_FLIGHT)} local</span></div>
      ${ext && m.na ? `<div class="warnbox small" style="margin-top:8px"><b>Pas de FDP étendu possible</b> (Table J.2 : N/A ${sec > 2 ? 'au-delà de 2 secteurs planifiés' : 'pour un report ' + h(A.report)}) : le FDP max reste celui de la Table I.3.${sec > 2 ? " D'autres secteurs ne sont possibles qu'en cas d'imprévu survenu après le début du FDP." : ''}</div>` : ''}
      ${A.sb && A.sb !== 'none' && S0 == null ? '<div class="warnbox small" style="margin-top:8px">Indiquez l\'heure de début de la réserve (question 5 bis) pour appliquer les règles OM-A 7.1.9.</div>' : ''}
      ${A.air === 'yes' ? '<div class="warnbox small" style="margin-top:8px"><b>Dernier secteur déjà en vol :</b> si les 2 h sont dépassées à cause d\'un imprévu après le décollage, le vol peut continuer vers la destination prévue ou le dégagement.</div>' : ''}
      <h3 style="font-size:14px;margin:12px 0 4px">Avant de décider (OM-A 7.2.1 / 7.2.2)</h3>
      <ul class="small" style="margin:0;padding-left:18px">
        <li>Consulter <b>tout l'équipage</b> sur son niveau de vigilance.</li>
        <li>Facteurs à peser : WOCL (02:00-05:59), météo, complexité de l'opération ou de l'aéroport (catégorie C, ATC chargé), panne avion, vol avec training ou supervision, nombre de secteurs, rythme circadien perturbé, état individuel (temps éveillé, charge de travail).</li>
        <li>Maximum <b>+2 h</b> au-delà du FDP max (Table I.3, ou J.2 si FDP étendu).</li>
      </ul>
      <h3 style="font-size:14px;margin:12px 0 4px">Après la discrétion</h3>
      <ul class="small" style="margin:0;padding-left:18px">
        <li><b>EDR</b> à la fin du duty où la discrétion a eu lieu, ou au début du duty suivant ; si l'EDR n'est pas disponible, <b>CDR</b> (DocuNet › Forms). Indiquez la cause (retard, marge faible, réserve…).</li>
        <li>Discrétion de plus de 1 h : le rapport est transmis par easyJet à l'autorité. Chambre d'hôtel à l'aéroport sur demande au-delà de 1 h (Table I.3) ou de 14 h de duty.</li>
        <li>Le repos suivant peut être réduit par discrétion, mais <b>jamais sous 10 h à l'hôtel</b> (OM-A 7.2.3) ; EDR à la fin du duty concerné.</li>
        <li>Fin de duty après 00:00 locale avant un jour off → WIDO (DDO jusqu'à 01:29, IDO à partir de 01:30).</li>
      </ul></div>`;
  }
  html += (stop ? verdict : '') + calc;
  // Minimum rest after the duty (OM-A 7.1.11.1 / 7.1.11.2 / 7.2.3)
  {
    const dEnd = A.dutyEnd ? hm(A.dutyEnd) : null;
    let restHtml = '';
    if (rep != null && dEnd != null) {
      const start = (A.sb === 'adty' && A.sbStart) ? hm(A.sbStart) : rep;
      const dur = ((dEnd - start) % 1440 + 1440) % 1440 || 1440;
      const away = A.restAway === 'away';
      const minRest = Math.max(dur, away ? 600 : 720);
      const clk = (x) => pad2(Math.floor(((x % 1440) + 1440) % 1440 / 60)) + ':' + pad2(((x % 1440) + 1440) % 1440 % 60);
      restHtml = `<div class="spread"><span>Durée du duty (report → fin)</span><b class="num">${fmtHM(dur)}</b></div>
        <div class="spread"><span>Repos minimum ${away ? 'hors base (≥ duty, 10 h mini)' : 'à la base (≥ duty, 12 h mini)'}</span><b class="num">${fmtHM(minRest)}</b></div>
        <div class="spread"><span>Prochain report au plus tôt</span><b class="num">${clk(dEnd + minRest)} local${dEnd + minRest >= 1440 ? ' (J+1)' : ''}</b></div>
        <div class="spread"><span>Avec discrétion du commandant (hôtel)</span><span class="num">10:00 mini → ${clk(dEnd + 600)} local</span></div>
        ${away ? '<div class="small muted" style="margin-top:4px">Hors base : le repos inclut 8 h de sommeil ; trajet hôtel > 30 min → repos augmenté de 2 fois l\'excédent.</div>' : ''}`;
    }
    html += `<div class="card"><h2>Repos après le duty</h2>
      <div class="grid2"><label class="f">Fin de duty (heure locale)<input type="time" id="fqEnd" value="${h(A.dutyEnd || '')}"></label>
      <label class="f">Repos<select id="fqAway"><option value="base" ${A.restAway !== 'away' ? 'selected' : ''}>À la base</option><option value="away" ${A.restAway === 'away' ? 'selected' : ''}>Hors base</option></select></label></div>
      ${restHtml || '<div class="small muted">Saisissez l\'heure de fin de duty (on-block + 30 min).</div>'}</div>`;
  }
  html += `<details class="card"><summary class="small"><b>Autres discrétions du commandant</b> (OM-A 7.2.4 à 7.2.6, Austrian AOC)</summary>
    <div class="small" style="margin-top:8px">
      <p><b>Réduire le FDP</b> (fatigue, imprévu) : décision pour tout l'équipage. Prévenir l'ICC dès que possible, EDR sous 24 h (sinon CDR), le Senior Crewing Officer est informé. Un membre seul qui ne peut finir suit la procédure FRMS 4.7.</p>
      <p><b>Augmenter le repos</b> : décision pour l'équipage ayant fait le même FDP. Prévenir l'ICC avant la fin du duty (pendant les 30 min post-vol), EDR sous 24 h (sinon CDR), le Senior Crewing Officer est informé.</p>
      <p><b>Dépasser les cumuls de duty</b> (7.1.6.1 : 60 h / 7 j, 110 h / 14 j, 190 h / 28 j ; et repos de récupération 7.1.11.3) seulement si : le dépassement n'est apparu qu'après le début du FDP, l'usage est exceptionnel, le commandant l'a accepté en connaissance de cause, et l'équipage redevient conforme avant tout nouveau FDP. CDR obligatoire (conservé 24 mois).</p>
      <p><b>Dépasser les règles FRM Crew Roster</b> (section 7.4) : possible jusqu'aux limites du FTL Core Scheme, avec l'accord du membre d'équipage.</p>
    </div></details>`;
  html += `<details class="card"><summary class="small"><b>Table I.3 utilisée</b> — DocuNet, Maximum Daily FDP Document</summary>
    <div class="small muted" style="margin:8px 0">Équipages basés en France, Allemagne et Italie. Début du FDP en heure locale ; colonnes = nombre de secteurs. Modifiable si la table change.</div>
    <div class="scrollx"><table class="t" id="i3"><tr><th>Début FDP</th>${I3_SECTORS.map((n) => `<th>${n}</th>`).join('')}</tr>
    ${ftlTable().map((r, i) => `<tr><td>${r.from}–${r.to}</td>${r.fdp.map((x, j) => `<td><input data-i3="${i}:${j}" value="${x}" style="width:62px;padding:4px"></td>`).join('')}</tr>`).join('')}</table></div>
    <div style="margin-top:12px"><b class="small">Table J.2 — FDP étendu (France, Allemagne), 1 & 2 secteurs</b>
    <div class="scrollx"><table class="t">${DEFAULT_J2.map((r) => `<tr><td>${r.from}–${r.to}</td><td>${r.fdp || 'N/A'}</td></tr>`).join('')}</table></div></div>
    <div class="row" style="margin-top:8px"><button class="btn" id="i3Save">Enregistrer la table</button><button class="btn" id="i3Reset">Valeurs par défaut</button></div></details>`;
  v.innerHTML = html;
  $$('[data-q]').forEach((b) => b.onclick = () => {
    const order = ['ext', 'known', 'fit', 'sb', 'air'];
    const changed = A[b.dataset.q] !== b.dataset.v;
    A[b.dataset.q] = b.dataset.v;
    if (changed) for (const k of order.slice(order.indexOf(b.dataset.q) + 1)) delete A[k];
    render();
  });
  $('#fqRep').onchange = (e) => { A.report = e.target.value; render(); };
  $('#fqEnd').onchange = (e) => { A.dutyEnd = e.target.value; render(); };
  $('#fqAway').onchange = (e) => { A.restAway = e.target.value; render(); };
  if ($('#fqSbStart')) $('#fqSbStart').onchange = (e) => { A.sbStart = e.target.value; render(); };
  if ($('#fqSbShort')) $('#fqSbShort').onchange = (e) => { A.sbShort = e.target.checked; render(); };
  $('#fqSec').onchange = (e) => { A.sectors = +e.target.value || 1; render(); };
  $('#i3Save').onclick = async () => {
    const tbl = structuredClone(ftlTable());
    let bad = false;
    $$('[data-i3]').forEach((el) => {
      const [i, j] = el.dataset.i3.split(':').map(Number);
      if (!/^\d{1,2}:\d{2}$/.test(el.value.trim())) bad = true; else tbl[i].fdp[j] = el.value.trim().padStart(5, '0');
    });
    if (bad) return toast('Format attendu h:mm');
    S.ftlTable = tbl; await db.setMeta('ftlTable', tbl); toast('Table I.3 enregistrée'); render();
  };
  $('#i3Reset').onclick = async () => { S.ftlTable = null; await db.setMeta('ftlTable', null); render(); };
}

// ---------------------------------------------------------------- PAY RATE VERSIONS (barèmes)
const RATE_FIELDS = [
  ['Salaire de base mensuel temps plein (€)', [['basicFT.SO', 'SO'], ['basicFT.FO', 'FO'], ['basicFT.SFO', 'SFO'], ['basicFT.CPT', 'CPT']]],
  ['Sector pay Captain (€)', [['sector.CPT.NOM', 'Nominal'], ['sector.CPT.S', 'Short'], ['sector.CPT.M', 'Medium'], ['sector.CPT.L', 'Long'], ['sector.CPT.XL', 'Extra long']]],
  ['Sector pay FO / SFO (€)', [['sector.FO.NOM', 'Nominal'], ['sector.FO.S', 'Short'], ['sector.FO.M', 'Medium'], ['sector.FO.L', 'Long'], ['sector.FO.XL', 'Extra long']]],
  ['Second Officer (€)', [['sector.SO.NOM', 'Nominal']]],
  ['Divers', [['nightStopNom', 'Night stop (nb de nominal)'], ['detachNights', 'Forfait RAK (nuits)'], ['snc', 'SNC (€)']]],
  ['13e mois (0 % = aucun)', [['thirteenth.month', 'Mois de versement (1-12)'], ['thirteenth.pct', '% d\'un salaire de base'], ['thirteenth.prorata', 'Prorata temps de travail (1 = oui, 0 = non)']]],
  ['WIDO / WFLY (€)', RANKS.slice().reverse().flatMap((r) => [[`wido.${r}.DDO`, `${r} DDO`], [`wido.${r}.IDO`, `${r} IDO`], [`wido.${r}.WFLY`, `${r} WFLY`]])],
];
const getPath = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const setPath = (o, p, v) => { const ks = p.split('.'); let x = o; ks.slice(0, -1).forEach((k) => { x[k] = x[k] || {}; x = x[k]; }); x[ks[ks.length - 1]] = v; };

async function saveRates(list) {
  S.rateVersions = list;
  setRateVersions(list);
  await db.setMeta('rateVersions', list);
}

function ratesCardHtml() {
  const list = [...rateVersions()].sort((a, b) => b.from.localeCompare(a.from));
  return `<div class="card"><h2>Barèmes de paye (booklet / NAO)</h2>
    <p class="small muted" style="margin-top:0">Chaque barème s'applique à partir de son mois. Quand un nouveau booklet ou une nouvelle NAO paraît, créez une nouvelle version et saisissez les nouveaux montants.</p>
    <ul class="list">${list.map((v) => `<li style="padding:8px 0"><div class="spread"><div><b>${h(v.id)}</b> · dès ${h(v.from)}<div class="small muted">${h(v.source || '')}</div>${v.note ? `<div class="small" style="margin-top:2px">${h(v.note)}</div>` : ''}</div>
      <button class="btn" data-rv="${h(v.id)}">Modifier</button></div></li>`).join('')}</ul>
    <div class="row" style="margin-top:8px"><button class="btn primary" id="rvNew">+ Nouvelle version</button><button class="btn" id="rvReset">Barèmes d'origine</button></div></div>`;
}
function bindRatesCard() {
  $$('[data-rv]').forEach((b) => b.onclick = () => editRateVersion(b.dataset.rv));
  $('#rvNew').onclick = () => editRateVersion(null);
  $('#rvReset').onclick = async () => {
    if (!confirm("Revenir aux barèmes d'origine (vos modifications de barèmes seront perdues) ?")) return;
    S.rateVersions = null; setRateVersions(null); await db.setMeta('rateVersions', null); toast("Barèmes d'origine rétablis"); render();
  };
}
function editRateVersion(id) {
  const list = rateVersions();
  const latest = [...list].sort((a, b) => b.from.localeCompare(a.from))[0];
  const orig = id ? list.find((v) => v.id === id) : null;
  const v = structuredClone(orig || { ...latest, id: 'NAO' + new Date().getFullYear() + '-b', from: isoDate(new Date()).slice(0, 7), source: '', note: '' });
  openDlg(orig ? `Barème ${v.id}` : 'Nouveau barème', `<div class="dlg-b">
    ${orig ? '' : '<div class="warnbox small" style="margin-bottom:8px">Pré-rempli avec le dernier barème : modifiez uniquement les montants qui changent.</div>'}
    <div class="grid2"><label class="f">Nom (ex. NAO2027)<input id="rvId" value="${h(v.id)}"></label>
      <label class="f">S'applique à partir de<input id="rvFrom" type="month" value="${h(v.from)}"></label></div>
    <label class="f">Source (version du booklet)<input id="rvSrc" value="${h(v.source || '')}" placeholder="ex. SNPL Pilot Booklet France rev 27-04"></label>
    <label class="f">Note<textarea id="rvNote" rows="2">${h(v.note || '')}</textarea></label>
    ${RATE_FIELDS.map(([title, fields]) => `<h3 style="font-size:14px;margin:12px 0 6px">${title}</h3><div class="grid3">${fields.map(([p, l]) => `<label class="f">${l}<input data-rp="${p}" inputmode="decimal" value="${getPath(v, p) ?? 0}"></label>`).join('')}</div>`).join('')}
  </div>`, `${orig && list.length > 1 ? '<button class="btn danger" id="rvDel">Supprimer</button>' : ''}<button class="btn primary" id="rvSave">Enregistrer</button>`);
  $('#rvSave').onclick = async () => {
    const nv = structuredClone(v);
    nv.id = $('#rvId').value.trim() || nv.id;
    nv.from = $('#rvFrom').value || nv.from;
    nv.source = $('#rvSrc').value.trim();
    nv.note = $('#rvNote').value.trim();
    let bad = false;
    $$('[data-rp]').forEach((el) => {
      const x = parseFloat(String(el.value).replace(',', '.'));
      if (isNaN(x)) bad = true; else setPath(nv, el.dataset.rp, x);
    });
    if (bad) return toast('Montant invalide');
    if (list.some((x) => x.id === nv.id && x !== orig)) return toast('Ce nom existe déjà');
    const next = list.filter((x) => x !== orig).concat(nv);
    await saveRates(next);
    closeDlg(); toast('Barème enregistré'); render();
  };
  if ($('#rvDel')) $('#rvDel').onclick = async () => {
    if (!confirm(`Supprimer le barème ${v.id} ?`)) return;
    await saveRates(list.filter((x) => x !== orig));
    closeDlg(); render();
  };
}

// ---------------------------------------------------------------- COMMUTING EXPENSES
const CURRENCIES = ['EUR', 'AED', 'MAD', 'GBP', 'CHF', 'USD'];
/** Fiscal year containing ISO date d (fyStart = first month, 1-12). Returns the start year. */
function fyOf(d) {
  const y = +d.slice(0, 4), m = +d.slice(5, 7);
  const st = +S.settings.fyStart || 1;
  return m >= st ? y : y - 1;
}
function fyLabel(y) {
  const st = +S.settings.fyStart || 1;
  return st === 1 ? String(y) : `${y}-${y + 1}`;
}
function fyRange(y) {
  const st = +S.settings.fyStart || 1;
  const from = `${y}-${pad2(st)}-01`;
  const end = new Date(Date.UTC(y + 1, st - 1, 0));
  return [from, isoDate(end)];
}
const fmtMoney = (n, cur) => {
  try { return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: cur || 'EUR' }).format(n || 0); } catch (e) { return (n || 0).toFixed(2) + ' ' + cur; }
};

// Exchange rates: daily reference rate of the operation date (open data, fawazahmed0/currency-api).
// Stored on each expense (rate + source) so the total stays fixed and works offline.
const FX_URLS = (date) => [
  `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/eur.json`,
  `https://${date}.currency-api.pages.dev/v1/currencies/eur.json`,
];
/** Euros for one unit of `cur` on `date` (YYYY-MM-DD). Throws when unavailable (offline…). */
async function eurPerUnit(cur, date) {
  if (cur === 'EUR') return 1;
  const today = isoDate(new Date());
  const d = date > today ? 'latest' : date;
  S.fxCache = S.fxCache || (await db.getMeta('fxCache', {})) || {};
  const hit = S.fxCache[d] && S.fxCache[d][cur];
  if (hit) return hit;
  let lastErr = null;
  for (const url of FX_URLS(d)) {
    try {
      const r = await fetch(url, { cache: 'force-cache' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const per = j && j.eur && j.eur[cur.toLowerCase()];
      if (!per) throw new Error('devise absente');
      const rate = 1 / per;
      if (d !== 'latest') {
        S.fxCache[d] = { ...(S.fxCache[d] || {}), [cur]: rate };
        db.setMeta('fxCache', S.fxCache);
      }
      return rate;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('cours indisponible');
}
const eurOf = (e) => (e.currency === 'EUR' || !e.currency ? +e.cost || 0 : e.rateEUR ? Math.round((+e.cost || 0) * e.rateEUR * 100) / 100 : null);

async function fillMissingRates(list) {
  let ok = 0, ko = 0;
  for (const e of list) {
    if (e.currency === 'EUR' || e.rateEUR) continue;
    try {
      e.rateEUR = await eurPerUnit(e.currency, e.date);
      e.rateSrc = 'auto';
      await db.put('expenses', e);
      ok++;
    } catch (err) { ko++; }
  }
  return { ok, ko };
}

const EXP_CATS = [
  { id: 'vol', label: 'Billets d\'avion', group: 'Transports', icon: '✈︎' },
  { id: 'sol', label: 'Taxi, train, voiture, parking', group: 'Transports', icon: '🚕' },
  { id: 'loyer', label: 'Location / loyer', group: 'Logement', icon: '🏠' },
  { id: 'hotel', label: 'Hôtel', group: 'Logement', icon: '🛏' },
  { id: 'autre', label: 'Autres frais', group: 'Autres', icon: '•' },
];
const EXP_GROUPS = ['Transports', 'Logement', 'Autres'];
const expCat = (e) => EXP_CATS.find((c) => c.id === (e.cat || 'vol')) || EXP_CATS[0];
const expTitle = (e) => (e.cat || 'vol') === 'vol' ? `${e.dep || '?'} → ${e.arr || '?'}${e.flightNo ? ' · ' + e.flightNo : ''}` : (e.label || expCat(e).label);
const expDetail = (e) => {
  const x = [];
  if ((e.cat || 'vol') !== 'vol' && e.supplier) x.push(e.supplier);
  if (e.dateTo && e.dateTo !== e.date) x.push(`du ${fmtDate(e.date)} au ${fmtDate(e.dateTo)}`);
  if (e.ticket) x.push('Réf. ' + e.ticket);
  if (e.note) x.push(e.note);
  return x.join(' · ');
};
function expTotals(list) {
  const cats = EXP_CATS.map((c) => {
    const l = list.filter((e) => expCat(e).id === c.id);
    return { ...c, n: l.length, eur: l.reduce((s, e) => s + (eurOf(e) || 0), 0) };
  });
  const groups = EXP_GROUPS.map((g) => ({ g, eur: cats.filter((c) => c.group === g).reduce((s, c) => s + c.eur, 0), n: cats.filter((c) => c.group === g).reduce((s, c) => s + c.n, 0) }));
  return { cats, groups, total: cats.reduce((s, c) => s + c.eur, 0) };
}

function viewExpenses(v) {
  if (S.expYear == null) S.expYear = fyOf(isoDate(new Date()));
  const y = S.expYear;
  const [from, to] = fyRange(y);
  const all = S.expenses.filter((e) => e.date >= from && e.date <= to).sort((a, b) => b.date.localeCompare(a.date));
  const flt = S.expCat || '';
  const list = flt ? all.filter((e) => expCat(e).id === flt) : all;
  const missing = all.filter((e) => eurOf(e) == null);
  const T = expTotals(all);
  const byCur = new Map();
  for (const e of all) if (e.currency && e.currency !== 'EUR') byCur.set(e.currency, (byCur.get(e.currency) || 0) + (+e.cost || 0));
  $('#topActions').innerHTML = '<button id="expPdf">PDF</button><button id="expExp">Excel</button>';
  v.innerHTML = `
    <div class="pager">
      <button class="btn" id="eyPrev">‹</button>
      <div style="text-align:center"><b>Année fiscale ${fyLabel(y)}</b><div class="small muted">${fmtDate(from)} – ${fmtDate(to)}</div></div>
      <button class="btn" id="eyNext">›</button>
    </div>
    <div class="card"><h2>Total des frais réels (en euros)</h2>
      <div class="big">${h(fmtMoney(T.total, 'EUR'))}</div>
      <table class="kv" style="width:100%;margin-top:8px;font-size:14px">${T.groups.filter((g) => g.n).map((g) => `
        <tr><td><b>${g.g}</b></td><td style="text-align:right"><b>${h(fmtMoney(g.eur, 'EUR'))}</b></td></tr>
        ${T.cats.filter((c) => c.group === g.g && c.n).map((c) => `<tr class="muted"><td style="padding-left:12px">${c.label} (${c.n})</td><td style="text-align:right">${h(fmtMoney(c.eur, 'EUR'))}</td></tr>`).join('')}`).join('')}</table>
      <div class="small muted" style="margin-top:4px">${all.length} frais${byCur.size ? ` · dont ${[...byCur].map(([c, t]) => h(fmtMoney(t, c))).join(', ')} convertis au cours du jour de chaque opération` : ''}</div>
      ${missing.length ? `<div class="warnbox small" style="margin-top:8px">${missing.length} montant(s) sans cours de change (pas de réseau à la saisie) : non comptés dans le total.<br><button class="btn" id="fxFill" style="margin-top:6px">Récupérer les cours manquants</button></div>` : ''}
      <button class="btn primary block" id="expPrint" style="margin-top:12px">🖨 Imprimer la fiche des frais réels</button></div>
    <div class="seg" style="margin-bottom:8px;flex-wrap:wrap"><button data-ecat="" class="${flt ? '' : 'on'}">Tous</button>${EXP_CATS.map((c) => `<button data-ecat="${c.id}" class="${flt === c.id ? 'on' : ''}">${c.icon} ${c.label.split(/[ ,/]/)[0]}</button>`).join('')}</div>
    <div class="card" style="padding:0 12px"><ul class="list">${list.map((e) => {
      const eur = eurOf(e);
      return `<li><div class="fl" data-exp="${e.id}">
        <div class="d"><b>${e.date.slice(8)}</b>${monAbbr(e.date)}</div>
        <div><div class="r">${expCat(e).icon} ${h(expTitle(e))}</div>
          <div class="s">${h(expDetail(e)) || (expCat(e).id === 'vol' ? 'sans référence' : h(expCat(e).label))}${e.currency !== 'EUR' && e.rateEUR ? ` · 1 ${h(e.currency)} = ${e.rateEUR.toFixed(4)} €` : ''}</div></div>
        <div class="t">${e.currency === 'EUR' ? h(fmtMoney(+e.cost, 'EUR')) : `${eur != null ? h(fmtMoney(eur, 'EUR')) : '<span style="color:var(--warn)">cours ?</span>'}<div class="s">${h(fmtMoney(+e.cost, e.currency))}</div>`}</div></div></li>`;
    }).join('')}</ul>
      ${list.length ? '' : '<div class="empty">Aucun frais ici sur cette année fiscale.<br>Appuyez sur + pour en ajouter un.</div>'}</div>
    <div class="small muted" style="margin:0 2px 70px">Cours de change : cours de référence du jour de l'opération (données ouvertes currency-api), enregistré avec chaque frais. Il peut être corrigé à la main dans le frais.</div>
    <button class="fab" id="expAdd" aria-label="Ajouter un frais">+</button>`;
  $('#eyPrev').onclick = () => { S.expYear--; render(); };
  $('#eyNext').onclick = () => { S.expYear++; render(); };
  $$('[data-ecat]').forEach((el) => el.onclick = () => { S.expCat = el.dataset.ecat; render(); });
  $('#expAdd').onclick = () => editExpense(null, flt ? { cat: flt } : null);
  $$('[data-exp]').forEach((el) => el.onclick = () => editExpense(el.dataset.exp));
  $('#expExp').onclick = () => exportExpenses(all, y);
  $('#expPdf').onclick = $('#expPrint').onclick = () => printExpenses(all, y);
  if ($('#fxFill')) $('#fxFill').onclick = async () => {
    toast('Récupération des cours…', 6000);
    const r = await fillMissingRates(missing);
    toast(r.ko ? `${r.ok} cours récupéré(s), ${r.ko} indisponible(s) (réseau ?)` : `${r.ok} cours récupéré(s)`, 4000);
    render();
  };
}

function editExpense(id, preset) {
  const orig = id ? S.expenses.find((e) => e.id === id) : null;
  const last = S.expenses.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
  const e = orig ? { cat: 'vol', ...orig } : {
    id: uid(), cat: S.lastExpCat || 'vol', date: isoDate(new Date()), dateTo: '', flightNo: '', dep: '', arr: '', ticket: '', cost: '',
    label: '', supplier: '', currency: (last && last.currency) || S.settings.currency || 'EUR', note: '', ...(preset || {}),
  };
  openDlg(orig ? 'Frais' : 'Nouveau frais', `<div class="dlg-b">
    <label class="f">Catégorie<select id="eCat">${EXP_CATS.map((c) => `<option value="${c.id}" ${c.id === e.cat ? 'selected' : ''}>${c.icon} ${c.label}</option>`).join('')}</select></label>
    <div class="grid2"><label class="f"><span id="eDateL">Date</span><input type="date" id="eDate" value="${e.date}"></label>
      <label class="f" id="eToBox">Jusqu'au (facultatif)<input type="date" id="eDateTo" value="${e.dateTo || ''}"></label>
      <label class="f" id="eNoBox">N° de vol<input id="eNo" value="${h(e.flightNo || '')}" autocapitalize="characters"></label></div>
    <div id="eFlt"><div class="grid2"><label class="f">Départ<input id="eDep" value="${h(e.dep || '')}" autocapitalize="characters" maxlength="4"></label>
      <label class="f">Arrivée<input id="eArr" value="${h(e.arr || '')}" autocapitalize="characters" maxlength="4"></label></div></div>
    <div id="eGen"><label class="f">Libellé<input id="eLabel" value="${h(e.label || '')}" placeholder="ex. Loyer appartement Marrakech, Hôtel Gatwick…"></label>
      <label class="f">Fournisseur / bailleur<input id="eSup" value="${h(e.supplier || '')}"></label></div>
    <label class="f"><span id="eRefL">Référence du billet</span><input id="eTicket" value="${h(e.ticket || '')}"></label>
    <div class="grid2"><label class="f">Coût<input id="eCost" inputmode="decimal" placeholder="0,00" value="${e.cost === '' ? '' : String(e.cost).replace('.', ',')}"></label>
      <label class="f">Devise<select id="eCur">${CURRENCIES.map((c) => `<option ${c === e.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label></div>
    <div id="eFxBox"><label class="f"><span id="eFxLabel">Cours du jour</span><input id="eRate" inputmode="decimal" placeholder="récupéré automatiquement" value="${e.rateEUR ? String(+e.rateEUR.toFixed(6)).replace('.', ',') : ''}"></label>
      <div class="small muted" id="eFxInfo" style="margin:-4px 2px 8px"></div></div>
    <label class="f">Note<input id="eNote" value="${h(e.note || '')}"></label>
    ${orig ? '' : '<button class="btn block" id="eRet" type="button">↩ Enregistrer et saisir le retour</button>'}
  </div>`, `${orig ? '<button class="btn danger" id="eDel">Supprimer</button>' : ''}<button class="btn primary" id="eSave">Enregistrer</button>`);
  const showCat = () => {
    const c = $('#eCat').value, isVol = c === 'vol', stay = c === 'loyer' || c === 'hotel';
    $('#eFlt').hidden = !isVol; $('#eNoBox').hidden = !isVol; $('#eGen').hidden = isVol;
    $('#eToBox').hidden = !stay;
    $('#eDateL').textContent = stay ? 'Du' : 'Date';
    $('#eRefL').textContent = isVol ? 'Référence du billet' : 'Référence (facture, réservation…)';
    if ($('#eRet')) $('#eRet').hidden = !isVol;
  };
  $('#eCat').onchange = showCat;
  showCat();
  let rateSrc = e.rateSrc || '';
  const num = (s) => parseFloat(String(s).replace(',', '.'));
  const showFx = () => {
    const cur = $('#eCur').value;
    $('#eFxBox').hidden = cur === 'EUR';
    $('#eFxLabel').textContent = `Cours : 1 ${cur} = … € (jour de l'opération)`;
    const r = num($('#eRate').value), c = num($('#eCost').value);
    $('#eFxInfo').textContent = cur === 'EUR' ? '' : r && c ? `= ${fmtMoney(Math.round(c * r * 100) / 100, 'EUR')}${rateSrc === 'manuel' ? ' (cours saisi à la main)' : ''}` : '';
  };
  const fetchRate = async () => {
    const cur = $('#eCur').value, date = $('#eDate').value;
    if (cur === 'EUR' || !date) { showFx(); return; }
    $('#eFxInfo').textContent = 'Recherche du cours…';
    try {
      const r = await eurPerUnit(cur, date);
      $('#eRate').value = String(+r.toFixed(6)).replace('.', ',');
      rateSrc = 'auto';
    } catch (err) {
      $('#eRate').value = '';
      rateSrc = '';
      $('#eFxInfo').textContent = 'Cours indisponible (pas de réseau ?) : saisissez-le ou récupérez-le plus tard.';
      return;
    }
    showFx();
  };
  $('#eCur').onchange = fetchRate;
  $('#eDate').onchange = fetchRate;
  $('#eCost').oninput = showFx;
  $('#eRate').oninput = () => { rateSrc = 'manuel'; showFx(); };
  showFx();
  if (e.currency !== 'EUR' && !e.rateEUR) fetchRate();
  const read = () => {
    const cat = $('#eCat').value, isVol = cat === 'vol', stay = cat === 'loyer' || cat === 'hotel';
    const x = {
      ...e, cat, date: $('#eDate').value, dateTo: stay ? $('#eDateTo').value : '',
      flightNo: isVol ? $('#eNo').value.trim().toUpperCase() : '', dep: isVol ? $('#eDep').value.trim().toUpperCase() : '',
      arr: isVol ? $('#eArr').value.trim().toUpperCase() : '', label: isVol ? '' : $('#eLabel').value.trim(), supplier: isVol ? '' : $('#eSup').value.trim(),
      ticket: $('#eTicket').value.trim(),
      cost: Math.round((num($('#eCost').value) || 0) * 100) / 100,
      currency: $('#eCur').value, note: $('#eNote').value.trim(),
    };
    const r = num($('#eRate').value);
    x.rateEUR = x.currency === 'EUR' ? 1 : r > 0 ? r : null;
    x.rateSrc = x.currency === 'EUR' ? '' : x.rateEUR ? rateSrc || 'auto' : '';
    return x;
  };
  const save = async (x) => {
    if (!x.date) { toast('Date requise'); return false; }
    if (x.cat === 'vol' && (!x.dep || !x.arr)) { toast('Départ et arrivée requis'); return false; }
    if (x.cat !== 'vol' && !x.label && !x.supplier) { toast('Indiquez un libellé'); return false; }
    if (x.dateTo && x.dateTo < x.date) { toast('La date de fin est avant la date de début'); return false; }
    await db.put('expenses', x);
    const i = S.expenses.findIndex((z) => z.id === x.id);
    if (i >= 0) S.expenses[i] = x; else S.expenses.push(x);
    S.expYear = fyOf(x.date);
    S.lastExpCat = x.cat;
    return true;
  };
  $('#eSave').onclick = async () => { if (await save(read())) { closeDlg(); toast('Frais enregistré'); render(); } };
  if ($('#eRet')) $('#eRet').onclick = async () => {
    const x = read();
    if (!(await save(x))) return;
    render();
    editExpense(null, { cat: 'vol', date: x.date, dep: x.arr, arr: x.dep, ticket: x.ticket, currency: x.currency });
    toast('Aller enregistré, saisissez le retour');
  };
  if (orig) $('#eDel').onclick = async () => {
    if (!confirm('Supprimer ce frais ?')) return;
    await db.del('expenses', e.id);
    S.expenses = S.expenses.filter((z) => z.id !== e.id);
    closeDlg(); toast('Supprimé'); render();
  };
}

function exportExpenses(list, y) {
  const sorted = list.slice().sort((a, b) => expCat(a).id === expCat(b).id ? a.date.localeCompare(b.date) : EXP_CATS.indexOf(expCat(a)) - EXP_CATS.indexOf(expCat(b)));
  const rows = [['Catégorie', 'Date', 'Jusqu\'au', 'Libellé / trajet', 'N° vol', 'Fournisseur', 'Référence', 'Coût', 'Devise', 'Cours (1 devise = € )', 'Montant (€)', 'Source du cours', 'Note'],
    ...sorted.map((e) => [expCat(e).label, fmtDate(e.date), e.dateTo ? fmtDate(e.dateTo) : '', expCat(e).id === 'vol' ? `${e.dep} → ${e.arr}` : e.label, e.flightNo || '', e.supplier || '', e.ticket || '',
      +e.cost || 0, e.currency, e.currency === 'EUR' ? 1 : e.rateEUR || '',
      eurOf(e) ?? '', e.currency === 'EUR' ? '' : e.rateSrc === 'manuel' ? 'saisi' : e.rateEUR ? 'cours de référence du jour' : 'manquant', e.note || ''])];
  const T = expTotals(list);
  rows.push([]);
  for (const c of T.cats) if (c.n) rows.push(['Total ' + c.label, '', '', '', '', '', '', '', '', '', Math.round(c.eur * 100) / 100]);
  for (const g of T.groups) if (g.n) rows.push(['TOTAL ' + g.g.toUpperCase(), '', '', '', '', '', '', '', '', '', Math.round(g.eur * 100) / 100]);
  rows.push(['TOTAL GÉNÉRAL (€)', '', '', '', '', '', '', '', '', '', Math.round(T.total * 100) / 100]);
  const name = `frais-reels-${fyLabel(y)}`;
  if (window.XLSX) {
    const ws = window.XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 26 }, { wch: 11 }, { wch: 11 }, { wch: 30 }, { wch: 9 }, { wch: 20 }, { wch: 18 }, { wch: 10 }, { wch: 6 }, { wch: 12 }, { wch: 12 }, { wch: 24 }, { wch: 24 }];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Frais ' + fyLabel(y));
    const out = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    download(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name + '.xlsx');
  }
}

/** PDF (via the print dialog → "Enregistrer en PDF"): summary page then the details per category. */
function printExpenses(list, y) {
  if (!list.length) { toast('Aucun frais sur cette année fiscale'); return; }
  const [from, to] = fyRange(y);
  const T = expTotals(list);
  const name = S.settings.selfName || '';
  const eurS = (n) => h(fmtMoney(n, 'EUR'));
  const missing = list.filter((e) => eurOf(e) == null).length;
  const foreign = list.filter((e) => e.currency !== 'EUR');
  let html = `<div class="pg pgx"><div class="xh"><div><div class="xt">Frais réels — année fiscale ${fyLabel(y)}</div>
      <div>${name ? h(name) + ' · ' : ''}du ${fmtDate(from)} au ${fmtDate(to)}</div></div><div class="small">Édité le ${fmtDate(isoDate(new Date()))}</div></div>
    <h3>Récapitulatif</h3>
    <table class="xtab"><thead><tr><th>Poste</th><th class="n">Nombre</th><th class="n">Montant (€)</th></tr></thead><tbody>
    ${T.groups.filter((g) => g.n).map((g) => `${T.cats.filter((c) => c.group === g.g && c.n).map((c) => `<tr><td style="padding-left:14pt">${c.label}</td><td class="n">${c.n}</td><td class="n">${eurS(c.eur)}</td></tr>`).join('')}
      <tr class="sub"><td>Total ${g.g.toLowerCase()}</td><td class="n">${g.n}</td><td class="n">${eurS(g.eur)}</td></tr>`).join('')}
    </tbody><tfoot><tr><td>TOTAL GÉNÉRAL</td><td class="n">${list.length}</td><td class="n">${eurS(T.total)}</td></tr></tfoot></table>
    <div class="xnote">${foreign.length ? `${foreign.length} frais réglé(s) en devise étrangère, converti(s) en euros au cours de référence du jour de chaque opération (détail des cours dans les pages suivantes).` : 'Tous les frais ont été réglés en euros.'}
    ${missing ? `<br><b>Attention : ${missing} montant(s) sans cours de change, non compté(s) dans les totaux.</b>` : ''}</div></div>`;
  for (const g of T.groups.filter((x) => x.n)) {
    html += `<div class="pg pgx"><div class="xh"><div><div class="xt">${g.g} — ${fyLabel(y)}</div><div>${name ? h(name) : ''}</div></div><div class="small">Total ${eurS(g.eur)}</div></div>`;
    for (const c of T.cats.filter((x) => x.group === g.g && x.n)) {
      const l = list.filter((e) => expCat(e).id === c.id).sort((a, b) => a.date.localeCompare(b.date));
      const isVol = c.id === 'vol';
      html += `<h3>${c.label}</h3><table class="xtab"><thead><tr><th>Date</th>${isVol ? '<th>Trajet</th><th>Vol</th>' : '<th>Libellé</th><th>Fournisseur</th>'}<th>Référence</th><th class="n">Montant payé</th><th class="n">Cours</th><th class="n">€</th></tr></thead><tbody>
        ${l.map((e) => {
          const eur = eurOf(e);
          return `<tr><td>${fmtDate(e.date)}${e.dateTo && e.dateTo !== e.date ? '<br>→ ' + fmtDate(e.dateTo) : ''}</td>
          ${isVol ? `<td>${h(e.dep)} → ${h(e.arr)}</td><td>${h(e.flightNo || '')}</td>` : `<td>${h(e.label || '')}${e.note ? `<div class="xs">${h(e.note)}</div>` : ''}</td><td>${h(e.supplier || '')}</td>`}
          <td>${h(e.ticket || '')}${isVol && e.note ? `<div class="xs">${h(e.note)}</div>` : ''}</td>
          <td class="n">${h(fmtMoney(+e.cost || 0, e.currency))}</td><td class="n">${e.currency === 'EUR' ? '' : e.rateEUR ? e.rateEUR.toFixed(4) + (e.rateSrc === 'manuel' ? '*' : '') : '—'}</td>
          <td class="n">${eur != null ? eurS(eur) : '—'}</td></tr>`;
        }).join('')}</tbody>
        <tfoot><tr><td colspan="6">Total ${c.label.toLowerCase()} (${c.n})</td><td class="n">${eurS(c.eur)}</td></tr></tfoot></table>`;
    }
    html += '</div>';
  }
  html += '';
  $('#print').innerHTML = html;
  toast('Dans la fenêtre d\'impression, choisissez « Enregistrer au format PDF »', 5000);
  setTimeout(() => window.print(), 300);
}

// ---------------------------------------------------------------- RECORDS
function viewRecords(sv, fl) {
  const per = S.recPeriod || 'all';
  const y = isoDate(new Date()).slice(0, 4);
  const inP = (f) => per === 'all' || (per === 'year' ? f.date.startsWith(y) : per === 'eu' ? f.date >= '2018' : f.date < '2018');
  const flights = fl.filter((f) => f.kind === 'flight' && inP(f) && f.block > 0);
  const withNm = flights.filter((f) => f.dep !== f.arr).map((f) => ({ f, nm: gcNm(f.dep, f.arr) })).filter((x) => x.nm != null);
  const top = (arr, key, dir, n = 3) => [...arr].sort((a, b) => dir * (key(a) - key(b))).slice(0, n);
  const fRow = (f, val) => `<li><div class="fl" data-id="${f.id}" style="grid-template-columns:56px 1fr auto">
      <div class="d"><b>${f.date.slice(8)}</b>${monAbbr(f.date)}</div>
      <div><div class="r">${h(f.dep)} → ${h(f.arr)} <span class="muted small">${h(f.flightNo || '')}</span></div><div class="s">${h(f.reg || '')} · ${h(typeName(f))}</div></div>
      <div class="t">${val}</div></div></li>`;
  const card = (title, items) => `<div class="card" style="padding:12px 12px 4px"><h2>${title}</h2><ul class="list">${items.join('') || '<li class="muted small">—</li>'}</ul></div>`;
  const longT = top(flights.filter((f) => f.dep !== f.arr), (f) => f.block, -1), shortT = top(flights.filter((f) => f.dep !== f.arr), (f) => f.block, 1);
  const longD = top(withNm, (x) => x.nm, -1), shortD = top(withNm, (x) => x.nm, 1);
  const pil = ST.pilots(flights);
  const pRow = (p, val) => `<li><div class="fl" data-p="${h(p.key)}" style="grid-template-columns:1fr auto"><div><div class="r">${h(titleCase(p.name))}</div><div class="s">${[...p.roles].join('/')} · ${fmtDate(p.first)} → ${fmtDate(p.last)}</div></div><div class="t">${val}</div></div></li>`;
  const byN = top(pil, (p) => p.n, -1, 5), byH = top(pil, (p) => p.block, -1, 5);
  const regs = top(ST.byReg(flights), (r) => r.n, -1, 1)[0];
  const apt = {};
  flights.forEach((f) => { apt[f.arr] = (apt[f.arr] || 0) + 1; });
  const topApt = Object.entries(apt).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const totNm = withNm.reduce((s2, x) => s2 + x.nm, 0);
  sv.innerHTML = `<div class="seg" style="margin-bottom:10px">${[['all', 'Toute la carrière'], ['eu', 'Depuis 2018'], ['ek', 'Avant 2018'], ['year', y]].map(([k, l]) => `<button data-rp="${k}" class="${per === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="card"><h2>En bref</h2><div class="grid2">
      <div class="kpi"><div class="v">${flights.length}</div><div class="l">vols</div></div>
      <div class="kpi"><div class="v">${Math.round(totNm).toLocaleString('fr-FR')} NM</div><div class="l">parcourus (${Math.round(totNm / 21600 * 10) / 10} tours de la Terre)</div></div>
      ${regs ? `<div class="kpi"><div class="v">${h(regs.reg)}</div><div class="l">avion le plus volé (${regs.n} vols)</div></div>` : ''}
      ${topApt.length ? `<div class="kpi"><div class="v">${topApt.map(([a]) => h(a)).join(' · ')}</div><div class="l">escales les plus fréquentes</div></div>` : ''}
    </div></div>
    ${card('Vols les plus longs (temps block)', longT.map((f) => fRow(f, fmtHM(f.block))))}
    ${card('Vols les plus courts (temps block)', shortT.map((f) => fRow(f, fmtHM(f.block))))}
    ${card('Vols les plus longs (distance)', longD.map((x) => fRow(x.f, Math.round(x.nm).toLocaleString('fr-FR') + ' NM')))}
    ${card('Vols les plus courts (distance)', shortD.map((x) => fRow(x.f, Math.round(x.nm) + ' NM')))}
    ${card('Collègues : le plus de vols ensemble', byN.map((p) => pRow(p, `${p.n} vols`)))}
    ${card('Collègues : le plus d\'heures ensemble', byH.map((p) => pRow(p, fmtHM(p.block))))}
    <div class="small muted" style="margin:0 2px 12px">Distance grand cercle entre aéroports. Un chiffre aberrant vient souvent d'une erreur de saisie : touchez le vol pour le corriger.</div>`;
  $$('[data-rp]', sv).forEach((b) => b.onclick = () => { S.recPeriod = b.dataset.rp; render(); });
  bindFlightLis(sv);
  $$('[data-p]', sv).forEach((el) => el.onclick = () => { S.statsTab = 'pilots'; S.pilotQuery = titleCase((pil.find((x) => x.key === el.dataset.p) || {}).name || ''); render(); });
}


// ---------------------------------------------------------------- AUTOMATIC COPIES & BACKUP REMINDER
const SNAP_KEEP = 10;
let snapTimer = null, pendingChanges = 0;
function backupData() {
  return { app: 'carnet-de-vol', version: 1, exported: new Date().toISOString(), settings: S.settings, prior: S.prior, flights: S.flights, duties: S.duties, expenses: S.expenses, payExtras: S.payExtras, payslips: S.payslips, ftlTable: S.ftlTable, rateVersions: S.rateVersions, sncLog: S.sncLog, wflyLog: S.wflyLog };
}
function onDataChange() {
  pendingChanges++;
  clearTimeout(snapTimer);
  snapTimer = setTimeout(takeSnapshot, 20000); // a copy 20 s after the last change
}
async function takeSnapshot() {
  clearTimeout(snapTimer);
  if (!pendingChanges) return;
  const n = pendingChanges;
  pendingChanges = 0;
  try {
    await db.putMany('snapshots', [{ ts: Date.now(), n: S.flights.length, data: JSON.stringify(backupData()) }]);
    const all = (await db.all('snapshots')).sort((a, b) => b.ts - a.ts);
    if (all.length > SNAP_KEEP) await db.delMany('snapshots', all.slice(SNAP_KEEP).map((x) => x.ts));
    S.changesSinceBackup = (S.changesSinceBackup || 0) + n;
    await db.setMeta('changesSinceBackup', S.changesSinceBackup);
  } catch (e) { console.error('snapshot', e); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') takeSnapshot(); });

function backupDue() {
  const last = S.lastBackup || 0, ch = S.changesSinceBackup || 0;
  if (!S.flights.length || !ch) return false;
  return !last || ch >= 10 || Date.now() - last > 14 * DAY;
}
function backupBannerHtml() {
  if (!backupDue()) return '';
  const since = S.lastBackup ? `depuis la dernière sauvegarde (${fmtDate(isoDate(new Date(S.lastBackup)))})` : 'sans sauvegarde externe';
  return `<div class="card" style="border-left:4px solid var(--warn)"><div class="spread"><div><b>Sauvegarde conseillée</b><div class="small muted">${S.changesSinceBackup} modification(s) ${since}.</div></div>
    <button class="btn primary" id="bkNow">Sauvegarder</button></div></div>`;
}
/** One-tap backup: share sheet (Drive, mail, Fichiers…) where available, else a download. */
async function shareBackup() {
  const name = `carnet-sauvegarde-${isoDate(new Date())}.json`;
  const blob = new Blob([JSON.stringify(backupData())], { type: 'application/json' });
  let done = false;
  try {
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Sauvegarde carnet de vol' });
      done = true;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return; // the pilot cancelled
  }
  if (!done) download(blob, name);
  S.lastBackup = Date.now(); S.changesSinceBackup = 0;
  await db.setMeta('lastBackup', S.lastBackup);
  await db.setMeta('changesSinceBackup', 0);
  toast('Sauvegarde faite');
  render();
}
async function showSnapshots() {
  const all = (await db.all('snapshots')).sort((a, b) => b.ts - a.ts);
  openDlg('Copies automatiques', `<div class="dlg-b">
    <p class="small muted" style="margin-top:0">L'application garde les ${SNAP_KEEP} dernières copies de votre carnet, prises automatiquement après vos modifications. Elles restent dans le téléphone : elles protègent contre une erreur de saisie ou d'import, pas contre la perte du téléphone.</p>
    ${all.length ? `<ul class="list">${all.map((x) => `<li><div class="spread" style="padding:8px 0"><div><b>${new Date(x.ts).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</b><div class="small muted">${x.n} entrées</div></div><button class="btn" data-snap="${x.ts}">Restaurer</button></div></li>`).join('')}</ul>` : '<div class="empty">Aucune copie pour l\'instant.</div>'}</div>`, '');
  $$('[data-snap]').forEach((b) => b.onclick = async () => {
    const x = all.find((y) => String(y.ts) === b.dataset.snap);
    if (!x) return;
    closeDlg();
    await takeSnapshot();
    await restoreData(JSON.parse(x.data));
  });
}


// ---------------------------------------------------------------- SHORT NOTICE CHANGE (booklet OPS - Disruption / SNC)
const isStandbyCode = (c) => /^(ADTY|ESBY|LSBY|[CEPL]S(B[EL]|EK|LK|BY))$/i.test(c || '');
const endsAway = (d, base) => !!(d && d.legs && d.legs.length && base && d.legs[d.legs.length - 1].arr !== base);
/** Classify one roster change notified at time T (ms, UTC). Returns {snc:bool|null, reason, inWindow}. */
function sncVerdict(c, T) {
  const o = c.o, d = c.d, H = 3600000;
  const starts = [o.start, d.start].filter(Boolean);
  if (!starts.length) return { snc: false, reason: 'jour sans duty', inWindow: false };
  const first = Math.min(...starts);
  const lead = first - T;
  if (lead <= 0) return { snc: null, reason: 'changement reçu après le début du duty', inWindow: false };
  if (lead > 72 * H) return { snc: false, reason: `reçu ${Math.floor(lead / H)} h avant : hors fenêtre SNC (72 h)`, inWindow: false };
  const oFlt = o.code === 'FLT' || (o.start && !o.off && !isStandbyCode(o.code));
  const dFlt = d.code === 'FLT' || (d.start && !d.off && !isStandbyCode(d.code));
  const oSb = isStandbyCode(o.code), dSb = isStandbyCode(d.code);
  const fmtd = (ms) => fmtHM(Math.round(Math.abs(ms) / 60000));
  if (o.off || (!o.start && !oSb)) {
    if (d.start) return { snc: false, reason: 'jour off remplacé par une activité : pas un SNC, mais un WIDO / WFLY (vous pouvez refuser)', inWindow: true, offDay: true };
    return { snc: false, reason: 'jour off', inWindow: true };
  }
  if (oSb && dSb) {
    if (d.start < o.start) return { snc: true, reason: `réserve avancée de ${fmtd(o.start - d.start)}`, inWindow: true };
    return { snc: false, reason: 'réserve non avancée', inWindow: true };
  }
  if (oSb && dFlt) {
    // a duty given within the standby window is a normal use of the standby, not an SNC
    const win = `${isoClock(new Date(o.start))}Z-${o.end ? isoClock(new Date(o.end)) + 'Z' : '?'}`;
    if (d.start < o.start) return { snc: true, reason: `duty à ${isoClock(new Date(d.start))}Z, avant la fenêtre de réserve (${win})`, inWindow: true };
    if (o.end && d.start > o.end) return { snc: true, reason: `duty à ${isoClock(new Date(d.start))}Z, après la fenêtre de réserve (${win})`, inWindow: true };
    return { snc: false, reason: `duty à ${isoClock(new Date(d.start))}Z dans la fenêtre de réserve (${win}) : pas un SNC`, inWindow: true };
  }
  if (oFlt && dSb) return { snc: false, reason: 'duty remplacé par une réserve : si vous êtes appelé hors ±2 h du duty initial, ce sera un SNC', inWindow: true };
  if (oFlt && !d.start) return { snc: false, reason: 'duty supprimé', inWindow: true };
  if (oFlt && dFlt) {
    const why = [];
    if (o.start && d.start && o.start - d.start >= 2 * H) why.push(`report avancé de ${fmtd(o.start - d.start)}`);
    if (o.end && d.end && d.end - o.end >= 2 * H) why.push(`fin de duty retardée de ${fmtd(d.end - o.end)}`);
    if (endsAway(d, c.base) && !endsAway(o, c.base)) why.push('night stop ajouté');
    if (why.length) return { snc: true, reason: why.join(' · '), inWindow: true };
    return { snc: false, reason: 'changement dans la marge de ±2 h, sans night stop ajouté', inWindow: true };
  }
  return { snc: false, reason: 'changement non classé : vérifiez avec le booklet', inWindow: true };
}
function sncRefusalsUsed(year) {
  return Object.values(S.sncLog || {}).filter((x) => x.decision === 'refuse' && String(x.date).startsWith(year)).length;
}
function sncBoxHtml(dc, T, fromPc) {
  if (!dc.length) return '';
  const rows = dc.map((c, i) => ({ c, i, v: sncVerdict(c, T) }));
  const year = new Date(T).getUTCFullYear();
  const used = sncRefusalsUsed(String(year));
  const any = rows.some((x) => x.v.snc);
  return `<div class="card" style="margin-bottom:10px"><h2>Short Notice Change (SNC)</h2>
    <label class="f">${fromPc ? 'Changement vu sur eCrew par l\'ordinateur le (corrigez avec l\'heure de publication si vous la connaissez)' : 'Changement reçu le (heure du téléphone)'}<input type="datetime-local" id="sncT" value="${(() => { const d = new Date(T - new Date(T).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); })()}"></label>
    <div class="small">${rows.map(({ c, i, v }) => `<div style="padding:6px 0;border-bottom:1px solid var(--line)">
      <b>${fmtDateShort(c.date)}</b> ${v.snc ? '<span class="badge p">SNC</span>' : v.offDay ? '<span class="badge">WIDO / WFLY</span>' : '<span class="badge">pas un SNC</span>'}<br>
      <span class="muted">${h(c.before)} → ${h(c.after)}</span><br>${h(v.reason)}
      ${v.snc ? `<div class="row" style="margin-top:4px"><label class="check" style="padding:4px 8px"><input type="radio" name="snc${i}" value="accept"> Accepté (prime ${fmtMoney(versionFor(c.date.slice(0, 7)).snc, 'EUR')})</label><label class="check" style="padding:4px 8px"><input type="radio" name="snc${i}" value="refuse" checked> Refusé</label><label class="check" style="padding:4px 8px"><input type="radio" name="snc${i}" value="none"> Pas un SNC</label></div>` : ''}</div>`).join('')}</div>
    <div class="small muted" style="margin-top:6px">Fenêtre SNC : 72 h avant le début du duty (heures UTC). Un SNC n'est compté accepté (payé) que si vous cochez « Accepté » ; sinon il compte comme refusé. Modifiable ensuite dans Paye › Journal du mois. Refus utilisés en ${year} : <b>${used}/12</b>.${any ? ' Si vous refusez un SNC, réimportez ensuite le roster corrigé par crewing.' : ''} Changement reçu en jour off ou en congé : pas d'obligation de l'accepter. Une perturbation massive dans les 12 h avant le duty suspend le droit de refus.</div></div>`;
}

// ---------------------------------------------------------------- MORE: import / settings / backup
function viewMore(v) {
  const p = S.prior || {};
  v.innerHTML = `
  <div class="card"><h2>Importer</h2>
    <p class="small muted" style="margin-top:0">Ancien carnet : fichier CSV ou Excel (.xlsx) exporté depuis Numbers (Fichier › Exporter vers › Excel ou CSV).<br>Roster : PDF « Personal Crew Schedule Report ».</p>
    <div class="grid2">
      <label class="btn primary">📒 Ancien carnet<input type="file" id="impLegacy" hidden></label>
      <label class="btn primary">🗓 Roster PDF<input type="file" id="impRoster" multiple hidden></label>
    </div></div>

  <div class="card"><h2>Mon profil</h2>
    <div class="grid2"><label class="f">Nom<input id="sName" value="${h(S.settings.selfName)}"></label>
    <label class="f">Matricule(s)<input id="sId" value="${h(S.settings.selfId)}"></label></div>
    <div class="grid2"><label class="f">Base (IATA)<input id="sBase" value="${h(S.settings.base)}" maxlength="4" autocapitalize="characters"></label>
    <label class="f">Lignes par page EASA<input id="sLines" type="number" min="5" max="40" value="${S.settings.easaLines}"></label></div>
    <div class="grid2"><label class="f">Codes aéroports (carnet)<select id="sApt"><option ${S.settings.aptCode === 'IATA' ? 'selected' : ''}>IATA</option><option ${S.settings.aptCode === 'ICAO' ? 'selected' : ''}>ICAO</option></select></label>
    <label class="f">Thème<select id="sTheme">${[['time', 'Selon l\'heure (jour / nuit)'], ['auto', 'Comme le téléphone'], ['light', 'Clair'], ['dark', 'Sombre']].map(([k, l]) => `<option value="${k}" ${S.settings.theme === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="grid2"><label class="f">Début de l'année fiscale (frais)<select id="sFy">${['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'].map((m, i) => `<option value="${i + 1}" ${+S.settings.fyStart === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
    <label class="f">Devise par défaut<select id="sCur">${CURRENCIES.map((c) => `<option ${c === S.settings.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label></div>
    <button class="btn" id="sSave">Enregistrer</button></div>

  <div class="card"><h2>Paye — réglages</h2>
    <p class="small muted" style="margin-top:0">Grade, régime et ancienneté se règlent sur l'écran Accueil. Les ratios servent à estimer le net à partir du brut (reprenez-les sur une fiche récente : net avant impôt ÷ brut, net imposable ÷ brut).</p>
    <div class="grid2">
      <label class="f">Net avant impôt / brut (%)<input id="pNet" inputmode="decimal" value="${h(String(S.settings.netRatio ?? 81))}"></label>
      <label class="f">Net imposable / brut (%)<input id="pTax" inputmode="decimal" value="${h(String(S.settings.taxableRatio ?? 84.4))}"></label>
      <label class="f">Taux PAS (%)<input id="pPas" inputmode="decimal" value="${h(String(S.settings.pasRate ?? 0))}"></label>
      <label class="f">Indemnité uniforme (€)<input id="pUni" inputmode="decimal" value="${h(String(S.settings.uniform ?? 180))}"></label>
      <label class="f">SAYE / retenues nettes (€)<input id="pSaye" inputmode="decimal" value="${h(String(S.settings.saye ?? 0))}"></label>
      <label class="f">Bonus de loyauté forcé (%)<input id="pLoy" inputmode="decimal" placeholder="auto" value="${h(String(S.settings.loyaltyOverride ?? ''))}"></label>
      <label class="f">Salaire de base mensuel forcé (€)<input id="pBasic" inputmode="decimal" placeholder="auto" value="${h(String(S.settings.basicOverride ?? ''))}"></label>
      <div><label class="check" style="margin-top:17px"><input type="checkbox" id="p90" ${S.settings.newCommand90 ? 'checked' : ''}> 90 % (6 premiers mois)</label></div>
      <label class="f">Forfait night stop base RAK (nuits / mois)<input id="pNsF" inputmode="decimal" placeholder="30,5" value="${h(String(S.settings.nsForfait ?? ''))}"></label>
      <label class="f">Revenu de référence congés (€, période précédente)<input id="pCpRef" inputmode="decimal" placeholder="pour le calcul du 1/10e" value="${h(String(S.settings.cpRefIncome ?? ''))}"></label>
      <label class="f">Diviseur congés (jours)<input id="pCpDiv" inputmode="decimal" placeholder="auto (25 temps plein, 13 AT 7/7)" value="${h(String(S.settings.cpDiv ?? ''))}"></label>
    </div>
    <button class="btn" id="pPaySave">Enregistrer</button></div>

  ${ratesCardHtml()}

  <div class="card"><h2>Heures antérieures (report)</h2>
    <p class="small muted" style="margin-top:0">Heures effectuées avant le premier vol du carnet. Elles s'ajoutent aux totaux et au report de la page 1. Format h:mm.</p>
    <div class="grid3">${[['block', 'Total'], ['pic', 'PIC'], ['cop', 'Copilote'], ['night', 'Nuit'], ['ifr', 'IFR'], ['mp', 'Multi-pilote'], ['se', 'SE'], ['me', 'ME'], ['sim', 'Simulateur']]
      .map(([k, l]) => `<label class="f">${l}<input data-prior="${k}" value="${p[k] ? fmtHM(p[k]) : ''}" inputmode="numeric"></label>`).join('')}
      ${[['ldgDay', 'Att. jour'], ['ldgNight', 'Att. nuit']].map(([k, l]) => `<label class="f">${l}<input data-prior="${k}" type="number" value="${p[k] || ''}"></label>`).join('')}</div>
    <button class="btn" id="pSave">Enregistrer</button></div>

  <div class="card"><h2>Synchro automatique eCrew</h2>
    <p class="small muted" style="margin-top:0">Votre ordinateur de la maison relève le roster sur eCrew, le chiffre et le dépose dans une boîte aux lettres privée (gist GitHub secret). L'app la consulte à chaque ouverture et vous propose la mise à jour. La clé ne quitte jamais votre ordinateur et votre téléphone.</p>
    <label class="f">Identifiant du gist<input id="syGist" autocomplete="off" spellcheck="false" value="${h(S.settings.syncGist || '')}" placeholder="ex. 3f2a…"></label>
    <label class="f">Clé de chiffrement<input id="syKey" autocomplete="off" spellcheck="false" value="${h(S.settings.syncKey || '')}" placeholder="clé fournie par l'ordinateur"></label>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn" id="sySave">Enregistrer</button><button class="btn" id="syNow">Vérifier maintenant</button></div>
    <div class="small muted" id="syState" style="margin-top:6px">${h(syncStatus())}</div></div>

  <div class="card"><h2>Sauvegarde</h2>
    <p class="small muted" style="margin-top:0">Les données restent sur ce téléphone. Faites une sauvegarde régulière (Drive, e-mail…).</p>
    <div class="grid2">
      <button class="btn" id="bkJson">⬇ Sauvegarder</button>
      <label class="btn">⬆ Restaurer<input type="file" id="bkRestore" hidden></label>
      <button class="btn" id="bkXlsx">⬇ Export Excel</button>
      <button class="btn" id="bkCsv">⬇ Export CSV</button>
    </div>
    <div class="small muted" style="margin-top:8px">${S.flights.length} entrées · ${S.expenses.length} frais · ${S.duties.length} jours de roster</div>
    <button class="btn block" id="bkSnaps" style="margin-top:12px">🕘 Copies automatiques (retour en arrière)</button>
    <div class="small muted" style="margin-top:6px">Dernière sauvegarde externe : ${S.lastBackup ? fmtDate(isoDate(new Date(S.lastBackup))) : 'jamais'}${S.changesSinceBackup ? ` · ${S.changesSinceBackup} modification(s) depuis` : ''}</div>
    <button class="btn danger block" id="wipe" style="margin-top:12px">Tout effacer</button></div>

  <div class="card small"><b>Noms des pilotes</b> : ${S.flights.filter((f) => (f.crew || []).length).length} vols en ont · ${S.flights.filter((f) => f.date >= '2018' && f.kind === 'flight' && !(f.crew || []).length).length} vols depuis 2018 n'en ont pas${(() => { const ms = [...new Set(S.flights.filter((f) => f.date >= '2026' && f.kind === 'flight' && !(f.crew || []).length && isPast(f)).map((f) => f.date.slice(0, 7)))].sort(); return ms.length ? ` (mois 2026 sans nom : ${ms.join(', ')} → importez ces rosters)` : ''; })()}</div>
  <div class="card small muted"><b>Version ${APP_VERSION}</b> · barème paye en vigueur : ${h(versionFor(isoDate(new Date()).slice(0, 7)).id)} (${h(versionFor(isoDate(new Date()).slice(0, 7)).source || '')}) · ${S.flights.length} entrées en mémoire<br>Carnet de vol · nuit calculée selon EASA (soleil &gt; 6° sous l'horizon, le long de la route orthodromique). Données aéroports : mwgg/Airports (MIT). Bibliothèques : pdf.js (Apache 2.0), SheetJS (Apache 2.0).</div>`;

  $('#impLegacy').onchange = (e) => importLegacyFile(e.target.files[0]);
  $('#impRoster').onchange = (e) => importRosterFiles(e.target.files);
  $('#sSave').onclick = async () => {
    Object.assign(S.settings, {
      selfName: $('#sName').value.trim(), selfId: $('#sId').value.trim(), base: $('#sBase').value.trim().toUpperCase(),
      easaLines: Math.max(5, Math.min(40, +$('#sLines').value || 14)), aptCode: $('#sApt').value, theme: $('#sTheme').value, fyStart: +$('#sFy').value || 1, currency: $('#sCur').value,
    });
    await saveSettings(); applyTheme(); toast('Réglages enregistrés');
  };
  $('#pSave').onclick = async () => {
    const pr = {};
    $$('[data-prior]').forEach((el) => {
      const k = el.dataset.prior;
      if (k.startsWith('ldg')) pr[k] = +el.value || 0;
      else pr[k] = parseDuration(el.value) || 0;
    });
    S.prior = Object.values(pr).some(Boolean) ? pr : null;
    await db.setMeta('prior', S.prior);
    toast('Heures antérieures enregistrées');
  };
  const savePay = async (quiet) => {
    const num = (id) => { const x = String($(id).value).trim().replace(',', '.'); return x === '' ? '' : +x; };
    Object.assign(S.settings, { netRatio: num('#pNet') || 81, taxableRatio: num('#pTax') || 84.4, pasRate: num('#pPas') || 0, uniform: num('#pUni'),
      saye: num('#pSaye') || 0, loyaltyOverride: num('#pLoy'), basicOverride: num('#pBasic'), newCommand90: $('#p90').checked,
      nsForfait: num('#pNsF'), cpRefIncome: num('#pCpRef'), cpDiv: num('#pCpDiv') });
    await saveSettings(); if (!quiet) toast('Réglages paye enregistrés');
  };
  $('#pPaySave').onclick = () => savePay(false);
  ['#pNet', '#pTax', '#pPas', '#pUni', '#pSaye', '#pLoy', '#pBasic', '#p90', '#pNsF', '#pCpRef', '#pCpDiv'].forEach((k) => { const el = $(k); if (el) el.onchange = () => savePay(true); });
  bindRatesCard();
  const sySaveFields = async () => {
    const g = $('#syGist').value.trim().replace(/^.*gist\.github\.com\/(?:[^/]+\/)?/, '').replace(/[^0-9a-f]/gi, '');
    const k = $('#syKey').value.trim().replace(/\s+/g, '');
    if (g === (S.settings.syncGist || '') && k === (S.settings.syncKey || '')) return false;
    S.settings.syncGist = g; S.settings.syncKey = k;
    await saveSettings(); return true;
  };
  $('#sySave').onclick = async () => { await sySaveFields(); toast('Synchro enregistrée'); syncCheck(true); };
  $('#syNow').onclick = async () => { await sySaveFields(); syncCheck(true); };
  $('#bkJson').onclick = backupJson;
  $('#bkSnaps').onclick = showSnapshots;
  $('#bkRestore').onchange = (e) => restoreJson(e.target.files[0]);
  $('#bkCsv').onclick = () => downloadCsv(S.flights, `carnet-${isoDate(new Date())}.csv`);
  $('#bkXlsx').onclick = exportXlsx;
  $('#wipe').onclick = async () => {
    if (!confirm('Effacer tout le carnet de ce téléphone ? (faites une sauvegarde avant)')) return;
    if (prompt('Tapez EFFACER pour confirmer') !== 'EFFACER') return;
    await db.clear('flights'); await db.clear('duties');
    S.flights = []; S.duties = [];
    toast('Carnet effacé'); render();
  };
}

// ---- import old logbook
async function readSheetRows(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv') || file.type === 'text/csv') {
    let text = await file.text();
    if (text.includes('�')) text = new TextDecoder('windows-1252').decode(await file.arrayBuffer());
    return csvToRows(text);
  }
  if (!window.XLSX) throw new Error('Lecteur Excel non chargé');
  const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
  let best = null;
  for (const sn of wb.SheetNames) {
    const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: false, dateNF: 'dd/mm/yyyy', defval: '' });
    if (!best || rows.length > best.length) best = rows;
  }
  return best || [];
}

async function importLegacyFile(file) {
  if (!file) return;
  if (/\.json$/i.test(file.name) || (await file.slice(0, 40).text()).includes('carnet-de-vol')) return restoreJson(file);
  try {
    toast('Lecture du fichier…');
    const rows = await readSheetRows(file);
    const selfOpt = S.settings.selfId ? { name: S.settings.selfName, id: S.settings.selfId.split(/[ ,;]+/)[0] } : undefined;
    const res = parseLegacy(rows, { self: selfOpt });
    res.flights.forEach(finalize);
    const existing = new Set(S.flights.map(dedupKey));
    const fresh = res.flights.filter((f) => !existing.has(dedupKey(f)));
    const fl = fresh.filter((f) => f.kind === 'flight'), sims = fresh.filter((f) => f.kind === 'sim');
    const odd = fl.filter((f) => f.block > 18 * 60 || f.block < 10);
    const unknown = [...new Set(fl.filter((f) => f.nightUnknown).flatMap((f) => [f.dep, f.arr]).filter((c) => !airport(c)))];
    const t = ST.totals(fl);
    openDlg('Import du carnet', `<div class="dlg-b">
      <p><b>${fl.length}</b> vols et <b>${sims.length}</b> séances simulateur à importer${res.flights.length - fresh.length ? ` (${res.flights.length - fresh.length} déjà présents ignorés)` : ''}.</p>
      <div class="grid3"><div class="kpi"><div class="v">${fmtHMBig(t.block)}</div><div class="l">Block</div></div>
      <div class="kpi"><div class="v">${fmtHMBig(t.pic)}</div><div class="l">PIC</div></div>
      <div class="kpi"><div class="v">${fmtHMBig(t.cop)}</div><div class="l">Copilote</div></div></div>
      ${res.self ? `<p class="small">Titulaire détecté : <b>${h(res.self.name)}</b> (${h(res.self.id)}) — fonction PIC/F-O déduite de la liste d'équipage (CA/FO). Vols sans équipage = PIC.</p>` : ''}
      ${odd.length ? `<div class="warnbox small">${odd.length} vol(s) avec une durée inhabituelle, à vérifier : ${odd.slice(0, 5).map((f) => `${fmtDate(f.date)} ${f.dep}-${f.arr} ${fmtHM(f.block)}`).join(', ')}</div>` : ''}
      ${unknown.length ? `<div class="warnbox small" style="margin-top:6px">Aéroports inconnus (nuit non calculée) : ${unknown.map(h).join(', ')}</div>` : ''}
      ${res.skipped.length ? `<details style="margin-top:8px"><summary class="small">${res.skipped.length} ligne(s) ignorée(s)</summary><div class="pre">${res.skipped.slice(0, 100).map((s) => `L${s.line} ${h(s.reason)} : ${h(s.text)}`).join('\n')}</div></details>` : ''}
      <p class="small muted">Décollages/atterrissages : non renseignés dans l'ancien carnet (cases vides). Heures de nuit : calculées automatiquement.</p></div>`,
    `<button class="btn primary" id="doImp" ${fresh.length ? '' : 'disabled'}>Importer</button>`);
    $('#doImp').onclick = async () => {
      await db.putMany('flights', fresh);
      S.flights.push(...fresh);
      sortFlights();
      if (res.self && !S.settings.selfName) {
        S.settings.selfName = res.self.name;
        S.settings.selfId = res.self.id;
        await saveSettings();
      }
      closeDlg();
      toast(`${fresh.length} entrées importées`);
      go('home');
    };
  } catch (e) {
    console.error(e);
    alert('Import impossible : ' + e.message);
  } finally {
    $('#impLegacy') && ($('#impLegacy').value = '');
  }
}

// ---- import roster
let pdfjsP = null;
async function loadPdfjs() {
  if (!pdfjsP) {
    pdfjsP = import('../vendor/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
      return m;
    });
  }
  return pdfjsP;
}

/** Compare one parsed roster with the logbook. */
function analyzeRoster(r) {
  r.flights.forEach(finalize);
  const from = Date.UTC(+r.period.from.slice(0, 4), +r.period.from.slice(5, 7) - 1, +r.period.from.slice(8, 10));
  const to = Date.UTC(+r.period.to.slice(0, 4), +r.period.to.slice(5, 7) - 1, +r.period.to.slice(8, 10)) + DAY;
  const inPeriod = S.flights.filter((f) => f.off >= from && f.off < to);
  // flights from an earlier import still "planned" are replaced by the new roster (user data carried over)
  const replaceable = inPeriod.filter((f) => f.source === 'roster' && f.planned);
  const keep = inPeriod.filter((f) => !replaceable.includes(f));
  const num = (n) => String(n || '').replace(/^[A-Z]{2,3}/, '').replace(/^0+/, '');
  const byNo = new Map(), byRoute = new Map();
  for (const f of keep) {
    if (f.kind !== 'flight') continue;
    if (f.flightNo) byNo.set(f.date + '|' + num(f.flightNo), f);
    byRoute.set(f.date + '|' + f.dep + '|' + f.arr, f);
  }
  const oldByNo = new Map(), oldByRoute = new Map();
  for (const f of replaceable) {
    if (f.flightNo) oldByNo.set(f.date + '|' + num(f.flightNo), f);
    oldByRoute.set(f.date + '|' + f.dep + '|' + f.arr, f);
  }
  const enrich = [], fresh = [], missedPast = [], missedDone = [], updated = [], changes = [];
  const usedOld = new Set();
  let upToDate = 0;
  const hhmm = (ms) => isoClock(new Date(ms));
  for (const f of r.flights) {
    const ex = byNo.get(f.date + '|' + num(f.flightNo)) || byRoute.get(f.date + '|' + f.dep + '|' + f.arr);
    const old = !ex && (oldByNo.get(f.date + '|' + num(f.flightNo)) || oldByRoute.get(f.date + '|' + f.dep + '|' + f.arr));
    if (old && !usedOld.has(old.id)) {
      usedOld.add(old.id);
      // same flight as in the previous import: keep its id and what the pilot already entered
      const g = { ...f, id: old.id, reg: old.reg || f.reg, tkoff: old.tkoff, ldg: old.ldg, toBy: old.toBy, ldgBy: old.ldgBy, training: old.training,
        remarks: old.remarks, nightManual: old.nightManual, type: old.reg ? old.type : f.type };
      finalize(g);
      const what = [];
      if (old.off !== g.off || old.on !== g.on) what.push(`${hhmm(old.off)}-${hhmm(old.on)} → ${hhmm(g.off)}-${hhmm(g.on)}`);
      if (old.dep !== g.dep || old.arr !== g.arr) what.push(`${old.dep}-${old.arr} → ${g.dep}-${g.arr}`);
      const ck = (c) => (c || []).map((x) => nameKey(x.name)).sort().join(',');
      if (ck(old.crew) !== ck(g.crew)) what.push('équipage : ' + ((g.crew || []).map((c) => titleCase(c.name)).join(', ') || '—'));
      if (old.planned && !g.planned) what.push('réalisé (heures réelles)');
      if (what.length) changes.push({ kind: 'mod', f: g, what: what.join(' · ') });
      updated.push(g);
      continue;
    }
    if (ex) {
      const knownCrew = new Set((ex.crew || []).map((c) => nameKey(c.name)));
      const add = (f.crew || []).filter((c) => !knownCrew.has(nameKey(c.name)));
      const needPic = !ex.picName && f.picName && f.picName !== 'SELF';
      if (add.length || needPic || (f.cabin && !ex.cabin)) {
        const g = structuredClone(ex);
        g.crew = [...(g.crew || []), ...add];
        if (needPic) g.picName = f.picName;
        if (f.cabin && !g.cabin) g.cabin = f.cabin;
        if (!g.flightNo) g.flightNo = f.flightNo;
        enrich.push(g);
      } else upToDate++;
    } else if (f.on > now()) { fresh.push(f); if (replaceable.length) changes.push({ kind: 'add', f }); }
    else if (!f.planned) missedDone.push(f); // flown: actual times printed on the roster
    else missedPast.push(f); // planned but never logged (cancelled?)
  }
  const removed = replaceable.filter((f) => !usedOld.has(f.id));
  for (const f of removed) changes.push({ kind: 'del', f });
  // duty changes (report, end, activity) against the previous import
  const dutyChanges = [];
  for (const d of r.duties) {
    const o = S.duties.find((x) => x.id === d.id);
    if (!o) continue;
    const label = (x) => (x.code === 'FLT' ? (x.sectors || []).map((t) => t.trim()).join(' · ') : x.code) || '—';
    const t = (x) => (x.start ? hhmm(x.start) : '') + (x.end ? '-' + hhmm(x.end) : '');
    const relevant = (x) => x.code === 'FLT' || isSimCode(x.code) || (x.start && !x.off);
    if (!relevant(o) && !relevant(d)) continue;
    if (label(o) !== label(d) || t(o) !== t(d)) dutyChanges.push({ date: d.date, before: `${label(o)} ${t(o)}`.trim(), after: `${label(d)} ${t(d)}`.trim(), o, d, base: (r.owner && r.owner.base) || S.settings.base });
  }
  changes.sort((a, b) => (a.f.off || 0) - (b.f.off || 0));
  const today = isoDate(new Date(now()));
  const kind = r.period.to < today ? 'past' : r.period.from > today ? 'future' : 'current';
  return { r, kind, replaceable: removed, updated, changes, dutyChanges, enrich, fresh, missedPast, missedDone, upToDate };
}


// ---------------------------------------------------------------- AUTO SYNC (home computer → encrypted secret gist → app)
// Envelope (file carnet-roster.json in the gist): {v:1, ts, alg:'AES-GCM', iv: b64(12 bytes), ct: b64(ciphertext+tag)}
// Plaintext: {v:1, source, fetchedAt, files:[{name, type, b64}]}. Key: 32 random bytes, base64.
// The computer also keeps an encrypted health report in carnet-status.json (same envelope):
// {v:1, kind:'status', at, ok, msg, tokenExpires} — updated at every fetch attempt.
const b64ToBytes = (b) => Uint8Array.from(atob(String(b).replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '')), (c) => c.charCodeAt(0));
const SYNC_SILENT_MS = 36 * 3600000; // the computer fetches at least 4 times a day
const fmtDT = (ms) => new Date(ms).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
async function syncDecrypt(key, env) {
  const k = await crypto.subtle.importKey('raw', b64ToBytes(key), 'AES-GCM', false, ['decrypt']);
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(env.iv) }, k, b64ToBytes(env.ct)); } catch (e) { throw new Error('clé incorrecte'); }
  return JSON.parse(new TextDecoder().decode(plain));
}
/** Short readable form of the PC's error: no terminal colour codes, no Playwright call log. */
function pcMsg(m) {
  if (!m) return '';
  let t = String(m).replace(/\x1b?\[\d+m/g, '').split(/\s*Call log:/)[0].replace(/\s+/g, ' ').trim();
  if (/Timeout \d+ms exceeded/.test(t)) {
    const what = (String(m).match(/name: '([^']+)'/) || [])[1];
    t = `eCrew n'a pas répondu à temps${what ? ` (bouton « ${what} »)` : ''}`;
  }
  return t.length > 160 ? t.slice(0, 157) + '…' : t;
}
/** Problem with the home computer worth showing on the home screen ('' if all is well). */
function syncAlert() {
  if (!S.settings.syncGist || !S.settings.syncKey || !S.syncState) return '';
  const pc = S.syncState.pc;
  if (!pc || !pc.at) return '';
  const t = Date.now(), out = [];
  if (t - pc.at > SYNC_SILENT_MS) out.push(`Aucune nouvelle de l'ordinateur depuis le ${fmtDT(pc.at)} : PC éteint, hors ligne, ou jeton GitHub expiré ?`);
  else if (!pc.ok) out.push(`Ordinateur : ${pcMsg(pc.msg) || 'dernier relevé en échec'}.`);
  if (pc.tokenExpires && pc.tokenExpires - t < 14 * DAY) {
    out.push(pc.tokenExpires <= t
      ? 'Le jeton GitHub de l\'ordinateur a expiré : créez-en un nouveau, puis lancez « renouveler-jeton-github » sur le PC.'
      : `Le jeton GitHub de l'ordinateur expire le ${new Date(pc.tokenExpires).toLocaleDateString('fr-FR')} : créez-en un nouveau, puis lancez « renouveler-jeton-github » sur le PC.`);
  }
  return out.join(' ');
}
function showSyncAlert() {
  const old = $('#syncAlert');
  if (old) old.remove();
  const msg = syncAlert();
  const v = $('#view');
  if (msg && v && (S.tab === 'home' || !S.tab)) v.insertAdjacentHTML('afterbegin', `<div class="warnbox" id="syncAlert" style="margin-bottom:12px">⚠ <b>Synchro eCrew</b> — ${h(msg)}</div>`);
}
function syncStatus() {
  if (!S.settings.syncGist || !S.settings.syncKey) return 'Non configurée.';
  const st = S.syncState || {};
  return [st.checked ? 'Dernière vérification : ' + fmtDT(st.checked) : '',
    st.ts ? 'roster relevé le ' + fmtDT(st.ts) : '',
    st.pc && st.pc.at ? 'ordinateur actif le ' + fmtDT(st.pc.at) : '', st.msg || '', syncAlert() ? '⚠ ' + syncAlert() : ''].filter(Boolean).join(' · ');
}
async function syncCheck(manual) {
  const id = S.settings.syncGist, key = S.settings.syncKey;
  if (!id || !key) { if (manual) toast('Renseignez le gist et la clé'); return; }
  if (S.syncBusy) return;
  if (!S.syncState) { S.syncState = await db.getMeta('syncState', {}); showSyncAlert(); }
  if (!manual && S.syncState.checked && Date.now() - S.syncState.checked < 10 * 60000) return;
  if (!navigator.onLine) { if (manual) toast('Pas de réseau'); return; }
  S.syncBusy = true;
  const done = async (msg) => { S.syncState.checked = Date.now(); S.syncState.msg = msg; await db.setMeta('syncState', S.syncState); const el = $('#syState'); if (el) el.textContent = syncStatus(); showSyncAlert(); if (manual) toast(msg, 4000); };
  try {
    const r = await fetch(`https://api.github.com/gists/${id}`, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(r.status === 404 ? 'gist introuvable' : 'GitHub HTTP ' + r.status);
    const g = await r.json();
    const sf = (g.files || {})['carnet-status.json'];
    if (sf && !sf.truncated) {
      try {
        const st = await syncDecrypt(key, JSON.parse(sf.content));
        if (st && st.at) S.syncState.pc = { at: st.at, ok: st.ok !== false, msg: String(st.msg || ''), tokenExpires: st.tokenExpires || null };
      } catch (e) { /* unreadable report: ignored, the roster below gives the key error if any */ }
    }
    const lf = (g.files || {})['carnet-logbook.json'];
    if (lf) {
      const lenv = JSON.parse(lf.truncated ? await (await fetch(lf.raw_url, { cache: 'no-store' })).text() : lf.content);
      if (!(lenv.ts && S.syncState.logTs && lenv.ts <= S.syncState.logTs)) {
        const ldata = await syncDecrypt(key, lenv);
        const n = await applyLogbookRegs(ldata.files || []);
        S.syncState.logTs = lenv.ts || Date.now();
        await db.setMeta('syncState', S.syncState);
        if (n) setTimeout(() => toast(`Immatriculations ajoutées sur ${n} vol${n > 1 ? 's' : ''} (récap carnet eCrew)`, 4500), manual ? 4500 : 0);
      }
    }
    const f = (g.files || {})['carnet-roster.json'];
    if (!f) throw new Error('fichier carnet-roster.json absent du gist');
    const env = JSON.parse(f.truncated ? await (await fetch(f.raw_url, { cache: 'no-store' })).text() : f.content);
    if (env.ts && S.syncState.ts && env.ts <= S.syncState.ts) { await done('Rien de nouveau'); return; }
    const data = await syncDecrypt(key, env);
    const files = (data.files || []).map((x) => new File([b64ToBytes(x.b64)], x.name || 'roster.pdf', { type: x.type || 'application/pdf' }));
    // the roster is marked received only once imported: a closed dialog offers it again at the next check
    const markDone = async () => { S.syncState.ts = env.ts || Date.now(); await db.setMeta('syncState', S.syncState); };
    if (!files.length) { await markDone(); await done('Message vide'); return; }
    await done(`Nouveau roster reçu (${files.length} fichier${files.length > 1 ? 's' : ''}) : appuyez sur Importer`);
    if (!manual && $('#dlg').open) return; // never replace a window in use: the roster is offered again later
    await importRosterFiles(files, { received: Date.parse(data.fetchedAt) || env.ts || null, onImported: markDone });
  } catch (e) {
    await done('Synchro impossible : ' + e.message);
  } finally { S.syncBusy = false; }
}

/** Registrations from the eCrew "Pilot LogBook report" CSV, put on flights that have none. Returns how many. */
async function applyLogbookRegs(files) {
  const rows = [];
  for (const x of files) if (/csv/i.test(x.type || '') || /\.csv$/i.test(x.name || '')) rows.push(...parseLogbookCsv(new TextDecoder().decode(b64ToBytes(x.b64))));
  if (!rows.length) return 0;
  const m = matchLogbook(S.flights, rows);
  const byId = new Map(m.fill.map((x) => [x.id, x.reg]));
  const changed = [];
  for (const f of S.flights) {
    if (!byId.has(f.id)) continue;
    const g = { ...f, reg: prettyReg(byId.get(f.id)) };
    finalize(g);
    changed.push(g);
  }
  if (changed.length) {
    await db.putMany('flights', changed);
    for (const g of changed) S.flights[S.flights.findIndex((z) => z.id === g.id)] = g;
    render();
  }
  return changed.length;
}

/** Files shared to the app from another app (eCrew, mail…) through Android's share menu. */
async function importSharedFiles() {
  if (!/[?&]shared=1/.test(location.search) || !('caches' in window)) return;
  history.replaceState(null, '', location.pathname + location.hash);
  try {
    const c = await caches.open('carnet-shared');
    const files = [];
    for (const req of await c.keys()) {
      const r = await c.match(req);
      const name = decodeURIComponent(r.headers.get('x-name') || 'roster.pdf');
      files.push(new File([await r.blob()], name, { type: r.headers.get('content-type') || 'application/pdf' }));
      await c.delete(req);
    }
    if (!files.length) { toast('Aucun fichier reçu : partagez le roster en PDF'); return; }
    await importRosterFiles(files);
  } catch (e) { toast('Import du fichier partagé impossible : ' + e.message, 5000); }
}

async function importRosterFiles(files, opts = {}) {
  files = [...(files || [])];
  if (!files.length) return;
  const results = [], errors = [];
  try {
    const pdfjs = await loadPdfjs();
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      toast(`Lecture du roster ${i + 1}/${files.length}…`, 8000);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // %PDF
        if (!isPdf) throw new Error("format non pris en charge (PDF uniquement pour l'instant)");
        const pages = await pdfToItems(pdfjs, bytes);
        results.push(analyzeRoster(parseRoster(pages)));
      } catch (e) {
        errors.push(`${file.name} : ${e.message}`);
      }
    }
  } finally {
    $('#impRoster') && ($('#impRoster').value = '');
  }
  if (!results.length) { alert('Lecture du roster impossible :\n' + errors.join('\n')); return; }
  results.sort((a, b) => a.r.period.from.localeCompare(b.r.period.from));
  for (let i = results.length - 1; i > 0; i--) if (results[i].r.period.from === results[i - 1].r.period.from) results.splice(i, 1);
  const sum = (k) => results.reduce((s, x) => s + (Array.isArray(x[k]) ? x[k].length : x[k]), 0);
  const missed = results.flatMap((x) => x.missedPast);
  const done = results.flatMap((x) => x.missedDone);
  const KIND = { past: 'Passé (réalisé)', current: 'En cours', future: 'À venir (planning)' };
  const table = (list, cols) => list.length ? `<div class="scrollx"><table class="t"><tr><th>Période</th>${cols.map((c) => `<th>${c[0]}</th>`).join('')}</tr>${list.map((x) => `<tr><td style="text-align:left">${fmtDateShort(x.r.period.from)} → ${fmtDateShort(x.r.period.to)}</td>${cols.map((c) => `<td>${c[1](x)}</td>`).join('')}</tr>`).join('')}</table></div>` : '';
  const pastL = results.filter((x) => x.kind === 'past'), futL = results.filter((x) => x.kind !== 'past');
  const owner = results[0].r.owner;
  const dutyRows = (x) => x.r.duties.filter((d) => d.code === 'FLT' || isSimCode(d.code)).map((d) => `<tr><td>${fmtDateShort(d.date)}</td><td style="text-align:left">${h(d.code === 'FLT' ? d.sectors.join(' · ') : 'Simulateur ' + d.code)}</td><td>${d.start ? isoClock(new Date(d.start)) : ''}</td><td>${d.end ? isoClock(new Date(d.end)) : ''}</td></tr>`).join('');
  openDlg(results.length === 1 ? `Roster ${fmtDate(results[0].r.period.from)} → ${fmtDate(results[0].r.period.to)}` : `${results.length} rosters`, `<div class="dlg-b">
    ${owner ? `<p class="small">${h(titleCase(owner.name))} · ${h(owner.rank)} · base ${h(owner.base)} · ${h(owner.type)}</p>` : ''}
    ${errors.length ? `<div class="warnbox small" style="margin-bottom:8px">Non lus :<br>${errors.map(h).join('<br>')}</div>` : ''}
    <div id="sncBox">${sncBoxHtml(results.flatMap((x) => x.dutyChanges), opts.received || now(), !!opts.received)}</div>
    ${(() => {
      const ch = results.flatMap((x) => x.changes), dc = results.flatMap((x) => x.dutyChanges);
      if (!ch.length && !dc.length) return results.some((x) => x.updated.length) ? '<div class="small" style="margin-bottom:8px">✓ Aucun changement par rapport au roster déjà importé.</div>' : '';
      const ico = { add: '➕', del: '✖', mod: '✎' };
      return `<div class="card" style="background:var(--bg);margin-bottom:10px"><h2>Changements depuis le dernier import</h2>
        ${dc.length ? `<div class="small" style="margin-bottom:6px">${dc.map((d) => `<div><b>${fmtDateShort(d.date)}</b> : ${h(d.before)} → <b>${h(d.after)}</b></div>`).join('')}</div>` : ''}
        ${ch.length ? `<div class="small">${ch.map((c) => `<div>${ico[c.kind]} ${fmtDateShort(c.f.date)} ${h(c.f.flightNo)} ${h(c.f.dep)}-${h(c.f.arr)}${c.kind === 'add' ? ` ${isoClock(new Date(c.f.off))}-${isoClock(new Date(c.f.on))} ajouté` : c.kind === 'del' ? ' supprimé' : ' : ' + h(c.what)}</div>`).join('')}</div>` : ''}
        <div class="small muted" style="margin-top:6px">Immatriculations, décollages/atterrissages et remarques déjà saisis sont conservés.</div></div>`;
    })()}
    ${pastL.length ? `<h3 style="margin-top:4px">📒 Rosters passés : mise à jour du carnet</h3>
      <p class="small muted" style="margin:0 0 6px">Les vols déjà dans le carnet reçoivent les noms des pilotes ; vos heures, immatriculations et décollages/atterrissages ne sont pas modifiés. Les mises en place (*) sont comptées en positionnement pour la paye.</p>
      ${table(pastL, [['Vols', (x) => x.r.flights.length], ['Complétés', (x) => x.enrich.length], ['À jour', (x) => x.upToDate], ['Absents', (x) => x.missedDone.length + x.missedPast.length]])}` : ''}
    ${futL.length ? `<h3 style="margin-top:12px">🗓 Rosters en cours / à venir : planning</h3>
      <p class="small muted" style="margin:0 0 6px">Les vols à venir sont ajoutés comme « prévus » (heures programmées) et remplacent un planning importé précédemment. Ils serviront au prochain duty et au FDP.</p>
      ${futL.length === 1 && results.length === 1 ? `<div class="scrollx"><table class="t"><tr><th>Date</th><th>Activité</th><th>Début</th><th>Fin</th></tr>${dutyRows(futL[0])}</table></div>`
        : table(futL, [['Statut', (x) => KIND[x.kind]], ['Vols', (x) => x.r.flights.length], ['Ajoutés', (x) => x.fresh.length], ['Complétés', (x) => x.enrich.length]])}` : ''}
    ${done.length ? `<div class="warnbox small" style="margin-top:10px"><b>${done.length} vol(s) réalisé(s) absent(s) du carnet</b> (heures réelles lues sur le roster) :<br>${done.slice(0, 60).map((f) => `${fmtDateShort(f.date)} ${h(f.flightNo)} ${h(f.dep)}-${h(f.arr)} ${isoClock(new Date(f.off))}-${isoClock(new Date(f.on))}`).join(', ')}
      <label class="check" style="margin-top:8px"><input type="checkbox" id="addDone" checked> Les ajouter au carnet</label></div>` : ''}
    ${missed.length ? `<div class="warnbox small" style="margin-top:10px"><b>${missed.length} vol(s) prévu(s) passé(s) sans heures réelles</b> (annulés ou modifiés ?) :<br>${missed.slice(0, 60).map((f) => `${fmtDateShort(f.date)} ${h(f.flightNo)} ${h(f.dep)}-${h(f.arr)}`).join(', ')}
      <label class="check" style="margin-top:8px"><input type="checkbox" id="addPast"> Les ajouter quand même (à compléter)</label></div>` : ''}
  </div>`,
  `<button class="btn primary" id="doRos">Importer</button>`);
  const allDc = results.flatMap((x) => x.dutyChanges);
  let sncT = opts.received || now();
  const bindSnc = () => {
    const el = $('#sncT');
    if (el) el.onchange = () => { const t = new Date(el.value).getTime(); if (!isNaN(t)) { sncT = t; $('#sncBox').innerHTML = sncBoxHtml(allDc, sncT, !!opts.received); bindSnc(); } };
  };
  bindSnc();
  $('#doRos').onclick = async () => {
    // SNC decisions: accepted SNCs are paid (prime de disponibilité immédiate), refusals count towards the 12 per year
    S.sncLog = S.sncLog || {};
    allDc.forEach((c, i) => {
      const v = sncVerdict(c, sncT);
      if (!v.snc) return;
      const dec = (document.querySelector(`input[name="snc${i}"]:checked`) || {}).value || 'refuse';
      if (dec === 'none') { delete S.sncLog[c.date]; return; }
      S.sncLog[c.date] = { date: c.date, decision: dec, reason: v.reason, received: new Date(sncT).toISOString() };
      if (dec === 'accept') c.d.snc = true;
    });
    await db.setMeta('sncLog', S.sncLog);
    // WFLY triggered: a day that was WFLY in the previous import is now an activity
    S.wflyLog = S.wflyLog || {};
    let wflyNew = 0;
    for (const x of results) for (const d of x.r.duties) {
      const w = wflyFromChange(S.duties.find((y) => y.id === d.id), d);
      if (w && !S.wflyLog[w.date]) { S.wflyLog[w.date] = { ...w, detected: new Date(sncT).toISOString() }; wflyNew++; }
    }
    if (wflyNew) await db.setMeta('wflyLog', S.wflyLog);
    // keep an SNC flag from an earlier import of the same day
    for (const x of results) for (const d of x.r.duties) { const o = S.duties.find((y) => y.id === d.id); if (o && o.snc && d.snc == null) d.snc = o.snc; }
    const addPast = $('#addPast') && $('#addPast').checked;
    const addDone = $('#addDone') && $('#addDone').checked;
    let nAdded = 0, nEnriched = 0;
    for (const x of results) {
      const repIds = new Set(x.replaceable.map((f) => f.id));
      await db.delMany('flights', [...repIds]);
      S.flights = S.flights.filter((f) => !repIds.has(f.id));
      const added = [...x.fresh, ...(addPast ? x.missedPast : []), ...(addDone ? x.missedDone : [])];
      await db.putMany('flights', [...added, ...x.enrich, ...x.updated]);
      S.flights.push(...added);
      for (const g of x.updated) { const i = S.flights.findIndex((f) => f.id === g.id); if (i >= 0) S.flights[i] = g; else S.flights.push(g); }
      for (const g of x.enrich) S.flights[S.flights.findIndex((f) => f.id === g.id)] = g;
      await db.putMany('duties', x.r.duties);
      const ids = new Set(x.r.duties.map((d) => d.id));
      S.duties = S.duties.filter((d) => !ids.has(d.id)).concat(x.r.duties);
      nAdded += added.length; nEnriched += x.enrich.length;
    }
    sortFlights();
    if (owner) {
      let changed = false;
      if (!S.settings.base) { S.settings.base = owner.base; changed = true; }
      if (!S.settings.selfName) { S.settings.selfName = titleCase(owner.name); changed = true; }
      const ids2 = S.settings.selfId ? S.settings.selfId.split(/[ ,;]+/) : [];
      if (!ids2.includes(owner.id)) { ids2.push(owner.id); S.settings.selfId = ids2.join(' '); changed = true; }
      if (changed) await saveSettings();
    }
    if (opts.onImported) await opts.onImported();
    closeDlg();
    toast(`${results.length} roster(s) importé(s) : ${nAdded} vol(s) ajouté(s), ${nEnriched} complété(s)`, 4500);
    go('home');
  };
}

// ---- backup / export
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
async function backupJson() {
  await shareBackup();
}
async function restoreJson(file) {
  if (!file) return;
  try {
    await restoreData(JSON.parse(await file.text()));
  } catch (e) {
    alert('Restauration impossible : ' + e.message);
  }
}

async function restoreData(data) {
  {
    if (data.app !== 'carnet-de-vol' || !Array.isArray(data.flights)) throw new Error('fichier non reconnu');
    if (!confirm(`Restaurer ${data.flights.length} entrées du ${data.exported?.slice(0, 10)} ? Le carnet actuel sera remplacé.`)) return;
    await db.clear('flights'); await db.clear('duties');
    await db.putMany('flights', data.flights);
    await db.putMany('duties', data.duties || []);
    S.flights = data.flights; S.duties = data.duties || [];
    if (data.payExtras) { S.payExtras = data.payExtras; await db.setMeta('payExtras', S.payExtras); }
    if (data.payslips) { S.payslips = data.payslips; await db.setMeta('payslips', S.payslips); }
    if (data.rateVersions) { await saveRates(data.rateVersions); }
    if (data.sncLog) { S.sncLog = data.sncLog; await db.setMeta('sncLog', S.sncLog); }
    if (data.wflyLog) { S.wflyLog = data.wflyLog; await db.setMeta('wflyLog', S.wflyLog); }
    if (data.ftlTable) { S.ftlTable = data.ftlTable; await db.setMeta('ftlTable', S.ftlTable); }
    if (Array.isArray(data.expenses)) { await db.clear('expenses'); await db.putMany('expenses', data.expenses); S.expenses = data.expenses; }
    S.settings = { ...S.settings, ...(data.settings || {}) }; await saveSettings();
    S.prior = data.prior || null; await db.setMeta('prior', S.prior);
    sortFlights(); applyTheme();
    toast(`Carnet restauré : ${data.flights.length} entrées`, 4000); go('home');
  }
}
function exportRows(list) {
  const head = ['Date', 'N° vol', 'Départ', 'Off (UTC)', 'Arrivée', 'On (UTC)', 'Type', 'Immat', 'Block', 'Nuit', 'Jour', 'IFR', 'SE', 'ME', 'Multi-pilote',
    'Fonction', 'PIC', 'Déc. jour', 'Déc. nuit', 'Att. jour', 'Att. nuit', 'Training', 'Pilotes', 'SIM type', 'SIM durée', 'Remarques', 'Prévu'];
  const rows = list.map((f) => {
    const et = engineTimes(f);
    return [fmtDate(f.date), f.flightNo || '', f.dep || '', f.off ? isoClock(new Date(f.off)) : '', f.arr || '', f.on ? isoClock(new Date(f.on)) : '',
      f.kind === 'sim' ? 'SIM' : typeName(f), f.reg || '', fmtHM(f.block), fmtHM(f.night), fmtHM((f.block || 0) - (f.night || 0)), f.ifr ? fmtHM(f.block) : '',
      fmtHM(et.se), fmtHM(et.me), fmtHM(et.mp), f.kind === 'sim' ? '' : f.role, f.picName || '', f.toDay || '', f.toNight || '', f.ldgDay || '', f.ldgNight || '',
      f.training ? 'T' : '', crewToText(f.crew), f.simType || '', f.kind === 'sim' ? fmtHM(f.simMin) : '', f.remarks || '', f.planned ? 'oui' : ''];
  });
  return [head, ...rows];
}
function downloadCsv(list, name) {
  const csv = exportRows(list).map((r) => r.map((c) => /[;"\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c).join(';')).join('\n');
  download(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), name);
}
function exportXlsx() {
  if (!window.XLSX) return toast('Excel indisponible');
  const ws = window.XLSX.utils.aoa_to_sheet(exportRows(S.flights));
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Carnet');
  const out = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  download(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `carnet-${isoDate(new Date())}.xlsx`);
}

window.addEventListener('error', (e) => alert('Erreur : ' + (e.message || e)));
window.addEventListener('unhandledrejection', (e) => alert('Erreur : ' + (e.reason && e.reason.message || e.reason)));
boot().catch((e) => {
  console.error(e);
  $('#view').innerHTML = `<div class="card">Erreur au démarrage : ${h(e.message)}</div>`;
});
