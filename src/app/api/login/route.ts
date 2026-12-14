import { NextResponse } from "next/server";
import { verifyLogin, signSession, sessionCookieOptions, SESSION_COOKIE_NAME } from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/rate-limit";

const LOGIN_WINDOW_MS = 15 * 60 * 1000;

// Relative Location: req.url carries the server's own host (localhost:3000
// behind ngrok or a reverse proxy), so an absolute redirect sent the browser
// off-site. The browser resolves a relative one against the address it used.
const seeOther = (path: string) => new NextResponse(null, { status: 303, headers: { Location: path } });

// Classic form-POST login. Setting the session cookie directly on a redirect
// response here is the most reliable path in every browser — unlike a Server
// Action that sets a cookie and then redirect()s, where Chrome may render the
// destination but not persist the Set-Cookie (you "see" the dashboard, then
// get bounced on the next click because no cookie was actually stored).
export async function POST(req: Request) {
  const form = await req.formData();
  const name = String(form.get("name") ?? "").trim();
  const password = String(form.get("password") ?? "").trim();

  // Both fields, not just the password. A blank name used to reach
  // verifyLogin's password-only path and match against every active user.
  if (!name || !password) {
    return seeOther("/login?error=missing");
  }

  // Staff passwords can be 4 characters and login names are first names, so an
  // unthrottled form is a 10k-guess brute force. Per IP and per name.
  // shortcut: per-instance memory (see rate-limit.ts), move to a shared store if abused.
  const ipOk = rateLimit(`login:ip:${clientIp(req.headers)}`, 30, LOGIN_WINDOW_MS).ok;
  const nameOk = rateLimit(`login:name:${name.toLowerCase()}`, 10, LOGIN_WINDOW_MS).ok;
  if (!ipOk || !nameOk) {
    return seeOther("/login?error=locked");
  }

  const session = await verifyLogin(name, password);
  if (!session) {
    return seeOther("/login?error=invalid");
  }

  const token = await signSession(session);
  const res = seeOther("/");
  res.cookies.set(SESSION_COOKIE_NAME, token, sessionCookieOptions());
  return res;
}
