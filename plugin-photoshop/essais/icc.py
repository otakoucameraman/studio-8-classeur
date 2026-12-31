# Relit avec littlecms le profil envoyé à Photoshop (lut.icc, laissé par essai.mjs).  Usage : python3 essais/icc.py <lut.icc>
import ctypes,glob,sys,struct,PIL,os
so=[*glob.glob(os.path.join(os.path.dirname(PIL.__file__),'..','pillow.libs','liblcms2*')),*glob.glob('/usr/lib/x86_64-linux-gnu/liblcms2*')][0]
L=ctypes.CDLL(so);V=ctypes.c_void_p
L.cmsOpenProfileFromMem.restype=V;L.cmsOpenProfileFromMem.argtypes=[ctypes.c_char_p,ctypes.c_uint32]
L.cmsCreateMultiprofileTransform.restype=V;L.cmsCreateMultiprofileTransform.argtypes=[ctypes.POINTER(V),ctypes.c_uint32,ctypes.c_uint32,ctypes.c_uint32,ctypes.c_uint32,ctypes.c_uint32]
L.cmsDoTransform.argtypes=[V,V,V,ctypes.c_uint32]
d=open(sys.argv[1],'rb').read();h=L.cmsOpenProfileFromMem(d,len(d));print('ouvert par littlecms',bool(h))
FLT=(1<<22)|(4<<16)|(3<<3)|4
hs=(V*1)(h);t=L.cmsCreateMultiprofileTransform(hs,1,FLT,FLT,0,0x0100);print('transformation',bool(t))
off=struct.unpack('>I',d[132+36+4:132+36+8])[0]+24;N=d[off+12];v=struct.unpack('>%df'%(N**3*3),d[off+28:off+28+N**3*12]);e=0
for r in range(0,N,4):
  for g in range(0,N,4):
    for b in range(0,N,4):
      i=(ctypes.c_float*3)(r/(N-1),g/(N-1),b/(N-1));o=(ctypes.c_float*3)();L.cmsDoTransform(t,i,o,1);k=((r*N+g)*N+b)*3
      e=max(e,*(abs(o[j]-v[k+j]) for j in range(3)))
assert e<1e-6;print('grille',N,'écart max aux noeuds',e)
