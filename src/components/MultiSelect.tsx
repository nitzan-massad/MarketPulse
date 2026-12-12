import { useEffect, useRef, useState } from "react";

interface MultiSelectProps {
  placeholder: string; // shown when nothing is picked ("Any")
  options: string[];
  selected: string[]; // included
  excluded: string[];
  onChange: (included: string[], excluded: string[]) => void;
  label?: (v: string) => string; // display transform (e.g. consLabel)
  noun?: string; // plural noun for the "3 sectors" summary
  id?: string;
}

// A dropdown where each value can be included (click its name) or excluded (the small
// "exclude" on its right). A value is in at most one of the two lists.
export default function MultiSelect({
  placeholder, options, selected, excluded, onChange, label = (v) => v, noun = "selected", id,
}: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const without = (l: string[], v: string) => l.filter((x) => x !== v);
  const include = (v: string) =>
    onChange(selected.includes(v) ? without(selected, v) : [...selected, v], without(excluded, v));
  const exclude = (v: string) =>
    onChange(without(selected, v), excluded.includes(v) ? without(excluded, v) : [...excluded, v]);

  const n = selected.length + excluded.length;
  const summary =
    n === 0 ? placeholder
      : n > 1 ? `${n} ${noun}`
        : selected.length ? label(selected[0])
          : `Not ${label(excluded[0])}`;

  return (
    <div className="ms" ref={rootRef}>
      <button
        type="button"
        id={id}
        className={`ms-btn ${n ? "on" : "ph"} ${n === 1 && excluded.length ? "exc" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {summary}
      </button>
      {open && (
        <div className="ms-menu" role="listbox" aria-multiselectable="true">
          {options.map((o) => {
            const on = selected.includes(o);
            const off = excluded.includes(o);
            return (
              <div key={o} className={`ms-row ${off ? "is-exc" : ""}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={on}
                  className="ms-opt"
                  onClick={() => include(o)}
                >
                  <span className={`ms-ck ${on ? "on" : ""}`} />
                  <span className="ms-name">{label(o)}</span>
                </button>
                <button
                  type="button"
                  className={`ms-exc ${off ? "on" : ""}`}
                  aria-pressed={off}
                  aria-label={off ? `Stop excluding ${label(o)}` : `Exclude ${label(o)}`}
                  onClick={() => exclude(o)}
                >
                  {off ? "excluded ×" : "exclude"}
                </button>
              </div>
            );
          })}
          {n > 0 && (
            <button type="button" className="ms-clear" onClick={() => onChange([], [])}>
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}
