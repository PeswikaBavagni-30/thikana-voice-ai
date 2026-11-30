/**
 * Renders and manages the Status Panel querying GET /api/health and GET /api/data.
 * Shows "Parser: LLM" or "Parser: offline (LLM key not set)" and active data mode.
 *
 * @param {HTMLElement} container
 * @returns {{ refresh: () => Promise<any> }}
 */
export function mountStatusPanel(container) {
  container.innerHTML = `
    <div class="card-header">
      <h2 class="card-title">System Status</h2>
      <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
        <span id="data-mode-badge" class="badge badge-warn">Data: --</span>
        <span id="health-badge" class="badge badge-warn">Checking...</span>
        <button id="refresh-health-btn" type="button" class="btn btn-compact">Refresh</button>
      </div>
    </div>
    <div class="status-grid">
      <div class="status-item">
        <span class="status-label">Parser</span>
        <span id="status-parser" class="status-value">--</span>
      </div>
      <div class="status-item">
        <span class="status-label">Data Mode</span>
        <span id="status-data" class="status-value">--</span>
      </div>
      <div class="status-item">
        <span class="status-label">Corridor Data</span>
        <span id="status-landmarks" class="status-value">--</span>
      </div>
      <div class="status-item">
        <span class="status-label">Session Pins</span>
        <span id="status-custom-pins" class="status-value">0 saved</span>
      </div>
    </div>
  `;

  const badgeEl = container.querySelector('#health-badge');
  const dataModeBadgeEl = container.querySelector('#data-mode-badge');
  const parserEl = container.querySelector('#status-parser');
  const dataEl = container.querySelector('#status-data');
  const landmarksEl = container.querySelector('#status-landmarks');
  const customPinsEl = container.querySelector('#status-custom-pins');
  const refreshBtn = container.querySelector('#refresh-health-btn');

  function updateCustomPinCount(count) {
    customPinsEl.textContent = `${count} saved`;
  }

  async function refresh() {
    refreshBtn.disabled = true;
    badgeEl.className = 'badge badge-warn';
    badgeEl.textContent = 'Checking...';

    try {
      const [healthResponse, dataResponse] = await Promise.all([
        fetch('/api/health', { headers: { Accept: 'application/json' } }),
        fetch('/api/data', { headers: { Accept: 'application/json' } }),
      ]);

      if (!healthResponse.ok) {
        throw new Error(`HTTP ${healthResponse.status}`);
      }

      const payload = await healthResponse.json();
      const dataPayload = dataResponse.ok ? await dataResponse.json() : null;

      const isOnline = payload.status === 'ok';
      const isLlm = payload.parser === 'llm';
      const isOsm = payload.data === 'osm';

      badgeEl.className = isOnline ? 'badge badge-ok' : 'badge badge-warn';
      badgeEl.textContent = isOnline ? 'Connected' : 'Degraded';

      dataModeBadgeEl.className = isOsm ? 'badge badge-ok' : 'badge badge-warn';
      dataModeBadgeEl.textContent = isOsm ? 'Data: OSM' : 'Data: SAMPLE';

      parserEl.textContent = isLlm ? 'Parser: LLM' : 'Parser: offline (LLM key not set)';
      dataEl.textContent = isOsm ? 'OSM' : 'sample';

      if (dataPayload) {
        const lmCount = Array.isArray(dataPayload.landmarks) ? dataPayload.landmarks.length : 0;
        const ptCount = Array.isArray(dataPayload.road?.points) ? dataPayload.road.points.length : 0;
        const customCount = Array.isArray(dataPayload.customLandmarks)
          ? dataPayload.customLandmarks.length
          : 0;
        landmarksEl.textContent = `${lmCount} landmarks · ${ptCount} pts`;
        updateCustomPinCount(customCount);
      } else {
        landmarksEl.textContent = 'unavailable';
      }

      return { health: payload, data: dataPayload };
    } catch (_error) {
      badgeEl.className = 'badge badge-error';
      badgeEl.textContent = 'Offline';
      dataModeBadgeEl.className = 'badge badge-error';
      dataModeBadgeEl.textContent = 'Data: Error';
      parserEl.textContent = 'Parser: offline (unreachable)';
      dataEl.textContent = 'unavailable';
      landmarksEl.textContent = '--';
      return { health: null, data: null, error: 'Unable to reach dispatch server.' };
    } finally {
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener('click', refresh);

  return { refresh, updateCustomPinCount };
}
