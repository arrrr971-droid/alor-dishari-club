// Alor Dishari Club — Node server
// Admin login: ADMIN_EMAIL + ADMIN_PASSWORD env (set by owner in hosting dashboard, never in chat/code)
// Data (in priority order): TiDB/MySQL separate database via CLUB_DB_* env,
//       optional GitHub repo via DATA_GITHUB_TOKEN + DATA_GITHUB_REPO, local data.json.
// SAFETY: CLUB_DB_NAME must be a club-only database (default alor_dishari_club).
//         The server refuses to use a database named 'tradevian' and only ever
//         creates/uses its own club_store table — Tradevian data is never touched.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const PUB = __dirname;
const DATA_FILE = path.join(__dirname, 'data.json');
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECRET = process.env.SESSION_SECRET || (ADMIN_PASSWORD ? crypto.createHash('sha256').update('adc:' + ADMIN_PASSWORD).digest('hex') : 'unset');
const GH_TOKEN = process.env.DATA_GITHUB_TOKEN || '', GH_REPO = process.env.DATA_GITHUB_REPO || '', GH_PATH = process.env.DATA_GITHUB_PATH || 'club-data.json';
// TiDB (MySQL protocol). Owner copies the same TiDB host/user/password he already
// uses for Tradevian into THIS service's Render Environment as CLUB_DB_* — but the
// database name is club-only, so club rows live apart from all Tradevian tables.
const CLUB_DB = {
  host: (process.env.CLUB_DB_HOST || '').trim(),
  port: Number(process.env.CLUB_DB_PORT || 4000),
  user: (process.env.CLUB_DB_USER || '').trim(),
  password: process.env.CLUB_DB_PASSWORD || '',
  database: (process.env.CLUB_DB_NAME || 'alor_dishari_club').trim(),
};
const tidbConfigured = !!(CLUB_DB.host && CLUB_DB.user && CLUB_DB.password);
const tidbSafeName = /^[A-Za-z0-9_]+$/.test(CLUB_DB.database) && CLUB_DB.database.toLowerCase() !== 'tradevian';
let tidbPool = null, tidbReady = false, tidbError = '';
async function tidbInit() {
  if (!tidbConfigured) return false;
  if (!tidbSafeName) { tidbError = 'CLUB_DB_NAME must be a club-only database name (not tradevian)'; console.error(tidbError); return false; }
  const mysql = require('mysql2/promise');
  const base = { host: CLUB_DB.host, port: CLUB_DB.port, user: CLUB_DB.user, password: CLUB_DB.password,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true }, connectTimeout: 15000 };
  const admin = await mysql.createConnection(base);
  try { await admin.query('CREATE DATABASE IF NOT EXISTS `' + CLUB_DB.database + '`'); }
  finally { await admin.end(); }
  tidbPool = mysql.createPool({ ...base, database: CLUB_DB.database, connectionLimit: 3, waitForConnections: true });
  await tidbPool.query('CREATE TABLE IF NOT EXISTS club_store (id INT PRIMARY KEY, data LONGTEXT NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)');
  tidbReady = true; tidbError = '';
  console.log('TiDB ready, club-only database:', CLUB_DB.database);
  return true;
}
async function tidbLoad() {
  if (!tidbReady) return null;
  const [rows] = await tidbPool.query('SELECT data FROM club_store WHERE id = 1');
  if (!rows.length) return null;
  return JSON.parse(rows[0].data);
}
async function tidbSave() {
  if (!tidbReady) return false;
  await tidbPool.query('INSERT INTO club_store (id, data) VALUES (1, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)', [JSON.stringify(db)]);
  return true;
}

let db = { members: [], notices: [], gallery: [], events: [], videos: [], settings: { phone: '', facebook: 'https://www.facebook.com/share/1CQmRtoWJP/' } };
function normalizeDb(){ for(const k of ['members','notices','gallery','events','videos']) if(!Array.isArray(db[k])) db[k]=[];
  if(!db.settings||typeof db.settings!=='object') db.settings={phone:'',facebook:'https://www.facebook.com/share/1CQmRtoWJP/'}; }
const GH_BACKUP_PATH = process.env.DATA_GITHUB_BACKUP_PATH || 'club-data-backup.json';
let lastBackupDay='';
let ghSha = null;
async function gh(method, body, filePath) {
  const r = await fetch(`https://api.github.com/repos/${GH_REPO}/contents/${filePath || GH_PATH}`, {
    method, headers: { Authorization: 'Bearer ' + GH_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'alor-dishari-club' },
    body: body ? JSON.stringify(body) : undefined });
  return r;
}
async function ghLoad(filePath){ const r=await gh('GET',null,filePath); if(!r.ok) return null;
  const j=await r.json(); return { sha:j.sha, data:JSON.parse(Buffer.from(j.content,'base64').toString()) }; }
async function loadData() {
  if (tidbConfigured) {
    try { await tidbInit();
      const fromDb = await tidbLoad();
      if (fromDb) { db = fromDb; normalizeDb(); console.log('data loaded from TiDB (durable)'); return; }
      console.log('TiDB club database empty — seeding from existing data if any');
    } catch (e) { tidbError = e.code || e.message; console.error('tidb load', tidbError); }
  }
  if (GH_TOKEN && GH_REPO) {
    try { const main=await ghLoad(GH_PATH);
      if(main){ ghSha=main.sha; db=main.data; normalizeDb(); console.log('data loaded from GitHub (durable)'); if(tidbReady) await tidbSave().catch(e=>console.error('tidb seed',e.code||e.message)); return; }
      const bak=await ghLoad(GH_BACKUP_PATH);
      if(bak){ db=bak.data; normalizeDb(); console.log('data restored from GitHub backup'); saveData(); return; }
    } catch (e) { console.error('gh load', e.message); }
  }
  try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
  normalizeDb();
  if (tidbReady) { try { await tidbSave(); console.log('club data seeded into TiDB'); } catch (e) { console.error('tidb seed', e.code || e.message); } }
}
let saveTimer = null, saving=false, saveAgain=false, lastSaveOk=null, lastSaveAt='';
async function ghPut(filePath, sha, message){
  const body={ message, content: Buffer.from(JSON.stringify(db)).toString('base64') }; if(sha) body.sha=sha;
  const r=await gh('PUT', body, filePath);
  if(r.status===409||r.status===422){ const cur=await ghLoad(filePath).catch(()=>null);
    if(cur){ const b2={ message, content: body.content, sha: cur.sha }; const r2=await gh('PUT', b2, filePath);
      if(r2.ok) return (await r2.json()).content.sha; } }
  if(!r.ok) throw new Error('gh save '+r.status);
  return (await r.json()).content.sha;
}
async function persist(){
  if(!tidbReady && !(GH_TOKEN&&GH_REPO)) return;
  if(saving){ saveAgain=true; return; }
  saving=true;
  try{ if(tidbReady) await tidbSave();
    if(GH_TOKEN&&GH_REPO) ghSha=await ghPut(GH_PATH, ghSha, 'club data update');
    lastSaveOk=true; lastSaveAt=new Date().toISOString();
    const today=new Date().toISOString().slice(0,10);
    if((GH_TOKEN&&GH_REPO) && lastBackupDay!==today){ lastBackupDay=today;
      const bak=await ghLoad(GH_BACKUP_PATH).catch(()=>null);
      await ghPut(GH_BACKUP_PATH, bak?bak.sha:null, 'club data daily backup '+today).catch(e=>console.error('gh backup',e.message)); }
  }catch(e){ lastSaveOk=false; tidbError=e.code||e.message; console.error('durable save',tidbError);
    setTimeout(()=>{ persist().catch(()=>{}); }, 30000); }
  saving=false;
  if(saveAgain){ saveAgain=false; persist().catch(()=>{}); }
}
function saveData() {
  normalizeDb();
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 1)); } catch {}
  if (tidbReady || (GH_TOKEN && GH_REPO)) { clearTimeout(saveTimer); saveTimer=setTimeout(()=>persist().catch(()=>{}), 800); }
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const id = () => crypto.randomBytes(8).toString('hex');
function sessionToken() { const exp = Date.now() + 7 * 864e5; const p = Buffer.from(JSON.stringify({ exp })).toString('base64url');
  return p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); }
function isAdmin(req) { const m = /(?:^|;\s*)adc_admin=([^;]+)/.exec(req.headers.cookie || ''); if (!m || !ADMIN_PASSWORD) return false;
  const [p, sig] = m[1].split('.'); if (!p || !sig) return false;
  const good = crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
  try { if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return false; return JSON.parse(Buffer.from(p, 'base64url')).exp > Date.now(); } catch { return false; } }
const hits = new Map();
function rate(req, key, max, mins) { const k = key + ':' + (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
  const now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < mins * 6e4); a.push(now); hits.set(k, a); return a.length <= max; }
function body(req, limit = 900000) { return new Promise((res, rej) => { let d = '', n = 0;
  req.on('data', c => { n += c.length; if (n > limit) { rej(new Error('too big')); req.destroy(); } d += c; });
  req.on('end', () => { try { res(d ? JSON.parse(d) : {}); } catch { rej(new Error('bad json')); } }); }); }
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'জানি না'];
// Contact number is public ONLY when admin provides a number AND marks it public
// (publicContact === true). Registration never sets it, so applicant numbers stay private.
const cleanMobile = v => String(v || '').trim().slice(0, 20);
const validMobile = v => /^[+0-9][0-9\s\-()]*$/.test(v) && (v.match(/\d/g) || []).length >= 6;
const publicMember = m => ({ id: m.id, name: m.name, position: m.position, blood: m.blood, photo: m.photo || '',
  contact: (m.publicContact === true && validMobile(cleanMobile(m.mobile))) ? cleanMobile(m.mobile) : '' });
const isAdvisor = m => String(m.position || '').includes('উপদেষ্টা');
const isDateStr = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v||'')) && !isNaN(Date.parse(v));
const publicEvent = e => ({ id:e.id, title:e.title, date:e.date, time:e.time||'', place:e.place||'', desc:e.desc||'' });
const sortedEvents = () => [...db.events].sort((a,b)=>String(a.date).localeCompare(String(b.date)));
const noticeView = n => ({ id:n.id, title:n.title, body:n.body, date:n.date||'', createdAt:n.createdAt||'', expiry:n.expiry||'', archived:!!n.archived });
const ytId = url => { const m=/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/.exec(String(url||'')); return m?m[1]:''; };
const publicVideo = v => ({ id:v.id, title:v.title, url:v.url, youtube:ytId(v.url) });

const page = (title, inner) => `<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — আলোর দিশারী ক্লাব</title><link rel="icon" href="/assets/img-a942ca12f581.png">
<style>body{font-family:system-ui,'Noto Sans Bengali',sans-serif;background:#f2f7f3;color:#123;margin:0}main{max-width:920px;margin:auto;padding:20px}
.card{background:#fff;border-radius:16px;padding:22px;margin:16px 0;box-shadow:0 4px 20px #0001}h1{color:#0b5d3b}label{display:block;margin:12px 0 4px;font-weight:600}
input,select,textarea{width:100%;padding:11px;border:1px solid #bbb;border-radius:10px;box-sizing:border-box;font-size:16px}
button{background:#0b7a4b;color:#fff;border:0;padding:12px 20px;border-radius:10px;font-size:16px;cursor:pointer;margin:6px 4px 0 0}
button.red{background:#b3261e}button.grey{background:#666}.badge{background:#b3261e;color:#fff;border-radius:20px;padding:2px 10px;font-weight:700}
.row{display:flex;gap:14px;align-items:center;border-bottom:1px solid #eee;padding:12px 0;flex-wrap:wrap}.row img{width:56px;height:56px;object-fit:cover;border-radius:50%}
a{color:#0b7a4b}.msg{padding:12px;border-radius:10px;background:#e6f4ea}.tabs button{background:#dcefe3;color:#0b5d3b}.tabs button.on{background:#0b7a4b;color:#fff}
.contact-edit{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px}.contact-edit input[type=tel]{width:170px;padding:8px}
.contact-edit label{display:inline-flex;gap:6px;align-items:center;margin:0;font-weight:600}.contact-edit input[type=checkbox]{width:20px;height:20px}
.contact-edit button{padding:8px 14px;margin:0}.pub{color:#0b7a4b;font-weight:700}.priv{color:#777;font-weight:600}
.stat{display:inline-block;background:#0b5d3b;color:#fff;border-radius:14px;padding:14px 22px;margin:6px;font-size:20px}</style></head>
<body><main><p><a href="/">← হোম পেজ</a></p>${inner}</main></body></html>`;

const registerPage = page('সদস্য রেজিস্ট্রেশন', `<div class="card"><h1>সদস্য রেজিস্ট্রেশন ফর্ম</h1>
<p>ফর্ম পূরণ করে পাঠান। অ্যাডমিন অনুমোদন করলে আপনি সদস্য তালিকায় যোগ হবেন।</p><div id="msg"></div>
<form id="f"><label>সদস্যের নাম *</label><input name="name" required maxlength="80">
<label>মোবাইল নম্বর *</label><input name="mobile" required maxlength="20" inputmode="tel">
<label>পদের নাম</label><input name="position" maxlength="60" placeholder="যেমন: সাধারণ সদস্য / সভাপতি / সম্পাদক / উপদেষ্টা">
<label>ব্লাড গ্রুপ</label><select name="blood">${BLOOD.map(b => `<option>${b}</option>`).join('')}</select>
<label>ঠিকানা</label><textarea name="address" maxlength="200" rows="2"></textarea>
<label>ছবি (ঐচ্ছিক, ছোট ছবি)</label><input type="file" id="photo" accept="image/*">
<button>আবেদন পাঠান</button></form></div>
<script>let photo='';document.getElementById('photo').onchange=e=>{const file=e.target.files[0];if(!file)return;
const img=new Image();img.onload=()=>{const c=document.createElement('canvas');const s=Math.min(1,400/img.width);c.width=img.width*s;c.height=img.height*s;
c.getContext('2d').drawImage(img,0,0,c.width,c.height);photo=c.toDataURL('image/jpeg',.8)};img.src=URL.createObjectURL(file)};
document.getElementById('f').onsubmit=async e=>{e.preventDefault();const o=Object.fromEntries(new FormData(e.target));o.photo=photo;
const r=await fetch('/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(o)});const j=await r.json();
document.getElementById('msg').innerHTML='<p class="msg">'+(j.ok?'✅ আবেদন জমা হয়েছে। অ্যাডমিন অনুমোদন করলে সদস্য তালিকায় যোগ হবেন।':'❌ '+(j.error||'সমস্যা হয়েছে'))+'</p>';
if(j.ok)e.target.reset();};</script>`);

const adminPage = page('অ্যাডমিন', `<div id="app"><p>লোড হচ্ছে…</p></div>
<script>
const app=document.getElementById('app');let tab='pending',data=null;
async function api(u,m,b){const r=await fetch(u,{method:m||'GET',headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return r.json()}
async function load(){data=await api('/api/admin/data');if(!data.ok){login();return}render()}
function login(){app.innerHTML='<div class="card"><h1>অ্যাডমিন লগইন</h1><div id="m"></div><label>Gmail / ইমেইল</label><input id="em" type="email"><label>পাসওয়ার্ড</label><input id="pw" type="password"><button onclick="doLogin()">লগইন করুন</button></div>'}
async function doLogin(){const j=await api('/api/admin/login','POST',{email:em.value,password:pw.value});if(j.ok)load();else m.innerHTML='<p class="msg">❌ '+(j.error||'ভুল হয়েছে')+'</p>'}
const escH=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function memberRow(m,actions){const pub=m.publicContact===true&&m.mobile;
return '<div class="row">'+(m.photo?'<img src="'+escH(m.photo)+'">':'')+'<div style="flex:1;min-width:240px"><b>'+escH(m.name)+'</b> '+(m.blood?'<span class="badge">'+escH(m.blood)+'</span>':'')+'<br>'+escH(m.position||'')+'<br>📱 '+escH(m.mobile||'নম্বর দেওয়া হয়নি')+' — '+(pub?'<span class="pub">প্রোফাইলে public</span>':'<span class="priv">private (প্রোফাইলে দেখাবে না)</span>')+'<br>'+escH(m.address||'')
+'<div class="contact-edit"><input type="tel" inputmode="tel" maxlength="20" placeholder="যোগাযোগ নম্বর" value="'+escH(m.mobile||'')+'" aria-label="যোগাযোগ নম্বর"><label><input type="checkbox" '+(m.publicContact===true?'checked':'')+'> প্রোফাইলে public করুন</label><button type="button" onclick="saveContact(this,\\''+m.id+'\\')">নম্বর সেভ করুন</button></div></div>'+actions+'</div>'}
async function saveContact(btn,id){const box=btn.closest('.contact-edit');const mobile=box.querySelector('input[type=tel]').value.trim();const publicContact=box.querySelector('input[type=checkbox]').checked;
if(publicContact&&!mobile){alert('public করতে আগে যোগাযোগ নম্বর দিন');return}
const j=await api('/api/admin/member','POST',{id,action:'updateContact',mobile,publicContact});
if(!j.ok){alert('❌ '+(j.error||'সেভ হয়নি'));return}load()}
function render(){const p=data.members.filter(m=>m.status=='pending'),a=data.members.filter(m=>m.status=='approved');
let h='<h1>অ্যাডমিন ড্যাশবোর্ড</h1><span class="stat">মোট সদস্য: '+a.filter(m=>!(m.position||'').includes('উপদেষ্টা')).length+'</span><span class="stat">উপদেষ্টা: '+a.filter(m=>(m.position||'').includes('উপদেষ্টা')).length+'</span><span class="stat">অপেক্ষমাণ আবেদন: '+p.length+'</span><button class="grey" onclick="logout()">লগআউট</button>';
h+='<p class="tabs">'+[['pending','আবেদন ('+p.length+')'],['members','সদস্য তালিকা'],['events','অনুষ্ঠান'],['notices','নোটিশ'],['gallery','গ্যালারি'],['videos','ভিডিও'],['settings','সেটিংস']].map(t=>'<button class="'+(tab==t[0]?'on':'')+'" onclick="tab=\\''+t[0]+'\\';render()">'+t[1]+'</button>').join('')+'</p><div class="card">';
if(tab=='pending')h+=p.length?p.map(m=>memberRow(m,'<button onclick="act(\\''+m.id+'\\',\\'approve\\')">✅ অনুমোদন</button><button class="red" onclick="act(\\''+m.id+'\\',\\'reject\\')">বাতিল</button>')).join(''):'<p>কোনো অপেক্ষমাণ আবেদন নেই।</p>';
if(tab=='members')h+='<input placeholder="নাম / পদ / ব্লাড গ্রুপ দিয়ে খুঁজুন (উপদেষ্টা লিখলেও পাবেন)" oninput="q=this.value;render2()"><div id="mlist"></div>'+addForm();
if(tab=='events')h+='<h3>নতুন অনুষ্ঠান তৈরি করুন</h3><label>অনুষ্ঠানের নাম *</label><input id="et" placeholder="যেমন: ফুটবল টুর্নামেন্ট / সভা / মিলনমেলা"><label>তারিখ *</label><input id="ed" type="date"><label>সময়</label><input id="etime" placeholder="যেমন: বিকাল ৪টা"><label>স্থান</label><input id="eplace" placeholder="যেমন: বাকখাইন ব্রিজ সংলগ্ন মাঠ"><label>বিস্তারিত</label><textarea id="edesc" rows="3"></textarea><button onclick="addEvent()">অনুষ্ঠান যোগ করুন</button><hr>'+((data.events||[]).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date))).map(e=>'<div class="row"><div style="flex:1"><b>'+escH(e.title)+'</b><br>📅 '+escH(e.date)+(e.time?' • '+escH(e.time):'')+(e.place?'<br>📍 '+escH(e.place):'')+(e.desc?'<br>'+escH(e.desc):'')+'</div><button class="red" onclick="delEvent(\\''+e.id+'\\')">মুছুন</button></div>').join('')||'<p>কোনো অনুষ্ঠান নেই।</p>');
if(tab=='notices')h+='<label>নোটিশের শিরোনাম</label><input id="nt"><label>বিস্তারিত</label><textarea id="nb" rows="3"></textarea><label>মেয়াদ শেষের তারিখ (ঐচ্ছিক)</label><input id="nexp" type="date"><button onclick="addNotice()">নোটিশ যোগ করুন</button><p>মেয়াদ শেষ হলে নোটিশ নিজে নিজে আর্কাইভে চলে যাবে।</p>'+data.notices.map(n=>'<div class="row"><div style="flex:1"><b>'+escH(n.title)+'</b>'+(n.archived?' <span class="badge">আর্কাইভ</span>':'')+'<br>'+escH(n.body)+'<br><small>প্রকাশ: '+escH(n.date||'')+(n.expiry?' • মেয়াদ: '+escH(n.expiry):'')+'</small></div><button class="grey" onclick="archNotice(\\''+n.id+'\\','+(n.archived?'false':'true')+')">'+(n.archived?'আর্কাইভ থেকে ফেরান':'আর্কাইভ করুন')+'</button><button class="red" onclick="delNotice(\\''+n.id+'\\')">মুছুন</button></div>').join('');
if(tab=='gallery')h+='<label>ছবির লিংক (URL)</label><input id="gu"><label>ক্যাপশন</label><input id="gc"><label>ফোল্ডারের নাম (অনুষ্ঠানের নাম ও তারিখ, যেমন: ঈদ মিলন — এপ্রিল ২০২৩)</label><input id="gf"><button onclick="addGallery()">ছবি যোগ করুন</button>'+data.gallery.map(g=>'<div class="row"><img src="'+escH(g.url)+'"><div style="flex:1">'+escH(g.caption)+'</div><button class="red" onclick="delGallery(\\''+g.id+'\\')">মুছুন</button></div>').join('');
if(tab=='videos')h+='<h3>ভিডিও যোগ করুন</h3><label>ভিডিওর শিরোনাম</label><input id="vt" placeholder="যেমন: টুর্নামেন্ট ফাইনালের ভিডিও"><label>YouTube / Facebook ভিডিও লিংক</label><input id="vu" placeholder="https://www.youtube.com/watch?v=..."><button onclick="addVideo()">ভিডিও যোগ করুন</button><p>YouTube লিংক হলে ওয়েবসাইটেই ভিডিও চলবে; Facebook লিংক হলে চাপ দিলে Facebook-এ খুলবে।</p>'+((data.videos||[]).map(v=>'<div class="row"><div style="flex:1"><b>'+escH(v.title)+'</b><br><small>'+escH(v.url)+'</small></div><button class="red" onclick="delVideo(\\''+v.id+'\\')">মুছুন</button></div>').join('')||'<p>কোনো ভিডিও নেই।</p>');
if(tab=='settings')h+='<label>যোগাযোগের মোবাইল</label><input id="sp" value="'+escH(data.settings.phone||'')+'"><label>ফেসবুক লিংক</label><input id="sf" value="'+escH(data.settings.facebook||'')+'"><button onclick="saveSettings()">সেভ করুন</button><p>সদস্য ফর্মের লিংক: <b>'+location.origin+'/register</b></p><hr><h3>ডেটা সংরক্ষণ ও ব্যাকআপ</h3>'+(data.durable?'<p class="msg">✅ স্থায়ী ডেটা সংরক্ষণ চালু আছে — সদস্য/নোটিশ/অনুষ্ঠান স্থায়ী database-এ (TiDB-তে ক্লাবের আলাদা database) সেভ হয়। Redeploy/restart-এ ডেটা হারাবে না।</p>':'<p class="msg">⚠️ স্থায়ী ডেটা সংরক্ষণ এখনো চালু নেই — ফ্রি হোস্টিং restart/redeploy হলে সদস্য/নোটিশের ডেটা হারাতে পারে। চালু করতে Render → Environment-এ CLUB_DB_HOST, CLUB_DB_PORT, CLUB_DB_USER, CLUB_DB_PASSWORD বসাতে হবে (Tradevian-এর TiDB তথ্যই, কিন্তু ক্লাবের ডেটা আলাদা alor_dishari_club database-এ থাকবে)।</p>')+'<button onclick="downloadBackup()">⬇ ব্যাকআপ ডাউনলোড করুন</button><label>ব্যাকআপ ফাইল থেকে ফিরিয়ে আনুন</label><input type="file" accept="application/json" onchange="restoreBackup(event)">';
app.innerHTML=h+'</div>';if(tab=='members')render2()}
let q='';function render2(){const a=data.members.filter(m=>m.status=='approved'&&(!q||(m.name+m.blood+m.position+(m.mobile||'')).toLowerCase().includes(q.toLowerCase())));
document.getElementById('mlist').innerHTML=a.length?a.map(m=>memberRow(m,'<button class="red" onclick="act(\\''+m.id+'\\',\\'delete\\')">মুছুন</button>')).join(''):'<p>সদস্য নেই।</p>'}
let aphoto='';function pickPhoto(e){const file=e.target.files[0];if(!file)return;const img=new Image();img.onload=()=>{const c=document.createElement('canvas');const s=Math.min(1,400/img.width);c.width=img.width*s;c.height=img.height*s;c.getContext('2d').drawImage(img,0,0,c.width,c.height);aphoto=c.toDataURL('image/jpeg',.8)};img.src=URL.createObjectURL(file)}
function addForm(){return '<hr><h3>সরাসরি সদস্য / উপদেষ্টা যোগ করুন</h3><p>উপদেষ্টা যোগ করতে পদের ঘরে <b>উপদেষ্টা</b> (বা প্রধান উপদেষ্টা) লিখুন — হোম পেজের উপদেষ্টা সেকশনে ছবি, নাম, পদবী ও ব্লাড গ্রুপসহ প্রোফাইল দেখাবে।</p><label>নাম</label><input id="an"><label>মোবাইল</label><input id="am"><label>পদ</label><input id="ap" placeholder="যেমন: সাধারণ সদস্য / সভাপতি / উপদেষ্টা"><label>ব্লাড গ্রুপ</label><select id="ab">${BLOOD.map(b => `<option>${b}</option>`).join('')}</select><label>ঠিকানা</label><input id="aa"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="apub" style="width:20px;height:20px"> যোগাযোগ নম্বর প্রোফাইলে public করুন (call বাটনসহ দেখাবে)</label><p>টিক না দিলে নম্বর private থাকবে — প্রোফাইলে দেখাবে না।</p><label>ছবি (ঐচ্ছিক, ছোট ছবি)</label><input type="file" accept="image/*" onchange="pickPhoto(event)"><button onclick="addMember()">যোগ করুন</button>'}
async function act(id,a){if(a=='delete'&&!confirm('মুছে ফেলবেন?'))return;await api('/api/admin/member','POST',{id,action:a});load()}
async function addMember(){if(apub.checked&&!am.value.trim()){alert('public করতে আগে মোবাইল নম্বর দিন');return}
const j=await api('/api/admin/member','POST',{action:'add',name:an.value,mobile:am.value,position:ap.value,blood:ab.value,address:aa.value,photo:aphoto,publicContact:apub.checked});
if(!j.ok){alert('❌ '+(j.error||'যোগ হয়নি'));return}aphoto='';load()}
async function addEvent(){const j=await api('/api/admin/event','POST',{title:et.value,date:ed.value,time:etime.value,place:eplace.value,desc:edesc.value});if(!j.ok){alert('❌ '+(j.error||'যোগ হয়নি'));return}load()}
async function delEvent(id){if(!confirm('অনুষ্ঠান মুছে ফেলবেন?'))return;await api('/api/admin/event','POST',{id,action:'delete'});load()}
async function addVideo(){const j=await api('/api/admin/video','POST',{title:vt.value,url:vu.value});if(!j.ok){alert('❌ '+(j.error||'যোগ হয়নি'));return}load()}
async function delVideo(id){if(!confirm('ভিডিও মুছে ফেলবেন?'))return;await api('/api/admin/video','POST',{id,action:'delete'});load()}
async function addNotice(){const j=await api('/api/admin/notice','POST',{title:nt.value,body:nb.value,expiry:nexp.value});if(!j.ok){alert('❌ '+(j.error||'যোগ হয়নি'));return}load()}
async function archNotice(id,archived){await api('/api/admin/notice','POST',{id,action:archived?'archive':'unarchive'});load()}
async function downloadBackup(){const j=await api('/api/admin/backup');const blob=new Blob([JSON.stringify(j.data,null,1)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='alor-dishari-backup-'+new Date().toISOString().slice(0,10)+'.json';a.click()}
async function restoreBackup(e){const f=e.target.files[0];if(!f)return;if(!confirm('ব্যাকআপ থেকে সব ডেটা ফিরিয়ে আনবেন? বর্তমান ডেটা বদলে যাবে।'))return;try{const data=JSON.parse(await f.text());const j=await api('/api/admin/restore','POST',{data});if(!j.ok){alert('❌ '+(j.error||'হয়নি'));return}alert('✅ ব্যাকআপ ফিরিয়ে আনা হয়েছে');load()}catch(err){alert('❌ ফাইলটি সঠিক ব্যাকআপ নয়')}}
async function delNotice(id){await api('/api/admin/notice','POST',{id,action:'delete'});load()}
async function addGallery(){await api('/api/admin/gallery','POST',{url:gu.value,caption:gc.value,folder:gf.value});load()}
async function delGallery(id){await api('/api/admin/gallery','POST',{id,action:'delete'});load()}
async function saveSettings(){await api('/api/admin/settings','POST',{phone:sp.value,facebook:sf.value});alert('সেভ হয়েছে');load()}
async function logout(){await api('/api/admin/logout','POST',{});login()}
load();</script>`);

const MIME = { '.html': 'text/html; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  try {
    if (p === '/api/health') return json(res, 200, { ok: true, adminConfigured: !!(ADMIN_EMAIL && ADMIN_PASSWORD), durableData: tidbReady || !!(GH_TOKEN && GH_REPO), storage: tidbReady ? 'tidb:' + CLUB_DB.database : ((GH_TOKEN && GH_REPO) ? 'github' : 'local-file'), tidbConfigured, tidbReady,
      members: db.members.filter(m => m.status === 'approved' && !isAdvisor(m)).length,
      advisors: db.members.filter(m => m.status === 'approved' && isAdvisor(m)).length,
      events: db.events.length, videos: db.videos.length, notices: db.notices.filter(n=>!n.archived).length,
      lastSaveOk, lastSaveAt });
    if (p === '/api/stats') { const approved = db.members.filter(m => m.status === 'approved');
      return json(res, 200, { ok: true, memberCount: approved.filter(m => !isAdvisor(m)).length,
        advisorCount: approved.filter(isAdvisor).length, advisors: approved.filter(isAdvisor).map(publicMember),
        members: approved.map(publicMember),
        notices: db.notices.filter(n=>!n.archived && !(n.expiry && n.expiry < new Date().toISOString().slice(0,10))).map(noticeView),
        archivedNotices: db.notices.filter(n=>n.archived || (n.expiry && n.expiry < new Date().toISOString().slice(0,10))).map(noticeView),
        events: sortedEvents().map(publicEvent), videos: db.videos.map(publicVideo),
        gallery: db.gallery, settings: db.settings }); }
    if (p === '/api/register' && req.method === 'POST') {
      if (!rate(req, 'reg', 10, 60)) return json(res, 429, { error: 'অনেকবার চেষ্টা হয়েছে, পরে আবার করুন' });
      const b = await body(req);
      const name = String(b.name || '').trim().slice(0, 80), mobile = String(b.mobile || '').trim().slice(0, 20);
      if (!name || !mobile) return json(res, 400, { error: 'নাম ও মোবাইল নম্বর দিতে হবে' });
      if (db.members.some(m => m.mobile === mobile && m.status !== 'rejected')) return json(res, 400, { error: 'এই মোবাইল নম্বর দিয়ে আগেই আবেদন/সদস্য আছে' });
      db.members.push({ id: id(), name, mobile, position: String(b.position || 'সাধারণ সদস্য').trim().slice(0, 60),
        blood: BLOOD.includes(b.blood) ? b.blood : 'জানি না', address: String(b.address || '').trim().slice(0, 200),
        photo: typeof b.photo === 'string' && b.photo.startsWith('data:image/') && b.photo.length < 400000 ? b.photo : '',
        publicContact: false,
        status: 'pending', created: new Date().toISOString() });
      saveData(); return json(res, 200, { ok: true });
    }
    if (p === '/api/admin/login' && req.method === 'POST') {
      if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return json(res, 503, { error: 'অ্যাডমিন এখনো সেট করা হয়নি। হোস্টিং ড্যাশবোর্ডে ADMIN_EMAIL ও ADMIN_PASSWORD বসাতে হবে।' });
      if (!rate(req, 'login', 10, 15)) return json(res, 429, { error: 'অনেকবার ভুল চেষ্টা হয়েছে, ১৫ মিনিট পরে আবার করুন' });
      const b = await body(req, 10000);
      const okEmail = String(b.email || '').trim().toLowerCase() === ADMIN_EMAIL;
      const okPass = crypto.timingSafeEqual(crypto.createHash('sha256').update(String(b.password || '')).digest(), crypto.createHash('sha256').update(ADMIN_PASSWORD).digest());
      if (!okEmail || !okPass) return json(res, 401, { error: 'ইমেইল বা পাসওয়ার্ড ভুল' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `adc_admin=${sessionToken()}; HttpOnly; Path=/; Max-Age=${7 * 86400}; SameSite=Lax${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
      return res.end('{"ok":true}');
    }
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return json(res, 401, { error: 'লগইন করুন' });
      if (p === '/api/admin/logout') { res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'adc_admin=; HttpOnly; Path=/; Max-Age=0' }); return res.end('{"ok":true}'); }
      if (p === '/api/admin/data') return json(res, 200, { ok: true, members: db.members, notices: db.notices, gallery: db.gallery, events: db.events, videos: db.videos, settings: db.settings, durable: tidbReady || !!(GH_TOKEN && GH_REPO), storage: tidbReady ? 'tidb' : ((GH_TOKEN && GH_REPO) ? 'github' : 'local') });
      if (p === '/api/admin/backup') return json(res, 200, { ok: true, data: db });
      const b = await body(req, p === '/api/admin/restore' ? 20000000 : 900000);
      if (p === '/api/admin/member') {
        if (b.action === 'add') { if (!String(b.name || '').trim()) return json(res, 400, { error: 'নাম দিতে হবে' });
          const mob = cleanMobile(b.mobile);
          if (mob && !validMobile(mob)) return json(res, 400, { error: 'যোগাযোগ নম্বর সঠিক নয়' });
          db.members.push({ id: id(), name: String(b.name).trim().slice(0, 80), mobile: mob,
            position: String(b.position || 'সাধারণ সদস্য').slice(0, 60), blood: BLOOD.includes(b.blood) ? b.blood : 'জানি না',
            address: String(b.address || '').slice(0, 200),
            photo: typeof b.photo === 'string' && b.photo.startsWith('data:image/') && b.photo.length < 400000 ? b.photo : '',
            publicContact: b.publicContact === true && !!mob,
            status: 'approved', created: new Date().toISOString() }); }
        else { const m = db.members.find(x => x.id === b.id); if (!m) return json(res, 404, { error: 'পাওয়া যায়নি' });
          if (b.action === 'approve') m.status = 'approved'; else if (b.action === 'reject') m.status = 'rejected';
          else if (b.action === 'delete') db.members = db.members.filter(x => x.id !== b.id);
          else if (b.action === 'updateContact') { const mob = cleanMobile(b.mobile);
            if (mob && !validMobile(mob)) return json(res, 400, { error: 'যোগাযোগ নম্বর সঠিক নয়' });
            if (b.publicContact === true && !mob) return json(res, 400, { error: 'public করতে আগে যোগাযোগ নম্বর দিতে হবে' });
            m.mobile = mob; m.publicContact = b.publicContact === true && !!mob; }
          else return json(res, 400, { error: 'ভুল কাজ' }); }
        saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/notice') {
        if (b.action === 'delete') db.notices = db.notices.filter(n => n.id !== b.id);
        else if (b.action === 'archive' || b.action === 'unarchive') { const n = db.notices.find(x => x.id === b.id);
          if (!n) return json(res, 404, { error: 'পাওয়া যায়নি' }); n.archived = b.action === 'archive'; }
        else { if (!String(b.title || '').trim()) return json(res, 400, { error: 'শিরোনাম দিতে হবে' });
          if (b.expiry && !isDateStr(b.expiry)) return json(res, 400, { error: 'মেয়াদের তারিখ সঠিক নয়' });
          db.notices.unshift({ id: id(), title: String(b.title).trim().slice(0, 160), body: String(b.body || '').trim().slice(0, 1000),
            date: new Date().toLocaleDateString('bn-BD'), createdAt: new Date().toISOString(), expiry: b.expiry || '', archived: false }); }
        saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/event') {
        if (b.action === 'delete') db.events = db.events.filter(e => e.id !== b.id);
        else { if (!String(b.title || '').trim()) return json(res, 400, { error: 'অনুষ্ঠানের নাম দিতে হবে' });
          if (!isDateStr(b.date)) return json(res, 400, { error: 'অনুষ্ঠানের তারিখ দিতে হবে' });
          db.events.push({ id: id(), title: String(b.title).trim().slice(0, 160), date: b.date,
            time: String(b.time || '').trim().slice(0, 60), place: String(b.place || '').trim().slice(0, 160),
            desc: String(b.desc || '').trim().slice(0, 1000), createdAt: new Date().toISOString() }); }
        saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/video') {
        if (b.action === 'delete') db.videos = db.videos.filter(v => v.id !== b.id);
        else { const url = String(b.url || '').trim().slice(0, 500);
          if (!/^https:\/\/(www\.)?(youtube\.com|youtu\.be|facebook\.com|fb\.watch)\//.test(url)) return json(res, 400, { error: 'YouTube বা Facebook ভিডিওর সঠিক লিংক দিন' });
          db.videos.unshift({ id: id(), title: String(b.title || 'ক্লাবের ভিডিও').trim().slice(0, 160), url, createdAt: new Date().toISOString() }); }
        saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/restore') {
        const d = b.data;
        if (!d || typeof d !== 'object' || !Array.isArray(d.members)) return json(res, 400, { error: 'সঠিক ব্যাকআপ ফাইল নয়' });
        db = { members: d.members, notices: Array.isArray(d.notices) ? d.notices : [], gallery: Array.isArray(d.gallery) ? d.gallery : [],
          events: Array.isArray(d.events) ? d.events : [], videos: Array.isArray(d.videos) ? d.videos : [],
          settings: d.settings && typeof d.settings === 'object' ? d.settings : db.settings };
        normalizeDb(); saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/gallery') {
        if (b.action === 'delete') db.gallery = db.gallery.filter(g => g.id !== b.id);
        else { if (!/^https?:\/\//.test(b.url || '')) return json(res, 400, { error: 'ছবির সঠিক লিংক দিন' });
          db.gallery.unshift({ id: id(), url: String(b.url).slice(0, 500), caption: String(b.caption || '').slice(0, 160), folder: String(b.folder || '').slice(0, 160) }); }
        saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/settings') { db.settings = { phone: String(b.phone || '').slice(0, 30), facebook: String(b.facebook || '').slice(0, 300) }; saveData(); return json(res, 200, { ok: true }); }
    }
    if (p === '/register') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(registerPage); }
    if (p === '/admin') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(adminPage); }
    // static
    if (['/server.js', '/data.json', '/package.json', '/render.yaml', '/club-website-research-report-2026-12-29.md'].includes(p)) { res.writeHead(404); return res.end('Not found'); }
    let fp = path.join(PUB, p === '/' ? 'index.html' : p);
    if (!fp.startsWith(PUB)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(fp, (e, data) => { if (e) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page('পাওয়া যায়নি', '<div class="card"><h1>পেজটি পাওয়া যায়নি</h1></div>')); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': fp.endsWith('.html') ? 'no-cache' : 'public,max-age=86400' }); res.end(data); });
  } catch (e) { json(res, 400, { error: e.message }); }
});
loadData().then(() => server.listen(PORT, () => console.log('Alor Dishari Club on', PORT, 'adminConfigured=', !!(ADMIN_EMAIL && ADMIN_PASSWORD))));
