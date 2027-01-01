// « Vérifier le plugin Looks » : essaie le plugin sur ce PC, hors de Resolve, et écrit un rapport.
//   Verifier.exe /installe : lancé par l'installeur ; rend 0 si tout va bien, sinon 1 et pose le rapport sur le Bureau.
//   Verifier.exe           : menu Démarrer ; pose toujours le rapport sur le Bureau et l'ouvre.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <string>
#include <cstdio>
using std::string;using std::wstring;
static wstring dossier(int c){wchar_t d[MAX_PATH]=L"";SHGetFolderPathW(nullptr,c,nullptr,0,d);return d;}
static string lire(const wstring&f,size_t fin=0){string s;HANDLE h=CreateFileW(f.c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,0,nullptr);if(h==INVALID_HANDLE_VALUE)return s;LARGE_INTEGER t;GetFileSizeEx(h,&t);
  if(fin&&t.QuadPart>(LONGLONG)fin){LARGE_INTEGER p;p.QuadPart=t.QuadPart-fin;SetFilePointerEx(h,p,nullptr,FILE_BEGIN);}char b[65536];DWORD n;while(ReadFile(h,b,sizeof b,&n,nullptr)&&n&&s.size()<(32u<<20))s.append(b,n);CloseHandle(h);return s;}
static string version(const wstring&f){DWORD z,n=GetFileVersionInfoSizeW(f.c_str(),&z);if(!n)return "absent";string b(n,0);VS_FIXEDFILEINFO*i=nullptr;UINT l;if(!GetFileVersionInfoW(f.c_str(),0,n,&b[0])||!VerQueryValueW(&b[0],L"\\",(void**)&i,&l))return "?";char t[64];snprintf(t,64,"%u.%u.%u.%u",HIWORD(i->dwFileVersionMS),LOWORD(i->dwFileVersionMS),HIWORD(i->dwFileVersionLS),LOWORD(i->dwFileVersionLS));return t;}
// lignes qui parlent de nous, avec leurs voisines
static string lignes(const string&s,int autour,size_t max){string r;size_t vu=0;for(size_t p=0;(p=s.find("ixtine",p))!=string::npos&&r.size()<max;){size_t a=p,b=p;for(int i=0;i<=autour&&a!=string::npos&&a>0;i++)a=s.rfind('\n',a-1);a=a==string::npos?0:a;for(int i=0;i<=autour&&b!=string::npos;i++)b=s.find('\n',b+1);if(b==string::npos)b=s.size();if(a<vu)a=vu;if(b>a)r+=s.substr(a,b-a);vu=b;p=b>p?b:p+1;}return r.empty()?"rien":r;}
int WINAPI wWinMain(HINSTANCE,HINSTANCE,LPWSTR arg,int){bool installe=wcsstr(arg,L"/installe")!=nullptr;
  wchar_t ici[MAX_PATH];GetModuleFileNameW(nullptr,ici,MAX_PATH);*wcsrchr(ici,L'\\')=0;wchar_t tmp[MAX_PATH];GetTempPathW(MAX_PATH,tmp);
  wstring ofx=dossier(CSIDL_PROGRAM_FILES_COMMON)+L"\\OFX\\Plugins\\SixtineStudio8.ofx.bundle\\Contents\\Win64\\SixtineStudio8.ofx",sup=dossier(CSIDL_APPDATA)+L"\\Blackmagic Design\\DaVinci Resolve\\Support\\",cache=sup+L"OFXPluginCacheV2.xml",res=dossier(CSIDL_PROGRAM_FILES)+L"\\Blackmagic Design\\DaVinci Resolve\\Resolve.exe";
  string c=lire(cache);bool connu=c.find("SixtineStudio8")!=string::npos,refuse=connu&&c.find("com.sixtine.studio8.looks")==string::npos;
  /* Resolve ne réessaie jamais un plugin qu'il a refusé une fois : sa liste est mise de côté, il la refait au démarrage */
  if(installe&&refuse)MoveFileExW(cache.c_str(),(cache+L".ancien").c_str(),MOVEFILE_REPLACE_EXISTING);
  wstring so=wstring(tmp)+L"studio8-essai.txt";SECURITY_ATTRIBUTES sa={sizeof sa,nullptr,TRUE};HANDLE h=CreateFileW(so.c_str(),GENERIC_WRITE,FILE_SHARE_READ,&sa,CREATE_ALWAYS,0,nullptr);
  STARTUPINFOW si={};si.cb=sizeof si;si.dwFlags=STARTF_USESTDHANDLES;si.hStdOutput=si.hStdError=h;PROCESS_INFORMATION pi={};wstring cmd=L"\""+wstring(ici)+L"\\Essai.exe\" \""+ofx+L"\" 1920 1080 - look=5 !look @ @ @ cuda @ @ @";string fin;
  if(!CreateProcessW(nullptr,&cmd[0],nullptr,nullptr,TRUE,CREATE_NO_WINDOW,nullptr,nullptr,&si,&pi))fin="l'essai n'a pas pu démarrer, erreur Windows "+std::to_string(GetLastError());
  else{if(WaitForSingleObject(pi.hProcess,90000)!=WAIT_OBJECT_0){TerminateProcess(pi.hProcess,99);fin="l'essai ne répond pas après 90 secondes";}else{DWORD x;GetExitCodeProcess(pi.hProcess,&x);char t[80];snprintf(t,80,"essai terminé, code 0x%lX",x);fin=t;}CloseHandle(pi.hThread);CloseHandle(pi.hProcess);}CloseHandle(h);
  string e=lire(so);bool ok=e.find("fini")!=string::npos&&e.find("ECHEC")==string::npos&&e.find("rendu")!=string::npos;if(installe&&ok)return 0;
  OSVERSIONINFOW v={};v.dwOSVersionInfoSize=sizeof v;auto rv=(LONG(WINAPI*)(OSVERSIONINFOW*))(void*)GetProcAddress(GetModuleHandleW(L"ntdll.dll"),"RtlGetVersion");if(rv)rv(&v);
  DWORD sac=0,t=sizeof sac;RegGetValueW(HKEY_LOCAL_MACHINE,L"SYSTEM\\CurrentControlSet\\Control\\CI\\Policy",L"VerifiedAndReputablePolicyState",RRF_RT_REG_DWORD,nullptr,&sac,&t);
  string r="\xEF\xBB\xBFRapport du plugin Looks 1.5\r\n\r\nRésultat : "+string(ok?"le plugin marche sur ce PC, hors de Resolve.":"le plugin ne marche pas sur ce PC.")+"\r\n"+fin+"\r\nWindows : "+std::to_string(v.dwMajorVersion)+"."+std::to_string(v.dwMinorVersion)+"."+std::to_string(v.dwBuildNumber)
    +"\r\nSmart App Control : "+(sac==1?"activé (il bloque les plugins non signés)":sac==2?"en évaluation":"désactivé")+"\r\nDaVinci Resolve : "+version(res)+"\r\nPlugin installé : "+(GetFileAttributesW(ofx.c_str())!=INVALID_FILE_ATTRIBUTES?"oui":"non")+"\r\nListe de Resolve : "+(!connu?"ne connaît pas encore le plugin":refuse?"plugin refusé":"plugin accepté")
    +"\r\n\r\n--- Essai ---\r\n"+e+"\r\n\r\n--- Journal du plugin ---\r\n"+lire(wstring(tmp)+L"studio8-resolve.txt",6000)+"\r\n\r\n--- Liste de Resolve ---\r\n"+lignes(c,4,4000)+"\r\n\r\n--- Journal de Resolve ---\r\n"+lignes(lire(sup+L"logs\\davinci_resolve.log",4u<<20),1,6000)+"\r\n";
  wstring f=dossier(CSIDL_DESKTOPDIRECTORY)+L"\\Rapport plugin Looks.txt";HANDLE q=CreateFileW(f.c_str(),GENERIC_WRITE,0,nullptr,CREATE_ALWAYS,0,nullptr);DWORD n;if(q!=INVALID_HANDLE_VALUE){WriteFile(q,r.data(),(DWORD)r.size(),&n,nullptr);CloseHandle(q);}
  if(!installe){MessageBoxW(nullptr,ok?L"Le plugin marche sur ce PC, hors de Resolve.\n\nLe fichier « Rapport plugin Looks » est sur votre Bureau : envoyez-le si Looks ne marche pas dans Resolve.":L"Le plugin ne marche pas sur ce PC.\n\nLe fichier « Rapport plugin Looks » est sur votre Bureau : envoyez-le pour trouver la cause.",L"Sixtine Studio 8",ok?MB_ICONINFORMATION:MB_ICONWARNING);ShellExecuteW(nullptr,L"open",f.c_str(),nullptr,nullptr,SW_SHOW);}
  return ok?0:1;}
