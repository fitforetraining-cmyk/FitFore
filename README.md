# FitFore

Fitness built for golfers: calorie counting, workout plans and golf training in one app.

## How it fits together

| Piece | What it does |
| --- | --- |
| `index.html` | The marketing website (home page). Signed-in visitors are sent to `/app` |
| `app.html` | The app itself, served at `/app` (Food, Workout, Golf, Week, Goals, sign-in) |
| `vercel.json` | Serves `app.html` at `/app` |
| `api/ai.js` | Server function that runs Claude for Estimate calories, Coach me, Build my plan and form tips. Signed-in users only, with a daily limit per user |
| `api/config.js` | Gives the browser the public Supabase settings |
| `supabase/schema.sql` | Database tables and privacy rules. Run once in Supabase |
| `privacy.html`, `terms.html` | Legal pages |

No build step and no packages: Vercel serves the files and runs the `api` folder.

## Setup

### 1. Supabase
1. Create a project at supabase.com.
2. **SQL Editor** → paste all of `supabase/schema.sql` → **Run**.
3. **Authentication → Sign In / Providers**: make sure Email is on.
4. **Project Settings → API**: copy the **Project URL** and the **anon / publishable key**.

### 2. Anthropic
1. console.anthropic.com → add billing → **set a monthly spend limit**.
2. Create an API key. Never put it in the code or share it.

### 3. Vercel
1. Sign up with GitHub → **Add New → Project** → import `fitfore`.
2. Framework preset: **Other**. Leave build settings empty.
3. **Environment Variables**:
   - `ANTHROPIC_API_KEY` — your Anthropic key
   - `SUPABASE_URL` — Project URL
   - `SUPABASE_ANON_KEY` — anon / publishable key
   - optional `AI_DAILY_LIMIT` — AI requests per user per day (default 30)
4. **Deploy**.

### 4. Connect them
In Supabase → **Authentication → URL Configuration**, set **Site URL** to your Vercel address (for example `https://fitfore.vercel.app`, later your own domain). This makes the confirmation and password-reset emails link back to the app.

## Tests

`npm test` checks the AI server function (sign-in check, daily limit, task list) with fake network calls.

## Payments (Stripe) — FitFore Pro

Free accounts get everything except the AI features. Pro (or a free trial) unlocks Estimate calories, Coach me, Build my plan and form tips.

| File | What it does |
| --- | --- |
| `api/checkout.js` | Starts Stripe Checkout (monthly or yearly, free trial once per account) |
| `api/portal.js` | Opens Stripe's customer portal (cancel, switch plan, update card, invoices) |
| `api/prices.js` | Reads your real prices from Stripe for the upgrade screen |
| `api/stripe-webhook.js` | Stripe tells the app when a trial starts, converts, renews, fails or is canceled |
| `supabase/002_billing.sql` | `subscriptions` table; AI only for Pro/trial |

### Setup (do it in Test mode first)
1. **Supabase → SQL Editor:** run `supabase/002_billing.sql`.
2. **Supabase → Project Settings → API Keys:** copy the **service_role** / **secret** key (server only, never share it).
3. **Stripe → Product catalog:** create product **FitFore Pro** with two recurring prices (monthly, yearly). Copy each `price_...` ID.
4. **Stripe → Settings → Billing → Customer portal:** turn it on; allow cancel, switching between your two prices, and updating payment methods.
5. **Stripe → Developers → Webhooks → Add endpoint:** URL `https://YOUR-SITE/api/stripe-webhook`, events
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`. Copy the **signing secret** (`whsec_...`).
6. **Vercel → Environment Variables**, then redeploy:
   - `STRIPE_SECRET_KEY` — `sk_test_...` (later `sk_live_...`)
   - `STRIPE_WEBHOOK_SECRET` — `whsec_...`
   - `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_YEARLY` — the `price_...` IDs
   - `SUPABASE_SERVICE_ROLE_KEY` — from step 2
   - optional: `STRIPE_TRIAL_DAYS` (default 7, `0` = no trial), `AI_DAILY_LIMIT_TRIAL` (default 10), `APP_URL` (e.g. `https://fitfore.app`)
7. Test with card `4242 4242 4242 4242`, any future date, any CVC.

**Give someone Pro for free:** Supabase → Table Editor → `subscriptions` → add a row with their `user_id` and status `comped`.

**Going live:** repeat steps 3–6 in Stripe's live mode (live prices, live webhook, `sk_live_` key) and redeploy.
