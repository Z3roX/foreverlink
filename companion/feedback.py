"""Move self-hosted feedback from the owner's Worker into local state."""
import json
import os
import urllib.request

from state_files import NoRedirect

FIELDS = ('kind', 'tool', 'view', 'message', 'timestamp', 'serverVersion', 'accountHash')


def pull_feedback(config):
    if not config.origin or config.cloud or not config.write_token:
        return
    endpoint = config.origin + '/feedback/pending'
    headers = {'Authorization': 'Bearer ' + config.write_token, 'Content-Type': 'application/json'}
    opener = urllib.request.build_opener(NoRedirect)
    with opener.open(urllib.request.Request(endpoint, headers=headers), timeout=5) as response:
        rows = json.loads(response.read(65536))
    if not isinstance(rows, list) or len(rows) > 20:
        raise ValueError('Invalid feedback batch')
    if not rows:
        return

    def line(row):
        return json.dumps({field: row[field] for field in FIELDS}, ensure_ascii=False, separators=(',', ':'))

    ids = [row['id'] for row in rows]
    if any(type(identifier) is not int or identifier < 1 for identifier in ids):
        raise ValueError('Invalid feedback receipt')
    pending = {line(row) for row in rows}
    path = config.state_dir / 'feedback.jsonl'
    fd = os.open(path, os.O_CREAT | os.O_APPEND | os.O_RDWR, 0o600)
    with os.fdopen(fd, 'a+', encoding='utf-8', errors='backslashreplace', newline='\n') as output:
        output.seek(0)
        for existing in output:
            if existing.endswith('\n'):
                pending.discard(existing.rstrip('\n'))
        for row in rows:
            record = line(row)
            if record in pending:
                output.write(record + '\n')
                pending.remove(record)
        output.flush()
        os.fsync(output.fileno())
    request = urllib.request.Request(endpoint, data=json.dumps(ids).encode(), headers=headers, method='DELETE')
    with opener.open(request, timeout=5) as response:
        if response.status != 204:
            raise ValueError('Invalid feedback acknowledgement')
