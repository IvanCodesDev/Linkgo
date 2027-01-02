"""Build or check both LinkGo extension downloads. Requires Python 3, Git and the studio build dependencies."""
import argparse
from hashlib import sha256
from base64 import b64encode
from io import BytesIO
import json
import re
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "apps/extension"
STUDIO_ZIP = ROOT / "apps/studio/public/downloads/linkgo-extension.zip"
WEBSITE_ZIP = ROOT / "apps/website/downloads/linkgo-extension.zip"
OUTPUTS = (STUDIO_ZIP, WEBSITE_ZIP)


def files(*args):
    names = subprocess.check_output(
        ["git", "ls-files", "-z", *args, "--", "."], cwd=SOURCE
    )
    return sorted(name for name in names.decode().split("\0") if name)


def check_permissions(manifest, *, bundled=False):
    allowed = {"activeTab", "scripting", "storage"}
    if set(manifest.get("permissions", [])) - allowed:
        raise SystemExit("Review new extension permissions before packaging")
    # Only the packaged editor can ask the user for an individual HTTPS
    # image host. Never give the localhost connector that capability.
    optional = ["https://*/*"] if bundled else []
    if manifest.get("optional_permissions") or manifest.get("optional_host_permissions", []) != optional:
        raise SystemExit("Review optional permissions before packaging")
    expected = {"http://127.0.0.1/*", "http://localhost/*"}
    external = manifest.get("externally_connectable", {})
    if set(external.get("matches", [])) != expected or external.get("ids"):
        raise SystemExit("External messaging must stay local to the studio")
    for site in manifest.get("host_permissions", []):
        if not re.fullmatch(r"https://(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+/\*", site):
            raise SystemExit("Review extension host permission: " + site)


def release_bytes(path):
    """Make release text identical on LF and CRLF checkouts. Never rewrite binary assets."""
    data = path.read_bytes()
    if path.name == "LICENSE" or path.suffix.lower() in {
        ".css", ".html", ".js", ".json", ".md", ".mjs", ".mts", ".sha256", ".svg", ".ts", ".txt",
    }:
        return data.replace(b"\r\n", b"\n")
    return data


def sources():
    # Read working copies, but don't accidentally distribute local-only files.
    extra = files("--others", "--exclude-standard")
    if extra:
        raise SystemExit("Untracked extension files: " + ", ".join(extra))
    entries = {}
    for name in sorted(set(files("--cached")) - set(files("--deleted"))):
        if any(part.lower() in {"doc", "references", "agents.md", ".gitignore", ".env"} or
               part.lower().startswith(".env.") for part in Path(name).parts):
            raise SystemExit("Private file in extension package: " + name)
        path = SOURCE / name
        if not path.is_file() or SOURCE not in path.resolve().parents or path.is_symlink():
            raise SystemExit("Missing or invalid extension file: " + name)
        entries[name] = release_bytes(path)
    manifest = json.loads(entries["manifest.json"])
    check_permissions(manifest)
    for name in [manifest["background"]["service_worker"], *manifest["icons"].values()]:
        if name not in entries:
            raise SystemExit("Missing manifest resource: " + name)
    return manifest["version"], manifest.get("version_name", manifest["version"]), entries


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


def notion_catalog(check):
    # Bundle the studio's real logos without exposing extension files to web pages.
    studio = ROOT / "apps/studio"
    data = (studio / "src/data.ts").read_text(encoding="utf-8")
    types = {"svg":"svg+xml", "ico":"x-icon", "png":"png"}
    rows = []
    for key, name, file in re.findall(r"\['([\w]+)','([^']+)','([\w.-]+)'\]", data.split("] as const")[0]):
        icon = (studio / "public/assets/platforms" / file).read_bytes()
        # Git may check out SVG text as CRLF. Normalize before base64 so
        # the packaged catalog also verifies on an LF-only checkout.
        if file.endswith(".svg"):
            icon = icon.replace(b"\r\n", b"\n")
        rows.append([key, name, "data:image/" + types[file.split(".")[-1]] + ";base64," + b64encode(icon).decode()])
    if not rows:
        raise SystemExit("Missing Notion target catalog")
    target = SOURCE / "notionPlatforms.json"
    content = json.dumps(rows, ensure_ascii=False, indent=2) + "\n"
    if check:
        if target.read_text(encoding="utf-8") != content:
            raise SystemExit("Refresh Notion platforms with npm run pack:extension")
    else:
        target.write_text(content, encoding="utf-8")


def standalone(connector):
    """Build from a clean Vite output. Do not embed the website or any ZIP."""
    studio = ROOT / "apps/studio"
    entries = connector.copy()
    manifest = json.loads(entries["manifest.json"])
    manifest["options_page"] = "index.html"
    manifest["background"]["service_worker"] = "bundledWorker.js"
    # Replace the localhost image reader for published CSDN and WeChat posts.
    manifest["host_permissions"] += ["https://" + host + "/*" for host in
        ("img-blog.csdn.net", "mmbiz.qpic.cn", "mmbiz.qlogo.cn", "mmbiz.qpic.com")]
    # Only the embedded editor needs direct access to these regional object
    # endpoints. Keep vendor consoles, API domains and custom hosts out.
    stores = json.loads((studio / "scripts/objectStorage.json").read_text(encoding="utf-8"))
    for endpoints in stores.values():
        for host in endpoints:
            if not re.fullmatch(r"(?:(?:oss|img)-[a-z0-9-]+\.aliyuncs\.com|obs\.[a-z0-9-]+\.myhuaweicloud\.com|"
                                r"tos-(?:s3-)?(?:cn|ap)-[a-z0-9-]+\.volces\.(?:com|cn)|[a-z]{2,3}\.bcebos\.com)", host) or "internal" in host:
                raise SystemExit("Review public image endpoint: " + host)
            manifest["host_permissions"].append("https://*." + host + "/*")
    manifest["optional_host_permissions"] = ["https://*/*"]
    check_permissions(manifest, bundled=True)
    entries["manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    entries["bundledWorker.js"] = b"import './article-files.js'\nimport './worker.js'\n"
    raw = subprocess.check_output(["git", "ls-files", "-z", "--", "assets", "article-files.js"],
                                  cwd=studio / "public")
    for name in (item for item in raw.decode().split("\0") if item):
        path = studio / "public" / name
        if path.resolve() != path or name in entries:
            raise SystemExit("Invalid editor asset: " + name)
        entries[name] = release_bytes(path)
    with TemporaryDirectory(prefix="linkgo-browser-") as tmp:
        # Windows runners can return an 8.3 alias (RUNNER~1) for TEMP.
        # Canonicalize the root before comparing individual output paths.
        dist = Path(tmp).resolve(strict=True)
        command = ("import {build} from 'vite';"
                   "await build({logLevel:'error',build:{outDir:process.argv[1],copyPublicDir:false,modulePreload:false}})")
        subprocess.run(["node", "--input-type=module", "-e", command, str(dist)], cwd=studio, check=True)
        for path in dist.rglob("*"):
            if path.is_dir():
                continue
            name = path.relative_to(dist).as_posix()
            if (name != "index.html" and not re.fullmatch(r"assets/[\w.-]+-[\w-]{8}\.(js|css)", name)
                    or name in entries or path.resolve() != path):
                raise SystemExit("Unexpected editor output: " + name)
            entries[name] = release_bytes(path)
    if not {"index.html", "article-files.js"}.issubset(entries) or any(n.endswith(".zip") for n in entries):
        raise SystemExit("Incomplete or recursive browser package")
    return dict(sorted(entries.items()))


def local_download(archive, payload, check, *, optional=False):
    """Keep a download and its SHA-256 file together."""
    checksum = archive.with_suffix(".sha256")
    if check and optional and not (archive.exists() or checksum.exists()):
        # A clean checkout only ships the two downloads under apps/.
        return
    for path in (archive, checksum):
        if path.resolve() != path:
            raise SystemExit("Unexpected release path: " + str(path))
    expected = f"{sha256(payload).hexdigest()}  {archive.name}\n".encode("ascii")
    if not check:
        archive.parent.mkdir(parents=True, exist_ok=True)
        archive.write_bytes(payload)
        checksum.write_bytes(expected)
    if not archive.is_file() or archive.read_bytes() != payload:
        raise SystemExit("Missing or outdated local ZIP. Run npm run pack:extension")
    if not checksum.is_file() or checksum.read_bytes().replace(b"\r\n", b"\n") != expected:
        raise SystemExit("Missing or outdated SHA256. Run npm run pack:extension")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify without writing")
    parser.add_argument("--dist", action="store_true", help="also compare built downloads")
    args = parser.parse_args()
    notion_catalog(args.check)
    version, display, entries = sources()
    entries = standalone(entries)
    payload = OUTPUTS[0].read_bytes() if args.check else build(entries)
    verify(payload, entries)
    download_key = f"{version}-{sha256(payload).hexdigest()[:12]}"
    label = r"<span data-extension-version>[^<]+</span>"
    for section in (".", "docs", "docs/quick-start", "docs/editor", "docs/distribution",
                    "docs/notion", "docs/obsidian", "install", "platforms", "changelog", "privacy"):
        guide = ROOT / "apps/website" / section / "index.html"
        html = guide.read_text(encoding="utf-8")
        updated, count = re.subn(label, f"<span data-extension-version>{display}</span>", html)
        if count != 1:
            raise SystemExit(f"Missing or duplicate extension version in {section}")
        if section == "install":
            # A beta can be rebuilt under the same version. Cache the ZIP and checksum together.
            updated, downloads = re.subn(
                r'(\.\./downloads/linkgo-extension\.(?:zip|sha256)\?v=)[\d.]+(?:-[a-f0-9]+)?(?=")',
                rf"\g<1>{download_key}", updated)
            updated, releases = re.subn(
                r'(https://github\.com/IvanCodesDev/Linkgo/releases/(?:tag|download)/v)[\d.]+-beta',
                rf"\g<1>{version}-beta", updated)
            if downloads != 2 or releases != 2:
                raise SystemExit("Missing versioned download or release links in install guide")
        if updated != html:
            if args.check:
                raise SystemExit(f"{section} version is out of date. Run npm run pack:extension")
            guide.write_text(updated, encoding="utf-8")
    if STUDIO_ZIP.resolve() != STUDIO_ZIP:
        raise SystemExit("Unexpected download path: " + str(STUDIO_ZIP))
    if not args.check:
        STUDIO_ZIP.parent.mkdir(parents=True, exist_ok=True)
        STUDIO_ZIP.write_bytes(payload)
    local_download(WEBSITE_ZIP, payload, args.check)
    if not args.check or args.dist:
        local_download(ROOT / "dist/linkgo-extension.zip", payload, args.check, optional=True)
    if args.dist:
        local_download(ROOT / "apps/website/dist/downloads/linkgo-extension.zip", payload, True)
        built = ROOT / "apps/studio/dist/downloads/linkgo-extension.zip"
        if not built.is_file() or built.read_bytes() != payload:
            raise SystemExit("Missing or outdated built download: " + str(built))
    print(f"LinkGo {display} | {len(entries)} files | SHA256 {sha256(payload).hexdigest()}")


if __name__ == "__main__":
    main()
