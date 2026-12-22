// Court browsing, booking history, and reviews (P2).
const { layout, esc, vnd, badge, stars, select } = require('../core/view');
const { requireRole } = require('../core/auth');
const { today, addDays, isDate, at, fmtDate, weekday, dayType } = require('../core/time');
const Court = require('../models/Court');
const Pricing = require('../models/Pricing');
const Booking = require('../models/Booking');
const Customer = require('../models/Customer');
const Review = require('../models/Review');

const fresh = (req, res, next) => {
  Booking.refreshStatuses();
  return next();
};
const customerOf = (req) => Customer.findByAccountId(req.user.accountId);
const TYPES = [
  ['', 'All court types'],
  ['INDOOR', 'Indoor'],
  ['OUTDOOR', 'Outdoor'],
];
const isPastSlot = (date, slot) => at(date, slot.startTime) <= new Date();
const isPlayDate = (date) => isDate(date) && date >= today();
const isCourtType = (type) => TYPES.some(([value]) => value === type);

// Home
function home(req, res) {
  const courts = Court.search({ status: 'AVAILABLE' });
  res.html(
    layout(
      req,
      'Home',
      `
<section class="banner"><h1>Book a pickleball court in seconds</h1>
<p>Live availability, online payment and instant confirmation – ${courts.length} courts open from 06:00 to 22:00.</p>
<a class="btn" href="/availability">Check availability</a></section>
<h2>Our courts</h2><div class="grid">${courts
        .map(
          (c) => `
<a class="card court-card" href="/availability?type=${encodeURIComponent(c.courtType)}" aria-label="View free slots for ${esc(c.name)}"><h3>${esc(c.name)}</h3><span class="tag">${esc(c.courtType)}</span>
<p>${esc(c.description)}</p><p class="muted">${c.reviewCount ? `${stars(c.avgRating)} ${c.avgRating} (${c.reviewCount} reviews)` : 'No reviews yet'}</p>
${Review.latestByCourt(c.courtId, 1)
  .map((r) => `<div class="review">“${esc(r.comment)}” – ${esc(r.fullName)}</div>`)
  .join('')}
<span class="go">View free slots →</span>
</a>`
        )
        .join('')}</div>`
    )
  );
}

// UC05 Search courts
const SearchCourtUI = {
  display(req, f, slots, results, error) {
    return layout(
      req,
      'Search courts',
      `<h1>Search courts</h1><p class="sub">Find a free court by date, time slot and court type.</p>
<form class="toolbar" method="get" action="/courts">
<div><label>Date</label><input type="date" name="date" value="${esc(f.date)}" min="${today()}"></div>
<div><label>Time slot</label><select name="slotId"><option value="">Any time</option>${slots
        .map(
          (s) =>
            `<option value="${s.slotId}" ${String(s.slotId) === String(f.slotId) ? 'selected' : ''}>${s.startTime} – ${s.endTime}</option>`
        )
        .join('')}</select></div>
<div>${select('Court type', 'type', f.type, TYPES)}</div>
<button class="btn">Search</button></form>
${error ? `<div class="alert error">${esc(error)}</div>` : ''}
${
  results
    ? results.length
      ? `<p class="muted">${results.length} court(s) found for ${weekday(f.date)} ${fmtDate(f.date)} (${dayType(f.date).toLowerCase()} prices).</p>
<table class="data"><tr><th>Court</th><th>Type</th><th>Rating</th><th>${f.slotId ? 'Selected slot' : 'Free slots'}</th><th class="num">Price</th><th></th></tr>
${results
  .map(
    (
      r
    ) => `<tr><td><b>${esc(r.court.name)}</b><div class="muted">${esc(r.court.description)}</div></td>
<td>${esc(r.court.courtType)}</td><td>${r.court.reviewCount ? stars(r.court.avgRating) : '<span class="muted">–</span>'}</td>
<td>${r.info}</td><td class="num">${r.price}</td>
<td><a class="btn sm" href="/availability?date=${f.date}&type=${r.court.courtType}">View slots</a></td></tr>`
  )
  .join('')}</table>`
      : '<div class="alert error">No court matches your search. Try another date, time slot or court type.</div>'
    : ''
}`
    );
  },
};

const SearchCourtController = {
  search(req, res) {
    const f = {
      date: req.query.date ?? today(),
      slotId: req.query.slotId ?? '',
      type: req.query.type ?? '',
    };
    const slots = Pricing.slots();
    let error;
    if (!isPlayDate(f.date)) error = 'Please choose today or a future date.';
    else if (!isCourtType(f.type)) error = 'Please choose a valid court type.';
    else if (f.slotId !== '' && !slots.some((slot) => String(slot.slotId) === f.slotId))
      error = 'Please choose a valid time slot.';
    if (error) return res.html(SearchCourtUI.display(req, f, slots, null, error), 400);

    const taken = Booking.takenOn(f.date);
    const futureSlots = slots.filter((slot) => !isPastSlot(f.date, slot));
    const results = Court.search({ status: 'AVAILABLE' })
      .filter((court) => !f.type || court.courtType === f.type)
      .flatMap((court) => {
        const free = futureSlots
          .filter(
            (slot) =>
              (!f.slotId || String(slot.slotId) === f.slotId) &&
              !taken.has(`${court.courtId}:${slot.slotId}`)
          )
          .map((slot) => ({ slot, price: Pricing.price(court.courtType, slot.slotId, f.date) }))
          .filter(({ price }) => price != null);
        if (!free.length) return [];
        if (f.slotId) {
          const [{ slot, price }] = free;
          return [
            {
              court,
              info: `${badge('AVAILABLE')} ${slot.startTime} – ${slot.endTime}`,
              price: vnd(price),
            },
          ];
        }
        const prices = free.map(({ price }) => price);
        return [
          {
            court,
            info: `${free.length} of ${futureSlots.length} free`,
            price: `${vnd(Math.min(...prices))} – ${vnd(Math.max(...prices))}`,
          },
        ];
      });
    res.html(SearchCourtUI.display(req, f, slots, results));
  },
};

// UC06 View court availability
const AvailabilityUI = {
  display(req, date, type, courts, slots, taken, canBook, error) {
    return layout(
      req,
      'Availability',
      `<h1>Court availability</h1>
${error ? `<div class="alert error">${esc(error)}</div>` : ''}
<form class="toolbar" method="get" action="/availability">
<input type="hidden" name="previousDate" value="${date}">
<a class="btn gray" href="/availability?date=${addDays(date, -1)}&type=${type}" ${date <= today() ? 'style="visibility:hidden"' : ''}>‹ Previous day</a>
<div><label>Date</label><input type="date" name="date" value="${date}" min="${today()}" onchange="this.form.submit()"></div>
<div>${select('Court type', 'type', type, TYPES)}</div><button class="btn gray">Show</button>
<a class="btn gray" href="/availability?date=${addDays(date, 1)}&type=${type}">Next day ›</a></form>
<p class="muted">${weekday(date)} ${fmtDate(date)} · ${dayType(date) === 'WEEKEND' ? 'Weekend' : 'Weekday'} prices · peak hours 17:00–21:00 cost more.</p>
<div class="legend"><span><i style="background:#e8f6ee;border:1px solid #9fd5b5"></i>Free</span><span><i style="background:#f1f3f5"></i>Booked</span><span><i style="background:#fafbfc;border:1px dashed #e3e6ea"></i>Past</span></div>
${
  !courts.length
    ? '<div class="alert error">No court is open for booking.</div>'
    : `
<form method="post" action="/book">
<input type="hidden" name="date" value="${date}">
<div class="card" style="padding:12px;overflow-x:auto"><table class="slotgrid"><tr><th></th>${courts.map((c) => `<th>${esc(c.name)}<div class="muted">${c.courtType.toLowerCase()}</div></th>`).join('')}</tr>
${slots
  .map(
    (s) =>
      `<tr><td class="time">${s.startTime} – ${s.endTime}</td>${courts
        .map((c) => {
          const key = `${c.courtId}:${s.slotId}`;
          if (date === today() && isPastSlot(date, s)) return '<td class="cell past">–</td>';
          if (taken.has(key)) return '<td class="cell taken">Booked</td>';
          const p = Pricing.price(c.courtType, s.slotId, date);
          if (p == null) return '<td class="cell taken">No price</td>';
          return `<td class="cell free">${canBook ? `<label><input type="checkbox" name="slot" value="${key}" data-price="${p}"><span class="p">${vnd(p)}</span></label>` : `<span class="p">${vnd(p)}</span>`}</td>`;
        })
        .join('')}</tr>`
  )
  .join('')}</table></div>
${
  canBook
    ? `<div class="toolbar" style="justify-content:flex-end"><span id="sel" class="muted">No slot selected</span><button class="btn">Continue to booking</button></div>
<script>
const boxes = [...document.querySelectorAll('input[name=slot]')],
  sel = document.getElementById('sel');
const fmt = (n) => n.toLocaleString('vi-VN') + ' ₫';
boxes.forEach((b) =>
  b.addEventListener('change', () => {
    const on = boxes.filter((x) => x.checked);
    sel.textContent = on.length
      ? on.length + ' slot(s) · ' + fmt(on.reduce((s, x) => s + Number(x.dataset.price), 0))
      : 'No slot selected';
  })
);
</script>`
    : req.user
      ? ''
      : '<p class="small"><a href="/sign-in?next=/availability">Sign in</a> or <a href="/register">create an account</a> to book.</p>'
}
</form>`
}`
    );
  },
};

const AvailabilityController = {
  show(req, res) {
    const requestedDate = req.query.date ?? today();
    const requestedType = req.query.type ?? '';
    const validDate = isPlayDate(requestedDate);
    const validType = isCourtType(requestedType);
    const previousDate = isPlayDate(req.query.previousDate) ? req.query.previousDate : today();
    const date = validDate ? requestedDate : previousDate;
    const type = validType ? requestedType : '';
    const error = !validDate
      ? 'Please choose today or a future date.'
      : !validType
        ? 'Please choose a valid court type.'
        : '';
    const courts = Court.available(type); // BR08
    const slots = Pricing.slots();
    const taken = Booking.takenOn(date); // BR02
    const canBook = req.user && req.user.role === 'CUSTOMER';
    res.html(
      AvailabilityUI.display(req, date, type, courts, slots, taken, canBook, error),
      error ? 400 : 200
    );
  },
};

// UC10 View booking history
const HistoryUI = {
  display(req, rows, status) {
    const statuses = [
      '',
      'PENDING_PAYMENT',
      'CONFIRMED',
      'CHECKED_IN',
      'COMPLETED',
      'CANCELLED',
      'EXPIRED',
      'NO_SHOW',
    ];
    return layout(
      req,
      'My bookings',
      `<h1>My bookings</h1>
<form class="toolbar" method="get" action="/my-bookings"><div>${select(
        'Status',
        'status',
        status,
        statuses.map((s) => [s, s ? s.replace('_', ' ').toLowerCase() : 'All statuses'])
      )}</div><button class="btn gray">Filter</button>
<a class="btn" href="/availability">+ Book a court</a></form>
${
  !rows.length
    ? status
      ? '<div class="card">No bookings match this status. <a href="/my-bookings">Clear filter</a></div>'
      : '<div class="card">You have no bookings yet. <a href="/availability">Book a court</a></div>'
    : `
<table class="data"><tr><th>#</th><th>Play date</th><th>Courts &amp; time</th><th class="num">Amount</th><th>Status</th><th>Actions</th></tr>
${rows
  .map(
    (b) => `<tr><td>#${b.bookingId}</td><td>${weekday(b.playDate)} ${fmtDate(b.playDate)}</td>
<td>${b.details.map((d) => `${esc(d.courtName)} · ${d.startTime}–${d.endTime}`).join('<br>')}</td>
<td class="num">${vnd(b.totalAmount - b.discountAmount)}${b.discountAmount ? `<div class="muted">-${vnd(b.discountAmount)} promo</div>` : ''}</td>
<td>${badge(b.status)}</td><td class="actions"><a class="btn sm gray" href="/my-bookings/${b.bookingId}">View details</a>${HistoryUI.actions(b)}</td></tr>`
  )
  .join('')}</table>`
}`
    );
  },
  details(req, b) {
    return layout(
      req,
      'Booking details',
      `<h1>Booking #${b.bookingId}</h1>
<p class="sub">${weekday(b.playDate)} ${fmtDate(b.playDate)} · ${badge(b.status)}</p>
<div class="summary"><div class="card"><h2>Court and time</h2>
<table class="data"><tr><th>Court</th><th>Time</th><th class="num">Price</th></tr>
${b.details.map((d) => `<tr><td>${esc(d.courtName)}</td><td>${d.startTime}–${d.endTime}</td><td class="num">${vnd(d.price)}</td></tr>`).join('')}
</table></div>
<div class="card"><h2>Price summary</h2>
<div class="kv"><span>Subtotal</span><span>${vnd(b.totalAmount)}</span></div>
<div class="kv"><span>Discount</span><span>-${vnd(b.discountAmount)}</span></div>
<div class="kv total"><span>Total</span><span>${vnd(Booking.payable(b))}</span></div>
<div class="actions">${HistoryUI.actions(b)}</div></div></div>
<p class="small"><a href="/my-bookings">Back to my bookings</a></p>`
    );
  },
  actions(b) {
    if (b.status === 'PENDING_PAYMENT') {
      const left = Math.max(0, Math.ceil((Booking.holdExpiresAt(b) - new Date()) / 60000));
      return `<a class="btn sm" href="/pay/${b.bookingId}">Pay now</a><span class="muted">${left} min left</span>
<a class="btn sm danger" href="/bookings/${b.bookingId}/cancel">Cancel</a>`;
    }
    if (b.canCancel)
      return `<a class="btn sm danger" href="/bookings/${b.bookingId}/cancel">Cancel</a>`; // «extend» UC09
    if (b.status === 'COMPLETED') {
      // «extend» UC11
      const done = b.reviews.map((r) => stars(r.rating)).join(' ');
      return b.unreviewed
        ? `${done} <a class="btn sm" href="/reviews/new/${b.bookingId}">Review</a>`
        : done;
    }
    return '';
  },
};

const HistoryController = {
  list(req, res) {
    const c = customerOf(req);
    const status = req.query.status || '';
    const rows = Booking.listByCustomer(c.customerId, status).map(HistoryController.withDetails);
    res.html(HistoryUI.display(req, rows, status));
  },
  withDetails(b) {
    const details = Booking.details(b.bookingId);
    const reviews = Review.forBooking(b.bookingId);
    const courts = new Set(details.map((d) => d.courtId));
    return {
      ...b,
      details,
      reviews,
      canCancel: Booking.canCancel(b),
      unreviewed: courts.size - reviews.length,
    };
  },
  show(req, res) {
    const c = customerOf(req);
    const b = Booking.findById(req.params.id);
    if (!b || b.customerId !== c?.customerId) {
      return res.html(
        layout(
          req,
          'Booking unavailable',
          '<h1>Booking unavailable</h1><p><a href="/my-bookings">Back to my bookings</a></p>'
        ),
        404
      );
    }
    return res.html(HistoryUI.details(req, HistoryController.withDetails(b)));
  },
};

// UC11 Review court
const ReviewUI = {
  display(req, b, courts, v = {}, errors = {}) {
    return layout(
      req,
      'Review court',
      `<form class="card form narrow" method="post" action="/reviews/${b.bookingId}">
<h1>Review your game</h1><p class="sub">Booking #${b.bookingId} · ${fmtDate(courts[0].playDate)}</p>
${
  courts.length > 1
    ? select(
        'Court',
        'courtId',
        v.courtId,
        courts.map((c) => [c.courtId, c.courtName])
      )
    : `<input type="hidden" name="courtId" value="${courts[0].courtId}"><p><b>${esc(courts[0].courtName)}</b></p>`
}
${errors.courtId ? `<div class="msg">${esc(errors.courtId)}</div>` : ''}
${errors.submit ? `<div class="alert error">${esc(errors.submit)}</div>` : ''}
<label>Rating</label><div class="rating">${[5, 4, 3, 2, 1].map((n) => `<label class="check"><input type="radio" name="rating" value="${n}" ${String(v.rating) === String(n) ? 'checked' : ''}> ${stars(n)}</label>`).join('')}</div>
${errors.rating ? `<div class="msg">${esc(errors.rating)}</div>` : ''}
<label for="comment">Comment</label><textarea id="comment" name="comment" rows="4" maxlength="500">${esc(v.comment || '')}</textarea>
${errors.comment ? `<div class="msg">${esc(errors.comment)}</div>` : ''}
<button class="btn full">Submit review</button><p class="small"><a href="/my-bookings">Back to my bookings</a></p></form>`
    );
  },
};

const ReviewController = {
  // Both review routes enforce ownership and completed play (BR05).
  load(req, res) {
    const c = customerOf(req);
    const b = Booking.findById(req.params.id);
    if (!b || b.customerId !== c.customerId) {
      res.html(layout(req, 'Not found', '<h1>Booking not found</h1>'), 404);
      return null;
    }
    if (b.status !== 'COMPLETED') {
      req.flash('error', 'You can only review a completed booking.');
      res.redirect('/my-bookings');
      return null;
    }
    const bookedCourts = [
      ...new Map(Booking.details(b.bookingId).map((d) => [d.courtId, d])).values(),
    ];
    const reviewed = new Set(Review.forBooking(b.bookingId).map((r) => r.courtId));
    const courts = bookedCourts.filter((d) => !reviewed.has(d.courtId));
    if (!courts.length) {
      req.flash('error', 'You have already reviewed every court of this booking.');
      res.redirect('/my-bookings');
      return null;
    }
    return { c, b, courts, reviewed };
  },
  form(req, res) {
    const x = ReviewController.load(req, res);
    if (x) res.html(ReviewUI.display(req, x.b, x.courts));
  },
  submit(req, res) {
    const x = ReviewController.load(req, res);
    if (!x) return;
    const v = {
      courtId: Number(req.body.courtId),
      rating: Number(req.body.rating),
      comment: String(req.body.comment || '').trim(),
    };
    const errors = {};
    if (!Number.isInteger(v.rating) || v.rating < 1 || v.rating > 5)
      errors.rating = 'Please choose 1 to 5 stars.';
    if (v.comment.length > 500) errors.comment = 'Comment must be at most 500 characters.';
    if (x.reviewed.has(v.courtId)) errors.courtId = 'Already reviewed.';
    else if (!x.courts.some((c) => c.courtId === v.courtId)) errors.courtId = 'Invalid court.';
    if (Object.keys(errors).length)
      return res.html(ReviewUI.display(req, x.b, x.courts, v, errors), 400);
    try {
      Review.create(x.c.customerId, v.courtId, x.b.bookingId, v.rating, v.comment);
    } catch (error) {
      if (error.errcode === 2067) {
        req.flash('error', 'Already reviewed.');
        return res.redirect(`/reviews/new/${x.b.bookingId}`);
      }
      console.error(error);
      return res.html(
        ReviewUI.display(req, x.b, x.courts, v, {
          submit: 'Could not save the review. Please try again.',
        }),
        500
      );
    }
    req.flash('success', 'Thank you! Your review has been posted.');
    return res.redirect('/my-bookings');
  },
};

module.exports = function register(app) {
  app.get('/', home);
  app.get('/courts', fresh, SearchCourtController.search);
  app.get('/availability', fresh, AvailabilityController.show);
  app.get('/my-bookings', requireRole('CUSTOMER'), fresh, HistoryController.list);
  app.get('/my-bookings/:id', requireRole('CUSTOMER'), fresh, HistoryController.show);
  app.get('/reviews/new/:id', requireRole('CUSTOMER'), fresh, ReviewController.form);
  app.post('/reviews/:id', requireRole('CUSTOMER'), fresh, ReviewController.submit);
};
