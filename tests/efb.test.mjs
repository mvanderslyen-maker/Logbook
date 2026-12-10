import assert from 'node:assert/strict';
import * as E from '../js/efb.js';
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b}`);
near(E.convert('masse', 1000, 'kg', 'lb'), 2204.62, 0.01, 'kg→lb');
near(E.convert('temperature', -40, 'C', 'F'), -40, 1e-9, '°C→°F');
near(E.convert('pression', 29.92, 'inHg', 'hPa'), 1013.2, 0.1, 'inHg');
near(E.convert('hauteur', 350, 'FL', 'm'), 10668, 0.1, 'FL350');
near(E.isaTemp(36089), -56.5, 0.05, 'tropopause');
near(E.isaPressure(10000), 696.8, 0.2, 'P 10000');
near(E.pressureAltitude(E.isaPressure(39000)), 39000, 0.5, 'PA inverse strat');
near(E.paFromQnh(0, 1003.25), 277, 3, 'PA 10 hPa low ≈ 27 ft/hPa');
near(E.densityAltitude(5000, E.isaTemp(5000)), 5000, 1, 'DA ISA');
near(E.densityAltitude(0, 35), 2300, 150, 'DA hot SL');
near(E.tasFromMach(0.78, -56.5), 447, 1, 'TAS M.78');
near(E.machFromCas(280, 33000), 0.789, 0.005, 'M from CAS');
near(E.tasFromCas(250, 10000, E.isaTemp(10000)), 289, 1, 'TAS 250 at 10000');
near(E.crossoverAltitude(300, 0.78), 29300, 400, 'crossover 300/.78');
near(E.tatFromSat(-56.5, 0.78), -30.1, 0.3, 'TAT');
near(E.rodFor(140, 3), 743, 3, 'ROD 3°');
near(E.coldTempCorrection(1000, -20, 0), 140, 3, 'cold temp');
const w = E.windComponents(90, 120, 20); near(w.head, 17.3, 0.1, 'head'); near(w.cross, 10, 0.1, 'cross');
const t = E.windTriangle(0, 100, 90, 20); near(t.wca, 11.5, 0.1, 'wca'); near(t.gs, 98, 0.1, 'gs');

near(E.machFromTatSat(E.tatFromSat(-56.5, 0.78), -56.5), 0.78, 1e-9, 'M from TAT/SAT');
console.log('efb ok');
near(E.altimeterReset(1500, 1013.25, 1033), 2036, 3, 'reset 1013→1033');
near(E.altimeterReset(15000, 1013.25, 1033) - 15000, E.altimeterReset(0, 1013.25, 1033), 1e-9, 'constant shift');
near(E.altimeterReset(E.altimeterReset(3000, 1013.25, 990), 990, 1013.25), 3000, 0.01, 'reset inverse');
{ const r = E.trueAltitude(1500, 1033, -10); near(r.corr, -121, 3, 'true alt cold'); near(r.pa, 964, 5, 'PA'); }
{ const r = E.trueAltitude(5000, 1013.25, E.isaTemp(5000)); near(r.corr, 0, 0.01, 'true alt ISA'); }
