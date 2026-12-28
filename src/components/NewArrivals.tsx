import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { reviewKey } from "../reviewAlerts";
import { useStocks } from "../stocks";
import type { Stock } from "../types";
import { addedInfo, agoLabel, consLabel, DATE_LOCALE, firstSeen, fmtPx, LIST_LABEL, NEW_WINDOW_DAYS } from "../lib";
import type { Mark, MarkEntry } from "../watchlist";
import ThumbMark from "./ThumbMark";
import { LivePx } from "../LivePx";
import { warmChart } from "../warmChart";

const pctS = (v: number | null | undefined, dp = 1): string =>
  v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(Math.abs(v) >= 100 ? 0 : dp) + "%";

const fmtDate = (iso: string): string => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(DATE_LOCALE, { month: "short", day: "numeric" });
};

/** Why a stock joined a list, in one short line (list keys from the pipeline:
 *  u = the 120 biggest analyst upsides, s = the 120 best Pulse Scores, a = top 10% AI score). */
function shortReason(k: string, s: Stock): ReactNode {
  if (k === "u") return <>One of the biggest upsides we track</>;
  if (k === "s") return <>Pulse Score <b>{s.ss ?? "—"}/10</b>, among the top 120</>;
  if (k === "a") return <>AI score <b>{s.ai ?? "—"}</b>, in the top 10%</>;
  return LIST_LABEL[k] ?? k;
}

interface ReviewItem {
  t: string;
  n: string | null; // analyst
  f: string | null; // firm
  r: string | null; // Buy/Hold/Sell
  pt: number | null; // new target
  opt: number | null; // prior target (shows "old → new")
  d: string; // review date
}

// What's new filter chips. A review's direction comes from its own target move (opt → pt) and rating word.
type FilterKey = "all" | "raised" | "cut" | "buy" | "hold" | "joined";
const FILTER_KEYS: FilterKey[] = ["all", "raised", "cut", "buy", "hold", "joined"];
const FILTERS: Record<FilterKey, { label: string; short: string; test: (r: ReviewItem | null, joined: boolean) => boolean }> = {
  all: { label: "All", short: "All", test: () => true },
  raised: { label: "Target raised", short: "Raised", test: (r) => !!r && r.opt != null && r.pt != null && r.pt > r.opt },
  cut: { label: "Target cut", short: "Cut", test: (r) => !!r && r.opt != null && r.pt != null && r.pt < r.opt },
  buy: { label: "Buy ratings", short: "Buy", test: (r) => !!r && /buy|outperform|overweight/i.test(r.r ?? "") },
  hold: { label: "Hold or sell", short: "Hold/Sell", test: (r) => !!r && /hold|neutral|sell|underperform|underweight/i.test(r.r ?? "") },
  joined: { label: "Joined our lists", short: "Joined", test: (_r, joined) => joined },
};

interface NewArrivalsProps {
  onOpen: (s: Stock, list?: Stock[]) => void;
  onOpenReview: (s: Stock, list: Stock[], key: string) => void; // opens the forecast view + glows this review
  marks: Record<string, MarkEntry>;
  onMark: (t: string, v: Mark) => void;
}

function startOfToday(): number {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}

export default function NewArrivals({ onOpen, onOpenReview, marks, onMark }: NewArrivalsProps) {
  const STOCKS = useStocks();
  // recent analyst reviews across the screener, from the CI-built feed
  const [reviews, setReviews] = useState<Record<string, ReviewItem>>({});
  useEffect(() => {
    let cancelled = false;
    fetch(`${import.meta.env.BASE_URL}reviews-recent.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j || !Array.isArray(j.items)) return;
        const m: Record<string, ReviewItem> = {};
        for (const it of j.items as ReviewItem[]) m[it.t] = it;
        setReviews(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // unified arrivals: newly-listed stocks and/or stocks with a fresh review, newest first
  const items = useMemo(() => {
    const day = (iso: string) => Date.parse(iso.slice(0, 10) + "T00:00:00") || 0;
    type Row = { s: Stock; info: ReturnType<typeof addedInfo>; review: ReviewItem | null; when: number };
    const byT = new Map<string, Row>();
    for (const s of STOCKS) {
      const info = addedInfo(s.t);
      if (info) byT.set(s.t, { s, info, review: null, when: day(info.date) });
    }
    for (const t of Object.keys(reviews)) {
      const s = STOCKS.find((x) => x.t === t);
      if (!s) continue;
      const rev = reviews[t];
      const ex = byT.get(t);
      if (ex) {
        ex.review = rev;
        ex.when = Math.max(ex.when, day(rev.d));
      } else {
        byT.set(t, { s, info: null, review: rev, when: day(rev.d) });
      }
    }
    return [...byT.values()].sort((a, b) => b.when - a.when || (b.s.up ?? -Infinity) - (a.s.up ?? -Infinity));
  }, [reviews, STOCKS]);
  const listStocks = useMemo(() => items.map((x) => x.s), [items]);

  // the filter row: each chip counts what it would show
  const [flt, setFlt] = useState<FilterKey>("all");
  const counts = useMemo(() => {
    const c = {} as Record<FilterKey, number>;
    for (const k of FILTER_KEYS) c[k] = items.filter((x) => FILTERS[k].test(x.review, x.info != null)).length;
    return c;
  }, [items]);
  const shown = useMemo(() => items.filter((x) => FILTERS[flt].test(x.review, x.info != null)), [items, flt]);

  // local midnight of today; moves on at the next midnight (and when a sleeping tab wakes),
  // so a tab left open overnight never shows yesterday's rows as "Today"
  const [today, setToday] = useState(startOfToday);
  useEffect(() => {
    const t = setTimeout(() => setToday(startOfToday()), today + 86400000 - Date.now() + 1000);
    const wake = () => document.visibilityState === "visible" && setToday(startOfToday());
    document.addEventListener("visibilitychange", wake);
    return () => { clearTimeout(t); document.removeEventListener("visibilitychange", wake); };
  }, [today]);

  // newest first, split into Today / This week / Earlier so the page reads like a short news list
  const groups = useMemo(() => {
    const week = today - 6 * 86400000;
    const gs = [
      { key: "today", label: "Today", rows: shown.filter((x) => x.when >= today) },
      { key: "week", label: "This week", rows: shown.filter((x) => x.when < today && x.when >= week) },
      { key: "older", label: "Earlier this month", rows: shown.filter((x) => x.when < week) },
    ];
    return gs.filter((g) => g.rows.length > 0);
  }, [shown, today]);

  // sections folded shut by the reader (all start open), like the Best page
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) =>
    setShut((prev) => {
      const n = new Set(prev);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const allShut = groups.length > 0 && groups.every((g) => shut.has(g.key));
  // jump to a section from the top of the page, opening it if it was folded
  const goTo = (k: string) => {
    setShut((prev) => {
      if (!prev.has(k)) return prev;
      const n = new Set(prev);
      n.delete(k);
      return n;
    });
    setJump(k); // scrolled once the section has rendered open (effect below)
  };
  // a long page: past a screen and a half, a light arrow takes it back to the top
  const [toTop, setToTop] = useState(false);
  useEffect(() => {
    const on = () => setToTop(window.scrollY > 1200);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  const goTop = () => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  };
  const [jump, setJump] = useState<string | null>(null);
  useEffect(() => {
    if (!jump) return;
    setJump(null);
    const el = document.getElementById(`nw-${jump}`);
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [jump]);

  return (
    <div className="bob">
      <header className="bob-masthead">
        <h2 className="bob-title">What's new</h2>
        <p className="bob-dek">New analyst ratings, and stocks that just joined our lists, from the last {NEW_WINDOW_DAYS} days.</p>
        <div className="bob-counts">
          <span>
            <b>{items.filter((x) => x.review).length}</b> new analyst ratings
          </span>
          <span>
            <b>{items.filter((x) => x.info && !x.review).length}</b> joined our lists
          </span>
        </div>
      </header>

      {items.length > 0 && (
        <div className="nf-bar" role="group" aria-label="Show">
          {FILTER_KEYS.filter((k) => k === "all" || counts[k] > 0).map((k) => (
            <button key={k} type="button" className={`nf-chip${flt === k ? " on" : ""}`} aria-pressed={flt === k} onClick={() => setFlt(k)}>
              <span className="nf-l">{FILTERS[k].label}</span>
              <span className="nf-s" aria-hidden="true">{FILTERS[k].short}</span>
              <span className="nf-n">{counts[k]}</span>
            </button>
          ))}
        </div>
      )}

      {groups.length > 1 && (
        <nav className="nw-jump" aria-label="Go to section">
          <span className="nw-jl">Go to</span>
          {groups.map((g) => (
            <button key={g.key} type="button" className="nw-jb" onClick={() => goTo(g.key)}>
              {g.label} <span className="nw-jn">{g.rows.length}</span>
            </button>
          ))}
          <button
            type="button"
            className="nw-jall"
            onClick={() => setShut(allShut ? new Set() : new Set(groups.map((g) => g.key)))}
          >
            {allShut ? "Expand all" : "Collapse all"}
          </button>
        </nav>
      )}

      {items.length === 0 ? (
        <div className="bob-empty">No new names this month.</div>
      ) : (
        groups.map((g) => {
          const isShut = shut.has(g.key);
          return (
          <section key={g.key} id={`nw-${g.key}`} className={`bc-grp nw${isShut ? " shut" : ""}`} aria-label={g.label}>
            <div className="bc-head">
              <button
                type="button"
                className="bc-toggle nw-h"
                aria-expanded={!isShut}
                aria-controls={`nw-strip-${g.key}`}
                onClick={() => toggle(g.key)}
              >
                <span className="bc-gl">{g.label}</span>
                <span className="bc-gn">{g.rows.length}</span>
                <svg className="bc-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={isShut ? "M6 9l6 6 6-6" : "M6 15l6-6 6 6"} />
                </svg>
              </button>
            </div>
            {!isShut && (
            <div className="bc-strip" id={`nw-strip-${g.key}`}>
              {g.rows.map(({ s, info, review }) => {
                const lists = firstSeen(s.t)?.l ?? [];
                const raised = !review || review.opt == null || review.pt == null || review.pt >= review.opt;
                const open = () => (review ? onOpenReview(s, listStocks, reviewKey(review)) : onOpen(s, listStocks));
                return (
                  <div
                    key={s.t}
                    role="button"
                    tabIndex={0}
                    className="bc-card nc-card"
                    {...warmChart(s.t)}
                    onClick={open}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        open();
                      }
                    }}
                    aria-label={`Open ${s.t}, ${s.n}`}
                  >
                    <div className="bc-top">
                      <div className="bc-id">
                        <b>{s.t}</b>
                        <span title={s.n || undefined}>{s.n}</span>
                      </div>
                      <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                        <ThumbMark split ticker={s.t} mark={marks[s.t]} onMark={(v) => onMark(s.t, v)} />
                      </div>
                    </div>

                    {review ? (
                      <div className="nc-ev rate">
                        <span className="na-tag rate">New analyst rating</span>
                        <span className="nc-line">
                          {review.r && <b className={`na-r ${/sell/i.test(review.r) ? "dn" : /buy/i.test(review.r) ? "up" : ""}`}>{review.r}</b>}
                          {review.pt != null &&
                            (review.opt != null && review.opt !== review.pt ? (
                              <>{review.r ? " · " : ""}target <s>{fmtPx(review.opt)}</s> → <b className={raised ? "up" : "dn"}>{fmtPx(review.pt)}</b></>
                            ) : (
                              <>{review.r ? " · " : ""}target <b>{fmtPx(review.pt)}</b></>
                            ))}
                        </span>
                        <small className="nc-meta">{review.f || review.n || "Analyst"} · {fmtDate(review.d)}</small>
                      </div>
                    ) : info ? (
                      <div className="nc-ev add">
                        <span className="na-tag add">Joined our lists</span>
                        <span className="nc-line nc-why">{lists.length ? shortReason(lists[0], s) : "Added to the stocks we track."}</span>
                        <small className="nc-meta">{fmtDate(info.date)} · {agoLabel(info.daysAgo, info.hoursAgo)}</small>
                      </div>
                    ) : null}

                    <div className="bc-nums">
                      <div className="bc-stat">
                        <span className="bc-lab">Upside</span>
                        <span className={`bc-upv${s.up != null && s.up < 0 ? " neg" : ""}`}>{pctS(s.up)}</span>
                        <span className="bc-sub">Target {fmtPx(s.pt)}</span>
                      </div>
                      <div className="bc-stat bc-stat-r">
                        <span className="bc-lab">Price</span>
                        <span className="bc-pxv"><LivePx t={s.t} px={s.px} track /></span>
                        <span className={`bc-sub bt-chg${s.chg != null && s.chg < 0 ? " neg" : ""}`}>{pctS(s.chg, 2)} today</span>
                      </div>
                    </div>

                    <dl className="bc-foot">
                      <div><dt>Analysts</dt><dd>{consLabel(s.con)}</dd></div>
                      <div className="bc-stat-r"><dt>Pulse · AI</dt><dd>{s.ss != null ? `${s.ss}/10` : "—"} · {s.ai ?? "—"}</dd></div>
                    </dl>
                  </div>
                );
              })}
            </div>
            )}
          </section>
          );
        })
      )}
      {toTop && (
        <div className="nw-totop-wrap">
          <button type="button" className="mkm-totop nw-totop" aria-label="Back to top" onClick={goTop}>
            <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M8 13V3.5M3.5 8 8 3.5 12.5 8" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>
        </div>
      )}
    </div>
  );
}
