// node khatm.js SITE SOUNDS_DIR ROWS.jsonl OUT.json STEP k n — whole recordings through the app's own tracker as live 6 s
// windows, every STEP seconds (0.9); part k of n. ROWS: what measure.js wrote. How many ahkam does it mark?
const fs=require('fs');const [SITE,SD,ROWS,OUT,step,kk,nn]=process.argv.slice(2);const R=require(require('path').resolve(SITE,'recite.js'));
const STEP=+step,WIN=6;
const VOC=eval(fs.readFileSync(SITE+'/recite.js','utf8').match(/const PH_VOC = (.*?);/)[1]);VOC[29]='ا';VOC[30]='ۦ';VOC[31]='ۥ';const id={};VOC.forEach((c,i)=>id[c]=i);
const rows={};for(const f of [ROWS])for(const l of fs.readFileSync(f,'utf8').split('\n')){try{const x=JSON.parse(l);(rows[x.f]=rows[x.f]||[]).push([x.st,x.u]);}catch(e){}}
const mem={};const pass=sn=>mem[sn]||(mem[sn]=(()=>{const w=JSON.parse(fs.readFileSync(`${SITE}/words/${sn}.json`)),P=JSON.parse(fs.readFileSync(`${SITE}/phon/${sn}.json`));const S=[],pas=[],first={};w.forEach((a,i)=>{S.push({...a,sn,an:i+1});a.d.forEach((_,k)=>{if(!k)first[i+1]=pas.length;pas.push([i,k])})});const U=R.phUnits(S,pas,(s,a)=>P[a-1]);const at={};let x=0;w.forEach((a,i)=>P[i].forEach((_,j)=>{at[`${sn}:${i+1}:${j}`]=U[x++].wi;}));return{S,pas,first,at,T:R.tokens(S,pas),U};})());
const files=Object.keys(rows).sort().filter((_,i)=>i%+nn===+kk);const tot={},flags=[],stops=[];let wins=0,secs=0,ms=0,relo=0;
for(const f of files){const rec=JSON.parse(fs.readFileSync(`${SD}/${f}`));const r=rows[f].sort((a,b)=>a[0]-b[0]);
 // stretches of one surah
 const parts=[];for(const[t,u]of r){const sn=+u.split(':')[0];const p=parts[parts.length-1];if(p&&p.sn===sn&&t-p.b<120){p.b=t;p.n++;p.r.push([t,u]);}else parts.push({sn,a:t,b:t,n:1,r:[[t,u]]});}
 for(const p of parts){if(p.n<8)continue;const Q=pass(p.sn);let tr=R.tracker(Q.T,Q.pas.length,{makharij:true,ph:Q.U,hukm:true});let pos=Q.at[p.r[0][1]],moved=p.a;let lo=0;
  for(let t=p.a+1;t<p.b+3;t+=STEP){const t0=Math.max(0,t-WIN),T=Math.round((t-t0)/.04);while(lo<rec.s.length&&rec.s[lo]<t0)lo++;
   const b=Buffer.alloc(T*43,200);for(let q=0;q<T;q++)b[q*43]=0;
   for(let i=lo;i<rec.s.length&&rec.s[i]<t;i++){const a=Math.round((rec.s[i]-t0)/.04),e=Math.max(a+1,Math.round((rec.e[i]-t0)/.04));for(let q=a;q<e&&q<T;q++){b[q*43]=200;b[q*43+id[rec.ph[i]]]=0;}}
   const n0=process.hrtime.bigint();const x=tr.feed(pos,'x',t0>0,t,b.toString('base64'));ms+=Number(process.hrtime.bigint()-n0)/1e6;wins++;
   for(const h of x.hukm||[]){const o=tot[h.kind]=tot[h.kind]||[0,0];o[0]++;if(!h.ok){o[1]++;const[ai,k]=Q.pas[h.wi];flags.push([h.kind,`${p.sn}:${ai+1}`,Q.S[ai].d.slice(k,k+2).join(' '),h.sec,h.his,h.said,f,+t.toFixed(1)]);}}
   if(x.stop){const[ai,k]=Q.pas[x.stop.wi];stops.push([x.stop.kind,`${p.sn}:${ai+1}`,Q.S[ai].d[k],x.stop.heard,f,+t.toFixed(1)]);tr.forget(x.stop.wi);pos=x.stop.wi+1;moved=t;}
   else{if(x.pos>pos)moved=t;pos=Math.max(pos,x.pos);}
   if(t-moved>12){const nx=p.r.find(y=>y[0]>t);if(!nx)break;pos=Q.at[nx[1]];tr=R.tracker(Q.T,Q.pas.length,{makharij:true,ph:Q.U,hukm:true});moved=t;relo++;}
   if(pos>=Q.pas.length)break;}
  secs+=p.b-p.a;}
 fs.writeFileSync(OUT,JSON.stringify({files:files.length,secs,wins,ms,relo,tot,flags,stops}));}
console.log(files.length,'files',(secs/3600).toFixed(2),'h',wins,'windows',(ms/wins).toFixed(2),'ms each; relocated',relo,JSON.stringify(tot),'word stops',stops.length);
