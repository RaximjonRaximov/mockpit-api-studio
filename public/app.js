/* Mockpit studio — endpoint/resource editor, request runner and live inspector. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const keys = () => JSON.parse(localStorage.getItem('mockpit-keys') || '{}');
const saveKey = (slug, key, name) => { const k = keys(); k[slug] = { key, name }; localStorage.setItem('mockpit-keys', JSON.stringify(k)); };
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2400); }
async function api(url, { method = 'GET', body } = {}) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(S.slug && keys()[S.slug] ? { 'x-edit-key': keys()[S.slug].key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.details ? d.details.join('; ') : d.error || r.statusText);
  return d;
}
const S = { slug: null, ws: null, sel: null, logs: [], es: null };
const base = () => `${location.origin}/m/${S.slug}`;
const HELPERS = ['{{name}}', '{{email}}', '{{uuid}}', '{{int 1 100}}', '{{float 0 5 2}}', '{{bool}}', '{{pick a|b|c}}', '{{city}}', '{{company}}', '{{lorem 8}}', '{{date}}', '{{now}}', '{{seq}}', '{{index}}', '{{params.id}}', '{{query.page 1}}', '{{body.name}}', '{{#repeat 5}}…{{/repeat}}'];

// ---------- routing ----------
async function route() {
  const slug = location.hash.slice(1);
  if (S.es) { S.es.close(); S.es = null; }
  if (!slug) return showLanding();
  S.slug = slug;
  try { S.ws = await api(`/api/workspaces/${slug}`); } catch (e) { toast('Workspace not found'); location.hash = ''; return; }
  $('#landing').classList.add('hidden'); $('#studio').classList.remove('hidden');
  document.body.classList.toggle('readonly', !S.ws.canEdit); $('#ro-pill').classList.toggle('hidden', S.ws.canEdit);
  $('#ws-name').value = S.ws.name; $('#ws-name').readOnly = !S.ws.canEdit;
  $('#base-url').textContent = base();
  $('#openapi').href = `/api/workspaces/${slug}/openapi.json`; $('#export').href = `/api/workspaces/${slug}/export`;
  document.title = `${S.ws.name} · Mockpit`;
  S.sel = S.ws.endpoints[0] ? { type: 'ep', id: S.ws.endpoints[0].id } : null;
  renderSide(); renderEditor(); updateSnippet();
  S.logs = await api(`/api/workspaces/${slug}/logs`); renderLogs();
  S.es = new EventSource(`/api/workspaces/${slug}/logs/stream`);
  S.es.addEventListener('request', e => { S.logs.unshift(JSON.parse(e.data)); S.logs.length = Math.min(S.logs.length, 200); renderLogs(); bumpHits(JSON.parse(e.data)); });
}
function showLanding() {
  $('#studio').classList.add('hidden'); $('#landing').classList.remove('hidden'); document.title = 'Mockpit — mock REST APIs in seconds';
  const k = keys();
  $('#recent').innerHTML = Object.keys(k).length ? '<span class="muted small">Your workspaces: </span>' + Object.entries(k).map(([s, v]) => `<a href="#${esc(s)}">${esc(v.name || s)}</a>`).join('') : '';
}
function bumpHits(entry) {
  const ep = S.ws.endpoints.find(e => entry.matched && entry.matched.startsWith(`${e.method} ${e.path}`));
  if (ep) { ep.hits = (ep.hits || 0) + 1; renderSide(); }
}

// ---------- sidebar ----------
function renderSide() {
  $('#ep-list').innerHTML = S.ws.endpoints.map(e => `<div class="item ${S.sel?.id === e.id ? 'on' : ''} ${e.enabled ? '' : 'off'}" data-ep="${e.id}"><span class="m ${e.method}">${e.method}</span><span class="p">${esc(e.path)}</span><span class="h">${e.hits || 0}</span></div>`).join('') || '<p class="muted small">No endpoints yet</p>';
  $('#res-list').innerHTML = S.ws.resources.map(r => `<div class="item ${S.sel?.id === 'res:' + r.name ? 'on' : ''}" data-res="${esc(r.name)}"><span class="m RES">CRUD</span><span class="p">/${esc(r.name)}</span><span class="h">${r.count}</span></div>`).join('') || '<p class="muted small">No resources yet</p>';
}
$('#ep-list').onclick = e => { const it = e.target.closest('[data-ep]'); if (!it) return; S.sel = { type: 'ep', id: it.dataset.ep }; renderSide(); renderEditor(); };
$('#res-list').onclick = e => { const it = e.target.closest('[data-res]'); if (!it) return; S.sel = { type: 'res', id: 'res:' + it.dataset.res, name: it.dataset.res }; renderSide(); renderEditor(); };
$('#add-ep').onclick = () => { S.sel = { type: 'new' }; renderSide(); renderEditor(); };
$('#add-res').onclick = () => { S.sel = { type: 'newres' }; renderSide(); renderEditor(); };

// ---------- editor ----------
function renderEditor() {
  const el = $('#editor');
  if (!S.sel) { el.innerHTML = '<div class="empty">Select an endpoint or resource</div>'; return; }
  if (S.sel.type === 'res' || S.sel.type === 'newres') return renderResEditor(el);
  const isNew = S.sel.type === 'new';
  const e = isNew ? { method: 'GET', path: '/hello', status: 200, delayMs: 0, errorRate: 0, errorStatus: 500, contentType: 'application/json', headers: {}, description: '', enabled: true, body: '{ "message": "Hello {{name}}!", "id": "{{uuid}}" }' } : S.ws.endpoints.find(x => x.id === S.sel.id);
  if (!e) { S.sel = null; return renderEditor(); }
  const ro = !S.ws.canEdit ? 'disabled' : '';
  el.innerHTML = `
    <h2>${isNew ? 'New endpoint' : `<span class="m ${e.method}">${e.method}</span> <span class="mono">${esc(e.path)}</span>`}</h2>
    <div class="f">
      <div class="g2"><div><label>Method</label><select id="e-method" ${ro}>${['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'ANY'].map(m => `<option ${m === e.method ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
        <div><label>Path <span class="muted">(:param, trailing *)</span></label><input id="e-path" class="mono" value="${esc(e.path)}" ${ro} /></div></div>
      <div><label>Description</label><input id="e-desc" value="${esc(e.description)}" maxlength="200" ${ro} /></div>
      <div class="g4">
        <div><label>Status</label><input id="e-status" type="number" min="100" max="599" value="${e.status}" ${ro} /></div>
        <div><label>Content-Type</label><select id="e-ct" ${ro}>${['application/json', 'text/plain', 'text/html', 'application/xml', 'text/csv'].map(c => `<option ${c === e.contentType ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
        <div><label>Error status</label><input id="e-estatus" type="number" min="400" max="599" value="${e.errorStatus}" ${ro} /></div>
        <div><label>Enabled</label><select id="e-enabled" ${ro}><option value="1" ${e.enabled ? 'selected' : ''}>Yes</option><option value="0" ${e.enabled ? '' : 'selected'}>No</option></select></div>
      </div>
      <div class="g2" style="grid-template-columns:1fr 1fr">
        <div><label>Delay 🐢</label><div class="range"><input type="range" id="e-delay" min="0" max="5000" step="50" value="${e.delayMs}" ${ro} /><span id="e-delay-v">${e.delayMs} ms</span></div></div>
        <div><label>Failure rate 💥</label><div class="range"><input type="range" id="e-err" min="0" max="100" step="5" value="${Math.round(e.errorRate * 100)}" ${ro} /><span id="e-err-v">${Math.round(e.errorRate * 100)}%</span></div></div>
      </div>
      <div><label>Response headers <span class="muted">(one "Name: value" per line)</span></label><textarea id="e-headers" class="mono" rows="2" ${ro}>${esc(Object.entries(e.headers).map(([k, v]) => `${k}: ${v}`).join('\n'))}</textarea></div>
      <div><label>Response body template</label><div class="chips edit-only" id="chips">${HELPERS.map(h => `<button type="button">${esc(h)}</button>`).join('')}</div></div>
      <textarea id="e-body" class="mono tpl" spellcheck="false" ${ro}>${esc(e.body)}</textarea>
      <div class="prev-h"><span class="muted">Live preview (sample request: <code>params.id = 42</code>)</span><span id="prev-state"></span></div>
      <pre class="code" id="preview"></pre>
      <div class="actions edit-only"><button class="btn primary" id="e-save">${isNew ? 'Create endpoint' : 'Save changes'}</button>${isNew ? '' : '<button class="btn" id="e-try">▶ Try</button><button class="btn" id="e-dup">Duplicate</button><div class="spacer"></div><button class="btn danger" id="e-del">Delete</button>'}</div>
      ${!S.ws.canEdit ? '<button class="btn" id="e-try">▶ Try</button>' : ''}
    </div>`;
  $('#e-delay').oninput = ev => $('#e-delay-v').textContent = ev.target.value + ' ms';
  $('#e-err').oninput = ev => $('#e-err-v').textContent = ev.target.value + '%';
  $('#e-body').oninput = previewSoon;
  $('#e-body').onkeydown = ev => { if (ev.key === 'Tab') { ev.preventDefault(); document.execCommand('insertText', false, '  '); } };
  $('#chips').onclick = ev => { if (ev.target.tagName !== 'BUTTON') return; const ta = $('#e-body'); ta.focus(); document.execCommand('insertText', false, ev.target.textContent.replace('…', '')); previewSoon(); };
  if ($('#e-save')) $('#e-save').onclick = () => saveEndpoint(isNew ? null : e.id);
  if ($('#e-del')) $('#e-del').onclick = () => deleteEndpoint(e.id);
  if ($('#e-dup')) $('#e-dup').onclick = () => { S.sel = { type: 'new' }; renderEditor(); $('#e-method').value = e.method; $('#e-path').value = e.path + '-copy'; $('#e-body').value = e.body; $('#e-status').value = e.status; previewSoon(); };
  if ($('#e-try')) $('#e-try').onclick = () => tryEndpoint(e);
  previewSoon();
}
function formValues() {
  const headers = {};
  for (const line of $('#e-headers').value.split('\n')) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { method: $('#e-method').value, path: $('#e-path').value.trim(), description: $('#e-desc').value, status: +$('#e-status').value, errorStatus: +$('#e-estatus').value, contentType: $('#e-ct').value, enabled: $('#e-enabled').value === '1', delayMs: +$('#e-delay').value, errorRate: +$('#e-err').value / 100, headers, body: $('#e-body').value };
}
let prevT;
function previewSoon() { clearTimeout(prevT); prevT = setTimeout(preview, 250); }
async function preview() {
  const ta = $('#e-body'); if (!ta) return;
  try {
    const r = await api('/api/preview', { method: 'POST', body: { template: ta.value, context: { params: { id: '42' }, query: { page: '2' }, body: { name: 'Aziz', username: 'aziz' } } } });
    let out = r.output; if (r.validJson) out = JSON.stringify(JSON.parse(out), null, 2);
    $('#preview').textContent = out;
    const json = $('#e-ct').value === 'application/json';
    $('#prev-state').innerHTML = json ? (r.validJson ? `<span class="ok">✓ valid JSON · ${r.bytes} B</span>` : '<span class="bad">⚠ not valid JSON — check commas and quotes</span>') : `<span class="muted">${r.bytes} B</span>`;
  } catch (e) { $('#preview').textContent = ''; $('#prev-state').innerHTML = `<span class="bad">✗ ${esc(e.message)}</span>`; }
}
async function saveEndpoint(id) {
  try {
    const v = formValues();
    const r = id ? await api(`/api/workspaces/${S.slug}/endpoints/${id}`, { method: 'PUT', body: v }) : await api(`/api/workspaces/${S.slug}/endpoints`, { method: 'POST', body: v });
    if (id) S.ws.endpoints = S.ws.endpoints.map(x => x.id === id ? r : x); else S.ws.endpoints.push(r);
    S.sel = { type: 'ep', id: r.id }; renderSide(); renderEditor(); toast(id ? 'Saved' : 'Endpoint created');
  } catch (e) { toast('⚠ ' + e.message); }
}
async function deleteEndpoint(id) {
  if (!confirm('Delete this endpoint?')) return;
  try { await api(`/api/workspaces/${S.slug}/endpoints/${id}`, { method: 'DELETE' }); S.ws.endpoints = S.ws.endpoints.filter(x => x.id !== id); S.sel = null; renderSide(); renderEditor(); toast('Deleted'); } catch (e) { toast('⚠ ' + e.message); }
}
function tryEndpoint(e) {
  $('#try-method').value = e.method === 'ANY' ? 'GET' : e.method;
  $('#try-path').value = e.path.replace(/:([A-Za-z0-9_]+)/g, (_, n) => n === 'id' ? '1' : n).replace(/\*$/, 'any/thing');
  if (['POST', 'PUT', 'PATCH'].includes(e.method) && !$('#try-body').value) $('#try-body').value = '{"username":"aziz"}';
  switchTab('try'); send();
}

function renderResEditor(el) {
  const isNew = S.sel.type === 'newres';
  const r = isNew ? { name: '', seed: '[{{#repeat 10}}{ "name": "{{name}}", "email": "{{email}}", "role": "{{pick admin|editor|viewer}}" }{{/repeat}}]' } : S.ws.resources.find(x => x.name === S.sel.name);
  if (!r) { S.sel = null; return renderEditor(); }
  el.innerHTML = `
    <h2>${isNew ? 'New CRUD resource' : `<span class="m RES">CRUD</span> <span class="mono">/${esc(r.name)}</span> <span class="muted small">${r.count} items</span>`}</h2>
    <div class="f">
      ${isNew ? '<div><label>Name (becomes the URL path)</label><input id="r-name" class="mono" placeholder="products" /></div>' : ''}
      <div><label>Seed template <span class="muted">(must render a JSON array; ids are added automatically)</span></label><textarea id="r-seed" class="mono tpl" ${isNew ? '' : 'readonly'}>${esc(r.seed)}</textarea></div>
      ${isNew ? '' : `<div><label>Sample items</label><pre class="code">${esc(JSON.stringify(r.sample, null, 2))}</pre></div>
      <div><label>Routes</label><pre class="code">GET    /${r.name}?q=&amp;_sort=&amp;_order=desc&amp;_page=1&amp;_limit=10&amp;field=value
GET    /${r.name}/:id
POST   /${r.name}
PUT    /${r.name}/:id
PATCH  /${r.name}/:id
DELETE /${r.name}/:id</pre></div>`}
      <div class="actions edit-only">${isNew ? '<button class="btn primary" id="r-create">Create resource</button>' : '<button class="btn" id="r-reset">↺ Reset to seed</button><button class="btn" id="r-try">▶ Try</button><div class="spacer"></div><button class="btn danger" id="r-del">Delete</button>'}</div>
    </div>`;
  if (isNew) $('#r-create').onclick = async () => {
    try { const res = await api(`/api/workspaces/${S.slug}/resources`, { method: 'POST', body: { name: $('#r-name').value.trim(), seed: $('#r-seed').value } }); S.ws.resources.push({ ...res, seed: $('#r-seed').value }); S.sel = { type: 'res', id: 'res:' + res.name, name: res.name }; renderSide(); renderEditor(); toast('Resource created'); }
    catch (e) { toast('⚠ ' + e.message); }
  };
  else {
    $('#r-reset').onclick = async () => { try { const x = await api(`/api/workspaces/${S.slug}/resources/${r.name}/reset`, { method: 'POST' }); await refresh(); toast(`Reset — ${x.count} items`); } catch (e) { toast('⚠ ' + e.message); } };
    $('#r-del').onclick = async () => { if (!confirm(`Delete /${r.name}?`)) return; try { await api(`/api/workspaces/${S.slug}/resources/${r.name}`, { method: 'DELETE' }); S.ws.resources = S.ws.resources.filter(x => x.name !== r.name); S.sel = null; renderSide(); renderEditor(); } catch (e) { toast('⚠ ' + e.message); } };
    $('#r-try').onclick = () => { $('#try-method').value = 'GET'; $('#try-path').value = `/${r.name}?_limit=3`; switchTab('try'); send(); };
  }
}
async function refresh() { const sel = S.sel; S.ws = await api(`/api/workspaces/${S.slug}`); S.sel = sel; renderSide(); renderEditor(); }

// ---------- try it ----------
async function send() {
  const method = $('#try-method').value, p = $('#try-path').value.trim() || '/';
  const opts = { method, headers: {} };
  if (!['GET', 'DELETE'].includes(method) && $('#try-body').value.trim()) { opts.body = $('#try-body').value; opts.headers['Content-Type'] = 'application/json'; }
  $('#try-meta').innerHTML = '<span class="muted">sending…</span>';
  const t0 = performance.now();
  try {
    const r = await fetch(base() + (p.startsWith('/') ? p : '/' + p), opts), text = await r.text(), ms = Math.round(performance.now() - t0);
    let out = text; try { out = JSON.stringify(JSON.parse(text), null, 2); } catch (_) {}
    $('#try-meta').innerHTML = `<span class="st s${String(r.status)[0]}">${r.status} ${esc(r.statusText)}</span><span class="muted">${ms} ms</span><span class="muted">${new Blob([text]).size} B</span><span class="muted">match: ${esc(r.headers.get('x-mockpit-match'))}</span>${r.headers.get('x-total-count') ? `<span class="muted">total: ${r.headers.get('x-total-count')}</span>` : ''}`;
    $('#try-out').textContent = out || '(empty body)';
  } catch (e) { $('#try-meta').innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
  updateSnippet();
}
function updateSnippet() {
  const p = $('#try-path').value || '/users', m = $('#try-method').value;
  $('#snippet').textContent = `// fetch\nconst res = await fetch('${base()}${p}'${m !== 'GET' ? `, {\n  method: '${m}',\n  headers: { 'Content-Type': 'application/json' },\n  body: JSON.stringify(${$('#try-body').value.trim() || '{}'})\n}` : ''});\nconst data = await res.json();\n\n# curl\ncurl -X ${m} '${base()}${p}'${m !== 'GET' && $('#try-body').value.trim() ? ` \\\n  -H 'Content-Type: application/json' -d '${$('#try-body').value.trim()}'` : ''}`;
}
$('#try-send').onclick = send;
$('#try-path').onkeydown = e => { if (e.key === 'Enter') send(); };
$('#try-path').oninput = $('#try-method').onchange = updateSnippet;

// ---------- live log ----------
function renderLogs() {
  $('#log-count').textContent = S.logs.length;
  $('#log').innerHTML = S.logs.map((l, k) => `<div class="log-row" data-k="${k}"><div class="l1"><span class="m ${l.method in { GET: 1, POST: 1, PUT: 1, PATCH: 1, DELETE: 1 } ? l.method : 'ANY'}">${l.method}</span><span class="p">${esc(l.path)}${Object.keys(l.query || {}).length ? '?' + esc(new URLSearchParams(l.query)) : ''}</span><span class="st s${String(l.status)[0]}">${l.status}</span></div><div class="l2">${new Date(l.at).toLocaleTimeString()} · ${l.ms} ms · ${esc(l.matched || 'no match')}</div></div>`).join('') || '<p class="muted small">No requests yet. Send one from "Try it" or from your app.</p>';
}
$('#log').onclick = e => {
  const row = e.target.closest('.log-row'); if (!row) return;
  const ex = row.querySelector('pre'); if (ex) return ex.remove();
  const l = S.logs[row.dataset.k], pre = document.createElement('pre'); pre.className = 'code';
  pre.textContent = `${l.reqBody ? `→ request body\n${l.reqBody}\n\n` : ''}← response\n${l.resBody}`; row.appendChild(pre);
};
$('#clear-log').onclick = async () => { try { await api(`/api/workspaces/${S.slug}/logs`, { method: 'DELETE' }); S.logs = []; renderLogs(); } catch (e) { toast('⚠ ' + e.message); } };
function switchTab(t) { document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t)); $('#tab-try').classList.toggle('hidden', t !== 'try'); $('#tab-log').classList.toggle('hidden', t !== 'log'); }
document.querySelector('.tabs').onclick = e => { const b = e.target.closest('button'); if (b) switchTab(b.dataset.tab); };

// ---------- workspace ----------
$('#create').onclick = async () => {
  try { const ws = await api('/api/workspaces', { method: 'POST', body: { name: $('#new-name').value || 'My API' } }); saveKey(ws.slug, ws.editKey, ws.name); location.hash = ws.slug; toast('Workspace ready — try GET /users'); }
  catch (e) { toast('⚠ ' + e.message); }
};
$('#new-name').onkeydown = e => { if (e.key === 'Enter') $('#create').click(); };
$('#import-file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try { const ws = await api('/api/workspaces/import', { method: 'POST', body: JSON.parse(await f.text()) }); saveKey(ws.slug, ws.editKey, ws.name); location.hash = ws.slug; toast('Imported'); }
  catch (err) { toast('⚠ ' + err.message); }
  e.target.value = '';
};
$('#ws-name').onchange = async e => { try { await api(`/api/workspaces/${S.slug}`, { method: 'PATCH', body: { name: e.target.value } }); saveKey(S.slug, keys()[S.slug].key, e.target.value); toast('Renamed'); } catch (err) { toast('⚠ ' + err.message); } };
$('#copy-base').onclick = () => navigator.clipboard.writeText(base()).then(() => toast('Base URL copied'));
$('#share').onclick = () => navigator.clipboard.writeText(`${location.origin}/#${S.slug}`).then(() => toast('Read-only link copied'));
$('#del-ws').onclick = async () => {
  if (!confirm('Delete this workspace and all its endpoints?')) return;
  try { await api(`/api/workspaces/${S.slug}`, { method: 'DELETE' }); const k = keys(); delete k[S.slug]; localStorage.setItem('mockpit-keys', JSON.stringify(k)); location.hash = ''; } catch (e) { toast('⚠ ' + e.message); }
};
window.addEventListener('hashchange', route);
route();
