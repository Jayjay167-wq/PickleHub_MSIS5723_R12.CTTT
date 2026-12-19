// Demo email adapter. Messages are logged locally.
const EmailService = {
  sendWelcomeEmail: (email) => {
    if (!process.env.PICKLEHUB_QUIET) console.log(`[EmailService] Welcome email sent to ${email}`);
  },
  sendOtp: (email, otpCode) => {
    if (require('./config').DEMO_MODE && !process.env.PICKLEHUB_QUIET)
      console.log(`[EmailService] OTP for ${email}: ${otpCode} (valid 5 minutes)`);
  },
};

module.exports = EmailService;
