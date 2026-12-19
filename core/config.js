// Booking, account, and demo settings.
module.exports = {
  HOLD_MINUTES: 10, // BR01 – unpaid booking is held for 10 minutes, then EXPIRED
  REFUND_FULL_HOURS: 24, // BR03 – cancel >= 24h before play: 100% refund
  REFUND_HALF_HOURS: 6, // BR03 – cancel 6–24h before: 50% refund; < 6h: cannot cancel
  CHECKIN_BEFORE_MIN: 15, // BR04 – check-in opens 15 minutes before the first slot
  CHECKIN_LATE_MIN: 15, // BR04 – more than 15 minutes late → NO_SHOW
  MIN_PASSWORD: 8, // BR07
  OTP_MINUTES: 5, // BR07 – the OTP is stored hashed and can be used once
  // Demo mode shows OTPs and allows check-in throughout the play date.
  DEMO_MODE: process.env.PICKLEHUB_DEMO_MODE ? process.env.PICKLEHUB_DEMO_MODE === 'true' : true,
};
