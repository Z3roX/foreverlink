"""Wire schemas for parsed WoW observations. New collector fields need an explicit opt-in."""
import json
import math
import re

FARM_DAYS = 14
NUM = 'number'
TEXT = 'text'
NULL_NUM = 'nullable number'
DROP = object()
PAIR = (NUM, NUM)
SINKS = ('clog', 'chat', 'hiddenchat', 'frame', 'console', 'whisper')


def fields(*, numbers='', strings='', flags='', **nested):
    return {**dict.fromkeys(numbers.split(), NUM), **dict.fromkeys(strings.split(), TEXT),
            **dict.fromkeys(flags.split(), bool), **nested}


def project(value, schema):
    if isinstance(schema, dict):
        if value == []:  # Lua encodes an empty table as an array.
            value = {}
        if not isinstance(value, dict):
            return DROP
        out = {}
        for key, rule in schema.items():
            if key in value and (clean := project(value[key], rule)) is not DROP:
                out[key] = clean
        return out
    if isinstance(schema, list):
        if value == {}:
            value = []
        if not isinstance(value, list):
            return DROP
        return [clean for row in value if (clean := project(row, schema[0])) is not DROP]
    if isinstance(schema, tuple):
        if not isinstance(value, list) or len(value) != len(schema):
            return DROP
        row = [project(v, rule) for v, rule in zip(value, schema)]
        return row if DROP not in row else DROP
    if callable(schema) and schema is not bool:
        return schema(value)
    if schema is bool:
        return value if type(value) is bool else DROP
    if schema == TEXT:
        return value if isinstance(value, str) and len(value) <= 512 else DROP
    if schema == NULL_NUM and value is None:
        return None
    return value if type(value) is int or type(value) is float and math.isfinite(value) else DROP


def choice(*values):
    return lambda value: value if isinstance(value, str) and value in values else DROP


def text_or_number(value):
    return project(value, TEXT if isinstance(value, str) else NUM)


TALENT = fields(numbers='spell tier col rank max', strings='name tree')
INSTANCE = fields(numbers='difficultyID instanceID', strings='name type difficulty')
PET = fields(numbers='level healthMax happiness damagePercent loyaltyRate trainingPoints trainingPointsTotal talentPoints',
             strings='name family', loyalty=text_or_number,
             abilities=[fields(numbers='spell rank', strings='name', flags='passive')],
             actionBar=[fields(numbers='slot spell rank', strings='name command',
                               flags='autocastAllowed autocastEnabled')],
             talents=fields(numbers='unspent', strings='source status', talents=[TALENT]))
STATS = fields(numbers='rangedCrit meleeCrit hitModifier rangedHitModifier armor healthMax manaMax itemHitPercent',
               rangedAP=fields(numbers='base pos neg'), meleeAP=fields(numbers='base pos neg'),
               rangedDamage=fields(numbers='min max speed'), attackSpeed=fields(numbers='main off'),
               attributes=fields(numbers='strength agility stamina intellect spirit'),
               resistances=fields(numbers='holy fire nature frost shadow arcane'),
               ratingBonus=fields(numbers='meleeHit rangedHit spellHit meleeCrit rangedCrit spellCrit meleeHaste '
                                         'rangedHaste spellHaste defense expertise dodge parry block'))
AUCTIONS = fields(numbers='at', items=[fields(numbers='item quantity buyout unitBuyout timeLeft')])
PRICES = fields(strings='source', market=choice('faction', 'neutral', 'saved', 'unknown'),
                prices=[fields(numbers='id min ageDays vendor bind', strings='name', flags='otherHouse')])
SCAN = fields(numbers='at', market=choice('faction', 'neutral'),
              items=[(NUM, NUM, NUM, NUM, NUM, [PAIR])], ref=[(NUM, NUM, NUM)])
def item_stats(value):
    if not isinstance(value, dict):
        return DROP
    stats = {key: amount for key, amount in value.items() if re.fullmatch(r'[a-z][a-z0-9_]{0,39}', key)
             and type(amount) in (int, float) and -1e6 < amount < 1e6 and amount != 0}
    return dict(list(stats.items())[:40]) or DROP


ITEM_DETAIL = fields(numbers='suffixID setID subclass', strings='displayName name equipLoc suffixName setName',
                     stats=item_stats,
                     itemLevel=lambda v: v if type(v) in (int, float) and math.isfinite(v) and v > 0 else DROP)
EQUIP_DETAIL = fields(numbers='cur max enchant', strings='enchantText',
                      flags='enchantUnknown',
                      **ITEM_DETAIL)
def equipment_row(value):
    schema = PAIR if isinstance(value, list) and len(value) == 2 else (*PAIR, EQUIP_DETAIL)
    return project(value, schema)


MAIL_KINDS = ('auction_expired', 'auction_cancelled', 'auction_sold', 'auction_outbid', 'auction_won', 'own_character',
              'player', 'system')


def whole(value):
    return value if type(value) is int and value >= 0 else DROP


def positive(value):
    return value if type(value) is int and value > 0 else DROP


def bag_item_names(value):
    if not isinstance(value, dict):
        return DROP
    return {key: name for key, name in value.items() if re.fullmatch(r'[1-9][0-9]{0,15}', key)
            and isinstance(name, str) and 0 < len(name) <= 100}


def mail_row(value):
    """One inbox letter: stock only. A sender name survives only for the account's own characters."""
    row = project(value, {'kind': choice(*MAIL_KINDS), 'money': positive, 'cod': positive, 'returned': bool,
                          'items': [(positive, positive)],
                          'days': lambda v: v if type(v) in (int, float) and math.isfinite(v) and v >= 0 else DROP,
                          'from': lambda v: v if isinstance(v, str) and 0 < len(v) <= 64 else DROP})
    if row is DROP or 'kind' not in row:
        return DROP
    if row['kind'] != 'own_character':
        row.pop('from', None)
    return row


def action_slot(value):
    schema = fields(numbers='slot id', strings='type')
    if isinstance(value, dict) and value.get('type') in ('spell', 'item'):
        schema['name'] = TEXT
    return project(value, schema)


def achievement_text(value):
    if isinstance(value, str) and len(value.encode('utf-8', errors='surrogatepass')) <= 512 \
            and not re.fullmatch(r'Player-\d+-[0-9a-f]+', value, re.IGNORECASE):
        return value
    return DROP


def achievement_quantity(value):
    return value if type(value) in (int, float) and abs(value) < 2**53 else DROP


def achievement_whole(value):
    return value if type(value) is int and 0 <= value < 2**53 else DROP


ACHIEVEMENT_CRITERION = fields(name=achievement_text, have=achievement_quantity, need=achievement_quantity)
OPEN_ACHIEVEMENT = fields(id=lambda value: achievement_whole(value) if value else DROP,
                          name=achievement_text, category=achievement_text,
                          done=achievement_whole, total=achievement_whole, flags='criteriaTruncated')
ACHIEVEMENTS = fields(numbers='completed total points', flags='openTruncated')


def achievements(value):
    result = project(value, ACHIEVEMENTS)
    if result is DROP or not isinstance(value, dict) or not isinstance(value.get('open'), list):
        return result
    # Match the addon budget, including room for the wrapper and truncation flag.
    remaining = 144 * 1024 - 256
    result['open'] = []
    for source in value['open']:
        row = project(source, OPEN_ACHIEVEMENT)
        if row is DROP or 'id' not in row:
            continue
        if len(result['open']) == 256:
            result['openTruncated'] = True
            break
        criteria = source.get('criteria')
        if isinstance(criteria, list):
            row['criteria'] = [criterion for entry in criteria[:64]
                               if (criterion := project(entry, ACHIEVEMENT_CRITERION)) is not DROP and criterion]
            if len(criteria) > 64:
                row['criteriaTruncated'] = True
        size = len(json.dumps(row, ensure_ascii=False, separators=(',', ':')).encode('utf-8', errors='surrogatepass')) + 1
        if size > remaining:
            result['openTruncated'] = True
            break
        result['open'].append(row)
        remaining -= size
    return result


SECTIONS = {
    'player': fields(numbers='region level money xp xpMax', strings='class race faction zone subzone', instance=INSTANCE,
                     name=lambda v: v if isinstance(v, str) and 0 < len(v) <= 64 and not re.search(r'[\x00-\x1f\x7f|]', v) else DROP),
    'pos': fields(numbers='mapID x y instanceID', strings='map instance instanceType localMap zone subzone'),
    'recentDamageTaken': fields(rows=[fields(strings='npc spell', numbers='lastAt', total=positive, hits=positive)]),
    'quests': fields(numbers='count', quests=[
        fields(numbers='id level', strings='title zone objectiveSummary', flags='complete failed readyForTurnIn',
               objectives=[fields(numbers='have need', strings='objectiveText', flags='done',
                                  type=choice('monster', 'item', 'object', 'event', 'log', 'spell', 'player',
                                              'money', 'progressbar', 'reputation'))])]),
    'skills': fields(skills=[fields(numbers='rank max bonus skillLine', strings='name kind')]),
    'bags': fields(numbers='money', items=[PAIR], gear=[(*PAIR, ITEM_DETAIL)], itemNames=bag_item_names,
                   ammo=fields(numbers='id count', flags='usesAmmo')),
    'bank': fields(items=[PAIR], gear=[(*PAIR, ITEM_DETAIL)]),
    'mail': fields(shown=whole, total=whole, unresolved=whole, mails=[mail_row]),
    'lockouts': fields(lockouts=[fields(numbers='resetIn bosses killed', strings='name difficulty', flags='raid')]),
    'prices': PRICES, 'pricesSaved': PRICES, 'pricesNeutral': PRICES,
    'equip': fields(items=[equipment_row]),
    'rep': fields(factions=[fields(numbers='id groupID standing value min max', strings='name group label')],
                  collapsed=[TEXT]),
    'talents': fields(numbers='active unspent', strings='source', groups=[
        fields(numbers='group', trees=[fields(numbers='points', strings='name', talents=[TALENT])])]),
    'legacy': fields(numbers='available total spent earned max', trees=[fields(numbers='id spent', strings='name',
                     nodes=[fields(numbers='id rank max x y needSpent spell', strings='name desc')])]),
    'legacyChallenges': fields(items=[fields(id=positive, date=positive, flags='completed wasEarnedByMe accountWide',
                                            criteriaCount=whole, criteria=[fields(i=positive, id=positive, flags='done',
                                                                                 numbers='have need')])]),
    'exploration': fields(zones=[fields(mapID=positive, artID=positive, explored=[positive])]),
    'stats': STATS,
    'pet': fields(flags='present', lastSeen={**PET, 'seenAt': NUM}, **PET),
    'auras': fields(buffs=[fields(numbers='spellID remainingSeconds', strings='name')]),
    'meta': fields(numbers='ridingRank', strings='bindLocation',
                   currencies=[fields(numbers='id quantity', strings='name')],
                   hearthCooldown=fields(numbers='remainingSeconds', flags='ready')),
    'travel': fields(options=[fields(numbers='id remainingSeconds equipCooldownSeconds reagentId reagentCount',
                                    strings='name destination useIn', flags='equipped ready', kind=choice('item', 'spell'))]),
    'repair': fields(numbers='copper missing'),
    'actionbars': fields(slots=[action_slot]),
    'macros': fields(items=[fields(numbers='id icon unresolved', strings='scope', spells=[fields(numbers='id rank')])]),
    'spellbook': fields(tabs=[fields(strings='name', spells=[fields(numbers='id rank', strings='name')])]),
    'pvp': fields(numbers='rank rankProgress weekHonor yesterdayHonor honor honorMax', strings='rankName',
                  honorableKills=fields(numbers='lifetime session yesterday week')),
    'achievements': achievements,
    'collections': fields(numbers='mounts companionPets battlePets toys'),
    'played': fields(numbers='totalSeconds levelSeconds'),
    'offers': fields(numbers='nextWeeklyReset', npcs=[fields(numbers='npc t since lvl', flags='full', q=[NUM])]),
    'auctions': fields(houses={'faction': AUCTIONS, 'neutral': AUCTIONS}),
    'auctionPending': fields(notices=[fields(numbers='item at', strings='name')],
                             owned=[fields(numbers='item quantity gross seenAt', strings='name', house=choice('faction', 'neutral'))],
                             lots=[fields(numbers='item quantity buyout at lastSeenAt', strings='name', house=choice('faction', 'neutral'))]),
    'auctionResults': fields(items=[fields(numbers='item quantity depositLost gross depositReturned cut net at deliveredAt seenListedAt pricePaid',
                                          strings='name', status=choice('expired', 'cancelled', 'sold', 'bought'),
                                          house=choice('faction', 'neutral', 'house-unknown'))],
                             pendingDeposits=[fields(numbers='item quantity gross depositReturned at', strings='name')]),
    'ah': fields(numbers='open close mapID npc', strings='zone subzone', market=choice('faction', 'neutral')),
    'ahScan': SCAN, 'ahScanNeutral': SCAN,
    'beat': fields(numbers='t'),
    'money': fields(numbers='copper'),
}

RECIPE = fields(numbers='rank max skillLine count', strings='profession',
                recipes=[fields(numbers='id item min max', strings='name', mats=[PAIR])])
LOOT = fields(numbers='id count at vendor bind', strings='name instance', origin=choice('loot', 'crafted', 'pushed'))
ENCOUNTER = fields(numbers='id difficulty size at', strings='name instance', flags='success', phase=choice('start', 'end'))
EVENTS = {
    'loot': LOOT,
    'encounter': ENCOUNTER,
    'bosskill': fields(numbers='id at', strings='name instance'),
    'moneyLoot': fields(numbers='copper at'),
    'death': fields(numbers='at'),
    'skillup': fields(numbers='skillId from to'),
}
FARM = {
    'timeline': {},
    'location': fields(strings='zone instance', numbers='mapID instanceID'),
    'equip': fields(items=[(NUM, NUM, NULL_NUM, NUM, NUM)]),
    'loot': LOOT, 'encounter': fields(strings='instance'),
    'moneyLoot': fields(numbers='copper'), 'repair': fields(numbers='copper missing'), 'death': {},
}
COMBAT = fields(numbers='id difficulty start damage petDamage deaths petDeaths ownerEvents eventTime duration',
                strings='encounter instance key', flags='petDamageObserved success',
                abilities=[fields(numbers='id damage', strings='name', flags='pet')],
                casts=fields(numbers='total perMinute petTotal idleSeconds longestGapSeconds longestGapAt',
                             activePct=NULL_NUM, abilities=[fields(numbers='id casts firstAt', strings='name')]),
                mana=fields(numbers='bucketSeconds minPct', pct=[NULL_NUM], below10At=NULL_NUM,
                            gains=fields(numbers='count total')),
                manaReason=choice('advanced_log_off', 'no_mana_samples'),
                taken=fields(numbers='total', abilities=[fields(numbers='id damage hits', strings='name')],
                             killedBy=[fields(numbers='id at', strings='name')]),
                split=fields(owner=fields(numbers='boss adds'), pet=fields(numbers='boss adds')),
                rank=fields(numbers='rank players sharePct'),
                threat=fields(numbers='maxPct aggroCount samples'),
                raid=fields(
                    players=[fields(strings='name', flags='self', numbers='damage petDamage healing overheal absorbs taken interrupts '
                                                       'dispels casts activePct',
                                    deaths=[(NULL_NUM, NUM)], takenBy=[(NUM, NUM, NUM)], interrupted=[PAIR],
                                    avoidable=[PAIR])],
                    totals=fields(numbers='damage healing overheal absorbs deaths unattributedPetDamage'),
                    abilities=[(NUM, NUM, NUM, NUM)], pace=fields(numbers='bucketSeconds', dps=[NUM]),
                    spells=[(NUM, TEXT)]))
# The addon's per-encounter threat summary before it joins the combat-log record.
THREAT = fields(numbers='id at maxPct aggroCount samples')
SOURCE = choice('savedvariables', 'general.log', 'general.log:clog', 'general.log:console', 'combatlog')
META = fields(numbers='eventTime observedAt', lineTime=NULL_NUM, source=SOURCE)
SOURCE_STATS = fields(numbers='lastLineAt gaps')
CLIENT = fields(strings='version', build=text_or_number, sinks=[choice(*SINKS)], flags='chatLogging combatLogging')


def records(rows, schemas):
    return {kind: clean for kind, value in rows.items() if kind in schemas
            and (clean := project(value, {**META, 'data': schemas[kind]})) is not DROP}


def events(rows, schemas):
    clean_rows = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get('kind'), str) or row['kind'] not in schemas:
            continue
        clean = project(row, {**META, 'kind': TEXT, 'key': TEXT, 'data': schemas[row['kind']], 'alsoSeenIn': [SOURCE]})
        if clean is DROP:
            continue
        if schemas is FARM and isinstance(row.get('recent'), dict):
            recent = events([row['recent']], EVENTS)
            if recent:
                clean['recent'] = recent[0]
        clean_rows.append(clean)
    return clean_rows


def character(value):
    out = {}
    if isinstance(value.get('sections'), dict):
        out['sections'] = records(value['sections'], SECTIONS)
    if isinstance(value.get('recipes'), dict):
        out['recipes'] = {}
        for row in value['recipes'].values():
            projected = project(row, {**META, 'data': RECIPE})
            if projected is not DROP and (name := projected.get('data', {}).get('profession')):
                out['recipes'][name] = projected
    if isinstance(value.get('unavailable'), dict):
        out['unavailable'] = {
            kind: clean for kind, row in value['unavailable'].items() if kind in SECTIONS or kind == 'recipes'
            if (clean := project(row, {**META, 'reason': choice('collector_unavailable')})) is not DROP
        }
    if isinstance(value.get('events'), list):
        out['events'] = events(value['events'], EVENTS)
    if (client := project(value.get('client'), {**META, 'data': CLIENT})) is not DROP:
        out['client'] = client
    if isinstance(value.get('errors'), list):
        out['errors'] = project(value['errors'], [{**META, 'data': {'err': choice('collector_failed')}}])
    return out


def release_version(value):
    return value if isinstance(value, str) and re.fullmatch(r'(?:[0-9]{1,4}\.){2}[0-9]{1,4}', value) else DROP


def project_upload(state):
    out = project(state, fields(numbers='version updatedAt', strings='currentCharacter', region=choice('US', 'EU', 'KR', 'TW', 'CN'),
                                heartbeat=fields(numbers='at', flags='gameRunning', companionVersion=release_version),
                                sources=fields(**dict.fromkeys(('general.log', 'combatlog'), SOURCE_STATS))))
    out['characters'] = {cid: character(value) for cid, value in state.get('characters', {}).items()
                         if isinstance(value, dict)}
    for cid, row in out['characters'].items():
        if cid != out.get('currentCharacter'):
            row.get('sections', {}).get('player', {}).get('data', {}).pop('name', None)
    for kind, key, schema in (('farm', 'events', FARM), ('combat', 'encounters', COMBAT)):
        batch = state.get(kind)
        if isinstance(batch, dict) and isinstance(batch.get(key), list) and isinstance(batch.get('id'), str):
            out[kind] = {'id': batch['id'], key: events(batch[key], schema) if kind == 'farm'
                         else project(batch[key], [schema])}
    return out


def price_series(value):
    return {key: project(series, [(NUM, NULL_NUM, NULL_NUM, NUM)]) for key, series in value.items()
            if isinstance(series, list) and re.fullmatch(r'[0-9]+', key)} if isinstance(value, dict) else DROP


def project_market(market):
    out = project(market, fields(numbers='version generation'))
    for name, schema in (
        ('scans', {'ahScan': {**META, 'data': SCAN}, 'ahScanNeutral': {**META, 'data': SCAN}}),
        ('priceHistory', {'faction': price_series, 'neutral': price_series}),
        ('historyCoverage', dict.fromkeys(('faction', 'neutral'), fields(numbers='limit wanted missingWanted'))),
    ):
        out[name] = {}
        for cid, data in market.get(name, {}).items():
            if (clean := project(data, schema)) is not DROP:
                out[name][cid] = clean
    return out
