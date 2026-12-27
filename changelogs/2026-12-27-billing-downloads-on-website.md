# 2026-12-27: downloads and update checks move to billing.mytowncart.com

Summary: first two stages of making the repo private. Deployed to main on 2026-12-27.

## Changes
- pages.yml: deploys to Cloudflare Pages with the latest installers in /downloads/.
- release.yml: passes secrets to the site deploy.
- site/download/index.html: links to /downloads/; AppImage removed (over the 25 MiB limit).
- site/_headers: lets the desktop app read release.json.
- updateCheck.ts (and tests), tauri.conf.json: update check reads billing.mytowncart.com.
- README.md: privacy wording.

## Follow-ups
- Add secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID before pushing to main.
- Release, test updating from 0.1.11 on Windows, wait 14 days, then make the repo private.
- Update docs/RELEASING.md and DECISIONS.md.
