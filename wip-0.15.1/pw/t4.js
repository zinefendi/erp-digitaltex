const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] }); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  const errs = []; p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
  p.on('dialog', (d) => { console.log('DIALOG', d.type(), d.message().slice(0,60).replace(/\n/g,' ')); d.type() === 'prompt' ? d.accept('1') : d.accept(); });
  await p.goto('http://127.0.0.1:8092/');
  await p.fill('#c-id', 'zine'); await p.fill('#c-mdp', process.env.MDP || 'Provisoire-1234'); await p.press('#c-mdp', 'Enter'); await sleep(2000);
  if (await p.isVisible('#m-actuel')) { await p.fill('#m-actuel','Provisoire-1234'); await p.fill('#m-nouveau','Nouveau-Mdp-2026x'); await p.fill('#m-conf','Nouveau-Mdp-2026x'); await p.press('#m-conf','Enter'); await sleep(2000); }
  const fid = await p.evaluate(async () => (await api('POST', '/api/fiches', { code_article: 'P', sexe: 'H', taillant: ['S', 'M'], designation: 'Test 3D' })).id);
  await p.evaluate(() => { location.hash = '#infographie/fiches'; }); await sleep(1500);
  await p.click('.carte-fiche'); await sleep(1000);
  await p.click('[data-f=ouvrir3d], button:has-text("Ouvrir en 3D")'); await sleep(30000);
  const fr = p.frames().find((f) => /studio\/index/.test(f.url()));
  console.log('frame', !!fr && fr.url());
  const bar = fr ? await fr.evaluate(() => { const h = document.querySelector('#ps'); const root = h && h.shadowRoot || document; const x = root.querySelector('.fiche-bar'); return x ? (x.hidden ? 'cachée' : x.textContent.replace(/\s+/g, ' ')) : 'absente'; }) : '';
  console.log('barre', bar);
  await p.screenshot({ path: '/tmp/shots/studio_fiche.png' });
  if (fr) {
    await fr.evaluate(() => { const h = document.querySelector('#ps'); const root = h && h.shadowRoot || document; root.querySelector('[data-fiche=enr]')?.click(); }); await sleep(4000);
    const v = await p.evaluate(async (id) => { const f = await api('GET', '/api/fiches/' + id); return f.versions.map((x) => [x.statut, x.version_ligne, !!x.vignette]); }, fid); console.log('après enregistrer', JSON.stringify(v));
    await fr.evaluate(() => { const h = document.querySelector('#ps'); const root = h && h.shadowRoot || document; root.querySelector('[data-fiche=prop]')?.click(); }); await sleep(5000);
    const v2 = await p.evaluate(async (id) => { const f = await api('GET', '/api/fiches/' + id); return f.versions.map((x) => [x.statut, x.brouillon_id]); }, fid); console.log('après proposer', JSON.stringify(v2));
    await p.screenshot({ path: '/tmp/shots/studio_prop.png' });
  }
  console.log(errs.join('\n')); await b.close();
})();
