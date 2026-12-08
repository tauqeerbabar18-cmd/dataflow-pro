'use strict';
/* Settings: every control here is backed by the server. Nothing is a cosmetic toggle. */
const STABS=[['general','General'],['profile','Profile & password'],['notif','Notifications'],['security','Security & login'],['data','Data & trash'],['integ','Integrations'],['backup','Backup & recovery']];
const ST={};
const srow=(t,s,c)=>`<div class="srow"><div><b>${t}</b><small>${s}</small></div>${c}</div>`;
const tog=(k,on,dis)=>`<button class="tog ${on?'on':''}" data-act="tog" data-a="${k}" role="switch" aria-checked="${!!on}" aria-label="${k}" ${dis?'disabled':''}></button>`;
const TZ=['UTC','Asia/Karachi','Asia/Dubai','Asia/Kolkata','Europe/London','Europe/Berlin','America/New_York','America/Chicago','America/Los_Angeles','Asia/Singapore','Australia/Sydney'];
const notifPrefs=()=>({flagged:true,import:true,automation:false,digest:false,...((S.me.prefs||{}).notifications||{})});
function pPrefs(){return `<div class="ph"><div><h1>Settings</h1><p class="sub">Configure workspace preferences, security, notifications and integrations.</p></div></div>
  <div class="setgrid"><div class="card"><h2 style="margin-bottom:12px">Settings</h2><div class="snav">${STABS.map(t=>`<button class="${ui.stab===t[0]?'on':''}" data-act="stab" data-a="${t[0]}">${t[1]}</button>`).join('')}</div></div><div class="card" id="sbody"><div class="skel" style="width:60%"></div></div></div>`}
async function loadTab(){const b=$('#sbody');if(!b)return;
  try{
    if(ui.stab==='security'){const[s]=await Promise.all([GET('/auth/sessions')]);ST.sessions=s.sessions}
    if(ui.stab==='integ'){const r=await Promise.all([can('integrations.manage')?GET('/webhooks'):null,can('integrations.manage')?GET('/integrations/slack'):null,can('integrations.manage')?GET('/integrations/google'):null]);[ST.hooks,ST.slack,ST.google]=r}
    if(ui.stab==='backup'){ST.backups=can('backup.manage')?await GET('/backups'):null}
    if(ui.stab==='data'){ST.trash=can('records.delete')?(await GET('/trash')).records:[]}
  }catch(e){handleErr(e)}
  if($('#sbody'))$('#sbody').innerHTML=settingsBody()}
function settingsBody(){const w=S.ws.settings,ws=can('settings.write');switch(ui.stab){
 case 'general':return `<h2>Workspace preferences</h2><p class="sub" style="margin:4px 0 8px">Customize how your DataFlow workspace looks and behaves.</p>
  ${srow('Workspace name','Visible to everyone in your team.',`<div style="width:min(240px,100%)">${fld('s-ws','',{rule:'wsname',value:S.ws.name,f:'name',ro:!ws})}</div>`)}
  ${srow('Appearance','Your personal interface theme.',`<div class="seg"><button class="${theme()==='dark'?'on':''}" data-act="theme" data-a="dark">● Dark</button><button class="${theme()==='light'?'on':''}" data-act="theme" data-a="light">○ Light</button></div>`)}
  ${srow('Time zone','Used for schedules and daily charts.',`<select id="s-tz" ${ws?'':'disabled'}>${opts(TZ.includes(w.timezone)?TZ:[w.timezone,...TZ],w.timezone)}</select>`)}
  ${srow('Date format','How dates are shown across the app.',`<select id="s-df" ${ws?'':'disabled'}>${opts(['Mon DD, YYYY','DD/MM/YYYY','YYYY-MM-DD'],w.dateFormat)}</select>`)}
  ${srow('Session timeout','Sign everyone out after inactivity.',`<select id="s-to" ${ws?'':'disabled'}>${opts([[0,'Never (14 day limit)'],[15,'15 minutes'],[30,'30 minutes'],[60,'1 hour'],[240,'4 hours']],w.sessionTimeoutMin)}</select>`)}
  ${ws?'<div class="macts"><button class="btn pri" data-act="saveset">Save changes</button></div>':'<p class="xs">Only admins can change workspace settings.</p>'}`;
 case 'profile':return `<h2>Profile &amp; password</h2>
  ${srow('Display name','Shown on records and in activity.',`<div style="width:min(240px,100%)">${fld('p-name','',{rule:'name',value:S.me.name,f:'name',auto:'name'})}</div>`)}
  ${srow('Email','Your sign-in address.',`<div style="width:min(240px,100%)"><input class="inp" value="${esc(S.me.email)}" readonly aria-label="Email"></div>`)}
  <div class="macts"><button class="btn pri" data-act="saveprof">Save profile</button></div>
  <h2 style="margin-top:26px">Change password</h2><form id="pwform" novalidate><div class="frm" style="margin-top:12px">${fld('pw-cur','Current password',{type:'password',rule:'loginpw',f:'current',auto:'current-password'})}${fld('pw-new','New password',{type:'password',rule:'password',f:'next',auto:'new-password',meter:1})}</div>
  <div class="macts"><button class="btn pri" type="submit">Update password</button></div></form>`;
 case 'notif':{const n=notifPrefs();return `<h2>Notifications</h2>${S.caps.email?'':'<div class="banner">Email is not configured on this server (SMTP_URL is empty), so no notification emails can be sent yet.</div>'}
  ${srow('Flagged records','Email me when a record is flagged.',tog('n:flagged',n.flagged))}${srow('Import results','Email me when an import finishes.',tog('n:import',n.import))}${srow('Automation failures','Email me when an automation fails.',tog('n:automation',n.automation))}${srow('Weekly digest','A Monday summary of your workspace.',tog('n:digest',n.digest))}<p class="xs" style="margin-top:12px">Applies to your account. Only owners, admins and editors receive record alerts.</p>`}
 case 'security':return `<h2>Security &amp; login</h2>
  ${srow('Two-factor authentication',S.me.twofa?'On. A code from your authenticator app is required at sign-in.':'Add an authenticator app (Google Authenticator, 1Password, Authy…).',S.me.twofa?'<button class="btn danger" data-act="tfaoff">Turn off</button>':'<button class="btn pri" data-act="tfaon">Set up</button>')}
  <h2 style="margin-top:22px">Active sessions</h2><p class="sub" style="margin:4px 0 10px">Devices currently signed in to your account.</p>
  ${(ST.sessions||[]).map(s=>`<div class="li"><div><b>${esc(parseUA(s.ua))}${s.current?' <span class="pill Active">This device</span>':''}</b><small>${esc(s.ip||'')} · last active ${fmtDay(s.last_seen_at)}</small></div>${s.current?'':`<button class="btn sm danger" data-act="revsess" data-a="${s.id}">Sign out</button>`}</div>`).join('')}
  ${(ST.sessions||[]).length>1?'<div class="macts"><button class="btn danger" data-act="signout">Sign out all other sessions</button></div>':''}`;
 case 'data':return `<h2>Data &amp; trash</h2>
  ${srow('Default duplicate handling','Used when you import data.',`<select id="s-dup" ${ws?'':'disabled'}>${opts([['skip','Skip duplicate rows'],['overwrite','Overwrite existing'],['all','Import all rows']],w.dupMode)}</select>`)}
  ${ws?'<div class="macts" style="margin-top:0"><button class="btn pri" data-act="savedup">Save</button></div>':''}
  ${can('export')?srow('Export all records','Download everything in this workspace.','<span class="rowf" style="gap:8px"><a class="btn" href="/api/export.csv" download>CSV</a><a class="btn" href="/api/export.json" download>JSON</a></span>'):''}
  <h2 style="margin-top:22px">Trash</h2><p class="sub" style="margin:4px 0 10px">Deleted records can be restored.</p>
  ${(ST.trash||[]).map(r=>`<div class="li"><div><b>${esc(nameOf(r))}</b><small>#${esc(r.id)} · deleted ${fmtDay(r.deleted_at)}</small></div><span class="rowf" style="gap:6px"><button class="btn sm" data-act="restore" data-a="${esc(r.id)}">Restore</button>${can('workspace.delete')?`<button class="btn sm danger" data-act="purge" data-a="${esc(r.id)}">Delete forever</button>`:''}</span></div>`).join('')||'<div class="empty">Trash is empty.</div>'}
  ${(ST.trash||[]).length&&can('workspace.delete')?'<div class="macts"><button class="btn danger" data-act="emptytrash">Empty Trash</button></div>':''}`;
 case 'integ':return integHtml();
 default:return backupHtml()}}
const theme=()=>(S.me.prefs&&S.me.prefs.theme)||localStorage.getItem('df-theme')||'dark';
function parseUA(u){u=u||'';const b=/Edg\//.test(u)?'Edge':/Chrome\//.test(u)?'Chrome':/Firefox\//.test(u)?'Firefox':/Safari\//.test(u)?'Safari':'Browser',o=/Windows/.test(u)?'Windows':/Mac OS/.test(u)?'macOS':/Android/.test(u)?'Android':/iPhone|iPad/.test(u)?'iOS':/Linux/.test(u)?'Linux':'';return b+(o?' on '+o:'')}

/* ---------- integrations ---------- */
function integHtml(){if(!can('integrations.manage'))return '<h2>Integrations</h2><p class="sub">Only admins can manage integrations.</p>';
  const sl=ST.slack,g=ST.google,hk=ST.hooks;
  return `<h2>Integrations</h2><p class="sub" style="margin:4px 0 14px">Every integration here makes real requests. Nothing is simulated.</p>
  <div class="sgrp"><h3>Slack</h3>${sl.connected?`<p class="sub">Connected (webhook ${esc(sl.hint)}). Notifications sent for:</p><div class="rowf" style="gap:12px;margin:10px 0">${sl.available.map(e=>`<label class="chk"><input type="checkbox" data-slackev="${e}" ${sl.events.includes(e)?'checked':''}> ${e}</label>`).join('')}</div>
    <div class="rowf" style="gap:8px"><button class="btn sm" data-act="slackev">Save events</button><button class="btn sm" data-act="slacktest">Send test message</button><button class="btn sm danger" data-act="slackoff">Disconnect</button></div>`
    :`<p class="sub" style="margin-bottom:10px">Paste an Incoming Webhook URL from your Slack app. We send a test message to confirm it works.</p><form id="slackform" novalidate>${fld('sl-url','Webhook URL',{rule:'url',f:'url',ph:'https://hooks.slack.com/services/…'})}<button class="btn pri" type="submit">Connect Slack</button></form>`}</div>
  <div class="sgrp"><h3>Google Sheets</h3>${!g.available?`<p class="sub">Not available: the server has no <code>GOOGLE_CLIENT_ID</code> / <code>GOOGLE_CLIENT_SECRET</code>. See the README for setup.</p>`
    :!g.connected?`<p class="sub" style="margin-bottom:10px">Connect a Google account to push records to a spreadsheet and pull edits back.</p><button class="btn pri" data-act="gconnect">Connect Google</button>`
    :`<p class="sub">Connected as <b>${esc(g.email||'your Google account')}</b>.${g.error?` <span style="color:var(--bad)">${esc(g.error)}</span>`:''}</p>
    ${g.sheet?`<dl class="kv" style="margin:10px 0"><dt>Spreadsheet</dt><dd><a href="${esc(g.sheet.url)}" target="_blank" rel="noopener" style="color:var(--accent)">${esc(g.sheet.title)}</a> (tab ${esc(g.sheet.tab)})</dd><dt>Last sync</dt><dd>${g.lastSync?fmtDay(g.lastSync)+' · '+g.lastDirection+' · '+g.lastCount+' rows':'Never'}</dd></dl>
      <div class="rowf" style="gap:8px"><button class="btn sm pri" data-act="gpush">Push records → Sheet</button><button class="btn sm" data-act="gpull">Pull Sheet → records</button><label class="chk"><input type="checkbox" id="gauto" ${g.autosync?'checked':''}> Auto-sync changes</label></div>`
    :`<div class="rowline" style="margin-top:10px"><button class="btn pri fit" data-act="gcreate">Create a new spreadsheet</button></div><form id="gexist" novalidate>${fld('g-url','…or use an existing spreadsheet URL',{rule:'req',f:'id',ph:'https://docs.google.com/spreadsheets/d/…'})}<button class="btn" type="submit">Use this spreadsheet</button></form>`}
    <div class="macts" style="margin-top:10px"><button class="btn sm danger" data-act="goff">Disconnect Google</button></div>`}</div>
  <div class="sgrp"><h3>Webhooks</h3><p class="sub" style="margin-bottom:10px">POST signed JSON events to your own endpoint. Verify <code>X-DataFlow-Signature</code> = <code>v1=HMAC_SHA256(secret, timestamp + "." + body)</code>.</p>
    ${hk.webhooks.map(h=>`<div class="li"><div style="min-width:0"><b>${esc(h.name)}</b> ${h.enabled?'':'<span class="pill Paused">Paused</span>'}<small style="word-break:break-all">${esc(h.url)}</small><small>${h.events.join(', ')}${h.last?` · last: ${h.last.status} (${h.last.response_code||'no response'})`:''}</small></div>
      <span class="rowf" style="gap:6px"><button class="btn sm" data-act="whtest" data-a="${h.id}">Test</button><button class="btn sm" data-act="whlog" data-a="${h.id}">Log</button><button class="btn sm" data-act="whtoggle" data-a="${h.id}">${h.enabled?'Pause':'Resume'}</button><button class="btn sm danger" data-act="whdel" data-a="${h.id}">Delete</button></span></div>`).join('')}
    <form id="whform" novalidate style="margin-top:12px">${fld('wh-url','Endpoint URL',{rule:'url',f:'url',ph:'https://example.com/webhooks/dataflow'})}<label class="f">Events</label><div class="rowf" style="gap:12px;margin-bottom:12px">${hk.events.map(e=>`<label class="chk"><input type="checkbox" data-whev="${e}" ${['record.created','record.updated','record.status_changed'].includes(e)?'checked':''}> ${e}</label>`).join('')}</div><button class="btn pri" type="submit">Add webhook</button></form></div>`}

/* ---------- backup ---------- */
function backupHtml(){if(!can('backup.manage'))return '<h2>Backup &amp; recovery</h2><p class="sub">Only admins can manage backups.</p>';const b=ST.backups;
  return `<h2>Backup &amp; recovery</h2><p class="sub" style="margin:4px 0 12px">${esc(b.schedule)}. Restoring takes a safety snapshot first, so a restore can itself be undone.</p>
  <div class="banner info">${b.cloud.enabled?`Cloud backup is on: database backups are uploaded to the <b>${esc(b.cloud.bucket)}</b> bucket.`:'Cloud (S3-compatible) upload is not configured. Set the <code>S3_*</code> variables to keep off-server copies. See the README.'}</div>
  <div class="macts" style="margin:0 0 8px;justify-content:flex-start"><button class="btn pri" data-act="snap">Create snapshot now</button>${S.role==='owner'?'<button class="btn" data-act="instbackup">Back up whole database</button>':''}</div>
  <h3 style="margin:14px 0 6px">Snapshots</h3>
  ${b.snapshots.map(s=>`<div class="li"><div><b>${fmtDay(s.created_at)} <span class="pill">${esc(s.kind)}</span></b><small>${s.record_count} records · ${(s.size/1024).toFixed(1)} KB${s.note?' · '+esc(s.note):''}${s.by?' · '+esc(s.by):''}</small></div><span class="rowf" style="gap:6px"><button class="btn sm" data-act="restoresnap" data-a="${s.id}">Restore</button><a class="btn sm" href="/api/backups/${s.id}/download" download>Download</a><button class="btn sm danger" data-act="delsnap" data-a="${s.id}">Delete</button></span></div>`).join('')||'<div class="empty">No snapshots yet.</div>'}
  ${b.instance?`<h3 style="margin:18px 0 6px">Database backups</h3>${b.instance.map(i=>`<div class="li"><div><b>${esc(i.file)}</b><small>${fmtDay(i.created_at)} · ${(i.size/1024).toFixed(0)} KB · ${esc(i.status)}${i.error?' · '+esc(i.error):''}</small></div></div>`).join('')||'<div class="empty">None yet.</div>'}`:''}`}
