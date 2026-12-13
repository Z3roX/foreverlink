-- In-game setup guide: one page per step, each with a picture, so a player who
-- has never used an AI assistant can follow it. Shown at login until finished.
-- Helper.lua is rewritten by the ForeverLink helper; the copy shipped here leaves
-- it unset. With the helper installed, the guide starts at "connect your AI".

local SITE = "wowforeverlink.com/go"
local MCP = "https://mcp.wowforeverlink.com/mcp"
local ISSUES = "https://github.com/hubeiqiao/foreverlink/issues"
local MEDIA = "Interface\\AddOns\\ForeverLink\\Media\\"
local CHECK = "|TInterface\\RaidFrame\\ReadyCheck-Ready:14|t "
local KIMI = "把远程 MCP 服务器 " .. MCP .. " 做成个人插件。id 用 foreverlink，显示名称用 ForeverLink。服务器使用标准 MCP OAuth 登录，不要设置 token 或 header。验证通过后，把它注册到我的个人插件市场。"
local FEEDBACK = {
  zh = "有问题欢迎反馈：GitHub 或 X @hubeiqiao",
  en = "Questions or bugs? GitHub or X @hubeiqiao",
}
local COMBAT = {
  zh = "ForeverLink：战斗中无法打开设置，脱战后再试。",
  en = "ForeverLink: settings can't open in combat. Try again after combat.",
}
local GEAR_QUESTION = {
  zh = "你能看到我的装备吧，哪几件没附魔？",
  en = "You can see my gear, right? Which pieces have no enchant?",
}
local TALENT_QUESTION = {
  zh = "我这个天赋可以的吧？",
  en = "Is my talent build OK?",
}
local VOICE = {
  zh = { id = "voice", art = "ask", button = "打开图文教程", head = "边玩边语音问 ChatGPT",
    body = "在 ChatGPT 网页版或桌面版新开对话，输入 @ 选择 ForeverLink，再点语音按钮。回到游戏，问「" .. TALENT_QUESTION.zh .. "」" },
  en = { id = "voice", art = "ask", button = "Open the setup guide", head = "Talk to ChatGPT while you play",
    body = "In ChatGPT on the web or desktop, start a chat, type @ and pick ForeverLink, then click the voice button. Back in WoW, ask “" .. TALENT_QUESTION.en .. "”" },
}

local function scenario(name, questions)
  return { name = name, body = table.concat(questions, "\n"), copy = questions[1] }
end

local TEXT = {
  zh = {
    lang = "zh", title = "ForeverLink 新手教程", prev = "上一步", next = "下一步", finish = "完成", copy = "Ctrl+C 复制",
    addon = "插件已装好，正在记录", helper = "ForeverLink 客户端已装好",
    nudge = "继续设置：安装 ForeverLink 客户端（" .. SITE .. "），再在 AI 里连接。输入 /flk guide 看图文教程",
    pages = {
      { id = "intro", head = "让 AI 读懂你的角色",
        body = "游戏插件已经装好。再在电脑上安装 ForeverLink 客户端，把角色交给豆包、ChatGPT 这些 AI，就能问自己的角色数据。只读，不碰账号密码，改不了游戏里任何东西。大约 5 分钟。" },
      { id = "download", head = "第 1 步：下载 ForeverLink 客户端",
        body = "插件不能联网，需要 ForeverLink 客户端。点一下下面的输入框，按 Ctrl+C 复制地址，全屏时按 Alt+Tab 切出去，在浏览器打开，点「下载 ForeverLinkSetup.exe」，再回来点「下一步」。", copy = SITE },
      { id = "install", head = "第 2 步：双击安装",
        body = "只用官网或 GitHub 的文件。双击后若出现 Windows 提示，点「更多信息」，确认是 ForeverLinkSetup.exe，再点「仍要运行」。安装完成、浏览器打开 ForeverLink 网页后，完全退出并重开魔兽世界，从第 3 步继续。" },
      { head = "第 3 步：在 AI 里添加", tabs = {
        { id = "doubao", name = "豆包", copy = MCP,
          body = "打开豆包电脑版（手机和网页版没有这个菜单）：插件·技能·伙伴 → 添加 → 新建自定义连接器。填写连接器名称，类型下拉选 HTTP，把下面的地址粘贴进去，点「保存」，再在列表里点「去授权」。" },
        { id = "qwen", name = "千问办公", copy = MCP,
          body = "打开千问办公电脑版：扩展 → 连接器 → 添加 → 手动填写配置。类型选 Streamable HTTP，填写连接器名称，URL 粘贴下面的地址，点「添加」。按下一步完成授权，再到「已安装 → 自定义」打开开关。" },
        { id = "kimi", name = "Kimi 工作", copy = KIMI,
          body = "打开 Kimi 工作，新建任务，输入 /plugin，选「创建插件」。把下面整段话复制发过去，不用看懂也不用改。做好后到 插件 → 个人 → ForeverLink → 安装。打开授权页后按下一步操作。" },
        { id = "chatgpt", name = "ChatGPT", copy = MCP,
          body = "网页版（付费）：Plugins → Add → Add custom MCP server。粘贴地址，选 OAuth，点 Create。如有 Install 就点击，再点 Connect。\n用桌面版？可上传 wowforeverlink.com/download/plugin 的 ZIP。" },
      } },
      { id = "consent", head = "第 4 步：批准连接",
        body = "在 AI 里点连接后，按 Alt+Tab 切到浏览器。在授权页点「在这台电脑上批准」，核对角色和魔兽账号后，在本机页面点「允许并连接」，会自动回到 AI。" },
      { id = "approve", head = "批准没成功？用配对码",
        body = "在玩魔兽的电脑上双击桌面上的 ForeverLink Pairing，点「获取配对码」。回到 AI 打开的 ForeverLink 授权页粘贴，点「继续」，再点「允许读取」。" },
      { id = "ask", head = "好了，直接问",
        body = "新开对话。豆包选「工作」，ChatGPT 输入 @ 选择 ForeverLink（或你填写的名称），千问办公开启连接器。试着问「" .. GEAR_QUESTION.zh .. "」" },
      { head = "试试这些问题", art = "ask", tabWidth = 125, extraBodyHeight = 36, tabs = {
        scenario("团本与输出", {
          "可以分析这场 BOSS 战吗？告诉我应该如何改进",
          TALENT_QUESTION.zh,
        }),
        scenario("赚金币", {
          "基于我所有学会的图纸和拍卖行行情（包括中立），我能做什么来赚钱？",
          "我的配方里做哪些最赚钱？做出来卖商人能不能打平？",
          "按照我现在这个速度，多久能到 900 金币？",
          "拍卖行已经卖出去、还没到邮箱的有哪些？",
        }),
        scenario("任务", {
          "我应该去哪里换披风？",
          "黑龙门任务我做到哪里了，需要去哪里？",
          "海山有没有特别需要我做的任务，为了好装备的？",
        }),
        scenario("装备", {
          "明天开团，我靴子、披风、胸甲都还没附魔，上啥附魔最划算？材料去哪个拍卖行买最便宜？",
          GEAR_QUESTION.zh,
        }),
      } },
      VOICE.zh,
      { id = "trouble", head = "卡住了？",
        body = "在游戏聊天框输入 /flk guide 重看教程。\n" .. FEEDBACK.zh, copy = ISSUES },
    },
  },
  en = {
    lang = "en", title = "ForeverLink setup guide", prev = "Back", next = "Next", finish = "Done", copy = "Ctrl+C to copy",
    otherAssistant = "Other assistants with remote MCP and OAuth: add the server URL and connect.",
    addon = "Addon installed and recording", helper = "Helper installed",
    nudge = "Finish setup: install the helper (" .. SITE .. "), then connect your AI. Type /flk guide for the picture guide",
    pages = {
      { id = "intro", head = "Let your AI read your character",
        body = "Install the helper to connect your AI, then ask about your character. Read-only: no password, and it can’t change anything in the game. About 5 minutes." },
      { id = "download", head = "Step 1: download the helper on this PC",
        body = "Click the box below and press Ctrl+C to copy the address. If WoW is fullscreen, press Alt+Tab. Open it in your browser, click “Download ForeverLinkSetup.exe”, then come back and click Next.", copy = SITE },
      { id = "install", head = "Step 2: double-click it",
        body = "Use the file from wowforeverlink.com or GitHub. If Windows warns you, click “More info”, check it’s ForeverLinkSetup.exe, then “Run anyway”. When setup finishes and your browser opens ForeverLink, fully quit and reopen WoW, then continue at step 3." },
      { head = "Step 3: add ForeverLink", tabs = {
        { id = "chatgpt", name = "ChatGPT", copy = MCP,
          body = "Web (paid): Plugins → Add → Add custom MCP server. Paste URL, choose OAuth, Create, Install if asked, then Connect.\nDesktop app? Upload ZIP: wowforeverlink.com/download/plugin" },
        { id = "claude", name = "Claude", copy = MCP,
          body = "ZIP: wowforeverlink.com/download/plugin. Customize → Plugins → Add → Upload plugin → Connect. No upload? Customize → Connectors → Add custom connector. Paste the URL below, then Connect." },
        { id = "gemini", name = "Gemini", copy = MCP,
          body = "US only, 18+, personal Google account. gemini.google.com → Settings → Connected Apps → Custom apps → Add a custom app. Paste the URL below and sign in." },
        { id = "grok", name = "Grok", copy = MCP,
          body = "On a paid plan, open grok.com/connectors → New Connector → Custom. Paste the URL below and sign in." },
        { id = "perplexity", name = "Perplexity", copy = MCP,
          body = "On Perplexity Pro or higher, open Settings → Connectors → + Custom connector → Remote. Paste the URL below and sign in." },
        { id = "lechat", name = "Le Chat by Mistral", width = 148, copy = MCP,
          body = "Open Connectors → + Add Connector → Custom MCP Connector. Paste the URL below, leave the client secret empty, and sign in." },
      } },
      { id = "consent", head = "Step 4: approve the connection",
        body = "After Connect in your AI, press Alt+Tab to see your browser. Click “Approve on this computer”. Check your character and WoW account, then click “Allow and connect” on the local page. You return to your AI automatically." },
      { id = "approve", head = "Approval didn’t work? Use a pairing code",
        body = "On your WoW computer, double-click ForeverLink Pairing on the desktop and click Get pairing code. Go back to the ForeverLink page your AI opened, paste the code, click “Continue”, then “Allow read access”." },
      { id = "ask", head = "Done. Just ask",
        body = "Start a new chat. In ChatGPT, type @ and pick ForeverLink (or the name you chose). Ask “" .. GEAR_QUESTION.en .. "”" },
      { head = "Try these questions", art = "ask", tabWidth = 125, extraBodyHeight = 80, tabs = {
        scenario("Raids", {
          "Can you analyse this boss fight and tell me how to improve?",
          TALENT_QUESTION.en,
        }),
        scenario("Gold", {
          "Based on every recipe I know and auction prices, neutral house included, what can I craft to make gold?",
          "Which of my recipes make the most money? Can I at least break even selling them to a vendor?",
          "At my current pace, how long until I reach 900 gold?",
          "What has sold on the auction house but not reached my mailbox yet?",
        }),
        scenario("Quests", {
          "Where should I go to get a better cloak?",
          "How far am I in the Onyxia attunement chain, and where do I go next?",
          "Are there Alterac Mountains quests I should do for good gear?",
        }),
        scenario("Gear", {
          "Raid opens tomorrow and my boots, cloak and chest have no enchants. Which enchants are best value, and which auction house sells the materials cheapest?",
          GEAR_QUESTION.en,
        }),
      } },
      VOICE.en,
      { id = "trouble", head = "Stuck?",
        body = "Type /flk guide in WoW chat to reopen this guide.\n" .. FEEDBACK.en, copy = ISSUES },
    },
  },
}

-- On a Mac the helper is installed with one Terminal command instead of an .exe.
local MAC_CMD = "curl -fsSL https://wowforeverlink.com/mac | bash"
local MAC = {
  zh = {
    { id = "mac1", head = "第 1 步：打开「终端」",
      body = "在 Mac 上同时按 Command 和空格，输入「终端」，回车打开。终端是 Mac 自带的程序。" },
    { id = "mac2", head = "第 2 步：粘贴命令，回车",
      body = "点下面的输入框，按 Command+C 复制命令，粘贴到终端并回车，安装 ForeverLink 客户端和插件。安装完成、浏览器打开 ForeverLink 网页后，完全退出并重开魔兽世界，从第 3 步继续。", copy = MAC_CMD },
  },
  en = {
    { id = "mac1", head = "Step 1: open Terminal",
      body = "On your Mac press Command and Space together, type Terminal and press Return. Terminal comes with every Mac." },
    { id = "mac2", head = "Step 2: paste one line, press Return",
      body = "Click the box and press Command+C. Paste into Terminal and press Return. When ForeverLink opens in your browser, fully quit and reopen WoW. Continue at step 3.", copy = MAC_CMD },
  },
}
for lang, pages in pairs(MAC) do TEXT[lang].macPages = pages end
TEXT.zh.macCopy, TEXT.en.macCopy = "Command+C 复制", "Command+C to copy"

local resolved
local function text()
  if resolved then return resolved end
  local locale = GetLocale and GetLocale()
  local t = (locale == "zhCN" or locale == "zhTW") and TEXT.zh or TEXT.en
  if IsMacClient and IsMacClient() then
    local pages = {}
    for i, page in ipairs(t.pages) do pages[i] = page end
    pages[2], pages[3] = t.macPages[1], t.macPages[2]
    -- Mac keys: Ctrl+C and Alt+Tab do nothing there.
    local function mac(s) return s and (s:gsub("Ctrl%+C", "Command+C"):gsub("Alt%+Tab", "Command+Tab")) end
    for i, page in ipairs(pages) do
      local p = setmetatable({ body = mac(page.body) }, { __index = page })
      if page.tabs then
        p.tabs = {}
        for j, tab in ipairs(page.tabs) do p.tabs[j] = setmetatable({ body = mac(tab.body) }, { __index = tab }) end
      end
      pages[i] = p
    end
    t = setmetatable({ pages = pages, copy = t.macCopy }, { __index = t })
  end
  resolved = t
  return t
end

local function helperInstalled()
  return ForeverLinkHelper and ForeverLinkHelper.installed
end

function ForeverLinkGuideText()
  local t = text()
  return {
    addon = CHECK .. t.addon, helper = helperInstalled() and (CHECK .. t.helper) or t.nudge,
    voice = VOICE[t.lang], feedback = FEEDBACK[t.lang], combat = COMBAT[t.lang], mcp = MCP, copy = t.copy,
  }
end

local W, H, ART_W, ART_H = 560, 500, 512, 256
local CONNECT = 4
local TABS_PER_ROW, TAB_GAP, TAB_ROW_HEIGHT = 4, 4, 26

local panel
local function build()
  local t = text()
  local ok, f = pcall(CreateFrame, "Frame", "ForeverLinkGuide", UIParent, "BasicFrameTemplateWithInset")
  if not ok then f = CreateFrame("Frame", "ForeverLinkGuide", UIParent, BackdropTemplateMixin and "BackdropTemplate" or nil) end
  f:SetSize(W, H)
  f:SetPoint("CENTER", 0, 40)
  f:SetFrameStrata("DIALOG")
  f:SetMovable(true)
  f:EnableMouse(true)
  f:RegisterForDrag("LeftButton")
  f:SetScript("OnDragStart", f.StartMoving)
  f:SetScript("OnDragStop", f.StopMovingOrSizing)
  if f.SetBackdrop and not ok then
    f:SetBackdrop({ bgFile = "Interface\\DialogFrame\\UI-DialogBox-Background", edgeFile = "Interface\\DialogFrame\\UI-DialogBox-Border",
      tile = true, tileSize = 32, edgeSize = 32, insets = { left = 11, right = 12, top = 12, bottom = 11 } })
  end

  local title = f:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
  title:SetPoint("TOP", 0, -6)
  title:SetText(t.title)

  f.head = f:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
  f.head:SetPoint("TOPLEFT", 24, -38)

  f.status = f:CreateFontString(nil, "OVERLAY", "GameFontGreen")
  f.status:SetPoint("TOPRIGHT", -24, -42)

  local maxTabs = 0
  for _, page in ipairs(t.pages) do
    if page.tabs then maxTabs = math.max(maxTabs, #page.tabs) end
  end
  f.tabs, f.selectedTabs = {}, {}
  for i = 1, maxTabs do
    local tab = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
    tab:SetScript("OnClick", function() f.selectedTabs[f.page] = i; f:Render() end)
    f.tabs[i] = tab
  end

  f.art = f:CreateTexture(nil, "ARTWORK")
  f.art:SetSize(ART_W, ART_H)

  if t.otherAssistant then
    f.otherAssistant = f:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    f.otherAssistant:SetPoint("BOTTOMLEFT", 24, 80)
    f.otherAssistant:SetText(t.otherAssistant)
  end

  f.body = f:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
  f.body:SetPoint("TOPLEFT", f.art, "BOTTOMLEFT", 0, -12)
  f.body:SetWidth(ART_W)
  f.body:SetJustifyH("LEFT")
  f.body:SetSpacing(3)

  local box = CreateFrame("EditBox", nil, f, "InputBoxTemplate")
  box:SetSize(380, 24)
  box:SetPoint("BOTTOMLEFT", 34, 52)
  box:SetAutoFocus(false)
  box:SetScript("OnTextChanged", function(self) if self.value and self:GetText() ~= self.value then self:SetText(self.value); self:HighlightText() end end)
  box:SetScript("OnEditFocusGained", function(self) self:HighlightText() end)
  box:SetScript("OnEscapePressed", function(self) self:ClearFocus(); f:Hide() end)
  f.box = box
  f.hint = f:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
  f.hint:SetPoint("LEFT", box, "RIGHT", 10, 0)
  f.hint:SetText(t.copy)

  f.prev = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
  f.prev:SetSize(100, 24)
  f.prev:SetPoint("BOTTOMLEFT", 24, 16)
  f.prev:SetText(t.prev)
  f.prev:SetScript("OnClick", function() f.page = math.max(1, f.page - 1); f:Render() end)

  f.next = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
  f.next:SetSize(120, 24)
  f.next:SetPoint("BOTTOMRIGHT", -24, 16)
  f.next:SetScript("OnClick", function()
    if f.page < #t.pages then
      f.page = f.page + 1
      f:Render()
    else
      ForeverLinkDB = ForeverLinkDB or {}
      ForeverLinkDB.guideDone = true
      f:Hide()
    end
  end)

  f.dots = {}
  for i = 1, #t.pages do
    local dot = f:CreateTexture(nil, "OVERLAY")
    dot:SetSize(10, 10)
    dot:SetPoint("BOTTOM", f, "BOTTOM", (i - (#t.pages + 1) / 2) * 16, 22)
    f.dots[i] = dot
  end

  function f:Render()
    local page = t.pages[self.page]
    local tabs = page.tabs
    local selected = self.selectedTabs[self.page] or 1
    local item = tabs and tabs[selected] or page
    local tabCount = tabs and #tabs or 0
    local tabWidth = page.tabWidth or 96
    local tabHeight = math.max(0, math.ceil(tabCount / TABS_PER_ROW) - 1) * TAB_ROW_HEIGHT
    local voiceHeight = page.id == "voice" and 24 or 0 -- one more wrapped line
    self:SetHeight(H + (page.extraBodyHeight or 0) + voiceHeight + (tabHeight > 0 and tabHeight + 18 or 0))
    self.art:SetPoint("TOP", 0, -92 - tabHeight)
    if t.otherAssistant then self.otherAssistant:SetShown(self.page == CONNECT) end
    local tabX = 24
    for i, tab in ipairs(self.tabs) do
      local entry = tabs and tabs[i]
      tab:SetShown(entry ~= nil)
      if entry then
        local row = math.floor((i - 1) / TABS_PER_ROW)
        local column = (i - 1) % TABS_PER_ROW
        local width = entry.width or tabWidth
        if column == 0 then tabX = 24 end
        tab:SetSize(width, 22)
        tab:SetPoint("TOPLEFT", tabX, -64 - row * TAB_ROW_HEIGHT)
        tabX = tabX + width + TAB_GAP
        tab:SetText(entry.name)
        if i == selected then tab:LockHighlight() else tab:UnlockHighlight() end
      end
    end
    self.head:SetText(page.head)
    self.status:SetText(self.page == 1 and (CHECK .. t.addon) or (self.page == CONNECT and helperInstalled() and (CHECK .. t.helper)) or "")
    local art = item.art or page.art or item.id
    self.art:SetTexture(MEDIA .. art .. "-" .. t.lang)
    self.art:SetTexCoord(0, 1, 0, 1)
    self.body:SetText(item.body)
    self.box.value = item.copy
    self.box:SetShown(item.copy ~= nil)
    self.hint:SetShown(item.copy ~= nil)
    if item.copy then self.box:SetText(item.copy); self.box:SetCursorPosition(0) end
    self.prev:SetShown(self.page > 1)
    self.next:SetText(self.page < #t.pages and t.next or t.finish)
    for i, dot in ipairs(self.dots) do
      dot:SetTexture(i == self.page and "Interface\\COMMON\\Indicator-Yellow" or "Interface\\COMMON\\Indicator-Gray")
    end
  end

  -- Escape and the close button hide it for this session; finishing the last page counts as done.
  table.insert(UISpecialFrames, "ForeverLinkGuide")
  return f
end

local function show(page)
  panel = panel or build()
  panel.page = page or 1
  panel:Render()
  panel:Show()
end
ForeverLinkGuideShow = function() show(helperInstalled() and CONNECT or 1) end

-- guideDone, not the 0.4.9 guideSeen flag: players who dismissed the old one-line panel see this guide once.
local function done()
  return ForeverLinkDB and ForeverLinkDB.guideDone
end

local watcher = CreateFrame("Frame")
watcher:RegisterEvent("PLAYER_ENTERING_WORLD")
watcher:SetScript("OnEvent", function(_, _, isLogin)
  -- A /reload stays quiet, except right after the helper was installed: then the guide continues at step 3.
  if isLogin == false and (done() or not helperInstalled()) then return end
  watcher:UnregisterEvent("PLAYER_ENTERING_WORLD")
  if done() then
    if not helperInstalled() then print("|cff88ccffForeverLink|r " .. text().nudge) end
  else
    C_Timer.After(4, ForeverLinkGuideShow)
  end
end)
