"""Optional build step: fill absent gallery artwork from DE Public Export. Python 3 stdlib."""
import json
import lzma
import re
import time
from pathlib import Path
from urllib.request import urlopen
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
BASE = 'https://content.warframe.com/PublicExport/'
ICONS = ROOT / 'web/icons'
CATEGORIES = {'Warframe', 'Sentinel', 'SentinelWeapon', 'Pets', 'Pet', 'Companion', 'Primary', 'Melee', 'Secondary', 'Archwing', 'Arch-Gun', 'Arch-Melee', 'Sentinel Weapon'}


def download(path):
    with urlopen(BASE + quote(path, safe='/!+-_.'), timeout=12) as response:
        return response.read(12_000_000)


def main():
    index = lzma.LZMADecompressor().decompress(download('index_en.txt.lzma')).decode().splitlines()
    manifest = next(x for x in index if x.startswith('ExportManifest.json!'))
    rows = json.loads(download('Manifest/' + manifest), strict=False)['Manifest']
    by_key = {r['uniqueName']: r['textureLocation'] for r in rows}
    records = {}
    for it in json.loads((ROOT/'data/items.json').read_text(encoding='utf8')):
        key = it['uniqueName']
        if it['category'] not in CATEGORIES or not re.fullmatch(r'/Lotus/[\w./-]+',key):
            continue
        file = ICONS/(key.replace('/', '_')+'.png')
        texture = by_key.get(key)
        if not texture or file.exists() or not texture.startswith('/Lotus/'):
            continue
        try:
            body = download(texture.lstrip('/'))
            if body.startswith(b'\x89PNG\r\n\x1a\n') and body.endswith(b'IEND\xaeB`\x82'):
                with file.open('xb') as output:
                    output.write(body)
                records[file.name] = texture
            else:
                print('not PNG:', it['name'], body[:8])
        except OSError as e:
            print('skip:', it['name'], str(e))
        time.sleep(0.35)
    if records:
        with (ICONS/('public-export-'+str(time.time_ns())+'.json')).open('x', encoding='utf8') as output:
            json.dump({'base': BASE,'manifest':manifest,'images':records}, output, indent=2)
    print('added:',len(records))


if __name__ == '__main__':
    main()
