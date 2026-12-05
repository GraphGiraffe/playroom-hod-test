"""Build the public, catalog-only PlayRoom PWA for its GitHub Pages scope."""
import base64
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
meta = json.loads((root / 'source/provenance.json').read_text())
archive = root / 'source/app.zip'
if hashlib.sha256(archive.read_bytes()).hexdigest() != meta['sha256']:
    raise ValueError('Source integrity mismatch')

site = root / 'site'
if site.exists():
    shutil.rmtree(site)
site.mkdir()
with ZipFile(archive) as bundle:
    for name in bundle.namelist():
        path = PurePosixPath(name)
        if path.is_absolute() or '..' in path.parts or '\\' in name:
            raise ValueError(f'Invalid PWA path: {name}')
        if not name.endswith('/'):
            dest = site / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(bundle.read(name))
    document = bundle.read('index.html').decode()
    if 'staticrypt-password' in document:
        raise ValueError('A public PWA cannot require an unlock page')
    for name in bundle.namelist():
        if Path(name).name.startswith('installed-packs.') and re.search(
            rb'PlayroomInstalledPacks\s*=\s*\[\s*\{', bundle.read(name)
        ):
            raise ValueError('Pages requires a catalog-only PWA')

shutil.copytree(root / 'public', site, dirs_exist_ok=True)
(site / '.nojekyll').touch()
catalog_name = meta['catalogFile']
if not re.fullmatch(r'catalog(?:-[a-z0-9]+)*', catalog_name):
    raise ValueError('Invalid catalog file')
reset_epoch = meta.get('resetDeviceEpoch')
if reset_epoch is not None and not re.fullmatch(r'\d+\.\d+\.\d+', reset_epoch):
    raise ValueError('Invalid reset epoch')
android_apk = meta.get('androidApk')
downloader_code = meta.get('androidDownloaderCode')
if downloader_code is not None and (not android_apk or not re.fullmatch(r'\d+', downloader_code)):
    raise ValueError('Invalid Android Downloader code')
apk_path = None
if android_apk is not None:
    apk_path = android_apk['path']
    if not re.fullmatch(r'downloads/HOD-Android-\d+\.\d+\.\d+\.apk', apk_path):
        raise ValueError('Invalid Android APK path')
    if hashlib.sha256((site / apk_path).read_bytes()).hexdigest() != android_apk['sha256']:
        raise ValueError('Android APK integrity mismatch')
    # Downloader codes point here across APK releases.
    shutil.copyfile(site / apk_path, site / 'downloads/HOD-Android.apk')
    version = PurePosixPath(apk_path).stem.removeprefix('HOD-Android-')
    changes = android_apk['changes']
    if not isinstance(changes, list) or not all(isinstance(item, str) for item in changes):
        raise ValueError('Invalid Android APK changelog')
    (site / 'downloads/android-release.json').write_text(json.dumps({
        'version': version, 'path': apk_path, 'sha256': android_apk['sha256'], 'changes': changes
    }, ensure_ascii=False), encoding='utf-8')
deployment = (
    '<script>globalThis.PlayroomDeployment={catalogBasePath:new URL("./api/packs/",location.href).pathname,'
    f'catalogFile:{json.dumps(catalog_name)},resetDeviceEpoch:{json.dumps(reset_epoch)},'
    f'androidApk:{json.dumps("downloads/HOD-Android.apk" if apk_path else None)},'
    f'androidDownloaderCode:{json.dumps(downloader_code)}}};</script>'
)
document = document.replace('<head>', '<head>' + deployment, 1)
(site / 'index.html').write_text(document, encoding='utf-8')

worker_file = site / 'sw.js'
worker = worker_file.read_text()
core = re.search(r'const CORE=(\[.*?\]);', worker, re.S)
if not core:
    raise ValueError('Missing PWA inventory')
# A worker handles hundreds of subresource requests on a warm launch. Resolve
# the scope-relative inventory once per worker lifetime.
worker = worker[:core.end()] + "\nconst shellUrls=new Set(CORE.map(path=>new URL(path,self.location.href).href));" + worker[core.end():]
paths = [url for url in json.loads(core[1]) if url != './']
hashes = {url: hashlib.sha256((site / url[2:]).read_bytes()).hexdigest() for url in paths}
# Worker-only changes can alter the cache representation without changing URLs.
identity = hashlib.sha256((json.dumps(hashes, sort_keys=True) + worker).encode()).hexdigest()[:16]
scope_prefix = "'playroom-pages-'+new URL('./',self.location.href).pathname+'-'"
worker = re.sub(r"const CACHE='[^']+';", f"const CACHE={scope_prefix}+'{identity}';", worker, count=1)
worker = worker.replace("'use strict';", "'use strict';\nconst PREPARE_SHELL_ON_ACTIVATE=true;", 1)
worker = re.sub(r'const INTEGRITY=\{.*?\};', lambda _: 'const INTEGRITY=' + json.dumps(hashes) + ';', worker, count=1)
worker = re.sub(r'const ASSET_SIZES=\{.*?\};', lambda _: 'const ASSET_SIZES=' + json.dumps(
    {url: (site / url[2:]).stat().st_size for url in paths}
) + ';', worker, count=1)
worker = worker.replace("key.startsWith('playroom-pwa-')", f'key.startsWith({scope_prefix})')
worker = worker.replace("url.pathname.startsWith('/api/packs/')",
                        "url.pathname.startsWith(new URL('./api/packs/',self.location.href).pathname)")
worker = worker.replace('fetch(event.request)', "fetch(event.request,{cache:'no-store'})")
worker = worker.replace(
    "  if(event.request.mode==='navigate'){",
    "  if(event.request.mode!=='navigate'&&!shellUrls.has(url.href))return;\n"
    "  if(event.request.mode==='navigate'){"
)
worker_file.write_text(worker)
catalog_path = site / 'api/packs' / catalog_name
catalog = json.loads(catalog_path.read_text())

# Serve the canonical cover independently of the install archive. The
# immutable pack digest also versions the image URL.
def publish_cover(row, archive_file):
    bundle = json.loads(archive_file.read_bytes())
    sdk = bundle.get('sdk') or json.loads(bundle.get('files', {}).get('sdk/source.json', '{}'))
    formats = {'image/webp': ('webp',), 'image/png': ('png',), 'image/jpeg': ('jpg', 'jpeg')}
    for asset in sdk.get('assets', []):
        if asset.get('file') == 'assets/cover.svg' and asset.get('mime') == 'image/svg+xml':
            data = asset['data'].encode() if asset.get('encoding') == 'utf8' else base64.b64decode(asset['data'], validate=True)
            if len(data) <= 12288:
                row['coverSvg'] = base64.b64encode(data).decode('ascii')
                break
        extensions = formats.get(asset.get('mime'), ())
        if asset.get('encoding', 'base64') != 'base64' or asset.get('file') not in {
            f'assets/cover.{ext}' for ext in extensions
        }:
            continue
        ext = extensions[0]
        target = site / 'api/packs/covers' / row['id'] / row['version'] / f"{row['sha256']}.{ext}"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(base64.b64decode(asset['data'], validate=True))
        row['coverFormat'] = ext
        break

withdrawn = set(json.loads((root / 'pack-withdrawals.json').read_text()))
for listed in (site / 'api/packs').glob('catalog*'):
    for row in json.loads(listed.read_text())['packs']:
        ident, version, checksum = row['id'], row['version'], row['sha256']
        if ident in withdrawn:
            raise ValueError(f'Withdrawn pack listed in {listed.name}')
        expected = f'/api/packs/files/{ident}/{version}/{checksum}.playroom-pack.json'
        if row['url'] != expected or hashlib.sha256((site / expected[1:]).read_bytes()).hexdigest() != checksum:
            raise ValueError(f'Invalid pack archive in {listed.name}: {ident}')
        if listed != catalog_path and row.get('coverFormat'):
            # Older shells still request the cover URL advertised by their catalog.
            publish_cover(row, site / expected[1:])
if any((site / 'api/packs/files' / ident).exists() for ident in withdrawn):
    raise ValueError('Withdrawn pack archive found in published files')
for row in catalog['packs']:
    publish_cover(row, site / row['url'][1:])
    # InlineQueryResultPhoto requires a public JPEG. Flatten transparent pack art onto the catalog background.
    folder = site / 'api/packs/covers' / row['id'] / row['version']
    folder.mkdir(parents=True, exist_ok=True)
    if row.get('coverFormat'):
        image = (folder / (row['sha256'] + '.' + row['coverFormat'])).read_bytes()
        source_format = row['coverFormat']
    elif row.get('coverSvg'):
        image = base64.b64decode(row['coverSvg'], validate=True)
        image = subprocess.run(['inkscape', '--pipe', '--export-type=png', '--export-width=600', '--export-filename=-'],
                               input=image, stdout=subprocess.PIPE, check=True).stdout
        source_format = 'png'
    else:
        raise ValueError(f"Missing catalog cover for {row['id']}")
    target = folder / (row['sha256'] + '.telegram.jpg')
    subprocess.run(['convert', '-background', '#f3f0e7', source_format + ':-', '-resize', '600x360',
                    '-gravity', 'center', '-extent', '600x360', '-alpha', 'remove', '-alpha', 'off',
                    '-quality', '88', 'jpeg:' + str(target)], input=image, check=True)
catalog_path.write_text(json.dumps(catalog, ensure_ascii=False))

(site / 'build-info.json').write_text(json.dumps({
    'app': {**meta, 'collection': catalog['collection']}, 'shell': identity, 'packs': catalog,
    'localShell': {'sha256': hashes['./index.html'], 'bytes': (site / 'index.html').stat().st_size}
}, ensure_ascii=False))
print('Public PWA ready:', meta['version'], identity)
