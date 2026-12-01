import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

// Full-bleed maskable SVG (no outer rounded corners or inner outline frame so Android/iOS adaptive masks crop cleanly)
const maskableSvg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bgSlate" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#09090b"/>
      <stop offset="55%" stop-color="#11111b"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
    <radialGradient id="centerAura" cx="50%" cy="50%" r="52%">
      <stop offset="0%" stop-color="#6366f1" stop-opacity="0.38"/>
      <stop offset="65%" stop-color="#4f46e5" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#09090b" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="indigoOrb" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#a5b4fc"/>
      <stop offset="50%" stop-color="#6366f1"/>
      <stop offset="100%" stop-color="#4338ca"/>
    </linearGradient>
    <linearGradient id="digitGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#c7d2fe"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#bgSlate)"/>
  <rect width="512" height="512" fill="url(#centerAura)"/>
  <circle cx="256" cy="256" r="176" fill="none" stroke="#818cf8" stroke-opacity="0.14" stroke-width="4"/>
  <circle cx="256" cy="256" r="148" fill="none" stroke="#818cf8" stroke-opacity="0.26" stroke-width="5"/>
  <circle cx="256" cy="256" r="118" fill="#09090b" fill-opacity="0.92" stroke="url(#indigoOrb)" stroke-width="9"/>
  <rect x="184" y="214" width="17" height="84" rx="8.5" fill="url(#digitGrad)"/>
  <rect x="213" y="214" width="17" height="84" rx="8.5" fill="url(#digitGrad)"/>
  <circle cx="256" cy="239" r="9" fill="#818cf8"/>
  <circle cx="256" cy="273" r="9" fill="#34d399"/>
  <rect x="282" y="214" width="17" height="84" rx="8.5" fill="url(#digitGrad)"/>
  <rect x="311" y="214" width="17" height="84" rx="8.5" fill="url(#digitGrad)"/>
  <path d="M 224 188 A 50 50 0 0 1 288 188" fill="none" stroke="#818cf8" stroke-width="6" stroke-linecap="round" stroke-opacity="0.9"/>
  <path d="M 224 324 A 50 50 0 0 0 288 324" fill="none" stroke="#818cf8" stroke-width="6" stroke-linecap="round" stroke-opacity="0.9"/>
</svg>
`;

async function generateIcons() {
  const svgBuffer = fs.readFileSync(path.resolve('./public/icon.svg'));

  await sharp(svgBuffer, { density: 300 })
    .resize(192, 192)
    .png()
    .toFile(path.resolve('./public/pwa-192x192.png'));

  await sharp(svgBuffer, { density: 300 })
    .resize(512, 512)
    .png()
    .toFile(path.resolve('./public/pwa-512x512.png'));

  await sharp(svgBuffer, { density: 300 })
    .resize(180, 180)
    .png()
    .toFile(path.resolve('./public/apple-touch-icon.png'));

  await sharp(Buffer.from(maskableSvg), { density: 300 })
    .resize(512, 512)
    .png()
    .toFile(path.resolve('./public/pwa-maskable-512x512.png'));

  console.log('PWA PNG Icons generated cleanly!');
}

generateIcons().catch((err) => {
  console.error('Error generating icons:', err);
  process.exit(1);
});
