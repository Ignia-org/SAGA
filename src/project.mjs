// Pure projection of a single mailbox snapshot. No timers, writes or model calls.
const isTask = r => ['request', 'question'].includes(r.meta.kind);
const recent = (a, b) => Date.parse(b.meta.created) - Date.parse(a.meta.created) || a.meta.id.localeCompare(b.meta.id);
const priority = { urgent: 0, high: 1, normal: 2, low: 3 };
const rank = { Blocked: 0, Decision: 1, Request: 2, Review: 3 };
const active = r => !['done', 'untriaged'].includes(r.meta.status);
const slug = /^[a-z][a-z0-9_-]{0,63}$/;

export function projectSnapshot({ config, messages, candidates = [] }, assignments = {}) {
  const me = config.identity;
  const personal = r => r.meta.to === me || r.meta.from === me;
  const records = messages.filter(r => config.showMonitoring || personal(r)).sort(recent);
  const byId = new Map(records.map(r => [r.meta.id, r]));
  const parents = new Map(), replies = new Map(), receipts = new Map();
  const topics = new Map(), groupOf = new Map(), people = new Map();
  const actions = [], following = [], observed = [], imports = [];
  for (const p of config.participants) if (p.id !== me) people.set(p.id, []);

  for (const r of records) {
    const m = r.meta, receipt = m.kind === 'receipt';
    const parent = byId.get(receipt ? m.request_id : m.reply_to);
    if (parent && parent.meta.kind !== 'receipt' && parent.meta.to === m.from && parent.meta.from === m.to) {
      parents.set(m.id, parent);
      if (receipt) {
        if (m.request_sha256 === parent.sha256 && !receipts.has(parent.meta.id)) receipts.set(parent.meta.id, r);
      } else {
        if (!replies.has(parent.meta.id)) replies.set(parent.meta.id, []);
        replies.get(parent.meta.id).push(r);
      }
    }
    if (m.kind !== 'receipt') people.get(m.from)?.push(r);
  }

  // Local filing is a reading aid. It never changes signed-off message versions.
  function topicOf(r) {
    const visited = new Set();
    while (r && !visited.has(r.meta.id)) {
      const m = r.meta;
      visited.add(m.id);
      if (m.topic) return m.topic;
      const filed = Object.hasOwn(assignments, m.id) && assignments[m.id];
      if (m.kind === 'report' && typeof filed === 'string' && slug.test(filed)) return filed;
      r = parents.get(m.id);
    }
    return '';
  }

  const latest = new Map();
  for (const r of records) {
    const m = r.meta, topic = topicOf(r);
    const key = topic || '@' + (m.from === me ? m.to : m.from);
    groupOf.set(m.id, key);
    if (!topics.has(key)) topics.set(key, { key, topic, records: [], reports: [], current: [], tasks: [] });
    const group = topics.get(key);
    group.records.push(r);
    if (m.kind === 'report') group.reports.push(r);
    if (m.status === 'untriaged') { imports.push(r); continue; }
    if (m.kind === 'report') {
      // Only a newer report on the same explicit topic and route supersedes a report.
      const stream = topic ? [topic, m.from, m.to].join('/') : m.id;
      if (!latest.has(stream)) {
        latest.set(stream, r);
        group.current.push(r);
        if (m.status === 'blocked') (personal(r) ? actions : observed).push({ type: 'Blocked', record: r });
      }
    }
    if (!isTask(r) || !active(r)) continue;
    const receipt = receipts.get(m.id);
    if (receipt?.meta.outcome === 'completed') continue;
    group.tasks.push(r);
    const blocked = m.status === 'blocked' || Boolean(receipt) || replies.get(m.id)?.[0].meta.status === 'blocked';
    const type = blocked ? 'Blocked' : m.kind === 'question' ? 'Decision' : 'Request';
    const item = { type, record: r, receipt };
    if (!personal(r)) {
      if (blocked) observed.push(item);
    } else if (blocked || (m.to === me && !replies.has(m.id))) actions.push(item);
    else following.push({ ...item, type: replies.has(m.id) ? 'Replied' : 'Waiting' });
  }
  for (const c of candidates) {
    if (c.eligible && c.receipt.meta.to === me) actions.push({ type: 'Review', record: c.receipt, request: c.request });
  }
  const order = (a, b) => Number(b.record.meta.priority==='urgent')-Number(a.record.meta.priority==='urgent') || rank[a.type] - rank[b.type] ||
    priority[a.record.meta.priority] - priority[b.record.meta.priority] || recent(a.record, b.record);
  actions.sort(order);
  observed.sort(order);
  for (const g of topics.values()) {
    g.lead = g.current[0] || g.records.find(active) || g.records[0];
    if (!g.topic) {
      // These may be completely unrelated deliverables, even on the same day.
      g.lead = g.current[0] || g.reports[0] || g.lead;
      g.status = 'Unfiled';
      continue;
    }
    const pending = actions.find(a => groupOf.get(a.record.meta.id) === g.key);
    const blocked = [...observed, ...actions].some(a => a.type==='Blocked' && groupOf.get(a.record.meta.id)===g.key);
    g.status = blocked ? 'Blocked' : pending?.type ||
      (g.tasks.length || g.current.some(r=>r.meta.status==='waiting') ? 'Waiting' :
       g.current.some(active) ? 'In progress' : g.current.length ? 'Reported done' : 'No report');
  }
  const groups = [...topics.values()].filter(g => g.topic || g.reports.length)
    .sort((a,b) => Number(!a.topic) - Number(!b.topic) || recent(a.records[0], b.records[0]));
  return { records, byId, parents, replies, receipts, groups, topics, groupOf, people, actions, following, observed, imports };
}

export function excerpt(r) {
  if (r.meta.summary) return r.meta.summary;
  const text = r.body.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*#`>]+/g, '').replace(/\s+/g,' ').trim();
  return text.length > 200 ? text.slice(0, 197).trimEnd() + '…' : text;
}

// The same source IDs can later be passed to a read-only summarization provider.
export function brief(snapshot, { mode = 'attention', group, agent, query = '' } = {}) {
  const scope = r => (!group || snapshot.groupOf.get(r.meta.id) === group) &&
    (!agent || r.meta.from === agent || r.meta.to === agent);
  const lines = [], seen = new Set();
  function add(record, label) {
    if (!scope(record) || seen.has(record.meta.id)) return;
    const m = record.meta;
    const terms = query.toLowerCase().trim().split(/\s+/);
    const text = [m.topic, m.title, m.from, m.to, m.summary, m.next, record.body, label].join(' ').toLowerCase();
    if (!terms.every(term => text.includes(term))) return;
    seen.add(m.id);
    lines.push({ id: m.id, label, title: m.title, detail: excerpt(record), next: m.next });
  }
  if (mode === 'attention') {
    for (const item of [...snapshot.actions, ...snapshot.observed]) add(item.record, item.type);
  } else if (mode === 'waiting') {
    for (const item of snapshot.following) add(item.record, item.type);
  } else {
    for (const g of snapshot.groups) {
      const updates = g.current.filter(scope);
      for (const r of g.topic ? updates : updates.slice(0, 1)) add(r, g.topic ? r.meta.status.replaceAll('_', ' ') : 'Latest unfiled report');
    }
  }
  return lines;
}
