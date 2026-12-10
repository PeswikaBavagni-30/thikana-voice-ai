/**
 * Opening page (/): what Thikana is, and the four screens of the demo.
 */
export function renderLanding(root) {
  document.body.classList.add('land-body');
  document.title = 'Thikana · Bas landmark bataiye';
  document.documentElement.dataset.theme = localStorage.getItem('thikana.theme') || 'navy';
  const card = (href, icon, title, text, primary = false, blank = false) => `
    <a class="land-card${primary ? ' is-primary' : ''}" href="${href}"${blank ? ' target="_blank" rel="noopener"' : ''}>
      <span class="land-ic">${icon}</span><b>${title}</b><span>${text}</span><i>Open →</i></a>`;
  root.innerHTML = `
    <div class="land">
      <header class="land-top"><div class="brand-mark">T</div><span class="land-name">THIKANA</span></header>
      <section class="land-hero">
        <div class="land-kicker">Emergency location intelligence</div>
        <h1>"Bas landmark bataiye."</h1>
      </section>
      <section class="land-grid">
        ${card('/console', '🎧', 'Dispatcher console', 'Take the call, see the map, confirm and dispatch.', true)}
        ${card('/driver', '🚑', 'Driver app', 'The ambulance crew gets the job with a siren.', false, true)}
        ${card('/analytics', '📊', 'Analytics', 'Calls, languages and response times.', false, true)}
      </section>
    </div>`;
}
