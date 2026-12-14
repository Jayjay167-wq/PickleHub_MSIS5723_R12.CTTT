// Shared page layout. Use: res.html(layout(req, 'Page title', `<h1>...</h1>`))
// Always wrap user data with esc() to avoid HTML injection.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const vnd = (n) => Number(n || 0).toLocaleString('vi-VN') + ' ₫';

function nav(user) {
  if (!user) {
    return `<a href="/courts">Courts</a><a href="/availability">Availability</a>
            <a class="btn ghost" href="/sign-in">Sign in</a><a class="btn" href="/register">Sign up</a>`;
  }
  const links = {
    CUSTOMER: `<a href="/courts">Courts</a><a href="/availability">Book a court</a><a href="/my-bookings">My bookings</a><a href="/profile">Profile</a>`,
    STAFF: `<a href="/front-desk">Front desk</a><a href="/front-desk/walk-in">Walk-in booking</a><a href="/availability">Availability</a>`,
    OWNER: `<a href="/admin">Dashboard</a><a href="/admin/courts">Courts</a><a href="/admin/prices">Prices</a><a href="/admin/promotions">Promotions</a><a href="/admin/staff">Staff</a><a href="/admin/reports">Reports</a>`,
  }[user.role];
  return `${links}<span class="who">${esc(user.name)} · ${user.role.toLowerCase()}</span>
          <form method="post" action="/sign-out" class="inline"><button class="btn ghost">Sign out</button></form>`;
}

function layout(req, title, body) {
  const flash = req.session.flash;
  delete req.session.flash;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} – PickleHub</title><link rel="stylesheet" href="/public/style.css"></head>
<body><header class="nav"><a class="logo" href="/">Pickle<span>Hub</span></a><nav>${nav(req.user)}</nav></header>
<main class="container">
${flash ? `<div class="alert ${flash.type}">${esc(flash.text)}</div>` : ''}
${body}
</main><footer>PickleHub – IS201 Group Project</footer></body></html>`;
}

// Reusable form field. errors = { fieldName: 'message' }
function field(label, name, value = '', { type = 'text', errors = {}, readonly = false, hint = '', attrs = '' } = {}) {
  return `${label ? `<label for="${name}">${esc(label)}</label>` : ''}
<input id="${name}" name="${name}" type="${type}" value="${type === 'password' ? '' : esc(value)}" ${attrs} ${readonly ? 'readonly class="ro"' : ''} ${errors[name] ? 'class="err"' : ''}>
${errors[name] ? `<div class="msg">${esc(errors[name])}</div>` : hint ? `<div class="hint">${esc(hint)}</div>` : ''}`;
}

const BADGE = { PENDING_PAYMENT: 'warn', CONFIRMED: 'info', CHECKED_IN: 'info', COMPLETED: 'ok', EXPIRED: 'muted',
  CANCELLED: 'muted', NO_SHOW: 'bad', AVAILABLE: 'ok', MAINTENANCE: 'warn', INACTIVE: 'muted', ACTIVE: 'ok', LOCKED: 'bad',
  SUCCESS: 'ok', PENDING: 'warn', FAILED: 'bad', REFUNDED: 'muted', PARTIALLY_REFUNDED: 'muted' };
const badge = (status) => `<span class="badge ${BADGE[status] || ''}">${esc(String(status).replace(/_/g, ' '))}</span>`;
const stars = (n) => `<span class="stars" title="${Number(n || 0)}/5">${'★'.repeat(Math.round(n || 0))}${'☆'.repeat(5 - Math.round(n || 0))}</span>`;

// <select> helper: options = [[value, label], ...] or ['A', 'B']
function select(label, name, value, options, { errors = {} } = {}) {
  const opts = options.map((o) => (Array.isArray(o) ? o : [o, o]))
    .map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
  return `${label ? `<label for="${name}">${esc(label)}</label>` : ''}<select id="${name}" name="${name}">${opts}</select>
${errors[name] ? `<div class="msg">${esc(errors[name])}</div>` : ''}`;
}

module.exports = { layout, esc, vnd, field, badge, stars, select };
