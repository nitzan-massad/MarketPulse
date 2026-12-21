import { Fragment, useMemo, useState, type ReactNode } from "react";
import { fmtMc, fmtPx, secLabel, TIPS } from "../lib";
import Info from "./Info";
import { useStocks } from "../stocks";
import type { Stock } from "../types";
import type { Mark, MarkEntry } from "../watchlist";
import { aiTone, Chip, ConsPill } from "./StockTable";
import ThumbMark from "./ThumbMark";
import { LivePx } from "../LivePx";
import { warmChart } from "../warmChart";


const isStrongBuy = (r: Stock): boolean => (r.con || "").toLowerCase() === "strongbuy";

interface BestOfBestProps {
  onOpen: (s: Stock, list?: Stock[]) => void;
  marks: Record<string, MarkEntry>;
  onMark: (t: string, v: Mark) => void;
}

export function Card({
  s,
  onOpen,
  crown,
  badge,
  tests,
  why,
  marks,
  onMark,
}: {
  s: Stock;
  onOpen: (s: Stock) => void;
  crown?: boolean;
  badge?: ReactNode;
  /** Pass / fail of the 3 Best-picks tests (analysts, Pulse, AI), drawn as ✓ / ✕ on each badge. */
  tests?: [boolean, boolean, boolean];
  /** One line on what a near-miss lacks, e.g. "AI score 73, needs 75". */
  why?: string;
  marks: Record<string, MarkEntry>;
  onMark: (t: string, v: Mark) => void;
}) {
  const mv = marks[s.t]?.v;
  const up = s.up == null ? null : (s.up > 0 ? "+" : "") + s.up.toFixed(Math.abs(s.up) >= 100 ? 0 : 1) + "%";
  return (
    // a div (not button) so the thumb buttons can nest inside; still fully clickable
    <div
      role="button"
      tabIndex={0}
      className={`pk-card${crown ? " crown" : ""}`}
      {...warmChart(s.t)}
      onClick={() => onOpen(s)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(s);
        }
      }}
      aria-label={`Open ${s.t} — ${s.n} detail`}
    >
      <div className="pk-top">
        <div className="pk-id">
          <span className={`pk-tk${mv === "up" ? " mk-up" : mv === "down" ? " mk-down" : ""}`}>{s.t}</span>
          {badge}
          <span className="pk-co">{s.n || ""}</span>
        </div>
        <ThumbMark split ticker={s.t} mark={marks[s.t]} onMark={(v) => onMark(s.t, v)} />
      </div>

      <div className="pk-hero">
        <div>
          <div className="pk-px"><LivePx t={s.t} px={s.px} track /></div>
          <div className="pk-lab">Price</div>
        </div>
        <div className="pk-upw">
          <div className={`pk-up${s.up != null && s.up < 0 ? " neg" : ""}`}>{up ?? "—"}</div>
          <div className="pk-lab">Upside to target</div>
        </div>
      </div>

      <div className="pk-badges">
        <div className="pk-b">
          <span className="pk-bl">{tests && <TestMark ok={tests[0]} />}Analysts</span>
          <ConsPill con={s.con} />
        </div>
        <div className="pk-b">
          <span className="pk-bl">{tests && <TestMark ok={tests[1]} />}Pulse Score</span>
          <Chip v={s.ss} />
        </div>
        <div className="pk-b">
          <span className="pk-bl">{tests && <TestMark ok={tests[2]} />}AI score</span>
          {s.ai == null ? (
            <span className="dash">—</span>
          ) : (
            <span className={`pk-ai ${aiTone(s.air)}`}>{s.ai}</span>
          )}
        </div>
      </div>

      {why && <div className="pk-why">{why}</div>}

      <div className="pk-foot">
        <span>{s.sec ? secLabel(s.sec) : "—"}</span>
        <span>{fmtMc(s.mc)} company value</span>
      </div>
    </div>
  );
}

function TestMark({ ok }: { ok: boolean }) {
  return (
    <span className={`pk-test${ok ? " ok" : " no"}`} role="img" aria-label={ok ? "passes" : "misses"}>
      {ok ? "✓" : "✕"}
    </span>
  );
}

const conLabel = (con: string | null | undefined): string =>
  con ? con.replace(/([a-z])([A-Z])/g, "$1 $2") : "no rating";

export default function BestOfBest({ onOpen, marks, onMark }: BestOfBestProps) {
  const STOCKS = useStocks();
  const { crown, two, one, aiThreshold } = useMemo(() => {
    const ai = STOCKS.map((r) => r.ai)
      .filter((x): x is number => x != null)
      .sort((a, b) => a - b);
    const aiThreshold = ai[Math.ceil(0.9 * ai.length) - 1];
    const aiOk = (r: Stock) => r.ai != null && r.ai >= aiThreshold;

    const crown = STOCKS.filter((r) => isStrongBuy(r) && r.ss === 10 && aiOk(r)).sort(
      (a, b) => (b.ai! - a.ai!) || ((b.up ?? -Infinity) - (a.up ?? -Infinity)),
    );
    const crownSet = new Set(crown.map((r) => r.t));
    // every other perfect Pulse Score: split by how many of the other two tests it still passes
    const rest = STOCKS.filter((r) => r.ss === 10 && !crownSet.has(r.t)).sort(
      (a, b) => (b.ai ?? -Infinity) - (a.ai ?? -Infinity),
    );
    const two = rest.filter((r) => isStrongBuy(r) || aiOk(r));
    const one = rest.filter((r) => !isStrongBuy(r) && !aiOk(r));
    return { crown, two, one, aiThreshold };
  }, [STOCKS]);
  // order the modal's ‹ › arrows page through: all 3 first, then 2 of 3, then 1 of 3
  const navList = [...crown, ...two, ...one];

  const testsOf = (r: Stock): [boolean, boolean, boolean] => [isStrongBuy(r), r.ss === 10, r.ai != null && r.ai >= aiThreshold];

  const [sort, setSort] = useState<SortKey>("ai");
  const [open, setOpen] = useState<string | null>(null);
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
    { key: "two", label: two.every(isStrongBuy) ? `Pass 2 · AI score under ${aiThreshold}` : "Pass 2 of 3", list: two },
    { key: "one", label: "Pass 1 of 3", list: one },
  ].filter((g) => g.list.length > 0 || g.key === "all");

  const pct = (v: number | null | undefined, dp = 1): string =>
    v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(Math.abs(v) >= 100 ? 0 : dp) + "%";

  const rowsOf = (list: Stock[]) =>
    sorted(list).map((r) => {
      const tests = testsOf(r);
      const passed = tests.filter(Boolean).length;
      const isOpen = open === r.t;
      const aiUp = r.aipt != null && r.px ? ((r.aipt - r.px) / r.px) * 100 : null;
      const tot = r.b + r.h + r.s;
      return (
        <Fragment key={r.t}>
          <tr
            className={`bt-row${isOpen ? " open" : ""}`}
            {...warmChart(r.t)}
            onClick={() => setOpen(isOpen ? null : r.t)}
          >
            <td className="bt-stock">
              <button
                type="button"
                className="bt-tog"
                aria-expanded={isOpen}
                aria-label={`${r.t} details`}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(isOpen ? null : r.t);
                }}
              >
                <b>{r.t}</b>
                <span>{r.n}</span>
              </button>
            </td>
            <td className="bt-num">
              <LivePx t={r.t} px={r.px} />
              <small className={`bt-chg${r.chg != null && r.chg < 0 ? " neg" : ""}`}>{pct(r.chg, 2)}</small>
            </td>
            <td className={`bt-num bt-up${r.up != null && r.up < 0 ? " neg" : ""}`}>{pct(r.up)}</td>
            <td className="bt-c">
              <span className="bp-dots" role="img" aria-label={`Passes ${passed} of 3 tests`}>
                {tests.map((ok, i) => <i key={i} className={ok ? "y" : "n"} />)}
              </span>
            </td>
            <td className="bt-num bt-wide bt-ai">{r.ai ?? "—"}</td>
            <td className="bt-wide bt-sec">{r.sec ? secLabel(r.sec) : "—"}</td>
            <td className="bt-num bt-wide">{fmtMc(r.mc)}</td>
            <td className="bt-chev" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><path d={isOpen ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} /></svg>
            </td>
          </tr>
          {isOpen && (
            <tr className="bt-detail">
              <td colSpan={8}>
                <div className="bt-dwrap">
                  {r.desc && (
                    <div className="bd-about">
                      <span className="bd-k">About</span>
                      <p className="bd-desc">{r.desc}</p>
                    </div>
                  )}
                  <dl className="bd-grid">
                    <div><dt>Price</dt><dd><LivePx t={r.t} px={r.px} /><small className={`bt-chg${r.chg != null && r.chg < 0 ? " neg" : ""}`}>{pct(r.chg, 2)} today</small></dd></div>
                    <div><dt>Analyst target</dt><dd>{fmtPx(r.pt)}<small className={`bt-chg${r.up != null && r.up < 0 ? " neg" : ""}`}>{pct(r.up)}</small></dd></div>
                    <div><dt>AI target</dt><dd>{fmtPx(r.aipt)}<small className={`bt-chg${aiUp != null && aiUp < 0 ? " neg" : ""}`}>{pct(aiUp)}</small></dd></div>
                    <div><dt>Company value</dt><dd>{fmtMc(r.mc)}</dd></div>
                    <div><dt>Sector</dt><dd>{r.sec ? secLabel(r.sec) : "—"}</dd></div>
                    <div><dt>AI view</dt><dd>{r.air ? r.air.replace(/([a-z])([A-Z])/g, "$1 $2") : "—"}</dd></div>
                  </dl>
                  {tot > 0 && (
                    <div className="bd-split">
                      <span className="bd-lab">{tot} analysts</span>
                      <span className="bd-bar" aria-hidden="true">
                        {r.b > 0 && <i className="b" style={{ flex: r.b }} />}
                        {r.h > 0 && <i className="h" style={{ flex: r.h }} />}
                        {r.s > 0 && <i className="s" style={{ flex: r.s }} />}
                      </span>
                      <span className="bd-cnt">{r.b} Buy · {r.h} Hold · {r.s} Sell</span>
                    </div>
                  )}
                  <div className="bd-foot" onClick={(e) => e.stopPropagation()}>
                    <ul className="bd-tests" aria-label="Tests">
                      <li className={tests[0] ? "y" : "n"}>{tests[0] ? "Strong Buy" : shortCon(r.con)}</li>
                      <li className={tests[1] ? "y" : "n"}>Pulse {r.ss ?? "—"}/10</li>
                      <li className={tests[2] ? "y" : "n"}>AI {r.ai ?? "—"}{tests[2] ? "" : `/${aiThreshold}`}</li>
                    </ul>
                    <div className="bd-acts">
                      <ThumbMark split ticker={r.t} mark={marks[r.t]} onMark={(v) => onMark(r.t, v)} />
                      <button type="button" className="bt-open" onClick={() => onOpen(r, navList)}>
                        Open {r.t}
                      </button>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          )}
        </Fragment>
      );
    });

  return (
    <div className="bob">
      <header className="bob-masthead">
        <h2 className="bob-title">Best picks</h2>
        <p className="bob-dek">Stocks that pass 3 tests. Each dot is one test.</p>
        <ol className="bp-tests">
          <li><span className="bp-n">1</span><span><b>Analysts</b> Strong Buy</span><Info tip={TIPS.rating} label="Analyst rating" /></li>
          <li><span className="bp-n">2</span><span><b>Pulse Score</b> 10/10</span><Info tip={TIPS.pulse} label="Pulse Score" /></li>
          <li><span className="bp-n">3</span><span><b>AI score</b> {aiThreshold}+</span><Info tip={TIPS.ai} label="AI score" /></li>
        </ol>
        <p className="bp-key">
          <span className="bp-dots" aria-hidden="true"><i className="y" /></span> passes
          <span className="bp-dots" aria-hidden="true"><i className="n" /></span> misses
        </p>
      </header>

      <div className="bt-bar">
        <label className="bt-sort" htmlFor="bob-sort">Sort by</label>
        <select id="bob-sort" className="bt-select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          {(Object.keys(SORTS) as SortKey[]).map((k) => (
            <option key={k} value={k}>{SORTS[k].label}</option>
          ))}
        </select>
        <span className="bt-hint">Select a row for details</span>
      </div>

      <div className="bt-wrap">
        <table className="bt">
          <thead>
            <tr>
              <th>Stock</th>
              <th className="bt-num">Price</th>
              <th className="bt-num">Upside</th>
              <th className="bt-c">Tests</th>
              <th className="bt-num bt-wide">AI score</th>
              <th className="bt-wide">Sector</th>
              <th className="bt-num bt-wide">Value</th>
              <th><span className="sr-only">Details</span></th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.key}>
                <tr className={`bt-grp ${g.key}${shut.has(g.key) ? " shut" : ""}`}>
                  <td colSpan={8}>
                    <button
                      type="button"
                      className="bt-grp-btn"
                      aria-expanded={!shut.has(g.key)}
                      onClick={() => toggleGroup(g.key)}
                    >
                      <span className="bp-dots" aria-hidden="true">
                        {[0, 1, 2].map((i) => (
                          <i key={i} className={i < (g.key === "all" ? 3 : g.key === "two" ? 2 : 1) ? "y" : "n"} />
                        ))}
                      </span>
                      {g.label} <span className="bt-grp-n">· {g.list.length}</span>
                      <span className="bt-grp-act">{shut.has(g.key) ? "Show" : "Hide"}</span>
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={shut.has(g.key) ? "M6 9l6 6 6-6" : "M6 15l6-6 6 6"} />
                      </svg>
                    </button>
                  </td>
                </tr>
                {shut.has(g.key) ? null : g.list.length === 0 ? (
                  <tr><td colSpan={8} className="bob-empty">No stock passes all 3 tests right now.</td></tr>
                ) : (
                  rowsOf(g.list)
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type SortKey = "ai" | "up" | "mc";
const SORTS: Record<SortKey, { label: string; cmp: (a: Stock, b: Stock) => number }> = {
  ai: { label: "AI score", cmp: (a, b) => (b.ai ?? -Infinity) - (a.ai ?? -Infinity) || (b.up ?? -Infinity) - (a.up ?? -Infinity) },
  up: { label: "Upside", cmp: (a, b) => (b.up ?? -Infinity) - (a.up ?? -Infinity) },
  mc: { label: "Company value", cmp: (a, b) => (b.mc ?? -Infinity) - (a.mc ?? -Infinity) },
};
