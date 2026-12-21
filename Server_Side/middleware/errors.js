module.exports.errorHandler = (err, req, res, next) => {
  const statusCode = err.statusCode || 500;
  const isServerError = statusCode >= 500;

  // The full error always goes to the server logs (Railway's Logs tab).
  console.error(`Error ${statusCode} - ${req.method} ${req.originalUrl}`, err);

  // 4xx errors are messages we wrote on purpose ("Invalid order id"), so the
  // client can see them. 5xx errors are unexpected and their messages can
  // reveal internals (Postgres table, column and constraint names), so the
  // client only gets a generic message.
  const message = isServerError
    ? "Internal Server Error"
    : err.message || "Bad Request";

  res.status(statusCode).json({
    success: false,
    status: statusCode,
    message,
    stack: process.env.NODE_ENV === "development" ? err.stack : undefined,
  });
};
