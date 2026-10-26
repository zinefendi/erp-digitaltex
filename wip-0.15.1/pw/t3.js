const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1200, height: 800 } });
  const errs = []; p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
  await p.goto('http://127.0.0.1:8092/t/' + process.argv[2]);
  console.log('url avant connexion', p.url());
  await p.fill('#c-id', 'zine'); await p.fill('#c-mdp', 'Nouveau-Mdp-2026x'); await p.press('#c-mdp', 'Enter'); await sleep(2500);
  console.log('url après', p.url());
  await p.screenshot({ path: '/tmp/shots/trace.png' });
  console.log((await p.textContent('#fen-form').catch(() => '')).replace(/\s+/g, ' ').slice(0, 300));
  await p.goto('http://127.0.0.1:8092/f/1'); await sleep(2500);
  console.log('fiche', p.url(), (await p.textContent('#fen-form h3').catch(() => 'pas de fenêtre')));
  console.log(errs.join('\n')); await b.close();
})();
