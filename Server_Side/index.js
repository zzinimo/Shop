const app = require("./app");
const { pool } = require("./db/pool");

const { PORT = 3000 } = process.env;

// The pool connects lazily (on the first query), so run one small query at
// startup. A wrong DATABASE_URL or a stopped Postgres then fails here, with a
// clear message, instead of on the first customer's request.
async function connectDB() {
  await pool.query("SELECT 1");
  console.log("Connected to Postgres");
}

async function startServer() {
  try {
    await connectDB();
    app.listen(PORT, () => {
      console.log(`App listening to port ${PORT}`);
    });
  } catch (err) {
    console.error(
      "Unable to start server because the database connection failed",
      err,
    );
    process.exitCode = 1;
  }
}

startServer();
