// Owner operations and reporting (UC14–UC18).
const db = require('../core/db');
const { layout, esc, vnd, badge, select, field } = require('../core/view');
const { requireRole, hashPassword } = require('../core/auth');
const { today, isDate, addDays, fmtDate, weekday, pad } = require('../core/time');
const { buildXlsx } = require('../core/xlsx');
const cfg = require('../core/config');
const Court = require('../models/Court');
const Pricing = require('../models/Pricing');
const Promotion = require('../models/Promotion');
const Staff = require('../models/Staff');
const Account = require('../models/Account');
const Booking = require('../models/Booking');

const OWNER = requireRole('OWNER');
const fresh = (req, res, next) => {
  Booking.refreshStatuses();
  return next();
};
const hasErrors = (e) => Object.keys(e).length > 0;
function parseWholeNumber(value) {
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value.trim())) return NaN;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : NaN;
}

function parseVnd(value) {
  if (typeof value !== 'string') return NaN;
  const amount = value.trim();
  // Accept consistently grouped thousands without interpreting decimals as VND.
  if (/^\d{1,3}([.,   ])\d{3}(?:\1\d{3})*$/.test(amount)) {
    return parseWholeNumber(amount.replace(/[.,   ]/g, ''));
  }
  return parseWholeNumber(amount);
}

// Dashboard
function dashboard(req, res) {
  const one = (sql, ...p) => db.prepare(sql).get(...p).n;
  const monthStart = today().slice(0, 8) + '01';
  const nextMonth = addDays(monthStart, 32).slice(0, 8) + '01';
  const recent = db
    .prepare(
      `SELECT b.*, c.fullName FROM Booking b LEFT JOIN Customer c ON c.customerId = b.customerId
     ORDER BY b.bookingId DESC LIMIT 8`
    )
    .all();
  res.html(
    layout(
      req,
      'Dashboard',
      `<h1>Owner dashboard</h1><p class="sub">${weekday(today())} ${fmtDate(today())}</p>
<div class="grid">
<div class="card stat"><b>${vnd(
        one(
          "SELECT COALESCE(SUM(p.amount - p.refundAmount),0) n FROM Payment p JOIN Booking b ON b.bookingId = p.bookingId WHERE p.status IN ('SUCCESS','PARTIALLY_REFUNDED') AND b.playDate >= ? AND b.playDate < ?",
          monthStart,
          nextMonth
        )
      )}</b><span>Net revenue this month</span></div>
<div class="card stat"><b>${one("SELECT COUNT(*) n FROM Booking WHERE playDate = ? AND status IN ('CONFIRMED','CHECKED_IN','COMPLETED')", today())}</b><span>Bookings today</span></div>
<div class="card stat"><b>${one("SELECT COUNT(*) n FROM Court WHERE status = 'AVAILABLE'")} / ${one('SELECT COUNT(*) n FROM Court')}</b><span>Courts open</span></div>
<div class="card stat"><b>${one('SELECT COUNT(*) n FROM Customer')}</b><span>Customers</span></div></div>
<h2>Latest bookings</h2><table class="data"><tr><th>#</th><th>Customer</th><th>Channel</th><th class="num">Amount</th><th>Status</th></tr>
${recent
  .map(
    (
      b
    ) => `<tr><td>#${b.bookingId}</td><td>${esc(b.fullName || b.guestName || '')}</td><td>${b.channel === 'WALK_IN' ? 'Walk-in' : 'Online'}</td>
<td class="num">${vnd(b.totalAmount - b.discountAmount)}</td><td>${badge(b.status)}</td></tr>`
  )
  .join('')}</table>`
    )
  );
}

// UC14 Manage courts
const COURT_TYPES = [
  ['INDOOR', 'Indoor'],
  ['OUTDOOR', 'Outdoor'],
];
const COURT_STATUS = [
  ['AVAILABLE', 'Available'],
  ['MAINTENANCE', 'Maintenance'],
  ['INACTIVE', 'Inactive'],
];

const CourtUI = {
  form(action, v = {}, errors = {}, title = 'Add court') {
    return `<form class="card form" method="post" action="${action}"><h2>${title}</h2>
${field('Court name *', 'name', v.name, { errors })}
${select('Court type', 'courtType', v.courtType || 'INDOOR', COURT_TYPES, { errors })}
${select('Status', 'status', v.status || 'AVAILABLE', COURT_STATUS, { errors })}
${field('Image URL', 'imageUrl', v.imageUrl, { errors, hint: 'Optional court image URL' })}
<label for="description">Description</label><textarea id="description" name="description" rows="3">${esc(v.description || '')}</textarea>
<button class="btn full">${title === 'Add court' ? 'Add court' : 'Save changes'}</button></form>`;
  },
  list(req, f, courts, v, errors) {
    return layout(
      req,
      'Manage courts',
      `<h1>Manage courts</h1>
<form class="toolbar" method="get" action="/admin/courts">
<div><label>Keyword</label><input name="keyword" value="${esc(f.keyword)}" placeholder="Name or description"></div>
<div>${select('Court type', 'courtType', f.courtType, [['', 'All types'], ...COURT_TYPES])}</div>
<div>${select('Status', 'status', f.status, [['', 'All statuses'], ...COURT_STATUS])}</div>
<button class="btn gray">Search</button></form>
<div class="cols2" style="grid-template-columns:1.6fr 1fr"><div>
${
  courts.length
    ? `<table class="data"><tr><th>Court</th><th>Type</th><th>Status</th><th>Rating</th><th></th></tr>
${courts
  .map(
    (
      c
    ) => `<tr><td><b>${esc(c.name)}</b><div class="muted">${esc(c.description)}</div></td><td>${c.courtType}</td><td>${badge(c.status)}</td>
<td>${c.reviewCount ? `${c.avgRating} ★ (${c.reviewCount})` : '–'}</td>
<td class="actions"><a class="btn sm gray" href="/admin/courts/${c.courtId}/edit">Edit</a>
<form method="post" action="/admin/courts/${c.courtId}/delete" onsubmit="return confirm('Set this court to INACTIVE?')"><button class="btn sm danger">Delete</button></form></td></tr>`
  )
  .join('')}</table>`
    : '<div class="card">No courts found</div>'
}</div>
${CourtUI.form('/admin/courts', v, errors)}</div>`
    );
  },
};

const CourtController = {
  read: (b) => ({
    name: String(b.name || '').trim(),
    courtType: String(b.courtType || '').trim(),
    status: String(b.status || '').trim(),
    description: String(b.description || '').trim(),
    imageUrl: String(b.imageUrl || '').trim(),
  }),
  validate(v, id = null) {
    const e = {};
    if (!v.name) e.name = 'Please enter the court name.';
    else if (Court.existsByName(v.name, id)) e.name = 'Court name already exists.';
    if (!['INDOOR', 'OUTDOOR'].includes(v.courtType)) e.courtType = 'Invalid court type.';
    if (!['AVAILABLE', 'MAINTENANCE', 'INACTIVE'].includes(v.status)) e.status = 'Invalid status.';
    return e;
  },
  list(req, res, v = {}, errors = {}, status = 200) {
    const f = {
      keyword: String(req.query.keyword ?? req.query.name ?? ''),
      courtType: String(req.query.courtType || ''),
      status: String(req.query.status || ''),
    };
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
    if (!c) {
      req.flash('error', 'Court no longer exists.');
      return res.redirect('/admin/courts');
    }
    res.html(
      layout(
        req,
        'Edit court',
        `<div class="narrow">${CourtUI.form(`/admin/courts/${c.courtId}`, v || c, errors, `Edit ${esc(c.name)}`)}
<p class="small"><a href="/admin/courts">Back to courts</a></p></div>`
      ),
      hasErrors(errors) ? 400 : 200
    );
  },
  update(req, res) {
    const c = Court.findById(req.params.id);
    if (!c) {
      req.flash('error', 'Court no longer exists.');
      return res.redirect('/admin/courts');
    }
    const v = CourtController.read(req.body);
    const e = CourtController.validate(v, c.courtId);
    if (hasErrors(e)) return CourtController.edit(req, res, v, e);
    Court.update(c.courtId, v);
    req.flash('success', `${v.name} has been updated.`);
    return res.redirect('/admin/courts');
  },
  remove(req, res) {
    const c = Court.findById(req.params.id);
    if (!c) {
      req.flash('error', 'Court no longer exists.');
      return res.redirect('/admin/courts');
    }
    if (c.status === 'INACTIVE') {
      req.flash('error', 'Court is already inactive.');
    } else if (Court.hasFutureBookings(c.courtId)) {
      req.flash(
        'error',
        `${c.name} has future bookings and cannot be deleted. Set status to INACTIVE through Update instead (BR09).`
      );
    } else {
      Court.setStatus(c.courtId, 'INACTIVE');
      req.flash('success', `${c.name} has been set to INACTIVE.`);
    }
    return res.redirect('/admin/courts');
  },
};

// UC15 Manage pricing & time slots
const PRICE_COLS = [
  ['INDOOR', 'WEEKDAY'],
  ['INDOOR', 'WEEKEND'],
  ['OUTDOOR', 'WEEKDAY'],
  ['OUTDOOR', 'WEEKEND'],
];
const DAY_TYPES = [
  ['WEEKDAY', 'Weekday'],
  ['WEEKEND', 'Weekend'],
];
const HOUR_RE = /^(0[6-9]|1\d|2[01]):00$/;

function parseHourSlot(startRaw, endRaw = '') {
  const start = String(startRaw || '').trim();
  const endIn = String(endRaw || '').trim();
  if (!HOUR_RE.test(start)) {
    return { error: 'Invalid time slot: start time must be on the hour between 06:00 and 21:00.' };
  }
  const expectedEnd = `${pad(Number(start.slice(0, 2)) + 1)}:00`;
  if (endIn && endIn !== expectedEnd) {
    return {
      error: `Invalid time slot: end time must be ${expectedEnd} (1-hour slot within 06:00–22:00).`,
    };
  }
  return { start, end: expectedEnd };
}

const PricingController = {
  page(
    req,
    res,
    bad = new Set(),
    slotForm = {},
    slotErr = '',
    ruleForm = {},
    ruleErrors = {},
    status = 200
  ) {
    const slots = Pricing.slots();
    const m = Pricing.matrix();
    const f = {
      courtType: String(req.query.courtType || ''),
      dayType: String(req.query.dayType || ''),
      slotId: String(req.query.slotId || ''),
    };
    const rules = Pricing.searchRules(f);
    res.html(
      layout(
        req,
        'Pricing & time slots',
        `<h1>Pricing &amp; time slots</h1>
<p class="sub">Fixed 1-hour slots (06:00–22:00). Prices are per slot in VND. Weekend = Saturday and Sunday.</p>

<h2>Time slots &amp; price matrix</h2>
<div class="cols2" style="grid-template-columns:2fr 1fr"><form method="post" action="/admin/prices">
<table class="data"><tr><th>Time slot</th>${PRICE_COLS.map(([t, d]) => `<th class="num">${t.toLowerCase()}<br>${d.toLowerCase()}</th>`).join('')}<th></th></tr>
${slots
  .map(
    (s) => `<tr><td><b>${s.startTime} – ${s.endTime}</b></td>${PRICE_COLS.map(([t, d]) => {
      const name = `p_${t}_${d}_${s.slotId}`;
      return `<td class="num"><input name="${name}" value="${esc(m[`${t}|${d}|${s.slotId}`] ?? '')}" style="width:92px;text-align:right;padding:6px;border:1px solid ${bad.has(name) ? '#d64545' : '#cdd3d9'};border-radius:5px"></td>`;
    }).join(
      ''
    )}<td class="actions"><a class="btn sm gray" href="/admin/slots/${s.slotId}/edit">Edit</a>
<button class="btn sm danger" formaction="/admin/slots/${s.slotId}/delete" onclick="return confirm('Delete slot ${s.startTime}?')">Delete</button></td></tr>`
  )
  .join('')}
</table><div class="toolbar" style="justify-content:flex-end"><button class="btn">Save prices</button></div></form>

<form class="card form" method="post" action="/admin/slots"><h2>Add time slot</h2>
${slotErr ? `<div class="alert error">${esc(slotErr)}</div>` : ''}
<div class="row"><div><label>Start (06:00–21:00)</label><input type="time" name="start" value="${esc(slotForm.start || '')}" step="3600"></div>
<div><label>End (auto +1h)</label><input type="time" name="end" value="${esc(slotForm.end || '')}" step="3600"></div></div>
<p class="hint">Initial prices below are optional (or add price rules individually below).</p>
${PRICE_COLS.map(([t, d]) => field(`Price ${t.toLowerCase()} ${d.toLowerCase()}`, `n_${t}_${d}`, slotForm[`n_${t}_${d}`] || '', { attrs: 'inputmode="numeric"' })).join('')}
<button class="btn full">Add slot</button></form></div>

<h2 style="margin-top:24px">Price rules (Search / Add / Update / Delete)</h2>
<form class="toolbar" method="get" action="/admin/prices">
<div>${select('Court type', 'courtType', f.courtType, [['', 'All types'], ...COURT_TYPES])}</div>
<div>${select('Day type', 'dayType', f.dayType, [['', 'All days'], ...DAY_TYPES])}</div>
<div>${select('Time slot', 'slotId', f.slotId, [['', 'All slots'], ...slots.map((s) => [s.slotId, `${s.startTime} – ${s.endTime}`])])}</div>
<button class="btn gray">Search</button></form>
<div class="cols2" style="grid-template-columns:1.6fr 1fr"><div>
${
  rules.length
    ? `<table class="data"><tr><th>Court type</th><th>Time slot</th><th>Day type</th><th class="num">Price</th><th></th></tr>
${rules
  .map(
    (
      r
    ) => `<tr><td>${r.courtType}</td><td>${r.startTime} – ${r.endTime}</td><td>${r.dayType}</td><td class="num">${vnd(r.pricePerSlot)}</td>
<td class="actions"><a class="btn sm gray" href="/admin/prices/rules/${r.priceRuleId}/edit">Edit</a>
<form method="post" action="/admin/prices/rules/${r.priceRuleId}/delete" onsubmit="return confirm('Delete this price rule?')"><button class="btn sm danger">Delete</button></form></td></tr>`
  )
  .join('')}</table>`
    : '<div class="card">No records found</div>'
}</div>
<form class="card form" method="post" action="/admin/prices/rules"><h2>Add price rule</h2>
${select('Court type', 'courtType', ruleForm.courtType || 'INDOOR', COURT_TYPES, { errors: ruleErrors })}
${select(
  'Time slot',
  'slotId',
  ruleForm.slotId || (slots[0]?.slotId ?? ''),
  slots.map((s) => [s.slotId, `${s.startTime} – ${s.endTime}`]),
  { errors: ruleErrors }
)}
${select('Day type', 'dayType', ruleForm.dayType || 'WEEKDAY', DAY_TYPES, { errors: ruleErrors })}
${field('Price per slot (VND) *', 'pricePerSlot', ruleForm.pricePerSlot || '', { errors: ruleErrors, attrs: 'inputmode="numeric"' })}
<button class="btn full">Add price rule</button></form></div>`
      ),
      status
    );
  },

  savePrices(req, res) {
    const bad = new Set();
    const updates = [];
    for (const s of Pricing.slots())
      for (const [t, d] of PRICE_COLS) {
        const name = `p_${t}_${d}_${s.slotId}`;
        const raw = req.body[name] ?? '';
        if (typeof raw === 'string' && !raw.trim()) continue; // allow slots without all 4 prices set yet
        const v = parseVnd(raw);
        if (!Number.isInteger(v) || v <= 0) bad.add(name);
        else updates.push([t, s.slotId, d, v]);
      }
    if (bad.size) {
      req.session.flash = {
        type: 'error',
        text: 'Price per slot must be a positive whole number (VND). Fix the highlighted cells.',
      };
      return PricingController.page(req, res, bad, {}, '', {}, {}, 400);
    }
    db.transaction(() => updates.forEach((u) => Pricing.setPrice(...u)));
    req.flash('success', 'Prices saved.');
    return res.redirect('/admin/prices');
  },

  addSlot(req, res) {
    const f = req.body;
    const parsed = parseHourSlot(f.start, f.end);
    let err = parsed.error || '';
    if (!err && Pricing.slotExistsByStart(parsed.start)) err = 'Time slot already exists.';
    const rawPrices = PRICE_COLS.map(([t, d]) => [t, d, f[`n_${t}_${d}`] ?? '']);
    const hasAnyPrice = rawPrices.some(([, , raw]) => typeof raw !== 'string' || raw.trim() !== '');
    const prices = [];
    if (!err && hasAnyPrice) {
      for (const [t, d, raw] of rawPrices) {
        const p = parseVnd(raw);
        if (!Number.isInteger(p) || p <= 0) {
          err = 'Please enter valid positive prices for all four price cells (or leave all blank).';
          break;
        }
        prices.push([t, d, p]);
      }
    }
    if (err) return PricingController.page(req, res, new Set(), f, err, {}, {}, 400);
    Pricing.addSlot(parsed.start, parsed.end, prices);
    req.flash('success', `Time slot ${parsed.start} – ${parsed.end} added.`);
    return res.redirect('/admin/prices');
  },

  editSlot(req, res, form = null, err = '') {
    const s = Pricing.slotById(req.params.id);
    if (!s) {
      req.flash('error', 'Time slot no longer exists.');
      return res.redirect('/admin/prices');
    }
    const v = form || { start: s.startTime, end: s.endTime };
    res.html(
      layout(
        req,
        'Edit time slot',
        `<div class="narrow"><form class="card form" method="post" action="/admin/slots/${s.slotId}">
<h2>Edit time slot ${s.startTime} – ${s.endTime}</h2>
${err ? `<div class="alert error">${esc(err)}</div>` : ''}
<div class="row"><div><label>Start (06:00–21:00)</label><input type="time" name="start" value="${esc(v.start || '')}" step="3600"></div>
<div><label>End (auto +1h)</label><input type="time" name="end" value="${esc(v.end || '')}" step="3600"></div></div>
<button class="btn full">Save changes</button></form>
<p class="small"><a href="/admin/prices">Back to pricing &amp; time slots</a></p></div>`
      ),
      err ? 400 : 200
    );
  },

  updateSlot(req, res) {
    const s = Pricing.slotById(req.params.id);
    if (!s) {
      req.flash('error', 'Time slot no longer exists.');
      return res.redirect('/admin/prices');
    }
    const parsed = parseHourSlot(req.body.start, req.body.end);
    if (parsed.error) return PricingController.editSlot(req, res, req.body, parsed.error);
    if (Pricing.slotExistsByStart(parsed.start, s.slotId)) {
      return PricingController.editSlot(req, res, req.body, 'Time slot already exists.');
    }
    if (parsed.start !== s.startTime && Pricing.slotInUse(s.slotId)) {
      return PricingController.editSlot(
        req,
        res,
        req.body,
        'Cannot update time of a slot that bookings already reference.'
      );
    }
    Pricing.updateSlot(s.slotId, parsed.start, parsed.end);
    req.flash('success', `Time slot updated to ${parsed.start} – ${parsed.end}.`);
    return res.redirect('/admin/prices');
  },

  deleteSlot(req, res) {
    const s = Pricing.slotById(req.params.id);
    if (!s) {
      req.flash('error', 'Time slot no longer exists.');
      return res.redirect('/admin/prices');
    }
    if (Pricing.slotHasFutureBookings(s.slotId)) {
      req.flash(
        'error',
        `Slot ${s.startTime} – ${s.endTime} has upcoming bookings and cannot be deleted (BR09).`
      );
    } else if (Pricing.slotInUse(s.slotId)) {
      req.flash(
        'error',
        `Slot ${s.startTime} – ${s.endTime} is referenced by existing bookings and cannot be deleted (BR09).`
      );
    } else {
      Pricing.deleteSlot(s.slotId);
      req.flash('success', `Slot ${s.startTime} – ${s.endTime} deleted.`);
    }
    return res.redirect('/admin/prices');
  },

  readRule: (b) => ({
    courtType: String(b.courtType || '').trim(),
    slotId: Number(b.slotId),
    dayType: String(b.dayType || '').trim(),
    pricePerSlot: parseVnd(b.pricePerSlot),
  }),

  validateRule(v, excludeId = null) {
    const e = {};
    if (!['INDOOR', 'OUTDOOR'].includes(v.courtType)) e.courtType = 'Invalid court type.';
    if (!Number.isInteger(v.slotId) || !Pricing.slotById(v.slotId)) e.slotId = 'Unknown time slot.';
    if (!['WEEKDAY', 'WEEKEND'].includes(v.dayType)) e.dayType = 'Invalid day type.';
    if (!Number.isInteger(v.pricePerSlot) || v.pricePerSlot <= 0)
      e.pricePerSlot = 'Price per slot must be greater than 0.';
    if (!hasErrors(e) && Pricing.ruleExists(v.courtType, v.slotId, v.dayType, excludeId)) {
      e.pricePerSlot = 'Price rule already exists.';
    }
    return e;
  },

  addRule(req, res) {
    const v = PricingController.readRule(req.body);
    const e = PricingController.validateRule(v);
    if (hasErrors(e)) return PricingController.page(req, res, new Set(), {}, '', req.body, e, 400);
    Pricing.createRule(v);
    req.flash('success', 'Price rule has been added.');
    return res.redirect('/admin/prices');
  },

  editRule(req, res, form = null, errors = {}) {
    const r = Pricing.ruleById(req.params.id);
    if (!r) {
      req.flash('error', 'Price rule no longer exists.');
      return res.redirect('/admin/prices');
    }
    const v = form || r;
    const slots = Pricing.slots();
    res.html(
      layout(
        req,
        'Edit price rule',
        `<div class="narrow"><form class="card form" method="post" action="/admin/prices/rules/${r.priceRuleId}">
<h2>Edit price rule</h2>
${select('Court type', 'courtType', v.courtType, COURT_TYPES, { errors })}
${select(
  'Time slot',
  'slotId',
  v.slotId,
  slots.map((s) => [s.slotId, `${s.startTime} – ${s.endTime}`]),
  { errors }
)}
${select('Day type', 'dayType', v.dayType, DAY_TYPES, { errors })}
${field('Price per slot (VND) *', 'pricePerSlot', v.pricePerSlot, { errors, attrs: 'inputmode="numeric"' })}
<button class="btn full">Save changes</button></form>
<p class="small"><a href="/admin/prices">Back to pricing &amp; time slots</a></p></div>`
      ),
      hasErrors(errors) ? 400 : 200
    );
  },

  updateRule(req, res) {
    const r = Pricing.ruleById(req.params.id);
    if (!r) {
      req.flash('error', 'Price rule no longer exists.');
      return res.redirect('/admin/prices');
    }
    const v = PricingController.readRule(req.body);
    const e = PricingController.validateRule(v, r.priceRuleId);
    if (hasErrors(e)) return PricingController.editRule(req, res, req.body, e);
    Pricing.updateRule(r.priceRuleId, v);
    req.flash('success', 'Price rule has been updated.');
    return res.redirect('/admin/prices');
  },

  deleteRule(req, res) {
    const r = Pricing.ruleById(req.params.id);
    if (!r) {
      req.flash('error', 'Price rule no longer exists.');
      return res.redirect('/admin/prices');
    }
    Pricing.deleteRule(r.priceRuleId);
    req.flash('success', 'Price rule has been deleted.');
    return res.redirect('/admin/prices');
  },
};

// UC16 Manage promotions
const promoState = (p) =>
  p.status !== 'ACTIVE'
    ? 'INACTIVE'
    : p.endDate < today()
      ? 'EXPIRED'
      : p.usedCount >= p.usageLimit
        ? 'USED UP'
        : 'ACTIVE';

const PromotionController = {
  form(action, v = {}, e = {}, title = 'Add promotion', existing = null) {
    const codeLocked = existing && existing.usedCount > 0;
    return `<form class="card form" method="post" action="${action}"><h2>${title}</h2>
${field('Code *', 'code', v.code, { errors: e, hint: codeLocked ? 'Code cannot change after use (usedCount > 0)' : '3–30 letters, digits, _ or -, e.g. SUMMER15' })}
<div class="row"><div>${field('Discount % *', 'discountPercent', v.discountPercent, { errors: e })}</div>
<div>${field('Max discount (VND) *', 'maxDiscount', v.maxDiscount, { errors: e })}</div></div>
<div class="row"><div>${field('Start date *', 'startDate', v.startDate || today(), { type: 'date', errors: e })}</div>
<div>${field('End date *', 'endDate', v.endDate || addDays(today(), 30), { type: 'date', errors: e })}</div></div>
<div class="row"><div>${field('Usage limit *', 'usageLimit', v.usageLimit, { errors: e })}</div>
<div>${select(
      'Status',
      'status',
      v.status || 'ACTIVE',
      [
        ['ACTIVE', 'Active'],
        ['INACTIVE', 'Inactive'],
      ],
      { errors: e }
    )}</div></div>
<button class="btn full">${title === 'Add promotion' ? 'Add promotion' : 'Save changes'}</button></form>`;
  },
  read: (b) => ({
    code: String(b.code || '')
      .trim()
      .toUpperCase(),
    discountPercent: parseWholeNumber(b.discountPercent),
    maxDiscount: parseVnd(b.maxDiscount),
    startDate: String(b.startDate || '').trim(),
    endDate: String(b.endDate || '').trim(),
    usageLimit: parseWholeNumber(b.usageLimit),
    status: String(b.status || '').trim(),
  }),
  validate(v, existing = null) {
    const e = {};
    const id = existing ? existing.promotionId : null;
    if (!/^[A-Z0-9_-]{3,30}$/.test(v.code)) e.code = 'Code must be 3–30 letters, digits, _ or -.';
    else if (existing && existing.usedCount > 0 && v.code !== existing.code)
      e.code = 'Code cannot change after use.';
    else if (Promotion.existsByCode(v.code, id)) e.code = 'Promotion code already exists.';

    if (!Number.isInteger(v.discountPercent) || v.discountPercent < 1 || v.discountPercent > 100) {
      e.discountPercent = 'Discount percent must be 1..100.';
    }
    if (!Number.isInteger(v.maxDiscount) || v.maxDiscount <= 0) {
      e.maxDiscount = 'Max discount must be greater than 0.';
    }
    if (!isDate(v.startDate)) e.startDate = 'Invalid start date.';
    if (!isDate(v.endDate)) e.endDate = 'Invalid end date.';
    else if (isDate(v.startDate) && v.endDate < v.startDate)
      e.endDate = 'End date must not be before start date.';

    if (!Number.isInteger(v.usageLimit) || v.usageLimit < 1) {
      e.usageLimit = 'Usage limit must be at least 1.';
    } else if (existing && v.usageLimit < existing.usedCount) {
      e.usageLimit = `Usage limit must be at least ${existing.usedCount}.`;
    }
    if (!['ACTIVE', 'INACTIVE'].includes(v.status)) e.status = 'Invalid status.';
    return e;
  },
  list(req, res, v = {}, e = {}, status = 200) {
    const f = { keyword: String(req.query.keyword || ''), status: String(req.query.status || '') };
    const rows = Promotion.search(f);
    res.html(
      layout(
        req,
        'Promotions',
        `<h1>Manage promotions</h1>
<form class="toolbar" method="get" action="/admin/promotions">
<div><label>Keyword</label><input name="keyword" value="${esc(f.keyword)}" placeholder="Promotion code"></div>
<div>${select('Status', 'status', f.status, [
          ['', 'All statuses'],
          ['ACTIVE', 'Active'],
          ['INACTIVE', 'Inactive'],
        ])}</div>
<button class="btn gray">Search</button></form>
<div class="cols2" style="grid-template-columns:1.6fr 1fr"><div>
${
  rows.length
    ? `<table class="data"><tr><th>Code</th><th class="num">Discount</th><th>Valid</th><th class="num">Used</th><th>Status</th><th></th></tr>
${rows
  .map(
    (
      p
    ) => `<tr><td><b>${esc(p.code)}</b></td><td class="num">${p.discountPercent}%<div class="muted">max ${vnd(p.maxDiscount)}</div></td>
<td>${fmtDate(p.startDate)} – ${fmtDate(p.endDate)}</td><td class="num">${p.usedCount} / ${p.usageLimit}</td>
<td>${badge(promoState(p) === 'USED UP' ? 'FAILED' : promoState(p)).replace('FAILED', 'USED UP')}</td>
<td class="actions"><a class="btn sm gray" href="/admin/promotions/${p.promotionId}/edit">Edit</a>
<form method="post" action="/admin/promotions/${p.promotionId}/toggle"><button class="btn sm ${p.status === 'ACTIVE' ? 'gray' : ''}">${p.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}</button></form>
<form method="post" action="/admin/promotions/${p.promotionId}/delete" onsubmit="return confirm('Delete this promotion?')"><button class="btn sm danger">Delete</button></form></td></tr>`
  )
  .join('')}</table>`
    : '<div class="card">No promotions found</div>'
}</div>
${PromotionController.form('/admin/promotions', v, e)}</div>`
      ),
      status
    );
  },
  add(req, res) {
    const v = PromotionController.read(req.body);
    const e = PromotionController.validate(v);
    if (hasErrors(e)) return PromotionController.list(req, res, req.body, e, 400);
    Promotion.create(v);
    req.flash('success', `Promotion ${v.code} has been created.`);
    return res.redirect('/admin/promotions');
  },
  edit(req, res, v = null, e = {}) {
    const p = Promotion.findById(req.params.id);
    if (!p) {
      req.flash('error', 'Promotion no longer exists.');
      return res.redirect('/admin/promotions');
    }
    res.html(
      layout(
        req,
        'Edit promotion',
        `<div class="narrow">${PromotionController.form(`/admin/promotions/${p.promotionId}`, v || p, e, `Edit ${esc(p.code)}`, p)}
<p class="small"><a href="/admin/promotions">Back to promotions</a></p></div>`
      ),
      hasErrors(e) ? 400 : 200
    );
  },
  update(req, res) {
    const p = Promotion.findById(req.params.id);
    if (!p) {
      req.flash('error', 'Promotion no longer exists.');
      return res.redirect('/admin/promotions');
    }
    const v = PromotionController.read(req.body);
    const e = PromotionController.validate(v, p);
    if (hasErrors(e)) return PromotionController.edit(req, res, req.body, e);
    Promotion.update(p.promotionId, v);
    req.flash('success', `Promotion ${v.code} has been updated.`);
    return res.redirect('/admin/promotions');
  },
  remove(req, res) {
    const p = Promotion.findById(req.params.id);
    if (!p) {
      req.flash('error', 'Promotion no longer exists.');
      return res.redirect('/admin/promotions');
    }
    if (p.usedCount > 0) {
      req.flash(
        'error',
        `Promotion ${p.code} has been used (${p.usedCount} time(s)) and cannot be deleted. Set status to INACTIVE instead.`
      );
    } else {
      Promotion.remove(p.promotionId);
      req.flash('success', `Promotion ${p.code} has been deleted.`);
    }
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

// UC17 Manage staff accounts
const SHIFTS = [
  ['Morning', 'Morning (06:00–14:00)'],
  ['Evening', 'Evening (14:00–22:00)'],
  ['Full day', 'Full day'],
];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^0\d{9}$/;

const StaffController = {
  form(action, v = {}, e = {}, isNew = true) {
    return `<form class="card form" method="post" action="${action}"><h2>${isNew ? 'Add staff account' : `Edit ${esc(v.fullName)}`}</h2>
${field('Full name *', 'fullName', v.fullName, { errors: e })}
${isNew ? field('Username *', 'username', v.username, { errors: e, hint: 'Unique sign-in username (defaults to email if blank)' }) : field('Username', 'username', v.username, { readonly: true })}
${field('Email *', 'email', v.email, { type: 'email', errors: e, hint: 'Unique across all roles; used to reset password (UC03)' })}
${field('Phone (optional)', 'phone', v.phone || '', { errors: e })}
${select('Shift *', 'shift', v.shift || 'Morning', SHIFTS, { errors: e })}
${isNew ? field('Initial password *', 'password', '', { type: 'password', errors: e, hint: `At least ${cfg.MIN_PASSWORD} characters (BR07)` }) : ''}
<button class="btn full">${isNew ? 'Create account' : 'Save changes'}</button></form>`;
  },
  read: (b) => ({
    fullName: String(b.fullName || '').trim(),
    username: String(b.username || '').trim(),
    email: String(b.email || '')
      .trim()
      .toLowerCase(),
    phone: String(b.phone || '').replace(/[\s.-]/g, ''),
    shift: String(b.shift || 'Morning').trim(),
    password: String(b.password || ''),
  }),
  list(req, res, v = {}, e = {}, status = 200) {
    const f = { keyword: String(req.query.keyword || ''), status: String(req.query.status || '') };
    const rows = Staff.search(f);
    res.html(
      layout(
        req,
        'Staff accounts',
        `<h1>Manage staff accounts</h1>
<form class="toolbar" method="get" action="/admin/staff">
<div><label>Keyword</label><input name="keyword" value="${esc(f.keyword)}" placeholder="Name, username or email"></div>
<div>${select('Status', 'status', f.status, [
          ['', 'All statuses'],
          ['ACTIVE', 'Active'],
          ['LOCKED', 'Locked'],
        ])}</div>
<button class="btn gray">Search</button></form>
<div class="cols2" style="grid-template-columns:1.6fr 1fr"><div>
${
  rows.length
    ? `<table class="data"><tr><th>Name</th><th>Username</th><th>Email</th><th>Shift</th><th>Status</th><th></th></tr>
${rows
  .map(
    (
      s
    ) => `<tr><td><b>${esc(s.fullName)}</b>${s.phone ? `<div class="muted">${esc(s.phone)}</div>` : ''}</td><td>${esc(s.username)}</td><td>${esc(s.email)}</td><td>${esc(s.shift || '')}</td><td>${badge(s.status)}</td>
<td class="actions"><a class="btn sm gray" href="/admin/staff/${s.staffId}/edit">Edit</a>
<form method="post" action="/admin/staff/${s.staffId}/delete" onsubmit="return confirm('Lock this staff account?')"><button class="btn sm danger">Lock</button></form>
<form method="post" action="/admin/staff/${s.staffId}/toggle"><button class="btn sm gray">${s.status === 'ACTIVE' ? 'Toggle lock' : 'Unlock'}</button></form></td></tr>`
  )
  .join('')}</table>`
    : '<div class="card">No staff found</div>'
}
<p class="muted">Staff accounts are locked instead of deleted, so their booking history is kept.</p></div>
${StaffController.form('/admin/staff', v, e)}</div>`
      ),
      status
    );
  },
  add(req, res) {
    const v = StaffController.read(req.body);
    const username = v.username || v.email;
    const e = {};
    if (!v.fullName) e.fullName = 'Please enter the full name.';
    if (!username) e.username = 'Please enter a username.';
    else if (
      v.username &&
      v.username.toLowerCase() !== v.email &&
      (username.includes('@') || PHONE_RE.test(username.replace(/[\s.-]/g, '')))
    ) {
      e.username = 'Use a username that is different from an email or phone number.';
    } else if (Account.existsByUsername(username)) e.username = 'Username already exists.';
    if (!EMAIL_RE.test(v.email)) e.email = 'Please enter a valid email.';
    else if (Account.existsByEmail(v.email)) e.email = 'Email already in use.';
    if (v.phone && !PHONE_RE.test(v.phone))
      e.phone = 'Phone number must have 10 digits and start with 0.';
    else if (v.phone && Staff.phoneUsed(v.phone)) e.phone = 'This phone number is already used.';
    if (!v.shift) e.shift = 'Please select a shift.';
    if (v.password.length < cfg.MIN_PASSWORD)
      e.password = `Password must have at least ${cfg.MIN_PASSWORD} characters.`;
    if (hasErrors(e)) return StaffController.list(req, res, v, e, 400);
    db.transaction(() => {
      const account = Account.create(v.email, hashPassword(v.password), 'STAFF', username);
      Staff.create(account.accountId, v.fullName, v.phone || null, v.shift);
    });
    req.flash('success', `Staff account for ${v.fullName} has been created.`);
    return res.redirect('/admin/staff');
  },
  edit(req, res, v = null, e = {}) {
    const s = Staff.findById(req.params.id);
    if (!s) {
      req.flash('error', 'Staff member no longer exists.');
      return res.redirect('/admin/staff');
    }
    res.html(
      layout(
        req,
        'Edit staff',
        `<div class="narrow">${StaffController.form(`/admin/staff/${s.staffId}`, v ? { ...s, ...v } : s, e, false)}
<p class="small"><a href="/admin/staff">Back to staff</a></p></div>`
      ),
      hasErrors(e) ? 400 : 200
    );
  },
  update(req, res) {
    const s = Staff.findById(req.params.id);
    if (!s) {
      req.flash('error', 'Staff member no longer exists.');
      return res.redirect('/admin/staff');
    }
    const v = StaffController.read(req.body);
    const e = {};
    if (!v.fullName) e.fullName = 'Please enter the full name.';
    if (!EMAIL_RE.test(v.email)) e.email = 'Please enter a valid email.';
    else if (Account.existsByEmail(v.email, s.accountId)) e.email = 'Email already in use.';
    if (v.phone && !PHONE_RE.test(v.phone))
      e.phone = 'Phone number must have 10 digits and start with 0.';
    else if (v.phone && Staff.phoneUsed(v.phone, s.staffId))
      e.phone = 'This phone number is already used.';
    if (!v.shift) e.shift = 'Please select a shift.';
    if (hasErrors(e)) return StaffController.edit(req, res, v, e);
    db.transaction(() => {
      Account.updateEmail(s.accountId, v.email);
      Staff.update(s.staffId, v.fullName, v.phone || null, v.shift);
    });
    req.flash('success', `${v.fullName} has been updated.`);
    return res.redirect('/admin/staff');
  },
  lock(req, res) {
    const s = Staff.findById(req.params.id);
    if (!s) {
      req.flash('error', 'Staff member no longer exists.');
      return res.redirect('/admin/staff');
    }
    if (s.status === 'LOCKED') {
      req.flash('error', 'Account is already locked.');
    } else {
      Staff.setAccountStatus(s.accountId, 'LOCKED');
      req.revokeSessions(s.accountId);
      req.flash('success', `${s.fullName}'s account has been locked.`);
    }
    return res.redirect('/admin/staff');
  },
  toggle(req, res) {
    const s = Staff.findById(req.params.id);
    if (!s) {
      req.flash('error', 'Staff member no longer exists.');
      return res.redirect('/admin/staff');
    }
    const status = s.status === 'ACTIVE' ? 'LOCKED' : 'ACTIVE';
    Staff.setAccountStatus(s.accountId, status);
    if (status === 'LOCKED') req.revokeSessions(s.accountId);
    req.flash('success', `${s.fullName}'s account is now ${status.toLowerCase()}.`);
    return res.redirect('/admin/staff');
  },
};

// UC18 View revenue report
const ReportController = {
  range(req) {
    const hasFrom = 'from' in req.query;
    const hasTo = 'to' in req.query;
    if (!hasFrom && !hasTo) {
      return { from: today().slice(0, 8) + '01', to: today(), error: null };
    }
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();
    if (!isDate(from) || !isDate(to) || from > to) {
      return {
        from,
        to,
        error:
          'Invalid date range: both From and To dates are required and From must not be after To.',
      };
    }
    return { from, to, error: null };
  },

  data({ from, to }) {
    // Use play date and payments with a positive net balance (C2–C3).
    const payments = db
      .prepare(
        `SELECT p.paymentId, p.bookingId, p.method, p.amount, p.refundAmount, b.playDate, b.channel
       FROM Payment p
       JOIN Booking b ON b.bookingId = p.bookingId
       WHERE b.playDate BETWEEN ? AND ?
         AND p.status IN ('SUCCESS', 'PARTIALLY_REFUNDED')
       ORDER BY b.playDate, p.bookingId, p.paymentId`
      )
      .all(from, to);

    const dayMap = new Map();
    const channelMap = new Map([
      ['ONLINE', { channel: 'ONLINE', bookings: new Set(), income: 0, refunds: 0, net: 0 }],
      ['WALK_IN', { channel: 'WALK_IN', bookings: new Set(), income: 0, refunds: 0, net: 0 }],
    ]);
    const bookingNetMap = new Map();

    for (const p of payments) {
      const net = p.amount - p.refundAmount;
      if (!dayMap.has(p.playDate))
        dayMap.set(p.playDate, { day: p.playDate, income: 0, refunds: 0, net: 0 });
      const dRow = dayMap.get(p.playDate);
      dRow.income += p.amount;
      dRow.refunds += p.refundAmount;
      dRow.net += net;

      const cRow = channelMap.get(p.channel);
      cRow.bookings.add(p.bookingId);
      cRow.income += p.amount;
      cRow.refunds += p.refundAmount;
      cRow.net += net;

      bookingNetMap.set(p.bookingId, (bookingNetMap.get(p.bookingId) || 0) + net);
    }

    // Split net revenue by court; give the remainder to the lowest court ID (C4).
    const courts = db
      .prepare('SELECT courtId, name, courtType, status FROM Court ORDER BY courtId')
      .all();
    const courtMap = new Map(courts.map((c) => [c.courtId, { ...c, net: 0, slots: 0 }]));

    const bookingCourtsStmt = db.prepare(
      'SELECT DISTINCT courtId FROM BookingDetail WHERE bookingId = ? ORDER BY courtId ASC'
    );
    for (const [bookingId, bookingNet] of bookingNetMap.entries()) {
      const cIds = bookingCourtsStmt.all(bookingId).map((r) => r.courtId);
      if (!cIds.length) continue;
      const base = Math.trunc(bookingNet / cIds.length);
      const rem = bookingNet - base * cIds.length;
      cIds.forEach((cid, idx) => {
        const entry = courtMap.get(cid);
        if (entry) entry.net += base + (idx === 0 ? rem : 0);
      });
    }

    // Occupancy counts played slots on currently available courts (C5).
    const slotCounts = db
      .prepare(
        `SELECT d.courtId, COUNT(*) AS slots
       FROM BookingDetail d
       JOIN Booking b ON b.bookingId = d.bookingId
       JOIN Court c ON c.courtId = d.courtId
       WHERE b.playDate BETWEEN ? AND ?
         AND b.status IN ('CHECKED_IN', 'COMPLETED')
         AND c.status = 'AVAILABLE'
       GROUP BY d.courtId`
      )
      .all(from, to);

    let booked = 0;
    for (const sc of slotCounts) {
      booked += sc.slots;
      const entry = courtMap.get(sc.courtId);
      if (entry) entry.slots = sc.slots;
    }

    const dayCount =
      Math.round((new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 864e5) + 1;
    const courtCount = courts.filter((c) => c.status === 'AVAILABLE').length;
    const slotCount = Pricing.slots().length;
    const capacity = courtCount * slotCount * dayCount;
    const occupancy = capacity === 0 ? 0 : Math.round((booked * 10000) / capacity) / 100;

    const byDay = [...dayMap.values()];
    const byChannel = [...channelMap.values()].map((c) => ({
      channel: c.channel,
      bookings: c.bookings.size,
      income: c.income,
      refunds: c.refunds,
      net: c.net,
    }));
    const byCourt = [...courtMap.values()].sort((a, b) => b.net - a.net || a.courtId - b.courtId);

    const net = byDay.reduce((s, d) => s + d.net, 0);
    const refunds = byDay.reduce((s, d) => s + d.refunds, 0);
    const income = byDay.reduce((s, d) => s + d.income, 0);
    const hasData = payments.length > 0 || booked > 0;

    return {
      from,
      to,
      dayCount,
      courtCount,
      slotCount,
      capacity,
      booked,
      occupancy,
      byDay,
      byChannel,
      byCourt,
      income,
      refunds,
      net,
      hasData,
    };
  },

  show(req, res) {
    const r = ReportController.range(req);
    if (r.error) {
      return res.html(
        layout(
          req,
          'Revenue report',
          `<h1>Revenue report</h1>
<form class="toolbar" method="get" action="/admin/reports"><div><label>From</label><input type="date" name="from" value="${esc(r.from)}"></div>
<div><label>To</label><input type="date" name="to" value="${esc(r.to)}"></div><button class="btn gray">View</button></form>
<div class="alert error">${esc(r.error)}</div>`
        ),
        400
      );
    }

    const d = ReportController.data(r);
    const maxDay = Math.max(1, ...d.byDay.map((x) => x.net));
    res.html(
      layout(
        req,
        'Revenue report',
        `<h1>Revenue report</h1>
<form class="toolbar" method="get" action="/admin/reports"><div><label>From</label><input type="date" name="from" value="${r.from}"></div>
<div><label>To</label><input type="date" name="to" value="${r.to}"></div><button class="btn gray">View</button>
<a class="btn" href="/admin/reports.xlsx?from=${r.from}&to=${r.to}">Export Excel</a>
<a class="btn gray" href="/admin/reports.csv?from=${r.from}&to=${r.to}">CSV</a></form>
${!d.hasData ? '<div class="alert error">No data in the selected range.</div>' : ''}
<div class="grid"><div class="card stat"><b>${vnd(d.net)}</b><span>Net revenue</span></div>
<div class="card stat"><b>${vnd(d.refunds)}</b><span>Refunds</span></div>
<div class="card stat"><b>${d.occupancy.toFixed(2)}%</b><span>Occupancy (${d.booked} / ${d.capacity} slots)</span></div>
<div class="card stat"><b>${d.courtCount}</b><span>Available courts (${d.dayCount} day(s))</span></div></div>
<div class="cols2" style="margin-top:18px"><div><h2>Revenue by day (by play date)</h2>
${
  d.byDay.length
    ? `<table class="data"><tr><th>Date</th><th class="num">Income</th><th class="num">Refunds</th><th class="num">Net</th><th style="width:28%"></th></tr>
${d.byDay
  .map(
    (
      x
    ) => `<tr><td>${weekday(x.day)} ${fmtDate(x.day)}</td><td class="num">${vnd(x.income)}</td><td class="num">${x.refunds ? '-' + vnd(x.refunds) : '–'}</td>
<td class="num"><b>${vnd(x.net)}</b></td><td><div class="bar"><span style="width:${Math.max(0, Math.round((x.net * 100) / maxDay))}%"></span></div></td></tr>`
  )
  .join('')}</table>`
    : '<div class="card">No data in the selected range.</div>'
}</div>
<div><h2>By channel</h2><table class="data"><tr><th>Channel</th><th class="num">Bookings</th><th class="num">Net revenue</th></tr>
${d.byChannel.map((x) => `<tr><td>${x.channel === 'WALK_IN' ? 'Walk-in' : 'Online'}</td><td class="num">${x.bookings}</td><td class="num">${vnd(x.net)}</td></tr>`).join('')}</table>
<h2>By court (net revenue split)</h2><table class="data"><tr><th>Court</th><th>Status</th><th class="num">Booked slots</th><th class="num">Net revenue</th></tr>
${d.byCourt.map((x) => `<tr><td>${esc(x.name)} <span class="muted">${x.courtType.toLowerCase()}</span></td><td>${badge(x.status)}</td><td class="num">${x.slots}</td><td class="num">${vnd(x.net)}</td></tr>`).join('')}</table></div></div>`
      )
    );
  },

  xlsx(req, res) {
    const r = ReportController.range(req);
    if (r.error) {
      req.flash('error', r.error);
      return res.redirect('/admin/reports');
    }
    try {
      const d = ReportController.data(r);
      const buf = buildXlsx([
        {
          name: 'Summary',
          rows: [
            ['Metric', 'Value'],
            ['From Date', d.from],
            ['To Date', d.to],
            ['Day Count', d.dayCount],
            ['Available Courts', d.courtCount],
            ['Time Slots', d.slotCount],
            ['Booked Slots (CHECKED_IN / COMPLETED)', d.booked],
            ['Total Slot Capacity', d.capacity],
            ['Occupancy Rate (%)', Number(d.occupancy.toFixed(2))],
            ['Gross Collected (VND)', d.income],
            ['Refunds (VND)', d.refunds],
            ['Net Revenue (VND)', d.net],
          ],
        },
        {
          name: 'By Day',
          rows: [
            ['Play Date', 'Income (VND)', 'Refunds (VND)', 'Net Revenue (VND)'],
            ...d.byDay.map((x) => [x.day, x.income, x.refunds, x.net]),
            ['Total', d.income, d.refunds, d.net],
          ],
        },
        {
          name: 'By Court',
          rows: [
            ['Court ID', 'Court Name', 'Type', 'Status', 'Booked Slots', 'Net Revenue (VND)'],
            ...d.byCourt.map((x) => [x.courtId, x.name, x.courtType, x.status, x.slots, x.net]),
            ['', 'Total', '', '', d.booked, d.net],
          ],
        },
        {
          name: 'By Channel',
          rows: [
            ['Channel', 'Bookings', 'Income (VND)', 'Refunds (VND)', 'Net Revenue (VND)'],
            ...d.byChannel.map((x) => [x.channel, x.bookings, x.income, x.refunds, x.net]),
          ],
        },
      ]);
      return res.download(
        `picklehub_revenue_${r.from}_${r.to}.xlsx`,
        buf,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
    } catch (err) {
      console.error(err);
      req.flash('error', 'Export failed, please retry.');
      return res.redirect(
        `/admin/reports?from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}`
      );
    }
  },

  csv(req, res) {
    const r = ReportController.range(req);
    if (r.error) {
      req.flash('error', r.error);
      return res.redirect('/admin/reports');
    }
    const d = ReportController.data(r);
    const lines = [
      ['Play Date', 'Income (VND)', 'Refunds (VND)', 'Net (VND)'],
      ...d.byDay.map((x) => [x.day, x.income, x.refunds, x.net]),
      [],
      ['Total', d.income, d.refunds, d.net],
      [],
      ['Court', 'Booked slots', 'Net (VND)'],
      ...d.byCourt.map((x) => [x.name, x.slots, x.net]),
    ];
    const body =
      '\uFEFF' +
      lines
        .map((l) => l.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','))
        .join('\r\n');
    return res.download(`picklehub_revenue_${r.from}_${r.to}.csv`, body);
  },
};

module.exports = function register(app) {
  app.get('/admin', OWNER, fresh, dashboard);

  // UC14
  app.get('/admin/courts', OWNER, (req, res) => CourtController.list(req, res));
  app.post('/admin/courts', OWNER, CourtController.add);
  app.get('/admin/courts/:id/edit', OWNER, (req, res) => CourtController.edit(req, res));
  app.post('/admin/courts/:id', OWNER, CourtController.update);
  app.post('/admin/courts/:id/delete', OWNER, fresh, CourtController.remove);

  // UC15
  app.get('/admin/prices', OWNER, (req, res) => PricingController.page(req, res));
  app.post('/admin/prices', OWNER, PricingController.savePrices);
  app.post('/admin/slots', OWNER, PricingController.addSlot);
  app.get('/admin/slots/:id/edit', OWNER, (req, res) => PricingController.editSlot(req, res));
  app.post('/admin/slots/:id', OWNER, PricingController.updateSlot);
  app.post('/admin/slots/:id/delete', OWNER, fresh, PricingController.deleteSlot);
  app.post('/admin/prices/rules', OWNER, PricingController.addRule);
  app.get('/admin/prices/rules/:id/edit', OWNER, (req, res) =>
    PricingController.editRule(req, res)
  );
  app.post('/admin/prices/rules/:id', OWNER, PricingController.updateRule);
  app.post('/admin/prices/rules/:id/delete', OWNER, PricingController.deleteRule);

  // UC16
  app.get('/admin/promotions', OWNER, (req, res) => PromotionController.list(req, res));
  app.post('/admin/promotions', OWNER, PromotionController.add);
  app.get('/admin/promotions/:id/edit', OWNER, (req, res) => PromotionController.edit(req, res));
  app.post('/admin/promotions/:id', OWNER, PromotionController.update);
  app.post('/admin/promotions/:id/delete', OWNER, PromotionController.remove);
  app.post('/admin/promotions/:id/toggle', OWNER, PromotionController.toggle);

  // UC17
  app.get('/admin/staff', OWNER, (req, res) => StaffController.list(req, res));
  app.post('/admin/staff', OWNER, StaffController.add);
  app.get('/admin/staff/:id/edit', OWNER, (req, res) => StaffController.edit(req, res));
  app.post('/admin/staff/:id', OWNER, StaffController.update);
  app.post('/admin/staff/:id/delete', OWNER, StaffController.lock);
  app.post('/admin/staff/:id/toggle', OWNER, StaffController.toggle);

  // UC18
  app.get('/admin/reports', OWNER, fresh, ReportController.show);
  app.get('/admin/reports.xlsx', OWNER, fresh, ReportController.xlsx);
  app.get('/admin/reports.csv', OWNER, fresh, ReportController.csv);
};
