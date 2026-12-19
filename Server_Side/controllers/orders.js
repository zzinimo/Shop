const { pool } = require("../db/pool");
const jwt = require("jsonwebtoken");

const allowedStatusNames = [
  "pending",
  "paid",
  "shipped",
  "delivered",
  "cancelled",
];

const guestTokenSecretKey =
  process.env.GUEST_ORDER_SECRET || process.env.JWT_SECRET;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Creates an error the central errorHandler turns into a 400 response.
const badRequest = (message) => {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
};

// Ids arrive from the URL as strings ("5"). Returns the id as a number, or
// throws a 400 for anything that isn't a positive whole number ("abc", "-1", "1.5").
const parseOrderId = (value) => {
  const orderId = Number(value);
  if (!(Number.isInteger(orderId) && orderId > 0)) {
    throw badRequest("Invalid order id");
  }
  return orderId;
};

// Never trust a price sent by the browser: anyone can edit the request in
// DevTools. Look every product up in the database and use its price, image
// and description. Only the product id and quantity come from the client.
const priceItemsFromDb = async (items) => {
  const productIds = [...new Set(items.map((item) => Number(item.productId)))];

  if (!productIds.every((id) => Number.isInteger(id) && id > 0)) {
    throw badRequest("Invalid product id");
  }

  const products = await pool.query(
    `
    SELECT id, price, src, description
    FROM clothing_items
    WHERE id = ANY($1)
    `,
    [productIds],
  );

  // product id -> product row
  const priceById = new Map(products.rows.map((row) => [row.id, row]));

  return items.map((item) => {
    const product = priceById.get(Number(item.productId));

    if (product === undefined) {
      throw badRequest(`Product ${item.productId} not found`);
    }

    if (!Number.isFinite(product.price) || product.price <= 0) {
      throw badRequest(`Product ${item.productId} is not available`);
    }

    return {
      productId: product.id,
      quantity: item.quantity,
      price: product.price,
      src: product.src,
      description: product.description,
    };
  });
};

const calculateTotals = (items) => {
  const subtotal = items.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0,
  );

  const shipping = 0;
  return { subtotal, shipping, total: subtotal + shipping };
};

// Guest orders have no userId, so check it exists before comparing.
const isOrderOwner = (order, user) =>
  order.user_id != null && order.user_id === user.id;

const insertOrder = async (order, items) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `
      INSERT INTO orders (subtotal, shipping, total_purchase_price, user_id, fname, lname, email, shipping_address)
      VALUES($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING id
      `,
      [
        order.subtotal,
        order.shipping,
        order.total_purchase_price,
        order.user_id,
        order.fname,
        order.lname,
        order.email,
        order.shipping_address,
      ],
    );

    for (const item of items) {
      const values = [
        item.quantity,
        item.description,
        item.price,
        item.productId,
        item.src,
        rows[0].id,
      ];

      await client.query(
        `
        INSERT INTO order_items(quantity, description, price, product_id, src, order_id)
        VALUES($1, $2, $3, $4, $5, $6) RETURNING id
        `,
        values,
      );
    }
    await client.query("COMMIT");
    return rows[0].id;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
};
// Create
module.exports.createOrder = async (req, res, next) => {
  if (req.user) {
    try {
      const { customer, shippingAddress } = req.body;
      const calculatedItems = await priceItemsFromDb(req.body.items);

      if (!customer || !shippingAddress) {
        return res.status(400).json({
          message: "customer and shippingAddress are required",
        });
      }

      const totals = calculateTotals(calculatedItems);
      const objectToInsert = {
        user_id: req.user.id,
        subtotal: totals.subtotal,
        shipping: totals.shipping,
        total_purchase_price: totals.total,
        fname: customer.firstName,
        lname: customer.lastName,
        email: customer.email,
        shipping_address: shippingAddress.address,
      };

      const newOrder = await insertOrder(objectToInsert, calculatedItems);

      return res.status(201).json({
        message: "Order created",
        order: newOrder,
      });
    } catch (err) {
      return next(err);
    }
  } else {
    //GUEST ORDER LOGIC
    // ----------------------------------------------------------------------
    try {
      const { guestEmail, shippingAddress } = req.body;

      if (
        !guestEmail ||
        !Array.isArray(req.body.items) ||
        req.body.items.length === 0 ||
        !shippingAddress
      ) {
        return res.status(400).json({
          message:
            "Email is required, shipping address is required and at least one item in cart.",
        });
      }

      const pricedItems = await priceItemsFromDb(req.body.items);
      const totals = calculateTotals(pricedItems);

      // Guests have no account, so there is no user_id or name to store.
      const guestOrderToInsert = {
        user_id: null,
        subtotal: totals.subtotal,
        shipping: totals.shipping,
        total_purchase_price: totals.total,
        fname: null,
        lname: null,
        email: guestEmail,
        shipping_address: shippingAddress.address,
      };

      const newGuestOrderId = await insertOrder(
        guestOrderToInsert,
        pricedItems,
      );

      const token = jwt.sign(
        {
          orderId: newGuestOrderId,
          email: guestEmail,
        },
        guestTokenSecretKey,

        { expiresIn: "10m" },
      );

      res.cookie("guestOrder", token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
        maxAge: 600000,
      });

      return res.status(200).json({ message: "Guest order submitted" });
    } catch (err) {
      console.error("order creating guest order :", err);
      return next(err);
    }
  }
};

// Read never used on frontned
module.exports.getOrder = async (req, res, next) => {
  try {
    const { status } = req.query;
    const user = req.currentUser;

    if (!status) {
      const orders = await pool.query(
        `
        SELECT *
        FROM orders
        WHERE user_id = $1
        ORDER BY created_at DESC
        `,
        [user.id],
      );
      return res.status(200).json({ orders: orders.rows });
    }

    if (!allowedStatusNames.includes(status)) {
      return res.status(400).json({ message: "Invalid status query" });
    }

    const filteredOrders = await pool.query(
      `
      SELECT *
      FROM orders
      WHERE user_id = $1
        AND status = $2
      ORDER BY created_at DESC
      `,
      [user.id, status],
    );
    return res.status(200).json({ orders: filteredOrders.rows });
  } catch (err) {
    return next(err);
  }
};

module.exports.getOrderById = async (req, res, next) => {
  try {
    const orderId = parseOrderId(req.params.id);
    const user = req.currentUser;

    // One row per item, with the order's columns repeated on each row.
    // LEFT JOIN keeps the order even if it somehow has no items.
    // Both tables have id and price, so the item columns are renamed.
    const { rows } = await pool.query(
      `
      SELECT
        orders.id,
        orders.user_id,
        orders.status,
        orders.created_at,
        orders.subtotal,
        orders.shipping,
        orders.total_purchase_price,
        orders.fname,
        orders.lname,
        orders.email,
        orders.shipping_address,
        order_items.id          AS item_id,
        order_items.product_id,
        order_items.quantity,
        order_items.price       AS item_price,
        order_items.src,
        order_items.description
      FROM orders
      LEFT JOIN order_items ON order_items.order_id = orders.id
      WHERE orders.id = $1
      ORDER BY order_items.id
      `,
      [orderId],
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Order not found" });
    }

    // Reshape the repeated rows into one order with an items array.
    const first = rows[0];
    const order = {
      id: first.id,
      user_id: first.user_id,
      status: first.status,
      created_at: first.created_at,
      subtotal: first.subtotal,
      shipping: first.shipping,
      total_purchase_price: first.total_purchase_price,
      fname: first.fname,
      lname: first.lname,
      email: first.email,
      shipping_address: first.shipping_address,
      items: rows
        .filter((row) => row.item_id !== null)
        .map((row) => ({
          id: row.item_id,
          product_id: row.product_id,
          quantity: row.quantity,
          price: row.item_price,
          src: row.src,
          description: row.description,
        })),
    };

    if (!isOrderOwner(order, user)) {
      return res
        .status(403)
        .json({ message: "Not authorized to view this order" });
    }

    return res.status(200).json({ order });
  } catch (err) {
    return next(err);
  }
};

// Update (admin only: the route runs requireAdmin first, so no owner check here)
module.exports.updateStatus = async (req, res, next) => {
  try {
    const orderId = parseOrderId(req.params.id);
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ message: "status is required" });
    }

    if (!allowedStatusNames.includes(status)) {
      return res.status(400).json({
        message:
          "invalid status value. Must be either pending, paid, shipped, delivered, cancelled",
      });
    }

    // RETURNING sends back the updated row, like Mongoose's { new: true }.
    // No row back means no order has that id.
    const { rows } = await pool.query(
      `
      UPDATE orders
      SET status = $1
      WHERE id = $2
      RETURNING *
      `,
      [status, orderId],
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Order not found" });
    }

    return res.status(200).json({
      message: "Order status updated",
      order: rows[0],
    });
  } catch (err) {
    return next(err);
  }
};

module.exports.cancelOrder = async (req, res, next) => {
  try {
    const orderId = parseOrderId(req.params.id);
    const user = req.currentUser;

    // Look the order up first so we can tell "doesn't exist" (404) apart
    // from "not yours" (403).
    const found = await pool.query(
      `
      SELECT id, user_id, status
      FROM orders
      WHERE id = $1
      `,
      [orderId],
    );

    if (found.rows.length === 0) {
      return res.status(404).json({ message: "Order not found" });
    }

    const order = found.rows[0];

    if (!isOrderOwner(order, user)) {
      return res
        .status(403)
        .json({ message: "Not authorized to cancel this order" });
    }

    // The status check is inside the UPDATE itself. If the order was shipped
    // a moment after the SELECT above, this updates nothing instead of
    // cancelling a shipped order.
    const cancelled = await pool.query(
      `
      UPDATE orders
      SET status = 'cancelled'
      WHERE id = $1
        AND status IN ('pending', 'paid')
      RETURNING *
      `,
      [orderId],
    );

    if (cancelled.rows.length === 0) {
      return res.status(409).json({
        message: `Order cannot be cancelled from status ${order.status}`,
      });
    }

    return res.status(200).json({
      message: "Order cancelled",
      order: cancelled.rows[0],
    });
  } catch (err) {
    return next(err);
  }
};

// Delete
module.exports.deleteOrder = async (req, res, next) => {
  try {
    const orderId = parseOrderId(req.params.id);
    const user = req.currentUser;

    // Check ownership BEFORE deleting. Deleting first and checking after
    // would still return 403, but the order would already be gone.
    const found = await pool.query(
      `
      SELECT id, user_id
      FROM orders
      WHERE id = $1
      `,
      [orderId],
    );

    if (found.rows.length === 0) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (!isOrderOwner(found.rows[0], user)) {
      return res
        .status(403)
        .json({ message: "You are not authorized to delete this order" });
    }

    // ON DELETE CASCADE on order_items.order_id removes this order's items too.
    // user_id in the WHERE is a second safety net on top of the check above.
    const deleted = await pool.query(
      `
      DELETE FROM orders
      WHERE id = $1
        AND user_id = $2
      RETURNING *
      `,
      [orderId, user.id],
    );

    return res.status(200).json({
      message: "Order deleted",
      order: deleted.rows[0],
    });
  } catch (err) {
    return next(err);
  }
};
