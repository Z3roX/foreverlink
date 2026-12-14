"""End-to-end test: addon (stubbed WoW API) -> General.log format -> live.py state.

Run: python3 -m unittest tests/test_live.py  (needs luajit on PATH)
"""
import io
import json
import os
import shutil
import subprocess
import tempfile
import time
import unittest
from contextlib import nullcontext
from functools import partial
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.error import HTTPError

import live

ROOT = Path(__file__).resolve().parent.parent
ADDON = ROOT / 'addon/ForeverLink/ForeverLink.lua'


def addon_lines(scenario='basic'):
    out = subprocess.run(['luajit', str(ROOT / 'tests/addon_harness.lua'), str(ADDON), scenario],
                         check=True, capture_output=True, text=True).stdout
    return [x for x in out.splitlines() if x]


def as_general_log(lines):
    stamp = time.strftime('%m/%d %H:%M:%S.123')
    return ''.join(f'{stamp}  [N][Lua] {x}\r\n' for x in lines)


def fake_alias(name, realm):
    return f'id-{name}'


class LiveTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.log = self.dir / 'General.log'

    def test_cloud_pull_wakes_an_idle_capture_loop_and_socket_writer(self):
        from concurrent.futures import ThreadPoolExecutor
        from queue import Empty, Queue
        from threading import Event
        from types import SimpleNamespace

        class ReceiveTimeout(Exception):
            pass

        frames = SimpleNamespace(OPCODE_CLOSE=8, OPCODE_TEXT=1)
        incoming, sent = Queue(), Queue()
        capture_idle, socket_reading, stop = Event(), Event(), Event()
        socket = Mock()
        socket.getstatus.return_value = 101
        socket.settimeout.side_effect = lambda value: setattr(socket, 'timeout', value)
        socket.timeout = 3

        def receive(**_options):
            socket_reading.set()
            try:
                return incoming.get(timeout=socket.timeout)
            except Empty:
                raise ReceiveTimeout

        def close(*_args, **_kwargs):
            incoming.put((frames.OPCODE_CLOSE, b''))

        socket.recv_data.side_effect = receive
        socket.send.side_effect = lambda body: sent.put((time.monotonic(), json.loads(body)))
        socket.abort.side_effect = socket.close.side_effect = close
        ws = SimpleNamespace(ABNF=frames, create_connection=Mock(return_value=socket),
                             WebSocketTimeoutException=ReceiveTimeout,
                             WebSocketException=OSError, WebSocketBadStatusException=OSError)
        with patch('live_socket.websocket', ws), \
                patch.object(live, 'make_alias', return_value=(fake_alias, self.dir)), \
                patch.object(live, 'game_running', return_value=True), \
                patch.object(live.CloudUploader, 'send', side_effect=lambda *_: capture_idle.set()), \
                ThreadPoolExecutor() as pool:
            worker = pool.submit(live.run, self.dir, 'https://fixture.invalid', self.dir / 'live.json',
                                 player=Mock(id='fixture', region='US'), token='synthetic-token',
                                 cloud_interval=30, stop_capture=stop.is_set)
            try:
                self.assertTrue(capture_idle.wait(2))
                self.assertTrue(socket_reading.wait(2))
                # Let the capture loop enter its normal idle wait before injecting the pull.
                time.sleep(0.025)
                started = time.monotonic()
                incoming.put((frames.OPCODE_TEXT, b'{"type":"pull","id":"fixture"}'))
                finished, response = sent.get(timeout=2)
                elapsed_ms = (finished - started) * 1000
                self.assertEqual(response['id'], 'fixture')
                print(f'Synthetic idle pull to socket send: {elapsed_ms:.2f} ms')
                self.assertLessEqual(elapsed_ms, 50)
                self.assertEqual(socket.recv_data.call_count, 2)
            finally:
                stop.set()
                worker.result(timeout=2)

    def test_connected_uploader_pushes_a_new_scan_before_the_pull_interval(self):
        uploader = live.CloudUploader('https://fixture.example', lambda: 'x', self.dir / 'market', 600,
                                      socket=Mock(connected=True))
        uploader.checkpoint_by = float('inf')
        uploader.next_attempt = float('inf')  # the adaptive pull interval has not elapsed
        state = {'heartbeat': {'gameRunning': True}}
        with patch.object(uploader, 'put') as put, patch('live.time.monotonic', return_value=1000.0):
            uploader.send(state, b'{"scans":{}}', 'digest-1')
        self.assertEqual([c.args[0] for c in put.call_args_list], ['/live/market'])
        with patch.object(uploader, 'put') as put, patch('live.time.monotonic', return_value=1030.0):
            self.assertFalse(uploader.send(state, b'{"scans":{"x":1}}', 'digest-2'))
        put.assert_not_called()  # at most one market push a minute while prices keep changing
        with patch.object(uploader, 'put') as put, patch('live.time.monotonic', return_value=1061.0):
            uploader.send(state, b'{"scans":{"x":1}}', 'digest-2')
        self.assertEqual([c.args[0] for c in put.call_args_list], ['/live/market'])

    def test_status_throttle_does_not_delay_a_live_upload(self):
        uploader = live.CloudUploader('https://fixture.example', lambda: 'x', self.dir / 'market', 30,
                                      pause=self.dir / 'http-pause', socket=Mock(connected=False))
        uploader.checkpoint_by = float('inf')
        error = HTTPError('https://fixture.example/live/status', 503, 'fixture', {'Retry-After': '600'}, None)
        with patch.object(uploader, 'open', side_effect=error), patch.object(live.Uploader, 'send', return_value=True) as send:
            self.assertTrue(uploader.send({'heartbeat': {'gameRunning': True}}, b'{}', 'market'))
        self.assertGreater(uploader.status_poll_at - time.monotonic(), 590)
        self.assertFalse(uploader.pause.exists())
        send.assert_called_once()

    def test_persistent_status_forbidden_reports_degraded_sync_and_recovery(self):
        uploader = live.CloudUploader('https://fixture.example', lambda: 'synthetic', self.dir / 'market', 30,
                                     socket=Mock(connected=False))
        def forbidden():
            return HTTPError('https://fixture.example/live/status', 403, 'fixture', {}, None)

        with patch.object(uploader, 'open', side_effect=[forbidden(), forbidden(), forbidden(),
                nullcontext(Mock(read=Mock(return_value=b'{"due":true}')))]) as open_request, \
                patch('live.sys.stderr') as stderr:
            self.assertFalse(uploader.poll_due(1))
            self.assertFalse(uploader.status_degraded)
            self.assertFalse(uploader.poll_due(121))
            self.assertTrue(uploader.status_degraded)
            self.assertGreater(uploader.status_poll_at, 241)
            self.assertFalse(uploader.poll_due(241))
            self.assertEqual(open_request.call_count, 2)
            self.assertFalse(uploader.poll_due(uploader.status_poll_at))
            self.assertTrue(uploader.poll_due(uploader.status_poll_at))
            self.assertFalse(uploader.status_degraded)
        output = ''.join(call.args[0] for call in stderr.write.call_args_list)
        self.assertEqual(output.count('degraded'), 1)
        self.assertIn('403', output)
        self.assertIn('restored', output)
        request = open_request.call_args.args[0]
        self.assertEqual(request.get_method(), 'GET')
        self.assertEqual(request.get_header('Authorization'), 'Bearer synthetic')
        self.assertIsNone(request.get_header('Origin'))

    def test_cached_cloud_capture_during_socket_gap_reports_its_age(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node is not installed')
        start = 1796400300
        socket = Mock(connected=True)
        uploader = live.CloudUploader('https://fixture.example', lambda: 'x', self.dir / 'market', 30,
                                      socket=socket)
        uploads = []
        status_checks = []
        question_waiting = False

        def open_request(request, *, timeout):
            if request.full_url.endswith('/live/status'):
                status_checks.append(clock.return_value)
                self.assertEqual(request.get_header('User-agent'), 'ForeverLink-live/1.0')
                response = Mock(read=Mock(return_value=json.dumps({'due': question_waiting}).encode()))
            else:
                self.assertEqual(request.full_url, 'https://fixture.example/live')
                uploads.append(json.loads(request.data))
                response = Mock(status=204, headers={'X-ForeverLink-Pull': '1'})
            return nullcontext(response)

        def send(offset, beat):
            clock.return_value = offset
            wall.return_value = start + offset
            return uploader.send({
                'version': 1, 'updatedAt': wall.return_value, 'currentCharacter': 'fixture',
                'heartbeat': {'at': start + beat, 'gameRunning': True, 'companionVersion': live.COMPANION_VERSION},
                'characters': {'fixture': {'sections': {'player': {'lineTime': start, 'data': {}}}}},
            }, b'{}', None)

        with patch('live.time.monotonic') as clock, patch('live.time.time') as wall, \
                patch.object(uploader, 'open', side_effect=open_request):
            self.assertTrue(send(0, 0))
            self.assertIsNone(send(180, 180))
            socket.connected = False
            self.assertFalse(send(181, 180))
            question_waiting = True
            self.assertIsNone(send(300, 300))
            self.assertEqual(len(uploads), 1)
            self.assertTrue(send(301, 300))
        self.assertEqual(status_checks, [181, 301])
        self.assertEqual([doc['heartbeat']['at'] for doc in uploads], [start, start + 300])
        script = ("import {feedStatus} from './server/live-tools.mjs';import fs from 'node:fs';"
                  "const [cached, recovered] = JSON.parse(fs.readFileSync(0, 'utf8'));"
                  "const now = recovered.updatedAt;"
                  "const feed = doc => feedStatus(doc, doc.characters.fixture, now);"
                  "process.stdout.write(JSON.stringify([feed(cached), feed(recovered)]));")
        out = subprocess.run([node, '--input-type=module', '-e', script], input=json.dumps(uploads), cwd=ROOT,
                             check=True, capture_output=True, text=True).stdout
        cached, recovered = json.loads(out)
        self.assertEqual(cached['status'], 'capture_stale')
        self.assertEqual(cached['companionHeartbeatAgeSeconds'], 301)
        self.assertNotRegex(cached['explain'], r'disconnected|offline|reconnect')
        self.assertEqual(recovered['status'], 'live')

    def test_closed_uploader_drains_all_acknowledged_history_batches(self):
        uploader = live.CloudUploader('https://fixture.example', lambda: 'x', self.dir / 'market', 30)
        closed = {'heartbeat': {'gameRunning': False}, 'farm': {'events': [{}]}}
        uploader.was_active = True
        with patch.object(live.Uploader, 'send', return_value=True) as send:
            for _ in range(3):
                self.assertTrue(uploader.send(closed, b'{}', 'market'))
            self.assertEqual(send.call_count, 3)
            self.assertIsNone(uploader.send({'heartbeat': {'gameRunning': False}}, b'{}', 'market'))

    def test_game_close_requires_confirmed_false_and_flushes_the_final_capture(self):
        uploader = live.CloudUploader('https://fixture.example', lambda: 'x', self.dir / 'market', 30)
        requests = []

        def send(running, stamp):
            state = {'version': 1, 'updatedAt': stamp, 'characters': {}, 'heartbeat': {'at': stamp}}
            if running is not None:
                state['heartbeat']['gameRunning'] = running
            return uploader.send(state, b'{}', None)

        def open_request(request, **kwargs):
            if request.full_url.endswith('/live/status'):
                return nullcontext(Mock(read=Mock(return_value=b'{}')))
            requests.append(request)
            return nullcontext(Mock(status=204, headers={'X-ForeverLink-Pull': '1'}))

        with patch.object(uploader, 'open', side_effect=open_request), patch('live.time.monotonic') as clock:
            clock.return_value = 10
            self.assertTrue(send(True, 10))
            clock.return_value = 40
            self.assertTrue(send(None, 40))
            self.assertTrue(uploader.was_active)
            clock.return_value = 41
            self.assertTrue(send(False, 41))

        self.assertEqual([r.get_header('X-foreverlink-game-closed') for r in requests], [None, None, '1'])
        self.assertNotIn('gameRunning', json.loads(requests[1].data)['heartbeat'])
        self.assertIs(json.loads(requests[2].data)['heartbeat']['gameRunning'], False)
        self.assertEqual(uploader.live_receipt, 3)

    def test_outdated_close_is_reported_once_and_history_is_not_acknowledged(self):
        uploader = live.CloudUploader('https://fixture.example', lambda: 'x', self.dir / 'market', 30)
        uploader.was_active = uploader.adaptive = True
        old = {'heartbeat': {'gameRunning': False, 'at': 10}, 'updatedAt': 10, 'farm': {'events': [{'key': 'fixture'}]}}
        error = HTTPError(uploader.origin + '/live', 409, 'fixture', {}, io.BytesIO(b'{"error":"outdated_upload"}'))
        with patch.object(uploader, 'open', side_effect=error) as send, patch('live.sys.stderr') as stderr:
            self.assertIsNone(uploader.send(old, b'{}', None))
            self.assertIsNone(uploader.send({**old, 'updatedAt': 20}, b'{}', None))
        send.assert_called_once()
        self.assertEqual(uploader.live_receipt, 0)
        output = ''.join(call.args[0] for call in stderr.write.call_args_list)
        self.assertEqual(output.count('outdated game-close capture'), 1)
        self.assertIn('Pending history is kept locally', output)

    def state_from(self, text, chunks=1, **options):
        self.log.write_bytes(b'')
        tail, st = live.Tail(self.log), live.State(fake_alias, **options)
        data = text.encode()
        step = max(1, len(data) // chunks)
        with open(self.log, 'ab') as f:
            for i in range(0, len(data), step):
                f.write(data[i:i + step])
                f.flush()
                for line in tail.read():
                    st.feed_general(line)
        return st

    def capture(self, game, now):
        path = game / 'live-state.json'
        seen = []
        feed_general = live.State.feed_general

        def observe(state, line):
            seen.append(line)
            feed_general(state, line)

        with patch.object(live.State, 'feed_general', observe), \
                patch.object(live, 'State', partial(live.State, now=lambda: now)), \
                patch.object(live, 'make_alias', return_value=(fake_alias, game)), \
                patch.object(live, 'game_running', return_value=True), \
                patch('live.time.time', return_value=now):
            state = live.run(game, None, path, once=True, player=Mock(id='id-Hunterx', region='US'))
        return state, live.read_json(path), seen

    def test_resume_matches_replay_across_partial_records_and_combat(self):
        now = 1796400300
        at = now - 30
        before = addon_lines('ah') + [
            f'FLK1 live 1 player 1/1 {at} {{"name":"Hunterx","zone":"Cavern","instance":{{"name":"Cavern","type":"party"}}}}',
            f'FLK1 live 2 combatIdentity 1/1 {at} {{"player":"Player-1-1","instance":"Cavern"}}',
            f'FLK1 live 3 bank 1/1 {at} {{"items":[[2589,40]]}}',
            f'FLK1 live 5 loot 1/1 {at + 1} {{"id":2589,"count":2}}',
            f'FLK1 later 1 repair 1/1 {at + 1} {{"missing":5}}',
            f'FLK1 live 4 bags 1/2 {at + 2} {{"items":',
        ]
        after = [
            before[-2],  # already queued, so a retry must not enqueue it again
            f'FLK1 live 4 bags 2/2 {at + 2} [[2589,3]]}}',
            f'FLK1 later 2 player 1/1 {at + 15} {{"name":"Hunterx","zone":"Cavern"}}',
        ]
        first, rest = as_general_log(before), as_general_log(after)

        def combat(offset, payload):
            stamp = time.strftime('%m/%d/%Y %H:%M:%S.000', time.localtime(at + offset))
            return f'{stamp}  {payload}\n'

        start = combat(5, 'ENCOUNTER_START,1,"Boss",9,5')
        damage = combat(6, 'SPELL_DAMAGE,Player-1-1,"Own",0x1,0x0,Creature-1,"Target",0x2,0x0,75,"Auto Shot",1,100,10,1,0,0,0,nil,nil,nil')
        end = combat(10, 'ENCOUNTER_END,1,"Boss",9,5,1')
        split = 26  # Stop in a physical log line as well as a multipart addon record.
        for name, general, fight in [('resumed', first + rest[:split], start + damage),
                                     ('cold', first + rest, start + damage + end)]:
            logs = self.dir / name / 'Logs'
            logs.mkdir(parents=True)
            (logs / 'General.log').write_bytes(general.encode())
            (logs / 'WoWCombatLog.txt').write_bytes(fight.encode())
        game = self.dir / 'resumed'
        self.capture(game, now)
        for name, remaining in [('General.log', rest[split:]), ('WoWCombatLog.txt', end)]:
            with (game / 'Logs' / name).open('ab') as f:
                f.write(remaining.encode())
        resumed, actual, seen = self.capture(game, now)
        cold, expected, _ = self.capture(self.dir / 'cold', now)
        self.assertEqual(seen, rest.splitlines())
        self.assertEqual(actual, expected)
        self.assertEqual(resumed.snapshot(), cold.snapshot())
        self.assertEqual(resumed.history, cold.history)
        self.assertEqual(resumed.players, cold.players)
        self.assertEqual(resumed.active_session, 'later')
        self.assertEqual(resumed.combat.identity, cold.combat.identity)
        self.assertEqual(actual['combat']['encounters'][0]['damage'], 90)
        self.assertTrue(actual['farm']['events'])
        self.assertTrue(resumed.history)
        self.assertEqual(actual['characters']['id-Hunterx']['sections']['bank']['data']['items'], [[2589, 40]])

    def test_a_new_companion_rereads_the_combat_log_parsed_by_an_older_one(self):
        # An update mid-session resumed parser state past fights an older companion had parsed without the
        # group breakdown. The new version reads the newest combat log again and rebuilds those encounters.
        now = 1796400300
        at = now - 60
        game = self.dir / 'upgrade'
        logs = game / 'Logs'
        logs.mkdir(parents=True)
        (logs / 'General.log').write_text(as_general_log([
            f'FLK1 live 1 player 1/1 {at} {{"name":"Hunterx","zone":"Keep","instance":{{"name":"Keep","type":"raid"}}}}',
            f'FLK1 live 2 combatIdentity 1/1 {at} {{"player":"Player-1-1","instance":"Keep"}}',
        ]))

        def line(offset, payload):
            return time.strftime('%m/%d/%Y %H:%M:%S.000', time.localtime(at + offset)) + f'  {payload}\n'

        hit = 'SPELL_DAMAGE,{src},"{name}",{flags},0x0,Creature-0-1-1-1-9-1,"Boss",0x10a48,0x0,75,"Shot",1,{amount},0,1,0,0,0,nil,nil,nil'
        (logs / 'WoWCombatLog.txt').write_text(
            line(5, 'ENCOUNTER_START,9,"Boss",9,20')
            + line(6, hit.format(src='Player-1-1', name='Hunterx', flags='0x511', amount=100))
            + line(7, hit.format(src='Player-1-2', name='Mate', flags='0x514', amount=300))
            + line(20, 'ENCOUNTER_END,9,"Boss",9,20,0'))
        with patch.object(live, 'COMPANION_VERSION', '0.0.1'), patch('raid_history.summarize', return_value=None):
            _, older, _ = self.capture(game, now)
        self.assertNotIn('raid', older['combat']['encounters'][0])
        _, newer, _ = self.capture(game, now)
        [encounter] = newer['combat']['encounters']
        self.assertEqual(encounter['key'], older['combat']['encounters'][0]['key'])
        self.assertEqual([p['name'] for p in encounter['raid']['players']], ['Mate', 'Hunterx'])
        # The same version resumes where it stopped.
        _, again, _ = self.capture(game, now)
        self.assertEqual(again['combat'], newer['combat'])

    def test_chat_file_is_ignored_and_probes_stay_out_of_live_state(self):
        now = 1796400300
        (self.dir / 'Logs').mkdir()
        (self.dir / 'Logs/WoWChatLog.txt').write_text(f'FLK1 PROBE synthetic sink=chat t={now}\n')
        (self.dir / 'Logs/General.log').write_text(f'FLK1 PROBE synthetic sink=clog-nopad t={now}\n')
        state, captured, _ = self.capture(self.dir, now)
        self.assertIn('clog-nopad@general.log', state.data['probe']['seen'])
        self.assertNotIn('chat@chatlog', state.data['probe']['seen'])
        self.assertNotIn('probe', captured)
        self.assertNotIn('probe', state.checkpoint()['data'])

    def test_resume_replays_rotated_truncated_and_rewritten_logs(self):
        now = 1796400300
        for change in ('rotation', 'truncation', 'rewrite', 'version', 'missing-state'):
            with self.subTest(change=change):
                game = self.dir / change
                logs = game / 'Logs'
                logs.mkdir(parents=True)
                log = logs / 'General.log'
                player = f'FLK1 live 1 player 1/1 {now} {{"name":"Hunterx"}}\n'
                old = player + f'FLK1 live 2 old 1/1 {now} {{"name":"old"}}\n'
                new = player + f'FLK1 live 2 new 1/1 {now} {{"name":"new"}}\n'
                log.write_bytes(old.encode())
                self.capture(game, now)
                self.assertEqual(self.capture(game, now)[2], [])
                if change == 'rotation':
                    log.rename(log.with_suffix('.rotated'))
                    new = old  # identical anchor and size, different inode
                elif change == 'truncation':
                    new = player
                elif change != 'rewrite':
                    new = old
                    if change == 'version':
                        path = game / 'live-state.json.checkpoint.gz'
                        checkpoint = live.read_json(path, compressed=True)
                        checkpoint['version'] -= 1
                        live.write_json(path, checkpoint, compressed=True)
                    else:
                        (game / 'live-state.json').unlink()
                if change in ('rotation', 'truncation', 'rewrite'):
                    log.write_bytes(new.encode())
                _, snap, seen = self.capture(game, now)
                self.assertEqual(seen, new.splitlines())
                sections = snap['characters']['id-Hunterx']['sections']
                self.assertEqual('old' in sections, change in ('rotation', 'version', 'missing-state'))
                self.assertEqual('new' in sections, change == 'rewrite')

    def test_bank_survives_sessions_and_companion_restart(self):
        now = 1796400010
        state = live.State(fake_alias, now=lambda: now, farm_owner='id-Fixture')

        def emit(state, session, seq, kind, offset, data):
            state.feed_general(f'FLK1 {session} {seq} {kind} 1/1 {now + offset} {json.dumps(data)}')

        def bank(state):
            return state.snapshot(include_market=False)['characters']['id-Fixture']['sections']['bank']

        emit(state, 'A', 1, 'player', -10, {'name': 'Fixture'})
        emit(state, 'A', 2, 'bank', -8, {'items': [[2589, 40]]})
        original = bank(state)
        emit(state, 'B', 1, 'player', -4, {'name': 'Fixture'})
        self.assertEqual(bank(state), original)
        emit(state, 'A', 3, 'bank', -9, {'items': [[2589, 2]]})
        emit(state, 'B', 2, 'bank.unavailable', -3, {'reason': 'fixture'})
        self.assertEqual(bank(state), original)
        emit(state, 'alt', 1, 'player', -3, {'name': 'Other'})
        emit(state, 'alt', 2, 'bank', -2, {'items': [[2589, 999]]})
        self.assertNotIn('id-Other', state.data['characters'])
        state.reset_sessions()
        self.assertEqual(bank(state), original)
        emit(state, 'C', 1, 'player', -1, {'name': 'Fixture'})

        path = self.dir / 'live-state.json'
        live.write_json(path, state.snapshot(include_market=False))
        restarted = live.State(fake_alias, now=lambda: now, farm_owner='id-Fixture', saved_state=live.read_json(path))
        self.assertEqual(bank(restarted), original)
        player = Mock(id='id-Fixture', region='US')
        with patch.object(live, 'make_alias', return_value=(fake_alias, self.dir)), \
                patch.object(live, 'game_running', return_value=False):
            restored = live.run(self.dir, None, path, once=True, player=player)
        self.assertEqual(bank(restored), original)
        self.assertEqual(restored.current, 'id-Fixture')
        self.assertIsNone(restored.active_session)
        other = live.State(fake_alias, now=lambda: now, farm_owner='id-Other', saved_state=live.read_json(path))
        self.assertNotIn('id-Fixture', other.data['characters'])

        saved = self.dir / 'ForeverLink.lua'
        saved.write_text(f'''ForeverLinkDB = {{last = {{
            player = {{t={now}, owner="Fixture-Realm", body="{{\\"name\\":\\"Fixture\\",\\"realm\\":\\"Realm\\"}}"}},
            bank = {{t={now - 1}, owner="Fixture-Realm", body="{{\\"items\\":[]}}"}},
        }}}}''')
        live.apply_saved(restarted, saved)
        self.assertEqual(bank(restarted)['data']['items'], [])
        self.assertEqual(bank(restarted)['eventTime'], now - 1)
        self.assertEqual(bank(restarted)['source'], 'savedvariables')
        emit(restarted, 'D', 1, 'player', 0, {'name': 'Fixture'})
        emit(restarted, 'D', 2, 'bank', -2, {'items': [[2589, 2]]})
        self.assertEqual(bank(restarted)['data']['items'], [])

    def test_owned_auctions_change_only(self):
        for scenario in ('sales', 'sales-legacy'):
            with self.subTest(api=scenario):
                lines = addon_lines(scenario)
                self.assertEqual(sum(' auctions 1/' in line for line in lines), 2)
                self.assertIn('"unitBuyout":500', next(line for line in lines if ' auctions 1/' in line))
                c = self.state_from(as_general_log(lines)).snapshot()['characters']['id-Hunterx']
                self.assertEqual(c['sections']['auctions']['data']['houses']['neutral']['items'], [])
        self.assertEqual(sum(' auctions 1/' in line for line in addon_lines('sales-query')), 1)

    def test_character_state_and_owner_farm_events(self):
        for scenario in ('basic', 'legacy-state-apis'):
            with self.subTest(api=scenario):
                now = 1796400010
                st = self.state_from(as_general_log(addon_lines(scenario)), now=lambda: now,
                                     farm_owner='id-Hunterx')
                snap = st.snapshot()
                sections = snap['characters']['id-Hunterx']['sections']
                data = {k: s['data'] for k, s in sections.items()}
                self.assertEqual(data['stats']['rangedAP'], {'base': 900, 'pos': 35, 'neg': -10})
                self.assertEqual(data['stats']['rangedDamage'], {'min': 150, 'max': 200, 'speed': 2.8})
                self.assertEqual(data['stats']['attributes']['agility'], 104)
                self.assertEqual(data['stats']['ratingBonus']['rangedHit'], 2.5)
                self.assertEqual(data['stats'].get('itemHitPercent'), 1 if scenario == 'basic' else None)
                self.assertEqual(data['stats'].get('rangedHitModifier'), 5.25 if scenario == 'basic' else None)
                self.assertNotIn('meleeCrit', data['stats'])
                expected = {'enchant': 1503, 'cur': 30, 'max': 40, 'name': 'Item15411', 'displayName': 'Neck'}
                ring = {'name': 'Item19325', 'displayName': 'Ring'}
                if scenario == 'basic':
                    expected.update(enchantText='+7 Fixture Agility', itemLevel=63)
                    ring['itemLevel'] = 60  # read again once the client cached the item
                self.assertEqual(data['equip']['items'][0], [2, 15411, expected])
                self.assertEqual(data['equip']['items'][1], [11, 19325, ring])
                self.assertEqual(data['repair'], {'copper': 250, 'missing': 5})
                # The harness dismisses the pet last: the section keeps the summoned pet as lastSeen.
                self.assertIs(data['pet']['present'], False)
                seen = data['pet']['lastSeen']
                self.assertEqual(seen['name'], 'Testcat')
                self.assertEqual(seen['trainingPoints'], 130)
                self.assertEqual([(a['spell'], a.get('rank')) for a in seen['abilities']], [(17253, 3), (3009, 4), (4188, 2)])
                self.assertEqual(seen['actionBar'][2], {'slot': 3, 'name': 'Fixture Claw', 'spell': 3009, 'rank': 4,
                                                        'autocastAllowed': True, 'autocastEnabled': False})
                self.assertEqual(seen['talents'].get('source'), 'GetTalentInfo' if scenario == 'basic' else None)
                self.assertEqual(data['auras']['buffs'], [{'name': 'Mongoose', 'spellID': 17538, 'remainingSeconds': 200}])
                self.assertEqual(data['played'], {'totalSeconds': 50000, 'levelSeconds': 9000})
                self.assertEqual(data['meta']['ridingRank'], 75)
                currency = {'name': 'Badge', 'quantity': 3}
                if scenario == 'basic':
                    currency['id'] = 7
                self.assertEqual(data['meta']['currencies'], [currency])
                farm = snap['farm']
                self.assertEqual(farm['id'], 'id-Hunterx')
                kinds = [e['kind'] for e in farm['events']]
                self.assertTrue({'location', 'equip', 'loot', 'moneyLoot', 'death', 'repair', 'encounter'}.issubset(kinds))
                self.assertEqual([e['data']['copper'] for e in farm['events'] if e['kind'] == 'moneyLoot'], [10203])
                wear = next(e['data']['items'] for e in farm['events'] if e['kind'] == 'equip')
                self.assertEqual(wear, [[2, 15411, 1503, 35, 40]])
                self.assertNotIn('Hunterx', json.dumps(farm['events']))
        other = self.state_from(as_general_log(addon_lines()), now=lambda: now, farm_owner='id-Other')
        self.assertNotIn('farm', other.snapshot())

    def test_optional_state_apis_missing(self):
        st = self.state_from(as_general_log(addon_lines('no-state-apis')))
        c = st.snapshot()['characters']['id-Hunterx']
        self.assertTrue({'stats', 'pet', 'auras', 'repair'}.issubset(c['unavailable']))
        self.assertEqual(c['sections']['equip']['data']['items'], [
            [2, 15411, {'name': 'Item15411', 'enchantUnknown': True}],
            [11, 19325, {'name': 'Item19325', 'enchantUnknown': True}],
        ])

    def test_mail_sales_and_expirations(self):
        c = self.state_from(as_general_log(addon_lines('sales'))).snapshot()['characters']['id-Hunterx']
        result = c['sections']['auctionResults']['data']
        rows = result['items']
        self.assertEqual([row['status'] for row in rows], ['sold', 'expired', 'bought', 'cancelled'])
        self.assertEqual([rows[0][k] for k in ('item', 'quantity', 'gross', 'depositReturned', 'cut', 'net')],
                         [3827, 2, 1000, 10, 50, 960])
        self.assertEqual([rows[0]['house'], rows[1]['item'], rows[1]['quantity']], ['neutral', 2453, 3])
        self.assertEqual(rows[0]['deliveredAt'], 1796403611)
        self.assertEqual([rows[2][k] for k in ('name', 'pricePaid', 'house')], ['Other item', 200, 'house-unknown'])
        self.assertNotIn('PrivateSeller', json.dumps(rows))
        self.assertEqual([(r['item'], r['depositReturned']) for r in result['pendingDeposits']], [(2453, 30)])

    def test_pending_auction_observations_from_both_clients(self):
        for scenario in ('sales', 'sales-legacy'):
            with self.subTest(api=scenario):
                c = self.state_from(as_general_log(addon_lines(scenario))).snapshot()['characters']['id-Hunterx']
                pending = c['sections']['auctionPending']['data']
                self.assertEqual(pending['notices'], [{'item': 3827, 'name': 'Potion', 'at': 1796400011}])
                row, = pending['owned']
                self.assertEqual([row[key] for key in ('item', 'gross', 'quantity', 'house', 'seenAt')],
                                 [2453, 700, 3, 'neutral', 1796400010])
                self.assertNotIn('PrivateBidder', json.dumps(pending))

    def test_mailbox_stock_from_addon(self):
        snap = self.state_from(as_general_log(addon_lines('mail'))).snapshot()
        mail = snap['characters']['id-Hunterx']['sections']['mail']['data']
        self.assertEqual([mail['shown'], mail['total'], mail['unresolved']], [50, 60, 1])
        self.assertEqual(mail['mails'][1], {'kind': 'own_character', 'from': 'Altx', 'days': 29.4, 'items': [[2771, 10]]})
        self.assertEqual(mail['mails'][2], {'kind': 'auction_expired', 'days': 1.5, 'items': [[21277, 1], [21277, 1]]})
        self.assertEqual(mail['mails'][0], {'kind': 'player', 'money': 500, 'days': 12.5, 'items': [[2589, 20]]})
        text = json.dumps(snap)
        for private in ('PrivatePlayerSender', 'PrivateSubjectLine', 'PrivateAltSubject', 'PrivateSystemSubject', 'Fixture Herald'):
            self.assertNotIn(private, text)

    def test_mailbox_survives_both_allowlists(self):
        st = self.state_from(as_general_log(addon_lines('mail')))
        section = st.data['characters']['id-Hunterx']['sections']['mail']
        # A tampered capture: unknown fields and a player sender name must not leave the PC or reach the Worker.
        tamper = {'from': 'PrivatePlayerSender', 'subject': 'PrivateSubjectLine', 'body': 'PrivateBody',
                  'sender': 'PrivatePlayerSender'}
        section['data']['mails'][0].update(tamper)
        section['data'].update({'subject': 'PrivateSubjectLine', 'body': 'PrivateBody'})
        upload = live.project_upload(st.snapshot(include_market=False))
        mail = upload['characters']['id-Hunterx']['sections']['mail']['data']
        self.assertEqual(mail['mails'][0], {'kind': 'player', 'money': 500, 'days': 12.5, 'items': [[2589, 20]]})
        self.assertEqual(mail['mails'][1]['from'], 'Altx')
        self.assertEqual([mail['shown'], mail['total'], mail['unresolved'], len(mail['mails'])], [50, 60, 1, 9])
        results = upload['characters']['id-Hunterx']['sections']['auctionResults']['data']['items']
        buys = [row for row in results if row['status'] == 'bought']
        self.assertEqual([(row['item'], row['quantity'], row.get('pricePaid')) for row in buys],
                         [(11174, 2, 1234), (11176, 1, None)])
        self.assertNotIn('Private', json.dumps(upload))
        node = shutil.which('node')
        if not node:
            self.skipTest('node is not installed')
        # The Worker projects again on its own: send it the tampered section directly.
        both = {**upload, 'characters': {'id-Hunterx': {'sections': {'mail': section}}}}
        script = ("import {projectLive} from './server/live-schema.mjs';import fs from 'node:fs';"
                  "process.stdout.write(JSON.stringify(projectLive(JSON.parse(fs.readFileSync(0, 'utf8')))))")
        out = subprocess.run([node, '--input-type=module', '-e', script], input=json.dumps(both), cwd=ROOT,
                             check=True, capture_output=True, text=True).stdout
        self.assertEqual(json.loads(out)['characters']['id-Hunterx']['sections']['mail']['data'], mail)
        self.assertNotIn('Private', out)

    def test_legacy_and_exploration_survive_the_owner_upload(self):
        state = self.state_from(as_general_log(addon_lines('basic')))
        sections = state.data['characters']['id-Hunterx']['sections']
        sections['exploration']['data']['zones'][-1]['ignored'] = 'PrivateCharacterName'
        sections['legacy']['data']['trees'][0]['ignored'] = 'PrivateCharacterName'
        challenges = {row['id']: row for row in sections['legacyChallenges']['data']['items']}
        challenges[64030]['earnedBy'] = 'PrivateCharacterName'
        challenges[62012]['criteria'] = [{'i': 1, 'id': 111544, 'done': False, 'have': 149, 'need': 150,
                                         'name': 'PrivateCharacterName'}]
        upload = live.project_upload(state.snapshot(include_market=False))
        result = upload['characters']['id-Hunterx']['sections']
        points = result['legacy']['data']
        self.assertEqual([points[k] for k in ('earned', 'spent', 'available', 'max')], [8, 2, 6, 16])
        self.assertEqual([node['rank'] for node in points['trees'][0]['nodes']], [2, 0])
        self.assertEqual(result['exploration']['data']['zones'][-1],
                         {'mapID': 1444, 'artID': 2170, 'explored': [5369, 5375]})
        uploaded = {row['id']: row for row in result['legacyChallenges']['data']['items']}
        self.assertEqual(uploaded[64030], {'id': 64030, 'completed': True, 'date': 20261202,
                                          'accountWide': True, 'wasEarnedByMe': False})
        self.assertEqual(uploaded[62031]['date'], 20261213)
        self.assertNotIn('criteria', uploaded[62031])
        self.assertEqual(uploaded[62012]['criteria'], [{'i': 1, 'id': 111544, 'done': False, 'have': 149, 'need': 150}])
        self.assertNotIn('PrivateCharacterName', json.dumps(upload))

    def test_achievement_upload_bounds_and_projects_unfinished_criteria(self):
        criteria = [{'name': '荆棘谷' if i else '界' * 513, 'have': i, 'need': 'bad', 'ignored': 'Private'}
                    for i in range(70)]
        capture = {'completed': 30, 'open': [None, {'id': 'invalid'},
                   {'id': 781, 'name': 'Explore Stranglethorn Vale', 'category': '界' * 513,
                    'done': 26, 'total': 27, 'criteria': criteria, 'ignored': 'Private'},
                   *[{'id': 70000 + i} for i in range(300)]]}
        state = {'currentCharacter': 'synth', 'characters': {'synth': {'sections': {'achievements': {'data': capture}}}}}

        def uploaded():
            return live.project_upload(state)['characters']['synth']['sections']['achievements']['data']

        section = uploaded()
        self.assertEqual(section['completed'], 30)
        self.assertEqual(len(section['open']), 256)
        self.assertTrue(section['openTruncated'])
        row = section['open'][0]
        self.assertEqual((row['id'], row['done'], row['total']), (781, 26, 27))
        self.assertEqual(len(row['criteria']), 64)
        self.assertTrue(row['criteriaTruncated'])
        self.assertEqual(row['criteria'][0], {'have': 0})
        self.assertEqual(row['criteria'][1], {'name': '荆棘谷', 'have': 1})
        self.assertNotIn('category', row)
        self.assertNotIn('Private', json.dumps(section))
        capture['open'] = [{'id': i + 1, 'name': '界' * 170,
                            'criteria': [{'name': '界' * 170, 'have': 0, 'need': 1}] * 64}
                           for i in range(100)]
        stress = uploaded()
        self.assertLessEqual(len(json.dumps(stress, ensure_ascii=False, separators=(',', ':')).encode()), 144 * 1024)

    def test_large_achievement_record_reassembles_from_whisper_chunks(self):
        lines = addon_lines('achievement-size')
        state = self.state_from(as_general_log(lines))
        data = state.data['characters']['id-Hunterx']['sections']['achievements']['data']
        self.assertEqual(len(data['open']), 100)
        over_cap, at_cap = data['open'][:2]
        self.assertEqual((over_cap['done'], over_cap['total']), (30, 100))
        self.assertNotIn('criteria', over_cap)
        self.assertTrue(over_cap['criteriaTruncated'])
        self.assertEqual((at_cap['done'], at_cap['total'], len(at_cap['criteria'])), (36, 100, 64))
        self.assertEqual(set(at_cap['criteria'][0]), {'name'})
        self.assertTrue(any(row.get('criteriaTruncated') for row in data['open'][2:]))
        parts = [line.split(maxsplit=6) for line in lines if ' achievements ' in line]
        payload = ''.join(part[6] for part in parts).encode()
        self.assertLessEqual(len(payload), 30 * 1024)
        self.assertTrue(1 < len(parts) <= 160)
        upload = live.project_upload(state.snapshot(include_market=False))
        self.assertEqual(upload['characters']['id-Hunterx']['sections']['achievements']['data'], data)

    def test_item_level_survives_both_allowlists(self):
        st = self.state_from(as_general_log(addon_lines('basic')))
        section = st.data['characters']['id-Hunterx']['sections']['equip']
        rows = section['data']['items']
        # A tampered capture: levels that are not positive numbers are dropped on both sides.
        rows[0][2]['itemLevel'] = 'PrivateLevel'
        rows[1][2]['itemLevel'] = 0
        rows[2][2]['itemLevel'] = 25.5
        upload = live.project_upload(st.snapshot(include_market=False))
        equip = upload['characters']['id-Hunterx']['sections']['equip']['data']
        self.assertEqual([row[2].get('itemLevel') for row in equip['items']], [None, None, 25.5])
        self.assertNotIn('Private', json.dumps(upload))
        node = shutil.which('node')
        if not node:
            self.skipTest('node is not installed')
        sent = self.state_from(as_general_log(addon_lines('basic'))).data['characters']['id-Hunterx']['sections']['equip']
        self.assertEqual([row[2].get('itemLevel') for row in sent['data']['items']], [63, 60, 25])
        script = ("import {projectLive} from './server/live-schema.mjs';import fs from 'node:fs';"
                  "process.stdout.write(JSON.stringify(projectLive(JSON.parse(fs.readFileSync(0, 'utf8')))))")
        for raw, levels in ((sent, [63, 60, 25]), (section, [None, None, 25.5])):
            both = {**upload, 'characters': {'id-Hunterx': {'sections': {'equip': raw}}}}
            out = subprocess.run([node, '--input-type=module', '-e', script], input=json.dumps(both), cwd=ROOT,
                                 check=True, capture_output=True, text=True).stdout
            items = json.loads(out)['characters']['id-Hunterx']['sections']['equip']['data']['items']
            self.assertEqual([row[2].get('itemLevel') for row in items], levels)
            self.assertNotIn('Private', out)

    def test_hearthstone_meta_capture_and_upload(self):
        lines = addon_lines('hearthstone')
        captures = [i for i, line in enumerate(lines) if ' meta 1/1 ' in line]
        expected = [
            (1796400000, 'Fixture Inn', {'remainingSeconds': 60, 'ready': False}),
            (1796400010, 'Fixture Inn', {'remainingSeconds': 50, 'ready': False}),
            (1796400070, 'Fixture Harbor', {'remainingSeconds': 0, 'ready': True}),
            (1796400071, 'Fixture Harbor', None),
        ]
        self.assertEqual(len(captures), len(expected))
        for i, (at, bind, cooldown) in zip(captures, expected):
            with self.subTest(capture=at):
                st = self.state_from(as_general_log(lines[:i + 1]))
                caps = st.snapshot()['characters']['id-Hunterx']['client']['data']['caps']
                self.assertTrue(caps['C_Container.GetItemCooldown'])
                upload = live.project_upload(st.snapshot(include_market=False))
                meta = upload['characters']['id-Hunterx']['sections']['meta']
                self.assertEqual(meta['eventTime'], at)
                self.assertEqual(meta['data']['bindLocation'], bind)
                self.assertEqual(meta['data'].get('hearthCooldown'), cooldown)

        old = self.state_from(as_general_log(addon_lines('basic')))
        meta = live.project_upload(old.snapshot())['characters']['id-Hunterx']['sections']['meta']['data']
        self.assertEqual(meta['bindLocation'], 'Darnassus')
        self.assertNotIn('hearthCooldown', meta)

    def travel_captures(self, scenario):
        state = live.State(fake_alias, now=lambda: 1796400300)
        captures = {}
        for line in addon_lines(scenario):
            state.feed_general(line)
            row = state.data['characters'].get('id-Hunterx', {}).get('sections', {}).get('travel')
            if row and row['eventTime'] not in captures:
                upload = live.project_upload(state.snapshot(include_market=False))
                travel = upload['characters']['id-Hunterx']['sections']['travel']['data']['options']
                captures[row['eventTime']] = {option['id']: option for option in travel}
        return captures

    def test_travel_engineer_reports_equip_delay_and_removes_lost_items(self):
        first, swapped, cooldown_ended, removed = self.travel_captures('travel-engineer').values()
        self.assertEqual(set(first), {18984, 18986})
        self.assertEqual(first[18984], {
            'kind': 'item', 'id': 18984, 'name': 'Dimensional Ripper - Everlook',
            'destination': 'Everlook', 'equipped': True, 'remainingSeconds': 122, 'ready': False,
        })
        self.assertEqual(first[18986], {
            'kind': 'item', 'id': 18986, 'name': 'Ultrasafe Transporter: Gadgetzan',
            'destination': 'Gadgetzan', 'equipped': False, 'equipCooldownSeconds': 30,
            'remainingSeconds': 0, 'ready': False,
        })
        self.assertEqual(swapped[18984]['equipCooldownSeconds'], 30)
        self.assertEqual(swapped[18986]['remainingSeconds'], 30)
        self.assertTrue(swapped[18986]['equipped'])
        self.assertNotIn('equipCooldownSeconds', swapped[18986])
        self.assertTrue(cooldown_ended[18986]['ready'])
        self.assertEqual(set(removed), {18986})

    def test_travel_mage_uses_learned_spells_and_counts_the_right_runes(self):
        first, refreshed, restocked = self.travel_captures('travel-mage').values()
        self.assertEqual(list(first), [3561, 11416, 1297659])
        self.assertEqual(first[3561], {
            'kind': 'spell', 'id': 3561, 'name': 'Teleport: Stormwind', 'destination': 'Stormwind',
            'reagentId': 17031, 'reagentCount': 2, 'remainingSeconds': 12, 'ready': False,
        })
        self.assertTrue(refreshed[3561]['ready'])
        self.assertEqual((first[11416]['reagentId'], first[11416]['reagentCount']), (17032, 0))
        self.assertFalse(first[11416]['ready'])
        self.assertEqual((restocked[11416]['reagentCount'], restocked[11416]['ready']), (1, True))
        self.assertEqual((first[1297659]['destination'], first[1297659]['ready']), ('Dalaran', True))

    def test_travel_bind_refresh_hearthstone_astral_recall_and_moonglade(self):
        first, rebound = self.travel_captures('travel-hearth').values()
        self.assertEqual(list(first), [6948])
        self.assertEqual(first[6948]['destination'], 'Fixture Inn')
        self.assertEqual(rebound[6948]['destination'], 'Fixture Harbor')
        first, rebound = self.travel_captures('travel-shaman').values()
        self.assertEqual((first[556]['destination'], rebound[556]['destination']), ('Fixture Inn', 'Fixture Harbor'))
        druid, = self.travel_captures('travel-druid').values()
        self.assertEqual((druid[18960]['destination'], druid[18960]['ready']), ('Moonglade', True))

    def test_mailbox_ingest_keeps_stock_only_and_survives_restart(self):
        now = 1796400010
        state = live.State(fake_alias, now=lambda: now, farm_owner='id-Fixture')

        def emit(state, session, seq, kind, offset, data):
            state.feed_general(f'FLK1 {session} {seq} {kind} 1/1 {now + offset} {json.dumps(data)}')

        def mail(state):
            return state.snapshot(include_market=False)['characters']['id-Fixture']['sections']['mail']

        emit(state, 'A', 1, 'player', -10, {'name': 'Fixture'})
        emit(state, 'A', 2, 'mail', -8, {'shown': 2, 'total': 2, 'mails': [
            {'kind': 'player', 'from': 'PrivatePlayerSender', 'subject': 'PrivateSubjectLine', 'body': 'PrivateBody',
             'days': 2.5, 'items': [[2589, 4], ['bad', 1]]},
            {'kind': 'own_character', 'from': 'Altx', 'cod': 0, 'money': 75, 'days': 9},
            {'kind': 'unknown-kind', 'items': [[1, 1]]},
        ]})
        original = mail(state)
        self.assertEqual(original['data'], {'shown': 2, 'total': 2, 'mails': [
            {'kind': 'player', 'days': 2.5, 'items': [[2589, 4]]},
            {'kind': 'own_character', 'money': 75, 'days': 9, 'from': 'Altx'}]})
        emit(state, 'A', 3, 'mail', -9, {'mails': []})  # older read
        emit(state, 'B', 1, 'player', -4, {'name': 'Fixture'})
        emit(state, 'B', 2, 'mail.unavailable', -3, {'reason': 'fixture'})
        self.assertEqual(mail(state), original)
        path = self.dir / 'live-state.json'
        live.write_json(path, state.snapshot(include_market=False))
        restarted = live.State(fake_alias, now=lambda: now, farm_owner='id-Fixture', saved_state=live.read_json(path))
        self.assertEqual(mail(restarted), original)

    def test_mail_dedup_and_privacy(self):
        lines = addon_lines('sales')
        self.assertEqual(sum(' auctionResults 1/' in line for line in lines), 1)
        for name in ('PrivateBuyer', 'PrivateSeller', 'PrivateBidder', 'PrivateSender'):
            self.assertNotIn(name, '\n'.join(lines))

    def test_one_shot_retries_transient_live_upload_and_keeps_http_status(self):
        from contextlib import redirect_stderr
        from io import StringIO
        from urllib.error import HTTPError, URLError

        origin = 'https://forever.example'
        for failures, expected_delay, terminal in [
            ([500, 'network'], [1, 2], None), ([401], [], 401), ([503, 503, 503], [1, 2], 503),
        ]:
            with self.subTest(failures=failures):
                steps = iter(failures)
                requests = []

                def put(req, **_kwargs):
                    requests.append(req.selector)
                    code = next(steps, None)
                    if code == 'network':
                        raise URLError('fixture socket error')
                    if code:
                        raise HTTPError(req.full_url, code, 'fixture error', {}, None)
                    return nullcontext(Mock(status=204))

                player = Mock(id='id-Hunterx', region='US')
                path = self.dir / f'case-{failures[0]}/live-state.json'
                path.parent.mkdir()
                with patch.object(live, 'make_alias', return_value=(fake_alias, self.dir)), \
                        patch.object(live, 'game_running', return_value=False), \
                        patch('sync.upload_token', return_value='test'), \
                        patch('live.urllib.request.build_opener', return_value=Mock(open=put)), \
                        patch('live.time.sleep') as wait, redirect_stderr(StringIO()) as errors:
                    if terminal:
                        with self.assertRaises(HTTPError) as raised:
                            live.run(self.dir, origin, path, player=player, once=True)
                        self.assertEqual(raised.exception.code, terminal)
                        raised.exception.close()
                    else:
                        live.run(self.dir, origin, path, player=player, once=True)
                        self.assertEqual(requests, ['/live', '/live', '/live', '/live/market'])
                        self.assertIn('HTTP 500', errors.getvalue())
                    self.assertEqual([call.args[0] for call in wait.call_args_list], expected_delay)

    def test_windows_game_detection_reads_each_tasklist_row(self):
        background = '"Background.exe","80","Console","1","10 K"\n"Other.exe","81","Console","1","10 K"\n'
        game = '"WowClassic.exe","82","Console","1","10 K"\n'
        with patch.object(live.sys, 'platform', 'win32'), \
                patch('processes.windows_utility', return_value=r'C:\Windows\System32\tasklist.exe'), \
                patch.object(live.subprocess, 'run') as command:
            command.return_value = subprocess.CompletedProcess([], 0, stdout=background)
            self.assertIs(live.game_running(self.dir), False)
            command.return_value.stdout += game
            self.assertIs(live.game_running(self.dir), True)

    def test_posting_history_export(self):
        from snapshot import auctionator_postings

        now = 1796400000
        row = {'time': now - 3600, 'price': 500, 'quantity': 2, 'bidder': 'PrivateBidder'}
        history = {'3827': {1: row, 2: {**row, 'time': now - 31 * 86400}}, 'gr:3827:1': {1: row}}
        self.assertEqual(auctionator_postings(history, now), {3827: [[now - 3600, 500, 2]]})

    def test_quests_professions_recipes_bags_prices(self):
        st = self.state_from(as_general_log(addon_lines()), chunks=7)  # split mid-line on purpose
        c = st.snapshot()['characters']['id-Hunterx']
        toc_version = next(line.split(':', 1)[1].strip()
                           for line in ADDON.with_suffix('.toc').read_text().splitlines()
                           if line.startswith('## Version:'))
        self.assertEqual(c['client']['data']['version'], toc_version)
        q = c['sections']['quests']['data']
        self.assertEqual(q['count'], 2)
        raptor = q['quests'][0]
        self.assertEqual(raptor['title'], 'Raptor Mastery | test')
        self.assertEqual(raptor['objectives'][0]['have'], 3)
        self.assertEqual(raptor['objectives'][0]['need'], 10)
        self.assertEqual(raptor['objectives'][0]['objectiveText'], 'Stranglethorn Raptor slain: 3/10')
        self.assertEqual(raptor['objectiveSummary'], 'Speak to the marshal to receive a disguise.')
        self.assertEqual(q['quests'][1]['objectiveSummary'], '雪' * 300)
        self.assertTrue(q['quests'][1]['complete'])
        self.assertEqual(c['recipes']['Alchemy']['data']['recipes'][0]['mats'], [[2453, 1], [2452, 1]])
        self.assertEqual(dict(map(tuple, c['sections']['bags']['data']['items'])), {2452: 4, 2453: 10, 3030: 100, 10249: 2})
        self.assertNotIn('prices', c['sections'])  # no auction house opened: the read cannot be told apart by house
        saved = c['sections']['pricesSaved']['data']
        self.assertEqual(saved['market'], 'saved')
        self.assertEqual({p['id']: p.get('min') for p in saved['prices']}[3827], 900)  # product price refreshed after the recipe read
        kinds = [e['kind'] for e in c['events']]
        self.assertEqual(kinds.count('loot'), 1)  # another player's loot is not recorded
        self.assertEqual(kinds.count('encounter'), 1)
        self.assertEqual(st.data['probe']['seen'].keys() >= {'clog-nopad@general.log', 'clog-padded@general.log'}, True)
        pos = c['sections']['pos']['data']
        self.assertEqual((pos['map'], pos['x'], pos['y'], pos['localMap']), ('冬泉谷', 54.9, 51.0, '麦索瑞尔'))
        equipped = c['sections']['equip']['data']['items']
        self.assertEqual([row[:2] for row in equipped], [[2, 15411], [11, 19325], [15, 10249]])
        self.assertEqual(equipped[2][2]['suffixID'], -15)
        self.assertEqual(equipped[2][2]['displayName'], '大师披风 of the Monkey')
        self.assertEqual(equipped[2][2]['suffixName'], 'of the Monkey')
        self.assertEqual(equipped[2][2]['stats'], {'agility': 12, 'intellect': 7})
        self.assertEqual(c['sections']['bags']['data']['gear'][0][2]['stats'], {'agility': 18})
        tal = c['sections']['talents']['data']
        self.assertEqual((tal['active'], tal['unspent']), (1, 0))
        g1 = tal['groups'][0]['trees']
        self.assertEqual([(t['name'], t['points']) for t in g1], [('野兽控制', 6), ('射击', 5), ('生存', 0)])
        self.assertEqual([x['name'] for x in g1[0]['talents']], ['凶暴', '狂野怒火'])  # by tier
        self.assertEqual(sum(t['points'] for t in tal['groups'][1]['trees']), 0)
        leg = c['sections']['legacy']['data']
        self.assertEqual((leg['available'], leg['total'], len(leg['trees'])), (6, 8, 1))
        t0 = leg['trees'][0]
        self.assertEqual((t0['name'], t0['spent']), ('专业', 2))
        self.assertEqual((t0['nodes'][1]['name'], t0['nodes'][1]['needSpent'], t0['nodes'][1]['desc']), ('商人好价', 5, '出售给商人的价格提高 2%。'))
        rep = c['sections']['rep']['data']
        self.assertEqual([(f['name'], f.get('group'), f['label'], f['value']) for f in rep['factions']],
                         [('暴风城', '联盟', '尊敬', 15000), ('海加尔山', None, '友善', 4200)])
        self.assertEqual(rep['collapsed'], ['其他'])
        self.assertEqual(rep['factions'][0]['groupID'], 469)
        self.assertEqual(c['recipes']['Alchemy']['data']['skillLine'], 171)
        offers = c['sections']['offers']['data']['npcs']
        self.assertEqual([(o['npc'], o['lvl'], o['q'], o['full']) for o in offers], [(40833, 58, [92533, 93127], True)])

    def test_talents_from_class_trait_tree(self):
        st = self.state_from(as_general_log(addon_lines('traits')))
        tal = st.snapshot()['characters']['id-Hunterx']['sections']['talents']['data']
        trees = tal['groups'][0]['trees']
        self.assertEqual([t['points'] for t in trees], [6, 5, 0])
        self.assertEqual([(x['name'], x['tier'], x['col']) for x in trees[0]['talents']], [('凶暴', 1, 1), ('狂野怒火', 2, 2)])
        self.assertEqual(tal['source'], 'C_ClassTalents')
        self.assertEqual([x['spell'] for x in trees[0]['talents']], [3011, 3012])

    def test_prices_split_by_auction_house(self):
        st = self.state_from(as_general_log(addon_lines('ah')))
        sec = st.snapshot()['characters']['id-Hunterx']['sections']
        mins = lambda k: {p['id']: p.get('min') for p in sec[k]['data']['prices']}
        self.assertEqual((sec['ah']['data']['market'], sec['ah']['data']['npc']), ('faction', 8670))
        self.assertEqual(sec['pricesNeutral']['data']['market'], 'neutral')
        self.assertEqual(mins('pricesNeutral'), {2452: None, 2453: 150, 3827: None})  # only what changed at Gadgetzan
        self.assertTrue(next(p for p in sec['pricesNeutral']['data']['prices'] if p['id'] == 2452)['otherHouse'])
        self.assertEqual(mins('prices'), {2452: 80, 2453: None, 3827: 900})  # 150 was the neutral price, not the faction one
        self.assertEqual(sec['pricesSaved']['data']['market'], 'saved')  # the login read came before any auction house
        self.assertEqual(mins('pricesSaved'), {2452: 85, 2453: 120, 3827: 900})

    def test_empty_quest_log_is_known_not_missing(self):
        st = self.state_from(as_general_log(addon_lines('empty')))
        q = st.snapshot()['characters']['id-Hunterx']['sections']['quests']['data']
        self.assertEqual(q, {'count': 0, 'quests': []})

    def test_full_scans_chunked_once_and_filed_by_house(self):
        lines = addon_lines('ah')
        records = [line.split()[1:5] for line in lines if ' ahScan ' in line]
        self.assertEqual(len({tuple(row[:2]) for row in records}), 2)
        self.assertTrue(any(row[3].startswith('2/') for row in records))
        st = self.state_from(as_general_log(lines), chunks=11)
        sec = st.snapshot()['characters']['id-Hunterx']['sections']
        for key, price in [('ahScan', 9596), ('ahScanNeutral', 8100)]:
            self.assertEqual(sec[key]['data']['items'][0], [18334, price, 2, 55, 231111, [[price, 2], [price + 300, 53]]])

    def test_passive_full_scans_reach_market_history(self):
        lines = addon_lines('replicate')
        st = self.state_from(as_general_log(lines), chunks=17, now=lambda: 1796401200)
        market = st.market_snapshot()
        history = market['priceHistory']['id-Hunterx']['faction']
        self.assertEqual(history[101][0][1:], [10, 10, 14])
        self.assertEqual(history[102][0][1:], [7.5, 7.5, 2])
        self.assertEqual({item for item in history if item < 3000}, {101, 102, 108, 109, 201})
        self.assertEqual(market['scans']['id-Hunterx']['ahScanNeutral']['data']['items'],
                         [[203, 100, 5, 5, 100, [[100, 5]]]])

        lines = addon_lines('replicate-size')
        st = self.state_from(as_general_log(lines), chunks=31, now=lambda: 1796400020)
        scans = st.market_snapshot()['scans']['id-Hunterx']
        self.assertEqual(set(scans), {'ahScanNeutral'})
        scan = scans['ahScanNeutral']['data']
        self.assertEqual(scan['at'], 1796400012)
        self.assertEqual(len(scan['items']), 20000)
        for i, row in enumerate(scan['items'], 1):
            price = 100000000 + i
            self.assertEqual(row, [100000 + i, price, 3, 3, price, [[price, 3]]])

    def test_unresolved_auction_rows_stay_local(self):
        lines = addon_lines('replicate-coverage')
        st = self.state_from(as_general_log(lines), chunks=7, now=lambda: 1796400030)
        market = st.market_snapshot()
        scan = market['scans']['id-Hunterx']['ahScan']['data']
        expected = {'at': 1796400010, 'market': 'faction', 'ref': [],
                    'items': [[701, 100, 190, 190, 100, [[100, 190]]]]}
        self.assertEqual(scan, {**expected, 'unresolved': 5})
        self.assertEqual(market['priceHistory']['id-Hunterx']['faction'][701][0][1:], [100, 100, 190])
        wire = json.dumps(market)  # send_market projects the decoded JSON, with string item keys.
        self.assertEqual(live.project_market(json.loads(wire))['scans']['id-Hunterx']['ahScan']['data'], expected)

        # Give the Worker the original record too, before the companion drops unknown fields.
        node = shutil.which('node')
        if not node:
            self.skipTest('node is not installed')
        script = """
            import {readFileSync} from 'node:fs'
            import {projectMarket} from './server/live-schema.mjs'
            import {fullScan} from './server/live-tools.mjs'
            const {scans} = projectMarket(JSON.parse(readFileSync(0, 'utf8')))
            const sections = scans['id-Hunterx']
            process.stdout.write(JSON.stringify(fullScan({sections}, {}, {}, 'faction')))
        """
        out = subprocess.run([node, '--input-type=module', '-e', script], input=wire, cwd=ROOT,
                             check=True, capture_output=True, text=True).stdout
        self.assertEqual(json.loads(out), expected)

    def test_history_persists_and_expires(self):
        lines = as_general_log(addon_lines('ah'))
        path = self.dir / 'ah-history.json.gz'
        now = 1796400300
        st = self.state_from(lines, now=lambda: now, history_path=path)
        expected = [now // 86400, 9596, 231111, 55]
        self.assertEqual(st.snapshot()['priceHistory']['id-Hunterx']['faction'][18334], [expected])
        restored = live.State(fake_alias, now=lambda: now, history_path=path)
        self.assertEqual(restored.snapshot()['priceHistory']['id-Hunterx']['faction'][18334], [expected])
        expired = live.State(fake_alias, now=lambda: now + 60 * 86400, history_path=path)
        self.assertEqual(expired.snapshot()['priceHistory'], {})

    def test_heartbeat_does_not_upload_or_replace_market_file(self):
        now = 1796400300
        archive = self.dir / 'ah-history.json.gz'
        state_class = live.State
        st = self.state_from(as_general_log(addon_lines('ah')), now=lambda: now, history_path=archive)
        state_file = self.dir / 'live-state.json'
        market_file = self.dir / 'live-market.json'
        requests, files = [], []

        def put(req, **kwargs):
            requests.append((req.selector, json.loads(req.data)))
            return nullcontext(Mock(status=204))

        def tick(_):
            nonlocal now
            files.append((json.loads(state_file.read_text()),
                          market_file.stat().st_ino if market_file.exists() else None))
            if len(files) == 3:
                raise StopIteration
            now += 60 if len(files) == 1 else 3
            if len(files) == 2:
                (self.dir / 'Logs/General.log').write_text(
                    f'FLK1 fresh 1 player 1/1 {now} {{"name":"Hunterx"}}\n'
                    f'FLK1 fresh 2 ahScan 1/1 {now} '
                    f'{{"at":{now},"market":"faction","items":[],"ref":[[18334,12000,8]]}}\n')

        (self.dir / 'Logs').mkdir()
        with patch.object(live, 'State', return_value=st) as state_factory, \
                patch.object(live, 'make_alias', return_value=(fake_alias, self.dir)), \
                patch.object(live, 'game_running', return_value=True), patch('sync.upload_token', return_value='test'), \
                patch('live.time.time', side_effect=lambda: now), patch('live.time.sleep', side_effect=tick), \
                patch('live.urllib.request.build_opener', return_value=Mock(open=put)):
            with self.assertRaises(StopIteration):
                live.run(self.dir, 'https://forever.example', state_file, player=Mock(id='id-Hunterx', region='US'))
            state_factory.return_value = state_class(fake_alias, now=lambda: now, history_path=archive)
            live.run(self.dir, 'https://forever.example', state_file, player=Mock(id='id-Hunterx', region='US'), once=True)

        self.assertEqual([path for path, _ in requests],
                         ['/live', '/live/market', '/live', '/live', '/live/market', '/live'])
        for snap, inode in files:
            self.assertIsNotNone(inode)
            self.assertNotIn('priceHistory', snap)
            self.assertTrue({'ahScan', 'ahScanNeutral'}.isdisjoint(snap['characters']['id-Hunterx']['sections']))
        self.assertEqual(files[0][1], files[1][1])
        self.assertNotEqual(files[1][1], files[2][1])
        self.assertEqual(market_file.stat().st_ino, files[2][1])
        first, latest = requests[1][1], requests[4][1]
        self.assertEqual(set(first['scans']['id-Hunterx']), {'ahScan', 'ahScanNeutral'})
        self.assertEqual(latest['priceHistory']['id-Hunterx']['faction']['18334'][-1][2], 12000)
        self.assertEqual(live.project_market(json.loads(market_file.read_text())), latest)

    def test_snapshot_caches_history_until_its_inputs_change(self):
        now = 1796400300
        st = self.state_from(as_general_log(addon_lines('ah')), now=lambda: now)
        with patch.object(st, 'price_history', wraps=st.price_history) as calculate:
            first = st.snapshot()['priceHistory']
            st.data['heartbeat'] = {'at': now + 60}
            self.assertEqual(st.snapshot()['priceHistory'], first)
            self.assertEqual(calculate.call_count, 1)
            now += 60
            st.scan('id-Hunterx', {'market': 'faction', 'at': now, 'items': [], 'ref': [[18334, 12000, 8]]},
                    {'eventTime': now})
            self.assertEqual(st.snapshot()['priceHistory']['id-Hunterx']['faction'][18334][-1][2], 12000)
            self.assertEqual(calculate.call_count, 2)
            now += 86400
            st.snapshot()
            self.assertEqual(calculate.call_count, 2)
            now += 59 * 86400
            self.assertEqual(st.snapshot()['priceHistory'], {})
            self.assertEqual(calculate.call_count, 3)

    def test_nul_hole_and_truncation(self):
        lines = addon_lines()
        text = as_general_log(lines).encode()
        self.log.write_bytes(text[:200] + b'\0' * 50)
        tail, st = live.Tail(self.log), live.State(fake_alias)
        for line in tail.read():
            st.feed_general(line)
        self.assertNotIn('id-Hunterx', st.data['characters'])  # stopped at the hole
        self.log.write_bytes(text)  # hole filled
        for line in tail.read():
            st.feed_general(line)
        self.assertIn('quests', st.data['characters']['id-Hunterx']['sections'])
        self.log.write_bytes(b'')  # client restart empties the file
        self.assertEqual(tail.read(), [])
        self.log.write_bytes(text)
        st2 = live.State(fake_alias)
        for line in tail.read():
            st2.feed_general(line)
        self.assertIn('quests', st2.data['characters']['id-Hunterx']['sections'])

    def test_combat_log_encounter_deduplicated_with_addon(self):
        st = self.state_from(as_general_log(addon_lines()))
        stamp = time.strftime('%-m/%-d/%Y %H:%M:%S.1234-5')
        # The harness reports Onyxia at its fake clock; the combat log line uses the real clock,
        # so align the addon event time first to model the same kill seen twice.
        ev = [e for e in st.data['characters']['id-Hunterx']['events'] if e['kind'] == 'encounter'][0]
        ev['eventTime'] = time.time()
        st.feed_combat(f'{stamp}  ENCOUNTER_END,1084,"Onyxia",9,40,1,123456')
        encs = [e for e in st.data['characters']['id-Hunterx']['events'] if e['kind'] == 'encounter']
        self.assertEqual(len(encs), 1)
        self.assertEqual(encs[0]['alsoSeenIn'], ['combatlog'])

    def test_farm_combat_requires_owner_instance_evidence(self):
        at = 1796400000
        st = live.State(fake_alias, now=lambda: at + 120, farm_owner='id-Hunterx')

        def player(seq, offset, name):
            body = {'name': name, 'realm': 'R', 'zone': 'Cavern', 'instance': {'name': 'Cavern', 'type': 'party'}}
            st.feed_general(f'FLK1 session {seq} player 1/1 {at + offset} {json.dumps(body)}')

        def encounter(offset, id):
            stamp = time.strftime('%-m/%-d/%Y %H:%M:%S.000', time.localtime(at + offset))
            st.feed_combat(f'{stamp}  ENCOUNTER_START,{id},"Boss",9,5')

        player(1, 10, 'Hunterx')
        player(2, 60, 'Other')
        encounter(5, 1)
        encounter(30, 2)
        encounter(90, 3)
        events = [e for e in st.snapshot()['farm']['events'] if e['kind'] == 'encounter']
        self.assertEqual([(e['eventTime'], e['data']) for e in events], [(at + 30, {'instance': 'Cavern'})])

    def test_container_layouts_split_bags_and_bank(self):
        expected = {'bags-forever': ([[2453, 8], [8831, 12]], [[4306, 20], [10249, 1], [13463, 4]]),
                    'bags-era': ([[2453, 8], [3030, 70]], [[4306, 20], [8831, 12], [13463, 4]])}
        for scenario, (bags, bank) in expected.items():
            with self.subTest(layout=scenario):
                st = self.state_from(as_general_log(addon_lines(scenario)))
                sections = st.snapshot()['characters']['id-Hunterx']['sections']
                self.assertEqual(sections['bags']['data']['items'], bags)
                self.assertEqual(sections['bank']['data']['items'], bank)
                if scenario == 'bags-forever':
                    detail = sections['bank']['data']['gear'][0][2]
                    self.assertEqual((detail['setID'], detail['setName'], detail['stats']), (999, 'Fixture Set', {'agility': 21}))

    def test_loadout_collectors_and_capabilities(self):
        for scenario in ('basic', 'modern-loadout'):
            st = self.state_from(as_general_log(addon_lines(scenario)))
            c = st.snapshot()['characters']['id-Hunterx']
            d = {k: row['data'] for k, row in c['sections'].items()}
            self.assertEqual([r['slot'] for r in d['actionbars']['slots']], [1, 120])
            self.assertEqual([r['scope'] for r in d['macros']['items']], ['account', 'character'])
            self.assertNotIn('body', d['macros']['items'][1])
            self.assertEqual(d['macros']['items'][1]['unresolved'], 1)
            self.assertEqual([r['id'] for r in d['spellbook']['tabs'][0]['spells']], [75, 14281])
            self.assertEqual(d['bags']['ammo'], {'id': 3030, 'count': 100})
            self.assertEqual(d['pvp']['honorableKills'], {'lifetime': 120, 'session': 3, 'yesterday': 9, 'week': 30})
            self.assertEqual(d['pvp']['rank'], 3)
            self.assertEqual(d['achievements']['completed'], 20)
            self.assertEqual(d['collections']['battlePets'], 5)
            self.assertTrue(c['client']['data']['caps']['GetNumCompletedAchievements'])
        other = self.state_from(as_general_log(addon_lines()), farm_owner='id-Other')
        self.assertNotIn('id-Hunterx', other.snapshot()['characters'])

    def test_own_combat_history_filters_others_and_counts_damage(self):
        at = 1796400000
        st = live.State(fake_alias, now=lambda: at + 120, farm_owner='id-Hunterx')
        st.feed_general('FLK1 fake 1 player 1/1 %s {"name":"Hunterx","realm":"R"}' % at)
        st.feed_general('FLK1 fake 2 combatIdentity 1/1 %s {"player":"Player-1-1","pet":"Pet-1-2","instance":"Cavern"}' % at)

        def fight(offset, payload):
            stamp = time.strftime('%-m/%-d/%Y %H:%M:%S.000', time.localtime(at + offset))
            st.feed_combat(f'{stamp}  {payload}')

        fight(10, 'ENCOUNTER_START,1,"Boss",9,5')
        fight(11, 'SPELL_DAMAGE,Player-1-1,"Own",0x1,0x0,Creature-1,"Target",0x2,0x0,75,"Auto Shot",1,100,10,1,0,0,0,nil,nil,nil')
        advanced = ','.join(['Pet-1-3', 'Player-1-1'] + ['0'] * 17)
        fight(12, f'SPELL_DAMAGE,Pet-1-3,"OtherPetLabel",0x1,0x0,Creature-1,"Target",0x2,0x0,17253,"Bite",1,{advanced},50,80,0,1,0,0,0,nil,nil,nil,ST')
        fight(13, 'SPELL_DAMAGE,Player-1-9,"OtherName",0x1,0x0,Creature-1,"Target",0x2,0x0,99,"OtherSpell",1,200,0,1,0,0,0,nil,nil,nil')
        fight(14, 'UNIT_DIED,0000000000000000,nil,0x0,0x0,Player-1-1,"Own",0x1,0x0,0')
        fight(14, 'UNIT_DIED,0000000000000000,nil,0x0,0x0,Player-1-9,"OtherName",0x1,0x0,0')
        fight(20, 'ENCOUNTER_END,1,"Boss",9,5,1')
        snap = st.snapshot()
        report, = snap['combat']['encounters']
        self.assertEqual((report['damage'], report['petDamage'], report['deaths'], report['duration']), (90, 50, 1, 10))
        self.assertEqual([a['id'] for a in report['abilities']], [75, 17253])
        for secret in ('Player-1-', 'Pet-1-', 'OtherName', 'Target', 'OtherPetLabel', 'combatIdentity'):
            self.assertNotIn(secret, json.dumps(snap))

    def test_addon_threat_summary_waits_for_its_encounter(self):
        st = self.state_from(as_general_log(addon_lines('threat')), farm_owner='id-Hunterx')
        summary, = st.combat.threat
        self.assertEqual({k: summary[k] for k in ('id', 'maxPct', 'aggroCount', 'samples')},
                         {'id': 1084, 'maxPct': 100, 'aggroCount': 2, 'samples': 5})
        self.assertNotIn('threat', st.snapshot()['characters']['id-Hunterx']['sections'])

    def test_combat_attributes_owned_pet_when_advanced_block_describes_target(self):
        at = 1796400000
        st = live.State(fake_alias, now=lambda: at + 120, farm_owner='id-Hunterx')
        st.feed_general('FLK1 fake 1 player 1/1 %s {"name":"Hunterx","realm":"R"}' % at)
        st.feed_general('FLK1 fake 2 combatIdentity 1/1 %s {"player":"Player-1-1","instance":"Cavern"}' % at)

        def fight(offset, payload):
            stamp = time.strftime('%-m/%-d/%Y %H:%M:%S.000', time.localtime(at + offset))
            st.feed_combat(f'{stamp}  {payload}')

        target = 'Creature-1,"Target",0x2,0x0'
        advanced = ','.join(['Creature-1', '0000000000000000'] + ['0'] * 17)
        fight(10, 'ENCOUNTER_START,1,"Boss",9,5')
        fight(11, f'SPELL_DAMAGE,Player-1-1,"Own",0x511,0x0,{target},75,"Auto Shot",1,100,0,1,0,0,0,nil,nil,nil')
        fight(12, f'SWING_DAMAGE,Pet-1-2,"Pet",0x1111,0x0,{target},{advanced},30,30,0,1,0,0,0,nil,nil,nil')
        fight(13, f'SPELL_DAMAGE,Pet-1-2,"Pet",0x1111,0x0,{target},17253,"Bite",1,{advanced},50,50,0,1,0,0,0,nil,nil,nil')
        fight(14, f'SPELL_DAMAGE,Pet-1-9,"Party Pet",0x1112,0x0,{target},17253,"Bite",1,{advanced},90,90,0,1,0,0,0,nil,nil,nil')
        fight(20, 'ENCOUNTER_END,1,"Boss",9,5,1')
        report, = st.snapshot()['combat']['encounters']
        self.assertEqual(report['petDamage'], 80)
        self.assertTrue(report['petDamageObserved'])
        self.assertEqual([(a['id'], a['damage']) for a in report['abilities'] if a['pet']], [(17253, 50), (0, 30)])

    def test_profession_with_space_and_utf8_split_across_chunks(self):
        lines = addon_lines('utf8')
        quest_parts = [x for x in lines if ' quests ' in x]
        self.assertGreater(len(quest_parts), 1)  # the long title really is split
        st = self.state_from(as_general_log(lines))
        c = st.snapshot()['characters']['id-Hunterx']
        self.assertEqual(c['sections']['quests']['data']['quests'][0]['title'], 'Jöe 雪' * 200)
        self.assertIn('First Aid', c['recipes'])

    def test_nul_run_that_never_fills_is_skipped(self):
        text = as_general_log(addon_lines()).encode()
        self.log.write_bytes(b'\0' * 64 + text)
        tail, st = live.Tail(self.log), live.State(fake_alias)
        for _ in range(live.Tail.NUL_PATIENCE + 1):
            for line in tail.read():
                st.feed_general(line)
        self.assertIn('quests', st.data['characters']['id-Hunterx']['sections'])

    def test_sparse_nul_hole_is_skipped_in_one_poll_after_patience(self):
        with self.log.open('wb') as log:
            log.write(b'before\n')
            log.seek(420 << 20)
            log.write(b'after\n')
        tail = live.Tail(self.log)
        self.assertEqual(tail.read(), ['before'])
        for _ in range(tail.NUL_PATIENCE - 1):
            self.assertEqual(tail.read(), [])
        self.assertEqual(tail.read(), ['after'])
        self.assertEqual(tail.gaps, 1)
        self.assertFalse(tail.has_more)
        self.assertEqual(live.Tail.resume(self.log, tail.checkpoint()).read(), [])

    def test_truncation_counts_as_reset(self):
        self.log.write_bytes(as_general_log(addon_lines()).encode())
        tail = live.Tail(self.log)
        tail.read()
        self.log.write_bytes(b'')
        tail.read()
        self.assertEqual(tail.resets, 1)

    def test_savedvariables_fallback(self):
        sv = self.dir / 'ForeverLink.lua'
        quests = '{\\"count\\":0,\\"quests\\":[]}'
        recipes = '{\\"profession\\":\\"工程学\\",\\"recipes\\":[]}'
        player = '{\\"name\\":\\"Hunterx\\",\\"realm\\":\\"R\\"}'
        sv.write_text('ForeverLinkDB = {\n["last"] = {\n["quests"] = {\n["owner"] = "Hunterx-R",\n["t"] = 1796400000,\n["body"] = "%s",\n},\n'
                      '["recipes"] = {\n["owner"] = "Hunterx-R",\n["t"] = 1796400000,\n["body"] = "%s",\n},\n'
                      '["player"] = {\n["t"] = 1796400000,\n["body"] = "%s",\n},\n},\n}\n' % (quests, recipes, player))
        st = live.State(fake_alias)
        live.apply_saved(st, sv)
        sec = st.data['characters']['id-Hunterx']['sections']['quests']
        self.assertEqual((sec['data'], sec['source']), ({'count': 0, 'quests': []}, 'savedvariables'))
        self.assertIn('工程学', st.data['characters']['id-Hunterx']['recipes'])  # UTF-8 survives the latin-1 reader

    def test_equal_time_save_keeps_live_provenance(self):
        st = live.State(fake_alias, farm_owner='id-Hunterx')
        player = '{"name":"Hunterx","realm":"Realm"}'
        st.feed_general('FLK1 own 1 player 1/1 100 ' + player)
        path = self.dir / 'ForeverLink.lua'
        path.write_text('ForeverLinkDB = { last = { player = { t = 100, body = ' + json.dumps(player) + ' } } }')
        live.apply_saved(st, path)
        self.assertEqual(st.snapshot()['characters']['id-Hunterx']['sections']['player']['source'], 'general.log')

    def test_saved_equipment_retains_tooltip_fallbacks(self):
        st = live.State(fake_alias, farm_owner='id-Fixture')
        path = self.dir / 'ForeverLink.lua'
        player = json.dumps(json.dumps({'name': 'Fixture', 'realm': 'FixtureRealm'}))
        equip = {'items': [[2, 100, {'name': 'Fixture Item', 'enchant': 99, 'enchantText': '+7 Fixture Agility'}]]}
        body = json.dumps(json.dumps(equip))
        path.write_text(f'ForeverLinkDB = {{ last = {{ player = {{ t = 100, body = {player} }}, '
                        f'equip = {{ t = 100, owner = "Fixture-FixtureRealm", body = {body} }} }} }}')
        live.apply_saved(st, path)
        sec = st.snapshot()['characters']['id-Fixture']['sections']['equip']
        self.assertEqual((sec['data'], sec['source'], sec['eventTime']), (equip, 'savedvariables', 100))

    def test_saved_auctions_stay_with_their_owner(self):
        sv = self.dir / 'ForeverLink.lua'
        sv.write_text(r'''ForeverLinkDB = { ["last"] = {
            ["player"] = { ["t"] = 1796400000, ["body"] = "{\"name\":\"Hunterx\",\"realm\":\"测试\"}" },
            ["auctions"] = { ["t"] = 1796400000, ["owner"] = "Hunterx-测试", ["body"] = "{\"houses\":{}}" },
            ["auctionResults"] = { ["t"] = 1796400000, ["owner"] = "Alt-R", ["body"] = "{\"items\":[]}" },
            ["auctionPending"] = { ["t"] = 1796400000, ["owner"] = "Alt-R", ["body"] = "{\"notices\":[]}" },
        } }''')
        st = live.State(fake_alias)
        live.apply_saved(st, sv)
        sections = st.data['characters']['id-Hunterx']['sections']
        self.assertIn('auctions', sections)
        self.assertNotIn('auctionResults', sections)
        self.assertNotIn('auctionPending', sections)

    def test_alias_matches_snapshot_id_for_name_realm_keys(self):
        import hashlib
        sv = self.dir / 'WTF/Account/fixture-account/SavedVariables'
        sv.mkdir(parents=True)
        (sv / 'BagBrother.lua').write_text('BrotherBags = {\n["PvP"] = {\n["Hunterx Testrealm"] = {\n["level"] = 59,\n},\n},\n}\n')
        alias, _ = live.make_alias(self.dir)
        prefix = hashlib.sha256(str(sv).encode()).hexdigest()[:8] + '-'
        # snapshot.py: sha256(BagBrother name + ' ' + realm key)
        self.assertEqual(alias('Hunterx', 'Testrealm'), prefix + hashlib.sha256(b'Hunterx Testrealm PvP').hexdigest()[:8])

    def test_capture_follows_a_second_character_saved_on_the_same_account(self):
        from forever_config import Config, discover

        account = self.dir / 'WTF/Account/SYNTHETIC'
        saved = account / 'SavedVariables'
        saved.mkdir(parents=True)
        (self.dir / 'Logs').mkdir()
        now = int(time.time())
        realm = 'Synthétique'

        def save(name, at):
            body = json.dumps({'name': name, 'realm': realm, 'class': 'HUNTER', 'level': 10}, ensure_ascii=False)
            (saved / 'ForeverLink.lua').write_text(
                f'ForeverLinkDB = {{ last = {{ player = {{ t = {at}, owner = '
                f'{json.dumps(name + "-" + realm, ensure_ascii=False)}, body = {json.dumps(body, ensure_ascii=False)} }} }} }}',
                encoding='utf-8')
            # Forever names the character folders' group by number, not by the realm name.
            own = account / '91' / name / 'SavedVariables/ForeverLink.lua'
            own.parent.mkdir(parents=True, exist_ok=True)
            own.write_text('ForeverLinkCharDB = {}')
            for path in (own, saved / 'ForeverLink.lua'):
                os.utime(path, (at + 1, at + 1))

        def records(session, name, at):
            return [f'FLK1 {session} 1 player 1/1 {at} ' + json.dumps({'name': name, 'realm': realm}, ensure_ascii=False),
                    f'FLK1 {session} 2 stats 1/1 {at} ' + json.dumps({'hitModifier': 1})]

        config = Config(self.dir, self.dir / 'state', account='SYNTHETIC')
        save('Firstsynth', now - 600)
        first = discover(config)
        save('Secondsynth', now - 60)
        general = self.dir / 'Logs/General.log'
        path = self.dir / 'state/live-state.json'
        path.parent.mkdir()
        with patch.object(live, 'game_running', return_value=True):
            polls = iter(range(3))
            second = live.run(self.dir, None, path, interval=0, player=first, config=config,
                              stop_capture=lambda: next(polls, None) is None)
            self.assertEqual((second.name, second.realm), ('Secondsynth', realm))
            general.write_text(as_general_log(
                records('a', 'Firstsynth', now - 600) + records('b', 'Secondsynth', now - 60) +
                [f'FLK1 PROBE b-{now} sink=clog-nopad t={now}']), encoding='utf-8')
            state = live.run(self.dir, None, path, once=True, player=second)
        self.assertEqual(state.current, second.id)
        self.assertEqual(list(state.data['characters']), [second.id])
        self.assertIn('stats', state.data['characters'][second.id]['sections'])
        self.assertEqual(state.data['probe']['token'], f'b-{now}')

    def test_capture_switches_on_live_player_after_log_recreation_without_a_save(self):
        from dataclasses import replace
        from forever_config import Config, discover

        account = self.dir / 'WTF/Account'
        saved = account / 'SYNTHETIC/SavedVariables'
        saved.mkdir(parents=True)
        (saved / 'BagBrother.lua').write_text(
            'BrotherBags = { ["91"] = { ["Mainsynth-Test Realm"] = { level = 41, class = "DRUID" } } }')
        now = int(time.time())
        body = json.dumps(json.dumps({'name': 'Mainsynth', 'realm': 'Test Realm'}))
        saved_file = saved / 'ForeverLink.lua'
        saved_file.write_text(f'ForeverLinkDB = {{ last = {{ player = {{ t = {now - 20}, body = {body} }} }} }}')
        for folder in ('SYNTHETIC', 'UNAPPROVED'):
            name = 'Altsynth' if folder == 'SYNTHETIC' else 'Othersynth'
            path = account / folder / '91' / name / 'SavedVariables/ForeverLink.lua'
            path.parent.mkdir(parents=True)
            path.write_text('ForeverLinkCharDB = {}')
            os.utime(path, (now - 200, now - 200))

        config = Config(self.dir, self.dir, account='SYNTHETIC')
        main = discover(config)
        alt = discover(replace(config, name='Altsynth'))
        self.assertEqual(main.name, 'Mainsynth')
        self.assertEqual((alt.realm, alt.bucket), ('91', '91'))
        logs = self.dir / 'Logs'
        logs.mkdir()
        general = logs / 'General.log'
        general.write_text(as_general_log([
            f'FLK1 main 1 player 1/1 {now - 19} {{"name":"Mainsynth","realm":"Test Realm"}}',
        ]))
        state_path = self.dir / 'live-state.json'
        checkpoint = state_path.with_name('live-state.json.checkpoint.gz')
        revision = saved_file.stat().st_mtime_ns
        alt_at = now - 10
        probe = f'alt-{now}'

        def rotate():
            self.assertEqual(json.loads(state_path.read_text())['currentCharacter'], main.id)
            general.rename(logs / 'previous.log')
            general.write_text(as_general_log([
                f'FLK1 alt 1 combatIdentity 1/1 {alt_at} {{"player":"Player-1-50","pet":"Pet-1-51"}}',
                f'FLK1 alt 2 hello 1/2 {alt_at} {{"version":',
                f'FLK1 alt 2 hello 2/2 {alt_at} "0.4.20"}}',
                f'FLK1 alt 3 player 1/1 {alt_at} {{"name":"Altsynth","realm":"Test Realm","class":"HUNTER","level":10}}',
                f'FLK1 alt 4 pet 1/1 {alt_at} {{"active":true}}',
                f'FLK1 alt 5 pos 1/1 {alt_at} {{"mapID":1,"x":10,"y":20}}',
                f'FLK1 PROBE {probe} sink=clog-padded t={now}',
            ]))

        def follow(player, after_first_poll):
            polls = iter((None, after_first_poll))

            def stop_capture():
                action = next(polls, False)
                if action:
                    action()
                return action is False

            with patch.object(live, 'game_running', return_value=True):
                return live.run(self.dir, None, state_path, interval=0, player=player, config=config,
                                stop_capture=stop_capture)

        selected = follow(main, rotate)
        self.assertIsNotNone(selected, 'the live player record should switch the account to the alt')
        self.assertEqual((selected.id, selected.realm), (alt.id, 'Test Realm'))
        self.assertEqual(saved_file.stat().st_mtime_ns, revision)
        self.assertEqual(discover(config), main)

        def check_capture_and_append_other_account():
            capture = json.loads(state_path.read_text())
            self.assertEqual(capture['currentCharacter'], alt.id)
            self.assertEqual(list(capture['characters']), [alt.id])
            character = capture['characters'][alt.id]
            self.assertEqual(character['client']['data']['version'], '0.4.20')
            self.assertEqual(character['sections']['pet']['source'], 'general.log')
            self.assertEqual(character['sections']['pos']['data']['x'], 10)
            self.assertEqual(live.read_json(checkpoint, compressed=True)['state']['combat']['identity'],
                             [['Player-1-50', 'Pet-1-51', None]])
            with general.open('a') as stream:
                stream.write(as_general_log([
                    f'FLK1 other 1 player 1/1 {now} {{"name":"Othersynth","realm":"Test Realm"}}',
                    f'FLK1 other 2 combatIdentity 1/1 {now} {{"player":"Player-1-99"}}',
                    f'FLK1 other 3 pos 1/1 {now} {{"x":99}}',
                ]))

        self.assertIsNone(follow(selected, check_capture_and_append_other_account))
        capture = json.loads(state_path.read_text())
        self.assertIsNone(capture['currentCharacter'])
        self.assertEqual(list(capture['characters']), [alt.id])
        self.assertEqual(live.read_json(checkpoint, compressed=True)['state']['combat']['identity'],
                         [['Player-1-50', 'Pet-1-51', None], [None, None, None]])

    def test_capture_uses_the_latest_login_across_log_read_batches(self):
        from forever_config import Config, discover

        saved = self.dir / 'WTF/Account/SYNTHETIC/SavedVariables'
        saved.mkdir(parents=True)
        (saved / 'BagBrother.lua').write_text(
            'BrotherBags = { Realm = { Oldsynth = { level = 41, lastUpdate = 10 }, '
            'Newsynth = { level = 10, lastUpdate = 20 } } }')
        config = Config(self.dir, self.dir, account='SYNTHETIC')
        player = discover(config)
        self.assertEqual(player.name, 'Newsynth')
        general = self.dir / 'Logs/General.log'
        general.parent.mkdir()
        now = int(time.time())
        with general.open('w') as stream:
            stream.write(as_general_log([f'FLK1 old 1 player 1/1 {now - 10} {{"name":"Oldsynth","realm":"Realm"}}']))
            for _ in range(128):
                stream.write(' ' * 65536 + '\n')  # A log larger than one Tail read.
            stream.write(as_general_log([f'FLK1 new 1 player 1/1 {now} {{"name":"Newsynth","realm":"Realm"}}']))
        state_path = self.dir / 'live-state.json'
        polls = iter(range(3))
        with patch.object(live, 'game_running', return_value=True):
            self.assertIsNone(live.run(self.dir, None, state_path, interval=0, player=player, config=config,
                                       stop_capture=lambda: next(polls, None) is None))
        self.assertEqual(json.loads(state_path.read_text())['currentCharacter'], player.id)

    def test_skill_console_line(self):
        st = self.state_from(as_general_log(addon_lines()) + time.strftime('%-m/%-d %H:%M:%S.000') +
                             '  [N][Console] Skill 171 increased from 150 to 151\r\n')
        ev = st.data['characters']['id-Hunterx']['events'][-1]
        self.assertEqual(ev['data'], {'skillId': 171, 'from': 150, 'to': 151})


if __name__ == '__main__':
    unittest.main()
