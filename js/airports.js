// Airport lookup by IATA or ICAO code. Data: data/airports.csv
// (icao,iata,lat,lon,tz) built from the MIT-licensed mwgg/Airports dataset.

const byCode = new Map();
const CLOSED = [
  ['EDDB', 'SXF', 52.380, 13.522, 'Europe/Berlin'],
  ['EDDT', 'TXL', 52.560, 13.288, 'Europe/Berlin'],
  ['OMDB', 'DXB', 25.253, 55.364, 'Asia/Dubai'],
];

export function loadAirportsText(text) {
  byCode.clear();
  for (const line of text.split('\n')) {
    const [icao, iata, lat, lon, tz] = line.split(',');
    if (!icao) continue;
    const a = { icao, iata, lat: +lat, lon: +lon, tz: tz || '' };
    byCode.set(icao, a);
    if (iata && !byCode.has('I:' + iata)) byCode.set('I:' + iata, a);
  }
  // Closed airports still present in old logbooks.
  for (const [icao, iata, lat, lon, tz] of CLOSED) {
    const a = { icao, iata, lat, lon, tz };
    if (!byCode.has('I:' + iata)) byCode.set('I:' + iata, a);
    if (!byCode.has(icao)) byCode.set(icao, a);
  }
  return byCode.size;
}

export function airport(code) {
  if (!code) return null;
  const c = String(code).trim().toUpperCase();
  if (c.length === 3) return byCode.get('I:' + c) || null;
  return byCode.get(c) || null;
}
