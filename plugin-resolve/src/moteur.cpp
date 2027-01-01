#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#else
#include <mutex>
#include <condition_variable>
#include <ctime>
#include <sys/stat.h>
#include "compat.h"
#endif
#include <GL/gl.h>
#include <GL/glext.h>
#include <functional>
#include <map>
#include <cstring>
#include <cstdio>
#include "quickjs.h"
#include "moteur.h"
#include "pellicule.h"
#include "reglages.h"
#include "moteur_js.h"
#define GLF(X) X(ACTIVETEXTURE,ActiveTexture)X(ATTACHSHADER,AttachShader)X(BINDATTRIBLOCATION,BindAttribLocation)X(BINDBUFFER,BindBuffer)X(BINDFRAMEBUFFER,BindFramebuffer)X(BUFFERDATA,BufferData)\
 X(BLITFRAMEBUFFER,BlitFramebuffer)X(DELETEBUFFERS,DeleteBuffers)X(CHECKFRAMEBUFFERSTATUS,CheckFramebufferStatus)X(COMPILESHADER,CompileShader)X(CREATEPROGRAM,CreateProgram)X(CREATESHADER,CreateShader)X(DELETEFRAMEBUFFERS,DeleteFramebuffers)X(ENABLEVERTEXATTRIBARRAY,EnableVertexAttribArray)\
 X(FRAMEBUFFERTEXTURE2D,FramebufferTexture2D)X(GENBUFFERS,GenBuffers)X(GENFRAMEBUFFERS,GenFramebuffers)X(GENVERTEXARRAYS,GenVertexArrays)X(BINDVERTEXARRAY,BindVertexArray)X(GETACTIVEUNIFORM,GetActiveUniform)X(GETPROGRAMIV,GetProgramiv)X(GETPROGRAMINFOLOG,GetProgramInfoLog)\
 X(GETSHADERIV,GetShaderiv)X(GETSHADERINFOLOG,GetShaderInfoLog)X(GETUNIFORMLOCATION,GetUniformLocation)X(LINKPROGRAM,LinkProgram)X(SHADERSOURCE,ShaderSource)X(TEXIMAGE3D,TexImage3D)X(TEXSUBIMAGE3D,TexSubImage3D)\
 X(UNIFORM1F,Uniform1f)X(UNIFORM1I,Uniform1i)X(UNIFORM1FV,Uniform1fv)X(UNIFORM2FV,Uniform2fv)X(UNIFORM3FV,Uniform3fv)X(UNIFORM4FV,Uniform4fv)X(UNIFORMMATRIX3FV,UniformMatrix3fv)X(USEPROGRAM,UseProgram)X(VERTEXATTRIBPOINTER,VertexAttribPointer)
#define D(T,n) static PFNGL##T##PROC p##n;
GLF(D)
#undef D
namespace{
typedef JSValueConst A;typedef JSContext*C;
JSRuntime*rt=nullptr;C cx=nullptr;const Image*im=nullptr;std::string panneGL;
/* ---- fil de travail ---- */
#ifdef _WIN32
HWND fen=nullptr;HGLRC glc=nullptr;
HANDLE fil=nullptr,evF=nullptr,evR=nullptr;CRITICAL_SECTION cs;struct CsInit{CsInit(){InitializeCriticalSection(&cs);}}csi;const std::function<void()>*tache=nullptr;bool fin=false;
void oublierGL();
DWORD WINAPI boucle(void*){
  for(;;){DWORD r=MsgWaitForMultipleObjects(1,&evF,FALSE,INFINITE,QS_ALLINPUT);
    if(r==WAIT_OBJECT_0+1){MSG m;while(PeekMessageW(&m,nullptr,0,0,PM_REMOVE)){TranslateMessage(&m);DispatchMessageW(&m);}continue;}
    if(r!=WAIT_OBJECT_0||fin)break;try{(*tache)();}catch(...){moteur::journal("exception C++");}SetEvent(evR);}
  if(cx){JS_FreeContext(cx);JS_FreeRuntime(rt);cx=nullptr;}if(glc){oublierGL();wglMakeCurrent(nullptr,nullptr);wglDeleteContext(glc);glc=nullptr;}if(fen)DestroyWindow(fen);fen=nullptr;return 0;}
void faire(const std::function<void()>&f){EnterCriticalSection(&cs);
  if(!fil){evF=CreateEventW(nullptr,FALSE,FALSE,nullptr);evR=CreateEventW(nullptr,FALSE,FALSE,nullptr);fin=false;fil=CreateThread(nullptr,16u<<20,boucle,nullptr,STACK_SIZE_PARAM_IS_A_RESERVATION,nullptr);}
  if(fil){tache=&f;SetEvent(evF);WaitForSingleObject(evR,INFINITE);}LeaveCriticalSection(&cs);}
void arreter(){EnterCriticalSection(&cs);if(fil){fin=true;SetEvent(evF);WaitForSingleObject(fil,5000);CloseHandle(fil);CloseHandle(evF);CloseHandle(evR);fil=nullptr;panneGL.clear();}LeaveCriticalSection(&cs);}
#else
struct Relais{std::mutex un,m;std::condition_variable c;};Relais&R=*new Relais; // jamais détruit : le fil peut encore attendre quand Resolve se ferme
bool glc=false,fin=false;pthread_t*fil=nullptr;const std::function<void()>*tache=nullptr;
DWORD boucle(void*){
  {std::unique_lock<std::mutex> k(R.m);for(;;){R.c.wait(k,[]{return fin||tache;});if(fin)break;auto*t=tache;k.unlock();try{(*t)();}catch(...){moteur::journal("exception C++");}k.lock();tache=nullptr;R.c.notify_all();}}
  if(cx){JS_FreeContext(cx);JS_FreeRuntime(rt);cx=nullptr;}if(glc)mac::finContexte();glc=false;return 0;}
void faire(const std::function<void()>&f){std::lock_guard<std::mutex> u(R.un);if(!fil){fin=false;fil=filNouveau(boucle,nullptr,16u<<20);}if(!fil)return;std::unique_lock<std::mutex> k(R.m);tache=&f;R.c.notify_all();R.c.wait(k,[]{return !tache;});}
void arreter(){std::lock_guard<std::mutex> u(R.un);if(!fil)return;{std::lock_guard<std::mutex> k(R.m);fin=true;}R.c.notify_all();filFinir(fil);fil=nullptr;panneGL.clear();}
#endif
/* ---- petites aides JavaScript ---- */
int I(C c,A v){int32_t i=0;if(JS_IsBool(v))return JS_ToBool(c,v);JS_ToInt32(c,&i,v);return i;}
double F(C c,A v){double d=0;JS_ToFloat64(c,&d,v);return d;}
std::string S(C c,A v){size_t n=0;const char*p=JS_ToCStringLen(c,&n,v);std::string s=p?std::string(p,n):"";JS_FreeCString(c,p);return s;}
JSValue G(C c,A o,const char*k){return JS_GetPropertyStr(c,o,k);}
const void*octets(C c,A v,size_t&n){n=0;if(JS_IsNull(v)||JS_IsUndefined(v))return nullptr;size_t o=0,l=0,b=0;JSValue ab=JS_GetTypedArrayBuffer(c,v,&o,&l,&b);if(JS_IsException(ab)){JS_FreeValue(c,JS_GetException(c));return nullptr;}size_t t=0;uint8_t*p=JS_GetArrayBuffer(c,&t,ab);JS_FreeValue(c,ab);n=l;return p?p+o:nullptr;}
std::vector<double> nums(C c,A v){std::vector<double> r;JSValue L=G(c,v,"length");int n=JS_IsUndefined(L)?0:I(c,L);JS_FreeValue(c,L);r.resize(n);for(int i=0;i<n;i++){JSValue x=JS_GetPropertyUint32(c,v,i);r[i]=F(c,x);JS_FreeValue(c,x);}return r;}
std::vector<float> fl(C c,A v){auto d=nums(c,v);return std::vector<float>(d.begin(),d.end());}
std::vector<std::vector<double>> tab(C c,A v){std::vector<std::vector<double>> r;if(!JS_IsObject(v))return r;JSValue L=G(c,v,"length");int n=JS_IsUndefined(L)?0:I(c,L);JS_FreeValue(c,L);for(int i=0;i<n;i++){JSValue x=JS_GetPropertyUint32(c,v,i);r.push_back(nums(c,x));JS_FreeValue(c,x);}return r;}
JSValue typee(C c,JSValue ab,JSTypedArrayEnum t){JSValue a[3]={ab,JS_UNDEFINED,JS_UNDEFINED};return JS_NewTypedArray(c,3,a,t);} /* QuickJS lit toujours les trois arguments */
std::string erreurJS(){JSValue e=JS_GetException(cx);std::string s=S(cx,e);JSValue p=G(cx,e,"stack");if(!JS_IsUndefined(p))moteur::journal(s+"\n"+S(cx,p));JS_FreeValue(cx,p);JS_FreeValue(cx,e);return s.rfind("Error: ",0)==0?s.substr(7):s;}
/* ---- table des pellicules ---- */
Courbes courbes(C c,A o){Courbes r;JSValue v;v=G(c,o,"d");r.d=tab(c,v);JS_FreeValue(c,v);v=G(c,o,"y");r.y=tab(c,v);JS_FreeValue(c,v);v=G(c,o,"s");r.s=tab(c,v);JS_FreeValue(c,v);
  v=G(c,o,"b");if(JS_IsObject(v))r.b=nums(c,v);JS_FreeValue(c,v);v=G(c,o,"x");auto x=nums(c,v);if(x.size()>1){r.x[0]=x[0];r.x[1]=x[1];}JS_FreeValue(c,v);
  v=G(c,o,"m");if(JS_IsObject(v)){JSValue z=JS_GetPropertyUint32(c,v,0);if(JS_IsObject(z)){auto m=tab(c,v);for(int i=0;i<3&&i<(int)m.size();i++)for(int j=0;j<3;j++)r.m[i][j]=m[i][j];}else{auto m=nums(c,v);for(int j=0;j<3&&j<(int)m.size();j++)r.m[0][j]=m[j];}JS_FreeValue(c,z);}JS_FreeValue(c,v);return r;}
JSValue jsArg(C c,A,int,A*a){
  auto sous=[&](const char*k,const std::string&q){JSValue g=G(c,a[0],k),v=G(c,g,q.c_str());JS_FreeValue(c,g);return v;};
  std::string neg=S(c,a[1]),pap=S(c,a[2]);JSValue f=sous("neg",neg);bool pos=false,bw=false;if(JS_IsUndefined(f)){f=sous("pos",neg);pos=!JS_IsUndefined(f);if(!pos){f=sous("bw",neg);bw=true;}}
  JSValue p;if(pos)p=JS_DupValue(c,f);else if(bw)p=sous("pap","polymax");else{p=pap=="polymax"?JS_UNDEFINED:sous("pap",pap);if(JS_IsUndefined(p))p=sous("pap","endura");}
  OptArg o;auto num=[&](const char*k,double&d){JSValue v=G(c,a[3],k);if(JS_IsNumber(v))d=F(c,v);JS_FreeValue(c,v);};num("exp",o.exp);num("push",o.push);num("lum",o.lum);num("bas",o.bas);num("haut",o.haut);num("dir",o.dir);num("mask",o.mask);num("neutre",o.neutre);
  JSValue v=G(c,a[3],"rgb");if(JS_IsObject(v)){auto q=nums(c,v);for(int i=0;i<3;i++)o.rgb[i]=q[i];}JS_FreeValue(c,v);v=G(c,a[3],"bw");if(JS_IsObject(v)){auto q=nums(c,v);o.aBw=true;for(int i=0;i<3;i++)o.bw[i]=q[i];}JS_FreeValue(c,v);
  v=G(c,a[0],"o");auto oe=tab(c,v);JS_FreeValue(c,v);Courbes cf=courbes(c,f),cp=courbes(c,p);JS_FreeValue(c,f);JS_FreeValue(c,p);
  auto r=argLut(cf,cp,oe,bw,pos,o);JSValue ab=JS_NewArrayBufferCopy(c,(const uint8_t*)r.data(),r.size()*4),t=typee(c,ab,JS_TYPED_ARRAY_FLOAT32);JS_FreeValue(c,ab);return t;}
/* ---- WebGL -> OpenGL ---- */
#define FN(nom) JSValue nom(C c,A,int n,A*a)
#define NUL return JS_UNDEFINED
FN(gActive){pActiveTexture(I(c,a[0]));NUL;}
FN(gAttach){pAttachShader(I(c,a[0]),I(c,a[1]));NUL;}
FN(gBindAttr){pBindAttribLocation(I(c,a[0]),I(c,a[1]),S(c,a[2]).c_str());NUL;}
FN(gBindBuf){pBindBuffer(I(c,a[0]),I(c,a[1]));NUL;}
FN(gBindFb){pBindFramebuffer(I(c,a[0]),I(c,a[1]));NUL;}
FN(gBindTex){glBindTexture(I(c,a[0]),I(c,a[1]));NUL;}
FN(gBufData){size_t l;const void*p=octets(c,a[1],l);pBufferData(I(c,a[0]),l,p,I(c,a[2]));NUL;}
FN(gCheckFb){return JS_NewInt32(c,pCheckFramebufferStatus(I(c,a[0])));}
FN(gCompile){pCompileShader(I(c,a[0]));NUL;}
FN(gNewBuf){GLuint b;pGenBuffers(1,&b);return JS_NewInt32(c,b);}
FN(gNewFb){GLuint b;pGenFramebuffers(1,&b);return JS_NewInt32(c,b);}
FN(gNewProg){return JS_NewInt32(c,pCreateProgram());}
FN(gNewSh){return JS_NewInt32(c,pCreateShader(I(c,a[0])));}
FN(gNewTex){GLuint b;glGenTextures(1,&b);return JS_NewInt32(c,b);}
FN(gDelFb){GLuint b=I(c,a[0]);pDeleteFramebuffers(1,&b);NUL;}
FN(gDelTex){GLuint b=I(c,a[0]);glDeleteTextures(1,&b);NUL;}
FN(gDisable){glDisable(I(c,a[0]));NUL;}
FN(gDraw){glDrawArrays(I(c,a[0]),I(c,a[1]),I(c,a[2]));NUL;}
FN(gEnVert){pEnableVertexAttribArray(I(c,a[0]));NUL;}
FN(gFbTex){pFramebufferTexture2D(I(c,a[0]),I(c,a[1]),I(c,a[2]),I(c,a[3]),I(c,a[4]));NUL;}
FN(gActU){char b[256];GLint z=0;GLenum t=0;pGetActiveUniform(I(c,a[0]),I(c,a[1]),256,nullptr,&z,&t,b);JSValue o=JS_NewObject(c);JS_SetPropertyStr(c,o,"name",JS_NewString(c,b));JS_SetPropertyStr(c,o,"type",JS_NewInt32(c,t));JS_SetPropertyStr(c,o,"size",JS_NewInt32(c,z));return o;}
FN(gErr){return JS_NewInt32(c,glGetError());}
FN(gExt){return JS_NewBool(c,1);}
FN(gParam){GLint v=0;glGetIntegerv(I(c,a[0]),&v);return JS_NewInt32(c,v);}
FN(gProgLog){char b[4096]="";pGetProgramInfoLog(I(c,a[0]),4096,nullptr,b);return JS_NewString(c,b);}
FN(gShLog){char b[4096]="";pGetShaderInfoLog(I(c,a[0]),4096,nullptr,b);return JS_NewString(c,b);}
FN(gProgP){GLint v=0;pGetProgramiv(I(c,a[0]),I(c,a[1]),&v);return JS_NewInt32(c,v);}
FN(gShP){GLint v=0;pGetShaderiv(I(c,a[0]),I(c,a[1]),&v);return JS_NewInt32(c,v);}
FN(gULoc){return JS_NewInt32(c,pGetUniformLocation(I(c,a[0]),S(c,a[1]).c_str()));}
FN(gLink){pLinkProgram(I(c,a[0]));NUL;}
FN(gStorei){glPixelStorei(I(c,a[0]),I(c,a[1]));NUL;}
FN(gRead){size_t l;void*p=(void*)octets(c,a[6],l);if(p)glReadPixels(I(c,a[0]),I(c,a[1]),I(c,a[2]),I(c,a[3]),I(c,a[4]),I(c,a[5]),p);NUL;}
FN(gSrc){std::string s=S(c,a[1]);const std::string es="#version 300 es";if(s.rfind(es,0)==0)s="#version 330 core"+s.substr(es.size());for(size_t i;(i=s.find("precision "))!=std::string::npos;)s.erase(i,s.find(';',i)+1-i); /* propre à WebGL */const char*p=s.c_str();pShaderSource(I(c,a[0]),1,&p,nullptr);NUL;}
FN(gTexP){glTexParameteri(I(c,a[0]),I(c,a[1]),I(c,a[2]));NUL;}
GLenum base(int f){return f==GL_R8?GL_RED:f==GL_RGB16F?GL_RGB:GL_RGBA;}
FN(gStor2){int f=I(c,a[2]);glTexImage2D(GL_TEXTURE_2D,0,f,I(c,a[3]),I(c,a[4]),0,base(f),GL_FLOAT,nullptr);glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAX_LEVEL,0);NUL;}
FN(gStor3){int f=I(c,a[2]);pTexImage3D(GL_TEXTURE_3D,0,f,I(c,a[3]),I(c,a[4]),I(c,a[5]),0,base(f),GL_FLOAT,nullptr);glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_MAX_LEVEL,0);NUL;}
FN(gSub2){size_t l;const void*p=octets(c,a[8],l);if(p)glTexSubImage2D(I(c,a[0]),0,I(c,a[2]),I(c,a[3]),I(c,a[4]),I(c,a[5]),I(c,a[6]),I(c,a[7]),p);NUL;}
FN(gSub3){size_t l;const void*p=octets(c,a[10],l);if(p)pTexSubImage3D(I(c,a[0]),0,I(c,a[2]),I(c,a[3]),I(c,a[4]),I(c,a[5]),I(c,a[6]),I(c,a[7]),I(c,a[8]),I(c,a[9]),p);NUL;}
FN(gU1f){pUniform1f(I(c,a[0]),(float)F(c,a[1]));NUL;}
FN(gU1i){pUniform1i(I(c,a[0]),I(c,a[1]));NUL;}
FN(gU1fv){auto v=fl(c,a[1]);pUniform1fv(I(c,a[0]),(int)v.size(),v.data());NUL;}
FN(gU2fv){auto v=fl(c,a[1]);pUniform2fv(I(c,a[0]),(int)v.size()/2,v.data());NUL;}
FN(gU3fv){auto v=fl(c,a[1]);pUniform3fv(I(c,a[0]),(int)v.size()/3,v.data());NUL;}
FN(gU4fv){auto v=fl(c,a[1]);pUniform4fv(I(c,a[0]),(int)v.size()/4,v.data());NUL;}
FN(gUM3){auto v=fl(c,a[2]);pUniformMatrix3fv(I(c,a[0]),(int)v.size()/9,GL_FALSE,v.data());NUL;}
FN(gUse){pUseProgram(I(c,a[0]));NUL;}
FN(gVert){pVertexAttribPointer(I(c,a[0]),I(c,a[1]),I(c,a[2]),GL_FALSE,I(c,a[4]),nullptr);NUL;}
FN(gView){glViewport(I(c,a[0]),I(c,a[1]),I(c,a[2]),I(c,a[3]));NUL;}
/* ---- image de Resolve ---- */
/* Copies réduites de la source, gardées sur la carte pour la fenêtre de Looks (trois au plus) */
struct Garde{GLuint t=0;int w=0,h=0;}gardes[3];GLuint fbG[2]={0,0};
struct Fbo{GLint l=0,d=0;Fbo(){glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING,&l);glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING,&d);if(!fbG[0])pGenFramebuffers(2,fbG);}~Fbo(){pBindFramebuffer(GL_READ_FRAMEBUFFER,l);pBindFramebuffer(GL_DRAW_FRAMEBUFFER,d);}};
void garderGL(GLuint t){Garde&g=gardes[im->garde];if(!g.t)glGenTextures(1,&g.t);const int p=im->w/im->gw;
  if(g.w!=im->gw||g.h!=im->gh){g.w=im->gw;g.h=im->gh;glBindTexture(GL_TEXTURE_2D,g.t);glTexImage2D(GL_TEXTURE_2D,0,GL_RGBA16F,g.w,g.h,0,GL_RGBA,GL_FLOAT,nullptr);glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAX_LEVEL,0);glBindTexture(GL_TEXTURE_2D,t);}
  Fbo f;pBindFramebuffer(GL_READ_FRAMEBUFFER,fbG[0]);pFramebufferTexture2D(GL_READ_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,t,0);pBindFramebuffer(GL_DRAW_FRAMEBUFFER,fbG[1]);pFramebufferTexture2D(GL_DRAW_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,g.t,0);
  pBlitFramebuffer(0,0,g.w*p,g.h*p,0,0,g.w,g.h,GL_COLOR_BUFFER_BIT,GL_NEAREST);}
#ifdef _WIN32
}
#include "cuda.h"
namespace{
#define CUDA_PASSE(i) if(im->ctx){if(int r=cuda::passer(*im,i))return JS_ThrowInternalError(c,"CUDA a refusé l'image (erreur %d)",r);}else
#else
#define CUDA_PASSE(i)
#endif
FN(nEnvoi){glBindTexture(GL_TEXTURE_2D,I(c,a[0]));
  CUDA_PASSE(0)
  if(im->srcRow>0&&im->srcRow%16==0){glPixelStorei(GL_UNPACK_ROW_LENGTH,(int)(im->srcRow/16));glTexSubImage2D(GL_TEXTURE_2D,0,0,0,im->w,im->h,GL_RGBA,GL_FLOAT,im->src);glPixelStorei(GL_UNPACK_ROW_LENGTH,0);}
  else for(int y=0;y<im->h;y++)glTexSubImage2D(GL_TEXTURE_2D,0,0,y,im->w,1,GL_RGBA,GL_FLOAT,(const char*)im->src+y*im->srcRow);
  if(im->garde>=0)garderGL(I(c,a[0]));NUL;}
FN(nRetour){CUDA_PASSE(1) glReadPixels(0,0,im->w,im->h,GL_RGBA,GL_FLOAT,im->dst);NUL;}
FN(nLog){std::string s;for(int i=0;i<n;i++)s+=S(c,a[i])+" ";moteur::journal(s);NUL;}
struct Fn{const char*n;JSCFunction*f;int l;};
const Fn GLJS[]={{"activeTexture",gActive,1},{"attachShader",gAttach,2},{"bindAttribLocation",gBindAttr,3},{"bindBuffer",gBindBuf,2},{"bindFramebuffer",gBindFb,2},{"bindTexture",gBindTex,2},{"bufferData",gBufData,3},{"checkFramebufferStatus",gCheckFb,1},{"compileShader",gCompile,1},{"createBuffer",gNewBuf,0},{"createFramebuffer",gNewFb,0},{"createProgram",gNewProg,0},{"createShader",gNewSh,1},{"createTexture",gNewTex,0},{"deleteFramebuffer",gDelFb,1},{"deleteTexture",gDelTex,1},{"disable",gDisable,1},{"drawArrays",gDraw,3},{"enableVertexAttribArray",gEnVert,1},{"framebufferTexture2D",gFbTex,5},{"getActiveUniform",gActU,2},{"getError",gErr,0},{"getExtension",gExt,1},{"getParameter",gParam,1},{"getProgramInfoLog",gProgLog,1},{"getProgramParameter",gProgP,2},{"getShaderInfoLog",gShLog,1},{"getShaderParameter",gShP,2},{"getUniformLocation",gULoc,2},{"linkProgram",gLink,1},{"pixelStorei",gStorei,2},{"readPixels",gRead,7},{"shaderSource",gSrc,2},{"texParameteri",gTexP,3},{"texStorage2D",gStor2,5},{"texStorage3D",gStor3,6},{"texSubImage2D",gSub2,9},{"texSubImage3D",gSub3,11},{"uniform1f",gU1f,2},{"uniform1i",gU1i,2},{"uniform1fv",gU1fv,2},{"uniform2fv",gU2fv,2},{"uniform3fv",gU3fv,2},{"uniform4fv",gU4fv,2},{"uniformMatrix3fv",gUM3,3},{"useProgram",gUse,1},{"vertexAttribPointer",gVert,6},{"viewport",gView,4}};
#define K(n) {#n,GL_##n}
const struct{const char*n;int v;}CST[]={K(ACTIVE_UNIFORMS),K(ARRAY_BUFFER),K(BLEND),K(BOOL),K(CLAMP_TO_EDGE),K(COLOR_ATTACHMENT0),K(COMPILE_STATUS),K(DEPTH_TEST),K(FLOAT),K(FLOAT_MAT3),K(FLOAT_VEC2),K(FLOAT_VEC3),K(FLOAT_VEC4),K(FRAGMENT_SHADER),K(FRAMEBUFFER),K(FRAMEBUFFER_COMPLETE),K(HALF_FLOAT),K(INT),K(LINEAR),K(LINK_STATUS),K(MAX_TEXTURE_SIZE),K(NEAREST),K(OUT_OF_MEMORY),K(PACK_ALIGNMENT),K(R8),K(RED),K(RGB),K(RGB16F),K(RGBA),K(RGBA16F),K(RGBA32F),K(RGBA8),K(SAMPLER_2D),K(SAMPLER_3D),K(STATIC_DRAW),K(TEXTURE0),K(TEXTURE_2D),K(TEXTURE_3D),K(TEXTURE_MAG_FILTER),K(TEXTURE_MIN_FILTER),K(TEXTURE_WRAP_R),K(TEXTURE_WRAP_S),K(TEXTURE_WRAP_T),K(TRIANGLES),K(UNPACK_ALIGNMENT),K(UNSIGNED_BYTE),K(VERTEX_SHADER)};
std::string demarrerGL(){
#ifdef _WIN32
  WNDCLASSW wc={};wc.style=CS_OWNDC;wc.lpfnWndProc=DefWindowProcW;wc.hInstance=GetModuleHandleW(nullptr);wc.lpszClassName=L"SixtineStudio8Looks";RegisterClassW(&wc);
  fen=CreateWindowExW(0,wc.lpszClassName,L"",WS_POPUP,0,0,16,16,nullptr,nullptr,wc.hInstance,nullptr);if(!fen)return "fenêtre OpenGL refusée par Windows";
  HDC dc=GetDC(fen);PIXELFORMATDESCRIPTOR pf={};pf.nSize=sizeof pf;pf.nVersion=1;pf.dwFlags=PFD_DRAW_TO_WINDOW|PFD_SUPPORT_OPENGL;pf.iPixelType=PFD_TYPE_RGBA;pf.cColorBits=32;
  if(!SetPixelFormat(dc,ChoosePixelFormat(dc,&pf),&pf))return "OpenGL indisponible";HGLRC t=wglCreateContext(dc);if(!t||!wglMakeCurrent(dc,t))return "OpenGL indisponible";
  typedef HGLRC(WINAPI*CA)(HDC,HGLRC,const int*);CA ca=(CA)(void*)wglGetProcAddress("wglCreateContextAttribsARB");const int at[]={0x2091,3,0x2092,3,0x9126,1,0};
  glc=ca?ca(dc,nullptr,at):nullptr;wglMakeCurrent(nullptr,nullptr);wglDeleteContext(t);if(!glc||!wglMakeCurrent(dc,glc)){glc=nullptr;return "la carte graphique n'offre pas OpenGL 3.3 : mettez son pilote à jour";}
#define FGL(n) (void*)wglGetProcAddress(n)
#else
  const std::string e=mac::contexte();if(!e.empty())return e;glc=true;
#define FGL(n) mac::fonction(n)
#endif
#define X(T,n) p##n=(PFNGL##T##PROC)FGL("gl" #n);if(!p##n)return "fonction OpenGL absente : " #n;
  GLF(X)
#undef X
  GLuint va;pGenVertexArrays(1,&va);pBindVertexArray(va);moteur::journal(std::string("carte : ")+(const char*)glGetString(GL_RENDERER)+" / "+(const char*)glGetString(GL_VERSION));return "";}
bool demarrerJS(std::string&err){if(cx)return true;rt=JS_NewRuntime();JS_SetMaxStackSize(rt,12u<<20);cx=JS_NewContext(rt);
  JSValue g=JS_GetGlobalObject(cx),N=JS_NewObject(cx),gl=JS_NewObject(cx),co=JS_NewObject(cx);
  for(auto&f:GLJS)JS_SetPropertyStr(cx,gl,f.n,JS_NewCFunction(cx,f.f,f.n,f.l));for(auto&k:CST)JS_SetPropertyStr(cx,gl,k.n,JS_NewInt32(cx,k.v));
  JS_SetPropertyStr(cx,N,"gl",gl);JS_SetPropertyStr(cx,N,"argLut",JS_NewCFunction(cx,jsArg,"argLut",4));JS_SetPropertyStr(cx,N,"envoi",JS_NewCFunction(cx,nEnvoi,"envoi",1));JS_SetPropertyStr(cx,N,"retour",JS_NewCFunction(cx,nRetour,"retour",0));
  for(const char*k:{"log","warn","error"})JS_SetPropertyStr(cx,co,k,JS_NewCFunction(cx,nLog,k,1));JS_SetPropertyStr(cx,g,"console",co);JS_SetPropertyStr(cx,g,"N",N);JS_FreeValue(cx,g);
  JSValue r=JS_Eval(cx,(const char*)MOTEUR_JS,MOTEUR_JS_N,"moteur.js",JS_EVAL_TYPE_GLOBAL);if(JS_IsException(r)){err=erreurJS();JS_FreeContext(cx);JS_FreeRuntime(rt);cx=nullptr;return false;}JS_FreeValue(cx,r);return true;}
/* Appelle S8.nom(args) ; vals (s'il est donné) est un tableau partagé dans les deux sens */
bool appel(const char*nom,std::vector<double>*v,int posV,std::vector<JSValue> a,const std::function<void(A)>&res,std::string&err){
  JSValue g=JS_GetGlobalObject(cx),s8=G(cx,g,"S8"),f=G(cx,s8,nom),ta=JS_UNDEFINED;
  if(v){JSValue ab=JS_NewArrayBufferCopy(cx,(const uint8_t*)v->data(),v->size()*8);ta=typee(cx,ab,JS_TYPED_ARRAY_FLOAT64);JS_FreeValue(cx,ab);a.insert(a.begin()+posV,JS_DupValue(cx,ta));}
  JSValue r=JS_Call(cx,f,s8,(int)a.size(),a.data());bool ok=!JS_IsException(r);if(!ok)err=erreurJS();else{if(res)res(r);if(v){size_t n;const void*p=octets(cx,ta,n);if(p)memcpy(v->data(),p,std::min(n,v->size()*8));}}
  JS_FreeValue(cx,r);for(auto&x:a)JS_FreeValue(cx,x);JS_FreeValue(cx,ta);JS_FreeValue(cx,f);JS_FreeValue(cx,s8);JS_FreeValue(cx,g);return ok;}
#ifdef _WIN32
void oublierGL(){cuda::ponts.clear();for(auto&g:gardes)g=Garde();fbG[0]=fbG[1]=0;} // le contexte OpenGL s'en va avec ses objets
#endif
JSValue T(const std::string&s){return JS_NewStringLen(cx,s.data(),s.size());}
}
namespace moteur{
#ifdef _WIN32
void journal(const std::string&s){wchar_t d[MAX_PATH+40];DWORD n=GetTempPathW(MAX_PATH,d);if(!n)return;wcscpy(d+n,L"studio8-resolve.txt");WIN32_FILE_ATTRIBUTE_DATA q;bool gros=GetFileAttributesExW(d,GetFileExInfoStandard,&q)&&q.nFileSizeLow>200000;FILE*f=_wfopen(d,gros?L"w":L"a");if(f){SYSTEMTIME h;GetLocalTime(&h);fprintf(f,"%02d/%02d %02d:%02d:%02d  %s\n",h.wDay,h.wMonth,h.wHour,h.wMinute,h.wSecond,s.c_str());fclose(f);}}
#else
void journal(const std::string&s){const std::string d=mac::fichierJournal();struct stat q;bool gros=!stat(d.c_str(),&q)&&q.st_size>200000;FILE*f=fopen(d.c_str(),gros?"w":"a");if(f){time_t t=time(nullptr);tm h;localtime_r(&t,&h);fprintf(f,"%02d/%02d %02d:%02d:%02d  %s\n",h.tm_mday,h.tm_mon+1,h.tm_hour,h.tm_min,h.tm_sec,s.c_str());fclose(f);}}
#endif
static bool calcul(const char*nom,const std::vector<double>&v,const std::string*b,const Image&i,std::string&err){bool ok=false;faire([&]{
  if(!demarrerJS(err))return;
  if(!glc&&panneGL.empty()){panneGL=demarrerGL();if(panneGL.empty())appel("init",nullptr,0,{},nullptr,panneGL);if(!panneGL.empty())journal(panneGL);}
  if(!panneGL.empty()){err=panneGL;return;}
#ifdef _WIN32
  struct Actif{void*c;~Actif(){void*x;if(c)cuda::pCtxPop(&x);}}actif{i.ctx};if(i.ctx)if(int r=cuda::pCtxPush(i.ctx)){actif.c=nullptr;err="CUDA ne répond pas (erreur "+std::to_string(r)+")";return;}
#endif
  while(glGetError()){}im=&i;auto w=v;std::vector<JSValue> a;if(b)a={T(*b)};a.push_back(JS_NewInt32(cx,i.w));a.push_back(JS_NewInt32(cx,i.h));if(b){a.push_back(JS_NewFloat64(cx,i.temps));a.push_back(JS_NewFloat64(cx,i.fps));}
  DWORD t0=GetTickCount();ok=appel(nom,&w,0,a,nullptr,err);im=nullptr;JS_RunGC(rt);static bool vu=false;if(ok&&!vu){vu=true;journal("première image "+std::to_string(i.w)+"x"+std::to_string(i.h)+" : "+std::to_string(GetTickCount()-t0)+" ms");}});return ok;}
void*contexteCuda(const void*p){void*c=nullptr;
#ifdef _WIN32
  if(cuda::charger()&&(cuda::pCtxGetCurrent(&c)||!c)&&cuda::pPtrAttr(&c,1,(cuda::Ptr)p))c=nullptr;
#endif
  (void)p;return c;}
bool relire(int k,int w,int h,std::vector<float>&px){bool ok=false;faire([&]{const Garde&g=gardes[k];if(!glc||!g.t||g.w!=w||g.h!=h)return;px.resize((size_t)w*h*4);Fbo f;pBindFramebuffer(GL_READ_FRAMEBUFFER,fbG[0]);pFramebufferTexture2D(GL_READ_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,g.t,0);glReadPixels(0,0,w,h,GL_RGBA,GL_FLOAT,px.data());ok=true;});return ok;}
bool image(const std::vector<double>&v,const std::string&b,const Image&i,std::string&err){return calcul("image",v,&b,i,err);}
bool source(const std::vector<double>&v,const Image&i,std::string&err){return calcul("source",v,nullptr,i,err);}
static bool simple(const char*n,std::vector<double>&v,int pos,int arg,std::string&err){bool ok=false;faire([&]{if(!demarrerJS(err))return;std::vector<JSValue> a;if(pos)a.push_back(JS_NewInt32(cx,arg));ok=appel(n,&v,pos,a,nullptr,err);});return ok;}
bool look(int i,std::vector<double>&v,std::string&err){return simple("look",v,1,i,err);}
bool neutre(std::vector<double>&v,std::string&err){return simple("neutre",v,0,0,err);}
bool objectif(std::vector<double>&v,std::string&err){return simple("objectif",v,0,0,err);}
bool lire(const std::string&t,std::vector<double>&v,std::string&b,std::string&m){bool ok=false;faire([&]{if(!demarrerJS(m))return;ok=appel("lire",&v,1,{T(t)},[&](A r){JSValue x=G(cx,r,"b");b=S(cx,x);JS_FreeValue(cx,x);x=G(cx,r,"m");m=S(cx,x);JS_FreeValue(cx,x);},m);});return ok;}
bool ecrire(const std::vector<double>&v,const std::string&b,std::string&t){bool ok=false;auto w=v;faire([&]{if(!demarrerJS(t))return;ok=appel("ecrire",&w,0,{T(b)},[&](A r){t=S(cx,r);},t);});return ok;}
void fermer(){arreter();}
}
