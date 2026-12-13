import meta from "../data/meta.json";

interface MastheadProps {
  poolN: number;
}

/** "just now" / "12 minutes ago" / "3 hours ago" / "2 days ago" */
export function ago(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

export default function Masthead({ poolN }: MastheadProps) {
  return (
    <div className="metaline">
      <span>Tracking <b id="poolN">{poolN}</b> of <b>{meta.universe.toLocaleString("en-US")}</b> US stocks</span>
    </div>
  );
}
