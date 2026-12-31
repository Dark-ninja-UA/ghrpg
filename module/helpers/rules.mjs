/**
 * rules.mjs
 * Numbers and pairings from the published core rulebook, in one place.
 * Mechanics only — no names or texts from the book belong here.
 */

/** Which Attribute an element is tied to when it is infused as a basic action. */
export const ELEMENT_ATTRIBUTE = {
  air: "finesse", dark: "cunning", earth: "grit",
  fire: "intuition", ice: "logic", light: "understanding",
};
export const ELEMENT_KEYS = Object.keys(ELEMENT_ATTRIBUTE);

/** TN of the basic infuse action: easier for an element the class has an affinity with. */
export const INFUSE_TN = { affinity: 6, other: 8 };

/** Added to the TN of a test that uses an element which is only waning. */
export const WANING_TN_PENALTY = 2;

/** Attribute tested to resist each condition. */
export const CONDITION_RESIST = {
  immobilize: "finesse", muddle: "logic", pacify: "intuition",
  poison: "cunning", stun: "grit", wound: "grit",
};

/** Equipment slots. Small depends on level, see smallSlots(). */
export const SLOT_LIMITS = { head: 1, body: 1, hand: 2, feet: 1 };
export const PACK_SPACE  = 5;
export const smallSlots  = level => Math.ceil((Number(level) || 1) / 2);

/** What using an item of each slot costs unless the item itself says otherwise. */
export const DEFAULT_ACTION_TYPE = {
  head: "passive", body: "passive", feet: "passive", hand: "primary", small: "free",
};

export const BACKGROUND_BONUS = { normal: 1, master: 2 };

/** Bonus a Skill gives when expended on an Attribute test: its printed one, else ½ level. */
export function skillTestBonus(skill) {
  const printed = Number(skill?.system?.attrTest?.bonus) || 0;
  return printed > 0 ? printed : Math.ceil((Number(skill?.system?.level) || 1) / 2);
}
