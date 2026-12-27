#!/usr/bin/env python3
"""The small files behind the pages of validators and stakers of stakemap.info.

The same as scripts/page-data.mjs for a server without Node (Python 3.8+,
standard library only):

  validators/<vote>.json     the history file with `current`, the epoch that runs now
  validators/index.json      the index with the stake and the rank of the current epoch
  stakers/<GROUP>.json       one pool, program or holder: its validators and its history
  stakers/index.json         all of them on one line each

  python3 page_data.py <folder with validators/*.json and index.json> <live.json> <aggregated-history.json> <out folder>

Run it once per epoch, after the history of the epoch that has just ended is
built. Nothing is written when the history is behind.
"""
import json
import os
import re
import sys
import unicodedata

HELD = 1e8  # 0.1 SOL
VOTE_FILE = re.compile(r'^[1-9A-HJ-NP-Za-km-z]{32,44}\.json$')


def readable(name):
    """The name without its slogans, close to cleanName of the site: only to see whether two are the same."""
    flat = re.sub(r'\\[nrt]|[\u00a0\u221e\s]+', ' ', name or '').strip()
    if not flat or re.fullmatch(r'[1-9A-HJ-NP-Za-km-z]{32,44}', flat):
        return ''
    flat = re.sub('[\u2013\u2014]', '-', flat)
    # bars and pictures split a name from what stands around it
    flat = ''.join('|' if unicodedata.category(c) in ('So', 'Sk', 'Cf', 'Mn') or c == '\u2206' else c for c in flat)
    offer = r'\s+-\s+|:\s+|[\[(+]|\s\d+([.,]\d+)?\s*%|\s(no|low|zero|all|top|high|best)\s+(fees?|apy|mev)\b|\s(mev|fees?)\b'
    for part in re.split(r'\s+\|+\s*|\s*\|{2,}\s*|\|+\s+|\|', flat):
        head = re.split(offer, ' ' + part, maxsplit=1, flags=re.I)[0].strip(' -+&,.:;/=!*~')
        if len(re.findall(r'\w', head)) > 1:
            return head.lower()
    return ''


def count(names):
    out = {}
    for n in map(readable, names):
        if n:
            out[n] = out.get(n, 0) + 1
    return out


def main():
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    folder, live_file, history_file, out = sys.argv[1:]

    def read(path):
        with open(path, encoding='utf-8') as f:
            return json.load(f)

    def write(path, data):
        path = os.path.join(out, path)
        with open(path + '.new', 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        os.replace(path + '.new', path)

    live, history = read(live_file), read(history_file)['epochs']
    epoch, ts = live['metadata']['epoch'], live['metadata']['timestamp_utc']
    ranked = sorted(live['validators'], key=lambda v: -v['totals']['total_active_lamports'])
    network = sum(v['totals']['total_active_lamports'] for v in ranked)
    index = read(os.path.join(folder, 'index.json'))
    listed = {r['vote']: r.get('name') for r in index['validators']}
    key = lambda v: v['info']['vote_pubkey']
    # A validator that changed its identity has no name on the chain until it
    # publishes one again: the last known one speaks.
    name_of = lambda v: v['info'].get('name') or listed.get(key(v)) or None
    said, ever = count(map(name_of, ranked)), count(r.get('name') for r in index['validators'])
    rank = {key(v): i + 1 for i, v in enumerate(ranked)}
    now = {key(v): v for v in ranked}
    votes = [f[:-5] for f in sorted(os.listdir(folder)) if VOTE_FILE.match(f)]
    have = set(votes)

    # Right after an epoch turns the live file is one epoch ahead of the history
    # for a while. A comparison made then would tell that everybody has just arrived.
    top = [key(v) for v in ranked[:100]]
    ready = sum(1 for v in top if v in have and (read(os.path.join(folder, v + '.json'))['epochs'] or [{}])[-1].get('epoch') == epoch - 1)
    if ready < len(top) / 2:
        sys.exit('the history does not hold epoch %d yet: build it first, nothing written' % (epoch - 1))

    os.makedirs(os.path.join(out, 'validators'), exist_ok=True)
    os.makedirs(os.path.join(out, 'stakers'), exist_ok=True)
    before = {}  # group -> vote -> active stake one epoch ago
    for vote in votes + [v for v in now if v not in have]:
        v = now.get(vote)
        if vote in have:
            d = read(os.path.join(folder, vote + '.json'))
        else:
            d = {'schema_version': 1, 'cluster': 'mainnet-beta', 'vote': vote, 'identity': v['info']['identity_pubkey'], 'name': v['info'].get('name'), 'aliases': [],
                 'name_changes': [], 'identity_changes': [], 'first_epoch': epoch, 'last_epoch': epoch, 'epochs_count': 0, 'epochs': []}
        last = d['epochs'][-1] if d['epochs'] else None
        if last and last['epoch'] == epoch - 1:
            for g, a in (last.get('groups') or {}).items():
                if a[0] > 0:
                    before.setdefault(g, {})[vote] = a[0]
        d['same_name'] = (said if v else ever).get(readable(name_of(v) if v else d.get('name')), 0) > 1
        if v:
            info, totals, m = v['info'], v['totals'], v.get('meta') or None
            jito = (m or {}).get('jito') or None
            d['identity'] = info['identity_pubkey']
            d['name'] = info.get('name') or d.get('name')
            for field in ('icon_url', 'website', 'details'):
                d[field] = info.get(field) or None
            d['validators_count'] = len(ranked)
            age = (m or {}).get('validator_age')
            d['current'] = {
                'epoch': epoch, 'ts': ts,
                'active': totals['total_active_lamports'], 'activating': totals['total_activating_lamports'], 'deactivating': totals['total_deactivating_lamports'],
                'accounts': totals['total_stake_accounts'], 'stake_rank': rank[vote],
                # the age of the vote account with this epoch in it, as the app counts it
                'age': age + (1 if (m.get('epoch_credits') or 0) > 0 else 0) if isinstance(age, (int, float)) else None,
                'groups': {g['name']: [g['active_lamports'], g['activating_lamports'], g['deactivating_lamports'], g['count']] for g in v['aggregations']['by_group']},
                # the compact form of meta that the history rows have
                'meta': m and {'commission': m.get('commission'), 'commission_bps': m.get('commission_bps'), 'client': m.get('client'), 'version': m.get('version'),
                               'delinquent': m.get('delinquent'), 'jito': bool(jito), 'bam': (jito or {}).get('running_bam') is True,
                               'mev_bps': (jito or {}).get('mev_commission_bps'), 'pf_bps': (jito or {}).get('priority_fee_commission_bps')},
            }
        write('validators/%s.json' % vote, d)

    for v in ranked:
        if key(v) not in listed:
            index['validators'].append({'vote': key(v), 'identity': v['info']['identity_pubkey'], 'name': v['info'].get('name'), 'first_epoch': epoch, 'last_epoch': epoch})
    # A validator that is gone keeps the stake of its last epoch (the app shows it) and has no rank.
    for r in index['validators']:
        v = now.get(r['vote'])
        if v:
            r['active_lamports'] = v['totals']['total_active_lamports'] or 0
        r['stake_rank'] = rank.get(r['vote'])
    write('validators/index.json', dict(index, epoch=epoch, ts=ts))

    held_now = {}  # group -> [[vote, name, active, activating, deactivating], ...]
    for v in ranked:
        for g in v['aggregations']['by_group']:
            if g['active_lamports'] + g['activating_lamports'] + g['deactivating_lamports'] > 0:
                held_now.setdefault(g['name'], []).append([key(v), name_of(v) or '', g['active_lamports'], g['activating_lamports'], g['deactivating_lamports']])
    line = []
    for group, rows in held_now.items():
        defs = [d for d in live['pool_definitions'] if d['group'] == group]
        first = defs[0] if defs else {}
        was = before.get(group, {})
        rows = sorted((r + [was.get(r[0], 0)] for r in rows), key=lambda r: -r[2])
        active, previous = sum(r[2] for r in rows), sum(was.values())
        held = {r[0]: r[2] for r in rows}
        if group != 'OTHER':
            past = [e for e in history if (e['pool_stats'].get(group) or {}).get('active_lamports')]
            write('stakers/%s.json' % group, {
                'schema_version': 1, 'group': group, 'epoch': epoch, 'ts': ts, 'active': active, 'network': network, 'previous': previous,
                'joined': sum(1 for r in rows if r[2] >= HELD and r[5] < HELD),
                'left': sum(1 for vote, x in was.items() if x >= HELD and held.get(vote, 0) < HELD),
                'validators': rows,
                'keys': [[d['type'], d['public_key'], d['short_name']] for d in defs],
                'history': {'epochs': [e['epoch'] for e in past], 'ts': [e['snapshot_timestamp_utc'] for e in past],
                            'active': [e['pool_stats'][group]['active_lamports'] for e in past], 'validators': [e['pool_stats'][group]['validator_count'] for e in past]},
            })
        line.append([group, first.get('long_name') or first.get('short_name') or group, first.get('category') or 'OTHER', first.get('image') or '', first.get('url') or '',
                     active, sum(1 for r in rows if r[2] >= HELD), previous])
    line.sort(key=lambda r: -r[5])
    write('stakers/index.json', {'schema_version': 1, 'epoch': epoch, 'ts': ts, 'network': network, 'validators': len(ranked),
                                 'fields': ['group', 'name', 'category', 'image', 'url', 'active', 'validators', 'previous'], 'stakers': line})
    print('%d validators with stake, %d files, %d stakers, epoch %d' % (len(rank), len(votes), len(line), epoch))


if __name__ == '__main__':
    main()
