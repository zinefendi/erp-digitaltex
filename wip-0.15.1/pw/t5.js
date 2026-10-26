const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  const errs = []; p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message)); p.on('console', (m) => errs.push('C ' + m.type() + ' ' + m.text().slice(0, 200)));
  await p.goto('http://127.0.0.1:8092/');
  await p.fill('#c-id', 'zine'); await p.fill('#c-mdp', 'Nouveau-Mdp-2026x'); await p.press('#c-mdp', 'Enter'); await sleep(2000);
  await p.evaluate(() => { location.hash = '#infographie/studio'; }); await sleep(25000);
  const fr = p.frames().find((f) => /studio\/index/.test(f.url()));
  console.log(JSON.stringify(await fr.evaluate(() => { const r = document.querySelector('#ps').shadowRoot; return { bar: !!r.querySelector('.fiche-bar'), app: r.querySelector('.app')?.children.length, classes: [...r.children].map(c=>c.className||c.tagName), src: [...document.scripts].map(s=>s.src).join(' '), kids:!!document.getElementById('boot') }; })));
  console.log(JSON.stringify(await fr.evaluate(async()=>{ try { const d=document.createElement('div'); document.body.appendChild(d); await window.PatronStudio.mount(d, {mode:'atelier'}); return 'ok '+!!d.shadowRoot.querySelector('.fiche-bar')+' '+(window.PatronStudio.mount.toString().includes('fiche-bar')); } catch(e){ return 'ERR '+e.message+' '+(e.stack||'').slice(0,300);} })));
  console.log(errs.filter((x) => !/favicon/.test(x)).slice(0, 15).join('\n')); await b.close();
})();
