#!/usr/bin/env python3
"""Generate Legacy challenges from 无限图鉴 wuxianwow.com and the matching client DB2 export."""

import argparse
import csv
import io
import json
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from subprocess import check_output

ROOT = Path(__file__).resolve().parents[1]
BUILD = '1.60.1.71346'
ATLAS = 'https://wuxianwow.com'
DB2 = 'https://wago.tools/db2'
REWARD = '获得1点传承点数。'
CATEGORIES = {
    '职业': 'class', '专业技能': 'profession', '地下城': 'dungeon', '团队副本': 'raid',
    'PvP › 等级': 'pvpRank', 'PvP › 声望': 'pvpReputation', 'PvP › 赛季旅程': 'fieldOfHonor', '冒险': 'adventure',
}
# The MCP listing omits duplicate_of for these pairs. The criteria labels agree,
# although the older dungeon and raid IDs can target different versions of a boss.
EXTRA_DUPLICATES = {64018: 62033, 64019: 62034, 64020: 62035, 64026: 62046,
                    64027: 62047, 64028: 62048, 64029: 62049, 64030: 684}
CLASSIC_QUEST = ('最后的奖赏', 'Saving the Best for Last')


def download(url, body=None):
    command = ['curl', '--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '30']
    if body is not None:
        command += ['--header', 'Content-Type: application/json', '--data-binary', '@-']
    return check_output([*command, url], input=body).decode('utf-8-sig')


def mcp(tool, **arguments):
    request = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
               'params': {'name': tool, 'arguments': arguments}}
    message = json.loads(download(f'{ATLAS}/mcp', json.dumps(request).encode()))
    result = json.loads(message['result']['content'][0]['text'])
    if result['outcome'] != 'ok':
        raise ValueError(f'{tool} failed for {arguments}: {result["outcome"]}')
    return result


def reward_rows(call):
    offset = 0
    while True:
        page = call('achievements', limit=100, offset=offset, include_hidden=True)
        for row in page['results']:
            if row.get('reward') == REWARD:
                yield row
        if not page['has_more']:
            return
        if not page['results']:
            raise ValueError('Achievement pagination returned an empty page before the end')
        offset += len(page['results'])


def db2(table, locale='enUS'):
    url = f'{DB2}/{table}/csv?build={BUILD}&locale={locale}'
    return {int(row['ID']): row for row in csv.DictReader(io.StringIO(download(url)))}


def build(rows, details, english, trees, quest_titles):
    by_id = {row['achievement_id']: row for row in rows}
    children = defaultdict(list)
    for row in trees.values():
        children[int(row['Parent'])].append(row)

    def leaves(tree):
        if int(tree['CriteriaID']):
            yield tree
        for child in sorted(children[int(tree['ID'])], key=lambda row: (int(row['OrderIndex']), int(row['ID']))):
            yield from leaves(child)

    groups = defaultdict(list)
    for aid, row in by_id.items():
        declared = row.get('duplicate_of')
        canonical = int(declared.split(':')[-1]) if declared else EXTRA_DUPLICATES.get(aid, aid)
        if (canonical not in by_id or by_id[canonical]['title'] != row['title']
                or [c['text'] for c in details[canonical]['criteria']] != [c['text'] for c in details[aid]['criteria']]):
            raise ValueError(f'Unverified duplicate {aid} of {canonical}')
        groups[canonical].append(aid)

    challenges = []
    for aid, ids in sorted(groups.items()):
        row, detail, en = by_id[aid], details[aid], english[aid]
        tree = trees[int(en['Criteria_tree'])]
        source_criteria = detail['criteria']
        criteria = [{'name': {'zh': source['text'], 'en': ''}, 'ids': {}} for source in source_criteria]
        for variant in sorted(ids):
            variant_tree = trees[int(english[variant]['Criteria_tree'])]
            client_criteria = list(leaves(variant_tree))
            if len(client_criteria) != len(criteria):
                raise ValueError(f'Criterion count differs on achievement {variant}')
            for criterion, client in zip(criteria, client_criteria, strict=True):
                criterion['ids'][str(variant)] = [int(client['CriteriaID']), int(client['ID'])]
                if variant == aid:
                    criterion['name']['en'] = client['Description_lang']
        for criterion, source in zip(criteria, source_criteria, strict=True):
            names = criterion['name']
            quest_id = source.get('target_id')
            if source['kind'] == '完成任务' and quest_id in quest_titles and names['zh'].startswith('完成任务 #'):
                title = quest_titles[quest_id]
                names['zh'] = f'{title} (#{quest_id})'
                if title == CLASSIC_QUEST[0]:
                    names['en'] = f'{CLASSIC_QUEST[1]} (#{quest_id})'
            if source['kind'] == '完成成就' and source.get('target_name'):
                names['zh'] = source['target_name']
                names['en'] = english[source['target_id']]['Title_lang'] or names['en']
            if not names['en']:
                goal = {'达到等级': 'level', '荣誉等级': 'PvP rank'}.get(source['kind'])
                names['en'] = f'Reach {goal} {source["amount"]}' if goal else names['zh']
        category = row['category']
        challenges.append({
            'id': aid, 'duplicateIds': sorted(i for i in ids if i != aid),
            'title': {'zh': row['title'], 'en': en['Title_lang']},
            'category': CATEGORIES.get(category, CATEGORIES.get(category.split(' › ')[0])),
            'description': {'zh': row['description'], 'en': en['Description_lang']},
            'reward': {'zh': row['reward'], 'en': en['Reward_lang']},
            'sourceUrl': row['url'], 'criteria': criteria,
            # Operator 8 is CompleteAtLeast; the other challenge roots require every criterion.
            'criteriaRequired': int(tree['Amount']) if tree['Operator'] == '8' else len(criteria),
        })
    if not challenges or any(not row['category'] or not row['title']['en'] for row in challenges):
        raise ValueError('The catalog is empty or missing categories or English titles')
    return {'clientBuild': BUILD, 'source': {'name': '无限图鉴 wuxianwow.com', 'url': f'{ATLAS}/achievements',
                                            'englishClientTables': f'{DB2}/Achievement?build={BUILD}'},
            'challenges': challenges}


def render_lua(catalog):
    lua = [f'-- 无限图鉴 wuxianwow.com: {ATLAS}/achievements (Forever {catalog["clientBuild"]}).',
           '-- Generated by tools/build_legacy_challenges.py. One row per challenge, followed by any duplicate IDs.',
           'local _, addon = ...', 'addon.legacyChallengeIDs = {']
    for row in catalog['challenges']:
        ids = ', '.join(map(str, [row['id'], *row['duplicateIds']]))
        lua.append(f'  {{ {ids} }},')
    return '\n'.join([*lua, '}', ''])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Compare fresh generation with the checked-in files.')
    args = parser.parse_args()
    if BUILD not in download(f'{ATLAS}/achievement/62033.md'):
        raise ValueError(f'无限图鉴 is no longer serving client build {BUILD}')
    rows = list(reward_rows(mcp))
    with ThreadPoolExecutor(max_workers=5) as pool:
        details = {row['achievement_id']: row for row in pool.map(
            lambda row: mcp('achievements', id=row['achievement_id']), rows)}
        quests = mcp('quests', query=details[62054]['title'], view='all', limit=100)['results']
    catalog = build(rows, details, db2('Achievement'), db2('CriteriaTree'),
                    {row['quest_id']: row['title'] for row in quests})
    outputs = {'data/legacy-challenges.json': json.dumps(catalog, ensure_ascii=False, indent=2) + '\n',
               'addon/ForeverLink/LegacyChallengeData.lua': render_lua(catalog)}
    for name, output in outputs.items():
        path = ROOT / name
        if args.check:
            if path.read_text(encoding='utf-8') != output:
                raise SystemExit(f'{name} differs from the generated catalog')
        else:
            path.write_text(output, encoding='utf-8')
    print(f'{len(catalog["challenges"])} challenges from {len(rows)} achievement records (Forever {BUILD})')


if __name__ == '__main__':
    main()
