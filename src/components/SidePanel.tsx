import LogoMark from "./LogoMark";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { NavId } from "../route";
import { flagOn } from "../featureFlags";
import ShareSheet from "./ShareSheet";
import { IosSteps, useInstall } from "./InstallPrompt";
import { copyText } from "../share";
import { track } from "../analytics";

// Side panel: the section nav and the big masthead. On phones a bottom tab bar (TABS) carries the
// sections too, in thumb reach. Desktop: a narrow icon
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
// the phone tab bar: four sections, search between the second and third
const TABS: { id: NavId; label: string }[] = [
  { id: "table", label: "Stocks" },
  { id: "best", label: "Best" },
  { id: "new", label: "New" },
  { id: "watch", label: "Watchlist" },
];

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
  /** Replays the first-visit tour. */
  onTour?: () => void;
  /** Phone tab bar: the middle button opens search. */
  onSearch?: () => void;
  /** True while a modal (sign-in) is up: the phone drawer closes under it. */
  modalUp?: boolean;
}

export default function SidePanel({ nav, onNav, search, mood, topMood, bell, account, topAccount, meta, closeKey, onTour, onSearch, modalUp }: SidePanelProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [closeKey]);
  // "Share Market Pulse" and "Add to Home Screen", under How it works
  const [shareOpen, setShareOpen] = useState(false);
  const [iosSteps, setIosSteps] = useState(false);
  const { platform, installed, add } = useInstall();
  const canAdd = !installed && platform !== "none";
  const siteUrl = typeof location !== "undefined" ? `${location.origin}${import.meta.env.BASE_URL}` : "";
  useEffect(() => { if (modalUp) setOpen(false); }, [modalUp]);

  // Phone: the closed drawer is off-canvas but still in the page, so it is made inert (no tab
  // stops, nothing read aloud). Open: focus moves into it, and the page behind stops scrolling.
  const asideRef = useRef<HTMLElement>(null);
  const burgerRef = useRef<HTMLButtonElement>(null);
  const [phone, setPhone] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(max-width: 640px)").matches);
  useEffect(() => {
    const mq = matchMedia("(max-width: 640px)");
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  useEffect(() => {
    const el = asideRef.current;
    if (el) el.inert = phone && !open;
  }, [phone, open]);
  useEffect(() => {
    if (!phone || !open) return;
    asideRef.current?.querySelector<HTMLElement>(".sp-close")?.focus({ preventScroll: true });
    const html = document.documentElement;
    const prev = [document.body.style.overflow, html.style.overflow];
    document.body.style.overflow = "hidden";
    html.style.overflow = "hidden";
    const burger = burgerRef.current;
    return () => {
      document.body.style.overflow = prev[0];
      html.style.overflow = prev[1];
      // back to the ☰, unless focus already went somewhere on purpose (a modal opened)
      if (!document.activeElement || document.activeElement === document.body || asideRef.current?.contains(document.activeElement)) burger?.focus({ preventScroll: true });
    };
  }, [phone, open]);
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
      data-tour={`nav-${it.id}`}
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
        <button ref={burgerRef} type="button" className="sp-burger" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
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
      <aside ref={asideRef} className={`sp${open ? " open" : ""}`} aria-label="Menu">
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
        {onTour && (
          <button
            type="button"
            className="sp-item sp-tour"
            title="How it works"
            onClick={() => {
              setOpen(false);
              onTour();
            }}
          >
            <span className="sp-ic">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6" /><circle cx="12" cy="17" r=".8" fill="currentColor" />
              </svg>
            </span>
            <span className="sp-lb">How it works</span>
          </button>
        )}
        <div className="sp-spacer" />
        {/* at the foot, above the mood: share the app and keep it on the home screen */}
        <button
          type="button"
          className="sp-item"
          title="Share Market Pulse"
          aria-haspopup="dialog"
          onClick={() => {
            track("share_app");
            setOpen(false);
            setShareOpen(true);
          }}
        >
          <span className="sp-ic">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <circle cx="18" cy="5" r="2.6" /><circle cx="6" cy="12" r="2.6" /><circle cx="18" cy="19" r="2.6" /><path d="M8.4 10.8l7.2-4.2M8.4 13.2l7.2 4.2" />
            </svg>
          </span>
          <span className="sp-lb">Share Market Pulse</span>
        </button>
        {canAdd && (
          <button
            type="button"
            className="sp-item"
            title="Add to Home Screen"
            aria-expanded={platform === "ios" ? iosSteps : undefined}
            onClick={() => {
              track("a2hs_from_menu");
              if (platform === "prompt") void add();
              else setIosSteps((v) => !v); // iPhone: only the person can add it, so show the two taps
            }}
          >
            <span className="sp-ic">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M12 8.5v6M9 11.5h6" />
              </svg>
            </span>
            <span className="sp-lb">Add to Home Screen</span>
          </button>
        )}
        {canAdd && iosSteps && <div className="sp-a2steps sp-lb"><IosSteps /></div>}
        <div className="sp-row sp-mood">{mood}</div>
        <div className="sp-row sp-acct">
          {account}
        </div>
      </aside>
      {shareOpen && (
        <ShareSheet
          title="Share Market Pulse"
          url={siteUrl}
          text="Market Pulse: US stocks ranked by analysts, our Pulse Score and AI"
          onCopy={() => void copyText(siteUrl)}
          onClose={() => setShareOpen(false)}
        />
      )}
      {/* phone only: the sections in thumb reach, search in the middle */}
      <nav className="tabbar" aria-label="Sections">
        {TABS.map((it, i) => (
          <span key={it.id} style={{ display: "contents" }}>
            {i === 2 && onSearch && (
              <button type="button" className="tb-search" aria-label="Search stocks" onMouseDown={(e) => e.preventDefault()} onClick={onSearch}>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className={`tb-item${nav === it.id ? " on" : ""}`}
              aria-current={nav === it.id ? "page" : undefined}
              onClick={() => { onNav(it.id); window.scrollTo({ top: 0 }); }}
            >
              <span className="tb-ic" aria-hidden="true">{ICON[it.id]}</span>
              <span className="tb-lb">{it.label}</span>
            </button>
          </span>
        ))}
      </nav>
    </>
  );
}
