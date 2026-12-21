import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeCard, TOUR_STEPS, type Box, type TourStep } from "../tour";
import { track } from "../analytics";

// First-visit tour: a spotlight on one part of the page and a small card that says what it is.
// Steps whose target isn't on screen (the desktop rail on a phone) are skipped.

const visible = (el: Element | null): el is HTMLElement => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  // on screen too: the phone drawer keeps its items laid out, just slid off to the left
  return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && getComputedStyle(el).visibility !== "hidden";
};
const findTarget = (s: TourStep): HTMLElement | null => {
  for (const sel of s.sel) {
    const el = document.querySelector(sel);
    if (visible(el)) return el;
  }
  return null;
};

export default function Tour({ onClose }: { onClose: (how: "done" | "skip") => void }) {
  // only the steps that have something to point at on this screen (the welcome always does)
  const [steps] = useState(() => TOUR_STEPS.filter((s) => s.sel.length === 0 || findTarget(s)));
  const [i, setI] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [pos, setPos] = useState<ReturnType<typeof placeCard> | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const step = steps[i];
  const last = i === steps.length - 1;

  const measure = useCallback(() => {
    const el = step && step.sel.length ? findTarget(step) : null;
    const r = el?.getBoundingClientRect();
    const b = r ? { x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 } : null;
    setBox(b);
    const c = cardRef.current;
    if (c) setPos(placeCard(b, { w: c.offsetWidth, h: c.offsetHeight }, { w: innerWidth, h: innerHeight }));
  }, [step]);

  useEffect(() => {
    const el = step && step.sel.length ? findTarget(step) : null;
    el?.scrollIntoView({ block: "nearest" });
    track("tour_step", { step: step?.id });
  }, [step]);
  useLayoutEffect(() => {
    measure();
    nextRef.current?.focus();
  }, [measure]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose("skip");
      if (e.key === "ArrowRight") setI((n) => Math.min(n + 1, steps.length - 1));
      if (e.key === "ArrowLeft") setI((n) => Math.max(n - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [measure, onClose, steps.length]);

  if (!step) return null;
  return createPortal(
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-t" aria-describedby="tour-b">
      {box ? (
        <div className="tour-spot" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />
      ) : (
        <div className="tour-dim" />
      )}
      <div
        ref={cardRef}
        className={`tour-card${pos ? "" : " measuring"} side-${pos?.side ?? "none"}`}
        style={pos ? { left: pos.x, top: pos.y, ["--ax" as string]: `${pos.arrowX}px` } : undefined}
      >
        {i === 0 && (
          <div className="tour-hero" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><path d="M3 3v18h18" /><path d="M7 15l4-4 3 3 5-6" /></svg>
          </div>
        )}
        <div className="tour-t" id="tour-t">{step.title}</div>
        <p className="tour-b" id="tour-b">{step.body}</p>
        <div className="tour-foot">
          {i === 0 ? (
            <button type="button" className="tour-skip" onClick={() => onClose("skip")}>Not now</button>
          ) : (
            <span className="tour-dots" aria-label={`Step ${i} of ${steps.length - 1}`}>
              {steps.slice(1).map((s, n) => <i key={s.id} className={n + 1 === i ? "on" : ""} />)}
            </span>
          )}
          <div className="tour-btns">
            {i > 0 && <button type="button" className="tour-back" onClick={() => setI(i - 1)}>Back</button>}
            <button
              ref={nextRef}
              type="button"
              className="tour-next"
              onClick={() => (last ? onClose("done") : setI(i + 1))}
            >
              {i === 0 ? "Show me" : last ? "Done" : "Next"}
            </button>
          </div>
        </div>
        {i > 0 && !last && (
          <button type="button" className="tour-x" aria-label="Close tour" onClick={() => onClose("skip")}>✕</button>
        )}
      </div>
    </div>,
    document.body,
  );
}
