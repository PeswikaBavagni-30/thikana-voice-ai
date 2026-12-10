/**
 * Shared live-ambulance marker + ETA formatting (console, driver app, caller app).
 */
import L from 'leaflet';

export function ambulanceIcon(label = '', variant = '') {
  return L.divIcon({
    className: `amb-marker${variant ? ` amb-${variant}` : ''}`,
    html: `<div class="amb-pin">🚑</div>${label ? `<div class="amb-label">${String(label).replace(/[<>&"']/g, '')}</div>` : ''}`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  });
}

/** "4 min", "45 s", or "" when unknown. */
export function formatEta(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '';
  if (s < 60) return `${Math.max(1, Math.round(s))} s`;
  return `${Math.round(s / 60)} min`;
}

export function formatDistance(m) {
  const d = Number(m);
  if (!Number.isFinite(d)) return '';
  return d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`;
}
