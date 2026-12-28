import { useMemo, useState } from "react";
import { fmtMc, fmtPx, secLabel, TIPS } from "../lib";
import Info from "./Info";
import { useStocks } from "../stocks";
import type { Stock } from "../types";
import type { Mark, MarkEntry } from "../watchlist";
import ThumbMark from "./ThumbMark";
import { LivePx } from "../LivePx";
import { warmChart } from "../warmChart";
import BackToTop from "./BackToTop";


const isStrongBuy = (r: Stock): boolean => (r.con || "").toLowerCase() === "strongbuy";

interface BestOfBestProps {
  onOpen: (s: Stock, list?: Stock[]) => void;
  marks: Record<string, MarkEntry>;
  onMark: (t: string, v: Mark) => void;
}

const conLabel = (con: string | null | undefined): string =>
  con ? con.replace(/([a-z])([A-Z])/g, "$1 $2") : "no rating";

export default function BestOfBest({ onOpen, marks, onMark }: BestOfBestProps) {
  const STOCKS = useStocks();
  const { crown, two, aiThreshold } = useMemo(() => {
    const ai = STOCKS.map((r) => r.ai)
      .filter((x): x is number => x != null)
      .sort((a, b) => a - b);
    const aiThreshold: number | undefined = ai[Math.ceil(0.9 * ai.length) - 1];
    const aiOk = (r: Stock) => r.ai != null && aiThreshold != null && r.ai >= aiThreshold;

    const crown = STOCKS.filter((r) => isStrongBuy(r) && r.ss === 10 && aiOk(r)).sort(
      (a, b) => (b.ai! - a.ai!) || ((b.up ?? -Infinity) - (a.up ?? -Infinity)),
    );
    const crownSet = new Set(crown.map((r) => r.t));
    // every other perfect Pulse Score: split by how many of the other two tests it still passes
    const rest = STOCKS.filter((r) => r.ss === 10 && !crownSet.has(r.t)).sort(
      (a, b) => (b.ai ?? -Infinity) - (a.ai ?? -Infinity),
    );
    // a stock passing only the Pulse Score test isn't a "best pick": the Stocks list already has it
    const two = rest.filter((r) => isStrongBuy(r) || aiOk(r));
    return { crown, two, aiThreshold };
  }, [STOCKS]);

  const testsOf = (r: Stock): [boolean, boolean, boolean] => [isStrongBuy(r), r.ss === 10, r.ai != null && aiThreshold != null && r.ai >= aiThreshold];

  const [sort, setSort] = useState<SortKey>("ai");
  // groups folded shut by the reader (all start open)
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  const toggleGroup = (k: string) =>
    setShut((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  const sorted = (list: Stock[]) => [...list].sort(SORTS[sort].cmp);

  const shortCon = (con: string | null): string =>
    !con ? "—" : (con || "").toLowerCase() === "strongbuy" ? "SB" : conLabel(con).replace("Neutral", "Hold");

  const groups: { key: string; label: string; list: Stock[] }[] = [
    { key: "all", label: "Pass all 3", list: crown },
    { key: "two", label: two.every(isStrongBuy) && aiThreshold != null ? `Pass 2 · AI score under ${aiThreshold}` : "Pass 2 of 3", list: two },
  ].filter((g) => g.list.length > 0 || g.key === "all");
  // the modal's ‹ › arrows page through the cards as shown: this sort, open groups only
  const navList = groups.filter((g) => !shut.has(g.key)).flatMap((g) => sorted(g.list));

  const pct = (v: number | null | undefined, dp = 1): string =>
    v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(Math.abs(v) >= 100 ? 0 : dp) + "%";

  const cardOf = (r: Stock) => {
    const tests = testsOf(r);
    return (
      // The ticker is the card's one button, stretched over the whole card (.bc-open::after), so a
      // tap anywhere opens it; the thumbs sit above that layer as buttons of their own. No button
      // inside a button, so a screen reader reads the card's content as text.
      <div key={r.t} className="bc-card" {...warmChart(r.t)}>
        <div className="bc-top">
          <div className="bc-id">
            <button type="button" className="bc-open" onClick={() => onOpen(r, navList)} aria-label={`Open ${r.t}, ${r.n}`}>
              <b>{r.t}</b>
            </button>
            <span title={r.n || undefined}>{r.n}</span>
          </div>
          <div className="bc-marks">
            <ThumbMark split ticker={r.t} mark={marks[r.t]} onMark={(v) => onMark(r.t, v)} />
          </div>
        </div>
        <div className="bc-nums">
          <div className="bc-stat">
            <span className="bc-lab">Upside</span>
            <span className={`bc-upv${r.up != null && r.up < 0 ? " neg" : ""}`}>{pct(r.up)}</span>
            <span className="bc-sub">Target {fmtPx(r.pt)}</span>
          </div>
          <div className="bc-stat bc-stat-r">
            <span className="bc-lab">Price</span>
            <span className="bc-pxv"><LivePx t={r.t} px={r.px} /></span>
            <span className={`bc-sub bt-chg${r.chg != null && r.chg < 0 ? " neg" : ""}`}>{pct(r.chg, 2)} today</span>
          </div>
        </div>
        <ul className="bd-tests bc-tests" aria-label="Tests">
          <li className={tests[0] ? "y" : "n"}>{tests[0] ? "Strong Buy" : shortCon(r.con)}</li>
          <li className={tests[1] ? "y" : "n"}>Pulse {r.ss ?? "—"}</li>
          <li className={tests[2] ? "y" : "n"}>AI {r.ai ?? "—"}</li>
        </ul>
        <dl className="bc-foot">
          <div><dt>Sector</dt><dd>{r.sec ? secLabel(r.sec) : "—"}</dd></div>
          <div className="bc-stat-r"><dt>Company value</dt><dd>{fmtMc(r.mc)}</dd></div>
        </dl>
      </div>
    );
  };


  return (
    <div className="bob">
      <header className="bob-masthead">
        <h2 className="bob-title">Best picks</h2>
        <p className="bob-dek">Stocks that pass 3 tests. Each dot is one test.</p>
        <ol className="bp-tests">
          <li><span className="bp-n">1</span><span><b>Analysts</b> Strong Buy</span><Info tip={TIPS.rating} label="Analyst rating" /></li>
          <li><span className="bp-n">2</span><span><b>Pulse Score</b> 10/10</span><Info tip={TIPS.pulse} label="Pulse Score" /></li>
          {/* no AI scores in this snapshot (a partial refresh): no threshold to state */}
          {aiThreshold != null && <li><span className="bp-n">3</span><span><b>AI score</b> {aiThreshold}+</span><Info tip={TIPS.ai} label="AI score" /></li>}
        </ol>
      </header>

      <div className="bt-bar">
        <label className="bt-sort" htmlFor="bob-sort">Sort by</label>
        <select id="bob-sort" className="bt-select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          {(Object.keys(SORTS) as SortKey[]).map((k) => (
            <option key={k} value={k}>{SORTS[k].label}</option>
          ))}
        </select>
      </div>

      {groups.map((g) => {
        const isShut = shut.has(g.key);
        return (
          <section key={g.key} className={`bc-grp ${g.key}${isShut ? " shut" : ""}`} aria-label={g.label}>
            <div className="bc-head">
              <button
                type="button"
                className="bc-toggle"
                aria-expanded={!isShut}
                aria-controls={`bc-strip-${g.key}`}
                onClick={() => toggleGroup(g.key)}
              >
                <span className="bp-dots" aria-hidden="true">
                  {[0, 1, 2].map((i) => (
                    <i key={i} className={i < (g.key === "all" ? 3 : g.key === "two" ? 2 : 1) ? "y" : "n"} />
                  ))}
                </span>
                <span className="bc-gl">{g.label}</span>
                <span className="bc-gn">{g.list.length}</span>
                <svg className="bc-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={isShut ? "M6 9l6 6 6-6" : "M6 15l6-6 6 6"} />
                </svg>
              </button>
            </div>
            {!isShut &&
              (g.list.length === 0 ? (
                <p className="bob-empty">No stock passes all 3 tests right now.</p>
              ) : (
                <div className="bc-strip" id={`bc-strip-${g.key}`}>
                  {sorted(g.list).map(cardOf)}
                </div>
              ))}
          </section>
        );
      })}
      <BackToTop />
    </div>
  );
}

type SortKey = "ai" | "up" | "mc";
const SORTS: Record<SortKey, { label: string; cmp: (a: Stock, b: Stock) => number }> = {
  ai: { label: "AI score", cmp: (a, b) => (b.ai ?? -Infinity) - (a.ai ?? -Infinity) || (b.up ?? -Infinity) - (a.up ?? -Infinity) },
  up: { label: "Upside", cmp: (a, b) => (b.up ?? -Infinity) - (a.up ?? -Infinity) },
  mc: { label: "Company value", cmp: (a, b) => (b.mc ?? -Infinity) - (a.mc ?? -Infinity) },
};
