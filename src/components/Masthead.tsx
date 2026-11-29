import meta from "../data/meta.json";
import { DATE_LOCALE } from "../lib";

interface MastheadProps {
  poolN: number;
}

const SNAPSHOT = new Date(meta.generatedAt).toLocaleString(DATE_LOCALE, {
  month: "numeric", day: "numeric", year: "numeric",
  hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short",
});

export default function Masthead({ poolN }: MastheadProps) {
  return (
    <div className="metaline">
      <span className="hide-sm">Universe <b>{meta.universe.toLocaleString()}</b> US stocks</span>
      <span>Showing <b id="poolN">{poolN}</b> ranked names</span>
      <span className="live">Snapshot · {SNAPSHOT}</span>
    </div>
  );
}
