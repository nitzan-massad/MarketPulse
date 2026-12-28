import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { haptic } from "./haptics";
import BestOfBest from "./components/BestOfBest";
import NewArrivals from "./components/NewArrivals";
import BackToTop from "./components/BackToTop";
import Masthead from "./components/Masthead";
import SidePanel from "./components/SidePanel";
import FearGreedGauge, { MoodChip } from "./components/FearGreedGauge";
import NotificationBell from "./components/NotificationBell";
import Search from "./components/Search";
import StockTable from "./components/StockTable";
import Toolbar from "./components/Toolbar";
import Watchlist from "./components/Watchlist";
import { flagOn } from "./featureFlags";
import { passes, sortRows, stubStock, themeNames, TIPS, VIEWS } from "./lib";
import Info from "./components/Info";
import { currentStocks, stocksLoaded, stocksReady, useStocks } from "./stocks";
import { buildShareUrl, normalizeTicker, panelTarget, tickerTarget, type PanelId, type TickerView } from "./share";
import { parseRoute, routeUrl, type NavId } from "./route";
import type { Stock, ViewId } from "./types";
import { useLiveQuotes } from "./useLiveQuotes";
import { WORKER_URL } from "./workerUrl";
import { LiveCtx } from "./LivePx";
import { useNotifications, type Notification } from "./useNotifications";
import { usePush } from "./usePush";
import { useReviewAlerts } from "./useReviewAlerts";
import { DEV_AUTH, loadFirebase, noteView, requestTracking, useFb, useWatchlist, type Mark } from "./watchlist";
import { useSavedFilters, type SavedFilters } from "./savedFilters";
import { cleanSet, type FilterSet } from "./filterPresets";
import { useFilterPresets } from "./useFilterPresets";
import SavedFiltersBar from "./components/SavedFilters";
import { initAnalytics, track, trackUser } from "./analytics";

/** "Show stocks you": liked, disliked, haven't rated. Any combination; none picked = all. */
export type MarkPick = "up" | "down" | "none";
/** Whitelist for the persisted value — a stale or hand-edited record must not set a
 *  filter the toolbar has no button for, which would hide rows with no way to clear it. */
const MARK_PICKS: MarkPick[] = ["up", "down", "none"];
// the old single-choice filter, still in records saved before the chips
const LEGACY_MARKS: Record<string, MarkPick[]> = { up: ["up"], down: ["down"], reviewed: ["up", "down"], unseen: ["none"] };

// Baked-in Finnhub key (injected at build from the FINNHUB_KEY Actions secret) — only the
// FALLBACK live source now (CNBC is primary and keyless).
const LIVE_KEY = import.meta.env.VITE_FINNHUB_KEY || null;
// Belt-and-braces: the NavMenu item is already gated behind the same flag, but this keeps
// the feed unreachable even if something else ever sets `nav` to "feed" directly.
const FEED_ON = flagOn("feed");

// What the URL says is on screen (route.ts): the section and an open stock or panel.
const BASE = import.meta.env.BASE_URL;
// Marks the history entries THIS page load pushed. history.state survives a reload, and going
// Back into an entry an earlier load pushed is a full page load, not a modal close.
const LOAD_ID = Date.now() + Math.random();
function readRoute() {
  const r = parseRoute(location.pathname, location.hash, BASE);
  if (r.nav === "feed" && !FEED_ON) r.nav = "table";
  return r;
}

// Kept out of the main chunk so first paint stays fast: the modal (chart, forecasts, P/E), the
// feed (posts.json) and sign-in. fallback={null} because the overlay simply appears a beat
// later — nothing is underneath to hold a spinner.
const loadModal = () => import("./components/StockModal");
const loadFeed = () => import("./components/PostFeed");
const loadSignIn = () => import("./components/SignInModal");
import LikeToast from "./components/LikeToast";
import Tour from "./components/Tour";
import InstallPrompt from "./components/InstallPrompt";
import { adoptAnonTour, RETURNING_AT_BOOT, shouldShowTour, TOUR_KEY } from "./tour";
import { hasFlag } from "./accountFlags";
const StockModal = lazy(loadModal);
const PostFeed = lazy(() => loadFeed().then((m) => ({ default: m.PostFeed })));
const SignInModal = lazy(loadSignIn);
// Fetch the chunks once the page is idle. A deploy deletes the old hashed chunks, so a tab left
// open across one used to 404 (white screen) on its first modal open, e.g. from the bell. Once
// imported, a module is reused from memory and never fetched again.
const idle = (f: () => void) =>
  "requestIdleCallback" in window ? requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 2000);
idle(() => {
  // ponytail: errors swallowed here; lazy() retries the import on real open
  loadModal().catch(() => {});
  loadSignIn().catch(() => {});
  if (FEED_ON) loadFeed().catch(() => {});
});

// map a legacy single-select consensus bucket to the new discrete-rating list
function bucketToList(b: string | undefined): string[] {
  switch (b) {
    case "StrongBuy": return ["StrongBuy"];
    case "buyplus": return ["StrongBuy", "Buy"];
    case "Hold": return ["Neutral"];
    default: return []; // sellany / "" / undefined -> all
  }
}

export default function App() {
  // bundled stocks.json + not-yet-bundled tracked rows (pop in after the RTDB read, see stocks.ts)
  const STOCKS = useStocks();
  // The section and the open modal/panel start from the URL, and the URL follows them (see
  // "the URL" below), so a refresh or a copied link lands on the same screen.
  const [init] = useState(readRoute);
  const [nav, setNav] = useState<NavId>(init.nav);
  const [view, setView] = useState<ViewId>("analyst");
  const [sort, setSort] = useState<keyof Stock>("up");
  const [dir, setDir] = useState<number>(-1);
  const [sectors, setSectors] = useState<string[]>([]);
  const [sectorsExc, setSectorsExc] = useState<string[]>([]);
  // analyst tab defaults to Strong Buy to match the real page
  const [consensuses, setConsensuses] = useState<string[]>(["StrongBuy"]);
  const [consensusesExc, setConsensusesExc] = useState<string[]>([]);
  const [cap, setCap] = useState(0);
  // seeded here, not by the sync effect: the URL writer runs in the same commit and would
  // otherwise see "no panel" and strip it from a `#!feargreed` link
  const [panel, setPanel] = useState<PanelId | null>(init.target?.kind === "panel" ? init.target.id : null);
  const [openStock, setOpenStock] = useState<Stock | null>(null);
  const [tourOpen, setTourOpen] = useState(false);
  // the visit began on a link to something (a stock, the mood panel): no first-visit tour this time
  const cameFromLink = useRef(init.target != null);
  const tourTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // signed in and the account has already seen the tour (on any browser)
  const [tourSeenRemote, setTourSeenRemote] = useState(false);
  // the open tour came from the first-visit timer (not a "How it works" replay)
  const tourAuto = useRef(false);
  const [fcHighlight, setFcHighlight] = useState<string[] | null>(null);
  const [bellReturn, setBellReturn] = useState(false); // stock opened from the bell → closing it goes back there
  const [bellReopen, setBellReopen] = useState(0);
  const [openView, setOpenView] = useState<TickerView | null>(init.target?.kind === "ticker" ? init.target.view ?? null : null); // a view a link opens over the modal (/s/TSM/pe) // review keys to glow when opened from a notification
  // the list the modal was opened from, so ‹ › can page prev/next in place
  const [openList, setOpenList] = useState<Stock[]>([]);
  const { list: watchlist, toggle: toggleTrack, reorder: reorderWatchlist, marks, toggleMark, user, authReady, signIn, signOut, ready: syncReady } = useWatchlist();
  const [signInOpen, setSignInOpen] = useState(false);
  const [signInWhy, setSignInWhy] = useState<"alerts" | "data" | null>(null);
  const [likedToast, setLikedToast] = useState<string | null>(null);
  const hideLikedToast = useCallback(() => setLikedToast(null), []);
  const [pendingTrack, setPendingTrack] = useState<string | null>(null);
  const [pendingMark, setPendingMark] = useState<{ ticker: string; v: Mark } | null>(null);
  const [pendingRequest, setPendingRequest] = useState<string | null>(null);
  const [confirmTicker, setConfirmTicker] = useState<string | null>(null); // "We're on it" sheet
  const [markPicks, setMarkPicks] = useState<MarkPick[]>([]);

  // usage analytics (Firebase/GA4): init once, then attribute events to the
  // signed-in user when available
  useEffect(() => {
    loadFirebase(); // first effect = after the first render: only now fetch the Firebase SDK
    if (import.meta.env.PROD) void initAnalytics(); // don't pollute GA with local dev
  }, []);
  useEffect(() => {
    trackUser(user?.uid ?? null);
  }, [user]);

  // every stock view: GA4 event + the RTDB "last viewed" stamp that keeps the stock from expiring
  function logOpen(ticker: string, extra?: Record<string, unknown>) {
    track("open_stock", { ticker, section: nav, ...extra });
    noteView(ticker);
  }
  // An off-universe ticker opened as a stub (handleOpenTicker) becomes its real row the moment
  // "Track this stock" publishes it, so the open window fills in without a reload.
  useEffect(() => {
    if (!openStock || openStock.n !== "") return; // stubs only: stubStock's n is ""
    const real = STOCKS.find((s) => s.t === openStock.t);
    if (!real) return;
    setOpenStock(real);
    setOpenList((l) => l.map((s) => (s.t === real.t ? real : s)));
  }, [STOCKS, openStock]);

  // The user went somewhere while a link's stock was still loading: drop the link — its stock
  // AND its view (/s/TSM/pe), which would otherwise open over whatever they pick next.
  // The link's own open clears pendingOpen first, so this never fires for it.
  function cancelPendingLink() {
    if (!pendingOpen.current) return;
    pendingOpen.current = null;
    setOpenView(null);
  }
  function handleOpen(s: Stock, list: Stock[] = []) {
    cancelPendingLink();
    logOpen(s.t);
    setOpenStock(s);
    // StockModal draws one slide per list entry, so [] opens it blank (see openPostTicker)
    setOpenList(list.length ? list : [s]);
    setFcHighlight(null);
  }
  /* Feed -> stock modal. A post can outlive its row: posts.json keeps 200 entries while the
     screener universe turns over, so a ticker may no longer be in STOCKS. Fall back to the
     same synthetic-row path search uses for an off-universe ticker rather than doing nothing. */
  function openPostTicker(ticker: string) {
    // A ONE-ITEM list, not an empty one. StockModal renders a swipe track with one slide per
    // entry (see its `list` prop), so [] gives it nothing to draw and the modal opens blank —
    // which is exactly the bug this line used to have. [hit] gives it the one slide it needs
    // while leaving nowhere to page to, which is the "no swiping between stocks from a post"
    // behaviour we actually want: from the table you are browsing a ranked set and paging makes
    // sense; from a post you came for THAT company.
    const hit = STOCKS.find((s) => s.t === ticker);
    if (hit) handleOpen(hit, [hit]);
    else handleOpenTicker(ticker);
  }
  function handleNav(id: NavId) {
    cancelPendingLink();
    track("select_section", { section: id });
    setNav(id);
  }
  // off-universe ticker from search -> synthetic stock; the modal shows live
  // price/chart and marks the ranking metrics as unavailable
  function handleOpenTicker(ticker: string) {
    cancelPendingLink();
    logOpen(ticker, { off_universe: true });
    const s = stubStock(ticker);
    // ONE-ITEM list, not [] — StockModal draws one slide per list entry, so [] opened it blank
    // (same trap as openPostTicker above). [s] gives it its slide and nowhere to page to.
    setOpenList([s]);
    setFcHighlight(null);
    setOpenStock(s);
  }

  // signed-out user hits the sign-in modal; `trigger` says what sent them (GA4 funnel)
  function promptSignIn(trigger: "track" | "request" | "mark" | "header" | "watchlist" | "bell" | "presets") {
    track("signin_prompt", { trigger });
    setSignInWhy(trigger === "bell" ? "alerts" : trigger === "request" ? "data" : null);
    setSignInOpen(true);
  }

  // Tracking requires an account (when sync is configured): a signed-out ★
  // opens the sign-in modal and remembers the ticker to add on sign-in.
  function requestToggle(ticker: string) {
    if (syncReady && user) {
      track(watchlist.includes(ticker) ? "untrack_ticker" : "track_ticker", { ticker });
    }
    if (syncReady && !user) {
      setPendingTrack(ticker);
      promptSignIn("track");
      return;
    }
    haptic(watchlist.includes(ticker) ? "medium" : "success");
    toggleTrack(ticker);
  }

  // "Track this stock": request + star. Signed out => sign in first, then both happen on
  // their own (the star via signIn's pending list, the request in the effect below).
  function requestTrackStock(ticker: string) {
    if (!user) {
      setPendingTrack(ticker);
      setPendingRequest(ticker);
      promptSignIn("request");
      return;
    }
    haptic("success");
    track("request_track", { ticker });
    requestTracking(ticker, user);
    setConfirmTicker(ticker);
    // star after the sheet has slid in: the watchlist re-render is what made it stutter
    if (!watchlist.includes(ticker)) setTimeout(() => toggleTrack(ticker), 550);
  }
  useEffect(() => {
    if (!user || !pendingRequest) return;
    track("request_track", { ticker: pendingRequest });
    requestTracking(pendingRequest, user);
    setConfirmTicker(pendingRequest);
    setPendingRequest(null);
  }, [user, pendingRequest]);

  // Thumbs also require an account: a signed-out press opens sign-in and
  // remembers the mark to apply once authenticated.
  function requestMark(ticker: string, v: Mark) {
    if (syncReady && !user) {
      setPendingMark({ ticker, v });
      promptSignIn("mark");
      return;
    }
    haptic(marks[ticker]?.v === v ? "light" : "success");
    track(marks[ticker]?.v === v ? "unmark" : "mark", { ticker, v });
    setLikedToast(v === "up" && marks[ticker]?.v !== "up" ? ticker : null);
    toggleMark(ticker, v);
  }

  // Marks are cleared on sign-out, so drop any mark-based filter too — but only once
  // auth has actually resolved. `user` is null for a moment on every load while it does,
  // and firing then reset the filter the saved record had just restored, which the save
  // effect then wrote back as "all". That is why this filter never survived a reload.
  useEffect(() => {
    if (authReady && !user) setMarkPicks([]);
  }, [authReady, user]);

  // ---- the URL ------------------------------------------------------------
  // route.ts maps it both ways. Reading: on load and on Back/Forward (popstate — a hand-edited
  // hash fires it too). Writing: the effect further down, after every state it encodes.
  // A link's stock can take a moment to resolve (stocks.json is fetched); `pendingOpen` holds
  // its symbol meanwhile, so the writer doesn't "correct" the URL back to the bare page.
  const pendingOpen = useRef<string | null>(null);
  // Our own history.back() (closing a modal) is in flight. Its popstate must not be read as the
  // user navigating: a tap that closed the panel may have opened a stock in the same gesture,
  // and reading the URL then would close it again. The writer re-runs instead (`urlTick`).
  const backPending = useRef(false);
  const [urlTick, setUrlTick] = useState(0);
  const syncFromUrl = useCallback((initial: boolean) => {
    const r = readRoute();
    const target = r.target;
    // a stock URL carries no section: keep whichever page is behind the modal
    if (!initial && target?.kind !== "ticker") setNav(r.nav);

    if (target?.kind !== "ticker") {
      // Back out of a stock (or into a panel): close it — the modal up is the one the URL put there
      pendingOpen.current = null;
      setOpenStock(null);
      setOpenView(null);
      setFcHighlight(null);
      setBellReturn(false);
      setPanel(target?.kind === "panel" ? target.id : null);
      return;
    }
    setPanel(null);
    setOpenView(target.view ?? null);
    pendingOpen.current = target.id;
    const still = () => pendingOpen.current === target.id; // false once the URL or the user moved on
    void stocksLoaded.then(() => {
      if (!still()) return;
      const all = currentStocks(); // not STOCKS: this callback is created once
      const hit = all.find((s) => s.t === target.id);
      pendingOpen.current = hit ? null : target.id; // resolved: the link's own open keeps its view
      if (hit) handleOpen(hit, all);
      // not bundled: maybe a tracked row still in flight (the "now tracked" reload lands here)
      else void stocksReady.then((list) => {
        if (!still()) return;
        pendingOpen.current = null;
        const h = list.find((s) => s.t === target.id);
        if (h) handleOpen(h, list);
        else handleOpenTicker(target.id); // off-universe symbol: live price + chart, metrics N/A
      });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Declared BEFORE the writer: on mount it must set pendingOpen before the writer first runs.
  useEffect(() => {
    syncFromUrl(true);
    const onPop = () => {
      if (!backPending.current) return syncFromUrl(false);
      backPending.current = false;
      setUrlTick((n) => n + 1);
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, [syncFromUrl]);

  // A link's view (/s/TSM/pe) belongs to the one stock it opened over; the writer then drops it
  // from the URL, so it can never reopen on another stock.
  const closeView = useCallback(() => setOpenView(null), []);

  const closeStock = useCallback(() => {
    setOpenStock(null);
    setOpenView(null);
    setFcHighlight(null);
    setBellReturn(false);
  }, []);

  const setPanelOpen = useCallback((open: boolean) => setPanel(open ? "feargreed" : null), []);

  const sectorOptions = useMemo(
    () => [...new Set([...STOCKS.map((s) => s.sec).filter(Boolean), ...themeNames])].sort(),
    [STOCKS],
  );
  // distinct consensus ratings present in the data, ranked buy→sell
  const consensusOptions = useMemo(() => {
    const order = ["StrongBuy", "Buy", "ModerateBuy", "Neutral", "Hold", "ModerateSell", "Sell", "StrongSell"];
    const rank = (c: string) => (order.indexOf(c) < 0 ? 99 : order.indexOf(c));
    return [...new Set(STOCKS.map((s) => s.con).filter(Boolean) as string[])].sort((a, b) => rank(a) - rank(b));
  }, [STOCKS]);

  const rows = useMemo(() => {
    let filtered = STOCKS.filter((s) => passes(s, { q: "", sectors, sectorsExc, consensuses, consensusesExc, cap }));
    // Gated on `user` because the toolbar only shows this control when signed in. Now
    // that the value persists, a restored "Liked" would otherwise hide every row for a
    // signed-out visitor — who has no marks and no button to clear it with.
    if (user && markPicks.length) {
      filtered = filtered.filter((s) => markPicks.includes(marks[s.t]?.v ?? "none"));
    }
    return sortRows(filtered, sort, dir);
  }, [STOCKS, sectors, sectorsExc, consensuses, consensusesExc, cap, sort, dir, markPicks, marks, user]);

  // "clean" filter state = the view's own default (analyst view starts on Strong Buy)
  const consensusDefault = useMemo(() => (view === "analyst" ? ["StrongBuy"] : []), [view]);
  const sameSet = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
  const activeCount =
    (sectors.length || sectorsExc.length ? 1 : 0) +
    (sameSet(consensuses, consensusDefault) && !consensusesExc.length ? 0 : 1) +
    (cap !== 0 ? 1 : 0) +
    (user && markPicks.length ? 1 : 0);
  const filtersActive = activeCount > 0;
  function resetFilters() {
    setSectors([]);
    setSectorsExc([]);
    setCap(0);
    setConsensuses(consensusDefault);
    setConsensusesExc([]);
    setMarkPicks([]);
  }

  // filters follow the user across sessions/devices (DB when signed in, else
  // localStorage). Restored on load; written on every change.
  const filters = useMemo<SavedFilters>(
    () => ({ q: "", sectors, sectorsExc, consensuses, consensusesExc, cap, marks: markPicks }),
    [sectors, sectorsExc, consensuses, consensusesExc, cap, markPicks],
  );
  const applyFilters = useCallback((f: SavedFilters) => {
    // migrate the older single-select shape (sector / consensus strings)
    const secs = f.sectors ?? (f.sector ? [f.sector] : []);
    // legacy "Not" toggle: the picked sectors were the excluded ones
    setSectors(f.sectorNot ? [] : secs);
    setSectorsExc(f.sectorsExc ?? (f.sectorNot ? secs : []));
    setConsensuses(f.consensuses ?? bucketToList(f.consensus));
    setConsensusesExc(f.consensusesExc ?? []);
    setCap(f.cap ?? 0);
    // absent in older records — fall back to all; the single-choice filter maps onto the chips
    setMarkPicks(
      Array.isArray(f.marks)
        ? (f.marks.filter((m) => MARK_PICKS.includes(m as MarkPick)) as MarkPick[])
        : LEGACY_MARKS[f.markFilter ?? ""] ?? [],
    );
  }, []);
  useSavedFilters(user, filters, applyFilters);
  // named saved filters (signed in): the current set in their shape, and applying one
  const [presets, setPresets] = useFilterPresets(user);
  // saved filters are a preview, open only to the accounts in accountFlags.ts
  const [presetsOn, setPresetsOn] = useState(false);
  const [pushOn, setPushOn] = useState(false); // so is "Get alerts on this device"
  useEffect(() => {
    let live = true;
    hasFlag("savedFilters", user?.email).then((v) => live && setPresetsOn(v));
    hasFlag("push", user?.email).then((v) => live && setPushOn(v));
    return () => { live = false; };
  }, [user?.email]);
  const currentSet = useMemo<FilterSet>(() => cleanSet(filters), [filters]);
  const applyPreset = useCallback((f: FilterSet) => {
    track("apply_saved_filters");
    applyFilters({ q: "", ...f });
  }, [applyFilters]);
  // the phone tab bar's search button opens the top bar's search
  const [searchKey, setSearchKey] = useState(0);

  // Writing the URL. History rules: a new section or a newly opened modal/panel is a new entry
  // (so Back closes it); swiping stocks replaces the current one.
  // Closing a modal this tab opened goes Back (its entry is marked `mpOverlay`); one that came
  // from a link has nothing behind it here, so its URL is just replaced with the page.
  const openT = openStock?.t ?? null;
  const lastRoute = useRef({ nav: init.nav, overlay: init.target != null });
  useEffect(() => {
    // a link's stock is still loading (its URL is already right), or our own Back is landing
    if (pendingOpen.current || backPending.current) return;
    // a symbol the URL can't carry (search accepts a few that TICKER_RE doesn't) stays out of it
    const sym = openT ? normalizeTicker(openT) : "";
    const target = sym ? tickerTarget(sym, openView ?? undefined) : panel ? panelTarget(panel) : null;
    const overlay = target != null;
    const prev = lastRoute.current;
    lastRoute.current = { nav, overlay };
    const url = routeUrl({ nav, target }, BASE);
    if (url === location.pathname + location.hash) return;
    // A URL that already names a modal (a hand-edited `#AAPL`) has its own history entry: canonicalize
    // it in place. Pushing a second one would make Back land on it and reopen the modal.
    const opened = overlay && !prev.overlay && readRoute().target == null;
    if (prev.overlay && !overlay && history.state?.mpOverlay === LOAD_ID) {
      backPending.current = true;
      history.back();
    } else if (nav !== prev.nav || opened) history.pushState(overlay ? { mpOverlay: LOAD_ID } : null, "", url + location.search);
    else history.replaceState(history.state, "", url + location.search);
  }, [nav, openT, openView, panel, urlTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Watchlist is quoted ALWAYS (even off-screen / other views) so watched
  // tickers always get a live price and their alerts can fire; visible rows
  // are quoted on demand via `observe` (an IntersectionObserver ref-callback).
  const { live, price: livePrice, ticking, observe } = useLiveQuotes(
    watchlist,
    LIVE_KEY,
    true, // ponytail: live always on — the on/off badge was removed
    WORKER_URL,
  );

  // live price per watched ticker (CNBC, else Finnhub) — feeds the notification alert engine.
  // Regular-session prices only: the pre/after-hours trade is display-only (see quotes.ts).
  // No snapshot fallback: a refresh that ran pre-market can carry a pre-market px, and painting
  // it before the live quote landed fired ±5% alerts against the prior close on every load.
  const watchPrices = useMemo(() => {
    const m: Record<string, number> = {};
    for (const t of watchlist) {
      const p = livePrice[t];
      if (typeof p === "number") m[t] = p;
    }
    return m;
  }, [watchlist, livePrice]);
  const notif = useNotifications(user, watchlist, watchPrices);
  const push = usePush(user, authReady);
  // "(3) Market Pulse": an alert landing is visible from another tab
  useEffect(() => {
    document.title = notif.unreadCount ? `(${notif.unreadCount}) Market Pulse` : "Market Pulse";
  }, [notif.unreadCount]);
  const liveCtx = useMemo(() => ({ price: livePrice, observe }), [livePrice, observe]);
  useReviewAlerts(user, watchlist, notif.pushReview);

  // clicking a notification: open that stock's modal over whatever page is showing.
  // A review notification also opens the forecast view with its new rows highlighted.
  function openFromNotification(n: Notification) {
    const s = STOCKS.find((x) => x.t === n.ticker);
    // the data landed after this tab loaded its bundle: reload onto the stock to get it
    if (n.type === "tracked" && !s) {
      location.replace(buildShareUrl(tickerTarget(n.ticker), location.origin, BASE) + location.search);
      return;
    }
    const watched = STOCKS.filter((x) => watchlist.includes(x.t));
    // a ticker since removed from the watchlist still opens on itself, not on the list's first row
    if (s) handleOpen(s, watched.includes(s) ? watched : [s]);
    else handleOpenTicker(n.ticker);
    if (n.type === "review") setFcHighlight(n.keys ?? []);
    setBellReturn(true);
  }

  // stock (or its reviews) opened from the bell: closing it goes back to the bell panel
  function closeToBell() {
    closeStock();
    setBellReopen((k) => k + 1);
  }

  // New Arrivals review row: open the stock + its forecast view with that review glowing
  function openReview(s: Stock, list: Stock[], key: string) {
    handleOpen(s, list);
    setFcHighlight([key]);
  }

  function selectView(id: ViewId) {
    const v = VIEWS[id];
    setView(id);
    setSort(v.sort);
    setDir(v.dir);
    setConsensuses(id === "analyst" ? ["StrongBuy"] : []);
    setConsensusesExc([]);
  }

  function handleSort(k: string) {
    if (sort === k) {
      setDir((d) => d * -1);
    } else {
      setSort(k as keyof Stock);
      setDir(k === "sec" || k === "con" ? 1 : -1);
    }
  }

  // First visit: a short tour of the page, once, on the home list only (never over a shared
  // stock link). "How it works" in the side panel replays it.
  // Not gated on auth: it never resolves when the auth SDK is blocked, and the tour doesn't
  // depend on who is signed in (a bell that isn't drawn yet is simply skipped).
  const overlayOpen = !!openStock || !!panel || signInOpen;
  const hasHistory = useRef(false);
  hasHistory.current = watchlist.length > 0 || Object.keys(marks).length > 0;
  // Signed in, the local cache of the flag is per account: on a shared browser one account's
  // "seen" must not hide (or mark) the tour for the next one.
  const tourLocalKey = user ? `${TOUR_KEY}:${user.uid}` : TOUR_KEY;
  // On sign-in: seen here while signed out (and no other account has used the tour here) → it
  // was them. Its own effect, ahead of the tour and the account subscription below, so the
  // adopted flag is in place before either reads it.
  // ponytail: a browser shared before per-account keys existed can't be told apart, so the next
  // account there adopts the old flag; bump TOUR_KEY if that ever matters (re-shows it to all).
  useEffect(() => {
    if (!user) return;
    try {
      if (localStorage.getItem(tourLocalKey) != null) return;
      const a = adoptAnonTour(user.uid, localStorage.getItem(TOUR_KEY), Object.keys(localStorage));
      if (a) localStorage.setItem(tourLocalKey, a);
    } catch {
      /* ignore */
    }
  }, [user, tourLocalKey]);
  useEffect(() => {
    if (!STOCKS.length || tourSeenRemote) return;
    let seen: string | null = "1";
    try {
      seen = localStorage.getItem(tourLocalKey);
    } catch {
      /* storage blocked: treat as seen rather than show it on every visit */
    }
    // an existing user (this browser was here before the tour existed): mark it seen, never show
    if (seen == null && RETURNING_AT_BOOT) {
      try { localStorage.setItem(tourLocalKey, "returning"); } catch { /* ignore */ }
      return;
    }
    if (!shouldShowTour(seen, nav, { cameFromLink: cameFromLink.current, overlayOpen })) return;
    // Wait for a quiet, drawn page: the phone menu and the notifications panel keep their open
    // state to themselves, so they are read off the DOM; and the tour picks its steps from what
    // is on screen, so the table's first rows must be there. Gives up after ~12s of waiting.
    let id: ReturnType<typeof setTimeout>;
    let tries = 0;
    const attempt = () => {
      const busy = !!document.querySelector(".sp.open, .nb-scrim");
      const drawn = !!document.querySelector("#body tr");
      if ((busy || !drawn) && ++tries < 20) {
        id = setTimeout(attempt, 600);
        return;
      }
      if (busy) return;
      // signed in on a new browser, but the account already has a watchlist or 👍/👎: not new
      if (hasHistory.current) {
        try { localStorage.setItem(tourLocalKey, "returning"); } catch { /* ignore */ }
        return;
      }
      tourAuto.current = true;
      setTourOpen(true);
    };
    id = setTimeout(attempt, 1200);
    return () => clearTimeout(id);
  }, [STOCKS.length, nav, overlayOpen, tourSeenRemote, tourLocalKey]);

  // Signed in: the seen flag also lives on the account (tourseen/{uid}), so the tour shows once
  // per user, not once per browser.
  const fb = useFb();
  useEffect(() => {
    setTourSeenRemote(false);
    if (!user || DEV_AUTH || !fb) return;
    const r = fb.ref(fb.db, `tourseen/${user.uid}`);
    return fb.onValue(r, (snap) => {
      const remote = snap.val() as string | null;
      if (!remote) {
        // not on the account yet, but seen on this browser as this account (incl. adopted from
        // signed out, above): record it so other browsers skip it too
        let local: string | null = null;
        try {
          local = localStorage.getItem(`${TOUR_KEY}:${user.uid}`);
        } catch {
          /* ignore */
        }
        if (local) void fb.set(r, local);
        return;
      }
      setTourSeenRemote(true);
      // the account saw it elsewhere: drop a first-visit tour that beat the read (never a replay)
      if (tourAuto.current) setTourOpen(false);
      try {
        localStorage.setItem(`${TOUR_KEY}:${user.uid}`, remote);
        localStorage.setItem(TOUR_KEY, remote); // this browser too, so signing out doesn't replay it
      } catch {
        /* ignore */
      }
    });
  }, [fb, user]);
  // something else opening cancels a pending replay
  useEffect(() => {
    if (overlayOpen && tourTimer.current) {
      clearTimeout(tourTimer.current);
      tourTimer.current = null;
    }
  }, [overlayOpen]);
  useEffect(() => () => { if (tourTimer.current) clearTimeout(tourTimer.current); }, []);

  const closeTour = useCallback((how: "done" | "skip") => {
    setTourOpen(false);
    tourAuto.current = false;
    try {
      localStorage.setItem(tourLocalKey, how);
      localStorage.setItem(TOUR_KEY, how); // this browser too, so signing out doesn't replay it
    } catch {
      /* ignore */
    }
    if (user && !DEV_AUTH && fb) void fb.set(fb.ref(fb.db, `tourseen/${user.uid}`), how);
    track(how === "done" ? "tour_done" : "tour_skip");
  }, [user, fb, tourLocalKey]);

  return (
    <div className="wrap">
      {/* localhost only: flip between signed out and a fake signed-in Google user, to see
          the app as either. Never on the deployed site (DEV_AUTH is a hostname check). */}
      {DEV_AUTH && authReady && (
        <button type="button" className="dev-auth" onClick={() => (user ? signOut() : void signIn("google"))}
                title="Local only: preview the app signed in or signed out">
          <span className={`dev-dot${user ? " on" : ""}`} aria-hidden="true" />
          {user ? "Viewing as signed in" : "Viewing as signed out"}
          <b>{user ? "Sign out" : "Sign in"}</b>
        </button>
      )}
      <SidePanel
        nav={nav}
        onNav={handleNav}
        closeKey={openStock?.t ?? ""}
        modalUp={signInOpen}
        onTour={() => {
          if (nav !== "table") handleNav("table");
          if (tourTimer.current) clearTimeout(tourTimer.current);
          tourTimer.current = setTimeout(() => {
            tourTimer.current = null;
            tourAuto.current = false;
            setTourOpen(true);
          }, 350);
        }}
        search={<Search onOpen={handleOpen} onOpenTicker={handleOpenTicker} resetKey={nav} user={user} openKey={searchKey} />}
        onSearch={() => setSearchKey((k) => k + 1)}
        mood={<FearGreedGauge open={panel === "feargreed"} onOpenChange={setPanelOpen} />}
        topMood={<MoodChip onOpen={() => setPanelOpen(true)} />}
        topAccount={authReady && user ? (
          <button className="acctchip acct-top" type="button" title={`Signed in as ${user.email ?? user.displayName ?? "you"}`}
                  aria-label="Account" onClick={() => setSignInOpen(true)}>
            {user.photoURL ? (
              <img src={user.photoURL} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="acctini">{(user.email || user.displayName || "?").slice(0, 1).toUpperCase()}</span>
            )}
          </button>
        ) : null}
        bell={authReady && !user && syncReady ? (
            // signed out: the same bell, empty; it explains alerts and offers sign-in
            <div className="nb-root">
              <button className="nb-bell nb-bell-out" type="button" aria-label="Notifications (sign in to get alerts)" title="Notifications" onClick={() => promptSignIn("bell")}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
              </button>
            </div>
          ) : authReady && user && (
            <NotificationBell
              notifications={notif.notifications}
              unreadCount={notif.unreadCount}
              onMarkAllRead={notif.markAllRead}
              onClearAll={notif.clearAll}
              onOpen={openFromNotification}
              reopenKey={bellReopen}
              push={pushOn || push.state === "on" ? push : null /* taken off the list: can still turn off */}
            />
          )}
        meta={<Masthead poolN={STOCKS.length} />}
        account={
          <>
          {syncReady && (
            // fixed-width slot reserved up-front so the account control fades in
            // without reflowing the header once auth resolves (~1–2s)
            <div className="acctslot">
              {!authReady && <span className="acct-loading" aria-label="Loading account" role="status" />}
              {authReady &&
                (user ? (
                  <button
                    className="acctchip"
                    type="button"
                    title="Account"
                    aria-label="Account"
                    onClick={() => setSignInOpen(true)}
                  >
                    {user.photoURL ? (
                      <img src={user.photoURL} alt="" referrerPolicy="no-referrer" />
                    ) : (
                      <span className="acctini">
                        {(user.email || user.displayName || "?").slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </button>
                ) : (
                  <button className="acctbtn" type="button" title="Sign in" onClick={() => promptSignIn("header")}>
                    <svg className="acct-ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
                    </svg>
                    <span className="acct-lb">Sign in</span>
                  </button>
                ))}
            </div>
          )}
          </>
        }
      />

      {tourOpen && !overlayOpen && <Tour onClose={closeTour} signedIn={!!user} />}
      {!tourOpen && !overlayOpen && <InstallPrompt />}
      <LiveCtx.Provider value={liveCtx}>
      {!STOCKS.length ? (
        <p className="empty" role="status">Loading stocks…</p>
      ) : nav === "table" ? (
        <>
          <header className="bob-masthead page-head">
            <h2 className="bob-title">Stocks</h2>
            <p className="bob-dek">US stocks ranked by what analysts, our Pulse Score and AI expect next.</p>
          </header>

          <Toolbar
            sectors={sectors}
            sectorsExc={sectorsExc}
            sectorOptions={sectorOptions}
            consensuses={consensuses}
            consensusesExc={consensusesExc}
            consensusOptions={consensusOptions}
            cap={cap}
            activeCount={activeCount}
            canReset={filtersActive}
            onReset={resetFilters}
            onSectors={(inc, exc) => { setSectors(inc); setSectorsExc(exc); }}
            onConsensuses={(inc, exc) => { setConsensuses(inc); setConsensusesExc(exc); }}
            onCap={setCap}
            markPicks={markPicks}
            onMarkPicks={setMarkPicks}
            showMarkFilter={!!user}
            saved={presetsOn && (
              <SavedFiltersBar
                presets={presets}
                current={currentSet}
                signedIn={!!user}
                canSave={filtersActive}
                onApply={applyPreset}
                onChange={setPresets}
                onSignIn={() => promptSignIn("presets")}
              />
            )}
          />

          <div className="tabs" id="tabs" role="tablist" aria-label="Rank stocks by">
            {(Object.entries(VIEWS) as [ViewId, (typeof VIEWS)[ViewId]][]).map(([id, v]) => (
              <div key={id} className={`tab ${id === view ? "on" : ""}`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={id === view}
                  className="tab-btn"
                  data-v={id}
                  onClick={() => selectView(id)}
                >
                  <span>{v.tab}</span>
                  <small>{v.sub}</small>
                </button>
                <Info tip={id === "analyst" ? TIPS.tabAnalyst : id === "smart" ? TIPS.tabPulse : TIPS.tabAi} label={v.tab} />
              </div>
            ))}
          </div>

          <StockTable
            rows={rows}
            sort={sort}
            dir={dir}
            hl={VIEWS[view].hl}
            onSort={handleSort}
            live={live}
            ticking={ticking}
            observe={observe}
            onOpen={(s) => handleOpen(s, rows)}
            watchlist={watchlist}
            onToggleTrack={requestToggle}
            marks={marks}
            onMark={requestMark}
          />
          <BackToTop />
        </>
      ) : nav === "best" ? (
        <BestOfBest onOpen={handleOpen} marks={marks} onMark={requestMark} />
      ) : nav === "new" ? (
        <NewArrivals onOpen={handleOpen} onOpenReview={openReview} marks={marks} onMark={requestMark} />
      ) : nav === "feed" ? (
        FEED_ON ? (
          <Suspense fallback={null}>
            <PostFeed base={import.meta.env.BASE_URL} onOpenTicker={openPostTicker} />
          </Suspense>
        ) : null
      ) : (
        <Watchlist
          watchlist={watchlist}
          onToggle={requestToggle}
          onOpen={handleOpen}
          user={user}
          syncReady={syncReady}
          onSignInClick={() => promptSignIn("watchlist")}
          onBrowse={() => handleNav("table")}
          marks={marks}
          onMark={requestMark}
          onReorder={(from, to) => {
            track("reorder_watchlist", { from, to });
            reorderWatchlist(from, to);
          }}
        />
      )}
      {/* a watchlist is short next to the other pages, so the arrow comes sooner */}
      {nav === "watch" && <BackToTop after={600} />}
      </LiveCtx.Provider>

      <Suspense fallback={null}>
      {openStock && (
          <StockModal
            stock={openStock}
            onClose={bellReturn ? closeToBell : closeStock}
            isTracked={(t) => watchlist.includes(t)}
            onToggleTrack={requestToggle}
            isCovered={(t) => STOCKS.some((s) => s.t === t)}
            user={user}
            onRequestTrack={syncReady ? requestTrackStock : undefined}
            confirmTicker={confirmTicker}
            onConfirmDone={() => setConfirmTicker(null)}
            markOf={(t) => marks[t]}
            onMark={requestMark}
            highlightReviews={fcHighlight}
            onReviewsClosed={bellReturn ? closeToBell : undefined}
            onReviewsUnavailable={() => setFcHighlight(null)}
            bare={bellReturn && fcHighlight != null}
            openView={openView}
            onViewClosed={closeView}
            list={openList}
            onIndex={(n) => {
              logOpen(openList[n].t, { via: "swipe" });
              closeView();
              setOpenStock(openList[n]);
            }}
          />
      )}
      </Suspense>

      <Suspense fallback={null}>
      {signInOpen && syncReady && (
        <SignInModal
          user={user}
          ticker={pendingTrack ?? pendingMark?.ticker ?? null}
          markOnly={!pendingTrack && !!pendingMark}
          why={signInWhy}
          signIn={(id) =>
            signIn(id, pendingTrack ? [pendingTrack] : [], pendingMark ?? undefined).then(() =>
              track("sign_in", { provider: id }),
            )
          }
          signOut={signOut}
          onClose={() => {
            setSignInOpen(false);
            setPendingTrack(null);
            setPendingMark(null);
            // pendingRequest deliberately survives a close: the effect fires it once a user exists
          }}
        />
      )}
      </Suspense>

      {likedToast && <LikeToast ticker={likedToast} onDone={hideLikedToast} />}

    </div>
  );
}
