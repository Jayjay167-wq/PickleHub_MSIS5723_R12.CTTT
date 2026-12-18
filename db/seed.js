// Sample accounts, courts, prices, and bookings for demos and tests.
const { hashPassword } = require('../core/auth');

module.exports = function seed(db) {
  const { today, addDays, dayType, pad, nowSql } = require('../core/time');
  const T = today();

  const addAccount = db.prepare(
    'INSERT INTO Account (username, passwordHash, role, status, email) VALUES (?, ?, ?, ?, ?)'
  );
  const addCustomer = db.prepare(
    'INSERT INTO Customer (accountId, fullName, phone) VALUES (?, ?, ?)'
  );
  const addStaff = db.prepare(
    'INSERT INTO Staff (accountId, fullName, phone, shift) VALUES (?, ?, ?, ?)'
  );

  const acc = (username, email, p, role, status = 'ACTIVE') =>
    Number(addAccount.run(username, hashPassword(p), role, status, email).lastInsertRowid);

  // Accounts and profiles
  acc('owner@picklehub.vn', 'owner@picklehub.vn', 'Owner@123', 'OWNER');
  addStaff.run(
    acc('staff@picklehub.vn', 'staff@picklehub.vn', 'Staff@123', 'STAFF'),
    'Tran Thi Binh',
    '0912000001',
    'Morning'
  );
  addStaff.run(
    acc('staff2@picklehub.vn', 'staff2@picklehub.vn', 'Staff@123', 'STAFF', 'LOCKED'),
    'Le Van Cuong',
    '0912000002',
    'Evening'
  );
  addStaff.run(
    acc('staff_night', 'staff3@picklehub.vn', 'Staff@123', 'STAFF'),
    'Nguyen Minh Duc',
    null,
    'Full day'
  );
  addCustomer.run(
    acc('an.nguyen@gmail.com', 'an.nguyen@gmail.com', 'Customer@123', 'CUSTOMER'),
    'Nguyen Van An',
    '0901234567'
  );
  addCustomer.run(
    acc('hoa.pham@gmail.com', 'hoa.pham@gmail.com', 'Customer@123', 'CUSTOMER'),
    'Pham Thi Hoa',
    '0907654321'
  );
  addCustomer.run(
    acc('minh.le@gmail.com', 'minh.le@gmail.com', 'Customer@123', 'CUSTOMER'),
    'Le Hoang Minh',
    '0908889999'
  );

  // Courts
  const addCourt = db.prepare(
    'INSERT INTO Court (name, courtType, status, description, imageUrl) VALUES (?, ?, ?, ?, ?)'
  );
  addCourt.run(
    'Court A1',
    'INDOOR',
    'AVAILABLE',
    'Indoor court, air-conditioned, LED lighting',
    'https://example.com/courts/a1.jpg'
  );
  addCourt.run(
    'Court A2',
    'INDOOR',
    'AVAILABLE',
    'Indoor court, air-conditioned',
    'https://example.com/courts/a2.jpg'
  );
  addCourt.run(
    'Court B1',
    'OUTDOOR',
    'AVAILABLE',
    'Outdoor court with roof',
    'https://example.com/courts/b1.jpg'
  );
  addCourt.run(
    'Court B2',
    'OUTDOOR',
    'MAINTENANCE',
    'Outdoor court – resurfacing',
    'https://example.com/courts/b2.jpg'
  );
  addCourt.run(
    'Court B3',
    'OUTDOOR',
    'AVAILABLE',
    'Outdoor practice court (no future booking)',
    'https://example.com/courts/b3.jpg'
  );
  addCourt.run(
    'Court C0',
    'INDOOR',
    'INACTIVE',
    'Legacy indoor court – decommissioned',
    'https://example.com/courts/c0.jpg'
  );

  // Time slots and pricing
  const addSlot = db.prepare('INSERT INTO TimeSlot (startTime, endTime) VALUES (?, ?)');
  const addPrice = db.prepare(
    'INSERT INTO PriceRule (courtType, slotId, dayType, pricePerSlot) VALUES (?, ?, ?, ?)'
  );
  for (let h = 6; h < 22; h++) {
    const slotId = Number(addSlot.run(`${pad(h)}:00`, `${pad(h + 1)}:00`).lastInsertRowid);
    const peak = h >= 17 && h < 21;
    for (const type of ['INDOOR', 'OUTDOOR']) {
      const base = type === 'INDOOR' ? 150000 : 100000;
      addPrice.run(type, slotId, 'WEEKDAY', base + (peak ? 50000 : 0));
      addPrice.run(type, slotId, 'WEEKEND', base + 30000 + (peak ? 50000 : 0));
    }
  }

  // Active and expired promotions
  db.prepare(
    `INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit, usedCount, status)
              VALUES ('PICKLE10', 10, 50000, ?, ?, 100, 0, 'ACTIVE')`
  ).run(addDays(T, -30), addDays(T, 60));
  db.prepare(
    `INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit, usedCount, status)
              VALUES ('OPENING20', 20, 80000, ?, ?, 50, 0, 'ACTIVE')`
  ).run(addDays(T, -60), addDays(T, -31));
  db.prepare(
    `INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit, usedCount, status)
              VALUES ('WELCOME15', 15, 60000, ?, ?, 50, 0, 'ACTIVE')`
  ).run(addDays(T, -5), addDays(T, 45));

  // Booking fixtures
  const slotId = (h) =>
    db.prepare('SELECT slotId FROM TimeSlot WHERE startTime = ?').get(`${pad(h)}:00`).slotId;
  const court = (name) =>
    db.prepare('SELECT courtId, courtType FROM Court WHERE name = ?').get(name);
  const price = (type, sid, date) =>
    db
      .prepare(
        'SELECT pricePerSlot p FROM PriceRule WHERE courtType = ? AND slotId = ? AND dayType = ?'
      )
      .get(type, sid, dayType(date)).p;

  const addBooking = ({
    customerId = null,
    staffId = null,
    promo = null,
    channel = 'ONLINE',
    status,
    date,
    courtName,
    hours,
    items = null,
    method = 'VNPAY',
    guest = null,
    review = null,
    refund = 0,
    paymentStatus = null,
    holdExpiresAt = null,
    created = null,
  }) => {
    const lineSpecs = items || hours.map((h) => ({ courtName, hour: h }));
    const details = lineSpecs.map((it) => {
      const c = court(it.courtName);
      const sid = slotId(it.hour);
      return { courtId: c.courtId, sid, price: price(c.courtType, sid, date) };
    });
    const total = details.reduce((s, d) => s + d.price, 0);
    const promoRow = promo
      ? db.prepare('SELECT * FROM Promotion WHERE promotionId = ?').get(promo)
      : null;
    const discount = promoRow
      ? Math.min(Math.round((total * promoRow.discountPercent) / 100), promoRow.maxDiscount)
      : 0;
    const createdAt =
      created ??
      (channel === 'ONLINE'
        ? `${addDays(date, -1)} 10:15:00`
        : `${date} ${pad(lineSpecs[0].hour)}:00:00`);

    const bookingId = Number(
      db
        .prepare(
          `INSERT INTO Booking
      (customerId, staffId, playDate, promotionId, channel, totalAmount, discountAmount, status, createdAt, holdExpiresAt, guestName, guestPhone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          customerId,
          staffId,
          date,
          promo,
          channel,
          total,
          discount,
          status,
          createdAt,
          holdExpiresAt,
          guest ? guest[0] : null,
          guest ? guest[1] : null
        ).lastInsertRowid
    );

    const insDetail = db.prepare(
      'INSERT INTO BookingDetail (bookingId, courtId, slotId, price) VALUES (?, ?, ?, ?)'
    );
    for (const d of details) insDetail.run(bookingId, d.courtId, d.sid, d.price);

    const amount = total - discount;
    const refunded = Math.min(refund, amount);
    const pStatus =
      paymentStatus ||
      (refunded === 0 ? 'SUCCESS' : refunded >= amount ? 'REFUNDED' : 'PARTIALLY_REFUNDED');
    const paidAt = pStatus === 'PENDING' || pStatus === 'FAILED' ? null : createdAt;
    const txCode = channel === 'WALK_IN' || !paidAt ? null : 'TX' + (100000 + bookingId);

    db.prepare(
      `INSERT INTO Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt)
                VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      bookingId,
      channel === 'ONLINE' ? method : 'CASH',
      amount,
      refunded,
      pStatus,
      txCode,
      paidAt
    );

    if (review) {
      db.prepare(
        'INSERT INTO Review (customerId, courtId, bookingId, rating, comment, createdAt) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(customerId, details[0].courtId, bookingId, review[0], review[1], `${date} 22:00:00`);
    }
    if (promo)
      db.prepare('UPDATE Promotion SET usedCount = usedCount + 1 WHERE promotionId = ?').run(promo);
    return bookingId;
  };

  const nextHour = Math.min(Math.max(new Date().getHours() + 1, 6), 21);

  // Customer 1 – Nguyen Van An
  addBooking({
    customerId: 1,
    status: 'COMPLETED',
    date: addDays(T, -7),
    courtName: 'Court A1',
    hours: [18, 19],
    review: [5, 'Great lighting and very clean court.'],
  });
  addBooking({
    customerId: 1,
    status: 'COMPLETED',
    date: addDays(T, -2),
    courtName: 'Court B1',
    hours: [7],
    method: 'MOMO',
  });
  addBooking({
    customerId: 1,
    status: 'CANCELLED',
    date: addDays(T, -10),
    courtName: 'Court A2',
    hours: [20],
    refund: price('INDOOR', slotId(20), addDays(T, -10)),
  });
  addBooking({
    customerId: 1,
    status: 'CANCELLED',
    date: addDays(T, -8),
    courtName: 'Court B1',
    hours: [8, 9],
    method: 'MOMO',
    refund: price('OUTDOOR', slotId(8), addDays(T, -8)),
  }); // 50% refund -> PARTIALLY_REFUNDED
  addBooking({
    customerId: 1,
    status: 'CONFIRMED',
    date: addDays(T, 2),
    courtName: 'Court A2',
    hours: [19, 20],
  });
  addBooking({
    customerId: 1,
    status: 'CONFIRMED',
    date: T,
    courtName: 'Court A1',
    hours: [nextHour],
  });

  // Customer 2 – Pham Thi Hoa
  addBooking({
    customerId: 2,
    status: 'CONFIRMED',
    date: T,
    courtName: 'Court B1',
    hours: [nextHour],
    method: 'MOMO',
    promo: 1,
  });
  addBooking({
    customerId: 2,
    status: 'COMPLETED',
    date: addDays(T, -3),
    courtName: 'Court B1',
    hours: [17, 18],
    review: [4, 'Nice outdoor court, a bit windy in the evening.'],
  });

  // Multi-court booking and lifecycle examples
  addBooking({
    customerId: 3,
    status: 'COMPLETED',
    date: addDays(T, -5),
    items: [
      { courtName: 'Court A1', hour: 12 },
      { courtName: 'Court B1', hour: 12 },
    ],
    method: 'VNPAY',
    refund: 1, // odd net revenue across 2 distinct courts to exercise UC18 C4 remainder rule
  });
  addBooking({
    customerId: 3,
    status: 'EXPIRED',
    date: addDays(T, -4),
    courtName: 'Court A2',
    hours: [11],
    paymentStatus: 'FAILED',
  });
  addBooking({
    customerId: 3,
    status: 'NO_SHOW',
    date: addDays(T, -3),
    courtName: 'Court A1',
    hours: [11],
    method: 'MOMO',
  });
  const holdStart = new Date();
  addBooking({
    customerId: 3,
    status: 'PENDING_PAYMENT',
    date: addDays(T, 3),
    courtName: 'Court A1',
    hours: [11],
    paymentStatus: 'PENDING',
    created: nowSql(holdStart),
    holdExpiresAt: nowSql(new Date(holdStart.getTime() + 10 * 60000)),
  });

  // Historical data for the revenue and occupancy reports
  const history = [
    [-1, 'Court A2', [9]],
    [-4, 'Court A1', [20, 21]],
    [-5, 'Court B1', [6]],
    [-6, 'Court A2', [17]],
    [-9, 'Court A1', [8, 9]],
    [-12, 'Court B1', [19]],
    [-14, 'Court A2', [18, 19]],
    [-16, 'Court A1', [10]],
    [-18, 'Court B1', [20]],
    [-21, 'Court A1', [17, 18]],
    [-24, 'Court A2', [7]],
    [-27, 'Court B1', [16]],
  ];
  history.forEach(([d, name, hours], i) => {
    if (i % 2 === 0)
      addBooking({
        staffId: 1,
        channel: 'WALK_IN',
        status: 'COMPLETED',
        date: addDays(T, d),
        courtName: name,
        hours,
        guest: ['Walk-in guest', '0988000' + String(100 + i)],
      });
    else
      addBooking({
        customerId: 2,
        status: 'COMPLETED',
        date: addDays(T, d),
        courtName: name,
        hours,
        method: i % 3 ? 'VNPAY' : 'MOMO',
      });
  });
};
