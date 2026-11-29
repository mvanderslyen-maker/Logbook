// Solar position + EASA night computation.
// EASA night = period between the end of evening civil twilight and the beginning
// of morning civil twilight, i.e. sun more than 6° below the horizon.

const RAD = Math.PI / 180;
export const NIGHT_ELEV = -6;

/** Sun elevation in degrees at time t (ms epoch) for lat/lon in degrees. */
export function sunElevation(t, lat, lon) {
  const n = t / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const ha = (gmst * 15 + lon) * RAD - ra;
  const la = lat * RAD;
  return Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha)) / RAD;
}

export function isNightAt(t, apt) {
  if (!apt) return false;
  return sunElevation(t, apt.lat, apt.lon) < NIGHT_ELEV;
}

function toVec(lat, lon) {
  const a = lat * RAD, b = lon * RAD;
  return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)];
}

/** Position along the great circle between a and b at fraction f. */
export function greatCircle(a, b, f) {
  const p = toVec(a.lat, a.lon), q = toVec(b.lat, b.lon);
  const dot = Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]));
  const om = Math.acos(dot);
  if (om < 1e-9) return { lat: a.lat, lon: a.lon };
  const s1 = Math.sin((1 - f) * om) / Math.sin(om), s2 = Math.sin(f * om) / Math.sin(om);
  const v = [s1 * p[0] + s2 * q[0], s1 * p[1] + s2 * q[1], s1 * p[2] + s2 * q[2]];
  return { lat: Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD, lon: Math.atan2(v[1], v[0]) / RAD };
}

/** Night minutes of a flight from off-block to on-block, sampled each minute along
 * the great-circle route. Returns null if an airport is unknown. */
export function nightMinutes(offMs, onMs, dep, arr) {
  if (!dep || !arr || !(onMs > offMs)) return null;
  const total = Math.round((onMs - offMs) / 60000);
  let night = 0;
  for (let i = 0; i < total; i++) {
    const f = (i + 0.5) / total;
    const pos = greatCircle(dep, arr, f);
    if (sunElevation(offMs + (i + 0.5) * 60000, pos.lat, pos.lon) < NIGHT_ELEV) night++;
  }
  return night;
}
