import fs from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfToItems, parseRoster } from '../js/roster.js';
import { setFleet } from '../js/types.js';
import { loadAirportsText } from '../js/airports.js';
import { finalize } from '../js/flight.js';
loadAirportsText(fs.readFileSync('data/airports.csv','utf8'));
const data = new Uint8Array(fs.readFileSync(process.argv[2]));
const pages = await pdfToItems(pdfjs, data);
const r = parseRoster(pages);
console.log(r.period, r.owner);
for (const d of r.duties) console.log(d.date, d.code, d.start&&new Date(d.start).toISOString().slice(11,16), d.end&&new Date(d.end).toISOString().slice(0,16), d.sectors.join(', '), d.off?'OFF':'');
for (const f of r.flights) { finalize(f); console.log(new Date(f.off).toISOString().slice(0,16), f.flightNo, f.dep, f.arr, new Date(f.on).toISOString().slice(11,16), f.type, f.block, 'night', f.night, f.role, f.picName, f.crew.map(c=>c.role+':'+c.name).join('; ')); }
