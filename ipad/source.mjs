// La fiche que lit AltStore (sa « source ») : usage « node source.mjs <fichier.ipa> <dossier de sortie> ».
import { readFileSync, statSync, writeFileSync } from 'node:fs';
const [ipa, sortie] = process.argv.slice(2), p = readFileSync(new URL('Info.plist', import.meta.url), 'utf8');
const lire = k => { const m = p.match(new RegExp(`<key>${k}</key><string>([^<]*)</string>`)); if (!m) throw new Error(k + ' absent de Info.plist'); return m[1]; };
const url = 'https://github.com/otakoucameraman/studio-8-classeur/releases/download/ipad/', version = lire('CFBundleShortVersionString');
writeFileSync(sortie + '/source.json', JSON.stringify({
  name: 'Sixtine Studio 8', subtitle: 'Les applications du studio', iconURL: url + 'icone.png', tintColor: '#D9A441',
  apps: [{
    name: 'Studio 8', bundleIdentifier: lire('CFBundleIdentifier'), developerName: 'Sixtine Studio 8', subtitle: 'Looks et montage vidéo', category: 'photo-video',
    localizedDescription: 'Étalonnage de photos et de vidéos, montage, titres animés et transitions. Tout reste sur votre iPad.',
    iconURL: url + 'icone.png', tintColor: '#D9A441',
    versions: [{ version, buildVersion: lire('CFBundleVersion'), date: new Date().toISOString().slice(0, 10), downloadURL: `${url}Studio-8-iPad.ipa`, size: statSync(ipa).size, minOSVersion: lire('MinimumOSVersion'), localizedDescription: 'Version ' + version }],
    appPermissions: { entitlements: [], privacy: Object.fromEntries(['NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSPhotoLibraryAddUsageDescription'].map(k => [k, lire(k)])) },
  }], news: [],
}, null, 1));
