# UX and copy overhaul — decisions (2026-12-12)

Owner-approved, one question at a time. Item numbers follow the owner's list.

| # | Area | Decision |
|---|------|----------|
| 1 | Header line | `Tracking 588 of 5,330 US stocks · ● Updated 3 hours ago ⓘ` (exact time on hover) |
| 2 | WhatsApp preview | Homepage only: 180px icon so WhatsApp shows a small thumbnail. Stock links keep their large image |
| 3 | View tabs | `Analyst Top Stocks` / `Best Pulse Score` / `Top AI picks` |
| 4 | Filters toggle | Full-width bordered bar, `Filters (n)` + rotating chevron; when collapsed, active filters show as removable chips |
| 5 | Rank + thumbs | `#` → `Rank ⓘ`. Thumbs move to a narrow column left of the table: one icon, click opens a 👍/👎 popover, shows only the chosen one |
| 6 | ⓘ icons | Everywhere (columns, tabs, filters, Fear & Greed, modal stats). Hover on desktop, tap on mobile. Texts below, approved first |
| 7 | Pulse | Column `Pulse Score ⓘ`, value `7/10`, colour scale 8–10 green / 4–7 neutral / 1–3 red |
| 8 | Include/exclude | Drop Only/Not. Click a value = include; small `exclude` on the right of each row; excluded = struck through, red. Sector AND analyst rating |
| 9 | Row affordance | Whole row highlights on hover with `Details ›` at the end, plus a permanent `›` after the ticker. No tooltip |
| 10 | Filter labels | Labels sit outside the controls: `Sector [Communication Services ▾]`, `Analyst rating [Any ▾]`, `Company size ⓘ Any / $300M+ / $2B+ / $10B+`. Fix `CommunicationServices` spacing. `16 stocks`, `Clear filters` |
| 11 | Your ratings | Replace All/Liked/Disliked/Reviewed/Not seen with "Show stocks you" + three multi-select chips: `Liked`, `Disliked`, `Haven't rated`. None = all |
| 12 | Layout | Filters bar above the tabs; tabs attach to the table top |
| 13 | Fear & Greed | Header button named `Market mood ⓘ` with value, label and chevron, hover state. Opens a centred popup: gauge, one-paragraph explanation, zone legend with current zone highlighted (use the app's real thresholds), Share |
| 14 | Share + font | Button `Share` sentence case with icon, hover "Send an image and link to this". Headings move from Playfair to Public Sans app-wide |
| 15 | Notifications | Layout A: 32px coloured icon circle · `TICKER · Company` / message · relative time right. No dimming of read items (WCAG AA); unread = blue dot. `Mark all as read`. Copy: "Analyst ratings, targets and scores are now available", "New analyst rating" / "3 new analyst ratings" |
| 16 | Analyst ratings window | Header B: ticker chip + `Company · Sector`, big `Analyst ratings  24`. Columns `Date` (first) · `Analyst` (+firm) · `Track record ⓘ` · `Rating` · `Price target` · `Upside`; every header sorts; no truncation, wider window; header border only while scrolled |
| 17 | All tables | Scroll inside the table, sticky header, count top-right (`24 ratings` / `Showing 50 of 588 stocks`), `Load more` 50 at a time |
| 18 | Earnings + market | Calendar icon carries the date; text `Next earnings report · in 107 days ⓘ`. Market: grey dot `Market closed` (green `Market open`), opening time in the user's local time on hover only |
| 19 | Dates | English everywhere, `Sep 16, 2026` / `Sep 16` (drop device-locale `DATE_LOCALE`) |
| 20 | Stock modal scroll | Sticky section menu (Chart · Scores · Analysts · Fundamentals · About · Upside and risks) with active state + bottom fade "More below" that hides at the end |
| 21 | Upside / risks | Keep the toggle (`Why it could go up · 3` / `What could go wrong · 3`); points get a coloured left border, coloured title, auto-bolded numbers, first sentence + expand. Rewriting provider text = separate project |
| 22 | Copy pass | Glossary below |
| 23 | External links | Three buttons: Apple Stocks, TradingView, Yahoo Finance, each named + external-link icon + hover text; each click asks "Open MANE in …? You'll leave Market Pulse." Stay / Open |
| 24 | Growth | a) signed-out ⭐/👍 opens "Save MANE to your watchlist" sign-in; c) empty watchlist invitation; d) toast after 👍 offering Share |

## Glossary (pending owner approval)

See the table in the conversation; copied here once approved.

Approved with two changes (owner, 2026-12-12): "AI verdict" → **AI recommendation** (ⓘ: "Whether the AI expects the stock to do better than the market (Outperform), about the same (Neutral) or worse (Underperform)."); "Yesterday's close" → **Previous close** (it isn't always yesterday). Column "Today" ⓘ says "since the previous close".
