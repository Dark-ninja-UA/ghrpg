/**
 * level-up-dialog.mjs
 * Advances a character one level and resolves the progression choices that come with it.
 *
 * The pool rule (see the class/ancestry sheet): choices carry over. At a given level the
 * player picks from everything the source has unlocked so far that they do not already
 * own — not just the entries introduced at that level. Class and ancestry keep separate
 * pools, because their level schedules differ and a class pick must not be spent on an
 * ancestry option. Skills and talents are separate too: a new power replaces nothing and is
 * always chosen among powers of its own type (see helpers/progression.mjs).
 *
 * Talents that name an upgrade are swapped for it once the character reaches its level.
 *
 * Levelling down is deliberately not handled here: nothing is ever taken away.
 */

import { resolveRef, resolveRefSync } from "../helpers/uuid.mjs";
import { poolKindOf, rowLevel } from "../helpers/progression.mjs";

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

export const MAX_LEVEL = 9;

export class LevelUpDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  constructor(actor, options = {}) {
    super(options);
    this.actor    = actor;
    this.fromLevel = Math.clamp(actor.system.level ?? 1, 1, MAX_LEVEL);
    this.toLevel   = this.fromLevel + 1;
    /** @type {Set<string>} refs the player has ticked */
    this.picked   = new Set();
    /** filled by _prepareContext so the apply step does not recompute */
    this.groups   = [];
    this.upgrades = [];
  }

  static DEFAULT_OPTIONS = {
    id:      "ghrpg-level-up",
    classes: ["ghrpg", "level-up-dialog"],
    position: { width: 520, height: "auto", top: 120, left: 220 },
    window: { title: "Level Up", resizable: true, minimizable: false },
    actions: {
      confirmLevelUp: LevelUpDialog._onConfirm,
      cancelLevelUp:  LevelUpDialog._onCancel,
    }
  };

  static PARTS = {
    dialog: { template: "systems/ghrpg/templates/apps/level-up.hbs", scrollable: [".level-up-body"] }
  };

  get title() {
    return `${game.i18n.localize("GHRPG.LevelUp.Title")}: ${this.fromLevel} → ${this.toLevel}`;
  }

  /**
   * Build one source's offers for this level step, one per kind of power.
   *
   * @param {Document} source   - the class or ancestry item
   * @param {string}   field    - "class" | "ancestry"
   * @returns {Promise<object[]>}
   */
  async _buildGroups(source, field) {
    if (!source) return [];
    const all    = [...(source.system.progression ?? [])].sort((a, b) => rowLevel(a) - rowLevel(b));
    const kindOf = poolKindOf(all);
    const groups = [];
    for (const kind of ["any", "skill", "talent"]) {
      const group = await this._buildGroup(source, field, kind, all.filter(r => kindOf(r) === kind));
      if (group) groups.push(group);
    }
    return groups;
  }

  async _buildGroup(source, field, kind, rows) {
    if (!rows.length) return null;

    // Unlocked so far = every row up to and including the new level.
    const unlocked = rows.filter(r => (r.level ?? 2) <= this.toLevel)
                         .flatMap(r => [...(r.skillUuids ?? []), ...(r.talentUuids ?? [])]);

    // Anything the character already has is out of the pool. Names are the same key
    // syncSourceItems dedupes on — embedded copies get fresh ids, so ids cannot be used.
    const owned = new Set(this.actor.items.map(i => i.name));
    const seen  = new Set();
    const pool  = [];
    for (const ref of unlocked) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      const doc = await resolveRef(ref);
      if (!doc) { pool.push({ ref, broken: true, name: game.i18n.format("GHRPG.Sheet.BrokenLink", { ref }) }); continue; }
      if (owned.has(doc.name)) continue;
      pool.push({ ref, broken: false, name: doc.name, img: doc.img, type: doc.type,
                  level: doc.system?.level ?? null });
    }

    // Rows landing exactly on the new level say how many picks this step grants.
    const stepRows = rows.filter(r => (r.level ?? 2) === this.toLevel);
    const grantAll = stepRows.some(r => (r.choose ?? 0) === 0 && (r.skillUuids?.length || r.talentUuids?.length));
    const asked    = stepRows.reduce((n, r) => n + (r.choose ?? 0), 0);
    // Broken references stay visible but cannot be ticked, so they must not count towards
    // the required picks — otherwise the confirm button could never become enabled.
    const pickable = pool.filter(e => !e.broken).length;
    const picks    = grantAll ? pickable : Math.min(asked, pickable);

    if (!stepRows.length && !picks) return null;   // this source offers nothing at this level

    return {
      field, kind, sourceUuid: source.uuid, sourceName: source.name,
      pool, picks, grantAll,
      shortfall: !grantAll && asked > pickable ? asked - pickable : 0,
    };
  }

  /** Owned talents whose upgraded version becomes due at the new level. */
  async _buildUpgrades() {
    const out = [];
    for (const talent of this.actor.items.filter(i => i.type === "talent" && i.system.upgradesTo)) {
      if ((Number(talent.system.upgradeLevel) || 5) > this.toLevel) continue;
      const target = await resolveRef(talent.system.upgradesTo);
      // Already has the better version next to the old one: leave both for the player to sort out
      if (!target || this.actor.items.some(i => i.id !== talent.id && i.name === target.name)) continue;
      out.push({ id: talent.id, from: talent.name, to: target.name, img: target.img, uuid: target.uuid });
    }
    return out;
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const system  = this.actor.system;

    const cls = resolveRefSync(system.class);
    const anc = resolveRefSync(system.ancestry);
    this.groups = (await Promise.all([
      this._buildGroups(cls, "class"),
      this._buildGroups(anc, "ancestry"),
    ])).flat();
    this.upgrades = await this._buildUpgrades();

    // Everything the template needs is precomputed — no `../` walks.
    const groups = this.groups.map((g, gi) => ({
      ...g,
      index: gi,
      kindLabel: g.kind === "any" ? "" : game.i18n.localize(`GHRPG.LevelUp.Kind.${g.kind}`),
      chosen: g.pool.filter(e => this.picked.has(e.ref)).length,
      entries: g.pool.map(e => ({
        ...e,
        groupIndex: gi,
        checked:  g.grantAll || this.picked.has(e.ref),
        locked:   g.grantAll || e.broken,
        typeLabel: e.type ? game.i18n.localize(`GHRPG.ItemTypes.${e.type}`) : "",
      })),
    }));

    const hpArr  = cls?.system?.hpByLevel;
    const newHp  = Array.isArray(hpArr) ? Number(hpArr[this.toLevel - 1]) : null;

    return {
      ...context,
      actor: this.actor,
      fromLevel: this.fromLevel,
      toLevel:   this.toLevel,
      groups,
      hasChoices: groups.some(g => !g.grantAll && g.picks > 0),
      upgrades: this.upgrades,
      nothingToPick: !groups.length && !this.upgrades.length,
      hpNow:  system.hp?.max ?? null,
      hpNew:  Number.isFinite(newHp) && newHp > 0 ? newHp : null,
      hpAuto: system.hpAuto !== false,
      ready:  this._isReady(),
    };
  }

  /** True when every group has exactly as many ticks as it asks for. */
  _isReady() {
    return this.groups.every(g =>
      g.grantAll || g.pool.filter(e => this.picked.has(e.ref)).length === g.picks);
  }

  _onRender(context, options) {
    super._onRender(context, options);
    this.element.querySelectorAll("[data-pick-ref]").forEach(cb => {
      cb.addEventListener("change", () => {
        const ref = cb.dataset.pickRef;
        if (cb.checked) this.picked.add(ref); else this.picked.delete(ref);
        this.render();
      });
    });
  }

  static async _onCancel(event, target) { this.close(); }

  static async _onConfirm(event, target) {
    if (!this._isReady()) return;

    const toCreate = [];
    for (const group of this.groups) {
      const take = group.grantAll
        ? group.pool.filter(e => !e.broken)
        : group.pool.filter(e => this.picked.has(e.ref) && !e.broken);
      for (const entry of take) {
        const doc = await resolveRef(entry.ref);
        if (!doc) continue;
        const data = doc.toObject();
        data.system.sourceId = group.sourceUuid;
        if (data.type === "skill" || data.type === "talent") data.system.sourceType = group.field;
        toCreate.push(data);
      }
    }

    const replaced = [];
    for (const up of this.upgrades) {
      const target = await resolveRef(up.uuid);
      const old    = this.actor.items.get(up.id);
      if (!target || !old) continue;
      const data = target.toObject();
      data.system.sourceId   = old.system.sourceId;
      data.system.sourceType = old.system.sourceType;
      toCreate.push(data);
      replaced.push(old.id);
    }

    if (toCreate.length) await this.actor.createEmbeddedDocuments("Item", toCreate);
    if (replaced.length) await this.actor.deleteEmbeddedDocuments("Item", replaced);
    await this.actor.update({ "system.level": this.toLevel });
    await this.actor.applyClassHp();

    ui.notifications.info(game.i18n.format("GHRPG.LevelUp.Done", {
      name: this.actor.name, level: this.toLevel, count: toCreate.length
    }));
    this.close();
  }

  /** Entry point used by the character sheet button. */
  static open(actor) {
    const level = actor.system.level ?? 1;
    if (level >= MAX_LEVEL) {
      ui.notifications.warn(game.i18n.format("GHRPG.LevelUp.AtMax", { max: MAX_LEVEL }));
      return null;
    }
    return new LevelUpDialog(actor).render(true);
  }
}
