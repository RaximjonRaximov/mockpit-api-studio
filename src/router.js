// Path patterns: /users/:id, /files/*, exact segments. Returns params or null.
function compile(pattern) {
  const segs = normalize(pattern).split('/').filter(Boolean);
  return function match(path) {
    const parts = normalize(path).split('/').filter(Boolean), params = {};
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s === '*') { params['*'] = parts.slice(i).map(decodeURIComponent).join('/'); return params; }
      if (i >= parts.length) return null;
      if (s.startsWith(':')) params[s.slice(1)] = decodeURIComponent(parts[i]);
      else if (s.toLowerCase() !== parts[i].toLowerCase()) return null;
    }
    return parts.length === segs.length ? params : null;
  };
}
const normalize = p => '/' + String(p || '').split('?')[0].replace(/^\/+|\/+$/g, '');
// Specificity: static segments beat params beat wildcards, so /users/me wins over /users/:id.
function specificity(pattern) { return normalize(pattern).split('/').filter(Boolean).reduce((s, seg) => s * 3 + (seg === '*' ? 0 : seg.startsWith(':') ? 1 : 2), 1); }
const validPattern = p => typeof p === 'string' && p.length <= 200 && /^\/[A-Za-z0-9\-._~:/*]*$/.test(p) && !/\*./.test(p);
module.exports = { compile, normalize, specificity, validPattern };
