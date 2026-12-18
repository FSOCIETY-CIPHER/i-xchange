# !Xchange: rebuild prompt for an AI

Copy everything below the line into the AI as one message. It describes what has been built so far: landing page, customer app, admin console with backend, PWA, PRD and flows. It's written so an AI can rebuild it to the same standard without seeing the code.

---

## Role and goal

You are a senior full-stack engineer and product designer. Build **!Xchange** (plain-text spelling **iXchange** wherever "!" can't be used): a Nigerian crypto-to-naira app that replaces a WhatsApp-run trading desk. Customers sell crypto and get naira in their bank account. The business sets the rates. Every customer is identity-verified (KYC) so the platform can prevent money laundering and hand records to authorities when required.

Build these four parts in one repo:
1. **Landing page:** fast and animated, with a live rate calculator.
2. **Customer app:** mobile-first, installable as a PWA.
3. **Admin console:** connected to a real backend.
4. **Backend API:** PostgreSQL.

Production quality, scalable, highly reusable, easy to maintain.

## Brand

- **Name:** !Xchange. The mark "!X" comes from flipping "BS" (the old name, BigSwift). Customer handles end in `.ix` (`@tolu.ix`); trade references start with `IX-`.
- **Logo:** a cobalt app-icon squircle (rounded rect, 64-unit grid, corner radius 19) with a subtle gradient from `#3A5AFF` to `#1F3DE6`. Inside it:
  - a tapered **orange "!"** (`#FF7A1A`): a bar narrowing toward the bottom, plus a round dot;
  - a **white "X"** whose two strokes differ slightly in weight (7.4 vs 6.2), for motion.

  Deliver `mark.svg`, `lockup.svg` (mark + wordmark, with "!" orange, "X" blue and "change" navy), `mark-mono.svg`, PNG icons at 180/192/512, a maskable 512 icon, and a 1200×630 social share image.
- **Colours:** white base `#FFFFFF`, surface `#F5F7FF`, raised `#EAEEFC`, lines `#DCE2F3`, text navy `#0B1640`, muted `#5B6683`, primary cobalt `#2446FF` (gradient partner `#5B7BFF`), accent signal orange `#FF7A1A`, used sparingly. Orange is blue's complement. Status colours: mint `#0FB57A`, amber `#E08A00`, rose `#E5345A`.
- **Type:** Inter or the system font stack. Headlines weight 850 with tight tracking; tabular numbers for all money.
- **Shapes and motion:** pill buttons 52px tall; radii 10/16/24/32. Motion 200–550ms, ease-out `cubic-bezier(.2,.8,.2,1)`, spring `cubic-bezier(.34,1.56,.64,1)` for pops.
- **Tone:** direct and warm. Show money before it moves. Never say "Oops".

## Performance rules (non-negotiable)

- **No animation libraries, no web fonts.** All shared JS in one small file (about 4 KB gzipped). Effects are opt-in through data attributes.
- **Loading:** a blinking "!X" logo preloader, pure CSS. It's hidden as soon as the page responds, and never shown longer than 1.8s.
- **Animate cheaply:** only `transform` and `opacity` (plus `filter` on the headline reveal). Use one `requestAnimationFrame` loop per effect, run only while it's on screen (IntersectionObserver).
- **No layout thrash:** read element positions once per frame, then write.
- **Avoid render-heavy CSS:** no `backdrop-filter`. Put `content-visibility:auto` on sections below the fold.
- **Accessibility:** respect `prefers-reduced-motion` everywhere.
- **Targets:** LCP under 2s on a mid-range Android over 4G; CLS under 0.05; INP under 200ms; 60fps scrolling.

## Landing page (`/`)

Sections in order:
1. **Announcement bar** in navy: "New: Autopilot, every sale goes straight to your bank".
2. **Fixed white nav:** logo lockup; Individual/Business switch (Business swaps the hero copy to an OTC desk/API pitch); links Rates, App, What you can do, Earn, FAQ; "Admin" ghost button; "Open app" magnetic primary button.
3. **Hero:**
   - Headline "Sell crypto. / Get naira." (second line in blue) using a **word reveal**: each word rises out of a mask with a blur-to-sharp fade, staggered 90ms.
   - Lead paragraph, two magnetic CTAs, three trust pills (Verified accounts only (KYC), Bigger trade, better rate, Human support in-app).
   - **Rate calculator card:** asset chips (USDT, USDC, BTC, ETH, SOL, BNB, TRX); a USD amount input; a "You receive" naira figure that counts up; rate per $1; the four tier chips with the active one highlighted; a "Lock this rate for 60s" button that goes **tap → spinner → check**.
4. **Price ticker:** an infinite marquee (CSS transform; pauses on hover).
5. **Product section:** a CSS phone mockup of the app home screen next to four numbered feature cards.
6. **Sideways-scrolling section** on navy: "From WhatsApp chats to one tap". Eight cards (Sell, Withdraw, Send to wallet, Send by @ID, Bills, Earn, Chat, Safe) move horizontally as the user scrolls down, with a progress bar. Under 720px it becomes a native swipe carousel.
7. **Supported coins grid:** one card per coin with its networks; minimum sale $5.
8. **Rate tiers:** four cards showing today's USDT rate per tier; the best tier in orange.
9. **Draggable canvas:** a dotted board the user drags in any direction, with momentum, clamped to its edges and arrow-key accessible. The wallet sits at the centre with dashed connectors to feature nodes.
10. **How it works** (3 steps); **Why trust us** (KYC, AML screening, 2FA and withdrawal holds); **referral band** in blue ("$0.50" huge in orange); **FAQ** (details/summary); final CTA with a **QR code** to install the app on a phone; footer with regulatory disclosure.

**Magnetic buttons:** on fine pointers only, the button pulls toward the cursor within 60px, and the label moves extra for depth. Element positions are cached and refreshed only on scroll or resize.

## Customer app (`/app`): mobile-first PWA

Shown inside a phone frame on desktop and full screen on phones.

**Router:** the next screen **grows out of the tapped element** as a clip-path circle starting at the tap point; back navigation slides. A tab bar (Home, Rates, **+**, Earn, Help) appears on Home. The **+ button** rotates to × and fans six actions out in an arc over a dimmed background: Sell, Withdraw, Send, Pay ID, Bills, Refer.

**Screens:**
- **Welcome.**
- **Create account:** legal name, phone, email, chosen @ID, referrer @ID.
- **Verify identity:** stepped KYC; Tier 1 = BVN or NIN + selfie liveness; Tier 2 = both IDs + address + TOTP; Tier 3 = documents + source of funds + manual review.
- **Home:** blue gradient balance card with a hide-balance eye and @ID chip; **Autopilot** switch (orange when on) that sends every credited sale straight to the default bank; four quick actions; today's rates strip; activity list.
- **Sell:** asset chips, network chips, USD amount; a quote showing naira, rate, tier and a 60s countdown bar. "Lock rate and get address" goes spinner → check, then grows into **Deposit**.
- **Deposit:** network-only warning pill, QR code, address, copy button; rate held 30 min. A live stage list (waiting, confirming, risk check, credited, paid) animates with timestamps.
- **Withdraw:** saved, name-matched banks; amount, fee and remaining daily limit.
- **Send:** to @ID (instant, free; shows recipient name and tier) or to a wallet (network, address check, fee, wrong-network warning).
- **Bills:** airtime, data, electricity, cable; provider chips; preset amounts.
- **PIN pad:** 4 dots that pop as you type; Confirm goes spinner → check, then a **success** screen with a popping badge and a self-drawing check.
- **Trade details:** stage timeline with times, transaction hash and bank session ID.
- **Refer and earn:** earned total; friends with progress bars to $100.
- **Support chat:** linked trade card; "desk online" status.

**PWA:**
- **Manifest:** name, short_name "iXchange", start_url `/app`, display standalone, theme `#2446FF`, icons including maskable, shortcuts (Sell, Withdraw, Chat).
- **Service worker:** precache the app shell; network-first for pages, falling back to cache and then an offline page; stale-while-revalidate for assets; network-first for `/api/v1/public/*`; never cache other API calls. Version the cache and clean old ones on activate.
- **Install:** an "Install app" button driven by `beforeinstallprompt`, plus iOS meta tags.

## Rate engine (shared by app, landing and backend)

- **Tiers by USD value:** T1 $1–100, T2 $100.01–1,000, T3 $1,000.01–10,000, T4 $10,000.01+. Each asset has its own naira-per-$1 rate for each tier, set by admins.
- **Quote:** `ngn = floor(usd × rate[asset][tier])`.
- **Quote lifetime:** valid 60s; once accepted, the rate is held for 30 min for a deposit within ±2% of the quoted amount. A deposit is priced on what actually arrives, so crossing into a higher tier gets the better rate.
- **Suggestion:** `floor(market × (1 − targetSpread[tier]))` with defaults 2.0% / 1.4% / 1.0% / 0.75%.
- **Guard rails:** spread floor 0.5% (publishing below it needs explicit confirmation); amber warning above 3%. If the market moves more than 1% since publish, quotes for that asset pause automatically and an alert fires.
- **Market reference:** CoinGecko simple price (USD and NGN) for tether, usd-coin, bitcoin, ethereum, solana, binancecoin and tron, cached 60s with a fallback. Production should use at least two sources (e.g. Quidax or Luno order books) and take the median.

## Backend

- **Stack:** TypeScript on Vercel Functions (Node 22); one router function behind `/api/v1/*`; PostgreSQL (Neon in production, local Postgres in dev) via `pg`; zod validation; no framework.
- **Idempotent schema migration on cold start.** Tables:
  - admins, sessions, invites, login_attempts
  - assets, tiers, rate_versions, rates, market_snapshots
  - customers, kyc_cases, trades (with `stage_times` JSONB), payouts, ledger_entries (double-entry, integer kobo, sum per transaction = 0)
  - chats, chat_messages, alerts, referrals, settings (JSONB), audit_log

**Auth and security:**
- Passwords: scrypt (N=2^15) with a per-user salt.
- Sessions: random 32-byte token; only its SHA-256 stored; HttpOnly, Secure, SameSite=Strict cookie; 12h idle timeout, revocable.
- 2FA: optional TOTP (RFC 6238); enforced once enabled.
- Login lockout: 5 failures per 15 min per email or IP.
- CSRF: mutating requests must carry a custom header (`X-IX: 1`).
- Roles:
  - `super_admin` (everything)
  - `rates` (read/write/approve rates)
  - `ops` (trades, payouts, alerts)
  - `compliance` (KYC, freeze, export, audit)
  - `support` (chats)
- First admin: created through `/auth/setup` with a `SETUP_TOKEN` environment variable, only while no admins exist. Later admins join by single-use invite link (48h).
- **Audit log:** append-only and hash-chained (each row stores SHA-256 of the previous hash plus its own content), with a verify endpoint.

**Endpoints:**
- **Public:** `GET /health`, `GET /public/rates`, `GET /public/quote?asset&usd`
- **Auth:** `POST /auth/setup|login|logout|accept-invite`, `GET /auth/me`, `POST /auth/totp/setup|enable`
- **Dashboard:** `GET /dashboard` (median and 95th-percentile deposit→credit and credit→paid times, live trades, payout float, pending KYC, open chats, unacknowledged alerts)
- **Market:** `GET /market`
- **Rates:** `GET /rates`, `POST /rates/suggest`, `POST /rates` (a new version; if any cell changes more than ±1% it waits for a different admin to approve), `POST /rates/:id/approve|reject`, `GET /rates/history`, `POST /assets/:code/pause|unpause`
- **Trades:** `GET /trades`, `GET /trades/:id`, `POST /trades/:id/advance|hold|release` (stages: awaiting_deposit → confirming → screening → credited → paying → paid; plus held, failed)
- **Payouts:** `GET /payouts`, `POST /payouts/:id/approve|reject|mark` (approval needed above ₦5m or when risky; a failure reverses the ledger entries)
- **Customers and KYC:** `GET /customers`, `GET /customers/:id` (the full file), `POST /customers/:id/freeze|unfreeze` (reason required), `GET /customers/:id/export`, `GET /kyc`, `POST /kyc/:id/approve|reject`
- **Chats:** `GET /chats`, `GET /chats/:id`, `POST /chats/:id/messages|assign|status`
- **Alerts:** `GET /alerts`, `POST /alerts/:id/ack`, `POST /alerts/test`
- **Audit:** `GET /audit`, `GET /audit/verify`
- **Settings and admins:** `GET|PUT /settings`, `GET /admins`, `POST /admins` (invite), `POST /admins/:id/roles|disable`
- **Integrations:** `POST /telegram/webhook` (ack buttons; secret header), `GET /cron/daily` (summary; `CRON_SECRET`)

**SLA monitor:** scans on admin reads, throttled to every 30s. Alerts once per breach for:
- deposit→credit over 3 min
- credit→paid over 5 min
- chat unanswered over 3 min
- payout float under ₦10m
- trades over $5,000

**Telegram:** Bot API `sendMessage` to the desk group (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`), HTML-escaped, with an "Acknowledge" inline button. Alerts carry only the @ID and trade reference, never personal data. Every alert is stored whether or not sending succeeds.

## Admin console (`/admin`)

A hash-routed single page on the same design system.
- **Sign-in:** a login screen, with a TOTP step when enabled.
- **Sidebar:** Dashboard, Rates, Trades, Payouts, KYC, Customers, Chats, Alerts, Audit, Settings, Admins. Live counts in orange badges. Menu items are hidden by role.
- **Dashboard:** KPI tiles, live trades with timers that turn amber at 70% of the SLA and red past it, and an alert feed.
- **Rates:** grid of every asset × tier with an editable input, the market reference and the spread per cell (red below the floor, amber above 3%); "Suggest from market"; Publish (spinner → check); pending approvals; history.
- **Trades:** filter and search; detail with stage timeline; advance, hold, release.
- **Payouts:** approval queue.
- **KYC:** review queue.
- **Customers:** search, full file, freeze with reason, JSON export.
- **Chats:** inbox with assignment and saved replies.
- **Alerts:** acknowledge, and "Send test to Telegram".
- **Audit:** log with "Verify chain".
- **Settings:** thresholds.
- **Admins:** invite and change roles.

## Compliance (Nigeria; confirm with counsel)

- **SEC:** registration for digital asset operators (Investments and Securities Act 2025).
- **CBN:** guidelines for banks serving virtual asset providers.
- **AML:** Money Laundering (Prevention and Prohibition) Act 2022: KYC, keep records for 5 years, file suspicious transaction reports with the NFIU.
- **Data:** Nigeria Data Protection Act 2023.
- **Product rules:** staff never ask for a PIN, OTP or password; nothing irreversible happens without the PIN; new device or security change → 24h withdrawal hold.

## Deliverables and acceptance

- **Repo layout:** `web/` (static site and PWA), `api/router.ts`, `server/` (db, auth, audit, rates, market, telegram, sla, routes), `scripts/` (dev server, migrate, seed demo data, smoke test).
- **Config:** `vercel.json` serving `web/`, rewriting `/api/v1/*` to the router, security headers (CSP allowing only self plus `api.coingecko.com`), daily cron.
- **Must work:**
  - `npm run dev` runs the site and API locally against Postgres;
  - `npm run seed` loads realistic demo data;
  - `npm test` passes a smoke test covering setup → login → publish rates (including the two-person approval) → advance a trade to paid → payout approval → KYC approve → chat reply → alert ack → audit chain verifies.
- **Lighthouse:** PWA installable; Performance 90 or more on mobile for `/`.

