const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  const errs = []; p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
  await p.goto('http://127.0.0.1:8092/');
  await p.fill('#c-id', process.argv[2] || 'zine'); await p.fill('#c-mdp', process.env.MDP || 'Provisoire-1234'); await p.press('#c-mdp', 'Enter');
  await p.waitForTimeout(2000);
  if (await p.isVisible('#m-actuel')) { await p.fill('#m-actuel','Provisoire-1234'); await p.fill('#m-nouveau','Nouveau-Mdp-2026x'); await p.fill('#m-conf','Nouveau-Mdp-2026x'); await p.press('#m-conf','Enter'); await p.waitForTimeout(2000); }
  for (const h of (process.argv[3] || 'infographie/fiches,commercial/a_completer,commercial/codes_barres,production/etiquettes,stock_mp/compositions,parametres/etiquettes').split(',')) {
    await p.evaluate((h) => { location.hash = '#' + h; }, h); await p.waitForTimeout(1500);
    const n = h.replace('/', '_'); await p.screenshot({ path: `/tmp/shots/${n}.png` });
    console.log(h, '→', location = await p.evaluate(() => location.hash), '|', (await p.textContent('#contenu')).replace(/\s+/g, ' ').slice(0, 160));
  }
  console.log(errs.join('\n')); await b.close();
})();
