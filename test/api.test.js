const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');

const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mockpit-')), 'db.json');
const app = createApp({ dataFile });
let server, base, ws, H;
const req = (u, { method = 'GET', body, headers = {} } = {}) => fetch(base + u, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
test.after(() => server.close());

test('creates a workspace with working sample mocks', async () => {
  ws = await (await req('/api/workspaces', { method: 'POST', body: { name: 'Shop API' } })).json();
  H = { 'x-edit-key': ws.editKey };
  assert.match(ws.slug, /^shop-api-[0-9a-f]{6}$/);
  assert.strictEqual(ws.endpoints.length, 4);
  const users = await req(`/m/${ws.slug}/users?page=3`);
  assert.strictEqual(users.status, 200);
  assert.strictEqual(users.headers.get('access-control-allow-origin'), '*');
  const body = await users.json();
  assert.strictEqual(body.page, 3); assert.strictEqual(body.data.length, 5);
  assert.strictEqual((await (await req(`/m/${ws.slug}/users/77`)).json()).id, 77);
  const login = await (await req(`/m/${ws.slug}/login`, { method: 'POST', body: { username: 'aziz' } })).json();
  assert.strictEqual(login.user, 'aziz');
  const pub = await (await req(`/api/workspaces/${ws.slug}`)).json();
  assert.strictEqual(pub.editKey, undefined); assert.strictEqual(pub.canEdit, false);
});

test('edits require the key; validation rejects bad endpoints', async () => {
  const ep = { method: 'GET', path: '/users/me', body: '{"me":true,"id":"{{uuid}}"}', headers: { 'X-Mock': 'yes' } };
  assert.strictEqual((await req(`/api/workspaces/${ws.slug}/endpoints`, { method: 'POST', body: ep })).status, 403);
  for (const bad of [{ ...ep, path: 'nope' }, { ...ep, method: 'TRACE' }, { ...ep, status: 99 }, { ...ep, body: '{{#repeat 2}}' }, { ...ep, delayMs: 20000 }, { ...ep, errorRate: 2 }, { ...ep, headers: { 'Bad Header': 'x' } }])
    assert.strictEqual((await req(`/api/workspaces/${ws.slug}/endpoints`, { method: 'POST', body: bad, headers: H })).status, 400, JSON.stringify(bad));
  const created = await req(`/api/workspaces/${ws.slug}/endpoints`, { method: 'POST', body: ep, headers: H });
  assert.strictEqual(created.status, 201);
  assert.strictEqual((await req(`/api/workspaces/${ws.slug}/endpoints`, { method: 'POST', body: ep, headers: H })).status, 409);
  // the static route beats /users/:id
  const me = await req(`/m/${ws.slug}/users/me`);
  assert.strictEqual(me.headers.get('x-mock'), 'yes');
  assert.strictEqual(me.headers.get('x-mockpit-match'), 'GET /users/me');
  assert.strictEqual((await me.json()).me, true);
  // update + disable
  const id = (await created.json()).id;
  await req(`/api/workspaces/${ws.slug}/endpoints/${id}`, { method: 'PUT', body: { enabled: false }, headers: H });
  assert.strictEqual((await req(`/m/${ws.slug}/users/me`)).headers.get('x-mockpit-match'), 'GET /users/:id');
});

test('delay and failure simulation', async () => {
  const r = await (await req(`/api/workspaces/${ws.slug}/endpoints`, { method: 'POST', body: { method: 'ANY', path: '/slow/*', delayMs: 150, status: 202, body: '{"rest":"{{params.*}}"}' }, headers: H })).json();
  const t0 = Date.now(), res = await req(`/m/${ws.slug}/slow/a/b`, { method: 'DELETE' });
  assert.ok(Date.now() - t0 >= 140); assert.strictEqual(res.status, 202);
  assert.strictEqual((await res.json()).rest, 'a/b');
  await req(`/api/workspaces/${ws.slug}/endpoints/${r.id}`, { method: 'PUT', body: { delayMs: 0, errorRate: 1, errorStatus: 503 }, headers: H });
  const fail = await req(`/m/${ws.slug}/slow/x`);
  assert.strictEqual(fail.status, 503); assert.strictEqual((await fail.json()).error, 'simulated failure');
  assert.strictEqual((await req(`/m/${ws.slug}/nothing-here`)).status, 404);
  assert.strictEqual((await req(`/m/${ws.slug}/users`, { method: 'OPTIONS' })).status, 204);
});

test('CRUD resources with filter, search, sort and paging', async () => {
  const R = `/m/${ws.slug}/todos`;
  let list = await (await req(R)).json();
  assert.strictEqual(list.length, 6); assert.deepStrictEqual(list.map(x => x.id), [1, 2, 3, 4, 5, 6]);
  const created = await req(R, { method: 'POST', body: { title: 'Write tests', done: false, priority: 'high' } });
  assert.strictEqual(created.status, 201);
  const item = await created.json(); assert.strictEqual(item.id, 7);
  assert.strictEqual((await (await req(`${R}/7`, { method: 'PATCH', body: { done: true, id: 999 } })).json()).id, 7);
  assert.strictEqual((await (await req(`${R}/7`)).json()).done, true);
  assert.deepStrictEqual((await (await req(`${R}?q=write tests`)).json()).map(x => x.id), [7]);
  assert.ok((await (await req(`${R}?priority=high`)).json()).every(x => x.priority === 'high'));
  const page = await req(`${R}?_sort=id&_order=desc&_page=2&_limit=3`);
  assert.strictEqual(page.headers.get('x-total-count'), '7');
  assert.deepStrictEqual((await page.json()).map(x => x.id), [4, 3, 2]);
  assert.strictEqual((await req(`${R}/7`, { method: 'DELETE' })).status, 204);
  assert.strictEqual((await req(`${R}/7`)).status, 404);
  assert.strictEqual((await req(R, { method: 'POST', body: [1] })).status, 400);
  // new resource from a seed template + reset
  assert.strictEqual((await req(`/api/workspaces/${ws.slug}/resources`, { method: 'POST', body: { name: 'Bad Name' }, headers: H })).status, 400);
  assert.strictEqual((await req(`/api/workspaces/${ws.slug}/resources`, { method: 'POST', body: { name: 'products', seed: '{"not":"array"}' }, headers: H })).status, 400);
  const pr = await (await req(`/api/workspaces/${ws.slug}/resources`, { method: 'POST', body: { name: 'products', seed: '[{{#repeat 12}}{"name":"{{word}}","price":{{int 1 99}}}{{/repeat}}]' }, headers: H })).json();
  assert.strictEqual(pr.count, 12);
  await req(`/m/${ws.slug}/products/1`, { method: 'DELETE' });
  assert.strictEqual((await (await req(`/api/workspaces/${ws.slug}/resources/products/reset`, { method: 'POST', headers: H })).json()).count, 12);
});

test('live log streams requests over SSE', async () => {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/workspaces/${ws.slug}/logs/stream`, { signal: ctrl.signal });
  const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
  const until = async re => { while (!re.test(buf)) buf += dec.decode((await reader.read()).value); };
  await until(/event: hello/);
  await req(`/m/${ws.slug}/users/5?x=1`);
  await until(/event: request[\s\S]*\/users\/5/);
  ctrl.abort();
  const logs = await (await req(`/api/workspaces/${ws.slug}/logs`)).json();
  assert.ok(logs.length > 5); assert.strictEqual(logs[0].path, '/users/5'); assert.deepStrictEqual(logs[0].query, { x: '1' });
});

test('preview, OpenAPI export, export/import round-trip, persistence', async () => {
  const pv = await (await req('/api/preview', { method: 'POST', body: { template: '{"a":{{int 1 1}}}' } })).json();
  assert.deepStrictEqual(pv, { output: '{"a":1}', validJson: true, bytes: 7 });
  assert.strictEqual((await req('/api/preview', { method: 'POST', body: { template: '{{bad}}' } })).status, 400);
  const oa = await (await req(`/api/workspaces/${ws.slug}/openapi.json`)).json();
  assert.strictEqual(oa.openapi, '3.0.3');
  assert.ok(oa.paths['/users/{id}'].get); assert.ok(oa.paths['/todos/{id}'].patch); assert.ok(oa.paths['/slow/{wildcard}'].delete);
  const exp = await (await req(`/api/workspaces/${ws.slug}/export`)).json();
  assert.strictEqual(exp.mockpit, 1); assert.ok(!('hits' in exp.endpoints[0]));
  assert.strictEqual((await req('/api/workspaces/import', { method: 'POST', body: { foo: 1 } })).status, 400);
  const imp = await (await req('/api/workspaces/import', { method: 'POST', body: exp })).json();
  assert.notStrictEqual(imp.slug, ws.slug); assert.strictEqual(imp.endpoints.length, exp.endpoints.length);
  assert.strictEqual((await req(`/m/${imp.slug}/users/9`)).status, 200);
  app.locals.flush();
  const disk = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.ok(disk.workspaces[ws.slug].endpoints.find(e => e.path === '/users').hits >= 1);
  assert.strictEqual((await req(`/api/workspaces/${imp.slug}`, { method: 'DELETE' })).status, 403);
  assert.strictEqual((await req(`/api/workspaces/${imp.slug}`, { method: 'DELETE', headers: { 'x-edit-key': imp.editKey } })).status, 200);
});
