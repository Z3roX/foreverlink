import sys
SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif"
MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
GOLD = "#c9a45c"; TEXT = "#ece5d3"; MUTED = "#9aa4b4"; BOX = "#1a2230"; INNER = "#0f141c"; RED = "#c98172"
# Update tempos: each one is a lane in the flow and a pill colour in the families.
T = {
    "L": ("#4fd1c5", "Addon events as you play", "C_Log → Logs/General.log", "1–3 s"),
    "O": ("#7aa7ff", "Panels you open", "bank · auction house · mailbox · merchant · recipes · NPC", "on open"),
    "C": ("#ef8f73", "Native combat log", "Logs/WoWCombatLog*.txt in dungeons and raids", "after pull"),
    "S": ("#e0b860", "SavedVariables", "ForeverLink, Questie, Auctionator, Journalator…", "/reload"),
    "K": ("#a98bf5", "Installed addon data", "QuestieDB, DungeonsForever suite, AtlasLoot", "catalog"),
}
# Every row traces to docs/CAPABILITIES.md. Query-time calculations (price guard, sell-through,
# flips, net worth, next steps) are tool outputs, not synced fields, and are left out.
fams = [
    ("Character & stats", [
        ("Stats & resistances", "L", "1–3 s"), ("Buffs", "L", "1–3 s"), ("Talents & dual spec", "L", "1–3 s"),
        ("Legacy tree", "L", "1–3 s"), ("Honor & PvP rank", "L", "1–3 s"), ("Bind, riding, currency", "L", "1–3 s"),
        ("Achievement & collection counts", "L", "1–3 s"), ("Played time", "O", "/played")]),
    ("Gear & durability", [
        ("Equipped items & enchants", "L", "1–3 s"), ("Durability", "L", "1–3 s"), ("Ammo & quiver stock", "L", "1–3 s"),
        ("Repair quote", "O", "merchant"), ("Item levels & BiS ranks", "K", "catalog")]),
    ("Action bars, spells & pet", [
        ("Action bar slots", "L", "1–3 s"), ("Macro spell references", "L", "1–3 s"), ("Spellbook & ranks", "L", "1–3 s"),
        ("Hunter pet", "L", "1–3 s"), ("Hunter rotations", "K", "catalog")]),
    ("Quests & chains", [
        ("Quest log & objectives", "L", "1–3 s"), ("Quests NPCs offer", "O", "NPC dialog"),
        ("Completed quests (Questie)", "S", "/reload"), ("Chains, givers & rewards", "K", "catalog")]),
    ("Reputation & attunements", [
        ("Reputation standing", "L", "1–3 s"), ("Attune progress", "S", "/reload"), ("Faction rewards & NPCs", "K", "catalog")]),
    ("Professions & recipes", [
        ("Profession ranks", "L", "1–3 s"), ("Known recipes & reagents", "O", "window open"),
        ("DungeonsForeverProf recipes", "S", "/reload"), ("Vendor price & binding", "K", "catalog")]),
    ("Bags, bank & money", [
        ("Bags & money", "L", "1–3 s"), ("Personal bank", "O", "bank open"),
        ("BagBrother inventory", "S", "/reload"), ("Syndicator bank, mail & cash", "S", "/reload")]),
    ("Auction house & prices", [
        ("Faction or neutral house", "O", "AH open"), ("Own listings", "O", "AH open"), ("Full-scan depth", "O", "AH close"),
        ("Lowest scanned prices", "O", "AH close"), ("Sales, expiries & deposits", "O", "mailbox"),
        ("Auctionator history & posts", "S", "/reload")]),
    ("Farming, loot & income", [
        ("Own item loot", "L", "1–3 s"), ("Coin loot", "L", "1–3 s"), ("Zone visits", "L", "10 s"), ("Deaths", "L", "1–3 s"),
        ("Gold ledger (Journalator)", "S", "/reload"), ("Instance runs", "S", "/reload")]),
    ("Combat & encounters", [
        ("Boss pulls & kills", "L", "1–3 s"), ("Raid lockouts", "L", "1–3 s"), ("Personal & pet damage", "C", "after pull")]),
]
cols = [[0, 1, 2], [3, 4, 5, 6], [7, 8, 9]]
N_FIELDS = sum(len(f[1]) for f in fams)
tally = {k: sum(1 for _, rows in fams for r in rows if r[1] == k) for k in T}
for _, rows in fams:
    for n, k, p in rows:
        assert len(n) <= 31 and len(p) <= 11, n

W = 1200; M = 28; G = 16
o = []; a = o.append
def esc(s): return s.replace("&", "&amp;").replace("<", "&lt;")
def t(x, y, s, size=14, fill=TEXT, weight=400, mono=False, anchor="start", extra=""):
    a(f'<text x="{x:.1f}" y="{y:.1f}" font-family="{MONO if mono else SANS}" font-size="{size}" font-weight="{weight}" fill="{fill}" text-anchor="{anchor}"{extra}>{esc(s)}</text>')
def box(x, y, w, h, stroke=GOLD, op=0.45, fill=BOX, sw=1.2, rx=12):
    a(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-opacity="{op}" stroke-width="{sw}"/>')
def pill(xr, cy, label, color, w=92, h=20):
    x = xr - w
    a(f'<rect x="{x:.1f}" y="{cy - h/2:.1f}" width="{w}" height="{h}" rx="{h/2}" fill="{color}" fill-opacity="0.14" stroke="{color}" stroke-opacity="0.75"/>')
    t(x + w/2, cy + 4.2, label, 12, color, 500, mono=True, anchor="middle")
def arrow(x1, y1, x2, y2, color, mid):
    a(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{color}" stroke-width="2" marker-end="url(#{mid})"/>')

# Layout of the family grid, computed first so the canvas height is known.
CW = (W - 2*M - 2*G) / 3
RH = 26; HEAD = 50; PADB = 12
def card_h(f): return HEAD + len(fams[f][1])*RH + PADB
col_h = [sum(card_h(f) for f in c) + G*(len(c)-1) for c in cols]
GRID_H = max(col_h)
TOP_H = 96          # headline
FLOW_Y = M + TOP_H
FLOW_H = 300
GRID_Y = FLOW_Y + FLOW_H + 22
NEVER_Y = GRID_Y + GRID_H + 52
H = NEVER_Y + 34

a(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H:.0f}" width="{W}" height="{H:.0f}" role="img" aria-labelledby="t d">')
a('<title id="t">ForeverLink data layer</title>')
lanes = "; ".join(f"{v[1]} ({v[2]}): {v[3]}" for v in T.values())
famdesc = "; ".join(f"{n}: " + ", ".join(f"{r[0]} ({r[2]})" for r in rows) for n, rows in fams)
a(f'<desc id="d">{esc(f"{len(fams)} data families, {N_FIELDS} fields. Sources: {lanes}. The companion tails the logs every 0.5 s, reads saved files every 5 minutes, keeps one character and other players only for your own group's boss fights, then serves nine read-only tools locally over stdio or from your own Cloudflare Worker. Families: {famdesc}. Never collected: game memory, input automation, chat text, other players names, GUIDs in uploads.")}</desc>')
markers = "".join(f'<marker id="m{k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1 L10,5 L0,9 z" fill="{v[0]}"/></marker>' for k, v in T.items())
a(f'<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#121822"/><stop offset="1" stop-color="#0c1017"/></linearGradient>'
  f'<marker id="mg" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1 L10,5 L0,9 z" fill="{GOLD}"/></marker>{markers}</defs>')
a(f'<rect width="{W}" height="{H:.0f}" rx="22" fill="url(#bg)"/>')
a(f'<rect x="6" y="6" width="{W-12}" height="{H-12:.0f}" rx="18" fill="none" stroke="{GOLD}" stroke-opacity="0.35"/>')

# Headline
hy = M + 48
a(f'<text x="{M+8}" y="{hy}" font-family="{SANS}" font-size="32" font-weight="700" fill="{TEXT}">'
  f'<tspan fill="{GOLD}">{len(fams)}</tspan> data families · <tspan fill="{GOLD}">{N_FIELDS}</tspan> fields</text>')
# Tempo tally on the right of the headline
tx = W - M - 8
parts = [(tally[k], T[k][3], T[k][0]) for k in "KSCOL"]
for n, label, color in parts:
    w = 92
    pill(tx, hy - 10, label, color, w)
    t(tx - w - 8, hy - 5, str(n), 16, TEXT, 700, anchor="end")
    tx -= w + 8 + 22 + 14

# Flow band
LX, LW = M, 440
CX, CWD = LX + LW + 44, 224
RX = CX + CWD + 44; RW = W - M - RX
box(LX, FLOW_Y, LW, FLOW_H, GOLD, 0.6, sw=1.5)
box(CX, FLOW_Y, CWD, FLOW_H, "#4fd1c5", 0.8, sw=1.5)
box(RX, FLOW_Y, RW, FLOW_H, GOLD, 0.6, sw=1.5)
t(LX + 20, FLOW_Y + 32, "WoW Forever", 18, TEXT, 700)
t(LX + LW - 20, FLOW_Y + 32, "_forever_ client", 12, MUTED, mono=True, anchor="end")
LANE_H, LANE_G = 44, 7
lane_y = FLOW_Y + 50
lane_mid = {}
for i, (k, (color, name, sub, label)) in enumerate(T.items()):
    y = lane_y + i*(LANE_H + LANE_G)
    a(f'<rect x="{LX+14}" y="{y}" width="{LW-28}" height="{LANE_H}" rx="8" fill="{INNER}" stroke="{color}" stroke-opacity="0.45"/>')
    a(f'<rect x="{LX+14}" y="{y}" width="4" height="{LANE_H}" rx="2" fill="{color}"/>')
    t(LX + 30, y + 19, name, 14, TEXT, 600)
    t(LX + 30, y + 36, sub, 12, MUTED, mono=(k in "LC"))
    pill(LX + LW - 24, y + 14, label, color)
    lane_mid[k] = y + LANE_H/2
    arrow(LX + LW + 4, y + LANE_H/2, CX - 4, y + LANE_H/2, color, f"m{k}")

# Companion
cx = CX + CWD/2
t(cx, FLOW_Y + 32, "Companion", 18, TEXT, 700, anchor="middle")
t(cx, FLOW_Y + 52, "live.py · snapshot.py", 11.5, MUTED, mono=True, anchor="middle")
checks = ["Tails logs every 0.5 s", "Reads saves every 5 min", "Keeps one character", "Filters other players", "GUIDs stay in memory"]
for i, s in enumerate(checks):
    y = FLOW_Y + 96 + i*38
    a(f'<path d="M{CX+22},{y-5} l4,4 l8,-8" fill="none" stroke="#4fd1c5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>')
    t(CX + 42, y, s, 13.5)

# Storage and tools
rx = RX + 18; rw = RW - 36
t(RX + 20, FLOW_Y + 32, "Storage & tools", 18, TEXT, 700)
sub_h = 62
ys = [FLOW_Y + 50, FLOW_Y + 50 + sub_h + 22]
subs = [("On this PC", "stdio", "live-state.json · latest.json", "local-mcp.mjs → Claude, Codex, Cursor"),
        ("Your Cloudflare Worker", "HTTPS", "/live ≥ 2 s apart · /snapshot ≤ 5 min", "Durable Object (SQLite) → ChatGPT")]
for y, (name, tag, l1, l2) in zip(ys, subs):
    a(f'<rect x="{rx}" y="{y}" width="{rw}" height="{sub_h}" rx="8" fill="{INNER}" stroke="{GOLD}" stroke-opacity="0.4"/>')
    t(rx + 14, y + 20, name, 14, TEXT, 600)
    t(rx + rw - 14, y + 20, tag, 11.5, GOLD, mono=True, anchor="end")
    t(rx + 14, y + 38, l1, 11.5, MUTED, mono=True)
    t(rx + 14, y + 54, l2, 11.5, MUTED)
t(rx + rw/2, ys[1] - 7, "or", 12, MUTED, anchor="middle")
for y in ys:
    a(f'<path d="M{CX+CWD+4},{FLOW_Y+FLOW_H/2:.1f} C{CX+CWD+24},{FLOW_Y+FLOW_H/2:.1f} {RX-24},{y+sub_h/2:.1f} {rx-4},{y+sub_h/2:.1f}" fill="none" stroke="{GOLD}" stroke-width="2" marker-end="url(#mg)"/>')
tools = ["character", "journal", "equipment", "economy", "activity", "readiness", "combat", "professions"]
cw_ = (rw - 3*8) / 4
ty0 = ys[1] + sub_h + 16
for i, name in enumerate(tools):
    x = rx + (i % 4)*(cw_ + 8); y = ty0 + (i // 4)*34
    a(f'<rect x="{x:.1f}" y="{y}" width="{cw_:.1f}" height="27" rx="8" fill="{INNER}" stroke="{GOLD}" stroke-opacity="0.35"/>')
    t(x + cw_/2, y + 18, name, 11.5 if len(name) < 11 else 11, TEXT, mono=True, anchor="middle")

# Families
for ci, c in enumerate(cols):
    x = M + ci*(CW + G); y = GRID_Y
    for j, f in enumerate(c):
        name, rows = fams[f]
        h = card_h(f) + (GRID_H - col_h[ci] if j == len(c) - 1 else 0)
        box(x, y, CW, h)
        t(x + 20, y + 30, name, 16.5, GOLD, 700)
        t(x + CW - 20, y + 30, str(len(rows)), 16.5, GOLD, 700, anchor="end")
        # composition bar by tempo
        bx, bw = x + 20, CW - 40
        cur = bx
        for k in "LOCSK":
            n = sum(1 for r in rows if r[1] == k)
            if n:
                seg = bw * n / len(rows)
                a(f'<rect x="{cur:.1f}" y="{y+40}" width="{max(seg-2, 2):.1f}" height="4" rx="2" fill="{T[k][0]}" fill-opacity="0.85"/>')
                cur += seg
        for i, (rn, k, label) in enumerate(rows):
            ry = y + HEAD + i*RH
            if i % 2 == 1:
                a(f'<rect x="{x+10:.1f}" y="{ry}" width="{CW-20:.1f}" height="{RH}" rx="6" fill="#ffffff" fill-opacity="0.025"/>')
            t(x + 20, ry + 17.5, rn, 14)
            pill(x + CW - 18, ry + RH/2, label, T[k][0])
        y += h + G

# Never collected
items = ["No memory reading", "No input automation", "No chat text", "No names outside your group", "No GUIDs in uploads"]
step = (W - 2*M - 16) / len(items)
for i, s in enumerate(items):
    x = M + 16 + i*step
    a(f'<g stroke="{RED}" stroke-width="1.6" stroke-linecap="round" stroke-opacity="0.85"><circle cx="{x+7:.1f}" cy="{NEVER_Y-5}" r="7" fill="none"/><path d="M{x+4:.1f},{NEVER_Y-8} l6,6 M{x+10:.1f},{NEVER_Y-8} l-6,6"/></g>')
    t(x + 22, NEVER_Y, s, 13, MUTED)
a(f'<line x1="{M+20}" y1="{NEVER_Y-28}" x2="{W-M-20}" y2="{NEVER_Y-28}" stroke="{GOLD}" stroke-opacity="0.18"/>')
a('</svg>')
open(sys.argv[1], "w").write("\n".join(o) + "\n")
print(f"{len(fams)} families, {N_FIELDS} fields, tally {tally}, height {H:.0f}")
