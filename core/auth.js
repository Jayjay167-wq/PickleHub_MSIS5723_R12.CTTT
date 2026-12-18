// Password hashing and access control helpers.
const crypto = require('node:crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !/^[0-9a-f]{64}$/i.test(hash || '')) return false;
  const test = crypto.scryptSync(password, salt, 32);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

// Home page of each role after signing in (UC02).
const HOME_BY_ROLE = { CUSTOMER: '/', STAFF: '/front-desk', OWNER: '/admin' };

// Middleware: only signed-in users.
function requireLogin(req, res, next) {
  if (!req.user) {
    req.flash('error', 'Please sign in to continue.');
    return res.redirect('/sign-in?next=' + encodeURIComponent(req.path));
  }
  return next();
}

// Middleware: only users with one of the given roles, e.g. requireRole('OWNER')
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return requireLogin(req, res, next);
    if (!roles.includes(req.user.role)) {
      const { layout } = require('./view');
      return res.html(layout(req, 'No permission', `<h1>403 – No permission</h1><p>Your account cannot open this page. <a href="${HOME_BY_ROLE[req.user.role]}">Go to your home page</a></p>`), 403);
    }
    return next();
  };
}

module.exports = { hashPassword, verifyPassword, requireLogin, requireRole, HOME_BY_ROLE };
