'use strict';
/* Pages: AI cleaner, analytics, automations, team, activity. */

/* ---------- AI data cleaner (server-side rules + Claude) ---------- */
const KIND={duplicate:['Duplicate records','Merge'],missing:['Missing information','Flag'],format:['Format inconsistencies','Fix'],invalid:['Invalid values','Fix or flag']};
async function loadCleaner(){const [p,r]=await Promise.all([GET('/cleaner/preview'),GET('/cleaner/runs')]);ui.prev=p;ui.runs=r.runs}
function pCleaner(){const I=ui.prev||{counts:{},total:0,issues:0,accuracy:100},C=I.counts,last=(ui.runs||[])[0];
  const card=(k,color,title,unit,desc)=>`<div class="card issue"><div class="t"><i style="background:${color}"></i>${title}</div><div class="n">${C[k]||0} ${unit}</div><p>${desc}</p><div><button class="btn sm" data-act="review" data-a="${k}" ${can('cleaner.run')?'':'disabled'}>Review issues →</button></div></div>`;
  return `<div class="ph"><div><h1>AI data cleaner</h1><p class="sub">Find duplicates, repair formatting and improve data accuracy with rule-based checks and AI.</p></div></div>
  ${S.caps.ai?`<div class="banner info">AI analysis is on (Claude). Record values are sent to the Anthropic API when you run an analysis.</div>`:`<div class="banner">AI suggestions are off because <code>ANTHROPIC_API_KEY</code> is not set on the server. Rule-based checks (duplicates, missing data, formats, invalid values) still work.</div>`}
  <div class="card" style="margin-bottom:16px"><h2>Workspace data health</h2><p class="xs" style="margin:6px 0 18px">${I.total} records scanned, ${I.issues} ${I.issues===1?'record has':'records have'} something to improve.</p>
   <div class="rowf"><div style="font-size:34px;font-weight:700">${I.accuracy.toFixed(1)}%</div><div style="flex:1;min-width:200px"><div class="bar"><i style="width:${I.accuracy}%"></i></div><div class="xs" style="margin-top:8px">${I.accuracy>=97?'Excellent':I.accuracy>=90?'Good':'Needs attention'}</div></div></div></div>
  <div class="grid g2">
   ${card('duplicate','var(--warn)','Duplicate records','potential matches','Same email or phone as another record')}
   ${card('missing','var(--accent)','Missing information','empty fields','Records without a name, email or phone')}
   ${card('format','var(--accent2)','Format inconsistencies','formatting issues','Name casing and phone formats')}
   ${card('invalid','var(--bad)','Invalid values','suspicious values','Bad emails, mistyped domains, unreadable phones')}</div>
  <div class="card auto"><span class="ico">✦</span><div class="info"><b>Cleanup assistant</b><p>${last?`Last run ${fmtDay(last.created_at)} (${last.mode==='ai'?'rules + AI':'rules'}), ${last.status}.`:'Preview every suggested fix before anything changes. Your data is snapshotted first and you can undo.'}</p></div>
    ${last&&last.status==='applied'&&can('cleaner.apply')?'<button class="btn" data-act="undorun" data-a="'+last.id+'">Undo last run</button>':''}
    ${can('cleaner.run')?`<button class="btn pri" data-act="analyze">${S.caps.ai?'Run analysis with AI':'Run analysis'}</button>`:''}</div>`}
async function runAnalysis(btn,filter){const j=await POST('/cleaner/analyze',{ai:S.caps.ai?true:false});ui.run=j;
  if(j.summary.aiError)toast('AI step failed: '+j.summary.aiError+'. Showing rule-based results.','err');
  await loadCleaner();$('#view').innerHTML=pCleaner();suggestionModal(filter)}
function suggestionModal(filter){const run=ui.run;if(!run)return;
  const L=run.suggestions.filter(s=>!filter||s.type===filter);
  const verb=s=>s.action==='merge'?'Merge into '+s.keep:s.action==='flag'?'Flag for review':'Change';
  const row=s=>`<label class="sug"><input type="checkbox" data-sug="${s.id}" ${s.confidence>=.8?'checked':''} aria-label="Apply this suggestion"><div><b>${esc(s.label)}</b> <span class="xs">#${esc(s.code)}</span>${s.source==='ai'?'<span class="ai">AI</span>':''}
    <small>${esc(s.reason)}${s.from!==undefined&&s.to!==undefined?` · <span class="arrow">${esc(s.from||'(empty)')} → <b>${esc(s.to)}</b></span>`:''}</small></div><span class="xs">${verb(s)}</span></label>`;
  modal(filter?KIND[filter][0]:'Suggested fixes',L.length?`<p class="sub" style="margin-bottom:10px">${L.length} suggestion${L.length===1?'':'s'}. Nothing changes until you apply. A backup snapshot is taken first and you can undo the run.</p><div id="suglist">${L.map(row).join('')}</div>`:'<p class="empty">Nothing to fix here. Your data looks clean.</p>',
    (L.length&&can('cleaner.apply')?'<button class="btn" data-act="sugall">Select all</button><button class="btn pri" data-act="applysug">Apply selected</button>':'')+'<button class="btn" data-act="close">Close</button>')}
async function applySuggestions(btn){const ids=$$('[data-sug]:checked').map(c=>c.dataset.sug);if(!ids.length){toast('Select at least one suggestion','err');return}
  const j=await POST('/cleaner/runs/'+ui.run.id+'/apply',{ids});closeModal();ui.run=null;
  toast(`Applied ${j.applied} fix${j.applied===1?'':'es'}`+(j.stale?` · ${j.stale} skipped because the record changed`:''));
  await Promise.all([loadRecords(),loadStats(),loadCleaner()]);render()}

/* ---------- analytics ---------- */
function pAnalytics(){const n=+ui.ar,cur=series(n,0),prev=series(n,n),st=S.stats||{byCategory:{},withIssues:0};
  const sum=(a,i)=>a.reduce((x,y)=>x+y[i],0),pc=(a,b)=>((a-b)/b*100);
  const proc=sum(cur,0),pp=sum(prev,0),done=sum(cur,1),pd=sum(prev,1),rate=proc?done/proc*100:null;
  const d=(v,inv)=>`<div class="${(inv?v<0:v>=0)?'up':'warnc'}" style="font-size:12px">${v>=0?'+':''}${v.toFixed(1)}% vs previous period</div>`;
  const dd=(a,b)=>b?d(pc(a,b)):'<div class="xs">No earlier data to compare</div>';
  const lb=cur.map((_,i)=>dayLabel(n-1-i)),cats=CATS.map(c=>[c,st.byCategory[c]||0]),ct=cats.reduce((a,c)=>a+c[1],0)||1;
  const kpi=(l,v,dl)=>`<div class="card"><div class="xs">${l}</div><div style="font-size:30px;font-weight:700;margin:14px 0 8px;font-variant-numeric:tabular-nums">${v}</div>${dl}</div>`;
  return `<div class="ph"><div><h1>Analytics &amp; reports</h1><p class="sub">Understand your team's throughput, data quality and operational trends.</p></div></div>
  <div class="card" style="margin-bottom:16px"><div class="ch"><div><h2>Processing performance</h2><p>Record throughput over the last ${n} days <span style="color:var(--accent)">■ added</span> <span style="color:var(--accent2)">■ completed</span></p></div>
    <select id="ar" style="width:auto" aria-label="Range">${opts([[7,'Last 7 days'],[14,'Last 14 days'],[30,'Last 30 days'],[90,'Last 90 days']],n)}</select></div>${barChart(cur,lb)}</div>
  <div class="grid g4">${kpi('Records added',proc.toLocaleString(),dd(proc,pp))}${kpi('Completed',done.toLocaleString(),dd(done,pd))}${kpi('Completion rate',rate==null?'—':rate.toFixed(1)+'%','<div class="xs">of records added</div>')}${kpi('Records with issues',st.withIssues||0,'<div class="xs">missing data or flagged</div>')}</div>
  <div class="grid g2"><div class="card"><h2 style="margin-bottom:16px">Records by category</h2><div class="rowf">${donut(cats)}<div class="legend">${cats.map((c,i)=>`<div><i style="background:${['var(--accent)','var(--accent2)','var(--muted)'][i]}"></i>${c[0]} <b>${(c[1]/ct*100).toFixed(0)}%</b> <span class="xs">(${c[1]})</span></div>`).join('')}</div></div></div>
   <div class="card"><h2>Export report</h2><p class="sub" style="margin:8px 0 18px">Build a shareable snapshot of your workspace metrics.</p><div class="rowf" style="gap:10px"><button class="btn" data-act="summary">Copy summary</button>${can('export')?'<a class="btn pri" href="/api/export.csv" download>Download CSV</a><a class="btn" href="/api/export.json" download>Download JSON</a>':''}</div></div></div>`}

/* ---------- automations ---------- */
async function loadAutos(){const j=await GET('/automations');S.auto=j.automations}
const TRIG=[['record.created','When a record is created'],['record.updated','When a record is updated'],['record.status_changed','When a status changes'],['schedule','On a schedule']];
const ACT=[['set_status','Set status'],['assign_owner','Assign owner'],['slack','Send Slack message'],['email','Send email'],['webhook','Call a webhook URL'],['sheet_sync','Sync to Google Sheets'],['run_cleaner','Run data cleaner (schedule only)']];
const WD=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function describeAuto(a){const t=a.trigger,w=t.where||{},f=Object.entries(w).map(([k,v])=>k==='owner'?'owner '+(v==='none'?'is unassigned':'is '+ownerName(v)):`${k} is ${v}`).join(', ');
  const when=t.type==='schedule'?(t.schedule.every==='hourly'?'Every hour':t.schedule.every==='daily'?'Every day at '+t.schedule.time:'Every '+WD[t.schedule.weekday]+' at '+t.schedule.time):TRIG.find(x=>x[0]===t.type)[1]+(t.to?' to '+t.to:'');
  return when+(f?' ('+f+')':'')}
const actLabel=x=>({set_status:'Set status → '+x.status,assign_owner:'Assign → '+(x.owner_id==='round_robin'?'round robin':ownerName(x.owner_id)),slack:'Slack message',email:'Email '+x.to,webhook:'Webhook',sheet_sync:'Sync Google Sheets',run_cleaner:'Run cleaner'}[x.type]);
function pAuto(){return `<div class="ph"><div><h1>Automations</h1><p class="sub">Create reliable workflows for repetitive data tasks without writing code.</p></div></div>
  <div class="card ch" style="align-items:center"><div><h2>Automate repetitive work</h2><p>Triggers run in the background, with a loop guard and a run log. Times use ${esc(S.ws.settings.timezone||'UTC')}.</p></div>${can('automations.manage')?'<button class="btn pri" data-act="newauto">＋ New automation</button>':''}</div>
  <div style="display:flex;flex-direction:column;gap:14px">${S.auto.map(a=>`<div class="card"><div style="display:flex;gap:16px;align-items:flex-start"><span class="ico" style="border-radius:50%">✦</span><div style="flex:1;min-width:0"><h2>${esc(a.name)}</h2><p class="sub" style="margin:4px 0">${esc(describeAuto(a))}</p>
    <div class="flow">${a.actions.map(actLabel).map(esc).join(' → ')}</div>
    <p class="xs" style="margin:8px 0 0">${a.last?`Last run ${fmtDay(a.last.created_at)}: <span class="pill ${a.last.status==='success'?'Active':a.last.status==='partial'?'Paused':'Flagged'}">${a.last.status}</span>`:'Not run yet'}${a.next_run_at&&a.enabled?` · Next run ${fmtDay(a.next_run_at)} ${fmtTime(a.next_run_at)}`:''}</p></div>
    ${can('automations.manage')?`<button class="pill ${a.enabled?'Active':'Paused'}" style="border:0;cursor:pointer" data-act="toggleauto" data-a="${a.id}" aria-label="Toggle ${esc(a.name)}">${a.enabled?'Active':'Paused'}</button><button class="dots" data-act="automenu" data-a="${a.id}" aria-label="Actions for ${esc(a.name)}">•••</button>`:`<span class="pill ${a.enabled?'Active':'Paused'}">${a.enabled?'Active':'Paused'}</span>`}</div></div>`).join('')||'<div class="card empty">No automations yet. Create one to assign owners, change statuses, or send Slack and email alerts automatically.</div>'}</div>`}
let AD=null;
const newAD=()=>({id:null,name:'',trigger:{type:'record.created',where:{},to:'',schedule:{every:'daily',time:'09:00',weekday:1}},actions:[{type:'set_status',status:'In review'}]});
function actFields(a,i){const m=ownerOpts();switch(a.type){
  case 'set_status':return `<select data-ai="${i}" data-k="status">${opts(STATUSES,a.status)}</select>`;
  case 'assign_owner':return `<select data-ai="${i}" data-k="owner_id">${opts([['round_robin','Round robin (least loaded)'],...m],a.owner_id,'Choose…')}</select>`;
  case 'slack':return `<textarea data-ai="${i}" data-k="text" placeholder="e.g. New record {{record.name}} ({{record.id}}) needs review" style="min-height:70px">${esc(a.text)}</textarea>`;
  case 'email':return `<select data-ai="${i}" data-k="to">${opts([['owner','The record owner'],['creator','The record creator']],a.to)}</select><input class="inp" data-ai="${i}" data-k="subject" placeholder="Subject" value="${esc(a.subject)}" style="margin-top:8px"><textarea data-ai="${i}" data-k="text" placeholder="Message, supports {{record.name}}" style="min-height:70px;margin-top:8px">${esc(a.text)}</textarea>`;
  case 'webhook':return `<input class="inp" data-ai="${i}" data-k="url" placeholder="https://example.com/hook" value="${esc(a.url)}">`;
  default:return `<span class="xs">No settings needed.</span>`}}
function autoForm(){const t=AD.trigger,w=t.where;
  return `<div class="frm"><div class="full"><label class="f" for="ad-name">Name</label><input class="inp" id="ad-name" data-v="req" data-f="name" placeholder="e.g. Route new suppliers to review" value="${esc(AD.name)}"><div class="fmsg" id="ad-name-msg"></div></div>
  <div><label class="f" for="ad-trig">When</label><select id="ad-trig" data-adt="type">${opts(TRIG,t.type)}</select></div>
  ${t.type==='record.status_changed'?`<div><label class="f" for="ad-to">Changed to</label><select id="ad-to" data-adt="to">${opts(STATUSES,t.to,'Any status')}</select></div>`:''}
  ${t.type==='schedule'?`<div><label class="f">Repeat</label><select data-ads="every">${opts([['hourly','Every hour'],['daily','Every day'],['weekly','Every week']],t.schedule.every)}</select></div>
    <div><label class="f">${t.schedule.every==='hourly'?'At minute':'At time'}</label><input class="inp" type="${t.schedule.every==='hourly'?'text':'time'}" data-ads="time" value="${esc(t.schedule.every==='hourly'?':'+t.schedule.time.slice(3):t.schedule.time)}" ${t.schedule.every==='hourly'?'readonly':''}></div>
    ${t.schedule.every==='weekly'?`<div><label class="f">On</label><select data-ads="weekday">${opts(WD.map((d,i)=>[i,d]),t.schedule.weekday)}</select></div>`:''}`:''}
  <div class="full"><label class="f">Only for records where (optional)</label><div class="rowline" style="margin:0"><select data-adw="status" aria-label="Status">${opts(STATUSES,w.status,'Any status')}</select><select data-adw="category" aria-label="Category">${opts(CATS,w.category,'Any category')}</select><select data-adw="owner" aria-label="Owner">${opts([['none','Unassigned'],...ownerOpts()],w.owner,'Any owner')}</select></div></div></div>
  <h3 style="margin:18px 0 8px;font-size:14px">Then</h3>
  ${AD.actions.map((a,i)=>`<div class="sgrp"><div class="rowline" style="margin-bottom:8px"><select data-ai="${i}" data-k="type" aria-label="Action">${opts(ACT.filter(x=>x[0]!=='run_cleaner'||t.type==='schedule'),a.type)}</select><button class="btn sm danger fit" data-act="adrm" data-a="${i}" ${AD.actions.length<2?'disabled':''} aria-label="Remove action">Remove</button></div>${actFields(a,i)}</div>`).join('')}
  <button class="btn sm" data-act="adadd">＋ Add action</button>
  <p class="xs" style="margin-top:12px">Placeholders: <code>{{record.name}}</code> <code>{{record.id}}</code> <code>{{record.email}}</code> <code>{{owner.name}}</code> <code>{{count}}</code></p>`}
function openAutoBuilder(a){AD=a?JSON.parse(JSON.stringify(a)):newAD();if(a){AD.trigger.to=AD.trigger.to||'';AD.trigger.schedule=AD.trigger.schedule||{every:'daily',time:'09:00',weekday:1}}
  modal(AD.id?'Edit automation':'New automation','<div id="adbody"></div>','<button class="btn" data-act="close">Cancel</button><button class="btn pri" data-act="saveauto">Save automation</button>');renderAD()}
const renderAD=()=>{const b=$('#adbody');if(b)b.innerHTML=autoForm()};
async function saveAuto(){const name=$('#ad-name');AD.name=name.value;if(!vform($('#adbody')))return;
  const t=AD.trigger,body={name:AD.name.trim(),trigger:{type:t.type,where:Object.fromEntries(Object.entries(t.where).filter(([,v])=>v)),...(t.type==='record.status_changed'&&t.to?{to:t.to}:{}),...(t.type==='schedule'?{schedule:t.schedule}:{})},actions:AD.actions};
  try{if(AD.id)await PATCH('/automations/'+AD.id,body);else await POST('/automations',body);closeModal();await loadAutos();toast('Automation saved');render()}catch(e){if(e.fields&&e.fields.name)showFieldErrors($('#adbody'),{name:e.fields.name});else handleErr(e)}}

/* ---------- team ---------- */
const ACC={owner:'Owner · full control',admin:'Admin · manage team & integrations',editor:'Editor · edit records',reviewer:'Reviewer · change status only',viewer:'Viewer · read only'};
function pTeam(){const mg=can('team.manage'),on=new Set(S.online);
  return `<div class="ph"><div><h1>Team &amp; permissions</h1><p class="sub">Invite teammates and control exactly what each person can access. Changes apply immediately.</p></div></div>
  <div class="card ch" style="align-items:center"><div><h2>Your workspace team</h2><p>Manage access, roles and collaboration across your organization.</p></div>${mg?'<button class="btn pri" data-act="invite">＋ Invite member</button>':''}</div>
  <div class="card" style="margin-bottom:16px"><div class="ch"><div><h2>Members</h2><p>${S.team.length} member${S.team.length===1?'':'s'} · ${S.team.filter(m=>on.has(m.id)).length} online now</p></div></div><div class="tw"><table><thead><tr><th>Member</th><th>Role</th><th>Last active</th><th>Access</th><th></th></tr></thead><tbody>
  ${S.team.map(m=>{const me=m.id===S.me.id,edit=mg&&!me&&m.role!=='owner'&&(S.role==='owner'||(m.role!=='admin'));
    return `<tr><td><div class="mrow"><span class="av" style="background:var(--soft);color:var(--fg)">${esc(m.ini)}</span><div>${esc(m.name)}${me?' <span class="xs">(you)</span>':''}<small class="xs">${esc(m.email)}</small></div></div></td>
    <td>${edit?`<select data-role="${m.id}" aria-label="Role for ${esc(m.name)}" style="width:auto">${opts(S.role==='owner'?['admin','editor','reviewer','viewer']:['editor','reviewer','viewer'],m.role)}</select>`:`<span style="text-transform:capitalize">${m.role}</span>`}</td>
    <td class="m"><span class="${on.has(m.id)?'online':'offline'}" title="${on.has(m.id)?'Online':'Offline'}"></span> ${on.has(m.id)?'Online now':m.last_active_at?fmtDay(m.last_active_at):'—'}</td><td class="m">${esc(ACC[m.role]||'')}</td>
    <td>${me&&m.role!=='owner'?`<button class="btn sm danger" data-act="leave">Leave</button>`:edit?`<button class="dots" data-act="memmenu" data-a="${m.id}" aria-label="Actions for ${esc(m.name)}">•••</button>`:me&&m.role==='owner'&&S.team.length>1?`<button class="btn sm" data-act="transfer">Transfer ownership</button>`:''}</td></tr>`}).join('')}</tbody></table></div></div>
  ${mg&&S.invites.length?`<div class="card"><div class="ch"><div><h2>Pending invitations</h2><p>Links expire after 7 days and only work for the invited email.</p></div></div>${S.invites.map(i=>`<div class="li"><div><b>${esc(i.email)}</b><small>${i.role} · expires ${fmtDay(i.expires_at)}</small></div><button class="btn sm danger" data-act="revinv" data-a="${i.id}">Revoke</button></div>`).join('')}</div>`:''}`}

/* ---------- activity ---------- */
const ATYPES=['Created','Updated','Edit','Import','Export','AI','Automation','Integration','Backup','Security','Settings'];
function pActivity(){return `<div class="ph"><div><h1>Activity log</h1><p class="sub">See who changed what, when it happened and where to investigate.</p></div></div>
  <div class="card"><div class="ch"><div><h2>Workspace activity</h2><p>A complete audit trail of changes and actions. Updates live.</p></div><div class="filters" style="margin:0"><select id="alog" aria-label="Type" style="width:auto">${opts(ATYPES,ui.alog,'All types')}</select><select id="arange" aria-label="Range" style="width:auto">${opts([['1','Last 24 hours'],['7','Last 7 days'],['30','Last 30 days'],['365','Last year']],ui.arange)}</select></div></div><div class="tl" id="tl"></div></div>`}
function actList(){const cut=Date.now()-(+ui.arange)*DAY,L=S.activity.filter(a=>a.created_at>=cut&&(!ui.alog||a.type===ui.alog)).sort((a,b)=>b.created_at-a.created_at).slice(0,200);
  $('#tl').innerHTML=L.map(a=>`<div class="ti"><span class="pt"></span><span class="tm">${fmtAct(a.created_at)}</span><div><b>${esc(a.title)}</b><small>${esc(a.detail)}</small></div><span class="who">${esc(a.actor)}</span><span><span class="pill">${esc(a.type)}</span></span></div>`).join('')||'<div class="empty">No activity in this range yet.</div>'}
