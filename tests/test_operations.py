"""Regression checks for hosted sync operations."""
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from urllib.error import HTTPError

from sync import note_pause, paused_for


class OperationsTests(unittest.TestCase):
    def test_group_expiry_covers_cached_retries_and_reopened_outbox(self):
        from history_outbox import HistoryOutbox

        start = 1796400000
        state = {'currentCharacter': 'fixture'}
        def row(key, offset):
            return {'key': key, 'eventTime': start + offset, 'raid': {'players': [{'name': key}]}}

        with tempfile.TemporaryDirectory() as directory, patch('time.time', return_value=start) as clock:
            path = Path(directory) / 'history.sqlite3'
            queue = HistoryOutbox(path, 'fixture')
            try:
                queue.capture({}, {'first': row('first', 0)})
                _, cursor = queue.attach(state)
                queue.capture({}, {'second': row('second', 10)})
                clock.return_value += 14 * 86400
                self.assertIn('raid', queue.attach(state)[0]['combat']['encounters'][0])
                clock.return_value += 1
                batch = queue.attach(state)[0]['combat']['encounters']
                self.assertNotIn('raid', batch[0])
                self.assertNotIn('"raid":', queue.db.execute('SELECT body FROM events WHERE seq = ?', (cursor,)).fetchone()[0])
                queue.acknowledge(cursor)
                self.assertEqual(queue.attach(state)[0]['combat']['encounters'][0]['raid']['players'][0]['name'], 'second')
            finally:
                queue.close()
            clock.return_value += 10
            reopened = HistoryOutbox(path, 'fixture')
            self.addCleanup(reopened.close)
            self.assertNotIn('"raid":', reopened.db.execute('SELECT body FROM events').fetchone()[0])
            self.assertEqual(reopened.attach(state)[0]['combat']['encounters'], [{'key': 'second', 'eventTime': start + 10}])
            reopened.capture({}, {'expired': row('expired', -60)})
            self.assertFalse(any('"raid":' in body for body, in reopened.db.execute('SELECT body FROM events')))

    def test_wowinterface_upload_requires_the_published_complete_release(self):
        project = Path(__file__).resolve().parents[1]
        helper = (project / '.github/workflows/helper.yml').read_text()
        wowi = (project / '.github/workflows/wowi.yml').read_text()
        self.assertRegex(helper, r'upload-wowi:\s+needs: attach-release')
        self.assertIn('uses: ./.github/workflows/wowi.yml', helper)
        self.assertIn('workflow_call:', wowi)
        self.assertNotIn('workflow_run:', wowi)

    def test_excluded_history_including_group_breakdowns_is_logged(self):
        import contextlib
        import io
        from history_outbox import HistoryOutbox

        with tempfile.TemporaryDirectory() as directory:
            queue = HistoryOutbox(Path(directory) / 'outbox.sqlite3', 'fixture')
            self.addCleanup(queue.close)
            queue.capture({}, {'1:9:100': {'key': '1:9:100', 'eventTime': 1, 'raid': {'players': []}}})
            _, cursor = queue.attach({'currentCharacter': 'fixture'})
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                queue.acknowledge(cursor, 1)
            self.assertIn('Cloud history excluded 1 records (activity, encounters or group breakdowns)', err.getvalue())
            self.assertEqual(queue.attach({'currentCharacter': 'fixture'})[1], 0)

    def test_a_rebuilt_encounter_with_its_group_breakdown_replaces_the_queued_copy(self):
        from history_outbox import HistoryOutbox

        state = {'currentCharacter': 'fixture'}
        with tempfile.TemporaryDirectory() as directory, patch('time.time', return_value=1):
            queue = HistoryOutbox(Path(directory) / 'outbox.sqlite3', 'fixture')
            self.addCleanup(queue.close)
            queue.capture({}, {'1:9:100': {'key': '1:9:100', 'eventTime': 1}})
            sent, cursor = queue.attach(state)
            self.assertNotIn('raid', sent['combat']['encounters'][0])
            # Rebuilt while that batch is in flight, then the old batch is acknowledged.
            queue.capture({}, {'1:9:100': {'key': '1:9:100', 'eventTime': 1, 'raid': {'players': [{'name': 'A'}]}}})
            queue.acknowledge(cursor)
            resent, _ = queue.attach(state)
            self.assertEqual(resent['combat']['encounters'][0]['raid']['players'][0]['name'], 'A')
            # A copy without the breakdown never replaces one with it.
            queue.capture({}, {'1:9:100': {'key': '1:9:100', 'eventTime': 1}})
            self.assertIn('raid', queue.attach(state)[0]['combat']['encounters'][0])

    def test_global_retry_after_survives_a_new_uploader(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'pause'
            error = HTTPError('https://fixture.invalid/live', 503, 'synthetic', {'Retry-After': '300'}, None)
            try:
                note_pause(path, error)
                self.assertGreaterEqual(paused_for(path), 299)
            finally:
                error.close()

    def test_http_date_deadline_is_never_retried_in_a_manual_upload(self):
        from contextlib import nullcontext
        from email.utils import formatdate
        import time
        from unittest.mock import Mock
        from urllib.request import Request
        from sync import send_upload

        with tempfile.TemporaryDirectory() as directory:
            pause = Path(directory) / 'pause'
            deadline = formatdate(time.time() + 900, usegmt=True)
            error = HTTPError('https://fixture.invalid/questdb', 503, 'synthetic', {'Retry-After': deadline}, None)
            opener = Mock(side_effect=[error, nullcontext(Mock(status=204))])
            try:
                with self.assertRaises(HTTPError):
                    send_upload(opener, Request(error.url, method='PUT'), 1, attempts=3, pause=pause)
                self.assertEqual(opener.call_count, 1)
                self.assertGreater(paused_for(pause), 899)
            finally:
                error.close()

    def test_socket_protocol_delivers_the_requested_document_and_acknowledges_history(self):
        from concurrent.futures import ThreadPoolExecutor
        from queue import Queue
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        import json
        from live_socket import LiveSocket

        frames = SimpleNamespace(OPCODE_CLOSE=8, OPCODE_TEXT=1)
        session = LiveSocket('https://fixture.invalid', lambda: 'synthetic-token', None)
        session.running.set()
        incoming, sent = Queue(), Queue()
        incoming.put((1, b'{"type":"pull","id":"capture"}'))

        socket = Mock()
        socket.recv_data.side_effect = lambda **_options: incoming.get()
        socket.send.side_effect = sent.put
        socket.abort.side_effect = lambda: incoming.put((8, b''))
        with patch('live_socket.websocket', SimpleNamespace(ABNF=frames, WebSocketException=OSError)), \
                ThreadPoolExecutor() as pool:
            worker = pool.submit(session.session, socket)
            try:
                session.wait_for_capture(1)
                self.assertEqual(session.requested(), 'capture')
                session.respond('capture', {'version': 1}, 42)
                self.assertEqual(json.loads(sent.get(timeout=1)), {'type': 'live', 'id': 'capture', 'doc': {'version': 1}})
                incoming.put((1, b'{"type":"ack","id":"capture","ok":true}'))
                self.assertEqual(session.acks.get(timeout=1), (42, False, 0))
            finally:
                incoming.put((8, b''))
                worker.result(timeout=2)

    def test_history_outbox_keeps_more_than_a_live_window_and_retries_after_restart(self):
        from history_outbox import HistoryOutbox

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'history.sqlite3'
            state = {'currentCharacter': 'fixture'}
            farm = {str(i): {'key': str(i), 'eventTime': i} for i in range(700)}
            queue = HistoryOutbox(path, 'fixture')
            queue.capture(farm, {})
            batch, cursor = queue.attach(state)
            queue.close()
            queue = HistoryOutbox(path, 'fixture')
            self.addCleanup(queue.close)
            self.assertEqual(queue.attach(state), (batch, cursor))
            self.assertEqual(batch['farm']['events'][0]['key'], '0')
            seen = []
            while True:
                packet, cursor = queue.attach(state)
                if not cursor:
                    break
                seen.extend(row['key'] for row in packet['farm']['events'])
                queue.acknowledge(cursor)
            self.assertEqual(seen, [str(i) for i in range(700)])
