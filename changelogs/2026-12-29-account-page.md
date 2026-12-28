# Account page and merged settings tab

Date: 2026-12-29

Summary: the MyTownCart page is now "Account" with sign out and cloud storage; "Backup & data" and "App & system" are one "Data & app" tab.

## Changes

- `MyTownCartScreen.tsx`: hosted "Sign out" button and the cloud storage card (web and desktop).
- `HostedBackupPanel.tsx`, `DesktopCloudBackupSection.tsx`: sign out, signed-in name and storage card removed.
- `SettingsScreen.tsx`: three tabs; `?tab=backup` opens the merged tab; demo and reset sit at the bottom.
- `Layout.tsx`: person icon for Account.
- `i18n/en.ts`, `hi.ts`, `ta.ts`: new names and updated directions.
- Tests and docs updated to match.

## Follow-ups

- The route is still `#/mytowncart`.
