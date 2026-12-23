import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { haptic } from "../haptics";
import TapSwitch from "./TapSwitch";
import { consLabel, secLabel, TIPS } from "../lib";
import MultiSelect from "./MultiSelect";
import Info from "./Info";
import type { MarkPick } from "../App";

interface ToolbarProps {
  sectors: string[];
  sectorsExc: string[];
  sectorOptions: string[];
  consensuses: string[];
  consensusesExc: string[];
  consensusOptions: string[];
  cap: number;
  activeCount: number;
  canReset: boolean;
  onReset: () => void;
  onSectors: (inc: string[], exc: string[]) => void;
  onConsensuses: (inc: string[], exc: string[]) => void;
  onCap: (v: number) => void;
  markPicks: MarkPick[];
  onMarkPicks: (v: MarkPick[]) => void;
  showMarkFilter: boolean;
  /** Saved filters, shown in the bar beside "Clear filters". */
  saved?: ReactNode;
}

const MARK_OPTS: { v: MarkPick; label: string; icon: string }[] = [
  { v: "up", label: "Liked", icon: "👍" },
  { v: "down", label: "Disliked", icon: "👎" },
  { v: "none", label: "Haven't rated", icon: "" },
];

const CAPS = [
  { c: 0, label: "Any" },
  { c: 300, label: "$300M+" },
  { c: 2000, label: "$2B+" },
  { c: 10000, label: "$10B+" },
];

interface Chip { key: string; text: string; neg?: boolean; clear: () => void }

export default function Toolbar({
  sectors, sectorsExc, sectorOptions, consensuses, consensusesExc, consensusOptions, cap, activeCount, canReset,
  onReset, onSectors, onConsensuses, onCap, markPicks, onMarkPicks, showMarkFilter, saved,
}: ToolbarProps) {
  const without = (l: string[], v: string) => l.filter((x) => x !== v);
  const chips: Chip[] = [
    ...sectors.map((s) => ({ key: "s+" + s, text: `Sector: ${secLabel(s)}`, clear: () => onSectors(without(sectors, s), sectorsExc) })),
    ...sectorsExc.map((s) => ({ key: "s-" + s, text: `Sector: not ${secLabel(s)}`, neg: true, clear: () => onSectors(sectors, without(sectorsExc, s)) })),
    ...consensuses.map((c) => ({ key: "c+" + c, text: `Rating: ${consLabel(c)}`, clear: () => onConsensuses(without(consensuses, c), consensusesExc) })),
    ...consensusesExc.map((c) => ({ key: "c-" + c, text: `Rating: not ${consLabel(c)}`, neg: true, clear: () => onConsensuses(consensuses, without(consensusesExc, c)) })),
    ...(cap ? [{ key: "cap", text: `Size: ${CAPS.find((b) => b.c === cap)?.label ?? ""}`, clear: () => onCap(0) }] : []),
    ...(showMarkFilter
      ? markPicks.map((m) => ({ key: "m" + m, text: MARK_OPTS.find((o) => o.v === m)!.label, clear: () => onMarkPicks(markPicks.filter((x) => x !== m)) }))
      : []),
  ];
  // collapsed bar is one row: count the chips cut off at its right edge
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(0);
  const chipsRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = chipsRef.current;
    if (!el) return;
    const count = () => {
      const right = el.getBoundingClientRect().right;
      setHidden(open ? 0 : [...el.children].filter((c) => c.getBoundingClientRect().right > right + 1).length);
    };
    count();
    const ro = new ResizeObserver(count);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, chips.length]);

  // a chip's × must not toggle the <details> it sits in
  const stop = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <details className="filters" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="filters-title">
          <svg className="filters-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
          Filters
          {activeCount > 0 && (
            <span className="filters-badge" title={`${activeCount} active filter${activeCount > 1 ? "s" : ""}`}>
              {activeCount}
            </span>
          )}
        </span>
        <span className={`fchips${hidden ? " clipped" : ""}`} ref={chipsRef}>
          {chips.map((c) => (
            <span key={c.key} className={`fchip${c.neg ? " neg" : ""}`}>
              {c.text}
              <button type="button" aria-label={`Remove ${c.text}`} onClick={(e) => { stop(e); haptic("light"); c.clear(); }}>×</button>
            </span>
          ))}
        </span>
        {hidden > 0 && <span className="fchips-more">+{hidden} more</span>}
        {/* clicks inside must not toggle the <details> */}
        {saved && <span className="filters-saved" onClick={(e) => e.preventDefault()}>{saved}</span>}
        {canReset && (
          <button
            type="button"
            className="filter-reset"
            onClick={(e) => {
              stop(e);
              haptic("medium");
              onReset();
            }}
          >
            Clear filters
            <TapSwitch />
          </button>
        )}
        <svg className="filters-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </summary>
      <div className="toolbar">
        <div className="fgrp">
          <span className="lbl">Sector</span>
          <MultiSelect
            id="sector"
            placeholder="Any"
            options={sectorOptions}
            selected={sectors}
            excluded={sectorsExc}
            onChange={onSectors}
            label={secLabel}
            noun="sectors"
          />
        </div>
        <div className="fgrp">
          <span className="lbl">Analyst rating</span>
          <MultiSelect
            id="consensus"
            placeholder="Any"
            options={consensusOptions}
            selected={consensuses}
            excluded={consensusesExc}
            onChange={onConsensuses}
            label={consLabel}
            noun="ratings"
          />
        </div>

        <div className="fgrp">
          <span className="lbl">Company size<Info tip={TIPS.size} label="company size" /></span>
          <div className="seg" id="cap">
            {CAPS.map((b) => (
              <button
                key={b.c}
                type="button"
                data-c={b.c}
                className={cap === b.c ? "on" : ""}
                aria-pressed={cap === b.c}
                onClick={() => onCap(b.c)}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>

        {showMarkFilter && (
          <div className="fgrp" role="group" aria-label="Show stocks you">
            <span className="lbl">Show stocks you</span>
            <div className="mchips">
              {MARK_OPTS.map((o) => {
                const on = markPicks.includes(o.v);
                return (
                  <button
                    key={o.v}
                    type="button"
                    className={`mchip${on ? " on" : ""}`}
                    aria-pressed={on}
                    onClick={() => onMarkPicks(on ? markPicks.filter((x) => x !== o.v) : [...markPicks, o.v])}
                  >
                    {o.icon && <span aria-hidden="true">{o.icon}</span>}
                    {o.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
