const { pool } = require("../db/pool");
module.exports.getClothingItems = async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      "SELECT id AS _id, src, price, description FROM clothing_items ORDER BY id",
    );
    const items = rows.map((item) => {
      return {
        ...item,
        price: `$${(item.price / 100).toFixed(2)}`,
      };
    });
    return res.status(200).json({ items });
  } catch (e) {
    return next(e);
  }
};
