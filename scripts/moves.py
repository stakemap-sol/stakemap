#!/usr/bin/env python3
"""The moves of stake as files: events/latest.json and events/by-group/<GROUP>.json.

The same as scripts/moves.mjs for a server without Node (Python 3.8+, standard
library only). The rule of a move is cvStakeMoves in stake-dashboard.js; when it
changes there, it changes here, and scripts/same_files.py compares the two.

  python3 moves.py <folder with validators/*.json> <live.json> <out folder>

Run it once per epoch, after the history of the epoch that has just ended is
built. The live file adds the current epoch: what was ordered in the last epoch
is active from this one on. Nothing is written when the history is behind.
"""
import json
import os
import re
import sys

START_EPOCH = 820  # the first epoch of the open history
LATEST_EPOCHS = 10
LATEST_MIN = 1000e9  # lamports, OTHER ten times as much
HERE_MIN, HERE_MAX, CHANGE_MAX = 10e9, 100e9, 1000e9
VOTE_FILE = re.compile(r'^[1-9A-HJ-NP-Za-km-z]{32,44}\.json$')


def stake_moves(epochs, gone, began):
    """epochs: [(epoch, active, {group: (active, activating, deactivating)}), ...], oldest first."""
    if not epochs:
        return []
    e0 = epochs[0][0] - (1 if began else 0)
    n = epochs[-1][0] - e0 + 1 + (1 if gone else 0)
    total = [0] * n
    rows = {}
    for epoch, active, groups in epochs:
        i = epoch - e0
        total[i] = active
        for name, g in groups.items():
            r = rows.get(name)
            if r is None:
                r = rows[name] = ([0] * n, [0] * n, [0] * n)
            r[0][i] += g[0] or 0
            r[1][i] += g[1] or 0
            r[2][i] += g[2] or 0
    here = min(HERE_MAX, max(HERE_MIN, max(total) * 0.001))
    steps = [[] for _ in range(n)]
    for name, (a, coming, going) in rows.items():
        # A hole of one or two epochs with about the same stake on both sides
        # is a gap in the record or a redelegation, not a move.
        for i in range(1, n - 1):
            if not (a[i - 1] >= here and a[i] < 0.9 * a[i - 1]):
                continue
            for w in (1, 2):
                if i + w >= n:
                    break
                if abs(a[i + w] - a[i - 1]) > 0.1 * a[i - 1]:
                    continue
                for k in range(w):
                    a[i + k] = a[i - 1]
                break
        is_here = was = a[0] >= here
        for i in range(1, n):
            b, c = a[i - 1], a[i]
            kind = None
            if not is_here and c >= here:
                kind = 'back' if was else 'came'
                is_here = was = True
            elif is_here and c < here / 2:
                kind = 'left'
                is_here = False
            elif is_here and abs(c - b) > 0.1 * b and abs(c - b) > min(CHANGE_MAX, max(here, 0.01 * max(total[i - 1], total[i]))):
                kind = 'more' if c > b else 'less'
            if kind:
                steps[i].append({'type': kind, 'name': name, 'before': b, 'after': c, 'up': c > b, 'ordered': coming[i - 1] if c > b else going[i - 1], 'used': False})
    moves, still_open = [], {}
    for i, found in enumerate(steps):
        # Stake that changed hands without being unstaked: one staker has less,
        # another one more by the same amount, nothing was ordered.
        free = [s for s in found if s['ordered'] < 0.5 * abs(s['after'] - s['before'])]
        for d in [s for s in free if not s['up']]:
            x = d['before'] - d['after']
            u = next((s for s in free if s['up'] and not s['used'] and abs((s['after'] - s['before']) - x) <= 0.05 * x), None)
            if u is None:
                continue
            d['used'] = u['used'] = True
            moves.append({'type': 'passed', 'name': d['name'], 'to': u['name'], 'epoch': e0 + i - 1, 'until': e0 + i - 1, 'change': x,
                          'before': d['before'], 'after': d['after'], 'toBefore': u['before'], 'toAfter': u['after'], 'up': None})
            still_open.pop(d['name'], None)
            still_open.pop(u['name'], None)
        for s in found:
            if s['used']:
                continue
            last = still_open.get(s['name'])
            if last and last['up'] == s['up'] and last['until'] == e0 + i - 2:
                last['until'] = e0 + i - 1
                last['after'] = s['after']
                last['change'] = abs(last['after'] - last['before'])
                if s['type'] == 'left':
                    last['type'] = 'left'
                continue
            mv = {'type': s['type'], 'name': s['name'], 'epoch': e0 + i - 1, 'until': e0 + i - 1, 'before': s['before'], 'after': s['after'],
                  'change': abs(s['after'] - s['before']), 'up': s['up']}
            moves.append(mv)
            still_open[s['name']] = mv
    moves.sort(key=lambda m: (-m['until'], -m['change']))
    return moves


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    folder, live_file, out = sys.argv[1:]
    with open(live_file, encoding='utf-8') as f:
        live = json.load(f)
    current = live['metadata']['epoch']
    now = {v['info']['vote_pubkey']: v for v in live['validators']}
    votes = [f[:-5] for f in sorted(os.listdir(folder)) if VOTE_FILE.match(f)]

    groups, latest, ready, seen = {}, [], 0, 0

    def put(group, vote, name, row):
        g = groups.setdefault(group, {'names': {}, 'events': []})
        g['names'][vote] = name
        g['events'].append(row)

    known = set(votes)
    for vote in votes + [v for v in now if v not in known]:
        if vote in known:
            with open(os.path.join(folder, vote + '.json'), encoding='utf-8') as f:
                d = json.load(f)
        else:
            d = {'name': '', 'epochs': []}
        seen += 1
        name = d.get('name') or ''
        epochs = [(e['epoch'], e['active'], e.get('groups') or {}) for e in d['epochs'] if vote not in now or e['epoch'] != current]
        v = now.get(vote)
        if v:
            name = v['info'].get('name') or name
            ready += bool(epochs) and epochs[-1][0] == current - 1
            by = v['aggregations'].get('by_group') or v['aggregations']['by_pool']
            epochs.append((current, v['totals']['total_active_lamports'], {g['name']: (g['active_lamports'], 0, 0) for g in by}))
        if not epochs:
            continue
        for m in stake_moves(epochs, epochs[-1][0] < current, epochs[0][0] > START_EPOCH):
            if m['type'] == 'passed':
                put(m['name'], vote, name, [m['epoch'], m['until'], vote, 'passed', m['before'], m['after'], m['to']])
                put(m['to'], vote, name, [m['epoch'], m['until'], vote, 'passed', m['toBefore'], m['toAfter'], m['name']])
            else:
                put(m['name'], vote, name, [m['epoch'], m['until'], vote, m['type'], m['before'], m['after'], None])
            if m['until'] >= current - LATEST_EPOCHS and m['change'] >= LATEST_MIN * (10 if m['name'] == 'OTHER' else 1):
                latest.append((m['change'], name, [m['epoch'], m['until'], vote, m['name'], m['type'], m['before'], m['after'], m.get('to')]))

    if ready < len(now) / 2:
        sys.exit('the history does not hold epoch %d yet: build it first, nothing written' % (current - 1))

    def write(path, data):
        path = os.path.join(out, path)
        with open(path + '.new', 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        os.replace(path + '.new', path)

    os.makedirs(os.path.join(out, 'by-group'), exist_ok=True)
    files = 0
    for group, g in groups.items():
        if group == 'OTHER':
            continue
        g['events'].sort(key=lambda r: (-r[1], -abs(r[5] - r[4])))
        write('by-group/%s.json' % group, {'schema_version': 1, 'group': group, 'last_epoch': current - 1, 'names': g['names'],
                                           'fields': ['epoch', 'until', 'vote', 'type', 'before', 'after', 'other'], 'events': g['events']})
        files += 1
    latest.sort(key=lambda x: (-x[2][1], -x[0]))
    write('latest.json', {'schema_version': 1, 'last_epoch': current - 1, 'names': {x[2][2]: x[1] for x in latest},
                          'fields': ['epoch', 'until', 'vote', 'group', 'type', 'before', 'after', 'other'], 'events': [x[2] for x in latest]})
    print('%d validators, %d groups, %d moves in the last %d epochs' % (seen, files, len(latest), LATEST_EPOCHS))


if __name__ == '__main__':
    main()
