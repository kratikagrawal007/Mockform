"use client";

import { useEffect, useRef } from "react";
import {
  deviceGeometry,
  type DeviceColor,
  type DeviceSpec,
} from "@/editor/devices/catalog";
import { castShadow } from "@/editor/devices/material";
import {
  drawDevice,
  traceSilhouette,
  type ScreenImage,
} from "@/editor/devices/draw";

let wallpaper: ScreenImage | null = null;

/**
 * A soft abstract wallpaper for thumbnail screens. A lit screen shows off the
 * glass, bezel and frame far better than a blank dark one. Drawn once.
 */
function thumbWallpaper(): ScreenImage {
  if (wallpaper) return wallpaper;
  const w = 400;
  const h = 800;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#1c1733";
  ctx.fillRect(0, 0, w, h);
  const blob = (x: number, y: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  };
  blob(w * 0.15, h * 0.12, w * 1.1, "rgba(139,108,255,0.95)");
  blob(w * 0.95, h * 0.95, w * 1.0, "rgba(255,122,89,0.85)");
  blob(w * 0.7, h * 0.45, w * 0.6, "rgba(255,190,220,0.35)");
  wallpaper = { source: canvas, width: w, height: h };
  return wallpaper;
}

/** Small preview of a device, drawn with the same routine as the editor and exports. */
export function DeviceThumb({
  spec,
  color,
  width,
  height,
}: {
  spec: DeviceSpec;
  color: DeviceColor;
  width: number;
  height: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const geo = deviceGeometry(spec);
    // Leave room for the shadow below.
    const s = Math.min(
      (width * 0.88) / geo.width,
      (height * 0.84) / geo.height,
    );
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(
      (width - geo.width * s) / 2,
      (height - geo.height * s) / 2 - 2,
    );
    ctx.scale(s, s);

    // Soft contact shadow (cast only, so see-through frames stay clean).
    castShadow(
      ctx,
      () => {
        traceSilhouette(ctx, spec, geo);
        ctx.fillStyle = "#000";
        ctx.fill();
      },
      { blur: 6 * dpr, offsetY: 3 * dpr, color: "rgba(0,0,0,0.45)" },
    );

    // Custom frames keep showing their own artwork on an empty screen.
    const screen = spec.style === "custom" ? null : thumbWallpaper();
    drawDevice(ctx, spec, geo, color, screen, true);
  }, [spec, color, width, height]);

  return <canvas ref={ref} aria-hidden style={{ width, height }} />;
}
