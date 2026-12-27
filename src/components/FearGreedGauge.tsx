import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import data from "../data/feargreed.json";
import { panelTarget } from "../share";
import { useShare } from "../useShare";
import ShareBurst from "./ShareBurst";
import CloseButton from "./CloseButton";
import ShareButton, { ShareFail } from "./ShareButton";
import Info from "./Info";
import { TIPS } from "../lib";
import { ariaSummary, BANDS, bandOf, needlePoint, RANGES, shortDate, sliceDays, weekChange, type FearGreed } from "../feargreed";

const fg = data as FearGreed;

// Fixed numeric chart dimensions, never responsive: the panel is a fixed-width surface,
// and a chart that measures its container renders at 0x0 while that container is still
// hidden. Nothing here reads getBoundingClientRect.
// zone chart: label gutter on the left, then the plot
const ZW = 310, ZH = 120, ZL = 86;
const zy = (v: number) => 4 + ((100 - Math.min(100, Math.max(0, v))) / 100) * (ZH - 8);
/** Plain names for the seven signals, and what each one checks (shown on hover). */
const PLAIN: Record<string, [string, string]> = {
  market_momentum_sp500: ["Stock market trend", "Are stocks above their usual level?"],
  stock_price_strength: ["Highs vs lows", "Are more stocks at yearly highs or yearly lows?"],
  stock_price_breadth: ["Buying vs selling", "Is more money flowing into rising stocks or falling ones?"],
  put_call_options: ["Bets on a drop", "Are traders buying protection against a fall?"],
  market_volatility_vix: ["Expected swings", "How jumpy do traders expect prices to be?"],
  junk_bond_demand: ["Appetite for risk", "Are investors willing to buy riskier bonds?"],
  safe_haven_demand: ["Running to safety", "Is money moving from stocks into safe bonds?"],
};

/** The arc, shared by both sizes. `big` also draws the value beneath the pivot. */
function Dial({ score, big }: { score: number; big?: boolean }) {
  const band = bandOf(score);
  // geometry: centre (100,100) r 80 for the big dial, (46,46) r 34 for the header one
  const [cx, cy, r, tipR, tailR] = big ? [100, 100, 80, 66, -8] : [46, 46, 34, 27, -4];
  const [tx, ty] = needlePoint(score, cx, cy, tipR);
  const [bx, by] = needlePoint(score, cx, cy, tailR);
  const arc = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;
  const gid = big ? "fg-ramp-lg" : "fg-ramp-sm";
  return (
    <svg
      className={big ? "fg-dial lg" : "fg-dial sm"}
      viewBox={big ? "0 0 200 152" : "7 7 78 44"}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--fg-ef)" />
          <stop offset="27%" stopColor="var(--fg-fe)" />
          <stop offset="50%" stopColor="var(--fg-nu)" />
          <stop offset="73%" stopColor="var(--fg-gr)" />
          <stop offset="100%" stopColor="var(--fg-eg)" />
        </linearGradient>
      </defs>
      <path d={arc} fill="none" stroke="var(--panel-2)" strokeWidth={big ? 17 : 8} strokeLinecap="round" />
      <path d={arc} fill="none" stroke={`url(#${gid})`} strokeWidth={big ? 17 : 8} strokeLinecap="round" opacity=".92" />
      <line
        x1={bx.toFixed(1)} y1={by.toFixed(1)} x2={tx.toFixed(1)} y2={ty.toFixed(1)}
        stroke="var(--ink)" strokeWidth={big ? 3.5 : 2.2} strokeLinecap="round"
      />
      <circle cx={cx} cy={cy} r={big ? 7 : 4} fill="var(--ink)" />
      {big && <circle cx={cx} cy={cy} r={2.6} fill="var(--bg)" />}
      {big ? (
        <>
          {/* below the pivot, where the needle can never sweep across it */}
          <text x={cx} y={136} textAnchor="middle" className="fg-num" fontSize="31">{Math.round(score)}</text>
          <text x={cx} y={149} textAnchor="middle" className={`fg-band ${band.key}`} fontSize="10">
            {band.label.toUpperCase()}
          </text>
        </>
      ) : null}
    </svg>
  );
}

interface Props {
  /** Controlled by App so a `#!feargreed` link can open it. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** One sentence about the mood right now, per band. */
const NOW: Record<string, string> = {
  ef: "Investors are selling hard. Good stocks can get cheap.",
  fe: "Investors are nervous and selling. Prices can dip.",
  nu: "Investors are calm, neither rushing in nor out.",
  gr: "Investors are buying eagerly. Prices are rising.",
  eg: "Investors are buying hard. Prices can run too high.",
};

export default function FearGreedGauge({ open, onOpenChange }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const titleId = useId();
  // The panel is the shareable thing here, not a ticker — `#!feargreed` reopens it.
  const share = useShare(panelTarget("feargreed"), open);

  // Non-modal: focus moves into the panel, but is not trapped. Escape and outside-press
  // both close, and Escape returns focus to the trigger (the panel has no focusable
  // children of its own, so it takes tabIndex=-1 to have somewhere to fire from).
  useEffect(() => {
    if (!open) return;
    // whatever opened it (the sidebar dial, or the phone top-bar chip) gets focus back on close
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Element;
      // the share sheet is portaled outside the panel: a press in it must not close the popup
      if (t.closest?.(".mp-ssheet-bg")) return;
      // the popup is centered over a scrim now: a press outside the panel closes it
      if (panelRef.current && !panelRef.current.contains(t) && !btnRef.current?.contains(t)) onOpenChange(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      onOpenChange(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
      // skip an opener that is hidden now (the phone's closed drawer)
      const back = opener?.isConnected && opener.getClientRects().length ? opener : null;
      back?.focus({ preventScroll: true });
    };
  }, [open, onOpenChange]);

  // Lock the page behind the popup: on a phone a swipe that reached the end of the popup's
  // body (or started on its header or the scrim) scrolled the page underneath instead.
  useEffect(() => {
    if (!open) return;
    const html = document.documentElement;
    const prev = [document.body.style.overflow, html.style.overflow];
    document.body.style.overflow = "hidden";
    html.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev[0];
      html.style.overflow = prev[1];
    };
  }, [open]);

  const band = bandOf(fg.score);
  const [rangeKey, setRangeKey] = useState("1W"); // 1W by default
  const range = RANGES.find((r) => r.key === rangeKey) ?? RANGES[0];
  const hist = sliceDays(fg.history, range.days);
  const zpts: [number, number][] = hist.map((p, i) => [ZL + 6 + (i / Math.max(1, hist.length - 1)) * (ZW - ZL - 12), zy(p.v)]);

  return (
    <div className="fg-root" ref={rootRef}>
      <button
        ref={btnRef}
        type="button"
        className="fg-trigger"
        aria-label={ariaSummary(fg)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => onOpenChange(!open)}
      >
        <Dial score={fg.score} />
        {/* value + band as HTML beside the small dial, so the label is never clipped */}
        <span className="fg-txt" aria-hidden="true">
          <span className="fg-name">Market mood</span>
          <span className="fg-valrow">
            <span className="fg-val">{Math.round(fg.score)}</span>
            <span className={`fg-lbl ${band.key}`}>{band.label}</span>
          </span>
        </span>
        <svg className="fg-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      <Info tip={TIPS.mood} label="market mood" />

      {/* Portaled to <body>: on a phone the side panel is a hidden drawer, so a popup inside it
          never showed when opened from the top-bar chip, and the panel's light-on-dark colours
          bled into it (the big number went white on white). */}
      {open && createPortal(<>
      <div className="fg-scrim" aria-hidden="true" />
        <div
          className="fg-pop"
          id={panelId}
          data-burst={share.burst ?? undefined}
          ref={panelRef}
          role="dialog"
          aria-labelledby={titleId}
          tabIndex={-1}
        >
          <div className="fg-head">
            <h2 className="fg-title" id={titleId}>Market mood <small>Fear &amp; Greed index</small></h2>
            <ShareButton what="the Fear &amp; Greed index" onShare={share.onShare} url={share.url} sheetTitle="Send the market mood" text="Fear & Greed index on Market Pulse" />
            <CloseButton
              what="the Fear &amp; Greed index"
              onClose={() => onOpenChange(false)}
            />
          </div>
          {share.copyFailed && <ShareFail url={share.url} />}

          {/* the body scrolls, the header above it (and its ×) stays put */}
          <div className="fg-body">

          {/* Option 3: a summary box (number, band, week change, one sentence about now),
              then a Trend card and a Drivers card; what fear/greed mean folds away at the end. */}
          <div className={`fg-sum ${band.key}`}>
            <div className="fg-sumrow">
              <span className="fg-sumn">{Math.round(fg.score)}</span>
              <div>
                <div className={`fg-sumb ${band.key}`}>{band.label.charAt(0) + band.label.slice(1).toLowerCase()}</div>
                <div className="fg-sumc">
                  {(() => {
                    const d = weekChange(fg);
                    return d === 0 ? "No change this week" : `${d < 0 ? "▼" : "▲"} ${Math.abs(d)} this week`;
                  })()} · 0–100 scale
                </div>
              </div>
              <Dial score={fg.score} />
            </div>
            <p className="fg-sumt">{NOW[band.key] ?? ""}</p>
          </div>

          <section className="fg-card">
            <div className="fg-chead">
              <h3 className="fg-ch">Trend</h3>
              <div className="mkm-ranges fg-ranges" role="group" aria-label="Trend range">
                {RANGES.map((r) => (
                  <button key={r.key} type="button" className={r.key === range.key ? "on" : ""}
                          aria-pressed={r.key === range.key} onClick={() => setRangeKey(r.key)}>
                    {r.key}
                  </button>
                ))}
              </div>
            </div>
          {hist.length > 1 && (
            <>
              {/* Zones drawn as bands on a fixed 0–100 axis, named on the left, so the line
                  reads as "which zone was the mood in" without needing a legend. */}
              <svg className="fg-zchart" viewBox={`0 0 ${ZW} ${ZH + 14}`} aria-hidden="true" focusable="false">
                {BANDS.map(([to, b], i) => {
                  const from = i ? BANDS[i - 1][0] : 0;
                  const y1 = zy(to), y2 = zy(from);
                  return (
                    <g key={b.key}>
                      <rect x={ZL} y={y1} width={ZW - ZL} height={y2 - y1} className={`fg-zb ${b.key}`} />
                      <text x={ZL - 6} y={(y1 + y2) / 2 + 3} textAnchor="end" className={`fg-zl ${b.key}`}>
                        {b.label.charAt(0) + b.label.slice(1).toLowerCase()}
                      </text>
                    </g>
                  );
                })}
                <polyline points={zpts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}
                          fill="none" stroke="var(--ink)" strokeWidth="2" strokeLinejoin="round" />
                <circle cx={zpts[0][0]} cy={zpts[0][1]} r="3" fill="var(--ink)" />
                <circle cx={zpts[zpts.length - 1][0]} cy={zpts[zpts.length - 1][1]} r="4.2"
                        fill={`var(--fg-${band.key})`} stroke="var(--panel)" strokeWidth="1.6" />
                <text x={zpts[0][0]} y={zpts[0][1] - 7} textAnchor="start" className="fg-zv">{Math.round(hist[0].v)}</text>
                <text x={zpts[zpts.length - 1][0]} y={zpts[zpts.length - 1][1] - 8} textAnchor="end" className={`fg-zv ${band.key}`}>
                  {Math.round(hist[hist.length - 1].v)}
                </text>
                <text x={ZL + 2} y={ZH + 12} className="fg-zd">{shortDate(hist[0].d)}</text>
                <text x={ZW - 2} y={ZH + 12} textAnchor="end" className="fg-zd">{shortDate(hist[hist.length - 1].d)}</text>
              </svg>
              <p className="fg-cap">
                {(() => {
                  const a = Math.round(hist[0].v), b = Math.round(hist[hist.length - 1].v);
                  const from = bandOf(a).label.toLowerCase(), to = bandOf(b).label.toLowerCase();
                  return a === b
                    ? <>Unchanged this {range.per} at <b>{b}</b> ({to}).</>
                    : <>{b < a ? "Down" : "Up"} from <b>{a}</b> ({from}) to <b>{b}</b> ({to}) this {range.per}.</>;
                })()}
              </p>
            </>
          )}

          </section>

          <section className="fg-card">
            <h3 className="fg-ch">What's driving it</h3>
          <div className="fg-dvaxis" aria-hidden="true"><span className="ef">← Fear</span><span>Neutral</span><span className="eg">Greed →</span></div>
          <ul className="fg-comps dv">
            {fg.components.map((c) => {
              const cb = bandOf(c.score);
              const plain = PLAIN[c.key];
              const left = c.score < 50;
              const w = Math.max(1.5, Math.abs(c.score - 50));
              return (
                <li key={c.key} className="fg-dvrow" title={plain ? `${plain[1]} (${c.label})` : c.label}>
                  <span className="fg-cname">{plain?.[0] ?? c.label}</span>
                  <span className="fg-dvtrack" role="img" aria-label={`${plain?.[0] ?? c.label}: ${Math.round(c.score)}, ${cb.label.toLowerCase()}`}>
                    <i className="mid" />
                    <i className={`b ${cb.key}`} style={left ? { right: "50%", width: `${w}%` } : { left: "50%", width: `${w}%` }} />
                  </span>
                </li>
              );
            })}
          </ul>
          </section>

          <details className="fg-more">
            <summary>What do fear and greed mean?</summary>
            <dl className="fg-means">
              <div><dt className="fear">Fear</dt><dd>Investors are selling. Good stocks can get cheap.</dd></div>
              <div><dt className="greed">Greed</dt><dd>Investors are buying eagerly. Prices can run too high.</dd></div>
            </dl>
            <p className="fg-note">The index runs from 0 (extreme fear) to 100 (extreme greed). It is a mood reading, not a signal to buy or sell.</p>
          </details>

          </div>

          {share.burst && <ShareBurst id={share.burst} onDone={share.onBurstDone} />}
        </div>
      </>, document.body)}
    </div>
  );
}

/** The mood in the top bar, beside search: always in view because it matters. Hover shows
 *  what it means in a line; click opens the full panel. */
export function MoodChip({ onOpen }: { onOpen: () => void }) {
  const band = bandOf(fg.score);
  const mean = band.key === "ef" || band.key === "fe" ? "Investors are nervous and selling." : band.key === "nu" ? "Investors are calm." : "Investors are eager and buying.";
  return (
    <button type="button" className={`mood-chip ${band.key}`} onClick={onOpen}
            aria-label={`Market mood ${Math.round(fg.score)}, ${band.label}. Show details`}>
      <Dial score={fg.score} />
      <span className="mood-n">{Math.round(fg.score)}</span>
      <span className="mood-b">{band.label}</span>
      <span className="mood-tip" role="tooltip">
        <b>Market mood: {band.label}</b>
        {mean} Click for the details.
      </span>
    </button>
  );
}
