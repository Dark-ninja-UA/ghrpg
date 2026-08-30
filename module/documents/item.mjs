/**
 * item.mjs
 * GHRPGItem extends the base Item document.
 */

import { enrichGlyphText, glyphHTML, glyphLabel } from "../helpers/glyphs.mjs";
import { ElementTracker } from "../apps/element-tracker.mjs";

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

  /**
   * Use one action of this skill: post it to chat and apply what that action costs.
   * @param {object} [options]
   * @param {"primary"|"secondary"} [options.action]
   */
  async useSkill({ action = "primary" } = {}) {
    if (!this.parent) return;
    const system = this.system;

    if (system.lost) {
      ui.notifications.warn(game.i18n.format("GHRPG.Use.AlreadyLost", { name: this.name }));
      return;
    }
    if (system.expended) {
      ui.notifications.warn(game.i18n.format("GHRPG.Use.AlreadyExpended", { name: this.name }));
      return;
    }
    if (action === "secondary" && !system.secondaryAction) {
      ui.notifications.warn(game.i18n.format("GHRPG.Use.NoSecondary", { name: this.name }));
      return;
    }

    await this._postSkillCard(action);

    // The used action's elements land on the shared tracker straight away
    await ElementTracker.applyActionElements(system.elements?.[action]);

    // expendOn / lostOn name the action that triggers each, so taking only the secondary
    // action must not lose a skill whose primary is the one that says "Lose this Skill".
    const applies = scope => scope === "both" || scope === action;
    const update  = {};
    if (applies(system.expendOn ?? "both")) update["system.expended"] = true;
    if (applies(system.lostOn ?? "none")) {
      update["system.lost"]     = true;   // out of play until a Full Rest
      update["system.expended"] = true;
    }
    if (Object.keys(update).length) await this.update(update);
  }

  /** LOST tag for chat cards, based on which action loses the skill */
  _lostTag() {
    const lostOn = this.system.lostOn ?? "none";
    if (lostOn === "none") return "";
    const suffix = { primary: " (Primary)", secondary: " (Secondary)", both: "" }[lostOn] ?? "";
    return `<span class="skill-lost-tag">LOST${suffix}</span>`;
  }

  /** Elements this action puts into or takes out of play, as a chat row */
  _elementRow(action) {
    const slot = this.system.elements?.[action] ?? {};
    const part = (keys, labelKey) => {
      if (!keys?.length) return "";
      const glyphs = keys.map(k => glyphHTML(k) ?? glyphLabel(k)).join(" ");
      return `<span class="element-tag"><span class="element-tag-label">`
           + `${game.i18n.localize(labelKey)}</span>${glyphs}</span>`;
    };
    const html = part(slot.infuse, "GHRPG.Glyph.Infuse") + part(slot.consume, "GHRPG.Glyph.Consume");
    return html ? `<div class="skill-elements">${html}</div>` : "";
  }

  /**
   * Post a skill-use card to chat.
   * @param {"primary"|"secondary"|null} [action] - the action actually used; the other is
   *   still shown for reference, but only the used one is marked and lists its elements.
   */
  async _postSkillCard(action = null) {
    // enrichGlyphText escapes before substituting, so these raw fields cannot inject markup
    const primary   = enrichGlyphText(this.system.primaryAction   || "—");
    const secondary = enrichGlyphText(this.system.secondaryAction || "—");
    const desc      = enrichGlyphText(this.system.description ?? "");
    const initiative = this.system.initiative ?? "?";
    const used = a => action === a ? " used" : "";
    const mark = a => action === a ? ' <i class="fas fa-caret-left used-marker"></i>' : "";

    const content = `
<div class="ghrpg chat-skill-card">
  <div class="skill-header">
    <span class="skill-initiative">Initiative: ${initiative}</span>
    <h3 class="skill-name">${this.name}</h3>
    ${this._lostTag()}
  </div>
  <div class="skill-actions">
    <div class="skill-action primary${used("primary")}">
      <span class="action-label">Primary${mark("primary")}</span>
      <div class="action-text">${primary}</div>
      ${action === "primary" ? this._elementRow("primary") : ""}
    </div>
    <div class="skill-action secondary${used("secondary")}">
      <span class="action-label">Secondary${mark("secondary")}</span>
      <div class="action-text">${secondary}</div>
      ${action === "secondary" ? this._elementRow("secondary") : ""}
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
