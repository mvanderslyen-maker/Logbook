// Aircraft type catalogue: raw codes found in logbooks / rosters -> logbook data.
import { normReg } from './util.js';

// engine: 'ME' multi-engine, 'SE' single-engine. mp: multi-pilot certified.
export const TYPES = {
  '772': { name: 'B777-200', family: 'B777', engine: 'ME', mp: true },
  '773': { name: 'B777-300', family: 'B777', engine: 'ME', mp: true },
  '77W': { name: 'B777-300ER', family: 'B777', engine: 'ME', mp: true },
  '77L': { name: 'B777-200LR', family: 'B777', engine: 'ME', mp: true },
  '77F': { name: 'B777F', family: 'B777', engine: 'ME', mp: true },
  '777': { name: 'B777', family: 'B777', engine: 'ME', mp: true },
  '319-111': { name: 'A319', family: 'A320', engine: 'ME', mp: true },
  '320-214': { name: 'A320', family: 'A320', engine: 'ME', mp: true },
  '320-251N': { name: 'A320neo', family: 'A320', engine: 'ME', mp: true },
  '321-251NX': { name: 'A321neo', family: 'A320', engine: 'ME', mp: true },
  'DR400': { name: 'DR400', family: 'DR400', engine: 'SE', mp: false },
};

// Codes used by roster PDFs ("[319]") and other short spellings.
const ALIASES = {
  '319': '319-111', 'A319': '319-111', '320': '320-214', 'A320': '320-214',
  '32N': '320-251N', '20N': '320-251N', 'A20N': '320-251N', '320N': '320-251N',
  '321': '321-251NX', '21N': '321-251NX', 'A21N': '321-251NX', '32Q': '321-251NX',
  'B772': '772', 'B773': '773', 'B77W': '77W', 'B77L': '77L',
};

export function canonType(code) {
  if (!code) return '';
  const c = String(code).trim().toUpperCase().replace(/^\[|\]$/g, '');
  if (TYPES[c]) return c;
  if (ALIASES[c]) return ALIASES[c];
  return c;
}

export function typeInfo(code) {
  const c = canonType(code);
  return TYPES[c] || { name: c || '?', family: c || '?', engine: 'ME', mp: true };
}

let FLEET = {};
export function setFleet(f) {
  FLEET = {};
  for (const [reg, t] of Object.entries(f || {})) FLEET[normReg(reg)] = { reg, type: t };
}
export function fleetLookup(reg) {
  return FLEET[normReg(reg)] || null;
}
export function fleetList() {
  return Object.values(FLEET);
}
/** Pretty registration: A6EMN -> A6-EMN when known. */
export function prettyReg(reg) {
  const f = fleetLookup(reg);
  if (f) return f.reg;
  const r = String(reg || '').toUpperCase().trim();
  if (/^A6E[A-Z]{2}$/.test(r)) return 'A6-' + r.slice(2);
  return r;
}
