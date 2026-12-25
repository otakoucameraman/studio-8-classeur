// argLut() de Looks, en C++ : même calcul, vérifié contre la version JavaScript par essais/essai.sh.
#pragma once
#include <vector>
#include <cmath>
#include <algorithm>
#include <array>
struct Courbes{std::vector<std::vector<double>> d,y,s;std::vector<double> b;double x[2]={0,1};double m[3][3]={};}; // d densités, y colorants, b support, s sensibilités du papier
struct OptArg{double exp=0,push=0,lum=0,bas=1,haut=1,dir=.3,mask=.7,neutre=.5;double rgb[3]={0,0,0};double bw[3]={0,0,0};bool aBw=false;};
typedef std::array<double,3> V3;
struct Voir{std::vector<double> y[3],w[3];
  Voir(const Courbes&c,const std::vector<std::vector<double>>&W){size_t n=W.size();for(int j=0;j<3;j++){y[j].resize(n);w[j].resize(n);for(size_t i=0;i<n;i++){y[j][i]=-2.302585093*c.y[j][i];w[j][i]=W[i][j]*std::pow(10.,-c.b[i]);}}}
  V3 operator()(double a,double c,double d)const{double p=0,q=0,s=0;for(size_t i=0,n=w[0].size();i<n;i++){double t=std::exp(a*y[0][i]+c*y[1][i]+d*y[2][i]);p+=t*w[0][i];q+=t*w[1][i];s+=t*w[2][i];}return {p,q,s};}};
inline double lire(const std::vector<double>&c,const double*X,double x){int n=(int)c.size()-1;double t=std::max(0.,std::min(n-1e-6,(x-X[0])/(X[1]-X[0])*n));int i=(int)t;return c[i]+(c[i+1]-c[i])*(t-i);}
inline double inverse(const std::vector<double>&c,const double*X,double d){double a=X[0],b=X[1];bool up=c.back()>c[0];for(int i=0;i<40;i++){double m=(a+b)/2;((lire(c,X,m)<d)==up?a:b)=m;}return (a+b)/2;}
inline double L10(double v){return std::log10(std::max(v,1e-12));}
inline std::vector<float> argLut(const Courbes&F,const Courbes&P,const std::vector<std::vector<double>>&O,bool bw,bool pos,const OptArg&o){
  const int N=33;const double LO=-8.75,HI=5.25,LN2=0.6931471805599453;
  double ex=o.exp*.30103,dev=1+.14*o.push,K=o.dir,mask=o.mask,lum=o.lum*.30103,G=pos?.11:.18,lampe=std::log(.82)/std::log(1-G),lin[N];
  for(int i=0;i<N;i++){double x=LO+(HI-LO)*i/(N-1);lin[i]=std::pow(2.,x*o.bas+(o.haut-o.bas)*.5*(std::log(1+std::exp(x/.5))-LN2));}
  std::vector<float> out((size_t)N*N*N*4);
  if(bw){const double*w=o.aBw?o.bw:F.m[0];double s=w[0]+w[1]+w[2];auto nd=[&](double e){return lire(F.d[0],F.x,e)*dev;};double h0=inverse(P.d[0],P.x,-std::log10(G)),d0=nd(ex);
    size_t q=0;for(int b=0;b<N;b++)for(int g=0;g<N;g++)for(int r=0;r<N;r++,q+=4){double e=L10((w[0]*lin[r]+w[1]*lin[g]+w[2]*lin[b])/s),v=std::pow(10.,-lire(P.d[0],P.x,h0+d0-nd(e+ex)-lum));out[q]=out[q+1]=out[q+2]=(float)v;out[q+3]=1;}
    return out;}
  Voir oeil(P,O);V3 blanc;if(pos){double m[3];for(int i=0;i<3;i++)m[i]=*std::min_element(P.d[i].begin(),P.d[i].end());blanc=oeil(m[0],m[1],m[2]);}else blanc=oeil(0,0,0);
  V3 gris={1,1,1};typedef V3 U;auto X=[](U u,U v)->U{return {u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]};};auto dot=[](U u,U v){return u[0]*v[0]+u[1]*v[1]+u[2]*v[2];};
  for(int it=0;it<30;it++){U r=oeil(gris[0],gris[1],gris[2]),J[3];for(int i=0;i<3;i++)r[i]=L10(r[i]/blanc[i])-L10(G);
    for(int k=0;k<3;k++){U g=gris;g[k]+=.01;U q=oeil(g[0],g[1],g[2]);for(int i=0;i<3;i++)J[k][i]=(L10(q[i]/blanc[i])-L10(G)-r[i])/.01;}
    U a=J[0],b=J[1],c=J[2];double de=dot(a,X(b,c));gris[0]-=dot(r,X(b,c))/de;gris[1]-=dot(a,X(r,c))/de;gris[2]-=dot(a,X(b,r))/de;}
  auto nd=[&](int l,double e){return lire(F.d[l],F.x,e);};double sens=pos?-1:1,B[3][3]={};V3 dec={0,0,0};
  Voir pap3(F,pos?O:P.s);
  if(pos)for(int l=0;l<3;l++)dec[l]=inverse(F.d[l],F.x,gris[l]);
  else{double n0[3],m[3][3];for(int l=0;l<3;l++)n0[l]=nd(l,ex)*dev;V3 r0=pap3(n0[0],n0[1],n0[2]);for(auto&v:r0)v=L10(v);
    for(int l=0;l<3;l++){double n[3]={n0[0],n0[1],n0[2]};n[l]+=.05;V3 r=pap3(n[0],n[1],n[2]);for(int j=0;j<3;j++)m[j][l]=(r0[j]-L10(r[j]))/.05;}
    for(int j=0;j<3;j++){double s=m[j][0]+m[j][1]+m[j][2];for(int l=0;l<3;l++)m[j][l]/=s;}
    double*a=m[0],*b=m[1],*c=m[2],de=a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+a[2]*(b[0]*c[1]-b[1]*c[0]);
    double I[3][3]={{b[1]*c[2]-b[2]*c[1],a[2]*c[1]-a[1]*c[2],a[1]*b[2]-a[2]*b[1]},{b[2]*c[0]-b[0]*c[2],a[0]*c[2]-a[2]*c[0],a[2]*b[0]-a[0]*b[2]},{b[0]*c[1]-b[1]*c[0],a[1]*c[0]-a[0]*c[1],a[0]*b[1]-a[1]*b[0]}};
    for(int i=0;i<3;i++)for(int j=0;j<3;j++)B[i][j]=I[i][j]/de*mask+(i==j?1-mask:0);
    double n1[3];for(int i=0;i<3;i++)n1[i]=B[i][0]*n0[0]+B[i][1]*n0[1]+B[i][2]*n0[2];V3 r1=pap3(n1[0],n1[1],n1[2]);
    for(int j=0;j<3;j++)dec[j]=inverse(P.d[j],P.x,gris[j])-L10(r1[j])-lum+o.rgb[j];}
  size_t q=0;for(int b=0;b<N;b++)for(int g=0;g<N;g++)for(int r=0;r<N;r++,q+=4){double e[3],n[3],D[3];V3 t;
    for(int l=0;l<3;l++){e[l]=L10(F.m[l][0]*lin[r]+F.m[l][1]*lin[g]+F.m[l][2]*lin[b])+ex;n[l]=nd(l,e[l]);}
    for(int l=0;l<3;l++){double s=0;for(int k=0;k<3;k++)if(k!=l)s+=nd(k,e[l])-n[k];D[l]=e[l]+K*sens*s;}
    if(pos){for(int l=0;l<3;l++)n[l]=lire(F.d[l],F.x,dec[l]+D[l]+lum+o.rgb[l]);t=oeil(n[0],n[1],n[2]);for(int j=0;j<3;j++)t[j]=blanc[j]*(1-std::pow(1-std::min(t[j]/blanc[j],1.),lampe));}
    else{for(int l=0;l<3;l++)n[l]=nd(l,D[l])*dev;t=pap3(B[0][0]*n[0]+B[0][1]*n[1]+B[0][2]*n[2],B[1][0]*n[0]+B[1][1]*n[1]+B[1][2]*n[2],B[2][0]*n[0]+B[2][1]*n[1]+B[2][2]*n[2]);
      for(int j=0;j<3;j++)n[j]=lire(P.d[j],P.x,L10(t[j])+dec[j]);t=oeil(n[0],n[1],n[2]);}
    for(int j=0;j<3;j++)out[q+j]=(float)std::max(t[j]/blanc[j],0.);out[q+3]=1;}
  double nt=o.neutre;if(nt>0){double x3[3][N],Y[N];for(int i=0;i<N;i++){size_t k=((size_t)i*N*N+i*N+i)*4;for(int j=0;j<3;j++)x3[j][i]=out[k+j];Y[i]=.2126*x3[0][i]+.7152*x3[1][i]+.0722*x3[2][i];}
    for(int j=0;j<3;j++){double*x=x3[j];for(size_t k=j;k<out.size();k+=4){double v=out[k];int a=0,b=N-1;if(v<=x[0]){out[k]=(float)(v*(1+nt*(Y[0]/std::max(x[0],1e-6)-1)));continue;}if(v>=x[b]){out[k]=(float)(v+nt*(Y[b]-x[b]));continue;}
      while(b-a>1){int m=(a+b)>>1;(x[m]<=v?a:b)=m;}double t=(v-x[a])/std::max(x[b]-x[a],1e-9);out[k]=(float)(v+nt*(Y[a]+(Y[b]-Y[a])*t-v));}}}
  return out;}
