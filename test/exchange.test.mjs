import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Script } from 'node:vm';
import { createDashboard } from '../src/server.mjs';
import { run } from '../src/cli.mjs';
import { defaults } from '../src/preferences.mjs';
import { projectSnapshot, brief } from '../src/project.mjs';
import { loadConfig, readStore, mailboxText, serializeRecord, parseMailbox, cleanupCandidates, recordHash, validateConfig, validateRecord } from '../src/protocol.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const config = () => ({ schema: 1, title: 'Reusable workspace', identity: 'coordinator', participants: ['coordinator', 'researcher', 'reviewer'].map(id => ({ id, label: id })), mailboxDirectory: 'mailboxes', cleanup: 'approval', syncSeconds: 60, autoPull: true, autoPush: true, syncAfterWrite: true, commitPrefix: 'exchange' });
const meta = (id, from = 'coordinator', to = 'researcher') => ({ schema: 1, id, from, to, kind: 'request', status: 'open', priority: 'normal', created: '2026-10-07T13:00:00Z', title: 'Review', reply_to: null });
test('topics and short updates survive the CLI, browser writes and receipts', async () => {
  const f = await fixture();
  let app;
  try {
    const body = path.join(f.temp, 'update.md');
    await writeFile(body, 'Tested on a new file.');
    const args = ['--root', f.root, '--from', 'researcher', '--body-file', body];
    await run(['send', ...args, '--to', 'coordinator', '--kind', 'report', '--topic', 'csv-export',
      '--status', 'blocked', '--title', 'Export', '--summary', 'Offset lost', '--next', 'Agree on UTC'], () => {});
    app = await start(f.root);
    const { messages: [report], outboxVersion } = await app.state();
    assert.equal(report.meta.summary, 'Offset lost');
    assert.equal(report.meta.next, 'Agree on UTC');
    for (const invalid of [{ topic: 'CSV' }, { topic: null }, { summary: '' }, { next: 'a\nb' }, { next: 'a'.repeat(281) }, { kind: 'reply' }])
      assert.throws(() => validateRecord({ ...report.meta, ...invalid }, report.body, config()));
    assert.equal((await app.call('message', { to: 'researcher', title: 'Use UTC', kind: 'decision',
      text: 'Normalize dates.', reply_to: report.meta.id, version: outboxVersion })).status, 200);
    const decision = (await app.state()).messages.find(r => r.meta.kind === 'decision');
    assert.equal(decision.meta.topic, 'csv-export');
    await run(['receipt', decision.meta.id, ...args], () => {});
    await run(['list', '--root', f.root, '--topic', 'csv-export'], json => assert.equal(JSON.parse(json).length, 3));
    assert.equal((await app.state()).candidates[0].eligible, true);
  } finally { if (app) await app.stop(); await f.dispose(); }
});

test('overview separates active requests, source history, local filing, other agents and untriaged records', () => {
  const c = { ...config(), showMonitoring: true };
  const record = (id, fields = {}) => ({ meta: { ...meta(id, 'researcher', 'coordinator'), topic: 'export', kind: 'report', ...fields }, body: id, sha256: id });
  const question = record('choose', { kind: 'question' });
  const old = record('old', { status: 'blocked', created: '2026-10-07T14:00:00+02:00' });
  const latest = record('latest', { status: 'done' });
  const other = record('other', { from: 'reviewer', status: 'blocked' });
  const peer = record('peer', { to: 'reviewer', status: 'blocked' });
  const unfiled = record('legacy', { topic: undefined });
  const messages = [question, old, latest, other, peer, unfiled, record('import', { kind: 'question', status: 'untriaged' })];
  const s = projectSnapshot({ config: c, messages });
  assert.deepEqual(s.actions.map(a => a.record.meta.id), ['other', 'choose']);
  assert.equal(s.observed.length, 1);
  assert.equal(s.imports.length, 1);
  assert.equal(s.groups.length, 2);
  assert.equal(s.groups[0].reports.length, 4);
  assert.equal(brief(s, { mode: 'latest' }).some(x => x.id === 'old'), false);
  assert.equal(brief(s, { mode: 'attention', query: 'choose' })[0].id, 'choose');
  messages.push(record('response', { from: 'coordinator', to: 'researcher', kind: 'reply', reply_to: 'choose' }));
  const filtered = projectSnapshot({ config: { ...c, showMonitoring: false }, messages }, { legacy: 'export' });
  assert.equal(filtered.groups.length, 1);
  assert.equal(filtered.following[0].record, question);
  assert.equal(filtered.actions.length, 1);
  assert.equal(filtered.byId.has('peer'), false);
  assert.equal(unfiled.meta.topic, undefined);
});
async function fixture() {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'exchange-test-')), root = path.join(temp, 'root');await mkdir(root);
  git(root, 'init');git(root, 'config', 'user.email', 'test@example.com');git(root, 'config', 'user.name', 'Test');
  await writeFile(path.join(root, 'exchange.config.json'), JSON.stringify(config(), null, 2)+'\n');
  for (const category of ['outboxes', 'receipts']) {
    await mkdir(path.join(root, 'mailboxes', category), { recursive: true });
    for (const p of config().participants) await writeFile(path.join(root, 'mailboxes', category, p.id+'.md'), mailboxText(p.id, category, []));
  }
  await writeFile(path.join(root, 'unrelated.txt'), 'initial');git(root, 'add', '.');git(root, 'commit', '-m', 'initial');
  return { root, temp, dispose: () => rm(temp, { recursive: true, force: true }) };
}
async function start(root) {
  const app = await createDashboard(root, { noSync: true });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = (route, data, extra = {}) => fetch(base+'/api/'+route, { method: data === undefined ? 'GET' : 'POST', headers: { 'X-Dashboard-Token': app.token, 'Content-Type': 'application/json', ...extra }, body: data === undefined ? undefined : JSON.stringify(data) });
  return { ...app, call, base, state: async () => (await call('state')).json(), stop: () => new Promise(resolve => app.server.close(resolve)) };
}
async function send(app, body = '- [ ] Verify result', to = 'researcher') {
  const state = await app.state(), res = await app.call('message', { to, title: 'Review result', text: body, version: state.outboxVersion });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  return (await res.json()).id;
}
async function receipt(root, temp, id, from = 'researcher', outcome = 'completed') {
  const bodyFile = path.join(temp, 'result.md');await writeFile(bodyFile, 'Verified the result. All requested work is complete.');
  await run(['receipt', id, '--root', root, '--from', from, '--outcome', outcome, '--body-file', bodyFile], () => {});
  git(root, 'add', '--', `mailboxes/receipts/${from}.md`);git(root, 'commit', '-m', 'receipt');
}
test('format, stable hashes, nested Markdown, ownership and duplicates', async () => {
  const c = config(), m = meta('m-example'), body = '## Body heading\n\n- [ ] Task';
  const text = mailboxText('coordinator', 'outboxes', [{ meta: m, body }]);
  const parsed = parseMailbox(text.replaceAll('\n', '\r\n'), c, 'outboxes/coordinator.md');
  assert.equal(parsed.length, 1);assert.equal(parsed[0].body, body);
  assert.equal(recordHash(m, body), recordHash(Object.fromEntries(Object.entries(m).reverse()), body+'\n'));
  assert.notEqual(recordHash(m, body), recordHash(m, body.replace('[ ]', '[x]')));
  assert.throws(() => parseMailbox(text, c, 'outboxes/researcher.md'), /sender/);
  assert.throws(() => parseMailbox(text.replace('"priority": "normal"', '"priority": "unknown"'), c), /priority/);
  assert.throws(() => parseMailbox(text.replace('<!-- /exchange -->', ''), c), /Unclosed/);
  assert.throws(() => parseMailbox(text+'unstructured text', c), /Unexpected/);
  assert.throws(() => validateConfig({ ...c, mailboxDirectory: '../escape' }), /Unsafe/);
  const f = await fixture();try {
    await writeFile(path.join(f.root, 'mailboxes/outboxes/coordinator.md'), text+serializeRecord(m, body));
    assert.match((await readStore(f.root, c)).errors.join(' '), /Duplicate/);
    assert.throws(() => execFileSync('node', [new URL('../src/cli.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), 'validate', '--root', f.root], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }), /Duplicate/);
  } finally { await f.dispose(); }
});
test('writes only the operator outbox, detects stale edits and protects Git staging', async () => {
  const f = await fixture();let app;
  try {
    app = await start(f.root);
    assert.equal((await fetch(app.base+'/api/state')).status, 403);
    assert.equal((await app.call('message', {}, { Origin: 'http://other.example' })).status, 403);
    await writeFile(path.join(f.root, 'unrelated.txt'), 'local work');
    const id = await send(app);let state = await app.state(), r = state.messages.find(r => r.meta.id === id);
    assert.equal(git(f.root, 'show', '--pretty=', '--name-only', 'HEAD'), 'mailboxes/outboxes/coordinator.md');
    assert.equal(await readFile(path.join(f.root, 'unrelated.txt'), 'utf8'), 'local work');
    assert.equal((await app.call('update', { id, sha256: r.sha256, line: 0, checked: true })).status, 200);
    assert.equal((await app.call('update', { id, sha256: r.sha256, status: 'done' })).status, 409);
    await run(['send','--root',f.root,'--from','researcher','--to','reviewer','--title','Peer request','--body-file',path.join(f.root,'unrelated.txt')],()=>{});
    git(f.root,'add','--','mailboxes/outboxes/researcher.md');git(f.root,'commit','-m','peer request');
    state=await app.state();const peer=state.messages.find(r=>r.meta.from==='researcher');
    assert.equal((await app.call('update',{id:peer.meta.id,sha256:peer.sha256,delete:true})).status,409);
    git(f.root,'add','unrelated.txt');
    const count=state.messages.length;
    assert.equal((await app.call('message',{to:'researcher',title:'blocked',text:'body',version:state.outboxVersion})).status,409);
    assert.equal((await app.state()).messages.length,count);assert.equal(git(f.root,'diff','--name-only','--cached'),'unrelated.txt');
  } finally { if(app)await app.stop();await f.dispose(); }
});
test('approval cleans only matching receipts and requests, preserves history and other outboxes', async () => {
  const f = await fixture();let app;
  try {
    app=await start(f.root);const id=await send(app);
    await receipt(f.root,f.temp,id);let state=await app.state(),candidate=state.candidates[0];assert.equal(candidate.eligible,true);
    assert.equal((await app.call('update',{id,sha256:candidate.request.sha256,text:'Changed instruction'})).status,200);
    state=await app.state();assert.equal(state.candidates[0].eligible,false);assert.match(state.candidates[0].reason,/changed/);
    assert.equal((await app.call('cleanup',{receiptIds:[candidate.receipt.meta.id],expected:{[candidate.receipt.meta.id]:candidate.request.sha256}})).status,409);
    await receipt(f.root,f.temp,id);state=await app.state();candidate=state.candidates.find(c=>c.eligible);
    const response=await app.call('cleanup',{receiptIds:[candidate.receipt.meta.id],expected:{[candidate.receipt.meta.id]:candidate.request.sha256}});
    assert.equal(response.status,200);state=await app.state();assert.equal(state.messages.some(r=>r.meta.id===id),false);
    assert.equal(state.candidates.length,1);assert.equal(state.candidates[0].reason,'Request no longer present');
    const paths=git(f.root,'show','--pretty=','--name-only','HEAD').split('\n').sort();assert.deepEqual(paths,['mailboxes/outboxes/coordinator.md','mailboxes/receipts/researcher.md']);
    const commits=(await (await app.call('history',{})).json()).commits;const close=commits.find(c=>c.title.startsWith('exchange: close'));
    const snapshot=await (await app.call('history',{commit:close.commit,file:'mailboxes/outboxes/coordinator.md',before:true})).json();assert.match(snapshot.text,/Changed instruction/);
    const stale=state.candidates[0].receipt;
    assert.equal((await app.call('receipt-dismiss',{id:stale.meta.id,sha256:stale.sha256})).status,200);
    assert.equal((await app.state()).candidates.length,0);
    const newId=await send(app,'Next request');assert.ok(newId);
  } finally {if(app)await app.stop();await f.dispose();}
});
test('blocked, wrong-sender, and edited-version receipts never qualify for cleanup', () => {
  const c=config(), request={meta:meta('m-request'),body:'Task',sha256:recordHash(meta('m-request'),'Task')};
  const base={...meta('m-receipt','researcher','coordinator'),kind:'receipt',status:'done',request_id:'m-request',request_sha256:request.sha256,outcome:'completed'};
  const check=m=>cleanupCandidates({messages:[request,{meta:m,body:'result'}]},c)[0];
  assert.equal(check(base).eligible,true);assert.equal(check({...base,outcome:'blocked'}).eligible,false);assert.equal(check({...base,from:'reviewer'}).eligible,false);assert.equal(check({...base,request_sha256:'a'.repeat(64)}).eligible,false);
});
test('publishes after restart, pulls remote receipts, and automatically cleans in a single commit', async () => {
  const f=await fixture();let app;
  try {
    const origin=path.join(f.temp,'origin.git'),peer=path.join(f.temp,'peer');git(f.temp,'init','--bare',origin);git(f.root,'remote','add','origin',origin);git(f.root,'push','-u','origin','HEAD');
    app=await start(f.root);const id=await send(app);await app.stop();app=await start(f.root);
    assert.equal((await app.synchronize()).state,'ok');assert.throws(()=>git(f.root,'config','--get','saga.pendingBranch'));
    git(f.temp,'clone',origin,peer);git(peer,'config','user.email','peer@example.com');git(peer,'config','user.name','Peer');
    await receipt(peer,f.temp,id);git(peer,'push');assert.equal((await app.synchronize()).state,'ok');
    let current=await app.state();assert.equal(current.candidates.filter(c=>c.eligible).length,1);assert.equal(current.messages.some(r=>r.meta.id===id),true);
    assert.equal((await app.call('settings',{cleanup:'automatic',version:current.configVersion})).status,200);
    assert.equal(await app.processReceipts(),1);assert.equal((await app.synchronize()).state,'ok');current=await app.state();assert.equal(current.messages.length,0);
    git(peer,'pull','--ff-only');assert.doesNotMatch(await readFile(path.join(peer,'mailboxes/outboxes/coordinator.md'),'utf8'),new RegExp(id));
    const paths=git(f.root,'show','--pretty=','--name-only','HEAD').split('\n').sort();assert.deepEqual(paths,['mailboxes/outboxes/coordinator.md','mailboxes/receipts/researcher.md']);
  } finally {if(app)await app.stop();await f.dispose();}
});
test('pending publication cannot follow a different branch', async () => {
  const f=await fixture();let app;
  try {app=await start(f.root);await send(app);git(f.root,'checkout','-b','other');const s=await app.synchronize();assert.equal(s.state,'error');assert.match(s.message,/Pending publication belongs/);}finally{if(app)await app.stop();await f.dispose();}
});
test('initializer creates reusable mailboxes and refuses to overwrite configuration', async () => {
  const temp=await mkdtemp(path.join(os.tmpdir(),'exchange-init-'));
  try {
    const args=['init','--root',temp,'--identity','alice','--participants','alice,bob','--title','Another workspace'];
    await run(args,()=>{});const config=await loadConfig(temp);assert.equal(config.identity,'alice');
    const store=await readStore(temp,config);assert.equal(store.errors.length,0);assert.equal(store.files.length,4);
    await assert.rejects(()=>run(args,()=>{}),/EEXIST/);
    await rm(path.join(temp,'mailboxes/outboxes'),{recursive:true,force:true});assert.match((await readStore(temp,config)).errors.join(' '),/missing/);
  } finally {await rm(temp,{recursive:true,force:true});}
});
test('a publication hold prevents indirect automatic pushes', async()=>{
  const f=await fixture();let app;
  try{app=await start(f.root);await send(app);git(f.root,'config','--local','dashboard.publicationHold','true');const s=await app.synchronize();assert.equal(s.state,'error');assert.match(s.message,/publication is paused/);assert.ok(git(f.root,'config','--get','saga.pendingBranch'));}finally{if(app)await app.stop();await f.dispose();}
});
test('UI script parses and serves an English interface', async () => {
  const f=await fixture();let app;
  try {app=await start(f.root);const html=await(await fetch(app.base)).text();new Script(html.split('<script>')[1].split('</script>')[0]);assert.match(html,/<html lang="en">/);assert.match(html,/Participant monitoring/);assert.doesNotMatch(html,/__TOKEN__/);}finally{if(app)await app.stop();await f.dispose();}
});
test('mailbox symlinks are rejected', {skip:process.platform==='win32'?'Windows symlink creation requires extra privileges':false}, async()=>{
  const f=await fixture();try{const link=path.join(f.root,'mailboxes/outboxes/coordinator.md');await rm(link);await symlink(path.join(f.root,'unrelated.txt'),link);assert.match((await readStore(f.root,config())).errors.join(' '),/Unknown owner|Symlinks/);}finally{await f.dispose();}
});
test('new workspaces opt in to Git automation and expose validated timing controls',()=>{
  const c=validateConfig({schema:1,title:'Independent',identity:'alice',participants:[{id:'alice',label:'Alice'},{id:'bob',label:'Bob'}],mailboxDirectory:'messages',cleanup:'approval'});
  assert.equal(c.refreshSeconds,60);assert.equal(c.syncSeconds,300);assert.equal(c.autoPull,false);assert.equal(c.autoPush,false);assert.equal(c.syncOnStart,false);assert.equal(c.syncAfterWrite,false);
  assert.equal(validateConfig({...c,refreshSeconds:0,syncSeconds:0}).refreshSeconds,0);
  assert.throws(()=>validateConfig({...c,refreshSeconds:5}),/refreshSeconds/);assert.throws(()=>validateConfig({...c,autoCommit:false,autoPush:true}),/Automatic push/);
  assert.throws(()=>validateConfig({...c,autoCommit:false,cleanup:'automatic'}),/Automatic cleanup/);assert.throws(()=>validateConfig({...c,timeZone:'invalid-zone'}),/timezone/);
});
test('settings update all preferences without hardcoded identities and support manual commits',async()=>{
  const f=await fixture();let app;
  try{
    app=await start(f.root);const initial=await app.state(),head=git(f.root,'rev-parse','HEAD');
    const settings={title:'Independent project',identity:'reviewer',refreshSeconds:120,syncSeconds:0,cleanupSeconds:600,autoCommit:false,autoPull:false,autoPush:false,syncAfterWrite:false,syncOnStart:false,timeZone:'Europe/Paris',gitRemote:'origin',pageSize:12,defaultExpanded:1,historyLimit:15,defaultKind:'question',defaultPriority:'high',defaultStatus:'waiting',showMonitoring:false,confirmCleanup:false,commitPrefix:'team'};
    assert.equal((await app.call('settings',{settings,version:initial.configVersion})).status,200);
    const current=await app.state();for(const [key,value]of Object.entries(settings))assert.equal(current.config[key],value);
    assert.equal(git(f.root,'rev-parse','HEAD'),head);assert.equal((await app.call('settings',{settings,version:initial.configVersion})).status,409);
    const res=await app.call('message',{to:'researcher',title:'Question',text:'A question',version:current.outboxVersion});assert.equal(res.status,200);
    const record=(await app.state()).messages[0];assert.equal(record.meta.from,'reviewer');assert.equal(record.meta.kind,'question');assert.equal(record.meta.priority,'high');assert.equal(record.meta.status,'waiting');assert.equal(git(f.root,'rev-parse','HEAD'),head);
    assert.equal((await app.synchronize()).state,'idle');
  }finally{if(app)await app.stop();await f.dispose();}
});
test('workspace selection is validated and initialization commits only its new files',async()=>{
  const f=await fixture(),g=await fixture();let app;
  try{
    app=await start(f.root);const response=await app.call('workspace',{root:g.root});assert.equal(response.status,200);assert.equal((await app.state()).workspaceRoot,await (await import('node:fs/promises')).realpath(g.root));
    const unrelated=path.join(g.root,'nested');await mkdir(unrelated);assert.equal((await app.call('workspace',{root:unrelated})).status,409);assert.equal((await app.state()).workspaceRoot,await (await import('node:fs/promises')).realpath(g.root));
    const empty=path.join(f.temp,'new-workspace');await mkdir(empty);git(empty,'init');git(empty,'config','user.name','Test');git(empty,'config','user.email','test@example.com');
    const setup={schema:1,title:'New workspace',identity:'alice',participants:[{id:'alice',label:'Alice'},{id:'bob',label:'Bob'}],mailboxDirectory:'communications',cleanup:'approval'};
    assert.equal((await app.call('workspace',{root:empty,initialize:true,config:setup})).status,200);
    const state=await app.state();assert.equal(state.config.identity,'alice');assert.equal(state.config.autoPush,false);assert.equal(state.errors.length,0);assert.match(git(empty,'log','-1','--oneline'),/initialize workspace/);
    assert.equal((await app.call('workspace',{root:empty,initialize:true,config:setup})).status,409);
  }finally{if(app)await app.stop();await f.dispose();await g.dispose();}
});
test('portable skill helpers are synchronized and installation never overwrites a skill',async()=>{
  const f=await fixture();
  try{
    for(const file of ['cli.mjs','protocol.mjs','preferences.mjs'])assert.equal(await readFile(new URL('../src/'+file,import.meta.url),'utf8'),await readFile(new URL('../skills/saga-mailbox/scripts/'+file,import.meta.url),'utf8'));
    assert.equal(await readFile(new URL('../docs/PROTOCOL.md',import.meta.url),'utf8'),await readFile(new URL('../skills/saga-mailbox/references/PROTOCOL.md',import.meta.url),'utf8'));
    await run(['install-skill','--root',f.root,'--destination','skills/saga-mailbox'],()=>{});await assert.rejects(()=>run(['install-skill','--root',f.root,'--destination','skills/saga-mailbox'],()=>{}),/already exists/);
    const output=execFileSync('node',[path.join(f.root,'skills/saga-mailbox/scripts/cli.mjs'),'validate','--root',f.root],{encoding:'utf8',windowsHide:true});assert.match(output,/Valid:/);
  }finally{await f.dispose();}
});

test('Git indicators count edits and manual push publishes commits made outside SAGA',async()=>{
 const f=await fixture();let app;try{
 const remote=path.join(f.temp,'remote.git');git(f.temp,'init','--bare',remote);git(f.root,'remote','add','origin',remote);git(f.root,'push','-u','origin','HEAD');app=await start(f.root);
 assert.equal((await app.state()).git.ahead,0);
 await writeFile(path.join(f.root,'unrelated.txt'),'changed');assert.equal((await app.state()).git.changedFiles,1);
 git(f.root,'add','unrelated.txt');assert.equal((await app.state()).git.stagedFiles,1);git(f.root,'commit','-m','external change');
 assert.equal((await app.state()).git.ahead,1);assert.equal((await app.synchronize('push')).state,'ok');assert.equal((await app.state()).git.ahead,0);
 }finally{if(app)await app.stop();await f.dispose();}
});

test('branch inbox differences and safe switching preserve local work',async()=>{
 const f=await fixture();let app;try{
 const original=git(f.root,'branch','--show-current');git(f.root,'checkout','-b','incoming');
 const record={meta:meta('m-other-branch','researcher','coordinator'),body:'New incoming request on this branch.'};
 await writeFile(path.join(f.root,'mailboxes/outboxes/researcher.md'),mailboxText('researcher','outboxes',[record]));git(f.root,'add','.');git(f.root,'commit','-m','branch message');git(f.root,'checkout',original);app=await start(f.root);
 assert.equal((await app.state()).branches.find(b=>b.name==='incoming').newMessages,1);
 await writeFile(path.join(f.root,'unrelated.txt'),'unfinished');assert.equal((await app.call('branch',{ref:'refs/heads/incoming'})).status,409);assert.equal(git(f.root,'branch','--show-current'),original);git(f.root,'restore','unrelated.txt');
 assert.equal((await app.call('branch',{ref:'refs/heads/missing'})).status,409);
 git(f.root,'config','saga.pendingBranch',original);assert.equal((await app.call('branch',{ref:'refs/heads/incoming'})).status,409);git(f.root,'config','--unset','saga.pendingBranch');
 assert.equal((await app.call('branch',{ref:'refs/heads/incoming'})).status,200);assert.equal((await app.state()).messages[0].meta.id,'m-other-branch');
 const favicon=await fetch(app.base+'/favicon.svg');assert.equal(favicon.status,200);assert.match(favicon.headers.get('content-type'),/svg/);
 }finally{if(app)await app.stop();await f.dispose();}
});

test('already published commits clear stale intent despite a publication hold',async()=>{
 const f=await fixture();let app;try{
 const remote=path.join(f.temp,'remote.git');git(f.temp,'init','--bare',remote);git(f.root,'remote','add','origin',remote);git(f.root,'push','-u','origin','HEAD');
 git(f.root,'config','dashboard.publicationHold','true');git(f.root,'config','saga.pendingBranch',git(f.root,'branch','--show-current'));app=await start(f.root);
 assert.equal((await app.synchronize()).state,'ok');assert.throws(()=>git(f.root,'config','--get','saga.pendingBranch'));assert.equal(git(f.root,'config','--get','dashboard.publicationHold'),'true');
 }finally{if(app)await app.stop();await f.dispose();}
});

test('automatic branch fetch discovers remote branches without a list or changing local edits',async()=>{
 const f=await fixture();let app;try{
 const c={...config(),autoPull:false,autoPush:false,discoverBranches:true,autoFetchBranches:true,branchFetchMinutes:3};await writeFile(path.join(f.root,'exchange.config.json'),JSON.stringify(c));git(f.root,'add','.');git(f.root,'commit','-m','discovery settings');
 const branch=git(f.root,'branch','--show-current'),remote=path.join(f.temp,'remote.git'),peer=path.join(f.temp,'peer');git(f.temp,'init','--bare',remote);git(f.root,'remote','add','origin',remote);git(f.root,'push','-u','origin','HEAD');git(f.temp,'clone',remote,peer);git(peer,'config','user.name','Test');git(peer,'config','user.email','test@example.com');git(peer,'checkout','-b','new-team');
 await writeFile(path.join(peer,'mailboxes/outboxes/researcher.md'),mailboxText('researcher','outboxes',[{meta:meta('m-discovered','researcher','coordinator'),body:'Discovered incoming report.'}]));git(peer,'add','.');git(peer,'commit','-m','incoming message');git(peer,'push','origin','new-team');
 git(f.root,'config','remote.origin.fetch','+refs/heads/'+branch+':refs/remotes/origin/'+branch);await writeFile(path.join(f.root,'unrelated.txt'),'unfinished local work');
 app=await createDashboard(f.root);await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const state=await(await fetch('http://127.0.0.1:'+app.server.address().port+'/api/state',{headers:{'X-Dashboard-Token':app.token}})).json();
 assert.equal(state.branch,branch);assert.equal(await readFile(path.join(f.root,'unrelated.txt'),'utf8'),'unfinished local work');assert.equal(state.branches.find(b=>b.ref==='refs/remotes/origin/new-team').newMessages,1);assert.ok(state.branchRefresh.last);git(f.root,'config','remote.origin.fetch','+refs/heads/*:refs/remotes/origin/*');git(f.root,'branch','--track','new-team','origin/new-team');git(peer,'push','origin','--delete','new-team');await app.fetchBranchUpdates();const after=await(await fetch('http://127.0.0.1:'+app.server.address().port+'/api/state',{headers:{'X-Dashboard-Token':app.token}})).json();assert.equal(after.branches.some(b=>b.name==='new-team'),false);assert.equal(git(f.root,'show-ref','--verify','refs/heads/new-team').includes('refs/heads/new-team'),true);
 assert.throws(()=>validateConfig({...c,branchFetchMinutes:0}),/branchFetchMinutes/);
 }finally{if(app)await new Promise(resolve=>app.server.close(resolve));await f.dispose();}
});

test('sync errors reach the client and confirmed automatic push releases the hold',async()=>{
 const f=await fixture();let app;try{
 const remote=path.join(f.temp,'remote.git');git(f.temp,'init','--bare',remote);git(f.root,'remote','add','origin',remote);git(f.root,'push','-u','origin','HEAD');app=await start(f.root);await send(app);git(f.root,'config','dashboard.publicationHold','true');
 const failed=await app.call('sync',{});assert.equal(failed.status,409);assert.match((await failed.json()).error,/publication is paused/);
 let state=await app.state();assert.equal((await app.call('settings',{version:state.configVersion,settings:{autoPush:true},releaseHold:true})).status,200);assert.throws(()=>git(f.root,'config','--get','dashboard.publicationHold'));
 assert.equal((await app.call('sync',{})).status,200);assert.equal((await app.state()).git.ahead,0);
 }finally{if(app)await app.stop();await f.dispose();}
});

test('repository file previews authenticate and preserve Git state', async () => {
 const f=await fixture();let app;
 try {
  await mkdir(path.join(f.root,'docs'));
  await writeFile(path.join(f.root,'docs','Résumé notes.md'),'# Notes');const pdf=Buffer.from('%PDF-1.4');await writeFile(path.join(f.root,'docs','study.pdf'),pdf);await writeFile(path.join(f.root,'docs','draft.md'),'Untracked');
  git(f.root,'add','docs/Résumé notes.md','docs/study.pdf');git(f.root,'commit','-m','documents');
  const before=git(f.root,'status','--porcelain'),head=git(f.root,'rev-parse','HEAD');app=await start(f.root);
  const response=await app.call('file',{path:'docs/Résumé notes.md'});assert.equal(response.status,200);assert.equal((await response.json()).text,'# Notes');
  const file=await(await app.call('file',{path:'docs/study.pdf'})).json(),download=await fetch(app.base+file.url);assert.equal(download.headers.get('content-type'),'application/pdf');assert.deepEqual(Buffer.from(await download.arrayBuffer()),pdf);
  for(const target of ['../escape.md','.git/config','docs/draft.md','unrelated.txt','C:/secret.md','docs/../unrelated.md'])assert.equal((await app.call('file',{path:target})).status,409,target);
  assert.equal((await app.call('file',{path:'docs/Résumé notes.md',branch:'other'})).status,409);
  assert.equal((await app.call('file',{path:'docs/Résumé notes.md'},{'X-Dashboard-Token':''})).status,403);assert.equal((await fetch(app.base+'/files/pdf/invalid')).status,404);
  assert.equal(git(f.root,'rev-parse','HEAD'),head);assert.equal(git(f.root,'status','--porcelain'),before);
 }finally{if(app)await app.stop();await f.dispose();}
});

test('optional session references survive CLI writes, edits and receipts and affect hashes', async () => {
 const f=await fixture();let app;
 try {
  const body=path.join(f.temp,'report.md');await writeFile(body,'CSV export preserves formulas. Checked a sample export. Date formatting remains unchanged.');
  await run(['send','--root',f.root,'--from','researcher','--to','coordinator','--kind','report','--session','163h','--title','CSV export preserves formulas; date formatting remains unchanged','--body-file',body],()=>{});
  const store=await readStore(f.root,await loadConfig(f.root)),report=store.messages[0];assert.equal(report.meta.session,'163h');assert.notEqual(recordHash(report.meta,report.body),recordHash({...report.meta,session:'164'},report.body));
  for(const session of ['190','190a','190b','190z','190aa','191'])assert.doesNotThrow(()=>validateRecord({...report.meta,session},report.body,config()));
  const noSession={...report.meta};delete noSession.session;assert.doesNotThrow(()=>validateRecord(noSession,report.body,config()));
  for(const session of ['',42,null,'run with spaces','x'.repeat(65),'0190','190A','190.1','190-a','0'])assert.throws(()=>validateRecord({...report.meta,session},report.body,config()),/session/);
  assert.throws(()=>validateRecord({...report.meta,other:'unknown'},report.body,config()),/Unknown/);
  await writeFile(path.join(f.root,'exchange.config.json'),JSON.stringify({...config(),identity:'researcher'}));git(f.root,'add','.');git(f.root,'commit','-m','report');app=await start(f.root);
  assert.equal((await app.call('update',{id:report.meta.id,sha256:report.sha256,text:'CSV formulas were verified; dates remain unchanged.'})).status,200);
  assert.equal((await app.state()).messages.find(r=>r.meta.id===report.meta.id).meta.session,'163h');
  await run(['receipt',report.meta.id,'--root',f.root,'--from','coordinator','--session','7','--body-file',body],()=>{});
  const updated=await readStore(f.root,await loadConfig(f.root));assert.equal(updated.errors.length,0);assert.equal(updated.messages.find(r=>r.meta.kind==='receipt').meta.session,'7');
 }finally{if(app)await app.stop();await f.dispose();}
});

test('participant directory reads current responsibilities independently of mailbox validity', async () => {
 const f=await fixture();let app;
 try{
  const c=config();c.participants.find(p=>p.id==='reviewer').role='Reviews correctness and owns independent verification.';c.participants.find(p=>p.id==='reviewer').reportTo='coordinator';
  await writeFile(path.join(f.root,'exchange.config.json'),JSON.stringify(c));git(f.root,'add','.');git(f.root,'commit','-m','directory');
  let output;await run(['participants','--root',f.root],value=>output=JSON.parse(value));assert.equal(output.length,3);assert.equal(output.find(p=>p.id==='reviewer').reportTo,'coordinator');assert.equal(output.find(p=>p.id==='researcher').role,null);
  await writeFile(path.join(f.root,'mailboxes/outboxes/researcher.md'),'Malformed mailbox');
  await run(['participants','--root',f.root,'--id','reviewer'],value=>output=JSON.parse(value));assert.equal(output.length,1);assert.equal(output[0].role,c.participants[2].role);
  await assert.rejects(()=>run(['participants','--root',f.root,'--id','missing'],()=>{}),/Unknown/);
  for(const patch of [{role:''},{role:3},{role:'x'.repeat(1001)},{reportTo:'missing'},{reportTo:'reviewer'}]){const invalid=structuredClone(c);Object.assign(invalid.participants[2],patch);assert.throws(()=>validateConfig(invalid),/role|reportTo/);}
  await writeFile(path.join(f.root,'mailboxes/outboxes/researcher.md'),mailboxText('researcher','outboxes',[]));app=await start(f.root);
  const state=await app.state(),updated=structuredClone(c.participants);updated[2].role='Reviews fixes and checks regressions.';
  const response=await app.call('settings',{version:state.configVersion,settings:{participants:updated}});assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
  await run(['participants','--root',f.root,'--id','reviewer'],value=>output=JSON.parse(value));assert.equal(output[0].role,updated[2].role);assert.equal(output[0].reportTo,'coordinator');
 }finally{if(app)await app.stop();await f.dispose();}
});

test('automatic push publishes the enabling settings commit and later messages despite disabled after-write sync', async () => {
 const f=await fixture();let app;
 try{
  const c={...config(),autoPush:false,autoPull:false,syncAfterWrite:false,syncSeconds:0};await writeFile(path.join(f.root,'exchange.config.json'),JSON.stringify(c));git(f.root,'add','.');git(f.root,'commit','-m','manual settings');
  const remote=path.join(f.temp,'remote.git');git(f.temp,'init','--bare',remote);git(f.root,'remote','add','origin',remote);git(f.root,'push','-u','origin','HEAD');
  app=await createDashboard(f.root);await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
  const call=async(route,data)=>{const response=await fetch(base+'/api/'+route,{method:data?'POST':'GET',headers:{'X-Dashboard-Token':app.token,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});assert.equal(response.status,200);return response.json();};
  let state=await call('state');const saved=await call('settings',{version:state.configVersion,settings:{autoPush:true}});assert.equal(saved.sync.state,'ok');assert.equal(git(remote,'rev-parse','HEAD'),git(f.root,'rev-parse','HEAD'));
  state=await call('state');const sent=await call('message',{to:'researcher',title:'Review export formulas',text:'Check a sample export and report the observed result.',version:state.outboxVersion});assert.ok(sent.id);assert.equal(sent.sync.state,'ok');assert.equal(git(remote,'rev-parse','HEAD'),git(f.root,'rev-parse','HEAD'));assert.equal((await call('state')).git.ahead,0);
  git(f.root,'remote','set-url','origin',path.join(f.temp,'missing-remote'));state=await call('state');const failed=await call('message',{to:'researcher',title:'Check date values',text:'Compare exported dates with the source.',version:state.outboxVersion});assert.ok(failed.id);assert.equal(failed.sync.state,'error');assert.ok((await call('state')).messages.some(r=>r.meta.id===failed.id));
 }finally{if(app)await new Promise(resolve=>app.server.close(resolve));await f.dispose();}
});

test('background message saves acknowledge persistence before queued synchronization errors',async()=>{const f=await fixture();let app;try{const c={...config(),autoPull:false,autoPush:true,syncOnStart:false,syncSeconds:0,autoFetchBranches:false,discoverBranches:false};await writeFile(path.join(f.root,'exchange.config.json'),JSON.stringify(c));git(f.root,'add','.');git(f.root,'commit','-m','settings');app=await createDashboard(f.root);await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port,headers={'X-Dashboard-Token':app.token,'Content-Type':'application/json'};const state=await fetch(base+'/api/state',{headers}).then(r=>r.json());const response=await fetch(base+'/api/message',{method:'POST',headers,body:JSON.stringify({to:'researcher',title:'Saved before sync',text:'Keep this message even if publication fails.',version:state.outboxVersion,background:true})});assert.equal(response.status,200);const result=await response.json();assert.ok(result.id);assert.equal(result.sync.state,'pending');await app.synchronize();const after=await fetch(base+'/api/state',{headers}).then(r=>r.json());assert.ok(after.messages.some(r=>r.meta.id===result.id));assert.equal(after.sync.state,'error');}finally{if(app)await new Promise(r=>app.server.close(r));await f.dispose();}});
test('first run without a usable workspace returns guided setup state instead of failing',async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'exchange-onboarding-'));let app;
  try{
    app=await start(path.join(temp,'moved-away'));let state=await app.state();
    assert.equal(state.setupRequired,true);assert.match(state.problem,/does not exist on this computer/);
    const sync=await app.call('sync',{});assert.equal(sync.status,409);assert.match((await sync.json()).error,/exchange\.config\.json is missing/);
    const repo=path.join(temp,'repo');await mkdir(repo);git(repo,'init');git(repo,'config','user.name','Test');git(repo,'config','user.email','test@example.com');
    await writeFile(path.join(repo,'exchange.config.json'),'');
    assert.equal((await app.call('workspace',{root:repo})).status,409);
    let inspection=await (await app.call('inspect',{root:repo})).json();assert.equal(inspection.workspace,'empty');assert.match(inspection.problem,/is empty/);
    const setup={schema:1,title:'Recovered',identity:'alice',participants:[{id:'alice',label:'Alice'},{id:'bob',label:'Bob',reportTo:'alice'}],mailboxDirectory:'mailboxes',cleanup:'approval'};
    assert.equal((await app.call('workspace',{root:repo,initialize:true,config:setup})).status,200);
    state=await app.state();assert.equal(state.setupRequired,undefined);assert.equal(state.config.title,'Recovered');assert.equal(git(repo,'status','--porcelain'),'');
    await writeFile(path.join(repo,'exchange.config.json'),'{ broken');state=await app.state();assert.equal(state.setupRequired,true);assert.match(state.problem,/not valid JSON/);
    await writeFile(path.join(repo,'exchange.config.json'),'﻿'+JSON.stringify(setup));state=await app.state();assert.equal(state.config.title,'Recovered');
    assert.equal((await app.call('inspect',{root:'relative/path'})).status,409);
    inspection=await (await app.call('inspect',{root:path.join(repo,'mailboxes')})).json();assert.equal(inspection.isRepositoryRoot,false);assert.equal(inspection.repository,await (await import('node:fs/promises')).realpath(repo));
    inspection=await (await app.call('inspect',{root:path.join(temp,'new')})).json();assert.equal(inspection.exists,false);assert.equal(inspection.gitInstalled,true);
  }finally{if(app)await app.stop();await rm(temp,{recursive:true,force:true});}
});
test('onboarding clones or creates repositories and records a local Git identity',async()=>{
  const f=await fixture();let app;
  try{
    app=await start(f.root);const remote=path.join(f.temp,'remote.git');execFileSync('git',['clone','-q','--bare',f.root,remote]);
    const cloned=path.join(f.temp,'computer','team-docs');let response=await app.call('prepare',{action:'clone',root:cloned,url:remote});assert.equal(response.status,200);
    let inspection=await response.json();assert.equal(inspection.workspace,'valid');assert.equal(inspection.title,'Reusable workspace');assert.deepEqual(inspection.remotes,['origin']);
    assert.equal((await app.call('prepare',{action:'clone',root:cloned,url:remote})).status,409);
    assert.equal((await app.call('prepare',{action:'clone',root:path.join(f.temp,'x'),url:'--upload-pack=touch'})).status,409);
    assert.equal((await app.call('prepare',{action:'create',root:path.join(process.cwd(),'.saga','inside')})).status,409);
    const created=path.join(f.temp,'fresh');response=await app.call('prepare',{action:'create',root:created});assert.equal(response.status,200);
    inspection=await response.json();assert.equal(inspection.isRepositoryRoot,true);assert.equal(inspection.workspace,'missing');
    assert.equal((await app.call('prepare',{action:'create',root:created})).status,409);
    const setup={schema:1,title:'Fresh',identity:'me',participants:[{id:'me',label:'Me'},{id:'agent',label:'Agent'}],mailboxDirectory:'mailboxes',cleanup:'approval'};
    assert.equal((await app.call('workspace',{root:created,initialize:true,config:setup,gitIdentity:{name:'New Computer',email:'not-an-email'}})).status,409);
    assert.equal((await app.call('workspace',{root:created,initialize:true,config:setup,gitIdentity:{name:'New Computer',email:'new@example.com'}})).status,200);
    assert.equal(git(created,'config','--local','user.email'),'new@example.com');assert.equal(git(created,'log','-1','--format=%an'),'New Computer');
  }finally{if(app)await app.stop();await f.dispose();}
});
test('folder browser lists subfolders and marks repositories and workspaces',async()=>{
  const f=await fixture();let app;
  try{
    app=await start(f.root);await mkdir(path.join(f.temp,'plain'));await mkdir(path.join(f.temp,'.hidden'));
    const response=await app.call('folders',{path:f.temp});assert.equal(response.status,200);const listing=await response.json();
    const real=await (await import('node:fs/promises')).realpath(f.temp);assert.equal(listing.path,real);assert.equal(listing.parent,path.dirname(real));
    assert.deepEqual(listing.folders.map(x=>[x.name,x.git,x.workspace]),[['plain',false,false],['root',true,true]]);
    assert.ok(listing.shortcuts.some(s=>s.label==='Home'));
    const missing=await (await app.call('folders',{path:path.join(f.temp,'not-yet','deeper')})).json();assert.equal(missing.path,real);
    assert.equal((await app.call('folders',{path:'relative'})).status,409);
  }finally{if(app)await app.stop();await f.dispose();}
});
test('setup discovers participants from Git history and existing mailboxes and suggests an identity',async()=>{
  const f=await fixture(),g=await fixture();let app;
  try{
    app=await start(f.root);
    // An emptied configuration is recovered from the last valid committed version.
    await writeFile(path.join(f.root,'exchange.config.json'),'');git(f.root,'commit','-qam','emptied by mistake');
    let x=await (await app.call('inspect',{root:f.root})).json();
    assert.equal(x.workspace,'empty');assert.equal(x.discovered.source,'history');assert.equal(x.discovered.suggestedIdentity,'coordinator');
    assert.deepEqual(x.discovered.participants.map(p=>p.id).sort(),['coordinator','researcher','reviewer']);assert.equal(x.discovered.settings.commitPrefix,'exchange');
    // Without any configuration history, participants come from mailbox files and message metadata.
    const report={meta:{...meta('m-report','researcher','coordinator'),kind:'report'},body:'Done.'},question={meta:meta('m-question','reviewer','researcher'),body:'Which source?'};
    await writeFile(path.join(g.root,'mailboxes','outboxes','researcher.md'),mailboxText('researcher','outboxes',[report]));
    await writeFile(path.join(g.root,'mailboxes','outboxes','reviewer.md'),mailboxText('reviewer','outboxes',[question]));
    await rm(path.join(g.root,'.git'),{recursive:true,force:true});await rm(path.join(g.root,'exchange.config.json'));
    git(g.root,'init','-q');git(g.root,'config','user.email','test@example.com');git(g.root,'config','user.name','Test');git(g.root,'add','.');git(g.root,'commit','-qm','mailboxes without configuration');
    x=await (await app.call('inspect',{root:g.root})).json();
    assert.equal(x.workspace,'missing');assert.equal(x.discovered.source,'mailboxes');assert.equal(x.discovered.mailboxDirectory,'mailboxes');
    assert.equal(x.discovered.suggestedIdentity,'coordinator');assert.equal(x.discovered.participants.find(p=>p.id==='researcher').label,'Researcher');
    const participants=x.discovered.participants.map(p=>({id:p.id,label:p.label}));
    const partial={schema:1,title:'Recovered',identity:'coordinator',participants:participants.filter(p=>p.id!=='reviewer'),mailboxDirectory:'mailboxes',cleanup:'approval'};
    const refused=await app.call('workspace',{root:g.root,initialize:true,config:partial});assert.equal(refused.status,409);assert.match((await refused.json()).error,/Existing mailboxes do not match/);
    assert.equal((await app.call('workspace',{root:g.root,initialize:true,config:{...partial,participants}})).status,200);
    let state=await app.state();assert.equal(state.errors.length,0);assert.deepEqual(state.messages.map(m=>m.meta.id).sort(),['m-question','m-report']);
    // Opening an existing workspace can switch the operating identity.
    assert.equal((await app.call('workspace',{root:g.root,identity:'nobody'})).status,409);
    assert.equal((await app.call('workspace',{root:g.root,identity:'reviewer'})).status,200);
    state=await app.state();assert.equal(state.config.identity,'reviewer');assert.equal(git(g.root,'status','--porcelain'),'');
  }finally{if(app)await app.stop();await f.dispose();await g.dispose();}
});
test('setup discovers participants from earlier channel files and hidden or deep mailbox folders',async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'exchange-discovery-'));let app;
  const repo=async(name)=>{const root=path.join(temp,name);await mkdir(root);git(root,'init','-q');return root;};
  try{
    const legacy=await repo('legacy');await mkdir(path.join(legacy,'docs','exchanges'),{recursive:true});
    for(const name of ['Alice-to-Bob.md','Bob-to-Alice.md','Carol-to-Alice.md','Bob-to-Carol-2026-09-01.md'])await writeFile(path.join(legacy,'docs','exchanges',name),'## 2026-09-01 Notes\n\nText.');
    app=await start(legacy);let x=await (await app.call('inspect',{root:legacy})).json();
    assert.equal(x.discovered.source,'channels');assert.deepEqual(x.discovered.participants.map(p=>p.id).sort(),['alice','bob','carol']);
    assert.equal(x.discovered.participants.find(p=>p.id==='alice').label,'Alice');assert.equal(x.discovered.suggestedIdentity,'alice');
    const hidden=await repo('hidden');const box=path.join(hidden,'.team','comms','current','box');
    for(const category of ['outboxes','receipts'])await mkdir(path.join(box,category),{recursive:true});
    await writeFile(path.join(box,'outboxes','writer.md'),mailboxText('writer','outboxes',[{meta:{...meta('m-hidden','writer','lead'),kind:'report'},body:'Done.'}]));
    x=await (await app.call('inspect',{root:hidden})).json();
    assert.equal(x.discovered.source,'mailboxes');assert.equal(x.discovered.mailboxDirectory,'.team/comms/current/box');assert.equal(x.discovered.suggestedIdentity,'lead');
    const empty=await repo('empty');x=await (await app.call('inspect',{root:empty})).json();
    assert.deepEqual(x.discovered.participants,[]);assert.equal(x.discovered.searched.history,false);assert.deepEqual(x.discovered.searched.mailboxFolders,[]);
  }finally{if(app)await app.stop();await rm(temp,{recursive:true,force:true});}
});
test('writes catch up with the remote first and divergence is resolved only by an explicit rebase',async()=>{
  const f=await fixture();let app;
  try{
    const remote=path.join(f.temp,'remote.git'),agent=path.join(f.temp,'agent'),branch=git(f.root,'branch','--show-current');
    const c={...config(),syncSeconds:0,discoverBranches:false,autoFetchBranches:false};await writeFile(path.join(f.root,'exchange.config.json'),JSON.stringify(c,null,2)+'\n');git(f.root,'commit','-qam','sync settings');
    git(f.temp,'clone','-q','--bare',f.root,remote);git(f.root,'remote','add','origin',remote);git(f.root,'fetch','-q','origin');
    git(f.temp,'clone','-q',remote,agent);git(agent,'config','user.email','agent@example.com');git(agent,'config','user.name','Agent');
    const agentReport=async id=>{const file=path.join(agent,'mailboxes','outboxes','researcher.md');git(agent,'pull','-q','--ff-only');const records=parseMailbox(await readFile(file,'utf8'),c,'outboxes/researcher.md');
      await writeFile(file,mailboxText('researcher','outboxes',[{meta:{...meta(id,'researcher','coordinator'),kind:'report'},body:'Report.'},...records]));git(agent,'commit','-qam','agent report '+id);git(agent,'push','-q','origin','HEAD:'+branch);};
    app=await createDashboard(f.root);await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${app.server.address().port}`,call=(route,data)=>fetch(base+'/api/'+route,{method:data===undefined?'GET':'POST',headers:{'X-Dashboard-Token':app.token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
    let state=await (await call('state')).json();await agentReport('m-agent-1');
    // The agent pushed after the dashboard loaded; the send still publishes without a merge.
    const sent=await (await call('message',{to:'researcher',title:'Follow up',text:'Next step.',version:state.outboxVersion})).json();
    assert.equal(sent.sync.state,'ok',sent.sync.message);assert.equal(git(remote,'rev-parse',branch),git(f.root,'rev-parse','HEAD'));
    assert.equal(git(f.root,'rev-list','--merges','--count','HEAD'),'0');assert.match(git(f.root,'log','--format=%s','-2'),/send m-[\s\S]*agent report m-agent-1/);
    // A local commit made while the agent pushes diverges: synchronization stops and explains.
    await writeFile(path.join(f.root,'unrelated.txt'),'local');git(f.root,'commit','-qam','local edit');await agentReport('m-agent-2');
    let s=await app.synchronize();assert.equal(s.state,'error');assert.match(s.message,/diverged: 1 local commit/);assert.deepEqual(s.diverged,{ahead:1,behind:1});
    s=await (await call('sync',{operation:'rebase'})).json();assert.equal(s.state,'ok',s.message);
    assert.equal(git(remote,'rev-parse',branch),git(f.root,'rev-parse','HEAD'));assert.equal(git(f.root,'rev-list','--merges','--count','HEAD'),'0');assert.equal(git(f.root,'log','-1','--format=%s'),'local edit');
  }finally{if(app)await new Promise(resolve=>app.server.close(resolve));await f.dispose();}
});
test('setup detects an outdated folder and fast-forwards it on request',async()=>{
  const f=await fixture();let app;
  try{
    const remote=path.join(f.temp,'remote.git'),laptop=path.join(f.temp,'laptop'),source=path.join(f.temp,'source');
    await mkdir(source);git(source,'init','-q');git(source,'config','user.email','t@example.com');git(source,'config','user.name','T');
    await writeFile(path.join(source,'notes.md'),'# Notes\n');git(source,'add','.');git(source,'commit','-qm','before SAGA');
    git(f.temp,'clone','-q','--bare',source,remote);git(source,'remote','add','origin',remote);git(source,'fetch','-q','origin');const branch=git(source,'branch','--show-current');git(source,'branch','-q','-u','origin/'+branch);
    git(f.temp,'clone','-q',remote,laptop);git(laptop,'config','user.email','t@example.com');git(laptop,'config','user.name','T');
    // The workspace is created elsewhere after this computer last pulled.
    await writeFile(path.join(source,'exchange.config.json'),JSON.stringify(config(),null,2));
    for(const category of ['outboxes','receipts']){await mkdir(path.join(source,'mailboxes',category),{recursive:true});for(const p of config().participants)await writeFile(path.join(source,'mailboxes',category,p.id+'.md'),mailboxText(p.id,category,[]));}
    git(source,'add','.');git(source,'commit','-qm','create workspace');git(source,'push','-q');
    app=await start(f.root);let x=await (await app.call('inspect',{root:laptop})).json();
    assert.equal(x.workspace,'missing');assert.deepEqual([x.remoteStatus.behind,x.remoteStatus.ahead,x.remoteStatus.workspace],[1,0,true]);
    x=await (await app.call('prepare',{action:'pull',root:laptop})).json();assert.equal(x.workspace,'valid');assert.equal(x.remoteStatus.behind,0);
    assert.equal(git(laptop,'rev-list','--merges','--count','HEAD'),'0');
    // Local commits on both sides are never merged automatically.
    await writeFile(path.join(source,'notes.md'),'# Notes\n\nRemote.\n');git(source,'commit','-qam','remote edit');git(source,'push','-q');
    await writeFile(path.join(laptop,'local.md'),'local');git(laptop,'add','.');git(laptop,'commit','-qm','local edit');
    const refused=await app.call('prepare',{action:'pull',root:laptop});assert.equal(refused.status,409);assert.match((await refused.json()).error,/1 local commit/);
  }finally{if(app)await app.stop();await f.dispose();}
});
