# WhatsApp quotation videos (configured in the CRM)

## Purpose
After staff send a quotation on WhatsApp, the customer gets 3 videos at 15 h, 48 h and 96 h. Staff upload and replace the videos inside the CRM, with no developer and no new Meta approval.

## Key idea
- A Meta template with a VIDEO header is approved once. The actual video is supplied at send time (WASI `headerMediaUrl`).
- So we use **one** approved template, `quotation_video` (Tamil, generic caption). Each of the 3 sequence steps carries its own video.
- Swapping a video in the CRM takes effect on the next send.

## Depends on (built first, in this order)
1. **WASI sender:** `lib/whatsapp-send.ts` sends through WASI `POST /api/v1/messages` with named `params` and an optional `headerMediaUrl`, replacing direct Meta. The key lives only in `/opt/rdi/app.env`.
2. **Staff "Send on WhatsApp" for a quotation:** sends `quotation_shared` with the PDF through a public, unguessable, expiring link, then enrolls the lead in the video sequence. Nothing is sent automatically on enquiry (client rule).

## Architecture
- **Data:** new `WaMedia` table (`id`, `name`, `mimeType`, `byteSize`, `sha256`, `data Bytes`, `kind` video|quotation, `token` unique random, `expiresAt`, `uploadedById`), stored the same way as `TaskAttachment`. New optional columns `WaSequenceStep.mediaId`, `WaSequence.triggerOnQuoteSent`, `WaTemplate.params`, `WaTemplate.headerType`. All additive; no data loss.
- **Upload (as built):** a WhatsApp → **Videos** library page with upload, preview, replace and delete. Each sequence step then picks a video from the library. Accepts MP4 only (checked by its bytes), at most 16 MB (WhatsApp's limit), through `POST /api/whatsapp/media` (admin only); a route handler, because the server-action body limit is 4.4 MB.
- **Upload progress (2026-12-14):** the upload uses `XMLHttpRequest` (fetch cannot report upload progress) and shows a progress bar with "Uploading… N%", then "Saving…" while the server stores the file; the Upload/Replace button shows the same percentage.
- **Replace vs edit:** steps are locked while leads are enrolled, so a video is swapped by **replacing** it in the library: same row, new bytes, new token (WhatsApp can't serve a cached old copy). Steps pick it up with no edit. A video used by a step can't be deleted.
- **Serving:** `GET /api/v1/wa-media/<token>/<name>` is public so WASI/Meta can fetch the file. The token is 32 random bytes; an unknown token, wrong name or expired copy all return 404. Quotation PDF copies expire after 7 days and are cleaned up on the next send.
- **Trigger:** the new "When a quotation is sent on WhatsApp" option on a sequence (`WaSequence.triggerOnQuoteSent`). It's needed because drafting a quotation already moves the lead to "Quoted", which would start a stage-triggered sequence before anything is sent.
- **Templates:** a "Sync from WASI" button mirrors name, approval status, placeholders and header type. A step whose template has a video header can't be saved without a video.
- **Send:** the tick passes `headerMediaUrl = $PUBLIC_BASE_URL/api/v1/wa-media/<token>/<name>` when the step has a video.
- **Sequence (set up by staff in the CRM):** "Quotation videos", trigger "When a quotation is sent on WhatsApp", 3 steps using `quotation_video` with delays of 900, 1980 and 2880 minutes (15 h, then 48 h and 96 h after the quotation).

## Impact map
- `prisma/schema.prisma`: 1 new table and 1 nullable column (additive). Applied to the VPS DB only after showing the diff.
- `src/lib/whatsapp-send.ts`: WASI instead of Meta. Every gate stays: opt-out, quiet hours, approved template, message log.
- `src/app/api/v1/whatsapp/tick/route.ts`: passes params and media. Stays off until Vercel/Supabase are retired.
- `src/app/(app)/whatsapp/sequences/[id]/*`: video controls per step.
- Quotation send list (`/quotations/send`): new "Send on WhatsApp" button, for lead-linked quotations with a usable phone.
- `next.config`, auth, middleware: the public media route must stay outside login, and is limited to token lookup.

## Edge cases
- A file that isn't MP4, or is over 16 MB, is rejected with a clear message.
- A video-template step can't be saved without a video. If its video disappears anyway, the tick refuses that step (retried hourly) and never sends it without the video.
- A video replaced mid-sequence: later sends use the new one.
- If WASI or Meta can't fetch the URL, the send is marked failed, retried, and staff see it in the message log.
- A lead who replies, opts out or reaches a later stage stops the sequence (existing rules).
- Deleting a video that a step uses is blocked; staff remove it from the step first.

## Acceptance criteria
- Staff upload 3 MP4s in the CRM, preview them, and pick them on the 3 steps.
- Sending a quotation from the CRM delivers the PDF message and enrolls the lead; videos arrive at about 15/48/96 h (tested with shortened delays on a staff number).
- Replacing a video changes what the next send uses, with no re-approval.
- Bad files are rejected. The media URL works without login and an unknown token returns 404.
- E2E script covers upload validation, the media route, sequence timing and the WASI payload (WASI mocked).
