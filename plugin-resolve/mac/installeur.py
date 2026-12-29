# installeur.py plugin.ofx.bundle version sortie.pkg : l'installeur Mac (un paquet « xar » qui contient le plugin et mac/postinstall, qui le pose).
import sys,io,gzip,zlib,struct,hashlib,subprocess,tarfile,tempfile,pathlib
paquet,version,sortie=pathlib.Path(sys.argv[1]),sys.argv[2],sys.argv[3];ici=pathlib.Path(__file__).parent
def droits(t):t.uid=t.gid=0;t.uname='root';t.gname='wheel';t.mode=0o755 if t.isdir() or t.name.endswith('.ofx') else 0o644;t.mtime=0;return t
with tempfile.TemporaryDirectory() as d:
    d=pathlib.Path(d);d.chmod(0o755);(d/'postinstall').write_bytes((ici/'postinstall').read_bytes());(d/'postinstall').chmod(0o755)
    with gzip.GzipFile(d/'plugin.tgz','wb',mtime=0) as g,tarfile.open(fileobj=g,mode='w',format=tarfile.USTAR_FORMAT) as t:t.add(paquet,paquet.name,filter=droits)
    scripts=gzip.compress(subprocess.run(['cpio','-o','-H','odc','-R','0:0','--quiet'],input=b'.\n./postinstall\n./plugin.tgz\n',stdout=subprocess.PIPE,cwd=d,check=True).stdout,mtime=0)
ID='com.sixtine.studio8.looks.pkg'
info=f'<?xml version="1.0" encoding="utf-8"?>\n<pkg-info format-version="2" identifier="{ID}" version="{version}" install-location="/" auth="root"><scripts><postinstall file="./postinstall"/></scripts></pkg-info>\n'
# hostArchitectures : sans lui, un Mac récent demanderait d'installer Rosetta
dist=f'''<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
<title>Looks pour DaVinci Resolve {version}</title>
<options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64" rootVolumeOnly="true"/>
<volume-check><allowed-os-versions><os-version min="11.0"/></allowed-os-versions></volume-check>
<welcome file="bienvenue.html" mime-type="text/html"/><conclusion file="fin.html" mime-type="text/html"/>
<choices-outline><line choice="tout"/></choices-outline>
<choice id="tout" title="Looks"><pkg-ref id="{ID}"/></choice>
<pkg-ref id="{ID}" version="{version}" onConclusion="none">#looks.pkg</pkg-ref>
</installer-gui-script>
'''
page=lambda t:('<html><head><meta charset="utf-8"></head><body style="font:14px -apple-system,Helvetica">'+t+'</body></html>').encode()
bien=page(f'<h2>Looks {version} pour DaVinci Resolve</h2><p>Fermez DaVinci Resolve avant de continuer.</p>')
fin=page("<h2>C'est installé</h2><p>1. Ouvrez DaVinci Resolve.</p><p>2. Page Étalonnage, panneau Effets, cherchez « Looks ».</p><p>3. Faites-le glisser sur un node, puis touchez « Ouvrir Looks ».</p>")
# xar : un en-tête, une table compressée, puis les fichiers bout à bout
tas=io.BytesIO();tas.write(b'\0'*20);n=0
def fichier(nom,o):
    global n;n+=1;z=zlib.compress(o,9);p=tas.tell();tas.write(z);h=lambda x:hashlib.sha1(x).hexdigest()
    return f'<file id="{n}"><name>{nom}</name><type>file</type><mode>0644</mode><data><length>{len(z)}</length><offset>{p}</offset><size>{len(o)}</size><encoding style="application/x-gzip"/><archived-checksum style="sha1">{h(z)}</archived-checksum><extracted-checksum style="sha1">{h(o)}</extracted-checksum></data></file>'
def dossier(nom,c):
    global n;n+=1;i=n;return f'<file id="{i}"><name>{nom}</name><type>directory</type><mode>0755</mode>{"".join(fichier(*x) for x in c)}</file>'
corps=fichier('Distribution',dist.encode())+dossier('Resources',[('bienvenue.html',bien),('fin.html',fin)])+dossier('looks.pkg',[('PackageInfo',info.encode()),('Scripts',scripts)])
toc=f'<?xml version="1.0" encoding="UTF-8"?>\n<xar><toc><creation-time>2026-01-01T00:00:00</creation-time><checksum style="sha1"><offset>0</offset><size>20</size></checksum>{corps}</toc></xar>'.encode()
z=zlib.compress(toc,9);t=hashlib.sha1(z).digest()+tas.getvalue()[20:]
with open(sortie,'wb') as f:f.write(struct.pack('>IHHQQI',0x78617221,28,1,len(z),len(toc),1));f.write(z);f.write(t)
