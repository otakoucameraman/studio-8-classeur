# ecart.py ref.raw plugin.raw ... : écart moyen et maximal, en niveaux 8 bits
import sys,array
pire=0
for i in range(1,len(sys.argv),2):
    A,B=(array.array('f') for _ in 'ab');A.frombytes(open(sys.argv[i],'rb').read());B.frombytes(open(sys.argv[i+1],'rb').read())
    d=sorted(abs(x-y)*255 for x,y in zip(A,B));m=sum(d)/len(d);pire=max(pire,m);print(f"cas {i//2} : moyen {m:.3f}  99,9 % sous {d[int(len(d)*.999)]:.2f}  max {d[-1]:.2f}")
sys.exit(pire>.5)
