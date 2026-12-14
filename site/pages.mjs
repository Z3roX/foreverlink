// Pages for wowforeverlink.com. Content is author-written HTML; nothing here comes from a request.
import {css} from './style.mjs'
import {player, playerScript} from './player.mjs'
import {appRequirement, askBlock, auctionQuestion, block, chatgptSetup, claudeFallback, claudeSteps, connectFlow, copyValue, disclosure, guideBody, guideCopy, macCommand, otherAssistants, remoteAssistantSteps, voiceSteps} from './guide.mjs'

export const SITE = 'https://wowforeverlink.com'
export const CLOUD = 'https://mcp.wowforeverlink.com'
export const MCP_URL = CLOUD + '/mcp'
export const DOWNLOAD_START = {windows: '/download/windows/start', mac: '/download/mac/start'}
// Game icons come from Wowhead's icon CDN, as in the README diagrams; they are not stored in this repository.
export const ICON_CDN = 'https://wow.zamimg.com'
const ICON = CLOUD + '/icon.png'
const REPO = 'https://github.com/hubeiqiao/foreverlink'
const issueLink = `<a href="${REPO}/issues">GitHub</a>`
const xProfile = 'https://x.com/hubeiqiao'
const feedback = {
  en: `Questions or bugs? Open an issue on ${issueLink} or message <a href="${xProfile}">@hubeiqiao on X</a>.`,
  zh: `有问题欢迎反馈：在 ${issueLink} 提 issue，或在 <a href="${xProfile}">X 上找 @hubeiqiao</a>。`,
}
const CF = 'https://www.curseforge.com/wow/addons/'
// Addon sites: each logo is that site's own mark, stored in site/public/guide (never hotlinked).
const ADDON = {
  curseforge: CF + 'foreverlink',
  wago: 'https://addons.wago.io/addons/foreverlink',
  wowinterface: 'https://www.wowinterface.com/downloads/info27374-ForeverLink.html',
}
const addonSites = [['curseforge', 'CurseForge'], ['wago', 'Wago'], ['wowinterface', 'WoWInterface']]
export const APPS = {
  chatgpt: 'https://chatgpt.com/plugins',
  claude: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ForeverLink&connectorUrl=${encodeURIComponent(MCP_URL)}`,
  gemini: 'https://gemini.google.com/',
  grok: 'https://grok.com/connectors',
  perplexity: 'https://www.perplexity.ai/',
  lechat: 'https://chat.mistral.ai/',
  workbuddy: 'https://www.workbuddy.cn/',
  doubao: 'https://www.doubao.com/download/desktop', qwen: 'https://qwenwork.cn/', kimi: 'https://www.kimi.com/products/download',
}
const appHref = id => APPS[id].replaceAll('&', '&amp;')
// Assistant logos, as on joespeaking.com/mcp: ChatGPT and Claude inline (they follow the text color), the rest from site/public/logos.
const svgLogo = (d, color) => `<svg class="logo-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"${color ? ` style="color:${color}"` : ''}><path fill="currentColor" d="${d}"/></svg>`
const LOGOS = {
  chatgpt: svgLogo('M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z'),
  claude: svgLogo('m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z', '#d97757'),
  // Simplified marks drawn for this site, inline so the CSP needs no new image hosts.
  gemini: svgLogo('M12 1.5c.5 5.6 4.9 10 10.5 10.5-5.6.5-10 4.9-10.5 10.5-.5-5.6-4.9-10-10.5-10.5C7.1 11.5 11.5 7.1 12 1.5Z', '#7ea4f6'),
  grok: '<svg class="logo-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M17.7 7.6A7 7 0 1 0 16.2 17.7M4.5 19.5 19.5 4.5"/></svg>',
  perplexity: '<svg class="logo-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#22b8cd" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M5 3.5l7 5.5 7-5.5V9H5V3.5ZM5 9v7.5l7-7.5 7 7.5V9M8 13v8l4-4 4 4v-8"/></svg>',
  lechat: '<svg class="logo-svg" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#ffd800" d="M3 3h4v3.6H3zM17 3h4v3.6h-4z"/><path fill="#ffaf00" d="M3 6.6h7.5v3.6H3zM13.5 6.6H21v3.6h-7.5z"/><path fill="#ff8205" d="M3 10.2h18v3.6H3z"/><path fill="#fa500f" d="M3 13.8h4v3.6H3zM10 13.8h4v3.6h-4zM17 13.8h4v3.6h-4z"/><path fill="#e10500" d="M1 17.4h8v3.6H1zM15 17.4h8v3.6h-8z"/></svg>',
  workbuddy: '<img class="logo-img" loading="lazy" src="/logos/workbuddy.svg" alt="" width="20" height="20">',
  doubao: '<img class="logo-img" loading="lazy" src="/logos/doubao.png" alt="" width="20" height="20">',
  qwen: '<img class="logo-img" loading="lazy" src="/logos/qwenwork.png" alt="" width="20" height="20">',
  kimi: '<img class="logo-img" loading="lazy" src="/logos/kimi.png" alt="" width="20" height="20">',
}
const tile = name =>
  `<i class="tile"><span><img src="${ICON_CDN}/images/wow/icons/large/${name}.jpg" alt="" width="56" height="56" loading="lazy"></span></i>`
const workbuddyConfig = `{"mcpServers": {"foreverlink": {"type": "http", "url": "${MCP_URL}"}}}`
const kimiMessage = `把远程 MCP 服务器 ${MCP_URL} 做成个人插件。id 用 foreverlink，显示名称用 ForeverLink。服务器使用标准 MCP OAuth 登录，不要设置 token 或 header。验证通过后，把它注册到我的个人插件市场。`
const copyScript = `
function copySelection(value) {
  const selection = window.getSelection()
  const previous = Array.from({length: selection.rangeCount}, (_, i) => selection.getRangeAt(i))
  const range = document.createRange()
  range.selectNodeContents(value)
  selection.removeAllRanges()
  selection.addRange(range)
  try {
    if (!document.execCommand('copy')) return false
  } catch {
    return false
  }
  // Restore the previous selection only on success. Otherwise leave the value ready for manual copy.
  selection.removeAllRanges()
  previous.forEach(range => selection.addRange(range))
  return true
}

for (const button of document.querySelectorAll('.copy-button')) {
  const value = button.previousElementSibling
  const label = button.firstElementChild
  const idle = label.textContent
  let reset
  button.addEventListener('click', async () => {
    let copied = true
    try {
      await navigator.clipboard.writeText(value.textContent)
    } catch {
      copied = copySelection(value)
    }
    label.textContent = copied ? button.dataset.copied : document.documentElement.lang.startsWith('zh') ? '已选中' : 'Selected'
    clearTimeout(reset)
    reset = setTimeout(() => { label.textContent = idle }, 1500)
  })
  button.hidden = false
}
`

const setupScript = `
// Following the voice setup link must also select ChatGPT in the assistant picker.
const chatgpt = document.getElementById('app-chatgpt')
if (location.hash === '#app-chatgpt') chatgpt.checked = true
for (const link of document.querySelectorAll('a[href="#app-chatgpt"]')) link.addEventListener('click', () => { chatgpt.checked = true })

const platform = navigator.userAgentData?.platform || navigator.platform
const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
const os = mobile ? null : /^win/i.test(platform) ? 'windows'
  : /^mac/i.test(platform) && navigator.maxTouchPoints < 2 ? 'mac' : null
`

const platformScript = setupScript + playerScript + `
const actions = document.querySelector('.hero-actions')
const primary = actions.querySelector('.download-primary')
const alternatives = [...actions.querySelectorAll('[data-download-os]')]

function selectOS(os) {
  primary.href = alternatives.find(link => link.dataset.downloadOs === os).href
  primary.replaceChildren(actions.querySelector('template[data-os="' + os + '"]').content.cloneNode(true))
  for (const link of alternatives) link.hidden = link.dataset.downloadOs === os
  actions.querySelector('.download-links').hidden = false
  actions.querySelector('.download-note').hidden = true
}

if (os) selectOS(os)
if (os === 'mac') {
  const install = document.querySelector('.scene-download img')
  install.src = install.dataset.mac
}
const hosting = document.querySelector('#hosting details')
function openHosting() {
  if (location.hash === '#hosting') hosting.open = true
}
openHosting()
window.addEventListener('hashchange', openHosting)
`

const guidePlatformScript = setupScript + `
if (os === 'mac' && !new URLSearchParams(location.search).has('os')) document.getElementById('os-mac').checked = true
if (os === 'mac') for (const install of document.querySelectorAll('.scene-download img[data-mac]')) install.src = install.dataset.mac
` + playerScript

export function scriptsFor(path) {
  if (path === '/' || path === '/zh') return [copyScript, platformScript]
  if (path === '/guide' || path === '/zh/guide') return [copyScript, guidePlatformScript]
  if (path === DOWNLOAD_START.mac || path === '/zh' + DOWNLOAD_START.mac) return [copyScript]
  return []
}

const englishAppNames = {chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', grok: 'Grok', perplexity: 'Perplexity', lechat: 'Le Chat by Mistral'}
const englishAppIds = Object.keys(englishAppNames)
const setupIds = {en: englishAppIds, zh: ['doubao', 'qwen', 'kimi', 'chatgpt', 'claude', 'gemini', 'grok', 'perplexity', 'lechat', 'workbuddy']}

const en = {
  lang: 'en', path: '/', other: {path: '/zh', label: '中文', lang: 'zh-CN'},
  title: 'ForeverLink: ChatGPT and Claude for your WoW Forever character',
  description: 'ForeverLink lets ChatGPT, Claude and other AI apps read your WoW Forever character to plan gold, review boss fights and prep for raids. Free, open source, read-only.',
  definition: 'ForeverLink is a free, open-source WoW Forever addon and desktop client. It gives ChatGPT, Claude and other AI apps read-only access to your character’s gear, bags, gold, quests and professions.',
  nav: [['/guide#addon', 'Get the addon'], ['/guide', 'Guide'], ['#hosting', 'Self-host'], ['#faq', 'FAQ']],
  navCta: 'Connect',
  guideLink: ['/guide', 'Follow the picture guide'],
  h1: '<span>Ask ChatGPT about</span> <em>your character</em>',
  lead: 'Type or talk while you play <span class="game-title">WoW Forever</span>.',
  journey: ['Install the ForeverLink client', 'Add ForeverLink to your AI app', 'Ask about your character'],
  download: {
    guide: 'Setup guide', windows: 'Download for Windows', mac: 'Install on Mac',
    alternate: {windows: 'On Windows?', mac: 'On a Mac?'},
    note: 'Install on the Windows PC or Mac you play on.',
    title: {windows: 'Install ForeverLink on Windows', mac: 'Install ForeverLink on macOS'},
    pageTitle: {windows: 'ForeverLink for Windows: download ForeverLinkSetup.exe', mac: 'ForeverLink for Mac: install the client in Terminal'},
    pageDescription: {
      windows: 'Download ForeverLinkSetup.exe, the free ForeverLink client for Windows that lets ChatGPT and Claude read your WoW Forever character.',
      mac: 'Install the free ForeverLink client on the Mac you play WoW Forever on: one Terminal command downloads the installer and checks its SHA-256.',
    },
    open: 'Open <strong>ForeverLinkSetup.exe</strong> from your downloads.',
    smartScreen: 'If Windows shows “Windows protected your PC,” choose <strong>More info</strong> → <strong>Run anyway</strong>.',
    smartScreenAlt: 'Windows SmartScreen shows the More info and Run anyway controls.',
    paste: 'Open Terminal: press <strong>Command+Space</strong>, type <strong>Terminal</strong>, press <strong>Return</strong>. Paste this command and press Return.',
    restart: 'If WoW was open during setup, quit it completely and reopen it. Then log in to the character you want to connect and type <code>/reload</code>.',
    next: 'Setup opens the AI choice automatically. Connect an AI within 7 days of installing.',
    choose: 'Choose your AI', retry: 'Download didn’t start? Try again',
  },
  appNames: englishAppNames,
  answers: [
    ['ability_marksmanship', 'Boss fight review', 'How did my last boss fight go?'],
    ['spell_holy_rune', 'Raid review', 'How did my raid do on the last boss?'],
    ['inv_chest_plate04', 'Gear', 'What are my best upgrades, and where do I get them?'],
    ['inv_misc_coin_01', 'Gold', 'Where did I earn the most gold per hour this week?'],
    ['inv_scroll_03', 'Quests and attunements', 'Which quests can I turn in now, and what’s next?'],
    ['inv_misc_head_dragon_01', 'Raid readiness', 'Am I ready for Onyxia’s Lair tonight?'],
    ['trade_engraving', 'Professions', guideCopy.en.craft],
    ['inv_misc_coin_02', 'Auctions', 'Should I relist or undercut any of my auctions?'],
  ],
  addonLink: 'Download the addon',
  voice: {
    title: '<span>Play with</span> <em>ChatGPT Voice</em>',
    line: 'Ask out loud while you play. ChatGPT Voice checks your real gold and works out how many hours of Maraudon still stand between you and the epic mount.',
  },
  connectTitle: 'Choose <em>your app</em>',
  armory: ['No install? Use the Armory', [
    'Add ForeverLink to your AI as above.',
    'On the consent page, choose <strong>No addon? Use your Armory character</strong>.',
    'Find your character by name and surname, then <strong>Allow read access</strong>. Ask “Which of my gear has no enchant?”',
    'You get gear, talents, stats and professions, updated after you log out.',
  ]],
  urlLabel: 'Server URL',
  open: name => `Open ${name}`,
  fallback: {
    chatgpt: chatgptSetup.en.desktop,
    claude: claudeFallback('en', MCP_URL),
  },
  apps: {
    chatgpt: chatgptSetup.en.steps,
    claude: claudeSteps('en'),
    ...remoteAssistantSteps.en,
  },
  hosting: {
    title: 'Self-host <em>or run locally</em>',
    line: 'Prefer not to use ForeverLink Cloud? Keep your data in your own Cloudflare account or on your computer.',
    self: 'Your own Cloudflare', selfLine: 'Workers Free works.', selfAction: 'Self-hosting in the README',
    local: 'Local only', localLine: 'For Claude Desktop, Claude Code, Codex or Cursor.', localAction: 'Local setup in the README',
  },
  footerNav: [[`${CLOUD}/privacy`, 'Privacy'], [`${REPO}/blob/main/docs/ADDON-GUIDE.md`, 'Addon guide'], [`${CLOUD}/terms`, 'Terms'], [`${CLOUD}/support`, 'Support'], [REPO, 'GitHub']],
  footer: 'Unofficial fan project by Just Joe Technologies Inc., not affiliated with or endorsed by Blizzard Entertainment.',
  faqTitle: 'Questions',
  faq: [
    ['What is ForeverLink?', 'ForeverLink connects WoW Forever to AI apps. An in-game addon records your own character, the ForeverLink client on your Windows PC or Mac passes it on, and an MCP connector lets ChatGPT, Claude, Gemini, Grok and other AI assistants read your gear, bags, gold, quests, professions, auctions and raid readiness. It gives your assistant read-only access to your character.'],
    ['Is it safe? Does it read game memory?', 'ForeverLink has nine read-only tools and one feedback tool. It never changes your character, reads game memory, presses keys, trades or posts auctions. Addons can’t reach the internet, so the open-source ForeverLink client passes on the log and SavedVariables files the game writes, like WeakAuras Companion or the Warcraft Logs uploader. Other players are kept only for your own group’s boss fights, for 14 days, never public. Every release publishes SHA-256 checksums and GitHub build provenance, and Windows warns about it only because the file is not paid-signed. <a href="https://github.com/hubeiqiao/foreverlink/blob/main/docs/WINDOWS.md">Windows details</a> · <a href="https://github.com/hubeiqiao/foreverlink/blob/main/docs/MACOS.md">Mac details</a>, including how to verify and uninstall.'],
    ['Where is my data stored?', `Only your latest snapshot is kept, on ForeverLink Cloud on Cloudflare, and deleted 90 days after your last upload. You can also self-host or run everything on your computer. <a href="${CLOUD}/privacy">Privacy policy</a>.`],
    ['Can it get my account banned?', 'ForeverLink can’t speak for Blizzard. Here is what it does: the addon uses only the standard WoW addon API, like any addon on CurseForge, and the ForeverLink client only reads files the game writes to disk. It doesn’t read game memory, inject code, press keys or play for you.'],
    ['Does it work with Claude?', 'Yes. Upload the ForeverLink plugin in Claude, or add the server URL as a custom connector. It also works with ChatGPT on a paid plan, Gemini, Grok, Perplexity and Le Chat.'],
    ['Is ForeverLink free?', 'Yes. ForeverLink Cloud is free and the code is MIT licensed.'],
    ['Is ForeverLink official?', 'No. It is an unofficial fan project by Just Joe Technologies Inc., not affiliated with or endorsed by Blizzard Entertainment.'],
  ],
}

const zh = {
  lang: 'zh-CN', path: '/zh', other: {path: '/', label: 'EN', lang: 'en'},
  title: 'ForeverLink：《魔兽世界：无限》AI 插件，让 ChatGPT、豆包读懂你的角色',
  description: 'ForeverLink 是免费开源的《魔兽世界：无限》插件和客户端，让 ChatGPT、豆包、Kimi 工作、Claude 根据你的角色数据规划赚金币、复盘首领战、准备团本。只读，近实时。',
  definition: 'ForeverLink 是免费开源的《魔兽世界：无限》插件和桌面客户端，让 ChatGPT、豆包、Claude 等 AI 应用只读访问你角色的装备、背包、金币、任务和专业技能。',
  nav: [['/zh/guide#addon', '下载插件'], ['/zh/guide', '教程'], ['#hosting', '自部署'], ['#faq', '问答']],
  navCta: '连接',
  guideLink: ['/zh/guide', '查看图文教程'],
  h1: '<span>边玩边问</span> <em>ChatGPT</em>',
  lead: '打字或说话，就能查你在<span class="game-title">《魔兽世界：无限》</span>里的装备、声望和金币。',
  journey: ['安装 ForeverLink 客户端', '在 AI 应用里添加 ForeverLink', '问问你的角色'],
  download: {
    guide: '查看安装教程', guideLink: '安装教程', windows: '下载 Windows 版', mac: '在 Mac 上安装',
    alternate: {windows: '用 Windows？', mac: '用 Mac？'},
    note: '请在玩游戏的 Windows 电脑或 Mac 上安装。',
    title: {windows: '在 Windows 上安装 ForeverLink', mac: '在 macOS 上安装 ForeverLink'},
    pageTitle: {windows: 'ForeverLink Windows 版下载：ForeverLinkSetup.exe', mac: 'ForeverLink Mac 版：在终端安装 ForeverLink 客户端'},
    pageDescription: {
      windows: '下载 ForeverLinkSetup.exe，免费的 ForeverLink 客户端 Windows 版，让 ChatGPT、豆包读取你的《魔兽世界：无限》角色。',
      mac: '在玩《魔兽世界：无限》的 Mac 上安装免费的 ForeverLink 客户端：一行终端命令下载安装程序并校验 SHA-256。',
    },
    open: '在下载文件夹中打开 <strong>ForeverLinkSetup.exe</strong>。',
    smartScreen: '如果出现蓝色的「Windows 已保护你的电脑」提示，点<strong>「更多信息」</strong> → <strong>「仍要运行」</strong>。',
    smartScreenAlt: 'Windows 安全提示中的「更多信息」和「仍要运行」按钮。',
    paste: '打开「终端」：按 <strong>Command+空格</strong>，输入「终端」并回车。粘贴这行命令，再按回车。',
    restart: '如果安装时游戏开着，请完全退出再重开。然后登录要连接的角色，输入 <code>/reload</code>。',
    next: '安装程序会自动打开 AI 选择页面。请在安装后的 7 天内连接一个 AI 应用。',
    choose: '选择你的 AI', retry: '下载没开始？点此重试',
  },
  appNames: {chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', grok: 'Grok', perplexity: 'Perplexity', lechat: 'Le Chat by Mistral', workbuddy: 'WorkBuddy', doubao: '豆包', qwen: '千问办公', kimi: 'Kimi 工作'},
  answers: [
    ['ability_marksmanship', '首领战复盘', '我上一场首领战打得怎么样？'],
    ['spell_holy_rune', '团队复盘', '上一个首领我们团打得怎么样？'],
    ['inv_chest_plate04', '装备', '现在最值得换的装备是什么，去哪拿？'],
    ['inv_misc_coin_01', '金币', '这周在哪刷金每小时最多？'],
    ['inv_scroll_03', '任务和开门', '哪些任务现在能交，接下来做什么？'],
    ['inv_misc_head_dragon_01', '团本准备', '今晚打奥妮克希亚，我还差什么？'],
    ['trade_engraving', '专业技能', guideCopy.zh.craft],
    ['inv_misc_coin_02', '拍卖行', '我挂的拍卖要不要压价或重新上架？'],
  ],
  addonLink: '下载插件',
  voice: {
    title: '<span>用语音问</span> <em>ChatGPT</em>',
    line: '边玩边开口问，ChatGPT 看你的真实金币，算出今天还差多少、刷几个小时能拿到千金马。',
  },
  connectTitle: '选择你用的 <em>AI 应用</em>',
  armory: ['暂时不想装？用英雄榜', [
    '按上面的步骤把 ForeverLink 加到 AI。',
    '在授权页选<strong>「没装插件？使用英雄榜角色」</strong>。',
    '输入名字和姓氏找到角色，再点<strong>「允许读取」</strong>。试着问「我哪几件装备没附魔？」',
    '能读到装备、天赋、属性和专业技能，下线后更新。',
  ]],
  urlLabel: '服务器地址',
  open: name => /^\p{Script=Han}/u.test(name) ? `打开${name}` : `打开 ${name}`,
  fallback: {
    chatgpt: chatgptSetup.zh.desktop,
    claude: claudeFallback('zh', MCP_URL),
  },
  apps: {
    chatgpt: chatgptSetup.zh.steps,
    claude: claudeSteps('zh'),
    ...remoteAssistantSteps.zh,
    workbuddy: [
      '「专家·技能·连接器」→「自定义连接器」→「添加 MCP」，粘贴后「保存」：' + copyValue('zh', 'json', workbuddyConfig, 'pre'),
      '点「信任」，再点「连接」。授权完成后，连接器会亮绿点。',
    ],
    doubao: [
      '「插件·技能·伙伴」→「添加」→「新建自定义连接器」。',
      `填写连接器名称，例如：<br>${copyValue('zh', 'name', 'ForeverLink')}<br>传输类型选 HTTP，粘贴服务器地址，再点「保存」。`,
      '点「去授权」打开 ForeverLink 授权页。授权后，在「工作」模式里提问。',
    ],
    qwen: [
      '「扩展」→「连接器」→「添加」→「手动填写配置」。',
      `类型 Streamable HTTP，填写名称（例如 ${copyValue('zh', 'name', 'foreverlink')}），粘贴服务器地址，「添加」。`,
      '完成下方的授权步骤后，在「已安装 → 自定义」里打开连接器的开关。',
    ],
    kimi: [
      '在 Kimi 工作新建任务，输入 <code>/plugin</code>，选「创建插件」。',
      '发送：' + copyValue('zh', 'kimi', kimiMessage, 'pre'),
      '「插件」→「个人」→ ForeverLink →「安装」发起连接。授权后跳到 <code>127.0.0.1</code> 是正常的。',
    ],
  },
  hosting: {
    title: '自部署<em>或纯本地</em>',
    line: '不想用 ForeverLink Cloud？数据可以放在你自己的 Cloudflare 账号，或只留在本机。',
    self: '你自己的 Cloudflare', selfLine: 'Workers 免费版即可。', selfAction: '查看 README 自部署步骤',
    local: '纯本地', localLine: '适合 Claude Desktop、Claude Code、Codex 或 Cursor。', localAction: '查看本地配置和命令',
  },
  footerNav: [['/zh/privacy', '隐私政策'], [`${REPO}/blob/main/docs/ADDON-GUIDE.zh-CN.md`, '插件指南'], ['/zh/terms', '服务条款'], ['/zh/support', '帮助'], [REPO, 'GitHub']],
  footer: 'Just Joe Technologies Inc. 的非官方玩家项目，与暴雪娱乐无关，也未获其认可。',
  faqTitle: '常见问题',
  faq: [
    ['ForeverLink 是什么？', 'ForeverLink 把《魔兽世界：无限》和 AI 应用连起来：游戏插件记录你自己的角色，电脑上的 ForeverLink 客户端负责转交，MCP 连接器让豆包、Kimi 工作、ChatGPT、Claude 等 AI 助手读取你的装备、背包、金币、任务、专业技能、拍卖行和团本准备。助手对角色数据的访问是只读的。'],
    ['安全吗？会读取游戏内存吗？', 'ForeverLink 有 9 个只读工具和 1 个反馈工具。它不会改变你的角色，不读游戏内存，不模拟按键，不交易，也不上架拍卖。游戏插件不能联网，所以由开源的 ForeverLink 客户端转交游戏自己写到硬盘的日志和 SavedVariables 文件，和 WeakAuras Companion、Warcraft Logs 上传器一样。其他玩家只保留你自己队伍在首领战中的记录，存 14 天，从不公开。每个版本都公布 SHA-256 校验值和 GitHub 构建来源证明；Windows 弹出提示只是因为没有买付费签名。<a href="https://github.com/hubeiqiao/foreverlink/blob/main/docs/WINDOWS.md">Windows 说明</a> · <a href="https://github.com/hubeiqiao/foreverlink/blob/main/docs/MACOS.md">Mac 说明</a>，包括怎么校验和卸载。'],
    ['数据存在哪里？', '只保留最新一份角色快照，存在 Cloudflare 上的 ForeverLink Cloud，最后一次上传 90 天后删除。你也可以部署到自己的 Cloudflare 账号，或者完全在本机运行。<a href="/zh/privacy">隐私政策</a>。'],
    ['会不会被封号？', 'ForeverLink 无法代表暴雪表态。它做的事情是：插件只用标准的魔兽世界插件接口，和 CurseForge 上的其他插件一样；ForeverLink 客户端只读取游戏自己写到硬盘的文件。它不读游戏内存，不注入代码，不模拟按键，也不替你玩。'],
    ['能用 Claude 吗？', '能。在 Claude 上传 ForeverLink 插件，或把服务器地址添加为自定义连接器。豆包、Kimi 工作、千问办公、WorkBuddy、付费版 ChatGPT、Gemini、Grok、Perplexity 和 Le Chat 也都能用。'],
    ['ForeverLink 免费吗？', '免费。ForeverLink Cloud 不收费，代码采用 MIT 许可证开源。'],
    ['ForeverLink 是官方的吗？', '不是。它是 Just Joe Technologies Inc. 的非官方玩家项目，与暴雪娱乐无关，也未获其认可。'],
  ],
}

// Entity graph for search and AI answer engines. Every sameAs URL is a live ForeverLink listing.
export const SUPPORT_EMAIL = 'support@wowforeverlink.com'
export const SAME_AS = [REPO, ADDON.curseforge, ADDON.wago, ADDON.wowinterface,
  'https://registry.modelcontextprotocol.io/v0/servers?search=io.github.hubeiqiao/foreverlink',
  'https://glama.ai/mcp/connectors/io.github.hubeiqiao/foreverlink']
const ld = t => {
  const graph = [
    {'@type': 'Organization', '@id': `${SITE}/#org`, name: 'ForeverLink', url: `${SITE}/`, logo: ICON, sameAs: SAME_AS,
      email: SUPPORT_EMAIL, contactPoint: {'@type': 'ContactPoint', contactType: 'customer support', email: SUPPORT_EMAIL, availableLanguage: ['en', 'zh-CN']},
      parentOrganization: {'@type': 'Organization', name: 'Just Joe Technologies Inc.'}},
    {'@type': 'WebSite', '@id': `${SITE}/#website`, name: 'ForeverLink', url: `${SITE}/`, inLanguage: ['en', 'zh-CN'], publisher: {'@id': `${SITE}/#org`}},
    {'@type': 'SoftwareApplication', '@id': `${SITE}/#app`, name: 'ForeverLink', url: `${SITE}${t.path}`, description: t.description,
      applicationCategory: 'GameApplication', applicationSubCategory: 'World of Warcraft addon and MCP connector', operatingSystem: 'Windows, macOS',
      offers: {'@type': 'Offer', price: '0', priceCurrency: 'USD'}, isAccessibleForFree: true, license: `${REPO}/blob/main/LICENSE`,
      downloadUrl: [`${SITE}/download/windows`, `${SITE}/download/mac`], installUrl: `${SITE}${t.guideLink[0]}`,
      inLanguage: t.lang, image: `${SITE}/hero.jpg`, publisher: {'@id': `${SITE}/#org`},
      about: {'@type': 'VideoGame', name: 'WoW Forever', alternateName: '魔兽世界：无限'},
      sameAs: SAME_AS, featureList: t.answers.map(([, label]) => label)},
    {'@type': 'FAQPage', '@id': `${SITE}${t.path}#faq`, inLanguage: t.lang,
      mainEntity: t.faq.map(([q, a]) => ({'@type': 'Question', name: q, acceptedAnswer: {'@type': 'Answer', text: a}}))},
  ]
  return JSON.stringify({'@context': 'https://schema.org', '@graph': graph}).replaceAll('<', '\\u003c')
}

export function page(t, body, {path, alternates = true, refreshDownload = false, noindex = false, preloadImage} = {}) {
  const enPath = t.lang === 'en' ? path : t.other.path
  const zhPath = t.lang === 'en' ? t.other.path : path
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refreshDownload ? '<meta http-equiv="refresh" content="1; url=/download/windows">\n' : ''}<title>${t.title}</title>
<meta name="description" content="${t.description}">
<meta name="theme-color" content="#0c0a08">
<link rel="canonical" href="${SITE}${path}">
${alternates ? `<link rel="alternate" hreflang="en" href="${SITE}${enPath}">
<link rel="alternate" hreflang="zh-CN" href="${SITE}${zhPath}">
<link rel="alternate" hreflang="x-default" href="${SITE}${enPath}">
` : ''}<link rel="icon" href="${CLOUD}/favicon.png" type="image/png">
<link rel="apple-touch-icon" href="${CLOUD}/apple-touch-icon.png">
<link rel="preload" href="/fonts/cinzel.woff2" as="font" type="font/woff2" crossorigin>
${preloadImage ? `<link rel="preload" href="${preloadImage}" as="image" type="image/webp" fetchpriority="high">\n` : ''}<meta property="og:type" content="website">
<meta property="og:title" content="${t.title}">
<meta property="og:description" content="${t.description}">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:image" content="${SITE}/hero.jpg">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="640">
<meta property="og:image:alt" content="ForeverLink">
<meta property="og:site_name" content="ForeverLink">
<meta property="og:locale" content="${t.lang === 'en' ? 'en_US' : 'zh_CN'}">${alternates ? `\n<meta property="og:locale:alternate" content="${t.lang === 'en' ? 'zh_CN' : 'en_US'}">` : ''}
<meta name="robots" content="${noindex ? 'noindex, follow' : 'index, follow, max-image-preview:large'}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t.title}">
<meta name="twitter:description" content="${t.description}">
<meta name="twitter:image" content="${SITE}/hero.jpg">
<link rel="alternate" type="text/markdown" title="llms.txt" href="${SITE}/llms.txt">
${t.faq ? `<script type="application/ld+json">${ld(t)}</script>\n` : ''}
<style>${css(t.lang === 'en' ? englishAppIds : Object.keys(APPS))}</style>
</head>
<body>
<header class="top"><div class="wrap">
  <a class="brand" href="${t.path}"><img src="${ICON}" alt="" width="26" height="26">ForeverLink</a>
  <nav>${t.nav.map(([href, label]) => `<a class="${href === t.guideLink?.[0] ? 'nav-guide' : 'hide'}" href="${href.startsWith('#') ? t.path + href : href}">${label}</a>`).join('')}<a href="${t.other.path}" hreflang="${t.other.lang}" lang="${t.other.lang}">${t.other.label}</a>${t.navCta ? `<a class="pill" href="${t.path}#connect">${t.navCta}</a>` : ''}</nav>
</div></header>
${body}
<footer><div class="wrap">
  <nav>${t.footerNav.map(([href, label]) => `<a href="${href}">${label}</a>`).join('')}</nav>
  <a class="glama" href="https://glama.ai/mcp/connectors/io.github.hubeiqiao/foreverlink"><img src="https://glama.ai/mcp/connectors/io.github.hubeiqiao/foreverlink/badges/score.svg" alt="ForeverLink MCP connector on Glama" height="20" loading="lazy"></a>
  <p>${t.footer}</p>
</div></footer>
${scriptsFor(path).map(script => `<script>${script}</script>\n`).join('')}</body>
</html>
`
}

const sourceCommands = `git clone ${REPO}.git && cd foreverlink\nnpm ci`
const deployCommands = `${sourceCommands}\nnpm run deploy -- --self-host`

function hosting(t, lang) {
  const h = t.hosting
  const readme = lang === 'en' ? REPO : REPO + '/blob/main/README.zh-CN.md'
  const anchors = lang === 'en'
    ? {self: '#self-hosted-cloudflare-setup', local: '#local-client-setup'}
    : {self: '#自托管-cloudflare-设置', local: '#本地客户端设置'}
  const option = (title, line, kind, commands, anchor, action) => `<article class="card host-option"><h3>${title}</h3><p>${line}</p>${copyValue(lang, kind, commands, 'scroll-pre')}<a class="host-link" href="${readme}${anchor}">${action} →</a></article>`
  return `<section id="hosting"><div class="wrap">
  <details class="advanced"><summary>${h.title}</summary>
  <p class="block-line">${h.line}</p>
  <div class="host-options">${option(h.self, h.selfLine, 'deploy', deployCommands, anchors.self, h.selfAction)}${option(h.local, h.localLine, 'source', sourceCommands, anchors.local, h.localAction)}</div>
  </details>
</div></section>`
}

const windowsGlyph = svgLogo('M2 2h9.4v9.4H2zM12.6 2H22v9.4h-9.4zM2 12.6h9.4V22H2zM12.6 12.6H22V22h-9.4z')
const macGlyph = svgLogo('M17.05 12.3c.03-2.07 1.69-3.08 1.77-3.13-.97-1.42-2.47-1.61-3-1.63-1.26-.13-2.47.75-3.11.75-.65 0-1.64-.74-2.7-.71-1.36.02-2.63.8-3.33 2.01-1.44 2.5-.37 6.18 1.03 8.21.7 1 1.52 2.12 2.59 2.08 1.05-.04 1.45-.68 2.72-.68 1.26 0 1.62.68 2.73.65 1.13-.02 1.85-1.02 2.54-2.03.8-1.16 1.13-2.3 1.15-2.36-.03-.01-2.36-.9-2.39-3.16zM15 6.2c.58-.7.97-1.67.86-2.65-.84.04-1.88.57-2.5 1.26-.54.6-1.02 1.57-.89 2.5.96.07 1.95-.48 2.53-1.11z')
const lineGlyph = path => `<svg class="logo-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`
const guideGlyph = lineGlyph('M12 6v14m0-14C9 4 6 3.5 3 5v14c3-1.5 6-1 9 1m0-14c3-2 6-2.5 9-1v14c-3-1.5-6-1-9 1')

const addonGlyph = lineGlyph('M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17')

function heroActions(download, guide, lang, addonLink) {
  const prefix = lang === 'zh' ? '/zh' : ''
  return `<div class="hero-actions">
    <a class="btn gold download-primary" href="${guide}">${guideGlyph}<span>${download.guide}</span></a>
    <p class="download-note">${download.note}</p>
    <div class="download-links" hidden>
      <a href="${prefix}${DOWNLOAD_START.windows}" data-download-os="windows" hidden>${download.alternate.windows}</a>
      <a href="${prefix}${DOWNLOAD_START.mac}" data-download-os="mac" hidden>${download.alternate.mac}</a>
      <a href="${guide}">${download.guideLink ?? download.guide} <span aria-hidden="true">→</span></a>
    </div>
    <template data-os="windows">${windowsGlyph}<span>${download.windows}</span></template>
    <template data-os="mac">${macGlyph}<span>${download.mac}</span></template>
    <a class="addon-link" href="${guide}#addon">${addonGlyph}${addonLink}</a>
  </div>`
}

function downloadPage(t, os) {
  const lang = t.lang === 'en' ? 'en' : 'zh'
  const {download} = t
  const route = DOWNLOAD_START[os]
  const path = lang === 'en' ? route : '/zh' + route
  const windows = os === 'windows'
  const title = download.title[os]
  const body = `<main class="wrap download-page">
  <header>
    <h1>${title}</h1>
    ${windows ? `<a class="download-retry" href="/download/windows" download>${download.retry}</a>` : ''}
  </header>
  <div class="download-instructions">
    <p>${windows ? download.open : download.paste}</p>
    ${windows ? `<div class="download-warning">
      <p>${download.smartScreen}</p>
      <div class="smartscreen-art"><img src="/guide/install-${lang}.webp" width="1024" height="512" alt="${download.smartScreenAlt}"></div>
    </div>` : copyValue(lang, 'mac', macCommand, 'scroll-pre')}
    <p>${download.restart}</p>
    <div class="download-finish">
      <p>${download.next}</p>
      <a class="btn gold choose-ai" href="${t.path}#connect">${download.choose}<span class="arrow" aria-hidden="true">→</span></a>
    </div>
  </div>
</main>`
  const other = {...t.other, path: lang === 'en' ? '/zh' + route : route}
  // The Windows page refreshes into the installer download, so it stays out of the index.
  return page({...t, title: download.pageTitle[os], description: download.pageDescription[os], other, faq: null}, body, {path, refreshDownload: windows, noindex: windows})
}

export function home(t, source = 'addon') {
  const lang = t.lang === 'en' ? 'en' : 'zh'
  const guidePath = t.guideLink[0]
  const {download, voice} = t
  const [armorySummary, armoryLines] = t.armory
  const journey = [
    {href: guidePath + '#install', image: 'download', icon: 'inv_scroll_03'},
    {href: '#connect', image: 'chatgpt', icon: 'inv_misc_key_03'},
    {href: guidePath + '#guide-ask', icon: 'ability_marksmanship'},
  ]
  const body = `<main>
<section class="hero"><div class="wrap">
  <div class="promise">
    <h1>${t.h1}</h1>
    <p class="sub">${t.lead}</p>
    ${heroActions(download, guidePath, lang, t.addonLink)}
  </div>
  ${player(lang, {hero: true, cls: 'hero-video'})}
</div></section>

<ol class="wrap journey">
  ${journey.map(({href, image, icon}, i) => `<li><a href="${href}">
    ${image ? `<span class="scene scene-${image}"><img src="/guide/${image}-${lang}.webp"${image === 'download' ? ` data-mac="/guide/mac1-${lang}.webp"` : ''} width="1024" height="512" alt="" loading="lazy"></span>`
      : `<span class="scene scene-ask"><span class="question">${auctionQuestion[lang]}</span><span class="linked">✓ ForeverLink</span></span>`}
    <span class="objective">${tile(icon)}<span>${t.journey[i]}</span></span>
  </a></li>`).join('')}
</ol>

<p class="wrap definition">${t.definition}</p>

<section id="voice"><div class="wrap">
  <div class="block voice">
    <div class="block-text">
      <h2 class="block-title">${voice.title}</h2>
      <p class="block-line">${voice.line}</p>
    </div>
    ${player(lang)}
    ${voiceSteps(lang)}
  </div>
</div></section>

<section id="connect"><div class="wrap">
  <h2 class="head">${t.connectTitle}</h2>
  ${connectFlow(t, {ids: setupIds[lang], logos: LOGOS, appHref, mcpUrl: MCP_URL})}
  ${askBlock(lang)}
  <div class="flow-foot">
    ${disclosure(lang === 'en' ? 'Using a different app?' : '用的是其他应用？', [otherAssistants[lang]])}
    ${disclosure(armorySummary, armoryLines, ` id="start"${source === 'armory' ? ' open' : ''}`)}
  </div>
</div></section>

${hosting(t, lang)}

<section id="faq"><div class="wrap narrow">
  <h2 class="head">${t.faqTitle}</h2>
  <div class="faq">${t.faq.map(([q, a]) => `
    <details><summary>${q}</summary><p>${a}</p></details>`).join('')}
  </div>
  <p class="note">${feedback[lang]}</p>
</div></section>
</main>`
  return page(t, body, {path: t.path, preloadImage: `/media/film-${lang}.webp`})
}

function guide(t, otherPath, os) {
  const lang = t.lang === 'en' ? 'en' : 'zh'
  const {title, description} = guideCopy[lang]
  const prefix = lang === 'en' ? '' : '/zh'
  const addon = {
    downloads: {windows: prefix + DOWNLOAD_START.windows, mac: prefix + DOWNLOAD_START.mac},
    glyphs: {windows: windowsGlyph, mac: macGlyph}, labels: t.download, releases: REPO + '/releases/latest',
    sites: addonSites.map(([id, name]) => ({id, name, href: ADDON[id]})),
  }
  const body = guideBody(t, {ids: setupIds[lang], mcpUrl: MCP_URL, appHref, logos: LOGOS, feedback: feedback[lang], os, addon})
  return page({
    lang: t.lang, path: t.path, title, description, footer: t.footer, footerNav: t.footerNav,
    other: {...t.other, path: otherPath}, nav: [], navCta: t.navCta,
  }, body, {path: t.guideLink[0]})
}

// llms.txt (https://llmstxt.org): a plain summary for AI answer engines, built from the same copy as the page.
const plain = html => html
  .replace(/<button type="button" class="copy-button"[^>]*>.*?<\/button>/g, '')
  .replace(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g, (_, href, label) => `${label} (${new URL(href, SITE)})`)
  .replaceAll('<pre>', '\n\n')
  .replace(/<[^>]+>/g, '')
  .replaceAll('&amp;', '&')
const facts = `## Product identity and sources

- Name: **ForeverLink**. Game: **WoW Forever** (Simplified Chinese: 《魔兽世界：无限》).
- Parts: the ForeverLink in-game addon; the **ForeverLink client**, a desktop app for Windows and macOS (Chinese: ForeverLink 客户端); and an MCP connector, either hosted (ForeverLink Cloud, ${MCP_URL}), self-hosted on your own Cloudflare account, or local.
- Official website: ${SITE}/ (中文: ${SITE}/zh). Entity references: ${SITE}/#org (project), ${SITE}/#app (software), ${SITE}/#website (site).
- Source code (MIT license): ${REPO}
- Addon listings: CurseForge ${ADDON.curseforge} · Wago ${ADDON.wago} · WoWInterface ${ADDON.wowinterface}
- MCP Registry name: io.github.hubeiqiao/foreverlink
- Price: free. ForeverLink Cloud is free and the code is MIT licensed.
- Publisher: Just Joe Technologies Inc. (Canada). Unofficial fan project, not affiliated with or endorsed by Blizzard Entertainment.
- Support: ${SUPPORT_EMAIL} · GitHub issues ${REPO}/issues

## How ForeverLink reads your character

- The addon uses the standard WoW addon API. It writes records about your own character to the game's General.log (through C_Log.LogMessage) and to its SavedVariables file, and turns on the game's combat log inside dungeons and raids.
- Addons can't reach the internet. The ForeverLink client reads those files from disk (Logs/General.log, Logs/WoWCombatLog*.txt and SavedVariables), filters them on your computer and uploads your latest character snapshot to ForeverLink Cloud, or serves it locally.
- It never reads game memory, injects code, presses keys, changes your character, trades or posts auctions. The MCP connector has nine read-only tools and one feedback tool.
- Other players are kept only for your own group's boss fights, for 14 days, never public. Only your latest snapshot is kept, deleted 90 days after your last upload.

## Main pages

- [Home](${SITE}/) · [中文首页](${SITE}/zh)
- [Picture setup guide](${SITE}/guide) · [中文图文教程](${SITE}/zh/guide)
- [Install on Mac](${SITE}${DOWNLOAD_START.mac}) · [Download for Windows](${SITE}/download/windows)
- [Privacy policy](${CLOUD}/privacy) · [隐私政策](${SITE}/zh/privacy)
- [Full text for AI assistants](${SITE}/llms-full.txt)
`

export function llms() {
  const t = en
  return `# ForeverLink

> ${plain(t.definition)} The addon records your character, the ForeverLink client passes it on, and your AI app reads it through an MCP connector.

${facts}
## What it answers

${t.answers.map(([, label, ask]) => `- ${label}: "${ask}"`).join('\n')}

## Setup

1. Install the ForeverLink client on the computer where you play. On Windows, download and open ForeverLinkSetup.exe from ${SITE}/download/windows. On Mac, paste \`${macCommand}\` into Terminal and press Return.
2. In ChatGPT on the web (paid plan), choose Plugins → Add → Add custom MCP server. Add ${MCP_URL} with OAuth and click Connect. In Claude, you can upload the plugin from ${SITE}/download/plugin. Other compatible AI apps can add the same server with OAuth.
3. On the ForeverLink consent page, click Approve on this computer. Check your character on the local page and click Allow and connect. You return to your AI app automatically.

If approval doesn’t work or your AI is on another device, open the ForeverLink Pairing desktop shortcut on the computer where you play. Get a pairing code there, then go back to the consent page and paste it. Click Continue, check your character, then click Allow read access. Type /flk guide in WoW chat to open the in-game guide.

## Connect an assistant

${englishAppIds.map(id => {
  const requirement = appRequirement('en', id)
  return `### ${t.appNames[id]}\n\n${requirement ? requirement + '\n\n' : ''}${t.apps[id].map(step => `- ${plain(step)}`).join('\n')}${t.fallback[id] ? `\n\n${plain(t.fallback[id])}` : ''}`
}).join('\n\n')}

${otherAssistants.en}

## FAQ

${t.faq.map(([q, a]) => `### ${q}\n\n${plain(a)}`).join('\n\n')}

## Notes

- ${plain(feedback.en)}
- ${plain(feedback.zh)}
- ${t.footer}
`
}

// llms-full.txt: everything in llms.txt plus the Chinese page copy, for assistants answering in Chinese.
export function llmsFull() {
  const t = zh
  const steps = t.journey.map((step, i) => `${i + 1}. ${step}`).join('\n')
  return `${llms()}
## 简体中文

> ${plain(t.definition)}

- 中文首页：${SITE}/zh · 图文教程：${SITE}/zh/guide · 隐私政策：${SITE}/zh/privacy
- 支持的 AI 应用：${setupIds.zh.map(id => t.appNames[id]).join('、')}，以及其他支持远程 MCP（OAuth 登录）的应用。
- 支持邮箱：${SUPPORT_EMAIL}

### 三步开始

${steps}

### 常见问题

${t.faq.map(([q, a]) => `#### ${q}\n\n${plain(a)}`).join('\n\n')}

- ${t.footer}
`
}

export const content = {en, zh}
export const pages = {
  '/': source => home(en, source),
  '/zh': source => home(zh, source),
  '/guide': os => guide(en, zh.guideLink[0], os),
  '/zh/guide': os => guide(zh, en.guideLink[0], os),
  [DOWNLOAD_START.windows]: () => downloadPage(en, 'windows'),
  ['/zh' + DOWNLOAD_START.windows]: () => downloadPage(zh, 'windows'),
  [DOWNLOAD_START.mac]: () => downloadPage(en, 'mac'),
  ['/zh' + DOWNLOAD_START.mac]: () => downloadPage(zh, 'mac'),
}

export {REPO}
