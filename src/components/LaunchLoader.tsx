"use client";

import { useEffect, useState } from "react";

/**
 * Opening screen shown when the editor is first opened or refreshed: an
 * artboard with rulers, grid lines that draw themselves in, and three phone
 * outlines that sketch and fill while a rolling counter in the bottom tab
 * runs to 100%. It is purely decorative (aria-hidden, no pointer events),
 * so it never blocks the editor underneath.
 */

/** Shortest time the intro plays, so it reads as motion rather than a flash. */
const MIN_MS = 2100;
const REDUCED_MS = 450;
/** Give up waiting for the editor after this long and finish anyway. */
const MAX_WAIT_MS = 5000;
/** Where the counter waits until the editor reports it's ready. */
const HOLD_AT = 0.92;
/** Once the editor is ready, the last few percent take this long. */
const FINISH_MS = 450;
/** Pause on "100%" before the hand-off starts. */
const LAND_MS = 240;
/** The hand-off: contents clear, the board grows to fill the screen and
    becomes the workspace, then fades as the editor's panels ease in. */
const EXIT_MS = 1250;
/** When the panels start easing in, measured from the start of the exit. */
const REVEAL_AT_MS = 700;

// Played once per page load: coming back to the editor from another page
// doesn't replay it.
let played = false;

type Phase = "loading" | "done" | "gone";

const V_LINES = [8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 96];
const H_LINES = [14, 28, 42, 56, 70, 84];
const RULER_TOP = Array.from({ length: 11 }, (_, i) => i);
const RULER_LEFT = Array.from({ length: 7 }, (_, i) => i);

/** A gentle ease, so the counter climbs steadily alongside the drawing. */
const ease = (t: number) => 1 - Math.pow(1 - t, 1.7);

function RollingDigit({ digit, hidden }: { digit: number; hidden: boolean }) {
  return (
    <span className="mf-roll" data-hidden={hidden || undefined}>
      <span
        className="mf-roll-strip"
        style={{ transform: `translateY(${-digit}em)` }}
      >
        {Array.from({ length: 10 }, (_, d) => (
          <span key={d}>{d}</span>
        ))}
      </span>
    </span>
  );
}

function Counter({ value }: { value: number }) {
  const hundreds = Math.floor(value / 100);
  const tens = Math.floor(value / 10) % 10;
  const ones = value % 10;
  return (
    <span className="inline-flex items-baseline tabular-nums">
      <RollingDigit digit={hundreds} hidden={value < 100} />
      <RollingDigit digit={tens} hidden={value < 10} />
      <RollingDigit digit={ones} hidden={false} />
      <span>%</span>
    </span>
  );
}

/** Three fanned phone outlines that draw themselves, then fill. */
function FormingDevices() {
  const phones = [
    { cx: 112, cy: 146, rotate: -13, scale: 0.88, delay: 0.55 },
    { cx: 248, cy: 146, rotate: 13, scale: 0.88, delay: 0.7 },
    { cx: 180, cy: 132, rotate: 0, scale: 1, delay: 0.4 },
  ];
  const w = 96;
  const h = 196;
  return (
    <svg viewBox="0 0 360 280" className="mf-loader-devices" aria-hidden>
      <defs>
        <linearGradient id="mf-loader-screen" x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.2" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.04" />
        </linearGradient>
        <radialGradient id="mf-loader-shadow">
          <stop offset="0" stopColor="#000" stopOpacity="0.45" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse
        className="mf-loader-fill"
        style={{ animationDelay: "1.1s" }}
        cx="180"
        cy="258"
        rx="150"
        ry="14"
        fill="url(#mf-loader-shadow)"
      />
      {phones.map((p, i) => (
        <g
          key={i}
          transform={`translate(${p.cx} ${p.cy}) rotate(${p.rotate}) scale(${p.scale})`}
        >
          <g
            className="mf-loader-phone"
            style={{ animationDelay: `${p.delay}s` }}
          >
            {/* Solid body underneath so the middle phone hides the others. */}
            <rect
              x={-w / 2}
              y={-h / 2}
              width={w}
              height={h}
              rx="17"
              className="mf-loader-body mf-loader-fill"
              style={{ animationDelay: `${p.delay + 0.45}s` }}
            />
            <rect
              x={-w / 2 + 5}
              y={-h / 2 + 5}
              width={w - 10}
              height={h - 10}
              rx="13"
              fill="url(#mf-loader-screen)"
              className="mf-loader-fill"
              style={{ animationDelay: `${p.delay + 0.55}s` }}
            />
            <rect
              x={-w / 2}
              y={-h / 2}
              width={w}
              height={h}
              rx="17"
              pathLength={1}
              className="mf-loader-stroke"
              style={{ animationDelay: `${p.delay}s` }}
            />
            <rect
              x={-13}
              y={-h / 2 + 11}
              width="26"
              height="7"
              rx="3.5"
              className="mf-loader-island mf-loader-fill"
              style={{ animationDelay: `${p.delay + 0.6}s` }}
            />
          </g>
        </g>
      ))}
    </svg>
  );
}

export function LaunchLoader() {
  const [phase, setPhase] = useState<Phase>(() =>
    played ? "gone" : "loading",
  );
  const [percent, setPercent] = useState(0);

  useEffect(() => {
    if (phase !== "loading") return;
    played = true;

    // Automated browsers (tests, the asset script) skip the intro unless
    // they ask for it with ?intro.
    const skip = navigator.webdriver && !location.search.includes("intro");
    const root = document.documentElement;
    // Holds the editor's panels slightly offset and transparent until the
    // loader hands over, so they can ease into place.
    if (!skip) root.dataset.intro = "playing";

    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduced ? REDUCED_MS : MIN_MS;
    const start = performance.now();
    let readyAt = 0;
    let frame = 0;
    const timers: number[] = [];
    const later = (fn: () => void, ms: number) =>
      timers.push(window.setTimeout(fn, ms));

    const handOff = () => {
      setPhase("done");
      later(() => (root.dataset.intro = "reveal"), reduced ? 0 : REVEAL_AT_MS);
      later(() => setPhase("gone"), reduced ? 150 : EXIT_MS);
      // Drop the attribute once the panels' own transitions have finished.
      later(() => delete root.dataset.intro, reduced ? 200 : EXIT_MS + 500);
    };

    const tick = (now: number) => {
      if (skip) {
        setPhase("gone");
        return;
      }
      const elapsed = now - start;
      if (
        !readyAt &&
        (document.querySelector('[data-ready="true"]') || elapsed > MAX_WAIT_MS)
      ) {
        readyAt = now;
      }
      // The counter follows the clock, but waits at HOLD_AT until the editor
      // is ready, then glides the rest of the way instead of jumping.
      const cap = readyAt
        ? HOLD_AT + (1 - HOLD_AT) * Math.min(1, (now - readyAt) / FINISH_MS)
        : HOLD_AT;
      const progress = Math.min(ease(Math.min(1, elapsed / duration)), cap);
      setPercent(Math.floor(progress * 100));
      if (progress >= 1) {
        later(handOff, reduced ? 0 : LAND_MS);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      delete root.dataset.intro;
    };
    // Runs once for the loading phase only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (phase === "gone") return null;

  return (
    <div
      aria-hidden
      data-testid="launch-loader"
      data-phase={phase}
      className="mf-loader"
    >
      <div className="mf-loader-board">
        <div className="mf-loader-inner">
          {/* Rulers along the top and left edges. */}
          <div className="mf-loader-ruler mf-loader-ruler-top">
            {RULER_TOP.map((i) => (
              <span key={i} style={{ left: `${i * 10}%` }}>
                {i * 100}
              </span>
            ))}
          </div>
          <div className="mf-loader-ruler mf-loader-ruler-left">
            {RULER_LEFT.map((i) => (
              <span key={i} style={{ top: `${i * 14}%` }}>
                {i * 100}
              </span>
            ))}
          </div>

          {/* Grid lines that draw in, alternating direction. */}
          <div className="mf-loader-grid">
            {V_LINES.map((x, i) => (
              <span
                key={`v${x}`}
                className="mf-loader-vline"
                data-from={i % 2 ? "bottom" : "top"}
                style={{ left: `${x}%`, animationDelay: `${i * 0.045}s` }}
              />
            ))}
            {H_LINES.map((y, i) => (
              <span
                key={`h${y}`}
                className="mf-loader-hline"
                data-from={i % 2 ? "right" : "left"}
                style={{ top: `${y}%`, animationDelay: `${0.12 + i * 0.06}s` }}
              />
            ))}
          </div>

          <div className="mf-loader-stage">
            <FormingDevices />
          </div>

          {/* The tab cut into the bottom edge, with the rolling counter. */}
          <div className="mf-loader-tab">
            <span className="mf-loader-tab-label">
              {phase === "done" ? "ready" : "loading"}
            </span>
            <Counter value={percent} />
          </div>
        </div>
      </div>
    </div>
  );
}
