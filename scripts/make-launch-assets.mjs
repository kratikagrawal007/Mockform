// Generates Mockform's own icons, link-preview image and Product Hunt gallery
// images by driving Mockform itself in a headless browser.
//
//   npm run build && npm start      # serves the static build on :3100
//   npm run assets                  # in another terminal
//
// Writes the favicon set (public/favicon.ico, favicon-16/32/48.png), app icons
// (public/icon-192.png, icon-512.png, maskable-512.png, apple-icon.png), the
// link-preview image (public/og.jpg) and marketing/product-hunt-{1,2,3}.png.

import { chromium } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";

const browser = await chromium.launch();
await mkdir("marketing", { recursive: true });

/* ---------- Icons from the brand kit's light app icon ----------
   Rounded tiles for browsers and PWAs; full-bleed squares (no corner radius)
   where the platform applies its own mask (iOS home screen, Android maskable).
   The symbol sits inside the 80% safe zone, so masking never clips it. */
const appIcon = await readFile(
  "public/brand/mockform-app-icon-light.svg",
  "utf8",
);
const fullBleed = appIcon.replace('rx="56"', 'rx="0"');
const iconPage = await browser.newPage();
for (const [file, size, svg] of [
  ["public/icon-512.png", 512, appIcon],
  ["public/icon-192.png", 192, appIcon],
  ["public/maskable-512.png", 512, fullBleed],
  ["public/apple-icon.png", 180, fullBleed],
]) {
  await iconPage.setViewportSize({ width: size, height: size });
  await iconPage.setContent(
    `<body style="margin:0;background:transparent">${svg.replace(/width="256" height="256"/, `width="${size}" height="${size}" style="display:block"`)}</body>`,
  );
  await iconPage.screenshot({ path: file, omitBackground: true });
}
await iconPage.close();

/* ---------- Favicons: the small-size symbol (src/app/icon.svg) as PNGs and a
   multi-size .ico, for browsers and tools that don't read SVG favicons. ---------- */
const favicon = await readFile("src/app/icon.svg", "utf8");
const favPage = await browser.newPage();
const favPngs = [];
for (const size of [16, 32, 48]) {
  await favPage.setViewportSize({ width: size, height: size });
  await favPage.setContent(
    `<body style="margin:0;background:transparent">${favicon.replace(/width="256" height="256"/, `width="${size}" height="${size}" style="display:block"`)}</body>`,
  );
  const png = await favPage.screenshot({ omitBackground: true });
  await writeFile(`public/favicon-${size}.png`, png);
  favPngs.push({ size, png });
}
await favPage.close();

/** An .ico file holding PNG images (supported by every current browser). */
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, png } of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2); // no palette
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}
await writeFile("public/favicon.ico", buildIco(favPngs));

/* ---------- Helpers ---------- */

/** Draws a made-up app screen (no real products), returned as PNG bytes. */
async function appScreen(page, accent, title) {
  const b64 = await page.evaluate(
    ([accent, title]) => {
      const c = document.createElement("canvas");
      c.width = 1206;
      c.height = 2622;
      const x = c.getContext("2d");
      x.fillStyle = "#fbfaf8";
      x.fillRect(0, 0, 1206, 2622);
      x.fillStyle = "#16151a";
      x.font = "600 54px system-ui";
      x.fillText("Today", 72, 250);
      x.font = "bold 104px system-ui";
      x.fillText(title, 72, 380);
      x.fillStyle = accent;
      x.beginPath();
      x.roundRect(72, 460, 1062, 620, 72);
      x.fill();
      x.fillStyle = "rgba(255,255,255,0.9)";
      x.font = "600 56px system-ui";
      x.fillText("This week", 140, 580);
      const bars = [0.45, 0.7, 0.55, 0.9, 0.62, 0.8, 0.5];
      bars.forEach((h, i) => {
        x.fillStyle = "rgba(255,255,255,0.85)";
        x.beginPath();
        x.roundRect(140 + i * 132, 1020 - h * 360, 84, h * 360, 24);
        x.fill();
      });
      const rows = [
        "Morning run",
        "Deep work",
        "Read 20 pages",
        "Plan tomorrow",
      ];
      rows.forEach((r, i) => {
        const y = 1180 + i * 250;
        x.fillStyle = "#ffffff";
        x.beginPath();
        x.roundRect(72, y, 1062, 200, 48);
        x.fill();
        x.fillStyle = i < 2 ? accent : "#e6e2f0";
        x.beginPath();
        x.arc(170, y + 100, 44, 0, Math.PI * 2);
        x.fill();
        x.fillStyle = "#16151a";
        x.font = "600 56px system-ui";
        x.fillText(r, 250, y + 120);
      });
      return c.toDataURL("image/png").split(",")[1];
    },
    [accent, title],
  );
  return Buffer.from(b64, "base64");
}

async function freshEditor(width = 1440, height = 900) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    acceptDownloads: true,
    colorScheme: "dark",
  });
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForSelector('[data-ready="true"]');
  return { ctx, page };
}

const radio = (page, name) => page.getByRole("radio", { name, exact: true });

async function setShots(page, files) {
  await page.getByTestId("file-input").setInputFiles(files);
  await page.waitForTimeout(400);
}

async function exportPng(page, path) {
  await page.getByRole("button", { name: "Export options" }).click();
  const menu = page.getByRole("dialog", { name: "Export options" });
  await menu.getByRole("radio", { name: "PNG" }).click();
  await menu.getByRole("radio", { name: "1×" }).click();
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    menu.getByRole("button", { name: "Download PNG" }).click(),
  ]);
  await dl.saveAs(path);
}

async function pickPreset(page, name) {
  await page.getByRole("radio", { name: /^Social/ }).click();
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
}

/* ---------- 1. A screenshot of Mockform itself, mid-edit ---------- */
const editorShot = await (async () => {
  const { ctx, page } = await freshEditor();
  await page.getByRole("radio", { name: /^Showcase/ }).click();
  await page.getByRole("button", { name: /Launch day/ }).click();
  await setShots(page, [
    {
      name: "habits.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#6d4aff", "Habits"),
    },
    {
      name: "focus.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#ff7a59", "Focus"),
    },
    {
      name: "sleep.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#2fb8c9", "Sleep"),
    },
  ]);
  const buf = await page.screenshot();
  await ctx.close();
  return buf;
})();

/* ---------- 2. Link preview: Mockform in a browser window ---------- */
async function browserHero(preset, path) {
  const { ctx, page } = await freshEditor();
  await pickPreset(page, preset);
  await page
    .getByRole("button", { name: "Browser window", exact: true })
    .click();
  await radio(page, "Dark").click();
  await setShots(page, [
    { name: "mockform.png", mimeType: "image/png", buffer: editorShot },
  ]);
  await radio(page, "Gradient").click();
  await radio(page, "Violet Dusk").click();
  await radio(page, "Strong").click();
  await exportPng(page, path);
  await ctx.close();
}
/* ---------- 2b. Link preview (1200×630): brand logo, headline and a real
   Mockform mockup on the brand's dark background, saved as a compact JPEG. ---------- */
{
  // The product shot: three phones exported with a transparent background.
  const { ctx, page } = await freshEditor();
  await page.getByRole("radio", { name: /^Showcase/ }).click();
  await page.getByRole("button", { name: /Launch day/ }).click();
  await setShots(page, [
    {
      name: "a.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#6d4aff", "Habits"),
    },
    {
      name: "b.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#ff7a59", "Focus"),
    },
    {
      name: "c.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#2fb8c9", "Sleep"),
    },
  ]);
  await page.getByRole("button", { name: "Export options" }).click();
  const menu = page.getByRole("dialog", { name: "Export options" });
  await menu.getByRole("radio", { name: "PNG" }).click();
  await menu.getByRole("radio", { name: "1×" }).click();
  const transparent = menu.getByRole("switch", {
    name: "Transparent background",
  });
  if ((await transparent.getAttribute("aria-checked")) !== "true")
    await transparent.click();
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    menu.getByRole("button", { name: "Download PNG" }).click(),
  ]);
  const shot = (await readFile(await dl.path())).toString("base64");
  await ctx.close();

  // Compose on top of the running app so the real Geist font is available.
  const lockup = await readFile(
    "public/brand/mockform-horizontal-dark.svg",
    "utf8",
  );
  const og = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await og.goto(BASE);
  await og.waitForSelector('[data-ready="true"]');
  await og.evaluate(
    ([lockup, shot]) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:fixed;left:0;top:0;width:1200px;height:630px;z-index:99999;overflow:hidden;background:#0c0c0d;color:#fff;font-family:var(--font-geist-sans),system-ui,sans-serif";
      el.innerHTML = `
        <div style="position:absolute;inset:0;background:radial-gradient(55% 75% at 76% 50%,rgba(255,255,255,.11),transparent 70%),radial-gradient(45% 55% at 0% 0%,rgba(255,255,255,.05),transparent 70%)"></div>
        <div style="position:absolute;inset:0;background-image:radial-gradient(rgba(255,255,255,.08) 1px,transparent 1px);background-size:22px 22px;-webkit-mask-image:radial-gradient(70% 80% at 70% 50%,#000 30%,transparent 100%);mask-image:radial-gradient(70% 80% at 70% 50%,#000 30%,transparent 100%)"></div>
        <img src="data:image/svg+xml;base64,${btoa(lockup)}" style="position:absolute;left:64px;top:58px;height:44px" alt="">
        <div style="position:absolute;left:64px;top:50%;transform:translateY(-46%);width:560px;display:flex;flex-direction:column;gap:22px">
          <h1 style="margin:0;font-size:54px;line-height:1.06;letter-spacing:-0.035em;font-weight:600">Device mockups from your screenshots.</h1>
          <p style="margin:0;width:470px;font-size:21px;line-height:1.45;color:#a6a6ab;letter-spacing:-0.005em">25 devices, layouts, perspective and video export. Free, private, right in your browser.</p>
        </div>
        <p style="position:absolute;left:64px;bottom:56px;margin:0;font-size:18px;color:#8c8c8c;letter-spacing:-0.01em">mockform.vercel.app</p>
        <img src="data:image/png;base64,${shot}" style="position:absolute;right:-96px;top:50%;height:560px;transform:translateY(-50%)" alt="">`;
      document.body.appendChild(el);
    },
    [lockup, shot],
  );
  await og.waitForTimeout(300);
  await og.screenshot({ path: "public/og.jpg", type: "jpeg", quality: 88 });
  await og.close();
}
await browserHero("Product Hunt gallery", "marketing/product-hunt-1.png");

/* ---------- 3. Three phones fanned out ---------- */
{
  const { ctx, page } = await freshEditor();
  await page.getByRole("radio", { name: /^Showcase/ }).click();
  await page.getByRole("button", { name: /Launch day/ }).click();
  await pickPreset(page, "Product Hunt gallery");
  await setShots(page, [
    {
      name: "a.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#6d4aff", "Habits"),
    },
    {
      name: "b.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#ff7a59", "Focus"),
    },
    {
      name: "c.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#2fb8c9", "Sleep"),
    },
  ]);
  await exportPng(page, "marketing/product-hunt-2.png");
  await ctx.close();
}

/* ---------- 4. Laptop + phone, angled ---------- */
{
  const { ctx, page } = await freshEditor();
  await page
    .getByRole("radio", { name: "Laptop + Phone", exact: true })
    .click();
  await pickPreset(page, "Product Hunt gallery");
  await setShots(page, [
    { name: "mockform.png", mimeType: "image/png", buffer: editorShot },
    {
      name: "app.png",
      mimeType: "image/png",
      buffer: await appScreen(page, "#2fd6a3", "Habits"),
    },
  ]);
  const angle = page.getByRole("radiogroup", { name: "Angle" });
  await page
    .getByRole("radiogroup", { name: "Device to edit" })
    .getByRole("radio")
    .nth(1)
    .click();
  await angle.getByRole("radio", { name: "Turn left" }).click();
  await radio(page, "Gradient").click();
  await radio(page, "Aurora").click();
  await exportPng(page, "marketing/product-hunt-3.png");
  await ctx.close();
}

await writeFile(
  "marketing/README.md",
  "Launch images generated with `npm run assets` (see scripts/make-launch-assets.mjs).\n",
);
await browser.close();
console.log("Launch assets written.");
