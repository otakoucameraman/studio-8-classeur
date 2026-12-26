/* Fenêtre Looks ouverte depuis Resolve : l'image du plan arrive, les réglages repartent. */
window.s8emb=true;
(async()=>{
  const dire=t=>{const d=document.createElement('div');d.id='resBye';d.textContent=t;document.body.append(d);},prendre=async(u,o)=>{const r=await fetch(u,{cache:'no-store',...o});if(!r.ok)throw new Error('Resolve ne répond plus. Fermez cette fenêtre, puis rouvrez Looks depuis Resolve.');return r;};
  document.title='Looks · DaVinci Resolve';
  for(const n of ['dragover','drop'])window.addEventListener(n,e=>{if(e.dataTransfer&&[...e.dataTransfer.types].includes('Files')){e.preventDefault();e.stopImmediatePropagation();}},true); // l'image vient toujours de Resolve
  let fini=false;const fermer=t=>{fini=true;window.close();dire(t);};
  const boite=document.createElement('div'),non=document.createElement('button'),oui=document.createElement('button');boite.id='resFin';non.id='resNon';oui.id='resOui';oui.className='pri';non.textContent='Annuler';oui.textContent='Appliquer dans Resolve';oui.disabled=true;boite.append(non,oui);document.querySelector('#tools').append(boite);
  non.onclick=()=>{fini=true;navigator.sendBeacon('fin');fermer('Rien n\'a changé dans Resolve. Vous pouvez fermer cette fenêtre.');};
  window.addEventListener('pagehide',()=>{if(!fini)navigator.sendBeacon('fin');});
  try{
    for(let i=0;window.__s8pend!==null&&i<300;i++)await new Promise(r=>setTimeout(r,50));
    const look=await(await prendre('look')).json(),b=await(await prendre('image')).arrayBuffer(),[W,H]=new Uint32Array(b,0,2);
    const cr=chainRun;MES.run=cr;chainRun=function(im,S,L,fit,neuf){if(fit){im.nfit=mesureGris(L).map(q=>({g:q.g,bm:q.bm,refU:null,key:''}));fit=false;}return cr(im,S,L,fit,neuf);};
    setImage({W,H,data:new Uint16Array(b,8),space:'srgb',icc:null,dpi:72,bits:16,fmt:'DaVinci Resolve',note:'',name:'Image du plan'});
    const seul=look.famille; // une famille posée seule : la fenêtre ne montre qu'elle
    if(seul){const n=TSHORT[seul]||seul,z=['lens','diff','grain'].includes(seul)?',[data-id=zone]':'';document.title=n+' · DaVinci Resolve';document.body.classList.add('seul');const c=document.createElement('style');c.textContent=`body.seul #tiles .tile:not([data-id=${seul}]${z}){display:none!important}`;document.head.append(c);}
    state=sanitize(look.state);histMute=true;syncUI();changed();histMute=false;hist=[];hi=-1;histPush();
    if(seul)modOpen(seul);
    oui.disabled=false;
    oui.onclick=async()=>{oui.disabled=true;try{await prendre('look',{method:'POST',body:JSON.stringify({app:'studio-8-vision',version:1,state})});fermer('Look appliqué dans Resolve. Vous pouvez fermer cette fenêtre.');}catch(e){oui.disabled=false;toast(e.message);}};
  }catch(e){console.error(e);dire(e.message||String(e));}
})();
