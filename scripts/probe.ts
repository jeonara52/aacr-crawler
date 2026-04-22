import { chromium } from 'playwright';
import type { Response, WebSocket } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

const [meeting, presentation] = process.argv.slice(2);
if (!meeting || !presentation) {
  console.error('사용법: npx tsx scripts/probe.ts <meeting> <presentation>');
  process.exit(1);
}

const STORAGE_PATH = path.join(process.cwd(), 'auth', 'storage-state.json');
const TARGET_URL = `https://cattendee.abstractsonline.com/meeting/${meeting}/Presentation/${presentation}`;
const OUTPUT_DIR = path.join(process.cwd(), 'output', '_debug');
const LOG_FILE = path.join(OUTPUT_DIR, `${meeting}-${presentation}-probe.log`);
const PNG_FILE = path.join(OUTPUT_DIR, `${meeting}-${presentation}-probe.png`);

if (!fs.existsSync(STORAGE_PATH)) {
  console.error(`[오류] 세션 파일 없음: ${STORAGE_PATH}`);
  process.exit(1);
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// ── 로그 버퍼 ──────────────────────────────────────────────────────────────
const logLines: string[] = [];
function log(msg: string): void {
  console.log(msg);
  logLines.push(msg);
}

// ── PNG 탐지 헬퍼 ──────────────────────────────────────────────────────────
const PNG_DATA_PREFIX = 'data:image/png;base64,';
const PNG_B64_PREFIX = 'iVBORw0KGgo';

function hasPng(s: string): boolean {
  return s.includes(PNG_DATA_PREFIX) || s.includes(PNG_B64_PREFIX);
}

function pngContext(s: string, label: string): string {
  const idx1 = s.indexOf(PNG_DATA_PREFIX);
  const idx2 = s.indexOf(PNG_B64_PREFIX);
  const idx = idx1 >= 0 && (idx2 < 0 || idx1 <= idx2) ? idx1 : idx2;
  const which = idx === idx1 ? PNG_DATA_PREFIX : PNG_B64_PREFIX;
  const before = s.slice(Math.max(0, idx - 80), idx);
  const after = s.slice(idx, idx + 80);
  return `  [${label}] offset=${idx} matched="${which.slice(0, 30)}" before=«${before}» after=«${after}»`;
}

// ── 결과 수집 ──────────────────────────────────────────────────────────────
interface Hit {
  section: string;
  detail: string;
}
const hits: Hit[] = [];

function recordHit(section: string, detail: string): void {
  hits.push({ section, detail });
  log(`  ✅ HIT [${section}]: ${detail}`);
}

const HEADLESS = process.env.HEADLESS === 'true';

// ── 메인 ──────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  console.log(`[설정] headless=${HEADLESS}`);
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

  // ── Section F: WebSocket 훅 ────────────────────────────────────────────
  log('\n=== [섹션 F] WebSocket 메시지 모니터링 시작 ===');
  page.on('websocket', (ws: WebSocket) => {
    log(`  [WS] 연결: ${ws.url()}`);
    ws.on('framesent', (frame) => {
      const payload = frame.payload.toString();
      if (hasPng(payload)) {
        recordHit('F', `WS sent url=${ws.url()} len=${payload.length}`);
        log(pngContext(payload, 'WS-sent'));
      }
    });
    ws.on('framereceived', (frame) => {
      const payload = frame.payload.toString();
      if (hasPng(payload)) {
        recordHit('F', `WS recv url=${ws.url()} len=${payload.length}`);
        log(pngContext(payload, 'WS-recv'));
      }
    });
  });

  // ── Section A: 네트워크 응답 캡처 ─────────────────────────────────────
  log('\n=== [섹션 A] 네트워크 응답 캡처 시작 ===');
  const MAX_BODY_BYTES = 10 * 1024 * 1024;

  const responseQueue: Response[] = [];
  page.on('response', (resp: Response) => {
    responseQueue.push(resp);
  });

  // ── 페이지 이동 ────────────────────────────────────────────────────────
  log(`[탐색] ${TARGET_URL}`);
  await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});

  // ── 캔버스 렌더링 폴링 (60초) ─────────────────────────────────────────
  log('\n[대기] 캔버스 렌더링 폴링 시작 (최대 60초)...');
  const pollStart = Date.now();
  let canvasFrameIdx = -1;

  while (Date.now() - pollStart < 60_000) {
    const frames = page.frames();
    for (let i = 0; i < frames.length; i++) {
      const ok = await frames[i].evaluate(`(function(){
        var c = document.querySelector('div.presentation-file-content canvas') || document.querySelector('canvas');
        return c ? (c.width > 0 && c.height > 0) : false;
      })()`).catch(() => false) as boolean;
      if (ok) {
        canvasFrameIdx = i;
        break;
      }
    }
    if (canvasFrameIdx >= 0) break;
    await page.waitForTimeout(1_000);
  }

  const elapsed = Math.round((Date.now() - pollStart) / 1000);
  if (canvasFrameIdx >= 0) {
    log(`[대기] 캔버스 확인 완료 (${elapsed}초, frame#${canvasFrameIdx})`);
  } else {
    log(`[대기] 60초 경과 — 캔버스 미확인, 현재 상태로 진단 진행`);
  }

  // ── Section A: 응답 분석 ──────────────────────────────────────────────
  log('\n=== [섹션 A] 네트워크 응답 분석 ===');
  const TEXT_CT = /text\/|application\/(json|javascript)|image\//;

  for (const resp of responseQueue) {
    const url = resp.url();
    const ct = resp.headers()['content-type'] ?? '';
    const rt = resp.request().resourceType();
    const clHeader = resp.headers()['content-length'];
    const clNum = clHeader ? parseInt(clHeader, 10) : NaN;

    if (!isNaN(clNum) && clNum > MAX_BODY_BYTES) {
      log(`  [A] SKIP (>10MB) ${url.slice(0, 100)} ct=${ct}`);
      continue;
    }

    if (!TEXT_CT.test(ct) && ct !== '') continue;

    let body: string;
    try {
      body = await resp.text();
    } catch {
      continue;
    }

    if (body.length > MAX_BODY_BYTES) {
      log(`  [A] SKIP body>10MB ${url.slice(0, 100)}`);
      continue;
    }

    if (hasPng(body)) {
      const detail = `url=${url.slice(0, 120)} ct=${ct} rt=${rt} bodyLen=${body.length}`;
      recordHit('A', detail);
      log(pngContext(body, 'A'));
    }
  }

  // ── Section B: DOM 속성 전체 프레임 ──────────────────────────────────
  log('\n=== [섹션 B] DOM 속성 검사 (전체 프레임) ===');
  const frames = page.frames();

  for (let fi = 0; fi < frames.length; fi++) {
    const frameLabel = fi === 0 ? 'main' : `frame#${fi}(${frames[fi].url().slice(0, 60)})`;
    const results = await frames[fi].evaluate(`(function(){
      var PNG_DATA = 'data:image/png;base64,';
      var PNG_B64 = 'iVBORw0KGgo';
      var hits = [];
      var all = document.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        var attrs = el.attributes;
        for (var j = 0; j < attrs.length; j++) {
          var v = attrs[j].value;
          if (v.indexOf(PNG_DATA) !== -1 || v.indexOf(PNG_B64) !== -1) {
            var path = [];
            var cur = el;
            while (cur && cur.tagName) { path.unshift(cur.tagName.toLowerCase()); cur = cur.parentElement; }
            hits.push({ tagPath: path.join('>'), attr: attrs[j].name, len: v.length, preview: v.slice(0, 60) });
          }
        }
      }
      return hits;
    })()`).catch(() => []) as Array<{ tagPath: string; attr: string; len: number; preview: string }>;

    for (const r of results) {
      recordHit('B', `frame=${frameLabel} tagPath=${r.tagPath} attr=${r.attr} len=${r.len} preview=${r.preview}`);
    }
    if (results.length === 0) {
      log(`  [B] frame=${frameLabel}: 없음`);
    }
  }

  // ── Section C: script/style/텍스트노드 ───────────────────────────────
  log('\n=== [섹션 C] script/style/텍스트노드 검사 (전체 프레임) ===');

  for (let fi = 0; fi < frames.length; fi++) {
    const frameLabel = fi === 0 ? 'main' : `frame#${fi}(${frames[fi].url().slice(0, 60)})`;
    const results = await frames[fi].evaluate(`(function(){
      var PNG_DATA = 'data:image/png;base64,';
      var PNG_B64 = 'iVBORw0KGgo';
      var hits = [];
      var tags = ['SCRIPT', 'STYLE'];
      for (var t = 0; t < tags.length; t++) {
        var els = document.querySelectorAll(tags[t]);
        for (var i = 0; i < els.length; i++) {
          var text = els[i].textContent || '';
          var idx1 = text.indexOf(PNG_DATA);
          var idx2 = text.indexOf(PNG_B64);
          if (idx1 !== -1 || idx2 !== -1) {
            var idx = idx1 >= 0 && (idx2 < 0 || idx1 <= idx2) ? idx1 : idx2;
            hits.push({ tag: tags[t], offset: idx, len: text.length, context: text.slice(Math.max(0,idx-40), idx+80) });
          }
        }
      }
      // text nodes via TreeWalker
      var walker = document.createTreeWalker(document.body || document.documentElement, 4);
      var node;
      while ((node = walker.nextNode())) {
        var v = node.nodeValue || '';
        var i1 = v.indexOf(PNG_DATA);
        var i2 = v.indexOf(PNG_B64);
        if (i1 !== -1 || i2 !== -1) {
          var ix = i1 >= 0 && (i2 < 0 || i1 <= i2) ? i1 : i2;
          hits.push({ tag: 'TEXT_NODE', offset: ix, len: v.length, context: v.slice(Math.max(0,ix-40), ix+80) });
        }
      }
      return hits;
    })()`).catch(() => []) as Array<{ tag: string; offset: number; len: number; context: string }>;

    for (const r of results) {
      recordHit('C', `frame=${frameLabel} tag=${r.tag} offset=${r.offset} len=${r.len} ctx=«${r.context}»`);
    }
    if (results.length === 0) {
      log(`  [C] frame=${frameLabel}: 없음`);
    }
  }

  // ── Section D: window 전역 상태 ───────────────────────────────────────
  log('\n=== [섹션 D] window 전역 상태 검사 (전체 프레임) ===');

  for (let fi = 0; fi < frames.length; fi++) {
    const frameLabel = fi === 0 ? 'main' : `frame#${fi}(${frames[fi].url().slice(0, 60)})`;
    const results = await frames[fi].evaluate(`(function(){
      var PNG_DATA = 'data:image/png;base64,';
      var PNG_B64 = 'iVBORw0KGgo';
      var hits = [];
      var keys = Object.getOwnPropertyNames(window);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var v;
        try { v = window[k]; } catch(e) { continue; }
        if (typeof v === 'string' && v.length > 1000) {
          if (v.indexOf(PNG_DATA) !== -1 || v.indexOf(PNG_B64) !== -1) {
            hits.push({ prop: k, len: v.length, preview: v.slice(0, 60) });
          }
        }
      }
      // document expandos
      var dkeys = Object.getOwnPropertyNames(document);
      for (var j = 0; j < dkeys.length; j++) {
        var dk = dkeys[j];
        var dv;
        try { dv = (document)[dk]; } catch(e) { continue; }
        if (typeof dv === 'string' && dv.length > 1000) {
          if (dv.indexOf(PNG_DATA) !== -1 || dv.indexOf(PNG_B64) !== -1) {
            hits.push({ prop: 'document.' + dk, len: dv.length, preview: dv.slice(0, 60) });
          }
        }
      }
      return hits;
    })()`).catch(() => []) as Array<{ prop: string; len: number; preview: string }>;

    for (const r of results) {
      recordHit('D', `frame=${frameLabel} prop=${r.prop} len=${r.len} preview=${r.preview}`);
    }
    if (results.length === 0) {
      log(`  [D] frame=${frameLabel}: 없음`);
    }
  }

  // ── Section E: canvas.toDataURL() ────────────────────────────────────
  log('\n=== [섹션 E] canvas.toDataURL() 추출 시도 ===');

  const canvasFrames = canvasFrameIdx >= 0 ? [canvasFrameIdx] : Array.from({ length: frames.length }, (_, i) => i);

  for (const fi of canvasFrames) {
    const frameLabel = fi === 0 ? 'main' : `frame#${fi}(${frames[fi].url().slice(0, 60)})`;
    const result = await frames[fi].evaluate(`(function(){
      var c = document.querySelector('div.presentation-file-content canvas') || document.querySelector('canvas');
      if (!c) return { found: false, error: null, len: 0, preview: '' };
      try {
        var d = c.toDataURL('image/png');
        return { found: true, error: null, len: d.length, preview: d.slice(0, 60) };
      } catch(e) {
        return { found: true, error: String(e), len: 0, preview: '' };
      }
    })()`).catch((e: unknown) => ({ found: false, error: String(e), len: 0, preview: '' })) as {
      found: boolean; error: string | null; len: number; preview: string;
    };

    if (!result.found) {
      log(`  [E] frame=${frameLabel}: canvas 없음`);
    } else if (result.error) {
      log(`  [E] frame=${frameLabel}: 오류 (CORS tainted?) — ${result.error}`);
      recordHit('E', `frame=${frameLabel} ERROR=${result.error}`);
    } else {
      log(`  [E] frame=${frameLabel}: toDataURL 성공 len=${result.len} preview=${result.preview}`);
      recordHit('E', `frame=${frameLabel} toDataURL OK len=${result.len}`);
    }
  }

  // ── 스크린샷 저장 ─────────────────────────────────────────────────────
  log('\n=== [저장] 스크린샷 ===');
  let screenshotSaved = false;

  if (canvasFrameIdx >= 0) {
    const canvasHandle = await frames[canvasFrameIdx].$('div.presentation-file-content canvas, canvas').catch(() => null);
    if (canvasHandle) {
      await canvasHandle.screenshot({ path: PNG_FILE }).catch(() => null);
      screenshotSaved = true;
      log(`  canvas 요소 스크린샷: ${PNG_FILE}`);
    }
  }

  if (!screenshotSaved) {
    await page.screenshot({ path: PNG_FILE }).catch(() => null);
    log(`  뷰포트 스크린샷: ${PNG_FILE}`);
  }

  // ── 최종 요약 ─────────────────────────────────────────────────────────
  log('\n════════════════════════════════════════════════════════');
  log('=== 최종 요약 ===');
  if (hits.length > 0) {
    log('✅ PNG 소스 발견:');
    for (const h of hits) {
      log(`  [섹션 ${h.section}] ${h.detail}`);
    }
  } else {
    log('❌ PNG 소스를 어떤 위치에서도 찾지 못했습니다.');
    log('   추가 확인 필요: IndexedDB, Service Worker, WASM 메모리, WebGL 텍스처');
  }
  log('════════════════════════════════════════════════════════');

  // ── 로그 파일 저장 ────────────────────────────────────────────────────
  fs.writeFileSync(LOG_FILE, logLines.join('\n') + '\n', 'utf-8');
  log(`\n[저장] 로그: ${LOG_FILE}`);

  // ── Enter 대기 (headless 아닐 때만) ──────────────────────────────────
  if (!HEADLESS) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    await new Promise<void>((resolve) => {
      rl.question('\nDevTools 확인 후 Enter 를 누르면 브라우저를 닫습니다...', () => {
        rl.close();
        resolve();
      });
    });
  }

  await browser.close();
}

main().catch((err: unknown) => {
  console.error('[오류]', err);
  process.exit(1);
});
