/**
 * ghrpg.mjs
 * Main entry point for Gloomhaven: The Roleplaying Game system.
 * Foundry VTT v13 / v14
 */

import { GHRPGActor }          from "./documents/actor.mjs";
import { GHRPGItem, DEFAULT_ICONS } from "./documents/item.mjs";
import { GHRPGCharacterSheet } from "./sheets/character-sheet.mjs";
import { GHRPGNPCSheet }       from "./sheets/npc-sheet.mjs";
import { GHRPGItemSheet }      from "./sheets/item-sheet.mjs";
import { registerHandlebarsHelpers } from "./helpers/handlebars.mjs";
import { buildDeck }            from "./helpers/modifier-deck.mjs";
import { ElementTracker }       from "./apps/element-tracker.mjs";
import { GMDeckApp }            from "./apps/gm-deck.mjs";
import { PerkEditorDialog }     from "./apps/perk-editor.mjs";
import { registerCombatHooks, openPlanningDialogForActor } from "./apps/combat-tracker.mjs";
import { toUuid }                from "./helpers/uuid.mjs";
import { registerGlyphEnricher, registerGlyphs } from "./helpers/glyphs.mjs";
import { DEFAULT_ACTION_TYPE }   from "./helpers/rules.mjs";

/* ─────────────────────────────────────────
   Hooks.once("init")
   Register everything before world loads.
───────────────────────────────────────── */
Hooks.once("init", () => {
  console.log("GHRPG | Initialising Gloomhaven: The Roleplaying Game system");

  // ── Register conditions as Foundry status effects ───────────
  const GHRPG_CONDITIONS = [
    "invisible","regenerate","safeguard","strengthen","ward",
    "immobilize","muddle","pacify","poison","stun","wound"
  ];
  // Build localized name map (falls back to capitalized key before game.i18n ready)
  const conditionLabel = key => {
    const map = {
      invisible:"Invisible", regenerate:"Regenerate", safeguard:"Safeguard",
      strengthen:"Strengthen", ward:"Ward", immobilize:"Immobilize",
      muddle:"Muddle", pacify:"Pacify", poison:"Poison", stun:"Stun", wound:"Wound"
    };
    return map[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
  };
  const statusEffects = [
    ...GHRPG_CONDITIONS.map(key => ({
      id:   key,
      name: conditionLabel(key),
      img:  `systems/ghrpg/icons/conditions/${key}.png`,
    })),
    // Keep Foundry's dead/defeated for token use
    { id: "dead",     name: "Dead",     img: "icons/svg/skull.svg" },
    { id: "defeated", name: "Defeated", img: "icons/svg/downgrade.svg" },
  ];
  // v14 keys status effects by id; v13 expects a plain array.
  CONFIG.statusEffects = game.release.generation >= 14
    ? Object.fromEntries(statusEffects.map(e => [e.id, e]))
    : statusEffects;

  // ── Custom document classes ──────────────────────────────────
  CONFIG.Actor.documentClass = GHRPGActor;
  CONFIG.Item.documentClass  = GHRPGItem;

  // ── Actor sheet registrations ────────────────────────────────
  const { Actors, Items } = foundry.documents.collections;
  Actors.registerSheet("ghrpg", GHRPGCharacterSheet, {
    types:   ["character"],
    makeDefault: true,
    label:   "Character Sheet"
  });
  Actors.registerSheet("ghrpg", GHRPGNPCSheet, {
    types:   ["npc"],
    makeDefault: true,
    label:   "NPC Sheet"
  });

  // ── Item sheet registration ──────────────────────────────────
  Items.registerSheet("ghrpg", GHRPGItemSheet, {
    makeDefault: true,
    label: "Item Sheet"
  });

  // ── Handlebars helpers ────────────────────────────────────────
  registerHandlebarsHelpers();

  // ── Power-text shortcodes ([fire], [wound], [heal 2]) ────────
  registerGlyphEnricher();
  // A content module can add its own icons: Hooks.on("ghrpg.registerGlyphs", add => add({...}))
  Hooks.callAll("ghrpg.registerGlyphs", registerGlyphs);

  // ── Element Tracker world setting ────────────────────────────
  ElementTracker.registerSettings();
  GMDeckApp.registerSettings();

  // ── Migration bookkeeping ────────────────────────────────────
  game.settings.register("ghrpg", "systemMigrationVersion", {
    scope: "world", config: false, type: String, default: ""
  });

  // ── Pre-load templates ────────────────────────────────────────
  const templates = [
    "systems/ghrpg/templates/actors/parts/header.hbs",
    "systems/ghrpg/templates/actors/parts/stats.hbs",
    "systems/ghrpg/templates/actors/parts/skills.hbs",
    "systems/ghrpg/templates/actors/parts/talents.hbs",
    "systems/ghrpg/templates/actors/parts/inventory.hbs",
    "systems/ghrpg/templates/actors/parts/deck.hbs",
    "systems/ghrpg/templates/actors/parts/biography.hbs",
    "systems/ghrpg/templates/actors/npc-sheet.hbs",
    "systems/ghrpg/templates/items/item-sheet.hbs",
    "systems/ghrpg/templates/items/parts/progression.hbs",
    "systems/ghrpg/templates/items/parts/glyph-palette.hbs",
    "systems/ghrpg/templates/apps/element-tracker.hbs",
    "systems/ghrpg/templates/apps/gm-deck.hbs",
    "systems/ghrpg/templates/apps/perk-editor.hbs",
    "systems/ghrpg/templates/apps/level-up.hbs",
    "systems/ghrpg/templates/apps/planning-dialog.hbs",
    "systems/ghrpg/templates/apps/roll-dialog.hbs",
  ];
  foundry.applications.handlebars.loadTemplates(templates);

  console.log("GHRPG | System initialised.");
});

/* ─────────────────────────────────────────
   Hooks.once("ready")
   Post-init, world ready.
───────────────────────────────────────── */
Hooks.once("ready", async () => {
  console.log("GHRPG | World ready.");
  ElementTracker.registerSocket();
  if (game.user.isGM) await migrateWorld();
});

/* ─────────────────────────────────────────
   World data migration (version-gated, GM only)
───────────────────────────────────────── */
async function migrateWorld() {
  // Each entry is one migration step, gated on its own version so a world that already
  // ran an earlier step is never put through it twice.
  const STEPS  = ["0.2.19", "0.2.20", "0.2.24", "0.2.26", "0.2.27", "0.4.0"];
  const stored = game.settings.get("ghrpg", "systemMigrationVersion") || "0.0.0";
  const pending = STEPS.filter(v => foundry.utils.isNewerVersion(v, stored));
  if (!pending.length) return;
  const needs = v => pending.includes(v);
  console.log(`GHRPG | Migrating world data (${stored} → ${game.system.version}); steps: ${pending.join(", ")}`);
  let migrated = 0;

  // 0.2.19: skill lost/noExpend booleans → lostOn/expendOn strings.
  // NB: template.json defaults are merged into _source, so key off the LEGACY
  // fields (template no longer defines them — they only exist in stored data).
  const legacyItemUpdate = (item) => {
    const src = item._source.system ?? {};
    const u = {};
    if (!needs("0.2.19")) return u;
    if (item.type === "skill") {
      if (src.lost === true)          u["system.lostOn"]   = "both";
      if (src.noExpend === true)      u["system.expendOn"] = "none";
      if (src.lost     !== undefined) u["system.-=lost"]     = null;
      if (src.noExpend !== undefined) u["system.-=noExpend"] = null;
    }
    if (item.type === "talent") {
      if (src.noExpend !== undefined) u["system.-=noExpend"] = null;
    }
    return u;
  };

  // 0.2.20: bare world-item ids → UUIDs, so links survive a move into a compendium.
  // Ids that no longer resolve are left alone; the sheets render them as broken links.
  const uuidListUpdate = (item) => {
    const u = {};
    if (!needs("0.2.20")) return u;
    if (item.type !== "class" && item.type !== "ancestry") return u;
    for (const field of ["skillIds", "talentIds"]) {
      const cur = item.system?.[field] ?? [];
      const next = cur.map(toUuid);
      if (next.some((v, i) => v !== cur[i])) u[`system.${field}`] = next;
    }
    return u;
  };

  // Skill elements reached their current shape in two moves, and a world can arrive
  // needing either or both — so this reads whatever shape is stored and writes the final
  // one, instead of two steps fighting over the same key in one update.
  //   pre-0.2.26 : elements: ["fire"]                      (flat, what the power creates)
  //   0.2.26     : elements: { infuse, consume }           (whole skill)
  //   0.2.27     : elements: { primary: {...}, secondary: {...} }   (per action)
  // Older data described the skill as a whole; its primary action is the sensible home.
  const elementsUpdate = (item) => {
    const u = {};
    if (!needs("0.2.26") && !needs("0.2.27")) return u;
    if (item.type !== "skill") return u;
    const src   = item._source.system?.elements;
    const empty = () => ({ infuse: [], consume: [] });

    if (Array.isArray(src)) {
      // An array is replaced wholesale; there are no stale keys to clear.
      u["system.elements"] = { primary: { infuse: [...src], consume: [] }, secondary: empty() };
    } else if (src && (Array.isArray(src.infuse) || Array.isArray(src.consume))) {
      // Write the new branches by path and delete the old keys separately — assigning
      // system.elements as a whole would merge, leaving infuse/consume behind.
      u["system.elements.primary"]   = { infuse: [...(src.infuse ?? [])], consume: [...(src.consume ?? [])] };
      u["system.elements.secondary"] = empty();
      u["system.elements.-=infuse"]  = null;
      u["system.elements.-=consume"] = null;
    }
    return u;
  };

  const uuidSourceUpdate = (item) => {
    const u = {};
    if (!needs("0.2.20")) return u;
    if (item.type !== "skill" && item.type !== "talent") return u;
    const cur = item.system?.sourceId ?? "";
    if (!cur) return u;
    const next = toUuid(cur);
    if (next !== cur) u["system.sourceId"] = next;
    return u;
  };

  // 0.4.0: the published rulebook halved Background bonuses (+2 → +1, master +4 → +2), and
  // items became powers with their own action type. Only values that match the old rule are
  // rewritten; a bonus somebody set by hand is left alone.
  const finalRulesUpdate = (item) => {
    const u = {};
    if (!needs("0.4.0")) return u;
    const sys = item._source.system ?? {};
    if (item.type === "background") {
      if (!sys.master && sys.bonus === 2) u["system.bonus"] = 1;
      if (sys.master  && sys.bonus === 4) u["system.bonus"] = 2;
    }
    if (item.type === "equipment") {
      const max = Number(sys.uses?.max) || 0;
      u["system.actionType"] = DEFAULT_ACTION_TYPE[sys.slot] ?? "primary";
      // Hand items are usable once per scene; before 0.4.0 the limit was rarely filled in.
      if (sys.slot === "hand" && !max) u["system.uses.max"] = 1;
      // uses.value now counts uses already made, so an available item starts at zero.
      u["system.uses.value"] = sys.expended ? (max || 1) : 0;
    }
    return u;
  };

  // World items
  for (const item of game.items) {
    const u = { ...legacyItemUpdate(item), ...uuidListUpdate(item), ...uuidSourceUpdate(item), ...elementsUpdate(item), ...finalRulesUpdate(item) };
    if (Object.keys(u).length) { await item.update(u); migrated++; }
  }

  // Actors: own class/ancestry references, embedded items, auto-HP freeze
  for (const actor of game.actors) {
    const itemUpdates = actor.items
      .map(i => ({ _id: i.id, ...legacyItemUpdate(i), ...uuidListUpdate(i), ...uuidSourceUpdate(i), ...elementsUpdate(i), ...finalRulesUpdate(i) }))
      .filter(u => Object.keys(u).length > 1);
    if (itemUpdates.length) { await actor.updateEmbeddedDocuments("Item", itemUpdates); migrated += itemUpdates.length; }

    const actorUpdate = {};
    // 0.2.24: attributes split into class base (derived) + the player's own points.
    // Whatever was recorded before was the player's own number, so it becomes `spent`.
    if (needs("0.2.24") && actor.type === "character") {
      const attrs = actor._source.system?.attributes ?? {};
      for (const [key, attr] of Object.entries(attrs)) {
        if (attr?.value === undefined) continue;
        actorUpdate[`system.attributes.${key}.spent`]  = Math.max(0, Number(attr.value) || 0);
        actorUpdate[`system.attributes.${key}.-=value`] = null;
      }
    }
    if (needs("0.2.20") && actor.type === "character") {
      for (const field of ["class", "ancestry"]) {
        const cur = actor.system?.[field] ?? "";
        if (!cur) continue;
        const next = toUuid(cur);
        if (next !== cur) actorUpdate[`system.${field}`] = next;
      }
    }
    // Existing characters keep their manually-set max HP untouched.
    // Every character present during the 0.2.19 migration predates hpAuto,
    // so freeze them all (template merge makes an "is it stored?" check unreliable).
    if (needs("0.2.19") && actor.type === "character") actorUpdate["system.hpAuto"] = false;

    if (Object.keys(actorUpdate).length) { await actor.update(actorUpdate); migrated++; }
  }

  await game.settings.set("ghrpg", "systemMigrationVersion", game.system.version);
  console.log(`GHRPG | Migration complete: ${migrated} document update(s).`);
  if (migrated) ui.notifications.info(`GHRPG: world data migrated (${migrated} update(s)).`);
}

/* ─────────────────────────────────────────
   Auto-initialise Modifier Deck for new characters
───────────────────────────────────────── */
Hooks.on("createActor", async (actor) => {
  if (actor.type !== "character" && actor.type !== "npc") return;
  // Initialise the modifier deck if it's empty
  const deck = actor.system.modifierDeck?.deck ?? [];
  if (deck.length === 0) {
    await actor.initializeModifierDeck();
  }
});

/* ─────────────────────────────────────────
   Expose a simple API on the game object
   for macros and other modules to use.
───────────────────────────────────────── */
Hooks.once("ready", () => {
  // Create singleton tracker instance
  const tracker = new ElementTracker();
  registerCombatHooks();
  const gmDeck  = new GMDeckApp();

  game.ghrpg = {
    elementTracker: tracker,
    gmDeck:         gmDeck,

    /** Open the shared Element Tracker window */
    openElementTracker: () => tracker.render({ force: true }),
    openGMDeck:         () => gmDeck.render({ force: true }),

    /** Roll an attribute test for the selected token's actor */
    rollAttribute: async (attrKey, options = {}) => {
      const actor = canvas.tokens.controlled?.[0]?.actor
                 ?? game.user.character;
      if (!actor) return ui.notifications.warn("No actor selected.");
      return actor.rollAttributeTest(attrKey, options);
    },

    /** Roll an attack for the selected token's actor */
    rollAttack: async (baseAttack, options = {}) => {
      const actor = canvas.tokens.controlled?.[0]?.actor
                 ?? game.user.character;
      if (!actor) return ui.notifications.warn("No actor selected.");
      return actor.rollAttack(baseAttack, options);
    },

    /** Draw a card for the selected token's actor */
    drawCard: async (mode = "normal") => {
      const actor = canvas.tokens.controlled?.[0]?.actor
                 ?? game.user.character;
      if (!actor) return ui.notifications.warn("No actor selected.");
      return actor.drawModifierCard(mode);
    },

    /** Decay world elements one step */
    decayElements: async () => ElementTracker.decayAll(),

    /** Quick Breath for all controlled actors */
    quickBreath: async () => {
      for (const token of canvas.tokens.controlled) {
        await token.actor?.quickBreath();
      }
    },

    /** Full Rest for all controlled actors */
    fullRest: async () => {
      for (const token of canvas.tokens.controlled) {
        await token.actor?.fullRest();
      }
    },

    buildDeck,
    registerGlyphs,
  };
});

/* ─────────────────────────────────────────
   Token status effect → actor condition sync (two-way)
───────────────────────────────────────── */
Hooks.on("createActiveEffect", (effect, options, userId) => {
  if (userId !== game.userId) return;
  const actor = effect.parent;
  if (!actor || actor.documentName !== "Actor") return;
  // Skip effects we created ourselves via toggleCondition (they have our flag)
  if (effect.flags?.ghrpg?.fromSheet) return;
  // Get condition key from statuses Set
  const condKey = effect.statuses instanceof Set
    ? [...effect.statuses][0]
    : (Array.isArray(effect.statuses) ? effect.statuses[0] : null);
  if (!condKey || !actor.system.conditions?.[condKey]) return;
  if (!actor.system.conditions[condKey].active) {
    actor.update({ [`system.conditions.${condKey}.active`]: true });
  }
});

Hooks.on("deleteActiveEffect", (effect, options, userId) => {
  if (userId !== game.userId) return;
  const actor = effect.parent;
  if (!actor || actor.documentName !== "Actor") return;
  // Skip effects we deleted ourselves via toggleCondition
  if (effect.flags?.ghrpg?.fromSheet) return;
  const condKey = effect.statuses instanceof Set
    ? [...effect.statuses][0]
    : (Array.isArray(effect.statuses) ? effect.statuses[0] : null);
  if (!condKey || !actor.system.conditions?.[condKey]) return;
  if (actor.system.conditions[condKey].active) {
    actor.update({ [`system.conditions.${condKey}.active`]: false });
  }
});

/* ─────────────────────────────────────────
   Default icons per item type
───────────────────────────────────────── */
Hooks.on("preCreateItem", (item, data, options, userId) => {
  if (item.img && item.img !== Item.DEFAULT_ICON) return;
  const icon = DEFAULT_ICONS[item.type];
  if (icon) item.updateSource({ img: icon });
});

/* ─────────────────────────────────────────
   Useful macro examples in chat on first run
   (optional, remove if undesired)
───────────────────────────────────────── */
Hooks.once("ready", () => {
  if (!game.user.isGM) return;
  if (game.settings.storage?.get?.("ghrpg", "welcomeShown")) return;

  // Could show a welcome journal or notification here if desired
});

/* ─────────────────────────────────────────
   Scene Controls — Element Tracker button
───────────────────────────────────────── */
Hooks.on("getSceneControlButtons", (controls) => {
  // v13: controls is an object keyed by group name
  const tokens = controls.tokens ?? controls.token;
  if (tokens?.tools) {
    tokens.tools["ghrpg-gm-deck"] = {
      name:    "ghrpg-gm-deck",
      title:   "GM Modifier Deck",
      icon:    "fas fa-skull",
      button:  true,
      onClick: () => game.ghrpg?.openGMDeck(),
      visible: game.user.isGM,
    };
    tokens.tools["ghrpg-planning"] = {
      name:    "ghrpg-planning",
      title:   "Reopen Planning Dialog",
      icon:    "fas fa-hand-paper",
      button:  true,
      visible: !game.user.isGM,
      onClick: () => {
        const combat = game.combat;
        if (!combat || combat.getFlag("ghrpg","phase") !== "planning") {
          ui.notifications.warn("No planning phase active.");
          return;
        }
        const myActor = game.actors.find(a =>
          a.isOwner && a.hasPlayerOwner &&
          combat.combatants.some(c => c.actorId === a.id)
        );
        if (!myActor) {
          ui.notifications.warn("You are not a combatant in the current encounter.");
          return;
        }
        // One shared implementation: it reopens an existing dialog without losing picks.
        openPlanningDialogForActor(myActor);
      },
    };
    tokens.tools["ghrpg-elements"] = {
      name:    "ghrpg-elements",
      title:   "Element Tracker",
      icon:    "fas fa-fire",
      button:  true,
      onClick: () => game.ghrpg?.openElementTracker(),
      visible: true,
    };
  }
});
