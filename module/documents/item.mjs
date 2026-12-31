/**
 * item.mjs
 * GHRPGItem extends the base Item document.
 */

import { enrichGlyphText, glyphHTML, glyphLabel } from "../helpers/glyphs.mjs";
import { ElementTracker } from "../apps/element-tracker.mjs";
import { skillTestBonus } from "../helpers/rules.mjs";

export const DEFAULT_ICONS = {
  skill:      "icons/svg/card-hand.svg",
  talent:     "icons/svg/daze.svg",
  background: "icons/svg/book.svg",
  equipment:  "icons/svg/chest.svg",
  ancestry:   "icons/svg/oak.svg",
  class:      "icons/svg/shield.svg",
};

export class GHRPGItem extends Item {

  /** @override */
  prepareData() {
    super.prepareData();
  }

  /** @override */
  prepareDerivedData() {
    if (this.type === "skill")   this._prepareSkillData();
    if (this.type === "talent")  this._prepareTalentData();
  }

  _prepareSkillData() {
    // Nothing complex at this level; can be expanded later
  }

  _prepareTalentData() {
    // Nothing complex at this level
  }

  /** ----------------------------------------
   *  Roll / Use helpers
   * ----------------------------------------*/

  /** Can this power be used right now? Lost, expended, consumed or still-in-play ones cannot. */
  get isReady() {
    const sys = this.system;
    return !sys.lost && !sys.expended && !sys.consumed && !sys.inPlay?.active;
  }

  /** Bonus this power adds when it is expended on an Attribute test. */
  get testBonus() {
    if (this.type === "skill")      return skillTestBonus(this);
    if (this.type === "background") return Number(this.system.bonus) || 0;
    return 0;
  }

  /** Warn and return true when the power cannot be used. */
  _blockUnavailable() {
    const sys = this.system;
    const key = sys.consumed ? "AlreadyConsumed" : sys.lost ? "AlreadyLost"
              : sys.inPlay?.active ? "StillInPlay" : sys.expended ? "AlreadyExpended" : null;
    if (!key) return false;
    ui.notifications.warn(game.i18n.format(`GHRPG.Use.${key}`, { name: this.name }));
    return true;
  }

  /**
   * Use one action of this skill: post it to chat and apply what that action costs.
   * An action with a lasting effect puts the skill in play instead; its cost is paid when
   * the effect ends (see endLasting).
   * @param {object} [options]
   * @param {"primary"|"secondary"} [options.action]
   * @param {string[]} [options.consume] - active elements to use up; asks when omitted
   */
  async useSkill({ action = "primary", consume } = {}) {
    if (!this.parent) return;
    const system = this.system;

    if (this._blockUnavailable()) return;
    if (action === "secondary" && !system.secondaryAction) {
      ui.notifications.warn(game.i18n.format("GHRPG.Use.NoSecondary", { name: this.name }));
      return;
    }

    const slot = system.elements?.[action] ?? {};
    const used = await this._chooseConsumed(slot.consume ?? [], consume);
    if (!used) return;                       // dialog dismissed — nothing was used

    await this._postSkillCard(action, used);

    // The used action's elements land on the shared tracker straight away
    await ElementTracker.applyActionElements({ infuse: slot.infuse ?? [], consume: used });

    const lasting = system.lasting?.[action];
    if (["round", "persistent"].includes(lasting?.type)) {
      const timed = lasting.type === "persistent";
      await this.update({ "system.inPlay": {
        active: true, action, type: lasting.type,
        unit:         timed ? (lasting.unit || "uses") : "",
        remaining:    timed ? Math.max(0, Number(lasting.limit) || 0) : 0,
        startedRound: game.combat?.started ? game.combat.round : 0,
      } });
      return;
    }

    const cost = this._actionCost(action);
    if (Object.keys(cost).length) await this.update(cost);
  }

  /**
   * Using an active element is the player's choice, so ask which ones to spend.
   * Elements that are inert cannot be used at all and are never offered.
   * @returns {Promise<string[]|null>} null when the player backs out
   */
  async _chooseConsumed(keys, preset) {
    const states = ElementTracker.getStates();
    const active = keys.filter(k => (states[k] ?? "inert") !== "inert");
    if (!active.length) return [];
    if (preset) return active.filter(k => preset.includes(k));

    const rows = active.map(k => `<label class="ghrpg-check-row">
      <input type="checkbox" name="${k}" checked /> ${glyphHTML(k)}
      <span class="ghrpg-check-state">${game.i18n.localize(`GHRPG.ElementState.${states[k]}`)}</span>
    </label>`).join("");
    const result = await foundry.applications.api.DialogV2.wait({
      window:  { title: this.name },
      classes: ["ghrpg", "ghrpg-dialog"],
      content: `<p>${game.i18n.localize("GHRPG.Use.ChooseElements")}</p>${rows}`,
      rejectClose: false,
      buttons: [
        { action: "use", label: game.i18n.localize("GHRPG.Use.Use"), default: true,
          callback: (event, button) => active.filter(k => button.form.elements[k]?.checked) },
        { action: "cancel", label: game.i18n.localize("GHRPG.Dialog.Cancel") },
      ],
    });
    return Array.isArray(result) ? result : null;
  }

  /**
   * expendOn / lostOn name the action that triggers each, so taking only the secondary
   * action must not lose a skill whose primary is the one that says "Lose this Skill".
   */
  _actionCost(action) {
    const applies = scope => scope === "both" || scope === action;
    const update  = {};
    if (applies(this.system.expendOn ?? "both")) update["system.expended"] = true;
    if (applies(this.system.lostOn ?? "none")) {
      update["system.lost"]     = true;   // out of play until a Full Rest
      update["system.expended"] = true;
    }
    return update;
  }

  /** Update that ends this skill's lasting effect and pays its delayed cost. */
  lastingEndUpdate() {
    return {
      "system.inPlay.active": false, "system.inPlay.remaining": 0,
      ...this._actionCost(this.system.inPlay?.action || "primary"),
    };
  }

  /** End the lasting effect now — it ran out, or the player chose to stop it. */
  async endLasting() {
    if (!this.system.inPlay?.active) return;
    await this.update(this.lastingEndUpdate());
    ui.notifications.info(game.i18n.format("GHRPG.Lasting.Ended", { name: this.name }));
  }

  /** Mark one use (or one round) of a counted lasting effect; the last one ends it. */
  async tickLasting() {
    const left = this.system.inPlay?.remaining ?? 0;
    if (!this.system.inPlay?.active || !left) return;
    if (left <= 1) return this.endLasting();
    await this.update({ "system.inPlay.remaining": left - 1 });
  }

  /** Short description of a lasting effect, e.g. "Persistent · 3 uses". */
  static lastingLabel({ type, unit, limit } = {}) {
    if (!["round", "persistent"].includes(type)) return "";
    const base = game.i18n.localize(`GHRPG.Lasting.Type.${type}`);
    if (type === "round" || !Number(limit)) return base;
    return `${base} · ${limit} ${game.i18n.localize(`GHRPG.Lasting.Unit.${unit || "uses"}`)}`;
  }

  /** How many uses this item has before it runs out; 0 means no limit. */
  get maxUses() {
    const max = Number(this.system.uses?.max) || 0;
    return max || (this.system.consumable || this.system.loseOnUse ? 1 : 0);
  }

  /** Use an item: post it to chat, count the use, and spend the item when it runs out. */
  async useEquipment() {
    if (!this.parent || this._blockUnavailable()) return;
    const max  = this.maxUses;
    const used = max ? Math.min(max, (Number(this.system.uses?.value) || 0) + 1) : 0;
    await this._postEquipmentCard(used, max);
    if (!max) return;

    const update = { "system.uses.value": used };
    if (used >= max) {
      if (this.system.consumable) update["system.consumed"] = true;
      else {
        update["system.expended"] = true;
        if (this.system.loseOnUse) update["system.lost"] = true;
      }
    }
    await this.update(update);
  }

  async _postEquipmentCard(used, max) {
    const sys   = this.system;
    const badge = [
      game.i18n.localize(`GHRPG.Equip.Action.${sys.actionType || "primary"}`),
      max ? game.i18n.format("GHRPG.Equip.UseCount", { used, max }) : "",
    ].filter(Boolean).join(" · ");
    const desc  = enrichGlyphText(sys.description ?? "");
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.parent }),
      content: `
<div class="ghrpg chat-skill-card chat-item-card">
  <div class="skill-header">
    ${sys.initiative ? `<span class="skill-initiative">${game.i18n.localize("GHRPG.Sheet.Initiative")}: ${sys.initiative}</span>` : ""}
    <h3 class="skill-name">${foundry.utils.escapeHTML(this.name)}</h3>
  </div>
  <div class="skill-actions">
    <div class="skill-action primary used">
      <span class="action-label">${badge}</span>
      <div class="action-text">${enrichGlyphText(sys.effect || "—")}</div>
    </div>
  </div>
  ${desc ? `<div class="skill-desc">${desc}</div>` : ""}
</div>`.trim(),
    });
  }

  /** LOST tag for chat cards, based on which action loses the skill */
  _lostTag() {
    const lostOn = this.system.lostOn ?? "none";
    if (lostOn === "none") return "";
    const suffix = { primary: " (Primary)", secondary: " (Secondary)", both: "" }[lostOn] ?? "";
    return `<span class="skill-lost-tag">LOST${suffix}</span>`;
  }

  /** Elements this action puts into or takes out of play, as a chat row */
  _elementRow(action, consumed) {
    const slot = this.system.elements?.[action] ?? {};
    const part = (keys, labelKey) => {
      if (!keys?.length) return "";
      const glyphs = keys.map(k => glyphHTML(k) ?? glyphLabel(k)).join(" ");
      return `<span class="element-tag"><span class="element-tag-label">`
           + `${game.i18n.localize(labelKey)}</span>${glyphs}</span>`;
    };
    const html = part(slot.infuse, "GHRPG.Glyph.Infuse") + part(consumed ?? slot.consume, "GHRPG.Glyph.Consume");
    return html ? `<div class="skill-elements">${html}</div>` : "";
  }

  /**
   * Post a skill-use card to chat.
   * @param {"primary"|"secondary"|null} [action] - the action actually used; the other is
   *   still shown for reference, but only the used one is marked and lists its elements.
   * @param {string[]} [consumed] - elements actually used up by this action
   */
  async _postSkillCard(action = null, consumed) {
    // enrichGlyphText escapes before substituting, so these raw fields cannot inject markup
    const primary   = enrichGlyphText(this.system.primaryAction   || "—");
    const secondary = enrichGlyphText(this.system.secondaryAction || "—");
    const desc      = enrichGlyphText(this.system.description ?? "");
    const initiative = this.system.initiative ?? "?";
    const lasting = GHRPGItem.lastingLabel(this.system.lasting?.[action]);
    const used = a => action === a ? " used" : "";
    const mark = a => action === a ? ' <i class="fas fa-caret-left used-marker"></i>' : "";

    const content = `
<div class="ghrpg chat-skill-card">
  <div class="skill-header">
    <span class="skill-initiative">Initiative: ${initiative}</span>
    <h3 class="skill-name">${foundry.utils.escapeHTML(this.name)}</h3>
    ${this._lostTag()}
    ${lasting ? `<span class="lasting-tag"><i class="fas fa-hourglass-half"></i> ${lasting}</span>` : ""}
  </div>
  <div class="skill-actions">
    <div class="skill-action primary${used("primary")}">
      <span class="action-label">Primary${mark("primary")}</span>
      <div class="action-text">${primary}</div>
      ${action === "primary" ? this._elementRow("primary", consumed) : ""}
    </div>
    <div class="skill-action secondary${used("secondary")}">
      <span class="action-label">Secondary${mark("secondary")}</span>
      <div class="action-text">${secondary}</div>
      ${action === "secondary" ? this._elementRow("secondary", consumed) : ""}
    </div>
  </div>
  ${desc ? `<div class="skill-desc">${desc}</div>` : ""}
</div>`.trim();

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.parent }),
      content
    });
  }

  /**
   * Use one action of a talent (post to chat; talents are never expended or lost).
   * @param {object} [options]
   * @param {"primary"|"secondary"} [options.action]
   */
  async useTalent({ action = "primary" } = {}) {
    if (action === "secondary" && !this.system.secondaryAction) {
      ui.notifications.warn(game.i18n.format("GHRPG.Use.NoSecondary", { name: this.name }));
      return;
    }
    await this._postSkillCard(action);
  }
}
