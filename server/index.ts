/* Registers every route once, then exposes the shared handler. */
import "./routes/auth.js";
import "./routes/desk.js";
import "./routes/ops.js";
import "./routes/people.js";
import "./routes/system.js";
export { handle } from "./router.js";
