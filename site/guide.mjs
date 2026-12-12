// Web setup follows the cloud consent and local helper labels.
export const macCommand = 'curl -fsSL https://wowforeverlink.com/mac | bash'

const copyLabels = {
  en: {copy: 'Copy', copied: 'Copied', url: 'server URL', mac: 'Mac install command', deploy: 'Cloudflare deploy commands', upload: 'companion upload commands', source: 'local setup commands', stdio: 'local MCP configuration'},
  zh: {copy: '复制', copied: '已复制', url: '服务器地址', mac: 'Mac 安装命令', name: '连接器名称', kimi: 'Kimi 插件提示词', json: 'WorkBuddy JSON 配置', deploy: 'Cloudflare 部署命令', upload: 'ForeverLink 客户端上传命令', source: '本地安装命令', stdio: '本地 MCP 配置'},
}
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

export function copyValue(lang, kind, value, format = '') {
  const labels = copyLabels[lang]
  const text = escapeText(value)
  const pre = format === 'pre' || format === 'scroll-pre'
  const wrapper = pre || format === 'guide-prompt' ? 'div' : 'span'
  const content = pre ? `<pre${format === 'scroll-pre' ? ' tabindex="0"' : ''}>${text}</pre>`
    : format === 'guide-prompt' ? `<p class="guide-prompt">${text}</p>`
    : `<code${format ? ` class="${format}"` : ''}${kind === 'url' ? ' tabindex="0"' : ''}>${text}</code>`
  return `<${wrapper} class="copy-value copy-${kind}${format === 'guide-code' ? ' copy-guide-code' : ''}">${content}<button type="button" class="copy-button" aria-label="${labels.copy} ${labels[kind]}" data-copied="${labels.copied}" hidden><span aria-live="polite">${labels.copy}</span></button></${wrapper}>`
}

export function copyUrl(lang, label, url) {
  return `<div class="url"><small>${label}</small>${copyValue(lang, 'url', url)}</div>`
}

export const auctionQuestion = {en: 'What should I sell today?', zh: '今天拍卖行挂什么最赚？'}

export const chatgptSetup = {
  en: {
    requirement: 'Needs a paid ChatGPT plan. On the free plan, use Claude instead.',
    steps: [
      'In ChatGPT on the web, open <strong>Plugins</strong> → <strong>Add</strong> → <strong>Add custom MCP server</strong>.',
      'Enter a name, paste the server URL, choose <strong>OAuth</strong>, then select <strong>Create</strong>.',
      'Select <strong>Install</strong> if prompted, then <strong>Connect</strong>.',
    ],
    desktop: 'Using the ChatGPT desktop app? You can upload <a href="/download/plugin">ForeverLink-plugin.zip</a> instead.',
    voiceTitle: 'Use ChatGPT Voice',
    voiceSteps: [
      '<a href="#app-chatgpt">Connect ForeverLink in ChatGPT</a>.',
      'In a new chat, type <code>@</code> and choose <strong>ForeverLink</strong> or the name you gave it.',
      'Tap the <strong>Voice</strong> button next to the message box.',
      `Ask as you play, “${auctionQuestion.en}”`,
    ],
  },
  zh: {
    requirement: '需要 ChatGPT 付费账号。没有的话，可以用豆包或 Claude。',
    steps: [
      '在 ChatGPT 网页版打开 <strong>Plugins</strong> → <strong>Add</strong> → <strong>Add custom MCP server</strong>。',
      '填写名称，粘贴服务器地址，认证选 <strong>OAuth</strong>，再点 <strong>Create</strong>。',
      '如果出现 <strong>Install</strong> 就点击它，再点 <strong>Connect</strong>。',
    ],
    desktop: '使用 ChatGPT 桌面应用？也可以上传 <a href="/download/plugin">ForeverLink-plugin.zip</a>。',
    voiceTitle: '用 ChatGPT 语音提问',
    voiceSteps: [
      '<a href="#app-chatgpt">在 ChatGPT 里连接 ForeverLink</a>。',
      '新开一个对话，输入 <code>@</code>，选择 <strong>ForeverLink</strong> 或你给它起的名字。',
      '点输入框旁的<strong>语音按钮</strong>。',
      `边玩边问「${auctionQuestion.zh}」`,
    ],
  },
}

export function voiceSteps(lang) {
  return `<ol class="steps voice-steps">${chatgptSetup[lang].voiceSteps.map(step => `<li>${step}</li>`).join('')}</ol>`
}

const geminiRequirement = {
  en: 'Gemini custom apps are US only, for ages 18+ with a personal Google account.',
  zh: '仅限美国、18 岁以上、个人谷歌账号。',
}
export function appRequirement(lang, id) {
  if (id === 'chatgpt') return chatgptSetup[lang].requirement
  if (id === 'gemini') return geminiRequirement[lang]
  return ''
}

// Claude: upload the plugin first; the prefilled connector link (Open Claude) is the fallback.
export function claudeSteps(lang) {
  if (lang === 'en') return [
    '<a href="/download/plugin">Download ForeverLink-plugin.zip</a>, then open <strong>Customize → Plugins → Add → Upload plugin</strong> and choose it.',
    'Open ForeverLink and click <strong>Connect</strong> under Connectors. ForeverLink opens in your browser.',
  ]
  return [
    '<a href="/download/plugin">下载 ForeverLink-plugin.zip</a>，再打开 <strong>Customize → Plugins → Add → Upload plugin</strong> 选择它。',
    '打开 ForeverLink，在 Connectors 下点<strong>「Connect」</strong>，打开 ForeverLink 授权页。',
  ]
}

export function claudeFallback(lang, mcpUrl) {
  return lang === 'en'
    ? `No upload option? Click <strong>Open Claude</strong>, check that the server URL is <code>${mcpUrl}</code>, then choose <strong>Continue</strong> → <strong>Connect</strong>.`
    : `没有上传选项？点<strong>「打开 Claude」</strong>，核对服务器地址是 <code>${mcpUrl}</code>，再依次点<strong>「Continue → Connect」</strong>。`
}

const remoteNetworkNote = '需要能访问 Gemini / Grok 的网络。'
export const remoteAssistantSteps = {
  en: {
    gemini: [
      'At gemini.google.com, open <strong>Settings → Connected Apps → Custom apps → Add a custom app</strong>.',
      'Copy and paste the server URL. Enter a name if prompted. Click Connect. The ForeverLink page opens.',
    ],
    grok: [
      'On a paid Grok plan, go to grok.com/connectors and choose <strong>New Connector → Custom</strong>.',
      'Paste the server URL and start the connection.',
    ],
    perplexity: [
      'On Perplexity Pro or higher, open <strong>Settings → Connectors → + Custom connector → Remote</strong>.',
      'Copy and paste the server URL, then sign in.',
    ],
    lechat: [
      'In Le Chat by Mistral, open <strong>Connectors → + Add Connector → Custom MCP Connector</strong>.',
      'Copy and paste the server URL, leave the client secret empty, then sign in.',
    ],
  },
  zh: {
    gemini: [
      '在 gemini.google.com 打开 <strong>Settings → Connected Apps → Custom apps → Add a custom app</strong>，粘贴服务器地址。如需填写名称，请为连接器命名。发起连接后会打开 ForeverLink 授权页。',
      remoteNetworkNote,
    ],
    grok: [
      '使用 Grok 付费套餐，在 grok.com/connectors 打开 <strong>New Connector → Custom</strong>，粘贴服务器地址，发起连接后会打开 ForeverLink 授权页。',
      remoteNetworkNote,
    ],
    perplexity: [
      '使用 Perplexity Pro 或更高套餐，打开 <strong>Settings → Connectors → + Custom connector → Remote</strong>。',
      '粘贴服务器地址，然后登录。',
    ],
    lechat: [
      '在 Le Chat by Mistral 打开 <strong>Connectors → + Add Connector → Custom MCP Connector</strong>。',
      '粘贴服务器地址，客户端密钥留空，然后登录。',
    ],
  },
}

export const otherAssistants = {
  en: 'Any other assistant that supports remote MCP with OAuth: add the server URL and sign in.',
  zh: '其他支持远程 MCP（OAuth 登录）的助手：添加服务器地址并登录即可。',
}

export const firstQuestion = {
  en: 'Which character can you see, when was it last updated, and which of my gear has no enchant?',
  zh: '你能看到我的哪个角色？什么时候更新的？哪几件装备没附魔？',
}

// One block = one idea: a heading with its key phrase in gold, at most one short line, and one visual.
export function block({tag = 'h3', title, line = '', aside = '', visual, cls = ''}) {
  return `<div class="block${cls ? ' ' + cls : ''}">
  <div class="block-text"><${tag} class="block-title">${title}</${tag}>${line ? `<p class="block-line">${line}</p>` : ''}${aside}</div>
  <div class="block-visual">${visual}</div>
</div>`
}

export const disclosure = (summary, lines, attributes = '') =>
  `<details class="more-line"${attributes}><summary>${summary}</summary>${lines.map(line => `<p>${line}</p>`).join('')}</details>`

// Labels match the cloud consent page and the local helper page.
const flowCopy = {
  en: {
    picker: 'Choose your app',
    instructions: 'How to add it',
    examples: 'More questions to try',
    consentAlt: 'Allow read access after entering a pairing code',
    add: name => `${name}: <em>add ForeverLink</em>`,
    helper: (windows, mac) => `Need the client? <a href="${windows}">Windows</a> · <a href="${mac}">Mac</a>`,
    approve: 'Allow <em>read access</em>',
    approveLine: 'Check the character on your gaming computer before you approve.',
    consent: 'In your browser',
    approveButton: 'Approve on this computer',
    helperTitle: 'In the ForeverLink client',
    character: 'Level 60 Hunter',
    allow: 'Allow and connect',
    stuck: 'Approval didn’t work?',
    pairing: ['Go back to the ForeverLink consent page. On the computer where you play, open <strong>ForeverLink Pairing</strong> from the desktop and get a pairing code.',
      'Paste it on the consent page, click <strong>Continue</strong>, then <strong>Allow read access</strong>.'],
    ask: 'Ask about <em>your gear</em>',
    askLine: 'Start a new chat. In ChatGPT, type <code>@</code> and pick ForeverLink (or the name you gave it).',
    askAlt: 'A chat answer about Demohunter’s gear, marked ForeverLink · read-only',
  },
  zh: {
    picker: '选择你用的 AI 应用',
    instructions: '查看添加步骤',
    examples: '还可以这样问',
    consentAlt: '输入配对码后，核对角色并允许读取',
    add: name => `${name}：<em>添加 ForeverLink</em>`,
    helper: (windows, mac) => `安装 ForeverLink 客户端：<a href="${windows}">Windows</a> · <a href="${mac}">Mac</a>`,
    approve: '允许读取<em>角色数据</em>',
    approveLine: '在玩游戏的电脑上核对角色，确认无误再批准。',
    consent: '浏览器授权页',
    approveButton: '在这台电脑上批准',
    helperTitle: 'ForeverLink 客户端',
    character: '60 级猎人',
    allow: '允许并连接',
    stuck: '批准没成功？',
    pairing: ['回到 ForeverLink 授权页。在玩游戏的电脑上打开桌面上的 <strong>ForeverLink Pairing</strong>，获取配对码。',
      '把配对码填到授权页，点<strong>「继续」</strong>，再点<strong>「允许读取」</strong>。'],
    ask: '试着问问<em>你的装备</em>',
    askLine: '新开对话。豆包选「工作」模式。用 ChatGPT 时，输入 <code>@</code> 选择 ForeverLink（或你填写的名称）。',
    askAlt: '示例对话：回答上方显示 ForeverLink · 只读，内容是 Demohunter 的装备',
  },
}

function approvalScreens(c) {
  const character = `<span class="char"><b>Demohunter</b> · ${c.character}</span>`
  return `<ol class="screens">
    <li class="screen"><strong>${c.consent}</strong><span class="addr">mcp.wowforeverlink.com</span><span class="action-name">${c.approveButton}</span></li>
    <li class="screen local"><strong>${c.helperTitle}</strong><span class="addr">127.0.0.1:47615</span>${character}<span class="action-name">${c.allow}</span></li>
  </ol>`
}

export function approvalBlock(lang, tag = 'h3') {
  const c = flowCopy[lang]
  const fallback = disclosure(c.stuck, [...c.pairing, guideShot('consent', lang, c.consentAlt)])
  return block({tag, title: c.approve, line: c.approveLine, aside: fallback, visual: approvalScreens(c), cls: 'approval'})
}

const guideShot = (id, lang, alt) => {
  const src = `/guide/${id}-${lang}.webp`
  return `<a class="enlarge" href="${src}"><img src="${src}" width="1024" height="512" loading="lazy" alt="${alt}"></a>`
}

// The sample chat, cropped to its card.
const askShot = (lang, alt) => `<div class="shot crop-ask">${guideShot('ask', lang, alt)}</div>`

export function askBlock(lang, {tag = 'h3', chips = []} = {}) {
  const c = flowCopy[lang]
  const examples = chips.length ? `<details class="more-line"><summary>${c.examples}</summary><ul class="chips">${chips.map(chip => `<li>${chip}</li>`).join('')}</ul></details>` : ''
  return block({tag, title: c.ask, line: c.askLine, aside: examples, visual: askShot(lang, c.askAlt), cls: 'ask'})
}

// Assistants whose setup asks you to paste the server URL get it next to their steps.
const needsUrl = new Set(['chatgpt', 'gemini', 'grok', 'perplexity', 'lechat', 'doubao', 'qwen'])

export function connectFlow(t, {ids, logos, appHref, mcpUrl, tag = 'h3', guide = false}) {
  const lang = t.lang === 'en' ? 'en' : 'zh'
  const c = flowCopy[lang]
  const prefix = lang === 'en' ? '' : '/zh'
  const line = guide ? '' : c.helper(prefix + '/download/windows/start', prefix + '/download/mac/start')
  const panel = id => {
    const name = t.appNames[id]
    const requirement = appRequirement(lang, id)
    const steps = `<ol class="steps">${t.apps[id].map(step => `<li>${step}</li>`).join('')}</ol>${t.fallback[id] ? `<p class="fallback">${t.fallback[id]}</p>` : ''}`
    const card = `<div class="card add-card">
      ${requirement ? `<p class="fallback">${requirement}</p>` : ''}
      ${needsUrl.has(id) ? copyUrl(lang, t.urlLabel, mcpUrl) : ''}
      ${guide ? steps : `<details class="more-line instructions"><summary>${c.instructions}</summary>${steps}</details>`}
      <a class="btn ghost" href="${appHref(id)}" rel="noopener">${logos[id]}${t.open(name)} ↗</a>
    </div>`
    const alt = guideCopy[lang].pictures[id]
    const picture = alt ? `<div class="shot">${guideShot(id, lang, alt)}</div>` : null
    const voice = guide && id === 'chatgpt'
      ? `<details class="more-line"><summary>${chatgptSetup[lang].voiceTitle}</summary>${voiceSteps(lang)}</details>` : ''
    return `<div class="panel p-${id}">${block({tag, title: c.add(name), line, aside: picture ? card : '', visual: (picture ?? card) + voice, cls: picture ? 'pictured' : ''})}</div>`
  }
  return `<div class="tabs connect-flow" role="group" aria-label="${c.picker}">
    ${ids.map((id, i) => `<input class="sr" type="radio" name="app" id="app-${id}"${i ? '' : ' checked'}>`).join('')}
    <div class="tablist picker">${ids.map(id => `<label for="app-${id}">${logos[id]}${t.appNames[id]}</label>`).join('')}</div>
    <div class="panels">${ids.map(panel).join('\n')}</div>
  </div>
  ${approvalBlock(lang, tag)}`
}

// The addon on its own, from download to asking out loud. In-game steps are drawn, not screenshots.
const addonCopy = {
  en: {
    link: 'Get the addon',
    title: 'The ForeverLink <em>addon</em>',
    line: 'Works with WoW Forever only, for now.',
    get: 'Download <em>the addon</em>',
    getLine: 'Easiest: the ForeverLink client installs the addon too.',
    sites: 'Or get it from an addon site. Choose the <strong>Forever</strong> game version.',
    manual: 'Install by hand',
    manualLines: releases => [
      `Download <strong>ForeverLink-v…-forever.zip</strong> from <a href="${releases}">GitHub Releases</a>. Unzip it into the AddOns folder, so the <code>ForeverLink</code> folder holds <code>ForeverLink.toc</code>.`,
      'Windows: <code>C:\\Program Files (x86)\\World of Warcraft\\_forever_\\Interface\\AddOns\\ForeverLink\\</code>',
      'Mac: <code>/Applications/World of Warcraft/_forever_/Interface/AddOns/ForeverLink/</code>',
    ],
    enable: 'Turn it on <em>in game</em>',
    enableLine: 'On the character screen, click <strong>AddOns</strong> and tick <strong>ForeverLink</strong>. Log in and type <code>/reload</code>.',
    enableNote: 'Type <code>/flk</code> to see the addon version. Settings: Esc → Options → AddOns → ForeverLink, or <code>/flk settings</code>. The in-game picture guide opens at login until you finish it.',
    art: 'AddOns',
    client: 'Install the <em>ForeverLink client</em>',
    clientLine: 'Addons can’t go online, so the client passes your data to your AI. Installed the addon with the client? Skip this.',
    clientAction: 'Install steps',
    connect: 'Add ForeverLink <em>in ChatGPT</em>',
    connectLine: 'Then approve the connection on the computer you play on. Other AI apps work too.',
    connectAction: 'How to add it',
    voice: 'Turn on Voice <em>and ask</em>',
    voiceLine: 'Start a new chat, type <code>@</code> and pick ForeverLink, then tap the Voice button next to the message box.',
    voiceAction: 'Watch the demo',
  },
  zh: {
    link: '下载插件',
    title: 'ForeverLink <em>插件</em>',
    line: '目前只支持《魔兽世界：无限》。',
    get: '下载<em>插件</em>',
    getLine: '推荐用 ForeverLink 客户端安装，插件会一起装好。',
    sites: '也可以从插件网站下载，游戏版本选 <strong>Forever</strong>。',
    manual: '手动安装',
    manualLines: releases => [
      `从 <a href="${releases}">GitHub Releases</a> 下载 <strong>ForeverLink-v…-forever.zip</strong>，解压到 AddOns 文件夹，确保 <code>ForeverLink</code> 文件夹里有 <code>ForeverLink.toc</code>。`,
      'Windows：<code>C:\\Program Files (x86)\\World of Warcraft\\_forever_\\Interface\\AddOns\\ForeverLink\\</code>',
      'Mac：<code>/Applications/World of Warcraft/_forever_/Interface/AddOns/ForeverLink/</code>',
    ],
    enable: '在游戏里<em>启用插件</em>',
    enableLine: '在角色选择界面点「插件」，勾选 <strong>ForeverLink</strong>。进入游戏后输入 <code>/reload</code>。',
    enableNote: '输入 <code>/flk</code> 会显示插件版本。设置在 Esc →「选项」→「插件」→ ForeverLink，或输入 <code>/flk settings</code>。登录时会打开游戏内图文教程，看完就不再弹出。',
    art: '插件',
    client: '安装 <em>ForeverLink 客户端</em>',
    clientLine: '插件不能联网，要靠客户端把数据交给 AI。用客户端装的插件，可以跳过这步。',
    clientAction: '安装步骤',
    connect: '在 ChatGPT 里<em>添加 ForeverLink</em>',
    connectLine: '添加后，在玩游戏的电脑上批准连接。也可以用其他 AI 应用。',
    connectAction: '查看添加步骤',
    voice: '打开语音，<em>边玩边问</em>',
    voiceLine: '新开对话，输入 <code>@</code> 选 ForeverLink，再点输入框旁的语音按钮。',
    voiceAction: '看演示视频',
  },
}
// A drawn AddOns list: synthetic rows, no real addon names.
const addonArt = a => `<div class="addon-art" aria-hidden="true">
    <div class="addon-window"><strong>${a.art}</strong>
      <span class="addon-row on"><i></i>ForeverLink</span>
      <span class="addon-row"><i></i><b></b></span>
      <span class="addon-row"><i></i><b class="short"></b></span>
    </div>
    <span class="addon-chat">/reload</span>
  </div>`

const arrowLink = (href, label) => `<a class="host-link" href="${href}">${label} <span aria-hidden="true">→</span></a>`

export function addonFlow(lang, {home, downloads, glyphs, sites, releases, labels}) {
  const a = addonCopy[lang]
  const get = `<div class="addon-get"><a class="btn gold" href="${downloads.windows}">${glyphs.windows}<span>${labels.windows}</span></a><a class="btn ghost" href="${downloads.mac}">${glyphs.mac}<span>${labels.mac}</span></a></div>`
  const siteCard = `<div class="card addon-card">
    <p>${a.sites}</p>
    <ul class="addon-sites">${sites.map(({id, name, href}) => `<li><a href="${href}" rel="noopener"><img src="/guide/addon-${id}.webp" width="36" height="36" alt="" loading="lazy"><span>${name}<i aria-hidden="true"> ↗</i></span></a></li>`).join('')}</ul>
    ${disclosure(a.manual, a.manualLines(releases))}
  </div>`
  const scene = (id, href, mac) => `<a class="addon-scene" href="${href}" tabindex="-1" aria-hidden="true"><span class="scene scene-${id}"><img src="/guide/${id}-${lang}.webp"${mac ? ` data-mac="/guide/mac1-${lang}.webp"` : ''} width="1024" height="512" alt="" loading="lazy"></span></a>`
  const voice = `<a class="addon-voice" href="${home}" tabindex="-1" aria-hidden="true"><img src="/media/hero-voice-${lang}.webp" width="720" height="960" alt="" loading="lazy"><span class="addon-play"><svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.86l10.6-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z"/></svg></span></a>`
  return `<section class="guide-step addon-flow" id="addon">
    <div class="addon-head"><h2>${a.title}</h2><p>${a.line}</p></div>
    ${block({title: a.get, line: a.getLine, aside: get, visual: siteCard})}
    ${block({title: a.enable, line: a.enableLine, aside: `<p class="block-note">${a.enableNote}</p>`, visual: addonArt(a)})}
    ${block({title: a.client, line: a.clientLine, aside: arrowLink('#install', a.clientAction), visual: scene('download', '#install', true)})}
    ${block({title: a.connect, line: a.connectLine, aside: arrowLink('#app-chatgpt', a.connectAction), visual: scene('chatgpt', '#app-chatgpt')})}
    ${block({title: a.voice, line: a.voiceLine, aside: arrowLink(home, a.voiceAction), visual: voice, cls: 'addon-last'})}
  </section>`
}

export const guideCopy = {
  en: {
    title: 'ForeverLink setup guide',
    heading: 'ForeverLink <em>setup guide</em>',
    description: 'Install the helper, add ForeverLink to your AI, and approve access on the computer where you play. Your assistant gets read-only access to your WoW Forever character.',
    armory: 'No install? Try the Armory',
    hosting: 'Self-host or run locally',
    links: ['Install', 'Connect', 'Ask'],
    os: 'Operating system',
    install: 'Install <em>ForeverLink</em>',
    windows: 'Open <strong>ForeverLinkSetup.exe</strong>. If SmartScreen appears, click <strong>More info</strong> → <strong>Run anyway</strong>.',
    windowsButton: 'Download ForeverLinkSetup.exe',
    windowsArt: 'Windows SmartScreen highlights More info and Run anyway',
    mac: 'Press <strong>⌘ Space</strong> to find Terminal. Open it, paste this command and press <strong>Return</strong>.',
    macArt: 'Spotlight search shows how to open Terminal',
    restart: 'If WoW was open during setup, quit it completely and reopen it. Then log in to the character you want to connect and type <code>/reload</code>.',
    craft: 'Using my known recipes and materials, what should I craft and how many should I post based on today’s prices and recent sales?',
    stuck: 'Stuck?',
    trouble: ['Character missing? Log in to the character you want to connect and type <code>/reload</code>.',
      'No character data? Turn on the ForeverLink connector in the chat, or type <code>/flk guide</code> in WoW.'],
    pictures: {chatgpt: 'ChatGPT setup with the server URL, Create, Install and Connect highlighted'},
  },
  zh: {
    title: 'ForeverLink 新手教程',
    heading: 'ForeverLink <em>新手教程</em>',
    description: '先安装 ForeverLink 客户端，再把 ForeverLink 加到 AI，最后在玩游戏的电脑上批准。AI 只能读取你的《魔兽世界：无限》角色数据。',
    armory: '暂时不想装？先用英雄榜',
    hosting: '自部署或纯本地',
    links: ['安装', '连接', '提问'],
    os: '操作系统',
    install: '安装 <em>ForeverLink 客户端</em>',
    windows: '打开 <strong>ForeverLinkSetup.exe</strong>。如果弹出安全提示，点<strong>「更多信息」</strong>→<strong>「仍要运行」</strong>。',
    windowsButton: '下载 ForeverLinkSetup.exe',
    windowsArt: 'Windows 安全提示中的「更多信息」和「仍要运行」按钮',
    mac: '按 <strong>⌘ 空格</strong> 搜索并打开「终端」，粘贴命令后按<strong>回车</strong>。',
    macArt: '在 Spotlight 中搜索并打开「终端」',
    restart: '如果安装时游戏开着，请完全退出再重开。然后登录要连接的角色，输入 <code>/reload</code>。',
    craft: '结合我会的配方、手头的材料和拍卖行的价格与销量，今天该做什么、挂多少？',
    stuck: '卡住了？',
    trouble: ['没找到角色？登录要连接的角色，输入 <code>/reload</code>。',
      '回答里没有角色数据？在对话里启用 ForeverLink，或在游戏里输入 <code>/flk guide</code>。'],
    pictures: {
      chatgpt: 'ChatGPT 添加页面，标出服务器地址、创建、安装和连接按钮',
      doubao: '豆包电脑版的自定义连接器表单和「去授权」按钮',
      kimi: 'Kimi 工作依次展示创建插件、发送提示词和安装 ForeverLink',
    },
  },
}

export function guideBody(t, {ids, mcpUrl, appHref, logos, feedback, os = 'windows', addon}) {
  const lang = t.lang === 'en' ? 'en' : 'zh'
  const g = guideCopy[lang]
  const restart = `<p class="block-note">${g.restart}</p>`
  return `<main class="wrap guide">
  <div class="guide-intro"><h1>${g.heading}</h1>
    <nav class="guide-map">${['install', 'guide-assistant', 'guide-ask'].map((id, i) => `<a href="#${id}">${g.links[i]}</a>`).join('')}</nav>
    <p class="quiet-links"><a href="#addon">${addonCopy[lang].link}</a><a href="${t.path}?source=armory#start">${g.armory}</a><a href="${t.path}#hosting">${g.hosting}</a></p></div>
  <section class="guide-step tabs" id="install" role="group" aria-label="${g.os}">
    ${['windows', 'mac'].map(id => `<input class="sr" type="radio" name="os" id="os-${id}"${id === os ? ' checked' : ''}>`).join('')}
    <div class="tablist os"><label for="os-windows">Windows</label><label for="os-mac">Mac</label></div>
    <div class="panels">
      <div class="panel p-windows">${block({tag: 'h2', title: g.install, line: g.windows, aside: `<a class="btn gold" href="/download/windows">${g.windowsButton}</a>${restart}`, visual: `<div class="smartscreen-art"><img src="/guide/install-${lang}.webp" width="1024" height="512" alt="${g.windowsArt}"></div>`})}</div>
      <div class="panel p-mac">${block({tag: 'h2', title: g.install, line: g.mac, aside: copyValue(lang, 'mac', macCommand, 'guide-code') + restart, visual: `<div class="shot">${guideShot('mac1', lang, g.macArt)}</div>`})}</div>
    </div>
  </section>
  <section class="guide-step" id="guide-assistant">
    ${connectFlow(t, {ids, logos, appHref, mcpUrl, tag: 'h2', guide: true})}
    ${disclosure(lang === 'en' ? 'Using a different app?' : '用的是其他应用？', [otherAssistants[lang]])}
  </section>
  <section class="guide-step" id="guide-ask">
    ${askBlock(lang, {tag: 'h2', chips: [firstQuestion[lang], g.craft]})}
  </section>
  ${addonFlow(lang, {home: t.path, ...addon})}
  <section class="guide-step" id="guide-trouble">
    ${disclosure(g.stuck, g.trouble)}
    <p class="note">${feedback}</p>
  </section>
</main>`
}
