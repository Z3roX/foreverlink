"""Outbound live capture requests. The capture loop owns the game state."""
import json
from queue import Empty, SimpleQueue
import random
import threading
import time
from urllib.error import HTTPError

try:
    import websocket
except ImportError:
    websocket = None

SOCKET_LIMIT = (1 << 20) - 1
PING_INTERVAL = 15
PONG_TIMEOUT = 8

from sync import jitter_deadline, note_pause, paused_for, store_pause


class LiveSocket:
    def __init__(self, origin, get_token, pause, renew=None):
        self.url = 'wss://' + origin.removeprefix('https://') + '/live/socket'
        self.get_token, self.pause, self.renew = get_token, pause, renew
        self.connected = False
        self.terminated = False
        self.running = threading.Event()
        self.wake = threading.Event()
        self.capture_wake = threading.Event()
        self.requests, self.responses, self.acks = SimpleQueue(), SimpleQueue(), SimpleQueue()
        self.thread = None

    def set_running(self, active):
        if active == self.running.is_set() or websocket is None:
            return
        if active:
            self.running.set()
            if self.thread is None:
                self.thread = threading.Thread(target=self.loop, daemon=True)
                self.thread.start()
        else:
            self.running.clear()
            self.connected = False
        self.wake.set()

    def stop(self):
        self.terminated = True
        self.set_running(False)
        self.wake.set()

    def loop(self):
        failures = 0
        while not self.terminated:
            self.wake.clear()
            if self.terminated:
                break
            if not self.running.is_set():
                failures = 0
                self.wake.wait()
                continue
            wait = paused_for(self.pause)
            if wait:
                self.wake.wait(wait)
                continue
            began = time.monotonic()
            sock = None
            oversized = False
            try:
                token = self.get_token()
                headers = {'Authorization': 'Bearer ' + token}
                if self.renew:
                    headers['X-ForeverLink-Key-Renewal'] = '1'
                sock = websocket.create_connection(self.url, timeout=3, redirect_limit=0,
                                                   suppress_origin=True, header=headers)
                if sock.getstatus() != 101:
                    raise OSError('Unexpected WebSocket handshake status')
                if self.renew:
                    self.renew(token, sock.getheaders().get('x-foreverlink-upload-token'))
                self.connected = self.running.is_set()
                oversized = self.session(sock)
            except websocket.WebSocketBadStatusException as error:
                retry = HTTPError(self.url, error.status_code, '', error.resp_headers or {}, None)
                # The WebSocket library exposes lowercase header names.
                retry.headers = {key.title(): value for key, value in retry.headers.items()}
                note_pause(self.pause, retry)
                retry.close()
            except (OSError, websocket.WebSocketException, ValueError):
                pass
            finally:
                self.connected = False
                if sock is not None:
                    sock.shutdown()
            failures = 1 if time.monotonic() - began > 60 else min(failures + 1, 9)
            self.wake.clear()
            if self.running.is_set():
                self.wake.wait((PING_INTERVAL if oversized else 0) +
                               random.uniform(0.5, 1) * min(600, 2 ** failures))

    def session(self, sock):
        # Keep reads independent of writes. A reply can be ready while recv_data is blocked.
        sock.settimeout(PING_INTERVAL + PONG_TIMEOUT)
        incoming = SimpleQueue()
        reader = threading.Thread(target=self._receive, args=(sock, incoming), daemon=True)
        reader.start()
        try:
            return self._exchange(sock, incoming)
        finally:
            sock.abort()  # Interrupt the blocking read before the connection can be replaced.
            reader.join()

    def _receive(self, sock, incoming):
        try:
            while True:
                frame = sock.recv_data(control_frame=True)
                if frame[0] == websocket.ABNF.OPCODE_CLOSE:
                    return
                incoming.put(frame)
                self.wake.set()
        except (OSError, websocket.WebSocketException, ValueError):
            pass
        finally:
            incoming.put(None)
            self.wake.set()

    def _exchange(self, sock, incoming):
        pending = {}
        ping_at = time.monotonic() + PING_INTERVAL
        alive_until = ping_at + PONG_TIMEOUT
        while True:
            self.wake.clear()
            if not self.running.is_set() or paused_for(self.pause):
                return
            while not self.responses.empty():
                capture_id, doc, receipt = self.responses.get_nowait()
                if capture_id in pending:
                    pending[capture_id] = receipt
                    payload = json.dumps({'type': 'live', 'id': capture_id, 'doc': doc},
                                         ensure_ascii=False, separators=(',', ':'))
                    if len(payload.encode('utf-8')) > SOCKET_LIMIT:
                        # HTTP fallback can carry an unusually large capture. Leave the outbox intact.
                        return True
                    sock.send(payload)
            now = time.monotonic()
            if now >= alive_until:
                return
            if now >= ping_at:
                sock.send('ping')
                ping_at = now + PING_INTERVAL
            try:
                frame = incoming.get_nowait()
            except Empty:
                self.wake.wait(max(0, min(ping_at, alive_until) - time.monotonic()))
                continue
            if frame is None:
                return
            opcode, payload = frame
            alive_until = time.monotonic() + PING_INTERVAL + PONG_TIMEOUT
            if opcode != websocket.ABNF.OPCODE_TEXT or len(payload) > 512:
                continue
            if payload == b'pong' or payload == 'pong':
                continue
            msg = json.loads(payload)
            if not isinstance(msg, dict) or not isinstance(msg.get('id'), str):
                continue
            capture_id = msg['id']
            if msg.get('type') == 'pull':
                pending = {capture_id: None}
                self.requests.put(capture_id)
                self.capture_wake.set()
            elif msg.get('type') == 'ack' and capture_id in pending:
                receipt = pending.pop(capture_id)
                if msg.get('ok') is True and receipt is not None:
                    self.acks.put((receipt, msg.get('checkpoint') is True,
                                   msg['excluded'] if type(msg.get('excluded')) is int else 0))
                if msg.get('status') in (429, 503) and type(msg.get('retry')) is int:
                    store_pause(self.pause, jitter_deadline(msg['retry']))
                    return
                if type(msg.get('status')) is int and 500 <= msg['status'] < 600:
                    store_pause(self.pause)
                    return

    def respond(self, capture_id, doc, receipt):
        self.responses.put((capture_id, doc, receipt))
        self.wake.set()

    def wait_for_capture(self, interval):
        self.capture_wake.wait(interval)
        self.capture_wake.clear()

    def requested(self):
        capture_id = None
        while True:
            try:
                capture_id = self.requests.get_nowait()
            except Empty:
                return capture_id
