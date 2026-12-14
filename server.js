// PickleHub – start with:  npm start   (then open http://localhost:3000)
const { createApp } = require('./core/web');
const { layout } = require('./core/view');
require('./core/db'); // create the database on first run

const app = createApp();
app.notFound = (req) => layout(req, 'Not found', '<h1>404 – Page not found</h1><p><a href="/">Back to home</a></p>');
app.serverError = (req) => layout(req, 'Error', '<h1>Something went wrong</h1><p>Please try again later.</p>');

require('./modules/p1_account')(app); // Kiet
require('./modules/p2_browse')(app);  // Lam
require('./modules/p3_booking')(app); // Long
require('./modules/p4_admin')(app);   // Khoa

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`PickleHub running at http://localhost:${PORT}`));
