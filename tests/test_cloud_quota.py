"""Cloud uploads stay inside the per-account daily quota and back off when Cloud says it is reached."""
from contextlib import nullcontext, redirect_stderr
import gzip
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
import urllib.request

import live
from forever_config import Config, DEFAULT_CLOUD_ORIGIN
from sync import http_detail, refresh

TOKEN = 'synthetic-upload-secret-'.ljust(64, 'x')
DAY = 86400
DAILY_BYTES = 16 << 20  # Cloud's default per-account upload bytes (cloud/protocol.mjs byteLimit)
DAILY_REQUESTS = 3600  # Cloud's default per-account requests (cloud/protocol.mjs requestLimit)


def quota_error(url, code='daily_upload_bytes', wait='3600'):
    body = json.dumps({'error': code, 'error_description': 'synthetic'}).encode()
    return HTTPError(url, 429, 'synthetic', {'Retry-After': wait}, io.BytesIO(body))


def synthetic_live(n, events=300):
    """A live document the size of a played character: full sections and 300 recent events."""
    rows = [{'kind': 'loot', 'eventTime': 1796400000 + i, 'observedAt': 1796400000 + i, 'lineTime': None,
             'source': 'general.log', 'key': f'{i:07x}:{i}',
             'data': {'at': 1796400000 + i, 'bind': 0, 'count': 1 + i % 3, 'id': 1000 + i * 7 % 9000,
                      'instance': 'Synthetic Vale', 'name': f'Synthetic Item {i * 13 % 997}', 'origin': 'loot',
                      'vendor': i % 50}} for i in range(events)]
    sections = {f'section{k}': {'eventTime': 1796400000, 'source': 'general.log',
                                'data': {'rows': [[k, i, f'value {i}'] for i in range(120)]}} for k in range(12)}
    return {'version': 1, 'updatedAt': 1796400000 + n, 'heartbeat': {'at': 1796400000 + n, 'gameRunning': True},
            'currentCharacter': 'id-Synthia',
            'characters': {'id-Synthia': {'sections': {**sections, 'pos': {'eventTime': n, 'data': {'x': n}}},
                                          'events': rows, 'errors': [], 'recipes': {}, 'unavailable': {}}}}


class Recorder:
    def __init__(self, accept_gzip=True):
        self.requests, self.accept_gzip = [], accept_gzip

    def __call__(self, req, **_options):
        self.requests.append((req.selector, req.data, dict(req.header_items())))
        headers = {'X-ForeverLink-Accept-Encoding': 'gzip'} if self.accept_gzip else {}
        return nullcontext(Mock(status=204, headers=headers))

    @property
    def wire(self):
        return sum(len(data) for _, data, _ in self.requests)


class CloudQuotaTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def uploader(self, opener, interval=30):
        uploader = live.CloudUploader(DEFAULT_CLOUD_ORIGIN, lambda: TOKEN, self.root / 'market.sent', interval,
                                      usage=self.root / 'cloud-usage.json', gzip_marker=self.root / 'cloud-gzip',
                                      pause=self.root / 'cloud-pause')
        uploader.open = opener
        return uploader

    def play(self, seconds, *, changing=True, start=20792 * DAY):  # starts at midnight UTC, as Cloud's quota day does
        """Drive the uploader the way live.run does: a 0.5 s loop, a fresh heartbeat every 60 s."""
        opener = Recorder()
        uploader = self.uploader(opener)
        clock = [float(start)]
        with patch('live.time.monotonic', side_effect=lambda: clock[0]), \
                patch('live.time.time', side_effect=lambda: clock[0]), redirect_stderr(io.StringIO()):
            beat, changed, n = None, True, 0
            for second in range(0, seconds, 10):
                clock[0] = start + second
                if beat is None or clock[0] - beat >= 60:
                    beat, changed = clock[0], True
                if changing:
                    n, changed = second, True
                if changed:
                    doc = synthetic_live(n)
                    doc['heartbeat']['at'] = doc['updatedAt'] = beat
                    sent = uploader.send(doc, b'{}', 'same')
                    changed = not (sent or sent is None)
        return opener

    def test_four_hours_of_play_stay_well_under_the_daily_quota(self):
        opener = self.play(4 * 3600)
        self.assertLess(opener.wire, DAILY_BYTES // 2)
        self.assertLess(len(opener.requests), DAILY_REQUESTS // 4)
        # Cloud allows a live upload every 30 s: play keeps that pace.
        self.assertGreater(len(opener.requests), 4 * 3600 / 30 * 0.9)

    def test_a_day_with_the_game_open_never_reaches_the_daily_quota(self):
        opener = self.play(DAY)
        # Live uploads stop at 12 MiB a day, leaving the rest of the quota for snapshot uploads.
        self.assertLess(opener.wire, 13 << 20)
        self.assertLess(len(opener.requests), DAILY_REQUESTS // 2)

    def test_heartbeat_only_changes_upload_often_enough_to_stay_online(self):
        opener = self.play(3600, changing=False)
        live_uploads = [r for r in opener.requests if r[0] == '/live']
        # The Worker reports the companion offline 150 s after the last heartbeat (server/live-tools.mjs).
        self.assertLessEqual(len(live_uploads), 3600 / 120 + 1)
        self.assertGreaterEqual(len(live_uploads), 3600 / 150)

    def test_uploads_are_gzipped_once_cloud_advertises_it_and_fall_back_when_refused(self):
        opener = Recorder()
        uploader = self.uploader(opener)
        with patch('live.time.monotonic', return_value=100) as clock:
            self.assertTrue(uploader.send(synthetic_live(1), b'{}', 'same'))
            clock.return_value = 131
            self.assertTrue(uploader.send(synthetic_live(2), b'{}', 'same'))
        (_, first, plain), (_, second, packed) = [r for r in opener.requests if r[0] == '/live']
        self.assertNotIn('Content-encoding', plain)
        self.assertEqual(packed['Content-encoding'], 'gzip')
        self.assertEqual(json.loads(gzip.decompress(second)), live.project_upload(synthetic_live(2)))
        self.assertLess(len(second), len(first) / 4)
        self.assertTrue((self.root / 'cloud-gzip').exists())

        def refuse(req, **_options):
            raise HTTPError(req.full_url, 415, 'synthetic', {}, io.BytesIO(b'{}'))
        uploader.open = refuse
        with patch('live.time.monotonic', return_value=200), self.assertRaises(HTTPError) as refused:
            uploader.send(synthetic_live(3), b'{}', 'same')
        refused.exception.close()
        self.assertFalse((self.root / 'cloud-gzip').exists())
        self.assertFalse(uploader.gzip)

    def test_daily_quota_429_is_logged_with_its_code_and_pauses_snapshots(self):
        state = self.root / 'state'
        config = Config(game=self.root, state_dir=state, origin=DEFAULT_CLOUD_ORIGIN, write_token=TOKEN, cloud=True)
        docs = [{'characters': [{'id': 'fixture', 'level': 1}], 'markets': {}}]
        requests = []

        def put(req, **_options):
            requests.append(req.selector)
            if len(requests) == 1:
                raise quota_error(req.full_url)
            return nullcontext(Mock(status=204, headers={}))

        with patch('sync.snapshot', side_effect=lambda *_args: docs[0]), patch('sync.questdb.build', return_value=None), \
                patch.object(urllib.request, 'build_opener', return_value=Mock(open=put)), \
                patch('sync.time.time', return_value=1796400000) as clock:
            with self.assertRaises(HTTPError) as limited:
                refresh(config, None)
            self.assertEqual(http_detail(limited.exception), 'HTTP 429 daily_upload_bytes, retry in 3600 s')
            limited.exception.close()
            clock.return_value += 300
            refresh(config, None)
            self.assertEqual(requests, ['/snapshot'])
            with self.assertRaisesRegex(ValueError, 'uploads resume at'):
                refresh(config, None, manual=True)
            clock.return_value += 3661
            refresh(config, None)
        self.assertEqual(requests, ['/snapshot', '/snapshot'])

    def test_live_429_logs_the_cloud_code_and_waits_for_retry_after(self):
        opener = Recorder()
        uploader = self.uploader(opener)
        def limited(req, **_options):
            raise quota_error(req.full_url)
        uploader.open = limited
        with patch('live.time.monotonic', return_value=100) as clock, \
                patch('live.time.time', side_effect=lambda: 1796400000 + clock.return_value):
            with self.assertRaises(HTTPError) as rejected:
                uploader.send(synthetic_live(1), b'{}', 'same')
            self.assertEqual(http_detail(rejected.exception), 'HTTP 429 daily_upload_bytes, retry in 3600 s')
            rejected.exception.close()
            uploader.open = opener
            clock.return_value = 3600
            self.assertFalse(uploader.send(synthetic_live(2), b'{}', 'same'))
            clock.return_value = 3761
            self.assertTrue(uploader.send(synthetic_live(3), b'{}', 'same'))
        self.assertTrue((self.root / 'cloud-pause').exists())

    def test_urgent_checkpoint_backs_off_on_unhinted_throttle_across_uploaders(self):
        attempts = []

        def put(req, **_options):
            attempts.append(req.selector)
            if len(attempts) <= 2:
                headers = {} if len(attempts) == 1 else {'Retry-After': 'invalid'}
                raise HTTPError(req.full_url, 429, 'synthetic', headers, io.BytesIO(b'{}'))
            return nullcontext(Mock(status=204, headers={}))

        def checkpoint():
            uploader = self.uploader(put)
            uploader.force_checkpoint = True
            return uploader.send(synthetic_live(1), b'{}', None)

        with patch('live.time.time', return_value=1796400000) as clock, patch('sync.random.uniform', return_value=1):
            for delay in (2, 4):
                with self.assertRaises(HTTPError) as rejected:
                    checkpoint()
                rejected.exception.close()
                clock.return_value += delay - 0.5
                self.assertFalse(checkpoint())
                clock.return_value += 0.5
            self.assertTrue(checkpoint())
        self.assertEqual(attempts, ['/live'] * 3)

    def test_urgent_throttle_still_waits_when_pause_storage_is_unavailable(self):
        uploader = self.uploader(Mock(side_effect=HTTPError(
            'https://fixture.invalid/live', 429, 'synthetic', {}, io.BytesIO(b'{}'))))
        uploader.force_checkpoint = True
        uploader.pause = None
        with patch('live.time.monotonic', return_value=100) as clock:
            with self.assertRaises(HTTPError) as rejected:
                uploader.send(synthetic_live(1), b'{}', None)
            rejected.exception.close()
            clock.return_value = 100.5
            self.assertFalse(uploader.send(synthetic_live(1), b'{}', None))
            uploader.open.assert_called_once()

    def test_snapshots_are_gzipped_once_cloud_advertises_it(self):
        config = Config(game=self.root, state_dir=self.root / 'state', origin=DEFAULT_CLOUD_ORIGIN, write_token=TOKEN,
                        cloud=True)
        doc = {'characters': [{'id': 'fixture', 'level': 1}], 'markets': {}, 'notes': ['synthetic text'] * 500}
        opener = Recorder()
        with patch('sync.snapshot', side_effect=lambda *_args: doc), patch('sync.questdb.build', return_value=None), \
                patch.object(urllib.request, 'build_opener', return_value=Mock(open=opener)):
            refresh(config, None)
            doc['characters'][0]['level'] = 2
            refresh(config, None)
        (_, first, plain), (_, second, packed) = opener.requests
        self.assertNotIn('Content-encoding', plain)
        self.assertEqual(packed['Content-encoding'], 'gzip')
        self.assertEqual(json.loads(gzip.decompress(second))['characters'][0]['level'], 2)
        self.assertLess(len(second), len(first) / 10)

    def test_http_detail_never_echoes_free_text(self):
        error = HTTPError('https://cloud.invalid/live', 429, 'untrusted-reason', {'Retry-After': '9'},
                          io.BytesIO(b'{"error": "Not a code <b>", "error_description": "untrusted-detail"}'))
        self.assertEqual(http_detail(error), 'HTTP 429, retry in 9 s')
        error.close()


if __name__ == '__main__':
    unittest.main()
