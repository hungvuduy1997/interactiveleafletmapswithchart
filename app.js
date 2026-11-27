// 1. Initialize the Leaflet map
const map = L.map("map", { zoomAnimated: false }).setView([21.0285, 105.8542], 14);

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap contributors"
}).addTo(map);

// Layer groups and state managed across theme switches
const featureLayerGroup = L.layerGroup().addTo(map);
const pieLayerGroup = L.layerGroup().addTo(map);
let legendContainerEl = null;
let hasFittedInitialBounds = false;
let activeLoadToken = 0;
let activeZoomHandler = null;

// 2. Load CSV into a lookup Map keyed by unique ID
function loadCsvById(csvUrl, idField) {
  return new Promise((resolve, reject) => {
    Papa.parse(csvUrl, {
      download: true,
      header: true,
      skipEmptyLines: true,
      transformHeader: (header) => header.trim(),
      complete: (results) => {
        if (results.errors.length > 0) {
          console.warn("CSV parse warnings:", results.errors);
        }
        const lookup = new Map();
        for (const row of results.data) {
          const key = String(row[idField] ?? "").trim();
          if (key) {
            lookup.set(key, row);
          }
        }
        resolve(lookup);
      },
      error: (err) => reject(err)
    });
  });
}

// 3. Stream FlatGeobuf and deserialize into GeoJSON features
async function loadFlatGeobuf(fgbUrl) {
  if (!window.flatgeobuf || typeof flatgeobuf.deserialize !== "function") {
    throw new Error("flatgeobuf UMD script did not load properly.");
  }

  const response = await fetch(fgbUrl);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} while fetching ${fgbUrl}`);
  }

  const features = [];
  for await (const feature of flatgeobuf.deserialize(response.body)) {
    features.push(feature);
  }
  return features;
}

// 4. Build inline SVG pie chart with pixel radius
function createPieSvg(slices, radius) {
  const size = radius * 2;
  const cx = radius;
  const cy = radius;
  const total = slices.reduce((sum, s) => sum + s.value, 0);

  if (total <= 0) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${cx}" cy="${cy}" r="${radius - 1}" fill="#9ca3af" stroke="#ffffff" stroke-width="1.5" />
    </svg>`;
  }

  const activeSlices = slices.filter((s) => s.value > 0);
  if (activeSlices.length === 1) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${cx}" cy="${cy}" r="${radius - 1}" fill="${activeSlices[0].color}" stroke="#ffffff" stroke-width="1.5" />
    </svg>`;
  }

  let startAngle = -Math.PI / 2;
  const paths = activeSlices.map((slice) => {
    const angle = (slice.value / total) * Math.PI * 2;
    const endAngle = startAngle + angle;
    const largeArc = angle > Math.PI ? 1 : 0;

    const x1 = cx + (radius - 1) * Math.cos(startAngle);
    const y1 = cy + (radius - 1) * Math.sin(startAngle);
    const x2 = cx + (radius - 1) * Math.cos(endAngle);
    const y2 = cy + (radius - 1) * Math.sin(endAngle);

    const d = [
      `M ${cx} ${cy}`,
      `L ${x1.toFixed(2)} ${y1.toFixed(2)}`,
      `A ${(radius - 1).toFixed(2)} ${(radius - 1).toFixed(2)} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
      "Z"
    ].join(" ");

    startAngle = endAngle;
    return `<path d="${d}" fill="${slice.color}" stroke="#ffffff" stroke-width="1.2" />`;
  });

  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${paths.join("")}</svg>`;
}

// 5. Validate coordinates & find anchor LatLng (largest part for MultiPolygon)
function hasValidLatLng(latlng) {
  return (
    latlng &&
    Number.isFinite(latlng.lat) &&
    Number.isFinite(latlng.lng) &&
    Math.abs(latlng.lat) <= 90 &&
    Math.abs(latlng.lng) <= 180
  );
}

function ringAreaApprox(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return 0;

  let sumLat = 0;
  for (const pt of ring) sumLat += pt[1];
  const meanLatRad = ((sumLat / ring.length) * Math.PI) / 180;
  const cosLat = Math.cos(meanLatRad);
  const degToM = 111319.49;

  let twiceArea = 0;
  for (let i = 0; i < ring.length; i++) {
    const [lon1, lat1] = ring[i];
    const [lon2, lat2] = ring[(i + 1) % ring.length];
    const x1 = lon1 * degToM * cosLat;
    const y1 = lat1 * degToM;
    const x2 = lon2 * degToM * cosLat;
    const y2 = lat2 * degToM;
    twiceArea += x1 * y2 - x2 * y1;
  }

  return Math.abs(twiceArea) * 0.5;
}

function ringCentroidLatLng(ring) {
  if (!Array.isArray(ring) || ring.length === 0) return null;

  let latSum = 0;
  let lngSum = 0;
  let count = 0;

  for (const pt of ring) {
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      lngSum += pt[0];
      latSum += pt[1];
      count++;
    }
  }

  if (count === 0) return null;
  const pt = L.latLng(latSum / count, lngSum / count);
  return hasValidLatLng(pt) ? pt : null;
}

function getLargestPartAnchor(feature, layer) {
  const geom = feature?.geometry;

  if (geom?.type === "Point" && Array.isArray(geom.coordinates)) {
    const pt = L.latLng(geom.coordinates[1], geom.coordinates[0]);
    return hasValidLatLng(pt) ? pt : null;
  }

  if (geom?.type === "Polygon" && Array.isArray(geom.coordinates)) {
    const centroid = ringCentroidLatLng(geom.coordinates[0]);
    if (centroid) return centroid;
  }

  if (geom?.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
    let bestRing = null;
    let bestArea = -1;

    for (const polygonCoords of geom.coordinates) {
      const outerRing = polygonCoords?.[0];
      const area = ringAreaApprox(outerRing);
      if (area > bestArea) {
        bestArea = area;
        bestRing = outerRing;
      }
    }

    const centroid = ringCentroidLatLng(bestRing);
    if (centroid) return centroid;
  }

  if (typeof layer.getLatLng === "function") {
    const pt = layer.getLatLng();
    return hasValidLatLng(pt) ? pt : null;
  }

  if (typeof layer.getBounds === "function" && layer.getBounds().isValid()) {
    const center = layer.getBounds().getCenter();
    return hasValidLatLng(center) ? center : null;
  }

  return null;
}

// 6. Render legend for active theme
function renderLegend(theme) {
  if (!legendContainerEl) return;
  const itemsHtml = theme.fields
    .map(
      (f) =>
        `<div class="legend-item">
          <span class="legend-swatch" style="background:${f.color};"></span>
          <span>${f.label || f.key}</span>
        </div>`
    )
    .join("");
  legendContainerEl.innerHTML = itemsHtml;
}

// 7. Load and render a theme configuration
async function loadTheme(theme, { fitBounds = false } = {}) {
  const loadToken = ++activeLoadToken;

  if (activeZoomHandler) {
    map.off("zoomend", activeZoomHandler);
    activeZoomHandler = null;
  }

  featureLayerGroup.clearLayers();
  pieLayerGroup.clearLayers();
  renderLegend(theme);

  const idField = theme.idField || "villagecode";

  try {
    const [attrMap, features] = await Promise.all([
      loadCsvById(theme.csvPath, idField),
      loadFlatGeobuf(theme.fgbPath)
    ]);

    if (loadToken !== activeLoadToken) return;

    const joinedFeatures = features.map((feature) => {
      const rawId = feature.properties?.[idField];
      const key = String(rawId ?? "").trim();
      const csvRow = attrMap.get(key) || {};
      const merged = { ...feature.properties, ...csvRow };

      const slices = theme.fields.map((field) => {
        const rawVal = parseFloat(String(merged[field.key] ?? "0").replace(/,/g, ""));
        return {
          ...field,
          label: field.label || field.key,
          value: Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 0
        };
      });

      const totalValue = slices.reduce((sum, s) => sum + s.value, 0);

      return {
        ...feature,
        properties: {
          ...merged,
          _slices: slices,
          _totalValue: totalValue
        }
      };
    });

    const geoLayer = L.geoJSON(
      { type: "FeatureCollection", features: joinedFeatures },
      {
        style: {
          color: "#334155",
          weight: 1.2,
          fillColor: "#cbd5e1",
          fillOpacity: 0.25
        },
        pointToLayer: (_feature, latlng) =>
          L.circleMarker(latlng, {
            radius: 4,
            color: "#334155",
            weight: 1,
            fillColor: "#94a3b8",
            fillOpacity: 0.7
          }),
        onEachFeature: (feature, layer) => {
          const props = feature.properties || {};
          const name =
            props[theme.nameField] ||
            props.name ||
            props.village_name ||
            props[idField] ||
            "Village";

          const rowsHtml = (props._slices || [])
            .map(
              (s) =>
                `<div><span style="display:inline-block;width:10px;height:10px;background:${s.color};margin-right:6px;border-radius:2px;"></span>${s.label}: <strong>${s.value.toLocaleString()}</strong></div>`
            )
            .join("");

          layer.bindPopup(
            `<div style="min-width:190px;max-height:240px;overflow-y:auto;">
              <strong>${name}</strong><br/>
              <small>${idField}: ${props[idField] ?? "N/A"}</small>
              <hr style="margin:6px 0;border:none;border-top:1px solid #e2e8f0;"/>
              ${rowsHtml}
              <div style="margin-top:6px;">Total: <strong>${(props._totalValue || 0).toLocaleString()}</strong></div>
            </div>`
          );
        }
      }
    ).addTo(featureLayerGroup);

    const maxTotal = Math.max(
      1,
      ...joinedFeatures.map((f) => f.properties._totalValue || 0)
    );
    const minRadiusMeters = Number.isFinite(theme.minRadiusMeters) ? theme.minRadiusMeters : 150;
    const maxRadiusMeters = Number.isFinite(theme.maxRadiusMeters) ? theme.maxRadiusMeters : 600;
    const minPixelClamp = Number.isFinite(theme.minPixelClamp) ? theme.minPixelClamp : 3;

    const EARTH_CIRCUMFERENCE_M = 40075016.686;

    function metersToPixels(meters, lat, zoom) {
      const latRad = (lat * Math.PI) / 180;
      const metersPerPixel = (EARTH_CIRCUMFERENCE_M * Math.cos(latRad)) / Math.pow(2, zoom + 8);
      if (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0) return minPixelClamp;
      return Math.max(minPixelClamp, Math.round(meters / metersPerPixel));
    }

    const candidatePies = [];

const onlyPositiveTotal = Boolean(theme.onlyPositiveTotal);

    geoLayer.eachLayer((layer) => {
      const props = layer.feature?.properties || {};
      const totalValue = props._totalValue || 0;
      if (onlyPositiveTotal && totalValue <= 0) return;

      const ratio = Math.sqrt(totalValue / maxTotal);
      const radiusMeters = minRadiusMeters + ratio * (maxRadiusMeters - minRadiusMeters);

      const anchor = getLargestPartAnchor(layer.feature, layer);
      if (!anchor) return;

      candidatePies.push({
        anchor,
        radiusMeters,
        slices: props._slices || [],
        popupContent: layer.getPopup() ? layer.getPopup().getContent() : null
      });
    });

    // Largest first, smallest last so smaller pie charts render on top
    candidatePies.sort((a, b) => b.radiusMeters - a.radiusMeters);

    const pieEntries = [];

    candidatePies.forEach((item, index) => {
      const initialPx = metersToPixels(item.radiusMeters, item.anchor.lat, map.getZoom());
      const icon = L.divIcon({
        className: "pie-marker",
        html: createPieSvg(item.slices, initialPx),
        iconSize: [initialPx * 2, initialPx * 2],
        iconAnchor: [initialPx, initialPx]
      });

      const zIndexOffset = index * 10;
      const pieMarker = L.marker(item.anchor, {
        icon,
        interactive: true,
        zIndexOffset
      });

      if (item.popupContent) {
        pieMarker.bindPopup(item.popupContent);
      }

      pieMarker.addTo(pieLayerGroup);
      pieEntries.push({
        marker: pieMarker,
        anchor: item.anchor,
        radiusMeters: item.radiusMeters,
        slices: item.slices,
        zIndexOffset
      });
    });

    activeZoomHandler = () => {
      const currentZoom = map.getZoom();
      for (const entry of pieEntries) {
        const px = metersToPixels(entry.radiusMeters, entry.anchor.lat, currentZoom);
        const updatedIcon = L.divIcon({
          className: "pie-marker",
          html: createPieSvg(entry.slices, px),
          iconSize: [px * 2, px * 2],
          iconAnchor: [px, px]
        });
        entry.marker.setIcon(updatedIcon);
        entry.marker.setZIndexOffset(entry.zIndexOffset);
      }
    };

    map.on("zoomend", activeZoomHandler);

    if (fitBounds && typeof geoLayer.getBounds === "function" && geoLayer.getBounds().isValid()) {
      map.fitBounds(geoLayer.getBounds(), { padding: [20, 20] });
    }
  } catch (err) {
    if (loadToken !== activeLoadToken) return;
    console.error(`Failed to load theme "${theme.id}":`, err);
  }
}

// 8. Build UI control for switching themes
function createThemeControl(themes) {
  const control = L.control({ position: "topright" });

  control.onAdd = () => {
    const container = L.DomUtil.create("div", "atlas-panel");
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.disableScrollPropagation(container);

    const optionsHtml = themes
      .map((t, idx) => `<option value="${idx}">${t.label || t.id}</option>`)
      .join("");

    container.innerHTML = `
      <label for="theme-select">Atlas Theme</label>
      <select id="theme-select">${optionsHtml}</select>
      <div id="theme-legend"></div>
    `;

    legendContainerEl = container.querySelector("#theme-legend");
    const selectEl = container.querySelector("#theme-select");

    selectEl.addEventListener("change", (e) => {
      const selectedTheme = themes[Number(e.target.value)];
      if (selectedTheme) {
        loadTheme(selectedTheme, { fitBounds: false });
      }
    });

    return container;
  };

  control.addTo(map);
}

// 9. Initialize atlas
if (Array.isArray(ATLAS_THEMES) && ATLAS_THEMES.length > 0) {
  createThemeControl(ATLAS_THEMES);
  loadTheme(ATLAS_THEMES[0], { fitBounds: !hasFittedInitialBounds }).then(() => {
    hasFittedInitialBounds = true;
  });
} else {
  console.error("ATLAS_THEMES is empty or missing in themes.js");
}