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

function UpBar({ up }: { up: number | null }) {
  if (up == null) return <span className="dash">—</span>;
  const neg = up < 0;
  const val = (up > 0 ? "+" : "") + up.toFixed(up >= 100 ? 0 : 1) + "%";
  return (
    <div className="bob-up">
      <span className={`bob-upval${neg ? " neg" : ""}`}>
        {val}
      </span>
    </div>
  );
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
  return (
    // a div (not button) so the thumb buttons can nest inside; still fully clickable
    <div
      role="button"
      tabIndex={0}
      className={`bob-card ${crown ? "crown" : ""}`}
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
      <div className="bob-card-head">
        <div className="bob-ident">
          {crown && <span className="bob-star" aria-hidden="true">★</span>}
          <span className={`bob-tk ${mv === "up" ? "mk-up" : mv === "down" ? "mk-down" : ""}`}>{s.t}</span>
          {badge}
          <span className="bob-co">{s.n || ""}</span>
          <ThumbMark mark={marks[s.t]} onMark={(v) => onMark(s.t, v)} />
        </div>
        <span className="bob-sec">{s.sec ? secLabel(s.sec) : "—"}</span>
      </div>

      <div className="bob-metrics">
        <div className="bob-m">
          <span className="bob-k">Price<Info tip={TIPS.price} label="Price" /></span>
          <span className="bob-v mono"><LivePx t={s.t} px={s.px} track /></span>
        </div>
        <div className="bob-m">
          <span className="bob-k">Upside<Info tip={TIPS.upside} label="Upside" /></span>
          <UpBar up={s.up} />
        </div>
        <div className="bob-m">
          <span className="bob-k">Analyst rating<Info tip={TIPS.rating} label="Analyst rating" /></span>
          <span className="bob-v">
            <ConsPill con={s.con} />
            <span className="bob-dist">
              {s.b}·{s.h}·{s.s}
            </span>
          </span>
        </div>
        <div className="bob-m">
          <span className="bob-k">Pulse Score<Info tip={TIPS.pulse} label="Pulse Score" /></span>
          <span className="bob-v">
            <Chip v={s.ss} />
          </span>
        </div>
        <div className="bob-m">
          <span className="bob-k">AI score<Info tip={TIPS.ai} label="AI score" /></span>
          <span className="bob-v">
            {s.ai == null ? (
              <span className="dash">—</span>
            ) : (
              <span className="bob-ai">
                {s.ai}
                {s.air ? <span className={`tag ${aiTone(s.air)}`}>{s.air}</span> : null}
              </span>
            )}
          </span>
        </div>
        <div className="bob-m">
          <span className="bob-k">Company value<Info tip={TIPS.mc} label="Company value" /></span>
          <span className="bob-v mono">{fmtMc(s.mc)}</span>
        </div>
      </div>
    </div>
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
            <b>{crown.length}</b> Triple Crown
          </span>
          <span className="dot">·</span>
          <span>
            <b>{alsoSs10.length}</b> more with a perfect Pulse Score
          </span>
        </div>
      </header>

      <section className="bob-section crown-section">
        <div className="bob-sechdr">
          <h2>
            <span className="bob-star" aria-hidden="true">★</span> Triple Crown
            <Info tip={TIPS.crown} label="Triple Crown" />
          </h2>
          <p>Strong Buy, Pulse Score 10 and a top-10% AI score, all at once.</p>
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
