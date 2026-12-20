# Jare Mainframe

A personal life operating system: budgeting, goals, projects, debts and repairs
in one place, built around Nigerian banking. Transactions are logged
automatically by reading bank alert emails.

Live at [jare-mainframe.pages.dev](https://jare-mainframe.pages.dev/).

## Stack

| | |
|---|---|
| Frontend | React 19, Vite 6, Tailwind 4, React Router 7 |
| Backend | Supabase (Postgres, Auth, Realtime) |
| Hosting | Cloudflare Pages — pushes to `main` deploy automatically |
| Bank alerts | A Claude scheduled task reads Gmail and writes through two SQL functions (no Google token) |
| Other jobs | GitHub Actions cron and pg_cron; Ollama Cloud / NVIDIA NIM for the two that use a model |

## Setup

```bash
npm install
cp .env.example .env.local   # fill in the VITE_ values
npm run dev
```

```bash
npm test        # unit tests
npm run build   # production build into dist/
```

Database schema changes live in `supabase/migrations/`. Once the owner has
opted in (below, "Migrations and the deploy gap"), merging a migration to
`main` applies it: `.github/workflows/migrate.yml` runs the database tests,
takes a backup, then `scripts/migrate.mjs --apply`, which runs each pending
file in its own transaction and records it in the database's ledger
(`jare_migrations`, migration 056). Until then, and as the fallback, apply
only the new files, in order, through the Supabase SQL Editor.

Never re-run an old file. The early files say "safe to re-run"; that
stopped being true at 017, which made `user_id` required: re-running 002
recreates a second `log_manual_transaction` next to 029's (QuickLog then
fails with PGRST203), and re-running 009 narrows the goal-metric check back.
The migrator refuses to run anything at or below the baseline for that
reason.

On a **fresh** project the order is not 001 upwards: 013
(`013_schema_baseline.sql`) first, then 001–012, then sign in to the app
once (014 needs an account to claim rows for), then 014 onwards.
`node scripts/migrate.mjs --apply --fresh` follows that order and stops at
014 until the account exists; sign in, then `--apply` again. `npm run
test:db` does exactly this against a scratch Postgres, so the order is
tested.

### Install it on your phone

The app is installable: `public/manifest.webmanifest` names it and its
icons, and `public/sw.js` caches the shell so it opens offline (pages then
show their own error state with a Retry; nothing is written offline).
Android and desktop Chrome offer "Install" from the address bar; on iOS use
Share → Add to Home Screen. The service worker only registers in production
builds, so `npm run dev` is unaffected. Lighthouse's "Installable" audit is
the check that everything is wired.

### Reminders on your phone

One notification each morning at 09:20 Lagos (after the bank-alert audit
has recorded yesterday) with what needs you (debts due,
bills expected, urgent repairs, milestones past their date, rows waiting
for review); nothing on a quiet day. Four steps, once:

1. `node scripts/generate-vapid.mjs` prints a key pair.
2. Put the public key in the Cloudflare Pages build variable
   `VITE_VAPID_PUBLIC_KEY` and the Actions secret `VAPID_PUBLIC_KEY`; put
   the private key in the Actions secret `VAPID_PRIVATE_KEY` only.
3. Redeploy, then on each phone open Settings → Reminders and tap **Turn on
   for this device** (iPhone: install to the Home Screen first, then open
   the app from there).
4. Run the **Morning Reminder** workflow by hand with `dry_run` set to
   `false` and watch for the notification. The log names every device and
   what the push service said.

A device the push service reports gone is removed automatically; any other
failure is retried the next morning and shown as "Last send failed" in
Settings.

### Backups

Supabase's free tier keeps no backups. Every Sunday `backup.yml` writes the
same JSON bundle Settings → Export produces -- every table, bank emails
included -- to a private repository of yours, as `backups/<date>.json` and
`latest.json`; git history keeps every version. Four steps, once:

1. Create a **private** repository for it (say `jare-backups`), with a
   README so the default branch exists. Never this repository: it is
   public, and the script refuses it whatever `BACKUP_REPO` says. It also
   asks GitHub whether the target is private before writing and refuses a
   public one, so a repository created with the default visibility fails
   the run instead of receiving the ledger.
2. GitHub → Settings → Developer settings → Fine-grained tokens: one token,
   repository access limited to that repository, permission **Contents:
   read and write**, nothing else. Give it an expiry and note the date.
3. In this repository's Settings → Secrets and variables → Actions: the
   variable `BACKUP_REPO` = `<you>/jare-backups`, the secret
   `BACKUP_REPO_TOKEN` = the token.
4. Run **Weekly Backup** by hand with `dry_run` set to `false` and check
   the file appears.

Until step 3 is done the job records itself as failing every Sunday, on
purpose: a backup that is silently not configured is the failure it exists
to prevent. Settings → System, Daily HQ and the morning reminder show it as
failing. No GitHub issue is opened for the missing setup; a token or write
error once it is configured still opens one `sync-failure` issue.

Restoring is a manual job: the bundle has one array per table in the
columns the database uses, so rows go back with the service key (or the SQL
editor) table by table. There is no import button, by design; the day it is
needed is not the day to discover an untested one.

### Accounts the mail knows before the app does

The daily audit reads alerts from the senders it has wallets for and used
to skip everything else. Since migration 043 it notes the rest: a new
fintech, a loan app, a savings app or a second bank account that mails an
alert or a statement is written to `discovered_accounts` with the last
balance and date the mail stated and how many alerts have been seen
(`note_discovered_account`, which `ingest_alert_transaction` also calls
before refusing an unknown slug). Nothing from such an account enters the
ledger until you decide.

You are asked in two places: a "Found in your mail" card on Daily HQ, and a
line in the morning push on the day the account is first seen and weekly
after that while it waits (never daily). **Track** creates a wallet with
that slug and sender address, starting at the last stated balance, so the
next alert lands in the ledger with no prompt change; **Ignore** mutes it.
**Later** asks again next week (`snooze_until`, migration 055), and the
morning reminder stamps `asked_at` when it asks so the question comes once
a week, not daily. Settings → Accounts found in mail lists every account
ever noticed with its status, and lets you change your mind either way.
A sighting comes only from the Routine's explicit `note_discovered_account`
call (prompt step 2b): a mistyped slug in an `ingest_alert_transaction` call
is refused with the nearest known slug named, and mints nothing (055). A
statement mail from a bank that is already a wallet keeps its balance on
that wallet, forward only. The `system` column names
where a sighting came from (`gmail` today) so a later source, SMS
forwarding or a bank API, feeds the same table.

Two things to do once: run `supabase/migrations/043_discovered_accounts.sql`,
and paste the updated prompt from `docs/routine-prompt.md` (step 2b) into
the "Daily spending audit" routine. There is no email or SMS channel in this
stack; the push digest is the "text", and the card is the record.
### Meals: calories from a photo

The Meals page (sidebar, or Settings → Modules on a phone; the "Food today"
card on Daily HQ) photographs a plate, has the vision model name the dishes
and estimate the calories, lets you fix the portions, and logs the sum
against a daily target set under Settings → Meals. Three things were asked
of it: logging must be quick, it must cope with bad light, and it must work
on a desktop as well as a phone.

- **Quick.** The Daily HQ button *is* the camera: one tap opens the phone's
  camera app and the sheet is already working on the photo when you come
  back. "Again" logs a recent meal in one tap. "Describe" takes a sentence
  ("two wraps of eba with egusi, three pieces of beef") and "Pick" chooses
  from the dish list without any model at all, which also covers the day
  the function is down.
- **Bad light.** Before the photo leaves the phone, `src/lib/imagePrep.js`
  downscales it (896 px, about 130 KB), measures the light, and corrects
  brightness and contrast (levels, a clamped gamma lift for a dark kitchen,
  a gamma drop for a washed-out shot). Colour is left alone on purpose:
  jollof is red and egusi is yellow, and that is evidence. A frame with
  nothing lit in it is stopped with "turn on a light" instead of being sent.
  The model is told what was done and asked to read shape and texture and
  lower its confidence rather than refuse.
- **Desktop.** Drop a photo on the sheet, paste one, pick a file, or use
  the webcam (`Permissions-Policy` now allows the camera for this origin).
  The sheet is a centred card on a wide screen and a bottom sheet on a phone.
- **Nigerian food.** The prompt (`src/lib/mealPrompt.js`) carries about
  eighty anchor servings with calories (one wrap of eba, one ladle of egusi,
  a stick of suya, a 50 cl Coke) so the estimate starts from the right
  place. The same table drives the "Pick" list.

The model call runs in the `analyze-meal` edge function, never from the
browser (the CSP allows only Supabase), with the caller's own session and
the owner check from `jare_owner`. Ollama Cloud's `gemma4:31b-cloud` (the
same model the scripts use; it is multimodal) answers first and NVIDIA
NIM's `meta/llama-3.2-90b-vision-instruct` is the fallback. The photo is
read and dropped; only the reading is stored, with a thumbnail of a few
kilobytes so the list is recognisable. Setup, once:

```bash
supabase functions deploy analyze-meal
supabase secrets set OLLAMA_API_KEY=...            # required
supabase secrets set NVIDIA_API_KEY=...            # optional fallback
# optional: OLLAMA_VISION_MODEL, NVIDIA_VISION_MODEL, ALLOWED_ORIGIN
```

then run `supabase/migrations/042_meals.sql` (the meals table and the
`log_meal` function, which re-sums the calories server-side and is
idempotent on a client id, like QuickLog's). Settings → System shows
whether the function is deployed and whether it has a key. Every figure is
an estimate: the review step is where you say "that was half a plate".

### Diet: tracking, and logging by typing or saying it

Added with the Diet module (`docs/diet-module.md`), which replaces Meals.
Run `supabase/migrations/048_diet.sql`, `049_diet_seed.sql`,
`050_diet_backfill.sql` and `051_diet_pantry.sql` in order, then open
Diet → Settings and enter your targets. Manual and one-tap logging work
from there with no model at all.

Typing or saying a meal ("2 boiled eggs and a plantain", "bought 2 kg
beans for 3,000") goes through the `diet-parse` edge function, which asks
Claude (`claude-haiku-5-5`) to read the note against your own foods,
recipes and saved meals and returns an entry for you to check. It writes
nothing until you tap "Looks right". The key never reaches the browser:

```bash
supabase functions deploy diet-parse
supabase secrets set ANTHROPIC_API_KEY=...         # required
# optional: DIET_PARSE_MODEL (default claude-haiku-5-5), ALLOWED_ORIGIN
```

A photo goes through the `diet-photo` edge function (Phase 3): it is resized
to 1024 px on the phone, stored in the private `meal-photos` bucket (run
`052_diet_photos.sql` first), read by Claude (`claude-sonnet-5-5`) and an
NVIDIA vision model at the same time, merged, and shown for you to check.
A third reading comes later from Ollama on your laptop
(`workers/ollama/README.md`); logging never waits for it.

```bash
supabase functions deploy diet-photo
supabase secrets set ANTHROPIC_API_KEY=...         # already set for diet-parse
supabase secrets set NVIDIA_API_KEY=...            # build.nvidia.com
supabase secrets set DIET_WORKER_TOKEN=...         # long random string; the laptop worker sends it
```

The coach (Phase 4) is the `diet-coach` function, on the same
`ANTHROPIC_API_KEY`: after a meal from a note, a voice note or a photo it
gives a verdict (fits, tight or over) and a one-line reason, and "What
should I eat next?" on the Today screen suggests two or three meals, pantry
food first. Saved and hand-picked meals are judged in code with no call.
Every 14 days, with a new weigh-in, Today proposes a new target from the
latest weight (never under 1,800 kcal) for you to accept or keep.

```bash
supabase functions deploy diet-coach
```

Then run `053_diet_coach.sql`.

Photos older than the retention in Diet settings are deleted weekly by
`.github/workflows/prune-meal-photos.yml` (nothing is deleted while the
setting is empty).

The prompts are in `prompts/`. After editing one, run
`node scripts/build-diet-prompts.mjs` so the copy the functions import
matches (a test fails until you do). The function's own tests run with
`cd supabase/functions/diet-parse && deno test --allow-env`; CI runs them.


### Diet: GitHub jobs (added after Phase 4)

| Workflow | When | Needs |
|---|---|---|
| Deploy Diet Functions | by hand, and on main when the functions change (the learn function too) | `SUPABASE_ACCESS_TOKEN`, `ANTHROPIC_API_KEY`, the NVIDIA key, `SUPABASE_SERVICE_KEY`, optionally `YOUTUBE_API_KEY` or `GEMINI_API_KEY` |
| Diet Check-in | 06:35 Lagos daily | `ANTHROPIC_API_KEY` and/or the Ollama key, the VAPID keys |
| Diet Ollama Estimates | every 20 min, 06:00 to 23:40 Lagos | the Ollama key, the functions deployed |
| Diet Image Test | by hand | any of the three model keys |

Each key is set once, in GitHub; the deploy job copies the function keys into Supabase. See section 12 of `docs/diet-module.md`.

### Learning

More → Learn. Type a topic ("attention in transformers", "Docker
multi-stage builds") and the page gives back:

- **An explanation** written for how you learn: what it is (from something
  concrete), the one idea that makes it click, a small worked example with
  a few lines of code, common traps, one quick check, and what to learn
  next. 300 to 600 words. Claude Haiku (`claude-haiku-5-5`) writes it;
  NVIDIA (Nemotron, thinking off) is the fallback when the Anthropic key is
  missing or refused; if both fail the page says why.
- **4 to 5 video series**, found the first way that is set up:
  1. `YOUTUBE_API_KEY`: the YouTube Data API. Playlists first, then videos
     that are one part of a series, then short single videos. Nothing over
     an hour a part, nothing under 5,000 views, ranked by like rate, one
     pick per channel. Each row shows the channel, how many parts, the
     typical part length and why it was picked.
  2. `GEMINI_API_KEY`: Gemini (`gemini-2.5-flash` unless `GEMINI_MODEL`
     says otherwise) searches Google for well-reviewed series in parts, no part over
     an hour. A model can invent a link, so none is shown unchecked: only
     `youtube.com/watch?v=`, `youtube.com/playlist?list=` and `youtu.be/`
     links are kept, each is asked of YouTube's keyless oEmbed endpoint
     (8 checks at most), and only those YouTube confirms are shown, with
     YouTube's title and channel. The panel says "Found with Gemini search,
     checked on YouTube"; part counts, lengths and the one-line reason are
     Gemini's notes, not measured. Fewer than 2 confirmed and it falls back
     to 3.
  3. Neither: two plain YouTube searches, labelled as searches.

  The explanation never carries a link; it is refused if it contains one.

Every topic is kept for 30 days (`learning_topics`, migration
`059_learning.sql`): the Recent list opens it again without a call, and
asking again inside 30 days costs no quota. "Write it again" on a saved
topic asks afresh. Before 059 is run the page still works, without the
Recent list or the cache. `060_learning_gemini.sql` lets a row say its
videos came from Gemini; before it runs, such a row is saved as `search`
with the same panel.

**Until you add a Gemini or YouTube key, there are no picks**: the Watch
panel shows two plain YouTube searches ("<topic> part 1", and playlists for
the topic), labelled as searches, not recommendations. To switch picks on,
once:

1. Google AI Studio (aistudio.google.com) → Get API key → Create API key.
   (The free tier is limited by requests a minute and a day; one new topic
   is one Gemini call, and the 30-day cache keeps repeats free.)
2. In GitHub: Settings → Secrets and variables → Actions → New repository
   secret, name `GEMINI_API_KEY`, paste the key.
3. Actions → Deploy Diet Functions → Run workflow. It deploys the `learn`
   function and copies `GEMINI_API_KEY` (and the model keys) into the
   Supabase function secrets. Optional: a repository variable
   `GEMINI_MODEL` changes the model without a code change.

The simpler, richer alternative: the AI Studio key lives in a Google Cloud
project. In the Google Cloud Console (console.cloud.google.com), open that
project → APIs & Services → Library → "YouTube Data API v3" → Enable. The
same key then also works as `YOUTUBE_API_KEY`, if it is unrestricted or
restricted to both the Generative Language API and YouTube Data API v3
(APIs & Services → Credentials → the key → API restrictions). Add it as a
second GitHub secret named `YOUTUBE_API_KEY` and run the deploy again: the
YouTube Data API path wins when both are set, and gives the verified
ranking (real lengths, views and like rates). Free quota: 10,000 units a
day; one new topic uses about 310.

Claude reads `ANTHROPIC_API_KEY`, the same GitHub secret the Diet jobs
use: when it expires, replace it there and run the deploy again; until
then NVIDIA writes the explanation. The NVIDIA key is already a GitHub
secret (`NVIDIA_KEY`, read as `secrets.NVIDIA_KEY || secrets.NVIDIA_API_KEY`
by every workflow that uses it) and the same deploy copies it into
Supabase as `NVIDIA_API_KEY`; nothing to add. `059_learning.sql` and
`060_learning_gemini.sql` are applied the usual way: by
`migrate.yml` on merge once you have opted in, otherwise pasted into the
Supabase SQL Editor (see "Migrations and the deploy gap"). 058 is
reserved for another branch; 059 does not depend on it.

The logic is in `src/lib/learn/` (Vitest); the function is
`supabase/functions/learn` (`cd supabase/functions/learn && deno test --allow-env`;
CI runs it). Optional function secrets: `LEARN_CLAUDE_MODEL`,
`LEARN_NVIDIA_MODEL` and `GEMINI_MODEL` to change a model without a code
change. A GET on the function reports which keys are set (`anthropic`,
`nvidia`, `youtube`, `gemini`).

## How bank alerts become transactions

```
Gmail  ──▶  Claude scheduled task ("Daily spending audit", 08:00 UTC)
              │  one call per alert, through a read-write Supabase connector
              ▼
        ingest_alert_transaction(...)   ──▶   transactions (+ wallet balance)
              │
              └──▶  record_sync_run('claude-audit', ...)  ──▶  Settings → System
```

Every morning the owner's Claude scheduled task searches yesterday's mail
from the six bank senders (GTBank, OPay, Stanbic, PalmPay, Zenith, PiggyVest, migration 041) through Claude's own Gmail connection, reads
each alert, and calls `ingest_alert_transaction` once per alert with the
slug, the Gmail message id, direction, amount, date, time, description,
payee, category, stated balance, an excerpt and a confidence. It then calls
`record_sync_run`, which is what Settings → System and the morning push
read. There is no Google token to keep alive, which is why the token-based
sync below was retired on 23 Sep 2026.

The function (`032_alert_ingest.sql`, hardened in `034_close_out.sql`) is
where every rule lives, so a prompt cannot skip one:

- the owner is pinned (`jare_owner`, 035), the wallet must exist by slug,
  the direction and amount are checked, and bad input comes back as
  `{"inserted": false, "reason": "refused", ...}` rather than an error;
- the id is `CLA-<gmail message id>`, unique per source, so a re-run inserts
  nothing; an alert the old sync already imported is refused by its natural
  key (same wallet, day, direction, amount, payee);
- free text is normalised and capped; a category the app does not know, an
  amount above ₦5m and a date more than a day ahead all land in the review
  queue at LOW confidence; the owner's category rules (Settings) are applied
  in priority order;
- a QuickLog entry for the same movement (same wallet, direction and
  amount, within a day) is matched and stamped with the alert instead of a
  second row being inserted (039); when both name a payee they must share
  a word, so an airtime log never swallows an unrelated POS alert (046);
- a transfer category (`Transfer Out`, `Transfer In`, `Savings Transfer`)
  holds only when the payee -- or the description, if no payee was read --
  carries one of the owner's own names (`jare_owner.own_names`, 036), or
  when one of the owner's own category rules chose it. A payment to anyone
  else is filed as `Uncategorized` at LOW confidence with an explanation,
  because the app leaves transfer categories out of spending and a friend
  or a checkout is not a transfer, whatever the bank calls it;
- a wallet balance follows the alert's stated balance forward only, and
  never from a future-dated alert; an alert that states no balance moves the
  wallet by its amount instead, until the next stated one.

Rows the task was sure about (HIGH) are reviewed on arrival; LOW ones wait in
the review queue on Transactions, exactly as before.

**The connector.** The standard Supabase connector in Claude cannot write:
its `execute_sql` runs as `supabase_read_only_user` inside a read-only
transaction and answers `permission denied for function`. The task uses a
second, custom connector on
`https://mcp.supabase.com/mcp?project_ref=<project ref>&features=database`
(no `read_only`), whose `execute_sql` runs as `postgres`. The functions are
granted to `postgres` and `service_role` only, so the browser's anon key
still cannot call them. `033_claude_audit_channel.sql` is an unused
fallback for sending a day as one `apply_migration` batch.

**The retired token sync.** Until 23 Sep 2026 a GitHub Actions script read
the mailbox with a Google refresh token and parsed each alert itself
(`src/lib/parsers/` and the email fixtures under `tests/` are what remain
of it, kept as a record of each bank's mail format). The Claude task holds
its own Gmail and Calendar connections, so no Google token exists anywhere
in this stack any more; the `GOOGLE_*` repository secrets can be deleted.
The overnight day draft (the "Today's shape" card on Daily HQ) was retired
with the same token on 26 Sep 2026 and `012_day_brief.sql` stays for its
old rows.

### Deduplication

Two guards keep the ledger clean:

1. A unique index on `(source, transaction_id)`. The task's id is
   `CLA-<gmail message id>`, so the same alert read twice inserts nothing.
2. The natural key: an alert whose wallet, day, direction, amount and payee
   match a non-voided row from the retired sync (`SYN-` ids) is refused as
   already imported, so the two eras never double up.

### Refunds and the month in review

A reversed charge comes back as a credit for the same amount on the same
wallet. Every surface pairs such a credit with its charge (same wallet,
equal amount, within 14 days, and either the narration says refund/reversal
or the two share a payee word; `src/lib/refunds.js`) and leaves both out of
the month's spending and income. The Routine files refunds as `Cash
Received`, so the matcher decides by what a row did, not its category: an
own-wallet move (a debit and a credit of the same amount on two of your
wallets, a day apart) is never a refund, nor is a move into savings or the
evening cash check's surplus. The "Month in review" card on Budget states
the viewed month against the one before it in computed sentences (spent,
income and what stayed, the biggest line, the category that moved most,
envelopes over budget, savings, refunds netted); on the current month it
shows last month's for the first week.

### One money truth

"Safe to spend", "spent this month", "income this month" and "net worth"
are worked out once, in `src/lib/position.js` (`monthPosition`), and Daily
HQ, Budget, the week review and Ask (through `askContext` in
`src/lib/nlQuery.js`, which the ask-question function imports) all show
what it returns. `tests/moneyTruth.parity.test.js` holds them to it.

- Rows: the month and the 14 days before it, refunds netted, own-wallet
  moves paired (`pairOwnMoves` in `src/lib/summary.js`, the forecast's own
  pairing).
- Income: credits on bank, mobile and cash wallets, plus a salary or any
  other credit the Routine files as `Cash Received` on a bank or mobile
  wallet when no own-wallet debit pairs with it. A paired move is neither
  income nor spending.
- Safe to spend: the liquid balance, minus what is still to save on this
  period's savings goals (daily, weekly and monthly; a generated child goal
  is not counted beside its parent), held to what the month's budget has
  left. Tap the figure on Daily HQ or Budget for the working.
- Net worth: every active wallet. Net position, under it on Budget: net
  worth less what you owe, plus what you are owed and what you have paid
  into an ajo or esusu round (those contributions are savings you still
  own). Since 057 the daily snapshot stores both; `total_balance` keeps its
  meaning. The manual fallback `scripts/snapshot-net-worth.mjs` writes
  `total_balance` only.

### Year in review

From 20 December to 31 January, Daily HQ shows the year from 1 January
(in January, the year just ended, whole); Budget has it for the current
year at any time, closed until tapped. Every month is read through
`monthPosition`, so the year's spending and income are the sum of what each
month's page says (`src/lib/yearRecap.js`, held to that by
`tests/yearRecap.test.js`): own-wallet moves and refunds left out, a salary
filed as `Cash Received` counted as income. It lists every month to date,
with "No data" where the ledger has no rows rather than ₦0, the top
categories with their share, the biggest single expense, the dearest and
the calmest full month (a month the ledger starts partway through is not
counted as calm), and the average a day. Last, as a joke: what the year's
spending would be as a share of a ₦40,000,000 two-bedroom flat in Lagos,
one round guess in `FLAT_PRICE_ROUGH`, not a price anyone quoted.

On 20 December at 06:41 Lagos, `year-recap.yml` stores a few sentences
about the year in `year_recaps` (058) and sends one push. The sentences are
grounded like the weekly recap's: facts with fixed numbers, phrased by a
model through `scripts/llm.mjs`, every sentence checked by
`src/lib/recapReview.js`. If no model answers, the computed sentences are
stored instead and the run still passes. Run it by hand from Actions with
`dry_run` to see it without storing or sending anything.

## When something stops working

### Migrations and the deploy gap

Cloudflare deploys the frontend the moment a commit lands on `main`. A
migration used to be pasted into the SQL editor by hand afterwards, so
there was always a window where the app expected something the database
did not have yet, and nothing recorded which files the live database had:
046 and 047 change only functions, and went unapplied for weeks with no
sign in the app.

Three pieces close that:

- **The ledger.** `056_migration_ledger.sql` adds `jare_migrations`, one row
  per repository file the database has, with the sha256 of the file's text.
  The browser cannot read the table; it calls `jare_schema_version()`, which
  answers the list of filenames.
- **The app.** `src/lib/schema.js` compares that list with the files the
  build was made from (`src/lib/migrationFiles.js`, regenerated with
  `npm run migrations:list`; CI fails when it is stale) and the banner,
  Settings → System and the status rail say **"Database behind:
  057_net_position"**, whatever the file changes. It still probes the
  migration-added columns, drops missing ones from its queries rather than
  dying, and before 056 (or before the baseline below) that column check is
  the whole answer. Adding a migration-gated column to a shared select list
  still means adding it to `GATED_COLUMNS` in the same change.
- **The workflow.** `migrate.yml` runs on a push to `main` that touches
  `supabase/migrations/`, and by hand. It needs the database tests to pass
  (`db-test.yml`, the same job CI runs), takes a backup with the weekly
  backup's script, then runs `scripts/migrate.mjs`: pending files in
  filename order, one transaction each, stopping at the first failure. A
  failure leaves the failing file with nothing behind, keeps the files
  before it, records the run under Settings → System ("Database
  migrations") and opens one `sync-failure` issue.

**It does nothing until the owner opts in.** Without the `DATABASE_URL`
secret the workflow prints one line and succeeds. The one-time steps:

1. **Make this repository private** (Settings → General → Danger Zone →
   Change visibility). The secret below can change the whole database, and
   Actions logs on a public repository are world-readable.
2. **Set up the weekly backup** if it is not already (see Backups). A real
   migration run refuses to start without one.
3. **Add the `DATABASE_URL` secret** (Settings → Secrets and variables →
   Actions → New repository secret): Supabase → **Connect** → **Session
   pooler** URI, with the database password filled in. It looks like
   `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
   Not the "Direct connection" (`db.<ref>.supabase.co`): it is IPv6-only and
   GitHub's runners cannot reach it. Not the transaction pooler (port 6543).
4. **Run it once as a dry run**: Actions → **Migrate Database** → Run
   workflow, leave `dry_run` ticked and `baseline` empty. The log should end
   with "refused: the ledger is empty" and a status of "The ledger
   (jare_migrations) is not installed yet": that proves the connection and
   that nothing would run blindly.
5. **Baseline.** Every file 001–055 is already applied to the live database
   (brought up to date by hand, 052's function under the name
   `052b_diet_replace_items`), so mark them applied without running them.
   Run the workflow with `baseline` set to `all-through-055`, first with
   `dry_run` ticked (the log says "would install the ledger first by running
   056_migration_ledger.sql" and "would mark 55 file(s)"), then again with
   `dry_run` unticked. That installs the ledger by running 056, records
   001–055 as `baseline`, then applies anything later. The same from a
   laptop, with the session pooler URI in the environment:

   ```bash
   DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres' \
     node scripts/migrate.mjs --baseline all-through-055 --dry-run
   DATABASE_URL='...' node scripts/migrate.mjs --baseline all-through-055 --apply
   ```

6. Settings → System → Database should read **Up to date**, without the
   "checked by columns only" note. From then on 056 and every later file
   apply on merge.

Rules worth knowing:

- `--status` (the default) lists pending files, rows the ledger has that
  the repository does not, and **checksum drift**: an applied file edited
  since. A drifted file is reported, never re-run; a change to an applied
  migration belongs in a new file.
- `--apply` refuses an empty ledger (it would re-run every file), and never
  runs a file numbered at or below the highest baselined one. Such a file
  is "held" and the run fails, because it usually means the baseline missed
  something. Check the database; then either baseline it
  (`--baseline 046`) or, only if it really is missing and safe to run,
  name it with the workflow's `force` input (`--force 046_x.sql`).
- `--dry-run` changes nothing in the database, and in the workflow the
  backup step runs as a dry run too.
- Nothing prints the connection string, the password or a row of data:
  filenames, counts and Postgres's error message only.
- A file pasted into the SQL editor is not in the ledger unless it is 056
  itself. Paste one only in an emergency, then baseline it by number so
  the next run does not try it again.

Restore from a backup has never been tested (see Backups). The workflow
takes a fresh one before every real run, so the first one is at least not
made without a copy.

### A scheduled job cannot work out whose rows to write

`OWNER_USER_ID` is optional while the project has one account: the Actions
scripts look it up (`scripts/lib/ownerId.mjs`) and the database pins it
(`jare_owner`, migration 035), so a second account -- a test login, a stray
sign-up -- no longer stops the bank-alert task. If a script still refuses to
guess, set the `OWNER_USER_ID` repository secret to the owner's id
(`select id, email from auth.users;`). Turn sign-ups off in Supabase Auth
(Providers → Email) so nobody else gets an account in the first place.

Two Supabase projects with the same name are the other way this goes wrong:
the app, the Actions secrets, the Claude connector and the SQL editor must
all point at the same project ref. The Migrations page only lists migrations
applied through the CLI or MCP; anything pasted into the SQL editor never
appears there even when it worked, so check the banner in the app (or
`node scripts/migrate.mjs --status`), not that page.

### The app shows an old build after a deploy

`public/sw.js` serves navigations network-first, so a normal load picks up
the new build; hashed assets under `/assets/` are cache-first because their
names change with every build. If something still looks stale, reload once
more (the worker updates in the background and takes over on the next
load), or in DevTools → Application → Service Workers → Unregister. Bump
`VERSION` in `public/sw.js` to purge every cache on the next activate.

### Forgot your password?

"Forgot password?" on the sign-in page emails a reset link. The link opens
`/reset-password` on this app, signs you in with a one-time recovery
session, and asks for a new password twice. The reply to the request is
the same whether or not the address has an account, on purpose.

Two things must be true for the link to work, both set once in the
Supabase dashboard under Authentication → URL Configuration:

- **Site URL** is the deployed address (the `pages.dev` domain or your own).
- **Redirect URLs** include `https://<your domain>/reset-password` and, for
  local development, `http://localhost:5173/reset-password`.

A link that lands on the dashboard's default page instead of the app means
the redirect URL is not on that list. The email itself comes from the
project's default "Reset Password" template, which needs no change.

### Bank alerts stopped arriving

Three places say so: Settings → System ("Bank alerts (Claude audit)" turns
orange after 30 hours or red on a failed run), the Needs Attention card on
Daily HQ, and the morning push, which leads with any failing or stale job.

In order:

1. claude.ai → Routines → "Daily spending audit": is it enabled, and did the
   last run finish? Its output ends with `N recorded / M already there / K
   skipped`.
2. Its connectors: Gmail authorised, and the custom read-write Supabase
   connector attached with `execute_sql` allowed. An output full of
   `permission denied for function` means it wrote through the standard
   read-only connector instead.
3. Run it by hand from the same page. Re-runs are safe: the function refuses
   a duplicate by Gmail message id. To cover missed days, add a note to the
   run asking for those dates as well.
4. `select * from sync_runs where job = 'claude-audit' order by finished_at
   desc limit 5;` shows what each run recorded; a `refused` in the summary
   names the alert and why.

### A transfer to your own account is waiting in review as Uncategorized

The ingest function accepts a transfer category only when the alert's payee
(or its description) carries one of your own names. Those names are in
`jare_owner.own_names`, seeded by migration 036 from the "Dear …," line
OPay prints on every alert. Two ways to teach it:

- add a name or a short form the banks use for you, for example the
  `ZBN-ADEJARE` GTBank prints for a Zenith transfer:
  `update jare_owner set own_names = own_names || '{ZBN-ADEJARE}';`
  (matching ignores case, spacing and punctuation);
- or add a category rule (recipient contains `PIGGYVEST` → Savings
  Transfer): your own rule outranks the check.

Then pick the right category on the waiting row; nothing is re-filed on its
own. The other direction never needs teaching: a transfer to a friend or a
checkout stays spending.

Rules are made where the decision is: open a waiting row, pick the category,
and tick **Always file <payee> as …** before saving. That writes the rule
(also listed under Settings → Category Rules) and files every other row from
that payee still waiting in review, each marked with the rule that did it.
The next alert from them is filed on arrival.

## What runs on its own

| Job | When (UTC) | Needs | Records as |
|---|---|---|---|
| Bank-alert audit (Claude Routine) | 08:00 daily | Gmail + read-write Supabase connectors | `claude-audit` |
| Repo verification (`verify-repo.yml`) | 21:30 daily | `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` | `verify-repo` |
| Net-worth snapshot (pg_cron in the database, migration 037) | 10:00 daily, dated yesterday | nothing outside Postgres | `snapshot-net-worth` |
| Balance reconciliation (pg_cron, migration 040) | 10:30 daily | nothing outside Postgres | `reconcile` |
| Morning reminder (`remind.yml`) | 08:20 daily | same, plus `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` once a phone has subscribed | `remind` |
| Weekly recap (`weekly-recap.yml`) | Monday 09:17 | same, plus `OLLAMA_KEY` or `NVIDIA_KEY` | `weekly-recap` |
| Year in review (`year-recap.yml`) | 20 December, 05:41 | same, plus an LLM key (optional: without one it stores computed sentences) and the VAPID keys for the push | `year-recap` |
| Month plan (`plan-month.yml`) | 1st to 7th, 05:17, until the month has drafts | same, plus an LLM key, and an active monthly coding goal on /goals | `plan-month` |
| Weekly backup (`backup.yml`) | Sunday 03:41 | same, plus the `BACKUP_REPO` variable and `BACKUP_REPO_TOKEN` secret (see Backups) | `backup` |
| Diet check-in (`diet-checkin.yml`) | 05:35 daily | same, plus an LLM key and the VAPID keys | `diet-checkin` |
| Meal photo pruning (`prune-meal-photos.yml`) | Wednesday 02:47 | same | `prune-meal-photos` |
| Database migrations (`migrate.yml`) | on a push to `main` touching `supabase/migrations/`, and by hand | `DATABASE_URL` (opt-in, see "Migrations and the deploy gap"), plus the backup's settings | `migrate` |
| Keep schedules alive (`keepalive.yml`) | 1st and 15th, 04:23 | `actions: write` (automatic) | — |

The keep-alive row exists because GitHub switches off every scheduled workflow in
a public repository after 60 days without a commit, silently
(`tests/keepalive.test.js` fails when a scheduled workflow is missing from
its list). Making the
repository private removes that rule and also stops the Actions logs, which
print balances and bill names, from being world-readable; the keep-alive is
then harmless. GitHub also starts a public repository's scheduled runs
late, by five to nine hours in the last week of September 2026. The other
jobs tolerate that; the net-worth snapshot did not (its row is dated
"yesterday" from the moment it runs), so it runs inside the database on
pg_cron at 10:00 UTC exactly. `snapshot-net-worth.yml` keeps its manual
trigger as a fallback and writes the same row. To see the job or its last
runs: `select * from cron.job;` and
`select * from cron.job_run_details order by start_time desc limit 5;`.
The reconciliation (040) checks, per wallet, that the balance the latest
bank alert stated plus every manual entry typed since equals the wallet's
balance, and that consecutive alerts in the last 30 days chain (each
stated balance is the previous one moved by every row in between, alerts
that state no balance and manual entries included, migration 047); a
drift or a missed alert makes the job fail with the wallet and the first
five days in its summary, which is where to look in the mailbox, and a
wallet whose alerts never state a balance (PiggyVest) is named as
unverifiable rather than passed over. The morning reminder also
names yesterday's debits that look wrong: one far above the usual (three
times the median debit of the last three months, never under ₦10,000) or
the same amount to the same payee twice in a day (`src/lib/anomalies.js`). Each Actions job records its run in `sync_runs`, opens or
reopens one `sync-failure` issue when it fails, and the morning reminder
repeats any failing or stale job at the top of its digest. Until a phone
has subscribed to that reminder it reaches nobody, so the Needs Attention
card on Daily HQ lists every failing or overdue job as well.

## Environment

See `.env.example`. In short: `VITE_`-prefixed variables are compiled into the
browser bundle and are public by design; everything else belongs in GitHub
Actions secrets and is never bundled.

Model IDs and endpoints are configurable so a renamed model needs a
repository *variable* change (Settings → Secrets and variables → Actions →
Variables; a secret of the same name is ignored) rather than a code change. Verify them with:

```bash
OLLAMA_API_KEY=... NVIDIA_API_KEY=... node scripts/test-llm.mjs
```

## Tests

`npm test` runs every file under `tests/`: one per module in `src/lib`
(money maths, dates, health, reminders, export, backup, the planners), the
parsers against the email fixtures, and the scripts' shared helpers. Every
module in `src/lib` must also load under plain Node, which CI checks.

The bank-alert rules live in `ingest_alert_transaction` (SQL), and
`npm run test:db` executes them: `scripts/db-test.mjs` applies every file in
`supabase/migrations/` to a real Postgres in the fresh-project order above,
with the Supabase pieces stubbed (`tests/sql/supabase-stubs.sql`: the
`auth` schema, the API roles and their default grants, the realtime
publication, the migrations ledger; `tests/sql/pg_cron-stub/`: a `pg_cron`
that records schedules and runs nothing), then calls the functions the way
the Routine and the app do and checks what they answer and write: dedupe
by Gmail id, balance follow, the own-name and category-rule filing, the
manual-entry match, debt linking, discovered accounts, `record_sync_run`,
`reconcile_balances` (in the words `src/lib/health.js` parses),
`snapshot_net_worth`, the grants, and row level security for a second
account. Then it drives `scripts/migrate.mjs` against two more scratch
databases: one applied by hand through 055 (the refusal on an empty
ledger, `--baseline all-through-055`, apply of only the later files, a
held file, checksum drift, a failing file rolled back alone, CLI output
without the password) and one built from empty with `--fresh`. The
migrator's rules themselves are unit-tested in `tests/migrations.test.js`.
CI runs it on every pull request (`db-test.yml`), and `migrate.yml` runs
the same job before it touches the live database. Locally it needs a Postgres 16
you may create and drop a database on, never the live project:

```bash
sudo cp tests/sql/pg_cron-stub/* "$(pg_config --sharedir)/extension/"
PGHOST=localhost PGUSER=postgres npm run test:db
```

A new migration is covered the moment it is in the directory (run
`npm run migrations:list` so the app knows about it too); a new rule
in a function deserves a check in the script beside it. The highest-value
contribution is still a real bank email, **redacted**, added to
`tests/fixtures/emails/` as the record of that bank's format: Zenith,
Stanbic, PalmPay and PiggyVest have none yet. See the README
in that directory.
