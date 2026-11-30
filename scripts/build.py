"""Build an encrypted static PWA; publish ciphertext, cache unlocked HTML only on the user device."""
import base64, gzip, hashlib, json, os, pathlib, re, shutil, subprocess, tempfile, zipfile
root = pathlib.Path(__file__).resolve().parents[1]
os.chdir(root)
password = os.environ.get('PAGES_SMOKE_PASSWORD', '')
assert password and os.environ.get('SOURCE_BUNDLE_KEY'), 'Missing build secret'
meta = json.loads((root/'source/provenance.json').read_text())
protected_modules = meta.get('protectedModules') is True
app_title = 'ХОД Preview' if meta.get('preview') is True else 'ХОД'
site = root/'site'
if site.exists(): shutil.rmtree(site)
site.mkdir()
def seal_modules(entries, archive, directory):
    # Separate the module key and its nonce key from the remembered StatiCrypt key.
    key = hashlib.pbkdf2_hmac('sha256', password.encode(), b'playroom-protected-modules-v1\0'+salt.encode(), 600_000)
    work = directory/'modules'
    work.mkdir()
    inventory = {}
    for number, name in enumerate(sorted(entries)):
        data = archive.read(name)
        compressed = gzip.compress(data, mtime=0)
        data = b'\1'+compressed if len(compressed) < len(data) else b'\0'+data
        source = work/str(number)
        source.write_bytes(data)
        digest = hashlib.sha256(data).hexdigest()
        target = './protected/'+hashlib.sha256((name+'\0'+digest).encode()).hexdigest()+'.bin'
        inventory['./'+name] = target
    # Node is already required by StatiCrypt. Pass the key through stdin, never argv.
    (site/'protected').mkdir()
    subprocess.run(['node','-e',r'''
        const fs = require('node:fs');
        const crypto = require('node:crypto');
        const {key, entries} = JSON.parse(fs.readFileSync(0,'utf8'));
        const bytes = Buffer.from(key,'hex');
        const nonceKey = crypto.createHmac('sha256',bytes).update('playroom-module-nonce-v1').digest();
        for (const {source,target} of entries) {
          const data = fs.readFileSync(source);
          // Target commits to file name and plaintext bytes. Only identical
          // plaintext at the same URL reuses its ciphertext across builds.
          const nonce = crypto.createHmac('sha256',nonceKey).update(target).digest().subarray(0,12);
          const cipher = crypto.createCipheriv('aes-256-gcm',bytes,nonce);
          cipher.setAAD(Buffer.from(target));
          fs.writeFileSync(target,Buffer.concat([nonce,cipher.update(data),cipher.final(),cipher.getAuthTag()]));
        }
    '''],cwd=site,input=json.dumps({'key':key.hex(),'entries':[
        {'source':str(work/str(number)),'target':target}
        for number,target in enumerate(inventory.values())
    ]}),text=True,check=True)
    return inventory, key

modules, module_key = {}, None
with tempfile.TemporaryDirectory() as td:
    archive = pathlib.Path(td)/'input.zip'
    subprocess.run(['openssl','enc','-d','-aes-256-cbc','-pbkdf2','-iter','200000','-in','source/app.enc','-out',str(archive),'-pass','env:SOURCE_BUNDLE_KEY'],check=True)
    assert hashlib.sha256(archive.read_bytes()).hexdigest()==meta['sha256'], 'Source integrity mismatch'
    with zipfile.ZipFile(archive) as z:
        document=z.read('index.html').decode()
        marker='globalThis.PlayroomInstalledPacks = '
        if marker in document:
            bundled, _ = json.JSONDecoder().raw_decode(document.split(marker, 1)[1])
            if bundled:
                raise ValueError('Pages input must use playroom.html without bundled games; install packs from the catalog')
        salt = (root/'source/salt.txt').read_text().strip()
        worker=z.read('sw.js').decode()
        for name in z.namelist():
            if name in {'manifest.webmanifest','LICENSE','LICENSING.md','COPYRIGHT','platform/web/push-worker.js'} or re.fullmatch(r'(?:icons/[A-Za-z0-9_.-]+|LICENSES/[A-Za-z0-9_.-]+)',name):
                dest=site/name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(z.read(name))
        if protected_modules:
            core = re.search(r'const CORE=(\[.*?\]);',worker,re.S)
            assert core, 'Missing modular PWA file inventory'
            allowed = set(z.namelist())
            entries = set()
            for url in json.loads(core[1]):
                assert url.startswith('./')
                name = url[2:]
                if name == 'platform/web/push-worker.js':
                    continue
                if re.fullmatch(r'(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+\.(?:js|css|wasm)',name):
                    assert name in allowed and name != 'sw.js', name
                    entries.add(name)
            assert entries, 'The protected module source must be a split PWA build'
            modules,module_key=seal_modules(entries,z,pathlib.Path(td))

    if meta.get('preview') is True and meta.get('previewBranding') is True:
        # Keep preview icon bytes independent of the application release artwork.
        for icon in (root/'scripts/preview-assets').iterdir():
            shutil.copyfile(icon, site/'icons'/icon.name)

    catalog_file = meta.get('catalogFile', 'catalog')
    if not isinstance(catalog_file, str) or not re.fullmatch(r'catalog(?:-[a-z0-9]+)*', catalog_file):
        raise ValueError('Invalid deployment catalog file')
    reset_epoch=meta.get('resetDeviceEpoch')
    if reset_epoch is not None and (not isinstance(reset_epoch,str) or not re.fullmatch(r'\d+\.\d+\.\d+',reset_epoch)):
        raise ValueError('Invalid device reset epoch')
    deployment='<script>globalThis.PlayroomDeployment={catalogBasePath:new URL("./api/packs/",location.href).pathname,catalogFile:'+json.dumps(catalog_file)+',resetDeviceEpoch:'+json.dumps(reset_epoch)+'};</script>'
    document=document.replace('<head>','<head>'+deployment+'<link rel="manifest" href="./manifest.webmanifest" crossorigin="use-credentials">',1)
    plain_hash=hashlib.sha256(document.encode()).hexdigest()
    plain_size=len(document.encode())
    source=pathlib.Path(td)/'index.html'
    if module_key:
        source.write_text('<!--playroom-protected-modules-v1-->'+json.dumps({'html':document,'key':module_key.hex()},ensure_ascii=False))
    elif meta.get('preview') is True:
        source.write_text('<!--playroom-gzip-base64-v1-->'+base64.b64encode(gzip.compress(document.encode(),mtime=0)).decode('ascii'))
    else:
        source.write_text(document)
    subprocess.run([str(root/'node_modules/.bin/staticrypt'),str(source),'-d',str(site),'-c','false','--salt',salt,'--remember','0','--template',str(root/'scripts/password-template.html'),'--template-title',app_title,'--template-button','Войти','--template-placeholder','Пароль','--template-error','Неверный пароль','--template-instructions','Настольные игры для своей компании. Введите пароль — на этом устройстве вход сохранится.'],env={**os.environ,'STATICRYPT_PASSWORD':password},check=True,stdout=subprocess.DEVNULL)
shutil.copytree(root/'public',site,dirs_exist_ok=True)
(site/'.nojekyll').touch()
html=(site/'index.html').read_text()
assert password not in html and 'class="game-tile' not in html
# The existing worker owns update coordination. Only shell inventory and scope change.
paths=['./index.html','./manifest.webmanifest']+['./'+p.relative_to(site).as_posix() for p in sorted((site/'icons').iterdir())]
if (site/'platform/web/push-worker.js').is_file():paths.append('./platform/web/push-worker.js')
assert "importScripts('./platform/web/push-worker.js')" not in worker or './platform/web/push-worker.js' in paths, 'Missing Push worker module'
paths.extend(modules.values())
hashes={p:hashlib.sha256((site/p[2:]).read_bytes()).hexdigest() for p in paths}
identity=hashlib.sha256(json.dumps(hashes,sort_keys=True).encode()).hexdigest()[:16]
worker=re.sub(r"const CACHE='[^']+';", "const CACHE='playroom-pages-'+new URL('./',self.location.href).pathname+'-"+identity+"';",worker,count=1)
# Source workers may already carry hashes for the unencrypted PWA. Replace
# that map too: the ciphertext and published manifest have different bytes.
worker,replaced=re.subn(r'const INTEGRITY=(?:null|\{.*?\});',lambda _: 'const INTEGRITY='+json.dumps(hashes)+';',worker,count=1,flags=re.S)
assert replaced==1, 'Worker integrity declaration changed'
# Staged workers report progress from this map; ciphertext is larger than input.
worker=re.sub(r'const ASSET_SIZES=\{.*?\};',lambda _: 'const ASSET_SIZES='+json.dumps({p:(site/p[2:]).stat().st_size for p in paths})+';',worker,count=1,flags=re.S)
worker=re.sub(r'const CORE=\[.*?\];','const CORE='+json.dumps(paths)+';',worker,count=1,flags=re.S)
worker=worker.replace("key.startsWith('playroom-pwa-')", "key.startsWith('playroom-pages-'+new URL('./',self.location.href).pathname+'-')")
worker=worker.replace("url.pathname.startsWith('/api/packs/')", "url.pathname.startsWith(new URL('./api/packs/',self.location.href).pathname)")
# Do not retain random same-origin URLs in the shell cache.
worker=worker.replace("  if(event.request.mode==='navigate'){", "  if(event.request.mode!=='navigate'&&!CORE.some(p=>new URL(p,self.location.href).href===url.href))return;\n  if(event.request.mode==='navigate'){")
# Prefer the installed shell immediately, even if the network hangs. Worker update
# discovery remains independent; a waiting build never serves over the active one.
needle="      try{const response=await fetch(event.request);"
assert needle in worker, 'Navigation integration point changed'
if "if(local)return local;" not in worker: worker=worker.replace(needle,"      const local=await (await caches.open(CACHE)).match('./index.html');if(local)return local;\n"+needle,1)
needle="    await Promise.all(entries.map(([path,response])=>cache.put(path,response)));"
if needle in worker:
    worker=worker.replace(needle,"    await Promise.all(entries.map(async([path,response])=>{if(path==='./index.html'&&isUnlockedShell(await cache.match(path)))return;await cache.put(path,response);}));",1)
else:
    # The staged downloader validates existing entries before fetching missing files.
    # Its installed HTML may already be the verified, locally unlocked shell.
    needle="async function validAsset(path,response){"
    assert needle in worker, 'Install integration point changed'
    worker=worker.replace(needle,needle+"\n  if(path==='./index.html'&&response?.ok&&isUnlockedShell(response)){const hash=await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer());return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('')===LOCAL_SHELL_HASH;}",1)
if modules:
    hook="  if(event.request.mode!=='navigate'&&!CORE.some"
    assert hook in worker, 'Worker protected fetch integration point changed'
    worker=worker.replace(hook,"  if(respondToProtectedAsset(event,url))return;\n"+hook,1)
    worker+='\nconst PROTECTED_MODULES='+json.dumps(modules,separators=(',',':'))+';'
    worker+='\nconst PROTECTED_MODULE_KEY_HASH='+json.dumps(hashlib.sha256(module_key).hexdigest())+';'
worker+='\n'+(root/'scripts/local-shell-worker.js').read_text().replace('__LOCAL_SHELL_HASH__',plain_hash)
(site/'sw.js').write_text(worker)
(site/'build-info.json').write_text(json.dumps({'app':meta,'shell':identity,'localShell':{'sha256':plain_hash,'bytes':plain_size},'packs':json.loads((site/'api/packs'/catalog_file).read_text())},ensure_ascii=False))
print('Encrypted PWA ready:',meta['version'],identity)
