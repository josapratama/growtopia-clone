import { BLOCK_SIZE, WORLD_WIDTH, ITEMS, getItemById, INTERACTION_REACH } from "./constants.js";
import { state, addXP } from "./state.js";
import { sound } from "./audio.js";
import { handleSeedPlanting, handleHarvestTree } from "./farming.js";
import { handleLockPlacement, canModifyTile } from "./locks.js";
import { spawnDroppedItem, consumeFromBackpack } from "./items.js";
import { addBlockDebris } from "./particles.js";
import { startTradeWith } from "./trade.js";
import { sendWs } from "./network.js";
import {
  showToast,
  addChat,
  renderBackpackUI,
  updateEquipmentHUD,
  updateHudLockBadge,
  showModal,
  hideModal,
} from "./ui.js";

export function handleBlockClick(tileX, tileY) {
  if (tileX < 0 || tileX >= WORLD_WIDTH || tileY < 0 || tileY >= 60) return;

  const p = state.player;
  const playerCenterX = p.x + p.w / 2;
  const playerCenterY = p.y + p.h / 2;
  const targetX = tileX * BLOCK_SIZE + BLOCK_SIZE / 2;
  const targetY = tileY * BLOCK_SIZE + BLOCK_SIZE / 2;
  const dist = Math.hypot(playerCenterX - targetX, playerCenterY - targetY);

  if (dist > INTERACTION_REACH) {
    showToast("Too far away!");
    return;
  }

  // Check World Lock build permissions
  if (!canModifyTile(tileX, tileY)) {
    showToast(`World is locked by ${state.worldLock.owner}!`);
    sound.punch();
    return;
  }

  const selected = state.backpack[state.selectedSlot];
  if (!selected) return;
  const item = selected.item;

  p.punching = true;
  p.punchTimer = 10;

  // 1. Wrench: Inspect Tile, Tree, Sign, Door, or Player
  if (item.id === ITEMS.WRENCH.id) {
    handleWrenchClick(tileX, tileY);
    return;
  }

  // 2. Fist / Punch / Pickaxe / Golden Pickaxe: Break Block or Harvest Tree
  if (item.id === ITEMS.FIST.id || item.id === ITEMS.PICKAXE.id || item.id === ITEMS.GOLDEN_PICKAXE?.id) {
    handlePunchClick(tileX, tileY, item);
    return;
  }

  // 3. Lock Placement
  if (item.type === "lock") {
    handleLockPlacement(tileX, tileY, item);
    return;
  }

  // 4. Seed Planting
  if (item.type === "seed") {
    handleSeedPlanting(tileX, tileY, item);
    return;
  }

  // 5. Background Wallpaper Placement
  if (item.type === "background") {
    handleBackgroundPlacement(tileX, tileY, item);
    return;
  }

  // 6. Block / Door / Platform / Sign / Weather Placement
  if (item.type === "block" || item.type === "door" || item.type === "platform" || item.type === "sign") {
    handleBlockPlacement(tileX, tileY, item);
    return;
  }
}

function handlePunchClick(tileX, tileY, toolItem) {
  // Check tree first
  const treeIdx = state.trees.findIndex(t => t.x === tileX && t.y === tileY);
  if (treeIdx !== -1) {
    handleHarvestTree(tileX, tileY, treeIdx);
    return;
  }

  // Determine hit power bonus (Pickaxe breaks faster, Golden Pickaxe even faster!)
  const isGoldenPickaxe = toolItem?.id === ITEMS.GOLDEN_PICKAXE?.id || state.wearables.hand === ITEMS.GOLDEN_PICKAXE?.id;
  const isPickaxe = toolItem?.id === ITEMS.PICKAXE.id || state.wearables.hand === ITEMS.PICKAXE.id;
  const hitDamage = isGoldenPickaxe ? 3 : (isPickaxe ? 2 : 1);

  // 1. Check Foreground Block
  const fgBlockId = state.world.fg[tileY]?.[tileX];
  if (fgBlockId !== null && fgBlockId !== undefined) {
    if (fgBlockId === ITEMS.BEDROCK.id) {
      showToast("Bedrock cannot be destroyed!");
      sound.punch();
      return;
    }

    const key = `fg_${tileX},${tileY}`;
    const currentHits = (state.blockDamage.get(key) || 0) + hitDamage;
    const blockItem = getItemById(fgBlockId);
    const neededHits = blockItem ? blockItem.hits : 3;

    if (currentHits >= neededHits) {
      // Destroy FG block
      state.world.fg[tileY][tileX] = null;
      state.blockDamage.delete(key);
      sound.breakBlock();
      addBlockDebris(tileX * BLOCK_SIZE + 16, tileY * BLOCK_SIZE + 16, blockItem ? blockItem.color : "#8b4513");

      spawnDroppedItem(fgBlockId, 1, tileX * BLOCK_SIZE + 16, tileY * BLOCK_SIZE + 16);
      if (blockItem && blockItem.seedId && Math.random() < 0.35) {
        spawnDroppedItem(blockItem.seedId, 1, tileX * BLOCK_SIZE + 16, tileY * BLOCK_SIZE + 16);
      }
      const gemVal = Math.floor(1 + Math.random() * 3);
      state.gems += gemVal;
      document.getElementById("hud-gems").innerText = state.gems;
      addXP(blockItem ? blockItem.xp : 5);

      sendWs({
        type: "BLOCK_ACTION",
        tileX,
        tileY,
        action: "break",
        blockId: fgBlockId,
      });
    } else {
      state.blockDamage.set(key, currentHits);
      sound.punch();
    }
    return;
  }

  // 2. Check Background Wallpaper (if FG is empty)
  const bgBlockId = state.world.bg[tileY]?.[tileX];
  if (bgBlockId !== null && bgBlockId !== undefined) {
    const key = `bg_${tileX},${tileY}`;
    const currentHits = (state.blockDamage.get(key) || 0) + hitDamage;
    const bgItem = getItemById(bgBlockId);
    const neededHits = bgItem ? bgItem.hits : 2;

    if (currentHits >= neededHits) {
      // Destroy BG wallpaper
      state.world.bg[tileY][tileX] = null;
      state.blockDamage.delete(key);
      sound.breakBlock();
      addBlockDebris(tileX * BLOCK_SIZE + 16, tileY * BLOCK_SIZE + 16, bgItem ? bgItem.color : "#542a0c");

      spawnDroppedItem(bgBlockId, 1, tileX * BLOCK_SIZE + 16, tileY * BLOCK_SIZE + 16);
      addXP(bgItem ? bgItem.xp : 3);

      sendWs({
        type: "BG_BLOCK_ACTION",
        tileX,
        tileY,
        action: "break",
        blockId: bgBlockId,
      });
    } else {
      state.blockDamage.set(key, currentHits);
      sound.punch();
    }
  }
}

function handleBackgroundPlacement(tileX, tileY, item) {
  if (state.world.bg[tileY]?.[tileX] !== null) {
    showToast("Background already placed here!");
    return;
  }

  consumeFromBackpack(state.selectedSlot, 1);
  state.world.bg[tileY][tileX] = item.id;
  sound.placeBlock();

  sendWs({
    type: "BG_BLOCK_ACTION",
    tileX,
    tileY,
    action: "place",
    blockId: item.id,
  });
}

function handleBlockPlacement(tileX, tileY, item) {
  if (state.world.fg[tileY]?.[tileX] !== null) {
    showToast("Tile already occupied!");
    return;
  }

  // Prevent placing solid block inside player
  const p = state.player;
  const tilePixelX = tileX * BLOCK_SIZE;
  const tilePixelY = tileY * BLOCK_SIZE;
  const overlap =
    p.x < tilePixelX + BLOCK_SIZE &&
    p.x + p.w > tilePixelX &&
    p.y < tilePixelY + BLOCK_SIZE &&
    p.y + p.h > tilePixelY;

  if (overlap && item.solid) {
    showToast("Cannot place block inside yourself!");
    return;
  }

  consumeFromBackpack(state.selectedSlot, 1);
  state.world.fg[tileY][tileX] = item.id;
  sound.placeBlock();

  // If Weather Machine, activate weather immediately
  if (item.weather) {
    state.weather = item.weather;
    showToast(`Weather changed to ${item.weather}!`);
  }

  // If Sign, initialize default message
  if (item.id === ITEMS.SIGN.id) {
    state.world.signs.set(`${tileX},${tileY}`, {
      text: "Welcome to my world!",
      owner: state.username,
    });
  }

  // If Door, initialize default door
  if (item.id === ITEMS.DOOR.id) {
    state.world.doors.set(`${tileX},${tileY}`, {
      targetWorld: "MAIN",
      label: "Door",
    });
  }

  sendWs({
    type: "BLOCK_ACTION",
    tileX,
    tileY,
    action: "place",
    blockId: item.id,
  });
}

function handleWrenchClick(tileX, tileY) {
  const clickWorldX = tileX * BLOCK_SIZE + 16;
  const clickWorldY = tileY * BLOCK_SIZE + 16;

  // 1. Wrench Player -> Profile & Trade
  for (const [uname, p] of state.remotePlayers.entries()) {
    const dist = Math.hypot(p.x + 12 - clickWorldX, p.y + 15 - clickWorldY);
    if (dist < 40) {
      openPlayerProfileModal(uname);
      return;
    }
  }

  // 2. Wrench World Lock
  if (state.worldLock && state.worldLock.tileX === tileX && state.worldLock.tileY === tileY) {
    openWorldLockModal();
    return;
  }

  // 3. Wrench Door -> Configure Destination & Label
  const blockId = state.world.fg[tileY]?.[tileX];
  if (blockId === ITEMS.DOOR.id) {
    openDoorModal(tileX, tileY);
    return;
  }

  // 4. Wrench Sign -> Edit Message
  if (blockId === ITEMS.SIGN.id) {
    openSignModal(tileX, tileY);
    return;
  }

  // 5. Wrench Tree
  const tree = state.trees.find(t => t.x === tileX && t.y === tileY);
  if (tree) {
    const seedItem = getItemById(tree.seedId);
    const elapsed = (Date.now() - tree.plantedAt) / 1000;
    const remaining = Math.max(0, Math.ceil(tree.growTime - elapsed));
    alert(`🌳 ${seedItem ? seedItem.name : "Tree"}\nStatus: ${remaining > 0 ? `${remaining}s until mature` : "Ready to harvest! Punch to collect loot."}`);
    return;
  }

  if (blockId !== null && blockId !== undefined) {
    const item = getItemById(blockId);
    alert(`🧱 ${item ? item.name : "Block"}\nType: ${item ? item.type : "Unknown"}`);
  }
}

// ─────────────────────────────────────────────────────────────
// DIALOG HELPERS (Profile, Door, Sign, World Lock)
// ─────────────────────────────────────────────────────────────
function openPlayerProfileModal(uname) {
  const modal = document.getElementById("modal-player-profile");
  if (!modal) return;
  document.getElementById("profile-username").innerText = uname;
  document.getElementById("profile-level").innerText = "Growtopian Explorer";

  document.getElementById("btn-profile-trade").onclick = () => {
    hideModal("modal-player-profile");
    startTradeWith(uname);
  };
  document.getElementById("btn-profile-pull").onclick = () => {
    if (!state.worldLock || state.worldLock.owner !== state.username) {
      showToast("Only world owner can pull players!");
      return;
    }
    sendWs({ type: "PULL_PLAYER", target: uname, x: state.player.x, y: state.player.y });
    showToast(`Pulled ${uname}!`);
    hideModal("modal-player-profile");
  };

  showModal("modal-player-profile");
}

function openDoorModal(tileX, tileY) {
  state.activeDoorTile = { tileX, tileY };
  const key = `${tileX},${tileY}`;
  const door = state.world.doors?.get(key) || { targetWorld: "MAIN", label: "Door" };

  const targetInput = document.getElementById("door-target-input");
  const labelInput = document.getElementById("door-label-input");
  if (targetInput) targetInput.value = door.targetWorld || "MAIN";
  if (labelInput) labelInput.value = door.label || "";

  showModal("modal-door");
}

function openSignModal(tileX, tileY) {
  state.activeSignTile = { tileX, tileY };
  const key = `${tileX},${tileY}`;
  const sign = state.world.signs.get(key) || { text: "", owner: state.username };

  const input = document.getElementById("sign-text-input");
  if (input) input.value = sign.text || "";
  showModal("modal-sign");
}

export function openWorldLockModal() {
  if (!state.worldLock) return;
  document.getElementById("wl-owner-name").innerText = state.worldLock.owner;

  const accessListEl = document.getElementById("wl-access-list");
  accessListEl.innerHTML = "";
  if (!state.worldLock.accessList || state.worldLock.accessList.length === 0) {
    accessListEl.innerText = "No other players have access.";
  } else {
    state.worldLock.accessList.forEach(uname => {
      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.justifyContent = "space-between";
      row.style.padding = "2px 0";
      row.innerHTML = `<span>👤 ${uname}</span> <button class="gt-btn red" style="padding: 2px 4px; font-size: 7px;">Remove</button>`;
      row.querySelector("button").onclick = () => {
        sendWs({
          type: "EDIT_WORLD_LOCK",
          action: "removeAccess",
          targetUser: uname,
        });
      };
      accessListEl.appendChild(row);
    });
  }

  showModal("modal-world-lock");
}

// ─────────────────────────────────────────────────────────────
// INPUT LISTENERS & DOM EVENT HOOKS
// ─────────────────────────────────────────────────────────────
