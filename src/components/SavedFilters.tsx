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

const X = (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
);

// Saved filters as one dropdown beside a "Save filters" button, so the row stays the same size
// however many there are. The menu applies one on tap; each row has its own remove button.
export default function SavedFilters({ presets, current, signedIn, canSave, onApply, onChange, onSignIn }: Props) {
  const [menu, setMenu] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [err, setErr] = useState<keyof typeof ERR | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const on = activePreset(presets, current);

  useEffect(() => { if (naming) inputRef.current?.focus(); }, [naming]);
  useEffect(() => { if (!presets.length) setMenu(false); }, [presets.length]);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setMenu(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [menu]);

  if (!presets.length && !canSave) return null;

  const save = () => {
    const r = addPreset(presets, name, current, `p${Date.now().toString(36)}`);
    if (r.err) return setErr(r.err);
    onChange(r.list);
    setNaming(false);
    setName("");
    setErr(null);
  };
  const cancel = () => { setNaming(false); setErr(null); };

  return (
    <div ref={rootRef} className={`sfb${naming || err ? " sfb-naming" : ""}`} role="group" aria-label="Saved filters">
      {presets.length > 0 && (
        <div className="sfb-ddwrap">
          <button type="button" className={`sfb-dd${on ? " on" : ""}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" /></svg>
            <span className="sfb-ddl">{on ? on.name : "Saved filters"}</span>
            {!on && <span className="sfb-n">{presets.length}</span>}
            <svg className="sfb-car" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          {menu && (
            <div className="sfb-menu" role="menu" aria-label="Saved filters">
              {presets.map((p) => (
                <div key={p.id} className={`sfb-row${on?.id === p.id ? " on" : ""}`}>
                  <button type="button" role="menuitemradio" aria-checked={on?.id === p.id} className="sfb-pick" title={p.name}
                          onClick={() => { onApply(p.f); setMenu(false); }}>
                    <span className="sfb-chk" aria-hidden="true">{on?.id === p.id ? "✓" : ""}</span>
                    <span className="sfb-nm">{p.name}</span>
                  </button>
                  <button type="button" className="sfb-rm" aria-label={`Remove ${p.name}`} onClick={() => onChange(removePreset(presets, p.id))}>{X}</button>
                </div>
              ))}
            </div>
          )}
        </div>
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
            onKeyDown={(e) => { if (e.key === "Escape") cancel(); }}
          />
          <button type="submit" className="sfb-go">Save</button>
          <button type="button" className="sfb-x" onClick={cancel}>Cancel</button>
        </form>
      ) : (
        canSave && !on && (
          <button type="button" className="sfb-chip sfb-add" onClick={() => (signedIn ? setNaming(true) : onSignIn())}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            Save filters
          </button>
        )
      )}
      {err && <span className="sfb-err" role="alert">{ERR[err]}</span>}
    </div>
  );
}
