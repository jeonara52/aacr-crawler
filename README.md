# crawler-demo

AbstractsOnline 발표 페이지에서 캔버스 PNG를 다운로드하는 크롤러입니다.

## 빠른 시작

```bash
make setup
make login
make download MEETING=21436 PRESENTATION=3389
./.venv/bin/python scripts/scrape-links.py 21436 --mode full --headless
python3 scripts/download-batch.py 21436
```

- `make preinstall`: npm 의존성과 Playwright Chromium 브라우저 설치
- `make setup`: `preinstall` 실행 후 `.env`가 없으면 `.env.example`을 복사

`.env`에는 아래 값을 넣어야 합니다.

| 변수 | 설명 |
|------|------|
| `ABSTRACTS_REG_NUMBER` | 등록번호 (7자리 숫자) |
| `ABSTRACTS_LAST_NAME` | 성 (Last Name) |

> `.env`, `auth/storage-state.json`, `output/`은 로컬 전용입니다. 커밋하지 마세요.

## 주요 명령어

| 명령어 | 설명 |
|---|---|
| `make preinstall` | npm 패키지 + Playwright Chromium 설치 |
| `make setup` | 초기 설정 전체 실행 |
| `make login` | 로그인 세션 저장 (`auth/storage-state.json`) |
| `make download MEETING=21436 PRESENTATION=3389` | PNG 다운로드 |
| `make download-debug MEETING=21436 PRESENTATION=3389` | 브라우저를 띄운 상태로 다운로드 |
| `./.venv/bin/python scripts/scrape-links.py 21436 --mode full --headless` | 포스터 검색 결과 전체 링크 수집 (`output/21436/links.json`) |
| `python3 scripts/download-batch.py 21436` | `links.json`을 읽어 순차 다운로드, 중단 후 재개 지원 |
| `make pre-commit-install` | git pre-commit hook 설치 |
| `make pre-commit-run` | 모든 파일에 pre-commit 실행 |

로그인 시 브라우저가 열리며 자동 로그인을 시도합니다. 실패하면 수동 로그인 후 터미널에서 Enter를 누르면 됩니다.

다운로드 결과는 `output/{meeting}/{presentation}.png`에 저장됩니다.

## 대량 다운로드 흐름

1. 링크 수집

```bash
./.venv/bin/python scripts/scrape-links.py 21436 --mode full --headless
```

- 결과 파일: `output/21436/links.json`
- 테스트용으로는 아래 모드도 사용할 수 있습니다.
  - `--mode first5`: 현재 DOM 기준 5개 링크만 추출
  - `--mode two-scrolls`: 스크롤 2회 후 현재까지 로드된 링크 추출
- 현재는 검색 결과 카드의 `img.thumbnail` `src`가 비어 있으면 해당 발표 링크를 수집에서 제외합니다.
- 썸네일이 비어 있어도 실제 다운로드 가능한 예외 케이스가 있을 수 있지만, 현재 기본 정책은 보수적으로 제외하는 쪽입니다.

2. 배치 다운로드

```bash
python3 scripts/download-batch.py 21436
```

- 입력 파일: `output/21436/links.json`
- 진행 상태 파일: `output/21436/download-progress.json`
- 이미 존재하는 `output/21436/{presentation}.png` 파일은 자동으로 건너뜁니다.
- 중간에 중단돼도 다시 같은 명령을 실행하면 이어서 진행합니다.

유용한 옵션:

- `python3 scripts/download-batch.py 21436 --limit 3`: 앞에서부터 3개만 테스트
- `python3 scripts/download-batch.py 21436 --headful`: 브라우저를 띄운 상태로 다운로드
- `python3 scripts/download-batch.py 21436 --retry-failed`: progress 파일에 기록된 실패 항목만 재시도

## pre-commit

`pre-commit`이 설치되어 있어야 합니다.

```bash
pip install pre-commit
make pre-commit-install
make pre-commit-run
```
