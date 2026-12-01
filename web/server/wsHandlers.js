import { WebSocket } from "ws";
import { WORLD_WIDTH, WORLD_HEIGHT } from "./worldStore.js";

function sanitizeUsername(raw) {
  const clean = String(raw || "").trim().replace(/[^a-zA-Z0-9_\- ]/g, "").slice(0, 20);
  return clean || null;
}

export function attachWsHandlers(wss, worldStore, playerStore) {
  const { activeWorlds, getOrCreateWorld, saveWorldsToDisk, isWorldOwner, isWorldAuthorized } = worldStore;
  const activeTrades = new Map();

  function broadcastToWorld(worldName, message, senderWs = null) {
    const players = activeWorlds.get(worldName);
    if (!players) return;
    const raw = JSON.stringify(message);
    for (const [, client] of players) {
      if (client.ws.readyState === WebSocket.OPEN && client.ws !== senderWs) {
        client.ws.send(raw);
      }
    }
  }

  function sendLockAlert(ws, worldData) {
    ws.send(
      JSON.stringify({
        type: "WORLD_PROTECTION_ALERT",
        owner: worldData.lock?.owner || "Owner",
        message: `World is locked by ${worldData.lock?.owner || "Owner"}!`,
      })
    );
  }

  wss.on("connection", (ws) => {
    const playerId = "P_" + Math.random().toString(36).slice(2, 11);
    let username = `Guest_${Math.floor(1000 + Math.random() * 9000)}`;
    let currentWorld = null;
    let playerWearables = { hat: null, shirt: null, wings: null, hand: null };
    let chatTimestamps = [];
    let actionTimestamps = [];

    function isRateLimited(bucket, maxCount, windowMs) {
      const now = Date.now();
      while (bucket.length && now - bucket[0] > windowMs) bucket.shift();
      if (bucket.length >= maxCount) return true;
      bucket.push(now);
      return false;
    }

    ws.on("message", (raw) => {
      try {
        const data = JSON.parse(raw);

        switch (data.type) {
          case "JOIN_WORLD": {
            const targetWorld = String(data.world || "MAIN").toUpperCase().trim().slice(0, 24) || "MAIN";
            const worldData = getOrCreateWorld(targetWorld);
            const requestedName = sanitizeUsername(data.username) || username;

            if ((worldData.bans || []).includes(requestedName)) {
              ws.send(JSON.stringify({ type: "WORLD_PROTECTION_ALERT", message: "You are banned from this world!" }));
              return;
            }

            if (currentWorld && activeWorlds.has(currentWorld)) {
              const oldPlayers = activeWorlds.get(currentWorld);
              oldPlayers.delete(playerId);
              broadcastToWorld(currentWorld, { type: "PLAYER_LEFT", username, playerId });
              if (oldPlayers.size === 0) activeWorlds.delete(currentWorld);
            }

            username = requestedName;
            currentWorld = targetWorld;
            if (!activeWorlds.has(targetWorld)) activeWorlds.set(targetWorld, new Map());
            const worldPlayers = activeWorlds.get(targetWorld);

            const savedProfile = playerStore.getOrCreatePlayerProfile(username);
            if (data.wearables && typeof data.wearables === "object") {
              playerWearables = data.wearables;
            } else if (savedProfile?.wearables) {
              playerWearables = savedProfile.wearables;
            }

            const playerInfo = {
              ws,
              playerId,
              username,
              x: Number(data.x) || 1600,
              y: Number(data.y) || 700,
              facingRight: true,
              wearables: playerWearables,
            };
            worldPlayers.set(playerId, playerInfo);

            const playerList = Array.from(worldPlayers.entries()).map(([id, p]) => ({
              playerId: id,
              username: p.username,
              x: p.x,
              y: p.y,
              facingRight: p.facingRight,
              wearables: p.wearables,
            }));

            ws.send(
              JSON.stringify({
                type: "WORLD_JOINED",
                world: targetWorld,
                tiles: worldData.tiles,
                trees: worldData.trees || [],
                lock: worldData.lock || null,
                signs: worldData.signs || {},
                doors: worldData.doors || {},
                weather: worldData.weather || "DAY",
                droppedItems: worldData.droppedItems || [],
                players: playerList,
                playerProfile: savedProfile,
              })
            );

            broadcastToWorld(
              targetWorld,
              { type: "PLAYER_JOINED", playerId, username, x: playerInfo.x, y: playerInfo.y, wearables: playerInfo.wearables },
              ws
            );
            break;
          }

          case "SYNC_PLAYER_STATE": {
            const updated = playerStore.updatePlayerProfile(username, {
              gems: data.gems,
              inventory: data.inventory,
              wearables: data.wearables,
            });
            if (updated) {
              playerWearables = updated.wearables;
            }
            break;
          }

          case "MOVE": {
            if (!currentWorld || !activeWorlds.has(currentWorld)) return;
            const p = activeWorlds.get(currentWorld).get(playerId);
            if (p) {
              p.x = Number(data.x) || p.x;
              p.y = Number(data.y) || p.y;
              p.facingRight = data.facingRight !== undefined ? Boolean(data.facingRight) : p.facingRight;
              broadcastToWorld(
                currentWorld,
                { type: "PLAYER_MOVED", playerId, username, x: p.x, y: p.y, facingRight: p.facingRight, action: data.action || "idle" },
                ws
              );
            }
            break;
          }

          case "UPDATE_WEARABLES": {
            if (!currentWorld || !activeWorlds.has(currentWorld)) return;
            const p = activeWorlds.get(currentWorld).get(playerId);
            if (p && data.wearables) {
              p.wearables = data.wearables;
              playerWearables = data.wearables;
              playerStore.updatePlayerProfile(username, { wearables: data.wearables });
              broadcastToWorld(currentWorld, { type: "PLAYER_WEARABLES", playerId, username, wearables: data.wearables }, ws);
            }
            break;
          }

          case "BLOCK_ACTION": {
            if (!currentWorld || isRateLimited(actionTimestamps, 35, 1000)) return;
            const worldData = getOrCreateWorld(currentWorld);
            const { tileX, tileY, action, blockId } = data;
            if (!Number.isInteger(tileX) || !Number.isInteger(tileY) || tileX < 0 || tileX >= WORLD_WIDTH || tileY < 0 || tileY >= WORLD_HEIGHT) return;
            if (!isWorldAuthorized(worldData, username) && !worldData.lock?.isPublic) {
              sendLockAlert(ws, worldData);
              return;
            }
            if (action === "break") worldData.tiles.fg[tileY][tileX] = null;
            else if (action === "place") worldData.tiles.fg[tileY][tileX] = blockId;
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "BLOCK_ACTION", tileX, tileY, action, blockId, by: username });
            break;
          }

          case "BG_BLOCK_ACTION": {
            if (!currentWorld || isRateLimited(actionTimestamps, 35, 1000)) return;
            const worldData = getOrCreateWorld(currentWorld);
            const { tileX, tileY, action, blockId } = data;
            if (!Number.isInteger(tileX) || !Number.isInteger(tileY) || tileX < 0 || tileX >= WORLD_WIDTH || tileY < 0 || tileY >= WORLD_HEIGHT) return;
            if (!isWorldAuthorized(worldData, username) && !worldData.lock?.isPublic) return;
            if (action === "break") worldData.tiles.bg[tileY][tileX] = null;
            else if (action === "place") worldData.tiles.bg[tileY][tileX] = blockId;
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "BG_BLOCK_ACTION", tileX, tileY, action, blockId, by: username });
            break;
          }

          case "UPDATE_SIGN": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldAuthorized(worldData, username)) {
              sendLockAlert(ws, worldData);
              return;
            }
            const { tileX, tileY, text } = data;
            worldData.signs = worldData.signs || {};
            worldData.signs[`${tileX},${tileY}`] = String(text || "").slice(0, 120);
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "SIGN_UPDATED", tileX, tileY, text: worldData.signs[`${tileX},${tileY}`], by: username });
            break;
          }

          case "UPDATE_DOOR": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldAuthorized(worldData, username)) {
              sendLockAlert(ws, worldData);
              return;
            }
            const { tileX, tileY, label, targetWorld } = data;
            worldData.doors = worldData.doors || {};
            worldData.doors[`${tileX},${tileY}`] = {
              label: String(label || "DOOR").slice(0, 24),
              targetWorld: String(targetWorld || "START").toUpperCase().slice(0, 24),
            };
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "DOOR_UPDATED", tileX, tileY, door: worldData.doors[`${tileX},${tileY}`], by: username });
            break;
          }

          case "SET_WEATHER": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldAuthorized(worldData, username)) {
              sendLockAlert(ws, worldData);
              return;
            }
            worldData.weather = data.weather || "DAY";
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "WEATHER_UPDATED", weather: worldData.weather, by: username });
            break;
          }

          case "PULL_PLAYER": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldOwner(worldData, username)) {
              sendLockAlert(ws, worldData);
              return;
            }
            const players = activeWorlds.get(currentWorld);
            if (players) {
              for (const [, p] of players) {
                if (p.username === data.target) {
                  p.ws.send(JSON.stringify({ type: "TELEPORT", x: Number(data.x) || p.x, y: Number(data.y) || p.y, reason: `${username} pulled you!` }));
                  break;
                }
              }
            }
            break;
          }

          case "KICK_PLAYER": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldOwner(worldData, username)) {
              sendLockAlert(ws, worldData);
              return;
            }
            const players = activeWorlds.get(currentWorld);
            if (players) {
              for (const [id, p] of players) {
                if (p.username === data.target) {
                  p.ws.send(JSON.stringify({ type: "KICKED" }));
                  players.delete(id);
                  broadcastToWorld(currentWorld, { type: "PLAYER_LEFT", username: p.username, playerId: id });
                  break;
                }
              }
            }
            break;
          }

          case "BAN_PLAYER": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldOwner(worldData, username)) {
              sendLockAlert(ws, worldData);
              return;
            }
            const target = sanitizeUsername(data.target);
            if (!target || target === username) return;
            worldData.bans = worldData.bans || [];
            if (!worldData.bans.includes(target)) worldData.bans.push(target);
            saveWorldsToDisk();
            const players = activeWorlds.get(currentWorld);
            if (players) {
              for (const [id, p] of players) {
                if (p.username === target) {
                  p.ws.send(JSON.stringify({ type: "KICKED" }));
                  players.delete(id);
                  broadcastToWorld(currentWorld, { type: "PLAYER_LEFT", username: p.username, playerId: id });
                  break;
                }
              }
            }
            break;
          }

          case "UNBAN_PLAYER": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldOwner(worldData, username)) {
              sendLockAlert(ws, worldData);
              return;
            }
            const target = sanitizeUsername(data.target);
            if (!target) return;
            worldData.bans = (worldData.bans || []).filter((u) => u !== target);
            saveWorldsToDisk();
            break;
          }

          case "PLANT_TREE": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldAuthorized(worldData, username) && !worldData.lock?.isPublic) {
              sendLockAlert(ws, worldData);
              return;
            }
            const { tileX, tileY, seedId, growTime, spliceWith } = data;
            worldData.trees = (worldData.trees || []).filter((t) => !(t.x === tileX && t.y === tileY));
            const newTree = {
              id: `tree_${tileX}_${tileY}_${Date.now()}`,
              x: tileX,
              y: tileY,
              seedId,
              plantedAt: Date.now(),
              growTime: growTime || 30,
              spliceWith: spliceWith || null,
            };
            worldData.trees.push(newTree);
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "TREE_PLANTED", tree: newTree, by: username });
            break;
          }

          case "HARVEST_TREE": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldAuthorized(worldData, username) && !worldData.lock?.isPublic) {
              sendLockAlert(ws, worldData);
              return;
            }
            const { tileX, tileY } = data;
            const idx = (worldData.trees || []).findIndex((t) => t.x === tileX && t.y === tileY);
            if (idx !== -1) {
              const harvested = worldData.trees.splice(idx, 1)[0];
              saveWorldsToDisk();
              broadcastToWorld(currentWorld, { type: "TREE_HARVESTED", tileX, tileY, tree: harvested, by: username });
            }
            break;
          }

          case "CLAIM_WORLD_LOCK": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (worldData.lock) return;
            worldData.lock = {
              owner: username,
              type: data.lockType || "WORLD_LOCK",
              tileX: data.tileX,
              tileY: data.tileY,
              claimedAt: Date.now(),
              accessList: [],
              isPublic: false,
            };
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "WORLD_LOCK_UPDATED", lock: worldData.lock, by: username });
            break;
          }

          case "EDIT_WORLD_LOCK": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            if (!isWorldOwner(worldData, username)) return;
            if (data.action === "addAccess") {
              const target = sanitizeUsername(data.targetUser);
              if (target && !worldData.lock.accessList.includes(target)) worldData.lock.accessList.push(target);
            } else if (data.action === "removeAccess") {
              worldData.lock.accessList = worldData.lock.accessList.filter((u) => u !== data.targetUser);
            } else if (data.action === "togglePublic") {
              worldData.lock.isPublic = !worldData.lock.isPublic;
            } else if (data.action === "breakLock") {
              worldData.lock = null;
            }
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "WORLD_LOCK_UPDATED", lock: worldData.lock, by: username });
            break;
          }

          case "DROP_ITEM": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            const count = Number(data.count);
            if (!Number.isInteger(count) || count < 1 || count > 200) return;
            const droppedItem = {
              id: "drop_" + Math.random().toString(36).slice(2, 11),
              itemId: data.itemId,
              itemName: String(data.itemName || "Item").slice(0, 40),
              icon: String(data.icon || "📦").slice(0, 8),
              count,
              x: Number.isFinite(Number(data.x)) ? Number(data.x) : 1600,
              y: Number.isFinite(Number(data.y)) ? Number(data.y) : 700,
              vx: typeof data.vx === "number" ? data.vx : (Math.random() - 0.5) * 4,
              vy: typeof data.vy === "number" ? data.vy : -4 - Math.random() * 3,
              droppedBy: username,
              droppedAt: Date.now(),
            };
            worldData.droppedItems = worldData.droppedItems || [];
            worldData.droppedItems.push(droppedItem);
            saveWorldsToDisk();
            broadcastToWorld(currentWorld, { type: "ITEM_DROPPED", item: droppedItem, by: username });
            break;
          }

          case "PICKUP_ITEM": {
            if (!currentWorld) return;
            const worldData = getOrCreateWorld(currentWorld);
            const idx = (worldData.droppedItems || []).findIndex((d) => d.id === data.dropId);
            if (idx !== -1) {
              const picked = worldData.droppedItems.splice(idx, 1)[0];
              saveWorldsToDisk();
              ws.send(JSON.stringify({ type: "ITEM_COLLECTED_SELF", item: picked }));
              broadcastToWorld(currentWorld, { type: "ITEM_PICKED_UP", dropId: data.dropId, by: username });
            }
            break;
          }

          case "TRADE_REQUEST": {
            const players = activeWorlds.get(currentWorld);
            let targetWs = null;
            if (players) {
              for (const [, p] of players) {
                if (p.username === data.targetUsername) {
                  targetWs = p.ws;
                  break;
                }
              }
            }
            if (targetWs && targetWs.readyState === WebSocket.OPEN) {
              const tradeId = "trade_" + Date.now();
              activeTrades.set(tradeId, {
                id: tradeId,
                userA: username,
                userB: data.targetUsername,
                offerA: { items: [], gems: 0, accepted: false, confirmed: false },
                offerB: { items: [], gems: 0, accepted: false, confirmed: false },
              });
              targetWs.send(JSON.stringify({ type: "TRADE_INVITE", from: username, tradeId }));
            }
            break;
          }

          case "TRADE_UPDATE": {
            const trade = activeTrades.get(data.tradeId);
            if (!trade || (trade.userA !== username && trade.userB !== username)) return;
            const myOffer = trade.userA === username ? trade.offerA : trade.offerB;
            myOffer.items = Array.isArray(data.items) ? data.items : [];
            myOffer.gems = Math.max(0, Math.floor(Number(data.gems) || 0));
            trade.offerA.accepted = false;
            trade.offerB.accepted = false;
            broadcastToWorld(currentWorld, { type: "TRADE_STATE_SYNC", tradeId: data.tradeId, trade });
            break;
          }

          case "TRADE_ACCEPT": {
            const trade = activeTrades.get(data.tradeId);
            if (!trade) return;
            if (trade.userA === username) trade.offerA.accepted = true;
            if (trade.userB === username) trade.offerB.accepted = true;
            broadcastToWorld(currentWorld, { type: "TRADE_STATE_SYNC", tradeId: data.tradeId, trade });
            break;
          }

          case "TRADE_CONFIRM": {
            const trade = activeTrades.get(data.tradeId);
            if (!trade) return;
            if (trade.userA === username) trade.offerA.confirmed = true;
            if (trade.userB === username) trade.offerB.confirmed = true;
            if (trade.offerA.confirmed && trade.offerB.confirmed) {
              broadcastToWorld(currentWorld, { type: "TRADE_COMPLETED", tradeId: data.tradeId, trade });
              activeTrades.delete(data.tradeId);
            } else {
              broadcastToWorld(currentWorld, { type: "TRADE_STATE_SYNC", tradeId: data.tradeId, trade });
            }
            break;
          }

          case "TRADE_CANCEL": {
            if (activeTrades.has(data.tradeId)) {
              activeTrades.delete(data.tradeId);
              broadcastToWorld(currentWorld, { type: "TRADE_CANCELLED", tradeId: data.tradeId, by: username });
            }
            break;
          }

          case "CHAT": {
            if (!currentWorld || isRateLimited(chatTimestamps, 5, 3000)) return;
            broadcastToWorld(currentWorld, { type: "CHAT_MESSAGE", username, message: String(data.message || "").slice(0, 100) });
            break;
          }
        }
      } catch (e) {
        console.error("[WebSocket Error]", e.message);
      }
    });

    ws.on("close", () => {
      if (currentWorld && activeWorlds.has(currentWorld)) {
        const players = activeWorlds.get(currentWorld);
        players.delete(playerId);
        broadcastToWorld(currentWorld, { type: "PLAYER_LEFT", username, playerId });
        if (players.size === 0) activeWorlds.delete(currentWorld);
      }
    });
  });
}
