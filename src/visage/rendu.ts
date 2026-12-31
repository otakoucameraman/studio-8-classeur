// Rendu de la tuile « Visage » de Looks, sur la carte graphique : une copie retouchée de l'image, qui devient la source de tous les effets.
// Le même calcul sert à l'écran, à l'export photo et à l'export vidéo. Tout se mesure en fraction de la hauteur du visage (front-menton) :
// même résultat quelle que soit la taille de l'image. Lumière et couleur ne changent que par multiplication : les noirs restent noirs,
// et une peau foncée garde sa profondeur et sa teinte.
import { BROWS, EYES, IRIS, LIPS_IN, LIPS_OUT } from "../masques/ia";
import type { Pt } from "../masques/zones";
import type { Visage } from "./suivi";

/** Réglages de la tuile (voir DEF.vis dans la page). */
export interface Reglages {
  lis: number; tex: number; bou: number; mat: number; uni: number; cer: number; gb: boolean;
  lum: number; yx: number; yt: number; den: number;
  nez: number; mac: number; lar: number; lev: number; men: number; fro: number; bch: number; sou: number;
  rou: number; rcol: string; jou: number; jcol: string; dose: number;
}
type Prog = { p: WebGLProgram }; type RT = { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number };
export interface Jeu { W: number; H: number; src: WebGLTexture; rts: Map<string, RT> }
/** Les aides de la page. */
export interface Page { gl: WebGL2RenderingContext; mkProg(fs: string): Prog; rt(set: Jeu, key: string, w: number, h: number): RT; pass(p: Prog, t: RT, v: Record<string, unknown>, vp?: number[]): void }

const LUM = "const vec3 LU=vec3(.2126,.7152,.0722);", ss = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Moyenne pondérée : la couleur est rangée multipliée par son poids. */
const NZ = "vec4 nz(sampler2D t,vec2 u){vec4 v=texture(t,u);return vec4(v.rgb/max(v.a,1e-4),v.a);}";
const FS = {
  // Lumière (log2) et couleur (log2 R/V, B/V) du carré autour du visage ; alpha : part qui est dans l'image.
  plan: `uniform sampler2D uTex;uniform vec4 uSq;uniform float uN;uniform int uK;${LUM}
void main(){vec2 c=uSq.xy+vUV*uSq.zw,st=uSq.zw/uN/float(uK);vec3 s=vec3(0.);float n=0.;
  for(int j=0;j<uK;j++)for(int i=0;i<uK;i++){vec2 q=c+(vec2(float(i),float(j))-.5*float(uK-1))*st;if(q.x<0.||q.y<0.||q.x>1.||q.y>1.)continue;s+=max(rd(uTex,q),0.);n+=1.;}
  s=max(s/max(n,1.),2e-5);o=vec4(log2(dot(s,LU)),log2(s.r/s.g),log2(s.b/s.g),n/float(uK*uK));}`,
  flou: `uniform sampler2D uTex;uniform vec2 uDir;uniform float uSig;
void main(){vec4 s=texture(uTex,vUV);float n=1.;int r=int(min(ceil(uSig*2.8),24.));for(int i=1;i<=r;i++){float w=exp(-.5*float(i*i)/(uSig*uSig));s+=w*(texture(uTex,vUV+uDir*float(i))+texture(uTex,vUV-uDir*float(i)));n+=2.*w;}o=s/n;}`,
  // Peau : dans l'ovale du visage, hors des yeux, sourcils, lèvres et narines, et de la couleur des joues. Un reflet brillant (plus clair, moins coloré) en fait partie.
  peau: `uniform sampler2D uA,uM1,uM3;uniform vec3 uT;
void main(){vec4 a=texture(uA,vUV);vec2 T=uT.xy;float dl=a.x-uT.z,t=clamp(dot(a.yz,T)/max(dot(T,T),1e-3),1.-smoothstep(0.,.8,dl),1.2);vec2 d=(a.yz-t*T)*vec2(1.,.6);
  float w=texture(uM3,vUV).r*(1.-texture(uM1,vUV).r)*(1.-smoothstep(.55,.95,length(d)))*smoothstep(-3.4,-2.4,dl)*step(.99,a.a);o=vec4(a.xyz*w,w);}`,
  relief: `uniform sampler2D uP,uG1;${NZ}
void main(){vec4 p=texture(uP,vUV);float w=p.a;o=vec4(abs(p.x/max(w,1e-4)-nz(uG1,vUV).x)*w,0.,0.,w);}`,
  // Boutons et taches : un point plus sombre ou plus rouge que la peau dans TOUTES les directions (le bord d'un reflet, une ride ou une ombre n'en sont pas).
  // rouge : à effacer ; vert : grain de beauté (très sombre, peu rouge), laissé tranquille si on le demande.
  tache: `uniform sampler2D uG1,uM3;uniform float uAmt,uGb;${NZ}
void main(){vec4 a=nz(uG1,vUV);float z=9.,n=0.;vec2 m=vec2(0.);for(int i=0;i<8;i++){float t=float(i)*.785398;vec4 b=nz(uG1,vUV+.0115*vec2(cos(t),sin(t)));if(b.a<.5)continue;vec2 d=a.xy-b.xy;z=min(z,-d.x+.8*d.y);m+=d;n+=1.;}
  if(n<5.){o=vec4(0.,0.,0.,1.);return;}m/=n;float lo=mix(.13,.03,uAmt),k=smoothstep(.75,.95,a.a),g=uGb*k*smoothstep(.26,.42,-m.x)*(1.-smoothstep(.5,.75,m.y/max(-m.x,.01)))*smoothstep(.05,.15,z);
  o=vec4(smoothstep(lo,lo*2.6,z)*k*(1.-.7*texture(uM3,vUV).g)*min(1.,uAmt*4.)*(1.-g),g,0.,1.);}`,
  propre: `uniform sampler2D uP,uSp;void main(){vec4 p=texture(uP,vUV);o=p*(1.-min(1.,1.8*texture(uSp,vUV).r));}`,
  // Ce qui change, en log2 : lumière, rouge, bleu ; alpha : part du grain fin de la peau à retirer.
  ecart: `uniform sampler2D uA,uG1,uG2,uG3,uG4,uC,uSp,uE,uM1,uM2,uM3,uM4;uniform vec3 uT;uniform vec4 uS,uV;uniform float uDe;uniform vec4 uLip,uChk;uniform float uK;${NZ}
float cp(float x,float m){float t=x/m;return x/(1.+t*t*t*t);}
void main(){vec4 a=texture(uA,vUV),g1=nz(uG1,vUV),g2=nz(uG2,vUV),g3=nz(uG3,vUV),g4=nz(uG4,vUV),c=nz(uC,vUV);vec3 m1=texture(uM1,vUV).rgb,m2=texture(uM2,vUV).rgb,m3=texture(uM3,vUV).rgb,m4=texture(uM4,vUV).rgb;
  vec4 e=texture(uE,vUV);float s=smoothstep(.05,.9,g1.a)*(1.-smoothstep(.13,.27,e.x/max(e.a,1e-4))),f=1.-.8*m3.g;vec3 d=vec3(0.);vec2 sp=min(vec2(1.),1.4*texture(uSp,vUV).rg);float fin=0.,L=uT.z;vec2 T=uT.xy;
  float li=uS.x,tx=uS.y,bo=uS.z,ma=uS.w;
  /* lisser : les petites ombres irrégulières partent, le modelé du visage reste (la moyenne large est corrigée de sa courbure, et remplacée par une plus étroite au bord du visage : ni les joues ni le front ne s'aplatissent) ; le grain fin suit « texture gardée » */
  float x=cp(g1.x-mix(g2.x,g3.x+.11*(g3.x-g4.x),smoothstep(.6,.97,g3.a)),.45);d.x-=s*li*f*.9*(1.-sp.g)*(x>0.?.7*x:x);fin+=s*li*(1.-tx)*.9*(1.-.4*m3.g);
  /* boutons et taches : ramenés à la peau propre d'à côté, le grain par-dessus reste */
  {float q=s*bo*sp.r;vec3 k=mix(g3.xyz,c.xyz,smoothstep(.02,.2,c.a));d=mix(d,k-g1.xyz,q);}
  /* teint unifié, cernes */
  d.yz+=s*uV.x*.75*(mix(g4.yz,T,.35)-g1.yz);
  {float u=m3.b*smoothstep(.2,.8,g1.a)*uV.y;d.x+=u*.8*clamp(g4.x-.05-g2.x,0.,.8);d.yz+=u*.7*(g4.yz-g2.yz)*(1.-uV.x*.75);}
  /* matité : ce qui brille plus que la peau autour redescend et reprend la couleur de la peau ; rien n'est éclairci */
  {float x=max(0.,g2.x+max(0.,g1.x-g2.x)*.6-min(g4.x,L+.5)-.12),y=x*x/(x+.22),n=clamp(1.-dot(g2.yz,T)/max(dot(T,T),1e-3),0.,1.),w=s*ma*(.4+.6*smoothstep(.04,.3,n));
    d.x-=w*.85*y;d.yz+=w*smoothstep(0.,.5,y)*.8*(T*.95-g2.yz);fin=mix(fin,max(fin,.55),w*smoothstep(0.,.4,y));}
  /* lumière du visage : une exposition, pas un voile */
  d.x+=uV.z*.9*m4.g;
  /* yeux : iris plus lumineux, blanc plus clair et moins rouge */
  {float ir=min(m2.g,m2.r),wh=max(0.,m2.r-m2.g),k=uV.w;d.x+=k*(ir*.6*smoothstep(L-5.,L-1.5,a.x)+wh*.3);d.yz-=k*wh*.55*vec2(max(0.,a.y-.05),min(0.,a.z+.04));}
  /* dents : claires et peu rouges, entre les lèvres */
  {float t=m1.b*smoothstep(L-2.2,L-.9,a.x)*(1.-smoothstep(.4*T.x+.12,.75*T.x+.16,a.y))*uDe;d.x+=t*.32;d.y+=t*.6*min(0.,.02-a.y);d.z+=t*.75*max(0.,-.04-a.z);}
  /* rouge à lèvres et joues : la couleur change, la lumière à peine */
  {float t=m1.g*uLip.w;d.yz+=t*.8*(uLip.xy-a.yz);d.x+=t*.45*clamp(uLip.z-(L-.7),-1.2,.15);}
  {float t=m4.r*smoothstep(.1,.8,g1.a)*uChk.w;vec2 h=uChk.xy-T;d.yz+=t*h*min(.5,.55/max(length(h),.01));}
  o=vec4(d,clamp(fin,0.,1.))*uK;}`,
  copie: `uniform sampler2D uTex;uniform vec2 uO;void main(){o=texelFetch(uTex,ivec2(gl_FragCoord.xy+uO),0);}`,
  // Pleine définition. Un point que rien ne touche est recopié tel quel.
  pose: `uniform sampler2D uTex,uD,uG1,uF;uniform vec4 uSq,uCut;uniform vec2 uWH,uO;uniform float uWp;${LUM}${NZ}
vec4 pt(ivec2 p){return texelFetch(uTex,clamp(p,ivec2(uCut.xy),ivec2(uCut.zw)),0);}
vec4 cub(vec2 p){vec2 b=floor(p-.5)+.5,f=p-b;ivec2 i=ivec2(b);vec2 w[4];w[0]=f*(-.5+f*(1.-.5*f));w[1]=1.+f*f*(-2.5+1.5*f);w[2]=f*(.5+f*(2.-1.5*f));w[3]=f*f*(-.5+.5*f);
  vec4 s=vec4(0.),lo=vec4(1e9),hi=vec4(-1e9);for(int y=0;y<4;y++)for(int x=0;x<4;x++){vec4 v=pt(i+ivec2(x-1,y-1));s+=v*w[x].x*w[y].y;if(x>0&&x<3&&y>0&&y<3){lo=min(lo,v);hi=max(hi,v);}}return clamp(s,lo,hi);}
void main(){vec2 px=gl_FragCoord.xy,q=(px/uWH-uSq.xy)/uSq.zw,df=vec2(0.);
  if(uWp>0.){vec2 h=vec2(.5)/vec2(textureSize(uF,0));df=.25*(texture(uF,q+h).xy+texture(uF,q-h).xy+texture(uF,q+vec2(h.x,-h.y)).xy+texture(uF,q+vec2(-h.x,h.y)).xy)*uWp;
    vec2 u=px/uWH/uSq.zw;df*=min(vec2(1.),min(u,1./uSq.zw-u)/.05);} /* au bord de l'image, on glisse le long sans le décoller */
  vec2 mv=df*uSq.zw*uWH;bool still=all(lessThan(abs(mv),vec2(.02)));vec4 c=still?pt(ivec2(px-uO)):cub(px-uO+mv);if(!still)q+=df;
  vec4 D=texture(uD,q);if(D==vec4(0.)){o=c;return;}
#ifdef LDR
  c.rgb=c.rgb*c.rgb*2.;
#endif
  float l=log2(max(dot(max(c.rgb,0.),LU),2e-5));vec4 g=nz(uG1,q);D.x-=D.w*clamp(l-g.x,-1.,1.);
  vec3 v=max(c.rgb,0.);vec2 k=exp2(D.yz);float gg=exp2(D.x)*max(dot(v,LU),1e-6)/max(dot(v*vec3(k.x,1.,k.y),LU),1e-6);o=wr(c.rgb*gg*vec3(k.x,1.,k.y));}`,
};
type Nom = keyof typeof FS;

interface Case { p: Pt[]; m: WebGLTexture[]; f: WebGLTexture | null; fk: string }
interface Atelier { pr: Partial<Record<Nom, Prog>>; c: Map<number, Case>; cv: HTMLCanvasElement | null }
const ateliers = new WeakMap<WebGL2RenderingContext, Atelier>();

/** Formes du visage, dessinées dans le carré de travail (H : hauteur du visage, en points de ce carré). */
function dessins(x: CanvasRenderingContext2D, P: (i: number) => Pt, H: number, N: number, quoi: number, mix: (a: number, b: number, t: number) => Pt) {
  const nu = () => { x.globalCompositeOperation = "source-over"; x.fillStyle = "#000"; x.fillRect(0, 0, N, N); x.globalCompositeOperation = "lighter"; x.lineCap = x.lineJoin = "round"; };
  const trace = (l: Pt[], fin = true) => { l.forEach((p, i) => { const b = l[(i + 1) % l.length], z = l[l.length - 1]; if (!i) x.moveTo((z[0] + p[0]) / 2, (z[1] + p[1]) / 2); x.quadraticCurveTo(p[0], p[1], (p[0] + b[0]) / 2, (p[1] + b[1]) / 2); }); if (fin) x.closePath(); };
  const poly = (c: string, ...l: Pt[][]) => { x.fillStyle = c; x.beginPath(); l.forEach((q) => trace(q)); x.fill("evenodd"); };
  const trait = (c: string, l: Pt[], w: number) => { x.strokeStyle = c; x.lineWidth = w * H; x.beginPath(); l.forEach((p, i) => (i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1]))); x.stroke(); };
  const disque = (c: string, p: Pt, r: number) => { x.fillStyle = c; x.beginPath(); x.arc(p[0], p[1], r, 0, 7); x.fill(); };
  const L = (id: number[]) => id.map(P), tour = (id: number[]) => [...L(id), P(id[0])], d = (a: number, b: number) => Math.hypot(P(a)[0] - P(b)[0], P(a)[1] - P(b)[1]) / H, gris = (v: number, c: number) => { const h = Math.round(255 * v).toString(16).padStart(2, "0"); return "#" + ["00", "00", "00"].map((z, i) => (i === c ? h : z)).join(""); };
  // Les points s'arrêtent au milieu du front : le contour monte jusqu'aux cheveux (la couleur fait ensuite le tri).
  const up: Pt = [P(10)[0] - P(152)[0], P(10)[1] - P(152)[1]], ovale = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109].map((i): Pt => { const p = P(i), h = ((p[0] - P(152)[0]) * up[0] + (p[1] - P(152)[1]) * up[1]) / (H * H), k = 0.14 * ss(0.72, 0.97, h); return [p[0] + up[0] * k, p[1] + up[1] * k]; });
  nu();
  if (quoi === 0) { // rouge : pas de peau ici ; vert : lèvres ; bleu : bouche ouverte
    const R = "#f00"; for (const id of [LIPS_OUT, ...EYES, ...BROWS]) poly(R, L(id)); EYES.forEach((id) => trait(R, tour(id), 0.022)); trait(R, tour(LIPS_OUT), 0.012); BROWS.forEach((id) => trait(R, tour(id), 0.016)); trait(R, L([98, 97]), 0.03); trait(R, L([327, 326]), 0.03);
    poly("#0f0", L(LIPS_OUT), L(LIPS_IN)); const o = ss(0.012, 0.03, d(13, 14)); if (o > 0) poly(gris(o, 2), L(LIPS_IN));
  } else if (quoi === 1) { // rouge : yeux ; vert : iris (rien sur un œil fermé)
    EYES.forEach((id, i) => { const o = ss(0.014, 0.034, i ? d(386, 374) : d(159, 145)); if (o <= 0) return; poly(gris(o, 0), L(id)); const q = IRIS[i], c = P(q[0]), r = q.slice(1).reduce((a, j) => a + Math.hypot(P(j)[0] - c[0], P(j)[1] - c[1]), 0) / 4; x.save(); x.beginPath(); trace(L(id)); x.clip(); disque(gris(o, 1), c, r); x.restore(); });
  } else if (quoi === 2) { // rouge : ovale du visage ; vert : ce qui fait sa forme (nez, creux des yeux, bord des lèvres) ; bleu : cernes
    poly("#f00", ovale);
    const G = "#0f0"; poly(G, L([168, 193, 122, 196, 236, 129, 98, 97, 2, 326, 327, 358, 456, 419, 351, 417])); EYES.forEach((id) => trait(G, tour(id), 0.075)); trait(G, tour(LIPS_OUT), 0.04);
    for (const [a, b] of [[[33, 7, 163, 144, 145, 153, 154, 155, 133], [128, 121, 120, 119, 118, 117, 111]], [[263, 249, 390, 373, 374, 380, 381, 382, 362], [357, 350, 349, 348, 347, 346, 340]]]) poly("#00f", [...L(a), ...b.map((q, i) => mix(a[Math.max(0, 8 - Math.round((i * 8) / 6))], q, 0.92))]);
  } else { // rouge : joues ; vert : visage entier, pour sa lumière
    disque("#f00", mix(50, 117, 0.35), H * 0.085); disque("#f00", mix(280, 346, 0.35), H * 0.085); disque("#f00", mix(50, 227, 0.45), H * 0.05); disque("#f00", mix(280, 447, 0.45), H * 0.05);
    poly("#0f0", ovale);
  }
}

const COTES = [[454, 323, 361, 288, 397, 365], [234, 93, 132, 58, 172, 136]], MACHOIRE = [[288, 397, 365, 379], [58, 172, 136, 150]], BOUGE = ["nez", "mac", "lar", "lev", "yt", "men", "fro", "bch", "sou"] as const, FN = 128;
/** Remodeler : pour chaque point affiché, où aller chercher la matière, en fraction du carré de travail. */
export function champ(P: (i: number) => Pt, v: Reglages): Float32Array | null {
  const k = Object.fromEntries(BOUGE.map((n) => [n, v[n] * v.dose])) as Record<(typeof BOUGE)[number], number>; if (!BOUGE.some((n) => k[n])) return null;
  const n = FN, dx = new Float32Array(n * n), dy = new Float32Array(n * n), top = P(10), low = P(152), le = P(234), ri = P(454), H = Math.hypot(top[0] - low[0], top[1] - low[1]), W = Math.max(0.35 * H, Math.hypot(ri[0] - le[0], ri[1] - le[1]));
  const u: Pt = [(top[0] - low[0]) / H, (top[1] - low[1]) / H], s: Pt = [-u[1], u[0]]; if (s[0] * (ri[0] - le[0]) + s[1] * (ri[1] - le[1]) < 0) { s[0] = -s[0]; s[1] = -s[1]; }
  const mul = (d: Pt, z: number): Pt => [d[0] * z, d[1] * z], add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]], mid = (a: Pt, b: Pt): Pt => mul(add(a, b), 0.5);
  // Points tirés : [position, déplacement voulu, étendue] ; direction moyenne des points voisins, force du plus proche : la peau suit sans se plisser.
  const tire = (l: [Pt, Pt, number][]) => { for (let y = 0, q = 0; y < n; y++) for (let x = 0; x < n; x++, q++) { let a = 0, b = 0, t = 0, f = 0; for (const [p, d, r] of l) { const e = ((x + 0.5 - p[0]) ** 2 + (y + 0.5 - p[1]) ** 2) / (2 * r * r); if (e > 5) continue; const g = Math.exp(-e) - 0.0067; a += g * d[0]; b += g * d[1]; t += g; f += g * g * g * g; } if (t > 0) { const z = Math.min(1, Math.sqrt(Math.sqrt(f))) / t; dx[q] -= a * z; dy[q] -= b * z; } } };
  const deux = (id: number[][], z: number, r: number) => tire([...id[0].map((i): [Pt, Pt, number] => [P(i), mul(s, z), r]), ...id[1].map((i): [Pt, Pt, number] => [P(i), mul(s, -z), r])]);
  /** Agrandit autour d'un point : `ax` dans la largeur du visage, `ay` dans sa hauteur. */
  const zoom = (p: Pt, rx: number, ry: number, ax: number, ay: number) => { for (let y = 0, q = 0; y < n; y++) for (let x = 0; x < n; x++, q++) { const ex = x + 0.5 - p[0], ey = y + 0.5 - p[1], i = ex * s[0] + ey * s[1], j = ex * u[0] + ey * u[1], t = 1 - (i / rx) ** 2 - (j / ry) ** 2; if (t <= 0) continue; const g = t * t; dx[q] -= g * (ax * i * s[0] + ay * j * u[0]); dy[q] -= g * (ax * i * s[1] + ay * j * u[1]); } };
  if (k.lar) deux(COTES, 0.075 * W * k.lar, W * 0.16);
  if (k.mac) deux(MACHOIRE, 0.065 * W * k.mac, W * 0.13);
  if (k.nez) deux([[279, 358], [49, 129]], 0.045 * W * k.nez, W * 0.065);
  if (k.bch) deux([[291], [61]], 0.05 * W * k.bch, W * 0.085);
  if (k.men) tire([152, 148, 176, 377, 400].map((i) => [P(i), mul(u, -0.075 * H * k.men), W * 0.14]));
  if (k.fro) tire([10, 338, 297, 109, 67].map((i) => [P(i), mul(u, 0.07 * H * k.fro), W * 0.18]));
  if (k.yt) for (const e of EYES) { const a = P(e[0]), b = P(e[8]), r = Math.max(0.1 * H, Math.hypot(a[0] - b[0], a[1] - b[1])); zoom(mid(a, b), r * 1.15, r * 0.95, 0.26 * k.yt, 0.3 * k.yt); }
  if (k.lev) zoom(mid(P(0), P(17)), W * 0.32, H * 0.14, 0, 0.42 * k.lev);
  if (k.sou) tire([[P(291), add(mul(u, 0.04 * H * k.sou), mul(s, 0.018 * W * k.sou)), W * 0.08], [P(61), add(mul(u, 0.04 * H * k.sou), mul(s, -0.018 * W * k.sou)), W * 0.08]]);
  // Rien ne bouge au bord du carré ; tous les curseurs à fond ensemble : on s'arrête avant que l'image ne se replie sur elle-même.
  for (let y = 0, q = 0; y < n; y++) for (let x = 0; x < n; x++, q++) { const e = ss(1, 9, Math.min(x, y, n - 1 - x, n - 1 - y)); dx[q] *= e; dy[q] *= e; }
  let min = 1; for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) { const q = y * n + x; min = Math.min(min, (1 + (dx[q + 1] - dx[q - 1]) / 2) * (1 + (dy[q + n] - dy[q - n]) / 2) - ((dx[q + n] - dx[q - n]) * (dy[q + 1] - dy[q - 1])) / 4); }
  const z = (min < 0.25 ? 0.75 / (1 - min) : 1) / n, o = new Float32Array(n * n * 4); for (let q = 0; q < n * n; q++) { o[q * 4] = dx[q] * z; o[q * 4 + 1] = dy[q] * z; } return o;
}

const lin = (h: string) => { const v = [1, 3, 5].map((i) => { const x = parseInt(h.slice(i, i + 2), 16) / 255; return Math.max(0.004, x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); }); return [Math.log2(v[0] / v[1]), Math.log2(v[2] / v[1]), Math.log2(0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2])]; };
const PEAU = ["lis", "bou", "mat", "uni", "cer", "lum", "yx", "den", "rou", "jou"] as const;
/** Quelque chose à faire ? Sinon la page garde l'image d'origine, au point près. */
export const agit = (v: Reglages) => v.dose > 0 && (PEAU.some((k) => v[k] !== 0) || BOUGE.some((k) => v[k] !== 0));

/** Image retouchée (texture), ou null s'il n'y a rien à faire. `W`, `H` : taille d'origine ; `ver` change quand l'image change. */
export function rendre(G: Page, set: Jeu, l: Visage[], v: Reglages, W: number, H: number, ver: number): WebGLTexture | null {
  const { gl, rt, pass } = G; l = l.filter((f) => f.k > 0.001); if (!agit(v) || !l.length) return null;
  let A = ateliers.get(gl); if (!A) ateliers.set(gl, (A = { pr: {}, c: new Map(), cv: null })); const at = A, P = (n: Nom) => (at.pr[n] ??= G.mkProg(FS[n]));
  const neuf = (n: number, f: number) => { const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, f, n, n); for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b); return t; };
  const out = rt(set, "vzo", set.W, set.H), fait: number[][] = []; pass(P("copie"), out, { uTex: set.src, uO: [0, 0] });
  l.forEach((f, slot) => {
    const X = (i: number): Pt => [f.p[i][0] * W, f.p[i][1] * H], a = X(10), b = X(152), T = Math.hypot(a[0] - b[0], a[1] - b[1]); if (T < 4) return;
    // Carré de travail : deux hauteurs de visage, ce qu'il faut de finesse et pas plus.
    const N = Math.min(640, Math.max(192, Math.ceil((2 * T) / 64) * 64)), q = N >> 2, cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, sq = [(cx - T) / W, (cy - T) / H, (2 * T) / W, (2 * T) / H], u = N / 2, K = l.length > 3 ? "x" : String(slot); // u : hauteur du visage dans ce carré
    const D = (n: number) => { const e = n / (2 * T); const g = (i: number): Pt => { const p = X(i); return [(p[0] - cx + T) * e, (p[1] - cy + T) * e]; }; return g; };
    let c = at.c.get(slot); if (!c) at.c.set(slot, (c = { p: [], m: [], f: null, fk: "" }));
    const flou = (src: WebGLTexture, key: string, n: number, sig: number) => { const t = rt(set, "vz~" + n, n, n), o = rt(set, "vz" + key + K, n, n); pass(P("flou"), t, { uTex: src, uDir: [1 / n, 0], uSig: Math.max(0.35, sig) }); pass(P("flou"), o, { uTex: t.tex, uDir: [0, 1 / n], uSig: Math.max(0.35, sig) }); return o; };
    const S = [N, N, q * 2, q], sig = [0.004, 0.003, 0.018, 0.05], tag = f.id + "/" + ver + "/" + N;
    const base = rt(set, "vzA" + K, N, N) as RT & { ck?: string; pts?: Pt[] }, frais = base.ck !== tag || base.pts !== f.p || K === "x";
    if (c.p !== f.p) { // nouveaux points : les formes sont redessinées
      const cv = (at.cv ??= (gl.canvas as HTMLCanvasElement).ownerDocument.createElement("canvas"));
      for (let i = 0; i < 4; i++) { const n = S[i]; if (cv.width !== n || cv.height !== n) { cv.width = n; cv.height = n; } const g = D(n); dessins(cv.getContext("2d")!, g, n / 2, n, i, (a, b, t) => { const p = g(a), r = g(b); return [p[0] + (r[0] - p[0]) * t, p[1] + (r[1] - p[1]) * t]; }); if (!c.m[i]) c.m[i] = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, c.m[i]); for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); }
      c.p = f.p; c.fk = "";
    }
    const R = (k: string, n: number) => rt(set, "vz" + k + K, n, n), M = S.map((n, i) => (frais ? flou(c.m[i], "m" + i, n, sig[i] * (n / 2)) : R("m" + i, n)).tex);
    if (frais) {
      pass(P("plan"), base, { uTex: set.src, uSq: sq, uN: N, uK: Math.min(8, Math.max(1, Math.ceil((2 * T * (set.W / W)) / N / 1.5))) });
      const p = R("P", N); pass(P("peau"), p, { uA: base.tex, uM1: M[0], uM3: M[2], uT: f.teint }); const g1 = flou(p.tex, "1", N, 0.0045 * u); const e = R("r", N); pass(P("relief"), e, { uP: p.tex, uG1: g1.tex }); flou(e.tex, "E", q * 2, 0.012 * q);
      const g2 = flou(p.tex, "2", q * 2, 0.022 * q); flou(g2.tex, "3", q, 0.045 * (q / 2)); flou(R("3", q).tex, "4", q >> 1, 0.15 * (q / 4)); base.ck = tag; base.pts = f.p;
    }
    const p = R("P", N), g1 = R("1", N), g2 = R("2", q * 2), g3 = R("3", q), g4 = R("4", q >> 1), z = v.dose, lip = lin(v.rcol), chk = lin(v.jcol);
    let sp = null, pr = g3; if (v.bou || (v.lis && v.gb)) { const t = R("t", q * 2); pass(P("tache"), t, { uG1: g1.tex, uM3: M[2], uAmt: v.bou, uGb: v.gb ? 1 : 0 }); sp = flou(t.tex, "s", q * 2, 0.005 * q); const n = R("c", q * 2); pass(P("propre"), n, { uP: p.tex, uSp: sp.tex }); pr = flou(n.tex, "C", q * 2, 0.022 * q); }
    const d = R("D", N); pass(P("ecart"), d, { uA: base.tex, uG1: g1.tex, uG2: g2.tex, uG3: g3.tex, uG4: g4.tex, uC: pr.tex, uSp: sp && sp.tex, uE: R("E", q * 2).tex, uM1: M[0], uM2: M[1], uM3: M[2], uM4: M[3], uT: f.teint, uS: [v.lis * z, v.tex, v.bou ? z : 0, v.mat * z], uV: [v.uni * z, v.cer * z, v.lum * z, v.yx * z], uDe: v.den * z, uLip: [...lip, v.rou * z], uChk: [...chk, v.jou * z], uK: f.k });
    const fk = BOUGE.map((n) => v[n] * z).join(); if (c.fk !== fk) { c.fk = fk; const w = champ(D(FN), v); if (w) { if (!c.f) c.f = neuf(FN, gl.RGBA16F); else gl.bindTexture(gl.TEXTURE_2D, c.f); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, FN, FN, gl.RGBA, gl.FLOAT, w); } }
    const bouge = BOUGE.some((n) => v[n] * z !== 0);
    // Pose dans l'image, seulement autour de ce visage. Deux visages proches : le second part de l'image où le premier est déjà retouché.
    const x0 = Math.max(0, Math.floor(sq[0] * set.W)), y0 = Math.max(0, Math.floor(sq[1] * set.H)), x1 = Math.min(set.W, Math.ceil((sq[0] + sq[2]) * set.W)), y1 = Math.min(set.H, Math.ceil((sq[1] + sq[3]) * set.H)); if (x1 <= x0 || y1 <= y0) return;
    let src = set.src, o = [0, 0], cut = [0, 0, set.W - 1, set.H - 1];
    if (fait.some((r) => r[0] < x1 && r[2] > x0 && r[1] < y1 && r[3] > y0)) { const w = Math.min(set.W, Math.ceil((x1 - x0) / 256) * 256), h = Math.min(set.H, Math.ceil((y1 - y0) / 256) * 256), t = rt(set, "vzt", w, h); pass(P("copie"), t, { uTex: out.tex, uO: [x0, y0] }, [0, 0, x1 - x0, y1 - y0]); src = t.tex; o = [x0, y0]; cut = [0, 0, x1 - x0 - 1, y1 - y0 - 1]; }
    pass(P("pose"), out, { uTex: src, uD: d.tex, uG1: g1.tex, uF: bouge ? c.f : null, uSq: sq, uCut: cut, uWH: [set.W, set.H], uO: o, uWp: bouge ? f.k : 0 }, [x0, y0, x1 - x0, y1 - y0]); fait.push([x0, y0, x1, y1]);
  });
  return out.tex;
}
