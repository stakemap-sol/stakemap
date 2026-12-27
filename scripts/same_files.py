#!/usr/bin/env python3
"""Two folders of JSON files hold the same data: same_files.py A B

For moves.mjs against moves.py and page-data.mjs against page_data.py after a
change of either. Sums beyond 2^53 may differ in the last digits: JavaScript
rounds them, Python does not.
"""
import json
import os
import sys


def same(x, y):
    if isinstance(x, (int, float)) and isinstance(y, (int, float)) and not isinstance(x, bool) and not isinstance(y, bool):
        return x == y or abs(x - y) <= 1e-12 * max(abs(x), abs(y))
    if type(x) is not type(y):
        return False
    if isinstance(x, dict):
        return x.keys() == y.keys() and all(same(x[k], y[k]) for k in x)
    if isinstance(x, list):
        return len(x) == len(y) and all(map(same, x, y))
    return x == y


def files(folder):
    return {os.path.relpath(os.path.join(p, f), folder) for p, _, names in os.walk(folder) for f in names if f.endswith('.json')}


def read(*path):
    with open(os.path.join(*path), encoding='utf-8') as f:
        return json.load(f)


a, b = sys.argv[1:3]
only = files(a) ^ files(b)
bad = [f for f in sorted(files(a) & files(b)) if not same(read(a, f), read(b, f))]
print('%d files compared, %d only in one folder, %d different %s' % (len(files(a) & files(b)), len(only), len(bad), bad[:5] if bad else ''))
sys.exit(1 if bad or only else 0)
