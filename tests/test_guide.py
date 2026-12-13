"""First-login guide in the addon. Run: python3 -m unittest tests/test_guide.py (needs luajit)."""
import re
import shutil
import subprocess
import unicodedata
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ADDON = ROOT / 'addon/ForeverLink'
GUIDE = ADDON / 'Guide.lua'
ISSUES = 'https://github.com/hubeiqiao/foreverlink/issues'
PUNCTUATION = '「」『』，。、：；！？（）《》—…·→“”‘’　'
LUA_TEXT = re.compile(r'''
    --\[(?P<comment>=*)\[.*?\](?P=comment)\] | --[^\n]* |
    "(?:\\.|[^"\\])*" | '(?:\\.|[^'\\])*' |
    \[(?P<long_string>=*)\[.*?\](?P=long_string)\]
''', re.DOTALL | re.VERBOSE)
BODY_WIDTH = 512
FONT_SIZE = 14
LINE_HEIGHT = FONT_SIZE * 1.55
RESTART = {
    'enUS': 'If WoW was open during setup, quit it completely and reopen it (/reload isn’t enough the first time).',
    'zhCN': '如果安装时魔兽世界开着，请完全退出再重新启动（首次仅输入 /reload 不够）。',
}
FEEDBACK = {
    'enUS': 'Questions or bugs? GitHub or X @hubeiqiao',
    'zhCN': '有问题欢迎反馈：GitHub 或 X @hubeiqiao',
    'zhTW': '有问题欢迎反馈：GitHub 或 X @hubeiqiao',
}
ASK_QUESTION = {
    'en': 'You can see my gear, right? Which pieces have no enchant?',
    'zh': '你能看到我的装备吧，哪几件没附魔？',
}
QUESTION_ALLOWLIST = {
    'en': {
        'Raids': ('Can you analyse this boss fight and tell me how to improve?', 'Is my talent build OK?'),
        'Gold': (
            'Based on every recipe I know and auction prices, neutral house included, what can I craft to make gold?',
            'Which of my recipes make the most money? Can I at least break even selling them to a vendor?',
            'At my current pace, how long until I reach 900 gold?',
            'What has sold on the auction house but not reached my mailbox yet?',
        ),
        'Quests': (
            'Where should I go to get a better cloak?',
            'How far am I in the Onyxia attunement chain, and where do I go next?',
            'Are there Alterac Mountains quests I should do for good gear?',
        ),
        'Gear': (
            'Raid opens tomorrow and my boots, cloak and chest have no enchants. Which enchants are best value, '
            'and which auction house sells the materials cheapest?',
            ASK_QUESTION['en'],
        ),
    },
    'zh': {
        '团本与输出': ('可以分析这场 BOSS 战吗？告诉我应该如何改进', '我这个天赋可以的吧？'),
        '赚金币': (
            '基于我所有学会的图纸和拍卖行行情（包括中立），我能做什么来赚钱？',
            '我的配方里做哪些最赚钱？做出来卖商人能不能打平？',
            '按照我现在这个速度，多久能到 900 金币？',
            '拍卖行已经卖出去、还没到邮箱的有哪些？',
        ),
        '任务': (
            '我应该去哪里换披风？',
            '黑龙门任务我做到哪里了，需要去哪里？',
            '海山有没有特别需要我做的任务，为了好装备的？',
        ),
        '装备': (
            '明天开团，我靴子、披风、胸甲都还没附魔，上啥附魔最划算？材料去哪个拍卖行买最便宜？',
            ASK_QUESTION['zh'],
        ),
    },
}
SCENARIO_HEADING = {'en': 'Try these questions', 'zh': '试试这些问题'}
ASK_BODY = {
    'en': 'Start a new chat. In ChatGPT, type @ and pick ForeverLink (or the name you chose). '
          f'Ask “{ASK_QUESTION["en"]}”',
    'zh': '新开对话。豆包选「工作」，ChatGPT 输入 @ 选择 ForeverLink（或你填写的名称），千问办公开启连接器。'
          f'试着问「{ASK_QUESTION["zh"]}」',
}
VOICE = {
    'en': ('Open the setup guide', 'Talk to ChatGPT while you play',
           'In ChatGPT on the web or desktop, start a chat, type @ and pick ForeverLink, then click the voice '
           'button. Back in WoW, ask “Is my talent build OK?”'),
    'zh': ('打开图文教程', '边玩边语音问 ChatGPT',
           '在 ChatGPT 网页版或桌面版新开对话，输入 @ 选择 ForeverLink，再点语音按钮。'
           '回到游戏，问「我这个天赋可以的吧？」'),
}


def run(locale, state, *args):
    out = subprocess.run(['luajit', str(ROOT / 'tests/guide_harness.lua'), str(GUIDE), locale, state, *args],
                         capture_output=True, encoding='utf-8')
    if out.returncode:
        raise AssertionError(out.stderr)
    return out.stdout


def rendered_bodies(output):
    for line in output.splitlines():
        if line.startswith('body\t'):
            _, page, copy, body = line.split('\t', 3)
            yield page, copy, body.replace(r'\n', '\n')


def allowed_glyph(char):
    return (' ' <= char <= '~' or char in PUNCTUATION or
            unicodedata.name(char, '').startswith('CJK UNIFIED IDEOGRAPH-'))


def body_lines(body):
    count = 0
    for paragraph in body.split('\n'):
        count += 1
        width = 0
        # Wrap ASCII words as units and allow wrapping between CJK glyphs.
        for token in re.findall(r'[!-~]+| +|[^ -~]', paragraph):
            pixels = sum(0.55 if ' ' <= char <= '~' else 1 for char in token) * FONT_SIZE
            if pixels > BODY_WIDTH:
                raise AssertionError(f'Guide body word exceeds {BODY_WIDTH} px: {token!r}')
            if width + pixels > BODY_WIDTH:
                count += 1
                width = 0
            if width or not token.isspace():
                width += pixels
    return count


class ConnectionCopyTest(unittest.TestCase):
    def test_chatgpt_archive_upload_is_desktop_only(self):
        result = subprocess.run(
            ['git', 'grep', '-nEi',
             r'Upload(<[^>]*>|[[:space:]])+plugin(<[^>]*>|[[:space:]])+archive|'
             r'(ChatGPT|网页).{0,100}(上传|upload|download.{0,60}ForeverLink-plugin[.]zip)',
             '--', '*.mjs', '*.md', '*.html', '*.lua', '*.txt', '*.py', '*.ps1', '*.sh', '*.cmd',
             ':!tests/**', ':!tools/**', ':!scripts/build-plugin.mjs'],
            cwd=ROOT, capture_output=True, encoding='utf-8',
        )
        self.assertIn(result.returncode, (0, 1), result.stderr)
        from_desktop = re.compile(r'Using the ChatGPT desktop app\?|使用 ChatGPT 桌面应用？')
        archive_step = re.compile(
            r'Upload plugin archive|'
            r'(?:ChatGPT|网页版).{0,100}(?:上传.{0,60}(?:插件|ZIP)|'
            r'upload .{0,60}(?:archive|zip)|download.{0,60}ForeverLink-plugin[.]zip)',
            re.IGNORECASE,
        )
        offenders = []
        for match in result.stdout.splitlines():
            copy = re.sub(r'<[^>]+>|[*`]', '', match.split(':', 2)[2])
            # Isolate the desktop hint and Claude instructions from ChatGPT web steps.
            for sentence in re.split(r'(?<=[.。])\s+|(?<=。)|\\n', copy):
                if archive_step.search(sentence) and not from_desktop.search(sentence):
                    offenders.append(match)
        self.assertFalse(offenders, '\n'.join(offenders))

    def test_current_user_docs_and_guide_use_the_new_flow(self):
        old = ('approve and link this browser|confirm link|ai in a different web browser[?] copy link|'
               '批准并关联此浏览器|确认关联|AI 在另一个浏览器的网页里？复制链接')
        result = subprocess.run(
            ['git', 'grep', '-nEi', old, '--', '*.md', '*.html', 'addon/ForeverLink/Guide.lua',
             ':!site/**', ':!docs/design/connect-flow.zh.md', ':!CHANGELOG*'],
            cwd=ROOT, capture_output=True, encoding='utf-8',
        )
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)


class GlyphTest(unittest.TestCase):
    def test_addon_string_literals_use_supported_glyphs(self):
        errors = []
        for path in sorted(ADDON.glob('*.lua')):
            source = path.read_text(encoding='utf-8')
            for match in LUA_TEXT.finditer(source):
                literal = match[0]
                if literal.startswith('--'):
                    continue
                if path.name == 'ForeverLink.lua' and literal == '"[xX×]%s*(%d+)%D*$"':
                    continue  # Reads WoW's incoming loot multiplier. It is never displayed by the addon.
                line = source.count('\n', 0, match.start()) + 1
                for char in literal:
                    if char == '\n':
                        line += 1
                    elif not allowed_glyph(char):
                        errors.append(f'{path.name}:{line}: {char!r} (U+{ord(char):04X})')
        self.assertFalse(errors, '\n'.join(errors))


@unittest.skipUnless(shutil.which('luajit'), 'luajit not installed')
class GuideTest(unittest.TestCase):
    def test_new_player_starts_at_the_first_page_and_can_finish(self):
        out = run('zhCN', 'new')
        self.assertIn('shown=1 printed=0', out)
        self.assertIn('page=1', out)
        self.assertIn('done=true', out)

    def test_old_got_it_click_still_shows_the_new_guide_once(self):
        self.assertIn('shown=1', run('zhCN', 'oldseen'))

    def test_after_finishing_only_a_chat_line_remains_until_the_helper(self):
        out = run('zhCN', 'seen')
        self.assertIn('shown=0 printed=1', out)
        self.assertIn('wowforeverlink.com/go', out)
        self.assertIn('/flk guide', out)

    def test_with_the_helper_it_starts_at_connecting_the_ai(self):
        out = run('enUS', 'helper')
        self.assertIn('shown=1', out)
        self.assertIn('page=4', out)

    def test_nothing_once_helper_installed_and_guide_finished(self):
        self.assertIn('shown=0 printed=0', run('enUS', 'helperdone'))

    def test_mac_players_get_the_terminal_command_instead_of_the_exe(self):
        mac = run('zhCN', 'mac')
        self.assertIn('head2=第 1 步：打开「终端」', mac)
        self.assertIn('done=true', mac)
        self.assertIn('copy2=nil', mac)
        self.assertIn('Command+Tab', mac)
        self.assertNotIn('Alt+Tab', mac)
        self.assertNotIn('Ctrl+C', mac)
        self.assertIn('Alt+Tab', run('zhCN', 'new'))
        pc = run('zhCN', 'new')
        self.assertIn('copy2=wowforeverlink.com/go', pc)
        self.assertIn('curl -fsSL https://wowforeverlink.com/mac | bash', mac)

    def test_every_rendered_page_and_tab_fits_and_has_supported_glyphs(self):
        for locale, lang, apps in (
            ('enUS', 'en', {'chatgpt', 'claude', 'gemini', 'grok', 'perplexity', 'lechat'}),
            ('zhCN', 'zh', {'doubao', 'qwen', 'kimi', 'chatgpt'}),
            ('zhTW', 'zh', {'doubao', 'qwen', 'kimi', 'chatgpt'}),
        ):
            for state, install_pages in (('new', {'download', 'install'}), ('mac', {'mac1', 'mac2'})):
                with self.subTest(locale=locale, state=state):
                    output = run(locale, state)
                    generic = 'Other assistants with remote MCP and OAuth: add the server URL and connect.'
                    self.assertEqual(output.count(generic), 1 if lang == 'en' else 0)
                    if lang == 'en':
                        self.assertNotRegex(output, r'(?i)Doubao|Qwen|Kimi|WorkBuddy|CodeBuddy')
                    pages = list(rendered_bodies(output))
                    headings = [line.removeprefix('head=') for line in output.splitlines() if line.startswith('head=')]
                    scenarios = [i for i, head in enumerate(headings) if head == SCENARIO_HEADING[lang]]
                    self.assertEqual(scenarios, list(range(len(pages) - 6, len(pages) - 2)))
                    expected = {'intro', 'approve', 'consent', 'ask', 'trouble'} | apps | install_pages
                    self.assertCountEqual([page for page, _, _ in pages],
                                          [f'{id}-{lang}' for id in expected] + [f'ask-{lang}'] * 5)
                    for i, (name, questions) in zip(scenarios, QUESTION_ALLOWLIST[lang].items()):
                        self.assertEqual(pages[i], (f'ask-{lang}', questions[0], '\n'.join(questions)))
                        self.assertIn(f'tab\t{SCENARIO_HEADING[lang]}\t{name}\t', output)
                    _, heading, voice = VOICE[lang]
                    self.assertEqual(pages[-2], (f'ask-{lang}', '', voice))
                    self.assertEqual(headings[-2], heading)
                    layout = [tuple(map(int, line.split('\t')[1:])) for line in output.splitlines()
                              if line.startswith('layout\t')]
                    self.assertEqual(len(layout), len(pages))
                    self.assertGreaterEqual(layout[-2][0] - layout[-7][0], LINE_HEIGHT)
                    self.assertEqual(layout[-1][0], layout[-7][0])
                    bodies = {page: body for page, _, body in pages[:-6] + pages[-1:]}
                    ids = [page.rsplit('-', 1)[0] for page, _, _ in pages]
                    self.assertEqual(ids[3:3 + len(apps) + 2][-2:], ['consent', 'approve'])
                    consent = bodies[f'consent-{lang}']
                    buttons = ('在这台电脑上批准', '允许并连接', '自动回到 AI') if lang == 'zh' else (
                        'Approve on this computer', 'Allow and connect', 'return to your AI automatically')
                    positions = [consent.index(button) for button in buttons]
                    self.assertEqual(positions, sorted(positions))
                    self.assertNotRegex(consent, '「连接」|“Connect” on the consent page')
                    self.assertIn('ForeverLink Pairing', bodies[f'approve-{lang}'])
                    intro = bodies[f'intro-{lang}']
                    ask = bodies[f'ask-{lang}']
                    self.assertEqual(ask, ASK_BODY[lang])
                    self.assertNotRegex(intro + ask, r'craft for gold|做什么最赚金币')
                    url = 'https://mcp.wowforeverlink.com/mcp'
                    chatgpt = bodies[f'chatgpt-{lang}']
                    primary, desktop = chatgpt.split('\n')
                    self.assertIn('Plugins → Add → Add custom MCP server', primary)
                    self.assertIn('OAuth', primary)
                    self.assertIn('Connect', primary)
                    self.assertIn('付费' if lang == 'zh' else 'Web (paid)', primary)
                    self.assertNotIn('wowforeverlink.com/download/plugin', primary)
                    self.assertIn('桌面版' if lang == 'zh' else 'Desktop app?', desktop)
                    self.assertIn('wowforeverlink.com/download/plugin', desktop)
                    self.assertIn((f'chatgpt-{lang}', url, chatgpt), pages)
                    plugin_tabs = {}
                    if lang == 'en':
                        plugin_tabs['claude'] = 'Customize → Plugins → Add → Upload plugin'
                        self.assertEqual(
                            [(page, copy) for page, copy, _ in pages if page in {'gemini-en', 'grok-en'}],
                            [('gemini-en', url), ('grok-en', url)],
                        )
                        self.assertIn('Settings → Connected Apps → Custom apps → Add a custom app', bodies['gemini-en'])
                        self.assertIn('Settings → Connectors → + Custom connector → Remote', bodies['perplexity-en'])
                        self.assertIn('Connectors → + Add Connector → Custom MCP Connector', bodies['lechat-en'])
                        for page, copy, _ in pages:
                            if page in {'perplexity-en', 'lechat-en'}:
                                self.assertEqual(copy, url)
                        self.assertIn('US only, 18+, personal Google account', bodies['gemini-en'])
                    for i, (page, copy, body) in enumerate(pages):
                        with self.subTest(page=page):
                            app = page.rsplit('-', 1)[0]
                            if app in plugin_tabs:
                                self.assertEqual(copy, url)
                                self.assertIn('wowforeverlink.com/download/plugin', body)
                                self.assertIn(plugin_tabs[app], body)
                                self.assertIn('No upload? Customize → Connectors → Add custom connector.', body)
                                self.assertIn('Paste the URL below, then Connect.', body)
                            for char in body.replace('\n', '') + copy:
                                self.assertTrue(allowed_glyph(char), f'{page}: {char!r} (U+{ord(char):04X})')
                            lines = body_lines(body)
                            limit = 5 if body == voice else (3 if copy else 4)
                            if i in scenarios:
                                height, body_top, box_top = layout[i]
                                limit = int((height - body_top - box_top - 8) // LINE_HEIGHT)
                            self.assertLessEqual(lines, limit, f'{page}: {lines} lines ({lines * LINE_HEIGHT:.1f} px), '
                                                 f'limit {limit} ({limit * LINE_HEIGHT:.1f} px)')
                    self.assertEqual(pages[-1][1], ISSUES)
                    self.assertIn('/flk guide', pages[-1][2])
                    self.assertEqual(pages[-1][2].splitlines()[-1], FEEDBACK[locale])
                    install = 'install' if state == 'new' else 'mac2'
                    body = bodies[f'{install}-{lang}']
                    self.assertIn('完全退出并重开' if lang == 'zh' else 'fully quit and reopen WoW', body)
                    self.assertNotIn('/reload', body)

    def test_connection_tab_layout_is_preserved_and_scenarios_have_one_row(self):
        for locale, lang, apps in (
            ('enUS', 'en', ('ChatGPT', 'Claude', 'Gemini', 'Grok', 'Perplexity', 'Le Chat by Mistral')),
            ('zhCN', 'zh', ('豆包', '千问办公', 'Kimi 工作', 'ChatGPT')),
        ):
            for state in ('new', 'mac'):
                with self.subTest(locale=locale, state=state):
                    tabs = [(head, name, *map(int, geometry))
                            for _, head, name, *geometry in (line.split('\t') for line in
                                run(locale, state).splitlines() if line.startswith('tab\t'))]
                    connection, scenarios = tabs[:len(apps)], tabs[len(apps):]
                    self.assertEqual([tab[1] for tab in connection], list(apps))
                    self.assertEqual([tab[2:] for tab in connection], [
                        (24 + (i % 4) * 100, -64 - (i // 4) * 26, 148 if i == 5 else 96)
                        for i in range(len(apps))
                    ])
                    self.assertEqual([tab[1] for tab in scenarios], list(QUESTION_ALLOWLIST[lang]))
                    self.assertEqual({tab[0] for tab in scenarios}, {SCENARIO_HEADING[lang]})
                    self.assertEqual({tab[3] for tab in scenarios}, {-64})
                    for left, right in zip(scenarios, scenarios[1:]):
                        self.assertLessEqual(left[2] + left[4], right[2])
                    self.assertLessEqual(scenarios[-1][2] + scenarios[-1][4], 560 - 24)

    def test_every_example_question_is_on_the_allowlist(self):
        for locale, lang in (('enUS', 'en'), ('zhCN', 'zh'), ('zhTW', 'zh')):
            allowed = {question for questions in QUESTION_ALLOWLIST[lang].values() for question in questions}
            output = run(locale, 'new')
            headings = [line.removeprefix('head=') for line in output.splitlines() if line.startswith('head=')]
            examples = set()
            for head, (_, copy, body) in zip(headings, rendered_bodies(output)):
                examples.update(en or zh for en, zh in re.findall(r'“([^”]+)”|「([^」]+)」', body)
                                if re.search(r'[?？]', en or zh))
                if head == SCENARIO_HEADING[lang]:
                    examples.update([copy, *body.splitlines()])
            with self.subTest(locale=locale):
                self.assertTrue(examples)
                self.assertFalse(examples - allowed)

    def test_guide_does_not_create_an_art_prompt_overlay(self):
        source = GUIDE.read_text(encoding='utf-8')
        self.assertNotRegex(source, r'\b(?:artPrompt|promptBackground|ASK_PROMPT_BOUNDS|INTRO_PROMPT_BOUNDS)\b')

    def test_guide_command_without_guide_and_feedback_help(self):
        for locale in ('enUS', 'zhCN', 'zhTW'):
            with self.subTest(locale=locale):
                result = subprocess.run(
                    ['luajit', str(ROOT / 'tests/addon_harness.lua'), str(ADDON / 'ForeverLink.lua'),
                     'guide-command', locale], capture_output=True, encoding='utf-8', check=True)
                lang = 'zhCN' if locale == 'zhTW' else locale
                self.assertEqual(result.stdout.splitlines(), [f'restart={RESTART[lang]}', f'feedback={FEEDBACK[lang]}'])

    def test_reload_stays_quiet(self):
        self.assertIn('shown=0 printed=0', run('enUS', 'reload'))

    def test_reload_after_helper_install_continues_at_step_3(self):
        out = run('zhCN', 'helperreload')
        self.assertIn('shown=1', out)
        self.assertIn('page=4', out)

    def test_every_picture_the_guide_names_is_shipped(self):
        names = {name for locale in ('enUS', 'zhCN') for state in ('new', 'mac')
                 for name, _, _ in rendered_bodies(run(locale, state))}
        for name in names:
            art = ADDON / 'Media' / f'{name}.tga'
            self.assertTrue(art.is_file(), art)
            header = art.read_bytes()
            width, height = int.from_bytes(header[12:14], 'little'), int.from_bytes(header[14:16], 'little')
            self.assertEqual((width, height), (1024, 512), art)
            if name.rsplit('-', 1)[0] in {'ask', 'intro'}:
                self.assertEqual(header[2], 10, art)  # RLE true color
                self.assertEqual(header[16:18], bytes((24, 0)), art)  # RGB, no alpha, bottom-left origin

    def test_toc_loads_helper_marker_before_guide(self):
        toc = (ROOT / 'addon/ForeverLink/ForeverLink.toc').read_text().split()
        self.assertLess(toc.index('Helper.lua'), toc.index('Guide.lua'))
        self.assertLess(toc.index('Guide.lua'), toc.index('Options.lua'))
        self.assertNotIn('installed', (ROOT / 'addon/ForeverLink/Helper.lua').read_text())

    def test_settings_registration_commands_and_localized_contents(self):
        url = 'https://mcp.wowforeverlink.com/mcp'
        for api, locale, lang, state, recording, helper in (
            ('modern', 'enUS', 'en', 'helper', 'Addon installed and recording', 'Helper installed'),
            ('legacy', 'zhCN', 'zh', 'new', '插件已装好，正在记录', '继续设置：安装 ForeverLink 客户端'),
            ('modern', 'zhTW', 'zh', 'helper', '插件已装好，正在记录', 'ForeverLink 客户端已装好'),
        ):
            with self.subTest(api=api, locale=locale):
                out = run(locale, state, api)
                for copy in ('ForeverLink 9.8-test', recording, helper, *VOICE[lang], url,
                             FEEDBACK[locale], 'guide opened'):
                    self.assertIn(copy, out)

    def test_settings_without_either_api_stays_quiet(self):
        self.assertEqual(run('enUS', 'new', 'none'), '')


if __name__ == '__main__':
    unittest.main()


class HelperMarkTest(unittest.TestCase):
    def test_marks_once_and_restores_after_an_addon_update(self):
        import sys
        import tempfile
        sys.path.insert(0, str(ROOT / 'companion'))
        from helper_mark import MARK, mark_helper
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            self.assertFalse(mark_helper(game))
            addon = game / 'Interface/AddOns/ForeverLink'
            addon.mkdir(parents=True)
            shipped = (ROOT / 'addon/ForeverLink/Helper.lua').read_text()
            (addon / 'Helper.lua').write_text(shipped)
            self.assertTrue(mark_helper(game))
            self.assertFalse(mark_helper(game))
            (addon / 'Helper.lua').write_text(shipped)
            self.assertTrue(mark_helper(game))
            self.assertEqual((addon / 'Helper.lua').read_text(), MARK)
