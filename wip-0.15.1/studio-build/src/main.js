import { mountStudio } from './app.js';
function boot() {
  document.querySelectorAll('[data-patron-studio]:not([data-mounted])').forEach((el) => {
    el.setAttribute('data-mounted', '1');
    let cfg = window.PatronStudioConfig || {};
    try { if (el.dataset.config) cfg = { ...cfg, ...JSON.parse(el.dataset.config) }; } catch (e) { /* ignore */ }
    mountStudio(el, cfg).catch((e) => { el.textContent = 'Le studio n’a pas pu démarrer : ' + e.message; });
  });
}
window.PatronStudio = { mount: mountStudio, boot };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
