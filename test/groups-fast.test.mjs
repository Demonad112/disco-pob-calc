// Groups fast path (groups_lib selectFast: MAIN pass only) against the reference OnFrame path (POB_GROUPS_SLOW=1 sets
// groups_lib.slowRows in lua/cli.lua), every corpus fixture, row for row at 1e-9. Rows keep their shape and order.
//   node --test test/groups-fast.test.mjs      (needs build/native/pobcalc; ~15 s PoB boot per run, 2 runs per fixture)
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { decodePobCode } from '../web/decode.mjs'
import { diff } from './compare.mjs'
import { codeOf, label, manifest, pool, ROOT, skip } from './corpus.mjs'

const run = promisify(execFile)
const dir = mkdtempSync(join(tmpdir(), 'pob-groups-fast-'))

async function groupsOf(file, id, slow) {
  const env = { ...process.env }
  delete env.POB_GROUPS_SLOW
  if (slow) env.POB_GROUPS_SLOW = '1'
  const { stdout } = await run(ROOT + 'build/native/pobcalc', ['lua/cli.lua', file, '--groups'], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 1 << 28 })
  const res = JSON.parse(stdout.trim().split('\n').pop())
  if (res.error) throw new Error(`${id}: ${res.error}`)
  return res
}

const runs = skip ? null : pool(manifest, async (f) => {
  const file = join(dir, `${f.id}.xml`)
  writeFileSync(file, await decodePobCode(codeOf(f.id)))
  const [fast, slow] = await Promise.all([groupsOf(file, f.id, false), groupsOf(file, f.id, true)])
  return { fast, slow }
}, 2)

for (const [i, f] of manifest.entries()) {
  test(`groups fast path = OnFrame path: ${label(f)}`, { skip, timeout: 600_000 }, async () => {
    const { fast, slow } = (await runs)[i]
    assert.ok(slow.groups.rows.length > 0, 'has rows')
    assert.equal(fast.groups.groups, slow.groups.groups)
    assert.equal(fast.groups.rows.length, slow.groups.rows.length)
    assert.deepEqual(diff(fast.groups.rows, slow.groups.rows, 'rows'), [])
    // Row identity (not just values): same group / pobGroup / activeSkill / skill / error sequence.
    const key = (r) => [r.group, r.pobGroup, r.activeSkill, r.skill, r.loadError, r.enabled].join('|')
    assert.deepEqual(fast.groups.rows.map(key), slow.groups.rows.map(key))
    // The snapshot is taken before any row, so the fast path cannot change it.
    assert.deepEqual(diff(fast.snapshot.export, slow.snapshot.export, 'export'), [])
  })
}
