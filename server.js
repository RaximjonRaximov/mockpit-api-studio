const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { render } = require('./src/template');
const { compile, normalize, specificity, validPattern } = require('./src/router');
const { toOpenAPI } = require('./src/openapi');
const { createStore } = require('./src/store');

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'ANY'];
const LIMITS = { endpoints: 100, resources: 20, items: 1000, logs: 200, body: 200_000 };
const clip = (s, n = 2000) => { s = typeof s === 'string' ? s : JSON.stringify(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const SAMPLE_ENDPOINTS = [
  { method: 'GET', path: '/users', description: 'Paginated user list', body: '{\n  "page": {{query.page 1}},\n  "data": [{{#repeat 5}}\n    { "id": {{seq}}, "name": "{{name}}", "email": "{{email}}", "city": "{{city}}", "active": {{bool}} }{{/repeat}}\n  ]\n}' },
  { method: 'GET', path: '/users/:id', description: 'Single user by id', body: '{ "id": {{params.id}}, "name": "{{name}}", "company": "{{company}}", "joined": "{{date}}" }' },
  { method: 'POST', path: '/login', description: 'Fake auth — echoes the username', status: 200, delayMs: 400, body: '{ "token": "{{uuid}}", "user": "{{body.username guest}}", "expiresAt": "{{now}}" }' },
  { method: 'GET', path: '/flaky', description: 'Fails 30% of the time — test your retry logic', errorRate: 0.3, errorStatus: 503, body: '{ "ok": true, "served": "{{now}}" }' },
];
const SAMPLE_RESOURCE = { name: 'todos', seed: '[{{#repeat 6}}{ "title": "{{lorem 4}}", "done": {{bool}}, "priority": "{{pick low|medium|high}}" }{{/repeat}}]' };

function createApp({ dataFile } = {}) {
  const store = createStore(dataFile, { workspaces: {} });
  const db = store.data;
  const logs = new Map(), streams = new Map(); // in-memory request logs + SSE subscribers per workspace
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  // ---------- helpers ----------
  function normEndpoint(b, prev = {}) {
    const e = { ...prev };
    const method = String(b.method ?? prev.method ?? 'GET').toUpperCase();
    if (!METHODS.includes(method)) return { error: `method must be one of ${METHODS.join(', ')}` };
    const p = b.path ?? prev.path;
    if (!validPattern(p)) return { error: 'path must start with / and contain only URL-safe characters, :params and a trailing *' };
    const status = Number(b.status ?? prev.status ?? 200), errorStatus = Number(b.errorStatus ?? prev.errorStatus ?? 500);
    if (!Number.isInteger(status) || status < 100 || status > 599 || !Number.isInteger(errorStatus) || errorStatus < 400 || errorStatus > 599) return { error: 'status must be 100-599 and errorStatus 400-599' };
    const delayMs = Number(b.delayMs ?? prev.delayMs ?? 0), errorRate = Number(b.errorRate ?? prev.errorRate ?? 0);
    if (!(delayMs >= 0 && delayMs <= 10000)) return { error: 'delayMs must be 0-10000' };
    if (!(errorRate >= 0 && errorRate <= 1)) return { error: 'errorRate must be 0-1' };
    const body = String(b.body ?? prev.body ?? '');
    if (body.length > LIMITS.body) return { error: 'body template too large' };
    try { render(body, {}, { seed: 1 }); } catch (err) { return { error: 'template error: ' + err.message }; }
    const headers = b.headers ?? prev.headers ?? {};
    if (typeof headers !== 'object' || Array.isArray(headers) || Object.entries(headers).some(([k, v]) => !/^[A-Za-z0-9-]{1,64}$/.test(k) || typeof v !== 'string' || /[\r\n]/.test(v))) return { error: 'headers must be an object of simple string values' };
    Object.assign(e, { method, path: normalize(p) + (p.endsWith('/*') ? '' : ''), status, errorStatus, delayMs, errorRate, body, headers,
      contentType: String(b.contentType ?? prev.contentType ?? 'application/json').slice(0, 100), description: String(b.description ?? prev.description ?? '').slice(0, 200), enabled: b.enabled ?? prev.enabled ?? true });
    return e;
  }
  function seedResource(r) {
    let arr = [];
    if (r.seed) { arr = JSON.parse(render(r.seed)); if (!Array.isArray(arr)) throw new Error('seed must render a JSON array'); }
    r.items = arr.slice(0, LIMITS.items).map((it, k) => ({ id: k + 1, ...(typeof it === 'object' && it ? it : { value: it }) }));
    r.nextId = r.items.length + 1;
  }
  function newWorkspace(name, { sample = true } = {}) {
    const base = String(name || 'my-api').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'api';
    const slug = `${base}-${crypto.randomBytes(3).toString('hex')}`;
    const ws = { slug, name: String(name || 'My API').slice(0, 60), editKey: crypto.randomBytes(16).toString('hex'), createdAt: Date.now(), endpoints: [], resources: {} };
    if (sample) {
      for (const s of SAMPLE_ENDPOINTS) ws.endpoints.push({ id: crypto.randomBytes(4).toString('hex'), hits: 0, ...normEndpoint(s) });
      const r = { name: SAMPLE_RESOURCE.name, seed: SAMPLE_RESOURCE.seed }; seedResource(r); ws.resources[r.name] = r;
    }
    db.workspaces[slug] = ws; store.save();
    return ws;
  }
  const publicWs = ws => ({ slug: ws.slug, name: ws.name, createdAt: ws.createdAt, endpoints: ws.endpoints, resources: Object.values(ws.resources).map(r => ({ name: r.name, seed: r.seed, count: r.items.length, sample: r.items.slice(0, 3) })) });
  const load = (req, res) => { const ws = db.workspaces[req.params.slug]; if (!ws) res.status(404).json({ error: 'workspace not found' }); return ws; };
  const editable = (req, res) => { const ws = load(req, res); if (!ws) return null; if (!safeEq(req.get('x-edit-key'), ws.editKey)) { res.status(403).json({ error: 'edit key required' }); return null; } return ws; };
  function pushLog(slug, entry) {
    const list = logs.get(slug) || []; list.unshift(entry); if (list.length > LIMITS.logs) list.length = LIMITS.logs; logs.set(slug, list);
    for (const res of streams.get(slug) || []) res.write(`event: request\ndata: ${JSON.stringify(entry)}\n\n`);
  }

  // ---------- management API ----------
  app.get('/api/health', (req, res) => res.json({ status: 'ok', service: 'mockpit-api-studio', workspaces: Object.keys(db.workspaces).length }));

  app.post('/api/workspaces', (req, res) => {
    const ws = newWorkspace(req.body?.name, { sample: req.body?.sample !== false });
    res.status(201).json({ ...publicWs(ws), editKey: ws.editKey });
  });
  app.get('/api/workspaces/:slug', (req, res) => { const ws = load(req, res); if (ws) res.json({ ...publicWs(ws), canEdit: safeEq(req.get('x-edit-key'), ws.editKey) }); });
  app.patch('/api/workspaces/:slug', (req, res) => { const ws = editable(req, res); if (!ws) return; if (req.body?.name) ws.name = String(req.body.name).slice(0, 60); store.save(); res.json(publicWs(ws)); });
  app.delete('/api/workspaces/:slug', (req, res) => { const ws = editable(req, res); if (!ws) return; delete db.workspaces[ws.slug]; logs.delete(ws.slug); store.save(); res.json({ ok: true }); });

  app.post('/api/workspaces/:slug/endpoints', (req, res) => {
    const ws = editable(req, res); if (!ws) return;
    if (ws.endpoints.length >= LIMITS.endpoints) return res.status(409).json({ error: 'endpoint limit reached' });
    const e = normEndpoint(req.body || {}); if (e.error) return res.status(400).json(e);
    if (ws.endpoints.some(x => x.method === e.method && x.path === e.path)) return res.status(409).json({ error: `${e.method} ${e.path} already exists` });
    const ep = { id: crypto.randomBytes(4).toString('hex'), hits: 0, ...e }; ws.endpoints.push(ep); store.save();
    res.status(201).json(ep);
  });
  app.put('/api/workspaces/:slug/endpoints/:id', (req, res) => {
    const ws = editable(req, res); if (!ws) return;
    const i = ws.endpoints.findIndex(x => x.id === req.params.id); if (i < 0) return res.status(404).json({ error: 'endpoint not found' });
    const e = normEndpoint(req.body || {}, ws.endpoints[i]); if (e.error) return res.status(400).json(e);
    if (ws.endpoints.some((x, k) => k !== i && x.method === e.method && x.path === e.path)) return res.status(409).json({ error: `${e.method} ${e.path} already exists` });
    ws.endpoints[i] = e; store.save(); res.json(e);
  });
  app.delete('/api/workspaces/:slug/endpoints/:id', (req, res) => {
    const ws = editable(req, res); if (!ws) return;
    const n = ws.endpoints.length; ws.endpoints = ws.endpoints.filter(x => x.id !== req.params.id);
    if (n === ws.endpoints.length) return res.status(404).json({ error: 'endpoint not found' });
    store.save(); res.json({ ok: true });
  });

  app.post('/api/workspaces/:slug/resources', (req, res) => {
    const ws = editable(req, res); if (!ws) return;
    const name = String(req.body?.name || '').toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(name)) return res.status(400).json({ error: 'name must be lowercase letters, digits or dashes' });
    if (ws.resources[name]) return res.status(409).json({ error: 'resource exists' });
    if (Object.keys(ws.resources).length >= LIMITS.resources) return res.status(409).json({ error: 'resource limit reached' });
    const r = { name, seed: String(req.body?.seed || '') };
    try { seedResource(r); } catch (e) { return res.status(400).json({ error: 'seed error: ' + e.message }); }
    ws.resources[name] = r; store.save(); res.status(201).json({ name, count: r.items.length, sample: r.items.slice(0, 3) });
  });
  app.post('/api/workspaces/:slug/resources/:name/reset', (req, res) => {
    const ws = editable(req, res); if (!ws) return;
    const r = ws.resources[req.params.name]; if (!r) return res.status(404).json({ error: 'resource not found' });
    try { seedResource(r); } catch (e) { return res.status(400).json({ error: e.message }); }
    store.save(); res.json({ name: r.name, count: r.items.length });
  });
  app.delete('/api/workspaces/:slug/resources/:name', (req, res) => {
    const ws = editable(req, res); if (!ws) return;
    if (!ws.resources[req.params.name]) return res.status(404).json({ error: 'resource not found' });
    delete ws.resources[req.params.name]; store.save(); res.json({ ok: true });
  });

  app.post('/api/preview', (req, res) => {
    const { template = '', context = {}, seed } = req.body || {};
    try {
      const out = render(String(template).slice(0, LIMITS.body), context, seed !== undefined ? { seed: Number(seed) } : {});
      let validJson = true; try { JSON.parse(out); } catch (_) { validJson = false; }
      res.json({ output: out, validJson, bytes: Buffer.byteLength(out) });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.get('/api/workspaces/:slug/logs', (req, res) => { const ws = load(req, res); if (ws) res.json(logs.get(ws.slug) || []); });
  app.delete('/api/workspaces/:slug/logs', (req, res) => { const ws = editable(req, res); if (ws) { logs.delete(ws.slug); res.json({ ok: true }); } });
  app.get('/api/workspaces/:slug/logs/stream', (req, res) => {
    const ws = load(req, res); if (!ws) return;
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.flushHeaders();
    res.write('retry: 3000\nevent: hello\ndata: {}\n\n');
    if (!streams.has(ws.slug)) streams.set(ws.slug, new Set());
    streams.get(ws.slug).add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); streams.get(ws.slug)?.delete(res); });
  });

  app.get('/api/workspaces/:slug/openapi.json', (req, res) => { const ws = load(req, res); if (ws) res.json(toOpenAPI(ws, `${req.protocol}://${req.get('host')}/m/${ws.slug}`)); });
  app.get('/api/workspaces/:slug/export', (req, res) => {
    const ws = load(req, res); if (!ws) return;
    res.set('Content-Disposition', `attachment; filename="${ws.slug}.mockpit.json"`).json({ mockpit: 1, name: ws.name, endpoints: ws.endpoints.map(({ id, hits, ...e }) => e), resources: Object.values(ws.resources).map(r => ({ name: r.name, seed: r.seed })) });
  });
  app.post('/api/workspaces/import', (req, res) => {
    const b = req.body || {};
    if (b.mockpit !== 1 || !Array.isArray(b.endpoints)) return res.status(400).json({ error: 'not a Mockpit export' });
    const errors = [], eps = [];
    b.endpoints.slice(0, LIMITS.endpoints).forEach((x, k) => { const e = normEndpoint(x); if (e.error) errors.push(`endpoint ${k}: ${e.error}`); else eps.push(e); });
    const ress = [];
    for (const x of (b.resources || []).slice(0, LIMITS.resources)) { const r = { name: String(x.name).toLowerCase(), seed: String(x.seed || '') }; if (!/^[a-z][a-z0-9-]{0,30}$/.test(r.name)) { errors.push(`resource ${r.name}: bad name`); continue; } try { seedResource(r); ress.push(r); } catch (e) { errors.push(`resource ${r.name}: ${e.message}`); } }
    if (errors.length) return res.status(400).json({ error: 'import failed', details: errors });
    const ws = newWorkspace(b.name, { sample: false });
    ws.endpoints = eps.map(e => ({ id: crypto.randomBytes(4).toString('hex'), hits: 0, ...e }));
    for (const r of ress) ws.resources[r.name] = r;
    store.save(); res.status(201).json({ ...publicWs(ws), editKey: ws.editKey });
  });

  // ---------- the mock server itself ----------
  const mock = express.Router({ mergeParams: true });
  mock.use(express.json({ limit: '1mb', strict: false }), express.text({ type: '*/*', limit: '1mb' }));
  mock.use((req, res, next) => {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': req.get('access-control-request-headers') || '*', 'Access-Control-Expose-Headers': 'X-Mockpit-Match,X-Total-Count' });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  mock.all('*', async (req, res) => {
    const ws = db.workspaces[req.params.slug];
    if (!ws) return res.status(404).json({ error: 'workspace not found' });
    const t0 = Date.now(), p = normalize(req.params[0] || '/'), method = req.method;
    const ctx = { params: {}, query: req.query, body: typeof req.body === 'object' && req.body ? req.body : {}, headers: req.headers };
    const finish = (status, body, matched, headers = {}) => {
      res.status(status).set({ 'X-Mockpit-Match': matched || 'none', ...headers });
      if (body === undefined) res.end(); else res.send(body);
      pushLog(ws.slug, { id: crypto.randomBytes(4).toString('hex'), at: t0, method, path: p, query: req.query, status, ms: Date.now() - t0, matched, reqBody: req.body && Object.keys(req.body).length ? clip(req.body, 1000) : '', resBody: body === undefined ? '' : clip(body) });
    };

    // 1) custom endpoints, most specific first
    const candidates = ws.endpoints.filter(e => e.enabled && (e.method === method || e.method === 'ANY' || (method === 'HEAD' && e.method === 'GET'))).sort((a, b) => specificity(b.path) - specificity(a.path) || (a.method === 'ANY') - (b.method === 'ANY'));
    for (const e of candidates) {
      const params = compile(e.path)(p); if (!params) continue;
      e.hits = (e.hits || 0) + 1; store.save();
      ctx.params = params;
      if (e.delayMs) await sleep(e.delayMs);
      if (e.errorRate && Math.random() < e.errorRate) return finish(e.errorStatus, { error: 'simulated failure', status: e.errorStatus, endpoint: `${e.method} ${e.path}` }, `${e.method} ${e.path} (error)`);
      let out;
      try { out = render(e.body, ctx); } catch (err) { return finish(500, { error: 'template error: ' + err.message }, `${e.method} ${e.path}`); }
      return finish(e.status, out, `${e.method} ${e.path}`, { 'Content-Type': e.contentType, ...e.headers });
    }

    // 2) REST resources: /name and /name/:id
    const [, rname, rid, extra] = p.split('/');
    const r = ws.resources[rname];
    if (r && extra === undefined) {
      const label = `resource ${r.name}`, body = ctx.body;
      const find = () => r.items.findIndex(x => String(x.id) === String(rid));
      if (!rid) {
        if (method === 'GET') {
          let list = r.items;
          const { q, _sort, _order = 'asc', _page, _limit, ...filters } = req.query;
          for (const [k, v] of Object.entries(filters)) list = list.filter(x => String(x[k]) === String(v));
          if (q) list = list.filter(x => JSON.stringify(x).toLowerCase().includes(String(q).toLowerCase()));
          if (_sort) list = [...list].sort((a, b) => (a[_sort] > b[_sort] ? 1 : a[_sort] < b[_sort] ? -1 : 0) * (_order === 'desc' ? -1 : 1));
          const total = list.length;
          if (_page || _limit) { const lim = Math.min(100, Math.max(1, +_limit || 10)), pg = Math.max(1, +_page || 1); list = list.slice((pg - 1) * lim, pg * lim); }
          return finish(200, list, label, { 'X-Total-Count': String(total) });
        }
        if (method === 'POST') {
          if (typeof body !== 'object' || Array.isArray(body)) return finish(400, { error: 'JSON object body required' }, label);
          if (r.items.length >= LIMITS.items) return finish(409, { error: 'collection is full' }, label);
          const item = { ...body, id: r.nextId++ }; r.items.push(item); store.save();
          return finish(201, item, label, { Location: `/m/${ws.slug}/${r.name}/${item.id}` });
        }
      } else {
        const i = find();
        if (method === 'GET') return i < 0 ? finish(404, { error: 'not found' }, label) : finish(200, r.items[i], label);
        if (method === 'PUT' || method === 'PATCH') {
          if (i < 0) return finish(404, { error: 'not found' }, label);
          if (typeof body !== 'object' || Array.isArray(body)) return finish(400, { error: 'JSON object body required' }, label);
          r.items[i] = method === 'PUT' ? { ...body, id: r.items[i].id } : { ...r.items[i], ...body, id: r.items[i].id }; store.save();
          return finish(200, r.items[i], label);
        }
        if (method === 'DELETE') { if (i < 0) return finish(404, { error: 'not found' }, label); r.items.splice(i, 1); store.save(); return finish(204, undefined, label); }
      }
      return finish(405, { error: `${method} not supported on ${label}` }, label);
    }
    finish(404, { error: 'no mock matches this request', method, path: p, hint: `Create an endpoint for ${method} ${p} in Mockpit` }, null);
  });
  app.use('/m/:slug', mock);

  app.locals.flush = () => store.flush();
  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  createApp({ dataFile: process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json') }).listen(PORT, () => console.log(`Mockpit running at http://localhost:${PORT}`));
}
module.exports = { createApp };
