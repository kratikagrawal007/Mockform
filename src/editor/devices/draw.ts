import { coverRect } from "@/editor/render/geometry";
import type { Crop, Rect } from "@/editor/scene/types";
import type { DeviceColor, DeviceGeometry, DeviceSpec, Radii } from "./catalog";
import { luminance, parseHex, rgba, shade } from "./material";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface ScreenImage {
  source: CanvasImageSource;
  width: number;
  height: number;
}

const GLASS_TOP = "#141417";
const GLASS_BOTTOM = "#050506";
const EMPTY_SCREEN_TOP = "#15131f";
const EMPTY_SCREEN_BOTTOM = "#26203d";

/* ---------- Path helpers ---------- */

function rr(ctx: Ctx, r: Rect, radius: Radii) {
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.width, r.height, radius);
}

function fillRR(
  ctx: Ctx,
  r: Rect,
  radius: Radii,
  fill: string | CanvasGradient,
) {
  rr(ctx, r, radius);
  ctx.fillStyle = fill;
  ctx.fill();
}

function strokeRR(
  ctx: Ctx,
  r: Rect,
  radius: Radii,
  stroke: string | CanvasGradient,
  width: number,
) {
  rr(ctx, r, radius);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.stroke();
}

function inset(r: Rect, by: number): Rect {
  return {
    x: r.x + by,
    y: r.y + by,
    width: r.width - by * 2,
    height: r.height - by * 2,
  };
}

function shrink(radius: Radii, by: number): Radii {
  return typeof radius === "number"
    ? Math.max(0, radius - by)
    : (radius.map((v) => Math.max(0, v - by)) as [
        number,
        number,
        number,
        number,
      ]);
}

function grow(radius: Radii, by: number): Radii {
  return shrink(radius, -by);
}

function dot(
  ctx: Ctx,
  x: number,
  y: number,
  r: number,
  fill: string | CanvasGradient,
) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function vertical(ctx: Ctx, r: Rect, stops: [number, string][]) {
  const g = ctx.createLinearGradient(0, r.y, 0, r.y + r.height);
  for (const [at, c] of stops) g.addColorStop(at, c);
  return g;
}

function horizontal(ctx: Ctx, r: Rect, stops: [number, string][]) {
  const g = ctx.createLinearGradient(r.x, 0, r.x + r.width, 0);
  for (const [at, c] of stops) g.addColorStop(at, c);
  return g;
}

/* ---------- Materials ---------- */

/** Direction the light comes from: above and to the left, like a softbox. */
function lightAcross(ctx: Ctx, r: Rect, stops: [number, string][]) {
  const g = ctx.createLinearGradient(r.x, r.y, r.x + r.width, r.y + r.height);
  for (const [at, c] of stops) g.addColorStop(at, c);
  return g;
}

/* Fine brushed grain, generated once per canvas from a fixed seed so every
   render (editor and export) is identical. Streaks run along one axis. */
const grainCache = new WeakMap<object, CanvasPattern | null>();
function grain(ctx: Ctx): CanvasPattern | null {
  if (grainCache.has(ctx)) return grainCache.get(ctx) ?? null;
  const size = 96;
  let tile: OffscreenCanvas | HTMLCanvasElement | null = null;
  if (typeof OffscreenCanvas !== "undefined")
    tile = new OffscreenCanvas(size, size);
  else if (typeof document !== "undefined") {
    tile = document.createElement("canvas");
    tile.width = size;
    tile.height = size;
  }
  const tctx = tile?.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null
    | undefined;
  if (!tile || !tctx) {
    grainCache.set(ctx, null);
    return null;
  }
  const img = tctx.createImageData(size, size);
  let seed = 9301;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let y = 0; y < size; y++) {
    const row = rand(); // each row shares a tone: that's what reads as brushing
    for (let x = 0; x < size; x++) {
      const v = Math.round((row * 0.7 + rand() * 0.3) * 255);
      const i = (y * size + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  tctx.putImageData(img, 0, 0);
  const pattern = ctx.createPattern(tile, "repeat");
  grainCache.set(ctx, pattern);
  return pattern;
}

function withGrain(
  ctx: Ctx,
  path: () => void,
  alpha: number,
  vertical = false,
) {
  const pattern = grain(ctx);
  if (!pattern) return;
  ctx.save();
  path();
  ctx.clip();
  if (vertical && "setTransform" in pattern) {
    // Rotate the streaks to run up and down (the long sides of a phone).
    pattern.setTransform(new DOMMatrix().rotate(90));
  }
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "overlay";
  ctx.fillStyle = pattern;
  ctx.fillRect(-1e4, -1e4, 2e4, 2e4);
  ctx.restore();
  if (vertical && "setTransform" in pattern)
    pattern.setTransform(new DOMMatrix());
}

/**
 * How a rounded metal edge catches light from the front, from the outer
 * silhouette (0) to where it tucks under the glass (1). Positive values lean
 * towards the polished highlight colour, negative towards shadow.
 */
const EDGE_PROFILE: [number, number][] = [
  [0, -0.62],
  [0.07, -0.34],
  [0.17, 0.2],
  [0.27, 0.62],
  [0.36, 0.42],
  [0.5, 0.08],
  [0.66, 0.16],
  [0.8, -0.04],
  [0.92, -0.32],
  [1, -0.55],
];

function profileAt(t: number) {
  for (let i = 1; i < EDGE_PROFILE.length; i++) {
    const [t1, v1] = EDGE_PROFILE[i];
    const [t0, v0] = EDGE_PROFILE[i - 1];
    if (t <= t1) return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return EDGE_PROFILE[EDGE_PROFILE.length - 1][1];
}

/** Blends two hex colours; `t` = 0 gives `a`, 1 gives `b`. */
function mix(a: string, b: string, t: number) {
  const pa = parseHex(a);
  const pb = parseHex(b);
  if (!pa || !pb) return a;
  const c = pa.map((v, i) => Math.round(v + (pb[i] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/**
 * A metal frame seen from the front. The visible band (`ring` wide) is a
 * rounded edge, shaded by sweeping EDGE_PROFILE across it in fine steps so
 * the light rolls smoothly over the curve. Then the whole band is lit from
 * the top-left (brighter there, dimmer bottom-right) and given a faint
 * brushed grain.
 */
function metalShell(
  ctx: Ctx,
  r: Rect,
  radius: Radii,
  color: DeviceColor,
  ring = 8,
) {
  const bright = luminance(color.body) > 0.62;

  // Whole body first (visible wherever no glass covers it, e.g. a chin).
  fillRR(
    ctx,
    r,
    radius,
    lightAcross(ctx, r, [
      [0, shade(color.body, bright ? 0.1 : 0.18)],
      [0.45, color.body],
      [1, shade(color.body, bright ? -0.14 : -0.28)],
    ]),
  );

  // The rounded edge, as many thin overlapping rings.
  const highlight = shade(color.edge, bright ? 0.35 : 0.25);
  const steps = Math.max(12, Math.round(ring * 2.5));
  const step = ring / steps;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) / steps;
    const v = profileAt(t);
    const c =
      v >= 0
        ? mix(
            color.body,
            v > 0.4 ? highlight : color.edge,
            Math.min(1, v / 0.4),
          )
        : shade(color.body, v * (bright ? 0.75 : 1));
    strokeRR(ctx, inset(r, t * ring), shrink(radius, t * ring), c, step * 1.4);
  }

  // Directional light over the band only.
  const band = () => {
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.width, r.height, radius);
    const inner = inset(r, ring);
    ctx.roundRect(
      inner.x,
      inner.y,
      inner.width,
      inner.height,
      shrink(radius, ring),
    );
  };
  ctx.save();
  band();
  ctx.clip("evenodd");
  ctx.fillStyle = lightAcross(ctx, r, [
    [0, "rgba(255,255,255,0.2)"],
    [0.3, "rgba(255,255,255,0.05)"],
    [0.55, "rgba(0,0,0,0)"],
    [0.8, "rgba(0,0,0,0.16)"],
    [1, "rgba(0,0,0,0.08)"],
  ]);
  ctx.fillRect(r.x, r.y, r.width, r.height);
  ctx.restore();
  withGrain(ctx, () => rr(ctx, r, radius), bright ? 0.05 : 0.06);
}

/**
 * Black front glass. Its edge is a polished chamfer that catches a thin line
 * of light along the top-left, and the glass itself lifts very slightly
 * where the light hits it.
 */
function frontGlass(ctx: Ctx, r: Rect, radius: Radii, fill?: string) {
  fillRR(
    ctx,
    r,
    radius,
    fill ??
      lightAcross(ctx, r, [
        [0, "#1a1a1e"],
        [0.35, GLASS_TOP],
        [1, GLASS_BOTTOM],
      ]),
  );
  // Seam between frame and glass.
  strokeRR(ctx, r, radius, "rgba(0,0,0,0.75)", 1.2);
  // Chamfer highlight.
  strokeRR(
    ctx,
    inset(r, 1.3),
    shrink(radius, 1.3),
    lightAcross(ctx, r, [
      [0, "rgba(255,255,255,0.3)"],
      [0.3, "rgba(255,255,255,0.1)"],
      [0.6, "rgba(255,255,255,0.03)"],
      [1, "rgba(255,255,255,0.1)"],
    ]),
    0.9,
  );
}

/**
 * A side button: a rounded bar standing proud of the frame, shaded as a
 * cylinder (lit on the outside face), with end caps and a contact shadow.
 */
function button(ctx: Ctx, r: Rect, color: DeviceColor, side: "left" | "right") {
  const outer = side === "left" ? 0 : 1;
  const rad = Math.min(r.width, 3);
  // Contact shadow on the frame just under the button.
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  fillRR(ctx, r, rad, shade(color.body, -0.3));
  ctx.restore();
  fillRR(
    ctx,
    r,
    rad,
    horizontal(ctx, r, [
      [outer, shade(color.body, -0.4)],
      [Math.abs(outer - 0.3), shade(color.edge, 0.25)],
      [0.6, color.body],
      [1 - outer, shade(color.body, -0.25)],
    ]),
  );
  fillRR(
    ctx,
    r,
    rad,
    vertical(ctx, r, [
      [0, "rgba(255,255,255,0.4)"],
      [0.06, "rgba(255,255,255,0.05)"],
      [0.94, "rgba(0,0,0,0.05)"],
      [1, "rgba(0,0,0,0.4)"],
    ]),
  );
}

/**
 * A camera lens: a dark barrel ring, then coated glass with a blue-violet
 * tint deep inside, a curved reflection and a pin-point highlight.
 */
function lens(ctx: Ctx, x: number, y: number, r: number) {
  dot(ctx, x, y, r * 1.18, "#0b0b0d");
  const ring = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
  ring.addColorStop(0, "rgba(255,255,255,0.18)");
  ring.addColorStop(1, "rgba(255,255,255,0.02)");
  ctx.beginPath();
  ctx.arc(x, y, r * 1.08, 0, Math.PI * 2);
  ctx.strokeStyle = ring;
  ctx.lineWidth = Math.max(0.4, r * 0.12);
  ctx.stroke();
  const g = ctx.createRadialGradient(x, y, r * 0.05, x, y, r);
  g.addColorStop(0, "#26304f");
  g.addColorStop(0.35, "#141a2e");
  g.addColorStop(0.75, "#07090f");
  g.addColorStop(1, "#020203");
  dot(ctx, x, y, r, g);
  // Coating sheen: a faint violet arc low on the right.
  ctx.beginPath();
  ctx.arc(x, y, r * 0.62, Math.PI * 0.05, Math.PI * 0.65);
  ctx.strokeStyle = "rgba(140,120,255,0.35)";
  ctx.lineWidth = Math.max(0.3, r * 0.14);
  ctx.stroke();
  dot(ctx, x - r * 0.34, y - r * 0.36, r * 0.2, "rgba(210,225,255,0.75)");
  dot(ctx, x + r * 0.28, y + r * 0.3, r * 0.08, "rgba(210,225,255,0.3)");
}

/* ---------- Screen ---------- */

function drawScreen(
  ctx: Ctx,
  screen: Rect,
  radius: Radii,
  image: ScreenImage | null,
  crop: Crop | undefined,
  glare: boolean,
  bezelShadow = true,
) {
  ctx.save();
  rr(ctx, screen, radius);
  ctx.clip();

  if (image) {
    const d = coverRect(image, screen, crop);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image.source, d.x, d.y, d.width, d.height);
  } else {
    ctx.fillStyle = vertical(ctx, screen, [
      [0, EMPTY_SCREEN_TOP],
      [1, EMPTY_SCREEN_BOTTOM],
    ]);
    ctx.fillRect(screen.x, screen.y, screen.width, screen.height);
  }

  if (bezelShadow) {
    // A whisper of inner shadow where the bezel meets the display.
    const pad = 40;
    ctx.beginPath();
    ctx.rect(
      screen.x - pad,
      screen.y - pad,
      screen.width + pad * 2,
      screen.height + pad * 2,
    );
    ctx.roundRect(screen.x, screen.y, screen.width, screen.height, radius);
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = Math.max(2, Math.min(screen.width, screen.height) * 0.012);
    ctx.fillStyle = "#000";
    ctx.fill("evenodd");
    ctx.shadowColor = "transparent";
  }

  if (glare) {
    // Reflections on the cover glass, as if a softbox sits above-left:
    // a broad falloff from that corner, then one faint diagonal band (the
    // window's edge) crossing the upper half. Kept subtle so it never
    // washes out the screenshot.
    const long = Math.max(screen.width, screen.height);
    const g = ctx.createLinearGradient(
      screen.x,
      screen.y,
      screen.x + long * 0.6,
      screen.y + long * 0.8,
    );
    g.addColorStop(0, "rgba(255,255,255,0.12)");
    g.addColorStop(0.3, "rgba(255,255,255,0.04)");
    g.addColorStop(0.65, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(screen.x, screen.y, screen.width, screen.height);

    const band = ctx.createLinearGradient(
      screen.x,
      screen.y + screen.height * 0.05,
      screen.x + screen.width,
      screen.y + screen.height * 0.45,
    );
    band.addColorStop(0, "rgba(255,255,255,0)");
    band.addColorStop(0.42, "rgba(255,255,255,0)");
    band.addColorStop(0.5, "rgba(255,255,255,0.055)");
    band.addColorStop(0.62, "rgba(255,255,255,0.02)");
    band.addColorStop(0.7, "rgba(255,255,255,0)");
    ctx.fillStyle = band;
    ctx.fillRect(screen.x, screen.y, screen.width, screen.height);

    // The glass edge catches a sliver of light along the top.
    const top = ctx.createLinearGradient(
      0,
      screen.y,
      0,
      screen.y + screen.height * 0.035,
    );
    top.addColorStop(0, "rgba(255,255,255,0.09)");
    top.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = top;
    ctx.fillRect(screen.x, screen.y, screen.width, screen.height * 0.035);
  }
  ctx.restore();
}

/* ---------- Silhouette (for the drop shadow) ---------- */

/** Traces the device's outer outline, so the shadow always matches the frame. */
export function traceSilhouette(
  ctx: Ctx,
  spec: DeviceSpec,
  geo: DeviceGeometry,
) {
  ctx.beginPath();
  const b = spec.body;
  switch (spec.style) {
    case "frameless":
      ctx.roundRect(0, 0, geo.width, geo.height, geo.screen.radius);
      return;
    case "laptop":
      ctx.roundRect(b.x, b.y, b.width, b.height, b.radius);
      if (spec.base)
        ctx.roundRect(
          spec.base.x,
          spec.base.y,
          spec.base.width,
          spec.base.height,
          [4, 4, 22, 22],
        );
      return;
    case "desktop":
      ctx.roundRect(b.x, b.y, b.width, b.height, b.radius);
      if (spec.stand) {
        const { neck, foot } = spec.stand;
        ctx.rect(neck.x, neck.y, neck.width, neck.height);
        ctx.roundRect(foot.x, foot.y, foot.width, foot.height, [4, 4, 10, 10]);
      }
      return;
    case "watch": {
      const bandW = b.width * 0.74;
      ctx.roundRect(
        b.x + (b.width - bandW) / 2,
        0,
        bandW,
        spec.height,
        bandW * 0.3,
      );
      ctx.roundRect(b.x, b.y, b.width, b.height, b.radius);
      return;
    }
    case "glass":
      ctx.roundRect(b.x, b.y, b.width, b.height, b.radius);
      return;
    default:
      ctx.roundRect(b.x, b.y, b.width, b.height, b.radius);
  }
}

/* ---------- Cameras ---------- */

function drawCamera(ctx: Ctx, spec: DeviceSpec, screen: Rect) {
  const w = screen.width;
  switch (spec.camera) {
    case "island": {
      const r = {
        x: screen.x + w * 0.345,
        y: screen.y + w * 0.027,
        width: w * 0.31,
        height: w * 0.09,
      };
      fillRR(ctx, r, r.height / 2, "#000");
      lens(
        ctx,
        r.x + r.width - r.height / 2,
        r.y + r.height / 2,
        r.height * 0.26,
      );
      break;
    }
    case "punch": {
      const cx = screen.x + w / 2;
      const cy = screen.y + w * 0.061;
      dot(ctx, cx, cy, w * 0.025, "#000");
      lens(ctx, cx, cy, w * 0.016);
      break;
    }
    case "notch": {
      const nw = w * 0.42;
      const nh = w * 0.078;
      const x = screen.x + (w - nw) / 2;
      fillRR(
        ctx,
        { x, y: screen.y - 1, width: nw, height: nh + 1 },
        [0, 0, nh * 0.6, nh * 0.6],
        "#000",
      );
      // Speaker grille and front camera inside the notch.
      fillRR(
        ctx,
        {
          x: x + nw * 0.36,
          y: screen.y + nh * 0.18,
          width: nw * 0.28,
          height: nh * 0.12,
        },
        nh,
        "#1c1c1f",
      );
      lens(ctx, x + nw * 0.76, screen.y + nh * 0.42, nh * 0.17);
      break;
    }
    case "dot": {
      const b = spec.body;
      const landscape =
        screen.width > screen.height && spec.style === "handheld";
      const cy = landscape ? b.y + b.height / 2 : (b.y + screen.y) / 2;
      const cx = landscape ? (b.x + screen.x) / 2 : b.x + b.width / 2;
      lens(
        ctx,
        cx,
        cy,
        Math.max(
          3,
          Math.min(6, (landscape ? screen.x - b.x : screen.y - b.y) * 0.18),
        ),
      );
      break;
    }
  }
}

/* ---------- Styles ---------- */

/**
 * The hinge of a closed foldable, seen from the front: a rounded spine along
 * the left edge, shaded as a cylinder, with the end caps marked near the top
 * and bottom.
 */
function hingeSpine(ctx: Ctx, b: Rect, radius: Radii, color: DeviceColor) {
  const w = 7;
  const spine = { x: b.x, y: b.y, width: w, height: b.height };
  ctx.save();
  // Follow the body's rounded corners.
  rr(ctx, b, radius);
  ctx.clip();
  ctx.fillStyle = horizontal(ctx, spine, [
    [0, shade(color.body, -0.5)],
    [0.35, shade(color.edge, 0.15)],
    [0.7, color.body],
    [1, shade(color.body, -0.35)],
  ]);
  ctx.fillRect(spine.x, spine.y, spine.width, spine.height);
  for (const fy of [0.07, 0.93]) {
    const y = b.y + b.height * fy;
    ctx.fillStyle = rgba(shade(color.body, -0.6), 0.7);
    ctx.fillRect(b.x, y, w, 1.6);
    ctx.fillStyle = "rgba(255,255,255,0.2)";
    ctx.fillRect(b.x, y + 1.6, w, 0.6);
  }
  ctx.restore();
}

/**
 * An open foldable: a soft crease runs down the middle of the inner screen
 * (a shallow dip that shades one side and catches light on the other), the
 * frame shows a hinge seam at the top and bottom, and the selfie camera
 * sits on the right half.
 */
function foldDetails(ctx: Ctx, spec: DeviceSpec, color: DeviceColor) {
  const s = spec.screen;
  const b = spec.body;
  const cx = s.x + s.width / 2;

  ctx.save();
  rr(ctx, s, s.radius);
  ctx.clip();
  const half = 13;
  const crease = { x: cx - half, y: s.y, width: half * 2, height: s.height };
  ctx.fillStyle = horizontal(ctx, crease, [
    [0, "rgba(0,0,0,0)"],
    [0.36, "rgba(0,0,0,0.035)"],
    [0.5, "rgba(0,0,0,0.065)"],
    [0.58, "rgba(255,255,255,0.05)"],
    [0.74, "rgba(255,255,255,0.015)"],
    [1, "rgba(0,0,0,0)"],
  ]);
  ctx.fillRect(crease.x, crease.y, crease.width, crease.height);
  ctx.restore();

  // Hinge seams where the two halves of the frame meet.
  for (const y of [b.y, b.y + b.height - 8]) {
    ctx.fillStyle = rgba(shade(color.body, -0.6), 0.8);
    ctx.fillRect(cx - 1, y, 2, 8);
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.fillRect(cx + 1, y, 0.7, 8);
  }

  // Selfie camera, centred over the right half near the top.
  const camX = s.x + s.width * 0.75;
  const camY = s.y + s.height * 0.045;
  dot(ctx, camX, camY, s.height * 0.018, "#000");
  lens(ctx, camX, camY, s.height * 0.011);
}

function drawHandheld(
  ctx: Ctx,
  spec: DeviceSpec,
  color: DeviceColor,
  screenFn: () => void,
) {
  const b = spec.body;
  for (const [side, start, length] of spec.buttons ?? []) {
    const x = side === "left" ? b.x - 4 : b.x + b.width - 1.5;
    button(
      ctx,
      { x, y: b.y + start * b.height, width: 5.5, height: length * b.height },
      color,
      side,
    );
  }
  metalShell(ctx, b, b.radius, color);
  if (spec.fold === "closed") hingeSpine(ctx, b, b.radius, color);

  const s = spec.screen;
  if (!color.face) {
    // Modern design: the glass covers almost the whole front.
    const ring = 8;
    frontGlass(ctx, inset(b, ring), shrink(b.radius, ring));
    // Antenna lines: thin breaks in the metal band, near each corner.
    if (spec.buttons?.length) {
      for (const fy of [0.11, 0.89]) {
        const y = b.y + b.height * fy;
        for (const x of [b.x, b.x + b.width - ring]) {
          ctx.fillStyle = rgba(shade(color.body, -0.45), 0.6);
          ctx.fillRect(x, y, ring, 2);
          ctx.fillStyle = "rgba(255,255,255,0.18)";
          ctx.fillRect(x, y + 2, ring, 0.6);
        }
      }
    }
  } else {
    // Classic design: a coloured front with a black glass panel around the screen.
    const face = inset(b, 3.5);
    fillRR(
      ctx,
      face,
      shrink(b.radius, 3.5),
      vertical(ctx, face, [
        [0, shade(color.face, 0.02)],
        [1, shade(color.face, -0.04)],
      ]),
    );
    strokeRR(ctx, face, shrink(b.radius, 3.5), "rgba(0,0,0,0.25)", 1);
    // The front is glass too: a soft top-left gloss over the colour.
    fillRR(
      ctx,
      face,
      shrink(b.radius, 3.5),
      lightAcross(ctx, face, [
        [0, "rgba(255,255,255,0.14)"],
        [0.4, "rgba(255,255,255,0.02)"],
        [1, "rgba(0,0,0,0.05)"],
      ]),
    );
    const ring = spec.ring ?? 5;
    frontGlass(
      ctx,
      {
        x: s.x - ring,
        y: s.y - ring,
        width: s.width + ring * 2,
        height: s.height + ring * 2,
      },
      grow(s.radius, ring),
    );
  }
  screenFn();
  drawCamera(ctx, spec, s);
  if (spec.fold === "open") foldDetails(ctx, spec, color);

  if (spec.homeButton && color.face) {
    const bottom = b.y + b.height - (s.y + s.height);
    const cx = b.x + b.width / 2;
    const cy = s.y + s.height + bottom / 2;
    const r = Math.min(bottom * 0.32, 34);
    const darkFace = luminance(color.face) < 0.3;
    // A shallow dish: darker at the top (in its own shadow), lighter below.
    dot(
      ctx,
      cx,
      cy,
      r,
      vertical(ctx, { x: cx - r, y: cy - r, width: r * 2, height: r * 2 }, [
        [0, darkFace ? "#050506" : shade(color.face, -0.1)],
        [1, darkFace ? "#18181b" : shade(color.face, 0.02)],
      ]),
    );
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = vertical(
      ctx,
      { x: cx - r, y: cy - r, width: r * 2, height: r * 2 },
      [
        [0, darkFace ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.12)"],
        [1, rgba(color.edge, 0.9)],
      ],
    );
    ctx.stroke();
    // Earpiece and front camera above the screen.
    const top = s.y - b.y;
    fillRR(
      ctx,
      { x: cx - 34, y: b.y + top / 2 - 4, width: 68, height: 8 },
      4,
      darkFace ? "#1d1d20" : "#bdbdc2",
    );
    lens(ctx, cx - 62, b.y + top / 2, 5);
  }
}

function drawLaptop(
  ctx: Ctx,
  spec: DeviceSpec,
  color: DeviceColor,
  screenFn: () => void,
) {
  const b = spec.body;
  metalShell(ctx, b, b.radius, color, 4);
  frontGlass(ctx, inset(b, 4), shrink(b.radius, 4));
  screenFn();
  drawCamera(ctx, spec, spec.screen);
  if (!spec.base) return;

  const base = spec.base;
  const bright = luminance(color.body) > 0.62;

  // Hinge: a dark gap running almost the full width under the lid, partly
  // hidden behind the base.
  const hinge = {
    x: b.x + 14,
    y: base.y - 3,
    width: b.width - 28,
    height: 6,
  };
  fillRR(
    ctx,
    hinge,
    [0, 0, 2, 2],
    vertical(ctx, hinge, [
      [0, "#050506"],
      [0.6, "#1b1b1f"],
      [1, "#0b0b0d"],
    ]),
  );

  // Base slab, seen almost edge-on: a thin lit top deck, then the front lip
  // curving away underneath into shadow. Ends are rounded.
  const radius: Radii = [3, 3, base.height * 0.7, base.height * 0.7];
  fillRR(ctx, base, radius, shade(color.body, bright ? -0.38 : -0.55));
  const face = inset(base, 0.7);
  fillRR(
    ctx,
    face,
    radius,
    vertical(ctx, face, [
      [0, shade(color.edge, 0.35)],
      [0.1, color.edge],
      [0.22, shade(color.edge, -0.04)],
      [0.26, color.body],
      [0.55, shade(color.body, -0.06)],
      [0.85, shade(color.body, -0.26)],
      [1, shade(color.body, -0.5)],
    ]),
  );
  withGrain(ctx, () => rr(ctx, face, radius), bright ? 0.06 : 0.09);
  // Light falls off towards both ends (the slab curves away).
  fillRR(
    ctx,
    face,
    radius,
    horizontal(ctx, face, [
      [0, "rgba(0,0,0,0.38)"],
      [0.04, "rgba(0,0,0,0.08)"],
      [0.3, "rgba(255,255,255,0.08)"],
      [0.5, "rgba(255,255,255,0.14)"],
      [0.7, "rgba(255,255,255,0.06)"],
      [0.96, "rgba(0,0,0,0.08)"],
      [1, "rgba(0,0,0,0.38)"],
    ]),
  );
  // Crisp specular line where the deck turns into the lip.
  ctx.fillStyle = horizontal(ctx, face, [
    [0.02, "rgba(255,255,255,0)"],
    [0.3, "rgba(255,255,255,0.55)"],
    [0.5, "rgba(255,255,255,0.75)"],
    [0.7, "rgba(255,255,255,0.5)"],
    [0.98, "rgba(255,255,255,0)"],
  ]);
  ctx.fillRect(face.x, face.y + face.height * 0.22, face.width, 0.9);
  // The lid shades the deck right below it.
  ctx.fillStyle = vertical(ctx, { x: 0, y: base.y, width: 0, height: 6 }, [
    [0, "rgba(0,0,0,0.5)"],
    [1, "rgba(0,0,0,0)"],
  ]);
  ctx.fillRect(b.x + 4, base.y, b.width - 8, 6);
  // Thumb scoop: a recess cut into the front, shaded inside.
  const notchW = base.width * 0.12;
  const notch = {
    x: base.x + (base.width - notchW) / 2,
    y: base.y + 0.7,
    width: notchW,
    height: base.height * 0.42,
  };
  fillRR(
    ctx,
    notch,
    [0, 0, notch.height, notch.height],
    vertical(ctx, notch, [
      [0, "rgba(0,0,0,0.42)"],
      [0.7, "rgba(0,0,0,0.12)"],
      [1, "rgba(255,255,255,0.12)"],
    ]),
  );
  // Rubber feet: just a soft dark hint under the front corners.
  for (const fx of [0.075, 0.925]) {
    const cx = base.x + base.width * fx;
    const foot = ctx.createRadialGradient(
      cx,
      base.y + base.height,
      0,
      cx,
      base.y + base.height,
      22,
    );
    foot.addColorStop(0, "rgba(0,0,0,0.55)");
    foot.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = foot;
    ctx.fillRect(cx - 22, base.y + base.height - 3, 44, 3);
  }
}

function drawDesktop(
  ctx: Ctx,
  spec: DeviceSpec,
  color: DeviceColor,
  screenFn: () => void,
) {
  const b = spec.body;
  if (spec.stand) {
    const { neck, foot } = spec.stand;
    // Brushed-metal neck, shaded like a curved surface, darker where it meets the display.
    ctx.fillStyle = horizontal(ctx, neck, [
      [0, shade(color.body, -0.3)],
      [0.18, color.body],
      [0.45, shade(color.edge, 0.1)],
      [0.7, color.body],
      [1, shade(color.body, -0.35)],
    ]);
    ctx.fillRect(neck.x, neck.y, neck.width, neck.height);
    ctx.fillStyle = vertical(ctx, neck, [
      [0, "rgba(0,0,0,0.45)"],
      [0.15, "rgba(0,0,0,0)"],
      [0.9, "rgba(0,0,0,0)"],
      [1, "rgba(0,0,0,0.25)"],
    ]);
    ctx.fillRect(neck.x, neck.y, neck.width, neck.height);
    // Satin finish, brushed along the length of the neck.
    withGrain(
      ctx,
      () => ctx.rect(neck.x, neck.y, neck.width, neck.height),
      0.05,
      true,
    );
    // The neck sits in a slot in the foot: a little shadow where they meet.
    ctx.fillStyle = vertical(
      ctx,
      { x: 0, y: foot.y - 6, width: 0, height: 6 },
      [
        [0, "rgba(0,0,0,0)"],
        [1, "rgba(0,0,0,0.35)"],
      ],
    );
    ctx.fillRect(neck.x, foot.y - 6, neck.width, 6);
    // Foot: a plate seen nearly edge-on. The top surface faces up into the
    // light, then a polished edge line, then the front face in shadow.
    const footR: Radii = [3, 3, foot.height * 0.6, foot.height * 0.6];
    fillRR(ctx, foot, footR, shade(color.body, -0.5));
    const top = inset(foot, 0.6);
    fillRR(
      ctx,
      top,
      footR,
      vertical(ctx, top, [
        [0, shade(color.edge, 0.3)],
        [0.35, color.edge],
        [0.42, shade(color.body, 0.05)],
        [1, shade(color.body, -0.4)],
      ]),
    );
    fillRR(
      ctx,
      top,
      footR,
      horizontal(ctx, top, [
        [0, "rgba(0,0,0,0.3)"],
        [0.1, "rgba(0,0,0,0)"],
        [0.5, "rgba(255,255,255,0.12)"],
        [0.9, "rgba(0,0,0,0)"],
        [1, "rgba(0,0,0,0.3)"],
      ]),
    );
  }
  metalShell(ctx, b, b.radius, color, 5);
  const s = spec.screen;
  if (spec.ring) {
    // Coloured chin below a black glass panel.
    const r = spec.ring;
    frontGlass(
      ctx,
      {
        x: s.x - r,
        y: s.y - r,
        width: s.width + r * 2,
        height: s.height + r * 2,
      },
      10,
    );
  } else {
    frontGlass(ctx, inset(b, 5), shrink(b.radius, 5));
  }
  screenFn();
  drawCamera(ctx, spec, s);
}

function drawWatch(
  ctx: Ctx,
  spec: DeviceSpec,
  color: DeviceColor,
  screenFn: () => void,
) {
  const b = spec.body;
  const bandW = b.width * 0.74;
  const band = {
    x: b.x + (b.width - bandW) / 2,
    y: 0,
    width: bandW,
    height: spec.height,
  };
  const bandColor = color.band ?? color.body;
  // Strap: rounded edges in shadow, a soft highlight down the middle.
  fillRR(ctx, band, bandW * 0.3, bandColor);
  fillRR(
    ctx,
    band,
    bandW * 0.3,
    horizontal(ctx, band, [
      [0, "rgba(0,0,0,0.35)"],
      [0.1, "rgba(0,0,0,0.05)"],
      [0.45, "rgba(255,255,255,0.08)"],
      [0.9, "rgba(0,0,0,0.05)"],
      [1, "rgba(0,0,0,0.35)"],
    ]),
  );
  // The case shades the strap where they meet.
  for (const [y0, y1] of [
    [b.y - 40, b.y + 10],
    [b.y + b.height - 10, b.y + b.height + 40],
  ]) {
    const up = y0 < b.y;
    ctx.fillStyle = vertical(ctx, { x: 0, y: y0, width: 0, height: y1 - y0 }, [
      [0, up ? "rgba(0,0,0,0)" : "rgba(0,0,0,0.4)"],
      [1, up ? "rgba(0,0,0,0.4)" : "rgba(0,0,0,0)"],
    ]);
    ctx.fillRect(band.x, y0, band.width, y1 - y0);
  }
  // Sport band detail, kept inside the strap's outline: a soft sheen line
  // down each moulded edge.
  ctx.save();
  rr(ctx, band, bandW * 0.3);
  ctx.clip();
  for (const fx of [0.06, 0.94]) {
    ctx.fillStyle = "rgba(255,255,255,0.07)";
    ctx.fillRect(band.x + band.width * fx - 1, 0, 2, spec.height);
  }
  ctx.restore();

  // Digital crown: a knurled cylinder (ridges catch light on their tops),
  // then the flat side button below it.
  const crown = {
    x: b.x + b.width - 6,
    y: b.y + b.height * 0.27,
    width: 20,
    height: 72,
  };
  button(ctx, crown, color, "right");
  for (let y = crown.y + 5; y < crown.y + crown.height - 4; y += 4.5) {
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    ctx.fillRect(crown.x + 7, y, 13, 1.3);
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fillRect(crown.x + 7, y + 1.3, 13, 0.7);
  }
  button(
    ctx,
    { x: b.x + b.width - 5, y: b.y + b.height * 0.5, width: 13, height: 84 },
    color,
    "right",
  );

  metalShell(ctx, b, b.radius, color, 6);
  frontGlass(ctx, inset(b, 6), shrink(b.radius, 6));
  screenFn();
  // Domed glass catches a curved highlight along its top edge.
  ctx.save();
  rr(ctx, inset(b, 6), shrink(b.radius, 6));
  ctx.clip();
  const dome = inset(b, 6);
  ctx.fillStyle = vertical(ctx, dome, [
    [0, "rgba(255,255,255,0.16)"],
    [0.08, "rgba(255,255,255,0)"],
  ]);
  ctx.fillRect(dome.x, dome.y, dome.width, dome.height * 0.1);
  ctx.restore();
}

/** Window controls: three softly shaded dots in the usual close / minimise / zoom colours. */
function windowDots(ctx: Ctx, y: number) {
  const fills = ["#f2615a", "#f4bf4f", "#4dc45a"];
  fills.forEach((c, i) => {
    const x = 26 + i * 22;
    dot(ctx, x, y, 6.5, c);
    ctx.beginPath();
    ctx.arc(x, y, 6.1, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(0,0,0,0.18)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
  });
}

function drawWindow(
  ctx: Ctx,
  spec: DeviceSpec,
  color: DeviceColor,
  screenFn: () => void,
) {
  const b = spec.body;
  const face = color.face ?? color.body;
  const dark = luminance(color.body) < 0.4;
  fillRR(ctx, b, b.radius, dark ? "#0b0b0d" : "#b8b6b1");
  const inner = inset(b, 1);
  const bar = {
    x: inner.x,
    y: inner.y,
    width: inner.width,
    height: spec.screen.y,
  };
  fillRR(ctx, inner, shrink(b.radius, 1), color.body);
  if (bar.height > 0) {
    // Title bar: a gentle top-lit gradient and a separating hairline.
    fillRR(
      ctx,
      bar,
      [b.radius as number, b.radius as number, 0, 0],
      vertical(ctx, bar, [
        [0, shade(color.body, dark ? 0.06 : 0.04)],
        [1, color.body],
      ]),
    );
    ctx.fillStyle = dark ? "rgba(0,0,0,0.6)" : "rgba(0,0,0,0.12)";
    ctx.fillRect(inner.x, spec.screen.y - 1, inner.width, 1);
  }
  // Hairline highlight along the top edge of the window.
  strokeRR(
    ctx,
    inset(b, 1.5),
    shrink(b.radius, 1.5),
    vertical(ctx, b, [
      [0, dark ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.9)"],
      [0.06, "rgba(255,255,255,0)"],
    ]),
    1,
  );

  const w = b.width;
  const field = dark ? "#1a1a1e" : "#ffffff";
  const fieldStroke = dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.1)";
  switch (spec.chrome) {
    case "browser": {
      windowDots(ctx, 26);
      const url = { x: w / 2 - 260, y: 11, width: 520, height: 30 };
      fillRR(ctx, url, 9, field);
      strokeRR(ctx, url, 9, fieldStroke, 1);
      fillRR(
        ctx,
        { x: url.x + 14, y: url.y + 11, width: 8, height: 8 },
        2,
        rgba(color.edge, 0.9),
      );
      fillRR(
        ctx,
        { x: url.x + url.width / 2 - 70, y: url.y + 11, width: 140, height: 8 },
        4,
        dark ? "#3a3a41" : "#d8d6d1",
      );
      break;
    }
    case "tabs": {
      windowDots(ctx, 22);
      const tab = { x: 96, y: 8, width: 240, height: 36 };
      fillRR(ctx, tab, [10, 10, 0, 0], face);
      fillRR(
        ctx,
        { x: 116, y: 22, width: 120, height: 8 },
        4,
        dark ? "#4a4a52" : "#c9c7c2",
      );
      fillRR(
        ctx,
        { x: 360, y: 22, width: 100, height: 8 },
        4,
        dark ? "#34343a" : "#d6d4cf",
      );
      ctx.fillStyle = face;
      ctx.fillRect(inner.x, 44, inner.width, 44);
      const url = { x: 120, y: 52, width: w - 240, height: 28 };
      fillRR(ctx, url, 8, field);
      strokeRR(ctx, url, 8, fieldStroke, 1);
      break;
    }
    case "app":
      windowDots(ctx, 20);
      fillRR(
        ctx,
        { x: w / 2 - 80, y: 14, width: 160, height: 12 },
        6,
        dark ? "#3a3a41" : "#d3d1cc",
      );
      break;
  }
  screenFn();
}

function drawGlass(
  ctx: Ctx,
  spec: DeviceSpec,
  color: DeviceColor,
  screenFn: () => void,
) {
  const b = spec.body;
  fillRR(ctx, b, b.radius, color.body);
  // Frosted edge: bright rim at the top fading down, plus a soft inner glow.
  strokeRR(
    ctx,
    inset(b, 1),
    shrink(b.radius, 1),
    vertical(ctx, b, [
      [0, "rgba(255,255,255,0.75)"],
      [0.5, color.edge],
      [1, "rgba(255,255,255,0.3)"],
    ]),
    2,
  );
  fillRR(
    ctx,
    b,
    b.radius,
    vertical(ctx, b, [
      [0, "rgba(255,255,255,0.2)"],
      [0.45, "rgba(255,255,255,0.03)"],
      [1, "rgba(255,255,255,0)"],
    ]),
  );
  screenFn();
  // Window handle below the panel.
  fillRR(
    ctx,
    {
      x: b.x + b.width / 2 - 70,
      y: b.y + b.height + 24,
      width: 140,
      height: 12,
    },
    6,
    "rgba(255,255,255,0.6)",
  );
}

/**
 * Draws a device in frame units, with its top-left corner at (0, 0).
 * The editor, the device thumbnails and the exporter all use this function.
 */
export function drawDevice(
  ctx: Ctx,
  spec: DeviceSpec,
  geo: DeviceGeometry,
  color: DeviceColor,
  image: ScreenImage | null,
  glare: boolean,
  crop?: Crop,
) {
  const screenFn = (useGlare = glare, bezelShadow = true) =>
    drawScreen(
      ctx,
      geo.screen,
      geo.screen.radius,
      image,
      crop,
      useGlare,
      bezelShadow,
    );
  switch (spec.style) {
    case "handheld":
      return drawHandheld(ctx, spec, color, () => screenFn());
    case "laptop":
      return drawLaptop(ctx, spec, color, () => screenFn());
    case "desktop":
      return drawDesktop(ctx, spec, color, () => screenFn());
    case "watch":
      return drawWatch(ctx, spec, color, () => screenFn());
    case "window":
      return drawWindow(ctx, spec, color, () => screenFn(false, false));
    case "glass":
      return drawGlass(ctx, spec, color, () => screenFn(false, false));
    case "frameless":
      return screenFn(false, false);
    case "custom":
      screenFn(false, false);
      if (spec.frame) ctx.drawImage(spec.frame, 0, 0, spec.width, spec.height);
      return;
  }
}

/** Whether the glare switch does anything on this device. */
export function hasGlass(spec: DeviceSpec) {
  return ["handheld", "laptop", "desktop", "watch"].includes(spec.style);
}
