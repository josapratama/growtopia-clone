const test = require("node:test");
const assert = require("node:assert/strict");
const { WebSocket } = require("ws");
const { MSG_TYPES } = require("../server/engine/protocol");
const { Tilemap } = require("../server/engine/tilemap");
const { server, players } = require("../server/server");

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

test("netcode protocol, tilemap, and disconnect cleanup work", async (t) => {
  assert.ok(MSG_TYPES.JOIN);
  const tm = new Tilemap(20, 10);
  assert.equal(tm.width, 20);

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const wsUrl = `ws://127.0.0.1:${port}`;
  t.after(() => server.close());

  const ws1 = new WebSocket(wsUrl);
  const ws2 = new WebSocket(wsUrl);
  await Promise.all([
    new Promise((r) => ws1.once("open", r)),
    new Promise((r) => ws2.once("open", r)),
  ]);
  t.after(() => {
    ws1.close();
    ws2.close();
  });

  ws1.send(JSON.stringify({ type: MSG_TYPES.JOIN, name: "Alice" }));
  await onceMsg(ws1, (m) => m.type === MSG_TYPES.INIT_WORLD);

  ws2.send(JSON.stringify({ type: MSG_TYPES.JOIN, name: "Bob" }));
  const init2 = await onceMsg(ws2, (m) => m.type === MSG_TYPES.INIT_WORLD);
  assert.equal(players.size, 2);

  ws2.close();
  const leaveMsg = await onceMsg(ws1, (m) => m.type === "PLAYER_LEAVE");
  assert.equal(leaveMsg.id, init2.selfId);
  assert.equal(players.size, 1);
});
