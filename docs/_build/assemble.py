# -*- coding: utf-8 -*-
"""
把 _build/parts/*.json 合并为唯一事实源 02-prd-factsource.json。

用法  : python3 _build/assemble.py
输入  : _build/parts/00-head.json    （meta / overview / open_questions）
        _build/parts/01-entities.json（entities）
        _build/parts/1x-features-*.json（features 分片）
输出  : 02-prd-factsource.json

合并器只做确定性拼接，不生成任何编号、不推断任何状态。
"""
import json
import os
import glob

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARTS = os.path.join(BASE, '_build', 'parts')
OUT = os.path.join(BASE, '02-prd-factsource.json')


def load(name):
    with open(os.path.join(PARTS, name), encoding='utf-8') as f:
        return json.load(f)


def main():
    head = load('00-head.json')
    entities = load('01-entities.json')['entities']

    features = []
    for path in sorted(glob.glob(os.path.join(PARTS, '1*-features-*.json'))):
        with open(path, encoding='utf-8') as f:
            features.extend(json.load(f)['features'])

    fs = {
        'schema_version': '1.0',
        'prd_version': '2026-12-21-001',
        'generated_at': '2026-12-21',
        'meta': head['meta'],
        'overview': head['overview'],
        'entities': entities,
        'features': features,
        'open_questions': head['open_questions'],
    }

    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(fs, f, ensure_ascii=False, indent=2)
        f.write('\n')

    ids = [x['id'] for x in features]
    expected = ['F-%03d' % i for i in range(1, len(ids) + 1)]
    print(f'实体 {len(entities)} 个 · 功能 {len(features)} 个 · 待确认 {len(head["open_questions"])} 条')
    if ids != expected:
        gaps = [(a, b) for a, b in zip(ids, expected) if a != b]
        print(f'  编号不连续：{gaps[:5]}')
    else:
        print(f'  编号连续：F-001 ~ F-{len(ids):03d}')
    print(f'  重复编号：{sorted({i for i in ids if ids.count(i) > 1}) or "无"}')
    print(f'产出: {os.path.relpath(OUT, BASE)}')


if __name__ == '__main__':
    main()
