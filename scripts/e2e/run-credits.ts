/**
 * Transcription-credits math and the Aura payment-webhook signature check.
 * Pure functions only — no DB, no HTTP.
 */
import { createHmac } from "crypto";
import { tc, eq, ok, run } from "./harness";
import {
  costPaiseForSeconds,
  paiseToRupees,
  secondsToHM,
  MIN_SECONDS_FLOOR,
} from "../../src/lib/transcription-credits";
import {
  signPaymentIntent,
  verifyAuraSignature,
  verifyPaymentIntent,
} from "../../src/lib/aura-payments";
import { auraPopupTarget } from "../../src/lib/aura-popup-message";

const cases = [
  tc("CRED-01", "₹35/hr, 1 hour = ₹35.00 = 3500 paise", () => {
    eq("1 hour exact", costPaiseForSeconds(3600, 3500), 3500);
  }),

  tc("CRED-02", "₹35/hr, 1 second rounds up to 1 paise, never 0", () => {
    eq("1s costs 1p", costPaiseForSeconds(1, 3500), 1);
    eq("0s is free", costPaiseForSeconds(0, 3500), 0);
  }),

  tc("CRED-03", "₹35/hr, 287s = ceil(287 * 3500 / 3600) = 280 paise (₹2.80)", () => {
    // 287 * 3500 = 1004500; 1004500 / 3600 = 279.027…; ceil = 280
    eq("287s", costPaiseForSeconds(287, 3500), 280);
  }),

  tc("CRED-04", "Ceil to the next paise: 3599s at ₹35/hr still rounds up", () => {
    // 3599 * 3500 = 12596500; / 3600 = 3499.027…; ceil = 3500
    eq("3599s", costPaiseForSeconds(3599, 3500), 3500);
    // 3600s exactly costs exactly ₹35
    eq("3600s", costPaiseForSeconds(3600, 3500), 3500);
  }),

  tc("CRED-05", "Different rate: ₹40/hr, 1 hour = 4000 paise", () => {
    eq("40 rupee rate", costPaiseForSeconds(3600, 4000), 4000);
  }),

  tc("CRED-06", "Rupee formatting is Indian-grouped with paise padded", () => {
    eq("plain", paiseToRupees(12345), "₹123.45");
    eq("exact rupee", paiseToRupees(10000), "₹100.00");
    eq("paise only", paiseToRupees(7), "₹0.07");
    eq("negative", paiseToRupees(-279), "-₹2.79");
    eq("lakh", paiseToRupees(10000000), "₹1,00,000.00");
  }),

  tc("CRED-07", "secondsToHM strips hours when zero", () => {
    eq("under 1hr", secondsToHM(287), "4m");
    eq("over 1hr", secondsToHM(3700), "1h 01m");
    eq("negative floored to 0", secondsToHM(-10), "0m");
  }),

  tc("CRED-08", "Floor sanity: the minimum Aura must keep in reserve is 5 minutes", () => {
    eq("floor is 300 seconds", MIN_SECONDS_FLOOR, 300);
  }),

  tc("CRED-09", "Aura payment-webhook signature verifies the raw request body", () => {
    const secret = "shared-aura-secret";
    const body = '{"paymentId":"pay_abc","paise":100000}';
    const good = createHmac("sha256", secret).update(body).digest("hex");
    ok("good sig", verifyAuraSignature(secret, body, good));
    ok("tampered body", !verifyAuraSignature(secret, body + " ", good));
    ok("tampered sig", !verifyAuraSignature(secret, body, good.slice(0, -2) + "00"));
    ok("empty sig", !verifyAuraSignature(secret, body, ""));
  }),

  tc("CRED-10", "Aura signature check refuses to validate when no secret is configured", () => {
    const body = '{"paymentId":"pay_abc","paise":100000}';
    const good = createHmac("sha256", "any").update(body).digest("hex");
    ok("no secret", !verifyAuraSignature(null, body, good));
    ok("empty-string secret treated as absent", !verifyAuraSignature("", body, good));
  }),

  tc("CRED-11", "A different secret never produces the same digest — key separation holds", () => {
    const body = '{"paymentId":"pay_abc","paise":100000}';
    const trueSecret = "right";
    const wrongSecret = "wrong";
    const sigFromWrong = createHmac("sha256", wrongSecret).update(body).digest("hex");
    ok("wrong-secret sig fails against the true secret", !verifyAuraSignature(trueSecret, body, sigFromWrong));
  }),

  tc("CRED-12", "Payment intent round-trips: sign then verify with the same secret", () => {
    const secret = "intent-secret";
    const now = 1_700_000_000_000;
    const intent = signPaymentIntent(secret, 1000, now);
    eq("rupees echoed", intent.rupees, 1000);
    ok("expiry is in the future", intent.exp > now);
    ok("verifies at signing time", verifyPaymentIntent(secret, intent, now));
    ok("verifies 5 min later", verifyPaymentIntent(secret, intent, now + 5 * 60_000));
  }),

  tc("CRED-13", "Payment intent is rejected after expiry, or with a tampered amount", () => {
    const secret = "intent-secret";
    const now = 1_700_000_000_000;
    const intent = signPaymentIntent(secret, 1000, now);
    ok("expired", !verifyPaymentIntent(secret, intent, intent.exp + 1));
    ok(
      "amount tampered — same sig, different rupees field",
      !verifyPaymentIntent(secret, { ...intent, rupees: 9999 }, now)
    );
    ok(
      "exp tampered — pushing it out breaks the sig",
      !verifyPaymentIntent(secret, { ...intent, exp: intent.exp + 60_000 }, now)
    );
    ok(
      "wrong secret rejects",
      !verifyPaymentIntent("other-secret", intent, now)
    );
    ok("no secret rejects", !verifyPaymentIntent(null, intent, now));
  }),

  tc("CRED-POPUP-01", "popup paid message from Aura's origin → /credits?paymentId&amount", () => {
    const A = "https://aura.example";
    eq("paid", auraPopupTarget(A, { source: "auratel-payment", status: "paid", paymentId: "pay_Ab12", amount: 70 }, A),
      "/credits?paymentId=pay_Ab12&amount=70");
    eq("cancelled", auraPopupTarget(A, { source: "auratel-payment", status: "cancelled" }, A), "/credits?status=cancelled");
    eq("bad amount dropped, payment kept", auraPopupTarget(A, { source: "auratel-payment", status: "paid", paymentId: "pay_X", amount: "1e9" }, A),
      "/credits?paymentId=pay_X");
  }),

  tc("CRED-POPUP-02", "popup message ignored: wrong origin, no config, wrong source, bad paymentId", () => {
    const A = "https://aura.example";
    const msg = { source: "auratel-payment", status: "paid", paymentId: "pay_Ab12" };
    eq("other origin", auraPopupTarget("https://evil.example", msg, A), null);
    eq("lookalike origin", auraPopupTarget("https://aura.example.evil.com", msg, A), null);
    eq("no aura origin configured", auraPopupTarget(A, msg, null), null);
    eq("wrong source", auraPopupTarget(A, { ...msg, source: "x" }, A), null);
    eq("non-object data", auraPopupTarget(A, "paid", A), null);
    eq("null data", auraPopupTarget(A, null, A), null);
    eq("paymentId injection", auraPopupTarget(A, { ...msg, paymentId: "pay_1&status=cancelled" }, A), null);
    eq("unknown status", auraPopupTarget(A, { ...msg, status: "refunded" }, A), null);
  }),
];

run("transcription credits", cases);
