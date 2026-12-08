'use strict';
/* Auth screens, router, actions, realtime, bootstrap. */
let amode='login',INV=null,PEND=null,es=null;
const NAV=[['dashboard','Overview','▦'],['records','Data records','▤'],['new-entry','New entry','＋','records.write'],['import','Import center','⇧','import'],['ai-cleaner','AI data cleaner','✦','cleaner.run'],['analytics','Analytics','◫'],null,['automations','Automations','◎'],['team','Team members','♧'],['activity','Activity log','◷','activity.read'],['prefs','Settings','⚙']];
const TITLES={dashboard:'Overview',records:'Data records','new-entry':'New entry',import:'Import center','ai-cleaner':'AI data cleaner',analytics:'Analytics',automations:'Automations',team:'Team members',activity:'Activity log',prefs:'Settings'};
const PAGES={dashboard:pDashboard,records:pRecords,'new-entry':pNew,import:pImport,'ai-cleaner':pCleaner,analytics:pAnalytics,automations:pAuto,team:pTeam,activity:pActivity,prefs:pPrefs};
const NEED=Object.fromEntries(NAV.filter(n=>n&&n[3]).map(n=>[n[0],n[3]]));
const LOADERS={dashboard:[loadPrev],records:[],import:[loadImports],'ai-cleaner':[loadCleaner],analytics:[loadStats,loadPrev],automations:[loadAutos,loadTeam],team:[loadTeam],activity:[loadActivity],prefs:[]};

/* ---------- theme ---------- */
function applyTheme(){const t=theme();document.documentElement.setAttribute('data-theme',t)}

/* ---------- auth ---------- */
const brand='<div class="brand" style="margin-bottom:22px;padding:0"><div class="logo">+</div><div><b>DATAFLOW</b><small>WORKSPACE PRO</small></div></div>';
function authHtml(){
  const wrap=h=>`<div class="authwrap"><div class="authcard">${brand}${h}</div></div>`;
  if(amode==='sent')return wrap(`<h1 style="font-size:24px">Check your email</h1><p class="sub" style="margin:8px 0 18px">${PEND&&PEND.emailed?`We sent a confirmation link to <b>${esc(PEND.email)}</b>. Open it to activate your account.`:`Your account was created, but the confirmation email could not be sent. Ask your administrator to check the SMTP settings.`}</p><button class="btn" style="width:100%;justify-content:center" data-act="resend">Resend the email</button><p class="xs" style="margin-top:16px;text-align:center"><button class="lnk" data-act="amode" data-a="login">Back to log in</button></p>`);
  if(amode==='forgot')return wrap(`<h1 style="font-size:24px">Reset your password</h1><p class="sub" style="margin:8px 0 20px">Enter your email and we will send a link to choose a new password.</p><form id="forgotform" novalidate>${fld('a-email','Email address',{type:'email',rule:'email',f:'email',auto:'username'})}<button class="btn pri" style="width:100%;justify-content:center" type="submit">Send reset link</button></form><p class="xs" style="margin-top:16px;text-align:center"><button class="lnk" data-act="amode" data-a="login">Back to log in</button></p>`);
  if(amode==='reset')return wrap(`<h1 style="font-size:24px">Choose a new password</h1><p class="sub" style="margin:8px 0 20px">Use at least 8 characters. You will be signed out everywhere else.</p><form id="resetform" novalidate>${fld('a-pass','New password',{type:'password',rule:'password',f:'password',auto:'new-password',meter:1,matchBy:'a-pass2'})}${fld('a-pass2','Confirm password',{type:'password',rule:'password',f:'confirm',auto:'new-password',match:'a-pass'})}<button class="btn pri" style="width:100%;justify-content:center" type="submit">Update password</button></form>`);
  const su=amode==='signup',tf=amode==='2fa';
  return wrap(`<h1 style="font-size:24px">${su?(INV?'Join '+esc(INV.workspace):'Create your workspace'):'Welcome back'}</h1><p class="sub" style="margin-bottom:20px">${su?(INV?esc(INV.inviter||'A teammate')+' invited you as '+esc(INV.role)+'. Create your account to join.':'Sign up to start with a clean, empty workspace.'):'Log in to continue to your workspace.'}</p>
  <form id="authform" novalidate>${su?fld('a-name','Full name',{rule:'name',f:'name',auto:'name'}):''}
  ${fld('a-email','Email address',{type:'email',rule:'email',f:'email',auto:'username',value:INV?INV.email:'',ro:!!INV&&su})}
  ${fld('a-pass','Password',{type:'password',rule:su?'password':'loginpw',f:'password',auto:su?'new-password':'current-password',meter:su})}
  ${tf?fld('a-code','Authentication code',{rule:'code2',f:'code',auto:'one-time-code',ph:'123456'}):''}
  ${!su?'<p class="xs" style="margin:-6px 0 14px;text-align:right"><button type="button" class="lnk" data-act="amode" data-a="forgot">Forgot password?</button></p>':''}
  <button class="btn pri" style="width:100%;justify-content:center" type="submit" id="asub">${su?'Create account':'Log in'}</button></form>
  <p class="xs" style="margin-top:16px;text-align:center">${su?'Already have an account?':'New here?'} <button class="lnk" data-act="amode" data-a="${su?'login':'signup'}">${su?'Log in':'Create an account'}</button></p>`)}
function showAuth(){closeModal();if(es){es.close();es=null}S.me=null;setCsrf('');$('#boot').hidden=true;$('#app').hidden=true;const a=$('#auth');a.hidden=false;a.innerHTML=authHtml();const f=a.querySelector('input:not([readonly])');if(f)f.focus()}
function sessionExpired(){if(!S.me)return;S.me=null;showAuth();toast('Your session ended. Please log in again.','err')}
async function enterApp(me){
  S.me=me.user;S.ws=me.workspace;S.role=me.workspace&&me.workspace.role;S.perms=me.workspace?me.workspace.perms:[];S.caps=me.caps||{};setCsrf(me.csrf);applyTheme();
  if(!me.workspace){$('#boot').hidden=true;$('#auth').hidden=false;$('#auth').innerHTML=`<div class="authwrap"><div class="authcard">${brand}<h1 style="font-size:22px">No workspace</h1><p class="sub" style="margin:8px 0 18px">You are not part of any workspace yet.</p><button class="btn pri" data-act="newws">Create a workspace</button> <button class="btn" data-act="logout">Log out</button></div></div>`;return}
  $('#boot').hidden=true;$('#auth').hidden=true;$('#auth').innerHTML='';$('#app').hidden=false;
  try{await Promise.all([loadRecords(),loadTeam(),loadStats()])}catch(e){handleErr(e)}
  location.hash=location.hash||'#dashboard';render();connectEvents()}
async function afterAuth(me){
  if(PEND&&PEND.invite&&!INV_DONE){INV_DONE=true;try{await enterApp(me);const j=await POST('/invites/accept',{token:PEND.invite});PEND=null;INV=null;await enterApp(j);toast('Joined '+j.workspace.name);return}catch(e){handleErr(e)}}
  await enterApp(me)}
let INV_DONE=false;
document.addEventListener('submit',async e=>{const f=e.target;e.preventDefault();const btn=f.querySelector('[type=submit]');
  const run=fn=>busy(btn,async()=>{try{await fn()}catch(x){handleErr(x,f)}});
  if(f.id==='authform'){if(!vform(f))return;
    const su=amode==='signup',email=$('#a-email').value.trim().toLowerCase(),pw=$('#a-pass').value;
    return run(async()=>{
      if(su){const j=await POST('/auth/signup',{name:$('#a-name').value.trim(),email,password:pw,...(INV?{invite:INV.token}:{})});
        if(j.needsVerification){PEND={email,emailed:j.emailed};amode='sent';showAuth();return}INV_DONE=true;await enterApp(j);if(INV){INV=null;history.replaceState(null,'',location.pathname+'#dashboard')}toast('Welcome to DataFlow Pro')}
      else{try{const j=await POST('/auth/login',{email,password:pw,...(amode==='2fa'?{code:$('#a-code').value.trim()}:{})});
          if(INV){PEND={invite:INV.token};INV_DONE=false}await afterAuth(j);toast('Logged in')}
        catch(x){if(x.code==='2fa_required'){amode='2fa';const keep=email;showAuth();$('#a-email').value=keep;$('#a-pass').value=pw;$('#a-code').focus();return}
          if(x.code==='email_not_verified'){PEND={email,emailed:true};amode='sent';showAuth();return}throw x}}})}
  if(f.id==='forgotform'){if(!vform(f))return;return run(async()=>{const j=await POST('/auth/forgot',{email:$('#a-email').value.trim()});
    toast(j.emailEnabled?'If that account exists, a reset link is on its way':'Email is not configured on this server. Ask your administrator.',j.emailEnabled?undefined:'err');if(j.emailEnabled){amode='login';showAuth()}})}
  if(f.id==='resetform'){if(!vform(f))return;return run(async()=>{await POST('/auth/reset',{token:PEND.reset,password:$('#a-pass').value});PEND=null;history.replaceState(null,'',location.pathname);amode='login';showAuth();toast('Password updated. Log in with your new password.')})}
  if(f.id==='pwform'){if(!vform(f))return;return run(async()=>{await POST('/auth/password',{current:$('#pw-cur').value,next:$('#pw-new').value});f.reset();pwMeter($('#pw-new'));toast('Password updated. Other sessions were signed out.')})}
  if(f.id==='slackform'){if(!vform(f))return;return run(async()=>{await POST('/integrations/slack',{url:$('#sl-url').value.trim()});toast('Slack connected. A test message was sent.');await loadTab()})}
  if(f.id==='gexist'){if(!vform(f))return;return run(async()=>{await POST('/integrations/google/spreadsheet',{mode:'existing',id:$('#g-url').value.trim()});toast('Spreadsheet linked');await loadTab()})}
  if(f.id==='whform'){if(!vform(f))return;return run(async()=>{const ev=$$('[data-whev]:checked',f).map(c=>c.dataset.whev);const j=await POST('/webhooks',{url:$('#wh-url').value.trim(),events:ev});
    modal('Webhook created',`<p class="sub" style="margin-bottom:10px">Copy this signing secret now. It is shown only once.</p><div class="code" id="copysrc">${esc(j.secret)}</div>`,'<button class="btn" data-act="copy">Copy</button><button class="btn pri" data-act="close">Done</button>');await loadTab()})}
  if(f.id==='tfaform'){if(!vform(f))return;return run(async()=>{const j=await POST('/auth/2fa/enable',{code:$('#tf-code').value.trim()});S.me.twofa=true;
    modal('Two-factor authentication is on',`<p class="sub" style="margin-bottom:10px">Save these recovery codes somewhere safe. Each works once if you lose your phone. They will not be shown again.</p><div class="code" id="copysrc" style="line-height:1.9">${j.recoveryCodes.map(esc).join('<br>')}</div>`,'<button class="btn" data-act="copy">Copy</button><button class="btn pri" data-act="close">Done</button>');loadTab()})}
  if(f.id==='tfoffform'){if(!vform(f))return;return run(async()=>{await POST('/auth/2fa/disable',{password:$('#to-pw').value,code:$('#to-code').value.trim()});S.me.twofa=false;closeModal();toast('Two-factor authentication turned off');loadTab()})}
  if(f.id==='invform'){if(!vform(f))return;return run(async()=>{const j=await POST('/team/invites',{email:$('#iv-e').value.trim(),role:$('#iv-r').value});await loadTeam();
    modal('Invitation created',`<p class="sub" style="margin-bottom:10px">${j.emailed?'We emailed the invite to <b>'+esc(j.email)+'</b>. You can also share this link (it only works for that email):':'Email is not configured on this server, so share this link with <b>'+esc(j.email)+'</b> yourself:'}</p><div class="code" id="copysrc">${esc(j.link)}</div>`,'<button class="btn" data-act="copy">Copy link</button><button class="btn pri" data-act="close">Done</button>');render()})}
  if(f.id==='nwsform'){if(!vform(f))return;return run(async()=>{const j=await POST('/workspaces',{name:$('#nw-n').value.trim()});closeModal();await enterApp(j)})}
});

/* ---------- shell / router ---------- */
const route=()=>{const h=location.hash.slice(1);const r=PAGES[h]?h:'dashboard';return NEED[r]&&!can(NEED[r])?'dashboard':r};
const go=r=>{if(location.hash==='#'+r)render();else location.hash='#'+r};
function renderSide(){const r=route();$('#side').innerHTML=`<div class="brand"><div class="logo">+</div><div><b>DATAFLOW</b><small>WORKSPACE PRO</small></div></div><div class="grp">${esc(S.ws.name.toUpperCase())}</div>`+NAV.map(n=>n?(n[3]&&!can(n[3])?'':`<a class="nav ${n[0]===r?'on':''}" href="#${n[0]}"><i>${n[2]}</i>${n[1]}</a>`):'<div class="grp" style="margin-top:14px">MANAGE</div>').join('')+
  `<div class="sp"></div><div class="me"><span class="av">${esc(myIni())}</span><div style="min-width:0"><b>${esc(S.me.name)}</b><small style="text-transform:capitalize">${S.role}</small></div><button class="dots" data-act="logout" title="Log out" aria-label="Log out" style="margin-left:auto">⏻</button></div>`}
let lastRoute=null,rseq=0;
function render(){if(!S.me)return;const r=route(),y=window.scrollY,same=r===lastRoute;lastRoute=r;SH.edit=false;applyTheme();
  $('#view').innerHTML=PAGES[r]();$('#crumb').textContent=S.ws.name+'  /  '+TITLES[r];renderSide();$('#topav').textContent=myIni();$('#app').classList.remove('open');paintPage(r);
  window.scrollTo(0,same?y:0);const my=++rseq;
  Promise.all((LOADERS[r]||[]).map(f=>f())).then(()=>{if(my===rseq&&r===route()&&!$('#modal').offsetParent){const keep=window.scrollY;$('#view').innerHTML=PAGES[r]();paintPage(r);window.scrollTo(0,keep)}}).catch(e=>handleErr(e));
  if(r==='prefs')loadTab()}
function paintPage(r){if(r==='dashboard'){dashBody();dashChart()}else if(r==='records'){ui.view==='sheet'?sheetInit():recTable()}else if(r==='new-entry')quality();else if(r==='activity')actList()}
window.addEventListener('hashchange',()=>{ui.page=1;render()});

/* ---------- realtime ---------- */
function connectEvents(){if(es)es.close();es=new EventSource('/api/events');
  const refresh=debounce(async()=>{if(SH.edit||!$('#modal').hidden)return;try{await Promise.all([loadRecords(),loadStats()])}catch(e){return}
    const r=route();if(r==='records'){if(ui.view==='sheet'){const a=document.activeElement;if(!a||a.id==='sheet'||a===document.body)sheetReload()}else recTable()}else if(r==='dashboard'){dashBody();dashChart()}else if(r==='analytics')$('#view').innerHTML=pAnalytics()},400);
  es.addEventListener('records',refresh);
  es.addEventListener('activity',ev=>{try{const a=JSON.parse(ev.data);S.activity.unshift(a);if(route()==='activity')actList()}catch(x){}});
  es.addEventListener('team',debounce(async()=>{await loadTeam().catch(()=>{});if(route()==='team')$('#view').innerHTML=pTeam()},300));
  es.addEventListener('presence',ev=>{try{S.online=JSON.parse(ev.data).online;if(route()==='team'&&$('#modal').hidden)$('#view').innerHTML=pTeam()}catch(x){}});
  es.addEventListener('integrations',()=>{if(route()==='prefs'&&ui.stab==='integ')loadTab()})}

/* ---------- actions ---------- */
const A={
 close:closeModal,menu(){$('#app').classList.toggle('open')},go:e=>go(e.dataset.a),
 eye(e){const i=$('#'+e.dataset.a);i.type=i.type==='password'?'text':'password'},
 amode(e){amode=e.dataset.a;showAuth()},authmode(){amode=amode==='login'?'signup':'login';showAuth()},
 async resend(){await POST('/auth/resend',{email:PEND.email});toast('Confirmation email sent again')},
 async logout(){try{await POST('/auth/logout')}catch(e){}S.me=null;amode='login';showAuth();toast('Logged out')},
 newws(){modal('New workspace',`<form id="nwsform" novalidate>${fld('nw-n','Workspace name',{rule:'wsname',f:'name'})}<button hidden type="submit"></button></form>`,'<button class="btn" data-act="close">Cancel</button><button class="btn pri" data-act="submitform" data-a="nwsform">Create</button>')},
 submitform(e){const f=$('#'+e.dataset.a);f.requestSubmit()},
 flagged(){ui.st='Flagged';ui.q='';ui.cat='';ui.own='';ui.page=1;go('records')},
 bell(){const L=S.activity.slice(0,5);modal('Notifications',L.map(a=>`<div class="li"><div><b>${esc(a.title)}</b><small>${esc(a.detail)} · ${fmtAct(a.created_at)}</small></div></div>`).join('')||'<p class="empty">Nothing yet.</p>','<button class="btn" data-act="go" data-a="activity">Open activity log</button><button class="btn" data-act="close">Close</button>')},
 pg(e){ui.page=+e.dataset.a;recTable()},addrec(){go('new-entry')},view(e){ui.view=e.dataset.a;render()},
 sortcol(e){const k=e.dataset.a;ui.sort=!ui.sort||ui.sort.k!==k?{k,dir:1}:ui.sort.dir===1?{k,dir:-1}:null;render()},
 addrow(){setCur(SH.rows.length,1);focusGrid();startEdit()},sundo(){sheetUndo();focusGrid()},sheetdel:sheetDelete,
 rowmenu(e){const r=S.records.find(x=>x.id===e.dataset.a);if(!r)return;const b=(l,a,c,d)=>`<button class="btn ${c||''}" data-act="${a}" data-a="${esc(r.id)}" ${d?`data-b="${d}"`:''}>${l}</button>`;
  modal(nameOf(r)+' · #'+r.id,`<div class="menu">${can('records.write')?b('Edit record','editrec'):''}${can('records.status')?(r.status!=='Complete'?b('Mark complete','setst','','Complete'):'')+(r.status!=='In review'?b('Send to review','setst','','In review'):'')+(r.status!=='Flagged'?b('Flag record','setst','','Flagged'):''):''}${b('View history','hist')}${can('records.delete')?b('Delete record','delrec','danger'):''}</div>`)},
 async setst(e){await PATCH('/records/'+e.dataset.a,{status:e.dataset.b,version:S.records.find(x=>x.id===e.dataset.a).version});closeModal();toast('Marked '+e.dataset.b);await Promise.all([loadRecords(),loadStats()]);render()},
 async hist(e){const j=await GET('/records/'+e.dataset.a+'/history');modal('History · #'+e.dataset.a,j.history.map(h=>`<div class="li"><div><b>${esc(h.actor)}</b> <span class="xs">${esc(h.source||'')}</span><small>${Object.entries(h.changes).map(([k,v])=>k.startsWith('_')?k.slice(1):`${esc(k)}: ${esc(v[0]??'')} → ${esc(v[1]??'')}`).join('; ')} · ${fmtAct(h.created_at)}</small></div></div>`).join('')||'<p class="empty">No history.</p>')},
 editrec(e){const r=S.records.find(x=>x.id===e.dataset.a);modal('Edit record',`<form id="edform" novalidate>${fieldsHtml('ed',r)}<div class="fld" style="margin-top:14px"><label class="f" for="ed-notes">Notes</label><textarea id="ed-notes">${esc(r.notes)}</textarea></div></form>`,`<button class="btn" data-act="close">Cancel</button><button class="btn pri" data-act="saveedit" data-a="${esc(r.id)}">Save changes</button>`)},
 async saveedit(e){const f=$('#edform');if(!vform(f))return;const r=S.records.find(x=>x.id===e.dataset.a),v=getF('ed');
  try{await PATCH('/records/'+r.id,{...apiRec(v),category:v.category||r.category,notes:$('#ed-notes').value,version:r.version})}
  catch(x){if(x.code==='version_conflict'){await loadRecords();closeModal();toast('Someone else changed this record first. Reloaded the latest version.','err');render();return}handleErr(x,f);return}
  closeModal();toast('Record saved');await Promise.all([loadRecords(),loadStats()]);render()},
 delrec(e){const r=S.records.find(x=>x.id===e.dataset.a);confirmModal('Move to Trash?',`${esc(nameOf(r))} (#${esc(r.id)}) will move to Trash. You can restore it from Settings → Data &amp; trash.`,'Move to Trash','confdel',{a:r.id},true)},
 async confdel(e){await DEL('/records/'+e.dataset.a);ui.sel.delete(e.dataset.a);closeModal();toast('Record moved to Trash');await Promise.all([loadRecords(),loadStats()]);render()},
 async bulk(e){const ids=[...ui.sel];await POST('/records/bulk',{ids,action:'status',value:e.dataset.a});ui.sel.clear();toast(ids.length+' records marked '+e.dataset.a);await Promise.all([loadRecords(),loadStats()]);render()},
 bulkdel(){confirmModal('Delete '+ui.sel.size+' records?','They move to Trash and can be restored.','Move to Trash','confbulk',{},true)},
 async confbulk(){const ids=[...ui.sel];await POST('/records/bulk',{ids,action:'delete'});ui.sel.clear();closeModal();toast(ids.length+' records moved to Trash');await Promise.all([loadRecords(),loadStats()]);render()},
 autofill(){const t=$('#ne-notes').value,m=t.match(/[^\s@]+@[^\s@]+\.[^\s@]+/),p=t.match(/(\+?\d[\d\s-]{8,}\d)/);let k=0;
  if(m&&!$('#ne-email').value){$('#ne-email').value=m[0];k++}if(p&&!$('#ne-phone').value){$('#ne-phone').value=p[0].trim();k++}
  toast(k?'Filled '+k+' field'+(k>1?'s':'')+' from your notes':'Paste text with an email or phone into Notes first',k?undefined:'err');quality()},
 dupcheck(){quality();const d=findDup(getF('ne'));toast(d?'Possible duplicate: '+nameOf(d)+' (#'+d.id+')':'No duplicates found',d?'err':undefined)},
 aicat(){const t=(getF('ne').company+' '+$('#ne-notes').value).toLowerCase();const c=/suppl|vendor|wholesale|traders|logistics/.test(t)?'Supplier':/stock|inventory|warehouse|sku/.test(t)?'Inventory':'Customer';$('#ne-category').value=c;toast('Suggested category: '+c)},
 savedraft(){const v=getF('ne');S.draft=Object.assign(v,{notes:$('#ne-notes').value,priority:$('#ne-pri').checked});toast('Draft kept until you leave this session')},
 create:()=>createRecord(false),forcecreate(){closeModal();return createRecord(true)},
 pick(){$('#file').click()},
 template(){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['Full Name,Email,Phone,Company,Category,Notes\n'],{type:'text/csv'}));a.download='dataflow-import-template.csv';a.click();toast('Template downloaded')},
 doimport:(e)=>busy(e,()=>doImport(e)),
 async analyze(e){await busy(e,()=>runAnalysis(e,null))},
 async review(e){if(!ui.run||ui.runTs<Date.now()-6e5){await busy(e,async()=>{ui.run=await POST('/cleaner/analyze',{ai:false});ui.runTs=Date.now();if(S.caps.ai)toast('Showing rule-based results. Use "Run analysis with AI" for AI suggestions.')})}suggestionModal(e.dataset.a)},
 sugall(){$$('[data-sug]').forEach(c=>c.checked=true)},applysug:e=>busy(e,()=>applySuggestions(e)),
 async undorun(e){const j=await POST('/cleaner/runs/'+e.dataset.a+'/undo');toast(`Undone: ${j.reverted} reverted`+(j.skipped?`, ${j.skipped} left alone because they changed since`:''));await Promise.all([loadRecords(),loadStats(),loadCleaner()]);render()},
 summary(){const n=+ui.ar,c=series(n,0),p=c.reduce((a,x)=>a+x[0],0),d=c.reduce((a,x)=>a+x[1],0);
  const t=`DataFlow report · last ${n} days\nWorkspace: ${S.ws.name}\nRecords in workspace: ${S.records.length.toLocaleString()}\nRecords added: ${p.toLocaleString()}\nCompleted: ${d.toLocaleString()}\nData accuracy: ${accNow().toFixed(1)}%\nActive automations: ${S.auto.filter(a=>a.enabled).length}\nTeam members: ${S.team.length}`;
  modal('Report summary',`<textarea id="copysrc" readonly style="min-height:150px">${esc(t)}</textarea>`,'<button class="btn" data-act="close">Close</button><button class="btn pri" data-act="copy">Copy</button>')},
 copy(){const el=$('#copysrc');copyText(el.value!==undefined?el.value:el.textContent)},
 newauto(){openAutoBuilder(null)},adadd(){AD.actions.push({type:'set_status',status:'In review'});renderAD()},adrm(e){AD.actions.splice(+e.dataset.a,1);renderAD()},saveauto:e=>busy(e,saveAuto),
 async toggleauto(e){const a=S.auto.find(x=>x.id===e.dataset.a);await PATCH('/automations/'+a.id,{enabled:!a.enabled});await loadAutos();toast('Automation '+(a.enabled?'paused':'resumed'));render();closeModal()},
 automenu(e){const a=S.auto.find(x=>x.id===e.dataset.a);modal(a.name,`<div class="menu"><button class="btn" data-act="runauto" data-a="${a.id}">Run now on matching records</button><button class="btn" data-act="editauto" data-a="${a.id}">Edit</button><button class="btn" data-act="autolog" data-a="${a.id}">Run log</button><button class="btn danger" data-act="delauto" data-a="${a.id}">Delete</button></div>`)},
 editauto(e){openAutoBuilder(S.auto.find(x=>x.id===e.dataset.a))},
 async autolog(e){const j=await GET('/automations/'+e.dataset.a+'/runs');modal('Run log',j.runs.map(r=>`<div class="li"><div><span class="pill ${r.status==='success'?'Active':r.status==='partial'?'Paused':'Flagged'}">${r.status}</span> <span class="xs">${fmtAct(r.created_at)}</span><small style="white-space:pre-wrap">${esc(r.detail)}</small></div></div>`).join('')||'<p class="empty">No runs yet.</p>')},
 runauto:e=>busy(e,async()=>{const j=await POST('/automations/'+e.dataset.a+'/run');closeModal();await Promise.all([loadAutos(),loadRecords()]);toast('Ran automation: '+(j.last?j.last.status:'done'),j.last&&j.last.status==='failed'?'err':undefined);render()}),
 delauto(e){confirmModal('Delete automation?','This cannot be undone.','Delete','confdelauto',{a:e.dataset.a},true)},
 async confdelauto(e){await DEL('/automations/'+e.dataset.a);closeModal();await loadAutos();toast('Automation deleted');render()},
 invite(){modal('Invite member',`<form id="invform" novalidate><div class="frm">${fld('iv-e','Email address',{type:'email',rule:'email',f:'email'})}<div class="fld"><label class="f" for="iv-r">Role</label><select id="iv-r" data-f="role">${opts((S.role==='owner'?['admin','editor','reviewer','viewer']:['editor','reviewer','viewer']).map(r=>[r,r[0].toUpperCase()+r.slice(1)+' · '+ACC[r].split(' · ')[1]]),'editor')}</select></div></div><button hidden type="submit"></button></form>`,'<button class="btn" data-act="close">Cancel</button><button class="btn pri" data-act="submitform" data-a="invform">Send invite</button>')},
 async revinv(e){await DEL('/team/invites/'+e.dataset.a);await loadTeam();toast('Invitation revoked');render()},
 memmenu(e){const m=memberOf(e.dataset.a);modal(m.name,`<p class="sub" style="margin-bottom:12px">Role: <b>${m.role}</b>. Change roles with the dropdown in the table.</p>`,`<button class="btn" data-act="close">Close</button><button class="btn danger" data-act="rmmem" data-a="${m.id}">Remove from workspace</button>`)},
 rmmem(e){const m=memberOf(e.dataset.a);confirmModal('Remove '+esc(m.name)+'?','They lose access immediately. Their records stay, unassigned.','Remove','confrm',{a:m.id},true)},
 async confrm(e){await DEL('/team/members/'+e.dataset.a);closeModal();await loadTeam();toast('Member removed');render()},
 leave(){confirmModal('Leave this workspace?','You will lose access to its data.','Leave','confleave',{},true)},
 async confleave(){await DEL('/team/members/'+S.me.id);closeModal();const me=await GET('/auth/me');await enterApp(me);toast('You left the workspace')},
 transfer(){modal('Transfer ownership',`<p class="sub" style="margin-bottom:10px">Choose the new owner. You become an admin.</p><select id="tr-to">${opts(S.team.filter(m=>m.id!==S.me.id).map(m=>[m.id,m.name+' · '+m.email]))}</select>`,'<button class="btn" data-act="close">Cancel</button><button class="btn danger" data-act="conftransfer">Transfer</button>')},
 async conftransfer(){await PATCH('/team/members/'+$('#tr-to').value,{role:'owner'});closeModal();const me=await GET('/auth/me');await enterApp(me);toast('Ownership transferred')},
 stab(e){ui.stab=e.dataset.a;$('#sbody').innerHTML='<div class="skel" style="width:60%"></div>';$$('.snav button').forEach(b=>b.classList.toggle('on',b.dataset.a===ui.stab));loadTab()},
 async theme(e){S.me.prefs=Object.assign({},S.me.prefs,{theme:e.dataset.a});try{localStorage.setItem('df-theme',e.dataset.a)}catch(x){}applyTheme();await PATCH('/auth/profile',{prefs:{theme:e.dataset.a}});toast('Theme changed');$('#sbody').innerHTML=settingsBody()},
 async tog(e){const k=e.dataset.a;if(k.startsWith('n:')){const key=k.slice(2),n=notifPrefs();n[key]=!n[key];const j=await PATCH('/auth/profile',{prefs:{notifications:{[key]:n[key]}}});S.me.prefs=j.user.prefs;toast('Notification setting saved');$('#sbody').innerHTML=settingsBody()}},
 async saveset(){if(!vform($('#sbody')))return;const name=$('#s-ws').value.trim();
  const j=await PATCH('/workspace',{name,settings:{timezone:$('#s-tz').value,dateFormat:$('#s-df').value,sessionTimeoutMin:+$('#s-to').value}});S.ws=j.workspace;toast('Settings saved');renderSide();$('#crumb').textContent=S.ws.name+'  /  Settings'},
 async savedup(){const j=await PATCH('/workspace',{settings:{dupMode:$('#s-dup').value}});S.ws=j.workspace;toast('Saved')},
 async saveprof(){if(!vform($('#sbody')))return;const j=await PATCH('/auth/profile',{name:$('#p-name').value.trim()});S.me=j.user;await loadTeam();renderSide();toast('Profile saved')},
 async tfaon(){const j=await POST('/auth/2fa/setup');modal('Set up two-factor authentication',`<p class="sub" style="margin-bottom:10px">Scan the QR code with your authenticator app, or enter the key manually. Then type the 6-digit code it shows.</p><div id="qr" style="display:grid;place-items:center;margin:10px 0;background:#fff;padding:12px;border-radius:12px;width:max-content;max-width:100%"></div><div class="code">${esc(j.secret)}</div><form id="tfaform" novalidate style="margin-top:14px">${fld('tf-code','6-digit code',{rule:'code',f:'code',auto:'one-time-code',ph:'123456'})}<button hidden type="submit"></button></form>`,'<button class="btn" data-act="close">Cancel</button><button class="btn pri" data-act="submitform" data-a="tfaform">Turn on</button>');
  if(window.QRCode)try{new QRCode($('#qr'),{text:j.otpauth,width:176,height:176})}catch(x){$('#qr').remove()}else $('#qr').remove()},
 tfaoff(){modal('Turn off two-factor authentication',`<form id="tfoffform" novalidate>${fld('to-pw','Password',{type:'password',rule:'loginpw',f:'password',auto:'current-password'})}${fld('to-code','Current 6-digit code',{rule:'code',f:'code',auto:'one-time-code'})}<button hidden type="submit"></button></form>`,'<button class="btn" data-act="close">Cancel</button><button class="btn danger" data-act="submitform" data-a="tfoffform">Turn off</button>')},
 async revsess(e){await DEL('/auth/sessions/'+e.dataset.a);toast('Session signed out');loadTab()},
 async signout(){const j=await api('DELETE','/auth/sessions/others');toast(j.revoked+' other session(s) signed out');loadTab()},
 async restore(e){await POST('/trash/'+e.dataset.a+'/restore');toast('Record restored');await Promise.all([loadRecords(),loadStats()]);loadTab()},
 purge(e){confirmModal('Delete forever?','This record cannot be recovered afterwards.','Delete forever','confpurge',{a:e.dataset.a},true)},
 async confpurge(e){await DEL('/trash/'+e.dataset.a);closeModal();toast('Deleted permanently');loadTab()},
 emptytrash(){confirmModal('Empty Trash?','Every record in Trash is deleted permanently.','Empty Trash','confempty',{},true)},
 async confempty(){const j=await POST('/trash/empty');closeModal();toast(j.deleted+' record(s) deleted permanently');loadTab()},
 async slackev(){await PATCH('/integrations/slack',{events:$$('[data-slackev]:checked').map(c=>c.dataset.slackev)});toast('Slack events saved')},
 async slacktest(e){await busy(e,async()=>{await POST('/integrations/slack/test');toast('Test message sent to Slack')})},
 async slackoff(){await DEL('/integrations/slack');toast('Slack disconnected');loadTab()},
 async gconnect(){const j=await POST('/integrations/google/connect');location.href=j.url},
 gcreate:e=>busy(e,async()=>{await POST('/integrations/google/spreadsheet',{mode:'create'});toast('Spreadsheet created in your Google Drive');await loadTab()}),
 gpush:e=>busy(e,async()=>{const j=await POST('/integrations/google/push');toast('Pushed '+j.count+' records to Google Sheets');await loadTab()}),
 gpull:e=>busy(e,async()=>{const j=await POST('/integrations/google/pull',{mode:S.ws.settings.dupMode});toast(`Pulled: ${j.created} new, ${j.updated} updated, ${j.skipped} skipped`);await Promise.all([loadRecords(),loadTab()])}),
 goff(){confirmModal('Disconnect Google?','Syncing stops and access is revoked. Your spreadsheet is not deleted.','Disconnect','confgoff',{},true)},
 async confgoff(){await DEL('/integrations/google');closeModal();toast('Google disconnected');loadTab()},
 async whtest(e){const j=await busy(e,()=>POST('/webhooks/'+e.dataset.a+'/test'));toast(j.ok?'Endpoint answered '+j.status:'Test failed: '+j.error,j.ok?undefined:'err');loadTab()},
 async whlog(e){const j=await GET('/webhooks/'+e.dataset.a+'/deliveries');modal('Delivery log',j.deliveries.map(d=>`<div class="li"><div><b>${esc(d.event)}</b> <span class="pill ${d.status==='success'?'Active':d.status==='failed'?'Flagged':'Paused'}">${d.status}</span><small>${d.response_code?'HTTP '+d.response_code:''} ${esc(d.error||'')} · attempts ${d.attempts} · ${fmtAct(d.created_at)}</small></div>${d.status!=='success'?`<button class="btn sm" data-act="whretry" data-a="${d.id}">Retry</button>`:''}</div>`).join('')||'<p class="empty">No deliveries yet.</p>')},
 async whretry(e){await POST('/webhook-deliveries/'+e.dataset.a+'/retry');toast('Retry queued');closeModal()},
 async whtoggle(e){const h=ST.hooks.webhooks.find(x=>x.id===e.dataset.a);await PATCH('/webhooks/'+h.id,{enabled:!h.enabled});toast(h.enabled?'Webhook paused':'Webhook resumed');loadTab()},
 whdel(e){confirmModal('Delete webhook?','Events stop being sent to this URL.','Delete','confwhdel',{a:e.dataset.a},true)},
 async confwhdel(e){await DEL('/webhooks/'+e.dataset.a);closeModal();toast('Webhook deleted');loadTab()},
 snap:e=>busy(e,async()=>{await POST('/backups',{});toast('Snapshot created');await loadTab()}),
 instbackup:e=>busy(e,async()=>{const j=await POST('/backups/instance');toast(j.status==='uploaded'?'Database backed up and uploaded to S3':j.status==='upload_failed'?'Backed up locally. S3 upload failed: '+j.error:'Database backed up on the server',j.status==='upload_failed'?'err':undefined);await loadTab()}),
 restoresnap(e){confirmModal('Restore this snapshot?','Every record in this workspace is replaced with the snapshot contents. A safety snapshot of the current data is taken first.','Restore','confrestore',{a:e.dataset.a},true)},
 async confrestore(e){const j=await POST('/backups/'+e.dataset.a+'/restore');closeModal();toast('Restored '+j.restored+' records');await Promise.all([loadRecords(),loadStats()]);loadTab()},
 async delsnap(e){await DEL('/backups/'+e.dataset.a);toast('Snapshot deleted');loadTab()},
};
document.addEventListener('click',e=>{
  const el=e.target.closest('[data-act]');if(el&&A[el.dataset.act]){e.preventDefault();try{const r=A[el.dataset.act](el,e);if(r&&r.catch)r.catch(x=>handleErr(x,$('#modal')&&!$('#modal').hidden?$('#modal'):$('#view')))}catch(x){handleErr(x)}return}
  if(e.target.id==='modal')closeModal();
  if(!e.target.closest('.side')&&!e.target.closest('.burger'))$('#app').classList.remove('open')});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal();if(e.key==='Enter'&&e.target.id==='gsearch'){ui.q=e.target.value;ui.st=ui.cat=ui.own='';ui.page=1;e.target.value='';go('records')}});
document.addEventListener('input',e=>{const t=e.target,id=t.id;
  if(id==='rq'){ui.q=t.value;ui.page=1;recView()}else if(id==='dq'){ui.dq=t.value;dashBody()}
  else if(id&&id.startsWith('ne-')){t.classList.remove('err');quality()}
  else if(t.dataset&&t.dataset.sel){t.checked?ui.sel.add(t.dataset.sel):ui.sel.delete(t.dataset.sel);recTable()}});
document.addEventListener('change',async e=>{const t=e.target,id=t.id,d=t.dataset||{};
  try{
  if(id==='rcat'){ui.cat=t.value;ui.page=1;recView()}else if(id==='rst'){ui.st=t.value;ui.page=1;recView()}else if(id==='rown'){ui.own=t.value;ui.page=1;recView()}
  else if(id==='dst'){ui.dst=t.value;dashBody()}else if(id==='dr'){ui.dr=+t.value;dashChart()}else if(id==='ar'){ui.ar=+t.value;render()}
  else if(id==='alog'){ui.alog=t.value;actList()}else if(id==='arange'){ui.arange=t.value;actList()}
  else if(id==='selall'){$$('[data-sel]').forEach(c=>{t.checked?ui.sel.add(c.dataset.sel):ui.sel.delete(c.dataset.sel)});recTable()}
  else if(id==='idest')ui.impSet.dest=t.value;else if(id==='idup')ui.impSet.dup=DUPMAP[t.value];else if(id==='ival')ui.impSet.val=t.checked;
  else if(id==='file'){readFile(t.files[0]);t.value=''}
  else if(d.map){ui.imp.map[d.map]=t.value}
  else if(d.role){await PATCH('/team/members/'+d.role,{role:t.value});await loadTeam();toast('Role updated');render()}
  else if(id==='gauto'){await PATCH('/integrations/google',{autosync:t.checked});toast(t.checked?'Auto-sync on':'Auto-sync off')}
  else if(d.ai!==undefined){const a=AD.actions[+d.ai];a[d.k]=t.value;if(d.k==='type'){const keep=a.type;for(const k of Object.keys(a))if(k!=='type')delete a[k];if(keep==='set_status')a.status='In review';if(keep==='email')a.to='owner';renderAD()}}
  else if(d.adt){AD.trigger[d.adt]=t.value;if(d.adt==='type'&&t.value!=='schedule'&&AD.actions.some(a=>a.type==='run_cleaner'))AD.actions=AD.actions.filter(a=>a.type!=='run_cleaner');renderAD()}
  else if(d.ads){AD.trigger.schedule[d.ads]=d.ads==='weekday'?+t.value:t.value;renderAD()}
  else if(d.adw){AD.trigger.where[d.adw]=t.value}
  }catch(x){handleErr(x)}});
document.addEventListener('input',e=>{const d=e.target.dataset||{};if(d.ai!==undefined&&e.target.matches('input,textarea'))AD.actions[+d.ai][d.k]=e.target.value;if(d.ads==='time'&&e.target.type==='time')AD.trigger.schedule.time=e.target.value});
['dragover','dragleave','drop'].forEach(ev=>document.addEventListener(ev,e=>{const d=e.target.closest&&e.target.closest('#drop');if(!d)return;e.preventDefault();d.classList.toggle('over',ev==='dragover');if(ev==='drop')readFile(e.dataTransfer.files[0])}));
window.addEventListener('beforeunload',()=>{if(es)es.close()});

/* ---------- bootstrap ---------- */
(async function(){
  const q=new URLSearchParams(location.search);
  const clean=()=>history.replaceState(null,'',location.pathname+location.hash);
  try{
    if(q.get('verify')){const t=q.get('verify');clean();try{await api('POST','/auth/verify',{token:t},{quiet:true});setTimeout(()=>toast('Email confirmed. You can log in now.'),100)}catch(e){setTimeout(()=>toast(e.message,'err'),100)}}
    if(q.get('reset')){PEND={reset:q.get('reset')};amode='reset';clean();showAuth();return}
    if(q.get('invite')){const tok=q.get('invite');clean();try{INV={...(await api('GET','/invites/'+encodeURIComponent(tok),undefined,{quiet:true})),token:tok};amode=INV.hasAccount?'login':'signup'}catch(e){setTimeout(()=>toast(e.message,'err'),100)}}
    let me=null;try{me=await api('GET','/auth/me',undefined,{quiet:true})}catch(e){}
    if(me){if(INV){try{const j=await POST('/invites/accept',{token:INV.token});me=j;INV=null;setTimeout(()=>toast('Joined '+j.workspace.name),150)}catch(e){setTimeout(()=>handleErr(e),150)}}await enterApp(me)}
    else{try{const g=new URLSearchParams(location.hash.split('?')[1]||'').get('google');if(g)history.replaceState(null,'',location.pathname)}catch(e){}if(!INV)amode='login';showAuth()}
    const g=new URLSearchParams(location.hash.split('?')[1]||'').get('google');
    if(g&&S.me){ui.stab='integ';location.hash='#prefs';setTimeout(()=>toast(g==='connected'?'Google account connected':'Google connection '+g,g==='connected'?undefined:'err'),300)}
  }catch(e){console.error(e);$('#boot').hidden=true;showAuth()}
})();
