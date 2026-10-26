const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  const errs = []; p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
  p.on('dialog', (d) => { console.log('DIALOG', d.message().slice(0, 70).replace(/\n/g, ' ')); d.accept(); });
  await p.goto('http://127.0.0.1:8092/');
  await p.fill('#c-id', 'zine'); await p.fill('#c-mdp', 'Nouveau-Mdp-2026x'); await p.press('#c-mdp', 'Enter'); await sleep(2000);
  await p.evaluate(() => { location.hash = '#production/etiquettes'; }); await sleep(1500);
  await p.screenshot({ path: '/tmp/shots/etq_ecran.png' });
  await p.click('[data-e=rouleau]'); await sleep(600);
  await p.click('#fen-form button[value=ok]'); await sleep(5000);
  console.log((await p.textContent('#liste')).replace(/\s+/g, ' ').slice(0, 200));
  console.log(errs.join('\n')); await b.close();
})();
