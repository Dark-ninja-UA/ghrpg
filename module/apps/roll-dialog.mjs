/**
 * roll-dialog.mjs
 * The one dialog behind every Attribute test, and the three things that open it:
 * a plain test, resisting a condition, and infusing an element as a basic action.
 */

import { ElementTracker } from "./element-tracker.mjs";
import { glyphLabel } from "../helpers/glyphs.mjs";
import { resolveRefSync } from "../helpers/uuid.mjs";
import {
  CONDITION_RESIST, ELEMENT_ATTRIBUTE, ELEMENT_KEYS, INFUSE_TN, WANING_TN_PENALTY,
} from "../helpers/rules.mjs";

const t = (key, data) => data ? game.i18n.format(`GHRPG.${key}`, data) : game.i18n.localize(`GHRPG.${key}`);
const attrName = key => t(`Attributes.${key}`);

/**
 * Ask for the parameters of an Attribute test.
 * @param {Actor}  actor
 * @param {string} attrKey
 * @param {object} [options]
 * @param {string} [options.title]
 * @param {string} [options.hint]      - explanation shown at the top
 * @param {number} [options.tn]        - pre-filled target number
 * @param {string} [options.tnHint]
 * @param {boolean} [options.askCost]  - require a Background to be paid as the cost
 * @param {boolean} [options.askElement] - offer the "test uses an element" field
 * @returns {Promise<object|null>} options for GHRPGActor#rollAttributeTest, null if dismissed
 */
async function promptTest(actor, attrKey, { title, hint = "", tn = null, tnHint = "", askCost = false, askElement = true } = {}) {
  const states = ElementTracker.getStates();
  const score  = actor.system.attributes?.[attrKey]?.value ?? 0;
  const option = i => ({ id: i.id, name: i.name, bonus: i.testBonus });
  const ready  = type => actor.items.filter(i => i.type === type && i.isReady).sort((a, b) => a.name.localeCompare(b.name));

  const backgrounds = ready("background").map(option);

  const content = await foundry.applications.handlebars.renderTemplate(
    "systems/ghrpg/templates/apps/roll-dialog.hbs", {
      score, hint, tn, tnHint, askCost,
      attribute:   attrName(attrKey),
      skills:      ready("skill").filter(i => i.system.prepared).map(option),
      backgrounds,
      // The weakest one first: it is the natural thing to pay with
      costs:       [...backgrounds].sort((a, b) => a.bonus - b.bonus),
      elements:    !askElement ? [] : ELEMENT_KEYS.filter(k => (states[k] ?? "inert") !== "inert").map(k => ({
        key: k, label: glyphLabel(k), state: t(`ElementState.${states[k]}`), waning: states[k] === "waning",
      })),
      waningPenalty: WANING_TN_PENALTY,
    });

  const read = form => {
    const f = form.elements;
    return {
      mode:         f.mode.value,
      bonus:        Number(f.bonus.value) || 0,
      tn:           f.tn.value === "" ? null : Number(f.tn.value),
      skillId:      f.skill?.value || "",
      backgroundId: f.background?.value || "",
      costId:       f.cost?.value || "",
      element:      f.element?.value || "",
      razorsEdge:   !!f.razor?.checked,
    };
  };

  /** Keep the "score before the card" line, and the unavailable choices, in step with the form. */
  const refresh = (form) => {
    const v = read(form);
    const powers = [v.skillId, v.backgroundId].map(id => actor.items.get(id)?.testBonus ?? 0);
    const before = score + v.bonus + powers[0] + powers[1];
    const goal   = v.tn == null ? null : v.tn + (states[v.element] === "waning" ? WANING_TN_PENALTY : 0);
    const out = form.querySelector(".rd-summary");
    if (out) out.textContent = goal == null
      ? t("RollDialog.Before", { total: before })
      : t("RollDialog.BeforeTn", { total: before, tn: goal, need: Math.max(0, goal - before) });
    for (const opt of form.elements.background?.options ?? []) {
      opt.disabled = !!opt.value && opt.value === v.costId;      // the cost gives no bonus
      if (opt.disabled && opt.selected) form.elements.background.value = "";
    }
  };

  const result = await foundry.applications.api.DialogV2.wait({
    window:   { title: title ?? t("Roll.AttributeTest", { attribute: attrName(attrKey) }) },
    classes:  ["ghrpg", "ghrpg-dialog"],
    position: { width: 380 },
    content,
    rejectClose: false,
    render: (event, dialog) => {
      const form = dialog.element.querySelector("form") ?? dialog.element;
      form.addEventListener("input", () => refresh(form));
      form.addEventListener("change", () => refresh(form));
      refresh(form);
    },
    buttons: [
      { action: "roll", icon: "fas fa-dice", label: t("Dialog.Roll"), default: true,
        callback: (event, button) => read(button.form) },
      { action: "cancel", label: t("Dialog.Cancel") },
    ],
  });
  return result && typeof result === "object" ? result : null;
}

/** A plain Attribute test. */
export async function attributeTest(actor, attrKey) {
  const options = await promptTest(actor, attrKey);
  return options ? actor.rollAttributeTest(attrKey, options) : null;
}

/** Try to shake off a condition: costs a Background, success removes the condition. */
export async function resistCondition(actor, condition) {
  const attrKey = CONDITION_RESIST[condition];
  if (!attrKey || !actor.system.conditions?.[condition]?.active) return null;
  if (!actor.items.some(i => i.type === "background" && i.isReady)) {
    ui.notifications.warn(t("Resist.NoBackground"));
    return null;
  }
  // TN is the enemy's move + attack; a single targeted NPC tells us both.
  const foe = game.user.targets.size === 1 ? game.user.targets.first()?.actor : null;
  const tn  = foe?.type === "npc" ? (Number(foe.system.move) || 0) + (Number(foe.system.attack) || 0) : null;

  const name    = t(`Conditions.Negative.${condition}`);
  const label   = t("Resist.Title", { condition: name, attribute: attrName(attrKey) });
  const options = await promptTest(actor, attrKey, {
    title: label, hint: t("Resist.Hint"), tn, tnHint: t("Resist.TnHint"), askCost: true,
  });
  if (!options) return null;

  const roll = await actor.rollAttributeTest(attrKey, { ...options, label, notes: {
    success: t("Resist.Success", { condition: name }), failure: t("Resist.Failure", { condition: name }),
  } });
  if (roll?.success && actor.system.conditions[condition]?.active) await actor.toggleCondition(condition);
  return roll;
}

/** Infuse an element as a basic primary action: test its Attribute, success makes it strong. */
export async function infuseTest(actor, element) {
  const attrKey = ELEMENT_ATTRIBUTE[element];
  if (!attrKey) return null;
  const affinity = (resolveRefSync(actor.system.class)?.system?.affinities ?? []).includes(element);
  const tn       = affinity ? INFUSE_TN.affinity : INFUSE_TN.other;
  const name     = glyphLabel(element);
  const label    = t("Infuse.Title", { element: name, attribute: attrName(attrKey) });
  const options  = await promptTest(actor, attrKey, {
    title: `${actor.name} — ${label}`, tn, askElement: false,
    hint: t(affinity ? "Infuse.HintAffinity" : "Infuse.HintOther", { tn }),
  });
  if (!options) return null;

  const roll = await actor.rollAttributeTest(attrKey, { ...options, label, notes: {
    success: t("Infuse.Success", { element: name }), failure: t("Infuse.Failure"),
  } });
  if (roll?.success) await ElementTracker.applyActionElements({ infuse: [element] });
  return roll;
}
