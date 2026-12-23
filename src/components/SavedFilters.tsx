import { useEffect, useRef, useState } from "react";
import { activePreset, addPreset, MAX_NAME, MAX_PRESETS, removePreset, type FilterSet, type Preset } from "../filterPresets";

interface Props {
  presets: Preset[];
  current: FilterSet;
  signedIn: boolean;
  /** Some filter is set, so there is something to save. */
  canSave: boolean;
  onApply: (f: FilterSet) => void;
  onChange: (next: Preset[]) => void;
  onSignIn: () => void;
}

const ERR = {
  name: "Give it a name.",
  empty: "Pick a filter first.",
  full: `You can keep ${MAX_PRESETS}. Remove one to add another.`,
};

// One row of named filter sets above the table: tap one to apply it, "Save filters" names the
// current set. "Edit" shows a remove button on each.
export default function SavedFilters({ presets, current, signedIn, canSave, onApply, onChange, onSignIn }: Props) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [err, setErr] = useState<keyof typeof ERR | null>(null);
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const on = activePreset(presets, current);

  useEffect(() => { if (naming) inputRef.current?.focus(); }, [naming]);
  useEffect(() => { if (!presets.length) setEditing(false); }, [presets.length]);

  if (!presets.length && !canSave) return null;

  const save = () => {
    const r = addPreset(presets, name, current, `p${Date.now().toString(36)}`);
    if (r.err) return setErr(r.err);
    onChange(r.list);
    setNaming(false);
    setName("");
    setErr(null);
  };

  return (
    <div className={`sfb${naming || err ? " sfb-naming" : ""}`} role="group" aria-label="Saved filters">
      <span className="sfb-lb">Saved filters</span>
      {presets.map((p) =>
        editing ? (
          <button key={p.id} type="button" className="sfb-chip sfb-del" aria-label={`Remove ${p.name}`} onClick={() => onChange(removePreset(presets, p.id))}>
            {p.name}
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        ) : (
          <button key={p.id} type="button" className={`sfb-chip${on?.id === p.id ? " on" : ""}`} aria-pressed={on?.id === p.id} onClick={() => onApply(p.f)}>
            {p.name}
          </button>
        ),
      )}
      {naming ? (
        <form className="sfb-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <input
            ref={inputRef}
            className="sfb-in"
            value={name}
            maxLength={MAX_NAME}
            placeholder="Biotech buys"
            aria-label="Name for these filters"
            onChange={(e) => { setName(e.target.value); setErr(null); }}
            onKeyDown={(e) => { if (e.key === "Escape") { setNaming(false); setErr(null); } }}
          />
          <button type="submit" className="sfb-go">Save</button>
          <button type="button" className="sfb-x" onClick={() => { setNaming(false); setErr(null); }}>Cancel</button>
        </form>
      ) : (
        !editing && canSave && !on && (
          <button type="button" className="sfb-chip sfb-add" onClick={() => (signedIn ? setNaming(true) : onSignIn())}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            Save filters
          </button>
        )
      )}
      {presets.length > 0 && !naming && (
        <button type="button" className="sfb-edit" onClick={() => setEditing((v) => !v)}>{editing ? "Done" : "Edit"}</button>
      )}
      {err && <span className="sfb-err" role="alert">{ERR[err]}</span>}
    </div>
  );
}
