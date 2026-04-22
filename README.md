# crawler-demo

AbstractsOnline 발표 페이지에서 캔버스 PNG를 다운로드하는 크롤러입니다.

## 빠른 시작

```bash
make setup
make login
make scrape-links-first5 MEETING=21436
make scrape-links-two-scrolls MEETING=21436
make scrape-links MEETING=21436
make download-batch MEETING=21436
make scrape-and-download MEETING=21436
make download MEETING=21436 PRESENTATION=3389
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
| `make scrape-links-first5 MEETING=21436` | 현재 화면 기준 5개 링크만 테스트 수집 |
| `make scrape-links-two-scrolls MEETING=21436` | 스크롤 2회 후 현재까지의 링크 수집 |
| `make scrape-links MEETING=21436` | 포스터 검색 결과 전체 링크 수집 (`output/21436/links.json`) |
| `make download-batch MEETING=21436` | `links.json`을 읽어 순차 다운로드, 중단 후 재개 지원 |
| `make download-batch-debug MEETING=21436` | 배치 다운로드를 브라우저 표시 상태로 실행 |
| `make scrape-and-download MEETING=21436` | 링크 전체 수집 후 해당 미팅의 프레젠테이션을 순차 다운로드 |
| `make download MEETING=21436 PRESENTATION=3389` | PNG 다운로드 |
| `make download-debug MEETING=21436 PRESENTATION=3389` | 브라우저를 띄운 상태로 다운로드 |
| `make pre-commit-install` | git pre-commit hook 설치 |
| `make pre-commit-run` | 모든 파일에 pre-commit 실행 |

로그인 시 브라우저가 열리며 자동 로그인을 시도합니다. 실패하면 수동 로그인 후 터미널에서 Enter를 누르면 됩니다.

다운로드 결과는 `output/{meeting}/{presentation}.png`에 저장됩니다.

## pre-commit

`pre-commit`이 설치되어 있어야 합니다.

```bash
pip install pre-commit
make pre-commit-install
make pre-commit-run
```
