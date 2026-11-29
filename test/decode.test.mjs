// Decoder edges: code -> XML error paths, xml-lite, and lookup sources that the reference build has no case for.
// Pure JS: no engine needed. Lookup cases use small made-up tables so each source is exercised on its own.
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { test } from 'node:test'
import { DecodeError, decodePobBuild, decodePobCode, treeVersionsOf } from '../web/decode.mjs'
import { parseXml, child, kids } from '../web/xml-lite.mjs'

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
const codeOf = (xml) => b64url(deflateSync(Buffer.from(xml)))

// ---- decodePobCode ----

test('decode rejects empty, non-base64, truncated and non-PoB2 input with DecodeError', async () => {
  for (const bad of ['', '   ', null, 42]) await assert.rejects(decodePobCode(bad), DecodeError)
  await assert.rejects(decodePobCode('not base64 !!'), /not valid base64/)
  const good = codeOf('<PathOfBuilding2><Build/></PathOfBuilding2>')
  await assert.rejects(decodePobCode(good.slice(0, 12)), /did not inflate/)
  await assert.rejects(decodePobCode(codeOf('<PathOfBuilding><Build/></PathOfBuilding>')), /not a Path of Building 2 build/)
  await assert.rejects(decodePobCode('<PathOfBuilding><Build/></PathOfBuilding>'), /XML is not a Path of Building 2 build/)
})

test('decode accepts url-safe base64 with wrapping, padding-free ends and surrounding ?', async () => {
  const xml = '<PathOfBuilding2><Build level="90"/></PathOfBuilding2>'
  const code = codeOf(xml)
  const wrapped = `?${code.slice(0, 10)}\n${code.slice(10, 20)}\r\n  ${code.slice(20)}?`
  assert.equal(await decodePobCode(wrapped), xml)
  assert.equal(await decodePobCode(`  ${xml}  `), xml) // XML passes straight through
})

test('decode caps the inflated size at 8 MB', async () => {
  const big = `<PathOfBuilding2><Notes>${'x'.repeat(9 << 20)}</Notes></PathOfBuilding2>`
  await assert.rejects(decodePobCode(codeOf(big)), /larger than 8 MB/)
})

test('treeVersionsOf lists each Spec tree version once', () => {
  const xml = '<Tree><Spec treeVersion="0_4"/><Spec title="x" treeVersion="0_5"/><Spec treeVersion="0_5"/></Tree>'
  assert.deepEqual(treeVersionsOf(xml), ['0_4', '0_5'])
})

// ---- xml-lite ----

test('xml-lite: entities, single quotes, comments, processing instructions, self-closing tags', () => {
  const root = parseXml(`<?xml version="1.0"?><!-- <Fake/> --><A x='1 &amp; 2' y="&lt;&#65;&#x42;&quot;"><B/><C>t &gt; u</C><!-- c --><B z=""/></A>`)
  assert.equal(root.tag, 'A')
  assert.deepEqual(root.attrs, { x: '1 & 2', y: '<AB"' })
  assert.equal(kids(root, 'B').length, 2)
  assert.equal(kids(root, 'B')[1].attrs.z, '')
  assert.equal(child(root, 'C').text, 't > u')
  assert.equal(child(root, 'Fake'), undefined)
  assert.equal(parseXml(''), null)
})

// ---- lookup sources ----

const table = {
  schema: 3,
  source: {},
  tagSets: [['default', 'ring']],
  weights: [
    [['ring', 'default'], [1, 0]],
    [['default'], [0]],
  ],
  bases: { 'Test Ring': ['Ring', 0, 0] },
  mods: [
    { id: 'Str1', s: 'item', t: 'S', lv: 1, g: 'Str', n: 'of the Brute', w: 0, l: [{ p: '+# to Strength', r: [[5, 10]] }] },
    { id: 'Dex1', s: 'item', t: 'S', lv: 1, g: 'Dex', n: 'of the Fox', w: 0, l: [{ p: '+# to Dexterity', r: [[5, 10]] }] },
    { id: 'Hyb1', s: 'item', t: 'P', lv: 1, g: 'HybA', n: 'Sturdy', w: 0, l: [{ p: '+# to Strength', r: [[5, 10]] }, { p: '+# to Dexterity', r: [[5, 10]] }] },
    { id: 'EssLife', s: 'item', t: 'P', lv: 1, g: 'EssLife', n: 'Essences', w: 1, l: [{ p: '+# to maximum Life', r: [[50, 60]] }] },
    { id: 'DesecLife', s: 'desecrated', t: 'P', lv: 1, g: 'DesecLife', n: "Ulaman's", w: 0, l: [{ p: '+# to maximum Mana', r: [[50, 60]] }] },
    { id: 'CorrRes', s: 'corruption', t: null, lv: 1, g: 'CorrRes', w: 1, l: [{ p: '+#% to Chaos Resistance', r: [[7, 13]] }] },
  ],
  essences: { E: { name: 'Essence of the Body', type: 'Life', tierLevel: 1, mods: { Ring: 'EssLife' } } },
}
const item = (lines, { rarity = 'RARE', name = 'N', base = 'Test Ring', flags = [] } = {}) =>
  `<PathOfBuilding2><Items activeItemSet="1"><Item id="1">Rarity: ${rarity}\n${rarity === 'MAGIC' ? '' : `${name}\n`}${base}\nItem Level: 80\nImplicits: 0\n${lines.join('\n')}\n${flags.join('\n')}</Item><ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items></PathOfBuilding2>`
const lookups = async (xml) => (await decodePobBuild(xml, { affixTable: table, gemTable: null })).model.items.byId[1].mods.map((m) => m.lookup)

test('essence lines resolve via the essence table (crafted and plain)', async () => {
  for (const line of ['{crafted}+55 to maximum Life', '+55 to maximum Life']) {
    const [l] = await lookups(item([line]))
    assert.equal(l.source, 'essence', line)
    assert.equal(l.modId, 'EssLife')
  }
})

test('desecrated lines resolve via ModVeiled mods', async () => {
  const [l] = await lookups(item(['{desecrated}+55 to maximum Mana']))
  assert.equal(l.source, 'desecrated')
  assert.equal(l.modId, 'DesecLife')
})

test('corruption mods only explain a line on a corrupted item', async () => {
  assert.equal((await lookups(item(['+9% to Chaos Resistance'])))[0].status, 'unmatched')
  const [l] = await lookups(item(['+9% to Chaos Resistance'], { flags: ['Corrupted'] }))
  assert.equal(l.source, 'corruption')
  assert.equal(l.modId, 'CorrRes')
})

test('an unknown base gives no-base on every affix line', async () => {
  const ls = await lookups(item(['+7 to Strength'], { base: 'Nonexistent Thing' }))
  assert.equal(ls[0].status, 'no-base')
  assert.match(ls[0].notes[0], /not in the base table/)
})

test('a hybrid whose lines are also valid alone is flagged hybrid-or-separate, not exact', async () => {
  const ls = await lookups(item(['+7 to Strength', '+7 to Dexterity']))
  assert.ok(ls.every((l) => l.status === 'ambiguous' && l.notes.includes('hybrid-or-separate')))
})

test('a magic item name narrows same-span hybrid candidates by affix name', async () => {
  const t2 = structuredClone(table)
  t2.mods.push({ id: 'Hyb2', s: 'item', t: 'P', lv: 1, g: 'HybB', n: 'Burly', w: 0, l: [{ p: '+# to Strength', r: [[5, 10]] }, { p: '+# to Dexterity', r: [[5, 10]] }] })
  const xml = item(['+7 to Strength', '+7 to Dexterity'], { rarity: 'MAGIC', base: 'Burly Test Ring' })
  const mods = (await decodePobBuild(xml, { affixTable: t2, gemTable: null })).model.items.byId[1].mods
  assert.ok(mods[0].lookup.notes.includes('narrowed by the affix name in the item name'))
  assert.equal(mods[0].lookup.candidates.length, 1)
  assert.equal(mods[0].lookup.candidates[0].modId, 'Hyb2')
})
