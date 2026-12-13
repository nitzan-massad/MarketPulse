import { useMemo, type ReactNode } from "react";
import { fmtMc, secLabel, TIPS } from "../lib";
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
  marks,
  onMark,
}: {
  s: Stock;
  onOpen: (s: Stock) => void;
  crown?: boolean;
  badge?: ReactNode;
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
          <span className="pk-bl">Analysts</span>
          <ConsPill con={s.con} />
        </div>
        <div className="pk-b">
          <span className="pk-bl">Pulse Score</span>
          <Chip v={s.ss} />
        </div>
        <div className="pk-b">
          <span className="pk-bl">AI score</span>
          {s.ai == null ? (
            <span className="dash">—</span>
          ) : (
            <span className={`pk-ai ${aiTone(s.air)}`}>{s.ai}</span>
          )}
        </div>
      </div>

      <div className="pk-foot">
        <span>{s.sec ? secLabel(s.sec) : "—"}</span>
        <span>{fmtMc(s.mc)} company value</span>
      </div>
    </div>
  );
}

/** One line under the page heading that explains every number on a card. */
function Legend() {
  return (
    <p className="pk-legend">
      <span>Upside<Info tip={TIPS.upside} label="Upside" /></span>
      <span>Analysts<Info tip={TIPS.rating} label="Analyst rating" /></span>
      <span>Pulse Score<Info tip={TIPS.pulse} label="Pulse Score" /></span>
      <span>AI score<Info tip={TIPS.ai} label="AI score" /></span>
      <span>Company value<Info tip={TIPS.mc} label="Company value" /></span>
    </p>
  );
}

export default function BestOfBest({ onOpen, marks, onMark }: BestOfBestProps) {
  const STOCKS = useStocks();
  const { crown, alsoSs10, aiThreshold } = useMemo(() => {
    const ai = STOCKS.map((r) => r.ai)
      .filter((x): x is number => x != null)
      .sort((a, b) => a - b);
    const aiThreshold = ai[Math.ceil(0.9 * ai.length) - 1];

    const crown = STOCKS.filter(
      (r) => isStrongBuy(r) && r.ss === 10 && r.ai != null && r.ai >= aiThreshold,
    ).sort((a, b) => (b.ai! - a.ai!) || ((b.up ?? -Infinity) - (a.up ?? -Infinity)));

    const crownSet = new Set(crown.map((r) => r.t));
    const alsoSs10 = STOCKS.filter((r) => r.ss === 10 && !crownSet.has(r.t)).sort(
      (a, b) => (b.ai ?? -Infinity) - (a.ai ?? -Infinity),
    );

    return { crown, alsoSs10, aiThreshold };
  }, [STOCKS]);
  // order the modal's ‹ › arrows page through: crown first, then the also-10 grid
  const navList = [...crown, ...alsoSs10];

  return (
    <div className="bob">
      <header className="bob-masthead">
        <h2 className="bob-title">
          Best picks
        </h2>
        <p className="bob-dek">
          Stocks that score at the top on analysts, Pulse Score and AI score (AI score {aiThreshold} or higher).
        </p>
        <div className="bob-counts">
          <span>
            <b>{crown.length}</b> where all three agree
          </span>
          <span className="dot">·</span>
          <span>
            <b>{alsoSs10.length}</b> more with a perfect Pulse Score
          </span>
        </div>
        <Legend />
      </header>

      <section className="bob-section crown-section">
        <div className="bob-sechdr">
          <h2>
            All three agree
            <Info tip={TIPS.crown} label="All three agree" />
          </h2>
          <p>Analysts say Strong Buy, the Pulse Score is a perfect 10, and the AI score is in the top 10%.</p>
        </div>
        {crown.length === 0 ? (
          <div className="bob-empty">No names currently clear all three bars.</div>
        ) : (
          <div className="bob-grid">
            {crown.map((s) => (
              <Card key={s.t} s={s} onOpen={(st) => onOpen(st, navList)} crown marks={marks} onMark={onMark} />
            ))}
          </div>
        )}
      </section>

      <section className="bob-section">
        <div className="bob-sechdr">
          <h2>Also strong: Pulse Score 10</h2>
          <p>A perfect Pulse Score, with an AI score just below the top 10%.</p>
        </div>
        {alsoSs10.length === 0 ? (
          <div className="bob-empty">Nothing else at a perfect Pulse Score.</div>
        ) : (
          <div className="bob-grid">
            {alsoSs10.map((s) => (
              <Card key={s.t} s={s} onOpen={(st) => onOpen(st, navList)} marks={marks} onMark={onMark} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
