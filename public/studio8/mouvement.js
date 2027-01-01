/* Montage de Looks : catalogues du mouvement (polices, transitions entre les plans, mouvements d'un plan, animations, styles et modèles de titres).
   Chargé avant le script de index.html, qui contient les moteurs (frame, ttDrawEl…). Ici : des données, et les deux programmes graphiques. */

/* ---------- Polices fournies avec l'application ---------- */
/* clé : [nom affiché, famille d'affichage, fichier, graisses] */
const MVF={
  anton:['Anton','Affiche','anton',[400]],bebas:['Bebas','Affiche','bebas-neue',[400]],archivo:['Archivo noir','Affiche','archivo-black',[400]],oswald:['Oswald','Affiche','oswald',[400,700]],alfa:['Alfa','Affiche','alfa-slab-one',[400]],rubikm:['Rubik bloc','Affiche','rubik-mono-one',[400]],
  montserrat:['Montserrat','Moderne','montserrat',[500,800]],poppins:['Poppins','Moderne','poppins',[400,700]],spartan:['Spartan','Moderne','league-spartan',[800]],grotesk:['Grotesk','Moderne','space-grotesk',[400,700]],syne:['Syne','Moderne','syne',[800]],unbounded:['Unbounded','Moderne','unbounded',[400,800]],
  playfair:['Playfair','Élégant','playfair-display',[400,800]],bodoni:['Bodoni','Élégant','bodoni-moda',[400,800]],cormorant:['Cormorant','Élégant','cormorant-garamond',[400,700]],cinzel:['Cinzel','Élégant','cinzel',[400,800]],abril:['Abril','Élégant','abril-fatface',[400]],dmserif:['DM Serif','Élégant','dm-serif-display',[400]],
  vibes:['Great Vibes','Manuscrit','great-vibes',[400]],dancing:['Dancing','Manuscrit','dancing-script',[700]],pacifico:['Pacifico','Manuscrit','pacifico',[400]],sacramento:['Sacramento','Manuscrit','sacramento',[400]],allura:['Allura','Manuscrit','allura',[400]],satisfy:['Satisfy','Manuscrit','satisfy',[400]],caveat:['Caveat','Manuscrit','caveat',[700]],pmarker:['Gros feutre','Manuscrit','permanent-marker',[400]],
  bangers:['Bangers','Fun','bangers',[400]],lucky:['Luckiest','Fun','luckiest-guy',[400]],titan:['Titan','Fun','titan-one',[400]],fredoka:['Fredoka','Fun','fredoka',[600]],lobster:['Lobster','Fun','lobster',[400]],shrikhand:['Shrikhand','Fun','shrikhand',[400]],bungee:['Bungee','Fun','bungee',[400]],bungeeo:['Bungee ombre','Fun','bungee-shade',[400]],
  righteous:['Righteous','Rétro','righteous',[400]],monoton:['Monoton','Rétro','monoton',[400]],orbitron:['Orbitron','Rétro','orbitron',[500,900]],pixel:['Pixel','Rétro','press-start-2p',[400]],vt:['Terminal','Rétro','vt323',[400]],elite:['Vieille machine','Rétro','special-elite',[400]]};
/* Chargées une seule fois, au premier titre ; l'export les attend */
function mvFontes(){return mvFontes.p||(mvFontes.p=(async()=>{if(!window.FontFace)return;const L=[];
  for(const k in MVF){const [,,f,w]=MVF[k];w.forEach((g,i)=>{const F=new FontFace('s8-'+k,'url(polices/'+f+'-'+g+'.woff2)',{weight:w.length===1?'100 900':i?'600 900':'100 599'});document.fonts.add(F);L.push(F.load().catch(e=>console.warn('police '+f,e)));});}
  await Promise.all(L);})());}

/* ---------- Transitions entre deux plans ---------- */
/* clé : [nom, famille, programme, durée, {D direction, S réglage, N nombre, C couleur}] */
const TRX=(()=>{const o={},W=[1,1,1],N=[0,0,0],add=(k,n,f,K,d,p)=>{o[k]={k,n,f,K,d,D:[1,0],S:0,N:0,C:N,...p};};
  const dir=[['g','vers la gauche',[1,0]],['d','vers la droite',[-1,0]],['h','vers le haut',[0,1]],['b','vers le bas',[0,-1]]];
  let f='Fondus';add('fondu','Fondu enchaîné',f,0,.8);add('noir','Fondu au noir',f,1,1);add('blanc','Fondu au blanc',f,1,1,{C:W});add('flou','Flou',f,3,.8);add('dissout','Dissolution',f,4,.9,{S:.12});add('grains','Dissolution en grains',f,4,.9,{S:.02,N:1});add('ombres','Par les ombres',f,6,1,{S:1});add('lumieres','Par les lumières',f,6,1);add('lueur','Lueur',f,7,.9);add('clin','Clin d\'œil',f,56,.7);
  f='Lumière';add('flash','Flash blanc',f,2,.5,{C:W});add('flashn','Flash noir',f,2,.5);add('strobe','Stroboscope',f,10,.6);add('fuite','Fuite de lumière',f,8,1);add('rayon','Rayon lumineux',f,9,.8);add('surex','Surexposition',f,57,.7);add('arc','Arc-en-ciel',f,55,.9);
  f='Caméra';add('zoom','Zoom avant',f,11,.6,{S:1});add('dezoom','Zoom arrière',f,11,.6,{S:-1});add('punch','Zoom coup de poing',f,58,.5);add('tourne','Rotation',f,12,.7,{S:1});add('tourneg','Rotation inverse',f,12,.7,{S:-1});add('secousse','Secousse',f,41,.6);
  for(const [s,n,D] of dir)add('file'+s,'Filé '+n,f,14,.55,{D,S:1});
  f='Glissements';for(const [s,n,D] of dir)add('pousse'+s,'Pousser '+n,f,14,.7,{D});for(const [s,n,D] of dir)add('couvre'+s,'Recouvrir '+n,f,16,.7,{D});add('retire','Retirer vers la gauche',f,17,.7,{D:[1,0]});add('retireh','Retirer vers le haut',f,17,.7,{D:[0,1]});
  add('portes','Portes coulissantes',f,18,.8,{D:[1,0]});add('portesv','Ouverture en hauteur',f,18,.8,{D:[0,1]});add('tranches','Tranches verticales',f,19,.8,{D:[0,1],N:6});add('tranchesh','Tranches horizontales',f,19,.8,{D:[1,0],N:6});add('pelli','Défilé de pellicule',f,54,.8);
  f='Volets et formes';add('voletg','Volet vers la droite',f,20,.7,{D:[1,0],S:.01});add('voletd','Volet vers la gauche',f,20,.7,{D:[-1,0],S:.01});add('volethb','Volet vers le bas',f,20,.7,{D:[0,1],S:.01});add('voletbh','Volet vers le haut',f,20,.7,{D:[0,-1],S:.01});add('diag','Volet en diagonale',f,20,.8,{D:[.7,.7],S:.01});add('doux','Volet très doux',f,20,1,{D:[1,0],S:.35});
  add('horloge','Horloge',f,21,.9);add('rond','Cercle qui s\'ouvre',f,22,.8,{N:0,S:1});add('rondf','Cercle qui se ferme',f,22,.8,{N:0,S:-1});add('coeur','Cœur',f,22,.9,{N:1,S:1});add('etoile','Étoile',f,22,.9,{N:2,S:1});add('losange','Losange',f,22,.8,{N:3,S:1});add('carre','Carré',f,22,.8,{N:4,S:1});
  add('stores','Stores',f,26,.8,{D:[0,1],N:8});add('storesv','Lamelles',f,26,.8,{D:[1,0],N:12});add('damier','Damier',f,27,.8,{N:8});add('mosa','Carreaux au hasard',f,27,.8,{N:10,S:1});add('points','Points',f,28,.8,{N:16});add('moulin','Moulin',f,29,.8,{N:6});
  f='Déformation';add('tourb','Tourbillon',f,13,.9);add('vague','Vague',f,31,.8);add('goutte','Goutte d\'eau',f,52,1);add('etire','Étirement',f,39,.6,{D:[1,0]});add('etirev','Étirement en hauteur',f,39,.6,{D:[0,1]});add('ecrase','Écrasement',f,40,.6);add('loupe','Loupe',f,38,.7);add('kaleido','Kaléidoscope',f,37,.9);add('pixels','Pixels',f,32,.8);
  f='Glitch';add('glitch','Glitch',f,33,.5);add('rvb','Décalage des couleurs',f,34,.5);add('vhs','Cassette VHS',f,35,.7);add('lignes','Lignes déchirées',f,36,.6);add('tele','Télé qui s\'éteint',f,53,.7);
  f='3D';add('cubeg','Cube vers la gauche',f,42,.8,{D:[1,0]});add('cubed','Cube vers la droite',f,42,.8,{D:[-1,0]});add('carte','Carte retournée',f,43,.8,{D:[1,0]});add('cartev','Carte retournée en hauteur',f,43,.8,{D:[0,1]});add('page','Page tournée',f,44,.9);add('battants','Portes battantes',f,45,.9);
  f='Matières';add('fumee','Fumée noire',f,46,1.1);add('fumeeb','Fumée blanche',f,46,1.1,{C:W});add('encre','Encre',f,47,1.1);add('papier','Papier déchiré',f,48,.8);add('feu','Papier brûlé',f,5,1.1);add('neige','Neige télé',f,59,.6);
  return o;})();
const TRF=[...new Set(Object.values(TRX).map(t=>t.f))];

const FS_TR=`uniform sampler2D uA,uB;uniform float uT,uAR,uFlip,uS,uN;uniform vec2 uD;uniform vec3 uC;uniform int uK;
const float PI=3.14159265;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float fb(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*ns(p);p=p*2.03+17.1;a*=.5;}return s/.97;}
vec2 mir(vec2 p){return 1.-abs(mod(p,2.)-1.);}
float ins(vec2 p){return step(0.,p.x)*step(p.x,1.)*step(0.,p.y)*step(p.y,1.);}
vec3 A(vec2 p){return texture(uA,mir(p)).rgb;}vec3 B(vec2 p){return texture(uB,mir(p)).rgb;}
vec3 Ak(vec2 p){return texture(uA,clamp(p,0.,1.)).rgb*ins(p);}vec3 Bk(vec2 p){return texture(uB,clamp(p,0.,1.)).rgb*ins(p);}
float io(float x){x=clamp(x,0.,1.);return x<.5?4.*x*x*x:1.-pow(-2.*x+2.,3.)/2.;}
float ss(float x){return smoothstep(0.,1.,x);}
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
vec2 rot(vec2 p,float a){float c=cos(a),s=sin(a);return vec2(c*p.x-s*p.y,s*p.x+c*p.y);}
/* vague de dévoilement : m (0 à 1) dit quand chaque point bascule, d sa douceur */
vec3 rev(vec2 u,float m,float t,float d){return mix(A(u),B(u),smoothstep(0.,1.,(t*(1.+d)-m)/max(d,1e-4)));}
vec3 disc(vec2 u,float r,float k){vec3 s=vec3(0);for(int i=0;i<24;i++){float f=float(i)+.5,a=f*2.39996,q=sqrt(f/24.)*r;vec2 p=u+vec2(cos(a)/uAR,sin(a))*q;s+=mix(A(p),B(p),k);}return s/24.;}
float shape(vec2 p,int n){ /* distance d'une forme de taille 1, centrée, y vers le bas */
  if(n==1){p.y=-p.y+.05;p.x=abs(p.x);p*=1.15;p.y+=.55;float d=(p.y+p.x>1.)?length(p-vec2(.25,.75))-.3535:min(length(p-vec2(0.,1.)),length(p-.5*max(p.x+p.y,0.)))*sign(p.x-p.y);return 1.+d;}
  if(n==2){float a=atan(p.x,-p.y),r=length(p),k=PI/5.;a=abs(mod(a+k,2.*k)-k);return r*mix(1.,2.2,a/k);}
  if(n==3)return abs(p.x)+abs(p.y);if(n==4)return max(abs(p.x),abs(p.y));return length(p);}
void main(){vec2 u=vec2(vUV.x,uFlip>.5?1.-vUV.y:vUV.y),c=u-.5,q=vec2(c.x*uAR,c.y);float t=clamp(uT,0.,1.),e=io(t),b=sin(PI*t);vec3 o3=vec3(0);int K=uK;float N=uN;
  float half1=step(.5,t),t2=t<.5?2.*t:2.-2.*t; /* t2 : monte puis redescend, la bascule se fait au sommet */
  if(t<=0.)o3=A(u);else if(t>=1.)o3=B(u);
  else if(K==0)o3=mix(A(u),B(u),ss(t));
  else if(K==1)o3=mix(half1<.5?A(u):B(u),uC,ss(t2));
  else if(K==2){float k=t<.22?t/.22:pow(1.-(t-.22)/.78,2.2);o3=mix(t<.22?A(u):B(u),uC,k);}
  else if(K==3)o3=disc(u,.06*b,ss(clamp((t-.25)*2.,0.,1.)));
  else if(K==4){float m=N>.5?h1(floor(u*vec2(uAR,1.)*260.)):fb(q*5.+3.);if(N<.5)m=clamp((m-.18)/.64,0.,1.);o3=rev(u,m,t,uS);}
  else if(K==5){float m=clamp((fb(q*4.+9.)*.75+length(q)*.35-.1),0.,1.),k=t*1.25-m,w=smoothstep(.0,.03,k);o3=mix(A(u),B(u),w);float g=smoothstep(-.16,0.,k)*(1.-w);o3=mix(o3,vec3(.05,.02,.01),g*.9);float r=exp(-abs(k-.006)*95.)*step(.01,t)*(1.-smoothstep(.85,1.,t));o3+=vec3(1.5,.55,.12)*r;}
  else if(K==6){float l=lum(A(u));o3=rev(u,uS>.5?l:1.-l,t,.25);}
  else if(K==7){vec3 x=mix(A(u),B(u),ss(t)),y=disc(u,.09*b,ss(t));o3=1.-(1.-x)*(1.-pow(y,vec3(1.6))*b*.95);}
  else if(K==8){float n=fb(vec2(q.x*1.3-t*2.2,q.y*.9+t*.7)),s=smoothstep(.25,.9,n+.55*b-.25*abs(q.y))*b;o3=mix(A(u),B(u),smoothstep(.35,.65,t));o3=1.-(1.-o3)*(1.-clamp(vec3(1.5,.72,.28)*s*1.35+vec3(.9,.25,.1)*b*.35,0.,1.));}
  else if(K==9){float x=dot(q,normalize(vec2(1.,.35)))/uAR+.5,p=mix(-.45,1.45,t),w=smoothstep(p+.08,p-.08,x);o3=mix(A(u),B(u),w);o3+=vec3(1.,.95,.85)*(exp(-pow((x-p)*7.,2.))*1.1+exp(-pow((x-p)*30.,2.))*.6);}
  else if(K==10){float s=floor(t*9.);o3=mod(s,2.)<.5?(t<.5?A(u):B(u)):(mod(s,4.)<2.?vec3(1):(t<.5?B(u):A(u)));}
  else if(K==11||K==58){float k=K==58?(t<.5?pow(2.*t,3.)*.5:1.-pow(2.-2.*t,4.)*.5):e,z=uS<0.?-1.:1.;vec3 s=vec3(0);bool two=k>=.5;float amt=b*b*.28;
    for(int i=0;i<16;i++){float f=(float(i)+.5*h1(u*731.))/16.,zz=two?mix(z>0.?.45:2.2,1.,(k-.5)*2.):mix(1.,z>0.?2.4:.45,k*2.);zz*=1.+amt*(f-.5);vec2 p=.5+c/zz;s+=two?B(p):A(p);}o3=s/16.;}
  else if(K==12){vec3 s=vec3(0);bool two=e>=.5;for(int i=0;i<16;i++){float f=(float(i)+.5*h1(u*731.))/16.-.5,k=e+f*.1*b,a=two?(k-1.)*PI*.9:k*PI*.9,z=two?mix(1.7,1.,(e-.5)*2.):mix(1.,1.7,e*2.);vec2 p=rot(q,-a*uS)/z;p.x/=uAR;s+=two?B(p+.5):A(p+.5);}o3=s/16.;}
  else if(K==13){float r=length(q),a=b*b*7.*exp(-r*2.2);vec2 p=rot(q,a);p.x/=uAR;o3=mix(A(p+.5),B(p+.5),smoothstep(.4,.6,t));}
  else if(K==14){vec3 s=vec3(0);float n=uS>.5?18.:1.,v=uS*b*b*.42;for(int i=0;i<18;i++){if(float(i)>=n)break;float f=n>1.?(float(i)+.5*h1(u*731.))/n-.5:0.;vec2 p=u+uD*(e+f*v);s+=ins(p)>.5?A(p):(dot(p-.5,uD)>0.?B(p-uD):A(p));}o3=s/n;}
  else if(K==16){vec2 p=u+uD*(e-1.);float d=dot(p-.5,uD)+.5;o3=ins(p)>.5?B(p):A(u-uD*(-e*.25))*(1.-.35*e)*(1.-.45*exp(min(0.,d)*18.));}
  else if(K==17){vec2 p=u+uD*e;float d=1.-(dot(p-.5,uD)+.5);o3=ins(p)>.5?A(p):B(u+uD*(e-1.)*.25)*(.65+.35*e)*(1.-.45*(1.-pow(e,6.))*exp(min(0.,d)*18.));}
  else if(K==18){float s=dot(c,uD),k=e*.5;o3=abs(s)<k?B(.5+c/mix(1.25,1.,e))*(1.-.5*(1.-e)):A(u-uD*sign(s)*k);}
  else if(K==19){vec2 D=uD,E=vec2(D.y,D.x);float i=floor(dot(u,E)*N),s=mod(i,2.)<.5?1.:-1.,k=io(clamp(t*1.5-(i/N)*.5,0.,1.));vec2 p=u+D*s*k;o3=ins(p)>.5?A(p):B(p-D*s);}
  else if(K==20){float L=abs(uD.x)+abs(uD.y),m=dot(c,uD)/L+.5;o3=rev(u,clamp(m,0.,1.),uS>.1?t:e,uS);}
  else if(K==21){float m=atan(c.x*uAR,-c.y)/(2.*PI);m=m<0.?m+1.:m;o3=rev(u,m,t,.01);}
  else if(K==22){int n=int(N+.5);bool op=uS>0.;float R=n==0?length(vec2(uAR,1.))*.5+.02:n==1?uAR*1.9+1.2:n==2?(uAR+1.)*1.35:n==3?(uAR+1.)*.5+.02:max(uAR,1.)*.5+.02,k=op?(n==1?pow(e,1.6):e):1.-e;float d=n==1?shape(q/max(R*k,1e-4),1):shape(q,n)/max(R*k,1e-4);float w=1.-smoothstep(1.-.012/max(k,.05),1.,d);o3=op?mix(A(u),B(u),w):mix(B(u),A(u),w);}
  else if(K==26){float m=fract(dot(u,uD)*N);o3=rev(u,m,e,.04);}
  else if(K==27){vec2 g=vec2(floor(N*uAR+.5),N),i=floor(u*g);float m=uS>.5?h1(i+7.):(mod(i.x+i.y,2.)<.5?0.:.5);vec2 f=abs(fract(u*g)-.5)*2.;float k=clamp((t*1.5-m*(uS>.5?1.:.9))/.5,0.,1.);o3=uS>.5?mix(A(u),B(u),k):(max(f.x,f.y)<k*1.02?B(u):A(u));}
  else if(K==28){vec2 g=vec2(N*uAR,N),f=fract(u*g)-.5;float k=clamp(t*1.7-.7*(floor(u*g).x/g.x),0.,1.);o3=length(f)<k*.74?B(u):A(u);}
  else if(K==29){float a=fract(atan(c.y,c.x*uAR)/(2.*PI)*N);o3=rev(u,a,e,.02);}
  else if(K==31){vec2 p=u+vec2(sin(u.y*18.+t*12.),cos(u.x*14.+t*10.))*.05*b;o3=mix(A(p),B(p),smoothstep(.3,.7,t));}
  else if(K==32){float n=mix(260.,12.,ss(t2));vec2 g=vec2(n*uAR,n),p=(floor(u*g)+.5)/g;o3=t<.5?A(p):B(p);}
  else if(K==33||K==34){float s=floor(t*14.),k=b;float r=h1(vec2(floor(u.y*mix(6.,22.,h1(vec2(s,1.)))),s));float dx=K==33?(r>.55?(r-.775)*.75*k:0.):0.;vec2 p=u+vec2(dx,0.),d=vec2((K==33?.018:.06)*k*(K==33?sign(h1(vec2(s,3.))-.5):1.),0.);bool two=K==33?(t>.3+.4*h1(vec2(floor(u.y*9.),s))):false;
    if(K==33)o3=two?vec3(B(p+d).r,B(p).g,B(p-d).b):vec3(A(p+d).r,A(p).g,A(p-d).b);else{float w=ss(t);o3=vec3(mix(A(p+d),B(p+d),w).r,mix(A(p),B(p),w).g,mix(A(p-d),B(p-d),w).b);}
    if(K==33&&b>.3&&h1(vec2(floor(u.y*40.),s+9.))>.975)o3=vec3(1.)-o3;}
  else if(K==35){float s=floor(t*24.),j=(h1(vec2(floor(u.y*240.),s))-.5)*.05*b,y=u.y+(t>.3&&t<.7?(t-.3)*2.5:0.);float band=exp(-pow((fract(y*.8+t*2.)-.5)*9.,2.));vec2 p=vec2(u.x+j+band*.12*b*sin(u.y*60.+s),fract(y));vec2 d=vec2(.014*b,0.);vec3 x=t<.5?vec3(A(p+d).r,A(p).g,A(p-d).b):vec3(B(p+d).r,B(p).g,B(p-d).b);x=mix(x,vec3(lum(x)),.35*b);x+=(h1(u*900.+s)-.5)*.35*b;x*=1.-.18*b*step(.5,fract(u.y*180.));o3=x+band*.25*b;}
  else if(K==36){float i=floor(u.y*36.),r=h1(vec2(i,2.)),k=io(clamp(t*1.6-r*.6,0.,1.)),s=mod(i,2.)<.5?1.:-1.;vec2 p=u+vec2(s*k,0.);o3=ins(p)>.5?A(p):B(p-vec2(s,0.));}
  else if(K==37){float a=atan(q.y,q.x)+b*1.5,r=length(q)*(1.+b*.5),n=PI/4.;a=abs(mod(a,2.*n)-n);vec2 p=vec2(cos(a),sin(a))*r;p.x/=uAR;vec2 w=mix(u,p+.5,smoothstep(0.,.35,t2));o3=t<.5?mix(A(u),A(w),smoothstep(0.,.2,t2)):mix(B(u),B(w),smoothstep(0.,.2,t2));}
  else if(K==38){float r=length(q),k=b*2.2;vec2 p=q*mix(1.,pow(r+.05,1.)*2.2,min(k,1.)*.85);p.x/=uAR;o3=mix(A(p+.5),B(p+.5),smoothstep(.4,.6,t));}
  else if(K==39){float s=dot(c,uD);vec2 n=vec2(uD.y,uD.x);bool two=t>=.5;float z=1.+pow(t2,3.)*14.;vec2 p=.5+uD*(s/z+(two?-.5:.5)*(1.-1./z))+n*dot(c,n);o3=two?B(p):A(p);}
  else if(K==40){bool two=t>=.5;float z=max(1.-ss(t2),.002);vec2 p=vec2(c.x/(1.+.0*z)+.5,c.y/z+.5);o3=two?Bk(p):Ak(p);o3+=vec3(1.)*exp(-abs(c.y)*120.)*pow(t2,6.);}
  else if(K==41){float s=floor(t*22.);vec2 j=(vec2(h1(vec2(s,1.)),h1(vec2(s,2.)))-.5)*.16*b;float a=(h1(vec2(s,3.))-.5)*.14*b;vec2 p=rot(q,a)/(1.+.2*b);p.x/=uAR;vec3 x=vec3(0);for(int i=0;i<8;i++){vec2 w=p+.5+j*(1.+float(i)*.06);x+=t<.5?A(w):B(w);}o3=x/8.;}
  else if(K==42){float s=uD.x,x=s>0.?u.x:1.-u.x,a=e*PI*.5,pa=1.-e;float w=x<pa?(pa-x)/max(pa,1e-3):(x-pa)/max(e,1e-3);bool fa=x<pa;float lx=fa?x/max(pa,1e-3):(x-pa)/max(e,1e-3),dz=fa?(1.-lx)*sin(a):lx*cos(a);float h=1.+dz*.45;h=mix(1.,h,1.-pow(abs(2.*e-1.),4.));vec2 p=vec2(s>0.?lx:1.-lx,.5+c.y*h);o3=(fa?Ak(p)*(1.-.55*sin(a)):Bk(p)*(1.-.55*cos(a)));}
  else if(K==43){float a=e*PI;bool two=a>PI*.5;float s=dot(c,uD);vec2 n=vec2(uD.y,uD.x);float cs=max(abs(cos(a)),.001),z=1.+s*sin(a)*1.1*(two?-1.:1.)*(two?-1.:1.);float l=s/cs*z;vec2 p=.5+uD*l+n*dot(c,n)*z;o3=(two?Bk(p):Ak(p))*(1.-.45*sin(a));}
  else if(K==44){float x=u.x+.18*(u.y-.5),f=1.25-e*1.5;if(x<f)o3=A(u);else{float r=(x-f);o3=B(u)*(1.-.5*exp(-r*9.)*(1.-e));}float m=2.*f-x;if(x<f&&m<1.1&&f-x<(1.1-f)*.5){vec2 p=vec2(u.x+2.*(f-x),u.y);if(p.x<=1.){o3=mix(vec3(.93),A(p),.18)*(1.-.35*smoothstep(.1,0.,f-x));}}else if(x<f)o3*=1.-.35*exp(-max(0.,f-x-(1.1-f)*.5)*14.)*step(.001,1.1-f);}
  else if(K==45){float s=sign(c.x),x=abs(c.x)*2.,a=e*PI*.5,cs=max(cos(a),.001),l=1.-(1.-x)/cs,z=1.+(1.-l)*sin(a)*.5;vec2 p=vec2(.5+s*l*.5,.5+c.y*z);o3=l>=0.&&abs(c.y*z)<=.5?A(p)*(1.-.5*sin(a)):B(.5+c/mix(1.3,1.,e))*mix(.35,1.,e);}
  else if(K==46){float n=fb(q*3.+vec2(t*1.2,-t*.9))*.7+fb(q*7.-t)*.3,w=smoothstep(.0,.35,t2*1.45-n);o3=mix(t<.5?A(u):B(u),uC*.96,w);}
  else if(K==47){float n=fb(q*4.5+5.),d=length(q)/length(vec2(uAR,1.))*2.,k=t*1.5-(d*.55+n*.6),w=smoothstep(.0,.05,k);o3=mix(A(u),B(u),w);o3*=1.-.75*exp(-abs(k-.015)*38.);}
  else if(K==48){float j=(fb(vec2(u.y*9.,3.))-.5)*.16+(ns(vec2(u.y*90.,8.))-.5)*.014,x=u.x-.5-j,k=ss(t)*.75;bool l=x<0.;vec2 p=u+vec2(l?k:-k,(l?1.:-1.)*k*.12);float px=p.x-.5-((fb(vec2(p.y*9.,3.))-.5)*.16+(ns(vec2(p.y*90.,8.))-.5)*.014);bool on=ins(p)>.5&&(l?px<0.:px>0.);float ed=abs(px);o3=on?(ed<.012&&t>.02?vec3(.95,.94,.91):A(p)):B(u)*(1.-.35*(1.-e));}
  else if(K==52){float r=length(q),w=sin(r*42.-t*26.)*exp(-pow((r-t*1.3)*3.,2.));vec2 p=u+normalize(q+1e-5)*w*.05*b*vec2(1./uAR,1.);o3=mix(A(p),B(p),smoothstep(-.12,.12,t*1.35-r-.05));o3+=w*.12*b;}
  else if(K==53){if(t<.55){float k=t/.55,zy=max(1.-pow(k,.6)*.995,.004),zx=k>.6?max(1.-(k-.6)/.4,.0):1.;vec2 p=vec2(c.x/max(zx,.001)+.5,c.y/zy+.5);o3=Ak(p)*(1.+k*3.)+ins(p)*k*.6;}else{float k=(t-.55)/.45;o3=B(u)*ss(k)+(h1(u*800.+floor(t*30.))-.5)*.5*(1.-k);}}
  else if(K==54){float y=u.y+e*3.;float i=floor(y),f=fract(y);vec2 p=vec2(u.x,f);vec3 s=vec3(0);for(int j=0;j<8;j++){float yy=u.y+e*3.+(float(j)/8.-.5)*.22*b,ii=floor(yy);vec2 w=vec2(u.x,fract(yy));float gp=smoothstep(.0,.02,w.y)*smoothstep(1.,.98,w.y);gp=mix(1.,gp,smoothstep(0.,.1,t2));s+=(ii<1.5?A(w):B(w))*gp;}o3=s/8.;}
  else if(K==55){float x=dot(c,vec2(.8,.6))+.5,p=mix(-.5,1.5,t),k=(x-p)*3.;vec3 r=.5+.5*cos(6.2832*(k*.5+vec3(0.,.33,.67)));o3=mix(A(u),B(u),smoothstep(.05,-.05,x-p));o3=mix(o3,r,exp(-k*k)*.8);}
  else if(K==56){float k=1.-ss(t2),y=abs(c.y)-k*(.62-.5*c.x*c.x*2.)*1.05-pow(k,6.)*.4;o3=(t<.5?A(u):B(u))*(1.-smoothstep(-.06,.01,y));}
  else if(K==57){vec3 x=mix(A(u),B(u),smoothstep(.4,.6,t));o3=x*(1.+b*b*6.)+b*b*.35;}
  else if(K==59){float s=floor(t*30.);float n=h1(floor(u*vec2(uAR,1.)*240.)+s*13.);o3=mix(t<.5?A(u):B(u),vec3(n),smoothstep(.15,.6,t2));}
  o=vec4(clamp(o3,0.,1.),1.);}`;

/* ---------- Mouvements d'un plan, pendant toute sa durée ---------- */
const MVX=(()=>{const o={};[['bat','Battement',0],['punch','Zoom en rythme',1],['trem','Tremblement',2],['camera','Caméra à l\'épaule',3],['balance','Balancement',4],['rebond','Rebond',5],['derive','Dérive lente',6],['zoomin','Zoom avant lent',14],['zoomout','Zoom arrière lent',15],['penche','Carte 3D',7],['glitch','Glitch par moments',8],['rvb','Couleurs décalées',9],['vhs','Vieille cassette',10],['strobe','Flashs',11],['vagues','Sous l\'eau',12],['miroir','Miroir',13],['kaleido','Kaléidoscope',16],['tunnel','Écho',17]].forEach(([k,n,K])=>{o[k]={k,n,K};});return o;})();
const FS_MV=`uniform sampler2D uA;uniform float uT,uL,uAR,uF;uniform int uK;
const float PI=3.14159265;float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n1(float x){float i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(h1(vec2(i,.5)),h1(vec2(i+1.,.5)),f)*2.-1.;}
vec2 rot(vec2 p,float a){float c=cos(a),s=sin(a);return vec2(c*p.x-s*p.y,s*p.x+c*p.y);}
vec3 A(vec2 p){return texture(uA,1.-abs(mod(p,2.)-1.)).rgb;}
void main(){vec2 u=vUV,c=u-.5,q=vec2(c.x*uAR,c.y);float t=uT,F=uF,z=1.,a=0.;vec2 d=vec2(0);vec3 x;int K=uK;float beat=pow(max(0.,1.-fract(t*1.9)*2.2),2.),pr=clamp(t/max(uL,.01),0.,1.);
  if(K==0)z=1.+.16*F*beat;else if(K==1)z=1.+.3*F*floor(mod(t*1.9,4.))/3.;
  else if(K==2){float s=floor(t*24.);d=(vec2(h1(vec2(s,1.)),h1(vec2(s,2.)))-.5)*.05*F;z=1.+.06*F;}
  else if(K==3){d=vec2(n1(t*1.1),n1(t*1.3+40.))*.03*F;a=n1(t*.8+80.)*.02*F;z=1.+.09*F;}
  else if(K==4){a=sin(t*2.4)*.09*F;z=1.+.2*F;}else if(K==5){d.y=abs(sin(t*3.6))*.07*F;z=1.+.14*F;}
  else if(K==6){d=vec2(sin(t*.35),cos(t*.27))*.035*F;z=1.+.1*F;a=sin(t*.22)*.02*F;}
  else if(K==14)z=1.+.35*F*pr;else if(K==15)z=1.+.35*F*(1.-pr);
  vec2 p=rot(q,a)/z;p.x/=uAR;p+=.5+d/z;
  if(K==7){float ay=sin(t*1.1)*.5*F,ax=cos(t*.8)*.3*F,w=1.+c.x*ay+c.y*ax;p=.5+c*w*1.12;x=(p.x<0.||p.y<0.||p.x>1.||p.y>1.)?A(.5+c*.7)*.18:A(p);}
  else if(K==8){float s=floor(t*12.),g=step(.72,h1(vec2(floor(t*1.6),4.)))*F,r=h1(vec2(floor(u.y*14.),s)),dx=r>.6?(r-.8)*.35*g:0.;vec2 e=vec2(.014*g,0.);p=u+vec2(dx,0.);x=vec3(A(p+e).r,A(p).g,A(p-e).b);}
  else if(K==9){vec2 e=vec2(sin(t*3.)*.012+.004,cos(t*2.3)*.005)*F;x=vec3(A(u+e).r,A(u).g,A(u-e).b);}
  else if(K==10){float s=floor(t*24.),j=(h1(vec2(floor(u.y*220.),s))-.5)*.006*F,b=exp(-pow((fract(u.y+t*.23)-.5)*26.,2.));p=u+vec2(j+b*.03*F*sin(u.y*80.+s),0.);vec2 e=vec2(.005*F,0.);x=vec3(A(p+e).r,A(p).g,A(p-e).b);x=mix(x,vec3(dot(x,vec3(.3,.6,.1))),.2*F)*vec3(1.+.03*F,1.,1.+.05*F);x+=(h1(u*777.+s)-.5)*.12*F;x*=1.-.1*F*step(.5,fract(u.y*200.));}
  else if(K==11){x=A(u);x=mix(x,vec3(1),F*.85*pow(max(0.,1.-fract(t*1.9)*5.),2.));}
  else if(K==12){p=.5+c*(1.-.06*F)+vec2(sin(u.y*13.+t*2.2),cos(u.x*11.+t*1.8))*.014*F;x=A(p);}
  else if(K==13)x=A(vec2(u.x<.5?u.x:1.-u.x,u.y));
  else if(K==16){float g=atan(q.y,q.x)+t*.25,r=length(q),n=PI/3.;g=abs(mod(g,2.*n)-n);p=vec2(cos(g),sin(g))*r;p.x/=uAR;x=mix(A(u),A(p+.5),F);}
  else if(K==17){x=A(u);for(int i=1;i<5;i++){float k=1.+float(i)*.09*(1.+.5*sin(t*2.));x=max(x,A(.5+c/k)*pow(.62,float(i))*F);}}
  else x=A(p);
  o=vec4(clamp(x,0.,1.),1.);}`;

/* ---------- Animations de titres ---------- */
/* [nom, réglage] : le même tableau sert à l'entrée et à la sortie (où le mouvement se joue à l'envers) */
const TTIN=[['Aucune',null],
  ['Fondu',{fx:'fade',d:.6}],['Lettre après lettre',{fx:'fade',by:'letter',stag:.05,d:.4}],['Mot après mot',{fx:'fade',by:'word',stag:.18,d:.45}],['Lettres au hasard',{fx:'fade',by:'letter',stag:.05,d:.3,ord:'rnd'}],['Depuis le centre',{fx:'fade',by:'letter',stag:.06,d:.4,ord:'mid'}],
  ['Machine à écrire',{fx:'type',by:'letter',stag:.06,d:.05}],['Machine, mots',{fx:'type',by:'word',stag:.22,d:.05}],['Frappe au hasard',{fx:'type',by:'letter',stag:.05,d:.05,ord:'rnd'}],['Décodage',{fx:'scram',by:'letter',stag:.05,d:.45}],
  ['Monter',{fx:'up',d:.55}],['Descendre',{fx:'down',d:.55}],['Depuis la gauche',{fx:'left',d:.55}],['Depuis la droite',{fx:'right',d:.55}],['Lettres qui montent',{fx:'up',by:'letter',stag:.035,d:.5,ease:'back'}],['Lettres qui tombent',{fx:'drop',by:'letter',stag:.05,d:.8,ease:'bounce'}],['Mots qui montent',{fx:'up',by:'word',stag:.12,d:.5,ease:'back'}],
  ['Surgir',{fx:'pop',d:.5,ease:'back'}],['Surgir, lettres',{fx:'pop',by:'letter',stag:.04,d:.45,ease:'back'}],['Surgir, mots',{fx:'pop',by:'word',stag:.14,d:.45,ease:'back'}],['Élastique',{fx:'pop',d:.9,ease:'elastic'}],['Ressort',{fx:'drop',d:1,ease:'elastic'}],['Rebond',{fx:'drop',d:.9,ease:'bounce'}],['Rebonds au hasard',{fx:'drop',by:'letter',stag:.05,d:.8,ease:'bounce',ord:'rnd'}],
  ['Zoom avant',{fx:'scale',d:.55}],['Zoom arrière',{fx:'big',d:.5}],['Coup de poing',{fx:'big',by:'word',stag:.2,d:.28}],['Lettres géantes',{fx:'big',by:'letter',stag:.05,d:.4}],['Étirer',{fx:'strx',d:.5}],['Étirer, lettres',{fx:'strx',by:'letter',stag:.04,d:.45,ease:'back'}],['Presser',{fx:'sqz',d:.5,ease:'back'}],
  ['Flou',{fx:'blur',d:.6}],['Flou, lettres',{fx:'blur',by:'letter',stag:.05,d:.55}],['Flou depuis la gauche',{fx:'blurl',d:.6}],['Encre',{fx:'ink',d:.9}],['Dissolution',{fx:'diss',by:'letter',stag:.03,d:.7,ord:'rnd'}],['Soufflé',{fx:'blow',by:'letter',stag:.04,d:.8}],
  ['Rideau',{fx:'mask',by:'line',stag:.12,d:.7}],['Rideau, lettres',{fx:'mask',by:'letter',stag:.035,d:.55}],['Rideau, mots',{fx:'mask',by:'word',stag:.1,d:.6}],['Rideau d\'en haut',{fx:'maskd',by:'letter',stag:.035,d:.55}],
  ['Effacer vers la droite',{fx:'wipe',d:.8,ease:'io'}],['Effacer vers la gauche',{fx:'wiper',d:.8,ease:'io'}],['Effacer vers le bas',{fx:'wiped',d:.7,ease:'io'}],['Effacer vers le haut',{fx:'wipeu',d:.7,ease:'io'}],['Ouvrir du milieu',{fx:'wipem',d:.7,ease:'io'}],
  ['Tourner',{fx:'spin',d:.6}],['Lettres qui tournent',{fx:'spin',by:'letter',stag:.04,d:.55,ease:'back'}],['Rouler',{fx:'roll',by:'letter',stag:.05,d:.7}],['Spirale',{fx:'spiral',by:'letter',stag:.05,d:.9}],['Retourner',{fx:'flipx',d:.6}],['Retourner, lettres',{fx:'flipx',by:'letter',stag:.05,d:.45}],['Basculer',{fx:'flipy',d:.5,ease:'back'}],['Basculer, lettres',{fx:'flipy',by:'letter',stag:.05,d:.45,ease:'back'}],['Pendule',{fx:'swing',d:1.1,ease:'lin'}],['Pendule, lettres',{fx:'swing',by:'letter',stag:.06,d:.9,ease:'lin'}],['Lever de soleil',{fx:'arc',by:'letter',stag:.05,d:.7,ease:'back'}],
  ['Voler',{fx:'fly',by:'letter',stag:.05,d:.7}],['Lancer',{fx:'throw',d:.6}],['Vitesse',{fx:'speed',d:.45}],['Vitesse, lettres',{fx:'speed',by:'letter',stag:.03,d:.45}],['Vague',{fx:'wave',by:'letter',stag:.05,d:.8}],['Rassembler',{fx:'gath',by:'letter',stag:.02,d:.8}],['Resserrer',{fx:'track',d:1.2}],
  ['Glitch',{fx:'glitch',d:.6,ease:'lin'}],['Couleurs décalées',{fx:'rgb',d:.6}],['Clignoter',{fx:'flick',d:.7,ease:'lin'}],['Néon qui s\'allume',{fx:'flick',by:'letter',stag:.05,d:.8,ease:'lin',ord:'rnd'}],['Contour puis plein',{fx:'outl',d:.9}],['Contour, lettres',{fx:'outl',by:'letter',stag:.07,d:.6}]];
const TTLP=[['Aucune',null],['Flotter',{fx:'float',amp:.5,per:2.4}],['Respirer',{fx:'pulse',amp:.5,per:2}],['Battre',{fx:'heart',amp:.6,per:1}],['Vague',{fx:'wave',amp:.5,per:1.4}],['Vague rapide',{fx:'wave',amp:.9,per:.7}],['Sauter',{fx:'jump',amp:.6,per:1.2}],['Rebondir',{fx:'bounce',amp:.5,per:1}],['Balancer',{fx:'sway',amp:.5,per:2}],['Pendule',{fx:'swing',amp:.6,per:1.8}],['Danser',{fx:'dance',amp:.6,per:1}],['Gelée',{fx:'jelly',amp:.6,per:.9}],['Trembler',{fx:'shake',amp:.6,per:1}],['Trembler fort',{fx:'quake',amp:.8,per:1}],['Cri',{fx:'quake',amp:1,per:1,b:1}],['Clignoter',{fx:'blink',amp:1,per:1}],['Néon fatigué',{fx:'neon',amp:.8,per:2}],['Flash',{fx:'flash',amp:1,per:.5}],['Arc-en-ciel',{fx:'hue',amp:1,per:2.5}],['Lumière qui passe',{fx:'shine',amp:1,per:1.8}],['Glitch',{fx:'glitch',amp:.6,per:1.2}],['Couleurs décalées',{fx:'rgb',amp:.5,per:1.4}],['Tourner',{fx:'turn',amp:1,per:4}],['Toupie',{fx:'flip',amp:1,per:2}],['Lettres toupies',{fx:'flipl',amp:1,per:2.4}],['Basculer',{fx:'tip',amp:1,per:2}],['Zoom lent',{fx:'grow',amp:.5,per:4}],['Dériver',{fx:'drift',amp:.6,per:5}],['Bandeau défilant',{fx:'crawl',amp:1,per:6}],['Générique de fin',{fx:'credits',amp:1,per:6}],['Écho',{fx:'echo',amp:.6,per:1.6}],['Étirer',{fx:'stretch',amp:.6,per:1.3}]];
const TTFXN=['zoom','drop','big','strx','sqz','blurl','ink','diss','blow','maskd','wiper','wiped','wipeu','wipem','roll','spiral','flipx','flipy','swing','arc','fly','throw','speed','wave','gath','scram','glitch','rgb','flick','outl'],TTLOOPN=['heart','wave','jump','bounce','swing','dance','jelly','quake','neon','flash','hue','shine','glitch','rgb','turn','flip','flipl','tip','grow','drift','crawl','credits','echo','stretch'],
  TTLOOPL=new Set(['wave','jump','dance','hue','shine','flipl','jelly']); /* boucles jouées lettre par lettre */
const TTWD={wipe:1,draw:1,wiper:2,wiped:3,wipeu:4,wipem:5};

/* ---------- Styles de texte ---------- */
const TTST=[['Simple',{color:'#ffffff'}],['Ombre douce',{color:'#ffffff',shadow:{c:'#000000',b:.35,dy:.04,op:.65}}],['Contour noir',{color:'#ffffff',stroke:{c:'#000000',w:.14}}],['Contour blanc',{color:'#111111',stroke:{c:'#ffffff',w:.16}}],['Jaune vif',{color:'#ffe600',stroke:{c:'#000000',w:.16}}],['Rouge choc',{color:'#ff2d2d',stroke:{c:'#ffffff',w:.14},st2:{c:'#000000',w:.26}}],['Double contour',{color:'#ffffff',stroke:{c:'#ff2e88',w:.14},st2:{c:'#2b1055',w:.28}}],['Creux',{color:'#ffffff',hol:true,stroke:{c:'#ffffff',w:.05}}],
  ['Or',{color:'#fff3c4',grad:['#fff3c4','#d9a441','#8a5a14','#f6d98a'],shadow:{c:'#000000',b:.18,dy:.05,op:.6}}],['Argent',{color:'#ffffff',grad:['#ffffff','#9aa4ad','#4b545c','#e4eaef'],shadow:{c:'#000000',b:.18,dy:.05,op:.6}}],['Or rose',{color:'#ffe3dc',grad:['#ffe3dc','#d98b7c','#9b4f48','#f6c6bb']}],['Coucher de soleil',{color:'#ffd15c',grad:['#ffd15c','#ff5f6d','#8e2de2']}],['Océan',{color:'#9bf6ff',grad:['#9bf6ff','#2193b0','#123a7a']}],['Bonbon',{color:'#ffb3e6',grad:['#ffb3e6','#ff4fa3','#8c52ff'],stroke:{c:'#ffffff',w:.08}}],['Feu',{color:'#fff27a',grad:['#fff27a','#ff9a1f','#d21f0c'],glow:{c:'#ff5a00',b:.5}}],['Forêt',{color:'#e8ffcf',grad:['#e8ffcf','#5fa84a','#1d4d2b']}],
  ['Néon rose',{color:'#ffe4f6',glow:{c:'#ff1fa8',b:.6}}],['Néon bleu',{color:'#e0fbff',glow:{c:'#00c2ff',b:.6}}],['Néon vert',{color:'#eaffea',glow:{c:'#21ff5f',b:.6}}],['Néon creux',{color:'#ffffff',hol:true,stroke:{c:'#fff0c9',w:.035},glow:{c:'#ff9d00',b:.55}}],['Halo blanc',{color:'#ffffff',glow:{c:'#ffffff',b:.45}}],
  ['Relief noir',{color:'#ffffff',ext:{c:'#111111',n:.12}}],['Relief rouge',{color:'#fff4e0',ext:{c:'#c21d1d',n:.14}}],['Relief bleu',{color:'#ffe14d',stroke:{c:'#1b1464',w:.07},ext:{c:'#1b1464',n:.14}}],['BD',{color:'#ffe600',stroke:{c:'#111111',w:.1},ext:{c:'#e01e37',n:.1}}],['Ombre longue',{color:'#ffffff',ext:{c:'#00000055',n:.6}}],['Rétro 80',{color:'#ffffff',grad:['#35e0ff','#ffffff','#ff48c4','#6a11cb'],stroke:{c:'#ffffff',w:.035},glow:{c:'#ff48c4',b:.35}}],['Anaglyphe',{color:'#ffffff',split:.05}],
  ['Étiquette noire',{color:'#ffffff',bg:{c:'#111111',pad:.35,r:.18}}],['Étiquette blanche',{color:'#111111',bg:{c:'#ffffff',pad:.35,r:.18}}],['Pastille dorée',{color:'#141414',bg:{c:'#d9a441',pad:.45,r:1}}],['Pastille rose',{color:'#ffffff',bg:{c:'#ff2e88',pad:.45,r:1}}],['Verre fumé',{color:'#ffffff',bg:{c:'#000000',op:.45,pad:.45,r:.3}}],['Surligneur',{color:'#111111',bg:{c:'#fff200',op:.92,pad:.12,r:0}}]];

/* ---------- Modèles de titres ---------- */
const TTMF=['Simples','Titres','Cinéma','Réseaux','Fête et mariage','Promo','Motion design','Sous-titres','Story'];
const TTM2=(()=>{const A='#d9a441',ou={fx:'fade',d:.4},T=(y,size,font,o)=>Object.assign({k:'text',slot:0,text:'Votre titre',y,size,font,out:ou},o),U=(y,size,font,o)=>Object.assign({k:'text',slot:1,text:'Sous-titre',y,size,font,weight:500,out:ou},o),X=(text,x,y,size,font,o)=>Object.assign({k:'text',slot:-1,text,x,y,size,font,out:ou},o),
  R=(x,y,w,h,o)=>Object.assign({k:'rect',x,y,w,h,color:A,out:ou},o),P=(sh,x,y,w,o)=>Object.assign({k:'path',sh,x,y,w,line:.01,color:A,out:ou},o),F=(sh,o)=>Object.assign({k:'conf',sh,n:60,color:A},o),I=(fx,d,o)=>Object.assign({fx,d},o),SH={c:'#000000',b:.3,dy:.03,op:.5},L=[],add=(f,n,s,els)=>L.push([n,s,()=>els,f]);
  let f='Titres';
  add(f,'Gros impact','Chaque mot frappe l\'écran',[T(.48,.17,'anton',{upper:true,lh:.98,in:I('big',.26,{by:'word',stag:.22}),out:I('scale',.25)})]);
  add(f,'Contour qui se remplit','Le trait d\'abord, puis la couleur',[T(.48,.16,'archivo',{upper:true,lh:1,stroke:{c:'#ffffff',w:.02},in:I('outl',.7,{by:'letter',stag:.07})})]);
  add(f,'Relief 3D','Lettres épaisses qui surgissent',[T(.47,.16,'titan',{color:'#fff4e0',ext:{c:'#c21d1d',n:.14},in:I('pop',.5,{by:'letter',stag:.05,ease:'back'}),loop:{fx:'float',amp:.25,per:2.4}}),U(.6,.04,'poppins',{in:I('fade',.5,{delay:.7})})]);
  add(f,'Texte coupé en deux','Deux lignes qui glissent l\'une vers l\'autre',[T(.43,.13,'bebas',{in:I('left',.7)}),U(.55,.13,'bebas',{weight:400,color:A,in:I('right',.7)})]);
  add(f,'Cadre','Un cadre se dessine autour du titre',[P('cadre',.5,.49,.9,{hh:.3,line:.006,color:'#ffffff',in:I('draw',1,{ease:'io'}),out:I('draw',.4)}),T(.47,.085,'montserrat',{weight:800,upper:true,track:.06,in:I('mask',.6,{delay:.5,by:'letter',stag:.03})}),U(.56,.032,'montserrat',{track:.25,upper:true,in:I('fade',.6,{delay:1})})]);
  add(f,'Blocs de couleur','Un bloc passe et laisse le texte',[R(.5,.47,1.2,.17,{in:I('draw',.45,{ease:'io'}),color:'#e01e37'}),T(.47,.11,'archivo',{upper:true,in:I('mask',.5,{delay:.3})}),U(.6,.04,'poppins',{in:I('up',.5,{delay:.6})})]);
  add(f,'Lettres magnétiques','Les lettres arrivent de partout',[T(.48,.13,'unbounded',{weight:800,in:I('gath',.9,{by:'letter',stag:.02}),out:I('gath',.5,{by:'letter',stag:.01})})]);
  add(f,'Cinétique','Mots rapides, flou de vitesse',[T(.47,.14,'syne',{weight:800,upper:true,lh:1,in:I('speed',.35,{by:'word',stag:.14}),out:I('speed',.25)}),R(.5,.6,.5,.012,{in:I('draw',.4,{delay:.5})})]);
  add(f,'Glitch','Image brouillée, style numérique',[T(.48,.13,'orbitron',{weight:900,upper:true,in:I('glitch',.7,{ease:'lin'}),loop:{fx:'glitch',amp:.5,per:1.6},out:I('glitch',.35,{ease:'lin'})}),U(.58,.03,'vt',{track:.3,upper:true,color:'#35e0ff',in:I('scram',.4,{by:'letter',stag:.04,delay:.5})})]);
  add(f,'Décodage','Chiffres et lettres qui se cherchent',[T(.48,.09,'grotesk',{upper:true,in:I('scram',.5,{by:'letter',stag:.06})}),U(.56,.03,'grotesk',{color:'#21ff5f',in:I('type',.05,{by:'letter',stag:.03,delay:.9})})]);
  f='Cinéma';
  add(f,'Bande-annonce','Titre doré, lumière qui passe',[T(.47,.1,'cinzel',{weight:800,upper:true,track:.14,grad:['#fff3c4','#d9a441','#8a5a14','#f6d98a'],in:I('blur',1.4),loop:{fx:'grow',amp:.25,per:5},out:I('blur',.7)}),U(.58,.03,'cinzel',{upper:true,track:.4,in:I('track',1.4,{delay:.8})})]);
  add(f,'Générique de début','Un nom, une fonction, tout en finesse',[U(.45,.026,'cormorant',{italic:true,in:I('fade',1),color:'#e6dccb'}),T(.5,.055,'cormorant',{weight:700,upper:true,track:.3,in:I('blur',1.2,{delay:.3}),out:I('blur',.7)})]);
  add(f,'Générique de fin','Le texte monte tout seul',[T(.5,.045,'oswald',{weight:400,lh:1.9,loop:{fx:'credits',amp:1,per:6}})]);
  add(f,'Documentaire','Trait, lieu et date',[R(.07,.8,.004,.13,{color:'#ffffff',in:I('fade',.5)}),T(.78,.05,'playfair',{x:.09,ax:'l',in:I('mask',.7,{delay:.15}),shadow:SH}),U(.835,.026,'grotesk',{x:.09,ax:'l',upper:true,track:.2,in:I('mask',.6,{delay:.35}),shadow:SH})]);
  add(f,'Thriller','Lettres rouges qui tremblent',[T(.48,.13,'anton',{upper:true,track:.08,color:'#d61f1f',in:I('flick',.9,{by:'letter',stag:.06,ease:'lin',ord:'rnd'}),loop:{fx:'shake',amp:.35,per:1},out:I('flick',.4,{ease:'lin'})})]);
  add(f,'Science-fiction','Bleu, lignes fines',[R(.5,.41,.7,.002,{color:'#35e0ff',in:I('draw',.9,{ease:'io'})}),T(.48,.08,'orbitron',{weight:500,upper:true,track:.3,color:'#e0fbff',glow:{c:'#00c2ff',b:.4},in:I('wipem',.9,{ease:'io'})}),R(.5,.55,.7,.002,{color:'#35e0ff',in:I('draw',.9,{ease:'io',delay:.15})}),U(.59,.025,'orbitron',{track:.5,upper:true,color:'#9bf6ff',in:I('fade',.7,{delay:.9})})]);
  add(f,'Chapitre','Numéro puis titre, à l\'ancienne',[U(.42,.03,'playfair',{italic:true,in:I('fade',.9)}),T(.49,.085,'playfair',{in:I('mask',.9,{delay:.3,by:'word',stag:.1})}),P('vague',.5,.57,.18,{line:.005,in:I('draw',.9,{delay:.8})})]);
  add(f,'Vieux film','Machine à écrire, léger tremblement',[T(.48,.07,'elite',{in:I('type',.05,{by:'letter',stag:.09}),caret:true,loop:{fx:'shake',amp:.12,per:1}})]);
  f='Réseaux';
  add(f,'Abonne-toi','Bouton rouge et cloche',[R(.5,.8,.52,.13,{r:.3,color:'#e62117',in:I('pop',.5,{ease:'back'}),out:I('pop',.3),loop:{fx:'pulse',amp:.35,per:1.2}}),T(.8,.055,'montserrat',{weight:800,upper:true,in:I('pop',.45,{delay:.12,ease:'back'}),out:I('pop',.3),loop:{fx:'pulse',amp:.35,per:1.2}}),P('fleche',.78,.68,.16,{rot:120,line:.016,color:'#ffffff',in:I('draw',.5,{delay:.6}),loop:{fx:'float',amp:.6,per:.9}})]);
  add(f,'J\'aime','Cœur qui bat',[P('coeur',.5,.42,.32,{line:0,color:'#ff2e55',in:I('pop',.5,{ease:'back'}),out:I('pop',.3),loop:{fx:'heart',amp:.7,per:1}}),F('coeurs',{n:22,color:'#ff2e55',x:.5,y:.42}),T(.66,.06,'poppins',{in:I('up',.5,{delay:.3,ease:'back'}),shadow:SH})]);
  add(f,'Mon compte','Nom d\'utilisateur dans une pastille',[T(.86,.042,'poppins',{bg:{c:'#ffffff',pad:.55,r:1},color:'#111111',in:I('pop',.5,{ease:'back'}),out:I('pop',.3)}),U(.925,.028,'poppins',{in:I('fade',.5,{delay:.4}),shadow:SH})]);
  add(f,'Bulle de message','Comme une conversation',[P('bulle',.5,.45,.86,{hh:.24,line:0,color:'#2f7bff',in:I('pop',.45,{ease:'back'}),out:I('pop',.25)}),T(.445,.05,'poppins',{weight:500,maxw:.62,in:I('fade',.3,{delay:.25})}),U(.6,.05,'poppins',{x:.44,color:'#111111',bg:{c:'#e9e9eb',pad:.55,r:.7},in:I('pop',.45,{delay:1,ease:'back'})})]);
  add(f,'Attends la fin','Texte qui secoue pour accrocher',[T(.2,.075,'montserrat',{weight:800,color:'#ffe600',stroke:{c:'#000000',w:.16},in:I('pop',.35,{ease:'back'}),loop:{fx:'quake',amp:.35,per:1}})]);
  add(f,'En direct','Pastille rouge qui clignote',[R(.14,.1,.2,.075,{r:.25,color:'#e62117',in:I('fade',.3)}),{k:'circle',x:.085,y:.1,r:.012,color:'#ffffff',out:ou,loop:{fx:'blink',amp:1,per:1}},X('EN DIRECT',.155,.1,.026,'montserrat',{weight:800,in:I('fade',.3)}),T(.17,.05,'montserrat',{x:.04,ax:'l',weight:800,in:I('left',.5,{delay:.2}),shadow:SH})]);
  add(f,'Regarde ici','Flèche dessinée à la main',[T(.3,.08,'caveat',{in:I('wipe',.8,{ease:'io'}),shadow:SH}),P('flechem',.58,.46,.26,{line:.012,color:'#ffffff',in:I('draw',.7,{delay:.6})})]);
  add(f,'Entouré au feutre','Un cercle se dessine autour du mot',[T(.48,.1,'pmarker',{in:I('fade',.3)}),P('rondm',.5,.485,.7,{hh:.26,line:.012,color:'#ff2d2d',in:I('draw',.8,{delay:.3,ease:'io'})})]);
  f='Fête et mariage';
  add(f,'Mariage élégant','Écriture fine et rameaux',[P('feuille',.5,.34,.22,{line:.004,color:'#f1e2c4',in:I('draw',1.4,{ease:'io'})}),T(.47,.15,'vibes',{weight:400,color:'#fffaf0',in:I('wipe',1.6,{ease:'io',delay:.2}),shadow:SH}),U(.6,.03,'cormorant',{upper:true,track:.35,in:I('fade',1,{delay:1.5}),shadow:SH})]);
  add(f,'Prénoms','Deux prénoms, un cœur au milieu',[T(.38,.13,'allura',{in:I('up',.9),shadow:SH}),P('coeur',.5,.495,.06,{line:0,color:'#e8a0a0',in:I('pop',.6,{delay:.7,ease:'back'}),loop:{fx:'heart',amp:.5,per:1.2}}),U(.62,.13,'allura',{in:I('down',.9),shadow:SH})]);
  add(f,'Joyeux anniversaire','Confettis et lettres qui dansent',[F('confetti',{n:90}),T(.47,.13,'lucky',{color:'#ffe600',stroke:{c:'#7a1fa2',w:.14},in:I('drop',.9,{by:'letter',stag:.06,ease:'bounce'}),loop:{fx:'dance',amp:.35,per:1.1}}),U(.62,.05,'fredoka',{weight:600,in:I('pop',.5,{delay:1,ease:'back'}),shadow:SH})]);
  add(f,'Pluie de cœurs','Doux et romantique',[F('coeurs',{n:34,color:'#ff6f91'}),T(.48,.12,'dancing',{in:I('blur',1),shadow:SH})]);
  add(f,'Nouvel an','Étincelles dorées',[F('etincelles',{n:80,color:'#ffd978'}),T(.47,.15,'abril',{grad:['#fff3c4','#d9a441','#8a5a14','#f6d98a'],in:I('scale',1),loop:{fx:'shine',amp:1,per:2}}),U(.6,.035,'poppins',{upper:true,track:.3,in:I('fade',.8,{delay:.8})})]);
  add(f,'Bébé','Rond et tendre',[F('bulles',{n:26,color:'#bfe6ff'}),T(.47,.12,'fredoka',{weight:600,color:'#ffffff',stroke:{c:'#7cc4ec',w:.12},in:I('pop',.6,{by:'letter',stag:.06,ease:'elastic'}),loop:{fx:'wave',amp:.25,per:2}})]);
  add(f,'Neige','Flocons et écriture',[F('neige',{n:80,color:'#ffffff'}),T(.48,.13,'sacramento',{in:I('wipe',1.5,{ease:'io'}),shadow:SH})]);
  f='Promo';
  add(f,'Grosse promo','Éclat qui tourne, prix au centre',[P('eclat',.5,.42,.62,{line:0,color:'#e01e37',in:I('pop',.5,{ease:'back'}),out:I('pop',.25),loop:{fx:'sway',amp:.6,per:2}}),T(.42,.15,'anton',{color:'#ffe600',in:I('big',.3,{delay:.25}),out:I('pop',.25),loop:{fx:'pulse',amp:.4,per:.9}}),U(.68,.05,'montserrat',{weight:800,upper:true,bg:{c:'#111111',pad:.45,r:.2},in:I('up',.4,{delay:.5,ease:'back'})})]);
  add(f,'Prix barré','L\'ancien prix rayé, le nouveau qui surgit',[U(.38,.07,'montserrat',{in:I('fade',.3)}),R(.5,.38,.34,.012,{rot:-8,color:'#e01e37',in:I('draw',.35,{delay:.6})}),T(.52,.17,'archivo',{color:'#ffe600',stroke:{c:'#000000',w:.08},in:I('pop',.6,{delay:.95,ease:'elastic'}),loop:{fx:'pulse',amp:.3,per:1}})]);
  add(f,'Compteur','Le nombre monte tout seul',[T(.46,.2,'bebas',{count:true,in:I('fade',.3)}),U(.6,.045,'poppins',{in:I('up',.5,{delay:.4})})]);
  add(f,'Nouveau','Ruban et étoile',[P('etoile',.5,.33,.16,{line:0,in:I('spin',.7,{ease:'back'}),loop:{fx:'sway',amp:.8,per:1.6}}),T(.48,.12,'spartan',{weight:800,upper:true,in:I('mask',.6,{by:'letter',stag:.04,delay:.2})}),U(.58,.04,'poppins',{color:'#141414',bg:{c:A,pad:.4,r:.2},in:I('pop',.4,{delay:.7,ease:'back'})})]);
  add(f,'Bandeau d\'info','Texte qui défile en bas',[R(.5,.93,4,.1,{color:'#e01e37',in:I('fade',.3)}),T(.93,.045,'oswald',{weight:700,upper:true,maxw:1,loop:{fx:'crawl',amp:1,per:6}})]);
  add(f,'Liste cochée','Chaque ligne avec son V vert',[T(.38,.055,'poppins',{x:.3,ax:'l',maxw:.6,in:I('left',.4)}),P('coche',.22,.38,.07,{color:'#35d07f',line:.014,in:I('draw',.35,{delay:.3})}),U(.49,.055,'poppins',{x:.3,ax:'l',weight:700,maxw:.6,in:I('left',.4,{delay:.5})}),P('coche',.22,.49,.07,{color:'#35d07f',line:.014,in:I('draw',.35,{delay:.8})}),{k:'text',slot:2,text:'',x:.3,y:.6,ax:'l',size:.055,font:'poppins',maxw:.6,in:I('left',.4,{delay:1}),out:ou},P('coche',.22,.6,.07,{color:'#35d07f',line:.014,in:I('draw',.35,{delay:1.3})})]);
  f='Motion design';
  add(f,'Compte à rebours','3, 2, 1… avec un cercle',[P('cercle',.5,.48,.5,{line:.014,in:I('draw',1,{ease:'lin'}),loop:{fx:'turn',amp:1,per:1}}),X('3',.5,.485,.26,'anton',{cd:true})]);
  add(f,'Barre de progression','Se remplit pendant le titre',[R(.5,.9,.8,.016,{r:1,color:'#ffffff',op:.3}),R(.1,.9,1.42,.016,{ax:'l',r:1,prog:.8}),T(.84,.045,'poppins',{in:I('fade',.4),shadow:SH})]);
  add(f,'Viseur de caméra','REC, cadre et chrono',[P('viseur',.5,.5,.9,{hh:.84,ww:1,line:.006,color:'#ffffff',in:I('fade',.3)}),{k:'circle',x:.1,y:.1,r:.014,color:'#ff2d2d',out:ou,loop:{fx:'blink',amp:1,per:1}},X('REC',.14,.1,.035,'vt',{ax:'l'}),X('00:00:00',.9,.1,.035,'vt',{ax:'r',clk:true}),T(.88,.045,'vt',{upper:true,in:I('type',.05,{by:'letter',stag:.05})})]);
  add(f,'Cassette VHS','Date et PLAY, années 90',[X('PLAY ▶',.08,.1,.05,'vt',{ax:'l',split:.05}),T(.84,.06,'vt',{x:.08,ax:'l',upper:true,split:.05,loop:{fx:'glitch',amp:.25,per:2}}),U(.91,.045,'vt',{x:.08,ax:'l',split:.05})]);
  add(f,'Rayons','Traits qui jaillissent du centre',[P('rayons',.5,.47,.8,{line:.012,in:I('draw',.6),loop:{fx:'turn',amp:.25,per:8}}),T(.47,.11,'righteous',{in:I('pop',.5,{delay:.15,ease:'back'})})]);
  add(f,'Formes qui dansent','Ronds, croix et triangles',[P('triangle',.2,.28,.12,{color:'#ff5f6d',in:I('spin',.6),loop:{fx:'turn',amp:1,per:6}}),P('croix',.82,.3,.1,{color:'#35e0ff',line:.016,in:I('pop',.5,{delay:.1,ease:'back'}),loop:{fx:'sway',amp:1,per:2}}),{k:'circle',x:.2,y:.7,r:.05,line:.014,color:'#ffe600',in:I('pop',.5,{delay:.2,ease:'back'}),out:ou,loop:{fx:'float',amp:1,per:2}},P('vague',.8,.7,.2,{color:'#21ff5f',line:.014,in:I('draw',.6,{delay:.3}),loop:{fx:'float',amp:1,per:2.4}}),T(.49,.11,'unbounded',{weight:800,in:I('pop',.5,{by:'word',stag:.12,ease:'back'})})]);
  add(f,'Éclair','Énergie, sport',[P('eclair',.5,.34,.24,{line:0,color:'#ffe600',in:I('flick',.5,{ease:'lin'}),loop:{fx:'neon',amp:.6,per:1}}),T(.56,.13,'bangers',{upper:true,stroke:{c:'#111111',w:.12},in:I('speed',.4,{delay:.2}),loop:{fx:'shake',amp:.3,per:1}})]);
  add(f,'Souligné','Un trait ondulé passe dessous',[T(.47,.11,'poppins',{in:I('up',.5)}),P('vague',.5,.56,.5,{line:.012,in:I('draw',.6,{delay:.35,ease:'io'})})]);
  add(f,'BD','Explosion façon bande dessinée',[P('eclat',.5,.46,.9,{hh:.55,line:0,color:'#e01e37',in:I('pop',.35,{ease:'back'})}),P('eclat',.5,.46,.76,{hh:.45,line:0,color:'#ffe600',in:I('pop',.4,{delay:.06,ease:'back'})}),T(.46,.15,'bangers',{color:'#ffffff',stroke:{c:'#111111',w:.12},ext:{c:'#111111',n:.06},rot:-6,in:I('big',.3,{delay:.15}),loop:{fx:'quake',amp:.25,per:1}})]);
  add(f,'Jeu vidéo','Pixels et texte qui clignote',[T(.45,.075,'pixel',{color:'#21ff5f',in:I('type',.05,{by:'letter',stag:.07}),ext:{c:'#0b5c22',n:.08}}),U(.58,.03,'pixel',{loop:{fx:'blink',amp:1,per:1},in:I('fade',.1,{delay:1})})]);
  add(f,'Bandeau interview','Nom et métier, deux barres',[R(.06,.79,.62,.085,{ax:'l',color:'#ffffff',in:I('draw',.45,{ease:'io'}),out:I('draw',.3)}),R(.06,.87,.44,.06,{ax:'l',in:I('draw',.45,{ease:'io',delay:.15}),out:I('draw',.3)}),T(.79,.045,'montserrat',{x:.085,ax:'l',weight:800,color:'#141414',maxw:.5,in:I('mask',.45,{delay:.3})}),U(.87,.03,'montserrat',{x:.085,ax:'l',color:'#141414',maxw:.4,in:I('mask',.45,{delay:.42})})]);
  f='Sous-titres';const Y=.8,ST={weight:800,maxw:.86,out:I('fade',.12)};
  add(f,'Mot en couleur','Le mot dit change de couleur',[T(Y,.062,'montserrat',{...ST,stroke:{c:'#000000',w:.16},act:{m:'col',c:'#ffe600'}})]);
  add(f,'Mot encadré','Un cadre suit le mot',[T(Y,.062,'montserrat',{...ST,stroke:{c:'#000000',w:.1},act:{m:'box',c:'#ff2e88'}})]);
  add(f,'Mot qui grossit','Le mot dit grossit un peu',[T(Y,.06,'poppins',{...ST,stroke:{c:'#000000',w:.16},act:{m:'pop',c:'#35d07f'}})]);
  add(f,'Un mot à la fois','Très gros, rythme rapide',[T(.55,.14,'anton',{...ST,upper:true,stroke:{c:'#000000',w:.12},solo:true})]);
  add(f,'Karaoké','La phrase se colore au fur et à mesure',[T(Y,.062,'montserrat',{...ST,stroke:{c:'#000000',w:.14},act:{m:'kar',c:'#35e0ff'}})]);
  add(f,'Sobre','Blanc sur fond sombre, comme à la télé',[T(.86,.045,'poppins',{weight:400,maxw:.86,bg:{c:'#000000',op:.6,pad:.35,r:.12},in:I('fade',.15),out:I('fade',.15)})]);
  add(f,'Jaune cinéma','Jaune, petit contour noir',[T(.86,.05,'oswald',{weight:400,maxw:.86,color:'#ffe98a',stroke:{c:'#000000',w:.1},in:I('fade',.15),out:I('fade',.15)})]);
  return L;})();

/* Formes dessinées (motion design) : des tracés dans une boîte de −0,5 à 0,5 ; chaque tracé est une liste de points */
const MVSH=(()=>{const arc=(r,a0,a1,n,fx)=>Array.from({length:n+1},(_,i)=>{const a=a0+(a1-a0)*i/n;return fx?fx(a,i/n):[Math.cos(a)*r,Math.sin(a)*r];}),P2=Math.PI*2,star=(n,r)=>Array.from({length:2*n+1},(_,i)=>{const a=-Math.PI/2+i*Math.PI/n,q=i%2?r:.5;return [Math.cos(a)*q,Math.sin(a)*q];});
  return {cercle:[arc(.5,-Math.PI/2,P2-Math.PI/2,64)],coeur:[arc(1,0,P2,64,a=>[Math.pow(Math.sin(a),3)*.5,-(13*Math.cos(a)-5*Math.cos(2*a)-2*Math.cos(3*a)-Math.cos(4*a))/34-.03])],etoile:[star(5,.2)],eclat:[star(14,.36)],triangle:[[[0,-.5],[.5,.4],[-.5,.4],[0,-.5]]],
    croix:[[[-.4,-.4],[.4,.4]],[[.4,-.4],[-.4,.4]]],coche:[[[-.45,.02],[-.12,.36],[.48,-.36]]],fleche:[[[-.5,0],[.5,0]],[[.2,-.28],[.5,0],[.2,.28]]],flechem:[arc(1,0,1,24,(a,i)=>[-.35+.6*i,-.5+.95*i*i+Math.sin(i*6)*.05]),[[-.02,.3],[.26,.47],[.36,.14]]],
    vague:[Array.from({length:65},(_,i)=>[-.5+i/64,Math.sin(i/64*P2*3)*.07])],rondm:[arc(1,-2.4,P2-1.7,72,(a,i)=>[Math.cos(a)*(.5-.03*i),Math.sin(a)*(.46+.05*i)])],cadre:[[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5],[-.5,-.5]]],
    viseur:[[[-.5,-.38],[-.5,-.5],[-.42,-.5]],[[.42,-.5],[.5,-.5],[.5,-.38]],[[.5,.38],[.5,.5],[.42,.5]],[[-.42,.5],[-.5,.5],[-.5,.38]]],eclair:[[[.12,-.5],[-.3,.08],[-.02,.08],[-.14,.5],[.3,-.12],[.02,-.12],[.12,-.5]]],
    bulle:[[...arc(1,Math.PI,1.5*Math.PI,8,a=>[-.42+Math.cos(a)*.08,-.3+Math.sin(a)*.2]),...arc(1,1.5*Math.PI,P2,8,a=>[.42+Math.cos(a)*.08,-.3+Math.sin(a)*.2]),...arc(1,0,Math.PI/2,8,a=>[.42+Math.cos(a)*.08,.15+Math.sin(a)*.2]),[-.25,.35],[-.42,.52],[-.37,.34],...arc(1,Math.PI/2,Math.PI,8,a=>[-.42+Math.cos(a)*.08,.15+Math.sin(a)*.2]),[-.5,-.3]]],
    rayons:Array.from({length:16},(_,i)=>{const a=i*P2/16,r=i%2?.44:.5;return [[Math.cos(a)*.34,Math.sin(a)*.34],[Math.cos(a)*r,Math.sin(a)*r]];}),
    feuille:[arc(1,0,1,24,(a,i)=>[-.5+i,Math.sin(i*Math.PI)*-.08]),...[-.38,-.24,-.1,.1,.24,.38].flatMap(x=>{const y=-Math.cos(x*Math.PI)*.08,s=x<0?-1:1;return [-1,1].map(v=>arc(1,0,1,10,(a,i)=>[x+s*.09*i+Math.sin(i*Math.PI)*.02*v,y+v*(.11*i)]));})]};})();

/* ---------- Moteur des transitions ----------
   Une transition vit sur le plan qui arrive (g.tr = {fx,d}) et se joue juste après la coupe : la durée du montage ne change pas.
   Le plan qui part continue au-delà de sa coupe s'il reste de la matière, sinon sa dernière image reste. Sans plan voisin, c'est une
   apparition (g.tr sur le premier plan) ou une disparition (g.to sur le dernier), depuis ou vers le noir. */
const trMate=(g,end)=>MT.segs.find(h=>h!==g&&Math.abs(end?mtEnd(g)-h.t0:mtEnd(h)-g.t0)<.02)||null;
const trClean=x=>x&&TRX[x.fx]?{fx:x.fx,d:Math.min(3,Math.max(.1,+x.d||TRX[x.fx].d))}:null,mvClean=x=>x&&MVX[x.fx]?{fx:x.fx,f:Math.min(1.5,Math.max(.1,+x.f||1))}:null;
function trAt(g,T){if(!g)return null;const len=mtLen(g),t=T-g.t0,u=mtEnd(g)-T;
  if(g.tr&&TRX[g.tr.fx]){const d=Math.min(g.tr.d,len);if(t>=-1e-3&&t<d)return {X:TRX[g.tr.fx],p:Math.max(0,t)/d,t:Math.max(0,t),A:trMate(g),B:g};}
  if(g.to&&TRX[g.to.fx]&&!trMate(g,true)){const d=Math.min(g.to.d,len);if(u<d)return {X:TRX[g.to.fx],p:1-Math.max(0,u)/d,A:g,B:null,out:true};}
  return null;}
const trLive=T=>{const g=mtCur();return !!g&&(!!g.mv||!!trAt(g,T));};
/* Un programme graphique par effet, fabriqué à la première utilisation : rien à attendre à l'ouverture */
const trProg=(P,mv,K)=>{const k=(mv?'mv':'tr')+K;if(P[k])return P[k];if(mv)return P[k]=mkProg(FS_MV.replace('uniform int uK;','const int uK='+K+';'));
  const L=FS_TR.split(/\n  (?=else if\(K==)/),head=L[0],i=L.length-1,tail=L[i].slice(L[i].indexOf('\n  o=vec4('));L[i]=L[i].slice(0,-tail.length);
  const b=L.slice(1).find(x=>x.slice(0,x.indexOf(')')+1).match(/\d+/g).includes(String(K)));return P[k]=mkProg(head.replace('uniform int uK;','const int uK='+K+';')+'\n  '+b+tail);};
const trVals=(X,p,A,B,w,h)=>({uA:A,uB:B,uT:p,uAR:w/h,uFlip:0,uS:X.S,uN:X.N,uD:X.D,uC:X.C});
const mvVals=(m,g,T,A,w,h)=>({uA:A,uT:T,uL:g?mtLen(g):4,uAR:w/h,uF:m.f});
const TRG={X:null};
const trRT=(X,n)=>{const S=X.tr||(X.tr={});let r=S[n];if(r&&(r.w!==X.w||r.h!==X.h)){freeRT(r);r=null;}return r||(S[n]=mkRT(X.w,X.h,true));};
const trFree=X=>{for(const k in X.tr||{})freeRT(X.tr[k]);X.tr=null;};
const trFill=r=>{gl.bindFramebuffer(gl.FRAMEBUFFER,r.fbo);gl.viewport(0,0,r.w,r.h);gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);return r;};
/* Mouvement du plan (battement, tremblement…) posé sur son image */
function mvOn(X,g,r,T,n){const m=g&&g.mv;if(!m||!MVX[m.fx])return r;const o=trRT(X,n);pass(trProg(PR,1,MVX[m.fx].K),o,mvVals(m,g,T,r.tex,X.w,X.h));return o;}
/* Image du plan qui part : ses réglages, son zoom lent, ses calques, à l'instant de sa coupe */
function trOther(TX,X){const H=MT.ta,A=TX.A,r=trRT(X,'a');if(!A)return trFill(r);if(!H||H.g!==A)return null;if(H.fz)return H.fz;
  const im=H.im;if(!im||!im.pv||!(im.still||im.video)||(im.video&&!H.f&&im.video.readyState<2))return null;
  const s=[cur,state,MT.k,MT.T,MT.fs,XF,XT],nf=im.nfit,lk=[im.lockG,im.lockM,im.lockGA],same=im===s[0];
  try{cur=im;state=H.st;MT.k=MT.segs.indexOf(A);MT.T=mtEnd(A)-.001;MT.fs=-1;XF=H.f||null;XT=H.f?H.ft:null;if(H.nf||same)im.nfit=H.nf||null;
    if(im.video)vidDecode();const L=nodeStates(state);L[L.length-1]=mtFx(L[L.length-1]);
    const fit=!im.nfit||im.nfit.length!==L.length||(!H.nf&&im.fk!==A.id),S=chainRun(im,im.pv,L,fit,true);im.fk=A.id;if(H.nf||same)H.nf=im.nfit;im.lockG=im.nfit[L.length-1].g;xDraw(X,im.pv,S,r);
  }finally{[cur,state,MT.k,MT.T,MT.fs,XF,XT]=s;if(same){im.nfit=nf;im.fk=(mtCur()||{}).id;dirty=true;}else im.fullDirty=true;[im.lockG,im.lockM,im.lockGA]=lk;}
  return mvOn(X,A,r,mtLen(A)+TX.t,'a2');}
/* Dans frame() : si une transition ou un mouvement est en cours, compose l'image et la pose à l'écran (calm : non) et dans le fichier. Rend le repère de l'image dans le fichier, ou null s'il n'y a rien à faire */
function trGo(set,S,calm){const g=mtCur();if(!MT.on||!g)return null;let TX=XR&&XR.noTr?null:trAt(g,MT.T);const mv=g.mv&&!(view.split||view.before||brush.mod||view.mode!=='fit');if(!TX&&!mv)return null;
  let X=XR;const b=MT.fr;if(!X){if(!b||b[2]<8||b[3]<8)return null;const k=Math.min(1,2560/Math.max(b[2],b[3]));X=TRG.X||(TRG.X={pf:false,fit:'fit',px:.5});X.w=Math.round(b[2]*k);X.h=Math.round(b[3]*k);}
  const r=trRT(X,'b'),at=xDraw(X,set,S,r),me=mv?mvOn(X,g,r,MT.T-g.t0,'b2'):r;let A=null,B=null;
  if(TX){if(TX.out){A=me;B=trFill(trRT(X,'a'));}else{A=trOther(TX,X);B=me;if(!A){if(!mv&&!XR)return null;TX=null;}}}
  const o=XR?XR.rt:trRT(X,'o');if(TX)pass(trProg(PR,0,TX.X.K),o,trVals(TX.X,TX.p,A.tex,B.tex,X.w,X.h));else mvCopy(me,o);
  if(!calm&&b&&Math.abs(b[2]/b[3]/(X.w/X.h)-1)<.02){blitProg();pass(PR.blit,null,{uTex:o.tex,uFlip:1,uBk:0,uM:null,uMA:[0,0],uMB:[0,0]},[b[0],canvas.height-b[1]-b[3],b[2],b[3]]);}
  return at;}
const mvCopy=(r,o)=>{gl.bindFramebuffer(gl.READ_FRAMEBUFFER,r.fbo);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,o.fbo);gl.blitFramebuffer(0,0,r.w,r.h,0,0,o.w,o.h,gl.COLOR_BUFFER_BIT,gl.NEAREST);};
const blitProg=()=>{if(!PR.blit)PR.blit=mkProg('uniform sampler2D uTex,uM;uniform float uFlip,uBk;uniform vec2 uMA,uMB;void main(){vec2 u=vUV;if(uFlip>.5)u.y=1.-u.y;o=texture(uTex,u);if(uBk>.5){vec2 p=gl_FragCoord.xy*uMA+uMB;if(p.x>=0.&&p.y>=0.&&p.x<=1.&&p.y<=1.)o*=1.-texture(uM,p).r;}}');};

/* ----- Aperçu : le lecteur du plan qui part continue, sans son, pendant la transition ----- */
function trEnd(){const H=MT.ta;MT.ta=null;if(H&&H.im&&H.im.video&&H.im!==cur&&!H.im.video.paused)H.im.video.pause();}
/* Choisit les deux lecteurs : rend celui du plan qui arrive */
function trPick(g,T,im,play){const TX=trAt(g,T),A=TX&&!TX.out?TX.A:null;if(!A){trEnd();return im;}
  const ok=p=>p.cid===A.cid&&(p.still||p.video),on=cur&&ok(cur)&&MT.segs[MT.k]===A;let a=on?cur:MT.ta&&MT.ta.g===A&&MT.ta.im&&ok(MT.ta.im)?MT.ta.im:null;
  if(a===im){const q=PL.find(p=>p!==a&&p.cid===g.cid&&(p.still||p.video));if(q)im=q;else a=null;}
  if(!a)a=PL.find(p=>p!==im&&ok(p))||null;
  if(MT.ta&&MT.ta.im!==a)trEnd();const it=mtItem(A);MT.ta={g:A,im:a,play,st:A.state?sanitize(A.state):clone(it&&it.state?sanitize(it.state):DEF)};return im;}
async function trRun(g,T,play){const H=MT.ta;if(!H)return;const A=H.g,it=mtItem(A),TX=trAt(g,T);if(!TX||TX.A!==A){trEnd();return;}
  if(!H.im){if(!it||mtKo.has(A))return;try{const im=await plOpen(it);if(MT.ta!==H)return;H.im=im;}catch(e){if(!e.quiet)console.warn(e);return;}}
  const im=H.im,v=im.video;im.t=performance.now();if(!v){invalidate();return;}
  const sp=A.sp||1,t=Math.min(A.b+(MT.T-g.t0)*sp,(v.duration||1e9)-.04);v.loop=false;v.muted=true;
  if(Math.abs(v.currentTime-t)>(play&&!v.paused?.12:.01))await new Promise(r=>{const to=setTimeout(r,2500);v.addEventListener('seeked',()=>{clearTimeout(to);r();},{once:true});try{v.currentTime=t;}catch(e){clearTimeout(to);r();}});
  if(MT.ta!==H||H.im!==im)return;try{const r=sp*(shut.dir>0?shut.spd:1);if(v.playbackRate!==r)v.playbackRate=r;}catch(e){}
  if(play&&MT.play&&t<(v.duration||1e9)-.06){if(v.paused)v.play().catch(()=>{});}else if(!v.paused)v.pause();dirty=true;invalidate();}

/* ---------- Cartes animées des panneaux ---------- */
const MVC={raf:0,t:0,sets:[]};
/* L = [{n:nom, note, on(), pick(), draw(contexte, secondes, largeur, hauteur, survolée)}] ; seules les cartes visibles sont dessinées, ~20 images par seconde */
function mvCards(box,L,o){o=o||{};box.textContent='';const S={box,L:[]};const io=new IntersectionObserver(E=>{for(const e of E){const q=S.L.find(x=>x.b===e.target);if(q)q.vis=e.isIntersecting;}},{root:$('#panel'),rootMargin:'40px'});
  for(const it of L){const b=el('button','mvc'),c=el('canvas'),n=el('span');c.width=216;c.height=o.h||122;n.textContent=it.n;if(it.note)b.title=it.note;b.append(c,n);const q={b,c,x:c.getContext('2d'),it,vis:false,hov:false,t0:performance.now(),done:false};
    b.onpointerenter=()=>{q.hov=true;q.t0=performance.now();};b.onpointerleave=()=>{q.hov=false;q.done=false;};b.onclick=()=>{it.pick();mvMark();};S.L.push(q);box.append(b);io.observe(b);}
  MVC.sets=MVC.sets.filter(s=>{if(s.box===box||!s.box.isConnected){s.io.disconnect();return false;}return true;});S.io=io;MVC.sets.push(S);mvMark();if(!MVC.raf)MVC.raf=requestAnimationFrame(mvTick);}
function mvMark(){for(const s of MVC.sets)for(const q of s.L){const on=!!(q.it.on&&q.it.on());if(q.b.classList.contains('on')!==on)q.b.classList.toggle('on',on);}}
function mvTick(now){MVC.raf=0;MVC.sets=MVC.sets.filter(s=>s.box.isConnected||(s.io.disconnect(),false));const open=MVC.sets.filter(s=>s.box.offsetParent);if(!open.length)return;MVC.raf=requestAnimationFrame(mvTick);if(now-MVC.t<48||REC||document.hidden)return;MVC.t=now;
  let fresh=0;for(const s of open)for(const q of s.L){if(!q.vis||(q.it.still&&q.done&&!q.hov))continue;if(!q.done&&q.it.heavy&&fresh++>1)continue;try{q.it.draw(q.x,(now-q.t0)/1000,q.c.width,q.c.height,q.hov);}catch(e){console.warn(e);}q.done=true;}}

/* Petit atelier graphique des vignettes de transition : sa propre carte, pour ne jamais gêner l'image affichée */
const THM={gl:null,P:{},tex:[],key:''};
const thSwap=fn=>{const g=gl,d=GLX.dummy;try{gl=THM.gl;GLX.dummy=THM.tex[0]||null;return fn();}finally{gl=g;GLX.dummy=d;}};
function thPic(i,thumb){const c=document.createElement('canvas');c.width=216;c.height=122;const x=c.getContext('2d'),g=x.createLinearGradient(0,0,216,122),K=i?['#1f6f8b','#0c1c2c','#9be7ff']:['#e9a23b','#7a2e1d','#fff0c9'];g.addColorStop(0,K[0]);g.addColorStop(1,K[1]);x.fillStyle=g;x.fillRect(0,0,216,122);
  if(thumb&&thumb.complete&&thumb.naturalWidth){const k=Math.max(216/thumb.naturalWidth,122/thumb.naturalHeight),w=thumb.naturalWidth*k,h=thumb.naturalHeight*k;try{x.drawImage(thumb,(216-w)/2,(122-h)/2,w,h);return c;}catch(e){}}
  x.fillStyle=K[2];x.globalAlpha=.9;if(i){x.beginPath();x.moveTo(20,104);x.lineTo(78,40);x.lineTo(112,78);x.lineTo(140,52);x.lineTo(196,104);x.fill();}else{x.beginPath();x.arc(108,61,32,0,7);x.fill();}return c;}
async function thSet(a,b){const key=(a||'')+'|'+(b||'');if(THM.gl&&THM.key===key)return;THM.key=key;const im=u=>new Promise(r=>{if(!u){r(null);return;}const i=new Image();i.onload=()=>r(i);i.onerror=()=>r(null);i.src=u;}),L=await Promise.all([im(a),im(b)]);if(THM.key!==key)return;
  if(!THM.gl){THM.cv=document.createElement('canvas');THM.cv.width=216;THM.cv.height=122;THM.gl=THM.cv.getContext('webgl2',{antialias:false,alpha:false,preserveDrawingBuffer:true});if(!THM.gl)return;thSwap(()=>{const q=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,q);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);});}
  thSwap(()=>{for(let i=0;i<2;i++){let t=THM.tex[i];if(!t){t=THM.tex[i]=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,p,gl.LINEAR);for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);}gl.bindTexture(gl.TEXTURE_2D,t);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,thPic(i,L[i]));}});
  for(const s of MVC.sets)for(const q of s.L)q.done=false;}
/* shader : u.y = 0 en haut ; les images envoyées telles quelles ont leur haut en v = 0, l'écran a son haut en vUV.y = 1 */
function thDraw(x,w,h,prog,vals){if(!THM.gl||!THM.tex[1])return;thSwap(()=>pass(prog(),null,vals,[0,0,216,122]));x.drawImage(THM.cv,0,0,w,h);}

/* ---------- Panneau « Transition » ---------- */
const TRP={id:0,side:'tr',tab:'tr',fam:''};
const trG=()=>MT.segs.find(g=>g.id===TRP.id)||null;
function trOpen(g,side,tab){if(REC||!MT.on||!g)return;ttSel(-1);mtFxSel(-1);TRP.id=g.id;TRP.side=side||'tr';TRP.tab=tab||'tr';const t=g[TRP.side];TRP.fam=t&&TRX[t.fx]?TRX[t.fx].f:TRP.fam||TRF[0];$('#panel').classList.add('trOn');$('#trPan').hidden=false;$('#panel').scrollTop=0;trUI();}
function trClose(){if($('#trPan').hidden)return;TRP.id=0;$('#panel').classList.remove('trOn');$('#trPan').hidden=true;trJn();}
function trUI(){const g=trG();if(!g){trClose();return;}const A=TRP.side==='to'?g:trMate(g),B=TRP.side==='to'?null:g,mv=TRP.tab==='mv',k=MT.segs.indexOf(g)+1,n=h=>MT.segs.indexOf(h)+1,th=h=>{const it=h&&mtItem(h);return it&&it.thumb||'';};
  $('#trT').textContent=mv?'Mouvement du plan '+k:TRP.side==='to'?'Fin du plan '+k:A?'Transition '+n(A)+' → '+k:'Début du plan '+k;
  for(const b of $('#trTabs').children)b.classList.toggle('on',b.dataset.t===TRP.tab);$('#trFam').hidden=mv;
  if(!mv){const f=$('#trFam');f.textContent='';for(const q of TRF){const b=el('button');b.textContent=q;b.classList.toggle('on',q===TRP.fam);b.onclick=()=>{TRP.fam=q;trUI();};f.append(b);}}
  thSet(th(A),th(B));const none={n:mv?'Aucun':'Coupe nette',on:()=>{const h=trG();return !!h&&!(mv?h.mv:h[TRP.side]);},pick:()=>trPut(null),still:1,draw:(x,t,w,h)=>{x.clearRect(0,0,w,h);x.strokeStyle='#777';x.lineWidth=4;x.beginPath();x.arc(w/2,h/2,22,0,7);x.moveTo(w/2-15,h/2+15);x.lineTo(w/2+15,h/2-15);x.stroke();}};
  const L=mv?Object.values(MVX).map(X=>({n:X.n,heavy:1,on:()=>{const h=trG();return !!h&&!!h.mv&&h.mv.fx===X.k;},pick:()=>trPut(X.k),draw:(x,t,w,h)=>thDraw(x,w,h,()=>trProg(THM.P,1,X.K),{...mvVals({f:1},null,t%4,THM.tex[1],216,122),uFlip:1})}))
    :Object.values(TRX).filter(X=>X.f===TRP.fam).map(X=>({n:X.n,heavy:1,on:()=>{const h=trG(),q=h&&h[TRP.side];return !!q&&q.fx===X.k;},pick:()=>trPut(X.k),draw:(x,t,w,h)=>{const c=X.d*1.5,u=t%(c+1.1),p=u<.45?0:Math.min(1,(u-.45)/c);thDraw(x,w,h,()=>trProg(THM.P,0,X.K),{...trVals(X,p,THM.tex[0],THM.tex[1],216,122),uFlip:1});}}));
  mvCards($('#trGrid'),[none,...L]);trSync();trJn();}
function trSync(){const g=trG();if(!g)return;const mv=TRP.tab==='mv',q=mv?g.mv:g[TRP.side],s=$('#trD');$('#trDr').hidden=!q;$('#trDl').textContent=mv?'Force':'Durée';if(q){s.min=mv?.2:.1;s.max=mv?1.5:Math.max(.2,Math.min(3,mtLen(g)));s.step=.05;s.value=mv?q.f:q.d;$('#trDv').textContent=mv?Math.round(q.f*100)+' %':q.d.toFixed(1).replace('.',',')+' s';}
  $('#trAll').textContent=mv?'Mettre ce mouvement partout':'Mettre cette transition partout';$('#trAll').disabled=!q||MT.segs.length<2;$('#trNone').textContent=mv?'Retirer tous les mouvements':'Retirer toutes les transitions';$('#trNone').disabled=!MT.segs.some(h=>mv?h.mv:h.tr||h.to);}
/* Rejoue le passage : un peu avant la coupe, jusqu'à un peu après la transition */
function trSee(){const g=trG();if(!g)return;if(TRP.tab==='mv'){MT.end=Math.min(mtEnd(g),g.t0+4);mtSeek(g.t0+.001,true);return;}
  const q=g[TRP.side],d=q?q.d:.5,t=TRP.side==='to'?mtEnd(g)-d:g.t0;MT.end=Math.min(mtTotal(),t+d+.7);mtSeek(Math.max(0,t-.8),true);}
function trPut(fx){const g=trG();if(!g||REC)return;const k=TRP.tab==='mv'?'mv':TRP.side;if(!fx)delete g[k];else if(k==='mv')g.mv=mvClean({fx,f:g.mv?g.mv.f:1});else g[k]={fx,d:Math.min(Math.max(.1,mtLen(g)),TRX[fx].d)};changed();trSync();trJn();trSee();}
function trInit(){
  $('#trX').onclick=()=>trClose();$('#trSee').onclick=()=>trSee();for(const b of $('#trTabs').children)b.onclick=()=>{TRP.tab=b.dataset.t;trUI();};
  $('#trD').addEventListener('input',()=>{const g=trG();if(!g)return;const mv=TRP.tab==='mv',q=mv?g.mv:g[TRP.side];if(!q)return;if(mv)q.f=+$('#trD').value;else q.d=+$('#trD').value;changed();trSync();trJn();});$('#trD').addEventListener('change',()=>trSee());
  $('#trAll').onclick=()=>{const g=trG();if(!g)return;const mv=TRP.tab==='mv',q=mv?g.mv:g[TRP.side];if(!q)return;let n=0;for(const h of MT.segs){if(mv)h.mv={...q};else if(trMate(h)){h.tr={fx:q.fx,d:Math.min(q.d,Math.max(.1,mtLen(h)))};n++;}}changed();trSync();trJn();toast(mv?'Mouvement posé sur tous les plans.':n+(n>1?' transitions posées':' transition posée')+', une à chaque coupe.',true);};
  $('#trNone').onclick=()=>{const mv=TRP.tab==='mv';for(const h of MT.segs){if(mv)delete h.mv;else{delete h.tr;delete h.to;}}changed();mvMark();trSync();trJn();mtSeek(MT.T,false);};
  $('#mTrAdd').onclick=()=>{if(!MT.segs.length){toast('Posez d\'abord des clips sur la ligne de montage.');return;}let b=null,bd=1e9;for(const g of MT.segs)if(trMate(g)){const d=Math.abs(g.t0-MT.T);if(d<bd){bd=d;b=g;}}trOpen(b||MT.segs[0],'tr');};}
/* Petits boutons posés sur la ligne de montage, à chaque coupe (et au tout début, à la toute fin) */
function trJn(){const tr=$('#mTrack');if(!tr)return;for(const b of [...tr.querySelectorAll('.jn')])b.remove();if(!MT.on)return;const pps=mtPPS(),open=!$('#trPan').hidden&&TRP.tab==='tr';
  const add=(g,side,x,c)=>{if(mtLen(g)*pps<34)return;const q=g[side],b=el('button','jn'+(q?' on':'')+(c?' '+c:'')+(open&&TRP.id===g.id&&TRP.side===side?' cur':''));b.textContent=q?'⧓':'＋';b.style.left=x+'px';
    b.title=(q?'Transition « '+TRX[q.fx].n+' » : touchez pour la changer':side==='to'?'Animer la fin du montage':trMate(g)?'Mettre une transition entre ces deux plans':'Animer le début de ce plan');b.onpointerdown=e=>e.stopPropagation();b.onclick=e=>{e.stopPropagation();trOpen(g,side);};
    b.oncontextmenu=e=>{e.stopPropagation();window.ctxShow(e,[['Choisir la transition…',()=>trOpen(g,side)],['Revoir',()=>{trOpen(g,side);trSee();},!q],null,['Retirer la transition',()=>{delete g[side];changed();trJn();trUI2();mtSeek(MT.T,false);},!q,1]]);};tr.append(b);};
  for(const g of MT.segs){if(mtKo.has(g))continue;const a=trMate(g);if(a||g.t0<.02||g.tr)add(g,'tr',g.t0*pps,a?'':'bd');if(!trMate(g,true)&&(mtEnd(g)>=mtTotal()-.02||g.to))add(g,'to',mtEnd(g)*pps,'bf');}}
const trUI2=()=>{if(!$('#trPan').hidden){mvMark();trSync();}};

/* ---------- Panneau des titres : modèles, animations, styles, polices ---------- */
const TTU={tab:'mod',fam:'Simples',an:'in',pol:'Affiche'};
const TTALL=()=>TTP.map(p=>[p[0],p[1],p[2],/^Story/.test(p[0])?'Story':/Bandeau|Date|Étiquette/.test(p[0])?'Simples':/Cinéma|Citation|Révélation/.test(p[0])?'Cinéma':/Affiche|Néon/.test(p[0])?'Titres':'Simples']).concat(TTM2);
const ttTx=r=>r.els.filter(e=>e.k==='text'&&e.slot>=0);
/* Une recette dessinée en petit, dans le format d'une vignette ; les textes trop petits pour se lire sont agrandis */
function ttMini(x,w,h,r,t,D,cl){x.setTransform(1,0,0,1,0,0);x.clearRect(0,0,w,h);if(cl!==0){const g=x.createLinearGradient(0,0,w,h);g.addColorStop(0,'#3c4650');g.addColorStop(1,'#15181c');x.fillStyle=g;x.fillRect(0,0,w,h);}
  x.save();x.translate(w/2+r.ox*w,h/2+r.oy*h);x.scale(r.sc,r.sc);x.translate(-w/2,-h/2);for(const e of r.els)ttDrawEl(x,e,t,D,w,h);x.restore();x.setTransform(1,0,0,1,0,0);}
const ttAbc=(o,s)=>ttClean({name:'x',els:[Object.assign({k:'text',slot:0,text:s||'Titre',x:.5,y:.5,size:.34,weight:800,font:'montserrat',maxw:1},o)]});
function ttUI(){const t=ttCur();if(!t)return;mvFontes();for(const b of $('#ttTabs').children)b.classList.toggle('on',b.dataset.t===TTU.tab);const P=['mod','ani','sty','pol','cla'];for(const k of P)$('#tt_'+k).hidden=k!==TTU.tab;
  const chips=(box,L,on,fn)=>{box.textContent='';for(const [k,n] of L){const b=el('button');b.textContent=n;b.classList.toggle('on',k===on);b.onclick=()=>{fn(k);ttUI();};box.append(b);}};
  if(TTU.tab==='mod'){chips($('#ttFam'),TTMF.map(f=>[f,f]),TTU.fam,k=>TTU.fam=k);
    const V=TTU.fam==='Story',hh=V?240:122;mvCards($('#ttPre'),TTALL().filter(m=>m[3]===TTU.fam).map(m=>{const r=ttClean({name:m[0],els:m[2]()}),sub=TTU.fam==='Sous-titres';for(const e of r.els)if(e.k==='text'){if(e.slot===0&&sub)e.text='Vos mots animés';else if(e.slot===0&&e.count)e.text='1 250';else if(e.slot===0&&m[0]==='Prix barré')e.text='9 900';else if(e.slot===1&&m[0]==='Prix barré')e.text='15 000';else if(m[0]==='Prénoms')e.text=e.slot?'Yann':'Awa';}
      const k=V?1:1.35;r.sc=sub||/Bandeau|Date|Liste|VHS|Viseur|progression|direct|compte$/i.test(m[0])?1:k;return {n:m[0],note:m[1],on:()=>{const q=ttCur();return !!q&&q.r.name===m[0];},pick:()=>ttApply({name:m[0],els:m[2]()}),draw:(x,t2,w,h)=>{const D=3.2;ttMini(x,w,h,r,t2%(D+.3),D);}};}),{h:hh});}
  else if(TTU.tab==='ani'){chips($('#ttAn'),[['in','Entrée'],['out','Sortie'],['loop','En boucle']],TTU.an,k=>TTU.an=k);
    const A=TTU.an,L=A==='loop'?TTLP:TTIN,sig=(q,a)=>a?q&&q.fx===a.fx&&(A==='loop'?Math.abs(q.per-a.per*(q.fx==='crawl'||q.fx==='credits'?q.per/a.per:1))<.01&&!!q.b===!!a.b:(q.by||'all')===(a.by||'all')&&(q.ord||'')===(a.ord||'')&&(a.fx!=='pop'&&a.fx!=='drop'||q.ease===(a.ease||'out'))):!q;
    mvCards($('#ttAnG'),L.map(([n,a])=>{const r=ttAbc(A==='loop'?{loop:a,size:a&&(a.fx==='crawl'||a.fx==='credits')?.22:.3}:{[A]:a}),D=A==='loop'?Math.max(2.5,a?a.per*2:0):1.9;return {n,still:!a,on:()=>{const q=ttCur();return !!q&&ttTx(q.r).some(e=>sig(e[A],a));},pick:()=>ttPutAnim(A,a),draw:(x,t2,w,h)=>{const u=t2%(D+.35);ttMini(x,w,h,r,a?u:1,a?D:9);}};}));
    const e=ttTx(t.r)[0],q=e&&e[A];$('#ttSpR').hidden=!q;if(q){const d=A==='loop'?q.per:q.d+q.stag*6;$('#ttSp').value=Math.max(0,Math.min(1,Math.log(d/.1)/Math.log(80)));$('#ttSpL').textContent=A==='loop'?'Un tour en':'Dure';$('#ttSpV').textContent=d.toFixed(1).replace('.',',')+' s';}}
  else if(TTU.tab==='sty')mvCards($('#ttStG'),TTST.map(([n,st])=>{const r=ttAbc({...st,size:.3});return {n,still:1,heavy:0,on:()=>{const q=ttCur(),e=q&&ttTx(q.r)[0];return !!e&&JSON.stringify(ttStyOf(e))===JSON.stringify(ttStyOf(ttAbc(st).els[0]));},pick:()=>ttSty(st),draw:(x,t2,w,h)=>ttMini(x,w,h,r,1,9)};}));
  else if(TTU.tab==='pol'){const F=['Affiche','Moderne','Élégant','Manuscrit','Fun','Rétro','Système'];chips($('#ttPo'),F.map(f=>[f,f]),TTU.pol,k=>TTU.pol=k);
    const word=()=>{const q=ttCur(),e=q&&ttTx(q.r)[0];return (e&&e.text.replace(/\n/g,' ').slice(0,14))||'Titre';};
    mvCards($('#ttPoG'),Object.keys(TTFN).filter(k=>(MVF[k]?MVF[k][1]:'Système')===TTU.pol).map(k=>({n:TTFN[k],still:1,on:()=>{const q=ttCur();return !!q&&ttTx(q.r).some(e=>e.font===k);},pick:()=>{const q=ttCur();if(!q)return;for(const e of q.r.els)if(e.k==='text')e.font=k;changed();ttRow();},draw:(x,t2,w,h)=>{const s=word(),r=ttAbc({font:k,size:.3},s);x.font='800 36px '+TTF[k];const W=x.measureText(s).width||1;r.els[0].size=Math.min(.34,.34*(w*.86)/W);r.els[0].maxw=2;ttMini(x,w,h,r,1,9);}})));}}
const ttStyOf=e=>{const o={color:e.color};for(const k of TTSTK)if(e[k])o[k]=e[k];return o;};
/* Poser une animation : elle s'applique à tous les textes du titre ; chacun garde son moment d'entrée */
function ttPutAnim(A,a){const t=ttCur();if(!t||REC)return;const len=t.t1-t.t0;for(const e of ttTx(t.r)){if(!a){if(A==='loop')delete e.loop;else e[A]=null;continue;}
    if(A==='loop')e.loop={...a,per:a.fx==='crawl'||a.fx==='credits'?len:a.per};else if(A==='in')e.in={...a,delay:e.in&&e.in.delay||0};else e.out={...a,d:a.d*.75,stag:(a.stag||0)*.5};}
  t.r=ttClean(t.r);ttTouch();ttUI2();const o=A==='out';MT.end=t.t1;mtSeek(o?Math.max(t.t0,t.t1-Math.min(len,2)):t.t0+.001,true);}
function ttSty(st){const t=ttCur();if(!t||REC)return;for(const e of ttTx(t.r)){for(const k of TTSTK)delete e[k];Object.assign(e,clone(st));}t.r=ttClean(t.r);ttSync();ttTouch();}
const ttUI2=()=>{if(TTU.tab==='ani')ttUI();else mvMark();};
function ttUInit(){for(const b of $('#ttTabs').children)b.onclick=()=>{TTU.tab=b.dataset.t;ttUI();};
  $('#ttSp').addEventListener('input',()=>{const t=ttCur();if(!t)return;const A=TTU.an,d=.1*Math.pow(80,+$('#ttSp').value);for(const e of ttTx(t.r)){const q=e[A];if(!q)continue;if(A==='loop')q.per=Math.max(.2,d);else{const k=d/Math.max(.05,q.d+q.stag*6);q.d=Math.min(10,Math.max(.03,q.d*k));q.stag=Math.min(2,q.stag*k);}}$('#ttSpV').textContent=d.toFixed(1).replace('.',',')+' s';changed();});
  $('#ttSp').addEventListener('change',()=>{const t=ttCur();if(t){MT.end=t.t1;mtSeek(TTU.an==='out'?Math.max(t.t0,t.t1-2.5):t.t0+.001,true);}});}
mvFontes.then0=()=>mvFontes().then(()=>{for(const s of MVC.sets)for(const q of s.L)q.done=false;if(typeof MT!=='undefined'&&MT.on&&MT.tt.length){dirty=true;invalidate();}});
