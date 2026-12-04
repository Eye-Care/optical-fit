/* Shared harness for the Phase 3B browser tests.
 * A tiny static server (ES modules and IndexedDB both need http://) plus a
 * Playwright Chromium launcher. Not a test file itself. */

import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png"
};

export async function startServer() {
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      const relative = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
      const filePath = path.resolve(ROOT, relative);
      if (!filePath.startsWith(ROOT)) { response.writeHead(403); response.end(); return; }
      const data = await readFile(filePath);
      response.writeHead(200, {
        "Content-Type": TYPES[path.extname(filePath)] || "application/octet-stream",
        "Cache-Control": "no-store"
      });
      response.end(data);
    } catch (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    async close() { await new Promise(resolve => server.close(resolve)); }
  };
}

export async function launchBrowser() {
  return chromium.launch({ args: ["--no-sandbox"] });
}

export async function openApp(browser, origin, options = {}) {
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1280, height: 900 },
    ...options
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.goto(`${origin}/index.html`, { waitUntil: "load" });
  await page.waitForSelector("#pageContent");
  /* The app initialises asynchronously; the dashboard counter is written last. */
  await page.waitForFunction(() => document.querySelector("#frameCount")?.textContent !== "");
  return { context, page, errors };
}
