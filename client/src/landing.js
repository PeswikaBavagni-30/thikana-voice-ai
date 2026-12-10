/**
 * Opening page (/): what Thikana is, how a call flows, and the four screens of the demo.
 * The caller card shows the phone's QR, so a judge can call from their own phone.
 */
import QRCode from 'qrcode';

export function renderLanding(root) {
  document.body.classList.add('land-body');
  document.title = 'Thikana · Bas landmark bataiye';
  document.documentElement.dataset.theme = localStorage.getItem('thikana.theme') || 'navy';
  const card = (href, icon, title, text, { primary = false, blank = false, extra = '' } = {}) => `
    <a class="land-card${primary ? ' is-primary' : ''}" href="${href}"${blank ? ' target="_blank" rel="noopener"' : ''}>
      <span class="land-ic">${icon}</span><b>${title}</b><span>${text}</span>${extra}<i>Open →</i></a>`;
  const step = (n, icon, title, text) => `
    <li class="land-step"><span class="land-step-ic">${icon}</span><small>Step ${n}</small><b>${title}</b><span>${text}</span></li>`;
  root.innerHTML = `
    <div class="land">
      <header class="land-top"><div class="brand-mark">T</div><span class="land-name">THIKANA</span>
        <span class="land-tag">🎙 Voice-first · Built with Wispr Flow</span></header>
      <section class="land-hero">
        <div class="land-kicker">Emergency location intelligence</div>
        <h1>"Bas landmark bataiye."</h1>
        <p>From a landmark to an <b>ambulance in 60 seconds</b>. A voice agent talks to the caller in
          Telugu, Hindi, Kannada, Tamil or English, finds the exact spot on the road, and the dispatcher runs
          everything by voice with Wispr Flow.</p>
        <div class="land-cta"><a class="land-go" href="/console">▶ Start live demo</a>
          <span class="land-note">Prototype · not connected to 112</span></div>
      </section>

      <ol class="land-steps" aria-label="How it works">
        ${step(1, '📞', 'Caller speaks', '"Accident near the E-City toll, I am at M5 Mall" in any language.')}
        ${step(2, '🎙', 'Thikana asks', 'Side, direction, flyover or below, before or after the toll.')}
        ${step(3, '📍', 'Pin on the map', 'The exact carriageway, read back to the caller to confirm.')}
        ${step(4, '🚑', 'Ambulance', 'Nearest unit assigned by voice; the driver gets a siren and live ETA.')}
      </ol>

      <section class="land-grid">
        ${card('/mic', '📞', 'Caller phone', 'Scan with your phone and make the emergency call yourself.', {
          blank: true,
          extra: '<div class="land-qr"><canvas id="land-qr"></canvas><code id="land-qr-url">pairing…</code></div>',
        })}
        ${card('/console', '🖥', 'Dispatcher console', 'Map, live call, confirm and dispatch, by voice with Wispr Flow.', { primary: true })}
        ${card('/driver', '🚑', 'Driver app', 'The crew gets the job with a siren and talks to control.', { blank: true })}
        ${card('/analytics', '📊', 'Analytics', 'Calls, languages and response times.', { blank: true })}
      </section>
    </div>`;
  showPhoneQr(root);
}

async function showPhoneQr(root) {
  const urlEl = root.querySelector('#land-qr-url');
  const pair = await fetch('/api/mic/pair', { method: 'POST' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!pair?.code) { urlEl.textContent = 'Open /mic on a phone'; return; }
  const sys = await fetch('/api/system').then((r) => r.json()).catch(() => ({}));
  const pub = sys.callerUrl?.public ? sys.callerUrl.public.replace(/\/call$/, '') : null;
  const httpsHere = location.protocol === 'https:' && !/^(localhost|127\.)/.test(location.hostname);
  const base = pub || (httpsHere ? location.origin : (sys.callerUrl?.lan?.[0] || location.origin).replace(/\/call$/, ''));
  const url = `${base}/mic?c=${pair.code}`;
  urlEl.textContent = url.replace(/^https?:\/\//, '');
  root.querySelector('.land-card[href="/mic"]').href = url;
  QRCode.toCanvas(root.querySelector('#land-qr'), url, { width: 120, margin: 1 }).catch(() => {});
}
