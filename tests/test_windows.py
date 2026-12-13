"""Windows-only paths exercised with synthetic data (issue #1): SID lookup, hidden consoles and Cloud gear sync."""
from contextlib import nullcontext, redirect_stderr
from functools import partial
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

import cloud_client
import live
import processes

TOKEN = 'synthetic-upload-secret-'.ljust(64, 'x')
SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
# Patching os.name itself would turn every Path into a WindowsPath on macOS and Linux.
WINDOWS_OS = SimpleNamespace(**{**vars(os), 'name': 'nt'})
POSIX_OS = SimpleNamespace(**{**vars(os), 'name': 'posix'})


def inbox(name):
    return rf'C:\Windows\System32\{name}.exe'


def fake_alias(name, realm):
    return f'id-{name}'


class WindowsSidTest(unittest.TestCase):
    def sid_from(self, output):
        with patch.object(processes, 'windows_utility', side_effect=inbox), \
                patch.object(processes.subprocess, 'check_output', return_value=output) as command:
            sid = processes.windows_sid()
        self.assertEqual(command.call_args.args[0], [inbox('whoami'), '/user', '/fo', 'csv', '/nh'])
        return sid

    def test_reads_sid_from_whoami_csv_in_any_code_page(self):
        outputs = [
            b'"pc\\synthetic","' + SID.encode() + b'"\r\n',
            b'\r\n"pc\\synthetic","' + SID.encode() + b'"\r\n',
            # A localized account name in the OEM code page (cp857 bytes are not valid UTF-8 or cp1254).
            b'"pc\\y\x81n\x8d\x9e","' + SID.encode() + b'"\r\n',
            '"pc\\synthetic","{}"\r\n'.format(SID).encode('utf-16-le'),
            # An account name that itself looks like a SID: the SID column is the last one.
            b'"pc\\S-1-2-3","' + SID.encode() + b'"\r\n',
        ]
        for output in outputs:
            self.assertEqual(self.sid_from(output), SID)

    def test_missing_sid_is_a_clear_error(self):
        for output in (b'', b'\r\n', b'"pc\\synthetic"\r\n', b'ERROR: Access denied.\r\n'):
            with self.assertRaisesRegex(ValueError, 'Windows account'):
                self.sid_from(output)

    def test_private_config_uses_sid_and_hides_consoles(self):
        calls = []

        def run(args, **options):
            calls.append((args, options))
            return subprocess.CompletedProcess(args, 0)

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'forever.config.json'
            with patch.object(cloud_client, 'os', WINDOWS_OS), patch.object(processes, 'os', WINDOWS_OS), \
                    patch.object(processes, 'windows_utility', side_effect=inbox), \
                    patch.object(processes.subprocess, 'check_output',
                                 return_value=b'\r\n"pc\\y\x81n","' + SID.encode() + b'"\r\n') as whoami, \
                    patch.object(processes.subprocess, 'run', side_effect=run):
                cloud_client.write_private_config(path, {'cloud': True})
            self.assertEqual(json.loads(path.read_text(encoding='utf-8')), {'cloud': True})
        self.assertEqual(whoami.call_args.kwargs['creationflags'] & processes.CREATE_NO_WINDOW, processes.CREATE_NO_WINDOW)
        (args, options), = calls
        self.assertEqual(args[0], inbox('icacls'))
        self.assertEqual(args[-1], f'*{SID}:(F)')
        self.assertEqual(options['creationflags'] & processes.CREATE_NO_WINDOW, processes.CREATE_NO_WINDOW)


    def test_acl_failure_never_writes_a_credential(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'forever.config.json'
            path.write_text('existing', encoding='utf-8')
            def failed(command, **options):
                self.assertTrue(options['check'])
                self.assertEqual(Path(command[1]).read_bytes(), b'')
                raise subprocess.CalledProcessError(5, command)
            with patch.object(cloud_client, 'os', WINDOWS_OS), \
                    patch.object(processes, 'windows_sid', return_value=SID), \
                    patch.object(processes, 'windows_utility', side_effect=inbox), \
                    patch.object(processes, 'run', side_effect=failed):
                with self.assertRaises(subprocess.CalledProcessError):
                    cloud_client.write_private_config(path, {'cloud_token': TOKEN})
            self.assertEqual(path.read_text(encoding='utf-8'), 'existing')
            self.assertEqual(list(path.parent.iterdir()), [path])


@unittest.skipUnless(os.name == 'nt', 'needs Windows')
class RealWindowsTest(unittest.TestCase):
    """Runs on the Windows CI runner against the real whoami and tasklist."""

    def test_real_whoami_and_tasklist(self):
        self.assertRegex(processes.windows_sid(), r'^S-1-(?:\d+-)+\d+$')
        response = processes.run([processes.windows_utility('tasklist'), '/NH', '/FO', 'CSV'], capture_output=True, text=True,
                                 errors='replace', timeout=30)
        self.assertEqual(response.returncode, 0)
        self.assertIn('.exe', response.stdout.lower())


class HiddenConsoleTest(unittest.TestCase):
    def test_flag_only_on_windows(self):
        with patch.object(processes, 'os', POSIX_OS):
            self.assertEqual(processes.hidden({'timeout': 5}), {'timeout': 5})
        with patch.object(processes, 'os', WINDOWS_OS):
            self.assertEqual(processes.hidden({'creationflags': 0x10}),
                             {'creationflags': 0x10 | processes.CREATE_NO_WINDOW})

    def test_background_commands_go_through_the_hidden_runner(self):
        # Every console program the background companion or setup can start must use processes.run/check_output.
        root = Path(__file__).resolve().parent.parent / 'companion'
        offenders = []
        for path in sorted(root.glob('*.py')):
            if path.name == 'processes.py':
                continue
            for number, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
                if any(call in line for call in ('subprocess.run(', 'subprocess.check_output(', 'subprocess.Popen(',
                                                  'subprocess.call(', 'subprocess.check_call(', 'os.system(')):
                    offenders.append(f'{path.name}:{number}')
        # sync.py reads the macOS Keychain only on darwin.
        self.assertEqual([name.split(':')[0] for name in offenders], ['sync.py'])
        line = int(offenders[0].split(':')[1])
        sync = (root / 'sync.py').read_text(encoding='utf-8').splitlines()
        self.assertIn("sys.platform == 'darwin'", sync[line - 2])
        self.assertIn("'/usr/bin/security'", sync[line])

    def test_tasklist_is_hidden(self):
        with patch.object(live.sys, 'platform', 'win32'), patch.object(processes, 'os', WINDOWS_OS), \
                    patch.object(processes, 'windows_utility', side_effect=inbox), \
                patch.object(live.subprocess, 'run',
                             return_value=subprocess.CompletedProcess([], 0, stdout='')) as command:
            live.game_running(Path('/synthetic/_forever_'))
        options = command.call_args.kwargs
        self.assertEqual(options['creationflags'] & processes.CREATE_NO_WINDOW, processes.CREATE_NO_WINDOW)
        self.assertEqual(options['errors'], 'replace')


class WindowsCloudGearTest(unittest.TestCase):
    """Unequip, then the companion's first poll: Cloud must receive the new equipment without /reload."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.game = Path(self.tmp.name) / '_forever_'
        (self.game / 'Logs').mkdir(parents=True)
        self.now = 1796400000

    def write_log(self):
        now = self.now
        player = '{"name":"Synthia","realm":"","level":20}'
        worn = '{"items":[[1,1001,{"cur":40,"max":40}],[5,1005,{"cur":60,"max":60}]]}'
        unequipped = '{"items":[[1,1001,{"cur":40,"max":40}]]}'
        stamp = time.strftime('%m/%d %H:%M:%S.123', time.localtime(now))
        (self.game / 'Logs/General.log').write_text(''.join(
            f'{stamp}  [N][Lua] {line}\r\n' for line in (
                f'FLK1 s1 1 player 1/1 {now - 30} {player}',
                f'FLK1 s1 2 equip 1/1 {now - 30} {worn}',
                f'FLK1 s1 3 equip 1/1 {now - 2} {unequipped}',
            )), encoding='utf-8')

    def upload(self, tasklist):
        self.write_log()
        requests = []

        def put(req, **_options):
            requests.append((req.selector, json.loads(req.data) if req.selector == '/live' else None))
            return nullcontext(Mock(status=204, headers={}))

        with patch.object(live.sys, 'platform', 'win32'), \
                patch.object(processes, 'windows_utility', side_effect=inbox), \
                patch.object(live.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, stdout=tasklist)), \
                patch.object(live, 'State', partial(live.State, now=lambda: self.now)), \
                patch.object(live, 'make_alias', return_value=(fake_alias, self.game)), \
                patch('live.time.time', return_value=self.now), \
                patch('live.urllib.request.build_opener', return_value=Mock(open=put)), \
                redirect_stderr(StringIO()):
            live.run(self.game, 'https://cloud.example', Path(self.tmp.name) / 'live-state.json', once=True,
                     player=Mock(id='id-Synthia', region='US'), token=TOKEN, cloud_interval=30)
        return requests

    def assert_unequipped(self, requests):
        live_bodies = [body for path, body in requests if path == '/live']
        self.assertTrue(live_bodies, 'no live upload reached Cloud')
        equip = live_bodies[-1]['characters']['id-Synthia']['sections']['equip']
        self.assertEqual(equip['data']['items'], [[1, 1001, {'cur': 40, 'max': 40}]])
        self.assertEqual(equip['eventTime'], self.now - 2)
        self.assertIs(live_bodies[-1]['heartbeat']['gameRunning'], True)
        self.assertEqual(live_bodies[-1]['heartbeat']['companionVersion'], live.COMPANION_VERSION)

    def test_client_named_by_its_game_folder(self):
        # The client's image name is whatever executable sits in the _forever_ folder, not a fixed guess.
        (self.game / 'WowSynthetic.exe').write_bytes(b'')
        rows = '"svchost.exe","4","Services","0","10.000 K"\r\n"WowSynthetic.exe","82","Console","1","1.234.567 K"\r\n'
        self.assert_unequipped(self.upload(rows))

    def test_fresh_addon_records_prove_the_game_is_running(self):
        # tasklist lists no recognised client, but General.log received ForeverLink records seconds ago.
        rows = '"svchost.exe","4","Services","0","10.000 K"\r\n"SyntheticLauncher.exe","82","Console","1","10 K"\r\n'
        self.assert_unequipped(self.upload(rows))

    def test_no_game_and_no_records_still_reports_closed(self):
        with patch.object(live.sys, 'platform', 'win32'), \
                patch.object(processes, 'windows_utility', side_effect=inbox), \
                patch.object(live.subprocess, 'run',
                             return_value=subprocess.CompletedProcess([], 0, stdout='"svchost.exe","4","Services","0","10 K"\r\n')):
            self.assertIs(live.game_running(self.game), False)
            self.assertIs(live.game_running(self.game, time.time() - 600), False)


class CloudRetryAfterTest(unittest.TestCase):
    def test_interval_collision_retries_when_the_server_says(self):
        # The Worker starts its 30 s window when a request arrives; the companion starts it when the request
        # leaves. A faster next request lands a moment early and gets 429 with Retry-After: 1.
        with tempfile.TemporaryDirectory() as tmp:
            uploader = live.CloudUploader('https://cloud.example', lambda: TOKEN, Path(tmp) / 'market.sent', 30)
            responses = [None, None, HTTPError('https://cloud.example/live', 429, 'synthetic', {'Retry-After': '1'}, None), None]
            requests = []

            def put(req, **_options):
                requests.append(req.selector)
                response = responses.pop(0)
                if response:
                    raise response
                return nullcontext(Mock(status=204, headers={}))

            uploader.open = put
            active = {'heartbeat': {'gameRunning': True}}
            with patch('live.time.monotonic', return_value=100) as clock:
                self.assertTrue(uploader.send({**active, 'version': 1}, b'{}', 'same'))
                clock.return_value = 130
                with self.assertRaises(HTTPError) as rejected:
                    uploader.send({**active, 'version': 2}, b'{}', 'same')
                rejected.exception.close()
                clock.return_value = 131
                self.assertTrue(uploader.send({**active, 'version': 2}, b'{}', 'same'))
            self.assertEqual(requests, ['/live', '/live/market', '/live', '/live'])

    def test_live_loop_does_not_add_its_own_backoff_to_a_cloud_429(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = Path(tmp) / '_forever_'
            (game / 'Logs').mkdir(parents=True)
            now = [1796400000.0]
            requests = []

            def put(req, **_options):
                if req.selector == '/live/status':
                    return nullcontext(Mock(status=200, read=lambda _limit: b'{"due":false}'))
                requests.append(req.selector)
                if len(requests) == 1:
                    raise HTTPError(req.full_url, 429, 'synthetic', {'Retry-After': '1'}, None)
                return nullcontext(Mock(status=204, headers={}))

            def tick(_seconds):
                now[0] += 2
                if now[0] > 1796400010:
                    raise StopIteration

            with patch.object(live, 'game_running', return_value=True), \
                    patch.object(live, 'make_alias', return_value=(fake_alias, game)), \
                    patch('live.time.time', side_effect=lambda: now[0]), \
                    patch('live.time.monotonic', side_effect=lambda: now[0]), \
                    patch('live_socket.LiveSocket.set_running'), \
                    patch('live_socket.LiveSocket.wait_for_capture', side_effect=tick), \
                    patch('live.urllib.request.build_opener', return_value=Mock(open=put)), \
                    redirect_stderr(StringIO()), self.assertRaises(StopIteration):
                live.run(game, 'https://cloud.example', Path(tmp) / 'live-state.json',
                         player=Mock(id='id-Synthia', region='US'), token=TOKEN, cloud_interval=30)
            # Retried two seconds later (one poll after Retry-After), not after a further 15 s backoff.
            self.assertEqual(requests[:2], ['/live', '/live'])


if __name__ == '__main__':
    unittest.main()
