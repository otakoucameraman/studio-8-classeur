/* Montage de Looks, style « clip » : secousses, coups, effets, personne découpée par l'IA, fonds animés, et les transitions qui vont avec.
   Chargé après mouvement.js : complète ses deux catalogues (MVX pour un plan, TRX entre deux plans). Un effet « who » a besoin de la silhouette de la personne. */
const MVG=['Mouvements','Secousses','Coups','Personne','Fond','Effets'],CLWHO=new Set(['Personne','Fond']);
for(const k in MVX)MVX[k].f='Mouvements';
/* clé : [nom, famille, programme, {P, Q réglages, C couleur, lp durée d'une boucle de vignette}] */
(()=>{let f,i=0;const add=(k,n,K,P,Q,C,o)=>{MVX[k]={k,n,f,K,P:P||[0,0,0,0],Q:Q||[0,0,0,0],C:C||[1,1,1],lp:0,...o};},R=[.95,.1,.12],OR=[1,.72,.2],AZ=[.2,.5,1],LA=[.85,.64,.25];
  f='Secousses';const S=(k,n,P,Q)=>add('s_'+k,n,100,P,Q,null,{lp:Q[3]===0||Q[3]===1||Q[3]===4?1.3:0}); /* P : x, y, rotation, zoom — Q : vitesse, amorti, couleurs décalées, sorte (0 choc, 1 tremblement, 2 tremblement continu, 3 au rythme, 4 double, 5 balancement) */
  S('choc','Choc',[.05,.035,.03,.1],[46,6,0,0]);S('choch','Choc de côté',[.09,0,0,.06],[50,6.5,0,0]);S('chocv','Choc en hauteur',[0,.08,0,.06],[50,6.5,0,0]);S('chocr','Choc en rotation',[0,0,.16,.14],[40,5.5,0,0]);S('chocz','Choc en zoom',[0,0,0,.45],[30,6,0,0]);S('chocc','Choc aux couleurs décalées',[.07,.03,.03,.12],[44,5,1,0]);
  S('double','Double choc',[.05,.03,.05,.22],[52,9,.5,4]);S('seisme','Séisme',[.07,.07,.05,.1],[17,1.5,0,1]);S('boum','Explosion',[.12,.12,.12,.25],[24,3.2,1,1]);S('elast','Élastique',[.1,0,.05,.05],[15,2.4,0,0]);S('marteau','Coups de marteau',[0,.06,0,.07],[38,9,0,3]);S('basse','Basses',[0,0,0,.16],[10,7,.6,3]);S('tete','Coups de tête',[.05,0,.07,.06],[34,7,0,3]);
  S('nerfs','Nerveux',[.018,.018,.012,.04],[22,0,0,2]);S('nerfsc','Nerveux aux couleurs décalées',[.03,.022,.02,.05],[20,0,1,2]);S('ivre','Ivresse',[.05,.02,.09,.12],[2.1,0,1,5]);S('metro','Dans le métro',[.006,.02,.006,.04],[15,0,0,2]);
  f='Coups';const H=(k,n,m,d,C)=>add('c_'+k,n,101,[m,d,0,0],null,C,{lp:Math.max(1.1,d+.5)});
  H('flash','Flash blanc',0,.4);H('flashr','Flash rouge',0,.45,R);H('flasho','Flash doré',0,.5,OR);H('flashn','Retour du noir',0,.5,[0,0,0]);H('neg','Coup de négatif',1,.4);H('strobe','Stroboscope',2,.55);H('brule','Image brûlée',3,.7,[1,.75,.45]);H('zoomc','Zoom aux couleurs éclatées',4,.5);H('bords','Contours éclair',5,.4);H('bordsr','Contours rouges',5,.45,R);H('seuil','Noir et blanc brut',6,.45);H('seuilr','Rouge et noir brut',6,.45,R);H('coupe','Coupures de courant',7,.7);H('file','Zoom filé',8,.45);H('negr','Négatif rouge',9,.4,R);H('rafale','Rafale de couleurs',10,.6);H('dechire','Image déchirée',11,.45);H('photo','Clic photo',12,.9);H('lames','Lames noires',13,.5);H('pixels','Éclat de pixels',14,.5);H('saut','Saut de pellicule',15,.5);H('trait','Trait de lumière',16,.5,OR);H('onde','Onde de choc',17,.6);
  f='Personne';const W=(k,n,m,C,o)=>add('p_'+k,n,103,[m,0,0,0],null,C,{who:1,...o});
  W('contour','Contour blanc',0);W('contouro','Contour doré',0,LA);W('contourr','Contour rouge',0,R);W('sticker','Autocollant',2);W('neon','Contour néon',1,AZ);W('neonr','Contour néon rose',1,[1,.15,.6]);W('feu','Contour en feu',16,[1,.5,.1]);W('elec','Contour électrique',17,[.5,.75,1]);W('gribou','Contour gribouillé',12);
  W('echo','Échos',3);W('clones','Trois fois la personne',4);W('fant','Fantômes colorés',5);W('trainee','Traînée',18);W('pop','La personne bondit',6);W('nerf','La personne tremble',7);W('glitch','Glitch sur la personne',11);W('cligno','La personne clignote',15);
  W('nb','Personne en noir et blanc',8);W('noire','Silhouette noire',9);W('coul','Silhouette de couleurs',10);W('or','Statue d\'or',20,LA);W('holo','Hologramme',19,[.25,.85,1]);W('bd','Personne en BD',13);W('entre','La personne entre par le bas',14,LA,{Q:[0,1,0,0],lp:2});W('entreg','La personne entre par la gauche',14,R,{Q:[-1,0,0,0],lp:2});W('entrep','La personne surgit',14,[.97,.97,.95],{Q:[0,0,1,0],lp:2});
  f='Fond';const B=(k,n,m,C)=>add('f_'+k,n,104,[m,0,0,0],null,C,{who:1});
  B('noir','Fond noir',0,[.02,.02,.025]);B('blanc','Fond blanc',0,[.96,.96,.95]);B('or','Fond doré',0,LA);B('rouge','Fond rouge au rythme',1,R);B('bleu','Fond bleu au rythme',1,AZ);B('flou','Fond flou',2);B('fuite','Fond qui fonce',3);B('nb','Fond en noir et blanc',4);B('sombre','Fond sombre',17);B('neg','Fond en négatif',5);B('tourne','Fond qui tourne',6);B('vitesse','Lignes de vitesse',7);B('soleil','Rayons qui tournent',8,OR);B('points','Points de BD',9,[1,.82,.1]);B('damier','Damier qui défile',10,[.95,.95,.93]);B('hypno','Hypnose',11,[.95,.2,.3]);B('mur','Mur d\'images',12);B('etoiles','Nuit étoilée',13);B('retro','Grille années 80',14,[1,.2,.75]);B('flammes','Flammes',15);B('neige','Neige télé',16);B('glitch','Fond en glitch',18);B('bascule','Deux couleurs en rythme',19,[1,.82,.1]);B('orage','Orage',20,[.5,.65,1]);B('ivoire','Orange, blanc, vert',21);
  f='Effets';const X=(k,n,m,C)=>add('e_'+k,n,102,[m,0,0,0],null,C);
  X('billets','Pluie de billets',14);X('braises','Braises',13,[1,.45,.1]);X('paillettes','Paillettes d\'or',15,OR);X('confettis','Confettis',23);X('neige','Neige',12);X('pluie','Pluie',29);X('fumee','Fumée au sol',25);X('projos','Projecteurs',24);X('fuites','Fuites de lumière',21);X('vitesse','Lignes de vitesse',22);
  X('rec','Écran de caméra',10);X('film','Pellicule 16 mm',8);X('crt','Vieille télé',5);X('led','Mur de LED',19);X('cine','Bandes de cinéma',11);X('reve','Rêve',9);X('nuit','Vision de nuit',0);X('therm','Caméra thermique',1);X('bd','Bande dessinée',2);X('crayon','Dessin au crayon',3);X('pixel','Jeu vidéo',4);X('neg','Négatif',6);X('rougeseul','Seul le rouge reste',27);X('bichro','Deux tons bleu et or',7,[.05,.1,.35]);X('bichror','Deux tons rouge et noir',7,[.25,0,.02]);X('neon','Contours néon',28);
  X('quatre','Quatre écrans',16);X('trois','Trois bandes',17);X('croix','Miroir en croix',18);X('fish','Objectif de skate',20);X('pouls','Bords qui battent',26);
})();

/* ---------- Outils des programmes ---------- */
const CL_HEAD=FS_TR.slice(0,FS_TR.indexOf('void main')).replace('uniform int uK;','')+`uniform sampler2D uM;uniform float uL,uF,uW;uniform vec4 uP,uQ;
float M(vec2 p){return texture(uM,clamp(p,0.,1.)).r*ins(p);}
/* silhouette élargie de r (en hauteurs d'image) : sert aux contours */
float dil(vec2 p,float r){float m=M(p);for(int i=0;i<20;i++){float a=float(i)*.31416;vec2 d=vec2(cos(a)/uAR,sin(a))*r;m=max(m,max(M(p+d),M(p+d*.5)));}return m;}
float halo(vec2 p,float r){float s=0.;for(int i=0;i<28;i++){float f=float(i)+.5,a=f*2.39996,q=sqrt(f/28.);s+=M(p+vec2(cos(a)/uAR,sin(a))*q*r);}return s/28.;}
vec3 fl(vec2 u,float r){vec3 s=vec3(0);for(int i=0;i<24;i++){float f=float(i)+.5,a=f*2.39996,q=sqrt(f/24.)*r;s+=A(u+vec2(cos(a)/uAR,sin(a))*q);}return s/24.;}
float edg(vec2 u){vec2 e=vec2(.0022/uAR,.0022);float a=lum(A(u+e*vec2(-1.,-1.))),b=lum(A(u+e*vec2(1.,-1.))),c=lum(A(u+e*vec2(-1.,1.))),d=lum(A(u+e));return cl(length(vec2(a+c-b-d,a+b-c-d))*1.7);}
/* lumière moyenne de l'image : le seuil s'adapte aux plans sombres comme aux plans clairs */
float moy(){float s=0.;for(int i=0;i<5;i++)for(int j=0;j<5;j++)s+=lum(A(vec2(float(i)+.5,float(j)+.5)/5.));return s/25.;}
/* arrivée avec rebond, de 0 à 1 */
float bk(float a){a-=1.;return 1.+a*a*(2.7*a+1.7);}
/* milieu de la personne : les zooms partent d'elle, où qu'elle soit dans le cadre */
vec2 ctr(){vec3 s=vec3(0);for(int i=0;i<7;i++)for(int j=0;j<7;j++){vec2 p=vec2(float(i)+.5,float(j)+.5)/7.;float m=texture(uM,p).r;s+=vec3(p*m,m);}return s.z<.5?vec2(.5,.56):s.xy/s.z;}
vec3 bw(vec3 x,float k){return vec3(cl((lum(x)-.5)*k+.5));}
/* objets qui tombent : couleur et présence. k : 0 rond doux, 1 billet, 2 papier */
vec4 chute(vec2 q,float t,float n0,float v,int k,vec3 C){vec4 o4=vec4(0);for(int i=0;i<3;i++){float fi=float(i),n=n0*(1.+fi*.45);vec2 p=q*n;p.y-=t*v*(1.2-fi*.2)*n*.25;p.x+=sin(t*(.7+fi*.3)+p.y*.6)*.25+fi*.37;vec2 id=floor(p),f=fract(p)-.5,r=h2(id+fi*19.3);if(r.x<.42)continue;f-=(r-.5)*.34;
  float a=(r.y-.5)*6.+t*(r.x-.3)*2.6,w=cos(t*(1.6+r.y*2.)+r.x*9.);f=rot(f,a);vec4 x=vec4(0);if(k==0){float d=length(f);x=vec4(C,smoothstep(.16*r.y+.05,.0,d));}
  else if(k==1){f.y/=max(.18,abs(w));vec2 d=abs(f)-vec2(.34,.155);float in1=1.-smoothstep(-.012,.012,max(d.x,d.y));float bd=step(-.03,max(d.x,d.y)),ov=1.-smoothstep(.07,.085,length(f*vec2(.8,1.))),ln=step(.5,fract(f.x*26.))*.06;vec3 g=mix(vec3(.42,.62,.44),vec3(.75,.87,.72),ov);g=mix(g,vec3(.82,.92,.8),bd)-ln*(1.-ov);x=vec4(g*(.62+.42*abs(w)),in1);}
  else{f.y/=max(.15,abs(w));vec2 d=abs(f)-vec2(.09,.055);x=vec4(hs(r.x*7.)*(.55+.5*abs(w)),1.-smoothstep(-.01,.01,max(d.x,d.y)));}
  o4=mix(o4,vec4(x.rgb,1.),x.a*(1.-fi*.18));}return o4;}
vec3 flamme(vec2 u,float t,out float k){float y=1.-u.y,n=fb(vec2(u.x*uAR*3.2,u.y*2.6+t*1.9)),n2=fb(vec2(u.x*uAR*7.,u.y*5.+t*3.1));k=cl((n*.75+n2*.45)*1.75-y*1.25-.12);return vec3(1.,.28,.04)*k*1.9+vec3(.9,.75,.25)*pow(k,2.4)*1.6;}
`;
/* Programmes posés sur un plan. t : secondes depuis le début du plan ; F : force */
const CL_MV={
100:[`vec4 sk(float t){float e=exp(-t*uQ.y),s=sin(t*uQ.x),z=s;int m=int(uQ.w+.5);
  if(m==1||m==2){float i=floor(t*uQ.x),f=fract(t*uQ.x);f=f*f*(3.-2.*f);vec3 r=mix(vec3(h1(vec2(i,1.7)),h1(vec2(i,2.9)),h1(vec2(i,4.3))),vec3(h1(vec2(i+1.,1.7)),h1(vec2(i+1.,2.9)),h1(vec2(i+1.,4.3))),f)*2.-1.;if(m==2)e=1.;return vec4(uP.xyz*r,uP.w)*e;}
  if(m==3){float b=fract(t*1.9)/1.9;e=exp(-b*uQ.y);s=sin(b*uQ.x);z=s;}else if(m==4){float b=t<.24?t:t-.24;e=exp(-b*uQ.y);s=sin(b*uQ.x);z=s;}else if(m==5){e=1.;z=sin(t*uQ.x*.61+1.);return vec4(uP.x*s,uP.y*cos(t*uQ.x*.8),uP.z*z,uP.w);}
  return vec4(uP.x*s,uP.y*s,uP.z*z,uP.w)*e;}
vec2 sp(vec2 q,vec4 k){return un(rot(q,k.z*uF)/(1.+k.w*uF)+k.xy*uF);}`,
`o3=vec3(0);for(int i=0;i<8;i++){float a=max(0.,t-float(i)*.0045);o3+=uQ.z>0.?vec3(A(sp(q,sk(a))).r,A(sp(q,sk(max(0.,a-.016*uQ.z)))).g,A(sp(q,sk(max(0.,a-.032*uQ.z)))).b):A(sp(q,sk(a)));}o3/=8.;`],
101:['',`float d=uP.y,k=cl(1.-t/d);if(k>0.){
  if(m==0)o3=mix(a,uC,cl(pow(k,1.6)*F));else if(m==1)o3=mod(floor(t*15.),2.)<1.?mix(a,1.-a,cl(F)):a;
  else if(m==2){float s=mod(floor(t*17.),3.);o3=mix(a,s<1.?vec3(0):s<2.?a:vec3(1),cl(F*.95));}
  else if(m==3)o3=a*(1.+1.5*k*F)+(fl(u,.05)*2.2+.35)*uC*k*k*F;
  else if(m==4){o3=vec3(0);for(int i=0;i<12;i++){float s=float(i)/12.*k*F;o3+=vec3(A(.5+c*(1.-.34*s)).r,A(.5+c*(1.-.2*s)).g,A(.5+c*(1.-.06*s)).b);}o3/=12.;}
  else if(m==5)o3=mix(a,uC*edg(u)*1.8,cl(F)*step(.25,k)+(1.-step(.25,k))*cl(F)*k*4.);
  else if(m==6){float s=step(moy()*(1.+.14*sin(floor(t*14.)*2.)),lum(a));o3=mix(a,uC*s,cl(F));}
  else if(m==7)o3=a*mix(1.,step(.45,h1(vec2(floor(t*13.),3.)))*1.15,cl(F));
  else if(m==8){o3=vec3(0);for(int i=0;i<16;i++)o3+=A(.5+c*(1.-k*F*(.28+.02*float(i))));o3/=16.;}
  else if(m==9)o3=mix(a,uC*(1.-lum(a))*1.3,cl(F));
  else if(m==10)o3=mix(a,(lum(a)*1.5+.1)*hs(floor(t*13.)*.381),cl(F));
  else if(m==11){float r=h1(vec2(floor(u.y*9.),floor(t*20.))),r2=h1(vec2(floor(u.y*31.),floor(t*20.)+5.));float x=((r-.5)*.5*step(.35,r)+(r2-.5)*.1)*k*F;o3=vec3(A(u+vec2(x+.012*k,0.)).r,A(u+vec2(x,0.)).g,A(u+vec2(x-.012*k,0.)).b);}
  else if(m==12){float z=1.+.07*F*k;vec3 x=A(.5+c/z);o3=mix(mix(x,bw(x,1.7),cl(F)),a,ss(cl((t-d*.55)/(d*.45))));o3+=exp(-t*11.)*F;}
  else if(m==13){float y=abs(rot(q,-.35).y)*1.0,h=k<.72?(1.-k/.72)*.85:cl((k-.72)/.28)*.85;float s=smoothstep(h+.006,h-.006,mod(y+.0,.9));o3=a*mix(1.,s,cl(F));}
  else if(m==14){float n=mix(9.,140.,pow(1.-k,2.5));vec2 g=vec2(n*uAR,n);o3=mix(a,A((floor(u*g)+.5)/g),cl(F));}
  else if(m==15){float y=u.y+k*k*F*1.5*sin(t*26.)*.5;float y1=fract(y);o3=A(vec2(u.x+sin(t*60.)*.006*k,y1))*step(.03*k,y1)*(1.+.3*k);}
  else if(m==16){float s=(1.-k)*2.6-1.3,x=q.x+q.y*.45-s*uAR*.6;o3=a+uC*(exp(-x*x*90.)*1.6+exp(-x*x*9.)*.45)*F*sin(PI*k);}
  else if(m==17){float r=length(q),w=(1.-k)*1.4,x=exp(-pow((r-w)*11.,2.))*k;vec2 n=q/max(r,1e-3);n.x/=uAR;o3=A(u-n*x*.09*F)*(1.+x*.9);}}`],
102:['',`
  if(m==0){float g=pow(lum(a),.75)*1.5+(h1(u*911.+floor(t*24.))-.5)*.22;o3=vec3(.12,1.,.28)*g*(.9+.1*sin(u.y*900.))*smoothstep(.75,.35,length(q*vec2(.62,1.)));}
  else if(m==1){float l=pow(lum(a),.8);o3=l<.33?mix(vec3(.03,0.,.25),vec3(.55,0.,.65),l*3.):l<.66?mix(vec3(.55,0.,.65),vec3(1.,.35,.05),l*3.-1.):mix(vec3(1.,.35,.05),vec3(1.,1.,.75),l*3.-2.);}
  else if(m==2){vec3 x=floor(a*4.+.5)/4.;x=mix(vec3(lum(x)),x,1.5);vec2 g=rot(q,.6)*95.;float d=length(fract(g)-.5);x=mix(x,x*.55,step(d,.62*(1.-lum(a))-.08));o3=x*(1.-.95*smoothstep(.22,.42,edg(u)));}
  else if(m==3){float s=floor(t*8.);vec2 j=(h2(vec2(s,3.))-.5)*.003;float g=edg(u+j),l=lum(a),p=.94+.05*ns(u*vec2(uAR,1.)*420.),x1=step(.5,fract((q.x+q.y)*95.+ns(q*40.)*.6)),x2=step(.5,fract((q.x-q.y)*95.+ns(q*40.)*.6));o3=vec3(p,p*.985,p*.95)*(1.-.9*smoothstep(.07,.3,g))*(l<.42?mix(.72,1.,x1):1.)*(l<.2?mix(.66,1.,x2):1.);}
  else if(m==4){vec2 g=vec2(floor(108.*uAR),108.);vec3 x=A((floor(u*g)+.5)/g);x=mix(vec3(lum(x)),x,1.35);vec2 b=mod(floor(u*g),2.);o3=floor(x*6.+(b.x+b.y*2.)/4.)/6.;}
  else if(m==5){vec2 p=c*(1.+dot(c,c)*.22);float s=floor(t*30.);p.x+=(h1(vec2(floor(u.y*240.),s))-.5)*.0025;vec2 v=p+.5;vec3 x=vec3(A(v+vec2(.0022,0.)).r,A(v).g,A(v-vec2(.0022,0.)).b);x*=.74+.36*sin(v.y*700.);x*=.85+.25*vec3(step(fract(v.x*220.),.33),step(abs(fract(v.x*220.)-.5),.17),step(.67,fract(v.x*220.)));x*=1.+.12*exp(-pow((fract(v.y-t*.18)-.5)*8.,2.));o3=x*1.35*ins(v)*smoothstep(.72,.42,length(c));}
  else if(m==6)o3=1.-a;
  else if(m==7){float l=cl((lum(a)-.08)*1.25);o3=l<.5?mix(uC,uC*.4+vec3(1.,.72,.3)*.5*(uC.b>uC.r?1.:0.)+vec3(.85,.04,.05)*(uC.b>uC.r?0.:1.),l*2.):mix(uC*.4+vec3(1.,.72,.3)*.5*(uC.b>uC.r?1.:0.)+vec3(.85,.04,.05)*(uC.b>uC.r?0.:1.),uC.b>uC.r?vec3(1.,.9,.68):vec3(1.,.9,.87),l*2.-1.);}
  else if(m==8){float s=floor(t*18.);vec2 j=(h2(vec2(s,7.))-.5)*.004;vec3 x=A(.5+c*.985+j);x=mix(x,vec3(lum(x)),.22);x=pow(x,vec3(.92,.98,1.1))*vec3(1.05,1.,.88)+vec3(.035,.02,.01);x+=(h1(u*vec2(733.,517.)+s)-.5)*.16;vec2 dp=h2(vec2(s,11.));x*=1.-.85*smoothstep(.007,.004,length((u-dp)*vec2(uAR,1.)))*step(.45,h1(vec2(s,13.)));x+=.35*smoothstep(.0011,0.,abs(u.x-h1(vec2(floor(t*3.),5.))))*step(.5,ns(vec2(u.y*9.,s)));x*=.94+.08*h1(vec2(s,17.));o3=x*smoothstep(.95,.35,length(c));}
  else if(m==9){vec3 b2=fl(u,.045);o3=1.-(1.-a*.85)*(1.-b2*b2*1.1);o3=mix(o3,b2,.18)+vec3(.03,.015,.03);}
  else if(m==10){vec2 v=abs(q)-vec2(uAR*.5-.06,.44);float l=max(v.x,v.y),co=step(abs(l),.0022)*step(0.,max(min(abs(q.x)-uAR*.5+.16,1.),min(abs(q.y)-.34,1.)))*step(0.,(abs(l-v.x)<1e-5?abs(q.y)-.34:abs(q.x)-uAR*.5+.16));float cr=step(max(abs(q.x)*.1,abs(q.y)),.0016)*step(abs(q.x),.022)+step(max(abs(q.y)*.1,abs(q.x)),.0016)*step(abs(q.y),.022);o3=a*(.96+.04*sin(u.y*800.));o3=mix(o3,vec3(1),cl(co+cr)*.85);vec2 rp=q-vec2(-uAR*.5+.11,-.39);o3=mix(o3,vec3(1.,.08,.08),smoothstep(.0135,.0115,length(rp))*step(.5,fract(t)));vec2 bt=q-vec2(uAR*.5-.13,-.39),bb=abs(bt)-vec2(.03,.013);float ob=max(bb.x,bb.y);o3=mix(o3,vec3(1),step(abs(ob),.0016)+step(max(abs(bt.x+.008)-.017,abs(bt.y)-.008),0.)+step(max(abs(bt.x-.034)-.003,abs(bt.y)-.006),0.));}
  else if(m==11){float h=.5*min(1.,uAR/2.39),k=mix(.5,h,ss(t/.8));if(uAR<1.3)k=mix(.5,.36,ss(t/.8));o3=a*step(abs(c.y),k);}
  else if(m==12){vec4 x=chute(q,t,7.,1.5,0,vec3(1)),y=chute(q+3.1,t*.8,15.,1.3,0,vec3(1));o3=mix(a,vec3(1),cl(max(x.a*.85,y.a*.7)*F));}
  else if(m==13){vec2 p=q;p.y=-p.y;vec4 x=chute(p+vec2(sin(t+q.y*6.)*.02,0.),t,11.,1.7,0,vec3(1)),y=chute(p+5.,t*1.3,20.,1.6,0,vec3(1));float n=.6+.4*sin(t*9.+q.x*40.);o3=a*.92+uC*(pow(x.a,2.)*1.5*x.r+y.a*y.a*y.r*1.2)*n*F+uC*.16*pow(u.y,3.);}
  else if(m==14){vec4 x=chute(q,t+2.,3.1,2.,1,vec3(1));o3=mix(a,x.rgb,x.a*cl(F*1.2));}
  else if(m==15){float g=0.;for(int i=0;i<3;i++){float n=13.+float(i)*9.;vec2 p=q*n+float(i)*7.3;p.y-=t*.5;vec2 id=floor(p),f=fract(p)-.5,r=h2(id+float(i)*5.);f-=(r-.5)*.7;float tw=pow(.5+.5*sin(t*(3.+r.x*5.)+r.y*40.),6.);g+=tw*(smoothstep(.13,0.,length(f))+.35*smoothstep(.02,0.,min(abs(f.x),abs(f.y)))*smoothstep(.35,0.,length(f)))*step(.45,r.x);}o3=a+uC*g*F*1.3;}
  else if(m==16){vec2 g=fract(u*2.),id=floor(u*2.);vec2 e=min(g,1.-g)*vec2(uAR,1.);vec3 x=A(g);float w=id.x+id.y*2.;x=w<.5?x:w<1.5?bw(x,1.4):w<2.5?x*vec3(1.3,.75,.6):1.-x;o3=x*step(.006,min(e.x,e.y));}
  else if(m==17){float i=floor(u.y*3.);vec2 p=vec2(u.x,fract(u.y*3.)/3.+.3333);float s=(i-1.)*.05*sin(t*1.7+i)*F;p=vec2(.5+(u.x-.5)*(1.+.25*abs(i-1.))+s,.5+(fract(u.y*3.)-.5)/3.);vec3 x=A(p);o3=(abs(i-1.)<.5?x:bw(x,1.25))*step(.012,min(fract(u.y*3.),1.-fract(u.y*3.)));}
  else if(m==18){vec2 p=abs(c);p=p+.5-vec2(.5)*(.25+.12*sin(t*.9))*F*2.;o3=A(p);}
  else if(m==19){float n=86.;vec2 g=vec2(n*uAR,n),f=fract(u*g)-.5;vec3 x=fl((floor(u*g)+.5)/g,.004);o3=x*1.75*smoothstep(.48,.24,length(f))+x*.1;}
  else if(m==20){float r=length(q*vec2(.9,1.)),k=.62*F;vec2 p=q*(1.+k*r*r*1.5)*.72;vec2 v=un(p);o3=vec3(A(v+c*.006*r).r,A(v).g,A(v-c*.006*r).b)*ins(v*.96+.02)*smoothstep(.86,.72,r*.9);}
  else if(m==21){float x1=exp(-pow((u.x-.5-.6*sin(t*.5))*2.6,2.)),x2=exp(-pow((u.x-.5-.7*cos(t*.37+1.))*3.4,2.));o3=1.-(1.-a)*(1.-(vec3(1.,.42,.12)*x1*(.5+.5*fb(q*1.6+t*.25))+vec3(1.,.15,.35)*x2*fb(q*2.+7.-t*.2))*.85*F);}
  else if(m==22||m==26){float an=atan(q.y,q.x),r=length(c*1.42);if(m==22){float s=floor(t*16.),n=h1(vec2(floor(an*32.),s)),l=smoothstep(.42+.35*n,.95,r)*step(.42,n);o3=mix(a,vec3(1),l*cl(F));}else o3=a*(1.-cl(F)*(.35+.65*bp)*smoothstep(.45,1.05,r));}
  else if(m==23){vec4 x=chute(q,t+3.,6.,2.2,2,vec3(1)),y=chute(q+2.7,t+1.,10.,1.9,2,vec3(1));o3=mix(mix(a,y.rgb,y.a),x.rgb,x.a);}
  else if(m==24){o3=a*.8;for(int i=0;i<4;i++){float fi=float(i);vec2 s=vec2((fi-1.5)*.32*uAR,-.62);float an=sin(t*(1.1+fi*.23)+fi*1.9)*.6;vec2 d=rot(q-s,an);float w=.03+d.y*.13,l=smoothstep(w,w*.25,abs(d.x))*step(0.,d.y)*exp(-d.y*1.1);o3+=mix(hs(.08+fi*.24+t*.05),vec3(1),.45)*l*.6*F;}}
  else if(m==25){float n=fb(q*vec2(2.2,3.6)+vec2(t*.22,t*.05)),n2=fb(q*vec2(3.5,6.)-vec2(t*.3,0.)+9.);float k=smoothstep(.35,1.05,u.y+(n-.5)*.7)*(.55+.65*n2);o3=mix(a,vec3(.86,.88,.92),cl(k*F*.95));}
  else if(m==27){float s=max(a.r-max(a.g,a.b)*1.15,0.)*4.5;vec3 g=bw(a,1.25);o3=mix(g,vec3(a.r*1.15,a.g*.5,a.b*.5),cl(s));}
  else if(m==28)o3=a*.18+hs(u.x*.5+u.y*.3+t*.15)*pow(edg(u),.8)*2.2*F;
  else if(m==29){float k=0.;for(int i=0;i<3;i++){float n=26.+float(i)*17.;vec2 p=vec2((q.x+q.y*.12)*n,q.y*1.6-t*(2.6+float(i)*.5));float id=floor(p.x);p.y+=h1(vec2(id,float(i)))*9.;float s=h1(vec2(id,floor(p.y)));k+=step(.55,s)*smoothstep(.12,0.,abs(fract(p.x)-.5))*smoothstep(0.,.5,fract(p.y))*smoothstep(.75,.5,fract(p.y))*.4;}o3=a*vec3(.78,.84,.92)+vec3(.8,.9,1.)*k*F;}`],
103:['',`float mm=M(u),w=.0105*F;vec2 cc=m==3||m==4||m==6||m==7||m==14?ctr():vec2(.5);o3=a;
  if(m==0)o3=mix(mix(a,uC,dil(u,w)),a,mm);
  else if(m==1){float g=.75+.25*sin(t*7.)*step(.1,fract(t*.7));o3=a*.72;o3+=uC*halo(u,.085*F)*1.5*g;o3=mix(o3,mix(uC,vec3(1),.55),dil(u,w*.55)*g);o3=mix(o3,a,mm);}
  else if(m==2){o3=a*(1.-.55*halo(u-vec2(.012,.022),.035));o3=mix(o3,vec3(.985),dil(u,w*1.9));o3=mix(o3,a,mm);}
  else if(m==3){for(int i=5;i>0;i--){float z=1.+float(i)*.085*F*(1.+.25*sin(t*3.));vec2 p=cc+(u-cc)/z;o3=mix(o3,A(p)*hs(float(i)*.17+t*.2)*1.25,M(p)*(.95-float(i)*.13));}o3=mix(o3,a,mm);}
  else if(m==4){float s=ss(t/.45)*.27*F;for(int i=0;i<2;i++){float x=i==0?-s:s;vec2 p=u-vec2(x,0.);p=cc+(p-cc)/.93;o3=mix(o3,A(p)*.82,M(p));}o3=mix(o3,a,mm);}
  else if(m==5){vec2 d=vec2(.035+.02*sin(t*5.),.01*cos(t*4.))*F;float r=M(u-d),g=M(u+d);o3=a;o3=mix(o3,vec3(1.,.08,.2)*(.35+lum(A(u-d))),r*.85);o3=mix(o3,vec3(.05,.85,1.)*(.35+lum(A(u+d))),g*.85);o3=mix(o3,a,mm);}
  else if(m==6){float z=1.+.26*F*bp;vec2 p=cc+vec2(0.,.3)+(u-cc-vec2(0.,.3))/z;o3=a*(1.-.35*bp);o3*=1.-.5*bp*halo(p-vec2(.01,.02),.03);o3=mix(o3,A(p),M(p));}
  else if(m==7){float s=floor(t*22.);vec2 d=(h2(vec2(s,5.))-.5)*.05*F;vec2 p=cc+(u-cc)/(1.+.05*F)+d;o3=mix(a,A(p),M(p));}
  else if(m==8)o3=mix(a,bw(a,1.35),mm);
  else if(m==9)o3=mix(a,vec3(.01),mm);
  else if(m==10){vec3 k=hs(floor(t*3.8)*.29);o3=mix(a,k*(.72+.28*step(.5,lum(a))),mm);}
  else if(m==11){float s=floor(t*14.),g=step(.35,h1(vec2(floor(t*3.),8.))),r=h1(vec2(floor(u.y*22.),s)),x=(r-.5)*.16*step(.45,r)*g*F;vec2 e=vec2(.014*g*F,0.);vec2 p=u+vec2(x,0.);float k=max(M(p),max(M(p+e),M(p-e)));o3=mix(a,vec3(A(p+e).r,A(p).g,A(p-e).b),k);}
  else if(m==12){float s=floor(t*9.);vec2 j=vec2(ns(u*vec2(9.,9.)+s*3.1),ns(u*9.+s*5.7+40.))-.5,j2=vec2(ns(u*7.+s*2.3+9.),ns(u*7.+s*4.1+70.))-.5;float l1=dil(u+j*.03,w*1.1)-dil(u+j*.03,w*.45),l2=dil(u+j2*.045,w*2.1)-dil(u+j2*.045,w*1.5);o3=mix(a,uC,cl(l1+l2)*(1.-mm));}
  else if(m==13){vec3 x=floor(a*3.+.5)/3.;x=mix(vec3(lum(x)),x,1.7);vec2 g=rot(q,.6)*85.;x=mix(x,x*.45,step(length(fract(g)-.5),.6*(1.-lum(a))-.1));x*=1.-smoothstep(.2,.4,edg(u));o3=mix(mix(bw(a,1.1)*.55+.3,vec3(1),dil(u,w)),x,mm);}
  else if(m==14){float e1=cl(t/.5),bo=bk(e1),r=ss(cl((t-.75)/.55));vec2 p=uQ.z>.5?cc+(u-cc)/max(bo,.01):u-uQ.xy*(1.-bo)*1.25;vec3 b2=uC*(.9+.1*fb(q*3.));float op=smoothstep(r*1.35-.02,r*1.35+.02,length(q)+.02);o3=mix(a,b2,r<=0.?1.:op);float d=dil(p,w*(1.-r));o3*=1.-.35*halo(p-vec2(.012,.02),.03)*(1.-r);o3=mix(o3,vec3(1),d*(1.-r));o3=mix(o3,A(p),M(p));}
  else if(m==15){float s=mod(floor(t*9.),3.);o3=mix(a,s<1.?vec3(1):s<2.?vec3(0):a,mm*cl(F));}
  else if(m==16){float k=0.;for(int i=0;i<14;i++){float fi=float(i)/14.;vec2 p=u+vec2((ns(vec2(u.x*uAR*9.+fi*3.,u.y*8.+t*5.))-.5)*.09*fi,fi*.19*F);k=max(k,M(p)*(1.-fi)*(.45+.9*ns(vec2(u.x*uAR*12.,u.y*10.+t*7.))));}k=max(k,dil(u,w*.7));o3=a*.7+uC*k*1.5+vec3(1.,.9,.5)*pow(cl(k),4.);o3=mix(o3,a*vec3(1.08,.98,.88),mm);}
  else if(m==17){float s=floor(t*20.);vec2 j=(vec2(fb(u*14.+s*1.7),fb(u*14.+s*2.9+50.))-.5)*.085*F;float l=dil(u+j,w*.5)-M(u+j);vec2 j2=(vec2(fb(u*22.+s*3.7),fb(u*22.+s*4.9+50.))-.5)*.12*F;float l2=dil(u+j2,w*.3)-M(u+j2);o3=a*.75+uC*halo(u,.06)*.7;o3=mix(o3,vec3(.9,.96,1.),cl(l+l2*.8)*step(.2,h1(vec2(s,3.))));o3=mix(o3,a,mm);}
  else if(m==18){float k=0.;vec3 s=vec3(0);for(int i=1;i<20;i++){float fi=float(i)/20.;vec2 p=u-vec2(fi*.34*F*(1.+.25*sin(t*2.)),0.);float g=M(p)*(1.-fi);s+=A(p)*g;k+=g;}o3=mix(a,s/max(k,1e-3)*1.1,cl(k*.34));o3=mix(o3,a,mm);}
  else if(m==19){float s=floor(t*20.);vec2 p=u+vec2((h1(vec2(floor(u.y*60.),s))-.5)*.012*F,0.);float l=pow(lum(A(p)),.8);vec3 x=uC*(l*1.35+.12)*(.72+.38*sin(u.y*620.-t*16.))*(.88+.12*h1(vec2(s,2.)));o3=a*.6+uC*halo(u,.06)*.35;o3=mix(o3,x+a*.12,M(p)*.95);}
  else if(m==20){float l=lum(a);vec3 x=gd(cl(l*1.05+.1+.25*pow(.5+.5*sin((u.x*uAR+u.y)*9.-t*2.6),14.)))+pow(cl(l),5.)*.6;o3=mix(a*.85,x,mm);}`],
104:['',`float mm=M(u),r=length(q),an=atan(q.y,q.x);vec3 g=a;
  if(m==0)g=uC*(1.-.25*r);else if(m==1)g=uC*(.28+.95*bp)*(1.15-.55*r);
  else if(m==2)g=fl(u,.075*F);else if(m==3){g=vec3(0);for(int i=0;i<20;i++)g+=A(.5+c*(1.-.032*float(i)*F));g/=20.;}
  else if(m==4)g=bw(a,1.15);else if(m==5)g=1.-a;
  else if(m==6)g=fl(un(rot(q,t*1.1)*.72),.012)*.92;
  else if(m==7){float s=floor(t*18.),n=h1(vec2(floor(an*42.),s));g=mix(a*.35,vec3(1),step(.62,n)*smoothstep(.18,.75,r));}
  else if(m==8)g=mix(uC,uC*.35+vec3(.12,0.,.0),smoothstep(-.06,.06,sin(an*12.+t*1.6)))*(1.1-.4*r);
  else if(m==9){vec2 p=rot(q,.5)*17.+vec2(t*.9,0.);float d=length(fract(p)-.5);g=mix(uC,vec3(.93,.12,.16),smoothstep(.02,-.02,d-.12-.34*u.y));}
  else if(m==10){vec2 p=floor((q+vec2(t*.22,t*.22))*7.);g=mod(p.x+p.y,2.)<1.?uC:vec3(.05);}
  else if(m==11)g=mix(vec3(.05),uC,smoothstep(-.25,.25,sin(log(r+.02)*17.-t*7.+an*2.)));
  else if(m==12){vec2 p=u*3.+vec2(t*.5,0.);p.x+=step(1.,mod(p.y,2.))*.5;vec2 f=fract(p);g=A(f)*step(.02,min(min(f.x,1.-f.x)*uAR,min(f.y,1.-f.y)))*.75;}
  else if(m==13){g=mix(vec3(.02,.02,.08),vec3(.1,.04,.2),u.y);for(int i=0;i<3;i++){float n=16.+float(i)*15.;vec2 p=q*n+vec2(t*(.2+float(i)*.15),0.),id=floor(p),s=h2(id+float(i)*3.);float d=length(fract(p)-.5-(s-.5)*.7);g+=step(.6,s.x)*smoothstep(.1,0.,d)*(.5+.5*sin(t*4.+s.y*40.));}}
  else if(m==14){float hy=.05;if(c.y<hy){float s=length(q-vec2(0.,-.1));g=mix(vec3(.08,.01,.2),vec3(.5,.06,.4),(c.y+.5)/(.5+hy));float st=step(.5+(c.y+.25)*1.2,fract((c.y)*26.+.5));g=mix(g,mix(vec3(1.,.85,.2),vec3(1.,.15,.5),cl((c.y+.38)*1.9)),smoothstep(.285,.28,s)*(c.y<-.12?1.:1.-st));}else{float z=.16/(c.y-hy+.001);float x=q.x*z*2.6;float l=max(smoothstep(.07,0.,abs(fract(x)-.5)),smoothstep(.1,0.,abs(fract(z*1.5+t*1.3)-.5)));g=vec3(.05,0.,.13)+uC*l*cl(1.35-z*.11);}}
  else if(m==15){float k;g=flamme(u,t,k)+vec3(.05,.01,0.);}
  else if(m==16)g=vec3(h1(floor(u*vec2(uAR,1.)*260.)+floor(t*24.)*.37))*(.75+.25*sin(u.y*30.-t*12.));
  else if(m==17)g=a*mix(1.,.16,cl(F));
  else if(m==18){float s=floor(t*13.),h=h1(vec2(floor(u.y*16.),s)),x=(h-.5)*.4*step(.4,h)*F;g=vec3(A(u+vec2(x+.02,0.)).r,A(u+vec2(x,0.)).g,A(u+vec2(x-.02,0.)).b);}
  else if(m==19)g=mod(floor(t*3.8),2.)<1.?uC:vec3(.95,.12,.3);
  else if(m==20){float n=fb(q*2.2+vec2(t*.12,0.)),f2=pow(max(0.,1.-fract(t*.55)*6.),1.5)*step(.3,h1(vec2(floor(t*.55),2.)))*(.6+.4*sin(t*70.));g=mix(vec3(.03,.04,.08),vec3(.26,.3,.4),n*n*1.3)+uC*f2*n*1.9;float s=floor(t*.55);float bx=(h1(vec2(s,9.))-.5)*uAR*.8+(fb(vec2(u.y*6.,s*3.))-.5)*.5+(fb(vec2(u.y*25.,s*5.))-.5)*.1;g+=f2*vec3(.9,.95,1.)*(smoothstep(.006,0.,abs(q.x-bx))+.25*smoothstep(.07,0.,abs(q.x-bx)));}
  else if(m==21){float x=fract(u.x*1.5+u.y*.35-t*.16)*3.;g=(x<1.?vec3(.97,.5,0.):x<2.?vec3(.97):vec3(0.,.6,.36))*(1.05-.25*r);}
  o3=mix(g,a,mm);`]};

/* ---------- Transitions « clip » et « personne » ---------- */
(()=>{let f;const add=(k,n,K,d,p)=>{TRX[k]={k,n,f,K,d,D:[1,0],S:0,N:0,C:[1,1,1],...p};},R=[.95,.1,.12],LA=[.85,.64,.25],G={gel:1};
  f='Clip';add('k_arret','Arrêt sur image et flash',202,.7,{S:0,...G});add('k_arretn','Arrêt en noir et blanc',202,.9,{S:1,...G});add('k_arretr','Arrêt en rouge et noir',202,.8,{S:2,C:R,...G});add('k_arretg','Arrêt en négatif',202,.7,{S:3,...G});add('k_arretp','Arrêt en photo encadrée',202,1.1,{S:4,...G});
  add('k_imp','Coupe qui cogne',213,.6,{S:0});add('k_impc','Coupe qui cogne de côté',213,.6,{S:1});add('k_impv','Coupe qui cogne en hauteur',213,.6,{S:2});add('k_impr','Coupe qui cogne en rotation',213,.6,{S:3});add('k_double','Double coup de zoom',212,.7);add('k_crochg','Crochet du gauche',211,.55,{S:1});add('k_crochd','Crochet du droit',211,.55,{S:-1});
  add('k_barillet','Barillet',203,.8,{S:1});add('k_barilleti','Barillet inverse',203,.8,{S:-1});add('k_cartes','Cartes mélangées',204,.9);add('k_aspi','Aspirateur',206,.8);add('k_ko','K.-O.',207,1.3);add('k_basse','Enceinte qui explose',208,.8);add('k_tele','Téléportation',209,.8,{C:[.55,.85,1]});
  add('k_rembo','Retour rapide',215,.9);add('k_rafale','Va-et-vient en rafale',216,.8);add('k_eclair','Déchiré par l\'éclair',218,.7);add('k_volet','Volet éclair',214,.45,{D:[1,0]});add('k_voletd','Volet éclair en diagonale',214,.5,{D:[.8,.6]});add('k_voleto','Volet éclair doré',214,.5,{D:[-1,0],C:[1,.7,.2]});add('k_billets','Pluie de billets',219,1.3);add('k_flammes','Mur de flammes',220,1.1);
  f='Personne';const IN=(k,n,S,o)=>add('pe_'+k,n,200,1.1,{S,who:'B',...o}),OUT=(k,n,S,o)=>add('ps_'+k,n,201,1.2,{S,who:'A',gel:1,...o});
  IN('pop','Elle surgit',1,{N:1});IN('g','Elle entre par la gauche',0,{D:[-1,0]});IN('d','Elle entre par la droite',0,{D:[1,0]});IN('b','Elle monte du bas',0,{D:[0,1],N:1});IN('tombe','Elle tombe du haut',4,{N:2});IN('geant','Elle arrive en géant',2,{N:2});IN('tourne','Elle arrive en tournant',3,{N:1});IN('clones','Ses doubles se rejoignent',5);IN('silh','Silhouette dorée, puis elle',6,{C:LA,N:1});IN('silhr','Silhouette rouge, puis elle',6,{C:R,N:2});IN('trace','Contour dessiné, puis elle',7,{N:0});IN('cligno','Elle apparaît en clignotant',8,{N:2});IN('bandes','Elle se recolle en bandes',9,{N:1});
  OUT('g','Elle sort par la gauche',0,{D:[-1,0]});OUT('d','Elle sort par la droite',0,{D:[1,0]});OUT('h','Elle s\'envole',0,{D:[0,-1]});OUT('trav','On la traverse',1);OUT('petit','Elle rétrécit',2);OUT('tourne','Elle part en tournant',3);OUT('chute','Elle tombe',4);OUT('clones','Elle se dédouble',5);OUT('bandes','Elle se découpe en bandes',6);OUT('poudre','Elle part en poussière',7);OUT('fenetre','Sa silhouette devient la suite',8);OUT('cligno','Elle disparaît en clignotant',9);
  TRF.splice(1,0,'Clip','Personne');})();
const CL_TR={
200:['float bnc(float x){float n=7.5625,d=2.75;if(x<1./d)return n*x*x;if(x<2./d){x-=1.5/d;return n*x*x+.75;}if(x<2.5/d){x-=2.25/d;return n*x*x+.9375;}x-=2.625/d;return n*x*x+.984375;}',
`if(uW<.5){o3=mix(step(.5,t)<.5?A(u):B(u),vec3(1),pow(t2,6.));}else{float a=cl(t/.52),r=cl((t-.55)/.45),k=1.-pow(1.-a,3.),bo=bk(a),w=.011*(1.-r)*(1.-r);int s=int(uS+.5);vec2 cc=ctr(),p=u;float vis=1.;
  if(s==0)p=u-uD*(1.-bo)*1.25;else if(s==1)p=cc+(u-cc)/max(bo,.004);else if(s==2){p=cc+(u-cc)/mix(5.,1.,k);vis=cl(a*3.);}else if(s==3){vec2 z=rot((u-cc)*vec2(uAR,1.),(1.-k)*6.2832)/max(bo,.004);p=cc+vec2(z.x/uAR,z.y);}else if(s==4)p=u+vec2(0.,(1.-bnc(a))*1.25);else if(s==8)vis=step(h1(vec2(floor(a*12.),2.)),a*1.05);else if(s==9){float id=floor(u.y*11.);p=u-vec2((mod(id,2.)*2.-1.)*(1.-io(cl(a*1.35-h1(vec2(id,4.))*.35)))*1.3,0.);}
  float sil=s==6?1.-ss(cl((t-.34)/.2)):0.;if(s==6)p=cc+(u-cc)/max(bk(cl(a*1.8)),.004);
  vec3 g=mix(A(u),A(u)*.5,k);if(uN<.5)g=mix(g,B(u),ss(r));else if(uN<1.5){float R=io(r)*(length(vec2(uAR,1.))*.5+.1);g=mix(g,B(u),smoothstep(R+.004,R-.004,length(q)+.004)*step(1e-4,r));g+=vec3(1)*exp(-pow((length(q)-R)*60.,2.))*.7*step(1e-4,r)*(1.-r);}else g=r>0.?mix(B(u),vec3(1),pow(1.-r,3.)):g;
  if(s==5){for(int i=-2;i<3;i++){if(i==0)continue;float fi=float(i);vec2 v=u-vec2(fi*.3*(1.-k),0.);g=mix(g,B(v)*mix(vec3(1),hs(fi*.21+.5),.65),M(v)*cl(a*4.)*(1.-r)*.85*(1.-k*.999));}vis=cl(a*2.5);}
  if(s==7){float an=atan(u.y-cc.y,(u.x-cc.x)*uAR)/6.2832+.5,l=step(an,cl(a*1.5)*1.01);float d=dil(u,.011)*(1.-M(u));g=mix(g,uC,d*l*(1.-ss(r)));vis=ss(cl((a-.62)/.38));w=0.;}
  g*=1.-.4*halo(p-vec2(.012,.02),.03)*vis*(1.-r);if(w>0.)g=mix(g,vec3(1),dil(p,w)*vis*(1.-r*r));vec3 x=mix(B(p),uC,sil);o3=mix(g,x,M(p)*vis);o3+=s==2||s==4?vec3(.5)*exp(-pow((t-(s==2?.5:.2))*26.,2.)):vec3(0);}`],
201:['',`if(uW<.5){o3=mix(step(.5,t)<.5?A(u):B(u),vec3(1),pow(t2,6.));}else{float a=cl(t/.16),b2=ss(cl((t-.26)/.2)),d=cl((t-.42)/.58),w=.011*a*(1.-step(.999,d));int s=int(uS+.5);vec2 cc=ctr(),p=u;float vis=1.;vec3 A0=A(u);
  if(s==0)p=u-uD*(d*d*d*1.5-.06*sin(PI*cl(d*2.5)));else if(s==1){p=cc+(u-cc)/(1.+pow(d,3.)*9.);vis=1.-smoothstep(.72,1.,d);}else if(s==2)p=cc+(u-cc)/max(1.-io(d),.003);else if(s==3){vec2 z=rot((u-cc)*vec2(uAR,1.),-d*d*9.)/max(1.-d*d,.003);p=cc+vec2(z.x/uAR,z.y);}
  else if(s==4){vec2 z=rot((u-cc-vec2(0.,d*d*1.9-.3*d))*vec2(uAR,1.),-d*.9);p=cc+vec2(z.x/uAR,z.y);}else if(s==6){float id=floor(u.y*11.);p=u-vec2((mod(id,2.)*2.-1.)*pow(d,2.2)*1.5,0.);}else if(s==9)vis=1.-step(h1(vec2(floor(d*12.),2.)),d*1.05);
  vec3 g=mix(A0,bw(A0,1.1)*.42,a);g=mix(g,B(u),b2);
  if(s==5){for(int i=-2;i<3;i++){if(i==0)continue;float fi=float(i);vec2 v=u-vec2(fi*.3*io(d),0.);g=mix(g,A(v)*mix(vec3(1),hs(fi*.21+.5),.6),M(v)*.8*step(.001,d)*(1.-ss(d)));}vis=1.-ss(cl(d*1.4-.2));}
  if(s==7){float n=fb(q*7.),th=d*1.7-(1.-u.x)*.35-n*.55;p=u-vec2(.22,-.12)*max(th,0.)*(n*1.5)*2.;vis=(1.-smoothstep(0.,.13,th))*step(h1(floor(u*vec2(uAR,1.)*230.)),1.2-max(th,0.)*9.);}
  if(s==8){float z=1.+pow(d,3.)*34.;p=cc+(u-cc)/z;float k=M(p);vec3 g2=mix(A0,bw(A0,1.1)*.42,a);vec3 in1=mix(A(p),B(u),ss(cl((t-.2)/.22)));o3=mix(mix(g2,vec3(1),dil(p,.011*a/sqrt(z))),in1,k);o3=mix(o3,B(u),smoothstep(.72,.9,t));}
  else{g*=1.-.4*halo(p-vec2(.012,.02),.03)*vis*a*(1.-ss(d));g=mix(g,vec3(1),dil(p,w)*vis*step(.001,w));o3=mix(g,A(p),M(p)*vis);o3=mix(o3,B(u),smoothstep(.93,1.,t));}
  o3+=vec3(.9)*exp(-t*30.)*ss(t*60.);}`],
202:['',`int s=int(uS+.5);float z=1.+.09*t,k=cl((t-.8)/.2);vec3 x=A(.5+c/z);vec2 j=(h2(vec2(floor(t*22.),1.))-.5)*.012;
  if(s==0)x=A(.5+c/z)*1.06;else if(s==1)x=vec3(cl((lum(A(.5+c/z+j))-moy())*1.6+.45));else if(s==2)x=mix(vec3(.02),uC,smoothstep(-.012,.012,lum(A(.5+c/z+j))-moy()));else if(s==3)x=1.-A(.5+c/z+j);
  else{float e1=1.-pow(1.-cl(t/.3),3.),sc=mix(1.,.72,e1);vec2 p=rot(q,-.07*e1)/sc;vec2 v=un(p),d=abs(p)-vec2(uAR*.5,.5);x=fl(u,.05)*.45;x*=1.-.5*(1.-smoothstep(0.,.09,max(d.x-.02,d.y-.04)));if(max(d.x,d.y)<.045)x=vec3(.96,.955,.94);if(max(d.x,d.y)<0.)x=A(v);}
  o3=t<.8?x:B(.5+c/(1.+.12*(1.-io(k))));o3+=vec3(1)*(exp(-t*16.)*ss(t*50.)*.95+(t<.8?pow(cl((t-.72)/.08),2.):pow(1.-k,2.5)));`],
203:['',`o3=vec3(0);for(int i=0;i<10;i++){float tt=cl(t+(float(i)-4.5)*.0055*b),e1=io(tt),a=e1*1.35*uS;vec2 pv=vec2(0.,1.35),p=q-pv;vec2 p1=rot(p,-a)+pv,p2=rot(p,(1.35*uS)-a)+pv;vec3 x=vec3(.03);if(ins(un(p1))>.5)x=A(un(p1));else if(ins(un(p2))>.5)x=B(un(p2));o3+=x;}o3/=10.;`],
204:['',`float k=t<.5?io(t*2.):1.-io(t*2.-1.),x=k*.62;vec2 pa=un(rot(q-vec2(-x*uAR,k*.03),k*.16)/mix(1.,.86,k)),pb=un(rot(q-vec2(x*uAR,k*.03),-k*.16)/mix(1.,.86,k));vec3 g=mix(A(u),B(u),ss(t))*.0+vec3(.045)+.05*(1.-length(q));vec3 ca=A(pa),cb=B(pb);float ia=ins(pa),ib=ins(pb);vec2 sa=abs(pa-.5)-.5,sb=abs(pb-.5)-.5;
  float ha=smoothstep(.07,0.,max(sa.x*uAR,sa.y))*k,hb=smoothstep(.07,0.,max(sb.x*uAR,sb.y))*k;if(t<.5){g=mix(g*(1.-hb*.6),cb,ib);g=mix(g*(1.-ha*.6),ca,ia);}else{g=mix(g*(1.-ha*.6),ca,ia);g=mix(g*(1.-hb*.6),cb,ib);}o3=g;`],
206:['',`if(t<.55){float k=pow(t/.55,1.8);vec2 pt=vec2(0.,.34);vec2 d=q-pt;float r=length(d),s=k*2.6*exp(-r*.9);d=rot(d,s*1.3)*(1.+k*k*9.*(.35+r));vec2 p=un(d+pt*(1.-k)+pt*k*.0);o3=A(p)*ins(p)*(1.-.5*k);}else{float k=(t-.55)/.45,z=1.+.25*pow(1.-k,3.)*cos(k*14.);o3=B(.5+c/z)*smoothstep(io(cl(k*1.5))*1.3+.02,io(cl(k*1.5))*1.3-.05,length(q)-.03);o3=mix(o3,B(u),ss(cl(k*2.-1.)));}`],
207:['',`if(t<.45){float k=t/.45,f=k*k;vec2 j=(h2(vec2(floor(t*50.),1.))-.5)*.05*exp(-t*12.);vec2 p=rot(q,f*.55)+vec2(f*.1,-f*.75)+j;vec2 v=un(p/(1.+.2*f));o3=vec3(0);for(int i=0;i<8;i++)o3+=A(v+vec2(0.,float(i)*.006*f));o3/=8.;o3*=1.-smoothstep(.45,1.,k);o3+=vec3(.9)*exp(-t*26.)*ss(t*60.);}
  else{float k=(t-.45)/.55,o1=k<.4?.1*sin(PI*k/.4):io((k-.4)/.6)*1.1;float l=abs(c.y)+.32*pow(abs(c.x)*1.6,2.);float op=smoothstep(o1+.03,o1-.05,l);if(o1<.002)op=0.;vec3 x=vec3(0);float r=.05*(1.-k);for(int i=0;i<24;i++){float f=float(i)+.5,a=f*2.39996,q2=sqrt(f/24.)*r;vec2 d=vec2(cos(a)/uAR,sin(a))*q2+vec2(.012*sin(k*9.)*(1.-k),0.);x+=B(u+d);}o3=x/24.*mix(op,1.,smoothstep(.85,1.,k));}`],
208:['',`float i=floor(t*3.),f=fract(t*3.),k=exp(-f*5.)*(1.-smoothstep(.85,1.,t)),r=length(q);float wv=sin(r*42.-f*20.)*k*.022*(1.+i);vec2 n=q/max(r,1e-3);n.x/=uAR;vec2 p=.5+c/(1.+.17*k*(1.+i*.5))+n*wv;bool two=t>.6667;o3=two?vec3(B(p+n*.012*k).r,B(p).g,B(p-n*.012*k).b):vec3(A(p+n*.012*k).r,A(p).g,A(p-n*.012*k).b);o3*=1.+.35*k*(t>.01?1.:0.);o3=mix(o3,two?B(u):A(u),smoothstep(.9,1.,t)+1.-smoothstep(0.,.02,t));`],
209:['',`float k=t2,w=mix(1.,.012,pow(k,1.6)),x=q.x/w;vec3 y=t<.5?A(un(vec2(x,q.y*(1.+k*k*.0)))):B(un(vec2(x,q.y)));float in1=ins(un(vec2(x,q.y)));vec3 bg=(t<.5?fl(u,.02):fl(u,.02))*0.;o3=mix(vec3(.01,.015,.03),y,in1);float g=exp(-pow(q.x/(w*.55+.02),2.)*1.2)*pow(k,1.5);o3+=uC*g*1.5+uC*exp(-abs(q.x)*22.)*pow(k,3.)*1.6;o3+=uC*step(.93,h1(vec2(floor(q.x*90.),floor(q.y*26.+t*50.))))*pow(k,2.)*exp(-abs(q.x)*5.)*.8;`],
211:['',`o3=vec3(0);float sg=uS;for(int i=0;i<12;i++){float f=(float(i)-5.5)/12.;if(t<.42){float k=pow(cl(t/.42+f*.05),2.4);vec2 p=rot(q-vec2(-sg*uAR*.5,.2),-sg*k*1.5*(1.+f*.18*k))+vec2(-sg*uAR*.5,.2);p.x-=sg*k*1.4*(1.+f*.25);o3+=A(un(p/(1.+.3*k)));}else{float k=cl((t-.42)/.58),s=exp(-k*6.5)*(1.-k);vec2 p=rot(q,sg*.45*s*cos(k*24.)*(1.+f*.3*s));p.x+=sg*.35*s*cos(k*24.)*(1.+f*.4);o3+=B(un(p/(1.+.35*s)));}}o3/=12.;o3+=vec3(.55)*exp(-pow((t-.42)*24.,2.));`],
212:['',`float z;vec3 g=vec3(0);bool two=t>.62;float k=two?exp(-(t-.62)/.38*6.):0.;if(t<.3)z=1.+.55*pow(cl(t/.1),.6)*exp(-max(0.,t-.1)*5.);else if(!two)z=1.25+.95*pow(cl((t-.3)/.12),.6);else z=1.+.5*k;if(t<.02)z=mix(1.,z,t/.02);for(int i=0;i<12;i++){float s=1./(z*(1.+float(i)*.012*(z-1.)));g+=two?vec3(B(.5+c*s*(1.-.03*k)).r,B(.5+c*s).g,B(.5+c*s*(1.+.03*k)).b):A(.5+c*s);}o3=g/12.;o3+=vec3(.75)*exp(-pow((t-.62)*30.,2.));o3=mix(o3,B(u),smoothstep(.9,1.,t));`],
213:['',`int s=int(uS+.5);if(t<.12){o3=A(.5+c/(1.+.12*t/.12));}else{float k=(t-.12)/.88;o3=vec3(0);for(int i=0;i<10;i++){float x=max(0.,k-float(i)*.006),e1=exp(-x*5.5)*(1.-smoothstep(.75,1.,k)),w=cos(x*34.);vec2 d=s==1?vec2(.14*w,0.):s==2?vec2(0.,.13*w):s==0?vec2(.05*sin(x*41.),.05*w):vec2(0);float a=s==3?.24*w*e1:.03*sin(x*29.)*e1;o3+=B(un(rot(q,a)/(1.+(s==0?.32:.16)*e1)+d*e1));}o3/=10.;o3+=vec3(.5)*exp(-k*22.);}`],
214:['',`vec2 D=uD/(abs(uD.x)+abs(uD.y));float x=dot(c,D)*1.0,ps=mix(-.62,.62,io(t)),d=x-ps;float s=sin(PI*t);vec2 mv=D*vec2(1.,1.)*.14;vec3 a=vec3(0),b1=vec3(0);for(int i=0;i<8;i++){float f=float(i)/8.;a+=A(u+mv*s*(1.-t)*f+mv*.6*t*(1.-t));b1+=B(u-mv*s*t*f*.8-mv*.6*t*(1.-t));}o3=mix(b1/8.,a/8.,smoothstep(-.004,.004,d));o3+=uC*(exp(-abs(d)*75.)*1.5+exp(-abs(d)*11.)*.45)*s;`],
215:['',`float s=floor(t*40.),k=sin(PI*cl(t));float y=u.y+(t<.5?-1.:1.)*pow(t2,1.5)*2.5;float bd=exp(-pow((fract(u.y*1.5+t*3.)-.5)*9.,2.)),n=h1(vec2(floor(u.y*190.),s));float x=u.x+((n-.5)*.03+bd*.06*sin(u.y*60.+s))*k;vec2 p=vec2(x,mix(u.y,fract(y),step(.02,k)));vec2 e1=vec2(.008*k,0.);o3=t<.5?vec3(A(p+e1).r,A(p).g,A(p-e1).b):vec3(B(p+e1).r,B(p).g,B(p-e1).b);o3=mix(o3,vec3(lum(o3))*vec3(.9,1.,1.1),.35*k);o3+=(h1(u*vec2(811.,613.)+s)-.5)*.32*k;o3+=step(.985,h1(vec2(floor(u.y*130.),s+2.)))*step(.4,h1(vec2(floor(u.x*22.),s)))*.8*k;
  vec2 v=q-vec2(-uAR*.5+.14,-.36);float ar=0.;for(int i=0;i<2;i++){vec2 w=v-vec2(float(i)*.045,0.);ar=max(ar,step(abs(w.y),(w.x+.022)*.62)*step(w.x,.022)*step(-.022,w.x));}o3=mix(o3,vec3(1),ar*step(.1,k)*step(.35,fract(t*6.)));`],
216:['',`float n=floor(pow(t,1.4)*13.),two=t>.93?1.:t<.06?0.:mod(n,2.);float f=fract(pow(t,1.4)*13.),z=1.+.1*(1.-f)*b;vec2 p=.5+c/z;o3=two>.5?B(p):A(p);o3*=1.+.5*exp(-f*7.)*b;`],
218:['',`float y=u.y*9.,i=floor(y),f=fract(y),x0=(h1(vec2(i,3.))-.5)*.34,x1=(h1(vec2(i+1.,3.))-.5)*.34,l=mix(x0,x1,f)+(ns(vec2(u.y*60.,2.))-.5)*.02+c.y*.25;float gr=cl(t/.28),op=pow(cl((t-.26)/.74),2.2)*(uAR*.5+.5),d=q.x-l;float sd=sign(d);vec2 p=q-vec2(sd*op,0.);p=rot(p,-sd*op*.12);float d2=p.x-(l);bool inA=sd>0.?q.x-op>l:q.x+op<l;vec3 bb=B(.5+c/(1.+.12*(1.-t)));o3=inA?A(un(q-vec2(sd*op,0.))):bb;float ed=abs(q.x-sd*op-l);float w=step(u.y,gr)*(1.-smoothstep(.75,1.,t));o3=mix(o3,vec3(1),(smoothstep(.011,.004,ed)+exp(-ed*24.)*.4)*w*ss(t*20.));o3*=1.+.6*exp(-pow((t-.26)*22.,2.));o3=mix(o3,B(u),smoothstep(.85,1.,t));`],
219:['',`float k=smoothstep(.0,.42,t)*(1.-smoothstep(.58,1.,t));o3=mix(A(u),B(u),smoothstep(.44,.56,t));for(int i=0;i<5;i++){float fi=float(i);if(k<fi*.17)break;vec4 x=chute(q+vec2(fi*1.73,fi*.91),t*2.2+fi*3.,3.4-fi*.28,3.2,1,vec3(1));float g=smoothstep(fi*.17,fi*.17+.15,k);float fr=smoothstep(0.,.25,t*1.9-u.y*.45);float lv=smoothstep(0.,.25,1.45-t*1.45+u.y*.45-.0);o3=mix(o3,x.rgb,x.a*g*fr*lv);}`],
220:['',`float h=t*2.5-.35,y=1.-u.y,n=fb(vec2(q.x*3.4,u.y*2.4+t*4.5)),n2=ns(vec2(q.x*13.,u.y*9.+t*13.)),d=h-y*1.25-(n-.5)*.8;float se=smoothstep(.3,.42,d);o3=mix(A(u+vec2((n2-.5)*.02*smoothstep(-.35,.1,d),0.)),B(u),se);float f=exp(-pow((d-.2)*4.6,2.))*(.65+.6*n2);o3=mix(o3,vec3(1.,.3,.03)*1.15,cl(f*1.25));o3+=vec3(1.,.72,.25)*pow(cl(f),2.6)*1.1;o3=mix(o3,A(u),1.-smoothstep(0.,.05,t));o3=mix(o3,B(u),smoothstep(.93,1.,t));`]};
function clProg(mv,K){const b=(mv?CL_MV:CL_TR)[K],pre='void main(){vec2 u=vec2(vUV.x,uFlip>.5?1.-vUV.y:vUV.y),c=u-.5,q=vec2(c.x*uAR,c.y);vec3 o3=vec3(0);';
  return mkProg(CL_HEAD+b[0]+pre+(mv?'float t=uT,F=uF,bp=pow(max(0.,1.-fract(t*1.9)*2.2),2.);vec3 a=A(u);int m=int(uP.x+.5);o3=a;'+b[1]:'float t=clamp(uT,0.,1.),b=sin(PI*t),t2=t<.5?2.*t:2.-2.*t;if(t<=0.)o3=A(u);else if(t>=1.)o3=B(u);else{'+b[1]+'}')+'o=vec4(clamp(o3,0.,1.),1.);}');}

/* ---------- Silhouette de la personne ---------- */
const clCan=im=>!!(im&&im.video?window.s8Suivi:window.s8Masque); /* le calcul n'existe que dans l'application de l'ordinateur */
/* Faut-il chercher la personne sur l'image en cours ? (un peu d'avance en lecture, pour la sortie du plan) */
function clWho(){const g=MT.on&&mtCur();if(!g||!clCan(cur))return false;if(g.mv&&MVX[g.mv.fx]&&MVX[g.mv.fx].who)return true;if(REC&&REC.noTr)return false;const TX=trAt(g,MT.T);if(TX&&(TX.out?TX.X.who==='A':TX.X.who==='B'))return true;
  return mtEnd(g)-MT.T<(REC?.15:.7)&&MT.segs.some(h=>h.tr&&TRX[h.tr.fx]&&TRX[h.tr.fx].who==='A'&&trMate(h)===g);}
/* La silhouette, posée dans le cadre de l'image composée */
function clMask(X,im,at,n){const t=at&&im&&mkTexture(im,TTM);if(!t)return null;if(!PR.clm)PR.clm=mkProg('uniform sampler2D uM;uniform vec2 uMA,uMB;void main(){vec2 p=gl_FragCoord.xy*uMA+uMB;float m=p.x<0.||p.y<0.||p.x>1.||p.y>1.?0.:smoothstep(.12,.88,texture(uM,p).r);o=vec4(m,m,m,1.);}');
  const r=trRT(X,n);pass(PR.clm,r,{uM:t,uMA:at[0],uMB:at[1]});return r;}
/* Aperçu : la silhouette du plan qui part, cherchée une fois sur sa dernière image */
async function clLast(H){const im=H.im;if(H.wk||!clCan(im))return;H.wk=true;try{if(!im.video){await mkFind(im,TTM);}else{const r=await window.s8Suivi({g:mkGuide(im),reset:true,fast:false,want:[{op:TTM.k,soft:TTM.soft}]}),Z=im.zm||(im.zm={}),o=Z[TTM.id];if(o&&o.tex)gl.deleteTexture(o.tex);Z[TTM.id]={w:r.w,h:r.h,b:r.z[0],add:null,sub:null,key:mkKey(TTM),n:(o?o.n:0)+1,tex:null};}}catch(e){console.warn(e);}if(MT.ta===H){dirty=true;invalidate();}}
/* Vignettes : une silhouette dessinée, pour montrer ces effets sans personne sous la main */
function clThumb(){if(THM.who)return;const P=(x,m)=>{x.fillStyle=m?'#fff':'#241c1a';x.beginPath();x.ellipse(108,128,46,44,0,Math.PI,0);x.fill();x.fillStyle=m?'#fff':'#d7453b';x.beginPath();x.moveTo(62,122);x.quadraticCurveTo(66,84,92,80);x.lineTo(124,80);x.quadraticCurveTo(150,84,154,122);x.fill();x.fillStyle=m?'#fff':'#8a5a3c';x.fillRect(99,64,18,20);x.beginPath();x.ellipse(108,48,18,23,0,0,7);x.fill();x.fillStyle=m?'#fff':'#17110f';x.beginPath();x.ellipse(108,36,20,15,0,Math.PI,0);x.fill();};
  const mk=i=>{const c=document.createElement('canvas');c.width=216;c.height=122;const x=c.getContext('2d');if(i===2){x.fillStyle='#000';x.fillRect(0,0,216,122);}else x.drawImage(thPic(i,null),0,0);if(i)P(x,i===2);return c;};
  THM.who=[0,1,2].map(i=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,p,gl.LINEAR);for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,mk(i));return t;});}
