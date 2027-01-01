// Fenêtre Looks : un petit serveur sur cet ordinateur seulement (127.0.0.1, adresse secrète à usage unique) sert la page au navigateur de Windows, ouvert sans barre d'adresse.
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _CRT_RAND_S
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#else
#include "compat.h"
#endif
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <list>
#include <set>
#include <algorithm>
#include "fenetre.h"
#include "moteur.h"
#include "page_html.h"
namespace{
struct Vue{std::vector<double> v;std::vector<float> px;int w,h,place;};std::list<Vue> vues;std::mutex mv; // la plus récente en tête
struct Partage{std::mutex m;std::string cle,look,image,recu;int etat=0;DWORD fin=0;SOCKET s=INVALID_SOCKET;bool vue=false,stop=false;std::set<SOCKET> clients;}; // etat 1 : look reçu
#ifdef _WIN32
const int ENVOI=0;void preparer(SOCKET s){DWORD ms=10000;setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,(char*)&ms,sizeof ms);setsockopt(s,SOL_SOCKET,SO_SNDTIMEO,(char*)&ms,sizeof ms);}
#else
#ifdef SO_NOSIGPIPE
const int ENVOI=0;
#else
const int ENVOI=MSG_NOSIGNAL;
#endif
void preparer(SOCKET s){timeval d={10,0};setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,&d,sizeof d);setsockopt(s,SOL_SOCKET,SO_SNDTIMEO,&d,sizeof d);fcntl(s,F_SETFD,FD_CLOEXEC);
#ifdef SO_NOSIGPIPE
  int un=1;setsockopt(s,SOL_SOCKET,SO_NOSIGPIPE,&un,sizeof un); // un onglet fermé trop tôt ne doit pas arrêter Resolve
#endif
}
#endif
bool tout(SOCKET s,const char*p,size_t n){while(n){int k=send(s,p,(int)std::min<size_t>(n,1<<20),ENVOI);if(k<=0)return false;p+=k;n-=k;}return true;}
void repondre(SOCKET s,const char*code,const char*type,const char*p,size_t n){std::string t=std::string("HTTP/1.1 ")+code+"\r\nContent-Type: "+type+"\r\nContent-Length: "+std::to_string(n)+"\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nConnection: close\r\n\r\n";if(tout(s,t.data(),t.size()))tout(s,p,n);shutdown(s,SD_SEND);char b[256];while(recv(s,b,256,0)>0){}}
void client(Partage*P,SOCKET s,const std::string&hote){
  preparer(s);std::string r;char b[65536];size_t f;while((f=r.find("\r\n\r\n"))==std::string::npos){int n=recv(s,b,sizeof b,0);if(n<=0||r.size()>65536)return;r.append(b,n);}
  std::string tete=r.substr(0,f+2),bas=tete;for(char&c:bas)if(c>='A'&&c<='Z')c+=32;
  std::string l=tete.substr(0,tete.find("\r\n"));size_t e=l.find(' '),g=l.find(' ',e+1);if(e==std::string::npos||g==std::string::npos)return;std::string m=l.substr(0,e),u=l.substr(e+1,g-e-1);
  const std::string pre="/"+P->cle+"/";if(bas.find("\r\nhost: "+hote+"\r\n")==std::string::npos||u.rfind(pre,0)!=0){repondre(s,"404 Not Found","text/plain","",0);return;}
  u=u.substr(pre.size());
  if(m=="GET"&&u.empty()){{std::lock_guard<std::mutex> k(P->m);P->vue=true;P->fin=0;}repondre(s,"200 OK","text/html; charset=utf-8",(const char*)PAGE_HTML,PAGE_HTML_N);}
  else if(m=="GET"&&u=="look")repondre(s,"200 OK","application/json",P->look.data(),P->look.size());
  else if(m=="GET"&&u=="image")repondre(s,"200 OK","application/octet-stream",P->image.data(),P->image.size());
  else if(m=="POST"&&u=="fin"){{std::lock_guard<std::mutex> k(P->m);P->fin=GetTickCount()|1;}repondre(s,"204 No Content","text/plain","",0);}
  else if(m=="POST"&&u=="look"){size_t q=bas.find("\r\ncontent-length:"),n=q==std::string::npos?0:strtoul(bas.c_str()+q+17,nullptr,10);if(!n||n>(8u<<20)){repondre(s,"400 Bad Request","text/plain","",0);return;}
    std::string c=r.substr(f+4);while(c.size()<n){int k=recv(s,b,sizeof b,0);if(k<=0)return;c.append(b,k);}repondre(s,"204 No Content","text/plain","",0);std::lock_guard<std::mutex> k(P->m);P->recu=c.substr(0,n);P->etat=1;}
  else repondre(s,"404 Not Found","text/plain","",0);}
struct Fil{Partage*P;std::string hote;SOCKET c;};
/* Un fil par connexion : le navigateur en ouvre d'avance, sans rien demander */
DWORD WINAPI unClient(void*a){Fil*f=(Fil*)a;Partage*P=f->P;SOCKET c=f->c;try{client(P,c,f->hote);}catch(...){}delete f;std::lock_guard<std::mutex> k(P->m);P->clients.erase(c);closesocket(c);return 0;}
#ifdef _WIN32
DWORD WINAPI servir(void*a){Fil*f=(Fil*)a;for(;;){SOCKET c=accept(f->P->s,nullptr,nullptr);if(c==INVALID_SOCKET)break;std::lock_guard<std::mutex> k(f->P->m);if(f->P->stop||f->P->clients.size()>30){closesocket(c);continue;}
  Fil*n=new Fil{f->P,f->hote,c};f->P->clients.insert(c);HANDLE h=CreateThread(nullptr,0,unClient,n,0,nullptr);if(h)CloseHandle(h);else{f->P->clients.erase(c);closesocket(c);delete n;}}return 0;}
#else
DWORD servir(void*a){Fil*f=(Fil*)a;Partage*P=f->P;for(;;){pollfd q={P->s,POLLIN,0};int r=poll(&q,1,200);std::lock_guard<std::mutex> k(P->m);if(P->stop)break;if(r<=0)continue;SOCKET c=accept(P->s,nullptr,nullptr);if(c==INVALID_SOCKET)continue;if(P->clients.size()>30){closesocket(c);continue;}
  Fil*n=new Fil{P,f->hote,c};P->clients.insert(c);if(pthread_t*h=filNouveau(unClient,n))filLacher(h);else{P->clients.erase(c);closesocket(c);delete n;}}return 0;}
#endif
/* -1 : on attend encore ; 1 : look reçu ; 0 : fenêtre fermée. Un rechargement de la page redemande la page aussitôt : ce n'est pas une fermeture */
int etat(Partage*P){std::lock_guard<std::mutex> k(P->m);return P->etat==1?1:P->fin&&GetTickCount()-P->fin>1500?0:-1;}

#ifdef _WIN32
std::wstring navigateur(){
  for(const wchar_t*n:{L"msedge.exe",L"chrome.exe",L"brave.exe"})for(HKEY k:{HKEY_LOCAL_MACHINE,HKEY_CURRENT_USER}){wchar_t b[1024];DWORD t=sizeof b;
    if(RegGetValueW(k,(std::wstring(L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\")+n).c_str(),nullptr,RRF_RT_REG_SZ,nullptr,b,&t)==ERROR_SUCCESS&&GetFileAttributesW(b)!=INVALID_FILE_ATTRIBUTES)return b;}
  for(const wchar_t*p:{L"%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe",L"%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe",L"%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"}){wchar_t b[1024];if(ExpandEnvironmentStringsW(p,b,1024)&&GetFileAttributesW(b)!=INVALID_FILE_ATTRIBUTES)return b;}
  return L"";}
bool lancer(const std::wstring&url){std::wstring n=navigateur();if(n.empty())return false;wchar_t d[MAX_PATH]=L"";ExpandEnvironmentStringsW(L"%LOCALAPPDATA%\\Sixtine Studio 8\\Resolve",d,MAX_PATH);
  std::wstring c=L"\""+n+L"\" --app="+url+L" --user-data-dir=\""+d+L"\" --no-first-run --no-default-browser-check --disable-background-mode --window-size=1500,920";
  STARTUPINFOW si={};si.cb=sizeof si;PROCESS_INFORMATION pi={};AllowSetForegroundWindow(ASFW_ANY);if(!CreateProcessW(n.c_str(),&c[0],nullptr,nullptr,FALSE,0,nullptr,nullptr,&si,&pi))return false;CloseHandle(pi.hThread);CloseHandle(pi.hProcess);return true;}

/* Pendant que Looks est ouvert : une vraie boîte de Windows, pour que Resolve reste vivant et qu'on puisse toujours en sortir */
INT_PTR CALLBACK boite(HWND h,UINT m,WPARAM w,LPARAM l){
  if(m==WM_INITDIALOG){SetWindowLongPtrW(h,GWLP_USERDATA,l);SetTimer(h,1,100,nullptr);return TRUE;}
  if(m==WM_COMMAND&&LOWORD(w)==IDCANCEL){EndDialog(h,0);return TRUE;}
  if(m==WM_TIMER){int e=etat((Partage*)GetWindowLongPtrW(h,GWLP_USERDATA));if(e>=0)EndDialog(h,e);return TRUE;}
  return FALSE;}
INT_PTR attendre(Partage*P,HWND devant){std::vector<WORD> d;auto mot=[&](DWORD v){d.push_back(LOWORD(v));d.push_back(HIWORD(v));};auto txt=[&](const wchar_t*t){do d.push_back(*t);while(*t++);};auto pair=[&]{if(d.size()&1)d.push_back(0);};
  mot(DS_MODALFRAME|DS_CENTER|DS_SETFONT|WS_POPUP|WS_CAPTION|WS_SYSMENU|WS_VISIBLE);mot(0);for(int v:{2,0,0,230,78})d.push_back((WORD)v);d.push_back(0);d.push_back(0);txt(L"Sixtine Studio 8");d.push_back(9);txt(L"Segoe UI");
  auto piece=[&](DWORD st,int x,int y,int w,int h,WORD id,WORD cl,const wchar_t*t){pair();mot(st|WS_CHILD|WS_VISIBLE);mot(0);for(int v:{x,y,w,h})d.push_back((WORD)v);d.push_back(id);d.push_back(0xFFFF);d.push_back(cl);txt(t);d.push_back(0);};
  piece(SS_LEFT,12,12,206,36,100,0x0082,L"Looks s'ouvre dans sa fenêtre. Réglez votre image, puis cliquez sur « Appliquer dans Resolve ».");
  piece(BS_PUSHBUTTON|WS_TABSTOP,158,56,60,15,IDCANCEL,0x0080,L"Annuler");pair();
  std::vector<DWORD> al((d.size()+1)/2);memcpy(al.data(),d.data(),d.size()*2);
  return DialogBoxIndirectParamW(GetModuleHandleW(nullptr),(LPCDLGTEMPLATEW)al.data(),devant,boite,(LPARAM)P);}
#endif
/* Flottant 32 bits -> 16 bits */
unsigned short demi(float x){if(!(x>0))return 0;if(x>65000)x=65000;unsigned b;memcpy(&b,&x,4);int e=(int)(b>>23)-112;unsigned m=(b&0x7FFFFF)|0x800000;if(e<=0){if(e<-10)return 0;return (unsigned short)((m>>(14-e))+((m>>(13-e))&1));}return (unsigned short)(((unsigned)e<<10)+((b&0x7FFFFF)>>13)+((b>>12)&1));}
}
namespace fenetre{
int garder(const float*src,ptrdiff_t rang,int w,int h,const std::vector<double>&v,int&gw,int&gh){if(std::max(w,h)<400)return -1; // les vignettes de Resolve ne servent pas
  std::lock_guard<std::mutex> k(mv);auto i=std::find_if(vues.begin(),vues.end(),[&](const Vue&q){return q.v==v;});if(i==vues.end()&&vues.size()>2)i=std::prev(vues.end());if(i==vues.end()){vues.emplace_front();vues.front().place=(int)vues.size()-1;}else vues.splice(vues.begin(),vues,i);
  Vue&q=vues.front();int p=std::max(1,(std::max(w,h)+1919)/1920);q.v=v;gw=q.w=w/p;gh=q.h=h/p;if(!src){q.px.clear();return q.place;}q.px.resize((size_t)q.w*q.h*4);
  for(int y=0;y<q.h;y++){const float*s=(const float*)((const char*)src+(ptrdiff_t)y*p*rang);float*d=&q.px[(size_t)y*q.w*4];if(p==1)memcpy(d,s,(size_t)q.w*16);else for(int x=0;x<q.w;x++)memcpy(d+x*4,s+(size_t)x*p*4,16);}return -1;}
bool source(const std::vector<double>&v,std::vector<float>&px,int&w,int&h){std::lock_guard<std::mutex> k(mv);if(vues.empty())return false;auto i=std::find_if(vues.begin(),vues.end(),[&](const Vue&q){return q.v==v;});if(i==vues.end())i=vues.begin();w=i->w;h=i->h;if(i->px.empty())return moteur::relire(i->place,w,h,px);px=i->px;return true;}
std::string ouvrir(const std::string&look,const std::vector<float>&lin,int w,int h,std::string&err){
#ifdef _WIN32
  HWND devant=GetForegroundWindow();DWORD pid=0;if(devant)GetWindowThreadProcessId(devant,&pid);if(pid!=GetCurrentProcessId())devant=GetActiveWindow();
#endif
  Partage P;P.look=look;P.image.resize(8+(size_t)w*h*6);unsigned t[2]={(unsigned)w,(unsigned)h};memcpy(&P.image[0],t,8);unsigned short*o=(unsigned short*)&P.image[8];
  for(int y=h-1;y>=0;y--){const float*s=&lin[(size_t)y*w*4];for(int x=0;x<w;x++,s+=4)for(int c=0;c<3;c++)*o++=demi(s[c]);}
#ifndef _WIN32
  FILE*al=fopen("/dev/urandom","rb");auto rand_s=[&](unsigned*r){return !al||fread(r,4,1,al)!=1;};
#endif
  for(int i=0;i<4;i++){unsigned r;if(rand_s(&r)){err="L'ordinateur a refusé d'ouvrir la fenêtre Looks.";return "";}char b[9];snprintf(b,9,"%08x",r);P.cle+=b;}
#ifdef _WIN32
  WSADATA wd;if(WSAStartup(MAKEWORD(2,2),&wd)){err="Le réseau interne de Windows ne répond pas.";return "";}
#else
  if(al)fclose(al);
#endif
  /* toujours la même adresse si possible : les presets enregistrés dans la fenêtre y sont rattachés */
  int port=47808;P.s=socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);
#ifdef _WIN32
  BOOL seul=TRUE;setsockopt(P.s,SOL_SOCKET,SO_EXCLUSIVEADDRUSE,(char*)&seul,sizeof seul);
#else
  int encore=1;setsockopt(P.s,SOL_SOCKET,SO_REUSEADDR,&encore,sizeof encore);fcntl(P.s,F_SETFD,FD_CLOEXEC); // sinon l'adresse resterait prise une minute après chaque fenêtre
#endif
  sockaddr_in a={};a.sin_family=AF_INET;a.sin_addr.s_addr=htonl(INADDR_LOOPBACK);bool ok=false;
  for(;port<47818&&!ok;port+=!ok){a.sin_port=htons((unsigned short)port);ok=!bind(P.s,(sockaddr*)&a,sizeof a);}
  std::string res;Fil f={&P,"127.0.0.1:"+std::to_string(port),INVALID_SOCKET};
#ifdef _WIN32
  HANDLE fil=nullptr;auto demarrer=[&]{fil=CreateThread(nullptr,0,servir,&f,0,nullptr);return fil!=nullptr;};auto lance=[](const std::string&u){return lancer(std::wstring(u.begin(),u.end()));};auto attente=[&]{return (int)attendre(&P,devant);};
#else
  pthread_t*fil=nullptr;auto demarrer=[&]{fil=filNouveau(servir,&f);return fil!=nullptr;};auto lance=mac::lancer;auto attente=[&]{int r=mac::attendre([&]{return etat(&P);});mac::refermer();return r;};
#endif
  if(!ok||listen(P.s,8)||!demarrer())err="La fenêtre Looks n'a pas pu s'ouvrir (port occupé).";
  else{std::string u="http://"+f.hote+"/"+P.cle+"/";
    if(!lance(u))err="Looks a besoin de Microsoft Edge ou de Google Chrome, introuvable sur cet ordinateur. Les réglages restent disponibles dans l'inspecteur de Resolve.";
    else{moteur::journal("fenêtre Looks ouverte");if(attente()==1){std::lock_guard<std::mutex> k(P.m);res=P.recu;}moteur::journal(res.empty()?P.vue?"fenêtre fermée sans appliquer":"fenêtre fermée : la page n'a jamais été demandée":"look reçu");}}
  {std::lock_guard<std::mutex> k(P.m);P.stop=true;for(SOCKET c:P.clients)shutdown(c,SD_BOTH);}
#ifdef _WIN32
  closesocket(P.s);if(fil){WaitForSingleObject(fil,INFINITE);CloseHandle(fil);}
  for(;;Sleep(10)){std::lock_guard<std::mutex> k(P.m);if(P.clients.empty())break;}WSACleanup();return res;}
#else
  if(fil)filFinir(fil);if(P.s!=INVALID_SOCKET)closesocket(P.s);for(;;usleep(10000)){std::lock_guard<std::mutex> k(P.m);if(P.clients.empty())break;}return res;}
#endif
}
