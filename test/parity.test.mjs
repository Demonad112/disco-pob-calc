// Parity: the wasm engine (dist/engine.mjs, the same build the site ships) against the PoB2 oracle computed by
// LuaJIT in upgraded-disco-companion (fixtures/oracle, provenance in fixtures/README.md).
//   node --test test/parity.test.mjs            snapshot + all skill groups
//   PARITY_GROUPS=0 node --test test/...        snapshot only (fast)
//   PARITY_SOURCE=dist node --test test/...     boot from dist/manifest.json + packs (what the site ships)
// Writes parity-diff.json (every mismatch, empty array when green) and parity-timings.json next to the repo root.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { decodePobCode, treeVersionsOf } from '../web/decode.mjs'
import { compareToOracle } from './compare.mjs'
import { bootDistEngine, bootNodeEngine, pinCommit, ROOT } from './node-engine.mjs'

const read = (p) => readFileSync(ROOT + p, 'utf8')
const oracle = JSON.parse(read('fixtures/oracle/ninja-default.oracle.json'))
const groupsOracle = JSON.parse(read('fixtures/oracle/ninja-default.groups.oracle.json'))
const withGroups = process.env.PARITY_GROUPS !== '0'
const fromDist = process.env.PARITY_SOURCE === 'dist'
const EXPECTED_TOTAL_DPS = 148582

test(`wasm engine reproduces PoB2 v${oracle.pobVersion} for the reference code (${fromDist ? 'dist packs' : 'repo files'})`, { timeout: 600_000 }, async (t) => {
  const timings = { source: fromDist ? 'dist' : 'repo' }
  let t0 = performance.now()
  const refXml = await decodePobCode(read('fixtures/oracle/ninja-default.code.txt').trim())
  const boot = fromDist ? await bootDistEngine({ trees: treeVersionsOf(refXml) }) : await bootNodeEngine()
  const { engine, stderr } = boot
  timings.bootMs = performance.now() - t0
  if (boot.timings) timings.unpackMs = boot.timings.unpackMs
  t0 = performance.now()
  let info
  try {
    info = engine.init({ pinCommit: fromDist ? boot.manifest.pinCommit : pinCommit() })
  } catch (e) {
    console.error(stderr.slice(-30).join('\n'))
    throw e
  }
  timings.initMs = performance.now() - t0
  assert.equal(info.pobVersion, oracle.pobVersion)
  assert.equal(info.pinCommit, oracle.pinCommit, 'vendor/pob2 must be pinned to the oracle commit')

  const xml = await decodePobCode(read('fixtures/oracle/ninja-default.code.txt'))
  t0 = performance.now()
  const first = engine.calc(xml, { groups: withGroups })
  timings.firstCalcMs = performance.now() - t0
  timings.firstCalc = first.timings
  assert.equal(first.error, undefined, first.error)

  const mismatches = compareToOracle(first, oracle, withGroups ? groupsOracle : null)
  writeFileSync(ROOT + 'parity-diff.json', JSON.stringify(mismatches, null, 2) + '\n')

  await t.test('TotalDPS matches the reference', () => {
    assert.equal(Math.round(first.snapshot.stats.TotalDPS), EXPECTED_TOTAL_DPS)
  })
  await t.test(`every stat matches the oracle (${Object.keys(oracle.stats).length} stats, ${Object.keys(oracle.export.PlayerStat).length} PlayerStats${withGroups ? `, ${groupsOracle.rows.length} group rows` : ''})`, () => {
    assert.deepEqual(mismatches, [])
  })

  // Warm path: the same build again in the same engine, as the site does for a second paste.
  t0 = performance.now()
  const again = engine.calc(xml)
  timings.warmCalcMs = performance.now() - t0
  timings.warmCalc = again.timings
  timings.wasmHeapBytes = engine.heapBytes()
  await t.test('a second calc in the same engine gives the same snapshot', () => {
    assert.deepEqual(compareToOracle(again, oracle, null), [])
  })

  // includeExport: false drops snapshot.export only; stats, fullDpsSkills and mainSkill stay identical.
  t0 = performance.now()
  const lean = engine.calc(xml, { includeExport: false })
  timings.noExportCalcMs = performance.now() - t0
  timings.noExportCalc = lean.timings
  await t.test('includeExport: false leaves export out and changes nothing else', () => {
    assert.equal(lean.error, undefined, lean.error)
    assert.equal(lean.snapshot.export, undefined)
    assert.deepEqual(lean.snapshot.stats, again.snapshot.stats)
    assert.deepEqual(lean.snapshot.fullDpsSkills, again.snapshot.fullDpsSkills)
    assert.deepEqual(lean.mainSkill, again.mainSkill)
    assert.equal(typeof again.mainSkill.showAverage, 'boolean')
    const cfg = engine.setConfig({ includeExport: false })
    assert.equal(cfg.error, undefined, cfg.error)
    assert.equal(cfg.snapshot.export, undefined)
    assert.ok(engine.setConfig({}).snapshot.export.PlayerStat, 'setConfig keeps export by default')
    assert.equal(engine.setFullDps([1], { includeExport: false }).snapshot.export, undefined)
  })

  // The owner's own fixture, when present: it must reproduce the same TotalDPS.
  const own = 'fixtures/Yykiuy.txt'
  if (existsSync(ROOT + own)) {
    const ownResult = engine.calc(await decodePobCode(read(own)))
    await t.test('fixtures/Yykiuy.txt calculates the reference TotalDPS', () => {
      assert.equal(ownResult.error, undefined, ownResult.error)
      assert.equal(Math.round(ownResult.snapshot.stats.TotalDPS), EXPECTED_TOTAL_DPS)
    })
  }

  await t.test('a non-PoB2 XML is rejected', () => {
    assert.match(engine.calc('<nope/>').error, /not a PoB2 export XML/)
  })

  await t.test('the PoE2 1.0 Shadow export matches the LuaJIT oracle', async () => {
    const currentXml = await decodePobCode(read('fixtures/oracle/pob2-1-0.code.txt'))
    const currentOracle = JSON.parse(read('fixtures/oracle/pob2-1-0.oracle.json'))
    const currentGroups = JSON.parse(read('fixtures/oracle/pob2-1-0.groups.oracle.json'))
    const current = engine.calc(currentXml, { groups: withGroups })
    assert.equal(current.error, undefined, current.error)
    assert.equal(current.snapshot.pinCommit, currentOracle.pinCommit)
    if (withGroups) assert.equal(current.groups?.rows.length, currentGroups.rows.length)
    assert.deepEqual(compareToOracle(current, currentOracle, withGroups ? currentGroups : null), [])
  })

  writeFileSync(ROOT + 'parity-timings.json', JSON.stringify(timings, null, 2) + '\n')
  console.log(JSON.stringify(timings))
})
