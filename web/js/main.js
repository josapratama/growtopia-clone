/**
 * main.js — Main Game Orchestrator & Input Controller
 */

import { BLOCK_SIZE, WORLD_WIDTH, ITEMS, getItemById, INTERACTION_REACH } from "./constants.js";
import { state, addXP } from "./state.js";
import { sound } from "./audio.js";
import { generateWorld } from "./world.js";
import { updatePhysics } from "./physics.js";
import { render } from "./renderer.js";
import { handleSeedPlanting, handleHarvestTree } from "./farming.js";
import { handleLockPlacement, canModifyTile } from "./locks.js";
import { updateDroppedItems, spawnDroppedItem, consumeFromBackpack } from "./items.js";
import { updateParticles, addBlockDebris } from "./particles.js";
import { startTradeWith, initTradeControls } from "./trade.js";
import { handleSlashCommand } from "./commands.js";
import { initWebSocket, sendWs, syncPlayerState } from "./network.js";
import {
  showToast,
  addChat,
  renderBackpackUI,
  updateEquipmentHUD,
  updateHudLockBadge,
  populateShop,
  showModal,
  hideModal,
  hideAllModals,
  closeItemActionModal,
} from "./ui.js";

import { handleBlockClick, openWorldLockModal } from "./inputHandlers.js";

const canvas = document.getElementById("game-canvas");
const ctx = canvas.getContext("2d");

// ─────────────────────────────────────────────────────────────
// WORLD ENTER & LEAVE
// ─────────────────────────────────────────────────────────────
export function enterWorld(worldName) {
  state.currentWorldName = worldName.toUpperCase().trim() || "MAIN";
  state.world = generateWorld(state.currentWorldName);
  state.trees = [];
  state.worldLock = null;
  state.droppedItems = [];
  state.blockDamage.clear();
  state.remotePlayers.clear();
  state.weather = "DAY";

  // Position player directly at White Door
  const doorX = Math.floor(WORLD_WIDTH / 2);
  state.player.x = doorX * BLOCK_SIZE + 4;
  state.player.y = (24 - 3) * BLOCK_SIZE;
  state.player.vx = 0;
  state.player.vy = 0;

  sound.door();

  // Update HUD
  document.getElementById("hud-world-name").innerText = state.currentWorldName;
  document.getElementById("hud-gems").innerText = state.gems;
  document.getElementById("hud-players").innerText = 1;
  const lvlEl = document.getElementById("hud-level");
  if (lvlEl) lvlEl.innerText = `Lv. ${state.level}`;

  updateHudLockBadge();
  updateEquipmentHUD();

  // Show In-Game HUDs
  document.getElementById("top-hud").style.display = "flex";
  document.getElementById("chat-bar-container").style.display = "flex";
  document.getElementById("backpack-bar").style.display = "flex";
  hideAllModals();

  state.screen = "WORLD_VIEW";
  renderBackpackUI();

  addChat("World", `Welcome to ${state.currentWorldName}! Dual-layer & Tools active.`);

  sendWs({
    type: "JOIN_WORLD",
    world: state.currentWorldName,
    username: state.username,
    x: state.player.x,
    y: state.player.y,
    wearables: state.wearables,
  });
}

export function leaveWorld() {
  sound.door();
  state.screen = "WORLD_SELECT";
  document.getElementById("top-hud").style.display = "none";
  document.getElementById("chat-bar-container").style.display = "none";
  document.getElementById("backpack-bar").style.display = "none";
  showModal("modal-world-select");
}

// ─────────────────────────────────────────────────────────────
// TILE INTERACTION CONTROLLER
// ─────────────────────────────────────────────────────────────
function initInputListeners() {
  window.addEventListener("keydown", e => {
    sound.init(); // Activate Web Audio Context on gesture
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

    if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") state.keys.left = true;
    if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") state.keys.right = true;
    if (e.key === "ArrowUp" || e.key === "w" || e.key === "W" || e.key === " ") state.keys.jump = true;

    // Number hotkeys 1-9
    const num = parseInt(e.key);
    if (!isNaN(num) && num >= 1 && num <= state.backpack.length) {
      state.selectedSlot = num - 1;
      renderBackpackUI();
    }

    // Door Entry on Up / Enter
    if (e.key === "Enter" || e.key === "w" || e.key === "ArrowUp") {
      const playerTileX = Math.floor((state.player.x + 12) / BLOCK_SIZE);
      const playerTileY = Math.floor((state.player.y + 15) / BLOCK_SIZE);
      const doorKey = `${playerTileX},${playerTileY}`;

      if (state.world.fg[playerTileY]?.[playerTileX] === ITEMS.DOOR.id) {
        const door = state.world.doors?.get(doorKey) || { targetWorld: "MAIN" };
        if (door.targetWorld === "EXIT") {
          leaveWorld();
        } else {
          enterWorld(door.targetWorld);
        }
        return;
      }
    }

    if (e.key === "Enter") {
      const chatInput = document.getElementById("chat-input");
      if (chatInput && document.activeElement !== chatInput) {
        chatInput.focus();
        e.preventDefault();
      }
    }
  });

  window.addEventListener("keyup", e => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") state.keys.left = false;
    if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") state.keys.right = false;
    if (e.key === "ArrowUp" || e.key === "w" || e.key === "W" || e.key === " ") state.keys.jump = false;
  });

  canvas.addEventListener("mousedown", e => {
    sound.init();
    if (state.screen !== "WORLD_VIEW") return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const canvasX = (e.clientX - rect.left) * scaleX;
    const canvasY = (e.clientY - rect.top) * scaleY;

    const worldX = canvasX + state.camera.x;
    const worldY = canvasY + state.camera.y;

    const tileX = Math.floor(worldX / BLOCK_SIZE);
    const tileY = Math.floor(worldY / BLOCK_SIZE);

    handleBlockClick(tileX, tileY);
  });

  // Chat Input Listener
  const chatInput = document.getElementById("chat-input");
  chatInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      const text = chatInput.value.trim();
      if (text) {
        if (text.startsWith("/")) {
          handleSlashCommand(text);
        } else {
          addChat(state.username, text);
          state.chatBubbles.set(state.username, { text, timer: 240 });
          sendWs({
            type: "CHAT",
            message: text,
          });
        }
        chatInput.value = "";
      }
      chatInput.blur();
    }
  });

  // DOM Modals Event Hooks
  document.getElementById("menu-btn-play").onclick = () => {
    hideAllModals();
    showModal("modal-login");
  };
  document.getElementById("menu-btn-guest").onclick = () => {
    hideAllModals();
    showModal("modal-world-select");
  };
  document.getElementById("login-close").onclick = () => {
    hideAllModals();
    showModal("modal-main-menu");
  };
  document.getElementById("login-form").onsubmit = e => {
    e.preventDefault();
    state.username = document.getElementById("login-username").value.trim() || state.username;
    hideAllModals();
    showModal("modal-world-select");
  };
  document.getElementById("world-search-form").onsubmit = e => {
    e.preventDefault();
    const wName = document.getElementById("world-search-input").value.trim();
    enterWorld(wName);
  };
  document.getElementById("btn-exit-world").onclick = leaveWorld;
  document.getElementById("btn-shop").onclick = () => {
    populateShop();
    showModal("modal-shop");
  };
  document.getElementById("shop-close").onclick = () => hideModal("modal-shop");

  // Door Modal
  const doorClose = document.getElementById("door-close");
  if (doorClose) doorClose.onclick = () => hideModal("modal-door");
  const doorSave = document.getElementById("door-save-btn");
  if (doorSave) {
    doorSave.onclick = () => {
      if (state.activeDoorTile) {
        const targetWorld = document.getElementById("door-target-input").value.trim() || "MAIN";
        const label = document.getElementById("door-label-input").value.trim();
        const { tileX, tileY } = state.activeDoorTile;
        state.world.doors.set(`${tileX},${tileY}`, { targetWorld, label });
        sendWs({ type: "UPDATE_DOOR", tileX, tileY, targetWorld, label });
        showToast(`Door leads to ${targetWorld}!`);
      }
      hideModal("modal-door");
    };
  }

  // Sign Modal
  const signClose = document.getElementById("sign-close");
  if (signClose) signClose.onclick = () => hideModal("modal-sign");
  const signSave = document.getElementById("sign-save-btn");
  if (signSave) {
    signSave.onclick = () => {
      if (state.activeSignTile) {
        const text = document.getElementById("sign-text-input").value.trim();
        const { tileX, tileY } = state.activeSignTile;
        state.world.signs.set(`${tileX},${tileY}`, { text, owner: state.username });
        sendWs({ type: "UPDATE_SIGN", tileX, tileY, text });
        showToast("Sign updated!");
      }
      hideModal("modal-sign");
    };
  }

  // Profile Modal Close
  const profileClose = document.getElementById("profile-close");
  if (profileClose) profileClose.onclick = () => hideModal("modal-player-profile");

  // World Lock Actions
  document.getElementById("world-lock-close").onclick = () => hideModal("modal-world-lock");
  document.getElementById("wl-done-btn").onclick = () => hideModal("modal-world-lock");
  document.getElementById("wl-add-access-btn").onclick = () => {
    const target = document.getElementById("wl-add-access-input").value.trim();
    if (target) {
      sendWs({
        type: "EDIT_WORLD_LOCK",
        action: "addAccess",
        targetUser: target,
      });
      document.getElementById("wl-add-access-input").value = "";
      hideModal("modal-world-lock");
    }
  };
  document.getElementById("wl-break-btn").onclick = () => {
    if (confirm("Are you sure you want to break and reclaim this World Lock?")) {
      sendWs({
        type: "EDIT_WORLD_LOCK",
        action: "breakLock",
      });
      consumeFromBackpack(state.selectedSlot, 0); // Refresh
      hideModal("modal-world-lock");
    }
  };

  // Item Action Modal
  document.getElementById("item-action-close").onclick = closeItemActionModal;
  document.getElementById("btn-item-cancel").onclick = closeItemActionModal;
  document.getElementById("btn-drop-item").onclick = () => {
    if (state.activeItemActionIdx !== null) {
      const b = state.backpack[state.activeItemActionIdx];
      const slider = document.getElementById("drop-qty-slider");
      const dropCount = parseInt(slider.value) || 1;
      const actual = Math.min(dropCount, b.count);

      consumeFromBackpack(state.activeItemActionIdx, actual);
      const throwVx = (state.player.facingRight ? 1 : -1) * 4.5;
      spawnDroppedItem(b.item.id, actual, state.player.x + 12, state.player.y + 12, throwVx, -4, state.username);
      closeItemActionModal();
    }
  };

  const trashBtn = document.getElementById("btn-trash-item");
  if (trashBtn) {
    trashBtn.onclick = () => {
      if (state.activeItemActionIdx !== null) {
        const b = state.backpack[state.activeItemActionIdx];
        if (b.item.type === "tool") {
          showToast("Cannot trash permanent tools!");
          return;
        }
        const slider = document.getElementById("drop-qty-slider");
        const trashCount = parseInt(slider.value) || 1;
        const actual = Math.min(trashCount, b.count);

        consumeFromBackpack(state.activeItemActionIdx, actual);
        const recycledGems = Math.max(1, Math.floor(actual / 4));
        state.gems += recycledGems;
        document.getElementById("hud-gems").innerText = state.gems;
        sound.gem();
        showToast(`Recycled ${b.item.name} x${actual} into +${recycledGems} Gems!`);
        addChat("Recycle", `Recycled ${b.item.name} x${actual} into +${recycledGems} Gems 💎.`);
        closeItemActionModal();
      }
    };
  }

  // Trade Modal Controls
  initTradeControls();

  // Mobile Touch Controls
  const setupTouch = (id, key) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("touchstart", e => {
      e.preventDefault();
      sound.init();
      state.keys[key] = true;
    });
    el.addEventListener("touchend", e => {
      e.preventDefault();
      state.keys[key] = false;
    });
  };
  setupTouch("touch-left", "left");
  setupTouch("touch-right", "right");
  setupTouch("touch-jump", "jump");

  // Popular & Active Worlds Grid + Leaderboard
  const popularWorlds = ["MAIN", "START", "TRADE", "FARM", "PARKOUR", "CASINO"];
  const popGrid = document.getElementById("popular-worlds-grid");
  const lbEl = document.getElementById("leaderboard-list");

  const renderWorldCards = (worlds) => {
    if (!popGrid) return;
    popGrid.innerHTML = "";
    worlds.forEach(({ name, playerCount, lockOwner }) => {
      const card = document.createElement("div");
      card.className = "world-card";
      const title = document.createElement("strong");
      title.textContent = `🌍 ${name}`;
      const sub = document.createElement("span");
      sub.style.color = playerCount > 0 ? "#4ade80" : "#94a3b8";
      sub.textContent = playerCount > 0 ? `${playerCount} online` : (lockOwner ? `🔒 ${lockOwner}` : "Open");
      card.appendChild(title);
      card.appendChild(document.createElement("br"));
      card.appendChild(sub);
      card.onclick = () => enterWorld(name);
      popGrid.appendChild(card);
    });
  };

  renderWorldCards(popularWorlds.map((name) => ({ name, playerCount: 0, lockOwner: null })));

  fetch("/api/worlds")
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data?.worlds) return;
      const merged = new Map();
      data.worlds.forEach((w) => merged.set(w.name, w));
      popularWorlds.forEach((n) => {
        if (!merged.has(n)) merged.set(n, { name: n, playerCount: 0, lockOwner: null });
      });
      renderWorldCards(Array.from(merged.values()).slice(0, 9));
    })
    .catch(() => {});

  if (lbEl) {
    fetch("/api/leaderboard")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!Array.isArray(data?.leaderboard) || data.leaderboard.length === 0) return;
        lbEl.innerHTML = "";
        data.leaderboard.slice(0, 6).forEach((entry, idx) => {
          const row = document.createElement("div");
          row.className = "world-card";
          row.style.padding = "4px 6px";
          row.textContent = `#${idx + 1} ${entry.username} — 💎 ${entry.gems}`;
          lbEl.appendChild(row);
        });
      })
      .catch(() => {});
  }

  setInterval(() => {
    if (state.inWorld) syncPlayerState();
  }, 15000);
}

// ─────────────────────────────────────────────────────────────
// MAIN GAME LOOP
// ─────────────────────────────────────────────────────────────
function gameLoop() {
  if (state.screen === "WORLD_VIEW") {
    updatePhysics(canvas);
    updateDroppedItems();
    updateParticles();
  }
  render(ctx, canvas);
  requestAnimationFrame(gameLoop);
}

// Start Engine
initWebSocket();
initInputListeners();
showModal("modal-main-menu");
requestAnimationFrame(gameLoop);
