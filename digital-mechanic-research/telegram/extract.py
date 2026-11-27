from pathlib import Path
import json

root=Path('/Users/yaroslavlikh/Desktop/iikuznica/digital-mechanic-research/telegram')
data=json.loads((root/'result.json').read_text(encoding='utf-8'))

def texts(value):
    found=[]
    if isinstance(value,dict):
        if value.get('type')=='plain' and isinstance(value.get('text'),str): found.append(value['text'])
        if isinstance(value.get('url'),str): found.append(value['url'])
        for child in value.values(): found.extend(texts(child))
    elif isinstance(value,list):
        for child in value: found.extend(texts(child))
    return found

lines=[]
for m in data['messages']:
    content=' '.join(texts(m)).strip()
    if not content: continue
    lines.append(f"\n--- ID {m.get('id')} · {m.get('date')} · {m.get('from','service')} ---\n{content}")
(root/'messages.txt').write_text('\n'.join(lines),encoding='utf-8')
print(f"Сообщений: {len(data['messages'])}; с содержимым: {len(lines)}")
