# 2026-12-29: macOS release downloads

Fixed the release script that left the Mac installers without their download names, and restored the Mac downloads for v0.1.14.

## Changes
- `tooling/release-downloads.py`: each macOS upload now searches only its own architecture's target folder.
- `tooling/test_release_downloads.py` (new): covers that case. Run with `python3 -m unittest discover -s tooling`.
- `README.md`: download links now point to billing.mytowncart.com; AppImage link and pinned versions removed.
- v0.1.14 release: uploaded the renamed Mac installers and checksums, then redeployed the site.

## Follow-ups
- Releases tagged before this fix will still fail the same way.
- The repo goes private on 2027-01-10; redeploy the site and re-test downloads then.

## Also in this commit (hosted web app)
- `HostedGate.tsx`: demo banner and backup-overdue notice sit above the mobile bottom bar; the notice can be dismissed and has a "Back up now" button.
- `cloudBackup.ts`: backs up on launch and when the tab becomes visible again.
