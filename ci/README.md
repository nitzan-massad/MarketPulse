# CI/CD — data refresh & deploy

This folder holds the code the automated pipeline runs. **The pipeline lives entirely
in this repo** — there is no separate system to log into or "upload" to. Editing the
code here and pushing to `main` **is** the deploy: the next scheduled or manual run
uses whatever is on `main`.

## How it runs

`.github/workflows/site.yml` (the workflow YAML **must** live in `.github/workflows/`
— GitHub requirement — but all the logic it calls lives here in `ci/`):

- **Trigger:** every 4h on the hour (UTC), started by the Cloudflare Worker (`worker/index.js` `scheduled`, `GH_TOKEN`), because GitHub's own `cron` delivered ~3 of 8 runs a day; every second run passes `skip_post` so the AI post runs 3 times a day (~2,060 of the 10,000 free neurons each). There is no GitHub `schedule`: if the Worker's `GH_TOKEN` expires, refreshes stop until it is renewed. Also the "Run workflow" button (`workflow_dispatch`), and every push to `main`.
- **FlareSolverr** service starts (solves Cloudflare from the runner's IP). Every upstream fetch
  goes through `ci/src-fetch.mjs`: plain fetch first, FlareSolverr only on a challenge/403/unusable
  body, fail-fast on a firewall block, per-endpoint breakers (see *Gates* → *The fetch layer*). Hosts, paths and payload key names come from the
  `SRC_BASE` / `SRC_MAP` Actions secrets via `ci/source.mjs` (`srcUrl(kind)`, `src(name)`); unset
  (tests, local runs) they fall back to neutral `provider.example` defaults.
- **Per-ticker calls (since 2026-12-15): `ci/upstream.mjs`.** Upstream retired its static per-ticker
  payload files (they answer "not found") and now serves page data from framework server functions:
  `GET <SRC_MAP forecast|analysis>?payload=<input>`, sent with `x-tsr-serverFn: true` and a referer on
  the stock page (`forecastPage`/`analysisPage`); without them the answer is "Forbidden". FlareSolverr
  cannot send headers, so plain fetch is retried (`plainTries: 3`) and FlareSolverr gets one try at
  most (it wins only on an edge-cache hit). Upstream rate-limits with HTTP 429 for minutes: calls are
  paced (`UPSTREAM_GAP_MS`, default 2.5s per process; `track-requests.yml` runs its two scrapers side by
  side at 5s each; `site.yml` runs them one after the other at the default), and a 429 skips FlareSolverr, pauses every call for `UPSTREAM_COOLDOWN_MS` (60s), then
  retries once; after 2 tickers in a row are still limited, the rest of the run skips upstream (rows carry). The answer is in the
  framework's serializer format; `getPayload(kind, t)` decodes it and maps it back to the OLD payload
  shapes, so `forecastsFromPayload` / `rowFromOutlook` / `forecastFields` are unchanged. The AI Outlook
  comes from the analysis call now (the forecast call carries ratings only). That call has no
  best-analyst block, so enrich no longer fills a blank best-basis `pt`/`con`/`b`/`h`/`s` (D1). A renamed ticker
  (KPTI -> KPTIQ) is followed once; `isNotFound` = not covered upstream (carried, never retried).
  A symbol change upstream does not redirect goes in `CHANGES` in `ci/rename-tickers.mjs`.
  **The function ids in SRC_MAP change when upstream redeploys** — every ticker then fails and the health
  gate trips; refresh the two ids from the site's JS bundle (`handler(x("<64-hex id>"))` in the
  forecast / AI-outlook route chunks). The Upside / Risks points come from the analysis call's
  `page.positives` / `negatives`, mapped to the old `stocks_extra` keyPoints for `scrape-bullbear.mjs`.
- **`ci/refresh-data-ci.mjs`** pulls the three sorted screener calls (`srcUrl("screener")`), then backfills kept
  tickers that fell out of them from the full-universe screener call (`srcUrl("universe")`), else the
  per-ticker analysis call (`getPayload("analysis")`; else carries the last row), then enriches the AI
  trio from the same analysis call — all under one 12-min step deadline. Last, `ci/prices.mjs`
  writes `px`/`chg`/`mc` on every row from CNBC (~7 calls, the Worker's own parser; delayed quotes count),
  Finnhub for at most 20 rows CNBC lacks, else (or when the quote is over 5 days old) the row carries, and computes `up` from `pt` and `px`. A market cap that jumps
  over 1.5x needs Finnhub's agreement, else the saved one follows the price.
  The provider's price fields are never read. >30% of rows carried trips the health gate. Then
  `ci/profiles.mjs` writes name, legal name and sector (see *Company profile*). Writes `src/data/stocks.json`,
  `src/data/seen.json`, `src/data/meta.json` (skipped on plain pushes; a blocked fetch fails the
  step but not the run — the site still deploys the last data). Details: *Pinned & sticky tickers*.
- Backfills (forecasts, bulls/bears, P/E), reviews feed, sectors, Fear & Greed, earnings, the post
  and themes: all `continue-on-error`, each with its own `timeout-minutes`.
- **THE DATA GATE** (`npm run check:data`: the data-reading checks plus `tsc`) vets the snapshot this run produced, including the
  **data-loss gate** against the previous commit; red blocks the commit and the deploy. See *Gates*.
- **Commit step** stages the refreshed data and commits `chore: refresh data snapshot [skip ci]`.
- **Build** (`npm run build`) with the Finnhub/TwelveData/FMP keys from repo secrets, then deploy to
  Firebase Hosting. GitHub Pages serves only the `redirect/` stub, deployed by `redirect.yml` when it changes.
- **Health gate** (last): red when a source degraded, after the data shipped. See *Gates*.
- **`ci/generate-posts.mjs`** turns the fresh snapshot into one social post for the in-app feed.
  `loadWindow()` (in `generate-posts.mjs`, **not** in `hooks.mjs`) reads the last `POST_WINDOW`
  snapshots out of git history — `git log -30 --format=%H -- src/data/stocks.json`, then
  `git show <sha>:src/data/stocks.json` for each — and appends the working copy as the current
  one. `ci/hooks.mjs` runs **no git at all**: it is handed that array of snapshots, oldest first,
  and emits scored, structured hooks (no LLM — the same window always gives the same hooks).

  **De-tickering.** Immediately after `detectHooks`, `ci/hooks.mjs`'s `deTickerHooks(hooks,
  currentRows)` runs as its own pass, before the prompt builder or the scorer ever see a hook.
  A published post once read "IRD soared 151.7% to $13.14." — a ticker, which is banned — and
  the root cause was upstream of the writer entirely: the `list` hook's own `facts` handed the
  model a ticker to quote back verbatim (`members: "IRD (151.7% to $13.14), …"`, `leader:
  "IRD"`). `deTickerHooks` scans every STRING fact on every hook for a known ticker token (the
  window's own `t` -> `n` map) and substitutes the company's short name — general on purpose,
  so a future fact carrying a ticker is caught the same way, not just `members`/`leader`. Long
  company names get sensibly shortened for a facts string that already names several companies
  at once (`shortCompanyName` strips legal-entity suffixes — "Inc.", "Corp.", "Ltd.", "LLC",
  "PLC" — never brand-identity words like "Holdings"). This is the root-cause fix; the ticker
  penalty in `ci/post-score.mjs` (see below) is the backstop for a model that names one anyway.

  Then the provider in `ci/provider.mjs` writes `POST_CANDIDATES` variations; `ci/post-score.mjs`
  picks the best one deterministically and writes it to `src/data/posts.json` (rolling, newest
  first, `POSTS_KEEP` max). `continue-on-error` like the other scrapes. Publishing nothing is a
  valid outcome — a skipped run beats a bad post.

  **Fact keys are HUMANISED before they ever reach the prompt.** `buildPrompt()` in
  `ci/generate-posts.mjs` used to render `hook.facts` as literal `- key: value` lines, and a
  published post once read "Alphabet Inc. <raw score key>: 10, unchanged for 30 snapshots." because
  the model copied the raw JS field name back verbatim. `FACT_LABELS`/`humanizeFactKey()` map
  every key any of the seven hook kinds emits to a plain-English label (`pulseScoreFrom` ->
  "Pulse Score before", `windowLow` -> "Lowest in the window", …) — deliberately at the prompt
  boundary, not in `ci/hooks.mjs` itself, since `supportLine`-era consumers and `ci/test-hooks.mjs`
  depend on the current field names.

  **The company name is not required in the statement any more, and the model is told so.**
  The composed card (below) already prints the company name large above the statement — a
  candidate repeating it too ("Astera Labs, Inc." on the card, "Astera Labs upside halved…" as
  the statement) is a published redundancy, not a stylistic quirk. The system prompt in
  `buildPrompt()` now says the name is already on the card and must not be repeated, and
  `ci/post-score.mjs`'s old +10 "names the company" / -20 "does not name it" pair is gone —
  naming the company is now scored neutrally either way. A TICKER is still a hard, decisive
  rejection regardless (see below); removing the naming requirement never means removing the
  requirement for concrete numbers, which is what actually keeps a nameless-AND-contextless
  candidate from scoring well (the no-digits penalty alone, -35, is sized to beat the length
  band's own best-case bonus on its own).

  **The ticker penalty is decisive.** `TICKER_PENALTY` (100) in `ci/post-score.mjs` is sized
  the same way `FABRICATION_PENALTY` is: a candidate naming a ticker instead of the company
  must land below `MIN_PUBLISHABLE` regardless of what else it earns (digits, length band,
  even a correct name mention elsewhere in the same sentence) — it used to be a plain -20
  nudge, which is exactly how "IRD soared 151.7%…" cleared the floor at 56 in the first place.

  **A misdescribed movement verb is rejected just as hard, even with real numbers.** The same
  published line was wrong twice over: "soared" claimed a PRICE move, but 151.7% was analyst
  upside-to-target, not a thing that had happened to the stock. The system prompt now bans
  soared/plunged/rocketed/crashed/jumped/surged/spiked/tanked (and close synonyms) whenever the
  number they touch is a target/score/forecast/rating rather than a realized price change, and
  `ci/post-score.mjs`'s `misdescribedMovementVerbs()` backs it with the same
  `MISDESCRIBED_MOVEMENT_PENALTY` (100) treatment `TICKER_PENALTY` gets — decisive, but a lesser
  sin than an outright fabricated number. Bold framing of a true fact is the goal; a verb that
  misdescribes what the number MEANS is not, and the fabrication verifier alone cannot catch it
  (it only checks that numbers are real, not what a verb claims about them). `catapulted` and an
  unqualified `overnight` claim get the same decisive treatment now too — both reached a live
  post before they were added (see below).

  **A Pulse Score change alone is not a post — `trend` and `churn` are deleted, and `movement`
  no longer fires on one.** The Pulse Score is a 1-10 quant rating; a post whose entire
  story is that rating moving is weak content on its own, and it also invited misleading copy —
  a live post read "Pulse Score catapulted from 7 to 10 overnight" for a hook whose real window
  was 6.3 days. `trend` (net Pulse Score drift across the window) and `churn` (how many distinct
  scores it showed) had no other story to tell, so both are gone from `ci/hooks.mjs` outright —
  not damped, deleted, tests and all. `movement` survives, but its firing condition dropped the
  `|Math.abs(dSs) >= 2|` branch: only a real upside change or a consensus flip trips it now, and
  a Pulse Score delta is written into its `facts` LAST, only when it actually changed, never
  restated when unchanged. `steady` (held a top score for the whole window) survives on purpose
  even though it is also Pulse-Score-only content: it is not about a *change* (it fires on the
  absence of one), and "this name has not wavered all week" reads as a different, more
  interesting claim than "the number moved". `contrarian` (Pulse Score vs. AI Score) is
  unaffected either way — that hook is a disagreement between two models, not a change in one.

  **The window is why the checkout is not shallow.** Three of the seven hook kinds — `record`,
  `steady`, `newcomer` — refuse to fire below `MIN_WINDOW` (10) snapshots, because a "30-run
  high" off four readings is not a fact. A default `actions/checkout@v4` clones at
  `fetch-depth: 1`, so `git log` returns exactly ONE sha and exits 0: the window collapses to 2
  and those three kinds go silently dead in the only environment that runs them. `site.yml`
  therefore pins `fetch-depth: 0`, and `loadWindow()` prints a WARNING naming the count when the
  window comes back under `MIN_WINDOW`. **Do not make the checkout shallow.**

  **The displayed company name strips legal-entity and share-class cruft.** A composed card
  once printed "Applied Materials, Inc." and, on another run, "Alphabet Inc. Class A" — the
  full legal name straight out of `src/data/stocks.json`. `ci/hooks.mjs`'s
  `displayCompanyName()` strips `", Inc."`, `Corp`/`Corporation`, `Co.`/`Company`, `Ltd`/
  `Limited`, `plc`, `N.V.`/`S.A.`/`AG`, `Holdings`/`Group`, `Class A`/`B`/`C`, and `& Co.`/`and
  Company` — ONLY from the end of the name, looped so a chained tail fully resolves ("Rani
  Therapeutics Holdings, Inc. Class A" -> "Rani Therapeutics"), and never returns an empty
  string. It is a SEPARATE, more aggressive function than `shortCompanyName()` (used by
  de-tickering, above): that one deliberately keeps "Holdings"/"Group" because they can be
  load-bearing brand identity inside a `list` post's `members` string; this one is for the one
  line a human actually sees — the big name on the composed image and the name given to the
  writer model in the prompt — where a punchier name is exactly what is wanted. The underlying
  `name` field on the post record, and everything in `ci/hooks.mjs`'s hook facts, is untouched;
  this is a display concern only.

  **The writer model is `@cf/meta/llama-3.3-70b-instruct-fp8-fast` by default, not an 8B
  model.** An 8B model writing a short headline has a low ceiling on wit, which was the root
  cause of flat, repetitive copy. `CF_MODEL` still overrides the default either way. The style
  corpus (`ci/style-corpus.json`) — the few-shot exemplars a model imitates far more than it
  follows the system prompt's rules — was rewritten alongside this to be punchier and to drop
  its one `churn`-flavoured line ("Four different Pulse Scores in one week."), since that kind
  no longer exists. A bigger model is billed more Workers AI neurons per token than the 8B
  default was, so the "~15% of the daily free pool" estimate elsewhere in this doc is now a
  floor, not a fresh measurement — worth watching after this ships.

  **Rounded numbers, not raw upstream precision.** Posts used to read straight off the snapshot's
  decimal fields verbatim — "143.6% upside dwarfs current 300.65 price", "Held Strong Buy for 6.3
  days straight" — which reads like a machine copying a spreadsheet cell. The system prompt now
  tells the writer to round every figure it is given (round HALF UP to the nearest whole number,
  or keep one decimal where that reads better) before using it, and permits a leading "~" where an
  approximation marker reads more naturally than a bare rounded number. `ci/post-score.mjs`'s
  fabrication check (`unverifiedNumbers`/`vouchedBy`) was ALREADY tolerant of exactly these
  transforms — round-half-up, truncate, and one-decimal rounding of a real fact, and nothing
  looser (see that file's own comment for why a blanket percentage tolerance would be wrong: 1%
  of 143.6 is wide enough to also verify 145, which must stay rejected) — so this is a prompt and
  style-corpus change, not a loosening of the verifier. `ci/style-corpus.json`'s exemplars are all
  rounded ("six days", "40%", "~144%"), never raw decimals.

  **Lead with the number, cite the analysts, compare when you can — three more prompt rules from
  a later review.** (4) The system prompt now tells the writer to OPEN on the figure itself — the
  percentage, price, or count — rather than the company or a verb ("~15% upside, 25 analysts
  covering" over "Microsoft held…"). (5) When an analyst count is available, the prompt prefers
  it as social proof ("25 analysts agree") over a bare percentage, which reads more abstract. (12)
  `ci/hooks.mjs`'s `surprise` and `record` hooks now compute `sectorMedianUpside` — the CURRENT
  snapshot's median upside across the hook's own sector, attached only when the sector has at
  least `MIN_SECTOR_PEERS` (3) eligible rows this run AND the name's own number clears
  `MIN_COMPARISON_GAP` (10 points) from that median — so the writer can say a name is "double its
  sector's median" instead of stating the number in isolation, without ever inventing a
  comparison it was not actually handed.

  **Images are THREE separate steps, deliberately, not one blended function: text (above),
  photo, fusion.** `ci/post-image.mjs` generates the photo via Cloudflare Workers AI **Flux
  Schnell** (`@cf/black-forest-labs/flux-1-schnell`, 4 steps, ~43 neurons/image against the
  same free 10,000/day pool the text candidates already spend ~15% of, rate-limited at 720
  req/min, Apache-2.0). The canvas scenes in `src/postArt.ts` cannot be made genuinely light
  AND visually substantial at once — two of the seven measured a mean brightness of 240 with a
  visual variation of 12 on 0-255, i.e. a blank white rectangle — so a real photo is the fix,
  and canvas stays wired in as the fallback. `scenePhrase()` maps the post's sector to a
  plain-English scene description (the 12 real sectors in `src/data/stocks.json`, plus a
  fallback); `buildImagePrompt()` wraps it in a fixed template forcing bright/high-key/abstract
  imagery. **The prompt NEVER carries a hook fact, number, ticker-as-text or company name —
  sector only, plus a seed for one coin flip (below), always.** Flux is well known for
  rendering text accurately, and this model's schema has no `negative_prompt` field to suppress
  it with, so a number reaching the prompt would be a plausible route to a fabricated figure —
  a wrong price, a wrong date — baked as pixels into a picture that sits next to a real public
  company's name.

  **Every photo now shows one or more people doing the company's actual work, close and large in
  frame** — a scientist pipetting a sample mid-motion, an engineer soldering a circuit board,
  hands and work filling most of the composition — inverted from the old "no people, no faces,
  no hands, no silhouettes" clause, and rewritten a second time from a set of safe-but-small,
  mid-distance, often-posed scenes toward close/medium-close shots caught mid-action, because
  small and static was the complaint (`SECTOR_ROLE` in `ci/post-image.mjs`). Scenes that would
  have a natural reason to carry signage (a "wall of glowing display panels" for Technology, a
  studio "wall of softly glowing screens" for CommunicationServices) were rewritten to drop the
  screens entirely: Flux exposes no `negative_prompt`, so the no-numbers instruction cannot be
  enforced, and a generated screen wall has produced chart-like numeric marks before — a scene
  with nothing screen-shaped in it is simply less likely to invent one. **Roughly 90% of the
  time the person is a woman**, chosen deterministically (not by chance) from an FNV-1a hash of
  the post's ticker, so a given post always renders the same person; about one in ten seeds
  resolve to "a man". The ticker is used for EXACTLY this one coin flip and is never
  concatenated into the prompt text itself (`ci/test-post-image.mjs` asserts the ticker string
  never appears in its own built prompt). The no-text/no-numbers/no-logos/no-watermark clauses
  all stay, and matter more than ever now that real text is about to be burned onto the photo.

  **Three further refinements to `buildImagePrompt()`, from a later round of review.** (1) TIGHT
  CROPS: "close or medium-close" is now "extreme close-up", with an explicit "face and hands
  both in frame" and "shallow depth of field" — the best image the old wording produced (a
  scientist mid-pipette) was already this tight; the weakest was mid-distance, and the looser
  wording left Flux room to pick the weaker option. (2) SCREENS, REDIRECTED: the old "no charts,
  no graphs, no diagrams" clause — a pure negative, on a model with no `negative_prompt` field,
  that had ALREADY been ignored once (a generated screen rendered chart-like marks anyway) — is
  replaced with a POSITIVE instruction: if a screen or monitor appears in frame at all, it shows
  only soft out-of-focus coloured light and bokeh, never legible marks. (3) COMMERCIAL CASTING,
  per the user's explicit direction that the person be strikingly attractive: framed the way a
  photo director actually briefs a shoot (well-groomed, styled, professionally lit, magazine/
  advertising production values), never crudely, and purely additive — the deterministic
  woman/man split, the high-key aesthetic, and every safety clause above are all unchanged.

  **(9) `General` — the provider's unclassified bucket — never reaches Flux at all.** There is no
  real job to depict for a catch-all sector, so any photo would be filler; `generateImage()`
  skips the Cloudflare call entirely for this one sector (saving the ~43 neurons every time) and
  renders a deterministic, palette-driven abstract mark instead (`renderAbstractMark()` — a
  handful of soft circles in the app's own accent colours, seeded by ticker, rasterised locally
  with the same `@resvg/resvg-js` this pipeline already depends on). `ci/post-compose.mjs` burns
  the post's text onto it exactly like any other photo — it is a real image buffer, not a
  second-class fallback.

  **The descriptor is written by the model, per company — not mapped from the sector.**
  `descriptorFor()`'s old map (a 2-4 word editorial caption per sector, "powering the grid",
  "chasing the next cure", …) fixed the flat "technology systems"/"public markets" taxonomy
  problem, but it is still one phrase per SECTOR, and `General` — the provider's own unclassified
  bucket, not an industry — rendered "too big to label" under every General-sector name
  including Alphabet: meaningless (the bucket says nothing about the business) and slightly
  absurd under Google's parent company. `ci/company-descriptor.mjs`'s `describeCompany()` now
  asks the SAME writer model one extra question per PUBLISHED post (never per candidate): given
  the display name, sector, market cap, price, analyst coverage, AND the real prose description
  `src/data/stocks.json` already carries per row (`row.desc` — populated for every row), write a
  short, characterful 2-4 word identity line true to the actual business (for Alphabet, something
  about search or advertising, never the sector bucket). `sanitizeDescriptor()` then validates the
  response — no digits, `$`/`%`, the company's own ticker, or a performance/valuation word
  (upside, buy, rating, undervalued, …), since this is an identity line under the name, not a
  stat — and ANY failure (a network error, a malformed body, a descriptor that fails validation)
  falls back deterministically to the OLD sector map, `descriptorFor()`, which survives
  unchanged as exactly that: a fallback, not the primary path. Results are cached per ticker in
  `src/data/company-descriptors.json` (committed by the same "Commit refreshed data" step below,
  since it lives under `src/data/`) — a cache hit costs zero neurons and keeps a company's
  descriptor consistent across posts, and a fallback is never cached, so the next run retries
  the model instead of freezing in a bad answer.

  `generateImage()` never throws: any failure (missing credentials, a non-ok response, a
  malformed body, a thrown network error) returns `null`, and the post degrades to canvas art —
  same as always.

  **Fusion — `ci/post-compose.mjs`.** This is the module that makes the photo postable outside
  this app: it burns the post's own text into the photo's pixels as ONE JPEG, so the words
  travel with the file wherever it goes (X, Instagram, anywhere). The browser no longer overlays
  any text (see `src/components/PostFeed.tsx` / `src/index.css`) — what ships in
  `public/post-images/` is the whole card. Layout, top to bottom: the **company name** large at
  the top; a **2-to-4-word sector descriptor** (`SECTOR_DESCRIPTOR` in `ci/post-image.mjs`, e.g.
  "powering the grid") directly beneath it at **exactly half** the company-name font size; the
  **statement** — the post's own text, unmodified — large at the bottom. This inverts the old
  browser-overlay layout, which put the hook at the top.

  **No solid plates — but a soft scrim, added back on review.** Every text block used to sit on
  a semi-transparent white/black rectangle — legible, but a hard-edged box read as a caption
  pasted onto a photo rather than text on the photo itself. Legibility still leans on the type
  first: a `stroke` halo with `paint-order="stroke fill"` (resvg renders this correctly, unlike a
  CSS text-shadow/blur filter, which it does not support). `haloStyle()` samples the photo's real
  brightness/variance per band (`sampleBrightness()`): dark ink with a light halo is the default
  (the photos are high-key by construction), a band that samples dark inverts to light ink with a
  dark halo, and a busy (high-variance) band gets a thicker, more opaque halo. **(8)** On top of
  that, `scrimDefs()` now adds a soft gradient — fully transparent around mid-height, tinted only
  at the very top edge (behind the company/descriptor block) and the very bottom edge (behind the
  statement), each tinted with the SAME colour the halo already chose for that band. Unlike the
  old plate this is never a hard-edged rectangle and never covers the middle of the photo — it
  only reinforces exactly where text already sits, on top of the halo, not instead of it.

  **(7) Number-first typography.** `composePost()` splits the statement's LEAD figure (the first
  number-shaped token, "~" and "%"/"$" riding along with it) from the words around it —
  `extractFigure()` — and renders it markedly larger, tinted by direction (`detectDirection()`,
  reading the statement's own up/down vocabulary): green for good news, red for bad, amber for a
  number with no inherent direction (a Pulse Score, an analyst count, a number of days). The
  words sit smaller beneath it. A statement with no number at all (rare) falls back to the single
  block layout unchanged.

  Approach: build an SVG with the photo as a base64 `<image>` plus `<text>` elements, then
  rasterise with **`@resvg/resvg-js`** to raw RGBA pixels and encode those as a JPEG with
  **`ci/jpeg-encode.mjs`** — a from-scratch baseline (non-progressive) JPEG encoder over the
  standard ITU-T.81 Huffman/quantisation tables, written rather than adding a second image
  dependency (resvg only outputs PNG or raw pixels; there is no JPEG anywhere in this repo's
  dependency tree). A composed card was a ~900KB PNG at Flux's 1024x1024 output — mostly
  photographic detail PNG's lossless deflate cannot touch — which at `POSTS_KEEP=200` was
  heading toward ~180MB committed to git; JPEG's DCT+quantisation is built for exactly that
  content and gets the same pixels down an order of magnitude. See `ci/jpeg-encode.mjs`'s own
  header for how a hand-rolled encoder with no second decoder in this repo to round-trip against
  was verified (structurally, and once by hand against a real decoder outside the repo).
  **`@resvg/resvg-js` is still the one deliberate, user-approved exception to this pipeline's
  zero-dependency rule** — Node has no built-in font engine, and rasterising real text needs
  one. Two Inter weights (Bold for the two big headline blocks,
  Medium for the descriptor) are checked into `ci/fonts/` (subset to the Latin range this app's
  data actually produces, ~72KB each rather than the ~410KB an unsubset static weight ships at)
  and loaded EXPLICITLY via resvg's `fontFiles` option with `loadSystemFonts: false` — a GitHub
  Actions `ubuntu-latest` runner's system fonts are whatever that image happens to ship that
  month, nondeterministic and almost certainly different from a dev machine's, so relying on
  them would make the same post render differently depending on where it happened to run.

  SVG `<text>` does not wrap, so `ci/post-compose.mjs` does it by hand: `wrapText` greedily
  breaks on word boundaries, measuring every candidate line's REAL rendered width by asking
  resvg itself (the exact font is already loaded for the real render anyway, so this is both
  more accurate than a hand-tuned per-character advance table and no more code). `fitText`
  shrinks the font size step-wise and re-wraps whenever a block still overflows its line cap —
  including the trap where a single word longer than the line has nowhere to break: it gets
  force-placed alone, so a check that only compared word counts would call that "fine" even
  though the line runs off the canvas. `ci/test-post-compose.mjs` has a dedicated regression
  test for exactly that (`Pneumonoultramicroscopicsilicovolcanoconiosis`, English's longest
  common word).

  Text must stay legible over a photograph, and the photos are high-key/light — so dark text
  with a light halo is the default — but `sampleBrightness()` actually renders the photo at low
  resolution and measures mean luminance + variance per band rather than assuming: an unusually
  DARK band flips to light text with a dark halo, and a high-variance ("busy") band gets a
  thicker, more opaque halo regardless of which way the mean falls (see "No plates" above).

  On success the FUSED JPEG bytes are written to `public/post-images/<sanitised id>.jpg` (not the
  raw Flux photo — the composed image is the artifact now) and the post record gets an `image`
  field — the **filename only**, never a path. Post ids carry `:`/`.` from their ISO timestamp,
  which `postImageFilename()` (`ci/post-image.mjs`) collapses to `-`; that function is the ONLY
  place this mapping happens, so the frontend (`src/components/PostFeed.tsx`) just reads
  `post.image` verbatim — there is nothing for the two sides to keep in sync. A failure at
  EITHER the photo or the fusion step degrades identically: no `image` field, canvas fallback,
  the post still ships. Gated by `POST_IMAGES` (default `"true"`), same on/off shape as
  `POSTS_ENABLED`.

  **Prune.** `POSTS_KEEP` bounds `posts.json`, but says nothing about the image files
  themselves — at well under 200KB each that is unbounded growth in git, forever, with no cap.
  After writing the rolling posts list, `ci/generate-posts.mjs` deletes every file under
  `public/post-images/` whose post fell out of that window, and logs the count every run (even
  when it is zero). This is not optional cleanup — it is what keeps the feature from silently
  bloating the repo.

  **Knobs** (env in `.github/workflows/site.yml`): `POSTS_PER_RUN` (default 1), `POST_CANDIDATES`
  (default 5), `POST_WINDOW` (default 30 — snapshots pulled from git history), `POSTS_KEEP`
  (default 200), `POST_PROVIDER` (`cloudflare` free-tier default, `anthropic` for quality,
  `stub` for offline runs), `CF_MODEL` (default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`;
  overrides which Workers AI model writes the copy), `POSTS_ENABLED` (set `false` to stop
  writing posts), `POST_IMAGES` (default `"true"`; set `"false"` to skip Flux generation and
  always ship canvas art), `POST_PHOTO_SOURCE` (see below). Secrets: `CF_ACCOUNT_ID`,
  `CF_API_TOKEN` (shared with the text provider — no new secret).

## A real photograph, compared against the Flux generation — `ci/company-photo.mjs`

  **Wikimedia Commons, not Google Images.** The user's own worked example: the Googleplex, with
  the actual Google logo on the building — something Flux can never legitimately produce (it
  fabricates brand marks as garbled pseudo-text, which is exactly why `buildImagePrompt` above
  bans logos/signage from every generated scene). Commons is the only source that is both free
  and legally usable in an automated publisher: a real MediaWiki API (`action=query`,
  `generator=search`, `prop=imageinfo`) at `commons.wikimedia.org`, no key, plain `fetch`, and
  every file carries explicit, machine-readable licensing. Google Images is copyrighted and out
  of the question.

  **Two relevance gates, both required on every candidate.** A bare Commons search for a small
  or narrowly-covered company returns noise — searching "Praxis Precision Medicines" or "Opus
  Genetics" today returns a Hamburg stock-exchange sculpture and 19th-century genetics
  textbooks, matched on loose full-text relevance, nothing to do with either company (verified
  live against the real API while building this module). Publishing either under that company's
  name would be worse than posting no photo at all. (1) TOKEN MATCH: the company's own
  significant name word(s) must appear, whole-word, in the candidate's OWN title or
  description — never just a Commons CATEGORY tag, since a real, live-verified failure mode is a
  file mis-filed under `Category:Apple Inc.` (a Taiwanese presidential-office photo, no mention
  of Apple anywhere in its own text) that a category-trusting check would have published under
  Apple's name. A single-word name needs that one word; a multi-word name needs at least two of
  its words. (2) BUILDING-WORD MATCH (the plain-search path only — a hit from the company's own
  Commons category already carries a second independent relevance signal and skips this gate):
  the title/description must also say what kind of place/thing it depicts (headquarters, campus,
  office, building, sign, store, lab, plant, factory, logo, …) — this is what stops "Apple"
  resolving to a photo of an apple once the search query no longer carries a location word.

  **Licensing, filtered hard.** Accepts CC0, public domain, CC BY, and CC BY-SA (any version) —
  every one explicitly permits commercial use. Rejects NC (non-commercial) outright, AND CC
  BY-ND ("no derivatives") — deliberately stricter than the letter of "permits commercial use",
  because `ci/post-compose.mjs` always burns text into the photo's pixels, which IS a derivative
  work an ND licence does not cover. No license metadata, or an unrecognised one, is rejected
  too — `null` is the safe answer when in doubt, never a guess. Every accepted image's license is
  logged.

  **Two tiers, cheapest-and-strongest first.** TIER 1 queries the company's own Commons category
  (`incategory:"<name>" (headquarters OR campus OR …)`) when one exists — curated by Commons
  volunteers, a strong prior, but still run through the token-match gate (see the Apple/Taiwan
  example above). TIER 2 is plain keyword search, one query per suffix (headquarters, campus,
  office, building, logo, then the bare name), most specific first, stopping at the first suffix
  that yields a passing candidate — several small, targeted queries measured live to beat one
  clever OR-grouped query, which ranked OCR'd historical-document noise ahead of real building
  photos for a plain company name.

  **Never throws.** Every failure — no hit, a failed download, a malformed response, a thrown
  network error — returns `null`, exactly like `ci/post-image.mjs`'s `generateImage`; the
  pipeline falls back to Flux.

  **`POST_PHOTO_SOURCE`** (default `flux`): `flux` is current behaviour, unchanged. `wikimedia`
  tries Commons first and falls back to Flux only when Commons has no usable hit. `both` runs
  BOTH unconditionally (a comparison tool, not a production posture) — Wikimedia still wins the
  post record's PRIMARY image slot whenever it succeeds (a real photo beats a generated one), and
  the Flux generation is saved ALONGSIDE it in `public/post-images/` under a `<id>-compare-flux.jpg`
  suffix for a human to open both side by side. That comparison file is **never** referenced by
  `posts.json` — `ci/generate-posts.mjs`'s `main()` strips `compareImage`/`compareImageBuffer`
  before writing the post record, exactly like the primary `imageBuffer` — and it survives
  pruning for exactly the one run that produced it (the next run's prune pass has no record of it
  in `posts.json` and deletes it as orphaned, same as any other untracked file there): look for
  it right after the run that made it.

  **The credit line.** CC BY and CC BY-SA both legally require attribution. When a Wikimedia
  photo is used, the post record carries `imageSource: "wikimedia"`, `imageLicense`, and
  `imageAttribution`, and `ci/post-compose.mjs`'s `composePost` gets a `credit` string
  (`"Photo: <author> — Wikimedia Commons (<license>)"`) which it renders in SMALL TYPE right at
  the very bottom edge of the card, inside the same bottom-padding gap the statement block
  already leaves clear of the frame's edge — unobtrusive, but always present, never silently
  omitted. A Flux photo carries no `imageSource`/license fields at all and no credit line —
  there is nothing to credit.

  **Coverage tool** — `node ci/coverage-company-photo.mjs [company names...]` (defaults to
  Alphabet, Microsoft, Apple, Praxis Precision Medicines, Opus Genetics): the ONLY script in this
  repo that is expected to touch the real network every run. Reports, per company, whether a
  photo was found, its license, dimensions, size, and attribution. NOT part of `npm test` (it is
  not named `ci/test-*.mjs`) — `ci/test-company-photo.mjs` is the offline regression check, with
  every `fetch` faked.

## Neuron accounting — measuring what the free tier actually costs

  **The old "~15% a day" estimate was worthless the moment the writer stopped being an 8B
  model.** It was a guess made against `@cf/meta/llama-3.1-8b-instruct`; the writer is now the
  70B model above, there is a real Flux image on EVERY post, and a descriptor/scene call on
  every PUBLISHED post — three different call shapes against the same 10,000-neuron/day pool,
  and nothing anywhere measured or reported what any of them actually cost. `ci/neuron-usage.mjs`,
  `ci/cf-budget.mjs`, and `ci/run-telemetry.mjs` are that measurement.

  **Measured where Cloudflare actually tells us, estimated where it doesn't — and the two never
  look alike.** Checked against the real, documented API schema (not assumed) while building
  this: the TEXT model's JSON response carries a real `usage` object
  (`{ prompt_tokens, completion_tokens, total_tokens }` — Cloudflare's own published response
  schema for `@cf/meta/llama-3.3-70b-instruct-fp8-fast`) but never a neuron count directly, so
  `ci/neuron-usage.mjs` converts those real token counts to neurons via Cloudflare's own
  documented per-million-token rate (26,668/M input, 204,805/M output — verified live against
  the pricing page). The IMAGE model's response (`@cf/black-forest-labs/flux-1-schnell`) has no
  documented schema beyond `{ result: { image: <base64> } }` — no tokens, nothing to measure —
  so every image call is an ESTIMATE from Cloudflare's own documented per-tile/per-step rate
  (4.80 neurons/512x512 tile + 9.60 neurons/step, `ci/post-image.mjs`'s own `FLUX_STEPS`
  imported rather than restated). Every printed number says which of the two it is; a measured
  figure and an estimate are never merged into one unlabelled total.

  **Per-stage, not just a total.** `ci/generate-posts.mjs`'s `main()` wires THREE independent
  `ci/neuron-usage.mjs` trackers — writer, descriptor, image — specifically so
  `ci/run-telemetry.mjs` can report each stage's own call count, its own measured+estimated
  neurons, and its own share of the run, instead of one number that says nothing about which
  knob to pull.

  **Cost per published post**, and what the daily ceiling implies. `neuronsPerPublishedPost`
  divides the run's total by how many posts actually published — 5 candidates spent on 1 post is
  a very different lever from an expensive image on every post — then `dailyPostCapacity` says
  how many posts/day that cost would afford inside the 10,000/day pool, printed alongside the
  real cadence of post runs (every second 4h run = 3/day, `CRON_RUNS_PER_DAY`) so the two numbers sit next
  to each other for comparison.

  **Waste — candidates generated vs. used vs. rejected, by REASON.** `ci/post-score.mjs`'s
  `pickBest` now delegates to a new exported `rankCandidates`, which scores and returns EVERY
  candidate (not just the winner) — `ci/run-telemetry.mjs`'s `recordCandidateOutcomes` sorts
  each one into exactly one bucket (the winner: "used"; scored high enough but simply
  outscored: healthy best-of-N, not a problem; scored below `MIN_PUBLISHABLE`: "rejected") and
  `classifyRejectionReason` boils a rejected candidate's `reasons` down to its single most
  decisive cause — fabricated number, over the word cap, contains a ticker, banned movement
  verb, misdescribed timeframe, duplicate of a recent post, too short, no numbers, banned
  phrase — in the same priority order `scorePost`'s own penalties are sized. "4 of 5 candidates
  die on the fabrication check, every run" is a finding; a bag of untallied tags is not.

  **Per-hook-kind outcomes** (attempted vs. published, per kind) — the same evidence `trend`/
  `churn` were already cut on, now visible for every surviving kind (`steady` included) instead
  of assumed.

  **Headroom is RECORDED spend, never claimed as the account's true usage — and a real 4006
  always wins.** `computeHeadroom` sums what today (UTC — the allocation resets at 00:00 UTC)
  this process and the persisted history below have RECORDED, plus this run's own total, against
  the real 10,000/day cap — and the summary block says "recorded", never "used", on purpose:
  this process cannot see what another CI run, another machine, or a person testing locally
  drew from the SAME Cloudflare account, so a "used today" claim would overstate what is
  actually known. Worse than that gap on its own: a run where Cloudflare returns code 4006 (see
  below) records **zero** local spend — a rejected call is never billed, so nothing ever calls
  `recordTextCall`/`recordImageCall` — which used to make the summary print "10,000 remaining"
  a few lines after it had already printed "the daily free allocation is exhausted": a number
  that looks authoritative and directly contradicts an error the same run already logged. Fixed
  by an explicit `exhausted` flag on `computeHeadroom` (fed `ci/cf-budget.mjs`'s real
  `isExhausted()`, not derived from local counters): when true, it overrides all the arithmetic
  and the block prints `Headroom: EXHAUSTED` with the real code and the real 00:00 UTC reset
  time — no numeric "remaining" figure at all, since any number would imply a precision this
  process does not have once Cloudflare has already said "gone". `ci/test-run-telemetry.mjs` has
  a dedicated regression test for exactly this case, and `ci/test-generate-posts.mjs` pins that
  `main()` actually wires the real flag in (see that file's own comment on why a source-level
  check, not an end-to-end one, is what pins a `main()`-only wiring fact).

  Before a run even starts, `main()` also compares today's RECORDED spend-so-far against a rough
  estimate from the last few runs' ACTUAL cost (`estimateRunCostFromHistory` — there is no way to
  know a run's real cost before running it) and prints one WARNING line if the two together would
  blow the daily budget. Advisory only — it changes nothing about whether the run proceeds; a
  genuine exhaustion still degrades gracefully via the code-4006 handling below regardless.

  **A persisted history, so a trend is visible, not just one run's noise.** One compact record
  per run — timestamp, model, per-kind call counts, measured/estimated/total neurons, published
  count, per-stage timings, candidate/rejection tallies, per-hook-kind outcomes, NO raw candidate
  text — appended to `src/data/neuron-usage-history.json` (same neighbourhood, same "Commit
  refreshed data" CI step, same `CLAUDE.md` "CI-owned JSON" rule as `posts.json`/
  `company-descriptors.json`), bounded to the most recent `NEURON_HISTORY_KEEP` (200) runs the
  same way `POSTS_KEEP` bounds `posts.json` — this is what lets "is the 70B writer worth its
  cost" be answered from data instead of opinion.

  **Timing per stage.** `ci/generate-posts.mjs` times the writer, descriptor, Wikimedia lookup,
  and Flux generation calls around each `await` and reports them in the summary block below — the
  whole job shares its GitHub Actions runtime with the scrapes, so a slow step here is worth
  seeing.

  **One compact, aligned summary block, printed every run** (`ci/run-telemetry.mjs`'s
  `formatSummaryBlock`) — per-stage calls/neurons/share/time, the run's total (measured +
  estimated, labelled), cost-per-post and daily capacity, the candidate waste breakdown, per-hook-kind
  outcomes, and headroom, all in one place instead of fifty scattered log lines. Per-candidate
  detail stays verbose above it in the log.

  **Never changes behaviour.** Every telemetry-recording call site in `ci/generate-posts.mjs` is
  wrapped so a bug in the accounting degrades to "this run's numbers are incomplete", never to
  "the post didn't ship" — `usageTracker`/`telemetry` are both optional, so every existing test
  that predates this work is unaffected.

  **Graceful exhaustion — `ci/cf-budget.mjs`.** A 429 carrying Cloudflare's documented code 4006
  ("daily free allocation of 10,000 neurons used up") used to produce five (or fifty) identical
  "candidate failed: cloudflare 429" lines — one per doomed parallel candidate, repeated for
  every hook the run tried afterward — with the real cause never even read off the response
  body. `ci/provider.mjs`'s cloudflare branch now reads that body, and a shared, idempotent,
  process-wide flag (`markExhausted`) logs the real cause exactly ONCE and lets every other call
  site (the writer's next candidate batch, the descriptor, the image) skip straight to "there is
  no point calling" — `ci/generate-posts.mjs`'s hook loop stops entirely the moment it is set,
  rather than repeating "0 candidates, none publishable" once per remaining hook.

  **Verification note:** the Cloudflare free tier was exhausted for the whole day this was
  built, so this entire half is verified against injected fakes (`ci/test-cf-budget.mjs`,
  `ci/test-neuron-usage.mjs`, `ci/test-run-telemetry.mjs`, plus the wiring checks in
  `ci/test-provider.mjs`/`ci/test-post-image.mjs`/`ci/test-company-descriptor.mjs`/
  `ci/test-generate-posts.mjs`) — never against a real, live Workers AI response. Say so plainly
  rather than implying a live measurement that never happened.

`scripts/refresh-data.mjs` is the **local** manual equivalent (uses Playwright instead of
FlareSolverr) — a dev tool, not part of CI.

## Gates — what blocks a run, what only turns it red

Three gates in `site.yml`, plus the `dry_run` contract and the fetch layer's own fail-fast rules.
**Blocking** means the commit and the deploy do not happen. **Red** means the data shipped anyway
and GitHub emails the owner.

| Gate | Step | Blocks? | Trips on |
|---|---|---|---|
| Logic gate | "Run all checks (npm test)", before the scrape | yes — the job stops | broken *code* (it can only vet the previous commit's data) |
| DATA GATE | "Check data for loss and format errors" (`npm run check:data`), after every scrape step | yes — **every** data file stays uncommitted | broken *data*: the ÷10 AI-scale class (`test-ai-scale.mjs`), consensus direction, payload/P-E file shape, Fear & Greed, earnings, themes (`test-classify-themes.mjs` + `src/themes.check.ts`), bundled JSON that fails `tsc`, and **data loss** vs the previous commit (`test-no-data-loss.mjs`) |
| Health gate | last step, `if: always()` | no — after the commit and deploy | a degraded source (below) |

### The data-loss gate (`ci/data-loss.mjs`, `ci/test-no-data-loss.mjs`)

**What it compares.** "Snapshot previous data" copies `src/data/stocks.json`, `src/data/seen.json`
and `public/forecasts/` to `$RUNNER_TEMP` right after the fold and before pin, the refresh or any
backfill rewrites them. The DATA GATE sets `PREV_DIR=$RUNNER_TEMP` and compares that snapshot with
the working tree. `DROPPED` (`$RUNNER_TEMP/dropped.json`, written by `refresh-data-ci.mjs`) lists the
tickers `computeKeep` expired this run; their removal is expected. Without `PREV_DIR` (the pre-scrape
`npm test`, local runs) it compares HEAD with itself and passes. With `PREV_DIR` set but no previous
rows it **fails** rather than compare against nothing.

**What counts as loss** (`lossReport`, one line per violation):
- a ticker that vanished from `stocks.json` without being in `DROPPED`;
- **STRICT** fields (`n`, `px`, `mc`, `desc`, `sec`) going value → null — one row is a violation.
  No mapper reads these: `ci/prices.mjs` and `ci/profiles.mjs` write them and keep the saved value when a
  source has none, so this only fires on a bug;
- **LIMITS** fields going value → null on **more than** N rows in one run: `pt` 15, `up` 15, `con` 5,
  `ss` 10, `ai`/`air`/`aipt` 10 each. These legitimately go null sometimes (coverage dropped, a score
  withdrawn); the limits are ~2× the replayed maximum (see the comment on `LIMITS`);
- `seen.json`: a first-seen `d` that changed, or a key gone without expiry;
- `public/forecasts/<T>.json`: deleted without expiry, or shrunk by more than 20% once it has ≥ 5
  counted rows. Only human-analyst rows rated within 365 days count (`countRows`): the provider's AI-model
  rows and rows ageing out of the 365-day window are churn, not loss.

Not gated: `ln`, `chg`, `b`/`h`/`s`, and any value → different value. The gate is about
*losing* data, not about data changing.

**Re-tuning.** `node ci/replay-data-loss.mjs [N=60]` walks the last N data-commit pairs in git and
prints, per field, the most rows that went value → null in one run, plus every pair the current
rules would have failed. Change `LIMITS` only on that evidence, and note the numbers in the comment.

**Why it needs an escape hatch.** It blocks *all* data, and it compares against HEAD — so while it
blocks, HEAD stays frozen and the next run sees the same loss **plus** another 3h of churn. The
violation set only grows. Limits tuned on consecutive single-run pairs are tighter than a two-run gap.

#### Recovering from a data-loss freeze (runbook)

1. Open the red run → "Check data for loss and format errors" → `ci/test-no-data-loss.mjs`.
   Read every `DATA LOSS:` line.
2. Decide. A real upstream change (the provider withdrew Pulse Scores, a ticker delisted, a forecast
   file legitimately shrank) → ship it. A mapping bug or a reshaped payload → fix the code instead;
   the freeze is the gate doing its job.
3. Optional preview: **Actions → Refresh data & deploy → Run workflow** with `dry_run` **and**
   `accept_data_loss` ticked. Nothing is committed; the **Health gate** step lists what would ship
   (see step 4). (A `dry_run` *without* accept also works: the gate fails and the runner prints the
   lines under the failing check.)
4. **Run workflow** once with `accept_data_loss` ticked (`dry_run` off). The data-loss check passes,
   so `ci/run-tests.mjs` does **not** print its output (it shows a check's output only on failure).
   Instead every violation goes to the health file: `data-loss gate overridden (accept_data_loss): N
   violation(s) shipped`, then one `DATA LOSS: …` line per violation. The snapshot is committed and
   deployed, and the **Health gate** step prints those lines and turns the run red, so the override
   and exactly what it shipped are on record in that step's log.
5. The next scheduled run compares against the new HEAD and is green again.

Scope of the override: the input exists only on `workflow_dispatch` (default `false`), reaches only
the DATA GATE step as `ACCEPT_DATA_LOSS=1` (the expression also checks the event name), and relaxes
only `test-no-data-loss.mjs` (`gateVerdict` accepts the exact string `"1"`). Every other data check
still blocks. Scheduled and push runs never set it. `ci/test-workflow-dry-run.mjs` pins all of that;
`ci/test-data-loss-accept.mjs` runs an accepted and a refused loss through `ci/run-tests.mjs` itself
and asserts the `DATA LOSS:` lines reach the health file (accepted) or the runner output (refused).

### The Health gate

The last step, `if: always()`, so it runs after the commit and deploy and the data has already
shipped. It goes red when:
- `$RUNNER_TEMP/health` has any line. Writers (`health()` in `ci/src-fetch.mjs`, no-op outside
  Actions): `breaker open: <endpoint>` (refresh, forecasts, bulls/bears); `universe pull failed`;
  `universe: N ambiguous duplicate ticker(s) carried` (only when they also ended up carried — one the
  payload covered is logged only, or a permanent duplicate would turn every run red); `backfill
  carried C/M` (C > 30% of the missing set); `forecasts: N/T tickers failed` (> 10%); and the
  data-loss override above (its count line plus one `DATA LOSS:` line per violation shipped);
- any of `snapshot`, `backfill`, `sectors`, `feargreed`, `earnings`, `post`, `profiles`, `themes` has outcome
  `failure` or `cancelled` (outcome, not conclusion: `continue-on-error` makes the conclusion
  "success"). `skipped` is fine — push events skip them all, and `dry_run` skips post/profiles/themes.

A red Health gate means "look at the log", not "the site is broken".

### `dry_run`

`workflow_dispatch` input: "scrape and run the gates, but do not commit, deploy or mark requests
tracked". Skipped on a dry run: every step that writes outside the runner — pin (RTDB PATCH),
the commit, Firebase Hosting, mark and clear (RTDB) — plus the two
Cloudflare-model steps, post and themes, because a dry run commits nothing and whatever it spends
the next scheduled run spends again (an exhausted daily tier would turn that run red). Still run:
fold (it only GETs RTDB), the previous-data snapshot, the refresh, the backfills, both test gates (logic + data) and
the Health gate. `ci/test-workflow-dry-run.mjs` asserts this list, and that fold's branch in
`ci/track-requests.mjs` never writes RTDB.

### Step timeouts

Every `continue-on-error` step has its own `timeout-minutes` (fold 5, pin 5, snapshot 18, backfill
150, reviews 5, sectors 5, feargreed 3, earnings 10, post 15, profiles 10, themes 15, TL;DRs 10; mark/clear 5). Those before
the commit add up to 251, and the job's 268 covers that plus a margin, so a hang in any one of them
ends that step, never the job before "Commit refreshed data". `ci/test-workflow-dry-run.mjs`
enforces the sum: add a step, give it a timeout, and raise the job limit if the sum needs it.

### The fetch layer (`ci/src-fetch.mjs`)

`getText(url, opts)` is the one transport for the upstream-provider/Finviz scrapers:
- **plain fetch first** (once, `timeoutMs` 30 s): a 200 that is not a Cloudflare challenge and
  passes `ok(body)` is returned. A plain-fetch block page is *not* final — Node's TLS fingerprint
  draws WAF pages a real browser may pass — so it falls through like a 403;
- **FlareSolverr** on a challenge, a non-200 or a failed `ok`: up to `tries` attempts, 8 s apart,
  each bounded by `FLARE_TIMEOUT_MS` (90 s; FlareSolverr's own `maxTimeout` is 60 s);
- **block vs challenge:** a *challenge* ("Just a moment…") is retried; a *firewall block*
  (FlareSolverr's "Cloudflare has blocked this request", "Sorry, you have been blocked", error 1020)
  is a verdict on the runner IP and throws `BlockedError` at once. Retrying blocks is what once
  stretched a run to the 6h job limit;
- **breakers** (`makeBreaker`, one per endpoint): open after 3 blocks in a row; the caller then skips
  the rest of that endpoint (rows carry, queues keep their place) and writes one `breaker open:`
  health line;
- **deadlines:** `deadline` (epoch ms) bounds the whole call — no attempt starts past it and each
  attempt's signal is cut to the time left. `refresh-data-ci.mjs` uses one step-wide deadline,
  `STEP_DEADLINE_MS` (default 12 min from script start, inside the step's 18-min timeout), for the
  payload backfill and enrich, so `stocks.json`/`seen.json` are always written; un-tried tickers are
  not stamped and keep their queue place. The lite `track-requests.mjs fetch` uses 5 min (its job
  is killed at 10).
- `ok` predicates: JSON endpoints pass "parses"; the ~77 MB universe passes the cheap `universeOk`
  (looks like JSON and names `items`), so an HTML error page served as 200 still reaches FlareSolverr.

### Track requests: `err` and the "failed" state

A "Track this stock" request is `trackRequests/<KEY> = {uid, ts, tracked: false}`. The lite run
(`track-requests.yml`) `fetch`es its row; a ticker lands in `failed` when the payload fetch throws,
the row has no name or price, the analysis-payload breaker is open, or the 5-min fetch deadline passed before
it was tried. The last step, `fail` (`if: always()`), stamps `trackRequests/<KEY>/err = {at, msg}` on
every `failed` ticker and on every fetched one that never reached `trackedRows` (red data gate,
failed upload), keeping the first `at`, and fails the run. The app (`trackStateOf`) shows "Couldn't
fetch data for T yet" for pending + `err`. Every later run retries it. `mark` (lite run or
`site.yml`) sets `tracked: true` and clears `err` — tracked always wins in the app — and
`planUnrequest` (in `site.yml`'s pin) deletes a still-failing request 24h after its first `err`, so
it can be requested again.

## How to change the pipeline (for humans and agents)

1. Edit the files in `ci/` and/or `.github/workflows/site.yml` **in the repo**.
2. Commit and push to `main`.
3. That's it — the next scheduled run, or a manual **Actions → Run workflow**, uses the new code.
   **Never** edit the workflow through the GitHub web UI; the repo is the source of truth.

## Pinned & sticky tickers ✅

The refresh isn't only the dynamic top-120 screener sorts. A ticker is also **kept**
(refreshed every run even when it falls out of those sorts) if it is any of:

- **Pinned** — listed in `src/data/pinned.json` (a hand-edited array, e.g. `["AAPL","RIVN"]`).
  Pins never expire. Edit + commit + push this file; the next scheduled/manual run picks it up.
- **Sticky** — seen in the dynamic list within the last **365 days** (`KEEP_MAX_AGE_DAYS`
  in `ci/keep.mjs`). A ticker absent from the dynamic list for longer than that is dropped
  (unless pinned). `seen.json` now carries an `ls` (last-seen) timestamp per ticker to drive this.
- **Watched** — on any user's watchlist, or opened by anyone (signed in or not) within the last
  **180 days** (`VIEW_KEEP_DAYS`). `ci/track-requests.mjs pin` snapshots RTDB `watchlist/*` and
  `views/*` into `src/data/keepalive.json` (tickers + timestamps, no uids). Both stop a
  drop; a watched ticker is also *added* if it has no row (so a starred off-universe stock gets
  backfilled into a full row). A view never adds one.
- **Tracked** — a "Track this stock" request, in `src/data/tracked.json` (`{ticker: request date}`).
  NOT a pin: it ages under the sticky rule, from whichever is later, its last-seen or its request
  date. When one expires, the `pin` step deletes its `trackRequests` node so it can be re-requested.

  **The lite run never commits.** `track-requests.yml` (its own `track` concurrency group, so it
  never waits behind a site run) fetches the row + forecast/bullbear/pe for just the requested
  tickers, runs the data gate on them, then `upload`s each to RTDB `trackedRows/<KEY>` (the files'
  JSON *text* — RTDB drops nulls, and `ss: null` is data) plus `trackedRevs/<KEY>/<ms>` (history,
  never deleted), and only then marks the request tracked. The app merges `trackedRows` over its
  bundle at load (`src/stocks.ts`; the bundle wins). `site.yml` `fold`s them into the repo
  **before `pin`** — the request is already `tracked=true`, so pin wouldn't re-add it and
  `planUnrequest` would delete it — and `clear`s each entry after the deploy, only if its `asOf` is
  still the folded one. Rules: `trackedRows` public read, `trackedRevs` private; writes admin-only.

> **Off-pull sources.** Kept tickers missing from a run's screener pull come from:
> 1. **Universe screener** `srcUrl("universe")`
>    (~13.9k items, ~77 MB, same item shape as the sorted calls; `rowFromScreener(item, { inPull: false })`,
>    duplicates resolved by `stockListingIsPrimaryMarket`, then by name match against last run's row;
>    still ambiguous -> skipped (payload, then carry; logged, and a health line `universe: N ambiguous
>    duplicate ticker(s) carried` only when it also ended up carried), never "first item wins" — that
>    could be another company; `ci/backfill-plan.mjs`). Only the missing tickers' items are kept
>    (`itemsFor`; the local script filters inside the page so ~14k items never cross CDP).
> 2. **Analysis payload** `srcUrl("analysis", t)`
>    (`models.stocks[]` selected by `_id`; `rowFromOutlook`) for tickers the universe lacks, capped by
>    `BACKFILL_LIMIT` and the snapshot step's deadline (`STEP_DEADLINE_MS`, default 12 min from script start, shared with enrich); past either, or on failure, the last-known row is carried.
>
> The log line `backfill: U universe, P payload, C carried` reports the split; C > 30% of missing raises a health note.
> A source with no row for the ticker (not in `models.stocks`, a reshaped payload) is a **carry**, not a
> refresh: both scripts go through `refreshedRow` (`ci/keep.mjs`), never `mergeRow(prev, null)`, which
> returned `prev` and hid exactly the reshape that rule exists to catch.
> **Null vs absent in the mappers** (`rowFromScreener`, `rowFromOutlook`): an explicit `null` is the provider's
> answer, an absent key is a reshape (carry). `src("scoreData")`: null / `src("stockScore")`: null -> `ss: null`;
> `analystRatings: null` / `all: null` -> no coverage (Neutral 0/0/0); `analystRatings.all` absent -> counts carry.
> **No coverage is `con: "Neutral"` 0/0/0 off-pull but `con: null` in-pull — deliberately** (legacy-pull parity, owner
> ruling; the legacy pull wrote Neutral 0/0/0 and 23 rows had it at T0): `NO_COVERAGE_ROW` vs `EMPTY_CONSENSUS` in
> `ci/keep.mjs`; `noAnalystCoverage` (`src/trackState.ts`) treats both as "no analysts".
> In-pull rows never carry consensus/target: an absent best-analyst consensus or best price-target object
> (or `src("essential")`) writes `con: null, 0/0/0, pt/up null`, exactly the old in-pull mapper — carrying
> prev there mixed an off-pull run's all-analyst basis into a best-analyst row (D1).
> A null-filled peer stub alone is not a row (`rowFromOutlook` -> null). The AI trio follows the same rule
> (owner decision 2026-11-19, replacing the earlier carry exception): `src("outlook")`: null / `report: null`
> writes `ai/air/aipt: null` (the UI shows "—"); an absent key carries. A null trio makes the row
> `needsFill`, so enrich (the forecast payload, the AI source of record) refills it at priority 1 when the
> provider has a report there. On the 2026-11-18 universe capture 22/555 stored tickers had a null outlook,
> none of them with a stored `ai`. The data-loss gate (`ci/data-loss.mjs` LIMITS) fails a run in which more
> than 10 rows lose `ai`, `air` or `aipt` (value -> null; replay max 0), so a screener-wide null cannot ship.
> **Company name** (`n`) is the DISPLAY name on every path (owner decision 2026-11-19, e2e R3): screener
> `tradingInformationData.companyDisplayName` ("IonQ", "TSMC"), analysis payload `company.name`; the legal
> `companyName` only when the display field is absent/empty. The universe duplicate tie-break
> (`ci/backfill-plan.mjs`) matches the stored name against either field. The legal name stays
> **searchable**: both mappers write `ln` = the legal `companyName` when it differs from `n` after
> case/punctuation/legal-suffix normalisation (null when they agree, carried when absent); `src/lib.ts`
> `nameMatches` (table filter + header search) matches `t`, `n` and `ln`, and nothing displays `ln`.
> **Track requests** use the same payload: `ci/track-requests.mjs fetch` maps it with `rowFromOutlook`; a null
> row or one with no name/price is a failure. The lite run's last step (`fail`) stamps `trackRequests/<KEY>/err`
> on pending requests that failed (or that never reached `trackedRows`), the app shows "Couldn't fetch data
> for T yet", every run retries, and `planUnrequest` clears the request after 24h so it can be re-requested.

Backfill is capped per run (`BACKFILL_LIMIT`, default 300, most-stale-first) and per-ticker
failure-tolerant, so it can't blow the runtime or break the main refresh. The `ss: null` rule is
in *Pulse Score* below.

**AI-score enrichment.** After backfill, a row is enriched from the per-ticker
**forecast** payload (`srcUrl("forecast", t)`
→ `ci/keep.mjs` `forecastFields`) if it is still missing `ai` **or if it is off-pull**:
AI score, AI rating and AI target (the sector is not read from the provider: *Company profile*).
Ordered stale-pins → blanks → stalest carry, failure-tolerant. `ENRICH_LIMIT` is **derived**
(`max(40, ceil(eligible / 3))`) so full rotation stays inside 3 runs as the off-pull set grows —
a fixed 40 let the bound decay from ~15h to ~50h within six weeks. An explicit env var wins.

The rest are fill-only, but **the AI trio (`ai`/`air`/`aipt`) OVERWRITES** — and must,
because a carried off-pull row holds its trio verbatim (and the old backfill source had
no AI data at all), and `fillNulls` can never correct a stale non-null. Before this, an off-pull ticker's AI
score/rating was frozen indefinitely: **UNP displayed "Outperform"/74 for ~10 days / ~46 runs**
after the provider downgraded it to Neutral/69. Only a value actually present in the payload
overwrites — a null never blanks a good one.

**⚠️ The rotation is ordered by `ea` (enriched-at, stamped into `seen.json`), NOT by `ls`.**
`ls` is frozen while a ticker is off-pull, so ordering on it would re-pick the same 40 tickers
every run and staleness would stay unbounded — the identical trap as keying forecast staleness
off file mtime (see the Analyst forecasts section). `ea` is stamped on *attempt*, not success,
so a ticker whose payload never parses can't camp at the queue head. With ~73 off-pull tickers
worst-case AI staleness is **3 runs ≈ 15h**, and stays there because the cap scales. A pin is
prioritised only when actually stale (>3d), so pins no longer re-cost a fetch every run and
sticky slots can't crowd out rotation. The AI trio is applied **atomically** — a payload with
`score` but no `ratingId` would otherwise ship a fresh score beside a stale rating, the very
symptom this pass exists to fix. An empty result is logged and counted (`N with no report`)
rather than silently counting as enriched.

**The keep-set backfill queue has the identical hazard and the identical fix**: it is ordered
by `ba` (backfilled-at), not `ls`, because every candidate is off-pull and `ls` is frozen for
exactly those. Without it, the tail past `BACKFILL_LIMIT` would never be fetched and those rows
would serve stale *prices*, not just stale AI data. Both stamps are written on **attempt**, so a
permanently-dead ticker rotates away instead of camping at the queue head.

`scripts/refresh-data.mjs` mirrors all of this. It diverged once and silently reproduced the
bug CI had already fixed — keep the two in step. Guard: `node ci/test-enrich.mjs`.

Net effect: freshly-pinned and freshly-arrived tickers end up fully populated, and off-pull
tickers no longer serve stale AI data. (Consensus strings use the app's compact vocab —
`StrongBuy`, not `Strong Buy` — because the UI substring-matches `strongbuy`; see `src/lib.ts`.)

⚠️ **`ai` is 0–100 on BOTH sources — never rescale it.** This doc used to say the forecast
score is "0–100 → ÷10", and `forecastFields` did divide. That was wrong on both counts. The
screener writes `src("outlook")`.overallScore undivided (live spread **39–85**), the forecast
payload's `report.score` is the same scale (verified live: TER 71, AAPL 75, NVDA 79), and the
app expects 0–100 — `scoreColor(s.ai, 100)` in the tables and a literal `/100` in `StockModal`.
Because the enrich path only ever ran for the two **pinned** tickers, exactly 2 of 344 rows
shipped on a 0–10 scale (TER 7.8 for a real 71, stuck for 58 commits and painted deep red in
every table) while the other 342 were fine — which is why nothing looked broken. `aipt` on the
same path is a **dollar** price target, not a score (TER 406 against a 367.69 price), and is
correct as-is. Corrupt rows do **not** self-heal: `fillNulls` only fills nulls.

- **Guard: `node ci/test-ai-scale.mjs`.** Fails if `src/data/stocks.json` mixes scales — some
  non-null `ai` ≤ 10 while others are > 10 (impossible in one column: a real 0–10 column would
  have *every* value ≤ 10) — or if the whole column is ≤ 10 over a 20+ row sample. It names the
  offending tickers, and also re-asserts that `forecastFields` maps 78 → 78. The assumption,
  stated in `aiScaleError` in `keep.mjs`, is that **no ticker legitimately scores ≤ 10 on 0–100**
  (1st percentile of the live 344 is 41, nothing under 30). A bare `max/min` ratio was rejected:
  it false-positives on any legitimately wide spread. **Not yet a step in `site.yml`** — same
  manual posture as `test-staleness.mjs` / `test-forecast-html.mjs`; worth adding as one.

The shared keep/expiry/mapping logic lives in `ci/keep.mjs` (used by both the CI and local
scripts) and has a built-in self-check: `node ci/keep.mjs`.

## Analyst forecasts — automated ✅

`ci/scrape-forecasts.mjs` refreshes `public/forecasts/<TICKER>.json` from the
per-ticker forecast payload (`srcUrl("forecast", t)`; the SSR forecast-page top-up is dropped, see below). `site.yml` runs it after the data refresh and the
bulls/bears scrape, beside the P/E scrape (one step; each writes only its own files), and
the commit step also stages `public/forecasts`.

- **Selection:** a ticker is scraped if we **last fetched it more than `STALE_DAYS` ago**
  (default 3), processed **stalest-first** (never-fetched = age 0 = front of queue, so new
  arrivals are always picked up on the very next run). `LIMIT` caps the per-run count
  (default 90); `ALL=1` forces everyone. With ~300 tickers and several runs/day, `LIMIT=90`
  rotates through the whole universe in under a day, and no file exceeds ~`STALE_DAYS` old.
  (`site.yml` now overrides to `STALE_DAYS=0`, `LIMIT=300`: the 300 stalest every run.)
  **Earnings window:** a ranked ticker reporting within 2 days either way (`nearEarnings` in
  `scrape-earnings.mjs`, from `public/earnings.json`'s `e` + `recent`; an `e` date up to 2 days back still counts, because the first run of a UTC day reads yesterday's file) is scraped EVERY run, on
  top of `LIMIT` — that is when new reviews land. `scrape-bullbear.mjs` does the same.

- **`PARALLEL`** (default 1; `site.yml` uses 2): a worker pool over the one FlareSolverr.
  CPU-bound, since each request is a headless Chrome — on 90 tickers with 4 CPUs: P1 973s,
  P3 655s, P10 1378s (slower than serial). Clamped to ≥ 1, so a bad value can't start zero workers.
  `scrape-bullbear.mjs` runs BEFORE it, not beside it: both share upstream's rate limit, so side by
  side each ran at half speed and forecasts stayed slow after bulls/bears ended (step ~1511s → ~850s).
  Bulls/bears is capped at 45 min so a hang there can't stop forecasts.

- **⚠️ Age comes from `public/forecasts/_asOf.json`, never from a file's mtime.** Git stores
  no mtimes, so `actions/checkout` stamps every file with the checkout time — an mtime-based
  check makes all 300+ files look seconds old, so nothing is ever refreshed and only
  brand-new tickers get fetched. That silently froze every forecast between 2026-07-24 and
  2026-08-02 while CI ran ~40 times. The `_asOf.json` sidecar (`{ticker: ISO}`, stamped on
  success *and* on an empty result, not on failure) is committed, so it survives checkout.
  `ci/build-reviews-recent.mjs` skips it — it's an object, not an array.
  Guarded by `node ci/test-staleness.mjs`.

- **Output:** `[{ "n": analyst, "f": firm, "st": stars, "r": "Buy|Hold|Sell", "pt": target, "opt": prior|null, "d": "YYYY-MM-DD" }, …]`
- **Failure-tolerant:** per-ticker try/catch, only writes valid non-empty results, `continue-on-error`
  in CI — it can never break the main refresh. Tiny tickers with no ranked analysts simply get no file.

- **⛔ Page fallback DROPPED 2026-11-22.** `scrape-forecasts.mjs` no longer fetches the per-ticker HTML
  forecast page: Cloudflare hard-blocks GitHub runner IPs on it (FlareSolverr: "Cloudflare
  has blocked this request"), tripping the page breaker and the Health gate. Its yield was ~1 ticker
  gaining rows per 8 runs, and the withheld targets it chased are null in the provider's own
  experts API too. A failed payload now carries last run's rows; the hidden-target hold
  (`hiddenAnalysts`) still keeps stored targets. `ci/forecast-html.mjs` (also home of `isChallenge`,
  used by `src-fetch.mjs`) and the page helpers in `forecast-merge.mjs` stay unused for a revival;
  `public/forecasts/_pageTried.json` is no longer read or written. What follows documents the
  dormant page path and the merge rules its code still encodes.

- **Dormant page path — `ci/forecast-html.mjs` + `ci/forecast-merge.mjs`.** The older JSON
  source anonymized a teaser window of rows (name and targets nulled), so on micro caps it
  swallowed whole coverage; the SSR forecast page renders names and targets in full, so it was
  scraped and merged in, with `stars` joined back on firm+date.

  **A revised target renders as two cells joined by an arrow — `"$15" "→" "$0.9"` — and the NEW
  target is the LAST one.** Taking the first `$` publishes the pre-revision figure: that bug
  shipped briefly and wrote `pt=15` for VTGN, a $0.24 stock whose real target is $0.9, i.e.
  +6100% upside on screen. Verified against the API on 35 revised rows: last `$` === `priceTarget`
  35/35, first `$` === `oldPriceTarget` 35/35 — so `opt` comes from the page too, and the first
  fixture (ADCT) had no revised row, which is why the original test passed. `ci/fixtures/vtgn-forecast.html`
  now covers the revised case; keep both.

  **The page is MERGED, not a fallback.** The teaser covered the *freshest* ratings, so the
  JSON path was behind on every ticker, not only the empty ones. BIOA was the shape of it: 9
  real broker ratings, 2 survived, next to a UI label reading "n=9". After the merge: 8 of 9.

  Union rules and precedence live in [`forecast-merge.mjs`](./forecast-merge.mjs), guarded by
  `node ci/test-forecast-merge.mjs`. Keyed on `name|date`, not `firm|date` — two analysts at one
  firm on one date collide there, which is tolerable for the star join and would drop a whole
  rating here. SSR wins `pt`/`opt`/`n`/`f`/`d`/`r` (it is the rendered truth, and the JSON copy
  of those is nulled for exactly the anonymized rows this path exists to recover); JSON wins
  `st`, the only source of stars.

  **Per-ticker pipeline (payload first).** Per ticker: payload.json →
  `forecastsFromPayload` (stars = round(5 × rank, 1)) → `carryStars` from last run's file. The page
  is fetched only when the payload failed or `hiddenTargets` names an analyst whose newest payload
  rating has no target and is newer than our row — once per such rating: its `analystKey|date` is
  recorded in `_pageTried.json` after the fetch and pruned when no longer hidden (`pageNeeded`). A
  payload that parses to 0 rows over a non-empty file counts as failed (`payloadOk`). With a payload, the page adds only analysts or
  newer ratings within 92 days (`missingOf` + `topUpRows`) and payload targets keep priority. Then
  `keepPrevRating`, `carryRecentPrev` (last run's rows for absent analysts within 92 days — ALL of
  them when the payload failed, so a fetch failure never shrinks a file), `keepNewerPrev`,
  `latestPerAnalyst`. A ticker is stamped in `_asOf.json` only when something was fetched.
  Every per-analyst join (dedup, `keepNewerPrev`, `carryStars`, carry, top-up) keys on `who()`: the
  name, or name + firm for "Unknown Analyst" — never name + firm for a named analyst, because
  `keepPrevRating` leaves a stored rating on its old firm and that listed a moved analyst twice.
  Pipeline lines are pinned by `ci/test-forecast-gate.mjs`.

  Measured over all 418 tickers before shipping (Phase 0, writes-nothing):

  | | |
  |---|---|
  | rows | 3976 → **5669 (+42.6%)** — the 8-ticker sample had estimated +24% |
  | tickers gaining rows | 355 / 418 (85%) |
  | tickers getting fresher data | 349 / 418 (83%), median **+16 days**, worst **+349** (ANVS, stuck on 2025-09-03) |
  | tickers losing rows | **0** |
  | malformed rows / target conflicts | **0 / 0** |
  | cost | **+474s, +34 MB** per 90-ticker rotation, measured serially at `PARALLEL=1` (the estimated "+100s floor" was ~5× optimistic) |

  ⚠️ **The row-count guardrail was DROPPED, not implemented.** It proposed comparing
  parsed rows against the page's own "N Wall Street analysts" figure and skipping on mismatch.
  That figure is unusable in both directions: 120 tickers parse *more* than it states (the table
  renders history beyond the consensus window) and 212 parse *fewer* — but that is the provider
  over-counting, not truncation. ALAR states 2 while rendering one analyst whose price target is
  a literal `―` (a Hold downgrade); the parser correctly skips him. Two-sided, the guard would
  have blocked the merge on half the universe. The real protection is structural: a truncated
  FlareSolverr read parses to a valid *prefix*, so under a UNION it can only shrink the gain,
  never the file — which is what the 0-rows-lost result confirms, and why the guard was only
  ever needed under replace semantics.

  `expertRatingsFilteredCount` equals the count of name-null experts (verified across 21
  payloads, zero mismatches) — it is both the gate and the alarm: **if it ever exceeds 4 real
  brokers, the teaser window has widened and will start eating mid-caps.** Gating on it keeps
  the 260 KB page fetch and the brittle HTML parsing away from the ~300 healthy tickers.
  The parser anchors on the analyst-profile slug and on column order, never on class names
  (the provider ships obfuscated per-build hashes). Guarded by `node ci/test-forecast-html.mjs`
  against a real trimmed ADCT page; if the markup moves, that test fails and the parser
  returns `[]` — a stale file, never a corrupt one.

## Upside / Risks — automated ✅

`ci/scrape-bullbear.mjs` refreshes `public/bullbear/<TICKER>.json` (the AI Upside /
Risks thesis) from the **analysis payload** (`srcUrl("analysis", t)`; plain fetch first,
FlareSolverr on a challenge — `ci/src-fetch.mjs`), using the
**same selection logic as the forecast scrape** — `STALE_DAYS` staleness, stalest-first,
`LIMIT` (default 90), `ALL=1` to force everyone. Age comes from the `asOf` field already
stored **inside** each `<T>.json` (no sidecar needed here), never from mtime — see the
warning under Analyst forecasts for why. `site.yml` runs it
before the forecast backfill (`scrape-pe.mjs` runs beside both), and the commit step stages `public/bullbear`.

- **Why the payload, not the HTML page:** Cloudflare hard-blocks GitHub runner IPs on HTML pages
  (FlareSolverr: "Cloudflare has blocked this request") while the JSON payload keeps passing.
- **Shape** (parser: `ci/bullbear-payload.mjs`): `models.stocks_extra[]` holds several tickers;
  pick `_id === T`, then `aiAnalysis.keyPoints[]` = `{ sentiment: "bullish"|"bearish", title,
  description }` (typically 3 + 3; same text the page showed, headings not title-cased). The file
  is ~1.9 MB per ticker. Guarded by `node ci/test-bullbear-payload.mjs` against a trimmed real AAPL
  payload (`ci/fixtures/outlook-aapl-keypoints.json`).
- **Output shape:** `{ "bull": [{ "t": "title", "b": "body" }, …], "bear": [ … ], "asOf": "YYYY-MM-DD" }`
  (`asOf` = the date we last refreshed the ticker, shown next to the panel headline; the payload
  carries no content date of its own).
- **Failure-tolerant, but never silent:** a body with no JSON, no `stocks_extra`, or no entry for the ticker (challenge
  page, error body, reshape) **throws** and counts as `failed`; a ticker with no keyPoints is
  `empty`. Per-ticker try/catch, only writes non-empty results, `continue-on-error` in CI.
  A full run (not `ONLY`) of ≥10 tickers that writes nothing prints a `::warning::` and exits 1.

## Sector average P/E — automated ✅

`ci/scrape-sectors.mjs` writes `src/data/sectors.json` — the average **trailing and forward**
P/E per sector — from Finviz's sector groups table. `site.yml` runs it after the reviews feed;
the commit step's existing `src/data` glob already stages it.

- **Source (verified):** `https://finviz.com/groups.ashx?g=sector&v=110&o=name` — one
  unauthenticated GET per run (~60 KB), no key. Finviz is Cloudflare-fronted, so CI routes it
  through the existing FlareSolverr for runner-IP safety; plain `fetch` works locally
  (`node ci/scrape-sectors.mjs`).
- **Taxonomy is free.** Finviz's sector names normalize onto the app's own vocab through
  `keep.mjs`'s `sectorName()` with no mapping table — `Real Estate` → `RealEstate`,
  `Consumer Cyclical` → `ConsumerCyclical`, all 11 map. The provider's **`General`** catch-all
  (~15 tickers) has no Finviz counterpart and gets no entry; `StockModal` renders "—".
- **Output:** `{ "asOf": "YYYY-MM-DD", "sectors": { "Technology": { "pe": 34.77, "fpe": 25.53 }, … } }`
- **Parsing is header-anchored,** not fixed-offset: the script finds the `No. | Name | Stocks`
  header run and reads P/E and Fwd P/E at whatever offset the header says, so a Finviz column
  reshuffle moves the reads with it. It anchors on that run specifically because the page's
  filter dropdowns also contain bare `Name` / `P/E` options that a plain `indexOf` hits first.
- **Failure-tolerant:** a run parsing fewer than 8 sectors throws instead of writing, results
  merge over the previous file (a fetch occasionally returns without the first data row), and
  the step is `continue-on-error` — it can never block the deploy.
- **Self-check:** `CHECK=1 node ci/scrape-sectors.mjs` exercises the parse against a fixture
  (column offsets, header reshuffle, `-` → `null`, dropdown decoys). No test framework, same
  posture as `node ci/keep.mjs`.

## P/E history — automated ✅

`ci/scrape-pe.mjs` writes `public/pe/<T>.json` — `{ asOf, pts: [[date, pe|null, loss?], …] }`,
5 years of weekly trailing P/E — for the stock modal's P/E chart (`src/components/PeHistory.tsx`).
A third element marks why a week has no value: `1` trailing earnings ≤ 0 (drawn as an
"Unprofitable" strip along the bottom), `2` P/E above 1000× (an "Over 1000×" strip along the top).
200–1000× is a real value: the chart switches to a log axis once a stock passes 200×, so those
weeks are drawn and counted in the median/range instead of hidden (it was a 200× cut-off once,
which left a stock at 244× for two years with no line and a median from the years before).

- **Cache, committed: `ci/cache/pe/<T>.json`** `{ cik, closes, ca, eps, peq, reports, secAt }`.
  - `closes`: 5Y weekly closes from CNBC's bars (`worker/bars.js`, shared with the Worker's
    `/bars`), refetched every 7 days (`ca` = when; at most `CLOSES_PER_RUN`=60 tickers a run) so a
    split after the first fetch can't leave stale pre-split closes (it did: LGVN 10×, TRNR 7×).
    **Split-adjusted only**: CNBC's `adjusted` also back-adjusts spin-offs and special dividends
    (CTVA 6.665×) while Finnhub's EPS isn't, so `splitOnlyCloses` combines `adjusted` +
    `unadjusted`. CNBC stamps weeks on Sunday; they are shifted to Monday, the stamp every
    TD-era cache already uses. CNBC needs a browser User-Agent (403 otherwise). Twelve Data is
    only the fallback for a ticker with no closes at all. Every run then writes this week's
    close from `src/data/stocks.json` (`px`) into the Monday-stamped bar.
  - `eps` / `peq`: Finnhub `series.quarterly.eps` / `series.quarterly.peTTM`, on rotation.
  - `reports`: quarter end → announcement date from SEC EDGAR (`ci/sec-reports.mjs`). Fetched
    when a quarter has none; never re-fetched once known. A quarter still undated 120+ days
    after it ended keeps the 35-day guess for good.
- **Every run** recomputes every ticker's chart from its cache (offline), so all charts follow the
  latest price; only the rotation (`LIMIT=60`, `STALE_DAYS=3`) spends API calls.
- **Maths:** `src/peHistory.ts`, imported straight into the script (Node type stripping) — the
  same module the app uses live for off-universe tickers. One TTM EPS per quarter:
  - US filers: sum of 4 consecutive quarters (adjacent ends ≤ 120 days apart; a quarter Finnhub
    lists twice, under fiscal and calendar ends, counts once). Split-adjusted on both sides.
  - Foreign filers (home-currency EPS per ordinary share: TSM TWD, ASND EUR, ONON CHF): when the
    sum is >7% off the TTM implied by Finnhub's quarterly `peTTM`, use the implied one
    (quarter-end close ÷ `peTTM`), per quarter so FX drift is followed. Banks with no EPS series
    (BAC) use the implied one too.
  - Each quarter counts from its **announcement date** (`reports`, matched within a week of the
    quarter end), else 35 days after quarter end; judged at each weekly bar's Friday close.
  - A TTM ≤ 0 is a loss week; > 1000× is an over-1000× week; no quarter for 200+ days or a P/E
    under 3× is a plain gap. A chart needs ≥ 26 weeks with a value or over 1000×.
  - A weekly close that halves or doubles with no new quarter (a spin-off: CTVA 78.52 → 11.92)
    blanks the chart until the next report, instead of a fake P/E collapse.
  - A foreign filer's implied TTM more than 1.5× off its currency-adjusted sum is one bad
    Finnhub `peTTM` row (ONON Q3-24) — the adjusted sum wins.
- **Report dates (`ci/sec-reports.mjs`):** `data.sec.gov/submissions/CIK….json` (+ older pages for
  heavy filers like BAC, ≤ 30), decided **per quarter** (some filers moved from 6-K to 10-Q):
  - Quarter has a 10-Q/10-K → the first 8-K item 2.02 between quarter end and that filing (a
    preliminary release counts). Item 2.02 is also used for non-results (ABBV's IPR&D heads-up,
    FANG's realized prices, HOOD's monthly metrics, recasts, spin-offs), so with 2+ candidates
    each filing is read and must carry results wording ("not been finalized" alone doesn't
    count). None does → the one closest to the 10-Q; no 2.02 → the 10-Q/10-K date.
  - Else 6-K → the earliest 6-K ≥ 250KB whose period is the quarter end and ≥ 3 days before
    its filing date (most 6-Ks carry their filing date as the period). None → the 35-day guess
    (BABA).
  - Accepted ≥ 16:00 ET counts from the next day; `/A` amendments ignored. Needs a User-Agent
    with a contact (`SEC_USER_AGENT`), throttled under 5 req/s.
- **Index `public/pe/_asOf.json`** `{ T: { a, ok, err?, n?, wait? } }`, also read by the app: `ok` →
  chart; missing / `err` (fetch failed, retried first with doubling backoff) / `wait` (has
  earnings, price history still to come) → the chart says "updating"; `ok:false` → no P/E history.
  Ranked tickers never compute live in the browser.
- **Gates:** each series is checked before it is written (one bad ticker is skipped, not the whole
  data commit); a ticker that loses its history has its chart file deleted; `ci/test-pe-files.mjs` checks every shipped file and that the index never claims a
  missing file; `ci/test-sec-reports.mjs` covers the date picking.

## Next earnings dates — automated ✅

`ci/scrape-earnings.mjs` writes `public/earnings.json` — `{ asOf, e: { T: [date, hour] } }`, each
company's NEXT report (`hour`: `bmo` before open, `amc` after close, `""` not announced). The stock
modal fetches it once per page load and shows the line under the company name.

- **Source:** Finnhub `/calendar/earnings?from&to` (free key, no symbol → every company in the
  window). Answers are capped at **1500 rows**, so the next 120 days are asked a week at a time and
  a window that comes back full is halved and re-asked (~18 calls a run, paced at ~1/s).
- **The bulk answer is incomplete on the free plan** (2026-10-14 listed 16 companies, not TSMC).
  So each RANKED ticker it missed is then asked on its own (~50 calls, ~1 min). Foreign companies
  answer under their home listing (`2330.TW` for TSM, `ARGX.BR` for ARGX) and are filed under the
  ticker asked. ~40 ranked tickers still have no date — Finnhub has none (new listings, micro-caps).
- **Every listed company is kept**, not just the ranked set — the modal opens for any ticker the
  search finds. ~5,000 companies, ~130KB.
- **A thin run never overwrites:** under 500 companies (bad key, reshaped payload) throws and the
  previous file stays. The app drops dates already past, so a day-old file is still right.
- `ci/test-earnings.mjs` guards the merge (earliest date wins, past dates dropped), that the
  windows tile the horizon with no gap, and the committed file's shape.

## Company profile — names, sector, description ✅

None of `n`, `ln`, `sec`, `desc` is read from the provider; the mappers leave them undefined, so a saved
value carries until one of these replaces it. State lives in `src/data/profiles.json` (never bundled).

**`ci/profiles.mjs`** runs inside every writer of `stocks.json` (both refresh scripts and the lite
`track-requests.mjs`), right after `applyPrices`:
- **Name:** a saved name never changes, so a company that renames itself keeps its old one here. A new
  ticker gets CNBC's (`displayName` strips "Inc.", "Class A"…), else FinanceDatabase's, else the SEC's.
- **Legal name (`ln`, search only):** the SEC's ticker map, one request per run.
- **Sector:** [FinanceDatabase](https://github.com/JerBouma/FinanceDatabase) (MIT), joined by ticker, with
  the CIK deciding when a symbol was reused or renamed (so no join while the SEC is down). 602 of 602 joined on 2026-12-30. The file is ~20 MB, so
  it is downloaded only for a new ticker, a blank field (once a day) or a monthly re-join, and only our
  tickers' sectors are stored. Every change is logged as `sector changes:`. A miss never blanks a sector.
- **Description:** only a blank one, with FinanceDatabase's summary, so a new ticker has text at once.

**`ci/company-profile.mjs`** (site.yml, after the post, before themes and TL;DRs) writes the real ones: the
opening ~10,000 characters of the latest 10-K's Item 1 or 20-F's Item 4 → one 60-110 word paragraph by the
posts' AI model, checked by `sanitizeDesc` (every number must be in the filing; no stock talk, `$` or `%`).
It is asked once per filing; from 11 months after a filing the SEC is checked weekly for the next. No usable
section (40-F, a report that only cross-references, no annual filing yet) or a rejected reply falls back
to FinanceDatabase's summary.
- **Safety switch: `APPLY_AI_DESCRIPTIONS`** in site.yml, `"false"` by default. While off, it writes up to 20
  into `profiles.json` (`src` = the form, `acc` = the filing) and stops; the site is unchanged. Read
  them, then set `"true"`: all stored ones go live and the backfill continues. To redo a bad batch after
  changing the prompt, delete those entries' `checked`, `seen`, `src` and `desc`.
- **Budget (estimated, not measured):** ~98 neurons per description (2,500 tokens in, 150 out) + ~22 for the
  TL;DR and theme re-asks = ~120. `PROFILE_MAX_CALLS` 4 × 6 runs = ~2,900 a day beside the posts' ~6,200, of
  10,000. That is 24 a day: ~25 days for ~600 companies.
- `ci/test-profiles.mjs` covers all of it and vets the committed file in the data gate.

## Sector themes (Quantum Computing) — automated ✅

`ci/classify-themes.mjs` asks the posts' AI provider (`ci/provider.mjs`, temperature 0) one
yes/no question per company per theme — "is this its CORE business?" — from its name and
description. Verdicts live in `ci/cache/themes.json` (`{ theme: { T: [hash, 0|1] } }`); the
app reads the "yes" lists from `src/data/themes.json` and offers each non-empty theme as an
extra Sector option (`lib.ts` `inSector`).

- **Asked once.** A company is re-asked only when its name/description hash changes, so a
  normal run costs 0-5 calls. A backfill is capped at `THEMES_MAX_CALLS` (150) a run and runs
  after the post, so the post keeps first claim on the free daily neurons.
- **No hand-kept lists.** A wrong verdict is fixed by sharpening the theme's definition in
  `THEMES`, not by exceptions. Verdicts are cached per description, not per definition, so a
  definition change needs a one-time re-judge of the cached companies (or a cleared cache).
- **Quantum Computing** = core quantum businesses, plus companies that build and run their own
  quantum computers (Alphabet, IBM). Cloud resellers of others' hardware (Amazon, Microsoft) and
  software-only players (NVIDIA) are out.
- **An unclear answer is not a verdict** — it is asked again next run.
- `ci/test-classify-themes.mjs` + `src/themes.check.ts` guard the parsing, the re-ask rule,
  and that the filter matches members sitting in other sectors.

## Recent reviews feed (New Arrivals) — automated ✅

`ci/build-reviews-recent.mjs` reads the forecast files on disk and writes
`public/reviews-recent.json` — the newest analyst review per ticker whose date is within
`RECENT_DAYS` (default 7): `{ generatedAt, days, items: [{ t, n, f, r, pt, opt, d, keys }] }`.
`keys` lists every review of that ticker in the window, for the push Worker (`worker/push.js`).
New Arrivals loads this one small file (instead of hundreds of forecast files) to surface
stocks with a fresh review. `site.yml` runs it after the scrapes and commits the JSON. The
`n|f|d|r|pt` fields match `reviewAlerts.reviewKey`, so clicking a review row opens the stock's
Analyst Forecasts and highlights that exact row.

<!-- BEGIN: Tests (ci/run-tests.mjs + .github/workflows/tests.yml) -->

## Tests — run on every push ✅

**One command, the same one CI runs:**

```
npm test          # === node ci/run-tests.mjs
```

Needs **Node ≥ 22.18** locally (see *Node version* below). No test framework and no test
dependency — every check is a plain script that asserts with `node:assert` (or a local
`eq()` helper) and exits non-zero when unhappy. `ci/run-tests.mjs` only finds them, runs
each in its own child process, and turns "one exited 1" into "the job is red". Nothing
touches the network; the only writes are to `node_modules/.tmp/checks/`.

### What it discovers

Discovery is by **pattern, never a hardcoded list** — drop in a new check and it runs, with
no edit to the runner:

| Pattern | How it runs |
|---|---|
| `ci/test-*.mjs` | directly, on the current Node |
| `src/*.check.ts` | one `tsc` pass into `node_modules/.tmp/checks/` first, then the emitted `.js` |
| `ci/keep.mjs` | the self-check behind its `import.meta.url === file://${process.argv[1]}` guard |

`src/*.check.ts` needs the compile step (not just Node's type stripping) because those files
import their subject **without a file extension** (`from "./lib"`) and one pulls in React +
JSX — Node's resolver cannot do either. The runner uses the repo's existing `typescript`
devDependency with the same flags as the `npx tsc …` line in each file's header comment, plus
a `{ "type": "commonjs" }` marker in the out-dir (the repo root is `"type": "module"`, so
without it Node would parse the CommonJS output as ESM and die on `exports`).

### Two rules beyond pass/fail

1. **A vacuous check is a failing check.** Exit 0 with no output at all, or a source file
   with no assertion in it (commented-out assertions don't count), is reported `FAIL` — a
   gutted test that reads green forever is worse than no test. Exiting 0 with output but no
   `ok`/`pass` line is a softer *suspicious* note, listed in the summary.
2. **A check that cannot execute is not a pass.** See below.

The runner keeps going after the first failure, so one run reports everything that is broken,
and prints a `PASS`/`FAIL` line per file (with assertion count) plus a final tally.

### Node version — why the workflows pin 24, not 20

`ci/test-consensus-direction.mjs` imports `../src/consensus.ts`. Importing `.ts` needs Node's
native type stripping, which shipped **unflagged in 22.18**; on Node 20 the check dies with
`ERR_UNKNOWN_FILE_EXTENSION` and cannot run at all. Both workflows therefore pin
`node-version: 24` (current LTS) — verified: `npm ci`, `npm test`, `npx tsc --noEmit` and
`npm run build` all pass on 24.16.0. Keep the two workflows in step.

On an older local Node the runner detects this via `process.features.typescript` and prints one
actionable line naming the version instead of leaking a resolver stack trace — and **fails**,
rather than quietly skipping the check.

### Where it runs, and what actually blocks a bad deploy

`site.yml` runs the logic checks (`npm test`) before the scrape on every trigger, and the data checks
(`npm run check:data`: the data-reading checks plus `tsc`) after every scrape.

| Step | When | What it can actually catch |
|---|---|---|
| `tests.yml` | every branch + PR (`main` excluded) | logic regressions, as a red X on the commit — the only coverage branches and PRs get, since `site.yml` only triggers on pushes to `main` |
| `site.yml` → "Run all checks (npm test)" | after `npm ci`, **before** the scrapes | broken *code*, before it is allowed to touch the network |
| `site.yml` → "Check data for loss and format errors" (`npm run check:data`) | after the scrapes, **before** the commit and the deploy | broken *data* — the snapshot this run just produced — **and data LOST vs the previous commit** (`test-no-data-loss.mjs`, the data-loss gate) |
| `site.yml` → "Health gate" | last, `if: always()`, **after** the commit and the deploy | a degraded source (health lines, failed scrape steps); red, but the data already shipped |

The ordering is the whole point. The data checks (`test-ai-scale.mjs`,
`test-consensus-direction.mjs`) read `src/data/*.json` **off disk**, so in the pre-scrape run
they are validating the *previous* commit's snapshot. On their own they would have let a
repeat of the ÷10 AI-scale bug be committed to `main` and deployed, going red only on the
next cron run four hours later — with the bad data already live. The refresh commit also
carries `[skip ci]`, so `tests.yml` never sees it either.

Neither gate step has `continue-on-error`, unlike the refresh steps above, which are
deliberately failure-tolerant. Failing the data gate aborts before the commit and before the
deploy, so nothing is written and the last good deploy stays up. Since 2026-11-18 that includes a
data-**loss** finding, which changes the risk profile: a legitimate upstream loss now freezes every
data file until someone acts, and the freeze reinforces itself. The way out is the one-run
`accept_data_loss` input — see *Gates* → *Recovering from a data-loss freeze*.

`main` is excluded from `tests.yml` because `site.yml` runs the identical command on every
push to it — that exclusion is a duplicate-job saving, not a coverage gap.

<!-- END: Tests -->

## Enrich — the AI trio, the queue, and the cost bound

Where `ci/refresh-data-ci.mjs` and `scripts/refresh-data.mjs` top up rows
from the per-ticker forecast payload. This is the only per-ticker source for the
AI score/rating/target on a row the screener did not refresh.

**Why the AI trio overwrites instead of filling.** Rows outside a run's screener pull come from
the universe screener (`rowFromScreener`, which has `src("outlook")`), the analysis
payload (`rowFromOutlook`, `report`), or are **carried** whole from the previous row when
neither answered — and a carried row holds `ai`/`air`/`aipt` verbatim. Nothing else ever re-checks them. Selecting only rows that "need a null filled" made that permanent: a
carried row has both non-null, so it could never be picked, and `fillNulls` cannot overwrite
a non-null anyway. UNP showed "Outperform"/74 for ~10 days (~46 runs) after the provider
downgraded it to Neutral/69. Hence `|| !inPull.has(t)` in the eligibility filter.

`chg` (Day %) had the same problem; since 2026-12-30 `ci/prices.mjs` refreshes it, with `px`, `mc` and
`up`, on every row every run, so enrich no longer touches it.

**Shared, not mirrored.** The queue (`enrichQueue`) and the write (`applyForecast`) live in
`ci/keep.mjs`; both refresh scripts import them and supply only the transport (FlareSolverr
vs Playwright). They each held a copy once, drifted, and silently reproduced a bug the other
had already fixed — `ci/test-enrich.mjs` now fails if either re-inlines the logic.

**Atomicity.** The trio lands whole or not at all — *when there is something to be
inconsistent with*. Field-by-field, a payload with `score` but no `ratingId` ships a fresh 69
beside a stale "Outperform": the exact UNP symptom, at half scale. Note the fix is not simply
"never write a partial trio": the hazard is mixing **epochs**, which needs a stale value
present. On a row whose trio is entirely blank there is nothing to mix, and refusing the write
is strictly worse — `needsFill()` stays true, so the row camps at prio 1 and burns one fetch
every run, forever (this regressed once, on the ~7 permanently-unscored rows). So: a trio
holding any value is all-or-nothing; a blank trio takes whatever the payload has, and the
missing fields keep rendering "—". `applyForecast` returns `trio` / `partial` / `fill` /
`none` so the log distinguishes the two.

**Scale.** The overwrite depends on `forecastFields` emitting `ai` on the screener's 0–100
scale. Reinstate the old `/10` and the overwrite drags every off-pull row onto 0–10, where
the UI's `scoreColor(s.ai, 100)` paints them dark — the fill path already stranded AAPL at
8.2 and TER at 7.8 that way. `ci/test-ai-scale.mjs` guards it; see *AI score scale* below.

**Rotation and the cost bound.** Queue order is oldest-AI-first, and `ea` (enriched-at) is
stamped on **attempt, not success**, so a permanently-dead ticker goes to the back instead of
camping at the head. `ls` cannot serve as that clock — `nextLastSeen` deliberately freezes it
for exactly the off-pull tickers being rotated. `ba` does the same job for the backfill queue.
Worst-case staleness is `ceil(eligible / (ENRICH_LIMIT − sticky))` runs × the 3h cron.
Measured 2026-08-03: 73 off-pull with 9 sticky slots (2 pins by design, 7 rows whose payload
carries no AI report at all) → 31 fresh slots/run → 3 runs ≈ 15h, inside a news cycle.

`ENRICH_LIMIT` is **derived**, not fixed: a fixed 40 could not bound a set growing ~5.7/day,
and the 15h worst case would decay to ~50h within six weeks. Floor 40 for small sets, ceiling
`ENRICH_MAX` (120) because every unit is one FlareSolverr fetch on top of `BACKFILL_LIMIT`.

The ceiling does a second job: it is what makes the staleness `WARNING` reachable. While the
cap was purely `eligible / ENRICH_TARGET_RUNS`, the condition `eligible > cap * runs` was
arithmetically unsatisfiable — a guard that read as protection and was dead code. With the
ceiling it fires above 360 eligible rows, i.e. when rotation really has slipped past target.
`ci/test-enrich.mjs` asserts both the bound and that regression.

## Pulse Score — why an explicit `null` is data, not a miss

The provider emits a null score as a **real value** meaning "this stock has no Pulse Score".
Verified live: ASTI and BCDA both returned the full score object with
`"score": null`, while GOOGL came back 10 and DNLI 6 from the very same shape. So the mappers key
off the **presence of the key**, not the nullness of the value. Today's rule, in `ci/keep.mjs`:

| Source | Explicit "no score" → `ss: null` | Reshaped → `undefined` (carry `prev.ss`) |
|---|---|---|
| screener / universe (`rowFromScreener`) | `src("scoreData")`: null, or the object with `src("score")`: null | object absent, not an object, or without the `src("score")` key |
| analysis payload (`rowFromOutlook`) | `src("stockScore")`: null, or the object with `value: null` | `src("stockScore")` absent, not an object, or without `value` |

A plain `?? prev.ss` collapses "no score" and "payload reshaped" into a single "carry", which
resurrects the last known number and serves it as if freshly read. ASTI stayed frozen at
`ss: 2` from 2026-07-23 across 7 market-moving runs and could never recover to "—" while it
stayed off the screener list.

**The trade-off, stated deliberately.** If the provider ever drops the score object entirely
or renames its score key, every keep-path ticker silently holds its previous `ss`. That is the safe
side of the line: a vanished field is a *scraper bug*, not a data change, and freezing beats
blanking 350 rows on our own parse error. An explicit null is the opposite — it *is* the data,
so we fail visibly and render "—". An explicitly `null` *object* is "no score" too (`ss: null`),
on both sources — the old in-pull mapper always wrote it that way.

A wholesale screener failure cannot quietly blank the file either — the row-count guard in
`refresh-data-ci.mjs` aborts before anything is written — and a garbage per-ticker response
cannot reach the row, since both refresh scripts accept a backfill row only through
`refreshedRow` (null when the source had no row for the ticker) and otherwise carry the whole
previous row. Mass withdrawals are bounded by the data-loss gate (`ss`: more than 10 rows
value → null in one run fails the DATA GATE).

## AI score scale

`ai` is 0–100 on **both** sources. `report.score` verified live at TER 71 / AAPL 75 / NVDA 79,
the same scale as the screener's `src("outlook")`.overallScore (live spread 39–85). `aipt` is a
price target in dollars, not a score — TER 406 vs px 367.69, AAPL 348 vs 308.91, NVDA 223 vs
200.75. Neither is rescaled.

A `/10` in `forecastFields` once wrote the two pinned rows on a 0–10 scale (TER 7.8 for a real
71) and went unnoticed for 58 commits, because that path only ever ran for pins — exactly two
rows of 344 — and one small number in isolation is indistinguishable from a genuinely low
score. `fillNulls` could not self-heal them either, since it never overwrites a non-null; the
enrich overwrite pass is what repaired them.

`aiScaleError` encodes the detectable signal — the **mixture** — with one stated assumption:
**no ticker legitimately scores ≤ 10 on the 0–100 scale.** Of 344 non-null rows the real
spread is 39–85 and the 1st percentile is 41; nothing has ever come in under 30. If the provider
ever publishes a genuine single-digit score this trips. That is the deliberate cost of a check
that cannot be fooled.

Two rejected alternatives, so they don't get re-proposed:

- **A max/min ratio.** False-positives on any legitimately wide spread — 8 → 85 is a ratio of
  10.6 and perfectly valid data.
- **Lowering the `floor` argument "to be careful."** It is the low/high split point, so
  lowering it *silences* the guard: at `floor: 5`, 7.8 and 8.2 count as high and the original
  bug passes. Raising it tightens. `ci/test-keep.mjs` pins this footgun with explicit
  assertions.

`ci/test-ai-scale.mjs` points the guard at the data we actually ship, and carries a positive
control derived from the shipped rows — rescale one by `/10` and the guard must name it — so
neutering `aiScaleError` to `return null` cannot make the file pass silently.

