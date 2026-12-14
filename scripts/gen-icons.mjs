/**
 * 图标生成脚本（一次性工具，不参与构建/部署）。
 * 用系统 Chrome 把 SVG 渲染成各尺寸 PNG。
 * 用法：node scripts/gen-icons.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(__dirname, '../public');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// 音符图形（Lucide music，24x24 坐标系）
const GLYPH = (scale) => `<g transform="translate(32 32) scale(${scale}) translate(-12 -12)" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 18V5l12-2v13"/>
    <circle cx="6" cy="18" r="3"/>
    <circle cx="18" cy="16" r="3"/>
  </g>`;

const GRADIENT = `<defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#34c468"/>
      <stop offset="1" stop-color="#1f9d47"/>
    </linearGradient>
  </defs>`;

// any：满铺底色（系统自行裁圆角）；maskable：内容缩进安全区
const svgAny = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${GRADIENT}<rect width="64" height="64" fill="url(#g)"/>${GLYPH(2.15)}</svg>`;
const svgMaskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${GRADIENT}<rect width="64" height="64" fill="url(#g)"/>${GLYPH(1.7)}</svg>`;

const JOBS = [
  { file: 'icon-192.png', size: 192, svg: svgAny },
  { file: 'icon-512.png', size: 512, svg: svgAny },
  { file: 'icon-maskable-512.png', size: 512, svg: svgMaskable },
  { file: 'apple-touch-icon.png', size: 180, svg: svgAny },
  { file: 'favicon-32.png', size: 32, svg: svgAny },
];

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--force-color-profile=srgb', '--hide-scrollbars'],
});
const page = await browser.newPage();

for (const { file, size, svg } of JOBS) {
  await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;padding:0;background:transparent">
      <div style="width:${size}px;height:${size}px">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</div>
    </body></html>`,
    { waitUntil: 'load' }
  );
  const out = path.join(PUBLIC, file);
  await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  console.log('generated', file, size + 'x' + size);
}

await browser.close();
