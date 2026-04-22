.PHONY: help preinstall setup env login download download-debug scrape-links scrape-links-first5 scrape-links-two-scrolls download-batch download-batch-debug pre-commit-install pre-commit-run

help:
	@printf "Available targets:\n"
	@printf "  make preinstall                              # install npm deps and Playwright browser\n"
	@printf "  make setup                                   # preinstall + create .env if missing\n"
	@printf "  make login                                   # save login session\n"
	@printf "  make download MEETING=21436 PRESENTATION=3389\n"
	@printf "  make download-debug MEETING=21436 PRESENTATION=3389\n"
	@printf "  make scrape-links MEETING=21436              # collect all poster links\n"
	@printf "  make scrape-links-first5 MEETING=21436       # test first 5 links\n"
	@printf "  make scrape-links-two-scrolls MEETING=21436  # test after two scrolls\n"
	@printf "  make download-batch MEETING=21436            # sequential batch download with resume\n"
	@printf "  make download-batch-debug MEETING=21436      # batch download with browser visible\n"
	@printf "  make pre-commit-install                      # install git hook\n"
	@printf "  make pre-commit-run                          # run hooks for all files\n"

preinstall:
	npm install
	npx playwright install chromium
	python3 -m venv .venv
	./.venv/bin/python -m pip install playwright
	./.venv/bin/python -m playwright install chromium

env:
	@if [ ! -f .env ]; then cp .env.example .env; fi

setup: preinstall env

login:
	npm run login

download:
	@if [ -z "$(MEETING)" ] || [ -z "$(PRESENTATION)" ]; then \
		printf "Usage: make download MEETING=<meeting> PRESENTATION=<presentation>\n"; \
		exit 1; \
	fi
	npm run download -- $(MEETING) $(PRESENTATION)

download-debug:
	@if [ -z "$(MEETING)" ] || [ -z "$(PRESENTATION)" ]; then \
		printf "Usage: make download-debug MEETING=<meeting> PRESENTATION=<presentation>\n"; \
		exit 1; \
	fi
	HEADLESS=false npm run download -- $(MEETING) $(PRESENTATION)

scrape-links:
	@if [ -z "$(MEETING)" ]; then \
		printf "Usage: make scrape-links MEETING=<meeting>\n"; \
		exit 1; \
	fi
	./.venv/bin/python scripts/scrape-links.py $(MEETING) --mode full --headless

scrape-links-first5:
	@if [ -z "$(MEETING)" ]; then \
		printf "Usage: make scrape-links-first5 MEETING=<meeting>\n"; \
		exit 1; \
	fi
	./.venv/bin/python scripts/scrape-links.py $(MEETING) --mode first5 --headless

scrape-links-two-scrolls:
	@if [ -z "$(MEETING)" ]; then \
		printf "Usage: make scrape-links-two-scrolls MEETING=<meeting>\n"; \
		exit 1; \
	fi
	./.venv/bin/python scripts/scrape-links.py $(MEETING) --mode two-scrolls --headless

download-batch:
	@if [ -z "$(MEETING)" ]; then \
		printf "Usage: make download-batch MEETING=<meeting>\n"; \
		exit 1; \
	fi
	python3 scripts/download-batch.py $(MEETING)

download-batch-debug:
	@if [ -z "$(MEETING)" ]; then \
		printf "Usage: make download-batch-debug MEETING=<meeting>\n"; \
		exit 1; \
	fi
	python3 scripts/download-batch.py $(MEETING) --headful

pre-commit-install:
	pre-commit install

pre-commit-run:
	pre-commit run --all-files
