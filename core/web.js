// Mini web framework (no npm packages needed): routing, body parsing, sessions, static files.
// Members do NOT need to edit this file. Use app.get / app.post in your own module.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MIME = { '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

// Repeated keys (e.g. several checked checkboxes with the same name) become arrays.
function toObject(params) {
  const o = {};
  for (const [k, v] of params) {
    if (k in o) o[k] = [].concat(o[k], v); else o[k] = v;
  }
  return o;
}

function createApp() {
  const routes = [];
  const sessions = new Map(); // sid -> session object (in memory; restart = sign out)

  function add(method, pattern, handlers) {
    const keys = [];
    const regex = new RegExp('^' + pattern.replace(/\/:(\w+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    routes.push({ method, regex, keys, handlers });
  }

  function parseCookies(header = '') {
    return Object.fromEntries(header.split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  }

  function readBody(req) {
    return new Promise((resolve) => {
      let data = '';
      req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
      req.on('end', () => resolve(toObject(new URLSearchParams(data))));
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    req.path = decodeURIComponent(url.pathname);
    req.query = toObject(url.searchParams);

    // static files from /public
    if (req.path.startsWith('/public/')) {
      const file = path.join(__dirname, '..', req.path);
      if (file.startsWith(path.join(__dirname, '..', 'public')) && fs.existsSync(file)) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        return fs.createReadStream(file).pipe(res);
      }
    }

    // session
    const cookies = parseCookies(req.headers.cookie);
    let sid = cookies.sid;
    if (!sid || !sessions.has(sid)) {
      sid = crypto.randomUUID();
      sessions.set(sid, {});
      res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; Path=/; SameSite=Lax`);
    }
    req.session = sessions.get(sid);
    req.user = req.session.user || null;

    // response helpers
    res.html = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body); };
    res.redirect = (to) => { res.writeHead(302, { Location: to }); res.end(); };
    res.download = (filename, content, type = 'text/csv; charset=utf-8') => {
      res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${filename}"` });
      res.end(content);
    };
    req.flash = (type, text) => { req.session.flash = { type, text }; };

    try {
      req.body = req.method === 'POST' ? await readBody(req) : {};
      const route = routes.find(r => r.method === req.method && r.regex.test(req.path));
      if (!route) return res.html(app.notFound(req), 404);
      const m = req.path.match(route.regex);
      req.params = Object.fromEntries(route.keys.map((k, i) => [k, m[i + 1]]));
      let i = 0;
      const next = async () => { const h = route.handlers[i++]; if (h) await h(req, res, next); };
      await next();
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.html(app.serverError(req, err), 500);
    }
  });

  const app = {
    get: (p, ...h) => add('GET', p, h),
    post: (p, ...h) => add('POST', p, h),
    listen: (port, cb) => server.listen(port, cb),
    notFound: () => '<h1>404 Not Found</h1>',
    serverError: () => '<h1>500 Server Error</h1>',
  };
  return app;
}

module.exports = { createApp };
