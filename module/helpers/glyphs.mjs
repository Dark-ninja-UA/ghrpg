/**
 * glyphs.mjs
 * Shortcode → icon rendering for power text: `[fire]`, `[wound]`, `[heal 2]`.
 *
 * Two entry points share one implementation:
 *   - registerGlyphEnricher() hooks Foundry's enrichment pipeline, so shortcodes work
 *     in journals and anywhere else enriched HTML is rendered;
 *   - enrichGlyphText() handles the plain-text fields this system stores raw
 *     (skill actions, descriptions) — it escapes first, so it is safe on user input.
 *
 * Art is incomplete on purpose: only the 13 condition icons exist today. A glyph without
 * an icon file renders as a labelled text chip, never a broken <img>. When Alex adds art,
 * move the key into ICON_GLYPHS and nothing else changes.
 */

const ICON_PATH = "systems/ghrpg/icons";

/** Glyphs backed by a real image file. Key → path relative to the system. */
const ICON_GLYPHS = {
  bless:      `${ICON_PATH}/conditions/bless.png`,
  curse:      `${ICON_PATH}/conditions/curse.png`,
  immobilize: `${ICON_PATH}/conditions/immobilize.png`,
  invisible:  `${ICON_PATH}/conditions/invisible.png`,
  muddle:     `${ICON_PATH}/conditions/muddle.png`,
  pacify:     `${ICON_PATH}/conditions/pacify.png`,
  poison:     `${ICON_PATH}/conditions/poison.png`,
  regenerate: `${ICON_PATH}/conditions/regenerate.png`,
  safeguard:  `${ICON_PATH}/conditions/safeguard.png`,
  strengthen: `${ICON_PATH}/conditions/strengthen.png`,
  stun:       `${ICON_PATH}/conditions/stun.png`,
  ward:       `${ICON_PATH}/conditions/ward.png`,
  wound:      `${ICON_PATH}/conditions/wound.png`,
};

/** Every glyph the enricher answers to, grouped for the sheet palette. */
export const GLYPH_GROUPS = {
  conditions: ["bless","curse","immobilize","invisible","muddle","pacify","poison",
               "regenerate","safeguard","strengthen","stun","ward","wound"],
  elements:   ["air","dark","earth","fire","ice","light"],
  actions:    ["attack","damage","heal","move","jump","fly","range","target","aoe",
               "shield","retaliate","push","pull","pierce","loot","recover","refresh"],
};

export const GLYPH_KEYS = new Set(Object.values(GLYPH_GROUPS).flat());

/** Human label for a glyph, reusing the condition/element strings already translated. */
export function glyphLabel(key) {
  const paths = [`GHRPG.Glyphs.${key}`, `GHRPG.Elements.${key}`, `GHRPG.ConditionNames.${key}`];
  for (const p of paths) {
    const s = game.i18n?.localize(p);
    if (s && s !== p) return s;
  }
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/**
 * HTML for one glyph.
 * @param {string} key
 * @param {string|number} [amount] - optional trailing number, e.g. `[heal 2]`
 * @returns {string|null} null when the key is not a glyph, so callers leave the text alone
 */
export function glyphHTML(key, amount) {
  if (!GLYPH_KEYS.has(key)) return null;
  const label = glyphLabel(key);
  const img   = ICON_GLYPHS[key];
  const num   = (amount ?? "") === "" ? "" : ` <span class="ghrpg-glyph-num">${amount}</span>`;
  const inner = img
    ? `<img src="${img}" alt="${label}" />`
    : `<span class="ghrpg-glyph-text">${label}</span>`;
  return `<span class="ghrpg-glyph glyph-${key}${img ? "" : " glyph-no-art"}" `
       + `data-glyph="${key}" title="${label}">${inner}${num}</span>`;
}

const SHORTCODE = /\[([a-z]+)(?:\s+(\d+))?\]/gi;

function escapeHTML(text) {
  return String(text)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Replace shortcodes in a raw plain-text field and return safe HTML.
 * Unknown codes are left visible as typed, so a typo is obvious rather than silent.
 */
export function enrichGlyphText(text) {
  if (!text) return "";
  return escapeHTML(text).replace(SHORTCODE, (match, key, amount) =>
    glyphHTML(key.toLowerCase(), amount) ?? match);
}

/** Register the shortcode handler with Foundry's text enrichment pipeline. */
export function registerGlyphEnricher() {
  CONFIG.TextEditor.enrichers.push({
    pattern: SHORTCODE,
    enricher: (match) => {
      const html = glyphHTML(match[1].toLowerCase(), match[2]);
      if (!html) return null;              // not ours — leave the text as written
      const span = document.createElement("span");
      span.innerHTML = html;
      return span.firstElementChild;
    }
  });
}

/**
 * Compact "infuses / consumes" tags for one action slot, e.g. `{infuse:["fire"]}`.
 * Returns "" when the slot is empty, so callers can drop it in unconditionally.
 */
export function elementTagsHTML(slot) {
  if (!slot) return "";
  const part = (keys, labelKey, cls) => {
    if (!keys?.length) return "";
    const glyphs = keys.map(k => glyphHTML(k) ?? glyphLabel(k)).join("");
    return `<span class="element-tag ${cls}" title="${game.i18n.localize(labelKey)}">${glyphs}</span>`;
  };
  return part(slot.infuse,  "GHRPG.Glyph.Infuse",  "tag-infuse")
       + part(slot.consume, "GHRPG.Glyph.Consume", "tag-consume");
}

/**
 * Card effect list (`[{type, value}]`) as inline glyphs, e.g. a perk card that also
 * applies Wound and Pierce 2. Unknown types fall back to their label, never a blank.
 */
export function effectTagsHTML(effects) {
  if (!effects?.length) return "";
  const parts = effects.filter(e => e?.type).map(e => {
    const amount = (e.value ?? "") === "" || Number(e.value) === 0 ? undefined : e.value;
    return glyphHTML(e.type, amount) ?? `<span class="ghrpg-glyph glyph-no-art">`
         + `<span class="ghrpg-glyph-text">${glyphLabel(e.type)}</span></span>`;
  });
  return parts.length ? `<span class="card-effects">${parts.join(" ")}</span>` : "";
}
