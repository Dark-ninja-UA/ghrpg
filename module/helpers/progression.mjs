/**
 * progression.mjs
 * Shared reading of class/ancestry progression rows.
 *
 * A new power is always chosen from the unlocked powers of the same type, so skills and
 * talents keep separate pools. The type is read off the row: one that lists only talents
 * grants talents, one that lists only skills (or nothing, i.e. a pure carry-over pick)
 * grants skills. A row that lists both was written as one mixed choice and stays that way.
 */

/** @returns {"skill"|"talent"|"any"} */
export function rowKind(row) {
  const skills  = row?.skillUuids?.length  ?? 0;
  const talents = row?.talentUuids?.length ?? 0;
  if (skills && talents) return "any";
  return talents ? "talent" : "skill";
}

export const rowLevel = row => row?.level ?? 2;

/**
 * Which pool each row draws from. One mixed row merges the whole source into a single
 * "any" pool, otherwise the same option could sit in two pools and be picked twice.
 * @param {object[]} rows
 * @returns {(row: object) => "skill"|"talent"|"any"}
 */
export function poolKindOf(rows) {
  const mixed = rows.some(r => rowKind(r) === "any");
  return row => mixed ? "any" : rowKind(row);
}
