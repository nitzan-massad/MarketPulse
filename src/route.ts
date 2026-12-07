// The URL <-> app state mapping, so the page or stock on screen can be copied from the address bar.
//
//   /  /best  /new  /watch  /feed        the section
//   /s/AAPL  /s/AAPL/pe  /s/AAPL/fc      a stock modal (the share-link form, see share.ts)
//   #!feargreed                          a panel
//
// Filters, sort and the table view are deliberately NOT in the URL (owner ruling): they follow
// the user via savedFilters.ts instead. The query string is left alone (utm tags etc.).
//
// Dependency-free for the same reason share.ts is (compiled by the checks with --module
// commonjs): no React, no import.meta — `base` is passed in. Anything unrecognised falls back
// to the table with nothing open.
import { PANEL_SIGIL, parseShareHash, SHARE_DIR, type ShareTarget } from "./share";

export const NAVS = ["table", "best", "new", "watch", "feed"] as const;
export type NavId = (typeof NAVS)[number];

export interface Route {
  nav: NavId;
  /** A stock modal (path) or a panel (hash); null = just the section. */
  target: ShareTarget | null;
}

const baseOf = (base: string) => (base.startsWith("/") ? base : "/" + base).replace(/\/*$/, "/");

export function parseRoute(pathname: string, hash: string, base: string): Route {
  const b = baseOf(base);
  const rest = (pathname.startsWith(b) ? pathname.slice(b.length) : "").replace(/\/+$/, "");
  let nav: NavId = "table";
  let target: ShareTarget | null = null;
  if (rest.startsWith(SHARE_DIR + "/")) {
    const t = parseShareHash(rest.slice(SHARE_DIR.length + 1));
    if (t?.kind === "ticker") target = t;
  } else if ((NAVS as readonly string[]).includes(rest)) {
    nav = rest as NavId;
  }
  // The hash carries a panel — or an old `#AAPL` link, which still opens the stock. A symbol in
  // the hash wins over the path: it is the newer, explicit ask (a hand-edited `/s/A#B` means B).
  const h = parseShareHash(hash);
  if (h?.kind === "ticker" || (h && !target)) target = h;
  return { nav, target };
}

/** The path + hash for a state (the caller keeps its own query string). */
export function routeUrl(r: Route, base: string): string {
  const b = baseOf(base);
  const t = r.target;
  if (t?.kind === "ticker") return `${b}${SHARE_DIR}/${t.id}${t.view ? "/" + t.view : ""}`;
  return (r.nav === "table" ? b : b + r.nav) + (t?.kind === "panel" ? "#" + PANEL_SIGIL + t.id : "");
}
