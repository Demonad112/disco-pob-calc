#!/usr/bin/env node
// Passive node names per tree version, so the Tree panel can show "Overflowing Power" instead of 65204.
//
//   node scripts/extract-tree-nodes.mjs [pob2Dir=vendor/pob2] [out=web/data/tree-nodes.json]
//
// Reads PoB2's src/TreeData/<version>/tree.lua (the numeric versions only; not legion). Stamped with source.pob2Commit
// like the other web/data tables, so test/data-fresh.test.mjs catches a vendor/pob2 bump that forgot to re-run it.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCHEMA = 1

// In tree.lua a node is `\t\t[id]={` ... `\t\t},` with its own fields one level deeper (`\t\t\tname="..."`).
function namesOf(text) {
  const out = {}
  let id = null
  let section = null // the top-level table (`\tnodes={`, `\tclasses={`, ...): classes also have `[n]={ name=... }` entries
  for (const line of text.split('\n')) {
    const top = /^\t([A-Za-z_]+)=\{$/.exec(line)
    if (top) section = top[1]
    if (section !== 'nodes') continue
    const open = /^\t\t\[(\d+)\]=\{$/.exec(line)
    if (open) {
      id = open[1]
      continue
    }
    if (id === null) continue
    if (/^\t\t\},?$/.test(line)) id = null
    else {
      const m = /^\t\t\tname="((?:[^"\\]|\\.)*)"/.exec(line)
      if (m) out[id] = JSON.parse(`"${m[1]}"`)
    }
  }
  return out
}

export function buildTreeNodeTable(pob2Dir) {
  const dir = join(pob2Dir, 'src/TreeData')
  const versions = {}
  for (const v of readdirSync(dir).filter((d) => /^\d+_\d+$/.test(d)).sort()) {
    versions[v] = namesOf(readFileSync(join(dir, v, 'tree.lua'), 'utf8'))
  }
  let commit = null
  try {
    commit = execFileSync('git', ['-C', pob2Dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {}
  return { schema: SCHEMA, source: { pob2Commit: commit }, versions }
}

export function serializeTreeNodeTable(t) {
  const vs = Object.entries(t.versions).map(([v, names]) => `${JSON.stringify(v)}:{${Object.entries(names).map(([id, n]) => `${JSON.stringify(id)}:${JSON.stringify(n)}`).join(',\n')}}`)
  return `{"schema":${t.schema},"source":${JSON.stringify(t.source)},\n"versions":{\n${vs.join(',\n')}\n}}\n`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const pob2 = resolve(process.argv[2] ?? join(root, 'vendor/pob2'))
  const out = resolve(process.argv[3] ?? join(root, 'web/data/tree-nodes.json'))
  const t = buildTreeNodeTable(pob2)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, serializeTreeNodeTable(t))
  console.log(`${Object.entries(t.versions).map(([v, n]) => `${v}: ${Object.keys(n).length}`).join(', ')} -> ${out}`)
}
