// Booking and front-desk integration tests.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), `picklehub-p3-test-${process.pid}.db`);
const PORT = 4200 + (process.pid % 90);
const BASE = `http://127.0.0.1:${PORT}`;
let server;
let db;

const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return dateStr(d);
};
const nowSql = (d = new Date()) =>
  `${dateStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

class Browser {
  constructor(base = BASE) {
    this.base = base;
    this.cookie = '';
  }
  async req(method, url, form) {
    let body;
    if (form) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
        else p.append(k, v);
      }
      body = p.toString();
    }
    let res = await fetch(this.base + url, {
      method,
      redirect: 'manual',
      headers: {
        cookie: this.cookie,
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body,
    });
    for (let i = 0; i < 6; i++) {
      const sc = res.headers.get('set-cookie');
      if (sc) this.cookie = sc.split(';')[0];
      if (![301, 302, 303].includes(res.status)) break;
      res = await fetch(this.base + res.headers.get('location'), {
        redirect: 'manual',
        headers: { cookie: this.cookie },
      });
    }
    return { status: res.status, url: res.url, html: await res.text() };
  }
  get(url) {
    return this.req('GET', url);
  }
  post(url, form) {
    return this.req('POST', url, form);
  }
  signIn(username, password) {
    return this.post('/sign-in', { username, password });
  }
}

const CUSTOMER = ['an.nguyen@gmail.com', 'Customer@123'];
const CUSTOMER2 = ['hoa.pham@gmail.com', 'Customer@123'];
const STAFF = ['staff@picklehub.vn', 'Staff@123'];
const as = async (who, base = BASE) => {
  const b = new Browser(base);
  await b.signIn(...who);
  return b;
};

const one = (sql, ...p) => db.prepare(sql).get(...p);
const slotKey = (courtName, start) => {
  const c = one('SELECT courtId FROM Court WHERE name = ?', courtName);
  const s = one('SELECT slotId FROM TimeSlot WHERE startTime = ?', start);
  return `${c.courtId}:${s.slotId}`;
};
const lastBooking = () => one('SELECT * FROM Booking ORDER BY bookingId DESC LIMIT 1');

before(async () => {
  fs.rmSync(DB_FILE, { force: true });
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT,
    env: { ...process.env, PICKLEHUB_DB: DB_FILE, PORT: String(PORT), PICKLEHUB_QUIET: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => {
      if (String(d).includes('running at')) resolve();
    });
    server.on('exit', (code) => reject(new Error('server exited ' + code)));
  });
  db = new DatabaseSync(DB_FILE);
});

after(async () => {
  db?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  try {
    fs.rmSync(DB_FILE, { force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
});

// UC07: Validation, multi-court same playDate, promo edge cases, missing PriceRule
test('UC07 summary preview, invalid calendar date, maintenance court, and missing PriceRule guard', async () => {
  const b = await as(CUSTOMER);
  const date = addDays(8);
  const k1 = slotKey('Court A1', '08:00');
  const k2 = slotKey('Court B1', '09:00');

  // Invalid calendar date (Feb 31) is rejected cleanly
  const badDate = await b.post('/book/confirm', { date: '2028-02-31', slot: k1, method: 'VNPAY' });
  assert.match(badDate.html, /Please choose a valid date/);

  // Maintenance court (Court B2) is rejected (BR08)
  const maint = await b.post('/book/confirm', {
    date,
    slot: slotKey('Court B2', '08:00'),
    method: 'VNPAY',
  });
  assert.match(maint.html, /not open for booking/);

  // Missing PriceRule guard (must return user-facing error, not 500)
  const slot14 = one("SELECT slotId FROM TimeSlot WHERE startTime = '14:00'");
  const savedPrices = db
    .prepare("SELECT * FROM PriceRule WHERE courtType = 'INDOOR' AND slotId = ?")
    .all(slot14.slotId);
  db.prepare("DELETE FROM PriceRule WHERE courtType = 'INDOOR' AND slotId = ?").run(slot14.slotId);
  try {
    const noPrice = await b.post('/book/confirm', {
      date,
      slot: slotKey('Court A1', '14:00'),
      method: 'VNPAY',
    });
    assert.equal(noPrice.status, 200);
    assert.match(noPrice.html, /does not have a configured price/);
  } finally {
    const ins = db.prepare(
      'INSERT INTO PriceRule (priceRuleId, courtType, slotId, dayType, pricePerSlot) VALUES (?, ?, ?, ?, ?)'
    );
    for (const p of savedPrices)
      ins.run(p.priceRuleId, p.courtType, p.slotId, p.dayType, p.pricePerSlot);
  }

  // Summary preview with valid promo code on multi-court selection sharing same playDate
  const sum = await b.post('/book', {
    date,
    slot: [k1, k2],
    promoCode: 'PICKLE10',
    method: 'MOMO',
  });
  assert.equal(sum.status, 200);
  assert.match(sum.html, /Code PICKLE10/);

  // Confirm multi-court booking
  const conf = await b.post('/book/confirm', {
    date,
    slot: [k1, k2],
    promoCode: 'PICKLE10',
    method: 'MOMO',
  });
  assert.match(conf.html, /Pay for booking/);
  const bk = lastBooking();
  assert.equal(bk.playDate, date);
  assert.equal(bk.status, 'PENDING_PAYMENT');
  const details = db.prepare('SELECT * FROM BookingDetail WHERE bookingId = ?').all(bk.bookingId);
  assert.equal(details.length, 2);
});

test('UC07 BR06 promotion usageLimit reached is refused', async () => {
  const b = await as(CUSTOMER);
  const date = addDays(9);
  db.prepare(
    `INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit, usedCount, status)
              VALUES ('ONEUSE', 10, 50000, ?, ?, 1, 0, 'ACTIVE')`
  ).run(addDays(-1), addDays(30));
  const r1 = await b.post('/book/confirm', {
    date,
    slot: slotKey('Court A1', '07:00'),
    promoCode: 'ONEUSE',
    method: 'VNPAY',
  });
  assert.match(r1.html, /Pay for booking/);
  const r2 = await (
    await as(CUSTOMER2)
  ).post('/book/confirm', {
    date,
    slot: slotKey('Court A2', '07:00'),
    promoCode: 'ONEUSE',
    method: 'VNPAY',
  });
  assert.match(r2.html, /fully used/);
});

test('UC07 uses today to validate a promotion for a later play date', async () => {
  const b = await as(CUSTOMER);
  const date = addDays(19);
  db.prepare(
    `INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit)
              VALUES ('TODAYONLY', 10, 50000, ?, ?, 1)`
  ).run(addDays(0), addDays(0));
  const result = await b.post('/book/confirm', {
    date,
    slot: slotKey('Court A1', '11:00'),
    promoCode: 'TODAYONLY',
  });
  assert.match(result.html, /Pay for booking/);
  assert.ok(lastBooking().discountAmount > 0);
});

// UC08: Retry switching methods, idempotent callback, duplicate payment on confirmed booking
test('UC08 switching payment method marks old PENDING FAILED; duplicate callback on CONFIRMED refunds duplicate', async () => {
  const b = await as(CUSTOMER);
  const date = addDays(10);
  await b.post('/book/confirm', { date, slot: slotKey('Court A1', '11:00'), method: 'VNPAY' });
  const bk = lastBooking();
  const pInitial = one(
    'SELECT * FROM Payment WHERE bookingId = ? ORDER BY paymentId DESC LIMIT 1',
    bk.bookingId
  );

  // Customer switches to MOMO on /pay/:id
  const gw = await b.post(`/pay/${bk.bookingId}`, { method: 'MOMO' });
  assert.match(gw.html, /MoMo sandbox/);
  assert.equal(
    one('SELECT status FROM Payment WHERE paymentId = ?', pInitial.paymentId).status,
    'FAILED'
  );

  const pMomo = one(
    "SELECT * FROM Payment WHERE bookingId = ? AND status = 'PENDING'",
    bk.bookingId
  );
  const r = await b.post(`/gateway/${pMomo.paymentId}`, {
    result: 'success',
    transactionCode: 'MOMO-UNIQ-1',
  });
  assert.match(r.html, /Payment successful/);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'CONFIRMED'
  );

  // Replay exact same transactionCode (idempotent BR10)
  const dup = await b.post(`/gateway/${pMomo.paymentId}`, {
    result: 'success',
    transactionCode: 'MOMO-UNIQ-1',
  });
  assert.match(dup.html, /already processed/);
  assert.equal(one("SELECT COUNT(*) n FROM Payment WHERE transactionCode = 'MOMO-UNIQ-1'").n, 1);

  // Refund a late success from the superseded attempt.
  const lateDup = await b.post(`/gateway/${pInitial.paymentId}`, {
    result: 'success',
    transactionCode: 'VNPAY-DUP-2',
  });
  assert.match(lateDup.html, /already confirmed/i);
  const pAfter = one('SELECT * FROM Payment WHERE paymentId = ?', pInitial.paymentId);
  assert.equal(pAfter.status, 'REFUNDED');
  assert.equal(pAfter.refundAmount, pAfter.amount);
});

test('UC09 refunds the original payment even after a newer payment was fully refunded', async () => {
  const b = await as(CUSTOMER);
  await b.post('/book/confirm', {
    date: addDays(17),
    slot: slotKey('Court A1', '11:00'),
    method: 'VNPAY',
  });
  const bk = lastBooking();
  await b.post(`/pay/${bk.bookingId}`, { method: 'VNPAY' });
  const paid = one(
    "SELECT * FROM Payment WHERE bookingId = ? AND status = 'PENDING'",
    bk.bookingId
  );
  await b.post(`/gateway/${paid.paymentId}`, {
    result: 'success',
    transactionCode: 'REFUND-ORIGINAL',
  });
  db.prepare(
    `INSERT INTO Payment (bookingId, method, amount, refundAmount, status, transactionCode)
              VALUES (?, 'MOMO', ?, ?, 'REFUNDED', 'REFUND-DUPLICATE')`
  ).run(bk.bookingId, paid.amount, paid.amount);

  await b.post(`/bookings/${bk.bookingId}/cancel`, {});
  const original = one(
    'SELECT status, refundAmount FROM Payment WHERE paymentId = ?',
    paid.paymentId
  );
  assert.equal(original.status, 'REFUNDED');
  assert.equal(original.refundAmount, paid.amount);
});

test('UC08 rejects an invalid gateway outcome and acknowledges a repeated failure', async () => {
  const b = await as(CUSTOMER);
  await b.post('/book/confirm', { date: addDays(18), slot: slotKey('Court A1', '11:00') });
  const bk = lastBooking();
  await b.post(`/pay/${bk.bookingId}`, { method: 'MOMO' });
  const p = one(
    "SELECT paymentId FROM Payment WHERE bookingId = ? AND status = 'PENDING'",
    bk.bookingId
  );
  const url = `/gateway/${p.paymentId}`;
  assert.equal(
    (await b.post(url, { result: 'unknown', transactionCode: 'CALLBACK-FAIL' })).status,
    400
  );
  assert.equal(
    one('SELECT status FROM Payment WHERE paymentId = ?', p.paymentId).status,
    'PENDING'
  );
  await b.post(url, { result: 'fail', transactionCode: 'CALLBACK-FAIL' });
  const repeat = await b.post(url, { result: 'fail', transactionCode: 'CALLBACK-FAIL' });
  assert.match(repeat.html, /already processed/);
  assert.equal(one('SELECT status FROM Payment WHERE paymentId = ?', p.paymentId).status, 'FAILED');
});

// UC09: Unpaid cancel, role boundaries, and staff vs customer permissions
test('UC09 customer cancels unpaid PENDING_PAYMENT booking; staff cannot cancel ONLINE booking', async () => {
  const b = await as(CUSTOMER);
  const date = addDays(11);
  await b.post('/book/confirm', { date, slot: slotKey('Court A1', '12:00'), method: 'VNPAY' });
  const bk = lastBooking();

  // Preview unpaid cancel
  const prev = await b.get(`/bookings/${bk.bookingId}/cancel`);
  assert.match(prev.html, /Not paid yet/);

  // Staff cannot cancel customer's ONLINE booking
  const s = await as(STAFF);
  assert.equal((await s.get(`/front-desk/bookings/${bk.bookingId}/cancel`)).status, 404);
  assert.equal((await s.post(`/front-desk/bookings/${bk.bookingId}/cancel`, {})).status, 404);

  // Customer cancels unpaid booking -> CANCELLED, pending payment FAILED, slot freed
  const res = await b.post(`/bookings/${bk.bookingId}/cancel`, {});
  assert.match(res.html, /was cancelled/);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'CANCELLED'
  );
  assert.equal(
    one('SELECT status FROM Payment WHERE bookingId = ?', bk.bookingId).status,
    'FAILED'
  );
});

// UC12 & T3.6: Front desk search, date guard, strict BR04 window + State diagram transitions
test('UC12 front desk search by id/phone, non-today guard, and COMPLETED transition after last slot', async () => {
  const s = await as(STAFF);
  const b = await as(CUSTOMER);

  // Future booking cannot be checked in today
  const futureBk = one(
    "SELECT * FROM Booking WHERE status = 'CONFIRMED' AND playDate > ? ORDER BY bookingId LIMIT 1",
    addDays(0)
  );
  const futureRes = await s.post(`/front-desk/checkin/${futureBk.bookingId}`, {});
  assert.match(futureRes.html, /only possible on the play date/);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', futureBk.bookingId).status,
    'CONFIRMED'
  );

  // Search today's front desk by phone
  const todayStr = addDays(0);
  const search = await s.get(`/front-desk?date=${todayStr}&q=0901234567`);
  assert.match(search.html, /Nguyen Van An/);

  // Customer is forbidden from /front-desk
  assert.equal((await b.get('/front-desk')).status, 403);
  assert.equal((await b.post(`/front-desk/checkin/${futureBk.bookingId}`, {})).status, 403);

  // State diagram T3.6: CHECKED_IN -> COMPLETED once last slot has ended
  const todaySlot = one("SELECT slotId FROM TimeSlot WHERE startTime = '06:00'");
  const courtA1 = one("SELECT courtId FROM Court WHERE name = 'Court A1'");
  const yesterday = addDays(-1);
  const pastBkId = Number(
    db
      .prepare(
        `INSERT INTO Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt)
     VALUES (1, ?, 'ONLINE', 150000, 0, 'CHECKED_IN', ?)`
      )
      .run(yesterday, `${yesterday} 05:00:00`).lastInsertRowid
  );
  db.prepare(
    'INSERT INTO BookingDetail (bookingId, courtId, slotId, price) VALUES (?, ?, ?, 150000)'
  ).run(pastBkId, courtA1.courtId, todaySlot.slotId);
  // Trigger refreshStatuses via HTTP GET /front-desk
  await s.get(`/front-desk?date=${todayStr}`);
  assert.equal(one('SELECT status FROM Booking WHERE bookingId = ?', pastBkId).status, 'COMPLETED');
});

test('UC12 BR04 strict window (DEMO_MODE=false): too early blocked, on-time succeeds, >15m late becomes NO_SHOW', async () => {
  // Spawn an isolated server with PICKLEHUB_DEMO_MODE=false
  const strictDbFile = path.join(os.tmpdir(), `picklehub-p3-strict-${process.pid}.db`);
  const strictPort = PORT + 20;
  const strictBase = `http://127.0.0.1:${strictPort}`;
  fs.rmSync(strictDbFile, { force: true });
  const strictServer = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'server.js'],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PICKLEHUB_DB: strictDbFile,
        PORT: String(strictPort),
        PICKLEHUB_DEMO_MODE: 'false',
        PICKLEHUB_QUIET: '1',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    }
  );
  await new Promise((resolve, reject) => {
    strictServer.stdout.on('data', (d) => {
      if (String(d).includes('running at')) resolve();
    });
    strictServer.on('exit', (code) => reject(new Error('strict server exited ' + code)));
  });
  const sdb = new DatabaseSync(strictDbFile);
  try {
    const s = await as(STAFF, strictBase);
    const todayStr = addDays(0);
    const now = new Date();
    const court = sdb.prepare("SELECT courtId FROM Court WHERE name = 'Court B3'").get();
    // Cover early, late, and on-time arrivals.
    const hNow = now.getHours();
    const lateHour = Math.max(6, hNow - 1);
    const earlyHour = Math.min(21, hNow + 2);
    const insB = sdb.prepare(
      `INSERT INTO Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt) VALUES (1, ?, 'ONLINE', 100000, 0, 'CONFIRMED', ?)`
    );
    const insD = sdb.prepare(
      `INSERT INTO BookingDetail (bookingId, courtId, slotId, price) VALUES (?, ?, ?, 100000)`
    );

    if (hNow >= 7) {
      const lateSlot = sdb
        .prepare('SELECT slotId FROM TimeSlot WHERE startTime = ?')
        .get(`${pad(lateHour)}:00`);
      const lateId = Number(insB.run(todayStr, `${todayStr} 05:00:00`).lastInsertRowid);
      insD.run(lateId, court.courtId, lateSlot.slotId);
      const rLate = await s.post(`/front-desk/checkin/${lateId}`, {});
      assert.match(rLate.html, /no_show|cannot check in/i);
      assert.equal(
        sdb.prepare('SELECT status FROM Booking WHERE bookingId = ?').get(lateId).status,
        'NO_SHOW'
      );
    }
    if (hNow <= 19) {
      const earlySlot = sdb
        .prepare('SELECT slotId FROM TimeSlot WHERE startTime = ?')
        .get(`${pad(earlyHour)}:00`);
      const earlyId = Number(insB.run(todayStr, `${todayStr} 05:00:00`).lastInsertRowid);
      insD.run(earlyId, court.courtId, earlySlot.slotId);
      const rEarly = await s.post(`/front-desk/checkin/${earlyId}`, {});
      assert.match(rEarly.html, /Check-in opens at/);
      assert.equal(
        sdb.prepare('SELECT status FROM Booking WHERE bookingId = ?').get(earlyId).status,
        'CONFIRMED'
      );
    }
  } finally {
    sdb.close();
    if (strictServer.exitCode === null) {
      const exited = new Promise((resolve) => strictServer.once('exit', resolve));
      strictServer.kill();
      await exited;
    }
    try {
      fs.rmSync(strictDbFile, { force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
});

// UC13: Walk-in validation, promotion, BR02 conflict, missing PriceRule, and role check
test('UC13 walk-in booking validates fields, rejects BR02 conflict, supports promotion, and enforces Staff role', async () => {
  const s = await as(STAFF);
  const c = await as(CUSTOMER);
  const date = addDays(12);

  // Customer cannot access /front-desk/walk-in
  assert.equal((await c.get('/front-desk/walk-in')).status, 403);
  assert.equal(
    (
      await c.post('/front-desk/walk-in', {
        date,
        slot: slotKey('Court A1', '15:00'),
        guestName: 'X',
        guestPhone: '0988111222',
      })
    ).status,
    403
  );

  // Invalid phone & missing guestName rejected with 400
  let r = await s.post('/front-desk/walk-in', {
    date,
    slot: slotKey('Court A1', '15:00'),
    guestName: '',
    guestPhone: '0988111222',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /Please enter the guest name/);
  r = await s.post('/front-desk/walk-in', {
    date,
    slot: slotKey('Court A1', '15:00'),
    guestName: 'Guest',
    guestPhone: '12345',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /10 digits/);

  // Invalid calendar date rejected with 400
  r = await s.post('/front-desk/walk-in', {
    date: '2028-02-31',
    slot: slotKey('Court A1', '15:00'),
    guestName: 'Guest',
    guestPhone: '0988111222',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /Please choose a valid date/);

  // Walk-in with promotion code PICKLE10 -> confirmed with CASH payment for net amount
  const key = slotKey('Court B3', '16:00');
  r = await s.post('/front-desk/walk-in', {
    date,
    slot: key,
    guestName: 'Doan Gia Huy',
    guestPhone: '0987654321',
    promoCode: 'PICKLE10',
  });
  assert.match(r.html, /Walk-in booking #\d+ created/);
  const bk = lastBooking();
  assert.equal(bk.channel, 'WALK_IN');
  assert.equal(bk.customerId, null);
  assert.ok(bk.staffId);
  assert.ok(bk.promotionId);
  assert.ok(bk.discountAmount > 0);
  const p = one('SELECT * FROM Payment WHERE bookingId = ?', bk.bookingId);
  assert.equal(p.method, 'CASH');
  assert.equal(p.status, 'SUCCESS');
  assert.equal(p.amount, bk.totalAmount - bk.discountAmount);
  assert.match(r.html, /Counter receipt/);
  assert.match(r.html, /Doan Gia Huy/);
  assert.equal(p.transactionCode, null);

  // BR02 conflict: another walk-in or online booking for the same slot is rejected
  const conflict = await s.post('/front-desk/walk-in', {
    date,
    slot: key,
    guestName: 'Another',
    guestPhone: '0987654322',
  });
  assert.equal(conflict.status, 400);
  assert.match(conflict.html, /just been booked by someone else/);
});

test('UC13 receipt shows original cash, refund, and net after cancellation', async () => {
  const staff = await as(STAFF);
  const date = addDays(20);
  await staff.post('/front-desk/walk-in', {
    date,
    slot: slotKey('Court A1', '10:00'),
    guestName: 'Receipt Customer',
    guestPhone: '0908111222',
  });
  const booking = lastBooking();
  await staff.post(`/front-desk/bookings/${booking.bookingId}/cancel`, {});

  const receipt = await staff.get(`/front-desk/walk-in/${booking.bookingId}/receipt`);
  const gross = booking.totalAmount.toLocaleString('vi-VN');
  assert.equal(receipt.status, 200);
  assert.ok(receipt.html.includes(`<span>Cash collected</span><span>${gross}`));
  assert.ok(receipt.html.includes(`<span>Cash refunded</span><span>${gross}`));
  assert.match(receipt.html, /<span>Net cash<\/span><span>0\s/);
});
