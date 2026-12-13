import type { ReactNode } from "react";
import ScrollHint from "./ScrollHint";
import { useEffect, useMemo, useState } from "react";
import { reviewKey } from "../reviewAlerts";
import { useStocks } from "../stocks";
import type { Stock } from "../types";
import Info from "./Info";
import { TIPS, secLabel } from "../lib";
import { addedInfo, agoLabel, consLabel, DATE_LOCALE, metricChange, firstSeen, fmtMc, fmtPx, LIST_LABEL, NEW_WINDOW_DAYS } from "../lib";
import { consDir, type ConsDir } from "../consensus";
import { AiScore, Chip, ConsPill, MiniSplit, UpBar } from "./StockTable";
import type { Mark, MarkEntry } from "../watchlist";
import ThumbMark from "./ThumbMark";
import { LivePx } from "../LivePx";
import { warmChart } from "../warmChart";

function symMark(v?: Mark): string {
  return v === "up" ? "mk-up" : v === "down" ? "mk-down" : "";
}


const fmtDate = (iso: string): string => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(DATE_LOCALE, { month: "short", day: "numeric" });
};

/** Why a stock joined a list, in plain words with its own numbers (list keys from the pipeline:
 *  u = the 120 biggest analyst upsides, s = the 120 best Pulse Scores, a = top 10% AI score). */
function joinReason(k: string, s: Stock): ReactNode {
  if (k === "u")
    return s.up != null ? (
      <>Analysts' average target{s.pt != null ? <> ({fmtPx(s.pt)})</> : null} is <b className="up">{Math.round(s.up).toLocaleString()}%</b> above today's price, one of the biggest gaps we track.</>
    ) : (
      <>One of the biggest gaps between analysts' target and the price.</>
    );
  if (k === "s") return <>Pulse Score <b>{s.ss ?? "—"}/10</b>, among the 120 highest.</>;
  if (k === "a") return <>AI score <b>{s.ai ?? "—"}</b>, in the top 10% of the stocks we track.</>;
  return LIST_LABEL[k] ?? k;
}

interface Change {
  k: string;
  o: string;
  n: string;
  dir: ConsDir; // null = direction unknown, render the change with no up/down colour
}

// what moved for this ticker since it was first tracked (baseline in seen.json → current)
function changesFor(s: Stock): Change[] {
  const fs = firstSeen(s.t);
  if (!fs) return [];
  const out: Change[] = [];
  // metricChange lives in ../lib so it can be unit-tested without mounting a component
  const ss = metricChange(fs.ss, s.ss);
  if (ss) out.push({ k: "Pulse Score", ...ss });
  const ai = metricChange(fs.ai, s.ai);
  if (ai) out.push({ k: "AI Score", ...ai });
  // normalise "" to null so an empty consensus doesn't read as a change against null
  const fsCon = fs.con || null;
  const sCon = s.con || null;
  if (fsCon !== sCon)
    out.push({
      k: "Consensus",
      o: consLabel(fsCon), // already renders "—" for null
      n: consLabel(sCon),
      dir: consDir(fsCon, sCon), // null when either side is missing
    });
  return out;
}

// newest analyst review per ticker, from public/reviews-recent.json (built by CI)
interface ReviewItem {
  t: string;
  n: string | null; // analyst
  f: string | null; // firm
  r: string | null; // Buy/Hold/Sell
  pt: number | null; // new target
  opt: number | null; // prior target (shows "old → new")
  d: string; // review date
}

interface NewArrivalsProps {
  onOpen: (s: Stock, list?: Stock[]) => void;
  onOpenReview: (s: Stock, list: Stock[], key: string) => void; // opens the forecast view + glows this review
  marks: Record<string, MarkEntry>;
  onMark: (t: string, v: Mark) => void;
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

      {items.length === 0 ? (
        <div className="bob-empty">No new names this month.</div>
      ) : (
        <ScrollHint>
        <div className="na-wrap">
          <table className="na-table">
            <thead>
              <tr>
                <th className="l na-whath">What happened<Info tip={TIPS.changes} label="What happened" /></th>
                <th className="l">Stock</th>
                <th>Price<Info tip={TIPS.price} label="Price" /></th>
                <th className="l">Analyst rating<Info tip={TIPS.rating} label="Analyst rating" /></th>
                <th>Upside<Info tip={TIPS.upside} label="Upside" /></th>
                <th>Pulse Score<Info tip={TIPS.pulse} label="Pulse Score" /></th>
                <th className="l">AI score<Info tip={TIPS.ai} label="AI score" /></th>
                <th className="l">Sector<Info tip={TIPS.sector} label="Sector" /></th>
                <th>Company value<Info tip={TIPS.mc} label="Company value" /></th>
                <th className="mk c">Yours<Info tip={TIPS.yours} label="Yours" /></th>
              </tr>
            </thead>
            <tbody>
              {items.map(({ s, info, review }) => {
                const chg = changesFor(s);
                const lists = firstSeen(s.t)?.l ?? [];
                const raised = !review || review.opt == null || review.pt == null || review.pt >= review.opt;
                return (
                  <tr
                    key={s.t}
                    className="row-open"
                    {...warmChart(s.t)}
                    onClick={() => (review ? onOpenReview(s, listStocks, reviewKey(review)) : onOpen(s, listStocks))}
                  >
                    <td className="na-what l">
                      {review ? (
                        <>
                          <span className="na-tag rate">New analyst rating</span>
                          <span className="na-line">
                            {review.r && <b className={`na-r ${/sell/i.test(review.r) ? "dn" : /buy/i.test(review.r) ? "up" : ""}`}>{review.r}</b>}
                            {review.pt != null && (
                              review.opt != null && review.opt !== review.pt ? (
                                <>{review.r ? ", " : ""}target {raised ? "raised" : "cut"} <s>{fmtPx(review.opt)}</s> → <b className={raised ? "up" : "dn"}>{fmtPx(review.pt)}</b></>
                              ) : (
                                <>{review.r ? ", " : ""}target <b>{fmtPx(review.pt)}</b></>
                              )
                            )}
                          </span>
                          <small className="na-meta">
                            {[review.n, review.f].filter(Boolean).join(", ") || "Analyst"} · {fmtDate(review.d)}
                          </small>
                        </>
                      ) : info ? (
                        <>
                          <span className="na-tag add">Joined our lists</span>
                          {lists.length === 0 && <span className="na-line">Added to the stocks we track.</span>}
                          {lists.map((k) => (
                            <span className="na-line" key={k}>{joinReason(k, s)}</span>
                          ))}
                          {chg.map((c, i) => (
                            <span className="na-line na-since" key={i}>
                              {c.k} since then: {c.o} → <b className={c.dir ?? ""}>{c.n}</b>
                            </span>
                          ))}
                          <small className="na-meta">Joined {fmtDate(info.date)} · {agoLabel(info.daysAgo, info.hoursAgo)}</small>
                        </>
                      ) : null}
                    </td>
                    <td className="tk">
                      <div className="tk-inner">
                        <div className="tk-main">
                          <span className="tk-top">
                            <button className={`sym ${symMark(marks[s.t]?.v)}`} type="button">
                              {s.t}
                            </button>
                          </span>
                          <div className="co" title={s.n || undefined}>{s.n || ""}</div>
                        </div>
                      </div>
                    </td>
                    <td className="num"><LivePx t={s.t} px={s.px} track /></td>
                    <td className="con-cell">
                      <ConsPill con={s.con} />
                      <MiniSplit b={s.b} h={s.h} s={s.s} />
                    </td>
                    <td className="na-up">
                      <UpBar up={s.up} />
                    </td>
                    <td>
                      <Chip v={s.ss} />
                    </td>
                    <td className="l">
                      <AiScore ai={s.ai} air={s.air} />
                    </td>
                    <td className="na-sec l">{secLabel(s.sec) || "—"}</td>
                    <td className="num">{fmtMc(s.mc)}</td>
                    <td className="mk c">
                      <ThumbMark split ticker={s.t} mark={marks[s.t]} onMark={(v) => onMark(s.t, v)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </ScrollHint>
      )}
    </div>
  );
}
