# !Xchange (formerly BigSwift Exchange)

Sell crypto, get naira. The mark "!X" is "BS" flipped; the name is **!Xchange**, written **iXchange** where "!" can't be used.

Live site: https://i-xchange.vercel.app (Vercel, auto-deploys on every push to `main`; `web/` is the site root).

## What's here

| Path | What it is |
|---|---|
| `docs/iXchange_PRD_v1.0.pdf` | PRD: names, goals, requirements, rate engine, rate APIs, referrals, Telegram alerts, stack, architecture, data model, DFDs, security/AML algorithms, regulatory checklist, delivery plan. Source: `docs/prd.html` |
| `design/iXchange_Design_v1.1.pdf` | Flow document + design deck: overview flow map, ten step-by-step journeys (J1–J10) with error branches, every screen, design system. Same layout as the OjaSabi deck. Source: `design/design.html`, captures in `design/screens/` |
| `web/index.html` | Landing page: blinking-logo preloader, crypto-symbol headline (letters flicker through ₿ Ξ ₮ ₦ $ then settle), live published rates, magnetic buttons, live tier calculator, coin grid, sideways scroll, drag canvas, QR handoff |
| `web/app.html` | Clickable app prototype: KYC, home with Autopilot, + action arc, sell → deposit tracking, withdraw, send (@ID / wallet), bills, PIN spinner → check, referrals, chat |
| `web/admin.html`, `assets/admin.js` | Admin console (sign-in, roles): dashboard with speed metrics and live trade timers, rates (suggest from market, publish, two-person approval, pause coins), trades, payouts approval, KYC review, customers (freeze, export), support chats, alerts, hash-chained audit log, settings, team invites, 2FA |
| `api/router.ts`, `server/` | Admin backend (TypeScript, one Vercel Function, PostgreSQL): auth + sessions + TOTP, role permissions, rate engine, double-entry ledger, payouts, KYC, chats, SLA monitor, Telegram alerts, audit chain. See "Backend" below |
| `web/manifest.webmanifest`, `web/sw.js`, `web/offline.html` | PWA: installable, app shell cached, offline screen, home-screen shortcuts (Sell, Withdraw, Chat) |
| `docs/REBUILD_PROMPT.md` | One message that describes the whole product for another AI to rebuild it |
| `web/assets/logo/` | Logo: `mark.svg` (app icon), `lockup.svg` (icon + wordmark), `mark-mono.svg` (one colour), PNG icons |
| `web/assets/brand.css`, `brand.js` | Shared tokens (white / cobalt `#2446FF` / navy `#0B1640` / orange `#FF7A1A`) and every effect, opt-in by data attribute. Rename the brand in `brand.js` → `BRAND` |

## Run locally

Needs Node 20+ and PostgreSQL (the default connection is a local socket in `/tmp`; set `DATABASE_URL` otherwise).

```bash
npm install
```

```bash
createdb ixchange_dev
```

```bash
npm run seed
```

```bash
npm run dev
```

Open http://127.0.0.1:5174/ (landing), `/app`, `/admin`. The seed makes demo customers, trades, KYC cases and chats, plus a **local-only** admin (`dev@ixchange.local`, password in `scripts/seed.ts`; it refuses to run against a non-local database).

`npm test` runs the end-to-end check against a throwaway database (`ixchange_test`): setup, login lockout, invites and roles, rates with two-person approval, a trade from deposit to paid, payout approval and reversal, freeze, KYC, chat, SLA alerts, settings, and audit-chain tamper detection. `npm run typecheck` checks types.

## Backend

- **One function**: `vercel.json` rewrites `/api/v1/*` to `api/router.ts`; routes live in `server/routes/`.
- **Database**: the schema in `server/schema.ts` is applied automatically on first request (idempotent). Money moves through a double-entry ledger in kobo; balances are sums, never stored.
- **Security**: scrypt passwords, random session tokens stored only as SHA-256 hashes in HttpOnly/SameSite=Strict cookies, optional TOTP, 5-failure lockout, CSRF header on every write, role permissions on every route, zod validation, hash-chained audit log (`GET /audit/verify`).
- **First admin**: set `SETUP_TOKEN`, open `/admin`, create the super admin, then remove the token. Everyone else joins by single-use invite link.
- **Alerts**: set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`; every alert is stored even when Telegram is down. The SLA monitor runs on admin activity (at most every 30 s) and from the daily cron.
- **Environment**: see `.env.example`. Without `DATABASE_URL` the landing page and app keep working on default rates and `/admin` explains what to connect.

## Rebuild the PDFs

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --no-pdf-header-footer --print-to-pdf=docs/iXchange_PRD_v1.0.pdf "file://$PWD/docs/prd.html"
```

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --no-pdf-header-footer --print-to-pdf=design/iXchange_Design_v1.1.pdf "file://$PWD/design/design.html"
```

Screen captures use `app.html?shot=<screen>` (e.g. `?shot=home&fab=1`).
