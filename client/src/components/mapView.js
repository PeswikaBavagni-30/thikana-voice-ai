import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ambulanceIcon } from './ambulanceMarker.js';

const TYPE_SHORT = {
  petrol_pump: 'P',
  school: 'S',
  temple: 'T',
  hospital: 'H',
  bus_stop: 'B',
  junction: 'J',
  landmark: 'L',
  custom: 'C',
};

const TYPE_LABEL = {
  petrol_pump: 'Petrol Pump',
  school: 'School / College',
  temple: 'Temple',
  hospital: 'Hospital / Clinic',
  bus_stop: 'Bus Stop',
  junction: 'Junction',
  landmark: 'Public Landmark',
  custom: 'Saved Pin',
};

/**
 * Mounts the Leaflet dispatch map with road polyline, typed landmark icons,
 * optional draggable "Simulate phone location" GPS marker, numbered candidate pins (1-3),
 * and translucent confidence circle around Pin 1.
 *
 * @param {HTMLElement} container
 * @param {{
 *   onSelectCandidate?: (index: number) => void,
 *   onPhoneLocationChange?: (loc: { lat: number, lon: number } | null) => void
 * }} [callbacks]
 */
export function mountMapView(container, callbacks = {}) {
  container.innerHTML = `
    <div class="card map-card">
      <div class="map-topbar">
        <h2 class="card-title">Incident map</h2>
        <select id="area-select" class="select select-sm" aria-label="Map area" title="Map area (view only: each call finds its own road)"></select>
        <details class="map-legend-wrap">
          <summary>Legend</summary>
          <div class="map-legend" aria-label="Map legend">
            <span><span class="legend-dot" style="background:#e11d2e;"></span>Incident</span>
            <span><span class="legend-dot" style="background:#3b82f6;"></span>Caller</span>
            <span><span class="legend-dot" style="background:#22c55e;"></span>Ambulance</span>
            <span><span class="legend-dot" style="background:#9ca3af;"></span>Road</span>
            <span><span class="legend-dot" style="background:#ea580c;"></span>Petrol (P)</span>
            <span><span class="legend-dot" style="background:#2563eb;"></span>School (S)</span>
            <span><span class="legend-dot" style="background:#7c3aed;"></span>Temple (T)</span>
            <span><span class="legend-dot" style="background:#db2777;"></span>Hospital (H)</span>
            <span><span class="legend-dot" style="background:#0284c7;"></span>Bus/Jct (B/J)</span>
            <span><span class="legend-dot" style="background:#ffffff;"></span>Saved (C)</span>
          </div>
        </details>
        <label class="gps-toggle">
          <input id="sim-gps-checkbox" type="checkbox" />
          <span>Simulate phone location</span>
        </label>
      </div>
      <div id="sim-gps-readout" class="gps-readout" hidden></div>
      <div id="map-offline-note" class="map-offline-note" hidden>
        <span>⚠ Some map pictures did not load (slow or no internet). Roads, landmarks and pins still work.</span>
        <button id="map-retry-btn" type="button" class="btn btn-sm">Retry map</button>
      </div>
      <div id="leaflet-map" class="map-canvas" role="region" aria-label="Interactive dispatch map"></div>
    </div>
  `;

  const mapEl = container.querySelector('#leaflet-map');
  const offlineNoteEl = container.querySelector('#map-offline-note');
  const gpsCheckbox = container.querySelector('#sim-gps-checkbox');
  const gpsReadoutEl = container.querySelector('#sim-gps-readout');

  const map = L.map(mapEl, {
    center: [17.28, 78.41],
    zoom: 12,
    zoomControl: true,
  });

  // Map pictures come through the server's tile cache (OSM, or MapTiler with MAPTILER_KEY).
  // A few failures show a clear "Retry map" note instead of silent grey squares.
  let tileErrors = 0;
  let tileLoads = 0;
  const tileLayer = L.tileLayer('/tiles/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });
  fetch('/api/system').then((r) => r.json()).then((sys) => {
    if (sys?.tileAttribution && /maptiler/i.test(sys.tileAttribution)) {
      map.attributionControl.removeAttribution('&copy; OpenStreetMap contributors');
      map.attributionControl.addAttribution('&copy; MapTiler &copy; OpenStreetMap contributors');
    }
  }).catch(() => {});

  const retryTimers = new Set();
  tileLayer.on('tileerror', (e) => {
    tileErrors += 1;
    if (tileErrors >= 3) offlineNoteEl.hidden = false;
    // Retry this tile once on its own after a short wait.
    const img = e.tile;
    if (img && !img.dataset.retried) {
      img.dataset.retried = '1';
      const t = window.setTimeout(() => {
        retryTimers.delete(t);
        img.src = `${String(img.src).split('?')[0]}?r=${Date.now()}`;
      }, 2500);
      retryTimers.add(t);
    }
  });

  tileLayer.on('tileload', () => {
    tileLoads += 1;
    if (tileLoads > tileErrors * 3) offlineNoteEl.hidden = true;
  });

  container.querySelector('#map-retry-btn')?.addEventListener('click', () => {
    tileErrors = 0;
    tileLoads = 0;
    offlineNoteEl.hidden = true;
    tileLayer.redraw();
  });

  tileLayer.addTo(map);

  // Fewer markers when zoomed out: far → only the recommended / moving ambulance; mid → no unit labels.
  const syncZoomClass = () => {
    const z = map.getZoom();
    mapEl.classList.toggle('zoom-far', z < 12);
    mapEl.classList.toggle('zoom-mid', z < 14);
  };
  map.on('zoomend', syncZoomClass);
  syncZoomClass();

  const roadGroup = L.layerGroup().addTo(map);
  const landmarksGroup = L.layerGroup().addTo(map);
  const customGroup = L.layerGroup().addTo(map);
  const candidatesGroup = L.layerGroup().addTo(map);
  const gpsGroup = L.layerGroup().addTo(map);
  const unitsGroup = L.layerGroup().addTo(map);
  const callerGroup = L.layerGroup().addTo(map);
  const unitMarkers = new Map(); // unitId -> marker

  let defaultGpsCoord = [17.295, 78.415];
  let corridorBounds = null;
  let lastCandidateKey = '';
  const landmarkMarkers = new Map();
  const CANDIDATE_MAX_ZOOM = 16;

  // "Reset view" control: back to the full corridor.
  const ResetControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const btn = L.DomUtil.create('button', 'map-reset-btn');
      btn.type = 'button';
      btn.textContent = 'Reset view';
      btn.title = 'Show the full corridor';
      L.DomEvent.disableClickPropagation(btn);
      L.DomEvent.on(btn, 'click', () => resetView());
      return btn;
    },
  });
  new ResetControl().addTo(map);

  function resetView() {
    if (corridorBounds && corridorBounds.isValid()) {
      map.fitBounds(corridorBounds, { padding: [28, 28] });
    }
  }
  let gpsMarker = null;

  function updateGpsReadout(lat, lon) {
    gpsReadoutEl.hidden = false;
    gpsReadoutEl.textContent = `Simulated phone GPS (drag marker): ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  }

  gpsCheckbox.addEventListener('change', () => {
    gpsGroup.clearLayers();
    gpsMarker = null;

    if (!gpsCheckbox.checked) {
      gpsReadoutEl.hidden = true;
      gpsReadoutEl.textContent = '';
      callbacks.onPhoneLocationChange?.(null);
      return;
    }

    const center = map.getCenter();
    const startLat = center?.lat ?? defaultGpsCoord[0];
    const startLon = center?.lng ?? defaultGpsCoord[1];

    const gpsIcon = L.divIcon({
      className: '',
      html: '<div class="gps-pin-icon" title="Drag simulated phone GPS">GPS</div>',
      iconSize: [42, 26],
      iconAnchor: [21, 13],
    });

    gpsMarker = L.marker([startLat, startLon], {
      icon: gpsIcon,
      draggable: true,
      zIndexOffset: 1200,
    }).addTo(gpsGroup);

    gpsMarker.bindTooltip('Simulated Phone GPS (drag to move)');
    updateGpsReadout(startLat, startLon);
    callbacks.onPhoneLocationChange?.({ lat: startLat, lon: startLon });

    gpsMarker.on('dragend', () => {
      const pos = gpsMarker.getLatLng();
      updateGpsReadout(pos.lat, pos.lng);
      callbacks.onPhoneLocationChange?.({ lat: pos.lat, lon: pos.lng });
    });
  });

  function renderCustomLandmarks(customLandmarks = []) {
    customGroup.clearLayers();
    for (const lm of customLandmarks) {
      if (typeof lm.lat !== 'number' || typeof lm.lon !== 'number') continue;
      const icon = L.divIcon({
        className: '',
        html: `<div class="lm-dot-icon lm-custom" title="${lm.name}">C</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      const marker = L.marker([lm.lat, lm.lon], { icon });
      // Always note that custom pins are session-only dispatcher additions.
      marker.bindTooltip(`${lm.name} (Dispatcher-saved pin · session only, not from verified data)`);
      marker.addTo(customGroup);
    }
  }

  function setDataset({ road, landmarks, customLandmarks = [], source }) {
    roadGroup.clearLayers();
    landmarksGroup.clearLayers();
    landmarkMarkers.clear();

    let roadBounds = null;
    if (Array.isArray(road?.points) && road.points.length >= 2) {
      const polyline = L.polyline(road.points, {
        color: '#9ca3af',
        weight: 4,
        opacity: 0.6,
      });
      polyline.bindTooltip(road.name || 'Highway corridor');
      polyline.addTo(roadGroup);
      roadBounds = polyline.getBounds();
      const mid = road.points[Math.floor(road.points.length / 2)];
      if (mid) defaultGpsCoord = mid;
    }

    const lmBounds = L.latLngBounds([]);
    if (Array.isArray(landmarks)) {
      for (const lm of landmarks) {
        if (typeof lm.lat !== 'number' || typeof lm.lon !== 'number') continue;
        const short = TYPE_SHORT[lm.type] || '?';
        const isContextual = lm.relevanceClass === 'contextual';
        const icon = L.divIcon({
          className: '',
          html: `<div class="lm-dot-icon lm-bg lm-${lm.type} ${isContextual ? 'lm-contextual' : ''}" title="${lm.name}">${short}</div>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        });

        // Data-source label + relevance class in tooltip.
        const srcNote =
          lm.dataSource === 'sample'
            ? ' [DEMO — synthetic data]'
            : lm.dataSource === 'dispatcher'
            ? ' [Dispatcher-added]'
            : ' [OSM]';
        const relNote =
          lm.relevanceClass === 'roadside' ? ` · roadside (${lm.distanceToRoad}m)` :
          lm.relevanceClass === 'roadside_extended' ? ` · extended roadside (${lm.distanceToRoad}m)` :
          lm.relevanceClass === 'nearby' ? ` · nearby (${lm.distanceToRoad}m) — supporting only` :
          lm.relevanceClass === 'contextual' ? ` · contextual (${lm.distanceToRoad}m) — off-corridor clarification context only` :
          '';

        const baseOpacity = isContextual ? 0.28 : 0.65;
        const marker = L.marker([lm.lat, lm.lon], { icon, opacity: baseOpacity });
        if (lm.id) landmarkMarkers.set(lm.id, { marker, baseOpacity });
        marker.bindTooltip(`${lm.name} (${TYPE_LABEL[lm.type] || lm.type})${srcNote}${relNote}`);
        marker.addTo(landmarksGroup);
        if (!isContextual) lmBounds.extend([lm.lat, lm.lon]);
      }
    }

    renderCustomLandmarks(customLandmarks);

    corridorBounds = roadBounds && roadBounds.isValid() ? roadBounds : lmBounds;
    resetView();
  }

  function setCandidates(candidates = [], selectedIndex = 0, locked = false) {
    candidatesGroup.clearLayers();
    const shownIds = new Set((candidates || []).slice(0, 3).map((c) => c.id));
    // Hide the small background dot under each candidate so pins don't double up.
    for (const [id, entry] of landmarkMarkers) {
      entry.marker.setOpacity(shownIds.has(id) ? 0 : entry.baseOpacity);
    }
    if (!Array.isArray(candidates) || candidates.length === 0) {
      lastCandidateKey = '';
      return;
    }

    const activePin = candidates[selectedIndex] || candidates[0];
    if (activePin && typeof activePin.lat === 'number' && typeof activePin.lon === 'number') {
      L.circle([activePin.lat, activePin.lon], {
        radius: activePin.radiusMeters || 300,
        color: locked ? '#15803d' : '#ff5a67',
        fillColor: locked ? '#22c55e' : '#e11d2e',
        fillOpacity: 0.16,
        weight: 2,
      }).addTo(candidatesGroup);
    }

    candidates.slice(0, 3).forEach((cand, idx) => {
      const scoreVal = Math.round((cand.matchScore ?? cand.confidence ?? 0) * 100);
      const isSelected = idx === selectedIndex;
      const isLockedPin = locked && isSelected;
      const classes = [
        'cand-pin-wrap',
        isSelected ? 'is-selected' : '',
        isLockedPin ? 'is-locked' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const label = isLockedPin ? '✓ CONFIRMED' : idx === 0 ? `Best match · ${scoreVal}%` : `Option ${idx + 1} · ${scoreVal}%`;

      const icon = L.divIcon({
        className: '',
        html: `<div class="${classes}"><span class="cand-num">${idx + 1}</span><span>${label}</span></div>`,
        iconSize: [168, 36],
        iconAnchor: [18, 18],
      });

      const marker = L.marker([cand.lat, cand.lon], {
        icon,
        zIndexOffset: isSelected ? 1000 : 500 - idx * 50,
      });

      // Tooltip distinguishes landmark reference vs dispatcher-confirmed location.
      const srcNote = cand.dataSource === 'sample' ? ' [DEMO data]' : cand.dataSource === 'dispatcher' ? ' [Saved pin]' : ' [OSM]';
      const pinNote = isLockedPin
        ? 'Dispatcher-confirmed landmark reference — verify exact incident spot on arrival'
        : 'Candidate landmark reference — awaiting dispatcher selection/confirmation';
      marker.bindTooltip(`${cand.name} — match score ${scoreVal} (±${cand.radiusMeters}m)${srcNote} · ${pinNote}`);
      marker.on('click', () => {
        callbacks.onSelectCandidate?.(idx);
      });
      marker.addTo(candidatesGroup);
    });

    // After a new resolve, zoom to the top candidates (not on every re-render/selection).
    const key = candidates.slice(0, 3).map((c) => c.id).join('|');
    if (key !== lastCandidateKey) {
      lastCandidateKey = key;
      const b = L.latLngBounds(
        candidates.slice(0, 3).filter((c) => typeof c.lat === 'number').map((c) => [c.lat, c.lon])
      );
      if (b.isValid()) {
        map.fitBounds(b, { padding: [60, 60], maxZoom: CANDIDATE_MAX_ZOOM });
      }
    }
  }

  /** Places or moves a live ambulance marker. */
  const unitVariant = new Map(); // unitId -> '' | 'out' | 'best'
  function setUnitPosition(unitId, label, pos, status = null) {
    if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return;
    let m = unitMarkers.get(unitId);
    const variant = recoBest === unitId ? 'best' : status === 'on_job' || pos.source === 'simulated' || pos.source === 'gps' ? 'live' : status && status !== 'available' ? 'out' : (status ? '' : unitVariant.get(unitId) || '');
    if (!m) {
      m = L.marker([pos.lat, pos.lon], { icon: ambulanceIcon(label || unitId, variant), zIndexOffset: 1000 }).addTo(unitsGroup);
      unitMarkers.set(unitId, m);
    } else {
      m.setLatLng([pos.lat, pos.lon]);
      if (unitVariant.get(unitId) !== variant) m.setIcon(ambulanceIcon(label || unitId, variant));
    }
    unitVariant.set(unitId, variant);
    m.options.unitLabel = label || unitId;
    m.bindTooltip(`${label || unitId}${pos.source === 'simulated' ? ' · simulated drive' : pos.source === 'base' ? ' · at base' : ' · live GPS'}`);
  }

  // Live drive of the assigned ambulance: trail + follow + status chip.
  const trailGroup = L.layerGroup().addTo(map);
  let trail = null;
  let trailJob = null;
  const driveChip = L.DomUtil.create('div', 'drive-chip', map.getContainer());
  driveChip.hidden = true;
  function trackDrive({ jobId, label, pos, dest, etaSeconds, distanceMeters }) {
    if (!pos) return;
    if (trailJob !== jobId) {
      trailGroup.clearLayers();
      trail = L.polyline([], { color: '#22c55e', weight: 5, opacity: 0.9 }).addTo(trailGroup);
      trailJob = jobId;
      const pts = [[pos.lat, pos.lon]];
      if (dest) pts.push([dest.lat, dest.lon]);
      map.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 16 });
    }
    trail.addLatLng([pos.lat, pos.lon]);
    if (!map.getBounds().pad(-0.1).contains([pos.lat, pos.lon])) map.panTo([pos.lat, pos.lon]);
    const eta = etaSeconds == null ? '' : etaSeconds < 60 ? ` · ETA ${Math.max(1, Math.round(etaSeconds))} s` : ` · ETA ${Math.round(etaSeconds / 60)} min`;
    const dist = distanceMeters == null ? '' : distanceMeters < 1000 ? ` · ${Math.round(distanceMeters)} m` : ` · ${(distanceMeters / 1000).toFixed(1)} km`;
    driveChip.textContent = `🚑 ${label} on the way${eta}${dist}`;
    driveChip.hidden = false;
  }
  function stopDrive() { trailGroup.clearLayers(); trail = null; trailJob = null; driveChip.hidden = true; }

  // Recommended ambulance: highlighted marker + its road route to the incident.
  const recoGroup = L.layerGroup().addTo(map);
  let recoBest = null;
  function setRecommendation(best, incident = null) {
    recoGroup.clearLayers();
    const prev = recoBest;
    recoBest = best?.id || null;
    for (const id of [prev, recoBest]) {
      const m = id && unitMarkers.get(id);
      if (m) m.setIcon(ambulanceIcon(m.options.unitLabel, id === recoBest ? 'best' : unitVariant.get(id) === 'out' ? 'out' : ''));
      if (m) unitVariant.set(id, id === recoBest ? 'best' : unitVariant.get(id) === 'best' ? '' : unitVariant.get(id));
    }
    if (!best?.position) return;
    const pts = best.path?.length > 1 ? best.path : [[best.position.lat, best.position.lon], incident ? [incident.lat, incident.lon] : null].filter(Boolean);
    L.polyline(pts, { color: '#22c55e', weight: 5, opacity: 0.85, dashArray: best.path ? null : '6 8' }).addTo(recoGroup);
    if (incident) map.fitBounds(L.latLngBounds([...pts, [incident.lat, incident.lon]]), { padding: [70, 70], maxZoom: 16 });
  }

  /** Where the CALLER is ("guard at M5 ECity Mall"), shown apart from the incident pins. */
  function setCallerPlace(place) {
    callerGroup.clearLayers();
    if (!place || !Number.isFinite(place.lat)) return;
    const icon = L.divIcon({
      className: '',
      html: '<div class="caller-pin-icon" title="Caller is here, not the incident">Caller</div>',
      iconSize: [54, 26],
      iconAnchor: [27, 40], // sits just above the spot, so incident labels never cover it
    });
    L.circleMarker([place.lat, place.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1 }).addTo(callerGroup);
    L.marker([place.lat, place.lon], { icon, zIndexOffset: 2000 })
      .bindTooltip(`Caller: ${place.name} (not the incident spot)`)
      .addTo(callerGroup);
  }

  return {
    setUnitPosition,
    setRecommendation,
    areaSelect: container.querySelector('#area-select'),
    setCallerPlace,
    setDataset,
    renderCustomLandmarks,
    setCandidates,
    resetView,
    invalidateSize: () => map.invalidateSize(),
    trackDrive,
    stopDrive,
    focus: (lat, lon) => map.flyTo([lat, lon], Math.max(map.getZoom(), 16), { duration: 0.6 }),
  };
}
