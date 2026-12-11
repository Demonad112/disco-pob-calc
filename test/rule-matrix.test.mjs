// Rule matrix: auto-config (--auto-config) on every corpus fixture, asserting which Tier 1 keys must fire and which
// must not. A rule needs a fixture that fires it and one that must not (the plan's "positive and negative" rule).
//   npm run test:rule-matrix        (needs build/native/pobcalc)
// All fixtures except ninja-default, monk-configured, monk-unconfigured and bloodmage-comet are SYNTHETIC (scripts/make-corpus.mjs); the reason for each row is the fixture note.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { label, manifest, pool, runFixture, skip } from './corpus.mjs'

// Tier 1 keys autoconfig may ever apply (same set as test/autoconfig.test.mjs).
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
// Never applied on any fixture: Onslaught is situational (PoB grants it itself when a granting modifier's conditions
// hold), an assumed Shock effect is inert or above what the build applies, and no fixture has a Frenzy/Endurance
// generator (only Power Charges have one: Profane Ritual / node 65204).
const NEVER = ['buffOnslaught', 'conditionShockEffect', 'useFrenzyCharges', 'useEnduranceCharges']
const LEECH = ['conditionLeeching', 'conditionLeechingLife', 'conditionLeechingMana', 'conditionLeechingEnergyShield']

// Per fixture: applied / suggested keys that MUST be there, and ones that must NOT be (applied unless noted).
const RULES = {
  'charges-base-max-skill-generator': {
    why: 'max Power Charges is the base 3, but Profane Ritual generates them: applied with the skill as the reason',
    applied: ['usePowerCharges'],
  },
  'charges-no-generator': {
    why: 'Power Charge consumers but nothing generates charges and max is the base 3: only suggested (Tier 2)',
    notApplied: ['usePowerCharges'], suggested: ['usePowerCharges'],
  },
  'bare-spell': { why: 'max Power Charges 5 (base 3): applied', applied: ['usePowerCharges'] },
  'monk-unconfigured': {
    why: 'real app export, empty Config: 57% Shock/hit with 11 s duration and 28% Daze are ~100% uptime (applied); 8.5% non-crit and 0.46% Freeze buildup are not (suggested); Combo is the 8 Mantra of Destruction requires; HaveEnergyShield moves nothing (inert)',
    applied: ['usePowerCharges', 'multiplierRage', 'multiplierCombo', 'conditionCritRecently', 'conditionEnemyShocked', 'conditionShockedEnemyRecently', 'conditionEnemyDazed'],
    notApplied: ['conditionNonCritRecently', 'conditionHaveEnergyShield', 'conditionFrozenEnemyRecently', 'conditionEnemyFrozen', 'conditionEnemyIgnited'],
    suggested: ['conditionNonCritRecently', 'conditionFrozenEnemyRecently'],
    inert: ['conditionHaveEnergyShield'],
    values: { multiplierCombo: 8 },
    // Defensive: being hit recently has a consumer (Tier 2, judged on TotalEHP); the Savage Hit / Hit by <element>
    // options PoB only shows because they imply it are not separate candidates, and Low Life is no candidate with
    // nothing reserving Life.
    defensive: ['conditionBeenHitRecently'],
    absent: ['conditionBeenSavageHitRecently', 'conditionHitByFireDamageRecently', 'conditionHitByColdDamageRecently', 'conditionHitByLightningDamageRecently', 'conditionLowLife', 'conditionStunnedRecently'],
  },
  'monk-configured': {
    why: 'real app export with the Config fully set: every key it sets is never overridden (Power Charges, Combo 20, Rage, crit / non-crit, Shock, Daze, Chill, Frozen recently, ES); Profane Ritual is the only thing applied (Profane Ground, not set by the export); Freeze (32 s to fill) is only suggested; Ignite is 100% uptime at 71.4% chance/hit under v0.25.0 (31% on v0.23.1), so it is applied-inert (moves no stat), not suggested',
    applied: ['conditionEnemyOnProfaneGround'],
    notApplied: ['usePowerCharges', 'multiplierCombo', 'multiplierRage', 'conditionCritRecently', 'conditionNonCritRecently', 'conditionEnemyShocked', 'conditionShockedEnemyRecently', 'conditionEnemyDazed', 'conditionEnemyChilled', 'conditionChilledEnemyRecently', 'conditionFrozenEnemyRecently', 'conditionHaveEnergyShield', 'conditionEnemyIgnited', 'conditionEnemyFrozen'],
    suggested: ['conditionEnemyFrozen'],
  },
  'bloodmage-comet': {
    why: 'real export (Comet via Cast on Critical) with the Config mostly set: crit, Chill, Ignite and Bleed are set by the export and never overridden; nothing is applied; Armour Break is in the build but moves nothing (inert); "crit in the past 8s" is only suggested (Tier 2)',
    notApplied: ['conditionCritRecently', 'conditionEnemyChilled', 'conditionEnemyIgnited', 'conditionEnemyBleeding', 'conditionEnemyArmourBroken'],
    suggested: ['conditionCritInPast8Sec'],
    inert: ['conditionEnemyArmourBroken'],
  },
  'defensive-consumers': {
    why: 'consumers of being hit, Low Life, Low ES and Stunned recently, with no Life reservation or mechanic keeping you there: only being hit is suggested (Tier 2, on TotalEHP)',
    notApplied: ['conditionBeenHitRecently'],
    defensive: ['conditionBeenHitRecently'],
    absent: ['conditionLowLife', 'conditionLowEnergyShield', 'conditionStunnedRecently'],
  },
  'low-life-reserved': {
    why: '60% of Life reserved keeps you on Low Life and a modifier needs it: suggested on a measured TotalEHP gain, never Tier 1',
    notApplied: ['conditionLowLife'],
    defensive: ['conditionLowLife'],
    absent: ['conditionLowEnergyShield', 'conditionStunnedRecently'],
  },
  'leech-consumer': { why: 'Leeches ... + "Damage while Leeching": the only fixture where leeching applies', applied: ['conditionLeeching'] },
  'leech-attack': { why: 'a leech source with no consumer: nothing to switch on', notApplied: LEECH },
  'attack': { why: 'no leech modifiers at all', notApplied: LEECH },
  'onslaught-consumer': { why: 'Onslaught consumer, nothing grants it: suggested only (Tier 2)', suggested: ['buffOnslaught'], notApplied: ['buffOnslaught'] },
  'onslaught-granted': { why: '"You have Onslaught": PoB applies it itself, so the toggle is neither applied nor suggested', absent: ['buffOnslaught'] },
  'ninja-default': { why: 'the export sets usePowerCharges, crit and daze itself: never overridden', notApplied: ['usePowerCharges', 'conditionCritRecently', 'conditionEnemyDazed'] },
}
const KNOWN = new Set(manifest.map((f) => f.id))
for (const id of Object.keys(RULES)) assert.ok(KNOWN.has(id), `rule matrix names an unknown fixture: ${id}`)

const runs = skip ? null : pool(manifest, (f) => runFixture(f.id, '--auto-config'))

for (const [i, f] of manifest.entries()) {
  test(`rules: ${label(f)}${RULES[f.id] ? ` - ${RULES[f.id].why}` : ''}`, { skip, timeout: 600_000 }, async () => {
    const a = (await runs)[i].res.autoConfig
    assert.equal(a.error, undefined, a.error)
    const applied = a.applied.map((x) => x.key)
    const suggested = a.suggested.map((x) => x.key)
    // Global: Tier 1 only, never the NEVER keys, nothing both applied and suggested, a reason on every applied key.
    for (const x of a.applied) {
      assert.ok(TIER1.has(x.key), `${x.key} is not a Tier 1 key`)
      assert.equal(x.tier, 1)
      assert.ok(x.source, `${x.key} has no source`)
    }
    for (const k of NEVER) assert.ok(!applied.includes(k), `${k} must never be applied`)
    for (const k of applied) assert.ok(!suggested.includes(k), `${k} is both applied and suggested`)
    // Leeching is applied on leech-consumer only.
    if (f.id !== 'leech-consumer') assert.ok(!applied.includes('conditionLeeching'), 'conditionLeeching only applies on leech-consumer')
    // usePowerCharges: applied where a generator exists or the export sets nothing; never without one.
    if (f.id === 'charges-no-generator') assert.ok(!applied.includes('usePowerCharges'))

    const r = RULES[f.id] ?? {}
    for (const k of r.applied ?? []) assert.ok(applied.includes(k), `${k} must be applied`)
    for (const k of r.notApplied ?? []) assert.ok(!applied.includes(k), `${k} must not be applied`)
    for (const k of r.suggested ?? []) assert.ok(suggested.includes(k), `${k} must be suggested`)
    for (const k of r.absent ?? []) assert.ok(!applied.includes(k) && !suggested.includes(k), `${k} must be neither applied nor suggested`)
    for (const k of r.defensive ?? []) {
      const x = a.suggested.find((e) => e.key === k)
      assert.ok(x, `${k} must be suggested`)
      assert.equal(x.judge, 'TotalEHP', `${k} is judged on TotalEHP`)
    }
    // Low Life / Low ES / Stunned Recently are never Tier 1 anywhere.
    for (const k of ['conditionLowLife', 'conditionLowEnergyShield', 'conditionStunnedRecently']) assert.ok(!applied.includes(k), `${k} is never applied`)
    for (const k of r.inert ?? []) assert.ok((a.inert ?? []).some((x) => x.key === k), `${k} must be dropped as inert`)
    for (const [k, v] of Object.entries(r.values ?? {})) assert.equal(a.applied.find((x) => x.key === k)?.value, v, `${k} value`)
    // Every applied key was measured leave-one-out and moves at least one of TotalDPS / FullDPS / TotalEHP.
    for (const x of a.applied) assert.ok(x.error || Object.keys(x.contribution ?? {}).length > 0, `${x.key} has no measured contribution`)
    if (r.applied?.includes('usePowerCharges') && f.id === 'charges-base-max-skill-generator') {
      assert.match(a.applied.find((x) => x.key === 'usePowerCharges').source, /Profane Ritual/)
    }
    if (f.id === 'charges-no-generator') {
      assert.match(a.suggested.find((x) => x.key === 'usePowerCharges').source, /nothing found that generates them/)
    }
  })
}
