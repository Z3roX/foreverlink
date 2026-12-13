"""Run snapshot refreshes and the live follower together."""
import argparse
from contextlib import ExitStack, redirect_stderr
import faulthandler
import io
import multiprocessing
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import threading
import time

from forever_config import DEFAULT_CONFIG, REPO_ROOT, discover, first_player, load_config
from feedback import pull_feedback
import live
import processes
from state_files import file_lock
from sync import UPLOAD_ERRORS, http_detail, refresh, upload_status


class Stamped:
    """Prefixes each stderr line with local time, so background logs show when a failure happened."""

    def __init__(self, stream):
        self.stream, self.fresh = stream, True

    def write(self, text):
        out = []
        for part in text.splitlines(keepends=True):
            if self.fresh:
                out.append(time.strftime('%Y-%m-%d %H:%M:%S '))
            out.append(part)
            self.fresh = part.endswith('\n')
        self.stream.write(''.join(out))
        return len(text)

    def flush(self):
        self.stream.flush()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, default=DEFAULT_CONFIG)
    parser.add_argument('--local', action='store_true', help='Skip all uploads, even with a Cloudflare configuration')
    parser.add_argument('--once', action='store_true', help='Capture one saved snapshot and one log batch')
    parser.add_argument('--autostart-log', type=Path, help=argparse.SUPPRESS)
    cloud = parser.add_mutually_exclusive_group()
    cloud.add_argument('--register-cloud', action='store_const', const='register', dest='cloud_action',
                       help='Set up ForeverLink Cloud and display a pairing code')
    cloud.add_argument('--pair', action='store_const', const='pair', dest='cloud_action',
                       help='Display a fresh ForeverLink Cloud pairing code and the active connection count')
    cloud.add_argument('--pair-page', action='store_const', const='page', dest='cloud_action',
                       help='Open ForeverLink Pairing, a page on this computer that shows a pairing code')
    cloud.add_argument('--link-browser', action='store_const', const='link', dest='cloud_action',
                       help='Link your default browser, so AI apps connect there with one Allow and no code')
    cloud.add_argument('--pairing-shortcut', action='store_const', const='shortcut', dest='cloud_action',
                       help=argparse.SUPPRESS)
    parser.add_argument('--open-only', action='store_true', help=argparse.SUPPRESS)
    cloud.add_argument('--rotate-cloud-token', action='store_const', const='rotate', dest='cloud_action',
                       help='Replace the ForeverLink Cloud upload token')
    cloud.add_argument('--cloud-account-id', action='store_const', const='account-id', dest='cloud_action',
                       help='Read the ForeverLink Cloud account ID from the private local settings')
    cloud.add_argument('--recover-cloud-account', action='store_const', const='recover', dest='cloud_action',
                       help='Recover the existing Cloud account during an owner-enabled recovery window')
    cloud.add_argument('--delete-cloud-account', action='store_const', const='delete', dest='cloud_action',
                       help='Erase your hosted account and unlink this companion')
    args = parser.parse_args()
    os.umask(0o077)
    if args.cloud_action == 'link':
        import webbrowser
        from cloud_client import link_browser
        from sync import UPLOAD_ERRORS, upload_status

        try:
            url = link_browser(args.config)
        except (*UPLOAD_ERRORS, OSError, ValueError, TypeError) as error:
            print(f'Could not link the browser ({error if type(error) is ValueError else upload_status(error)}).', file=sys.stderr)
            return 1
        # The URL is a one-time secret, so it goes to the browser and never to the terminal.
        if not webbrowser.open(url):
            print('Could not open a browser. To connect an AI app, start in the app or get a code from ForeverLink Pairing.', file=sys.stderr)
            return 1
        print('ForeverLink opened in your browser to link it. Then, in ChatGPT, Claude or another AI app, choose Connect and Allow read access.')
        return 0
    if args.cloud_action in ('page', 'shortcut'):
        import pair_page

        if args.cloud_action == 'page':
            # Setup waits for the companion it just started and never serves the page itself.
            if args.open_only:
                return pair_page.open_page(args.config, wait=20, serve=False)
            return pair_page.open_page(args.config, wait=3)
        try:
            made = pair_page.create_shortcut(args.config, executable=sys.executable if getattr(sys, "frozen", False) else None)
        except (OSError, subprocess.SubprocessError) as error:
            print(f'Could not create the ForeverLink Pairing shortcut ({type(error).__name__})', file=sys.stderr)
            return 1
        print(f'ForeverLink Pairing shortcut: {made}' if made else 'No desktop folder for the ForeverLink Pairing shortcut.')
        return 0
    if args.cloud_action:
        from cloud_client import cloud_command

        return cloud_command(args.config, args.cloud_action)
    if not args.autostart_log:
        if not sys.stderr.isatty():
            sys.stderr = Stamped(sys.stderr)
        return run(args)

    # Task Scheduler's Exec action has no environment or stderr settings.
    from launch_agent import autostart_path

    os.environ['PATH'] = autostart_path(sys.executable, sys.platform)
    args.autostart_log.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with args.autostart_log.open('a', encoding='utf-8', buffering=1) as log, redirect_stderr(Stamped(log)):
        return run(args)


def news_loop(state_dir, region, node):
    script = REPO_ROOT / 'server/news-refresh.mjs'
    while True:
        try:
            processes.run([node, str(script), '--state-dir', str(state_dir), '--region', region or 'US'],
                          check=True, timeout=150, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError) as error:
            print(f'Official news refresh failed ({type(error).__name__})', file=sys.stderr)
        time.sleep(1800)


def register_stack_dump(stack):
    if os.name != 'posix' or not hasattr(signal, 'SIGUSR1'):
        return
    from launch_agent import log_file

    path = log_file(sys.platform, Path.home()).with_name('companion-stacks.log')
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        log = stack.enter_context(path.open('a', encoding='utf-8'))
        faulthandler.register(signal.SIGUSR1, file=log, all_threads=True)
    except (OSError, RuntimeError) as error:
        print(f'Could not register companion stack dumps ({type(error).__name__})', file=sys.stderr)
    else:
        stack.callback(faulthandler.unregister, signal.SIGUSR1)


def snapshot_worker(config, player, attempts, result):
    with result, redirect_stderr(io.StringIO()) as log:
        failure = None
        try:
            refresh(config, player, attempts=attempts)
        except (*UPLOAD_ERRORS, OSError, ValueError, subprocess.SubprocessError) as error:
            failure = http_detail(error)
        result.send((failure, log.getvalue()))


def refresh_snapshot(config, player, *, attempts=1):
    started = time.monotonic()
    context = multiprocessing.get_context('spawn')
    receiver, sender = context.Pipe(duplex=False)
    worker = context.Process(target=snapshot_worker, args=(config, player, attempts, sender), daemon=True)
    try:
        with receiver, sender:
            worker.start()
            sender.close()
            try:
                failure, log = receiver.recv()
                if log:
                    sys.stderr.write(log)
            except EOFError:
                failure = 'worker exited without a result'
            finally:
                worker.join()
            if worker.exitcode:
                failure = f'worker exit status {worker.exitcode}'
    except OSError as error:
        failure = upload_status(error)
    finally:
        if worker.pid is None or worker.exitcode is not None:
            worker.close()
        elapsed = time.monotonic() - started
        if elapsed > 10:
            sys.stderr.write(f'Snapshot refresh took {elapsed:.1f}s\n')
    if failure is not None:
        sys.stderr.write(f'Snapshot refresh failed ({failure})\n')
    sys.stderr.flush()
    return failure is None


def run(args):
    try:
        config = load_config(args.config, local=args.local)
    except (OSError, ValueError, TypeError) as error:
        message = str(error) if type(error) is ValueError else type(error).__name__
        print(f'Companion setup failed ({message})', file=sys.stderr)
        return 1
    with file_lock(config.state_dir / 'companion.lock', wait=False) as acquired, ExitStack() as stack:
        if not acquired:
            print('Companion is already running for this state directory.', file=sys.stderr)
            return 0
        register_stack_dump(stack)
        if config.cloud and not args.once:
            from pair_page import serve_in_background

            serve_in_background(args.config)
        def wait_for_player():
            while True:
                try:
                    return first_player(load_config(args.config, local=args.local))
                except (*UPLOAD_ERRORS, OSError, ValueError, subprocess.SubprocessError) as error:
                    print(str(error) if type(error) is ValueError else type(error).__name__, file=sys.stderr)
                    if args.once:
                        return None, None
                    time.sleep(10)

        config, player = wait_for_player()
        if config is None:
            return 1

        def account_changed():
            nonlocal settings_revision
            try:
                revision = config.config_path.stat().st_mtime_ns
                if revision != settings_revision:
                    updated = load_config(config.config_path)
                    settings_revision = revision
                    return (not updated.account_pending and updated.write_token and
                            (updated.game, updated.account, updated.origin) != (config.game, config.account, config.origin))
            except (OSError, ValueError):
                pass  # The settings may be replaced while polling.
            return False

        def snapshot_loop(current, stop):
            from helper_mark import mark_helper

            while not stop.is_set():
                if refresh_snapshot(config, current) and config.cloud:
                    try:
                        mark_helper(config.game)
                    except OSError as error:
                        print(f'Could not update the addon marker ({type(error).__name__})', file=sys.stderr)
                sync_feedback()
                stop.wait(300)

        def sync_feedback():
            try:
                pull_feedback(config)
            except (*UPLOAD_ERRORS, OSError, ValueError, KeyError, TypeError):
                pass  # The Worker holds unacknowledged reports for the next pull.

        if args.once:
            if not refresh_snapshot(config, player, attempts=3):
                return 1
            sync_feedback()
        else:
            if config.official_news and not config.origin:
                node = config.news_node or os.environ.get('FOREVER_NEWS_NODE') or shutil.which('node')
                if not node and sys.platform == 'win32':
                    candidate = Path(os.environ.get('ProgramFiles', 'C:/Program Files')) / 'nodejs/node.exe'
                    node = str(candidate) if candidate.is_file() else None
                if node:
                    threading.Thread(target=news_loop, args=(config.state_dir, config.region or player.region, node),
                                     daemon=True).start()
        try:
            while True:
                cloud = {'cloud_interval': config.cloud_live_interval, 'config_path': config.config_path} if config.cloud else {}
                settings_revision = None
                stop = threading.Event()
                worker = None
                if not args.once:
                    worker = threading.Thread(target=snapshot_loop, args=(player, stop), daemon=True)
                    worker.start()
                try:
                    if args.once:
                        live.run(config.game, config.origin, config.state_dir / 'live-state.json', once=True,
                                 player=player, token=config.write_token, region=config.region, **cloud)
                        break
                    player = live.run(config.game, config.origin, config.state_dir / 'live-state.json',
                                      player=player, token=config.write_token, region=config.region,
                                      select_player=lambda: discover(config),
                                      stop_capture=account_changed if config.cloud else None, **cloud)
                finally:
                    stop.set()
                    if worker:
                        worker.join()
                if player is None:
                    if not config.cloud:
                        break
                    config, player = wait_for_player()
        except (*UPLOAD_ERRORS, OSError, ValueError, subprocess.SubprocessError) as error:
            print(f'Live capture failed ({upload_status(error)})', file=sys.stderr)
            return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
