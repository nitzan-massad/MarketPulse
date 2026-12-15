import ScrollHint from "./ScrollHint";
import { haptic } from "../haptics";
import TapSwitch from "./TapSwitch";
import type { User } from "firebase/auth";
import { useMemo, useRef, useState } from "react";
import { useStocks } from "../stocks";
import type { Stock } from "../types";
import { fmtMc, stubStock, TIPS } from "../lib";
import Info from "./Info";
import { aiTone, Chip, ConsPill, MiniSplit, UpBar } from "./StockTable";
import type { Mark, MarkEntry } from "../watchlist";
import ThumbMark from "./ThumbMark";
import { LivePx } from "../LivePx";
import { warmChart } from "../warmChart";


interface WatchlistProps {
  watchlist: string[];
  onToggle: (t: string) => void;
  onOpen: (s: Stock, list?: Stock[]) => void;
  user: User | null;
  syncReady: boolean;
  onSignInClick: () => void;
  /** Takes the user to the stock lists, from the empty state. */
  onBrowse: () => void;
  marks: Record<string, MarkEntry>;
  onMark: (t: string, v: Mark) => void;
  onReorder: (from: number, to: number) => void;
}

// Drag-to-reorder on the grip handle.
//
// Pointer Events, not HTML5 drag-and-drop: `draggable` produces no dragstart on iOS or
// Android, and this app is used from a phone (PWA manifest, apple-touch-icon, the whole
// point of the cross-device sync). Pointer Events cover mouse, touch and pen from one
// code path, and cost ~30 lines against a dependency.
//
// ponytail: no auto-scroll while dragging near the viewport edge — the watchlist is a
// handful of rows and fits on screen. Add an edge-scroll timer here if long lists appear.
interface DragState {
  from: number;
  to: number;
  dy: number;
}

function useRowDrag(count: number, onReorder: (from: number, to: number) => void) {
  const rows = useRef<(HTMLTableRowElement | null)[]>([]);
  const [drag, setDrag] = useState<DragState | null>(null);
  const startY = useRef(0);
  // The live drag, mirrored outside state. The handlers below must read the CURRENT drag
  // synchronously without a setState updater: React runs updater functions during render,
  // so calling onReorder (which setStates in App) from inside one is a
  // "Cannot update a component while rendering a different component" violation.
  const dragRef = useRef<DragState | null>(null);
  const put = (d: DragState | null): void => {
    dragRef.current = d;
    setDrag(d);
  };

  // Where the pointer currently sits, as an index in the list WITHOUT the dragged row —
  // which is exactly the destination index planMove/moveItem expect.
  const targetFor = (from: number, y: number): number => {
    let ins = 0;
    rows.current.forEach((el, i) => {
      if (!el || i === from) return;
      const r = el.getBoundingClientRect();
      if (r.top + r.height / 2 < y) ins++;
    });
    return ins;
  };

  const onPointerDown = (from: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation(); // the row itself opens the stock modal on click
    // Capture, so a fast drag that outruns the pointer keeps sending us the moves.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture unavailable — the drag still works, it just ends if the pointer leaves */
    }
    startY.current = e.clientY;
    haptic("light");
    put({ from, to: from, dy: 0 });
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d) return;
    put({ ...d, dy: e.clientY - startY.current, to: targetFor(d.from, e.clientY) });
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    put(null);
    if (d && d.to !== d.from) {
      haptic("medium");
      onReorder(d.from, d.to);
    }
  };
  // Arrow keys on the grip do the same job for anyone not using a pointer. Rows are keyed
  // by ticker, so the DOM node — and the focus on this grip — travels with the row.
  const onKeyDown = (from: number) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const to = e.key === "ArrowUp" ? from - 1 : e.key === "ArrowDown" ? from + 1 : null;
    if (to == null) return;
    e.preventDefault();
    e.stopPropagation();
    if (to >= 0 && to < count) onReorder(from, to);
  };

  return { rows, drag, onPointerDown, onPointerMove, onPointerUp, onKeyDown };
}

const GripIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
    <circle cx="6" cy="3" r="1.4" /><circle cx="10" cy="3" r="1.4" />
    <circle cx="6" cy="8" r="1.4" /><circle cx="10" cy="8" r="1.4" />
    <circle cx="6" cy="13" r="1.4" /><circle cx="10" cy="13" r="1.4" />
  </svg>
);

export default function Watchlist({
  watchlist,
  onToggle,
  onOpen,
  user,
  syncReady,
  onSignInClick,
  onBrowse,
  marks,
  onMark,
  onReorder,
}: WatchlistProps) {
  // Follow the WATCHLIST's order, not the snapshot's. Filtering STOCKS inherited its row
  // order — upside rank, then Pulse Score rank, then market-cap rank — so the list silently
  // reshuffled every 5h when CI rewrote stocks.json. Order now means: oldest star first,
  // newest last, and whatever dragging says. See watchlistOrder.ts.
  // A watched ticker with no snapshot row yet is a stub row, not a side chip — CI adds watched
  // tickers to the keep set (ci/keep.mjs), so the next refresh backfills it. One row per
  // watchlist entry also keeps the drag indexes in step with the watchlist's.
  const STOCKS = useStocks();
  const bySymbol = useMemo(() => new Map(STOCKS.map((s) => [s.t, s])), [STOCKS]);
  const rows = watchlist.map((t) => bySymbol.get(t) ?? stubStock(t));
  const { rows: rowEls, drag, onPointerDown, onPointerMove, onPointerUp, onKeyDown } =
    useRowDrag(rows.length, onReorder);

  return (
    <div className="bob">
      <header className="bob-masthead">
        <h2 className="bob-title">Watchlist</h2>
        <p className="bob-dek">
          {watchlist.length === 1 ? "1 stock" : `${watchlist.length} stocks`} you follow.
        </p>
        {/* Signed out with an empty list: the card below makes the case, so no second sign-in row */}
        {(user || !syncReady || watchlist.length > 0) && (
        <div className="wl-sync">
          {!syncReady ? (
            <span className="wl-syncnote">This device only — cloud sync isn't set up yet.</span>
          ) : user ? (
            <span className="wl-syncnote">
              <span className="wl-dot" aria-hidden="true" /> Synced as{" "}
              <b>{user.email ?? user.displayName ?? "your account"}</b>
            </span>
          ) : (
            <div className="wl-banner">
              <div>
                <b>Save your list and get alerts</b>
                <small>Sign in so your stars follow you to every device.</small>
              </div>
              <button type="button" className="wl-authbtn primary" onClick={onSignInClick}>Sign in</button>
            </div>
          )}
        </div>
        )}
      </header>

      {watchlist.length === 0 ? (
        <div className="bob-empty wl-empty wl-pitch">
          <svg className="wl-bell" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </svg>
          <div className="wl-empty-h">Follow the stocks you care about</div>
          <ul className="wl-how">
            <li>
              <b>Star</b> any stock with{" "}
              <svg className="wl-star" viewBox="0 0 24 24" aria-label="the star">
                <path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />
              </svg>
            </li>
            <li>See them all <b>in one list</b>, on every device</li>
            <li>Get an alert on a <b>new analyst rating</b></li>
            <li><b>Not in our lists?</b> Search any US ticker and track it</li>
          </ul>
          <div className="wl-cta">
            {syncReady && !user ? (
              <>
                <button type="button" className="wl-btn pri" onClick={onSignInClick}>Sign in to start</button>
                <button type="button" className="wl-btn sec" onClick={onBrowse}>Browse top stocks</button>
              </>
            ) : (
              <button type="button" className="wl-btn pri" onClick={onBrowse}>Browse top stocks</button>
            )}
          </div>
          {syncReady && !user && <small className="wl-fine">Free. Your list syncs across your devices.</small>}
        </div>
      ) : (
        <ScrollHint>
        <div className="wl-wrap">
          <table className="wl-table">
            <colgroup>
              <col style={{ width: "30px" }} />
              <col style={{ width: "42px" }} />
              <col style={{ width: "150px" }} />
              <col style={{ width: "96px" }} />
              <col style={{ width: "92px" }} />
              <col style={{ width: "136px" }} />
              <col style={{ width: "104px" }} />
              <col style={{ width: "100px" }} />
              <col style={{ width: "104px" }} />
              <col style={{ width: "88px" }} />
            </colgroup>
            <thead>
              <tr>
                <th aria-label="Reorder" />
                <th aria-label="Tracked" />
                <th className="l">Stock</th>
                <th>Price<Info tip={TIPS.price} label="Price" /></th>
                <th>Upside<Info tip={TIPS.upside} label="Upside" /></th>
                <th className="l">Analyst rating<Info tip={TIPS.rating} label="Analyst rating" /></th>
                <th>Pulse Score<Info tip={TIPS.pulse} label="Pulse Score" /></th>
                <th>AI score<Info tip={TIPS.ai} label="AI score" /></th>
                <th>Company value<Info tip={TIPS.mc} label="Company value" /></th>
                <th className="mk c">Yours<Info tip={TIPS.yours} label="Yours" /></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s, i) => (
                <tr
                  key={s.t}
                  ref={(el) => { rowEls.current[i] = el; }}
                  className={
                    "row-open" +
                    (drag?.from === i ? " wl-dragging" : "") +
                    (drag && drag.from !== i && drag.to === i ? (drag.to < drag.from ? " wl-dropabove" : " wl-dropbelow") : "")
                  }
                  style={drag?.from === i ? { transform: `translateY(${drag.dy}px)` } : undefined}
                  {...warmChart(s.t)}
                  onClick={() => onOpen(s, rows)}
                >
                  <td className="wl-gripcell">
                    <button
                      type="button"
                      className="wl-grip"
                      aria-label={`Reorder ${s.t} — position ${i + 1} of ${rows.length}. Arrow keys move it.`}
                      onPointerDown={onPointerDown(i)}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      onPointerCancel={onPointerUp}
                      onKeyDown={onKeyDown(i)}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <GripIcon />
                    </button>
                  </td>
                  <td className="wl-st">
                    <button
                      className="wl-star on"
                      type="button"
                      title="Remove from watchlist"
                      aria-label={`Remove ${s.t} from watchlist`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggle(s.t);
                      }}
                    >
                      ★
                      <TapSwitch />
                    </button>
                  </td>
                  <td className="tk">
                    <div className="tk-inner">
                      <div className="tk-main">
                        <span className="tk-top">
                          <button className={`sym ${marks[s.t]?.v === "up" ? "mk-up" : marks[s.t]?.v === "down" ? "mk-down" : ""}`} type="button">{s.t}</button>
                        </span>
                        <div className="co">{s.n || ""}</div>
                      </div>
                    </div>
                  </td>
                  <td className="num"><LivePx t={s.t} px={s.px} /></td>
                  <td className="num">
                    <UpBar up={s.up} />
                  </td>
                  <td className="con-cell">
                    <ConsPill con={s.con} />
                    <MiniSplit b={s.b} h={s.h} s={s.s} />
                  </td>
                  <td className="ctr">
                    <Chip v={s.ss} />
                  </td>
                  <td className="num">
                    {s.ai == null ? (
                      <span className="dash">—</span>
                    ) : (
                      <span className="na-ai">
                        {s.ai}
                        {s.air ? <span className={`tag ${aiTone(s.air)}`}>{s.air}</span> : null}
                      </span>
                    )}
                  </td>
                  <td className="num">{fmtMc(s.mc)}</td>
                  <td className="mk c">
                    <ThumbMark split ticker={s.t} mark={marks[s.t]} onMark={(v) => onMark(s.t, v)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </ScrollHint>
      )}
    </div>
  );
}
