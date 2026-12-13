import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from forever_config import Config, account_folders, default_game_dirs, discover, discover_live, find_game
from launch_agent import launchd_plist, systemd_unit, windows_task


class SetupTests(unittest.TestCase):
    def test_root_saved_variables_is_never_an_account_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            account_root = game / 'WTF/Account'
            fixture = account_root / 'FixtureA'
            (fixture / 'SavedVariables').mkdir(parents=True)
            for name in ('SavedVariables', 'sAvEdVaRiAbLeS'):
                with self.subTest(name=name):
                    global_save = account_root / name
                    global_save.mkdir()
                    self.assertEqual(account_folders(game), [fixture])
                    self.assertEqual(account_folders(game, name), [])
                    global_save.rmdir()

    def test_platform_game_discovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            env = {'ProgramFiles(x86)': str(home / 'Program Files (x86)')}
            expected = {
                'darwin': home / 'Applications/World of Warcraft/_forever_',
                'win32': home / 'Program Files (x86)/World of Warcraft/_forever_',
                'linux': home / 'Games/battlenet/drive_c/Program Files (x86)/World of Warcraft/_forever_',
            }
            for platform, game in expected.items():
                with self.subTest(platform=platform):
                    self.assertIn(game, default_game_dirs(platform, home, env))
                    (game / 'Interface/AddOns').mkdir(parents=True, exist_ok=True)
                    with patch('forever_config.default_game_dirs', return_value=[game]):
                        self.assertEqual(find_game(platform=platform, home=home, env=env), game.resolve())
            override = home / 'custom/_forever_'
            (override / 'Interface/AddOns').mkdir(parents=True)
            self.assertEqual(find_game(env={'FOREVER_WOW_DIR': str(override.parent)}), override.resolve())

    def test_latest_played_and_explicit_owner(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            root = game / 'WTF/Account'
            for account, name, region, at in [('old', 'Ash', 1, 100), ('new', 'Oak', 3, 200)]:
                saved = root / account / 'SavedVariables'
                saved.mkdir(parents=True)
                player = json.dumps({'name': name, 'realm': 'Test Realm', 'region': region})
                (saved / 'ForeverLink.lua').write_text(
                    'ForeverLinkDB = { last = { player = { t = %d, body = %s } } }' % (at, json.dumps(player)))
            config = Config(game, game / 'state')
            owner = discover(config)
            self.assertEqual((owner.saved.parent.name, owner.name, owner.realm, owner.region),
                             ('new', 'Oak', 'Test Realm', 'EU'))
            self.assertEqual(discover(Config(game, game / 'state', account='old')).name, 'Ash')
            self.assertEqual(discover(Config(game, game / 'state', name='Ash', realm='Test Realm')).name, 'Ash')

    def test_per_character_wtf_mtime_breaks_shared_save_tie(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            account = game / 'WTF/Account/demo'
            saved = account / 'SavedVariables'
            saved.mkdir(parents=True)
            (saved / 'BagBrother.lua').write_text('BrotherBags = { Realm = { Ash = { level = 21 }, Oak = { level = 20 } } }')
            for name, at in [('Ash', 100), ('Oak', 200)]:
                path = account / 'Realm' / name / 'SavedVariables/ForeverLink.lua'
                path.parent.mkdir(parents=True)
                path.touch()
                os.utime(path, (at, at))
            self.assertEqual(discover(Config(game, game / 'state')).name, 'Oak')

    def test_character_recency_uses_last_persisted_player_until_the_alt_saves(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            account = game / 'WTF/Account/demo'
            saved = account / 'SavedVariables'
            saved.mkdir(parents=True)
            (saved / 'BagBrother.lua').write_text(
                'BrotherBags = { ["91"] = { ["Ash-Test Realm"] = { level = 41, lastUpdate = 100 }, '
                '["Oak-Test Realm"] = { level = 10, lastUpdate = 80 } } }')
            for name, at in [('Ash', 105), ('Oak', 85)]:
                path = account / '91' / name / 'SavedVariables/ForeverLink.lua'
                path.parent.mkdir(parents=True)
                path.write_text('ForeverLinkCharDB = {}')
                os.utime(path, (at, at))
            config = Config(game, game / 'state', account='demo')
            last = saved / 'ForeverLink.lua'

            def persist_player(name, at):
                body = json.dumps(json.dumps({'name': name, 'realm': 'Test Realm'}))
                last.write_text(f'ForeverLinkDB = {{ last = {{ player = {{ t = {at}, body = {body} }} }} }}')

            persist_player('Ash', 110)
            self.assertEqual(discover(config).name, 'Ash')
            self.assertEqual(discover_live(config, 'Oak', 'TestRealm').name, 'Oak')
            self.assertIsNone(discover_live(config, 'Oak', 'Other Realm'))
            self.assertIsNone(discover_live(Config(game, game / 'state', account='demo', name='Ash'),
                                            'Oak', 'Test Realm'))
            # Rewriting the file alone does not make the older alt more recent.
            os.utime(last, (120, 120))
            self.assertEqual(discover(config).name, 'Ash')
            persist_player('Oak', 130)
            player = discover(config)
            self.assertEqual((player.name, player.realm, player.bucket), ('Oak', 'Test Realm', '91'))

    def test_numbered_folders_need_matching_realm_evidence_to_follow_live(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            account = game / 'WTF/Account/demo'
            save = account / '91/Ash/SavedVariables/ForeverLink.lua'
            save.parent.mkdir(parents=True)
            save.write_text('ForeverLinkCharDB = {}')
            config = Config(game, game / 'state', account='demo')
            self.assertIsNone(discover_live(config, 'Ash', 'Test Realm'))
            other = account / '91/Oak-TestRealm/SavedVariables/ForeverLink.lua'
            other.parent.mkdir(parents=True)
            other.write_text('ForeverLinkCharDB = {}')
            self.assertIsNotNone(discover_live(config, 'Ash', 'Test Realm'))
            self.assertIsNone(discover_live(config, 'Ash', 'Other Realm'))

    def test_bag_key_merges_with_numbered_character_folder_without_last_player(self):
        from live import make_alias
        from snapshot import snapshot

        for key_format in ['{name}-{realm}', '{name} - {realm}', '{name} {realm}']:
            for suffix in ['', '-TestRealm']:
                with self.subTest(key_format=key_format, suffix=suffix), tempfile.TemporaryDirectory() as tmp:
                    game = Path(tmp)
                    account = game / 'WTF/Account/demo'
                    saved = account / 'SavedVariables'
                    saved.mkdir(parents=True)
                    key = key_format.format(name='Oak', realm='Test Realm')
                    older = key_format.format(name='Ash', realm='Test Realm')
                    (saved / 'BagBrother.lua').write_text(
                        f'BrotherBags = {{ ["91"] = {{ ["{key}"] = {{ level=60, class="HUNTER", '
                        f'faction=true, money=169700, lastUpdate=100 }}, ["{older}"] = {{ level=20, class="MAGE" }} }} }}'
                    )
                    (saved / 'ForeverLink.lua').write_text('ForeverLinkDB = { last = {} }')
                    for name, at in [('Oak', 300), ('Ash', 200)]:
                        path = account / '91' / (name + suffix) / 'SavedVariables/ForeverLink.lua'
                        path.parent.mkdir(parents=True)
                        path.write_text('ForeverLinkCharDB = {}')
                        os.utime(path, (at, at))
                    config = Config(game, game / 'state')
                    player = discover(config)
                    self.assertEqual((player.name, player.realm, player.key, player.bucket),
                                     ('Oak', 'Test Realm', key, '91'))
                    self.assertEqual(discover(Config(game, game / 'state', name='Oak', realm='91')), player)
                    alias, _ = make_alias(game, player)
                    self.assertEqual(alias('Oak', 'TestRealm'), player.id)
                    self.assertNotEqual(alias('Oak', 'Other Realm'), player.id)
                    character, = snapshot(config, player)['characters']
                    self.assertEqual((character['id'], character['job'], character['level']), (player.id, 'HUNTER', 60))
                    self.assertIn('context', character)
                    self.assertEqual((character['copper'], character['cashSource'], character['cashAt']),
                                     (169700, 'SavedVariables:BagBrother', '1970-01-01T00:01:40+00:00'))

    def test_bagbrother_personal_bank_snapshot(self):
        from snapshot import snapshot

        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            saved = game / 'WTF/Account/demo/SavedVariables'
            saved.mkdir(parents=True)
            (saved / 'BagBrother.lua').write_text('''BrotherBags = {
                Realm = {
                    Oak = {level=60, class="HUNTER",
                        [0] = {items={"2589;3"}},
                        [-1] = {items={"2589;20", "100:1503:0"}},
                        [5] = {items={"2589;4"}},
                        [6] = {items={}},
                        [12] = {items={"999;99"}},
                    },
                    Ash = {level=20, [-1]={items={"999;50"}}},
                },
                account = {[12]={items={"999;100"}}},
            }''')
            config = Config(game, game / 'state', name='Oak', realm='Realm')
            character, = snapshot(config)['characters']
            self.assertEqual(character['bags'], {0: [{'slot': 1, 'id': 2589, 'count': 3}]})
            self.assertEqual(character['bank'], {
                -1: [{'slot': 1, 'id': 2589, 'count': 20}, {'slot': 2, 'id': 100, 'count': 1, 'enchant': 1503}],
                5: [{'slot': 1, 'id': 2589, 'count': 4}],
                6: [],
            })

    def test_bagbrother_bank_tabs_snapshot(self):
        from snapshot import snapshot

        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            saved = game / 'WTF/Account/demo/SavedVariables'
            saved.mkdir(parents=True)
            (saved / 'BagBrother.lua').write_text('''BrotherBags = {
                Realm = {
                    Oak = {level=60, class="HUNTER",
                        [0] = {items={"2589;3"}},
                        [5] = {items={"2589;4"}},
                        [6] = {items={"2589;20"}, bankType=0},
                        [14] = {items={"999;99"}, bankType=0},
                        [-2] = {items={"999;1"}},
                    },
                },
            }''')
            config = Config(game, game / 'state', name='Oak', realm='Realm')
            character, = snapshot(config)['characters']
            self.assertEqual(character['bags'], {0: [{'slot': 1, 'id': 2589, 'count': 3}],
                                                 5: [{'slot': 1, 'id': 2589, 'count': 4}]})
            self.assertEqual(character['bank'], {6: [{'slot': 1, 'id': 2589, 'count': 20}],
                                                 14: [{'slot': 1, 'id': 999, 'count': 99}]})

    def test_foreverlink_saved_player_uses_its_owner_envelope(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            saved = game / 'WTF/Account/demo/SavedVariables'
            saved.mkdir(parents=True)
            body = json.dumps({'class': 'HUNTER', 'level': 45, 'region': 3})
            (saved / 'ForeverLink.lua').write_text(
                'ForeverLinkDB = { last = { player = { t = 200, owner = "Oak-Test Realm", '
                f'session = "fixture", body = {json.dumps(body)} }} }} }}'
            )
            player = discover(Config(game, game / 'state'))
            self.assertEqual((player.name, player.realm, player.region), ('Oak', 'Test Realm', 'EU'))
            self.assertEqual(player.info['class'], 'HUNTER')

    def test_snapshot_keeps_owner_readiness_captures(self):
        from snapshot import snapshot

        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp)
            saved = game / 'WTF/Account/demo/SavedVariables'
            saved.mkdir(parents=True)
            (saved / 'ForeverLink.lua').write_text('ForeverLinkDB = { last = {'
                'player = { t = 200, owner = "Oak-Test Realm", body = "{\\"class\\":\\"HUNTER\\",\\"level\\":45}" },'
                'equip = { t = 198, owner = "Oak-Test Realm", body = "{\\"items\\":[[2,15,{\\"cur\\":3,\\"max\\":20}]]}" },'
                'stats = { t = 199, owner = "Oak-Test Realm", body = "{\\"hitModifier\\":0}" },'
                'pet = { t = 200, owner = "Ash-Test Realm", body = "{\\"present\\":true}" },'
                '} }')
            character, = snapshot(Config(game, game / 'state'))['characters']
            self.assertEqual(character['readiness'], {
                'equip': {'eventTime': 198, 'data': {'items': [[2, 15, {'cur': 3, 'max': 20}]]}},
                'stats': {'eventTime': 199, 'data': {'hitModifier': 0}},
            })

    def test_refresh_preserves_quest_rows_without_cbor(self):
        from sync import refresh

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            catalog = root / 'catalog.json'
            before = {'source': 'Synthetic QuestieDB', 'quests': {'701': {'n': 'Field Dispatch'}},
                      'npcs': {'80': {'n': 'Courier'}}, 'gear': {'version': 1}}
            catalog.write_text(json.dumps(before))
            partial = {'quests': {}, 'npcs': {}, 'gear': {'version': 2}}
            with patch('sync.snapshot', return_value={}), patch('sync.questdb.build', return_value=partial), \
                    patch('sync.questdb.cbor2', None):
                refresh(Config(root, root), object())
            self.assertEqual(json.loads(catalog.read_text()), {key: value for key, value in before.items() if key != 'gear'})

    def test_autostart_renderers(self):
        import plistlib
        import xml.etree.ElementTree as ET

        args = ['/path with space/python', '/repo % space/companion.py', '--local']
        log = '/state dir/%project/companion.log'
        fixed = '/path with space:/usr/bin:/bin:/usr/sbin:/sbin'
        with patch.dict(os.environ, {'PATH': '/interactive/private-tools'}):
            with patch('launch_agent.Path.is_dir', return_value=True):
                plist = plistlib.loads(launchd_plist(args, log))
                self.assertEqual(plist['ProgramArguments'], args)
                self.assertEqual(plist['StandardErrorPath'], log)
                self.assertEqual(plist['EnvironmentVariables']['PATH'], fixed + ':/opt/homebrew/bin')
            with patch('launch_agent.Path.is_dir', return_value=False):
                self.assertEqual(plistlib.loads(launchd_plist(args, log))['EnvironmentVariables']['PATH'], fixed)
            unit = systemd_unit(args, log)
            self.assertIn('ExecStart="/path with space/python" "/repo %% space/companion.py" "--local"', unit)
            self.assertIn('Environment="PATH=' + fixed + '"', unit)
            self.assertIn('StandardError=append:/state dir/%%project/companion.log', unit)
            self.assertNotIn('/interactive/private-tools', unit)

        command = r'C:\Program Files\Python\pythonw.exe'
        windows_log = r'C:\State Dir\forever-mcp\companion.log'
        task = ET.fromstring(windows_task([command, r'C:\My Repo\companion.py', '--local'], windows_log))
        self.assertTrue(task.findall('.//{*}LogonTrigger'))
        self.assertEqual(task.find('.//{*}Command').text, command)
        self.assertEqual(task.find('.//{*}Arguments').text,
                         r'"C:\My Repo\companion.py" --local --autostart-log "C:\State Dir\forever-mcp\companion.log"')

    def test_autostart_log_directories_and_windows_path(self):
        from launch_agent import autostart_path, log_file

        home = Path('/home/demo')
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(log_file('darwin', home), home / 'Library/Logs/forever-mcp/companion.log')
            self.assertEqual(log_file('linux', home), home / '.local/state/forever-mcp/companion.log')
            with patch.dict(os.environ, {'XDG_STATE_HOME': '/state', 'LOCALAPPDATA': '/windows/state',
                                         'SystemRoot': r'D:\Windows', 'PATH': 'private-tools'}):
                self.assertEqual(log_file('linux', home), Path('/state/forever-mcp/companion.log'))
                self.assertEqual(log_file('win32', home), Path('/windows/state/forever-mcp/companion.log'))
                self.assertEqual(autostart_path(r'C:\Python\pythonw.exe', 'win32'),
                                 r'C:\Python;D:\Windows\System32;D:\Windows')

    def test_windows_autostart_applies_path_and_records_stderr(self):
        import sys
        import companion

        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / 'state dir/companion.log'

            def run(_args):
                self.assertEqual(os.environ['PATH'], r'C:\Python;C:\Windows\System32;C:\Windows')
                print('fixture diagnostic', file=sys.stderr)
                return 1

            with patch.dict(os.environ, {'PATH': 'private-tools', 'SystemRoot': r'C:\Windows'}), \
                    patch.object(sys, 'platform', 'win32'), patch.object(sys, 'executable', r'C:\Python\pythonw.exe'), \
                    patch.object(sys, 'argv', ['companion.py', '--autostart-log', str(log)]), \
                    patch('companion.run', side_effect=run):
                self.assertEqual(companion.main(), 1)
            self.assertRegex(log.read_text(encoding='utf-8'), r'^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d fixture diagnostic\n$')

class AutostartInstallTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'job'
        self.path.write_bytes(b'previous')
        self.calls = []

    def runner(self, responses):
        from subprocess import CompletedProcess

        scripted = iter(responses)

        def run(command, **_options):
            self.calls.append(command)
            code, out, err = next(scripted)
            return CompletedProcess(command, code, out, err)

        return run

    def test_launchd_reinstall_replaces_legacy_companion_path(self):
        import plistlib
        import sys
        from launch_agent import LABEL, install_launchd, launchd_plist, main

        repo = Path(__file__).resolve().parents[1]
        home = Path(self.tmp.name)
        plist = home / 'Library/LaunchAgents' / (LABEL + '.plist')
        plist.parent.mkdir(parents=True)
        config = repo / 'forever.config.json'
        old_args = [sys.executable, str(repo / 'companion.py'), '--config', str(config)]
        plist.write_bytes(launchd_plist(old_args, home / 'companion.log'))
        ok = (0, b'', b'')
        gone = (113, b'', b'Could not find service in domain for user gui')
        run = self.runner([ok, ok, gone, ok])

        with patch.object(sys, 'platform', 'darwin'), \
                patch.object(sys, 'argv', ['launch_agent.py', '--install']), \
                patch('launch_agent.Path.home', return_value=home), \
                patch('launch_agent.os.getuid', return_value=501, create=True), \
                patch('launch_agent.os.umask'), \
                patch('launch_agent.install_launchd', side_effect=lambda *args: install_launchd(*args, run=run)):
            main()

        args = plistlib.loads(plist.read_bytes())['ProgramArguments']
        self.assertEqual(args, [old_args[0], str(repo / 'companion/companion.py'), *old_args[2:]])
        self.assertEqual([call[1] for call in self.calls], ['print', 'bootout', 'print', 'bootstrap'])

    def test_launchd_waits_and_rolls_back_after_bootstrap_failure(self):
        from launch_agent import InstallError, LABEL, install_launchd

        running = (0, b'loaded', b'')
        gone = (113, b'', b'Could not find service in domain for user gui')
        ok = (0, b'', b'')
        failed = (5, b'', b'Bootstrap failed: 5: Input/output error')
        run = self.runner([running, ok, running, gone, failed, gone, ok])
        bootstrapped = []

        def record(command, **options):
            if command[1] == 'bootstrap':
                bootstrapped.append(self.path.read_bytes())
            return run(command, **options)

        with self.assertRaisesRegex(InstallError, 'bootstrap.*5.*restored'):
            install_launchd(self.path, b'replacement', 'gui/501', run=record, sleep=lambda _: None)
        self.assertEqual(bootstrapped, [b'replacement', b'previous'])
        self.assertEqual(self.path.read_bytes(), b'previous')
        job = f'gui/501/{LABEL}'
        self.assertEqual(self.calls, [
            ['launchctl', 'print', job], ['launchctl', 'bootout', job],
            ['launchctl', 'print', job], ['launchctl', 'print', job],
            ['launchctl', 'bootstrap', 'gui/501', str(self.path)],
            ['launchctl', 'print', job], ['launchctl', 'bootstrap', 'gui/501', str(self.path)],
        ])

    def test_launchd_does_not_install_over_a_job_that_wont_unload(self):
        from launch_agent import InstallError, install_launchd

        running = (0, b'loaded', b'')
        run = self.runner([running] * 30)
        with self.assertRaisesRegex(InstallError, 'unload'):
            install_launchd(self.path, b'replacement', 'gui/501', run=run, sleep=lambda _: None)
        self.assertEqual(self.path.read_bytes(), b'previous')
        self.assertTrue(all(call[1] != 'bootstrap' for call in self.calls))

    def test_systemd_restores_active_unit_after_restart_failure(self):
        from launch_agent import InstallError, install_systemd

        ok = (0, b'', b'')
        run = self.runner([ok, (0, b'enabled\n', b''), ok, (1, b'', b'failed'), ok, ok])
        with self.assertRaisesRegex(InstallError, 'restart.*restored'):
            install_systemd(self.path, 'forever.service', 'replacement', run=run)
        self.assertEqual(self.path.read_bytes(), b'previous')
        self.assertEqual([call[2:] for call in self.calls], [
            ['is-active', 'forever.service'], ['is-enabled', 'forever.service'],
            ['daemon-reload'], ['restart', 'forever.service'], ['daemon-reload'], ['restart', 'forever.service'],
        ])

    def test_schtasks_restores_task_after_start_failure(self):
        from launch_agent import InstallError, install_windows_task

        payloads = []
        old_xml = '<Task><Settings><Enabled>true</Enabled></Settings><Actions/></Task>'
        next_xml = '<Task><Settings><Enabled>true</Enabled></Settings><Triggers/></Task>'
        run = self.runner([(0, old_xml.encode('utf-16'), b''), (0, b'', b''), (0, b'', b''),
                           (1, b'', b'failed'), (0, b'', b''), (0, b'', b'')])

        def record(command, **options):
            if command[1] == '/Create':
                payloads.append(Path(command[command.index('/XML') + 1]).read_text(encoding='utf-16'))
            return run(command, **options)

        with patch('processes.windows_utility', return_value=r'C:\Windows\System32\schtasks.exe'), \
                self.assertRaisesRegex(InstallError, '/Run.*restored'):
            install_windows_task('Fixture Task', next_xml, run=record)
        self.assertEqual(payloads, [next_xml, old_xml])
        self.assertEqual([cmd[1] for cmd in self.calls], ['/Query', '/End', '/Create', '/Run', '/Create', '/Run'])

    def test_schtasks_reinstall_over_a_stopped_task_on_a_localized_windows(self):
        from launch_agent import install_windows_task
        from subprocess import CompletedProcess

        old_xml = '<Task><Settings><Enabled>true</Enabled></Settings><Actions/></Task>'
        # schtasks prints this error in the display language; only the /HRESULT status is language-independent.
        localized = "ERREUR : la tâche n'est pas en cours d'exécution.".encode('cp850')

        def run(command, **_options):
            self.calls.append(command)
            if command[1] == '/Query':
                return CompletedProcess(command, 0, old_xml.encode('utf-16'), b'')
            if command[1] == '/End':
                code = 0x8004130B if '/HRESULT' in command else 1
                return CompletedProcess(command, code, b'', localized)
            return CompletedProcess(command, 0, b'', b'')

        with patch('processes.windows_utility', return_value=r'C:\Windows\System32\schtasks.exe'):
            install_windows_task('Fixture Task', old_xml, run=run)
        self.assertEqual([cmd[1] for cmd in self.calls], ['/Query', '/End', '/Create', '/Run'])
