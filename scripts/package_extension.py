"""Build or check both LinkGo extension downloads. Requires Python 3 and Git."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import re
from pathlib import Path
import subprocess
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "apps/extension"
OUTPUTS = (
    ROOT / "apps/studio/public/downloads/linkgo-extension.zip",
    ROOT / "apps/website/downloads/linkgo-extension.zip",
)


def files(*args):
    names = subprocess.check_output(
        ["git", "ls-files", "-z", *args, "--", "."], cwd=SOURCE
    )
    return sorted(name for name in names.decode().split("\0") if name)


def sources():
    # Read working copies, but don't accidentally distribute local-only files.
    extra = files("--others", "--exclude-standard")
    if extra:
        raise SystemExit("Untracked extension files: " + ", ".join(extra))
    entries = {}
    for name in sorted(set(files("--cached")) - set(files("--deleted"))):
        path = SOURCE / name
        if not path.is_file() or SOURCE not in path.resolve().parents or path.is_symlink():
            raise SystemExit("Missing or invalid extension file: " + name)
        entries[name] = path.read_bytes()
    manifest = json.loads(entries["manifest.json"])
    for name in [manifest["background"]["service_worker"], *manifest["icons"].values()]:
        if name not in entries:
            raise SystemExit("Missing manifest resource: " + name)
    return manifest["version"], entries


def build(entries):
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, data in entries.items():
            # Fixed timestamps and permissions keep local metadata out of releases.
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    return buffer.getvalue()


def verify(payload, entries):
    with ZipFile(BytesIO(payload)) as archive:
        if sorted(archive.namelist()) != sorted(entries):
            raise SystemExit("Extension archive file list is out of date")
        for name, data in entries.items():
            packed = archive.read(name)
            if packed != data:
                # Git may check text files out using the host's line endings.
                if b"\0" in data or packed.replace(b"\r\n", b"\n") != data.replace(b"\r\n", b"\n"):
                    raise SystemExit("Outdated extension file: " + name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify without writing")
    parser.add_argument("--dist", action="store_true", help="also compare built downloads")
    args = parser.parse_args()
    version, entries = sources()
    label = r"<span data-extension-version>[^<]+</span>"
    for section in ("install", "platforms"):
        guide = ROOT / "apps/website" / section / "index.html"
        html = guide.read_text(encoding="utf-8")
        updated, count = re.subn(label, f"<span data-extension-version>{version}</span>", html)
        if count != 1:
            raise SystemExit(f"Missing or duplicate extension version in {section}")
        if updated != html:
            if args.check:
                raise SystemExit(f"{section} version is out of date. Run npm run pack:extension")
            guide.write_text(updated, encoding="utf-8")
    payload = OUTPUTS[0].read_bytes() if args.check else build(entries)
    verify(payload, entries)
    for path in OUTPUTS:
        if not args.check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(payload)
        if path.read_bytes() != payload:
            raise SystemExit("Extension downloads differ: " + str(path))
    if args.dist:
        for app in ("studio", "website"):
            built = ROOT / "apps" / app / "dist/downloads/linkgo-extension.zip"
            if not built.is_file() or built.read_bytes() != payload:
                raise SystemExit("Missing or outdated built download: " + str(built))
    print(f"LinkGo {version} | {len(entries)} files | SHA256 {sha256(payload).hexdigest()}")


if __name__ == "__main__":
    main()
