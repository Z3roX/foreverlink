<p align="center">
  <img src="docs/assets/banner.png" alt="ForeverLink" width="100%">
</p>

<p align="center">
  <a href="https://github.com/hubeiqiao/foreverlink/actions/workflows/ci.yml"><img src="https://github.com/hubeiqiao/foreverlink/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="docs/assets/badges/license.svg" alt="MIT 许可证"></a>
  <a href="addon/ForeverLink/ForeverLink.toc"><img src="docs/assets/badges/forever.svg" alt="魔兽世界：无限 1.60，界面版本 16001"></a>
  <a href="https://modelcontextprotocol.io"><img src="docs/assets/badges/mcp.svg" alt="MCP，9 个只读工具和 1 个反馈工具"></a>
  <a href="https://www.curseforge.com/wow/addons/foreverlink"><img src="docs/assets/badges/curseforge.svg" alt="CurseForge 上的 ForeverLink 插件"></a>
</p>

<p align="center">
  <a href="https://www.producthunt.com/posts/foreverlink?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-foreverlink"><img src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1350926&theme=light" alt="ForeverLink on Product Hunt" width="250" height="54"></a>
</p>

<p align="center"><a href="README.md">English</a> | 简体中文 · <a href="https://wowforeverlink.com/zh">wowforeverlink.com</a></p>

<h3 align="center">让 ChatGPT 和 Claude 看到你在魔兽世界：无限 里的整个角色：装备、背包、任务、专业、拍卖，再据此回答你。</h3>

https://github.com/user-attachments/assets/9fe9014c-0eaf-4876-add5-532d7f06450b

普通聊天机器人懂魔兽世界，但不懂你的角色。ForeverLink 把你的装备、背包、银行、任务、专业和你自己扫的拍卖行数据交给 ChatGPT 或 Claude，回答就是按你手上真有的东西来的。

它还会读取你角色在官方[英雄榜](#没装插件也能用英雄榜)上的页面，所以插件还没发数据时，装备、天赋、属性和专业也能问。

<p align="center">
  <a href="docs/EXAMPLES.zh-CN.md#金币这周哪里刷金最快"><img src="docs/assets/examples/gold.png" alt="ChatGPT 真实截图：本周各区域每小时金币收益，以及距离 900g 目标的进度（现有 329.72g）" width="49%"></a>
  <a href="docs/EXAMPLES.zh-CN.md#任务现在有哪些可以交接下来做什么"><img src="docs/assets/examples/quests.png" alt="ChatGPT 真实截图：36 个进行中的任务，其中 4 个可以交，附交给谁和地点" width="49%"></a>
  <a href="docs/EXAMPLES.zh-CN.md#装备最值得换什么去哪里拿"><img src="docs/assets/examples/gear.png" alt="ChatGPT 真实截图：最值得换的装备、替换哪件以及从哪里掉落" width="49%"></a>
  <a href="docs/EXAMPLES.zh-CN.md#进团准备奥妮克希亚的巢穴"><img src="docs/assets/examples/raid.png" alt="ChatGPT 真实截图：一名 60 级暗夜精灵猎人的团本准备卡片" width="49%"></a>
</p>

| 你问 | 它查看 | 你得到 |
| --- | --- | --- |
| *这周怎么赚金币？* | 你学会的每个配方、手头的材料、两个拍卖行、你过去的成交 | 对照你自己的扫描筛了 206 个配方，给出这周的计划：做什么、在哪买材料、在哪个拍卖行卖、哪些别再做。 |
| *给靴子、披风和胸甲附魔，最便宜的办法是什么？* | 你的专业、背包、银行和两个拍卖行 | 三个附魔的材料在阵营和中立拍卖行比价后合计 6g 07s 81c。 |
| *明天开三个团本，我准备好了吗？* | 背包、装备、耐久度、抗性 | 每个团本一张卡片。只有奥妮克希亚的巢穴需要进门任务，你的龙火护符已经在背包里。今晚要补的：火焰抗性为 0。 |

更多见 [ChatGPT 真实对话](docs/EXAMPLES.zh-CN.md)。

## 试一试

### ForeverLink Cloud 设置

1. 到 [wowforeverlink.com/zh](https://wowforeverlink.com/zh) 下载ForeverLink 客户端。Windows 下载 [ForeverLinkSetup.exe](https://wowforeverlink.com/download/windows)。Mac 打开「终端」。
2. Windows 双击安装程序。Mac 粘贴 `curl -fsSL https://wowforeverlink.com/mac | bash` 并按回车。安装程序会装好 ForeverLink 客户端和插件，并打开 ForeverLink 网站，让你选择 AI。
3. 如果安装时魔兽世界开着，请完全退出并重开。登录要连接的角色后输入 `/reload` 保存角色。
4. 在付费版 ChatGPT 网页端打开 **Plugins** → **Add** → **Add custom MCP server**。填写名称，粘贴 `https://mcp.wowforeverlink.com/mcp`，认证选 **OAuth**，再点 **Create**。如果出现 **Install** 就点击它，再点 **Connect**。

   使用 ChatGPT 桌面应用？也可以上传 [ForeverLink-plugin.zip](https://wowforeverlink.com/download/plugin)。

   在 Claude 下载 [ForeverLink-plugin.zip](https://wowforeverlink.com/download/plugin)，打开 **Customize → Plugins → Add → Upload plugin**，选中 ZIP，再打开 **ForeverLink → Connectors → Connect**。其他支持远程 MCP 的应用可添加同一服务器地址，认证选 OAuth，再点「连接」（Connect）。
5. 在 ForeverLink 授权页点 **在这台电脑上批准**。在本机 ForeverLink 页面核对角色和魔兽账号文件夹，点 **允许并连接**，会自动回到 AI，直接提问。在 ChatGPT 的新对话里，输入 `@` 并选择 ForeverLink（或你填写的名称）。

如果批准没成功，或 AI 在另一台设备上，请在玩魔兽的电脑上打开桌面的 **ForeverLink Pairing**，点 **获取配对码**。复制配对码，然后返回授权页粘贴，点 **继续**，核对角色后点 **允许读取**。

查看[网页图文教程](https://wowforeverlink.com/zh/guide)、[Windows 设置](docs/WINDOWS.md)、[macOS 设置](docs/MACOS.md)或 [ChatGPT 设置详解](docs/CHATGPT.zh-CN.md)。在游戏聊天框输入 `/flk guide` 可以重看游戏内的图文教程。

### 其他体验方式

- **不用安装：** 把 `https://demo.wowforeverlink.com/mcp` 添加为自定义连接器，不需要认证。它提供虚构的 60 级猎人 Demohunter（[演示说明](docs/DEMO.md)）。Claude 免费版可以添加一个自定义连接器，ChatGPT 需要付费订阅。
- **只用英雄榜：** 用同样的方式添加 ForeverLink，在授权页选 **没装插件？使用英雄榜角色**。[英雄榜](#没装插件也能用英雄榜)

这是非官方的玩家项目，与暴雪娱乐无关。见[暴雪政策](#暴雪政策)。

**会被封号吗？** 它的工作方式和战斗记录上传工具一样。插件只用正常的插件 API，ForeverLink 客户端读取游戏日志、SavedVariables 和已安装插件的目录数据，并写入插件的 `Helper.lua` 标记，让插件识别已安装的ForeverLink 客户端。它从不读取内存、注入代码、发送按键，也不会替你玩。暴雪既没有批准也没有禁止这类工具，安装前请先读[暴雪政策](#暴雪政策)。

## 可以问什么

| 你问 | 工具 | 返回什么 |
| --- | --- | --- |
| *现在有哪些任务可以交？接下来做什么？* | `journal` → `quests`、`chain`、`next` | 来自实时任务日志的目标进度和完成情况，任务链各步骤（有数据时附任务给予者和地图坐标），以及后续奖励带来的物品等级提升。 |
| *我准备好打奥妮克希亚的巢穴了吗？* | `readiness` → `raid` | 龙火护符在不在背包里，加上观测到的耐久度、弹药、宠物、抗性和增益效果，以及相关的官方改动。 |
| *做什么东西卖了能赚钱？* | `economy` → `craft`、`flips` | 按你自己的扫描和商人价格算的材料成本、市场深度、每种材料在背包、银行和邮箱里的数量、你过去拍卖的成交率，以及对过时或稀薄报价的提醒。 |
| *这周在哪里刷金每小时最多？* | `activity` → `farm` | 按区域或时段统计的商人收入和估算拍卖收入（每小时）、收益前五的物品、实测时长，以及距离金币目标还要多少小时。 |
| *动作条上缺了哪些技能？* | `readiness` → `loadout` | 已学会但没放上动作条的技能、法术书里缺少的推荐技能，以及还在用的低等级技能。输出循环建议目前只覆盖猎人。 |

这些问题和其他问题的完整回答见 [ChatGPT 真实对话](docs/EXAMPLES.zh-CN.md)。

## 工作原理

<p align="center">
  <img src="docs/assets/how-it-works@2x.png" alt="魔兽世界：无限 中的 ForeverLink 插件记录你的角色，交给你电脑上的 ForeverLink 客户端，再由它向 ChatGPT 或 Claude 提供 9 个只读工具。每个回答都可以用到装备与属性、背包银行与金币、任务与声望、专业与配方、拍卖与价格，以及团本准备情况。两种连接方式：在你的电脑上通过 stdio 连接 Claude Desktop、Claude Code、Codex、Gemini CLI、Cursor 等本地 MCP 客户端；或通过你自己的 Cloudflare Worker，以 HTTPS 和 OAuth 连接 ChatGPT 等远程 MCP 客户端。只读，不读内存，不自动操作，不交易也不上架拍卖，并过滤其他玩家的信息。" width="100%">
</p>

插件用 `C_Log` 把记录写进客户端的本地日志，它保存的状态会在 `/reload`、登出或退出游戏时写入硬盘。ForeverLink 客户端持续读取这些文件，只保留一个角色的记录，并通过八个数据工具提供查询，另有一个工具用于显示角色概览和团本准备卡片。另有 `send_feedback` 工具，用于报告数据缺失、错误、过期或工具使用问题。ForeverLink 不会改变你的角色。

英雄榜这条路不经过插件。你给出角色的名字和姓氏后，服务器会打开这个角色在魔兽世界：无限官方英雄榜上的公开页面，读取暴雪嵌在页面里的角色数据（装备、天赋、属性、专业），为你的账户保存一份精简副本。只有你提问时才会重新读取，最多 30 分钟一次；插件和英雄榜都有的数据以插件为准。

| 模式 | 客户端 | ForeverLink 客户端把数据发到哪里 |
| --- | --- | --- |
| **本地（stdio）** | Claude Desktop、Claude Code、Codex、Gemini CLI、Cursor 等 stdio MCP 客户端 | 你电脑上的客户端进程。不需要服务器，也不需要 Cloudflare 账号。 |
| **[ForeverLink Cloud](https://mcp.wowforeverlink.com)** | ChatGPT、Claude、Gemini、Grok、Perplexity、Le Chat、Kimi 工作、豆包、千问办公和 WorkBuddy | ForeverLink 托管的 Worker，每位玩家有独立的账号存储。在玩游戏的电脑上批准连接。也可以只用英雄榜角色。 |
| **自托管（HTTPS + OAuth）** | ChatGPT 和兼容的远程 MCP 客户端 | 你自己 Cloudflare 账号里的 Worker 和存储。用 Workers 免费版时只需要一个 SQLite Durable Object 和一个 KV 命名空间。 |

| 工具 | 视图 |
| --- | --- |
| `character` | sources, overview, detail, status, talents, pvp |
| `journal` | quests, chain, attunements, standing, reputation, next, news |
| `equipment` | upgrades, value |
| `economy` | wealth, income, price, history, listings, flips, craft |
| `activity` | farm, dungeon |
| `readiness` | raid, loadout |
| `combat` | encounters, group |
| `professions` | recipes |

本地化查询名称默认是英文。视图支持时，传入 `lang: "zh"` 可以拿到现有的中文名称。实时名称来自游戏本身，有些插件目录里可能没有英文译名。旧的工具名仍然可用，比如 `whoami` 对应 `character` → `sources`。字段覆盖范围见[能力参考](docs/CAPABILITIES.md)，时间戳、分页和证据格式见[输出约定](docs/PART-D.md)。

## 能看到什么

<p align="center">
  <a href="docs/DATA.md"><img src="docs/assets/data-layer@2x.png" alt="十类数据、48 个字段，按更新方式划分：24 个实时更新（1 到 3 秒），10 个在打开银行、拍卖行或邮箱时更新，1 个在首领战结束后更新，8 个在 /reload 后 5 分钟内更新，5 个来自已安装插件的目录。数据从《魔兽世界：无限》到你的电脑，再到你自己的存储，然后通过 9 个只读工具交给 ChatGPT 或 Claude。ForeverLink 客户端保留游戏现有的聊天记录设置，从磁盘读取游戏记录。探测详情和原始日志不会上传。" width="100%"></a>
</p>

只装 ForeverLink 插件，就能覆盖“Live”“Panel open”和“Boss pull”三列的全部内容。其他插件补充历史记录、数据目录和账本。DungeonsForeverGear 可提供装备来源名称，其装备数据和 BiS 导入功能已停用。[数据如何同步](docs/DATA.md)从头到尾追踪了六个例子，[支持的插件](docs/ADDONS.md)列出每个插件能解锁什么，[能力参考](docs/CAPABILITIES.md)给出每个字段的来源、延迟和缺口。

### 插件

| 插件 | | 解锁 |
| --- | --- | --- |
| [ForeverLink](https://www.curseforge.com/wow/addons/foreverlink) | 必装 | 实时的角色、任务、背包、装备、专业、拍卖和战斗数据 |
| [Questie](https://www.curseforge.com/wow/addons/questie) 及其无限版 QuestieDB 模块 | 推荐 | 任务链、前置任务和任务给予者 |
| [Auctionator](https://www.curseforge.com/wow/addons/auctionator) | 推荐 | 保存的价格、价格历史和实时市场采集 |
| [Journalator](https://www.curseforge.com/wow/addons/journalator) | 推荐 | 收入账本和每小时金币 |
| [Syndicator](https://www.curseforge.com/wow/addons/syndicator) | 推荐 | 保存的背包、银行、邮件和现金 |
| [BagBrother](https://www.curseforge.com/wow/addons/bagbrother) 配合 [Bagnon](https://www.curseforge.com/wow/addons/bagnon) | 推荐 | 保存的装备、背包和角色识别 |
| [DungeonsForever 系列](https://www.curseforge.com/wow/addons/dungeonsforever) | 可选 | 魔兽世界：无限的物品等级、配方、阵营、任务奖励和猎人输出循环 |
| [Nova Instance Tracker](https://www.curseforge.com/wow/addons/nova-instance-tracker) | 可选 | 副本进出记录和时长 |
| [AtlasLootClassic Continued](https://www.curseforge.com/wow/addons/atlasloot-continued) | 可选 | 团本掉落和首领名称（无限版本） |
| [Attune](https://www.curseforge.com/wow/addons/attune) | 可选 | 保存的进门任务步骤，来自经典旧世数据，未针对魔兽世界：无限验证 |
| [Tamed](https://www.curseforge.com/wow/addons/tamed) | 可选 | 猎人宠物技能参考 |
| EnglishLinks | 可选 | 物品、任务和法术的英文名称 |
| Leatrix Maps | 可选 | 中文客户端的英文地名 |

每个插件具体提供哪些数据，见[支持的插件](docs/ADDONS.md)。安装 ForeverLink 插件、`/flk` 命令、数据什么时候刷新和常见问题，见[插件使用指南](docs/ADDON-GUIDE.zh-CN.md)。

### 没装插件也能用：英雄榜

把角色的名字和姓氏告诉 ChatGPT 或 Claude，ForeverLink 就会读取 worldofwarcraft.blizzard.com 上魔兽世界：无限官方英雄榜里这个角色的页面：等级、职业、公会、身上的装备及附魔和物品属性、天赋、角色属性、装备提供的命中和专业技能。用 ForeverLink Cloud 时，在登录页连接的角色会一直关联，之后的提问直接沿用。在对话里给出的名字只用于那一次回答，不会改动任何东西。欧服角色加上 region `eu`。

英雄榜只显示 10 级以上的角色，而且要等角色下线后才更新。英雄榜没有背包、银行、任务、拍卖、货币和实时状态，所以插件仍是更完整的来源。插件发送过的部分以插件为准。来自英雄榜的数值带有 `source: "armory"` 和英雄榜的 `as_of`。ForeverLink 只在你提问时读取，每个账户每 30 分钟最多读取一次。

用 ForeverLink Cloud 时，只靠英雄榜也能连接。在付费版 ChatGPT 网页端打开 **Plugins** → **Add** → **Add custom MCP server**。填写名称，粘贴 `https://mcp.wowforeverlink.com/mcp`，认证选 **OAuth**，再点 **Create**。如果出现 **Install** 就点击它，再点 **Connect**。Claude 可沿用上面的插件连接方式。打开登录页后选择 **没装插件？使用英雄榜角色**（英文界面为 **No addon? Use your Armory character**），输入名字和姓氏，选 US 或 EU，确认找到的角色，再允许读取。这个账户只保存这一个角色，90 天没有使用就会删除。以后想加上插件，安装ForeverLink 客户端，重新连接，并在玩游戏的电脑上批准。ForeverLink 客户端会用自己的账户，所以在那边再关联一次英雄榜角色。

## 开发者与自托管

可将[设置提示词](docs/SETUP_PROMPT.md)粘贴到 Claude Code、Codex 或 Gemini CLI，按步骤从源码设置。Windows 也可双击 `Setup-ForeverLink.cmd`。Claude Code、Codex、Cursor 等编程助手可运行 `npx skills add hubeiqiao/foreverlink` 安装 ForeverLink 技能。

**从源码设置 ForeverLink Cloud**

```text
按 https://github.com/hubeiqiao/foreverlink/blob/main/docs/SETUP_PROMPT.md 从源码安装 ForeverLink，并用 ForeverLink Cloud 把我的《魔兽世界：无限》角色接入 ChatGPT。引导我在付费版 ChatGPT 网页端选择 Plugins → Add → Add custom MCP server，将 https://mcp.wowforeverlink.com/mcp 添加为 OAuth 自定义连接器，再点 Connect。请引导我依次点击「在这台电脑上批准」「允许并连接」，然后测试连接。请用中文回复。
```

**用自己的 Cloudflare 账号**

```text
按 https://github.com/hubeiqiao/foreverlink/blob/main/docs/SETUP_PROMPT.md 用我自己的 Cloudflare 账号把魔兽世界：无限 角色接入 ChatGPT。请克隆仓库、找到游戏、安装插件和ForeverLink 客户端，经我确认后部署 Worker、首次上传并设置自启动，再引导我在 ChatGPT 添加 OAuth 自定义连接器、完成授权并测试工具调用。请用中文回复。
```

### 备用方式：手动配对码

从源码安装时，批准账号后也可以运行 `python3 companion/companion.py --pair` 获取配对码（Windows 可用 `python`）。一个配对码 30 分钟内最多可连接六个应用。

### 快速开始

克隆这个仓库，或者下载并解压源码包。在 ForeverLink 目录里打开终端。想要引导式安装，就在这个目录里打开 Claude Code、Codex 或 Gemini CLI，把 [SETUP_PROMPT.md](docs/SETUP_PROMPT.md) 粘贴进去。

1. 安装 Node.js 22.12+ 和 Python 3.10+，在这里运行 `npm ci`。基础流程不需要额外的 Python 包。可选数据源、CBOR 支持和 LuaJIT 见 [ADDONS.md](docs/ADDONS.md)。
2. 找到魔兽世界安装目录下的 `_forever_` 文件夹。从 [CurseForge](https://www.curseforge.com/wow/addons/foreverlink) 安装插件（选 Forever 版本），或者把本仓库的 `addon/ForeverLink` 文件夹复制到 `_forever_/Interface/AddOns`，确保新文件夹里有 `ForeverLink.toc`。如果是在游戏开着时加的插件，请重启游戏。启用 ForeverLink 插件，登录要用的角色，运行 `/reload` 并等加载画面结束。
3. 保持默认的本地配置，或者把 `examples/forever.config.example.json` 复制为 `forever.config.json` 再按需修改。游戏装在别处时，把 `FOREVER_WOW_DIR` 或 `wow_dir` 设为游戏根目录或其中的 `_forever_` 文件夹。然后运行下面的采集和健康检查。Windows 上如果 Python 3.10+ 的命令是 `python`，就用 `python`。
4. 把服务器添加到你的 [MCP 客户端](#本地客户端设置)。客户端用一条命令同时启动ForeverLink 客户端和 stdio 服务器。想在 MCP 客户端关闭时也继续采集，运行 `python3 companion/launch_agent.py --install`，并且要用你希望ForeverLink 客户端使用的同一个 Python 环境来运行。不带参数运行可以预览 launchd plist、任务计划程序 XML 或 systemd 用户单元。用 `--uninstall` 卸载。

```sh
python3 companion/companion.py --local --once
npm run health
```

健康检查会检查角色快照、ForeverLink 客户端心跳和最近一次本人数据采集。游戏关闭时，只要快照有效、心跳是最近的，结果为 `game: closed` 和 `capture: stale` 也算通过。登录游戏并运行 `/reload` 可以刷新采集。快照缺失或无法解析、心跳缺失或过期、采集缺失都会判为失败。游戏正在运行或状态未知时，采集过期也会判为失败。`npm run local` 会在前台同时启动两个进程，方便手动使用 stdio，按 Ctrl-C 停止。MCP 客户端应该直接启动 Node，这样 npm 的提示信息不会混进协议数据流。

<details>
<summary><b>自启动日志、设置和角色识别</b></summary>

自启动使用 Python 可执行文件所在目录和系统的标准命令目录，macOS 上如果存在 `/opt/homebrew/bin` 也会加上。ForeverLink 客户端的 stderr 写到 macOS 的 `~/Library/Logs/forever-mcp/companion.log`、Windows 的 `%LOCALAPPDATA%\forever-mcp\companion.log`，以及 Linux 的 `$XDG_STATE_HOME/forever-mcp/companion.log`（默认在 `~/.local/state`）。

ForeverLink 客户端会检查 macOS 和 Windows 上魔兽世界的标准安装目录，以及 Linux 上常见的 Wine/Lutris 前缀。游戏装在别处时，显式指定的路径优先，`FOREVER_WOW_DIR` 优先于 `wow_dir`。私有配置里的相对路径以该配置文件所在目录为基准。在客户端配置里，Node 请用绝对路径；如果客户端找不到 Python，把 `python` 设为 Python 可执行文件的绝对路径。

ForeverLink 客户端启动时会选定一个账号和一个角色。它依据 ForeverLink 插件最近一次保存的玩家数据、各角色的保存时间和可用的背包数据来排序。如果无法确定，把 `account` 设为 `WTF/Account` 下账号目录的名字，把 `character.name` 和 `character.realm` 设为游戏里的值。要切换角色，先让目标角色保存一次再重启ForeverLink 客户端，或者修改显式设置后重启。游戏区域在客户端 API 可用时自动获取，缺失或不对时可以手动设置 `region`。想分开保存不同角色的历史，就使用不同的状态目录。

</details>

### 本地客户端设置

把下面两个参数换成绝对路径。在 Windows 的 JSON 里，使用 `C:/Games/ForeverLink/server/local-mcp.mjs` 这样的路径，或者把每个反斜杠转义。

**Claude Desktop**、**Gemini CLI** 和 **Cursor** 在 `mcpServers` 下使用下面这一项，合并进现有配置即可。

```json
{
  "mcpServers": {
    "forever": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/forever/server/local-mcp.mjs"]
    }
  }
}
```

- Claude Desktop 使用 `claude_desktop_config.json`，在 Settings → Developer → Edit Config 里打开。保存后重启 Claude Desktop。[Claude Desktop 配置](https://modelcontextprotocol.io/quickstart/user)
- Gemini CLI 使用 `~/.gemini/settings.json` 或工作区里的 `.gemini/settings.json`。在 CLI 里运行 `/mcp list` 检查连接。[Gemini CLI MCP 文档](https://geminicli.com/docs/tools/mcp-server/)
- Cursor 使用 `~/.cursor/mcp.json`，或当前项目的 `.cursor/mcp.json`。[Cursor MCP 设置](https://cursor.com/docs/mcp)

**Claude Code**

```sh
claude mcp add --transport stdio --scope user forever -- "/absolute/path/to/node" "/absolute/path/to/forever/server/local-mcp.mjs"
```

用 `claude mcp list` 或在会话里输入 `/mcp` 检查。[Claude Code MCP 文档](https://code.claude.com/docs/en/mcp)

**Codex** 使用 `~/.codex/config.toml`。

```toml
[mcp_servers.forever]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/forever/server/local-mcp.mjs"]
```

也可以运行 `codex mcp add forever -- "/absolute/path/to/node" "/absolute/path/to/forever/server/local-mcp.mjs"`，然后用 `codex mcp list` 检查。[Codex MCP 文档](https://developers.openai.com/codex/mcp)

不管用哪个客户端，都让它调用 `character` 并传入 `view: "sources"`，报告找到了哪些数据来源。如果装了自启动，stdio 服务器可以直接读取它的状态，不会再启动第二个ForeverLink 客户端。在服务器参数里加上 `--no-companion` 可以显式这样做。

### 其他 MCP 应用

- **Gemini 网页版**：在 gemini.google.com 打开 **Settings → Connected Apps → Custom apps → Add a custom app**，粘贴 `https://mcp.wowforeverlink.com/mcp`。自定义应用仅在美国提供，要求年满 18 岁并使用个人 Google 账号。
- **Grok（付费套餐）**：在 grok.com/connectors 选择 **New Connector → Custom**，粘贴 `https://mcp.wowforeverlink.com/mcp`。
- **Perplexity（Pro）**：打开 **Settings → Connectors → + Custom connector → Remote**，粘贴 `https://mcp.wowforeverlink.com/mcp`。
- **Le Chat**：打开 **Connectors → + Add Connector → Custom MCP Connector**，粘贴 `https://mcp.wowforeverlink.com/mcp`。

### 国服与国内 AI 应用

ForeverLink 读的是你自己电脑上的游戏数据，国服和美服、欧服用法相同。支持远程 MCP 和浏览器授权的国内 AI 应用，都可以按[托管设置](#foreverlink-cloud-设置)安装ForeverLink 客户端，在 AI 应用里发起连接，再到浏览器完成授权。浏览器为中文时，页面也会显示中文。

**WorkBuddy**：打开「专家·技能·连接器」→「连接器」→「自定义连接器」→「添加 MCP」，在配置里加入下面这一项，保存后点「信任」，再点「连接」。浏览器会打开 ForeverLink 授权页，点 **允许读取**，回到 WorkBuddy 后 ForeverLink 旁边亮绿点即可。

```json
{
  "mcpServers": {
    "foreverlink": {"type": "http", "url": "https://mcp.wowforeverlink.com/mcp"}
  }
}
```

**豆包、千问办公、Kimi 工作**：按[图文教程](https://wowforeverlink.com/zh/guide)第 4 步选择应用，添加 `https://mcp.wowforeverlink.com/mcp`，再到浏览器授权。授权页支持应用自己的回调和本机回调（`127.0.0.1`）。千问办公等待授权的时间较短，打开授权页后请尽快点 **允许读取**。授权后需要手动打开连接器开关。如果授权时提示回调地址不受支持，请[提交 issue](https://github.com/hubeiqiao/foreverlink/issues) 并附上应用名称和版本。

不想用 Cloud 的话，支持本地命令（stdio）的应用也可以照[本地客户端设置](#本地客户端设置)，用 `command` 和 `args` 启动本地服务器。

### 自托管 Cloudflare 设置

1. 在 Cloudflare 控制台的 **Workers & Pages** 下，如果账号还没有 `workers.dev` 子域名，先启用一个。
2. 如果还没装依赖，先运行 `npm ci`。然后运行 `npm run deploy -- --self-host`（实际执行 `node server/deploy.mjs`），按提示在浏览器里登录 Cloudflare。这条命令会生成本地 Wrangler 配置、创建 OAuth KV、部署 Worker，并把它的 URL 和密钥写进被 Git 忽略的配置文件。有多个账号时，用 `npm run deploy -- --self-host --account-id <id>` 或 `CLOUDFLARE_ACCOUNT_ID` 选择一个。
3. 在付费版 ChatGPT 网页端打开 **Plugins** → **Add** → **Add custom MCP server**，填写命令打印出的 `/mcp` URL。[在 ChatGPT 中设置 ForeverLink](docs/CHATGPT.zh-CN.md) 逐项说明了每个字段。你的账号或工作区必须允许自定义 MCP 连接。选择带动态客户端注册的 OAuth。在授权页面确认 Worker 的域名，并填入私有 `forever.config.json` 里的 `owner_token`。用 `python3 companion/companion.py --once` 上传第一份快照，再用 `python3 companion/launch_agent.py --install` 设置开机自动上传，然后让 ChatGPT 调用 `character` → `sources`。[ChatGPT 自定义 MCP 设置](https://developers.openai.com/api/docs/guides/custom-mcp-server)

默认的 OAuth 回调地址是 `https://chatgpt.com/connector_platform_oauth_redirect`。如果 ChatGPT 显示的回调地址不同，在 `wrangler.toml` 里把 `CHATGPT_REDIRECT_URI` 设为那个地址，然后重新部署。Worker 在注册和授权两个环节都会校验回调地址必须完全一致，要求 PKCE S256，并检查授权 POST 请求的来源。它的读取权限和上传密钥是分开的。手动配置的 `READ_TOKEN` 密钥可以支持兼容的私有 bearer 客户端。[ChatGPT OAuth 与回调](https://developers.openai.com/plugins/build/auth)

默认的 Worker 名字是 `foreverlink`。新建 Worker 时想换个名字，运行 `npm run deploy -- --self-host --name <worker-name>`。要用自定义域名，把 `examples/wrangler.example.toml` 复制到仓库根目录并命名为 `wrangler.toml`，设置 `main = "server/oauth.mjs"`、Worker 名字、路由、对应的 HTTPS `OAUTH_ORIGIN` 和一个固定的 `OAUTH_OWNER_ID`，然后运行 `npm run deploy -- --self-host`。

## 魔兽世界：无限与经典旧世数据

已安装的插件里可能带有经典旧世的团本任务链、掉落表和任务定义。带有 `origin: "classic-addon-data"` 和 `forever_verified: false` 的结果只是这些数据的参考。对于未验证的团本，Attune 保存的百分比会显示为 `addon_percent`，不能证明你在 Forever 里的进度。地下城钥匙可以通过已安装的 Forever 任务或物品目录来佐证。

[魔兽世界：无限内容登记表](data/forever_content.json)记录了数据来源、验证日期和已知的进入条件。团本准备按官方公布的 12 月 9 日阵容判断：深穴、海加尔峰和奥妮克希亚的巢穴。深穴和海加尔峰不需要进门任务。深穴部分会显示已采集到的守望者声望。奥妮克希亚的巢穴要求背包里有龙火护符，准备检查会告诉你有没有。[暴雪上线指南](https://news.blizzard.com/en-us/article/24320506/world-of-warcraft-forever-raids-go-live-december-9) · [上线进门任务访谈](https://www.wowhead.com/forever/news/no-raid-attunements-for-launch-raids-but-why-tho-interview-on-wow-forever-382964)

<details>
<summary><b>官方新闻</b></summary>

调用 `journal` → `news` 可以看到和你的角色相关的改动链接。传入 `YYYY-MM-DD` 格式的 `since` 可以改变默认的七天范围。装备升级、技能配置、团本准备和角色数据来源最多附带三条近期相关帖子。ForeverLink 客户端和 Worker 使用暴雪论坛公开的 JSON，简短摘录最多缓存 60 天。新闻源不可用时，可能只剩带日期的预置内容，或者没有匹配的改动。

本地新闻刷新在ForeverLink 客户端运行且有 Node 可用时进行。想离线采集，在私有配置里设 `official_news: false`；如果自启动找不到 Node，把 `news_node` 设为你的 Node 22 可执行文件。已有的 Worker 想开启刷新，在下次部署前把 [examples/wrangler.example.toml](examples/wrangler.example.toml) 里的 `[triggers]` 部分复制进自己的 Wrangler 配置即可。想根据本地缓存检查登记表可能需要的更新，运行 `node tools/suggest_content_updates.mjs`；如果用了自定义状态目录，传入缓存路径。脚本只打印建议，由人来审核。

</details>

## 隐私与限制

- ForeverLink 客户端在本地只挑出一个角色的记录。其他角色的个人采集和无关的战斗事件都会被过滤。原始游戏日志、原始 SavedVariables、玩家 GUID 和宏内容都留在电脑上。公开的拍卖行观测和去除身份信息的 Auctionator 上架汇总可能是账号级别的。导出的账本不包含交易对象和邮件发件人。读取邮箱时从不保存信件正文、标题或其他玩家的名字。在小队或团队的首领战中，ForeverLink 会保存你自己队伍成员的名字和战斗数据，只存在你的账号里，保留 14 天，从不公开，也从不包含你队伍以外的玩家。
- 本地模式下，游戏文件和采集数据都留在你的电脑上。可选的新闻请求访问暴雪论坛的公开地址，不发送任何玩家数据。stdio 客户端会收到工具结果，并可能把结果发给你配置的模型服务商。
- ForeverLink Cloud 模式下，托管数据存储在 Cloudflare 上的 ForeverLink Cloud。已完成首次上传和授权的ForeverLink 客户端账号在连续 90 天未上传后会被删除。仅使用英雄榜的账号在首次授权后，每次成功调用工具都会延长 90 天保留期。可按[支持页面](https://mcp.wowforeverlink.com/zh/support)删除账号及托管数据。[隐私政策](https://wowforeverlink.com/zh/privacy) · [服务条款](https://mcp.wowforeverlink.com/zh/terms)
- Cloudflare 模式下，ForeverLink 客户端会把整理过的快照、实时观测、有限的历史记录和解析后的插件查询数据上传到你的 Worker。它的 OAuth 端点是公开的，角色工具需要经过认证的读取权限。要断开连接，在 ChatGPT 里移除连接并停止ForeverLink 客户端。想清除远端数据，删除 Worker 的存储和 OAuth KV。
- Worker（自托管或 ForeverLink Cloud）每天下载一次 TradeSkillMaster 公开的美服和欧服区域价格文件。下载时不发送任何玩家数据。
- 关联英雄榜角色后，服务器会从 worldofwarcraft.blizzard.com 请求这一个角色的公开英雄榜页面，并把关联信息和精简摘要与你的其他数据保存在一起。它不会列出或搜索其他角色。
- SavedVariables 会在 `/reload`、登出或退出游戏时写入。ForeverLink 客户端每五分钟检查一次保存的变化。ForeverLink 插件的实时更新通常几秒内到达，加载画面之后的采集也包括在内。使用 ForeverLink Cloud 时，AI 提问会触发实时拉取。实时连接不可用时，先用上次上传的数据，ForeverLink 客户端按服务设定的间隔补传有变化的记录。有些字段要等到插件事件触发、打开过专业窗口、完整扫过一次拍卖行或记录过一场首领战之后才有。属性和收藏取决于游戏 API。
- 上架价格是观测值，销售收入来自能归属到你的结果，采集不完整时有些字段可能未知。输出循环建议目前只覆盖猎人。插件和ForeverLink 客户端只读取游戏数据，不执行任何游戏操作。

## 暴雪政策

魔兽世界是暴雪娱乐公司的商标。

- ForeverLink 插件使用游戏的插件 API。它免费、源码可读，没有广告也不求捐赠，符合[界面插件开发政策](https://us.forums.blizzard.com/en/wow/t/ui-add-on-development-policy/24534)的要求。它用 `C_Log` 把记录写进客户端的本地日志。会把聊天流量发到服务器的 `whisper` 输出默认关闭，除非你手动开启。
- ForeverLink 客户端不读取游戏内存、不注入代码，也不发送按键。它从不移动你的角色、不交易、不上架拍卖。它读取游戏日志、SavedVariables 和已安装插件的目录数据，并写入插件的 `Helper.lua` 安装标记。战斗记录上传工具和拍卖行桌面程序也是这样工作的。
- 你自己的市场价格来自你在游戏里做的扫描。支持的查询也可能显示 TradeSkillMaster 的区域参考价。打开拍卖行时，ForeverLink 插件会查询一次你自己的上架物品，从不搜索市场。

暴雪的[最终用户许可协议](https://www.blizzard.com/en-us/legal/08b946df-660a-40e4-a072-1fbde65173b1/blizzard-end-user-license-agreement)限制读取或收集平台数据的未授权软件。使用 ForeverLink 前，请先了解你所玩服务的规则。暴雪可能修改或移除本项目依赖的插件 API。

暴雪没有明确批准读取游戏文件的ForeverLink 客户端。它的[服务终止协议](https://www.blizzard.com/en-gb/legal/b8a1574a-8137-44ad-acf0-11c92e90b26f/null)禁止“拦截、‘挖掘’或以其他方式从游戏中或通过游戏收集信息”的第三方软件。这一条针对的是读取内存或网络流量的工具，没有点名日志读取工具，具体如何适用由暴雪决定。使用 ForeverLink 的风险由你自己承担。如果暴雪要求这类工具停止，本项目会照办。

## 常见问题

**ChatGPT 不是已经能看英雄榜了吗？** ForeverLink 也能读：告诉它角色的名字和姓氏，它会从官方英雄榜拿到装备、附魔、随机词缀、天赋、属性、装备命中和专业。英雄榜要下线后才更新，也只到身上穿的为止。插件再补上背包、银行、任务、拍卖价格、代币和游戏中的实时更新。[详情](#没装插件也能用英雄榜)

**不装其他插件能用吗？** 能。ForeverLink 插件提供实时角色数据和一份简短的保存备份。装上其他插件能解锁更丰富的任务、库存、经济和准备视图。[支持的插件](docs/ADDONS.md)

**为什么我刚做的事没出现？** 需要重看图文教程时，输入 `/flk guide`。在游戏里运行 `/flk` 查看插件状态，再用 `/flk sync` 重新发送当前状态。`/flk probe` 用来测试日志通道。对于保存的数据源，运行 `/reload` 并等下一次快照刷新。时间戳可以在 `character` → `sources` 里查看。

**能继续用我现有的私有 Worker 吗？** 能。按[迁移说明](docs/MIGRATION.md)操作，可以沿用原来的存储、凭据和角色选择。

**能加上开团日期或金币目标吗？** 把 `examples/goals.example.json` 复制成私有配置旁边的 `goals.json`，在本地编辑。在 `raid_dates` 里添加 `"2027-01-10"` 这样的日期，或者用 `{"date":"2027-01-10","instance":"Barrow Deeps"}` 这样的条目指明团本。`gold_target_copper` 以铜币为单位。下一次快照会带上你的目标和任何备注。

<details>
<summary><b>故障排查</b></summary>

**ForeverLink 客户端在 macOS 或 Linux 上卡住了。** 运行 `kill -USR1 <companion-pid>`，所有线程的 Python 调用栈会追加到 `companion.log` 旁边的 `companion-stacks.log`。

**Wrangler 提示缺少 OAuth 权限。** 运行 `npx wrangler whoami --json`，看 `loggedIn` 的值。即使已经登录，也可能出现这个提示。如果 `loggedIn` 是 false，或者部署因为需要你还没授予的权限而失败，运行 `npx wrangler login`，批准 Cloudflare 请求的权限后再试。

**第一次上传返回 HTTP 500。** `python3 companion/companion.py --once` 遇到网络错误或 HTTP 5xx 时最多重试两次，间隔 1 秒和 2 秒。如果重试都失败，根据最终的 HTTP 状态码和 Cloudflare 控制台里的 Worker 日志排查。如果是 401，检查配置的 Worker 地址和本地写入密钥是否与部署一致。

**移除测试用的 Worker 和它的 ChatGPT 连接器。**

1. 停止测试用的ForeverLink 客户端。如果安装过它的自启动任务，在那个目录里运行 `python3 companion/launch_agent.py --uninstall`。
2. 在 ChatGPT 里打开 Settings → Plugins 或 Apps，选中测试连接器，选择 Disconnect。如果它的自定义应用条目还在，移除或卸载它。如果是工作区托管的应用，管理员可以在工作区的插件设置里移除。[ChatGPT 连接设置](https://help.openai.com/en/articles/20001494-connecting-and-managing-app-accounts-in-chatgpt)
3. 在测试目录的 `wrangler.toml` 里确认 Worker 名字。运行 `npx wrangler delete --config wrangler.toml --dry-run` 预览，准备好删除这个 Worker 及其 Durable Object 数据时，去掉 `--dry-run` 再运行。在 Cloudflare 控制台的 Workers KV 里找到测试用的 OAuth 命名空间，如果它还在且只给这个 Worker 用，就删除它。[Wrangler 删除 Worker](https://developers.cloudflare.com/workers/wrangler/commands/workers/#delete)

</details>

## 价格数据

价格来自你自己的拍卖行扫描和 Auctionator 数据。使用 Worker 或 ForeverLink Cloud 时，物品价格、价格历史、专业和制作的回答还可能附带来自 [TradeSkillMaster](https://tradeskillmaster.com) 公开数据的区域参考价，放在你自己的价格旁边，绝不替代它。Pricing data from TradeSkillMaster（价格数据来自 TradeSkillMaster）。ForeverLink 与 TradeSkillMaster 无关，也未获其认可。

## 致谢

ForeverLink 读取的数据来自各自作者维护的插件，包括 Questie 与 QuestieDB、Auctionator、Journalator、Syndicator、BagBrother、Attune、Nova Instance Tracker、AtlasLootClassic 和 DungeonsForever 系列。本仓库从不再分发它们的文件。`C_Log` 通道沿用了 Witchcraft 的做法。

魔兽世界图标 © 暴雪娱乐，来自 Wowhead。品牌图标来自 Simple Icons，商标归各自所有者所有。

[MIT 许可证](LICENSE) · [参与贡献](CONTRIBUTING.md) · [安全](SECURITY.md)
