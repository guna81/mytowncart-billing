"""Run with: python3 -m unittest discover -s tooling"""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location(
    "release_downloads", Path(__file__).with_name("release-downloads.py"))
release_downloads = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release_downloads)


class MacosInstallersTest(unittest.TestCase):
    def test_each_architecture_picks_its_own_dmg(self):
        with tempfile.TemporaryDirectory() as tmp:
            previous = os.getcwd()
            os.chdir(tmp)
            try:
                for platform, target in release_downloads.MACOS_TARGETS.items():
                    bundle = Path("apps/desktop/src-tauri/target", target, "release/bundle/dmg")
                    bundle.mkdir(parents=True)
                    (bundle / f"{platform}.dmg").write_text(platform)
                with mock.patch.dict(os.environ, {"RELEASE_TAG": "v1.0.0"}):
                    for platform in release_downloads.MACOS_TARGETS:
                        release_downloads.prepare(
                            release_downloads.search_root(platform), Path("out"), platform)
                        built = Path("out", f"MyTownCart-Billing-v1.0.0-{platform}.dmg")
                        self.assertEqual(built.read_text(), platform)
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
