import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { createAppServer } from "../server.js";

function onceMsg(ws, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS message")), 3000);
    const handler = (raw) => {
      const msg = JSON.parse(raw.toString());
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off("message", handler);
        resolve(msg);
      }
    };
    ws.on("message", handler);
  });
}

test("web server security, world lock auth, ban enforcement, drop validation, and player persistence", async (t) => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "gt-test-"));
  const { server } = createAppServer({ port: 0, dataDir: tmpData });

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;

  t.after(() => {
    server.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  });

  // 1. Path traversal & sensitive directory protection
  const rSecret = await fetch(`${baseUrl}/data/worlds.json`);
  assert.equal(rSecret.status, 403);
  const rTrav = await fetch(`${baseUrl}/..%2fREADME.md`);
  assert.equal(rTrav.status, 403);
  const rPkg = await fetch(`${baseUrl}/package.json`);
  assert.equal(rPkg.status, 403);

  // 2. API endpoints
  const rWorlds = await fetch(`${baseUrl}/api/worlds`);
  assert.equal(rWorlds.status, 200);
  const worldsJson = await rWorlds.json();
  assert.ok(Array.isArray(worldsJson.worlds));

  const rLb = await fetch(`${baseUrl}/api/leaderboard`);
  assert.equal(rLb.status, 200);
  const lbJson = await rLb.json();
  assert.ok(Array.isArray(lbJson.leaderboard));

  // 3. Connect Alice (owner) & Bob (guest)
  const wsAlice = new WebSocket(wsUrl);
  const wsBob = new WebSocket(wsUrl);
  await Promise.all([
    new Promise((r) => wsAlice.once("open", r)),
    new Promise((r) => wsBob.once("open", r)),
  ]);

  t.after(() => {
    wsAlice.close();
    wsBob.close();
  });

  wsAlice.send(JSON.stringify({ type: "JOIN_WORLD", world: "TESTLOCK", username: "Alice" }));
  await onceMsg(wsAlice, (m) => m.type === "WORLD_JOINED");

  wsBob.send(JSON.stringify({ type: "JOIN_WORLD", world: "TESTLOCK", username: "Bob" }));
  await onceMsg(wsBob, (m) => m.type === "WORLD_JOINED");

  // Alice claims World Lock
  wsAlice.send(JSON.stringify({ type: "CLAIM_WORLD_LOCK", tileX: 10, tileY: 20 }));
  await onceMsg(wsAlice, (m) => m.type === "WORLD_LOCK_UPDATED" && m.lock?.owner === "Alice");

  // Bob cannot kick Alice
  wsBob.send(JSON.stringify({ type: "KICK_PLAYER", target: "Alice" }));
  const alert = await onceMsg(wsBob, (m) => m.type === "WORLD_PROTECTION_ALERT");
  assert.match(alert.message, /locked by Alice/i);

  // Drop validation: spoofed droppedBy is overwritten by server username
  wsAlice.send(JSON.stringify({ type: "DROP_ITEM", itemId: 2, count: 5, droppedBy: "Hacker" }));
  const dropped = await onceMsg(wsAlice, (m) => m.type === "ITEM_DROPPED");
  assert.equal(dropped.item.droppedBy, "Alice");
  assert.equal(dropped.item.count, 5);

  // Sync player state & verify leaderboard updates
  wsAlice.send(JSON.stringify({ type: "SYNC_PLAYER_STATE", gems: 777, inventory: [{ id: 2, count: 10 }] }));
  await new Promise((r) => setTimeout(r, 80));
  const rLb2 = await fetch(`${baseUrl}/api/leaderboard`);
  const lb2 = await rLb2.json();
  assert.equal(lb2.leaderboard[0].username, "Alice");
  assert.equal(lb2.leaderboard[0].gems, 777);

  // Alice bans Bob -> Bob gets KICKED and cannot rejoin even with username: "Bob"
  wsAlice.send(JSON.stringify({ type: "BAN_PLAYER", target: "Bob" }));
  await onceMsg(wsBob, (m) => m.type === "KICKED");

  const wsBob2 = new WebSocket(wsUrl);
  await new Promise((r) => wsBob2.once("open", r));
  wsBob2.send(JSON.stringify({ type: "JOIN_WORLD", world: "TESTLOCK", username: "Bob" }));
  const banAlert = await onceMsg(wsBob2, (m) => m.type === "WORLD_PROTECTION_ALERT");
  assert.match(banAlert.message, /banned/i);

  // Alice unbans Bob -> Bob can rejoin
  wsAlice.send(JSON.stringify({ type: "UNBAN_PLAYER", target: "Bob" }));
  await new Promise((r) => setTimeout(r, 50));
  wsBob2.send(JSON.stringify({ type: "JOIN_WORLD", world: "TESTLOCK", username: "Bob" }));
  const rejoined = await onceMsg(wsBob2, (m) => m.type === "WORLD_JOINED");
  assert.equal(rejoined.world, "TESTLOCK");
  wsBob2.close();
});
