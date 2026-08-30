/**
 * perk-editor.mjs
 * Dialog for creating/editing a perk definition on a Class item.
 * Opens as a floating ApplicationV2 window.
 */

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

// Base deck card options for removal selection
export const BASE_DECK_REMOVABLE = [
  { id: "null_1",  label: "Null / ⊘" },
  { id: "a1_1",   label: "+1 / −2" },
  { id: "a1_2",   label: "+1 / −1" },
  { id: "a2_1",   label: "+2 / −1  #1" },
  { id: "a2_2",   label: "+2 / −1  #2" },
  { id: "a2_3",   label: "+2 / −1  #3" },
  { id: "a3_1",   label: "+3 / −1" },
  { id: "a3_2",   label: "+3 / ±0  #1" },
  { id: "a3_3",   label: "+3 / ±0  #2" },
  { id: "a3_4",   label: "+3 / ±0  #3" },
  { id: "a4_1",   label: "+4 / ±0  #1" },
  { id: "a4_2",   label: "+4 / ±0  #2" },
  { id: "a4_3",   label: "+4 / ±0  #3" },
  { id: "a4_4",   label: "+4 / +1" },
  { id: "a5_1",   label: "+5 / +1  #1" },
  { id: "a5_2",   label: "+5 / +1  #2" },
  { id: "a5_3",   label: "+5 / +1  #3" },
  { id: "a6_1",   label: "+6 / +1" },
  { id: "a6_2",   label: "+6 / +2" },
  { id: "crit_1", label: "Critical" },
];

export const EFFECT_TYPES = [
  "poison","wound","muddle","stun","immobilize",
  "pierce","push","pull","heal","strengthen","curse","bless","invisible"
];

export class PerkEditorDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  constructor(classItem, perkData = null, perkIndex = -1, options = {}) {
    super(options);
    this.classItem  = classItem;
    this.perkData   = perkData ? foundry.utils.deepClone(perkData) : PerkEditorDialog.emptyPerk();
    this.perkIndex  = perkIndex; // -1 = new perk
  }

  static emptyPerk() {
    return {
      id:      foundry.utils.randomID(),
      label:   "",
      maxTimes: 1,
      removeCards: [],
      addCards: []
    };
  }

  static emptyCard() {
    return { atkMod: 0, attrMod: 0, effects: [], flavor: "" };
  }

  static DEFAULT_OPTIONS = {
    id:      "ghrpg-perk-editor",
    classes: ["ghrpg", "perk-editor-dialog"],
    position: { width: 520, height: "auto", top: 100, left: 200 },
    window: { title: "Edit Perk", resizable: true, minimizable: false },
    actions: {
      addCard:        PerkEditorDialog._onAddCard,
      removeCard:     PerkEditorDialog._onRemoveCard,
      addEffect:      PerkEditorDialog._onAddEffect,
      removeEffect:   PerkEditorDialog._onRemoveEffect,
      savePerk:       PerkEditorDialog._onSavePerk,
      cancel:         PerkEditorDialog._onCancel,
    }
  };

  static PARTS = {
    dialog: { template: "systems/ghrpg/templates/apps/perk-editor.hbs", scrollable: [".perk-editor-body"] }
  };

  get title() {
    return this.perkIndex === -1 ? "Add Perk" : "Edit Perk";
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    // Embed card and effect indices so template doesn't need ../@index
    const addCards = (this.perkData.addCards ?? []).map((card, ci) => ({
      ...card,
      cardIndex: ci,
      effects: (card.effects ?? []).map((eff, ei) => ({
        ...eff,
        cardIndex: ci,
        effectIndex: ei,
        typeOptions: EFFECT_TYPES.map(t => ({ value: t, selected: t === eff.type }))
      }))
    }));
    return {
      ...context,
      perk:          { ...this.perkData, addCards },
      baseDeckCards: BASE_DECK_REMOVABLE,
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    // Live-update perkData from inputs without saving to item
    this.element.querySelectorAll("[data-perk-field]").forEach(input => {
      input.addEventListener("change", () => this._onFieldChange(input));
      input.addEventListener("input",  () => this._onFieldChange(input));
    });
    // Keep removeCards selection in perkData immediately, so re-renders
    // (Add Card / Add Effect etc.) don't wipe the checkboxes
    this.element.querySelectorAll("[data-remove-card]").forEach(cb => {
      cb.addEventListener("change", () => {
        const id  = cb.dataset.removeCard;
        const set = new Set(this.perkData.removeCards ?? []);
        if (cb.checked) set.add(id); else set.delete(id);
        this.perkData.removeCards = Array.from(set);
      });
    });
  }

  _onFieldChange(input) {
    const field = input.dataset.perkField;
    const val   = input.type === "number" ? Number(input.value)
                : input.type === "checkbox" ? input.checked
                : input.value;

    // Handle nested paths like "addCards.0.atkMod" or "addCards.0.effects.0.type"
    const parts = field.split(".");
    let obj = this.perkData;
    for (let i = 0; i < parts.length - 1; i++) {
      obj = obj[parts[i]];
    }
    obj[parts[parts.length - 1]] = val;
  }

  /* ── Card management ────────────────────────────────────────── */

  static _onAddCard(event, target) {
    this._collectAllInputs();
    this.perkData.addCards.push(PerkEditorDialog.emptyCard());
    this.render();
  }

  static _onRemoveCard(event, target) {
    this._collectAllInputs();
    const idx = Number(target.dataset.cardIndex);
    this.perkData.addCards.splice(idx, 1);
    this.render();
  }

  static _onAddEffect(event, target) {
    this._collectAllInputs();
    const cardIdx = Number(target.dataset.cardIndex);
    this.perkData.addCards[cardIdx].effects.push({ type: "poison", value: null, optional: false });
    this.render();
  }

  static _onRemoveEffect(event, target) {
    this._collectAllInputs();
    const cardIdx   = Number(target.dataset.cardIndex);
    const effectIdx = Number(target.dataset.effectIndex);
    this.perkData.addCards[cardIdx].effects.splice(effectIdx, 1);
    this.render();
  }

  /* ── Save / Cancel ──────────────────────────────────────────── */

  static async _onSavePerk(event, target) {
    // Collect all current input values before saving
    this._collectAllInputs();

    if (!this.perkData.label.trim()) {
      ui.notifications.warn("Perk must have a label.");
      return;
    }

    const perks = foundry.utils.deepClone(this.classItem.system.perks ?? []);
    if (this.perkIndex === -1) {
      perks.push(this.perkData);
    } else {
      perks[this.perkIndex] = this.perkData;
    }

    await this.classItem.update({ "system.perks": perks });
    ui.notifications.info(`Perk "${this.perkData.label}" saved.`);
    this.close();
  }

  static _onCancel(event, target) {
    this.close();
  }

  _collectAllInputs() {
    this.element.querySelectorAll("[data-perk-field]").forEach(input => {
      const field = input.dataset.perkField;
      const val   = input.type === "number"   ? Number(input.value)
                  : input.type === "checkbox"  ? input.checked
                  : input.value;
      const parts = field.split(".");
      let obj = this.perkData;
      for (let i = 0; i < parts.length - 1; i++) {
        if (obj[parts[i]] === undefined) return;
        obj = obj[parts[i]];
      }
      obj[parts[parts.length - 1]] = val;
    });

    // Collect removeCards checkboxes
    this.perkData.removeCards = [];
    this.element.querySelectorAll("[data-remove-card]:checked").forEach(cb => {
      this.perkData.removeCards.push(cb.dataset.removeCard);
    });
  }
}
