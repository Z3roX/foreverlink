-- ForeverLink: publishes the player's own state as compact records that the
-- client writes to its log files, so a local companion can read them live.
-- Read-only: it never acts on the character, the auction house or other players.

local ADDON_NAME, addon = ...
local VERSION = "0.4.32"
local PREFIX = "FLK1"
local CHUNK = 800        -- characters of payload per line (whisper sink uses 200)
local session = string.format("%x", (time() % 1048576) * 1000 + math.random(0, 999))
local seq = 0
local lastHash = {}
local pending = {}
local frame = CreateFrame("Frame")
local db, chardb
local beating = false
local function isPlainString(value)
  return type(value) == "string" and not (issecretvalue and issecretvalue(value))
end

local function characterKey()
  local name, realm = UnitFullName("player")
  return name .. "-" .. ((realm and realm ~= "") and realm or GetRealmName())
end

---------------------------------------------------------------------------
-- JSON encoding (no "|" ever reaches the chat frame: it starts escape codes)
---------------------------------------------------------------------------
local function esc(s)
  return (s:gsub('[%c"\\|]', function(c)
    if c == '"' then return '\\"' end
    if c == "\\" then return "\\\\" end
    return string.format("\\u%04x", c:byte())
  end))
end

local encode
local function isArray(t)
  local n = 0
  for k in pairs(t) do
    if type(k) ~= "number" or k < 1 or k % 1 ~= 0 then return false end
    n = n + 1
  end
  return n == #t
end

encode = function(v, out)
  local t = type(v)
  if t == "nil" then out[#out + 1] = "null"
  elseif t == "boolean" then out[#out + 1] = v and "true" or "false"
  elseif t == "number" then
    if v ~= v or v == math.huge or v == -math.huge then out[#out + 1] = "null"
    elseif v % 1 == 0 and math.abs(v) < 2^53 then out[#out + 1] = string.format("%d", v)
    else out[#out + 1] = string.format("%.4f", v) end
  elseif t == "string" then out[#out + 1] = '"' .. esc(v) .. '"'
  elseif t == "table" then
    if isArray(v) then
      out[#out + 1] = "["
      for i = 1, #v do
        if i > 1 then out[#out + 1] = "," end
        encode(v[i], out)
      end
      out[#out + 1] = "]"
    else
      local keys = {}
      for k in pairs(v) do keys[#keys + 1] = tostring(k) end
      table.sort(keys)
      out[#out + 1] = "{"
      for i, k in ipairs(keys) do
        if i > 1 then out[#out + 1] = "," end
        out[#out + 1] = '"' .. esc(k) .. '":'
        local val = v[k]
        if val == nil then val = v[tonumber(k)] end
        encode(val, out)
      end
      out[#out + 1] = "}"
    end
  else out[#out + 1] = "null" end
end

local function json(v)
  local out = {}
  encode(v, out)
  return table.concat(out)
end

---------------------------------------------------------------------------
-- Sinks: each writes one text line somewhere the client may log.
-- The probe decides which ones actually reach a log file on this client.
---------------------------------------------------------------------------
local ownFrame
local sinks = {}

-- Main channel. C_Log.LogMessage lines land in Logs/General.log as "[N][Lua] <text>".
-- The client buffers about 96 KiB before writing, so after a batch we log padding that
-- pushes the buffer to disk at once (technique from Witchcraft's LogCarrier, MIT,
-- github.com/Geraldlol/witchcraft). /flk pad 0 turns the padding off for measurement.
local PAD = "FLKP" .. string.rep("0", 3996)
local PAD_GAP = 2 -- seconds: at most one padding burst per gap, so bursts of records share it
local padQueued, lastPad = false, -100
local function flushPad()
  padQueued = false
  lastPad = GetTime and GetTime() or 0
  local n = db and db.padLines or 25
  if n <= 0 or not (C_Log and C_Log.LogMessage) then return end
  for _ = 1, n do C_Log.LogMessage(PAD) end
end
sinks.clog = function(line)
  if not (C_Log and C_Log.LogMessage) then return false end
  C_Log.LogMessage(line)
  if not padQueued then
    padQueued = true
    local since = (GetTime and GetTime() or 0) - lastPad
    C_Timer.After(since >= PAD_GAP and 0 or PAD_GAP - since, flushPad)
  end
  return true
end

sinks.chat = function(line)
  local cf = DEFAULT_CHAT_FRAME
  if not cf then return false end
  cf:AddMessage(line, 0.5, 0.5, 0.5)
  -- Keep the visible chat clean when the client supports removal.
  if cf.RemoveMessagesByPredicate then
    cf:RemoveMessagesByPredicate(function(text)
      return isPlainString(text) and text:sub(1, #PREFIX) == PREFIX
    end)
  end
  return true
end

sinks.hiddenchat = function(line)
  for i = (NUM_CHAT_WINDOWS or 10), 1, -1 do
    local cf = _G["ChatFrame" .. i]
    if cf and not cf:IsShown() and cf ~= DEFAULT_CHAT_FRAME then
      cf:AddMessage(line)
      return true
    end
  end
  return false
end

sinks.frame = function(line)
  if not ownFrame then
    ownFrame = CreateFrame("ScrollingMessageFrame", nil, UIParent)
    ownFrame:SetSize(1, 1)
    ownFrame:SetMaxLines(50)
    ownFrame:SetFontObject(ChatFontNormal or GameFontNormal)
    ownFrame:Hide()
  end
  ownFrame:AddMessage(line)
  return true
end

sinks.console = function(line)
  if type(ConsoleEcho) ~= "function" then return false end
  ConsoleEcho(line, false, "")
  return true
end

-- Sends a whisper to your own character. Server traffic, so it is never on
-- unless you enable it with /flk sink whisper.
sinks.whisper = function(line)
  if type(SendChatMessage) ~= "function" then return false end
  local me = UnitName("player")
  if not me then return false end
  SendChatMessage(line, "WHISPER", nil, me)
  return true
end

local function activeSinks()
  local list = {}
  for name in pairs(db.sinks) do
    if db.sinks[name] and sinks[name] then list[#list + 1] = name end
  end
  table.sort(list)
  return list
end

local function writeLine(sinkName, line)
  local ok, res = pcall(sinks[sinkName], line)
  return ok and res
end

-- Record line: FLK1 <session> <seq> <type> <part>/<total> <epoch> <payload chunk>
-- Splits text into pieces of at most size bytes without cutting a UTF-8 character.
local function chunks(body, size)
  local out, start = {}, 1
  while start <= #body do
    local stop = math.min(#body, start + size - 1)
    while stop < #body and stop > start do
      local b = body:byte(stop + 1)
      if b < 128 or b >= 192 then break end -- next byte starts a character
      stop = stop - 1
    end
    out[#out + 1] = body:sub(start, stop)
    start = stop + 1
  end
  if #out == 0 then out[1] = "" end
  return out
end

local function writePart(sink, record, kind, part, total, at, chunk)
  return writeLine(sink, string.format("%s %s %d %s %d/%d %d %s", PREFIX, session, record, kind, part, total, at, chunk))
end

local function emit(kind, payload, force)
  local ok, body = pcall(json, payload)
  if not ok then
    -- Restricted values (newer clients, in combat) can fail to encode: retry after combat.
    pending[kind] = true
    return
  end
  local achievementRecord = kind == "achievements" or kind == "achievements.unavailable"
  if achievementRecord and lastHash[kind] == nil then
    local saved = db.last and db.last[kind]
    if saved and saved.owner == characterKey() then lastHash[kind] = saved.body end
  end
  if not force and lastHash[kind] == body then return end
  lastHash[kind] = body
  seq = seq + 1
  db.last = db.last or {}
  if kind == "pos" or kind == "pos.unavailable" then
    local previous = kind == "pos" and "pos.unavailable" or "pos"
    db.last[previous], lastHash[previous] = nil, nil
  end
  if achievementRecord then
    local previous = kind == "achievements" and "achievements.unavailable" or "achievements"
    db.last[previous], lastHash[previous] = nil, nil
  end
  if kind ~= "moneyLoot" and kind ~= "death" and kind ~= "combatIdentity" and kind ~= "threat" then
    db.last[kind] = { t = time(), body = body, owner = characterKey(), session = session }
  end
  local now = time()
  local targets = kind == "combatIdentity" and {"clog"} or activeSinks()
  for _, sinkName in ipairs(targets) do
    local list = chunks(body, sinkName == "whisper" and 200 or CHUNK)
    for part, chunk in ipairs(list) do
      writePart(sinkName, seq, kind, part, #list, now, chunk)
    end
  end
end

---------------------------------------------------------------------------
-- Collectors. Each returns a table, or nil plus a reason when unavailable.
---------------------------------------------------------------------------
local function has(path)
  local cur = _G
  for part in path:gmatch("[^.]+") do
    if type(cur) ~= "table" then return false end
    cur = cur[part]
  end
  return cur ~= nil
end

local function api(fn, ...)
  if type(fn) ~= "function" then return end
  -- Keep nil holes, including GetItemInfo's bind type and set ID at positions 14 and 16.
  local ok, a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p = pcall(fn, ...)
  if ok then return a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p end
end

local function itemIDFromLink(link)
  return type(link) == "string" and tonumber(link:match("item:(%d+)")) or nil
end

local function collectPlayer()
  local name, realm = UnitFullName("player")
  local inst = { GetInstanceInfo() }
  local _, classFile = UnitClass("player")
  local _, raceFile
  if UnitRace then _, raceFile = UnitRace("player") end
  return {
    name = name, realm = (realm and realm ~= "") and realm or GetRealmName(), class = classFile,
    race = raceFile, faction = api(UnitFactionGroup, "player"),
    region = api(GetCurrentRegion),
    level = UnitLevel("player"), money = GetMoney(),
    zone = GetRealZoneText and GetRealZoneText() or nil,
    subzone = GetSubZoneText and GetSubZoneText() or nil,
    instance = { name = inst[1], type = inst[2], difficultyID = inst[3], difficulty = inst[4], instanceID = inst[8] },
    xp = UnitXP("player"), xpMax = UnitXPMax("player"),
  }
end

-- Player map position in map percent (0-100), on the zone map even inside caves.
-- Positions are not available inside instances; that is reported, not guessed.
local function collectPos()
  local zone, subzone = api(GetRealZoneText), api(GetSubZoneText)
  local instance, instanceType, _, _, _, _, _, instanceID = api(GetInstanceInfo)
  local inside = type(instanceType) == "string" and instanceType ~= "none" and instanceType ~= ""
  local mapID = api(C_Map and C_Map.GetBestMapForUnit, "player")
  if type(mapID) ~= "number" or api(issecretvalue, mapID) or mapID <= 0 then mapID = nil end
  local here = mapID and api(C_Map.GetMapInfo, mapID)
  local id, info = mapID, here
  -- Micro-dungeon or cave maps (mapType above Zone = 3): climb to the zone map so coordinates match quest data.
  for _ = 1, 8 do
    if not (info and info.mapType and info.mapType > 3 and info.parentMapID and info.parentMapID > 0) then break end
    id = info.parentMapID
    info = api(C_Map.GetMapInfo, id)
  end
  local p = id and api(C_Map.GetPlayerMapPosition, id, "player")
  local x, y
  if p then x, y = api(p.GetXY, p) end
  if not (id or isPlainString(zone) and zone ~= "" or inside and isPlainString(instance) and instance ~= "") then
    return nil, "location not ready"
  end
  local r = function(v)
    if type(v) == "number" and not api(issecretvalue, v) and v >= 0 and v <= 1 then return math.floor(v * 1000 + 0.5) / 10 end
  end
  return { mapID = id, map = info and info.name, x = r(x), y = r(y),
    instance = inside and instance or nil, instanceType = instanceType, instanceID = inside and instanceID or nil,
    localMap = id ~= mapID and here and here.name or nil,
    zone = isPlainString(zone) and zone ~= "" and zone or nil, subzone = isPlainString(subzone) and subzone ~= "" and subzone or nil }
end

local function boundedText(text, limit)
  if not isPlainString(text) or text == "" then return end
  local count = 0
  for offset in text:gmatch("()[%z\1-\127\194-\244]") do
    if count == limit then return text:sub(1, offset - 1) end
    count = count + 1
  end
  return text
end

local function questText(text)
  if type(text) == "string" and not text:lower():find("|hplayer:", 1, true) then
    return boundedText(text, 300)
  end
end

local function objectiveSummary(logIndex)
  local _, text = api(GetQuestLogQuestText, logIndex)
  return questText(text)
end

local function objectivesFor(questID, logIndex)
  local list = {}
  if C_QuestLog and C_QuestLog.GetQuestObjectives then
    local objs = C_QuestLog.GetQuestObjectives(questID)
    if type(objs) == "table" then
      for _, o in ipairs(objs) do
        list[#list + 1] = { objectiveText = o.type ~= "player" and questText(o.text) or nil, type = o.type,
          done = o.finished and true or false, have = o.numFulfilled, need = o.numRequired }
      end
      return list
    end
  end
  if GetNumQuestLeaderBoards and GetQuestLogLeaderBoard and logIndex then
    for i = 1, GetNumQuestLeaderBoards(logIndex) or 0 do
      local text, otype, finished = GetQuestLogLeaderBoard(i, logIndex)
      local have, need = (text or ""):match("(%d+)%s*/%s*(%d+)")
      list[#list + 1] = { objectiveText = otype ~= "player" and questText(text) or nil, type = otype,
        done = finished and true or false, have = tonumber(have), need = tonumber(need) }
    end
  end
  return list
end

local function collectQuests()
  local quests = {}
  local header
  if C_QuestLog and C_QuestLog.GetNumQuestLogEntries and C_QuestLog.GetInfo then
    for i = 1, C_QuestLog.GetNumQuestLogEntries() do
      local info = C_QuestLog.GetInfo(i)
      if info and info.isHeader then header = info.title
      elseif info and info.questID and info.questID > 0 and not info.isHidden then
        local id = info.questID
        quests[#quests + 1] = {
          id = id, title = info.title, level = info.level, zone = header,
          complete = C_QuestLog.IsComplete and C_QuestLog.IsComplete(id) or false,
          failed = C_QuestLog.IsFailed and C_QuestLog.IsFailed(id) or false,
          readyForTurnIn = C_QuestLog.ReadyForTurnIn and C_QuestLog.ReadyForTurnIn(id) or nil,
          objectives = objectivesFor(id, i), objectiveSummary = objectiveSummary(i),
        }
      end
    end
  elseif GetNumQuestLogEntries and GetQuestLogTitle then
    for i = 1, GetNumQuestLogEntries() do
      local title, level, _, isHeader, _, isComplete, _, id = GetQuestLogTitle(i)
      if isHeader then header = title
      elseif title and id then
        quests[#quests + 1] = { id = id, title = title, level = level, zone = header,
          complete = isComplete == 1, failed = isComplete == -1,
          objectives = objectivesFor(id, i), objectiveSummary = objectiveSummary(i) }
      end
    end
  else
    return nil, "no quest log API"
  end
  return { count = #quests, quests = quests }
end

local RIDING = { Riding = true, ["Tiger Riding"] = true, ["Horse Riding"] = true,
  ["Ram Riding"] = true, ["Mechanostrider Piloting"] = true, ["Wolf Riding"] = true,
  ["Raptor Riding"] = true, ["Kodo Riding"] = true, UndeadHorsemanship = true,
  ["骑术"] = true, ["骑乘"] = true, ["骑术：豹"] = true, ["豹骑术"] = true, ["虎骑术"] = true }

local function collectSkills()
  local skills = {}
  if GetProfessions and GetProfessionInfo then
    for _, idx in pairs({ GetProfessions() }) do
      if idx then
        local name, _, rank, maxRank, _, _, skillLine, modifier = GetProfessionInfo(idx)
        skills[#skills + 1] = { name = name, rank = rank, max = maxRank, skillLine = skillLine, bonus = modifier, kind = "profession" }
      end
    end
  end
  local legacy = #skills == 0
  if GetNumSkillLines and GetSkillLineInfo then
    local header
    for i = 1, api(GetNumSkillLines) or 0 do
      local name, isHeader, _, rank, temp, modifier, maxRank = api(GetSkillLineInfo, i)
      if isHeader then header = name
      elseif name and (legacy or RIDING[name]) then
        skills[#skills + 1] = { name = name, rank = rank, max = maxRank, bonus = (modifier or 0) + (temp or 0), kind = header }
      end
    end
  end
  if #skills == 0 then return nil, "no skill API" end
  return { skills = skills }
end

-- Reads the currently open profession window.
local function reagentCount(n)
  if type(n) == "number" and n > 0 and n == math.floor(n) then return n end
end

local function collectRecipes()
  local ui = C_TradeSkillUI
  local profession, rank, maxRank, skillLine
  local recipes = {}
  if ui and ui.GetAllRecipeIDs and ui.GetRecipeInfo then
    if ui.IsTradeSkillLinked and ui.IsTradeSkillLinked() then return nil, "linked" end
    if ui.IsTradeSkillGuild and ui.IsTradeSkillGuild() then return nil, "guild" end
    local base = ui.GetBaseProfessionInfo and ui.GetBaseProfessionInfo()
    if type(base) == "table" then
      profession, rank, maxRank, skillLine = base.professionName, base.skillLevel, base.maxSkillLevel, base.professionID
    end
    for _, rid in ipairs(ui.GetAllRecipeIDs() or {}) do
      local info = ui.GetRecipeInfo(rid)
      if info and info.learned then
        local r = { id = rid, name = info.name, mats = {} }
        local sch = ui.GetRecipeSchematic and ui.GetRecipeSchematic(rid, false)
        -- Every required reagent is kept; an unreadable count is sent as 0 (unknown), never dropped or guessed.
        local mats, exact = {}, true
        if type(sch) == "table" then
          r.item, r.min, r.max = sch.outputItemID, sch.quantityMin, sch.quantityMax
          for _, slot in ipairs(sch.reagentSlotSchematics or {}) do
            local c = slot.reagents and slot.reagents[1]
            if not slot.optional and c and c.itemID then
              local n = reagentCount(slot.quantityRequired)
              mats[#mats + 1] = { c.itemID, n or 0 }
              exact = exact and n ~= nil
            end
          end
        end
        r.mats = mats
        if (#mats == 0 or not exact) and ui.GetRecipeNumReagents and ui.GetRecipeReagentInfo and ui.GetRecipeReagentItemLink then
          local alt, altExact = {}, true
          for i = 1, ui.GetRecipeNumReagents(rid) or 0 do
            local _, _, qty = ui.GetRecipeReagentInfo(rid, i)
            local id = itemIDFromLink(ui.GetRecipeReagentItemLink(rid, i))
            local n = reagentCount(qty)
            if id then alt[#alt + 1] = { id, n or 0 } end
            altExact = altExact and id ~= nil and n ~= nil
          end
          if #alt > 0 and (altExact or #mats == 0) then r.mats = alt end
        end
        if not r.item and ui.GetRecipeItemLink then r.item = itemIDFromLink(ui.GetRecipeItemLink(rid)) end
        if not r.min and ui.GetRecipeNumItemsProduced then r.min, r.max = ui.GetRecipeNumItemsProduced(rid) end
        recipes[#recipes + 1] = r
      end
    end
  elseif GetNumTradeSkills and GetTradeSkillInfo then
    if GetTradeSkillLine then profession, rank, maxRank = GetTradeSkillLine() end
    for i = 1, GetNumTradeSkills() or 0 do
      local name, kind = GetTradeSkillInfo(i)
      if name and kind ~= "header" and kind ~= "subheader" then
        local r = { name = name, item = itemIDFromLink(GetTradeSkillItemLink(i)), mats = {} }
        r.min, r.max = GetTradeSkillNumMade(i)
        for n = 1, GetTradeSkillNumReagents(i) or 0 do
          local _, _, count = GetTradeSkillReagentInfo(i, n)
          local id = itemIDFromLink(GetTradeSkillReagentItemLink(i, n))
          if id then r.mats[#r.mats + 1] = { id, reagentCount(count) or 0 } end
        end
        r.id = GetTradeSkillRecipeLink and tonumber((GetTradeSkillRecipeLink(i) or ""):match("enchant:(%d+)")) or nil
        recipes[#recipes + 1] = r
      end
    end
  else
    return nil, "no trade skill API"
  end
  if not profession then return nil, "no open profession" end
  return { profession = profession, rank = rank, max = maxRank, skillLine = skillLine, count = #recipes, recipes = recipes }
end

local function containerSlots(bag)
  if C_Container and C_Container.GetContainerNumSlots then return C_Container.GetContainerNumSlots(bag) end
  return GetContainerNumSlots and GetContainerNumSlots(bag) or 0
end

local ItemInfo = (C_Item and C_Item.GetItemInfo) or GetItemInfo or function() end
local DetailedItemLevel = (C_Item and C_Item.GetDetailedItemLevelInfo) or GetDetailedItemLevelInfo
local ItemStats = (C_Item and C_Item.GetItemStats) or GetItemStats
local ItemSetInfo = (C_Item and C_Item.GetItemSetInfo) or GetItemSetInfo
local RESISTANCE_STATS = { ["0"] = "armor", ["1"] = "holy_resistance", ["2"] = "fire_resistance",
  ["3"] = "nature_resistance", ["4"] = "frost_resistance", ["5"] = "shadow_resistance", ["6"] = "arcane_resistance" }

local function itemNumber(value, low, high)
  if type(value) ~= "number" or (issecretvalue and api(issecretvalue, value)) then return end
  if value > low and value < high then return value end
end

local function itemDetail(link, id, gearOnly)
  local name, _, _, baseLevel, _, _, _, _, equipLoc, _, _, classID, subclass, _, _, setID = api(ItemInfo, link or id)
  if gearOnly and (type(equipLoc) ~= "string" or not equipLoc:match("^INVTYPE_") or equipLoc == "INVTYPE_NON_EQUIP"
      or equipLoc == "INVTYPE_BAG" or equipLoc == "INVTYPE_QUIVER" or equipLoc == "INVTYPE_AMMO") then return end
  local detail = {
    name = boundedText(name, 160),
    itemLevel = itemNumber((api(DetailedItemLevel, link or id)), 0, 10000) or itemNumber(baseLevel, 0, 10000),
  }
  if itemNumber(setID, 0, 1e9) then
    detail.setID = setID
    detail.setName = boundedText((api(ItemSetInfo, setID)), 100)
  end
  if type(link) == "string" then
    detail.displayName = boundedText(link:match("|h%[(.-)%]|h"), 160)
    -- Empty enchant and gem fields are significant in the signed suffix position.
    local suffix = tonumber(link:match("item:%d+:[^:|]*:[^:|]*:[^:|]*:[^:|]*:[^:|]*:(%-?%d+)[:|]"))
    if suffix and suffix ~= 0 then
      detail.suffixID = suffix
      local base, full = boundedText((api(ItemInfo, id)), 160), detail.displayName
      if base and full and #full > #base then
        if full:sub(1, #base + 1) == base .. " " then
          detail.suffixName = boundedText(full:sub(#base + 2), 80)
        elseif full:sub(-#base) == base then
          local prefix = full:sub(1, #full - #base)
          if prefix:match("%s$") or prefix:sub(-3) == "的" then
            detail.suffixName = boundedText(prefix:gsub("%s+$", ""), 80)
          end
        end
      end
    end
    local observed = api(ItemStats, link)
    if type(observed) == "table" then
      local stats = {}
      for key, value in pairs(observed) do
        if type(key) == "string" then
          local stat = key:match("^ITEM_MOD_([A-Z0-9_]+)_SHORT$")
          stat = stat and stat:lower() or RESISTANCE_STATS[key:match("^RESISTANCE(%d)_NAME$")]
          if stat and #stat <= 40 and itemNumber(value, -1e6, 1e6) and value ~= 0 then stats[stat] = value end
        end
      end
      if next(stats) then detail.stats = stats end
    end
  end
  detail.name = detail.name or detail.displayName
  return detail, equipLoc, classID, subclass
end

local function containerItem(bag, slot)
  if C_Container and C_Container.GetContainerItemInfo then
    local info = C_Container.GetContainerItemInfo(bag, slot)
    if info then return info.itemID, info.stackCount, info.hyperlink end
    return nil
  end
  local _, count, _, _, _, _, link, _, _, id = api(GetContainerItemInfo, bag, slot)
  return id or itemIDFromLink(link), count, link
end

local bagNames = {}

local function countBags(list, includeGear, previousNames)
  local counts, links, names = {}, {}, {}
  for _, bag in ipairs(list) do
    for slot = 1, containerSlots(bag) or 0 do
      local id, count, link = containerItem(bag, slot)
      if id then counts[id] = (counts[id] or 0) + (count or 1) end
      if previousNames and id and not names[id] then
        names[id] = previousNames[id]
          or boundedText((api(C_Item and C_Item.GetItemNameByID, id)), 100)
          or boundedText((api(ItemInfo, id)), 100)
          or (isPlainString(link) and boundedText(link:match("|h%[(.-)%]|h"), 100)) or false
      end
      if includeGear and id and type(link) == "string" and #link <= 512 then
        local row = links[link]
        if row then row[2] = row[2] + (count or 1) else links[link] = {id, count or 1} end
      end
    end
  end
  local out = {}
  for id, n in pairs(counts) do out[#out + 1] = { id, n } end
  table.sort(out, function(a, b) return a[1] < b[1] end)
  local ordered, gear = {}, {}
  for link in pairs(links) do ordered[#ordered + 1] = link end
  table.sort(ordered)
  for _, link in ipairs(ordered) do
    local row = links[link]
    local detail, loc = itemDetail(link, row[1], true)
    if detail then
      detail.equipLoc = loc
      row[3] = detail
      gear[#gear + 1] = row
    end
  end
  return out, #gear > 0 and gear or nil, names
end

-- Container IDs differ by client. Forever puts a reagent bag after the four bags and keeps the bank in
-- numbered character bank tabs; Classic Era has the bank container plus NUM_BANKBAGSLOTS bank bags.
local function containerLists()
  local index = Enum and Enum.BagIndex or {}
  local bags, seen = {}, {}
  local function add(list, id)
    if type(id) == "number" and not seen[id] then seen[id] = true; list[#list + 1] = id end
  end
  add(bags, index.Backpack or BACKPACK_CONTAINER or 0)
  for i = 1, 4 do add(bags, index["Bag_" .. i] or i) end
  add(bags, index.ReagentBag)
  local bank = {}
  if index.CharacterBankTab_1 then
    local i = 1
    while index["CharacterBankTab_" .. i] do add(bank, index["CharacterBankTab_" .. i]); i = i + 1 end
  else
    add(bank, index.Bank or BANK_CONTAINER or -1)
    local first = (NUM_BAG_SLOTS or 4) + 1
    for b = first, first + (NUM_BANKBAGSLOTS or 7) - 1 do add(bank, b) end
  end
  return bags, bank
end

local function collectBags()
  local items, gear, names = countBags((containerLists()), true, bagNames)
  bagNames = names
  local itemNames = {}
  -- One name per distinct item ID; leave the compact ID/count pairs unchanged.
  for id, name in pairs(names) do if name then itemNames[tostring(id)] = name end end
  local slot = INVSLOT_AMMO or 0
  local uses = api(UnitUsesAmmo, "player")
  local id = api(GetInventoryItemID, "player", slot) or itemIDFromLink(api(GetInventoryItemLink, "player", slot))
  local ammo
  if type(id) == "number" and id > 0 then
    local count = 0
    for _, row in ipairs(items) do if row[1] == id then count = row[2]; break end end
    ammo = { id = id, count = count, usesAmmo = uses }
  elseif uses ~= nil then
    ammo = { usesAmmo = uses }
  end
  return { money = GetMoney(), items = items, ammo = ammo, gear = gear, itemNames = next(itemNames) and itemNames or nil }
end

local bankOpen -- nil until a bank frame event says otherwise
local function collectBank()
  if bankOpen == false then return nil, "bank closed" end
  local _, list = containerLists()
  local items, gear = countBags(list, true)
  return { items = items, gear = gear }
end

local function collectLockouts()
  if not GetNumSavedInstances then return nil, "no lockout API" end
  local out = {}
  for i = 1, GetNumSavedInstances() do
    local name, id, reset, diff, locked, _, _, isRaid, maxPlayers, diffName, numEnc, encProgress = GetSavedInstanceInfo(i)
    if locked then out[#out + 1] = { name = name, resetIn = reset, difficulty = diffName, raid = isRaid, bosses = numEnc, killed = encProgress } end
  end
  return { lockouts = out }
end

-- Reputation as the reputation panel shows it. Collapsed headers are reported, not expanded:
-- expanding would change the player's UI state.
local function collectRep()
  local out, collapsed = {}, {}
  local modern = C_Reputation and C_Reputation.GetNumFactions and C_Reputation.GetFactionDataByIndex
  local n = modern and C_Reputation.GetNumFactions() or (GetNumFactions and GetNumFactions())
  if not n then return nil, "no reputation API" end
  local header, headerID
  for i = 1, n do
    local name, standing, lo, hi, value, isHeader, isCollapsed, hasRep, id
    if modern then
      local f = C_Reputation.GetFactionDataByIndex(i) or {}
      name, standing, lo, hi, value = f.name, f.reaction, f.currentReactionThreshold, f.nextReactionThreshold, f.currentStanding
      isHeader, isCollapsed, hasRep, id = f.isHeader, f.isCollapsed, f.isHeaderWithRep, f.factionID
    else
      local _
      name, _, standing, lo, hi, value, _, _, isHeader, isCollapsed, hasRep, _, _, id = GetFactionInfo(i)
    end
    if name then
      if isHeader then
        header, headerID = name, id
        if isCollapsed then collapsed[#collapsed + 1] = name end
      end
      if not isHeader or hasRep then
        out[#out + 1] = { id = id, name = name, group = header ~= name and header or nil,
          groupID = header ~= name and headerID or nil, standing = standing,
          label = standing and _G["FACTION_STANDING_LABEL" .. standing] or nil, value = value, min = lo, max = hi }
      end
    end
  end
  return { factions = out, collapsed = collapsed }
end

-- Talents per tree for the active group (and the other group when dual spec exists).
-- GetTalentTabInfo's returns differ between client generations, so points are summed from ranks.
local function talentGroup(group)
  local tabs = {}
  for tab = 1, GetNumTalentTabs() do
    local a, b = GetTalentTabInfo(tab, false, false, group)
    local name = type(a) == "string" and a or b
    local list, spent = {}, 0
    for i = 1, GetNumTalents(tab, false, false) do
      local tname, _, tier, column, rank, maxRank = GetTalentInfo(tab, i, false, false, group)
      if tname then
        rank = rank or 0
        spent = spent + rank
        if rank > 0 then list[#list + 1] = { name = tname, tier = tier, col = column, rank = rank, max = maxRank } end
      end
    end
    table.sort(list, function(x, y) return x.tier < y.tier or (x.tier == y.tier and x.col < y.col) end)
    tabs[#tabs + 1] = { name = name, points = spent, talents = list }
  end
  return tabs
end

-- Newer clients (Forever included) keep class talents in one C_Traits tree: nodes are split into
-- the three class trees by the two widest horizontal gaps, the way the talent window lays them out.
local function traitTalents()
  local T, CT = C_Traits, C_ClassTalents
  local cid = CT.GetActiveConfigID()
  local ci = cid and T.GetConfigInfo(cid)
  if type(ci) ~= "table" or type(ci.treeIDs) ~= "table" or not ci.treeIDs[1] then return nil, "no active talent config" end
  local nodes = {}
  for _, nid in ipairs(T.GetTreeNodes(ci.treeIDs[1]) or {}) do
    local ni = T.GetNodeInfo(cid, nid)
    local eid = type(ni) == "table" and ((ni.activeEntry and ni.activeEntry.entryID) or (ni.entryIDs and ni.entryIDs[1]))
    local e = eid and T.GetEntryInfo(cid, eid)
    local d = type(e) == "table" and e.definitionID and T.GetDefinitionInfo(e.definitionID)
    if type(d) == "table" then
      local name = d.overrideName
      if not name and d.spellID and C_Spell and C_Spell.GetSpellInfo then
        local sp = C_Spell.GetSpellInfo(d.spellID)
        name = type(sp) == "table" and sp.name or nil
      end
      nodes[#nodes + 1] = { name = name, spell = d.spellID, rank = tonumber(ni.ranksPurchased) or 0, max = tonumber(ni.maxRanks) or 0,
        x = tonumber(ni.posX) or 0, y = tonumber(ni.posY) or 0 }
    end
  end
  if #nodes == 0 then return nil, "no talent nodes" end
  local xs, seen = {}, {}
  for _, n in ipairs(nodes) do if not seen[n.x] then seen[n.x] = true; xs[#xs + 1] = n.x end end
  table.sort(xs)
  local gaps = {}
  for i = 2, #xs do gaps[#gaps + 1] = { at = xs[i], size = xs[i] - xs[i - 1] } end
  table.sort(gaps, function(a, b) return a.size > b.size end)
  local cuts = {}
  for i = 1, math.min(2, #gaps) do cuts[#cuts + 1] = gaps[i].at end
  table.sort(cuts)
  local trees = { { points = 0, talents = {} }, { points = 0, talents = {} }, { points = 0, talents = {} } }
  for _, n in ipairs(nodes) do
    local t = 1
    for _, c in ipairs(cuts) do if n.x >= c then t = t + 1 end end
    n.tree = t
  end
  for t = 1, 3 do
    local ys, cols, sy, sx = {}, {}, {}, {}
    for _, n in ipairs(nodes) do
      if n.tree == t then
        if not sy[n.y] then sy[n.y] = true; ys[#ys + 1] = n.y end
        if not sx[n.x] then sx[n.x] = true; cols[#cols + 1] = n.x end
      end
    end
    table.sort(ys); table.sort(cols)
    local rowOf, colOf = {}, {}
    for i, v in ipairs(ys) do rowOf[v] = i end
    for i, v in ipairs(cols) do colOf[v] = i end
    for _, n in ipairs(nodes) do
      if n.tree == t then
        trees[t].points = trees[t].points + n.rank
        if n.rank > 0 then
          trees[t].talents[#trees[t].talents + 1] = { name = n.name, spell = n.spell, tier = rowOf[n.y], col = colOf[n.x], rank = n.rank, max = n.max }
        end
      end
    end
    table.sort(trees[t].talents, function(a, b) return a.tier < b.tier or (a.tier == b.tier and a.col < b.col) end)
  end
  return { active = 1, source = "C_ClassTalents", unspent = UnitCharacterPoints and UnitCharacterPoints("player") or nil,
    groups = { { group = 1, trees = trees } } }
end

local function collectTalents()
  if not (GetNumTalentTabs and GetTalentInfo and GetNumTalents and GetNumTalentTabs() > 0) then
    if C_ClassTalents and C_ClassTalents.GetActiveConfigID and C_Traits and C_Traits.GetTreeNodes then return traitTalents() end
    return nil, "no talent API"
  end
  local active = GetActiveTalentGroup and GetActiveTalentGroup() or 1
  local groups = GetNumTalentGroups and GetNumTalentGroups() or 1
  local out = { active = active, unspent = UnitCharacterPoints and UnitCharacterPoints("player") or nil, groups = {} }
  for g = 1, groups do out.groups[#out.groups + 1] = { group = g, trees = talentGroup(g) } end
  return out
end

-- Forever's legacy tree (C_Traits config type 3), the same reads DungeonsForeverClass makes:
-- each node's rank, position, points needed in the tree, and its spell name and description.
-- TraitTree and TraitCurrency in the Forever 1.60.1 client (https://wuxianwow.com/legacy).
local LEGACY_TREES = { {1187, "专业"}, {1188, "冒险"}, {1189, "充裕"} }
local LEGACY_CURRENCY, LEGACY_MAX = 4225, 16
local function collectLegacy()
  local T = C_Traits
  if type(T) ~= "table" then return nil, "no legacy tree API" end
  local configs = api(T.GetConfigsByType, 3)
  local cid = type(configs) == "table" and configs[1]
  if type(cid) ~= "number" then return nil, "no legacy tree config" end
  local ci = api(T.GetConfigInfo, cid)
  if type(ci) ~= "table" or type(ci.treeIDs) ~= "table" then return nil, "no legacy trees" end
  local configured = {}
  for _, tid in ipairs(ci.treeIDs) do if type(tid) == "number" then configured[tid] = true end end
  local out, rankSpent, currency = { trees = {}, max = LEGACY_MAX }, 0, nil
  for _, knownTree in ipairs(LEGACY_TREES) do
    local tid, name = knownTree[1], knownTree[2]
    local nodes = configured[tid] and api(T.GetTreeNodes, tid)
    if type(nodes) == "table" and #nodes > 0 then
      local tree = { id = tid, name = name, spent = 0, nodes = {} }
      for _, nid in ipairs(nodes) do
        local ni = api(T.GetNodeInfo, cid, nid)
        local rank = type(ni) == "table" and ni.ID ~= 0 and tonumber(ni.ranksPurchased)
        if rank then
          local nd = { id = nid, rank = rank, max = tonumber(ni.maxRanks),
            x = (tonumber(ni.posX) or 0), y = (tonumber(ni.posY) or 0) }
          for _, c in ipairs(type(ni.conditionIDs) == "table" and ni.conditionIDs or {}) do
            local cd = api(T.GetConditionInfo, cid, c)
            local need = type(cd) == "table" and tonumber(cd.spentAmountRequired) or 0
            if need > (nd.needSpent or 0) then nd.needSpent = need end
          end
          local entry = type(ni.activeEntry) == "table" and ni.activeEntry.entryID
          if not entry and type(ni.entryIDs) == "table" and #ni.entryIDs == 1 then entry = ni.entryIDs[1] end
          local e = type(entry) == "number" and api(T.GetEntryInfo, cid, entry)
          local d = type(e) == "table" and type(e.definitionID) == "number" and api(T.GetDefinitionInfo, e.definitionID)
          if type(d) == "table" and type(d.spellID) == "number" then
            nd.spell = d.spellID
            local spells = type(C_Spell) == "table" and C_Spell or {}
            local sp = api(spells.GetSpellInfo, d.spellID)
            if type(sp) == "table" and isPlainString(sp.name) then nd.name = sp.name end
            local desc = api(spells.GetSpellDescription, d.spellID)
            if isPlainString(desc) and desc ~= "" then nd.desc = desc:sub(1, 400) end
          end
          tree.spent = tree.spent + nd.rank
          tree.nodes[#tree.nodes + 1] = nd
        end
      end
      if #tree.nodes ~= #nodes then
        tree.spent = nil -- a partial node read cannot establish the tree's spend
        rankSpent = nil
      elseif rankSpent then
        rankSpent = rankSpent + tree.spent
      end
      -- Currency 4225 is shared across the trees. Read it once, never sum copies.
      if not currency then
        -- Include staged changes, as GetNodeInfo does for the displayed ranks.
        local rows = api(T.GetTreeCurrencyInfo, cid, tid, false)
        for _, row in ipairs(type(rows) == "table" and rows or {}) do
          if type(row) == "table" and row.traitCurrencyID == LEGACY_CURRENCY then currency = row; break end
        end
      end
      table.sort(tree.nodes, function(a, b) return a.y < b.y or (a.y == b.y and a.x < b.x) end)
      out.trees[#out.trees + 1] = tree
    end
  end
  if #out.trees == 0 then return nil, "no readable legacy nodes" end
  if currency then
    out.available, out.total, out.spent = tonumber(currency.quantity), tonumber(currency.maxQuantity), tonumber(currency.spent)
  end
  if #out.trees == #LEGACY_TREES then out.spent = out.spent or rankSpent end
  if out.spent and out.available then out.earned = out.spent + out.available end
  return out
end

-- The Blizzard provider uses the same explored-only API. The static client index
-- supplies the full set and groups every tile of a single overlay under one ID.
local function collectExploration()
  local maps = type(addon) == "table" and addon.explorationMaps
  local getTextures = type(C_MapExplorationInfo) == "table" and C_MapExplorationInfo.GetExploredMapTextures
  local getArt = type(C_Map) == "table" and C_Map.GetMapArtID
  if type(maps) ~= "table" or type(getTextures) ~= "function" or type(getArt) ~= "function" then
    return nil, "no map exploration API"
  end
  local out = { zones = {} }
  for mapID, map in pairs(maps) do
    if api(getArt, mapID) == map.artID then
      -- On a supported map a successful nil result means no revealed textures.
      local ok, overlays = pcall(getTextures, mapID)
      if ok and (overlays == nil or type(overlays) == "table") then
        local known, seen = true, {}
        for _, overlay in ipairs(overlays or {}) do
          local files = type(overlay) == "table" and overlay.fileDataIDs
          local matched = false
          for _, file in ipairs(type(files) == "table" and files or {}) do
            local id = type(file) == "number" and map.textures[file]
            if id then seen[id], matched = true, true end
          end
          if not matched then known = false; break end -- never report a mismatched map as unexplored
        end
        if known then
          local explored = {}
          for id in pairs(seen) do explored[#explored + 1] = id end
          table.sort(explored)
          out.zones[#out.zones + 1] = { mapID = mapID, artID = map.artID, explored = explored }
        end
      end
    end
  end
  if #out.zones == 0 then return nil, "no supported map art returned exploration" end
  table.sort(out.zones, function(a, b) return a.mapID < b.mapID end)
  return out
end

-- Quests an NPC actually offered when the player opened its dialog. Lets the assistant learn
-- what quest data gets wrong (a missing prerequisite, a higher level gate). Reads only the
-- dialog the player opened; nothing is clicked or requested.
local MAX_OFFER_NPCS = 300
local function dialogNpc()
  local guid = UnitGUID and UnitGUID("npc")
  if type(guid) ~= "string" then return nil end
  local kind, id = guid:match("^(%a+)%-%d+%-%d+%-%d+%-%d+%-(%d+)%-")
  if kind ~= "Creature" then return nil end
  return tonumber(id)
end

-- full = the list is everything the NPC offers right now (gossip or greeting window);
-- a single quest detail window only proves that one quest is offered.
local function offeredQuests(event)
  local ids = {}
  if event == "GOSSIP_SHOW" then
    if not (C_GossipInfo and C_GossipInfo.GetAvailableQuests) then return nil end
    for _, q in ipairs(C_GossipInfo.GetAvailableQuests() or {}) do
      if not q.questID then return nil end
      ids[#ids + 1] = q.questID
    end
    return ids, true
  elseif event == "QUEST_GREETING" then
    if not (GetNumAvailableQuests and GetAvailableQuestInfo) then return nil end
    for i = 1, GetNumAvailableQuests() do
      local id = select(5, GetAvailableQuestInfo(i))
      if not id then return nil end
      ids[#ids + 1] = id
    end
    return ids, true
  elseif event == "QUEST_DETAIL" then
    local id = GetQuestID and GetQuestID()
    if not id or id == 0 then return nil end
    return { id }, false
  end
end

-- The game's next weekly reset (epoch seconds), or nil when the client has no such API.
local WEEK = 7 * 86400
local function nextWeeklyReset()
  local api = C_DateAndTime and C_DateAndTime.GetSecondsUntilWeeklyReset
  if type(api) ~= "function" then return nil end
  local ok, seconds = pcall(api)
  if not ok or type(seconds) ~= "number" or seconds <= 0 or seconds > WEEK then return nil end
  return time() + math.floor(seconds)
end

local function recordOffers(event)
  local npc = dialogNpc()
  if not npc then return end
  local ids, full = offeredQuests(event)
  if not ids then return end
  chardb.offers = chardb.offers or {}
  local level = UnitLevel("player")
  local prev = chardb.offers[npc]
  local q = {}
  local since = time()
  local reset = nextWeeklyReset()
  -- A detail window adds to the same week's list only: weekly givers rotate what they offer at reset.
  if not full and prev and prev.lvl == level and (not reset or (prev.since or prev.t or 0) >= reset - WEEK) then
    for _, id in ipairs(prev.q or {}) do q[#q + 1] = id end
    full = prev.full
    since = prev.since or prev.t or since
  end
  for _, id in ipairs(ids) do
    local seen = false
    for _, x in ipairs(q) do if x == id then seen = true break end end
    if not seen then q[#q + 1] = id end
  end
  table.sort(q)
  chardb.offers[npc] = { t = time(), since = since, lvl = level, q = q, full = full or false }
  local list = {}
  for id, e in pairs(chardb.offers) do list[#list + 1] = { npc = id, t = e.t, since = e.since or e.t, lvl = e.lvl, q = e.q, full = e.full } end
  table.sort(list, function(a, b) return a.t > b.t end)
  for i = #list, MAX_OFFER_NPCS + 1, -1 do chardb.offers[list[i].npc] = nil; list[i] = nil end
  emit("offers", { npcs = list, nextWeeklyReset = reset })
end

local EQUIP_TOOLTIP = "ForeverLinkEquipmentTooltip"
local equipTooltip

local function enchantTooltipText(slot, link)
  local itemString = link:match("|H([^|]+)|h") or link
  local plain, replaced = itemString:gsub("^(item:%d+:)%d+", "%10", 1)
  if replaced == 0 then return end
  equipTooltip = equipTooltip or api(CreateFrame, "GameTooltip", EQUIP_TOOLTIP, UIParent, "GameTooltipTemplate")
  local tip = equipTooltip
  if not tip then return end

  api(tip.SetOwner, tip, UIParent, "ANCHOR_NONE")
  api(tip.ClearLines, tip)
  api(tip.SetHyperlink, tip, plain)
  local baseline = {}
  for i = 1, api(tip.NumLines, tip) or 0 do
    local line = _G[EQUIP_TOOLTIP .. "TextLeft" .. i]
    local text = line and api(line.GetText, line)
    if type(text) == "string" then baseline[text] = (baseline[text] or 0) + 1 end
  end

  local result
  if next(baseline) then
    api(tip.ClearLines, tip)
    api(tip.SetInventoryItem, tip, "player", slot)
    for i = 1, api(tip.NumLines, tip) or 0 do
      local line = _G[EQUIP_TOOLTIP .. "TextLeft" .. i]
      local text = line and api(line.GetText, line)
      if type(text) == "string" and (baseline[text] or 0) > 0 then
        baseline[text] = baseline[text] - 1
      elseif type(text) == "string" and #text > 0 and #text <= 200 then
        -- Ignore inventory-only differences such as binding and durability. Require
        -- a single extra green line, the standard color for a permanent enchant.
        local r, g, b = api(line.GetTextColor, line)
        if r and g and b and g > r and g > b then
          if result then result = nil; break end
          result = text
        end
      end
    end
  end
  api(tip.Hide, tip)
  return result
end

local equipLevelsMissing, equipRetrying

-- Equipped items by inventory slot (1 head .. 19 tabard); empty slots are left out.
local function collectEquip(durabilityOnly)
  if not (GetInventoryItemID or GetInventoryItemLink) then return nil, "no inventory API" end
  local out, missing = {}, false
  for slot = 1, 19 do
    local link = api(GetInventoryItemLink, "player", slot)
    if not isPlainString(link) then link = nil end
    local id = itemNumber((api(GetInventoryItemID, "player", slot)), 0, math.huge) or itemIDFromLink(link)
    if id then
      local cur, max = api(GetInventoryItemDurability, slot)
      local detail, equipLoc, classID, subclassID
      if durabilityOnly then detail = {} else detail, equipLoc, classID, subclassID = itemDetail(link, id) end
      detail.cur, detail.max = cur, max
      if not durabilityOnly then
        local field = type(link) == "string" and link:match("item:%d+:(%d*)[:|]")
        local enchant = field and tonumber(field)
        detail.enchantUnknown = not field or nil
        if enchant and enchant > 0 then
          detail.enchant = enchant
          detail.enchantText = enchantTooltipText(slot, link)
        end
        if slot == 16 or slot == 17 then detail.equipLoc = equipLoc end
        if slot == 18 and classID == 2 then detail.subclass = subclassID end
        if not detail.itemLevel then missing = true end
      end
      out[#out + 1] = { slot, id, next(detail) and detail or nil }
    end
  end
  if not durabilityOnly then equipLevelsMissing = missing end
  return { items = out }
end

local function collectRepair()
  local copper, canRepair = api(GetRepairAllCost)
  if type(copper) ~= "number" or (canRepair == false and copper > 0) then return nil, "no repair quote at this merchant" end
  local equipment = collectEquip(true)
  local missing
  for _, item in ipairs(equipment and equipment.items or {}) do
    local d = item[3]
    if d and type(d.cur) == "number" and type(d.max) == "number" then
      missing = (missing or 0) + math.max(0, d.max - d.cur)
    end
  end
  return { copper = copper, missing = missing }
end

local function attackPower(fn)
  local base, pos, neg = api(fn, "player")
  if type(base) == "number" then return { base = base, pos = pos, neg = neg } end
end

-- Direct physical equip effects for the legacy estimate and for inspecting the gear.
-- The native ranged character-sheet total uses its own modifier and does not add this subtotal.
local function equippedHitPercent()
  equipTooltip = equipTooltip or api(CreateFrame, "GameTooltip", EQUIP_TOOLTIP, UIParent, "GameTooltipTemplate")
  local tip = equipTooltip
  if not (tip and GetInventoryItemID) then return end
  local total, found = 0, false
  for slot = 1, 19 do
    if api(GetInventoryItemID, "player", slot) then
      api(tip.SetOwner, tip, UIParent, "ANCHOR_NONE")
      api(tip.ClearLines, tip)
      api(tip.SetInventoryItem, tip, "player", slot)
      for i = 1, api(tip.NumLines, tip) or 0 do
        local line = _G[EQUIP_TOOLTIP .. "TextLeft" .. i]
        local text = line and api(line.GetText, line)
        if type(text) == "string" and #text <= 200 and not text:find("法术", 1, true) and not text:lower():find("spell", 1, true) then
          local zh = text:match("^装备：%s*(.+)") or text:match("^装备:%s*(.+)")
          local n = zh and (zh:match("^命中几率提高%s*(%d+%.?%d*)%s*%%") or zh:match("击中目标的几率提高%s*(%d+%.?%d*)%s*%%"))
            or text:match("^Equip:.*[Cc]hance to hit[^%d]-by%s*(%d+%.?%d*)%s*%%")
          if n then total = total + tonumber(n); found = true end
        end
      end
    end
  end
  if found then return total end
  return 0
end

local function collectStats()
  local speed, min, max = api(UnitRangedDamage, "player")
  local main, off = api(UnitAttackSpeed, "player")
  local _, armor = api(UnitArmor, "player")
  local attributes, resistances, ratingBonus = {}, {}, {}
  for i, name in ipairs({ "strength", "agility", "stamina", "intellect", "spirit" }) do
    local _, effective = api(UnitStat, "player", i)
    attributes[name] = effective
  end
  for i, name in ipairs({ "holy", "fire", "nature", "frost", "shadow", "arcane" }) do
    local _, effective = api(UnitResistance, "player", i)
    resistances[name] = effective
  end
  for key, id in pairs({ meleeHit = CR_HIT_MELEE, rangedHit = CR_HIT_RANGED, spellHit = CR_HIT_SPELL,
    meleeCrit = CR_CRIT_MELEE, rangedCrit = CR_CRIT_RANGED, spellCrit = CR_CRIT_SPELL,
    meleeHaste = CR_HASTE_MELEE, rangedHaste = CR_HASTE_RANGED, spellHaste = CR_HASTE_SPELL,
    defense = CR_DEFENSE_SKILL, expertise = CR_EXPERTISE, dodge = CR_DODGE, parry = CR_PARRY, block = CR_BLOCK }) do
    ratingBonus[key] = api(GetCombatRatingBonus, id)
  end
  local data = {
    rangedAP = attackPower(UnitRangedAttackPower), meleeAP = attackPower(UnitAttackPower),
    rangedCrit = api(GetRangedCritChance), meleeCrit = api(GetCritChance), hitModifier = api(GetHitModifier),
    rangedHitModifier = api(GetRangedHitModifier),
    rangedDamage = speed and { min = min, max = max, speed = speed } or nil,
    attackSpeed = main and { main = main, off = off } or nil,
    attributes = next(attributes) and attributes or nil, resistances = next(resistances) and resistances or nil,
    armor = armor, healthMax = api(UnitHealthMax, "player"),
    manaMax = api(UnitPowerMax, "player", 0) or api(UnitManaMax, "player"),
    ratingBonus = next(ratingBonus) and ratingBonus or nil,
  }
  if next(data) then data.itemHitPercent = equippedHitPercent() end
  if next(data) then return data end
  return nil, "no supported stat reads"
end

local function collectAuras()
  local modern = C_UnitAuras and C_UnitAuras.GetAuraDataByIndex
  if not (modern or UnitBuff) then return nil, "no player buff API" end
  local buffs, clock = {}, api(GetTime)
  local textureOnly = false
  for i = 1, 64 do
    local name, spellID, expires
    if modern then
      local ok, aura = pcall(modern, "player", i, "HELPFUL")
      if not ok then modern = nil
      elseif type(aura) == "table" then name, spellID, expires = aura.name, aura.spellId, aura.expirationTime end
    end
    if not modern then
      if not UnitBuff then return nil, "no usable player buff API" end
      local ok, a, _, c, _, _, f, g, _, _, j, k = pcall(UnitBuff, "player", i)
      if not ok then return nil, "player buffs unavailable" end
      name = a
      if type(c) == "string" or type(g) == "number" then
        spellID, expires = k, g -- legacy rank and icon precede count
      else
        spellID, expires = j, f
      end
    end
    if name == nil then break end
    if type(name) == "string" and not name:find("\\", 1, true) then
      local remaining = type(expires) == "number" and expires > 0 and clock and math.max(0, math.ceil(expires - clock)) or nil
      buffs[#buffs + 1] = { name = name, spellID = type(spellID) == "number" and spellID or nil, remainingSeconds = remaining }
    else
      textureOnly = true
    end
  end
  if textureOnly then return nil, "player buff API returned textures without names" end
  return { buffs = buffs }
end

local function cooldownRemaining(start, duration, enabled, clock)
  if api(issecretvalue, start) or api(issecretvalue, duration) then return end
  if type(start) ~= "number" or type(duration) ~= "number" or type(clock) ~= "number"
    or enabled == 0 or enabled == false then return end
  -- Round up so a positive fraction of a second still counts as a cooldown.
  return duration == 0 and 0 or math.max(0, math.ceil(start + duration - clock))
end

local function itemCooldown(id, clock, slot)
  local start, duration, enabled = api(C_Container and C_Container.GetItemCooldown, id)
  if type(start) ~= "number" or type(duration) ~= "number" then
    start, duration, enabled = api(GetItemCooldown, id)
  end
  local remaining = cooldownRemaining(start, duration, enabled, clock)
  if slot then
    local equippedStart, equippedDuration, equippedEnabled = api(GetInventoryItemCooldown, "player", slot)
    local equipped = cooldownRemaining(equippedStart, equippedDuration, equippedEnabled, clock)
    if equipped ~= nil then remaining = math.max(remaining or 0, equipped) end
  end
  return remaining
end

local function collectMeta()
  local data = { bindLocation = api(GetBindLocation) }
  local skills = collectSkills()
  for _, skill in ipairs(skills and skills.skills or {}) do
    if (skill.skillLine == 762 or RIDING[skill.name]) and type(skill.rank) == "number" then
      data.ridingRank = math.max(data.ridingRank or 0, skill.rank)
    end
  end
  local currency = C_CurrencyInfo or {}
  local count = api(currency.GetCurrencyListSize or GetCurrencyListSize)
  if type(count) == "number" then
    local rows = {}
    for i = 1, math.min(count, 100) do
      if currency.GetCurrencyListInfo then
        local row = api(currency.GetCurrencyListInfo, i)
        if type(row) == "table" and row.name and not row.isHeader then
          rows[#rows + 1] = { id = row.currencyID, name = row.name, quantity = row.quantity }
        end
      else
        local name, header, _, _, _, quantity = api(GetCurrencyListInfo, i)
        if type(name) == "string" and not header and type(quantity) == "number" then
          rows[#rows + 1] = { name = name, quantity = quantity }
        end
      end
    end
    data.currencies = rows
  end
  local remaining = itemCooldown(6948, api(GetTime))
  if remaining ~= nil then data.hearthCooldown = { remainingSeconds = remaining, ready = remaining == 0 } end
  if next(data) then return data end
  return nil, "no supported character metadata read"
end

-- Which auction house the player opened. Gadgetzan, Booty Bay and Everlook are the only auction
-- houses in their zones, so the zone tells a neutral house from the player's faction house.
local NEUTRAL_AH_MAPS = { [1446] = true, [1434] = true, [1452] = true, [71] = true, [210] = true, [224] = true, [83] = true }
local NEUTRAL_AH_ZONES = { ["Tanaris"] = true, ["Stranglethorn Vale"] = true, ["Cape of Stranglethorn"] = true, ["Winterspring"] = true,
  ["塔纳利斯"] = true, ["荆棘谷"] = true, ["荆棘谷海角"] = true, ["冬泉谷"] = true }
local MAX_AH_VISITS = 40
-- Only an auction house opened in this session labels prices; Auctionator's saved values may be from either house.
local sessionMarket
local openAuction, waitingForOwned, mailboxOpen
local RESULT_LIMIT = 500
local LOT_LOOKBACK = 3 * 86400 -- up to 48h listed, plus time for delivery and the inbox read
local SALE_DELAY = 3600
local AUCTION_MAIL_LIFETIME = 30 * 86400

local function trimAuctionRows(rows, field, at)
  while rows[1] and (#rows > RESULT_LIMIT or rows[1][field] < at - AUCTION_MAIL_LIFETIME) do
    table.remove(rows, 1)
  end
end

local function pendingAuctions()
  if not chardb.pendingAuctions then chardb.pendingAuctions = {notices = {}, owned = {}} end
  return chardb.pendingAuctions
end

local function emitAuctionPending(at)
  local state = pendingAuctions()
  trimAuctionRows(state.notices, "at", at)
  trimAuctionRows(state.owned, "seenAt", at)
  local owned, items, names = {}, {}, {}
  for _, row in ipairs(state.notices) do
    if row.item then items[row.item] = true end
    names[row.name] = true
  end
  for _, row in ipairs(state.owned) do
    owned[#owned + 1] = {item = row.item, name = row.name, quantity = row.quantity, gross = row.gross,
      house = row.house, seenAt = row.seenAt}
    items[row.item] = true
  end
  local lots = {}
  for _, row in ipairs(chardb.auctionLots or {}) do
    if items[row.item] or names[row.name] then
      lots[#lots + 1] = {item = row.item, name = row.name, quantity = row.quantity, buyout = row.buyout,
        house = row.house, at = row.firstSeen or row.at, lastSeenAt = row.at}
    end
  end
  emit("auctionPending", {notices = state.notices, owned = owned, lots = lots})
end

local function observeSoldRows(sold, house, at)
  local changed = not chardb.pendingAuctions
  local state, used = pendingAuctions(), {}
  for _, row in ipairs(sold) do
    local found
    for _, previous in ipairs(state.owned) do
      if not used[previous] and previous.house == house then
        if row.auctionID then
          found = row.auctionID == previous.auctionID
        else
          found = not previous.auctionID and not previous.left and at - previous.seenAt <= SALE_DELAY
            and row.item == previous.item and row.quantity == previous.quantity and row.gross == previous.gross
        end
        if found then
          used[previous] = true
          if not previous.name and row.name then previous.name, changed = row.name, true end
          break
        end
      end
    end
    if not found then
      row.house, row.seenAt = house, at
      state.owned[#state.owned + 1] = row
      used[row], changed = true, true
    end
  end
  for _, row in ipairs(state.owned) do
    if row.house == house and not row.auctionID and not used[row] then row.left = true end
  end
  if changed then emitAuctionPending(at) end
end

local function auctionItemName(id)
  return api(C_Item and (C_Item.GetItemNameByID or C_Item.GetItemInfo) or GetItemInfo, id)
end

local function modernOwned()
  return not (Auctionator and Auctionator.Constants and Auctionator.Constants.IsLegacyAH and GetNumAuctionItems)
    and C_AuctionHouse and C_AuctionHouse.GetNumOwnedAuctions and C_AuctionHouse.GetOwnedAuctionInfo
end

local function readOwned(event)
  local modern = not not modernOwned()
  if not openAuction or event ~= (modern and "OWNED_AUCTIONS_UPDATED" or "AUCTION_OWNED_LIST_UPDATE") then return end
  if not modern and not (GetNumAuctionItems and GetAuctionItemInfo and GetAuctionItemTimeLeft) then return end
  local items, sold, names, at = {}, {}, {}, time()
  local statuses = Enum and Enum.AuctionStatus
  for i = 1, modern and C_AuctionHouse.GetNumOwnedAuctions() or GetNumAuctionItems("owner") do
    local id, quantity, buyout, bid, bucket, name, auctionID, soldRow, active
    if modern then
      local info = C_AuctionHouse.GetOwnedAuctionInfo(i)
      if not (info and info.itemKey) then return end -- incomplete cache, wait for the next update
      soldRow = info.status == (statuses and statuses.Sold or 1)
      active = info.status == (statuses and statuses.Active or 0)
      -- buyoutAmount covers the whole auction on this client, as the legacy total does.
      id, quantity, buyout, bid, auctionID = info.itemKey.itemID, info.quantity, info.buyoutAmount, info.bidAmount, info.auctionID
      name = auctionItemName(id)
      local seconds = info.timeLeftSeconds
      if seconds then bucket = seconds < 1800 and 1 or seconds < 7200 and 2 or seconds < 43200 and 3 or 4 end
    else
      local label, _, count, _, _, _, _, _, _, total, offer, _, _, _, _, saleStatus, item = GetAuctionItemInfo("owner", i)
      soldRow = saleStatus == 1 -- Classic Era FrameXML's GetAuctionItemInfo("owner") saleStatus
      active = not soldRow
      id = item or (GetAuctionItemLink and itemIDFromLink(GetAuctionItemLink("owner", i)))
      name, quantity, buyout, bid = label, count, total, offer
      if active then bucket = GetAuctionItemTimeLeft("owner", i) end
    end
    if (active or soldRow) and not (id and quantity) then return end
    if active and quantity > 0 then
      buyout = buyout or 0
      names[id] = isPlainString(name) and name or nil
      items[#items + 1] = {item = id, quantity = quantity, buyout = buyout,
        unitBuyout = math.floor(buyout / quantity + 0.5), timeLeft = bucket}
    elseif soldRow and quantity > 0 then
      -- The winning bid takes precedence if the API also reports the original buyout.
      local gross = bid and bid > 0 and bid or (buyout and buyout > 0 and buyout or nil)
      sold[#sold + 1] = {item = id, name = isPlainString(name) and name or nil, quantity = quantity,
        gross = gross, auctionID = auctionID}
    end
  end
  waitingForOwned = false
  table.sort(items, function(a, b)
    if a.item ~= b.item then return a.item < b.item end
    if a.quantity ~= b.quantity then return a.quantity < b.quantity end
    if a.unitBuyout ~= b.unitBuyout then return a.unitBuyout < b.unitBuyout end
    return (a.timeLeft or 0) < (b.timeLeft or 0)
  end)
  local houses = chardb.auctions or {}
  chardb.auctions = houses
  local lots, seen, previousLots = {}, {}, {}
  local function lotKey(row, house) return table.concat({house, row.item, row.quantity, row.unitBuyout}, ":") end
  for _, row in ipairs(chardb.auctionLots or {}) do previousLots[lotKey(row, row.house)] = row end
  local function keep(row, house, observed)
    local key = lotKey(row, house)
    if seen[key] or #lots >= RESULT_LIMIT or observed < at - LOT_LOOKBACK then return end
    seen[key] = true
    local old = previousLots[key]
    if old and old.at < at - LOT_LOOKBACK then old = nil end
    lots[#lots + 1] = {item = row.item, quantity = row.quantity, buyout = row.buyout, unitBuyout = row.unitBuyout,
      house = house, at = observed, firstSeen = old and (old.firstSeen or old.at) or observed,
      name = row.name or names[row.item] or (old and old.name)}
  end
  for _, row in ipairs(items) do keep(row, sessionMarket, at) end
  for _, row in ipairs(chardb.auctionLots or {}) do keep(row, row.house, row.at) end
  chardb.auctionLots = lots
  observeSoldRows(sold, sessionMarket, at)
  local previous = houses[sessionMarket]
  if previous and json(previous.items) == json(items) then return end
  houses[sessionMarket] = {at = at, items = items}
  emit("auctions", {houses = houses})
end

local function auctionSubject(template, subject)
  if not template or not subject then return false end
  local pattern = template:gsub("%%%d+%$s", "%%s"):gsub("([^%w])", "%%%1"):gsub("%%%%s", ".+")
  return subject:match("^" .. pattern .. "$") ~= nil
end

local function resultHouse(row)
  local house, listedAt = "house-unknown", nil
  for _, lot in ipairs(chardb.auctionLots or {}) do
    if lot.at >= row.at - LOT_LOOKBACK and lot.item == row.item and lot.quantity == row.quantity
      and (not row.gross or (lot.buyout or lot.unitBuyout * lot.quantity) == row.gross) then
      if listedAt and house ~= lot.house then return "house-unknown" end
      house, listedAt = lot.house, math.max(listedAt or 0, lot.at)
    end
  end
  return house, listedAt
end

local function invoiceItemID(name)
  local id = C_Item and C_Item.GetItemInfoInstant and C_Item.GetItemInfoInstant(name)
  if id then return id end
  local getName = C_Item and C_Item.GetItemNameByID or GetItemInfo
  if not getName then return end
  for _, lot in ipairs(chardb.auctionLots or {}) do
    if getName(lot.item) == name then
      if id and id ~= lot.item then return nil end
      id = lot.item
    end
  end
  return id
end

-- GetInboxItem returns name, itemID, texture, count, quality, canUse on current clients and
-- name, texture, count, quality, canUse on older ones.
local function inboxAttachment(mail, slot)
  local name, a, b, c, d = api(GetInboxItem, mail, slot)
  if not name then return end
  local id, count
  if type(d) == "boolean" then count = b else id, count = type(a) == "number" and a or nil, c end
  id = id or itemIDFromLink(api(GetInboxItemLink, mail, slot)) or invoiceItemID(name)
  return id, type(count) == "number" and count > 0 and count or 1, name
end

local function emitAuctionResults(owner)
  local items, deposits = {}, {}
  for _, entry in ipairs(db.auctionResults or {}) do
    if entry.owner == owner then items[#items + 1] = entry.result end
  end
  for _, entry in ipairs(chardb.pendingAuctionDeposits or {}) do deposits[#deposits + 1] = entry.result end
  emit("auctionResults", {items = items, pendingDeposits = deposits})
end

local function readAuctionMail()
  if not (mailboxOpen and GetInboxNumItems and GetInboxHeaderInfo and GetInboxInvoiceInfo) then return end
  local at, owner, used = time(), characterKey(), {}
  local records = db.auctionResults or {}
  local deposits, usedDeposits = {}, {}
  for i = 1, GetInboxNumItems() do
    local _, _, _, subject, money, _, days, _, _, returned, _, canReply, gm = GetInboxHeaderInfo(i)
    if type(days) == "number" and days > 0 and not (returned or canReply or gm) then
      local invoice, name, _, bid, buyout, deposit, cut, _, _, _, count = GetInboxInvoiceInfo(i)
      local row
      local expired = auctionSubject(AUCTION_EXPIRED_MAIL_SUBJECT, subject)
      local cancelled = auctionSubject(AUCTION_REMOVED_MAIL_SUBJECT, subject)
      if (expired or cancelled) and GetInboxItem then
        local itemName, id, _, quantity = GetInboxItem(i, 1)
        if itemName then
          row = {status = expired and "expired" or "cancelled", item = id or invoiceItemID(itemName), name = itemName,
            quantity = quantity, depositLost = deposit}
        end
      elseif invoice == "buyer" or auctionSubject(AUCTION_WON_MAIL_SUBJECT, subject) then
        local id, quantity, itemName = inboxAttachment(i, 1)
        itemName = itemName or name
        if itemName then
          -- The buyer invoice displays bid as Amount Paid. A listed buyout alone is not a receipt.
          local paid = invoice == "buyer" and type(bid) == "number" and bid > 0 and bid or nil
          row = {status = "bought", item = id or invoiceItemID(itemName), name = itemName, pricePaid = paid,
            quantity = type(count) == "number" and count > 0 and count or quantity}
        end
      elseif invoice == "seller" and name then
        local gross = bid and bid > 0 and bid or buyout
        local net = money and money > 0 and money or (gross and deposit and cut and gross + deposit - cut)
        row = {status = "sold", item = invoiceItemID(name), name = name, quantity = count, gross = gross,
          depositReturned = deposit, cut = cut, net = net}
      elseif invoice == "seller_temp_invoice" and name and type(deposit) == "number" and deposit >= 0 then
        -- The temporary invoice can quote the deposit but does not deliver any gold.
        local gross = bid and bid > 0 and bid or buyout
        local key, expires = json({name, count or 0, gross or 0, deposit}), at + days * 86400
        local entry
        for _, previous in ipairs(chardb.pendingAuctionDeposits or {}) do
          if not usedDeposits[previous] and previous.key == key and math.abs(previous.expires - expires) <= 120 then
            entry = previous
            break
          end
        end
        entry = entry or {key = key, expires = expires, result = {item = invoiceItemID(name), name = name,
          quantity = count, gross = gross, depositReturned = deposit, at = at}}
        usedDeposits[entry] = true
        deposits[#deposits + 1] = entry
      end
      if row then
        -- No stable mail ID. Match by item and inferred expiration, one record per visible letter.
        local bought = row.status == "bought"
        local key = json({row.status, row.name, not bought and row.quantity or 0, row.gross or 0})
        local expires = at + days * 86400
        local match, distance
        for _, entry in ipairs(records) do
          local previous = entry.result
          if not used[entry] and entry.owner == owner and entry.key == key
            and (not bought or ((not previous.pricePaid or not row.pricePaid or previous.pricePaid == row.pricePaid)
              and (not previous.quantity or not row.quantity or previous.quantity == row.quantity))) then
            local delta = math.abs(entry.expires - expires)
            if delta <= 120 and (not distance or delta < distance) then match, distance = entry, delta end
          end
        end
        if not match then
          row.at = at
          if (row.status == "sold" or bought) and days <= 30 then
            row.deliveredAt = math.floor(expires - AUCTION_MAIL_LIFETIME + 0.5)
          end
          if bought then row.house = "house-unknown"
          else row.house, row.seenListedAt = resultHouse(row) end
          match = {owner = owner, key = key, expires = expires, result = row}
          records[#records + 1] = match
        elseif bought then
          match.result.item = match.result.item or row.item
          match.result.quantity = match.result.quantity or row.quantity
          match.result.pricePaid = match.result.pricePaid or row.pricePaid
        end
        used[match] = true
      end
    end
  end
  while #records > RESULT_LIMIT do table.remove(records, 1) end
  db.auctionResults = records
  chardb.pendingAuctionDeposits = deposits
  chardb.auctionInboxSeen = true
  emitAuctionResults(owner)
end

-- Account characters seen by this addon, keyed "Name-Realm". Mail from one of them keeps its sender name.
local function rememberCharacters()
  db.characters = type(db.characters) == "table" and db.characters or {}
  db.characters[characterKey()] = true
  for _, entry in ipairs(db.auctionResults or {}) do
    if type(entry.owner) == "string" then db.characters[entry.owner] = true end
  end
  for _, entry in pairs(db.last or {}) do
    if type(entry) == "table" and type(entry.owner) == "string" then db.characters[entry.owner] = true end
  end
end

local function ownCharacter(sender)
  if type(sender) ~= "string" or sender == "" then return end
  local name, realm = sender:match("^([^%-]+)%-?(.*)$")
  if not name then return end
  local _, myRealm = UnitFullName("player")
  if realm == "" then realm = (myRealm and myRealm ~= "") and myRealm or GetRealmName() end
  if db.characters and db.characters[name .. "-" .. realm] then return name end
end

-- Kind of an inbox letter. Auction kinds need a letter nobody can reply to, so a player cannot fake one by subject.
local function mailKind(sender, subject, canReply, isGM, invoice)
  if isGM then return "system" end
  if not canReply then
    if invoice == "seller" or invoice == "seller_temp_invoice" then return "auction_sold" end
    if invoice == "buyer" then return "auction_won" end
    for _, row in ipairs({ { AUCTION_EXPIRED_MAIL_SUBJECT, "auction_expired" }, { AUCTION_REMOVED_MAIL_SUBJECT, "auction_cancelled" },
      { AUCTION_OUTBID_MAIL_SUBJECT, "auction_outbid" }, { AUCTION_WON_MAIL_SUBJECT, "auction_won" },
      { AUCTION_SOLD_MAIL_SUBJECT, "auction_sold" } }) do
      if auctionSubject(row[1], subject) then return row[2] end
    end
  end
  local own = ownCharacter(sender)
  if own then return "own_character", own end
  return canReply and "player" or "system"
end

-- Read-only snapshot of the visible inbox: attachments, money, COD and expiry per letter.
-- Never stores letter text; other players' names and all subjects are dropped here.
local function collectMail()
  if not (GetInboxNumItems and GetInboxHeaderInfo) then return nil, "no inbox API" end
  local shown, total = GetInboxNumItems()
  shown = tonumber(shown) or 0
  local slots = tonumber(ATTACHMENTS_MAX_RECEIVE) or 12
  local mails, unresolved = {}, 0
  for i = 1, shown do
    local _, _, sender, subject, money, cod, days, hasItem, _, returned, _, canReply, isGM = GetInboxHeaderInfo(i)
    local invoice = GetInboxInvoiceInfo and api(GetInboxInvoiceInfo, i)
    local kind, from = mailKind(sender, subject, canReply, isGM, invoice)
    local items = {}
    if hasItem then
      for slot = 1, slots do
        local id, count = inboxAttachment(i, slot)
        if id then items[#items + 1] = { id, count }
        elseif count then unresolved = unresolved + 1 end
      end
    end
    money = type(money) == "number" and money > 0 and money or nil
    cod = type(cod) == "number" and cod > 0 and cod or nil
    if #items > 0 or money or cod then
      mails[#mails + 1] = { kind = kind, from = from, money = money, cod = cod, returned = returned and true or nil,
        days = type(days) == "number" and math.floor(days * 100) / 100 or nil, items = #items > 0 and items or nil }
    end
  end
  return { shown = shown, total = math.max(tonumber(total) or shown, shown),
    unresolved = unresolved > 0 and unresolved or nil, mails = mails }
end

-- Full scans belong to the visit that received the list. Never attach a working
-- buffer (or any of the original auction tuples) to SavedVariables' ahVisits.
local auctionScan = {}
do
  local visit
  local function secret(v)
    return issecretvalue and issecretvalue(v)
  end
  local function positive(v)
    return not secret(v) and type(v) == "number" and v > 0 and v < math.huge
  end

  -- Bound JSON and log work too. Prepare every part before sending the first,
  -- then use one sequence and timestamp even if other records interleave.
  local function publish(v, scan)
    if not scan or scan.at <= (db.lastAuctionScanAt or 0) or not db.sinks.clog then return end
    if v.writing then v.queued = scan; return end
    v.writing = scan.at
    local items, total = #scan.items, #scan.items + #scan.ref
    local size = total > 512 and 1600 or CHUNK
    local parts, index, tail = {}, 1, '{"at":' .. scan.at .. ',"items":['
    local beginRef = '],"market":"' .. v.market .. '","ref":['
    local record, sentAt, part
    -- An item that needed a retry can change position on a repeat notification.
    -- Compare by item ID during Auctionator's cooldown, ignoring order and time.
    local same = v.sent and scan.at - v.sent.at < 900 and v.sent.total == total
    local encoded = not v.close and {}
    local function step()
      if not record then
        local out = {tail}
        for i = index, math.min(index + 199, total) do
          if i == items + 1 then out[#out + 1] = beginRef
          elseif i > 1 then out[#out + 1] = "," end
          local row = scan.items[i] or scan.ref[i - items]
          local body = json(row)
          if same and v.sent.rows[row[1]] ~= body then same = false end
          if encoded then encoded[row[1]] = body end
          out[#out + 1] = body
          index = i + 1
        end
        if index > total then
          if same then return end
          if #scan.ref == 0 then out[#out + 1] = beginRef end
          out[#out + 1] = scan.unresolved and '],"unresolved":' .. scan.unresolved .. '}' or "]}"
        end
        local batch = chunks(table.concat(out), size)
        if index <= total then tail = table.remove(batch) end
        for _, chunk in ipairs(batch) do parts[#parts + 1] = chunk end
        if #parts > 4096 then return end -- never send a truncated book
        if index <= total then return true end
        seq = seq + 1
        record, sentAt, part = seq, time(), 1
      end
      for i = part, math.min(part + 31, #parts) do
        if not writePart("clog", record, "ahScan", i, #parts, sentAt, parts[i]) then return end
        part = i + 1
      end
      if part <= #parts then return true end
      db.lastAuctionScanAt = math.max(db.lastAuctionScanAt or 0, scan.at)
      v.sent = {at = scan.at, total = total, rows = encoded}
    end
    local function tick()
      local ok, more = pcall(step)
      if ok and more then C_Timer.After(0, tick); return end
      local queued = v.queued
      v.writing, v.queued = nil, nil
      if queued then publish(v, queued) end
    end
    C_Timer.After(0, tick)
  end

  local function fallback(v, at)
    local prof = type(DungeonsForeverProfDB) == "table" and DungeonsForeverProfDB.prof
    local scans = type(prof) == "table" and prof.auctionFullScans
    if type(scans) ~= "table" then return end
    local best
    for _, batch in pairs(scans) do
      if type(batch) == "table" and not secret(batch.c) and (batch.c == true or batch.c == 1)
          and positive(batch.completedAt) and batch.completedAt >= v.open and batch.completedAt <= v.close
          and batch.completedAt > at then
        best, at = batch, batch.completedAt
      end
    end
    if not best then return end
    local items, ref, covered = {}, {}, {}
    for _, field in ipairs({"items", "ref"}) do
      local rows = best[field]
      for id, row in pairs(type(rows) == "table" and rows or {}) do
        if positive(id) and not covered[id] and type(row) == "table" and positive(row.p) and positive(row.q) then
          local depth, levels = {}, type(row.d) == "table" and row.d or {}
          for i = 1, 5 do
            local level = levels[i]
            if type(level) ~= "table" or not positive(level[1]) or not positive(level[2]) then break end
            depth[i] = {level[1], level[2]}
          end
          if #depth > 0 then items[#items + 1] = {id, depth[1][1], depth[1][2], row.q, row.p, depth}
          else ref[#ref + 1] = {id, row.p, row.q} end
          covered[id] = true
        end
      end
    end
    if #items + #ref > 0 then return {at = at, items = items, ref = ref} end
  end

  local function finish(v)
    if v.reading then return end
    local scan = v.ready
    if v.close then
      if not v.sent and not v.writing then
        local ok, batch = pcall(fallback, v, scan and scan.at or db.lastAuctionScanAt or 0)
        if ok and batch then scan = batch end
      end
      visit = nil
    elseif type(DungeonsForeverProfDB) == "table" then
      return -- a batch for this same list may finish later in the visit
    end
    v.ready = nil
    publish(v, scan)
  end

  -- Slot 4 counts *all* buyout units, including levels discarded from the top five.
  local function add(scan, id, count, price)
    local row = scan.byID[id]
    if not row then
      row = {id, price, count, 0, price, {}}
      scan.items[#scan.items + 1], scan.byID[id] = row, row
    end
    row[4] = row[4] + count
    local depth = row[6]
    for i = 1, 5 do
      if not depth[i] or price < depth[i][1] then
        table.insert(depth, i, {price, count})
        depth[6] = nil
        break
      elseif price == depth[i][1] then
        depth[i][2] = depth[i][2] + count
        break
      end
    end
    row[2], row[3], row[5] = depth[1][1], depth[1][2], depth[1][1]
  end

  local function readRow(scan, i)
    -- GetReplicateItemInfo has 18 returns. The generic api() helper stops at 16.
    local _, _, count, _, _, _, _, _, _, buyout, _, _, _, _, _, _, id, ready = C_AuctionHouse.GetReplicateItemInfo(i)
    if secret(count) or secret(buyout) or secret(id) or secret(ready) then return end
    if not count and not id and not buyout then return false end -- stale size after close
    if buyout == 0 or count == 0 or (ready and not buyout) then return end
    if not positive(id) then
      local link = api(C_AuctionHouse.GetReplicateItemLink, i)
      if secret(link) then return end
      id = itemIDFromLink(link)
    end
    if ready == false or not positive(id) or not count then
      if positive(id) then
        local exists = api(C_Item and C_Item.DoesItemExistByID, id)
        if not secret(exists) and exists == false then return end
      end
      scan.pending[#scan.pending + 1] = i -- let the scanning addon warm the item cache
    elseif positive(count) and positive(buyout) then
      add(scan, id, count, buyout / count)
    end
  end

  function auctionScan.update()
    if not openAuction then
      -- A notification after close can replace a buffer even at the same size.
      if visit then visit.reading = nil; finish(visit) end
      return
    end
    if not db.sinks.clog or not (C_Log and C_Log.LogMessage and C_AuctionHouse) then return end
    local n = api(C_AuctionHouse.GetNumReplicateItems)
    local at = time()
    if not positive(n) or n % 1 ~= 0 or at <= (db.lastAuctionScanAt or 0) then return end
    local v = visit
    if (v.ready and at <= v.ready.at) or (v.writing and at <= v.writing) then return end
    local scan = {items = {}, ref = {}, byID = {}, pending = {}}
    v.reading = scan -- a replacement list invalidates every queued slice of the old one
    local indices, index, limit, retries = nil, 1, n, 0
    local function slice()
      local current = C_AuctionHouse.GetNumReplicateItems()
      if secret(current) or current ~= n then return end
      for i = index, math.min(index + 249, limit) do
        if readRow(scan, indices and indices[i] or i - 1) == false then return end
        index = i + 1
      end
      if index <= limit then return 0 end
      local unresolved = #scan.pending
      if unresolved > 0 and retries < 8 then
        indices, index, limit, retries = scan.pending, 1, unresolved, retries + 1
        scan.pending = {}
        return 0.25
      end
      -- At least 95% of the original listings must resolve, including late cache hits.
      if unresolved * 100 > n * 5 then return end
      if #scan.items > 0 then
        scan.unresolved = unresolved > 0 and unresolved or nil
        scan.at, scan.byID, scan.pending = time(), nil, nil
        v.ready = scan
      end
    end
    local function step()
      if v.reading ~= scan then return end
      local ok, delay = pcall(slice)
      if ok and delay then
        C_Timer.After(delay, step)
      else
        v.reading = nil
        pcall(finish, v)
      end
    end
    C_Timer.After(0, step)
  end

  function auctionScan.open(v)
    if visit then -- a new visit cannot safely resume an earlier visit's buffer
      visit.reading = nil
      finish(visit)
    end
    visit = {open = v.open, market = v.market}
  end

  function auctionScan.close(at)
    visit.close = at
    finish(visit)
  end
end

local function auctionOpened()
  if openAuction then return end
  local ok, p = pcall(collectPos)
  if not ok or type(p) ~= "table" then p = {} end
  local neutral = (p.mapID and NEUTRAL_AH_MAPS[p.mapID]) or (p.zone and NEUTRAL_AH_ZONES[p.zone])
  local v = { market = neutral and "neutral" or "faction", open = time(), zone = p.zone, subzone = p.subzone,
    mapID = p.mapID, npc = dialogNpc(), who = UnitName and UnitName("player") or nil }
  -- Account-wide so the companion can match each saved full scan to the house it came from.
  db.ahVisits = db.ahVisits or {}
  table.insert(db.ahVisits, v)
  while #db.ahVisits > MAX_AH_VISITS do table.remove(db.ahVisits, 1) end
  sessionMarket = v.market
  openAuction = v
  emit("ah", v, true)
  if modernOwned() and C_AuctionHouse.QueryOwnedAuctions then
    waitingForOwned = true
    C_Timer.After(1, function()
      if openAuction == v and waitingForOwned then pcall(C_AuctionHouse.QueryOwnedAuctions, {}) end
    end)
  end
  auctionScan.open(v)
end
local function auctionClosed()
  local v = openAuction
  openAuction, waitingForOwned = nil, false
  if sessionMarket and v and not v.close then
    v.close = time()
    emit("ah", v, true)
    auctionScan.close(v.close)
  end
end

-- Scanned prices come from Auctionator's own database (no scanning here). Auctionator keeps one
-- price per item for the faction and the neutral house alike, so each read is labelled with the
-- house last opened this session ("saved" before any), and a value last seen at the other house is left out.
local function collectPrices()
  local api = Auctionator and Auctionator.API and Auctionator.API.v1
  if not (api and api.GetAuctionPriceByItemID) then return nil, "Auctionator not loaded" end
  local wanted = {}
  for _, pair in ipairs((countBags((containerLists())))) do wanted[pair[1]] = true end
  for _, prof in pairs(chardb.recipes or {}) do
    for _, r in ipairs(prof.recipes or {}) do
      if r.item then wanted[r.item] = true end
      for _, m in ipairs(r.mats or {}) do wanted[m[1]] = true end
    end
  end
  local market = sessionMarket or "saved"
  chardb.ahMarket = nil -- written by 0.2.0; it outlived the session that set it
  chardb.priceSeen = chardb.priceSeen or {}
  local seen = chardb.priceSeen
  seen.faction, seen.neutral = seen.faction or {}, seen.neutral or {}
  local mine, other = seen[market] or {}, seen[market == "neutral" and "faction" or "neutral"]
  local out = {}
  for id in pairs(wanted) do
    local price = api.GetAuctionPriceByItemID(ADDON_NAME, id)
    local age = api.GetAuctionAgeByItemID and api.GetAuctionAgeByItemID(ADDON_NAME, id)
    local elsewhere
    if price then
      if market == "saved" then -- not attributable to either house
      elseif other[id] == price and mine[id] ~= price then price, age, elsewhere = nil, nil, true
      else mine[id] = price end
    end
    -- Forever exposes item info under C_Item; the old global is gone on this client.
    local name, _, _, _, _, _, _, _, _, _, vendor, _, _, bind = ItemInfo(id)
    if price or vendor or name then out[#out + 1] = { id = id, name = name, min = price, ageDays = age, vendor = vendor, bind = bind, otherHouse = elsewhere } end
  end
  table.sort(out, function(a, b) return a.id < b.id end)
  return { source = "Auctionator", market = market, prices = out }
end

local function readSpellName(id)
  local name = api(GetSpellInfo, id)
  if name then return name end
  local info = api(C_Spell and C_Spell.GetSpellInfo, id)
  return type(info) == "table" and info.name or nil
end

local function collectActionbars()
  if not has("GetActionInfo") then return nil, "no action slot API" end
  local slots = {}
  for i = 1, 120 do
    local kind, id = api(GetActionInfo, i)
    if type(id) == "number" and (kind == "spell" or kind == "item" or kind == "macro") then
      local name
      if kind == "spell" then name = readSpellName(id)
      elseif kind == "item" then name = api((C_Item and C_Item.GetItemInfo) or GetItemInfo, id)
      end
      slots[#slots + 1] = { slot = i, type = kind, id = id, name = name }
    end
  end
  return { slots = slots }
end

local MACRO_LINES = { cast = true, castsequence = true, castrandom = true, use = true, userandom = true,
  showtooltip = true, show = true, petattack = true, petfollow = true, stopcasting = true, startattack = true }
local function macroBody(body, aliases)
  local lines = {}
  for line in body:gmatch("[^\r\n]+") do
    local head, rest = line:match("^%s*([/#][^%s]+)%s*(.*)$")
    local command = head and (aliases[head:lower()] or head:sub(2):lower())
    if command and MACRO_LINES[command] then
      -- Keep cast/use clauses and common unit tokens. Chat, scripts and named target commands stay local.
      if command == "petattack" or command == "petfollow" or command == "startattack" or command == "stopcasting" then
        line = "/" .. command
      else
        line = head:sub(1, 1) .. command .. (rest == "" and "" or " " .. rest)
        local function selector(prefix, unit)
          if unit:match("^party%d+$") or unit:match("^raid%d+$") or unit == "player" or unit == "pet" or unit == "focus"
            or unit == "mouseover" or unit == "target" or unit == "targettarget" or unit == "cursor" then return prefix .. unit end
          return prefix .. "redacted"
        end
        line = line:gsub("(@)([^,%]%s]+)", selector):gsub("(target=)([^,%]%s]+)", selector)
        line = line:gsub("Player%-%d+%-%x+", "[redacted]"):gsub("Pet%-([%w%-]+)", "[redacted]")
      end
      lines[#lines + 1] = line
    end
  end
  return table.concat(lines, "\n")
end

local function collectMacros()
  if not (has("GetNumMacros") and has("GetMacroInfo")) then return nil, "no macro API" end
  local account, character = api(GetNumMacros)
  if type(account) ~= "number" or type(character) ~= "number" then return nil, "macro counts unavailable" end
  local items, aliases = {}, {}
  for command in pairs(MACRO_LINES) do
    for i = 1, 12 do
      local alias = _G["SLASH_" .. command:upper() .. i]
      if type(alias) == "string" then aliases[alias:lower()] = command end
    end
  end
  for _, group in ipairs({ {0, account, "account"}, {MAX_ACCOUNT_MACROS or 120, character, "character"} }) do
    for i = group[1] + 1, group[1] + math.min(group[2], 200) do
      local name, icon, body = api(GetMacroInfo, i)
      if type(name) == "string" and type(body) == "string" then
        local spells, unresolved = {}, 0
        for line in macroBody(body, aliases):gmatch("[^\n]+") do
          local command, rest = line:match("^/(%a+) (.+)$")
          if command == "cast" or command == "castrandom" or command == "castsequence" then
            for token in rest:gsub("%b[]", ""):gsub("reset=%S+%s*", ""):gmatch("[^,;]+") do
              local label = token:match("^%s*!?(.-)%s*$")
              local stem, rank = label:match("^(.-)%s*%([^%d]*(%d+)%)$")
              local lookup = stem or label
              local info = api(C_Spell and C_Spell.GetSpellInfo, lookup)
              local id = tonumber(lookup:match("spell:(%d+)")) or (type(info) == "table" and info.spellID)
                or select(7, api(GetSpellInfo, lookup))
              if type(id) == "number" and id > 0 then spells[#spells + 1] = { id = id, rank = tonumber(rank) }
              elseif label ~= "" and label ~= "null" then unresolved = unresolved + 1 end
            end
          end
        end
        items[#items + 1] = { id = i, scope = group[3], icon = type(icon) == "number" and icon or nil,
          spells = spells, unresolved = unresolved }
      end
    end
  end
  return { items = items }
end

local function addKnownFlyout(spells, flyout)
  local _, _, count, known = api(GetFlyoutInfo, flyout)
  if not known or type(count) ~= "number" then return end
  for i = 1, math.min(count, 100) do
    local id, _, learned, name = api(GetFlyoutSlotInfo, flyout, i)
    if learned and type(id) == "number" and id > 0 then
      spells[#spells + 1] = { id = id, name = name or readSpellName(id) }
    end
  end
end

local function collectSpellbook()
  local book = C_SpellBook or {}
  local modern = has("C_SpellBook.GetNumSpellBookSkillLines") and has("C_SpellBook.GetSpellBookSkillLineInfo")
    and has("C_SpellBook.GetSpellBookItemInfo")
  local bank = Enum and Enum.SpellBookSpellBank and Enum.SpellBookSpellBank.Player or 0
  local spellType = Enum and Enum.SpellBookItemType and Enum.SpellBookItemType.Spell
  local flyoutType = Enum and Enum.SpellBookItemType and Enum.SpellBookItemType.Flyout
  local count = api(modern and book.GetNumSpellBookSkillLines or GetNumSpellTabs)
  if type(count) ~= "number" then return nil, "no player spellbook API" end
  local tabs = {}
  for tab = 1, math.min(count, 32) do
    local name, offset, size
    if modern then
      local row = api(book.GetSpellBookSkillLineInfo, tab)
      if row and (not row.offSpecID or row.offSpecID == 0) then name, offset, size = row.name, row.itemIndexOffset, row.numSpellBookItems end
    else
      local label, _, first, length = api(GetSpellTabInfo, tab)
      name, offset, size = label, first, length
    end
    if type(name) == "string" and type(offset) == "number" and type(size) == "number" then
      local spells, byName = {}, {}
      for slot = offset + 1, offset + math.min(size, 750) do
        local id, label, subtext
        if modern then
          local row = api(book.GetSpellBookItemInfo, slot, bank)
          if row and flyoutType and row.itemType == flyoutType and not row.isOffSpec then
            addKnownFlyout(spells, row.actionID)
          elseif row and (not spellType or not row.itemType or row.itemType == spellType) and not row.isFutureSpell and not row.isOffSpec
            and not api(book.IsSpellBookItemLowRank, slot, bank) then
            id, label, subtext = row.spellID or row.actionID, row.name, row.subName
            subtext = subtext or api((C_Spell and C_Spell.GetSpellSubtext) or GetSpellSubtext, id)
          end
        else
          local kind, spell = api(GetSpellBookItemInfo, slot, BOOKTYPE_SPELL or "spell")
          if kind == "FLYOUT" then
            addKnownFlyout(spells, spell)
          elseif not kind or kind == "SPELL" then
            local fallback
            label, subtext, fallback = api(GetSpellBookItemName, slot, BOOKTYPE_SPELL or "spell")
            id = spell or fallback
          end
        end
        if type(id) == "number" and id > 0 then
          label = label or readSpellName(id)
          local rank = type(subtext) == "string" and tonumber(subtext:match("%d+")) or nil
          local key = label or id
          local index = byName[key] or (#spells + 1)
          local old = spells[index]
          if not old or (rank or 0) >= (old.rank or 0) then
            spells[index] = { id = id, name = label, rank = rank }
            byName[key] = index
          end
        end
      end
      tabs[#tabs + 1] = { name = name, spells = spells }
    end
  end
  return { tabs = tabs }
end

-- These IDs describe use effects, not training recipes or NPC portals. Only owned items and learned spells qualify.
local TRAVEL_ITEMS = {
  [6948] = { name = "Hearthstone", bind = true },
  [17191] = { name = "Scepter of Celebras", destination = "Earth Song Falls, Maraudon", useIn = "Maraudon portal pedestal" },
  [18984] = { name = "Dimensional Ripper - Everlook", destination = "Everlook", equip = "trinket" },
  [18986] = { name = "Ultrasafe Transporter: Gadgetzan", destination = "Gadgetzan", equip = "trinket" },
  [21711] = { name = "Lunar Festival Invitation", destination = "Moonglade", useIn = "Greater Moonlight during Lunar Festival" },
  [30542] = { name = "Dimensional Ripper - Area 52", destination = "Area 52", equip = "trinket" },
  [30544] = { name = "Ultrasafe Transporter: Toshley's Station", destination = "Toshley's Station", equip = "trinket" },
  [243229] = { name = "Hearthstone of the Dawn", destination = "Light's Hope Chapel" },
  [260819] = { name = "EZ-Thro Field Transporter: Gadgetzan", destination = "Gadgetzan", equip = "trinket" },
  [260820] = { name = "SAF-T Emergency Ripper: Everlook", destination = "Everlook", equip = "trinket" },
  [260821] = { name = "EZ and SAF Field Transporter: Mt. Hyjal", destination = "Kaylaena's Workshop, Mount Hyjal", equip = "trinket" },
  [260823] = { name = "Dimensional Transporter - Mt. Hyjal", destination = "Kaylaena's Workshop, Mount Hyjal" },
  [260830] = { name = "SAF-T Teleport", destination = "20 yards forward" },
  [282006] = { name = "Crumbling Hearthstone", destination = "Stormwind" },
  [284163] = { name = "Scarlet Hearthstone", bind = true }, -- the usable bag item
}
for _, id in ipairs({22589, 22630, 22631, 22632}) do
  TRAVEL_ITEMS[id] = { name = "Atiesh, Greatstaff of the Guardian", destination = "Karazhan", equip = "weapon" }
end
for rank, id in ipairs({17691, 17900, 17901, 17902, 17903, 17904}) do
  TRAVEL_ITEMS[id] = { name = "Stormpike Insignia Rank " .. rank, destination = "Dun Baldar",
    equip = "trinket", useIn = "Alterac Valley" }
end
for rank, id in ipairs({17690, 17905, 17906, 17907, 17908, 17909}) do
  TRAVEL_ITEMS[id] = { name = "Frostwolf Insignia Rank " .. rank, destination = "Frostwolf Keep",
    equip = "trinket", useIn = "Alterac Valley" }
end

local TRAVEL_SPELLS = {
  [556] = { name = "Astral Recall", bind = true },
  [1953] = { name = "Blink", destination = "Up to 20 yards forward" },
  [18960] = { name = "Teleport: Moonglade", destination = "Moonglade" },
  [1297659] = { name = "Teleport: Dalaran", destination = "Dalaran", reagent = 17031 },
}
for _, city in ipairs({
  {"Stormwind", 3561, 10059}, {"Ironforge", 3562, 11416}, {"Darnassus", 3565, 11419},
  {"Orgrimmar", 3567, 11417}, {"Undercity", 3563, 11418}, {"Thunder Bluff", 3566, 11420},
}) do
  local destination, teleport, portal = unpack(city)
  TRAVEL_SPELLS[teleport] = { name = "Teleport: " .. destination, destination = destination, reagent = 17031 }
  TRAVEL_SPELLS[portal] = { name = "Portal: " .. destination, destination = destination, reagent = 17032 }
end

-- Reuse the regular ownership captures. Cooldown events only read cooldowns for matching IDs.
local travelInputs = { bags = false, equip = false, spellbook = false }
local function spellCooldown(id, clock)
  local info = api(C_Spell and C_Spell.GetSpellCooldown, id)
  if type(info) == "table" then return cooldownRemaining(info.startTime, info.duration, info.isEnabled, clock) end
  local start, duration, enabled = api(GetSpellCooldown, id)
  return cooldownRemaining(start, duration, enabled, clock)
end

local function travelReady(remaining, requirementMet)
  if requirementMet == false or (remaining and remaining > 0) then return false end
  if requirementMet and remaining == 0 then return true end
end

local function collectTravel()
  local bags, equip, book = travelInputs.bags, travelInputs.equip, travelInputs.spellbook
  if not (bags or equip or book) then return nil, "no travel ownership capture" end
  local counts, equipped, owned, learned = {}, {}, {}, {}
  for _, row in ipairs(bags and bags.items or {}) do
    counts[row[1]] = row[2]
    if TRAVEL_ITEMS[row[1]] then owned[row[1]] = true end
  end
  for _, row in ipairs(equip and equip.items or {}) do
    if TRAVEL_ITEMS[row[2]] then equipped[row[2]], owned[row[2]] = row[1], true end
  end
  for _, tab in ipairs(book and book.tabs or {}) do
    for _, spell in ipairs(tab.spells) do
      if TRAVEL_SPELLS[spell.id] then learned[spell.id] = spell end
    end
  end

  local options = {}
  local clock, bind = api(GetTime), api(GetBindLocation)
  for id in pairs(owned) do
    local def, slot = TRAVEL_ITEMS[id], equipped[id]
    local name = api(ItemInfo, id)
    local row = { kind = "item", id = id, name = type(name) == "string" and name or def.name,
      destination = def.bind and bind or def.destination, useIn = def.useIn, remainingSeconds = itemCooldown(id, clock, slot) }
    if def.equip and equip then
      row.equipped = slot ~= nil
      if not slot and def.equip == "trinket" then row.equipCooldownSeconds = 30 end
    end
    row.ready = travelReady(row.remainingSeconds, not def.equip or row.equipped)
    options[#options + 1] = row
  end
  for id, spell in pairs(learned) do
    local def = TRAVEL_SPELLS[id]
    local row = { kind = "spell", id = id, name = spell.name or def.name,
      destination = def.bind and bind or def.destination, remainingSeconds = spellCooldown(id, clock), reagentId = def.reagent }
    if def.reagent and bags then row.reagentCount = counts[def.reagent] or 0 end
    row.ready = travelReady(row.remainingSeconds, not def.reagent or (row.reagentCount and row.reagentCount > 0))
    options[#options + 1] = row
  end
  table.sort(options, function(a, b)
    if a.kind ~= b.kind then return a.kind < b.kind end
    return a.id < b.id
  end)
  return { options = options }
end

-- Pet book and pet bar entries pack the action state into the high byte of the id (0x07 command,
-- 0x06 stance, 0x01 passive, 0x81/0xC1 spell); the low 24 bits are the spell ID.
local function petAction(id)
  if type(id) ~= "number" or id <= 0 then return end
  if id < 0x1000000 then return id, nil end
  local state, low = math.floor(id / 0x1000000), id % 0x1000000
  if state == 0x07 or state == 0x06 or low == 0 then return nil, "command" end
  return low, state == 0x01
end

local function rankOf(subtext)
  return type(subtext) == "string" and tonumber(subtext:match("%d+")) or nil
end

local function isToken(name) return type(name) == "string" and name:find("^PET_") ~= nil end

local function petAbilities()
  local book = C_SpellBook or {}
  local bank = Enum and Enum.SpellBookSpellBank and Enum.SpellBookSpellBank.Pet
  local modern = bank ~= nil and has("C_SpellBook.HasPetSpells") and has("C_SpellBook.GetSpellBookItemInfo")
  if not modern and not (has("HasPetSpells") and has("GetSpellBookItemName")) then return nil end
  local count = api(modern and book.HasPetSpells or HasPetSpells)
  if type(count) ~= "number" then return {} end
  local out = {}
  for i = 1, math.min(count, 64) do
    local id, name, subtext, passive
    if modern then
      local row = api(book.GetSpellBookItemInfo, i, bank)
      if type(row) == "table" then
        local decoded, flag = petAction(row.actionID)
        id, name, subtext = row.spellID or decoded, row.name, row.subName
        if row.spellID == nil and flag == "command" then id = nil end
        passive = row.isPassive or flag == true or api(C_Spell and C_Spell.IsSpellPassive, id)
      end
    else
      local kind, raw = api(GetSpellBookItemInfo, i, BOOKTYPE_PET or "pet")
      local fallback
      name, subtext, fallback = api(GetSpellBookItemName, i, BOOKTYPE_PET or "pet")
      local decoded, flag = petAction(raw)
      id = (flag ~= "command") and (type(fallback) == "number" and fallback or decoded) or nil
      passive = flag == true or (kind ~= nil and api(IsPassiveSpell, i, BOOKTYPE_PET or "pet"))
    end
    if type(id) == "number" and id > 0 and not isToken(name) then
      subtext = subtext or api((C_Spell and C_Spell.GetSpellSubtext) or GetSpellSubtext, id)
      out[#out + 1] = { spell = id, name = name or readSpellName(id), rank = rankOf(subtext), passive = passive and true or nil }
    end
  end
  return out
end

local function petBar()
  if not has("GetPetActionInfo") then return nil end
  local out = {}
  for slot = 1, math.min(tonumber(NUM_PET_ACTION_SLOTS) or 10, 12) do
    local name, b, c, d, e, f, g = api(GetPetActionInfo, slot)
    if name then
      -- Older clients return a subtext before the texture; newer ones start the flags at the third value
      -- and add the spell ID.
      local subtext, token, allowed, enabled, spell
      if type(c) == "string" or type(c) == "number" then
        subtext, token, allowed, enabled = b, d, f, g
      else
        token, allowed, enabled, spell = c, e, f, g
      end
      local row = { slot = slot, autocastAllowed = allowed and true or false, autocastEnabled = enabled and true or false }
      if token or isToken(name) then
        row.command = name
      else
        row.name, row.spell, row.rank = name, type(spell) == "number" and spell or nil, rankOf(subtext)
      end
      out[#out + 1] = row
    end
  end
  return out
end

local function petTraitTalents()
  local T, kinds = C_Traits, Enum and Enum.TraitConfigType
  if not (T and T.GetConfigsByType and T.GetConfigInfo and T.GetTreeNodes and T.GetNodeInfo and type(kinds) == "table") then return end
  local kind
  for key, value in pairs(kinds) do if type(key) == "string" and key:lower():find("pet") then kind = value end end
  local configs = kind and T.GetConfigsByType(kind)
  local cid = type(configs) == "table" and configs[1]
  local ci = cid and T.GetConfigInfo(cid)
  if type(ci) ~= "table" or type(ci.treeIDs) ~= "table" or not ci.treeIDs[1] then return end
  local nodes, ys, xs = {}, {}, {}
  for _, nid in ipairs(T.GetTreeNodes(ci.treeIDs[1]) or {}) do
    local ni = T.GetNodeInfo(cid, nid)
    if type(ni) == "table" then
      local eid = (ni.activeEntry and ni.activeEntry.entryID) or (ni.entryIDs and ni.entryIDs[1])
      local e = eid and T.GetEntryInfo and T.GetEntryInfo(cid, eid)
      local def = type(e) == "table" and e.definitionID and T.GetDefinitionInfo and T.GetDefinitionInfo(e.definitionID)
      local spell = type(def) == "table" and def.spellID or nil
      local n = { name = type(def) == "table" and def.overrideName or (spell and readSpellName(spell)), spell = spell,
        rank = tonumber(ni.ranksPurchased) or 0, max = tonumber(ni.maxRanks) or 0, x = tonumber(ni.posX) or 0, y = tonumber(ni.posY) or 0 }
      nodes[#nodes + 1] = n
      ys[n.y], xs[n.x] = true, true
    end
  end
  local function order(set) local list = {} for v in pairs(set) do list[#list + 1] = v end table.sort(list)
    local at = {} for i, v in ipairs(list) do at[v] = i end return at end
  local rowOf, colOf = order(ys), order(xs)
  local list = {}
  for _, n in ipairs(nodes) do
    if n.rank > 0 then list[#list + 1] = { name = n.name, spell = n.spell, tier = rowOf[n.y], col = colOf[n.x], rank = n.rank, max = n.max } end
  end
  return list
end

-- Pet talents: Forever's API is unknown, so try the WotLK-style pet tree (isPet argument), then a pet trait config.
local function petTalents()
  local unspent = api(GetPetTalentPoints) or api(GetUnspentTalentPoints, false, true)
  if type(unspent) ~= "number" then unspent = nil end
  if GetNumTalentTabs and GetNumTalents and GetTalentInfo then
    local tabs = api(GetNumTalentTabs, false, true)
    if type(tabs) == "number" and tabs > 0 then
      -- A client that ignores the pet argument returns the player's own trees: compare the first talent.
      local petFirst = api(GetTalentInfo, 1, 1, false, true)
      local playerFirst = api(GetTalentInfo, 1, 1, false, false)
      if petFirst ~= nil and petFirst ~= playerFirst then
        local list = {}
        for tab = 1, math.min(tabs, 3) do
          local a, b = api(GetTalentTabInfo, tab, false, true)
          local tree = type(a) == "string" and a or (type(b) == "string" and b or nil)
          for i = 1, math.min(api(GetNumTalents, tab, false, true) or 0, 40) do
            local name, _, tier, col, rank, max = api(GetTalentInfo, tab, i, false, true)
            if name and (rank or 0) > 0 then list[#list + 1] = { name = name, tree = tree, tier = tier, col = col, rank = rank, max = max } end
          end
        end
        return { source = "GetTalentInfo", unspent = unspent, talents = list }
      end
    end
  end
  local ok, traits = pcall(petTraitTalents)
  if ok and traits then return { source = "C_Traits", unspent = unspent, talents = traits } end
  return { status = "unavailable", reason = "no pet talent API", unspent = unspent }
end

local function collectPet()
  if select(2, api(UnitClass, "player")) ~= "HUNTER" then return nil, "hunter only" end
  local present = api(UnitExists, "pet")
  if not present or present == 0 then
    if present == nil and not has("UnitExists") then return nil, "no pet presence API" end
    -- Keep the last summoned pet's details so a dismissed pet can still be described.
    return { present = false, lastSeen = chardb and chardb.lastPet or nil }
  end
  local pet = C_PetInfo or {}
  local happiness, damagePercent, loyaltyRate = api(pet.GetPetHappiness or GetPetHappiness)
  local total, spent = api(pet.GetPetTrainingPoints or GetPetTrainingPoints)
  local loyalty = api(pet.GetPetLoyalty or GetPetLoyalty)
  if type(loyalty) ~= "string" and type(loyalty) ~= "number" then loyalty = nil end
  local function safe(fn) local ok, v = pcall(fn) if ok then return v end end
  local data = { present = true, name = api(UnitName, "pet"), family = api(UnitCreatureFamily, "pet"),
    level = api(UnitLevel, "pet"), healthMax = api(UnitHealthMax, "pet"), happiness = happiness,
    damagePercent = damagePercent, loyaltyRate = loyaltyRate, loyalty = loyalty,
    trainingPoints = type(total) == "number" and type(spent) == "number" and total - spent or nil,
    trainingPointsTotal = total, talentPoints = api(GetPetTalentPoints),
    abilities = safe(petAbilities), actionBar = safe(petBar), talents = safe(petTalents) }
  -- Older pet bars give no spell ID: take it from the pet book by name.
  for _, row in ipairs(data.actionBar or {}) do
    for _, ability in ipairs(data.abilities or {}) do
      if row.spell == nil and row.name ~= nil and ability.name == row.name then row.spell = ability.spell end
    end
  end
  if chardb then
    local seen = { seenAt = time() }
    for k, v in pairs(data) do if k ~= "present" then seen[k] = v end end
    chardb.lastPet = seen
  end
  return data
end

local HONOR_CURRENCY, PVP_RANK_FACTION = 1792, 2800
local function collectPvp()
  local today = api(GetPVPSessionStats)
  local yesterday, yesterdayHonor = api(GetPVPYesterdayStats)
  local week, weekHonor = api(GetPVPThisWeekStats)
  local lifetime = api(GetPVPLifetimeStats)
  -- Forever exposes rank through the PvP renown track and spendable Honor as a currency.
  local rank = itemNumber((api(C_MajorFactions and C_MajorFactions.GetCurrentRenownLevel, PVP_RANK_FACTION)), -1, 15)
  local rankName
  if not rank then
    local rankID = itemNumber((api(UnitPVPRank, "player")), -1, 19)
    if rankID then
      local number
      rankName, number = api(GetPVPRankInfo, rankID)
      -- Classic IDs 5 through 18 encode ranks 1 through 14.
      rank = itemNumber(number, -5, 15) or (rankID >= 5 and rankID - 4 or rankID == 0 and 0 or nil)
    end
  end
  local currency = api(C_CurrencyInfo and C_CurrencyInfo.GetCurrencyInfo, HONOR_CURRENCY)
  local honor, honorMax
  if type(currency) == "table" then
    honor = itemNumber(currency.quantity, -1, math.huge)
    honorMax = itemNumber(currency.maxQuantity, 0, math.huge)
  end
  if not honor then
    honor = itemNumber((api(GetHonorCurrency)), -1, math.huge) or itemNumber((api(UnitHonor, "player")), -1, math.huge)
    honorMax = itemNumber((api(UnitHonorMax, "player")), -1, math.huge)
  end
  local kills = { lifetime = lifetime, session = today, yesterday = yesterday, week = week }
  local data = {
    honorableKills = next(kills) and kills or nil, rank = rank, rankName = isPlainString(rankName) and rankName or nil,
    rankProgress = api(GetPVPRankProgress), weekHonor = weekHonor, yesterdayHonor = yesterdayHonor,
    honor = honor, honorMax = honorMax,
  }
  if next(data) then return data end
  return nil, "no honor API"
end

local function readableAchievementValue(value, kind)
  return type(value) == kind and not api(issecretvalue, value)
end

local function achievementNumber(value)
  return readableAchievementValue(value, "number") and value >= 0 and value < 2^53 and value % 1 == 0
end

local function achievementQuantity(value)
  if readableAchievementValue(value, "number") and math.abs(value) < 2^53 then return value end
end

local function achievementText(value)
  if isPlainString(value) and #value <= 512 and not value:lower():match("^player%-%d+%-%x+$") then return value end
end

local function unfinishedCriteria(id, row)
  local count = api(GetAchievementNumCriteria, id)
  if not achievementNumber(count) then return end
  local undone, undoneCount = {}, 0
  row.done, row.total = 0, count
  row.criteriaTruncated = count > 4096 or nil
  for i = 1, math.min(count, 4096) do
    local name, _, done, have, need = api(GetAchievementCriteriaInfo, id, i)
    if not readableAchievementValue(done, "boolean") then
      row.criteriaTruncated = true
    elseif done then
      row.done = row.done + 1
    else
      undoneCount = undoneCount + 1
      if undoneCount <= 64 then
        name, need = achievementText(name), achievementQuantity(need)
        if name then
          undone[#undone + 1] = { name = name, have = need ~= 1 and achievementQuantity(have) or nil,
            need = need ~= 1 and need or nil }
        else
          row.criteriaTruncated = true
        end
      end
    end
  end
  if undoneCount > 64 then
    row.criteriaTruncated = true
    return
  end
  row.criteria = {}
  return undone
end

local function collectOpenAchievements(data)
  local categories = api(GetCategoryList)
  if not readableAchievementValue(categories, "table") or type(GetCategoryNumAchievements) ~= "function"
    or type(GetAchievementInfo) ~= "function" then return end
  -- Keep even the 197-byte worst-case UTF-8 whisper chunks below a quarter of
  -- the companion's 768-part limit. Reserve the record wrapper and truncation flag.
  local budget, bytes = 30 * 1024 - 256, #json(data) + 32
  local open, details, seen = {}, {}, {}
  local remainingReads = 4096
  data.open = open
  for _, cat in ipairs(categories) do
    if achievementNumber(cat) then
      local count = api(GetCategoryNumAchievements, cat, true)
      local category = achievementText((api(GetCategoryInfo, cat)))
      if not achievementNumber(count) then count = 0; data.openTruncated = true end
      if count > remainingReads then data.openTruncated = true end
      for i = 1, math.min(count, remainingReads) do
        remainingReads = remainingReads - 1
        local id, name, _, done = api(GetAchievementInfo, cat, i)
        if achievementNumber(id) and id > 0 and readableAchievementValue(done, "boolean") and not done and not seen[id] then
          if #open == 256 then data.openTruncated = true; break end
          seen[id] = true
          local row = { id = id, name = achievementText(name), category = category }
          local criteria = unfinishedCriteria(id, row)
          -- Reserve room for the separator and criteriaTruncated flag even when it isn't set yet.
          local size = #json(row) + 26
          if #open < 256 and bytes + size <= budget then
            local index = #open + 1
            open[index], details[id] = row, criteria
            bytes = bytes + size
          else
            data.openTruncated = true
          end
        end
      end
    end
    if remainingReads == 0 then data.openTruncated = true; break end
    if #open == 256 and data.openTruncated then break end
  end
  -- Reserve all achievement summaries before spending the remaining bytes on details.
  table.sort(open, function(a, b) return a.id < b.id end)
  local detailOrder = {}
  for _, row in ipairs(open) do
    if details[row.id] and #details[row.id] > 0 then detailOrder[#detailOrder + 1] = row end
  end
  -- Fit small lists first so one large achievement cannot crowd out most useful details.
  table.sort(detailOrder, function(a, b)
    local left, right = #details[a.id], #details[b.id]
    return left == right and a.id < b.id or left < right
  end)
  for _, row in ipairs(detailOrder) do
    for _, criterion in ipairs(details[row.id]) do
      local size = #json(criterion) + 1
      if bytes + size > budget then row.criteriaTruncated = true; break end
      row.criteria[#row.criteria + 1] = criterion
      bytes = bytes + size
    end
  end
end

local function collectAchievements()
  local total, completed = api(GetNumCompletedAchievements)
  local points = api(GetTotalAchievementPoints)
  local data = {
    completed = achievementQuantity(completed), total = achievementQuantity(total), points = achievementQuantity(points),
  }
  collectOpenAchievements(data)
  if next(data) then return data end
  return nil, "no achievement counts or open achievements"
end

local function legacyChallenge(id)
  local readID, _, _, completed, month, day, year, _, flags, _, _, _, earnedByMe = api(GetAchievementInfo, id)
  if not achievementNumber(readID) or readID ~= id or not readableAchievementValue(completed, "boolean") then return end
  local row = { id = id, completed = completed }
  -- GetAchievementInfo flags include the account-wide bit (0x20000).
  if achievementNumber(flags) then row.accountWide = math.floor(flags / 0x20000) % 2 == 1 end
  if readableAchievementValue(earnedByMe, "boolean") then row.wasEarnedByMe = earnedByMe end
  if row.accountWide == false and row.wasEarnedByMe ~= nil then row.completed = row.wasEarnedByMe end
  if row.completed then
    if achievementNumber(year) and achievementNumber(month) and achievementNumber(day)
      and year < 10000 and month >= 1 and month <= 12 and day >= 1 and day <= 31 then
      if year < 100 then year = year + 2000 end
      row.date = year * 10000 + month * 100 + day
    end
    return row
  end
  local count = api(GetAchievementNumCriteria, id)
  if achievementNumber(count) and count <= 64 and type(GetAchievementCriteriaInfo) == "function" then
    row.criteriaCount, row.criteria = count, {}
    for i = 1, count do
      local _, _, done, have, need, _, _, _, _, criterionID = api(GetAchievementCriteriaInfo, id, i)
      if readableAchievementValue(done, "boolean") then
        row.criteria[#row.criteria + 1] = { i = i, done = done,
          have = achievementQuantity(have), need = achievementQuantity(need),
          id = achievementNumber(criterionID) and criterionID > 0 and criterionID or nil }
      end
    end
  end
  return row
end

local function collectLegacyChallenges()
  if type(GetAchievementInfo) ~= "function" or type(addon.legacyChallengeIDs) ~= "table" then
    return nil, "no Legacy challenge API or catalog"
  end
  local rows = {}
  for _, ids in ipairs(addon.legacyChallengeIDs) do
    for _, id in ipairs(ids) do
      local row = legacyChallenge(id)
      if row then rows[#rows + 1] = row end
    end
  end
  if #rows == 0 then return nil, "no readable Legacy challenges" end
  return { items = rows }
end

local function collectCollections()
  local mounts = api(GetNumCompanions, "MOUNT")
  local pets = api(GetNumCompanions, "CRITTER")
  local _, battlePets = api(C_PetJournal and C_PetJournal.GetNumPets)
  local mountIDs = api(C_MountJournal and C_MountJournal.GetMountIDs)
  if type(mountIDs) == "table" and has("C_MountJournal.GetMountInfoByID") then
    local known, collected = 0, 0
    for _, id in ipairs(mountIDs) do
      local present = select(11, api(C_MountJournal.GetMountInfoByID, id))
      if type(present) == "boolean" then known = known + 1; if present then collected = collected + 1 end end
    end
    if known > 0 then mounts = collected end
  end
  local toys = api(C_ToyBox and C_ToyBox.GetNumLearnedToys)
  local data = { mounts = mounts, companionPets = pets, battlePets = battlePets, toys = toys }
  if next(data) then return data end
  return nil, "no collection counts"
end

local function collectCombatIdentity()
  local player = api(UnitGUID, "player")
  if type(player) ~= "string" then return nil, "no player GUID API" end
  local instance, kind = api(GetInstanceInfo)
  return { player = player, pet = api(UnitGUID, "pet"), instance = (kind == "raid" or kind == "party") and instance or nil }
end

local collectors = {
  player = collectPlayer, quests = collectQuests, skills = collectSkills,
  recipes = collectRecipes, bags = collectBags, bank = collectBank, mail = collectMail,
  lockouts = collectLockouts, prices = collectPrices, pos = collectPos, equip = collectEquip, rep = collectRep, talents = collectTalents, legacy = collectLegacy,
  exploration = collectExploration, legacyChallenges = collectLegacyChallenges,
  stats = collectStats, pet = collectPet, auras = collectAuras, meta = collectMeta, travel = collectTravel, repair = collectRepair,
  actionbars = collectActionbars, macros = collectMacros, spellbook = collectSpellbook, pvp = collectPvp,
  achievements = collectAchievements, collections = collectCollections, combatIdentity = collectCombatIdentity,
}

local schedule
local lastAchievementScan
local achievementCombat = false
local function achievementLocked() return achievementCombat or api(InCombatLockdown) end
local function achievementClock() return api(GetTime) or time() end
local function run(kind)
  if kind == "mail" and not mailboxOpen then return end -- read only while the mailbox is open
  if (kind == "achievements" or kind == "legacyChallenges") and achievementLocked() then
    pending[kind] = true
    return
  end
  if kind == "achievements" or kind == "legacyChallenges" then pending[kind] = nil end
  if kind == "legacy" then schedule("legacyChallenges", 5) end
  if (kind == "stats" or kind == "auras" or kind == "recipes" or kind == "spellbook" or kind == "travel" or kind == "actionbars" or kind == "macros")
    and api(InCombatLockdown) then
    pending[kind] = true
    return
  end
  if kind == "achievements" then lastAchievementScan = achievementClock() end
  local ok, data, reason = pcall(collectors[kind])
  if not ok then
    -- Values can be restricted in combat on newer clients: retry afterwards.
    if kind ~= "repair" then pending[kind] = true end
    emit("error", { kind = kind, err = "collector_failed", combat = api(InCombatLockdown) }, true)
    return
  end
  if travelInputs[kind] ~= nil then
    travelInputs[kind] = data or false
    schedule("travel")
  end
  if data == nil then
    emit(kind .. ".unavailable", { reason = reason })
    return
  end
  if kind == "recipes" then
    chardb.recipes = chardb.recipes or {}
    chardb.recipes[data.profession] = data
    emit("recipes", data) -- the profession name travels in the payload (it may contain spaces)
    schedule("prices", 2) -- reagent and product prices for the recipes just read
    return
  end
  -- Achievement timers only collect. emit compares the serialized content before writing.
  emit(kind, data, kind == "repair" or kind == "pvp")
  -- Item info loads on demand: read the equipment once more after the client has cached it.
  if kind == "equip" and equipLevelsMissing and not equipRetrying and C_Timer and C_Timer.After then
    equipRetrying = true
    C_Timer.After(3, function() run("equip"); equipRetrying = nil end)
  end
end

-- Coalesce bursts of events into one read per kind.
local scheduled = {}
schedule = function(kind, delay)
  if scheduled[kind] then return end
  local function collect()
    if scheduled[kind] ~= collect then return end
    scheduled[kind] = nil
    run(kind)
  end
  scheduled[kind] = collect
  C_Timer.After(delay or 0.5, collect)
end

local function scheduleAchievements(delay)
  if achievementLocked() then
    pending.achievements = true
    return
  end
  local remaining = lastAchievementScan and 30 - (achievementClock() - lastAchievementScan) or 0
  schedule("achievements", math.max(delay, remaining))
end

local honorFrames = {}
local function hookHonorFrames()
  for _, name in ipairs({"HonorFrame", "PVPFrame", "PVPUIFrame", "PVPPlayerFrame", "CharacterHonorFrame"}) do
    local panel = _G[name]
    if panel and not honorFrames[panel] and type(panel.HookScript) == "function" then
      local ok = pcall(panel.HookScript, panel, "OnShow", function() schedule("pvp") end)
      if ok then honorFrames[panel] = true end
      if api(panel.IsShown, panel) then schedule("pvp") end
    end
  end
end

---------------------------------------------------------------------------
-- Events
---------------------------------------------------------------------------
local events = {
  QUEST_LOG_UPDATE = "quests", QUEST_ACCEPTED = "quests", QUEST_REMOVED = "quests",
  QUEST_TURNED_IN = "quests", UNIT_QUEST_LOG_CHANGED = "quests",
  SKILL_LINES_CHANGED = "skills", CHAT_MSG_SKILL = "skills",
  TRADE_SKILL_SHOW = "recipes", TRADE_SKILL_LIST_UPDATE = "recipes", TRADE_SKILL_UPDATE = "recipes",
  NEW_RECIPE_LEARNED = "recipes",
  BAG_UPDATE_DELAYED = "bags", PLAYER_MONEY = "bags",
  BANKFRAME_OPENED = "bank", PLAYERBANKSLOTS_CHANGED = "bank", BANK_TABS_CHANGED = "bank",
  UPDATE_INSTANCE_INFO = "lockouts",
  PLAYER_LEVEL_UP = "player", ZONE_CHANGED_NEW_AREA = "player", PLAYER_XP_UPDATE = "player",
  ZONE_CHANGED = "pos", ZONE_CHANGED_INDOORS = "pos",
  MAP_EXPLORATION_UPDATED = "exploration",
  PLAYER_EQUIPMENT_CHANGED = "equip", UPDATE_INVENTORY_DURABILITY = "equip",
  ACTIONBAR_SLOT_CHANGED = "actionbars", UPDATE_MACROS = "macros", SPELLS_CHANGED = "spellbook",
  PLAYER_PVP_KILLS_CHANGED = "pvp", PLAYER_PVP_RANK_CHANGED = "pvp", HONOR_XP_UPDATE = "pvp", PLAYER_ENTERING_BATTLEGROUND = "pvp",
  HONOR_LEVEL_UPDATE = "pvp", HONOR_CURRENCY_UPDATE = "pvp", CHAT_MSG_COMBAT_HONOR_GAIN = "pvp",
  ACHIEVEMENT_EARNED = "achievements", NEW_MOUNT_ADDED = "collections", NEW_PET_ADDED = "collections", NEW_TOY_ADDED = "collections",
  CRITERIA_UPDATE = "legacyChallenges",
  PET_TRAINING_POINTS_CHANGED = "pet", PET_UI_UPDATE = "pet", PET_BAR_UPDATE = "pet", PET_TALENT_UPDATE = "pet",
  CURRENCY_DISPLAY_UPDATE = "meta", HEARTHSTONE_BOUND = "meta", BAG_UPDATE_COOLDOWN = "meta", SPELL_UPDATE_COOLDOWN = "travel",
  TRAIT_CONFIG_UPDATED = "legacy", TRAIT_NODE_CHANGED = "legacy", TRAIT_TREE_CURRENCY_INFO_UPDATED = "legacy",
  CHARACTER_POINTS_CHANGED = "talents", PLAYER_TALENT_UPDATE = "talents", ACTIVE_TALENT_GROUP_CHANGED = "talents",
  UPDATE_FACTION = "rep", CHAT_MSG_COMBAT_FACTION_CHANGE = "rep",
}

-- Position: checked every 10 s, written only after moving 0.8 map units or changing map,
-- so standing still costs nothing and each write stays a small record.
local POS_STEP, lastPos = 0.8, nil
local function posTick()
  local ok, p = pcall(collectPos)
  if not ok or not p then return end
  if lastHash.pos and lastPos and lastPos.mapID == p.mapID and lastPos.zone == p.zone and lastPos.subzone == p.subzone
    and lastPos.instanceID == p.instanceID and lastPos.instance == p.instance then
    if p.x == lastPos.x and p.y == lastPos.y then return end
    if p.x and p.y and lastPos.x and lastPos.y and math.abs(lastPos.x - p.x) + math.abs(lastPos.y - p.y) < POS_STEP then return end
  end
  lastPos = p
  emit("pos", p)
end

local function setCombatLogging()
  if not (db.combatlog and has("LoggingCombat") and has("IsInInstance")) then return end
  local _, itype = api(IsInInstance)
  if type(itype) ~= "string" then return end
  local want = itype == "party" or itype == "raid"
  local ok, active = pcall(LoggingCombat)
  if not ok then return end
  if want and not active then
    if pcall(LoggingCombat, true) then db.combatOwned = true end
  elseif not want and db.combatOwned and active then
    if pcall(LoggingCombat, false) then db.combatOwned = nil end
  end
end

local function capabilities()
  local caps = {}
  for _, p in ipairs({ "C_QuestLog.GetQuestObjectives", "GetQuestLogLeaderBoard", "C_QuestLog.GetInfo",
    "GetProfessions", "GetSkillLineInfo", "C_TradeSkillUI.GetAllRecipeIDs", "C_TradeSkillUI.GetRecipeSchematic",
    "GetTradeSkillInfo", "GetCraftInfo", "C_Container.GetContainerItemInfo", "GetSavedInstanceInfo",
    "ConsoleEcho", "C_Log.LogMessage", "LoggingChat", "LoggingCombat", "issecretvalue", "Auctionator.API.v1.GetAuctionPriceByItemID",
    "UnitRangedAttackPower", "UnitAttackPower", "GetRangedCritChance", "GetCritChance", "GetHitModifier", "GetRangedHitModifier",
    "UnitRangedDamage", "UnitAttackSpeed", "UnitStat", "UnitArmor", "UnitResistance", "UnitHealthMax", "UnitPowerMax", "UnitManaMax",
    "GetCombatRatingBonus", "GetInventoryItemLink", "C_Item.GetDetailedItemLevelInfo", "GetDetailedItemLevelInfo",
    "C_Item.GetItemInfo", "GetItemInfo", "C_Item.GetItemStats", "GetItemStats", "C_Item.GetItemSetInfo", "GetItemSetInfo",
    "GetInventoryItemDurability", "GetRepairAllCost",
    "UnitCreatureFamily", "GetPetHappiness", "GetPetLoyalty", "GetPetTalentPoints", "GetPetTrainingPoints",
    "C_PetInfo.GetPetHappiness", "C_PetInfo.GetPetLoyalty", "C_PetInfo.GetPetTrainingPoints",
    "HasPetSpells", "GetSpellBookItemName", "C_SpellBook.HasPetSpells", "Enum.SpellBookSpellBank.Pet", "C_Spell.GetSpellSubtext",
    "GetPetActionInfo", "GetUnspentTalentPoints", "Enum.TraitConfigType", "C_Traits.GetConfigsByType",
    "C_UnitAuras.GetAuraDataByIndex", "UnitBuff", "GetBindLocation", "C_CurrencyInfo.GetCurrencyListInfo", "GetCurrencyListInfo",
    "C_Container.GetItemCooldown", "GetItemCooldown", "GetInventoryItemCooldown", "C_Spell.GetSpellCooldown", "GetSpellCooldown",
    "GetActionInfo", "GetNumMacros", "GetMacroInfo", "GetNumSpellTabs", "GetSpellTabInfo", "GetSpellBookItemInfo", "GetFlyoutInfo", "GetFlyoutSlotInfo",
    "C_SpellBook.GetNumSpellBookSkillLines", "C_SpellBook.GetSpellBookItemInfo", "C_SpellBook.IsSpellBookItemLowRank", "UnitUsesAmmo", "UnitGUID",
    "GetPVPLifetimeStats", "GetPVPSessionStats", "GetPVPYesterdayStats", "GetPVPThisWeekStats", "UnitPVPRank", "GetPVPRankInfo",
    "GetPVPRankProgress", "UnitHonor", "GetHonorCurrency", "GetNumCompletedAchievements", "GetTotalAchievementPoints",
    "GetNumCompanions", "C_MountJournal.GetMountIDs", "C_MountJournal.GetMountInfoByID", "C_PetJournal.GetNumPets",
    "C_ToyBox.GetNumLearnedToys", "GetInboxNumItems", "GetInboxHeaderInfo", "GetInboxItem", "GetInboxItemLink",
    "GetInboxInvoiceInfo", "UnitDetailedThreatSituation" }) do
    caps[p] = has(p)
  end
  return caps
end

-- Writes one marker per channel. The companion reports which log files received
-- which marker and how late. The unpadded C_Log marker goes first; the padded one
-- follows 10 s later, so its arrival time shows whether padding is needed.
local function probe()
  local token = string.format("%s-%d", session, time())
  local function mark(name) return string.format("%s PROBE %s sink=%s t=%d", PREFIX, token, name, time()) end
  if C_Log and C_Log.LogMessage then pcall(C_Log.LogMessage, mark("clog-nopad")) end
  if db.sinks.chat then writeLine("chat", mark("chat")) end
  for _, name in ipairs({ "hiddenchat", "frame", "console" }) do writeLine(name, mark(name)) end
  if db.sinks.whisper then writeLine("whisper", mark("whisper")) end
  C_Timer.After(10, function() writeLine("clog", mark("clog-padded")) end)
  print("|cff88ccffForeverLink|r probe sent: " .. token)
end

local function fullSync(skipAchievements)
  if not skipAchievements then scheduled.achievements = nil end
  for _, kind in ipairs({ "player", "pos", "equip", "rep", "talents", "legacy", "quests", "skills", "bags", "lockouts", "prices",
    "stats", "pet", "auras", "meta", "actionbars", "macros", "spellbook", "pvp", "achievements", "collections" }) do
    if kind ~= "achievements" or not skipAchievements then run(kind) end
  end
  schedule("exploration", 2)
  if chardb.auctions then emit("auctions", {houses = chardb.auctions}) end
  if chardb.pendingAuctions then emitAuctionPending(time()) end
  if chardb.auctionInboxSeen then emitAuctionResults(characterKey()) end
end

-- Match the installed locale's own-loot templates. Missing/empty templates match nothing.
local function lootPattern(template, token, capture)
  if type(template) ~= "string" then return end
  local a, b = template:find("%%" .. token)
  if not a then a, b = template:find("%%%d+%$" .. token) end
  if not a then return end
  local function literal(s) return (s:gsub("(%W)", "%%%1")) end
  return literal(template:sub(1, a - 1)) .. capture .. literal(template:sub(b + 1))
end

local function isDiscoveryMessage(msg)
  if not isPlainString(msg) then return false end
  for _, template in pairs({ ERR_ZONE_EXPLORED, ERR_ZONE_EXPLORED_XP }) do
    if type(template) == "string" then
      -- Escape the locale's literal text and turn normal or positional printf tokens into patterns.
      local pattern, tokens = template:gsub("%%[%d%$]*[sd]", "\1")
      pattern = pattern:gsub("(%W)", "%%%1"):gsub("%%\1", ".+")
      if tokens > 0 and pattern ~= ".+" and msg:match("^" .. pattern .. "$") then return true end
    end
  end
  return false
end

local function readAuctionSaleNotice(message)
  if not isPlainString(message) then return end
  local pattern = lootPattern(ERR_AUCTION_SOLD_S, "s", "(.+)")
  if not pattern or pattern == "(.+)" then return end
  local name = message:match("^" .. pattern .. "$")
  if not name then return end
  local state, at, item, ambiguous = pendingAuctions(), time(), nil, false
  -- A name lookup alone can silently pick one of several IDs. Use the player's own observed items.
  local function check(row)
    if not row.item or (row.name or auctionItemName(row.item)) ~= name then return end
    if item and item ~= row.item then ambiguous = true end
    item = row.item
  end
  for _, row in ipairs(chardb.auctionLots or {}) do
    if row.at >= at - LOT_LOOKBACK then check(row) end
  end
  for _, row in ipairs(state.owned) do
    if row.seenAt >= at - SALE_DELAY then check(row) end
  end
  state.notices[#state.notices + 1] = {name = name, item = not ambiguous and item or nil, at = at}
  emitAuctionPending(at)
end

local function ownLootMoney(msg)
  if not isPlainString(msg) then return end
  local coins
  for _, template in pairs({ YOU_LOOT_MONEY, LOOT_MONEY_SPLIT }) do
    local pattern = lootPattern(template, "s", "(.+)")
    if pattern and pattern ~= "(.+)" then coins = msg:match("^" .. pattern .. "$") end
    if coins then break end
  end
  if not coins then return end
  local copper = 0
  for _, row in ipairs({ { GOLD_AMOUNT, 10000 }, { SILVER_AMOUNT, 100 }, { COPPER_AMOUNT, 1 } }) do
    local pattern = lootPattern(row[1], "d", "(%d+)")
    if pattern and pattern ~= "(%d+)" then copper = copper + (tonumber(coins:match(pattern)) or 0) * row[2] end
  end
  if copper > 0 then return copper end
end

-- Boss threat: only the player's own threat against the target and boss1-4, read at most twice a second while an
-- encounter is active. One summary per encounter; nothing about any other unit's threat is read.
local THREAT_UNITS = { "target", "boss1", "boss2", "boss3", "boss4" }
local THREAT_INTERVAL = 0.5
local threat

local function readThreat()
  if not threat or type(UnitDetailedThreatSituation) ~= "function" then return end
  local now = (GetTime and GetTime()) or 0
  if now - threat.readAt < THREAT_INTERVAL then
    if not threat.queued and C_Timer and C_Timer.After then
      threat.queued = true
      C_Timer.After(THREAT_INTERVAL - (now - threat.readAt), function()
        if threat then threat.queued = false; readThreat() end
      end)
    end
    return
  end
  threat.readAt = now
  local read, aggro = false, false
  for _, unit in ipairs(THREAT_UNITS) do
    -- Restricted (secret) values on newer clients fail the comparisons inside pcall and are skipped.
    pcall(function()
      if not UnitExists(unit) then return end
      local isTanking, status, scaledPct = UnitDetailedThreatSituation("player", unit)
      if status == nil and scaledPct == nil then return end
      read = true
      if type(scaledPct) == "number" and scaledPct > threat.maxPct then threat.maxPct = math.min(scaledPct, 100) end
      if isTanking == true or status == 3 then aggro = true end
    end)
  end
  if not read then return end
  threat.samples = threat.samples + 1
  if aggro and not threat.tanking then threat.aggroCount = threat.aggroCount + 1 end
  threat.tanking = aggro
end

frame:SetScript("OnEvent", function(_, event, arg1, ...)
  if event == "ADDON_LOADED" and arg1 == ADDON_NAME then
    ForeverLinkDB = ForeverLinkDB or {}
    ForeverLinkCharDB = ForeverLinkCharDB or {}
    db, chardb = ForeverLinkDB, ForeverLinkCharDB
    db.sinks = db.sinks or { clog = true }
    if db.combatlog == nil then db.combatlog = true end
    for e in pairs(events) do pcall(frame.RegisterEvent, frame, e) end
    for _, e in ipairs({ "PLAYER_ENTERING_WORLD", "PLAYER_REGEN_DISABLED", "PLAYER_REGEN_ENABLED", "CHAT_MSG_LOOT", "CHAT_MSG_MONEY", "CHAT_MSG_SYSTEM", "PLAYER_DEAD",
      "UNIT_AURA", "UNIT_INVENTORY_CHANGED", "GET_ITEM_INFO_RECEIVED", "UNIT_PET", "UNIT_HAPPINESS", "UNIT_LEVEL", "UNIT_MAXHEALTH",
      "MAJOR_FACTION_RENOWN_LEVEL_CHANGED",
      "MERCHANT_SHOW", "TIME_PLAYED_MSG", "BANKFRAME_CLOSED", "UI_INFO_MESSAGE",
      "ENCOUNTER_START", "ENCOUNTER_END", "BOSS_KILL", "PLAYER_LOGOUT",
      "GOSSIP_SHOW", "QUEST_GREETING", "QUEST_DETAIL", "AUCTION_HOUSE_SHOW", "AUCTION_HOUSE_CLOSED", "REPLICATE_ITEM_LIST_UPDATE",
      "OWNED_AUCTIONS_UPDATED", "AUCTION_OWNED_LIST_UPDATE", "MAIL_SHOW", "MAIL_INBOX_UPDATE", "MAIL_CLOSED" }) do
      pcall(frame.RegisterEvent, frame, e)
    end
    if type(UnitDetailedThreatSituation) == "function" then
      pcall(frame.RegisterEvent, frame, "UNIT_THREAT_LIST_UPDATE")
      pcall(frame.RegisterEvent, frame, "UNIT_THREAT_SITUATION_UPDATE")
    end
  elseif event == "ADDON_LOADED" then
    if db then hookHonorFrames() end
  elseif event == "PLAYER_ENTERING_WORLD" then
    setCombatLogging()
    hookHonorFrames()
    run("combatIdentity")
    if RequestRaidInfo then RequestRaidInfo() end
    pcall(rememberCharacters)
    emit("hello", { version = VERSION, build = select(4, api(GetBuildInfo)), sinks = activeSinks(), caps = capabilities(),
      chatLogging = LoggingChat and LoggingChat() or nil, combatLogging = LoggingCombat and LoggingCombat() or nil }, true)
    C_Timer.After(2, probe)
    local initialEntry = arg1 == true or (...) == true or lastAchievementScan == nil
    C_Timer.After(3, function() fullSync(not initialEntry) end)
    if not beating and C_Timer.NewTicker then
      -- Lets the companion tell "nothing changed" from "the log channel stopped".
      beating = true
      C_Timer.NewTicker(120, function() emit("beat", { t = time() }, true) end)
      C_Timer.NewTicker(10, posTick)
    end
  elseif event == "PLAYER_REGEN_DISABLED" then
    achievementCombat = true
    if scheduled.achievements then
      scheduled.achievements, pending.achievements = nil, true
    end
  elseif event == "PLAYER_REGEN_ENABLED" then
    achievementCombat = false
    for kind in pairs(pending) do
      pending[kind] = nil
      if kind == "achievements" then scheduleAchievements(0.2) else schedule(kind, 0.2) end
    end
    schedule("stats", 0.5)
    schedule("auras", 0.5)
    schedule("pet", 0.5)
  elseif event == "UNIT_INVENTORY_CHANGED" and arg1 == "player" then
    schedule("equip", 1)
    schedule("stats", 1)
    schedule("bags", 1)
  elseif event == "GET_ITEM_INFO_RECEIVED" then
    if bagNames[arg1] == false and ... == true then schedule("bags") end
  elseif event == "MAJOR_FACTION_RENOWN_LEVEL_CHANGED" then
    if arg1 == PVP_RANK_FACTION then schedule("pvp") end
  elseif event == "UNIT_AURA" and arg1 == "player" then
    schedule("auras", 1)
    schedule("stats", 1)
  elseif (event == "UNIT_PET" and arg1 == "player") or
    ((event == "UNIT_HAPPINESS" or event == "UNIT_LEVEL" or event == "UNIT_MAXHEALTH") and arg1 == "pet") then
    schedule("pet", 1)
    if event == "UNIT_PET" then run("combatIdentity") end
  elseif event == "MERCHANT_SHOW" then
    run("repair") -- read while the quote is available; never query from a deferred combat retry
  elseif event == "TIME_PLAYED_MSG" then
    local level = ...
    if type(arg1) == "number" and type(level) == "number" then emit("played", { totalSeconds = arg1, levelSeconds = level }) end
  elseif event == "PLAYER_DEAD" then
    emit("death", { at = time() }, true)
  elseif event == "CHAT_MSG_MONEY" then
    local copper = ownLootMoney(arg1)
    if copper then emit("moneyLoot", { copper = copper, at = time() }, true) end
  elseif event == "CHAT_MSG_SYSTEM" then
    pcall(readAuctionSaleNotice, arg1)
  elseif event == "UI_INFO_MESSAGE" then
    if isDiscoveryMessage(...) then schedule("exploration", 2) end
  elseif event == "CHAT_MSG_LOOT" then
    -- Only the player's own loot: the item link is kept, other players are skipped.
    local ok, mine, id, count, lootName = pcall(function()
      local msg = arg1
      if not isPlainString(msg) then return false end
      local sources = { { "loot", LOOT_ITEM_SELF, LOOT_ITEM_SELF_MULTIPLE },
        { "push", LOOT_ITEM_PUSHED_SELF, LOOT_ITEM_PUSHED_SELF_MULTIPLE },
        { "created", LOOT_ITEM_CREATED_SELF, LOOT_ITEM_CREATED_SELF_MULTIPLE } }
      for _, row in ipairs(sources) do
        for i = 2, 3 do
          local prefix = type(row[i]) == "string" and row[i]:match("^(.-)%%")
          if prefix and prefix ~= "" and msg:find(prefix, 1, true) == 1 then
            return row[1], itemIDFromLink(msg), tonumber(msg:match("[xX×]%s*(%d+)%D*$")) or 1, msg:match("|h%[(.-)%]|h")
          end
        end
      end
      return false
    end)
    if ok and mine and id then
      local info = (C_Item and C_Item.GetItemInfo) or GetItemInfo
      local _, _, _, _, _, _, _, _, _, _, vendor, _, _, bind = api(info, id)
      emit("loot", { id = id, name = lootName, count = count, at = time(), instance = api(GetInstanceInfo),
        origin = mine, vendor = vendor, bind = bind }, true)
      schedule("bags", 1)
    end
  elseif event == "ENCOUNTER_START" or event == "ENCOUNTER_END" then
    local name, difficulty, size, success = ...
    emit("encounter", { phase = event == "ENCOUNTER_START" and "start" or "end", id = arg1, name = name,
      difficulty = difficulty, size = size, success = success == 1, at = time(), instance = select(1, GetInstanceInfo()) }, true)
    if event == "ENCOUNTER_END" then schedule("lockouts", 2); if RequestRaidInfo then RequestRaidInfo() end end
    if event == "ENCOUNTER_START" then
      threat = type(UnitDetailedThreatSituation) == "function" and type(arg1) == "number"
        and { id = arg1, maxPct = 0, aggroCount = 0, samples = 0, tanking = false, readAt = -math.huge } or nil
      readThreat()
    elseif threat then
      local done = threat
      threat = nil
      if done.id == arg1 and done.samples > 0 then
        emit("threat", { id = done.id, maxPct = math.floor(done.maxPct * 10 + 0.5) / 10, aggroCount = done.aggroCount,
          samples = done.samples, at = time() }, true)
      end
    end
  elseif event == "UNIT_THREAT_LIST_UPDATE" or event == "UNIT_THREAT_SITUATION_UPDATE" then
    if threat then readThreat() end
  elseif event == "BOSS_KILL" then
    emit("bosskill", { id = arg1, name = ..., at = time(), instance = select(1, GetInstanceInfo()) }, true)
  elseif event == "AUCTION_HOUSE_SHOW" then
    pcall(auctionOpened)
  elseif event == "REPLICATE_ITEM_LIST_UPDATE" then
    pcall(auctionScan.update)
  elseif event == "AUCTION_HOUSE_CLOSED" then
    pcall(auctionClosed)
    schedule("prices", 0.5)
  elseif event == "OWNED_AUCTIONS_UPDATED" or event == "AUCTION_OWNED_LIST_UPDATE" then
    pcall(readOwned, event)
  elseif event == "MAIL_SHOW" or event == "MAIL_CLOSED" then
    mailboxOpen = event == "MAIL_SHOW"
  elseif event == "MAIL_INBOX_UPDATE" then
    pcall(readAuctionMail)
    schedule("mail", 1) -- one inbox read per burst of updates
  elseif event == "GOSSIP_SHOW" or event == "QUEST_GREETING" or event == "QUEST_DETAIL" then
    pcall(recordOffers, event)
  elseif event == "BANKFRAME_CLOSED" then
    bankOpen = false
  elseif event == "PLAYER_LOGOUT" then
    -- nothing extra: db.last already holds the newest record of each kind
  else
    local kind = events[event]
    if kind then
      if kind == "player" then setCombatLogging() end
      if event == "BANKFRAME_OPENED" then bankOpen = true end
      -- Bank bags and bank tabs report item moves through the generic bag events.
      if event == "BAG_UPDATE_DELAYED" and bankOpen then schedule("bank", 0.5) end
      if kind == "achievements" then
        scheduleAchievements(0.5)
      else
        schedule(kind, kind == "legacyChallenges" and 30 or kind == "exploration" and 2 or kind == "recipes" and 1 or 0.5)
      end
      if event == "ACHIEVEMENT_EARNED" then schedule("legacyChallenges", 5) end
      if (event == "CRITERIA_UPDATE" or event == "MAP_EXPLORATION_UPDATED") and type(GetCategoryList) == "function" then
        scheduleAchievements(30)
      end
      if event == "PLAYER_EQUIPMENT_CHANGED" then schedule("stats", 1); schedule("bags", 1) end
      if event == "CURRENCY_DISPLAY_UPDATE" then
        schedule("legacy")
        if arg1 == HONOR_CURRENCY then schedule("pvp") end
      end
      if kind == "skills" then schedule("meta", 1) end
      if event == "BAG_UPDATE_COOLDOWN" or event == "HEARTHSTONE_BOUND" then schedule("travel") end
      if event == "ZONE_CHANGED_NEW_AREA" then schedule("pos", 0.6); run("combatIdentity") end
      if event == "ZONE_CHANGED" or event == "ZONE_CHANGED_NEW_AREA" or event == "ZONE_CHANGED_INDOORS" then
        schedule("exploration", 2)
      end
      if kind == "macros" or kind == "spellbook" then schedule("actionbars", 1) end
      if event == "SPELLS_CHANGED" and api(UnitExists, "pet") then schedule("pet", 1) end
    end
  end
end)
frame:RegisterEvent("ADDON_LOADED")

SLASH_FOREVERLINK1 = "/flk"
SlashCmdList.FOREVERLINK = function(msg)
  local cmd, arg = (msg or ""):match("^(%S*)%s*(.-)$")
  local locale = GetLocale and GetLocale()
  local chinese = locale == "zhCN" or locale == "zhTW"
  if cmd == "guide" then
    if type(ForeverLinkGuideShow) == "function" then
      ForeverLinkGuideShow()
    else
      print(chinese and "如果安装时魔兽世界开着，请完全退出再重新启动（首次仅输入 /reload 不够）。"
        or "If WoW was open during setup, quit it completely and reopen it (/reload isn’t enough the first time).")
    end
  elseif cmd == "settings" or cmd == "options" then
    if ForeverLinkOptionsOpen then ForeverLinkOptionsOpen() end
  elseif cmd == "probe" then probe()
  elseif cmd == "sync" then fullSync(); print("|cff88ccffForeverLink|r full sync sent")
  elseif cmd == "sink" and sinks[arg] then
    db.sinks[arg] = not db.sinks[arg] or nil
    print(string.format("|cff88ccffForeverLink|r sink %s %s", arg, db.sinks[arg] and "on" or "off"))
  elseif cmd == "pad" and tonumber(arg) then
    db.padLines = math.max(0, math.min(100, tonumber(arg)))
    print("|cff88ccffForeverLink|r padding lines: " .. db.padLines)
  elseif cmd == "sinks" then
    print("|cff88ccffForeverLink|r sinks: " .. table.concat(activeSinks(), ", "))
  else
    print("|cff88ccffForeverLink|r " .. VERSION .. "  /flk guide | settings | probe | sync | sinks | pad <0-100> | sink <clog|chat|hiddenchat|frame|console|whisper>")
    print("  chat log: " .. tostring(LoggingChat and LoggingChat()) .. "  combat log: " .. tostring(LoggingCombat and LoggingCombat()))
    print(chinese and "有问题欢迎反馈：GitHub 或 X @hubeiqiao"
      or "Questions or bugs? GitHub or X @hubeiqiao")
  end
end
