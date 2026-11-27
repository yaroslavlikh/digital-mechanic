from pathlib import Path
import json
import re
import shutil

ROOT = Path('/Users/yaroslavlikh/Desktop/iikuznica')
SRC = ROOT / '_study_correct'
OUT = ROOT / 'mechanic-app' / 'src' / 'data'
OUT.mkdir(parents=True, exist_ok=True)
shutil.copyfile(SRC / 'mock/neurodvs_hackathon_mock_2026-11-16/data/vehicles.json', OUT / 'vehicles.json')
shutil.copyfile(SRC / 'mock/neurodvs_hackathon_mock_2026-11-16/data/fault_types.json', OUT / 'fault_types.json')

CONFIG = [
 ('yamz-536_re_2016.pdf', '536-re', 'ЯМЗ-536', '536.3902150 РЭ', 2016),
 ('yamz-536_rk_2013.pdf', '536-rk', 'ЯМЗ-536', '536.01.02 РК', 2013),
 ('ЯМЗ_236_руководство по эксплуатации.pdf', '236-re', 'ЯМЗ-236М2', '236-3902150-Б РЭ', 2010),
 ('ЯМЗ_236_руководство по РЕМОНТУ.pdf', '236-rk', 'ЯМЗ-236М2', '236.01.01 РК', 2014),
 ('zmz-5234_rk_2025.pdf', '5234-rk', 'ЗМЗ-5234.10', 'Двигатели ЗМЗ-5234.10 со сцеплением. Руководство по ремонту', 2025),
 ('zmz-40904-40905_rk_2025.pdf', '409-rk', 'ЗМЗ-40904.10|ЗМЗ-40905.10', 'ЗМЗ-40904.10/40905.10. Руководство по эксплуатации, ТО и ремонту', 2025),
]
chunks = []
manuals = []
for filename, doc_id, engines, title, year in CONFIG:
    text = (SRC / 'text' / f'{filename}.txt').read_text(encoding='utf-8')
    parts = re.split(r'\n===== PDF_PAGE (\d+) =====\n', text)
    count = 0
    for i in range(1, len(parts), 2):
        page = int(parts[i])
        clean = re.sub(r'[ \t]+', ' ', parts[i+1]).strip()
        paragraphs = [p.strip() for p in re.split(r'\n\s*\n|(?<=[.!?])\s*\n', clean) if p.strip()]
        current = ''
        for paragraph in paragraphs:
            if current and len(current) + len(paragraph) > 1200:
                chunks.append({'id': f'{doc_id}-{page}-{count}', 'documentId': doc_id, 'manual': title, 'engines': engines.split('|'), 'year': year, 'pdfPage': page, 'text': current.strip()})
                count += 1
                current = ''
            current += '\n' + paragraph
        if current.strip():
            chunks.append({'id': f'{doc_id}-{page}-{count}', 'documentId': doc_id, 'manual': title, 'engines': engines.split('|'), 'year': year, 'pdfPage': page, 'text': current.strip()})
            count += 1
    manuals.append({'id': doc_id, 'title': title, 'engines': engines.split('|'), 'year': year, 'file': filename})
(OUT / 'knowledge.json').write_text(json.dumps({'manuals': manuals, 'chunks': chunks}, ensure_ascii=False), encoding='utf-8')
print(f'Индекс: {len(chunks)} фрагментов, {len(manuals)} руководств')
