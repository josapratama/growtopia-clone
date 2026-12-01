import fs from "fs";
import path from "path";

export function createPlayerStore(dataDir) {
  const playersFile = path.join(dataDir, "players.json");
  const players = new Map();
  let saveTimer = null;

  function loadPlayersFromDisk() {
    if (!fs.existsSync(playersFile)) return;
    try {
      const data = JSON.parse(fs.readFileSync(playersFile, "utf-8"));
      for (const [name, p] of Object.entries(data)) {
        players.set(name, {
          username: p.username || name,
          gems: Math.max(0, Number(p.gems) || 0),
          inventory: Array.isArray(p.inventory) ? p.inventory.slice(0, 100) : [],
          wearables: p.wearables || { hat: null, shirt: null, wings: null, hand: null },
          updatedAt: p.updatedAt || Date.now(),
        });
      }
    } catch (e) {
      console.error("[Players] Error loading players:", e.message);
    }
  }

  function savePlayersToDisk() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const obj = {};
        for (const [name, p] of players.entries()) {
          obj[name] = p;
        }
        fs.writeFileSync(playersFile, JSON.stringify(obj), "utf-8");
      } catch (e) {
        console.error("[Players] Error saving players:", e.message);
      }
    }, 500);
  }

  function getOrCreatePlayerProfile(username) {
    const key = String(username || "").trim();
    if (!key) return null;
    if (!players.has(key)) {
      players.set(key, {
        username: key,
        gems: 100,
        inventory: [],
        wearables: { hat: null, shirt: null, wings: null, hand: null },
        updatedAt: Date.now(),
      });
      savePlayersToDisk();
    }
    return players.get(key);
  }

  function updatePlayerProfile(username, patch = {}) {
    const profile = getOrCreatePlayerProfile(username);
    if (!profile) return null;
    if (typeof patch.gems === "number" && Number.isFinite(patch.gems) && patch.gems >= 0) {
      profile.gems = Math.min(1_000_000_000, Math.floor(patch.gems));
    }
    if (Array.isArray(patch.inventory)) {
      profile.inventory = patch.inventory.slice(0, 100);
    }
    if (patch.wearables && typeof patch.wearables === "object") {
      profile.wearables = { ...profile.wearables, ...patch.wearables };
    }
    profile.updatedAt = Date.now();
    savePlayersToDisk();
    return profile;
  }

  function getLeaderboard(limit = 20) {
    return Array.from(players.values())
      .map((p) => ({ username: p.username, gems: p.gems || 0 }))
      .sort((a, b) => b.gems - a.gems)
      .slice(0, limit);
  }

  function close() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  loadPlayersFromDisk();
  return {
    players,
    getOrCreatePlayerProfile,
    updatePlayerProfile,
    getLeaderboard,
    close,
  };
}
