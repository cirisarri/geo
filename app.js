// Guía Histórica de Viaje
// Static web app: draw or search an area -> Wikipedia geosearch -> Claude summary.

const WIKI_GEOSEARCH_MAX_RADIUS_M = 10000;
const MAX_TILES = 40;
const MAX_ARTICLES_FOR_SUMMARY = 25;
const EXTRACT_CHARS_PER_ARTICLE = 900;

const el = {
  map: document.getElementById("map"),
  locationText: document.getElementById("location-text"),
  searchTextBtn: document.getElementById("search-text-btn"),
  drawBtn: document.getElementById("draw-btn"),
  clearBtn: document.getElementById("clear-btn"),
  langSelect: document.getElementById("lang-select"),
  apiKey: document.getElementById("api-key"),
  modelSelect: document.getElementById("model-select"),
  analyzeBtn: document.getElementById("analyze-btn"),
  status: document.getElementById("status"),
  summary: document.getElementById("summary"),
  articlesDetails: document.getElementById("articles-details"),
  articles: document.getElementById("articles"),
};

// ---------- Persistence of API key ----------
const LS_KEY = "historic-travel-guide:apiKey";
const LS_MODEL = "historic-travel-guide:model";
el.apiKey.value = localStorage.getItem(LS_KEY) || "";
const savedModel = localStorage.getItem(LS_MODEL);
if (savedModel) el.modelSelect.value = savedModel;
el.apiKey.addEventListener("change", () =>
  localStorage.setItem(LS_KEY, el.apiKey.value.trim()),
);
el.modelSelect.addEventListener("change", () =>
  localStorage.setItem(LS_MODEL, el.modelSelect.value),
);

// ---------- Map ----------
const map = L.map("map").setView([40.4168, -3.7038], 5);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "© OpenStreetMap",
}).addTo(map);

const drawnItems = new L.FeatureGroup().addTo(map);
const drawControl = new L.Control.Draw({
  draw: {
    polygon: {
      allowIntersection: false,
      showArea: true,
      shapeOptions: { color: "#8c4a2b" },
    },
    polyline: false,
    rectangle: { shapeOptions: { color: "#8c4a2b" } },
    circle: false,
    marker: false,
    circlemarker: false,
  },
  edit: { featureGroup: drawnItems, remove: true },
});

let currentGeometry = null; // GeoJSON polygon coords (lat/lon array of [lat,lon])
let drawingEnabled = false;

el.drawBtn.addEventListener("click", () => {
  if (!drawingEnabled) {
    map.addControl(drawControl);
    drawingEnabled = true;
    el.drawBtn.textContent = "Cancelar dibujo";
    setStatus("Haz clic en el icono del polígono o rectángulo en el mapa.");
  } else {
    map.removeControl(drawControl);
    drawingEnabled = false;
    el.drawBtn.textContent = "Dibujar polígono";
    setStatus("");
  }
});

el.clearBtn.addEventListener("click", () => {
  drawnItems.clearLayers();
  currentGeometry = null;
  el.analyzeBtn.disabled = true;
  el.summary.classList.remove("visible");
  el.summary.textContent = "";
  el.articles.innerHTML = "";
  el.articlesDetails.hidden = true;
  setStatus("");
});

map.on(L.Draw.Event.CREATED, (e) => {
  drawnItems.clearLayers();
  const layer = e.layer;
  drawnItems.addLayer(layer);
  const latlngs = layer.getLatLngs()[0];
  currentGeometry = latlngs.map((p) => [p.lat, p.lng]);
  map.fitBounds(layer.getBounds(), { padding: [20, 20] });
  el.analyzeBtn.disabled = false;
  setStatus(`Polígono definido con ${currentGeometry.length} vértices.`);
});

map.on(L.Draw.Event.EDITED, (e) => {
  e.layers.eachLayer((layer) => {
    const latlngs = layer.getLatLngs()[0];
    currentGeometry = latlngs.map((p) => [p.lat, p.lng]);
  });
});

map.on(L.Draw.Event.DELETED, () => {
  currentGeometry = null;
  el.analyzeBtn.disabled = true;
});

// ---------- Text search via Nominatim ----------
el.searchTextBtn.addEventListener("click", () => runTextSearch());
el.locationText.addEventListener("keydown", (e) => {
  if (e.key === "Enter") runTextSearch();
});

async function runTextSearch() {
  const q = el.locationText.value.trim();
  if (!q) return;
  setStatus("Buscando ubicación...", { loading: true });
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&polygon_geojson=1&limit=1&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, {
      headers: { "Accept-Language": el.langSelect.value },
    });
    if (!res.ok) throw new Error("Nominatim falló");
    const data = await res.json();
    if (!data.length) {
      setStatus("No se encontró esa ubicación.", { error: true });
      return;
    }
    const hit = data[0];
    drawnItems.clearLayers();

    const geom = hit.geojson;
    let latlngs;
    if (geom && geom.type === "Polygon") {
      latlngs = geom.coordinates[0].map((c) => [c[1], c[0]]);
    } else if (geom && geom.type === "MultiPolygon") {
      latlngs = geom.coordinates[0][0].map((c) => [c[1], c[0]]);
    } else {
      // Fallback: use bounding box as rectangle
      const bb = hit.boundingbox.map(parseFloat); // [south, north, west, east]
      latlngs = [
        [bb[0], bb[2]],
        [bb[0], bb[3]],
        [bb[1], bb[3]],
        [bb[1], bb[2]],
      ];
    }

    const polygon = L.polygon(latlngs, { color: "#8c4a2b" }).addTo(drawnItems);
    currentGeometry = latlngs;
    map.fitBounds(polygon.getBounds(), { padding: [20, 20] });
    el.analyzeBtn.disabled = false;
    setStatus(`Ubicación: ${hit.display_name}`);
  } catch (err) {
    console.error(err);
    setStatus("Error al buscar ubicación.", { error: true });
  }
}

// ---------- Geometry helpers ----------
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function polygonBounds(coords) {
  let minLat = Infinity,
    maxLat = -Infinity,
    minLon = Infinity,
    maxLon = -Infinity;
  for (const [lat, lon] of coords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  return { minLat, maxLat, minLon, maxLon };
}

function pointInPolygon(lat, lon, coords) {
  let inside = false;
  for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
    const [yi, xi] = coords[i];
    const [yj, xj] = coords[j];
    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// Tile the polygon bounding box with sample points for Wikipedia geosearch.
// Radius R = 10 km per point; use spacing ~ R (in km) to cover with overlap.
function tilePolygon(coords) {
  const { minLat, maxLat, minLon, maxLon } = polygonBounds(coords);
  const spacingKm = (WIKI_GEOSEARCH_MAX_RADIUS_M / 1000) * 1.1; // slight overlap
  const latStepDeg = spacingKm / 111;
  const points = [];

  // Always include the polygon centroid as a seed.
  const centroidLat = (minLat + maxLat) / 2;
  const centroidLon = (minLon + maxLon) / 2;

  const latSpan = maxLat - minLat;
  const lonSpan = maxLon - minLon;

  if (latSpan < latStepDeg && lonSpan < latStepDeg / Math.cos((centroidLat * Math.PI) / 180)) {
    // Small area: one query at centroid is enough.
    return [[centroidLat, centroidLon]];
  }

  for (let lat = minLat; lat <= maxLat + latStepDeg / 2; lat += latStepDeg) {
    const lonStepDeg = latStepDeg / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
    for (let lon = minLon; lon <= maxLon + lonStepDeg / 2; lon += lonStepDeg) {
      // Keep the point if it's inside the polygon OR within spacing distance of any vertex
      // (so concave shapes near borders still get coverage).
      if (
        pointInPolygon(lat, lon, coords) ||
        coords.some(([vlat, vlon]) => haversineKm(lat, lon, vlat, vlon) < spacingKm)
      ) {
        points.push([lat, lon]);
      }
    }
  }
  if (points.length === 0) points.push([centroidLat, centroidLon]);
  return points.slice(0, MAX_TILES);
}

// ---------- Wikipedia API ----------
function wikiApi(lang) {
  return `https://${lang}.wikipedia.org/w/api.php`;
}

async function wikiGeosearch(lang, lat, lon) {
  const params = new URLSearchParams({
    action: "query",
    list: "geosearch",
    gscoord: `${lat}|${lon}`,
    gsradius: String(WIKI_GEOSEARCH_MAX_RADIUS_M),
    gslimit: "50",
    format: "json",
    origin: "*",
  });
  const res = await fetch(`${wikiApi(lang)}?${params}`);
  if (!res.ok) throw new Error(`Wikipedia geosearch falló (${res.status})`);
  const data = await res.json();
  return data.query?.geosearch || [];
}

async function wikiExtracts(lang, pageIds) {
  if (!pageIds.length) return {};
  const results = {};
  // Batch into groups of 20 (Wikipedia limit per request).
  for (let i = 0; i < pageIds.length; i += 20) {
    const batch = pageIds.slice(i, i + 20);
    const params = new URLSearchParams({
      action: "query",
      prop: "extracts|info",
      exintro: "1",
      explaintext: "1",
      exlimit: "20",
      inprop: "url",
      pageids: batch.join("|"),
      format: "json",
      origin: "*",
    });
    const res = await fetch(`${wikiApi(lang)}?${params}`);
    if (!res.ok) continue;
    const data = await res.json();
    const pages = data.query?.pages || {};
    for (const [id, page] of Object.entries(pages)) {
      results[id] = page;
    }
  }
  return results;
}

// Simple scoring: prefer articles whose extract mentions historical keywords.
const HISTORICAL_KEYWORDS = [
  "historia", "histórico", "histórica", "batalla", "guerra", "siglo",
  "edad media", "romano", "romana", "medieval", "monasterio", "castillo",
  "catedral", "iglesia", "fundad", "fortaleza", "yacimiento", "arqueológic",
  "rey", "reina", "emperador", "reconquista", "al-ándalus", "musulmán",
  "visigod", "celta", "íber", "prehistoric", "paleolític", "neolític",
  "history", "battle", "war", "century", "medieval", "roman", "ancient",
  "empire", "king", "queen", "kingdom", "castle", "cathedral", "monastery",
];

function scoreArticle(extract, title) {
  if (!extract) return 0;
  const text = (title + " " + extract).toLowerCase();
  let score = 0;
  for (const kw of HISTORICAL_KEYWORDS) {
    if (text.includes(kw)) score++;
  }
  // Longer extracts usually mean more substantial articles.
  score += Math.min(5, Math.floor(extract.length / 400));
  return score;
}

// ---------- Claude API ----------
async function summarizeWithClaude(articles, areaDescription) {
  const apiKey = el.apiKey.value.trim();
  if (!apiKey) {
    throw new Error(
      "Añade tu clave API de Anthropic en la sección de configuración.",
    );
  }
  const model = el.modelSelect.value;

  const sources = articles
    .map((a, i) => {
      const extract = (a.extract || "").slice(0, EXTRACT_CHARS_PER_ARTICLE);
      return `### ${i + 1}. ${a.title}\n(${a.lat.toFixed(4)}, ${a.lon.toFixed(4)})\n${extract}`;
    })
    .join("\n\n");

  const prompt = `Eres un guía de viajes experto en historia y geografía. A continuación tienes extractos de artículos de Wikipedia sobre lugares reales ubicados en la zona que el usuario planea visitar.

ZONA DEL VIAJE: ${areaDescription}

FUENTES (extractos de Wikipedia, con coordenadas):
${sources}

Redacta un resumen del CONTEXTO HISTÓRICO de la zona basándote EXCLUSIVAMENTE en estas fuentes. Sigue estas reglas:
- Escribe en español, tono divulgativo, claro y ameno.
- Estructura en secciones con encabezados Markdown (## Título). Organiza cronológicamente cuando sea posible: Prehistoria, Antigüedad, Edad Media, Edad Moderna, Contemporánea — sólo las que apliquen.
- Destaca los eventos, personajes y lugares más relevantes. Menciona el nombre de cada lugar clave para que el viajero sepa qué buscar.
- Omite información trivial, administrativa o no histórica (poblaciones actuales, datos demográficos, etc.).
- Si varias fuentes se refieren al mismo periodo o hecho, intégralas en un único párrafo.
- No inventes datos que no estén en las fuentes. Si las fuentes son escasas, dilo brevemente.
- Termina con una sección "## Qué visitar" con una lista corta de 3-6 lugares imprescindibles (solo los que aparezcan en las fuentes).
- Longitud objetivo: 500-800 palabras.`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model,
      max_tokens: 2048,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Error de la API de Anthropic (${res.status}): ${errText}`);
  }
  const data = await res.json();
  return data.content?.[0]?.text || "(respuesta vacía)";
}

// ---------- Main action ----------
el.analyzeBtn.addEventListener("click", runAnalysis);

async function runAnalysis() {
  if (!currentGeometry || currentGeometry.length < 3) {
    setStatus("Primero define una zona (texto o polígono).", { error: true });
    return;
  }
  el.analyzeBtn.disabled = true;
  el.summary.classList.remove("visible");
  el.summary.textContent = "";
  el.articles.innerHTML = "";
  el.articlesDetails.hidden = true;

  try {
    const lang = el.langSelect.value;
    setStatus("Generando puntos de muestreo geográfico...", { loading: true });
    const samplePoints = tilePolygon(currentGeometry);

    setStatus(
      `Buscando artículos en Wikipedia (${samplePoints.length} consultas)...`,
      { loading: true },
    );

    const seen = new Map();
    for (const [lat, lon] of samplePoints) {
      const hits = await wikiGeosearch(lang, lat, lon);
      for (const h of hits) {
        if (!seen.has(h.pageid)) {
          // Keep only points actually inside the polygon.
          if (pointInPolygon(h.lat, h.lon, currentGeometry)) {
            seen.set(h.pageid, h);
          }
        }
      }
    }

    if (seen.size === 0) {
      setStatus(
        "No se encontraron artículos geolocalizados dentro de la zona. Prueba a ampliar el área o cambiar el idioma.",
        { error: true },
      );
      el.analyzeBtn.disabled = false;
      return;
    }

    setStatus(
      `${seen.size} artículos encontrados. Recuperando extractos...`,
      { loading: true },
    );

    const pageIds = [...seen.keys()];
    const extracts = await wikiExtracts(lang, pageIds);

    const enriched = [];
    for (const [id, base] of seen) {
      const page = extracts[id] || {};
      enriched.push({
        pageid: id,
        title: base.title,
        lat: base.lat,
        lon: base.lon,
        extract: page.extract || "",
        url: page.fullurl || `https://${lang}.wikipedia.org/?curid=${id}`,
      });
    }

    enriched.sort(
      (a, b) => scoreArticle(b.extract, b.title) - scoreArticle(a.extract, a.title),
    );
    const top = enriched.slice(0, MAX_ARTICLES_FOR_SUMMARY);

    renderArticles(top);

    setStatus("Generando resumen histórico con IA...", { loading: true });
    const areaDescription =
      el.locationText.value.trim() || "zona delimitada en el mapa";
    const summary = await summarizeWithClaude(top, areaDescription);

    renderSummary(summary);
    setStatus(`Listo. Resumen basado en ${top.length} artículos.`);
  } catch (err) {
    console.error(err);
    setStatus(err.message || "Error inesperado.", { error: true });
  } finally {
    el.analyzeBtn.disabled = false;
  }
}

// ---------- Rendering ----------
function setStatus(msg, { error = false, loading = false } = {}) {
  el.status.classList.toggle("error", error);
  if (loading) {
    el.status.innerHTML = `<span class="spinner"></span>${msg}`;
  } else {
    el.status.textContent = msg;
  }
}

function renderArticles(articles) {
  el.articles.innerHTML = "";
  for (const a of articles) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = a.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = a.title;
    li.appendChild(link);
    el.articles.appendChild(li);

    // Also drop a marker on the map.
    L.circleMarker([a.lat, a.lon], {
      radius: 4,
      color: "#8c4a2b",
      weight: 2,
      fillColor: "#d6a77a",
      fillOpacity: 0.8,
    })
      .bindPopup(`<a href="${a.url}" target="_blank">${a.title}</a>`)
      .addTo(drawnItems);
  }
  el.articlesDetails.hidden = false;
}

// Minimal, safe Markdown -> HTML (headings, bold, italics, lists, paragraphs).
function renderMarkdown(md) {
  const escape = (s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const lines = md.split("\n");
  const html = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push("</ul>");
      inList = false;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^###\s+/.test(line)) {
      closeList();
      html.push(`<h3>${inline(line.replace(/^###\s+/, ""))}</h3>`);
    } else if (/^##\s+/.test(line)) {
      closeList();
      html.push(`<h2>${inline(line.replace(/^##\s+/, ""))}</h2>`);
    } else if (/^#\s+/.test(line)) {
      closeList();
      html.push(`<h2>${inline(line.replace(/^#\s+/, ""))}</h2>`);
    } else if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ""))}</li>`);
    } else if (line.trim() === "") {
      closeList();
      html.push("");
    } else {
      closeList();
      html.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return html.join("\n");

  function inline(s) {
    let out = escape(s);
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return out;
  }
}

function renderSummary(markdown) {
  el.summary.innerHTML = renderMarkdown(markdown);
  el.summary.classList.add("visible");
}
