.PHONY: help preinstall setup env login download download-debug pre-commit-install pre-commit-run

help:
	@printf "Available targets:\n"
	@printf "  make preinstall                              # install npm deps and Playwright browser\n"
	@printf "  make setup                                   # preinstall + create .env if missing\n"
	@printf "  make login                                   # save login session\n"
	@printf "  make download MEETING=21436 PRESENTATION=3389\n"
	@printf "  make download-debug MEETING=21436 PRESENTATION=3389\n"
	@printf "  make pre-commit-install                      # install git hook\n"
	@printf "  make pre-commit-run                          # run hooks for all files\n"

preinstall:
	npm install
	npx playwright install chromium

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

pre-commit-install:
	pre-commit install

pre-commit-run:
	pre-commit run --all-files
