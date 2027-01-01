// Fausse nvcuda.dll, pour essayer le chemin CUDA sans carte NVIDIA : la « mémoire de la carte » est celle du processeur, à des adresses
// brouillées (les lire sans passer par CUDA plante). Elle refuse ce que la vraie refuse. À poser à côté de hote.exe, jamais livrée.
#include <windows.h>
#include <GL/gl.h>
#include <GL/glext.h>
#include <cstdio>
#include <cstring>
#include <cstdlib>
typedef unsigned long long Ptr;const Ptr X=0x5A00000000000000ull;thread_local void*pile[8];thread_local int np=0;static int ctx,ctx2;static const void*FLUX=&ctx2;
struct Copie{size_t sx,sy;int st;const void*sh;Ptr sd;void*sa;size_t sp,dx,dy;int dt;void*dh;Ptr dd;void*da;size_t dp,w,h;};struct Res{GLuint b;GLenum c;void*a;};
static bool hors(){return getenv("CUDA_HORS")!=nullptr;}
template<class T>T gl(const char*n){return(T)(void*)wglGetProcAddress(n);}
static int non(const char*q){printf("FAUSSE CARTE : %s\n",q);fflush(stdout);return 999;}
#define E extern "C" __declspec(dllexport) int WINAPI
#define CTX if(!np)return non("pas de contexte dans ce fil")
E cuInit(unsigned){return 0;}E cuDeviceGet(int*d,int){*d=0;return 0;}E cuDeviceGetName(char*n,int l,int){strncpy(n,"Fausse carte d'essai",l);return 0;}
E cuCtxCreate_v2(void**c,unsigned,int){*c=&ctx;pile[np++]=&ctx;return 0;}
E cuCtxGetCurrent(void**c){*c=np?pile[np-1]:nullptr;return 0;}E cuCtxPushCurrent_v2(void*c){if(c!=&ctx||np>7)return non("contexte inconnu");pile[np++]=c;return 0;}E cuCtxPopCurrent_v2(void**c){CTX;*c=pile[--np];return 0;}
E cuPointerGetAttribute(void*o,int a,Ptr){if(a!=1)return 1;*(void**)o=&ctx;return 0;}
E cuMemAlloc_v2(Ptr*p,size_t n){CTX;*p=(Ptr)malloc(n)^X;return 0;}E cuMemFree_v2(Ptr p){free((void*)(p^X));return 0;}
E cuStreamCreate(void**s,unsigned){*s=(void*)FLUX;return 0;}E cuStreamSynchronize(void*s){CTX;return s&&s!=FLUX?non("file inconnue"):0;}E cuCtxSynchronize(){CTX;return 0;}
E cuMemcpy2DAsync_v2(const Copie*c,void*s){CTX;if(s&&s!=FLUX)return non("file inconnue");if(c->sp<c->w||c->dp<c->w)return non("rangées trop courtes");const char*a=c->st==1?(const char*)c->sh:(const char*)(c->sd^X);char*b=c->dt==1?(char*)c->dh:(char*)(c->dd^X);for(size_t y=0;y<c->h;y++)memcpy(b+y*c->dp,a+y*c->sp,c->w);return 0;}
E cuGraphicsGLRegisterBuffer(void**r,unsigned b,unsigned f){CTX;if(hors())return 219;if(!wglGetCurrentContext())return non("pas d'OpenGL dans ce fil");*r=new Res{b,f==1?(GLenum)GL_PIXEL_PACK_BUFFER:(GLenum)GL_PIXEL_UNPACK_BUFFER,nullptr};return 0;}
E cuGraphicsUnregisterResource(void*r){CTX;if(((Res*)r)->a)return non("tampon encore pris");delete(Res*)r;return 0;}
E cuGraphicsMapResources(unsigned,void**r,void*){CTX;Res*q=(Res*)*r;if(q->a)return non("tampon déjà pris");auto B=gl<PFNGLBINDBUFFERPROC>("glBindBuffer");B(q->c,q->b);q->a=gl<PFNGLMAPBUFFERPROC>("glMapBuffer")(q->c,GL_READ_WRITE);B(q->c,0);return q->a?0:non("tampon refusé");}
E cuGraphicsResourceGetMappedPointer_v2(Ptr*p,size_t*n,void*r){if(!((Res*)r)->a)return non("tampon pas pris");*p=(Ptr)((Res*)r)->a^X;*n=0;return 0;}
E cuGraphicsUnmapResources(unsigned,void**r,void*){CTX;Res*q=(Res*)*r;if(!q->a)return non("tampon pas pris");auto B=gl<PFNGLBINDBUFFERPROC>("glBindBuffer");B(q->c,q->b);gl<PFNGLUNMAPBUFFERPROC>("glUnmapBuffer")(q->c);B(q->c,0);q->a=nullptr;return 0;}
