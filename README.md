# disco-pob-calc

Path of Building 2's own calc engine, running fully in the browser: PoB2's Lua (unmodified, pinned) on PUC Lua 5.2.4 compiled to WebAssembly. No server and no paid service; it's hosted on GitHub Pages.

**Demo:** https://demonad112.github.io/disco-pob-calc/ (paste a PoB2 code, or press *Load sample code*)

Status: prototype. It reproduces PoB2 v0.25.0 exactly for the reference build: TotalDPS 203,790, and all 109 stats, 107 PlayerStats and 21 skill-group rows of the LuaJIT oracle, with 0 mismatches at 1e-9 relative tolerance. PoB2's own spec suite at the same tag (59 files, 1,129 tests whose expected values were written against LuaJIT; one pairs-order known gap) also passes on this runtime.

## Numbers

Measured on this repo's build (source packs, emsdk 4.0.10). Chromium is headless Playwright on a cloud Linux VM serving from localhost, so the network time is ~0. CI prints the same table in each run's job summary.

| Download (gzip) | |
|---|---:|
| engine (`engine.mjs` + `engine.wasm`) | 0.19 MB |
| core pack (999 files: Modules, Classes, Data, runtime/lua) | 3.27 MB (27.2 MB unpacked) |
| one passive tree (lazy, per version used by the build; 0_5 shown) | 0.32 MB |
| **first visit total** | **3.78 MB** |
| later visits | 0 (Cache Storage, keyed by content hash) |

| Time | Chromium | Node 22 |
|---|---:|---:|
| start, cold (download + unpack + PoB init) | 3.18 s | 2.87 s |
| start, warm (from cache) | 3.01 s | n/a |
| first calc of a build | 1.72 s | 1.43 s |
| repeat calc | 1.23 s | 1.17 s |
| every skill group (`{ groups: true }`, 18 groups) | not measured | 21.8 s |
| wasm memory after start / after a calc | 256 MB / 369 MB | 387 MB peak (531 MB with groups) |

For comparison, the companion's LuaJIT container takes ~2.5 s to start, ~11 s for all groups, and ~700 MB resident. Native PUC Lua 5.2 (this repo's `build/native/pobcalc`) takes 2.3 s to start, 1.07 s per calc and 19.3 s for the groups.

Bytecode packs (`node scripts/pack.mjs --bytecode`) cut PoB init by ~0.5 s (2.89 → 2.37 s in Chromium) but grow the first download from 3.78 to 6.65 MB, because Lua bytecode compresses worse than source. Source is the default.

## Use it

```js
import { init, calc } from './pob-calc.js'   // from a copy of dist/ on the same origin (see below)

await init({ onProgress: ({ phase, loaded, total }) => {} })  // once; ~3 s
const r = await calc(code)                    // a PoB2 code or its decoded XML
r.snapshot.stats.TotalDPS                     // 203789.78828433
const all = await calc(code, { groups: true })  // + every skill group recalculated (slow)
```

**Auto-configuration (opt-in).** Imported builds often have an empty Config tab, so charges, Rage, Combo and enemy ailments are off and DPS is far below what the build does in play. `calc(code, { autoConfig: true })` (or `'suggest'`) calculates the build, reads what PoB itself says the build uses (`mainEnv.conditionsUsed` / `multipliersUsed` / `enemyConditionsUsed`, plus computed charge maxima, Rage, crit, per-hit ailment chances and buildup), enables the matching **unset** Config inputs (`lua/autoconfig.lua`), and recalculates. Inputs the export already sets (on or off) are never touched. Rules: a charge needs a consumer and a source (a maximum above the base 3, or an allocated passive, equipped item or socketed skill whose text grants that charge; a random-type Charge source alone is only suggested). Chance-based states are judged by **modelled uptime** against PoB's configured enemy: P(at least one application within the duration) from the main skill's per-hit chance (`ShockChancePerHit`, `IgniteChancePerHit`, `ChillChanceOnHit`, Daze), its use rate (`Speed`, one hit per use: a lower bound) and the ailment duration, or 4 s for "Recently"; Crit / Non-crit Recently the same way. Uptime >= 90% is applied, anything less is suggested with the uptime in its `source`. Buildup states (Freeze, Electrocute, Heavy Stun) are never assumed; their "Recently" form applies only when the bar fills within 4 s. A main skill that can't inflict an ailment (Elemental Focus) never sets it; another Full DPS skill that can only makes it a suggestion. Combo is the largest count a build's Combo skill requires or allows (e.g. 8 for Mantra of Destruction), else a suggested 10. Combo usually belongs to a skill that is not the main one, so leave-one-out on TotalDPS alone reads zero: when no other group is in Full DPS (`fullDps: 'all'`, or `setFullDps`) it is reported in `suggested` instead of `inert`, and once Full DPS covers the consuming group it is applied with its `FullDPS` contribution. A reference rule (Profane Ritual, Herald of Thunder, Armour Break / Critical Weakness lines, Frozen Locus, Mantra) and a generic rule can name the same toggle: one entry per key, lowest tier first, then the reference reason. Every applied input is then measured **leave-one-out** (`contribution` = % of TotalDPS / FullDPS / TotalEHP it adds on top of the others); one that moves none of them is taken back out and listed in `inert`. In `'suggest'` mode every check option PoB shows because a modifier depends on it (its `ifCond` / `ifEnemyCond` / `ifMinionCond` / `ifMult` / `ifFlag` gates) is also measured and suggested when it raises DPS or EHP, so class-, ascendancy- and minion-specific state is covered without a per-class list; toggles that only lower the numbers (debuffs on you) are dropped. Result: `autoConfig: { baselineDPS, configuredDPS, baselineFullDPS, configuredFullDPS, baselineEHP, configuredEHP, applied[], inert[], suggested[] }`, `null` when off. No Shock effect is assumed: with the enemy Shocked, PoB applies the build's own computed Shock. CLI: `build/native/pobcalc lua/cli.lua build.xml --auto-config[=suggest]`. With `groups`, every group row uses the same inferred config (detected on the main skill). Reference fixture: `monk-unconfigured` (a real app export with an empty Config).

**Full DPS selection.** PoB only sums socket groups with `includeInFullDPS`. `calc(code, { fullDps: 'all' })` ticks every enabled group; `setFullDps([1, 15])` (1-based indexes into the socket group list, same order as `model.skills.groups`) then re-includes exactly those groups on the loaded build, without reloading it or touching Config, and returns `fullDps { mode: 'custom', total, skills, exportedTotal, included }` plus the snapshot. `exportedTotal` is Full DPS as the export has it; `total` is a theoretical sum, not a rotation. Native: `build/native/pobcalc lua/cli.lua build.xml --set-full-dps=15`.

**Config catalog and manual overrides.** With `'suggest'`, `autoConfig.catalog[]` lists every Config option PoB would show for the build (including ones already set in the code), each with `state` (`export` = set in the code, `auto`, `manual`, `available`), its current `value`, and an isolated measured effect from PoB's own recalculation: checks → `effect` (what switching it on adds, `{stat:{from,to,pct}}` for DPS, EHP, max hit, evade, block, phys DR), lists → each alternative vs the selected one in `options[].vsSelected` (e.g. Standard Boss → Pinnacle/Uber), counts → `perUnit` (+1) and `total` (vs 0). `calc(code, { overrides: { enemyIsBoss: 'Boss', usePowerCharges: false } })` forces inputs before auto-config (which never overrides them); the demo page's Config table drives this. Trials run only PoB's MAIN calculation pass (no `OnFrame`, ~20 ms native each); the first response measures up to 40 of them (`enemyIsBoss` / `enemyLevel` first, then options already set, then the rest; toggles, lists, counts within each; `unmeasured` counts what is left for `measure`). CLI: `--set=key=value`.

The result has the same shape as `upgraded-disco-companion`'s `services/pob-engine`, so the site can drop it in:

```
{ pobVersion, pinCommit,
  snapshot: { pobVersion, pinCommit, loadError, stats, fullDpsSkills,
              export: { PlayerStat, MinionStat, FullDPSSkill } },   // left out with { export: false }
  groups: { groups, rows } | null,          // only with { groups: true }
  ms, cached: false,
  // additions:
  mainSkill: { skill, mainSocketGroup, showAverage, mainHand: { PhysicalHitAverage, FireHitAverage, …, TotalMin, TotalMax } },
  timings: { decodeMs, treeMs, engineMs, totalMs, engine: { load, snapshot, groups, luaHeapBytes } },
  wasmHeapBytes }
```

`export: false` (on `calc`, `setConfig` and `setFullDps`) skips `snapshot.export`, PoB's own `SaveDB` + XML re-parse of PlayerStat/MinionStat/FullDPSSkill (~30 ms wasm per snapshot); `stats` and `fullDpsSkills` are unchanged. Default `true`, so the companion shape is untouched. `mainSkill.showAverage` is PoB's flag for skills it shows as an average per use rather than DPS (why CombinedDPS can sit below TotalDPS).

`stats` holds every displayStat / extraSaveStat PoB has for the build: DPS, crit, life/ES/mana/spirit, resists and overcap, EHP, max hit per type, block, deflection, evade and more. Errors reject with `err.kind`: `decode` (not a PoB2 code), `engine` (PoB's own error message) or `fatal` (crash or out of memory; the next call starts a fresh engine). Calls are serialised in one module worker. Browsers only start workers from the page's own origin, so another site can't import `pob-calc.js` from the Pages URL. Copy `dist/` (any path) into that site and import it from there; `init({ baseUrl })` points at the folder if it isn't next to `pob-calc.js`.

**Releases.** A tag `vX.Y.Z-N` (X.Y.Z = the pinned PoB2 version, N = this repo's build of it) runs the full CI and publishes `pob-calc-<pinCommit>.tar.gz` (the runtime files of `dist/`, no demo page) and its `.sha256` as a GitHub Release. `scripts/release-tarball.sh` makes it reproducibly from a `dist/`. `upgraded-disco-companion` pins a release by tag and sha256 (`apps/web/pob-calc.lock.json`), unpacks it under `/pob-calc/<pinCommit>/` and fails CI if `pinCommit` differs from its own `vendor/pob2`, so bump both repos together.

## How it works

| Piece | What |
|---|---|
| `vendor/pob2` | Submodule: `Demonad112/PathOfBuilding-PoE2` at `9a094f8` (tag v0.25.0). Never edited. |
| `third_party/` | Pristine Lua 5.2.4, LuaBitOp 1.0.2, luautf8 0.1.6, zlib 1.3.1. |
| `native/patches/` | Four small Lua patches so PoB runs as on its LuaJIT (below). |
| `native/pobcalc.c` | The host: `bit` as a global, `lua-utf8`, `pobhost` (zlib inflate/deflate, chdir, clock). Builds natively (CLI) and with emcc (`pob_boot` / `pob_eval`). |
| `lua/spec_runner.lua` | A small busted-compatible runner for PoB2's own `spec/` (each file in its own environment, as busted does). |
| `lua/` | `headless.lua` and `groups_lib.lua` from the companion's `tools/pob2` (ported: no ffi, a `jit` stub, real `Inflate`/`Deflate`), `calc.lua` (serve.lua's per-build logic). |
| `scripts/pack.mjs` | Builds `dist/`: compiles every Lua file inside the wasm engine (the compile check), then writes gzipped packs and `manifest.json`. |
| `web/` | `pob-calc.js` (API), `pob-worker.js` (module worker: cache, gunzip, tree prefetch), `decode.mjs`, demo page. |

**Why Lua 5.2 and not 5.1.** PoB2 uses `goto` (CalcSetup, CalcPerform, PassiveSpec, …) and compound assignment `+=`/`-=` (Main, CalcSetup, ItemTools, Item, …), which only PoB's own LuaJIT build parses. PUC 5.1 has neither. 5.2.4 has `goto`, LuaJIT's `\x`/`\z` escapes and `xpcall` arguments, and stays doubles-only (5.3+ adds an integer subtype that changes formatting). `LUA_COMPAT_ALL` keeps `unpack`, `loadstring` and `math.pow`. LuaJIT itself can't target wasm (its interpreter is hand-written assembly).

**Patches** (each one is small and covered by `test/lua/compound_spec.lua`):

1. `01-compound-assign`: `+= -= *= /= %= ^= ..=` on one target. A table and key are evaluated once (`t[f()] += 1` calls `f` once).
2. `02-gsub-replacement-5.1`: `%x` with a non-digit `x` in a `gsub` replacement adds `x`, as in 5.1/LuaJIT. 5.2 raises an error, which broke `Classes/TradeHelpers.lua` at start.
3. `03-format-int-luajit`: `%d`/`%x` truncate like LuaJIT on x86-64, with NaN and ±inf becoming INT64_MIN. 5.2 raises "not a number in proper range", which broke a breakdown line in `Modules/CalcDefence.lua`; a plain C cast would trap in wasm.
4. `04-env-name-luajit`: `_ENV` is an ordinary name, as in LuaJIT. `dkjson.lua` declares `local _ENV = nil` to block globals on 5.2, and PoB's `sortedkeys` in that file calls the global `table.sort`, so on 5.2 every sorted JSON encode (trade URLs, trade searches) raised "attempt to index upvalue '_ENV'". Found by PoB2's spec suite.
5. `05-pob2-025-syntax`: PoB2 0.25 uses three syntax extensions that LuaJIT-era Lua lacks (the release's own runtime provides them): safe navigation `a?.b`, `a?[k]`, `a?.[k]` (a nil receiver short-circuits the rest of the suffix chain to nil), `continue` (a contextual keyword, compiled as a goto to a label at the end of the loop body; a variable named `continue` still works), and lambdas `|a, b| -> expr`. All three are implemented in `lparser.c`. Without it `pack.mjs` fails its compile check on `GemTooltip`, `Item`, `PassiveTreeView`, `BuildExportPoE2`, `CalcOffence` and `ModParser`.

The porting log is in [`docs/PORTING.md`](docs/PORTING.md).

## Build

Needs: gcc, Node 22, emsdk 4.0.10 (`source "$(scripts/install-emsdk.sh 4.0.10)"` clones emsdk at that tag into `~/emsdk` and installs it).

```sh
git submodule update --init --depth 1      # full fork, ~400 MB (mostly tree art)
# or: scripts/checkout-pob2.sh --specs     # pinned commit, calc files + spec/ only (~40 MB, what CI uses)
npm ci
native/build.sh all                        # build/native/pobcalc + dist/engine.{mjs,wasm}
build/native/pobcalc test/lua/compound_spec.lua
scripts/pob-specs.sh                       # PoB2's own spec suite on the native host (~70 s on 4 cores; needs checkout-pob2.sh --specs)
node --test test/parity.test.mjs           # wasm vs oracle, snapshot + every group (~30 s)
node scripts/pack.mjs                      # dist/ (+ size table); --bytecode for bytecode packs
PARITY_SOURCE=dist PARITY_GROUPS=0 node --test test/parity.test.mjs   # the shipped packs alone
node --test test/e2e.test.mjs              # Chromium (Playwright): page, parity in browser, warm reload
node scripts/serve.mjs dist 8080           # http://127.0.0.1:8080/
```

Native CLI, for debugging PoB itself: `build/native/pobcalc lua/cli.lua fixtures/oracle/ninja-default.code.txt [--groups]`.

CI (`.github/workflows/pages.yml`) runs all of the above on every push and PR, uploads the reports, deploys `dist/` to Pages on push to `main`, then reruns the e2e test against the live URL.

## Bump PoB2

The pin is a PoB2 **release tag** commit, not the head of `dev`. Codes are written by the released app, and `dev` gives different numbers: `601768b` gives TotalDPS 203,790 on the reference code.

1. Sync the fork on GitHub (upstream → `dev`).
2. Find the tag's commit: `git ls-remote https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2 refs/tags/vX.Y.Z`.
3. `git -C vendor/pob2 fetch --depth 1 origin <sha> && git -C vendor/pob2 checkout <sha> && git add vendor/pob2`.
4. Regenerate the oracle in `upgraded-disco-companion` (`npm run pob2:sync -- --commit <sha>`, `npm run pob2:oracle`). Copy `ninja-default/{code.txt,oracle.json,groups.oracle.json}` into `fixtures/oracle/` (see `fixtures/README.md`).
5. `native/build.sh all && node --test test/parity.test.mjs && node scripts/pack.mjs`. A new Lua construct shows up as a compile-check failure in `pack.mjs`, and a new runtime gap as a parity diff (`parity-diff.json`).
6. Regenerate the extracted data: `npm run extract` (reads `vendor/pob2`, writes `web/data/affixes.json`, `web/data/gems.json` and `web/data/tree-nodes.json`) and commit the results. `node --test test/data-fresh.test.mjs` fails if any extracted file's `source.pob2Commit` doesn't match the new pin.
7. Merge, then tag `vX.Y.Z-1` on `main`. Put the new tag and the release's sha256 in `upgraded-disco-companion`'s `apps/web/pob-calc.lock.json` (`node apps/web/scripts/fetch-pob-calc.mjs --update <tag>`) in the same PR as its `vendor/pob2` bump.

## Affix tiers

`decodePobBuild` fills each explicit mod line with `lookup`: `status` (`exact`, `exact-above-ilvl`, `ambiguous`, `combined`, `combined-ambiguous`, `off-base`, `unmatched`, `no-base`), `source` (`affix`, `essence`, `desecrated`, `corruption`, `unique-only`, `hand-wraps/abyss`, or `unknown`), `tier` / `tierOf` / `tierLabel` ("T2", or "T2 or T3" when ambiguous), `affix` (prefix/suffix), `ranges`, `rollPosition`, `topTier` and `bestAvailable` (best tier at the item level), `candidates` and `notes`. A `combined` line (one line that sums several distinct-group mods, e.g. a hybrid whose own partner line sits elsewhere on the item) also carries `parts: [{ modId, tier, affix, ranges }]`; `combined-ambiguous` carries every surviving `combinations` instead. Exact matches also fill the line's `tier`, `affix`, `rollMin`, `rollMax` when the item text had none. `{crafted}` lines resolve against the essence table first, then the normal affix table; `{desecrated}` lines (and "Desecrated Prefix/Suffix") resolve against `ModVeiled.lua`'s desecrated mods plus the base's normal affixes. A hybrid's lines don't need to be adjacent (PoB orders an item's lines by statOrder, not by mod); a hybrid whose lines are also separately valid is flagged `hybrid-or-separate`. An item whose assigned prefixes/suffixes exceed its budget (3+3 on a rare, adjusted by any "+N Prefix/Suffix Modifier allowed" implicit, 1+1 on magic) adds an `affix-budget-exceeded` entry to `model.warnings`. Data is built from the fork's `ModItem/ModJewel/ModFlask/ModCharm/ModVeiled/ModCorrupted/ModItemExclusive.lua`, `Essence.lua` and `Bases/*.lua` by `scripts/extract-affixes.mjs`; see `web/affix-tiers.mjs` for the matching rules. Pass `{ affixTable: null }` to skip it.

**Catalyst quality.** A mod whose tags match an item's catalyst (PoB's own rule and tag spelling, `Item.lua` `getCatalystScalar`) is matched on `floor(roll × (100 + quality) / 100)`, the way PoB displays it. A recorded catalyst (`Catalyst:` + `CatalystQuality:`, or `Quality (<Type> Modifiers): +N%`) is applied as-is. Exports often drop it, so when an item has no catalyst header and some lines fit nothing, each catalyst is tried at 20%. The one that places the most of those lines, if no other catalyst places as many, is applied to the whole item. Every scaled line then carries `catalyst: { name, descriptor, quality, inferred: true }` and a note saying the export doesn't record it. A line that fit unscaled but fits nothing scaled keeps its unscaled lookup, with a note. A line that still fits nothing names the closest mod by text in its notes. Seen in ninja-default: the Dusk Amulet reads as 20% Defence (Carapace) catalyst, which places 52% increased maximum Energy Shield (T6, max roll) and 33% increased Global Armour, Evasion and Energy Shield (Essence of Enhancement, 20-30). It also explains +85 to maximum Energy Shield without a tier above the item's level.

**Item level is trusted, not enforced as a hard filter.** A tier whose required level is above the item's recorded `Item Level` is still reported (status `exact-above-ilvl`, with a note naming the required level) rather than dropped: PoB2's own mod tables are the source of truth, and an export's recorded item level can be stale (an unscaled tier can need a higher level than the item has: read without its catalyst, ninja-default's amulet `+85 to maximum Energy Shield` needs ilvl 80 at Item Level 79). Anything that reads `lookup`/`tier` elsewhere in this codebase should do the same - never silently filter a candidate out by item level without surfacing that it happened.

Gem ids resolve the same way: `web/gem-data.mjs`'s `resolveGem(gemTable, name)` turns a gem's display name into `{ gemId, skillId, variantId, support, tags, gemType, naturalMaxLevel }` (data: `web/data/gems.json`, built from `src/Data/Gems.lua` by `scripts/extract-gems.mjs`), returning `{ ambiguous: [...] }` for a shared name or `null` for none. `decodePobBuild`'s model gives each skill gem a `gemData: { tags, gemType, naturalMaxLevel } | null` from the bundled table; `editBuild(xml, edits, { gemTable })` resolves an `addGem` edit's `gem.name` the same way when it doesn't already carry a `gemId`, throwing `EditError` (listing candidates) for an unresolved or ambiguous name.

## Known gaps

- **Exactness is proven for one full build, plus PoB2's spec suite.** The reference code matches the oracle exactly, and PoB2's own spec suite (59 files, 1,129 tests at v0.25.0: targeted calc, item, tree and import scenarios) passes, with one documented known gap (`ConfigModBrowser` keeps the first mod line seen in `pairs` order; the spec expects LuaJIT's order, no calc impact; listed in `lua/spec_runner.lua`). They run natively in CI; the wasm build uses the same C and Lua, and the parity tests check that it matches native. Other builds could still hit PUC-vs-LuaJIT differences: `pairs` order, `#` on tables with holes, `table.sort` raising "invalid order function" on an inconsistent comparator. Each one found becomes a documented patch.
- **Memory.** ~370 MB of wasm memory after a calc, ~530 MB with all groups. Desktop browsers are fine. Mobile has been tested and works; very low-memory phones may still run out.
- **Speed.** About 1.1–1.3× native PUC Lua and slower than LuaJIT (there's no JIT in wasm). Groups take ~20 s, so they're opt-in.
- **Not included:** tree art and the PoB UI; network features (`lcurl` stays stubbed, so no account/trade/poe.ninja import); timeless-jewel lookup tables that PoB downloads at runtime. The first-run update check and `Settings.xml` are absent by design.
- **The UI thread stays free, but the engine doesn't.** A calc can't be cancelled midway except with `terminate()`.

## Licenses

PoB2 (MIT, Path of Building Community), Lua 5.2.4 (MIT, Lua.org, PUC-Rio), LuaBitOp (MIT, Mike Pall), luautf8 (MIT, Xavier Wang), zlib (zlib license, Jean-loup Gailly and Mark Adler). Their notices are in `third_party/` and `vendor/pob2/LICENSE.md`. Not affiliated with Grinding Gear Games or the Path of Building team.
