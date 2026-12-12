import './canvas-tools.css';

interface Tool<T extends string> {
  id: T;
  label: string;
  hint: string;
  key: string;
}

/** Keep the compact picker in sync with the dock, shortcut sheet and command palette. */
export function CanvasTool<T extends string>({ tools, value, onChange }: {
  tools: readonly Tool<T>[];
  value: T;
  onChange: (tool: T) => void;
}) {
  const active = tools.find(item => item.id === value);
  return (
    <select className="canvas-tool" aria-label="Canvas tool" title={active?.hint}
      value={value} onChange={event => {
        const next = tools.find(item => item.id === event.target.value);
        if (!next) return;
        event.currentTarget.blur();
        onChange(next.id);
      }}>
      {tools.map(item => <option key={item.id} value={item.id}>{item.label} · {item.key}</option>)}
    </select>
  );
}

export function BrushSize({ radius, max, onStep, diameter = false }: {
  radius: number;
  max: number;
  onStep: (step: number) => void;
  diameter?: boolean;
}) {
  const size = diameter ? radius * 2 + 1 : radius;
  const unit = diameter ? 'diameter' : 'radius';
  return (
    <div className="canvas-brush" role="group" aria-label={`Brush ${unit}`} title={`Brush ${unit} in blocks · [ and ]`}>
      <button type="button" disabled={radius <= 0} onClick={() => onStep(-1)} aria-label="Decrease brush size">−</button>
      <span>{diameter ? `${size}×${size}` : `R ${size}`}</span>
      <button type="button" disabled={radius >= max} onClick={() => onStep(1)} aria-label="Increase brush size">+</button>
    </div>
  );
}
