// P4 – Admin module (Khoa): UC14 Manage courts, UC15 Manage pricing & time slots,
// UC16 Manage promotions, UC17 Manage staff accounts, UC18 View revenue report.
const db = require('../core/db');
const { layout, esc, vnd, badge, select, field } = require('../core/view');
const { requireRole, hashPassword } = require('../core/auth');
const { today, isDate, addDays, fmtDate, weekday } = require('../core/time');
const cfg = require('../core/config');
const Court = require('../models/Court');
const Pricing = require('../models/Pricing');
const Promotion = require('../models/Promotion');
const Staff = require('../models/Staff');
const Account = require('../models/Account');
const Booking = require('../models/Booking');

const OWNER = requireRole('OWNER');
const fresh = (req, res, next) => { Booking.refreshStatuses(); return next(); };
const hasErrors = (e) => Object.keys(e).length > 0;
const int = (v) => (String(v ?? '').trim() === '' ? NaN : Number(String(v).replace(/[.,\s]/g, '')));

// ------------------------------------------------------------ Dashboard
function dashboard(req, res) {
  const one = (sql, ...p) => db.prepare(sql).get(...p).n;
  const monthStart = today().slice(0, 8) + '01';
  const recent = db.prepare(`SELECT b.*, c.fullName FROM Booking b LEFT JOIN Customer c ON c.customerId = b.customerId
    ORDER BY b.bookingId DESC LIMIT 8`).all();
  res.html(layout(req, 'Dashboard', `<h1>Owner dashboard</h1><p class="sub">${weekday(today())} ${fmtDate(today())}</p>
<div class="grid">
<div class="card stat"><b>${vnd(one("SELECT COALESCE(SUM(amount - refundAmount),0) n FROM Payment WHERE status IN ('SUCCESS','PARTIALLY_REFUNDED','REFUNDED') AND date(paidAt) >= ?", monthStart))}</b><span>Net revenue this month</span></div>
<div class="card stat"><b>${one("SELECT COUNT(*) n FROM Booking WHERE playDate = ? AND status IN ('CONFIRMED','CHECKED_IN','COMPLETED')", today())}</b><span>Bookings today</span></div>
<div class="card stat"><b>${one("SELECT COUNT(*) n FROM Court WHERE status = 'AVAILABLE'")} / ${one('SELECT COUNT(*) n FROM Court')}</b><span>Courts open</span></div>
<div class="card stat"><b>${one('SELECT COUNT(*) n FROM Customer')}</b><span>Customers</span></div></div>
<h2>Latest bookings</h2><table class="data"><tr><th>#</th><th>Customer</th><th>Channel</th><th class="num">Amount</th><th>Status</th></tr>
${recent.map((b) => `<tr><td>#${b.bookingId}</td><td>${esc(b.fullName || b.guestName || '')}</td><td>${b.channel === 'WALK_IN' ? 'Walk-in' : 'Online'}</td>
<td class="num">${vnd(b.totalAmount - b.discountAmount)}</td><td>${badge(b.status)}</td></tr>`).join('')}</table>`));
}

// ------------------------------------------------------------ UC14 Manage courts
const COURT_TYPES = [['INDOOR', 'Indoor'], ['OUTDOOR', 'Outdoor']];
const COURT_STATUS = [['AVAILABLE', 'Available'], ['MAINTENANCE', 'Maintenance'], ['INACTIVE', 'Inactive']];

const CourtUI = {
  form(action, v = {}, errors = {}, title = 'Add court') {
    return `<form class="card form" method="post" action="${action}"><h2>${title}</h2>
${field('Court name *', 'name', v.name, { errors })}
${select('Court type', 'courtType', v.courtType || 'INDOOR', COURT_TYPES)}
${select('Status', 'status', v.status || 'AVAILABLE', COURT_STATUS, { errors })}
<label for="description">Description</label><textarea id="description" name="description" rows="3">${esc(v.description || '')}</textarea>
<button class="btn full">${title === 'Add court' ? 'Add court' : 'Save changes'}</button></form>`;
  },
  list(req, f, courts, v, errors) {
    return layout(req, 'Manage courts', `<h1>Manage courts</h1>
<form class="toolbar" method="get" action="/admin/courts"><div><label>Search</label><input name="name" value="${esc(f.name)}" placeholder="Court name"></div>
<div>${select('Status', 'status', f.status, [['', 'All statuses'], ...COURT_STATUS])}</div><button class="btn gray">Search</button></form>
<div class="cols2" style="grid-template-columns:1.6fr 1fr"><div>
${courts.length ? `<table class="data"><tr><th>Court</th><th>Type</th><th>Status</th><th>Rating</th><th></th></tr>
${courts.map((c) => `<tr><td><b>${esc(c.name)}</b><div class="muted">${esc(c.description)}</div></td><td>${c.courtType}</td><td>${badge(c.status)}</td>
<td>${c.reviewCount ? `${c.avgRating} ★ (${c.reviewCount})` : '–'}</td>
<td class="actions"><a class="btn sm gray" href="/admin/courts/${c.courtId}/edit">Edit</a>
<form method="post" action="/admin/courts/${c.courtId}/delete" onsubmit="return confirm('Remove ${esc(c.name)}?')"><button class="btn sm danger">Delete</button></form></td></tr>`).join('')}</table>`
    : '<div class="card">No court found.</div>'}</div>
${CourtUI.form('/admin/courts', v, errors)}</div>`);
  },
};

const CourtController = {
  read: (b) => ({ name: String(b.name || '').trim(), courtType: b.courtType, status: b.status, description: String(b.description || '').trim() }),
  validate(v, id = null) {
    const e = {};
    if (!v.name) e.name = 'Please enter the court name.';
    else if (Court.existsByName(v.name, id)) e.name = 'Another court already has this name.';
    if (!['INDOOR', 'OUTDOOR'].includes(v.courtType)) e.name = 'Invalid court type.';
    if (!['AVAILABLE', 'MAINTENANCE', 'INACTIVE'].includes(v.status)) e.status = 'Invalid status.';
    else if (id && v.status !== 'AVAILABLE' && Court.hasFutureBookings(id)) e.status = 'This court has upcoming bookings, it must stay available (BR09).';
    return e;
  },
  list(req, res, v = {}, errors = {}, status = 200) {
    const f = { name: String(req.query.name || ''), status: String(req.query.status || '') };
    res.html(CourtUI.list(req, f, Court.search(f), v, errors), status);
  },
  add(req, res) {
    const v = CourtController.read(req.body);
    const e = CourtController.validate(v);
    if (hasErrors(e)) return CourtController.list(req, res, v, e, 400);
    Court.create(v);
    req.flash('success', `${v.name} has been added.`);
    return res.redirect('/admin/courts');
  },
  edit(req, res, v = null, errors = {}) {
    const c = Court.findById(req.params.id);
    if (!c) return res.redirect('/admin/courts');
    res.html(layout(req, 'Edit court', `<div class="narrow">${CourtUI.form(`/admin/courts/${c.courtId}`, v || c, errors, `Edit ${esc(c.name)}`)}
<p class="small"><a href="/admin/courts">Back to courts</a></p></div>`), hasErrors(errors) ? 400 : 200);
  },
  update(req, res) {
    const c = Court.findById(req.params.id);
    if (!c) return res.redirect('/admin/courts');
    const v = CourtController.read(req.body);
    const e = CourtController.validate(v, c.courtId);
    if (hasErrors(e)) return CourtController.edit(req, res, v, e);
    Court.update(c.courtId, v);
    req.flash('success', `${v.name} has been updated.`);
    return res.redirect('/admin/courts');
  },
  remove(req, res) {
    const c = Court.findById(req.params.id);
    if (!c) return res.redirect('/admin/courts');
    if (Court.hasFutureBookings(c.courtId)) req.flash('error', `${c.name} has upcoming bookings and cannot be removed (BR09).`);
    else if (Court.hasAnyBooking(c.courtId)) { Court.setStatus(c.courtId, 'INACTIVE'); req.flash('success', `${c.name} has booking history, so it was set to INACTIVE instead of deleted.`); }
    else { Court.remove(c.courtId); req.flash('success', `${c.name} has been deleted.`); }
    return res.redirect('/admin/courts');
  },
};

// ------------------------------------------------------------ UC15 Manage pricing & time slots
const PRICE_COLS = [['INDOOR', 'WEEKDAY'], ['INDOOR', 'WEEKEND'], ['OUTDOOR', 'WEEKDAY'], ['OUTDOOR', 'WEEKEND']];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const PricingController = {
  page(req, res, bad = new Set(), slotForm = {}, slotErr = '', status = 200) {
    const slots = Pricing.slots();
    const m = Pricing.matrix();
    res.html(layout(req, 'Pricing & time slots', `<h1>Pricing &amp; time slots</h1>
<p class="sub">Prices are per 1-hour slot in VND. Weekend = Saturday and Sunday.</p>
<div class="cols2" style="grid-template-columns:2fr 1fr"><form method="post" action="/admin/prices">
<table class="data"><tr><th>Time slot</th>${PRICE_COLS.map(([t, d]) => `<th class="num">${t.toLowerCase()}<br>${d.toLowerCase()}</th>`).join('')}<th></th></tr>
${slots.map((s) => `<tr><td><b>${s.startTime} – ${s.endTime}</b></td>${PRICE_COLS.map(([t, d]) => {
  const name = `p_${t}_${d}_${s.slotId}`;
  return `<td class="num"><input name="${name}" value="${esc(m[`${t}|${d}|${s.slotId}`] ?? '')}" style="width:96px;text-align:right;padding:6px;border:1px solid ${bad.has(name) ? '#d64545' : '#cdd3d9'};border-radius:5px"></td>`;
}).join('')}<td><button class="btn sm danger" formaction="/admin/slots/${s.slotId}/delete" onclick="return confirm('Delete slot ${s.startTime}?')">Delete</button></td></tr>`).join('')}
</table><div class="toolbar" style="justify-content:flex-end"><button class="btn">Save prices</button></div></form>
<form class="card form" method="post" action="/admin/slots"><h2>Add time slot</h2>
${slotErr ? `<div class="alert error">${esc(slotErr)}</div>` : ''}
<div class="row"><div><label>Start</label><input type="time" name="start" value="${esc(slotForm.start || '')}"></div>
<div><label>End</label><input type="time" name="end" value="${esc(slotForm.end || '')}"></div></div>
${PRICE_COLS.map(([t, d]) => field(`Price ${t.toLowerCase()} ${d.toLowerCase()}`, `n_${t}_${d}`, slotForm[`n_${t}_${d}`] || '', { attrs: 'inputmode="numeric"' })).join('')}
<button class="btn full">Add slot</button></form></div>`), status);
  },
  savePrices(req, res) {
    const bad = new Set();
    const updates = [];
    for (const s of Pricing.slots()) for (const [t, d] of PRICE_COLS) {
      const name = `p_${t}_${d}_${s.slotId}`;
      const v = int(req.body[name]);
      if (!Number.isInteger(v) || v < 10000 || v > 10000000) bad.add(name); else updates.push([t, s.slotId, d, v]);
    }
    if (bad.size) { req.session.flash = { type: 'error', text: 'Prices must be whole numbers between 10,000 and 10,000,000 VND. Fix the highlighted cells.' }; return PricingController.page(req, res, bad, {}, '', 400); }
    db.transaction(() => updates.forEach((u) => Pricing.setPrice(...u)));
    req.flash('success', 'Prices saved.');
    return res.redirect('/admin/prices');
  },
  addSlot(req, res) {
    const f = req.body;
    const start = String(f.start || ''); const end = String(f.end || '');
    let err = '';
    if (!TIME_RE.test(start) || !TIME_RE.test(end)) err = 'Please enter start and end time (HH:MM).';
    else if (start >= end) err = 'End time must be after start time.';
    else if (Pricing.overlaps(start, end)) err = 'This time overlaps an existing slot.';
    const prices = PRICE_COLS.map(([t, d]) => [t, d, int(f[`n_${t}_${d}`])]);
    if (!err && prices.some(([, , p]) => !Number.isInteger(p) || p < 10000)) err = 'Please enter all four prices (at least 10,000 VND).';
    if (err) return PricingController.page(req, res, new Set(), f, err, 400);
    Pricing.addSlot(start, end, prices);
    req.flash('success', `Time slot ${start} – ${end} added.`);
    return res.redirect('/admin/prices');
  },
  deleteSlot(req, res) {
    const s = Pricing.slotById(req.params.id);
    if (!s) return res.redirect('/admin/prices');
    if (Pricing.slotHasFutureBookings(s.slotId)) req.flash('error', `Slot ${s.startTime} – ${s.endTime} has upcoming bookings and cannot be deleted (BR09).`);
    else if (Pricing.slotInUse(s.slotId)) req.flash('error', `Slot ${s.startTime} – ${s.endTime} appears in past bookings, so it is kept for the booking history.`);
    else { Pricing.deleteSlot(s.slotId); req.flash('success', `Slot ${s.startTime} – ${s.endTime} deleted.`); }
    return res.redirect('/admin/prices');
  },
};

// ------------------------------------------------------------ UC16 Manage promotions
const promoState = (p) => (p.status !== 'ACTIVE' ? 'INACTIVE' : p.endDate < today() ? 'EXPIRED' : p.usageLimit != null && p.usedCount >= p.usageLimit ? 'USED UP' : 'ACTIVE');

const PromotionController = {
  form(action, v = {}, e = {}, title = 'Add promotion') {
    return `<form class="card form" method="post" action="${action}"><h2>${title}</h2>
${field('Code *', 'code', v.code, { errors: e, hint: '3–20 letters or digits, e.g. SUMMER15' })}
<div class="row"><div>${field('Discount % *', 'discountPercent', v.discountPercent, { errors: e })}</div>
<div>${field('Max discount (VND)', 'maxDiscount', v.maxDiscount, { errors: e })}</div></div>
<div class="row"><div>${field('Start date *', 'startDate', v.startDate || today(), { type: 'date', errors: e })}</div>
<div>${field('End date *', 'endDate', v.endDate || addDays(today(), 30), { type: 'date', errors: e })}</div></div>
<div class="row"><div>${field('Usage limit', 'usageLimit', v.usageLimit, { errors: e })}</div>
<div>${select('Status', 'status', v.status || 'ACTIVE', [['ACTIVE', 'Active'], ['INACTIVE', 'Inactive']])}</div></div>
<button class="btn full">${title === 'Add promotion' ? 'Add promotion' : 'Save changes'}</button></form>`;
  },
  read: (b) => ({ code: String(b.code || '').trim().toUpperCase(), discountPercent: int(b.discountPercent), maxDiscount: int(b.maxDiscount),
    startDate: String(b.startDate || ''), endDate: String(b.endDate || ''), usageLimit: int(b.usageLimit), status: b.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE' }),
  validate(v, id = null) {
    const e = {};
    if (!/^[A-Z0-9]{3,20}$/.test(v.code)) e.code = 'Code must be 3–20 letters or digits.';
    else if (Promotion.existsByCode(v.code, id)) e.code = 'This code already exists.';
    if (!Number.isInteger(v.discountPercent) || v.discountPercent < 1 || v.discountPercent > 100) e.discountPercent = 'Discount must be 1–100%.';
    if (!Number.isNaN(v.maxDiscount) && (!Number.isInteger(v.maxDiscount) || v.maxDiscount < 0)) e.maxDiscount = 'Invalid amount.';
    if (!isDate(v.startDate)) e.startDate = 'Invalid date.';
    if (!isDate(v.endDate)) e.endDate = 'Invalid date.';
    else if (v.endDate < v.startDate) e.endDate = 'End date must not be before start date.';
    if (!Number.isNaN(v.usageLimit) && (!Number.isInteger(v.usageLimit) || v.usageLimit < 1)) e.usageLimit = 'Usage limit must be at least 1.';
    return e;
  },
  normalize: (v) => ({ ...v, maxDiscount: Number.isNaN(v.maxDiscount) ? null : v.maxDiscount, usageLimit: Number.isNaN(v.usageLimit) ? null : v.usageLimit }),
  list(req, res, v = {}, e = {}, status = 200) {
    const rows = Promotion.all();
    res.html(layout(req, 'Promotions', `<h1>Manage promotions</h1><div class="cols2" style="grid-template-columns:1.6fr 1fr"><div>
<table class="data"><tr><th>Code</th><th class="num">Discount</th><th>Valid</th><th class="num">Used</th><th>Status</th><th></th></tr>
${rows.map((p) => `<tr><td><b>${esc(p.code)}</b></td><td class="num">${p.discountPercent}%${p.maxDiscount != null ? `<div class="muted">max ${vnd(p.maxDiscount)}</div>` : ''}</td>
<td>${fmtDate(p.startDate)} – ${fmtDate(p.endDate)}</td><td class="num">${p.usedCount}${p.usageLimit != null ? ` / ${p.usageLimit}` : ''}</td>
<td>${badge(promoState(p) === 'USED UP' ? 'FAILED' : promoState(p)).replace('FAILED', 'USED UP')}</td>
<td class="actions"><a class="btn sm gray" href="/admin/promotions/${p.promotionId}/edit">Edit</a>
<form method="post" action="/admin/promotions/${p.promotionId}/toggle"><button class="btn sm ${p.status === 'ACTIVE' ? 'danger' : ''}">${p.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}</button></form></td></tr>`).join('')}</table></div>
${PromotionController.form('/admin/promotions', v, e)}</div>`), status);
  },
  add(req, res) {
    const v = PromotionController.read(req.body);
    const e = PromotionController.validate(v);
    if (hasErrors(e)) return PromotionController.list(req, res, req.body, e, 400);
    Promotion.create(PromotionController.normalize(v));
    req.flash('success', `Promotion ${v.code} has been created.`);
    return res.redirect('/admin/promotions');
  },
  edit(req, res, v = null, e = {}) {
    const p = Promotion.findById(req.params.id);
    if (!p) return res.redirect('/admin/promotions');
    res.html(layout(req, 'Edit promotion', `<div class="narrow">${PromotionController.form(`/admin/promotions/${p.promotionId}`, v || p, e, `Edit ${esc(p.code)}`)}
<p class="small"><a href="/admin/promotions">Back to promotions</a></p></div>`), hasErrors(e) ? 400 : 200);
  },
  update(req, res) {
    const p = Promotion.findById(req.params.id);
    if (!p) return res.redirect('/admin/promotions');
    const v = PromotionController.read(req.body);
    const e = PromotionController.validate(v, p.promotionId);
    if (hasErrors(e)) return PromotionController.edit(req, res, req.body, e);
    Promotion.update(p.promotionId, PromotionController.normalize(v));
    req.flash('success', `Promotion ${v.code} has been updated.`);
    return res.redirect('/admin/promotions');
  },
  toggle(req, res) {
    const p = Promotion.findById(req.params.id);
    if (p) {
      const status = p.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
      Promotion.update(p.promotionId, { ...p, status });
      req.flash('success', `Promotion ${p.code} is now ${status.toLowerCase()}.`);
    }
    res.redirect('/admin/promotions');
  },
};

// ------------------------------------------------------------ UC17 Manage staff accounts
const SHIFTS = [['Morning', 'Morning (06:00–14:00)'], ['Evening', 'Evening (14:00–22:00)'], ['Full day', 'Full day']];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^0\d{9}$/;

const StaffController = {
  form(action, v = {}, e = {}, isNew = true) {
    return `<form class="card form" method="post" action="${action}"><h2>${isNew ? 'Add staff account' : `Edit ${esc(v.fullName)}`}</h2>
${field('Full name *', 'fullName', v.fullName, { errors: e })}
${isNew ? field('Email (sign-in name) *', 'email', v.email, { type: 'email', errors: e, hint: 'Also used to reset the password (UC03)' }) : field('Email (sign-in name)', 'email', v.email, { readonly: true })}
${field('Phone *', 'phone', v.phone, { errors: e })}
${select('Shift', 'shift', v.shift || 'Morning', SHIFTS)}
${isNew ? field('Initial password *', 'password', '', { type: 'password', errors: e, hint: `At least ${cfg.MIN_PASSWORD} characters – give it to the staff member` }) : ''}
<button class="btn full">${isNew ? 'Create account' : 'Save changes'}</button></form>`;
  },
  read: (b) => ({ fullName: String(b.fullName || '').trim(), email: String(b.email || '').trim().toLowerCase(),
    phone: String(b.phone || '').replace(/[\s.-]/g, ''), shift: String(b.shift || 'Morning'), password: String(b.password || '') }),
  list(req, res, v = {}, e = {}, status = 200) {
    const rows = Staff.all();
    res.html(layout(req, 'Staff accounts', `<h1>Manage staff accounts</h1><div class="cols2" style="grid-template-columns:1.6fr 1fr"><div>
<table class="data"><tr><th>Name</th><th>Email</th><th>Phone</th><th>Shift</th><th>Status</th><th></th></tr>
${rows.map((s) => `<tr><td><b>${esc(s.fullName)}</b></td><td>${esc(s.email)}</td><td>${esc(s.phone)}</td><td>${esc(s.shift || '')}</td><td>${badge(s.status)}</td>
<td class="actions"><a class="btn sm gray" href="/admin/staff/${s.staffId}/edit">Edit</a>
<form method="post" action="/admin/staff/${s.staffId}/toggle"><button class="btn sm ${s.status === 'ACTIVE' ? 'danger' : ''}">${s.status === 'ACTIVE' ? 'Lock' : 'Unlock'}</button></form></td></tr>`).join('')}</table>
<p class="muted">Staff accounts are locked instead of deleted, so their booking history is kept.</p></div>
${StaffController.form('/admin/staff', v, e)}</div>`), status);
  },
  add(req, res) {
    const v = StaffController.read(req.body);
    const e = {};
    if (!v.fullName) e.fullName = 'Please enter the full name.';
    if (!EMAIL_RE.test(v.email)) e.email = 'Please enter a valid email.';
    else if (Account.existsByEmail(v.email)) e.email = 'This email is already used by another account.'; // Account.email, all roles
    if (!PHONE_RE.test(v.phone)) e.phone = 'Phone number must have 10 digits and start with 0.';
    else if (Staff.phoneUsed(v.phone)) e.phone = 'This phone number is already used.';
    if (v.password.length < cfg.MIN_PASSWORD) e.password = `Password must have at least ${cfg.MIN_PASSWORD} characters.`;
    if (hasErrors(e)) return StaffController.list(req, res, v, e, 400);
    db.transaction(() => {
      const account = Account.create(v.email, hashPassword(v.password), 'STAFF');
      Staff.create(account.accountId, v.fullName, v.phone, v.shift);
    });
    req.flash('success', `Staff account for ${v.fullName} has been created.`);
    return res.redirect('/admin/staff');
  },
  edit(req, res, v = null, e = {}) {
    const s = Staff.findById(req.params.id);
    if (!s) return res.redirect('/admin/staff');
    res.html(layout(req, 'Edit staff', `<div class="narrow">${StaffController.form(`/admin/staff/${s.staffId}`, v ? { ...s, ...v } : s, e, false)}
<p class="small"><a href="/admin/staff">Back to staff</a></p></div>`), hasErrors(e) ? 400 : 200);
  },
  update(req, res) {
    const s = Staff.findById(req.params.id);
    if (!s) return res.redirect('/admin/staff');
    const v = StaffController.read(req.body);
    const e = {};
    if (!v.fullName) e.fullName = 'Please enter the full name.';
    if (!PHONE_RE.test(v.phone)) e.phone = 'Phone number must have 10 digits and start with 0.';
    else if (Staff.phoneUsed(v.phone, s.staffId)) e.phone = 'This phone number is already used.';
    if (hasErrors(e)) return StaffController.edit(req, res, v, e);
    Staff.update(s.staffId, v.fullName, v.phone, v.shift);
    req.flash('success', `${v.fullName} has been updated.`);
    return res.redirect('/admin/staff');
  },
  toggle(req, res) {
    const s = Staff.findById(req.params.id);
    if (s) {
      const status = s.status === 'ACTIVE' ? 'LOCKED' : 'ACTIVE';
      Staff.setAccountStatus(s.accountId, status);
      req.flash('success', `${s.fullName}'s account is now ${status.toLowerCase()}.`);
    }
    res.redirect('/admin/staff');
  },
};

// ------------------------------------------------------------ UC18 View revenue report
const ReportController = {
  range(req) {
    let from = isDate(req.query.from) ? req.query.from : today().slice(0, 8) + '01';
    let to = isDate(req.query.to) ? req.query.to : today();
    if (from > to) [from, to] = [to, from];
    return { from, to };
  },
  data({ from, to }) {
    // Revenue = money collected (Payment.amount, after discount) minus refunds (Payment.refundAmount), by payment date.
    // Occupancy and court figures use Booking.playDate.
    const PLAYED = "('CONFIRMED','CHECKED_IN','COMPLETED')";
    const COLLECTED = "('SUCCESS','PARTIALLY_REFUNDED','REFUNDED')";
    const byDay = db.prepare(`SELECT date(paidAt) AS day, SUM(amount) AS income, SUM(refundAmount) AS refunds, SUM(amount - refundAmount) AS net
      FROM Payment WHERE status IN ${COLLECTED} AND date(paidAt) BETWEEN ? AND ? GROUP BY day ORDER BY day`).all(from, to);
    const byChannel = db.prepare(`SELECT b.channel, p.method, SUM(p.amount - p.refundAmount) AS net, COUNT(DISTINCT b.bookingId) AS bookings
      FROM Payment p JOIN Booking b ON b.bookingId = p.bookingId
      WHERE p.status IN ${COLLECTED} AND date(p.paidAt) BETWEEN ? AND ? GROUP BY b.channel, p.method ORDER BY net DESC`).all(from, to);
    const byCourt = db.prepare(`SELECT c.name, c.courtType, COUNT(d.detailId) AS slots, COALESCE(SUM(d.price),0) AS gross
      FROM Court c LEFT JOIN (BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId AND b.playDate BETWEEN ? AND ? AND b.status IN ${PLAYED})
        ON d.courtId = c.courtId
      GROUP BY c.courtId ORDER BY gross DESC`).all(from, to);
    const days = Math.round((new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 864e5) + 1;
    const capacity = db.prepare("SELECT COUNT(*) n FROM Court WHERE status = 'AVAILABLE'").get().n * Pricing.slots().length * days;
    const booked = byCourt.reduce((s, c) => s + c.slots, 0);
    const peak = db.prepare(`SELECT t.startTime, COUNT(*) n FROM BookingDetail d JOIN TimeSlot t ON t.slotId = d.slotId
      JOIN Booking b ON b.bookingId = d.bookingId
      WHERE b.playDate BETWEEN ? AND ? AND b.status IN ${PLAYED}
      GROUP BY t.startTime ORDER BY n DESC LIMIT 3`).all(from, to);
    return { byDay, byChannel, byCourt, capacity, booked, peak, net: byDay.reduce((s, d) => s + d.net, 0),
      refunds: byDay.reduce((s, d) => s + d.refunds, 0) };
  },
  show(req, res) {
    const r = ReportController.range(req);
    const d = ReportController.data(r);
    const maxDay = Math.max(1, ...d.byDay.map((x) => x.net));
    const occ = d.capacity ? Math.round(d.booked * 1000 / d.capacity) / 10 : 0;
    res.html(layout(req, 'Revenue report', `<h1>Revenue report</h1>
<form class="toolbar" method="get" action="/admin/reports"><div><label>From</label><input type="date" name="from" value="${r.from}"></div>
<div><label>To</label><input type="date" name="to" value="${r.to}"></div><button class="btn gray">View</button>
<a class="btn" href="/admin/reports.csv?from=${r.from}&to=${r.to}">Export to Excel (CSV)</a></form>
<div class="grid"><div class="card stat"><b>${vnd(d.net)}</b><span>Net revenue</span></div>
<div class="card stat"><b>${vnd(d.refunds)}</b><span>Refunds</span></div>
<div class="card stat"><b>${occ}%</b><span>Occupancy (${d.booked} / ${d.capacity} slots)</span></div>
<div class="card stat"><b>${d.peak.map((p) => p.startTime).join(', ') || '–'}</b><span>Busiest start times</span></div></div>
<div class="cols2" style="margin-top:18px"><div><h2>Revenue by day</h2>
${d.byDay.length ? `<table class="data"><tr><th>Date</th><th class="num">Income</th><th class="num">Refunds</th><th class="num">Net</th><th style="width:30%"></th></tr>
${d.byDay.map((x) => `<tr><td>${weekday(x.day)} ${fmtDate(x.day)}</td><td class="num">${vnd(x.income)}</td><td class="num">${x.refunds ? '-' + vnd(x.refunds) : '–'}</td>
<td class="num"><b>${vnd(x.net)}</b></td><td><div class="bar"><span style="width:${Math.max(0, Math.round(x.net * 100 / maxDay))}%"></span></div></td></tr>`).join('')}</table>`
    : '<div class="card">No revenue in this period.</div>'}</div>
<div><h2>By channel &amp; method</h2><table class="data"><tr><th>Channel</th><th>Method</th><th class="num">Bookings</th><th class="num">Net</th></tr>
${d.byChannel.map((x) => `<tr><td>${x.channel === 'WALK_IN' ? 'Walk-in' : 'Online'}</td><td>${x.method}</td><td class="num">${x.bookings}</td><td class="num">${vnd(x.net)}</td></tr>`).join('')}</table>
<h2>By court (by play date)</h2><table class="data"><tr><th>Court</th><th class="num">Slots</th><th class="num">Gross value</th></tr>
${d.byCourt.map((x) => `<tr><td>${esc(x.name)} <span class="muted">${x.courtType.toLowerCase()}</span></td><td class="num">${x.slots}</td><td class="num">${vnd(x.gross)}</td></tr>`).join('')}</table></div></div>`));
  },
  csv(req, res) {
    const r = ReportController.range(req);
    const d = ReportController.data(r);
    const lines = [['Date', 'Income (VND)', 'Refunds (VND)', 'Net (VND)'], ...d.byDay.map((x) => [x.day, x.income, x.refunds, x.net]),
      [], ['Total', '', d.refunds, d.net], [], ['Court', 'Slots booked', 'Gross value (VND)'], ...d.byCourt.map((x) => [x.name, x.slots, x.gross])];
    const body = '﻿' + lines.map((l) => l.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    res.download(`picklehub_revenue_${r.from}_${r.to}.csv`, body);
  },
};

module.exports = function register(app) {
  app.get('/admin', OWNER, fresh, dashboard);

  app.get('/admin/courts', OWNER, (req, res) => CourtController.list(req, res));
  app.post('/admin/courts', OWNER, CourtController.add);
  app.get('/admin/courts/:id/edit', OWNER, (req, res) => CourtController.edit(req, res));
  app.post('/admin/courts/:id', OWNER, CourtController.update);
  app.post('/admin/courts/:id/delete', OWNER, CourtController.remove);

  app.get('/admin/prices', OWNER, (req, res) => PricingController.page(req, res));
  app.post('/admin/prices', OWNER, PricingController.savePrices);
  app.post('/admin/slots', OWNER, PricingController.addSlot);
  app.post('/admin/slots/:id/delete', OWNER, PricingController.deleteSlot);

  app.get('/admin/promotions', OWNER, (req, res) => PromotionController.list(req, res));
  app.post('/admin/promotions', OWNER, PromotionController.add);
  app.get('/admin/promotions/:id/edit', OWNER, (req, res) => PromotionController.edit(req, res));
  app.post('/admin/promotions/:id', OWNER, PromotionController.update);
  app.post('/admin/promotions/:id/toggle', OWNER, PromotionController.toggle);

  app.get('/admin/staff', OWNER, (req, res) => StaffController.list(req, res));
  app.post('/admin/staff', OWNER, StaffController.add);
  app.get('/admin/staff/:id/edit', OWNER, (req, res) => StaffController.edit(req, res));
  app.post('/admin/staff/:id', OWNER, StaffController.update);
  app.post('/admin/staff/:id/toggle', OWNER, StaffController.toggle);

  app.get('/admin/reports', OWNER, fresh, ReportController.show);
  app.get('/admin/reports.csv', OWNER, ReportController.csv);
};
