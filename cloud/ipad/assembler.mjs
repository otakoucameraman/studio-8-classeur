// Assemble la page de l'application et ce qu'il lui faut pour s'installer (icônes, ouverture sans réseau).
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const ici = new URL('.', import.meta.url), site = new URL('site/', ici), p = new URL('index.html', site);
rmSync(site, { recursive: true, force: true });
cpSync(new URL('../../public/studio8/', ici), site, { recursive: true });
cpSync(new URL('page/', ici), site, { recursive: true });
const h = readFileSync(p, 'utf8'), t = '<title>Studio 8</title>';
if (!h.includes(t)) throw new Error('titre introuvable dans la page');
if (!h.includes('</body>')) throw new Error('fin de page introuvable');
writeFileSync(p, h.replace('</body>', '<script src="ipad.js"></script>\n</body>').replace(t, '<title>Sixtine Studio 8</title>\n<link rel="manifest" href="manifest.webmanifest">\n<link rel="apple-touch-icon" href="icon-180.png">\n<link rel="icon" href="icon-192.png">\n<link rel="stylesheet" href="ipad.css">'));
