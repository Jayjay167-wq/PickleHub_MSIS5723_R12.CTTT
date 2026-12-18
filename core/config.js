// Business rules (section 4 of the team plan) and demo switches in one place.
module.exports = {
  HOLD_MINUTES: 10,          // BR01 – unpaid booking is held for 10 minutes, then EXPIRED
  REFUND_FULL_HOURS: 24,     // BR03 – cancel >= 24h before play: 100% refund
  REFUND_HALF_HOURS: 6,      // BR03 – cancel 6–24h before: 50% refund; < 6h: cannot cancel
  CHECKIN_BEFORE_MIN: 15,    // BR04 – check-in opens 15 minutes before the first slot
  CHECKIN_LATE_MIN: 15,      // BR04 – more than 15 minutes late → NO_SHOW
  MIN_PASSWORD: 8,           // BR07
  OTP_MINUTES: 5,            // BR07 – the OTP is stored hashed and can be used once
  // BR10 – a payment callback is idempotent (same transaction code = same result); a successful payment that
  //        arrives after the booking EXPIRED does not restore the booking and is refunded in full.

  // DEMO_MODE = true is convenient when presenting to the lecturer:
  //  - the OTP is shown on screen (no real email is sent)
  //  - staff can check customers in at any time on the play date (BR04 window not enforced),
  //    and bookings only become NO_SHOW after the play date has passed.
  // Set to false to apply every rule strictly.
  DEMO_MODE: process.env.PICKLEHUB_DEMO_MODE ? process.env.PICKLEHUB_DEMO_MODE === 'true' : true,
};
