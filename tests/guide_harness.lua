-- Runs addon/ForeverLink/Guide.lua against stubbed WoW UI APIs.
-- Usage: luajit tests/guide_harness.lua <Guide.lua> <locale> <state>
-- State: new | seen | oldseen | mac | helper | helperdone | reload | helperreload
local path, locale, state = arg[1], arg[2] or "enUS", arg[3] or "new"
local printed, shown, timers = {}, {}, {}
local function frame(name)
  local f = { scripts = {}, events = {}, text = "", children = {} }
  setmetatable(f, { __index = function(_, k) if k:match("^[A-Z]") then return function() end end end })
  function f:RegisterEvent(e) self.events[e] = true end
  function f:UnregisterEvent(e) self.events[e] = nil end
  function f:SetScript(k, fn) self.scripts[k] = fn end
  function f:SetText(t) self.text = t end
  function f:GetText() return self.text end
  function f:SetPoint(_, x, y, relativeX, relativeY)
    self.x, self.y = relativeX or x, relativeY or y
  end
  function f:SetSize(width, height) self.width, self.height = width, height end
  function f:SetHeight(height) self.height = height end
  function f:SetShown(visible) self.visible = visible end
  function f:LockHighlight() self.highlighted = true end
  function f:UnlockHighlight() self.highlighted = false end
  function f:SetTexture(texture) self.texture = texture end
  function f:Show() shown[#shown + 1] = name or "?" end
  function f:CreateFontString()
    local label = frame()
    table.insert(self.children, label)
    return label
  end
  function f:CreateTexture() return frame() end
  if name then _G[name] = f end
  return f
end
function CreateFrame(kind, name, parent)
  local f = frame(name)
  f.kind = kind
  if parent and parent.children then table.insert(parent.children, f) end
  return f
end
UIParent, UISpecialFrames = {}, {}
function GetLocale() return locale end
function print(s) printed[#printed + 1] = s end
C_Timer = { After = function(_, fn) timers[#timers + 1] = fn end }
if state == "seen" or state == "helperdone" then ForeverLinkDB = { guideDone = true } end
if state == "oldseen" then ForeverLinkDB = { guideSeen = true } end
if state == "mac" then function IsMacClient() return true end end
if state == "helper" or state == "helperdone" or state == "helperreload" then ForeverLinkHelper = { installed = true } end
local watcher
local real = CreateFrame
function CreateFrame(kind, name, ...) local f = real(kind, name, ...); watcher = watcher or f; return f end
dofile(path)
assert(watcher.events.PLAYER_ENTERING_WORLD, "guide does not watch login")
local api = arg[4]
if api then
  local panel, opens, registrations = nil, 0, 0
  local settingsFrame = { Hide = function() error("addon code must not hide the settings frame directly") end }
  if api == "modern" then
    settingsFrame.Close = function(self, skip) assert(skip == true); self.hidden = true end
  else
    function HideUIPanel(f) f.hidden = true end
  end
  local function metadata(name, key)
    assert(name == "ForeverLink" and key == "Version")
    return "9.8-test"
  end
  if api == "modern" then
    local category = { GetID = function() return 42 end }
    SettingsPanel = settingsFrame
    C_AddOns = { GetAddOnMetadata = metadata }
    Settings = {
      RegisterCanvasLayoutCategory = function(f, name)
        assert(name == "ForeverLink")
        panel = f
        return category
      end,
      RegisterAddOnCategory = function(c)
        assert(c == category)
        registrations = registrations + 1
      end,
      OpenToCategory = function(id)
        assert(id == 42)
        opens = opens + 1
      end,
    }
    function InterfaceOptions_AddCategory() error("modern API should take precedence") end
  elseif api == "legacy" then
    Settings = {}
    InterfaceOptionsFrame, GetAddOnMetadata = settingsFrame, metadata
    function InterfaceOptions_AddCategory(f)
      assert(f.name == "ForeverLink")
      panel = f
      registrations = registrations + 1
    end
    function InterfaceOptionsFrame_OpenToCategory(f)
      assert(f == panel)
      opens = opens + 1
    end
  end
  local dir = path:match("^(.*[/])")
  SlashCmdList, time = {}, os.time
  assert(loadfile(dir .. "ForeverLink.lua"))("ForeverLink")
  assert(loadfile(dir .. "Options.lua"))("ForeverLink")
  SlashCmdList.FOREVERLINK("settings")
  SlashCmdList.FOREVERLINK("options")
  assert(opens == ({ modern = 2, legacy = 4, none = 0 })[api])
  function InCombatLockdown() return true end
  local before = #printed
  SlashCmdList.FOREVERLINK("settings")
  assert(opens == ({ modern = 2, legacy = 4, none = 0 })[api], "settings must not open in combat")
  if api ~= "none" then assert(#printed == before + 1, "combat refusal should explain itself") end
  InCombatLockdown = nil
  SlashCmdList.FOREVERLINK("")
  assert(printed[#printed - 2]:find("/flk guide | settings", 1, true))
  if api == "none" then return end
  assert(panel and registrations == 1)
  if panel.scripts.OnShow then panel.scripts.OnShow(panel) end
  for _, child in ipairs(panel.children) do
    io.write(child.text, "\n")
    if child.kind == "Button" then
      ForeverLinkGuideShow = function()
        assert(settingsFrame.hidden, "settings should hide before opening the guide")
        io.write("guide opened\n")
      end
      child.scripts.OnClick(child)
    elseif child.kind == "EditBox" then
      local selected
      child.HighlightText = function() selected = true end
      child.scripts.OnEditFocusGained(child)
      assert(selected, "focusing the URL should select it")
      child:SetText("replacement")
      child.scripts.OnTextChanged(child)
      assert(child:GetText() == "https://mcp.wowforeverlink.com/mcp")
    end
  end
  return
end
watcher.scripts.OnEvent(watcher, "PLAYER_ENTERING_WORLD", state ~= "reload" and state ~= "helperreload")
for _, fn in ipairs(timers) do fn() end
io.write("shown=", #shown, " printed=", #printed, "\n")
for _, line in ipairs(printed) do io.write(line, "\n") end
local guide = _G.ForeverLinkGuide
if guide then
  io.write("page=", tostring(guide.page), "\n")
  assert(type(ForeverLinkGuideShow) == "function")
  local function capture()
    local id = assert(guide.art.texture:match("([^\\]+)$"))
    local copy = guide.box.visible and guide.box:GetText() or ""
    assert(guide.box.visible == (rawget(guide.box, "value") ~= nil))
    assert(guide.hint.visible == guide.box.visible)
    if guide.box.visible then
      assert(copy == guide.box.value)
      local selected
      guide.box.HighlightText = function() selected = true end
      guide.box.scripts.OnEditFocusGained(guide.box)
      assert(selected, "focusing the copy box should select its text")
    end
    io.write("body\t", id, "\t", copy, "\t", (guide.body.text:gsub("\n", "\\n")), "\n")
    io.write("head=", guide.head.text, "\n")
    io.write("layout\t", guide.height, "\t", guide.art.height - guide.art.y - guide.body.y,
      "\t", guide.box.y + guide.box.height, "\n")
  end
  local first, last = guide.page, #guide.dots
  local selections = {}
  for page = first, last do
    assert(guide.page == page)
    if page == 2 then
      io.write("head2=", guide.head.text, " copy2=", tostring(rawget(guide.box, "value")), "\n")
    end
    local otherAssistant = rawget(guide, "otherAssistant")
    if otherAssistant and otherAssistant.visible then
      assert(guide.tabs[1].visible)
      io.write("otherAssistant=", otherAssistant.text, "\n")
    end
    if guide.tabs[1].visible then
      assert(guide.tabs[1].highlighted, "each page starts on its first tab")
      for _, tab in ipairs(guide.tabs) do
        if tab.visible then
          assert(tab.y - tab.height > guide.art.y, "tab overlaps artwork")
          tab.scripts.OnClick()
          assert(tab.highlighted)
          io.write("tab\t", guide.head.text, "\t", tab.text, "\t", tab.x, "\t", tab.y, "\t", tab.width, "\n")
          capture()
          selections[page] = tab.text
        end
      end
      -- Use different saved tab indices even when both pages have four tabs.
      if page == 4 then
        guide.tabs[2].scripts.OnClick()
        selections[page] = guide.tabs[2].text
      end
    else
      capture()
    end
    if page < last then guide.next.scripts.OnClick() end
  end
  for page = last - 1, first, -1 do
    guide.prev.scripts.OnClick()
    local selected
    for _, tab in ipairs(guide.tabs) do
      if tab.visible and tab.highlighted then
        assert(not selected, "only one tab should be selected")
        selected = tab.text
      end
    end
    assert(selected == selections[page], "revisiting a page should restore its own selected tab")
  end
  for _ = first, last do guide.next.scripts.OnClick() end
  io.write("done=", tostring(ForeverLinkDB and ForeverLinkDB.guideDone), "\n")
end
