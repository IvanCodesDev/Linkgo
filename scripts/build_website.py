"""Check static links and stage the website without changing its public paths."""
from html.parser import HTMLParser
from pathlib import Path
import re
import shutil
import subprocess
from urllib.parse import unquote, urlsplit


SITE = Path(__file__).resolve().parents[1] / "apps/website"
DIST = SITE / "dist"


class Page(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.ids = set()
        self.links = []
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        for attr, value in attrs:
            if value and attr == "id":
                self.ids.add(value)
            if value and attr in ("href", "src", "poster"):
                self.links.append(value)
            if value and attr == "srcset":
                # Check local picture alternatives as well as the fallback image.
                self.links.extend(item.split()[0] for item in value.split(",") if item.strip())


def check(files):
    pages = {p: Page(p.read_text(encoding="utf-8")) for p in files if p.suffix == ".html"}
    links = {p: page.links for p, page in pages.items()}
    for css in (p for p in files if p.suffix == ".css"):
        refs = re.findall(r"""url\(\s*['"]?([^'")\s]+)""", css.read_text(encoding="utf-8"))
        links[css] = [ref for ref in refs if not ref.startswith("#")]
    errors = []
    for source, refs in links.items():
        for ref in refs:
            url = urlsplit(ref)
            if url.scheme or url.netloc:
                continue
            name = unquote(url.path)
            # Project Pages lives under /Linkgo/. Root URLs bypass that prefix.
            if name.startswith("/"):
                errors.append(f"{source.relative_to(SITE)} -> {ref} (use a relative URL)")
                continue
            target = (source.parent / name).resolve() if name else source
            if target.is_dir():
                target /= "index.html"
            if target not in files or (target in pages and url.fragment and
                                       unquote(url.fragment) not in pages[target].ids):
                errors.append(f"{source.relative_to(SITE)} -> {ref}")
    if errors:
        raise SystemExit("Unresolved website links:\n" + "\n".join(errors))
    return len(pages), sum(map(len, links.values()))


def main():
    # Only tracked public files can enter the release, never local test pages.
    raw = subprocess.check_output(["git", "ls-files", "-z", "--", "."], cwd=SITE)
    files = {SITE / name for name in raw.decode().split("\0") if name}
    if DIST.is_symlink() or DIST.resolve() != DIST or SITE / "index.html" not in files:
        raise SystemExit("Invalid website directory")
    for src in files:
        if not src.is_file() or src.resolve() != src or DIST in src.parents:
            raise SystemExit("Invalid website source: " + str(src))
    pages, refs = check(files)
    for src in sorted(files):
        dest = DIST / src.relative_to(SITE)
        if dest.resolve() != dest or dest.is_symlink():
            raise SystemExit("Invalid website output: " + str(dest))
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest)
    print(f"Website | {pages} pages | {refs} references | {len(files)} files")


if __name__ == "__main__":
    main()
