# Reno Climate Map — Sunshine & Snow (South Reno foothills)

Interactive map of **modeled sunshine and snow** across the South Reno foothills
(Damonte Ranch → ArrowCreek → Mt. Rose Highway corridor), built to embed in Notion.

## What it shows
A ~450 m terrain grid over the AOI, each cell colored three ways:
- **☀️ Sunshine** — modeled annual solar insolation (kWh/m²/day) from sun geometry vs. terrain
  slope/aspect, with a mild elevation "cloudiness" reduction.
- **❄️ Snow** — modeled average annual snowfall (in/yr) from an elevation regression
  calibrated to Reno-Tahoe Airport (~22 in) and Mt. Rose (~300 in).
- **☀️×❄️ Both** — a bivariate view: orange = sunny/dry valley, blue = snowy/shaded foothills.

> All values are **modeled estimates** for orientation, not observations.
> See `../logs/INSIGHTS.md` for the plan to validate against SNODAS + NREL NSRDB.

## Layout
```
data/raw/elevations.json     cached elevations (resumable)
scripts/01_build_climate_grid.js   pipeline: grid → elevation → sun/snow → GeoJSON
site/index.html, app.js      the Leaflet map (GitHub Pages root)
site/climate_grid.geojson    generated grid
site/meta.json               generated legend breaks
```

## Build
```bash
npm install
node scripts/01_build_climate_grid.js   # writes site/climate_grid.geojson + meta.json
```
Elevations come from the free Open-Meteo elevation API (no key); the script self-paces
under the rate limit and caches progress, so reruns are instant.

## View locally
```bash
cd site && python3 -m http.server 8000   # then open http://localhost:8000
```
(Serve over http:// — `file://` blocks the GeoJSON fetch.)

## Publish (for Notion)
Push `site/` to a GitHub repo, enable Pages, then embed the Pages URL in Notion via `/embed`.

## Data sources
- Elevation: USGS 3DEP via Open-Meteo elevation API.
- Basemap: Esri World Hillshade + World Boundaries/Places.
