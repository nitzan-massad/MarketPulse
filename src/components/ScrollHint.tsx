import { useEffect, useRef, useState, type ReactNode } from "react";

// Wraps a horizontally scrolling table box (its one child) and shows that there is more to
// the right: the box keeps its full width, and the table is stretched a little (its fixed
// column widths grow in proportion) so the right edge lands partway through a column.
// The half-visible column is the hint; a short fade softens the edge.
const SHOW = 0.6; // share of the edge column left visible (cells are mostly right-aligned)
const MIN_SHOWN = 0.3; // the edge column already reads as cut between these shares
const MAX_SHOWN = 0.72;
const MAX_STRETCH = 1.3; // never widen the columns by more than this

export default function ScrollHint({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    const sx = outer.current;
    const box = sx?.firstElementChild as HTMLElement | null;
    if (!sx || !box) return;

    let lastSet: string | null = null;
    const measure = () => {
      const table = box.querySelector("table");
      if (!table) return;
      // natural widths first. We set the table's own width (Safari leaves the extra empty
      // when only min-width grows a fixed-layout table), so remember the width it came with.
      // (if the width is no longer the one we set, React has set a new one: that is natural)
      if (table.style.width !== lastSet) table.dataset.sxW = table.style.width;
      else table.style.width = table.dataset.sxW ?? "";
      lastSet = table.style.width;
      const avail = box.clientWidth;
      const ws = [...box.querySelectorAll<HTMLElement>("thead tr:first-child th")].map((t) => t.offsetWidth);
      const total = ws.reduce((n, w) => n + w, 0);
      if (!ws.length || total <= avail + 4) return;
      // the column the edge falls in already reads as cut if enough of it shows (and enough
      // hides); otherwise stretch so the previous column's SHOW-point lands on the edge
      let s = 0, f = 1;
      for (let i = 0; i < ws.length; i++) {
        const w = ws[i];
        if (s + w > avail) {
          const shown = (avail - s) / w;
          if (shown < MIN_SHOWN && i > 0) f = avail / (s - ws[i - 1] * (1 - SHOW));
          else if (shown > MAX_SHOWN) f = avail / (s + w * SHOW);
          break;
        }
        s += w;
      }
      f = Math.max(1, f);
      f = Math.min(f, MAX_STRETCH);
      if (f > 1.001) lastSet = table.style.width = `${Math.round(total * f)}px`;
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
