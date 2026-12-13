"""Read the owner's saved addon data. Input tables keep Lua's one-based array keys."""

from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
import unicodedata
import zlib

from journalator_archive import decode_archive

DAY = 86400
WINDOW_LIMIT = 5
KEY_ITEMS = {
    12344: 'Seal of Ascension', 12219: 'Unadorned Seal of Ascension',
    16309: 'Drakefire Amulet', 11000: 'Shadowforge Key', 13704: 'Skeleton Key', 7146: 'The Scarlet Key',
}


def table(value):
    return value if isinstance(value, dict) else {}


def array(value):
    return [v for k, v in table(value).items() if type(k) is int and k > 0]


def text(value):
    if not isinstance(value, str):
        return value
    try:
        return value.encode('latin1').decode('utf-8')
    except (UnicodeEncodeError, UnicodeDecodeError):
        return value


def stamp(path):
    return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat()


def number(value):
    return value if type(value) in (int, float) and math.isfinite(value) else 0


def realm_key(value):
    return re.sub(r"[\s'-]", '', str(value)).casefold()

def split_character_key(value):
    """Split the name from a realm suffix without discarding spaces within the realm."""
    match = re.fullmatch(r'([^\s-]+)(?:\s*-\s*|\s+)(.+)', value.strip())
    return match.groups() if match else (value.strip(), '')


def character_id(saved, name, realm):
    def digest(value):
        import hashlib
        return hashlib.sha256(value.encode('utf-8')).hexdigest()[:8]
    return digest(str(saved)) + '-' + digest(unicodedata.normalize('NFC', f'{name} {realm}'))


def character_matches(value, name, realm_name, *, scoped=False):
    if not isinstance(value, str):
        return False
    character, realm = split_character_key(unicodedata.normalize('NFC', text(value)))
    return character == name and (realm_key(realm) == realm_key(realm_name) if realm else scoped)


def load_goals(path):
    if not path.is_file():
        return None
    try:
        goals = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    if not isinstance(goals, dict):
        return None
    result = {}
    for key in ('gold_target_copper', 'hours_per_day'):
        value = goals.get(key)
        if type(value) in (int, float) and math.isfinite(value) and value > 0:
            result[key] = value
    date = re.compile(r'\d{4}-\d{2}-\d{2}')
    if isinstance(goals.get('deadline'), str) and date.fullmatch(goals['deadline']):
        result['deadline'] = goals['deadline']
    if isinstance(goals.get('priorities'), list):
        result['priorities'] = [x for x in goals['priorities'] if x in ('gold', 'gear', 'rep', 'attunements')]
    if isinstance(goals.get('raid_dates'), list):
        content = json.loads((Path(__file__).resolve().parents[1] / 'data/forever_content.json').read_text(encoding='utf-8'))
        names = {name.casefold(): entry['name'] for entry in content['raids']
                 if entry['status'] == 'confirmed' for name in (entry['name'], *entry['aliases'])}
        dates = []
        for row in goals['raid_dates'][:64]:
            day = row if isinstance(row, str) else table(row).get('date')
            if not isinstance(day, str) or not date.fullmatch(day):
                continue
            instance = table(row).get('instance')
            if not instance:
                dates.append(day)
            elif isinstance(instance, str) and (raid := names.get(instance.strip().casefold())):
                dates.append({'date': day, 'instance': raid})
        result['raid_dates'] = dates
    return result


def ledger_rows(saved, realm, now, *, name, realm_name):
    live = table(saved.get('JOURNALATOR_LOGS'))
    stores = table(table(table(saved.get('JOURNALATOR_ARCHIVE')).get('stores')).get('SometimesLocked'))
    starts = sorted(t for t in array(saved.get('JOURNALATOR_ARCHIVE_TIMES')) if type(t) is int)
    cutoff = now - 30 * DAY
    # Include the store that straddles the cutoff. Stores without a timestamp index are still readable.
    first_start = max((t for t in starts if t <= cutoff), default=None)
    images = [live]
    unreadable = 0
    for key, store in stores.items():
        start = str(key).removeprefix('Logs-')
        if first_start is not None and start.isdigit() and int(start) < first_start:
            continue
        image = table(store).get('data', store)
        try:
            images.append(decode_archive(image) if isinstance(image, str) else table(image))
        except (ValueError, RecursionError, zlib.error):
            unreadable += 1

    entries = []
    archived = Counter()
    for image in images:
        seen = Counter()
        for kind, rows in image.items():
            for row in map(table, array(rows)):
                source = table(row.get('source'))
                if realm_key(text(source.get('realm'))) not in {realm_key(realm), realm_key(realm_name)}:
                    continue
                if not character_matches(source.get('character'), name, realm_name,
                                         scoped=realm_key(text(source.get('realm'))) == realm_key(realm_name)):
                    continue
                t = number(row.get('time'))
                if not cutoff <= t <= now:
                    continue
                entry = ledger_entry(kind, row, int(t))
                if entry is None:
                    continue
                # Overlapping windows use the largest multiplicity seen in any one feed.
                key = tuple(entry.items())
                seen[key] += 1
                if seen[key] > archived[key]:
                    entries.append(entry)
                    archived[key] = seen[key]

    daily = defaultdict(Counter)
    for entry in entries:
        day = datetime.fromtimestamp(entry['t'], timezone.utc).date().isoformat()
        daily[day][entry['kind']] += entry['gold_copper']
    observed_from = min([*(e['t'] for e in entries), *starts], default=None)
    return {'entries': sorted(entries, key=lambda x: x['t']), 'daily': dict(daily),
            'observed_from': observed_from, 'unreadable_archives': unreadable}


def ledger_entry(kind, row, t):
    def amount(field):
        return number(row.get(field))

    purchase = kind == 'Invoices' and row.get('invoiceType') == 'buyer'
    private = not purchase and kind in ('Trades', 'BasicMailSent', 'BasicMailReceived', 'Invoices', 'Failures')
    qty = amount('count') or amount('quantity')
    if kind == 'Questing':
        copper = amount('rewardMoney') - amount('requiredMoney')
    elif kind in ('Looting', 'LootContainers'):
        if type(row.get('money')) is not int:
            return None
        copper = amount('money')
    elif kind == 'Vendoring':
        copper = amount('unitPrice') * qty * (1 if row.get('vendorType') == 'sell' else -1)
    elif kind == 'Invoices':
        if type(row.get('value')) is not int:
            return None
        if row.get('invoiceType') == 'seller':
            copper = amount('value') + amount('deposit') - amount('consignment')
        elif row.get('invoiceType') == 'buyer':
            copper = -amount('value')
        else:
            return None
    elif kind == 'Posting':
        copper = -amount('deposit')
    elif kind == 'Failures':
        # A lost deposit was already recorded as an outflow when posted.
        copper = 0
    elif kind in ('Repairing', 'VendorRepairs', 'Taxis', 'Training', 'TrainingCosts'):
        copper = -amount('money')
    elif kind == 'Trades':
        copper = amount('moneyIn') - amount('moneyOut')
    elif kind == 'BasicMailSent':
        copper = -amount('money') - amount('sendCost')
    elif kind == 'BasicMailReceived':
        copper = amount('money') - amount('cod')
    else:
        return None

    entry = {'kind': kind, 't': t, 'gold_copper': round(copper)}
    if not private:
        link = row.get('itemLink')
        item = amount('itemID')
        if not item and isinstance(link, str):
            match = re.search(r'(?:\|H|\b)item:(\d+)', link)
            item = int(match[1]) if match else 0
        if item > 0:
            entry['item'] = int(item)
        if qty > 0:
            entry['qty'] = int(qty)
        if kind == 'Questing' and amount('questID') > 0:
            entry['quest'] = int(amount('questID'))
        if kind == 'Vendoring' and row.get('vendorType') in ('purchase', 'sell', 'buyback'):
            entry['source'] = row['vendorType']
        if purchase:
            entry['source'] = 'purchase'
            item_name = text(row.get('itemName'))
            if isinstance(item_name, str) and re.fullmatch(r'[^|<>\r\n]{1,120}', item_name):
                entry['item_name'] = item_name
    return entry


def inventory(data, realm, now, *, name, realm_name):
    matches = []
    for key, value in table(table(data.get('SYNDICATOR_DATA')).get('Characters')).items():
        row = table(value)
        details = table(row.get('details'))
        if details:
            source_realm = realm_key(text(details.get('realmNormalized') or details.get('realm')))
            if source_realm in {realm_key(realm), realm_key(realm_name)} and character_matches(
                    details.get('character'), name, realm_name, scoped=source_realm == realm_key(realm_name)):
                matches.append(row)
        elif any(character_matches(key.removesuffix('-' + suffix), name, realm_name,
                                   scoped=realm_key(suffix) == realm_key(realm_name))
                 for suffix in {realm, realm_name, realm.replace(' ', ''), realm_name.replace(' ', '')}
                 if key.endswith('-' + suffix)):
            matches.append(row)
    if len(matches) != 1:
        return None

    owner, = matches
    counts = {}
    # The account-wide summary has no stack-level bind flags. Read the character storage that feeds it.
    for location in ('bags', 'bank', 'mail', 'equipped'):
        slots = array(owner.get(location))
        if location == 'bank' and owner.get('bankTabs'):
            slots = [table(tab).get('slots') for tab in array(owner['bankTabs'])]
        if location in ('bags', 'bank'):
            slots = [slot for bag in slots for slot in array(bag)]
        for slot in map(table, slots):
            item, qty = slot.get('itemID'), slot.get('itemCount')
            if type(item) is not int or item <= 0 or type(qty) is not int or qty <= 0:
                continue
            if location == 'mail' and 0 < number(slot.get('expirationTime')) <= now:
                continue
            bound = slot.get('isBound')
            status = 'bound' if bound is True else 'unbound' if bound is False else 'unknown'
            row = counts.setdefault(item, {}).setdefault(location, {})
            row[status] = row.get(status, 0) + qty
    money = owner.get('money')
    return {'bindings': counts, 'money': money if type(money) is int and money >= 0 else None}


LA_STRING = r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\''
LA_VALUE = rf'AttuneLang\[({LA_STRING})\]|({LA_STRING}|-?\d+|true|false)'
FIELD = re.compile(rf'(\w+)\s*=\s*(?:{LA_VALUE})')


def lua_string(raw):
    if raw[:1] not in ('"', "'"):
        return raw
    value = raw[1:-1]
    return re.sub(r'\\([nrt"\'\\])', lambda m: {'n': '\n', 'r': '\r', 't': '\t'}.get(m[1], m[1]), value)


def attune_locale(path):
    if not path.is_file():
        return {}
    pattern = rf'^\s*Lang\[({LA_STRING})\]\s*=\s*({LA_STRING})'
    return {lua_string(k): lua_string(v) for k, v in re.findall(pattern, path.read_text(encoding='utf-8-sig'), re.M)}


def attune_data(path, owner, faction, completed, bindings, job=None, level=None):
    if not path.is_file() or owner is None:
        return []
    en = attune_locale(path.parent / 'Locales/enUS.lua')
    zh = attune_locale(path.parent / 'Locales/zhCN.lua')
    done, ready, progress, stats = (table(owner.get(k)) for k in ('done', 'next', 'attuned', 'stats'))
    chains = {}
    steps = defaultdict(dict)
    job = str(job or owner.get('class') or '').upper()
    race = owner.get('race')
    lines = path.read_text(encoding='utf-8-sig').splitlines()
    for raw in lines:
        line = raw.lstrip()
        # The installed version hides MC in its menu but still ships and tracks its step table.
        hidden_mc = line.startswith('-- {ID="20",NAME=')
        if hidden_mc:
            line = line.removeprefix('-- ')
        if not line.startswith('{'):
            continue
        body, _, comment = line.partition('},')
        fields = {k: lua_string(loc or raw) for k, loc, raw in FIELD.findall(body)}
        cid = fields.get('ID')
        if not cid:
            continue
        if 'ID_ATTUNE' in fields:
            fields['comment'] = re.sub(r'^\s*--\s*(?:quest|item|npc|object):\s*', '', comment, flags=re.I).strip()
            steps[fields['ID_ATTUNE']][cid] = fields
        elif 'NAME' in fields and fields.get('FACTION') in (faction, 'Both') and not fields.get('DEPRECATED'):
            if not fields.get('CLASS') or fields['CLASS'] == job:
                fields['hidden'] = hidden_mc
                chains[cid] = fields

    def detail(step):
        sid, kind = step['ID'], step['TYPE']
        wowhead = int(step.get('ID_WOWHEAD', '0') or 0) if step.get('ID_WOWHEAD', '').isdigit() else 0
        prefix = {'Quest': 'Q1_', 'Pick Up': 'Q1_', 'Turn In': 'Q1_', 'Item': 'I_',
                  'Interact': 'N1_', 'Kill': 'N1_', 'Click': 'O_'}.get(kind)
        key = f'{prefix}{wowhead}' if prefix and wowhead else step.get('STEP')
        location = step.get('LOCATION') or None
        label = en.get(key) or step.get('STEP') or step.get('comment') or kind
        label_zh = zh.get(key)
        if kind == 'Level':
            label = f"{en.get('Reach level', 'Reach level')} {wowhead}"
            label_zh = f"{zh['Reach level']} {wowhead}" if 'Reach level' in zh else None
        if kind == 'Rep' and location and location.isdigit():
            faction_name = table(table(owner.get('reps')).get(location)).get('name')
            if faction_name:
                label = f'{label} {text(faction_name)}'
                label_zh = f'{label_zh} {text(faction_name)}' if label_zh else None
            location = None
        result = {'id': sid, 'type': kind, 'name': label, 'location': en.get(location, location),
                  'wowhead': (wowhead or None) if kind not in ('Gold', 'Level', 'Rep', 'Attune', 'Stat', 'Prof') else None}
        if kind == 'Gold':
            result['cost_copper'] = wowhead
        if label_zh:
            result['nameZh'] = label_zh
        if location in zh:
            result['locationZh'] = zh[location]
        if step.get('COUNT', '').isdigit():
            result['count'] = int(step['COUNT'])
        saved_stat = stats.get(f"{step['ID_ATTUNE']}-{sid}")
        if type(saved_stat) in (int, float):
            result['have'] = saved_stat
        return result

    result = []
    complete = set(completed or ())
    keys = {'120': [11000], '125': [7146], '140': [13704], '150': [13704], '30': [16309], '40': [16309]}
    for cid, chain in chains.items():
        available = {k: s for k, s in steps[cid].items()
                     if s.get('TYPE') not in ('Spacer', 'End') and s.get('SIDE') != 'true' and s.get('FOLLOW') != 'true'
                     and (not race or s.get('NORACE') != race)}
        locked = any(s.get('GATE') == 'true' and not done.get(f'{cid}-{sid}') and
                     number(progress.get(s.get('ID_WOWHEAD'))) < 100 for sid, s in available.items())
        if not available:
            continue
        def finished(sid):
            if done.get(f'{cid}-{sid}'):
                return True
            step = available.get(sid)
            return bool(chain['hidden'] and level and step and step.get('TYPE') == 'Level' and
                        level >= number_from_string(step.get('ID_WOWHEAD')))
        percent = progress.get(cid)
        if type(percent) not in (int, float):
            percent = 100 * sum(map(finished, available)) / len(available)
        percent = 100 if cid == '20' and 7848 in complete else max(0, min(100, int(percent)))
        next_steps = []
        for sid, step in available.items():
            if locked or percent == 100 or finished(sid) or step.get('GATE') == 'true':
                continue
            if 'next' in owner and not chain['hidden']:
                is_next = bool(ready.get(f'{cid}-{sid}'))
            else:
                follows = step.get('FOLLOWS', '0')
                predecessors = re.split(r'[&|]', follows)
                check = any if '|' in follows else all
                is_next = follows == '0' or check(map(finished, predecessors))
            if is_next:
                next_steps.append(step)
        next_steps.sort(key=lambda s: number_from_string(s.get('STAGE')))
        name = chain['NAME']
        result.append({'id': cid, 'name': en.get(name, name), 'nameZh': zh.get(name),
                       'group': chain.get('GROUP'), 'percent': percent, 'next': list(map(detail, next_steps)),
                       **({'key_items': keys[cid]} if cid in keys else {}),
                       **({'hidden_in_addon': True} if chain['hidden'] else {})})

    # This Attune version lists the seal quests as LBRS side steps, rather than a separate key tree.
    lbrs = steps['345' if faction == 'Alliance' else '346']
    seal = [next((s for s in lbrs.values() if s.get('ID_WOWHEAD') == str(q)), None) for q in (4742, 4743)]
    if all(seal):
        full = bool(bindings.get(12344)) or 4743 in complete or bool(done.get(f"{seal[1]['ID_ATTUNE']}-{seal[1]['ID']}"))
        first = full or 4742 in complete or bool(done.get(f"{seal[0]['ID_ATTUNE']}-{seal[0]['ID']}"))
        result.append({'id': 'ubrs-key', 'name': 'Seal of Ascension (UBRS key)', 'nameZh': '晋升印章',
                       'group': 'KEYS', 'percent': 100 if full else 50 if first else 0,
                       'key_items': [12344, 12219], 'next': [] if full else [detail(seal[int(first)])]})
    return result


def number_from_string(value):
    try:
        return int(value)
    except (ValueError, TypeError):
        return 0


STANDING_THRESHOLDS = (-42000, -6000, -3000, 0, 3000, 9000, 21000, 42000)


def saved_reputation(owner):
    result = []
    for id, row in table(table(owner).get('reps')).items():
        row = table(row)
        earned, name = row.get('earned'), row.get('name')
        if not str(id).isdigit() or type(earned) is not int or not name or earned == 0:
            # Attune writes zero for an unavailable faction read as well as exact neutral.
            continue
        level = sum(earned >= x for x in STANDING_THRESHOLDS)
        result.append({'id': int(id), 'name': text(name), 'value': earned, 'standing': level,
                       'min': STANDING_THRESHOLDS[max(0, level - 1)],
                       'max': STANDING_THRESHOLDS[level] if level < len(STANDING_THRESHOLDS) else None})
    return result


def owner_instance_observations(path, owner_id):
    try:
        data = json.loads(path.read_bytes())
    except (OSError, ValueError):
        return ()
    events = table(table(table(data).get('characters')).get(owner_id)).get('events') or []
    return [(e['eventTime'], e['data']['instance']) for e in events
            if e.get('kind') in ('loot', 'encounter') and isinstance(e.get('eventTime'), (int, float))
            and isinstance(table(e.get('data')).get('instance'), str)]


def instance_runs(track, nit, realm, now, observations=(), *, name, realm_name):
    owner_name = name
    entries = {}

    def add(enter, leave, name, counts):
        if not now - 30 * DAY <= enter <= now:
            return
        name = text(name) if isinstance(name, str) and name else None
        run = entries.setdefault(enter, {'instance': name, 'enter': enter})
        if name and not run['instance']:
            run['instance'] = name
        if enter < leave <= now:
            run['leave'] = leave
        if counts is False:
            run['counts_toward_window'] = False
        elif counts is True:
            run.pop('counts_toward_window', None)

    entry_rows = {}
    for item in array(track.get('enter')):
        row = table(item)
        enter = number(row.get('t', item))
        entry_rows[enter] = row
        if character_matches(row.get('character'), owner_name, realm_name):
            add(enter, 0, row.get('name'), True)

    nit_realms = [r for k, r in table(nit.get('global')).items() if realm_key(text(k)) in {realm_key(realm), realm_key(realm_name)}]
    for area in map(table, nit_realms):
        for item in map(table, array(area.get('instances'))):
            if not character_matches(item.get('playerName'), owner_name, realm_name, scoped=realm_key(realm) == realm_key(realm_name)) or item.get('isPvp'):
                continue
            enter = number(item.get('enteredTime'))
            name = item.get('instanceName')
            # The two addons timestamp the same entry independently.
            matched = next((t for t, run in entries.items()
                            if abs(t - enter) <= 10 and run['instance'] == name), None)
            add(matched or enter, number(item.get('leftTime')), name, item.get('type') not in ('raid', 'delve'))

    evidence_at = None
    for row in map(table, [track.get('cur'), track.get('last'), *array(track.get('log'))]):
        leave = number(row.get('endedAt'))
        enter = number(row.get('enteredAt')) or (leave - number(row.get('seconds')) if leave else 0)
        name = text(row['name']) if isinstance(row.get('name'), str) else None
        if not name or not enter:
            continue
        recorded_owner = row.get('character') or entry_rows.get(enter, {}).get('character')
        if recorded_owner and not character_matches(recorded_owner, owner_name, realm_name):
            continue
        # An owner-only loot or encounter in the same named instance corroborates a shared window.
        # Without a recorded exit, a later visit cannot be distinguished from the saved current run.
        observed = max((at for at, place in observations if enter <= at <= leave and place == name), default=None)
        matched = next((t for t, run in entries.items()
                        if abs(t - enter) <= 10 and run['instance'] == name and
                        (not leave or not run.get('leave') or abs(run['leave'] - leave) <= 10)), None)
        if character_matches(recorded_owner, owner_name, realm_name) or matched is not None or observed is not None:
            counts = None if matched is not None else enter in entry_rows
            add(matched or enter, leave, name, counts)
            if observed is not None:
                evidence_at = max(evidence_at or 0, observed)

    unowned_recent = max((t + 3600 for t, row in entry_rows.items()
                          if now - 3600 < t <= now and not row.get('character')
                          and not any(abs(i - t) <= 10 and (not row.get('name') or
                                      entries[i]['instance'] == text(row['name'])) for i in entries)), default=None)
    current = sorted(t for t, run in entries.items() if now - 3600 < t <= now and run.get('counts_toward_window') is not False)
    known = unowned_recent is None
    minutes = max(0, math.ceil((current[-WINDOW_LIMIT] + 3600 - now) / 60)) if len(current) >= WINDOW_LIMIT else 0
    return {'entries': sorted(entries.values(), key=lambda x: x['enter'], reverse=True),
            'window': {'entries': len(current), 'minutes_until_next_slot': minutes if known else None, 'complete': known},
            'unattributed_until': unowned_recent, 'owner_observation_at': evidence_at}


def read_character_context(saved, addons, read, realm, faction, now, completed=None, observations=(), job=None,
                           level=None, *, name, realm_name):
    result = {'saved_at': {}}

    def load(name, *sections):
        path = saved / f'{name}.lua'
        if not path.is_file():
            return {}
        for section in sections:
            result['saved_at'][section] = stamp(path)
        return read(path)

    journal = load('Journalator', 'ledger')
    if journal:
        result['ledger'] = ledger_rows(journal, realm, now, name=name, realm_name=realm_name)
    syndicator = load('Syndicator', 'bindings')
    result.update(inventory(syndicator, realm, now, name=name, realm_name=realm_name) or {})
    attune = load('Attune', 'attune', 'reputation')
    owner = next((row for key, row in table(table(attune.get('Attune_DB')).get('toons')).items()
                  if character_matches(key, name, realm_name)), None)
    if isinstance(owner, dict):
        result['attune'] = attune_data(addons / 'Attune/AttuneData.lua', owner, faction, completed,
                                      result.get('bindings', {}), job, level)
        result['reputation'] = saved_reputation(owner)
    df = load('DungeonsForever', 'runs')
    track = table(table(table(df.get('DungeonsForeverDB')).get('dungeon')).get('instanceTrack'))
    nit = {}
    if (addons / 'NovaInstanceTracker').is_dir():
        nit = table(load('NovaInstanceTracker', 'nit').get('NITdatabase'))
    if track or nit:
        result['runs'] = instance_runs(track, nit, realm, now, observations, name=name, realm_name=realm_name)
    return result


def read_static(addons, parse, names_zh):
    sources = {}

    def load(relative, variable):
        path = addons / relative
        if not path.is_file():
            return {}
        source = path.read_bytes()
        assignment = re.search(rb'^\s*' + re.escape(variable.encode()) + rb'\s*=\s*', source, re.M)
        if not assignment:
            return {}
        sources[str(relative)] = stamp(path)
        return parse(source[assignment.end():], single_table=True)

    base = Path('DungeonsForeverFaction/Core/Data')
    factions = load(base / 'Data_Factions.lua', 'ns.FactionsData')
    rep_data = load(base / 'Data_FactionQuests.lua', 'ns.FactionQuests')
    rewards = load('DungeonsForeverQuest/Core/Data_QuestRewards.lua', 'ns.QuestRewards')
    if not rewards:
        rewards = load('DungeonsForeverQuest/Core/Data/Data_QuestRewards.lua', 'ns.QuestRewards')

    name_ids = defaultdict(list)
    for item, name in names_zh.items():
        name_ids[name].append(item)
    quests = []
    for faction, rows in rep_data.items():
        for row in map(table, array(rows)):
            requirements = []
            for goal in map(table, array(row.get('goals'))):
                label, qty = goal.get(1), goal.get(2)
                if not isinstance(label, str) or type(qty) is not int or qty <= 0:
                    continue
                name = text(label)
                ids = name_ids[name]
                requirements.append({'item': ids[0] if len(ids) == 1 else None, 'nameZh': name, 'qty': qty})
            ids = row.get('id')
            rep = {r[1]: r[2] for r in map(table, array(row.get('rep'))) if 1 in r and 2 in r}
            quests.append({'ids': [ids] if type(ids) is int else array(ids), 'faction': faction, 'level': row.get('req') or row.get('lv'),
                           'side': row.get('side'), 'start': array(row.get('start')), 'finish': array(row.get('finish')),
                           'requirements': requirements, 'rep': rep})
    factions_en = load(base / 'enUS/Data_Factions.lua', 'ns.FactionsData')
    npcs = load(base / 'Data_FactionNpcs.lua', 'ns.FactionNpcs')
    return {'staticSources': sources, 'factions': {f['id']: text(f['name']) for f in factions.values() if 'id' in f and 'name' in f},
            'factions_en': {f['id']: text(f['name']) for f in factions_en.values() if 'id' in f and 'name' in f},
            'rep_npcs': {nid: {key: text(value) if isinstance(value, str) else value
                              for key, value in row.items() if key in ('name', 'map', 'x', 'y', 'place')}
                         for nid, row in npcs.items()},
            'rep_quests': quests,
            'quest_rewards': {qid: {'choice_count': row[1], 'items': array(row)[1:]} for qid, row in rewards.items() if 1 in row}}
