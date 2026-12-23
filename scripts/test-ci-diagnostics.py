"""Test a synthetic encrypted diagnostic bundle without 1Password or real logins."""

import os
import runpy
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENCRYPT = ROOT / "scripts/encrypt-diagnostics.sh"
unpack = runpy.run_path(str(ROOT / "scripts/open-ci-diagnostics.py"))["unpack"]


def check():
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for name in ["config", "playwright-logs", "test-results", "blob-report",
                     "ci-diagnostics", "out", "blobs"]:
            (root / name).mkdir()
        env = {"PATH": os.environ["PATH"], "RUNNER_TEMP": temp, "TT_CI_DIAGNOSTICS": "true"}
        command = ["bash", ENCRYPT]
        artifact = root / "diagnostics.tar.gz.age"
        recipient = root / "config/ci-diagnostics.agepub"
        marker = b"synthetic failure with ?token=fixture-only"
        (root / "playwright-logs/failure.log").write_bytes(marker)
        (root / "blob-report/report.zip").write_bytes(marker)
        recipient.write_text("age1" + "x" * 58)
        failed = subprocess.run(command, cwd=root, env=env, capture_output=True)
        if not failed.returncode or artifact.exists() or marker in failed.stdout + failed.stderr:
            raise RuntimeError("Encryption failure did not stop publication")

        # Ubuntu's age 1.1 supports classic keys only. Use the equivalent flag on newer versions.
        help_text = subprocess.run(["age-keygen", "-help"], capture_output=True, env=env)
        args = ["-pq=false"] if b"-pq" in help_text.stderr + help_text.stdout else []
        identity = subprocess.run(["age-keygen", *args], capture_output=True, env=env, check=True).stdout
        public = subprocess.run(["age-keygen", "-y"], input=identity, env=env, capture_output=True, check=True)
        recipient.write_bytes(public.stdout)
        ok = subprocess.run(command, cwd=root, env=env, capture_output=True, check=True)
        if marker in artifact.read_bytes() + ok.stdout + ok.stderr:
            raise RuntimeError("Diagnostic text escaped")
        unpack(artifact, identity, root / "out", root / "blobs")
        for path in ["out/playwright-logs/failure.log", "blobs/out-report.zip"]:
            if (root / path).read_bytes() != marker:
                raise RuntimeError("Synthetic data not recovered")


if __name__ == "__main__":
    check()
