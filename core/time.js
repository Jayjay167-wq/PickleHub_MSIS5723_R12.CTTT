// Date/time helpers. Dates are stored as 'YYYY-MM-DD', times as 'HH:MM' (local time).
const pad = (n) => String(n).padStart(2, '0');

const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => dateStr(new Date());
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + n); return dateStr(d); };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(new Date(`${s}T00:00:00`).getTime());

// 'WEEKEND' for Saturday/Sunday, else 'WEEKDAY' (used to pick the PriceRule)
const dayType = (date) => ([0, 6].includes(new Date(`${date}T00:00:00`).getDay()) ? 'WEEKEND' : 'WEEKDAY');

// Date object for a play date + 'HH:MM'
const at = (date, time) => new Date(`${date}T${time}:00`);

// SQLite datetime('now','localtime') text → Date
const fromSql = (s) => new Date(String(s).replace(' ', 'T'));

// current local time as 'YYYY-MM-DD HH:MM:SS' (always computed in JS so Node and SQLite agree)
const nowSql = (d = new Date()) => `${dateStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

const fmtDate = (date) => { const [y, m, d] = String(date).split('-'); return `${d}/${m}/${y}`; };
const weekday = (date) => new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short' });

module.exports = { pad, dateStr, today, addDays, isDate, dayType, at, fromSql, nowSql, fmtDate, weekday };
