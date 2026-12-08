'use strict';
/* DataFlow Pro: core helpers, API client, toasts, live validation, charts. Shared by the other scripts (classic scripts share one global scope). */
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DAY=864e5,HR=36e5;
const sod=t=>{const d=new Date(t);d.setHours(0,0,0,0);return d.getTime()};
const fmtTime=t=>new Date(t).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function fmtDate(t){const d=new Date(t),f=S.ws&&S.ws.settings&&S.ws.settings.dateFormat,dd=String(d.getDate()).padStart(2,'0'),mm=String(d.getMonth()+1).padStart(2,'0');
  return f==='DD/MM/YYYY'?`${dd}/${mm}/${d.getFullYear()}`:f==='YYYY-MM-DD'?`${d.getFullYear()}-${mm}-${dd}`:`${MON[d.getMonth()]} ${dd}, ${d.getFullYear()}`}
function fmtDay(t){const d=Math.round((sod(Date.now())-sod(t))/DAY);if(d<=0)return 'Today, '+fmtTime(t);if(d===1)return 'Yesterday';return fmtDate(t)}
function fmtAct(t){const d=Math.round((sod(Date.now())-sod(t))/DAY);return d<=0?fmtTime(t):(d===1?'Yest. ':MON[new Date(t).getMonth()]+' '+new Date(t).getDate()+' ')+(d<=1?fmtTime(t):'')}
const cls=s=>String(s).replace(/\s+/g,'-');
const initials=n=>String(n).trim().split(/\s+/).map(w=>w[0]).join('').slice(0,2).toUpperCase()||'U';
const emailOk=e=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const phoneOk=p=>{const d=String(p||'').replace(/\D/g,'');return /^[+\d\s().-]+$/.test(p)&&d.length>=7&&d.length<=15};
const titleCase=s=>String(s).trim().replace(/\s+/g,' ').toLowerCase().replace(/(^|\s|-|')\S/g,c=>c.toUpperCase());
const opts=(list,sel,ph)=>(ph!=null?`<option value="">${esc(ph)}</option>`:'')+list.map(o=>{const v=Array.isArray(o)?o[0]:o,l=Array.isArray(o)?o[1]:o;return `<option value="${esc(v)}"${String(v)===String(sel)?' selected':''}>${esc(l)}</option>`}).join('');
const debounce=(f,ms)=>{let t;return(...a)=>{clearTimeout(t);t=setTimeout(()=>f(...a),ms)}};

/* ---------- state ---------- */
const S={me:null,ws:null,role:null,perms:[],records:[],team:[],invites:[],stats:null,activity:[],auto:[],imports:[],caps:{},online:[],draft:null};
const can=p=>S.perms.includes(p);
const adapt=r=>({id:r.id,name:r.name,email:r.email,phone:r.phone,company:r.company,category:r.category,status:r.status,owner:r.owner_id||'',created:r.created_at,updated:r.updated_at,notes:r.notes||'',priority:!!r.priority,version:r.version});
function computeIni(){const used={};S.team.forEach(m=>{const base=initials(m.name);let i=base,n=2;while(used[i])i=base+(n++);used[i]=1;m.ini=i})}
const memberOf=id=>S.team.find(m=>m.id===id);
const ownerIni=id=>(memberOf(id)||{ini:'—'}).ini;
const ownerName=id=>(memberOf(id)||{name:'Unassigned'}).name;
const ownerOpts=()=>S.team.map(m=>[m.id,m.ini+' · '+m.name]);
const myIni=()=>S.me?ownerIni(S.me.id)||initials(S.me.name):'U';

/* ---------- API client ---------- */
class ApiError extends Error{constructor(status,j){super(j.message||'Something went wrong');this.status=status;this.code=j.error;this.fields=j.fields||{};this.data=j}}
let CSRF='';
const setCsrf=v=>{CSRF=v||''};
async function api(method,path,body,o={}){
  let res;
  try{res=await fetch('/api'+path,{method,credentials:'same-origin',headers:{'Content-Type':'application/json',...(CSRF?{'X-CSRF-Token':CSRF}:{})},body:body===undefined?undefined:JSON.stringify(body)})}
  catch(e){throw new ApiError(0,{message:'Network error. Check your connection and try again.',error:'network'})}
  if(o.raw)return res;
  let j={};const t=await res.text();try{j=t?JSON.parse(t):{}}catch(e){j={message:t.slice(0,200)}}
  if(!res.ok){if(res.status===401&&S.me&&!o.quiet)sessionExpired();throw new ApiError(res.status,j)}
  return j}
const GET=p=>api('GET',p),POST=(p,b)=>api('POST',p,b||{}),PATCH=(p,b)=>api('PATCH',p,b),DEL=p=>api('DELETE',p);
function handleErr(e,root){
  if(!(e instanceof ApiError)){console.error(e);toast('Something went wrong. Please try again.','err');return}
  if(e.fields&&root&&showFieldErrors(root,e.fields))return;
  toast(e.message,'err')}

/* ---------- toast (top, light green; red variant for errors) ---------- */
let toastT;
function toast(m,kind){const t=$('#toast');clearTimeout(toastT);t.textContent=m;t.className='toast'+(kind==='err'?' err':'');t.setAttribute('role',kind==='err'?'alert':'status');
  void t.offsetWidth;t.classList.add('show');toastT=setTimeout(()=>t.classList.remove('show'),kind==='err'?4200:2600)}

/* ---------- modal ---------- */
function modal(title,body,acts){const m=$('#modal');m.innerHTML=`<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${body}<div class="macts">${acts==null?'<button class="btn" data-act="close">Close</button>':acts}</div></div>`;m.hidden=false;
  const f=m.querySelector('input:not([type=hidden]):not([readonly]),select,textarea');if(f&&!matchMedia('(pointer:coarse)').matches)f.focus()}
const closeModal=()=>{const m=$('#modal');m.hidden=true;m.innerHTML=''};
function confirmModal(title,text,label,act,data,danger){modal(title,`<p class="sub">${text}</p>`,`<button class="btn" data-act="close">Cancel</button><button class="btn ${danger?'danger':'pri'}" data-act="${act}" ${Object.entries(data||{}).map(([k,v])=>`data-${k}="${esc(v)}"`).join(' ')}>${label}</button>`)}
function copyText(t){const done=()=>toast('Copied to clipboard');const fb=()=>{const a=$('#copysrc');if(a){a.select();toast('Press Ctrl+C to copy')}};
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).then(done,fb);else fb()}

/* ---------- live validation ---------- */
const VR={
 name:v=>!v.trim()?'Enter your full name':v.trim().length<2?'Name must be at least 2 characters':v.trim().length>80?'Name is too long':'',
 req:v=>!v.trim()?'This field is required':'',
 email:v=>!v.trim()?'Enter your email address':!emailOk(v.trim())?'Enter a valid email like name@company.com':'',
 emailopt:v=>v.trim()&&!emailOk(v.trim())?'Enter a valid email like name@company.com':'',
 phoneopt:v=>v.trim()&&!phoneOk(v)?'Enter a valid phone number, e.g. +92 300 1234567':'',
 password:v=>!v?'Enter a password':v.length<8?'Use at least 8 characters':v.length>200?'Password is too long':'',
 loginpw:v=>!v?'Enter your password':'',
 url:v=>!/^https:\/\/[^\s]+$/i.test(v.trim())?'Enter a valid https:// URL':'',
 code:v=>!/^\d{6}$/.test(v.trim())?'Enter the 6-digit code':'',
 code2:v=>!v.trim()?'Enter your 6-digit code or a recovery code':'',
 wsname:v=>v.trim().length<2?'Enter a workspace name (2 to 80 characters)':v.trim().length>80?'Workspace name is too long':'',
 text:v=>!v.trim()?'This field is required':'',
};
function fieldMsg(el){return $('#'+el.id+'-msg')}
function setMsg(el,msg,good){el.classList.toggle('err',!!msg);el.classList.toggle('ok',!msg&&!!el.value&&el.dataset.touched==='1'&&!good);el.setAttribute('aria-invalid',msg?'true':'false');
  const m=fieldMsg(el);if(m){m.textContent=msg||(good||'');m.classList.toggle('good',!msg&&!!good)}}
function vcheck(el,live){const rule=VR[el.dataset.v];if(!rule)return '';const v=el.type==='checkbox'?(el.checked?'1':''):el.value;
  let msg=rule(v);if(!msg&&el.dataset.match){const o=$('#'+el.dataset.match);if(o&&v!==o.value)msg='Passwords do not match'}
  // while typing, an empty field is not an error yet (it is on blur and on submit); passwords only complain once something is typed
  if(live&&!v)msg='';
  setMsg(el,msg);return msg}
function vform(root){let first=null;$$('[data-v]',root).forEach(el=>{el.dataset.touched='1';if(vcheck(el,false)&&!first)first=el});if(first)first.focus();return !first}
function showFieldErrors(root,fields){let any=false,first=null;for(const[k,msg]of Object.entries(fields||{})){const el=$(`[data-f="${k}"]`,root);if(el){setMsg(el,msg);any=true;first=first||el}}if(first)first.focus();return any}
document.addEventListener('input',e=>{const el=e.target;if(el.dataset&&el.dataset.v){el.dataset.touched='1';vcheck(el,true);if(el.dataset.v==='password'&&el.dataset.meter)pwMeter(el);const m=el.dataset.matchBy;if(m){const o=$('#'+m);if(o&&o.value)vcheck(o,true)}}});
document.addEventListener('focusout',e=>{const el=e.target;if(el.dataset&&el.dataset.v&&el.value!==''){el.dataset.touched='1';vcheck(el,false)}else if(el.dataset&&el.dataset.v&&el.dataset.touched==='1')vcheck(el,false)});
function pwScore(p){let s=0;if(p.length>=8)s++;if(p.length>=12)s++;if(/[a-z]/.test(p)&&/[A-Z]/.test(p))s++;if(/\d/.test(p)&&/[^A-Za-z0-9]/.test(p))s++;return s}
function pwMeter(el){const m=$('#'+el.id+'-meter');if(!m)return;const v=el.value,s=v?pwScore(v):0;m.innerHTML=[0,1,2,3].map(i=>`<i class="${i<s?(s<=1?'low':s===2?'mid':'on'):''}"></i>`).join('');m.setAttribute('aria-label',v?['Weak','Weak','Okay','Strong','Very strong'][s]+' password':'')}
/** Builds a labelled input with a live message slot. */
function fld(id,label,o={}){const{type='text',rule,value='',ph='',auto='',f=id.replace(/^[a-z]+-/,''),match,matchBy,meter,ro,extra=''}=o;
  const input=`<input class="inp" id="${id}" type="${type}" ${rule?`data-v="${rule}"`:''} data-f="${f}" ${match?`data-match="${match}"`:''} ${matchBy?`data-match-by="${matchBy}"`:''} ${meter?'data-meter="1"':''} value="${esc(value)}" ${ph?`placeholder="${esc(ph)}"`:''} ${auto?`autocomplete="${auto}"`:''} ${ro?'readonly':''} ${extra}>`;
  const body=type==='password'?`<div class="pw-wrap">${input}<button type="button" class="eye" data-act="eye" data-a="${id}" aria-label="Show password">${EYE}</button></div>`:input;
  return `<div class="fld"><label class="f" for="${id}">${label}</label>${body}${meter?`<div class="meter" id="${id}-meter" role="img"></div>`:''}<div class="fmsg" id="${id}-msg" role="alert" aria-live="polite"></div></div>`}
const EYE='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
/** Disables a button and shows a spinner while an async action runs. */
async function busy(btn,fn){if(btn){if(btn.disabled)return;btn.disabled=true;btn.dataset.l=btn.innerHTML;btn.innerHTML='<span class="spin"></span>'}
  try{return await fn()}finally{if(btn&&btn.isConnected){btn.disabled=false;btn.innerHTML=btn.dataset.l}}}

/* ---------- charts ---------- */
function series(n,off){const t0=sod(Date.now()),o=[];for(let k=0;k<n;k++){const day=sod(t0-(off||0)*DAY-(n-1-k)*DAY);const L=S.records.filter(r=>sod(r.created||r.updated)===day);o.push([L.length,L.filter(r=>r.status==='Complete').length])}return o}
function dayLabel(back,short){const d=new Date(Date.now()-back*DAY);return short?d.toLocaleDateString('en-US',{weekday:'short'}):d.toLocaleDateString('en-US',{month:'short',day:'2-digit'}).toUpperCase()}
const smooth=p=>{let d=`M${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`;for(let i=1;i<p.length;i++){const[a,b]=p[i-1],[c,e]=p[i],m=(a+c)/2;d+=` C${m.toFixed(1)},${b.toFixed(1)} ${m.toFixed(1)},${e.toFixed(1)} ${c.toFixed(1)},${e.toFixed(1)}`}return d};
const niceMax=v=>{if(v<=4)return 4;const q=v/4,p=Math.pow(10,Math.floor(Math.log10(q))),n=q/p;return (n<=1?1:n<=2?2:n<=5?5:10)*p*4};
function lineChart(sr,labels){
  const W=640,H=270,L=46,R=14,T=14,B=30,mx=niceMax(Math.max(...sr.map(x=>x[0]))),n=sr.length;
  const X=i=>L+(W-L-R)*i/(n-1),Y=v=>T+(H-T-B)*(1-v/mx);
  const a=sr.map((s,i)=>[X(i),Y(s[0])]),b=sr.map((s,i)=>[X(i),Y(s[1])]);
  let g='';for(let k=0;k<=4;k++){const v=mx*k/4,y=Y(v);g+=`<line x1="${L}" x2="${W-R}" y1="${y}" y2="${y}" stroke="var(--line)" stroke-dasharray="3 5"/><text x="${L-8}" y="${y+4}" font-size="11" text-anchor="end">${v>=1000?(v/1000).toFixed(1)+'k':v}</text>`}
  const step=Math.max(1,Math.ceil(n/7));let xl='';for(let i=0;i<n;i+=step)xl+=`<text x="${X(i)}" y="${H-8}" font-size="11" text-anchor="middle">${labels[i]}</text>`;
  const last=a[n-1];
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Records processed over time"><defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".35"/><stop offset="1" stop-color="var(--accent)" stop-opacity=".02"/></linearGradient></defs>${g}<path d="${smooth(a)} L${X(n-1)},${Y(0)} L${X(0)},${Y(0)} Z" fill="url(#lg)"/><path d="${smooth(b)}" fill="none" stroke="var(--accent2)" stroke-width="2" stroke-dasharray="5 5"/><path d="${smooth(a)}" fill="none" stroke="var(--accent)" stroke-width="2.5"/><circle cx="${last[0]}" cy="${last[1]}" r="5" fill="var(--bg)" stroke="var(--accent)" stroke-width="2.5"/>${xl}</svg>`}
function barChart(sr,labels){
  const W=1000,H=280,L=46,R=10,T=14,B=30,mx=niceMax(Math.max(...sr.map(x=>x[0]))),n=sr.length,gw=(W-L-R)/n,bw=Math.max(2,gw*.34);
  const Y=v=>T+(H-T-B)*(1-v/mx);let g='';
  for(let k=0;k<=4;k++){const v=mx*k/4,y=Y(v);g+=`<line x1="${L}" x2="${W-R}" y1="${y}" y2="${y}" stroke="var(--line)"/><text x="${L-8}" y="${y+4}" font-size="11" text-anchor="end">${v>=1000?(v/1000).toFixed(1)+'k':v}</text>`}
  let bars='';sr.forEach((s,i)=>{const x=L+gw*i+gw*.14;bars+=`<rect x="${x.toFixed(1)}" y="${Y(s[0]).toFixed(1)}" width="${bw.toFixed(1)}" height="${(Y(0)-Y(s[0])).toFixed(1)}" rx="2" fill="var(--accent)"><title>${labels[i]}: ${s[0]} added</title></rect><rect x="${(x+bw+1).toFixed(1)}" y="${Y(s[1]).toFixed(1)}" width="${bw.toFixed(1)}" height="${(Y(0)-Y(s[1])).toFixed(1)}" rx="2" fill="var(--accent2)"><title>${labels[i]}: ${s[1]} completed</title></rect>`});
  let xl='';[0,Math.floor(n/3),Math.floor(2*n/3),n-1].forEach(i=>{xl+=`<text x="${L+gw*i+gw/2}" y="${H-8}" font-size="11" text-anchor="middle">${labels[i]}</text>`});
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Processed and completed records per day">${g}${bars}${xl}</svg>`}
function donut(parts,sz){const r=48,c=2*Math.PI*r,cols=['var(--accent)','var(--accent2)','var(--muted)'],tot=parts.reduce((a,p)=>a+p[1],0)||1;let off=0,s='';
  parts.forEach((p,i)=>{const len=c*p[1]/tot;s+=`<circle cx="60" cy="60" r="${r}" fill="none" stroke="${cols[i]}" stroke-width="14" stroke-dasharray="${len.toFixed(1)} ${(c-len).toFixed(1)}" stroke-dashoffset="${(-off).toFixed(1)}" transform="rotate(-90 60 60)"/>`;off+=len});
  return `<svg viewBox="0 0 120 120" width="${sz||130}" height="${sz||130}" role="img" aria-label="Records by category">${s}</svg>`}
function ring(pct){const r=24,c=2*Math.PI*r;return `<svg viewBox="0 0 60 60" width="62" height="62" role="img" aria-label="${pct}%"><circle cx="30" cy="30" r="${r}" fill="none" stroke="var(--soft)" stroke-width="6"/><circle cx="30" cy="30" r="${r}" fill="none" stroke="var(--accent)" stroke-width="6" stroke-linecap="round" stroke-dasharray="${(c*pct/100).toFixed(1)} ${c}" transform="rotate(-90 30 30)"/></svg>`}


function parseCSV(t){const rows=[];let r=[],f='',q=false;for(let i=0;i<t.length;i++){const c=t[i];if(q){if(c==='"'){if(t[i+1]==='"'){f+='"';i++}else q=false}else f+=c}else if(c==='"')q=true;else if(c===','){r.push(f);f=''}else if(c==='\n'||c==='\r'){if(c==='\r'&&t[i+1]==='\n')i++;r.push(f);f='';if(r.some(x=>x.trim()!==''))rows.push(r);r=[]}else f+=c}r.push(f);if(r.some(x=>x.trim()!==''))rows.push(r);return rows}
function parseTSV(t){const rows=[];let row=[],f='',q=false;for(let i=0;i<t.length;i++){const ch=t[i];if(q){if(ch==='"'){if(t[i+1]==='"'){f+='"';i++}else q=false}else f+=ch}else if(ch==='"'&&f==='')q=true;else if(ch==='\t'){row.push(f);f=''}else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&t[i+1]==='\n')i++;row.push(f);rows.push(row);row=[];f=''}else f+=ch}if(f!==''||row.length){row.push(f);rows.push(row)}return rows}
