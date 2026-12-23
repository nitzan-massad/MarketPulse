import { useEffect, useRef, type ReactNode } from "react";
import { InstallRow } from "./InstallPrompt";
import { createPortal } from "react-dom";
import { track } from "../analytics";

// "Send this …" — the half-screen sheet a share button opens. Top: a preview of the card the
// friend will see; then the apps; then Copy link, which runs the host's own copy flow
// (clipboard + burst), so a copy still celebrates exactly as before.
//
// Plain links, not navigator.share, for the app row: they behave the same on phone and desktop.
// "More…" hands over to the phone's own share sheet where the browser has one.

interface Props {
  title: string;
  url: string;
  /** The message that goes with the link. */
  text: string;
  /** The card at the top; defaults to the title and link. */
  preview?: ReactNode;
  onCopy: () => void;
  onClose: () => void;
}

const enc = encodeURIComponent;

export default function ShareSheet({ title, url, text, preview, onCopy, onClose }: Props) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const canNative = typeof navigator !== "undefined" && typeof navigator.share === "function";

  // latest onClose without re-running the effect: hosts pass a fresh arrow each render, and a
  // re-run threw focus back to the first app on every parent update
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    sheetRef.current?.querySelector<HTMLElement>("a,button")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prev?.focus?.({ preventScroll: true });
    };
  }, []);

  const apps = [
    { id: "whatsapp", label: "WhatsApp", glyph: "W", bg: "#25D366", href: `https://wa.me/?text=${enc(`${text} ${url}`)}` },
    { id: "telegram", label: "Telegram", glyph: "T", bg: "#229ED9", href: `https://t.me/share/url?url=${enc(url)}&text=${enc(text)}` },
    { id: "x", label: "X", glyph: "X", bg: "#111", href: `https://x.com/intent/post?text=${enc(text)}&url=${enc(url)}` },
    { id: "email", label: "Email", glyph: "@", bg: "#0A84FF", href: `mailto:?subject=${enc(text)}&body=${enc(url)}` },
  ];

  const via = (id: string) => track("share_via", { via: id, url });

  return createPortal(
    <div className="mp-ssheet-bg" onClick={onClose}>
      <div
        className="mp-ssheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mp-ssheet-grab" aria-hidden="true" />
        <div className="mp-ssheet-h">{title}</div>
        <div className="mp-ssheet-prev">
          {preview ?? <div className="mp-ssheet-card"><b>{text}</b></div>}
        </div>
        <div className="mp-ssheet-apps">
          {apps.map((a) => (
            <a
              key={a.id}
              className="mp-ssheet-app"
              href={a.href}
              target={a.id === "email" ? undefined : "_blank"}
              rel="noopener noreferrer"
              onClick={() => {
                via(a.id);
                onClose();
              }}
            >
              <i style={{ background: a.bg }} aria-hidden="true">{a.glyph}</i>
              {a.label}
            </a>
          ))}
          {canNative && (
            <button
              type="button"
              className="mp-ssheet-app"
              onClick={() => {
                via("more");
                navigator.share({ title: text, text, url }).catch(() => {});
                onClose();
              }}
            >
              <i className="more" aria-hidden="true">•••</i>
              More
            </button>
          )}
        </div>
        <button
          type="button"
          className="mp-ssheet-copy"
          onClick={() => {
            via("copy");
            onClose();
            onCopy();
          }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
            <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
            <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
          </svg>
          Copy link
        </button>
        <InstallRow />
      </div>
    </div>,
    document.body,
  );
}
