# Backfilled call leads keep their real date

## Purpose
Auratel stopped sending RD's call leads from 2026-11-03 (transcription off on its side; fixed in Auratel 92ea6ba8). ~7,100 answered calls are being re-sent. Without this, every one would become a lead "created today", flooding the Leads page and today's counts, and could start a stage-entry WhatsApp flow for a weeks-old enquiry.

## Architecture
- `backfilledCallAt(extra)` in `src/lib/leads-import.ts`: reads `extra.callStartedAt` (Auratel's field map already sends it; it lands in `extra` as an unmodelled field). Returns the date only if it parses, is after 2020-01-01, is not in the future, and is older than 24 h.
- `importLead` create branch: `createdAt` and `stageEnteredAt` = that date; `triggerWaSequencesForStage` skipped.
- Existing lead is found by contactKey, then by the last 10 digits of the phone (`findLeadByPhone`, converted leads excluded).
- Update from a backfilled call older than `lead.extra.callStartedAt` (or when the lead has none): fills blanks only, never the stage. Newer calls update as before. `createdAt` is never rewritten.

## Impact map
- `POST /api/v1/leads/import`: same contract, no new field. Other sources (Meta, webhooks) send no `callStartedAt` → unchanged.
- Leads list (orderBy createdAt): backfilled leads sort into their real place, not the top.
- Reports by lead date: backfilled leads count on their call date.
- WhatsApp flows: old calls never enrol in stage-entry flows. Event flows (quote sent, payment…) are untouched.

## Edge cases
- Missing, garbage, numeric, future or pre-2020 `callStartedAt` → treated as a fresh lead (today, flows run).
- Call 1 h old (normal live traffic, retries) → fresh lead.
- Clock skew: a future date is ignored, never stored.

## Acceptance criteria
1. Old call (>24 h) → new lead dated at the call, stage entered at the call, no WhatsApp enrolment.
2. Fresh call → dated now, enrolled in the stage-entry flow as before.
3. No call time → unchanged.
4. Bad call times are ignored.
5. The same number written 98…, 9198…, +9198… or 098… lands on one lead.
6. An older call never replaces a newer name or detail.
