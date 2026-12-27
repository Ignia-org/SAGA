import http from 'node:http';
import { readRepositoryFile } from './files.mjs';
import { readFile, writeFile, realpath, mkdir, stat, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { defaults } from './preferences.mjs';
import { CONFIG_FILE, parseConfigText, slug, hash, loadConfig, validateConfig, safePath, readStore, cleanupCandidates, mailboxText, parseMailbox, recordHash, validateRecord } from './protocol.mjs';

const exec = promisify(execFile), here = path.dirname(fileURLToPath(import.meta.url)), appRoot = path.resolve(here, '..');
const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
const samePath = (a, b) => caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
const insidePath = (child, parent) => { const relative = path.relative(caseInsensitive ? parent.toLowerCase() : parent, caseInsensitive ? child.toLowerCase() : child); return !relative.startsWith('..') && !path.isAbsolute(relative); };
const gitIn = (cwd, args, timeout = 30000) => exec('git', args, { cwd, timeout, maxBuffer: 8e6, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).then(r => r.stdout.trim());
const identityMissing = /tell me who you are|unable to auto-detect email|empty ident|user\.email/i;
const identityHelp = 'Git does not know your name and email on this computer. Enter them in SAGA setup, or run git config --global user.name "Your Name" and git config --global user.email "you@example.com".';
export function expandPath(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Enter a folder path.');
  let value = input.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  if (value === '~' || /^~[\\/]/.test(value)) value = path.join(os.homedir(), value.slice(1));
  if (!path.isAbsolute(value)) throw new Error('Enter an absolute path, for example ' + (process.platform === 'win32' ? 'C:\\Users\\you\\team-docs' : '/home/you/team-docs') + '.');
  return path.resolve(value);
}
export const version = hash;
export async function createDashboard(root, options = {}) {
  root = await realpath(root).catch(() => path.resolve(root));
  const appReal = await realpath(appRoot).catch(() => appRoot);
  const token = randomBytes(24).toString('hex'); let queue = Promise.resolve();
  const pdfTickets = new Map();
  const sync = { state: 'idle', message: 'Ready', last: null, diverged: null };
  const git = (...args) => exec('git', args, { cwd: root, timeout: 30000, maxBuffer: 8e6, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).then(r => r.stdout.trim());
  const locked = fn => { const job = queue.then(() => fn()); queue = job.catch(() => {}); return job; };
  const read = async relative => readFile(await safePath(root, relative), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  async function pendingBranch() { return git('config', '--local', '--get', 'saga.pendingBranch').catch(() => git('config', '--local', '--get', 'dashboard.pendingBranch').catch(() => '')); }
  async function publicationHeld() { return (await git('config', '--local', '--get', 'saga.publicationHold').catch(() => '') === 'true') || (await git('config', '--local', '--get', 'dashboard.publicationHold').catch(() => '') === 'true'); }
  async function checkBranch(config) { const branch = await git('branch', '--show-current'); if (!branch) throw new Error('Checkout a branch first.'); if (config.expectedBranch && config.expectedBranch !== branch) throw new Error('Expected branch ' + config.expectedBranch + ', currently on ' + branch); return branch; }
  async function persist(changes, message, policy = null) {
    if (!changes.length) return;
    const config = policy || await loadConfig(root);
    if (config.autoCommit && await git('diff', '--name-only', '--cached')) throw new Error('Git has staged changes. Finish that commit before continuing.');
    const branch = await checkBranch(config);
    const pending = await pendingBranch(); if (pending && pending !== branch) throw new Error(`Pending publication belongs to branch ${pending}. Switch back before writing.`);
    for (const change of changes) {
      if (config.autoCommit && change.old?.trim() !== '' && await git('status', '--porcelain', '--', change.relative)) throw new Error(`${change.relative} has uncommitted edits. Commit them first.`);
      if (await read(change.relative) !== change.old) throw new Error('A file changed during this action. Refresh and try again.');
    }
    if (config.autoCommit) await git('config', '--local', 'saga.pendingBranch', branch);
    for (const c of changes) {
      const file = await safePath(root, c.relative); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, c.next, 'utf8');
    }
    if (!config.autoCommit) { sync.state = 'saved'; sync.message = 'Saved · commit manually in Git'; return; }
    const paths = changes.map(c => c.relative);
    message = message.replace(/^exchange:/, config.commitPrefix + ':');
    try { await git('add', '--', ...paths); const hasHead = await git('rev-parse', '--verify', 'HEAD').then(() => true).catch(() => false); if (hasHead) await git('commit', '--only', '-m', message, '--', ...paths); else await git('commit', '-m', message); }
    catch (e) { const detail = e.stderr || e.message; sync.state = 'error'; sync.message = 'Saved on disk; commit failed. ' + (identityMissing.test(detail) ? identityHelp : 'Finish the commit in Git: ' + detail); throw new Error(sync.message); }
    sync.state = 'pending'; sync.message = 'Committed · awaiting publication';
  }
  async function clean(receiptIds = null, expected = null) {
    const config = await loadConfig(root), store = await readStore(root, config);
    if (store.errors.length) throw new Error('Invalid mailbox format: ' + store.errors.join('\n'));
    let candidates = cleanupCandidates(store, config);
    if (receiptIds) {
      if (!Array.isArray(receiptIds) || !receiptIds.length) throw new Error('Choose a completion receipt.');
      candidates = receiptIds.map(id => {
        const c = candidates.find(c => c.receipt.meta.id === id);
        if (!c?.eligible) throw new Error(c?.reason || 'Unknown completion receipt.');
        if (!expected || expected[id] !== c.request.sha256) throw new Error('Request changed since your review. Refresh before approving.');
        return c;
      });
    } else candidates = candidates.filter(c => c.eligible);
    const requestIds = new Set(candidates.map(c => c.request.meta.id));
    candidates = cleanupCandidates(store, config).filter(c => c.eligible && requestIds.has(c.request.meta.id));
    for (const c of candidates) { for (const file of [c.request.file, c.receipt.file]) if (await git('status', '--porcelain', '--', file)) throw new Error('Commit request and receipt files before cleanup so Git retains their history.'); }
    const remove = new Set(candidates.flatMap(c => [c.request.meta.id, c.receipt.meta.id]));
    const changes = store.files.filter(f => f.records.some(r => remove.has(r.meta.id))).map(f => ({ relative: f.relative, old: f.text, next: mailboxText(path.basename(f.location, '.md'), f.location.split('/')[0], f.records.filter(r => !remove.has(r.meta.id))) }));
    await persist(changes, `exchange: close ${[...requestIds].join(', ')}`); return requestIds.size;
  }
  async function gitStatus(config) {
    const branch = await git('branch', '--show-current');
    const files = (await git('status', '--porcelain')).split('\n').filter(Boolean);
    const remoteRef = 'refs/remotes/' + config.gitRemote + '/' + branch;
    const counts = await git('rev-list', '--left-right', '--count', remoteRef + '...HEAD').catch(() => null);
    const [behind, ahead] = counts === null ? [null, null] : counts.split(/\s+/).map(Number);
    return { changedFiles: files.length, stagedFiles: (await git('diff', '--cached', '--name-only')).split('\n').filter(Boolean).length, ahead, behind, remoteRef, remoteKnown: counts !== null };
  }
  async function publish(config) {
    const branch = await checkBranch(config), status = await gitStatus(config);
    if (status.ahead === 0) {
      const pending = await pendingBranch();
      if (!pending || pending === branch) {
        await git('config', '--local', '--unset', 'saga.pendingBranch').catch(() => {});
        await git('config', '--local', '--unset', 'dashboard.pendingBranch').catch(() => {});
      }
      return;
    }
    const pending = await pendingBranch();
    if (pending && pending !== branch) throw new Error('Pending publication belongs to branch ' + pending + '. Switch back.');
    if (await publicationHeld()) throw new Error('Remote publication is paused. Local commits remain unpublished.');
    await git('push', config.gitRemote, 'HEAD:refs/heads/' + branch);
    await git('config', '--local', '--unset', 'saga.pendingBranch').catch(() => {});
    await git('config', '--local', '--unset', 'dashboard.pendingBranch').catch(() => {});
  }
  // Updates the remote-tracking ref of the active branch; a branch not yet on the remote is not an error.
  async function fetchActiveBranch(config, branch) {
    try { await git('fetch', '--no-tags', config.gitRemote, `+refs/heads/${branch}:refs/remotes/${config.gitRemote}/${branch}`); return true; }
    catch (e) { if (/couldn't find remote ref/i.test(e.stderr || '')) return false; throw e; }
  }
  function divergence(config, status) {
    const error = new Error(`Your branch and ${config.gitRemote} have diverged: ${status.ahead} local commit${status.ahead === 1 ? '' : 's'} not yet published, ${status.behind} remote commit${status.behind === 1 ? '' : 's'} not yet applied. Choose “Rebase and push” to replay your local commits on top of the remote ones without a merge commit, or reconcile the branch in Git.`);
    error.diverged = { ahead: status.ahead, behind: status.behind }; return error;
  }
  // Before writing, apply remote commits by fast-forward so the new commit is created on top of them.
  async function catchUp(config) {
    if (options.noSync || !config.autoCommit || !(config.autoPull || config.autoPush)) return;
    try {
      const branch = await checkBranch(config);
      if (!await fetchActiveBranch(config, branch)) return;
      const status = await gitStatus(config);
      if (status.behind > 0 && status.ahead === 0) await git('merge', '--ff-only', '--quiet', status.remoteRef);
    } catch {} // Offline or blocked: the write stays local and the next synchronization reports the problem.
  }
  async function synchronize(operation = 'configured') {
    sync.state = 'syncing'; sync.message = 'Synchronizing…'; sync.diverged = null;
    try {
      if (!['configured', 'pull', 'push', 'rebase'].includes(operation)) throw new Error('Unknown synchronization operation.');
      const preferences = await loadConfig(root);
      if (operation === 'configured' && !preferences.autoPull && !preferences.autoPush) { sync.state = 'idle'; sync.message = 'Automatic Git synchronization disabled'; return sync; }
      if (await git('status', '--porcelain')) throw new Error('Local edits present. Automatic synchronization is paused until they are committed.');
      const config = await loadConfig(root), branch = await checkBranch(config);
      const push = ['push', 'rebase'].includes(operation) || (operation === 'configured' && config.autoPush);
      const pull = ['pull', 'rebase'].includes(operation) || (operation === 'configured' && config.autoPull);
      if (push) {
        const pending = await pendingBranch(); if (pending && pending !== branch) throw new Error('Pending publication belongs to branch ' + pending + '. Switch back.');
        if (await publicationHeld() && (await gitStatus(config)).ahead !== 0) throw new Error('Remote publication is paused. Local commits remain unpublished.');
      }
      const remoteBranch = await fetchActiveBranch(config, branch);
      let status = await gitStatus(config);
      if (remoteBranch && status.ahead > 0 && status.behind > 0) {
        if (operation !== 'rebase') throw divergence(config, status);
        try { await git('-c', 'core.editor=true', 'rebase', status.remoteRef); }
        catch (e) { await git('rebase', '--abort').catch(() => {}); throw new Error('Rebase stopped because local and remote commits change the same lines. Nothing was changed; reconcile the branch in Git.\n' + (e.stderr?.trim() || e.message)); }
        status = await gitStatus(config);
      }
      if (pull && remoteBranch && status.behind > 0) await git('merge', '--ff-only', '--quiet', status.remoteRef);
      if (push) await publish(config);
      status = await gitStatus(config);
      const held = await publicationHeld() && status.ahead !== 0;
      sync.state = held ? 'pending' : 'ok'; sync.message = held ? 'Publication held · local work retained' : operation === 'rebase' ? 'Local commits replayed on the remote branch and published' : push || pull ? 'Synchronization complete' : 'Automatic Git synchronization disabled'; sync.last = new Date().toISOString();
    } catch (e) { sync.state = 'error'; sync.message = e.stderr?.trim() || e.message; sync.diverged = e.diverged || null; }
    return sync;
  }
  let branchCacheKey = '', branchCache = [];
  const branchRefresh = { last: null, error: null, workspaceRoot: root };
  async function fetchBranchUpdates() {
    const config = await loadConfig(root); branchRefresh.workspaceRoot = root;
    try {
      await git('fetch', '--prune', config.gitRemote, '+refs/heads/*:refs/remotes/' + config.gitRemote + '/*');
      branchRefresh.last = new Date().toISOString(); branchRefresh.error = null; branchCacheKey = '';
    } catch (error) { branchRefresh.error = error.stderr?.trim() || error.message; throw error; }
  }
  async function branchSnapshot(ref, operator) {
    const config = validateConfig(JSON.parse(await git('show', ref + ':exchange.config.json')));
    const messages = [];
    for (const participant of config.participants) {
      const text = await git('show', ref + ':' + config.mailboxDirectory + '/outboxes/' + participant.id + '.md');
      for (const record of parseMailbox(text, config, 'outboxes/' + participant.id + '.md')) {
        if (record.meta.to === operator && record.meta.kind !== 'receipt') messages.push({ ...record, sha256: recordHash(record.meta, record.body) });
      }
    }
    return messages;
  }
  async function branchReferences(config) {
    const text = await git('for-each-ref', '--format=%(refname) %(objectname) %(upstream)', 'refs/heads/', 'refs/remotes/' + config.gitRemote + '/');
    return text.split('\n').filter(Boolean).map(line => { const [ref, sha, upstream] = line.split(' '); const remote = ref.startsWith('refs/remotes/'); return { ref, sha, upstream, remote, name: remote ? ref.slice(('refs/remotes/' + config.gitRemote + '/').length) : ref.slice('refs/heads/'.length) }; }).filter(b => b.name !== 'HEAD').filter(b => !b.upstream?.startsWith('refs/remotes/' + config.gitRemote + '/') || text.split('\n').some(line => line.startsWith(b.upstream + ' ')));
  }
  async function branches(config, store) {
    const current = await git('branch', '--show-current'), references = await branchReferences(config);
    const incoming = new Map(store.messages.filter(r => r.meta.to === config.identity && r.meta.kind !== 'receipt').map(r => [r.meta.id, r.sha256]));
    const key = JSON.stringify([root, current, config.identity, config.gitRemote, references, [...incoming]]);
    if (key === branchCacheKey) return branchCache;
    const remoteHead = await git('symbolic-ref', '--short', 'refs/remotes/' + config.gitRemote + '/HEAD').catch(() => '');
    const primaryName = remoteHead.startsWith(config.gitRemote + '/') ? remoteHead.slice(config.gitRemote.length + 1) : references.find(b => b.name === 'main')?.name || references.find(b => b.name === 'master')?.name;
    for (const reference of references) reference.isPrimary = reference.name === primaryName;
    const others = references.filter(b => !(b.name === current && !b.remote) && !references.some(x => x.ref !== b.ref && !x.remote && b.remote && x.name === b.name && x.sha === b.sha));
    const result = [];
    for (const branch of others) {
      try { const records = await branchSnapshot(branch.ref, config.identity); result.push({ ...branch, newMessages: records.filter(r => !incoming.has(r.meta.id)).length, updatedMessages: records.filter(r => incoming.has(r.meta.id) && incoming.get(r.meta.id) !== r.sha256).length }); }
      catch { result.push({ ...branch, error: 'No valid mailbox workspace' }); }
    }
    branchCacheKey = key; return branchCache = result;
  }
  async function switchBranch(data) {
    const config = await loadConfig(root);
    const branch = (await branchReferences(config)).find(b => b.ref === data.ref);
    if (!branch) throw new Error('Unknown branch. Fetch and check branches first.');
    if (await git('status', '--porcelain')) throw new Error('Commit or discard local file changes before switching branches.');
    if (config.expectedBranch && config.expectedBranch !== branch.name) throw new Error('Settings require branch ' + config.expectedBranch + '.');
    const targetConfig = validateConfig(JSON.parse(await git('show', branch.ref + ':exchange.config.json')));
    if (targetConfig.expectedBranch && targetConfig.expectedBranch !== branch.name) throw new Error('Target workspace requires another branch.');
    await branchSnapshot(branch.ref, targetConfig.identity);
    if (await pendingBranch()) {
      const status = await gitStatus(config); if (status.ahead === null || status.ahead > 0) throw new Error('Push pending dashboard commits before switching branches.');
    }
    if (branch.remote) {
      const local = (await branchReferences(config)).find(b => !b.remote && b.name === branch.name);
      if (local && local.sha !== branch.sha) throw new Error('Local branch differs from remote. Select the local branch and synchronize first.');
      if (local) await git('switch', branch.name); else await git('switch', '--track', '-c', branch.name, branch.ref);
    } else await git('switch', branch.name);
    await git('config', '--local', '--unset', 'saga.pendingBranch').catch(() => {});
    await git('config', '--local', '--unset', 'dashboard.pendingBranch').catch(() => {});
    configureSchedule(targetConfig, true); sync.state = 'idle'; sync.message = 'Switched to ' + branch.name; return { ok: true };
  }
  async function setupState(error) {
    const folder = await stat(root).catch(() => null), isApplication = samePath(root, appReal);
    let problem = null;
    if (!folder?.isDirectory()) problem = `The repository folder ${root} does not exist on this computer. Choose where the repository is now, or clone it again.`;
    else if (error.code !== 'ENOENT') problem = error.message;
    return { setupRequired: true, workspaceRoot: root, suggestedRoot: isApplication ? '' : root, problem, appRoot: appReal, platform: process.platform, sync: { state: 'idle', message: 'No workspace selected', last: null } };
  }
  async function state() {
    let config; try { config = await loadConfig(root); } catch (e) { return setupState(e); }
    if (!await git('rev-parse', '--show-toplevel').catch(() => '')) return setupState(new Error(`${root} is not a Git repository. Clone the repository there or choose another folder.`));
    configureSchedule(config);
    const store = await readStore(root, config);
    const outbox = await read(`${config.mailboxDirectory}/outboxes/${config.identity}.md`);
    return { appRoot: appReal, branchRefresh: branchRefresh.workspaceRoot === root ? { ...branchRefresh } : { last: null, error: null }, branches: config.discoverBranches ? await branches(config, store) : [], git: await gitStatus(config), workspaceRoot: root, publicationHold: await publicationHeld(), remotes: (await git('remote')).split('\n').filter(Boolean), config, configVersion: hash(await read('exchange.config.json')), outboxVersion: outbox === null ? null : hash(outbox), messages: store.messages, candidates: cleanupCandidates(store, config), errors: store.errors, sync: { ...sync }, branch: await git('branch', '--show-current'), pendingBranch: await pendingBranch() };
  }
  async function message(data) {
    const config = await loadConfig(root), store = await readStore(root, config);
    if (store.errors.length) throw new Error(store.errors.join('\n'));
    if (!config.participants.some(p => p.id === data.to && p.id !== config.identity)) throw new Error('Choose a configured recipient.');
    const relative = `${config.mailboxDirectory}/outboxes/${config.identity}.md`, old = await read(relative);
    if ((old === null ? null : hash(old)) !== data.version) throw new Error('Your outbox changed. Refresh before sending.');
    if (data.reply_to && !store.messages.some(m => m.meta.id === data.reply_to && m.meta.to === config.identity && m.meta.from === data.to && m.meta.kind !== 'receipt')) throw new Error('Reply target must be an incoming message from this recipient.');
    const meta = { schema: 1, id: 'm-' + randomUUID(), from: config.identity, to: data.to, kind: data.kind || config.defaultKind, status: config.defaultStatus, priority: data.priority || config.defaultPriority, created: new Date().toISOString(), title: data.title, reply_to: data.reply_to || null };
    if (data.session !== undefined) meta.session = data.session;
    const topic = data.topic === undefined && data.reply_to
      ? store.messages.find(r => r.meta.id === data.reply_to).meta.topic : data.topic;
    if (topic !== undefined) meta.topic = topic;
    for (const key of ['summary', 'next']) if (data[key] !== undefined) meta[key] = data[key];
    if (meta.kind === 'receipt') throw new Error('Agents write receipts directly; use a reply here.');
    if (typeof data.text !== 'string') throw new Error('Message body must be text.'); validateRecord(meta, data.text, config);
    const records = store.files.find(f => f.relative === relative)?.records || [];
    await persist([{ relative, old, next: mailboxText(config.identity, 'outboxes', [{ meta, body: data.text }, ...records]) }], `exchange: send ${meta.id}`); return meta.id;
  }
  async function update(data) {
    const config = await loadConfig(root), store = await readStore(root, config);
    if (store.errors.length) throw new Error(store.errors.join('\n'));
    const record = store.messages.find(r => r.meta.id === data.id);
    if (!record || record.meta.from !== config.identity || record.meta.kind === 'receipt') throw new Error('Only your own outbox messages can be edited.');
    if (record.sha256 !== data.sha256) throw new Error('Message changed since your review. Refresh first.');
    const file = store.files.find(f => f.relative === record.file);
    if (data.delete) { await persist([{ relative: file.relative, old: file.text, next: mailboxText(config.identity, 'outboxes', file.records.filter(r => r.meta.id !== data.id)) }], `exchange: owner closed ${data.id}`); return; }
    if (typeof data.text === 'string') record.body = data.text;
    if (data.status) record.meta.status = data.status;
    if (data.line !== undefined) {
      const lines = record.body.split('\n');
      if (!Number.isInteger(data.line) || typeof data.checked !== 'boolean' || !/^\s*(?:[-*+]|\d+[.)]) \[[ xX]\]/.test(lines[data.line] || '')) throw new Error('Task not found.');
      lines[data.line] = lines[data.line].replace(/\[[ xX]\]/, data.checked ? '[x]' : '[ ]'); record.body = lines.join('\n');
    }
    validateRecord(record.meta, record.body, config);
    await persist([{ relative: file.relative, old: file.text, next: mailboxText(config.identity, 'outboxes', file.records.map(r => r.meta.id === data.id ? record : r)) }], `exchange: update ${data.id}`);
  }
  async function history(data) {
    // History access is constrained to structured mailbox files.
    const config = await loadConfig(root), prefix = config.mailboxDirectory;
    if (data.commit) {
      if (!/^[a-f0-9]{7,40}$/.test(data.commit) || typeof data.file !== 'string' || !data.file.startsWith(prefix + '/') || !/^\/(outboxes|receipts)\/[a-z][a-z0-9_-]{0,63}\.md$/.test(data.file.slice(prefix.length))) throw new Error('Invalid history reference.');
      const reference = `${data.commit}${data.before ? '^' : ''}:${data.file}`;
      return { text: await git('show', reference).catch(e => { if (/does not exist|exists on disk|invalid object name|not a valid object name/i.test(e.stderr || '')) return '(File did not exist at this point.)'; throw e; }) };
    }
    const log = await git('log', '-' + config.historyLimit, '--format=%H%x09%aI%x09%s', '--', prefix), commits = [];
    for (const line of log.split('\n').filter(Boolean)) {
      const [commit, date, title] = line.split('\t');
      const files = (await git('diff-tree', '--no-commit-id', '--name-only', '-r', '--root', commit, '--', prefix)).split('\n').filter(f => f.startsWith(prefix + '/') && f.endsWith('.md'));
      commits.push({ commit, date, title, files });
    }
    return { commits };
  }
  // Walks the repository for structured mailboxes and channel files of the earlier `<from>-to-<to>.md` format.
  async function scanExchangeFiles(repository) {
    const mailboxes = [], channels = [], skip = new Set(['.git', 'node_modules']);
    async function visit(relative, depth) {
      const entries = await readdir(path.join(repository, relative), { withFileTypes: true }).catch(() => []);
      const names = new Set(entries.filter(e => e.isDirectory()).map(e => e.name));
      if (names.has('outboxes') || names.has('receipts')) {
        const files = [];
        for (const category of ['outboxes', 'receipts']) if (names.has(category)) for (const file of await readdir(path.join(repository, relative, category), { withFileTypes: true }).catch(() => [])) {
          const id = file.name.replace(/\.md$/, '');
          if (file.isFile() && file.name.endsWith('.md') && slug.test(id)) files.push({ id, category, relative: (relative ? relative + '/' : '') + category + '/' + file.name });
        }
        if (files.length) mailboxes.push({ directory: relative, files });
      }
      for (const entry of entries) {
        const match = entry.isFile() && entry.name.match(/^([\w-]+?)-to-([\w-]+)\.md$/i);
        if (match) channels.push({ relative: (relative ? relative + '/' : '') + entry.name, from: match[1], to: match[2].replace(/-\d{4}-.*$/, '') });
      }
      if (depth < 5) for (const entry of entries) if (entry.isDirectory() && !skip.has(entry.name) && !['outboxes', 'receipts'].includes(entry.name)) await visit(relative ? relative + '/' + entry.name : entry.name, depth + 1);
    }
    await visit('', 0);
    mailboxes.sort((a, b) => (b.directory === 'mailboxes') - (a.directory === 'mailboxes') || b.files.length - a.files.length);
    return { mailboxes, channels };
  }
  async function previousConfiguration(repository) {
    const log = await gitIn(repository, ['log', '-n', '30', '--format=%H%x09%aI', '--', CONFIG_FILE]).catch(() => '');
    for (const line of log.split('\n').filter(Boolean)) {
      const [commit, date] = line.split('\t');
      try { return { commit, date, config: parseConfigText(await gitIn(repository, ['show', commit + ':' + CONFIG_FILE])) }; } catch {}
    }
    return null;
  }
  // Reconstructs participants from earlier configuration, existing mailboxes, and earlier channel files so setup can reuse them.
  async function discoverParticipants(repository) {
    const history = await previousConfiguration(repository), { mailboxes, channels } = await scanExchangeFiles(repository);
    const mailbox = mailboxes.find(d => d.directory === history?.config.mailboxDirectory) || mailboxes.find(d => d.directory) || mailboxes[0] || null;
    const searched = { history: Boolean(history), mailboxFolders: mailboxes.map(d => d.directory || '.'), channelFiles: channels.length };
    const people = new Map(), toId = name => name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 64);
    const person = (id, label = '') => { if (!slug.test(id)) return null; if (!people.has(id)) people.set(id, { id, label, sent: 0, received: 0, reports: 0, messages: 0, hasMailbox: false }); const p = people.get(id); if (!p.label && label) p.label = label; return p; };
    for (const p of history?.config.participants || []) Object.assign(person(p.id), { label: p.label, ...(p.role ? { role: p.role } : {}), ...(p.reportTo ? { reportTo: p.reportTo } : {}), ...(p.aliases?.length ? { aliases: p.aliases } : {}) });
    for (const directory of mailboxes) for (const file of directory.files) {
      const owner = person(file.id); if (directory === mailbox) owner.hasMailbox = true;
      const text = await readFile(path.join(repository, file.relative), 'utf8').catch(() => '');
      for (const block of text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)) {
        let meta; try { meta = JSON.parse(block[1]); } catch { continue; }
        const from = typeof meta.from === 'string' && person(meta.from), to = typeof meta.to === 'string' && person(meta.to);
        if (from) { from.sent++; from.messages++; } if (to) { to.received++; to.messages++; if (meta.kind === 'report') to.reports++; }
      }
    }
    for (const channel of channels) {
      const from = person(toId(channel.from), channel.from), to = person(toId(channel.to), channel.to);
      if (from) from.sent++; if (to) { to.received++; to.reports++; }
    }
    if (!people.size) return { participants: [], searched };
    const participants = [...people.values()].map(p => ({ ...p, label: p.label && p.label !== p.id ? p.label : p.id.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase()) }));
    const reportTargets = participants.flatMap(p => p.reportTo ? [p.reportTo] : []);
    const ranked = [...participants].sort((a, b) => b.reports - a.reports || reportTargets.filter(t => t === b.id).length - reportTargets.filter(t => t === a.id).length || b.received - a.received);
    const suggested = people.has(history?.config.identity) ? history.config.identity : ranked[0]?.id || null;
    const source = history ? 'history' : mailbox ? 'mailboxes' : 'channels';
    return { source, commit: history?.commit || null, date: history?.date || null, settings: history?.config || null, mailboxDirectory: mailbox?.directory || history?.config.mailboxDirectory || 'mailboxes', channelFiles: channels.map(c => c.relative).slice(0, 20), participants, suggestedIdentity: suggested, searched };
  }
  // Fetches the upstream of the checked-out branch and compares it, so setup can offer to update an outdated folder.
  async function remoteStatus(repository, branch, remotes) {
    const remote = await gitIn(repository, ['config', `branch.${branch}.remote`]).catch(() => '') || (remotes.includes('origin') ? 'origin' : remotes[0]);
    const mergeRef = await gitIn(repository, ['config', `branch.${branch}.merge`]).catch(() => '') || 'refs/heads/' + branch;
    const remoteBranch = mergeRef.replace(/^refs\/heads\//, ''), ref = `refs/remotes/${remote}/${remoteBranch}`, status = { remote, branch: remoteBranch, ref };
    try { await gitIn(repository, ['fetch', '--no-tags', remote, `+${mergeRef}:${ref}`], 120000); }
    catch (e) { const detail = e.stderr?.trim() || e.message; return /couldn't find remote ref/i.test(detail) ? { ...status, exists: false } : { ...status, error: detail }; }
    const hasHead = await gitIn(repository, ['rev-parse', '--verify', 'HEAD']).then(() => true, () => false);
    const [behind, ahead] = hasHead ? (await gitIn(repository, ['rev-list', '--left-right', '--count', `${ref}...HEAD`])).split(/\s+/).map(Number) : [Number(await gitIn(repository, ['rev-list', '--count', ref])), 0];
    return { ...status, exists: true, behind, ahead, workspace: await gitIn(repository, ['cat-file', '-e', `${ref}:${CONFIG_FILE}`]).then(() => true, () => false) };
  }
  async function gitInstalled() { return gitIn(appReal, ['--version']).then(() => true).catch(e => e.code !== 'ENOENT'); }
  async function inspectFolder(input) {
    const target = expandPath(input), result = { path: target, exists: false, directory: false, empty: false, gitInstalled: await gitInstalled(), repository: null, isRepositoryRoot: false, isApplication: false, insideApplication: false, workspace: 'none', problem: null, title: null, identity: null, participants: [], remotes: [], branch: null, gitUser: { name: '', email: '' }, current: false };
    const info = await stat(target).catch(() => null);
    result.exists = Boolean(info); result.directory = Boolean(info?.isDirectory());
    if (info && !result.directory) result.problem = 'This path is a file. Choose a folder.';
    if (result.directory) {
      const real = result.path = await realpath(target);
      result.empty = (await readdir(real)).length === 0;
      result.isApplication = samePath(real, appReal); result.insideApplication = insidePath(real, appReal);
      result.current = samePath(real, root);
      const top = result.gitInstalled ? await gitIn(real, ['rev-parse', '--show-toplevel']).then(t => realpath(t)).catch(() => null) : null;
      if (top) {
        result.repository = top; result.isRepositoryRoot = samePath(top, real);
        if (result.isRepositoryRoot) {
          result.remotes = (await gitIn(real, ['remote']).catch(() => '')).split('\n').filter(Boolean);
          result.branch = await gitIn(real, ['branch', '--show-current']).catch(() => '');
          if (result.remotes.length && result.branch) result.remoteStatus = await remoteStatus(real, result.branch, result.remotes);
          try {
            const text = await readFile(await safePath(real, CONFIG_FILE), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
            if (text === null) result.workspace = 'missing';
            else {
              const config = parseConfigText(text), store = await readStore(real, config);
              Object.assign(result, { title: config.title, identity: config.identity, participants: config.participants.map(p => ({ id: p.id, label: p.label })) });
              if (store.errors.length) { result.workspace = 'invalid'; result.problem = 'Mailbox format errors:\n' + store.errors.join('\n'); }
              else result.workspace = 'valid';
            }
          } catch (e) { result.workspace = e.code === 'EMPTY_CONFIG' ? 'empty' : 'invalid'; result.problem = e.message; }
          if (result.workspace !== 'valid') result.discovered = await discoverParticipants(real);
        }
      }
      if (result.gitInstalled) for (const key of ['name', 'email']) result.gitUser[key] = await gitIn(real, ['config', 'user.' + key]).catch(() => '');
    }
    return result;
  }
  async function listFolders(input) {
    const home = os.homedir(), isDirectory = async folder => Boolean((await stat(folder).catch(() => null))?.isDirectory());
    const shortcuts = [{ label: 'Home', path: home }];
    for (const name of ['Documents', 'Desktop']) if (await isDirectory(path.join(home, name))) shortcuts.push({ label: name, path: path.join(home, name) });
    shortcuts.push({ label: 'Next to SAGA', path: path.dirname(appReal) });
    if (process.platform === 'win32') for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') { const drive = letter + ':\\'; if (await isDirectory(drive)) shortcuts.push({ label: drive, path: drive }); }
    let target = input ? expandPath(input) : home;
    while (!await isDirectory(target) && path.dirname(target) !== target) target = path.dirname(target);
    target = await realpath(target);
    const entries = await readdir(target, { withFileTypes: true }).catch(e => { throw new Error(e.code === 'EACCES' || e.code === 'EPERM' ? 'SAGA cannot open this folder: permission denied.' : e.message); });
    const folders = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.') || folders.length >= 500) continue;
      const full = path.join(target, entry.name);
      if (!entry.isDirectory() && !(entry.isSymbolicLink() && await isDirectory(full))) continue;
      const [git, workspace] = await Promise.all([stat(path.join(full, '.git')).then(() => true, () => false), stat(path.join(full, CONFIG_FILE)).then(() => true, () => false)]);
      folders.push({ name: entry.name, path: full, git, workspace });
    }
    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    const parent = path.dirname(target);
    return { path: target, parent: parent === target ? null : parent, separator: path.sep, folders, shortcuts, truncated: folders.length >= 500 };
  }
  async function prepareFolder(data) {
    const target = expandPath(data.root);
    if (data.action === 'pull') {
      const x = await inspectFolder(target), r = x.remoteStatus;
      if (!x.isRepositoryRoot || !r) throw new Error('This folder has no remote branch to update from.');
      if (r.error) throw new Error(`SAGA could not reach ${r.remote}. Check your network and Git access on this computer.\n${r.error}`);
      if (!r.exists || !r.behind) return x;
      if (r.ahead) throw new Error(`This folder has ${r.ahead} local commit${r.ahead === 1 ? '' : 's'} that ${r.remote} does not have, and ${r.remote} has ${r.behind} new commit${r.behind === 1 ? '' : 's'}. Reconcile them in Git (for example git pull --rebase), then check the folder again.`);
      await gitIn(x.path, ['merge', '--ff-only', '--quiet', r.ref]).catch(e => { throw new Error('Update stopped because local changes in this folder would be overwritten. Commit or remove them, then try again.\n' + (e.stderr?.trim() || e.message)); });
      return inspectFolder(target);
    }
    if (insidePath(target, appReal)) throw new Error('Choose a folder outside the SAGA application folder. SAGA keeps your messages in a separate repository.');
    if (!await gitInstalled()) throw new Error('Git is not installed or not on PATH. Install Git, then restart SAGA.');
    const info = await stat(target).catch(() => null);
    if (info && !info.isDirectory()) throw new Error('This path is a file. Choose a folder.');
    if (data.action === 'clone') {
      const url = typeof data.url === 'string' ? data.url.trim() : '';
      if (!url || url.startsWith('-') || /[\s\0]/.test(url)) throw new Error('Enter the URL of the repository to clone, for example https://github.com/your-org/team-docs.git.');
      if (info && (await readdir(target)).length) throw new Error('This folder is not empty. Choose a new or empty folder to clone into.');
      await mkdir(path.dirname(target), { recursive: true });
      await gitIn(path.dirname(target), ['clone', '--', url, target], 600000).catch(e => { throw new Error('Clone failed. Check the URL and your Git access on this computer.\n' + (e.stderr?.trim() || e.message)); });
    } else if (data.action === 'create') {
      if (info && await gitIn(target, ['rev-parse', '--show-toplevel']).then(() => true).catch(() => false)) throw new Error('This folder is already inside a Git repository.');
      await mkdir(target, { recursive: true });
      await gitIn(target, ['init']);
    } else throw new Error('Unknown preparation.');
    return inspectFolder(target);
  }
  async function applyGitIdentity(repository, identity) {
    if (identity === undefined || identity === null) return;
    const values = { name: identity.name, email: identity.email };
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\r\n\0]/.test(value)) throw new Error('Enter your name and email for Git commits.');
      if (key === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value.trim())) throw new Error('Enter a valid email address for Git commits.');
    }
    for (const [key, value] of Object.entries(values)) await gitIn(repository, ['config', '--local', 'user.' + key, value.trim()]);
  }
  async function openWorkspace(data) {
    const nextRoot = await realpath(expandPath(data.root)).catch(e => { if (e.code === 'ENOENT') throw new Error('This folder does not exist on this computer.'); throw e; });
    if (!await gitInstalled()) throw new Error('Git is not installed or not on PATH. Install Git, then restart SAGA.');
    const top = await gitIn(nextRoot, ['rev-parse', '--show-toplevel'], 10000).then(t => realpath(t)).catch(() => { throw new Error('This folder is not a Git repository. Clone your repository there or create one first.'); });
    if (!samePath(top, nextRoot)) throw new Error('Choose the Git repository root, not one of its subdirectories.');
    const previousRoot = root;
    try {
      if (data.gitIdentity) await applyGitIdentity(nextRoot, data.gitIdentity);
      if (data.initialize) {
        if (insidePath(nextRoot, appReal)) throw new Error('SAGA keeps your messages outside its own application folder. Choose or create a separate repository.');
        const config = validateConfig({ schema: 1, ...data.config });
        const existing = await readFile(await safePath(nextRoot, CONFIG_FILE), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
        if (existing !== null && existing.replace(/^\uFEFF/, '').trim()) throw new Error('This repository already has a configuration. Open it instead.');
        if (config.autoCommit && !(await gitIn(nextRoot, ['config', 'user.email']).catch(() => ''))) throw new Error(identityHelp);
        const changes = [{ relative: CONFIG_FILE, old: existing, next: JSON.stringify(config, null, 2) + '\n' }];
        for (const category of ['outboxes', 'receipts']) for (const p of config.participants) {
          const relative = `${config.mailboxDirectory}/${category}/${p.id}.md`;
          if (await readFile(await safePath(nextRoot, relative), 'utf8').then(() => true).catch(() => false)) continue;
          changes.push({ relative, old: null, next: mailboxText(p.id, category, []) });
        }
        const mismatches = (await readStore(nextRoot, config)).errors.filter(e => !/directory is missing$/.test(e));
        if (mismatches.length) throw new Error('Existing mailboxes do not match these participants. Keep every participant that already has a mailbox or messages.\n' + mismatches.join('\n'));
        root = nextRoot;
        await persist(changes, 'exchange: initialize workspace', config);
      } else {
        const config = await loadConfig(nextRoot), store = await readStore(nextRoot, config);
        if (store.errors.length) throw new Error(store.errors.join('\n'));
        root = nextRoot;
        if (data.identity !== undefined && data.identity !== config.identity) {
          if (!config.participants.some(p => p.id === data.identity)) throw new Error('Choose one of the configured participants.');
          const old = await read(CONFIG_FILE), next = validateConfig({ ...config, identity: data.identity });
          await persist([{ relative: CONFIG_FILE, old, next: JSON.stringify(next, null, 2) + '\n' }], 'exchange: update settings', next);
        }
      }
      if (options.localSettings) {
        await mkdir(path.dirname(options.localSettings), { recursive: true });
        await writeFile(options.localSettings, JSON.stringify({ workspaceRoot: root }, null, 2) + '\n');
      }
      const config = await loadConfig(root); configureSchedule(config, true);
      if (data.initialize && !options.noSync && (config.autoPush || config.autoPull)) await synchronize();
      return { ok: true, workspaceRoot: root };
    } catch (e) { root = previousRoot; throw e; }
  }
  const server = http.createServer(async (req, res) => {
    const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    try {
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host || '')) return send(403, { error: 'Host denied' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'" });
        return res.end((await readFile(path.join(here, 'dashboard.html'), 'utf8')).replace('__TOKEN__', token));
      }
      if (req.method === 'GET' && url.pathname === '/dashboard.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(here, 'dashboard.css'), 'utf8'));
      }
      if (req.method === 'GET' && url.pathname === '/favicon.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(here, 'favicon.svg'), 'utf8'));
      }
      const staticScripts = { '/project.mjs': 'project.mjs', '/overview.js': 'overview.js', '/markdown.js': 'markdown.js', '/onboarding.js': 'onboarding.js', '/vendor/marked.js': 'vendor/marked.js', '/vendor/purify.js': 'vendor/purify.js' };
      if (req.method === 'GET' && staticScripts[url.pathname]) {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(await readFile(path.join(here, staticScripts[url.pathname]), 'utf8'));
      }
      if (req.method === 'GET' && url.pathname === '/settings.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(await readFile(path.join(here, 'settings.js'), 'utf8'));
      }
      if (req.method === 'GET' && url.pathname.startsWith('/files/pdf/')) {
        const ticket = url.pathname.slice('/files/pdf/'.length), file = pdfTickets.get(ticket);
        if (!file || file.expires < Date.now()) { pdfTickets.delete(ticket); return send(404, { error: 'PDF link expired. Open the file from its message again.' }); }
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': file.buffer.length, 'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(file.name), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
        return res.end(file.buffer);
      }
      if (req.headers['x-dashboard-token'] !== token) return send(403, { error: 'Access denied' });
      if (req.method === 'GET' && url.pathname === '/api/state') return send(200, await locked(state));
      if (req.method !== 'POST') return send(404, { error: 'Not found' });
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: 'Origin denied' });
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 100000) return send(413, { error: 'Message too large' }); }
      const data = JSON.parse(body || '{}');
      if (url.pathname === '/api/sync') return await locked(async () => {
        if (data.releaseHold === true) {
          if (data.operation !== 'push') throw new Error('Publication hold can only be released by an explicit push.');
          await git('config', '--local', '--unset', 'saga.publicationHold').catch(() => {});
          await git('config', '--local', '--unset', 'dashboard.publicationHold').catch(() => {});
        }
        return synchronize(data.operation || 'configured');
      }).then(result => result.state === 'error' ? send(409, { ...result, error: result.message }) : send(200, result));
      if (url.pathname === '/api/file') return send(200, await locked(async () => {
        const branch = await git('branch', '--show-current');
        if ((data.workspaceRoot && data.workspaceRoot !== root) || (data.branch && data.branch !== branch)) throw new Error('Repository or branch changed. Reopen the file from the current message.');
        const file = await readRepositoryFile(root, data.path, git);
        const result = { path: file.path, type: file.type, branch, workspaceRoot: root };
        if (file.type === 'markdown') return { ...result, text: file.buffer.toString('utf8') };
        for (const [key, value] of pdfTickets) if (value.expires < Date.now()) pdfTickets.delete(key);
        while (pdfTickets.size >= 8) pdfTickets.delete(pdfTickets.keys().next().value);
        const ticket = randomBytes(32).toString('hex');
        pdfTickets.set(ticket, { buffer: file.buffer, name: path.basename(file.path), expires: Date.now() + 60000 });
        return { ...result, url: '/files/pdf/' + ticket };
      }));
      if (url.pathname === '/api/history') return send(200, await locked(() => history(data)));
      if (url.pathname === '/api/folders') return send(200, await listFolders(data.path));
      if (url.pathname === '/api/inspect') return send(200, await inspectFolder(data.root));
      if (url.pathname === '/api/prepare') return send(200, await prepareFolder(data));
      const writes = ['/api/message', '/api/update', '/api/receipt-dismiss', '/api/cleanup', '/api/settings'];
      const result = await locked(async () => {
        if (writes.includes(url.pathname)) await catchUp(await loadConfig(root));
        const actionResult = await (async () => {
        if (url.pathname === '/api/branches') {
          const config = await loadConfig(root);
          if (data.fetch === true) await fetchBranchUpdates();
          return { branches: await branches(config, await readStore(root, config)) };
        }
        if (url.pathname === '/api/branch') return switchBranch(data);
        if (url.pathname === '/api/workspace') return openWorkspace(data);
        if (url.pathname === '/api/message') return { id: await message(data) };
        if (url.pathname === '/api/update') { await update(data); return { ok: true }; }
        if (url.pathname === '/api/receipt-dismiss') {
          const config = await loadConfig(root), store = await readStore(root, config);
          if (store.errors.length) throw new Error(store.errors.join('\n'));
          const receipt = store.messages.find(r => r.meta.id === data.id);
          if (!receipt || receipt.meta.kind !== 'receipt' || receipt.meta.to !== config.identity) throw new Error('Only receipts addressed to you can be dismissed.');
          if (receipt.sha256 !== data.sha256) throw new Error('Receipt changed. Refresh before dismissing it.');
          const file = store.files.find(f => f.relative === receipt.file);
          await persist([{ relative: file.relative, old: file.text, next: mailboxText(receipt.meta.from, 'receipts', file.records.filter(r => r.meta.id !== receipt.meta.id)) }], `exchange: dismiss receipt ${receipt.meta.id}`);
          return { ok: true };
        }
        if (url.pathname === '/api/cleanup') {
          const config = await loadConfig(root); if (config.cleanup === 'off') throw new Error('Cleanup is disabled in Settings.');
          if (!Array.isArray(data.receiptIds)) throw new Error('Select receipts to approve.');
          return { cleaned: await clean(data.receiptIds, data.expected) };
        }
        if (url.pathname === '/api/settings') {
          const old = await read('exchange.config.json'); if (hash(old) !== data.version) throw new Error('Settings changed. Refresh first.');
          const previous = await loadConfig(root);
          const allowed = ['title', 'identity', 'participants', 'mailboxDirectory', 'cleanup', ...Object.keys(defaults)];
          const patch = data.settings || { cleanup: data.cleanup };
          if (Object.keys(patch).some(key => !allowed.includes(key))) throw new Error('Unknown setting.');
          if (data.releaseHold === true && patch.autoPush !== true) throw new Error('Enable automatic push to release the publication pause.');
          const config = validateConfig({ ...previous, ...patch });
          const checked = await readStore(root, config);
          if (checked.errors.length) throw new Error(checked.errors.join('\n') + '\nPaths must reference existing mailboxes; participants with mailbox files cannot be removed.');
          await persist([{ relative: 'exchange.config.json', old, next: JSON.stringify(config, null, 2) + '\n' }], 'exchange: update settings', config);
          if (data.releaseHold === true) {
            await git('config', '--local', '--unset', 'saga.publicationHold').catch(() => {});
            await git('config', '--local', '--unset', 'dashboard.publicationHold').catch(() => {});
          }
          configureSchedule(config); return { ok: true };
        }
        throw new Error('Unknown action');
        })();
        if (writes.includes(url.pathname) && !options.noSync) {
          const config = await loadConfig(root);
          if (config.autoPush || (config.autoPull && config.syncAfterWrite)) {
            if (url.pathname === '/api/message' && data.background === true) {
              sync.state = 'pending'; sync.message = 'Saved locally. Synchronization queued.';
              locked(synchronize).catch(e => { sync.state = 'error'; sync.message = e.message; });
            } else await synchronize();
          }
        }
        return { ...actionResult, sync: { ...sync } };
      });
      send(200, result);
    } catch (e) { send(409, { error: e.message }); }
  });
  let timer, scheduleKey = '', nextSync = Infinity, nextCleanup = Infinity, nextBranches = Infinity;
  function configureSchedule(config, initial = false) {
    if (options.noSync) return;
    const key = JSON.stringify(config); if (!initial && key === scheduleKey) return;
    clearTimeout(timer); scheduleKey = key;
    nextSync = config.syncSeconds > 0 && (config.autoPull || config.autoPush) ? Date.now() + config.syncSeconds * 1000 : Infinity;
    nextBranches = config.discoverBranches && config.autoFetchBranches ? Date.now() + config.branchFetchMinutes * 60000 : Infinity;
    nextCleanup = config.cleanup === 'automatic' ? Date.now() + config.cleanupSeconds * 1000 : Infinity;
    arm();
  }
  function arm() {
    clearTimeout(timer); const due = Math.min(nextSync, nextCleanup, nextBranches); if (!Number.isFinite(due)) return;
    timer = setTimeout(() => locked(async () => {
      const config = await loadConfig(root); configureSchedule(config);
      if (Date.now() >= nextBranches) { nextBranches = Date.now() + config.branchFetchMinutes * 60000; try { await fetchBranchUpdates(); } catch {} }
      if (Date.now() >= nextSync) { nextSync = Date.now() + config.syncSeconds * 1000; await synchronize(); }
      if (Date.now() >= nextCleanup) {
        nextCleanup = config.cleanup === 'automatic' ? Date.now() + config.cleanupSeconds * 1000 : Infinity;
        if (config.cleanup === 'automatic') { await catchUp(config); const count = await clean(); if (count && (config.autoPush || config.syncAfterWrite)) await synchronize(); }
      }
    }).catch(e => { sync.state = 'error'; sync.message = e.message; }).finally(arm), Math.max(1000, due - Date.now())); timer.unref();
  }
  server.on('listening', () => {
    if (options.noSync) return;
    locked(async () => { const config = await loadConfig(root).catch(() => null); if (!config) return; configureSchedule(config, true); if (config.discoverBranches && config.autoFetchBranches) { try { await fetchBranchUpdates(); } catch {} } if (config.syncOnStart && (config.autoPull || config.autoPush)) await synchronize(); }).catch(e => { if (e.code !== 'ENOENT') { sync.state = 'error'; sync.message = e.message; } });
  });
  server.on('close', () => clearTimeout(timer));
  return { server, sync, token, synchronize: (operation) => locked(() => synchronize(operation)), fetchBranchUpdates: () => locked(fetchBranchUpdates), processReceipts: () => locked(async () => { const config = await loadConfig(root); if (config.cleanup !== 'automatic') return 0; return clean(); }) };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const localSettings = path.resolve(here, '../.saga/local.json');
  const remembered = await readFile(localSettings, 'utf8').then(JSON.parse).catch(() => ({}));
  const root = process.argv[2] ? path.resolve(process.argv[2]) : remembered.workspaceRoot || process.cwd();
  const { server } = await createDashboard(root, { localSettings });
  server.listen(Number(process.env.PORT || 4318), '127.0.0.1', () => console.log(`SAGA: http://127.0.0.1:${server.address().port}`));
  server.on('error', e => { console.error(e.message); process.exitCode = 1; });
}
