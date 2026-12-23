import { useState, type ReactNode } from "react";
import TapSwitch from "./TapSwitch";
import ShareSheet from "./ShareSheet";
// The share control, reusable by any modal or panel. Pair it with useShare().
//
// Styling lives on `.mp-share`, deliberately NOT `.mkm-` — that prefix is documented in
// index.css as scoped to the stock modal, and this button is no longer modal-only. The
// host supplies its own placement (every header right-pushes it, with the close × after it).

/** The bare 3-node share glyph (approved look: outlined-chip chrome, this icon). */
export const ShareIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" aria-hidden="true">
    <circle cx="18" cy="5" r="2.6" />
    <circle cx="6" cy="12" r="2.6" />
    <circle cx="18" cy="19" r="2.6" />
    <path d="M8.4 10.8l7.2-4.2M8.4 13.2l7.2 4.2" />
  </svg>
);

interface ShareButtonProps {
  /** What the link points at, for the tooltip — e.g. "AAPL" or "the Fear & Greed index". */
  what: string;
  /** Runs the copy flow (clipboard + burst). With `url`, it is the sheet's "Copy link". */
  onShare: () => void;
  /** Given a url, the button opens the "Send this …" sheet instead of copying straight away. */
  url?: string;
  /** Sheet heading, e.g. "Send this stock". */
  sheetTitle?: string;
  /** The message sent with the link. */
  text?: string;
  /** The card previewed at the top of the sheet. */
  preview?: ReactNode;
  className?: string;
  /** Told when the sheet opens and closes (a toast holds its timer meanwhile). */
  onSheet?: (open: boolean) => void;
}

export default function ShareButton({ what, onShare, url, sheetTitle, text, preview, className, onSheet }: ShareButtonProps) {
  const [open, setOpenState] = useState(false);
  const setOpen = (v: boolean) => { setOpenState(v); onSheet?.(v); };
  return (
    <>
      <button
        type="button"
        className={`mp-share${className ? " " + className : ""}`}
        title={`Share ${what}`}
        aria-haspopup={url ? "dialog" : undefined}
        onClick={url ? () => setOpen(true) : onShare}
      >
        <ShareIcon />
        <span>Share</span>
        <TapSwitch />
      </button>
      {open && url && (
        <ShareSheet
          title={sheetTitle ?? "Share"}
          url={url}
          text={text ?? `${what} on Market Pulse`}
          preview={preview}
          onCopy={onShare}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * Shown when the clipboard refused. Carries `role="alert"` because the success path is
 * announced (ShareBurst's role="status") and a silent failure would be the wrong way
 * round — the one case a screen-reader user most needs to hear is the one that failed.
 */
export function ShareFail({ url }: { url: string }) {
  return (
    <div className="mp-copyfail" role="alert">
      Couldn't copy — here's the link: <code>{url}</code>
    </div>
  );
}
