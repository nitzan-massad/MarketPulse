import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// ⓘ next to a term: hover (desktop) or tap (touch) shows a one-line explanation.
// Rendered through a portal with fixed positioning, because the table header sits inside
// an overflow:auto wrapper that would clip an absolutely positioned bubble.
export default function Info({ tip, label }: { tip: string; label?: string }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const W = Math.min(260, window.innerWidth - 16);
    const left = Math.max(8, Math.min(window.innerWidth - W - 8, r.left + r.width / 2 - W / 2));
    const above = r.bottom + 90 > window.innerHeight;
    setPos({ left, top: above ? r.top - 6 : r.bottom + 6, above });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
      if (e.type === "pointerdown" && btn.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    addEventListener("pointerdown", close, true);
    addEventListener("keydown", close);
    addEventListener("scroll", close, true);
    return () => {
      removeEventListener("pointerdown", close, true);
      removeEventListener("keydown", close);
      removeEventListener("scroll", close, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className="info"
        aria-label={label ? `What is ${label}?` : "More info"}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation(); // never sort a column or open a row
          e.preventDefault();
          setOpen((o) => !o);
        }}
        // hover only for a real mouse: on touch the tap (onClick) is the toggle
        onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
        onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}
        onKeyUp={(e) => e.key === "Tab" && setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        i
      </button>
      {open && pos &&
        createPortal(
          <span
            role="tooltip"
            className={`info-tip${pos.above ? " above" : ""}`}
            style={{ left: pos.left, top: pos.top }}
          >
            {tip}
          </span>,
          document.body,
        )}
    </>
  );
}
