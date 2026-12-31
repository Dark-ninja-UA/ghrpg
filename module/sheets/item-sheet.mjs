import { PerkEditorDialog } from "../apps/perk-editor.mjs";
import { resolveRefSync, sameRef } from "../helpers/uuid.mjs";
import { poolKindOf } from "../helpers/progression.mjs";
import { BACKGROUND_BONUS, DEFAULT_ACTION_TYPE, ELEMENT_KEYS } from "../helpers/rules.mjs";
import { GLYPH_GROUPS, glyphHTML, glyphLabel, enrichGlyphText } from "../helpers/glyphs.mjs";
/**
 * item-sheet.mjs — GHRPGItemSheet, Foundry v13
 */

const { HandlebarsApplicationMixin } = foundry.applications.api;

export class GHRPGItemSheet extends HandlebarsApplicationMixin(foundry.applications.sheets.ItemSheetV2) {

  static DEFAULT_OPTIONS = {
    classes: ["ghrpg", "sheet", "item"],
    position: { width: 520, height: 560 },
    window: { resizable: true },
    form:   { submitOnChange: true, closeOnSubmit: false },
    actions: {
      unlinkSkill:   GHRPGItemSheet._onUnlinkSkill,
      unlinkTalent:  GHRPGItemSheet._onUnlinkTalent,
      unlinkUpgrade: GHRPGItemSheet._onUnlinkUpgrade,
      addProgRow:    GHRPGItemSheet._onAddProgressionRow,
      removeProgRow: GHRPGItemSheet._onRemoveProgressionRow,
      unlinkProg:    GHRPGItemSheet._onUnlinkProgression,
      toggleElement: GHRPGItemSheet._onToggleElement,
      toggleAffinity: GHRPGItemSheet._onToggleAffinity,
    }
  };

  static PARTS = {
    sheet: { template: "systems/ghrpg/templates/items/item-sheet.hbs", scrollable: [".item-body"] }
  };

  get title() {
    const typeLabel = game.i18n.localize(`GHRPG.ItemTypes.${this.item.type}`) || this.item.type;
    return `${this.item.name} (${typeLabel})`;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const el = this.element;
    el.querySelectorAll("input, select, textarea").forEach(input => {
      input.addEventListener("change", () => this._saveField(input));
    });

    // Wire perk buttons manually (class items)
    if (this.item.type === "class") {
      el.querySelector("[data-action='addPerk']")?.addEventListener("click", () => {
        new PerkEditorDialog(this.item, null, -1).render(true);
      });
      el.querySelectorAll("[data-action='editPerk']").forEach(btn => {
        btn.addEventListener("click", () => {
          const idx  = Number(btn.dataset.perkIndex);
          const perk = this.item.system.perks?.[idx];
          if (perk) new PerkEditorDialog(this.item, perk, idx).render(true);
        });
      });
      el.querySelectorAll("[data-action='deletePerk']").forEach(btn => {
        btn.addEventListener("click", async () => {
          const idx   = Number(btn.dataset.perkIndex);
          const perks = foundry.utils.deepClone(this.item.system.perks ?? []);
          const perk  = perks[idx];
          if (!perk) return;
          const ok = await foundry.applications.api.DialogV2.confirm({
            window:  { title: "Delete Perk" },
            content: `<p>Delete "<strong>${foundry.utils.escapeHTML(perk.label ?? "")}</strong>"?</p>`,
          });
          if (!ok) return;
          perks.splice(idx, 1);
          await this.item.update({ "system.perks": perks });
        });
      });
    }

    // Drop zones: ancestry/class skill-talent linking + talent upgrade target
    if (["ancestry", "class", "talent"].includes(this.item.type)) {
      el.querySelectorAll("[data-drop-type]").forEach(zone => {
        zone.addEventListener("dragover", e => { e.preventDefault(); zone.classList.add("drag-over"); });
        // Only clear the highlight when the cursor truly leaves the zone — moving over a
        // child row inside a column-sized zone also fires dragleave.
        zone.addEventListener("dragleave", e => {
          if (!zone.contains(e.relatedTarget)) zone.classList.remove("drag-over");
        });
        zone.addEventListener("drop", e => {
          zone.classList.remove("drag-over");
          this._onDropLink(e, zone.dataset.dropType, zone.dataset.progRow);
        });
      });
    }

    // Shortcode palette. The button writes into whichever text field was last focused,
    // so it has to be tracked before the click steals focus.
    el.querySelectorAll("textarea, input[type='text']").forEach(field => {
      field.addEventListener("focus", () => { this._lastTextField = field; });
    });
    el.querySelectorAll("[data-glyph-insert]").forEach(btn => {
      btn.addEventListener("mousedown", e => e.preventDefault());   // keep the caret
      btn.addEventListener("click", () => {
        const field = this._lastTextField;
        if (!field) {
          ui.notifications.info(game.i18n.localize("GHRPG.Glyph.PickField"));
          return;
        }
        const code  = `[${btn.dataset.glyphInsert}]`;
        const start = field.selectionStart ?? field.value.length;
        const end   = field.selectionEnd   ?? field.value.length;
        field.value = field.value.slice(0, start) + code + field.value.slice(end);
        field.setSelectionRange(start + code.length, start + code.length);
        field.focus();
        field.dispatchEvent(new Event("change", { bubbles: true }));
      });
    });

    // Progression rows: level / choose write the whole array at once, because a
    // dotted path with an array index cannot be merged into the source safely.
    if (this.item.type === "ancestry" || this.item.type === "class") {
      el.querySelectorAll("[data-prog-field]").forEach(input => {
        input.addEventListener("change", async () => {
          await this.item.update({ "system.progression": this._readProgressionRows(el) });
        });
      });
    }

    // Class sheet: HP-by-level row saves as one array
    if (this.item.type === "class") {
      el.querySelectorAll("[data-hp-level]").forEach(input => {
        input.addEventListener("change", async () => {
          const values = [...el.querySelectorAll("[data-hp-level]")]
            .sort((a, b) => Number(a.dataset.hpLevel) - Number(b.dataset.hpLevel))
            .map(i => Math.max(0, Number(i.value) || 0));
          await this.item.update({ "system.hpByLevel": values });
        });
      });
    }
  }

  async _onDropLink(event, dropType, progRow) {
    let data;
    try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
    if (data.type !== "Item") return;

    const dropped = await fromUuid(data.uuid);
    if (!dropped) return;

    // Talent sheet: set the upgrade target (stored as UUID)
    if (dropType === "talent-upgrade") {
      if (dropped.type !== "talent") {
        ui.notifications.warn("Expected a talent item.");
        return;
      }
      if (dropped.uuid === this.item.uuid) {
        ui.notifications.warn("A talent cannot upgrade into itself.");
        return;
      }
      await this.item.update({ "system.upgradesTo": dropped.uuid });
      return;
    }

    // Progression row: the same skill/talent link, scoped to one level step
    if (dropType === "prog-skill" || dropType === "prog-talent") {
      const expected = dropType === "prog-skill" ? "skill" : "talent";
      if (dropped.type !== expected) {
        ui.notifications.warn(`Expected a ${expected} item.`);
        return;
      }
      const rows = foundry.utils.deepClone(this.item.system.progression ?? []);
      const row  = rows[Number(progRow)];
      if (!row) return;
      const key  = dropType === "prog-skill" ? "skillUuids" : "talentUuids";
      row[key] ??= [];
      if (row[key].some(ref => sameRef(ref, dropped.uuid))) {
        ui.notifications.info(`${dropped.name} is already linked.`);
        return;
      }
      row[key] = [...row[key], dropped.uuid];
      await this.item.update({ "system.progression": rows });
      return;
    }

    const expectedType = dropType; // "skill" or "talent"
    if (dropped.type !== expectedType) {
      ui.notifications.warn(`Expected a ${expectedType} item.`);
      return;
    }

    const field   = dropType === "skill" ? "system.skillIds" : "system.talentIds";
    const current = dropType === "skill"
      ? (this.item.system.skillIds ?? [])
      : (this.item.system.talentIds ?? []);

    // Compare by resolved reference so a pre-0.2.20 bare id is not linked twice
    if (current.some(ref => sameRef(ref, dropped.uuid))) {
      ui.notifications.info(`${dropped.name} is already linked.`);
      return;
    }

    await this.item.update({ [field]: [...current, dropped.uuid] });
  }

  static async _onUnlinkSkill(event, target) {
    const ref     = target.dataset.ref;
    const current = this.item.system.skillIds ?? [];
    await this.item.update({ "system.skillIds": current.filter(x => x !== ref) });
  }

  static async _onUnlinkTalent(event, target) {
    const ref     = target.dataset.ref;
    const current = this.item.system.talentIds ?? [];
    await this.item.update({ "system.talentIds": current.filter(x => x !== ref) });
  }

  /** Read every progression row currently on screen back into a plain array. */
  _readProgressionRows(el) {
    const stored = this.item.system.progression ?? [];
    // Scoped to the row container: drop zones and buttons inside a row carry
    // data-prog-row too, and matching those would duplicate every row on save.
    return [...el.querySelectorAll(".prog-row[data-prog-row]")]
      .map(row => {
        const idx  = Number(row.dataset.progRow);
        const prev = stored[idx] ?? {};
        const read = f => row.querySelector(`[data-prog-field="${f}"]`)?.value;
        return {
          level:       Math.clamp(Number(read("level"))  || 2, 2, 9),
          choose:      Math.max(0, Number(read("choose")) || 0),
          skillUuids:  prev.skillUuids  ?? [],
          talentUuids: prev.talentUuids ?? [],
        };
      })
      .sort((a, b) => a.level - b.level);
  }

  static async _onAddProgressionRow(event, target) {
    const rows = foundry.utils.deepClone(this.item.system.progression ?? []);
    // Default to the first level not already covered, so rows do not pile up on 2
    const used  = new Set(rows.map(r => r.level));
    const level = [2,3,4,5,6,7,8,9].find(l => !used.has(l)) ?? 9;
    rows.push({ level, choose: 0, skillUuids: [], talentUuids: [] });
    rows.sort((a, b) => a.level - b.level);
    await this.item.update({ "system.progression": rows });
  }

  static async _onRemoveProgressionRow(event, target) {
    const idx  = Number(target.dataset.progRow);
    const rows = foundry.utils.deepClone(this.item.system.progression ?? []);
    if (!rows[idx]) return;
    rows.splice(idx, 1);
    await this.item.update({ "system.progression": rows });
  }

  static async _onUnlinkProgression(event, target) {
    const idx  = Number(target.dataset.progRow);
    const ref  = target.dataset.ref;
    const key  = target.dataset.progKind === "skill" ? "skillUuids" : "talentUuids";
    const rows = foundry.utils.deepClone(this.item.system.progression ?? []);
    if (!rows[idx]) return;
    rows[idx][key] = (rows[idx][key] ?? []).filter(x => x !== ref);
    await this.item.update({ "system.progression": rows });
  }

  static async _onToggleElement(event, target) {
    const action  = target.dataset.actionSlot;   // "primary" | "secondary"
    const slot    = target.dataset.slot;         // "infuse"  | "consume"
    const element = target.dataset.element;
    if (!["primary","secondary"].includes(action)) return;
    if (!["infuse","consume"].includes(slot) || !element) return;
    const current = this.item.system.elements?.[action]?.[slot] ?? [];
    const next    = current.includes(element)
      ? current.filter(e => e !== element)
      : [...current, element];
    await this.item.update({ [`system.elements.${action}.${slot}`]: next });
  }

  static async _onToggleAffinity(event, target) {
    const element = target.dataset.element;
    const current = this.item.system.affinities ?? [];
    await this.item.update({ "system.affinities": current.includes(element)
      ? current.filter(e => e !== element) : [...current, element] });
  }

  static async _onUnlinkUpgrade(event, target) {
    await this.item.update({ "system.upgradesTo": "" });
  }

  async _saveField(input) {
    const name = input.name;
    if (!name) return;
    let value;
    if (input.type === "checkbox") value = input.checked;
    else if (input.type === "number") value = input.value === "" ? null : Number(input.value);
    else value = input.value;
    await this.item.update({ [name]: value, ...this._followDefaults(name, value) });
  }

  /**
   * Fields whose usual value depends on the one just changed. They follow along only while
   * they still hold the old default, so a hand-set value survives. The visible input is
   * changed too, because the form submits right after this and would write the old value back.
   */
  _followDefaults(name, value) {
    const sys = this.item.system;
    let field, before, after;
    if (this.item.type === "background" && name === "system.master") {
      field  = "bonus";
      before = BACKGROUND_BONUS[value ? "normal" : "master"];
      after  = BACKGROUND_BONUS[value ? "master" : "normal"];
    } else if (this.item.type === "equipment" && name === "system.slot") {
      field  = "actionType";
      before = DEFAULT_ACTION_TYPE[sys.slot];
      after  = DEFAULT_ACTION_TYPE[value];
    }
    if (!field || after === before || sys[field] !== before) return {};
    const input = this.element.querySelector(`[name="system.${field}"]`);
    if (input) input.value = after;
    return { [`system.${field}`]: after };
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const item    = this.item;
    const system  = item.system;

    // Resolve linked skill/talent references for ancestry and class sheets.
    // References may be UUIDs or (pre-0.2.20) bare world-item ids; a reference that no
    // longer resolves is shown as a broken row rather than silently dropped.
    const linkRow = (ref) => {
      const doc = resolveRefSync(ref);
      if (!doc) return { ref, broken: true, img: "icons/svg/hazard.svg",
                         name: game.i18n.format("GHRPG.Sheet.BrokenLink", { ref }) };
      const level = doc.system?.level ?? null;
      return { ref, broken: false, img: doc.img, name: doc.name, level,
               aboveFirst: (level ?? 1) > 1 };
    };
    let linkedSkills  = [];
    let linkedTalents = [];
    let progression   = null;
    if (item.type === "ancestry" || item.type === "class") {
      linkedSkills  = (system.skillIds  ?? []).map(linkRow);
      linkedTalents = (system.talentIds ?? []).map(linkRow);
      // Level-1 grants stay in the flat lists above; progression holds levels 2-9.
      // Everything the row template needs is precomputed here — no `../` walks in the
      // template, which is what made the perk-editor dropdown silently render empty.
      //
      // The choice pool carries over: at a given level the player picks from everything
      // introduced up to that level that nobody has taken yet, not just the new entries.
      // So a level-2 option left unchosen is still on the table at level 3.
      // Skills and talents carry over separately (see helpers/progression.mjs).
      const carry  = { skill: 0, talent: 0, any: 0 };
      const kindOf = poolKindOf(system.progression ?? []);
      progression = (system.progression ?? []).map((row, index) => {
        const kind     = kindOf(row);
        const carryIn  = carry[kind];
        const level    = row.level ?? 2;
        const choose   = row.choose ?? 0;
        const tag      = entry => ({ ...entry, progRow: index });
        const newCount = (row.skillUuids?.length ?? 0) + (row.talentUuids?.length ?? 0);
        const pool     = carryIn + newCount;
        const grants   = choose === 0 ? pool : Math.min(choose, pool);
        const carryOut = pool - grants;
        const overPool = choose > pool;
        const poolLabel = (kind === "any" ? "" : `${game.i18n.localize(`GHRPG.LevelUp.Kind.${kind}`)}: `)
          + game.i18n.format("GHRPG.Sheet.ProgressionPool", { pool, new: newCount, carryIn, grants, carryOut });
        const out = {
          index, level, choose,
          levelOptions: Array.fromRange(8, 2).map(l => ({ value: l, selected: l === level })),
          skills:  (row.skillUuids  ?? []).map(linkRow).map(tag),
          talents: (row.talentUuids ?? []).map(linkRow).map(tag),
          newCount, pool, grants, carryOut, overPool, poolLabel,
        };
        carry[kind] = carryOut;
        return out;
      });
    }

    // Resolve the upgrade-target talent (stored as UUID) for talent sheets
    let upgradeTarget = null;
    if (item.type === "talent" && system.upgradesTo) {
      try { upgradeTarget = fromUuidSync(system.upgradesTo); } catch { upgradeTarget = null; }
    }

    // Shortcode palette, grouped, with each button showing the glyph it inserts
    const glyphPalette = Object.entries(GLYPH_GROUPS).map(([group, keys]) => ({
      group,
      label: game.i18n.localize(`GHRPG.Glyph.Group.${group}`),
      keys:  keys.map(key => ({ key, label: glyphLabel(key), html: glyphHTML(key) })),
    }));

    // Element slots live per action, the same way lostOn/expendOn do: a power can infuse
    // on its attack and consume on its secondary, and the two must not be mixed up.
    const buildSlots = (action) => ["infuse","consume"].map(slot => {
      const active = system.elements?.[action]?.[slot] ?? [];
      return {
        slot, action,
        label: game.i18n.localize(`GHRPG.Glyph.${slot === "infuse" ? "Infuse" : "Consume"}`),
        options: ELEMENT_KEYS.map(key => ({
          key, slot, action, label: glyphLabel(key), html: glyphHTML(key),
          active: active.includes(key),
        })),
      };
    });
    const localized  = (prefix, keys) => Object.fromEntries(keys.map(k => [k, game.i18n.localize(`GHRPG.${prefix}.${k}`)]));
    const typeOptions = localized("Lasting.Type", ["none", "round", "persistent"]);
    const unitOptions = localized("Lasting.Unit", ["uses", "rounds"]);
    const actionBlock = (action, labelKey) => {
      const lasting = system.lasting?.[action] ?? {};
      return {
        action, label: game.i18n.localize(labelKey), slots: buildSlots(action),
        lasting: { type: lasting.type || "none", limit: lasting.limit ?? 0, unit: lasting.unit || "uses",
                   persistent: lasting.type === "persistent" },
        typeOptions, unitOptions,
      };
    };
    const elementActions = item.type === "skill"
      ? [actionBlock("primary", "GHRPG.Sheet.PrimaryAction"), actionBlock("secondary", "GHRPG.Sheet.SecondaryAction")]
      : null;
    const affinityChips = item.type === "class"
      ? ELEMENT_KEYS.map(key => ({ key, label: glyphLabel(key), html: glyphHTML(key), active: (system.affinities ?? []).includes(key) }))
      : null;

    // Live preview so the author sees what the shortcodes turn into
    const effectPreview = item.type === "equipment" && system.effect ? enrichGlyphText(system.effect) : "";
    const actionPreview = (item.type === "skill" || item.type === "talent")
      ? { primary:   enrichGlyphText(system.primaryAction   ?? ""),
          secondary: enrichGlyphText(system.secondaryAction ?? "") }
      : null;

    // HP-by-level rows for class sheets: [{level, value}]
    const hpByLevel = item.type === "class"
      ? Array.fromRange(9).map(i => ({ level: i + 1, value: system.hpByLevel?.[i] ?? 0 }))
      : null;

    // Attribute options for the attribute-test picker (skill & talent)
    const attrOptions = { "": "—" };
    for (const key of ["cunning","finesse","grit","intuition","logic","understanding"]) {
      attrOptions[key] = game.i18n.localize(`GHRPG.Attributes.${key}`);
    }
    const actionScopeLabel = k => game.i18n.localize(`GHRPG.ActionScope.${k}`);

    return {
      ...context,
      item, system,
      categoryOptions: { occupation:"Occupation", origin:"Origin", social:"Social" },
      slotOptions:     localized("Equip.Slot", ["head", "body", "hand", "feet", "small"]),
      actionTypeOptions: localized("Equip.Action", ["primary", "free", "passive"]),
      isHand:          system.slot === "hand",
      affinityChips,
      rarityOptions:   { common:"Common", uncommon:"Uncommon", rare:"Rare", masterwork:"Masterwork", legendary:"Legendary" },
      sourceOptions:   { class:"Class Skill", ancestry:"Ancestry Skill", other:"Other" },
      lostOnOptions:   { none: actionScopeLabel("none"), primary: actionScopeLabel("primary"),
                         secondary: actionScopeLabel("secondary"), both: actionScopeLabel("both") },
      expendOnOptions: { both: actionScopeLabel("both"), primary: actionScopeLabel("primary"),
                         secondary: actionScopeLabel("secondary"), none: actionScopeLabel("none") },
      attrOptions,
      upgradeTarget,
      hpByLevel,
      isOwned:         !!item.parent,
      isSkill:         item.type === "skill",
      isTalent:        item.type === "talent",
      isBackground:    item.type === "background",
      isEquipment:     item.type === "equipment",
      isAncestry:      item.type === "ancestry",
      isClass:         item.type === "class",
      linkedSkills,
      linkedTalents,
      progression,
      glyphPalette,
      elementActions,
      actionPreview,
      effectPreview,
      startingAttributes: item.type === "class" ? system.startingAttributes : null,
    };
  }
}
