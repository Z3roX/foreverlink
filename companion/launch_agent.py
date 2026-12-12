"""Print, install or remove per-user companion autostart."""
import argparse
import getpass
import os
from pathlib import Path, PureWindowsPath
import plistlib
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

from forever_config import DEFAULT_CONFIG
import processes

LABEL = 'local.forever-mcp.companion'
WINDOWS_TASK = 'Forever MCP Companion'


def autostart_path(executable, platform):
    if platform == 'win32':
        root = PureWindowsPath(os.environ.get('SystemRoot') or r'C:\Windows')
        directories = [PureWindowsPath(executable).parent, root / 'System32', root]
        separator = ';'
    else:
        directories = [Path(executable).parent, Path('/usr/bin'), Path('/bin'), Path('/usr/sbin'), Path('/sbin')]
        homebrew = Path('/opt/homebrew/bin')
        if platform == 'darwin' and homebrew.is_dir():
            directories.append(homebrew)
        separator = ':'
    return separator.join(dict.fromkeys(map(str, directories)))


def log_file(platform, home):
    if platform == 'darwin':
        directory = home / 'Library/Logs'
    elif platform == 'win32':
        directory = Path(os.environ.get('LOCALAPPDATA') or home / 'AppData/Local')
    else:
        directory = Path(os.environ.get('XDG_STATE_HOME') or '')
        if not directory.is_absolute():
            directory = home / '.local/state'
    return directory / 'forever-mcp/companion.log'


def launchd_plist(args, log):
    return plistlib.dumps({
        'Label': LABEL, 'ProgramArguments': args, 'RunAtLoad': True, 'KeepAlive': True,
        'ThrottleInterval': 30, 'ProcessType': 'Background', 'StandardErrorPath': str(log),
        'EnvironmentVariables': {'PATH': autostart_path(args[0], 'darwin')},
    })


def systemd_unit(args, log):
    def quote(arg):
        return '"' + arg.replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%') + '"'

    command = ' '.join(quote(arg.replace('$', '$$')) for arg in args)
    environment = quote('PATH=' + autostart_path(args[0], 'linux'))
    log = str(log).replace('%', '%%')
    return ('[Unit]\nDescription=ForeverLink companion\n'
            f'[Service]\nType=simple\nEnvironment={environment}\nExecStart={command}\n'
            f'StandardError=append:{log}\nUMask=0077\nRestart=always\nRestartSec=30\n'
            '[Install]\nWantedBy=default.target\n')


def windows_task(args, log, user=None):
    task = ET.Element('Task', {'version': '1.2', 'xmlns': 'http://schemas.microsoft.com/windows/2004/02/mit/task'})
    trigger = ET.SubElement(ET.SubElement(task, 'Triggers'), 'LogonTrigger')
    principal = ET.SubElement(ET.SubElement(task, 'Principals'), 'Principal', {'id': 'Player'})
    if user:
        ET.SubElement(trigger, 'UserId').text = user
        ET.SubElement(principal, 'UserId').text = user
    ET.SubElement(principal, 'LogonType').text = 'InteractiveToken'
    settings = ET.SubElement(task, 'Settings')
    for key, value in {'MultipleInstancesPolicy': 'IgnoreNew', 'ExecutionTimeLimit': 'PT0S',
                       'DisallowStartIfOnBatteries': 'false', 'StopIfGoingOnBatteries': 'false'}.items():
        ET.SubElement(settings, key).text = value
    restart = ET.SubElement(settings, 'RestartOnFailure')
    ET.SubElement(restart, 'Interval').text = 'PT1M'
    ET.SubElement(restart, 'Count').text = '3'
    actions = ET.SubElement(task, 'Actions', {'Context': 'Player'})
    command = ET.SubElement(actions, 'Exec')
    ET.SubElement(command, 'Command').text = args[0]
    ET.SubElement(command, 'Arguments').text = subprocess.list2cmdline([*args[1:], '--autostart-log', str(log)])
    return ET.tostring(task, encoding='unicode')


class InstallError(Exception):
    pass


def scheduler(run, *command, allowed=(0,)):
    name = ' '.join(command[:2]) if command[1] != '--user' else f'{command[0]} {command[2]}'
    try:
        result = run(list(command), capture_output=True, timeout=120)
    except (OSError, subprocess.SubprocessError) as error:
        raise InstallError(f'{name} failed ({type(error).__name__})') from error
    if allowed is not None and result.returncode not in allowed:
        raise InstallError(f'{name} failed with exit status {result.returncode}')
    return result


def replace_job_file(path, contents):
    if contents is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        replacement = Path(tmp) / path.name
        replacement.write_bytes(contents)
        replacement.replace(path)


def restore_job(failure, restore, restored_message):
    try:
        restore()
    except (InstallError, OSError) as error:
        raise InstallError(f'{failure}. Recovery failed ({error}).') from failure
    raise InstallError(f'{failure}. {restored_message}.') from failure


def launchd_loaded(run, target):
    status = scheduler(run, 'launchctl', 'print', target, allowed=None)
    if status.returncode == 0:
        return True
    if status.returncode == 113 or b'could not find service' in status.stderr.lower():
        return False
    raise InstallError(f'launchctl print failed with exit status {status.returncode}')


def unload_launchd(run, target, sleep):
    result = scheduler(run, 'launchctl', 'bootout', target, allowed=None)
    for attempt in range(21):
        if not launchd_loaded(run, target):
            return
        if attempt < 20:
            sleep(0.25)
    raise InstallError(f'launchctl did not unload the companion (bootout status {result.returncode})')


def install_launchd(plist, rendered, domain, *, run=processes.run, sleep=time.sleep):
    previous = plist.read_bytes() if plist.exists() else None
    target = f'{domain}/{LABEL}'
    was_loaded = launchd_loaded(run, target)
    if was_loaded:
        if previous is None:
            raise InstallError('The companion is loaded but its previous plist is missing')
        unload_launchd(run, target, sleep)

    def bootstrap():
        scheduler(run, 'launchctl', 'bootstrap', domain, str(plist))

    try:
        replace_job_file(plist, rendered)
        bootstrap()
    except (InstallError, OSError) as failure:
        def restore():
            replace_job_file(plist, previous)
            if launchd_loaded(run, target):
                unload_launchd(run, target, sleep)
            if was_loaded:
                bootstrap()

        message = 'Previous launchd configuration restored' if previous is not None else 'New plist removed'
        restore_job(failure, restore, message)


def launchd_location():
    return Path.home() / 'Library/LaunchAgents' / (LABEL + '.plist'), f'gui/{os.getuid()}'


def remove_launchd(plist, domain):
    target = f'{domain}/{LABEL}'
    if launchd_loaded(processes.run, target):
        unload_launchd(processes.run, target, time.sleep)
    plist.unlink(missing_ok=True)


def install_systemd(file, unit, rendered, *, run=processes.run):
    previous = file.read_bytes() if file.exists() else None

    def call(*args, allowed=(0,)):
        return scheduler(run, 'systemctl', '--user', *args, allowed=allowed)

    active = call('is-active', unit, allowed=(0, 3, 4)).returncode == 0
    enabled = call('is-enabled', unit, allowed=None).stdout.strip()
    enabling = False
    try:
        replace_job_file(file, rendered.encode('utf-8'))
        call('daemon-reload')
        call('restart', unit)
        enabling = True
        call('enable', unit)
    except (InstallError, OSError) as failure:
        def restore():
            # Run disable while the attempted unit file is still available to systemd.
            try:
                if enabling and enabled != b'enabled':
                    call('disable', unit)
            finally:
                replace_job_file(file, previous)
                call('daemon-reload')
                call('restart' if active else 'stop', unit, allowed=(0,) if active else (0, 5))
                if enabling and enabled == b'enabled-runtime':
                    call('enable', '--runtime', unit)

        message = 'Previous systemd configuration restored' if previous is not None else 'New unit file removed'
        restore_job(failure, restore, message)


def task_xml(raw):
    if raw.startswith((b'\xff\xfe', b'\xfe\xff')):
        xml = raw.decode('utf-16')
    elif b'\x00' in raw[:32]:
        xml = raw.decode('utf-16-le')
    else:
        xml = raw.decode('utf-8-sig')
    # Re-encode the saved task as UTF-16 without copying a conflicting XML declaration.
    xml = xml.strip()
    if xml.startswith('<?xml'):
        xml = xml.partition('?>')[2].lstrip()
    enabled = ET.fromstring(xml).findtext('./{*}Settings/{*}Enabled', default='true') != 'false'
    return xml, enabled


def windows_task_call(task, action, *args, allowed=(0,), run=processes.run):
    return scheduler(run, processes.windows_utility('schtasks'), action, '/TN', task, *args, allowed=allowed)


def wait_windows_task_stopped(task, *, run=processes.run):
    # Scheduler instance counts are numeric on every Windows display language.
    script = (
        "$ErrorActionPreference='Stop'; $scheduler=New-Object -ComObject Schedule.Service; "
        "$scheduler.Connect(); $task=$scheduler.GetFolder([string][char]92).GetTask($env:FLK_TASK_NAME); "
        "for ($i=0; $i -lt 20; $i++) { if ($task.GetInstances(0).Count -eq 0) { exit 0 }; "
        "Start-Sleep -Milliseconds 250 }; exit 1"
    )
    try:
        run([processes.windows_utility(r'WindowsPowerShell\v1.0\powershell'),
             '-NoProfile', '-NonInteractive', '-Command', script], check=True, timeout=10,
            capture_output=True, env={**os.environ, 'FLK_TASK_NAME': task})
    except (OSError, subprocess.SubprocessError) as error:
        raise InstallError('Could not verify that the companion task stopped.') from error


def remove_windows_task(task, *, call=None):
    def command(*args, **options):
        return call(*args, **options) if call else windows_task_call(task, *args, **options)

    query = command('/Query', '/HRESULT', allowed=None)
    status = query.returncode & 0xffffffff
    if status in (2, 0x80070002):
        return
    if status:
        raise InstallError(f'schtasks /Query failed ({status})')
    stopped = command('/End', '/HRESULT', allowed=None)
    status = stopped.returncode & 0xffffffff
    if status not in (0, 0x8004130B):
        raise InstallError(f'schtasks /End failed ({status})')
    wait_windows_task_stopped(task)
    command('/Delete', '/F')


def install_windows_task(task, rendered, *, run=processes.run, already_stopped=False):
    def call(action, *args, allowed=(0,)):
        return windows_task_call(task, action, *args, allowed=allowed, run=run)

    query = call('/Query', '/XML', '/HRESULT', allowed=None)
    if query.returncode == 0:
        try:
            previous, enabled = task_xml(query.stdout)
        except (UnicodeError, ET.ParseError) as error:
            raise InstallError('Could not read the existing scheduled task XML') from error
        if not already_stopped:
            # Without /HRESULT, a stopped task exits 1 with an error in the display language.
            stopped = call('/End', '/HRESULT', allowed=None)
            if (stopped.returncode & 0xffffffff) not in (0, 0x8004130B):
                raise InstallError(f'schtasks /End failed with exit status {stopped.returncode}')
    elif (query.returncode & 0xffffffff) in (2, 0x80070002) or b'cannot find the file specified' in query.stderr.lower():
        previous, enabled = None, False
    else:
        raise InstallError(f'schtasks /Query failed with exit status {query.returncode}')

    with tempfile.TemporaryDirectory() as tmp:
        xml = Path(tmp) / 'task.xml'

        def register(contents):
            xml.write_text(contents, encoding='utf-16')
            call('/Create', '/XML', str(xml), '/F')

        created = False
        try:
            register(rendered)
            created = True
            call('/Run')
        except (InstallError, OSError) as failure:
            def restore():
                if previous is not None:
                    register(previous)
                    if enabled:
                        call('/Run')
                elif created:
                    call('/Delete', '/F')

            message = 'Previous scheduled task restored' if previous is not None else 'New task was not kept'
            restore_job(failure, restore, message)


def helper_program(platform):
    return 'ForeverLink' if platform == 'darwin' else 'ForeverLink.exe'


def companion_command(config, *, local=False):
    config = config.expanduser().resolve()
    if getattr(sys, 'frozen', False):
        args = [str(config.with_name(helper_program(sys.platform))), '--companion']
    else:
        python = Path(sys.executable)
        if sys.platform == 'win32' and python.with_name('pythonw.exe').is_file():
            python = python.with_name('pythonw.exe')
        args = [str(python), str(Path(__file__).resolve().with_name('companion.py'))]
    args.extend(('--config', str(config)))
    if local:
        args.append('--local')
    return args


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=DEFAULT_CONFIG)
    parser.add_argument('--local', action='store_true')
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--install', action='store_true')
    action.add_argument('--uninstall', action='store_true')
    options = parser.parse_args()
    os.umask(0o077)
    args = companion_command(options.config, local=options.local)
    log = log_file(sys.platform, Path.home())
    if options.install:
        log.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if sys.platform == 'darwin':
        plist, domain = launchd_location()
        rendered = launchd_plist(args, log)
        if options.install:
            install_launchd(plist, rendered, domain)
        elif options.uninstall:
            remove_launchd(plist, domain)
        else:
            sys.stdout.buffer.write(rendered)
    elif sys.platform == 'win32':
        task = WINDOWS_TASK
        if options.uninstall:
            remove_windows_task(task)
        elif options.install:
            install_windows_task(task, windows_task(args, log, processes.windows_sid()))
        else:
            print(windows_task(args, log, getpass.getuser()))
    else:
        unit = LABEL + '.service'
        config_home = Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config')
        file = config_home / 'systemd/user' / unit
        if options.install:
            install_systemd(file, unit, systemd_unit(args, log))
        elif options.uninstall:
            processes.run(['systemctl', '--user', 'disable', '--now', unit], check=True)
            file.unlink(missing_ok=True)
            processes.run(['systemctl', '--user', 'daemon-reload'], check=True)
        else:
            print(systemd_unit(args, log), end='')


if __name__ == '__main__':
    try:
        main()
    except (InstallError, OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(f'Companion autostart failed. {error}') from None
