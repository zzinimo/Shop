// Route tests for /orders. These hit the real Express app through Supertest,
// but replace pool.query and pool.connect with fakes (node:test `mock`), so
// they run without a real Postgres database.
process.env.JWT_SECRET = "test-secret";

const { test, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const jwt = require("jsonwebtoken");

const app = require("../app");
const { pool } = require("../db/pool");

// A fake query result, shaped like what pg returns.
const result = (...rows) => ({ rows, rowCount: rows.length });

// Collapse whitespace so tests can match SQL text regardless of formatting.
const clean = (sql) => sql.replace(/\s+/g, " ").trim();

const JACKET = {
  id: 7,
  price: 9000, // $90.00 in cents
  src: "/images/denimJacket.jpg",
  description: "Denim jacket",
};

const orderBody = (overrides = {}) => ({
  guestEmail: "guest@example.com",
  shippingAddress: { address: "123 Main Street" },
  items: [
    {
      productId: String(JACKET.id),
      quantity: 2,
      price: 0.01, // tampered price: the server must ignore this
      src: "/images/fake.jpg", // tampered details: also ignored
      description: "FREE",
    },
  ],
  ...overrides,
});

const loggedInBody = () => {
  const body = orderBody({
    customer: { firstName: "Test", lastName: "User", email: "test@example.com" },
  });
  delete body.guestEmail;
  return body;
};

// The cookie the login route would set for this user.
const cookieFor = (user) =>
  `user=${jwt.sign({ id: user.id, email: user.email }, process.env.JWT_SECRET)}`;

// Fake pool.query. getUserFromDb's lookup is answered with `user`; every
// other query goes to `respond(sql, values)`. Returns the mock so tests can
// inspect which queries ran.
const fakeQueries = ({ user = null, respond = () => result() } = {}) =>
  mock.method(pool, "query", async (sql, values) => {
    const text = clean(sql);
    if (text.includes("FROM users")) return user ? result(user) : result();
    return respond(text, values);
  });

// Fake pool.connect for the createOrder transaction. Each client.query call
// is recorded in `calls`. `failOn` makes any query containing that text throw.
const fakeTransaction = ({ newOrderId = 101, failOn = null } = {}) => {
  const calls = [];
  const client = {
    query: async (sql, values) => {
      const text = clean(sql);
      calls.push({ text, values });
      if (failOn && text.includes(failOn)) throw new Error("insert failed");
      if (text.startsWith("INSERT INTO orders")) return result({ id: newOrderId });
      return result();
    },
    release: mock.fn(),
  };
  mock.method(pool, "connect", async () => client);
  return { calls, client };
};

const findCall = (calls, start) => calls.find((c) => c.text.startsWith(start));
const queryTexts = (queryMock) =>
  queryMock.mock.calls.map((c) => clean(c.arguments[0]));

const customer = { id: 18, email: "c@example.com", role: "customer", user_name: "cust" };
const admin = { id: 1, email: "a@example.com", role: "admin", user_name: "admin" };

afterEach(() => mock.restoreAll());

// --- Pricing ---------------------------------------------------------------

test("guest order is charged the database price, not the price sent by the client", async () => {
  fakeQueries({ respond: () => result(JACKET) });
  const { calls } = fakeTransaction();

  const res = await request(app).post("/orders").send(orderBody());

  assert.equal(res.status, 200);

  // orders columns: subtotal, shipping, total_purchase_price, user_id, fname, lname, email, shipping_address
  const orderValues = findCall(calls, "INSERT INTO orders").values;
  assert.deepEqual(orderValues, [
    18000, 0, 18000, null, null, null, "guest@example.com", "123 Main Street",
  ]);

  // order_items columns: quantity, description, price, product_id, src, order_id
  const itemValues = findCall(calls, "INSERT INTO order_items").values;
  assert.deepEqual(itemValues, [2, "Denim jacket", 9000, 7, "/images/denimJacket.jpg", 101]);
});

test("logged-in order is also charged the database price and linked to the user from the token", async () => {
  fakeQueries({ respond: () => result(JACKET) });
  const { calls } = fakeTransaction({ newOrderId: 55 });

  const res = await request(app)
    .post("/orders")
    .set("Cookie", cookieFor(customer))
    .send(loggedInBody());

  assert.equal(res.status, 201);
  assert.equal(res.body.order, 55);

  const orderValues = findCall(calls, "INSERT INTO orders").values;
  assert.equal(orderValues[2], 18000); // total_purchase_price
  assert.equal(orderValues[3], 18); // user_id comes from the token
});

test("ordering a product that does not exist returns 400 and starts no transaction", async () => {
  fakeQueries({ respond: () => result() }); // no products found
  const connect = mock.method(pool, "connect", async () => {
    throw new Error("should not connect");
  });

  const res = await request(app).post("/orders").send(orderBody());

  assert.equal(res.status, 400);
  assert.equal(connect.mock.callCount(), 0);
});

// --- Transactions ------------------------------------------------------------

test("if an item insert fails, the order is rolled back and the connection is released", async () => {
  fakeQueries({ respond: () => result(JACKET) });
  const { calls, client } = fakeTransaction({ failOn: "INSERT INTO order_items" });

  const res = await request(app).post("/orders").send(orderBody());

  assert.equal(res.status, 500);
  const texts = calls.map((c) => c.text);
  assert.ok(texts.includes("ROLLBACK"));
  assert.ok(!texts.includes("COMMIT"));
  assert.equal(client.release.mock.callCount(), 1);
});

test("a successful order commits and releases the connection", async () => {
  fakeQueries({ respond: () => result(JACKET) });
  const { calls, client } = fakeTransaction();

  await request(app).post("/orders").send(orderBody());

  const texts = calls.map((c) => c.text);
  assert.equal(texts[0], "BEGIN");
  assert.equal(texts.at(-1), "COMMIT");
  assert.equal(client.release.mock.callCount(), 1);
});

// --- Viewing -----------------------------------------------------------------

test("a user can view their own order, with its items", async () => {
  fakeQueries({
    user: customer,
    respond: () =>
      result(
        { id: 9, user_id: 18, status: "pending", item_id: 1, item_price: 9000, quantity: 2 },
        { id: 9, user_id: 18, status: "pending", item_id: 2, item_price: 4500, quantity: 1 },
      ),
  });

  const res = await request(app).get("/orders/9").set("Cookie", cookieFor(customer));

  assert.equal(res.status, 200);
  assert.equal(res.body.order.id, 9);
  assert.equal(res.body.order.items.length, 2);
  assert.equal(res.body.order.items[1].price, 4500);
});

test("viewing a guest order (no user_id) returns 403 instead of crashing", async () => {
  fakeQueries({
    user: customer,
    respond: () => result({ id: 9, user_id: null, status: "pending", item_id: null }),
  });

  const res = await request(app).get("/orders/9").set("Cookie", cookieFor(customer));

  assert.equal(res.status, 403);
});

test("an order id that is not a positive whole number returns 400", async () => {
  fakeQueries({ user: customer });

  for (const badId of ["abc", "-1", "1.5"]) {
    const res = await request(app).get(`/orders/${badId}`).set("Cookie", cookieFor(customer));
    assert.equal(res.status, 400, `expected 400 for ${badId}`);
  }
});

// --- Deleting ----------------------------------------------------------------

test("a user cannot delete someone else's order, and nothing is deleted", async () => {
  const query = fakeQueries({
    user: customer,
    respond: () => result({ id: 9, user_id: 99 }),
  });

  const res = await request(app).delete("/orders/9").set("Cookie", cookieFor(customer));

  assert.equal(res.status, 403);
  assert.ok(!queryTexts(query).some((t) => t.startsWith("DELETE")));
});

test("a user can delete their own order", async () => {
  const query = fakeQueries({
    user: customer,
    respond: (text) =>
      text.startsWith("DELETE") ? result({ id: 9, user_id: 18 }) : result({ id: 9, user_id: 18 }),
  });

  const res = await request(app).delete("/orders/9").set("Cookie", cookieFor(customer));

  assert.equal(res.status, 200);
  assert.ok(queryTexts(query).some((t) => t.startsWith("DELETE FROM orders")));
});

// --- Cancelling --------------------------------------------------------------

test("a user can cancel their own pending order", async () => {
  fakeQueries({
    user: customer,
    respond: (text) =>
      text.startsWith("UPDATE")
        ? result({ id: 9, user_id: 18, status: "cancelled" })
        : result({ id: 9, user_id: 18, status: "pending" }),
  });

  const res = await request(app).patch("/orders/9/cancel").set("Cookie", cookieFor(customer));

  assert.equal(res.status, 200);
  assert.equal(res.body.order.status, "cancelled");
});

test("a shipped order cannot be cancelled", async () => {
  fakeQueries({
    user: customer,
    // The UPDATE's status check matches nothing, so it returns no rows.
    respond: (text) =>
      text.startsWith("UPDATE") ? result() : result({ id: 9, user_id: 18, status: "shipped" }),
  });

  const res = await request(app).patch("/orders/9/cancel").set("Cookie", cookieFor(customer));

  assert.equal(res.status, 409);
});

// --- Status updates --------------------------------------------------------

test("a customer cannot change an order's status", async () => {
  const query = fakeQueries({ user: customer });

  const res = await request(app)
    .patch("/orders/9/status")
    .set("Cookie", cookieFor(customer))
    .send({ status: "shipped" });

  assert.equal(res.status, 403);
  assert.ok(!queryTexts(query).some((t) => t.startsWith("UPDATE")));
});

test("an admin can change an order's status", async () => {
  fakeQueries({
    user: admin,
    respond: (text, values) =>
      text.startsWith("UPDATE") ? result({ id: values[1], status: values[0] }) : result(),
  });

  const res = await request(app)
    .patch("/orders/9/status")
    .set("Cookie", cookieFor(admin))
    .send({ status: "shipped" });

  assert.equal(res.status, 200);
  assert.equal(res.body.order.status, "shipped");
});

test("updating the status of an order that does not exist returns 404", async () => {
  fakeQueries({ user: admin, respond: () => result() });

  const res = await request(app)
    .patch("/orders/99999/status")
    .set("Cookie", cookieFor(admin))
    .send({ status: "shipped" });

  assert.equal(res.status, 404);
});
