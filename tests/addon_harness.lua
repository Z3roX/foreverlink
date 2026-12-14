-- Runs ForeverLink.lua against stubbed WoW APIs and prints every line the
-- sinks would write, so tests/test_pipeline.py can feed them to the parser.
-- Usage: luajit tests/addon_harness.lua addon/ForeverLink/ForeverLink.lua [scenario]
local path, scenario = arg[1], arg[2] or "basic"
local lines = {}
local handlers, timers, createdFrames = {}, {}, {}
local now = 1796400000

local function chatFrame(name, shown)
  return {
    name = name,
    IsShown = function() return shown end,
    AddMessage = function(self, text) lines[#lines + 1] = text end,
    RemoveMessagesByPredicate = function() end,
  }
end
DEFAULT_CHAT_FRAME = chatFrame("ChatFrame1", true)
ChatFrame1 = DEFAULT_CHAT_FRAME
ChatFrame10 = chatFrame("ChatFrame10", false)
NUM_CHAT_WINDOWS = 10
UIParent = {}
SlashCmdList = {}
LOOT_ITEM_SELF = "You receive loot: %s."
LOOT_ITEM_PUSHED_SELF = "You receive item: %s."
LOOT_ITEM_CREATED_SELF = "You create: %s."
YOU_LOOT_MONEY = "You loot %s."
LOOT_MONEY_SPLIT = "Your share of the loot is %s."
GOLD_AMOUNT, SILVER_AMOUNT, COPPER_AMOUNT = "%d Gold", "%d Silver", "%d Copper"
ChatFontNormal = {}
function CreateFrame(kind, name)
  if kind == "GameTooltip" then
    if scenario == "legacy-state-apis" then error("Tooltip unavailable") end
    local f = {}
    function f:SetOwner(_, anchor) assert(anchor == "ANCHOR_NONE") end
    function f:Hide() end
    function f:ClearLines() self.count = 0 end
    function f:NumLines() return self.count end
    local function setLines(self, lines)
      self.count = #lines
      for i, line in ipairs(lines) do
        local green = line:sub(1, 1) == "+"
        _G[name .. "TextLeft" .. i] = {
          GetText = function() return line end,
          GetTextColor = function() return green and 0 or 1, 1, green and 0 or 1 end,
        }
      end
    end
    function f:SetInventoryItem(unit, slot)
      assert(unit == "player")
      if slot == 11 then
        setLines(self, {"Fixture Belt", "Equip: Improves your chance to hit with ranged weapons by 1.0%.",
          "Equip: Improves your chance to hit with spells by 1%.", "(2) Set: Improves your chance to hit by 2%."})
      elseif slot == 2 then
        setLines(self, {"Fixture Necklace", "Soulbound", "+3 Stamina", "+7 Fixture Agility", "Durability 30 / 40"})
      else
        setLines(self, {})
      end
    end
    function f:SetHyperlink(link)
      assert(link:find("item:15411:0:0", 1, true), "only the enchant field should change")
      setLines(self, {"Fixture Necklace", "Binds when equipped", "+3 Stamina", "Durability 40 / 40"})
    end
    return f
  end
  local f = { events = {} }
  createdFrames[#createdFrames + 1] = f
  function f:RegisterEvent(e) self.events[e] = true end
  function f:SetScript(_, fn) handlers[#handlers + 1] = fn end
  function f:SetSize() end
  function f:SetMaxLines() end
  function f:SetFontObject() end
  function f:Hide() end
  function f:AddMessage(text) lines[#lines + 1] = text end
  return f
end
function time() return now end
function print(...) end
function ConsoleEcho(text) lines[#lines + 1] = text end
C_Log = { LogMessage = function(text) if text:sub(1,4) ~= "FLKP" then lines[#lines + 1] = text end end }
local chatLogging = false
function LoggingChat(v) if v ~= nil then chatLogging = v end return chatLogging end
function LoggingCombat() return false end
function GetBuildInfo() return "1.6.0", "99999", "Nov 25 2026", 16001 end
function UnitFullName() return "Hunterx", "Dawnbringer" end
function GetRealmName() return "Dawnbringer" end
function UnitClass() return "Hunter", "HUNTER" end
function UnitLevel() return 58 end
function UnitXP() return 100 end
function UnitXPMax() return 1000 end
function UnitName() return "Hunterx" end
function GetMoney() return 123456 end
function GetRealZoneText() return "Stranglethorn Vale" end
function GetSubZoneText() return "" end
function GetInstanceInfo() return "Stranglethorn Vale", "none", 0, "", 5, 0, false, 0 end
function IsInInstance() return false, "none" end
function InCombatLockdown() return false end
FACTION_STANDING_LABEL5 = "友善"
FACTION_STANDING_LABEL6 = "尊敬"
local factions = {
  { "联盟", "", 6, 9000, 21000, 12000, false, false, true, false, false, false, false, 469 },
  { "暴风城", "", 6, 9000, 21000, 15000, false, false, false, false, false, false, true, 72 },
  { "海加尔山", "", 5, 3000, 9000, 4200, false, false, true, false, true, false, false, 9001 },
  { "其他", "", 4, 0, 3000, 0, false, false, true, true, false, false, false, nil },
}
function GetNumFactions() return #factions end
function GetFactionInfo(i) return unpack(factions[i]) end
-- Classic Era style: GetTalentTabInfo returns id first; two talent groups (dual spec).
local trees = { { "野兽控制", { { "狂野怒火", 7, 2, 1, 1 }, { "凶暴", 2, 2, 5, 5 } } }, { "射击", { { "致命射击", 2, 3, 5, 5 } } }, { "生存", {} } }
-- Pet talents (WotLK-style isPet argument): one synthetic tree. legacy-state-apis ignores the pet argument,
-- which must not report the player's own talents as the pet's.
local petTrees = { { "Ferocity", { { "Fixture Cobra Reflexes", 1, 1, 2, 2 }, { "Fixture Dive", 2, 2, 0, 1 } } } }
local function treesFor(pet) return (pet and scenario ~= "legacy-state-apis") and petTrees or trees end
function GetNumTalentTabs(_, pet) return #treesFor(pet) end
function GetTalentTabInfo(tab, _, pet) return 360 + tab, treesFor(pet)[tab][1], "", "", 0 end
function GetNumTalents(tab, _, pet) return #treesFor(pet)[tab][2] end
function GetTalentInfo(tab, i, _, pet, group)
  local t = treesFor(pet)[tab][2][i]
  return t[1], "", t[2], t[3], group == 2 and 0 or t[4], t[5]
end
if scenario ~= "legacy-state-apis" then function GetPetTalentPoints() return 3 end end
function GetActiveTalentGroup() return 1 end
function GetNumTalentGroups() return 2 end
function UnitCharacterPoints() return 0 end
-- Class talents in one trait tree (config 88, tree 950): three clusters of columns.
local classNodes = {
  [11] = { ranksPurchased = 5, maxRanks = 5, posX = 1000, posY = 100, name = "凶暴" },
  [12] = { ranksPurchased = 1, maxRanks = 1, posX = 1300, posY = 700, name = "狂野怒火" },
  [13] = { ranksPurchased = 5, maxRanks = 5, posX = 5000, posY = 100, name = "致命射击" },
  [14] = { ranksPurchased = 0, maxRanks = 3, posX = 9000, posY = 100, name = "生存本能" },
}
if scenario == "traits" then
  GetNumTalentTabs = nil
  C_ClassTalents = { GetActiveConfigID = function() return 88 end }
end
C_Traits = {
  GetConfigsByType = function(kind) return kind == 3 and { 77 } or {} end,
  GetConfigInfo = function(cid) return cid == 88 and { treeIDs = { 950 } } or { treeIDs = { 1187, 1118 } } end,
  GetTreeNodes = function(tid) return tid == 950 and { 11, 12, 13, 14 } or tid == 1187 and { 1, 2 } or {} end,
  GetNodeInfo = function(cid, nid)
    if cid == 88 then local n = classNodes[nid]; return { ranksPurchased = n.ranksPurchased, maxRanks = n.maxRanks, posX = n.posX, posY = n.posY, entryIDs = { 1000 + nid } } end
    return ({ [1] = { ranksPurchased = 2, maxRanks = 5, posX = 2400, posY = 1750, conditionIDs = {} },
    [2] = { ranksPurchased = 0, maxRanks = 1, posX = 4200, posY = 1750, conditionIDs = { 5 }, activeEntry = { entryID = 50 } } })[nid] end,
  GetConditionInfo = function() return { spentAmountRequired = 5 } end,
  GetEntryInfo = function(_, eid) return { definitionID = eid > 1000 and eid or 60 } end,
  GetDefinitionInfo = function(def) if def > 1000 then return { overrideName = classNodes[def - 1000].name, spellID = 2000 + def } end return { spellID = 1234 } end,
  GetTreeCurrencyInfo = function(cid, tid, excludeStaged)
    assert(cid == 77 and tid == 1187 and excludeStaged == false)
    return { {traitCurrencyID = 3820, quantity = 12, maxQuantity = 51},
      {traitCurrencyID = 4225, quantity = 6, spent = 2, maxQuantity = 8} }
  end,
}
if scenario == "legacy-state-apis" then
  local nodeInfo = C_Traits.GetNodeInfo
  C_Traits.GetConfigInfo = function() return {treeIDs = {1188, 1118, 1187, 1189}} end
  C_Traits.GetTreeNodes = function(tid) return ({[1187] = {1, 2}, [1188] = {3}, [1189] = {4}})[tid] end
  C_Traits.GetNodeInfo = function(cid, nid)
    if nid >= 3 then return {ranksPurchased = nid - 2, maxRanks = 3, conditionIDs = true, entryIDs = {50}} end
    return nodeInfo(cid, nid)
  end
  C_Traits.GetEntryInfo = function() error("spell info unavailable") end
  C_Traits.GetTreeCurrencyInfo = function(_, tid)
    if tid == 1187 then error("currency unavailable for this tree") end
    return {false, {traitCurrencyID = 4225, quantity = 4, maxQuantity = 10}}
  end
end
C_Spell = { GetSpellInfo = function() return { name = "商人好价" } end, GetSpellDescription = function() return "出售给商人的价格提高 2%。" end }
local dialog = "Creature-0-1465-0-2105-40833-0000ABCD"
function UnitGUID(unit) if unit == "npc" then return dialog end end
C_GossipInfo = { GetAvailableQuests = function() return { { questID = 93127, title = "x" } } end }
if scenario == "basic" then C_DateAndTime = { GetSecondsUntilWeeklyReset = function() return 3600 end } end
function GetQuestID() return 92533 end
function GetInventoryItemID(_, slot)
  return ({ [0] = 3030, [2] = 15411, [11] = 19325, [15] = scenario == "basic" and 10249 or nil })[slot]
end
local combat = false
local attackPower, durability = 800, 35
petOut, clawAutocast = true, true
if scenario ~= "no-state-apis" then
  function InCombatLockdown() return combat end
  function UnitExists(unit) return unit == "pet" and petOut end
  function UnitRangedAttackPower() return attackPower, 35, -10 end
  function UnitAttackPower() return 400, 20, -5 end
  function GetRangedCritChance() return 21.5 end
  function GetCritChance() error("API is restricted") end
  function GetHitModifier() return 4 end
  if scenario == "basic" then function GetRangedHitModifier() return 5.25 end end
  function UnitRangedDamage() return 2.8, 150, 200 end
  function UnitAttackSpeed() return 2.6, 1.8 end
  function UnitStat(_, i) return 100, 100 + i * 2 end
  function UnitArmor() return 2000, 2300, 300, 0 end
  function UnitResistance(_, i) return 10, 10 + i end
  function UnitHealthMax(unit) return unit == "pet" and 2400 or 3500 end
  function UnitPowerMax() return 2100 end
  CR_HIT_RANGED = 7
  function GetCombatRatingBonus(index) assert(index == CR_HIT_RANGED); return 2.5 end
  function GetInventoryItemLink(_, slot)
    return ({ [2] = "|Hitem:15411:1503:0|h[Neck]|h", [11] = "|Hitem:19325::0:0:0:0:0:42|h[Ring]|h",
      [15] = scenario == "basic" and "|Hitem:10249::::::-15:42|h[大师披风 of the Monkey]|h" })[slot]
  end
  function GetInventoryItemDurability(slot)
    assert(type(slot) == "number", "durability API requires an inventory slot")
    if slot == 2 then return durability, 40 end
  end
  function GetRepairAllCost() return 250, true end
  function UnitCreatureFamily() return "Cat" end
  function UnitName(unit) return unit == "pet" and "Testcat" or "Hunterx" end
  function GetPetHappiness() return 3, 125, 100 end
  function GetPetLoyalty() return "Best Friend" end
  function GetPetTrainingPoints() return 150, 20 end
  function GetTime() return 100 end
  C_UnitAuras = { GetAuraDataByIndex = function(unit, i)
    assert(unit == "player")
    if i == 1 then return {name = "Mongoose", spellId = 17538, expirationTime = 300} end
  end }
  if scenario == "legacy-state-apis" then
    C_UnitAuras = nil
    function UnitBuff(unit, i)
      assert(unit == "player")
      if i == 1 then return "Mongoose", "Rank 1", "icon", 1, nil, 600, 300, "player", nil, nil, 17538 end
    end
  end
  function GetBindLocation() return "Darnassus" end
  C_CurrencyInfo = {
    GetCurrencyListSize = function() return 2 end,
    GetCurrencyListInfo = function(i)
      if i == 1 then return {name = "Tokens", isHeader = true} end
      return {name = "Badge", currencyID = 7, quantity = 3}
    end,
  }
  if scenario == "legacy-state-apis" then
    C_CurrencyInfo = nil
    function GetCurrencyListSize() return 2 end
    function GetCurrencyListInfo(i)
      if i == 1 then return "Tokens", true, true end
      return "Badge", false, false, false, true, 3
    end
  end
end
C_Item = { GetItemInfo = function(id)
  if type(id) == "string" then id = tonumber(id:match("item:(%d+)")) end
  if scenario == "basic" and id == 10249 then return "大师披风", nil, 1, 25, 1, "", "", 1, "INVTYPE_CLOAK", 0, 50, 4, 1 end
  if id and id ~= 3030 then return "Item" .. id, nil, 1, ({ [10249] = 25 })[id], 1, "", "", 20, "", 0, 50, nil, nil, 0 end
end }
local statReads = {}
local function fixtureItemStats(link)
  assert(type(link) == "string" and link:find("|Hitem:", 1, true), "stats require the original item link")
  statReads[link] = (statReads[link] or 0) + 1
  local suffix = link:match(":(%-?%d+):42|h")
  if suffix == "-15" then return {ITEM_MOD_AGILITY_SHORT = 12, ITEM_MOD_INTELLECT_SHORT = 7, OTHER_FIELD = "discard"} end
  if suffix == "-16" then return {ITEM_MOD_AGILITY_SHORT = 18} end
  if suffix == "-17" then return {ITEM_MOD_AGILITY_SHORT = 21} end
end
local bagCape = "|Hitem:10249::::::-16:42|h[大师披风 of the Falcon]|h"
local bankCape = "|Hitem:10249::::::-17:42|h[大师披风 of the Tiger]|h"
if scenario == "basic" then C_Item.GetItemStats = fixtureItemStats end
if scenario == "bags-forever" then
  GetItemStats = fixtureItemStats
  local itemInfo = C_Item.GetItemInfo
  C_Item.GetItemInfo = function(item)
    if item == bankCape or item == 10249 then return "大师披风", nil, 1, 25, 1, "", "", 1, "INVTYPE_CLOAK", 0, 50, 4, 1, 2, 0, 999 end
    return itemInfo(item)
  end
  C_Item.GetItemSetInfo = function(id) if id == 999 then return "Fixture Set" end end
end
local ringLevelReads = 0
if scenario == "basic" then
  -- The neck reports its effective level, the cloak falls back to GetItemInfo, and the ring
  -- is not cached on the first read.
  C_Item.GetDetailedItemLevelInfo = function(link)
    local id = tonumber(tostring(link):match("item:(%d+)"))
    if id == 15411 then return 63, false, 60 end
    if id == 10249 then error("item level is restricted") end
    if id == 19325 then
      ringLevelReads = ringLevelReads + 1
      if ringLevelReads > 1 then return 60, false, 60 end
    end
  end
end
-- A cave map (mapType 5) inside Winterspring (zone map, mapType 3): coordinates must come from the zone map.
C_Map = {
  GetBestMapForUnit = function() return 9001 end,
  GetMapInfo = function(id) return ({ [9001] = { name = "麦索瑞尔", mapType = 5, parentMapID = 1452 }, [1452] = { name = "冬泉谷", mapType = 3, parentMapID = 1414 } })[id] end,
  GetPlayerMapPosition = function(id) if id == 1452 then return { GetXY = function() return 0.5492, 0.5098 end } end end,
}
local explorationReads, revealed = 0, false
if scenario == "basic" then
  ERR_ZONE_EXPLORED, ERR_ZONE_EXPLORED_XP = "Discovered: %s", "Discovered %1$s: %2$d experience gained"
  C_Map.GetMapArtID = function(mapID)
    if mapID == 1452 then error("map art unavailable") end
    return ({[1411] = 2169, [1412] = 1200, [1413] = 2181, [1416] = 2133, [1444] = 2170, [1447] = 1})[mapID]
  end
  C_MapExplorationInfo = {GetExploredMapTextures = function(mapID)
    if mapID == 1411 then return nil end
    if mapID == 1412 then return {} end
    if mapID == 1413 then return {{fileDataIDs = {1}}} end
    if mapID == 1416 then error("exploration unavailable") end
    assert(mapID == 1444, "called exploration on unmatched map art")
    explorationReads = explorationReads + 1
    local result = {{fileDataIDs = {8078763, 8078764}}, {fileDataIDs = {8078763}}}
    if revealed then result[#result + 1] = {fileDataIDs = {8078745}} end
    return result
  end}
end
local criteriaTimers, timed = 0, {}
C_Timer = { After = function(delay, fn)
  if scenario == "achievement-events" then
    timed[#timed + 1] = { at = now + delay, run = fn }
  else
    timers[#timers + 1] = fn
  end
  if delay == 30 then criteriaTimers = criteriaTimers + 1 end
end, NewTicker = function() end }

local questScenario = {
  basic = {
    { title = "Stranglethorn Vale", isHeader = true },
    { title = "Raptor Mastery | test", questID = 194, level = 40,
      objectives = { { text = "Stranglethorn Raptor slain: 3/10", type = "monster", finished = false, numFulfilled = 3, numRequired = 10 } } },
    { title = "Bloodscalp Insight", questID = 584, level = 41, complete = true,
      objectives = { { text = "Shrunken Head: 1/1", type = "item", finished = true, numFulfilled = 1, numRequired = 1 } } },
  },
  empty = {},
  utf8 = {
    { title = string.rep("Jöe 雪", 200), questID = 7, level = 1,
      objectives = { { text = "Ö: 1/2", type = "item", finished = false, numFulfilled = 1, numRequired = 2 } } },
  },
}
local entries = questScenario[scenario] or questScenario.basic
C_QuestLog = {
  GetNumQuestLogEntries = function() return #entries end,
  GetInfo = function(i) return entries[i] end,
  IsComplete = function(id) for _, e in ipairs(entries) do if e.questID == id then return e.complete or false end end end,
  IsFailed = function() return false end,
  GetQuestObjectives = function(id) for _, e in ipairs(entries) do if e.questID == id then return e.objectives end end end,
}
function GetQuestLogQuestText(i)
  if i == 2 then return "Long description", "Speak to the marshal to receive a disguise." end
  if i == 3 then return "Long description", string.rep("雪", 301) end
end
if scenario == "legacy-state-apis" then
  C_QuestLog = nil
  function GetNumQuestLogEntries() return #entries end
  function GetQuestLogTitle(i)
    local e = entries[i]
    return e.title, e.level, nil, e.isHeader, nil, e.complete and 1, nil, e.questID
  end
  function GetNumQuestLeaderBoards(i) return #(entries[i].objectives or {}) end
  function GetQuestLogLeaderBoard(i, logIndex)
    local o = entries[logIndex].objectives[i]
    return o.text, o.type, o.finished
  end
end
function GetProfessions() return 1, nil, nil, 2, 3 end
local profs = { { "Alchemy", 150, 225, 171 }, [2] = { "Fishing", 75, 150, 356 }, [3] = { "Cooking", 120, 150, 185 } }
function GetProfessionInfo(i) local p = profs[i] return p[1], "", p[2], p[3], 0, 0, p[4], 0 end
function GetNumSkillLines() return 2 end
function GetSkillLineInfo(i)
  if i == 1 then return "Riding", false, false, 75, 0, 0, 150 end
  return "Unrelated", false, false, 250, 0, 0, 300
end
if scenario ~= "no-state-apis" then
  function GetActionInfo(slot)
    if slot == 1 then return "spell", 75 end
    if slot == 120 then return "macro", 121 end
  end
  function GetNumMacros() return 1, 1 end
  SLASH_CAST2 = "/施放"
  function GetMacroInfo(i)
    if i == 1 then return "Shot", 42, "/cast Auto Shot\n/whisper PrivateOther secret" end
    if i == 121 then return "Trap", 43, "/施放 [@PrivateOther] Freezing Trap" end
  end
  function GetSpellInfo(id) return ({[75] = "Auto Shot", [3044] = "Arcane Shot", [14281] = "Arcane Shot"})[id] end
  function GetNumSpellTabs() return 1 end
  function GetSpellTabInfo() return "Marksmanship", 1, 0, 3 end
  -- Pet book entries carry the action state in the high byte: 0x07 command, 0xC1/0x81 spell, 0x01 passive.
  local petBook = { { "Attack", nil, 0x07000002 }, { "Fixture Bite", "Rank 3", 0xC1000000 + 17253 },
    { "Fixture Claw", "Rank 4", 0x81000000 + 3009 }, { "Fixture Stamina", "Rank 2", 0x01000000 + 4188 } }
  function HasPetSpells() if petOut then return #petBook, "HUNTER" end end
  function GetSpellBookItemInfo(i, book)
    if book == "pet" then return "PETACTION", petBook[i][3] end
    return "SPELL", ({75, 3044, 14281})[i]
  end
  function GetSpellBookItemName(i, book)
    if book == "pet" then return petBook[i][1], petBook[i][2] end
    return GetSpellInfo(({75, 3044, 14281})[i]), ({"", "Rank 1", "Rank 2"})[i]
  end
  -- Older layout: name, subtext, texture, isToken, isActive, autoCastAllowed, autoCastEnabled.
  function GetPetActionInfo(i)
    if not petOut then return end
    if i == 1 then return "PET_ACTION_ATTACK", nil, "Interface\\Icons\\Attack", true, false, false, false end
    if i == 2 then return "Fixture Bite", "Rank 3", "Interface\\Icons\\Bite", false, false, true, true end
    if i == 3 then return "Fixture Claw", "Rank 4", "Interface\\Icons\\Claw", false, false, true, clawAutocast end
  end
  if scenario == "pet-modern" then
    HasPetSpells, GetSpellBookItemInfo, GetSpellBookItemName = nil, nil, nil
    Enum = { SpellBookSpellBank = { Player = 0, Pet = 1 }, SpellBookItemType = { Spell = 1, PetAction = 3 },
      TraitConfigType = { Combat = 1, Generic = 3, PetTalents = 9 } }
    local modernBook = { { itemType = 3, actionID = 0x07000002, name = "Attack" },
      { itemType = 3, spellID = 17253, actionID = 0xC1000000 + 17253, name = "Fixture Bite" },
      { itemType = 3, spellID = 4188, name = "Fixture Stamina", isPassive = true } }
    C_SpellBook = {
      HasPetSpells = function() if petOut then return #modernBook, "HUNTER" end end,
      GetSpellBookItemInfo = function(i, bank) assert(bank == 1, "pet bank expected"); return modernBook[i] end,
    }
    C_Spell.GetSpellSubtext = function(id) return ({ [17253] = "Rank 3", [4188] = "Rank 2" })[id] end
    -- Newer layout: name, texture, isToken, isActive, autoCastAllowed, autoCastEnabled, spellID.
    function GetPetActionInfo(i)
      if not petOut then return end
      if i == 1 then return "PET_ACTION_ATTACK", 132143, true, false, false, false end
      if i == 2 then return "Fixture Bite", 132140, false, false, true, clawAutocast, 17253 end
    end
    -- A pet trait config, if a client exposes one: one purchased node.
    GetNumTalentTabs = function(_, pet) return pet and 0 or #trees end
    local configsByType, configInfo, treeNodes, nodeInfo = C_Traits.GetConfigsByType, C_Traits.GetConfigInfo,
      C_Traits.GetTreeNodes, C_Traits.GetNodeInfo
    C_Traits.GetConfigsByType = function(kind) if kind == 9 then return { 99 } end return configsByType(kind) end
    C_Traits.GetConfigInfo = function(cid) if cid == 99 then return { treeIDs = { 960 } } end return configInfo(cid) end
    C_Traits.GetTreeNodes = function(tid) if tid == 960 then return { 31 } end return treeNodes(tid) end
    C_Traits.GetNodeInfo = function(cid, nid)
      if cid == 99 then return { ranksPurchased = 2, maxRanks = 3, posX = 100, posY = 200, entryIDs = { 1031 } } end
      return nodeInfo(cid, nid)
    end
    local definition = C_Traits.GetDefinitionInfo
    C_Traits.GetDefinitionInfo = function(def)
      if def == 1031 then return { overrideName = "Fixture Spiked Collar", spellID = 61685 } end
      return definition(def)
    end
  end
  if scenario == "modern-loadout" then
    GetNumSpellTabs, GetSpellTabInfo, GetSpellBookItemInfo, GetSpellBookItemName = nil, nil, nil, nil
    Enum = { SpellBookSpellBank = { Player = 0 }, SpellBookItemType = { Spell = 2 } }
    C_SpellBook = {
      GetNumSpellBookSkillLines = function() return 1 end,
      GetSpellBookSkillLineInfo = function() return {name = "Marksmanship", itemIndexOffset = 0, numSpellBookItems = 3} end,
      GetSpellBookItemInfo = function(i)
        local id = ({75, 3044, 14281})[i]
        return {itemType = 2, spellID = id, name = GetSpellInfo(id), subName = ({"", "Rank 1", "Rank 2"})[i]}
      end,
    }
  end
  function GetPVPLifetimeStats() return 120, 0, 6 end
  function GetPVPSessionStats() return 3, 0 end
  function GetPVPYesterdayStats() return 9, 320 end
  function GetPVPThisWeekStats() return 30, 850 end
  function UnitPVPRank() return 9 end
  function GetPVPRankInfo() return "Sergeant", 3 end
  function GetPVPRankProgress() return 0.4 end
  function GetNumCompletedAchievements() return 500, 20 end
  function GetTotalAchievementPoints() return 100 end
  C_PetJournal = { GetNumPets = function() return 100, 5 end }
end
local challengeReads, challengeHave, challengeEarned = 0, 2, false
if scenario == "basic" or scenario == "legacy-state-apis" then
  function GetAchievementInfo(id)
    if id == 684 then error("Older ID is unavailable") end
    if id == 64030 then return id, "Private name", 0, true, 12, 2, 26, "", 0x20000, 0, "", false, false, "Private alt" end
    if id == 62031 then
      challengeReads = challengeReads + 1
      return id, "Private name", 0, challengeEarned, 12, 13, 2026, "", 0x20000, 0, "", false, challengeEarned
    end
    if id == 62012 then return id, "Private name", 0, true, 1, 2, 2026, "", 0, 0, "", false, false end
    if id == 64018 then return "unknown", "Malformed" end
  end
  function GetAchievementNumCriteria(id)
    if id == 62012 then error("Criteria count unavailable") end
    if id == 62031 then return 6 end
  end
  function GetAchievementCriteriaInfo(id, index)
    assert(id == 62031, "completed or unknown challenge criteria read")
    if index == 1 then return "Private criterion", 0, false, challengeHave, 5, "Private name", 0, 0, "", 19213 end
    if index == 2 then return "Private criterion", 0, true, 1, 1 end
    if index == 3 then error("Criterion unavailable") end
    if index == 4 then return "Private criterion", 0, false, "bad quantity", 3 end
  end
end
local achievementScans, achievementEarned, achievementHave, highestCriterion = 0, false, 0, 0
if scenario == "achievement-events" or scenario == "achievement-size" then
  local large = scenario == "achievement-size"
  function GetTime() return now - 1796400000 end
  if large then
    ForeverLinkDB = { sinks = { whisper = true } }
    function SendChatMessage(line) lines[#lines + 1] = line end
  end
  function GetCategoryList()
    achievementScans = achievementScans + 1
    return {1, 2, "bad category"}
  end
  function GetCategoryInfo(cat)
    if cat == 1 then return "Eastern Kingdoms" end
    return ("x"):rep(513)
  end
  function GetCategoryNumAchievements(cat)
    if cat == 1 then return large and 100 or 3 end
    if cat == 2 then return large and 0 or 1 end
    error("Invalid category")
  end
  function GetAchievementInfo(cat, i)
    if cat == 2 then return 901, ("x"):rep(513), 0, false end
    if cat ~= 1 then return end
    if large then return 70000 + i, "Fixture Achievement " .. i, 0, false end
    if i == 1 then return 781, "Explore Stranglethorn Vale", 0, achievementEarned end
    if i == 2 then return 902, "Fixture Earned", 0, true end
    return 903, "Fixture No Criteria", 0, false
  end
  function GetAchievementNumCriteria(id)
    if large then return 100 end
    if id == 903 then error("Fixture criteria API error") end
    return id == 781 and 3 or 0
  end
  function GetAchievementCriteriaInfo(id, i)
    highestCriterion = math.max(highestCriterion, i)
    if large then
      local complete = i <= (id == 70001 and 30 or 36)
      return ("荆"):rep(id == 70002 and 5 or 155) .. i, 0, complete, complete and 1 or 0, 1
    end
    assert(id == 781)
    if i == 1 then return "Zul'Gurub", 0, false, achievementHave, 2 end
    if i == 2 then return "Fixture Complete", 0, true, 1, 1 end
    error("Fixture unreadable criterion")
  end
end
C_Container = {
  GetContainerNumSlots = function(bag) return bag == 0 and (scenario == "basic" and 6 or 4) or bag == 4 and 1 or 0 end,
  GetContainerItemInfo = function(bag, slot)
    if bag == 4 then return { itemID = 3030, stackCount = 70 } end
    local items = { { itemID = 2453, stackCount = 7 }, { itemID = 2452, stackCount = 4 }, { itemID = 2453, stackCount = 3 },
      { itemID = 3030, stackCount = 30 }, { itemID = 10249, hyperlink = bagCape }, { itemID = 10249, hyperlink = bagCape } }
    return items[slot]
  end,
}
local hearthClock, hearthBind, hearthReads = 100.6, "Fixture Inn", 0
if scenario == "hearthstone" then
  function GetTime() return hearthClock end
  function GetBindLocation() return hearthBind end
  C_Container.GetItemCooldown = function(id)
    assert(id == 6948)
    hearthReads = hearthReads + 1
    return 95, 65, 1
  end
end
local travelBags, travelEquipped, spellCooldownReads
if scenario:match("^travel%-") then
  travelBags = {6948}
  function GetTime() return hearthClock end
  function GetBindLocation() return hearthBind end
  C_Container.GetContainerNumSlots = function(bag) return bag == 0 and #travelBags or 0 end
  C_Container.GetContainerItemInfo = function(_, slot)
    local id = travelBags[slot]
    if id then return {itemID = id, stackCount = id == 17031 and 2 or 1} end
  end
  local getItemInfo = C_Item.GetItemInfo
  C_Item.GetItemInfo = function(id)
    local names = {[6948] = "Hearthstone", [18984] = "Dimensional Ripper - Everlook", [18986] = "Ultrasafe Transporter: Gadgetzan"}
    if names[id] then return names[id] end
    return getItemInfo(id)
  end
  C_Container.GetItemCooldown = function(id)
    if id == 6948 then return 0, 0, 1 end
    if id == 18984 then return 90, 132, 1 end
  end
  function GetItemCooldown(id) if id == 18986 then return 0, 0, 1 end end
end
if scenario == "travel-engineer" then
  travelBags, travelEquipped = {18986, 260822}, 18984
  local inventoryItemID = GetInventoryItemID
  function GetInventoryItemID(unit, slot)
    if slot == 13 then return travelEquipped end
    return inventoryItemID(unit, slot)
  end
  function GetInventoryItemCooldown(unit, slot)
    assert(unit == "player" and slot == 13)
    if travelEquipped == 18986 then return 110.6, 30, 1 end
    return 0, 0, 1
  end
elseif scenario == "travel-mage" then
  travelBags, spellCooldownReads = {17031}, 0
  Enum = {SpellBookSpellBank = {Player = 0, Pet = 1}, SpellBookItemType = {Spell = 1, FutureSpell = 2, Flyout = 4}}
  local book = {
    {itemType = 4, actionID = 101},
    {itemType = 1, spellID = 1297659, name = "Teleport: Dalaran"},
    {itemType = 2, spellID = 11419, name = "Portal: Darnassus"},
  }
  C_SpellBook = {
    GetNumSpellBookSkillLines = function() return 1 end,
    GetSpellBookSkillLineInfo = function() return {name = "Arcane", itemIndexOffset = 0, numSpellBookItems = #book} end,
    GetSpellBookItemInfo = function(slot, bank) if bank == 0 then return book[slot] end end,
  }
  function GetFlyoutInfo(id) if id == 101 then return "Travel", "", 3, true end end
  function GetFlyoutSlotInfo(id, slot)
    assert(id == 101)
    return unpack(({ {3561, 3561, true, "Teleport: Stormwind"}, {11416, 11416, true, "Portal: Ironforge"},
      {3567, 3567, false, "Teleport: Orgrimmar"} })[slot])
  end
  C_Spell.GetSpellCooldown = function(id)
    assert(id == 3561 or id == 11416 or id == 1297659, "unexpected spell cooldown query")
    spellCooldownReads = spellCooldownReads + 1
    if id == 3561 then return {startTime = 100, duration = 12, isEnabled = true} end
    if id == 11416 then return {startTime = 0, duration = 0, isEnabled = true} end
  end
  function GetSpellCooldown(id) if id == 1297659 then return 0, 0, 1 end end
elseif scenario == "travel-shaman" or scenario == "travel-druid" then
  local id, name = 556, "Astral Recall"
  if scenario == "travel-druid" then id, name = 18960, "Teleport: Moonglade" end
  local spellbookItem, spellbookName = GetSpellBookItemInfo, GetSpellBookItemName
  function GetSpellTabInfo() return "Travel", 1, 0, 1 end
  function GetSpellBookItemInfo(i, book)
    if book == "pet" then return spellbookItem(i, book) end
    return "SPELL", id
  end
  function GetSpellBookItemName(i, book)
    if book == "pet" then return spellbookName(i, book) end
    return name
  end
  function GetSpellCooldown(spell) if spell == id then return 0, 0, 1 end end
end
-- Container layouts. Forever: reagent bag after the four bags, then numbered character bank tabs and no
-- legacy bank container. Classic Era: bank container -1 plus six bank bags after the four bags.
local containers
if scenario == "bags-forever" then
  Enum = Enum or {}
  Enum.BagIndex = { Backpack = 0, Bag_1 = 1, Bag_2 = 2, Bag_3 = 3, Bag_4 = 4, ReagentBag = 5, Keyring = -2 }
  for i = 1, 9 do Enum.BagIndex["CharacterBankTab_" .. i] = 5 + i end
  NUM_BAG_SLOTS, NUM_BANKBAGSLOTS = 4, nil
  containers = { [0] = { { itemID = 2453, stackCount = 7 } }, [5] = { { itemID = 8831, stackCount = 12 } },
    [6] = { { itemID = 4306, stackCount = 20 } }, [14] = { { itemID = 13463, stackCount = 3 },
      { itemID = 10249, hyperlink = bankCape } },
    [-1] = { { itemID = 9999, stackCount = 1 } }, [-2] = { { itemID = 9998, stackCount = 1 } } }
elseif scenario == "bags-era" then
  NUM_BAG_SLOTS, NUM_BANKBAGSLOTS = 4, 6
  containers = { [0] = { { itemID = 2453, stackCount = 7 } }, [4] = { { itemID = 3030, stackCount = 70 } },
    [-1] = { { itemID = 4306, stackCount = 20 } }, [5] = { { itemID = 8831, stackCount = 12 } },
    [10] = { { itemID = 13463, stackCount = 3 } }, [11] = { { itemID = 9999, stackCount = 1 } } }
end
local bankOpen = false
if containers then
  C_Container = {
    GetContainerNumSlots = function(bag)
      local firstBankBag = scenario == "bags-era" and 5 or 6
      if (bag == -1 or bag >= firstBankBag) and not bankOpen then return 0 end -- the bank reads only while open
      return containers[bag] and #containers[bag] or 0
    end,
    GetContainerItemInfo = function(bag, slot) return containers[bag] and containers[bag][slot] end,
  }
end
function GetNumSavedInstances() return 0 end
local ahPrices = { [2453] = 120, [2452] = 85, [3827] = 900 }
local owned, queries = true, 0
local legacy = scenario == "sales-legacy"
local soldRows = scenario == "sales" or legacy
if soldRows then
  ERR_AUCTION_SOLD_S = legacy and "A buyer has been found for your auction of %s." or "（已售出）%1$s。"
  function C_Item.GetItemNameByID(id) return ({[3827] = "Potion", [2453] = "Bruiseweed"})[id] end
end
if legacy then
  function GetNumAuctionItems(kind) assert(kind == "owner"); return owned and 2 or 0 end
  function GetAuctionItemInfo(kind, i)
    assert(kind == "owner")
    if i == 2 then
      return "Bruiseweed", nil, 3, nil, nil, nil, nil, nil, nil, 900, 700, "PrivateBidder", nil, nil, nil, 1, 2453
    end
    return "Potion", nil, 2, nil, nil, nil, nil, nil, nil, 1000, nil, "PrivateBidder", nil, nil, nil, 0, 3827
  end
  function GetAuctionItemTimeLeft() return 3 end
elseif scenario == "sales" or scenario == "sales-query" then
  Enum = {AuctionStatus = {Active = 0, Sold = 1}}
  C_AuctionHouse = {
    QueryOwnedAuctions = function() queries = queries + 1 end,
    GetNumOwnedAuctions = function() return owned and (soldRows and 2 or 1) or 0 end,
    GetOwnedAuctionInfo = function(i)
      if i == 2 then
        return {auctionID = 12, itemKey = {itemID = 2453}, quantity = 3, buyoutAmount = 900, bidAmount = 700,
          status = Enum.AuctionStatus.Sold, bidder = "PrivateBidder"}
      end
      -- This client reports the whole auction's buyout, not a unit price (arrows: 1400 for 75600 copper).
      return {auctionID = 11, itemKey = {itemID = 3827}, quantity = 2, buyoutAmount = 1000, status = Enum.AuctionStatus.Active,
        timeLeftSeconds = 18000, bidder = "PrivateBidder"}
    end,
  }
end
if scenario == "sales" then
  AUCTION_EXPIRED_MAIL_SUBJECT = "Auction expired: %s"
  AUCTION_REMOVED_MAIL_SUBJECT = "Auction cancelled: %1$s."
  function GetInboxNumItems() return 6 end
  function GetInboxHeaderInfo(i)
    local subject = (i == 2 or i == 3) and "Auction expired: Bruiseweed"
      or i == 5 and "Auction cancelled: Potion." or "Other subject"
    return nil, nil, i == 3 and "PrivateSender" or "Auction House", subject,
      i == 1 and 960 or 0, 0, 30 - (now - 1796403611) / 86400, 1, false, false, false, i == 3
  end
  function GetInboxInvoiceInfo(i)
    if i == 1 then return "seller", "Potion", "PrivateBuyer", 1000, 1000, 10, 50, nil, nil, nil, 2 end
    if i == 4 then return "buyer", "Other item", "PrivateSeller", 200, 200 end
    if i == 6 then return "seller_temp_invoice", "Bruiseweed", "PrivateBuyer", 700, 900, 30, 35, nil, nil, nil, 3 end
  end
  function C_Item.GetItemInfoInstant(name) return ({Potion = 3827, Bruiseweed = 2453})[name] end
  function GetInboxItem(i, slot)
    if slot ~= 1 then return end
    if i == 2 or i == 3 then return "Bruiseweed", 2453, nil, 3 end
    if i == 5 then return "Potion", 3827, nil, 2 end
  end
end
local mailReads = 0
if scenario == "mail" then
  -- Synthetic inbox: 60 letters, 50 visible. An alt of this account logged in earlier with ForeverLink.
  ForeverLinkDB = { last = { player = { t = now - 3600, owner = "Altx-Dawnbringer", body = "{}" } } }
  AUCTION_EXPIRED_MAIL_SUBJECT = "Auction expired: %s"
  AUCTION_SOLD_MAIL_SUBJECT = "Auction successful: %s"
  AUCTION_WON_MAIL_SUBJECT = "Auction won: %s"
  ATTACHMENTS_MAX_RECEIVE = 12
  local inbox = {
    { sender = "PrivatePlayerSender", subject = "PrivateSubjectLine", money = 500, days = 12.5, canReply = true,
      items = { { "Linen Cloth", 2589, 20 } } },
    { sender = "Altx", subject = "PrivateAltSubject", days = 29.4, canReply = true, items = { { "Fixture Ore", 2771, 10 } } },
    { sender = "Fixture Auction House", subject = "Auction expired: Mechanical Yeti", days = 1.5,
      items = { { "Mechanical Yeti", 21277, 1 }, [3] = { "Mechanical Yeti", 21277, 1 } } },
    { sender = "Fixture Auction House", subject = "Auction successful: Fixture Potion", money = 960, days = 29 },
    { sender = "Fixture Herald", subject = "PrivateSystemSubject", days = 2.25, legacy = true,
      items = { { "Fixture Gift", 9001, 2 } } },
    { sender = "PrivatePlayerSender", subject = "PrivateSubjectLine", days = 3, canReply = true, cod = 5000,
      returned = true, items = { { "Fixture Unknown", nil, 1 } } },
    { sender = "Fixture Auction House", subject = "Auction won: Essence", days = 29.5,
      items = { { "Fixture Essence", 11174, 2 } } },
    { sender = "Fixture Auction House", subject = "Auction won: Dust", days = 28,
      items = { { "Fixture Dust", 11176, 1 } } },
    { sender = "PrivatePlayerSender", subject = "Auction won: Fake", days = 29, canReply = true,
      items = { { "Fixture Fake", 5555, 1 } } },
  }
  for i = #inbox + 1, 50 do inbox[i] = { sender = "PrivatePlayerSender", subject = "PrivateSubjectLine", days = 20, canReply = true } end
  function GetInboxNumItems() return 50, 60 end
  function GetInboxHeaderInfo(i)
    mailReads = mailReads + 1
    local m = inbox[i]
    return nil, nil, m.sender, m.subject, m.money or 0, m.cod or 0, m.days, m.items and true or nil, false,
      m.returned or false, false, m.canReply or false, false
  end
  function GetInboxInvoiceInfo(i)
    if i == 4 then return "seller", "Fixture Potion", "PrivateBuyer", 1000, 1000, 10, 50 end
    if i == 7 then return "buyer", "Fixture Essence", "PrivateSeller", 1234, 4000, 0, 0, nil, nil, nil, 2 end
  end
  function GetInboxItem(i, slot)
    local row = inbox[i].items and inbox[i].items[slot]
    if not row then return end
    if inbox[i].legacy then return row[1], 133784, row[3], 1, true end -- older order: no item ID
    return row[1], row[2], 133784, row[3], 1, true
  end
  function GetInboxItemLink(i, slot)
    local row = inbox[i].items and inbox[i].items[slot]
    if row and row[2] then return "|cffffffff|Hitem:" .. row[2] .. "::::::::60:::::|h[" .. row[1] .. "]|h|r" end
  end
  function GetInboxText() error("mail body read") end
end
Auctionator = { API = { v1 = {
  GetAuctionPriceByItemID = function(_, id) return ahPrices[id] end,
  GetAuctionAgeByItemID = function(_, id) return 0 end,
} } }
local recipeReads = 0
C_TradeSkillUI = {
  GetAllRecipeIDs = function()
    assert(not combat, "Recipe enumeration in combat")
    recipeReads = recipeReads + 1
    return { 3171, 9999 }
  end,
  GetRecipeInfo = function(id) return { name = id == 3171 and "Mana Potion" or "Unknown", learned = id == 3171 } end,
  GetBaseProfessionInfo = function() return { professionName = scenario == "utf8" and "First Aid" or "Alchemy", skillLevel = 150, maxSkillLevel = 225, professionID = 171 } end,
  GetRecipeSchematic = function() return { outputItemID = 3827, quantityMin = 1, quantityMax = 1,
    -- The second count is unreadable in the schematic; the reagent-info API still has it.
    reagentSlotSchematics = { { quantityRequired = 1, reagents = { { itemID = 2453 } } }, { reagents = { { itemID = 2452 } } } } } end,
  GetRecipeNumReagents = function() return 2 end,
  GetRecipeReagentInfo = function(_, i) return "Reagent", 0, 1, 99 end,
  GetRecipeReagentItemLink = function(_, i) return ({ "|Hitem:2453::|h[a]|h", "|Hitem:2452::|h[b]|h" })[i] end,
}

if scenario == "no-state-apis" then GetBuildInfo, IsInInstance, C_Traits = nil, nil, nil end
local bagNameCached, bagNameReads = false, 0
local honor, pvpRank, onHonorShow
if scenario == "pvp-location" then
  honor, pvpRank = 0, 6
  function UnitPVPRank() return 0 end
  GetPVPRankInfo = nil
  function UnitHonor() return 0 end
  C_MajorFactions = {GetCurrentRenownLevel = function(id) assert(id == 2800); return pvpRank end}
  C_CurrencyInfo.GetCurrencyInfo = function(id) if id == 1792 then return {quantity = honor, maxQuantity = 75000} end end
  function GetInstanceInfo() return "Fixture Depths", "party", 1, "Normal", 5, 0, false, 123 end
  C_Map.GetBestMapForUnit = function() return nil end
end
if scenario == "feedback" then
  -- The legacy API may give an unusable ID while the item link still identifies the slot.
  local inventory = GetInventoryItemID
  GetInventoryItemID = function(unit, slot) return slot == 2 and 0 or inventory(unit, slot) end
  local container = C_Container.GetContainerItemInfo
  C_Container.GetContainerItemInfo = function(bag, slot)
    local row = container(bag, slot)
    if row and row.itemID == 2453 then row.itemID = 9902453 end
    return row
  end
  local itemInfo = C_Item.GetItemInfo
  C_Item.GetItemInfo = function(item) if item ~= 9902453 then return itemInfo(item) end end
  C_Item.GetItemNameByID = function(item)
    if item == 9902453 then
      bagNameReads = bagNameReads + 1
      if bagNameCached then return "测试草药" end
    end
  end
end
-- Threat: the stub fails loudly if the addon asks about any unit pair except the player against target/boss1-4.
local threatClock, threatUnits, threatValues, threatReads = 1000, {}, {}, {}
if scenario == "threat" then
  function GetTime() return threatClock end
  local exists = UnitExists
  function UnitExists(unit) return threatUnits[unit] or exists(unit) end
  function UnitDetailedThreatSituation(unit, mob)
    assert(unit == "player", "read another unit's threat: " .. tostring(unit))
    assert(mob == "target" or tostring(mob):match("^boss[1-4]$"), "unexpected threat unit " .. tostring(mob))
    threatReads[#threatReads + 1] = mob
    local row = threatValues[mob]
    if row == "secret" then error("attempt to compare a secret value") end
    if row then return row[1], row[2], row[3], row[3], 1000 end
  end
end
local chunk = assert(loadfile(path))
local secretText, chatWrites, chatSweeps, secretChecks
if scenario == "secret-chat" then
  secretText = setmetatable({}, {
    __index = function(_, key) error("attempt to index secret chat text: " .. key) end,
  })
  chatWrites, chatSweeps, secretChecks = 0, 0, 0
  local nativeType = type
  -- WoW's type() still reports "string" for a secret string.
  setfenv(chunk, setmetatable({
    type = function(value) return value == secretText and "string" or nativeType(value) end,
  }, { __index = _G }))
  function issecretvalue(value)
    if value ~= secretText then return false end
    secretChecks = secretChecks + 1
    return true
  end
  function DEFAULT_CHAT_FRAME:AddMessage(text)
    chatWrites = chatWrites + 1
    self.last = text
  end
  function DEFAULT_CHAT_FRAME:RemoveMessagesByPredicate(predicate)
    if issecretvalue then assert(not predicate(secretText), "secret chat removed") end
    assert(not predicate("Ordinary chat"), "ordinary chat removed")
    assert(predicate(self.last), "ForeverLink log line not removed")
    chatSweeps = chatSweeps + 1
  end
end
local addon = {}
assert(loadfile((path:gsub("ForeverLink%.lua$", "ExplorationData.lua"))))("ForeverLink", addon)
assert(loadfile((path:gsub("ForeverLink%.lua$", "LegacyChallengeData.lua"))))("ForeverLink", addon)
chunk("ForeverLink", addon)
local function fire(event, ...) for _, h in ipairs(handlers) do h(nil, event, ...) end end
local function drain() while #timers > 0 do local t = table.remove(timers, 1); t() end end
fire("ADDON_LOADED", "ForeverLink")
fire("PLAYER_ENTERING_WORLD")
drain()
if scenario == "replicate" or scenario == "replicate-size" or scenario == "replicate-coverage" then
  local event = "REPLICATE_ITEM_LIST_UPDATE"
  local rows, reads, requests, count, largest, callbacks = {}, 0, 0, 0, 0, 0
  local secret = 987654321
  function issecretvalue(v) return v == secret end
  local function forbidden() requests = requests + 1 end
  C_AuctionHouse = {
    ReplicateItems = forbidden, SendSearchQuery = forbidden, SendBrowseQuery = forbidden,
    QueryOwnedAuctions = function() queries = queries + 1 end,
    GetNumOwnedAuctions = function() return 0 end, GetOwnedAuctionInfo = forbidden,
    GetNumReplicateItems = function() return count end,
    GetReplicateItemInfo = function(i)
      reads = reads + 1
      local row = rows[i + 1]
      if not row then return end
      if row.fail then error("buffer closed") end
      row.reads = (row.reads or 0) + 1
      local ready = row.hidden and secret or row.reads > (row.wait or 0)
      -- Forever returns count, total buyout, itemID and hasAllInfo at 3, 10, 17 and 18.
      return "Fixture", nil, row[2], nil, nil, nil, nil, nil, nil, row[3], nil, "PrivateBidder",
        nil, "PrivateSeller", "PrivateSeller-Full", nil, row[1], ready
    end,
    GetReplicateItemLink = function(i) return rows[i + 1].link end,
  }
  local function step()
    local before = reads
    callbacks = callbacks + 1
    assert(callbacks < 2000, "unbounded replicate retries")
    table.remove(timers, 1)()
    largest = math.max(largest, reads - before)
    assert(largest <= 500, "too many replicate rows in one callback")
  end
  local function finish()
    while #timers > 0 do step() end
    assert(requests == 0, "ForeverLink initiated a market scan, search or browse query")
  end
  local function records()
    local out, chunks, bytes, maxBytes = {}, {}, 0, 0
    for _, line in ipairs(lines) do
      local seq, part, total, chunk = line:match("^FLK1 %S+ (%d+) ahScan (%d+)/(%d+) %d+ (.*)$")
      if seq then
        assert(#chunk <= 1600 and tonumber(total) <= 4096, "companion part limit exceeded")
        assert(not chunk:find("Private", 1, true) and not chunk:find("owner", 1, true))
        chunks[seq] = chunks[seq] or {}
        assert(#chunks[seq] + 1 == tonumber(part))
        table.insert(chunks[seq], chunk)
        bytes, maxBytes = bytes + #chunk, math.max(maxBytes, #chunk)
        if part == total then
          out[#out + 1] = table.concat(chunks[seq])
          chunks[seq] = nil
        end
      end
    end
    assert(next(chunks) == nil, "incomplete wire record")
    assert(not ForeverLinkDB.last.ahScan, "scan persisted in SavedVariables")
    return out, bytes, maxBytes
  end
  local function open(neutral)
    now = now + 10
    GetRealZoneText = function() return neutral and "Tanaris" or "Elwynn Forest" end
    C_Map.GetBestMapForUnit = function() return neutral and 1446 or 1429 end
    local before = queries
    fire("AUCTION_HOUSE_SHOW")
    assert(queries == before, "owned query should wait for the UI")
    finish()
    assert(queries == before + 1, "missing fallback query for the player's own auctions")
  end
  local function close()
    fire("AUCTION_HOUSE_CLOSED")
    finish()
  end
  local function update()
    count = #rows
    fire(event)
  end
  assert(createdFrames[1].events[event], "replicate event not registered")
  if scenario == "replicate-coverage" then
    for _, resolved in ipairs({95, 94}) do
      open(false)
      rows = {}
      -- One listing resolves on the last retry. Each missing listing counts
      -- separately even though all 100 share the same item ID.
      for i = 1, resolved do rows[i] = {701, 2, 200} end
      rows[resolved].wait = 8
      for i = resolved + 1, 100 do rows[i] = {701, 2, 2, wait = 100} end
      update(); close()
      assert(rows[1].reads == 1 and rows[resolved].reads == 9 and rows[100].reads == 9)
      local scans = records()
      assert(#scans == 1, "expected only the 95% capture, got " .. #scans .. " at " .. resolved .. "%")
      assert(scans[1]:find('"unresolved":5', 1, true) and scans[1]:find('[701,100,190,190,100,[[100,190]]]', 1, true))
      assert(ForeverLinkDB.lastAuctionScanAt == 1796400010, "rejected scan advanced the timestamp")
    end
  elseif scenario == "replicate-size" then
    for i = 1, 20000 do rows[i] = {100000 + i, 3, 300000000 + 3 * i} end
    open(true)
    update()
    assert(reads == 0, "event handler read the list synchronously")
    step()
    assert(reads > 0 and reads < count and #records() == 0)
    now = now + 2
    close() -- the client still exposes the same list
    local scans, bytes, maxBytes = records()
    assert(reads == count and #scans == 1 and scans[1]:find('"at":' .. now, 1, true))
    assert(scans[1]:find('"market":"neutral"', 1, true))
    local _, items = scans[1]:gsub("%[%d+,1000%d+,3,3,1000%d+,%[%[", "")
    assert(items == count, "truncated large scan")
    local parts = 0
    for _, line in ipairs(lines) do if line:find(" ahScan ", 1, true) then parts = parts + 1 end end
    io.stderr:write(string.format("%d rows, %d bytes, %d parts, max %d bytes/part, max %d reads/callback\n",
      count, bytes, parts, maxBytes, largest))
  else
    rows = {{101, 1, 90}, {101, 2, 40}, {101, 4, 80}, {101, 3, 30, wait = 1},
      {101, 1, 30}, {101, 1, 40}, {101, 1, 50}, {101, 1, 60}, {102, 2, 15},
      {103, 1, 0}, {104, 2}, {105, 0, 5}, {secret, 2, 2}, {106, secret, 2}, {107, 1, secret},
      {nil, 2, 200, link = "|Hitem:108:0|h[Fixture]|h"}, {110, 2, 100, hidden = true},
      {111, 2, 0, wait = 100}}
    update(); finish()
    assert(reads == 0, "read outside a visit")
    open(false)
    assert(reads == 0, "replayed a stale buffer on open")
    count = secret; fire(event); finish()
    count = 0; fire(event); finish()
    assert(reads == 0)
    update(); fire(event)
    step()
    assert(#records() == 0, "published before pending item data was ready")
    now = now + 1
    finish()
    local scans = records()
    assert(#scans == 1 and rows[4].reads == 2, "missing or repeated scan")
    assert(scans[1] == '{"at":' .. now .. ',"items":[[101,10,3,14,10,[[10,3],[20,6],[30,1],[40,1],[50,1]]],' ..
      '[102,7.5000,2,2,7.5000,[[7.5000,2]]],[108,100,2,2,100,[[100,2]]]],"market":"faction","ref":[]}', scans[1])
    now = now + 1
    rows[1], rows[9] = rows[9], rows[1] -- item data can become ready in a different order
    fire(event); finish()
    assert(#records() == 1, "delayed duplicate update")
    now = now + 901
    rows = {{109, 2, 300}}
    update(); finish(); close()
    assert(#records() == 2, "another full scan in one visit was lost or duplicated")
    -- Losing the buffer, even with a stale count, must never publish the prefix.
    for _, lost in ipairs({"empty", "nil", "error", "pending", "replaced", "reopened"}) do
      open(true)
      rows = {}
      for i = 1, 650 do rows[i] = {110, 1, 100} end
      update(); step()
      fire("AUCTION_HOUSE_CLOSED")
      if lost == "empty" then count = 0
      elseif lost == "nil" then rows = {}
      elseif lost == "error" then rows[650].fail = true
      elseif lost == "replaced" then rows[650] = {111, 2, 200}; fire(event)
      elseif lost == "reopened" then fire("AUCTION_HOUSE_SHOW"); fire("AUCTION_HOUSE_CLOSED")
      else
        for i = 618, 650 do rows[i].wait = 100 end -- 33/650 exceeds 5%
      end
      finish()
      assert(#records() == 2, "partial scan after " .. lost)
    end
    local function batch(at)
      DungeonsForeverProfDB = {prof = {auctionFullScans = {
        done = {c = true, completedAt = at, items = {[201] = {p = 125, q = 4, d = {{120, 4}}}},
          ref = {[202] = {p = secret, q = 2}}},
        pending = {c = false, completedAt = at + 1}, hidden = {c = true, completedAt = secret},
      }}}
    end
    open(true); batch(now); close()
    scans = records()
    assert(#scans == 3 and scans[3]:find('[201,120,4,4,125,[[120,4]]]', 1, true) and not scans[3]:find('202,'))
    open(true); batch(now)
    now = now + 1
    rows = {{203, 5, 500}}
    update(); finish(); close()
    scans = records()
    assert(#scans == 4 and scans[4]:find('[203,100,5,5,100,', 1, true), "older batch beat replicate")
    open(false); update(); finish()
    now = now + 2
    batch(now); close()
    scans = records()
    assert(#scans == 5 and scans[5]:find('[201,120,', 1, true), "newer completed batch lost or emitted twice")
    open(false); batch(now); update(); count = 0; close()
    scans = records()
    assert(#scans == 6 and scans[6]:find('[201,120,', 1, true), "lost fallback after failed read")
    -- Replay the event while JSON is being prepared, then close before the writes finish.
    DungeonsForeverProfDB = nil
    open(false)
    rows = {}
    for i = 1, 1000 do rows[i] = {3000 + i, 1, i} end
    local before = reads
    update()
    while reads - before < count do step() end
    step()
    now = now + 1
    update(); close()
    assert(#records() == 7, "duplicate scan during encoding")
  end
  io.write(table.concat(lines, "\n"), "\n")
  return
end
if scenario == "achievement-size" then
  local body = assert(ForeverLinkDB.last.achievements).body
  assert(#body <= 30 * 1024 and highestCriterion == 100)
  local parts = 0
  for _, line in ipairs(lines) do
    if line:find(" achievements ", 1, true) then parts = parts + 1 end
  end
  assert(parts > 1 and parts <= 160)
  assert(not body:find('"have":', 1, true) and not body:find('"need":', 1, true))
  io.stderr:write("100 open achievements record: " .. #body .. " bytes\n")
  io.write(table.concat(lines, "\n"), "\n")
  return
end
if scenario == "achievement-events" then
  local function advance(seconds)
    now = now + seconds
    while true do
      table.sort(timed, function(a, b) return a.at < b.at end)
      if not timed[1] or timed[1].at > now then return end
      table.remove(timed, 1).run()
    end
  end
  local function body() return assert(ForeverLinkDB.last.achievements).body end
  advance(3)
  assert(achievementScans == 1)
  assert(body():find([[{"category":"Eastern Kingdoms","criteria":[{"have":0,"name":"Zul'Gurub","need":2}],"criteriaTruncated":true,"done":1,"id":781,"name":"Explore Stranglethorn Vale","total":3}]], 1, true))
  assert(body():find([["id":903,"name":"Fixture No Criteria"]], 1, true))
  assert(body():find([["criteria":[],"done":0,"id":901,"total":0]], 1, true))
  assert(not body():find('Fixture Earned', 1, true) and not body():find('Fixture Complete', 1, true))
  for _ = 1, 20 do
    fire("CRITERIA_UPDATE")
    fire("MAP_EXPLORATION_UPDATED")
  end
  achievementHave = 1
  advance(29)
  assert(achievementScans == 1)
  advance(1)
  assert(achievementScans == 2 and body():find('"have":1', 1, true))
  achievementEarned = true
  fire("ACHIEVEMENT_EARNED", 781)
  advance(29)
  assert(achievementScans == 2)
  advance(1)
  assert(achievementScans == 3 and not body():find('"id":781', 1, true))
  fire("MAP_EXPLORATION_UPDATED")
  SlashCmdList.FOREVERLINK("sync")
  assert(achievementScans == 4)
  advance(30)
  assert(achievementScans == 4, "manual sync must satisfy pending refresh")
  fire("PLAYER_ENTERING_WORLD", false, false)
  advance(3)
  assert(achievementScans == 4, "world transitions must not rescan the category list")
  fire("PLAYER_ENTERING_WORLD", false, true)
  advance(3)
  assert(achievementScans == 5, "reload must refresh achievements")
  local unchanged = ForeverLinkDB.last.achievements
  fire("CRITERIA_UPDATE")
  advance(30)
  assert(achievementScans == 6 and ForeverLinkDB.last.achievements == unchanged,
    "unchanged timer reads must not emit or replace the saved record")
  fire("MAP_EXPLORATION_UPDATED")
  fire("PLAYER_REGEN_DISABLED")
  achievementEarned = false
  achievementHave = 2
  for _ = 1, 50 do fire("CRITERIA_UPDATE") end
  advance(60)
  SlashCmdList.FOREVERLINK("sync")
  assert(achievementScans == 6 and ForeverLinkDB.last.achievements == unchanged)
  fire("PLAYER_REGEN_ENABLED")
  advance(1)
  assert(achievementScans == 7 and body():find('"have":2', 1, true), "post-combat scans: " .. achievementScans .. " " .. body())
  InCombatLockdown = function() return true end
  fire("CRITERIA_UPDATE")
  advance(60)
  assert(achievementScans == 7)
  InCombatLockdown = function() return false end
  fire("PLAYER_REGEN_ENABLED")
  advance(1)
  assert(achievementScans == 8)

  unchanged = ForeverLinkDB.last.achievements
  handlers, timed = {}, {}
  chunk("ForeverLink", addon)
  fire("ADDON_LOADED", "ForeverLink")
  fire("PLAYER_ENTERING_WORLD", false, true)
  advance(3)
  assert(achievementScans == 9 and ForeverLinkDB.last.achievements == unchanged,
    "same-character reload must not republish an identical saved achievements record")
  GetCategoryList = nil
  SlashCmdList.FOREVERLINK("sync")
  assert(body() == '{"completed":20,"points":100,"total":500}')
  assert(not table.concat(lines, "\n"):find(" error 1/", 1, true))
  return
end
if scenario == "pvp-location" then
  assert(ForeverLinkDB.last.pos.body:find('"instance":"Fixture Depths"', 1, true), "instance lost without a map")
  assert(not ForeverLinkDB.last.pos.body:find('"x":', 1, true), "instance coordinates were guessed")
  assert(ForeverLinkDB.last.pvp.body:find('"rank":6', 1, true), "Forever PvP rank missing")
  HonorFrame = {HookScript = function(_, script, callback) assert(script == "OnShow"); onHonorShow = callback end}
  fire("ADDON_LOADED", "Blizzard_PVPUI")
  honor = 12
  now = now + 1
  onHonorShow(); drain()
  assert(ForeverLinkDB.last.pvp.body:find('"honor":12', 1, true), "honor panel did not refresh")
  now = now + 1
  fire("CHAT_MSG_COMBAT_HONOR_GAIN"); drain()
  assert(ForeverLinkDB.last.pvp.t == now, "same-value honor capture time did not advance")
  honor, pvpRank = 74, 7
  fire("CURRENCY_DISPLAY_UPDATE", 1792); fire("MAJOR_FACTION_RENOWN_LEVEL_CHANGED", 2800); drain()
  assert(ForeverLinkDB.last.pvp.body:find('"honor":74', 1, true), "spendable Honor currency missing")
  assert(ForeverLinkDB.last.pvp.body:find('"rank":7', 1, true), "renown rank change missing")
  local zone, instance = GetRealZoneText, GetInstanceInfo
  GetRealZoneText, GetInstanceInfo = nil, nil
  fire("ZONE_CHANGED"); drain()
  assert(ForeverLinkDB.last["pos.unavailable"] and not ForeverLinkDB.last.pos, "missing location transition was not saved")
  GetRealZoneText, GetInstanceInfo = zone, instance
  fire("ZONE_CHANGED"); drain()
  assert(ForeverLinkDB.last.pos and not ForeverLinkDB.last["pos.unavailable"], "recovered location did not replace stale unavailability")
end
if scenario == "feedback" then
  assert(not ForeverLinkDB.last.bags.body:find('测试草药', 1, true), "uncached name was guessed")
  bagNameCached = true
  fire("GET_ITEM_INFO_RECEIVED", 9902453, true)
  drain()
  local reads = bagNameReads
  fire("PLAYER_MONEY")
  drain()
  assert(bagNameReads == reads, "cached bag name was looked up again")
end
if scenario == "basic" then
  local function exploration() return ForeverLinkDB.last.exploration.body end
  assert(explorationReads == 1)
  assert(exploration() == '{"zones":[{"artID":2169,"explored":[],"mapID":1411},{"artID":1200,"explored":[],"mapID":1412},{"artID":2170,"explored":[5375],"mapID":1444}]}')
  local legacyBody = ForeverLinkDB.last.legacy.body
  assert(legacyBody:find('"available":6,"earned":8,"max":16,"spent":2,"total":8', 1, true))
  local function challenges() return ForeverLinkDB.last.legacyChallenges.body end
  assert(challengeReads == 1)
  assert(challenges():find('{"accountWide":true,"completed":true,"date":20261202,"id":64030,"wasEarnedByMe":false}', 1, true))
  assert(challenges():find('{"accountWide":false,"completed":false,"id":62012,"wasEarnedByMe":false}', 1, true))
  assert(challenges():find('{"done":false,"have":2,"i":1,"id":19213,"need":5}', 1, true))
  assert(challenges():find('{"done":false,"i":4,"need":3}', 1, true))
  assert(not challenges():find('"i":3', 1, true) and not challenges():find("Private", 1, true))
  assert(not challenges():find('"id":684', 1, true) and not challenges():find('"id":64018', 1, true))
  assert(createdFrames[1].events.CRITERIA_UPDATE and createdFrames[1].events.ACHIEVEMENT_EARNED)
  local beforeTimers = criteriaTimers
  challengeHave = 3
  for _ = 1, 4 do fire("CRITERIA_UPDATE") end
  assert(challengeReads == 1 and criteriaTimers == beforeTimers + 1)
  drain()
  assert(challengeReads == 2 and challenges():find('"have":3', 1, true))
  challengeEarned = true
  fire("ACHIEVEMENT_EARNED", 62031)
  drain()
  assert(challengeReads == 3 and challenges():find('"date":20261213,"id":62031', 1, true))
  assert(not challenges():find('"criteria"', 1, true), "completed criteria should not cross the wire")
  fire("UI_INFO_MESSAGE", 1, "Inventory is full")
  drain()
  assert(explorationReads == 1)
  revealed = true
  fire("UI_INFO_MESSAGE", 408, "Discovered Camp Mojache: 42 experience gained")
  drain()
  assert(explorationReads == 2 and exploration():find('"explored":[5369,5375]', 1, true))
  local before = ForeverLinkDB.last.exploration
  fire("ZONE_CHANGED")
  fire("MAP_EXPLORATION_UPDATED")
  fire("UI_INFO_MESSAGE", 1, "Discovered: Camp Mojache")
  drain()
  assert(explorationReads == 3 and ForeverLinkDB.last.exploration == before, "coalesce events and omit unchanged exploration")
elseif scenario == "legacy-state-apis" then
  local body = ForeverLinkDB.last.legacy.body
  assert(body:find('"available":4,"earned":9,"max":16,"spent":5,"total":10', 1, true))
  assert(body:find('"id":3,"max":3,"rank":1', 1, true), "node rank lost when spell info throws")
  assert(createdFrames[1].events.TRAIT_TREE_CURRENCY_INFO_UPDATED, "currency events must refresh Legacy")
  C_Traits.GetTreeCurrencyInfo = function() return {{traitCurrencyID = 4225, quantity = 5, spent = 5}} end
  fire("TRAIT_TREE_CURRENCY_INFO_UPDATED")
  drain()
  assert(ForeverLinkDB.last.legacy.body:find('"available":5,"earned":10', 1, true), "currency update was missed")
  assert(challengeReads == 2, "running Legacy must schedule the challenge collector")
elseif scenario == "no-state-apis" then
  assert(ForeverLinkDB.last["exploration.unavailable"] and ForeverLinkDB.last["legacy.unavailable"])
  assert(ForeverLinkDB.last["legacyChallenges.unavailable"] and not ForeverLinkDB.last.legacyChallenges)
end
if scenario == "hearthstone" then
  assert(hearthReads == 1, "initial sync should read the hearthstone cooldown")
  assert(createdFrames[1].events.BAG_UPDATE_COOLDOWN and createdFrames[1].events.HEARTHSTONE_BOUND)
  now, hearthClock = now + 10, hearthClock + 10
  for _ = 1, 4 do fire("BAG_UPDATE_COOLDOWN") end
  assert(hearthReads == 1 and #timers == 2, "cooldown updates should coalesce per collector")
  drain()
  assert(hearthReads == 2, "one read for the cooldown event burst")

  now, hearthBind = now + 60, "Fixture Harbor"
  C_Container.GetItemCooldown = function() error("unavailable") end
  function GetItemCooldown(id)
    assert(id == 6948)
    return 0, 0, 1
  end
  fire("HEARTHSTONE_BOUND")
  drain()

  now = now + 1
  function GetItemCooldown() return 0, 0, 0 end
  fire("BAG_UPDATE_COOLDOWN")
  drain()
end
if scenario == "travel-engineer" then
  now, hearthClock = now + 10, hearthClock + 10
  travelBags[1], travelEquipped = 18984, 18986
  fire("BAG_UPDATE_DELAYED")
  fire("PLAYER_EQUIPMENT_CHANGED", 13)
  drain()
  now, hearthClock = now + 31, hearthClock + 31
  fire("BAG_UPDATE_COOLDOWN")
  drain()
  now = now + 1
  table.remove(travelBags, 1)
  fire("BAG_UPDATE_DELAYED")
  drain()
elseif scenario == "travel-mage" then
  local initialReads = spellCooldownReads
  assert(initialReads >= 3, "initial sync should read the learned teleport spells")
  now, hearthClock = now + 12, hearthClock + 12
  for _ = 1, 4 do fire("SPELL_UPDATE_COOLDOWN") end
  assert(#timers == 1 and spellCooldownReads == initialReads, "spell cooldown updates should coalesce")
  drain()
  assert(spellCooldownReads == initialReads + 3, "unexpected extra travel read")
  now = now + 1
  travelBags[#travelBags + 1] = 17032
  fire("BAG_UPDATE_DELAYED")
  drain()
elseif scenario == "travel-hearth" or scenario == "travel-shaman" then
  now, hearthBind = now + 1, "Fixture Harbor"
  fire("HEARTHSTONE_BOUND")
  drain()
end
if scenario == "secret-chat" then
  assert(chatWrites == 0, "world entry used the disabled visible chat sink")
  SlashCmdList.FOREVERLINK("probe")
  drain()
  assert(chatWrites == 0, "manual probe used the disabled visible chat sink")

  SlashCmdList.FOREVERLINK("sink chat")
  SlashCmdList.FOREVERLINK("probe")
  drain()
  assert(chatWrites == 1 and chatSweeps == 1 and secretChecks == 1,
    "enabled chat probe did not finish scanning past secret text")
  assert(DEFAULT_CHAT_FRAME.last:find("sink=chat", 1, true), "missing visible chat probe marker")

  fire("CHAT_MSG_MONEY", secretText)
  fire("CHAT_MSG_LOOT", secretText)
  assert(secretChecks == 3 and chatWrites == 1, "restricted loot or money chat was processed")

  issecretvalue = nil
  SlashCmdList.FOREVERLINK("probe")
  drain()
  assert(chatWrites == 2 and chatSweeps == 2, "visible chat probe failed without issecretvalue")
  return
end
if scenario == "guide-command" then
  local locale = arg[3] or "enUS"
  function GetLocale() return locale end
  local messages = {}
  function print(line) messages[#messages + 1] = line end
  assert(ForeverLinkGuideShow == nil, "simulate an older TOC that did not load Guide.lua")
  SlashCmdList.FOREVERLINK("guide")
  assert(#messages == 1, "missing guide should print one restart hint")
  io.write("restart=", messages[1], "\n")
  SlashCmdList.FOREVERLINK("help")
  assert(#messages == 4, "help should add a feedback line")
  io.write("feedback=", messages[#messages], "\n")
  local shown = 0
  function ForeverLinkGuideShow() shown = shown + 1 end
  SlashCmdList.FOREVERLINK("guide")
  assert(shown == 1 and #messages == 4, "loaded guide should open without printing")
  return
end
fire("TRADE_SKILL_SHOW")
drain()
-- A duplicate update must not produce a second quests record.
fire("QUEST_LOG_UPDATE")
drain()
now = now + 5
fire("CHAT_MSG_LOOT", "You receive loot: |cffffffff|Hitem:2453::::::::58:::::|h[Bruiseweed]|h|rx2.")
fire("CHAT_MSG_LOOT", "Otherguy receives loot: |cffffffff|Hitem:2453::::::::58:::::|h[Bruiseweed]|h|r.")
fire("CHAT_MSG_MONEY", "Your share of the loot is 1 Gold, 2 Silver, 3 Copper.")
fire("CHAT_MSG_MONEY", "Otherguy loots 10 Gold.")
fire("TIME_PLAYED_MSG", 50000, 9000)
fire("MERCHANT_SHOW")
fire("PLAYER_DEAD")
fire("ENCOUNTER_END", 1084, "Onyxia", 9, 40, 1)
fire("GOSSIP_SHOW")
fire("QUEST_DETAIL") -- adds to the same NPC's list
dialog = "Player-1-0000"
fire("GOSSIP_SHOW") -- another player: ignored
drain()
if scenario ~= "no-state-apis" then
  now = now + 5
  combat, attackPower, durability = true, 900, 30
  fire("UNIT_AURA", "target")
  fire("UNIT_INVENTORY_CHANGED", "target")
  drain()
  fire("UNIT_AURA", "player")
  fire("UNIT_INVENTORY_CHANGED", "player")
  fire("UPDATE_INVENTORY_DURABILITY")
  local before = recipeReads
  fire("TRADE_SKILL_SHOW")
  drain()
  assert(recipeReads == before, "Trade skill event enumerated during combat")
  combat = false
  fire("PLAYER_REGEN_ENABLED")
  drain()
  assert(recipeReads > before, "Deferred recipe enumeration did not resume")
end
if scenario == "ah" then
  -- Faction house in Elwynn, then Gadgetzan's neutral house, then back to the faction house without a new scan.
  local zone, map = "Elwynn Forest", 1429
  GetRealZoneText = function() return zone end
  C_Map.GetBestMapForUnit = function() return map end
  local function visit(npc, price)
    dialog = "Creature-0-1465-0-12-" .. npc .. "-0000AB"
    fire("AUCTION_HOUSE_SHOW")
    if price then
      DungeonsForeverProfDB = {prof = {auctionFullScans = {
        older = {c = true, completedAt = now - 600}, incomplete = {c = false, completedAt = now + 1},
        newest = {c = true, completedAt = now, ref = {[9] = {p = 700, q = 2}},
          items = {[18334] = {p = 231111, q = 55, d = {{price, 2}, {price + 300, 53}}}}},
      }}}
      for id = 1, 100 do DungeonsForeverProfDB.prof.auctionFullScans.newest.ref[id] = {p = 700, q = 2} end
    end
    now = now + 60; fire("AUCTION_HOUSE_CLOSED"); drain(); now = now + 60
  end
  visit(8670, 9596)
  ahPrices[2453] = 150 -- seen at the neutral house; the other items keep their faction values
  zone, map = "Tanaris", 1446
  visit(9856, 8100)
  zone, map = "Elwynn Forest", 1429
  ahPrices[2452] = 80 -- rescanned at the faction house; 2453 still holds the neutral value
  visit(8670)
end
if soldRows then
  local event = legacy and "AUCTION_OWNED_LIST_UPDATE" or "OWNED_AUCTIONS_UPDATED"
  for _, frame in ipairs(createdFrames) do
    assert(not frame.events.CHAT_MSG_SAY and not frame.events.CHAT_MSG_CHANNEL, "player chat registered")
  end
  fire("AUCTION_HOUSE_SHOW")
  fire(event); drain()
  local listings = assert(ForeverLinkDB.last.auctions, "owned list not recorded").body
  assert(listings:find('"item":3827', 1, true) and not listings:find('"item":2453', 1, true), "only active rows are listings")
  local observed = assert(ForeverLinkDB.last.auctionPending, "sold owned rows not recorded").body
  assert(observed:find('"gross":700', 1, true) and observed:find('"quantity":3', 1, true), "sold row amount or quantity missing")
  now = now + 1
  fire(event); drain()
  assert(ForeverLinkDB.last.auctionPending.body == observed, "repeat read changed the pending observation")
  local message = ERR_AUCTION_SOLD_S:gsub("%%.-s", "Potion")
  fire("CHAT_MSG_SYSTEM", "An unrelated system message")
  fire("CHAT_MSG_SAY", message)
  fire("CHAT_MSG_SYSTEM", message .. " trailing text")
  assert(ForeverLinkDB.last.auctionPending.body == observed, "unrelated text created a sale")
  fire("CHAT_MSG_SYSTEM", message)
  local pending = ForeverLinkDB.last.auctionPending.body
  assert(pending:find('"item":3827,"name":"Potion"', 1, true), "localized sale notice not recorded or resolved")
  assert(not pending:find(message, 1, true) and not pending:find("PrivateBidder", 1, true), "private text saved")
  owned = false
  fire(event); drain()
  fire("AUCTION_HOUSE_CLOSED")
  owned = true
  fire(event); drain()
  assert(queries == 0, "The auction UI already supplied the owned list")
  if not legacy then
    now = 1796403671
    fire("MAIL_SHOW")
    fire("MAIL_INBOX_UPDATE"); drain()
    now = now + 60
    fire("MAIL_INBOX_UPDATE"); drain()
    fire("MAIL_CLOSED")
  end
end
if scenario == "mail" then
  local function mailRecords()
    local out = {}
    for _, line in ipairs(lines) do
      local body = line:match("^FLK1 %S+ %d+ mail 1/1 %d+ (.*)$")
      if body then out[#out + 1] = body end
    end
    return out
  end
  fire("MAIL_INBOX_UPDATE"); drain()
  assert(mailReads == 0, "inbox read while the mailbox was closed")
  fire("MAIL_SHOW")
  for _ = 1, 5 do fire("MAIL_INBOX_UPDATE") end
  drain()
  assert(#mailRecords() == 1, "one mailbox record per burst of inbox updates")
  local mail = mailRecords()[1]
  assert(mail:find('"shown":50', 1, true) and mail:find('"total":60', 1, true), "inbox cap not recorded")
  assert(mail:find('{"days":12.5000,"items":[[2589,20]],"kind":"player","money":500}', 1, true), "player mail stock missing")
  assert(mail:find('{"days":29.4000,"from":"Altx","items":[[2771,10]],"kind":"own_character"}', 1, true), "own-alt mail missing")
  assert(mail:find('{"days":1.5000,"items":[[21277,1],[21277,1]],"kind":"auction_expired"}', 1, true), "expired auction items missing")
  assert(mail:find('{"days":29,"kind":"auction_sold","money":960}', 1, true), "auction sale money missing")
  assert(mail:find('{"days":2.2500,"items":[[9001,2]],"kind":"system"}', 1, true), "older GetInboxItem order not read")
  assert(mail:find('{"cod":5000,"days":3,"kind":"player","returned":true}', 1, true), "COD letter missing")
  assert(mail:find('"unresolved":1', 1, true), "unresolved attachment not counted")
  local auction = assert(ForeverLinkDB.last.auctionResults).body
  assert(auction:find('"item":11174,"name":"Fixture Essence","pricePaid":1234,"quantity":2,"status":"bought"', 1, true),
    "buyer invoice not recorded with amount paid")
  assert(auction:find('"item":11176,"name":"Fixture Dust","quantity":1,"status":"bought"', 1, true),
    "won mail without an invoice must leave the price unknown")
  assert(not auction:find("PrivateSeller", 1, true) and not auction:find("Fixture Fake", 1, true), "purchase capture leaked other players")
  for _, private in ipairs({ "PrivatePlayerSender", "PrivateSubjectLine", "PrivateAltSubject", "PrivateSystemSubject",
    "Fixture Herald", "Fixture Auction House", "PrivateBuyer", "Mechanical Yeti" }) do
    assert(not mail:find(private, 1, true), "mail record leaked " .. private)
  end
  -- Closing before the deferred read records nothing.
  fire("MAIL_INBOX_UPDATE"); fire("MAIL_CLOSED"); drain()
  assert(#mailRecords() == 1, "inbox read after the mailbox closed")
  assert(not table.concat(lines, "\n"):find(" mail.unavailable ", 1, true), "closed mailbox reported as unavailable")
end
if scenario == "sales-query" then
  fire("AUCTION_HOUSE_SHOW")
  fire("AUCTION_HOUSE_SHOW")
  drain()
  assert(queries == 1, "One fallback query when the UI supplies no owned update")
  fire("OWNED_AUCTIONS_UPDATED"); drain()
  fire("AUCTION_HOUSE_CLOSED")
  fire("AUCTION_HOUSE_SHOW")
  fire("AUCTION_HOUSE_CLOSED"); drain()
  assert(queries == 1, "cancel the delayed owned query on close")
end
if containers then
  local function records(kind)
    local out = {}
    for _, line in ipairs(lines) do
      local body = line:match("^FLK1 %S+ %d+ " .. kind .. " 1/1 %d+ (.*)$")
      if body then out[#out + 1] = body end
    end
    return out
  end
  local bags = assert(records("bags")[1], "missing bags")
  assert(#records("bank") == 0, "bank read before the bank was opened")
  bankOpen = true
  fire("BANKFRAME_OPENED"); drain()
  local bank = assert(records("bank")[1], "missing bank")
  if scenario == "bags-forever" then
    assert(bags:find("[8831,12]", 1, true), "reagent bag item missing from bags")
    assert(not bank:find("8831", 1, true), "reagent bag counted as bank")
    assert(bank:find("[4306,20]", 1, true) and bank:find("[13463,3]", 1, true), "bank tab items missing")
    assert(not bank:find("9999", 1, true) and not bags:find("9999", 1, true), "legacy bank container scanned")
    assert(not bags:find("9998", 1, true), "keyring scanned")
  else
    assert(bags:find("[3030,70]", 1, true) and not bags:find("8831", 1, true), "Era bags are 0..4")
    assert(bank:find("[4306,20]", 1, true) and bank:find("[8831,12]", 1, true) and bank:find("[13463,3]", 1, true),
      "Era bank is -1 plus six bank bags")
    assert(not bank:find("9999", 1, true), "Era bank scanned past its last bank bag")
  end
  if scenario == "bags-forever" then
    assert(bank:find('"stats":{"agility":21}', 1, true) and bank:find('"suffixName":"of the Tiger"', 1, true)
      and bank:find('"setID":999', 1, true) and bank:find('"setName":"Fixture Set"', 1, true), "missing bank gear details")
  end
  -- A move inside an open bank tab or bank bag only fires the generic bag events.
  local tab = scenario == "bags-forever" and 14 or 10
  now = now + 5
  containers[tab][1].stackCount = 4
  fire("BAG_UPDATE_DELAYED"); drain()
  assert(#records("bank") == 2 and records("bank")[2]:find("[13463,4]", 1, true), "bank change while open not refreshed")
  now = now + 5
  fire("BANKFRAME_CLOSED")
  bankOpen = false
  containers[0][1].stackCount = 8
  fire("BAG_UPDATE_DELAYED"); drain()
  assert(#records("bank") == 2, "closed bank was read")
  assert(not table.concat(lines, "\n"):find(" bank.unavailable ", 1, true), "closed bank reported as unavailable")
  -- Closing the bank before the deferred read must not record an empty bank.
  fire("BANKFRAME_OPENED"); fire("BANKFRAME_CLOSED"); drain()
  assert(#records("bank") == 2, "bank read after it closed")
end
if scenario == "threat" then
  local main
  for _, f in ipairs(createdFrames) do if f.events.ENCOUNTER_START then main = f end end
  assert(main and main.events.UNIT_THREAT_LIST_UPDATE and main.events.UNIT_THREAT_SITUATION_UPDATE, "threat events not registered")
  threatUnits.target, threatUnits.boss1 = true, true
  threatValues.target, threatValues.boss1 = { false, 1, 60 }, { false, 1, 70 }
  fire("UNIT_THREAT_LIST_UPDATE", "target"); drain()
  assert(#threatReads == 0, "threat read outside an encounter")
  fire("ENCOUNTER_START", 1084, "Onyxia", 9, 40)
  assert(#threatReads == 2, "encounter start should read target and boss1 once")
  threatClock = 1000.1
  threatValues.boss1 = { true, 3, 100 }
  local queued = #timers
  for _ = 1, 3 do fire("UNIT_THREAT_SITUATION_UPDATE", "player") end
  assert(#threatReads == 2 and #timers == queued + 1, "threat reads are not throttled to one trailing read")
  threatClock = 1000.6; drain()
  threatClock = 1001.2; threatValues.boss1 = { false, 2, 95 }; fire("UNIT_THREAT_LIST_UPDATE", "boss1"); drain()
  threatClock = 1001.8; threatValues.boss1 = { true, 3, 100 }; fire("UNIT_THREAT_LIST_UPDATE", "boss1"); drain()
  threatClock = 1002.4; threatValues.target = "secret"; fire("UNIT_THREAT_LIST_UPDATE", "target"); drain()
  local reads = #threatReads
  assert(reads == 10, "expected five passes over two units, got " .. reads)
  fire("ENCOUNTER_END", 1084, "Onyxia", 9, 40, 1); drain()
  threatClock = 1010; fire("UNIT_THREAT_LIST_UPDATE", "target"); drain()
  assert(#threatReads == reads, "threat read after the encounter ended")
  local record = assert(table.concat(lines, "\n"):match(" threat 1/1 %d+ ([^\n]+)"), "missing threat record")
  for _, part in ipairs({ '"id":1084', '"maxPct":100', '"aggroCount":2', '"samples":5' }) do
    assert(record:find(part, 1, true), "threat record lacks " .. part .. ": " .. record)
  end
  local hello = {}
  for _, line in ipairs(lines) do
    local chunk = line:match("^FLK1 %S+ %d+ hello %d+/%d+ %d+ (.*)$")
    if chunk then hello[#hello + 1] = chunk end
  end
  assert(table.concat(hello):find('"UnitDetailedThreatSituation":true', 1, true), "threat API missing from capabilities")
end
if scenario ~= "threat" then
  assert(not table.concat(lines, "\n"):find(" threat 1/", 1, true), "threat record without the threat API")
end
if scenario ~= "no-state-apis" then
  -- Same clock as the records above: tests/make_live_fixture.py observes them all at one fixed time.
  clawAutocast = false
  fire("PET_BAR_UPDATE")
  drain()
  petOut = false
  fire("UNIT_PET", "player")
  drain()
end
local output = table.concat(lines, "\n")
if scenario == "basic" then
  local equipment = assert(output:match(" equip 1/[^\n]+"), "missing equipment")
  assert(equipment:find('"name":"Item15411"', 1, true), "missing equipped item name")
  assert(equipment:find('"enchantText":"+7 Fixture Agility"', 1, true), "missing applied enchant text")
  assert(not equipment:find("Soulbound", 1, true), "inventory-only line is not an enchant")
  assert(not equipment:find("enchantUnknown", 1, true), "empty enchant field means no enchant")
  assert(equipment:find('"suffixID":-15', 1, true), "missing signed suffix ID")
  assert(equipment:find('"stats":{"agility":12,"intellect":7}', 1, true), "missing per-link equipment stats")
  assert(equipment:find('"suffixName":"of the Monkey"', 1, true), "missing suffix name")
  local bags = assert(output:match(" bags 1/[^\n]+"), "missing bags")
  assert(bags:find('"gear":[[10249,2,{', 1, true) and bags:find('"stats":{"agility":18}', 1, true),
    "bag variants must retain stats and dedupe identical links")
  local before, previousLines = statReads[bagCape], #lines
  fire("PLAYER_MONEY"); drain()
  assert(statReads[bagCape] == before + 1 and #lines == previousLines,
    "identical links share one read per bag capture and unchanged payloads are deduped")
  local stats = assert(output:match(" stats 1/[^\n]+"), "missing stats")
  assert(stats:find('"rangedHitModifier":5.2500', 1, true), "missing native ranged hit modifier")
  assert(stats:find('"itemHitPercent":1}', 1, true) or stats:find('"itemHitPercent":1,', 1, true),
    "spell and set effects are not individual item equip effects")
  assert(equipment:find('"displayName":"大师披风 of the Monkey"', 1, true), "missing full link name")
  assert(not equipment:find('"suffixID":0', 1, true), "zero means no suffix")
  assert(equipment:find('[2,15411,{', 1, true) and equipment:match('%[2,15411,(%b{})'):find('"itemLevel":63', 1, true),
    "missing effective item level")
  assert(equipment:match('%[15,10249,(%b{})'):find('"itemLevel":25', 1, true), "missing GetItemInfo item level")
  assert(not equipment:match('%[11,19325,(%b{})'):find("itemLevel", 1, true), "uncached item level was guessed")
  local ring = {}
  for row in output:gmatch(" equip 1/1 %d+ [^\n]*%[11,19325,(%b{})") do ring[#ring + 1] = row end
  assert(#ring >= 2 and ring[#ring]:find('"itemLevel":60', 1, true), "equipment not read again once the item was cached")
  assert(ringLevelReads == #ring, "equipment re-read more than once")
  local hello = {}
  for line in output:gmatch("[^\n]+") do
    local chunk = line:match("^FLK1 %S+ %d+ hello %d+/%d+ %d+ (.*)$")
    if chunk then hello[#hello + 1] = chunk end
  end
  assert(table.concat(hello):find('"C_Item.GetDetailedItemLevelInfo":true', 1, true), "item level API missing from capabilities")
  assert(output:find('"quantity":3', 1, true), "missing captured currency quantity")
end
assert(output:find('"mats":[[2453,1],[2452,1]]', 1, true), "reagent counts lost")
if scenario == "basic" then
  assert(output:find('"nextWeeklyReset":', 1, true), "missing weekly reset with offers")
  assert(output:find('"since":', 1, true), "offers missing when their list began")
end
if scenario == "basic" or scenario == "legacy-state-apis" then
  assert(output:find('"objectiveText":"Stranglethorn Raptor slain: 3/10"', 1, true), "missing objective text")
  assert(output:find('"objectiveSummary":"Speak to the marshal to receive a disguise."', 1, true), "missing objective summary")
  assert(not output:find("Long description", 1, true), "long quest description was collected")
end
for _, kind in ipairs({"played", "meta", "moneyLoot", "death"}) do
  assert(output:find(" " .. kind .. " 1/", 1, true), "missing " .. kind)
end
for _, kind in ipairs({"stats", "pet", "auras", "repair", "actionbars", "macros", "spellbook", "pvp", "achievements", "collections"}) do
  local expected = scenario == "no-state-apis" and kind .. ".unavailable" or kind
  assert(output:find(" " .. expected .. " 1/", 1, true), "missing " .. expected)
end
if scenario == "basic" or scenario == "legacy-state-apis" or scenario == "pet-modern" then
  -- Reassemble chunked pet records by sequence number.
  local pets, parts = {}, {}
  for line in output:gmatch("[^\n]+") do
    local seq, part, total, chunk = line:match("^FLK1 %S+ (%d+) pet (%d+)/(%d+) %d+ (.*)$")
    if seq then
      parts[seq] = (parts[seq] or "") .. chunk
      if part == total then pets[#pets + 1] = parts[seq] end
    end
  end
  local first, dismissed = assert(pets[1], "missing pet"), pets[#pets]
  assert(first:find('"present":true', 1, true), "first pet record is the summoned pet")
  assert(first:find('"spell":17253', 1, true) and first:find('"rank":3', 1, true), "pet ability rank missing")
  assert(not first:find('"name":"Attack"', 1, true), "pet command listed as an ability")
  assert(first:find('"passive":true', 1, true), "passive pet ability not marked")
  assert(first:find('"command":"PET_ACTION_ATTACK"', 1, true), "pet bar command not marked")
  assert(first:find('"autocastAllowed":true', 1, true), "pet autocast missing")
  if scenario == "pet-modern" then
    assert(first:find('"source":"C_Traits"', 1, true) and first:find('Fixture Spiked Collar', 1, true), "pet trait talents missing")
  elseif scenario == "legacy-state-apis" then
    assert(first:find('"status":"unavailable"', 1, true), "pet talents should be unavailable when the pet argument is ignored")
    assert(not first:find("狂野怒火", 1, true), "player talents reported as pet talents")
  else
    assert(first:find('"source":"GetTalentInfo"', 1, true) and first:find('Fixture Cobra Reflexes', 1, true), "pet talent tree missing")
    assert(not first:find("Fixture Dive", 1, true), "unpurchased pet talent listed")
    assert(first:find('"unspent":3', 1, true), "unspent pet talent points missing")
  end
  assert(#pets >= 3, "pet bar change did not refresh the pet")
  assert(pets[#pets - 1]:find('"autocastEnabled":false', 1, true), "pet bar refresh missed the autocast change")
  assert(dismissed:find('"present":false', 1, true), "dismissed pet not reported")
  assert(dismissed:find('"lastSeen":{', 1, true) and dismissed:find('"spell":17253', 1, true), "dismissed pet lost its last details")
  assert(dismissed:find('"seenAt":' .. now, 1, true), "lastSeen does not keep the capture time")
end
assert(not output:find(" error 1/", 1, true), "unexpected collector error")
assert(not output:find("Otherguy", 1, true), "another character leaked")
assert(not output:find("PrivateOther", 1, true), "named macro target leaked")
io.write(output, "\n")
