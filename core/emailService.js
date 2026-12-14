// Boundary class EmailService. In this demo, emails are printed to the terminal
// instead of being sent (no mail server needed).
const EmailService = {
  sendWelcomeEmail: (email) => { if (!process.env.PICKLEHUB_QUIET) console.log(`[EmailService] Welcome email sent to ${email}`); },
  sendOtp: (email, otpCode) => { if (!process.env.PICKLEHUB_QUIET) console.log(`[EmailService] OTP for ${email}: ${otpCode} (valid 5 minutes)`); },
};

module.exports = EmailService;
