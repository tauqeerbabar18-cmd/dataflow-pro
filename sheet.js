'use strict';
/* Spreadsheet-style view. Edits are applied instantly on screen and synced to the server in order; the server stays the source of truth. */
let TMP=0,SYNC=Promise.resolve();
const canEditCol=col=>can('records.write')||(can('records.status')&&col.k==='status');
const enqueueSync=fn=>{SYNC=SYNC.then(fn).catch(e=>handleErr(e));return SYNC};
function takeSrv(rec,sv){const a=adapt(sv);Object.assign(rec,a);delete rec.temp;rec.srv={...a}}
const apiField=(k,v)=>k==='owner'?{owner_id:v||null}:{[k]:v};
async function pushSet(rec,k){
  if(!rec||rec.temp||!rec.srv||String(rec.srv[k]??'')===String(rec[k]??''))return;
  try{const j=await PATCH('/records/'+rec.id,{...apiField(k,rec[k]),version:rec.version});takeSrv(rec,j.record)}
  catch(e){rec[k]=rec.srv[k];if(e.code==='version_conflict'){await loadRecords();sheetReload();toast('Someone else changed this record first. Your change was not saved.','err')}else handleErr(e)}}
function syncBatch(b){return enqueueSync(async()=>{let failed=0,last='';
  for(const e of b){const rec=S.records.find(x=>x.id===e.id);
    if(e.t==='add'){if(!rec||!rec.temp)continue;
      try{const j=await POST('/records',{name:rec.name,email:rec.email,phone:rec.phone,company:rec.company,category:rec.category,status:rec.status,owner_id:rec.owner||null,notes:rec.notes,checkDuplicate:false});takeSrv(rec,j.record)}
      catch(err){failed++;last=err.message;const f=err.fields&&Object.values(err.fields)[0];if(f)last=f;S.records=S.records.filter(x=>x!==rec);SH.rows=SH.rows.filter(x=>x!==rec)}}
    else if(e.t==='set')await pushSet(rec,e.k)}
  if(failed)toast((failed>1?failed+' rows were not saved. ':'Row not saved. ')+last,'err');
  sheetBody();loadStats().catch(()=>{})})}
/* ---------- sheet (spreadsheet-style entry) ---------- */
const SC=[{k:'id',l:'ID',w:96,ro:1},{k:'name',l:'Full name',w:190},{k:'email',l:'Email',w:230},{k:'phone',l:'Phone',w:160},{k:'company',l:'Company',w:190},{k:'category',l:'Category',w:130,opt:['Customer','Supplier','Inventory']},{k:'status',l:'Status',w:130,opt:['Complete','In review','Draft','Flagged']},{k:'owner',l:'Owner',w:90},{k:'notes',l:'Notes',w:260}];
const NC=SC.length;
const SH={rows:[],cur:{r:0,c:1},anc:{r:0,c:1},edit:false,undo:[],drag:null,wasCur:false,painted:[]};
const optsOf=c=>c.k==='owner'?S.team.map(m=>m.ini):c.opt;
function sheetList(){const L=S.records.filter(matches),s=ui.sort,num=x=>/^DF-/.test(x)?+String(x).slice(3):1e12+(+String(x).slice(4));
  L.sort((a,b)=>{if(!s)return num(a.id)-num(b.id);const d=s.k==='id'?num(a.id)-num(b.id):String(s.k==='owner'?ownerIni(a.owner):a[s.k]||'').localeCompare(String(s.k==='owner'?ownerIni(b.owner):b[s.k]||''),undefined,{numeric:true,sensitivity:'base'});return s.dir*d||num(a.id)-num(b.id)});return L}
function sheetShell(){const w=SC.reduce((a,c)=>a+c.w,0)+52;
  return `<div class="sbar"><button class="btn sm" data-act="addrow">＋ Add row</button><button class="btn sm" data-act="sundo">↶ Undo</button><button class="btn sm danger" data-act="sheetdel">Delete row(s)</button><span class="xs" id="sinfo"></span></div>${can("records.write")?"":`<div class="banner info">${can("records.status")?"Your role can change the Status column only.":"You have read-only access to records."}</div>`}
  <div class="sheet" id="sheet" tabindex="0" aria-label="Records spreadsheet"><table class="sh" style="width:${w}px"><colgroup><col style="width:52px">${SC.map(c=>`<col style="width:${c.w}px">`).join('')}</colgroup><thead><tr><th class="corner"></th>${SC.map((c,i)=>`<th data-col="${i}">${c.l}<button class="srt" data-act="sortcol" data-a="${c.k}" aria-label="Sort by ${c.l}">${ui.sort&&ui.sort.k===c.k?(ui.sort.dir>0?'▲':'▼'):'⇅'}</button></th>`).join('')}</tr></thead><tbody id="sbody"></tbody></table></div>
  <p class="xs" style="margin:12px 0 0">Click a cell and start typing. Enter moves down, Tab moves right, Esc cancels. Ctrl+V pastes rows copied from Google Sheets, Ctrl+Z undoes. The last row is always empty: type in it to add a record.</p>`}
const cellInner=(col,v)=>col.k==='owner'?esc(v?ownerIni(v):''):col.k==='status'&&v?`<span class="pill ${cls(v)}">${esc(v)}</span>`:esc(v);
const cellBad=(col,v)=>!!v&&((col.k==='email'&&!emailOk(v))||(col.k==='phone'&&!phoneOk(v)));
function sheetBody(){const rows=SH.rows;let h='';
  for(let r=0;r<=rows.length;r++){const rec=rows[r];h+=`<tr${rec?'':' class="ghost"'}><th class="rn" data-r="${r}" scope="row">${rec?r+1:'＋'}</th>`;
    for(let c=0;c<NC;c++){const col=SC[c],v=rec?rec[col.k]:'';h+=`<td data-r="${r}" data-c="${c}" class="${col.ro?'ro':''}${cellBad(col,v)?' bad':''}">${cellInner(col,v)}</td>`}h+='</tr>'}
  $('#sbody').innerHTML=h;SH.painted=[];paint(false);
  const n=rows.length;$('#sinfo').textContent=n+' row'+(n===1?'':'s')+(n!==S.records.length?' shown of '+S.records.length:'')+' · synced live'}
const cellEl=(r,c)=>{const tr=$('#sbody')&&$('#sbody').rows[r];return tr?tr.cells[c+1]:null};
const rng=()=>{const a=SH.anc,b=SH.cur;return{r1:Math.min(a.r,b.r),r2:Math.max(a.r,b.r),c1:Math.min(a.c,b.c),c2:Math.max(a.c,b.c)}};
function paint(scroll){SH.painted.forEach(e=>e.classList.remove('sel','cur','hl'));SH.painted=[];const g=rng(),tb=$('#sbody');if(!tb)return;
  for(let r=g.r1;r<=g.r2;r++){const tr=tb.rows[r];if(!tr)continue;tr.cells[0].classList.add('hl');SH.painted.push(tr.cells[0]);for(let c=g.c1;c<=g.c2;c++){const e=tr.cells[c+1];if(e){e.classList.add('sel');SH.painted.push(e)}}}
  const hr=$('#sheet thead tr');if(hr)for(let c=g.c1;c<=g.c2;c++){const th=hr.cells[c+1];if(th){th.classList.add('hl');SH.painted.push(th)}}
  const cu=cellEl(SH.cur.r,SH.cur.c);if(cu){cu.classList.add('cur');SH.painted.push(cu);if(scroll)cu.scrollIntoView({block:'nearest',inline:'nearest'})}}
function setCur(r,c,ext){r=Math.max(0,Math.min(SH.rows.length,r));c=Math.max(0,Math.min(NC-1,c));SH.cur={r,c};if(!ext)SH.anc={r,c};paint(true)}
const focusGrid=()=>{const g=$('#sheet');if(g)g.focus({preventScroll:true})};
function clampSel(){const m=SH.rows.length;[SH.cur,SH.anc].forEach(p=>{p.r=Math.min(p.r,m);p.c=Math.max(0,Math.min(p.c,NC-1))})}
function sheetInit(){SH.rows=sheetList();SH.edit=false;clampSel();sheetBody()}
function sheetReload(){SH.edit=false;SH.rows=sheetList();clampSel();sheetBody()}
function newRec(){return{id:'tmp-'+(++TMP),temp:1,version:0,name:'',email:'',phone:'',company:'',category:'Customer',status:'Draft',owner:S.me.id,created:Date.now(),updated:Date.now(),notes:'',priority:false}}
function ensureRow(r,b){while(SH.rows.length<=r){const x=newRec();S.records.push(x);SH.rows.push(x);b.push({t:'add',id:x.id})}return SH.rows[r]}
function setCell(r,c,val,b){const col=SC[c];if(col.ro||!canEditCol(col))return false;val=String(val==null?'':val).replace(/\s*\r?\n\s*/g,' ').trim();
  const list=optsOf(col);if(list){const m=list.find(o=>o.toLowerCase()===val.toLowerCase());if(!m)return false;val=m;if(col.k==='owner'){const mem=S.team.find(t=>t.ini===m);val=mem?mem.id:''}}
  let rec=SH.rows[r];if(!rec){if(val==='')return false;rec=ensureRow(r,b)}
  const old=rec[col.k];if(old===val)return false;b.push({t:'set',id:rec.id,k:col.k,old});rec[col.k]=val;rec.updated=Date.now();return true}
function pushUndo(b){if(b.length){SH.undo.push(b);if(SH.undo.length>100)SH.undo.shift()}}
function afterEdit(b){sheetBody();syncBatch(b)}
function commitCell(r,c,val){const b=[];setCell(r,c,val,b);if(b.length){pushUndo(b);afterEdit(b);return true}return false}
function sheetCellRefresh(r,c){const td=cellEl(r,c);if(!td)return;const rec=SH.rows[r],col=SC[c],v=rec?rec[col.k]:'';td.innerHTML=cellInner(col,v);td.classList.toggle('bad',cellBad(col,v))}
function startEdit(init){const {r,c}=SH.cur,col=SC[c];if(col.ro||SH.edit||!canEditCol(col)){if(!col.ro&&!SH.edit)toast('Your role cannot edit this column','err');return}const td=cellEl(r,c);if(!td)return;const rec=SH.rows[r],old=rec?(col.k==='owner'?ownerIni(rec.owner):rec[col.k]):'',list=optsOf(col);SH.edit=true;td.classList.add('ed');
  if(list){td.innerHTML=`<select class="ced" aria-label="${col.l}">${rec?'':'<option value=""></option>'}${list.map(o=>`<option${o===old?' selected':''}>${esc(o)}</option>`).join('')}</select>`;const s=td.firstChild;s.focus();try{s.showPicker()}catch(e){}
    s.onchange=()=>endEdit(true,1,0);s.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape'){e.preventDefault();endEdit(false)}else if(e.key==='Enter'){e.preventDefault();endEdit(true,1,0)}else if(e.key==='Tab'){e.preventDefault();endEdit(true,0,e.shiftKey?-1:1)}};s.onblur=()=>endEdit(false,0,0,true)}
  else{td.innerHTML='<input class="ced" autocomplete="off" spellcheck="false">';const i=td.firstChild;i.value=init!=null?init:old;i.focus();const L=i.value.length;i.setSelectionRange(L,L);
    i.onkeydown=e=>{e.stopPropagation();const k=e.key;if(k==='Enter'){e.preventDefault();endEdit(true,e.shiftKey?-1:1,0)}else if(k==='Tab'){e.preventDefault();endEdit(true,0,e.shiftKey?-1:1)}else if(k==='Escape'){e.preventDefault();endEdit(false)}else if(k==='ArrowUp'||k==='ArrowDown'){e.preventDefault();endEdit(true,k==='ArrowUp'?-1:1,0)}};
    i.onblur=()=>endEdit(true,0,0,true)}}
function endEdit(commit,dr,dc,noFocus){if(!SH.edit)return;SH.edit=false;const {r,c}=SH.cur,td=cellEl(r,c);let val=null;
  if(td){td.classList.remove('ed');const f=td.querySelector('.ced');if(f)val=f.value}
  if(commit&&val!=null){if(!commitCell(r,c,val))sheetCellRefresh(r,c)}else sheetCellRefresh(r,c);
  if(dr||dc)setCur(SH.cur.r+(dr||0),SH.cur.c+(dc||0));if(!noFocus)focusGrid()}
function clearRange(){const g=rng(),b=[];for(let r=g.r1;r<=Math.min(g.r2,SH.rows.length-1);r++)for(let c=g.c1;c<=g.c2;c++){const col=SC[c];if(col.ro||optsOf(col))continue;setCell(r,c,'',b)}if(b.length){pushUndo(b);afterEdit(b)}}
function sheetUndo(){const b=SH.undo.pop();if(!b){toast('Nothing to undo');return}
  const sets=[],adds=[],dels=[];
  for(let i=b.length-1;i>=0;i--){const e=b[i];
    if(e.t==='set'){const r=S.records.find(x=>x.id===e.id);if(r){r[e.k]=e.old;sets.push([r,e.k])}}
    else if(e.t==='add'){const r=S.records.find(x=>x.id===e.id);if(r&&r.srv)adds.push(r.id);S.records=S.records.filter(x=>x.id!==e.id);SH.rows=SH.rows.filter(x=>x.id!==e.id)}
    else if(e.t==='del'){S.records.push(e.rec);SH.rows.splice(Math.min(e.idx,SH.rows.length),0,e.rec);dels.push(e.rec)}}
  clampSel();sheetBody();toast('Undone');
  enqueueSync(async()=>{
    for(const[r,k]of sets)await pushSet(r,k);
    for(const id of adds){try{await DEL('/records/'+id)}catch(e){handleErr(e)}}
    for(const r of dels){if(r.srv){try{await POST('/trash/'+r.id+'/restore')}catch(e){handleErr(e)}}}
    if(adds.length||dels.length){await loadRecords();sheetReload()}else sheetBody()})}
function sheetDelete(){if(!can('records.delete')){toast('Your role cannot delete records','err');return}
  const g=rng(),b=[],top=Math.min(g.r2,SH.rows.length-1);if(g.r1>top){toast('Select a row first');return}
  const ids=[];
  for(let r=top;r>=g.r1;r--){const rec=SH.rows[r];S.records=S.records.filter(x=>x.id!==rec.id);SH.rows.splice(r,1);b.push({t:'del',rec,idx:r});if(rec.srv)ids.push(rec.id)}
  pushUndo(b);SH.cur={r:Math.min(g.r1,SH.rows.length),c:SH.cur.c};SH.anc={...SH.cur};sheetBody();
  toast('Moved '+b.length+' row'+(b.length===1?'':'s')+' to Trash. Ctrl+Z restores.');
  if(ids.length)enqueueSync(async()=>{await POST('/records/bulk',{ids,action:'delete'});loadStats().catch(()=>{})})}
function pasteGrid(text){if(!can('records.write')&&!can('records.status')){toast('Your role cannot edit records','err');return}const data=parseTSV(text);if(!data.length)return;const g=rng(),b=[],r0=g.r1,c0=Math.max(1,g.c1);
  const single=data.length===1&&data[0].length===1&&(g.r2>g.r1||g.c2>g.c1);
  if(single){for(let r=g.r1;r<=g.r2;r++)for(let c=c0;c<=g.c2;c++){if(r>=SH.rows.length&&!data[0][0])continue;if(r>=SH.rows.length)ensureRow(r,b);setCell(r,c,data[0][0],b)}}
  else data.forEach((row,i)=>{if(!row.some(v=>String(v).trim()!==''))return;const r=r0+i;ensureRow(r,b);row.forEach((v,j)=>{const c=c0+j;if(c<NC)setCell(r,c,v,b)})});
  if(!b.length){toast('Nothing was pasted. Check the columns and values.');return}
  pushUndo(b);afterEdit(b);const w=Math.max(...data.map(x=>x.length));
  SH.anc={r:r0,c:c0};SH.cur={r:Math.min(r0+data.length-1,SH.rows.length-1),c:Math.min(NC-1,c0+w-1)};paint(true);toast('Pasted '+data.length+' row'+(data.length===1?'':'s'))}
function rangeTSV(){const g=rng(),L=[];for(let r=g.r1;r<=g.r2;r++){const rec=SH.rows[r],row=[];for(let c=g.c1;c<=g.c2;c++)row.push(rec?String(SC[c].k==='owner'?ownerIni(rec.owner):rec[SC[c].k]).replace(/[\t\n\r]/g,' '):'');L.push(row.join('\t'))}return L.join('\n')}
const sheetActive=()=>{const g=$('#sheet');return !!g&&!SH.edit&&document.activeElement===g&&$('#modal').hidden};
document.addEventListener('keydown',e=>{if(!sheetActive())return;const k=e.key,ctrl=e.ctrlKey||e.metaKey;
  if(ctrl){if(k==='z'||k==='Z'){e.preventDefault();sheetUndo()}else if(k==='a'||k==='A'){e.preventDefault();SH.anc={r:0,c:0};SH.cur={r:Math.max(0,SH.rows.length-1),c:NC-1};paint()}return}
  if(k.startsWith('Arrow')){e.preventDefault();const d={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]}[k];setCur(SH.cur.r+d[0],SH.cur.c+d[1],e.shiftKey)}
  else if(k==='Enter'||k==='F2'){e.preventDefault();startEdit()}
  else if(k==='Tab'){const R=SH.rows.length,{r,c}=SH.cur;if(!e.shiftKey&&r===R&&c===NC-1)return;if(e.shiftKey&&r===0&&c===0)return;e.preventDefault();
    if(!e.shiftKey)c===NC-1?setCur(r+1,1):setCur(r,c+1);else c===0?setCur(r-1,NC-1):setCur(r,c-1)}
  else if(k==='Delete'||k==='Backspace'){e.preventDefault();clearRange()}
  else if(k.length===1&&!e.altKey){e.preventDefault();const col=SC[SH.cur.c];if(col.ro)return;const list=optsOf(col);
    if(list){const m=list.find(o=>o.toLowerCase().startsWith(k.toLowerCase()));if(m)commitCell(SH.cur.r,SH.cur.c,m)}else startEdit(k)}});
document.addEventListener('copy',e=>{if(!sheetActive())return;e.clipboardData.setData('text/plain',rangeTSV());e.preventDefault()});
document.addEventListener('cut',e=>{if(!sheetActive())return;e.clipboardData.setData('text/plain',rangeTSV());e.preventDefault();clearRange()});
document.addEventListener('paste',e=>{if(!sheetActive())return;const t=(e.clipboardData||window.clipboardData).getData('text');if(!t)return;e.preventDefault();pasteGrid(t)});
document.addEventListener('mousedown',e=>{if(!e.target.closest||!e.target.closest('#sheet')||e.target.closest('.srt')||e.target.closest('.ced'))return;
  const td=e.target.closest('td'),rn=e.target.closest('th.rn'),th=e.target.closest('thead th[data-col]'),R=SH.rows.length;
  if(SH.edit)endEdit(true,0,0,true);
  if(td){const r=+td.dataset.r,c=+td.dataset.c;SH.wasCur=!e.shiftKey&&SH.cur.r===r&&SH.cur.c===c&&SH.anc.r===r&&SH.anc.c===c;setCur(r,c,e.shiftKey);SH.drag='cell'}
  else if(rn){const r=+rn.dataset.r;if(e.shiftKey)SH.cur={r,c:NC-1};else{SH.anc={r,c:0};SH.cur={r,c:NC-1}}paint();SH.drag='row'}
  else if(th){const c=+th.dataset.col;SH.anc={r:0,c};SH.cur={r:Math.max(0,R-1),c};paint()}
  focusGrid()});
document.addEventListener('mouseover',e=>{if(!SH.drag||!e.target.closest||!e.target.closest('#sheet'))return;const td=e.target.closest('td'),rn=e.target.closest('th.rn');
  if(SH.drag==='cell'&&td){const r=+td.dataset.r,c=+td.dataset.c;if(r!==SH.cur.r||c!==SH.cur.c){SH.cur={r,c};paint()}}
  else if(SH.drag==='row'&&(rn||td)){const r=+(rn||td).dataset.r;if(r!==SH.cur.r){SH.cur={r,c:NC-1};paint()}}});
document.addEventListener('mouseup',()=>{SH.drag=null});
document.addEventListener('dblclick',e=>{if(e.target.closest&&e.target.closest('#sheet td')&&!e.target.closest('.ced'))startEdit()});
document.addEventListener('click',e=>{if(SH.wasCur&&e.target.closest&&e.target.closest('#sheet td')&&matchMedia('(pointer:coarse)').matches){SH.wasCur=false;startEdit()}});

