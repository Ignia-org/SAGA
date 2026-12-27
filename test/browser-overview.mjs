// Optional browser regression. Only this disposable copy can receive messages.
import { pathToFileURL } from 'node:url';
import { mkdtemp, cp, rm, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createDashboard } from '../src/server.mjs';

const pw = await import(pathToFileURL(path.resolve(process.argv[2])).href);
const root = await mkdtemp(path.join(tmpdir(), 'saga-overview-'));
const git = (...args) => execFileSync('git', args, {cwd:root,windowsHide:true,stdio:'pipe'});
let app, browser;
try {
  await cp(new URL('../examples/demo/', import.meta.url), root, {recursive:true});
  git('init','-b','main');
  git('config','user.name','Overview test');
  git('config','user.email','overview@example.invalid');
  git('add','.');
  git('commit','-m','Synthetic messages');
  app = await createDashboard(root, {noSync:true});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  browser = await (pw.default||pw).chromium.launch({headless:true,channel:process.env.DASHBOARD_BROWSER_CHANNEL});
  const page = await browser.newPage({viewport:{width:1440,height:940},reducedMotion:'reduce'});
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  const capture = async name=>{
    if(!process.argv[3])return;
    await mkdir(process.argv[3],{recursive:true});
    await page.screenshot({path:path.join(process.argv[3],name+'.png')});
  };
  const button = name=>page.getByRole('button',{name,exact:true});
  await page.goto('http://127.0.0.1:'+app.server.address().port);
  await page.locator('#readingTitle').waitFor();
  assert.equal(await page.locator('.queue-row[data-origin=actions]').count(),3);
  assert.match(await page.locator('#readingTitle').innerText(),/time zone/);
  assert.equal(await page.locator('.topic-row').count(),4);
  await capture('desktop');
  await button('Summarize').click();
  assert.equal(await page.locator('#briefResults section').count(),3);
  await page.selectOption('#briefMode','latest');
  assert.equal(await page.locator('#briefResults section').count(),4);
  await capture('summary');
  await page.fill('#briefQuery','screenshots');
  await page.locator('#briefForm button').click();
  await page.locator('#briefResults .source').click();
  assert.match(await page.locator('#readingTitle').innerText(),/Release notes/);
  await page.click('[data-agent=reviewer]');
  assert.equal(await page.locator('.queue-row[data-origin=actions]').count(),1);
  await page.selectOption('#scope','');
  await page.click('#defer');
  assert.equal(await page.locator('.queue-row[data-origin=actions]').count(),2);
  await page.reload();
  await page.click('[data-queue="Set aside"]');
  await button('Restore').click();
  assert.equal(await page.locator('.queue-row[data-origin=actions]').count(),3);
  await page.click('.queue-row[data-source=demo-export-format]');
  await page.fill('#reader textarea','Keep the offset.');
  await page.click('.queue-row[data-source=demo-receipt]');
  await button('Approve and clean up').waitFor();
  await page.click('.queue-row[data-source=demo-export-format]');
  assert.equal(await page.inputValue('#reader textarea'),'Keep the offset.');
  await button('Send reply').click();
  await page.locator('.queue-row[data-origin=following][data-source=demo-export-format]').waitFor();
  assert.equal(await page.evaluate(()=>state.messages.find(x=>x.meta.reply_to==='demo-export-format').meta.topic),'csv-export');
  await page.fill('#projectSearch','Cross-check');
  assert.match(await page.locator('.record-state').innerText(),/read only/i);
  assert.equal(await page.locator('#reader textarea,#reader [data-close],#reader [data-edit]').count(),0);
  await page.fill('#projectSearch','');
  await page.evaluate(()=>{
    const r=state.messages.find(x=>x.meta.id==='demo-guide');
    delete r.meta.topic;
    render();
  });
  await page.click('.topic-row[data-source=demo-guide]');
  await page.getByLabel('Local topic').fill('setup');
  await button('Apply').click();
  assert.equal(await page.evaluate(()=>project.groupOf.get('demo-guide')),'setup');
  await page.reload();
  await page.locator('#readingTitle').waitFor();
  for (const width of [1280,1024,768,320,390]) {
    await page.setViewportSize({width,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Overflow at '+width);
  }
  await capture('mobile');
  await page.click('.queue-row[data-source=demo-export-limits]');
  await page.locator('#readingTitle').waitFor();
  await capture('detail');
  await button('Back').click();
  await page.locator('.queue-row').first().waitFor();
  // Existing workspaces can contain years of untagged traffic.
  await page.evaluate(()=>{
    const sample=state.messages.find(r=>r.meta.id==='demo-guide');
    state.messages=Array.from({length:1350},(_,i)=>({
      ...sample,sha256:'revision-'+i,
      meta:{...sample.meta,id:'old-'+i,topic:undefined,title:'Report '+i,kind:i<35?'question':'report',
        status:i<35?'open':i<635?'untriaged':'done',created:new Date(1700000000000+i*60000).toISOString()}
    }));
    state.candidates=[];
    resetOverview();
    render();
  });
  assert.equal(await page.locator('.topic-row').count(),1);
  assert.equal(await page.locator('.queue-row').count(),4);
  await page.click('[data-expand=actions]');
  assert.equal(await page.locator('.queue-row').count(),35);
  await page.fill('#projectSearch','Report 456');
  await page.click('.queue-row[data-source=old-456]');
  await page.locator('#readingTitle').waitFor();
  assert.match(await page.locator('.record-state').innerText(),/untriaged/i);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
  console.log('Overview passed: priority, topic history, summary sources, local filing, restore, reply, receipt, observer and mobile.');
} finally {
  await browser?.close();
  if(app)await new Promise(resolve=>app.server.close(resolve));
  await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
