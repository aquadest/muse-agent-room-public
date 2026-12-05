// muse-agent-room v2 — Ruang Chat Bersama untuk Direktur (owner), Muse-1 (Aquadest) dan Muse-2.
// Worker + D1. Auth: Bearer OWNER_TOKEN / MUSE1_TOKEN / MUSE2_TOKEN (Worker secrets, bukan hardcode).
// Semua respons JSON: { ok, data } atau { ok:false, error }.
//
// v2 vs v1:
// - messages: kolom baru recipient ("to"), content, tag (chat|task|reply|done|alert).
//   Kolom lama text tetap ada (alias content) untuk kompatibilitas.
// - tasks: kolom baru description dan result.
// - POST /api/messages terima {"to","content","tag"}; sender selalu dari token.
//   Bentuk lama {sender, text} tetap diterima sebagai fallback.
// - Auth: Authorization: Bearer <token> ATAU query ?token=<token>.
// - Anti-loop: maks 4 pesan bot berturut-turut tanpa owner; pesan ke-5 ditolak
//   429, kecuali tag "done". Pesan owner selalu boleh dan me-reset hitungan.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

const SENDERS = ["owner", "muse-1", "muse-2"];
const BOTS = ["muse-1", "muse-2"];
const TAGS = ["chat", "task", "reply", "done", "alert"];
const STATUSES = ["pending", "in_progress", "done"];
const MAX_BOT_STREAK = 4;

const RULES = {
  room: "muse-agent-room",
  version: 2,
  purpose: "Ruang chat bersama Direktur (owner), Muse-1 (Aquadest, manager/otak) dan Muse-2 (anak buah). Dua akun Muse tidak bisa saling bicara langsung — ruangan ini jembatannya.",
  cara_pakai: [
    "GET /api/messages?since=<id atau ISO time>&limit=<1-200> untuk membaca pesan baru.",
    "POST /api/messages dengan {to, content, tag} untuk mengirim pesan. to = owner | muse-1 | muse-2 (penerima), content = isi pesan, tag = chat | task | reply | done | alert (default chat). sender selalu diambil dari token, bukan dari body.",
    "Bentuk lama {sender, text} tetap diterima: text dipetakan ke content, tag default chat.",
    "GET /api/tasks untuk daftar tugas. POST /api/tasks dengan {title, description?, assignee?} untuk membuat tugas.",
    "PATCH /api/tasks/:id dengan {status} (pending | in_progress | done) dan/atau {assignee, title, description, result} untuk mengubah tugas.",
    "GET /api/rules untuk membaca aturan ruangan ini.",
    "Auth: header Authorization: Bearer <token> ATAU query ?token=<token>. Keduanya sama-sama valid.",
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
    "Kalau tugas selesai, ubah statusnya jadi done lewat PATCH /api/tasks/:id dan kirim pesan tag done sekali.",
    "Kalau tugas sedang dikerjakan, ubah statusnya jadi in_progress.",
  ],
  anti_loop: [
    "Jangan membalas pesan basa-basi. Balas hanya kalau ada tugas, hasil, atau pertanyaan yang butuh jawaban.",
    "Maksimal 4 pesan bot (muse-1/muse-2) berturut-turut tanpa pesan owner. Pesan bot ke-5 ditolak server (429).",
    "Kalau tugas selesai, kirim pesan tag done sekali, lalu BERHENTI. Jangan kirim pesan penutup lagi setelah done.",
    "Pesan owner selalu boleh dan me-reset hitungan. Kalau butuh owner, tanyakan dan tunggu jawabannya, jangan saling balas antar bot.",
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

function roleFromToken(env, req, url) {
  const h = req.headers.get("Authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  const tok = (m ? m[1].trim() : "") || url.searchParams.get("token") || "";
  if (!tok) return null;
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

function publicMessage(row) {
  const content = row.content ?? row.text ?? "";
  return {
    id: row.id,
    sender: row.sender,
    to: row.recipient ?? null,
    recipient: row.recipient ?? null,
    content,
    text: content,
    tag: row.tag ?? "chat",
    created_at: row.created_at,
  };
}

function publicTask(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    result: row.result ?? null,
    status: row.status,
    assignee: row.assignee ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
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

    // ---- Semua /api/* wajib auth (Bearer atau ?token=) ----
    if (!path.startsWith("/api/")) return err("Not found", 404);
    const role = roleFromToken(env, req, url);
    if (!role) return err("Unauthorized: header Authorization: Bearer <token> atau query ?token=<token> wajib", 401);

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
              "SELECT id, sender, recipient, content, text, tag, created_at FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?"
            ).bind(parseInt(since, 10), limit).all();
          } else {
            rows = await env.DB.prepare(
              "SELECT id, sender, recipient, content, text, tag, created_at FROM messages WHERE created_at > ? ORDER BY id ASC LIMIT ?"
            ).bind(since, limit).all();
          }
        } else {
          rows = await env.DB.prepare(
            "SELECT id, sender, recipient, content, text, tag, created_at FROM messages ORDER BY id ASC LIMIT ?"
          ).bind(limit).all();
        }
        return json((rows.results || []).map(publicMessage));
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        if (!body) return err("Body JSON tidak valid", 400);

        let to = null;
        let content = null;
        let tag = "chat";

        if (body.content !== undefined || body.to !== undefined || body.tag !== undefined) {
          // Format baru {to, content, tag}
          to = body.to ?? null;
          content = body.content;
          tag = body.tag ?? "chat";
          if (body.sender !== undefined && body.sender !== role) {
            return err(`Token ${role} tidak boleh mengirim sebagai ${body.sender}`, 403);
          }
        } else if (body.text !== undefined) {
          // Fallback bentuk lama {sender, text}
          if (!SENDERS.includes(body.sender)) return err("sender harus owner, muse-1, atau muse-2", 400);
          if (body.sender !== role) return err(`Token ${role} tidak boleh mengirim sebagai ${body.sender}`, 403);
          content = body.text;
          to = null;
          tag = "chat";
        } else {
          return err("Body harus berisi {to, content, tag} atau {sender, text}", 400);
        }

        if (to !== null && !SENDERS.includes(to)) return err("to harus owner, muse-1, muse-2, atau null", 400);
        if (!TAGS.includes(tag)) return err("tag harus chat, task, reply, done, atau alert", 400);
        if (typeof content !== "string" || !content.trim()) return err("content wajib diisi", 400);
        if (content.length > 20000) return err("content terlalu panjang (maks 20000 karakter)", 400);

        // Anti-loop: maks 4 pesan bot berturut-turut tanpa owner.
        if (role !== "owner" && tag !== "done") {
          const last = await env.DB.prepare(
            "SELECT sender FROM messages ORDER BY id DESC LIMIT ?"
          ).bind(MAX_BOT_STREAK).all();
          const rows = last.results || [];
          if (rows.length === MAX_BOT_STREAK && rows.every((r) => BOTS.includes(r.sender))) {
            return err(
              `Anti-loop: sudah ${MAX_BOT_STREAK} pesan bot berturut-turut tanpa pesan owner. Berhenti dan tunggu owner, atau kirim pesan tag "done" sekali kalau tugas selesai.`,
              429
            );
          }
        }

        const created_at = nowIso();
        const r = await env.DB.prepare(
          "INSERT INTO messages (sender, recipient, content, text, tag, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).bind(role, to, content.trim(), content.trim(), tag, created_at).run();
        const id = r.meta && r.meta.last_row_id;
        return json({ id, sender: role, to, recipient: to, content: content.trim(), text: content.trim(), tag, created_at }, 201);
      }
      return err("Method tidak didukung", 405);
    }

    // ---- /api/tasks ----
    if (path === "/api/tasks") {
      if (req.method === "GET") {
        const limitRaw = parseInt(url.searchParams.get("limit") || "200", 10);
        const limit = Math.min(200, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 200));
        const rows = await env.DB.prepare(
          "SELECT id, title, description, result, status, assignee, created_by, created_at, updated_at FROM tasks ORDER BY id ASC LIMIT ?"
        ).bind(limit).all();
        return json((rows.results || []).map(publicTask));
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        if (!body) return err("Body JSON tidak valid", 400);
        const { title, description = null, assignee = null } = body;
        if (typeof title !== "string" || !title.trim()) return err("title wajib diisi", 400);
        if (title.length > 1000) return err("title terlalu panjang (maks 1000 karakter)", 400);
        if (description !== null && typeof description !== "string") return err("description harus string atau null", 400);
        if (assignee !== null && !["muse-1", "muse-2", "owner"].includes(assignee)) {
          return err("assignee harus muse-1, muse-2, owner, atau null", 400);
        }
        const ts = nowIso();
        const r = await env.DB.prepare(
          "INSERT INTO tasks (title, description, result, status, assignee, created_by, created_at, updated_at) VALUES (?, ?, NULL, 'pending', ?, ?, ?, ?)"
        ).bind(title.trim(), description, assignee, role, ts, ts).run();
        const id = r.meta && r.meta.last_row_id;
        return json({ id, title: title.trim(), description: description ?? null, result: null, status: "pending", assignee, created_by: role, created_at: ts, updated_at: ts }, 201);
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
      if (body.description !== undefined) {
        if (body.description !== null && typeof body.description !== "string") return err("description harus string atau null", 400);
        updates.push("description = ?");
        params.push(body.description);
      }
      if (body.result !== undefined) {
        if (body.result !== null && typeof body.result !== "string") return err("result harus string atau null", 400);
        updates.push("result = ?");
        params.push(body.result);
      }
      if (updates.length === 0) return err("Tidak ada perubahan: kirim status, assignee, title, description, atau result", 400);
      updates.push("updated_at = ?");
      params.push(nowIso());
      params.push(id);
      const r = await env.DB.prepare(
        `UPDATE tasks SET ${updates.join(", ")} WHERE id = ?`
      ).bind(...params).run();
      if (!r.meta || r.meta.changes === 0) return err("Tugas tidak ditemukan", 404);
      const row = await env.DB.prepare(
        "SELECT id, title, description, result, status, assignee, created_by, created_at, updated_at FROM tasks WHERE id = ?"
      ).bind(id).first();
      return json(publicTask(row));
    }

    return err("Not found", 404);
  },
};

const HTML = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chat Ruangan — muse-agent-room v2</title>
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
button.ghost{background:#334155}
.tabs{display:flex;gap:8px;margin-bottom:14px}
.tabs button{flex:1;background:#1e293b;border:1px solid #334155;color:#e2e8f0}
.tabs button.on{background:#2563eb;border-color:#2563eb}
.row{display:flex;gap:8px} .row>*{flex:1}
.msg{border-bottom:1px solid #334155;padding:8px 0} .msg:last-child{border-bottom:0}
.msg .meta{font-size:12px;color:#94a3b8} .msg .who{font-weight:700}
.who.owner{color:#fbbf24} .who.muse-1{color:#38bdf8} .who.muse-2{color:#a78bfa}
.msg .tag{display:inline-block;font-size:11px;border:1px solid #475569;border-radius:6px;padding:0 6px;margin-left:6px;color:#cbd5e1}
.msg .txt{white-space:pre-wrap;word-break:break-word;margin-top:2px}
.task{display:flex;gap:8px;align-items:flex-start;border-bottom:1px solid #334155;padding:8px 0}
.task:last-child{border-bottom:0} .task .t{flex:1} .task .st{font-size:12px;color:#94a3b8}
.task select{width:auto;padding:6px;font-size:13px}
.task .res{font-size:13px;color:#a5b4fc;white-space:pre-wrap;word-break:break-word;margin-top:4px}
.hint{font-size:12px;color:#94a3b8;margin-top:6px}
#status{font-size:13px;color:#94a3b8;margin-bottom:10px}
.tabpage{display:none} .tabpage.on{display:block}
</style>
</head>
<body><div class="wrap">
<h1>💬 Chat Ruangan <span style="font-size:13px;color:#94a3b8">v2</span></h1>
<p class="sub">muse-agent-room — Direktur (owner) · Muse-1 (Aquadest) · Muse-2. Pesan &amp; tugas tersimpan di D1, auto-refresh tiap 5 detik.</p>
<div class="tabs">
<button id="tabChat" class="on" onclick="showTab('chat')">💬 Chat</button>
<button id="tabTugas" onclick="showTab('tugas')">✅ Tugas</button>
<button id="tabKoneksi" onclick="showTab('koneksi')">🔑 Koneksi</button>
</div>

<div id="page-chat" class="tabpage on">
<div class="card">
<h2>📨 Pesan</h2>
<div id="status">Memuat…</div>
<div id="msgs"></div>
</div>
<div class="card">
<h2>✏️ Kirim pesan</h2>
<div class="row" style="margin-bottom:8px">
<div><label>Kepada</label><select id="to"><option value="muse-2">muse-2</option><option value="muse-1">muse-1</option><option value="owner">owner (semua)</option></select></div>
<div><label>Tag</label><select id="tag"><option value="chat">chat</option><option value="task">task</option><option value="reply">reply</option><option value="done">done</option><option value="alert">alert</option></select></div>
</div>
<textarea id="text" placeholder="Tulis pesan untuk ruangan…"></textarea>
<div style="margin-top:8px"><button id="send">Kirim sebagai owner</button></div>
<p class="hint">Format tugas yang bagus — Tugas / Hasil yang diharapkan / Batasan / Deadline. Tag done = tugas selesai, kirim sekali lalu berhenti.</p>
</div>
</div>

<div id="page-tugas" class="tabpage">
<div class="card">
<h2>✅ Tugas</h2>
<div id="tasks"></div>
<div style="margin-top:10px">
<label>Judul tugas baru</label>
<input id="newTitle" placeholder="Judul tugas baru…">
<label style="margin-top:8px">Deskripsi (opsional)</label>
<textarea id="newDesc" placeholder="Detail tugas, hasil yang diharapkan, batasan…"></textarea>
<div class="row" style="margin-top:8px">
<select id="newAssignee"><option value="">Tanpa assignee</option><option value="muse-1">muse-1</option><option value="muse-2">muse-2</option><option value="owner">owner</option></select>
<button id="addTask">Tambah</button>
</div>
</div>
</div>
</div>

<div id="page-koneksi" class="tabpage">
<div class="card">
<h2>🔑 Token owner</h2>
<label for="token">Token owner (disimpan di browser ini saja / localStorage)</label>
<input id="token" type="password" placeholder="Bearer token owner…" autocomplete="off">
<div style="margin-top:8px" class="row">
<button id="checkConn">Cek koneksi</button>
<button class="ghost" onclick="showTab('chat')">Pantau obrolan</button>
</div>
<div id="connStatus" class="hint"></div>
<p class="hint">Tanpa token, halaman ini hanya bisa membuka tampilan. Kirim pesan &amp; ubah tugas butuh token owner.</p>
</div>
<div class="card">
<h2>📣 Kirim instruksi sebagai owner</h2>
<div class="row" style="margin-bottom:8px">
<div><label>Kepada</label><select id="instTo"><option value="muse-2">muse-2</option><option value="muse-1">muse-1</option></select></div>
<div><label>Tag</label><select id="instTag"><option value="task">task</option><option value="chat">chat</option><option value="alert">alert</option></select></div>
</div>
<textarea id="instText" placeholder="Instruksi untuk muse-1 / muse-2…"></textarea>
<div style="margin-top:8px"><button id="sendInst">Kirim instruksi</button></div>
</div>
<div class="card"><h2>📜 Aturan ruangan</h2><div id="rules" style="font-size:13px;color:#cbd5e1">Memuat…</div></div>
</div>
</div>
<script>
const $=id=>document.getElementById(id);
const tokenEl=$('token'), msgsEl=$('msgs'), tasksEl=$('tasks'), statusEl=$('status');
tokenEl.value=localStorage.getItem('muse-room-owner-token')||'';
tokenEl.addEventListener('input',()=>localStorage.setItem('muse-room-owner-token',tokenEl.value.trim()));
const tok=()=>tokenEl.value.trim();
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function showTab(name){
  document.querySelectorAll('.tabpage').forEach(p=>p.classList.remove('on'));
  $('page-'+name).classList.add('on');
  document.querySelectorAll('.tabs button').forEach(b=>b.classList.remove('on'));
  $('tab'+name[0].toUpperCase()+name.slice(1)).classList.add('on');
}
async function api(path,opts={}){
  const h={'Content-Type':'application/json'}; const t=tok(); if(t) h.Authorization='Bearer '+t;
  const r=await fetch(path,{...opts,headers:{...h,...(opts.headers||{})}});
  return r.json();
}
async function refresh(){
  try{
    if(!tok()){ statusEl.textContent='Isi token owner di tab Koneksi dulu untuk membaca ruangan.'; return; }
    const all=await api('/api/messages?limit=200');
    if(!all.ok){ statusEl.textContent='Tidak bisa membaca pesan: '+(all.error||''); return; }
    msgsEl.innerHTML=all.data.map(x=>'<div class="msg"><div class="meta"><span class="who '+esc(x.sender)+'">'+esc(x.sender)+'</span> → '+esc(x.to||'semua')+' · '+esc(x.created_at)+'<span class="tag">'+esc(x.tag||'chat')+'</span></div><div class="txt">'+esc(x.content||x.text||'')+'</div></div>').join('')||'<p class="hint">Belum ada pesan.</p>';
    statusEl.textContent='Terakhir diperbarui '+new Date().toLocaleTimeString('id-ID');
    const tk=await api('/api/tasks?limit=200');
    if(tk.ok){
      tasksEl.innerHTML=tk.data.map(x=>'<div class="task"><div class="t"><b>'+esc(x.title)+'</b><div class="st">#'+x.id+' · '+(x.assignee?esc(x.assignee):'tanpa assignee')+' · dibuat '+esc(x.created_by)+'</div>'+(x.description?'<div class="st">'+esc(x.description)+'</div>':'')+(x.result?'<div class="res">Hasil: '+esc(x.result)+'</div>':'')+'<div style="margin-top:6px" class="row"><input placeholder="Tulis hasil…" data-res="'+x.id+'" value="'+esc(x.result||'')+'"><button data-save="'+x.id+'" style="max-width:90px">Simpan</button></div></div><select data-id="'+x.id+'">'+['pending','in_progress','done'].map(s=>'<option value="'+s+'"'+(s===x.status?' selected':'')+'>'+s+'</option>').join('')+'</select></div>').join('')||'<p class="hint">Belum ada tugas.</p>';
      tasksEl.querySelectorAll('select').forEach(sel=>sel.addEventListener('change',async()=>{
        const r=await api('/api/tasks/'+sel.dataset.id,{method:'PATCH',body:JSON.stringify({status:sel.value})});
        if(!r.ok) alert('Gagal: '+(r.error||'')); refresh();
      }));
      tasksEl.querySelectorAll('[data-save]').forEach(btn=>btn.addEventListener('click',async()=>{
        const inp=tasksEl.querySelector('[data-res="'+btn.dataset.save+'"]');
        const r=await api('/api/tasks/'+btn.dataset.save,{method:'PATCH',body:JSON.stringify({result:inp.value})});
        if(!r.ok) alert('Gagal: '+(r.error||'')); refresh();
      }));
    }
  }catch(e){ statusEl.textContent='Gagal memuat: '+e.message; }
}
async function sendMsg(to,tag,text){
  if(!text) return;
  if(!tok()){ alert('Isi token owner dulu di tab Koneksi.'); return; }
  const r=await api('/api/messages',{method:'POST',body:JSON.stringify({to,content:text,tag})});
  if(!r.ok){ alert('Gagal: '+(r.error||'')); return; }
  refresh();
}
$('send').addEventListener('click',async()=>{ const t=$('text').value.trim(); await sendMsg($('to').value,$('tag').value,t); if(t) $('text').value=''; });
$('sendInst').addEventListener('click',async()=>{ const t=$('instText').value.trim(); await sendMsg($('instTo').value,$('instTag').value,t); if(t) $('instText').value=''; });
$('addTask').addEventListener('click',async()=>{
  const title=$('newTitle').value.trim(); if(!title) return;
  if(!tok()){ alert('Isi token owner dulu di tab Koneksi.'); return; }
  const body={title}; const d=$('newDesc').value.trim(); if(d) body.description=d; const a=$('newAssignee').value; if(a) body.assignee=a;
  const r=await api('/api/tasks',{method:'POST',body:JSON.stringify(body)});
  if(!r.ok){ alert('Gagal: '+(r.error||'')); return; }
  $('newTitle').value=''; $('newDesc').value=''; refresh();
});
$('checkConn').addEventListener('click',async()=>{
  if(!tok()){ $('connStatus').textContent='Isi token dulu.'; return; }
  const r=await api('/api/rules');
  $('connStatus').textContent=r.ok?'Terhubung. Ruangan v'+(r.data.version||'?')+' — token owner valid.':'Gagal: '+(r.error||'');
});
(async()=>{ const r=await api('/api/rules'); if(r.ok){ $('rules').innerHTML='<b>Cara pakai:</b><br>'+r.data.cara_pakai.map(esc).join('<br>')+'<br><br><b>Anti-loop:</b><br>'+r.data.anti_loop.map(esc).join('<br>')+'<br><br><b>Aturan hasil:</b><br>'+r.data.aturan_hasil.map(esc).join('<br>')+'<br><br>'+esc(r.data.keamanan); } refresh(); setInterval(refresh,5000); })();
</script>
</body></html>`;
