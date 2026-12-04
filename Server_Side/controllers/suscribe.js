const { pool } = require("../db/pool");

module.exports.getSubscriberEmail = async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ message: "Email is required" });
    }
    const lowercaseEmail = email.trim().toLowerCase();
    const emailInDb = await pool.query(
      "SELECT * FROM subscribers WHERE email = $1",
      [lowercaseEmail],
    );

    if (emailInDb.rows.length > 0) {
      return res
        .status(400)
        .json({ error: true, message: "This email is already in use" });
    }

    await pool.query(
      `INSERT INTO subscribers(email)
       VALUES($1)`,
      [lowercaseEmail],
    );

    return res.status(200).json({ success: true, message: "email added" });
  } catch (e) {
    console.error("Error adding subscriber email", e);
    return next(e);
  }
};
