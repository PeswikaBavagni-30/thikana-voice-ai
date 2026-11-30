import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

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
        <h2 class="card-title">Dispatch Map</h2>
        <label class="gps-toggle">
          <input id="sim-gps-checkbox" type="checkbox" />
          <span>Simulate phone location</span>
        </label>
      </div>
      <div class="map-legend" aria-label="Map legend">
        <span><span class="legend-dot" style="background:#ff2d3d;"></span>Highway</span>
        <span><span class="legend-dot" style="background:#ea580c;"></span>Petrol (P)</span>
        <span><span class="legend-dot" style="background:#2563eb;"></span>School (S)</span>
        <span><span class="legend-dot" style="background:#7c3aed;"></span>Temple (T)</span>
        <span><span class="legend-dot" style="background:#db2777;"></span>Hospital (H)</span>
        <span><span class="legend-dot" style="background:#0284c7;"></span>Bus/Jct (B/J)</span>
        <span><span class="legend-dot" style="background:#ffffff;"></span>Saved (C)</span>
      </div>
      <div id="sim-gps-readout" class="gps-readout" hidden></div>
      <div id="map-offline-note" class="map-offline-note" hidden>
        Map tiles failed to load — showing road corridor and landmarks in offline vector mode.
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

  let tileErrorCount = 0;
  const tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });

  tileLayer.on('tileerror', () => {
    tileErrorCount += 1;
    if (tileErrorCount >= 1) {
      offlineNoteEl.hidden = false;
    }
  });

  tileLayer.on('tileload', () => {
    offlineNoteEl.hidden = true;
  });

  tileLayer.addTo(map);

  const roadGroup = L.layerGroup().addTo(map);
  const landmarksGroup = L.layerGroup().addTo(map);
  const customGroup = L.layerGroup().addTo(map);
  const candidatesGroup = L.layerGroup().addTo(map);
  const gpsGroup = L.layerGroup().addTo(map);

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
        color: '#ff2d3d',
        weight: 5,
        opacity: 0.9,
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

      const label = isLockedPin ? 'CONFIRMED' : `Ref · ${scoreVal}`;

      const icon = L.divIcon({
        className: '',
        html: `<div class="${classes}"><span class="cand-num">${idx + 1}</span><span>${label}</span></div>`,
        iconSize: [128, 36],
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

  return {
    setDataset,
    renderCustomLandmarks,
    setCandidates,
    resetView,
    invalidateSize: () => map.invalidateSize(),
  };
}
