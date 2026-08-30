/**
 * uuid.mjs
 * Item reference helpers.
 *
 * Links between documents — class/ancestry → skills & talents, actor → class/ancestry,
 * embedded item → its source — are stored as UUIDs so the content can later live in a
 * compendium instead of the world. Documents created before 0.2.20 hold bare world-item
 * ids; every resolver below accepts both, and the world migration rewrites what it finds.
 */

/** True when a stored reference looks like a UUID rather than a bare document id. */
export function isUuid(ref) {
  return typeof ref === "string" && ref.includes(".");
}

/**
 * Resolve a stored reference without awaiting.
 * Compendium documents resolve to their index entry (name / img / type) unless already
 * loaded — enough to render a link row, not enough to copy the item.
 * @returns {Document|object|null}
 */
export function resolveRefSync(ref) {
  if (!ref) return null;
  if (!isUuid(ref)) return game.items?.get(ref) ?? null;
  try { return fromUuidSync(ref) ?? null; } catch { return null; }
}

/**
 * Resolve a stored reference to a full document, loading it from its pack when needed.
 * @returns {Promise<Document|null>}
 */
export async function resolveRef(ref) {
  if (!ref) return null;
  if (!isUuid(ref)) return game.items?.get(ref) ?? null;
  try { return (await fromUuid(ref)) ?? null; } catch { return null; }
}

/**
 * Canonical UUID for a stored reference. A bare id that no longer resolves is returned
 * unchanged, so a broken link keeps its original value instead of being silently dropped.
 */
export function toUuid(ref) {
  if (!ref) return "";
  if (isUuid(ref)) return ref;
  return game.items?.get(ref)?.uuid ?? ref;
}

/** True when two stored references point at the same document (id/UUID mix included). */
export function sameRef(a, b) {
  if (!a && !b) return true;
  if (a === b) return true;
  return toUuid(a) === toUuid(b);
}
