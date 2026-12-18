# !Xchange (formerly BigSwift Exchange)

Sell crypto, get naira. The mark "!X" is "BS" flipped; the name is **!Xchange**, written **iXchange** where "!" can't be used.

Live site: https://i-xchange.vercel.app (Vercel, auto-deploys on every push to `main`; `web/` is the site root).

## What's here

| Path | What it is |
|---|---|
| `docs/iXchange_PRD_v1.0.pdf` | PRD: names, goals, requirements, rate engine, rate APIs, referrals, Telegram alerts, stack, architecture, data model, DFDs, security/AML algorithms, regulatory checklist, delivery plan. Source: `docs/prd.html` |
| `design/iXchange_Design_v1.1.pdf` | Flow document + design deck: overview flow map, ten step-by-step journeys (J1–J10) with error branches, every screen, design system. Same layout as the OjaSabi deck. Source: `design/design.html`, captures in `design/screens/` |
| `web/index.html` | Landing page: blinking-logo preloader, scramble headline, magnetic buttons, live tier calculator, coin grid, sideways scroll, drag canvas, QR handoff |
| `web/app.html` | Clickable app prototype: KYC, home with Autopilot, + action arc, sell → deposit tracking, withdraw, send (@ID / wallet), bills, PIN spinner → check, referrals, chat |
| `web/admin.html` | Admin rates desk: live CoinGecko market reference, editable tier rates with spread guard, suggest-from-market, publish + audit, live trade timers, Telegram alert feed, support inbox |
| `web/assets/logo/` | Logo: `mark.svg` (app icon), `lockup.svg` (icon + wordmark), `mark-mono.svg` (one colour), PNG icons |
| `web/assets/brand.css`, `brand.js` | Shared tokens (white / cobalt `#2446FF` / navy `#0B1640` / orange `#FF7A1A`) and every effect, opt-in by data attribute. Rename the brand in `brand.js` → `BRAND` |

## Run locally

The pages load a shared script, so serve the folder (opening the files directly won't run it):

```bash
python3 -m http.server 5173 --bind 127.0.0.1 --directory web
```

Then open http://127.0.0.1:5173/ (landing), `/app.html`, `/admin.html`.

## Rebuild the PDFs

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --no-pdf-header-footer --print-to-pdf=docs/iXchange_PRD_v1.0.pdf "file://$PWD/docs/prd.html"
```

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --no-pdf-header-footer --print-to-pdf=design/iXchange_Design_v1.1.pdf "file://$PWD/design/design.html"
```

Screen captures use `app.html?shot=<screen>` (e.g. `?shot=home&fab=1`).
