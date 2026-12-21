const router = require("express").Router();
const { checkToken, getUserFromDb } = require("../middleware/auth");

const {
  login,
  createUser,
  logout,
  getCurrentUser,
} = require("../controllers/users");
const {
  createUserSchema,
  loginSchema,
  validateUser,
} = require("../validation/users");
// All routes here are mounted at /login (see app.js)

router.get("/me", checkToken, getUserFromDb, getCurrentUser);
router.post("/", validateUser(loginSchema), login);
router.post("/register", validateUser(createUserSchema), createUser);
router.post("/logout", logout);

module.exports = router;
