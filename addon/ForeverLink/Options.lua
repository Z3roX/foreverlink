local addonName = ...
local name = "ForeverLink"
local modern = Settings and Settings.RegisterCanvasLayoutCategory and Settings.RegisterAddOnCategory
if not modern and not InterfaceOptions_AddCategory then return end

local panel = CreateFrame("Frame")
panel.name = name
panel:Hide()
local t = ForeverLinkGuideText()
local metadata = (C_AddOns and C_AddOns.GetAddOnMetadata) or GetAddOnMetadata
local version = metadata and metadata(addonName, "Version")

local function label(font, value, above, gap)
  local text = panel:CreateFontString(nil, "OVERLAY", font)
  if above then
    text:SetPoint("TOPLEFT", above, "BOTTOMLEFT", 0, -gap)
  else
    text:SetPoint("TOPLEFT", 20, -gap)
  end
  text:SetWidth(512)
  text:SetJustifyH("LEFT")
  text:SetText(value)
  return text
end

local title = label("GameFontNormalLarge", version and (name .. " " .. version) or name, nil, 20)
local recording = label("GameFontHighlight", t.addon, title, 16)
local helper = label("GameFontHighlight", t.helper, recording, 6)

local guide = CreateFrame("Button", nil, panel, "UIPanelButtonTemplate")
guide:SetSize(180, 26)
guide:SetPoint("TOPLEFT", helper, "BOTTOMLEFT", 0, -12)
guide:SetText(t.voice.button)
guide:SetScript("OnClick", function()
  -- Hiding the Blizzard settings frame directly from addon code taints the UI panel manager,
  -- which later blocks protected actions. Close it through Blizzard's own path instead.
  local settingsFrame = modern and SettingsPanel or InterfaceOptionsFrame
  if settingsFrame then
    if settingsFrame.Close then settingsFrame:Close(true)
    elseif HideUIPanel then HideUIPanel(settingsFrame) end
  end
  ForeverLinkGuideShow()
end)

local heading = label("GameFontNormalLarge", t.voice.head, guide, 24)
local body = label("GameFontHighlight", t.voice.body, heading, 8)
body:SetSpacing(3)

local url = CreateFrame("EditBox", nil, panel, "InputBoxTemplate")
url:SetSize(310, 24)
url:SetPoint("TOPLEFT", body, "BOTTOMLEFT", 0, -14)
url:SetAutoFocus(false)
url:SetText(t.mcp)
url:SetScript("OnEditFocusGained", function(self) self:HighlightText() end)
url:SetScript("OnTextChanged", function(self)
  if self:GetText() ~= t.mcp then
    self:SetText(t.mcp)
    self:HighlightText()
  end
end)
url:SetScript("OnEscapePressed", function(self) self:ClearFocus() end)
local hint = panel:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
hint:SetPoint("LEFT", url, "RIGHT", 10, 0)
hint:SetText(t.copy)
label("GameFontHighlightSmall", t.feedback, url, 14)

local category
if modern then
  category = Settings.RegisterCanvasLayoutCategory(panel, name)
  Settings.RegisterAddOnCategory(category)
else
  InterfaceOptions_AddCategory(panel)
end

function ForeverLinkOptionsOpen()
  if InCombatLockdown and InCombatLockdown() then
    print(t.combat)
    return
  end
  if category and Settings.OpenToCategory then
    Settings.OpenToCategory(category:GetID())
  elseif not modern and InterfaceOptionsFrame_OpenToCategory then
    -- Legacy clients need the second call to select the category.
    InterfaceOptionsFrame_OpenToCategory(panel)
    InterfaceOptionsFrame_OpenToCategory(panel)
  end
end
