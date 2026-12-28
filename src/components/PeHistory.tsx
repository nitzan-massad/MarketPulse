import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { enoughPe, hasPeHistory, PE_MAX, peColumns, peLevels, peSeries, peStats, type EpsPoint, type PePoint, type PeRange } from "../peHistory";
import { tickerTarget } from "../share";
import { trackedPayload } from "../stocks";
import { useShare } from "../useShare";
import CloseButton from "./CloseButton";
import ShareBurst from "./ShareBurst";
import ShareButton, { ShareFail } from "./ShareButton";

// "P/E history" overlay: the answer in words first (is the price low or high for this company's
// profit?), then one column per period with its typical P/E. Same portalled shell as the
// analyst-forecasts overlay (StockModal.tsx).

const RANGES: [PeRange, string][] = [["1Y", "2 months"], ["2Y", "quarter"], ["5Y", "year"]];

interface Props {
  ticker: string;
  name: string;
  eps: EpsPoint[];
  nowPe: number | null;
  /** Finnhub's quarterly peTTM — the listing-currency anchor for foreign filers and banks. */
  peq: EpsPoint[];
  sectorPe: number | null;
  /** In the ranked set but CI hasn't produced its file yet: say so instead of computing live. */
  pending?: boolean;
  /** The 5Y weekly price series — the price chart's own, so it is usually cached already. */
  loadSeries: () => Promise<{ stamps: string[]; closes: number[] }>;
  onClose: () => void;
}

const x1 = (v: number) => v.toFixed(1) + "×";
// column labels and dollar amounts: whole numbers, one decimal only where it matters
const short = (v: number) => (v < 9.95 ? v.toFixed(1) : v.toFixed(0));

/** `{ asOf, pts: [[date, pe|null, flag?], ...] }` written by ci/scrape-pe.mjs; flag 1 = loss
 *  (trailing earnings <= 0), 2 = P/E above PE_MAX (1000x). */
async function loadStatic(t: string): Promise<{ asOf: string | null; pts: PePoint[] }> {
  type PeFile = { asOf?: string; pts?: [string, number | null, (1 | 2)?][] };
  // tracked-only ticker (not bundled yet): the file's contents came with RTDB trackedRows
  let j = (await trackedPayload(t, "pe")) as PeFile | null | undefined;
  if (j === undefined) {
    const r = await fetch(`${import.meta.env.BASE_URL}pe/${encodeURIComponent(t)}.json`);
    if (!r.ok) throw new Error("no file");
    j = (await r.json()) as PeFile;
  }
  if (!j) throw new Error("no file");
  if (!Array.isArray(j.pts) || j.pts.length < 2) throw new Error("empty");
  return { asOf: j.asOf ?? null, pts: j.pts.map(([d, v, f]) => (f === 1 ? { d, v, loss: true as const } : f === 2 ? { d, v, high: true as const } : { d, v })) };
}

export default function PeHistory({ ticker, name, eps, nowPe, peq, sectorPe, pending, loadSeries, onClose }: Props) {
  const [all, setAll] = useState<PePoint[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [range, setRange] = useState<PeRange>("5Y");
  const [picked, setPicked] = useState<number | null>(null);
  // `/s/TSM/pe`: the link opens the stock modal with this chart on top
  const share = useShare(tickerTarget(ticker, "pe"), ticker);

  // focus moves into the dialog on open and back to what opened it on close
  const dlgRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    dlgRef.current?.focus({ preventScroll: true });
    return () => prev?.focus?.({ preventScroll: true });
  }, []);

  useEffect(() => {
    let cancelled = false;
    // a reload starts clean: an old error must not sit beside the new chart
    setFailed(false);
    setAll(null);
    // CI's precomputed file first (public/pe/<T>.json, ci/scrape-pe.mjs): no API call and no
    // shared rate limit. Off-universe tickers have no file, so fall back to computing it live.
    loadStatic(ticker)
      .then((f) => f.pts)
      .catch(() => {
        if (pending) throw new Error("pending");
        return loadSeries().then((s) => {
          const pts = peSeries(s.stamps, s.closes, eps, peq);
          if (!hasPeHistory(pts)) throw new Error("no history");
          return pts;
        });
      })
      .then((p) => !cancelled && setAll(p))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [ticker, loadSeries, eps, peq, pending]);

  const cols = useMemo(() => (all ? peColumns(all, range) : []), [all, range]);
  // too few real weeks: no zones and no typical line, rather than a verdict built on noise
  const enough = !!all && enoughPe(all);
  const levels = useMemo(() => (all && enough ? peLevels(all) : null), [all, enough]);
  const stats = useMemo(() => (all && enough ? peStats(all, range) : null), [all, enough, range]);
  // live P/E when the modal has one; until it loads (or if it never does) the newest week's
  const newest = all?.[all.length - 1];
  const now = nowPe != null ? (nowPe > 0 ? nowPe : null) : newest?.v ?? null;
  const losing = now == null && ((nowPe != null && nowPe <= 0) || !!newest?.loss);
  // profitable, but the P/E is past the chart's ceiling: not a loss, so never "needs a profit"
  const veryHigh = !losing && ((nowPe != null && nowPe > PE_MAX) || (nowPe == null && !!newest?.high));
  const hasCols = cols.some((c) => c.state !== "none");

  // the scale always fits the tallest column and both lines; nothing is cut off
  const cap = Math.max(levels ? levels.hi * 1.4 : 0, 1.12 * Math.max(now ?? 0, stats?.med ?? 0, sectorPe ?? 0, ...cols.map((c) => c.v ?? 0))) || 1;
  const at = (v: number) => (Math.min(v, cap) / cap) * 100;
  const pct = (v: number) => Math.max(2, at(v));
  const GAP = 9; // % of the plot (~17px): the least distance between two names on the same side
  // zone names sit beside their band; a thin band pushes its neighbours' names away
  const mid = levels ? Math.max(at((levels.lo + levels.hi) / 2), GAP + 3) : 0;
  const zones = levels && [
    { k: "hi", name: "High", from: levels.hi, to: cap, y: Math.max(at((levels.hi + cap) / 2), mid + GAP) },
    { k: "mid", name: "Medium", from: levels.lo, to: levels.hi, y: mid },
    { k: "lo", name: "Low", from: 0, to: levels.lo, y: Math.min(at(levels.lo / 2), mid - GAP) },
  ];
  const lines = [
    { k: "typ", name: "Typical", v: stats?.med ?? null },
    { k: "sec", name: "Sector", v: sectorPe },
  ].filter((l): l is { k: string; name: string; v: number } => l.v != null && l.v > 0)
    .sort((a, b) => a.v - b.v).map((l) => ({ ...l, y: at(l.v) }));
  if (lines.length === 2 && lines[1].y - lines[0].y < GAP) {
    const c = Math.max((lines[0].y + lines[1].y) / 2, GAP / 2 + 3);
    lines[0].y = c - GAP / 2;
    lines[1].y = c + GAP / 2;
  }

  // where today sits among its own past 5 years; the note says it in words
  const level = now != null && !veryHigh && levels ? (now < levels.lo ? "lo" : now > levels.hi ? "hi" : "mid") : null;
  const headline = losing ? "No P/E: losing money"
    : veryHigh ? `P/E is over ${PE_MAX}×`
    : now == null ? "No P/E right now"
      : !levels ? `P/E is ${x1(now)}`
        : now < levels.lo ? "P/E is low" : now > levels.hi ? "P/E is high" : "P/E is medium";
  const explain = veryHigh ? "Profit is tiny next to the price." : now == null ? "P/E needs a profit." : `You pay $${short(now)} for $1 of yearly profit.`;

  const per = RANGES.find(([k]) => k === range)![1];
  const when = (c: (typeof cols)[number]) => (c.label === c.year ? c.year : `${c.label} ${c.year}`);
  const told = (c: (typeof cols)[number]) =>
    c.state === "ok" ? `${when(c)}: ${x1(c.v!)} (from ${x1(c.lo!)} to ${x1(c.hi!)})`
      : c.state === "loss" ? `${when(c)}: losing money`
        : c.state === "high" ? `${when(c)}: over ${PE_MAX}×`
          : `${when(c)}: no data`;
  const hit = picked != null ? cols[picked] : undefined;

  return createPortal(
    <div className="mkm-scrim mkm-scrim-top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dlgRef} tabIndex={-1} className="mkm-modal mkm-modal-fc" data-burst={share.burst ?? undefined} role="dialog" aria-modal="true" aria-label={`${ticker} P/E history`}>
        <div className="mkm-titlebar">
          <div className="mkm-fctitle">
            <div className="mkm-fcname">
              <span className="mkm-tkchip">{ticker}</span>
              <span className="mkm-fcco">{name}</span>
            </div>
            <div className="mkm-fcsub">P/E: price vs. profit</div>
          </div>
          <ShareButton what={`${ticker} P/E history`} onShare={share.onShare} url={share.url} sheetTitle="Send this chart" />
          <CloseButton what={`${ticker} P/E history`} onClose={onClose} />
        </div>
        {share.copyFailed && <ShareFail url={share.url} />}
        <div className="mkm-scroll">
          <div className="mkm-pe">
            {(all || failed) && (
              <div className="mkm-pe-say">
                <h3>{headline}</h3>
                <p>{explain}</p>
              </div>
            )}
            <div className="mkm-ranges" role="group" aria-label="P/E range">
              {RANGES.map(([k]) => (
                <button key={k} type="button" className={k === range ? "on" : ""} aria-pressed={k === range}
                  onClick={() => { setRange(k); setPicked(null); }}>
                  {k}
                </button>
              ))}
            </div>

            {!all && !failed && <div className="mkm-plot-msg mkm-skel">Loading…</div>}
            {failed && pending && <div className="mkm-plot-msg">Updating — {ticker}'s P/E history is being prepared. Check back in a day or two.</div>}
            {((failed && !pending) || (all && !hasCols)) && <div className="mkm-plot-msg">No P/E history for {ticker}.</div>}
            {all && hasCols && (
              <>
                <div className={`pe-chart${zones ? " zoned" : ""}${range === "2Y" ? " many" : ""}`}>
                  {zones && (
                    <div className="pe-zones" aria-hidden="true">
                      {zones.map((z) => (
                        <div key={z.k}>
                          <i className={z.k} style={{ bottom: `${at(z.from)}%`, height: `${at(z.to) - at(z.from)}%` }} />
                          <span className={z.k} style={{ bottom: `${z.y}%` }}>{z.name}</span>
                        </div>
                      ))}
                      {lines.map((l) => (
                        <div key={l.k}>
                          <u className={l.k} style={{ bottom: `${at(l.v)}%` }} />
                          <em className={l.k} style={{ bottom: `${l.y}%` }}>{l.name}</em>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="pe-cols" role="group" aria-label={`Median P/E per ${per}`} onPointerLeave={() => setPicked(null)}>
                    {cols.map((c, i) => {
                      const h = c.state === "ok" ? pct(c.v!) : c.state === "high" ? 100 : 0;
                      return (
                        <button key={c.label + c.year} type="button" className={`pe-col${picked === i ? " on" : ""}`} aria-label={told(c)}
                          onPointerEnter={() => setPicked(i)} onFocus={() => setPicked(i)} onClick={() => setPicked(i)}>
                          <span className="pe-track">
                            <i className={h ? undefined : "nil"} style={h ? { height: `${h}%` } : undefined} />
                            <b className={h ? undefined : "nil"} style={{ bottom: `${h}%` }}>
                              {c.state === "ok" ? <>{short(c.v!)}<s>×</s></> : c.state === "loss" ? "Loss" : c.state === "high" ? `${PE_MAX}×+` : "—"}
                            </b>
                          </span>
                          {/* a phone has room for "Jan" and "’25" only */}
                          <span className="pe-lab">{range === "1Y" ? <>{c.label.slice(0, 3)}<em>{c.label.slice(3)}</em></>
                            : range === "5Y" ? <><em>20</em><q>’</q>{c.label.slice(2)}</> : c.label}</span>
                          {range !== "5Y" && <span className="pe-yr">{i === 0 || cols[i - 1].year !== c.year ? c.year : ""}</span>}
                        </button>
                      );
                    })}
                    <div className="pe-col now">
                      <span className="pe-track">
                        <i className={now != null ? undefined : "nil"} style={now != null ? { height: `${pct(now)}%` } : undefined} />
                        <b className={now != null ? undefined : "nil"} style={{ bottom: now != null ? `${pct(now)}%` : 0 }}>{now != null ? <>{short(now)}<s>×</s></> : losing ? "Loss" : "—"}</b>
                      </span>
                      <span className="pe-lab">Now</span>
                      {range !== "5Y" && <span className="pe-yr" />}
                    </div>
                  </div>
                </div>
                <p className="pe-read" aria-live="polite">{hit ? told(hit) : `Median P/E per ${per}`}</p>
              </>
            )}

            <dl className="pe-facts">
              <div><dt>Now</dt><dd>{now != null ? x1(now) : "—"}</dd></div>
              <div><dt><i className="typ" />Typical ({range})</dt><dd>{stats ? x1(stats.med) : "—"}</dd></div>
              <div><dt><i className="sec" />Sector average</dt><dd>{sectorPe != null ? x1(sectorPe) : "—"}</dd></div>
            </dl>
            <p className="pe-note">{all && !enough
              ? "Under half a year with a P/E: too little to say low, medium or high."
              : <>
                {stats && <span><b className="typ">Orange line:</b> {name}’s P/E in most years.</span>}
                {level && <span><b>{level === "hi" ? "High" : level === "lo" ? "Low" : "Medium"}:</b> {name} costs {level === "hi" ? "more than" : level === "lo" ? "less than" : "about the same as"} in most of its last 5 years.</span>}
              </>}</p>
          </div>
        </div>
        {share.burst && <ShareBurst id={share.burst} onDone={share.onBurstDone} />}
      </div>
    </div>,
    document.body,
  );
}
