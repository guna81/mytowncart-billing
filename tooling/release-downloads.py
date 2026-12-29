"""Upload consistently named installers and checksums for README download links."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess


# Both macOS builds share one runner, so each must search only its own target folder.
MACOS_TARGETS = {"macos-arm64": "aarch64-apple-darwin", "macos-x64": "x86_64-apple-darwin"}


def search_root(platform: str) -> Path:
    if platform == "android":
        return Path("apps/android/android/app/build/outputs/apk")
    return Path("apps/desktop/src-tauri/target") / MACOS_TARGETS.get(platform, "")


def find_installer(root: Path, platform: str, extension: str) -> Path:
    if platform == "android":
        # Prefer a signed release APK when present, otherwise fall back to debug APK.
        release_apks = sorted(root.rglob("release/*-release.apk"))
        if len(release_apks) == 1:
            return release_apks[0]
        debug_apks = sorted(root.rglob("debug/*-debug.apk"))
        if len(debug_apks) == 1:
            return debug_apks[0]
        raise RuntimeError(
            f"Expected one Android APK under {root}, found release={release_apks} debug={debug_apks}"
        )

    matches = sorted(p for p in root.rglob(f"*{extension}") if "bundle" in p.parts)
    if len(matches) != 1:
        raise RuntimeError(f"Expected one {extension} installer, found {matches}")
    return matches[0]


def prepare(root: Path, output: Path, platform: str) -> list[Path]:
    extensions = {
        "windows-x64": [".exe", ".msi"],
        "macos-arm64": [".dmg"],
        "macos-x64": [".dmg"],
        "linux-x64": [".deb", ".AppImage"],
        "android": [".apk"],
    }[platform]
    output.mkdir(parents=True, exist_ok=True)
    assets = []
    tag = os.environ.get("RELEASE_TAG", "").strip()
    tag_prefix = f"-{tag}" if tag else ""
    for extension in extensions:
        source = find_installer(root, platform, extension)

        # Versioned installer filename: MyTownCart-Billing-vX.Y.Z-platform.ext
        if tag_prefix:
            dest_versioned = output / f"MyTownCart-Billing{tag_prefix}-{platform}{extension}"
            shutil.copy2(source, dest_versioned)
            assets.append(dest_versioned)

        # Stable unversioned filename: MyTownCart-Billing-platform.ext
        destination = output / f"MyTownCart-Billing-{platform}{extension}"
        shutil.copy2(source, destination)
        assets.append(destination)
    checksums = output / f"checksums-{platform}.txt"
    checksums.write_text("".join(
        f"{hashlib.sha256(asset.read_bytes()).hexdigest()}  {asset.name}\n" for asset in assets
    ))
    return [*assets, checksums]


if __name__ == "__main__":
    platform = os.environ["DOWNLOAD_PLATFORM"]
    assets = prepare(search_root(platform), Path("release-downloads"), platform)
    subprocess.run(["gh", "release", "upload", os.environ["RELEASE_TAG"],
                    *map(str, assets), "--clobber"], check=True)
