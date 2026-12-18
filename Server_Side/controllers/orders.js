const { pool } = require("../db/pool");
const mongoose = require("mongoose");
const Order = require("../models/orders");
const ClothingItem = require("../models/clothingItems");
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

// Prices are stored as strings like "$1,250.00", so strip formatting first.
const parsePrice = (value) =>
  Number(String(value).replace("$", "").replaceAll(",", ""));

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

  const priceById = new Map(products.rows.map((row) => [row.id, row])); //array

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
  order.userId != null && order.userId.toString() === user._id.toString();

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

      const newGuestOrderId = await insertOrder(guestOrderToInsert, pricedItems);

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
    const { id } = req.params;
    const user = req.currentUser;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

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
    const { id } = req.params;
    const { status } = req.body;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    if (!status) {
      return res.status(400).json({ message: "status is required" });
    }

    if (!allowedStatusNames.includes(status)) {
      return res.status(400).json({
        message:
          "invalid status value. Must be either pending, paid, shipped, delivered, cancelled",
      });
    }

    const updatedOrder = await Order.findByIdAndUpdate(
      id,
      { status },
      {
        new: true,
        runValidators: true,
      },
    );

    if (!updatedOrder) {
      return res.status(404).json({ message: "Order not found" });
    }

    return res.status(200).json({
      message: "Order status updated",
      order: updatedOrder,
    });
  } catch (err) {
    if (err.name === "ValidationError") {
      return res.status(400).json({
        message: "Invalid status",
        errors: err.errors,
      });
    }

    if (err.name === "CastError") {
      return res.status(400).json({ message: "Invalid order id" });
    }

    return next(err);
  }
};

module.exports.cancelOrder = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = req.currentUser;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (!isOrderOwner(order, user)) {
      return res
        .status(403)
        .json({ message: "Not authorized to cancel this order" });
    }

    if (order.status === "pending" || order.status === "paid") {
      order.status = "cancelled";
      await order.save();
      return res.status(200).json({
        message: "Order cancelled",
        order,
      });
    }

    return res.status(409).json({
      message: `Order cannot be cancelled from status ${order.status}`,
    });
  } catch (err) {
    if (err.name === "CastError") {
      return res.status(400).json({ message: "Invalid order id" });
    }

    return next(err);
  }
};

// Delete
module.exports.deleteOrder = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = req.currentUser;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    // Check ownership BEFORE deleting. Deleting first and checking after
    // would still return 403, but the order would already be gone.
    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (!isOrderOwner(order, user)) {
      return res
        .status(403)
        .json({ message: "You are not authorized to delete this order" });
    }

    await order.deleteOne();

    return res.status(200).json({
      message: "Order deleted",
      order,
    });
  } catch (err) {
    if (err.name === "CastError") {
      return res.status(400).json({ message: "Invalid order id" });
    }

    return next(err);
  }
};
