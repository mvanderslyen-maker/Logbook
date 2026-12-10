// EFB-style calculators: unit conversions, ISA / altimetry, speeds and Mach, wind, descent, fuel.
// All functions are pure and unit-explicit. Feet, knots, hPa, °C unless stated.

export const FT = 0.3048;            // m per ft
export const NM = 1852;              // m per NM
export const LB = 0.45359237;        // kg per lb
export const USG = 3.785411784;      // L per US gal
export const IMPG = 4.54609;         // L per imperial gal
export const INHG = 33.8638866667;   // hPa per inHg
export const MMHG = 1.33322387415;   // hPa per mmHg
export const PSI = 68.9475729318;    // hPa per psi

/** Unit categories: each unit has a factor to the base unit (or to/from functions). */
export const UNITS = {
  masse: { label: 'Masse / poids', units: [['kg', 'kg', 1], ['lb', 'lb', LB], ['t', 'tonne', 1000], ['oz', 'once', LB / 16]] },
  volume: { label: 'Volume', units: [['L', 'litre', 1], ['USG', 'gallon US', USG], ['IG', 'gallon impérial', IMPG], ['m3', 'm³', 1000], ['qt', 'quart US', USG / 4]] },
  longueur: { label: 'Distance / longueur', units: [['m', 'mètre', 1], ['ft', 'pied', FT], ['NM', 'mille nautique', NM], ['km', 'kilomètre', 1000], ['SM', 'mile terrestre', 1609.344], ['in', 'pouce', 0.0254], ['yd', 'yard', 0.9144]] },
  hauteur: { label: 'Hauteur / altitude', units: [['ft', 'pied', FT], ['m', 'mètre', 1], ['FL', 'niveau de vol', FT * 100]] },
  vitesse: { label: 'Vitesse', units: [['kt', 'nœud', NM / 3600], ['km/h', 'km/h', 1 / 3.6], ['m/s', 'm/s', 1], ['mph', 'mph', 0.44704], ['fpm', 'ft/min', FT / 60]] },
  temperature: { label: 'Température', units: [['C', '°C', null], ['F', '°F', null], ['K', 'kelvin', null]] },
  pression: { label: 'Pression', units: [['hPa', 'hPa / mbar', 1], ['inHg', 'inHg', INHG], ['mmHg', 'mmHg', MMHG], ['psi', 'psi', PSI], ['kPa', 'kPa', 10]] },
};

export function convert(cat, value, from, to) {
  if (value == null || isNaN(value)) return NaN;
  if (cat === 'temperature') {
    const c = from === 'C' ? value : from === 'F' ? (value - 32) * 5 / 9 : value - 273.15;
    return to === 'C' ? c : to === 'F' ? c * 9 / 5 + 32 : c + 273.15;
  }
  const u = UNITS[cat].units;
  const f = u.find((x) => x[0] === from)[2], t = u.find((x) => x[0] === to)[2];
  return value * f / t;
}

// ---------------------------------------------------------------- ISA atmosphere
const T0 = 288.15, P0 = 1013.25, L = 0.0065, G = 9.80665, R = 287.05287;
const EXP = G / (R * L); // 5.25588
export const A0 = 661.4786; // speed of sound at sea level ISA, kt

/** ISA temperature (°C) at pressure altitude (ft). */
export function isaTemp(paFt) {
  const h = paFt * FT;
  return (h <= 11000 ? T0 - L * h : 216.65) - 273.15;
}
/** ISA pressure (hPa) at pressure altitude (ft). */
export function isaPressure(paFt) {
  const h = paFt * FT;
  if (h <= 11000) return P0 * Math.pow(1 - L * h / T0, EXP);
  const p11 = P0 * Math.pow(1 - L * 11000 / T0, EXP);
  return p11 * Math.exp(-G * (h - 11000) / (R * 216.65));
}
/** Pressure altitude (ft) for a static pressure (hPa). */
export function pressureAltitude(pHpa) {
  const p11 = isaPressure(11000 / FT);
  if (pHpa >= p11) return (T0 / L) * (1 - Math.pow(pHpa / P0, 1 / EXP)) / FT;
  return (11000 - Math.log(pHpa / p11) * R * 216.65 / G) / FT;
}
/** Station pressure QFE (hPa) from QNH and elevation (ft), ISA law. */
export function qfeFromQnh(qnh, elevFt) {
  return qnh * Math.pow(1 - L * elevFt * FT / T0, EXP);
}
export function qnhFromQfe(qfe, elevFt) {
  return qfe / Math.pow(1 - L * elevFt * FT / T0, EXP);
}
/** Pressure altitude (ft) of an aerodrome / aircraft at elevation (ft) with QNH. */
export function paFromQnh(elevFt, qnh) {
  return pressureAltitude(qfeFromQnh(qnh, elevFt));
}
/** Density altitude (ft): altitude in ISA with the same air density. */
export function densityAltitude(paFt, oatC) {
  const p = isaPressure(paFt), T = oatC + 273.15;
  const rho = p * 100 / (R * T), rho0 = P0 * 100 / (R * T0);
  // troposphere inverse of rho/rho0 = (1 - L h / T0)^(EXP-1)
  return (T0 / L) * (1 - Math.pow(rho / rho0, 1 / (EXP - 1))) / FT;
}
/** ICAO PANS-OPS cold temperature correction (ft) for a height (ft) above the aerodrome. */
export function coldTempCorrection(heightFt, aeroTempC, aeroElevFt) {
  if (aeroTempC >= isaTemp(aeroElevFt)) return 0;
  const t0 = aeroTempC + 0.00198 * aeroElevFt; // equivalent sea-level temperature
  return heightFt * ((15 - t0) / (273 + t0 - 0.5 * 0.00198 * (heightFt + aeroElevFt)));
}

// ---------------------------------------------------------------- speeds
/** Local speed of sound (kt) for a static air temperature (°C). */
export const soundSpeed = (satC) => A0 * Math.sqrt((satC + 273.15) / T0);
export const tasFromMach = (m, satC) => m * soundSpeed(satC);
export const machFromTas = (tas, satC) => tas / soundSpeed(satC);
/** TAT (°C) from SAT and Mach (recovery factor 1). */
export const tatFromSat = (satC, m, k = 1) => (satC + 273.15) * (1 + 0.2 * k * m * m) - 273.15;
export const satFromTat = (tatC, m, k = 1) => (tatC + 273.15) / (1 + 0.2 * k * m * m) - 273.15;
/** Impact pressure (hPa) for a calibrated airspeed (kt). */
const qcFromCas = (cas) => P0 * (Math.pow(1 + 0.2 * (cas / A0) ** 2, 3.5) - 1);
const casFromQc = (qc) => A0 * Math.sqrt(5 * (Math.pow(qc / P0 + 1, 2 / 7) - 1));
/** Mach for a CAS (kt) at a pressure altitude (ft) — subsonic. */
export function machFromCas(cas, paFt) {
  const qc = qcFromCas(cas), p = isaPressure(paFt);
  return Math.sqrt(5 * (Math.pow(qc / p + 1, 2 / 7) - 1));
}
export function casFromMach(m, paFt) {
  const p = isaPressure(paFt);
  return casFromQc(p * (Math.pow(1 + 0.2 * m * m, 3.5) - 1));
}
/** CAS → TAS (kt) at pressure altitude and SAT (°C). */
export const tasFromCas = (cas, paFt, satC) => tasFromMach(machFromCas(cas, paFt), satC);
export const casFromTas = (tas, paFt, satC) => casFromMach(machFromTas(tas, satC), paFt);
/** Crossover altitude (ft): where the CAS and the Mach give the same speed. */
export function crossoverAltitude(cas, m) {
  const qc = qcFromCas(cas);
  const p = qc / (Math.pow(1 + 0.2 * m * m, 3.5) - 1);
  return pressureAltitude(p);
}
/** Equivalent airspeed from CAS (compressibility correction), kt. */
export function easFromCas(cas, paFt) {
  const m = machFromCas(cas, paFt);
  return m * A0 * Math.sqrt(isaPressure(paFt) / P0);
}

// ---------------------------------------------------------------- wind
const RAD = Math.PI / 180;
/** Head / cross wind for a runway or track (deg) and wind from (deg) / speed. Positive head = headwind, positive cross = from the right. */
export function windComponents(rwyDeg, windDir, windKt) {
  const a = (windDir - rwyDeg) * RAD;
  return { head: windKt * Math.cos(a), cross: windKt * Math.sin(a) };
}
/** Wind triangle: heading, ground speed and drift for a true course, TAS and wind. */
export function windTriangle(courseDeg, tas, windDir, windKt) {
  const wca = Math.asin(Math.max(-1, Math.min(1, windKt * Math.sin((windDir - courseDeg) * RAD) / tas))) / RAD;
  const hdg = (courseDeg + wca + 360) % 360;
  const gs = tas * Math.cos(wca * RAD) - windKt * Math.cos((windDir - courseDeg) * RAD);
  return { hdg, gs, wca };
}

// ---------------------------------------------------------------- descent
/** Rate of descent (ft/min) for a ground speed (kt) and path angle (deg). */
export const rodFor = (gs, angleDeg) => gs * NM / FT / 60 * Math.tan(angleDeg * RAD);
/** Flight-path angle (deg) for a height to lose (ft) over a distance (NM). */
export const pathAngle = (heightFt, distNm) => Math.atan(heightFt * FT / (distNm * NM)) / RAD;
/** Distance (NM) to lose a height (ft) on a path angle (deg). */
export const distanceFor = (heightFt, angleDeg) => heightFt * FT / Math.tan(angleDeg * RAD) / NM;
/** Mach from TAT and SAT (°C): TAT/SAT = 1 + 0.2·k·M² (temperatures in kelvin). */
export const machFromTatSat = (tatC, satC, k = 1) => Math.sqrt(Math.max(0, 5 / k * ((tatC + 273.15) / (satC + 273.15) - 1)));
/** Altitude (ft, ISA) above the datum `toSet` for an altimeter reading taken with `fromSet` set (hPa). */
export function altimeterReset(readingFt, fromSet, toSet) {
  // an altimeter shifts its whole scale by a fixed height when the setting changes: reading = PA(p) − PA(setting)
  return readingFt + pressureAltitude(fromSet) - pressureAltitude(toSet);
}
/**
 * True altitude (ft above MSL) from an altimeter set to QNH, the QNH and the outside air temperature at the aircraft (°C).
 * The ISA deviation measured at the aircraft is assumed constant down to sea level:
 * z_true = z + ΔT/L · ln(T0 / (T0 − L·z)), L = 0.0019812 °C/ft.
 */
export function trueAltitude(readingFt, qnh, oatC) {
  const pa = readingFt + pressureAltitude(qnh);
  const dT = oatC - isaTemp(pa);
  const Lf = L * FT;
  const corr = dT / Lf * Math.log(T0 / (T0 - Lf * readingFt));
  return { pa, dT, corr, alt: readingFt + corr };
}
/** ICAO PANS-OPS temperature correction (ft, + = add to the published altitude) for a height above the aerodrome, cold or warm. */
export function tempCorrection(heightFt, aeroTempC, aeroElevFt) {
  const t0 = aeroTempC + 0.00198 * aeroElevFt;
  return heightFt * ((15 - t0) / (273 + t0 - 0.5 * 0.00198 * (heightFt + aeroElevFt)));
}
