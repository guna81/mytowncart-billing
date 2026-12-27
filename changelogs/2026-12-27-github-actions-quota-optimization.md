# 2026-12-27 — GitHub Actions quota optimization (pre-private prep)

**Summary:** Reduced per-push CI and release GitHub Actions minute usage in `mytowncart-billing` ahead of switching the repository to private (where `macos-latest` costs 10× and `windows-latest` costs 2×).

## Changes

- `.github/workflows/ci.yml`
  - Added `paths-ignore` for `docs/**`, `changelogs/**`, and `**/*.md`.
  - Split the 3-OS matrix into two jobs:
    - `checks` (`ubuntu-latest`, 1×): runs `dorny/paths-filter@v3`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `build:hosted` once instead of 3×.
    - `desktop-windows` (`windows-latest`, 2×, required): runs `cargo test --locked` and `pnpm desktop:build` only when desktop/app/package files change.
  - Removed the informational `macos-latest` (60 billable min/push once private) and duplicate Linux desktop build from per-push CI.
- `.github/workflows/release.yml`
  - Combined `macos-arm64` and `macos-x64` into a single `build-macos` job on one `macos-latest` runner to avoid paying 2× setup/checkout/pnpm/web-build overhead.
  - Gated `build-macos` on `vars.SKIP_MACOS_RELEASE != 'true'` so macOS GitHub builds can be turned off with a single repository variable once the repo goes private (e.g. if building macOS installers locally or on a self-hosted Mac runner).
  - Updated `publish` `needs` and `if` so skipping `build-macos` does not block publishing the release.

## Follow-ups / Notes

- When flipping the repo to private in ~2 weeks, set repository variable `SKIP_MACOS_RELEASE=true` if you want to build/upload macOS `.dmg` files locally instead of spending ~80–90 billable min/release on `macos-latest`.
- Note on SignPath: SignPath Foundation's free tier is open-source only, so avoid enabling `SIGNPATH_ORGANIZATION_ID` on a private repo (and note `wait-for-completion: true` on `windows-latest` burns 2 billable min per minute of approval wait).
