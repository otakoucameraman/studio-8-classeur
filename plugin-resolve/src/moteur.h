// Moteur de Looks dans un fil à lui : QuickJS exécute moteur.js, OpenGL fait l'image.
#pragma once
#include <string>
#include <vector>
struct Image{const float*src;ptrdiff_t srcRow;float*dst;int w,h;double temps,fps;}; // rangées de bas en haut, RVBA flottant, dst serré
namespace moteur{
  bool image(const std::vector<double>&v,const std::string&blob,const Image&im,std::string&err);
  bool source(const std::vector<double>&v,const Image&im,std::string&err); // l'image du plan, caméra décodée, linéaire, sans look
  // look, neutre, lire, objectif : remplit v ; « blob » reçoit le look complet (nœuds compris)
  bool look(int i,std::vector<double>&v,std::string&err);
  bool neutre(std::vector<double>&v,std::string&err);
  bool lire(const std::string&texte,std::vector<double>&v,std::string&blob,std::string&message);
  bool ecrire(const std::vector<double>&v,const std::string&blob,std::string&texte);
  bool objectif(std::vector<double>&v,std::string&err);
  bool actifs(const std::vector<double>&v,std::vector<char>&a);
  void fermer();
  void journal(const std::string&s);
}
