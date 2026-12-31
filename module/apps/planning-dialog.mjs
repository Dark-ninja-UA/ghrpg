/**
 * planning-dialog.mjs
 * Per-player popup during the planning phase.
 * Shows prepared skills/talents, lets player pick 2 cards and set initiative.
 */

import { enrichGlyphText } from "../helpers/glyphs.mjs";

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

export class PlanningDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  constructor(actor, options = {}) {
    super(options);
    this.actor    = actor;
    this.selected = [null, null]; // [card0, card1] — item ids
    this.initiativeSlot = 0;     // which card (0 or 1) provides initiative
    this._confirmed = false;
  }

  static DEFAULT_OPTIONS = {
    id:      "ghrpg-planning-dialog",
    classes: ["ghrpg", "planning-dialog"],
    position: { width: 560, height: 620 },
    window: {
      title:       "GHRPG.Planning.Title",
      resizable:   false,
      minimizable: false,
    },
    actions: {
      clearSlot:      PlanningDialog._onClearSlot,
      setInitiative:  PlanningDialog._onSetInitiative,
      confirm:        PlanningDialog._onConfirm,
      change:         PlanningDialog._onChange,
    }
  };

  static PARTS = {
    dialog: { template: "systems/ghrpg/templates/apps/planning-dialog.hbs", scrollable: [".planning-card-list"] }
  };

  get title() { return `${game.i18n.localize("GHRPG.Planning.Title")} — ${this.actor.name}`; }

  /* ── Context ────────────────────────────────────────────────── */

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const actor   = this.actor;

    // Prepared skills, active talents, and equipped items used as a primary action. An item
    // counts here only when it has an initiative, which is what choosing it now is for.
    const byInit = (a, b) => (a.system.initiative || 99) - (b.system.initiative || 99);
    const pick   = test => actor.items.filter(test).sort(byInit);
    const available = [
      ...pick(i => i.type === "skill" && i.system.prepared && i.isReady),
      ...pick(i => i.type === "talent" && !i.system.passive),
      ...pick(i => i.type === "equipment" && i.system.equipped && i.isReady
                   && i.system.actionType === "primary" && i.system.initiative > 0),
    ];

    const t = key => game.i18n.localize(`GHRPG.Planning.${key}`);
    const isItem = i => i.type === "equipment";
    const cards = available.map(item => ({
      id:         item.id,
      name:       item.name,
      img:        item.img,
      typeLabel:  item.type === "skill" ? "" : game.i18n.localize(`GHRPG.ItemTypes.${item.type}`),
      initiative: item.system.initiative ?? "—",
      primary:    enrichGlyphText((isItem(item) ? item.system.effect : item.system.primaryAction) || "—"),
      secondary:  isItem(item) ? "" : enrichGlyphText(item.system.secondaryAction ?? ""),
      slot0:      this.selected[0] === item.id,
      slot1:      this.selected[1] === item.id,
      selected:   this.selected.includes(item.id),
    }));

    const slots = [0, 1].map(index => {
      const card = cards.find(c => c.id === this.selected[index]) ?? null;
      // A power that was spent while the dialog stood open is no longer a valid pick
      if (!card) this.selected[index] = null;
      return { index, card, label: `${t("Card")} ${index + 1}`, isInitiative: this.initiativeSlot === index };
    });

    return {
      ...context,
      cards, slots,
      slotA: slots[0], slotB: slots[1],
      initiative: slots[this.initiativeSlot].card?.initiative ?? null,
      canConfirm: !!(this.selected[0] && this.selected[1]),
      confirmed:  this._confirmed,
    };
  }

  /* ── Actions ────────────────────────────────────────────────── */

  /** Click on a filled slot takes the card back out. */
  static _onClearSlot(event, target) {
    if (this._confirmed) return;
    this.selected[Number(target.dataset.slot)] = null;
    this.render();
  }

  /** Click in the list: take the card, put it back, or replace one that is already chosen. */
  toggleCard(itemId) {
    if (this._confirmed) return;
    const isItem = id => this.actor.items.get(id)?.type === "equipment";
    const taken  = this.selected.indexOf(itemId);
    if (taken >= 0) this.selected[taken] = null;
    else {
      // Only one item can be used per round, so a second one takes the first one's place
      const other = isItem(itemId) ? this.selected.findIndex(id => id && isItem(id)) : -1;
      const free  = this.selected.indexOf(null);
      this.selected[other >= 0 ? other : free >= 0 ? free : 0] = itemId;
    }
    this.render();
  }

  static _onSetInitiative(event, target) {
    if (this._confirmed) return;
    this.initiativeSlot = Number(target.dataset.slot);
    this.render();
  }

  static async _onConfirm(event, target) {
    if (!this.selected[0] || !this.selected[1]) return;

    const card0 = this.actor.items.get(this.selected[0]);
    const card1 = this.actor.items.get(this.selected[1]);
    const initiative = this.initiativeSlot === 0
      ? (card0?.system.initiative ?? 99)
      : (card1?.system.initiative ?? 99);
    const tiebreaker  = this.initiativeSlot === 0
      ? (card1?.system.initiative ?? 99)
      : (card0?.system.initiative ?? 99);

    // Store selection in combat flags for this actor
    const combat = game.combat;
    if (!combat) return;
    const combatant = combat.combatants.find(c => c.actorId === this.actor.id);
    if (!combatant) return;
    this._confirmed = true;

    await combatant.setFlag("ghrpg", "planning", {
      card0:       this.selected[0],
      card1:       this.selected[1],
      initiativeSlot: this.initiativeSlot,
      initiative,
      tiebreaker,
      confirmed:   true,
      actorName:   this.actor.name,
      actorImg:    this.actor.img,
    });

    // Update initiative in tracker
    await combatant.update({ initiative });

    ui.notifications.info(game.i18n.format("GHRPG.Planning.Done", { name: this.actor.name, initiative }));
    this.render();

    // Notify GM that this player confirmed
    game.socket.emit("system.ghrpg", {
      type:        "planningConfirmed",
      actorId:     this.actor.id,
      actorName:   this.actor.name,
      combatantId: combatant.id,
    });
  }

  static async _onChange(event, target) {
    if (!this._confirmed) return;
    this._confirmed = false;

    const combat = game.combat;
    const combatant = combat?.combatants.find(c => c.actorId === this.actor.id);
    if (combatant) {
      await combatant.unsetFlag("ghrpg", "planning");
      await combatant.update({ initiative: null });
    }
    this.render();
  }

  /* ── Card click (from list) — assigns to first empty slot ───── */
  _onRender(context, options) {
    super._onRender(context, options);

    // Center on first render
    if (options.isFirstRender) {
      const w = 560, h = 620;
      this.setPosition({
        left: Math.max(0, (window.innerWidth  - w) / 2),
        top:  Math.max(0, (window.innerHeight - h) / 2),
        width: w, height: h,
      });
    }
    this.element.querySelectorAll(".plan-card-item").forEach(el => {
      el.addEventListener("click", () => this.toggleCard(el.dataset.itemId));
    });
  }
}
