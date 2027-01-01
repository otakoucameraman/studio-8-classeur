// Resolve en mode CUDA (cartes NVIDIA) : l'image arrive et repart dans la mémoire de la carte. Un tampon partagé entre CUDA et
// OpenGL fait le pont, sans passer par le processeur. Inclus par moteur.cpp ; tout se passe dans le fil d'OpenGL.
// nvcuda.dll vient avec le pilote NVIDIA : sans elle, Resolve n'est pas en CUDA et rien d'ici ne sert.
#pragma once
namespace cuda{
typedef unsigned long long Ptr;typedef int R;
struct Copie{size_t sx,sy;int st;const void*sh;Ptr sd;void*sa;size_t sp,dx,dy;int dt;void*dh;Ptr dd;void*da;size_t dp,w,h;}; // CUDA_MEMCPY2D ; st, dt : 1 processeur, 2 carte
#define CUF(X) X(CtxGetCurrent,"cuCtxGetCurrent",(void**))X(CtxPush,"cuCtxPushCurrent_v2",(void*))X(CtxPop,"cuCtxPopCurrent_v2",(void**))X(PtrAttr,"cuPointerGetAttribute",(void*,int,Ptr))\
 X(Copier,"cuMemcpy2DAsync_v2",(const Copie*,void*))X(Attendre,"cuStreamSynchronize",(void*))X(Inscrire,"cuGraphicsGLRegisterBuffer",(void**,unsigned,unsigned))X(Oublier,"cuGraphicsUnregisterResource",(void*))\
 X(Prendre,"cuGraphicsMapResources",(unsigned,void**,void*))X(Rendre,"cuGraphicsUnmapResources",(unsigned,void**,void*))X(Adresse,"cuGraphicsResourceGetMappedPointer_v2",(Ptr*,size_t*,void*))
#define D(n,s,a) static R(WINAPI*p##n)a=nullptr;
CUF(D)
#undef D
static bool charger(){static const bool ok=[]{HMODULE m=LoadLibraryW(L"nvcuda.dll");if(!m)return false;
#define X(n,s,a) p##n=(R(WINAPI*)a)(void*)GetProcAddress(m,s);if(!p##n){moteur::journal("CUDA : fonction absente, " s);return false;}
  CUF(X)
#undef X
  return true;}();return ok;}
/* Un pont par contexte : tampons d'entrée et de sortie, agrandis au besoin */
struct Pont{GLuint b[2]={0,0};void*r[2]={nullptr,nullptr};size_t place=0;bool hors=false,dit=false;}; // hors : OpenGL est sur une autre carte, l'image fait le tour par la mémoire ordinaire
static std::map<void*,Pont> ponts;static std::vector<float> tour;
static void defaire(Pont&p){for(int i=0;i<2;i++){if(p.r[i])pOublier(p.r[i]);p.r[i]=nullptr;}if(p.b[0])pDeleteBuffers(2,p.b);p.b[0]=p.b[1]=0;p.place=0;}
static R preparer(Pont&p,size_t n){if(p.place>=n)return 0;defaire(p);pGenBuffers(2,p.b);
  for(int i=0;i<2;i++){const GLenum c=i?GL_PIXEL_PACK_BUFFER:GL_PIXEL_UNPACK_BUFFER;pBindBuffer(c,p.b[i]);pBufferData(c,(GLsizeiptr)n,nullptr,i?GL_STREAM_READ:GL_STREAM_DRAW);pBindBuffer(c,0);R r=pInscrire(&p.r[i],p.b[i],i?1:2);if(r){p.r[i]=nullptr;defaire(p);return r;}}
  p.place=n;return 0;}
/* Entre l'image de Resolve et le tampon (i : 0 entrée, 1 sortie) */
static R copier(const Image&m,int i,Ptr t,void*h){Copie c={};const size_t l=(size_t)m.w*16;c.w=l;c.h=m.h;
  if(i){c.st=h?1:2;c.sh=h;c.sd=t;c.sp=l;c.dt=2;c.dd=(Ptr)m.dst;c.dp=m.dstRow;}else{c.st=2;c.sd=(Ptr)m.src;c.sp=m.srcRow;c.dt=h?1:2;c.dh=h;c.dd=t;c.dp=l;}return pCopier(&c,m.flux);}
static R traverser(const Image&m,Pont&p,int i){R r=pPrendre(1,&p.r[i],m.flux);if(r)return r;Ptr a=0;size_t n=0;r=pAdresse(&a,&n,p.r[i]);if(!r)r=copier(m,i,a,nullptr);R z=pRendre(1,&p.r[i],m.flux);return r?r:z;}
static void pixels(const Image&m,int i,void*h){if(i)glReadPixels(0,0,m.w,m.h,GL_RGBA,GL_FLOAT,h);else glTexSubImage2D(GL_TEXTURE_2D,0,0,0,m.w,m.h,GL_RGBA,GL_FLOAT,h);}
/* rend 0, ou le numéro d'erreur de CUDA */
static R passer(const Image&m,int i){Pont&p=ponts[m.ctx];const size_t n=(size_t)m.w*m.h*16;const GLenum c=i?GL_PIXEL_PACK_BUFFER:GL_PIXEL_UNPACK_BUFFER;
  for(int k=0;k<2&&!p.hors;k++){R r=preparer(p,n); // deux essais : Resolve a pu refaire son contexte
    if(!r){if(i){pBindBuffer(c,p.b[i]);pixels(m,i,nullptr);pBindBuffer(c,0);}r=traverser(m,p,i);if(!r&&!i){pBindBuffer(c,p.b[i]);pixels(m,i,nullptr);pBindBuffer(c,0);}}
    if(!r){if(!p.dit){p.dit=true;moteur::journal("CUDA : l'image reste sur la carte graphique");}return i&&!m.flux?pAttendre(nullptr):0;}
    defaire(p);if(k){p.hors=true;moteur::journal("CUDA : pas de pont direct avec OpenGL (erreur "+std::to_string(r)+"), l'image passe par la mémoire ordinaire. Si la carte écrite plus haut n'est pas la NVIDIA : Paramètres de Windows, Écran, Graphiques, Resolve, Hautes performances.");}}
  tour.resize(n/4);if(i)pixels(m,1,tour.data());R r=copier(m,i,0,tour.data());if(!r)r=pAttendre(m.flux);if(!r&&!i)pixels(m,0,tour.data());return r;}
}
