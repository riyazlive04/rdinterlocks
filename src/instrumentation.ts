// Runs once per server instance before any request is handled.
//
// The business runs on IST, and every day/week/month boundary in the app
// (format.ts startOfDay, reports, payroll, cash, dashboard "today") uses the
// server's local clock. That was IST while the app ran on a local machine;
// Vercel functions run in UTC and reserve the TZ env var, so "today" started
// at 05:30 IST. Node re-reads process.env.TZ when it is assigned, so setting
// it here makes the server's local time IST everywhere.
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") process.env.TZ = "Asia/Kolkata";
}
