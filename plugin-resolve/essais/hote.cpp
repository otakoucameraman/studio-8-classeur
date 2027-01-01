// Petit hôte OpenFX pour essayer le plugin sans Resolve.
// hote.exe plugin.ofx L H entree.raw action...   (images RVBA flottantes, première rangée en bas)
//   nom=valeur : place un réglage ; !nom : comme un clic ou un changement de l'utilisateur ; @sortie.raw[:temps] : rend une image ; ?nom : affiche un réglage ; liste : tout l'inspecteur
//   cuda : les rendus suivants passent par la mémoire de la carte NVIDIA, comme dans Resolve (cuda0 : sans file de commandes), et sont comparés au dernier rendu ordinaire
#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#include <cstdio>
#include <chrono>
typedef unsigned DWORD;typedef void*HMODULE;const int CP_UTF8=0;inline void SetConsoleOutputCP(int){}inline HMODULE LoadLibraryA(const char*f){HMODULE m=dlopen(f,RTLD_NOW|RTLD_LOCAL);if(!m)puts(dlerror());return m;}
inline unsigned long GetLastError(){return 0;}inline void*GetProcAddress(HMODULE m,const char*n){return dlsym(m,n);}inline void FreeLibrary(HMODULE m){dlclose(m);}
inline unsigned long GetTickCount(){return (unsigned long)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();}
#endif
#include <map>
#include <string>
#include <vector>
#include <cstdio>
#include <cstdlib>
#include <cstdarg>
#include <cstring>
#include <cmath>
#include "ofxImageEffect.h"
#include "ofxParam.h"
#include "ofxGPURender.h"
#include "ofxMessage.h"
using std::string;using std::vector;
struct Props{std::map<string,vector<string>> s;std::map<string,vector<double>> d;std::map<string,vector<void*>> p;};
struct Par{string nom,type;Props pr;double v[3]={0,0,0};string t;};
struct Clip{Props pr;vector<float>*pix=nullptr;unsigned long long carte=0;};
struct Effet{Props pr;vector<Par*> pars;std::map<string,Par*> par;std::map<string,Clip*> clip;}ef;
int W,H;
/* Une vraie carte NVIDIA, vue comme Resolve la donne : adresses CUDA, rangées plus larges que l'image */
#ifdef _WIN32
struct Cuda{typedef unsigned long long Ptr;struct Copie{size_t sx,sy;int st;const void*sh;Ptr sd;void*sa;size_t sp,dx,dy;int dt;void*dh;Ptr dd;void*da;size_t dp,w,h;};
  HMODULE m=nullptr;void*ctx=nullptr,*flux=nullptr;bool on=false;size_t rang=0;Ptr a=0,b=0;
  template<class...A>int f(const char*n,A...x){auto g=(int(WINAPI*)(A...))(void*)GetProcAddress(m,n);return g?g(x...):-1;}
  int copie(vector<float>&v,Ptr p,bool vers){Copie c={};c.w=(size_t)W*16;c.h=H;if(vers){c.st=1;c.sh=v.data();c.sp=c.w;c.dt=2;c.dd=p;c.dp=rang;}else{c.st=2;c.sd=p;c.sp=rang;c.dt=1;c.dh=v.data();c.dp=c.w;}int r=f("cuMemcpy2DAsync_v2",(const Copie*)&c,(void*)nullptr);return r?r:f("cuCtxSynchronize");}
  bool ouvrir(bool file){rang=((size_t)W*16+256)/256*256;flux=nullptr;if(!m){m=LoadLibraryA("nvcuda.dll");if(!m){puts("CUDA : pas de carte NVIDIA sur ce PC");return false;}int d=0,r;char n[200]="";if((r=f("cuInit",0u))||(r=f("cuDeviceGet",&d,0))||(r=f("cuCtxCreate_v2",&ctx,0u,d))||(r=f("cuMemAlloc_v2",&a,rang*H))||(r=f("cuMemAlloc_v2",&b,rang*H))){printf("ECHEC CUDA : %d\n",r);return false;}f("cuDeviceGetName",n,200,d);printf("CUDA : %s\n",n);}
    if(file)f("cuStreamCreate",&flux,0u);return on=true;}}cu;
#endif
#define P(h) ((Props*)(h))
template<class M,class V>void mettre(M&m,const char*k,int i,V v){auto&a=m[k];if((int)a.size()<=i)a.resize(i+1);a[i]=v;}
OfxStatus sP(OfxPropertySetHandle h,const char*k,int i,void*v){mettre(P(h)->p,k,i,v);return 0;}
OfxStatus sS(OfxPropertySetHandle h,const char*k,int i,const char*v){mettre(P(h)->s,k,i,string(v));return 0;}
OfxStatus sD(OfxPropertySetHandle h,const char*k,int i,double v){mettre(P(h)->d,k,i,v);return 0;}
OfxStatus sI(OfxPropertySetHandle h,const char*k,int i,int v){mettre(P(h)->d,k,i,(double)v);return 0;}
template<class T>struct Nd{typedef T type;};
OfxStatus gP(OfxPropertySetHandle h,const char*k,int i,void**v){auto&a=P(h)->p[k];if((int)a.size()<=i)return kOfxStatErrUnknown;*v=a[i];return 0;}
OfxStatus gS(OfxPropertySetHandle h,const char*k,int i,char**v){auto&a=P(h)->s[k];if((int)a.size()<=i)return kOfxStatErrUnknown;*v=(char*)a[i].c_str();return 0;}
OfxStatus gD(OfxPropertySetHandle h,const char*k,int i,double*v){auto&a=P(h)->d[k];if((int)a.size()<=i)return kOfxStatErrUnknown;*v=a[i];return 0;}
OfxStatus gI(OfxPropertySetHandle h,const char*k,int i,int*v){auto&a=P(h)->d[k];if((int)a.size()<=i)return kOfxStatErrUnknown;*v=(int)a[i];return 0;}
OfxStatus gIN(OfxPropertySetHandle h,const char*k,int n,int*v){for(int i=0;i<n;i++)if(gI(h,k,i,v+i))return kOfxStatErrUnknown;return 0;}
OfxPropertySuiteV1 PS={};
OfxStatus parDef(OfxParamSetHandle,const char*t,const char*n,OfxPropertySetHandle*h){if(ef.par.count(n)){printf("REGLAGE EN DOUBLE %s\n",n);exit(3);}Par*p=new Par;p->nom=n;p->type=t;ef.pars.push_back(p);ef.par[n]=p;*h=(OfxPropertySetHandle)&p->pr;return 0;}
OfxStatus parGet(OfxParamSetHandle,const char*n,OfxParamHandle*h,OfxPropertySetHandle*q){auto i=ef.par.find(n);if(i==ef.par.end()){printf("REGLAGE ABSENT %s\n",n);exit(3);}*h=(OfxParamHandle)i->second;if(q)*q=(OfxPropertySetHandle)&i->second->pr;return 0;}
OfxStatus parPr(OfxParamHandle h,OfxPropertySetHandle*q){*q=(OfxPropertySetHandle)&((Par*)h)->pr;return 0;}
void lireV(Par*p,va_list a){if(p->type==kOfxParamTypeString)*va_arg(a,char**)=(char*)p->t.c_str();else if(p->type==kOfxParamTypeDouble)*va_arg(a,double*)=p->v[0];else if(p->type==kOfxParamTypeRGB)for(int i=0;i<3;i++)*va_arg(a,double*)=p->v[i];else *va_arg(a,int*)=(int)p->v[0];}
OfxStatus parV(OfxParamHandle h,...){va_list a;va_start(a,h);lireV((Par*)h,a);va_end(a);return 0;}
OfxStatus parVT(OfxParamHandle h,OfxTime t,...){va_list a;va_start(a,t);lireV((Par*)h,a);va_end(a);return 0;}
OfxStatus parSet(OfxParamHandle h,...){va_list a;va_start(a,h);Par*p=(Par*)h;if(p->type==kOfxParamTypeString)p->t=va_arg(a,char*);else if(p->type==kOfxParamTypeDouble)p->v[0]=va_arg(a,double);else if(p->type==kOfxParamTypeRGB)for(int i=0;i<3;i++)p->v[i]=va_arg(a,double);else p->v[0]=va_arg(a,int);va_end(a);return 0;}
OfxStatus edB(OfxParamSetHandle,const char*){return 0;}OfxStatus edE(OfxParamSetHandle){return 0;}
OfxParameterSuiteV1 PA={};
OfxStatus fxP(OfxImageEffectHandle,OfxPropertySetHandle*h){*h=(OfxPropertySetHandle)&ef.pr;return 0;}
OfxStatus fxS(OfxImageEffectHandle,OfxParamSetHandle*h){*h=(OfxParamSetHandle)&ef;return 0;}
OfxStatus clD(OfxImageEffectHandle,const char*n,OfxPropertySetHandle*h){*h=(OfxPropertySetHandle)&(ef.clip[n]=new Clip)->pr;return 0;}
OfxStatus clH(OfxImageEffectHandle,const char*n,OfxImageClipHandle*h,OfxPropertySetHandle*q){Clip*c=ef.clip[n];*h=(OfxImageClipHandle)c;if(q)*q=(OfxPropertySetHandle)&c->pr;return 0;}
OfxStatus clI(OfxImageClipHandle h,OfxTime,const OfxRectD*,OfxPropertySetHandle*q){Clip*c=(Clip*)h;Props*p=new Props;OfxPropertySetHandle o=(OfxPropertySetHandle)p;sP(o,kOfxImagePropData,0,c->carte?(void*)c->carte:(void*)c->pix->data());int b[4]={0,0,W,H};for(int i=0;i<4;i++)sI(o,kOfxImagePropBounds,i,b[i]);sI(o,kOfxImagePropRowBytes,0,W*16);
#ifdef _WIN32
  if(c->carte)sI(o,kOfxImagePropRowBytes,0,(int)cu.rang);
#endif
  sS(o,kOfxImageEffectPropPixelDepth,0,kOfxBitDepthFloat);sS(o,kOfxImageEffectPropComponents,0,kOfxImageComponentRGBA);*q=o;return 0;}
OfxStatus clR(OfxPropertySetHandle h){delete P(h);return 0;}int ab(OfxImageEffectHandle){return 0;}
OfxImageEffectSuiteV1 FX={};
OfxStatus msg(void*,const char*,const char*,const char*f,...){va_list a;va_start(a,f);vprintf(f,a);va_end(a);puts("");return 0;}OfxStatus msgC(void*){return 0;}
OfxMessageSuiteV2 MS={msg,msg,msgC};
const void*suite(OfxPropertySetHandle,const char*n,int){string s=n;return s==kOfxPropertySuite?(void*)&PS:s==kOfxParameterSuite?(void*)&PA:s==kOfxImageEffectSuite?(void*)&FX:s==kOfxMessageSuite?(void*)&MS:nullptr;}
Par*trouver(const string&n){auto i=ef.par.find(n);if(i==ef.par.end()){printf("inconnu : %s\n",n.c_str());exit(4);}return i->second;}
int main(int c,char**v){SetConsoleOutputCP(CP_UTF8);
  PS.propSetPointer=sP;PS.propSetString=sS;PS.propSetDouble=sD;PS.propSetInt=sI;PS.propGetPointer=gP;PS.propGetString=gS;PS.propGetDouble=gD;PS.propGetInt=gI;PS.propGetIntN=gIN;
  PA.paramDefine=parDef;PA.paramGetHandle=parGet;PA.paramGetPropertySet=parPr;PA.paramGetValue=parV;PA.paramGetValueAtTime=parVT;PA.paramSetValue=parSet;PA.paramEditBegin=edB;PA.paramEditEnd=edE;
  FX.getPropertySet=fxP;FX.getParamSet=fxS;FX.clipDefine=clD;FX.clipGetHandle=clH;FX.clipGetImage=clI;FX.clipReleaseImage=clR;FX.abort=ab;
  string ch=v[1];int num=0;{size_t k=ch.rfind('#');if(k!=string::npos){num=atoi(ch.c_str()+k+1);ch.resize(k);}} // plugin.ofx#3 : le quatrième effet du fichier
  HMODULE m=LoadLibraryA(ch.c_str());if(!m){printf("chargement impossible %lu\n",GetLastError());return 2;}
  auto nb=(int(*)())(void*)GetProcAddress(m,"OfxGetNumberOfPlugins");auto gp=(OfxPlugin*(*)(int))(void*)GetProcAddress(m,"OfxGetPlugin");if(!nb||!gp||nb()<=num){puts("points d'entrée absents");return 2;}
  OfxPlugin*pl=gp(num);OfxHost h={(OfxPropertySetHandle)new Props,suite};pl->setHost(&h);auto act=[&](const char*a,Props*i,Props*o){int r=pl->mainEntry(a,&ef,(OfxPropertySetHandle)i,(OfxPropertySetHandle)o);if(r&&r!=kOfxStatReplyDefault){printf("ECHEC %s : %d\n",a,r);exit(5);}};
  printf("effet : %s\n",pl->pluginIdentifier);Props in,out;sS((OfxPropertySetHandle)&in,kOfxImageEffectPropContext,0,kOfxImageEffectContextFilter);act(kOfxActionLoad,0,0);act(kOfxActionDescribe,0,0);act(kOfxImageEffectActionDescribeInContext,&in,0);
  for(Par*p:ef.pars){auto&d=p->pr.d[kOfxParamPropDefault];for(int i=0;i<3&&i<(int)d.size();i++)p->v[i]=d[i];if(p->pr.s.count(kOfxParamPropParent))trouver(p->pr.s[kOfxParamPropParent][0]);}
  act(kOfxActionCreateInstance,0,0);
  W=atoi(v[2]);H=atoi(v[3]);vector<float> A((size_t)W*H*4),B((size_t)W*H*4);for(size_t i=0;i<A.size();i++)A[i]=i%4==3?1.f:(float)((i/4%W)*(i%4+1)%W)/W*.8f+.1f*(float)(i/4/W)/H;if(FILE*f=fopen(v[4],"rb")){if(fread(A.data(),16,(size_t)W*H,f)!=(size_t)W*H)puts("entrée trop courte");fclose(f);}
  ef.clip[kOfxImageEffectSimpleSourceClipName]->pix=&A;ef.clip[kOfxImageEffectOutputClipName]->pix=&B;sD((OfxPropertySetHandle)&ef.clip[kOfxImageEffectSimpleSourceClipName]->pr,kOfxImageEffectPropFrameRate,0,25);
  for(int i=5;i<c;i++){string a=v[i];
    if(a=="liste"){for(Par*p:ef.pars)if(p->type==kOfxParamTypeGroup)printf("\n[%s]\n",p->pr.s[kOfxPropLabel][0].c_str());else printf("  %-14s %-44s %g%s\n",p->nom.c_str(),p->pr.s[kOfxPropLabel][0].c_str(),p->v[0],p->type==kOfxParamTypeChoice?(" / "+std::to_string(p->pr.s[kOfxParamPropChoiceOption].size())+" choix : "+p->pr.s[kOfxParamPropChoiceOption][(int)p->v[0]]).c_str():"");}
    else if(a[0]=='?'){Par*p=trouver(a.substr(1));printf("%s=%g%s actif=%g\n",p->nom.c_str(),p->v[0],p->t.c_str(),p->pr.d.count(kOfxParamPropEnabled)?p->pr.d[kOfxParamPropEnabled][0]:1);}
    else if(a[0]=='!'){Props q;OfxPropertySetHandle o=(OfxPropertySetHandle)&q;sS(o,kOfxPropType,0,kOfxTypeParameter);sS(o,kOfxPropName,0,a.c_str()+1);sS(o,kOfxPropChangeReason,0,kOfxChangeUserEdited);sD(o,kOfxPropTime,0,0);trouver(a.substr(1));act(kOfxActionInstanceChanged,&q,0);}
#ifdef _WIN32
    else if(a=="cuda"||a=="cuda0")cu.ouvrir(a=="cuda");
    else if(a[0]=='@'&&cu.on){Props q;OfxPropertySetHandle o=(OfxPropertySetHandle)&q;double t=0;size_t k=a.find(':');if(k!=string::npos)t=atof(a.c_str()+k+1);sD(o,kOfxPropTime,0,t);int b[4]={0,0,W,H};for(int j=0;j<4;j++)sI(o,kOfxImageEffectPropRenderWindow,j,b[j]);
      sI(o,kOfxImageEffectPropCudaEnabled,0,1);if(cu.flux)sP(o,kOfxImageEffectPropCudaStream,0,cu.flux);vector<float> R(B.size());Clip*s=ef.clip[kOfxImageEffectSimpleSourceClipName],*d=ef.clip[kOfxImageEffectOutputClipName];
      if(int r=cu.copie(A,cu.a,true)){printf("ECHEC CUDA, envoi : %d\n",r);return 6;}s->carte=cu.a;d->carte=cu.b;DWORD t0=GetTickCount();act(kOfxImageEffectActionRender,&q,0);cu.f("cuCtxSynchronize");DWORD t1=GetTickCount();s->carte=d->carte=0;if(int r=cu.copie(R,cu.b,false)){printf("ECHEC CUDA, retour : %d\n",r);return 6;}
      double e=0;for(size_t i=0;i<R.size();i++){double x=fabs((double)R[i]-B[i]);if(!(x<=e))e=x;}printf("rendu CUDA : %lu ms, écart avec le rendu ordinaire : %g\n",t1-t0,e);if(!(e<.01)){puts("ECHEC CUDA : image différente");return 7;}}
#endif
    else if(a[0]=='@'){double t=0;size_t k=a.find(':');if(k!=string::npos){t=atof(a.c_str()+k+1);a=a.substr(0,k);}Props q;OfxPropertySetHandle o=(OfxPropertySetHandle)&q;sD(o,kOfxPropTime,0,t);int b[4]={0,0,W,H};for(int j=0;j<4;j++)sI(o,kOfxImageEffectPropRenderWindow,j,b[j]);
      DWORD t0=GetTickCount();act(kOfxImageEffectActionRender,&q,0);printf("rendu %s : %lu ms\n",a.c_str()+1,GetTickCount()-t0);if(a.size()>1){FILE*f=fopen(a.c_str()+1,"wb");fwrite(B.data(),16,(size_t)W*H,f);fclose(f);}}
    else{size_t k=a.find('=');Par*p=trouver(a.substr(0,k));string x=a.substr(k+1);if(p->type==kOfxParamTypeString)p->t=x;else sscanf(x.c_str(),"%lf,%lf,%lf",p->v,p->v+1,p->v+2);}
    fflush(stdout);}
  act(kOfxActionDestroyInstance,0,0);act(kOfxActionUnload,0,0);FreeLibrary(m);puts("fini");return 0;}
