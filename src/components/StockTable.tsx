import { useEffect, useState } from "react";
import TapSwitch from "./TapSwitch";
import { COLS, consClass, consLabel, fmtMc, fmtPx, isNew, secLabel } from "../lib";
import type { Stock } from "../types";
import type { Mark, MarkEntry } from "../watchlist";
import ThumbMark from "./ThumbMark";
import Info from "./Info";
import { LivePx } from "../LivePx";
import { warmChart } from "../warmChart";

// default column widths (px) — table-layout:fixed makes these authoritative so
// resizing can both grow AND shrink a column. User overrides live in `widths`.
const DEFAULT_W: Record<string, number> = {
  _mk: 46, _rank: 76, _tk: 210, sec: 150, px: 86, chg: 104, con: 150,
  pt: 124, up: 100, ss: 128, ai: 160, mc: 152, _go: 88,
};
// rows rendered per "Load more"
export const PAGE = 50;

interface StockTableProps {
  rows: Stock[];
  sort: string;
  dir: number;
  hl: string;
  onSort: (k: string) => void;
  live?: Record<string, number>;
  // true while Day% is actually moving (regular session); off-hours `live` still carries
  // the fresher last-session Day%, just without the live styling.
  ticking?: boolean;
  // ref-callback from useLiveQuotes: rows report visibility so they get
  // live-quoted only while on-screen.
  observe?: (ticker: string) => (el: HTMLElement | null) => void;
  onOpen: (s: Stock) => void;
  watchlist: string[];
  onToggleTrack: (t: string) => void;
  marks: Record<string, MarkEntry>;
  onMark: (t: string, v: Mark) => void;
}

/** Pulse Score as "7/10", tinted 8–10 good / 4–7 neutral / 1–3 weak. */
export function Chip({ v }: { v: number | null }) {
  if (v == null) return <span className="dash">—</span>;
  const text = v % 1 ? v : v | 0;
  const tone = v >= 8 ? "hi" : v >= 4 ? "mid" : "lo";
  return <span className={`chip ${tone}`}>{text}<small>/10</small></span>;
}

// No consensus from the feed → the same neutral "—" the other missing values use
// (see Chip above), NOT a pill: an unrated row must not look like a real Hold.
export function ConsPill({ con }: { con: string | null }) {
  if (con == null || con === "") return <span className="dash">—</span>;
  return <span className={`pill ${consClass(con)}`}>{consLabel(con)}</span>;
}

/** Buy/hold/sell split as a thin bar (counts stay in the tooltip). */
export function MiniSplit({ b, h, s }: { b: number; h: number; s: number }) {
  return (
    <div className="mini-split" role="img" aria-label={`${b} buy, ${h} hold, ${s} sell`} title={`${b} buy · ${h} hold · ${s} sell`}>
      {b > 0 && <i className="b" style={{ flex: b }} />}
      {h > 0 && <i className="h" style={{ flex: h }} />}
      {s > 0 && <i className="s" style={{ flex: s }} />}
    </div>
  );
}

/** AI rating text -> tag tone (Outperform pos, Underperform neg, else mid). */
export function aiTone(air: string | null | undefined): string {
  const a = (air || "").toLowerCase();
  if (/under|bear|sell/.test(a)) return "neg";
  if (/out|bull|buy/.test(a)) return "pos";
  return "mid";
}

/** 0–100 progress ring with the number in the middle (mockup ring()). */
export function AiRing({ n, size = 32 }: { n: number; size?: number }) {
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  const m = size / 2;
  return (
    <svg className="ai-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={m} cy={m} r={r} fill="none" stroke="var(--panel-2)" strokeWidth="4" />
      <circle cx={m} cy={m} r={r} fill="none" stroke="var(--teal)" strokeWidth="4" strokeLinecap="round"
        strokeDasharray={`${(c * Math.max(0, Math.min(100, n))) / 100} ${c}`} transform={`rotate(-90 ${m} ${m})`} />
      <text x="50%" y="50%" dy=".35em" textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--ink)" fontFamily="var(--f-num)">{n}</text>
    </svg>
  );
}

/** AI score as ring + rating tag; "—" when unrated. */
export function AiScore({ ai, air }: { ai: number | null; air?: string | null }) {
  if (ai == null) return <span className="dash">—</span>;
  return (
    <div className="ai-cell">
      <AiRing n={ai} />
      {air ? <span className={`tag ${aiTone(air)}`}>{air}</span> : null}
    </div>
  );
}

export function UpBar({ up }: { up: number | null }) {
  if (up == null) return <span className="dash">—</span>;
  const neg = up < 0;
  const val = (up > 0 ? "+" : "") + up.toLocaleString("en-US", { maximumFractionDigits: Math.abs(up) >= 100 ? 0 : 1, minimumFractionDigits: Math.abs(up) >= 100 ? 0 : 1 }) + "%";
  return <span className={`up-val ${neg ? "neg" : "pos"}`}>{val}</span>;
}

export default function StockTable({ rows, sort, dir, hl, onSort, live = {}, ticking = false, observe, onOpen, watchlist, onToggleTrack, marks, onMark }: StockTableProps) {
  const [widths, setWidths] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem("mp_colw") || "{}");
    } catch {
      return {};
    }
  });

  function startResize(key: string, e: React.PointerEvent<HTMLSpanElement>) {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.parentElement as HTMLElement;
    const startX = e.clientX;
    const startW = th.offsetWidth;
    const move = (ev: PointerEvent) => {
      const w = Math.max(56, startW + (ev.clientX - startX));
      setWidths((prev) => ({ ...prev, [key]: w }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setWidths((prev) => {
        try {
          localStorage.setItem("mp_colw", JSON.stringify(prev));
        } catch {
          /* ignore */
        }
        return prev;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  // Long lists render PAGE rows at a time. A new sort or a filter that changes the count
  // starts over at the top page; a live price or a new 👍 does not.
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [rows.length, sort, dir]);
  const shown = rows.slice(0, limit);

  // total = sum of column widths → table sizes to its content, no stretch, and
  // table-layout:fixed honors the per-column widths (so resize works).
  const totalW = COLS.reduce((s, c) => s + (widths[c.k] ?? DEFAULT_W[c.k]), 0);

  return (
    <div className="tablebox">
    <div className="table-count" aria-live="polite">
      {rows.length > shown.length
        ? <>Showing <b>{shown.length}</b> of <b>{rows.length}</b> stocks</>
        : <><b>{rows.length}</b> stock{rows.length === 1 ? "" : "s"}</>}
    </div>
    <div className="tablewrap">
      <table style={{ width: totalW }}>
        <thead>
          <tr id="head">
            {COLS.map((c) => {
              const sorted = c.sortable && c.k === sort;
              return (
                <th
                  key={c.k}
                  className={`${c.cls || ""} ${sorted ? "sorted" : ""}`}
                  data-k={c.k}
                  style={{ width: widths[c.k] ?? DEFAULT_W[c.k] }}
                  onClick={c.sortable ? () => onSort(c.k) : undefined}
                >
                  {c.k === "_mk" ? <span className="sr-only">Your rating</span> : c.l}
                  {c.tip && <Info tip={c.tip} label={c.l} />}
                  {c.sortable && (
                    <span className="ar">{sorted ? (dir < 0 ? "↓" : "↑") : "▾"}</span>
                  )}
                  <span
                    className="col-resize"
                    onPointerDown={(e) => startResize(c.k, e)}
                    onClick={(e) => e.stopPropagation()}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody id="body">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={COLS.length}>
                <div className="empty">No stocks match these filters.</div>
              </td>
            </tr>
          ) : (
            shown.map((s, i) => {
              const isHl = hl === sort;
              return (
                <tr
                  key={s.t}
                  ref={observe?.(s.t)}
                  className={`row-open ${isHl ? "hl" : ""}`}
                  style={{ animationDelay: `${Math.min(i, 40) * 14}ms` }}
                  {...warmChart(s.t)}
                  onClick={() => onOpen(s)}
                >
                  <td className="mk">
                    <ThumbMark compact ticker={s.t} mark={marks[s.t]} onMark={(v) => onMark(s.t, v)} />
                  </td>
                  <td className="rank" data-label="Rank"><span className="rank-n">{i + 1}</span></td>
                  <td className="tk">
                    <div className="tk-inner">
                      <div className="tk-main">
                        <span className="tk-top">
                          <button
                            className={`wl-star ${watchlist.includes(s.t) ? "on" : ""}`}
                            type="button"
                            title={watchlist.includes(s.t) ? "Remove from watchlist" : "Add to watchlist"}
                            aria-label={watchlist.includes(s.t) ? `Remove ${s.t} from watchlist` : `Add ${s.t} to watchlist`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleTrack(s.t);
                            }}
                          >
                            {watchlist.includes(s.t) ? "★" : "☆"}
                            <TapSwitch />
                          </button>
                          <button
                            className={`sym ${marks[s.t]?.v === "up" ? "mk-up" : marks[s.t]?.v === "down" ? "mk-down" : ""}`}
                            type="button"
                          >
                            {s.t}
                            <span className="sym-go" aria-hidden="true">›</span>
                          </button>
                          {isNew(s.t) && (
                            <span className="newtag" title="Recently added to the lists">NEW</span>
                          )}
                        </span>
                        <div className="co" title={s.n || undefined}>{s.n || ""}</div>
                      </div>
                    </div>
                  </td>
                  <td className="num" data-label="Price">
                    <LivePx t={s.t} px={s.px} />
                  </td>
                  <td data-label="Day %">
                    {(() => {
                      const chg = live[s.t] ?? s.chg;
                      const isLive = ticking && live[s.t] != null;
                      if (chg == null) return <span className="dash">—</span>;
                      return (
                        <span
                          className={`chg ${chg > 0 ? "up" : chg < 0 ? "dn" : "flat"}${isLive ? " is-live" : ""}`}
                        >
                          <span aria-hidden="true">{chg > 0 ? "▲ " : chg < 0 ? "▼ " : ""}</span>
                          <span className="sr-only">{chg < 0 ? "−" : chg > 0 ? "+" : ""}</span>
                          {Math.abs(chg).toFixed(2)}%
                        </span>
                      );
                    })()}
                  </td>
                  <td className="con-cell" data-label="Consensus">
                    <ConsPill con={s.con} />
                    <MiniSplit b={s.b} h={s.h} s={s.s} />
                  </td>
                  <td className="pt" data-label="Predicted Price">
                    {s.pt == null ? <span className="dash">—</span> : fmtPx(s.pt)}
                  </td>
                  <td data-label="Upside">
                    <UpBar up={s.up} />
                  </td>
                  <td data-label="Pulse Score">
                    <Chip v={s.ss} />
                  </td>
                  <td data-label="AI Score">
                    <AiScore ai={s.ai} air={s.air} />
                  </td>
                  <td className="sec" data-label="Sector">{secLabel(s.sec) || "—"}</td>
                  <td className="num" data-label="Market Cap">{fmtMc(s.mc)}</td>
                  <td className="go" aria-hidden="true"><span>Details ›</span></td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      {rows.length > shown.length && (
        <div className="load-more">
          <button type="button" onClick={() => setLimit((l) => l + PAGE)}>
            Load {Math.min(PAGE, rows.length - shown.length)} more
          </button>
        </div>
      )}
    </div>
    </div>
  );
}
