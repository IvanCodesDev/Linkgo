"""Exercise two local release bundles in a disposable directory, without user profiles."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PureWindowsPath
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

CHECK = Path(__file__).with_name("check_release.mjs").resolve()


def unpack(bundle, root):
    payload = bundle.read_bytes()
    expected, filename = bundle.with_suffix(".sha256").read_text("ascii").split()
    if filename != bundle.name or sha256(payload).hexdigest() != expected:
        raise ValueError(f"Checksum mismatch for {bundle.name}")
    with ZipFile(BytesIO(payload)) as archive:
        names = set()
        for info in archive.infolist():
            name = info.filename
            parts = name.split("/")
            if (PureWindowsPath(name).drive or "\\" in name or ":" in name
                    or any(part in ("", ".", "..") or part.endswith((" ", ".")) for part in parts)
                    or name.casefold() in names):
                raise ValueError(f"Unexpected archive path: {name}")
            names.add(name.casefold())
        archive.extractall(root)
    manifest = json.loads((root / "apps/extension/manifest.json").read_bytes())
    if any((root / "apps" / app / "node_modules").exists() for app in ("studio", "website", "extension")):
        raise ValueError("Unexpected node_modules in release")
    return manifest


def check(folder, legacy=False):
    args = ["node", str(CHECK), str(folder)]
    if legacy:
        args.append("--legacy")
    subprocess.run(args, check=True, cwd=folder)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="LinkGo Release ") as tmp:
        root = Path(tmp)
        active, old, new = root / "LinkGo", root / "previous", root / "candidate"
        before = unpack(args.previous, active)
        after = unpack(args.candidate, new)
        if not before.get("key") or before["key"] != after["key"]:
            raise ValueError("Extension identity changed")
        if tuple(map(int, after["version"].split("."))) <= tuple(map(int, before["version"].split("."))):
            raise ValueError("Expected an upgrade")
        check(active, legacy=True)
        active.rename(old)
        new.rename(active)
        check(active)
        active.rename(new)
        old.rename(active)
        check(active, legacy=True)
        print("Bundle upgrade and rollback OK", before["version"], "->", after["version"])
        print("Additional hosts:", sorted(set(after["host_permissions"]) - set(before["host_permissions"])))
    if root.exists():
        raise RuntimeError("Temporary install directory remained after cleanup")


if __name__ == "__main__":
    main()
