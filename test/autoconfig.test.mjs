// Auto-configuration (lua/autoconfig.lua): runs the native engine (build/native/pobcalc) and skips when it isn't built.
//   Off: the build exactly as exported. On: unset Config inputs the build can use are enabled; inputs the export
//   already sets are never touched; applied toggles are Tier 1 only (situational ones are only reported).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { sameValue } from './compare.mjs'
import { decodePobCode } from '../web/decode.mjs'

const ROOT = new URL('../', import.meta.url).pathname
const native = ROOT + 'build/native/pobcalc'
const engineReady = existsSync(native) && existsSync(ROOT + 'vendor/pob2/src')
const skip = !engineReady && 'native engine not built'
const dir = mkdtempSync(join(tmpdir(), 'pob-auto-'))
let n = 0

function calc(xml, flag) {
  const f = join(dir, `b${n++}.xml`)
  writeFileSync(f, xml)
  const args = ['lua/cli.lua', f, ...(flag ? [flag] : [])]
  const out = execFileSync(native, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
  const res = JSON.parse(out.trim().split('\n').pop())
  assert.equal(res.error, undefined, res.error)
  return res
}

const refXml = await decodePobCode(readFileSync(ROOT + 'fixtures/oracle/ninja-default.code.txt', 'utf8'))
// The same build exported with an empty Config tab (no <Input> elements): what an unconfigured import looks like.
const bareXml = refXml.replace(/<Input [^>]*\/>\s*/g, '')
assert.notEqual(bareXml, refXml)

// Tier 1 keys autoconfig may ever apply.
const TIER1 = new Set([
  'usePowerCharges', 'multiplierRage', 'multiplierCombo', 'conditionHaveEnergyShield', 'conditionCritRecently',
  'conditionNonCritRecently', 'conditionEnemyDazed', 'conditionEnemyShocked',
  'conditionEnemyOnProfaneGround', 'conditionEnemyArmourBroken', 'conditionEnemyCriticalWeakness',
  'useFrenzyCharges', 'useEnduranceCharges', 'conditionLeeching', 'conditionLeechingLife',
  'conditionLeechingMana', 'conditionLeechingEnergyShield',
  // Chance-based states, applied only at >= 90% modelled uptime; own actions while the main skill is used.
  'conditionEnemyChilled', 'conditionEnemyIgnited', 'conditionEnemyBleeding', 'conditionEnemyPoisoned',
  'conditionShockedEnemyRecently', 'conditionChilledEnemyRecently', 'conditionIgnitedEnemyRecently',
  'conditionFrozenEnemyRecently', 'conditionStunnedEnemyRecently',
  'conditionUsedSkillRecently', 'conditionAttackedRecently', 'conditionCastSpellRecently', 'conditionHitRecently',
])
// Never applied: Onslaught is situational (PoB grants it itself when a granting modifier's conditions hold) and an
// assumed Shock effect is either inert or above what the build applies.
const NEVER = ['buffOnslaught', 'conditionShockEffect']

// The bare build without "Overflowing Power" (+2 to Maximum Power Charges, node 65204): the Power Charge consumers
// stay (Critical Damage when consuming a Power Charge) and the maximum drops to the base 3 every character has. The
// only generator left is the socketed Profane Ritual ("the Corpse is consumed and you gain a Power Charge").
const baseMaxXml = bareXml.replace(/(<Spec [^>]*nodes=")([^"]*)"/, (_, pre, nodes) => {
  const kept = nodes.split(',').filter((id) => id !== '65204')
  assert.equal(kept.length, nodes.split(',').length - 1, 'fixture allocates node 65204')
  return `${pre}${kept.join(',')}"`
})
// ...and with Profane Ritual disabled too: a consumer with nothing that generates the charges.
const noGenXml = baseMaxXml.replace(/(<Gem [^>]*)enabled="true"([^>]*nameSpec="Profane Ritual")/, '$1enabled="false"$2')
assert.notEqual(noGenXml, baseMaxXml)

test('off by default: no autoConfig in the result and numbers unchanged', { skip, timeout: 300_000 }, () => {
  const r = calc(bareXml)
  assert.equal(r.autoConfig, null)
  assert.equal(Math.round(r.snapshot.stats.TotalDPS), 113587)
})

test('apply: raises DPS, applies Tier 1 keys only, reports baseline', { skip, timeout: 300_000 }, () => {
  const r = calc(bareXml, '--auto-config')
  const a = r.autoConfig
  assert.equal(a.error, undefined)
  assert.equal(Math.round(a.baselineDPS), 113587)
  assert.ok(a.configuredDPS > a.baselineDPS * 2, `configured ${a.configuredDPS}`)
  assert.equal(r.snapshot.stats.TotalDPS, a.configuredDPS)
  assert.ok(a.applied.length > 0)
  for (const x of a.applied) {
    assert.ok(TIER1.has(x.key), `${x.key} is not a Tier 1 key`)
    assert.equal(x.tier, 1)
    assert.ok(x.source)
  }
  assert.ok(a.applied.some((x) => x.key === 'usePowerCharges'))
  assert.match(a.applied.find((x) => x.key === 'usePowerCharges').source, /Maximum Power Charges 5 \(base 3\)/)
  for (const k of NEVER) assert.ok(!a.applied.some((x) => x.key === k), `${k} is never applied`)
  // Situational toggles are reported but not applied, and carry no measured delta without 'suggest'.
  assert.ok(a.suggested.length > 0)
  for (const s of a.suggested) {
    assert.equal(s.tier, 2)
    assert.equal(s.dpsDelta, undefined)
    assert.ok(!a.applied.some((x) => x.key === s.key))
  }
})

test('suggest: each reported toggle carries a non-zero measured delta and the build stays at Tier 1', { skip, timeout: 600_000 }, () => {
  const applied = calc(bareXml, '--auto-config')
  const r = calc(bareXml, '--auto-config=suggest')
  assert.equal(r.snapshot.stats.TotalDPS, applied.snapshot.stats.TotalDPS)
  assert.ok(r.autoConfig.suggested.length > 0)
  for (const s of r.autoConfig.suggested) assert.ok(s.dpsDelta !== 0 || s.ehpDelta !== 0, s.key)
})

test('never overrides inputs the export already sets', { skip, timeout: 300_000 }, () => {
  // The reference export sets usePowerCharges/conditionCritRecently/conditionEnemyDazed explicitly.
  const r = calc(refXml, '--auto-config')
  const keys = r.autoConfig.applied.map((x) => x.key)
  for (const k of ['usePowerCharges', 'conditionCritRecently', 'conditionEnemyDazed']) assert.ok(!keys.includes(k), k)
  // Explicitly turning a toggle off in the export is respected too.
  const off = refXml.replace(/<Input boolean="true" name="usePowerCharges"\/>/, '<Input boolean="false" name="usePowerCharges"/>')
  const r2 = calc(off, '--auto-config')
  assert.ok(!r2.autoConfig.applied.some((x) => x.key === 'usePowerCharges'))
})

test('idempotent: a build already configured by autoconfig changes nothing', { skip, timeout: 300_000 }, () => {
  const first = calc(bareXml, '--auto-config')
  const inputs = first.autoConfig.applied
    .map((x) => `<Input ${typeof x.value === 'boolean' ? `boolean="${x.value}"` : `number="${x.value}"`} name="${x.key}"/>`)
    .join('')
  const configured = bareXml.replace(/(<ConfigSet [^>]*>)/, `$1${inputs}`)
  assert.notEqual(configured, bareXml)
  const second = calc(configured, '--auto-config')
  assert.equal(second.autoConfig.applied.length, 0)
  assert.equal(second.snapshot.stats.TotalDPS, first.snapshot.stats.TotalDPS)
})

test('overrides win over auto-config; catalog reports state and measured effect', { skip, timeout: 600_000 }, () => {
  const f = join(dir, `b${n++}.xml`)
  writeFileSync(f, bareXml)
  const out = execFileSync(native, ['lua/cli.lua', f, '--auto-config=suggest', '--set=usePowerCharges=false', '--set=enemyIsBoss=Boss'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
  const a = JSON.parse(out.trim().split('\n').pop()).autoConfig
  assert.ok(!a.applied.some((x) => x.key === 'usePowerCharges'), 'a manual off must not be re-applied')
  const byKey = Object.fromEntries(a.catalog.map((e) => [e.key, e]))
  assert.equal(byKey.usePowerCharges.state, 'manual')
  assert.equal(byKey.usePowerCharges.value, false)
  assert.ok(byKey.usePowerCharges.effect.TotalDPS.pct > 0, 'turning power charges on adds damage')
  const boss = byKey.enemyIsBoss
  assert.equal(boss.value, 'Boss')
  const uber = boss.options.find((o) => o.val === 'Uber')
  assert.ok(uber.vsSelected.TotalDPS.pct < 0, 'uber pinnacle is worse than a standard boss')
})

// setConfig / measure keep the build loaded: lines are calc, then setConfig (--then), then measure.
function lines(xml, args) {
  const f = join(dir, `b${n++}.xml`)
  writeFileSync(f, xml)
  const out = execFileSync(native, ['lua/cli.lua', f, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
  return out.trim().split('\n').slice(1).map((l) => JSON.parse(l))
}

test('setConfig on the loaded build equals a fresh calc with the same overrides', { skip, timeout: 600_000 }, () => {
  const [, re] = lines(bareXml, ['--auto-config', '--then=enemyIsBoss=Boss'])
  const [fresh] = lines(bareXml, ['--auto-config', '--set=enemyIsBoss=Boss'])
  assert.equal(re.error, undefined)
  assert.equal(re.snapshot.stats.TotalDPS, fresh.snapshot.stats.TotalDPS)
  assert.equal(re.snapshot.stats.TotalEHP, fresh.snapshot.stats.TotalEHP)
  assert.deepEqual(re.autoConfig.applied.map((x) => x.key), fresh.autoConfig.applied.map((x) => x.key))
})

test('setConfig starts again from the export: an earlier override does not leak', { skip, timeout: 600_000 }, () => {
  const [first, re] = lines(bareXml, ['--auto-config', '--then=enemyIsBoss=Boss'])
  const [, back] = lines(bareXml, ['--auto-config', '--then=enemyIsBoss=Pinnacle'])
  assert.notEqual(re.snapshot.stats.TotalDPS, first.snapshot.stats.TotalDPS)
  assert.equal(back.snapshot.stats.TotalDPS, first.snapshot.stats.TotalDPS)
})

test('catalog lists every option, measures enemyIsBoss first, and measure() fills in the rest on request', { skip, timeout: 600_000 }, () => {
  const [a, , m] = lines(bareXml, ['--auto-config=suggest', '--then=enemyIsBoss=Boss', '--measure=enemyLevel:60,80', '--measure=conditionBeenHitRecently'])
  const cat = Object.fromEntries(a.autoConfig.catalog.map((e) => [e.key, e]))
  assert.ok(a.autoConfig.catalog.length > 100, 'unmeasured options are listed, not dropped')
  assert.equal(cat.enemyIsBoss.measured, true)
  assert.ok(a.autoConfig.unmeasured > 0)
  assert.ok(Object.values(cat).some((e) => e.section === 'Quest Rewards' && e.type === 'list' && e.options.length > 0), 'list options present even when not measured')
  const lvl = m.measured.find((e) => e.key === 'enemyLevel')
  assert.deepEqual(lvl.trials.map((t) => t.value), [60, 80])
  assert.ok(lvl.trials[0].vs.TotalEHP.pct > 0, 'a much lower enemy level helps')
  assert.ok(Object.keys(lvl.trials[1].vs).length > 0, 'every tried value is measured')
  assert.ok(m.measured.some((e) => e.key === 'conditionBeenHitRecently' && e.measured))
})

test('charges: base maximum plus a skill that generates them is applied, with the skill as the reason', { skip, timeout: 300_000 }, () => {
  const r = calc(baseMaxXml, '--auto-config')
  assert.equal(r.snapshot.stats.PowerChargesMax, 3)
  const x = r.autoConfig.applied.find((e) => e.key === 'usePowerCharges')
  assert.ok(x, 'applied')
  assert.match(x.source, /Profane Ritual/)
})

test('charges: a consumer without a generator is only suggested', { skip, timeout: 300_000 }, () => {
  const r = calc(noGenXml, '--auto-config')
  const a = r.autoConfig
  assert.equal(r.snapshot.stats.PowerChargesMax, 3)
  assert.ok(!a.applied.some((x) => x.key === 'usePowerCharges'), 'no generator: not applied')
  const s = a.suggested.find((x) => x.key === 'usePowerCharges')
  assert.ok(s, 'reported as situational')
  assert.match(s.source, /nothing found that generates them/)
})

// An extra mod line on the Mageblood belt (as scripts/make-corpus.mjs beltLine does).
const beltLine = (xml, text) => {
  const out = xml.replace(/(All Mage&apos;s Legacies have 32% increased effect per duplicate Mage&apos;s Legacy you have\n)/, `$1${text}\n`)
  assert.notEqual(out, xml, `belt line ${text}`)
  return out
}

test('leave-one-out keeps an applied input that moves TotalEHP even when DPS does not move', { skip, timeout: 300_000 }, () => {
  // "while you have Energy Shield" is inert on the bare build; flat Armour behind it moves EHP and nothing offensive.
  const xml = beltLine(bareXml, '+3000 to Armour while you have Energy Shield')
  const a = calc(xml, '--auto-config').autoConfig
  const es = a.applied.find((x) => x.key === 'conditionHaveEnergyShield')
  assert.ok(es, `kept: applied ${a.applied.map((x) => x.key)}, inert ${(a.inert ?? []).map((x) => x.key)}`)
  assert.equal(es.judge, 'TotalEHP')
  assert.ok(es.contribution.TotalEHP > 0, `TotalEHP contribution ${JSON.stringify(es.contribution)}`)
  assert.equal(es.contribution.TotalDPS, undefined, 'no DPS contribution')
  assert.equal(es.contribution.FullDPS, undefined, 'no Full DPS contribution')
  // Without the defensive line the same input is dropped as inert (the control).
  const ctl = calc(bareXml, '--auto-config').autoConfig
  assert.ok((ctl.inert ?? []).some((x) => x.key === 'conditionHaveEnergyShield'))
})

test('defensive: being hit is suggested on its EHP delta; Low Life / Low ES / Stunned without a mechanic never are', { skip, timeout: 600_000 }, () => {
  let xml = beltLine(bareXml, "50% increased Armour if you've been Hit Recently")
  xml = beltLine(xml, '+15% to all Elemental Resistances while on Low Life')
  xml = beltLine(xml, '30% increased Evasion Rating while on Low Energy Shield')
  xml = beltLine(xml, "+15% to all Elemental Resistances if you've been Stunned Recently")
  const a = calc(xml, '--auto-config=suggest').autoConfig
  const hit = a.suggested.find((x) => x.key === 'conditionBeenHitRecently')
  assert.ok(hit, 'being hit recently is suggested')
  assert.equal(hit.judge, 'TotalEHP')
  assert.ok(hit.ehpDeltaPct > 0, `ehpDeltaPct ${hit.ehpDeltaPct}`)
  assert.equal(typeof hit.dpsDeltaPct, 'number', 'dpsDeltaPct reported alongside')
  assert.ok(!a.applied.some((x) => x.key === 'conditionBeenHitRecently'), 'never Tier 1')
  for (const k of ['conditionLowLife', 'conditionLowEnergyShield', 'conditionStunnedRecently']) {
    assert.ok(!a.applied.some((x) => x.key === k), `${k} applied`)
    assert.ok(!a.suggested.some((x) => x.key === k), `${k} suggested without a reservation or mechanic`)
  }
  // Catalog: function tooltips (conditionLowLife / conditionFullLife) are called, never shown as a function reference.
  for (const e of a.catalog) if (e.tooltip !== undefined) assert.doesNotMatch(e.tooltip, /^function: 0x/, e.key)
  const low = a.catalog.find((e) => e.key === 'conditionLowLife')
  assert.ok(low, 'conditionLowLife is in the catalog (a modifier uses it)')
  assert.match(low.tooltip, /Low Life/)
})

test('reference rules and suggestions carry a why; applied/suggested entries come from the matching rule', { skip }, () => {
  const r = calc(bareXml, '--auto-config=suggest')
  const a = r.autoConfig
  for (const x of [...a.applied, ...a.suggested]) assert.equal(typeof x.why, 'string', x.key)
  for (const x of a.applied) assert.ok(TIER1.has(x.key), `${x.key} is not a Tier 1 key`)
  // A Tier 2 reference rule (Herald of Thunder / Frozen Locus / Mantra) is never applied.
  for (const k of ['conditionKilledShockedLast3Seconds', 'conditionFrozenEnemyRecently', 'conditionChilledEnemyRecently']) {
    assert.ok(!a.applied.some((x) => x.key === k), `${k} must not be applied`)
  }
})

test('full DPS: "all" counts every enabled group, "export" keeps the exported (zero) Full DPS', { skip }, () => {
  const f = join(dir, 'full.xml')
  writeFileSync(f, refXml)
  const run = (flag) => JSON.parse(execFileSync(native, ['lua/cli.lua', f, flag], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop())
  const all = run('--full-dps=all')
  assert.equal(all.fullDps.mode, 'all')
  assert.ok(all.snapshot.stats.FullDPS > all.snapshot.stats.TotalDPS)
  assert.ok(all.fullDps.skills.some((s) => s.name === 'Storm Wave'))
  assert.equal(run('--full-dps=export').snapshot.stats.FullDPS ?? 0, 0)
})

test('setFullDps: only the main group (Storm Wave, #15) is about TotalDPS; every group is more; indexes out of range are ignored', { skip }, () => {
  const f = join(dir, 'setfull.xml')
  writeFileSync(f, refXml)
  const run = (list) => JSON.parse(execFileSync(native, ['lua/cli.lua', f, `--set-full-dps=${list}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop())
  const one = run('15')
  assert.equal(one.error, undefined)
  assert.equal(one.fullDps.mode, 'custom')
  assert.equal(one.fullDps.included, 1)
  assert.equal(one.fullDps.exportedTotal, 0, 'the export has no skill in Full DPS')
  assert.ok(one.fullDps.skills.some((s) => s.name === 'Storm Wave'))
  const dps = one.snapshot.stats.TotalDPS
  // Storm Wave's own DPS plus its Ignite line: within a few percent of TotalDPS, not a multiple of it.
  assert.ok(one.fullDps.total >= dps * 0.99 && one.fullDps.total < dps * 1.1, `full ${one.fullDps.total} vs total ${dps}`)
  const all = run('1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,99')
  assert.ok(all.fullDps.included > 1)
  assert.ok(all.fullDps.total > all.snapshot.stats.TotalDPS)
  assert.equal(all.snapshot.stats.TotalDPS, dps, 'the main skill and Config are untouched')
})

// ---- Reference rules on synthetic fixtures: ninja-default without Config, with its own Profane Ritual and Herald of
// Thunder gems disabled (so the build has no reference skill), then the skill added back as a new socket group.
const gemOff = (x, name) => x.replace(new RegExp(`(<Gem [^>]*)enabled="true"([^>]*nameSpec="${name}")`), '$1enabled="false"$2')
const groupOf = (name) => new RegExp(`<Skill [^>]*>(?:(?!</Skill>)[\\s\\S])*nameSpec="${name}"[\\s\\S]*?</Skill>`).exec(bareXml)[0]
const addGroup = (x, g) => x.replace('</SkillSet>', `${g}\n</SkillSet>`)
const noRefXml = gemOff(gemOff(bareXml, 'Profane Ritual'), 'Herald of Thunder')
// Not the main skill: keep the main skill as it is in the export.
const asExtra = (g) => g.replace(/mainActiveSkill="\d+"/, 'mainActiveSkill="nil"').replace(/mainActiveSkillCalcs="\d+"/, 'mainActiveSkillCalcs="nil"')
const profaneXml = addGroup(noRefXml, asExtra(groupOf('Profane Ritual')))
const heraldXml = addGroup(noRefXml, asExtra(groupOf('Herald of Thunder')))
// A mod line on an equipped Rare (Ghoul Desire, Implicits: 0): the reference rules scan item lines, not parsed mods.
const withLine = (x, line) => {
  const out = x.replace(/(<Item id="2">[\s\S]*?Implicits: 0\n)/, `$1${line}\n`)
  assert.notEqual(out, x, 'fixture item 2 has Implicits: 0')
  return out
}
const withInputs = (x, inputs) => x.replace(/(<ConfigSet [^>]*>)/, `$1${inputs}`)
const where = (a, key) => (a.applied.some((x) => x.key === key) ? 'applied' : a.inert?.some((x) => x.key === key) ? 'inert' : a.suggested.some((x) => x.key === key) ? 'suggested' : 'none')
const count = (a, key) => [...a.applied, ...(a.inert ?? []), ...a.suggested].filter((x) => x.key === key).length

// Tier 1 reference rule: applied when its leave-one-out contribution is non-zero (its sign must then be positive here),
// otherwise reported in `inert`; never in both, never suggested as well.
function assertTier1(a, key, why) {
  assert.equal(count(a, key), 1, `${key} reported once`)
  const w = where(a, key)
  assert.ok(w === 'applied' || w === 'inert', `${key} is ${w}`)
  if (w === 'applied') {
    const x = a.applied.find((e) => e.key === key)
    const moved = Object.values(x.contribution ?? {})
    assert.ok(moved.length > 0, `${key} applied without a measured contribution`)
    assert.ok(moved.every((v) => v > 0), `${key} contribution ${JSON.stringify(x.contribution)}`)
    assert.match(x.why, why)
  }
  return w
}

test('Profane Ritual: Profane Ground is applied (Tier 1) with a positive contribution only when the group is there', { skip, timeout: 600_000 }, () => {
  const a = calc(profaneXml, '--auto-config').autoConfig
  assert.equal(assertTier1(a, 'conditionEnemyOnProfaneGround', /Profane Ritual/), 'applied', 'this build has a consumer: +% DPS')
  // Without the skill the toggle is only a generic consumer: never applied.
  const none = calc(noRefXml, '--auto-config').autoConfig
  assert.ok(!none.applied.some((x) => x.key === 'conditionEnemyOnProfaneGround'))
})

test('Herald of Thunder: Killed Shocked is suggested once with the Herald reason, never applied', { skip, timeout: 600_000 }, () => {
  const a = calc(heraldXml, '--auto-config').autoConfig
  assert.equal(count(a, 'conditionKilledShockedLast3Seconds'), 1, 'one entry per key (reference and generic rule are merged)')
  const s = a.suggested.find((x) => x.key === 'conditionKilledShockedLast3Seconds')
  assert.ok(s, `conditionKilledShockedLast3Seconds is ${where(a, 'conditionKilledShockedLast3Seconds')}`)
  assert.equal(s.tier, 2)
  assert.match(s.why, /Herald of Thunder/)
  assert.ok(!a.applied.some((x) => x.key === 'conditionKilledShockedLast3Seconds'))
})

test('Armour Break and Critical Weakness: a source line makes them Tier 1 (applied, or inert when measured as nothing)', { skip, timeout: 600_000 }, () => {
  const lines = withLine(withLine(noRefXml, 'Break Armour equal to 20% of Physical Damage dealt'), 'Hits Inflict Critical Weakness for 4 seconds')
  const a = calc(lines, '--auto-config').autoConfig
  assert.equal(assertTier1(a, 'conditionEnemyArmourBroken', /Armour Break/), 'applied')
  assert.equal(assertTier1(a, 'conditionEnemyCriticalWeakness', /Critical Weakness/), 'applied')
  // No source line: only a generic "a modifier depends on it" suggestion.
  const none = calc(noRefXml, '--auto-config').autoConfig
  for (const k of ['conditionEnemyArmourBroken', 'conditionEnemyCriticalWeakness']) assert.ok(!none.applied.some((x) => x.key === k), `${k} applied without a source`)
})

test('an input the export sets explicitly is never touched, whatever rule would fire', { skip, timeout: 600_000 }, () => {
  const keys = ['conditionEnemyOnProfaneGround', 'conditionEnemyArmourBroken', 'conditionEnemyCriticalWeakness']
  const x = withInputs(withLine(withLine(profaneXml, 'Break Armour equal to 20% of Physical Damage dealt'), 'Hits Inflict Critical Weakness for 4 seconds'),
    keys.map((k, i) => `<Input boolean="${i === 0}" name="${k}"/>`).join(''))
  const r = calc(x, '--auto-config')
  for (const k of keys) assert.equal(count(r.autoConfig, k), 0, `${k} must not be applied, inert or suggested`)
  assert.ok(r.autoConfig.applied.length > 0, 'other rules still run')
})

test('Combo: a Combo consumer outside the main skill is suggested, not inert; with Full DPS measured it is applied', { skip, timeout: 600_000 }, () => {
  // Mantra of Destruction (group 13) requires 8 Combo; Storm Wave, the main skill, does not use it.
  const f = join(dir, 'combo.xml')
  writeFileSync(f, noRefXml)
  const run = (...flags) => JSON.parse(execFileSync(native, ['lua/cli.lua', f, '--auto-config', ...flags], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop()).autoConfig
  const main = run()
  assert.ok(!main.applied.some((x) => x.key === 'multiplierCombo'))
  assert.ok(!(main.inert ?? []).some((x) => x.key === 'multiplierCombo'), 'not inert: the main-skill measurement cannot see it')
  const s = main.suggested.find((x) => x.key === 'multiplierCombo')
  assert.ok(s, 'suggested')
  assert.equal(s.tier, 2)
  assert.equal(s.value, 8)
  assert.match(s.why, /Mantra of Destruction/)
  const full = run('--full-dps=all')
  const a = full.applied.find((x) => x.key === 'multiplierCombo')
  assert.ok(a, 'applied once Full DPS is measured')
  assert.ok(a.contribution.FullDPS > 0)
  assert.ok(!full.suggested.some((x) => x.key === 'multiplierCombo'))
})

// Trials (leave-one-out, Tier 2 deltas, catalog, measure) calculate through autoconfig.fastStats: the MAIN pass of
// calcs.buildOutput (initEnv + perform, calcFullDPS on request) instead of PoB's whole OnFrame. test/lua/trial_stats.lua
// sets a handful of Config keys and takes the player output both ways; every numeric output must agree.
for (const mode of ['export', 'all']) {
  test(`fast trial stats equal the OnFrame path (fullDps '${mode}')`, { skip, timeout: 600_000 }, () => {
    const out = execFileSync(native, ['test/lua/trial_stats.lua', ROOT + 'fixtures/oracle/ninja-default.code.txt', mode], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
    })
    const rows = out.trim().split('\n').slice(1).map((l) => JSON.parse(l))
    assert.ok(rows.length >= 6)
    const base = rows[0]
    let moved = 0
    for (const r of rows) {
      assert.equal(r.fastError, undefined, `${r.label}: ${r.fastError}`)
      assert.equal(r.slowError, undefined, `${r.label}: ${r.slowError}`)
      let compared = 0
      for (const [k, v] of Object.entries(r.fast)) {
        assert.ok(k in r.slow, `${r.label}: ${k} missing from the OnFrame path`)
        assert.ok(sameValue(v, r.slow[k]), `${r.label}: ${k} fast ${v} vs OnFrame ${r.slow[k]}`)
        compared++
      }
      assert.ok(compared > 200, `${r.label}: only ${compared} outputs compared`)
      for (const k of ['TotalDPS', 'CombinedDPS', 'TotalEHP', 'FullDPS']) assert.ok(k in r.fast, `${r.label}: ${k} read`)
      if (r !== base && !sameValue(r.fast.TotalDPS, base.fast.TotalDPS)) moved++
    }
    assert.ok(moved >= 2, 'the keys chosen change the numbers (the comparison is not trivially A vs A)')
    if (mode === 'all') assert.ok(base.fast.FullDPS > 0, 'Full DPS covers every group')
    else assert.equal(base.fast.FullDPS, 0)
  })
}
