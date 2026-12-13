"""Read private settings and discover a single player from local game saves."""
from dataclasses import dataclass, field, replace
import json
import os
import re
from pathlib import Path
import sys
import unicodedata

from helper_mark import redirected
from state_files import file_lock

from character_context import character_id, number, realm_key, split_character_key, table, text

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = REPO_ROOT / 'forever.config.json'
# New registrations use the custom domain. Saved configs keep their cloud_origin; the original
# https://foreverlink-cloud.hubeiqiao.workers.dev host keeps serving them.
DEFAULT_CLOUD_ORIGIN = 'https://mcp.wowforeverlink.com'
REGIONS = {1: 'US', 2: 'KR', 3: 'EU', 4: 'TW', 5: 'CN'}


def cloud_origin(data):
    origin = data.get('cloud_origin') or DEFAULT_CLOUD_ORIGIN
    if not isinstance(origin, str) or not re.fullmatch(r'https://[a-z0-9-]+(?:\.[a-z0-9-]+)+', origin):
        raise ValueError('Use the canonical HTTPS Cloud origin without a trailing slash.')
    return origin


def cloud_interval(value):
    return value if type(value) is int and 30 <= value <= 3600 else 30


def default_game_dirs(platform, home, env):
    if platform == 'darwin':
        roots = [Path('/Applications'), home / 'Applications']
    elif platform == 'win32':
        roots = [Path(env.get('ProgramFiles(x86)', 'C:/Program Files (x86)')),
                 Path(env.get('ProgramFiles', 'C:/Program Files'))]
    else:
        roots = [home / 'Games/battlenet/drive_c/Program Files (x86)',
                 home / '.wine/drive_c/Program Files (x86)']
    return [root / 'World of Warcraft/_forever_' for root in roots]


def find_game(value=None, *, platform=sys.platform, home=None, env=None):
    env = os.environ if env is None else env
    override = env.get('FOREVER_WOW_DIR') or value
    if override:
        folder = Path(override).expanduser()
        candidates = [folder / '_forever_', folder]
    else:
        candidates = default_game_dirs(platform, home or Path.home(), env)
    for game in candidates:
        if (game / 'Interface/AddOns').is_dir() or (game / 'WTF/Account').is_dir():
            return game.resolve()
    raise ValueError('WoW Forever folder not found. Set FOREVER_WOW_DIR or wow_dir in forever.config.json.')


@dataclass(frozen=True)
class Config:
    game: Path
    state_dir: Path
    account: str | None = None
    name: str | None = None
    realm: str | None = None
    region: str | None = None
    origin: str | None = None
    write_token: str | None = field(default=None, repr=False)
    goals: Path | None = None
    official_news: bool = True
    news_node: Path | None = None
    cloud: bool = False
    cloud_live_interval: int = 30
    config_path: Path | None = None
    # first: no folder selected; choice: picker required; save: selected folder still needs approval.
    account_pending: str | None = None


def load_config(path=DEFAULT_CONFIG, *, local=False, game=None, origin=None, legacy=False):
    path = Path(path).expanduser().resolve()
    data = json.loads(path.read_text(encoding='utf-8')) if path.is_file() else {}
    character = data.get('character') or {}
    state_dir = Path(data.get('state_dir') or '.forever-state').expanduser()
    if legacy and not path.is_file() and sys.platform == 'darwin':
        state_dir = Path.home() / 'Library/Application Support/ForeverMCP'
    mode = data.get('mode', 'local')
    if mode not in ('local', 'cloudflare', 'cloud'):
        raise ValueError('Set mode to local, cloudflare, or cloud.')
    if mode == 'cloudflare' and not (local or origin or data.get('worker_origin')):
        raise ValueError('Set worker_origin or finish npm run deploy.')
    wow = data.get('wow_dir')
    news_node = data.get('news_node')
    origin = None if local else origin or (data.get('worker_origin') if data.get('mode') == 'cloudflare' else None)
    cloud = mode == 'cloud' and not local
    token = data.get('cloud_token' if cloud else 'write_token')
    if cloud:
        approved = data.get('cloud_scope')
        root = path.parent / Path(wow).expanduser() if wow else None
        if data.get('account_pending'):
            token = None
        elif approved and approved != account_scope(data, root, data.get('account')):
            raise ValueError('Choose and approve this WoW account again in ForeverLink Setup.')
        elif not isinstance(token, str) or len(token) < 32:
            if not approved:
                raise ValueError('Finish ForeverLink Cloud registration in the setup wizard.')
            token = None
        if origin is not None and origin != cloud_origin(data):
            raise ValueError('Change the Cloud address in setup before registering a new cloud account.')
        origin = cloud_origin(data)
    account = data.get('account')
    # A selected folder belongs to the configured installation, even if the process environment changes.
    pending = data.get('account_pending') if cloud else None
    if (account or pending) and wow:
        game = None  # Keep the game root attached to a persisted account selection.
    game_env = {} if (account or pending) and wow else None
    return Config(Path(game).expanduser().resolve() if game else
                  find_game(path.parent / Path(wow).expanduser() if wow else None, env=game_env),
                  (path.parent / state_dir).resolve(), account, character.get('name'),
                  character.get('realm'), data.get('region'), origin, token,
                  path.with_name('goals.json'), data.get('official_news') is not False,
                  (path.parent / Path(news_node).expanduser()).resolve() if news_node else None,
                  cloud, cloud_interval(data.get('cloud_live_interval')), path, pending)


@dataclass(frozen=True)
class Player:
    saved: Path
    name: str
    realm: str
    key: str
    bucket: str
    region: str | None
    info: dict = field(repr=False)
    latest_save: float = field(default=0, repr=False, compare=False)

    @property
    def id(self):
        return character_id(self.saved, self.key, self.bucket)

    def matches(self, name, realm):
        return unicodedata.normalize('NFC', name) == self.name and realm_key(realm) == realm_key(self.realm)


def bag_keys(saved, read):
    rows = table(read(saved / 'BagBrother.lua').get('BrotherBags'))
    return [(text(key), str(text(bucket)), row) for bucket, chars in rows.items() for key, row in table(chars).items()
            if isinstance(key, str) and type(bucket) in (str, int) and isinstance(row, dict) and 'level' in row]


def saved_records(data):
    return table(table(data.get('ForeverLinkDB')).get('last'))


def saved_body(entry):
    raw = table(entry).get('body')
    try:
        body = json.loads(text(raw))
    except (TypeError, ValueError):
        return None
    return body if isinstance(body, dict) else None


def player_body(entry):
    """Decode ForeverLink 0.4.0's JSON payload and its name-realm owner envelope."""
    data = saved_body(entry)
    if data is None:
        return {}
    owner = text(entry.get('owner'))
    if isinstance(owner, str) and owner:
        name, realm = split_character_key(owner)
        if not realm:
            return {}
        if data.get('name') and unicodedata.normalize('NFC', str(data['name'])) != unicodedata.normalize('NFC', name):
            return {}
        if data.get('realm') and realm_key(data['realm']) != realm_key(realm):
            return {}
        data = {**data, 'name': data.get('name') or name, 'realm': data.get('realm') or realm}
    if not all(isinstance(data.get(field), str) and data[field].strip() for field in ('name', 'realm')):
        return {}
    return data


def identity(saved, read):
    entry = table(saved_records(read(saved / 'ForeverLink.lua')).get('player'))
    data = player_body(entry)
    return (data, number(entry.get('t'))) if data else ({}, 0)


def client_region(game):
    try:
        settings = (game / 'WTF/Config.wtf').read_text(encoding='utf-8', errors='replace')
    except OSError:
        return None
    match = re.search(r'^SET portal "(US|EU|KR|TW|CN)"', settings, flags=re.M | re.I)
    return match[1].upper() if match else None


def account_folders(game, selected=None):
    root = game / 'WTF' / 'Account'
    for path in (root.parent, root):
        if path.exists() and redirected(path.lstat()):
            raise ValueError('The WoW account path contains a filesystem redirect.')
    if selected is not None:
        if not isinstance(selected, str) or selected in ('', '.', '..') or any(c in selected for c in '/\\:'):
            raise ValueError('Choose a WoW account folder in setup.')
        candidates = [root / selected]
    else:
        candidates = sorted(root.glob('*/'))
    return [path for path in candidates if path.name.casefold() != 'savedvariables' and
            path.is_dir() and not redirected(path.lstat())]


class NoCharacterSave(ValueError):
    pass


CLOUD_ACCOUNT_FIELDS = ('cloud_token', 'cloud_live_interval', 'cloud_pairing', 'cloud_rotation_id')


def account_scope(data, game, account):
    if not (game and account):
        return None
    return json.dumps([cloud_origin(data), os.path.normcase(str(Path(game).expanduser().resolve())), account],
                      ensure_ascii=False, separators=(',', ':'))


def save_account_settings(path, data, game, account, pending=None, *, reset_character=False):
    from cloud_client import write_private_config

    old_scope = data.get('cloud_scope')
    if not old_scope and not data.get('account_pending') and data.get('wow_dir'):
        old_scope = account_scope(data, path.parent / Path(data['wow_dir']).expanduser(), data.get('account'))
    new_scope = None if pending else account_scope(data, game, account)
    if old_scope != new_scope or pending:
        credentials = {key: data.pop(key) for key in CLOUD_ACCOUNT_FIELDS if key in data}
        identities = data.setdefault('cloud_identities', {})
        if old_scope and credentials.get('cloud_token'):
            identities[old_scope] = credentials
            if pending:
                data['cloud_switch_from'] = old_scope
        if new_scope:
            data.update(identities.pop(new_scope, {}))
        if not identities:
            data.pop('cloud_identities')
    if new_scope:
        data['cloud_scope'] = new_scope
    else:
        data.pop('cloud_scope', None)
    if reset_character or data.get('account') != account or data.get('wow_dir') != str(game):
        data.pop('character', None)
    data.update(wow_dir=str(game), account=account)
    if pending:
        data['account_pending'] = pending
    else:
        data.pop('account_pending', None)
    write_private_config(path, data)


def approval_candidates(config, *, all_accounts=False):
    """Preview a save within each eligible folder without approving any of them."""
    selected = config.account if not all_accounts and config.account_pending in ('save', None) else None
    for folder in account_folders(config.game, selected):
        pinned = all_accounts and not config.account_pending and folder.name == config.account
        try:
            player = discover(replace(config, account=folder.name, account_pending=None,
                                      name=config.name if pinned else None, realm=config.realm if pinned else None),
                              foreverlink_only=True)
        except NoCharacterSave:
            player = None
        yield folder.name, player


def first_player(config):
    """Wait for the local page to approve, enroll and publish the first snapshot."""
    if config.account_pending or config.cloud and not config.write_token:
        config = load_config(config.config_path)
        if config.account_pending or config.cloud and not config.write_token:
            raise NoCharacterSave('Add ForeverLink in your AI app and click Connect to approve your WoW account.')
    return config, discover(config)


def discover(config, *, foreverlink_only=False):
    candidates = sorted(_character_candidates(config, foreverlink_only=foreverlink_only),
                        key=lambda row: row[:2], reverse=True)
    if not candidates:
        raise NoCharacterSave('No matching character save. Log in with ForeverLink enabled, then run /reload.')
    if len(candidates) > 1 and candidates[0][:2] == candidates[1][:2]:
        raise ValueError('Character recency is ambiguous. Set account, character.name and character.realm in forever.config.json.')
    return candidates[0][2]


def discover_live(config, name, realm):
    """Resolve a log identity against disk evidence for the selected account."""
    if not config.account or not realm:
        return None
    name = unicodedata.normalize('NFC', name)
    players = [p for _, _, p in _character_candidates(config)]
    matches = [player for player in players if player.name == name]
    for player in matches:
        if player.matches(name, realm):
            return player
    if len(matches) == 1:
        player, = matches
        # Forever can use a numbered group and a bare name for a character folder.
        if player.realm == player.bucket and player.bucket.isdecimal():
            realms = {realm_key(p.realm) for p in players if p.bucket == player.bucket and p.realm != p.bucket}
            if realms == {realm_key(realm)}:
                return replace(player, realm=realm)
    return None


def _character_candidates(config, *, foreverlink_only=False):
    from snapshot import read_saved

    if config.account_pending:
        raise ValueError('Approve the WoW account and character in the ForeverLink Pairing guide.')
    if (config.origin or config.cloud) and not config.account:
        raise ValueError('Rerun setup to choose a WoW account before uploading.')
    region_hint = config.region or client_region(config.game)
    for account in account_folders(config.game, config.account):
        saved = account / 'SavedVariables'
        if saved.exists() and redirected(saved.lstat()):
            continue
        info, last_seen = identity(saved, read_saved)
        latest_save = last_seen
        rows = bag_keys(saved, read_saved)
        region = config.region or REGIONS.get(info.get('region')) or region_hint
        by_identity = {}
        character_saves = set()
        saved_player = None
        for key, bucket, row in rows:
            name, realm = split_character_key(unicodedata.normalize('NFC', key))
            realm = realm or bucket
            pair = (name, realm_key(realm))
            at = number(row.get('lastUpdate'))
            if pair not in by_identity or at > by_identity[pair][1]:
                by_identity[pair] = (Player(saved, name, realm, key, bucket, region,
                                           {'level': row.get('level'), 'class': text(row.get('class'))}), at)

        for folder in account.glob('*/*/SavedVariables'):
            if any(redirected(path.lstat()) for path in (folder.parent.parent, folder.parent, folder)):
                continue
            bucket = folder.parent.parent.name
            name, suffix = split_character_key(unicodedata.normalize('NFC', folder.parent.name))
            realm = suffix or bucket
            file = folder / 'ForeverLink.lua'
            has_save = (isinstance(read_saved(file).get('ForeverLinkCharDB'), dict)
                        if foreverlink_only else file.is_file())
            pair = (name, realm_key(realm))
            if pair not in by_identity:
                matches = [key for key, (player, _) in by_identity.items()
                           if key[0] == name and realm_key(player.bucket) == realm_key(bucket)
                           and (not suffix or player.realm == player.bucket)]
                if len(matches) > 1:
                    # A shared bucket cannot disambiguate the same name on different realms.
                    continue
                if matches and suffix:
                    player, at = by_identity.pop(matches[0])
                    by_identity[pair] = (replace(player, realm=realm), at)
                elif matches:
                    pair, = matches
                elif not has_save:
                    continue
            player, at = by_identity.get(pair, (Player(saved, name, realm, name, bucket, region, {}), 0))
            modified = (file if has_save else folder).stat().st_mtime
            by_identity[pair] = (player, max(at, modified))
            if has_save:
                character_saves.add(pair)
                latest_save = max(latest_save, modified)

        if info:
            name, realm = unicodedata.normalize('NFC', info['name']), info['realm']
            pair = (name, realm_key(realm))
            saved_player = pair
            if pair not in by_identity:
                matches = [key for key, (player, _) in by_identity.items()
                           if key[0] == name and player.realm == player.bucket and player.bucket.isdecimal()]
                if len(matches) == 1:
                    player, at = by_identity.pop(matches[0])
                    by_identity[pair] = (replace(player, realm=realm), at)
            player, at = by_identity.get(pair, (Player(saved, name, realm, name, realm, region, {}), 0))
            by_identity[pair] = (replace(player, info=info), max(last_seen, at))

        fallback = (saved / 'BagBrother.lua').stat().st_mtime if rows else 0
        for pair, (player, at) in by_identity.items():
            if config.name and unicodedata.normalize('NFC', config.name) != player.name:
                continue
            if config.realm and realm_key(config.realm) not in {realm_key(player.realm), realm_key(player.bucket)}:
                continue
            if foreverlink_only:
                if pair != saved_player and pair not in character_saves:
                    continue
                player = replace(player, latest_save=latest_save)
            yield at, fallback, player
