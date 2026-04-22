import { chromium } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

const [meeting, presentation] = process.argv.slice(2);
if (!meeting || !presentation) {
  console.error('사용법: npx tsx scripts/download.ts <meeting> <presentation>');
  process.exit(1);
}

const STORAGE_PATH = path.join(process.cwd(), 'auth', 'storage-state.json');
const TARGET_URL = `https://cattendee.abstractsonline.com/meeting/${meeting}/Presentation/${presentation}`;
const OUTPUT_DIR = path.join(process.cwd(), 'output', meeting);
const OUTPUT_FILE = path.join(OUTPUT_DIR, `${presentation}.png`);
const HEADLESS = process.env.HEADLESS !== 'false';

if (!fs.existsSync(STORAGE_PATH)) {
  console.error(`[오류] 세션 파일 없음: ${STORAGE_PATH}\n먼저 npx tsx scripts/login.ts 를 실행하세요.`);
  process.exit(1);
}

const CANVAS_SELECTOR = 'div.presentation-file-content canvas, canvas';

// String bodies — avoids esbuild __name issue
const HAS_READY_CANVAS = `(() => {
  const canvas = document.querySelector(${JSON.stringify('div.presentation-file-content canvas')})
    ?? document.querySelector(${JSON.stringify('canvas')});
  return canvas instanceof HTMLCanvasElement
    ? { hasReadyCanvas: canvas.width > 0 && canvas.height > 0 }
    : { hasReadyCanvas: false };
})()`;

const EXTRACT_CANVAS_SRC = `(() => {
  const canvas = document.querySelector(${JSON.stringify('div.presentation-file-content canvas')})
    ?? document.querySelector(${JSON.stringify('canvas')});

  if (!(canvas instanceof HTMLCanvasElement)) {
    return { error: 'canvas not found', src: null };
  }

  if (canvas.width <= 0 || canvas.height <= 0) {
    return { error: 'canvas is not ready', src: null };
  }

  try {
    return { error: null, src: canvas.toDataURL('image/png') };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), src: null };
  }
})()`;

async function main() {
  const browser = await chromium.launch({
    headless: HEADLESS,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    storageState: STORAGE_PATH,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'America/Los_Angeles',
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  const page = await context.newPage();

  console.log(`[다운로드] ${TARGET_URL}`);
  await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});

  const currentUrl = page.url();
  if (currentUrl.includes('login') || currentUrl.includes('signin') || currentUrl.includes('auth')) {
    console.error('[오류] 세션이 만료되었습니다. npx tsx scripts/login.ts 를 다시 실행하세요.');
    await browser.close();
    process.exit(1);
  }

  const deadline = Date.now() + 60_000;
  let cslideFrame = null as import('playwright').Frame | null;
  while (!cslideFrame && Date.now() < deadline) {
    let readyCanvasFrame = null as import('playwright').Frame | null;
    for (const f of page.frames()) {
      try {
        const result = await f.evaluate(HAS_READY_CANVAS) as { hasReadyCanvas?: boolean };
        if (!result.hasReadyCanvas) {
          continue;
        }

        if (f.url().includes('cslide')) {
          cslideFrame = f;
          break;
        }

        readyCanvasFrame = f;
      } catch {
        // detached or cross-origin — skip
      }
    }
    cslideFrame ??= readyCanvasFrame;
    if (!cslideFrame) await page.waitForTimeout(500);
  }

  if (!cslideFrame) {
    console.error('[오류] 렌더링된 슬라이드 canvas를 60초 내에 찾지 못했습니다');
    await browser.close();
    process.exit(1);
  }

  console.log(`[정보] 타겟 프레임 발견: ${cslideFrame.url().slice(0, 80)}`);

  await cslideFrame.waitForSelector(CANVAS_SELECTOR, { timeout: 60_000, state: 'visible' });

  const extraction = await cslideFrame.evaluate(EXTRACT_CANVAS_SRC) as { error: string | null; src: string | null };

  if (extraction.error) {
    console.error(`[오류] canvas PNG 추출 실패: ${extraction.error}`);
    await browser.close();
    process.exit(1);
  }

  const src = extraction.src;

  if (!src || !src.startsWith('data:image/png;base64,')) {
    console.error('[오류] canvas 데이터가 예상 형식이 아닙니다.');
    await browser.close();
    process.exit(1);
  }

  const base64 = src.slice('data:image/png;base64,'.length);
  console.log(`[정보] base64 길이: ${base64.length}`);
  const buffer = Buffer.from(base64, 'base64');
  console.log(`[정보] 디코딩 바이트 크기: ${buffer.length}`);

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, buffer);
  console.log(`[완료] 파일 저장: ${OUTPUT_FILE} (${(buffer.length / 1024).toFixed(1)} KB)`);

  await browser.close();
}

main().catch((err) => {
  console.error('[오류]', err);
  process.exit(1);
});
