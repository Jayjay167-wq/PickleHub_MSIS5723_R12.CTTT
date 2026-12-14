// Opens the SQLite database (built into Node.js 22.13+, no install needed).
// The database file is created and filled with sample data on first run.
// To reset all data: stop the server and delete data/picklehub.db
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// PICKLEHUB_DB lets the automated tests use their own database file.
const DB_FILE = process.env.PICKLEHUB_DB || path.join(__dirname, '..', 'data', 'picklehub.db');
const isNew = !fs.existsSync(DB_FILE);
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA foreign_keys = ON;');

if (isNew) {
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  require('../db/seed')(db);
  console.log('Created new database with sample data:', DB_FILE);
}

// Run several statements as one unit: all succeed or none are saved.
// BEGIN IMMEDIATE takes the database write lock at the start, so the BR02 check
// (court + playDate + slot still free?) and the insert cannot interleave with another booking.
db.transaction = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
};

module.exports = db;
