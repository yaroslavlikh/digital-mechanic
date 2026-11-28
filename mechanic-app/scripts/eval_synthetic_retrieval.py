"""Evaluate current retrieval on the isolated fictional experiment corpus.

Run from mechanic-app: .venv/bin/python scripts/eval_synthetic_retrieval.py
The fixture links are not injected into the production graph: it only sees the
fictional documents' text, as it would with extracted PDF passages.
"""
import collections
import importlib.util
import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
fixture_path = root.parent / 'digital-mechanic-research/benchmark/experiments/fixtures.py'
spec = importlib.util.spec_from_file_location('synthetic_fixtures', fixture_path)
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)
from server.agent import service

passages, cases = fixtures.build()
chunks = [{'id': p['id'], 'documentId': p['manual'], 'manual': p['manual'],
           'engines': [p['engine']], 'year': 2026, 'pdfPage': p['page'], 'text': p['text']}
          for p in passages]
service.CHUNKS = chunks
service.BY_ID = {c['id']: c for c in chunks}
service.TOKEN_CACHE = {c['id']: service.tokens(c['text']) for c in chunks}
service.CHAR_CACHE = {c['id']: service.ngrams(c['text']) for c in chunks}
service.DF = collections.Counter(t for c in chunks for t in service.TOKEN_CACHE[c['id']])

counts = collections.Counter()
for case in cases:
    if case['split'] != 'dev':
        continue
    result = service.manual_search_tool.invoke({'question': case['question'], 'engine_model': case['engine']})
    found = {item['id'] for item in result['sources']}
    groups = case['groups']
    counts['total'] += 1
    counts['cases_with_source_labels'] += bool(groups)
    counts['all_source_groups_found'] += bool(groups) and all(any(item in found for item in group) for group in groups)
    counts[f"gate_{result['gate']['status']}"] += 1
    counts[f"expected_{case['expected_status']}"] += 1
    counts['gate_matches_expected'] += result['gate']['status'] == case['expected_status']
    print(json.dumps({'id': case['id'], 'expected': case['expected_status'],
                      'actual': result['gate']['status'], 'reason': result['gate']['reason'],
                      'sources': sorted(found), 'required_groups': groups}, ensure_ascii=False))
print(json.dumps({'summary': counts, 'limitations': 'fictional corpus; fixture links not injected; includes diagnostic cases outside retrieval'}, ensure_ascii=False))
