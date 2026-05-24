/* South Reno sunshine & snow — Leaflet renderer.
   Loads meta.json + climate_grid.geojson, styles a terrain grid three ways. */

// ---- color schemes ----
const SUN = ["#fff3b0", "#ffd166", "#fca311", "#f17105", "#d94801"];   // quintiles, warm
const SNOW = ["#f7fbff", "#cfe3f3", "#9ecae1", "#4292c6", "#08519c"];  // quintiles, cool

// bivariate 3x3: sun (x, 0..2) blended over snow (y, 0..2)
function mix(hexA, hexB, t) {
  const a = hexA.match(/\w\w/g).map((h) => parseInt(h, 16));
  const b = hexB.match(/\w\w/g).map((h) => parseInt(h, 16));
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}
const SUN3 = ["#e9e3d4", "#f4b740", "#ef7a00"]; // light → orange
const SNOW_BLUE = "#1f6fb2";
const SNOW_ALPHA = [0.0, 0.42, 0.74];
const BIV = [];
for (let snow = 0; snow < 3; snow++)
  for (let sun = 0; sun < 3; sun++)
    BIV[snow * 3 + sun] = mix(SUN3[sun], SNOW_BLUE, SNOW_ALPHA[snow]);

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(deg / 45) % 8];

const VALID = ["sun", "snow", "bivar"];
let MODE = VALID.includes(new URLSearchParams(location.search).get("mode"))
  ? new URLSearchParams(location.search).get("mode")
  : "sun";
let META = null;
let layer = null;

function styleFor(p) {
  let fill;
  if (MODE === "sun") fill = SUN[p.sun_q];
  else if (MODE === "snow") fill = SNOW[p.snow_q];
  else fill = BIV[p.bivar];
  return { fillColor: fill, fillOpacity: MODE === "bivar" ? 0.82 : 0.74, weight: 0, color: "#333" };
}

const map = L.map("map", { zoomControl: true, attributionControl: true });
L.control.scale({ imperial: true, metric: false }).addTo(map);

L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 16, attribution: "Hillshade: Esri" }
).addTo(map);
L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 16, opacity: 0.9 }
).addTo(map);

function popupHtml(p) {
  return `<b>Elevation:</b> ${p.elev_ft.toLocaleString()} ft<br>
    <b>☀️ Sunshine:</b> ${p.sun_kwh} kWh/m²/day<br>
    <b>❄️ Snow:</b> ${p.snow_in} in/yr<br>
    <b>Terrain:</b> ${p.slope_deg}° slope, faces ${compass(p.aspect_deg)}`;
}

fetch("meta.json").then((r) => r.json()).then((m) => { META = m; buildLegend(); });

fetch("climate_grid.geojson")
  .then((r) => r.json())
  .then((geo) => {
    layer = L.geoJSON(geo, {
      style: (f) => styleFor(f.properties),
      onEachFeature: (f, lyr) => {
        lyr.bindPopup(popupHtml(f.properties));
        lyr.on({
          mouseover: (e) => e.target.setStyle({ weight: 1.4 }),
          mouseout: (e) => e.target.setStyle({ weight: 0 }),
        });
      },
    }).addTo(map);
    map.fitBounds(layer.getBounds(), { padding: [10, 10] });
    if (!META) buildLegend();
  })
  .catch((err) => {
    document.getElementById("legend").innerHTML =
      "<b>Could not load data.</b><br>Run the pipeline and serve over http://, not file://.";
    console.error(err);
  });

// ---- legend ----
function fmt(v) { return Math.round(v); }
function rampLegend(title, colors, breaks, unit) {
  const rows = colors
    .map((c, i) => {
      let lbl;
      if (i === 0) lbl = `≤ ${fmt(breaks[0])}`;
      else if (i === colors.length - 1) lbl = `> ${fmt(breaks[breaks.length - 1])}`;
      else lbl = `${fmt(breaks[i - 1])}–${fmt(breaks[i])}`;
      return `<div class="row"><span class="sw" style="background:${c}"></span>${lbl}</div>`;
    })
    .join("");
  return `<h4>${title}</h4>${rows}<div class="note">${unit}</div>`;
}

function bivarLegend() {
  let cells = "";
  // grid: row1 header(empty + Sun→), rows of swatches with Snow axis, bottom labels
  cells += `<div class="axlabel" style="grid-column:2/5;text-align:center">Sunshine →</div>`;
  for (let snow = 2; snow >= 0; snow--) {
    cells += snow === 2
      ? `<div class="axlabel" style="grid-row:2/5;writing-mode:vertical-rl;transform:rotate(180deg);text-align:center">Snow →</div>`
      : "";
    for (let sun = 0; sun < 3; sun++) {
      cells += `<div class="cell" style="background:${BIV[snow * 3 + sun]}"></div>`;
    }
  }
  return `<h4>Sun × Snow</h4><div class="biv">${cells}</div>
    <div class="note">Orange = sunny &amp; dry valley · Blue = snowy &amp; shaded foothills · Blends between.</div>`;
}

function buildLegend() {
  const el = document.getElementById("legend");
  if (MODE === "sun")
    el.innerHTML = rampLegend("☀️ Sunshine", SUN, META ? META.sun.quintiles : [4, 5, 5.5, 6], "kWh/m²/day · modeled");
  else if (MODE === "snow")
    el.innerHTML = rampLegend("❄️ Snow", SNOW, META ? META.snow.quintiles : [40, 80, 150, 250], "inches/yr · modeled");
  else el.innerHTML = bivarLegend();
}

document.querySelectorAll('input[name="mode"]').forEach((inp) => {
  if (inp.value === MODE) inp.checked = true;
  inp.addEventListener("change", (e) => {
    MODE = e.target.value;
    if (layer) layer.setStyle((f) => styleFor(f.properties));
    buildLegend();
  });
});
