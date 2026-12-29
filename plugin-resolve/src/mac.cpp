// Ce que le plugin demande au Mac. Les en-têtes d'Apple ne sont pas nécessaires : le plugin se fabrique sans Mac (voir construire-mac.sh).
// La partie Linux ne sert qu'aux essais du moteur et de la fenêtre.
#include "compat.h"
#include <cstdlib>
#include <cstring>
#include <csignal>
#include <vector>
#include <dlfcn.h>
#include <pwd.h>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include "moteur.h"
extern char**environ;
namespace{
std::string maison(){const char*h=getenv("HOME");if(h&&*h)return h;passwd*p=getpwuid(getuid());return p?p->pw_dir:"/tmp";}
bool existe(const std::string&f){struct stat s;return !stat(f.c_str(),&s);}
/* Lance un programme sans passer par un terminal, et attend sa réponse */
bool executer(std::vector<std::string> a){std::vector<char*> v;for(auto&x:a)v.push_back(&x[0]);v.push_back(nullptr);pid_t p;if(posix_spawn(&p,v[0],nullptr,nullptr,v.data(),environ))return false;int s=0;pid_t r;do r=waitpid(p,&s,0);while(r<0&&errno==EINTR);return r<0||s==0;} // r<0 : Resolve a déjà ramassé la réponse
}
#ifdef __APPLE__
extern "C"{
typedef void*id;id objc_getClass(const char*);void*sel_registerName(const char*);void objc_msgSend(void);void*objc_autoreleasePoolPush(void);void objc_autoreleasePoolPop(void*);
int CFUserNotificationDisplayAlert(double,unsigned long,const void*,const void*,const void*,const void*,const void*,const void*,const void*,const void*,unsigned long*);
int CGLChoosePixelFormat(const int*,void**,int*);int CGLCreateContext(void*,void*,void**);int CGLSetCurrentContext(void*);int CGLDestroyContext(void*);int CGLDestroyPixelFormat(void*);
int proc_pidpath(int,void*,unsigned);}
namespace{
struct Bassin{void*p=objc_autoreleasePoolPush();~Bassin(){objc_autoreleasePoolPop(p);}};
template<class R=id,class...A>R env(id o,const char*s,A...a){return ((R(*)(id,void*,A...))objc_msgSend)(o,sel_registerName(s),a...);}
id cl(const char*n){static void*k=dlopen("/System/Library/Frameworks/AppKit.framework/AppKit",RTLD_LAZY);(void)k;return objc_getClass(n);}
id ns(const std::string&s){return env(cl("NSString"),"stringWithUTF8String:",s.c_str());}
std::string cpp(id s){const char*c=s?env<const char*>(s,"UTF8String"):nullptr;return c?c:"";}
bool principal(){return pthread_main_np()!=0;} // les boîtes du Mac ne s'ouvrent que depuis le fil principal
id boite(const std::string&t,const char*bouton){id app=env(cl("NSApplication"),"sharedApplication");(void)app;id a=env(env(env(cl("NSAlert"),"alloc"),"init"),"autorelease");env<void>(a,"setMessageText:",ns("Sixtine Studio 8"));env<void>(a,"setInformativeText:",ns(t));env(a,"addButtonWithTitle:",ns(bouton));return a;}
const std::string profil(){return maison()+"/Library/Application Support/Sixtine Studio 8/Resolve";}
}
namespace mac{
void dire(const std::string&s){Bassin b;if(principal())env<long>(boite(s,"OK"),"runModal");else{unsigned long r;CFUserNotificationDisplayAlert(0,1,nullptr,nullptr,nullptr,ns("Sixtine Studio 8"),ns(s),ns("OK"),nullptr,nullptr,&r);}}
std::string pressePapiers(){Bassin b;return cpp(env(env(cl("NSPasteboard"),"generalPasteboard"),"stringForType:",ns("public.utf8-plain-text")));}
bool versPresse(const std::string&t){Bassin b;id p=env(cl("NSPasteboard"),"generalPasteboard");env<long>(p,"clearContents");return env<bool>(p,"setString:forType:",ns(t),ns("public.utf8-plain-text"));}
bool choisir(std::string&f){Bassin b;if(!principal())return false;id p=env(cl("NSOpenPanel"),"openPanel");env<void>(p,"setMessage:",ns("Ouvrir un look (fichier .json)"));env<void>(p,"setAllowedFileTypes:",env(cl("NSArray"),"arrayWithObject:",ns("json")));if(env<long>(p,"runModal")!=1)return false;f=cpp(env(env(p,"URL"),"path"));return !f.empty();}
bool lancer(const std::string&url){
  const std::string d=profil(),s=d.substr(0,d.rfind('/'));mkdir((maison()+"/Library/Application Support").c_str(),0755);mkdir(s.c_str(),0700);mkdir(d.c_str(),0700);
  for(const char*n:{"Google Chrome","Microsoft Edge","Brave Browser"})for(const std::string&o:{std::string("/Applications/"),maison()+"/Applications/"}){const std::string a=o+n+".app";
    if(existe(a)&&executer({"/usr/bin/open","-n","-a",a,"--args","--app="+url,"--user-data-dir="+d,"--no-first-run","--no-default-browser-check","--use-mock-keychain","--window-size=1500,920"})){moteur::journal(std::string("navigateur : ")+n);return true;}}
  moteur::journal("navigateur : celui du Mac");return executer({"/usr/bin/open",url});}
/* Sur Mac, Chrome reste en marche sans fenêtre : on quitte celui que le plugin a lancé. Son numéro est dans son verrou, et on vérifie que c'est bien lui. */
void refermer(){usleep(400000);char l[512],c[4096];ssize_t n=readlink((profil()+"/SingletonLock").c_str(),l,sizeof l-1);if(n<=0)return;l[n]=0;const char*t=strrchr(l,'-');int p=t?atoi(t+1):0;if(p<2||proc_pidpath(p,c,sizeof c)<=0)return;for(const char*k:{"Google Chrome.app","Microsoft Edge.app","Brave Browser.app"})if(strstr(c,k)){kill(p,SIGTERM);return;}}
int attendre(const std::function<int()>&etat){int r;
  if(!principal()){while((r=etat())<0)usleep(100000);return r;}
  Bassin b;id app=env(cl("NSApplication"),"sharedApplication"),f=env(boite("Looks s'ouvre dans sa fenêtre. Réglez votre image, puis cliquez sur « Appliquer dans Resolve ».","Annuler"),"window"),s=env(app,"beginModalSessionForWindow:",f);
  while((r=etat())<0){Bassin c;if(env<long>(app,"runModalSession:",s)!=-1002){r=0;break;} // -1002 : rien n'a été cliqué
    env<bool>(env(cl("NSRunLoop"),"currentRunLoop"),"runMode:beforeDate:",ns("kCFRunLoopDefaultMode"),env(cl("NSDate"),"dateWithTimeIntervalSinceNow:",.05));}
  env<void>(app,"endModalSession:",s);env<void>(f,"orderOut:",(id)nullptr);return r;}
static void*ctx=nullptr;
std::string contexte(){void*pf=nullptr;int n=0;const int rapide[]={99,0x3200,73,96,0},secours[]={99,0x3200,0}; // profil 3.2 « core » : le Mac donne le plus récent, 4.1
  if((CGLChoosePixelFormat(rapide,&pf,&n)||!pf)&&(CGLChoosePixelFormat(secours,&pf,&n)||!pf))return "OpenGL indisponible";
  int e=CGLCreateContext(pf,nullptr,&ctx);CGLDestroyPixelFormat(pf);if(e||!ctx||CGLSetCurrentContext(ctx)){finContexte();return "OpenGL indisponible";}return "";}
void finContexte(){if(!ctx)return;CGLSetCurrentContext(nullptr);CGLDestroyContext(ctx);ctx=nullptr;}
void*fonction(const char*n){static void*l=dlopen("/System/Library/Frameworks/OpenGL.framework/OpenGL",RTLD_LAZY);return l?dlsym(l,n):nullptr;}
std::string fichierJournal(){return maison()+"/Library/Logs/studio8-resolve.txt";}
}
#else
#include <EGL/egl.h>
#include <EGL/eglext.h>
namespace mac{
static std::string presse;static EGLDisplay d;static EGLContext ctx;
void dire(const std::string&s){printf("[boîte] %s\n",s.c_str());}
std::string pressePapiers(){return presse;}bool versPresse(const std::string&t){presse=t;return true;}
bool choisir(std::string&f){const char*c=getenv("S8_FICHIER");if(c)f=c;return c;}
bool lancer(const std::string&u){const char*c=getenv("S8_NAVIGATEUR");return c&&executer({c,u});}void refermer(){}
int attendre(const std::function<int()>&etat){int r;while((r=etat())<0)usleep(100000);return r;}
std::string contexte(){auto gpd=(PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");d=gpd(EGL_PLATFORM_SURFACELESS_MESA,EGL_DEFAULT_DISPLAY,nullptr);const EGLint a[]={EGL_CONTEXT_MAJOR_VERSION,3,EGL_CONTEXT_MINOR_VERSION,3,EGL_NONE};
  if(!eglInitialize(d,nullptr,nullptr)||!eglBindAPI(EGL_OPENGL_API)||!(ctx=eglCreateContext(d,EGL_NO_CONFIG_KHR,EGL_NO_CONTEXT,a))||!eglMakeCurrent(d,EGL_NO_SURFACE,EGL_NO_SURFACE,ctx))return "OpenGL indisponible";return "";}
void finContexte(){eglMakeCurrent(d,EGL_NO_SURFACE,EGL_NO_SURFACE,EGL_NO_CONTEXT);eglDestroyContext(d,ctx);}
void*fonction(const char*n){return (void*)eglGetProcAddress(n);}
std::string fichierJournal(){return "/dev/stderr";}
}
#endif
