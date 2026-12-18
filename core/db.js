// Opens the SQLite database (built into Node.js 22.13+, no install needed).
// The database file is created and filled with sample data on first run.
// To reset all data: stop the server and delete data/picklehub.db
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// PICKLEHUB_DB lets the automated tests use their own database file.
const DB_FILE = process.env.PICKLEHUB_DB || path.join(__dirname, '..', 'data', 'picklehub.db');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA foreign_keys = ON;');

// Run several statements as one unit: all succeed or none are saved.
// BEGIN IMMEDIATE takes the database write lock at the start, so the BR02 check
// (court + playDate + slot still free?) and the insert cannot interleave with another booking.
db.transaction = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
};

const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const staffSchema = schema.match(/^CREATE TABLE Staff \([\s\S]*?^\);/m)[0];
const callbackSchema = schema.match(/^CREATE TABLE IF NOT EXISTS PaymentCallback \([\s\S]*?^\);/m)[0];

// Foreign keys are temporarily disabled to rebuild Staff without altering the Booking references.
db.exec('PRAGMA foreign_keys = OFF');
try {
  const created = db.transaction(() => {
    const existing = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Account'").get();
    if (!existing) {
      db.exec(schema);
      require('../db/seed')(db);
    } else {
      const phone = db.prepare('PRAGMA table_info(Staff)').all().find((column) => column.name === 'phone');
      if (phone?.notnull) {
        const previous = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'Staff'").get()?.seq;
        db.exec(staffSchema.replace('CREATE TABLE Staff', 'CREATE TABLE Staff_new'));
        db.exec(`INSERT INTO Staff_new (staffId, accountId, fullName, phone, shift)
                 SELECT staffId, accountId, fullName, phone, COALESCE(shift, 'Morning') FROM Staff;
                 DROP TABLE Staff;
                 ALTER TABLE Staff_new RENAME TO Staff;`);
        if (previous !== undefined) {
          db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'Staff'").run(previous);
          db.prepare("INSERT INTO sqlite_sequence (name, seq) SELECT 'Staff', ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'Staff')").run(previous);
        }
        if (db.prepare('PRAGMA foreign_key_check(Booking)').get() || db.prepare('PRAGMA foreign_key_check(Staff)').get()) {
          throw new Error('Staff migration would leave invalid foreign keys.');
        }
      }
      const hasAttempts = db.prepare('PRAGMA table_info(Account)').all().some((column) => column.name === 'passwordResetAttempts');
      if (!hasAttempts) db.exec('ALTER TABLE Account ADD COLUMN passwordResetAttempts INTEGER NOT NULL DEFAULT 0');
      db.exec(callbackSchema);
    }
    if (!existing && db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('Sample data has invalid foreign keys.');
    }
    return !existing;
  });
  if (created) console.log('Created new database with sample data:', DB_FILE);
} finally {
  db.exec('PRAGMA foreign_keys = ON');
}

module.exports = db;
