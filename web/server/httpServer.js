import http from "http";
import fs from "fs";
import path from "path";

const MIME_TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

const BLOCKED_PREFIXES = ["/data", "/server", "/tests", "/node_modules", "/package"];

export function createHttpServer(webRoot, worldStore, playerStore) {
  const resolvedRoot = path.resolve(webRoot);

  return http.createServer((req, res) => {
    const reqUrl = (req.url || "/").split("?")[0];

    if (reqUrl === "/api/worlds" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ worlds: worldStore.listWorldSummaries() }));
      return;
    }

    if (reqUrl === "/api/leaderboard" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ leaderboard: playerStore.getLeaderboard(20) }));
      return;
    }

    let safeRel = "/";
    try {
      safeRel = decodeURIComponent(reqUrl);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("400 Bad Request");
      return;
    }
    if (safeRel === "/") safeRel = "/index.html";

    const rawSlash = safeRel.replace(/\\/g, "/");
    const normalizedRel = path.posix.normalize(rawSlash);
    if (
      rawSlash.includes("..") ||
      normalizedRel.includes("..") ||
      BLOCKED_PREFIXES.some((prefix) => normalizedRel.toLowerCase().startsWith(prefix))
    ) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("403 Forbidden");
      return;
    }

    const filePath = path.resolve(resolvedRoot, "." + normalizedRel);
    if (!filePath.startsWith(resolvedRoot + path.sep) && filePath !== path.join(resolvedRoot, "index.html")) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("403 Forbidden");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(err.code === "ENOENT" ? 404 : 500, { "Content-Type": "text/plain" });
        res.end(err.code === "ENOENT" ? "404 Not Found" : `500 Server Error: ${err.code}`);
      } else {
        res.writeHead(200, { "Content-Type": contentType });
        res.end(content);
      }
    });
  });
}
