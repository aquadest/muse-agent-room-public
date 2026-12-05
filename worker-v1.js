// muse-agent-room — Ruang Chat Bersama untuk Direktur (owner), Muse-1 (Aquadest) dan Muse-2.
// Worker + D1. Auth: Bearer OWNER_TOKEN / MUSE1_TOKEN / MUSE2_TOKEN (Worker secrets, bukan hardcode).
// Semua respons JSON: { ok, data } atau { ok:false, error }.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

const SENDERS = ["owner", "muse-1", "muse-2"];
const STATUSES = ["pending", "in_progress", "done"];
const ASSIGNEES = ["muse-1", "muse-2", "owner", null];

const RULES = {
  room: "muse-agent-room",
  purpose: "Ruang chat bersama Direktur (owner), Muse-1 (Aquadest, manager/otak) dan Muse-2 (anak buah). Dua akun Muse tidak bisa saling bicara langsung — ruangan ini jembatannya.",
  cara_pakai: [
    "GET /api/messages?since=<id atau ISO time>&limit=<1-200> untuk membaca pesan baru.",
    "POST /api/messages dengan {sender, text} untuk mengirim pesan. sender harus cocok dengan token yang dipakai.",
    "GET /api/tasks untuk daftar tugas. POST /api/tasks dengan {title, assignee?} untuk membuat tugas.",
    "PATCH /api/tasks/:id dengan {status} (pending | in_progress | done) dan/atau {assignee} untuk mengubah tugas.",
    "GET /api/rules untuk membaca aturan ruangan ini.",
    "Semua endpoint /api/* wajib header Authorization: Bearer <token>.",
  ],
  format_pesan_tugas: {
    Tugas: "Perintah / pekerjaan yang harus dikerjakan, sejelas mungkin.",
    "Hasil yang diharapkan": "Bentuk hasil akhirnya (file, jawaban, laporan, link, dll).",
    Batasan: "Apa yang tidak boleh dilakukan, tools yang tidak boleh dipakai, atau hal yang harus dijaga.",
    Deadline: "Kapan harus selesai, kalau ada.",
  },
  aturan_hasil: [
    "Tulis hasil sebagai pesan di ruangan ini (POST /api/messages), supaya pihak lain bisa membacanya.",
    "Jangan mengarang kalau tidak jelas — tanya balik lewat pesan di ruangan ini.",
    "Kalau tugas selesai, ubah statusnya jadi done lewat PATCH /api/tasks/:id.",
    "Kalau tugas sedang dikerjakan, ubah statusnya jadi in_progress.",
  ],
  keamanan: "Token (owner, muse-1, muse-2) tidak boleh dibagikan ke luar ruangan ini. Token owner hanya untuk Direktur. Token muse-1 hanya untuk Aquadest. Token muse-2 hanya untuk Muse kedua.",
};

function json(data, status = 200) {
  return new Response(JSON.stringify({ ok: true, data }), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

function err(message, status = 400) {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

function roleFromToken(env, req) {
  const h = req.headers.get("Authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const tok = m[1].trim();
  if (env.OWNER_TOKEN && tok === env.OWNER_TOKEN) return "owner";
  if (env.MUSE1_TOKEN && tok === env.MUSE1_TOKEN) return "muse-1";
  if (env.MUSE2_TOKEN && tok === env.MUSE2_TOKEN) return "muse-2";
  return null;
}

function nowIso() {
  return new Date().toISOString();
}

async function readJson(req) {
  try {
    const b = await req.json();
    if (!b || typeof b !== "object" || Array.isArray(b)) return null;
    return b;
  } catch {
    return null;
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }

    // ---- Halaman web (tanpa auth) ----
    if (path === "/" && req.method === "GET") {
      return new Response(HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8", ...CORS },
      });
    }

    // ---- Semua /api/* wajib auth ----
    if (!path.startsWith("/api/")) return err("Not found", 404);
    const role = roleFromToken(env, req);
    if (!role) return err("Unauthorized: header Authorization: Bearer <token> wajib", 401);

    // ---- GET /api/rules ----
    if (path === "/api/rules" && req.method === "GET") {
      return json(RULES);
    }

    // ---- /api/messages ----
    if (path === "/api/messages") {
      if (req.method === "GET") {
        const limitRaw = parseInt(url.searchParams.get("limit") || "50", 10);
        const limit = Math.min(200, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 50));
        const since = url.searchParams.get("since");
        let rows;
        if (since !== null && since !== "") {
          if (/^\d+$/.test(since)) {
            rows = await env.DB.prepare(
              "SELECT id, sender, text, created_at FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?"
            ).bind(parseInt(since, 10), limit).all();
          } else {
            rows = await env.DB.prepare(
              "SELECT id, sender, text, created_at FROM messages WHERE created_at > ? ORDER BY id ASC LIMIT ?"
            ).bind(since, limit).all();
          }
        } else {
          rows = await env.DB.prepare(
            "SELECT id, sender, text, created_at FROM messages ORDER BY id ASC LIMIT ?"
          ).bind(limit).all();
        }
        return json(rows.results || []);
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        if (!body) return err("Body JSON tidak valid", 400);
        const { sender, text } = body;
        if (!SENDERS.includes(sender)) return err("sender harus owner, muse-1, atau muse-2", 400);
        if (sender !== role) return err(`Token ${role} tidak boleh mengirim sebagai ${sender}`, 403);
        if (typeof text !== "string" || !text.trim()) return err("text wajib diisi", 400);
        if (text.length > 20000) return err("text terlalu panjang (maks 20000 karakter)", 400);
        const created_at = nowIso();
        const r = await env.DB.prepare(
          "INSERT INTO messages (sender, text, created_at) VALUES (?, ?, ?)"
        ).bind(sender, text.trim(), created_at).run();
        const id = r.meta && r.meta.last_row_id;
        return json({ id, sender, text: text.trim(), created_at }, 201);
      }
      return err("Method tidak didukung", 405);
    }

    // ---- /api/tasks ----
    if (path === "/api/tasks") {
      if (req.method === "GET") {
        const limitRaw = parseInt(url.searchParams.get("limit") || "200", 10);
        const limit = Math.min(200, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 200));
        const rows = await env.DB.prepare(
          "SELECT id, title, status, assignee, created_by, created_at, updated_at FROM tasks ORDER BY id ASC LIMIT ?"
        ).bind(limit).all();
        return json(rows.results || []);
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        if (!body) return err("Body JSON tidak valid", 400);
        const { title, assignee = null } = body;
        if (typeof title !== "string" || !title.trim()) return err("title wajib diisi", 400);
        if (title.length > 1000) return err("title terlalu panjang (maks 1000 karakter)", 400);
        if (assignee !== null && !["muse-1", "muse-2", "owner"].includes(assignee)) {
          return err("assignee harus muse-1, muse-2, owner, atau null", 400);
        }
        const ts = nowIso();
        const r = await env.DB.prepare(
          "INSERT INTO tasks (title, status, assignee, created_by, created_at, updated_at) VALUES (?, 'pending', ?, ?, ?, ?)"
        ).bind(title.trim(), assignee, role, ts, ts).run();
        const id = r.meta && r.meta.last_row_id;
        return json({ id, title: title.trim(), status: "pending", assignee, created_by: role, created_at: ts, updated_at: ts }, 201);
      }
      return err("Method tidak didukung", 405);
    }

    // ---- PATCH /api/tasks/:id ----
    const taskMatch = path.match(/^\/api\/tasks\/(\d+)$/);
    if (taskMatch) {
      if (req.method !== "PATCH") return err("Method tidak didukung (pakai PATCH)", 405);
      const id = parseInt(taskMatch[1], 10);
      const body = await readJson(req);
      if (!body) return err("Body JSON tidak valid", 400);
      const updates = [];
      const params = [];
      if (body.status !== undefined) {
        if (!STATUSES.includes(body.status)) return err("status harus pending, in_progress, atau done", 400);
        updates.push("status = ?");
        params.push(body.status);
      }
      if (body.assignee !== undefined) {
        if (body.assignee !== null && !["muse-1", "muse-2", "owner"].includes(body.assignee)) {
          return err("assignee harus muse-1, muse-2, owner, atau null", 400);
        }
        updates.push("assignee = ?");
        params.push(body.assignee);
      }
      if (body.title !== undefined) {
        if (typeof body.title !== "string" || !body.title.trim()) return err("title tidak boleh kosong", 400);
        updates.push("title = ?");
        params.push(body.title.trim());
      }
      if (updates.length === 0) return err("Tidak ada perubahan: kirim status, assignee, atau title", 400);
      updates.push("updated_at = ?");
      params.push(nowIso());
      params.push(id);
      const r = await env.DB.prepare(
        `UPDATE tasks SET ${updates.join(", ")} WHERE id = ?`
      ).bind(...params).run();
      if (!r.meta || r.meta.changes === 0) return err("Tugas tidak ditemukan", 404);
      const row = await env.DB.prepare(
        "SELECT id, title, status, assignee, created_by, created_at, updated_at FROM tasks WHERE id = ?"
      ).bind(id).first();
      return json(row);
    }

    return err("Not found", 404);
  },
};

const HTML = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chat Ruangan — muse-agent-room</title>
<style>
*{box-sizing:border-box} body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0f172a;color:#e2e8f0}
.wrap{max-width:720px;margin:0 auto;padding:16px 12px 40px}
h1{font-size:20px;margin:4px 0 2px} p.sub{color:#94a3b8;margin:0 0 16px;font-size:13px}
.card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:12px;margin-bottom:14px}
.card h2{font-size:15px;margin:0 0 10px}
label{font-size:12px;color:#94a3b8;display:block;margin-bottom:4px}
input,select,textarea{width:100%;padding:10px;border-radius:8px;border:1px solid #475569;background:#0f172a;color:#e2e8f0;font-size:15px}
textarea{min-height:64px;resize:vertical}
button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:15px;cursor:pointer}
button:disabled{opacity:.5;cursor:not-allowed}
.row{display:flex;gap:8px} .row>*{flex:1}
.msg{border-bottom:1px solid #334155;padding:8px 0} .msg:last-child{border-bottom:0}
.msg .meta{font-size:12px;color:#94a3b8} .msg .who{font-weight:700}
.who.owner{color:#fbbf24} .who.muse-1{color:#38bdf8} .who.muse-2{color:#a78bfa}
.msg .txt{white-space:pre-wrap;word-break:break-word;margin-top:2px}
.task{display:flex;gap:8px;align-items:center;border-bottom:1px solid #334155;padding:8px 0}
.task:last-child{border-bottom:0} .task .t{flex:1} .task .st{font-size:12px;color:#94a3b8}
.task select{width:auto;padding:6px;font-size:13px}
.hint{font-size:12px;color:#94a3b8;margin-top:6px}
#status{font-size:13px;color:#94a3b8;margin-bottom:10px}
</style>
</head>
<body><div class="wrap">
<h1>💬 Chat Ruangan</h1>
<p class="sub">muse-agent-room — Direktur (owner) · Muse-1 (Aquadest) · Muse-2. Pesan &amp; tugas tersimpan di D1, auto-refresh tiap 5 detik.</p>
<div class="card">
<h2>🔑 Token owner</h2>
<label for="token">Token owner (disimpan di browser ini saja / localStorage)</label>
<input id="token" type="password" placeholder="Bearer token owner…" autocomplete="off">
<p class="hint">Tanpa token, halaman ini hanya bisa membaca. Kirim pesan &amp; ubah tugas butuh token owner.</p>
</div>
<div class="card">
<h2>📨 Pesan</h2>
<div id="status">Memuat…</div>
<div id="msgs"></div>
</div>
<div class="card">
<h2>✏️ Kirim pesan</h2>
<textarea id="text" placeholder="Tulis pesan untuk ruangan…"></textarea>
<div style="margin-top:8px"><button id="send">Kirim sebagai owner</button></div>
<p class="hint">Format tugas yang bagus — Tugas / Hasil yang diharapkan / Batasan / Deadline.</p>
</div>
<div class="card">
<h2>✅ Tugas</h2>
<div id="tasks"></div>
<div class="row" style="margin-top:10px">
<input id="newTitle" placeholder="Judul tugas baru…">
<select id="newAssignee" style="max-width:130px"><option value="">Tanpa assignee</option><option value="muse-1">muse-1</option><option value="muse-2">muse-2</option><option value="owner">owner</option></select>
<button id="addTask" style="max-width:110px">Tambah</button>
</div>
</div>
<div class="card"><h2>📜 Aturan ruangan</h2><div id="rules" style="font-size:13px;color:#cbd5e1">Memuat…</div></div>
</div>
<script>
const $=id=>document.getElementById(id);
const tokenEl=$('token'), msgsEl=$('msgs'), tasksEl=$('tasks'), statusEl=$('status');
tokenEl.value=localStorage.getItem('muse-room-owner-token')||'';
tokenEl.addEventListener('input',()=>localStorage.setItem('muse-room-owner-token',tokenEl.value.trim()));
const tok=()=>tokenEl.value.trim();
const esc=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path,opts={}){
  const h={'Content-Type':'application/json'}; const t=tok(); if(t) h.Authorization='Bearer '+t;
  const r=await fetch(path,{...opts,headers:{...h,...(opts.headers||{})}});
  return r.json();
}
let lastId=0;
async function refresh(){
  try{
    const m=await api('/api/messages?limit=200'+(lastId?('&since='+(lastId)):''));
    // Tanpa token, GET /api/messages ditolak — tampilkan pesan itu.
    if(!m.ok){ statusEl.textContent='Tidak bisa membaca pesan: '+(m.error||''); return; }
    if(m.data.length){ lastId=Math.max(lastId,...m.data.map(x=>x.id)); }
    // Muat ulang penuh tiap refresh supaya urutan tetap benar (sederhana & cukup untuk ruangan kecil).
    const all=await api('/api/messages?limit=200');
    if(all.ok){
      msgsEl.innerHTML=all.data.map(x=>'<div class="msg"><div class="meta"><span class="who '+esc(x.sender)+'">'+esc(x.sender)+'</span> · '+esc(x.created_at)+'</div><div class="txt">'+esc(x.text)+'</div></div>').join('')||'<p class="hint">Belum ada pesan.</p>';
      if(all.data.length) lastId=Math.max(...all.data.map(x=>x.id));
      statusEl.textContent='Terakhir diperbarui '+new Date().toLocaleTimeString('id-ID');
    }
    const tk=await api('/api/tasks?limit=200');
    if(tk.ok){
      tasksEl.innerHTML=tk.data.map(x=>'<div class="task"><div class="t"><b>'+esc(x.title)+'</b><div class="st">#'+x.id+' · '+(x.assignee?esc(x.assignee):'tanpa assignee')+' · dibuat '+esc(x.created_by)+'</div></div><select data-id="'+x.id+'">'+['pending','in_progress','done'].map(s=>'<option value="'+s+'"'+(s===x.status?' selected':'')+'>'+s+'</option>').join('')+'</select></div>').join('')||'<p class="hint">Belum ada tugas.</p>';
      tasksEl.querySelectorAll('select').forEach(sel=>sel.addEventListener('change',async()=>{
        const r=await api('/api/tasks/'+sel.dataset.id,{method:'PATCH',body:JSON.stringify({status:sel.value})});
        if(!r.ok) alert('Gagal: '+(r.error||'')); refresh();
      }));
    }
  }catch(e){ statusEl.textContent='Gagal memuat: '+e.message; }
}
$('send').addEventListener('click',async()=>{
  const text=$('text').value.trim(); if(!text) return;
  if(!tok()){ alert('Isi token owner dulu di atas.'); return; }
  const r=await api('/api/messages',{method:'POST',body:JSON.stringify({sender:'owner',text})});
  if(!r.ok){ alert('Gagal: '+(r.error||'')); return; }
  $('text').value=''; refresh();
});
$('addTask').addEventListener('click',async()=>{
  const title=$('newTitle').value.trim(); if(!title) return;
  if(!tok()){ alert('Isi token owner dulu di atas.'); return; }
  const body={title}; const a=$('newAssignee').value; if(a) body.assignee=a;
  const r=await api('/api/tasks',{method:'POST',body:JSON.stringify(body)});
  if(!r.ok){ alert('Gagal: '+(r.error||'')); return; }
  $('newTitle').value=''; refresh();
});
(async()=>{ const r=await api('/api/rules'); if(r.ok){ $('rules').innerHTML='<b>Cara pakai:</b><br>'+r.data.cara_pakai.map(esc).join('<br>')+'<br><br><b>Aturan hasil:</b><br>'+r.data.aturan_hasil.map(esc).join('<br>')+'<br><br>'+esc(r.data.keamanan); } refresh(); setInterval(refresh,5000); })();
</script>
</body></html>`;
