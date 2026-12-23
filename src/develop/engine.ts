// Développer : rendu de la photo par la carte graphique. Un seul passage, en lumière linéaire :
// chaque calque ajoute ses réglages là où son masque est blanc, puis l'image est développée une fois.
import { iaOn, CHANS, flatCurve, flatLev, KEYS, LCHANS, MAX_LAYERS, portraitActive, type Curves, type Lev, type Levels, type Adj, type Crop, type Dev, type Heal, type Key, type PKey } from "./types";
import { halfTable, io, type Head } from "./io";
import { bakeHeals } from "./heal";
import { spotHeals, type Maps } from "./portrait";
import { bandsOf, inkUniform, LOOKS, plageUniform } from "./couleurs";
import { MAX_PLAGES } from "./types";
import { faceActive, faceField, Field, remodelActive, type Warp } from "./remodeler";
import type { Pt } from "./types";

const VEC = 5; // 17 réglages rangés par quatre
const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

const FS = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;precision highp sampler2DArray;
uniform sampler2D uSrc,uBase,uLut;float lut(float v,float r){return texture(uLut,vec2(clamp(v,0.,1.)*.9990234+.0004883,(r+.5)*.25)).r;}uniform sampler2DArray uMask;
uniform sampler2D uWarp;uniform bool uWarpOn;uniform vec2 uWarpN;uniform vec2 uOut,uOff;uniform mat3 uM;uniform vec4 uRect;uniform vec2 uImg;
uniform float uGain,uRaw,uPx,uVig,uGrain,uBW,uDither,uFine;uniform bool uBypass,uFlipY;
uniform vec4 uG[${VEC}],uL[${MAX_LAYERS * VEC}],uLum[${MAX_LAYERS}];uniform float uOp[${MAX_LAYERS}];uniform int uN,uShow;uniform bool uGray,uHslOn,uGradeOn,uLutOn,uLumOn;
uniform sampler2DArray uPz,uPw,uPb;uniform bool uPon;uniform vec4 uP[12];uniform vec3 uPlip,uPblush,uPhair,uPmatch,uPtone;
uniform vec3 uH[8];uniform vec3 uGr[3];uniform mat3 uVigM;uniform float uClip;uniform vec3 uAir;
uniform bool uRdOn,uSelOn;uniform vec2 uRd;uniform vec3 uRh[8];uniform float uLin;uniform vec4 uS[9],uQ[${MAX_PLAGES * 2}];uniform int uQn,uQs;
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
float lim(float d,float a){return d/sqrt(1.+d*d/(a*a*.36));}
// Retouche portrait : un facteur par couleur, calculé à partir des cartes de portrait.ts.
vec3 portrait(vec2 uv,vec3 c,float L,float base,out float rep){rep=0.;
 vec4 z0=texture(uPz,vec3(uv,0.)),z1=texture(uPz,vec3(uv,1.)),z2=texture(uPw,vec3(uv,0.)),z3=texture(uPw,vec3(uv,1.)),z4=texture(uPw,vec3(uv,2.)),z5=texture(uPw,vec3(uv,3.));
 if(z0==vec4(0.)&&z1==vec4(0.)&&z2.a==0.&&z3==vec4(0.)&&z4==vec4(0.))return vec3(1.);
 vec4 A=texture(uPb,vec3(uv,0.)),B=texture(uPb,vec3(uv,1.));
 vec3 s=max(c,1e-5);vec2 cur=clamp(vec2(log2(s.r/s.g),log2(s.b/s.g)),-6.,6.),q=vec2(0.);float g=0.;
 vec4 S=z0.r*uP[0]+z0.g*uP[1],V=z0.r*uP[2]+z0.g*uP[3];
 float skin=step(.004,z0.r+z0.g),fine=clamp(L-A.r,-1.2,1.2)*skin,d1=A.g*skin,d2=A.b*skin,d3=A.a*skin;
 // Dodge & burn : creux éclaircis, bosses assombries, sans toucher au grain de peau. Puis lissage par fréquences.
 // Les deux curseurs se cumulent sans jamais dépasser le relief mesuré : k1 (pores, petites taches), k2 (plaques, poches), k3 (modelé).
 // Plus on pousse, plus les écarts forts (rides, boutons, cernes) sont pris : à faible dose seuls les petits défauts partent.
 float k1=1.-(1.-.94*S.y)*(1.-.55*S.x),k2=1.-(1.-.62*S.y)*(1.-.94*S.x),k3=.10*S.y+.30*S.x;
 // Peau « ouverte » (front, joues, menton) : correction large. Nez, creux des yeux, plis, bord des lèvres : correction étroite, la forme reste. Corps : entre les deux.
 float open=clamp((1.-clamp(max(max(z3.a,z0.b),max(z2.b,z5.g)),0.,1.))*z0.r+.45*z0.g,0.,1.);
 float c1=k1*lim(d1,.30+1.0*k1*open),c2=k2*lim(d2,.34+.7*k2*open),c3=k3*lim(d3,.40);
 g+=c1+c2+c3-S.y*lim(fine,.30)*.25;
 g+=S.z*fine*(S.z>0.?.9:.7);
 float w=(dot(z2.rgb,uP[4].xyz)+z5.r*uP[10].w+dot(z5.gb,uP[11].xy));g+=w*(max(d1,0.)*(1.-k1*.8)+max(d2,0.)*.85*(1.-k2*.8)+max(-fine,0.)*.8);
 float ci=z0.b*uP[4].w;g+=ci*(B.b*.95+(lim(d1,.5)*.5+lim(d2,.6)*.5)*(1.-max(k1,k2)));
 float sp=max(0.,-((d1-c1)*.5+(d2-c2)+(d3-c3)*.7)-.07);g-=V.x*sp*1.15; /* brillance : ce qui reste plus clair que la peau autour, une fois le lissage fait */
 q+=B.xy*skin*clamp(S.w*.95+V.x*smoothstep(0.,.45,sp)*.7+ci*.55,0.,1.);
 g+=V.y*.7;q+=V.z*vec2(.16,-.26);
 q+=z0.g*uP[7].z*uPmatch.xy;g+=z0.g*uP[7].z*uPmatch.z*.4;
 // Teint : toute la peau ramenée vers un même teint. Nuance et saturation se règlent à part, puis la lumière des grandes zones.
 vec3 U=uP[10].xyz*clamp(z0.r+z0.g,0.,1.);if(U.x+U.y+U.z>0.){vec2 now=cur+q;float r0=length(now),r1=length(uPtone.xy),a1=r1>1e-4?atan(uPtone.y,uPtone.x):0.,a0=r0>1e-4?atan(now.y,now.x):a1,da=r1>1e-4?a1-a0:0.;da-=6.28318*floor(da/6.28318+.5);
  float a=a0+da*U.x*.9,r=mix(r0,r1,U.y*.9);q+=r*vec2(cos(a),sin(a))-now;g+=U.z*.75*lim(uPtone.z-(A.r+A.g+A.b+A.a),.9);}
 // Tatouage estompé : lumière et couleur de la peau nue autour, avec un peu de grain. Barbe : lumière et relief.
 float tt=z4.g*uP[7].w;if(tt>0.){vec4 K=texture(uPb,vec3(uv,2.));g+=tt*(clamp(K.r-L,-2.5,6.)+(noise(uv*uImg/max(uImg.x,uImg.y)*1500.)-.5)*.09);q+=tt*(K.gb-cur);}
 g+=z4.r*(uP[9].z*.9+uP[9].w*(L-base)*.6);
 // Yeux, dents.
 float it=L-base;g+=z1.r*(uP[5].x*1.1+uP[5].y*it*.5);q+=z1.r*uP[5].z*cur*.8;
 g+=z1.g*uP[5].w*.6;q-=z1.g*uP[6].x*.75*(cur-vec2(.02,.02));
 g+=z1.b*uP[6].y*.6;q-=z1.b*uP[6].z*.8*(cur-vec2(.10,-.17));
 // Maquillage.
 g+=z1.a*(uP[7].x*.5+uP[6].w*uPlip.z);q+=z1.a*uP[6].w*(uPlip.xy-cur)*.8;
 q+=z2.a*uP[7].y*uPblush.xy;g+=z2.a*uP[7].y*uPblush.z;
 g+=-z3.r*uP[8].x*.62+z3.g*uP[8].y*.55-z3.b*uP[8].z*.8;
 // Cheveux.
 float hl=smoothstep(.0,1.1,it);g+=z0.a*(uP[8].w*(it*.45+hl*.4)+uP[9].x*.9);
 q+=z0.a*uP[9].y*(uPhair.xy-cur)*.85;g+=z0.a*uP[9].y*uPhair.z*(.6+.4*smoothstep(-1.,.6,it));
 // Mèches lissées le long de leur sens ; cheveux isolés ramenés à ce qu'il y a autour.
 float hs=z0.a*uP[2].w;if(hs>0.)g+=hs*texture(uPb,vec3(uv,2.)).a*.95;float fw=z4.b*uP[3].w;if(fw>0.)g+=fw*clamp(B.a-L,-2.5,2.5);
 rep=clamp(tt+fw,0.,1.);
 vec3 e=exp2(vec3(q.x,0.,q.y));return e*exp2(clamp(g,-2.5,2.5+tt*4.))*max(dot(s,LW),1e-6)/max(dot(s*e,LW),1e-6);
}
const float HC[8]=float[8](.506,.96,1.92,2.48,3.40,4.61,5.24,5.72);
// Couleur trop vive pour l'écran : on réduit la saturation sans changer la teinte.
vec3 gam(vec3 y,float k){float gl=clamp(dot(y,LW),0.,1.),mx=max(max(y.r,y.g),y.b),mn=min(min(y.r,y.g),y.b),gs=1.;
 if(mx>1.)gs=min(gs,(1.-gl)/max(mx-gl,1e-5));if(mn<0.)gs=min(gs,gl/max(gl-mn,1e-5));
 return gl+(y-gl)*mix(1.,gs,k);}
float hue1(vec3 k){float h=atan(k.z,k.y);return h<0.?h+6.28318:h;}
// Rendu « Linéaire » : proportionnel à la lumière jusqu'à .25, puis une épaule douce qui amène le blanc du capteur (uLin) à 1.
float tn(float x){x=max(x,0.);if(x<.25)return x;float X=(uLin-.25)/.75,t=(x-.25)/.75;return .25+.75*t*(1.+t/(X*X))/(1.+t);}
// Rendu de départ : la lumière suit une courbe en S (noir, gris moyen et blanc fixes) et la couleur garde sa teinte.
vec3 rendu(vec3 y){vec3 k=lab(y);float x=clamp(k.x,0.,1.),C=length(k.yz),h=hue1(k);
 k*=1.+uRd.x*(1.-x)*(x-.565);
 vec3 v=vec3(0.);for(int i=0;i<8;i++){float a=HC[i],n=HC[(i+1)%8];if(n<a)n+=6.28318;float q=h<a-1e-4&&i==7?h+6.28318:h;if(q>=a&&q<n)v=mix(uRh[i],uRh[(i+1)%8],smoothstep(a,n,q));}
 float skin=exp(-pow((h-.95)/.45,2.));
 k*=1.+v.z*smoothstep(0.,.15,C);
 float s=(1.+v.y*smoothstep(.01,.06,C))*(1.+uRd.y*(uRd.y>0.?1.-.75*skin:1.));
 // Une couleur déjà au bord de ce que l'écran peut montrer n'est pas poussée plus loin.
 if(s>1.)s=1.+(s-1.)*smoothstep(0.,.4,min(min(y.r,y.g),y.b)/max(dot(y,LW),1e-4));
 k.yz*=s;
 return gam(unlab(k),1.);}
// Correction sélective : chaque point reçoit un mélange lissé des encres des familles voisines. Rien pour sa famille : il ressort tel quel.
const float SC[6]=float[6](.506,1.92,2.48,3.40,4.61,5.72);
vec3 selec(vec3 y){vec3 k=lab(y);float C=length(k.yz),h=hue1(k),cw=smoothstep(.008,.2,C),n=1.-smoothstep(.04,.18,C);vec4 d=vec4(0.);
 if(cw>0.)for(int i=0;i<6;i++){float a=SC[i],b=SC[(i+1)%6];if(b<a)b+=6.28318;float q=h<SC[0]&&i==5?h+6.28318:h;if(q>=a&&q<b)d=mix(uS[i],uS[(i+1)%6],smoothstep(a,b,q))*cw;}
 float bk=1.-smoothstep(.12,.45,k.x),wt=smoothstep(.6,.98,k.x);d+=n*(uS[6]*wt+uS[7]*(1.-wt-bk)+uS[8]*bk);
 if(d==vec4(0.))return y;d=clamp(d,-1.,1.);
 if(d.w>0.)y=gam(unlab(k*(1.-.35*d.w)),1.);
 // Éclaircir : la lumière monte vers le blanc ; le petit terme .003 évite d'étirer les tout derniers noirs (paliers, bruit).
 else if(d.w<0.){float x3=k.x*k.x*k.x,q=pow(x3+.003,1./3.),u=q-(1.-q)*.35*d.w;y=gam(unlab(vec3(pow(max(x3+u*u*u-q*q*q,0.),1./3.),k.yz)),1.);}
 vec3 e=d.xyz*.6;if(e==vec3(0.))return y;vec3 g=enc(y);g=mix(g*(1.-e),g-(1.-g)*e,step(e,vec3(0.)));
 return mix(g/12.92,pow((g+.055)/1.055,vec3(2.4)),step(.04045,g));}
void main(){
 vec2 fc=gl_FragCoord.xy;if(uFlipY)fc.y=uOut.y-fc.y;fc+=uOff;
 vec2 uv=(uM*vec3(fc,1.)).xy;
 vec2 cp=abs((uVigM*vec3(fc,1.)).xy);
 bool gone=(uClip>.5&&max(cp.x,cp.y)>1.)||min(uv.x,uv.y)<0.||max(uv.x,uv.y)>1.;
 // Remodelage : ce point de la photo est pris un peu à côté ; masques, peau et détails suivent.
 if(uWarpOn&&!gone)uv=clamp(uv+texture(uWarp,(uv*uWarpN+.5)/(uWarpN+1.)).xy,0.,1.);
 if(gone||uv.x<uRect.x||uv.y<uRect.y||uv.x>uRect.x+uRect.z||uv.y>uRect.y+uRect.w){if(uFine>.5)discard;o=vec4(.074,.074,.082,0.);return;}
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
  // Le portrait part de la couleur déjà nettoyée : ce qu'il remplace (tatouage, cheveu isolé) ne revient pas par la netteté ou la clarté.
  vec4 ab4=texture(uBase,uv);vec2 ab=ab4.rg;float B=ab.x*L0+ab.y,rep=0.;if(uPon){float L1=ll(c);c*=portrait(uv,c,L1,ab.x*L1+ab.y,rep);}
  // Voile : sa couleur (uAir) et son épaisseur en chaque point viennent de la photo ; on retire juste ce qu'il faut. En négatif, on en ajoute.
  if(haze>0.){float te=max(1.-haze*(1.-clamp(ab4.b*L0+ab4.a,0.,1.)),.22);c=max(c-uAir*(1.-te),0.)/te;}else if(haze<0.)c=mix(c,uAir*(.55/max(dot(uAir,LW),1e-4)),-haze*.5);
  c*=vec3(exp2(temp*.75),exp2(-tint*.4),exp2(-temp*.75));c*=dot(s0,LW)>0.?max(dot(s0,LW),1e-6)/max(dot(s0*vec3(exp2(temp*.75),exp2(-tint*.4),exp2(-temp*.75)),LW),1e-6):1.;
  c*=exp2(ev);
  // Lumière locale : on déplace la « base » de l'image (douce, qui respecte les bords) et on garde les détails.
  float z=B+ev+2.474,dl=0.;
  dl+=hi*smoothstep(-.3,3.4,z)*1.5;
  dl+=sh*(1.-smoothstep(-4.2,.6,z))*smoothstep(-11.,-6.,z)*2.4;
  dl+=wh*smoothstep(1.,3.6,z)*1.3;
  dl+=bl*(1.-smoothstep(-5.5,-1.6,z))*2.;
  // Clarté : en positif, elle n'éclaircit plus ce qui est déjà très clair et n'assombrit plus ce qui est déjà très sombre.
  {float d=L0-B;dl+=clar*d*.85*(clar>0.?(d>0.?1.-.75*smoothstep(1.,3.2,z):1.-.75*(1.-smoothstep(-8.,-4.5,z))):1.)*(1.-rep);}
  if(haze!=0.)dl+=haze*(L0-B)*.2*(1.-rep);
  c*=exp2(dl);
  if(con!=0.)c=.18*pow(max(c,0.)/.18,vec3(1.+con*(con>0.?.55:.45)));
  if(uVig!=0.){vec2 v=(uVigM*vec3(fc,1.)).xy;float d=dot(v,v);c*=exp2(uVig*2.2*smoothstep(.25,2.1,d));}
  float l=max(dot(c,LW),1e-6);y=uLin>0.?mix(vec3(tn(c.r),tn(c.g),tn(c.b)),c*(tn(l)/l),.35*uRaw):mix(cv3(c),c*(cv(l)/l),.35*uRaw);
 }
 y=max(y,0.);
 if(!uBypass){
  float over=max(max(y.r,y.g),y.b);if(over>1.){float l=min(dot(y,LW),1.);y=l+(y-l)*min(1.,(1.-l)/max(over-l,1e-5));}
  if(uRdOn)y=rendu(y);
  if(uLutOn){vec3 g=enc(y);g=vec3(lut(g.r,0.),lut(g.g,1.),lut(g.b,2.));
   // Courbe « Luma » : la lumière bouge, la couleur garde ses proportions.
   if(uLumOn){float l=dot(g,LW),l2=lut(l,3.);g=mix(vec3(l2),g*(l2/max(l,1e-4)),smoothstep(0.,.02,l));float o=max(max(g.r,g.g),g.b);if(o>1.)g=l2+(g-l2)*min(1.,(1.-l2)/max(o-l2,1e-5));}
   y=mix(g/12.92,pow((g+.055)/1.055,vec3(2.4)),step(.04045,g));}
  if(uSelOn)y=selec(y);
  vec3 k=lab(y);float C=length(k.yz),h=atan(k.z,k.y);if(h<0.)h+=6.28318;
  float dh=hue*.6,ds=1.,dL=0.;
  if(uHslOn){vec3 v=vec3(0.);for(int i=0;i<8;i++){float a=HC[i],n=HC[(i+1)%8];if(n<a)n+=6.28318;float q=h<a-1e-4&&i==7?h+6.28318:h;if(q>=a&&q<n){float t=(q-a)/(n-a);t=t*t*(3.-2.*t);v=mix(uH[i],uH[(i+1)%8],t);}}
   float w=smoothstep(.01,.06,C);dh+=v.x*.55*w;ds*=1.+v.y*w;dL+=v.z*.22*smoothstep(.0,.15,C);}
  // Éditeur avancé : autour de chaque couleur prélevée ; les gris, qui n'ont pas de teinte, sont laissés.
  // Même teinte mais bien moins intense (la peau, les lèvres face à une robe rouge) : laissé aussi.
  float viv=C/max(k.x,.05);
  for(int i=0;i<uQn;i++){vec4 a=uQ[i*2],b=uQ[i*2+1];float q=abs(h-a.x);q=min(q,6.28318-q);float w=(1.-smoothstep(a.y,a.y+a.z,q))*smoothstep(a.w*.15,a.w*.55,C)*smoothstep(b.w*.35,b.w*.7,viv);if(i==uQs)shown=w;dh+=b.x*.55*w;float D=1.+b.z*.3*w;ds*=(1.+b.y*w)*D;k.x*=D;}
  float skin=exp(-pow((h-.95)/.45,2.));
  ds*=(1.+sat)*(1.+vib*(1.-smoothstep(.02,.24,C))*(1.-.55*skin));
  k.x+=dL*k.x;h+=dh;C*=max(ds,0.);k.yz=C*vec2(cos(h),sin(h));
  if(uBW>.5)k.yz=vec2(0.);
  if(uGradeOn){float t=clamp(k.x,0.,1.);vec3 w=vec3(1.-smoothstep(.15,.6,t),0.,smoothstep(.5,.92,t));w.y=1.-w.x-w.z;for(int i=0;i<3;i++){k.yz+=uGr[i].xy*w[i];k.x*=1.+uGr[i].z*w[i]*.5;}}
  y=unlab(k);
  y=gam(y,.85);
  if(uGrain>0.){vec2 g=uv*uImg/max(uImg.x,uImg.y)*1700.;float n=(noise(g)+noise(g*1.9+7.)*.6-.8);float t=clamp(k.x,0.,1.);y*=exp2(n*uGrain*1.1*(1.-.55*t));}
 }
 vec3 e=enc(y);
 if(uGray)e=vec3(shown);else if(uShow>=0)e=mix(e,vec3(1.,.12,.08),shown*.5);
 // Zone de l'éditeur avancé : le reste passe en gris sombre (un voile rouge serait invisible sur une robe rouge).
 else if(uQs>=0)e=mix(vec3(dot(e,LW)*.45),e,shown);
 e+=(hash(fc)-.5)*uDither;
 o=vec4(e,1.);
}`;

/** Rangement des réglages du portrait dans uP, quatre par quatre (même ordre que dans le rendu). */
const SHADER_ORDER: (PKey | "")[] = ["f_even", "f_soft", "f_tex", "f_tone", "b_even", "b_soft", "b_tex", "b_tone", "f_shine", "f_light", "f_warm", "hair_soft", "b_shine", "b_light", "b_warm", "hair_fly",
  "w_front", "w_eyes", "w_smile", "circles", "iris_l", "iris_c", "iris_s", "scl_l", "scl_w", "teeth_l", "teeth_w", "lip_c", "lip_l", "blush", "match", "tattoo", "contour", "glow", "brow", "hair_shine", "hair_l", "hair_c", "beard_l", "beard_s", "t_hue", "t_sat", "t_lum", "w_lion", "w_mario", "w_neck", "", ""];
type Tint = [string, string, [number, number, number]];
/** Nuanciers : nom, pastille, puis log2(R/V), log2(B/V), lumière. */
const tint = (name: string, hex: string, light: number): Tint => {
  const c = [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2); return [name, hex, [Math.log2(c[0] / c[1]), Math.log2(c[2] / c[1]), light]];
};
export const LIPS: Tint[] = [tint("Rose naturel", "#c4767a", 0), tint("Nude", "#b98268", 0.05), tint("Corail", "#d9604f", 0), tint("Rouge", "#b3202c", -0.35), tint("Framboise", "#b52c5a", -0.25), tint("Prune", "#6e2743", -0.7), tint("Brun", "#7c4334", -0.45)];
/** Blush : décalage ajouté à la peau, pas une couleur posée dessus. */
export const BLUSH: Tint[] = [["Rose", "#e08a92", [0.42, 0.14, -0.05]], ["Pêche", "#e8997a", [0.4, -0.12, 0]], ["Corail", "#dd7462", [0.55, -0.02, -0.06]], ["Brique", "#a5523e", [0.55, -0.12, -0.18]], ["Prune", "#8f3f58", [0.6, 0.25, -0.22]]];
export const HAIR: Tint[] = [tint("Noir", "#1c1a1b", -0.7), tint("Châtain", "#5a3a28", 0.25), tint("Caramel", "#9a6337", 0.8), tint("Blond", "#c9a26a", 1.5), tint("Cuivré", "#9c4a22", 0.6), tint("Rouge", "#8a1f22", 0.35), tint("Bordeaux", "#571a26", 0.1), tint("Bleu nuit", "#2b3558", 0.3), tint("Violet", "#5b3470", 0.4), tint("Gris", "#a5a5a8", 1.3)];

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

export const LUT_N = 1024;
/** Niveaux d'une couche, comme dans Capture One : points noir et blanc d'entrée, milieu, puis cibles de sortie. Tout entre 0 et 1. */
export function levelAt(l: Lev, x: number): number {
  const lo = l[0] / 255, hi = Math.max(lo + 1 / 255, l[2] / 255), p = Math.min(0.95, Math.max(0.05, 0.5 - l[1] * 0.0045));
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return (l[3] + Math.pow(t, Math.log(0.5) / Math.log(p)) * (l[4] - l[3])) / 255;
}
/** Table des tons : trois lignes (rouge, vert, bleu : niveaux puis courbes) et une quatrième pour la courbe « Luma ». */
export function lutTable(d: { curves: Curves; levels: Levels }): Float32Array {
  const N = LUT_N, o = new Float32Array(N * 4), at = (t: Float32Array, x: number) => { const f = Math.min(1, Math.max(0, x)) * (N - 1), i = Math.min(N - 2, Math.floor(f)); return t[i] + (t[i + 1] - t[i]) * (f - i); };
  const all = curveTable(d.curves.rgb, N);
  (["r", "g", "b"] as const).forEach((c, k) => { const own = curveTable(d.curves[c], N); for (let i = 0; i < N; i++) o[k * N + i] = at(own, at(all, levelAt(d.levels[c], levelAt(d.levels.rgb, i / (N - 1))))); });
  o.set(curveTable(d.curves.luma, N), 3 * N); return o;
}

/** Courbe lissée (sans dépassement) passant par les points, en 256 valeurs. */
export function curveTable(pts: [number, number][], N = 256): Float32Array {
  const p = [...pts].sort((a, b) => a[0] - b[0]), n = p.length, t = new Float32Array(N);
  const d: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / Math.max(1e-5, p[i + 1][0] - p[i][0]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  for (let i = 0, k = 0; i < N; i++) {
    const x = i / (N - 1);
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
  private zones: WebGLTexture | null = null; private wide: WebGLTexture | null = null; private bands: WebGLTexture | null = null; maps: Maps | null = null;
  private maskKey = ""; private uploaded: (Uint8Array | null)[] = [];
  private lutKey = "";
  main: Tex | null = null; detail: Tex | null = null;
  head: Head | null = null;
  /** Aperçu d'origine et aperçu réparé (demi-précision). */
  orig: Uint16Array | null = null; healed: Uint16Array | null = null;
  private healKeys: string[] = [];
  /** Remodelage : gestes déjà joués, visages (points) et champ total, en fractions de l'image. */
  faces: Pt[][] | null = null; private field: Field | null = null; private played: Warp[] = []; private count = 0; private warpKey = ""; private warpT: WebGLTexture | null = null; private total: Float32Array | null = null; private face: Field | null = null; private faceKey = "";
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
    this.faces = null; this.field = null; this.total = null; this.warpKey = this.faceKey = ""; this.face = null; this.played = []; this.count = 0;
    this.setBase(); this.setMaps(null); this.uploaded = []; this.maskKey = "";
  }
  /** Même photo, autres pixels (retouches IA posées ou retirées) : masques et cartes sont gardés, les réparations sont à refaire. */
  setPixels(px: Uint16Array) {
    if (!this.head || !this.main || px.length !== this.head.w * this.head.h * 3) return; const gl = this.gl, { w, h } = this.head;
    this.orig = px; this.healed = px; this.healKeys = [];
    gl.bindTexture(gl.TEXTURE_2D, this.main.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGB, gl.HALF_FLOAT, px); this.dropDetail();
  }
  /** Cartes du portrait (portrait.ts) ; null : rien à retoucher. */
  setMaps(m: Maps | null) {
    const gl = this.gl; for (const t of [this.zones, this.wide, this.bands]) if (t) gl.deleteTexture(t); this.maps = m;
    const make = (n: number, fmt: number, type: number, src: ArrayBufferView[], k = 1) => {
      const w = m ? Math.ceil(this.mw / k) : 1, h = m ? Math.ceil(this.mh / k) : 1;
      const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, fmt, w, h, n);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, p, gl.LINEAR);
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, p, gl.CLAMP_TO_EDGE);
      src.forEach((s, i) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, w, h, 1, gl.RGBA, type, s)); return t;
    };
    this.zones = make(2, gl.RGBA8, gl.UNSIGNED_BYTE, m?.zones ?? []); this.wide = make(4, gl.RGBA8, gl.UNSIGNED_BYTE, m?.wide ?? [], 2); this.bands = make(3, gl.RGBA16F, gl.HALF_FLOAT, m?.bands ?? []);
  }
  dropDetail() { if (this.detail) this.gl.deleteTexture(this.detail.tex); this.detail = null; }

  /** Filtre guidé : base = a × L + b, calculée en petit, valable à toutes les définitions. */
  private air: [number, number, number] = [1, 1, 1];
  /** Cartes calculées une fois par photo : la lumière locale (rg) et l'épaisseur du voile (ba), chacune sous forme « a × lumière du point + b » pour suivre les bords. */
  private setBase() {
    const { w, h, raw, gain } = this.head!, px = this.healed!, T = halfTable(), k = Math.max(1, Math.max(w, h) / 560), W = Math.max(4, Math.round(w / k)), H = Math.max(4, Math.round(h / k)), N = W * H, L = new Float32Array(N), C = new Float32Array(N * 3);
    const [S, M] = curveFor(this.head!), ci = (y: number) => { y = Math.min(1, Math.max(1e-7, y)); return ((S * y) / (M - y)) ** (1 / CN); };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let a = 0, n = 0, sr = 0, sg = 0, sb = 0;
      const y0 = Math.floor((y * h) / H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / H)), x0 = Math.floor((x * w) / W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / W));
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
        const q = (j * w + i) * 3; let r = T[px[q]], g = T[px[q + 1]], b = T[px[q + 2]];
        if (raw) { r *= gain; g *= gain; b *= gain; } else { r = ci(r); g = ci(g); b = ci(b); }
        a += Math.log2(Math.max(1e-5, 0.2126 * r + 0.7152 * g + 0.0722 * b)); sr += r; sg += g; sb += b; n++;
      }
      const o = y * W + x; L[o] = a / n; C[o * 3] = sr / n; C[o * 3 + 1] = sg / n; C[o * 3 + 2] = sb / n;
    }
    const R = Math.round(Math.max(W, H) * 0.03), box = (s: Float32Array) => boxBlur(s, W, H, R);
    const mu = box(L), sq = new Float32Array(N); for (let i = 0; i < N; i++) sq[i] = L[i] * L[i];
    const m2 = box(sq), A = new Float32Array(N), Bt = new Float32Array(N), va = new Float32Array(N);
    for (let i = 0; i < N; i++) { const v = Math.max(0, m2[i] - mu[i] * mu[i]); va[i] = v; A[i] = v / (v + 0.35); Bt[i] = mu[i] * (1 - A[i]); }
    const a = box(A), b = box(Bt);
    // Voile. Là où même la couleur la plus faible reste claire, sur tout un voisinage, c'est qu'un voile recouvre l'image.
    const rm = Math.max(1, Math.round(Math.max(W, H) * 0.012)), dark = new Float32Array(N); for (let i = 0; i < N; i++) dark[i] = Math.min(C[i * 3], C[i * 3 + 1], C[i * 3 + 2]);
    const dk = minBlur(dark, W, H, rm), order = Array.from(dk.keys()).sort((p, q) => dk[q] - dk[p]).slice(0, Math.max(4, Math.round(N * 0.002))), air = [0, 0, 0];
    for (const i of order) for (let c = 0; c < 3; c++) air[c] += C[i * 3 + c] / order.length;
    // Couleur du voile : celle des points les plus voilés, sans laisser une dominante forte s'installer.
    const am = Math.max(air[0], air[1], air[2], 1e-3); this.air = air.map((v) => Math.max(v, am * 0.8)) as [number, number, number];
    for (let i = 0; i < N; i++) dark[i] = Math.min(1, C[i * 3] / this.air[0], C[i * 3 + 1] / this.air[1], C[i * 3 + 2] / this.air[2]);
    const t0 = minBlur(dark, W, H, rm); for (let i = 0; i < N; i++) t0[i] = 1 - 0.9 * t0[i];
    const mt = box(t0), lt = new Float32Array(N); for (let i = 0; i < N; i++) lt[i] = L[i] * t0[i];
    const cr = box(lt), At = new Float32Array(N), Btt = new Float32Array(N); for (let i = 0; i < N; i++) { At[i] = (cr[i] - mu[i] * mt[i]) / (va[i] + 0.08); Btt[i] = mt[i] - At[i] * mu[i]; }
    const at = box(At), bt = box(Btt), out = new Float32Array(N * 4); for (let i = 0; i < N; i++) { out[i * 4] = a[i]; out[i * 4 + 1] = b[i]; out[i * 4 + 2] = at[i]; out[i * 4 + 3] = bt[i]; }
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.base); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.FLOAT, out);
  }

  /** Toutes les réparations de la photo : boutons trouvés par le portrait, puis celles faites à la main. */
  heals(d: Dev): Heal[] { return this.maps ? [...spotHeals(this.maps, d.portrait).map((q) => q.heal), ...d.heals] : d.heals; }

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

  /** Met le champ à jour ; un geste en cours n'ajoute que ses nouveaux points. Renvoie vrai si la photo est remodelée. */
  setWarp(d: Dev): boolean {
    const r = d.remodel; if (!remodelActive(r) || (!r.strokes.length && !this.faces?.length)) return false;
    const F = (this.field ??= new Field(this.head!.fullW, this.head!.fullH)), l = r.strokes, old = this.played, n = old.length; let moved = false;
    const same = (i: number) => l[i] === old[i] || JSON.stringify(l[i]) === JSON.stringify(old[i]);
    if (l.length < n || !old.every((_, i) => (i === n - 1 && l[i] === old[i] ? l[i].pts.length >= this.count : same(i)))) { F.clear(); this.played = []; this.count = 0; moved = true; }
    for (let i = Math.max(0, this.played.length - 1); i < l.length; i++) { const from = i < this.played.length ? this.count : 0; if (from < l[i].pts.length) { F.stroke(l[i], from); moved = true; } this.count = l[i].pts.length; }
    this.played = l.slice();
    const fk = faceActive(r) && this.faces?.length ? JSON.stringify(r.v) : ""; if (fk !== this.faceKey) { this.faceKey = fk; this.face = fk ? faceField(this.faces!, r.v, F.w, F.h) : null; moved = true; }
    if (!moved && this.total) return true;
    const { w, h, dx, dy } = F, t = (this.total ??= new Float32Array(w * h * 2)), f = this.face;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const q = y * w + x; let a = dx[q], b = dy[q]; if (f) { const e = f.at(x + a, y + b); a += e[0]; b += e[1]; } t[q * 2] = a / (w - 1); t[q * 2 + 1] = b / (h - 1); }
    const gl = this.gl; if (!this.warpT) this.warpT = this.tex(gl.LINEAR); const key = `${w}x${h}`; gl.bindTexture(gl.TEXTURE_2D, this.warpT);
    if (key !== this.warpKey) { this.warpKey = key; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, w, h, 0, gl.RG, gl.FLOAT, t); } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RG, gl.FLOAT, t);
    return true;
  }
  /** Point affiché -> point de la photo d'origine (fractions). */
  warped(d: Dev, p: Pt): Pt { if (!this.setWarp(d)) return p; const F = this.field!, e = this.look(p[0] * (F.w - 1), p[1] * (F.h - 1)); return [p[0] + e[0], p[1] + e[1]]; }
  /** L'inverse, par approches successives. */
  shown(d: Dev, p: Pt): Pt { if (!this.setWarp(d)) return p; const F = this.field!; let q = p; for (let i = 0; i < 12; i++) { const e = this.look(q[0] * (F.w - 1), q[1] * (F.h - 1)); q = [p[0] - e[0], p[1] - e[1]]; } return q; }
  private look(x: number, y: number): Pt {
    const { w, h } = this.field!, t = this.total!; x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y)); const i = Math.min(w - 2, x | 0), j = Math.min(h - 2, y | 0), a = x - i, b = y - j, q = (j * w + i) * 2, r = q + w * 2, A = (1 - a) * (1 - b), B = a * (1 - b), C = (1 - a) * b, D = a * b;
    return [t[q] * A + t[q + 2] * B + t[r] * C + t[r + 2] * D, t[q + 1] * A + t[q + 3] * B + t[r + 1] * C + t[r + 3] * D];
  }
  /** Partie de la photo d'origine nécessaire pour afficher ce rectangle (fractions). */
  reach(d: Dev, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
    if (!this.setWarp(d)) return [x0, y0, x1, y1]; const { w, h } = this.field!, t = this.total!, c = (v: number, n: number) => Math.min(n - 1, Math.max(0, v)); let a = x0, b = y0, e = x1, f = y1;
    for (let y = c(Math.floor(y0 * (h - 1)) - 1, h); y <= c(Math.ceil(y1 * (h - 1)) + 1, h); y++) for (let x = c(Math.floor(x0 * (w - 1)) - 1, w); x <= c(Math.ceil(x1 * (w - 1)) + 1, w); x++) { const q = (y * w + x) * 2, X = x / (w - 1) + t[q], Y = y / (h - 1) + t[q + 1]; a = Math.min(a, X); e = Math.max(e, X); b = Math.min(b, Y); f = Math.max(f, Y); }
    return [a, b, e, f];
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
    const k = JSON.stringify([d.curves, d.levels]); if (k === this.lutKey) return; this.lutKey = k;
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.lut); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, LUT_N, 4, 0, gl.RED, gl.FLOAT, lutTable(d));
  }

  private pack(a: Adj): number[] {
    const g = (k: Key) => (k === "ev" ? a.ev : a[k] / 100), o = KEYS.map(g); while (o.length < VEC * 4) o.push(0); return o;
  }

  /** Dessine l'image. `m` : pixel de sortie -> fraction de l'image. */
  draw(d: Dev, o: { w: number; h: number; m: number[]; off?: [number, number]; geo: Geo; view: number[]; fb?: WebGLFramebuffer | null; src?: Tex; show?: number; zone?: number; gray?: boolean; bypass?: boolean; whole?: boolean; flip?: boolean; dither?: number; flat?: boolean }) {
    const gl = this.gl; if (!this.main || !this.head || gl.isContextLost()) return;
    this.setMasks(d); this.setLut(d); const bent = !o.flat && !o.bypass && this.setWarp(d);
    gl.useProgram(this.prog); gl.bindFramebuffer(gl.FRAMEBUFFER, o.fb ?? null); gl.viewport(0, 0, o.w, o.h);
    const u = (n: string) => this.u(n), { fullW, fullH, gain, raw } = this.head;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.base); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.lut); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.masks); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.zones); gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.bands); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.wide); if (bent) { gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, this.warpT); gl.uniform2f(u("uWarpN"), this.field!.w - 1, this.field!.h - 1); } gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u("uWarp"), 7); gl.uniform1i(u("uWarpOn"), bent ? 1 : 0); gl.uniform1i(u("uSrc"), 0); gl.uniform1i(u("uBase"), 1); gl.uniform1i(u("uLut"), 2); gl.uniform1i(u("uMask"), 3); gl.uniform1i(u("uPz"), 4); gl.uniform1i(u("uPb"), 5); gl.uniform1i(u("uPw"), 6);
    const pt = d.portrait, pon = !!this.maps && portraitActive(pt); gl.uniform1i(u("uPon"), pon ? 1 : 0);
    if (pon) {
      gl.uniform4fv(u("uP[0]"), SHADER_ORDER.map((k) => (k ? (pt.v[k] / 100) * (pt.impact / 100) : 0)));
      gl.uniform3f(u("uPlip"), ...(LIPS[pt.lip] ?? LIPS[0])[2]); gl.uniform3f(u("uPblush"), ...(BLUSH[pt.blush] ?? BLUSH[0])[2]); gl.uniform3f(u("uPhair"), ...(HAIR[pt.hair] ?? HAIR[0])[2]); gl.uniform3f(u("uPmatch"), ...this.maps!.match); gl.uniform3f(u("uPtone"), ...(pt.tone ?? this.maps!.tone));
    }
    gl.uniform2f(u("uOut"), o.w, o.h); gl.uniform2f(u("uOff"), ...(o.off ?? [0, 0])); gl.uniformMatrix3fv(u("uM"), false, o.m); gl.uniform2f(u("uImg"), fullW, fullH);
    gl.uniform1f(u("uGain"), gain); gl.uniform1f(u("uRaw"), raw ? 1 : 0); gl.uniform2f(u("uCv"), ...curveFor(this.head)); gl.uniform3f(u("uAir"), ...this.air); gl.uniform1f(u("uVig"), d.vig / 100); gl.uniform1f(u("uGrain"), d.grain / 100); gl.uniform1f(u("uBW"), d.bw ? 1 : 0); gl.uniform1f(u("uDither"), o.dither ?? 1 / 255);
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
    // Roue « Général » : ajoutée aux trois autres, dont les poids font toujours 1.
    const tintOf = (g: { h: number; s: number; l: number }) => [Math.cos((g.h * Math.PI) / 180) * (g.s / 100) * 0.09, Math.sin((g.h * Math.PI) / 180) * (g.s / 100) * 0.09, g.l / 100], gm = tintOf(d.master);
    gl.uniform1i(u("uGradeOn"), [...d.grade, d.master].some((g) => g.s || g.l) ? 1 : 0);
    gl.uniform3fv(u("uGr[0]"), d.grade.flatMap((g) => tintOf(g).map((v, i) => v + gm[i])));
    const look = LOOKS[d.rendu], cv = curveFor(this.head); gl.uniform1i(u("uRdOn"), look.con || look.sat || look.bands ? 1 : 0); gl.uniform2f(u("uRd"), look.con, look.sat); gl.uniform3fv(u("uRh[0]"), bandsOf(d.rendu)); gl.uniform1f(u("uLin"), d.rendu === "lineaire" ? (cv[0] / (cv[1] - 1)) ** (1 / CN) : 0);
    gl.uniform1i(u("uSelOn"), d.sel.some((q) => q.some((v) => v)) ? 1 : 0); gl.uniform4fv(u("uS[0]"), inkUniform(d.sel));
    const zone = d.plages[o.zone ?? -1] ? o.zone! : -1, edit = zone >= 0 || d.plages.some((q) => q.dh || q.ds || q.dl); gl.uniform1i(u("uQn"), edit ? d.plages.length : 0); gl.uniform1i(u("uQs"), zone); if (edit) gl.uniform4fv(u("uQ[0]"), plageUniform(d.plages));
    gl.uniform1i(u("uLutOn"), CHANS.every((c) => flatCurve(d.curves[c])) && LCHANS.every((c) => flatLev(d.levels[c])) ? 0 : 1); gl.uniform1i(u("uLumOn"), flatCurve(d.curves.luma) ? 0 : 1);
    for (const [k, t] of (o.src ? [o.src] : [this.main, this.detail]).entries()) {
      if (!t) continue;
      gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.uniform4f(u("uRect"), t.x, t.y, t.w, t.h); gl.uniform1f(u("uPx"), t.px); gl.uniform1f(u("uFine"), k > 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  /** Couleur affichée à l'écran, en ce point du canvas. */
  pixel(x: number, y: number): number[] { const gl = this.gl, b = new Uint8Array(4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(Math.floor(x), this.canvas.height - 1 - Math.floor(y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return [b[0], b[1], b[2]]; }

  /** Petite image rendue et relue : histogramme, reconnaissance, pinceau magique. Lignes de haut en bas. */
  snapshot(d: Dev, edge: number, whole = false, bypass = false): { w: number; h: number; data: Uint8ClampedArray } {
    const gl = this.gl, { fullW, fullH } = this.head!, geo = geometry(fullW, fullH, whole ? null : d.crop), k = edge / Math.max(geo.w, geo.h), w = Math.max(1, Math.round(geo.w * k)), h = Math.max(1, Math.round(geo.h * k));
    const t = this.tex(gl.NEAREST); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const v = [geo.w / w, 0, 0, 0, geo.h / h, 0, 0, 0, 1];
    this.draw(d, { w, h, geo, view: v, m: mul3(geo.m, v), fb, src: this.main!, flip: false, dither: 0, bypass, flat: whole });
    const data = new Uint8ClampedArray(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t);
    return { w, h, data };
  }

  /** Export en pleine définition, morceau par morceau : la photo doit être ouverte dans ce moteur. */
  async export(path: string, d: Dev, opts: { deep: boolean; finish: Record<string, unknown>; progress?: (k: number) => void }): Promise<string> {
    const gl = this.gl, { fullW, fullH } = this.head!, geo = geometry(fullW, fullH, d.crop), id = await io.sheet(geo.w, geo.h, opts.deep), S = 1536, float = opts.deep && !!gl.getExtension("EXT_color_buffer_float");
    const heals = this.heals(d); this.setHeals(heals);
    const t = this.tex(gl.NEAREST); if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, S, S, 0, gl.RGBA, gl.FLOAT, null); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const total = Math.ceil(geo.w / S) * Math.ceil(geo.h / S); let n = 0; const head = this.head;
    try {
      for (let y = 0; y < geo.h; y += S) for (let x = 0; x < geo.w; x += S) {
        const w = Math.min(S, geo.w - x), h = Math.min(S, geo.h - y), cs = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([a, b]) => apply3(geo.m, a, b)), M = 24, X = cs.map((c) => Math.min(1, Math.max(0, c[0]))), Y = cs.map((c) => Math.min(1, Math.max(0, c[1]))), b = this.reach(d, Math.min(...X), Math.min(...Y), Math.max(...X), Math.max(...Y));
        const x0 = Math.max(0, Math.floor(b[0] * fullW) - M), x1 = Math.min(fullW, Math.ceil(b[2] * fullW) + M), y0 = Math.max(0, Math.floor(b[1] * fullH) - M), y1 = Math.min(fullH, Math.ceil(b[3] * fullH) + M);
        const r = await io.region(path, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), heals, iaOn(d.ia));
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
/** Plus petite valeur dans un carré de côté 2r + 1 (deux passes, lignes puis colonnes). */
export function minBlur(s: Float32Array, w: number, h: number, r: number): Float32Array {
  const t = new Float32Array(s.length), o = new Float32Array(s.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = Infinity; for (let i = Math.max(0, x - r), e = Math.min(w - 1, x + r); i <= e; i++) m = Math.min(m, s[y * w + i]); t[y * w + x] = m; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = Infinity; for (let j = Math.max(0, y - r), e = Math.min(h - 1, y + r); j <= e; j++) m = Math.min(m, t[j * w + x]); o[y * w + x] = m; }
  return o;
}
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
