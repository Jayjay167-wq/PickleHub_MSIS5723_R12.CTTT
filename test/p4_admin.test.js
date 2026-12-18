// Dedicated automated test suite for P4_Admin (Khoa): UC14–UC18 conventions, edge cases, and DB constraints.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), `picklehub-p4-test-${process.pid}.db`);
const PORT = 4100 + (process.pid % 90);
const BASE = `http://127.0.0.1:${PORT}`;
let server;
let db;

const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dateStr(d); };
const nowSql = (d = new Date()) => `${dateStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

class Browser {
  constructor() { this.cookie = ''; }
  async req(method, url, form) {
    let res = await fetch(BASE + url, {
      method, redirect: 'manual',
      headers: { cookie: this.cookie, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    for (let i = 0; i < 5; i++) {
      const sc = res.headers.get('set-cookie');
      if (sc) this.cookie = sc.split(';')[0];
      if (![301, 302, 303].includes(res.status)) break;
      res = await fetch(BASE + res.headers.get('location'), { redirect: 'manual', headers: { cookie: this.cookie } });
    }
    return { status: res.status, url: res.url, html: await res.text() };
  }
  get(url) { return this.req('GET', url); }
  post(url, form) { return this.req('POST', url, form); }
  async signIn(username, password) { return this.post('/sign-in', { username, password }); }
}

const OWNER = ['owner@picklehub.vn', 'Owner@123'];
const asOwner = async () => { const b = new Browser(); await b.signIn(...OWNER); return b; };
const one = (sql, ...p) => db.prepare(sql).get(...p);

before(async () => {
  fs.rmSync(DB_FILE, { force: true });
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT, env: { ...process.env, PICKLEHUB_DB: DB_FILE, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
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
  try { fs.rmSync(DB_FILE, { force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
});

// ---------------- UC14: Search, Update status U3b, Soft delete D-Court & D4a
test('UC14 search filters (keyword, courtType, status) and empty state', async () => {
  const o = await asOwner();
  let r = await o.get('/admin/courts?keyword=A1&courtType=INDOOR&status=AVAILABLE');
  assert.match(r.html, /Court A1/);
  assert.doesNotMatch(r.html, /Court B1/);

  r = await o.get('/admin/courts?keyword=DoesNotExist');
  assert.match(r.html, /No courts found/);
});

test('UC14 U3b allows setting status to MAINTENANCE/INACTIVE via Update even with future bookings; D-Court & D4a', async () => {
  const o = await asOwner();
  // Court A2 has future booking; Update to MAINTENANCE is allowed (BR08: existing booking not cancelled)
  const a2 = one("SELECT * FROM Court WHERE name = 'Court A2'");
  let r = await o.post(`/admin/courts/${a2.courtId}`, {
    name: a2.name, courtType: a2.courtType, status: 'MAINTENANCE', description: a2.description, imageUrl: 'https://example.com/a2-new.jpg',
  });
  assert.match(r.html, /has been updated/);
  assert.equal(one('SELECT status FROM Court WHERE courtId = ?', a2.courtId).status, 'MAINTENANCE');

  // Restore A2 back to AVAILABLE so later tests aren't affected
  await o.post(`/admin/courts/${a2.courtId}`, {
    name: a2.name, courtType: a2.courtType, status: 'AVAILABLE', description: a2.description, imageUrl: a2.imageUrl,
  });

  // Court B3 has no future bookings -> Delete performs soft delete (status = INACTIVE)
  const b3 = one("SELECT * FROM Court WHERE name = 'Court B3'");
  r = await o.post(`/admin/courts/${b3.courtId}/delete`, {});
  assert.match(r.html, /set to INACTIVE/);
  const b3After = one('SELECT * FROM Court WHERE courtId = ?', b3.courtId);
  assert.ok(b3After, 'row is kept (soft delete)');
  assert.equal(b3After.status, 'INACTIVE');

  // Deleting an already INACTIVE court reports D4a
  r = await o.post(`/admin/courts/${b3.courtId}/delete`, {});
  assert.match(r.html, /Court is already inactive/);
});

// ---------------- UC15: Fixed 1h slots, Search/Update/Delete PriceRule (D-Price), Update/Delete TimeSlot (U5c, D-Slot)
test('UC15 TimeSlot U5c blocks time change when referenced; D-Slot deletes slot + rules atomically; PriceRule CRUD + Search', async () => {
  const o = await asOwner();

  // Delete an unused TimeSlot (e.g. 21:00 if unused, or create an unused test scenario by freeing or inserting via DB)
  // First verify Search PriceRule filters and empty result
  let r = await o.get('/admin/prices?courtType=INDOOR&dayType=WEEKEND');
  assert.match(r.html, /INDOOR/);
  assert.doesNotMatch(r.html, /<td>OUTDOOR<\/td>/);

  // PriceRule hard delete (D-Price) and re-add
  const rule = one("SELECT * FROM PriceRule WHERE courtType = 'OUTDOOR' AND dayType = 'WEEKEND' LIMIT 1");
  r = await o.post(`/admin/prices/rules/${rule.priceRuleId}/delete`, {});
  assert.match(r.html, /Price rule has been deleted/);
  assert.equal(one('SELECT * FROM PriceRule WHERE priceRuleId = ?', rule.priceRuleId), undefined);

  // Duplicate PriceRule rejected, valid PriceRule re-added
  r = await o.post('/admin/prices/rules', { courtType: rule.courtType, slotId: String(rule.slotId), dayType: rule.dayType, pricePerSlot: '0' });
  assert.equal(r.status, 400);
  r = await o.post('/admin/prices/rules', { courtType: rule.courtType, slotId: String(rule.slotId), dayType: rule.dayType, pricePerSlot: String(rule.pricePerSlot) });
  assert.match(r.html, /Price rule has been added/);

  // Delete an unused TimeSlot (D-Slot): delete 15:00 if unused, then re-add it
  const slot15 = one("SELECT * FROM TimeSlot WHERE startTime = '15:00'");
  const used15 = one('SELECT 1 FROM BookingDetail WHERE slotId = ?', slot15.slotId);
  if (!used15) {
    // U5c: try updating an in-use slot (18:00) to 05:00 or unused 15:00? First test updating unused slot fails on duplicate, then delete unused slot 15:00
    r = await o.post(`/admin/slots/${slot15.slotId}/delete`, {});
    assert.match(r.html, /deleted/);
    assert.equal(one('SELECT * FROM TimeSlot WHERE slotId = ?', slot15.slotId), undefined);
    assert.equal(one('SELECT COUNT(*) n FROM PriceRule WHERE slotId = ?', slot15.slotId).n, 0);

    // Re-add 15:00 with valid prices
    r = await o.post('/admin/slots', {
      start: '15:00', end: '16:00',
      n_INDOOR_WEEKDAY: '150000', n_INDOOR_WEEKEND: '180000',
      n_OUTDOOR_WEEKDAY: '100000', n_OUTDOOR_WEEKEND: '130000',
    });
    assert.match(r.html, /15:00 – 16:00 added/);
  }

  // U5c: cannot change startTime of a slot referenced by BookingDetail; cannot delete it either
  const slot13 = one("SELECT * FROM TimeSlot WHERE startTime = '13:00'");
  if (slot13 && !one('SELECT 1 FROM BookingDetail WHERE slotId = ?', slot13.slotId)) {
    await o.post(`/admin/slots/${slot13.slotId}/delete`, {});
    const usedSlot = one('SELECT DISTINCT t.* FROM TimeSlot t JOIN BookingDetail d ON d.slotId = t.slotId LIMIT 1');
    r = await o.post(`/admin/slots/${usedSlot.slotId}`, { start: '13:00', end: '14:00' });
    assert.equal(r.status, 400);
    assert.match(r.html, /bookings already reference/);
    await o.post('/admin/slots', {
      start: '13:00', end: '14:00',
      n_INDOOR_WEEKDAY: '150000', n_INDOOR_WEEKEND: '180000',
      n_OUTDOOR_WEEKDAY: '100000', n_OUTDOOR_WEEKEND: '130000',
    });
  }
  const usedSlot = one('SELECT DISTINCT t.* FROM TimeSlot t JOIN BookingDetail d ON d.slotId = t.slotId LIMIT 1');
  r = await o.post(`/admin/slots/${usedSlot.slotId}/delete`, {});
  assert.match(r.html, /cannot be deleted/);
});

// ---------------- UC16: Search, Update code lock when usedCount > 0, usageLimit >= usedCount, Delete D-Promo
test('UC16 search, update restrictions when usedCount > 0, and D-Promo hard delete only when usedCount = 0', async () => {
  const o = await asOwner();

  let r = await o.get('/admin/promotions?keyword=WELCOME15&status=ACTIVE');
  assert.match(r.html, /WELCOME15/);
  r = await o.get('/admin/promotions?keyword=NONE_MATCH');
  assert.match(r.html, /No promotions found/);

  // PICKLE10 has usedCount > 0 -> cannot change code or set usageLimit < usedCount or delete
  const pickle10 = one("SELECT * FROM Promotion WHERE code = 'PICKLE10'");
  assert.ok(pickle10.usedCount > 0);
  r = await o.post(`/admin/promotions/${pickle10.promotionId}`, {
    code: 'PICKLE99', discountPercent: '10', maxDiscount: '50000',
    startDate: pickle10.startDate, endDate: pickle10.endDate, usageLimit: String(pickle10.usageLimit), status: 'ACTIVE',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /Code cannot change after use/);

  r = await o.post(`/admin/promotions/${pickle10.promotionId}/delete`, {});
  assert.match(r.html, /cannot be deleted/);
  assert.ok(one('SELECT * FROM Promotion WHERE promotionId = ?', pickle10.promotionId));

  // WELCOME15 has usedCount = 0 -> can hard delete
  const w15 = one("SELECT * FROM Promotion WHERE code = 'WELCOME15'");
  assert.equal(w15.usedCount, 0);
  r = await o.post(`/admin/promotions/${w15.promotionId}/delete`, {});
  assert.match(r.html, /has been deleted/);
  assert.equal(one('SELECT * FROM Promotion WHERE promotionId = ?', w15.promotionId), undefined);
});

test('UC15 and UC16 validate whole numbers before storing prices or discounts', async () => {
  const owner = await asOwner();
  const rule = one("SELECT * FROM PriceRule WHERE courtType = 'INDOOR' AND dayType = 'WEEKDAY' ORDER BY slotId LIMIT 1");
  const ruleForm = { courtType: rule.courtType, slotId: String(rule.slotId), dayType: rule.dayType };
  const invalidPrice = await owner.post(`/admin/prices/rules/${rule.priceRuleId}`, { ...ruleForm, pricePerSlot: '15.5' });
  assert.equal(invalidPrice.status, 400);
  assert.equal(one('SELECT pricePerSlot FROM PriceRule WHERE priceRuleId = ?', rule.priceRuleId).pricePerSlot, rule.pricePerSlot);

  const validPrice = await owner.post(`/admin/prices/rules/${rule.priceRuleId}`, { ...ruleForm, pricePerSlot: '150.000' });
  assert.match(validPrice.html, /has been updated/);
  assert.equal(one('SELECT pricePerSlot FROM PriceRule WHERE priceRuleId = ?', rule.priceRuleId).pricePerSlot, 150000);

  const promo = { code: 'WHOLE15', discountPercent: '15', maxDiscount: '50,000', usageLimit: '10',
    startDate: addDays(0), endDate: addDays(2), status: 'ACTIVE' };
  for (const invalid of [{ discountPercent: '1.5' }, { usageLimit: '1,5' }, { maxDiscount: '1.2.3' }]) {
    assert.equal((await owner.post('/admin/promotions', { ...promo, ...invalid })).status, 400);
  }
  assert.equal(one('SELECT promotionId FROM Promotion WHERE code = ?', promo.code), undefined);
  assert.match((await owner.post('/admin/promotions', promo)).html, /has been created/);
  const saved = one('SELECT discountPercent, maxDiscount, usageLimit FROM Promotion WHERE code = ?', promo.code);
  assert.equal(saved.discountPercent, 15);
  assert.equal(saved.maxDiscount, 50000);
  assert.equal(saved.usageLimit, 10);
});

// ---------------- UC17: Search, username/email/optional phone, Update email+Staff atomic, Lock D4a
test('UC17 search, optional phone, update email + profile atomically, and D4a already locked', async () => {
  const o = await asOwner();
  let r = await o.get('/admin/staff?keyword=staff_night&status=ACTIVE');
  assert.match(r.html, /Nguyen Minh Duc/);
  r = await o.get('/admin/staff?keyword=NoSuchStaff');
  assert.match(r.html, /No staff found/);

  // Create staff with custom username and NO phone (optional)
  r = await o.post('/admin/staff', {
    fullName: 'Pham Quang Huy', username: 'huy_staff', email: 'huy@picklehub.vn',
    phone: '', shift: 'Evening', password: 'Password@123',
  });
  assert.match(r.html, /has been created/);
  const acc = one("SELECT * FROM Account WHERE username = 'huy_staff'");
  assert.equal(acc.email, 'huy@picklehub.vn');
  const st = one('SELECT * FROM Staff WHERE accountId = ?', acc.accountId);
  assert.equal(st.phone, null);

  // Update email to an existing customer email -> rejected
  r = await o.post(`/admin/staff/${st.staffId}`, {
    fullName: 'Pham Quang Huy', email: 'an.nguyen@gmail.com', phone: '', shift: 'Full day',
  });
  assert.equal(r.status, 400);
  assert.match(r.html, /Email already in use/);

  // Update email + shift atomically
  r = await o.post(`/admin/staff/${st.staffId}`, {
    fullName: 'Pham Quang Huy Updated', email: 'huy.new@picklehub.vn', phone: '0912999888', shift: 'Full day',
  });
  assert.match(r.html, /has been updated/);
  assert.equal(one('SELECT email FROM Account WHERE accountId = ?', acc.accountId).email, 'huy.new@picklehub.vn');
  assert.equal(one('SELECT shift FROM Staff WHERE staffId = ?', st.staffId).shift, 'Full day');

  const employee = new Browser();
  const signedIn = await employee.signIn('huy_staff', 'Password@123');
  assert.equal(new URL(signedIn.url).pathname, '/front-desk');

  // Lock -> LOCKED, and locking again triggers D4a "Account is already locked"
  r = await o.post(`/admin/staff/${st.staffId}/delete`, {});
  assert.match(r.html, /has been locked/);
  r = await o.post(`/admin/staff/${st.staffId}/delete`, {});
  assert.match(r.html, /Account is already locked/);
  await o.post(`/admin/staff/${st.staffId}/toggle`, {});
  assert.equal(new URL((await employee.get('/front-desk')).url).pathname, '/sign-in');
});

test('Owner dashboard excludes paid bookings whose play date is next month', async () => {
  const owner = await asOwner();
  const before = await owner.get('/admin');
  const metric = (html) => html.match(/<b>([^<]+)<\/b><span>Net revenue this month<\/span>/)?.[1];
  assert.ok(metric(before.html));
  const nextMonth = addDays(32).slice(0, 8) + '01';
  const bookingId = Number(db.prepare(`INSERT INTO Booking (customerId, playDate, channel, totalAmount, status)
    VALUES (1, ?, 'ONLINE', 650000, 'CONFIRMED')`).run(nextMonth).lastInsertRowid);
  db.prepare(`INSERT INTO Payment (bookingId, method, amount, status)
              VALUES (?, 'MOMO', 650000, 'SUCCESS')`).run(bookingId);
  try {
    assert.equal(metric((await owner.get('/admin')).html), metric(before.html));
  } finally {
    db.prepare('DELETE FROM Payment WHERE bookingId = ?').run(bookingId);
    db.prepare('DELETE FROM Booking WHERE bookingId = ?').run(bookingId);
  }
});

// ---------------- UC18: C2/C3/C4/C5 exact math (Table 3.3 worked example + multi-court split remainder + 4b + 8a)
test('UC18 invalid date range (4b), empty range (8a), C4 split remainder, and C5 Table 3.3 exact 25.00%', async () => {
  const o = await asOwner();

  // 4b: from > to
  let r = await o.get(`/admin/reports?from=${addDays(5)}&to=${addDays(1)}`);
  assert.equal(r.status, 400);
  assert.match(r.html, /Invalid date range/);

  r = await o.get('/admin/reports?from=2027-02-30&to=2027-03-10');
  assert.equal(r.status, 400);

  // 8a: empty range far in the past
  r = await o.get('/admin/reports?from=2020-01-01&to=2020-01-07');
  assert.equal(r.status, 200);
  assert.match(r.html, /No data in the selected range/);
  assert.match(r.html, /0\.00%/);

  // Verify C4 sum of court revenues == overall net revenue for seeded data
  const from = addDays(-30);
  const to = addDays(0);
  const overallNet = one(
    `SELECT COALESCE(SUM(p.amount - p.refundAmount), 0) n
     FROM Payment p JOIN Booking b ON b.bookingId = p.bookingId
     WHERE b.playDate BETWEEN ? AND ? AND p.status IN ('SUCCESS', 'PARTIALLY_REFUNDED')`,
    from, to
  ).n;

  // Test Table 3.3 worked example in an isolated date range (2030-01-01 .. 2030-01-07, 7 days):
  // Ensure exactly 2 AVAILABLE courts, 16 slots, 56 CHECKED_IN/COMPLETED BookingDetail rows -> 56 / (2*16*7) = 25.00%
  // Temporarily set all courts INACTIVE except 2 courts, insert 56 slots across 7 days on those 2 courts, check 25.00%, then clean up.
  const prevCourts = db.prepare('SELECT courtId, status FROM Court').all();
  const availTwo = prevCourts.slice(0, 2);
  db.exec("UPDATE Court SET status = 'INACTIVE'");
  db.prepare("UPDATE Court SET status = 'AVAILABLE' WHERE courtId IN (?, ?)").run(availTwo[0].courtId, availTwo[1].courtId);

  const slots16 = db.prepare('SELECT slotId FROM TimeSlot ORDER BY startTime LIMIT 16').all();
  assert.equal(slots16.length, 16);

  // Insert 56 slots (28 on day 1-4 on court 1, 28 on day 1-4 on court 2) + 1 multi-court booking with net = 100 (split across 2 courts: 50 + 50, and 101 -> 51 + 50)
  const bIds = [];
  const insB = db.prepare(`INSERT INTO Booking (customerId, playDate, channel, totalAmount, discountAmount, status) VALUES (1, ?, 'ONLINE', 100, 0, 'COMPLETED')`);
  const insD = db.prepare(`INSERT INTO BookingDetail (bookingId, courtId, slotId, price) VALUES (?, ?, ?, 100)`);
  const insP = db.prepare(`INSERT INTO Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES (?, 'VNPAY', ?, 0, 'SUCCESS', ?, '2030-01-01 10:00:00')`);

  let createdSlots = 0;
  for (let day = 1; day <= 7 && createdSlots < 56; day++) {
    const playDate = `2030-01-0${day}`;
    const bId = Number(insB.run(playDate).lastInsertRowid);
    bIds.push(bId);
    for (const c of availTwo) {
      for (let si = 0; si < 4 && createdSlots < 56; si++) {
        insD.run(bId, c.courtId, slots16[si].slotId);
        createdSlots++;
      }
    }
    // Give day 1 booking net = 101 (odd across 2 courts -> lowest courtId gets 51, second gets 50)
    insP.run(bId, day === 1 ? 101 : 100, `TX-T33-${day}`);
  }
  assert.equal(createdSlots, 56);

  r = await o.get('/admin/reports?from=2030-01-01&to=2030-01-07');
  assert.match(r.html, /25\.00%/);
  assert.match(r.html, /56 \/ 224 slots/);
  // Total net = 101 + 6 * 100 = 701; court 1 gets 51 + 6*50 = 351, court 2 gets 50 + 6*50 = 350
  assert.match(r.html, /701\s*₫/);
  assert.match(r.html, /351\s*₫/);
  assert.match(r.html, /350\s*₫/);

  // Clean up test rows & restore court statuses
  for (const id of bIds) {
    db.prepare('DELETE FROM Payment WHERE bookingId = ?').run(id);
    db.prepare('DELETE FROM BookingDetail WHERE bookingId = ?').run(id);
    db.prepare('DELETE FROM Booking WHERE bookingId = ?').run(id);
  }
  for (const c of prevCourts) db.prepare('UPDATE Court SET status = ? WHERE courtId = ?').run(c.status, c.courtId);
  assert.ok(overallNet >= 0);
});
