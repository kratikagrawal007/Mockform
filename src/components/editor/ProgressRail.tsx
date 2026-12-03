const STEPS = ["Add a screenshot", "Pick a device", "Export"] as const;

/**
 * Quiet top-of-stage guide for the three-step flow: plain text with a small
 * status dot per step, no chrome. It fades away once every step is done.
 */
export function ProgressRail({ current = 0 }: { current?: number }) {
  const finished = current >= STEPS.length;
  return (
    <ol
      aria-label="Getting started"
      aria-hidden={finished || undefined}
      className={`flex h-6 items-center gap-3 text-label transition-opacity duration-500 select-none ${
        finished ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      {STEPS.map((step, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={step}
            className="flex items-center gap-3"
            aria-current={active ? "step" : undefined}
          >
            {i > 0 && (
              <span aria-hidden className="h-px w-4 bg-border-strong" />
            )}
            <span
              className={`flex items-center gap-1.5 transition-colors duration-200 ${
                active ? "text-ink" : done ? "text-muted" : "text-faint"
              }`}
            >
              <span
                aria-hidden
                className={`block size-1.5 rounded-full transition-all duration-200 ${
                  active
                    ? "bg-accent shadow-[0_0_0_3px_var(--mf-accent-soft)]"
                    : done
                      ? "bg-muted"
                      : "ring-1 ring-border-strong"
                }`}
              />
              {done && <span className="sr-only">Done: </span>}
              {step}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
