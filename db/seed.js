// Sample data inserted the first time the database is created.
const { hashPassword } = require('../core/auth');

module.exports = function seed(db) {
  // username = email when the account is created; email is unique for every role (Account.email)
  const addAccount = db.prepare('INSERT INTO Account (username, passwordHash, role, status, email) VALUES (?, ?, ?, ?, ?)');
  const addCustomer = db.prepare('INSERT INTO Customer (accountId, fullName, phone) VALUES (?, ?, ?)');
  const addStaff = db.prepare('INSERT INTO Staff (accountId, fullName, phone, shift) VALUES (?, ?, ?, ?)');

  const acc = (email, p, role, status = 'ACTIVE') => Number(addAccount.run(email, hashPassword(p), role, status, email).lastInsertRowid);

  acc('owner@picklehub.vn', 'Owner@123', 'OWNER');
  addStaff.run(acc('staff@picklehub.vn', 'Staff@123', 'STAFF'), 'Tran Thi Binh', '0912000001', 'Morning');
  addStaff.run(acc('staff2@picklehub.vn', 'Staff@123', 'STAFF', 'LOCKED'), 'Le Van Cuong', '0912000002', 'Evening');
  addCustomer.run(acc('an.nguyen@gmail.com', 'Customer@123', 'CUSTOMER'), 'Nguyen Van An', '0901234567');
  addCustomer.run(acc('hoa.pham@gmail.com', 'Customer@123', 'CUSTOMER'), 'Pham Thi Hoa', '0907654321');

  const addCourt = db.prepare('INSERT INTO Court (name, courtType, status, description) VALUES (?, ?, ?, ?)');
  addCourt.run('Court A1', 'INDOOR', 'AVAILABLE', 'Indoor court, air-conditioned, LED lighting');
  addCourt.run('Court A2', 'INDOOR', 'AVAILABLE', 'Indoor court, air-conditioned');
  addCourt.run('Court B1', 'OUTDOOR', 'AVAILABLE', 'Outdoor court with roof');
  addCourt.run('Court B2', 'OUTDOOR', 'MAINTENANCE', 'Outdoor court – resurfacing');

  const addSlot = db.prepare('INSERT INTO TimeSlot (startTime, endTime) VALUES (?, ?)');
  const addPrice = db.prepare('INSERT INTO PriceRule (courtType, slotId, dayType, pricePerSlot) VALUES (?, ?, ?, ?)');
  for (let h = 6; h < 22; h++) {
    const pad = (n) => String(n).padStart(2, '0');
    const slotId = Number(addSlot.run(`${pad(h)}:00`, `${pad(h + 1)}:00`).lastInsertRowid);
    const peak = h >= 17 && h < 21;
    for (const type of ['INDOOR', 'OUTDOOR']) {
      const base = type === 'INDOOR' ? 150000 : 100000;
      addPrice.run(type, slotId, 'WEEKDAY', base + (peak ? 50000 : 0));
      addPrice.run(type, slotId, 'WEEKEND', base + 30000 + (peak ? 50000 : 0));
    }
  }

  const { today, addDays, dayType, pad } = require('../core/time');
  const T = today();
  db.prepare(`INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit)
              VALUES ('PICKLE10', 10, 50000, ?, ?, 100)`).run(addDays(T, -30), addDays(T, 60));
  db.prepare(`INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit, status)
              VALUES ('OPENING20', 20, 80000, ?, ?, 50, 'ACTIVE')`).run(addDays(T, -60), addDays(T, -31));

  // ---- sample bookings (dates relative to the day the database is created) ----
  const slotId = (h) => db.prepare('SELECT slotId FROM TimeSlot WHERE startTime = ?').get(`${pad(h)}:00`).slotId;
  const court = (name) => db.prepare('SELECT courtId, courtType FROM Court WHERE name = ?').get(name);
  const price = (type, sid, date) => db.prepare('SELECT pricePerSlot p FROM PriceRule WHERE courtType = ? AND slotId = ? AND dayType = ?')
    .get(type, sid, dayType(date)).p;
  const addBooking = ({ customerId = null, staffId = null, promo = null, channel = 'ONLINE', status, date, courtName, hours,
    method = 'VNPAY', guest = null, review = null, refund = 0 }) => {
    const c = court(courtName);
    const details = hours.map((h) => ({ sid: slotId(h), price: price(c.courtType, slotId(h), date) }));
    const total = details.reduce((s, d) => s + d.price, 0);
    const discount = promo ? Math.min(Math.round(total * 0.1), 50000) : 0;
    const createdAt = channel === 'ONLINE' ? `${addDays(date, -1)} 10:15:00` : `${date} ${pad(hours[0])}:00:00`;
    const bookingId = Number(db.prepare(`INSERT INTO Booking (customerId, staffId, playDate, promotionId, channel, totalAmount, discountAmount, status, createdAt, guestName, guestPhone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(customerId, staffId, date, promo, channel, total, discount, status, createdAt,
      guest ? guest[0] : null, guest ? guest[1] : null).lastInsertRowid);
    for (const d of details) db.prepare('INSERT INTO BookingDetail (bookingId, courtId, slotId, price) VALUES (?, ?, ?, ?)')
      .run(bookingId, c.courtId, d.sid, d.price);
    const amount = total - discount;
    const refunded = Math.min(refund, amount);
    db.prepare(`INSERT INTO Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(bookingId, channel === 'ONLINE' ? method : 'CASH', amount, refunded,
        refunded === 0 ? 'SUCCESS' : refunded >= amount ? 'REFUNDED' : 'PARTIALLY_REFUNDED', 'TX' + (100000 + bookingId), createdAt);
    if (review) db.prepare('INSERT INTO Review (customerId, courtId, bookingId, rating, comment, createdAt) VALUES (?, ?, ?, ?, ?, ?)')
      .run(customerId, c.courtId, bookingId, review[0], review[1], `${date} 22:00:00`);
    if (promo) db.prepare('UPDATE Promotion SET usedCount = usedCount + 1 WHERE promotionId = ?').run(promo);
    return bookingId;
  };

  const nextHour = Math.min(Math.max(new Date().getHours() + 1, 6), 21);
  // Customer 1 – Nguyen Van An
  addBooking({ customerId: 1, status: 'COMPLETED', date: addDays(T, -7), courtName: 'Court A1', hours: [18, 19], review: [5, 'Great lighting and very clean court.'] });
  addBooking({ customerId: 1, status: 'COMPLETED', date: addDays(T, -2), courtName: 'Court B1', hours: [7], method: 'MOMO' });
  addBooking({ customerId: 1, status: 'CANCELLED', date: addDays(T, -10), courtName: 'Court A2', hours: [20], refund: price('INDOOR', slotId(20), addDays(T, -10)) });
  addBooking({ customerId: 1, status: 'CANCELLED', date: addDays(T, -8), courtName: 'Court B1', hours: [8, 9], method: 'MOMO',
    refund: price('OUTDOOR', slotId(8), addDays(T, -8)) });   // cancelled 6–24h before play: 50% refund → PARTIALLY_REFUNDED
  addBooking({ customerId: 1, status: 'CONFIRMED', date: addDays(T, 2), courtName: 'Court A2', hours: [19, 20] });
  addBooking({ customerId: 1, status: 'CONFIRMED', date: T, courtName: 'Court A1', hours: [nextHour] });
  // Customer 2 – Pham Thi Hoa
  addBooking({ customerId: 2, status: 'CONFIRMED', date: T, courtName: 'Court B1', hours: [nextHour], method: 'MOMO', promo: 1 });
  addBooking({ customerId: 2, status: 'COMPLETED', date: addDays(T, -3), courtName: 'Court B1', hours: [17, 18], review: [4, 'Nice outdoor court, a bit windy in the evening.'] });
  // Walk-in bookings and older history for the revenue report
  const history = [[-1, 'Court A2', [9]], [-4, 'Court A1', [20, 21]], [-5, 'Court B1', [6]], [-6, 'Court A2', [17]],
    [-9, 'Court A1', [8, 9]], [-12, 'Court B1', [19]], [-14, 'Court A2', [18, 19]], [-16, 'Court A1', [10]],
    [-18, 'Court B1', [20]], [-21, 'Court A1', [17, 18]], [-24, 'Court A2', [7]], [-27, 'Court B1', [16]]];
  history.forEach(([d, name, hours], i) => {
    if (i % 2 === 0) addBooking({ staffId: 1, channel: 'WALK_IN', status: 'COMPLETED', date: addDays(T, d), courtName: name, hours, guest: ['Walk-in guest', '0988000' + String(100 + i)] });
    else addBooking({ customerId: 2, status: 'COMPLETED', date: addDays(T, d), courtName: name, hours, method: i % 3 ? 'VNPAY' : 'MOMO' });
  });
};
