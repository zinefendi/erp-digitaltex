const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  const errs = []; p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
  p.on('dialog', async (d) => { console.log('DIALOG', d.type(), d.message().slice(0, 80).replace(/\n/g, ' ')); await d.type() === 'prompt' ? d.accept('1') : d.accept(); });
  await p.goto('http://127.0.0.1:8092/');
  await p.fill('#c-id', 'zine'); await p.fill('#c-mdp', 'Provisoire-1234'); await p.press('#c-mdp', 'Enter'); await sleep(2000);
  if (await p.isVisible('#m-actuel')) { await p.fill('#m-actuel','Provisoire-1234'); await p.fill('#m-nouveau','Nouveau-Mdp-2026x'); await p.fill('#m-conf','Nouveau-Mdp-2026x'); await p.press('#m-conf','Enter'); await sleep(2000); }
  const toast = async () => (await p.$$eval('.toast, #toast', (t) => t.map((x) => x.textContent).join(' | ')).catch(() => ''));
  await p.evaluate(() => { location.hash = '#infographie/fiches'; }); await sleep(1500);
  await p.click('[data-b=nouvelle]'); await sleep(800);
  await p.screenshot({ path: '/tmp/shots/e1_nouvelle.png' });
  const clients = await p.$$eval('#nf-c option', (o) => o.map((x) => x.textContent)); console.log('clients', clients.slice(0, 4));
  await p.fill('#nf-t', 'S M L XL'); await p.fill('#nf-d', 'Polo test E2E');
  await p.selectOption('#nf-c', { index: 1 });
  await p.click('#fen-form button[value=ok]'); await sleep(1800);
  console.log('toast1', await toast());
  await p.screenshot({ path: '/tmp/shots/e2_fiche.png' });
  const prop = await p.$('[data-f=proposer]'); console.log('bouton proposer', !!prop);
  if (prop) { await prop.click(); await sleep(2500); console.log('toast2', await toast()); }
  await p.screenshot({ path: '/tmp/shots/e3_proposee.png' });
  await p.evaluate(() => { document.querySelector('#fen')?.close(); location.hash = '#commercial/a_completer'; }); await sleep(1500);
  await p.screenshot({ path: '/tmp/shots/e4_acompleter.png' });
  const tr = await p.$('#liste tr[data-id]'); console.log('ligne a completer', !!tr);
  if (tr) {
    await tr.click(); await sleep(1200);
    await p.fill('#fen-form [data-coul]', 'Blanc');
    const ins = await p.$$('#fen-form [data-t]'); for (const i of ins) await i.fill('5');
    await p.fill('#fen-form [data-pu]', '25');
    await p.screenshot({ path: '/tmp/shots/e5_completer.png' });
    await p.click('#fen-form button[value=ok]'); await sleep(2500);
    console.log('toast3', await toast());
    console.log('msg', await p.$eval('#fen-form .msg.err', (e) => e.hidden ? '' : e.textContent).catch(() => ''));
  }
  await p.screenshot({ path: '/tmp/shots/e6_apres.png' });
  await p.evaluate(() => { document.querySelector('#fen')?.close(); location.hash = '#infographie/fiches'; }); await sleep(1500);
  await p.screenshot({ path: '/tmp/shots/e7_biblio.png' });
  await p.click('.carte-fiche'); await sleep(1200);
  await p.screenshot({ path: '/tmp/shots/e8_fiche_validee.png' });
  console.log(errs.join('\n')); await b.close();
})();
