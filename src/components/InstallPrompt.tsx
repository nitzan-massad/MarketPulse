import { useEffect, useState } from "react";
import { A2HS_KEY, isIos, shouldOffer, snoozeUntil, VISITS_KEY, type Platform } from "../install";
import { track } from "../analytics";

// The browser's install prompt arrives once, early, as an event; hold it for whenever we offer.
type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let deferred: PromptEvent | null = null;
const subs = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // we show our own card, at a better moment
    deferred = e as PromptEvent;
    subs.forEach((f) => f());
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    try { localStorage.setItem(A2HS_KEY, "done"); } catch { /* storage blocked */ }
    subs.forEach((f) => f());
  });
  // one visit per browser session
  try {
    if (!sessionStorage.getItem("mp_visit_counted")) {
      sessionStorage.setItem("mp_visit_counted", "1");
      localStorage.setItem(VISITS_KEY, String(Number(localStorage.getItem(VISITS_KEY) || 0) + 1));
    }
  } catch { /* storage blocked: never offer */ }
}

const standalone = (): boolean =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);

/** How this browser can add the site to the home screen, kept current as the prompt event arrives. */
export function useInstall(): { platform: Platform; installed: boolean; add: () => Promise<boolean> } {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  const ios = isIos(navigator.userAgent, navigator.maxTouchPoints || 0, navigator.platform || "");
  const platform: Platform = deferred ? "prompt" : ios ? "ios" : "none";
  const add = async (): Promise<boolean> => {
    if (!deferred) return false;
    const ev = deferred;
    await ev.prompt();
    const { outcome } = await ev.userChoice;
    deferred = null;
    if (outcome === "accepted") {
      try { localStorage.setItem(A2HS_KEY, "done"); } catch { /* storage blocked */ }
    }
    subs.forEach((f) => f());
    return outcome === "accepted";
  };
  return { platform, installed: standalone(), add };
}

const ShareGlyph = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="Share">
    <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
  </svg>
);

/** The two iPhone taps, as a short line. */
export function IosSteps() {
  return (
    <span className="a2-steps">
      Tap <span className="a2-key">{ShareGlyph} Share</span>, then <b>Add to Home Screen</b>.
    </span>
  );
}

/** Bottom card, offered on the 5th visit. */
export default function InstallPrompt() {
  const { platform, installed, add } = useInstall();
  const [show, setShow] = useState(false);
  useEffect(() => {
    let visits = 0, stored: string | null = "done";
    try {
      visits = Number(localStorage.getItem(VISITS_KEY) || 0);
      stored = localStorage.getItem(A2HS_KEY);
    } catch { /* storage blocked: stay quiet */ }
    if (!shouldOffer({ visits, stored, standalone: installed, platform, now: Date.now() })) return setShow(false);
    const t = window.setTimeout(() => setShow(true), 2500); // let the page settle first
    return () => window.clearTimeout(t);
  }, [platform, installed]);
  if (!show) return null;
  const close = (v: string, ev: string) => {
    try { localStorage.setItem(A2HS_KEY, v); } catch { /* storage blocked */ }
    track(ev);
    setShow(false);
  };
  return (
    <div className="a2-card" role="dialog" aria-label="Add Market Pulse to your home screen">
      <img className="a2-ico" src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" width={44} height={44} />
      <div className="a2-txt">
        <b>Keep Market Pulse one tap away</b>
        {platform === "ios" ? <IosSteps /> : <span>Add it to your home screen. It opens like an app.</span>}
      </div>
      <div className="a2-acts">
        {platform === "prompt" && (
          <button type="button" className="a2-add" onClick={() => void add().then((ok) => close(ok ? "done" : snoozeUntil(Date.now()), ok ? "a2hs_added" : "a2hs_declined"))}>
            Add to home screen
          </button>
        )}
        <button type="button" className="a2-later" onClick={() => close(platform === "ios" ? "done" : snoozeUntil(Date.now()), platform === "ios" ? "a2hs_ios_ok" : "a2hs_later")}>
          {platform === "ios" ? "Got it" : "Not now"}
        </button>
      </div>
      <button type="button" className="a2-x" aria-label="Close" onClick={() => close(snoozeUntil(Date.now()), "a2hs_later")}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
  );
}

/** One line under the share options: offered whenever the site can be added and isn't yet. */
export function InstallRow() {
  const { platform, installed, add } = useInstall();
  const [iosOpen, setIosOpen] = useState(false);
  if (installed || platform === "none") return null;
  return (
    <div className="a2-row">
      <button
        type="button"
        className="a2-rowbtn"
        onClick={() => {
          track("a2hs_from_share");
          if (platform === "prompt") void add();
          else setIosOpen((v) => !v);
        }}
      >
        <img src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" width={22} height={22} />
        Add Market Pulse to your home screen
      </button>
      {iosOpen && <div className="a2-rowsteps"><IosSteps /></div>}
    </div>
  );
}
