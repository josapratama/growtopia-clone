import fs from "fs";
import path from "path";
import { WebSocketServer } from "ws";
import { fileURLToPath } from "url";
import { createWorldStore } from "./server/worldStore.js";
import { createPlayerStore } from "./server/playerStore.js";
import { createHttpServer } from "./server/httpServer.js";
import { attachWsHandlers } from "./server/wsHandlers.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createAppServer({ port = process.env.PORT || 8080, dataDir = path.join(__dirname, "data") } = {}) {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const worldStore = createWorldStore(dataDir);
  const playerStore = createPlayerStore(dataDir);
  const server = createHttpServer(__dirname, worldStore, playerStore);
  const wss = new WebSocketServer({ server });
  attachWsHandlers(wss, worldStore, playerStore);
  server.on("close", () => {
    worldStore.close();
    playerStore.close();
  });
  return { server, wss, worldStore, playerStore, port };
}

if (process.argv[1] === __filename) {
  const { server, port } = createAppServer();
  server.listen(port, () => {
    console.log(`\n=================================================`);
    console.log(`🚀 Growtopia Clone Modular Web Engine Running!`);
    console.log(`🌐 URL: http://localhost:${port}`);
    console.log(`=================================================\n`);
  });
}
