import ScrollHint from "./ScrollHint";
import { memo, useCallback, useRef, useState } from "react";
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
  _mk: 88, _tk: 164, sec: 120, px: 92, chg: 100, con: 142,
  pt: 130, up: 104, ss: 132, ai: 140, mc: 154, _go: 30,
};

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

/** Buy/hold/sell split in words under the pill ("5 Buy · 2 Hold"): a bare bar left people
 *  guessing what it measured. Nothing when no analyst covers the stock. */
export function MiniSplit({ b, h, s }: { b: number; h: number; s: number }) {
  const parts = [b && `${b} Buy`, h && `${h} Hold`, s && `${s} Sell`].filter(Boolean) as string[];
  if (!parts.length) return null;
  return <small className="con-split" title={`${b + h + s} analysts`}>{parts.join(" · ")}</small>;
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
      // never narrower than the default, which is sized so the header title fits whole
      const w = Math.max(DEFAULT_W[key] ?? 56, startW + (ev.clientX - startX));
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

  // the host passes fresh arrows each render; rows get stable wrappers so their memo holds
  const handlers = useRef({ onOpen, onToggleTrack, onMark });
  handlers.current = { onOpen, onToggleTrack, onMark };
  const openRow = useCallback((st: Stock) => handlers.current.onOpen(st), []);
  const toggleRow = useCallback((t: string) => handlers.current.onToggleTrack(t), []);
  const markRow = useCallback((t: string, v: Mark) => handlers.current.onMark(t, v), []);

  // Every row renders at once (no "Load more" paging).
  const shown = rows;

  // total = sum of column widths → table sizes to its content, no stretch, and
  // table-layout:fixed honors the per-column widths (so resize works).
  const totalW = COLS.reduce((s, c) => s + (widths[c.k] ?? DEFAULT_W[c.k]), 0);

  return (
    <div className="tablebox">
    <div className="table-count" aria-live="polite">
      <b>{rows.length}</b> stock{rows.length === 1 ? "" : "s"}
    </div>
    <ScrollHint>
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
                  style={{ width: Math.max(widths[c.k] ?? 0, DEFAULT_W[c.k] ?? 0) || undefined }}
                  onClick={c.sortable ? () => onSort(c.k) : undefined}
                >
                  {c.l}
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
            shown.map((s, i) => (
              <Row
                key={s.t}
                s={s}
                i={i}
                isHl={hl === sort}
                rowRef={observe?.(s.t)}
                starred={watchlist.includes(s.t)}
                mark={marks[s.t]}
                liveChg={live[s.t]}
                ticking={ticking}
                onOpen={openRow}
                onToggleTrack={toggleRow}
                onMark={markRow}
              />
            ))
          )}
        </tbody>
      </table>
    </div>
    </ScrollHint>
    </div>
  );
}

interface RowProps {
  s: Stock;
  i: number;
  isHl: boolean;
  rowRef?: (el: HTMLElement | null) => void;
  starred: boolean;
  mark: MarkEntry | undefined;
  liveChg: number | undefined;
  ticking: boolean;
  onOpen: (s: Stock) => void;
  onToggleTrack: (t: string) => void;
  onMark: (t: string, v: Mark) => void;
}

// One row, memoized: a live-price tick or a 👍 on one stock re-renders that row, not all ~600.
// Every prop is a plain value or a stable callback (the table wraps its handlers), so the
// default shallow compare is exact. LivePx subscribes to its own ticker's price.
// ponytail: still ~600 rows in the DOM; virtualizing is the next step if phones stay slow.
const Row = memo(function Row({ s, i, isHl, rowRef, starred, mark, liveChg, ticking, onOpen, onToggleTrack, onMark }: RowProps) {
  return (
    <tr
      ref={rowRef}
      className={`row-open ${isHl ? "hl" : ""}`}
      style={{ animationDelay: `${Math.min(i, 40) * 14}ms` }}
      {...warmChart(s.t)}
      onClick={() => onOpen(s)}
    >
      <td className="tk">
        <div className="tk-inner">
          <div className="tk-main">
            <span className="tk-top">
              <button
                className={`wl-star ${starred ? "on" : ""}`}
                type="button"
                title={starred ? "Remove from watchlist" : "Add to watchlist"}
                aria-label={starred ? `Remove ${s.t} from watchlist` : `Add ${s.t} to watchlist`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTrack(s.t);
                }}
              >
                {starred ? "★" : "☆"}
                <TapSwitch />
              </button>
              <button
                className={`sym ${mark?.v === "up" ? "mk-up" : mark?.v === "down" ? "mk-down" : ""}`}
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
          const chg = liveChg ?? s.chg;
          const isLive = ticking && liveChg != null;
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
      <td className="mk">
        <ThumbMark split ticker={s.t} mark={mark} onMark={(v) => onMark(s.t, v)} />
      </td>
      <td className="go" aria-hidden="true" title="Details">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg>
      </td>
    </tr>
  );
});
