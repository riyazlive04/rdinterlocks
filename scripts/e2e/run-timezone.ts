/**
 * Server time zone: Vercel runs in UTC, the business runs in IST.
 * src/instrumentation.ts must make local-clock day boundaries IST.
 */
import { tc, eq, run } from "./harness";
import { register } from "../../src/instrumentation";
import { startOfDay, startOfMonth } from "../../src/lib/format";

const cases = [
  tc("TZ-01", "On a UTC server, register() makes 'today' start at IST midnight", () => {
    process.env.TZ = "UTC"; // what a Vercel function starts with
    process.env.NEXT_RUNTIME = "nodejs";
    const at = new Date("2026-12-01T20:00:00Z"); // 01:30 IST on 2 Dec
    eq("UTC server sees 1 Dec", startOfDay(at).toISOString(), "2026-12-01T00:00:00.000Z");
    register();
    eq("after register: IST midnight of 2 Dec", startOfDay(at).toISOString(), "2026-12-01T18:30:00.000Z");
    eq("month starts at IST midnight of 1 Dec", startOfMonth(at).toISOString(), "2026-11-30T18:30:00.000Z");
  }),
];

run("Server time zone", cases);
