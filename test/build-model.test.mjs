// Build model (P0) against the reference fixture. Pure JS: no engine needed.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { decodePobBuild, decodePobCode } from '../web/decode.mjs'
import { parseItem } from '../web/build-model.mjs'
import { parseXml } from '../web/xml-lite.mjs'

const code = readFileSync(new URL('../fixtures/oracle/ninja-default.code.txt', import.meta.url), 'utf8')
const { xml, model } = await decodePobBuild(code)

test('raw XML output is unchanged', async () => {
  assert.equal(xml, await decodePobCode(code))
})

test('character', () => {
  assert.deepEqual(
    { ...model.character },
    { class: 'Monk', ascendancy: 'Martial Artist', level: 90, targetVersion: '0_1', treeVersion: '0_5', mainSocketGroup: 15 },
  )
})

test('resist caps: derived when over cap, assumed otherwise', () => {
  assert.deepEqual(model.resists.cold, { value: 80, overCap: 59, cap: 80, capSource: 'derived' })
  assert.deepEqual(model.resists.chaos, { value: 53, overCap: 0, cap: 75, capSource: 'assumed' })
})

test('items per slot', () => {
  const helm = model.items.slots.Helmet.item
  assert.equal(helm.rarity, 'RARE')
  assert.equal(helm.base, 'Runeforged Brigand Mask')
  assert.equal(helm.corrupted, true)
  assert.equal(helm.mods.filter((m) => m.implicit).length, 4)
  assert.equal(helm.mods.find((m) => m.text === '+81 to Evasion Rating').range, 0.5)
  assert.equal(helm.mods[0].kind, 'enchant')
  assert.equal(model.items.slots['Weapon 2'].item, null)
  assert.equal(model.items.slots.Belt.item.rarity, 'UNIQUE')
  assert.equal(model.items.slots['Flask 1'].item.rarity, 'MAGIC')
})

test('mod flags and tiers parse from line prefixes', () => {
  const [it] = parseXml('<I><Item id="1">Rarity: RARE\nA\nB\nImplicits: 0\n{crafted}{tier:2}{prefix}+10 to Life\n{fractured}+5 to X (3-7)\nCorrupted\n</Item></I>').children.map(parseItem)
  assert.equal(it.mods[0].crafted, true)
  assert.equal(it.mods[0].tier, 2)
  assert.equal(it.mods[0].affix, 'prefix')
  assert.equal(it.mods[1].fractured, true)
  assert.deepEqual([it.mods[1].rollMin, it.mods[1].rollMax], [3, 7])
  assert.equal(it.corrupted, true)
})

test('socket groups: active, supports, main', () => {
  const main = model.skills.groups.filter((g) => g.isMain)
  assert.equal(main.length, 1)
  assert.equal(main[0].active[0].name, 'Storm Wave')
  assert.equal(main[0].active[0].level, 19)
  assert.equal(main[0].active[0].quality, 20)
  assert.equal(main[0].supports.length, 5)
  assert.ok(main[0].supports.every((g) => g.enabled && g.support))
  assert.equal(model.skills.groups.length, 18)
})

test('config', () => {
  assert.deepEqual(model.config.boss, { isBoss: true, tier: 'Pinnacle', source: 'default' })
  assert.ok(model.config.conditions.includes('conditionEnemyIgnited'))
  assert.deepEqual(model.config.buffsAndCharges, ['useEnduranceCharges', 'useFrenzyCharges', 'usePowerCharges'])
  assert.equal(model.config.enemy.enemyLevel, 82)
})

// ---- affix tier lookup (web/affix-tiers.mjs + web/data/affixes.json) ----
const mod = (slot, text) => model.items.slots[slot].item.mods.find((m) => m.text === text)

test('affix data records the PoB2 pin it was built from', () => {
  assert.equal(model.affixData.pob2Version, '0.26.0')
  assert.equal(model.affixData.schema, 3)
})

test('exact match: tier, prefix/suffix, range, roll position, best tier at item level', () => {
  const life = mod('Helmet', '+123 to maximum Life')
  assert.equal(life.lookup.status, 'exact')
  assert.equal(life.tier, 3)
  assert.equal(life.affix, 'prefix')
  assert.equal(life.lookup.tierOf, 10)
  assert.equal(life.lookup.tierLabel, 'T3')
  const r = life.lookup.ranges[0]
  assert.ok(r.min <= 123 && 123 <= r.max)
  assert.deepEqual([life.rollMin, life.rollMax], [r.min, r.max])
  assert.ok(Math.abs(life.lookup.rollPosition - (123 - r.min) / (r.max - r.min)) < 1e-9)
  assert.ok(life.lookup.topTier.ranges[0].max > r.max)
  assert.equal(life.lookup.bestAvailable.tier, 1)
})

test('local vs global is settled by what the base can roll', () => {
  // flat evasion is a local mod on the helmet (hybrid with ES here) and global on rings
  const ev = mod('Helmet', '+81 to Evasion Rating')
  assert.equal(ev.lookup.hybrid.lines, 2)
  assert.match(ev.lookup.group, /^Local/)
  assert.equal(mod('Ring 1', 'Adds 19 to 25 Physical Damage to Attacks').lookup.group.startsWith('Local'), false)
})

test('hybrid lines share one mod and carry per-line ranges', () => {
  const a = mod('Boots', '+54 to Evasion Rating').lookup
  const b = mod('Boots', '+18 to maximum Energy Shield').lookup
  assert.equal(a.modId, b.modId)
  assert.deepEqual([a.hybrid.index, b.hybrid.index], [0, 1])
  assert.equal(a.tier, b.tier)
})

test('a sum of several same-template mods across distinct groups is reported combined, not guessed (F5)', () => {
  // This body armour's "139%" line is a genuine sum: several LocalEvasionAndEnergyShield-family mods (3 distinct
  // groups spawnable on a body armour) can add up to 139, and nothing in the export says which - so it's honestly
  // 'combined-ambiguous', not resolved to one tier and not dropped as 'unmatched'.
  const u = mod('Body Armour', '139% increased Evasion and Energy Shield').lookup
  assert.equal(u.status, 'combined-ambiguous')
  assert.equal(u.tier, null)
  assert.ok(u.combinations.length > 1)
  for (const combo of u.combinations) {
    assert.equal(new Set(combo.map((p) => p.affix)).size, 1) // every part of a combo is the same affix side
    const lo = combo.reduce((s, p) => s + p.ranges[0].min, 0)
    const hi = combo.reduce((s, p) => s + p.ranges[0].max, 0)
    assert.ok(139 >= lo && 139 <= hi)
  }
  // The gloves line "Attacks Gain 18% of Damage as Extra Cold Damage" matches ModItem.lua's HandWraps* family
  // exactly (weight 0 on every base: vendor/pob2 src/Data/ModItem.lua's HandWrapsAddedColdDamage1..8 all carry
  // weightVal {0}), so it's off-base with that family recorded as its source (F4).
  const o = mod('Gloves', 'Attacks Gain 18% of Damage as Extra Cold Damage')
  assert.equal(o.lookup.status, 'off-base')
  assert.equal(o.lookup.source, 'hand-wraps/abyss')
  assert.match(o.lookup.candidates[0].modId, /^HandWraps/)
  assert.equal(o.tier, null)
})

test('off-base fallback never proposes unique-only or corruption mods on a plain rare item', () => {
  // Every RARE item mod lookup's source is one that can legitimately appear on a non-unique, non-corrupted item.
  for (const it of Object.values(model.items.byId)) {
    if (it.rarity !== 'RARE') continue
    for (const m of it.mods) {
      if (!m.lookup) continue
      assert.notEqual(m.lookup.source, 'unique-only')
      if (!it.corrupted) assert.notEqual(m.lookup.source, 'corruption')
    }
  }
})

test('the amulet reads as 20% Defence catalyst quality the export dropped (inferred, flagged)', () => {
  // The Dusk Amulet has no Catalyst/CatalystQuality header, yet 52% increased maximum Energy Shield and 33% increased
  // Global Armour, Evasion and Energy Shield fit nothing unscaled. Carapace (Defence) catalyst at 20% places both,
  // and once applied to the whole item it also explains +85 to maximum Energy Shield without a tier above the
  // item's level (unscaled it needed IncreasedEnergyShield10, ilvl 80, on an ilvl 79 item).
  const inferred = { name: 'Carapace', descriptor: 'Defence', quality: 20, inferred: true }
  const flat = mod('Amulet', '+85 to maximum Energy Shield').lookup
  assert.equal(flat.status, 'exact')
  assert.equal(flat.modId, 'IncreasedEnergyShield9')
  assert.deepEqual(flat.catalyst, inferred)
  const pct = mod('Amulet', '52% increased maximum Energy Shield').lookup
  assert.equal(pct.status, 'exact')
  assert.equal(pct.modId, 'IncreasedEnergyShieldPercent6') // (39-44): floor(44 * 1.2) = 52
  assert.equal(pct.rollPosition, 1)
  assert.match(pct.notes.at(-1), /fits only with 20% Defence catalyst quality, which the export does not record \(inferred\)/)
  const def = mod('Amulet', '33% increased Global Armour, Evasion and Energy Shield').lookup
  assert.equal(def.source, 'essence') // EssenceGlobalDefences1 (20-30): floor(28 * 1.2) = 33; Amanamu's (15-25) tops out at 30
  assert.equal(def.modId, 'EssenceGlobalDefences1')
  assert.deepEqual(def.catalyst, inferred)
  // lines without a defence tag are untouched
  assert.equal(mod('Amulet', '28% increased Cast Speed').lookup.catalyst, undefined)
})

test('magic item names resolve their base', () => {
  const flask = model.items.slots['Flask 1'].item
  assert.ok(flask.mods.every((m) => m.lookup.status !== 'no-base'))
})

test('uniques, implicits and runes get no lookup', () => {
  assert.equal(model.items.slots.Belt.item.mods.every((m) => !m.lookup), true)
  assert.equal(model.items.slots.Helmet.item.mods.filter((m) => m.implicit).every((m) => !m.lookup), true)
})

test('ambiguous candidates are labelled, not resolved', async () => {
  // a made-up table: two overlapping tiers of one group both fit the rolled value
  const table = {
    schema: 1,
    source: {},
    tagSets: [['default', 'ring']],
    weights: [[['ring', 'default'], [1, 0]]],
    bases: { 'Test Ring': ['Ring', 0] },
    mods: [
      { id: 'Foo1', s: 'item', t: 'P', lv: 1, g: 'Foo', w: 0, l: [{ p: '+# to Foo', r: [[5, 10]] }] },
      { id: 'Foo2', s: 'item', t: 'P', lv: 20, g: 'Foo', w: 0, l: [{ p: '+# to Foo', r: [[8, 14]] }] },
    ],
  }
  const x = '<PathOfBuilding2><Items activeItemSet="1"><Item id="1">Rarity: RARE\nN\nTest Ring\nItem Level: 50\nImplicits: 0\n+9 to Foo\n</Item><ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items></PathOfBuilding2>'
  const { model: m } = await decodePobBuild(x, { affixTable: table })
  const l = m.items.slots['Ring 1'].item.mods[0]
  assert.equal(l.lookup.status, 'ambiguous')
  assert.equal(l.lookup.tierLabel, 'T1 or T2')
  assert.equal(l.tier, null)
  assert.equal(l.affix, 'prefix')
  // below the level of tier 1, only the low tier can match
  const { model: m2 } = await decodePobBuild(x.replace('Item Level: 50', 'Item Level: 10'), { affixTable: table })
  const l2 = m2.items.slots['Ring 1'].item.mods[0]
  assert.equal(l2.lookup.status, 'exact')
  assert.equal(l2.tier, 2) // sorted best-first: Foo2 is T1, Foo1 is T2
})

test('without the table the model still decodes', async () => {
  const { model: m } = await decodePobBuild(code, { affixTable: null })
  assert.equal(m.affixData, null)
  assert.equal(m.items.slots.Helmet.item.mods.some((x) => x.lookup), false)
})

test('text-provided tier and affix are kept', async () => {
  const x = '<PathOfBuilding2><Items activeItemSet="1"><Item id="1">Rarity: RARE\nN\nAmethyst Ring\nItem Level: 80\nImplicits: 0\n{tier:9}{suffix}+9 to Strength\n</Item><ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items></PathOfBuilding2>'
  const { model: m } = await decodePobBuild(x)
  const l = m.items.slots['Ring 1'].item.mods[0]
  assert.equal(l.tier, 9)
  assert.equal(l.affix, 'suffix')
  assert.equal(l.lookup.status === 'exact' || l.lookup.status === 'ambiguous', true)
})

// fixtures/Yykiuy.txt doesn't exist in this repo yet; guard so the suite still runs once it's added (every
// Group A item asks for a block like this one against it).
const yykiuyPath = new URL('../fixtures/Yykiuy.txt', import.meta.url)
test('decodes and annotates the Yykiuy fixture without throwing', { skip: !existsSync(yykiuyPath) }, async () => {
  const yCode = readFileSync(yykiuyPath, 'utf8')
  const { model: yModel } = await decodePobBuild(yCode)
  assert.ok(yModel.character.class)
  for (const it of Object.values(yModel.items.byId)) {
    for (const m of it.mods) if (m.lookup) assert.ok(m.lookup.status)
  }
  assert.ok(Array.isArray(yModel.warnings))
})

test('explicit enemyIsBoss None is read from the export', async () => {
  const x = xml.replace(/<Input name="enemyIsBoss"[^>]*\/>/, '').replace(/(<ConfigSet [^>]*>)/, '$1<Input name="enemyIsBoss" string="None"/>')
  const { model: m } = await decodePobBuild(x)
  assert.deepEqual(m.config.boss, { isBoss: false, tier: 'None', source: 'export' })
})

test('structural summary, tree and item lookup counts', () => {
  const s = model.summary
  assert.equal(s.mainSkill, 'Storm Wave')
  assert.equal(s.class, model.character.class)
  assert.equal(s.counts.groups, 18)
  assert.ok(s.counts.nodes > 50 && s.counts.nodes === model.tree.nodeIds.length)
  assert.equal(model.tree.jewelSockets.length, 3)
  assert.ok(model.config.setInputs.includes('usePowerCharges'))
  const rares = Object.values(model.items.byId).filter((i) => i.rarity === 'RARE')
  assert.ok(rares.length > 0 && rares.every((i) => i.mods.some((m) => m.lookup)))
  const c = s.itemLookups[model.items.slots.Amulet.item.id]
  assert.deepEqual(c, { exact: 4, aboveIlvl: 0, unmatched: 2, total: 6 })
})

test('quarterstaff essence lines resolve through the Warstaff essence key', () => {
  // Quarterstaves are `type = "Staff", subType = "Warstaff"` bases; Essence.lua keys their mods "Warstaff" (PoB's
  // ItemsTab uses `subType` for staves). The extractor records that key as the base tuple's 4th element.
  const l = mod('Weapon 1', '+3 to Level of all Attack Skills').lookup
  assert.equal(l.source, 'essence')
  assert.equal(l.status, 'off-base')
  assert.equal(l.modId, 'EssenceAttackSkillLevel2H1')
})

test('the legacy reference keeps rolls outside the current affix data unmatched', () => {
  const unmatched = Object.values(model.items.byId).flatMap((it) => it.mods.filter((m) => m.lookup?.status === 'unmatched').map((m) => m.text))
  assert.deepEqual(unmatched, [
    '13% increased Critical Hit Chance for Attacks',
    '7% increased Damage with Quarterstaves',
    '30% Chance to gain a Charge when you kill an enemy',
    '59% increased Charges',
    '28% increased Cast Speed',
    'Adds 78 to 107 Cold Damage',
    '+3.19% to Critical Hit Chance',
    'Adds 32 to 75 Physical Damage',
  ])
})

test('a recorded catalyst scales its mods (not inferred), and an unplaceable value says why', async () => {
  const ring = (headers, line) =>
    `<PathOfBuilding2><Items activeItemSet="1"><Item id="1">Rarity: RARE\nN\nGold Ring\nItem Level: 82\n${headers}Implicits: 0\n${line}\n</Item><ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items></PathOfBuilding2>`
  // A 20% Flesh catalyst puts this roll in IncreasedLife7 on PoB2 0.26.0.
  const life = (headers) => decodePobBuild(ring(headers, '+140 to maximum Life')).then((r) => r.model.items.slots['Ring 1'].item.mods[0].lookup)
  const recorded = await life('Catalyst: Flesh\nCatalystQuality: 20\n')
  assert.equal(recorded.modId, 'IncreasedLife7')
  assert.deepEqual(recorded.catalyst, { name: 'Flesh', descriptor: 'Life', quality: 20, inferred: false })
  assert.match(recorded.notes.at(-1), /value scaled by 20% Life catalyst quality/)
  const pobStyle = await life('Quality (Life Modifiers): +20%\n')
  assert.equal(pobStyle.modId, 'IncreasedLife7')
  assert.equal(pobStyle.catalyst.inferred, false)
  assert.equal((await life('')).catalyst.inferred, true)
  // beyond any catalyst: unmatched, with the nearest mod named
  const { model: m } = await decodePobBuild(ring('Catalyst: Flesh\nCatalystQuality: 20\n', '+2000 to maximum Life'))
  const l = m.items.slots['Ring 1'].item.mods[0].lookup
  assert.equal(l.status, 'unmatched')
  assert.ok(l.notes.some((n) => /closest by text: .* is above it/.test(n)))
})

test('the reference build stays within every item\'s affix budget', () => {
  assert.deepEqual(model.warnings.filter((w) => w.code === 'affix-budget-exceeded'), [])
})
