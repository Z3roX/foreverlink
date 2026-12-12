# ForeverLink 插件使用指南

[English](ADDON-GUIDE.md) | 简体中文

ForeverLink 插件在你游戏时记录你自己角色的状态，ForeverLink 客户端再把这些数据交给 ChatGPT、Claude 和其他 AI 助手。插件只用正常的插件 API 读取信息，从不操作你的角色、拍卖行或其他玩家。本指南对应《魔兽世界：无限》（界面版本 16001）的 0.4.10 版插件。

## 安装

到 [wowforeverlink.com/zh](https://wowforeverlink.com/zh) 安装ForeverLink 客户端，插件也会一起装好。Windows 下载并双击 [ForeverLinkSetup.exe](https://wowforeverlink.com/download/windows)。Mac 在「终端」运行 `curl -fsSL https://wowforeverlink.com/mac | bash`。按[图文教程](https://wowforeverlink.com/zh/guide)在 AI 应用里添加 ForeverLink 并批准连接。

如果只想装插件，可以从下面任意一个网站安装。网站要求选择游戏版本时，选 **Forever**。

- [CurseForge](https://www.curseforge.com/wow/addons/foreverlink)
- [Wago](https://addons.wago.io/addons/foreverlink)
- [WoWInterface](https://www.wowinterface.com/downloads/info27374-ForeverLink.html)

手动安装：把本仓库的 `addon/ForeverLink` 文件夹复制到魔兽世界目录下的 `_forever_/Interface/AddOns`，确保 `_forever_/Interface/AddOns/ForeverLink/ForeverLink.toc` 存在。Windows 安装向导（`Setup-ForeverLink.cmd`）和 `npm run setup` 也可以替你复制。

如果游戏开着，先重启游戏。在角色选择界面的「插件」列表里确认 **ForeverLink** 已启用，登录后执行一次 `/reload`。

从源码安装ForeverLink 客户端或自托管，请参阅[快速开始](../README.zh-CN.md#快速开始)。

## 记录哪些内容

所有内容都只关于你自己的角色。游戏报告变化时，对应记录就会更新：

| 内容 | 什么时候更新 |
| --- | --- |
| 等级、经验、区域和位置 | 升级、换区域，或移动了一段距离（每 10 秒检查一次） |
| 身上装备、附魔和耐久 | 换装备或耐久变化 |
| 属性、抗性和增益效果 | 装备或增益变化，脱战后再更新一次 |
| 背包和金币 | 背包或金钱变化 |
| 银行 | 打开银行 |
| 邮箱里的物品、金币和货到付款 | 打开邮箱 |
| 任务 | 任务日志变化；和 NPC 对话时还会记录 NPC 提供哪些任务 |
| 专业技能和配方 | 技能变化或打开专业窗口 |
| 声望、天赋和传承天赋 | 发生变化 |
| 动作条、宏和法术书 | 发生变化（宏只保留它施放的法术） |
| 猎人宠物：技能及等级、宠物动作条自动施法、宠物天赋；解散后保留最后一次看到的宠物 | 宠物、宠物等级、快乐度、动作条或技能变化 |
| 货币、荣誉、成就、坐骑、宠物和玩具 | 发生变化 |
| 炉石和传送物品/法术的位置与冷却 | 炉石绑定、背包、装备、已学法术或冷却发生变化。传送详情包括饰品是否已装备，以及背包中所需符文的数量。 |
| 团队副本进度 | 游戏发来副本锁定信息时，以及每次首领战之后 |
| 拾取和金币 | 你拾取物品或金钱（只记录你自己的拾取） |
| 死亡、游戏时间和修理费用 | 死亡、输入 `/played`，或打开商人 |
| 首领战 | 首领战开始和结束 |
| 拍卖行 | 打开和关闭拍卖行、你自己的拍卖更新，或收到拍卖邮件。价格来自你用 Auctionator 或 DungeonsForeverProf 做的扫描；ForeverLink 自己从不搜索拍卖行 |

进入游戏世界时，插件还会把上面所有内容完整发送一遍，外加一条状态记录，并且每两分钟发一次心跳，让ForeverLink 客户端分清「没有变化」和「插件停了」。

插件不记录聊天内容、宏的文字、邮件正文或标题、其他玩家的名字或邮件发件人。读取邮箱时只保存每封信的物品、金币、货到付款金额、剩余天数和类型（拍卖、你自己的角色、其他玩家或游戏），只有发件人是你自己的角色时才保存其名字。

### 插件会改动客户端的哪些设置

- **聊天记录。** ForeverLink 保留游戏原有的聊天记录设置。
- **战斗记录。** 在地下城和团队副本里，插件会打开战斗记录（`Logs/WoWCombatLog*.txt`），让ForeverLink 客户端统计首领战。离开时会再关掉，但只关它自己打开的那一次。
- **日志填充。** 游戏会先把插件写的日志行放在缓冲区里，攒够了再写盘。插件每写完一批记录，会再写 25 行短填充，让这一批马上落盘。`/flk pad` 可以改这个数量。

## ForeverLink 客户端怎么拿到数据

插件通过游戏的 `C_Log` API 把每条记录写成 `Logs/General.log` 里的一行。ForeverLink 客户端持续读取这个文件，通常在游戏里发生变化后 1–3 秒就能看到。战斗记录的行写盘时间取决于游戏何时刷新，从立刻到几分钟不等。

插件还会把每种记录的最新一条保存在它的 SavedVariables 里（`WTF/Account/<账号>/SavedVariables/ForeverLink.lua`，拍卖、配方和 NPC 任务另存在角色自己的文件里）。游戏只在 `/reload`、登出或退出时写 SavedVariables。ForeverLink 客户端每 5 分钟检查一次这些文件以及其他插件的保存数据。游戏关闭时，AI 助手看到的就是这些最后保存的记录。

使用 ForeverLink Cloud 时，ForeverLink 客户端在你玩游戏时保持一条连接，AI 提问时才发送最新的实时数据。实时连接不可用时，服务先用上次上传的数据，ForeverLink 客户端按服务设定的间隔补传有变化的记录。保存的快照有变化时才上传。自托管模式下，ForeverLink 客户端最多每 2 秒上传一次实时状态。

## 什么时候刷新

| 想让 AI 看到 | 这样做 |
| --- | --- |
| 装备、背包、金币、任务、位置、增益 | 什么都不用做：1–3 秒 |
| 银行物品 | 打开银行 |
| 邮箱物品 | 打开邮箱 |
| 配方 | 打开专业窗口 |
| 拍卖价格 | 用 Auctionator 或 DungeonsForeverProf 扫描，然后关闭拍卖行 |
| 修理费用 | 打开商人 |
| 游戏时间 | 输入 `/played` |
| 已完成任务、金币账本和其他插件的保存数据 | `/reload` 或登出，再等最多 5 分钟 |
| 现在就全部重发 | `/flk sync` |

ForeverLink 的每个回答都会注明每个数据源最后一次观察到的时间。可以问 *「你能看到我角色的哪些数据源？」* 来检查。

## 命令

插件没有设置面板，全部用 `/flk` 命令，设置按账号保存。

| 命令 | 作用 |
| --- | --- |
| `/flk guide` | 重新打开游戏内的图文新手教程。 |
| `/flk` | 显示版本、命令列表，以及聊天记录和战斗记录是否开着。输入不认识的命令也显示这些。 |
| `/flk sync` | 立刻把所有记录完整发送一遍。回答看起来过时时用它。 |
| `/flk probe` | 往每个输出通道写一个测试标记。ForeverLink 客户端的日志会报告哪些日志文件收到了标记、延迟多久。 |
| `/flk sinks` | 列出正在使用的输出通道。默认是 `clog`（`General.log`）。 |
| `/flk sink <名称>` | 打开或关闭一个输出通道：`clog`、`chat`、`hiddenchat`、`frame`、`console` 或 `whisper`。只在客户端日志一直为空时排查用。`whisper` 会把记录作为密语发给你自己，这会产生服务器通信，所以只有你手动打开才会启用。 |
| `/flk pad <0-100>` | 设置每批记录后的填充行数（默认 25）。`0` 关闭填充，记录可能延迟几分钟。 |

## 常见问题

**AI 说实时数据离线。** 确认ForeverLink 客户端在运行（安装向导会设置开机登录后自动启动），并且你已登录游戏。执行 `/flk sync`，再让 AI 查一次数据源。

**输入 `/flk` 没反应。** 插件没有加载。在角色选择界面打开「插件」，启用 ForeverLink；如果显示「过期」，勾选加载过期插件。检查目录：应是 `_forever_/Interface/AddOns/ForeverLink/ForeverLink.toc`，不要多套一层 `ForeverLink/ForeverLink/`。

**回答延迟好几分钟。** 执行 `/flk pad 25` 恢复默认填充。再执行 `/flk probe`，在ForeverLink 客户端日志里看哪个通道收到了、延迟多久。

**银行、配方或价格没有。** 这些只在打开银行、专业窗口或拍卖行时更新。见[什么时候刷新](#什么时候刷新)。

**已完成任务或其他插件的数据是旧的。** 保存的数据要在 `/reload` 或登出后才会到ForeverLink 客户端，之后最多等 5 分钟。

**显示的是另一个角色。** 使用 ForeverLink Cloud 时，在同一个魔兽账号内登录想问的角色并输入 `/reload`。切换魔兽账号时，用 `--choose-account` 运行已安装的ForeverLink 客户端，再在配对页批准新账号。源码本地模式的角色设置见[快速开始](../README.zh-CN.md#快速开始)。

**`/flk` 显示战斗记录为 `false`。** 在地下城和团队副本外，这是正常的。

**没有首领战伤害。** 伤害来自战斗记录，插件只在地下城和团队副本里打开它。如果你在战斗中手动关掉，这一场就没有伤害数据。

其他问题请[提交 issue](https://github.com/hubeiqiao/foreverlink/issues)，附上操作系统、`/flk` 的输出和ForeverLink 客户端日志。配对码和配置文件请勿公开。

ForeverLink 是 Just Joe Technologies Inc. 的非官方玩家项目，与暴雪娱乐无关，也未获其认可。
