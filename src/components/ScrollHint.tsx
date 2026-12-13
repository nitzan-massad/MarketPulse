import { useEffect, useRef, useState, type ReactNode } from "react";

// Wraps a horizontally scrolling table box (its one child) and shows that there is more to
// the right: the box keeps its full width, and the table is stretched a little (its fixed
// column widths grow in proportion) so the right edge lands partway through a column.
// The half-visible column is the hint; a short fade softens the edge.
const SHOW = 0.68; // share of the edge column left visible (cells are mostly right-aligned)
const MAX_STRETCH = 1.35; // never widen the columns by more than this

export default function ScrollHint({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    const sx = outer.current;
    const box = sx?.firstElementChild as HTMLElement | null;
    if (!sx || !box) return;

    const measure = () => {
      const table = box.querySelector("table");
      if (!table) return;
      table.style.removeProperty("min-width"); // natural widths first
      const avail = box.clientWidth;
      const ws = [...box.querySelectorAll<HTMLElement>("thead tr:first-child th")].map((t) => t.offsetWidth);
      const total = ws.reduce((n, w) => n + w, 0);
      if (!ws.length || total <= avail + 4) return;
      // the column whose SHOW-point sits closest before the edge, stretched onto it
      let s = 0, f = 1;
      for (const w of ws) {
        const point = s + w * SHOW;
        if (point > avail) break;
        f = avail / point;
        s += w;
      }
      f = Math.min(f, MAX_STRETCH);
      if (f > 1.001) table.style.minWidth = `${Math.round(total * f)}px`;
    };
    const edge = () => {
      const r = box.scrollWidth - box.clientWidth - box.scrollLeft > 4;
      setMore((m) => (m === r ? m : r));
    };
    const all = () => { measure(); edge(); };
    all();
    box.addEventListener("scroll", edge, { passive: true });
    // re-measure when the box width changes or rows arrive; ignore our own table resize
    let lastW = -1, lastRows = -1;
    const ro = new ResizeObserver(() => {
      const w = box.clientWidth, rows = box.querySelectorAll("tr").length;
      if (w === lastW && rows === lastRows) return edge();
      lastW = w; lastRows = rows;
      all();
    });
    ro.observe(box);
    return () => {
      box.removeEventListener("scroll", edge);
      ro.disconnect();
    };
  }, []);

  return (
    <div className={`sx${more ? " sx-r" : ""}`} ref={outer}>
      {children}
      <span className="sx-fade" aria-hidden="true" />
    </div>
  );
}
