import { useEffect, useId, useRef, useState } from "react";
import TapSwitch from "./TapSwitch";
import { createPortal } from "react-dom";
import type { Mark, MarkEntry } from "../watchlist";
import { DATE_LOCALE } from "../lib";

export function fmtMarkDate(ms: number): string {
  return new Date(ms).toLocaleDateString(DATE_LOCALE, { year: "numeric", month: "short", day: "numeric" });
}

const UP = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
  </svg>
);
const DOWN = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zM17 2h2.67A2 2 0 0 1 22 4v7a2 2 0 0 1-2 2h-3" />
  </svg>
);

// filled thumb used by the flying press animation (coloured by direction via CSS)
const FILL_THUMB = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M2 21h4V9H2v12zM23 10c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.6 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z" />
  </svg>
);

// ---- the 20 press animations. On each press a random one plays (no immediate
// repeat), fired from the pressed thumb and coloured by direction. ----
type Kind =
  | "thumb" | "thumb-ring" | "thumb-ring2" | "thumb-glow"
  | "burst" | "rocket" | "rain" | "mega" | "hello" | "grip" | "sparkle";
interface Anim {
  cls: string;
  kind: Kind;
  spread?: "cone" | "radial";
  frames?: [string, string]; // intermediate hand poses (final thumb is direction-based)
}
const ANIMS: Anim[] = [
  { cls: "a-spin", kind: "thumb-ring" },
  { cls: "a-coin", kind: "thumb" },
  { cls: "a-backflip", kind: "thumb" },
  { cls: "a-barrel", kind: "thumb" },
  { cls: "a-hello", kind: "hello", frames: ["✋", "👋"] },
  { cls: "a-grip", kind: "grip", frames: ["✊", "🖐️"] },
  { cls: "a-confetti", kind: "burst", spread: "cone" },
  { cls: "a-firework", kind: "burst", spread: "radial" },
  { cls: "a-jelly", kind: "thumb-glow" },
  { cls: "a-rocket", kind: "rocket" },
  { cls: "a-stamp", kind: "thumb-ring" },
  { cls: "a-tumble", kind: "thumb" },
  { cls: "a-ripple", kind: "thumb-ring2" },
  { cls: "a-orbit", kind: "thumb" },
  { cls: "a-glitch", kind: "thumb" },
  { cls: "a-rain", kind: "rain" },
  { cls: "a-heart", kind: "thumb-glow" },
  { cls: "a-sparkle", kind: "sparkle", frames: ["", "👋"] },
  { cls: "a-boom", kind: "thumb" },
  { cls: "a-mega", kind: "mega", spread: "radial" },
];
let lastAnim = -1; // module-level: no immediate repeat, even across different thumbs

const cssv = (o: Record<string, string>) => o as unknown as React.CSSProperties;

function particles(spread: "cone" | "radial") {
  return Array.from({ length: 12 }, (_, i) => {
    const ang = spread === "cone" ? -140 + (i / 11) * 100 : (i / 12) * 360;
    const r = 46 + (i % 3) * 8;
    const rad = (ang * Math.PI) / 180;
    return <span key={"p" + i} className="tf-p" style={cssv({ "--dx": Math.round(Math.cos(rad) * r) + "px", "--dy": Math.round(Math.sin(rad) * r) + "px" })} />;
  });
}
function sparkles() {
  const pos: [number, number][] = [[-30, -24], [28, -26], [-34, 10], [32, 8], [0, -38], [6, 26]];
  return pos.map((p, i) => (
    <span key={"s" + i} className="tf-sp" style={cssv({ "--dx": p[0] + "px", "--dy": p[1] + "px" })}>✨</span>
  ));
}
function rain(dir: Mark) {
  return Array.from({ length: 9 }, (_, i) => {
    const dx = Math.round(-40 + (i / 8) * 80);
    const dy = -30 - (i % 3) * 22;
    const rot = -40 + i * 11 + "deg";
    return <span key={"r" + i} className="tf-rp" style={cssv({ "--dx": dx + "px", "--dy": dy + "px", "--rot": rot })}>{dir === "up" ? "👍" : "👎"}</span>;
  });
}
function layers(a: Anim, dir: Mark) {
  const big = <span key="big" className="tf-big">{FILL_THUMB}</span>;
  const end = dir === "up" ? "👍" : "👎";
  switch (a.kind) {
    case "thumb": return [big];
    case "thumb-ring": return [big, <span key="r" className="tf-ring" />];
    case "thumb-ring2": return [big, <span key="r" className="tf-ring" />, <span key="r2" className="tf-ring2" />];
    case "thumb-glow": return [big, <span key="g" className="tf-glow" />];
    case "burst": return [big, <span key="g" className="tf-glow" />, ...particles(a.spread!)];
    case "rocket": return [big, <span key="r" className="tf-ring" />];
    case "rain": return [big, ...rain(dir)];
    case "mega": return [<span key="f" className="tf-flash" />, big, <span key="r" className="tf-ring" />, <span key="r2" className="tf-ring2" />, ...particles(a.spread!)];
    case "hello": return [
      <span key="h" className="tf-halo" />,
      <span key="f1" className="tf-frame tf-f1">{a.frames![0]}</span>,
      <span key="f2" className="tf-frame tf-f2">{a.frames![1]}</span>,
      <span key="f3" className="tf-frame tf-f3">{end}</span>,
    ];
    case "grip": return [
      <span key="f1" className="tf-frame tf-f1">{a.frames![0]}</span>,
      <span key="f2" className="tf-frame tf-f2">{a.frames![1]}</span>,
      <span key="f3" className="tf-frame tf-f3">{end}</span>,
    ];
    case "sparkle": return [
      <span key="f2" className="tf-frame tf-f2">{a.frames![1]}</span>,
      <span key="f3" className="tf-frame tf-f3">{end}</span>,
      ...sparkles(),
    ];
  }
}

interface Props {
  mark?: MarkEntry;
  onMark: (v: Mark) => void;
  /** modal: keep both thumbs visible. table/rows: hide the unpicked one (but
   *  still reserve its space) once a choice is made. */
  both?: boolean;
  /** table: ONE icon; tapping it opens a small Like / Dislike popover */
  compact?: boolean;
  /** for the compact trigger's accessible name ("Rate SOC") */
  ticker?: string;
  /** both thumbs in one split pill, icons only, with a hover note on what each does */
  split?: boolean;
}

interface Burst { x: number; y: number; dir: Mark; anim: number; k: number }

// Thumbs-up/down "read & liked it" control. Both thumb slots and a date line are
// ALWAYS rendered (the unpicked thumb is only made invisible in row mode, never
// removed), so pressing colours + dates in place without any layout jump.
export default function ThumbMark({ mark, onMark, both, compact, ticker, split }: Props) {
  const v = mark?.v;
  const [burst, setBurst] = useState<Burst | null>(null);
  const kRef = useRef(0);
  const trig = useRef<HTMLButtonElement>(null);
  const [pop, setPop] = useState<{ left: number; top: number } | null>(null);
  const [tip, setTip] = useState<{ which: Mark; x: number; y: number; below: boolean } | null>(null);
  const tipId = useId();
  // the tip is pinned to where the button was: a scroll would leave it floating, so close it
  useEffect(() => {
    if (!tip) return;
    const off = () => setTip(null);
    window.addEventListener("scroll", off, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", off, { capture: true });
  }, [tip]);
  useEffect(() => {
    if (!pop) return;
    const close = (e: Event) => {
      if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
      const t = e.target as HTMLElement;
      if (e.type === "pointerdown" && (t.closest?.(".tmk-pop") || trig.current?.contains(t))) return;
      setPop(null);
    };
    addEventListener("pointerdown", close, true);
    addEventListener("keydown", close);
    addEventListener("scroll", close, true);
    return () => {
      removeEventListener("pointerdown", close, true);
      removeEventListener("keydown", close);
      removeEventListener("scroll", close, true);
    };
  }, [pop]);

  // clear the overlay after the longest animation (~1.2s) finishes
  useEffect(() => {
    if (!burst) return;
    const t = setTimeout(() => setBurst(null), 1300);
    return () => clearTimeout(t);
  }, [burst?.k]);

  function press(which: Mark, e: React.MouseEvent<HTMLButtonElement>) {
    // pressing the already-picked thumb clears the colour — no animation for that
    const setting = v !== which;
    onMark(which);
    setPop(null);
    if (!setting) return;
    const r = e.currentTarget.getBoundingClientRect();
    let n = Math.floor(Math.random() * ANIMS.length);
    if (n === lastAnim) n = (n + 1) % ANIMS.length; // never the same one twice in a row
    lastAnim = n;
    kRef.current += 1;
    setBurst({ x: r.left + r.width / 2, y: r.top + r.height / 2, dir: which, anim: n, k: kRef.current });
  }

  const col = (which: Mark, icon: React.ReactNode) => {
    const hidden = !both && !!v && v !== which; // row: fade out the unpicked one
    return (
      <span className={`tmk-c ${which} ${hidden ? "tmk-hidden" : ""}`}>
        <button
          type="button"
          className={`tmk-b ${which} ${v === which ? "on" : ""}`}
          aria-label={which === "up" ? "Read it — liked" : "Read it — disliked"}
          aria-pressed={v === which}
          onClick={(e) => press(which, e)}
        >
          {icon}
          <TapSwitch />
        </button>
        <i className={`tmk-d ${which}`}>{v === which && mark ? fmtMarkDate(mark.d) : ""}</i>
      </span>
    );
  };
  const overlay =
    burst &&
    createPortal(
      <div
        key={burst.k}
        className={`tf-layer play ${ANIMS[burst.anim].cls} ${burst.dir}`}
        style={{ left: burst.x, top: burst.y }}
        aria-hidden="true"
      >
        {layers(ANIMS[burst.anim], burst.dir)}
      </div>,
      document.body,
    );

  if (split) {
    // what pressing does, in plain words; once set, when you did it and how to undo
    const tipText = (which: Mark) => {
      const word = which === "up" ? "Like" : "Dislike";
      if (v === which && mark) return `You ${which === "up" ? "liked" : "disliked"} ${ticker ?? "this stock"} on ${fmtMarkDate(mark.d)}. Click again to remove it.`;
      return `${word} ${ticker ?? "this stock"}: a private note for you. Only you see it, and you can filter the table by it.`;
    };
    const showTip = (which: Mark, el: HTMLElement) => {
      if (!matchMedia("(hover: hover)").matches) return; // phones: no hover, the press says it
      const r = el.getBoundingClientRect();
      const below = r.top < 90;
      setTip({ which, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below });
    };
    const btn = (which: Mark, icon: React.ReactNode) => (
      <button
        type="button"
        className={`tmk-sb ${which} ${v === which ? "on" : ""}`}
        aria-label={`${which === "up" ? "Like" : "Dislike"} ${ticker ?? "this stock"}`}
        aria-pressed={v === which}
        aria-describedby={tip?.which === which ? tipId : undefined}
        onClick={(e) => { setTip(null); press(which, e); }}
        onMouseEnter={(e) => showTip(which, e.currentTarget)}
        onMouseLeave={() => setTip(null)}
        onFocus={(e) => showTip(which, e.currentTarget)}
        onBlur={() => setTip(null)}
      >
        {icon}
        <TapSwitch />
      </button>
    );
    return (
      <span className={`tmk-split ${v ?? ""}`} onClick={(e) => e.stopPropagation()}>
        {btn("up", UP)}
        {btn("down", DOWN)}
        {tip &&
          createPortal(
            <div id={tipId} role="tooltip" className={`tmk-tip${tip.below ? " below" : ""}`} style={{ left: tip.x, top: tip.y }}>
              {tipText(tip.which)}
            </div>,
            document.body,
          )}
        {overlay}
      </span>
    );
  }

  if (compact) {
    const pick = (which: Mark, label: string, icon: React.ReactNode) => (
      <button
        type="button"
        className={`tmk-pick ${which} ${v === which ? "on" : ""}`}
        aria-pressed={v === which}
        onClick={(e) => press(which, e)}
      >
        {icon}
        {v === which ? `${label}d` : label}
      </button>
    );
    return (
      <span className="tmk-one" onClick={(e) => e.stopPropagation()}>
        <button
          ref={trig}
          type="button"
          className={`tmk-trig ${v ?? "none"}`}
          aria-label={`${v === "up" ? "You liked" : v === "down" ? "You disliked" : "Rate"} ${ticker ?? "this stock"}`}
          aria-expanded={!!pop}
          title={v && mark ? `${v === "up" ? "Liked" : "Disliked"} on ${fmtMarkDate(mark.d)}` : "Like or dislike"}
          onClick={() => {
            if (pop) return setPop(null);
            const r = trig.current!.getBoundingClientRect();
            setPop({ left: Math.min(r.left, window.innerWidth - 190), top: r.bottom + 6 });
          }}
        >
          {v === "down" ? DOWN : UP}
        </button>
        {pop &&
          createPortal(
            <span className="tmk-pop" style={{ left: pop.left, top: pop.top }} onClick={(e) => e.stopPropagation()}>
              {pick("up", "Like", UP)}
              {pick("down", "Dislike", DOWN)}
            </span>,
            document.body,
          )}
        {overlay}
      </span>
    );
  }

  return (
    <span className={`tmk ${v ? "set" : ""} ${both ? "both" : ""}`} onClick={(e) => e.stopPropagation()}>
      {col("up", UP)}
      {col("down", DOWN)}
      {burst &&
        createPortal(
          <div
            key={burst.k}
            className={`tf-layer play ${ANIMS[burst.anim].cls} ${burst.dir}`}
            style={{ left: burst.x, top: burst.y }}
            aria-hidden="true"
          >
            {layers(ANIMS[burst.anim], burst.dir)}
          </div>,
          document.body,
        )}
    </span>
  );
}
