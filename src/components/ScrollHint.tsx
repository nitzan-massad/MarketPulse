import { useEffect, useRef, useState, type ReactNode } from "react";

// Wraps a horizontally scrolling table box (its one child) and shows that there is more
// to see: a soft fade and a "more" arrow on the side that still has hidden columns.
// The arrow scrolls the table by most of its visible width.
export default function ScrollHint({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ l: false, r: false });

  useEffect(() => {
    const box = outer.current?.firstElementChild as HTMLElement | null;
    if (!box) return;
    const update = () => {
      const max = box.scrollWidth - box.clientWidth;
      const l = box.scrollLeft > 4;
      const r = max - box.scrollLeft > 4;
      setEdge((e) => (e.l === l && e.r === r ? e : { l, r }));
    };
    update();
    box.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(box);
    if (box.firstElementChild) ro.observe(box.firstElementChild);
    return () => {
      box.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, []);

  const go = (dir: 1 | -1) => {
    const box = outer.current?.firstElementChild as HTMLElement | null;
    if (!box) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollBy({ left: dir * box.clientWidth * 0.7, behavior: reduce ? "auto" : "smooth" });
  };

  return (
    <div className={`sx${edge.l ? " sx-l" : ""}${edge.r ? " sx-r" : ""}`} ref={outer}>
      {children}
      <span className="sx-fade sx-fade-l" aria-hidden="true" />
      <span className="sx-fade sx-fade-r" aria-hidden="true" />
      <span className="sx-rail sx-rail-l">
      <button type="button" className="sx-btn sx-btn-l" aria-label="Show earlier columns" tabIndex={edge.l ? 0 : -1} onClick={() => go(-1)}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M15 6l-6 6 6 6" /></svg>
      </button>
      </span>
      <span className="sx-rail sx-rail-r">
      <button type="button" className="sx-btn sx-btn-r" aria-label="Show more columns" tabIndex={edge.r ? 0 : -1} onClick={() => go(1)}>
        <span className="sx-more">More</span>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M9 6l6 6-6 6" /></svg>
      </button>
      </span>
    </div>
  );
}
