// Entity class Customer (see Entity class diagram). Owner: Kiet (P1).
// The customer's email is stored in Account.email (shared by every role).
const db = require('../core/db');

const SELECT = 'SELECT c.*, a.email FROM Customer c JOIN Account a ON a.accountId = c.accountId';

const Customer = {
  findByAccountId: (accountId) => db.prepare(`${SELECT} WHERE c.accountId = ?`).get(accountId),

  findByPhone: (phone) => db.prepare(`${SELECT} WHERE c.phone = ?`).get(phone),

  // excludeId: ignore this customer (used when a customer keeps the same phone in UC04)
  existsByPhone: (phone, excludeId = null) =>
    !!db.prepare('SELECT 1 FROM Customer WHERE phone = ? AND customerId IS NOT ?').get(phone, excludeId),

  create: (accountId, fullName, phone) => {
    db.prepare('INSERT INTO Customer (accountId, fullName, phone) VALUES (?, ?, ?)').run(accountId, fullName, phone);
    return Customer.findByAccountId(accountId);
  },

  update: (customerId, fullName, phone) =>
    db.prepare('UPDATE Customer SET fullName = ?, phone = ? WHERE customerId = ?').run(fullName, phone, customerId),
};

module.exports = Customer;
