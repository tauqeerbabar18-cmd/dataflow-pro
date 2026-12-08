'use strict';
/* Pages: dashboard, records, new entry, import. */
const ui={view:'sheet',sort:null,q:'',cat:'',st:'',own:'',page:1,sel:new Set(),dq:'',dst:'',dr:7,ar:30,stab:'general',alog:'',arange:'30',imp:null,impSet:{dest:'Customer',dup:'',val:true},run:null};
const PS=8,STATUSES=['Complete','In review','Draft','Flagged'],CATS=['Customer','Supplier','Inventory'];

async function loadRecords(){const j=await GET('/records?limit=5000&sort=created&dir=desc');S.records=j.records.map(r=>{const x=adapt(r);x.srv={...x};return x})}
async function loadTeam(){const j=await GET('/team');S.team=j.members;S.invites=j.invites||[];computeIni()}
async function loadStats(){S.stats=await GET('/stats?days=90')}
async function loadActivity(){if(!can('activity.read'))return;const j=await GET('/activity?limit=300');S.activity=j.activity}
async function loadImports(){const j=await GET('/imports');S.imports=j.imports}
async function loadPrev(){if(can('cleaner.run'))ui.prev=await GET('/cleaner/preview')}
const accNow=()=>{if(ui.prev&&can('cleaner.run'))return ui.prev.accuracy;const s=S.stats;return s&&s.total?Math.max(0,100*(1-s.withIssues/s.total)):100};

function matches(r){const q=ui.q.trim().toLowerCase();return (!q||(r.name+' '+r.id+' '+r.email+' '+r.company+' '+r.phone).toLowerCase().includes(q))&&(!ui.cat||r.category===ui.cat)&&(!ui.st||r.status===ui.st)&&(!ui.own||r.owner===ui.own)}
const filtered=()=>S.records.filter(matches).sort((a,b)=>b.updated-a.updated);
const recView=()=>ui.view==='sheet'?sheetReload():recTable();
const rowActions=r=>`<button class="dots" data-act="rowmenu" data-a="${esc(r.id)}" aria-label="Actions for ${esc(r.name||r.id)}">•••</button>`;
const nameOf=r=>r.name||r.email||r.id;

/* ---------- dashboard ---------- */
function pDashboard(){
  const hr=new Date().getHours(),greet=hr<12?'Good morning':hr<17?'Good afternoon':'Good evening';
  const t0=sod(Date.now()),done=S.records.filter(r=>r.status==='Complete'&&sod(r.updated)===t0).length,newToday=S.records.filter(r=>sod(r.created)===t0).length,
    pend=S.records.filter(r=>r.status==='In review').length,flag=S.records.filter(r=>r.status==='Flagged').length,acc=accNow();
  return `<div class="ph"><div><h1>${greet}, ${esc(S.me.name.split(' ')[0])} <span style="color:var(--accent)">✦</span></h1><p class="sub">Here's what's happening across your data workspace today.</p></div>${can('records.write')?'<button class="btn pri" data-act="go" data-a="new-entry">＋ Create new entry</button>':''}</div>
  <div class="grid g4">
    <div class="card stat"><div><div class="l">Total records</div><div class="v">${S.records.length.toLocaleString()}</div><div class="d"><span class="up">+${newToday}</span> added today</div></div><div class="ico">▤</div></div>
    <div class="card stat"><div><div class="l">Completed today</div><div class="v">${done.toLocaleString()}</div><div class="d">marked complete today</div></div><div class="ico">✓</div></div>
    <div class="card stat"><div><div class="l">Pending review</div><div class="v">${pend}</div><div class="d warnc">• ${flag} need attention</div></div><div class="ico w">◷</div></div>
    <div class="card stat"><div><div class="l">Data accuracy</div><div class="v">${S.records.length?acc.toFixed(1)+'%':'—'}</div><div class="d">quality score</div></div>${ring(Math.round(acc))}</div>
  </div>
  <div class="grid g32">
    <div class="card"><div class="ch"><div><h2>Data activity</h2><p>Records processed over time <span style="color:var(--accent)">— added</span> <span style="color:var(--accent2)">- - completed</span></p></div>
      <select style="width:auto" id="dr" aria-label="Range">${opts([[7,'Last 7 days'],[14,'Last 14 days'],[30,'Last 30 days']],ui.dr)}</select></div><div id="dchart"></div></div>
    <div class="card"><div class="ch"><div><h2>Quick actions</h2><p>Jump back into your workflow</p></div></div><div class="ql">
      ${can('records.write')?'<button class="qi" data-act="go" data-a="new-entry"><span class="ico">＋</span><span><b>Add a new record</b><small>Create an entry from scratch</small></span><span class="ar">→</span></button>':''}
      ${can('import')?'<button class="qi" data-act="go" data-a="import"><span class="ico">⇧</span><span><b>Import spreadsheet</b><small>Upload CSV or Excel file</small></span><span class="ar">→</span></button>':''}
      <button class="qi" data-act="flagged"><span class="ico">⌕</span><span><b>Review flagged data</b><small>${flag} records need your attention</small></span><span class="ar">→</span></button>
      <a href="#ai-cleaner" style="color:var(--accent);font-size:13px;margin-top:6px">Explore all tools →</a></div></div>
  </div>
  <div class="card"><div class="ch"><div><h2>Recent records</h2><p>Track and manage your latest data entries</p></div>
    <div class="filters" style="margin:0"><input class="inp" id="dq" placeholder="Search records..." value="${esc(ui.dq)}" aria-label="Search recent records"><select id="dst" aria-label="Status filter">${opts(STATUSES,ui.dst,'Filter')}</select><button class="btn" data-act="go" data-a="records">View all</button></div></div>
    <div class="tw"><table><thead><tr><th>Record ID</th><th>Name</th><th>Category</th><th>Last updated</th><th>Status</th><th>Owner</th><th></th></tr></thead><tbody id="dbody"></tbody></table></div></div>`}
function dashBody(){const q=ui.dq.trim().toLowerCase();
  const rows=S.records.filter(r=>(!q||(r.name+r.id).toLowerCase().includes(q))&&(!ui.dst||r.status===ui.dst)).sort((a,b)=>b.updated-a.updated).slice(0,4);
  $('#dbody').innerHTML=rows.map(r=>`<tr><td># ${esc(r.id)}</td><td>${esc(nameOf(r))}</td><td class="m">${r.category}</td><td class="m">${fmtDay(r.updated)}</td><td><span class="pill ${cls(r.status)}">${r.status}</span></td><td class="m">${esc(ownerIni(r.owner))}</td><td>${rowActions(r)}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">'+(S.records.length?'No records match.':'No records yet. Add your first record or import a file.')+'</td></tr>'}
function dashChart(){const n=+ui.dr,sr=series(n,0),lb=sr.map((_,i)=>dayLabel(n-1-i,n<=7));$('#dchart').innerHTML=lineChart(sr,lb)+(sr.some(x=>x[0])?'':'<p class="xs" style="text-align:center;margin:8px 0 0">No activity yet. This chart fills in as you add records.</p>')}

/* ---------- records ---------- */
function pRecords(){const sh=ui.view==='sheet';return `<div class="ph"><div><h1>All records</h1><p class="sub">${sh?'Type straight into cells like a spreadsheet, or paste rows copied from Google Sheets.':'Search, filter, edit and organize every record in one place.'}</p></div><div class="seg" role="group" aria-label="View"><button class="${sh?'on':''}" data-act="view" data-a="sheet">▦ Sheet</button><button class="${sh?'':'on'}" data-act="view" data-a="table">☰ Table</button></div></div>
  <div class="card"><div class="filters"><input class="inp grow" id="rq" placeholder="Search name, ID, email..." value="${esc(ui.q)}" aria-label="Search records">
    <select id="rcat" aria-label="Category">${opts(CATS,ui.cat,'Category')}</select>
    <select id="rst" aria-label="Status">${opts(STATUSES,ui.st,'Status')}</select>
    <select id="rown" aria-label="Owner">${opts(ownerOpts(),ui.own,'Owner')}</select>
    ${can('export')?'<a class="btn" href="/api/export.csv" download>⇩ CSV</a>':''}
    ${sh||!can('records.write')?'':'<button class="btn pri" data-act="addrec">＋ Add record</button>'}</div>
  ${sh?sheetShell():tableShell()}</div>`}
function tableShell(){return `<div class="ch"><div><h2>All records</h2><p id="rmeta"></p></div><div id="bulk"></div></div>
  <div class="tw"><table><thead><tr><th style="width:34px"><input type="checkbox" id="selall" aria-label="Select all on page"></th><th>Record ID</th><th>Full name</th><th>Category</th><th>Updated</th><th>Status</th><th>Assignee</th><th></th></tr></thead><tbody id="rbody"></tbody></table></div>
  <div class="pager"><span id="rshow"></span><div class="pg" id="rpg"></div></div>`}
function recTable(){
  const list=filtered(),pages=Math.max(1,Math.ceil(list.length/PS));if(ui.page>pages)ui.page=pages;
  const s=(ui.page-1)*PS,rows=list.slice(s,s+PS);
  $('#rmeta').textContent=S.records.length.toLocaleString()+' records · live'+(list.length!==S.records.length?' · '+list.length+' match':'');
  $('#rbody').innerHTML=rows.map(r=>`<tr><td><input type="checkbox" data-sel="${esc(r.id)}" ${ui.sel.has(r.id)?'checked':''} aria-label="Select ${esc(nameOf(r))}"></td><td>#${esc(r.id)}</td><td>${esc(nameOf(r))}${r.priority?' <span class="warnc" title="Priority">★</span>':''}</td><td class="m">${r.category}</td><td class="m">${fmtDay(r.updated)}</td><td><span class="pill ${cls(r.status)}">${r.status}</span></td><td class="m">${esc(ownerIni(r.owner))}</td><td>${rowActions(r)}</td></tr>`).join('')||`<tr><td colspan="8" class="empty">${S.records.length?'No records match your filters.':'No records yet. Add your first record, import a file, or switch to Sheet view.'}</td></tr>`;
  $('#rshow').textContent=list.length?`Showing ${s+1}–${s+rows.length} of ${list.length.toLocaleString()} records`:'Showing 0 records';
  let pg=`<button data-act="pg" data-a="${ui.page-1}" ${ui.page<=1?'disabled':''} aria-label="Previous page">←</button>`;
  const from=Math.max(1,ui.page-3),to=Math.min(pages,from+6);
  for(let i=from;i<=to;i++)pg+=`<button class="${i===ui.page?'on':''}" data-act="pg" data-a="${i}">${i}</button>`;
  pg+=`<button data-act="pg" data-a="${ui.page+1}" ${ui.page>=pages?'disabled':''} aria-label="Next page">→</button>`;$('#rpg').innerHTML=pg;
  const n=ui.sel.size;$('#bulk').innerHTML=n?`<span class="xs">${n} selected</span> ${can('records.status')?'<button class="btn sm" data-act="bulk" data-a="Complete">Mark complete</button>':''} ${can('records.delete')?'<button class="btn sm danger" data-act="bulkdel">Delete</button>':''}`:'';
  const sa=$('#selall');if(sa)sa.checked=rows.length>0&&rows.every(r=>ui.sel.has(r.id))}

const FIELDS=['name','email','phone','company','category','owner'];
function fieldsHtml(p,r){r=r||{};return `<div class="frm">
  ${fld(p+'-name','Full name',{rule:'req',value:r.name,ph:'e.g. Ayesha Khan',f:'name',auto:'off'}).replace('data-v="req"','data-v="req" data-soft="1"')}
  ${fld(p+'-email','Email address',{rule:'emailopt',value:r.email,ph:'name@company.com',f:'email',auto:'off'})}
  ${fld(p+'-phone','Phone number',{rule:'phoneopt',value:r.phone,ph:'+92 300 1234567',f:'phone',auto:'off'})}
  ${fld(p+'-company','Company / organization',{value:r.company,ph:'Company name',f:'company'})}
  <div class="fld"><label class="f" for="${p}-category">Record category</label><select id="${p}-category" data-f="category">${opts(CATS,r.category,'Select a category')}</select><div class="fmsg" id="${p}-category-msg"></div></div>
  <div class="fld"><label class="f" for="${p}-owner">Assigned owner</label><select id="${p}-owner" data-f="owner_id">${opts(ownerOpts(),r.owner,'Choose team member')}</select><div class="fmsg" id="${p}-owner-msg"></div></div></div>`}
const getF=p=>{const o={};FIELDS.forEach(f=>o[f]=($('#'+p+'-'+f).value||'').trim());return o};
const apiRec=v=>({name:v.name,email:v.email,phone:v.phone,company:v.company,...(v.category?{category:v.category}:{}),owner_id:v.owner||null});
function findDup(v,skip){const e=(v.email||'').toLowerCase(),n=(v.name||'').toLowerCase();return S.records.find(r=>r.id!==skip&&((e&&r.email.toLowerCase()===e)||(n&&r.name.toLowerCase()===n)))}

/* ---------- new entry ---------- */
function pNew(){const d=S.draft||{};return `<div class="ph"><div><h1>Create new entry</h1><p class="sub">Capture clean, complete information with live field validation.</p></div></div>
  <div class="grid g32" style="align-items:start"><div class="card"><div class="ch"><div><h2>Record details</h2><p>Enter the core information for this record</p></div></div>
    ${fieldsHtml('ne',d)}
    <div style="margin-top:18px"><label class="f" for="ne-notes">NOTES</label><textarea id="ne-notes" placeholder="Add context, comments or additional details...">${esc(d.notes)}</textarea></div>
    <label class="chk" style="margin-top:16px"><input type="checkbox" id="ne-pri" ${d.priority?'checked':''}> Mark as priority record</label></div>
   <div><div class="card" style="margin-bottom:16px"><div class="ch"><div><h2>Entry quality</h2><p>Live validation checklist</p></div></div><div id="qual"></div></div>
    <div class="card" style="margin-bottom:16px"><h2 style="margin-bottom:14px">Smart suggestions</h2><div class="ql">
      <button class="qi" data-act="autofill"><span>✦</span><span><b>Autofill from notes</b><small>Paste text into Notes, then pull out email and phone</small></span></button>
      <button class="qi" data-act="dupcheck"><span>✦</span><span><b>Detect possible duplicates</b><small>Checks name and email against your records</small></span></button>
      <button class="qi" data-act="aicat"><span>✦</span><span><b>Suggest a category</b><small>Based on keywords in company and notes</small></span></button></div></div>
    <div class="rowf"><button class="btn" style="flex:1" data-act="savedraft">Save draft</button><button class="btn pri" style="flex:1" data-act="create">Create record →</button></div></div></div>`}
function quality(){
  const v=getF('ne'),notes=$('#ne-notes').value.trim(),filled=FIELDS.filter(f=>v[f]).length,left=6-filled;
  const eS=!v.email?['','Not checked yet']:emailOk(v.email)?['ok','Looks valid']:['bad','Check the format, e.g. name@company.com'];
  const d=(v.name||v.email)?findDup(v):null,dS=d?['bad','Possible duplicate of #'+d.id+' ('+nameOf(d)+')']:(v.name||v.email)?['ok','No duplicates found']:['','Will run on save'];
  const pct=Math.round((filled+(notes?1:0))/7*100);
  const it=(s,t)=>`<div class="chk-i"><span class="dot ${s[0]}">${s[0]==='bad'?'!':'✓'}</span><div>${t}<small>${esc(s[1])}</small></div></div>`;
  $('#qual').innerHTML=it([left?'':'ok',left+' of 6 remaining'],'Required fields')+it(eS,'Email format')+it(dS,'Duplicate check')+it([pct===100?'ok':'',pct+'% complete'],'Data completeness')}
async function createRecord(force){
  const root=$('#view');if(!vform(root))return;
  const v=getF('ne');
  if(!v.name&&!v.email&&!v.phone){toast('Enter at least a name, email or phone','err');$('#ne-name').focus();return}
  const body={...apiRec(v),notes:$('#ne-notes').value.trim(),priority:$('#ne-pri').checked,status:v.name&&v.email&&v.phone&&v.company?'Complete':'Draft',checkDuplicate:!force};
  try{const j=await POST('/records',body);S.draft=null;toast('Created record '+j.record.id);await loadRecords();go('records')}
  catch(e){if(e.code==='duplicate'){modal('Possible duplicate',`<p class="sub">${esc(nameOf(e.data.existing))} (#${esc(e.data.existing.id)}) already uses this email or phone. Create a new record anyway?</p>`,'<button class="btn" data-act="close">Go back</button><button class="btn pri" data-act="forcecreate">Create anyway</button>')}else handleErr(e,root)}}

/* ---------- import ---------- */
const DUPMAP={'Skip duplicate rows':'skip','Overwrite existing':'overwrite','Import all rows':'all'},DUPLBL={skip:'Skip duplicate rows',overwrite:'Overwrite existing',all:'Import all rows'};
function pImport(){const im=ui.imp,st=ui.impSet,dm=st.dup||(S.ws.settings.dupMode||'skip');
  return `<div class="ph"><div><h1>Import center</h1><p class="sub">Upload, map, validate and sync large datasets with confidence.</p></div></div>
  <div class="grid g32" style="align-items:start"><div class="card"><div class="ch"><div><h2>Upload your data</h2><p>Bring in CSV or Excel files and map fields automatically</p></div></div>
    <div class="drop" id="drop"><div class="big">⇧</div><b style="font-size:17px">Drag &amp; drop your file here</b><p class="sub" style="margin:6px 0 16px">or browse files from your computer</p>
      <button class="btn pri" data-act="pick">Choose file</button> <button class="btn" data-act="template">Download CSV template</button><input type="file" id="file" accept=".csv,.xlsx,.xls" hidden></div>
    <p class="hint" style="margin:16px 0 0">SUPPORTED: .CSV  .XLSX  .XLS  ·  UP TO 20,000 ROWS PER IMPORT</p></div>
   <div class="card"><div class="ch"><h2>Import settings</h2></div>
    <label class="f" for="idest">Default category</label><select id="idest">${opts([['Customer','Customer records'],['Supplier','Supplier list'],['Inventory','Inventory items']],st.dest)}</select>
    <label class="f" for="idup" style="margin-top:16px">Duplicate handling</label><select id="idup">${opts(Object.entries(DUPLBL).map(([k,v])=>[v,v]),DUPLBL[dm])}</select>
    <label class="chk" style="margin-top:16px"><input type="checkbox" id="ival" ${st.val?'checked':''}> Skip rows with an invalid email</label></div></div>
  <div id="imap">${im?mapHtml():''}</div>
  <div class="card"><div class="ch"><div><h2>Recent imports</h2><p>Monitor previous upload jobs and their results</p></div></div><div class="tw"><table><thead><tr><th>File name</th><th>Date</th><th>By</th><th>Created</th><th>Updated</th><th>Skipped</th><th>Invalid</th></tr></thead><tbody>
    ${(S.imports||[]).map(i=>`<tr><td>${esc(i.file)}</td><td class="m">${fmtDate(i.created_at)}</td><td class="m">${esc(i.by||'')}</td><td class="m">${i.created}</td><td class="m">${i.updated}</td><td class="m">${i.skipped}</td><td class="m">${i.invalid}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">No imports yet. Upload a file to get started.</td></tr>'}</tbody></table></div></div>`}
const IMPF=[['name','Name',/name/i],['email','Email',/mail/i],['phone','Phone',/phone|mobile|cell/i],['company','Company',/company|org/i],['category','Category',/categ|type/i],['notes','Notes',/note|comment/i]];
function mapHtml(){const im=ui.imp;return `<div class="card" style="margin-bottom:16px"><div class="ch"><div><h2>Map fields · ${esc(im.file)}</h2><p>${im.rows.length.toLocaleString()} rows found. Check the column mapping, then import.</p></div><button class="btn pri" data-act="doimport">Import ${im.rows.length.toLocaleString()} rows</button></div>
  <div class="frm" style="margin-bottom:18px">${IMPF.map(f=>`<div><label class="f" for="map-${f[0]}">${f[1]}</label><select id="map-${f[0]}" data-map="${f[0]}">${opts(im.headers.map((h,i)=>[String(i),h||('Column '+(i+1))]),String(im.map[f[0]]),'— skip —')}</select></div>`).join('')}</div>
  <div class="tw"><table><thead><tr>${im.headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${im.rows.slice(0,5).map(r=>`<tr>${im.headers.map((_,i)=>`<td class="m">${esc(r[i])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`}
function setImport(name,grid){if(grid.length<2){toast('That file has no data rows','err');return}
  const headers=grid[0].map(h=>String(h).trim()),map={};IMPF.forEach(f=>{const i=headers.findIndex(h=>f[2].test(h));map[f[0]]=i>=0?i:''});
  ui.imp={file:name,headers,rows:grid.slice(1).map(r=>r.map(c=>String(c==null?'':c).trim())),map};$('#imap').innerHTML=mapHtml();$('#imap').scrollIntoView({behavior:'smooth',block:'nearest'});toast('Read '+ui.imp.rows.length.toLocaleString()+' rows from '+name)}
function readFile(f){if(!f)return;const ext=f.name.split('.').pop().toLowerCase();
  if(f.size>20*1048576){toast('File is larger than 20 MB','err');return}
  const fr=new FileReader();
  if(ext==='csv'){fr.onload=()=>setImport(f.name,parseCSV(String(fr.result)));fr.readAsText(f)}
  else if(ext==='xlsx'||ext==='xls'){if(!window.XLSX){toast('Excel support did not load. Export the sheet as CSV and try again.','err');return}
    fr.onload=()=>{try{const wb=XLSX.read(fr.result,{type:'array'}),ws=wb.Sheets[wb.SheetNames[0]];setImport(f.name,XLSX.utils.sheet_to_json(ws,{header:1,defval:''}))}catch(e){toast('Could not read that spreadsheet','err')}};fr.readAsArrayBuffer(f)}
  else toast('Use a .csv, .xlsx or .xls file','err')}
async function doImport(btn){const im=ui.imp;if(!im)return;const st=ui.impSet,mode=DUPMAP[$('#idup').value]||'skip';
  const g=(r,k)=>im.map[k]===''||im.map[k]==null?'':(r[+im.map[k]]||'');let pre=0;
  const rows=[];im.rows.forEach(r=>{const o={name:g(r,'name'),email:g(r,'email'),phone:g(r,'phone'),company:g(r,'company'),category:CATS.includes(g(r,'category'))?g(r,'category'):st.dest,notes:g(r,'notes')};
    if(st.val&&o.email&&!emailOk(o.email)){pre++;return}rows.push(o)});
  if(!rows.length){toast('No importable rows. Check the column mapping.','err');return}
  const j=await POST('/import',{file:im.file,rows,mode});
  ui.imp=null;await Promise.all([loadRecords(),loadImports(),loadStats()]);
  toast(`Imported: ${j.created} new, ${j.updated} updated, ${j.skipped} duplicates skipped, ${j.invalid+pre} invalid`);render()}
