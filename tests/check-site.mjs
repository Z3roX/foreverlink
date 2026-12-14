// Checks the wowforeverlink.com homepage Worker: routes, headers, both languages, the six setup
// guides, the required disclaimer, and wording the site must never use.
import assert from 'node:assert/strict'
import {verifySiteDownloads} from '../server/deploy.mjs'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdtempSync, rmSync, statSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {handle} from '../site/router.mjs'
import {MCP_URL} from '../site/pages.mjs'
import {tools} from '../server/tool-query.mjs'

const hero = await readFile(new URL('../site/assets/hero.jpg', import.meta.url))
const font = await readFile(new URL('../site/assets/cinzel.woff2', import.meta.url))
const get = (path, init = {}, host = 'wowforeverlink.com') => handle(new Request(`https://${host}${path}`, init), {hero, font})
const executableScripts = html => [...html.matchAll(/<script\b(?! type="application\/ld\+json")([^>]*)>([\s\S]*?)<\/script>/g)]
  .map(([, attributes, script]) => [attributes, script])
const windowsStart = '/download/windows/start'
const macStart = '/download/mac/start'
const page = async path => {
  const response = await get(path)
  assert.equal(response.status, 200, path)
  assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8', path)
  const csp = response.headers.get('Content-Security-Policy')
  assert.match(csp, /default-src 'none'/, path)
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff', path)
  const html = await response.text()
  assert.ok(csp.split('; ').includes("script-src-attr 'none'"), path)
  const scriptDirectives = csp.split('; ').filter(directive => directive.startsWith('script-src '))
  const scripts = executableScripts(html)
  const pathname = new URL(path, 'https://wowforeverlink.com').pathname.replace(/\/$/, '') || '/'
  if (['/zh/privacy', windowsStart, '/zh' + windowsStart].includes(pathname)) {
    assert.deepEqual(scripts, [], path)
    assert.deepEqual(scriptDirectives, [], path)
  } else {
    const hasPlatformScript = ['/', '/zh', '/index.html', '/guide', '/zh/guide'].includes(pathname)
    assert.equal(scripts.length, hasPlatformScript ? 2 : 1, path)
    const hashes = scripts.map(([attributes, script]) => {
      assert.equal(attributes, '', path)
      return "'sha256-" + createHash('sha256').update(script).digest('base64') + "'"
    })
    assert.deepEqual(scriptDirectives, [`script-src ${hashes.join(' ')}`], path)
  }
  return html
}

const en = await page('/')
const zh = await page('/zh')
const privacy = await page('/zh/privacy')
const guideEn = await page('/guide')
const guideZh = await page('/zh/guide')
const downloadWinEn = await page(windowsStart)
const downloadWinZh = await page('/zh' + windowsStart)
const downloadMacEn = await page(macStart)
const downloadMacZh = await page('/zh' + macStart)
const oldFlow = /Approve and link this browser|Confirm link|AI in a different web browser\? Copy link|批准并关联此浏览器|确认关联|AI 在另一个浏览器的网页里？复制链接/i
for (const html of [en, zh, guideEn, guideZh]) {
  assert.doesNotMatch(html, oldFlow)
  assert.doesNotMatch(html, /"@type":"VideoObject"|<meta property="og:video"/)
}
for (const [lang, home, guide, expected] of [
  ['en', en, guideEn, [/Connect ForeverLink in ChatGPT/, /new chat.*@.*ForeverLink.*name/, /Voice.*next to the message box/, /What should I sell today\?/]],
  ['zh', zh, guideZh, [/在 ChatGPT 里连接 ForeverLink/, /新开一个对话.*@.*ForeverLink.*名字/, /输入框旁.*语音按钮/, /「今天拍卖行挂什么最赚？」/]],
]) {
  const voice = home.match(/<section id="voice">([\s\S]*?)<\/section>/)?.[1]
  assert.ok(voice && home.indexOf(voice) > home.indexOf('class="hero"') && home.indexOf(voice) < home.indexOf('id="connect"'), lang)
  assert.equal(home.match(/<video /g)?.length, 2)
  // The guide's last step plays the same clip in the same player.
  assert.equal(guide.match(/<video /g)?.length, 1)
  assert.match(guide.match(/<section class="guide-step addon-flow" id="addon">[\s\S]*?<\/section>/)[0], /class="player addon-voice"[\s\S]*<video [^>]*preload="none"/)
  // One custom player everywhere: no native controls, a centre button, a bar and two corner buttons.
  for (const html of [home, guide]) {
    // Native controls only as the no-JavaScript fallback on the click-to-watch videos; the player removes them.
    for (const tag of html.match(/<video [^>]+>/g)) assert.equal(/\scontrols\b/.test(tag), !tag.includes('autoplay'), tag)
    for (const part of ['player-big', 'player-bar player-ui', 'player-mute', 'player-full']) {
      assert.equal(html.match(new RegExp(`class="${part}"`, 'g'))?.length, html.match(/<video /g).length, part)
    }
  }
  const video = voice.match(/<video [^>]+>/)[0]
  for (const attr of ['playsinline', 'preload="none"', 'width="720"', 'height="960"',
    `src="/media/hero-voice-${lang}.mp4"`, `poster="/media/hero-voice-${lang}.webp"`]) assert.ok(video.includes(attr), attr)
  assert.doesNotMatch(video, /autoplay/)
  const list = /<ol class="steps voice-steps">(.*?)<\/ol>/s
  const steps = voice.match(list)[1]
  const panel = guide.split('<div class="panel p-chatgpt">')[1].split('<div class="panel ')[0]
  assert.equal(panel.match(list)?.[1], steps, lang)
  const items = [...steps.matchAll(/<li>(.*?)<\/li>/g)].map(match => match[1])
  assert.equal(items.length, 4)
  assert.match(items[0], /href="#app-chatgpt"/)
  items.forEach((item, i) => assert.match(item, expected[i], lang))
}
const mainlandApps = /Doubao|Qwen|Kimi|WorkBuddy|CodeBuddy/i
for (const html of [en, guideEn]) assert.doesNotMatch(html, mainlandApps)
for (const html of [zh, guideZh]) {
  for (const name of ['豆包', '千问办公', 'Kimi 工作']) assert.ok(html.includes(name), name)
}
assert.ok(zh.includes('WorkBuddy') && guideZh.includes('WorkBuddy'))

const remoteApps = [
  ['gemini', 'Gemini', 'https://gemini.google.com/', 'Settings → Connected Apps → Custom apps → Add a custom app'],
  ['grok', 'Grok', 'https://grok.com/connectors', 'New Connector → Custom'],
  ['perplexity', 'Perplexity', 'https://www.perplexity.ai/', 'Settings → Connectors → + Custom connector → Remote'],
  ['lechat', 'Le Chat by Mistral', 'https://chat.mistral.ai/', 'Connectors → + Add Connector → Custom MCP Connector'],
]
const fallbackEn = 'Any other assistant that supports remote MCP with OAuth: add the server URL and sign in.'
const fallbackZh = '其他支持远程 MCP（OAuth 登录）的助手：添加服务器地址并登录即可。'
const networkNote = '需要能访问 Gemini / Grok 的网络。'
const geminiEligibility = 'US only, for ages 18+ with a personal Google account.'
for (const [html, order, fallback, localized] of [
  [en, ['chatgpt', 'claude', 'gemini', 'grok', 'perplexity', 'lechat'], fallbackEn, false],
  [zh, ['doubao', 'qwen', 'kimi', 'chatgpt', 'claude', 'gemini', 'grok', 'perplexity', 'lechat', 'workbuddy'], fallbackZh, true],
  [guideEn, ['chatgpt', 'claude', 'gemini', 'grok', 'perplexity', 'lechat'], fallbackEn, false],
  [guideZh, ['doubao', 'qwen', 'kimi', 'chatgpt', 'claude', 'gemini', 'grok', 'perplexity', 'lechat', 'workbuddy'], fallbackZh, true],
]) {
  assert.deepEqual([...html.matchAll(/<label for="app-([a-z]+)">/g)].map(([, id]) => id), order)
  assert.equal(html.split(fallback).length, 2)
  assert.equal(html.includes(networkNote), localized)
  assert.ok(html.includes(localized ? '仅限美国、18 岁以上、个人谷歌账号' : geminiEligibility))
  assert.ok(html.includes(localized ? 'Perplexity Pro 或更高套餐' : 'Perplexity Pro or higher'))
  assert.ok(html.includes(localized ? '客户端密钥留空' : 'leave the client secret empty'))
  for (const [id, name, url, menus] of remoteApps) {
    assert.match(html, new RegExp(`<label for="app-${id}"><svg class="logo-svg"[\\s\\S]*?</svg>${name}</label>`))
    assert.ok(html.includes(`href="${url}"`))
    assert.ok(html.includes(menus))
  }
}
for (const html of [en, zh, guideEn, guideZh, downloadMacEn, downloadMacZh, downloadWinEn, downloadWinZh]) {
  assert.doesNotMatch(html, /Download for macOS|macOS instead|下载 macOS 版/)
}
const claudeUrl = `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ForeverLink&connectorUrl=${encodeURIComponent(MCP_URL)}`
for (const [path, html, count] of [['/', en, 1], ['/zh', zh, 1], ['/guide', guideEn, 1], ['/zh/guide', guideZh, 1]]) {
  const links = [...html.matchAll(/<a\b[^>]*\bhref="(https:\/\/claude\.ai[^"]*)"/g)]
  assert.deepEqual(links.map(([, href]) => href.replaceAll('&amp;', '&')), Array(count).fill(claudeUrl), path)
}
assert.equal(await page('/zh/'), zh)
assert.equal(await page('/index.html'), en)
const sharedScripts = executableScripts(en)
assert.ok(sharedScripts[0][1].includes('navigator.clipboard.writeText'))
assert.ok(sharedScripts[0][1].includes("document.execCommand('copy')"))
assert.deepEqual(executableScripts(zh), sharedScripts)
for (const html of [downloadMacEn, downloadMacZh]) assert.deepEqual(executableScripts(html), sharedScripts.slice(0, 1))
assert.deepEqual(executableScripts(guideEn), executableScripts(guideZh))
assert.ok(executableScripts(guideEn)[1][1].includes("getElementById('os-mac').checked = true"))
for (const [prefix, lang, win, mac, copy] of [
  ['', 'en', downloadWinEn, downloadMacEn, ['Download didn’t start? Try again', 'More info', 'Run anyway', 'Return']],
  ['/zh', 'zh', downloadWinZh, downloadMacZh, ['下载没开始？点此重试', '更多信息', '仍要运行', '回车']],
]) {
  assert.ok(win.includes('<meta http-equiv="refresh" content="1; url=/download/windows">'), lang)
  assert.ok(win.includes(`class="download-retry" href="/download/windows" download>${copy[0]}</a>`), lang)
  assert.ok(win.includes(`/guide/install-${lang}.webp`), lang)
  for (const label of copy.slice(1, 3)) assert.ok(win.includes(label), lang)
  assert.doesNotMatch(mac, /http-equiv="refresh"/, lang)
  assert.ok(mac.includes(copy[3]), lang)
  for (const html of [win, mac]) {
    assert.ok(html.includes(`class="btn gold choose-ai" href="${prefix || '/'}#connect"`), lang)
    assert.match(html, /<h1>[^<]*ForeverLink[^<]*<\/h1>/)
  }
}
const reads = tools.filter(tool => tool.annotations.readOnlyHint).length
assert.equal(reads, 9)
for (const [home, guidePath, count, gameTitle, headings] of [
  [en, '/guide', 'nine read-only tools and one feedback tool', 'WoW Forever', ['ChatGPT: add ForeverLink', 'Allow read access', 'Ask about your gear']],
  [zh, '/zh/guide', `${reads} 个只读工具和 1 个反馈工具`, '《魔兽世界：无限》', ['豆包：添加 ForeverLink', '允许读取角色数据', '试着问问你的装备']],
]) {
  const hero = home.split('<section class="hero">')[1].split('</section>')[0]
  const prefix = home === en ? '' : '/zh'
  assert.ok(hero.includes(`class="btn gold download-primary" href="${guidePath}"`))
  assert.ok(hero.includes(`href="${prefix}${windowsStart}" data-download-os="windows" hidden`))
  assert.ok(hero.includes(`href="${prefix}${macStart}" data-download-os="mac" hidden`))
  assert.doesNotMatch(hero, /windows-next|mac-command|hero-mac|data-downloaded|ForeverLinkSetup\.exe|\/guide\/install-/)
  assert.doesNotMatch(hero, /href="#hosting"|class="(?:quick-start|connect-steps|check)"/)
  assert.doesNotMatch(hero, /github\.com/)
  const lang = home === en ? 'en' : 'zh'
  const intro = hero.match(/<p class="sub">(.*?)<\/p>/)[1]
  assert.equal(hero.match(/<h1>(.*?)<\/h1>/)[1].replace(/<[^>]+>/g, ''),
    lang === 'en' ? 'Ask ChatGPT about your character' : '边玩边问 ChatGPT')
  assert.match(intro, lang === 'en' ? /Type or talk while you play/ : /打字或说话/)
  const sample = lang === 'en' ? 'What should I sell today?' : '今天拍卖行挂什么最赚？'
  assert.doesNotMatch(hero, /<img\b|voice-chat-|class="excerpt"|class="(?:encounter|transcript|watch)"/)
  // The introduction film plays muted and looped beside the promise; its poster is preloaded, not the video.
  // The voice short appears once, in #voice, never in the hero.
  const clip = hero.match(/<video [^>]+>/)[0]
  for (const attr of ['autoplay', 'muted', 'loop', 'playsinline', 'preload="metadata"', 'width="1600"', 'height="900"',
    `poster="/media/film-${lang}.webp"`, 'aria-label="']) assert.ok(clip.includes(attr), attr)
  assert.ok(hero.includes(`<source src="/media/film-${lang}.mp4" type="video/mp4">`), lang)
  assert.doesNotMatch(hero, /hero-voice-/)
  assert.equal(home.match(/src="\/media\/hero-voice-(?:en|zh)\.mp4"/g)?.length, 1, 'voice short once on the home page')
  assert.ok(home.includes(`<link rel="preload" href="/media/film-${lang}.webp" as="image" type="image/webp" fetchpriority="high">`), lang)
  assert.doesNotMatch(home, /rel="preload"[^>]+\.mp4/)
  assert.match(hero, /<figure class="player hero-video" data-mode="hero" data-state="playing" data-muted tabindex="0" aria-label="[^"]+"/)
  for (const control of ['player-big', 'player-mute', 'player-full']) {
    assert.match(hero, new RegExp(`<button type="button" class="${control}" aria-label="[^"]+">`), control)
  }
  for (const file of [`hero-voice-${lang}.mp4`, `hero-voice-${lang}.webp`, `film-${lang}.mp4`, `film-${lang}.webp`]) {
    assert.ok(existsSync(new URL(`../site/public/media/${file}`, import.meta.url)), file)
    if (file.endsWith('.mp4')) assert.ok(statSync(new URL(`../site/public/media/${file}`, import.meta.url)).size < 12 * 1024 * 1024, `${file} under 12 MB`)
  }
  const addonEntry = hero.match(/<a class="addon-link" href="([^"]+)">.*?<\/svg>(.*?)<\/a>/s)
  assert.deepEqual(addonEntry?.slice(1), [guidePath + '#addon', lang === 'en' ? 'Download the addon' : '下载插件'], lang)
  assert.ok(home.includes(`<a class="hide" href="${guidePath}#addon">${lang === 'en' ? 'Get the addon' : '下载插件'}</a>`), lang)
  const journey = home.match(/<ol class="wrap journey">([\s\S]*?)<\/ol>/)[1]
  assert.deepEqual([...journey.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]),
    [guidePath + '#install', '#connect', guidePath + '#guide-ask'])
  assert.equal((journey.match(/<img src="\/guide\/[^"]+"[^>]+loading="lazy"/g) ?? []).length, 2)
  assert.doesNotMatch(journey, /\/guide\/ask-/)
  assert.ok(journey.includes(`<span class="question">${sample}</span>`))
  assert.ok(journey.includes('<span class="linked">✓ ForeverLink</span>'))
  assert.doesNotMatch(hero + journey, /\bMCP\b|OAuth|demo-panel|class="chat |<small>/i)
  const description = home.match(/<meta name="description" content="([^"]+)">/)[1]
  assert.ok(home.includes(`<meta property="og:description" content="${description}">`), lang)
  assert.ok(intro.includes(`<span class="game-title">${gameTitle}</span>`), lang)
  const connect = home.match(/<section id="connect">([\s\S]*?)<\/section>/)[1]
  assert.doesNotMatch(connect, /connect-steps/, lang)
  const blockTitles = [...connect.matchAll(/<h3 class="block-title">(.*?)<\/h3>/g)].map(match => match[1].replace(/<[^>]+>/g, ''))
  assert.equal(blockTitles.length, (home === en ? 6 : 10) + 2, lang)
  assert.deepEqual([blockTitles[0], ...blockTitles.slice(-2)], headings, lang)
  // The AI picker comes first; the helper install is one line inside the first step.
  assert.ok(connect.indexOf('class="tablist picker"') < connect.indexOf('class="block-title"'), lang)
  assert.ok(connect.includes(`<a href="${prefix}${windowsStart}">Windows</a> · <a href="${prefix}${macStart}">Mac</a>`), lang)
  assert.doesNotMatch(connect, /name="src"|class="seg"|install-options/, lang)
  assert.match(home, lang === 'en' ? /href="\/#hosting">Self-host<\/a>/ : /href="\/zh#hosting">自部署<\/a>/)
  assert.doesNotMatch(home, /id="(?:answers|how|addons)"|class="ledger"|class="pipe"/, lang)
  assert.ok(home.indexOf(journey) > home.indexOf(hero) && home.indexOf(journey) < home.indexOf('id="voice"'), lang)
  assert.ok(home.includes(count), count)
  const macGuide = await page(guidePath + '?os=mac#install')
  assert.match(macGuide, /id="install"/)
  assert.match(macGuide, /id="os-mac" checked>/)
  assert.match(macGuide, /curl -fsSL https:\/\/wowforeverlink\.com\/mac \| bash/)
}
const feedback = {
  en: 'Questions or bugs? Open an issue on <a href="https://github.com/hubeiqiao/foreverlink/issues">GitHub</a> or message <a href="https://x.com/hubeiqiao">@hubeiqiao on X</a>.',
  zh: '有问题欢迎反馈：在 <a href="https://github.com/hubeiqiao/foreverlink/issues">GitHub</a> 提 issue，或在 <a href="https://x.com/hubeiqiao">X 上找 @hubeiqiao</a>。',
}
for (const [lang, home, guide] of [['en', en, guideEn], ['zh', zh, guideZh]]) {
  const faq = home.split('<section id="faq">')[1].split('</section>')[0]
  assert.ok(faq.trimEnd().endsWith(`<p class="note">${feedback[lang]}</p>\n</div>`), lang)
  const lastStep = guide.split('<section class="guide-step" id="guide-trouble">').at(-1)
  assert.ok(lastStep.includes(`<p class="note">${feedback[lang]}</p>\n  </section>\n</main>`), lang)
}

for (const {lang, home, guide, homePath, first, craft, armory, features, restart} of [
  {
    lang: 'en', home: en, guide: guideEn, homePath: '/',
    first: 'Which character can you see, when was it last updated, and which of my gear has no enchant?',
    craft: 'Using my known recipes and materials, what should I craft and how many should I post based on today’s prices and recent sales?',
    armory: 'Which of my gear has no enchant?', features: 'gear, talents, stats and professions',
    restart: 'If WoW was open during setup, quit it completely and reopen it. Then log in to the character you want to connect and type <code>/reload</code>.',
  },
  {
    lang: 'zh', home: zh, guide: guideZh, homePath: '/zh',
    first: '你能看到我的哪个角色？什么时候更新的？哪几件装备没附魔？',
    craft: '结合我会的配方、手头的材料和拍卖行的价格与销量，今天该做什么、挂多少？',
    armory: '我哪几件装备没附魔？', features: '装备、天赋、属性和专业技能',
    restart: '如果安装时游戏开着，请完全退出再重开。然后登录要连接的角色，输入 <code>/reload</code>。',
  },
]) {
  const intro = guide.match(/<div class="guide-intro">([\s\S]*?)<\/div>/)[1]
  for (const anchor of ['install', 'guide-assistant', 'guide-ask']) {
    assert.ok(intro.includes(`href="#${anchor}"`) && guide.includes(`id="${anchor}"`), anchor)
  }
  const link = `${homePath}?source=armory#start`
  assert.ok(intro.includes(`href="${link}"`), lang)
  const armoryHome = await page(link)
  assert.match(armoryHome, /<details class="more-line" id="start" open>/)
  assert.match(home, /<details class="more-line" id="start">/)
  const armoryRoute = armoryHome.match(/<details class="more-line" id="start" open>([\s\S]*?)<\/details>/)[1]
  assert.ok(armoryRoute.includes(armory), lang)
  assert.doesNotMatch(armoryRoute, /\b(?:bags?|bank|quests?|gold)\b|背包|银行|任务|金币/i)
  assert.ok(armoryRoute.includes(features), lang)
  const connect = home.match(/<section id="connect">([\s\S]*?)<\/section>/)[1]
  assert.ok(connect.indexOf('id="start"') > connect.indexOf('class="block approval"'), 'the Armory comes after the main flow')
  const ask = guide.match(/<section class="guide-step" id="guide-ask">([\s\S]*?)<\/section>/)[1]
  assert.ok(ask.indexOf(`<li>${first}</li>`) >= 0 && ask.indexOf(first) < ask.indexOf(`<li>${craft}</li>`), lang)
  for (const pic of ['install', 'mac1']) {
    const illustration = guide.match(new RegExp(`<img src="/guide/${pic}-${lang}\\.webp"[^>]*>`))[0]
    const copy = guide.split(illustration)[0].split('<div class="block-text">').at(-1)
    assert.ok(copy.includes(`<p class="block-note">${restart}</p>`), pic)
  }
}

const mac = 'curl -fsSL https://wowforeverlink.com/mac | bash'
const config = `{"mcpServers": {"foreverlink": {"type": "http", "url": "${MCP_URL}"}}}`
const sourceCommands = 'git clone https://github.com/hubeiqiao/foreverlink.git && cd foreverlink\nnpm ci'
const hostingSnippets = [
  ['deploy', `${sourceCommands}\nnpm run deploy -- --self-host`],
  ['source', sourceCommands],
]
for (const [lang, home, guide, anchors] of [
  ['en', en, guideEn, ['#self-hosted-cloudflare-setup', '#local-client-setup']],
  ['zh', zh, guideZh, ['#自托管-cloudflare-设置', '#本地客户端设置']],
]) {
  const hosting = home.match(/<section id="hosting">([\s\S]*?)<\/section>/)[1]
  assert.equal((hosting.match(/<article class="card host-option">/g) ?? []).length, 2, lang)
  for (const anchor of anchors) assert.ok(hosting.includes(`href="${anchor}`) || hosting.includes(`${anchor}"`), anchor)
  assert.ok(guide.includes(`href="${lang === 'en' ? '/' : '/zh'}#hosting"`), lang)
  for (const [kind, value] of hostingSnippets) {
    assert.ok(hosting.includes(`copy-${kind}"><pre tabindex="0">${value.replaceAll('&', '&amp;')}</pre>`), kind)
  }
}
const remoteUrls = Array(5).fill(['url', MCP_URL])
const zhSetupCopies = [['url', MCP_URL], ['name', 'ForeverLink'], ['url', MCP_URL], ['name', 'foreverlink'], ['kimi', null], ...remoteUrls, ['json', config]]
const prompt = `把远程 MCP 服务器 ${MCP_URL} 做成个人插件。id 用 foreverlink，显示名称用 ForeverLink。服务器使用标准 MCP OAuth 登录，不要设置 token 或 header。验证通过后，把它注册到我的个人插件市场。`
for (const [path, html, lang, expected] of [
  ['/', en, 'en', [...remoteUrls, ...hostingSnippets]],
  ['/zh', zh, 'zh', [...zhSetupCopies, ...hostingSnippets]],
  ['/guide', guideEn, 'en', [['mac', mac], ...remoteUrls]],
  ['/zh/guide', guideZh, 'zh', [['mac', mac], ...zhSetupCopies]],
  [macStart, downloadMacEn, 'en', [['mac', mac]]],
  ['/zh' + macStart, downloadMacZh, 'zh', [['mac', mac]]],
]) {
  const controls = [...html.matchAll(/class="copy-value copy-(\w+)[^"]*"><(code|pre|p)\b[^>]*>([^<]+)<\/\2><button type="button" class="copy-button" aria-label="([^"]+)" data-copied="([^"]+)" hidden><span aria-live="polite">([^<]+)<\/span><\/button>/g)]
  assert.deepEqual(controls.map(([, kind, , value]) => [kind, value.replaceAll('&amp;', '&')]), expected.map(([kind, value]) => [kind, value ?? prompt]), path)
  assert.equal((html.match(/class="copy-button"/g) ?? []).length, controls.length, path)
  const [copy, copied] = lang === 'en' ? ['Copy', 'Copied'] : ['复制', '已复制']
  for (const [, , , , label, confirmation, button] of controls) {
    assert.match(label, new RegExp(`^${copy} .+`), path)
    assert.equal(button, copy, path)
    assert.equal(confirmation, copied, path)
  }
  for (const command of ['/flk guide', '/reload', '@ForeverLink', '/plugin']) {
    assert.doesNotMatch(html, new RegExp(`<code[^>]*>${command}</code>\\s*<button`), path)
  }
  assert.doesNotMatch(html.match(/<div class="faq">[\s\S]*?<\/section>/)?.[0] ?? '', /class="copy-button"/, path)
}

// Use the same optional Chrome setup as check-cloud.mjs.
async function checkSetupInChrome() {
  const require = createRequire(import.meta.url)
  let chromium
  try { chromium = require(process.env.FOREVERLINK_PLAYWRIGHT || 'playwright-core').chromium }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || process.env.FOREVERLINK_PLAYWRIGHT) throw error
    console.log('site browser check skipped: Playwright is unavailable')
    return
  }
  const executablePath = [process.env.FOREVERLINK_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath()].find(file => file && existsSync(file))
  if (!executablePath) {
    console.log('site browser check skipped: Chrome or Chromium is unavailable')
    return
  }
  const browser = await chromium.launch({executablePath, headless: true})
  try {
    const origin = 'https://wowforeverlink.com'
    const sitePage = async options => {
      const context = await browser.newContext(options)
      const page = await context.newPage()
      await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin !== origin) return route.abort()
        if (/^\/guide\/(download|mac1|chatgpt)-(en|zh)\.webp$/.test(url.pathname)) {
          return route.fulfill({contentType: 'image/webp', body: await readFile(new URL('../site/public' + url.pathname, import.meta.url))})
        }
        if (/^\/media\/(hero-voice|film)-(en|zh)\.(mp4|webp)$/.test(url.pathname)) {
          const files = {fetch: async request => new Response(await readFile(new URL('../site/public' + new URL(request.url).pathname, import.meta.url)))}
          const response = await handle(new Request(url, {headers: route.request().headers()}), {files})
          return route.fulfill({status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer())})
        }
        if (url.pathname === '/download/windows') {
          return route.fulfill({body: 'synthetic installer fixture', headers: {
            'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="ForeverLinkSetup.exe"',
          }})
        }
        const response = await get(url.pathname + url.search)
        await route.fulfill({status: response.status, headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer())})
      })
      return page
    }
    const denied = await sitePage({viewport: {width: 320, height: 760}, reducedMotion: 'reduce'})
    await denied.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {value: {
        writeText: async () => { throw new Error('clipboard denied') },
      }})
      document.execCommand = () => false
    })
    for (const [path, selected, copied] of [['/guide', 'Selected', 'Copied'], ['/zh/guide', '已选中', '已复制']]) {
      await denied.goto(origin + path + '?os=mac')
      const button = denied.locator('.p-mac .copy-button')
      await button.focus()
      await denied.keyboard.press('Enter')
      assert.equal(await denied.evaluate(() => window.getSelection().toString()), mac, path)
      assert.equal(await button.innerText(), selected)
      assert.equal(await button.evaluate(el => document.activeElement === el), true)
      await denied.evaluate(() => { document.execCommand = command => command === 'copy' })
      await button.click()
      assert.equal(await button.innerText(), copied)
    }
    await denied.context().close()
    const directories = await sitePage({viewport: {width: 320, height: 760}, reducedMotion: 'reduce'})
    for (const path of ['/guide', '/zh/guide']) {
      await directories.goto(origin + path)
      for (const width of [320, 360, 375, 1440]) {
        await directories.setViewportSize({width, height: 760})
        const links = await directories.locator('.addon-sites a').evaluateAll(async links => {
          await document.fonts.ready
          return links.map(link => {
            const box = link.getBoundingClientRect()
            const label = link.querySelector('span').getBoundingClientRect()
            return {name: link.textContent, fits: label.left >= box.left && label.right <= box.right,
              height: box.height, top: box.top}
          })
        })
        assert.equal(links.length, 3)
        for (const link of links) assert.ok(link.fits && link.height >= 44, path + ' ' + width + ' ' + link.name)
        if (width >= 375) assert.equal(new Set(links.map(link => link.top)).size, 1, 'retain the wider grid')
      }
    }
    await directories.context().close()
    for (const {width, platform, touch, os, javaScriptEnabled = true, reducedMotion = 'no-preference'} of [
      {width: 1440, platform: 'Windows', touch: 0, os: 'windows'},
      {width: 1440, platform: 'MacIntel', touch: 0, os: 'mac'},
      {width: 375, platform: 'Windows', touch: 0, os: 'windows'},
      {width: 375, platform: 'MacIntel', touch: 0, os: 'mac'},
      {width: 375, platform: 'MacIntel', touch: 5},
      {width: 1440, platform: 'Linux x86_64', touch: 0},
      {width: 375, javaScriptEnabled: false, reducedMotion: 'reduce'},
    ]) {
      const homepage = await sitePage({viewport: {width, height: 900}, isMobile: width === 375, javaScriptEnabled, reducedMotion})
      if (javaScriptEnabled) await homepage.addInitScript(({platform, touch, os}) => {
        // Windows exercises User-Agent Client Hints, while Mac and iPad use the legacy platform.
        Object.defineProperty(navigator, 'userAgentData', {value: os === 'windows' ? {platform} : undefined})
        Object.defineProperty(navigator, 'platform', {value: os === 'windows' ? 'Linux' : platform})
        Object.defineProperty(navigator, 'maxTouchPoints', {value: touch})
        Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => { window.copied = text }}})
      }, {platform, touch, os})
      for (const [path, guidePath, labels] of [
        ['/', '/guide', ['Setup guide', 'Download for Windows', 'Install on Mac']],
        ['/zh', '/zh/guide', ['查看安装教程', '下载 Windows 版', '在 Mac 上安装']],
      ]) {
        await homepage.goto(origin + path, {waitUntil: 'domcontentloaded'})
        const prefix = path === '/' ? '' : path
        assert.ok(await homepage.locator('.hero .game-title').evaluate(title => {
          return getComputedStyle(title).whiteSpace === 'nowrap' && title.getClientRects().length === 1 &&
            getComputedStyle(title.parentElement).textWrapStyle === 'balance'
        }), `${path} ${width}`)
        const cta = homepage.locator('.download-primary')
        assert.equal(await cta.textContent(), labels[os === 'windows' ? 1 : os === 'mac' ? 2 : 0], path)
        const href = os ? prefix + (os === 'windows' ? windowsStart : macStart) : guidePath
        assert.equal(await cta.evaluate(link => link.href), new URL(href, origin + path).href, path)
        assert.equal(await cta.locator('svg').count(), 1, path)
        if (width === 375) assert.equal((await cta.boundingBox()).width, (await homepage.locator('.hero-actions').boundingBox()).width)
        assert.equal(await homepage.locator('.download-note').isVisible(), !os, path)
        for (const platform of ['windows', 'mac']) {
          assert.equal(await homepage.locator(`[data-download-os="${platform}"]`).isVisible(), Boolean(os && platform !== os), path)
        }
        if (os && width === 1440) {
          const alternate = homepage.locator('[data-download-os]:visible')
          if (os === 'windows') {
            await alternate.click()
            assert.equal(homepage.url(), origin + prefix + macStart)
          } else {
            const [download] = await Promise.all([homepage.waitForEvent('download'), alternate.click()])
            assert.equal(download.suggestedFilename(), 'ForeverLinkSetup.exe')
            assert.equal(homepage.url(), origin + prefix + windowsStart)
          }
          await homepage.goto(origin + path, {waitUntil: 'domcontentloaded'})
        }
        assert.ok(await homepage.locator('.hero h1 > *').evaluateAll(phrases => phrases.length === 2 &&
          phrases.every(phrase => phrase.getClientRects().length === 1 && phrase.getBoundingClientRect().right <= innerWidth)), path)
        assert.equal(await homepage.locator('.journey a').count(), 3)
        const sizes = await homepage.locator('.scene-ask .question, .scene-ask .linked')
          .evaluateAll(nodes => nodes.map(node => parseFloat(getComputedStyle(node).fontSize)))
        assert.equal(sizes.length, 2)
        assert.ok(sizes[0] >= 16 && sizes[1] >= 12, 'Question and connection chip')
        // The hero film holds a 16:9 box from first paint. Reduced motion (or no JavaScript) keeps the controls honest.
        const clip = homepage.locator('.hero-video')
        const box = await clip.boundingBox()
        assert.ok(Math.abs(box.width * 9 / 16 - box.height) < 2 && box.width >= (width === 375 ? 280 : 380), `hero clip ${path} ${width}`)
        assert.ok(box.x >= 0 && box.x + box.width <= width, path)
        assert.ok(await clip.locator('video').evaluate(video => video.muted && video.loop && video.playsInline), path)
        if (javaScriptEnabled) {
          const [big, sound, full] = ['.player-big', '.player-mute', '.player-full'].map(name => clip.locator(name))
          // The muted loop starts by itself: no centre button, sound and full screen in the corner.
          await clip.locator('video').evaluate(video => (!video.paused && video.readyState >= 3) || new Promise(resolve => video.addEventListener('playing', resolve, {once: true})))
          await big.waitFor({state: 'hidden', timeout: 5000}).catch(() => {})
          await big.evaluate(button => new Promise((resolve, reject) => {
            const start = performance.now()
            const check = () => getComputedStyle(button).opacity === '0' ? resolve()
              : performance.now() - start > 5000 ? reject(new Error('centre button still showing')) : setTimeout(check, 20)
            check()
          }))
          assert.equal(await sound.getAttribute('aria-label'), path === '/' ? 'Turn sound on' : '打开声音')
          assert.equal(await full.getAttribute('aria-label'), path === '/' ? 'Full screen' : '全屏')
        } else {
          assert.equal(await clip.locator('button:visible, [role="slider"]:visible').count(), 0, path)
        }
        if (width === 375) {
          // Scale the original setup labels (26 px for download/Terminal and 22 px for Connect) with the crop.
          const labels = await homepage.locator('.journey .scene img').evaluateAll(images => Promise.all(images.map(async (img, i) => {
            img.loading = 'eager'
            await img.decode()
            return (i === 0 ? 26 : 22) * img.getBoundingClientRect().width / img.naturalWidth
          })))
          assert.ok(labels.length === 2 && labels.every(size => size >= 12), 'Setup labels at phone width')
        }
        assert.equal(await homepage.locator('.scene-download img').getAttribute('src'),
          `/guide/${os === 'mac' ? 'mac1' : 'download'}-${path === '/' ? 'en' : 'zh'}.webp`, path)
        assert.ok(await homepage.evaluate(() => document.documentElement.scrollWidth === innerWidth), path)
        if (width === 375) {
          assert.ok(await homepage.locator('.top .nav-guide').isVisible(), path)
          assert.equal(await homepage.locator('.top nav a[href$="#hosting"]').isVisible(), false, path)
        }
        if (os === 'windows') {
          const [download] = await Promise.all([homepage.waitForEvent('download'), cta.click()])
          assert.equal(download.suggestedFilename(), 'ForeverLinkSetup.exe')
          assert.equal(homepage.url(), origin + prefix + windowsStart)
          const next = homepage.locator('.download-page')
          assert.equal(await next.locator('img').getAttribute('src'), `/guide/install-${path === '/' ? 'en' : 'zh'}.webp`, path)
          assert.equal(await next.locator('.choose-ai').getAttribute('href'), `${path}#connect`, path)
          const image = await next.locator('.smartscreen-art').boundingBox()
          assert.ok(image.width >= (width === 375 ? 300 : 500), path)
          const [retry] = await Promise.all([homepage.waitForEvent('download'), next.locator('.download-retry').click()])
          assert.equal(retry.suggestedFilename(), 'ForeverLinkSetup.exe')
        } else if (os === 'mac') {
          await cta.click()
          assert.equal(homepage.url(), origin + prefix + macStart)
          const next = homepage.locator('.download-page')
          const command = next.locator('pre')
          assert.ok(await command.isVisible(), path)
          assert.equal(await command.textContent(), mac, path)
          assert.ok(await command.evaluate(el => {
            const style = getComputedStyle(el)
            el.scrollLeft = el.scrollWidth
            return style.whiteSpace === 'pre' && style.overflowX === 'auto' &&
              (el.scrollWidth === el.clientWidth || el.scrollLeft > 0)
          }), path)
          await next.locator('.copy-button').click()
          assert.equal(await homepage.evaluate(() => window.copied), mac, path)
          assert.equal(await next.locator('.choose-ai').getAttribute('href'), `${path}#connect`, path)
          await homepage.goto(origin + guidePath)
          assert.ok(await homepage.locator('#os-mac').isChecked(), path)
        } else {
          await cta.click()
          assert.equal(homepage.url(), origin + guidePath)
          if (!javaScriptEnabled) {
            const [download] = await Promise.all([homepage.waitForEvent('download'),
              homepage.locator('.p-windows a[href="/download/windows"]').click()])
            assert.equal(download.suggestedFilename(), 'ForeverLinkSetup.exe')
            const [automatic] = await Promise.all([homepage.waitForEvent('download'), homepage.goto(origin + prefix + windowsStart)])
            assert.equal(automatic.suggestedFilename(), 'ForeverLinkSetup.exe')
            assert.equal(homepage.url(), origin + prefix + windowsStart)
            assert.ok(await homepage.locator('.download-retry').isVisible(), path)
            await homepage.goto(origin + prefix + macStart)
            assert.equal(await homepage.locator('.download-page pre').textContent(), mac, path)
          }
        }
      }
      await homepage.context().close()
    }
    // Reduced motion: the poster stays up with a play button until the visitor presses it, then it plays with sound.
    for (const path of ['/', '/zh']) {
      const still = await sitePage({viewport: {width: 375, height: 820}, isMobile: true, reducedMotion: 'reduce'})
      await still.goto(origin + path)
      const clip = still.locator('.hero-video')
      const video = clip.locator('video')
      assert.ok(await video.evaluate(video => video.paused && !video.autoplay && video.currentTime === 0), path)
      assert.equal(await clip.getAttribute('data-state'), 'poster', path)
      assert.ok(await clip.locator('.player-big').isVisible(), path)
      assert.equal(await clip.locator('.player-corner').evaluate(corner => getComputedStyle(corner).opacity), '0', path)
      await clip.locator('.player-big').click()
      await video.evaluate(video => (!video.paused && video.readyState >= 3) || new Promise(resolve => video.addEventListener('playing', resolve, {once: true})))
      assert.ok(await video.evaluate(video => !video.muted && !video.loop), path)
      // Media events arrive as tasks after the state flips, so wait for the player to follow.
      await still.waitForFunction(() => document.querySelector('.hero-video').dataset.state === 'playing')
      await video.click({position: {x: 30, y: 80}})
      assert.ok(await video.evaluate(video => video.paused), path)
      await still.waitForFunction(() => document.querySelector('.hero-video').dataset.state === 'paused')
      assert.ok(await clip.locator('.player-big').isVisible(), path)
      await still.context().close()
    }
    // The player at phone and desktop width: click toggles, controls fade after 2 s and fit without overlapping.
    for (const viewportWidth of [375, 1440]) {
      const watch = await sitePage({viewport: {width: viewportWidth, height: 900}, isMobile: viewportWidth === 375, hasTouch: false})
      // The watch posters keep their title clear: the disc sits below 70% of the frame, still a 44 px target.
      const lowDisc = async (player, label) => {
        const [frame, disc] = await Promise.all([player.boundingBox(), player.locator('.player-big').boundingBox()])
        assert.ok(disc.y >= frame.y + frame.height * 0.7 && disc.y + disc.height <= frame.y + frame.height * 0.9, `${label} disc ${disc.y - frame.y}/${frame.height}`)
        assert.ok(disc.width >= 44 && Math.abs(disc.x + disc.width / 2 - (frame.x + frame.width / 2)) < 1, `${label} disc centred and ≥44 px`)
      }
      const state = (selector, value) => watch.waitForFunction(([selector, value]) => document.querySelector(selector).dataset.state === value, [selector, value])
      for (const path of ['/', '/zh']) {
        await watch.goto(origin + path)
        assert.equal(await watch.locator('video[controls]').count(), 0, `${path} ${viewportWidth} player removes native controls`)
        if (viewportWidth === 375) {
          // On phones the centre disc stays small enough to leave the poster readable, with a 44 px target.
          const disc = await watch.locator('#voice .player-big').boundingBox()
          assert.ok(disc.width >= 44 && disc.width <= 62 && Math.abs(disc.width - disc.height) < 1, `${path} centre disc ${disc.width}`)
        }
        const hero = watch.locator('.hero-video')
        const video = hero.locator('video')
        const opacity = locator => locator.evaluate(node => Number(getComputedStyle(node).opacity))
        // Every control fades with a 250 ms opacity transition, so poll for its end value instead of sampling once.
        const settle = (part, value, timeout = 5000) => hero.locator(part).evaluate((node, [value, timeout]) => new Promise((resolve, reject) => {
          const start = performance.now()
          const check = () => {
            const now = Number(getComputedStyle(node).opacity)
            if (now === value) return resolve(performance.now() - start)
            if (performance.now() - start > timeout) return reject(new Error(`opacity ${now}, wanted ${value}`))
            setTimeout(check, 20)
          }
          check()
        }), [value, timeout])
        await video.evaluate(video => (!video.paused && video.readyState >= 3) || new Promise(resolve => video.addEventListener('playing', resolve, {once: true})))
        // The first click restarts the loop from the top with sound.
        await video.evaluate(video => new Promise(resolve => video.currentTime > 0.3 ? resolve() : video.addEventListener('timeupdate', function wait() {
          if (video.currentTime > 0.3) { video.removeEventListener('timeupdate', wait); resolve() }
        })))
        await video.click({position: {x: 30, y: 80}})
        assert.ok(await video.evaluate(video => !video.paused && !video.muted && !video.loop && video.currentTime < 0.5), `${path} ${viewportWidth} hero restarts with sound`)
        await video.click({position: {x: 30, y: 80}})
        await state('.hero-video', 'paused')
        assert.ok(await video.evaluate(video => video.paused), path)
        for (const part of ['.player-corner', '.player-bar', '.player-big']) await settle(part, 1)
        await video.click({position: {x: 30, y: 80}})
        await state('.hero-video', 'playing')
        assert.equal(await video.evaluate(video => video.paused), false, path)
        // Controls fade about 2 s after the last pointer move and come back on the next one.
        // Time the last pointer move inside the page, so a slow round trip cannot skew the 2 s window.
        const box = await hero.boundingBox()
        await watch.evaluate(() => {
          window.lastMove = null
          addEventListener('pointermove', () => { window.lastMove = performance.now() }, {capture: true})
        })
        await watch.mouse.move(box.x + box.width / 2, box.y + box.height / 3)
        for (const part of ['.player-corner', '.player-bar']) await settle(part, 1)
        await watch.waitForTimeout(1000)
        const early = await hero.locator('.player-corner').evaluate(node => ({since: performance.now() - window.lastMove, opacity: Number(getComputedStyle(node).opacity)}))
        assert.ok(await watch.evaluate(() => window.lastMove !== null), `${path} ${viewportWidth} pointer move reached the page`)
        if (early.since < 1800) assert.equal(early.opacity, 1, `${path} ${viewportWidth} still visible ${Math.round(early.since)} ms after the move`)
        for (const part of ['.player-corner', '.player-bar']) await settle(part, 0)
        const faded = await watch.evaluate(() => performance.now() - window.lastMove)
        assert.ok(faded >= 1900, `${path} ${viewportWidth} controls faded ${Math.round(faded)} ms after the move`)
        await watch.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 3 + 10)
        for (const part of ['.player-corner', '.player-bar']) await settle(part, 1)
        // 44 px corner targets on phones (40 on desktop), apart from each other and from the bar's hit area.
        const hit = viewportWidth === 375 ? 44 : 40
        const [mute, full, bar] = await Promise.all(['.player-mute', '.player-full', '.player-bar'].map(name => hero.locator(name).boundingBox()))
        for (const button of [mute, full]) assert.ok(button.width >= hit && button.height >= hit, `${path} ${viewportWidth} corner button size`)
        const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
        assert.ok(!overlap(mute, full) && !overlap(mute, bar) && !overlap(full, bar), `${path} ${viewportWidth} no overlapping hit areas`)
        assert.ok(bar.width >= box.width - 8 && bar.y + bar.height >= box.y + box.height - 3, `${path} ${viewportWidth} bar on the bottom edge`)
        // Keyboard: K pauses, the arrows seek 5 s, M mutes; keyboard focus keeps the controls up.
        await hero.focus()
        await watch.keyboard.press('k')
        await state('.hero-video', 'paused')
        const before = await video.evaluate(video => video.currentTime)
        await watch.keyboard.press('ArrowRight')
        assert.ok(Math.abs(await video.evaluate(video => video.currentTime) - before - 5) < 0.6, `${path} ${viewportWidth} arrow seeks`)
        await watch.keyboard.press('m')
        assert.ok(await video.evaluate(video => video.muted), path)
        await watch.keyboard.press('m')
        // Scrubbing: a press on the bar jumps to that point.
        await watch.mouse.click(bar.x + bar.width / 2, bar.y + bar.height - 4)
        const half = await video.evaluate(video => video.currentTime / video.duration)
        assert.ok(Math.abs(half - 0.5) < 0.05, `${path} ${viewportWidth} bar seeks (${half})`)
        // The voice demo waits on its poster, then plays with sound and pauses the hero.
        const voice = watch.locator('#voice .player')
        await voice.scrollIntoViewIfNeeded()
        assert.equal(await voice.getAttribute('data-state'), 'poster', path)
        await lowDisc(voice, `${path} ${viewportWidth} voice`)
        await voice.locator('.player-big').click()
        await voice.locator('video').evaluate(video => (!video.paused && video.readyState >= 3) || new Promise(resolve => video.addEventListener('playing', resolve, {once: true})))
        assert.ok(await voice.locator('video').evaluate(video => !video.paused && !video.muted), `${path} ${viewportWidth} voice plays with sound`)
        await state('#voice .player', 'playing')
        await voice.locator('video').click({position: {x: 30, y: 80}})
        await state('#voice .player', 'paused')
      }
      // The guide's last step uses the same player.
      for (const path of ['/guide', '/zh/guide']) {
        await watch.goto(origin + path)
        assert.equal(await watch.locator('video[controls]').count(), 0, path)
        const step = watch.locator('#addon .player')
        await step.scrollIntoViewIfNeeded()
        await lowDisc(step, `${path} ${viewportWidth} step 5`)
        assert.ok(await step.locator('.player-big').isVisible(), path)
        await step.locator('.player-big').click()
        await step.locator('video').evaluate(video => (!video.paused && video.readyState >= 3) || new Promise(resolve => video.addEventListener('playing', resolve, {once: true})))
        assert.ok(await step.locator('video').evaluate(video => !video.paused && !video.muted), path)
        // On the last frame the poster comes back with a replay button.
        await step.locator('video').evaluate(video => { video.currentTime = video.duration - 0.2 })
        await state('#addon .player', 'ended')
        assert.equal(await step.locator('.player-big').getAttribute('aria-label'), path === '/guide' ? 'Replay video' : '重新播放')
      }
      await watch.context().close()
    }
    for (const viewportWidth of [375, 1440]) {
      const rendered = await sitePage({viewport: {width: viewportWidth, height: 820}, isMobile: viewportWidth === 375})
      await rendered.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {value: {
          writeText: async value => { window.copyValue = value },
        }})
      })
      for (const path of ['/', '/zh', '/guide', '/zh/guide']) {
        await rendered.goto(origin + path)
        const brokenHeadings = await rendered.evaluate(async () => {
          await document.fonts.ready
          const tabs = [...document.querySelectorAll('input[name="app"], input[name="os"]')]
          const checked = tabs.filter(tab => tab.checked)
          const broken = new Set()
          for (const tab of tabs) {
            tab.checked = true
            for (const phrase of document.querySelectorAll('.block-title em, #voice .block-title span')) {
              const lines = phrase.getClientRects()
              if (!lines.length) continue
              const column = phrase.closest('.block-text').getBoundingClientRect()
              if (lines.length > 1 || lines[0].right > column.right + 1) {
                broken.add(phrase.closest('.block-title').textContent)
              }
            }
          }
          for (const tab of checked) tab.checked = true
          return [...broken]
        })
        assert.deepEqual(brokenHeadings, [], `${path} at ${viewportWidth}px: heading phrases stay on one line and fit`)
        assert.equal(await rendered.locator('.copy-button[hidden]').count(), 0, path)
        await rendered.locator('label[for="app-gemini"]').click()
        const button = rendered.locator('.p-gemini .url .copy-button')
        assert.ok(await button.isVisible(), path)
        const hit = viewportWidth === 375 ? 44 : 40
        const {width, height} = await button.boundingBox()
        assert.ok(width >= hit && height >= hit, path)
        assert.ok(await rendered.locator('.p-gemini .url code').evaluate(code =>
          getComputedStyle(code).whiteSpace === 'nowrap' && code.scrollWidth <= code.clientWidth), path)
        const appTabs = rendered.locator('.tablist:has(label[for="app-claude"])')
        assert.ok(await appTabs.evaluate(el => el.scrollWidth <= el.clientWidth), path)
        assert.ok(await appTabs.locator('label').evaluateAll(labels =>
          labels.every(label => label.scrollWidth <= label.clientWidth)), path)
        assert.ok(await rendered.evaluate(() => document.documentElement.scrollWidth) === viewportWidth, path)
        assert.equal(await rendered.locator('.screens .screen').count(), 2, path)
        assert.ok(await rendered.locator('.screens .addr').evaluateAll(addresses =>
          addresses.every(address => {
            const style = getComputedStyle(address)
            const availableHeight = address.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
            return availableHeight <= parseFloat(style.lineHeight) + 1 && address.scrollWidth <= address.clientWidth
          })), path)
        if (path === '/guide' || path === '/zh/guide') {
          // The addon steps keep the page's side padding on phones.
          const insets = await rendered.locator('#addon .block-title, #addon .block-line, #addon .addon-head h2').evaluateAll(nodes =>
            nodes.map(node => [node.getBoundingClientRect().left, innerWidth - node.getBoundingClientRect().right]))
          assert.ok(insets.length >= 11 && insets.every(([left, right]) => left >= 16 && right >= 16), `${path} addon side padding`)
        }
        if (path === '/' || path === '/zh') {
          const video = await rendered.locator('#voice .player').boundingBox()
          assert.ok(Math.abs(video.width * 4 / 3 - video.height) < 1, path)
          await rendered.locator('#voice a').click()
          assert.ok(await rendered.locator('#app-chatgpt').isChecked(), path)
        } else {
          await rendered.locator('label[for="app-chatgpt"]').click()
          await rendered.locator('.p-chatgpt summary').click()
          assert.ok(await rendered.locator('.p-chatgpt .voice-steps').isVisible(), path)
        }
        const chatgptPanel = rendered.locator('.p-chatgpt')
        const chatgptCopy = chatgptPanel.locator('.url .copy-button')
        assert.ok(await chatgptPanel.isVisible(), path)
        assert.ok(await chatgptCopy.isVisible(), path)
        assert.ok(await chatgptPanel.locator('.url code').evaluate(code =>
          code.scrollWidth <= code.clientWidth), path)
        await chatgptCopy.click()
        assert.equal(await rendered.evaluate(() => window.copyValue), MCP_URL, path)
        await rendered.locator('label[for="app-claude"]').click()
        const claudePanel = rendered.locator('.p-claude')
        const claudeButton = claudePanel.getByRole('link', {name: /Open Claude|打开 Claude/})
        // The tab swap is a CSS :checked rule; wait for it rather than sampling once, and name the tab if it is wrong.
        await claudeButton.waitFor({state: 'visible', timeout: 5000}).catch(async () => {
          assert.fail(`${path} ${viewportWidth}: Claude panel hidden, checked tab ${await rendered.evaluate(() => document.querySelector('input[name="app"]:checked')?.id)}, scrollY ${await rendered.evaluate(() => scrollY)}`)
        })
        assert.equal(await claudeButton.getAttribute('href'), claudeUrl, path)
        assert.match(await claudePanel.textContent(), /Continue.*Connect/s, path)
        assert.ok(await appTabs.locator('label').evaluateAll((labels, hit) =>
          labels.every(label => label.offsetHeight >= hit && label.offsetWidth >= hit), hit), path)
        if (path === '/' || path === '/zh') {
          const instructions = chatgptPanel.locator('.instructions')
          await rendered.locator('label[for="app-chatgpt"]').click()
          assert.equal(await instructions.locator('.steps').isVisible(), false)
          await instructions.locator('summary').click()
          assert.ok(await instructions.locator('.steps').isVisible())
          if (viewportWidth === 1440) {
            await rendered.locator('nav a[href$="#hosting"]').click()
            await rendered.locator('#hosting details[open]').waitFor()
          } else {
            await rendered.locator('#hosting summary').click()
          }
          // The hosting anchor can still be scrolling. Measure both cards in one frame.
          const tops = await rendered.locator('.host-option').evaluateAll(cards =>
            cards.map(card => card.getBoundingClientRect().top))
          assert.equal(tops.length, 2)
          assert.equal(tops[0] === tops[1], viewportWidth === 1440, path)
          for (const [kind, expected] of hostingSnippets) {
            const block = rendered.locator(`#hosting .copy-${kind}`)
            const pre = block.locator('pre')
            assert.ok(await pre.evaluate(element => {
              const style = getComputedStyle(element)
              const overflows = element.scrollWidth > element.clientWidth
              element.scrollLeft = element.scrollWidth
              return style.whiteSpace === 'pre' && style.overflowX === 'auto' && (!overflows || element.scrollLeft > 0)
            }), `${path} ${viewportWidth} ${kind}`)
            const copy = block.locator('button')
            assert.ok(await copy.isVisible(), kind)
            assert.ok((await copy.boundingBox()).height >= hit, kind)
            assert.ok(await copy.evaluate(button => {
              const codeBox = button.previousElementSibling.getBoundingClientRect()
              const buttonBox = button.getBoundingClientRect()
              return buttonBox.top >= codeBox.bottom - 0.5 && Math.abs(buttonBox.right - codeBox.right) <= 0.5
            }), `${path} ${viewportWidth} ${kind}`)
            await copy.click()
            assert.equal(await rendered.evaluate(() => window.copyValue), expected, kind)
          }
        }
        for (const [id, name, url, menus] of remoteApps) {
          await rendered.locator(`label[for="app-${id}"]`).click()
          const panel = rendered.locator(`.p-${id}`)
          const open = panel.getByRole('link', {name: new RegExp(name)})
          assert.ok(await open.isVisible(), path)
          assert.equal(await open.getAttribute('href'), url, path)
          assert.ok((await panel.textContent()).includes(menus), path)
          assert.ok(await panel.locator('.url .copy-button').isVisible(), path)
          assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth), path)
        }
      }
      for (const [guide, home] of [['/guide', '/'], ['/zh/guide', '/zh']]) {
        await rendered.goto(origin + guide)
        await rendered.locator('.guide-intro a[href*="source=armory"]').click()
        assert.equal(rendered.url(), origin + home + '?source=armory#start')
        assert.ok(await rendered.locator('#start p').first().isVisible(), home)
        assert.ok(await rendered.locator('.approval').isVisible(), home)
        const pairing = rendered.locator('.approval .more-line')
        assert.equal(await pairing.locator('p').first().isVisible(), false, home)
        await pairing.locator('summary').click()
        assert.ok(await pairing.locator('p').first().isVisible(), home)
        assert.ok((await pairing.locator('summary').boundingBox()).height >= (viewportWidth === 375 ? 44 : 40), home)
      }
      await rendered.context().close()
    }
    console.log('site browser ok: bilingual 375/1440 px platform links, installer pages and no-JS downloads, voice and illustrated setup and hosting')
  } finally {
    await browser.close()
  }
}

const pictureGuides = [
  {
    html: guideEn, lang: 'en', tag: 'en', home: '/', path: '/guide', other: '/zh/guide',
    apps: ['chatgpt'],
    headings: ['Install ForeverLink', 'ChatGPT: add ForeverLink', 'Allow read access', 'Ask about your gear'],
    disclaimer: 'Unofficial fan project by Just Joe Technologies Inc., not affiliated with or endorsed by Blizzard Entertainment.',
  },
  {
    html: guideZh, lang: 'zh', tag: 'zh-CN', home: '/zh', path: '/zh/guide', other: '/guide',
    apps: ['doubao', 'kimi', 'chatgpt'],
    headings: ['安装 ForeverLink 客户端', '豆包：添加 ForeverLink', '允许读取角色数据', '试着问问你的装备'],
    disclaimer: 'Just Joe Technologies Inc. 的非官方玩家项目，与暴雪娱乐无关，也未获其认可。',
  },
]
for (const [lang, home, guide] of [['en', en, guideEn], ['zh', zh, guideZh]]) {
  for (const html of [home, guide]) {
    const panel = html.split('<div class="panel p-chatgpt">')[1].split('<div class="panel ')[0]
    const steps = panel.match(/<ol class="steps">(.*?)<\/ol>/s)[1]
    assert.match(panel, new RegExp(`<div class="url">.*?<code tabindex="0">${MCP_URL}</code>.*?class="copy-button"`, 's'))
    assert.match(steps, /Plugins.*Add.*Add custom MCP server.*OAuth.*Connect/s)
    const note = panel.indexOf(lang === 'en' ? 'Needs a paid ChatGPT plan.' : '需要 ChatGPT 付费账号。')
    assert.ok(note >= 0 && note < panel.indexOf('<ol class="steps">'))
    assert.doesNotMatch(steps, /Name it <strong>ForeverLink|名称填 <strong>ForeverLink|@ForeverLink/)
    assert.doesNotMatch(steps, /upload|archive|ForeverLink-plugin|上传/i)
    const desktop = [...panel.matchAll(/<p class="fallback">(.*?)<\/p>/gs)].at(-1)[1]
    assert.equal(desktop, lang === 'en'
      ? 'Using the ChatGPT desktop app? You can upload <a href="/download/plugin">ForeverLink-plugin.zip</a> instead.'
      : '使用 ChatGPT 桌面应用？也可以上传 <a href="/download/plugin">ForeverLink-plugin.zip</a>。')
    assert.equal((panel.match(/href="\/download\/plugin"/g) ?? []).length, 1)
  }
}
for (const {html, lang, tag, home, path, other, apps, headings, disclaimer} of pictureGuides) {
  assert.ok(html.includes(`<html lang="${tag}">`), path)
  assert.ok(html.includes(`<link rel="canonical" href="https://wowforeverlink.com${path}">`), path)
  assert.ok(html.includes(`<a href="${other}" hreflang=`), 'switch to the other picture guide')
  assert.ok(html.includes(`href="${home}#connect"`), 'use the localized home setup for other assistants')
  const homeHtml = home === '/' ? en : zh
  assert.ok(homeHtml.includes(`<a class="nav-guide" href="${path}"`), 'home desktop nav links to the picture guide')
  const images = html.match(/<img src="\/guide\/[^>]*>/g) ?? []
  // The addon flow reuses the client download and ChatGPT pictures, plus one logo per addon site.
  const imageIds = ['install', 'mac1', ...apps, 'ask', 'consent', 'download', 'chatgpt']
  const addonLogos = ['curseforge', 'wago', 'wowinterface']
  assert.equal(images.length, imageIds.length + addonLogos.length, path)
  for (const id of addonLogos) {
    const src = `/guide/addon-${id}.webp`
    assert.ok(images.some(image => image.includes(`src="${src}" width="36" height="36" alt="" loading="lazy"`)), src)
    assert.ok(existsSync(new URL(`../site/public${src}`, import.meta.url)), src)
  }
  for (const id of imageIds) {
    const src = `/guide/${id}-${lang}.webp`
    const img = images.find(image => image.includes(`src="${src}"`))
    assert.ok(img, src)
    // The addon flow's download picture repeats its "Install steps" link, so it is decorative.
    assert.match(img, id === 'download' ? /width="1024" height="512" alt="" / : /width="1024" height="512".*alt="[^"]+"/, src)
    assert.equal(img.includes('loading="lazy"'), id !== 'install', src)
    assert.ok(existsSync(new URL(`../site/public${src}`, import.meta.url)), src)
  }
  const guideHeadings = [...html.matchAll(/<h2 class="block-title">(.*?)<\/h2>/g)].map(match => match[1].replace(/<[^>]+>/g, ''))
  assert.deepEqual([guideHeadings[0], guideHeadings[2], ...guideHeadings.slice(-2)], headings, path)
  assert.doesNotMatch(html, /class="guide-(?:heading|row|art)"/, path)
  assert.doesNotMatch(html, /src="\/guide\/(?:approve|trouble|qwen)-/, path)
  assert.ok(html.includes(`<code tabindex="0">${MCP_URL}</code>`), 'selectable MCP URL')
  assert.ok(html.includes('curl -fsSL https://wowforeverlink.com/mac | bash'), 'Mac command')
  assert.ok(html.includes('href="/download/windows"'), 'Windows download')
  assert.ok(html.includes('<a href="/download/plugin">'), 'AI plugin download')
  assert.match(html, /<details class="more-line"><summary>(?:Stuck\?|卡住了？)<\/summary>/, path)
  assert.ok(html.includes('<code>/flk guide</code>'), 'reopen the in-game guide')
  // The addon flow: download (client or addon sites with the Forever version), enable, client, connect, voice.
  const addon = html.match(/<section class="guide-step addon-flow" id="addon">([\s\S]*?)<\/section>/)?.[1]
  assert.ok(addon && html.indexOf('id="addon"') > html.indexOf('id="guide-ask"') && html.indexOf('id="addon"') < html.indexOf('id="guide-trouble"'), path)
  assert.ok(html.match(/<div class="guide-intro">[\s\S]*?<\/div>/)[0].includes('href="#addon"'), path)
  for (const href of ['https://www.curseforge.com/wow/addons/foreverlink', 'https://addons.wago.io/addons/foreverlink',
    'https://www.wowinterface.com/downloads/info27374-ForeverLink.html', 'https://github.com/hubeiqiao/foreverlink/releases/latest',
    `${home === '/' ? '' : '/zh'}${windowsStart}`, `${home === '/' ? '' : '/zh'}${macStart}`, '#install', '#app-chatgpt', home]) {
    assert.ok(addon.includes(`href="${href}"`), href)
  }
  for (const text of ['<strong>Forever</strong>', '<code>/reload</code>', '<code>/flk</code>', '<code>/flk settings</code>',
    'Esc →', 'ForeverLink.toc', 'World of Warcraft\\_forever_\\Interface\\AddOns\\ForeverLink\\', '/Applications/World of Warcraft/_forever_/Interface/AddOns/ForeverLink/',
    lang === 'en' ? 'WoW Forever only' : '目前只支持《魔兽世界：无限》']) {
    assert.ok(addon.includes(text), text)
  }
  assert.equal((addon.match(/<h3 class="block-title">/g) ?? []).length, 5, path)
  assert.doesNotMatch(addon, /<ol\b|Step \d|第 ?\d ?步/, path)
  assert.ok(html.match(/<footer>[\s\S]*<\/footer>/)?.[0].includes(disclaimer), path)
}

{
  const path = '/guide/approve-zh.webp'
  const url = `https://wowforeverlink.com${path}`
  const bytes = await readFile(new URL(`../site/public${path}`, import.meta.url))
  const files = {fetch: async request => {
    assert.equal(request.url, url)
    return new Response(request.method === 'HEAD' ? null : bytes, {headers: {'Content-Length': String(bytes.length)}})
  }}
  const response = await handle(new Request(url), {files})
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Content-Type'), 'image/webp')
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=2592000')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
}

for (const [language, path] of [
  [null, '/guide'], ['en-US,en;q=0.9,zh-CN;q=0.8', '/guide'],
  ['zh-CN,zh;q=0.9,en;q=0.8', '/zh/guide'], ['en;q=0.5,zh-TW;q=0.9', '/zh/guide'],
  ['fr,zh;q=0', '/guide'],
]) {
  const response = await get('/go', language ? {headers: {'Accept-Language': language}} : {})
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('Location'), `https://wowforeverlink.com${path}`)
  assert.equal(response.headers.get('Vary'), 'Accept-Language')
}

assert.match(en, /<html lang="en">/)
assert.match(zh, /<html lang="zh-CN">/)
assert.match(privacy, /<html lang="zh-CN">/)
assert.doesNotMatch(en, /read-only and live|>live</i, 'say near-live, not live')
assert.ok(!zh.replace(/<script[\s\S]*?<\/script>|<head>[\s\S]*?<\/head>/g, '').includes('WoW Forever'), 'zh body uses 魔兽世界：无限')
for (const html of [en, zh]) {
  const ldJson = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1])
  const types = ldJson['@graph'].map(node => node['@type'])
  for (const type of ['Organization', 'WebSite', 'SoftwareApplication', 'FAQPage']) assert.ok(types.includes(type), type)
  const faq = ldJson['@graph'].find(node => node['@type'] === 'FAQPage').mainEntity
  assert.equal(faq.length, (html.match(/<details><summary>/g) || []).length)
  assert.equal(faq.length, 7)
  assert.match(html, /<meta name="twitter:title"/)
}
assert.match(en, /Unofficial fan project by Just Joe Technologies Inc\., not affiliated with or endorsed by Blizzard Entertainment\./)
assert.match(zh, /与暴雪娱乐无关/)
assert.match(privacy, /与暴雪娱乐无关/)

for (const html of [en, zh]) {
  assert.ok(html.includes(MCP_URL), 'MCP URL')
  assert.match(html, /<strong>ForeverLink Pairing<\/strong>/)
  assert.doesNotMatch(html, /http:\/\/127\.0\.0\.1:47615/)
  assert.ok(html.includes('https://mcp.wowforeverlink.com/icon.png'), 'brand icon')
}
for (const [html, names] of [[en, ['ChatGPT', 'Claude', ...remoteApps.map(([, name]) => name)]], [zh, ['ChatGPT', 'Claude', 'WorkBuddy', '豆包', '千问办公', 'Kimi']]]) {
  for (const app of names) assert.match(html, new RegExp(`<label for="app-[a-z]+">(?:<svg[\\s\\S]*?</svg>|<img[^>]*>)?[^<]*${app}`), app)
  assert.ok(html.includes('curseforge.com/wow/addons/foreverlink'), 'CurseForge')
  assert.match(html, /<footer>[\s\S]*docs\/ADDON-GUIDE[\s\S]*<\/footer>/, 'addon guide in the footer')
  for (const id of ['start', 'connect', 'hosting', 'faq']) assert.ok(html.includes(`id="${id}"`), id)
  assert.ok(html.includes('https://github.com/hubeiqiao/foreverlink'), 'GitHub')
  const policyPrefix = html === zh ? '/zh' : 'https://mcp.wowforeverlink.com'
  assert.ok(html.includes(`href="${policyPrefix}/terms"`), 'terms')
  assert.ok(html.includes(`href="${policyPrefix}/support"`), 'support')
  // Game icons load from the icon CDN; the repository holds none.
  assert.match(html, /src="https:\/\/wow\.zamimg\.com\/images\/wow\/icons\/large\/ability_marksmanship\.jpg"/)
  assert.ok(html.includes('url("/hero.jpg")') && html.includes('/fonts/cinzel.woff2'), 'hero and font')
}
assert.ok(en.includes('https://mcp.wowforeverlink.com/privacy'), 'English privacy')
for (const path of ['/zh/terms', '/zh/support']) {
  const localized = await get(path)
  assert.equal(localized.status, 302)
  assert.equal(localized.headers.get('Location'), 'https://mcp.wowforeverlink.com' + path)
}

assert.ok(zh.includes('href="/zh/privacy"'), 'Chinese privacy')
assert.match(en, /Allow read access/)
assert.match(zh, /允许读取/)
assert.match(zh, /「工作」模式/)
for (const html of [en, zh]) {
  for (const app of ['https://chatgpt.com/plugins', ...(html === zh ? ['https://www.workbuddy.cn/', 'https://www.doubao.com/download/desktop', 'https://qwenwork.cn/', 'https://www.kimi.com/products/download'] : [])]) {
    assert.ok(html.includes(`href="${app}"`), app)
  }
}

// Never call Forever a private server or mention a realm.
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
assert.equal(pkg.scripts.site, 'node server/deploy.mjs --site')
for (const [name, html] of Object.entries({en, zh, privacy, guideEn, guideZh})) {
  assert.doesNotMatch(html, /private server|私服|\brealms?\b/i, name)
}

// Routing
let response = await get('/connect?x=1', {}, 'www.wowforeverlink.com')
assert.equal(response.status, 301)
assert.equal(response.headers.get('Location'), 'https://wowforeverlink.com/connect?x=1')
for (const path of ['/privacy', '/terms', '/support', '/icon.png']) {
  response = await get(path)
  assert.equal(response.status, 302, path)
  assert.equal(response.headers.get('Location'), 'https://mcp.wowforeverlink.com' + path)
}
for (const path of ['/mcp', '/authorize', '/token', '/register', '/.well-known/oauth-authorization-server']) {
  assert.equal((await get(path)).status, 404, path)
}
response = await get('/hero.jpg')
assert.equal(response.headers.get('Content-Type'), 'image/jpeg')
assert.deepEqual(Buffer.from(await response.arrayBuffer()), hero)
response = await get('/fonts/cinzel.woff2')
assert.equal(response.headers.get('Content-Type'), 'font/woff2')
assert.match(response.headers.get('Cache-Control'), /immutable/)
assert.match((await get('/')).headers.get('Content-Security-Policy'), /img-src 'self' https:\/\/mcp\.wowforeverlink\.com https:\/\/wow\.zamimg\.com https:\/\/glama\.ai; font-src 'self'; media-src 'self'/)
response = await get('/', {method: 'POST', body: 'x'})
assert.equal(response.status, 405)
response = await get('/', {method: 'HEAD'})
assert.equal(response.status, 200)
assert.equal(await response.text(), '')
assert.match(await (await get('/robots.txt')).text(), /User-agent: GPTBot\nAllow: \/[\s\S]*Sitemap: https:\/\/wowforeverlink\.com\/sitemap\.xml/)
const llmsTxt = await get('/llms.txt')
assert.match(llmsTxt.headers.get('Content-Type'), /text\/markdown/)
const llmsBody = await llmsTxt.text()
const chatgptLlms = llmsBody.split('### ChatGPT')[1].split('### Claude')[0]
assert.match(chatgptLlms, /Plugins → Add → Add custom MCP server.*OAuth.*Connect.*Using the ChatGPT desktop app/s)
assert.match(chatgptLlms, /ForeverLink-plugin\.zip \(https:\/\/wowforeverlink\.com\/download\/plugin\)/)
assert.match(llmsBody, /### Claude[\s\S]*### Gemini[\s\S]*### Grok[\s\S]*### Perplexity[\s\S]*### Le Chat by Mistral/)
for (const [, , , menus] of remoteApps) assert.ok(llmsBody.includes(menus))
assert.ok(llmsBody.includes(geminiEligibility))
assert.match(llmsBody.split('## FAQ')[0].trimEnd(), /Any other assistant that supports remote MCP with OAuth: add the server URL and sign in\.$/)
assert.match(llmsBody, /^# ForeverLink\n\n> /)
assert.ok(llmsBody.includes('https://mcp.wowforeverlink.com/mcp') && !/<[a-z]/.test(llmsBody))
assert.match(llmsBody, /## Setup[\s\S]*\/download\/windows[\s\S]*Approve on this computer[\s\S]*Allow and connect[\s\S]*Get a pairing code[\s\S]*\/flk guide[\s\S]*## Connect an assistant/)
assert.doesNotMatch(llmsBody, oldFlow)
assert.ok(llmsBody.includes('Windows details (https://github.com/hubeiqiao/foreverlink/blob/main/docs/WINDOWS.md)'))
assert.doesNotMatch(llmsBody, mainlandApps)
assert.doesNotMatch(llmsBody, /ForeverLinkCopy|foreverlinkCopy|Copied/)
assert.ok(llmsBody.includes('Questions or bugs? Open an issue on GitHub (https://github.com/hubeiqiao/foreverlink/issues) or message @hubeiqiao on X (https://x.com/hubeiqiao).'))
assert.ok(llmsBody.includes('有问题欢迎反馈：在 GitHub (https://github.com/hubeiqiao/foreverlink/issues) 提 issue，或在 X 上找 @hubeiqiao (https://x.com/hubeiqiao)。'))
const sitemap = await (await get('/sitemap.xml')).text()
assert.match(sitemap, /hreflang="zh-CN" href="https:\/\/wowforeverlink\.com\/zh"/)
assert.match(sitemap, /<loc>https:\/\/wowforeverlink\.com\/zh\/privacy<\/loc>/)
for (const {path} of pictureGuides) {
  const url = `https://wowforeverlink.com${path}`
  assert.ok(llmsBody.includes(url), url)
  const item = sitemap.split('<url>').find(entry => entry.startsWith(`<loc>${url}</loc>`))
  assert.ok(item, url)
  for (const [lang, alternate] of [['en', '/guide'], ['zh-CN', '/zh/guide'], ['x-default', '/guide']]) {
    assert.ok(item.includes(`hreflang="${lang}" href="https://wowforeverlink.com${alternate}"`), `${path} ${lang}`)
  }
}
for (const variant of [macStart, '/zh' + macStart]) {
  const item = sitemap.split('<url>').find(entry => entry.startsWith(`<loc>https://wowforeverlink.com${variant}</loc>`))
  assert.ok(item?.includes(`hreflang="en" href="https://wowforeverlink.com${macStart}"`), variant)
  assert.ok(item.includes(`hreflang="zh-CN" href="https://wowforeverlink.com/zh${macStart}"`), variant)
}
// The Windows start pages refresh into the installer download: noindex and out of the sitemap.
for (const variant of [windowsStart, '/zh' + windowsStart]) assert.ok(!sitemap.includes(`<loc>https://wowforeverlink.com${variant}</loc>`), variant)
for (const html of [downloadWinEn, downloadWinZh]) assert.ok(html.includes('<meta name="robots" content="noindex, follow">'))

// The English policy links the translation, and both describe self-hosted and local setups.
const policy = await readFile(new URL('../cloud/privacy.html', import.meta.url), 'utf8')
assert.ok(policy.includes('https://wowforeverlink.com/zh/privacy'))
assert.match(policy, /Self-hosted and local setups/)
assert.match(privacy, /自托管与本地模式/)

for (const html of [await (await get('/')).text(), await (await get('/zh')).text()]) {
  assert.ok(html.includes('<a class="glama" href="https://glama.ai/mcp/connectors/io.github.hubeiqiao/foreverlink"><img src="https://glama.ai/mcp/connectors/io.github.hubeiqiao/foreverlink/badges/score.svg" alt="ForeverLink MCP connector on Glama"'))
}

// Range requests on the film (Safari needs 206).
{
  const {readFileSync} = await import('node:fs')
  const bytes = readFileSync(new URL('../site/public/media/film-en.mp4', import.meta.url))
  const methods = []
  const files = {fetch: async req => {
    methods.push(req.method)
    if (new URL(req.url).pathname !== '/media/film-en.mp4') return new Response('no', {status: 404})
    return new Response(req.method === 'HEAD' ? null : bytes, {headers: {'Content-Type': 'video/mp4', 'Content-Length': String(bytes.length)}})
  }}
  const at = (range, path = '/media/film-en.mp4') => handle(new Request(`https://wowforeverlink.com${path}`, {headers: range ? {Range: range} : {}}), {files})
  let r = await at('bytes=0-1')
  assert.equal(r.status, 206); assert.equal(r.headers.get('Content-Range'), `bytes 0-1/${bytes.length}`); assert.equal((await r.arrayBuffer()).byteLength, 2)
  r = await at('bytes=100-')
  assert.equal(r.status, 206); assert.equal((await r.arrayBuffer()).byteLength, bytes.length - 100)
  r = await at('bytes=-10')
  assert.equal(r.status, 206); assert.equal((await r.arrayBuffer()).byteLength, 10)
  assert.equal((await at(`bytes=${bytes.length}-`)).status, 416)
  r = await at(null)
  assert.equal(r.status, 200); assert.equal(r.headers.get('Accept-Ranges'), 'bytes')
  assert.equal((await at(null, '/media/nope.mp4')).status, 404)
  const head = await handle(new Request('https://wowforeverlink.com/media/film-en.mp4', {method: 'HEAD'}), {files})
  assert.equal(methods.at(-1), 'HEAD')
  assert.equal(head.headers.get('Content-Length'), String(bytes.length))
  assert.equal(await head.text(), '')
  // Static Assets may stream a big file with no Content-Length: Range must still get a 206.
  const chunked = {fetch: async () => new Response(new ReadableStream({start(c) { c.enqueue(bytes.subarray(0, 50)); c.enqueue(bytes.subarray(50)); c.close() }}), {headers: {'Content-Type': 'video/mp4'}})}
  r = await handle(new Request('https://wowforeverlink.com/media/film-en.mp4', {headers: {Range: 'bytes=10-19'}}), {files: chunked})
  assert.equal(r.status, 206); assert.equal(r.headers.get('Content-Range'), `bytes 10-19/${bytes.length}`)
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [...bytes.subarray(10, 20)])
}

for (const [lang, home, guide, [approve, allow, finish, summary, fallback]] of [
  ['en', en, guideEn, ['Approve on this computer', 'Allow and connect', '<span class="action-name">Connect</span>', 'Approval didn’t work?', 'click <strong>Continue</strong>, then <strong>Allow read access</strong>']],
  ['zh', zh, guideZh, ['在这台电脑上批准', '允许并连接', '<span class="action-name">连接</span>', '批准没成功？', '点<strong>「继续」</strong>，再点<strong>「允许读取」</strong>']],
]) {
  for (const html of [home, guide]) {
    const screens = html.match(/<ol class="screens">([\s\S]*?)<\/ol>/)[1]
    // Allow and connect is the last click: the Cloud finish page returns to the AI app by itself.
    assert.equal((screens.match(/<li class="screen/g) ?? []).length, 2, lang)
    assert.ok(screens.indexOf(approve) < screens.indexOf(allow), lang)
    assert.ok(!screens.includes(finish), lang)
    assert.ok(html.indexOf('id="app-chatgpt"') < html.indexOf('<ol class="screens">'), lang)
    assert.ok(html.includes(`<details class="more-line"><summary>${summary}</summary>`), lang)
    assert.ok(html.includes(fallback), lang)
    assert.ok(screens.includes('<span class="addr">127.0.0.1:47615</span>'), lang)
    assert.match(screens, /Demohunter<\/b> · (?:Level 60 Hunter|60 级猎人)/, lang)
  }
}

// Assistant logos and the display font.
for (const logo of ['workbuddy.svg', 'doubao.png', 'qwenwork.png', 'kimi.png']) assert.ok(zh.includes(`src="/logos/${logo}"`), logo)
for (const [html, count] of [[en, 6], [zh, 10], [guideEn, 6], [guideZh, 10]]) {
  assert.equal((html.match(/<label for="app-[a-z]+">(<svg class="logo-svg"|<img class="logo-img")/g) || []).length, count)
}
assert.equal((await handle(new Request('https://wowforeverlink.com/fonts/cinzel-decorative.woff2'), {display: new Uint8Array([1])})).headers.get('Content-Type'), 'font/woff2')

// Immutable helper selection ignores releases that are incomplete, mutable or disagree with the manifest.
{
  const proxy = (path, upstream, init) => handle(new Request(`https://wowforeverlink.com/download/${path}`, init), {upstream})
  const names = {'ForeverLinkSetup.exe': 'MZ', 'ForeverLinkSetup-macos': 'Mach-O', 'SHA256SUMS.txt': 'checksum', 'ForeverLink-plugin.zip': 'PK'}
  const manifest = {version: 1, tag: 'v1.2.3', assets: Object.fromEntries(Object.entries(names)
    .map(([name, body]) => [name, {size: body.length, sha256: 'a'.repeat(64)}]))}
  const good = {tag_name: manifest.tag, immutable: true, assets: [
    {name: 'helper-manifest.json', size: 500},
    ...Object.entries(manifest.assets).map(([name, meta]) => ({name, state: 'uploaded', size: meta.size, digest: 'sha256:' + meta.sha256})),
  ]}
  const calls = []
  let binaryFailure = false
  const upstream = async (url, options) => {
    calls.push(url)
    assert.equal(options.cf.cacheTtlByStatus['201-599'], -1)
    if (new URL(url).hostname === 'api.github.com') return Response.json([
      {tag_name: 'v1.2.5', immutable: true, assets: []},
      {...good, tag_name: 'v1.2.4', immutable: false}, good,
    ])
    assert.match(url, /\/download\/v1\.2\.3\//)
    if (url.endsWith('helper-manifest.json')) return Response.json(manifest)
    const body = names[url.split('/').at(-1)]
    return binaryFailure ? new Response(null, {status: 503}) : new Response(body, {headers: {'Content-Length': String(body.length)}})
  }
  const withReleaseCache = path => handle(new Request(`https://wowforeverlink.com${path}`), {upstream})
  assert.doesNotMatch(await (await withReleaseCache('/')).text(), /<li>v1\.2\.3<\/li>/)
  assert.equal(calls.length, 0, 'a cold homepage does not request release data')
  const latest = await proxy('latest', upstream)
  assert.equal(await latest.text(), 'v1.2.3\n')
  assert.equal(latest.headers.get('Cache-Control'), 'public, max-age=60')
  for (const path of ['/', '/zh']) assert.doesNotMatch(await (await withReleaseCache(path)).text(), /<li>v1\.2\.3<\/li>/)
  const windows = await proxy('windows', upstream)
  assert.equal(windows.headers.get('X-ForeverLink-Release'), 'v1.2.3')
  assert.equal(await windows.text(), 'MZ')
  const mac = await proxy('mac?tag=v1.2.3', upstream)
  assert.match(mac.headers.get('Cache-Control'), /immutable/)
  assert.equal(mac.headers.get('X-ForeverLink-SHA256'), 'a'.repeat(64))
  assert.equal(await mac.text(), 'Mach-O')
  assert.equal(await (await proxy('sha256sums?tag=v1.2.3', upstream)).text(), 'checksum')
  assert.equal(await (await proxy('mac?tag=v1.2.3', upstream, {method: 'HEAD'})).text(), '')
  const plugin = await proxy('plugin', upstream)
  assert.equal(plugin.headers.get('Content-Type'), 'application/zip')
  assert.equal(plugin.headers.get('Content-Disposition'), 'attachment; filename="ForeverLink-plugin.zip"')
  assert.equal(await plugin.text(), 'PK')
  assert.equal(calls.length, 7)
  assert.equal(await verifySiteDownloads(upstream), 'v1.2.3')
  assert.equal((await proxy('mac?tag=v1%2F..', upstream)).status, 400)
  binaryFailure = true
  await assert.rejects(verifySiteDownloads(upstream), /complete immutable helper release/)
  for (const path of ['mac', 'windows']) {
    const response = await proxy(path, upstream)
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.match(await response.text(), /Verified download unavailable.*\n已验证的下载暂不可用/)
  }
  assert.equal((await proxy('windows', async () => new Response(null, {status: 503}))).status, 503)

  // A release without the plugin, or with a plugin entry that disagrees with GitHub, still serves the helpers,
  // and the plugin comes from the newest release whose entry checks out.
  const releaseFor = (tag, plugin) => {
    const assets = Object.fromEntries(Object.entries(manifest.assets).filter(([name]) => plugin || name !== 'ForeverLink-plugin.zip'))
    return {doc: {...manifest, tag, assets}, release: {tag_name: tag, immutable: true, assets: [{name: 'helper-manifest.json', size: 500},
      ...Object.entries(assets).map(([name, meta]) => ({name, state: 'uploaded', size: meta.size,
        digest: 'sha256:' + (plugin === 'bad' && name === 'ForeverLink-plugin.zip' ? 'b' : 'a').repeat(64)}))]}}
  }
  for (const [newest, older, pluginTag] of [[false, true, 'v1.2.3'], ['bad', true, 'v1.2.3'], [false, false, null]]) {
    const releases = [releaseFor('v1.2.4', newest), releaseFor('v1.2.3', older)]
    const mixed = async url => {
      if (new URL(url).hostname === 'api.github.com') return Response.json(releases.map(r => r.release))
      const [tag, file] = url.split('/').slice(-2)
      if (file === 'helper-manifest.json') return Response.json(releases.find(r => r.doc.tag === tag).doc)
      return new Response(names[file], {headers: {'Content-Length': String(names[file].length)}})
    }
    assert.equal((await proxy('windows', mixed)).headers.get('X-ForeverLink-Release'), 'v1.2.4')
    const zip = await proxy('plugin', mixed)
    assert.equal(zip.status, pluginTag ? 200 : 503)
    assert.equal(zip.headers.get('X-ForeverLink-Release'), pluginTag)
    if (pluginTag) assert.equal(await verifySiteDownloads(mixed), 'v1.2.4')
    else await assert.rejects(verifySiteDownloads(mixed), /ForeverLink-plugin\.zip/)
  }
}

for (const url of ['https://www.wowforeverlink.com/', 'https://wowforeverlink.com/go', 'https://wowforeverlink.com/support']) {
  const response = await handle(new Request(url, {headers: {'Accept-Language': 'zh-CN'}}))
  assert.ok(response.headers.has('Strict-Transport-Security'))
}

// The Terminal installer verifies the binary before making it executable.
{
  const response = await get('/mac')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('Content-Type'), /^text\/(plain|x-shellscript)/)
  const script = await response.text()
  assert.ok(script.startsWith('#!/bin/bash\n'))
  assert.match(script, /set -euo pipefail/)
  assert.match(script, /SHA256SUMS\.txt/)
  assert.match(script, /shasum -a 256/)
  assert.match(script, /exec 3<\/dev\/tty/)
  assert.equal(await (await get('/mac', {method: 'HEAD'})).text(), '')

  if (process.platform !== 'win32') {
    const fixture = mkdtempSync(join(tmpdir(), 'flk-mac-route-'))
    const payload = '#!/bin/bash\nprintf "Synthetic helper ran with %s\\n" "$1"\n[[ ! -t 0 ]] && ! read -r input\n'
    const checksum = createHash('sha256').update(payload).digest('hex')
    const harness = `
defaults() { printf '(\\n    "%s",\\n    "en-US"\\n)\\n' "$TEST_LANGUAGE"; }
mktemp() { command mkdir "$TEST_TMP/download" && printf '%s\\n' "$TEST_TMP/download"; }
curl() {
  local url="\${!#}" output="\${@: -2:1}" asset
  printf '%s\\n' "$url" >> "$TEST_TMP/requests"
  case "$url" in
    https://wowforeverlink.com/download/latest)
      [[ "$TEST_FAILURE" != latest ]] || return 22
      printf 'v1.2.3\\n'
      return ;;
    https://github.com/*/releases/latest)
      printf '%s\\n' "\${url%/latest}/tag/v1.2.3"
      return ;;
    https://wowforeverlink.com/download/sha256sums?tag=v1.2.3|https://github.com/*/releases/download/v1.2.3/SHA256SUMS.txt) asset=sha256sums ;;
    https://wowforeverlink.com/download/mac?tag=v1.2.3|https://github.com/*/releases/download/v1.2.3/ForeverLinkSetup-macos) asset=mac ;;
    *) exit 90 ;;
  esac
  if [[ "$url" == https://wowforeverlink.com/* && "$asset" == "$TEST_FAILURE" ]]; then return 22; fi
  if [[ "$asset" == mac ]]; then
    printf '%s' "$TEST_PAYLOAD" > "$output"
  else
    printf '%s  ForeverLinkSetup-macos\\n' "$TEST_SUM" > "$output"
  fi
}
: > "$TEST_TMP/requests"
# Linux hands Node child stdin over a socket, which /dev/stdin cannot open.
eval "$(cat)"
`
    const run = (input, sum, language, failure = '') => spawnSync('bash', ['-c', harness, 'bash', '--dry-run'], {
      input, detached: true, encoding: 'utf8',
      env: {...process.env, TEST_TMP: fixture, TEST_PAYLOAD: payload, TEST_SUM: sum, TEST_LANGUAGE: language, TEST_FAILURE: failure},
    })
    const requests = async () => (await readFile(join(fixture, 'requests'), 'utf8')).trim().split('\n')
    const site = 'https://wowforeverlink.com/download'
    const releases = 'https://github.com/hubeiqiao/foreverlink/releases'
    const siteRequests = [`${site}/latest`, `${site}/sha256sums?tag=v1.2.3`, `${site}/mac?tag=v1.2.3`]
    try {
      const good = run(script, checksum, 'en-US')
      assert.equal(good.status, 0, good.stderr)
      assert.match(good.stdout, /Synthetic helper ran with --dry-run/)
      assert.deepEqual(await requests(), siteRequests)
      assert.ok(!existsSync(join(fixture, 'download')))

      for (const [failure, after, fallback] of [
        ['sha256sums', 1, `${releases}/download/v1.2.3/SHA256SUMS.txt`],
        ['mac', 2, `${releases}/download/v1.2.3/ForeverLinkSetup-macos`],
      ]) {
        const retry = run(script, checksum, 'en-US', failure)
        assert.equal(retry.status, 0, retry.stderr)
        const expected = [...siteRequests]
        expected.splice(after + 1, 0, fallback)
        assert.deepEqual(await requests(), expected)
      }

      const noManifest = run(script, checksum, 'en-US', 'latest')
      assert.equal(noManifest.status, 1)
      assert.deepEqual(await requests(), [siteRequests[0]])

      const mismatch = run(script, '0'.repeat(64), 'zh-Hans-CN')
      assert.equal(mismatch.status, 1, mismatch.stderr)
      assert.match(mismatch.stderr, /SHA-256 校验失败/)
      assert.doesNotMatch(mismatch.stdout, /Synthetic helper ran/)
      assert.deepEqual(await requests(), siteRequests)
      assert.ok(!existsSync(join(fixture, 'download')))

      const truncated = run(script.slice(0, script.lastIndexOf('}')), checksum, 'en-US')
      assert.notEqual(truncated.status, 0)
      assert.match(truncated.stderr, /unexpected end of file/)
      assert.equal(truncated.stdout, '')
      assert.ok(!existsSync(join(fixture, 'download')))
    } finally {
      rmSync(fixture, {recursive: true, force: true})
    }
  }
}

// Search and answer engines: canonical, hreflang, unique titles, sitemap, llms files, JSON-LD.
{
  const indexable = {'/': en, '/zh': zh, '/guide': guideEn, '/zh/guide': guideZh, [macStart]: downloadMacEn, ['/zh' + macStart]: downloadMacZh, '/zh/privacy': privacy}
  const all = {...indexable, [windowsStart]: downloadWinEn, ['/zh' + windowsStart]: downloadWinZh}
  const attr = (html, re) => html.match(re)?.[1]
  const alternatesOf = html => Object.fromEntries([...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(([, lang, href]) => [lang, href]))
  const titles = new Set(), descriptions = new Set()
  for (const [path, html] of Object.entries(all)) {
    assert.ok(html.includes(`<link rel="canonical" href="https://wowforeverlink.com${path}">`), `self canonical ${path}`)
    const title = attr(html, /<title>(.*?)<\/title>/)
    const description = attr(html, /<meta name="description" content="([^"]+)">/)
    assert.match(title, /^ForeverLink/, path)
    assert.ok(description.length >= 50 && description.length <= 200, `description length ${path}`)
    assert.ok(!titles.has(title) && !descriptions.has(description), `unique title and description ${path}`)
    titles.add(title)
    descriptions.add(description)
    if (path === '/zh/privacy') {
      assert.deepEqual(alternatesOf(html), {}, 'the Chinese policy has no counterpart on this host')
      continue
    }
    const alternates = alternatesOf(html)
    assert.deepEqual(Object.keys(alternates), ['en', 'zh-CN', 'x-default'], path)
    assert.equal(alternates['x-default'], alternates.en, path)
    assert.ok(Object.values(alternates).includes(`https://wowforeverlink.com${path}`), `hreflang includes itself ${path}`)
    for (const href of Object.values(alternates)) {
      const target = all[new URL(href).pathname]
      assert.ok(target, href)
      assert.deepEqual(alternatesOf(target), alternates, `hreflang is reciprocal ${path} ${href}`)
    }
  }
  for (const html of [en, zh]) {
    assert.ok(html.includes('<link rel="preload" href="/media/film-'), 'hero poster preload')
    assert.match(html, /<\/ol>\s*<p class="wrap definition">ForeverLink /, 'definition right after the journey')
  }

  // JSON-LD: parses, names every listing, and the FAQ matches the visible FAQ word for word.
  const text = value => value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  for (const html of [en, zh]) {
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
    assert.equal(blocks.length, 1)
    const graph = JSON.parse(blocks[0][1])['@graph']
    const node = type => graph.find(item => item['@type'] === type)
    const org = node('Organization'), app = node('SoftwareApplication')
    assert.equal(org.name, 'ForeverLink')
    assert.equal(org.url, 'https://wowforeverlink.com/')
    assert.equal(org.email, 'support@wowforeverlink.com')
    for (const listing of ['https://github.com/hubeiqiao/foreverlink', 'https://www.curseforge.com/wow/addons/foreverlink',
      'https://addons.wago.io/addons/foreverlink', 'https://www.wowinterface.com/downloads/info27374-ForeverLink.html']) {
      assert.ok(org.sameAs.includes(listing) && app.sameAs.includes(listing), listing)
    }
    assert.equal(app.operatingSystem, 'Windows, macOS')
    assert.equal(app.isAccessibleForFree, true)
    assert.equal(app.offers.price, '0')
    assert.deepEqual(app.downloadUrl, ['https://wowforeverlink.com/download/windows', 'https://wowforeverlink.com/download/mac'])
    assert.equal(node('WebSite').publisher['@id'], org['@id'])
    const visible = [...html.split('<section id="faq">')[1].matchAll(/<details><summary>(.*?)<\/summary><p>(.*?)<\/p><\/details>/gs)]
    const faq = node('FAQPage').mainEntity
    assert.equal(faq.length, visible.length)
    faq.forEach((entry, i) => {
      assert.equal(entry.name, text(visible[i][1]))
      assert.equal(text(entry.acceptedAnswer.text), text(visible[i][2]))
    })
    assert.doesNotMatch(blocks[0][1], /joespeaking|private server|私服/i)
  }
  for (const [html, questions] of [[en, ['Is it safe? Does it read game memory?', 'Can it get my account banned?', 'Does it work with Claude?', 'Is ForeverLink free?']],
    [zh, ['安全吗？会读取游戏内存吗？', '会不会被封号？', '能用 Claude 吗？', 'ForeverLink 免费吗？']]]) {
    for (const question of questions) assert.ok(html.includes(`<summary>${question}</summary>`), question)
  }
  assert.doesNotMatch(en.replace(/<head>[\s\S]*?<\/head>/, ''), mainlandApps)

  // Crawl files: content types, and every sitemap URL answers 200 with reciprocal alternates.
  for (const [path, type] of [['/robots.txt', 'text/plain; charset=utf-8'], ['/sitemap.xml', 'application/xml; charset=utf-8'],
    ['/llms.txt', 'text/markdown; charset=utf-8'], ['/llms-full.txt', 'text/markdown; charset=utf-8']]) {
    const response = await get(path)
    assert.equal(response.status, 200, path)
    assert.equal(response.headers.get('Content-Type'), type, path)
  }
  const robots = await (await get('/robots.txt')).text()
  assert.doesNotMatch(robots, /Disallow/)
  assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset [^>]+>(<url><loc>[^<]+<\/loc>(<xhtml:link [^>]+\/>)*<\/url>)+<\/urlset>\n$/)
  const locs = [...sitemap.matchAll(/<loc>https:\/\/wowforeverlink\.com([^<]*)<\/loc>/g)].map(([, path]) => path)
  assert.deepEqual(new Set(locs), new Set(Object.keys(indexable)))
  for (const path of locs) {
    const response = await get(path)
    assert.equal(response.status, 200, path)
    const html = await response.text()
    assert.doesNotMatch(html, /name="robots" content="noindex/, path)
    const entry = sitemap.split('<url>').find(item => item.startsWith(`<loc>https://wowforeverlink.com${path}</loc>`))
    const fromSitemap = Object.fromEntries([...entry.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)].map(([, lang, href]) => [lang, href]))
    assert.deepEqual(fromSitemap, alternatesOf(html), `sitemap alternates match the page ${path}`)
  }

  const full = await (await get('/llms-full.txt')).text()
  assert.ok(full.startsWith(llmsBody), 'llms-full.txt extends llms.txt')
  const [fullEnglish, fullChinese] = full.split('\n## 简体中文\n')
  assert.ok(fullChinese.includes('豆包') && fullChinese.includes('ForeverLink 客户端'))
  assert.doesNotMatch(fullEnglish, mainlandApps)
  for (const body of [llmsBody, full]) {
    assert.ok(body.includes('support@wowforeverlink.com') && !/joespeaking|private server|私服|ForeverLink 助手|\brealms?\b|美服|国服/i.test(body))
    assert.match(body, /never reads game memory/)
  }
  assert.ok(llmsBody.includes('https://addons.wago.io/addons/foreverlink') && llmsBody.includes('https://www.wowinterface.com/downloads/info27374-ForeverLink.html'))

  // Unknown paths are real 404s, not soft 404s.
  for (const path of ['/nope', '/zh/nope', '/guide/nope', '/llms-full', '/sitemap']) {
    const response = await get(path)
    assert.equal(response.status, 404, path)
    assert.doesNotMatch(response.headers.get('Content-Type'), /html/, path)
  }
}

await checkSetupInChrome()
console.log('site ok')
