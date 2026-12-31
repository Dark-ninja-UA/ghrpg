/**
 * actor.mjs
 * The GHRPGActor document class, extending the base Actor.
 * Handles modifier deck management, attribute tests, and attack rolls.
 */

import {
  buildDeck, applyPerkToDeck, removePerkFromDeck, drawAndDiscard, shuffleArray,
  BASE_DECK_TEMPLATE,
  addBless, addCurse,
  formatAtkMod, formatAttrMod,
  CARD_TYPE, PERK_DEFINITIONS
} from "../helpers/modifier-deck.mjs";
import { resolveRef, resolveRefSync, sameRef } from "../helpers/uuid.mjs";
import { enrichGlyphText, glyphLabel } from "../helpers/glyphs.mjs";
import { ElementTracker } from "../apps/element-tracker.mjs";
import { SLOT_LIMITS, PACK_SPACE, WANING_TN_PENALTY, smallSlots } from "../helpers/rules.mjs";

/**
 * Leveling Guide, rulebook p.120.
 * Points are the running total a character may have distributed by that level
 * ("Mercenaries gain 1 additional Attribute point each time they gain a level"),
 * and the cap applies to the resulting Attribute score — class base included:
 * "this does not bring any Attribute above 3" / "cannot bring any Attribute above
 * the maximum at each level".
 */
export const ATTR_POINTS_BY_LEVEL = [6, 7, 8, 9, 10, 11, 12, 13, 14];
export const ATTR_MAX_BY_LEVEL    = [3, 3, 4, 4, 5, 5, 6, 6, 7];
export const ATTR_KEYS = ["cunning", "finesse", "grit", "intuition", "logic", "understanding"];

/** How many points a character of this level may have distributed in total. */
export function attributeBudget(level) {
  return ATTR_POINTS_BY_LEVEL[Math.clamp(level ?? 1, 1, 9) - 1];
}

/** Highest a single Attribute score may reach at this level. */
export function attributeCap(level) {
  return ATTR_MAX_BY_LEVEL[Math.clamp(level ?? 1, 1, 9) - 1];
}

export class GHRPGActor extends Actor {

  /** ----------------------------------------
   *  Data Preparation
   * ----------------------------------------*/

  /** @override */
  prepareData() {
    super.prepareData();
  }

  /** @override */
  prepareDerivedData() {
    const system = this.system;
    if (this.type === "character") {
      this._prepareCharacterData(system);
    } else if (this.type === "npc") {
      this._prepareNPCData(system);
    }
  }

  _prepareCharacterData(system) {
    // Clamp HP
    system.hp.value = Math.clamp(system.hp.value, 0, system.hp.max);

    // Attribute score = class base + points the player distributed. Base is read live
    // from the class rather than stored, so editing the class updates every character
    // and swapping classes never disturbs the player's own allocation.
    // game.items may not exist yet during the first prepare pass — fall back to 0.
    const classAttrs = resolveRefSync(system.class)?.system?.startingAttributes ?? {};
    for (const [key, attr] of Object.entries(system.attributes)) {
      attr.base  = Number(classAttrs[key]) || 0;
      attr.spent = Math.max(0, Number(attr.spent) || 0);
      attr.value = attr.base + attr.spent;
      attr.total = Math.clamp(attr.value, 0, 7);
    }
    system.attributePointsTotal = attributeBudget(system.level);
    system.attributePointsUsed  = Object.values(system.attributes)
      .reduce((n, a) => n + a.spent, 0);
    system.attributePointsLeft  = system.attributePointsTotal - system.attributePointsUsed;
    system.attributeCap         = attributeCap(system.level);

    // Initialise modifier deck on first load if empty
    if (!system.modifierDeck?.deck?.length && !system.modifierDeck?.discard?.length) {
      // Will be initialised properly by GHRPGActor.initializeModifierDeck
    }
  }

  _prepareNPCData(system) {
    system.hp.value = Math.clamp(system.hp.value, 0, system.hp.max);
    // Build empty attribute totals for NPCs too
    for (const [key, attr] of Object.entries(system.attributes ?? {})) {
      attr.total = Math.clamp(attr.value, 0, 7);
    }
  }

  /** ----------------------------------------
   *  Modifier Deck Operations
   * ----------------------------------------*/

  /**
   * Initialise (or reset) the modifier deck from scratch,
   * applying current perks.
   */
  async initializeModifierDeck() {
    const perks           = this.system.perks ?? [];
    const md              = this.system.modifierDeck ?? {};
    const removedDefaults = md.removedDefaults ?? [];

    // Build base deck then strip permanently-removed default cards
    let deck = buildDeck(perks);
    for (const removed of removedDefaults) {
      deck = deck.filter(c => c.id !== removed.id);
    }

    // Preserve any bless/curse/custom already in draw or discard
    const allCards    = [...(md.deck ?? []), ...(md.discard ?? [])];
    const blessCards  = allCards.filter(c => c.type === CARD_TYPE.BLESS);
    const curseCards  = allCards.filter(c => c.type === CARD_TYPE.CURSE);
    const customCards = allCards.filter(c => c.custom === true);

    deck = shuffleArray([...deck, ...blessCards, ...curseCards, ...customCards]);

    await this.update({
      "system.modifierDeck.deck":            deck,
      "system.modifierDeck.discard":         [],
      "system.modifierDeck.blessCount":      blessCards.length,
      "system.modifierDeck.curseCount":      curseCards.length,
      "system.modifierDeck.removedDefaults": removedDefaults,
    });
    return deck;
  }

  /**
   * Draw a card (or 2 for advantage/disadvantage).
   * mode: "normal" | "advantage" | "disadvantage"
   * Returns the resolved card.
   */
  async drawModifierCard(mode = "normal") {
    const deckState = this.system.modifierDeck ?? { deck: [], discard: [] };

    // If deck is completely empty, initialise it first (preserving custom/bless/curse)
    let workingState = { ...deckState };
    if (!workingState.deck?.length && !workingState.discard?.length) {
      await this.initializeModifierDeck();
      workingState = { ...(this.system.modifierDeck ?? {}) };
    }

    const draw = drawAndDiscard(workingState, mode);
    if (!draw) return null;
    const { resolved, drawn } = draw;

    await this.update({
      "system.modifierDeck.deck":       draw.deck,
      "system.modifierDeck.discard":    draw.discard,
      "system.modifierDeck.blessCount": draw.blessCount,
      "system.modifierDeck.curseCount": draw.curseCount,
      "system.modifierDeck.lastDrawn":  {
        applied:  { ...resolved, effects: resolved.effects ?? [] },
        allDrawn: drawn.map(c => ({ ...c, effects: c.effects ?? [] })),
        mode:     mode
      }
    });

    return { resolved, drawn, mode };
  }

  /**
   * Force a full reshuffle of the deck.
   * @param {object}  [options]
   * @param {boolean} [options.dropBlessings] - also return every Bless and Curse to the supply
   */
  async reshuffleModifierDeck({ dropBlessings = false } = {}) {
    const md       = this.system.modifierDeck ?? {};
    const perks    = this.system.perks ?? [];

    // Start from a pristine base deck. Perk-granted cards are NOT regenerated here —
    // they are carried over below, so their effects, flavor and ids survive.
    let deck = buildDeck();

    // Re-apply any permanently removed default cards
    const removedDefaults = md.removedDefaults ?? [];
    for (const removed of removedDefaults) {
      deck = deck.filter(c => c.id !== removed.id);
    }

    // A perk that removed base cards must keep them removed. Rebuilding from the template
    // handed those cards back, which is why a manual reshuffle used to undo perks.
    const classPerkDefs = resolveRefSync(this.system.class)?.system?.perks ?? [];
    for (const taken of perks) {
      const def = classPerkDefs.find(p => p.id === taken.perkId)
                ?? PERK_DEFINITIONS[taken.perkId];              // legacy built-in perks
      if (!def) continue;
      const removeIds = def.removeCards ?? def.remove ?? [];
      for (let n = 0; n < (taken.count ?? 1); n++) {
        for (const removeId of removeIds) {
          const idx = deck.findIndex(c => c.id === removeId);
          if (idx !== -1) deck.splice(idx, 1);
        }
      }
    }

    // Cards that exist only in deck state — perk-granted, custom, bless, curse — are
    // carried across the reshuffle rather than rebuilt.
    const allCards = [...(md.deck ?? []), ...(md.discard ?? [])];
    const keep        = type => dropBlessings ? [] : allCards.filter(c => c.type === type);
    const blessCards  = keep(CARD_TYPE.BLESS);
    const curseCards  = keep(CARD_TYPE.CURSE);
    const customCards = allCards.filter(c => c.custom === true);
    const perkCards   = allCards.filter(c => c.perkId && !c.custom);

    // Merge them back in and shuffle
    deck = shuffleArray([...deck, ...perkCards, ...blessCards, ...curseCards, ...customCards]);

    await this.update({
      "system.modifierDeck.deck":       deck,
      "system.modifierDeck.discard":    [],
      "system.modifierDeck.blessCount": blessCards.length,
      "system.modifierDeck.curseCount": curseCards.length,
    });
    ui.notifications.info(`${this.name}'s Modifier Deck reshuffled!`);
  }

  /** Apply one instance of a class perk definition to the deck. */
  async applyClassPerk(perkDef) {
    const md      = this.system.modifierDeck ?? { deck:[], discard:[] };
    let   deck    = [...(md.deck    ?? [])];
    let   discard = [...(md.discard ?? [])];

    // Remove base deck cards
    for (const removeId of (perkDef.removeCards ?? [])) {
      const di = deck.findIndex(c => c.id === removeId);
      if (di !== -1) { deck.splice(di, 1); continue; }
      const dsi = discard.findIndex(c => c.id === removeId);
      if (dsi !== -1) discard.splice(dsi, 1);
    }

    // Add new cards tagged with perkId
    for (const cardDef of (perkDef.addCards ?? [])) {
      const card = {
        id:        `perk_${perkDef.id}_${Date.now()}_${Math.random().toString(36).slice(2,6)}`,
        type:      CARD_TYPE.NORMAL,
        atkMod:    Number(cardDef.atkMod  ?? 0),
        attrMod:   Number(cardDef.attrMod ?? 0),
        label:     `${cardDef.atkMod >= 0 ? "+" : ""}${cardDef.atkMod} / ${cardDef.attrMod >= 0 ? "+" : ""}${cardDef.attrMod}`,
        reshuffle: false,
        perkId:    perkDef.id,
        effects:   (cardDef.effects ?? []).filter(e => e.type),
        flavor:    cardDef.flavor ?? "",
      };
      deck.push(card);
    }

    deck = shuffleArray(deck);
    await this.update({ "system.modifierDeck.deck": deck, "system.modifierDeck.discard": discard });
  }

  /** Remove one instance of a class perk's cards from the deck. */
  async removeClassPerk(perkDef) {
    const md      = this.system.modifierDeck ?? { deck:[], discard:[] };
    let   deck    = [...(md.deck    ?? [])];
    let   discard = [...(md.discard ?? [])];

    // Remove ONE added card per addCard definition (tagged with perkId)
    for (const _cardDef of (perkDef.addCards ?? [])) {
      const di = deck.findIndex(c => c.perkId === perkDef.id);
      if (di !== -1) { deck.splice(di, 1); continue; }
      const dsi = discard.findIndex(c => c.perkId === perkDef.id);
      if (dsi !== -1) discard.splice(dsi, 1);
    }

    // Re-add removed base cards (one per removal slot)
    for (const removeId of (perkDef.removeCards ?? [])) {
      const baseCard = BASE_DECK_TEMPLATE.find(c => c.id === removeId);
      if (!baseCard) continue;
      const alreadyPresent = deck.some(c => c.id === removeId) || discard.some(c => c.id === removeId);
      if (!alreadyPresent) deck.push({ ...baseCard });
    }

    await this.update({ "system.modifierDeck.deck": deck, "system.modifierDeck.discard": discard });
  }

  /** Surgically apply a perk's cards to the deck (no reshuffle). */
  async applyPerk(perkId) {
    const md       = this.system.modifierDeck ?? { deck:[], discard:[] };
    const newState = applyPerkToDeck(md, perkId);
    await this.update({
      "system.modifierDeck.deck":    newState.deck,
      "system.modifierDeck.discard": newState.discard,
    });
  }

  /** Surgically remove a perk's cards from the deck (no reshuffle). */
  async removePerk(perkId) {
    const md       = this.system.modifierDeck ?? { deck:[], discard:[] };
    const newState = removePerkFromDeck(md, perkId);
    await this.update({
      "system.modifierDeck.deck":    newState.deck,
      "system.modifierDeck.discard": newState.discard,
    });
  }

  /** Add a Bless card to the deck */
  async addBlessCard() {
    const newState = addBless(this.system.modifierDeck ?? { deck:[], discard:[] });
    await this.update({ "system.modifierDeck": newState });
  }

  /** Remove a Bless card from the deck (decrease count) */
  async removeBlessCard() {
    const md = this.system.modifierDeck ?? { deck:[], discard:[] };
    const count = md.blessCount ?? 0;
    if (count <= 0) return;
    const deck = [...(md.deck ?? [])];
    const idx  = deck.findIndex(c => c.type === CARD_TYPE.BLESS);
    if (idx !== -1) deck.splice(idx, 1);
    await this.update({ "system.modifierDeck.deck": deck, "system.modifierDeck.blessCount": count - 1 });
  }

  /** Add a Curse card to the deck */
  async addCurseCard() {
    const newState = addCurse(this.system.modifierDeck ?? { deck:[], discard:[] });
    await this.update({ "system.modifierDeck": newState });
  }

  /** Remove a Curse card from the deck */
  async removeCurseCard() {
    const md = this.system.modifierDeck ?? { deck:[], discard:[] };
    const count = md.curseCount ?? 0;
    if (count <= 0) return;
    const deck = [...(md.deck ?? [])];
    const idx  = deck.findIndex(c => c.type === CARD_TYPE.CURSE);
    if (idx !== -1) deck.splice(idx, 1);
    await this.update({ "system.modifierDeck.deck": deck, "system.modifierDeck.curseCount": count - 1 });
  }

  /** Remove a card from the draw pile by id. Tracks removed default cards. */
  async removeCardFromDeck(cardId) {
    const md = this.system.modifierDeck ?? { deck:[], discard:[] };
    const deck = [...(md.deck ?? [])];
    const idx  = deck.findIndex(c => c.id === cardId);
    if (idx === -1) return;
    const card = deck[idx];
    deck.splice(idx, 1);
    // Track if this was a default card (ids without _p suffix are base deck)
    const removedDefaults = [...(md.removedDefaults ?? [])];
    const isDefault = !cardId.includes("_p") && !cardId.startsWith("bless") && !cardId.startsWith("curse") && !cardId.startsWith("custom");
    if (isDefault && !removedDefaults.find(c => c.id === cardId)) {
      removedDefaults.push(card);
    }
    await this.update({ "system.modifierDeck.deck": deck, "system.modifierDeck.removedDefaults": removedDefaults });
  }

  /** Restore a previously removed default card back into the deck. */
  async restoreDefaultCard(cardId) {
    const md = this.system.modifierDeck ?? { deck:[], discard:[] };
    const removedDefaults = [...(md.removedDefaults ?? [])];
    const idx  = removedDefaults.findIndex(c => c.id === cardId);
    if (idx === -1) return;
    const card = removedDefaults[idx];
    removedDefaults.splice(idx, 1);
    const deck = shuffleArray([...(md.deck ?? []), card]);
    await this.update({ "system.modifierDeck.deck": deck, "system.modifierDeck.removedDefaults": removedDefaults });
  }

  /** Add a custom card to the deck. */
  async addCustomCardToDeck(atkMod, attrMod, effects = []) {
    const md   = this.system.modifierDeck ?? { deck:[], discard:[] };
    const atkN = Number(atkMod);
    const atrN = Number(attrMod);
    const card = {
      id:       `custom_${Date.now()}`,
      type:     CARD_TYPE.NORMAL,
      attrMod:  atrN,
      atkMod:   atkN,
      label:    `${atkN >= 0 ? "+" : ""}${atkN} / ${atrN >= 0 ? "+" : ""}${atrN}`,
      reshuffle: false,
      custom:   true,
      ...(effects.length ? { effects } : {})
    };
    const deck = shuffleArray([...(md.deck ?? []), card]);
    await this.update({ "system.modifierDeck.deck": deck });
  }

  /** ----------------------------------------
   *  Attribute Test Roll
   * ----------------------------------------*/

  /**
   * Perform an Attribute test.
   *
   * One Skill and one Background may be expended for a bonus. Both are added to the score
   * before the card is drawn; on a Razor's Edge the Skill also grants advantage.
   *
   * @param {string} attrKey   - e.g. "cunning", "finesse"
   * @param {object} options
   * @param {"normal"|"advantage"|"disadvantage"} [options.mode]
   * @param {number}  [options.bonus]        - any other bonus (help from an ally, an item…)
   * @param {number|null} [options.tn]
   * @param {string}  [options.skillId]      - skill to expend for its bonus
   * @param {string}  [options.backgroundId] - background to expend for its bonus
   * @param {string}  [options.costId]       - background paid as a cost, without a bonus
   * @param {string}  [options.element]      - active element the test makes use of
   * @param {boolean} [options.razorsEdge]
   * @param {string}  [options.label]        - replaces the "<Attribute> Test" title
   * @param {{success?: string, failure?: string}} [options.notes] - extra line per outcome
   * @returns {Promise<{total, resolved, drawn, success: boolean|null}|undefined>}
   */
  async rollAttributeTest(attrKey, options = {}) {
    const { bonus = 0, element = "", razorsEdge = false, label = null, notes = {} } = options;

    const pick  = id => { const i = id ? this.items.get(id) : null; return i?.isReady ? i : null; };
    const skill = pick(options.skillId);
    const cost  = pick(options.costId);
    // The background paid as a cost cannot also give its bonus
    const background = options.backgroundId !== options.costId ? pick(options.backgroundId) : null;

    let mode = options.mode ?? "normal";
    if (razorsEdge && skill) mode = mode === "disadvantage" ? "normal" : "advantage";

    let tn = options.tn ?? null;
    const waning = element && ElementTracker.getStates()[element] === "waning";
    if (tn != null && waning) tn += WANING_TN_PENALTY;

    const attrLabel = game.i18n.localize(`GHRPG.Attributes.${attrKey}`) || attrKey;
    const baseScore = this.system.attributes?.[attrKey]?.value ?? 0;

    // Draw the card
    const drawResult = await this.drawModifierCard(mode);
    if (!drawResult) {
      ui.notifications.warn(game.i18n.localize("GHRPG.Notifications.DeckEmpty"));
      return;
    }

    const { resolved, drawn } = drawResult;
    const attrMod = resolved.attrMod ?? 0;
    const powers  = [skill, background].filter(Boolean)
                      .map(i => ({ name: i.name, bonus: i.testBonus }));
    const total   = baseScore + attrMod + Number(bonus) + powers.reduce((n, p) => n + p.bonus, 0);

    // Critical and Null (and Bless / Curse, which copy them) decide the test by themselves
    const success = ["critical", "bless"].includes(resolved.type) ? true
                  : ["null", "curse"].includes(resolved.type)     ? false
                  : tn != null ? total >= tn : null;

    const spent = [skill, background, cost].filter(Boolean);
    if (spent.length) {
      await this.updateEmbeddedDocuments("Item", spent.map(i => ({ _id: i.id, "system.expended": true })));
    }

    const content = await this._buildAttributeTestChatContent({
      attrLabel, baseScore, attrMod, bonus: Number(bonus), powers, total, tn, resolved, drawn, mode,
      title:  label ?? game.i18n.format("GHRPG.Roll.AttributeTest", { attribute: attrLabel }),
      spent:  spent.map(i => i.name),
      tnNote: tn != null && waning
        ? game.i18n.format("GHRPG.Roll.WaningNote", { element: glyphLabel(element), n: WANING_TN_PENALTY }) : "",
      note:   success === null ? "" : (success ? notes.success : notes.failure) ?? "",
    });

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content,
      sound:   CONFIG.sounds.dice
    });

    return { total, resolved, drawn, success };
  }

  /** ----------------------------------------
   *  Attack Roll
   * ----------------------------------------*/

  /**
   * Perform an attack roll.
   * @param {number} baseAttack  - base attack value from skill/talent
   * @param {object} options     - { mode, bonus, label, skillItem }
   */
  async rollAttack(baseAttack, options = {}) {
    const {
      mode   = "normal",
      bonus  = 0,
      label  = "Attack"
    } = options;

    const drawResult = await this.drawModifierCard(mode);
    if (!drawResult) return;

    const { resolved, drawn } = drawResult;
    const atkMod = resolved.atkMod;
    let finalDamage;

    if (atkMod === "null") {
      finalDamage = 0;
    } else if (atkMod === "critical") {
      finalDamage = (baseAttack + Number(bonus)) * 2;
    } else {
      finalDamage = Math.max(0, baseAttack + Number(atkMod) + Number(bonus));
    }

    let content = await this._buildAttackChatContent({
      label, baseAttack, atkMod, bonus: Number(bonus),
      finalDamage, resolved, drawn, mode
    });

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content,
      sound:   CONFIG.sounds.dice
    });

    return { finalDamage, resolved };
  }

  /** ----------------------------------------
   *  Chat Message Builders
   * ----------------------------------------*/

  /** Build effect pills HTML from a card's effects array */
  _buildEffectPills(effects = []) {
    if (!effects.length) return { auto: "", optional: "" };
    const icons = { poison:"fa-skull-crossbones", muddle:"fa-cloud", wound:"fa-droplet",
                    stun:"fa-star", immobilize:"fa-lock", pierce:"fa-crosshairs",
                    push:"fa-arrow-up", pull:"fa-arrow-down", heal:"fa-heart",
                    strengthen:"fa-shield", curse:"fa-bolt", bless:"fa-person" };
    const pill = e => {
      const icon = icons[e.type] ?? "fa-sparkles";
      const val  = e.value != null ? ` ${e.value}` : "";
      const opt  = e.optional ? ` <span class="effect-opt-tag">opt</span>` : "";
      return `<span class="chat-effect effect-${e.type}"><i class="fas ${icon}"></i> ${e.type.charAt(0).toUpperCase()+e.type.slice(1)}${val}${opt}</span>`;
    };
    const auto     = effects.filter(e => !e.optional).map(pill).join(" ");
    const optional = effects.filter(e =>  e.optional).map(pill).join(" ");
    return { auto, optional };
  }

  /** Build effects block HTML (rows to embed in card or below it) */
  _buildEffectsBlock(effects = [], cardType = "normal") {
    if (!effects.length || cardType === "null" || cardType === "curse") return "";
    const { auto, optional } = this._buildEffectPills(effects);
    const autoRow     = auto     ? `<div class="chat-effects-row auto-effects">${auto}</div>` : "";
    const optionalRow = optional ? `<div class="chat-effects-row optional-effects"><span class="effects-label">Optional:</span> ${optional}</div>` : "";
    return autoRow + optionalRow;
  }

  async _buildAttributeTestChatContent({ title, attrLabel, baseScore, attrMod, bonus, powers = [], spent = [], total, tn, tnNote = "", note = "", resolved, drawn, mode }) {
    const esc = foundry.utils.escapeHTML;
    const cardType   = resolved.type;
    const atkModStr  = formatAtkMod(resolved.atkMod);

    // Mode badge
    const modeBadge = mode !== "normal"
      ? `<div class="chat-mode-badge ${mode === "advantage" ? "mode-adv" : "mode-dis"}">${mode === "advantage" ? '<i class="fas fa-angles-up"></i> Advantage' : '<i class="fas fa-angles-down"></i> Disadvantage'}</div>`
      : "";

    // Advantage/disadvantage comparison row
    let drawnRow = "";
    if (drawn.length > 1) {
      drawnRow = `<div class="chat-drawn-row">` + drawn.map(c => {
        const applied = c.id === resolved.id;
        const atkStr  = formatAtkMod(c.atkMod);
        const inner   = c.type === "normal"
          ? `<span class="cdr-atk">${atkStr}</span><span class="cdr-attr">${c.attrMod >= 0 ? "+" : ""}${c.attrMod}</span>`
          : `<span class="cdr-special">${c.label}</span>`;
        return `<div class="cdr-card ${applied ? "cdr-applied" : "cdr-discarded"} chat-card-${c.type}">${inner}<span class="cdr-marker">${applied ? "✓" : "✗"}</span></div>`;
      }).join("") + `</div>`;
    }

    // Main card visual
    let circleInner, hexBadge = "";
    if (cardType === "normal") {
      circleInner = `<span class="chat-atk-val">${atkModStr}</span>`;
      hexBadge    = `<div class="chat-hex"><span class="chat-attr-val">${attrMod >= 0 ? "+" : ""}${attrMod}</span></div>`;
    } else if (cardType === "null") {
      circleInner = `<span class="chat-atk-val">✕</span>`;
    } else if (cardType === "critical") {
      circleInner = `<span class="chat-atk-val">×2</span>`;
    } else if (cardType === "bless") {
      circleInner = `<span class="chat-atk-val"><i class="fas fa-person"></i></span>`;
    } else if (cardType === "curse") {
      circleInner = `<span class="chat-atk-val"><i class="fas fa-bolt"></i></span>`;
    }

    const effectsBlock = this._buildEffectsBlock(resolved.effects ?? [], cardType);

    const cardVisual = `
<div class="chat-mod-card chat-card-${cardType}">
  <div class="chat-card-circle chat-circle-${cardType}">${circleInner}</div>
  <div class="chat-card-footer">
    <div class="chat-card-portrait"><img src="${this.img}" /></div>
    ${hexBadge}
  </div>
  ${effectsBlock ? `<div class="chat-card-effects">${effectsBlock}</div>` : ""}
  ${this._cardFlavorBlock(resolved)}
</div>`;

    // Special notes
    const specialNote = {
      bless:    `<div class="roll-special bless"><i class="fas fa-person"></i> BLESS — Auto-success</div>`,
      curse:    `<div class="roll-special curse"><i class="fas fa-bolt"></i> CURSE — Critical Failure</div>`,
      null:     `<div class="roll-special null">✕ MISS — Critical Failure!</div>`,
      critical: `<div class="roll-special critical">★ CRITICAL SUCCESS!</div>`,
    }[cardType] ?? "";

    // Breakdown line
    const attrModStr = attrMod >= 0 ? `+${attrMod}` : `${attrMod}`;
    const bonusStr   = bonus !== 0 ? ` + Bonus ${bonus >= 0 ? "+" : ""}${bonus}` : "";
    const breakdown  = cardType === "normal"
      ? `<div class="roll-breakdown"><span>${attrLabel} ${baseScore}</span>${powers.map(p => `<span> + ${esc(p.name)} +${p.bonus}</span>`).join("")}<span> + ${game.i18n.localize("GHRPG.Roll.Card")} ${attrModStr}</span>${bonusStr ? `<span>${bonusStr}</span>` : ""}<span> = </span><strong class="roll-total">${total}</strong></div>`
      : "";

    // A special card has already decided the test, so comparing its total would contradict it
    const tnLine = tn != null && cardType === "normal"
      ? `<div class="roll-tn">${total >= tn ? "✓" : "✗"} <strong>${game.i18n.format(`GHRPG.Roll.${total >= tn ? "Success" : "Failure"}`, { total, tn })}</strong></div>`
      : "";
    const rows = [
      tnNote,
      spent.length ? game.i18n.format("GHRPG.Roll.Spent", { names: spent.map(esc).join(", ") }) : "",
      note ? `<strong>${note}</strong>` : "",
    ].filter(Boolean).map(t => `<div class="roll-note">${t}</div>`).join("");

    return `
<div class="ghrpg chat-roll">
  <h3 class="roll-title">${esc(title)}</h3>
  ${modeBadge}${drawnRow}${cardVisual}${specialNote}${breakdown}${tnLine}${rows}
</div>`.trim();
  }

  async _buildAttackChatContent({ label, baseAttack, atkMod, bonus, finalDamage, resolved, drawn, mode }) {
    const cardType  = resolved.type;
    const atkModStr = formatAtkMod(atkMod);

    // Mode badge
    const modeBadge = mode !== "normal"
      ? `<div class="chat-mode-badge ${mode === "advantage" ? "mode-adv" : "mode-dis"}">${mode === "advantage" ? '<i class="fas fa-angles-up"></i> Advantage' : '<i class="fas fa-angles-down"></i> Disadvantage'}</div>`
      : "";

    // Adv/disadv comparison row
    let drawnRow = "";
    if (drawn.length > 1) {
      drawnRow = `<div class="chat-drawn-row">` + drawn.map(c => {
        const applied = c.id === resolved.id;
        const aStr    = formatAtkMod(c.atkMod);
        const inner   = c.type === "normal"
          ? `<span class="cdr-atk">${aStr}</span><span class="cdr-attr">${c.attrMod >= 0 ? "+" : ""}${c.attrMod}</span>`
          : `<span class="cdr-special">${c.label}</span>`;
        return `<div class="cdr-card ${applied ? "cdr-applied" : "cdr-discarded"} chat-card-${c.type}">${inner}<span class="cdr-marker">${applied ? "✓" : "✗"}</span></div>`;
      }).join("") + `</div>`;
    }

    // Main card visual
    let circleInner, hexBadge = "";
    if (cardType === "normal") {
      circleInner = `<span class="chat-atk-val">${atkModStr}</span>`;
      hexBadge    = `<div class="chat-hex"><span class="chat-attr-val">${resolved.attrMod >= 0 ? "+" : ""}${resolved.attrMod}</span></div>`;
    } else if (cardType === "null") {
      circleInner = `<span class="chat-atk-val">✕</span>`;
    } else if (cardType === "critical") {
      circleInner = `<span class="chat-atk-val">×2</span>`;
    } else if (cardType === "bless") {
      circleInner = `<span class="chat-atk-val"><i class="fas fa-person"></i></span>`;
    } else if (cardType === "curse") {
      circleInner = `<span class="chat-atk-val"><i class="fas fa-bolt"></i></span>`;
    }

    const effectsBlock = this._buildEffectsBlock(resolved.effects ?? [], cardType);

    const cardVisual = `
<div class="chat-mod-card chat-card-${cardType}">
  <div class="chat-card-circle chat-circle-${cardType}">${circleInner}</div>
  <div class="chat-card-footer">
    <div class="chat-card-portrait"><img src="${this.img}" /></div>
    ${hexBadge}
  </div>
  ${effectsBlock ? `<div class="chat-card-effects">${effectsBlock}</div>` : ""}
  ${this._cardFlavorBlock(resolved)}
</div>`;

    // Special type note
    const specialNote = {
      bless:    `<div class="roll-special bless"><i class="fas fa-person"></i> BLESS — Critical (×2)!</div>`,
      curse:    `<div class="roll-special curse"><i class="fas fa-bolt"></i> CURSE — MISS!</div>`,
      null:     `<div class="roll-special null">✕ MISS — No damage!</div>`,
      critical: `<div class="roll-special critical">★ CRITICAL — Double damage!</div>`,
    }[cardType] ?? "";

    // Breakdown
    const breakdown = cardType === "normal" || cardType === "critical"
      ? `<div class="roll-breakdown">
          <span>Attack ${baseAttack}</span>
          <span> ${atkMod === "critical" ? "× 2" : atkMod === "null" ? "MISS" : `${Number(atkMod) >= 0 ? "+" : ""}${atkMod}`}</span>
          ${bonus !== 0 ? `<span> + Bonus ${bonus >= 0 ? "+" : ""}${bonus}</span>` : ""}
          <span> = </span>
          <strong class="roll-total damage-value">${finalDamage} dmg</strong>
        </div>`
      : "";

    return `
<div class="ghrpg chat-roll">
  <h3 class="roll-title">${label}</h3>
  ${modeBadge}${drawnRow}${cardVisual}${specialNote}${breakdown}
</div>`.trim();
  }

  /**
   * A card's own flavor text, ready for a chat card.
   * Perk cards often carry their rule as prose ("suffer damage 2 to add +2 attack") rather
   * than as a structured effect, so it has to be shown wherever the card is shown —
   * otherwise the player draws it and never learns the option exists.
   * Run through the glyph enricher: it escapes the text and resolves any [shortcodes].
   */
  _cardFlavorBlock(card) {
    const flavor = card?.flavor?.trim();
    return flavor ? `<div class="chat-card-flavor">${enrichGlyphText(flavor)}</div>` : "";
  }

  /** Chat card for a plain modifier draw (no attribute test / attack behind it). */
  async postModifierDraw({ resolved, drawn, mode }) {
    const cardType  = resolved.type;
    const atkModStr = formatAtkMod(resolved.atkMod);
    const attrMod   = resolved.attrMod ?? 0;

    const modeBadge = mode !== "normal"
      ? `<div class="chat-mode-badge ${mode === "advantage" ? "mode-adv" : "mode-dis"}">${mode === "advantage" ? '<i class="fas fa-angles-up"></i> Advantage' : '<i class="fas fa-angles-down"></i> Disadvantage'}</div>`
      : "";

    let drawnRow = "";
    if (drawn.length > 1) {
      drawnRow = `<div class="chat-drawn-row">` + drawn.map(c => {
        const applied = c.id === resolved.id;
        const label   = c.type === "normal"
          ? `${formatAtkMod(c.atkMod)} / ${(c.attrMod ?? 0) >= 0 ? "+" : ""}${c.attrMod ?? 0}`
          : (c.label ?? c.type);
        return `<span class="chat-drawn-mini ${this._cardCssClass(c)}${applied ? " applied" : ""}">${label}${applied ? " ✓" : ""}</span>`;
      }).join("") + `</div>`;
    }

    let circleInner = `<span class="chat-atk-val">${atkModStr}</span>`;
    let hexBadge    = `<div class="chat-hex"><span class="chat-attr-val">${attrMod >= 0 ? "+" : ""}${attrMod}</span></div>`;
    if (cardType === "null")          { circleInner = `<span class="chat-atk-val">✕</span>`;  hexBadge = ""; }
    else if (cardType === "critical") { circleInner = `<span class="chat-atk-val">×2</span>`; hexBadge = ""; }
    else if (cardType === "bless")    { circleInner = `<span class="chat-atk-val"><i class="fas fa-person"></i></span>`; hexBadge = ""; }
    else if (cardType === "curse")    { circleInner = `<span class="chat-atk-val"><i class="fas fa-bolt"></i></span>`;   hexBadge = ""; }

    const effectsBlock = this._buildEffectsBlock(resolved.effects ?? [], cardType);
    const specialNote = {
      bless:    `<div class="roll-special bless"><i class="fas fa-person"></i> BLESS — Auto-success</div>`,
      curse:    `<div class="roll-special curse"><i class="fas fa-bolt"></i> CURSE — Critical Failure</div>`,
      null:     `<div class="roll-special null">✕ MISS — Critical Failure!</div>`,
      critical: `<div class="roll-special critical">★ CRITICAL SUCCESS!</div>`,
    }[cardType] ?? "";

    const content = `
<div class="ghrpg chat-roll">
  <h3 class="roll-title">${game.i18n.localize("GHRPG.Roll.DrawTitle")}</h3>
  ${modeBadge}${drawnRow}
  <div class="chat-mod-card chat-card-${cardType}">
    <div class="chat-card-circle chat-circle-${cardType}">${circleInner}</div>
    <div class="chat-card-footer">
      <div class="chat-card-portrait"><img src="${this.img}" /></div>
      ${hexBadge}
    </div>
    ${effectsBlock ? `<div class="chat-card-effects">${effectsBlock}</div>` : ""}
    ${this._cardFlavorBlock(resolved)}
  </div>
  ${specialNote}
</div>`.trim();

    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: this }), content });
  }

  _cardCssClass(card) {
    const map = {
      null:     "card-null",
      critical: "card-critical",
      bless:    "card-bless",
      curse:    "card-curse",
      normal:   "card-normal"
    };
    return map[card.type] ?? "card-normal";
  }

  /** ----------------------------------------
   *  Quick Breath / Full Rest
   * ----------------------------------------*/

  /** ----------------------------------------
   *  Ancestry / Class Sync
   * ----------------------------------------*/

  /**
   * Sync skills and talents from a source item (ancestry or class) onto this actor.
   * Called when system.ancestry or system.class changes.
   *
   * References may be UUIDs or (pre-0.2.20) bare world-item ids — both resolve.
   *
   * @param {string} field         - "ancestry" or "class"
   * @param {string} oldSourceRef  - previous item reference (or "")
   * @param {string} newSourceRef  - new item reference (or "")
   */
  async syncSourceItems(field, oldSourceRef, newSourceRef) {
    // 1. Remove items tagged with the old source
    if (oldSourceRef) {
      const toRemove = this.items.filter(i =>
        (i.type === "skill" || i.type === "talent") &&
        sameRef(i.system.sourceId, oldSourceRef)
      );
      if (toRemove.length) {
        await this.deleteEmbeddedDocuments("Item", toRemove.map(i => i.id));
      }
    }

    // 2. Add items from the new source
    if (newSourceRef) {
      const sourceItem = await resolveRef(newSourceRef);
      if (!sourceItem) {
        ui.notifications.warn(game.i18n.format("GHRPG.Notify.SourceUnresolved", { ref: newSourceRef }));
        return;
      }
      const sourceUuid = sourceItem.uuid ?? newSourceRef;

      // Only the flat lists are granted on assignment — those are the level-1 items.
      // system.progression holds levels 2-9 and is deliberately not synced here; it is
      // the structure a future level-up flow reads, not something handed out up front.
      const skillRefs  = sourceItem.system.skillIds  ?? [];
      const talentRefs = sourceItem.system.talentIds ?? [];
      const allRefs    = [...skillRefs, ...talentRefs];

      const toCreate = [];
      const broken   = [];
      for (const ref of allRefs) {
        const sourceDoc = await resolveRef(ref);
        if (!sourceDoc) { broken.push(ref); continue; }

        // Skip if name already exists on this actor
        const exists = this.items.some(i => i.name === sourceDoc.name);
        if (exists) continue;

        const data = sourceDoc.toObject();
        data.system.sourceId = sourceUuid;
        // Auto-set sourceType based on which list the skill came from
        if (data.type === "skill" || data.type === "talent") {
          data.system.sourceType = field;   // "ancestry" or "class"
        }
        toCreate.push(data);
      }

      if (toCreate.length) {
        await this.createEmbeddedDocuments("Item", toCreate);
      }

      ui.notifications.info(
        `${this.name}: synced ${toCreate.length} item(s) from ${sourceItem.name}.`
      );
      if (broken.length) {
        ui.notifications.warn(
          game.i18n.format("GHRPG.Notify.BrokenLinks", { name: sourceItem.name, count: broken.length })
        );
        console.warn(`GHRPG | ${sourceItem.name}: unresolved item references`, broken);
      }
    }
  }

  /**
   * Move one point into or out of an Attribute, refusing anything the rules disallow.
   * @param {string} key    - attribute key
   * @param {number} delta  - +1 or -1
   */
  async spendAttributePoint(key, delta) {
    if (this.type !== "character") return;
    const attr = this.system.attributes?.[key];
    if (!attr) return;
    const spent = attr.spent ?? 0;

    if (delta > 0) {
      if (this.system.attributePointsLeft <= 0) {
        ui.notifications.warn(game.i18n.localize("GHRPG.Attr.NoPointsLeft"));
        return;
      }
      if (attr.value >= this.system.attributeCap) {
        ui.notifications.warn(game.i18n.format("GHRPG.Attr.AtCap", { cap: this.system.attributeCap }));
        return;
      }
    } else if (spent <= 0) {
      // The class base is not the player's to give back.
      ui.notifications.warn(game.i18n.localize("GHRPG.Attr.BaseLocked"));
      return;
    }

    await this.update({ [`system.attributes.${key}.spent`]: Math.max(0, spent + Math.sign(delta)) });
  }

  /**
   * Apply class-defined max HP for the actor's current level.
   * Respects manual override: does nothing while hpAuto is off, unless forced.
   * @param {object}  [options]
   * @param {boolean} [options.force] - re-enable auto mode and pull the value now
   */
  async applyClassHp({ force = false } = {}) {
    if (this.type !== "character") return;
    if (!force && this.system.hpAuto === false) return;
    const cls = resolveRefSync(this.system.class);
    const arr = cls?.system?.hpByLevel;
    if (!Array.isArray(arr) || !arr.length) return;
    const lvl = Math.clamp(this.system.level ?? 1, 1, 9);
    const max = Number(arr[lvl - 1]);
    if (!Number.isFinite(max) || max <= 0) return;
    const updates = {};
    if (force && this.system.hpAuto === false) updates["system.hpAuto"] = true;
    if (max !== this.system.hp.max) {
      updates["system.hp.max"] = max;
      if (this.system.hp.value > max) updates["system.hp.value"] = max;
    }
    if (Object.keys(updates).length) await this.update(updates);
  }

  /**
   * Item updates that bring powers back. Lasting effects end with the scene, so a skill
   * still in play first pays its cost: it comes back, unless ending the effect loses it.
   * Consumed items are gone for good and are never touched.
   * @param {boolean} includeLost - also recover what was lost (Full Rest)
   */
  _recoverUpdates(includeLost) {
    const updates = [];
    for (const item of this.items) {
      const sys = item.system;
      if (!["skill", "background", "equipment"].includes(item.type) || sys.consumed) continue;
      const u = {};
      let lost = !!sys.lost;
      if (sys.inPlay?.active) {
        const end = item.lastingEndUpdate();
        lost ||= !!end["system.lost"];
        Object.assign(u, end);
      }
      if (!lost || includeLost) {
        if (sys.expended || u["system.expended"]) u["system.expended"] = false;
        if (lost) u["system.lost"] = false;
        // Charges are per scene; a multi-dose consumable keeps the doses it has left
        if (item.type === "equipment" && sys.uses?.value && !sys.consumable) u["system.uses.value"] = 0;
      }
      if (Object.keys(u).length) updates.push({ _id: item.id, ...u });
    }
    return updates;
  }

  /** Quick Breath: recover every expended power. Lost ones need a Full Rest. */
  async quickBreath() {
    const updates = this._recoverUpdates(false);
    if (updates.length) await this.updateEmbeddedDocuments("Item", updates);
    const count = updates.filter(u => u["system.expended"] === false).length;
    ui.notifications.info(game.i18n.format("GHRPG.Rest.QuickDone", { name: this.name, count }));
  }

  /** Full Rest: recover everything including lost powers, clear Bless/Curse, heal to full. */
  async fullRest() {
    const updates = this._recoverUpdates(true);
    if (updates.length) await this.updateEmbeddedDocuments("Item", updates);
    await this.reshuffleModifierDeck({ dropBlessings: true });
    await this.update({ "system.hp.value": this.system.hp.max });
    ui.notifications.info(game.i18n.format("GHRPG.Rest.FullDone", { name: this.name }));
  }

  /**
   * End-of-round upkeep for skills in play: round effects end, and effects counted in
   * rounds lose one. The round an effect began in does not count.
   * @param {number} round - the round that is ending
   * @returns {Promise<string[]>} names of the skills whose effect ended
   */
  async endRoundEffects(round) {
    const updates = [], ended = [];
    for (const item of this.items) {
      const play = item.type === "skill" ? item.system.inPlay : null;
      if (!play?.active) continue;
      const counted = play.type === "persistent" && play.unit === "rounds" && play.remaining > 0
                      && play.startedRound < round;
      if (play.type === "round" || (counted && play.remaining <= 1)) {
        updates.push({ _id: item.id, ...item.lastingEndUpdate() });
        ended.push(item.name);
      } else if (counted) {
        updates.push({ _id: item.id, "system.inPlay.remaining": play.remaining - 1 });
      }
    }
    if (updates.length) await this.updateEmbeddedDocuments("Item", updates);
    return ended;
  }

  /** Slots and pack space in use against what the rules allow. Informative, never blocking. */
  getEquipmentLoad() {
    const max  = { ...SLOT_LIMITS, small: smallSlots(this.system.level) };
    const used = Object.fromEntries(Object.keys(max).map(k => [k, 0]));
    let pack = 0;
    for (const item of this.items) {
      if (item.type !== "equipment" || item.system.consumed) continue;
      const sys = item.system;
      if (sys.equipped) used[sys.slot] = (used[sys.slot] ?? 0) + (sys.slot === "hand" && sys.twoHanded ? 2 : 1);
      else pack += Number(sys.space ?? 1) || 0;
    }
    const row = (key, u, m) => ({ key, used: Math.round(u * 100) / 100, max: m, over: u > m });
    return [...Object.keys(max).map(k => row(k, used[k], max[k])), row("pack", pack, PACK_SPACE)];
  }

  /** ----------------------------------------
   *  Element Management
   * ----------------------------------------*/

  async setElementState(element, state) {
    const validStates = ["inert", "waning", "strong"];
    if (!validStates.includes(state)) return;
    await this.update({ [`system.elements.${element}`]: state });
  }

  async cycleElement(element) {
    const states = ["inert", "waning", "strong"];
    const current = this.system.elements?.[element] ?? "inert";
    const idx   = states.indexOf(current);
    const next  = states[(idx + 1) % states.length];
    await this.setElementState(element, next);
  }

  /** Decay all elements at end of round (strong→waning, waning→inert) */
  async decayElements() {
    const updates = {};
    for (const [el, state] of Object.entries(this.system.elements ?? {})) {
      if      (state === "strong") updates[`system.elements.${el}`] = "waning";
      else if (state === "waning") updates[`system.elements.${el}`] = "inert";
    }
    if (Object.keys(updates).length) await this.update(updates);
  }

  /** ----------------------------------------
   *  Condition Management
   * ----------------------------------------*/

  async toggleCondition(conditionKey) {
    const current = this.system.conditions?.[conditionKey]?.active ?? false;
    const newVal   = !current;
    await this.update({ [`system.conditions.${conditionKey}.active`]: newVal });

    // Sync to token Active Effects — tag with fromSheet so hooks don't loop
    // Object.values() reads both the v13 array and the v14 id-keyed record
    const statusDef = Object.values(CONFIG.statusEffects).find(s => s.id === conditionKey);
    if (!statusDef) return;

    for (const token of this.getActiveTokens()) {
      const tokenActor = token.document.actor;
      const existing = tokenActor.effects.find(e => {
        const statuses = e.statuses instanceof Set ? [...e.statuses] : (e.statuses ?? []);
        return statuses.includes(conditionKey);
      });

      if (newVal && !existing) {
        await tokenActor.createEmbeddedDocuments("ActiveEffect", [{
          name:     statusDef.name,
          img:      statusDef.img,
          statuses: [conditionKey],
          flags:    { ghrpg: { condition: conditionKey, fromSheet: true } }
        }]);
      } else if (!newVal && existing) {
        await tokenActor.deleteEmbeddedDocuments("ActiveEffect", [existing.id]);
      }
    }
  }
}
