// Shared HTML layout and escaping helpers.
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

const vnd = (n) => Number(n || 0).toLocaleString('vi-VN') + ' ₫';

// Navigation links per role: [href, label, extra path prefixes that belong to the same menu item]
const NAV_LINKS = {
  GUEST: [
    ['/courts', 'Courts'],
    ['/availability', 'Availability'],
  ],
  CUSTOMER: [
    ['/courts', 'Courts'],
    ['/availability', 'Book a court', ['/book', '/pay']],
    ['/my-bookings', 'My bookings', ['/bookings']],
    ['/profile', 'Profile'],
  ],
  STAFF: [
    ['/front-desk', 'Front desk'],
    ['/front-desk/walk-in', 'Walk-in booking'],
    ['/availability', 'Availability'],
  ],
  OWNER: [
    ['/admin', 'Dashboard'],
    ['/admin/courts', 'Courts'],
    ['/admin/prices', 'Prices'],
    ['/admin/promotions', 'Promotions'],
    ['/admin/staff', 'Staff'],
    ['/admin/reports', 'Reports'],
  ],
};

// True when the current path is the link itself or a page below it (/admin/courts/5 → /admin/courts).
const underPath = (current, prefix) => current === prefix || current.startsWith(prefix + '/');

// Marks the one menu item the user is on: the longest matching prefix wins,
// so /admin/courts highlights "Courts", not "Dashboard".
function navLinks(links, current) {
  let active = -1;
  let best = 0;
  links.forEach(([href, , extra = []], i) => {
    for (const prefix of [href, ...extra]) {
      if (underPath(current, prefix) && prefix.length > best) {
        active = i;
        best = prefix.length;
      }
    }
  });
  return links
    .map(([href, label], i) =>
      i === active
        ? `<a href="${href}" class="active" aria-current="page">${esc(label)}</a>`
        : `<a href="${href}">${esc(label)}</a>`
    )
    .join('');
}

function nav(user, current = '') {
  if (!user) {
    return `${navLinks(NAV_LINKS.GUEST, current)}
            <a class="btn ghost" href="/sign-in">Sign in</a><a class="btn" href="/register">Sign up</a>`;
  }
  return `${navLinks(NAV_LINKS[user.role] || [], current)}<span class="who">${esc(user.name)} · ${user.role.toLowerCase()}</span>
          <form method="post" action="/sign-out" class="inline"><button class="btn ghost">Sign out</button></form>`;
}

function layout(req, title, body) {
  const flash = req.session.flash;
  delete req.session.flash;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} – PickleHub</title><link rel="stylesheet" href="/public/style.css"></head>
<body><header class="nav"><a class="logo" href="/">Pickle<span>Hub</span></a><nav>${nav(req.user, req.path || '')}</nav></header>
<main class="container">
${flash ? `<div class="alert ${flash.type}">${esc(flash.text)}</div>` : ''}
${body}
</main><footer>PickleHub – Pickleball court booking · Group 3 · MSIS5723.R12.CTTT</footer></body></html>`;
}

function field(
  label,
  name,
  value = '',
  { type = 'text', errors = {}, readonly = false, hint = '', attrs = '' } = {}
) {
  return `${label ? `<label for="${name}">${esc(label)}</label>` : ''}
<input id="${name}" name="${name}" type="${type}" value="${type === 'password' ? '' : esc(value)}" ${attrs} ${readonly ? 'readonly class="ro"' : ''} ${errors[name] ? 'class="err"' : ''}>
${errors[name] ? `<div class="msg">${esc(errors[name])}</div>` : hint ? `<div class="hint">${esc(hint)}</div>` : ''}`;
}

const BADGE = {
  PENDING_PAYMENT: 'warn',
  CONFIRMED: 'info',
  CHECKED_IN: 'info',
  COMPLETED: 'ok',
  EXPIRED: 'muted',
  CANCELLED: 'muted',
  NO_SHOW: 'bad',
  AVAILABLE: 'ok',
  MAINTENANCE: 'warn',
  INACTIVE: 'muted',
  ACTIVE: 'ok',
  LOCKED: 'bad',
  SUCCESS: 'ok',
  PENDING: 'warn',
  FAILED: 'bad',
  REFUNDED: 'muted',
  PARTIALLY_REFUNDED: 'muted',
};
const badge = (status) =>
  `<span class="badge ${BADGE[status] || ''}">${esc(String(status).replace(/_/g, ' '))}</span>`;
const stars = (n) =>
  `<span class="stars" title="${Number(n || 0)}/5">${'★'.repeat(Math.round(n || 0))}${'☆'.repeat(5 - Math.round(n || 0))}</span>`;

// Options may be strings or [value, label] pairs.
function select(label, name, value, options, { errors = {} } = {}) {
  const opts = options
    .map((o) => (Array.isArray(o) ? o : [o, o]))
    .map(
      ([v, l]) =>
        `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`
    )
    .join('');
  return `${label ? `<label for="${name}">${esc(label)}</label>` : ''}<select id="${name}" name="${name}">${opts}</select>
${errors[name] ? `<div class="msg">${esc(errors[name])}</div>` : ''}`;
}

module.exports = { layout, esc, vnd, field, badge, stars, select };
