// Generează iconițele aplicației (PWA) din masca logo-ului: `node scripts/generate-icons.mjs`.
// Culorile urmează temele din src/styles/global.css; iconița instalată folosește varianta închisă (auriu pe brun).
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';

const MASK = 'public/logo/biserica-masca.png';
const OUT = 'public/icons';
const DARK_BG = '#140e0b';
const GOLD = '#d8b25a';
const BROWN = '#9a6f1a';

async function tintedLogo(height, color) {
  const alpha = await sharp(await sharp(MASK).trim().toBuffer()).resize({ height }).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  const { width } = alpha.info;
  return sharp({ create: { width, height: alpha.info.height, channels: 3, background: color } })
    .joinChannel(alpha.data, { raw: { width, height: alpha.info.height, channels: 1 } })
    .png()
    .toBuffer();
}

async function icon(file, size, { background, color, logoRatio }) {
  const logo = await tintedLogo(Math.round(size * logoRatio), color);
  const base = background
    ? sharp({ create: { width: size, height: size, channels: 4, background } })
    : sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } });
  await base.composite([{ input: logo, gravity: 'center' }]).png({ compressionLevel: 9 }).toFile(`${OUT}/${file}`);
}

await mkdir(OUT, { recursive: true });
await icon('icon-192.png', 192, { background: DARK_BG, color: GOLD, logoRatio: 0.66 });
await icon('icon-512.png', 512, { background: DARK_BG, color: GOLD, logoRatio: 0.66 });
// Zona sigură a iconițelor „maskable” este cercul central de 80%.
await icon('maskable-512.png', 512, { background: DARK_BG, color: GOLD, logoRatio: 0.54 });
await icon('monochrome-512.png', 512, { color: '#ffffff', logoRatio: 0.6 });
// Iconița mică din bara de stare a notificărilor (Android folosește doar transparența).
await icon('badge-96.png', 96, { color: '#ffffff', logoRatio: 0.84 });
await icon('apple-touch-icon-180.png', 180, { background: DARK_BG, color: GOLD, logoRatio: 0.64 });
await icon('favicon-light-64.png', 64, { color: BROWN, logoRatio: 0.94 });
await icon('favicon-dark-64.png', 64, { color: GOLD, logoRatio: 0.94 });
console.log(`Iconițe generate în ${OUT}/`);
