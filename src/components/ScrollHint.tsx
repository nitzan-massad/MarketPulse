import { useEffect, useRef, useState, type ReactNode } from "react";

// Wraps a horizontally scrolling table box (its one child) and shows that there is more to
// the right by ending the box partway through a column: the half-visible column is the hint.
// Width math only — the table, its columns and its scrolling are untouched.
const MIN_PEEK = 36; // px of the cut column that must show, so it reads as "cut", not "ends"
const MIN_HIDE = 24; // px of it that must stay hidden

export default function ScrollHint({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    const sx = outer.current;
    const box = sx?.firstElementChild as HTMLElement | null;
    const host = sx?.parentElement;
    if (!sx || !box || !host) return;

    const measure = () => {
      // the width the box would have uncut (its parent's layout decides it, not ours)
      sx.style.removeProperty("--sx-cut");
      const avail = sx.getBoundingClientRect().width;
      const ths = [...box.querySelectorAll<HTMLElement>("thead tr:first-child th")];
      const total = ths.reduce((n, t) => n + t.offsetWidth, 0);
      if (!ths.length || total <= avail + 4) {
        return;
      }
      // natural column edges; pick a box width that lands mid-column
      let acc = 0, prev = 0, w = avail;
      for (const t of ths) {
        const cw = t.offsetWidth;
        if (acc + cw > avail) {
          const peek = avail - acc;
          if (peek >= MIN_PEEK && peek <= cw - MIN_HIDE) w = avail;
          else if (peek < MIN_PEEK) w = acc - prev * 0.45; // pull back into the previous column
          else w = acc + cw * 0.5;
          break;
        }
        prev = cw;
        acc += cw;
      }
      w = Math.round(Math.min(avail, w));
      sx.style.setProperty("--sx-cut", `${w}px`);
    };
    const edge = () => {
      const r = box.scrollWidth - box.clientWidth - box.scrollLeft > 4;
      setMore((m) => (m === r ? m : r));
    };
    const all = () => { measure(); edge(); };
    all();
    box.addEventListener("scroll", edge, { passive: true });
    // widths only: re-measure when the page width changes or rows arrive (New / Watchlist
    // load after mount). Our own --sx-cut write changes the box width too, so skip that echo.
    let lastHost = -1, lastRows = -1;
    const ro = new ResizeObserver(() => {
      const hw = host.clientWidth, rows = box.querySelectorAll("tr").length;
      if (hw === lastHost && rows === lastRows) return edge();
      lastHost = hw; lastRows = rows;
      all();
    });
    ro.observe(host);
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
