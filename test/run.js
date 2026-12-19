// HTTP integration tests using an isolated SQLite database.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), `picklehub-test-${process.pid}.db`);
const PORT = 3900 + (process.pid % 90);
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

// Preserve the session cookie across requests.
class Browser {
  constructor() {
    this.cookie = '';
  }
  async req(method, url, form) {
    let res = await fetch(BASE + url, {
      method,
      redirect: 'manual',
      headers: {
        cookie: this.cookie,
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    for (let i = 0; i < 5; i++) {
      const sc = res.headers.get('set-cookie');
      if (sc) this.cookie = sc.split(';')[0];
      if (![301, 302, 303].includes(res.status)) break;
      res = await fetch(BASE + res.headers.get('location'), {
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
  async signIn(username, password) {
    return this.post('/sign-in', { username, password });
  }
}

const CUSTOMER = ['an.nguyen@gmail.com', 'Customer@123'];
const STAFF = ['staff@picklehub.vn', 'Staff@123'];
const OWNER = ['owner@picklehub.vn', 'Owner@123'];
const as = async (who) => {
  const b = new Browser();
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
const otpFrom = (html) => (html.match(/your OTP is (\d{6})/) || [])[1];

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
  // Windows releases the database lock after the server exits.
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  try {
    fs.rmSync(DB_FILE, { force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* the file is in the temp folder; a leftover copy does not affect the results */
  }
});

test('SQLite startup upgrades legacy Staff and preserves walk-in references', () => {
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'picklehub-legacy-'));
  const dbPath = path.join(legacyDir, 'legacy.db');
  const legacy = new DatabaseSync(dbPath);
  try {
    const schema = fs
      .readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8')
      .replace(/phone +TEXT +UNIQUE,/, 'phone TEXT NOT NULL UNIQUE,')
      .replace(/shift +TEXT +NOT NULL/, 'shift TEXT')
      .replace(/^ +passwordResetAttempts.+\n/m, '')
      .replace(/^CREATE TABLE IF NOT EXISTS PaymentCallback \([\s\S]*?^\);/m, '');
    legacy.exec(schema);
    legacy.exec(`
      INSERT INTO Account (accountId, username, email, passwordHash, role) VALUES (1, 'staff', 'staff@example.com', 'fixture', 'STAFF');
      INSERT INTO Staff (staffId, accountId, fullName, phone) VALUES (4, 1, 'Existing staff', '0912000001');
      UPDATE sqlite_sequence SET seq = 8 WHERE name = 'Staff';
      INSERT INTO Booking (staffId, playDate, channel, status) VALUES (4, '2027-01-10', 'WALK_IN', 'COMPLETED');
    `);
    const migrated = spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '-e',
        "const db = require('./core/db'); db.close();",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, PICKLEHUB_DB: dbPath },
        encoding: 'utf8',
      }
    );
    assert.equal(migrated.status, 0, migrated.stderr);
    assert.equal(legacy.prepare('SELECT staffId FROM Booking').get().staffId, 4);
    assert.equal(
      legacy.prepare('SELECT shift FROM Staff WHERE staffId = 4').get().shift,
      'Morning'
    );
    assert.equal(
      legacy.prepare('SELECT passwordResetAttempts FROM Account').get().passwordResetAttempts,
      0
    );
    legacy.exec(`
      INSERT INTO Account (accountId, username, email, passwordHash, role) VALUES (2, 'new', 'new@example.com', 'fixture', 'STAFF');
      INSERT INTO Staff (accountId, fullName, phone, shift) VALUES (2, 'New staff', NULL, 'Evening');
    `);
    assert.equal(legacy.prepare('SELECT staffId FROM Staff WHERE accountId = 2').get().staffId, 9);
    assert.deepEqual(legacy.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    legacy.close();
    fs.rmSync(dbPath, { force: true });
    fs.rmdirSync(legacyDir);
  }
});

// P1 – Account (UC01–UC04)
test('TC01 UC01 register with valid data creates Account (email) and Customer', async () => {
  const b = new Browser();
  const r = await b.post('/register', {
    fullName: 'Tran Minh Khoa',
    phone: '0933111222',
    email: 'Khoa.Tran@Gmail.com',
    password: 'Pickle@2026',
    confirmPassword: 'Pickle@2026',
    agree: 'on',
  });
  assert.match(r.html, /Registration successful/);
  const a = one("SELECT * FROM Account WHERE email = 'khoa.tran@gmail.com'");
  assert.equal(a.role, 'CUSTOMER');
  assert.equal(a.status, 'ACTIVE');
  const c = one('SELECT * FROM Customer WHERE accountId = ?', a.accountId);
  assert.equal(c.phone, '0933111222');
  assert.equal('email' in c, false, 'Customer has no email column');
});

test('TC02 UC01 email already used by an account of any role is rejected', async () => {
  const r = await new Browser().post('/register', {
    fullName: 'X',
    phone: '0933111333',
    email: 'staff@picklehub.vn',
    password: 'Pickle@2026',
    confirmPassword: 'Pickle@2026',
    agree: 'on',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /already registered/);
  assert.equal(one("SELECT COUNT(*) n FROM Customer WHERE phone = '0933111333'").n, 0);
});

test('TC03 UC01 duplicate phone in Customer profile is rejected', async () => {
  const r = await new Browser().post('/register', {
    fullName: 'X',
    phone: '0901234567',
    email: 'new1@gmail.com',
    password: 'Pickle@2026',
    confirmPassword: 'Pickle@2026',
    agree: 'on',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /phone number is already registered/);
});

test('UC01 keeps phone sign-in unambiguous across customer and staff accounts', async () => {
  const r = await new Browser().post('/register', {
    fullName: 'New Customer',
    phone: '0912000001',
    email: 'phone-conflict@example.com',
    password: 'Pickle@2026',
    confirmPassword: 'Pickle@2026',
    agree: 'on',
  });
  assert.equal(r.status, 400);
  assert.equal(
    one('SELECT accountId FROM Account WHERE email = ?', 'phone-conflict@example.com'),
    undefined
  );
});

test('TC04 UC01 short password and mismatch are rejected (BR07)', async () => {
  let r = await new Browser().post('/register', {
    fullName: 'X',
    phone: '0933111444',
    email: 'new2@gmail.com',
    password: 'abc123',
    confirmPassword: 'abc123',
    agree: 'on',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /at least 8 characters/);
  r = await new Browser().post('/register', {
    fullName: 'X',
    phone: '0933111444',
    email: 'new2@gmail.com',
    password: 'Pickle@2026',
    confirmPassword: 'Pickle@2027',
    agree: 'on',
  });
  assert.match(r.html, /Passwords do not match/);
});

test('TC05 UC02 sign in redirects by role (Customer, Staff, Owner)', async () => {
  assert.equal(new URL((await new Browser().signIn(...CUSTOMER)).url).pathname, '/');
  assert.equal(new URL((await new Browser().signIn(...STAFF)).url).pathname, '/front-desk');
  assert.equal(new URL((await new Browser().signIn(...OWNER)).url).pathname, '/admin');
});

test('TC06 UC02 sign in with phone number', async () => {
  const r = await new Browser().signIn('0907654321', 'Customer@123');
  assert.match(r.html, /Pham Thi Hoa/);
});

test('TC07 UC02 wrong password shows one neutral message', async () => {
  const r = await new Browser().signIn('an.nguyen@gmail.com', 'wrong-pass');
  assert.equal(r.status, 401);
  assert.match(r.html, /Incorrect email or password/);
});

test('TC08 UC02 locked account cannot sign in', async () => {
  const r = await new Browser().signIn('staff2@picklehub.vn', 'Staff@123');
  assert.equal(r.status, 403);
  assert.match(r.html, /locked/);
});

async function resetPassword(email, newPassword) {
  const b = new Browser();
  const r1 = await b.post('/forgot-password', { email });
  const otp = otpFrom(r1.html);
  assert.ok(otp, 'OTP shown in demo mode');
  return {
    b,
    otp,
    r2: await b.post('/reset-password', { email, otp, newPassword, confirmPassword: newPassword }),
  };
}

test('TC09 UC03 customer resets password; OTP stored as hash and cleared after use', async () => {
  const b = new Browser();
  const r1 = await b.post('/forgot-password', { email: 'hoa.pham@gmail.com' });
  const otp = otpFrom(r1.html);
  const a = one("SELECT * FROM Account WHERE email = 'hoa.pham@gmail.com'");
  assert.ok(
    a.passwordResetOtpHash && !a.passwordResetOtpHash.includes(otp),
    'only the hash is stored'
  );
  assert.ok(new Date(a.passwordResetExpiresAt) > new Date());
  const r2 = await b.post('/reset-password', {
    email: 'hoa.pham@gmail.com',
    otp,
    newPassword: 'Court#2026',
    confirmPassword: 'Court#2026',
  });
  assert.match(r2.html, /Password changed/);
  assert.equal(
    one("SELECT passwordResetOtpHash h FROM Account WHERE email = 'hoa.pham@gmail.com'").h,
    null
  );
  assert.equal(
    new URL((await new Browser().signIn('hoa.pham@gmail.com', 'Court#2026')).url).pathname,
    '/'
  );
  // one-time: the same OTP cannot be used again
  const r3 = await new Browser().post('/reset-password', {
    email: 'hoa.pham@gmail.com',
    otp,
    newPassword: 'Other#2026',
    confirmPassword: 'Other#2026',
  });
  assert.equal(r3.status, 400);
  assert.match(r3.html, /expired or was already used/);
});

test('TC10 UC03 staff and owner can reset their password too', async () => {
  for (const [email, pw] of [
    ['staff@picklehub.vn', 'Staff#2026x'],
    ['owner@picklehub.vn', 'Owner#2026x'],
  ]) {
    const { r2 } = await resetPassword(email, pw);
    assert.match(r2.html, /Password changed/);
  }
  // restore the demo passwords for the other tests
  await resetPassword('staff@picklehub.vn', 'Staff@123');
  await resetPassword('owner@picklehub.vn', 'Owner@123');
});

test('TC11 UC03 expired OTP is rejected (BR07, 5 minutes)', async () => {
  const b = new Browser();
  const otp = otpFrom((await b.post('/forgot-password', { email: 'an.nguyen@gmail.com' })).html);
  db.prepare(
    "UPDATE Account SET passwordResetExpiresAt = ? WHERE email = 'an.nguyen@gmail.com'"
  ).run(new Date(Date.now() - 1000).toISOString());
  const r = await b.post('/reset-password', {
    email: 'an.nguyen@gmail.com',
    otp,
    newPassword: 'Court#2026',
    confirmPassword: 'Court#2026',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /expired/);
});

test('TC12 UC03 unregistered email gets no OTP', async () => {
  const r = await new Browser().post('/forgot-password', { email: 'nobody@gmail.com' });
  assert.equal(r.status, 404);
  assert.match(r.html, /not registered/);
});

test('TC13 UC03 is only for signed-out users', async () => {
  const b = await as(CUSTOMER);
  const r = await b.get('/forgot-password');
  assert.equal(new URL(r.url).pathname, '/');
});

test('TC13a UC02 sign in ignores an external next= link (no open redirect)', async () => {
  for (const next of ['//evil.example.com', '/\\evil.example.com']) {
    const b = new Browser();
    const r = await b.post('/sign-in?next=' + encodeURIComponent(next), {
      username: CUSTOMER[0],
      password: CUSTOMER[1],
    });
    assert.equal(new URL(r.url).origin, new URL(BASE).origin);
    assert.equal(new URL(r.url).pathname, '/');
  }
});

test('UC02 returns a canonical local route after sign-in', async () => {
  const next = '/courts/../my-bookings?status=COMPLETED#history';
  const response = await fetch(BASE + '/sign-in?next=' + encodeURIComponent(next), {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({ username: CUSTOMER[0], password: CUSTOMER[1] }),
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/my-bookings?status=COMPLETED#history');
});

test('TC13b UC03 OTP is cancelled after 5 wrong codes (BR07)', async () => {
  const b = new Browser();
  const otp = otpFrom((await b.post('/forgot-password', { email: 'an.nguyen@gmail.com' })).html);
  const wrongOtp = otp === '000000' ? '111111' : '000000';
  let r;
  for (let i = 0; i < 5; i++)
    r = await b.post('/reset-password', {
      email: 'an.nguyen@gmail.com',
      otp: wrongOtp,
      newPassword: 'Court#2026',
      confirmPassword: 'Court#2026',
    });
  assert.match(r.html, /Too many incorrect codes/);
  const lockedOtp = one(
    'SELECT passwordResetAttempts, passwordResetOtpHash FROM Account WHERE email = ?',
    'an.nguyen@gmail.com'
  );
  assert.equal(lockedOtp.passwordResetAttempts, 5);
  assert.equal(lockedOtp.passwordResetOtpHash, null);
  r = await b.post('/reset-password', {
    email: 'an.nguyen@gmail.com',
    otp,
    newPassword: 'Court#2026',
    confirmPassword: 'Court#2026',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /expired or was already used/);
});

test('TC14 UC04 update phone; email shown from Account', async () => {
  const b = await as(CUSTOMER);
  const p = await b.get('/profile');
  assert.match(p.html, /an\.nguyen@gmail\.com/);
  const r = await b.post('/profile', { fullName: 'Nguyen Van An', phone: '0901234560' });
  assert.match(r.html, /Profile updated/);
  assert.equal(
    one("SELECT phone FROM Customer WHERE fullName = 'Nguyen Van An'").phone,
    '0901234560'
  );
  await b.post('/profile', { fullName: 'Nguyen Van An', phone: '0901234567' });
});

test('TC15 UC04 change password with wrong current password is rejected', async () => {
  const b = await as(CUSTOMER);
  const r = await b.post('/profile/password', {
    currentPassword: 'nope',
    newPassword: 'Court#2026',
    confirmPassword: 'Court#2026',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /Current password is incorrect/);
});

// P2 – Browse (UC05, UC06, UC10, UC11)
test('UC05 search shows only AVAILABLE courts (BR08)', async () => {
  const r = await new Browser().get(`/courts?date=${addDays(5)}`);
  assert.match(r.html, /Court A1/);
  assert.doesNotMatch(r.html, /Court B2/);
});

test('UC06 availability grid shows prices and hides maintenance court', async () => {
  const r = await new Browser().get(`/availability?date=${addDays(5)}`);
  assert.match(r.html, /slotgrid/);
  assert.doesNotMatch(r.html, /Court B2/);
});

test('UC05 rejects unknown court type and time slot filters', async () => {
  const b = new Browser();
  const date = addDays(5);
  const futureYear = addDays(370).slice(0, 4);
  const invalidDate = await b.get(`/courts?date=${futureYear}-02-31`);
  assert.equal(invalidDate.status, 400);
  for (const filter of ['type=OTHER', 'slotId=99999']) {
    const r = await b.get(`/courts?date=${date}&${filter}`);
    assert.equal(r.status, 400);
    assert.doesNotMatch(r.html, /court\(s\) found/);
  }
});

test('UC05 and UC06 exclude slots without a matching price', async () => {
  const date = addDays(5);
  const slot = one("SELECT slotId FROM TimeSlot WHERE startTime = '08:00'");
  const key = slotKey('Court A1', '08:00');
  const prices = db
    .prepare("SELECT * FROM PriceRule WHERE courtType = 'INDOOR' AND slotId = ?")
    .all(slot.slotId);
  db.prepare("DELETE FROM PriceRule WHERE courtType = 'INDOOR' AND slotId = ?").run(slot.slotId);
  try {
    const search = await new Browser().get(
      `/courts?date=${date}&slotId=${slot.slotId}&type=INDOOR`
    );
    assert.match(search.html, /No court matches/);
    const grid = await (await as(CUSTOMER)).get(`/availability?date=${date}&type=INDOOR`);
    assert.match(grid.html, /No price/);
    assert.doesNotMatch(grid.html, new RegExp(`value="${key}"`));
  } finally {
    const insert = db.prepare(
      'INSERT INTO PriceRule (priceRuleId, courtType, slotId, dayType, pricePerSlot) VALUES (?, ?, ?, ?, ?)'
    );
    for (const p of prices)
      insert.run(p.priceRuleId, p.courtType, p.slotId, p.dayType, p.pricePerSlot);
  }
});

test('UC06 invalid date preserves the previously shown availability grid', async () => {
  const previousDate = addDays(5);
  const r = await new Browser().get(
    `/availability?date=${addDays(-1)}&previousDate=${previousDate}&type=INDOOR`
  );
  assert.equal(r.status, 400);
  assert.match(r.html, /Please choose today or a future date/);
  assert.ok(r.html.includes(`name="date" value="${previousDate}"`));
  assert.match(r.html, /slotgrid/);
});

test('UC10 booking history lists own bookings with play date', async () => {
  const r = await (await as(CUSTOMER)).get('/my-bookings');
  assert.match(r.html, /My bookings/);
  assert.match(r.html, /Court A1/);
});

test('UC10 opens a booking from history with its slots and price summary', async () => {
  const b = await as(CUSTOMER);
  const booking = one(
    "SELECT bookingId FROM Booking WHERE customerId = 1 AND status = 'COMPLETED' ORDER BY bookingId LIMIT 1"
  );
  const history = await b.get('/my-bookings?status=COMPLETED');
  assert.match(history.html, new RegExp(`href="/my-bookings/${booking.bookingId}"`));
  const details = await b.get(`/my-bookings/${booking.bookingId}`);
  assert.equal(details.status, 200);
  assert.match(details.html, /Court A1/);
  assert.match(details.html, /18:00/);
  assert.match(details.html, /Subtotal/);
  assert.match(details.html, /Discount/);

  const other = one(
    "SELECT bookingId FROM Booking WHERE customerId = 2 AND status = 'COMPLETED' LIMIT 1"
  );
  const unavailable = await b.get(`/my-bookings/${other.bookingId}`);
  assert.equal(unavailable.status, 404);
  assert.match(unavailable.html, /Booking unavailable/);
  assert.doesNotMatch(unavailable.html, /Price summary|Court A1/);
});

test('UC10 shows a clear empty state and lets customers clear the status filter', async () => {
  const r = await (await as(CUSTOMER)).get('/my-bookings?status=EXPIRED');
  assert.match(r.html, /No bookings match this status/);
  assert.match(r.html, /href="\/my-bookings">Clear filter/);
});

test('UC11 rejects fractional stars without recording a review', async () => {
  const b = await as(CUSTOMER);
  const booking =
    one(`SELECT b.bookingId, d.courtId FROM Booking b JOIN BookingDetail d ON d.bookingId = b.bookingId
    WHERE b.customerId = 1 AND b.status = 'COMPLETED'
    AND NOT EXISTS (SELECT 1 FROM Review r WHERE r.bookingId = b.bookingId AND r.courtId = d.courtId)`);
  const r = await b.post(`/reviews/${booking.bookingId}`, {
    courtId: booking.courtId,
    rating: '4.5',
  });
  assert.equal(r.status, 400);
  assert.equal(
    one(
      'SELECT COUNT(*) n FROM Review WHERE bookingId = ? AND courtId = ?',
      booking.bookingId,
      booking.courtId
    ).n,
    0
  );
});

test('UC11 review: only COMPLETED, one review per (booking, court) (BR05)', async () => {
  const b = await as(CUSTOMER);
  const done = one(`SELECT b.bookingId FROM Booking b WHERE customerId = 1 AND status = 'COMPLETED'
    AND NOT EXISTS (SELECT 1 FROM Review r WHERE r.bookingId = b.bookingId)`);
  const courtId = one(
    'SELECT courtId FROM BookingDetail WHERE bookingId = ?',
    done.bookingId
  ).courtId;
  const r = await b.post(`/reviews/${done.bookingId}`, { courtId, rating: '4', comment: 'Good' });
  assert.match(r.html, /review has been posted/);
  const again = await b.get(`/reviews/new/${done.bookingId}`);
  assert.match(again.html, /already reviewed/);
  const future = one("SELECT bookingId FROM Booking WHERE customerId = 1 AND status = 'CONFIRMED'");
  assert.match(
    (await b.get(`/reviews/new/${future.bookingId}`)).html,
    /only review a completed booking/
  );
});

// P3 – Booking (UC07, UC08, UC09, UC12, UC13)
async function book(b, date, keys, code = '') {
  return b.post('/book/confirm', { date, slot: keys, promoCode: code, method: 'VNPAY' });
}

test('UC07 book: Booking PENDING_PAYMENT with playDate, holdExpiresAt = +10 min, promotion (BR01, BR06)', async () => {
  const b = await as(CUSTOMER);
  const date = addDays(5);
  const r = await book(b, date, slotKey('Court A1', '08:00'), 'PICKLE10');
  assert.match(r.html, /Pay for booking/);
  const bk = lastBooking();
  assert.equal(bk.status, 'PENDING_PAYMENT');
  assert.equal(bk.playDate, date);
  assert.ok(bk.promotionId);
  assert.ok(bk.discountAmount > 0);
  const mins =
    (new Date(bk.holdExpiresAt.replace(' ', 'T')) - new Date(bk.createdAt.replace(' ', 'T'))) /
    60000;
  assert.equal(mins, 10);
  assert.equal(
    'playDate' in one('SELECT * FROM BookingDetail WHERE bookingId = ?', bk.bookingId),
    false
  );
});

test('UC07 BR02 a held slot cannot be booked twice', async () => {
  const b2 = new Browser();
  await b2.signIn('khoa.tran@gmail.com', 'Pickle@2026');
  const r = await book(b2, addDays(5), slotKey('Court A1', '08:00'));
  assert.match(r.html, /just been booked by someone else/);
});

test('UC07 BR02 concurrent requests for the same slot: only one booking is created', async () => {
  const date = addDays(6);
  const key = slotKey('Court A2', '10:00');
  const [b1, b2] = [await as(CUSTOMER), new Browser()];
  await b2.signIn('khoa.tran@gmail.com', 'Pickle@2026');
  await Promise.all([book(b1, date, key), book(b2, date, key)]);
  const n = one(
    `SELECT COUNT(*) n FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
    WHERE b.playDate = ? AND d.courtId || ':' || d.slotId = ? AND b.status = 'PENDING_PAYMENT'`,
    date,
    key
  ).n;
  assert.equal(n, 1);
});

test('UC07 BR06 expired promotion code is refused', async () => {
  const r = await book(await as(CUSTOMER), addDays(5), slotKey('Court B1', '08:00'), 'OPENING20');
  assert.match(r.html, /not valid on this date/);
});

test('UC08 pay online: success confirms booking; callback is idempotent (BR10)', async () => {
  const b = await as(CUSTOMER);
  const bk = one(
    "SELECT * FROM Booking WHERE customerId = 1 AND status = 'PENDING_PAYMENT' AND playDate = ?",
    addDays(5)
  );
  await b.post(`/pay/${bk.bookingId}`, { method: 'MOMO' });
  const p = one("SELECT * FROM Payment WHERE bookingId = ? AND status = 'PENDING'", bk.bookingId);
  const r = await b.post(`/gateway/${p.paymentId}`, {
    result: 'success',
    transactionCode: 'GW-TEST-1',
  });
  assert.match(r.html, /Payment successful/);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'CONFIRMED'
  );
  assert.equal(
    one('SELECT amount FROM Payment WHERE paymentId = ?', p.paymentId).amount,
    bk.totalAmount - bk.discountAmount
  );
  const again = await b.post(`/gateway/${p.paymentId}`, {
    result: 'success',
    transactionCode: 'GW-TEST-1',
  });
  assert.match(again.html, /already processed/);
  assert.equal(one("SELECT COUNT(*) n FROM Payment WHERE transactionCode = 'GW-TEST-1'").n, 1);
});

test('UC08 failed payment can be retried while the hold lasts', async () => {
  const b = await as(CUSTOMER);
  await book(b, addDays(7), slotKey('Court B1', '09:00'));
  const bk = lastBooking();
  await b.post(`/pay/${bk.bookingId}`, { method: 'VNPAY' });
  const p = one(
    "SELECT * FROM Payment WHERE bookingId = ? AND status = 'PENDING' ORDER BY paymentId DESC",
    bk.bookingId
  );
  const r = await b.post(`/gateway/${p.paymentId}`, {
    result: 'fail',
    transactionCode: 'GW-FAIL-1',
  });
  assert.match(r.html, /Payment failed/);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'PENDING_PAYMENT'
  );
});

test('UC08 BR01 unpaid booking expires after holdExpiresAt and releases the slot', async () => {
  const bk = one(
    "SELECT * FROM Booking WHERE status = 'PENDING_PAYMENT' ORDER BY bookingId DESC LIMIT 1"
  );
  db.prepare('UPDATE Booking SET holdExpiresAt = ? WHERE bookingId = ?').run(
    nowSql(new Date(Date.now() - 60000)),
    bk.bookingId
  );
  const r = await (
    await as(['khoa.tran@gmail.com', 'Pickle@2026'])
  ).get(`/availability?date=${bk.playDate}`);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'EXPIRED'
  );
  assert.ok(r.html.includes(`value="${slotKey('Court B1', '09:00')}"`), 'slot is free again');
});

test('UC08 BR10 late successful callback after EXPIRED: booking stays EXPIRED, payment REFUNDED in full', async () => {
  const b = await as(CUSTOMER);
  const bk = one("SELECT * FROM Booking WHERE status = 'EXPIRED' ORDER BY bookingId DESC LIMIT 1");
  const p = one(
    'SELECT * FROM Payment WHERE bookingId = ? ORDER BY paymentId DESC LIMIT 1',
    bk.bookingId
  );
  const r = await b.post(`/gateway/${p.paymentId}`, {
    result: 'success',
    transactionCode: 'GW-LATE-1',
  });
  assert.match(r.html, /refunded in full/);
  const after = one('SELECT * FROM Payment WHERE paymentId = ?', p.paymentId);
  assert.equal(after.status, 'REFUNDED');
  assert.equal(after.refundAmount, after.amount);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'EXPIRED'
  );
});

test('UC09 BR03 customer cancels ≥ 24h before: 100% refund recorded in refundAmount', async () => {
  const b = await as(CUSTOMER);
  const bk = one(
    "SELECT * FROM Booking WHERE customerId = 1 AND status = 'CONFIRMED' AND playDate = ?",
    addDays(5)
  );
  const r = await b.post(`/bookings/${bk.bookingId}/cancel`, {});
  assert.match(r.html, /was cancelled/);
  const p = one(
    "SELECT * FROM Payment WHERE bookingId = ? AND status IN ('REFUNDED','PARTIALLY_REFUNDED')",
    bk.bookingId
  );
  assert.equal(p.status, 'REFUNDED');
  assert.equal(p.refundAmount, p.amount);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'CANCELLED'
  );
});

// Find an hourly slot within the cancellation window.
function slotStartingIn(minH, maxH) {
  for (let k = 0; k <= 30; k++) {
    const t = new Date(Date.now() + k * 3600000);
    t.setMinutes(0, 0, 0);
    const h = (t - Date.now()) / 3600000;
    if (h > minH && h < maxH && t.getHours() >= 6 && t.getHours() <= 21)
      return { date: dateStr(t), start: `${pad(t.getHours())}:00` };
  }
  return null;
}
async function paidBooking(b, date, key, tx) {
  await book(b, date, key);
  const bk = lastBooking();
  await b.post(`/pay/${bk.bookingId}`, { method: 'VNPAY' });
  const p = one("SELECT * FROM Payment WHERE bookingId = ? AND status = 'PENDING'", bk.bookingId);
  await b.post(`/gateway/${p.paymentId}`, { result: 'success', transactionCode: tx });
  return { bk, p };
}

test('UC09 BR03 cancel 6–24h before: 50% refund → PARTIALLY_REFUNDED', async () => {
  const b = await as(CUSTOMER);
  const s = slotStartingIn(6.2, 23.8);
  const { bk, p } = await paidBooking(b, s.date, slotKey('Court A2', s.start), 'GW-HALF-1');
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'CONFIRMED'
  );
  await b.post(`/bookings/${bk.bookingId}/cancel`, {});
  const after = one('SELECT * FROM Payment WHERE paymentId = ?', p.paymentId);
  assert.equal(after.status, 'PARTIALLY_REFUNDED');
  assert.equal(after.refundAmount, Math.round(after.amount / 2));
});

test('UC09 BR03 blocks cancellation within 6h and history hides the Cancel action', async () => {
  const b = await as(CUSTOMER);
  const next = slotStartingIn(0, 6);
  const date = next?.date ?? addDays(0);
  const [courtId, slotId] = slotKey('Court A2', next?.start ?? '21:00')
    .split(':')
    .map(Number);
  const id = Number(
    db
      .prepare(
        `INSERT INTO Booking (customerId, playDate, channel, totalAmount, status)
    VALUES (1, ?, 'ONLINE', 100000, 'CONFIRMED')`
      )
      .run(date).lastInsertRowid
  );
  db.prepare(
    'INSERT INTO BookingDetail (bookingId, courtId, slotId, price) VALUES (?, ?, ?, 100000)'
  ).run(id, courtId, slotId);
  try {
    const details = await b.get(`/my-bookings/${id}`);
    assert.equal(details.status, 200);
    assert.doesNotMatch(details.html, /Cancel<\/a>/);
    const preview = await b.get(`/bookings/${id}/cancel`);
    assert.match(preview.html, /cannot be cancelled less than 6 hours/);
    await b.post(`/bookings/${id}/cancel`, {});
    assert.equal(one('SELECT status FROM Booking WHERE bookingId = ?', id).status, 'CONFIRMED');
  } finally {
    db.prepare('DELETE FROM BookingDetail WHERE bookingId = ?').run(id);
    db.prepare('DELETE FROM Booking WHERE bookingId = ?').run(id);
  }
});

test('UC09 customer cannot cancel a walk-in booking; staff can, refund in cash', async () => {
  const s = await as(STAFF);
  const date = addDays(4);
  const r = await s.post('/front-desk/walk-in', {
    date,
    slot: slotKey('Court A2', '15:00'),
    guestName: 'Le Hai',
    guestPhone: '0988777666',
  });
  assert.match(r.html, /Walk-in booking #\d+ created/);
  const bk = lastBooking();
  assert.equal(bk.channel, 'WALK_IN');
  assert.equal(bk.customerId, null);
  assert.equal(bk.status, 'CONFIRMED');
  assert.equal(one('SELECT * FROM Payment WHERE bookingId = ?', bk.bookingId).status, 'SUCCESS');
  const c = await as(CUSTOMER);
  assert.equal((await c.get(`/bookings/${bk.bookingId}/cancel`)).status, 404);
  const done = await s.post(`/front-desk/bookings/${bk.bookingId}/cancel`, {});
  assert.match(done.html, /in cash at the counter/);
  const p = one('SELECT * FROM Payment WHERE bookingId = ?', bk.bookingId);
  assert.equal(p.status, 'REFUNDED');
  assert.equal(p.method, 'CASH');
});

test('UC12 check in a confirmed booking for today', async () => {
  const s = await as(STAFF);
  const bk = one(
    "SELECT * FROM Booking WHERE status = 'CONFIRMED' AND playDate = ? ORDER BY bookingId LIMIT 1",
    addDays(0)
  );
  if (!bk) return;
  const r = await s.post(`/front-desk/checkin/${bk.bookingId}`, {});
  assert.match(r.html, /checked in/);
  assert.equal(
    one('SELECT status FROM Booking WHERE bookingId = ?', bk.bookingId).status,
    'CHECKED_IN'
  );
});

test('UC13 walk-in booking: customerId null, CASH payment SUCCESS, Booking CONFIRMED', async () => {
  const s = await as(STAFF);
  await s.post('/front-desk/walk-in', {
    date: addDays(4),
    slot: slotKey('Court A1', '16:00'),
    guestName: 'Mai',
    guestPhone: '0988777555',
  });
  const bk = lastBooking();
  assert.equal(bk.customerId, null);
  assert.equal(bk.status, 'CONFIRMED');
  const p = one('SELECT * FROM Payment WHERE bookingId = ?', bk.bookingId);
  assert.equal(p.method, 'CASH');
  assert.equal(p.status, 'SUCCESS');
});

// P4 – Admin (UC14–UC18)
test('UC14 add court; duplicate name refused', async () => {
  const o = await as(OWNER);
  let r = await o.post('/admin/courts', {
    name: 'Court C1',
    courtType: 'INDOOR',
    status: 'AVAILABLE',
    description: 'New',
    imageUrl: 'https://example.com/c1.jpg',
  });
  assert.match(r.html, /has been added/);
  r = await o.post('/admin/courts', { name: 'court c1', courtType: 'INDOOR', status: 'AVAILABLE' });
  assert.equal(r.status, 400);
  assert.match(r.html, /Court name already exists/);
});

test('UC14 BR09 court with future bookings cannot be deleted', async () => {
  const o = await as(OWNER);
  const c = one("SELECT courtId FROM Court WHERE name = 'Court A2'");
  const r = await o.post(`/admin/courts/${c.courtId}/delete`, {});
  assert.match(r.html, /future bookings and cannot be deleted/);
});

test('UC15 BR09 time slot with future bookings cannot be deleted', async () => {
  const o = await as(OWNER);
  const s = one(
    `SELECT d.slotId FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
    WHERE b.playDate > ? AND b.status = 'CONFIRMED' LIMIT 1`,
    addDays(0)
  );
  const r = await o.post(`/admin/slots/${s.slotId}/delete`, {});
  assert.match(r.html, /upcoming bookings and cannot be deleted/);
});

test('UC15 non-hour time slot refused (06:00-22:00 fixed 1-hour slots)', async () => {
  const o = await as(OWNER);
  const r = await o.post('/admin/slots', {
    start: '06:30',
    end: '07:30',
    n_INDOOR_WEEKDAY: '10000',
    n_INDOOR_WEEKEND: '10000',
    n_OUTDOOR_WEEKDAY: '10000',
    n_OUTDOOR_WEEKEND: '10000',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /on the hour between 06:00 and 21:00/);
});

test('UC16 promotion: duplicate code, end before start, percent out of 1–100', async () => {
  const o = await as(OWNER);
  const base = { maxDiscount: '50000', usageLimit: '10', status: 'ACTIVE' };
  let r = await o.post('/admin/promotions', {
    ...base,
    code: 'PICKLE10',
    discountPercent: '10',
    startDate: addDays(0),
    endDate: addDays(5),
  });
  assert.match(r.html, /already exists/);
  r = await o.post('/admin/promotions', {
    ...base,
    code: 'NEW15',
    discountPercent: '15',
    startDate: addDays(5),
    endDate: addDays(1),
  });
  assert.match(r.html, /End date must not be before/);
  r = await o.post('/admin/promotions', {
    ...base,
    code: 'NEW15',
    discountPercent: '150',
    startDate: addDays(0),
    endDate: addDays(5),
  });
  assert.match(r.html, /1\.\.100/);
  r = await o.post('/admin/promotions', {
    ...base,
    code: 'NEW15',
    discountPercent: '15',
    startDate: addDays(0),
    endDate: addDays(5),
  });
  assert.match(r.html, /has been created/);
});

test('UC17 create staff: Account(STAFF, email) + Staff; email unique across roles; lock instead of delete', async () => {
  const o = await as(OWNER);
  let r = await o.post('/admin/staff', {
    fullName: 'Vo Thanh',
    email: 'an.nguyen@gmail.com',
    phone: '0912000009',
    shift: 'Morning',
    password: 'Staff@456',
  });
  assert.match(r.html, /Email already in use/);
  r = await o.post('/admin/staff', {
    fullName: 'Vo Thanh',
    email: 'thanh@picklehub.vn',
    phone: '0912000009',
    shift: 'Morning',
    password: 'Staff@456',
  });
  assert.match(r.html, /has been created/);
  const a = one("SELECT * FROM Account WHERE email = 'thanh@picklehub.vn'");
  assert.equal(a.role, 'STAFF');
  const s = one('SELECT * FROM Staff WHERE accountId = ?', a.accountId);
  await o.post(`/admin/staff/${s.staffId}/delete`, {});
  assert.equal(one('SELECT status FROM Account WHERE accountId = ?', a.accountId).status, 'LOCKED');
  assert.equal((await new Browser().signIn('thanh@picklehub.vn', 'Staff@456')).status, 403);
});

test('UC18 revenue report: C2 playDate, C3 net = amount − refundAmount; occupancy; Excel export', async () => {
  const o = await as(OWNER);
  const from = addDays(-40);
  const to = addDays(0);
  const r = await o.get(`/admin/reports?from=${from}&to=${to}`);
  assert.match(r.html, /Net revenue/);
  assert.match(r.html, /Occupancy/);
  const expected = one(
    `SELECT COALESCE(SUM(p.amount - p.refundAmount), 0) n
     FROM Payment p JOIN Booking b ON b.bookingId = p.bookingId
     WHERE b.playDate BETWEEN ? AND ? AND p.status IN ('SUCCESS', 'PARTIALLY_REFUNDED')`,
    from,
    to
  ).n;
  assert.ok(r.html.includes(Number(expected).toLocaleString('vi-VN')), 'net revenue shown');
  const xlsxRes = await fetch(`${BASE}/admin/reports.xlsx?from=${from}&to=${to}`, {
    headers: { cookie: o.cookie },
  });
  assert.equal(xlsxRes.status, 200);
  assert.match(xlsxRes.headers.get('content-type') || '', /spreadsheetml\.sheet/);
  const buf = Buffer.from(await xlsxRes.arrayBuffer());
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b); // ZIP PK signature
  const csv = await o.get(`/admin/reports.csv?from=${from}&to=${to}`);
  assert.match(csv.html, /Net \(VND\)/);
});

test('Access control: customer cannot open owner pages', async () => {
  const r = await (await as(CUSTOMER)).get('/admin/courts');
  assert.equal(r.status, 403);
});

test('Every page opens without a server error for each role', async () => {
  const pages = {
    guest: ['/', '/courts', '/availability', '/register', '/sign-in', '/forgot-password'],
    customer: ['/', '/availability', '/my-bookings', '/profile'],
    staff: ['/front-desk', '/front-desk/walk-in'],
    owner: [
      '/admin',
      '/admin/courts',
      '/admin/prices',
      '/admin/promotions',
      '/admin/staff',
      '/admin/reports',
    ],
  };
  const browsers = {
    guest: new Browser(),
    customer: await as(CUSTOMER),
    staff: await as(STAFF),
    owner: await as(OWNER),
  };
  for (const [who, urls] of Object.entries(pages)) {
    for (const u of urls) {
      const r = await browsers[who].get(u);
      assert.equal(r.status, 200, `${who} ${u}`);
      assert.doesNotMatch(r.html, /Something went wrong/, `${who} ${u}`);
    }
  }
});
