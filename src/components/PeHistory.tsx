import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { secLabel } from "../lib";
import { hasPeHistory, PE_MAX, peColumns, peSeries, peUsual, type EpsPoint, type PePoint, type PeRange } from "../peHistory";
import { tickerTarget } from "../share";
import { trackedPayload } from "../stocks";
import { useShare } from "../useShare";
import CloseButton from "./CloseButton";
import ShareBurst from "./ShareBurst";
import ShareButton, { ShareFail } from "./ShareButton";

// "P/E history" overlay: the answer in words first (is the price low or high for this company's
// profit?), then one column per period with its typical P/E. Same portalled shell as the
// analyst-forecasts overlay (StockModal.tsx).

const RANGES: [PeRange, string][] = [["1Y", "two months"], ["2Y", "quarter"], ["5Y", "year"]];

interface Props {
  ticker: string;
  name: string;
  sector: string;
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

export default function PeHistory({ ticker, name, sector, eps, nowPe, peq, sectorPe, pending, loadSeries, onClose }: Props) {
  const [all, setAll] = useState<PePoint[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [range, setRange] = useState<PeRange>("5Y");
  const [picked, setPicked] = useState<number | null>(null);
  // `/s/TSM/pe`: the link opens the stock modal with this chart on top
  const share = useShare(tickerTarget(ticker, "pe"), ticker);

  useEffect(() => {
    let cancelled = false;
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
  const usual = useMemo(() => (all ? peUsual(all) : null), [all]);
  const now = nowPe != null && nowPe > 0 ? nowPe : null;
  const losing = now == null && !!all?.[all.length - 1]?.loss;
  const hasCols = cols.some((c) => c.state !== "none");

  // The scale runs a little past "higher than usual" (and past now). A freak period (172x after a
  // loss year) would flatten the rest, so it is cut there, with a break and its real number.
  const cap = usual
    ? Math.max(usual.hi * 1.6, (now ?? 0) * 1.12)
    : Math.max(...cols.map((c) => c.v ?? 0), now ?? 0) * 1.1 || 1;
  const pct = (v: number) => Math.max(2, (Math.min(v, cap) / cap) * 100);
  // zone names sit beside their band; a thin band pushes its neighbours' names 10% (~18px) away
  const mid = usual ? ((usual.lo + usual.hi) / 2 / cap) * 100 : 0;
  const zones = usual && [
    { k: "hi", name: "Higher", from: usual.hi, to: cap, at: Math.max(((usual.hi + cap) / 2 / cap) * 100, mid + 10) },
    { k: "mid", name: "Usual", from: usual.lo, to: usual.hi, at: mid },
    { k: "lo", name: "Lower", from: 0, to: usual.lo, at: Math.min((usual.lo / 2 / cap) * 100, mid - 10) },
  ];

  const headline = losing
    ? `No P/E right now: ${name} is losing money`
    : now == null
      ? "No P/E right now"
      : !usual
        ? `${name}'s P/E is ${x1(now)}`
        : now < usual.lo
          ? "The price is lower than usual for its profit"
          : now > usual.hi
            ? "The price is higher than usual for its profit"
            // just inside the band reads as a contradiction ("$10, usually $21"), so name the edge
            : now < usual.lo + (usual.med - usual.lo) / 3
              ? "The price is at the low end of its usual range"
              : now > usual.hi - (usual.hi - usual.med) / 3
                ? "The price is at the high end of its usual range"
                : "The price is in its usual range for its profit";
  const explain = now == null
    ? "P/E only works when a company makes a profit."
    : `You pay $${short(now)} for every $1 ${name} earns in a year.${usual ? ` Usually it is about $${short(usual.med)}.` : ""}`;

  const per = RANGES.find(([k]) => k === range)![1];
  const when = (c: (typeof cols)[number]) => (c.label === c.year ? c.year : `${c.label} ${c.year}`);
  const told = (c: (typeof cols)[number]) =>
    c.state === "ok" ? `${when(c)}: typically ${x1(c.v!)}, between ${x1(c.lo!)} and ${x1(c.hi!)}`
      : c.state === "loss" ? `${when(c)}: losing money, so there is no P/E`
        : c.state === "high" ? `${when(c)}: above ${PE_MAX}×`
          : `${when(c)}: no figure`;
  const hit = picked != null ? cols[picked] : undefined;

  return createPortal(
    <div className="mkm-scrim mkm-scrim-top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mkm-modal mkm-modal-fc" data-burst={share.burst ?? undefined} role="dialog" aria-modal="true" aria-label={`${ticker} P/E history`}>
        <div className="mkm-titlebar">
          <div className="mkm-fctitle">
            <div className="mkm-fcname">
              <span className="mkm-tkchip">{ticker}</span>
              <span className="mkm-fcco">{name}</span>
            </div>
            <div className="mkm-fcsub">Price compared with profit (P/E)</div>
          </div>
          <ShareButton what={`${ticker} P/E history`} onShare={share.onShare} />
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
                <div className={`pe-chart${zones ? " zoned" : ""}`}>
                  {zones && (
                    <div className="pe-zones" aria-hidden="true">
                      {zones.map((z) => (
                        <div key={z.k}>
                          <i className={z.k} style={{ bottom: `${(z.from / cap) * 100}%`, height: `${((z.to - z.from) / cap) * 100}%` }} />
                          <span className={z.k} style={{ bottom: `${z.at}%` }}>{z.name}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="pe-cols" role="group" aria-label={`Typical P/E per ${per}`} onPointerLeave={() => setPicked(null)}>
                    {cols.map((c, i) => {
                      const h = c.state === "ok" ? pct(c.v!) : c.state === "high" ? 100 : 0;
                      return (
                        <button key={c.label + c.year} type="button" className={`pe-col${picked === i ? " on" : ""}`} aria-label={told(c)}
                          onPointerEnter={() => setPicked(i)} onFocus={() => setPicked(i)} onClick={() => setPicked(i)}>
                          <span className="pe-track">
                            <i className={!h ? "nil" : c.state === "high" || c.v! > cap ? "cut" : undefined} style={h ? { height: `${h}%` } : undefined} />
                            <b className={h ? undefined : "nil"} style={{ bottom: `${h}%` }}>
                              {c.state === "ok" ? short(c.v!) + "×" : c.state === "loss" ? "Loss" : c.state === "high" ? `${PE_MAX}×+` : "—"}
                            </b>
                          </span>
                          {/* a phone has room for the first month only: "Jan" */}
                          <span className="pe-lab">{c.label.slice(0, range === "1Y" ? 3 : undefined)}{range === "1Y" && <em>{c.label.slice(3)}</em>}</span>
                          {range !== "5Y" && <span className="pe-yr">{i === 0 || cols[i - 1].year !== c.year ? c.year : ""}</span>}
                        </button>
                      );
                    })}
                    <div className="pe-col now">
                      <span className="pe-track">
                        <i className={now != null ? undefined : "nil"} style={now != null ? { height: `${pct(now)}%` } : undefined} />
                        <b className={now != null ? undefined : "nil"} style={{ bottom: now != null ? `${pct(now)}%` : 0 }}>{now != null ? short(now) + "×" : losing ? "Loss" : "—"}</b>
                      </span>
                      <span className="pe-lab">Now</span>
                      {range !== "5Y" && <span className="pe-yr" />}
                    </div>
                  </div>
                </div>
                <p className="pe-read" aria-live="polite">{hit ? told(hit) : `Each column is the typical P/E for that ${per === "two months" ? "two-month period" : per}.`}</p>
              </>
            )}

            <dl className="pe-facts">
              <div><dt>Usually</dt><dd>{usual ? x1(usual.med) : "—"}</dd></div>
              <div><dt>{sector ? `${secLabel(sector)} average` : "Sector average"}</dt><dd>{sectorPe != null ? x1(sectorPe) : "—"}</dd></div>
            </dl>
            <p className="pe-note">“Usual” is the middle half of the past 5 years. A low P/E is not always a bargain: it can mean investors expect profits to fall.</p>
          </div>
        </div>
        {share.burst && <ShareBurst id={share.burst} onDone={share.onBurstDone} />}
      </div>
    </div>,
    document.body,
  );
}
