// The overview uses the same source records, actions and drafts as the mailbox.
let projection, project, selectedId = '', selectedFrom = '', focusedReader = false;
let expandedLists = new Set(), topicPage = 0, returnY = 0;
let queueFilter = 'All';
function deferredKey(){return draftKey()+':deferred';}
function deferred(){
  try{return JSON.parse(localStorage.getItem(deferredKey())||'{}')||{};}catch{return {};}
}
function queueVersion({record,receipt,request}) {
  return [record.sha256,receipt?.sha256,request?.sha256,project.replies.get(record.meta.id)?.[0].sha256].join(':');
}
function isDeferred(item) {
  return deferred()[item.record.meta.id] === queueVersion(item);
}
function setAside(item) {
  const saved=deferred(), id=item.record.meta.id;
  const restore=isDeferred(item);
  if(restore)delete saved[id];else saved[id]=queueVersion(item);
  try {
    localStorage.setItem(deferredKey(),JSON.stringify(saved));
    selectedId='';focusedReader=false;queueFilter='All';
    renderOverview();
    notice(restore?'Back in your queue.':'Set aside in this browser. You can restore it under Set aside.');
  } catch {notice('Could not update this queue in your browser.');}
}
const icons = {
  overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  requests:'M8 5H5v16h14V5h-3 M8 3h8v4H8z M8 14l3 3 5-6',
  review:'M21 12a9 9 0 1 1-4-7.5 M8 11l4 4 9-10',
  inbox:'M3 13 6 4h12l3 9v7H3z M3 13h5l2 3h4l2-3h5',
  report:'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6m-6 4h5',
  receive:'M12 3v13m-5-5 5 5 5-5 M4 17v4h16v-4',
  send:'M3 10 21 3l-7 18-3-8-8-3z M11 13 21 3',
  detach:'M3 8h13v13H3z M14 3h7v7 M21 3l-9 9',
  agents:'M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M2 21v-2a6 5 0 0 1 6-5h4a6 5 0 0 1 6 5v2 M17 5a4 4 0 0 1 0 7m2 3q4 1 3 6',
  history:'M3 10a9 9 0 1 1 1 7 M3 4v6h6 M12 7v5l4 2',
  settings:'M3 7h3m4 0h11 M3 17h11m4 0h3 M6 4h4v6H6z M14 14h4v6h-4z',
  menu:'M3 5h18M3 12h18M3 19h18', plus:'M12 4v16M4 12h16', close:'M5 5l14 14M19 5 5 19',
  summary:'M3 12h2m3-6v12m4-15v18m4-14v10m4-7v4',
  right:'M9 5l7 7-7 7', back:'M20 12H4m7-7-7 7 7 7',
  blocked:'M12 3 2 21h20z M12 9v5m0 3v.2',
  decision:'M21 11a9 8 0 0 1-9 8H5l1-2a9 8 0 1 1 15-6 M10 9a2 2 0 1 1 3 1.7L12 12m0 2v.2',
  waiting:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  branch:'M6 3v12m0 0c0-6 12 0 12-9 M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0'
};
function icon(name) {
  return '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+(icons[name] || icons.report)+'"/></svg>';
}
function filingKey() { return draftKey()+':topics'; }
function filings() {
  try { return JSON.parse(localStorage.getItem(filingKey()) || '{}') || {}; } catch { return {}; }
}
function resetOverview(){
  queueFilter = 'All';
  selectedId = selectedFrom = '';
  focusedReader = false;
  expandedLists.clear();
  topicPage = 0;
  $('projectSearch').value = $('scope').value = '';
  $('brief').close();
  $('briefResults').replaceChildren();
}
function agentMark(id) {
  const idx = state.config.participants.findIndex(p => p.id === id);
  const initials = label(id).trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase();
  return '<span class="avatar a'+(idx%6)+'" aria-hidden="true">'+esc(initials)+'</span>';
}
function topicTitle(key) {
  if (!key) return 'All topics';
  if (key.startsWith('@')) return label(key.slice(1))+' · Unfiled';
  return key.replace(/[-_]/g,' ').replace(/^./, c=>c.toUpperCase()).replace(/\b(csv|api|pdf|ui|ux|git|mcp)\b/gi,s=>s.toLowerCase()==='git'?'Git':s.toUpperCase());
}
function stamp(r) {
  const now = new Date(), d = new Date(r.meta.created), timeZone = state.config.timeZone;
  const day = x => x.toLocaleDateString('en-GB',{timeZone});
  const fmt = day(now) === day(d) ? {hour:'2-digit',minute:'2-digit'} :
    {day:'numeric', month:'short', ...(day(now).slice(-4)!==day(d).slice(-4) ? {year:'2-digit'} : {})};
  return '<time title="'+esc(date(r.meta.created))+'" datetime="'+esc(r.meta.created)+'">'+d.toLocaleString('en-GB',{...fmt,timeZone})+'</time>';
}
const tone = type => ({blocked:'coral', decision:'gold', review:'mint', waiting:'gold', request:'lavender', 'in progress':'blue', done:'mint', 'reported done':'mint'})[type.toLowerCase()] || 'muted';
function stateLabel(type) {
  return '<span class="state '+tone(type)+'">'+icon(type==='Request'?'requests':type.toLowerCase())+esc(type)+'</span>';
}
function renderProjectNav() {
  const c = state.config, current = $('scope').value;
  const agents = c.participants.filter(p => p.id !== c.identity);
  $('scope').innerHTML = '<option value="">All agents</option>'+agents.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.label)+'</option>').join('');
  if (agents.some(p=>p.id === current)) $('scope').value = current;
  $('agents').innerHTML = '<p class="caption">Agents</p>'+agents.map(p=>{
    const last = project.people.get(p.id)[0];
    return '<button data-agent="'+esc(p.id)+'" aria-pressed="'+(view==='overview' && current===p.id)+'" title="'+esc(p.role || p.label)+'">'+agentMark(p.id)+'<span>'+esc(p.label)+'<small>'+(last?'Last post · '+stamp(last):'No posts')+'</small></span></button>';
  }).join('');
  $('identity').innerHTML = agentMark(c.identity)+'<span>'+esc(label(c.identity))+'<small>Operator</small></span>';
  $('topicOptions').innerHTML = project.groups.filter(g=>g.topic).map(g=>'<option value="'+esc(g.topic)+'"></option>').join('');
  $('newMessage').hidden = view === 'monitor';
  $('projectTools').hidden = $('summarize').hidden = view !== 'overview';
  const syncError = state.sync?.state==='error';
  $('syncLabel').textContent = syncError ? 'Sync failed' : state.publicationHold ? 'Push paused' : state.git?.ahead ? state.git.ahead+' to push' : 'Git';
  $('syncLabel').className = syncError?'coral':'';
  document.querySelectorAll('#navigation [data-view],#navigation [data-inbox]').forEach(b=>{
    if (b.classList.contains('active')) b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  });
}
function setMenu(open) {
  $('navigation').classList.toggle('show',open);
  $('menu').setAttribute('aria-expanded',String(open));
}
function selected(r, from) {
  return ' data-source="'+esc(r.meta.id)+'" data-origin="'+esc(from)+'" aria-pressed="'+(selectedId===r.meta.id && selectedFrom===from)+'"';
}
function actionRow(item, from) {
  const {record:r,type,request} = item, m = r.meta;
  const who = m.from===state.config.identity ? 'To '+label(m.to) : label(m.from);
  return `<button class="queue-row"${selected(r,from)}>
    ${stateLabel(type)}<span class="row-copy"><b>${esc(request?.meta.title || m.title)}</b>
    <small>${['urgent','high'].includes(m.priority)?'<strong>'+esc(m.priority)+'</strong> · ':''}${esc(who)}${m.topic?' · '+esc(topicTitle(m.topic)):''}</small></span>
    ${stamp(r)}${icon('right')}</button>`;
}
function listSection(name,title,items,limit=4,controls='') {
  if (!items.length && !controls) return '';
  const shown = expandedLists.has(name) ? items : items.slice(0,limit);
  return `<section class="queue"><div class="section-title"><h3>${title} <span>${items.length}</span></h3>
    ${items.length>limit?'<button class="link" data-expand="'+name+'">'+(shown.length===limit?'Show all':'Show less')+'</button>':''}</div>
    ${controls}${shown.map(a=>actionRow(a,name)).join('')}</section>`;
}
function timeline(records,start,end) {
  // Cluster in the same time bins across rows. Blocking activity wins the colour,
  // while the count and interval still cover every event in the bin.
  const bins = new Map();
  for (const r of records) {
    const index = Math.round(12*(Date.parse(r.meta.created)-start)/Math.max(1,end-start));
    if (!bins.has(index)) bins.set(index,[]);
    bins.get(index).push(r);
  }
  const ticks=[...bins].map(([i,events])=>{
    const blocked=events.filter(r=>r.meta.status==='blocked').length;
    const color=blocked?'coral':events.some(r=>r.meta.kind==='report')?'mint':'lavender';
    const range=date(events.at(-1).meta.created)+(events.length>1?' – '+date(events[0].meta.created):'');
    const description=events.length+' event'+(events.length===1?'':'s')+' · '+range+(blocked?' · '+blocked+' blocked':'');
    return '<i class="'+color+(events.length>1?' cluster':'')+'" style="left:'+i*100/12+'%" title="'+esc(description)+'"></i>';
  }).join('');
  return '<span class="timeline" aria-hidden="true">'+ticks+'</span>';
}
function topicRow(g,start,end) {
  const r = g.lead;
  return `<button class="topic-row"${selected(r,'topics')}>
    <span class="row-copy"><b>${esc(topicTitle(g.key))}</b><small>${g.topic?'<strong class="author">'+esc(label(r.meta.from))+'</strong> · ':''}${esc(r.meta.summary || r.meta.title)}</small></span>
    <span class="topic-state"><b class="${tone(g.status)}">${g.status}</b><small>${g.reports.length} report${g.reports.length===1?'':'s'}</small></span>
    <span class="when">${timeline(g.records,start,end)}<small>${g.records.length} event${g.records.length===1?'':'s'}</small>${stamp(g.records[0])}</span>${icon('right')}</button>`;
}
function sourceLink(r) {
  return `<button class="source" data-source="${esc(r.meta.id)}"><span class="row-copy"><b>${esc(r.meta.title)}</b>
    <small>${esc(label(r.meta.from))} · ${esc(r.meta.kind)}${r.meta.session?' · '+esc(r.meta.session):''} · ${stamp(r)}</small></span>${icon('right')}</button>`;
}
function renderReader(r, matches) {
  if (!r) return '<div class="empty">Choose a message to read its source and related work.</div>';
  const m=r.meta, me=state.config.identity;
  const peer=m.from!==me && m.to!==me, own=m.from===me;
  const key=project.groupOf.get(m.id), group=project.topics.get(key);
  const related = new Map();
  function include(x){ if(x && x!==r) related.set(x.meta.id,x); }
  include(project.parents.get(m.id));
  include(project.receipts.get(m.id));
  for (const reply of project.replies.get(m.id)||[]) include(reply);
  if (group.topic) for (const x of [...group.tasks,...group.current]) include(x);
  const history=(group.topic || m.kind!=='report'?group.records:group.reports).filter(x=>x!==r && !related.has(x.meta.id) && matches(x));
  const queueItem=project.actions.find(a=>a.record.meta.id===m.id);
  const links=[...related.values()];
  const receipt=state.candidates.find(c=>c.receipt.meta.id===m.id);
  const reason=receipt ? (receipt.eligible?'Ready for review':receipt.reason) :
    m.status==='untriaged'?'Untriaged':project.receipts.has(m.id)?'Receipt received':
    m.kind==='report' && group.topic && !group.current.includes(r)?'Earlier report':m.status.replaceAll('_',' ');
  return `<div class="reader-tools">
    <button id="backQueue" class="link">${icon('back')} Back</button>
    <span>${esc(group.topic ? topicTitle(group.key) : label(m.from))}</span>
    ${queueItem?'<button class="link defer" id="defer" title="Change this queue in this browser only">'+(isDeferred(queueItem)?'Restore':'Set aside')+'</button>':''}
    ${group.reports.length?'<button class="link" data-brief-topic="'+esc(key)+'" title="Summarize this group">'+icon('summary')+' Summary</button>':''}</div>
    <div class="reader-copy">
      <div class="byline">${agentMark(m.from)}<span>${esc(label(m.from))} to ${esc(label(m.to))}<small>${esc(date(m.created))}${m.session?' · Session '+esc(m.session):''}</small></span></div>
      <h3 id="readingTitle" tabindex="-1">${inline(m.title)}</h3>
      <div class="record-state">${group.topic?'<span class="mobile-topic">'+esc(topicTitle(key))+' · </span>':''}${esc(m.kind)} · ${esc(reason)}${peer?' · Read only':''}</div>
      <div class="body">${body(r.body,r,own)}</div>
      ${m.next?'<p class="next"><b>Next step</b>'+esc(m.next)+'</p>':''}
      ${receipt?receiptReview(receipt):own && m.kind!=='receipt'?ownerTools(r):''}
      ${m.kind==='report' && !m.topic?'<form id="fileTopic"><label>File in this browser</label><div class="pair"><input aria-label="Local topic" list="topicOptions" maxlength="64" pattern="[a-z][a-z0-9_\\-]{0,63}" placeholder="topic-name" value="'+esc(filings()[m.id]||'')+'"><button>Apply</button></div></form>':''}
      ${links.length?'<h4>Related work</h4>'+links.map(sourceLink).join(''):''}
      ${m.to===me && m.kind!=='receipt'?inlineReply(r):''}
      ${history.length?'<h4>'+(group.topic?'Topic history':m.kind==='report'?'Other unfiled reports':'Other messages')+' · '+history.length+'</h4>'+history.slice(0,(topicPage+1)*10).map(sourceLink).join('')+(history.length>(topicPage+1)*10?'<button id="moreSources">Show more</button>':''):''}
    </div>`;
}

function renderOverview() {
  const agent = $('scope').value, q = $('projectSearch').value.trim().toLowerCase();
  const matches = r => {
    const m=r.meta;
    return (!agent || m.from===agent || m.to===agent) && (!q || [m.title, m.from, m.to, label(m.from), label(m.to),
      m.topic, topicTitle(project.groupOf.get(m.id)), m.summary, m.next, m.session, m.id, r.body].join(' ').toLowerCase().includes(q));
  };
  const filter = a => matches(a.record);
  const active = [], setAsideItems = [], saved=deferred();
  for(const item of project.actions.filter(filter)) {
    (saved[item.record.meta.id]===queueVersion(item)?setAsideItems:active).push(item);
  }
  const options = new Map([['All',active],...['Decision','Blocked','Request','Review'].map(t=>[t,active.filter(a=>a.type===t)]),['Set aside',setAsideItems]]);
  if(!options.get(queueFilter)?.length)queueFilter='All';
  const attention = options.get(queueFilter), observed = project.observed.filter(filter), following = project.following.filter(filter);
  const controls = active.length>4 || setAsideItems.length ? '<div class="queue-filters">'+[...options].map(([key,items])=>
    items.length || key==='All'?'<button data-queue="'+key+'" aria-pressed="'+(key===queueFilter)+'">'+key+' '+items.length+'</button>':'').join('')+'</div>':'';
  const groups = project.groups.flatMap(g=>{
    const records=(g.topic?g.records:g.reports).filter(matches);
    if (!records.length) return [];
    const reports=records.filter(r=>r.meta.kind==='report');
    return [{...g,records,reports,lead:matches(g.lead)?g.lead:reports[0]||records[0]}];
  });
  const resultRecords = project.records.filter(matches);
  const results = q ? resultRecords.map(record=>({record,type:record.meta.kind})) : [];
  const fallback = results[0]?.record || attention[0]?.record || observed[0]?.record || groups[0]?.lead || following[0]?.record || resultRecords[0];
  if (!project.byId.has(selectedId)) {
    selectedId=fallback?.meta.id || '';
    selectedFrom=results.length?'results':attention.length?'actions':observed.length?'observed':groups.length?'topics':'following';
    focusedReader=false;
  }
  const r=project.byId.get(selectedId);
  const start = Date.parse(resultRecords.at(-1)?.meta.created), end = Date.parse(resultRecords[0]?.meta.created);
  const shortened = !expandedLists.has('topics') && groups.length>8;
  const shown = shortened?groups.slice(0,8):groups;
  const old = $('reader'), position = old?.dataset.sourceId===selectedId ? old.scrollTop : 0;
  $('feed').innerHTML = `<div class="workspace-grid ${focusedReader?'reading':''}">
    <div class="worklist">
      ${listSection('results','Search results',results,6)}
      ${listSection('actions',queueFilter==='Set aside'?'Set aside locally':'Needs your attention',attention,4,controls) || (!q?'<div class="quiet">'+icon('review')+'No decisions, blockers or reviews for you.</div>':'')}
      ${listSection('observed','Blocked between agents',observed,2)}
      <section class="topics"><div class="section-title"><h3>Work by topic <span>${groups.length}</span></h3>
        ${groups.length>8?'<button class="link" data-expand="topics">'+(shortened?'Show all':'Show less')+'</button>':''}</div>
        ${shown.map(g=>topicRow(g,start,end)).join('') || '<p class="hint">No topics match this view.</p>'}
        ${shown.length?'<div class="legend"><span>Activity · '+rangeLabel(start,end)+'</span><span class="mint">Reports</span><span class="lavender">Messages</span><span class="coral">Blocked</span></div>':''}
        ${groups.some(g=>!g.topic)?'<p class="hint">Unfiled reports are grouped by sender. Open a report to file it locally.</p>':''}
      </section>
      ${listSection('following','Still open',following,3)}
      ${!resultRecords.length?'<button id="clearProject">Clear search and agent filter</button>':''}
    </div>
    <section id="reader" aria-label="Message detail" data-source-id="${esc(selectedId)}">${renderReader(r,matches)}</section>
  </div>`;
  $('reader').scrollTop=position;
}
function rangeLabel(start,end){
  const zone={timeZone:state.config.timeZone};
  const sameDay=new Date(start).toLocaleDateString('en-GB',zone)===new Date(end).toLocaleDateString('en-GB',zone);
  const format=new Intl.DateTimeFormat('en-GB',{...zone,day:'numeric',month:'short',...(sameDay?{hour:'2-digit',minute:'2-digit'}:{year:'numeric'})});
  return format.formatRange(start,end);
}
function filterOverview(){
  queueFilter='All';
  selectedId='';
  focusedReader=false;
  topicPage=0;
  expandedLists.clear();
  renderProjectNav();
  renderOverview();
}
function markRead(r) {
  if (!r || r.meta.to!==state.config.identity) return;
  messageRead[r.meta.id]=messageSeen[r.meta.id]=r.sha256;
  try {
    localStorage.setItem(seenKey(state)+':read',JSON.stringify(messageRead));
    localStorage.setItem(seenKey(state),JSON.stringify(messageSeen));
  } catch { notice('Reading status could not be saved in this browser.'); }
}
function selectRecord(id, origin) {
  if(!project.byId.has(id)) return;
  if (view!=='overview') {
    resetOverview();
    view='overview';
    render();
  }
  if (!focusedReader) returnY=scrollY;
  selectedId=id;
  if (origin) selectedFrom=origin;
  focusedReader=true;
  topicPage=0;
  markRead(project.byId.get(id));
  renderOverview();
  $('reader').scrollTop=0;
  $('readingTitle')?.focus({preventScroll:true});
  if (matchMedia('(max-width: 1000px)').matches) window.scrollTo(0,0);
}
function showBrief(key) {
  $('briefScope').innerHTML = '<option value="">Entire project</option>'+
    [...project.people.keys()].map(id=>'<option value="agent:'+id+'">'+esc(label(id))+'</option>').join('')+
    project.groups.map(g=>'<option value="topic:'+esc(g.key)+'">'+esc(topicTitle(g.key))+'</option>').join('');
  $('briefScope').value = key ? 'topic:'+key : $('scope').value?'agent:'+$('scope').value:'';
  if (!$('briefScope').value) $('briefScope').value='';
  $('briefMode').value = key?'latest':'attention';
  $('briefQuery').value='';
  renderBrief();
  $('brief').showModal();
}
function renderBrief() {
  const [kind,key]=$('briefScope').value.split(':');
  const results=projection.brief(project,{ mode:$('briefMode').value, group:kind==='topic'?key:null,
    agent:kind==='agent'?key:null, query:$('briefQuery').value });
  $('briefResults').innerHTML=results.map(x=>{
    const r=project.byId.get(x.id);
    const topic = project.groupOf.get(x.id);
    return `<section><strong>${esc(topicTitle(topic))}</strong> · <b class="${tone(x.label)}">${esc(x.label)}</b>
      <p>${esc(x.detail)}</p>${x.next?'<p>Next · '+esc(x.next)+'</p>':''}${sourceLink(r)}</section>`;
  }).join('')||'<p class="hint">No matching sources. Change the scope or summary type.</p>';
}
function closeComposer(){
  saveDraft();
  composeOpen=false;
  render();
  $('newMessage').focus();
}
function initOverview(){
  document.querySelectorAll('[data-icon]').forEach(b=>b.insertAdjacentHTML('afterbegin',icon(b.dataset.icon)));
  $('menu').onclick=()=>setMenu(!$('navigation').classList.contains('show'));
  $('closeCompose').onclick=closeComposer;
  $('projectSearch').oninput=filterOverview;
  $('scope').onchange=filterOverview;
  $('summarize').onclick=()=>showBrief();
  $('briefForm').onsubmit=e=>{e.preventDefault();renderBrief();};
  $('briefForm').onchange=renderBrief;
  $('closeBrief').onclick=()=>$('brief').close();
  $('feed').addEventListener('submit',e=>{
    if(e.target.id!=='fileTopic')return;
    e.preventDefault();
    const topic=e.target.querySelector('input').value.trim(), data=filings();
    if(topic)data[selectedId]=topic;else delete data[selectedId];
    try{localStorage.setItem(filingKey(),JSON.stringify(data));render();notice(topic?'Filed locally under '+topic+'.':'Local topic removed.');}
    catch {notice('Could not save this topic in the browser.');}
  });
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape' || document.querySelector('dialog[open]'))return;
    if($('navigation').classList.contains('show')){setMenu(false);$('menu').focus();}
    else if($('syncPanel').open || $('branchPanel').open){$('syncPanel').open=$('branchPanel').open=false;}
    else if(!$('compose').hidden)closeComposer();
    else if(focusedReader && matchMedia('(max-width:1000px)').matches)$('backQueue')?.click();
  });
  document.addEventListener('click',e=>{
    if(!e.target.closest('#navigation,#menu'))setMenu(false);
    if(!e.target.closest('#syncPanel'))$('syncPanel').open=false;
    const b=e.target.closest('button');
    if(!b)return;
    const d=b.dataset;
    if(b.id==='defer'){
      const item=project.actions.find(a=>a.record.meta.id===selectedId);
      if(item)setAside(item);
    }
    if(d.queue){
      selectedId='';topicPage=0;queueFilter=d.queue;
      expandedLists.delete('actions');renderOverview();
      document.querySelector('[data-queue][aria-pressed=true]')?.focus({preventScroll:true});
    }
    if(d.agent){
      const on=$('scope').value===d.agent && view==='overview';
      view='overview';resetOverview();$('scope').value=on?'':d.agent;setMenu(false);render();scrollTo(0,0);
    }
    if(d.expand){
      expandedLists.has(d.expand)?expandedLists.delete(d.expand):expandedLists.add(d.expand);
      renderOverview();document.querySelector('[data-expand="'+d.expand+'"]')?.focus({preventScroll:true});
    }
    if(d.source){$('brief').close();selectRecord(d.source,d.origin);}
    if(d.briefTopic)showBrief(d.briefTopic);
    if(b.id==='moreSources'){topicPage++;renderOverview();}
    if(b.id==='backQueue'){
      focusedReader=false;renderOverview();scrollTo(0,returnY);
      document.querySelector('.worklist [aria-pressed=true]')?.focus({preventScroll:true});
    }
    if(b.id==='clearProject'){resetOverview();render();}
  });
}
