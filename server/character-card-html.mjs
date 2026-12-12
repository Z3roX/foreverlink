export const cardHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ForeverLink character card</title>
  <style>
    :root { color-scheme: dark; font: 15px/1.5 system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #f4ead6; }
    main { overflow: hidden; border: 1px solid #7e633e; border-radius: 16px;
      background: radial-gradient(ellipse at 12% 0, #3b2a1c 0, transparent 65%), #191512; }
    header, section { padding: 16px clamp(14px, 5vw, 28px); }
    section { border-top: 1px solid #51402d; }
    h1, h2, p, dl, ul { margin: 0; }
    h1, h2 { color: #f1cc82; font-family: Georgia, serif; font-weight: 600; line-height: 1.15; }
    h1 { font-size: clamp(1.45rem, 7vw, 2.1rem); overflow-wrap: anywhere; }
    h2 { font-size: 1.12rem; margin-bottom: 10px; }
    .identity { color: #dbcbb1; margin-top: 4px; overflow-wrap: anywhere; }
    .demo { color: #e7bc70; font-size: .81rem; margin-top: 6px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 110px), 1fr));
      gap: 8px; margin-top: 14px; }
    .stats div { border: 1px solid #644b30; background: #201a14; border-radius: 8px; padding: 6px 10px; }
    dt, .muted { color: #c6b79d; font-size: .85rem; }
    dd { margin: 0; font-weight: 650; font-variant-numeric: tabular-nums; }
    ul { padding: 0; list-style: none; }
    .rows li { display: flex; gap: 10px; align-items: baseline; justify-content: space-between; padding: 5px 0; }
    .rows li + li { border-top: 1px solid #403226; }
    .rows span:first-child { min-width: 0; overflow-wrap: anywhere; }
    .rows span:last-child { flex: 0 1 auto; text-align: end; }
    [data-quality="0"] { color: #bcb4a8; }
    [data-quality="2"], .pass { color: #9fddab; }
    [data-quality="3"] { color: #87c3ff; }
    [data-quality="4"] { color: #d6a8fa; }
    [data-quality="5"], [data-quality="6"] { color: #ffc080; }
    .fail { color: #ffac99; }
    .resistances { display: grid; grid-template-columns: repeat(auto-fit, minmax(72px, 1fr)); gap: 8px; }
  </style>
</head>
<body>
  <main id="card" aria-live="polite"><header><p class="muted">Waiting for ForeverLink character data…</p></header></main>
  <script>
    const root = document.getElementById('card');
    const number = new Intl.NumberFormat('en', {maximumFractionDigits: 2});
    const gold = new Intl.NumberFormat('en', {minimumFractionDigits: 2, maximumFractionDigits: 2});
    const label = value => typeof value === 'string' ? value.replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase().replaceAll('_', ' ').replace(/(^| )([a-z])/g, (_, space, initial) => space + initial.toUpperCase()) : '';
    const el = (tag, text, className) => {
      const node = document.createElement(tag);
      if (text != null) node.textContent = text;
      if (className) node.className = className;
      return node;
    };
    const fact = (caption, value) => {
      const node = el('div');
      node.append(el('dt', caption), el('dd', value));
      return node;
    };
    const section = (title, body) => {
      const node = el('section');
      node.append(el('h2', title), body);
      return node;
    };
    const shown = (value, formatter = number) => Number.isFinite(value) ? formatter.format(value) : 'Unknown';
    const pass = new Set(['ready', 'not_required', 'not_applicable']);
    const fail = new Set(['needs_level', 'missing_item', 'repair', 'empty', 'call_pet', 'feed_pet', 'missing_fire_resistance']);
    const checks = {level: 'Level', attunement: 'Attunement', durability: 'Durability',
      ammo: 'Ammunition', pet: 'Pet', hit: 'Hit', fire_resistance: 'Fire resistance'};
    let initialized = false;
    let reportedHeight = 0;
    const send = (method, params = {}) => window.parent.postMessage({jsonrpc: '2.0', method, params}, '*');
    function notifySize() {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height === reportedHeight) return;
      if (initialized) send('ui/notifications/size-changed', {height});
      else if (window.openai?.notifyIntrinsicHeight) window.openai.notifyIntrinsicHeight(height);
      else return;
      reportedHeight = height;
    }
    function render(output) {
      const card = output?.card;
      if (!card) {
        // A cached tool list can attach this card to a tool that no longer sends one: collapse instead of waiting.
        if (output) { root.replaceChildren(); notifySize(); }
        return;
      }
      const header = el('header');
      const identity = [card.level == null ? null : 'Level ' + card.level, label(card.race), label(card.class)].filter(Boolean);
      header.append(el('h1', card.name || 'Character'));
      if (identity.length) header.append(el('p', identity.join(' · '), 'identity'));
      if (output.demo) header.append(el('p', 'Sample character', 'demo'));
      const stats = el('dl', null, 'stats');
      stats.append(fact('Avg. known item level', shown(card.itemLevel)),
        fact('Gold', Number.isFinite(card.copper) ? shown(card.copper / 10000, gold) + ' g' : 'Unknown'));
      header.append(stats);
      root.replaceChildren(header);
      if (card.raid) {
        const title = card.raid.name ? card.raid.name + ' readiness' : 'Raid readiness';
        const rows = el('ul', null, 'rows');
        for (const row of card.raid.checklist) {
          const li = el('li');
          const status = row.status === 'missing_fire_resistance' ? 'Fix before raid'
            : pass.has(row.status) ? 'Pass' : fail.has(row.status) ? 'Fail' : label(row.status);
          const detail = row.detail || (fail.has(row.status) ? label(row.status) : '');
          const result = [status, detail].filter(Boolean).join(' · ');
          li.append(el('span', checks[row.check] || label(row.check)),
            el('span', result, pass.has(row.status) ? 'pass' : fail.has(row.status) ? 'fail' : 'muted'));
          rows.append(li);
        }
        root.append(section(title, rows.childElementCount ? rows : el('p', 'No readiness checks available.', 'muted')));
      }
      const equipment = el('ul', null, 'rows');
      for (const item of card.equipment) {
        const li = el('li');
        const name = el('span', item.name);
        if (item.quality != null) name.dataset.quality = item.quality;
        li.append(name, el('span', item.itemLevel == null ? 'Unknown item level' : 'ilvl ' + shown(item.itemLevel), 'muted'));
        equipment.append(li);
      }
      root.append(section('Top equipped items', equipment.childElementCount ? equipment : el('p', 'No equipped items observed.', 'muted')));
      const resistances = el('dl', null, 'resistances');
      for (const [type, value] of Object.entries(card.resistances)) resistances.append(fact(label(type), shown(value)));
      root.append(section('Resistances', resistances.childElementCount ? resistances : el('p', 'No resistances observed.', 'muted')));
      notifySize();
    }

    const renderOpenAI = () => render(window.openai?.toolOutput);
    window.addEventListener('openai:set_globals', event => render(event.detail?.globals?.toolOutput ?? window.openai?.toolOutput));
    renderOpenAI();
    new ResizeObserver(notifySize).observe(root);

    if (window.parent !== window) {
      window.addEventListener('message', event => {
        const data = event.data;
        if (event.source !== window.parent || data?.jsonrpc !== '2.0') return;
        if (!initialized && data.id === 1 && data.result?.protocolVersion) {
          initialized = true;
          reportedHeight = 0;
          send('ui/notifications/initialized');
          notifySize();
        } else if (initialized && data.method === 'ui/notifications/tool-result') {
          render(data.params?.structuredContent);
        } else if (initialized && data.method === 'ui/resource-teardown' && data.id != null) {
          window.parent.postMessage({jsonrpc: '2.0', id: data.id, result: {}}, '*');
        }
      });
      window.parent.postMessage({jsonrpc: '2.0', id: 1, method: 'ui/initialize',
        params: {appInfo: {name: 'ForeverLink', version: '1.0.0'}, appCapabilities: {}, protocolVersion: '2026-01-26'}}, '*');
    }
  </script>
</body>
</html>`
