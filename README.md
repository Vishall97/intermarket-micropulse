# MacroPulse India v3.0 — Intermarket, MCX Parity & Options Decision PWA

A pure-white, institutional-grade Progressive Web App (PWA) for pre-market global-to-India intermarket analysis (NSE Equities + MCX Commodities), automated **FYERS API v3** authentication, and a **3-Gate Options (CE / PE / Skip)** scanner hosted on **Cloudflare Pages**.

---

## Repository File Layout (Keep at Repository Root)

```text
├── index.html                        # 3-Tab Pure-White PWA (Phase 1, Phase 2, FYERS Auth & 22-Test QA)
├── manifest.json                     # Installable PWA Manifest (#FFFFFF theme)
├── icon.svg                          # Vector App Icon
├── sw.js                             # Service Worker (network-first HTML, never caches /api/*)
├── _headers                          # Cloudflare Pages security & no-store API headers
├── .gitignore                        # Clean Git ignore rules
├── README.md                         # Deployment & FYERS API v3 setup guide
└── functions/
    └── api/
        ├── global-cues.js            # GET  /api/global-cues (14 drivers, sigma Z-scores & 4 ratios)
        ├── fyers-auth.js             # POST /api/fyers-auth (SHA-256 appIdHash -> daily access token)
        ├── fyers-quotes.js           # GET  /api/fyers-quotes (50-symbol chunked NSE & MCX live quotes)
        ├── fyers-option-chain.js     # GET  /api/fyers-option-chain (Greeks, 0.56 Delta & <=4d rollover)
        └── llm-brief.js              # POST /api/llm-brief (Optional grounded Gemini JSON synthesizer)
```

---

## 5-Minute GitHub → Cloudflare Pages Deployment

1. **Upload to GitHub**
   - Extract this ZIP folder.
   - Create a new GitHub repository and upload **all files and the `functions/` folder directly to the root** of the repository (so `index.html` and `functions/` sit at the top level, not inside a subfolder).

2. **Connect to Cloudflare Pages**
   - Open **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
   - Select your GitHub repository and use these build settings:
     - **Framework preset:** `None`
     - **Build command:** *(leave empty)*
     - **Build output directory:** `/` *(root)*
   - Click **Save and Deploy**. Note your live HTTPS URL (e.g., `https://macropulse-india.pages.dev/`).

3. **(Recommended) Optional Cloudflare Encrypted Secrets**
   - In Cloudflare Pages → **Settings → Variables and Secrets**, you can store:
     - `FYERS_APP_ID` (e.g., `ABCD1234-100`)
     - `FYERS_SECRET_KEY` (your FYERS Secret Key — keeps it 100% server-side so you don't even need to type it in Tab 3)
     - `GEMINI_API_KEY` *(optional — enables the secondary AI brief alongside the built-in deterministic Quant-NLP compiler)*

4. **Configure FYERS API v3 Redirect URL**
   - Log in to [https://myapi.fyers.in](https://myapi.fyers.in) and create a free **Non-Trading App** (enable **Market Data** permission).
   - Open your deployed app → **Tab 3 (FYERS Auth, Live APIs & QA)** → click **Copy Redirect URI** (e.g., `https://macropulse-india.pages.dev/` with the exact trailing slash) and paste it into your FYERS App's **Redirect URL** field.

5. **Daily Morning Workflow**
   - After **06:30 AM IST** (when FYERS resets daily tokens), open Tab 3 and click **Connect & Auto-Generate FYERS Token**.
   - Switch the top header toggle to **Live (CF + FYERS)** and tap **Refresh Live** at **8:30 AM IST** (MCX & Global Prep) and **9:08 AM IST** (NSE Pre-Open Confirmation).
   - On Chrome (Android/Desktop) or Safari (iOS), select **Add to Home Screen** to install as a standalone app.
