// Sixtine Studio 8 · Looks : plugin OpenFX pour DaVinci Resolve (Windows et Mac).
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <commdlg.h>
#else
#include "compat.h"
#endif
#include <cstring>
#include <cmath>
#include <string>
#include <vector>
#include <algorithm>
#include <atomic>
#include <mutex>
#include <set>
#include "ofxImageEffect.h"
#include "ofxGPURender.h"
#include "ofxParam.h"
#include "ofxMessage.h"
#include "moteur.h"
#include "fenetre.h"
#include "reglages.h"
#define VERSION "1.5"
#define ID_PLUGIN "com.sixtine.studio8.looks"
namespace{
OfxHost*hote=nullptr;const OfxPropertySuiteV1*pr=nullptr;const OfxImageEffectSuiteV1*fx=nullptr;const OfxParameterSuiteV1*pa=nullptr;const OfxMessageSuiteV2*ms=nullptr;
#ifdef _WIN32
std::wstring large(const std::string&s){int n=MultiByteToWideChar(CP_UTF8,0,s.data(),(int)s.size(),nullptr,0);std::wstring w(n,0);MultiByteToWideChar(CP_UTF8,0,s.data(),(int)s.size(),&w[0],n);return w;}
std::string etroit(const wchar_t*w){int n=WideCharToMultiByte(CP_UTF8,0,w,-1,nullptr,0,nullptr,nullptr);if(n<2)return "";std::string s(n-1,0);WideCharToMultiByte(CP_UTF8,0,w,-1,&s[0],n,nullptr,nullptr);return s;}
void dire(const std::string&s){MessageBoxW(GetForegroundWindow(),large(s).c_str(),L"Sixtine Studio 8",MB_OK|MB_ICONINFORMATION);}
#else
using mac::dire;using mac::pressePapiers;using mac::versPresse;
#endif
void chaine(OfxPropertySetHandle p,const char*k,const char*v){pr->propSetString(p,k,0,v);}

std::string module(const std::string&nom){return nom.substr(0,nom.find('_'));} // « lens_vig » -> « lens »
int rang(const Catalogue&c,int x){for(int i=0;i<c.n;i++)if(c.val[i]==x)return i+1;return 0;}

/* Un effet complet, puis un effet par famille : chacune se pose seule sur un node, avec tous ses réglages */
struct Famille{const char*id,*nom;bool zone;}; // zone : la zone protégée agit sur cette famille
const Famille FAMILLES[]={{"","Looks",false},{"film","Pellicule",false},{"grain","Grain",true},{"hal","Halation",false},{"glow","Glow",false},{"diff","Diffusion",true},{"base","Réglages de base",false},{"col","Couleur",false},{"fin","Finitions",false},{"lens","Objectif",true},{"prism","Prisme",false},{"net","Netteté et clarté",false},{"flick","Flicker",false},{"dmg","Usure du film",false}}; // toujours ajouter à la fin
const int NFAM=sizeof FAMILLES/sizeof*FAMILLES;
bool dedans(int f,const Reglage&r){const std::string m=module(r.nom);return !f||m==FAMILLES[f].id||m=="dose"||!strcmp(r.grp,"Source et sortie")||(FAMILLES[f].zone&&m=="zone");}
double depart(int f,const Reglage&r,int k){return f&&module(r.nom)+"_on"==r.nom?module(r.nom)==FAMILLES[f].id:r.def[k];} // une famille seule est en marche dès qu'on la pose

OfxStatus decrire(OfxImageEffectHandle e,int f){const std::string nom=f?std::string("Looks ")+FAMILLES[f].nom:"Looks",gros="Sixtine Studio 8 "+nom;OfxPropertySetHandle p;fx->getPropertySet(e,&p);
  chaine(p,kOfxPropLabel,nom.c_str());chaine(p,kOfxPropShortLabel,nom.c_str());chaine(p,kOfxPropLongLabel,gros.c_str());chaine(p,kOfxImageEffectPluginPropGrouping,"Sixtine Studio 8");
  chaine(p,kOfxPropPluginDescription,"Les pellicules, tirages, halation, grain, objectifs et couleurs de Sixtine Studio 8.");
  pr->propSetString(p,kOfxImageEffectPropSupportedContexts,0,kOfxImageEffectContextFilter);pr->propSetString(p,kOfxImageEffectPropSupportedContexts,1,kOfxImageEffectContextGeneral);
  chaine(p,kOfxImageEffectPropSupportedPixelDepths,kOfxBitDepthFloat);pr->propSetInt(p,kOfxImageEffectPropSupportsTiles,0,0);pr->propSetInt(p,kOfxImageEffectPropSupportsMultiResolution,0,0);pr->propSetInt(p,kOfxImageEffectPropTemporalClipAccess,0,0);
  pr->propSetInt(p,kOfxImageEffectPluginPropHostFrameThreading,0,0);chaine(p,kOfxImageEffectPluginRenderThreadSafety,kOfxImageEffectRenderInstanceSafe);
#ifdef _WIN32
  chaine(p,kOfxImageEffectPropCudaRenderSupported,"true");chaine(p,kOfxImageEffectPropCudaStreamSupported,"true"); // NVIDIA : Resolve laisse l'image sur la carte
#endif
  return kOfxStatOK;}

OfxStatus reglages(OfxImageEffectHandle e,int f){
  for(const char*n:{kOfxImageEffectOutputClipName,kOfxImageEffectSimpleSourceClipName}){OfxPropertySetHandle c;fx->clipDefine(e,n,&c);chaine(c,kOfxImageEffectPropSupportedComponents,kOfxImageComponentRGBA);}
  OfxParamSetHandle ps;fx->getParamSet(e,&ps);OfxPropertySetHandle p;std::string grp;std::vector<std::string> gid;int ng=0;
  auto def=[&](const char*type,const char*nom,const char*label,const char*aide){pa->paramDefine(ps,type,nom,&p);chaine(p,kOfxPropLabel,label);if(aide&&*aide)chaine(p,kOfxParamPropHint,aide);if(!gid.empty())chaine(p,kOfxParamPropParent,gid.back().c_str());};
  auto groupe=[&](const char*g,bool ouvert){grp=g;gid.clear();std::string id="groupe"+std::to_string(ng++);pa->paramDefine(ps,kOfxParamTypeGroup,id.c_str(),&p);chaine(p,kOfxPropLabel,g);pr->propSetInt(p,kOfxParamPropGroupOpen,0,ouvert);gid.push_back(id);};
  auto menu=[&](std::string s,const char*vide){int i=0;if(vide)pr->propSetString(p,kOfxParamPropChoiceOption,i++,vide);for(size_t a=0;;i++){size_t b=s.find('\n',a);pr->propSetString(p,kOfxParamPropChoiceOption,i,s.substr(a,b-a).c_str());if(b==std::string::npos)break;a=b+1;}pr->propSetInt(p,kOfxParamPropAnimates,0,0);};
  auto un=[&](const Reglage&r){
    if(r.t=='m'){def(kOfxParamTypeChoice,r.nom,r.label,r.aide);menu(r.opts,nullptr);pr->propSetInt(p,kOfxParamPropDefault,0,(int)r.def[0]);}
    else if(r.t=='c'){def(kOfxParamTypeBoolean,r.nom,r.label,r.aide);pr->propSetInt(p,kOfxParamPropDefault,0,(int)depart(f,r,0));pr->propSetInt(p,kOfxParamPropAnimates,0,0);}
    else if(r.t=='r'){def(kOfxParamTypeRGB,r.nom,r.label,r.aide);for(int i=0;i<3;i++)pr->propSetDouble(p,kOfxParamPropDefault,i,r.def[i]);}
    else{def(kOfxParamTypeDouble,r.nom,r.label,r.aide);pr->propSetDouble(p,kOfxParamPropDefault,0,r.def[0]);for(const char*k:{kOfxParamPropMin,kOfxParamPropDisplayMin})pr->propSetDouble(p,k,0,r.min);for(const char*k:{kOfxParamPropMax,kOfxParamPropDisplayMax})pr->propSetDouble(p,k,0,r.max);
      pr->propSetDouble(p,kOfxParamPropIncrement,0,r.pas);pr->propSetInt(p,kOfxParamPropDigits,0,r.pas>=1?0:r.pas>=.1?1:2);}};
  const std::string titre=f?std::string("Ouvrir ")+FAMILLES[f].nom+" en grand":"Ouvrir Looks";
  groupe("Looks",true);
  def(kOfxParamTypePushButton,"fenetre",titre.c_str(),"La vraie interface de Looks, avec l'image de ce plan. Réglez, puis « Appliquer dans Resolve ».");
  if(!f){def(kOfxParamTypeChoice,"look","Look prêt","Choisissez un look : tous les réglages en dessous se placent tout seuls, et restent modifiables.");pr->propSetString(p,kOfxParamPropChoiceOption,0,"Choisir…");for(int i=0;i<NLOOKS;i++)pr->propSetString(p,kOfxParamPropChoiceOption,i+1,LOOKS_N[i]);pr->propSetInt(p,kOfxParamPropDefault,0,0);pr->propSetInt(p,kOfxParamPropAnimates,0,0);}
  for(const auto&r:REGLAGES)if(grp==r.grp)un(r);
  if(!f){
  def(kOfxParamTypePushButton,"ouvrir","Ouvrir un look enregistré…","Un look enregistré depuis l'onglet Looks de Sixtine Studio 8 (fichier .json).");
  def(kOfxParamTypePushButton,"coller","Coller un look","Colle le look copié sur un autre plan, ou dans Sixtine Studio 8.");
  def(kOfxParamTypePushButton,"copier","Copier ce look","Copie tous les réglages, pour les coller sur un autre plan.");
  def(kOfxParamTypePushButton,"zero","Tout remettre à zéro","L'image d'origine, sans aucun effet.");}
  std::string outil; // l'outil dont le premier dossier est en cours : ses boutons se placent à la fin
  auto finir=[&]{if(outil.empty())return;
    if(outil=="lens"){def(kOfxParamTypePushButton,"lens_avant","Objectif précédent","Fait défiler tout le catalogue.");def(kOfxParamTypePushButton,"lens_apres","Objectif suivant","Fait défiler tout le catalogue.");}
    def(kOfxParamTypePushButton,(outil+"_zero").c_str(),"Réinitialiser cet outil","Remet tous les réglages de cet outil au départ.");outil.clear();std::string g=grp+" · ";
    for(const auto&c:CATALOGUES)if(!strncmp(c.grp,g.c_str(),g.size())){if(grp!=c.grp)groupe(c.grp,false);def(kOfxParamTypeChoice,c.nom,c.label,"");menu(c.opts,"—");pr->propSetInt(p,kOfxParamPropDefault,0,rang(c,(int)REGLAGES[c.r].def[0]));}};
  /* une famille seule : ses dossiers d'abord, tout ouverts, puis la zone protégée et la source */
  for(int tour=0;tour<(f?3:1);tour++)for(const auto&r:REGLAGES){if(!strcmp(r.grp,"Looks")||!dedans(f,r))continue;const bool sienne=f&&module(r.nom)==FAMILLES[f].id;if(f&&tour!=(sienne?0:module(r.nom)=="zone"?1:2))continue;if(grp!=r.grp){finir();groupe(r.grp,sienne);if(module(r.nom)+"_on"==r.nom)outil=module(r.nom);}un(r);}finir();
  gid.clear();def(kOfxParamTypeString,"look_json","Look complet","");pr->propSetInt(p,kOfxParamPropSecret,0,1);pr->propSetInt(p,kOfxParamPropAnimates,0,0);chaine(p,kOfxParamPropDefault,"");
  return kOfxStatOK;}

struct Inst{int f;OfxParamHandle h[NREG],cat[NCAT],look,blob;}; // nul : réglage d'une autre famille
OfxParamHandle poignee(OfxParamSetHandle ps,const char*n){OfxParamHandle h=nullptr;pa->paramGetHandle(ps,n,&h,nullptr);return h;}
Inst*inst(OfxImageEffectHandle e){OfxPropertySetHandle p;void*d=nullptr;fx->getPropertySet(e,&p);pr->propGetPointer(p,kOfxPropInstanceData,0,&d);return(Inst*)d;}
std::vector<double> valeurs(Inst*s,double t){std::vector<double> v(NVAL);for(int i=0;i<NREG;i++){const auto&r=REGLAGES[i];if(!s->h[i]){for(int k=0;k<(r.t=='r'?3:1);k++)v[r.o+k]=depart(s->f,r,k);continue;}if(r.t=='r')pa->paramGetValueAtTime(s->h[i],t,&v[r.o],&v[r.o+1],&v[r.o+2]);else if(r.t=='n')pa->paramGetValueAtTime(s->h[i],t,&v[r.o]);else{int k=0;pa->paramGetValueAtTime(s->h[i],t,&k);v[r.o]=k;}}return v;}
void placer(Inst*s,const std::vector<double>&v,const std::vector<double>&av){for(int i=0;i<NREG;i++){const auto&r=REGLAGES[i];if(!s->h[i])continue;int n=r.t=='r'?3:1;bool ch=false;for(int k=0;k<n;k++)ch|=std::fabs(v[r.o+k]-av[r.o+k])>1e-9;if(!ch)continue;
    if(r.t=='r')pa->paramSetValue(s->h[i],v[r.o],v[r.o+1],v[r.o+2]);else if(r.t=='n')pa->paramSetValue(s->h[i],std::min(r.max,std::max(r.min,v[r.o])));else pa->paramSetValue(s->h[i],(int)v[r.o]);}}
std::string blob(Inst*s){char*c=nullptr;pa->paramGetValue(s->blob,&c);return c?c:"";}
/* Les menus par marque et par famille montrent toujours le choix en cours */
void ranger(Inst*s,const std::vector<double>&v){for(int i=0;i<NCAT;i++){if(!s->cat[i])continue;const auto&c=CATALOGUES[i];int k=0,x=rang(c,(int)v[REGLAGES[c.r].o]);pa->paramGetValue(s->cat[i],&k);if(k!=x)pa->paramSetValue(s->cat[i],x);}}

#ifdef _WIN32
std::string pressePapiers(){std::string s;if(!OpenClipboard(nullptr))return s;HANDLE h=GetClipboardData(CF_UNICODETEXT);if(h){const wchar_t*w=(const wchar_t*)GlobalLock(h);if(w)s=etroit(w);GlobalUnlock(h);}CloseClipboard();return s;}
bool versPresse(const std::string&t){std::wstring w=large(t);HWND f=GetForegroundWindow();if(!OpenClipboard(f))return false;EmptyClipboard();HGLOBAL g=GlobalAlloc(GMEM_MOVEABLE,(w.size()+1)*2);memcpy(GlobalLock(g),w.c_str(),(w.size()+1)*2);GlobalUnlock(g);bool ok=SetClipboardData(CF_UNICODETEXT,g)!=nullptr;CloseClipboard();return ok;}
bool choisir(std::string&txt){wchar_t f[2048]=L"";OPENFILENAMEW o={};o.lStructSize=sizeof o;o.hwndOwner=GetForegroundWindow();o.lpstrFilter=L"Look Sixtine Studio 8 (*.json)\0*.json\0";o.lpstrFile=f;o.nMaxFile=2048;o.lpstrTitle=L"Ouvrir un look";o.Flags=OFN_FILEMUSTEXIST|OFN_NOCHANGEDIR;if(!GetOpenFileNameW(&o))return false;FILE*h=_wfopen(f,L"rb");
#else
bool choisir(std::string&txt){std::string f;if(!mac::choisir(f))return false;FILE*h=fopen(f.c_str(),"rb");
#endif
  if(!h){dire("Ce fichier ne s'ouvre pas.");return false;}char b[65536];size_t n;while((n=fread(b,1,sizeof b,h))>0&&txt.size()<(8u<<20))txt.append(b,n);fclose(h);if(txt.rfind("\xEF\xBB\xBF",0)==0)txt.erase(0,3);return true;}

OfxStatus change(OfxImageEffectHandle e,OfxPropertySetHandle in){
  char*c=nullptr;pr->propGetString(in,kOfxPropChangeReason,0,&c);if(!c||strcmp(c,kOfxChangeUserEdited))return kOfxStatReplyDefault;
  c=nullptr;pr->propGetString(in,kOfxPropType,0,&c);if(!c||strcmp(c,kOfxTypeParameter))return kOfxStatReplyDefault;
  c=nullptr;pr->propGetString(in,kOfxPropName,0,&c);double t=0;pr->propGetDouble(in,kOfxPropTime,0,&t);Inst*s=inst(e);if(!s||!c)return kOfxStatReplyDefault;
  std::string nom=c,err,b;auto av=valeurs(s,t),v=av;bool ok=false,nouveau=true;
  if(nom=="look"){int i=0;pa->paramGetValue(s->look,&i);if(i<1)return kOfxStatOK;ok=moteur::look(i-1,v,err);}
  else if(nom=="zero")ok=moteur::neutre(v,err);
  else if(nom=="ouvrir"||nom=="coller"||nom=="fenetre"){std::string txt;if(nom=="ouvrir"){if(!choisir(txt))return kOfxStatOK;}else if(nom=="coller")txt=pressePapiers();
    else{std::vector<float> px,lin;int W,H;if(!fenetre::source(v,px,W,H)){dire("Affichez d'abord ce plan dans Resolve, puis cliquez de nouveau sur « Ouvrir Looks ».");return kOfxStatOK;}
      std::string j;lin.resize(px.size());Image im={px.data(),(ptrdiff_t)W*16,lin.data(),W,H,0,24};if(moteur::ecrire(v,blob(s),j)&&moteur::source(v,im,err)){if(s->f)j.insert(1,std::string("\"famille\":\"")+FAMILLES[s->f].id+"\",");txt=fenetre::ouvrir(j,lin,W,H,err);}if(txt.empty()){if(!err.empty())dire(err);return kOfxStatOK;}}
    if(nom=="coller"&&txt.empty())err="Rien à coller : copiez d'abord un look.";else{ok=moteur::lire(txt,v,b,err);if(s->f)b.clear();if(ok&&err!="Look appliqué.")dire(err);}}
  else if(nom=="copier"){std::string txt;if(moteur::ecrire(v,blob(s),txt)&&versPresse(txt))return kOfxStatOK;err="La copie a échoué.";}
  else{ // comme dans l'application : toucher un réglage met l'outil en marche
    nouveau=false;ok=true;const std::string m=module(nom);auto val=[&](const std::string&n)->double*{for(const auto&r:REGLAGES)if(n==r.nom)return&v[r.o];return nullptr;};double&obj=v[REGLAGES[R_OBJECTIF].o];bool objectif=nom=="lens_preset",marche=val(nom)&&nom!=m+"_on";
    for(int i=0;i<NCAT;i++)if(s->cat[i]&&nom==CATALOGUES[i].nom){int k=0;pa->paramGetValue(s->cat[i],&k);if(k>0){const auto&r=REGLAGES[CATALOGUES[i].r];v[r.o]=CATALOGUES[i].val[k-1];objectif=CATALOGUES[i].r==R_OBJECTIF;*val(module(r.nom)+"_on")=1;}}
    if(nom=="lens_avant"||nom=="lens_apres"){int n=0;for(const auto&c:CATALOGUES)if(c.r==R_OBJECTIF)n+=c.n;n++;int d=nom=="lens_avant"?n-1:1,i=((int)obj+d)%n;if(i==PERSO)i=(i+d)%n;obj=i;objectif=true;*val("lens_on")=1;}
    else if(nom==m+"_zero"){for(const auto&r:REGLAGES)if(module(r.nom)==m&&nom!=r.nom&&m+"_on"!=r.nom)for(int k=0;k<(r.t=='r'?3:1);k++)v[r.o+k]=r.def[k];}
    else if(marche&&m=="lens"&&!objectif&&nom!="lens_g"&&nom!="lens_gmove")obj=PERSO;
    if(marche)if(double*on=val(m+"_on"))*on=1;
    if(objectif)ok=moteur::objectif(v,err);}
  if(!ok){dire(err.empty()?"Ce réglage n'a pas pu s'appliquer.":err);return kOfxStatOK;}
  {OfxParamSetHandle ps;fx->getParamSet(e,&ps);pa->paramEditBegin(ps,"Look");placer(s,v,av);ranger(s,v);if(nouveau){pa->paramSetValue(s->blob,b.c_str());if(s->look&&nom!="look")pa->paramSetValue(s->look,0);}pa->paramEditEnd(ps);}
  return kOfxStatOK;}

struct Img{OfxPropertySetHandle h=nullptr;char*d=nullptr;int b[4]={0,0,0,0},row=0;
  bool prendre(OfxImageClipHandle c,double t){if(fx->clipGetImage(c,t,nullptr,&h)!=kOfxStatOK||!h)return false;void*p=nullptr;pr->propGetPointer(h,kOfxImagePropData,0,&p);d=(char*)p;pr->propGetIntN(h,kOfxImagePropBounds,4,b);pr->propGetInt(h,kOfxImagePropRowBytes,0,&row);char*z=nullptr,*k=nullptr;pr->propGetString(h,kOfxImageEffectPropPixelDepth,0,&z);pr->propGetString(h,kOfxImageEffectPropComponents,0,&k);return d&&z&&k&&!strcmp(z,kOfxBitDepthFloat)&&!strcmp(k,kOfxImageComponentRGBA);}
  ~Img(){if(h)fx->clipReleaseImage(h);}};
OfxStatus refus(OfxImageEffectHandle e,const std::string&err){if(ms)ms->setPersistentMessage(e,kOfxMessageError,"",("Sixtine Studio 8 : "+err).c_str());moteur::journal("rendu : "+err);return kOfxStatFailed;}
OfxStatus rendre(OfxImageEffectHandle e,OfxPropertySetHandle in){
  double t=0,fps=24;pr->propGetDouble(in,kOfxPropTime,0,&t);int w[4];pr->propGetIntN(in,kOfxImageEffectPropRenderWindow,4,w);Inst*s=inst(e);if(!s)return kOfxStatFailed;
  OfxImageClipHandle cs,cd;OfxPropertySetHandle cp;if(fx->clipGetHandle(e,kOfxImageEffectSimpleSourceClipName,&cs,&cp)!=kOfxStatOK||fx->clipGetHandle(e,kOfxImageEffectOutputClipName,&cd,nullptr)!=kOfxStatOK)return kOfxStatFailed;
  pr->propGetDouble(cp,kOfxImageEffectPropFrameRate,0,&fps);if(!(fps>1&&fps<1000))fps=24;
  Img S,D;if(!S.prendre(cs,t)||!D.prendre(cd,t))return fx->abort(e)?kOfxStatOK:kOfxStatFailed;
  int W=S.b[2]-S.b[0],H=S.b[3]-S.b[1];if(W<1||H<1)return kOfxStatFailed;auto v=valeurs(s,t);
  int cu=0;pr->propGetInt(in,kOfxImageEffectPropCudaEnabled,0,&cu);static std::atomic<int> mode{-1};if(mode.exchange(cu)!=cu)moteur::journal(cu?"Resolve donne ses images en CUDA":"Resolve donne ses images par la mémoire ordinaire");
  if(cu){Image im={(const float*)S.d,S.row,(float*)D.d,W,H,t/fps,fps};std::string err;im.dstRow=D.row;im.ctx=moteur::contexteCuda(S.d);pr->propGetPointer(in,kOfxImageEffectPropCudaStream,0,&im.flux);
    if(memcmp(S.b,D.b,sizeof S.b)||S.row<W*16||D.row<W*16)err="image de sortie d'une autre taille";else if(!im.ctx)err="CUDA ne répond pas";else{im.garde=fenetre::garder(nullptr,0,W,H,v,im.gw,im.gh);moteur::image(v,blob(s),im,err);}
    if(!err.empty())return refus(e,err);if(ms)ms->clearPersistentMessage(e);return kOfxStatOK;}
  int gw,gh;fenetre::garder((const float*)S.d,S.row,W,H,v,gw,gh);
  static thread_local std::vector<float> tampon;bool direct=D.row==W*16&&!memcmp(S.b,D.b,sizeof S.b);if(!direct)tampon.resize((size_t)W*H*4);
  Image im={(const float*)S.d,S.row,direct?(float*)D.d:tampon.data(),W,H,t/fps,fps};std::string err;
  if(!moteur::image(v,blob(s),im,err))return refus(e,err);
  if(ms)ms->clearPersistentMessage(e);
  if(!direct){int x0=std::max({w[0],D.b[0],S.b[0]}),x1=std::min({w[2],D.b[2],S.b[2]});for(int y=std::max(w[1],D.b[1]);y<std::min(w[3],D.b[3]);y++){char*l=D.d+(ptrdiff_t)(y-D.b[1])*D.row;if(y<S.b[1]||y>=S.b[3]||x1<=x0){memset(l,0,(size_t)(D.b[2]-D.b[0])*16);continue;}memcpy(l+(x0-D.b[0])*16,tampon.data()+((size_t)(y-S.b[1])*W+(x0-S.b[0]))*4,(size_t)(x1-x0)*16);}}
  return kOfxStatOK;}

/* Le journal dit jusqu'où Resolve est allé : chaque étape une seule fois */
void etape(const char*a){static std::mutex m;static std::set<std::string> vu;std::lock_guard<std::mutex> k(m);if(vu.insert(a).second)moteur::journal(std::string("étape : ")+a);}
std::atomic<int> charges{0}; // le moteur est commun à tous les effets : il s'arrête avec le dernier
template<int F>OfxStatus principal(const char*a,const void*hd,OfxPropertySetHandle in,OfxPropertySetHandle out){OfxImageEffectHandle e=(OfxImageEffectHandle)hd;try{etape(a);
  if(!strcmp(a,kOfxActionLoad)){charges++;pr=(const OfxPropertySuiteV1*)hote->fetchSuite(hote->host,kOfxPropertySuite,1);fx=(const OfxImageEffectSuiteV1*)hote->fetchSuite(hote->host,kOfxImageEffectSuite,1);pa=(const OfxParameterSuiteV1*)hote->fetchSuite(hote->host,kOfxParameterSuite,1);ms=(const OfxMessageSuiteV2*)hote->fetchSuite(hote->host,kOfxMessageSuite,2);static bool dit=false;if(pr&&!dit){dit=true;char*n=nullptr;pr->propGetString(hote->host,kOfxPropName,0,&n);int v[3]={0,0,0};for(int i=0;i<3;i++)pr->propGetInt(hote->host,kOfxPropVersion,i,v+i);moteur::journal(std::string("Looks " VERSION " dans ")+(n?n:"?")+" "+std::to_string(v[0])+"."+std::to_string(v[1])+"."+std::to_string(v[2]));}
    return pr&&fx&&pa?kOfxStatOK:kOfxStatErrMissingHostFeature;}
  if(!strcmp(a,kOfxActionUnload)){if(--charges<=0)moteur::fermer();return kOfxStatOK;}
  if(!strcmp(a,kOfxActionDescribe))return decrire(e,F);
  if(!strcmp(a,kOfxImageEffectActionDescribeInContext))return reglages(e,F);
  if(!strcmp(a,kOfxActionCreateInstance)){auto*s=new Inst{};s->f=F;OfxParamSetHandle ps;fx->getParamSet(e,&ps);for(int i=0;i<NREG;i++)if(dedans(F,REGLAGES[i]))s->h[i]=poignee(ps,REGLAGES[i].nom);for(int i=0;i<NCAT;i++)if(!F||module(REGLAGES[CATALOGUES[i].r].nom)==FAMILLES[F].id)s->cat[i]=poignee(ps,CATALOGUES[i].nom);if(!F)s->look=poignee(ps,"look");s->blob=poignee(ps,"look_json");OfxPropertySetHandle p;fx->getPropertySet(e,&p);pr->propSetPointer(p,kOfxPropInstanceData,0,s);return kOfxStatOK;}
  if(!strcmp(a,kOfxActionDestroyInstance)){delete inst(e);return kOfxStatOK;}
  if(!strcmp(a,kOfxActionInstanceChanged))return change(e,in);
  if(!strcmp(a,kOfxImageEffectActionGetClipPreferences)){pr->propSetInt(out,kOfxImageEffectFrameVarying,0,1);return kOfxStatOK;}
  if(!strcmp(a,kOfxImageEffectActionRender))return rendre(e,in);
  }catch(const std::bad_alloc&){return kOfxStatErrMemory;}catch(...){return kOfxStatErrUnknown;}
  return kOfxStatReplyDefault;}
void poserHote(OfxHost*h){hote=h;}
std::string ids[NFAM];OfxPlugin plug[NFAM];
template<int F>void remplir(){ids[F]=F?std::string(ID_PLUGIN ".")+FAMILLES[F].id:ID_PLUGIN;plug[F]={kOfxImageEffectPluginApi,1,ids[F].c_str(),1,4,poserHote,principal<F>};if constexpr(F>0)remplir<F-1>();}
}
OfxExport int OfxGetNumberOfPlugins(void){return NFAM;}
OfxExport OfxPlugin*OfxGetPlugin(int i){static const bool pret=(remplir<NFAM-1>(),true);(void)pret;return i>=0&&i<NFAM?&plug[i]:nullptr;}
