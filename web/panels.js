// Panels rendered from the pure-JS build model (web/build-model.mjs): Character, Skills, Items, Tree, Config.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const table = (head, rows) => `<div class="table-scroll"><table class="skills"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
const kv = (rows) => `<table class="kv"><tbody>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}</tbody></table>`

const TIER = { exact: ['exact', 'pos'], 'exact-above-ilvl': ['above ilvl', 'stale'] }
function modBadge(m) {
  if (m.implicit || m.kind === 'enchant' || m.kind === 'rune') return `<span class="badge available">${m.implicit ? 'implicit' : m.kind}</span>`
  const [label, cls] = TIER[m.lookup?.status] ?? ['unmatched', 'neg']
  return `<span class="badge ${cls}" title="${esc(m.lookup?.status ?? 'no lookup')}">${label}${m.tier != null ? ` T${m.tier}` : ''}</span>`
}

// names: { [nodeId]: name } for the build's tree version (web/data/tree-nodes.json), optional; ids are the fallback.
export function renderModel(model, root, names = null) {
  const s = model.summary
  const c = model.character
  const sections = []
  sections.push(['Character', kv([
    ['Class', esc([c.class, c.ascendancy].filter(Boolean).join(' / '))],
    ['Level', esc(c.level)],
    ['Main skill', esc(s.mainSkill ?? '–')],
    ['Tree version', esc(c.treeVersion ?? '–')],
    ['Counts', `${s.counts.groups} groups · ${s.counts.gems} gems · ${s.counts.items} items · ${s.counts.nodes} nodes`],
    ...Object.entries(model.resists).map(([k, r]) => [`${k} resist`, `${r.value}% (cap ${r.cap}${r.capSource === 'assumed' ? '?' : ''})`]),
  ])])
  sections.push([`Skills <small>${model.skills.groups.length} groups</small>`, table(['#', 'Active', 'Supports', 'Lv/Q', 'On', 'Source'], model.skills.groups.map((g) => [
    `${g.index + 1}${g.isMain ? ' <span class="badge export">main</span>' : ''}`,
    esc(g.active.map((a) => a.name).join(', ') || g.label || '–'),
    esc(g.supports.map((a) => a.name).join(', ')),
    esc(g.active[0] ? `${g.active[0].level ?? '–'}/${g.active[0].quality ?? 0}` : '–'),
    g.enabled ? '✓' : '✗',
    esc(g.source ?? g.slot ?? ''),
  ]))])
  const itemRows = Object.entries(model.items.slots).filter(([, v]) => v.item).map(([slot, v]) => {
    const it = v.item
    const n = s.itemLookups[it.id]
    return [esc(slot), esc(`${it.name ?? ''}${it.base && it.base !== it.name ? ` (${it.base})` : ''}`), esc(it.rarity), esc(it.itemLevel ?? ''),
      `<span class="pos">${n.exact} exact</span> · <span class="stale">${n.aboveIlvl} above ilvl</span> · <span class="neg">${n.unmatched} unmatched</span>`,
      `<details><summary>${it.mods.length} mods</summary>${it.mods.map((m) => `<div>${modBadge(m)} ${esc(m.text)}</div>`).join('')}</details>`]
  })
  sections.push([`Items <small>${itemRows.length} equipped</small>`, table(['Slot', 'Item', 'Rarity', 'iLvl', 'Affix tiers', 'Mods'], itemRows)])
  const t = model.tree
  const nm = (id) => (names?.[id] ? `${names[id]} (${id})` : String(id))
  const named = t.nodeIds.filter((id) => names?.[id]).length
  sections.push([`Tree <small>${t.pointsUsed} points</small>`, kv([
    ['Jewel sockets', esc(t.jewelSockets.map((j) => nm(j.nodeId)).join(', ') || '–')],
    ['Mastery choices', esc(t.masteryEffects.map((m) => `${nm(m.nodeId)} (effect ${m.effectId})`).join(', ') || '–')],
    ['Attribute choices', esc(t.attributeChoices.map((a) => Object.values(a).join(' ')).join('; ') || '–')],
  ]) + `<details><summary>Allocated nodes${names ? ` <small>${named}/${t.nodeIds.length} named</small>` : ''}</summary><p class="meta" id="tree-nodes">${t.nodeIds.map((id) => esc(names?.[id] ? `${names[id]} (${id})` : id)).join(', ')}</p></details>`])
  const cf = model.config
  sections.push(['Config', kv([
    ['Boss tier', `${esc(cf.boss.tier)} <span class="badge ${cf.boss.source === 'export' ? 'export' : 'available'}">${cf.boss.source}</span>${cf.boss.source === 'default' ? ' <small>(PoB default)</small>' : ''}`],
    ['Inputs set by export', cf.setInputs.length ? esc(cf.setInputs.join(', ')) : 'none'],
    ['Conditions', esc(cf.conditions.join(', ') || '–')],
    ['Charges / buffs', esc(cf.buffsAndCharges.join(', ') || '–')],
    ['Warnings', model.warnings.length ? esc(model.warnings.map((w) => w.message).join('; ')) : 'none'],
  ])])
  root.innerHTML = sections.map(([h, body]) => `<section class="panel"><h2>${h}</h2>${body}</section>`).join('')
  root.hidden = false
}
