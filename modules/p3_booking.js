// P3 – Booking module (Long): UC07 Book court, UC08 Pay online (simulated gateway), UC09 Cancel booking,
// UC12 Check in customer, UC13 Create walk-in booking.
// Every booking has one playDate (Booking.playDate); BookingDetail only stores court, slot and price.
const db = require('../core/db');
const cfg = require('../core/config');
const { layout, esc, vnd, badge, select, field } = require('../core/view');
const { requireRole } = require('../core/auth');
const { today, isDate, at, fmtDate, weekday } = require('../core/time');
const Court = require('../models/Court');
const Pricing = require('../models/Pricing');
const Booking = require('../models/Booking');
const Payment = require('../models/Payment');
const Promotion = require('../models/Promotion');
const Customer = require('../models/Customer');
const Staff = require('../models/Staff');

const fresh = (req, res, next) => { Booking.refreshStatuses(); return next(); };
const customerOf = (req) => Customer.findByAccountId(req.user.accountId);
const asArray = (v) => (v == null ? [] : [].concat(v));
const PHONE_RE = /^0\d{9}$/;
const notFound = (req, res) => res.html(layout(req, 'Not found', '<h1>Booking not found</h1><p><a href="/">Back to home</a></p>'), 404);

// Turn 'courtId:slotId' keys into priced lines, checking BR02 / BR08 and past slots.
function buildLines(date, keys) {
  const errors = [];
  const lines = [];
  for (const key of [...new Set(keys)]) {
    const [courtId, slotId] = String(key).split(':').map(Number);
    const court = Court.findById(courtId);
    const slot = Pricing.slotById(slotId);
    if (!court || !slot) { errors.push('An invalid slot was selected.'); continue; }
    const label = `${court.name} ${slot.startTime}–${slot.endTime}`;
    if (court.status !== 'AVAILABLE') errors.push(`${court.name} is not open for booking.`);                       // BR08
    else if (at(date, slot.startTime) <= new Date()) errors.push(`${label} has already started.`);
    else if (Booking.isTaken(courtId, slotId, date)) errors.push(`${label} has just been booked by someone else.`); // BR02
    else lines.push({ courtId, slotId, price: Pricing.price(court.courtType, slotId, date), court, slot, label });
  }
  lines.sort((a, b) => a.slot.startTime.localeCompare(b.slot.startTime) || a.court.name.localeCompare(b.court.name));
  return { lines, errors };
}

// ------------------------------------------------------------ UC07 Book court
const BookingUI = {
  displaySummary(req, date, lines, promo = {}, method = 'VNPAY') {
    const total = lines.reduce((s, l) => s + l.price, 0);
    const discount = promo.promotion ? Promotion.discountFor(promo.promotion, total) : 0;
    return layout(req, 'Confirm booking', `<h1>Confirm your booking</h1>
<p class="sub">${weekday(date)} ${fmtDate(date)} · slots are held for ${cfg.HOLD_MINUTES} minutes after you confirm.</p>
<form method="post" class="summary">
<input type="hidden" name="date" value="${date}">${lines.map((l) => `<input type="hidden" name="slot" value="${l.courtId}:${l.slotId}">`).join('')}
<div class="card"><h2>Selected slots</h2>
<table class="data"><tr><th>Court</th><th>Time</th><th class="num">Price</th></tr>
${lines.map((l) => `<tr><td>${esc(l.court.name)} <span class="muted">${l.court.courtType.toLowerCase()}</span></td><td>${l.slot.startTime} – ${l.slot.endTime}</td><td class="num">${vnd(l.price)}</td></tr>`).join('')}</table>
<p class="small" style="text-align:left"><a href="/availability?date=${date}">‹ Change slots</a></p></div>
<div class="card form"><h2>Payment</h2>
<label for="promoCode">Promotion code</label>
<div class="row"><div><input id="promoCode" name="promoCode" value="${esc(promo.code || '')}" ${promo.error ? 'class="err"' : ''} placeholder="e.g. PICKLE10"></div>
<div style="flex:0"><button class="btn gray" formaction="/book">Apply</button></div></div>
${promo.error ? `<div class="msg">${esc(promo.error)}</div>` : promo.promotion ? `<div class="hint" style="color:#1b6b40">Code ${esc(promo.promotion.code)}: -${promo.promotion.discountPercent}% (max ${vnd(promo.promotion.maxDiscount)})</div>` : ''}
${select('Payment method', 'method', method, [['VNPAY', 'VNPay'], ['MOMO', 'MoMo e-wallet']])}
<div class="kv"><span>Subtotal (${lines.length} slot${lines.length > 1 ? 's' : ''})</span><span>${vnd(total)}</span></div>
<div class="kv"><span>Discount</span><span>-${vnd(discount)}</span></div>
<div class="kv total"><span>Total</span><span>${vnd(total - discount)}</span></div>
<button class="btn full" formaction="/book/confirm">Confirm &amp; pay</button></div></form>`);
  },
};

const BookingController = {
  readRequest(req) {
    const date = String(req.body.date || '');
    const keys = asArray(req.body.slot);
    const code = String(req.body.promoCode || '').trim();
    return { date, keys, code, method: ['VNPAY', 'MOMO'].includes(req.body.method) ? req.body.method : 'VNPAY' };
  },
  backToGrid(req, res, date, msg) {
    req.flash('error', msg);
    return res.redirect('/availability' + (isDate(date) ? `?date=${date}` : ''));
  },
  // step: show the summary (also used by "Apply" promotion code)
  summary(req, res) {
    const r = BookingController.readRequest(req);
    if (!isDate(r.date) || r.date < today()) return BookingController.backToGrid(req, res, r.date, 'Please choose a valid date.');
    if (!r.keys.length) return BookingController.backToGrid(req, res, r.date, 'Please select at least one free slot.');
    const { lines, errors } = buildLines(r.date, r.keys);
    if (errors.length) return BookingController.backToGrid(req, res, r.date, errors.join(' '));
    const promo = r.code ? { code: r.code, ...Promotion.findValidByCode(r.code, r.date) } : {};       // BR06
    return res.html(BookingUI.displaySummary(req, r.date, lines, promo, r.method));
  },
  // step: create the booking (PENDING_PAYMENT) and go to payment – include UC08
  confirm(req, res) {
    const r = BookingController.readRequest(req);
    const c = customerOf(req);
    if (!isDate(r.date) || !r.keys.length) return BookingController.backToGrid(req, res, r.date, 'Please select at least one free slot.');
    let bookingId;
    try {
      bookingId = db.transaction(() => {                                                             // BEGIN IMMEDIATE = write lock
        const { lines, errors } = buildLines(r.date, r.keys);                                       // re-check BR02 inside the transaction
        if (errors.length) throw new Error(errors.join(' '));
        let promotion = null;
        if (r.code) { const p = Promotion.findValidByCode(r.code, r.date); if (p.error) throw new Error(p.error); promotion = p.promotion; }
        const total = lines.reduce((s, l) => s + l.price, 0);
        const discount = promotion ? Promotion.discountFor(promotion, total) : 0;
        const id = Booking.create({ customerId: c.customerId, promotionId: promotion?.promotionId, channel: 'ONLINE',
          status: 'PENDING_PAYMENT', discountAmount: discount }, r.date, lines);                     // holdExpiresAt = now + 10 min (BR01)
        if (promotion) Promotion.incrementUsage(promotion.promotionId);
        Payment.create(id, r.method, total - discount, 'PENDING');
        return id;
      });
    } catch (e) {
      return BookingController.backToGrid(req, res, r.date, e.message);
    }
    return res.redirect(`/pay/${bookingId}`);
  },
};

// ------------------------------------------------------------ UC08 Pay online (simulated Payment Gateway)
const PaymentUI = {
  display(req, b, details, payment) {
    const expires = Booking.holdExpiresAt(b);
    return layout(req, 'Payment', `<h1>Pay for booking #${b.bookingId}</h1>
<div class="timer">Your slots are held until <b>${expires.toTimeString().slice(0, 5)}</b> – <span id="left"></span>. Unpaid bookings are released automatically (BR01).</div>
<form method="post" action="/pay/${b.bookingId}" class="summary">
<div class="card"><h2>Booking details</h2><table class="data"><tr><th>Court</th><th>Date</th><th>Time</th><th class="num">Price</th></tr>
${details.map((d) => `<tr><td>${esc(d.courtName)}</td><td>${fmtDate(d.playDate)}</td><td>${d.startTime}–${d.endTime}</td><td class="num">${vnd(d.price)}</td></tr>`).join('')}</table></div>
<div class="card form"><h2>Payment</h2>${select('Payment method', 'method', payment?.method || 'VNPAY', [['VNPAY', 'VNPay'], ['MOMO', 'MoMo e-wallet']])}
<div class="kv"><span>Subtotal</span><span>${vnd(b.totalAmount)}</span></div>
<div class="kv"><span>Discount${b.promoCode ? ` (${esc(b.promoCode)})` : ''}</span><span>-${vnd(b.discountAmount)}</span></div>
<div class="kv total"><span>Amount to pay</span><span>${vnd(Booking.payable(b))}</span></div>
<button class="btn full">Pay now</button>
<p class="small"><a href="/bookings/${b.bookingId}/cancel">Cancel this booking</a></p></div></form>
<script>const end=${expires.getTime()};const el=document.getElementById('left');
let timer;const tick=()=>{const s=Math.max(0,Math.round((end-Date.now())/1000));el.textContent=s?Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s left':'time is up';if(!s){clearInterval(timer);location.href='/my-bookings';}};tick();timer=setInterval(tick,1000);</script>`);
  },
  displayGateway(req, b, p, tx) {
    const name = p.method === 'MOMO' ? 'MoMo' : 'VNPay';
    return layout(req, `${name} gateway`, `<div class="card gateway center">
<p class="muted">Simulated external system – Payment Gateway</p><h1>${name} sandbox</h1>
<p class="sub">Merchant: PickleHub · Order #${b.bookingId}</p><div class="kv total"><span>Amount</span><span>${vnd(p.amount)}</span></div>
<form method="post" action="/gateway/${p.paymentId}" class="actions" style="justify-content:center;margin-top:16px">
<input type="hidden" name="transactionCode" value="${esc(tx)}">
<button class="btn" name="result" value="success">Confirm payment</button>
<button class="btn danger" name="result" value="fail">Cancel / fail payment</button></form></div>`);
  },
};

const PaymentController = {
  load(req, res) {
    const c = customerOf(req);
    const b = Booking.findById(req.params.id);
    if (!b || b.customerId !== c.customerId) { notFound(req, res); return null; }
    if (b.status !== 'PENDING_PAYMENT') {
      req.flash(b.status === 'EXPIRED' ? 'error' : 'success', b.status === 'EXPIRED'
        ? `Booking #${b.bookingId} expired because it was not paid within ${cfg.HOLD_MINUTES} minutes.` : `Booking #${b.bookingId} is ${b.status.toLowerCase()}.`);
      res.redirect('/my-bookings'); return null;
    }
    return b;
  },
  show(req, res) {
    const b = PaymentController.load(req, res); if (!b) return;
    const pending = Payment.forBooking(b.bookingId).filter((p) => p.status === 'PENDING').at(-1);
    res.html(PaymentUI.display(req, b, Booking.details(b.bookingId), pending));
  },
  // send the customer to the gateway with a PENDING payment
  pay(req, res) {
    const b = PaymentController.load(req, res); if (!b) return;
    const method = ['VNPAY', 'MOMO'].includes(req.body.method) ? req.body.method : 'VNPAY';
    db.prepare("UPDATE Payment SET status = 'FAILED' WHERE bookingId = ? AND status = 'PENDING'").run(b.bookingId);
    const paymentId = Payment.create(b.bookingId, method, Booking.payable(b), 'PENDING');
    res.redirect(`/gateway/${paymentId}`);
  },
  gatewayPage(req, res) {
    const p = Payment.findById(req.params.pid);
    const b = p && Booking.findById(p.bookingId);
    if (!p || !b || b.customerId !== customerOf(req).customerId || p.status !== 'PENDING') return notFound(req, res);
    res.html(PaymentUI.displayGateway(req, b, p, `${p.method}${p.paymentId}-${Date.now()}`));
  },
  // Process one gateway callback. BR10: idempotent – the same transactionCode is applied only once;
  // a success that arrives after the booking EXPIRED does not restore it and is refunded in full (simulated).
  applyCallback(paymentId, result, transactionCode) {
    const p = Payment.findById(paymentId);
    const b = Booking.findById(p.bookingId);
    if (transactionCode && Payment.findByTransactionCode(transactionCode)) return 'DUPLICATE';
    if (result !== 'success') { if (p.status === 'PENDING') Payment.markFailed(p.paymentId); return 'FAILED'; }
    if (!['PENDING', 'FAILED'].includes(p.status)) return 'DUPLICATE';
    Payment.markSuccess(p.paymentId, transactionCode || 'TX' + Date.now());
    if (b.status === 'PENDING_PAYMENT') {
      Booking.setStatus(b.bookingId, 'CONFIRMED');
      db.prepare("UPDATE Payment SET status = 'FAILED' WHERE bookingId = ? AND status = 'PENDING'").run(b.bookingId);
      return 'CONFIRMED';
    }
    Payment.refund(p.paymentId, p.amount);                                 // late payment → REFUNDED, booking stays EXPIRED
    return 'LATE_REFUNDED';
  },
  // the gateway's answer (callback)
  gatewayResult(req, res) {
    Booking.refreshStatuses();
    const p = Payment.findById(req.params.pid);
    const b = p && Booking.findById(p.bookingId);
    if (!p || !b || b.customerId !== customerOf(req).customerId) return notFound(req, res);
    const outcome = db.transaction(() => PaymentController.applyCallback(p.paymentId, req.body.result, String(req.body.transactionCode || '')));
    if (outcome === 'CONFIRMED') { req.flash('success', `Payment successful! Booking #${b.bookingId} is confirmed. See you on court.`); return res.redirect('/my-bookings'); }
    if (outcome === 'LATE_REFUNDED') {
      req.flash('error', `Booking #${b.bookingId} had already expired, so it was not restored. The payment of ${vnd(p.amount)} will be refunded in full (BR10).`);
      return res.redirect('/my-bookings');
    }
    if (outcome === 'DUPLICATE') { req.flash('success', 'This payment result was already processed.'); return res.redirect('/my-bookings'); }
    req.flash('error', 'Payment failed or was cancelled. You can try again while your slots are held.');
    return res.redirect(b.status === 'PENDING_PAYMENT' ? `/pay/${b.bookingId}` : '/my-bookings');
  },
};

// ------------------------------------------------------------ UC09 Cancel booking (BR03)
// Customer cancels own ONLINE bookings; Staff cancels WALK_IN bookings before play and refunds CASH at the counter.
// The whole booking is cancelled. Refunds are simulated: Payment.refundAmount and status change, no gateway call.
const CancelController = {
  isStaff: (req) => ['STAFF', 'OWNER'].includes(req.user.role),
  back: (req, b) => (CancelController.isStaff(req) ? `/front-desk?date=${b.playDate}` : '/my-bookings'),
  // refund rule: >= 24h → 100%, 6–24h → 50%, < 6h → not allowed
  policy(b) {
    const r = Booking.timeRange(b.bookingId);
    const hours = (r.start - new Date()) / 3600000;
    const paid = Payment.paidAmount(b.bookingId);
    if (b.status === 'PENDING_PAYMENT') return { allowed: true, percent: 0, refund: 0, hours, paid, note: 'Not paid yet – nothing to refund.' };
    if (hours < cfg.REFUND_HALF_HOURS) return { allowed: false, hours, paid, note: `Bookings cannot be cancelled less than ${cfg.REFUND_HALF_HOURS} hours before play.` };
    const percent = hours >= cfg.REFUND_FULL_HOURS ? 100 : 50;
    return { allowed: true, percent, refund: Math.round(paid * percent / 100), hours, paid,
      note: `${percent}% refund (${hours >= cfg.REFUND_FULL_HOURS ? 'at least 24 hours' : 'between 6 and 24 hours'} before play).` };
  },
  load(req, res) {
    const b = Booking.findById(req.params.id);
    const own = b && (CancelController.isStaff(req) ? b.channel === 'WALK_IN' : b.channel === 'ONLINE' && b.customerId === customerOf(req).customerId);
    if (!own) { notFound(req, res); return null; }
    if (!['CONFIRMED', 'PENDING_PAYMENT'].includes(b.status)) {
      req.flash('error', `Booking #${b.bookingId} is ${b.status.replace(/_/g, ' ').toLowerCase()} and cannot be cancelled.`); res.redirect(CancelController.back(req, b)); return null;
    }
    return b;
  },
  preview(req, res) {
    const b = CancelController.load(req, res); if (!b) return;
    const p = CancelController.policy(b);
    const details = Booking.details(b.bookingId);
    res.html(layout(req, 'Cancel booking', `<div class="card form narrow"><h1>Cancel booking #${b.bookingId}</h1>
<p class="sub">${details.map((d) => `${esc(d.courtName)} · ${fmtDate(d.playDate)} ${d.startTime}–${d.endTime}`).join('<br>')}</p>
<div class="kv"><span>Time before play</span><span>${Math.max(0, Math.floor(p.hours))} h ${Math.max(0, Math.round((p.hours % 1) * 60))} min</span></div>
<div class="kv"><span>Amount paid</span><span>${vnd(p.paid)}</span></div>
${p.allowed ? `<div class="kv total"><span>Refund</span><span>${vnd(p.refund)}</span></div>` : ''}
<div class="alert ${p.allowed ? 'success' : 'error'}" style="margin-top:12px">${esc(p.note)}</div>
${p.allowed && b.channel === 'WALK_IN' && p.refund ? '<p class="muted">Walk-in booking: give the refund to the guest in cash at the counter.</p>' : ''}
${p.allowed ? `<form method="post" action="${req.path}"><button class="btn full danger">Yes, cancel this booking</button></form>` : ''}
<p class="small"><a href="${CancelController.back(req, b)}">Keep the booking</a></p></div>`));
  },
  cancel(req, res) {
    Booking.refreshStatuses();
    const b = CancelController.load(req, res); if (!b) return;
    const p = CancelController.policy(b);
    if (!p.allowed) { req.flash('error', p.note); return res.redirect(CancelController.back(req, b)); }
    db.transaction(() => {
      Booking.setStatus(b.bookingId, 'CANCELLED');                                                  // slots are released (BR02)
      db.prepare("UPDATE Payment SET status = 'FAILED' WHERE bookingId = ? AND status = 'PENDING'").run(b.bookingId);
      const paid = Payment.collectedFor(b.bookingId);
      if (p.refund > 0 && paid) Payment.refund(paid.paymentId, p.refund);                         // PARTIALLY_REFUNDED / REFUNDED
    });
    const how = b.channel === 'WALK_IN' ? ' in cash at the counter' : ' to the original payment method';
    req.flash('success', `Booking #${b.bookingId} was cancelled.${p.refund ? ` ${vnd(p.refund)} will be refunded${how}.` : ''}`);
    return res.redirect(CancelController.back(req, b));
  },
};

// ------------------------------------------------------------ UC12 Check in customer (BR04)
const FrontDeskController = {
  checkInWindow(b) {
    const r = Booking.timeRange(b.bookingId);
    const opens = new Date(r.start.getTime() - cfg.CHECKIN_BEFORE_MIN * 60000);
    const closes = new Date(r.start.getTime() + cfg.CHECKIN_LATE_MIN * 60000);
    if (r.date !== today()) return { ok: false, why: 'Check-in is only possible on the play date.' };
    if (cfg.DEMO_MODE) return { ok: true, opens };
    const now = new Date();
    if (now < opens) return { ok: false, why: `Check-in opens at ${opens.toTimeString().slice(0, 5)}.` };
    if (now > closes) return { ok: false, why: 'More than 15 minutes late – no-show.' };
    return { ok: true, opens };
  },
  show(req, res) {
    const date = isDate(req.query.date) ? req.query.date : today();
    const q = String(req.query.q || '').trim();
    const rows = Booking.listForDate(date, q);
    const count = (s) => rows.filter((b) => b.status === s).length;
    res.html(layout(req, 'Front desk', `<h1>Front desk</h1>
<div class="grid" style="margin:10px 0 6px">
<div class="card stat"><b>${rows.length}</b><span>Bookings ${date === today() ? 'today' : fmtDate(date)}</span></div>
<div class="card stat"><b>${count('CONFIRMED')}</b><span>Waiting for check-in</span></div>
<div class="card stat"><b>${count('CHECKED_IN')}</b><span>On court</span></div>
<div class="card stat"><b>${count('COMPLETED')}</b><span>Completed</span></div></div>
<form class="toolbar" method="get" action="/front-desk">
<div><label>Date</label><input type="date" name="date" value="${date}"></div>
<div style="flex:1"><label>Search</label><input name="q" value="${esc(q)}" placeholder="Booking # / phone / name"></div>
<button class="btn gray">Search</button><a class="btn" href="/front-desk/walk-in">+ Walk-in booking</a></form>
${cfg.DEMO_MODE ? '<p class="muted">Demo mode: check-in is allowed any time on the play date.</p>' : ''}
${!rows.length ? '<div class="card">No bookings found.</div>' : `<table class="data"><tr><th>#</th><th>Customer</th><th>Courts &amp; time</th><th>Channel</th><th>Status</th><th></th></tr>
${rows.map((b) => {
  const details = Booking.details(b.bookingId);
  let action = '';
  if (b.status === 'CONFIRMED') {
    const w = FrontDeskController.checkInWindow(b);
    action = w.ok ? `<form method="post" action="/front-desk/checkin/${b.bookingId}"><button class="btn sm">Check in</button></form>` : `<span class="muted">${esc(w.why)}</span>`;
    if (b.channel === 'WALK_IN') action += ` <a class="btn sm danger" href="/front-desk/bookings/${b.bookingId}/cancel">Cancel</a>`;   // UC09 by Staff
  }
  return `<tr><td>#${b.bookingId}</td><td>${esc(b.customerName || b.guestName || '')}<div class="muted">${esc(b.customerPhone || b.guestPhone || '')}</div></td>
<td>${details.map((d) => `${esc(d.courtName)} · ${d.startTime}–${d.endTime}`).join('<br>')}</td>
<td>${b.channel === 'WALK_IN' ? 'Walk-in' : 'Online'}</td><td>${badge(b.status)}</td><td>${action}</td></tr>`;
}).join('')}</table>`}`));
  },
  checkIn(req, res) {
    Booking.refreshStatuses();
    const b = Booking.findById(req.params.id);
    if (!b) return notFound(req, res);
    if (b.status !== 'CONFIRMED') { req.flash('error', `Booking #${b.bookingId} is ${b.status.toLowerCase()} – cannot check in.`); return res.redirect('/front-desk'); }
    const w = FrontDeskController.checkInWindow(b);
    if (!w.ok) { req.flash('error', w.why); return res.redirect('/front-desk'); }
    Booking.setStatus(b.bookingId, 'CHECKED_IN');
    req.flash('success', `Booking #${b.bookingId} checked in. Enjoy the game!`);
    return res.redirect('/front-desk');
  },
};

// ------------------------------------------------------------ UC13 Create walk-in booking (cash)
const WalkInController = {
  form(req, res, v = {}, error = '') {
    const date = isDate(v.date || req.query.date) && (v.date || req.query.date) >= today() ? (v.date || req.query.date) : today();
    const courts = Court.available();
    const slots = Pricing.slots();
    const taken = Booking.takenOn(date);
    const chosen = new Set(asArray(v.slot));
    res.html(layout(req, 'Walk-in booking', `<h1>Walk-in booking</h1><p class="sub">For customers at the counter – paid in cash.</p>
<form class="toolbar" method="get" action="/front-desk/walk-in"><div><label>Date</label><input type="date" name="date" value="${date}" min="${today()}" onchange="this.form.submit()"></div></form>
${error ? `<div class="alert error">${esc(error)}</div>` : ''}
<form method="post" action="/front-desk/walk-in"><input type="hidden" name="date" value="${date}">
<div class="card" style="padding:12px;overflow-x:auto"><table class="slotgrid"><tr><th></th>${courts.map((c) => `<th>${esc(c.name)}</th>`).join('')}</tr>
${slots.map((s) => `<tr><td class="time">${s.startTime} – ${s.endTime}</td>${courts.map((c) => {
  const key = `${c.courtId}:${s.slotId}`;
  if (at(date, s.startTime) <= new Date()) return '<td class="cell past">–</td>';
  if (taken.has(key)) return '<td class="cell taken">Booked</td>';
  return `<td class="cell free"><label><input type="checkbox" name="slot" value="${key}" ${chosen.has(key) ? 'checked' : ''}><span class="p">${vnd(Pricing.price(c.courtType, s.slotId, date))}</span></label></td>`;
}).join('')}</tr>`).join('')}</table></div>
<div class="card form" style="margin-top:14px"><div class="row">
<div>${field('Guest name *', 'guestName', v.guestName)}</div><div>${field('Guest phone *', 'guestPhone', v.guestPhone)}</div></div>
<button class="btn full">Create booking &amp; collect cash</button></div></form>`));
  },
  create(req, res) {
    const v = { date: String(req.body.date || ''), slot: asArray(req.body.slot), guestName: String(req.body.guestName || '').trim(),
      guestPhone: String(req.body.guestPhone || '').replace(/[\s.-]/g, '') };
    if (!isDate(v.date) || v.date < today()) return WalkInController.form(req, res, v, 'Please choose a valid date.');
    if (!v.slot.length) return WalkInController.form(req, res, v, 'Please select at least one free slot.');
    if (!v.guestName) return WalkInController.form(req, res, v, 'Please enter the guest name.');
    if (!PHONE_RE.test(v.guestPhone)) return WalkInController.form(req, res, v, 'Phone number must have 10 digits and start with 0.');
    const staff = Staff.findByAccountId(req.user.accountId);
    let id; let amount;
    try {
      id = db.transaction(() => {
        const { lines, errors } = buildLines(v.date, v.slot);
        if (errors.length) throw new Error(errors.join(' '));
        amount = lines.reduce((s, l) => s + l.price, 0);
        const bookingId = Booking.create({ staffId: staff?.staffId, channel: 'WALK_IN', status: 'CONFIRMED',
          guestName: v.guestName, guestPhone: v.guestPhone }, v.date, lines);                       // customerId = null
        const pid = Payment.create(bookingId, 'CASH', amount, 'PENDING');
        Payment.markSuccess(pid, 'CASH' + Date.now());
        return bookingId;
      });
    } catch (e) {
      return WalkInController.form(req, res, v, e.message);
    }
    req.flash('success', `Walk-in booking #${id} created. Collect ${vnd(amount)} in cash.`);
    return res.redirect(`/front-desk?date=${v.date}`);
  },
};

module.exports = function register(app) {
  app.post('/book', requireRole('CUSTOMER'), fresh, BookingController.summary);
  app.post('/book/confirm', requireRole('CUSTOMER'), fresh, BookingController.confirm);
  app.get('/book', requireRole('CUSTOMER'), (req, res) => res.redirect('/availability'));

  app.get('/pay/:id', requireRole('CUSTOMER'), fresh, PaymentController.show);
  app.post('/pay/:id', requireRole('CUSTOMER'), fresh, PaymentController.pay);
  app.get('/gateway/:pid', requireRole('CUSTOMER'), PaymentController.gatewayPage);
  app.post('/gateway/:pid', requireRole('CUSTOMER'), PaymentController.gatewayResult);

  app.get('/bookings/:id/cancel', requireRole('CUSTOMER'), fresh, CancelController.preview);
  app.post('/bookings/:id/cancel', requireRole('CUSTOMER'), CancelController.cancel);

  app.get('/front-desk', requireRole('STAFF', 'OWNER'), fresh, FrontDeskController.show);
  app.post('/front-desk/checkin/:id', requireRole('STAFF', 'OWNER'), FrontDeskController.checkIn);
  app.get('/front-desk/walk-in', requireRole('STAFF', 'OWNER'), fresh, (req, res) => WalkInController.form(req, res));
  app.get('/front-desk/bookings/:id/cancel', requireRole('STAFF', 'OWNER'), fresh, CancelController.preview);
  app.post('/front-desk/bookings/:id/cancel', requireRole('STAFF', 'OWNER'), CancelController.cancel);
  app.post('/front-desk/walk-in', requireRole('STAFF', 'OWNER'), fresh, WalkInController.create);
};

