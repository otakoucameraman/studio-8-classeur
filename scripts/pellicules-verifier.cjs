/* Vérifie toutes les pellicules argentiques de Looks avec tous les papiers : node scripts/pellicules-verifier.cjs */
const fs=require('fs');const h=fs.readFileSync(__dirname+'/../public/studio8/index.html','utf8');const a=h.indexOf('const ARG_DATA='),b=h.indexOf('/* Pellicules argentiques proposées');
const {ARG_DATA,argLut,ARG_N}=new Function(h.slice(a,b)+';return {ARG_DATA,argLut,ARG_N}')();
let bad=0,n=0,ms=0;const neg=[...Object.keys(ARG_DATA.neg),...Object.keys(ARG_DATA.pos),...Object.keys(ARG_DATA.bw)],pap=Object.keys(ARG_DATA.pap).filter(p=>p!=='polymax');
const N=ARG_N,at=(T,i,j)=>T[(i*N*N+i*N+i)*4+j];
for(const k of neg)for(const p of ARG_DATA.neg[k]?pap:['endura'])for(const [exp,push,lum] of [[0,0,0],[3,2,1],[-3,-2,-1]]){
  const t=performance.now(),T=argLut(ARG_DATA,k,p,{exp,push,lum,bas:.6,haut:1.3,dir:.18});ms+=performance.now()-t;n++;
  let nan=0,mx=0;for(const v of T){if(!(v>=0))nan++;if(v>mx)mx=v;}
  let mono=0,mm=0;for(let i=1;i<N;i++)for(let j=0;j<3;j++)if(at(T,i,j)<at(T,i-1,j)-.004){mono++;mm=Math.max(mm,at(T,i-1,j)-at(T,i,j))};
  const g=T[0]>=0?[0,1,2].map(j=>{const x=8.75/14*(N-1),i=x|0,f=x-i;return +(at(T,i,j)*(1-f)+at(T,i+1,j)*f).toFixed(3)}):0;
  if(nan||mx>1.2||mm>.015||(exp===0&&g.some(v=>Math.abs(v-.18)>.012))){bad++;console.log(k,p,exp,push,'nan',nan,'max',mx.toFixed(2),'recul',mono,mm.toFixed(3),'gris',g);}}
console.log(n,'combinaisons,',bad,'à revoir,',(ms/n).toFixed(0),'ms');
