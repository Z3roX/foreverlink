import re,json,datetime as dt,hashlib
from pathlib import Path
from optional_cbor import cbor2
from character_context import character_matches, number, realm_key, text, load_goals, owner_instance_observations, read_character_context, read_static
from knowledge_index import read_knowledge
from questdb import item_catalog_names
from name_catalog import locale_names
from forever_config import DEFAULT_CONFIG, REPO_ROOT, discover, identity, load_config, saved_body, saved_records
def parse(b, *, single_table=False):
 t=iter(x for x in re.findall(rb'"(?:\\.|[^"\\])*"|--[^\n]*|[\w.+-]+|[^\s]',b,re.S) if not x.startswith(b'--'))
 def advance():
  try:return next(t)
  except StopIteration as e:raise ValueError('incomplete Lua table') from e
 def val(x):
  if x==b'{':
   d={};i=1;x=advance()
   while x!=b'}':
    if x==b'[':
     k=val(advance())
     if type(k) not in (str,int,float) or advance()!=b']' or advance()!=b'=':raise ValueError('unsupported Lua key')
     x=advance()
    elif re.fullmatch(rb'[A-Za-z_]\w*',x) and x not in (b'true',b'false',b'nil'):
     k=x.decode()
     if advance()!=b'=':raise ValueError()
     x=advance()
    else:k=i;i+=1
    d[k]=val(x);x=advance()
    if x in (b',',b';'):x=advance()
   return d
  if x.startswith(b'"'):return re.sub(rb'\\(\d{1,3}|.)',lambda m:bytes([int(m[1])]) if m[1].isdigit() else {b'n':b'\n',b'r':b'\r',b't':b'\t',b'\n':b'\n'}.get(m[1],m[1]),x[1:-1],flags=re.S).decode('latin1')
  if x in (b'true',b'false',b'nil'):return {b'true':True,b'false':False,b'nil':None}[x]
  return float(x) if b'.' in x or b'e' in x.lower() else int(x)
 if single_table:return val(advance())
 d={}
 for x in t:
  if advance()!=b'=':raise ValueError()
  d[x.decode()]=val(advance())
 return d
def read_saved(p, *, strict=False):
    """Read a save without accepting links in the WoW account subtree."""
    from helper_mark import redirected

    root = next((parent for parent in p.parents if parent.name == 'WTF'), None)
    components = (p, *p.parents) if root is not None else (p,)
    for component in components:
        try:
            if redirected(component.lstat()):
                raise PermissionError('A WoW save path contains a filesystem redirect.')
        except FileNotFoundError:
            return {}
        if component == root:
            break
    return read(p, strict=strict)


def read(p, *, strict=False):
    try:
        return parse(p.read_bytes())
    except FileNotFoundError:
        return {}
    except ValueError:
        if strict:
            raise ValueError('A required save is incomplete or has an unsupported format.') from None
        return {}


def unpack(v):
 if isinstance(v,str):v=cbor2.loads(v.encode('latin1')) if cbor2 else {}
 if isinstance(v,dict) and v.get('serialized'):
  return {k:w for i,s in v.items() if isinstance(i,int) for k,w in unpack(s).items()}
 return v
def items(d):
 out=[]
 for slot,s in d.items():
  m=re.fullmatch(r'(\d+)(?::[\d:-]*)?(?:;(\d+))?',str(s))
  if m and isinstance(slot,int):
   row=dict(slot=slot,id=int(m[1]),count=int(m[2] or 1))
   # BagBrother may collapse short links to a bare item ID, losing the enchant field.
   fields=m[0].split(';',1)[0].split(':')
   if len(fields)>1 and (not fields[1] or fields[1].isdigit()):
    row['enchant']=int(fields[1] or 0) or None
   if len(fields)>6 and re.fullmatch(r'-?\d+', fields[6]) and int(fields[6]):
    row['suffixID']=int(fields[6])
   out.append(row)
  elif type(slot) is int and s is not None:out.append(dict(slot=slot,id=None,count=None,why='Unsupported item representation'))
 return out
def item_facts(path):
 # DungeonsForeverProf item table: vendor sell price, vendor buy price (only vendor-sold items carry one), bind type (1 = bind on pickup).
 out={}
 if not path.exists():return out
 for i,body in re.findall(r'^\s*\[(\d+)\] = \{([^{}]*sellPriceCopper[^{}]*)\}',path.read_text(encoding='utf-8',errors='replace'),re.M):
  f=dict((k,int(v)) for k,v in re.findall(r'(\w+) = (-?\d+)',body))
  out[int(i)]=[f.get('sellPriceCopper',0),f.get('buyPriceCopper'),f.get('bindType')]
 return out
def ah_scan(db,faction):
 # Price rows are [lowest, units at lowest, total units, reference, optional depth].
 best=None
 for k,v in db.get('prof',{}).get('auctionFullScans',{}).items():
  if isinstance(v,dict) and str(k).endswith(':'+faction) and v.get('c') and (best is None or v.get('completedAt',0)>best.get('completedAt',0)):best=v
 if not best:return None
 prices={}
 for src in (best.get('ref',{}),best.get('items',{})):
  for i,r in src.items():
   if type(i)!=int or not isinstance(r,dict) or type(r.get('p'))!=int or r['p']<=0:continue
   depth=[]
   for j in range(1,6):
    level=r['d'].get(j) if isinstance(r.get('d'),dict) else None
    if not isinstance(level,dict) or not all(type(level.get(n))==int and level[n]>0 for n in (1,2)):break
    depth.append([level[1],level[2]])
   q=r.get('q') if type(r.get('q'))==int else None
   prices[i]=[*depth[0],q,r['p'],depth] if depth else [None,None,q,r['p']]
 return dict(at=best.get('completedAt'),prices=prices)

HISTORY_ITEMS=3000  # Auctionator daily series uploaded per market, bags and recipe items first (about 100 bytes each)
CACHE = REPO_ROOT / 'ah-scans.json'
def load_cache(path=None):
 # Full scans kept per auction house between runs; JSON turns item ids into strings, so turn them back.
 path=path or CACHE
 try:
  c=json.loads(path.read_text())
  if not isinstance(c,dict):return {}
  for k,slot in c.items():
   if not isinstance(slot,dict):raise ValueError('invalid market slot')
   if k=='known':continue
   for sc in slot.values():
    if not isinstance(sc,dict) or type(sc.get('at')) is not int:raise ValueError('invalid market scan')
    sc['prices']={int(i):([None,None,v[1],v[0]] if len(v)==2 else v) for i,v in sc['prices'].items()
                  if isinstance(v,list) and len(v) in (2,4,5)}
  return c
 except (OSError,ValueError,TypeError,AttributeError,KeyError):return {}
def save_cache(c,path=None):
 path=path or CACHE;tmp=path.with_suffix('.tmp')
 tmp.write_text(json.dumps(c,separators=(',',':')));tmp.replace(path)
def visits(fl):
 # Auction house visits ForeverLink recorded: [{market: faction|neutral, open, close}].
 v=fl.get('ahVisits') or {}
 return [x for _,x in sorted(v.items()) if isinstance(x,dict)] if isinstance(v,dict) else []
def scan_market(at,vs,known=None):
 # Explicit labels override visits. Overlapping visits must agree about the house.
 label=(known or {}).get(str(at))
 if label in ('faction','neutral'):return label
 houses=set()
 for v in vs:
  o=v.get('open') or 0;c=v.get('close') or o+4*3600
  if o-60<=at<=c+120 and v.get('market') in ('faction','neutral'):houses.add(v['market'])
 return houses.pop() if len(houses)==1 else 'house-unknown'
def ah_scans(db,faction,vs,cache,key):
 # Newest faction and neutral full scans. DungeonsForeverProf keeps one scan per faction and files a
 # neutral scan under the player's faction, replacing the faction scan, so the cache keeps each house.
 slot=cache.setdefault(key,{});cur=ah_scan(db,faction);known=cache.get('known',{})
 for m in ('faction','neutral'):
  cached=slot.get(m)
  if cached and cached.get('house')!=m:
   if scan_market(cached.get('at') or 0,vs,known)==m:cached['house']=m
   else:del slot[m]
 if cur and cur.get('at'):
  m=scan_market(cur['at'],vs,known)
  if m!='house-unknown' and (slot.get(m) or {}).get('at',0)<=cur['at']:slot[m]={**cur,'house':m}
 return slot.get('faction'),slot.get('neutral')
def talent_trees(path):
 # Class talent trees from DungeonsForeverClass: which tree each talent name belongs to, with row and column.
 out={};cls=None
 if not path.exists():return out
 for line in path.read_text(encoding='utf-8',errors='replace').splitlines():
  m=re.match(r'^    ([A-Z]+) = \{',line)
  if m:cls=out.setdefault(m[1],[]);continue
  m=re.match(r'^        \{ name = "([^"]+)", nameEn = "([^"]+)"',line)
  if m and cls is not None:cls.append(dict(name=m[1],nameEn=m[2],nodes={}));continue
  m=re.match(r'^\s+\{ n = "([^"]+)", max = (\d+), row = (\d+), col = (\d+)',line)
  if m and cls:cls[-1]['nodes'][m[1]]=[int(m[3]),int(m[4]),int(m[2])]
 return out
def auctionator_history(h,a,today):
 # Auctionator day zero is 2020-01-01; use Unix UTC days in the upload.
 # Empty Lua tables decode as lists.
 amounts={int(k):v for k,v in a.items()} if isinstance(a,dict) else {}
 return sorted([day,p,None,amounts.get(day-18262)] for k,p in (h.items() if isinstance(h,dict) else ())
               if today-59 <= (day:=int(k)+18262) <= today and type(p)==int and p>0)

def auctionator_postings(history, now):
 # Keep base item keys only. Auctionator also writes variant keys for the same post.
 postings={}
 history=unpack(history)
 if not isinstance(history,dict):return postings
 for key,rows in history.items():
  if not str(key).isdigit() or not isinstance(rows,dict):continue
  entries=[]
  for row in rows.values():
   if not isinstance(row,dict):continue
   at,price,quantity=(row.get(k) for k in ('time','price','quantity'))
   if all(type(n)==int for n in (at,price,quantity)) and now-30*86400<=at<=now and price>=0 and quantity>0:
    entries.append([at,price,quantity])
  if entries:postings[int(key)]=sorted(entries)
 return postings

def saved_recipes(db,names,who,facts=None,zh=None):
 zh=zh or {'spell':{},'item':{},'profession':{}}
 # Learned recipes per profession from DungeonsForeverProf, captured when each profession window was opened.
 guids=[g for g,c in db.get('chars',{}).items() if isinstance(c,dict) and c.get('name')==who[0] and c.get('class')==who[1]]
 if len(guids)!=1:return None
 cl=db.get('client',{}).get(guids[0],{});recs=cl.get('recipes',{});profs={};items=set()
 for slug,ros in cl.get('recipeRosters',{}).items():
  if not isinstance(ros,dict):continue
  learned=[]
  for sid in sorted(k for k in ros.get('ids',{}) if isinstance(k,int)):
   r=recs.get(sid)
   if not isinstance(r,dict) or not r.get('learned'):continue
   # Keep every reagent; an unreadable count becomes 0 (unknown) instead of dropping the reagent.
   mats=[[m[1],m[2] if type(m.get(2)) is int and m[2]>0 else 0] for m in (r.get('mats') or {}).values() if isinstance(m,dict) and type(m.get(1)) is int]
   items.update([r.get('item')]+[m[0] for m in mats])
   learned.append(dict(spell=sid,name=names['spell'].get(sid),nameZh=zh['spell'].get(sid),item=r.get('item'),min=r.get('outputMin'),max=r.get('outputMax',r.get('outputMin')),mats=mats))
  profs[slug]=dict(name=names['profession'].get(slug,slug.replace('-',' ').title()),nameZh=zh['profession'].get(slug),observedAt=ros.get('observedAt'),complete=ros.get('complete') is True,learnedCount=len(learned),windowCount=len(ros.get('ids',{})),recipes=learned)
 items={i for i in items if isinstance(i,int)};facts=facts or {}
 extra=dict(vendor={i:facts[i] for i in sorted(items) if i in facts})
 extra['itemNamesZh']={i:zh['item'][i] for i in sorted(items) if i in zh['item']}
 return dict(source='DungeonsForeverProf SavedVariables',professions=profs,**extra,itemNames={i:names['item'][i] for i in sorted(x for x in items if isinstance(x,int)) if i in names['item']})

def saved_readiness(addon, player):
    records = saved_records(addon)
    captures = {}
    for kind in ('equip', 'pet', 'stats'):
        entry = records.get(kind)
        if not isinstance(entry, dict) or not character_matches(entry.get('owner'), player.name, player.realm):
            continue
        event_time, data = number(entry.get('t')), saved_body(entry)
        if event_time > 0 and data:
            captures[kind] = {'eventTime': event_time, 'data': data}
    return captures


def snapshot(config=None, player=None):
    config = config or load_config()
    player = player or discover(config)
    saved_dir = player.saved
    addons = config.game / 'Interface/AddOns'
    saved = {}
    alias = player.id.split('-')[0] + '-'
    now = int(dt.datetime.now(dt.timezone.utc).timestamp())
    today = now // 86400

    def load(name, key=None):
        path = saved_dir / (name + '.lua')
        if path.exists():
            saved[alias + name] = dt.datetime.fromtimestamp(path.stat().st_mtime, dt.timezone.utc).isoformat()
        data = read_saved(path, strict=name in ('BagBrother', 'ForeverLink'))
        return data if key is None else data.get(key, {})

    bags_by_realm = load('BagBrother', 'BrotherBags')
    q = load('Questie', 'QuestieConfig').get('char', {})
    auctionator = load('Auctionator')
    a = auctionator.get('AUCTIONATOR_PRICE_DATABASE') or {}
    dfp = load('DungeonsForeverProf', 'DungeonsForeverProfDB')
    prof_dir = addons / 'DungeonsForeverProf/Data'
    names = locale_names(prof_dir / 'Locales/enUS.lua')
    zh = locale_names(prof_dir / 'Locales/zhCN.lua')
    facts = item_facts(prof_dir / 'Entities.lua')
    forever = load('ForeverLink')
    vs = visits(forever.get('ForeverLinkDB', {}))
    saved_characters = next((rows for bucket, rows in bags_by_realm.items()
                             if str(text(bucket)) == player.bucket and isinstance(rows, dict)), {})
    c = next((row for key, row in saved_characters.items() if text(key) == player.key and isinstance(row, dict)), {})
    job = c.get('class') or player.info.get('class')
    faction = {True: 'Alliance', False: 'Horde'}.get(c.get('faction'), player.info.get('faction'))
    if faction not in ('Alliance', 'Horde'):
        faction = None
    scans = {}
    cache_path = config.state_dir / 'ah-scans.json'
    if dfp and faction:
        cache = load_cache(cache_path)
        before = json.dumps(cache, sort_keys=True)
        faction_scan, neutral_scan = ah_scans(dfp, faction, vs, cache, alias + faction)
        scans[alias + faction] = dict(faction=faction_scan, neutral=neutral_scan)
        if json.dumps(cache, sort_keys=True) != before:
            config.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            save_cache(cache, cache_path)
    market_names = [player.bucket + ' ' + (faction or ''), player.realm + ' ' + (faction or '')]
    market_keys = {text(key): key for key in a}
    market = next((market_keys[name] for name in market_names if name in market_keys), None)
    mid = alias + hashlib.sha256(market.encode()).hexdigest()[:8] if market else None
    prices, history = {}, {}
    market_data = (unpack(a[market]) or {}) if market else {}
    for key, row in market_data.items():
        key = key.decode() if isinstance(key, bytes) else str(key)
        if not re.fullmatch('(?:gr:)?[0-9:]+', key):
            continue
        row = unpack(row) or {}
        price = row.get(b'm', row.get('m'))
        daily = row.get(b'h', row.get('h', {}))
        if key.isdigit() and daily:
            series = auctionator_history(daily, row.get(b'a', row.get('a', {})), today)
            if series:
                history[int(key)] = series
        if type(price) is int and price > 0:
            day = max(map(int, daily), default=None)
            prices[key] = dict(copper=price,
                               scanDay=str(dt.date(2020, 1, 1) + dt.timedelta(days=day)) if day is not None else None)
    scoped_questie = realm_key(player.bucket) == realm_key(player.realm)
    done = next((row['complete'] for key, row in q.items()
                 if (text(key) == player.key or character_matches(key, player.name, player.realm, scoped=scoped_questie))
                 and isinstance(row, dict) and row.get('complete') is not None), None)
    recipes = saved_recipes(dfp, names, (player.name, job), facts, zh) if dfp and job else None
    # Classic Era saves the bank container -1 with bank bags 5..11. Forever has no -1: container 5 is the
    # reagent bag and the bank is saved as character bank tabs from 6 up.
    tabbed = -1 not in c
    last_bag = 5 if tabbed else 4
    bags = {slot: items(row.get('items', {})) for slot, row in c.items()
            if isinstance(slot, int) and 0 <= slot <= last_bag and isinstance(row, dict)}
    bank = {slot: items(row['items']) for slot, row in c.items()
            if type(slot) is int and (slot >= 6 if tabbed else slot == -1 or 5 <= slot <= 11)
            and isinstance(row, dict) and isinstance(row.get('items'), dict)}
    wanted = {int(item) for item in (recipes or {}).get('vendor', {})}
    wanted.update(row['id'] for bag in bags.values() for row in bag)
    cash = c.get('money', player.info.get('money'))
    character = dict(
        id=player.id, name=player.name, job=job, level=c.get('level', player.info.get('level')),
        copper=cash if type(cash) is int and cash >= 0 else None,
        race=c.get('race', player.info.get('race')), faction=faction,
        equipment=items(c.get('equip', {})), bags=bags,
        questieCompleted=sorted(key for key, value in done.items() if value is True and isinstance(key, int))
        if done is not None else None,
        savedRecipes=recipes, market=mid, auctionMarket=alias + faction if faction else None, postingAccount=alias,
    )
    if bank:
        character['bank'] = bank
    readiness = saved_readiness(forever, player)
    if character['copper'] is not None:
        if 'money' in c:
            at = number(c.get('lastUpdate'))
            character.update(cashSource='SavedVariables:BagBrother',
                             cashAt=dt.datetime.fromtimestamp(at, dt.timezone.utc).isoformat()
                             if 0 < at <= now + 60 else saved.get(alias + 'BagBrother'))
        else:
            # Use the selected character's cached player record, never the BagBrother file time.
            character['cashSource'] = 'SavedVariables:ForeverLink identity'
            recorded, at = identity(saved_dir, lambda _: forever)
            if recorded and recorded.get('money') == cash and player.matches(recorded['name'], recorded['realm']) and 0 < at <= now + 60:
                character['cashAt'] = dt.datetime.fromtimestamp(at, dt.timezone.utc).isoformat()
    if readiness:
        character['readiness'] = readiness
    if faction:
        observations = owner_instance_observations(config.state_dir / 'live-state.json', player.id)
        character['context'] = read_character_context(
            saved_dir, addons, read_saved, player.bucket, faction, now, character['questieCompleted'],
            observations, job=job, level=character['level'], name=player.name, realm_name=player.realm,
        )
    selected = sorted(history, key=lambda item: (item not in wanted, item))[:HISTORY_ITEMS]
    talents = talent_trees(addons / 'DungeonsForeverClass/Core/Data/Data_TalentTrees.lua')
    data = read_static(addons, parse, zh['item'])
    data['knowledge'] = read_knowledge(addons, parse)
    reward_items = {item for row in data['quest_rewards'].values() for item in row['items']}
    equipped_items = {row['id'] for row in character['equipment'] if row['id'] is not None}
    inventory_items = {row['id'] for container in (*bags.values(), *bank.values())
                       for row in container if row['id'] is not None}
    missing_names = {item for item in reward_items | equipped_items | inventory_items
                     if item not in names['item'] or item not in zh['item']}
    catalog_en, catalog_zh = item_catalog_names(missing_names, addons=addons)
    for item, name in catalog_en.items():
        names['item'].setdefault(item, name)
    for item, name in catalog_zh.items():
        zh['item'].setdefault(item, name)
    goals = load_goals(config.goals or DEFAULT_CONFIG.with_name('goals.json'))
    if goals is not None:
        data['goals'] = goals
    return dict(
        **data, region=player.region, savedUTC=saved, characters=[character], markets={mid: prices} if mid else {},
        auctionScans=scans, auctionHistory={mid: {item: history[item] for item in selected}} if mid else {},
        auctionPostings={alias: auctionator_postings(auctionator.get('AUCTIONATOR_POSTING_HISTORY', {}), now)},
        auctionItems=dict(vendor=facts, itemNames=names['item'], itemNamesZh=zh['item']),
        talentTrees={job: talents[job]} if job in talents else {},
    )


def main():
    import argparse
    import os
    from state_files import write_json

    parser = argparse.ArgumentParser(description='Read the selected character’s saved addon data.')
    parser.add_argument('--config', type=Path, default=DEFAULT_CONFIG)
    parser.add_argument('--local', action='store_true', help='Write latest.json to the private local state directory')
    args = parser.parse_args()
    os.umask(0o077)
    config = load_config(args.config, local=args.local)
    data = snapshot(config)
    if args.local:
        write_json(config.state_dir / 'latest.json', data)
        print('Saved snapshot written locally')
    else:
        print(json.dumps(data, indent=2))


if __name__ == '__main__':
    main()
