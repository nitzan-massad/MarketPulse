import { useEffect, useRef, useState, type ReactNode } from "react";
import { flagOn } from "../featureFlags";
import { navStep, type NavScroll } from "../navHide";

const PHONE = "(max-width:640px)";

// Phone only: hide the bar while scrolling down, bring it back on scroll up.
// The scroll state lives in a ref (read synchronously each frame); React state only mirrors `hidden`.
function useHideOnScroll(resetKey: string): boolean {
  const [hidden, setHidden] = useState(false);
  const st = useRef<NavScroll>({ hidden: false, anchor: 0 });
  const show = () => {
    st.current = { hidden: false, anchor: window.scrollY };
    setHidden(false);
  };
  useEffect(show, [resetKey]);
  useEffect(() => {
    const mq = window.matchMedia(PHONE);
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const y = window.scrollY;
        st.current = mq.matches ? navStep(st.current, y) : { hidden: false, anchor: y };
        setHidden(st.current.hidden);
      });
    };
    // rotating across the breakpoint must not bring back a stale hidden bar
    const onMq = show;
    window.addEventListener("scroll", onScroll, { passive: true });
    mq.addEventListener("change", onMq);
    return () => {
      window.removeEventListener("scroll", onScroll);
      mq.removeEventListener("change", onMq);
      cancelAnimationFrame(raf);
    };
  }, []);
  return hidden;
}

export type NavId = "table" | "best" | "new" | "watch" | "feed";

interface NavMenuProps {
  nav: NavId;
  onNav: (id: NavId) => void;
}

// compact glyphs for the bottom bar
const ICON: Record<NavId, ReactNode> = {
  table: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M5 21V11" />
      <path d="M12 21V4" />
      <path d="M19 21v-6" />
    </svg>
  ),
  best: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor" aria-hidden="true">
      <path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01z" />
    </svg>
  ),
  new: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor" aria-hidden="true">
      <path d="M12 1.8l1.9 7.3 7.3 1.9-7.3 1.9L12 20.2l-1.9-7.3L2.8 11l7.3-1.9z" />
    </svg>
  ),
  watch: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M6 3h12v18l-6-4-6 4z" />
    </svg>
  ),
  feed: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M4 11a9 9 0 0 1 9 9" />
      <path d="M4 4a16 16 0 0 1 16 16" />
      <circle cx="5" cy="19" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  ),
};

const ITEMS: { id: NavId; label: string }[] = [
  { id: "table", label: "Stocks" },
  { id: "best", label: "Best" },
  { id: "new", label: "New" },
  { id: "watch", label: "Watchlist" },
  // Hidden until `?ff=feed`. Off for everyone by default.
  ...(flagOn("feed") ? [{ id: "feed" as NavId, label: "Feed" }] : []),
];

export default function NavMenu({ nav, onNav }: NavMenuProps) {
  const activeIdx = Math.max(0, ITEMS.findIndex((it) => it.id === nav));
  const tabPct = 100 / ITEMS.length;
  const hidden = useHideOnScroll(nav);
  return (
    <nav className={`nav-bottom${hidden ? " nav-hidden" : ""}`} aria-label="Sections">
      <div className="nav-bottom-inner">
        {/* sliding indicator: centred over the active tab (each tab is tabPct wide —
            derived from ITEMS.length, not hardcoded, so a tab count change never
            silently misplaces it) */}
        <span
          className="nav-ind"
          aria-hidden="true"
          style={{ left: `calc(${activeIdx * tabPct + tabPct / 2}% - 14px)` }}
        />
        {ITEMS.map((it) => (
          <button
            key={it.id}
            type="button"
            className={`nav-tab ${nav === it.id ? "on" : ""}`}
            aria-current={nav === it.id ? "page" : undefined}
            onClick={() => onNav(it.id)}
          >
            <span className="nav-tab-ic">{ICON[it.id]}</span>
            <span className="nav-tab-lb">{it.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
