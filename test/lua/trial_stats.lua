-- Fast-path trial stats vs the OnFrame path: build/native/pobcalc test/lua/trial_stats.lua <code-file> <export|all>
-- For a handful of Config inputs, sets the input and takes the player output both ways (autoconfig.fastStats with
-- slowTrials off, then on = a full OnFrame recalculation) and prints one JSON line per trial with every numeric
-- output of each. test/autoconfig.test.mjs compares them (test/compare.mjs sameValue).
local root = pobhost.getcwd()
local calc = dofile(root .. "/lua/calc.lua")
local ac = calc.autoconfig
local file, mode = arg[1], arg[2] or "export"
local f = assert(io.open(file, "rb"))
local text = f:read("*a")
f:close()
io.stdout:write(calc.init({ vendor = root .. "/vendor/pob2" }), "\n")
local json = require("dkjson") -- on package.path once calc.init has set it
if not text:find("^%s*<") then
	local compact = text:gsub("%s", ""):gsub("^%?+", ""):gsub("%?+$", "")
	local raw = require("base64").decode((compact:gsub("-", "+"):gsub("_", "/")))
	text = assert(pobhost.inflate(raw))
end
local res = json.decode(calc.calc(text, false, { fullDps = mode }))
assert(not res.error, res.error)

local function numbers(o)
	local t = {}
	for k, v in pairs(o) do
		if type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge then t[k] = v end
	end
	return t
end

local ct = build.configTab
local trials = {
	{ "(as loaded)", nil, nil },
	{ "conditionEnemyShocked", "conditionEnemyShocked", true },
	{ "usePowerCharges", "usePowerCharges", true },
	{ "multiplierRage", "multiplierRage", 30 },
	{ "multiplierCombo", "multiplierCombo", 10 },
	{ "enemyIsBoss", "enemyIsBoss", "Pinnacle" },
	{ "conditionHaveEnergyShield", "conditionHaveEnergyShield", true },
	{ "conditionBeenHitRecently off", "conditionBeenHitRecently", false },
}
for _, t in ipairs(trials) do
	local label, key, value = t[1], t[2], t[3]
	local old = key and ct.input[key]
	if key then ct.input[key] = value end
	ac.slowTrials = false
	local fast, ferr = ac.fastStats({ strip = tostring }, true)
	ac.slowTrials = true
	local slow, serr = ac.fastStats({ strip = tostring }, true)
	ac.slowTrials = false
	local fastNums, slowNums = fast and numbers(fast), slow and numbers(slow)
	if key then ct.input[key] = old end
	io.stdout:write(json.encode({ label = label, mode = mode, fast = fastNums, slow = slowNums, fastError = ferr, slowError = serr }), "\n")
end
