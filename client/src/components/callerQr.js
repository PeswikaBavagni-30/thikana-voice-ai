/**
 * "Caller QR" modal on the dispatcher console: a judge or team-mate scans it with their
 * own phone and talks to Thikana through the caller app (/call).
 * Phones allow the microphone and GPS only on HTTPS, so PUBLIC_URL (tunnel/hosted) is
 * shown first; a plain LAN link is offered with a warning.
 */
import QRCode from 'qrcode';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function openCallerQr() {
  const sys = await fetch('/api/system').then((r) => r.json()).catch(() => ({}));
  const phone = await fetch('/api/phone').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const urls = sys.callerUrl || {};
  const isHttpsHere = location.protocol === 'https:' && !/^(localhost|127\.)/.test(location.hostname);
  const best = urls.public || (isHttpsHere ? `${location.origin}/call` : null) || urls.lan?.[0] || `${location.origin}/call`;
  const secure = best.startsWith('https://');

  const overlay = document.createElement('div');
  overlay.className = 'qr-overlay';
  overlay.innerHTML = `
    <div class="qr-card" role="dialog" aria-label="Caller app QR code">
      <button type="button" class="qr-close" aria-label="Close">✕</button>
      <h2>Call Thikana from your phone</h2>
      <canvas id="qr-canvas"></canvas>
      <a class="qr-url" href="${esc(best)}" target="_blank" rel="noopener">${esc(best)}</a>
      ${secure ? '' : `<p class="qr-warn">This link is not HTTPS, so phones will block the microphone and location (typing still works).
        Start an HTTPS tunnel and set <code>PUBLIC_URL</code>, e.g. <code>cloudflared tunnel --url http://localhost:3000</code>.</p>`}
      ${phoneSection(phone)}
      <p class="qr-note">Stands in for an emergency number in this prototype. Not connected to 112.</p>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('.qr-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onKey(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); }
  });
  const ring = overlay.querySelector('#qr-ring');
  ring?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = overlay.querySelector('#qr-ring-msg');
    const btn = ring.querySelector('button');
    btn.disabled = true;
    msg.textContent = 'Calling…';
    const res = await fetch('/api/phone/ring', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: ring.to.value }) });
    const d = await res.json().catch(() => ({}));
    msg.textContent = res.ok ? `Ringing ${d.to}. Answer, press any key after the Twilio trial message, then describe where you are.` : d.error || 'Call failed.';
    btn.disabled = false;
  });
  await QRCode.toCanvas(overlay.querySelector('#qr-canvas'), best, { width: 260, margin: 1 });
}

/** Real phone line block (Phase 7): number to dial + "Ring my phone". */
function phoneSection(p) {
  if (!p) return '';
  if (!p.configured) {
    return `<div class="qr-phone"><b>Phone line</b><p class="qr-note">Not set up. Add a Twilio trial number to <code>.env</code>
      (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER) and run <code>npm run phone -- setup</code>.</p></div>`;
  }
  return `<div class="qr-phone">
      <b>Or use a real phone</b>
      <div class="qr-number">📞 ${esc(p.number)}</div>
      <form id="qr-ring" class="qr-ring">
        <input name="to" type="tel" inputmode="tel" placeholder="Your mobile, e.g. 98765 43210" required aria-label="Mobile number to ring" />
        <button class="btn btn-primary" type="submit" ${p.publicUrl ? '' : 'disabled title="Set PUBLIC_URL first"'}>Ring my phone</button>
      </form>
      <div id="qr-ring-msg" class="qr-note" role="status">${p.publicUrl ? '' : 'Set PUBLIC_URL (https tunnel) so Twilio can reach this server.'}</div>
      <p class="qr-note">${esc(p.trialNote)} Speech: ${esc(p.stt)}.</p>
    </div>`;
}
