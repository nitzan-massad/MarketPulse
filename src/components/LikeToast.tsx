import { useEffect, useState } from "react";
import { tickerTarget } from "../share";
import { useShare } from "../useShare";
import ShareButton, { ShareFail } from "./ShareButton";
import ShareBurst from "./ShareBurst";

// After a 👍: one gentle nudge to pass the pick on. Goes away on its own.
export default function LikeToast({ ticker, onDone }: { ticker: string; onDone: () => void }) {
  const share = useShare(tickerTarget(ticker), ticker);
  // the timer waits while the share sheet is open, and starts over when it closes
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (sheet) return;
    const t = setTimeout(onDone, share.burst || share.copyFailed ? 12000 : 7000);
    return () => clearTimeout(t);
  }, [ticker, onDone, share.burst, share.copyFailed, sheet]);
  return (
    <div className="like-toast" role="status" data-burst={share.burst ?? undefined}>
      <span>
        You liked <b>{ticker}</b>. Know someone who'd want this pick?
      </span>
      <ShareButton what={ticker} onShare={share.onShare} url={share.url} sheetTitle="Send this stock" onSheet={setSheet} />
      <button type="button" className="like-toast-x" aria-label="Dismiss" onClick={onDone}>×</button>
      {share.copyFailed && <ShareFail url={share.url} />}
      {share.burst && <ShareBurst id={share.burst} onDone={share.onBurstDone} />}
    </div>
  );
}
