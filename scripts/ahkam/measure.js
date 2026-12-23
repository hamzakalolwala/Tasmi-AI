// node lens.js SITE SOUNDS_DIR OUT.jsonl [k n]  — every held sound (and qalqala) with its measured length
const fs=require('fs'),path=require('path');
const [SITE,SD,OUT,kk,nn]=process.argv.slice(2);const R=require(path.resolve(SITE,'recite.js'));
const S=[],passage=[],PH={},RAW=[];
for(let sn=1;sn<=114;sn++){const w=JSON.parse(fs.readFileSync(path.join(SITE,'words',sn+'.json')));PH[sn]=JSON.parse(fs.readFileSync(path.join(SITE,'phon',sn+'.json')));
 w.forEach((a,i)=>{const ai=S.length;S.push({...a,sn,an:i+1});a.d.forEach((_,k)=>passage.push([ai,k]));});}
const U=R.phUnits(S,passage,(sn,an)=>PH[sn][an-1]);
let x=0;S.forEach(a=>PH[a.sn][a.an-1].forEach((r,j)=>{U[x].raw=r[1];U[x].key=`${a.sn}:${a.an}:${j}`;x++;}));
function spots(raw){const m=R.phNormIdx(raw),out=[];for(let p=0;p<m.s.length;p++){const a=m.idx[p],b=p+1<m.idx.length?m.idx[p+1]:raw.length;const c=raw[a];let n=1;while(raw[a+n]===c)n++;
  if('اۥۦ'.includes(c)&&n>=2)out.push({p,kind:'madd',exp:n});
  else if(c==='ں')out.push({p,kind:'ikhfa',exp:n});
  else if(c==='۾')out.push({p,kind:'meem',exp:n});
  else if('منوي'.includes(c)&&n>=3){if(!(p&&m.s[p-1]===m.s[p]))out.push({p,kind:'ghunna_'+c,exp:n,two:1});}
  if(raw.slice(a,b).includes('ڇ'))out.push({p,kind:'qalqala',exp:1});}
 return out;}
let Q='';const unitAt=[];U.forEach((u,x)=>{Q+=u.forms[0];for(let c=0;c<u.forms[0].length;c++)unitAt.push(x);});
const G=10,grams=new Map();for(let c=0;c+G<=Q.length;c++){const g=Q.slice(c,c+G),l=grams.get(g);if(!l)grams.set(g,[c]);else if(l.length<40)l.push(c);}
function locate(h){const v=new Map();for(let c=0;c+G<=h.length;c+=2){const l=grams.get(h.slice(c,c+G));if(!l||l.length>20)continue;for(const q of l){const k=Math.round((q-c)/20);v.set(k,(v.get(k)||0)+1);}}
 let b=null,bv=0;for(const[k,n]of v)if(n>bv){bv=n;b=k;}return bv>=6?unitAt[Math.max(0,Math.min(Q.length-1,b*20))]:-1;}
let files=fs.readdirSync(SD).filter(f=>f.endsWith('.json')).sort();if(nn)files=files.filter((_,i)=>i%+nn===+kk);
const out=fs.openSync(OUT,'w');const V='َُِ',LV='اۥۦ';
for(const f of files){const rec=JSON.parse(fs.readFileSync(path.join(SD,f)));const map=R.phNormIdx(rec.ph),h=map.s,N=h.length;
 const t0=k=>rec.s[map.idx[k]],t1=k=>rec.e[(k+1<N?map.idx[k+1]:rec.ph.length)-1];
 // beats: consonant + short vowel, then a consonant with a vowel: one haraka
 const beats=[];for(let k=0;k+3<N;k++)if(!V.includes(h[k])&&!LV.includes(h[k])&&V.includes(h[k+1])&&!V.includes(h[k+2])&&!LV.includes(h[k+2])&&(V.includes(h[k+3]))&&(k===0||h[k-1]!==h[k])){const d=t0(k+2)-t0(k);if(d<0.7)beats.push([t0(k),d]);}
 const beatAt=(t,w)=>{const b=[];for(const[q,d]of beats){if(q<t-w)continue;if(q>t+w)break;b.push(d);}b.sort((a,c)=>a-c);if(b.length<4)return null;const lo=Math.floor(b.length*.2),hi=Math.ceil(b.length*.8);let s=0;for(let i=lo;i<hi;i++)s+=b[i];return[s/(hi-lo),b.length];};
 const L=220,STEP=150;let pos=-1,lost=0;const done=new Set();
 for(let c=0;c<N;c+=STEP){const chunk=h.slice(c,c+L);if(pos<0||lost>=3){const u=locate(h.slice(c,c+600));if(u>=0){pos=U[u].wi;lost=0;}else continue;}
  const res=R.trackPh(U,pos,chunk,c>0,{spans:true});let next=-1;
  for(const sp of(res&&res.spans)||[]){const u=U[sp.u];if(sp.bd>(u.forms[0].length>=8?1:0))continue;next=Math.max(next,u.wi+u.n);if(sp.bd)continue;if(sp.i<8&&c>0)continue;if(sp.e>chunk.length-8&&c+L<N)continue;
   const K=c+sp.i;if(done.has(K))continue;done.add(K);const span=chunk.slice(sp.i,sp.e),f0=u.forms[0],{at,bad}=R.phMapT?R.phMapT(f0,span):phMap(f0,span);
   for(const s of spots(u.raw)){const q=at[s.p];if(bad[s.p]||span[q]!==f0[s.p])continue;const k=K+q,k2=k+(s.two?2:1);
    if(s.two&&span[q+1]!==f0[s.p])continue;
    const rs=map.idx[k],re=(k2<N?map.idx[k2]:rec.ph.length);let cnt=0;for(let r=rs;r<re;r++)if(rec.ph[r]===rec.ph[rs])cnt++;
    const st=t0(k),nx=k2<N?t0(k2):null,en=t1(k2-1);const pv=k?t0(k-1):null;const b=beatAt(st,15);
    fs.writeSync(out,JSON.stringify({u:u.key,p:s.p,kind:s.kind,exp:s.exp,cnt,raw:rec.ph.slice(rs,re),st,en:+(en-st).toFixed(2),nx:nx==null?null:+(nx-st).toFixed(2),pv:pv==null?null:+(st-pv).toFixed(2),b:b?+b[0].toFixed(3):null,last:q>=span.length-(s.two?2:1)-1,next:h[k2]||'',f})+'\n');}}
  if(next>pos){pos=next;lost=0;}else lost++;}
 console.log(f);}
function phMap(f,h){const L=f.length,M=h.length,d=[];for(let a=0;a<=L;a++){d.push(new Array(M+1));d[a][0]=a;}for(let e=0;e<=M;e++)d[0][e]=e;for(let a=1;a<=L;a++)for(let e=1;e<=M;e++)d[a][e]=Math.min(d[a-1][e-1]+(f[a-1]===h[e-1]?0:1),d[a-1][e]+1,d[a][e-1]+1);
 const at=new Array(L+1).fill(0),bad=new Array(L+1).fill(0);let a=L,e=M;at[L]=M;while(a>0||e>0){if(a>0&&e>0&&d[a][e]===d[a-1][e-1]+(f[a-1]===h[e-1]?0:1)){if(f[a-1]!==h[e-1])bad[a-1]++;a--;e--;at[a]=e;}else if(a>0&&d[a][e]===d[a-1][e]+1){a--;bad[a]++;at[a]=e;}else{e--;bad[Math.max(0,a-1)]++;}}return{at,bad};}
