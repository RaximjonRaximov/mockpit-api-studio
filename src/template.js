/*
 * Tiny response-template engine.
 *   {{params.id}} {{query.page}} {{body.name}} {{headers.user-agent}}  request data
 *   {{uuid}} {{int 1 100}} {{float 0 5 2}} {{bool}} {{pick red|green|blue}}
 *   {{name}} {{firstName}} {{lastName}} {{email}} {{city}} {{company}} {{word}} {{lorem 8}}
 *   {{date}} {{now}} {{timestamp}} {{index}} {{seq}}
 *   {{#repeat 3}} ... {{/repeat}}   repeats the block, joined with commas (for JSON arrays); {{index}} is 0-based
 * Values used in JSON context are emitted raw: wrap strings in quotes yourself, e.g. "name": "{{name}}".
 */
const FIRST = ['Aziz', 'Malika', 'Jasur', 'Dilnoza', 'Timur', 'Nodira', 'Olivia', 'Liam', 'Emma', 'Noah', 'Sofia', 'Kenji', 'Amara', 'Lucas', 'Zara', 'Rustam'];
const LAST = ['Karimov', 'Usmonova', 'Smith', 'Garcia', 'Tanaka', 'Müller', 'Okafor', 'Rossi', 'Nazarov', 'Kim', 'Novak', 'Haddad'];
const CITIES = ['Tashkent', 'Samarkand', 'Bukhara', 'Berlin', 'Tokyo', 'Lagos', 'Lisbon', 'Seoul', 'Toronto', 'Istanbul', 'Austin', 'Nairobi'];
const COMPANIES = ['Acme', 'Globex', 'Initech', 'Umbrella', 'Hooli', 'Stark Labs', 'Vandelay', 'Wonka', 'Cyberdyne', 'Soylent'];
const WORDS = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim minim veniam quis nostrud'.split(' ');

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function get(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }

const MAX_OUTPUT = 1_000_000, MAX_REPEAT = 500;

function render(tpl, ctx = {}, opts = {}) {
  const rand = opts.seed !== undefined ? rng(opts.seed) : Math.random;
  const state = { seq: 0, out: 0 };
  const now = opts.now ?? Date.now();
  const r = () => rand();
  const ri = (a, b) => Math.floor(r() * (b - a + 1)) + a;
  const pick = arr => arr[Math.floor(r() * arr.length)];
  const req = { params: ctx.params || {}, query: ctx.query || {}, body: ctx.body || {}, headers: ctx.headers || {} };

  function helper(expr, local) {
    const [name, ...args] = expr.trim().split(/\s+/);
    const n = (i, d) => (args[i] !== undefined && !isNaN(+args[i]) ? +args[i] : d);
    switch (name) {
      case 'uuid': { const h = () => Math.floor(r() * 16).toString(16); return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => c === 'x' ? h() : (8 + Math.floor(r() * 4)).toString(16)); }
      case 'int': return ri(n(0, 0), n(1, 1000));
      case 'float': { const v = n(0, 0) + r() * (n(1, 1) - n(0, 0)); return v.toFixed(n(2, 2)); }
      case 'bool': return r() < 0.5 ? 'true' : 'false';
      case 'pick': return pick(args.join(' ').split('|'));
      case 'firstName': return pick(FIRST);
      case 'lastName': return pick(LAST);
      case 'name': return `${pick(FIRST)} ${pick(LAST)}`;
      case 'email': return `${pick(FIRST).toLowerCase()}.${pick(LAST).toLowerCase().replace(/[^a-z]/g, '')}${ri(1, 99)}@example.com`;
      case 'city': return pick(CITIES);
      case 'company': return pick(COMPANIES);
      case 'word': return pick(WORDS);
      case 'lorem': return Array.from({ length: Math.min(200, n(0, 8)) }, () => pick(WORDS)).join(' ');
      case 'date': return new Date(now - ri(0, 365) * 86400000).toISOString().slice(0, 10);
      case 'now': return new Date(now).toISOString();
      case 'timestamp': return Math.floor(now / 1000);
      case 'index': return local.index ?? 0;
      case 'seq': return ++state.seq;
    }
    const m = name.match(/^(params|query|body|headers)\.(.+)$/);
    if (m) {
      const v = get(req[m[1]], m[1] === 'headers' ? m[2].toLowerCase() : m[2]);
      if (v === undefined) return args.length ? args.join(' ') : ''; // {{query.page 1}} → default
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    throw new Error(`unknown helper "${name}"`);
  }

  function walk(src, local, depth) {
    if (depth > 5) throw new Error('repeat blocks nested too deeply');
    let out = '', i = 0;
    while (i < src.length) {
      const open = src.indexOf('{{', i);
      if (open < 0) { out += src.slice(i); break; }
      out += src.slice(i, open);
      const close = src.indexOf('}}', open);
      if (close < 0) throw new Error('unclosed {{');
      const tag = src.slice(open + 2, close).trim();
      if (tag.startsWith('#repeat')) {
        const end = findEnd(src, close + 2);
        const inner = src.slice(close + 2, end.start);
        const parts = tag.split(/\s+/).slice(1).map(Number);
        const count = parts.length === 2 ? ri(parts[0], parts[1]) : parts[0];
        if (!Number.isInteger(count) || count < 0 || count > MAX_REPEAT) throw new Error(`repeat count must be 0-${MAX_REPEAT}`);
        const items = [];
        for (let k = 0; k < count; k++) items.push(walk(inner, { index: k }, depth + 1));
        out += items.join(',');
        i = end.after;
      } else if (tag === '/repeat') throw new Error('unexpected {{/repeat}}');
      else { out += helper(tag, local); i = close + 2; }
      if ((state.out = out.length) > MAX_OUTPUT) throw new Error('rendered output too large');
    }
    return out;
  }
  function findEnd(src, from) {
    let depth = 1, re = /\{\{\s*(#repeat[^}]*|\/repeat)\s*\}\}/g, m;
    re.lastIndex = from;
    while ((m = re.exec(src))) { depth += m[1].startsWith('#') ? 1 : -1; if (!depth) return { start: m.index, after: re.lastIndex }; }
    throw new Error('missing {{/repeat}}');
  }
  return walk(String(tpl), {}, 0);
}

module.exports = { render, rng };
