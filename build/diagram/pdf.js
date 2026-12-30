// 図面のページを、手元のブラウザー(Chrome・Edge・Chromium)で PDF にする。文字の形は、ブラウザーが PDF に埋め込む。
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

function findBrowser() {
    if (process.env.BROWSER_PATH) return process.env.BROWSER_PATH;
    const programs = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
    const files = [
        ...programs.flatMap((dir) => [path.join(dir, "Google/Chrome/Application/chrome.exe"), path.join(dir, "Microsoft/Edge/Application/msedge.exe")]),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ...(process.env.PATH || "").split(path.delimiter).flatMap((dir) => ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"].map((name) => path.join(dir, name))),
    ];
    const found = files.find((f) => fs.existsSync(f));
    if (!found) throw new Error("PDF を作るブラウザーが見つかりません。Chrome か Edge の場所を、環境変数 BROWSER_PATH で指定してください");
    return found;
}

function printPdf(html, file) {
    const browser = findBrowser();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diagram-"));
    try {
        const source = path.join(dir, "sheet.html");
        fs.writeFileSync(source, html);
        const root = process.getuid?.() === 0 ? ["--no-sandbox"] : []; // root では、これがないと起動しない
        const args = ["--headless", "--disable-gpu", ...root, `--user-data-dir=${path.join(dir, "profile")}`, "--no-pdf-header-footer", `--print-to-pdf=${file}`, pathToFileURL(source).href];
        const proc = spawnSync(browser, args, { encoding: "utf8", timeout: 60000 });
        if (proc.error || proc.status !== 0 || !fs.existsSync(file)) throw new Error(`PDF を作れません: ${proc.error?.message || proc.stderr.trim()}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
}

module.exports = { printPdf };
