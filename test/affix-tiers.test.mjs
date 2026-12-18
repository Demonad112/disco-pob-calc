// Unit tests for web/affix-tiers.mjs's combinatorics (fixture-level behaviour is covered by
// test/build-model.test.mjs, which exercises these through decodePobBuild on the ninja-default fixture).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupsFor, indexAffixes, sumCombinations, sumParts } from '../web/affix-tiers.mjs'

const table = {
  schema: 2,
  source: {},
  tagSets: [['default', 'ring']],
  weights: [[['ring', 'default'], [1, 0]]],
  bases: { 'Test Ring': ['Ring', 0] },
  mods: [
    { id: 'A1', s: 'item', t: 'P', lv: 1, g: 'A', w: 0, l: [{ p: '+# to Foo', r: [[5, 10]] }] },
    { id: 'B1', s: 'item', t: 'P', lv: 1, g: 'B', w: 0, l: [{ p: '+# to Foo', r: [[1, 4]] }] },
    { id: 'C1', s: 'item', t: 'S', lv: 1, g: 'C', w: 0, l: [{ p: '+# to Foo', r: [[20, 30]] }] },
  ],
  essences: {},
}

function ctxFor(table, baseName) {
  const idx = indexAffixes(table)
  const base = table.bases[baseName]
  const tags = new Set(table.tagSets[base[1]])
  const groups = new Map()
  for (const mod of table.mods) {
    const [keys, vals] = table.weights[mod.w]
    let w = 0
    for (let i = 0; i < keys.length; i++) {
      if (tags.has(keys[i])) {
        w = vals[i] ?? 0
        break
      }
    }
    if (w <= 0) continue
    if (!groups.has(mod.g)) groups.set(mod.g, [])
    groups.get(mod.g).push(mod)
  }
  return { idx, spawn: { src: 'item', groups } }
}

test('sumParts: only mods spawnable on this base, across every group sharing the template', () => {
  const ctx = ctxFor(table, 'Test Ring')
  const parts = sumParts(ctx, '+# to Foo')
  assert.deepEqual(
    parts.map((p) => p.mod.id).sort(),
    ['A1', 'B1', 'C1'],
  )
})

test('sumCombinations: only distinct-group combinations of 2-3 whose summed range contains the value', () => {
  const ctx = ctxFor(table, 'Test Ring')
  const parts = sumParts(ctx, '+# to Foo')
  // A1 (5-10) + B1 (1-4) can reach 9..14; 11 fits.
  const hit = sumCombinations(parts, 11)
  assert.equal(hit.length, 1)
  assert.deepEqual(
    hit[0].map((p) => p.mod.id).sort(),
    ['A1', 'B1'],
  )
  // Nothing sums to 1000.
  assert.equal(sumCombinations(parts, 1000).length, 0)
  // A combo never repeats a group: with only one mod per group here, picking all three is the only 3-part combo.
  const three = sumCombinations(parts, 35) // A1max10 + B1max4 + C1max30 = up to 44, min 26
  assert.ok(three.every((c) => new Set(c.map((p) => p.mod.g)).size === c.length))
})

// ---- item affix budget (annotateItem) ----
import { decodePobBuild } from '../web/decode.mjs'

const budgetTable = {
  schema: 3,
  source: {},
  tagSets: [['default', 'ring']],
  weights: [[['ring', 'default'], [1, 0]]],
  bases: { 'Test Ring': ['Ring', 0, 0] },
  mods: [
    ...['A', 'B', 'C', 'D'].map((g) => ({ id: `${g}1`, s: 'item', t: 'P', lv: 1, g, w: 0, l: [{ p: `+# to ${g}`, r: [[1, 10]] }] })),
    { id: 'S1', s: 'item', t: 'S', lv: 1, g: 'S', w: 0, l: [{ p: '+# to S', r: [[1, 10]] }] },
    { id: 'H1', s: 'item', t: 'P', lv: 1, g: 'H', w: 0, l: [{ p: '+# to HX', r: [[1, 10]] }, { p: '+# to HY', r: [[1, 10]] }] },
  ],
  essences: {},
}
const ring = (lines) =>
  `<PathOfBuilding2><Items activeItemSet="1"><Item id="1">Rarity: RARE\nN\nTest Ring\nItem Level: 80\nImplicits: 0\n${lines.join('\n')}\n</Item><ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items></PathOfBuilding2>`
const budgetWarnings = async (lines) => (await decodePobBuild(ring(lines), { affixTable: budgetTable, gemTable: null })).model.warnings.filter((w) => w.code === 'affix-budget-exceeded')

test('four exact prefixes on a rare exceed the 3-prefix budget', async () => {
  const w = await budgetWarnings(['+5 to A', '+5 to B', '+5 to C', '+5 to D'])
  assert.equal(w.length, 1)
  assert.match(w[0].message, /4 prefixes \/ 0 suffixes against a budget of 3\/3/)
})

test('three prefixes and a suffix stay within budget', async () => {
  assert.deepEqual(await budgetWarnings(['+5 to A', '+5 to B', '+5 to C', '+5 to S']), [])
})

test('a hybrid counts as one affix, not one per line', async () => {
  // HX + HY (one hybrid prefix) + A + B = 3 prefixes
  assert.deepEqual(await budgetWarnings(['+5 to HX', '+5 to HY', '+5 to A', '+5 to B']), [])
  const w = await budgetWarnings(['+5 to HX', '+5 to HY', '+5 to A', '+5 to B', '+5 to C'])
  assert.match(w[0].message, /4 prefixes/)
})

// ---- PoE2 1.0: Prospero's Coin source & RenamedBases_1_0 fallback ----
const poe2OneZeroTable = {
  schema: 3,
  source: {},
  tagSets: [['default'], ['armour', 'body_armour', 'default']],
  weights: [[['default'], [1]], [['body_armour', 'default'], [1, 0]]],
  bases: {
    "Prospero's Coin": ["Prospero's Coin", 0, 0],
    'Adorned Coat': ['Body Armour', 1, 0],
  },
  renamedBases: {
    'Armoured Vest': 'Adorned Coat',
  },
  mods: [
    { id: 'AssassinCoinLife1', s: 'coin', t: 'P', lv: 1, g: 'CoinLife', w: 0, l: [{ p: '+# to maximum Life', r: [[10, 20]] }] },
    { id: 'BodyLife1', s: 'item', t: 'P', lv: 1, g: 'IncreasedLife', w: 1, l: [{ p: '+# to maximum Life', r: [[50, 60]] }] },
  ],
  essences: {},
}

test("Prospero's Coin uses the coin affix source", async () => {
  const idx = indexAffixes(poe2OneZeroTable)
  const spawn = groupsFor(idx, "Prospero's Coin")
  assert.equal(spawn.src, 'coin')
  assert.ok(spawn.groups.has('CoinLife'))
  assert.ok(!spawn.groups.has('IncreasedLife'))

  const xml = `<PathOfBuilding2><Items activeItemSet="1"><Item id="1">Rarity: RARE\nFate Token\nProspero's Coin\nItem Level: 80\nImplicits: 0\n+15 to maximum Life\n</Item><ItemSet id="1"><Slot name="Charm 1" itemId="1"/></ItemSet></Items></PathOfBuilding2>`
  const { model } = await decodePobBuild(xml, { affixTable: poe2OneZeroTable, gemTable: null })
  const mod = model.items.byId['1'].mods[0]
  assert.equal(mod.lookup.status, 'exact')
  assert.equal(mod.lookup.modId, 'AssassinCoinLife1')
  assert.equal(mod.lookup.tier, 1)
})

test('renamedBases resolves pre-1.0 base names on both rare and magic items', () => {
  const idx = indexAffixes(poe2OneZeroTable)
  const rare = groupsFor(idx, 'Armoured Vest')
  assert.equal(rare?.baseName, 'Adorned Coat')
  assert.equal(rare?.type, 'Body Armour')
  const magic = groupsFor(idx, 'Healthy Armoured Vest of the Fox')
  assert.equal(magic?.baseName, 'Adorned Coat')
})
