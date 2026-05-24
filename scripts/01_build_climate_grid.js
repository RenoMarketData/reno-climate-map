// Build the South Reno foothills sunshine + snow climate grid.
//
// Method (v1, MODELED — see logs/INSIGHTS.md):
//   1. Lay a regular lat/lon lattice over the AOI bbox.
//   2. Fetch ground elevation per node from the free Open-Meteo elevation API (no key).
//   3. Derive slope + aspect by finite differences on the elevation lattice.
//   4. Sunshine  = terrain solar insolation (sun geometry vs. surface normal, integrated
//                  over the year) modulated by a mild elevation "cloudiness" factor.
//   5. Snow      = average annual snowfall from an elevation regression calibrated to
//                  Reno-Tahoe Airport (~22 in @ 1344 m) and Mt. Rose (~300 in @ 2700 m).
//   6. Classify into tertiles for a 3x3 bivariate (sun x snow) view.
//   7. Emit site/climate_grid.geojson (square cell per node) + site/meta.json (breaks).
//
// Run: node scripts/01_build_climate_grid.js

import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const SITE = join(__dir, "..", "site");
const CACHE = join(__dir, "..", "data", "raw", "elevations.json");

// --- AOI: South Reno foothills (Damonte Ranch -> ArrowCreek -> Mt. Rose corridor) ---
const BBOX = { minLon: -119.930, minLat: 39.300, maxLon: -119.700, maxLat: 39.480 };
const D_LON = 0.0052; // ~450 m E-W at this latitude
const D_LAT = 0.0041; // ~450 m N-S

const RAD = Math.PI / 180;
const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = (latDeg) => 111320 * Math.cos(latDeg * RAD);

// ---------------------------------------------------------------- lattice
const lats = [];
for (let y = BBOX.minLat; y <= BBOX.maxLat + 1e-9; y += D_LAT) lats.push(+y.toFixed(6));
const lons = [];
for (let x = BBOX.minLon; x <= BBOX.maxLon + 1e-9; x += D_LON) lons.push(+x.toFixed(6));
const nRows = lats.length, nCols = lons.length;
console.log(`Lattice ${nRows} rows x ${nCols} cols = ${nRows * nCols} nodes`);

// ---------------------------------------------------------------- elevations
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchElevations() {
  const pts = [];
  for (let r = 0; r < nRows; r++) for (let c = 0; c < nCols; c++) pts.push([lats[r], lons[c]]);

  // resumable cache keyed by "lat,lon"
  const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
  const key = (p) => `${p[0]},${p[1]}`;
  const missing = pts.filter((p) => !(key(p) in cache));
  console.log(`  cache hits ${pts.length - missing.length}/${pts.length}, fetching ${missing.length}`);

  const BATCH = 100;
  let coordsThisMin = 0, minStart = Date.now();
  for (let i = 0; i < missing.length; i += BATCH) {
    const slice = missing.slice(i, i + BATCH);
    // proactive pacing: keep under ~500 coords/min
    if (coordsThisMin >= 500) {
      const wait = 61000 - (Date.now() - minStart);
      if (wait > 0) { process.stdout.write(`\n  pacing: sleeping ${Math.ceil(wait / 1000)}s...`); await sleep(wait); }
      coordsThisMin = 0; minStart = Date.now();
    }
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${slice.map((p) => p[0]).join(",")}&longitude=${slice.map((p) => p[1]).join(",")}`;
    let ok = false;
    for (let attempt = 0; attempt < 8 && !ok; attempt++) {
      try {
        const res = await fetch(url);
        if (res.status === 429) { process.stdout.write(`\n  429 rate-limited, sleeping 61s...`); await sleep(61000); coordsThisMin = 0; minStart = Date.now(); continue; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        for (let k = 0; k < slice.length; k++) cache[key(slice[k])] = json.elevation[k];
        ok = true;
      } catch (e) {
        console.warn(`\n  batch ${i} attempt ${attempt} failed: ${e.message}`);
        await sleep(1500 * (attempt + 1));
      }
    }
    if (!ok) { writeFileSync(CACHE, JSON.stringify(cache)); throw new Error(`Elevation fetch failed at batch ${i} (progress cached)`); }
    writeFileSync(CACHE, JSON.stringify(cache)); // persist after each batch
    coordsThisMin += slice.length;
    process.stdout.write(`\r  fetched ${Math.min(i + BATCH, missing.length)}/${missing.length} new`);
    await sleep(200);
  }
  console.log("\n  elevations done");
  const grid = [];
  for (let r = 0; r < nRows; r++) { grid[r] = []; for (let c = 0; c < nCols; c++) grid[r][c] = cache[`${lats[r]},${lons[c]}`]; }
  return grid;
}

// ---------------------------------------------------------------- solar geometry
function sunVector(latDeg, dayOfYear, solarHour) {
  const lat = latDeg * RAD;
  const decl = 23.45 * RAD * Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365);
  const H = (solarHour - 12) * 15 * RAD;
  let sinAlt = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(H);
  sinAlt = Math.max(-1, Math.min(1, sinAlt));
  const alt = Math.asin(sinAlt);
  if (alt <= 0) return null; // sun below horizon
  let cosAz = (Math.sin(decl) - sinAlt * Math.sin(lat)) / (Math.cos(alt) * Math.cos(lat));
  cosAz = Math.max(-1, Math.min(1, cosAz));
  let az = Math.acos(cosAz);        // from north, 0..pi (morning, eastward)
  if (H > 0) az = 2 * Math.PI - az; // afternoon -> westward
  return {
    e: Math.cos(alt) * Math.sin(az),
    n: Math.cos(alt) * Math.cos(az),
    u: Math.sin(alt),
    alt,
  };
}

// Pre-sample the year: 15th of each month, every 30 min.
const SUN_SAMPLES = [];
const MONTH_DOY = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349];
for (const doy of MONTH_DOY)
  for (let h = 4; h <= 20; h += 0.5) SUN_SAMPLES.push({ doy, h });

function insolation(latDeg, fx, fy) {
  // surface normal n = (-fx, -fy, 1) normalized; flat reference = (0,0,1)
  const nlen = Math.sqrt(fx * fx + fy * fy + 1);
  let tilted = 0, flat = 0;
  for (const s of SUN_SAMPLES) {
    const sv = sunVector(latDeg, s.doy, s.h);
    if (!sv) continue;
    flat += sv.u; // beam on horizontal = sin(alt)
    const dot = (-fx * sv.e - fy * sv.n + sv.u) / nlen;
    if (dot > 0) tilted += dot;
  }
  return flat > 0 ? tilted / flat : 1; // ratio vs. horizontal surface
}

// ---------------------------------------------------------------- snow model
// Average annual snowfall (in) vs. elevation (m) — saturating piecewise-linear curve
// calibrated to Reno/Sierra normals (replaces an exponential that overshot at the summit).
// Anchors: Reno airport ~4,400 ft -> 22"; Sky Tavern/Mt Rose Hwy ~8,000 ft -> 250";
// Mt Rose ski ~8,850 ft -> 350"; Mt Rose summit ~10,800 ft -> ~480" (then flat).
const SNOW_ANCHORS = [
  [1340, 22], [1700, 50], [2100, 120], [2450, 250], [2700, 350], [3000, 430], [3300, 480],
];
function snowfallIn(elevM) {
  const a = SNOW_ANCHORS;
  if (elevM <= a[0][0]) return a[0][1];
  if (elevM >= a[a.length - 1][0]) return a[a.length - 1][1];
  for (let i = 1; i < a.length; i++) {
    if (elevM <= a[i][0]) {
      const [e0, s0] = a[i - 1], [e1, s1] = a[i];
      return s0 + ((s1 - s0) * (elevM - e0)) / (e1 - e0);
    }
  }
}

// ---------------------------------------------------------------- main
const RENO_GHI = 5.5; // kWh/m2/day, flat-surface annual avg (high-desert baseline)

function tertiles(values) {
  const s = [...values].sort((a, b) => a - b);
  const q = (p) => s[Math.floor(p * (s.length - 1))];
  return [q(1 / 3), q(2 / 3)];
}
function quintiles(values) {
  const s = [...values].sort((a, b) => a - b);
  const q = (p) => s[Math.floor(p * (s.length - 1))];
  return [q(0.2), q(0.4), q(0.6), q(0.8)];
}
const cls = (v, breaks) => { let i = 0; while (i < breaks.length && v > breaks[i]) i++; return i; };

const elevGrid = await fetchElevations();

const cells = [];
for (let r = 0; r < nRows; r++) {
  for (let c = 0; c < nCols; c++) {
    const lat = lats[r], lon = lons[c], elevM = elevGrid[r][c];
    const dx = D_LON * M_PER_DEG_LON(lat);
    const dy = D_LAT * M_PER_DEG_LAT;
    // finite differences (one-sided at edges); note row index increases northward
    const eE = elevGrid[r][Math.min(c + 1, nCols - 1)];
    const eW = elevGrid[r][Math.max(c - 1, 0)];
    const eN = elevGrid[Math.min(r + 1, nRows - 1)][c];
    const eS = elevGrid[Math.max(r - 1, 0)][c];
    const spanX = (c > 0 && c < nCols - 1) ? 2 * dx : dx;
    const spanY = (r > 0 && r < nRows - 1) ? 2 * dy : dy;
    const fx = (eE - eW) / spanX;        // dz/dx (east)
    const fy = (eN - eS) / spanY;        // dz/dy (north)
    const slopeDeg = Math.atan(Math.sqrt(fx * fx + fy * fy)) / RAD;
    // aspect = compass azimuth the slope faces downhill = direction of -gradient (e,n)
    let aspect = (Math.atan2(-fx, -fy) / RAD + 360) % 360;

    const ratio = insolation(lat, fx, fy);
    const cloudFactor = Math.max(0.80, 1 - 0.00008 * (elevM - 1344));
    const sunKwh = +(RENO_GHI * ratio * cloudFactor).toFixed(2);
    const snowInch = Math.round(snowfallIn(elevM));

    const halfLon = D_LON / 2, halfLat = D_LAT / 2;
    const poly = [[
      [lon - halfLon, lat - halfLat],
      [lon + halfLon, lat - halfLat],
      [lon + halfLon, lat + halfLat],
      [lon - halfLon, lat + halfLat],
      [lon - halfLon, lat - halfLat],
    ]];
    cells.push({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: poly },
      properties: {
        elev_ft: Math.round(elevM * 3.28084),
        slope_deg: +slopeDeg.toFixed(1),
        aspect_deg: Math.round(aspect),
        sun_kwh: sunKwh,
        snow_in: snowInch,
      },
    });
  }
}

// classify
const sunVals = cells.map((f) => f.properties.sun_kwh);
const snowVals = cells.map((f) => f.properties.snow_in);
const sunTert = tertiles(sunVals), snowTert = tertiles(snowVals);
const sunQuint = quintiles(sunVals), snowQuint = quintiles(snowVals);
for (const f of cells) {
  const st = cls(f.properties.sun_kwh, sunTert);   // 0..2
  const wt = cls(f.properties.snow_in, snowTert);  // 0..2
  f.properties.sun_t = st;
  f.properties.snow_t = wt;
  f.properties.bivar = wt * 3 + st;                // 0..8
  f.properties.sun_q = cls(f.properties.sun_kwh, sunQuint);  // 0..4
  f.properties.snow_q = cls(f.properties.snow_in, snowQuint); // 0..4
}

const fc = { type: "FeatureCollection", features: cells };
writeFileSync(join(SITE, "climate_grid.geojson"), JSON.stringify(fc));
const rng = (a) => [Math.min(...a), Math.max(...a)];
const meta = {
  generated: new Date().toISOString(),
  bbox: BBOX,
  cells: cells.length,
  sun: { range: rng(sunVals), tertiles: sunTert, quintiles: sunQuint, unit: "kWh/m2/day (modeled)" },
  snow: { range: rng(snowVals), tertiles: snowTert, quintiles: snowQuint, unit: "in/yr (modeled)" },
};
writeFileSync(join(SITE, "meta.json"), JSON.stringify(meta, null, 2));
console.log("Wrote site/climate_grid.geojson and site/meta.json");
console.log("Sun range:", meta.sun.range, "Snow range:", meta.snow.range);
