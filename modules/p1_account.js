// P1 – Account module (Kiet): UC01 Register, UC02 Sign in, UC03 Reset password, UC04 Manage profile.
// Emails live in Account.email (unique for every role). UC03 works for Customer, Staff and Owner without signing in.
// Controllers follow the sequence diagrams in section 3.3 of the report.
const crypto = require('node:crypto');
const db = require('../core/db');
const { layout, esc, field } = require('../core/view');
const { hashPassword, requireRole, HOME_BY_ROLE } = require('../core/auth');
const Account = require('../models/Account');
const Customer = require('../models/Customer');
const Staff = require('../models/Staff');
const EmailService = require('../core/emailService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^0\d{9}$/;
const cfg = require('../core/config');
const MIN_PASSWORD = cfg.MIN_PASSWORD; // BR07
const OTP_MINUTES = cfg.OTP_MINUTES;   // BR07
const DEMO_SHOW_OTP = cfg.DEMO_MODE;   // demo only: show the OTP on screen because no real email is sent

const clean = (s) => String(s ?? '').trim();
const RETURN_URL_BASE = new URL('https://picklehub.invalid');

// Resolve the return path before trusting the destination.
function safeNext(next) {
  if (typeof next !== 'string' || !next.startsWith('/') || /[\s\\]/.test(next)) return null;
  const destination = URL.parse(next, RETURN_URL_BASE);
  if (!destination || destination.origin !== RETURN_URL_BASE.origin || destination.pathname.startsWith('//')) {
    return null;
  }
  return destination.pathname + destination.search + destination.hash;
}
const MAX_OTP_ATTEMPTS = 5;     // BR07: after 5 wrong codes the OTP is cancelled and a new one must be requested
const normPhone = (s) => clean(s).replace(/[\s.-]/g, '');

function checkNewPassword(password, confirm, errors, field = 'password', confirmField = 'confirmPassword') {
  if (String(password).length < MIN_PASSWORD) errors[field] = `Password must have at least ${MIN_PASSWORD} characters.`;
  else if (password !== confirm) errors[confirmField] = 'Passwords do not match.';
}

// ------------------------------------------------------------ UC01 Register account
const RegisterUI = {
  displayRegisterForm: (req, v = {}, errors = {}) => layout(req, 'Sign up', `
<div class="split"><section class="hero"><h2>Book a court in 30 seconds</h2>
<p>Create a free PickleHub account to see live court availability, book and pay online, and keep your booking history in one place.</p></section>
<form class="card form" method="post" action="/register" novalidate>
<h1>Create your account</h1><p class="sub">Fields marked * are required</p>
${field('Full name *', 'fullName', v.fullName, { errors })}
<div class="row"><div>${field('Phone number *', 'phone', v.phone, { errors })}</div>
<div>${field('Email *', 'email', v.email, { type: 'email', errors })}</div></div>
<div class="row"><div>${field('Password *', 'password', '', { type: 'password', errors, hint: 'At least 8 characters' })}</div>
<div>${field('Confirm password *', 'confirmPassword', '', { type: 'password', errors })}</div></div>
<label class="check"><input type="checkbox" name="agree" ${v.agree ? 'checked' : ''}> I agree to the Terms of Service and Booking Policy</label>
${errors.agree ? `<div class="msg">${esc(errors.agree)}</div>` : ''}
<button class="btn full">Sign up</button>
<p class="small">Already have an account? <a href="/sign-in">Sign in</a></p></form></div>`),
};

const RegisterController = {
  validateInput(v) {
    const errors = {};
    if (!v.fullName) errors.fullName = 'Please enter your full name.';
    if (!PHONE_RE.test(v.phone)) errors.phone = 'Phone number must have 10 digits and start with 0.';
    if (!EMAIL_RE.test(v.email)) errors.email = 'Please enter a valid email.';
    checkNewPassword(v.password, v.confirmPassword, errors);
    if (!v.agree) errors.agree = 'You must accept the terms to continue.';
    return errors;
  },

  register(req, res) {
    const v = { fullName: clean(req.body.fullName), phone: normPhone(req.body.phone), email: clean(req.body.email).toLowerCase(),
      password: req.body.password || '', confirmPassword: req.body.confirmPassword || '', agree: req.body.agree };
    const errors = RegisterController.validateInput(v);                       // step 4
    if (!Object.keys(errors).length) {                                        // step 5
      if (Account.existsByEmail(v.email) || Account.existsByUsername(v.email)) errors.email = 'This email is already registered. Sign in or reset your password.'; // Account.email, all roles
      if (Staff.phoneUsed(v.phone)) errors.phone = 'This phone number is already registered.';                         // Customer profile
    }
    if (Object.keys(errors).length) return res.html(RegisterUI.displayRegisterForm(req, v, errors), 400);

    db.transaction(() => {                                                    // step 6
      const account = Account.create(v.email, hashPassword(v.password), 'CUSTOMER');
      Customer.create(account.accountId, v.fullName, v.phone);
    });
    EmailService.sendWelcomeEmail(v.email);                                   // step 7
    req.flash('success', 'Registration successful. Please sign in with your new account.');
    return res.redirect('/sign-in');                                          // step 8
  },
};

// ------------------------------------------------------------ UC02 Sign in
const SignInUI = {
  displaySignInForm: (req, username = '', error = '') => layout(req, 'Sign in', `
<div class="split"><section class="hero"><h2>Welcome back!</h2>
<p>Sign in to book courts and manage your bookings. Staff and owners use the same page and are taken to their own workspace.</p></section>
<form class="card form" method="post" action="/sign-in${req.query.next ? '?next=' + encodeURIComponent(req.query.next) : ''}" novalidate>
<h1>Sign in</h1><p class="sub">Use your email, phone number or username</p>
${error ? `<div class="alert error">${esc(error)}</div>` : ''}
${field('Email, phone number or username', 'username', username)}
${field('Password', 'password', '', { type: 'password' })}
<p class="right"><a href="/forgot-password">Forgot password?</a></p>
<button class="btn full">Sign in</button>
<p class="small">New to PickleHub? <a href="/register">Create an account</a></p>
<p class="demo">Demo accounts: an.nguyen@gmail.com / Customer@123 · staff@picklehub.vn / Staff@123 · owner@picklehub.vn / Owner@123</p>
</form></div>`),
};

const SignInController = {
  findAccount(username) {
    if (username.includes('@')) return Account.findByEmail(username);
    const phone = normPhone(username);
    if (!PHONE_RE.test(phone)) return Account.findByUsername(username);
    const matches = db.prepare(
      'SELECT accountId FROM Customer WHERE phone = ? UNION SELECT accountId FROM Staff WHERE phone = ?'
    ).all(phone, phone);
    return matches.length === 1 ? Account.findById(matches[0].accountId) : undefined;
  },

  displayName(account) {
    const row = account.role === 'STAFF'
      ? db.prepare('SELECT fullName FROM Staff WHERE accountId = ?').get(account.accountId)
      : db.prepare('SELECT fullName FROM Customer WHERE accountId = ?').get(account.accountId);
    return row ? row.fullName : 'Owner';
  },

  signIn(req, res) {
    const username = clean(req.body.username);
    const password = req.body.password || '';
    if (!username || !password) return res.html(SignInUI.displaySignInForm(req, username, 'Please enter your email/phone and password.'), 400);
    const account = SignInController.findAccount(username);
    if (!account || !Account.verifyPassword(account, password))
      return res.html(SignInUI.displaySignInForm(req, username, 'Incorrect email or password.'), 401);
    if (account.status !== 'ACTIVE')
      return res.html(SignInUI.displaySignInForm(req, username, 'Your account is locked, please contact the owner.'), 403);

    req.session.user = { accountId: account.accountId, role: account.role, name: SignInController.displayName(account) }; // createSession
    const next = safeNext(req.query.next);
    return res.redirect(next || HOME_BY_ROLE[account.role]);                                                             // getHomePageByRole
  },
};

// ------------------------------------------------------------ UC03 Reset password
const ResetPasswordUI = {
  displayEmailForm: (req, email = '', error = '') => layout(req, 'Forgot password', `
<form class="card form narrow" method="post" action="/forgot-password" novalidate>
<div class="steps"><div class="on">1. Enter email</div><div>2. OTP &amp; new password</div></div>
<h1>Forgot your password?</h1><p class="sub">Customers, staff and the owner: enter the email of your account and we will send a 6-digit code.</p>
${error ? `<div class="alert error">${esc(error)}</div>` : ''}
${field('Email', 'email', email, { type: 'email' })}
<button class="btn full">Send OTP</button><p class="small"><a href="/sign-in">Back to Sign in</a></p></form>`),

  displayOtpForm: (req, email, errors = {}) => layout(req, 'Reset password', `
<form class="card form narrow" method="post" action="/reset-password" novalidate>
<div class="steps"><div>1. Enter email</div><div class="on">2. OTP &amp; new password</div></div>
<h1>Reset password</h1><p class="sub">Enter the code sent to ${esc(email)}. It expires in ${OTP_MINUTES} minutes.</p>
<input type="hidden" name="email" value="${esc(email)}">
${field('OTP code', 'otp', '', { errors })}
${field('New password', 'newPassword', '', { type: 'password', errors, hint: 'At least 8 characters' })}
${field('Confirm new password', 'confirmPassword', '', { type: 'password', errors })}
<button class="btn full">Reset password</button>
</form>
<form method="post" action="/forgot-password" class="small center"><input type="hidden" name="email" value="${esc(email)}">
Didn't get the code? <button class="link">Resend OTP</button></form>`),
};

const ResetPasswordController = {
  generateOtp: () => String(crypto.randomInt(0, 1e6)).padStart(6, '0'),

  // step 3–5: look up Account.email (any role), store the OTP hash + expiry, send the OTP by email
  requestOtp(req, res) {
    const email = clean(req.body.email).toLowerCase();
    if (!EMAIL_RE.test(email)) return res.html(ResetPasswordUI.displayEmailForm(req, email, 'Please enter a valid email.'), 400);
    const account = Account.findByEmail(email);
    if (!account || account.status !== 'ACTIVE')
      return res.html(ResetPasswordUI.displayEmailForm(req, email, 'This email is not registered or the account is locked.'), 404);
    if (!DEMO_SHOW_OTP) {
      return res.html(ResetPasswordUI.displayEmailForm(req, email, 'Password reset email delivery is unavailable.'), 503);
    }
    const otp = ResetPasswordController.generateOtp();
    const expiresAt = new Date(Date.now() + OTP_MINUTES * 60000).toISOString();
    Account.setResetOtp(account.accountId, otp, expiresAt);          // only the hash is stored (BR07)
    EmailService.sendOtp(email, otp);
    req.flash('success', `An OTP has been sent to ${email}.` + (DEMO_SHOW_OTP ? ` (Demo: your OTP is ${otp})` : ''));
    return res.redirect('/reset-password?email=' + encodeURIComponent(email));
  },

  resetPassword(req, res) {
    const email = clean(req.body.email).toLowerCase();
    const { otp = '', newPassword = '', confirmPassword = '' } = req.body;
    const account = Account.findByEmail(email);
    if (!account || account.status !== 'ACTIVE') return res.redirect('/forgot-password');
    const errors = {};
    if (!Account.hasActiveOtp(account)) errors.otp = 'The OTP has expired or was already used. Please click "Resend OTP".';
    else if (!Account.isOtpValid(account, otp)) {
      const attempt = Account.recordWrongOtp(account, MAX_OTP_ATTEMPTS);
      if (!attempt) errors.otp = 'The OTP has expired or was already used. Please click "Resend OTP".';
      else if (attempt.passwordResetAttempts >= MAX_OTP_ATTEMPTS) {
        errors.otp = 'Too many incorrect codes. The OTP has been cancelled, please click "Resend OTP".';
      } else {
        errors.otp = `The OTP is incorrect. ${MAX_OTP_ATTEMPTS - attempt.passwordResetAttempts} attempt(s) left.`;
      }
    }
    checkNewPassword(newPassword, confirmPassword, errors, 'newPassword', 'confirmPassword');
    if (Object.keys(errors).length) return res.html(ResetPasswordUI.displayOtpForm(req, email, errors), 400);
    const passwordHash = hashPassword(newPassword);
    const updated = db.transaction(() => {
      const active = Account.findById(account.accountId);
      if (!active || active.status !== 'ACTIVE' || active.passwordResetOtpHash !== account.passwordResetOtpHash ||
          !Account.hasActiveOtp(active)) return false;
      Account.updatePassword(active.accountId, passwordHash);
      Account.clearResetOtp(active.accountId);                       // one-time use
      return true;
    });
    if (!updated) return res.html(ResetPasswordUI.displayOtpForm(req, email, {
      otp: 'The OTP has expired or was already used. Please click "Resend OTP".',
    }), 400);
    req.flash('success', 'Password changed. Please sign in with your new password.');
    return res.redirect('/sign-in');
  },
};

// ------------------------------------------------------------ UC04 Manage profile
const ProfileUI = {
  displayProfile: (req, c, v = {}, errors = {}, pwErrors = {}) => layout(req, 'My profile', `
<div class="profile">
<aside class="card menu"><div class="avatar">${esc(c.fullName.split(' ').map((w) => w[0]).slice(-2).join(''))}</div>
<b>${esc(c.fullName)}</b><p class="sub">${esc(c.email)}</p>
<a class="on" href="/profile">My profile</a><a href="/my-bookings">Booking history</a></aside>
<form class="card form" method="post" action="/profile" novalidate><h2>Personal information</h2>
<p class="sub">Keep your phone number up to date so the front desk can reach you.</p>
${field('Full name', 'fullName', v.fullName ?? c.fullName, { errors })}
${field('Phone number', 'phone', v.phone ?? c.phone, { errors })}
${field('Email (sign-in name)', 'email', c.email, { readonly: true, hint: 'Email is stored in your account and cannot be changed.' })}
<button class="btn">Save changes</button></form>
<form class="card form" method="post" action="/profile/password" novalidate><h2>Change password</h2>
<p class="sub">Requires your current password.</p>
${field('Current password', 'currentPassword', '', { type: 'password', errors: pwErrors })}
${field('New password', 'newPassword', '', { type: 'password', errors: pwErrors, hint: 'At least 8 characters' })}
${field('Confirm new password', 'confirmPassword', '', { type: 'password', errors: pwErrors })}
<button class="btn full">Update password</button></form></div>`),
};

const ProfileController = {
  getProfile: (accountId) => Customer.findByAccountId(accountId),

  show: (req, res) => res.html(ProfileUI.displayProfile(req, ProfileController.getProfile(req.user.accountId))),

  updateProfile(req, res) {
    const c = ProfileController.getProfile(req.user.accountId);
    const v = { fullName: clean(req.body.fullName), phone: normPhone(req.body.phone) };
    const errors = {};
    if (!v.fullName) errors.fullName = 'Please enter your full name.';
    if (!PHONE_RE.test(v.phone)) errors.phone = 'Phone number must have 10 digits and start with 0.';
    else if (Customer.existsByPhone(v.phone, c.customerId) || Staff.hasPhone(v.phone)) errors.phone = 'This phone number is already in use.';
    if (Object.keys(errors).length) return res.html(ProfileUI.displayProfile(req, c, v, errors), 400);
    Customer.update(c.customerId, v.fullName, v.phone);
    req.session.user.name = v.fullName;
    req.flash('success', 'Profile updated successfully.');
    return res.redirect('/profile');
  },

  changePassword(req, res) {
    const c = ProfileController.getProfile(req.user.accountId);
    const account = Account.findById(req.user.accountId);
    const { currentPassword = '', newPassword = '', confirmPassword = '' } = req.body;
    const errors = {};
    if (!Account.verifyPassword(account, currentPassword)) errors.currentPassword = 'Current password is incorrect.';
    checkNewPassword(newPassword, confirmPassword, errors, 'newPassword', 'confirmPassword');
    if (Object.keys(errors).length) return res.html(ProfileUI.displayProfile(req, c, {}, {}, errors), 400);
    Account.updatePassword(account.accountId, hashPassword(newPassword));
    req.flash('success', 'Password changed successfully.');
    return res.redirect('/profile');
  },
};

// ------------------------------------------------------------ routes
module.exports = function register(app) {
  app.get('/register', (req, res) => res.html(RegisterUI.displayRegisterForm(req)));
  app.post('/register', RegisterController.register);

  app.get('/sign-in', (req, res) => (req.user ? res.redirect(HOME_BY_ROLE[req.user.role]) : res.html(SignInUI.displaySignInForm(req))));
  app.post('/sign-in', SignInController.signIn);
  app.post('/sign-out', (req, res) => { delete req.session.user; req.flash('success', 'You have signed out.'); res.redirect('/sign-in'); });

  // UC03 pre-condition: the user is not signed in (signed-in customers change the password in UC04)
  const signedOut = (req, res, next) => (req.user ? res.redirect(HOME_BY_ROLE[req.user.role]) : next());
  app.get('/forgot-password', signedOut, (req, res) => res.html(ResetPasswordUI.displayEmailForm(req)));
  app.post('/forgot-password', signedOut, ResetPasswordController.requestOtp);
  app.get('/reset-password', signedOut, (req, res) => res.html(ResetPasswordUI.displayOtpForm(req, clean(req.query.email))));
  app.post('/reset-password', signedOut, ResetPasswordController.resetPassword);

  app.get('/profile', requireRole('CUSTOMER'), ProfileController.show);
  app.post('/profile', requireRole('CUSTOMER'), ProfileController.updateProfile);
  app.post('/profile/password', requireRole('CUSTOMER'), ProfileController.changePassword);
};
