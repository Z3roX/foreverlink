import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from feedback import pull_feedback


class FeedbackRelayTests(unittest.TestCase):
    def test_write_and_retry_acknowledgement_with_no_duplicate(self):
        row = {'id': 1, 'timestamp': '2026-12-12T01:01:00Z', 'kind': 'tool_problem',
               'tool': 'character', 'view': 'status', 'message': 'Synthetic report.',
               'serverVersion': '1.0.0', 'accountHash': 'a' * 64}
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            config = SimpleNamespace(origin='https://fixture.invalid', cloud=False,
                                     write_token='synthetic', state_dir=folder)
            calls = []

            def open_request(request, timeout):
                method = request.get_method()
                calls.append(method)
                self.assertEqual(request.full_url, 'https://fixture.invalid/feedback/pending')
                self.assertEqual(request.get_header('Authorization'), 'Bearer synthetic')
                if method == 'GET':
                    return io.BytesIO(json.dumps([row]).encode())
                self.assertEqual(json.loads(request.data), [1])
                self.assertEqual(len((folder / 'feedback.jsonl').read_text().splitlines()), 1)
                if calls.count('DELETE') == 1:
                    raise OSError('synthetic connection failure')
                response = io.BytesIO()
                response.status = 204
                return response

            with patch('feedback.urllib.request.build_opener', return_value=SimpleNamespace(open=open_request)):
                with self.assertRaises(OSError):
                    pull_feedback(config)
                pull_feedback(config)
                config.cloud = True
                pull_feedback(config)
            self.assertEqual(calls, ['GET', 'DELETE', 'GET', 'DELETE'])
            self.assertEqual(json.loads((folder / 'feedback.jsonl').read_text()), {k: v for k, v in row.items() if k != 'id'})
