const test = require('node:test');
const assert = require('node:assert');
const { render } = require('../src/template');
const { compile, specificity, validPattern } = require('../src/router');

test('renders request values with defaults', () => {
  const out = render('{"id":{{params.id}},"page":{{query.page 1}},"q":"{{query.q}}","u":"{{body.user.name}}","ua":"{{headers.User-Agent}}"}', { params: { id: '7' }, query: { q: 'x' }, body: { user: { name: 'Aziz' } }, headers: { 'user-agent': 'jest' } });
  assert.deepStrictEqual(JSON.parse(out), { id: 7, page: 1, q: 'x', u: 'Aziz', ua: 'jest' });
});

test('repeat blocks build valid JSON arrays, nest, and expose index/seq', () => {
  const out = JSON.parse(render('[{{#repeat 3}}{"i":{{index}},"s":{{seq}},"tags":[{{#repeat 2}}"{{word}}"{{/repeat}}]}{{/repeat}}]', {}, { seed: 7 }));
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(out.map(o => o.i), [0, 1, 2]);
  assert.deepStrictEqual(out.map(o => o.s), [1, 2, 3]);
  assert.strictEqual(out[2].tags.length, 2);
  assert.strictEqual(render('[{{#repeat 0}}1{{/repeat}}]'), '[]');
  const ranged = JSON.parse(render('[{{#repeat 2 4}}1{{/repeat}}]'));
  assert.ok(ranged.length >= 2 && ranged.length <= 4);
});

test('fake-data helpers have the right shape and are seedable', () => {
  const tpl = '{"u":"{{uuid}}","n":{{int 5 9}},"f":{{float 1 2 3}},"b":{{bool}},"e":"{{email}}","p":"{{pick red|green}}","d":"{{date}}"}';
  const a = JSON.parse(render(tpl, {}, { seed: 42, now: 0 })), b = JSON.parse(render(tpl, {}, { seed: 42, now: 0 }));
  assert.deepStrictEqual(a, b);
  assert.match(a.u, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(a.n >= 5 && a.n <= 9); assert.ok(a.f >= 1 && a.f <= 2); assert.strictEqual(typeof a.b, 'boolean');
  assert.match(a.e, /^[a-z]+\.[a-z]+\d+@example\.com$/); assert.ok(['red', 'green'].includes(a.p));
});

test('template errors are reported and output is bounded', () => {
  assert.throws(() => render('{{nope}}'), /unknown helper/);
  assert.throws(() => render('{{#repeat 2}}x'), /missing/);
  assert.throws(() => render('{{name'), /unclosed/);
  assert.throws(() => render('{{#repeat 9999}}x{{/repeat}}'), /repeat count/);
  assert.throws(() => render('{{#repeat 500}}{{#repeat 500}}{{lorem 50}}{{/repeat}}{{/repeat}}'), /too large/);
});

test('router matches params and wildcards, ranks specificity', () => {
  assert.deepStrictEqual(compile('/users/:id')('/users/42/'), { id: '42' });
  assert.deepStrictEqual(compile('/files/*')('/files/a/b%20c.txt'), { '*': 'a/b c.txt' });
  assert.strictEqual(compile('/users')('/users/1'), null);
  assert.ok(specificity('/users/me') > specificity('/users/:id'));
  assert.ok(specificity('/users/:id') > specificity('/users/*'));
  assert.ok(validPattern('/a/:b/*')); assert.ok(!validPattern('users')); assert.ok(!validPattern('/a/*/b')); assert.ok(!validPattern('/a b'));
});
