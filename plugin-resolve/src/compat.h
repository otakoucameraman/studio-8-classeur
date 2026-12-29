// Hors de Windows (Mac, et Linux pour les essais) : les quelques appels de Windows dont le plugin se sert, et ce que mac.cpp fournit.
#pragma once
#ifndef _WIN32
#include <pthread.h>
#include <unistd.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <chrono>
#include <functional>
#include <string>
typedef unsigned DWORD;typedef int SOCKET;typedef void*HANDLE;
#define WINAPI
const SOCKET INVALID_SOCKET=-1;const int SD_SEND=SHUT_WR,SD_BOTH=SHUT_RDWR;
inline int closesocket(SOCKET s){return close(s);}
inline DWORD GetTickCount(){return (DWORD)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();}
/* Un fil avec sa taille de pile (0 : celle du système). nul : refusé */
struct FilDebut{DWORD(*f)(void*);void*a;};
inline void*filEntree(void*p){FilDebut d=*(FilDebut*)p;delete(FilDebut*)p;d.f(d.a);return nullptr;}
inline pthread_t*filNouveau(DWORD(*f)(void*),void*a,size_t pile=0){pthread_attr_t at;pthread_attr_init(&at);if(pile)pthread_attr_setstacksize(&at,pile);auto*t=new pthread_t;auto*d=new FilDebut{f,a};int r=pthread_create(t,&at,filEntree,d);pthread_attr_destroy(&at);if(r){delete t;delete d;return nullptr;}return t;}
inline void filFinir(pthread_t*t){pthread_join(*t,nullptr);delete t;}
inline void filLacher(pthread_t*t){pthread_detach(*t);delete t;}
namespace mac{
  void dire(const std::string&s);
  std::string pressePapiers();bool versPresse(const std::string&t);
  bool choisir(std::string&chemin);                       // un fichier .json ; faux si l'utilisateur annule
  bool lancer(const std::string&url);                     // Looks dans une fenêtre sans barre d'adresse, ou dans le navigateur habituel
  void refermer();                                        // cette fenêtre, si elle est restée ouverte
  int attendre(const std::function<int()>&etat);          // etat() : -1 on attend encore ; sinon la réponse. 0 si l'utilisateur annule
  std::string contexte();void finContexte();              // OpenGL sans fenêtre, dans le fil appelant ; rend l'erreur
  void*fonction(const char*nom);                          // une fonction OpenGL
  std::string fichierJournal();
}
#endif
