export interface Stock {
  /** Ticker symbol */
  t: string;
  /** Company name */
  n: string;
  /** Sector */
  sec: string;
  /** Last price */
  px: number | null;
  /** Day change % */
  chg: number | null;
  /** Best price target */
  pt: number | null;
  /** Upside % to target */
  up: number | null;
  /** Consensus name e.g. "StrongBuy" / "Buy" / "Hold" / "Sell" / "StrongSell", or
   *  null when the feed omits the rating (see ci/refresh-data-ci.mjs, ci/keep.mjs) */
  con: string | null;
  /** Analyst buy count */
  b: number;
  /** Analyst hold count */
  h: number;
  /** Analyst sell count */
  s: number;
  /** Pulse Score 1–10 or null */
  ss: number | null;
  /** AI score 0–100 or null */
  ai: number | null;
  /** AI rating text */
  air: string | null;
  /** AI price target */
  aipt: number | null;
  /** Market cap in $millions */
  mc: number | null;
  /** Company description (from screener) */
  desc?: string | null;
  /** Legal company name, only when it differs from the display name `n` ("Taiwan Semiconductor
   *  Manufacturing…" for "TSMC"). Searched (lib.ts nameMatches), never displayed. */
  ln?: string | null;
}

export type ViewId = "analyst" | "smart" | "ai";

export interface View {
  title: string;
  dek: string;
  tab: string;
  sub: string;
  sort: keyof Stock;
  dir: number;
  hl: keyof Stock;
}

export interface Col {
  k: string;
  l: string;
  cls?: string;
  sortable: boolean;
  tip?: string; // ⓘ text: plain words for someone who has never read a stock screen
}
