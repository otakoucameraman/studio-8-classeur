// Moteur de Looks dans un fil à lui : QuickJS exécute moteur.js, OpenGL fait l'image.
#pragma once
#include <string>
#include <vector>
struct Image{const float*src;ptrdiff_t srcRow;float*dst;int w,h;double temps,fps; // rangées de bas en haut, RVBA flottant, dst serré
  void*ctx=nullptr,*flux=nullptr;ptrdiff_t dstRow=0;int garde=-1,gw=0,gh=0;};       // ctx : src et dst sont des adresses CUDA. garde : où la carte garde une copie de gw x gh pour la fenêtre
namespace moteur{
  bool image(const std::vector<double>&v,const std::string&blob,const Image&im,std::string&err);
  bool source(const std::vector<double>&v,const Image&im,std::string&err); // l'image du plan, caméra décodée, linéaire, sans look
  void*contexteCuda(const void*image);                                            // celui du fil appelant, ou nul
  bool relire(int garde,int w,int h,std::vector<float>&px);                       // une copie gardée sur la carte
  // look, neutre, lire, objectif : remplit v ; « blob » reçoit le look complet (nœuds compris)
  bool look(int i,std::vector<double>&v,std::string&err);
  bool neutre(std::vector<double>&v,std::string&err);
  bool lire(const std::string&texte,std::vector<double>&v,std::string&blob,std::string&message);
  bool ecrire(const std::vector<double>&v,const std::string&blob,std::string&texte);
  bool objectif(std::vector<double>&v,std::string&err);
  void fermer();
  void journal(const std::string&s);
}
