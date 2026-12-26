// La vraie interface de Looks, ouverte depuis Resolve dans une fenêtre à elle.
#pragma once
#include <string>
#include <vector>
namespace fenetre{
  void garder(const float*src,ptrdiff_t rangee,int w,int h,const std::vector<double>&v);   // dernière image reçue de Resolve (« v » : ses réglages)
  bool source(const std::vector<double>&v,std::vector<float>&px,int&w,int&h);               // la plus proche de l'effet ouvert ; faux si Resolve n'a encore rien calculé
  // Ouvre Looks et attend. Rend le look choisi (JSON), ou rien si l'utilisateur annule. err : ce qui a empêché l'ouverture.
  std::string ouvrir(const std::string&look,const std::vector<float>&lin,int w,int h,std::string&err);
}
