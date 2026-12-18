// HTTP routing, sessions, form parsing, and static files.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const Account = require('../models/Account');

const PUBLIC = path.join(__dirname, '..', 'public');
const SESSION_IDLE_MS = 8 * 60 * 60 * 1000;
const SESSION_SWEEP_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 1_000_000;

const MIME = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// Keep all values from repeated form fields.
function toObject(params) {
  const o = Object.create(null);
  for (const [k, v] of params) {
    if (k in o) o[k] = [].concat(o[k], v);
    else o[k] = v;
  }
  return o;
}

function createApp() {
  const routes = [];
  const sessions = new Map(); // In-memory sessions expire on restart.
  let nextSweepAt = 0;

  function revokeSessions(accountId) {
    for (const session of sessions.values()) {
      if (session.user?.accountId === accountId) delete session.user;
    }
  }

  function readSession(req, res) {
    const now = Date.now();
    if (now >= nextSweepAt) {
      for (const [sid, session] of sessions) {
        if (session.expiresAt <= now) sessions.delete(sid);
      }
      nextSweepAt = now + SESSION_SWEEP_MS;
    }

    const cookie = (req.headers.cookie || '')
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('sid='));
    const sid = cookie?.slice(4);
    let session = sessions.get(sid);
    if (!session || session.expiresAt <= now) {
      sessions.delete(sid);
      const newId = crypto.randomUUID();
      session = {};
      sessions.set(newId, session);
      res.setHeader('Set-Cookie', `sid=${newId}; HttpOnly; Path=/; SameSite=Lax`);
    }
    session.expiresAt = now + SESSION_IDLE_MS;
    return session;
  }

  function add(method, pattern, handlers) {
    const keys = [];
    const regex = new RegExp(
      '^' +
        pattern.replace(/\/:(\w+)/g, (_, k) => {
          keys.push(k);
          return '/([^/]+)';
        }) +
        '/?$'
    );
    routes.push({ method, regex, keys, handlers });
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size <= MAX_BODY_BYTES) {
          chunks.push(chunk);
        } else if (chunks.length) {
          chunks.length = 0;
        }
      });
      req.on('end', () =>
        resolve(
          size > MAX_BODY_BYTES
            ? null
            : toObject(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
        )
      );
      req.on('error', reject);
      req.on('aborted', () => reject(new Error('Request aborted')));
    });
  }

  const server = http.createServer(async (req, res) => {
    req.session = {};
    req.user = null;
    req.revokeSessions = revokeSessions;

    res.html = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
    };
    res.redirect = (to) => {
      res.writeHead(302, { Location: to });
      res.end();
    };
    res.download = (filename, content, type = 'text/csv; charset=utf-8') => {
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      res.end(content);
    };
    req.flash = (type, text) => {
      req.session.flash = { type, text };
    };

    try {
      const url = new URL(req.url, 'http://localhost');
      req.path = decodeURIComponent(url.pathname);
      req.query = toObject(url.searchParams);

      if (req.path.startsWith('/public/')) {
        const file = path.resolve(PUBLIC, req.path.slice('/public/'.length));
        const relative = path.relative(PUBLIC, file);
        const inside =
          relative && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
        if (inside && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
          res.writeHead(200, {
            'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
          });
          await pipeline(fs.createReadStream(file), res);
          return;
        }
      }

      req.body = req.method === 'POST' ? await readBody(req) : {};
      if (req.body === null) return res.html('<h1>413 – Request too large</h1>', 413);

      req.session = readSession(req, res);
      if (req.session.user) {
        const account = Account.findById(req.session.user.accountId);
        if (account?.status === 'ACTIVE' && account.role === req.session.user.role)
          req.user = req.session.user;
        else delete req.session.user;
      }
      const route = routes.find((r) => r.method === req.method && r.regex.test(req.path));
      if (!route) return res.html(app.notFound(req), 404);
      const m = req.path.match(route.regex);
      req.params = Object.fromEntries(route.keys.map((k, i) => [k, m[i + 1]]));
      let i = 0;
      const next = async () => {
        const h = route.handlers[i++];
        if (h) await h(req, res, next);
      };
      await next();
    } catch (err) {
      if (res.destroyed || res.headersSent) return;
      if (err instanceof URIError || err.code === 'ERR_INVALID_URL') {
        res.html('<h1>400 – Invalid request URL</h1>', 400);
        return;
      }
      console.error(err);
      res.html(app.serverError(req, err), 500);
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
