"use client";

import { useRef, useState } from "react";

const TICKS = [10, 20, 30, 40, 50, 60, 70, 80, 90];

const toNumber = (text: string) =>
  Number.parseFloat(text.replace(/−/g, "-").replace(/[^\d.-]/g, ""));

/**
 * Works out how the displayed number relates to the stored value, assuming
 * `format` is a straight line (percentages, pixels, degrees). Returns null
 * when it isn't, such as clock times, so those values stay read-only.
 */
function displayMapping(
  min: number,
  max: number,
  format: (v: number) => string,
) {
  const lo = format(min);
  const hi = format(max);
  if (lo.includes(":") || hi.includes(":")) return null;
  const a = (toNumber(hi) - toNumber(lo)) / (max - min);
  const b = toNumber(lo) - a * min;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === 0) return null;
  const mid = (min + max) / 2;
  const expected = a * mid + b;
  const tolerance = Math.max(1, Math.abs(a * (max - min)) * 0.02);
  if (Math.abs(toNumber(format(mid)) - expected) > tolerance) return null;
  return {
    toValue: (n: number) => (n - b) / a,
    toDisplay: (v: number) => a * v + b,
  };
}

/**
 * A setting row: drag (or click) anywhere on the left to scrub, and click the
 * number on the right to type an exact value. Tick marks fade in while you
 * hover or drag. The real <input type="range"> sits on top (invisible), so
 * keyboard and screen reader support come from the browser.
 */
export function ValueSlider({
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** Double-click resets to this. */
  defaultValue: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const cancelled = useRef(false);
  const mapping = displayMapping(min, max, format);

  const pct = (v: number) => ((v - min) / (max - min)) * 100;
  // Fill grows from zero when the range crosses it (offsets), otherwise from the left.
  const origin = min < 0 && max > 0 ? pct(0) : 0;
  const at = pct(value);
  const left = Math.min(origin, at);
  const width = Math.abs(at - origin);

  const commit = (text: string) => {
    setEditing(null);
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const n = toNumber(text);
    if (!mapping || !Number.isFinite(n)) return;
    const raw = Math.min(max, Math.max(min, mapping.toValue(n)));
    const snapped = Math.round((raw - min) / step) * step + min;
    // Trim float noise like 0.30000000000000004.
    onChange(Number(Math.min(max, snapped).toFixed(6)));
  };

  const startEditing = () => {
    if (!mapping) return;
    const shown = mapping.toDisplay(value);
    setEditing(String(Math.round(shown * 100) / 100));
  };

  return (
    <div className="mf-row group relative flex h-9 overflow-hidden rounded-[var(--radius-control)] select-none has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent">
      <label
        className="relative block min-w-0 flex-1"
        onDoubleClick={() => onChange(defaultValue)}
      >
        <span
          aria-hidden
          className="mf-slider-fill absolute inset-y-0"
          style={{ left: `${left}%`, width: `${width}%` }}
        />
        {TICKS.map((t) => (
          <span
            key={t}
            aria-hidden
            className="mf-slider-tick absolute top-1/2 h-2 w-px -translate-y-1/2 rounded-full"
            style={{ left: `${t}%` }}
          />
        ))}
        <span
          aria-hidden
          className="mf-slider-handle absolute top-1/2 h-4 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ left: `${Math.min(98, Math.max(2, at))}%` }}
        />
        <span className="mf-caps absolute inset-y-0 left-3 flex items-center text-muted transition-colors duration-150 group-hover:text-ink group-has-[:focus-visible]:text-ink">
          {label}
        </span>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={label}
          aria-valuetext={format(value)}
          onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
          className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
        />
      </label>

      {/* The number: a separate cell, split off by a short divider. */}
      <div className="relative flex w-[60px] shrink-0 items-center justify-end pr-3 before:absolute before:top-1/4 before:bottom-1/4 before:left-0 before:w-px before:bg-[var(--mf-row-divider)]">
        {editing !== null ? (
          <input
            autoFocus
            type="text"
            inputMode="decimal"
            aria-label={`${label} value`}
            value={editing}
            onChange={(e) => setEditing(e.currentTarget.value)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => commit(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                cancelled.current = true;
                e.currentTarget.blur();
              }
            }}
            className="w-full min-w-0 bg-transparent text-right font-mono text-[11px] text-ink tabular-nums outline-none"
          />
        ) : mapping ? (
          <button
            type="button"
            title="Click to type a value"
            onClick={startEditing}
            className="h-full w-full cursor-text text-right font-mono text-[11px] text-ink tabular-nums underline decoration-transparent decoration-dotted underline-offset-[3px] transition-colors hover:decoration-current"
          >
            {format(value)}
            {/* Spoken name starts with the visible number, then says what it does. */}
            <span className="sr-only">, type a value for {label}</span>
          </button>
        ) : (
          <span className="font-mono text-[11px] text-ink tabular-nums">
            {format(value)}
          </span>
        )}
      </div>
    </div>
  );
}
