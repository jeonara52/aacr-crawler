import { chromium } from 'playwright';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

dotenv.config();

const TEST_URL = 'https://cattendee.abstractsonline.com/meeting/21436/Presentation/3389';
const STORAGE_PATH = path.join(process.cwd(), 'auth', 'storage-state.json');

// 로그인 폼 자동 입력 시도 (일반적인 셀렉터 패턴 사용)
async function tryAutoFill(page: import('playwright').Page, regNumber: string, lastName: string): Promise<boolean> {
  const regSelectors = [
    'input[name*="reg" i]',
    'input[id*="reg" i]',
    'input[placeholder*="reg" i]',
    'input[aria-label*="reg" i]',
  ];
  const lastNameSelectors = [
    'input[name*="last" i]',
    'input[id*="last" i]',
    'input[placeholder*="last" i]',
    'input[aria-label*="last" i]',
    'input[name*="lname" i]',
  ];
  const submitSelectors = ['button[type=submit]', 'input[type=submit]', 'button:has-text("Sign in")', 'button:has-text("Log in")', 'button:has-text("Login")', 'button:has-text("Submit")'];

  let regFilled = false;
  for (const sel of regSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
      await el.fill(regNumber);
      regFilled = true;
      console.log(`[자동] 등록번호 입력: ${sel}`);
      break;
    }
  }
  // 폴백: 첫 번째 보이는 text/number/numeric 입력 필드
  if (!regFilled) {
    const fallback = page.locator('input[type="text"], input[type="number"], input[inputmode="numeric"]').first();
    if (await fallback.isVisible({ timeout: 2000 }).catch(() => false)) {
      await fallback.fill(regNumber);
      regFilled = true;
      console.log('[자동] 등록번호 입력: 폴백 (첫 번째 텍스트/숫자 입력 필드)');
    }
  }
  if (!regFilled) return false;

  let lastNameFilled = false;
  for (const sel of lastNameSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
      await el.fill(lastName);
      lastNameFilled = true;
      console.log(`[자동] 성(Last Name) 입력: ${sel}`);
      break;
    }
  }
  // 폴백: 페이지의 두 번째 보이는 텍스트 입력 필드
  if (!lastNameFilled) {
    const allText = page.locator('input[type="text"]');
    const count = await allText.count();
    for (let i = 1; i < count; i++) {
      const el = allText.nth(i);
      if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
        await el.fill(lastName);
        lastNameFilled = true;
        console.log(`[자동] 성(Last Name) 입력: 폴백 (두 번째 텍스트 입력 필드, index=${i})`);
        break;
      }
    }
  }
  if (!lastNameFilled) return false;

  for (const sel of submitSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
      await el.click();
      console.log(`[자동] 제출 버튼 클릭: ${sel}`);
      break;
    }
  }

  // 로그인 후 페이지 이동 대기
  await page.waitForNavigation({ timeout: 15000 }).catch(() => {});
  return true;
}

async function waitForEnter(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question('[수동] 브라우저에서 로그인을 완료한 후 Enter를 누르세요...', () => {
      rl.close();
      resolve();
    });
  });
}

async function main() {
  const regNumber = process.env.ABSTRACTS_REG_NUMBER ?? '';
  const lastName = process.env.ABSTRACTS_LAST_NAME ?? '';

  fs.mkdirSync(path.dirname(STORAGE_PATH), { recursive: true });

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  console.log(`[로그인] ${TEST_URL} 로 이동 중...`);
  await page.goto(TEST_URL, { waitUntil: 'domcontentloaded' });

  // 로그인 페이지로 리다이렉트 됐는지 확인
  const currentUrl = page.url();
  const isLoginPage = currentUrl.includes('login') || currentUrl.includes('signin') || currentUrl.includes('auth');

  if (isLoginPage && regNumber && lastName) {
    console.log('[자동] 로그인 페이지 감지, 자동 입력 시도...');
    const success = await tryAutoFill(page, regNumber, lastName);
    if (success) {
      console.log('[자동] 자동 로그인 완료');
    } else {
      console.log('[자동] 자동 입력 실패 → 수동 모드로 전환');
      await waitForEnter();
    }
  } else if (isLoginPage) {
    console.log('[수동] .env에 자격증명 없음 → 수동 로그인 필요');
    await waitForEnter();
  } else {
    console.log('[정보] 로그인 페이지가 아님 — 이미 로그인 상태이거나 다른 페이지');
    await waitForEnter();
  }

  await context.storageState({ path: STORAGE_PATH });
  console.log(`[완료] 세션 저장: ${STORAGE_PATH}`);

  await browser.close();
}

main().catch((err) => {
  console.error('[오류]', err);
  process.exit(1);
});
