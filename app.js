/* Gibiteca — biblioteca e leitor de quadrinhos em PDF com leitura balão a balão.
   Funciona com PDFs do próprio aparelho e, com o login do Google configurado
   (config.js), com a pasta do Drive de cada pessoa. */
{
const CFG = window.GIBITECA_CONFIG || {};
const $ = id => document.getElementById(id);
const IN_CLAUDE = typeof window.claude?.use === "function";
const DRIVE_OK = !!CFG.GOOGLE_CLIENT_ID && !IN_CLAUDE;
const PDF_CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";

/* ---------- pdf.js ---------- */
const pdfjs = window.pdfjsLib;
if (pdfjs) {
  try {
    const w = new Worker(URL.createObjectURL(new Blob([`importScripts("${PDF_CDN}pdf.worker.min.js")`], { type: "text/javascript" })));
    pdfjs.GlobalWorkerOptions.workerPort = w;
  } catch { pdfjs.GlobalWorkerOptions.workerSrc = PDF_CDN + "pdf.worker.min.js"; }
}

/* ---------- armazenamento local (IndexedDB) ---------- */
let dbp = null;
function idb() {
  if (!dbp) dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open("gibiteca", 1);
      r.onupgradeneeded = () => { for (const s of ["kv", "covers", "blobs", "balloons"]) r.result.createObjectStore(s); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  }).catch(() => null);
  return dbp;
}
const mem = { kv: new Map(), covers: new Map(), blobs: new Map(), balloons: new Map() };
async function get(store, key) {
  const d = await idb();
  if (!d) return mem[store].get(key);
  return new Promise(res => {
    try { const r = d.transaction(store).objectStore(store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); }
    catch { res(mem[store].get(key)); }
  });
}
async function put(store, key, val) {
  mem[store].set(key, val);
  const d = await idb();
  if (!d) return;
  return new Promise(res => {
    try { const t = d.transaction(store, "readwrite"); t.objectStore(store).put(val, key); t.oncomplete = res; t.onerror = res; t.onabort = res; }
    catch { res(); }
  });
}
async function del(store, key) {
  mem[store].delete(key);
  const d = await idb();
  if (!d) return;
  return new Promise(res => { try { const t = d.transaction(store, "readwrite"); t.objectStore(store).delete(key); t.oncomplete = res; t.onerror = res; } catch { res(); } });
}
async function clearStore(store) {
  mem[store].clear();
  const d = await idb();
  if (!d) return;
  return new Promise(res => { try { const t = d.transaction(store, "readwrite"); t.objectStore(store).clear(); t.oncomplete = res; t.onerror = res; } catch { res(); } });
}

/* ---------- estado ---------- */
const S = {
  settings: { dir: "ltr", mode: "balloon", autoCovers: true, ai: false, folderId: "", folderName: "", auto: false, wpm: 220, dup: true, vib: true },
  drive: [], local: [], covers: {}, progress: {}, favs: {},
  stats: { pages: 0, seen: {}, finished: {}, balloons: 0, autoBalloons: 0, days: {}, finDays: {}, night: 0, early: 0, unlocked: {} },
  filter: "Todas", q: ""
};
const allComics = () => [...S.drive, ...S.local];

/* ---------- utilidades ---------- */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cleanTitle = n => n.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
function seriesFromName(n) {
  const t = cleanTitle(n);
  const s = t.replace(/[\s\-–#.,]*(vol(ume)?\.?|v\.?|n[º°o]?\.?|ed(i[çc][ãa]o)?\.?|cap(í|i)tulo|#)?\s*\d+\b.*$/i, "").trim();
  return s.length >= 2 ? s : t;
}
const natCmp = (a, b) => a.localeCompare(b, "pt-BR", { numeric: true, sensitivity: "base" });
const hue = s => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
function status(t) { $("status").textContent = t || ""; }
function b64ToBytes(b64) {
  const out = new Uint8Array(Math.floor(b64.length * 3 / 4));
  let o = 0;
  const step = 1 << 22; // 4 MB, múltiplo de 4
  for (let i = 0; i < b64.length; i += step) {
    const bin = atob(b64.slice(i, i + step));
    for (let j = 0; j < bin.length; j++) out[o++] = bin.charCodeAt(j);
  }
  return out.subarray(0, o);
}

/* ---------- Google Drive (login de cada pessoa) ---------- */
const G = { token: null, exp: 0, client: null, pending: null, gisP: null, gapiP: null };
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.async = true; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
function gis() { return G.gisP ||= loadScript("https://accounts.google.com/gsi/client"); }
async function getToken(interactive) {
  if (G.token && Date.now() < G.exp - 60000) return G.token;
  await gis();
  if (!G.client) {
    G.client = google.accounts.oauth2.initTokenClient({
      client_id: CFG.GOOGLE_CLIENT_ID,
      scope: "https://www.googleapis.com/auth/drive.readonly",
      callback: r => {
        const p = G.pending; G.pending = null;
        if (r.error) return p?.rej(new Error(r.error));
        G.token = r.access_token; G.exp = Date.now() + (r.expires_in || 3600) * 1000;
        put("kv", "gSigned", true); renderAcct();
        p?.res(G.token);
      },
      error_callback: e => { const p = G.pending; G.pending = null; p?.rej(new Error(e?.type || "login")); }
    });
  }
  return new Promise((res, rej) => {
    G.pending = { res, rej };
    G.client.requestAccessToken({ prompt: interactive ? "" : "none" });
  });
}
async function gfetch(url, opts = {}, retry = true) {
  const t = await getToken(false).catch(() => getToken(true));
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: "Bearer " + t } });
  if (r.status === 401 && retry) { G.token = null; return gfetch(url, opts, false); }
  if (!r.ok) throw new Error("Drive respondeu " + r.status);
  return r;
}
function folderIdFrom(s) {
  s = (s || "").trim();
  const m = s.match(/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || s.match(/^([\w-]{10,})$/);
  return m ? m[1] : "";
}
async function listDrive() {
  const root = S.settings.folderId;
  if (!root) return;
  status("Lendo A Pasta Do Drive…");
  const out = [], queue = [{ id: root, name: "", depth: 0 }];
  while (queue.length) {
    const f = queue.shift();
    let token = "";
    do {
      const q = encodeURIComponent(`'${f.id}' in parents and trashed = false`);
      const fields = encodeURIComponent("nextPageToken,files(id,name,mimeType,size,thumbnailLink,modifiedTime)");
      const r = await gfetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${token ? "&pageToken=" + token : ""}`);
      const j = await r.json();
      for (const x of j.files || []) {
        if (x.mimeType === "application/vnd.google-apps.folder" && f.depth < 4) queue.push({ id: x.id, name: x.name, depth: f.depth + 1 });
        else if (x.mimeType === "application/pdf" || /\.pdf$/i.test(x.name)) {
          out.push({ id: "g_" + x.id, fid: x.id, src: "drive", name: x.name, title: cleanTitle(x.name), series: f.depth ? f.name : seriesFromName(x.name), size: +x.size || 0, thumb: x.thumbnailLink || "" });
        }
      }
      token = j.nextPageToken || "";
    } while (token);
    status(`Lendo A Pasta Do Drive… ${out.length} Revistas`);
  }
  S.drive = out;
  await put("kv", "driveList", out);
  status(`${out.length} Revistas No Drive`);
  render();
  coverQueue();
}
async function pickFolder() {
  const t = await getToken(true);
  if (!window.gapi) await (G.gapiP ||= loadScript("https://apis.google.com/js/api.js"));
  await new Promise(r => gapi.load("picker", r));
  const view = new google.picker.DocsView(google.picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes("application/vnd.google-apps.folder");
  const b = new google.picker.PickerBuilder().addView(view).setOAuthToken(t).setDeveloperKey(CFG.GOOGLE_API_KEY).setTitle("Escolha A Pasta Das HQs")
    .setCallback(d => {
      if (d.action !== google.picker.Action.PICKED) return;
      const doc = d.docs[0];
      setFolder(doc.id, doc.name);
    });
  if (CFG.GOOGLE_APP_ID) b.setAppId(CFG.GOOGLE_APP_ID);
  b.build().setVisible(true);
}
async function setFolder(id, name) {
  S.settings.folderId = id; S.settings.folderName = name || "";
  await saveSettings();
  $("dlg").close();
  try { await listDrive(); } catch (e) { status("Não Consegui Ler A Pasta: " + e.message); }
}

/* ---------- arquivos PDF ---------- */
const docCache = new Map(); // id -> Promise<PDFDocumentProxy>
const LRU_MAX = 400 * 1024 * 1024;
async function bytesFor(c, onProg) {
  const cached = await get("blobs", c.id);
  if (cached) { touchLRU(c.id, cached.byteLength || cached.size || 0); return cached instanceof Blob ? new Uint8Array(await cached.arrayBuffer()) : new Uint8Array(cached); }
  if (c.src !== "drive") throw new Error("Arquivo não encontrado neste aparelho");
  const r = await gfetch(`https://www.googleapis.com/drive/v3/files/${c.fid}?alt=media&supportsAllDrives=true`);
  const total = +r.headers.get("content-length") || c.size || 0;
  const reader = r.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProg?.(got, total);
  }
  const buf = new Uint8Array(got); let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  if (got < 200 * 1024 * 1024) { await put("blobs", c.id, new Blob([buf])); touchLRU(c.id, got); }
  return buf;
}
async function touchLRU(id, size) {
  const idx = (await get("kv", "lru")) || [];
  const rest = idx.filter(x => x.id !== id);
  rest.push({ id, size, t: Date.now() });
  let total = rest.reduce((a, x) => a + (x.size || 0), 0);
  while (total > LRU_MAX && rest.length > 1) {
    const i = rest.findIndex(x => !x.id.startsWith("l_"));
    if (i < 0 || rest[i].id === id) break;
    total -= rest[i].size || 0;
    await del("blobs", rest[i].id);
    rest.splice(i, 1);
  }
  put("kv", "lru", rest);
}
function openDoc(c, onProg) {
  if (!docCache.has(c.id)) {
    const p = bytesFor(c, onProg).then(data => pdfjs.getDocument({ data }).promise);
    p.catch(() => docCache.delete(c.id));
    docCache.set(c.id, p);
    if (docCache.size > 3) { const k = docCache.keys().next().value; if (k !== c.id) { docCache.get(k).then(d => d.destroy()).catch(() => {}); docCache.delete(k); } }
  }
  return docCache.get(c.id);
}
async function renderPage(doc, n, targetW) {
  const page = await doc.getPage(n);
  const v1 = page.getViewport({ scale: 1 });
  const scale = targetW / v1.width;
  const vp = page.getViewport({ scale });
  const cv = document.createElement("canvas");
  cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
  const ctx = cv.getContext("2d", { willReadFrequently: false });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup();
  return cv;
}

/* ---------- capas ---------- */
let coverBusy = false;
async function makeCover(c, doc) {
  const cv = await renderPage(doc, 1, 280);
  const url = cv.toDataURL("image/jpeg", 0.72);
  S.covers[c.id] = url;
  await put("covers", c.id, url);
  const p = S.progress[c.id] || {};
  if (!p.total) { p.total = doc.numPages; S.progress[c.id] = p; saveProgress(); }
}
async function coverFromThumb(c) {
  if (!c.thumb) return false;
  try {
    const r = await gfetch(c.thumb.replace(/=s\d+$/, "=s400"));
    const b = await r.blob();
    const url = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });
    S.covers[c.id] = url; await put("covers", c.id, url);
    return true;
  } catch { return false; }
}
async function coverQueue() {
  if (coverBusy || !S.settings.autoCovers) return;
  coverBusy = true;
  try {
    const todo = allComics().filter(c => !S.covers[c.id]);
    let i = 0;
    for (const c of todo) {
      i++;
      status(`Gerando Capas: ${i} De ${todo.length}`);
      try {
        if (await coverFromThumb(c)) { renderCard(c); continue; }
        const doc = await openDoc(c);
        await makeCover(c, doc);
        renderCard(c);
      } catch (e) { /* segue para a próxima */ }
    }
    if (todo.length) { const k = allComics().length; status(`${k} ${k === 1 ? "Revista" : "Revistas"} Na Gibiteca`); }
  } finally { coverBusy = false; }
}

/* ---------- progresso e ajustes ---------- */
let progT = 0;
function saveProgress() { clearTimeout(progT); progT = setTimeout(() => put("kv", "progress", S.progress), 400); }
function saveSettings() { return put("kv", "settings", S.settings); }

/* ---------- biblioteca ---------- */
const issueNo = c => { const m = c.title.match(/#\s*(\d+)/) || c.title.match(/(\d+)\s*$/); return m ? String(+m[1]).padStart(2, "0") : ""; };
const isRead = c => !!S.stats.finished[c.id];
const isReading = c => { const p = S.progress[c.id]; return !isRead(c) && p?.page > 1; };
function seriesList(c) { return allComics().filter(x => x.series === c.series).sort((a, b) => natCmp(a.title, b.title)); }
function nextInSeries(c) { const l = seriesList(c), i = l.findIndex(x => x.id === c.id); return i >= 0 ? l[i + 1] || null : null; }
function coverHTML(c, small) {
  const p = S.progress[c.id];
  const pct = isRead(c) ? 100 : p?.total ? Math.round(((p.page || 1) / p.total) * 100) : 0;
  const h = hue(c.series || c.title), no = issueNo(c);
  const img = S.covers[c.id] ? `<img alt="" src="${esc(S.covers[c.id])}" loading="lazy">` : `<div class="ph" style="--c1:hsl(${h} 80% 48%);--c2:hsl(${(h + 50) % 360} 70% 30%)">${esc(c.title)}</div>`;
  return `<div class="cov">${img}${!small && no ? `<span class="burst no">Nº ${esc(no)}</span>` : ""}${S.favs[c.id] ? '<span class="fav" aria-label="Favorita">★</span>' : ""}${!small && c.src === "local" ? '<span class="dev">No Aparelho</span>' : ""}${!small && isRead(c) ? '<span class="stamp">Lida!</span>' : ""}${pct && !isRead(c) ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ""}</div>`;
}
function cardHTML(c, act) {
  const p = S.progress[c.id];
  const sub = isRead(c) ? "Lida" : p?.page > 1 && p?.total ? `Pág. ${p.page} De ${p.total}` : p?.total ? `${p.total} Páginas` : "";
  return `<button class="card" data-id="${esc(c.id)}" data-act="${act || "det"}">${coverHTML(c)}<div class="ttl">${esc(c.title)}</div><div class="sub">${esc(sub)}</div></button>`;
}
function renderCard(c) {
  document.querySelectorAll(`.card[data-id="${CSS.escape(c.id)}"] .cov`).forEach(el => { el.outerHTML = coverHTML(c, !!el.closest(".mini")); });
}
const FIXED = ["Todas", "Lendo", "Favoritas", "Não Lidas", "Lidas"];
function render() {
  const all = allComics();
  $("empty").hidden = all.length > 0;
  $("lib").hidden = all.length === 0;
  const series = [...new Set(all.map(c => c.series))].sort(natCmp);
  const chips = [...FIXED, ...series.filter(x => !FIXED.includes(x))];
  if (!chips.includes(S.filter)) S.filter = "Todas";
  $("chips").innerHTML = all.length ? chips.map(s => `<button class="chip" aria-pressed="${s === S.filter}" data-s="${esc(s)}">${esc(s)}</button>`).join("") : "";
  const q = S.q.toLowerCase();
  let list = all.filter(c => !q || c.title.toLowerCase().includes(q) || c.series.toLowerCase().includes(q));
  const reading = list.filter(isReading).sort((a, b) => (S.progress[b.id].t || 0) - (S.progress[a.id].t || 0));
  const f = S.filter;
  if (f === "Lendo") list = reading;
  else if (f === "Favoritas") list = list.filter(c => S.favs[c.id]);
  else if (f === "Lidas") list = list.filter(isRead);
  else if (f === "Não Lidas") list = list.filter(c => !isRead(c));
  else if (f !== "Todas") list = list.filter(c => c.series === f);
  $("cont").innerHTML = f === "Todas" && reading.length && !q ? `<div class="cap red">Continue De Onde Parou</div><div class="row">${reading.slice(0, 12).map(c => cardHTML(c, "read")).join("")}</div>` : "";
  const groups = {};
  for (const c of list) (groups[c.series] ||= []).push(c);
  $("groups").innerHTML = Object.keys(groups).sort(natCmp).map(sr => {
    const items = groups[sr].sort((a, b) => natCmp(a.title, b.title));
    const done = items.filter(isRead).length;
    return `<div class="cap">${esc(sr)} <small>${done ? `${done} De ${items.length} Lidas` : `${items.length} ${items.length > 1 ? "Edições" : "Edição"}`}</small></div><div class="shelf">${items.map(c => cardHTML(c)).join("")}</div>`;
  }).join("") || (all.length ? `<p class="sub" style="margin-top:24px">Nada Encontrado Por Aqui.</p>` : "");
  renderLevel();
}

/* ---------- tela de detalhes ---------- */
let detId = null;
function openDetail(id) {
  const c = allComics().find(x => x.id === id);
  if (!c) return;
  detId = id;
  const p = S.progress[c.id], read = isRead(c);
  $("dH").textContent = issueNo(c) ? `Edição Nº ${issueNo(c)}` : "Detalhes";
  $("dCov").innerHTML = coverHTML(c);
  $("dSer").textContent = c.series;
  $("dTit").textContent = c.title;
  const total = p?.total || 0, page = p?.page || 0;
  $("dMeta").textContent = [total ? `${total} Páginas` : "", read ? "Lida" : page > 1 ? `Parou Na Pág. ${page}` : "Não Lida", c.src === "local" ? "No Aparelho" : "No Drive"].filter(Boolean).join(" · ");
  $("dBar").style.width = (read ? 100 : total ? Math.round(page / total * 100) : 0) + "%";
  $("dRead").textContent = read ? "Ler De Novo" : page > 1 ? `Continuar Da Pág. ${page}` : "Começar A Ler";
  $("dStart").hidden = !(page > 1 && !read);
  $("dFav").textContent = S.favs[c.id] ? "★ Favorita" : "☆ Favoritar";
  $("dFav").classList.toggle("yel", !!S.favs[c.id]);
  $("dDone").textContent = read ? "Marcar Como Não Lida" : "Marcar Como Lida";
  const others = seriesList(c);
  $("dMore").hidden = others.length < 2;
  $("dMoreT").textContent = `Edições De ${c.series}`;
  $("dMini").innerHTML = others.map(x => `<button class="card" data-id="${esc(x.id)}" data-act="det" aria-current="${x.id === c.id}">${coverHTML(x, true)}<div class="ttl">${esc(issueNo(x) ? "Nº " + issueNo(x) : x.title)}</div></button>`).join("");
  if (!$("det").open) $("det").showModal();
  $("dMini").querySelector('[aria-current="true"]')?.scrollIntoView({ inline: "center", block: "nearest" });
}
$("dClose").onclick = () => $("det").close();
$("dRead").onclick = () => {
  const c = allComics().find(x => x.id === detId); if (!c) return;
  if (isRead(c)) S.progress[c.id] = { ...(S.progress[c.id] || {}), page: 1, t: Date.now() };
  $("det").close(); openComic(c.id);
};
$("dStart").onclick = () => { S.progress[detId] = { ...(S.progress[detId] || {}), page: 1, t: Date.now() }; $("det").close(); openComic(detId); };
$("dFav").onclick = () => {
  if (S.favs[detId]) delete S.favs[detId]; else { S.favs[detId] = Date.now(); }
  put("kv", "favs", S.favs); checkAch(); openDetail(detId); render();
};
$("dDone").onclick = () => {
  const c = allComics().find(x => x.id === detId); if (!c) return;
  if (isRead(c)) { delete S.stats.finished[c.id]; S.progress[c.id] = { ...(S.progress[c.id] || {}), page: 1 }; }
  else { S.stats.finished[c.id] = today(); const p = S.progress[c.id] || {}; S.progress[c.id] = { ...p, page: p.total || p.page || 1 }; }
  saveStats(); saveProgress(); checkAch(); openDetail(detId); render();
};
$("dMini").onclick = e => { const b = e.target.closest(".card"); if (b) openDetail(b.dataset.id); };

/* ---------- nível e conquistas ---------- */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
let statT = 0;
function saveStats() { clearTimeout(statT); statT = setTimeout(() => put("kv", "stats", S.stats), 500); }
function streak() {
  const has = d => (S.stats.days[d] || 0) > 0;
  const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const d = new Date();
  if (!has(fmt(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (has(fmt(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
const finishedCount = () => Object.keys(S.stats.finished).length;
const ACH = [
  { k: "pag1", t: "Primeira Página", d: "Abriu a banca e começou a ler.", b: "1ª", ok: s => s.pages >= 1 },
  { k: "ed1", t: "Primeira Edição Concluída", d: "Leu uma revista até o fim.", b: "Nº1", ok: () => finishedCount() >= 1 },
  { k: "ed10", t: "Rato De Banca", d: "Concluiu 10 edições.", b: "10", ok: () => finishedCount() >= 10 },
  { k: "ed50", t: "Colecionador", d: "Concluiu 50 edições.", b: "50", ok: () => finishedCount() >= 50 },
  { k: "mara", t: "Maratonista", d: "Concluiu 5 edições num mesmo dia.", b: "5X", ok: s => Object.values(s.finDays).some(v => v >= 5) },
  { k: "serie", t: "Série Completa", d: "Leu todas as edições de uma série.", b: "S!", ok: () => { const g = {}; for (const c of allComics()) (g[c.series] ||= []).push(c); return Object.values(g).some(l => l.length >= 2 && l.every(isRead)); } },
  { k: "seq3", t: "Três Dias Seguidos", d: "Leu em 3 dias seguidos.", b: "3D", ok: () => streak() >= 3 },
  { k: "seq7", t: "Semana Nerd", d: "Leu em 7 dias seguidos.", b: "7D", ok: () => streak() >= 7 },
  { k: "mil", t: "Mil Páginas", d: "Leu 1.000 páginas.", b: "1K", ok: s => s.pages >= 1000 },
  { k: "bal", t: "Balão A Balão", d: "Leu 500 balões ressaltados.", b: "500", ok: s => s.balloons >= 500 },
  { k: "auto", t: "Piloto Automático", d: "Leu 100 balões no modo automático.", b: "AUTO", ok: s => s.autoBalloons >= 100 },
  { k: "fav", t: "Fã Número 1", d: "Favoritou 5 revistas.", b: "★5", ok: () => Object.keys(S.favs).length >= 5 },
  { k: "coruja", t: "Coruja Da Madrugada", d: "Leu entre meia-noite e 4h.", b: "0H", ok: s => s.night > 0 },
  { k: "cedo", t: "Madrugador", d: "Leu entre 5h e 7h da manhã.", b: "5H", ok: s => s.early > 0 }
];
const TITLES = ["Leitor Novato", "Frequentador Da Banca", "Caçador De Edições", "Colecionador De Gibis", "Guardião Da Estante", "Mestre Dos Quadrinhos", "Lenda Da Banca"];
function xp() { return S.stats.pages * 2 + finishedCount() * 25 + Object.keys(S.stats.unlocked).length * 15 + Math.floor(S.stats.balloons / 5); }
function level() {
  let x = xp(), n = 1, need = 60;
  while (x >= need) { x -= need; n++; need = 60 + (n - 1) * 40; }
  return { n, cur: x, need, title: TITLES[Math.min(n - 1, TITLES.length - 1)] };
}
function renderLevel() {
  const L = level();
  $("lvN").textContent = L.n;
  $("lvT").textContent = `Nível ${L.n}`;
  $("lvB").style.width = Math.round(L.cur / L.need * 100) + "%";
}
function boom(word, sub) {
  const el = $("boom");
  el.innerHTML = `<div><div class="burst">${esc(word)}</div>${sub ? `<p>${esc(sub)}</p>` : ""}</div>`;
  el.hidden = false;
  clearTimeout(boom.t); boom.t = setTimeout(() => { el.hidden = true; }, 2800);
}
const WORDS = ["KA-POW!", "BAM!", "ZAP!", "WHAM!", "BOOM!", "KRAK!"];
function checkAch() {
  const before = level().n;
  const fresh = ACH.filter(a => !S.stats.unlocked[a.k] && a.ok(S.stats));
  for (const a of fresh) S.stats.unlocked[a.k] = Date.now();
  if (fresh.length) {
    saveStats();
    const a = fresh[0];
    boom(WORDS[Object.keys(S.stats.unlocked).length % WORDS.length], `Conquista Desbloqueada: ${a.t}`);
  }
  const L = level();
  if (L.n > before && !fresh.length) boom("LEVEL UP!", `Nível ${L.n} · ${L.title}`);
  else if (L.n > (checkAch.last || L.n) && fresh.length) setTimeout(() => boom("LEVEL UP!", `Nível ${L.n} · ${L.title}`), 3000);
  checkAch.last = L.n;
  renderLevel();
}
function markPage(c, n, total) {
  const st = S.stats;
  let seen = st.seen[c.id] || "";
  if (seen.length < total) seen = seen.padEnd(total, "0");
  if (seen[n - 1] !== "1") {
    seen = seen.slice(0, n - 1) + "1" + seen.slice(n);
    st.seen[c.id] = seen;
    st.pages++;
    const d = today(); st.days[d] = (st.days[d] || 0) + 1;
    const h = new Date().getHours();
    if (h < 4) st.night++; else if (h >= 5 && h < 7) st.early++;
  }
  if (n >= total && !st.finished[c.id]) {
    st.finished[c.id] = today();
    st.finDays[today()] = (st.finDays[today()] || 0) + 1;
  }
  saveStats();
  checkAch();
}
function openProfile() {
  const L = level(), st = S.stats;
  $("pLvl").innerHTML = `<span>${L.n}<small>Nível</small></span>`;
  $("pTit").textContent = L.title;
  $("pXp").textContent = `${L.cur} De ${L.need} XP Para O Nível ${L.n + 1} · ${xp()} XP No Total`;
  $("pBar").style.width = Math.round(L.cur / L.need * 100) + "%";
  const tiles = [["Páginas Lidas", st.pages], ["Edições Concluídas", finishedCount()], ["Dias Seguidos", streak()], ["Balões Ressaltados", st.balloons]];
  $("pStats").innerHTML = tiles.map(([t, v]) => `<div class="stat"><b>${Number(v).toLocaleString("pt-BR")}</b><span>${t}</span></div>`).join("");
  const got = ACH.filter(a => st.unlocked[a.k]).length;
  $("pAchN").textContent = `${got} De ${ACH.length}`;
  $("pAch").innerHTML = ACH.map(a => `<div class="ac ${st.unlocked[a.k] ? "" : "off"}"><div class="burst">${esc(a.b)}</div><b>${esc(a.t)}</b><small>${esc(a.d)}</small></div>`).join("");
  $("prof").showModal();
  $("profH").focus(); $("prof").scrollTop = 0;
}
$("bProf").onclick = openProfile;
$("pClose").onclick = () => $("prof").close();

/* ---------- adicionar do aparelho ---------- */
async function addLocal(files) {
  let n = 0;
  for (const f of files) {
    if (!/pdf$/i.test(f.type) && !/\.pdf$/i.test(f.name)) continue;
    const id = "l_" + (f.name + f.size).split("").reduce((h, c) => (h * 33 + c.charCodeAt(0)) >>> 0, 5381).toString(36);
    if (S.local.some(c => c.id === id)) continue;
    status(`Guardando ${f.name}…`);
    await put("blobs", id, f);
    S.local.push({ id, src: "local", name: f.name, title: cleanTitle(f.name), series: seriesFromName(f.name), size: f.size });
    n++;
  }
  await put("kv", "localList", S.local);
  status(n ? `${n} ${n > 1 ? "Revistas Adicionadas" : "Revista Adicionada"}` : "");
  if (n) boom("BAM!", `${n} ${n > 1 ? "Revistas Novas" : "Revista Nova"} Na Banca`);
  render();
  coverQueue();
}

/* ---------- detecção de balões (no aparelho) ---------- */
let MIN_EDGE = 0.5;
function detectBalloons(img) {
  const { width: W, height: H, data } = img, n = W * H;
  const lum = new Uint8Array(n), bright = new Uint8Array(n), sat = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = data[p], g = data[p + 1], b = data[p + 2];
    const l = (r * 299 + g * 587 + b * 114) / 1000;
    lum[i] = l;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    sat[i] = mx - mn;
    bright[i] = l >= 212 && mx - mn <= 45 ? 1 : 0;
  }
  // remove as calhas brancas entre os quadros (faixas brancas longas e retas):
  // sem isso, balões encostados na borda do quadro se juntam ao fundo da página
  const gut = new Uint8Array(n), HR = W * 0.5, VR = H * 0.33;
  for (let y = 0; y < H; y++) {
    let x = 0;
    while (x < W) {
      if (!bright[y * W + x]) { x++; continue; }
      let e = x; while (e < W && bright[y * W + e]) e++;
      if (e - x >= HR) for (let k = x; k < e; k++) gut[y * W + k] = 1;
      x = e;
    }
  }
  for (let x = 0; x < W; x++) {
    let y = 0;
    while (y < H) {
      if (!bright[y * W + x]) { y++; continue; }
      let e = y; while (e < H && bright[e * W + x]) e++;
      if (e - y >= VR) for (let k = y; k < e; k++) gut[k * W + x] = 1;
      y = e;
    }
  }
  for (let i = 0; i < n; i++) if (gut[i]) bright[i] = 0;
  // "abertura" morfológica: corta fiapos brancos de 1–2 px que grudam balões em outras áreas
  {
    const er = new Uint8Array(n);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const q = y * W + x;
      er[q] = bright[q] && bright[q - 1] && bright[q + 1] && bright[q - W] && bright[q + W] && bright[q - W - 1] && bright[q - W + 1] && bright[q + W - 1] && bright[q + W + 1] ? 1 : 0;
    }
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const q = y * W + x;
      if (!bright[q]) continue;
      bright[q] = er[q] || er[q - 1] || er[q + 1] || er[q - W] || er[q + W] || er[q - W - 1] || er[q - W + 1] || er[q + W - 1] || er[q + W + 1] ? 1 : 0;
    }
  }
  const lab = new Int32Array(n), st = new Int32Array(n), comps = [];
  let next = 0;
  for (let p0 = 0; p0 < n; p0++) {
    if (!bright[p0] || lab[p0]) continue;
    next++;
    let sp = 0, area = 0, x0 = W, y0 = H, x1 = 0, y1 = 0, edge = false;
    st[sp++] = p0; lab[p0] = next;
    while (sp) {
      const q = st[--sp], x = q % W, y = (q / W) | 0;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true;
      if (x > 0 && bright[q - 1] && !lab[q - 1]) { lab[q - 1] = next; st[sp++] = q - 1; }
      if (x < W - 1 && bright[q + 1] && !lab[q + 1]) { lab[q + 1] = next; st[sp++] = q + 1; }
      if (y > 0 && bright[q - W] && !lab[q - W]) { lab[q - W] = next; st[sp++] = q - W; }
      if (y < H - 1 && bright[q + W] && !lab[q + W]) { lab[q + W] = next; st[sp++] = q + W; }
    }
    comps.push({ id: next, x0, y0, x1, y1, area, edge });
  }
  function splitText(c, bw, bh) {
    const whole = [{ x: c.x0 / W, y: c.y0 / H, w: bw / W, h: bh / H }];
    if (bw * bh > 4e6) return whole;
    // 1) letras: pixels escuros dentro do balão (entre a borda esquerda e a direita da área branca)
    const g = new Uint8Array(bw * bh);
    for (let y = c.y0; y <= c.y1; y++) {
      let a = -1, b = -1;
      for (let x = c.x0; x <= c.x1; x++) if (lab[y * W + x] === c.id) { if (a < 0) a = x; b = x; }
      for (let x = a; x >= 0 && x <= b; x++) { const q = y * W + x; if (lab[q] !== c.id && lum[q] < 140) g[(y - c.y0) * bw + (x - c.x0)] = 1; }
    }
    const gl = new Int32Array(bw * bh), stk = new Int32Array(bw * bh), glyphs = [];
    let gid = 0;
    for (let p0 = 0; p0 < g.length; p0++) {
      if (!g[p0] || gl[p0]) continue;
      gid++; let sp = 0, x0 = bw, y0 = bh, x1 = 0, y1 = 0;
      stk[sp++] = p0; gl[p0] = gid;
      while (sp) {
        const q = stk[--sp], x = q % bw, y = (q / bw) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
          const r = yy * bw + xx;
          if (g[r] && !gl[r]) { gl[r] = gid; stk[sp++] = r; }
        }
      }
      const gh = y1 - y0 + 1, gw = x1 - x0 + 1;
      if (gh >= H * 0.004 && gh <= H * 0.03 && gw <= W * 0.08) glyphs.push({ x0, y0, x1, y1, h: gh });
    }
    if (glyphs.length < 4) return whole;
    const hs = glyphs.map(q => q.h).sort((p, q) => p - q), mh = hs[hs.length >> 1];
    // 2) borra as letras para juntar palavras e linhas do mesmo balão
    const rx = Math.max(2, Math.round(mh * 0.9)), ry = Math.max(2, Math.round(mh * 0.7));
    const m = new Uint8Array(bw * bh);
    for (const q of glyphs) for (let y = Math.max(0, q.y0 - ry); y <= Math.min(bh - 1, q.y1 + ry); y++)
      m.fill(1, y * bw + Math.max(0, q.x0 - rx), y * bw + Math.min(bw - 1, q.x1 + rx) + 1);
    // 3) blocos = áreas borradas separadas
    const bl = new Int32Array(bw * bh), blocks = [];
    let bid = 0;
    for (let p0 = 0; p0 < m.length; p0++) {
      if (!m[p0] || bl[p0]) continue;
      bid++; let sp = 0, x0 = bw, y0 = bh, x1 = 0, y1 = 0;
      stk[sp++] = p0; bl[p0] = bid;
      while (sp) {
        const q = stk[--sp], x = q % bw, y = (q / bw) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && m[q - 1] && !bl[q - 1]) { bl[q - 1] = bid; stk[sp++] = q - 1; }
        if (x < bw - 1 && m[q + 1] && !bl[q + 1]) { bl[q + 1] = bid; stk[sp++] = q + 1; }
        if (y > 0 && m[q - bw] && !bl[q - bw]) { bl[q - bw] = bid; stk[sp++] = q - bw; }
        if (y < bh - 1 && m[q + bw] && !bl[q + bw]) { bl[q + bw] = bid; stk[sp++] = q + bw; }
      }
      blocks.push({ x0, y0, x1, y1 });
    }
    const big = blocks.filter(k => (k.x1 - k.x0) > mh * 2.5 && (k.y1 - k.y0) > mh * 1.2);
    if (big.length < 2) return whole;
    // 4) cada bloco vira uma caixa, com folga para pegar o branco e o contorno do balão
    const pad = Math.round(mh * 0.6);
    return big.map(k => {
      const x0 = Math.max(c.x0, c.x0 + k.x0 - pad), y0 = Math.max(c.y0, c.y0 + k.y0 - pad);
      const x1 = Math.min(c.x1, c.x0 + k.x1 + pad), y1 = Math.min(c.y1, c.y0 + k.y1 + pad);
      return { x: x0 / W, y: y0 / H, w: (x1 - x0 + 1) / W, h: (y1 - y0 + 1) / H };
    });
  }
  const out = [];
  for (const c of comps) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    if (c.area < n * 0.0007 || c.area > n * 0.09) continue;
    if (c.edge && c.area > n * 0.01) continue;
    if (bw < W * 0.03 || bh < H * 0.012) continue;
    const ar = bw / bh;
    if (ar > 7 || ar < 1 / 7) continue;
    if (c.area / (bw * bh) < 0.3) continue;
    // interior: só branco do balão, texto escuro e cinzas (sem cores fortes)
    let span = 0, bad = 0, dark = 0, mid = 0, rows = 0, textRows = 0, blankRows = 0, flips = 0, prevBlank = -1;
    for (let y = c.y0; y <= c.y1; y++) {
      let a = -1, b = -1;
      for (let x = c.x0; x <= c.x1; x++) if (lab[y * W + x] === c.id) { if (a < 0) a = x; b = x; }
      if (a < 0) continue;
      rows++;
      let prev = 0, tr = 0, rowDark = 0;
      for (let x = a; x <= b; x++) {
        const q = y * W + x;
        span++;
        if (lab[q] === c.id) { if (prev) { tr++; prev = 0; } continue; }
        if (sat[q] > 55 && lum[q] >= 115) bad++;
        if (lum[q] < 140) { dark++; rowDark++; if (!prev) { tr++; prev = 1; } }
        else if (lum[q] < 205) mid++;
      }
      if (tr >= 4) textRows++;
      const isBlank = rowDark === 0 ? 1 : 0;
      blankRows += isBlank;
      if (prevBlank >= 0 && isBlank !== prevBlank) flips++;
      prevBlank = isBlank;
    }
    if (!span || !rows) continue;
    // letras têm bordas suavizadas (cinzas) e linhas de texto separadas por faixas brancas;
    // traços de desenho e onomatopeias são chapados e sem essas faixas
    const md = mid / Math.max(1, dark), bl = blankRows / rows;
    if (md < 0.2 && bl < 0.3) continue;
    if (flips <= 2 && bl < 0.5 && bw < W * 0.25) continue;
    if (span / (bw * bh) < 0.5) continue;           // forma "cheia", como elipse ou retângulo
    // contorno: o que encosta no balão por fora é quase todo traço escuro (borda e letras)
    let edgeN = 0, edgeD = 0;
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
      const q = y * W + x;
      if (lab[q] !== c.id) continue;
      const nb = [x > 0 ? q - 1 : -1, x < W - 1 ? q + 1 : -1, y > 0 ? q - W : -1, y < H - 1 ? q + W : -1];
      for (const k of nb) { if (k < 0 || lab[k] === c.id) continue; edgeN++; if (lum[k] < 175) edgeD++; }
    }
    if (!edgeN || edgeD / edgeN < MIN_EDGE) continue;
    if (bad / span > 0.04) continue;                 // fogo, céu e cores não são balão
    const dr = dark / span;
    if (dr < 0.02 || dr > 0.4 || textRows / rows < 0.15) continue;
    // vários balões grudados: agrupa as letras em blocos de texto; cada bloco vira um balão
    for (const bx of splitText(c, bw, bh)) out.push(bx);
  }
  // legendas e textos soltos na arte (caixas de narração coloridas, títulos, créditos):
  // procura linhas de letras alinhadas fora dos balões já achados
  for (const t of textBlocks(lum, W, H, out, false)) out.push(t);
  for (const t of textBlocks(lum, W, H, out, true)) out.push(t);
  // junta caixas que se sobrepõem bastante e remove as contidas
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) for (let j = i + 1; j < out.length && !merged; j++) {
      const a = out[i], b = out[j];
      const iw = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), ih = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (iw > 0 && ih > 0 && iw * ih > 0.25 * Math.min(a.w * a.h, b.w * b.h)) {
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
        out[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
        out.splice(j, 1); merged = true;
      }
    }
  }
  return out;
}
function textBlocks(lum, W, H, have, inv) {
  const n = W * H, dk = new Uint8Array(n);
  for (let i = 0; i < n; i++) dk[i] = (inv ? lum[i] > 175 : lum[i] < 110) ? 1 : 0;
  const inHave = (x, y) => have.some(b => x >= b.x * W && x <= (b.x + b.w) * W && y >= b.y * H && y <= (b.y + b.h) * H);
  const seen = new Uint8Array(n), st = new Int32Array(n), gl = [];
  const maxH = Math.max(30, H * 0.035);
  for (let p0 = 0; p0 < n; p0++) {
    if (!dk[p0] || seen[p0]) continue;
    let sp = 0, x0 = W, y0 = H, x1 = 0, y1 = 0, a = 0;
    st[sp++] = p0; seen[p0] = 1;
    while (sp) {
      const q = st[--sp], x = q % W, y = (q / W) | 0;
      a++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && dk[q - 1] && !seen[q - 1]) { seen[q - 1] = 1; st[sp++] = q - 1; }
      if (x < W - 1 && dk[q + 1] && !seen[q + 1]) { seen[q + 1] = 1; st[sp++] = q + 1; }
      if (y > 0 && dk[q - W] && !seen[q - W]) { seen[q - W] = 1; st[sp++] = q - W; }
      if (y < H - 1 && dk[q + W] && !seen[q + W]) { seen[q + W] = 1; st[sp++] = q + W; }
    }
    const h = y1 - y0 + 1, w = x1 - x0 + 1, f = a / (w * h);
    if (h < 4 || h > maxH || w > h * 8 || a < 6 || f < 0.12 || f > 0.9) continue;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    if (inHave(cx, cy)) continue;
    gl.push({ x0, y0, x1, y1, h, cy, p: gl.length });
  }
  // linhas: letras de altura parecida, na mesma altura e próximas
  const par = gl.map((_, i) => i), find = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  const byY = [...gl].sort((a, b) => a.cy - b.cy);
  for (let i = 0; i < byY.length; i++) {
    const a = byY[i];
    for (let j = i + 1; j < byY.length; j++) {
      const b = byY[j];
      if (b.cy - a.cy > Math.min(a.h, b.h) * 0.5) break;
      const r = a.h / b.h;
      if (r > 1.8 || r < 1 / 1.8) continue;
      const gap = b.x0 > a.x1 ? b.x0 - a.x1 : a.x0 > b.x1 ? a.x0 - b.x1 : 0;
      if (gap <= Math.max(a.h, b.h) * 1.2) par[find(a.p)] = find(b.p);
    }
  }
  const lines = new Map();
  for (const g of gl) { const r = find(g.p); (lines.get(r) || lines.set(r, []).get(r)).push(g); }
  const L = [];
  for (const arr of lines.values()) {
    if (arr.length < 3) continue;
    const x0 = Math.min(...arr.map(g => g.x0)), x1 = Math.max(...arr.map(g => g.x1)), y0 = Math.min(...arr.map(g => g.y0)), y1 = Math.max(...arr.map(g => g.y1));
    const hs = arr.map(g => g.h).sort((p, q) => p - q), mh = hs[hs.length >> 1];
    if (x1 - x0 < mh * 4) continue;
    const mean = hs.reduce((p, q) => p + q, 0) / hs.length, sd = Math.sqrt(hs.reduce((p, q) => p + (q - mean) ** 2, 0) / hs.length);
    if (sd / mean > 0.5) continue;
    L.push({ x0, y0, x1, y1, mh, n: arr.length, k: L.length });
  }
  // blocos: linhas empilhadas com pouco espaço entre elas
  const pb = L.map((_, i) => i), fb = i => { while (pb[i] !== i) i = pb[i] = pb[pb[i]]; return i; };
  for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const a = L[i], b = L[j], mh = Math.max(a.mh, b.mh);
    const vg = b.y0 > a.y1 ? b.y0 - a.y1 : a.y0 > b.y1 ? a.y0 - b.y1 : 0;
    const hg = b.x0 > a.x1 ? b.x0 - a.x1 : a.x0 > b.x1 ? a.x0 - b.x1 : 0;
    const r = a.mh / b.mh;
    if (vg <= mh * 1.3 && hg <= mh * 1.5 && r < 1.7 && r > 1 / 1.7) pb[fb(i)] = fb(j);
  }
  const groups = new Map();
  for (const l of L) { const r = fb(l.k); (groups.get(r) || groups.set(r, []).get(r)).push(l); }
  const res = [];
  for (const arr of groups.values()) {
    const glyphs = arr.reduce((p, l) => p + l.n, 0);
    if (arr.length < 2 && glyphs < 8) continue;
    const mh = Math.max(...arr.map(l => l.mh)), pad = Math.round(mh * 0.6);
    const x0 = Math.max(0, Math.min(...arr.map(l => l.x0)) - pad), x1 = Math.min(W - 1, Math.max(...arr.map(l => l.x1)) + pad);
    const y0 = Math.max(0, Math.min(...arr.map(l => l.y0)) - pad), y1 = Math.min(H - 1, Math.max(...arr.map(l => l.y1)) + pad);
    // o fundo atrás das letras precisa ser liso (caixa de legenda, céu, mar), não hachura de desenho
    let light = 0, tot = 0, ink = 0, sum = 0, sq = 0, bg = 0;
    for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) {
      const q = y * W + x; tot++;
      if (dk[q]) { ink++; continue; }
      const v = lum[q]; bg++; sum += v; sq += v * v; if (v > 140) light++;
    }
    if (!tot || !bg) continue;
    const mean = sum / bg, sd = Math.sqrt(Math.max(0, sq / bg - mean * mean)), ir = ink / tot;
    if (ir < 0.04 || ir > 0.45) continue;
    if (!(sd < 42 || (!inv && light / bg > 0.6))) continue;
    if ((x1 - x0) * (y1 - y0) > n * 0.12) continue;
    res.push({ x: x0 / W, y: y0 / H, w: (x1 - x0 + 1) / W, h: (y1 - y0 + 1) / H, cap: 1 });
  }
  return res;
}
function readingOrder(boxes, rtl) {
  const b = [...boxes].sort((p, q) => p.y - q.y);
  const rows = [];
  for (const x of b) {
    const r = rows[rows.length - 1];
    if (r && x.y < r.y + r.h * 0.6) { r.items.push(x); r.h = Math.max(r.h, x.y + x.h - r.y); }
    else rows.push({ y: x.y, h: x.h, items: [x] });
  }
  return rows.flatMap(r => r.items.sort((p, q) => rtl ? (q.x + q.w) - (p.x + p.w) : p.x - q.x));
}
function detectOnCanvas(cv) {
  const W = cv.width > cv.height ? 1600 : 900, H = Math.round(cv.height * W / cv.width);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(cv, 0, 0, W, H);
  return detectBalloons(ctx.getImageData(0, 0, W, H));
}
let samplerP = null;
function sampler() { return samplerP ||= (IN_CLAUDE ? window.claude.use("sample").catch(() => null) : Promise.resolve(null)); }
async function detectAI(cv) {
  const sample = await sampler();
  if (!sample) throw new Error("IA indisponível aqui");
  const W = 1100, H = Math.round(cv.height * W / cv.width);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  c.getContext("2d").drawImage(cv, 0, 0, W, H);
  const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.82));
  const rtl = S.settings.dir === "rtl";
  const prompt = `You are looking at one comic book page. Find every speech balloon, thought balloon and narration caption box that contains text. Return JSON only: {"b":[[x0,y0,x1,y1],...]} with coordinates as integers from 0 to 1000 relative to the page width and height, listed in natural reading order (${rtl ? "manga: right to left, top to bottom" : "left to right, top to bottom, following the panels"}). Join balloons that are connected by a tail into one box. If there are none, return {"b":[]}.`;
  const v = await sample.json(prompt, { images: [blob], modelTier: "default" });
  const arr = Array.isArray(v?.b) ? v.b : [];
  return arr.filter(a => Array.isArray(a) && a.length === 4).map(([x0, y0, x1, y1]) => ({ x: x0 / 1000, y: y0 / 1000, w: (x1 - x0) / 1000, h: (y1 - y0) / 1000, ai: 1 })).filter(b => b.w > 0.01 && b.h > 0.005);
}

/* ---------- leitor ---------- */
const R = { c: null, doc: null, n: 1, total: 1, cv: null, boxes: [], bi: -1, edit: false, pre: new Map(), busy: 0, view: { s: 1, tx: 0, ty: 0 }, ui: true };
const stage = $("stage"), pg = $("pg"), veil = $("veil");
function toast(t, ms) {
  const el = $("toast"); el.textContent = t; el.hidden = !t;
  clearTimeout(toast.t); if (t && ms) toast.t = setTimeout(() => (el.hidden = true), ms);
}
async function openComic(id) {
  const c = allComics().find(x => x.id === id);
  if (!c) return;
  R.c = c; R.pre.clear(); R.edit = false; R.free = null;
  $("fim").hidden = true;
  if (S.stats.finished[c.id] && (S.progress[c.id]?.page || 1) >= (S.progress[c.id]?.total || 1)) S.progress[c.id] = { ...S.progress[c.id], page: 1 };
  $("rd").hidden = false; $("rTitle").textContent = c.title;
  document.body.style.overflow = "hidden";
  pg.hidden = true;
  toast("Abrindo…");
  try {
    R.doc = await openDoc(c, (g, t) => toast(t ? `Baixando… ${Math.round(g / t * 100)}%` : `Baixando… ${(g / 1048576).toFixed(1)} MB`));
  } catch (e) { toast("Não Consegui Abrir: " + e.message); return; }
  R.total = R.doc.numPages;
  $("rRange").max = R.total;
  if (!S.covers[c.id]) makeCover(c, R.doc).then(() => renderCard(c)).catch(() => {});
  const p = S.progress[c.id];
  await goPage(Math.min(Math.max(1, p?.page || 1), R.total), "start");
  pg.hidden = false;
  toast("");
  syncButtons();
}
function closeReader() {
  stopAuto();
  $("fim").hidden = true;
  if (popEl) { popEl.remove(); popEl = null; popKey = ""; }
  veil.classList.remove("on");
  $("rd").hidden = true; document.body.style.overflow = "";
  R.c = null; R.doc = null; R.cv = null; render();
}
function targetWidth() { return Math.min(2600, Math.round(stage.clientWidth * (window.devicePixelRatio || 1) * 2.2)); }
function spreadOn() { return !!S.settings.dup && S.settings.mode !== "balloon" && stage.clientWidth > stage.clientHeight * 1.15; }
async function isWide(n) { try { const v = (await R.doc.getPage(n)).getViewport({ scale: 1 }); return v.width > v.height; } catch { return false; } }
function pairStart(n) { return !spreadOn() || n <= 1 ? n : (n % 2 === 0 ? n : n - 1); }
async function renderSpread(n) {
  const tw = targetWidth();
  const a = await renderPage(R.doc, n, Math.round(tw / 2));
  if (n <= 1 || n + 1 > R.total || a.width > a.height) return { cv: a, n2: null };
  const b = await renderPage(R.doc, n + 1, Math.round(tw / 2));
  if (b.width > b.height) return { cv: a, n2: null };
  const H = a.height, bw = Math.round(b.width * H / b.height);
  const c = document.createElement("canvas"); c.width = a.width + bw; c.height = H;
  const x = c.getContext("2d");
  const rtl = S.settings.dir === "rtl";
  x.drawImage(rtl ? b : a, 0, 0, rtl ? bw : a.width, H);
  x.drawImage(rtl ? a : b, rtl ? bw : a.width, 0, rtl ? a.width : bw, H);
  x.fillStyle = "rgb(0 0 0/.18)"; x.fillRect((rtl ? bw : a.width) - 2, 0, 4, H); // dobra do meio
  return { cv: c, n2: n + 1 };
}
async function getRendered(n, spread) {
  const key = spread ? n + 0.5 : n;
  if (!R.pre.has(key)) R.pre.set(key, spread ? renderSpread(n) : renderPage(R.doc, n, targetWidth()).then(cv => ({ cv, n2: null })));
  const p = R.pre.get(key);
  for (const k of R.pre.keys()) if (Math.abs(k - n) > 3) R.pre.delete(k);
  return p;
}
async function boxesFor(n, cv) {
  const key = R.c.id + ":" + n;
  const saved = await get("balloons", key);
  if (saved) return saved;
  let b = null;
  if (n === 1) return [];   // a capa quase nunca tem diálogos
  if (S.settings.ai && IN_CLAUDE) { try { b = await detectAI(cv); } catch { b = null; } }
  if (!b) b = readingOrder(detectOnCanvas(cv), S.settings.dir === "rtl");
  if (b.length && b[0].ai) await put("balloons", key, b);
  return b;
}
async function goPage(n, at, dir, exact) {
  const my = ++R.busy;
  const sp = spreadOn();
  if (sp && !exact) n = pairStart(n);
  const r = await getRendered(n, sp);
  if (my !== R.busy) return;
  const cv = r.cv;
  R.n = n; R.n2 = r.n2; R.spread = sp; R.free = null;
  $("fim").hidden = true;
  const old = $("cv");
  if (cv !== old) { cv.id = "cv"; old.replaceWith(cv); }
  R.cv = cv;
  pg.style.width = cv.width + "px"; pg.style.height = cv.height + "px";
  R.boxes = sp ? [] : await boxesFor(n, cv);
  if (my !== R.busy) return;
  if (popEl) { popEl.remove(); popEl = null; popKey = ""; }
  R.bi = at === "end" && R.boxes.length && S.settings.mode === "balloon" ? R.boxes.length - 1 : -1;
  pg.style.transition = "none";
  apply();
  pg.getBoundingClientRect();
  pg.style.transition = "";
  if (dir && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const v = dir * (S.settings.dir === "rtl" ? -1 : 1);
    cv.animate([{ transform: `translateX(${v * 24}%) rotateY(${-v * 32}deg)`, opacity: 0.1, filter: "brightness(.6)" }, { transform: "none", opacity: 1, filter: "none" }], { duration: 360, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  $("rRange").value = n;
  const last = R.n2 || n;
  S.progress[R.c.id] = { page: last, total: R.total, t: Date.now() };
  saveProgress();
  markPage(R.c, n, R.total);
  if (R.n2) markPage(R.c, R.n2, R.total);
  if (last < R.total) getRendered(sp ? last + 1 : n + 1, sp);
  if (R.edit) drawEdit();
}
function pageLabel() { return (R.n2 ? `${R.n}–${R.n2}` : `${R.n}`) + ` / ${R.total}`; }
function fitView() {
  const vw = stage.clientWidth, vh = stage.clientHeight, cw = R.cv.width, ch = R.cv.height;
  const s = Math.min(vw / cw, vh / ch);
  return { s, tx: (vw - cw * s) / 2, ty: (vh - ch * s) / 2 };
}
// visão de contexto: a página aproxima um pouco em volta do balão, sem sair da tela
function contextView(b) {
  const vw = stage.clientWidth, vh = stage.clientHeight, cw = R.cv.width, ch = R.cv.height;
  const fit = fitView();
  const s = fit.s * CONTEXT_ZOOM;
  const cx = (b.x + b.w / 2) * cw, cy = (b.y + b.h / 2) * ch;
  const clamp = (t, page, view) => page <= view ? (view - page) / 2 : Math.min(0, Math.max(view - page, t));
  return { s, tx: clamp(vw / 2 - cx * s, cw * s, vw), ty: clamp(vh / 2 - cy * s, ch * s, vh) };
}
const CONTEXT_ZOOM = 1.5;

// recorta o formato do balão (área branca + texto + contorno) para ele "saltar" da página
function balloonMask(src) {
  const L = 200, k = Math.min(1, L / Math.max(src.width, src.height));
  const W = Math.max(8, Math.round(src.width * k)), H = Math.max(8, Math.round(src.height * k)), n = W * H;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const br = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = d[p], g = d[p + 1], bb = d[p + 2];
    const l = (r * 299 + g * 587 + bb * 114) / 1000;
    br[i] = l >= 200 && Math.max(r, g, bb) - Math.min(r, g, bb) <= 60 ? 1 : 0;
  }
  const lab = new Int32Array(n), st = new Int32Array(n);
  let best = 0, bestA = 0, id = 0;
  for (let p0 = 0; p0 < n; p0++) {
    if (!br[p0] || lab[p0]) continue;
    id++;
    let sp = 0, area = 0, central = false;
    st[sp++] = p0; lab[p0] = id;
    while (sp) {
      const q = st[--sp], x = q % W, y = (q / W) | 0;
      area++;
      if (x > W * 0.3 && x < W * 0.7 && y > H * 0.3 && y < H * 0.7) central = true;
      if (x > 0 && br[q - 1] && !lab[q - 1]) { lab[q - 1] = id; st[sp++] = q - 1; }
      if (x < W - 1 && br[q + 1] && !lab[q + 1]) { lab[q + 1] = id; st[sp++] = q + 1; }
      if (y > 0 && br[q - W] && !lab[q - W]) { lab[q - W] = id; st[sp++] = q - W; }
      if (y < H - 1 && br[q + W] && !lab[q + W]) { lab[q + W] = id; st[sp++] = q + W; }
    }
    if (central && area > bestA) { bestA = area; best = id; }
  }
  if (!best || bestA < n * 0.2) return null;
  let border = 0;
  for (let x = 0; x < W; x++) { if (lab[x] === best) border++; if (lab[(H - 1) * W + x] === best) border++; }
  for (let y = 0; y < H; y++) { if (lab[y * W] === best) border++; if (lab[y * W + W - 1] === best) border++; }
  if (border > (W + H) * 2 * 0.06) return null; // vazou para fora do balão (grudado em outro)
  // preenche os furos (as letras): tudo que não se alcança pela borda sem cruzar o balão
  const out = new Uint8Array(n); let sp = 0;
  const seed = q => { if (lab[q] !== best && !out[q]) { out[q] = 1; st[sp++] = q; } };
  for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
  while (sp) {
    const q = st[--sp], x = q % W, y = (q / W) | 0;
    if (x > 0) seed(q - 1); if (x < W - 1) seed(q + 1); if (y > 0) seed(q - W); if (y < H - 1) seed(q + W);
  }
  // engorda 2px para levar junto o contorno preto do balão
  const m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = out[i] ? 0 : 1;
  const m2 = new Uint8Array(n), R2 = 2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let dy = -R2; dy <= R2 && !v; dy++) for (let dx = -R2; dx <= R2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < W && yy < H && m[yy * W + xx]) { v = 1; break; }
    }
    m2[y * W + x] = v;
  }
  const img = ctx.createImageData(W, H);
  for (let i = 0; i < n; i++) { img.data[i * 4 + 3] = m2[i] ? 255 : 0; }
  ctx.putImageData(img, 0, 0);
  return c;
}

function whiteShare(cv) {
  const W = 60, H = Math.max(4, Math.round(cv.height * W / cv.width));
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(cv, 0, 0, W, H);
  const d = x.getImageData(0, 0, W, H).data;
  let w = 0;
  for (let p = 0; p < d.length; p += 4) { const mx = Math.max(d[p], d[p + 1], d[p + 2]), mn = Math.min(d[p], d[p + 1], d[p + 2]); if (mn >= 190 && mx - mn <= 45) w++; }
  return w / (W * H);
}
let popEl = null, popKey = "";
function hidePop() {
  if (!popEl) return;
  const el = popEl; popEl = null; popKey = "";
  el.style.transform = el.dataset.from;
  el.style.opacity = "0";
  setTimeout(() => el.remove(), 350);
}
function showPop(b, v, animate) {
  const key = R.c.id + ":" + R.n + ":" + R.bi;
  if (popEl && popKey === key && !animate) { placePop(popEl, b, v, false); return; }
  hidePop();
  const cw = R.cv.width, ch = R.cv.height;
  const pad = Math.max(b.w * cw, b.h * ch) * 0.06 + 6;
  const sx = Math.max(0, Math.round(b.x * cw - pad)), sy = Math.max(0, Math.round(b.y * ch - pad));
  const sw = Math.min(cw - sx, Math.round(b.w * cw + pad * 2)), sh = Math.min(ch - sy, Math.round(b.h * ch + pad * 2));
  if (sw < 4 || sh < 4) return;
  const k = Math.min(1, 1600 / Math.max(sw, sh));
  const el = document.createElement("canvas");
  el.className = "pop";
  el.width = Math.round(sw * k); el.height = Math.round(sh * k);
  const ctx = el.getContext("2d");
  ctx.drawImage(R.cv, sx, sy, sw, sh, 0, 0, el.width, el.height);
  const mask = balloonMask(el);
  let src = [sx, sy, sw, sh];
  if (mask) {
    ctx.globalCompositeOperation = "destination-in";
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(mask, 0, 0, el.width, el.height);
    ctx.globalCompositeOperation = "source-over";
  } else if (whiteShare(el) >= 0.5) {
    // balão grudado em outro: desenha um balão limpo (oval branco + contorno) com as letras originais
    const ex = Math.round(b.w * cw * 0.2) + 8, ey = Math.round(b.h * ch * 0.28) + 8;
    const tx = Math.round(b.x * cw), ty = Math.round(b.y * ch), tw = Math.round(b.w * cw), th = Math.round(b.h * ch);
    const ox = tx - ex, oy = ty - ey, ow = tw + ex * 2, oh = th + ey * 2;
    const k2 = Math.min(1, 1600 / Math.max(ow, oh));
    el.width = Math.round(ow * k2); el.height = Math.round(oh * k2);
    const lw = Math.max(3, el.width * 0.012);
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "#111"; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.ellipse(el.width / 2, el.height / 2, el.width / 2 - lw, el.height / 2 - lw, 0, 0, Math.PI * 2); ctx.fill();
    // só as letras: pixels coloridos (desenho em volta) viram branco
    const tc = document.createElement("canvas");
    tc.width = Math.max(1, Math.round(tw * k2)); tc.height = Math.max(1, Math.round(th * k2));
    const tctx = tc.getContext("2d", { willReadFrequently: true });
    tctx.drawImage(R.cv, tx, ty, tw, th, 0, 0, tc.width, tc.height);
    const id = tctx.getImageData(0, 0, tc.width, tc.height), dd = id.data;
    for (let p = 0; p < dd.length; p += 4) {
      const mx = Math.max(dd[p], dd[p + 1], dd[p + 2]), mn = Math.min(dd[p], dd[p + 1], dd[p + 2]);
      if (mx - mn > 45 || mn > 170) dd[p] = dd[p + 1] = dd[p + 2] = 255;
    }
    {
      // apaga traços que encostam na borda do recorte (pedaços do contorno de balões vizinhos)
      const TW = tc.width, TH = tc.height, seen = new Uint8Array(TW * TH), st = [];
      const ink = i => dd[i * 4] < 250;
      const push = i => { if (!seen[i] && ink(i)) { seen[i] = 1; st.push(i); } };
      for (let x = 0; x < TW; x++) { push(x); push((TH - 1) * TW + x); }
      for (let y = 0; y < TH; y++) { push(y * TW); push(y * TW + TW - 1); }
      while (st.length) {
        const i = st.pop(), x = i % TW, y = (i / TW) | 0;
        dd[i * 4] = dd[i * 4 + 1] = dd[i * 4 + 2] = 255;
        if (x > 0) push(i - 1); if (x < TW - 1) push(i + 1); if (y > 0) push(i - TW); if (y < TH - 1) push(i + TW);
      }
    }
    tctx.putImageData(id, 0, 0);
    ctx.save();
    ctx.beginPath(); ctx.ellipse(el.width / 2, el.height / 2, el.width / 2 - lw * 1.5, el.height / 2 - lw * 1.5, 0, 0, Math.PI * 2); ctx.clip();
    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(tc, (tx - ox) * k2, (ty - oy) * k2);
    ctx.restore();
    ctx.beginPath(); ctx.ellipse(el.width / 2, el.height / 2, el.width / 2 - lw, el.height / 2 - lw, 0, 0, Math.PI * 2); ctx.stroke();
    src = [ox, oy, ow, oh];
  } else {
    // legenda ou caixa colorida: cartão de cantos arredondados
    const r = Math.min(el.width, el.height) * 0.12;
    ctx.globalCompositeOperation = "destination-in";
    ctx.beginPath(); ctx.roundRect(0, 0, el.width, el.height, r); ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.lineWidth = Math.max(3, el.width * 0.012); ctx.strokeStyle = "#fff";
    ctx.beginPath(); ctx.roundRect(ctx.lineWidth / 2, ctx.lineWidth / 2, el.width - ctx.lineWidth, el.height - ctx.lineWidth, r); ctx.stroke();
  }
  el.dataset.src = JSON.stringify(src);
  stage.insertBefore(el, $("toast"));
  popEl = el; popKey = key;
  placePop(el, b, v, true);
  if (S.settings.vib && animate) { try { navigator.vibrate?.(14); } catch {} }
}
function placePop(el, b, v, animate) {
  const [sx, sy, sw, sh] = JSON.parse(el.dataset.src);
  const vw = stage.clientWidth, vh = stage.clientHeight;
  const left = v.tx + sx * v.s, top = v.ty + sy * v.s, w = sw * v.s, h = sh * v.s;
  const topBar = R.ui ? 70 : 12, botBar = R.ui ? 140 : 12, m = 12;
  const availH = vh - topBar - botBar;
  const k = Math.max(1.2, Math.min((vw - m * 2) / w, availH * 0.75 / h, Math.max(2.6, vw * 0.8 / w)));
  const tw = w * k, th = h * k;
  const fit = (c, size, lo, hi) => size >= hi - lo ? (lo + hi) / 2 : Math.min(hi - size / 2, Math.max(lo + size / 2, c));
  const cx = fit(left + w / 2, tw, m, vw - m), cy = fit(top + h / 2, th, topBar, vh - botBar);
  Object.assign(el.style, { left: left + "px", top: top + "px", width: w + "px", height: h + "px" });
  const from = "translate(0px,0px) scale(1)";
  const to = `translate(${cx - (left + w / 2)}px,${cy - (top + h / 2)}px) scale(${k})`;
  el.dataset.from = from;
  if (animate) {
    el.style.transition = "none"; el.style.transform = from; el.style.opacity = "0";
    el.getBoundingClientRect();
    el.style.transition = "";
    requestAnimationFrame(() => { el.style.transform = to; el.style.opacity = "1"; });
  } else { el.style.transition = "none"; el.style.transform = to; el.style.opacity = "1"; el.getBoundingClientRect(); el.style.transition = ""; }
}
function apply(animate = true) {
  if (!R.cv) return;
  const b = S.settings.mode === "balloon" && !R.edit && R.bi >= 0 ? R.boxes[R.bi] : null;
  if (b) R.free = null;
  const v = b ? contextView(b) : (R.free || fitView());
  R.view = v;
  pg.style.transform = `translate(${v.tx}px,${v.ty}px) scale(${v.s})`;
  veil.classList.toggle("on", !!b);
  if (b) showPop(b, v, animate); else hidePop();
  const bc = R.boxes.length;
  $("rPg").textContent = pageLabel() + (S.settings.mode === "balloon" && bc && R.bi >= 0 ? ` · Balão ${R.bi + 1}/${bc}` : "");
  scheduleAuto(false);
}
async function step(d) {
  if (!R.doc || R.edit || !$("fim").hidden) return;
  if (S.settings.mode === "balloon" && R.boxes.length && !R.free) {
    const nb = R.bi + d;
    if (nb >= -1 && nb < R.boxes.length) {
      R.bi = nb;
      if (d > 0 && nb >= 0) {
        S.stats.balloons++; if (A.auto) S.stats.autoBalloons++;
        saveStats(); if (S.stats.balloons % 20 === 0) checkAch();
      }
      apply(); return;
    }
  }
  let np = d > 0 ? (R.n2 || R.n) + 1 : R.n - 1;
  if (np > R.total) { showEnd(); return; }
  if (np < 1) { toast("Início Da Revista", 1200); return; }
  if (R.spread && d < 0 && np > 1 && !(await isWide(np)) && np - 1 >= 2 && !(await isWide(np - 1))) np--;
  await goPage(np, d < 0 ? "end" : "start", d, R.spread);
}
function showEnd() {
  stopAuto();
  if (popEl) { popEl.remove(); popEl = null; popKey = ""; }
  veil.classList.remove("on");
  const c = R.c;
  markPage(c, R.total, R.total);
  const nx = nextInSeries(c);
  $("fimT").textContent = c.title;
  $("fimS").textContent = nx ? "Edição Concluída! A Próxima Já Está Na Banca." : "Edição Concluída!";
  const b = $("fimNext");
  b.hidden = !nx;
  if (nx) {
    b.dataset.id = nx.id;
    b.innerHTML = (S.covers[nx.id] ? `<img alt="" src="${esc(S.covers[nx.id])}">` : `<span class="ph2"></span>`) + `<span><small>Próxima Edição</small>${esc(nx.title)}</span>`;
  }
  $("fim").hidden = false;
}
$("fimNext").onclick = () => { const id = $("fimNext").dataset.id; $("fim").hidden = true; openComic(id); };
$("fimLib").onclick = () => closeReader();
$("fimAgain").onclick = () => { $("fim").hidden = true; goPage(1, "start", 1); };
function syncButtons() {
  $("rEdit").hidden = !R.edit;
  $("rOpt").hidden = $("rPlay").hidden = R.edit;
  $("rPlay").textContent = S.settings.auto ? "❚❚ Pausar" : "▶ Auto";
  $("rPlay").classList.toggle("on", !!S.settings.auto);
  $("rHint").hidden = !R.edit;
  $("ed").hidden = !R.edit;
  $("rAI").hidden = !IN_CLAUDE;
  $("oHi").checked = S.settings.mode === "balloon";
  $("oAuto").checked = !!S.settings.auto;
  $("oSpd").value = S.settings.wpm;
  $("oDup").checked = !!S.settings.dup;
  $("oVib").checked = !!S.settings.vib;
  $("oSpdTxt").textContent = `${S.settings.wpm} Palavras Por Minuto`;
  [["sp1", 150], ["sp2", 220], ["sp3", 320]].forEach(([id, v]) => $(id).setAttribute("aria-pressed", S.settings.wpm === v));
}

/* ---------- leitura automática ---------- */
const wordCache = new Map();
// estima quantas palavras há num balão contando as letras (manchas escuras do tamanho de uma letra)
function wordsIn(b) {
  const key = R.c.id + ":" + R.n + ":" + [b.x, b.y, b.w, b.h].map(v => v.toFixed(3)).join(",");
  if (wordCache.has(key)) return wordCache.get(key);
  const cw = R.cv.width, ch = R.cv.height;
  const sx = Math.round(b.x * cw), sy = Math.round(b.y * ch), sw = Math.max(1, Math.round(b.w * cw)), sh = Math.max(1, Math.round(b.h * ch));
  const k = Math.min(1, 420 / sw), W = Math.max(4, Math.round(sw * k)), H = Math.max(4, Math.round(sh * k)), n = W * H;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(R.cv, sx, sy, sw, sh, 0, 0, W, H);
  const d = x.getImageData(0, 0, W, H).data, dk = new Uint8Array(n), seen = new Uint8Array(n), st = new Int32Array(n);
  for (let i = 0; i < n; i++) dk[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000 < 115 ? 1 : 0;
  let letters = 0;
  for (let p0 = 0; p0 < n; p0++) {
    if (!dk[p0] || seen[p0]) continue;
    let sp = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
    st[sp++] = p0; seen[p0] = 1;
    while (sp) {
      const q = st[--sp], xx = q % W, yy = (q / W) | 0;
      if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy;
      if (xx > 0 && dk[q - 1] && !seen[q - 1]) { seen[q - 1] = 1; st[sp++] = q - 1; }
      if (xx < W - 1 && dk[q + 1] && !seen[q + 1]) { seen[q + 1] = 1; st[sp++] = q + 1; }
      if (yy > 0 && dk[q - W] && !seen[q - W]) { seen[q - W] = 1; st[sp++] = q - W; }
      if (yy < H - 1 && dk[q + W] && !seen[q + W]) { seen[q + W] = 1; st[sp++] = q + W; }
    }
    const gh = y1 - y0 + 1, gw = x1 - x0 + 1;
    if (gh >= 4 && gh <= H * 0.45 && gw <= W * 0.25) letters++;
  }
  const words = Math.max(1, Math.round(letters / 5.5));
  wordCache.set(key, words);
  return words;
}
const A = { t: 0, key: "" };
function autoDuration() {
  const wpm = S.settings.wpm || 220, ms = w => w / wpm * 60000;
  const hi = S.settings.mode === "balloon" && R.boxes.length;
  if (hi && R.bi < 0) return 1300;                       // visão geral da página antes do 1º balão
  if (hi) return Math.max(1500, ms(wordsIn(R.boxes[R.bi])) + 900);
  const total = R.boxes.reduce((a, b) => a + wordsIn(b), 0) || 25;
  return Math.max(3000, ms(total) + 2500);                // página inteira: texto da página + tempo para ver a arte
}
function stopAuto() {
  clearTimeout(A.t); A.t = 0; A.key = "";
  const bar = $("abar"); bar.style.transition = "none"; bar.style.width = "0";
}
function scheduleAuto(force) {
  const key = R.c ? R.c.id + ":" + R.n + ":" + R.bi + ":" + S.settings.mode : "";
  if (!force && A.t && key === A.key) return;
  stopAuto();
  if (!S.settings.auto || !R.cv || R.edit || R.free || $("rd").hidden || $("rDlg").open || !$("fim").hidden || document.hidden) return;
  const dur = autoDuration();
  A.key = key;
  const bar = $("abar");
  bar.getBoundingClientRect();
  bar.style.transition = `width ${dur}ms linear`; bar.style.width = "100%";
  A.t = setTimeout(async () => {
    A.t = 0; A.key = "";
    A.auto = true;
    try { await step(1); } finally { A.auto = false; }
  }, dur);
}
document.addEventListener("visibilitychange", () => { if (document.hidden) stopAuto(); else if (R.cv) scheduleAuto(true); });

function drawEdit() {
  const cw = R.cv.width, ch = R.cv.height;
  $("ed").innerHTML = R.boxes.map((b, i) => `<div data-i="${i}" style="left:${b.x * cw}px;top:${b.y * ch}px;width:${b.w * cw}px;height:${b.h * ch}px"><span>${i + 1}</span></div>`).join("");
}
async function saveBoxes() {
  R.boxes = readingOrder(R.boxes, S.settings.dir === "rtl");
  await put("balloons", R.c.id + ":" + R.n, R.boxes);
}
function toPage(e) {
  const r = pg.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

/* gestos: toque, deslizar, pinça (zoom) e toque duplo */
let ptr = null, pinch = null, lastTap = 0, lastTapXY = null, tapT = 0;
const pts = new Map();
const local = e => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
function setView(v) {
  R.free = v; pg.style.transition = "none";
  pg.style.transform = `translate(${v.tx}px,${v.ty}px) scale(${v.s})`;
}
function clampView(v) {
  const vw = stage.clientWidth, vh = stage.clientHeight, cw = R.cv.width * v.s, ch = R.cv.height * v.s;
  const cl = (t, page, view) => page <= view ? (view - page) / 2 : Math.min(0, Math.max(view - page, t));
  return { s: v.s, tx: cl(v.tx, cw, vw), ty: cl(v.ty, ch, vh) };
}
function zoomAt(p, s) {
  const v0 = R.free || R.view || fitView();
  return clampView({ s, tx: p.x - (p.x - v0.tx) * (s / v0.s), ty: p.y - (p.y - v0.ty) * (s / v0.s) });
}
function leaveBalloon() {
  if (R.bi >= 0 || popEl) { R.bi = -1; hidePop(); veil.classList.remove("on"); $("rPg").textContent = pageLabel(); }
}
stage.addEventListener("pointerdown", e => {
  if (!R.cv || e.target.closest("#fim")) return;
  pts.set(e.pointerId, local(e));
  try { stage.setPointerCapture(e.pointerId); } catch {}
  if (pts.size === 2 && !R.edit) {
    const [a, b] = [...pts.values()];
    stopAuto(); leaveBalloon();
    pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v0: R.free || R.view || fitView() };
    ptr = null; return;
  }
  if (pts.size > 2) return;
  ptr = { x: e.clientX, y: e.clientY, t: Date.now(), p: toPage(e), draft: null, v0: R.free ? { ...R.free } : null };
});
stage.addEventListener("pointermove", e => {
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, local(e));
  if (pinch && pts.size >= 2) {
    const [a, b] = [...pts.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const fit = fitView().s, v0 = pinch.v0;
    const sc = Math.max(fit, Math.min(fit * 5, v0.s * d / pinch.d0));
    setView(clampView({ s: sc, tx: m.x - (pinch.m0.x - v0.tx) * (sc / v0.s), ty: m.y - (pinch.m0.y - v0.ty) * (sc / v0.s) }));
    return;
  }
  if (!ptr) return;
  if (!R.edit && ptr.v0) {
    const dx = e.clientX - ptr.x, dy = e.clientY - ptr.y;
    if (ptr.panned || Math.abs(dx) + Math.abs(dy) > 10) { ptr.panned = true; setView(clampView({ s: ptr.v0.s, tx: ptr.v0.tx + dx, ty: ptr.v0.ty + dy })); }
    return;
  }
  if (!R.edit) return;
  const p = toPage(e), a = ptr.p;
  if (Math.abs(e.clientX - ptr.x) + Math.abs(e.clientY - ptr.y) < 12) return;
  if (!ptr.draft) { ptr.draft = document.createElement("div"); ptr.draft.className = "draft"; $("ed").appendChild(ptr.draft); }
  const cw = R.cv.width, ch = R.cv.height;
  const x = Math.min(a.x, p.x), y = Math.min(a.y, p.y), w = Math.abs(p.x - a.x), h = Math.abs(p.y - a.y);
  Object.assign(ptr.draft.style, { left: x * cw + "px", top: y * ch + "px", width: w * cw + "px", height: h * ch + "px" });
  ptr.box = { x, y, w, h };
});
function endPinch() {
  pinch = null; pg.style.transition = "";
  if (R.free && R.free.s <= fitView().s * 1.04) { R.free = null; apply(false); }
  else scheduleAuto(true);
}
stage.addEventListener("pointerup", async e => {
  pts.delete(e.pointerId);
  if (pinch) { if (pts.size < 2) endPinch(); return; }
  if (!ptr) return;
  const dx = e.clientX - ptr.x, dy = e.clientY - ptr.y, p = ptr;
  ptr = null;
  if (p.panned) { pg.style.transition = ""; return; }
  if (R.edit) {
    if (p.draft) {
      if (p.box && p.box.w > 0.02 && p.box.h > 0.01) { R.boxes.push(p.box); await saveBoxes(); }
      drawEdit(); return;
    }
    const t = toPage(e);
    const i = R.boxes.findIndex(b => t.x >= b.x && t.x <= b.x + b.w && t.y >= b.y && t.y <= b.y + b.h);
    if (i >= 0) { R.boxes.splice(i, 1); await saveBoxes(); drawEdit(); }
    return;
  }
  const rtl = S.settings.dir === "rtl";
  if (!R.free && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { step((dx < 0) !== rtl ? 1 : -1); return; }
  const q = local(e), fx = q.x / stage.clientWidth;
  if (fx < 0.3) { R.free = null; step(rtl ? 1 : -1); return; }
  if (fx > 0.7) { R.free = null; step(rtl ? -1 : 1); return; }
  // centro: toque duplo aproxima/afasta; toque simples mostra/esconde as barras
  const now = Date.now();
  if (now - lastTap < 300 && lastTapXY && Math.hypot(q.x - lastTapXY.x, q.y - lastTapXY.y) < 40) {
    clearTimeout(tapT); lastTap = 0;
    stopAuto();
    if (R.free) { R.free = null; apply(false); }
    else { leaveBalloon(); pg.style.transition = ""; R.free = zoomAt(q, fitView().s * 2.5); pg.style.transform = `translate(${R.free.tx}px,${R.free.ty}px) scale(${R.free.s})`; }
    return;
  }
  lastTap = now; lastTapXY = q;
  clearTimeout(tapT);
  tapT = setTimeout(() => { R.ui = !R.ui; $("rd").classList.toggle("hide", !R.ui); setTimeout(() => apply(false), 260); }, 300);
});
stage.addEventListener("pointercancel", e => { pts.delete(e.pointerId); if (pinch && pts.size < 2) endPinch(); ptr = null; });
addEventListener("keydown", e => {
  if ($("rd").hidden) return;
  if (e.key === "ArrowRight" || e.key === " ") step(S.settings.dir === "rtl" ? -1 : 1);
  else if (e.key === "ArrowLeft") step(S.settings.dir === "rtl" ? 1 : -1);
  else if (e.key === "Escape") closeReader();
});
new ResizeObserver(() => { if (!R.cv || !R.c) return; if (spreadOn() !== !!R.spread) goPage(R.n, "start"); else if (!R.free) apply(false); }).observe(stage);

$("rBack").onclick = closeReader;
$("rPrev").onclick = () => step(-1);
$("rNext").onclick = () => step(1);
$("rRange").oninput = e => goPage(+e.target.value, "start");
$("rOpt").onclick = () => { syncButtons(); stopAuto(); $("rDlg").showModal(); };
$("rDlgOk").onclick = () => $("rDlg").close();
$("rDlg").addEventListener("close", () => { if (R.cv) scheduleAuto(true); });
$("rPlay").onclick = () => {
  S.settings.auto = !S.settings.auto; saveSettings(); syncButtons();
  if (S.settings.auto) { toast("Leitura Automática Ligada", 1000); scheduleAuto(true); } else stopAuto();
};
$("oHi").onchange = e => {
  S.settings.mode = e.target.checked ? "balloon" : "page";
  R.bi = -1; saveSettings(); syncButtons();
  if (spreadOn() !== !!R.spread) goPage(R.n, "start"); else apply();
};
$("oDup").onchange = e => { S.settings.dup = e.target.checked; saveSettings(); if (spreadOn() !== !!R.spread) goPage(R.n, "start"); };
$("oVib").onchange = e => { S.settings.vib = e.target.checked; saveSettings(); };
$("oAuto").onchange = e => { S.settings.auto = e.target.checked; saveSettings(); syncButtons(); };
$("oSpd").oninput = e => { S.settings.wpm = +e.target.value; saveSettings(); syncButtons(); };
[["sp1", 150], ["sp2", 220], ["sp3", 320]].forEach(([id, v]) => $(id).onclick = () => { S.settings.wpm = v; saveSettings(); syncButtons(); });
function setEdit(on) {
  R.edit = on; stopAuto();
  if (on) drawEdit(); else R.bi = -1;
  syncButtons(); apply();
}
$("oEdit").onclick = () => { $("rDlg").close(); setEdit(true); };
$("rEdit").onclick = () => setEdit(false);
$("rAI").onclick = async () => {
  if (!R.cv) return;
  $("rDlg").close();
  toast("Procurando Balões Com IA…");
  try {
    const b = await detectAI(R.cv);
    R.boxes = b; await put("balloons", R.c.id + ":" + R.n, b);
    R.bi = -1; apply(); if (R.edit) drawEdit();
    toast(b.length ? `${b.length} Balões Encontrados` : "Nenhum Balão Encontrado", 1500);
  } catch (e) {
    toast(e?.code === "rate_limited" ? "Limite De Uso Atingido. Tente Mais Tarde." : "A IA Não Respondeu Agora", 2200);
  }
};

/* ---------- ajustes ---------- */
function renderAcct() {
  $("gBox").hidden = $("fBox").hidden = !DRIVE_OK;
  $("eDrive").hidden = !DRIVE_OK;
  $("gState").textContent = G.token ? (S.settings.folderName ? `Conectado · Pasta: ${S.settings.folderName}` : "Conectado") : "Desconectado";
  $("gIn").hidden = !!G.token; $("gOut").hidden = !G.token;
  $("fPick").hidden = !(DRIVE_OK && CFG.GOOGLE_API_KEY);
  $("oAIw").hidden = !IN_CLAUDE;
  $("dL").setAttribute("aria-pressed", S.settings.dir === "ltr");
  $("dR").setAttribute("aria-pressed", S.settings.dir === "rtl");
  $("oCov").checked = S.settings.autoCovers;
  $("oAI").checked = S.settings.ai;
  if (!DRIVE_OK) $("emptyMsg").textContent = IN_CLAUDE
    ? "Esta é a versão de demonstração: adicione PDFs de quadrinhos do seu aparelho para testar a biblioteca e a leitura balão a balão."
    : "Adicione PDFs de quadrinhos do seu aparelho. Para ler direto do Google Drive, configure o login no arquivo config.js.";
}
$("bSet").onclick = () => { renderAcct(); $("dlg").showModal(); };
$("dOk").onclick = () => $("dlg").close();
$("gIn").onclick = $("eDrive").onclick = async () => {
  try { await getToken(true); renderAcct(); if (!S.settings.folderId) { renderAcct(); $("dlg").open || $("dlg").showModal(); } else listDrive(); }
  catch (e) { status("Login Cancelado"); }
};
$("gOut").onclick = () => {
  try { if (G.token) google.accounts.oauth2.revoke(G.token, () => {}); } catch {}
  G.token = null; put("kv", "gSigned", false);
  S.drive = []; put("kv", "driveList", []);
  renderAcct(); render();
};
$("fPick").onclick = () => pickFolder().catch(e => status("Não Consegui Abrir O Seletor: " + e.message));
$("fSave").onclick = () => {
  const id = folderIdFrom($("fUrl").value);
  if (!id) { $("fUrl").focus(); status("Link De Pasta Inválido"); return; }
  setFolder(id, "");
};
$("dL").onclick = () => { S.settings.dir = "ltr"; saveSettings(); renderAcct(); };
$("dR").onclick = () => { S.settings.dir = "rtl"; saveSettings(); renderAcct(); };
$("oCov").onchange = e => { S.settings.autoCovers = e.target.checked; saveSettings(); if (e.target.checked) coverQueue(); };
$("oAI").onchange = e => { S.settings.ai = e.target.checked; saveSettings(); };
$("cClr").onclick = async () => {
  const keep = new Set(S.local.map(c => c.id));
  const idx = (await get("kv", "lru")) || [];
  for (const x of idx) if (!keep.has(x.id)) await del("blobs", x.id);
  await put("kv", "lru", idx.filter(x => keep.has(x.id)));
  docCache.clear();
  status("Cache Do Drive Limpo. Revistas Do Aparelho Foram Mantidas.");
};

/* ---------- biblioteca: eventos ---------- */
$("bAdd").onclick = $("eAdd").onclick = () => $("file").click();
$("file").onchange = e => { addLocal([...e.target.files]); e.target.value = ""; };
$("q").oninput = e => { S.q = e.target.value; render(); };
$("chips").onclick = e => { const b = e.target.closest(".chip"); if (b) { S.filter = b.dataset.s; render(); } };
$("main").onclick = e => { const b = e.target.closest(".card"); if (!b) return; if (b.dataset.act === "read") openComic(b.dataset.id); else openDetail(b.dataset.id); };

/* ---------- início ---------- */
(async () => {
  Object.assign(S.settings, (await get("kv", "settings")) || {});
  S.local = (await get("kv", "localList")) || [];
  S.drive = DRIVE_OK ? ((await get("kv", "driveList")) || []) : [];
  S.progress = (await get("kv", "progress")) || {};
  S.favs = (await get("kv", "favs")) || {};
  Object.assign(S.stats, (await get("kv", "stats")) || {});
  checkAch.last = level().n;
  for (const c of allComics()) { const u = await get("covers", c.id); if (u) S.covers[c.id] = u; }
  if (!pdfjs) status("Não Consegui Carregar O Leitor De PDF. Verifique A Internet.");
  renderAcct(); syncButtons(); render();
  coverQueue();
  if (DRIVE_OK && (await get("kv", "gSigned")) && S.settings.folderId) {
    getToken(false).then(() => { renderAcct(); return listDrive(); }).catch(() => status("Entre Com Google Para Atualizar A Pasta"));
  }
  setTimeout(() => $("splash").remove(), 1800);
  if (!IN_CLAUDE && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();

window.__gibiteca = { detectBalloons, readingOrder, seriesFromName, R, S, spreadOn };
}
