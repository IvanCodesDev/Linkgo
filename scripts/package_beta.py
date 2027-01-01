"""Create an offline local server bundle from the verified production builds."""
from base64 import b64encode
from hashlib import sha256
import json
from io import BytesIO
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from package_extension import ROOT, OUTPUTS, build, release_bytes, sources, standalone, verify


def tracked(folder):
    raw = subprocess.check_output(["git", "ls-files", "-z", "--", "."], cwd=folder)
    return {name for name in raw.decode().split("\0") if name}


def read(path):
    if path.resolve() != path or ROOT not in path.parents or not path.is_file():
        raise SystemExit(f"Unsafe or missing build input: {path}")
    return release_bytes(path)


def desktop_plugin():
    # Inline local artwork so the three-file plugin works with the studio offline.
    plugin = {"linkgo/" + name: read(ROOT / "apps/obsidian" / name)
              for name in ("manifest.json", "main.js", "styles.css")}
    assets = ROOT / "apps/studio/public/assets"

    def image(path):
        mime = {".ico": "x-icon", ".svg": "svg+xml", ".png": "png"}[path.suffix]
        return f"url(data:image/{mime};base64,{b64encode(read(path)).decode()})"

    styles = [
        ".linkgo-entry > svg { display: none; }",
        ".linkgo-entry::before, .linkgo-modal .lg-brand::before {"
        'content:""; width:1.2em; height:1.2em; flex:none; background:center/contain no-repeat '
        + image(assets / "linkgo-mark.svg") + "; }"
    ]
    for icon in sorted((assets / "platforms").iterdir()):
        platform = icon.stem
        if platform == "obsidian" or not re.fullmatch(r"[a-z0-9]+", platform):
            continue
        styles.append(f'.linkgo-modal .lg-icon[data-platform="{platform}"] {{ background-image:{image(icon)}; }}')
    plugin["linkgo/styles.css"] += ("\n" + "\n".join(styles) + "\n").encode()
    return plugin


def main():
    version, display, extension = sources()
    download = read(OUTPUTS[0])
    verify(download, standalone(extension))
    # Desktop integrations still use the local server and raw connector.
    # The separate browser download includes its own editor.
    files = {}
    manifest = {"version": version, "version_name": display}
    for app in ("website", "studio"):
        base = ROOT / "apps" / app
        public = base if app == "website" else base / "public"
        names = tracked(public)
        dist = base / "dist"
        for name in names:
            if read(public / name) != read(dist / name):
                raise SystemExit("Outdated static file: " + name)
        if app == "studio":
            names.add("index.html")
            for asset in (dist / "assets").iterdir():
                if re.fullmatch(r"[\w.-]+-[\w-]{8}\.(js|css)", asset.name):
                    names.add("assets/" + asset.name)
            unexpected = {p.relative_to(dist).as_posix() for p in dist.rglob("*") if p.is_file()} - names
            if unexpected:
                raise SystemExit("Unexpected studio build files: " + str(unexpected))
        if read(dist / "downloads/linkgo-extension.zip") != download:
            raise SystemExit("Extension downloads differ")
        manifest[app] = {}
        for name in sorted(names):
            payload = read(dist / name)
            files[f"apps/{app}/dist/{name}"] = payload
            manifest[app][name] = sha256(payload).hexdigest()
    for name in ("scripts/serve-beta.mjs", "apps/studio/scripts/sourceImages.mjs", "apps/studio/scripts/clipboardCdn.mjs",
                 "apps/studio/scripts/objectStorage.json", "apps/studio/scripts/feishuAuth.mjs", "apps/studio/scripts/obsidian.mjs"):
        files[name] = read(ROOT / name)
    for name, payload in extension.items():
        files["apps/extension/" + name] = payload
    # Keep vault installation opt-in and separate from the browser extension.
    plugin = desktop_plugin()
    files.update({"apps/obsidian/" + name: data for name, data in plugin.items()})
    files["assets.json"] = json.dumps(manifest, sort_keys=True, indent=2).encode()
    files["package.json"] = b'{"private":true,"scripts":{"start":"node scripts/serve-beta.mjs"}}\n'
    files["start.cmd"] = b'@echo off\r\ncd /d "%~dp0"\r\nnode scripts/serve-beta.mjs\r\nif errorlevel 1 pause\r\n'
    files["使用说明.txt"] = f"""LinkGo {display} · 内测版

1. 安装 Node.js 24.13 或更高版本。将整个压缩包解压到固定位置。
2. Windows 双击 start.cmd，或在解压后的根目录运行 npm start。无需 npm install。
3. 保持终端打开，在 Chrome 或 Edge 访问 http://127.0.0.1:5176/ 。
4. 首次使用请在浏览器扩展管理页开启开发者模式，加载已解压的扩展，选择 apps/extension。
   从旧内测包更新时，即使版本号相同也请替换原扩展目录、重新加载扩展并刷新编辑器。
   在文章编辑器的「目标平台」旁点「设置」，再点「重新检测」确认连接。
5. 新建或导入自己的文章，选择已登录的平台保存草稿。保存待确认时先核对草稿，避免重复创建。

可选的 Obsidian 桌面插件（内测）
把 apps/obsidian/linkgo 整个文件夹复制到目标仓库的 .obsidian/plugins/ 下。
在该仓库启用 LinkGo，打开笔记后点右上角「LinkGo」，也可用命令「LinkGo: 发送当前笔记」。
只从文章编辑器保存到 Obsidian 时无需安装插件。详见 http://127.0.0.1:5173/docs/obsidian/#obsidian-plugin

服务运行时可在本机查看以下文档。
本版功能      http://127.0.0.1:5173/changelog/
安装与更新    http://127.0.0.1:5173/install/
内测反馈      http://127.0.0.1:5173/privacy/#feedback

文章编辑器数据保存在当前浏览器和站点下。换浏览器、清除站点数据或换设备前，请先导出备份。
文章分发需要联网和平台登录。飞书个人云盘使用浏览器登录状态，开放平台授权需要部署者提供应用配置。Notion 在扩展中连接个人访问令牌。百家号封面在其编辑页设置。
内测反馈请访问 https://github.com/IvanCodesDev/Linkgo/issues/new/choose ，提交前请遮盖账号和私密信息。
结束使用时按 Ctrl+C。若端口已占用，先关闭原来运行的 LinkGo 实例。
""".encode("utf-8-sig")
    payload = build(dict(sorted(files.items())))
    with TemporaryDirectory(prefix="linkgo-beta-") as tmp:
        with ZipFile(BytesIO(payload)) as archive:
            archive.extractall(tmp)
        subprocess.run(["node", str(ROOT / "scripts/check_beta.mjs"), tmp], check=True)
    out = ROOT / "dist"
    if out.resolve() != out:
        raise SystemExit("Unexpected distribution directory")
    out.mkdir(exist_ok=True)
    for name, data, count in [(f"LinkGo-{version}-beta.zip", payload, len(files)),
                              (f"LinkGo-Obsidian-{version}-beta.zip", build(plugin), len(plugin))]:
        zip_path = out / name
        checksum = zip_path.with_suffix(".sha256")
        if zip_path.is_symlink() or checksum.is_symlink():
            raise SystemExit("Unexpected output link")
        zip_path.write_bytes(data)
        checksum.write_text(f"{sha256(data).hexdigest()}  {zip_path.name}\n", encoding="ascii")
        print(zip_path, count, "files", len(data), "bytes")


if __name__ == "__main__":
    main()
