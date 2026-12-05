// Makes every icon, splash and brand image the apps use from the one SignalEx logo, without redrawing it:
// the logo is cut from its near-black background and placed at each size. Run from the repository root:
//   node scripts/brand-assets.mjs [branding/signalex-logo.jpg]
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2] ?? join(root, 'branding/signalex-logo.jpg');
const mobile = join(root, 'apps/mobile/assets');
const web = join(root, 'apps/web/public');
mkdirSync(mobile, { recursive: true });
mkdirSync(web, { recursive: true });

/** The logo's own background, used wherever the mark sits on a tile. */
const BG = { r: 7, g: 7, b: 9, alpha: 1 };
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/**
 * Lifts part of the logo off its near-black background: each pixel keeps its colour, and its brightness above the
 * background level becomes its opacity. Laid back on the same near-black, it looks as it did, without the edge of a
 * rectangle showing.
 */
async function lift(left, top, width, height, floor = 16, ramp = 34) {
  const { data, info } = await sharp(src)
    .extract({ left, top, width, height })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(info.width * info.height * 4);
  for (let i = 0, o = 0; i < data.length; i += 3, o += 4) {
    const level = Math.max(data[i], data[i + 1], data[i + 2]);
    out[o] = data[i];
    out[o + 1] = data[i + 1];
    out[o + 2] = data[i + 2];
    out[o + 3] = Math.round(Math.max(0, Math.min(1, (level - floor) / ramp)) * 255);
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toBuffer();
}

async function place(piece, w, h, canvas, background = BG) {
  const resized = await sharp(piece).resize(w, h).png().toBuffer();
  return sharp({ create: { width: canvas, height: canvas, channels: 4, background } })
    .composite([{ input: resized, left: Math.round((canvas - w) / 2), top: Math.round((canvas - h) / 2) }])
    .png()
    .toBuffer();
}

// Positions in the 1254 x 1254 source: the mark, and the mark with the wordmark below it.
const mark = await lift(405, 262, 446, 456);
const markStrict = await lift(405, 262, 446, 456, 70, 50);
const markW = (h) => Math.round((h * 446) / 456);
const full = await lift(215, 270, 830, 630);

const save = (buf, file) => sharp(buf).png({ compressionLevel: 9 }).toFile(file);

async function silhouette(size, h) {
  const { data, info } = await sharp(markStrict).resize(markW(h), h).raw().toBuffer({ resolveWithObject: true });
  for (let o = 0; o < data.length; o += 4) {
    data[o] = 255;
    data[o + 1] = 255;
    data[o + 2] = 255;
  }
  const white = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toBuffer();
  return place(white, info.width, info.height, size, CLEAR);
}
const fullOn = async (w) =>
  sharp(await sharp(full).resize(w).png().toBuffer())
    .flatten({ background: BG })
    .png()
    .toBuffer();

// Phone app.
await save(await place(mark, markW(700), 700, 1024), join(mobile, 'icon.png'));
// Android adaptive foreground: only the middle two thirds are sure to show.
await save(await place(mark, markW(500), 500, 1024), join(mobile, 'adaptive-icon.png'));
// White silhouettes: Android's themed icon and the status-bar notification icon.
await save(await silhouette(1024, 500), join(mobile, 'adaptive-icon-mono.png'));
await save(await silhouette(96, 84), join(mobile, 'notification-icon.png'));
await save(await fullOn(1040), join(mobile, 'splash.png'));
await save(await place(mark, markW(400), 400, 512), join(mobile, 'logo-mark.png'));
await save(await fullOn(640), join(mobile, 'logo-full.png'));

// Website.
await save(
  await sharp(await place(mark, markW(220), 220, 256))
    .resize(64, 64)
    .png()
    .toBuffer(),
  join(root, 'apps/web/src/app/icon.png'),
);
await save(await place(mark, markW(140), 140, 180), join(web, 'apple-touch-icon.png'));
await save(await place(mark, markW(150), 150, 192), join(web, 'icon-192.png'));
await save(await place(mark, markW(400), 400, 512), join(web, 'icon-512.png'));
await save(await place(mark, markW(320), 320, 512), join(web, 'icon-maskable-512.png'));
await save(await place(mark, markW(400), 400, 512), join(web, 'logo-mark.png'));
await save(await fullOn(640), join(web, 'logo-full.png'));
const og = await sharp(full).resize(660).png().toBuffer();
const ogMeta = await sharp(og).metadata();
await save(
  await sharp({ create: { width: 1200, height: 630, channels: 4, background: BG } })
    .composite([{ input: og, left: Math.round((1200 - ogMeta.width) / 2), top: Math.round((630 - ogMeta.height) / 2) }])
    .png()
    .toBuffer(),
  join(web, 'og-image.png'),
);
console.log('Brand assets written.');
