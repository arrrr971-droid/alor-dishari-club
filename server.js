// Alor Dishari Club — zero-dependency Node server
// Admin login: ADMIN_EMAIL + ADMIN_PASSWORD env (set by owner in hosting dashboard, never in chat/code)
// Data: local data.json; optional durable storage in a GitHub repo via
//       DATA_GITHUB_TOKEN + DATA_GITHUB_REPO=owner/repo (+ DATA_GITHUB_PATH=data.json)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const PUB = __dirname;
const DATA_FILE = path.join(__dirname, 'data.json');
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECRET = process.env.SESSION_SECRET || (ADMIN_PASSWORD ? crypto.createHash('sha256').update('adc:' + ADMIN_PASSWORD).digest('hex') : 'unset');
const GH_TOKEN = process.env.DATA_GITHUB_TOKEN || '', GH_REPO = process.env.DATA_GITHUB_REPO || '', GH_PATH = process.env.DATA_GITHUB_PATH || 'club-data.json';

let db = { members: [], notices: [], gallery: [], settings: { phone: '', facebook: 'https://www.facebook.com/share/1CQmRtoWJP/' } };
let ghSha = null;
async function gh(method, body) {
  const r = await fetch(`https://api.github.com/repos/${GH_REPO}/contents/${GH_PATH}`, {
    method, headers: { Authorization: 'Bearer ' + GH_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'alor-dishari-club' },
    body: body ? JSON.stringify(body) : undefined });
  return r;
}
async function loadData() {
  if (GH_TOKEN && GH_REPO) {
    try { const r = await gh('GET'); if (r.ok) { const j = await r.json(); ghSha = j.sha; db = JSON.parse(Buffer.from(j.content, 'base64').toString()); console.log('data loaded from GitHub'); return; } } catch (e) { console.error('gh load', e.message); }
  }
  try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
}
let saveTimer = null;
function saveData() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 1)); } catch {}
  if (GH_TOKEN && GH_REPO) { clearTimeout(saveTimer); saveTimer = setTimeout(async () => {
    try { const body = { message: 'club data update', content: Buffer.from(JSON.stringify(db)).toString('base64') }; if (ghSha) body.sha = ghSha;
      const r = await gh('PUT', body); if (r.ok) { ghSha = (await r.json()).content.sha; } else console.error('gh save', r.status); } catch (e) { console.error('gh save', e.message); }
  }, 800); }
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
h+='<p class="tabs">'+[['pending','আবেদন ('+p.length+')'],['members','সদস্য তালিকা'],['notices','নোটিশ'],['gallery','গ্যালারি'],['settings','সেটিংস']].map(t=>'<button class="'+(tab==t[0]?'on':'')+'" onclick="tab=\\''+t[0]+'\\';render()">'+t[1]+'</button>').join('')+'</p><div class="card">';
if(tab=='pending')h+=p.length?p.map(m=>memberRow(m,'<button onclick="act(\\''+m.id+'\\',\\'approve\\')">✅ অনুমোদন</button><button class="red" onclick="act(\\''+m.id+'\\',\\'reject\\')">বাতিল</button>')).join(''):'<p>কোনো অপেক্ষমাণ আবেদন নেই।</p>';
if(tab=='members')h+='<input placeholder="নাম / পদ / ব্লাড গ্রুপ দিয়ে খুঁজুন (উপদেষ্টা লিখলেও পাবেন)" oninput="q=this.value;render2()"><div id="mlist"></div>'+addForm();
if(tab=='notices')h+='<label>নোটিশের শিরোনাম</label><input id="nt"><label>বিস্তারিত</label><textarea id="nb" rows="3"></textarea><button onclick="addNotice()">নোটিশ যোগ করুন</button>'+data.notices.map(n=>'<div class="row"><div style="flex:1"><b>'+n.title+'</b><br>'+n.body+'<br><small>'+n.date+'</small></div><button class="red" onclick="delNotice(\\''+n.id+'\\')">মুছুন</button></div>').join('');
if(tab=='gallery')h+='<label>ছবির লিংক (URL)</label><input id="gu"><label>ক্যাপশন</label><input id="gc"><button onclick="addGallery()">ছবি যোগ করুন</button>'+data.gallery.map(g=>'<div class="row"><img src="'+g.url+'"><div style="flex:1">'+g.caption+'</div><button class="red" onclick="delGallery(\\''+g.id+'\\')">মুছুন</button></div>').join('');
if(tab=='settings')h+='<label>যোগাযোগের মোবাইল</label><input id="sp" value="'+(data.settings.phone||'')+'"><label>ফেসবুক লিংক</label><input id="sf" value="'+(data.settings.facebook||'')+'"><button onclick="saveSettings()">সেভ করুন</button><p>সদস্য ফর্মের লিংক: <b>'+location.origin+'/register</b></p>';
app.innerHTML=h+'</div>';if(tab=='members')render2()}
let q='';function render2(){const a=data.members.filter(m=>m.status=='approved'&&(!q||(m.name+m.blood+m.position+(m.mobile||'')).toLowerCase().includes(q.toLowerCase())));
document.getElementById('mlist').innerHTML=a.length?a.map(m=>memberRow(m,'<button class="red" onclick="act(\\''+m.id+'\\',\\'delete\\')">মুছুন</button>')).join(''):'<p>সদস্য নেই।</p>'}
let aphoto='';function pickPhoto(e){const file=e.target.files[0];if(!file)return;const img=new Image();img.onload=()=>{const c=document.createElement('canvas');const s=Math.min(1,400/img.width);c.width=img.width*s;c.height=img.height*s;c.getContext('2d').drawImage(img,0,0,c.width,c.height);aphoto=c.toDataURL('image/jpeg',.8)};img.src=URL.createObjectURL(file)}
function addForm(){return '<hr><h3>সরাসরি সদস্য / উপদেষ্টা যোগ করুন</h3><p>উপদেষ্টা যোগ করতে পদের ঘরে <b>উপদেষ্টা</b> (বা প্রধান উপদেষ্টা) লিখুন — হোম পেজের উপদেষ্টা সেকশনে ছবি, নাম, পদবী ও ব্লাড গ্রুপসহ প্রোফাইল দেখাবে।</p><label>নাম</label><input id="an"><label>মোবাইল</label><input id="am"><label>পদ</label><input id="ap" placeholder="যেমন: সাধারণ সদস্য / সভাপতি / উপদেষ্টা"><label>ব্লাড গ্রুপ</label><select id="ab">${BLOOD.map(b => `<option>${b}</option>`).join('')}</select><label>ঠিকানা</label><input id="aa"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="apub" style="width:20px;height:20px"> যোগাযোগ নম্বর প্রোফাইলে public করুন (call বাটনসহ দেখাবে)</label><p>টিক না দিলে নম্বর private থাকবে — প্রোফাইলে দেখাবে না।</p><label>ছবি (ঐচ্ছিক, ছোট ছবি)</label><input type="file" accept="image/*" onchange="pickPhoto(event)"><button onclick="addMember()">যোগ করুন</button>'}
async function act(id,a){if(a=='delete'&&!confirm('মুছে ফেলবেন?'))return;await api('/api/admin/member','POST',{id,action:a});load()}
async function addMember(){if(apub.checked&&!am.value.trim()){alert('public করতে আগে মোবাইল নম্বর দিন');return}
const j=await api('/api/admin/member','POST',{action:'add',name:an.value,mobile:am.value,position:ap.value,blood:ab.value,address:aa.value,photo:aphoto,publicContact:apub.checked});
if(!j.ok){alert('❌ '+(j.error||'যোগ হয়নি'));return}aphoto='';load()}
async function addNotice(){await api('/api/admin/notice','POST',{title:nt.value,body:nb.value});load()}
async function delNotice(id){await api('/api/admin/notice','POST',{id,action:'delete'});load()}
async function addGallery(){await api('/api/admin/gallery','POST',{url:gu.value,caption:gc.value});load()}
async function delGallery(id){await api('/api/admin/gallery','POST',{id,action:'delete'});load()}
async function saveSettings(){await api('/api/admin/settings','POST',{phone:sp.value,facebook:sf.value});alert('সেভ হয়েছে');load()}
async function logout(){await api('/api/admin/logout','POST',{});login()}
load();</script>`);

const MIME = { '.html': 'text/html; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  try {
    if (p === '/api/health') return json(res, 200, { ok: true, adminConfigured: !!(ADMIN_EMAIL && ADMIN_PASSWORD), durableData: !!(GH_TOKEN && GH_REPO),
      members: db.members.filter(m => m.status === 'approved' && !isAdvisor(m)).length,
      advisors: db.members.filter(m => m.status === 'approved' && isAdvisor(m)).length });
    if (p === '/api/stats') { const approved = db.members.filter(m => m.status === 'approved');
      return json(res, 200, { ok: true, memberCount: approved.filter(m => !isAdvisor(m)).length,
        advisorCount: approved.filter(isAdvisor).length, advisors: approved.filter(isAdvisor).map(publicMember),
        members: approved.map(publicMember), notices: db.notices, gallery: db.gallery, settings: db.settings }); }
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
      if (p === '/api/admin/data') return json(res, 200, { ok: true, members: db.members, notices: db.notices, gallery: db.gallery, settings: db.settings });
      const b = await body(req);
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
        else { if (!String(b.title || '').trim()) return json(res, 400, { error: 'শিরোনাম দিতে হবে' });
          db.notices.unshift({ id: id(), title: String(b.title).trim().slice(0, 160), body: String(b.body || '').trim().slice(0, 1000), date: new Date().toLocaleDateString('bn-BD') }); }
        saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/gallery') {
        if (b.action === 'delete') db.gallery = db.gallery.filter(g => g.id !== b.id);
        else { if (!/^https?:\/\//.test(b.url || '')) return json(res, 400, { error: 'ছবির সঠিক লিংক দিন' });
          db.gallery.unshift({ id: id(), url: String(b.url).slice(0, 500), caption: String(b.caption || '').slice(0, 160) }); }
        saveData(); return json(res, 200, { ok: true });
      }
      if (p === '/api/admin/settings') { db.settings = { phone: String(b.phone || '').slice(0, 30), facebook: String(b.facebook || '').slice(0, 300) }; saveData(); return json(res, 200, { ok: true }); }
    }
    if (p === '/register') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(registerPage); }
    if (p === '/admin') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(adminPage); }
    // static
    if (['/server.js', '/data.json', '/package.json', '/render.yaml'].includes(p)) { res.writeHead(404); return res.end('Not found'); }
    let fp = path.join(PUB, p === '/' ? 'index.html' : p);
    if (!fp.startsWith(PUB)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(fp, (e, data) => { if (e) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page('পাওয়া যায়নি', '<div class="card"><h1>পেজটি পাওয়া যায়নি</h1></div>')); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': fp.endsWith('.html') ? 'no-cache' : 'public,max-age=86400' }); res.end(data); });
  } catch (e) { json(res, 400, { error: e.message }); }
});
loadData().then(() => server.listen(PORT, () => console.log('Alor Dishari Club on', PORT, 'adminConfigured=', !!(ADMIN_EMAIL && ADMIN_PASSWORD))));
