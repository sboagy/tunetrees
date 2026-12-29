"""Recover trusted CI bundles locally. Keep the age identity in memory only."""

import argparse
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def unpack(source, identity, folder, blobs):
    # Decrypt fully before processing archive contents. Never restore links or modes.
    with tempfile.TemporaryFile(dir=folder) as archive:
        subprocess.run(
            ["age", "-d", "-i", "-", str(source.resolve())],
            env={"PATH": os.environ["PATH"]},
            input=identity, stdout=archive, stderr=subprocess.DEVNULL, check=True,
        )
        archive.seek(0)
        with tarfile.open(fileobj=archive, mode="r:gz") as bundle:
            for member in bundle:
                path = Path(member.name)
                if member.isdir():
                    continue
                if (not member.isfile() or not path.parts or path.is_absolute() or ".." in path.parts
                        or path.parts[0] not in {"blob-report", "test-results",
                                                "playwright-logs", "ci-diagnostics"}):
                    raise ValueError("Unexpected archive entry")
                dest = folder / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                with bundle.extractfile(member) as data, dest.open("xb") as output:
                    shutil.copyfileobj(data, output)
                if path.parent == Path("blob-report") and path.suffix == ".zip":
                    shutil.copyfile(dest, blobs / f"{folder.name}-{path.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundles", nargs="+", type=Path)
    parser.add_argument("--open", action="store_true", help="Open merged report locally")
    args = parser.parse_args()
    os.umask(0o077)
    if os.getenv("CI") or os.getenv("OP_SERVICE_ACCOUNT_TOKEN"):
        raise SystemExit("Run in a personal terminal without a service account.")
    print("Reading TuneTrees CI diagnostics from TuneTrees-Diagnostics to decrypt reports.", flush=True)
    identity = subprocess.run(
        ["op", "read", "op://TuneTrees-Diagnostics/TuneTrees CI diagnostics/identity"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60, check=True,
    ).stdout.strip()
    if not identity.startswith(b"AGE-SECRET-KEY-1") or len(identity.splitlines()) != 1:
        raise ValueError("Invalid identity")
    root = Path(tempfile.mkdtemp(prefix="tunetrees-diagnostics-"))
    print(f"Private output directory (remove after review): {root}", flush=True)
    blobs = root / "blobs"
    blobs.mkdir()
    for index, source in enumerate(args.bundles):
        folder = root / str(index)
        folder.mkdir()
        unpack(source, identity + b"\n", folder, blobs)
    del identity
    if not any(blobs.iterdir()):
        print("No blob reports. Check decrypted logs.")
        return
    cli = ROOT / "node_modules/.bin/playwright"
    env = {"PATH": os.environ["PATH"], "HOME": str(root), "PLAYWRIGHT_HTML_OPEN": "never"}
    subprocess.run(
        [cli, "merge-reports", "--reporter=html", blobs], cwd=root, env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True,
    )
    if args.open:
        subprocess.run([cli, "show-report", "--host", "127.0.0.1"], cwd=root,
                       env=env, check=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, tarfile.TarError, subprocess.SubprocessError):
        raise SystemExit("Could not recover reports. Check 1Password, age and the bundles.") from None
