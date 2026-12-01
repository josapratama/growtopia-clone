const test = require("node:test");
const assert = require("node:assert/strict");
const protocol = require("../server/engine/protocol");
const Tilemap = require("../server/engine/tilemap");

test("netcode protocol and tilemap exports work", () => {
  assert.ok(protocol);
  assert.ok(Tilemap);
});
