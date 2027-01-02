// node table.js SITE ROWS.jsonl… — each rule (recite.js hukmOf) with its measured lengths, in beats; munfasil place by place
const fs=require('fs');const [SITE,...FILES]=process.argv.slice(2);const R=require(require('path').resolve(SITE,'recite.js'));
let r=[];for(const f of FILES)for(const l of fs.readFileSync(f,'utf8').split('\n')){try{r.push(JSON.parse(l))}catch(e){}}
const H={};const total={};
for(let sn=1;sn<=114;sn++){const w=JSON.parse(fs.readFileSync(`${SITE}/words/${sn}.json`)),P=JSON.parse(fs.readFileSync(`${SITE}/phon/${sn}.json`));
 const S=[],pas=[];w.forEach((a,i)=>{S.push({...a,sn,an:i+1});a.d.forEach((_,k)=>pas.push([i,k]))});const U=R.phUnits(S,pas,(s,a)=>P[a-1]);
 let x=0;P.forEach((a,i)=>a.forEach((_,j)=>{const u=U[x++];for(const h of u.hukm){total[h.kind]=(total[h.kind]||0)+1;const [ai,k]=pas[u.wi+h.x];H[`${sn}:${i+1}:${j}/${h.p}/${h.kind==='qal'?'q':'h'}`]={kind:h.kind,word:S[ai].d[k],next:S[ai].d[k+1]||'',ref:`${sn}:${i+1}:${k}`};}}));}
const rows=[];for(const x of r){const h=H[`${x.u}/${x.p}/${x.kind==='qalqala'?'q':'h'}`];if(x.kind==='madd'&&x.exp===2){rows.push({...x,k:x.last?'nat-end':'nat'});continue;}if(!h)continue;rows.push({...x,k:h.kind,word:h.word,nextw:h.next,ref:h.ref});}
module.exports={rows,total,H};
if(require.main===module){const q=(a,p)=>a[Math.min(a.length-1,Math.floor(a.length*p))];const g={};rows.forEach(x=>(g[x.k]=g[x.k]||[]).push(x));
for(const k of Object.keys(g)){const l=g[k].filter(x=>x.b&&x.nx!=null),K=l.map(x=>x.nx/x.b).sort((a,b)=>a-b),T=l.map(x=>x.nx).sort((a,b)=>a-b);const C={};l.forEach(x=>C[x.cnt]=(C[x.cnt]||0)+1);
 console.log(k.padEnd(8),`${g[k].length} of ${total[k]||'-'}`.padEnd(14),'sec',[.05,.5,.95].map(p=>q(T,p)).join(' '),'| beats 1/2/5/10/50/90/99%',[.01,.02,.05,.1,.5,.9,.99].map(p=>q(K,p).toFixed(1)).join(' '),'| written',JSON.stringify(C));}
const mun=g.mun.filter(x=>x.nx!=null&&x.b);const long=mun.filter(x=>x.cnt>=3||x.nx/x.b>2.2);console.log('munfasil',mun.length,'long',long.length);
long.forEach(x=>console.log('  ',x.ref,x.word,x.nextw,'written',x.cnt,'s',x.nx,'emit',x.en,'beats',(x.nx/x.b).toFixed(1),x.f));
const mut=g.mut.filter(x=>x.nx!=null&&x.b&&x.nx/x.b<3.5);console.log('muttasil short',mut.length);mut.slice(0,30).forEach(x=>console.log('  ',x.ref,x.word,x.nextw,x.cnt,x.nx,(x.nx/x.b).toFixed(1)));}
