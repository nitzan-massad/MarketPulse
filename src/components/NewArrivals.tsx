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
        <h2 className="bob-title">New stocks</h2>
        <p className="bob-dek">Stocks added to our lists or newly reviewed by analysts in the last {NEW_WINDOW_DAYS} days.</p>
        <div className="bob-counts">
          <span>
            <b>{items.filter((x) => x.info && !x.review).length}</b> newly listed
          </span>
          <span>
            <b>{items.filter((x) => x.review).length}</b> with a fresh review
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
                <th className="l">Added<Info tip={TIPS.added} label="Added" /></th>
                <th className="l">What's new<Info tip={TIPS.changes} label="What's new" /></th>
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
                    <td className="na-added">
                      {review ? (
                        <>
                          <span className="na-pill rev">
                            <span className="na-pd" aria-hidden="true" />
                            <span className="na-pt">review</span>
                          </span>
                          <span className="na-date">{fmtDate(review.d)}</span>
                        </>
                      ) : info ? (
                        <>
                          <span className={`na-pill ${info.daysAgo <= 2 ? "" : "old"}`}>
                            <span className="na-pd" aria-hidden="true" />
                            <span className="na-pt">{agoLabel(info.daysAgo, info.hoursAgo)}</span>
                          </span>
                          <span className="na-date">{fmtDate(info.date)}</span>
                        </>
                      ) : null}
                    </td>
                    <td className="na-chg l">
                      {review ? (
                        <div className="na-rev">
                          <span className="na-revan">
                            <b>{review.n || "—"}</b>
                            {review.f ? <small> · {review.f}</small> : null}
                          </span>
                          <span className="na-revpt">
                            {review.opt != null && (
                              <>
                                <span className="o">{fmtPx(review.opt)}</span>
                                <span className="a">→</span>
                              </>
                            )}
                            <span className={raised ? "up" : "dn"}>{fmtPx(review.pt)}</span>
                          </span>
                        </div>
                      ) : (
                        <>
                          {(lists.length > 0 || chg.length === 0) && (
                            <div className="na-chgline">
                              {lists.map((k) => (
                                <span key={k} className={`na-list ${k}`}>{LIST_LABEL[k] ?? k}</span>
                              ))}
                              {chg.length === 0 && (
                                <span className="na-new">
                                  <span className="na-newdot" aria-hidden="true" />New
                                </span>
                              )}
                            </div>
                          )}
                          {chg.map((c, i) => (
                            <div className="na-chgrow" key={i}>
                              <span className="na-chgk">{c.k}</span>
                              <span className="na-chip">{c.o}</span>
                              <span className="na-arr">→</span>
                              <span className={c.dir ? `na-chip n ${c.dir}` : "na-chip n"}>{c.n}</span>
                            </div>
                          ))}
                        </>
                      )}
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
