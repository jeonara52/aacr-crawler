import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urljoin


SEARCH_URL_TEMPLATE = "https://cattendee.abstractsonline.com/meeting/{meeting}/search?query=@AllPosters~Yes&type=presentation"
STORAGE_STATE_PATH = Path.cwd() / "auth" / "storage-state.json"
OUTPUT_ROOT = Path.cwd() / "output"
USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
PRESENTATION_PATH_RE = re.compile(
    r"/meeting/(\d+)/Presentation/(\d+)(?:[/?#]|$)", re.IGNORECASE
)
LOGIN_MARKERS = ("login", "signin", "auth")
DEFAULT_SETTLE_MS = 2500
DEFAULT_STABLE_SCROLLS = 8
DEFAULT_MAX_SCROLLS = 300


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="AbstractsOnline poster presentation link scraper"
    )
    parser.add_argument("meeting", help="meeting id, e.g. 21436")
    parser.add_argument(
        "--mode",
        choices=("first5", "two-scrolls", "full"),
        default="first5",
        help="first5: current DOM 5 links, two-scrolls: scroll twice then collect, full: keep scrolling until done",
    )
    parser.add_argument("--url", help="override the default search URL")
    parser.add_argument(
        "--headless", action="store_true", help="run browser in headless mode"
    )
    parser.add_argument(
        "--settle-ms",
        type=int,
        default=DEFAULT_SETTLE_MS,
        help="wait after load/scroll in milliseconds",
    )
    parser.add_argument(
        "--stable-scrolls",
        type=int,
        default=DEFAULT_STABLE_SCROLLS,
        help="stop full mode after this many no-growth scrolls",
    )
    parser.add_argument(
        "--max-scrolls",
        type=int,
        default=DEFAULT_MAX_SCROLLS,
        help="hard cap for full-mode scroll attempts",
    )
    parser.add_argument("--output", help="output json path")
    return parser.parse_args()


def ensure_storage_state() -> Path:
    if not STORAGE_STATE_PATH.exists():
        raise SystemExit(
            f"[오류] 세션 파일 없음: {STORAGE_STATE_PATH}\n먼저 npx tsx scripts/login.ts 를 실행하세요."
        )
    return STORAGE_STATE_PATH


def ensure_playwright_import() -> Any:
    try:
        from playwright.sync_api import sync_playwright
    except ModuleNotFoundError as exc:
        raise SystemExit(
            "[오류] Python playwright 패키지가 설치되어 있지 않습니다.\n"
            "다음 명령으로 설치하세요:\n"
            "  python3 -m pip install playwright\n"
            "  python3 -m playwright install chromium"
        ) from exc
    return sync_playwright


def is_login_url(url: str) -> bool:
    lowered = url.lower()
    return any(marker in lowered for marker in LOGIN_MARKERS)


def normalize_presentation_link(
    href: str, base_url: str, expected_meeting: str
) -> dict[str, str] | None:
    absolute_url = urljoin(base_url, href)
    match = PRESENTATION_PATH_RE.search(absolute_url)
    if not match:
        return None

    meeting, presentation = match.groups()
    if meeting != expected_meeting:
        return None

    normalized_url = f"https://cattendee.abstractsonline.com/meeting/{meeting}/Presentation/{presentation}"
    return {
        "meeting": meeting,
        "presentation": presentation,
        "href": normalized_url,
    }


def dedupe_links(items: list[dict[str, str]]) -> list[dict[str, str]]:
    seen: set[str] = set()
    deduped: list[dict[str, str]] = []
    for item in items:
        key = f"{item['meeting']}:{item['presentation']}"
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
    return deduped


def print_progress(
    *,
    stage: str,
    current_count: int,
    expected_count: int | None,
    scroll_index: int | None = None,
    delta: int | None = None,
    stable_cycles: int | None = None,
) -> None:
    parts = [f"[진행] stage={stage}"]
    if scroll_index is not None:
        parts.append(f"scroll={scroll_index}")
    parts.append(f"count={current_count}")
    if expected_count is not None:
        parts.append(f"expected={expected_count}")
    if delta is not None:
        parts.append(f"delta={delta}")
    if stable_cycles is not None:
        parts.append(f"stable={stable_cycles}")
    print(" ".join(parts))


def parse_expected_count(page: Any) -> int | None:
    text = page.evaluate(
        r"""() => {
            const selectors = ['.result-label', '.result-meta', 'body'];
            for (const selector of selectors) {
                const node = selector === 'body' ? document.body : document.querySelector(selector);
                const text = node?.innerText;
                if (!text) continue;
                const match = text.match(/([\d,]+)\s+records\s+found/i);
                if (match) return match[1];
            }
            return null;
        }"""
    )

    if not text:
        return None

    try:
        return int(str(text).replace(",", ""))
    except ValueError:
        return None


def extract_loaded_links(page: Any, meeting: str) -> list[dict[str, str]]:
    hrefs = page.evaluate(
        """() => Array.from(document.querySelectorAll('.result.gallery-item.card'))
            .map((card) => {
                const thumbnail = card.querySelector('img.thumbnail');
                const src = thumbnail?.getAttribute('src')?.trim() ?? '';
                if (!src) {
                    return null;
                }

                const anchor = card.querySelector('a[href*="/Presentation/"]');
                const href = anchor?.getAttribute('href');
                return typeof href === 'string' && href.length > 0 ? href : null;
            })
            .filter((href) => typeof href === 'string' && href.length > 0)"""
    )

    links: list[dict[str, str]] = []
    for href in hrefs:
        if not isinstance(href, str):
            continue
        normalized = normalize_presentation_link(href, page.url, meeting)
        if normalized:
            links.append(normalized)
    return dedupe_links(links)


def wait_for_initial_results(page: Any, settle_ms: int) -> None:
    page.wait_for_load_state("domcontentloaded")
    try:
        page.wait_for_load_state("networkidle", timeout=15_000)
    except Exception:
        pass
    page.wait_for_timeout(settle_ms)


def scroll_once(page: Any, settle_ms: int) -> dict[str, int]:
    viewport_height = int(page.evaluate("() => window.innerHeight || 900"))
    scroll_step = max(viewport_height * 2, 1800)
    sub_wait_ms = max(settle_ms // 3, 250)
    before_height = page.evaluate("() => document.body.scrollHeight")
    for _ in range(4):
        page.evaluate("(distance) => window.scrollBy(0, distance)", scroll_step)
        page.wait_for_timeout(sub_wait_ms)
    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
    page.wait_for_timeout(settle_ms)
    try:
        page.wait_for_load_state("networkidle", timeout=7_500)
    except Exception:
        pass
    page.wait_for_timeout(settle_ms)
    after_height = page.evaluate("() => document.body.scrollHeight")
    return {"before_height": int(before_height), "after_height": int(after_height)}


def collect_first5(
    page: Any, meeting: str
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    links = extract_loaded_links(page, meeting)
    expected_count = parse_expected_count(page)
    print_progress(
        stage="first5", current_count=len(links), expected_count=expected_count
    )
    limited = links[:5]
    return limited, {
        "stage": "first5",
        "loaded_link_count": len(links),
        "returned_link_count": len(limited),
        "scrolls_performed": 0,
    }


def collect_two_scrolls(
    page: Any, meeting: str, settle_ms: int
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    history: list[dict[str, int]] = []
    links = extract_loaded_links(page, meeting)
    expected_count = parse_expected_count(page)
    print_progress(
        stage="two-scrolls", current_count=len(links), expected_count=expected_count
    )
    for scroll_index in range(2):
        history.append(scroll_once(page, settle_ms))
        before_count = len(links)
        links = dedupe_links(links + extract_loaded_links(page, meeting))
        print_progress(
            stage="two-scrolls",
            scroll_index=scroll_index + 1,
            current_count=len(links),
            expected_count=expected_count,
            delta=len(links) - before_count,
        )
    return links, {
        "stage": "two-scrolls",
        "loaded_link_count": len(links),
        "returned_link_count": len(links),
        "scrolls_performed": 2,
        "scroll_history": history,
    }


def collect_full(
    page: Any, meeting: str, settle_ms: int, stable_scrolls: int, max_scrolls: int
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    expected_count = parse_expected_count(page)
    all_links = extract_loaded_links(page, meeting)
    stable_cycles = 0
    scroll_history: list[dict[str, int]] = []

    print_progress(
        stage="full", current_count=len(all_links), expected_count=expected_count
    )

    for scroll_index in range(max_scrolls):
        if expected_count is not None and len(all_links) >= expected_count:
            break

        before_count = len(all_links)
        scroll_info = scroll_once(page, settle_ms)
        all_links = dedupe_links(all_links + extract_loaded_links(page, meeting))
        after_count = len(all_links)
        scroll_history.append(
            {
                "index": scroll_index + 1,
                "before_count": before_count,
                "after_count": after_count,
                **scroll_info,
            }
        )

        if after_count == before_count:
            stable_cycles += 1
        else:
            stable_cycles = 0

        print_progress(
            stage="full",
            scroll_index=scroll_index + 1,
            current_count=after_count,
            expected_count=expected_count,
            delta=after_count - before_count,
            stable_cycles=stable_cycles,
        )

        if stable_cycles >= stable_scrolls:
            break

    return all_links, {
        "stage": "full",
        "loaded_link_count": len(all_links),
        "returned_link_count": len(all_links),
        "scrolls_performed": len(scroll_history),
        "stable_scrolls_reached": stable_cycles,
        "expected_count": expected_count,
        "scroll_history": scroll_history,
    }


def resolve_output_path(meeting: str, mode: str, output_arg: str | None) -> Path:
    if output_arg:
        return Path(output_arg)

    meeting_dir = OUTPUT_ROOT / meeting
    filename = "links.json" if mode == "full" else f"links-{mode}.json"
    return meeting_dir / filename


def save_output(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def build_payload(
    meeting: str,
    source_url: str,
    mode: str,
    metadata: dict[str, Any],
    links: list[dict[str, str]],
) -> dict[str, Any]:
    return {
        "meeting": meeting,
        "source_url": source_url,
        "mode": mode,
        "expected_count": metadata.get("expected_count"),
        "collected_count": len(links),
        "metadata": metadata,
        "presentations": links,
    }


def main() -> None:
    args = parse_args()
    storage_state_path = ensure_storage_state()
    sync_playwright = ensure_playwright_import()
    source_url = args.url or SEARCH_URL_TEMPLATE.format(meeting=args.meeting)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=args.headless,
            args=["--disable-blink-features=AutomationControlled"],
        )
        context = browser.new_context(
            storage_state=str(storage_state_path),
            user_agent=USER_AGENT,
            viewport={"width": 1440, "height": 900},
            locale="en-US",
            timezone_id="America/Los_Angeles",
            extra_http_headers={"Accept-Language": "en-US,en;q=0.9"},
        )
        context.add_init_script(
            """() => {
                Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
            }"""
        )
        page = context.new_page()

        print(f"[수집] {source_url}")
        page.goto(source_url, wait_until="domcontentloaded")
        wait_for_initial_results(page, args.settle_ms)

        if is_login_url(page.url):
            browser.close()
            raise SystemExit(
                "[오류] 세션이 만료되었습니다. npx tsx scripts/login.ts 를 다시 실행하세요."
            )

        if args.mode == "first5":
            links, metadata = collect_first5(page, args.meeting)
        elif args.mode == "two-scrolls":
            links, metadata = collect_two_scrolls(page, args.meeting, args.settle_ms)
        else:
            links, metadata = collect_full(
                page,
                args.meeting,
                args.settle_ms,
                args.stable_scrolls,
                args.max_scrolls,
            )

        expected_count = parse_expected_count(page)
        metadata.setdefault("expected_count", expected_count)
        payload = build_payload(args.meeting, source_url, args.mode, metadata, links)
        output_path = resolve_output_path(args.meeting, args.mode, args.output)
        save_output(output_path, payload)

        print(f"[정보] expected_count={payload['expected_count']}")
        print(f"[정보] collected_count={payload['collected_count']}")
        print(f"[정보] output={output_path}")
        for item in links[:10]:
            print(f"[링크] {item['href']}")

        browser.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n[중단] 사용자에 의해 종료되었습니다.", file=sys.stderr)
        raise SystemExit(130)
