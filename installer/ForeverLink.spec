# -*- mode: python ; coding: utf-8 -*-
import json
from pathlib import Path
import re
import sys

root = Path(SPECPATH).parent
mac = sys.platform == 'darwin'
companion = root / 'companion'
payload = [(str(path), 'companion') for pattern in ('*.py', '*.lua') for path in companion.glob(pattern)]
payload += [
    (str(root / 'addon' / 'ForeverLink'), 'addon/ForeverLink'),
    (str(root / 'data' / 'forever_content.json'), 'data'),
    (str(root / 'data' / 'helper-release.json'), 'data'),
    (str(root / 'examples' / 'forever.config.example.json'), 'examples'),
]

windows_resources = {}
if sys.platform == 'win32':
    from PyInstaller.utils.win32.versioninfo import (
        FixedFileInfo, StringFileInfo, StringStruct, StringTable, VarFileInfo, VarStruct, VSVersionInfo,
    )

    version = json.loads((root / 'data' / 'helper-release.json').read_text(encoding='utf-8'))['version']
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
        raise ValueError(f'Expected a numeric helper release version (major.minor.patch), got {version!r}')
    file_version = (*map(int, version.split('.')), 0)
    if any(part > 65535 for part in file_version):
        raise ValueError(f'Helper release version exceeds the Windows version resource range: {version}')

    windows_resources = {
        'icon': str(root / 'public' / 'favicon.ico'),
        'version': VSVersionInfo(
            ffi=FixedFileInfo(filevers=file_version, prodvers=file_version),
            kids=[
                StringFileInfo([StringTable('040904B0', [
                    StringStruct('CompanyName', 'ForeverLink'),
                    StringStruct('ProductName', 'ForeverLink'),
                    StringStruct('FileDescription', 'ForeverLink Setup and helper'),
                    StringStruct('FileVersion', version),
                    StringStruct('ProductVersion', version),
                    StringStruct('OriginalFilename', 'ForeverLinkSetup.exe'),
                    StringStruct('LegalCopyright', 'Copyright (c) 2026 ForeverLink contributors'),
                ])]),
                VarFileInfo([VarStruct('Translation', [0x0409, 1200])]),
            ],
        ),
    }

analysis = Analysis(
    [str(root / 'installer' / 'foreverlink_setup.py')],
    pathex=[str(companion)],
    datas=payload,
    excludes=['cbor2', 'tkinter'] if mac else ['cbor2'],
)
pyz = PYZ(analysis.pure)
exe = EXE(
    pyz,
    analysis.scripts,
    analysis.binaries,
    analysis.datas,
    [],
    name='ForeverLinkSetup-macos' if mac else 'ForeverLinkSetup',
    target_arch='universal2' if mac else None,
    console=True,
    debug=False,
    upx=False,
    **windows_resources,
)
