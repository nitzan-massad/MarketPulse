import { useEffect, useState } from "react";

// A long page: past `after` px (a screen and a half by default), a light arrow takes it back to the top.
// Sticky with no height, so it centres on the page column (not the window with the side menu).
export default function BackToTop({ after = 1200 }: { after?: number }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const check = () => setOn(window.scrollY > after);
    check();
    window.addEventListener("scroll", check, { passive: true });
    return () => window.removeEventListener("scroll", check);
  }, [after]);
  if (!on) return null;
  const go = () => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  };
  return (
    <div className="nw-totop-wrap">
      <button type="button" className="mkm-totop nw-totop" aria-label="Back to top" onClick={go}>
        <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
          <path d="M8 13V3.5M3.5 8 8 3.5 12.5 8" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}
