"""Write a current snapshot and catalog, optionally sending updated documents to a Worker."""
import argparse
from datetime import datetime
from email.utils import parsedate_to_datetime
import gzip
import hashlib
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import random
import subprocess
import sys
import time
import urllib.error
import urllib.request

from forever_config import DEFAULT_CONFIG, discover, load_config
from snapshot import snapshot
from state_files import NoRedirect, file_lock, read_json, write_json
import questdb

SERVICE = 'Forever MCP snapshot upload'
SNAPSHOT_LOCK_TIMEOUT = 120


UPLOAD_ERRORS = (urllib.error.URLError, TimeoutError, ConnectionError, HTTPException)


def upload_status(error):
    if isinstance(error, urllib.error.HTTPError):
        return f'HTTP {error.code}'
    if isinstance(error, subprocess.TimeoutExpired):
        cmd = error.cmd if isinstance(error.cmd, (list, tuple)) else [error.cmd]
        script = Path(str(cmd[1] if len(cmd) > 1 else cmd[0])).name
        return f'TimeoutExpired: {script} after {error.timeout:g}s'
    return type(error).__name__


def retry_after(error):
    value = error.headers.get('Retry-After', '') if error.headers is not None else ''
    try:
        return max(0, int(value)) if value.isascii() and value.isdigit() else max(
            0, int(parsedate_to_datetime(value).timestamp() - time.time() + 1))
    except (ValueError, TypeError, OverflowError):
        return None


def http_detail(error):
    """Like upload_status, plus Cloud's error code and Retry-After: 'HTTP 429 daily_upload_bytes, retry in 3600 s'."""
    if not isinstance(error, urllib.error.HTTPError):
        return upload_status(error)
    code = getattr(error, 'cloud_code', None)
    if code is None:
        code = ''
        try:
            data = json.loads(error.read(4096))
            # Only a short code from a fixed alphabet is logged, never the server's free text.
            if isinstance(data, dict) and isinstance(data.get('error'), str) and re.fullmatch(r'[a-z_]{1,40}', data['error']):
                code = data['error']
        except (OSError, ValueError, AttributeError, TypeError, HTTPException):
            pass
        error.cloud_code = code
    wait = retry_after(error)
    return f'HTTP {error.code}' + (f' {code}' if code else '') + (f', retry in {wait} s' if error.code in (429, 503) and wait is not None else '')


def jitter_deadline(seconds):
    wait = max(0, min(seconds, 7 * 86400))
    return wait + random.uniform(0.1, max(0.2, min(60, wait / 10)))


def note_pause(path, error):
    if not isinstance(error, urllib.error.HTTPError):
        return 0
    deadline = retry_after(error) if error.code in (429, 503) else None
    if deadline is not None:
        delay = jitter_deadline(deadline)
        store_pause(path, delay)
        return delay
    if path is not None and (error.code == 429 or 500 <= error.code < 600):
        return store_pause(path)
    return 0


def store_pause(path, delay=None):
    """Share cooldown and exponential retry state across companion workers and restarts."""
    if path is None:
        return delay or 2
    try:
        with file_lock(path.with_name(path.name + '.lock')):
            try:
                stored = json.loads(path.read_text())
            except (OSError, ValueError):
                stored = {}
            if not isinstance(stored, dict):
                stored = {'until': stored} if type(stored) is int else {}
            now = time.time()
            previous = stored.get('failures', 0) if now - stored.get('until', 0) < 900 else 0
            failures = 0 if delay is not None else min(8, previous + 1)
            delay = delay if delay is not None else random.uniform(0.75, 1) * min(300, 2 ** failures)
            until = max(stored.get('until', 0), now + delay)
            temporary = path.with_name(path.name + '.tmp')
            temporary.write_text(json.dumps({'until': until, 'failures': failures}))
            temporary.replace(path)
        if until > now:
            print(resume_message(until), file=sys.stderr, flush=True)
        return until - now
    except (OSError, TypeError, ValueError, OverflowError):
        return delay or 2


def resume_message(until):
    local = datetime.fromtimestamp(until).astimezone().strftime('%Y-%m-%d %H:%M:%S %Z')
    return f'ForeverLink Cloud uploads resume at {local}. 云同步将于 {local} 恢复。'


def paused_for(path):
    try:
        value = json.loads(path.read_text()) if path else 0
        return max(0, (value.get('until', 0) if isinstance(value, dict) else value) - time.time())
    except (OSError, ValueError, TypeError):
        return 0


def send_upload(open_request, request, timeout, *, attempts=1, on_success=None, pause=None):
    for attempt in range(attempts):
        try:
            with open_request(request, timeout=timeout) as response:
                if response.status != 204:
                    raise ValueError(f'Unexpected upload status HTTP {response.status}')
                if on_success:
                    on_success(response.headers)
            return
        except UPLOAD_ERRORS as error:
            deadline = note_pause(pause, error)
            has_retry_after = isinstance(error, urllib.error.HTTPError) and error.code in (429, 503) and retry_after(error) is not None
            if attempt + 1 == attempts or has_retry_after or (isinstance(error, urllib.error.HTTPError) and not 500 <= error.code < 600):
                raise
            if isinstance(error, urllib.error.HTTPError):
                error.close()
            delay = deadline or min(300, 2 ** attempt) * (random.uniform(0.75, 1) if pause else 1)
            print(f'{request.selector} upload failed ({upload_status(error)}). Retrying in {delay:.1f}s.',
                  file=sys.stderr, flush=True)
            time.sleep(delay)


def publish(origin, state, get_token, opener, path='/snapshot', build=snapshot, *, attempts=1, gzip_marker=None,
            pause=None, renew=None, force=False):
    if not re.fullmatch(r'https://[a-z0-9.-]+', origin):
        raise ValueError('Use the canonical HTTPS origin without a trailing slash')
    with file_lock(state.with_name(state.name + '.lock')):
        return publish_locked(origin, state, get_token, opener, path, build, attempts, gzip_marker, pause, renew, force)


def publish_locked(origin, state, get_token, opener, path, build, attempts, gzip_marker=None, pause=None, renew=None,
                   force=False):
    started = time.time_ns() // 1_000_000
    doc = build()
    digest = hashlib.sha256(json.dumps([origin, path, doc], sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    if not force and state.exists() and state.read_text() == digest:
        return False
    token = get_token()
    if not token or len(token) < 32:
        raise ValueError('Upload token missing or invalid')
    payload = json.dumps({**doc, 'generation': started}, sort_keys=True, separators=(',', ':')).encode()
    headers = {
        **({'X-ForeverLink-Key-Renewal': '1'} if renew else {}),
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json',
        'User-Agent': 'ForeverLink/1.0',
    }
    # Cloud counts uploaded bytes against a daily quota; it advertises gzip support on each accepted upload.
    compressed = gzip_marker is not None and gzip_marker.exists()
    if compressed:
        payload = gzip.compress(payload, 6)
        headers['Content-Encoding'] = 'gzip'

    def accepted(response_headers):
        if renew:
            renew(token, response_headers.get('X-ForeverLink-Upload-Token'))
        if gzip_marker and response_headers.get('X-ForeverLink-Accept-Encoding') == 'gzip' and not compressed:
            try:
                gzip_marker.touch()
            except OSError:
                pass  # plain JSON still works

    request = urllib.request.Request(origin + path, payload, headers, method='PUT')
    try:
        send_upload(opener.open, request, timeout=30, attempts=attempts,
                    on_success=accepted if gzip_marker or renew else None, pause=pause)
    except urllib.error.HTTPError as error:
        if compressed and error.code in (400, 415):
            gzip_marker.unlink(missing_ok=True)  # a Cloud without gzip support: send plain JSON next time
        raise
    temporary = state.with_name(state.name + '.tmp')
    temporary.write_text(digest)
    temporary.replace(state)
    return True


def cloud_target(origin, token):
    parts = token.split('.')
    stable = parts[1] if len(parts) in (5, 6) and parts[0] == 'u' else token
    return hashlib.sha256((origin + '\0' + stable).encode()).hexdigest()[:12]


def cloud_credential(config):
    from cloud_client import cloud_token_reader, store_renewed_token

    path = config.config_path
    return (lambda: cloud_token_reader(path, config.write_token),
            (lambda old, new: store_renewed_token(path, old, new)) if path else None)


def cloud_files(state_dir, account):
    """Per-account Cloud state shared by the snapshot and live uploads."""
    return {'gzip_marker': state_dir / f'cloud-gzip.{account}', 'pause': state_dir / f'cloud-pause.{account}'}


def upload_token(origin, configured=None):
    if configured:
        return configured
    if sys.platform == 'darwin':
        return subprocess.check_output([
            '/usr/bin/security', 'find-generic-password', '-s', SERVICE, '-a', origin, '-w',
        ], stderr=subprocess.DEVNULL, text=True).rstrip('\n')
    raise ValueError('Set write_token in the private Forever configuration.')


def refresh(config, player, *, attempts=1, manual=False, force_snapshot=False, renew_token=None):
    if config.cloud and not config.write_token:
        raise ValueError('Finish ForeverLink Cloud registration in the pairing guide.')
    target = config.state_dir
    def waiting():
        print("Waiting for the companion's snapshot refresh…", file=sys.stderr, flush=True)

    # Connect already holds the settings lock. A background refresh can need it to save a rotated bearer.
    with file_lock(target / 'snapshot.lock', wait=renew_token is None, timeout=SNAPSHOT_LOCK_TIMEOUT if manual else None,
                   on_wait=waiting if manual else None) as acquired:
        if not acquired:
            if renew_token:
                raise ValueError('The companion is already refreshing its snapshot. Try again shortly.')
            raise ValueError(f'Timed out after {SNAPSHOT_LOCK_TIMEOUT:g}s waiting for snapshot.lock. Try again shortly.')
        doc = snapshot(config, player)
        catalog = None
        # Connect only needs an acknowledged snapshot. The active companion owns the local state and catalog.
        if not force_snapshot:
            catalog = questdb.build(addons=config.game / 'Interface/AddOns')
            if questdb.cbor2 is None:
                previous_catalog = read_json(target / 'catalog.json')
                if previous_catalog and previous_catalog.get('quests'):
                    # A refresh without CBOR can update independent catalogs without erasing quest data.
                    catalog = {**{k: v for k, v in previous_catalog.items() if k != 'gear'}, **{k: v for k, v in (catalog or {}).items() if k == 'names'}}
            for filename, data in [('latest.json', doc), ('catalog.json', catalog)]:
                path = target / filename
                if data is None:
                    path.unlink(missing_ok=True)
                elif read_json(path) != json.loads(json.dumps(data)):
                    write_json(path, data)
        if config.origin:
            token, renew = cloud_credential(config) if config.cloud else (lambda: upload_token(config.origin, config.write_token), None)
            opener = urllib.request.build_opener(NoRedirect)
            destination = config.origin + ('\0' + config.write_token if config.cloud else '')
            account = cloud_target(config.origin, config.write_token) if config.cloud else hashlib.sha256(destination.encode()).hexdigest()[:12]
            receipt = target / ('last-upload.' + account)
            cloud = cloud_files(target, account) if config.cloud else {}
            wait = paused_for(cloud.get('pause'))
            if wait:
                if manual:
                    raise ValueError(resume_message(time.time() + wait))
                return
            publish(config.origin, receipt, token, opener, build=lambda: doc, attempts=attempts,
                    renew=renew_token or renew, force=force_snapshot, **cloud)
            if catalog:
                publish(config.origin, receipt.with_name(receipt.name + '.questdb'), token, opener,
                        '/questdb', lambda: catalog, attempts=attempts, renew=renew, **cloud)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('origin', nargs='?', help='Legacy override for the HTTPS Worker origin')
    parser.add_argument('--config', type=Path, default=DEFAULT_CONFIG)
    parser.add_argument('--local', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    try:
        config = load_config(args.config, local=args.local, origin=args.origin, legacy=bool(args.origin))
        refresh(config, discover(config), manual=True)
        print('Saved snapshot ready' if not config.origin else 'Saved snapshot synchronized')
    except (*UPLOAD_ERRORS, ValueError, OSError, subprocess.SubprocessError) as error:
        message = str(error) if isinstance(error, ValueError) and not isinstance(error, json.JSONDecodeError) else http_detail(error)
        print(f'Snapshot sync failed ({message})', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
