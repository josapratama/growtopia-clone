import fs from "fs";
import path from "path";

export const WORLD_WIDTH = 100;
export const WORLD_HEIGHT = 60;

export function createWorldStore(dataDir) {
  const worldsFile = path.join(dataDir, "worlds.json");
  const persistentWorlds = new Map();
  const activeWorlds = new Map(); // worldName -> Map(playerId -> playerObj)
  let saveDebounceTimer = null;

  function loadWorldsFromDisk() {
    if (!fs.existsSync(worldsFile)) return;
    try {
      const data = JSON.parse(fs.readFileSync(worldsFile, "utf-8"));
      for (const [name, w] of Object.entries(data)) {
        let tiles = w.tiles;
        if (Array.isArray(tiles)) {
          tiles = { fg: tiles, bg: tiles.map((row) => row.map(() => null)) };
        }
        persistentWorlds.set(name, {
          name: w.name || name,
          tiles,
          trees: w.trees || [],
          lock: w.lock || null,
          signs: w.signs || {},
          doors: w.doors || {},
          weather: w.weather || "DAY",
          bans: w.bans || [],
          droppedItems: (w.droppedItems || []).slice(0, 100),
        });
      }
    } catch (e) {
      console.error("[Persistence] Error loading worlds:", e.message);
    }
  }

  function saveWorldsToDisk() {
    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(() => {
      try {
        const obj = {};
        for (const [name, w] of persistentWorlds.entries()) {
          obj[name] = {
            name: w.name,
            tiles: w.tiles,
            trees: w.trees || [],
            lock: w.lock || null,
            signs: w.signs || {},
            doors: w.doors || {},
            weather: w.weather || "DAY",
            bans: w.bans || [],
            droppedItems: (w.droppedItems || []).slice(-100),
          };
        }
        fs.writeFileSync(worldsFile, JSON.stringify(obj), "utf-8");
      } catch (e) {
        console.error("[Persistence] Error saving worlds:", e.message);
      }
    }, 500);
  }

  function getOrCreateWorld(worldName) {
    const key = String(worldName || "MAIN").toUpperCase().trim().slice(0, 24) || "MAIN";
    if (persistentWorlds.has(key)) return persistentWorlds.get(key);

    const fg = [];
    const bg = [];
    for (let y = 0; y < WORLD_HEIGHT; y++) {
      const rowFg = new Array(WORLD_WIDTH).fill(null);
      const rowBg = new Array(WORLD_WIDTH).fill(null);
      for (let x = 0; x < WORLD_WIDTH; x++) {
        if (y === 28) {
          rowFg[x] = 2; // Grass Dirt
          rowBg[x] = 14;
        } else if (y > 28 && y < 50) {
          rowFg[x] = Math.random() < 0.08 ? 4 : 3;
          rowBg[x] = 14;
        } else if (y >= 50 && y < 57) {
          rowFg[x] = Math.random() < 0.25 ? 6 : 4;
          rowBg[x] = 14;
        } else if (y >= 57) {
          rowFg[x] = 8; // Bedrock
          rowBg[x] = 14;
        }
      }
      fg.push(rowFg);
      bg.push(rowBg);
    }

    fg[27][16] = 10; // White Door
    const world = {
      name: key,
      tiles: { fg, bg },
      trees: [],
      lock: null,
      signs: {},
      doors: { "16,27": { label: "EXIT", targetWorld: "START" } },
      weather: "DAY",
      bans: [],
      droppedItems: [],
    };
    persistentWorlds.set(key, world);
    saveWorldsToDisk();
    return world;
  }

  function isWorldOwner(worldData, username) {
    return Boolean(worldData?.lock?.owner && worldData.lock.owner === username);
  }

  function isWorldAuthorized(worldData, username) {
    if (!worldData?.lock?.owner) return true;
    return worldData.lock.owner === username || (worldData.lock.accessList || []).includes(username);
  }

  function listWorldSummaries() {
    const list = [];
    for (const [name, w] of persistentWorlds.entries()) {
      const players = activeWorlds.get(name);
      list.push({
        name,
        playerCount: players ? players.size : 0,
        lockOwner: w.lock?.owner || null,
        weather: w.weather || "DAY",
      });
    }
    return list.sort((a, b) => b.playerCount - a.playerCount || a.name.localeCompare(b.name));
  }

  function close() {
    if (saveDebounceTimer) {
      clearTimeout(saveDebounceTimer);
      saveDebounceTimer = null;
    }
  }

  loadWorldsFromDisk();
  return {
    persistentWorlds,
    activeWorlds,
    loadWorldsFromDisk,
    saveWorldsToDisk,
    getOrCreateWorld,
    isWorldOwner,
    isWorldAuthorized,
    listWorldSummaries,
    close,
  };
}
