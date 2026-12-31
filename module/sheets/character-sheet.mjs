/**
 * character-sheet.mjs
 * GHRPGCharacterSheet – Foundry v13/v14 ActorSheetV2
 * Fixed: private #methods → regular static, lazy class resolution, tab handling
 */

import { buildDeck, PERK_DEFINITIONS } from "../helpers/modifier-deck.mjs";
import { resolveRefSync, sameRef } from "../helpers/uuid.mjs";
import { LevelUpDialog } from "../apps/level-up-dialog.mjs";
import { attributeTest, resistCondition } from "../apps/roll-dialog.mjs";
import { GHRPGItem } from "../documents/item.mjs";
import { effectTagsHTML } from "../helpers/glyphs.mjs";
import { BASE_DECK_REMOVABLE } from "../apps/perk-editor.mjs";

const { HandlebarsApplicationMixin } = foundry.applications.api;

export class GHRPGCharacterSheet extends HandlebarsApplicationMixin(foundry.applications.sheets.ActorSheetV2) {

  static DEFAULT_OPTIONS = {
    classes: ["ghrpg", "sheet", "actor", "character"],
    position: { width: 820, height: 740 },
    window: { resizable: true },
    form:   { submitOnChange: true, closeOnSubmit: false },
    actions: {
      rollAttribute:   GHRPGCharacterSheet._onRollAttribute,
      drawCard:        GHRPGCharacterSheet._onDrawCard,
      reshuffleDeck:   GHRPGCharacterSheet._onReshuffleDeck,
      useSkill:        GHRPGCharacterSheet._onUseSkill,
      useTalent:       GHRPGCharacterSheet._onUseTalent,
      togglePrepared:  GHRPGCharacterSheet._onTogglePrepared,
      recoverSkill:    GHRPGCharacterSheet._onRecoverSkill,
      toggleBackground: GHRPGCharacterSheet._onToggleBackground,
      tickLasting:     GHRPGCharacterSheet._onTickLasting,
      endLasting:      GHRPGCharacterSheet._onEndLasting,
      useItem:         GHRPGCharacterSheet._onUseItem,
      recoverItem:     GHRPGCharacterSheet._onRecoverItem,
      toggleEquipped:  GHRPGCharacterSheet._onToggleEquipped,
      resistCondition: GHRPGCharacterSheet._onResistCondition,
      addCounter:      GHRPGCharacterSheet._onAddCounter,
      stepCounter:     GHRPGCharacterSheet._onStepCounter,
      removeCounter:   GHRPGCharacterSheet._onRemoveCounter,
      syncHpFromClass: GHRPGCharacterSheet._onSyncHpFromClass,
      quickBreath:     GHRPGCharacterSheet._onQuickBreath,
      fullRest:        GHRPGCharacterSheet._onFullRest,
      toggleCondition: GHRPGCharacterSheet._onToggleCondition,
      cycleElement:    GHRPGCharacterSheet._onCycleElement,
      createItem:      GHRPGCharacterSheet._onCreateItem,
      editItem:        GHRPGCharacterSheet._onEditItem,
      deleteItem:      GHRPGCharacterSheet._onDeleteItem,
      togglePerk:      GHRPGCharacterSheet._onTogglePerk,
      initializeDeck:  GHRPGCharacterSheet._onInitializeDeck,
      rollAttack:      GHRPGCharacterSheet._onRollAttack,
      toggleSection:      GHRPGCharacterSheet._onToggleSection,
      addBless:           GHRPGCharacterSheet._onAddBless,
      removeBless:        GHRPGCharacterSheet._onRemoveBless,
      addCurse:           GHRPGCharacterSheet._onAddCurse,
      removeCurse:        GHRPGCharacterSheet._onRemoveCurse,
      removeCard:         GHRPGCharacterSheet._onRemoveCard,
      restoreCard:        GHRPGCharacterSheet._onRestoreCard,
      addCustomCard:      GHRPGCharacterSheet._onAddCustomCard,
      togglePerk:         GHRPGCharacterSheet._onTogglePerk,
      editImage:          GHRPGCharacterSheet._onEditImage,
      configureToken:     GHRPGCharacterSheet._onConfigureToken,
      levelUp:            GHRPGCharacterSheet._onLevelUp,
      attrPlus:           GHRPGCharacterSheet._onAttrPlus,
      attrMinus:          GHRPGCharacterSheet._onAttrMinus,
      togglePerkDetail:   GHRPGCharacterSheet._onTogglePerkDetail,
    }
  };

  static PARTS = {
    header:    { template: "systems/ghrpg/templates/actors/parts/header.hbs" },
    stats:     { template: "systems/ghrpg/templates/actors/parts/stats.hbs",     scrollable: [""] },
    skills:    { template: "systems/ghrpg/templates/actors/parts/skills.hbs",    scrollable: [".items-list"] },
    talents:   { template: "systems/ghrpg/templates/actors/parts/talents.hbs",   scrollable: [".items-list"] },
    inventory: { template: "systems/ghrpg/templates/actors/parts/inventory.hbs", scrollable: [".items-list"] },
    deck:      { template: "systems/ghrpg/templates/actors/parts/deck.hbs",      scrollable: [""] },
    biography: { template: "systems/ghrpg/templates/actors/parts/biography.hbs", scrollable: [""] },
  };

  static TABS = {
    sheet: {
      tabs: [
        { id: "stats",     group: "sheet", icon: "fas fa-chart-bar",   label: "Stats" },
        { id: "skills",    group: "sheet", icon: "fas fa-scroll",      label: "Skills" },
        { id: "talents",   group: "sheet", icon: "fas fa-star",        label: "Talents" },
        { id: "inventory", group: "sheet", icon: "fas fa-backpack",    label: "Inventory" },
        { id: "deck",      group: "sheet", icon: "fas fa-layer-group", label: "Deck" },
        { id: "biography", group: "sheet", icon: "fas fa-book-open",   label: "Bio" },
      ],
      initial: "stats",
      labelAttr: "label",
      contentSelector: ".tab-content"
    }
  };

  tabGroups = { sheet: "stats" };

  get title() { return this.actor.name ?? "Character"; }

  _onRender(context, options) {
    super._onRender(context, options);
    this.changeTab(this.tabGroups.sheet ?? "stats", "sheet", { force: true });

    // Restore scroll positions before wiring events
    if (this._scrollPositions) {
      for (const [sel, top] of Object.entries(this._scrollPositions)) {
        const el = this.element.querySelector(sel);
        if (el) el.scrollTop = top;
      }
    }

    // Save scroll positions on scroll
    this.element.querySelectorAll(".items-list, .planning-card-list, .deck-tab").forEach(el => {
      el.addEventListener("scroll", () => {
        if (!this._scrollPositions) this._scrollPositions = {};
        // Use a simple selector based on class
        const key = "." + [...el.classList].find(c => c !== "");
        this._scrollPositions[key] = el.scrollTop;
      }, { passive: true });
    });
    // Auto-save all direct form inputs on change
    this.element.querySelectorAll("input[name], select[name], textarea[name]").forEach(input => {
      input.addEventListener("change", () => this._saveField(input));
    });
    // Counters live in one array, which a dotted path cannot update safely
    this.element.querySelectorAll("[data-counter-field]").forEach(input => {
      input.addEventListener("change", () => {
        const index = Number(input.closest("[data-counter-index]")?.dataset.counterIndex);
        const field = input.dataset.counterField;
        this._updateCounter(index, c => {
          c[field] = field === "label" ? input.value : Math.max(0, Number(input.value) || 0);
        });
      });
    });
    // HP bar live update
    const hpValueInput = this.element.querySelector("[name='system.hp.value']");
    const hpMaxInput   = this.element.querySelector("[name='system.hp.max']");
    const hpBar        = this.element.querySelector(".hp-bar");
    const updateHpBar  = () => {
      if (!hpBar) return;
      const val = Math.max(0, Number(hpValueInput?.value ?? 0));
      const max = Math.max(1, Number(hpMaxInput?.value  ?? 1));
      const pct = Math.min(100, Math.max(0, (val / max) * 100));
      hpBar.style.width = pct + "%";
    };
    hpValueInput?.addEventListener("input",  updateHpBar);
    hpValueInput?.addEventListener("change", updateHpBar);
    hpMaxInput?.addEventListener("input",    updateHpBar);
    hpMaxInput?.addEventListener("change",   updateHpBar);
    updateHpBar();
    // Show/hide effect value row based on selected effect type
    const effectTypeSelect = this.element.querySelector("[name='customEffectType']");
    if (effectTypeSelect) {
      const toggleValueRow = () => {
        const valueRow = effectTypeSelect.closest(".custom-card-form")?.querySelector(".custom-effect-value-row");
        if (!valueRow) return;
        const needsValue = ["pierce","push","pull","heal"].includes(effectTypeSelect.value);
        valueRow.style.display = needsValue ? "" : "none";
      };
      effectTypeSelect.addEventListener("change", toggleValueRow);
      toggleValueRow();
    }
  }

  async _saveField(input) {
    const name = input.name;
    if (!name) return;
    let value;
    if (input.type === "checkbox") value = input.checked;
    else if (input.type === "number" || input.dataset.dtype === "Number") value = input.value === "" ? null : Number(input.value);
    else value = input.value;

    // Detect ancestry / class change before saving
    const isAncestry = name === "system.ancestry";
    const isClass    = name === "system.class";

    if (isAncestry || isClass) {
      const field     = isAncestry ? "ancestry" : "class";
      const oldRef    = this.actor.system[field] ?? "";
      const newRef    = value ?? "";
      await this.actor.update({ [name]: value });
      // sameRef so a pre-0.2.20 bare id re-saved as its own UUID does not re-sync
      if (!sameRef(oldRef, newRef)) {
        await this.actor.syncSourceItems(field, oldRef, newRef);
        if (isClass) await this.actor.applyClassHp();
      }
    } else if (name === "system.hp.max") {
      // Manual max-HP edit takes the character off class-auto HP
      await this.actor.update({ [name]: value, "system.hpAuto": false });
    } else {
      await this.actor.update({ [name]: value });
      if (name === "system.level") await this.actor.applyClassHp();
    }
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const actor   = this.actor;
    const system  = actor.system;

    const ATTR_KEYS = ["cunning","finesse","grit","intuition","logic","understanding"];
    const attrCap    = system.attributeCap ?? 3;
    const pointsLeft = system.attributePointsLeft ?? 0;
    const attributes = ATTR_KEYS.map(key => {
      const attr = system.attributes?.[key] ?? {};
      const base = attr.base ?? 0, spent = attr.spent ?? 0, value = attr.value ?? 0;
      return {
        key,
        label: game.i18n.localize(`GHRPG.Attributes.${key}`) || key,
        abbr:  game.i18n.localize(`GHRPG.AttributeAbbr.${key}`) || key.slice(0,2).toUpperCase(),
        base, spent, value,
        canPlus:  pointsLeft > 0 && value < attrCap,
        canMinus: spent > 0,
        atCap:    value >= attrCap,
      };
    });

    const positiveKeys = ["invisible","regenerate","safeguard","strengthen","ward"];
    const negativeKeys = ["immobilize","muddle","pacify","poison","stun","wound"];
    const conditions = {
      positive: positiveKeys.map(key => ({
        key,
        label:  game.i18n.localize(`GHRPG.Conditions.Positive.${key}`) || key,
        active: system.conditions?.[key]?.active ?? false,
        count:  system.conditions?.[key]?.count  ?? null
      })),
      negative: negativeKeys.map(key => ({
        key,
        label:  game.i18n.localize(`GHRPG.Conditions.Negative.${key}`) || key,
        active: system.conditions?.[key]?.active ?? false
      }))
    };

    const ELEMENT_KEYS = ["air","dark","earth","fire","ice","light"];
    const elements = ELEMENT_KEYS.map(key => ({
      key,
      label: game.i18n.localize(`GHRPG.Elements.${key}`) || key,
      state: system.elements?.[key] ?? "inert"
    }));

    const deck       = system.modifierDeck?.deck    ?? [];
    const discard    = system.modifierDeck?.discard ?? [];
    const topDiscard = discard.length ? discard[discard.length - 1] : null;
    const lastDrawn  = system.modifierDeck?.lastDrawn ?? null;

    // Where a card came from. Grouping has to include this: a +4/+1 granted by a perk is
    // not the same row as the base +4/+1, and merging them hides what a perk actually did.
    const classPerkDefs = resolveRefSync(system.class)?.system?.perks ?? [];
    const perkLabelById = new Map(classPerkDefs.map(p => [p.id, p.label]));
    const cardOrigin = (card) => {
      if (card.type === "bless" || card.type === "curse") return { origin: "blessing" };
      if (card.perkId) return { origin: "perk", perkLabel: perkLabelById.get(card.perkId) ?? card.perkId };
      if (card.custom) return { origin: "custom" };
      return { origin: "base" };
    };
    const decorate = (card) => {
      const o = cardOrigin(card);
      return {
        ...card, ...o,
        isBase:    o.origin === "base",
        isPerk:    o.origin === "perk",
        isCustom:  o.origin === "custom",
        effectsHtml: effectTagsHTML(card.effects),
        hasDetail: !!(card.effects?.length || card.flavor),
      };
    };

    // Group deck cards for the composition view — by label AND origin/detail, so perk and
    // custom cards stay visible as their own rows instead of folding into the base ones.
    const compMap = new Map();
    for (const card of deck) {
      const d   = decorate(card);
      const key = [d.label, d.origin, d.perkLabel ?? "", d.flavor ?? "",
                   (card.effects ?? []).map(e => `${e.type}${e.value ?? ""}`).join(",")].join("|");
      if (compMap.has(key)) compMap.get(key).count++;
      else compMap.set(key, { ...d, count: 1 });
    }
    const deckComposition = [...compMap.values()].sort((a, b) => {
      if (a.type === "null") return -1;
      if (b.type === "null") return 1;
      if (a.type === "critical") return 1;
      if (b.type === "critical") return -1;
      return (a.attrMod ?? 0) - (b.attrMod ?? 0);
    });

    // Individual card list for removal — each card with origin tag
    const deckRemoveList = [...deck].map(card => ({
      ...card,
      isDefault: !card.custom && card.type !== "bless" && card.type !== "curse",
      isAdded:   card.custom || card.type === "bless" || card.type === "curse",
    })).sort((a, b) => {
      if (a.type === "null") return -1;
      if (b.type === "null") return 1;
      if (a.type === "critical") return 1;
      if (b.type === "critical") return -1;
      return (a.attrMod ?? 0) - (b.attrMod ?? 0);
    });

    // Discard pile ordered newest-first for display
    const discardList = [...discard].reverse().map(decorate);

    const removedDefaults = system.modifierDeck?.removedDefaults ?? [];

    const allPerks      = Object.values(PERK_DEFINITIONS);
    const selectedPerks = system.perks ?? [];

    const skills      = actor.items.filter(i => i.type === "skill")
                                   .sort((a,b) => (a.system.initiative??99)-(b.system.initiative??99));
    const preparedAncestry = skills.filter(s => s.system.prepared && s.system.sourceType === "ancestry").length;
    const preparedClass    = skills.filter(s => s.system.prepared && s.system.sourceType !== "ancestry").length;
    const preparedSkillCount = preparedAncestry + preparedClass;
    const talents     = actor.items.filter(i => i.type === "talent")
                                   .sort((a,b) => (a.system.initiative??99)-(b.system.initiative??99));
    const backgrounds = actor.items.filter(i => i.type === "background");
    const equipment   = actor.items.filter(i => i.type === "equipment")
      .sort((a, b) => (b.system.equipped - a.system.equipped) || a.name.localeCompare(b.name));
    const slotName    = key => game.i18n.localize(`GHRPG.Equip.Slot.${key}`);
    const equipmentLoad = actor.getEquipmentLoad().map(r => ({ ...r, label: slotName(r.key) }));
    const equipmentRows = equipment.map(i => ({
      id: i.id, name: i.name, system: i.system, slotLabel: slotName(i.system.slot),
      actionLabel: game.i18n.localize(`GHRPG.Equip.Action.${i.system.actionType || "primary"}`),
      maxUses: i.maxUses, usesLeft: Math.max(0, i.maxUses - (i.system.uses?.value ?? 0)),
      // An always-active item with no charges has nothing to press
      canUse:     i.isReady && (i.system.actionType !== "passive" || i.maxUses > 0),
      canRecover: !i.system.consumed && !i.system.lost && i.system.expended,
    }));
    // What each skill leaves behind when used, and what is running right now
    const lastingInfo = Object.fromEntries(skills.map(s => {
      const play = s.system.inPlay ?? {};
      return [s.id, {
        primary:   GHRPGItem.lastingLabel(s.system.lasting?.primary),
        secondary: GHRPGItem.lastingLabel(s.system.lasting?.secondary),
        active:    !!play.active,
        counted:   play.active && play.remaining > 0,
        now:       play.active ? GHRPGItem.lastingLabel({ type: play.type, unit: play.unit, limit: play.remaining }) : "",
      }];
    }));

    // Build ancestry options dynamically from world Ancestry items
    const ancestryItems = game.items.filter(i => i.type === "ancestry").sort((a,b) => a.name.localeCompare(b.name));
    const ancestryOptions = { "": "— Select Ancestry —" };
    for (const a of ancestryItems) ancestryOptions[a.uuid] = a.name;

    // Resolve selected ancestry item for skills tab. Stored value may be a pre-0.2.20
    // bare id, so the select is fed the resolved UUID to keep the option matching.
    const selectedAncestry = resolveRefSync(system.ancestry);
    const selectedAncestryRef = selectedAncestry?.uuid ?? system.ancestry ?? "";
    const ancestrySkillIds  = selectedAncestry?.system?.skillIds  ?? [];
    const ancestryTalentIds = selectedAncestry?.system?.talentIds ?? [];
    // Build class options dynamically from world Class items
    const classItems   = game.items.filter(i => i.type === "class").sort((a,b) => a.name.localeCompare(b.name));
    const classOptions = { "": "— Select Class —" };
    for (const c of classItems) classOptions[c.uuid] = c.name;

    // Resolve selected class item for skills tab filtering (future use)
    const selectedClass      = resolveRefSync(system.class);
    const selectedClassRef   = selectedClass?.uuid ?? system.class ?? "";
    const classSkillIds      = selectedClass?.system?.skillIds  ?? [];
    const classTalentIds     = selectedClass?.system?.talentIds ?? [];

    // Perk calculations
    const rawPerks       = system.perks ?? [];  // [{perkId, count}] or legacy []
    const bonusPerks     = system.bonusPerks ?? 0;
    const basePerkPoints = Math.max(0, (system.level ?? 1) - 1);
    const totalPerkPoints = basePerkPoints + bonusPerks;
    const usedPerkPoints  = rawPerks.reduce((sum, p) => sum + (p.count ?? 1), 0);
    const availablePerkPoints = totalPerkPoints - usedPerkPoints;

    // Build perk list from selected class with taken counts, plus a plain-language
    // breakdown of what the perk does to the deck — without it a perk cannot be verified.
    const baseCardLabel = new Map(BASE_DECK_REMOVABLE.map(c => [c.id, c.label]));
    const classPerks = (selectedClass?.system?.perks ?? []).map(p => {
      const removes = (p.removeCards ?? []).map(id => ({
        id, label: baseCardLabel.get(id) ?? id, unknown: !baseCardLabel.has(id),
      }));
      const adds = (p.addCards ?? []).map(c => {
        const atk  = Number(c.atkMod  ?? 0);
        const attr = Number(c.attrMod ?? 0);
        return {
          label: `${atk >= 0 ? "+" : ""}${atk} / ${attr >= 0 ? "+" : ""}${attr}`,
          flavor: c.flavor ?? "",
          effectsHtml: effectTagsHTML(c.effects),
        };
      });
      return {
        ...p,
        takenCount: rawPerks.find(rp => rp.perkId === p.id)?.count ?? 0,
        removes, adds,
        removeCount: removes.length,
        addCount:    adds.length,
        netCards:    adds.length - removes.length,
        hasDetail:   removes.length > 0 || adds.length > 0,
      };
    });
    const factionTierOptions = { 1: "I", 2: "II", 3: "III", 4: "IV", 5: "V" };
    const factionOptions  = ["","keepers","guild","freebooters","shields","sect","university","robins"];

    const activeTab = this.tabGroups.sheet ?? "stats";
    const tabs = GHRPGCharacterSheet.TABS.sheet.tabs.map(t => ({
      ...t,
      cssClass: t.id === activeTab ? "active" : "",
      active: t.id === activeTab
    }));

    return {
      ...context,
      actor, system,
      attributes, conditions, elements,
      deckCount:    deck.length,
      discardCount: discard.length,
      topDiscard,
      lastDrawn,
      deckComposition,
      deckRemoveList,
      discardList,
      removedDefaults,
      allPerks, selectedPerks,
      skills, talents, backgrounds, equipmentRows, equipmentLoad, lastingInfo, preparedSkillCount, preparedAncestry, preparedClass,
      activeTab,
      tabs,
      ancestryOptions, classOptions, factionOptions, factionTierOptions,
      counters: (system.counters ?? []).map((c, index) => ({ ...c, index })),
      selectedAncestry, selectedAncestryRef, ancestrySkillIds, ancestryTalentIds,
      selectedClass, selectedClassRef, classSkillIds, classTalentIds,
      classPerks, basePerkPoints, totalPerkPoints, usedPerkPoints, availablePerkPoints,
      attrPointsTotal: system.attributePointsTotal ?? 0,
      attrPointsUsed:  system.attributePointsUsed ?? 0,
      attrPointsLeft:  pointsLeft,
      attrCap,
      attrOverspent:   pointsLeft < 0,
      isOwner: actor.isOwner,
      biographyHTML: await foundry.applications.ux.TextEditor.implementation.enrichHTML(
        system.biography ?? "", { secrets: actor.isOwner, relativeTo: actor }),
      isGM:    game.user.isGM,
      hpPct:   Math.round((system.hp.value / (system.hp.max || 1)) * 100),
    };
  }

  async _preparePartContext(partId, context) {
    context = await super._preparePartContext(partId, context);
    context.partId    = `${this.id}-${partId}`;
    context.activeTab = this.tabGroups.sheet ?? "stats";
    context.tab       = { active: context.activeTab === partId };
    return context;
  }

  // Tab click handling
  _onClickAction(event, target) {
    const tabLink = target.closest("[data-tab][data-group]");
    if (tabLink) {
      event.preventDefault();
      const tab = tabLink.dataset.tab;
      const group = tabLink.dataset.group ?? "sheet";
      this.changeTab(tab, group);
      return;
    }
    return super._onClickAction(event, target);
  }

  // ── Action handlers ──────────────────────────────────────────────

  static async _onRollAttribute(event, target) {
    const attrKey = target.dataset.attribute;
    if (attrKey) await attributeTest(this.actor, attrKey);
  }

  static async _onResistCondition(event, target) {
    await resistCondition(this.actor, target.dataset.condition);
  }

  static async _onDrawCard(event, target) {
    const mode = target.dataset.mode ?? "normal";
    // A bare draw used to be visible only to whoever clicked it — post it so the table
    // sees the result. Attribute tests and attacks post their own cards already.
    const result = await this.actor.drawModifierCard(mode);
    if (result) await this.actor.postModifierDraw(result);
    this.render();
  }

  static async _onReshuffleDeck(event, target) {
    await this.actor.reshuffleModifierDeck();
    this.render();
  }

  static async _onInitializeDeck(event, target) {
    await this.actor.initializeModifierDeck();
    this.render();
  }

  static async _onUseSkill(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;
    await item.useSkill({ action: target.dataset.useAction ?? "primary" });
    this.render();
  }

  static async _onUseTalent(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (item) await item.useTalent({ action: target.dataset.useAction ?? "primary" });
  }

  static async _onTogglePrepared(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;

    const preparing = !item.system.prepared;
    if (preparing) {
      const skills = this.actor.items.filter(i => i.type === "skill");
      const isAncestry = item.system.sourceType === "ancestry";
      if (isAncestry) {
        const count = skills.filter(s => s.system.prepared && s.system.sourceType === "ancestry").length;
        if (count >= 2) {
          ui.notifications.warn(game.i18n.localize("GHRPG.Notifications.AncestrySkillsLimit"));
          return;
        }
      } else {
        const count = skills.filter(s => s.system.prepared && s.system.sourceType !== "ancestry").length;
        if (count >= 4) {
          ui.notifications.warn(game.i18n.localize("GHRPG.Notifications.ClassSkillsLimit"));
          return;
        }
      }
    }

    await item.update({ "system.prepared": preparing });
    this.render();
  }

  static async _onRecoverSkill(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;
    await item.update({ "system.expended": false });
    this.render();
  }

  /** The embedded item whose row the clicked button sits in. */
  _rowItem(target) {
    return this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
  }

  static async _onToggleBackground(event, target) {
    const item = this._rowItem(target);
    if (item) await item.update({ "system.expended": !item.system.expended });
  }

  static async _onTickLasting(event, target) { await this._rowItem(target)?.tickLasting(); }
  static async _onEndLasting(event, target)  { await this._rowItem(target)?.endLasting(); }
  static async _onUseItem(event, target)     { await this._rowItem(target)?.useEquipment(); }

  static async _onRecoverItem(event, target) {
    await this._rowItem(target)?.update({ "system.expended": false, "system.uses.value": 0 });
  }

  /** Equip or stow an item. Going over a slot limit only warns: the table may have reasons. */
  static async _onToggleEquipped(event, target) {
    const item = this._rowItem(target);
    if (!item) return;
    await item.update({ "system.equipped": !item.system.equipped });
    const key = item.system.equipped ? item.system.slot : "pack";
    const row = this.actor.getEquipmentLoad().find(r => r.key === key);
    if (row?.over) ui.notifications.warn(game.i18n.format("GHRPG.Equip.Over", {
      slot: game.i18n.localize(`GHRPG.Equip.Slot.${key}`), used: row.used, max: row.max,
    }));
  }

  async _updateCounter(index, change) {
    const counters = foundry.utils.deepClone(this.actor.system.counters ?? []);
    if (!counters[index]) return;
    change(counters[index], counters);
    await this.actor.update({ "system.counters": counters });
  }

  static async _onAddCounter() {
    const counters = foundry.utils.deepClone(this.actor.system.counters ?? []);
    counters.push({ label: game.i18n.localize("GHRPG.Counter.New"), value: 0, max: 0 });
    await this.actor.update({ "system.counters": counters });
  }

  static async _onStepCounter(event, target) {
    const index = Number(target.closest("[data-counter-index]")?.dataset.counterIndex);
    await this._updateCounter(index, c => {
      const next = (Number(c.value) || 0) + Number(target.dataset.step);
      c.value = Math.clamp(next, 0, c.max > 0 ? c.max : Infinity);
    });
  }

  static async _onRemoveCounter(event, target) {
    const index = Number(target.closest("[data-counter-index]")?.dataset.counterIndex);
    await this._updateCounter(index, (c, all) => all.splice(index, 1));
  }

  static async _onSyncHpFromClass(event, target) {
    await this.actor.applyClassHp({ force: true });
    this.render();
  }

  static async _onQuickBreath(event, target) {
    await this.actor.quickBreath();
    this.render();
  }

  static async _onFullRest(event, target) {
    await this.actor.fullRest();
    this.render();
  }

  static async _onToggleCondition(event, target) {
    const key = target.dataset.condition;
    if (key) { await this.actor.toggleCondition(key); this.render(); }
  }

  static async _onCycleElement(event, target) {
    const el = target.dataset.element;
    if (el) { await this.actor.cycleElement(el); this.render(); }
  }

  static async _onCreateItem(event, target) {
    const type = target.dataset.type ?? "skill";
    const item = await Item.create({ name: `New ${type}`, type }, { parent: this.actor });
    item?.sheet?.render(true);
  }

  static async _onEditItem(event, target) {
    this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId)?.sheet?.render(true);
  }

  static async _onDeleteItem(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;
    const ok = await foundry.applications.api.DialogV2.confirm({
      window:  { title: "Delete Item" },
      content: `<p>Delete <strong>${foundry.utils.escapeHTML(item.name)}</strong>?</p>`,
    });
    if (!ok) return;
    await item.delete();
  }

  /** Expand/collapse a perk's "what it does" panel. Purely visual — no re-render, so
   *  the open state survives until the sheet itself re-renders. */
  static async _onTogglePerkDetail(event, target) {
    const entry  = target.closest(".perk-entry");
    const detail = entry?.querySelector(".perk-detail");
    if (!detail) return;
    const open = detail.style.display !== "none";
    detail.style.display = open ? "none" : "";
    target.querySelector("i")?.classList.toggle("fa-chevron-right", open);
    target.querySelector("i")?.classList.toggle("fa-chevron-down", !open);
  }

  static async _onAttrPlus(event, target) {
    await this.actor.spendAttributePoint(target.dataset.attribute, +1);
  }

  static async _onAttrMinus(event, target) {
    await this.actor.spendAttributePoint(target.dataset.attribute, -1);
  }

  static async _onLevelUp(event, target) {
    LevelUpDialog.open(this.actor);
  }

  static async _onTogglePerk(event, target) {
    const perkId   = target.dataset.perkId;
    const slot     = Number(target.dataset.perkSlot); // 0-based slot index
    if (!perkId) return;

    // Get class perk definition
    const selectedClass = resolveRefSync(this.actor.system.class);
    const perkDef = selectedClass?.system?.perks?.find(p => p.id === perkId);
    if (!perkDef) return;

    const rawPerks = foundry.utils.deepClone(this.actor.system.perks ?? []);
    const existing = rawPerks.find(p => p.perkId === perkId);
    const currentCount = existing?.count ?? 0;
    const clickedSlot  = slot + 1; // 1-based

    let newCount;
    if (clickedSlot <= currentCount) {
      // Clicking a checked slot — uncheck down to slot-1
      newCount = clickedSlot - 1;
    } else {
      // Clicking an unchecked slot — check up to that slot
      // Check perk points available
      const bonusPerks      = this.actor.system.bonusPerks ?? 0;
      const basePerkPoints  = Math.max(0, (this.actor.system.level ?? 1) - 1);
      const totalPerkPoints = basePerkPoints + bonusPerks;
      const usedPerkPoints  = rawPerks.reduce((sum, p) => sum + (p.count ?? 1), 0);
      const slotsNeeded     = clickedSlot - currentCount;
      if (usedPerkPoints + slotsNeeded > totalPerkPoints) {
        ui.notifications.warn(game.i18n.format("GHRPG.Notifications.NotEnoughPerkPoints", { available: totalPerkPoints - usedPerkPoints }));
        return;
      }
      newCount = clickedSlot;
    }

    // Apply deck changes
    const diff = newCount - currentCount;
    if (diff > 0) {
      for (let i = 0; i < diff; i++) await this.actor.applyClassPerk(perkDef);
    } else if (diff < 0) {
      for (let i = 0; i < Math.abs(diff); i++) await this.actor.removeClassPerk(perkDef);
    }

    // Update perk count on actor
    if (newCount === 0) {
      const idx = rawPerks.findIndex(p => p.perkId === perkId);
      if (idx !== -1) rawPerks.splice(idx, 1);
    } else if (existing) {
      existing.count = newCount;
    } else {
      rawPerks.push({ perkId, count: newCount });
    }
    await this.actor.update({ "system.perks": rawPerks });
    this.render();
  }

  static async _onRollAttack(event, target) {
    const item       = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    const baseAttack = Number(target.dataset.attack ?? 0);
    const result = await GHRPGCharacterSheet._showAttackDialog({ title: item?.name ?? "Attack", baseValue: baseAttack });
    if (!result) return;
    await this.actor.rollAttack(result.attack ?? baseAttack, { mode: result.mode, bonus: result.bonus, label: item?.name ?? "Attack" });
  }

  static async _onEditImage(event, target) {
    const current = this.actor.img ?? "";
    const fp = new foundry.applications.apps.FilePicker.implementation({
      type:     "image",
      current:  current,
      callback: async src => {
        await this.actor.update({ img: src });
        this.render();
      },
      top:  this.position.top  + 40,
      left: this.position.left + 10,
    });
    await fp.browse(current);
    fp.render(true);
  }

  static _onConfigureToken(event, target) {
    const tokenDoc = this.actor.prototypeToken;
    new CONFIG.Token.prototypeSheetClass(tokenDoc, { actor: this.actor }).render(true);
  }

  static _onToggleSection(event, target) {
    const section = target.closest(".collapsible-section");
    if (!section) return;
    const body = section.querySelector(".collapsible-body");
    const icon = section.querySelector(".collapse-icon");
    const collapsed = section.dataset.collapsed === "true";
    if (collapsed) {
      body.style.display = "";
      icon.classList.replace("fa-chevron-right", "fa-chevron-down");
      section.dataset.collapsed = "false";
    } else {
      body.style.display = "none";
      icon.classList.replace("fa-chevron-down", "fa-chevron-right");
      section.dataset.collapsed = "true";
    }
  }

  static async _onAddBless()    { await this.actor.addBlessCard();    this.render(); }
  static async _onRemoveBless() { await this.actor.removeBlessCard(); this.render(); }
  static async _onAddCurse()    { await this.actor.addCurseCard();    this.render(); }
  static async _onRemoveCurse() { await this.actor.removeCurseCard(); this.render(); }

  static async _onRemoveCard(event, target) {
    const cardId = target.dataset.cardId;
    if (!cardId) return;
    await this.actor.removeCardFromDeck(cardId);
    this.render();
  }

  static async _onRestoreCard(event, target) {
    const cardId = target.dataset.cardId;
    if (!cardId) return;
    await this.actor.restoreDefaultCard(cardId);
    this.render();
  }

  static async _onAddCustomCard(event, target) {
    const section = target.closest(".add-custom-card");
    if (!section) return;
    const atkInput    = section.querySelector("[name='customAtk']");
    const attrInput   = section.querySelector("[name='customAttr']");
    const effectType  = section.querySelector("[name='customEffectType']")?.value ?? "";
    const effectVal   = section.querySelector("[name='customEffectValue']")?.value;
    const effectOpt   = section.querySelector("[name='customEffectOptional']")?.checked ?? false;
    const atk  = Number(atkInput?.value  ?? 0);
    const attr = Number(attrInput?.value ?? 0);
    const effects = effectType
      ? [{ type: effectType, ...(effectVal !== "" ? { value: Number(effectVal) } : {}), optional: effectOpt }]
      : [];
    await this.actor.addCustomCardToDeck(atk, attr, effects);
    // Reset form
    if (atkInput)  atkInput.value  = "0";
    if (attrInput) attrInput.value = "0";
    const typeSelect = section.querySelector("[name='customEffectType']");
    if (typeSelect) typeSelect.value = "";
    const valInput = section.querySelector("[name='customEffectValue']");
    if (valInput) { valInput.value = ""; valInput.closest(".custom-effect-value-row").style.display = "none"; }
    const optCheck = section.querySelector("[name='customEffectOptional']");
    if (optCheck) optCheck.checked = false;
    this.render();
  }

  // ── Roll dialog ─────────────────────────────────────────────────

  /**
   * Ask for attack parameters. Attribute tests have their own dialog (apps/roll-dialog.mjs).
   * @returns {Promise<{mode:string, bonus:number, attack:number}|null>} null when dismissed
   */
  static async _showAttackDialog({ title, baseValue }) {
    const t = key => game.i18n.localize(`GHRPG.Dialog.${key}`);
    const content = `<div class="roll-dialog-body">
      <label class="rd-field"><span>${t("AttackValue")}</span><input type="number" name="attack" value="${baseValue}" /></label>
      <label class="rd-field"><span>${t("Bonus")}</span><input type="number" name="bonus" value="0" /></label>
      <label class="rd-field"><span>${t("Mode")}</span><select name="mode">
        <option value="normal">${t("Normal")}</option>
        <option value="advantage">${t("Advantage")}</option>
        <option value="disadvantage">${t("Disadvantage")}</option></select></label>
    </div>`;
    const result = await foundry.applications.api.DialogV2.wait({
      window: { title }, classes: ["ghrpg", "ghrpg-dialog"], content, rejectClose: false,
      buttons: [
        { action: "roll", icon: "fas fa-dice", label: t("Roll"), default: true,
          callback: (event, button) => {
            const f = button.form.elements;
            return { mode: f.mode.value, bonus: Number(f.bonus.value) || 0, attack: Number(f.attack.value) || 0 };
          } },
        { action: "cancel", label: t("Cancel") },
      ],
    });
    // Closing yields null and Cancel yields its action name; only Roll returns an object
    return result && typeof result === "object" ? result : null;
  }
}
