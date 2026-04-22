import argparse
import json
import subprocess
import sys
from datetime import datetime, UTC
from pathlib import Path
from typing import Any


OUTPUT_ROOT = Path.cwd() / "output"
DOWNLOAD_SCRIPT = Path.cwd() / "scripts" / "download.ts"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run download.ts sequentially from links.json with resume support"
    )
    parser.add_argument("meeting", help="meeting id, e.g. 21436")
    parser.add_argument("--links", help="override links.json path")
    parser.add_argument(
        "--start-index", type=int, default=0, help="start index override"
    )
    parser.add_argument(
        "--limit", type=int, help="only process this many items from start index"
    )
    parser.add_argument(
        "--headful", action="store_true", help="run download.ts with HEADLESS=false"
    )
    parser.add_argument(
        "--retry-failed",
        action="store_true",
        help="retry items recorded as failed in progress file",
    )
    return parser.parse_args()


def now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def ensure_links_file(path: Path) -> Path:
    if not path.exists():
        raise SystemExit(f"[오류] 링크 파일 없음: {path}")
    return path


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def print_progress(
    *,
    stage: str,
    current: int,
    total: int,
    presentation: str | None = None,
    completed: int | None = None,
    failed: int | None = None,
    skipped: int | None = None,
) -> None:
    parts = [f"[진행] stage={stage}", f"current={current}", f"total={total}"]
    if presentation:
        parts.append(f"presentation={presentation}")
    if completed is not None:
        parts.append(f"completed={completed}")
    if failed is not None:
        parts.append(f"failed={failed}")
    if skipped is not None:
        parts.append(f"skipped={skipped}")
    print(" ".join(parts))


def get_progress_path(meeting: str) -> Path:
    return OUTPUT_ROOT / meeting / "download-progress.json"


def load_progress(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {
            "meeting": None,
            "links_file": None,
            "total": 0,
            "last_attempted_index": None,
            "last_completed_index": None,
            "completed_presentations": [],
            "failed_presentations": [],
            "updated_at": None,
        }
    return load_json(path)


def update_progress(
    progress: dict[str, Any],
    *,
    meeting: str,
    links_file: Path,
    total: int,
    attempted_index: int | None = None,
    completed_index: int | None = None,
    completed_presentation: str | None = None,
    failed_presentation: str | None = None,
) -> dict[str, Any]:
    progress["meeting"] = meeting
    progress["links_file"] = str(links_file)
    progress["total"] = total
    progress["updated_at"] = now_iso()

    if attempted_index is not None:
        progress["last_attempted_index"] = attempted_index
    if completed_index is not None:
        progress["last_completed_index"] = completed_index
    if (
        completed_presentation
        and completed_presentation not in progress["completed_presentations"]
    ):
        progress["completed_presentations"].append(completed_presentation)
    if (
        failed_presentation
        and failed_presentation not in progress["failed_presentations"]
    ):
        progress["failed_presentations"].append(failed_presentation)
    if (
        completed_presentation
        and completed_presentation in progress["failed_presentations"]
    ):
        progress["failed_presentations"].remove(completed_presentation)

    return progress


def get_png_path(meeting: str, presentation: str) -> Path:
    return OUTPUT_ROOT / meeting / f"{presentation}.png"


def build_command(meeting: str, presentation: str) -> list[str]:
    return ["npx", "tsx", str(DOWNLOAD_SCRIPT), meeting, presentation]


def run_download(meeting: str, presentation: str, headful: bool) -> int:
    command = build_command(meeting, presentation)
    env = None
    if headful:
        env = dict(**__import__("os").environ, HEADLESS="false")
    completed = subprocess.run(command, cwd=Path.cwd(), env=env)
    return completed.returncode


def build_work_items(
    presentations: list[dict[str, Any]],
    *,
    start_index: int,
    limit: int | None,
    retry_failed: bool,
    failed_presentations: set[str],
) -> list[tuple[int, dict[str, Any]]]:
    indexed = list(enumerate(presentations))
    if retry_failed:
        indexed = [
            item
            for item in indexed
            if str(item[1].get("presentation")) in failed_presentations
        ]
    else:
        indexed = [item for item in indexed if item[0] >= start_index]

    if limit is not None:
        indexed = indexed[:limit]
    return indexed


def main() -> None:
    args = parse_args()
    links_path = ensure_links_file(
        Path(args.links) if args.links else OUTPUT_ROOT / args.meeting / "links.json"
    )
    payload = load_json(links_path)
    presentations = payload.get("presentations")

    if not isinstance(presentations, list):
        raise SystemExit(f"[오류] presentations 배열이 없습니다: {links_path}")

    progress_path = get_progress_path(args.meeting)
    progress = load_progress(progress_path)
    failed_presentations = {
        str(item) for item in progress.get("failed_presentations", [])
    }

    default_start_index = 0
    if (
        progress.get("last_completed_index") is not None
        and not args.retry_failed
        and args.start_index == 0
    ):
        default_start_index = int(progress["last_completed_index"]) + 1
    start_index = max(args.start_index, default_start_index)

    work_items = build_work_items(
        presentations,
        start_index=start_index,
        limit=args.limit,
        retry_failed=args.retry_failed,
        failed_presentations=failed_presentations,
    )

    print(f"[정보] links={links_path}")
    print(
        f"[정보] total={len(presentations)} work_items={len(work_items)} start_index={start_index}"
    )
    print(f"[정보] progress={progress_path}")

    completed_count = 0
    failed_count = 0
    skipped_count = 0
    print_progress(
        stage="batch-start",
        current=0,
        total=len(work_items),
        completed=completed_count,
        failed=failed_count,
        skipped=skipped_count,
    )

    for order, (index, item) in enumerate(work_items, start=1):
        meeting = str(item.get("meeting") or args.meeting)
        presentation = str(item.get("presentation") or "")
        if not presentation:
            print(f"[오류] presentation 값이 비어있습니다. index={index}")
            raise SystemExit(1)

        png_path = get_png_path(meeting, presentation)
        if png_path.exists():
            skipped_count += 1
            print(f"[건너뜀] [{order}/{len(work_items)}] 이미 존재: {presentation}")
            print_progress(
                stage="batch-skip",
                current=order,
                total=len(work_items),
                presentation=presentation,
                completed=completed_count,
                failed=failed_count,
                skipped=skipped_count,
            )
            update_progress(
                progress,
                meeting=meeting,
                links_file=links_path,
                total=len(presentations),
                attempted_index=index,
                completed_index=index,
                completed_presentation=presentation,
            )
            save_json(progress_path, progress)
            continue

        print_progress(
            stage="batch-download",
            current=order,
            total=len(work_items),
            presentation=presentation,
            completed=completed_count,
            failed=failed_count,
            skipped=skipped_count,
        )
        update_progress(
            progress,
            meeting=meeting,
            links_file=links_path,
            total=len(presentations),
            attempted_index=index,
        )
        save_json(progress_path, progress)

        return_code = run_download(meeting, presentation, args.headful)
        if return_code != 0:
            failed_count += 1
            print(
                f"[오류] 다운로드 실패: presentation={presentation} exit_code={return_code}"
            )
            print_progress(
                stage="batch-failed",
                current=order,
                total=len(work_items),
                presentation=presentation,
                completed=completed_count,
                failed=failed_count,
                skipped=skipped_count,
            )
            update_progress(
                progress,
                meeting=meeting,
                links_file=links_path,
                total=len(presentations),
                attempted_index=index,
                failed_presentation=presentation,
            )
            save_json(progress_path, progress)
            continue

        completed_count += 1
        print(f"[완료] [{order}/{len(work_items)}] presentation={presentation}")
        print_progress(
            stage="batch-complete",
            current=order,
            total=len(work_items),
            presentation=presentation,
            completed=completed_count,
            failed=failed_count,
            skipped=skipped_count,
        )
        update_progress(
            progress,
            meeting=meeting,
            links_file=links_path,
            total=len(presentations),
            completed_index=index,
            completed_presentation=presentation,
        )
        save_json(progress_path, progress)

    print("[완료] 배치 다운로드 종료")
    print_progress(
        stage="batch-finished",
        current=len(work_items),
        total=len(work_items),
        completed=completed_count,
        failed=failed_count,
        skipped=skipped_count,
    )


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n[중단] 사용자에 의해 종료되었습니다.", file=sys.stderr)
        raise SystemExit(130)
