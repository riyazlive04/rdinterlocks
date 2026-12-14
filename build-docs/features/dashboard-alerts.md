# Dashboard alerts ("High risk") — 2026-12-02

## Purpose
Owner asked: set minimum/limit levels and get a popup + dashboard indication
when raw materials, brick stock, overdue tasks, pending payments, overdue
deliveries, vendor payments, salary payments or daily expenses reach them.

## Architecture
- `Settings.alertLimits Json @default("{}")` — one additive column; keys from
  `ALERT_LIMITS` in `src/lib/alerts.ts`. 0 = off.
- Raw materials reuse `MaterialStock.reorderAt` (Settings → Material stock).
- `computeRiskAlerts()` (lib/alerts.ts): read-only queries, one alert per breach,
  each with a link to the screen where the owner acts.
- Owner dashboard (`dashboard/owner-panel.tsx`) renders `RiskAlerts`: red panel
  + `alertdialog` popup (Esc / OK closes; hidden for the browser session until
  the set of alerts changes). Money alerts hidden without the `revenue` area.
- Settings → Alerts & limits (`/settings/alerts`, `requireAdmin`), action
  `updateAlertLimits` validates every key (finite, ≥ 0).

| Limit | Fires when |
|---|---|
| Min ready bricks (per size) | ready stock of a size the factory has made < limit |
| Overdue tasks (default 1) | open tasks with due date before today ≥ limit |
| Payments waiting approval (default 1) | pending quotation payments ≥ limit |
| Client dues (₹) | total client debt ≥ limit |
| Overdue deliveries (default 1) | open orders past expected delivery date ≥ limit |
| Vendor payments this month (₹) | sum ≥ limit |
| Salary this month (₹) | wage cash-outs ≥ limit |
| Expenses today (₹) | today's expenses ≥ limit |

## Impact map
- prisma/schema.prisma: additive column. **Production needs `db push`** (no data
  loss; run with the usual per-instance review).
- owner-panel.tsx: one extra read query set per dashboard load.

## Acceptance criteria
- ALERT-01 limits parse safely, 0 = off, value at the limit fires.
- ALERT-02 brick-stock and material alerts fire against real rows; switched-off
  limits never fire. (`scripts/e2e/run-alerts.ts`)
