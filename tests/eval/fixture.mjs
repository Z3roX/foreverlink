export function fixture(now = Math.floor(Date.now() / 1000), large = false, {compact = false} = {}) {
  const id = 'f00dcafe-hunter', at = now - 60
  const ts = new Date(at * 1000).toISOString()
  const sec = data => ({eventTime: at, observedAt: at, source: 'general.log', data})
  const herb = 2453, potion = 13457
  const char = {id, level: 60, job: 'HUNTER', race: 'NightElf', faction: 'Alliance', market: 'm', copper: 1500000,
    equipment: [{slot: 2, id: 100}], questieCompleted: large ? Array.from({length: 30000}, (_, i) => i + 100000) : [],
    bags: {0: [{id: herb, count: 8}]},
    context: {money: 1500000, saved_at: {bindings: ts, attune: ts, ledger: ts},
      bindings: {[herb]: {bags: {unbound: 8}}}, ledger: {observed_from: at - 7200, entries: [
        {t: at - 100, kind: 'Questing', gold_copper: 30000}, {t: at - 90, kind: 'Repairing', gold_copper: -2000}]},
      runs: {entries: []}, attune: [{id: 'T05', name: 'Dungeon Set 2', nameZh: 'T0.5 套装', percent: 25, group: 'DUNGEON', next: []}],
      reputation: [{id: 529, name: 'Argent Dawn', value: 12000, standing: 6, min: 9000, max: 21000}]}}
  const quotes = {[herb]: {copper: 200, scanDay: ts.slice(0, 10)}}
  if (large) for (let i = 30000; i < 65000; i++) quotes[i] = {copper: i, scanDay: ts.slice(0, 10)}
  const snapshot = {version: 1, generation: now, savedUTC: {'f00dcafe-BagBrother': ts}, characters: [char],
    goals: {gold_target_copper: 9000000, priorities: ['gold', 'gear'], raid_dates: [{date: ts.slice(0, 10), instance: 'Barrow Deeps'}]},
    markets: {m: quotes}, auctionItems: {vendor: {[herb]: [20, null, 0], [potion]: [25, null, 0], 101: [10, null, 2]},
      itemNames: {[herb]: 'Bruiseweed', [potion]: 'Greater Fire Protection Potion', 101: 'New Necklace'},
      itemNamesZh: {[herb]: '跌打草', [potion]: '强效火焰防护药水', 101: '新项链'}},
    knowledge: {spells: [{ids: [75], name: 'Auto Shot', nameZh: '自动射击'}, {ids: [3044, 14281], name: 'Arcane Shot', nameZh: '奥术射击'}],
      rotations: {mm: [75, 3044]}, raids: {MoltenCore: {items: [101, 16665]}}, ranks: {4: {points: 1200, cumulative: 3900}},
      sources: {DungeonsForeverClass: {'Data_ClassCombat.lua': ts}}}}
  const sections = {
    player: sec({class: 'HUNTER', level: 60, zone: 'Winterspring', money: 1500000}),
    bags: sec({money: 1500000, items: [[herb, 8], [potion, 1]], ammo: {id: 3030, count: 400}}),
    equip: sec({items: [[2, 100, {cur: 15, max: 40}]]}), stats: sec({resistances: {fire: 55}}),
    pet: sec({present: true, happiness: 2}), auras: sec({buffs: []}), pvp: sec({rank: 3, rankProgress: 0.4}),
    actionbars: sec({slots: [{slot: 1, id: 3044, type: 'spell', name: 'Arcane Shot'}]}),
    spellbook: sec({tabs: [{name: 'Marksmanship', spells: [{id: 75, name: 'Auto Shot'}, {id: 14281, name: 'Arcane Shot', rank: 2}]}]}),
    macros: sec({items: []}), quests: sec({count: 1, quests: [{id: 90001, title: 'Rescue at Blackmaw', complete: true, rewardMoney: 2500, objectives: []}]}),
    rep: sec({factions: [{id: 529, name: 'Argent Dawn', value: 12000, standing: 6, min: 9000, max: 21000},
      {id: 90002, name: 'The Watchers', value: 4500, standing: 5, label: 'Friendly'}]}),
    auctions: sec({houses: {faction: {at, items: [{item: 2453, quantity: 3, buyout: 610, unitBuyout: 203}]}}}),
  }
  if (compact) {
    sections.bank = sec({items: [[herb, 6]]})
    sections.mail = sec({mails: [{days: 7, items: [[herb, 4]]}]})
    Object.assign(sections.stats.data, {rangedCrit: 19.25, hitModifier: 3, ratingBonus: {rangedHit: 1.5}, itemHitPercent: 2})
  }
  const scan = sec({at, market: 'faction', items: [[herb, 200, 10, 10, 200, [[200, 10]]], [potion, 300, 10, 10, 300, [[300, 10]]], [101, 100000, 1, 1, 100000, [[100000, 1]]]]})
  const recipes = {Alchemy: sec({profession: 'Alchemy', recipes: [{id: 17574, name: 'Greater Fire Protection Potion', item: potion, min: 1, max: 1, mats: [[herb, 2]]}]})}
  const live = {version: 1, updatedAt: now, currentCharacter: id, heartbeat: {at: now, gameRunning: true},
    characters: {[id]: {sections, recipes, events: [], unavailable: {}}}, farm: {id, events: [
      {key: 'zone', kind: 'location', eventTime: at - 1800, data: {zone: 'Winterspring', mapID: 1452}},
      ...[1800, 1260, 720, 180, 0].map((offset, i) => ({key: 'loot:' + i, kind: 'moneyLoot', eventTime: at - offset, data: {copper: 20000}})),
    ]}, combat: {id, encounters: [{key: '1:9:111', id: 1, eventTime: at, duration: 60, damage: 12000, petDamage: 3000, deaths: 1,
      encounter: 'Synthetic Guardian', instance: 'Barrow Deeps', abilities: [{id: 75, name: 'Auto Shot', damage: 12000}]}]}}
  const quests = {90001: {n: 'Rescue at Blackmaw', zn: '黑喉要塞救援', l: 60, s: {npc: [1]}, f: {npc: [1]}}}
  const items = {}, gearItems = {100: ['旧项链', 2, 45, 40, 4, 0, 'Neck', '', 0, 0],
    101: ['新项链', 3, 60, 58, 4, 0, 'Neck', '首领掉落|Blackmaw Hold', 0, 0],
    102: ['猎人饰品', 3, 58, 58, 4, 0, 'Trinket', '首领掉落|Blackmaw Hold', 0, 0]}
  if (large) for (let i = 30000; i < 50000; i++) {
    quests[i] = {n: 'Synthetic quest ' + i, l: 60, s: {npc: [1]}, f: {npc: [1]}}
    items[i] = {n: 'Synthetic item ' + i, zn: '测试物品 ' + i}
    gearItems[i] = ['测试装备 ' + i, 2, 20, 18, 4, 0, 'Chest', '', 0, 0]
  }
  const db = {as_of: ts, quests, items, objects: {}, npcs: {1: {n: 'Synthetic Scout', zn: '斥候', at: ['Blackrock Mountain', 40, 43]}},
    gear: {version: 1, as_of: ts, items: gearItems, rank: {hunter: {mm: {neck: [[101, 1]], trinket: [[102, 1]]}}}}}
  return {id, snapshot, live, db, market: {version: 1, scans: {[id]: {ahScan: scan}}, priceHistory: {}}}
}
