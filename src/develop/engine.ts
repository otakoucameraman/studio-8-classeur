// Développer : rendu de la photo par la carte graphique. Un seul passage, en lumière linéaire :
// chaque calque ajoute ses réglages là où son masque est blanc, puis l'image est développée une fois.
import { KEYS, MAX_LAYERS, type Adj, type Crop, type Dev, type Heal, type Key } from "./types";
import { halfTable, io, type Head } from "./io";
import { bakeHeals } from "./heal";

const VEC = 5; // 17 réglages rangés par quatre
const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

const FS = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;precision highp sampler2DArray;
uniform sampler2D uSrc,uBase,uLut;uniform sampler2DArray uMask;
uniform vec2 uOut,uOff;uniform mat3 uM;uniform vec4 uRect;uniform vec2 uImg;
uniform float uGain,uRaw,uPx,uVig,uGrain,uBW,uDither,uFine;uniform bool uBypass,uFlipY;
uniform vec4 uG[${VEC}],uL[${MAX_LAYERS * VEC}],uLum[${MAX_LAYERS}];uniform float uOp[${MAX_LAYERS}];uniform int uN,uShow;uniform bool uGray,uHslOn,uGradeOn,uLutOn;
uniform vec3 uH[8];uniform vec3 uGr[3];uniform mat3 uVigM;uniform float uClip;
out vec4 o;
const vec3 LW=vec3(.2126,.7152,.0722);
uniform vec2 uCv;const float CN=1.32;
float cv(float x){float a=pow(max(x,0.),CN);return uCv.y*a/(a+uCv.x);}
float ci(float y){y=clamp(y,0.,1.);return pow(uCv.x*max(y,1e-7)/(uCv.y-y),1./CN);}
vec3 cv3(vec3 c){return vec3(cv(c.r),cv(c.g),cv(c.b));}
vec2 suv(vec2 uv){return (uv-uRect.xy)/uRect.zw;}
vec3 scene(vec2 uv){vec3 c=texture(uSrc,suv(uv)).rgb;return uRaw>.5?c*uGain:vec3(ci(c.r),ci(c.g),ci(c.b));}
float ll(vec3 c){return log2(max(dot(c,LW),1e-5));}
vec3 lab(vec3 c){c=max(c,0.);vec3 l=vec3(dot(c,vec3(.4122214708,.5363325363,.0514459929)),dot(c,vec3(.2119034982,.6806995451,.1073969566)),dot(c,vec3(.0883024619,.2817188376,.6299787005)));l=pow(l,vec3(1./3.));
 return vec3(dot(l,vec3(.2104542553,.7936177850,-.0040720468)),dot(l,vec3(1.9779984951,-2.4285922050,.4505937099)),dot(l,vec3(.0259040371,.7827717662,-.8086757660)));}
vec3 unlab(vec3 c){vec3 l=vec3(c.x+.3963377774*c.y+.2158037573*c.z,c.x-.1055613458*c.y-.0638541728*c.z,c.x-.0894841775*c.y-1.2914855480*c.z);l=l*l*l;
 return vec3(dot(l,vec3(4.0767416621,-3.3077115913,.2309699292)),dot(l,vec3(-1.2684380046,2.6097574011,-.3413193965)),dot(l,vec3(-.0041960863,-.7034186147,1.7076147010)));}
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
vec3 enc(vec3 c){c=clamp(c,0.,1.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}
const float HC[8]=float[8](.506,.96,1.92,2.48,3.40,4.61,5.24,5.72);
void main(){
 vec2 fc=gl_FragCoord.xy;if(uFlipY)fc.y=uOut.y-fc.y;fc+=uOff;
 vec2 uv=(uM*vec3(fc,1.)).xy;
 vec2 cp=abs((uVigM*vec3(fc,1.)).xy);
 if((uClip>.5&&max(cp.x,cp.y)>1.)||uv.x<uRect.x||uv.y<uRect.y||uv.x>uRect.x+uRect.z||uv.y>uRect.y+uRect.w){if(uFine>.5)discard;o=vec4(.074,.074,.082,0.);return;}
 vec3 s0=scene(uv),c=s0;float L0=ll(c);
 vec4 P[${VEC}];for(int k=0;k<${VEC};k++)P[k]=uG[k];
 float shown=0.;
 for(int i=0;i<uN;i++){float m=texture(uMask,vec3(uv,float(i))).r;
  if(uLum[i].z>.5&&m>0.){float t=sqrt(clamp(cv(exp2(L0)),0.,1.));m*=smoothstep(uLum[i].x-.08,uLum[i].x+.02,t)*(1.-smoothstep(uLum[i].y-.02,uLum[i].y+.08,t));}
  if(i==uShow)shown=m;m*=uOp[i];if(m>0.)for(int k=0;k<${VEC};k++)P[k]+=m*uL[i*${VEC}+k];}
 float ev=P[0].x,con=P[0].y,hi=P[0].z,sh=P[0].w,wh=P[1].x,bl=P[1].y,temp=P[1].z,tint=P[1].w,sat=P[2].x,vib=P[2].y,hue=P[2].z,clar=P[2].w,tex=P[3].x,haze=P[3].y,sharp=P[3].z,nr=P[3].w,soft=P[4].x;
 vec3 y;
 if(uBypass){y=uRaw>.5?mix(cv3(c),c*(cv(exp2(L0))/exp2(L0)),.35):cv3(c);}
 else{
  // Détails : bruit, netteté, texture, peau (moyennes prises autour du point).
  if(nr!=0.||tex!=0.||soft>0.||sharp>0.){
   vec2 px=uPx/uImg;float rs=uPx>1.5?1.:1.;vec2 r1=px*rs,r2=px*max(1.,uImg.x>uImg.y?uImg.x*.0011/uPx:uImg.y*.0011/uPx)*2.;
   vec3 a1=vec3(0.),bi=c;float w1=0.,wb1=1.,m2=0.,w2=0.;
   for(int i=0;i<8;i++){float a=float(i)*.7854;vec2 d=vec2(cos(a),sin(a));vec3 q=scene(uv+d*r1);a1+=q;w1+=1.;
    if(nr>0.){for(int j=1;j<4;j++){vec3 e=scene(uv+d*r1*float(j)*1.3);vec3 df=(e-c)/(max(dot(c,LW),.004));float k=exp(-dot(df,df)*mix(60.,2.,clamp(nr,0.,1.)))*exp(-float(j*j)*.12);bi+=e*k;wb1+=k;}}}
   if(tex!=0.||soft>0.)for(int i=0;i<16;i++){float a=float(i)*2.39996,r=sqrt((float(i)+.5)/16.)*3.;float q=ll(scene(uv+vec2(cos(a),sin(a))*r2*r));float k=exp(-(q-L0)*(q-L0)*2.);m2+=q*k;w2+=k;}
   if(nr>0.){vec3 n=bi/wb1;c=mix(c,n,clamp(nr*1.5,0.,1.));}
   float g=0.;
   if(sharp>0.){float d=L0-ll(a1/w1);g+=clamp(d,-.35,.35)*sharp*1.8*smoothstep(.0,.03,abs(d));}
   if(w2>0.){float d=L0-m2/w2;g+=tex*d*1.3;g-=clamp(soft,0.,1.)*d*.85*(1.-smoothstep(.25,.7,abs(d)));}
   c*=exp2(g);
  }
  c*=vec3(exp2(temp*.75),exp2(-tint*.4),exp2(-temp*.75));c*=dot(s0,LW)>0.?max(dot(s0,LW),1e-6)/max(dot(s0*vec3(exp2(temp*.75),exp2(-tint*.4),exp2(-temp*.75)),LW),1e-6):1.;
  c*=exp2(ev);
  // Lumière locale : on déplace la « base » de l'image (douce, qui respecte les bords) et on garde les détails.
  vec2 ab=texture(uBase,uv).rg;float B=ab.x*L0+ab.y,z=B+ev+2.474,dl=0.;
  dl+=hi*smoothstep(-.3,3.4,z)*1.5;
  dl+=sh*(1.-smoothstep(-4.2,.6,z))*smoothstep(-11.,-6.,z)*2.4;
  dl+=wh*smoothstep(1.,3.6,z)*1.3;
  dl+=bl*(1.-smoothstep(-5.5,-1.6,z))*2.;
  dl+=clar*(L0-B)*.85;
  if(haze!=0.){float v=haze*.28*exp2(min(B+ev,-.5));c=max(c-v,0.)/max(1.-haze*.28,.3);dl+=haze*(L0-B)*.35;}
  c*=exp2(dl);
  if(con!=0.)c=.18*pow(max(c,0.)/.18,vec3(1.+con*(con>0.?.55:.45)));
  if(uVig!=0.){vec2 v=(uVigM*vec3(fc,1.)).xy;float d=dot(v,v);c*=exp2(uVig*2.2*smoothstep(.25,2.1,d));}
  float l=max(dot(c,LW),1e-6);y=mix(cv3(c),c*(cv(l)/l),.35*uRaw);
 }
 y=max(y,0.);
 if(!uBypass){
  float over=max(max(y.r,y.g),y.b);if(over>1.){float l=min(dot(y,LW),1.);y=l+(y-l)*min(1.,(1.-l)/max(over-l,1e-5));}
  if(uLutOn){vec3 g=enc(y);g=vec3(texture(uLut,vec2(g.r*.99609+.00195,.5)).r,texture(uLut,vec2(g.g*.99609+.00195,.5)).r,texture(uLut,vec2(g.b*.99609+.00195,.5)).r);y=mix(g/12.92,pow((g+.055)/1.055,vec3(2.4)),step(.04045,g));}
  vec3 k=lab(y);float C=length(k.yz),h=atan(k.z,k.y);if(h<0.)h+=6.28318;
  float dh=hue*.6,ds=1.,dL=0.;
  if(uHslOn){vec3 v=vec3(0.);for(int i=0;i<8;i++){float a=HC[i],n=HC[(i+1)%8];if(n<a)n+=6.28318;float q=h<a-1e-4&&i==7?h+6.28318:h;if(q>=a&&q<n){float t=(q-a)/(n-a);t=t*t*(3.-2.*t);v=mix(uH[i],uH[(i+1)%8],t);}}
   float w=smoothstep(.01,.06,C);dh+=v.x*.55*w;ds*=1.+v.y*w;dL+=v.z*.22*smoothstep(.0,.15,C);}
  float skin=exp(-pow((h-.95)/.45,2.));
  ds*=(1.+sat)*(1.+vib*(1.-smoothstep(.02,.24,C))*(1.-.55*skin));
  k.x+=dL*k.x;h+=dh;C*=max(ds,0.);k.yz=C*vec2(cos(h),sin(h));
  if(uBW>.5)k.yz=vec2(0.);
  if(uGradeOn){float t=clamp(k.x,0.,1.);vec3 w=vec3(1.-smoothstep(.15,.6,t),0.,smoothstep(.5,.92,t));w.y=1.-w.x-w.z;for(int i=0;i<3;i++){k.yz+=uGr[i].xy*w[i];k.x*=1.+uGr[i].z*w[i]*.5;}}
  y=unlab(k);
  // Couleur trop vive pour l'écran : on réduit la saturation sans changer la teinte.
  float gl=clamp(dot(y,LW),0.,1.),mx=max(max(y.r,y.g),y.b),mn=min(min(y.r,y.g),y.b),gs=1.;
  if(mx>1.)gs=min(gs,(1.-gl)/max(mx-gl,1e-5));if(mn<0.)gs=min(gs,gl/max(gl-mn,1e-5));
  y=gl+(y-gl)*mix(1.,gs,.85);
  if(uGrain>0.){vec2 g=uv*uImg/max(uImg.x,uImg.y)*1700.;float n=(noise(g)+noise(g*1.9+7.)*.6-.8);float t=clamp(k.x,0.,1.);y*=exp2(n*uGrain*1.1*(1.-.55*t));}
 }
 vec3 e=enc(y);
 if(uGray)e=vec3(shown);else if(uShow>=0)e=mix(e,vec3(1.,.12,.08),shown*.5);
 e+=(hash(fc)-.5)*uDither;
 o=vec4(e,1.);
}`;

export interface Geo {
  /** Taille de l'image de sortie (recadrée) en pixels pleine définition. */
  w: number; h: number;
  /** Pixel de sortie -> fraction de l'image (matrice 3x3 en colonnes). */
  m: number[];
}

/** Géométrie : recadrage et redressement. `whole` : image entière, seulement redressée (outil de recadrage). */
export function geometry(fw: number, fh: number, crop: Crop | null, whole = false): Geo {
  const a = ((crop?.angle ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const w = crop && !whole ? crop.w * fw : fw, h = crop && !whole ? crop.h * fh : fh;
  const cx = crop && !whole ? (crop.cx - 0.5) * fw : 0, cy = crop && !whole ? (crop.cy - 0.5) * fh : 0;
  // p sortie -> repère tourné (centre) -> image
  const tx = cx - w / 2, ty = cy - h / 2;
  return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)), m: [c / fw, -s / fh, 0, s / fw, c / fh, 0, (c * tx + s * ty) / fw + 0.5, (-s * tx + c * ty) / fh + 0.5, 1] };
}

export const mul3 = (a: number[], b: number[]): number[] => {
  const o = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[j * 3 + i] += a[k * 3 + i] * b[j * 3 + k];
  return o;
};
export const apply3 = (m: number[], x: number, y: number): [number, number] => [m[0] * x + m[3] * y + m[6], m[1] * x + m[4] * y + m[7]];
export function inv3(m: number[]): number[] {
  const [a, b, , c, d, , e, f] = m, k = 1 / (a * d - b * c);
  return [d * k, -b * k, 0, -c * k, a * k, 0, (c * f - d * e) * k, (b * e - a * f) * k, 1];
}

const CN = 1.32;
/** Courbe de base (la même que dans develop.rs) : le gris moyen reste à 18 %, le blanc du capteur devient blanc. */
export function curveFor(h: { raw: boolean; gain: number }): [number, number] {
  const W = Math.max(1, h.raw ? h.gain * 1.3 : 8) ** CN, a = 0.18 ** CN, S = (0.82 * a) / (0.18 - a / W);
  return [S, 1 + S / W];
}

interface Tex { tex: WebGLTexture; x: number; y: number; w: number; h: number; px: number }

/** Courbe lissée (sans dépassement) passant par les points, en 256 valeurs. */
export function curveTable(pts: [number, number][]): Float32Array {
  const p = [...pts].sort((a, b) => a[0] - b[0]), n = p.length, t = new Float32Array(256);
  const d: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / Math.max(1e-5, p[i + 1][0] - p[i][0]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  for (let i = 0, k = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= p[0][0]) { t[i] = p[0][1]; continue; }
    if (x >= p[n - 1][0]) { t[i] = p[n - 1][1]; continue; }
    while (x > p[k + 1][0]) k++;
    const w = p[k + 1][0] - p[k][0], u = (x - p[k][0]) / w, u2 = u * u, u3 = u2 * u;
    t[i] = Math.min(1, Math.max(0, (2 * u3 - 3 * u2 + 1) * p[k][1] + (u3 - 2 * u2 + u) * w * m[k] + (3 * u2 - 2 * u3) * p[k + 1][1] + (u3 - u2) * w * m[k + 1]));
  }
  return t;
}

export class Engine {
  gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private loc = new Map<string, WebGLUniformLocation | null>();
  private base: WebGLTexture; private lut: WebGLTexture; private masks: WebGLTexture | null = null;
  private maskKey = ""; private uploaded: (Uint8Array | null)[] = [];
  private lutKey = "";
  main: Tex | null = null; detail: Tex | null = null;
  head: Head | null = null;
  /** Aperçu d'origine et aperçu réparé (demi-précision). */
  orig: Uint16Array | null = null; healed: Uint16Array | null = null;
  private healKeys: string[] = [];
  mw = 0; mh = 0;

  constructor(public canvas: HTMLCanvasElement) {
    // preserveDrawingBuffer : l'histogramme et les masques calculent aussi sur cette surface ; sans cela, WebKit
    // remettrait à l'écran l'image d'avant.
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("La carte graphique de cet ordinateur ne permet pas le développement.");
    this.gl = gl;
    if (!gl.getExtension("EXT_color_buffer_float")) console.warn("export 16 bits réduit à 8 bits");
    const sh = (t: number, s: string) => { const o = gl.createShader(t)!; gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error("rendu : " + gl.getShaderInfoLog(o)); return o; };
    this.prog = gl.createProgram()!; gl.attachShader(this.prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(this.prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(this.prog);
    if (!gl.getProgramParameter(this.prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error("rendu : " + gl.getProgramInfoLog(this.prog));
    this.base = this.tex(gl.LINEAR); this.lut = this.tex(gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindVertexArray(gl.createVertexArray());
  }
  private u(n: string) { let l = this.loc.get(n); if (l === undefined) { l = this.gl.getUniformLocation(this.prog, n); this.loc.set(n, l); } return l; }
  private tex(f: number): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t;
  }
  private upload(w: number, h: number, px: Uint16Array): WebGLTexture {
    const gl = this.gl, t = this.tex(gl.LINEAR); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, w, h, 0, gl.RGB, gl.HALF_FLOAT, px); return t;
  }

  /** Nouvelle photo : aperçu, base de lumière. */
  setPhoto(head: Head, px: Uint16Array, mw: number, mh: number) {
    const gl = this.gl; if (this.main) gl.deleteTexture(this.main.tex); this.dropDetail();
    this.head = head; this.orig = px; this.healed = px; this.healKeys = []; this.mw = mw; this.mh = mh;
    this.main = { tex: this.upload(head.w, head.h, px), x: 0, y: 0, w: 1, h: 1, px: Math.max(head.fullW, head.fullH) / Math.max(head.w, head.h) };
    this.setBase(); this.uploaded = []; this.maskKey = "";
  }
  dropDetail() { if (this.detail) this.gl.deleteTexture(this.detail.tex); this.detail = null; }

  /** Filtre guidé : base = a × L + b, calculée en petit, valable à toutes les définitions. */
  private setBase() {
    const { w, h, raw, gain } = this.head!, px = this.healed!, T = halfTable(), k = Math.max(1, Math.max(w, h) / 560), W = Math.max(4, Math.round(w / k)), H = Math.max(4, Math.round(h / k)), L = new Float32Array(W * H);
    const [S, M] = curveFor(this.head!), ci = (y: number) => { y = Math.min(1, Math.max(1e-7, y)); return ((S * y) / (M - y)) ** (1 / CN); };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let a = 0, n = 0;
      const y0 = Math.floor((y * h) / H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / H)), x0 = Math.floor((x * w) / W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / W));
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
        const q = (j * w + i) * 3; let r = T[px[q]], g = T[px[q + 1]], b = T[px[q + 2]];
        if (raw) { r *= gain; g *= gain; b *= gain; } else { r = ci(r); g = ci(g); b = ci(b); }
        a += Math.log2(Math.max(1e-5, 0.2126 * r + 0.7152 * g + 0.0722 * b)); n++;
      }
      L[y * W + x] = a / n;
    }
    const R = Math.round(Math.max(W, H) * 0.03), box = (s: Float32Array) => boxBlur(s, W, H, R);
    const mu = box(L), sq = new Float32Array(L.length); for (let i = 0; i < L.length; i++) sq[i] = L[i] * L[i];
    const m2 = box(sq), A = new Float32Array(L.length), Bt = new Float32Array(L.length);
    for (let i = 0; i < L.length; i++) { const v = Math.max(0, m2[i] - mu[i] * mu[i]); A[i] = v / (v + 0.35); Bt[i] = mu[i] * (1 - A[i]); }
    const a = box(A), b = box(Bt), rg = new Float32Array(L.length * 2); for (let i = 0; i < L.length; i++) { rg[i * 2] = a[i]; rg[i * 2 + 1] = b[i]; }
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.base); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, W, H, 0, gl.RG, gl.FLOAT, rg);
  }

  /** Retouches : appliquées sur l'aperçu, la suite du rendu ne voit que l'image réparée. */
  setHeals(list: Heal[]) {
    const keys = list.map((q) => JSON.stringify(q)), old = this.healKeys; if (!this.orig || (keys.length === old.length && keys.every((k, i) => k === old[i]))) return;
    const { w, h } = this.head!, more = old.length > 0 && old.length <= keys.length && old.every((k, i) => k === keys[i]);
    // Une retouche de plus : on part de l'image déjà réparée.
    this.healed = !list.length ? this.orig : more ? bakeHeals(this.healed!, w, h, list.slice(old.length)) : bakeHeals(this.orig.slice(), w, h, list);
    this.healKeys = keys;
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.main!.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGB, gl.HALF_FLOAT, this.healed); this.dropDetail();
  }

  setDetail(r: { x: number; y: number; w: number; h: number; px: Uint16Array }) {
    this.dropDetail(); const { fullW, fullH } = this.head!;
    this.detail = { tex: this.upload(r.w, r.h, r.px), x: r.x / fullW, y: r.y / fullH, w: r.w / fullW, h: r.h / fullH, px: 1 };
  }

  private setMasks(d: Dev) {
    const gl = this.gl, need = Math.min(MAX_LAYERS, Math.max(1, d.layers.length)), key = `${this.mw}x${this.mh}`;
    const have = this.uploaded.length;
    if (!this.masks || key !== this.maskKey || have < need) {
      if (this.masks) gl.deleteTexture(this.masks);
      const depth = Math.min(MAX_LAYERS, key === this.maskKey ? Math.max(need, have * 2) : Math.max(need, 4));
      this.masks = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, this.mw, this.mh, depth);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, p, gl.LINEAR);
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, p, gl.CLAMP_TO_EDGE);
      this.maskKey = key; this.uploaded = new Array(depth).fill(null);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks);
    d.layers.slice(0, MAX_LAYERS).forEach((l, i) => { if (this.uploaded[i] !== l.mask) { gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, this.mw, this.mh, 1, gl.RED, gl.UNSIGNED_BYTE, l.mask); this.uploaded[i] = l.mask; } });
  }
  /** Masque en cours de peinture : seulement le morceau modifié. */
  touchMask(i: number, m: Uint8Array, x: number, y: number, w: number, h: number) {
    if (!this.masks || this.uploaded[i] === undefined) return; const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, this.mw); gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, this.mh); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, i, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, m);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0); this.uploaded[i] = m;
  }

  private setLut(d: Dev) {
    const k = JSON.stringify(d.curve); if (k === this.lutKey) return; this.lutKey = k;
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.lut); const t = curveTable(d.curve), h = new Uint16Array(256); t.forEach((v, i) => (h[i] = Math.round(v * 65535)));
    const f = new Float32Array(t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, 256, 1, 0, gl.RED, gl.FLOAT, f);
  }

  private pack(a: Adj): number[] {
    const g = (k: Key) => (k === "ev" ? a.ev : a[k] / 100), o = KEYS.map(g); while (o.length < VEC * 4) o.push(0); return o;
  }

  /** Dessine l'image. `m` : pixel de sortie -> fraction de l'image. */
  draw(d: Dev, o: { w: number; h: number; m: number[]; off?: [number, number]; geo: Geo; view: number[]; fb?: WebGLFramebuffer | null; src?: Tex; show?: number; gray?: boolean; bypass?: boolean; whole?: boolean; flip?: boolean; dither?: number }) {
    const gl = this.gl; if (!this.main || !this.head || gl.isContextLost()) return;
    this.setMasks(d); this.setLut(d);
    gl.useProgram(this.prog); gl.bindFramebuffer(gl.FRAMEBUFFER, o.fb ?? null); gl.viewport(0, 0, o.w, o.h);
    const u = (n: string) => this.u(n), { fullW, fullH, gain, raw } = this.head;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.base); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.lut); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u("uSrc"), 0); gl.uniform1i(u("uBase"), 1); gl.uniform1i(u("uLut"), 2); gl.uniform1i(u("uMask"), 3);
    gl.uniform2f(u("uOut"), o.w, o.h); gl.uniform2f(u("uOff"), ...(o.off ?? [0, 0])); gl.uniformMatrix3fv(u("uM"), false, o.m); gl.uniform2f(u("uImg"), fullW, fullH);
    gl.uniform1f(u("uGain"), gain); gl.uniform1f(u("uRaw"), raw ? 1 : 0); gl.uniform2f(u("uCv"), ...curveFor(this.head)); gl.uniform1f(u("uVig"), d.vig / 100); gl.uniform1f(u("uGrain"), d.grain / 100); gl.uniform1f(u("uBW"), d.bw ? 1 : 0); gl.uniform1f(u("uDither"), o.dither ?? 1 / 255);
    gl.uniform1i(u("uBypass"), o.bypass ? 1 : 0); gl.uniform1i(u("uFlipY"), o.flip === false ? 0 : 1);
    // Vignettage : coordonnées -1..1 dans l'image recadrée.
    gl.uniformMatrix3fv(u("uVigM"), false, mul3([2 / o.geo.w, 0, 0, 0, 2 / o.geo.h, 0, -1, -1, 1], o.view));
    gl.uniform1f(u("uClip"), o.whole ? 0 : 1);
    gl.uniform4fv(u("uG[0]"), this.pack(d.adj));
    const on = d.layers.slice(0, MAX_LAYERS), L: number[] = [], lum: number[] = [], op: number[] = [];
    on.forEach((l) => { L.push(...this.pack(l.adj)); lum.push(l.lum?.[0] ?? 0, l.lum?.[1] ?? 1, l.lum ? 1 : 0, 0); op.push(l.on ? l.op / 100 : 0); });
    gl.uniform1i(u("uN"), on.length); if (on.length) { gl.uniform4fv(u("uL[0]"), L); gl.uniform4fv(u("uLum[0]"), lum); gl.uniform1fv(u("uOp[0]"), op); }
    gl.uniform1i(u("uShow"), o.show ?? -1); gl.uniform1i(u("uGray"), o.gray && (o.show ?? -1) >= 0 ? 1 : 0);
    gl.uniform1i(u("uHslOn"), d.hsl.some((b) => b.some((v) => v)) ? 1 : 0); gl.uniform3fv(u("uH[0]"), d.hsl.flat().map((v) => v / 100));
    gl.uniform1i(u("uGradeOn"), d.grade.some((g) => g.s || g.l) ? 1 : 0);
    gl.uniform3fv(u("uGr[0]"), d.grade.flatMap((g) => [Math.cos((g.h * Math.PI) / 180) * (g.s / 100) * 0.09, Math.sin((g.h * Math.PI) / 180) * (g.s / 100) * 0.09, g.l / 100]));
    gl.uniform1i(u("uLutOn"), d.curve.length > 2 || d.curve[0].join() !== "0,0" || d.curve[1].join() !== "1,1" ? 1 : 0);
    for (const [k, t] of (o.src ? [o.src] : [this.main, this.detail]).entries()) {
      if (!t) continue;
      gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.uniform4f(u("uRect"), t.x, t.y, t.w, t.h); gl.uniform1f(u("uPx"), t.px); gl.uniform1f(u("uFine"), k > 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  /** Petite image rendue et relue : histogramme, reconnaissance, pinceau magique. Lignes de haut en bas. */
  snapshot(d: Dev, edge: number, whole = false, bypass = false): { w: number; h: number; data: Uint8ClampedArray } {
    const gl = this.gl, { fullW, fullH } = this.head!, geo = geometry(fullW, fullH, whole ? null : d.crop), k = edge / Math.max(geo.w, geo.h), w = Math.max(1, Math.round(geo.w * k)), h = Math.max(1, Math.round(geo.h * k));
    const t = this.tex(gl.NEAREST); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const v = [geo.w / w, 0, 0, 0, geo.h / h, 0, 0, 0, 1];
    this.draw(d, { w, h, geo, view: v, m: mul3(geo.m, v), fb, src: this.main!, flip: false, dither: 0, bypass });
    const data = new Uint8ClampedArray(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t);
    return { w, h, data };
  }

  /** Export en pleine définition, morceau par morceau : la photo doit être ouverte dans ce moteur. */
  async export(path: string, d: Dev, opts: { deep: boolean; finish: Record<string, unknown>; progress?: (k: number) => void }): Promise<string> {
    const gl = this.gl, { fullW, fullH } = this.head!, geo = geometry(fullW, fullH, d.crop), id = await io.sheet(geo.w, geo.h, opts.deep), S = 1536, float = opts.deep && !!gl.getExtension("EXT_color_buffer_float");
    this.setHeals(d.heals);
    const t = this.tex(gl.NEAREST); if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, S, S, 0, gl.RGBA, gl.FLOAT, null); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const total = Math.ceil(geo.w / S) * Math.ceil(geo.h / S); let n = 0; const head = this.head;
    try {
      for (let y = 0; y < geo.h; y += S) for (let x = 0; x < geo.w; x += S) {
        const w = Math.min(S, geo.w - x), h = Math.min(S, geo.h - y), cs = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([a, b]) => apply3(geo.m, a, b)), M = 24;
        const x0 = Math.max(0, Math.floor(Math.min(...cs.map((c) => c[0])) * fullW) - M), x1 = Math.min(fullW, Math.ceil(Math.max(...cs.map((c) => c[0])) * fullW) + M), y0 = Math.max(0, Math.floor(Math.min(...cs.map((c) => c[1])) * fullH) - M), y1 = Math.min(fullH, Math.ceil(Math.max(...cs.map((c) => c[1])) * fullH) + M);
        const r = await io.region(path, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), d.heals);
        if (this.head !== head) throw new Error("La photo a changé pendant l'export.");
        const src: Tex = { tex: this.upload(r.w, r.h, r.px), x: r.x / fullW, y: r.y / fullH, w: r.w / fullW, h: r.h / fullH, px: 1 }, I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
        this.draw(d, { w, h, off: [x, y], geo, view: I, m: geo.m, fb, src, flip: false, dither: opts.deep ? 0 : 1 / 255 });
        let out: Uint8Array;
        if (opts.deep) {
          const v = new Uint16Array(w * h * 3);
          if (float) { const p = new Float32Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, p); for (let i = 0, k = 0; i < p.length; i += 4) for (let c = 0; c < 3; c++) v[k++] = Math.round(Math.min(1, Math.max(0, p[i + c])) * 65535); }
          else { const p = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p); for (let i = 0, k = 0; i < p.length; i += 4) for (let c = 0; c < 3; c++) v[k++] = p[i + c] * 257; }
          out = new Uint8Array(v.buffer);
        } else { const p = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p); out = new Uint8Array(w * h * 3); for (let i = 0, k = 0; i < p.length; i += 4) { out[k++] = p[i]; out[k++] = p[i + 1]; out[k++] = p[i + 2]; } }
        gl.deleteTexture(src.tex); await io.put(id, x, y, w, h, out); opts.progress?.(++n / total);
      }
    } finally { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t); }
    return io.finish(id, opts.finish);
  }
}

/** Moyenne glissante (deux passages), bords compris. */
export function boxBlur(s: Float32Array, w: number, h: number, r: number): Float32Array {
  const t = new Float32Array(s.length), o = new Float32Array(s.length); r = Math.max(1, Math.min(r, Math.min(w, h) - 1));
  for (let y = 0; y < h; y++) {
    let a = 0, n = 0; const q = y * w;
    for (let x = 0; x <= r && x < w; x++) { a += s[q + x]; n++; }
    for (let x = 0; x < w; x++) { t[q + x] = a / n; if (x + r + 1 < w) { a += s[q + x + r + 1]; n++; } if (x - r >= 0) { a -= s[q + x - r]; n--; } }
  }
  const a = new Float64Array(w); let n = 0;
  for (let y = 0; y <= r && y < h; y++) { for (let x = 0; x < w; x++) a[x] += t[y * w + x]; n++; }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) o[y * w + x] = a[x] / n;
    if (y + r + 1 < h) { const q = (y + r + 1) * w; for (let x = 0; x < w; x++) a[x] += t[q + x]; n++; }
    if (y - r >= 0) { const q = (y - r) * w; for (let x = 0; x < w; x++) a[x] -= t[q + x]; n--; }
  }
  return o;
}
