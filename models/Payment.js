// Entity class Payment.
// amount = money actually collected (after discount). refundAmount = total refunded so far.
// Refunds are simulated inside PickleHub (BR03, BR10): no call to VNPay / MoMo, only refundAmount and status change.
const db = require('../core/db');
const { nowSql } = require('../core/time');

const COLLECTED = "('SUCCESS','PARTIALLY_REFUNDED','REFUNDED')";

const Payment = {
  findById: (id) => db.prepare('SELECT * FROM Payment WHERE paymentId = ?').get(id),
  findByTransactionCode: (code) => db.prepare('SELECT * FROM Payment WHERE transactionCode = ?').get(code),
  forBooking: (bookingId) => db.prepare('SELECT * FROM Payment WHERE bookingId = ? ORDER BY paymentId').all(bookingId),

  // the payment that collected the money for a booking (one per booking)
  collectedFor: (bookingId) => db.prepare(`SELECT * FROM Payment WHERE bookingId = ? AND status IN ${COLLECTED} AND refundAmount < amount ORDER BY paymentId DESC`).get(bookingId),

  // money kept by PickleHub for a booking = amount − refundAmount
  paidAmount: (bookingId) => db.prepare(
    `SELECT COALESCE(SUM(amount - refundAmount),0) n FROM Payment WHERE bookingId = ? AND status IN ${COLLECTED}`).get(bookingId).n,

  cashTotalsFor: (bookingId) => db.prepare(
    `SELECT COALESCE(SUM(amount), 0) AS collected, COALESCE(SUM(refundAmount), 0) AS refunded
     FROM Payment WHERE bookingId = ? AND method = 'CASH' AND status IN ${COLLECTED}`
  ).get(bookingId),

  create: (bookingId, method, amount, status = 'PENDING') => Number(db.prepare(
    'INSERT INTO Payment (bookingId, method, amount, status) VALUES (?, ?, ?, ?)').run(bookingId, method, amount, status).lastInsertRowid),

  markSuccess: (id, transactionCode) => db.prepare(
    "UPDATE Payment SET status = 'SUCCESS', transactionCode = ?, paidAt = ? WHERE paymentId = ?").run(transactionCode, nowSql(), id),

  markFailed: (id) => db.prepare("UPDATE Payment SET status = 'FAILED' WHERE paymentId = ?").run(id),

  hasCallback: (code) => !!db.prepare('SELECT 1 FROM PaymentCallback WHERE transactionCode = ?').get(code),
  recordCallback: (code, id) => db.prepare('INSERT INTO PaymentCallback (transactionCode, paymentId) VALUES (?, ?)').run(code, id),

  // add to refundAmount; status becomes REFUNDED when everything is returned, else PARTIALLY_REFUNDED
  refund(paymentId, amount) {
    const p = Payment.findById(paymentId);
    const refunded = Math.min(p.amount, p.refundAmount + amount);
    db.prepare('UPDATE Payment SET refundAmount = ?, status = ? WHERE paymentId = ?')
      .run(refunded, refunded >= p.amount ? 'REFUNDED' : 'PARTIALLY_REFUNDED', paymentId);
    return refunded;
  },
};

module.exports = Payment;
