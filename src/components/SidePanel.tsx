import LogoMark from "./LogoMark";
import { useEffect, useState, type ReactNode } from "react";
import type { NavId } from "../route";
import { flagOn } from "../featureFlags";

// Side panel: replaces the bottom tab bar and the big masthead. Desktop: a narrow icon
// rail fixed on the left that widens on hover (or while one of its popovers is open).
// Phone: hidden off-canvas; the ☰ in a slim top bar slides it in over a dimmed page.
// It holds the wordmark, search, the section nav (Browse / Mine), market mood,
// the update line and the account control, so the page itself is just the content.

const ICON: Record<NavId, ReactNode> = {
  table: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M5 21V11" /><path d="M12 21V4" /><path d="M19 21v-6" />
    </svg>
  ),
  best: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01z" />
    </svg>
  ),
  new: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M12 1.8l1.9 7.3 7.3 1.9-7.3 1.9L12 20.2l-1.9-7.3L2.8 11l7.3-1.9z" />
    </svg>
  ),
  watch: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M6 3h12v18l-6-4-6 4z" />
    </svg>
  ),
  feed: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M4 11a9 9 0 0 1 9 9" /><path d="M4 4a16 16 0 0 1 16 16" />
      <circle cx="5" cy="19" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  ),
};

const BROWSE: { id: NavId; label: string }[] = [
  { id: "table", label: "Stocks" },
  { id: "best", label: "Best" },
  { id: "new", label: "New" },
  // Hidden until `?ff=feed`. Off for everyone by default.
  ...(flagOn("feed") ? [{ id: "feed" as NavId, label: "Feed" }] : []),
];
const MINE: { id: NavId; label: string }[] = [{ id: "watch", label: "Watchlist" }];

interface SidePanelProps {
  nav: NavId;
  onNav: (id: NavId) => void;
  search: ReactNode;
  mood: ReactNode;
  /** The mood again, in the top bar beside search. */
  topMood?: ReactNode;
  bell?: ReactNode;
  account: ReactNode;
  /** Signed in: the person's avatar, top right, so it's clear they're in. */
  topAccount?: ReactNode;
  meta?: ReactNode;
  // any change (a stock window opening, say) closes the phone drawer
  closeKey?: string;
}

export default function SidePanel({ nav, onNav, search, mood, topMood, bell, account, topAccount, meta, closeKey }: SidePanelProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [closeKey]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const item = (it: { id: NavId; label: string }) => (
    <button
      key={it.id}
      type="button"
      className={`sp-item${nav === it.id ? " on" : ""}`}
      aria-current={nav === it.id ? "page" : undefined}
      title={it.label}
      onClick={() => {
        onNav(it.id);
        setOpen(false);
      }}
    >
      <span className="sp-ic">{ICON[it.id]}</span>
      <span className="sp-lb">{it.label}</span>
    </button>
  );

  return (
    <>
      <div className="sp-top">
        <button type="button" className="sp-burger" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <span className="sp-logo mp-lockup" id="title" aria-label="Market Pulse"><LogoMark size={20} /><span aria-hidden="true">arket <span className="em">Pulse</span></span></span>
        {topMood && <div className="sp-topmood">{topMood}</div>}
        <div className="sp-topsearch">{search}</div>
        {bell && <div className="sp-topbell">{bell}</div>}
        {topAccount && <div className="sp-topacct">{topAccount}</div>}
      </div>
      {open && <div className="sp-dim" onClick={() => setOpen(false)} aria-hidden="true" />}
      <aside className={`sp${open ? " open" : ""}`} aria-label="Menu">
        <div className="sp-brand">
          <span className="sp-mark" aria-hidden="true"><LogoMark size={24} /></span>
          <span className="sp-logo sp-lb" aria-label="Market Pulse"><span aria-hidden="true">arket <span className="em">Pulse</span></span></span>
          <button type="button" className="sp-close" aria-label="Close menu" onClick={() => setOpen(false)}>✕</button>
        </div>
        {meta && <div className="sp-meta sp-lb">{meta}</div>}
        <div className="sp-sec"><span className="sp-lb">Browse</span></div>
        <nav className="sp-nav" aria-label="Sections">{BROWSE.map(item)}</nav>
        <div className="sp-sec"><span className="sp-lb">Mine</span></div>
        <nav className="sp-nav" aria-label="Your lists">{MINE.map(item)}</nav>
        <div className="sp-spacer" />
        <div className="sp-row sp-mood">{mood}</div>
        <div className="sp-row sp-acct">
          {account}
        </div>
      </aside>
    </>
  );
}
