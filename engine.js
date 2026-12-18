
"use strict";
/* ============================ MOTOR ============================ */
const VER=4, MEM="paradice-lab-v3-live-", TKEY="paradice-lab-v3-selftest5";
const ENDPOINT="https://api.paradice.in/api.php";
const HOOK={render(){},progress(){},log(){}};
const STORE={get(k){try{return JSON.parse(localStorage.getItem(k)||"null")}catch(e){return null}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};
// Decisões do sistema (nada disso é input do usuário)
const POL={rakeback:.11,agents:8,paperBank:10000,genEvery:600,mutMax:1.5,priorN:10,selRate:.4,mutBase:.12,maxBetFrac:.02,
  lossBudget:.20,lockStart:.05,lockKeep:.5,zEdge:3.5,nEdge:300,plantBias:.06,plantSeq:.10,simBets:40000,
  dust:1e-6,betInterval:80,vCap:.05,tuitionFrac:.10,trainDelay:0,tradeDelay:600,maxBatch:25,maxRps:300,rpsStart:20,metaEpoch:10,validateN:20000,validateZ:4,fadeN:1000,fadeZ:1,cooldownMs:6*3600e3,candGapBets:3000,trainCur:"PRDC",concludeZ:2.5,currencyPrio:["USDT","BTC","ETH","LTC","DOGE","TRX","BNB","POL","DASH","PRDC"]};
const PALETTE=["#4ceccd","#8970e5","#f0b23c","#ef5c78","#63a8ff","#31d68a","#e879c7","#a3e635","#fb923c","#22d3ee"];
const CHANCES=[2,5,10,20,35,50,65,80,90,95], RULES=["flat","martingale","anti","dalembert","kelly","bold","percentual"],TARGETS=[.03,.05,.1,.2,.5],STOPS=[.05,.1,.2,.3];
// como o agente alterna o multiplicador (= chance) dentro da faixa chanceMin..chanceMax
const ALTS=["livre","pingpong","escada","sobe_perda","desce_perda","sobe_ganho"];
const TIERS=["baixo","medio","alto"];
// Saldo = saldo da moeda (8 casas). O que é baixo, médio ou alto é definido por CADA agente: g.cutA e g.cutB são genes
// (em potências de 10 da aposta mínima da moeda) que mutam e evoluem junto com o resto.
const r8=x=>Math.round(x*1e8)/1e8;
const cutsOf=(a,min)=>[Math.min(a.g.cutA,a.g.cutB),Math.max(a.g.cutA,a.g.cutB)].map(c=>r8(min*10**c));
const tierOf=(a,min,bal=a.coin)=>{const[lo,hi]=cutsOf(a,min);return bal<lo?"baixo":bal>=hi?"alto":"medio"};
const drawCoin=min=>r8(min*10**rnd(8,1.3));   // banca de treino: de ~20 a 100 milhões de apostas mínimas
// Cada agente tem o próprio caderno, por faixa de saldo: {"estratégia|jogadas":{n,sum}}.
// Não existe lista de durações: o agente inventa o número (qualquer inteiro >= 1) e ajusta a partir do que já testou.
function bookPick(book,tier){const keys=Object.keys(book[tier]||{}),b=book[tier];
  const fresh=()=>[pick(ALTS),Math.max(1,Math.round(Math.exp(1.5+1.3*randn())))];
  if(!keys.length||Math.random()<.1)return fresh();
  let best=-Infinity,k=null;
  for(const q of keys){const x=b[q],v=x.sum/(x.n+2)+.3*randn()/Math.sqrt(x.n+2);if(v>best){best=v;k=q}}
  let[s,d]=k.split("|");d=+d;
  if(Math.random()<.25)d=Math.max(1,Math.round(d*Math.exp(.5*randn())));   // experimenta usar um pouco mais ou um pouco menos
  return[s,d]}
function bookAdd(book,tier,s,d,r){const b=book[tier]||(book[tier]={}),k=s+"|"+d,x=b[k]||(b[k]={n:0,sum:0});x.n++;x.sum+=clamp(r,-1,1);
  const ks=Object.keys(b);if(ks.length>80){let w=null;for(const q of ks)if(q!==k&&(!w||b[q].n<b[w].n))w=q;delete b[w]}}   // esquece o que menos usou
const ARMS=[]; ["ABOVE","BELOW"].forEach(side=>CHANCES.forEach(chance=>ARMS.push({i:ARMS.length,side,chance,target:side==="ABOVE"?100-chance:chance})));
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const rnd=(a=1,b=0)=>b+Math.random()*(a-b);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const fmt=(n,d=2)=>Number.isFinite(n)?n.toLocaleString("pt-BR",{minimumFractionDigits:d,maximumFractionDigits:d}):"—";
const randn=()=>{let u=0,v=0;while(!u)u=Math.random();while(!v)v=Math.random();return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v)};
const pick=a=>a[Math.floor(Math.random()*a.length)];
const W=()=>({n:0,mean:0,m2:0});
function welford(w,x){w.n++;const d=x-w.mean;w.mean+=d/w.n;w.m2+=d*(x-w.mean)}
const wSE=w=>w.n>1?Math.sqrt(w.m2/(w.n-1)/w.n):Infinity;
const ciOf=w=>{const s=wSE(w);return Number.isFinite(s)?[w.mean-1.96*s,w.mean+1.96*s]:null};
const logLine=(t,c)=>HOOK.log(t,c||"");
const dice={chance:(t,s)=>s==="ABOVE"?100-t:t,wins:(r,t,s)=>s==="ABOVE"?r>t:r<t,zone:(t,s)=>s==="ABOVE"?[t,100]:[0,t]};

const zeroStats=()=>ARMS.map(()=>({n:0,sum:0,sq:0}));
const ctxOf=U=>U.prev==null?-1:(U.prev<50?0:1);
function mkU(name,o){return Object.assign({name,live:false,factor:99,bias:0,agents:[],gen:0,mutMul:1,lastBest:-1,
  shared:zeroStats(),sharedC:[zeroStats(),zeroStats()],prev:null,lastRoll:null,seq:0,ret:W(),ctl:W(),diff:W(),late:W(),lateCtl:W(),lateDiff:W(),collectLate:false,
  rolls:[],drift:ARMS.map(()=>0),bets:0,wagered:0,pnl:0,obsFactor:null,obsN:0,minBet:.1,startBalance:null,balance:null,
  hp:{selRate:POL.selRate,mutBase:POL.mutBase,genEvery:POL.genEvery},meta:null,
  scale:1,edge:{z:-Infinity,arm:-1},risk:.25,bestGenome:null,peakPnl:0,rr:0,cand:null,nextCandAt:0,noTradeUntil:0,minBets:{},vp:0,vv:0,vg:0,vn:0,fit:2,as:{},coinMin:1e-8,evo:2,sa:{n:0,won:0,sum:0},dg:{n:0,bins:new Array(100).fill(0),ac:new Array(9).fill(0),last:[]}},o||{})}
const F=U=>(U.live&&U.obsN>=3&&U.obsFactor)?U.obsFactor:U.factor;

function bestZ(U){let z=-Infinity,arm=-1,ctx=-1,zg=-Infinity,zc=-Infinity;
  [U.shared,U.sharedC[0],U.sharedC[1]].forEach((st,k)=>st.forEach((s,i)=>{if(s.n<POL.nEdge)return;
    const m=s.sum/s.n,v=Math.max(1e-9,s.sq/s.n-m*m),zz=m/Math.sqrt(v/s.n);
    if(k===0)zg=Math.max(zg,zz);else zc=Math.max(zc,zz);
    if(zz>z){z=zz;arm=i;ctx=k-1}}));
  return{z,arm,ctx,zg,zc}}
const armLabel=e=>e.arm<0?"—":`${ARMS[e.arm].side} ${ARMS[e.arm].chance}%`+(e.ctx>=0?(e.ctx===0?" após roll<50":" após roll≥50"):"");

/* ---- PREVISORES: cada um chuta P(próximo roll >= 50) ANTES do roll e é pontuado só em rolls que ainda não viu ---- */
const EXPERTS=["repetir o último","inverter o último","sequência de 1","sequência de 2","sequência de 3","sequência de 4","quente (20)","quente (100)","quente (1000)","faixa do último roll","rede logística (8 rolls)","hora do dia"];
const newPred=()=>({n:0,hit:0,w:EXPERTS.map(()=>1),h:EXPERTS.map(()=>0),ctx:{},bits:[],lr:new Array(9).fill(0),dec:-1,p:EXPERTS.map(()=>.5),next:.5,hour:0});
function predGuess(P){const b=P.bits,L=b.length,last=L?b[L-1]:null,rate=k=>{const c=P.ctx[k];return c?(c[1]+20)/(c[0]+40):.5};
  const hot=n=>{const s=b.slice(-n);return(s.reduce((a,x)=>a+x,0)+10)/(s.length+20)};
  let z=P.lr[8];for(let i=0;i<8;i++)z+=P.lr[i]*(L>i?b[L-1-i]*2-1:0);
  P.hour=new Date().getHours();
  P.p=[last==null?.5:(last?.51:.49),last==null?.5:(last?.49:.51),...[1,2,3,4].map(k=>rate("m"+k+":"+b.slice(-k).join(""))),
    hot(20),hot(100),hot(1000),rate("d"+P.dec),1/(1+Math.exp(-z)),rate("h"+P.hour)];
  let s=0,t=0;P.p.forEach((p,i)=>{s+=P.w[i]*p;t+=P.w[i]});P.next=s/t}
function predLearn(P,roll){const y=roll>=50?1:0,b=P.bits,L=b.length;
  const guess=p=>p===.5?(Math.random()<.5?1:0):(p>.5?1:0);
  P.n++;P.hit+=guess(P.next)===y?1:0;
  P.p.forEach((p,i)=>{P.h[i]+=guess(p)===y?1:0;P.w[i]*=Math.exp(-2*((p-y)**2-.25))});        // quem erra perde peso
  const tot=P.w.reduce((a,x)=>a+x,0);P.w=P.w.map(x=>Math.max(.02,x/tot*EXPERTS.length));
  const add=k=>{const c=P.ctx[k]||(P.ctx[k]=[0,0]);c[0]++;c[1]+=y};
  for(let k=1;k<=4;k++)if(L>=k)add("m"+k+":"+b.slice(-k).join(""));add("d"+P.dec);add("h"+P.hour);
  const err=y-P.p[10];for(let i=0;i<8;i++)P.lr[i]=clamp(P.lr[i]*.999+.005*err*(L>i?b[L-1-i]*2-1:0),-2,2);P.lr[8]=clamp(P.lr[8]*.999+.005*err,-2,2);
  b.push(y);if(b.length>1000)b.shift();P.dec=Math.floor(roll/10);predGuess(P)}
const predZ=(hit,n)=>n?(hit-n/2)/Math.sqrt(n/4):0;

/* ---- REGRAS que os próprios agentes inventam: "SE condição (n) ENTÃO ação" ---- */
const CONDS={perdas:"perder N seguidas",vitorias:"ganhar N seguidas",altos:"saírem N rolls altos",baixos:"saírem N rolls baixos",queda:"a banca cair N×3% do topo",confiante:"o previsor tiver confiança N"};
const ACTS={inverter:"inverte o lado",seguir:"segue o previsor",contrariar:"aposta contra o previsor",reduzir:"reduz a aposta à metade",aumentar:"aumenta a aposta em 50%",pausar:"pausa 2×N jogadas",chance_baixa:"busca multiplicador alto",chance_alta:"busca multiplicador baixo"};
const newRule=()=>({c:pick(Object.keys(CONDS)),n:1+Math.floor(rnd(6)),a:pick(Object.keys(ACTS))});
const ruleText=r=>`se ${CONDS[r.c].replace("N",r.n)}, ${ACTS[r.a].replace("N",r.n)}`;
const PCTS=[-50,-25,-10,0,10,25,50,75,100,150,200];
const afterText=(mode,p)=>mode==="base"?"volta à base":p===0?"mantém":(p>0?"+":"")+p+"%";
const progText=g=>`ao ganhar: ${afterText(g.winMode,g.winPct)} · ao perder: ${afterText(g.lossMode,g.lossPct)}`;
const proGenes=()=>({winMode:Math.random()<.5?"base":"pct",winPct:pick(PCTS),lossMode:Math.random()<.5?"base":"pct",lossPct:pick(PCTS),trust:+rnd(1).toFixed(2),minEV:Math.random()<.5?-1:+rnd(.02,-.03).toFixed(4),rules:Array.from({length:Math.floor(rnd(4))},newRule)});

/* ---- genoma ---- */
function randomGenome(){const a=Math.floor(rnd(CHANCES.length)),b=Math.min(CHANCES.length-1,a+Math.floor(rnd(5)));
  return{sideBias:rnd(1),chanceMin:CHANCES[a],chanceMax:CHANCES[b],stakeFrac:+rnd(.03,.002).toFixed(5),rule:Math.random()<.4?"percentual":pick(RULES),
    maxStreak:2+Math.floor(rnd(4)),explore:+rnd(.2,.03).toFixed(3),driftWeight:+rnd(.02,0).toFixed(4),ctx:Math.random()<.5?1:0,target:pick(TARGETS),stop:pick(STOPS),cutA:+rnd(6,2).toFixed(2),cutB:+rnd(6,2).toFixed(2),alt:pick(ALTS),altEvery:1+Math.floor(rnd(4)),...proGenes()}}
function cross(a,b){const h={};for(const k of Object.keys(a))h[k]=Math.random()<.5?a[k]:b[k];if(h.chanceMax<h.chanceMin)[h.chanceMin,h.chanceMax]=[h.chanceMax,h.chanceMin];return h}
function mutate(g,mul,base){const m=(base||POL.mutBase)*mul,h=JSON.parse(JSON.stringify(g));
  if(Math.random()<m)h.sideBias=clamp(h.sideBias+randn()*.2,0,1);
  if(Math.random()<m){const i=clamp(CHANCES.indexOf(h.chanceMin)+Math.round(randn()),0,CHANCES.length-1);h.chanceMin=CHANCES[i]}
  if(Math.random()<m){const i=clamp(CHANCES.indexOf(h.chanceMax)+Math.round(randn()),0,CHANCES.length-1);h.chanceMax=CHANCES[i]}
  if(h.chanceMax<h.chanceMin)[h.chanceMin,h.chanceMax]=[h.chanceMax,h.chanceMin];
  if(Math.random()<m)h.stakeFrac=+clamp(h.stakeFrac*Math.exp(randn()*.35),.0005,.05).toFixed(5);
  if(Math.random()<m*.5)h.rule=pick(RULES);
  if(Math.random()<m)h.maxStreak=clamp(h.maxStreak+Math.round(randn()),1,6);
  if(Math.random()<m)h.explore=+clamp(h.explore+randn()*.04,.01,.35).toFixed(3);
  if(Math.random()<m*.5)h.ctx=h.ctx?0:1;
  if(Math.random()<m)h.target=pick(TARGETS);
  if(Math.random()<m)h.stop=pick(STOPS);
  if(Math.random()<m)h.driftWeight=+clamp(h.driftWeight+randn()*.005,0,.03).toFixed(4);
  if(Math.random()<m*.5)h.alt=pick(ALTS);
  if(Math.random()<m)h.altEvery=clamp((h.altEvery||1)+Math.round(randn()),1,5);
  if(Math.random()<m)h.trust=+clamp((h.trust||0)+randn()*.25,0,1).toFixed(2);
  if(Math.random()<m)h.minEV=Math.random()<.25?-1:+clamp((h.minEV>-1?h.minEV:-.015)+randn()*.006,-.03,.02).toFixed(4);
  h.rules=h.rules||[];
  for(const k of["win","loss"]){
    if(Math.random()<m*.5)h[k+"Mode"]=h[k+"Mode"]==="base"?"pct":"base";
    if(Math.random()<m)h[k+"Pct"]=Math.round(clamp((h[k+"Pct"]||0)+randn()*25,-60,300));}
  if(Math.random()<m&&h.rules.length<5)h.rules.push(newRule());
  if(Math.random()<m*.7&&h.rules.length)h.rules.splice(Math.floor(rnd(h.rules.length)),1);
  if(Math.random()<m&&h.rules.length){const r=h.rules[Math.floor(rnd(h.rules.length))],q=newRule();const k=pick(["c","n","a"]);r[k]=q[k]}
  for(const k of["cutA","cutB"])if(Math.random()<m)h[k]=+clamp(h[k]+randn()*.5,1.5,7.5).toFixed(2);
  return h}

function postStats(U,i,s){const arm=ARMS[i],n0=POL.priorN,f=F(U),p=arm.chance/100,m=f/arm.chance,mu0=p*m-1;
  const pv=Math.max(1e-6,p*(m-1)**2+(1-p)-mu0*mu0),mean=(n0*mu0+s.sum)/(n0+s.n);
  const sv=s.n>1?Math.max(1e-6,s.sq/s.n-(s.sum/s.n)**2):pv,v=(n0*pv+s.n*sv)/(n0+s.n);
  return{mean,var:v,se:Math.sqrt(v/(n0+s.n))}}
/* ---- nota de uma decisão: crescimento ESPERADO da banca (log), pesando vitória e derrota pela probabilidade ----
   Não depende de ter ganhado ou perdido desta vez, então a evolução não seleciona sorte. A probabilidade é a medida
   nos rolls reais, puxada para a teórica enquanto há poucos dados: se o dado tiver uma falha, ela aparece aqui. */
function growthOf(U,res,frac){
  const f=F(U),ch=Math.round(f/res.mult*100)/100,arm=res.side&&ARMS.find(x=>x.side===res.side&&x.chance===ch);
  let p=ch/100;
  if(arm){const c=ctxOf(U),s=c>=0?U.sharedC[c][arm.i]:U.shared[arm.i],   // condicionada ao roll anterior: pega também dependência entre rolls
      m=f/ch,wins=(s.sum+s.n)/m,k=5000;p=clamp((wins+k*p)/(s.n+k),1e-4,.9999)}
  const x=clamp(frac,0,.99);return p*Math.log(1+x*(res.mult-1))+(1-p)*Math.log(1-x)}
/* ---- rakeback: devolução de parte da vantagem da casa sobre o volume apostado (não entra no z nem na validação) ---- */
const rakeRate=U=>POL.rakeback*Math.max(0,(100-F(U))/100);   // fração de cada aposta que volta
/* ---- agente ---- */
class Agent{
  constructor(id,g,bank){this.id=id;this.g=g;this.name="A"+id;this.color=PALETTE[id%PALETTE.length];
    this.start=bank;this.bank=bank;this.peak=bank;this.maxDD=0;this.bets=0;this.wagered=0;this.winStreak=0;this.lossStreak=0;this.unit=0;
    this.hist=[1];this.dead=false;this.prog=1;this.sit=false;this.mul=1;this.pause=0;this.skips=0;this.gain=0;this.loss=0;this.gov=false;this.born=0;this.rs=W();this.since=0;this.sess={won:0,lost:0,n:0};this.sw=W();this.sstart=bank;this.cur=null;this.run=null;this.book={};this.coin=null}
  startRun(U){const min=U.coinMin;
    if(!(this.coin>=min*5)||Math.random()<.1)this.coin=drawCoin(min);   // quebrou, ou hora de treinar com outro tamanho de banca
    const t=tierOf(this,min),[s,d]=bookPick(this.book,t);this.cur=s;this.run={t,d,n:0,c0:this.coin}}
  get strat(){return this.cur||this.g.alt||"livre"}
  static from(o){const g=Object.assign({target:.2,stop:.2,alt:"livre",altEvery:1,cutA:3,cutB:5},proGenes(),o.g),x=Object.assign(new Agent(o.id,g,o.start),o);x.g=g;x.sess=o.sess||{won:0,lost:0,n:0};x.sw=o.sw||W();x.sstart=o.sstart||o.bank||o.start;return x}
  get score(){if(this.dead||this.bank<=0)return -Infinity;if(this.rs.n<10)return -1;
    return (this.rs.mean-wSE(this.rs))*1000}
  get winRate(){return this.sess.n?this.sess.won/this.sess.n:null}
  post(U,i,c=-1){return postStats(U,i,(this.g.ctx&&c>=0)?U.sharedC[c][i]:U.shared[i])}
  // chance exigida pela alternância (null = livre). Chance menor = multiplicador maior.
  // faixa usada na alternância; se o genoma tem um multiplicador só, abre para os vizinhos
  altLevels(){const g=this.g;let a=CHANCES.indexOf(g.chanceMin),b=CHANCES.indexOf(g.chanceMax);
    if(a===b){a=Math.max(0,a-1);b=Math.min(CHANCES.length-1,b+1)}return CHANCES.slice(a,b+1)}
  altChance(){const g=this.g;const alt=this.strat;if(alt==="livre")return null;
    const lv=this.altLevels(),L=lv.length-1;
    const k=g.altEvery||1,t=Math.floor(this.bets/k),ls=Math.floor(this.lossStreak/k),ws=Math.floor(this.winStreak/k);
    switch(alt){
      case"pingpong":return lv[t%2?0:L];
      case"escada":{const p=t%(2*L);return lv[L-(p<=L?p:2*L-p)]}
      case"sobe_perda":return lv[L-Math.min(L,ls)];
      case"desce_perda":return lv[Math.min(L,ls)];
      case"sobe_ganho":return lv[L-Math.min(L,ws)];}
    return null}
  // decisão completa: braço preferido -> confiança no previsor -> regras próprias -> vale a pena apostar?
  chooseArm(U){let arm=this.pickArm(U);const g=this.g,P=U.pred;this.sit=false;this.mul=1;
    const flip=side=>ARMS.find(x=>x.chance===arm.chance&&x.side===side),other=s=>s==="ABOVE"?"BELOW":"ABOVE";
    const fav=P&&P.next<.5?"BELOW":"ABOVE",b=P?P.bits:[],run=(v,n)=>b.length>=n&&b.slice(-n).every(x=>x===v);
    const proven=U.edge.z>=POL.zEdge;   // com vantagem medida, o profissional explora a vantagem e não improvisa
    if(!proven&&P&&Math.random()<(g.trust||0))arm=flip(fav);
    for(const r of proven?[]:g.rules||[]){
      const on={perdas:this.lossStreak>=r.n,vitorias:this.winStreak>=r.n,altos:run(1,r.n),baixos:run(0,r.n),
        queda:1-this.bank/this.peak>=r.n*.03,confiante:!!P&&Math.abs(P.next-.5)>=r.n*.005}[r.c];
      if(!on)continue;
      if(r.a==="inverter")arm=flip(other(arm.side));else if(r.a==="seguir")arm=flip(fav);else if(r.a==="contrariar")arm=flip(other(fav));
      else if(r.a==="reduzir")this.mul*=.5;else if(r.a==="aumentar")this.mul*=1.5;
      else if(r.a==="pausar"){if(!this.pause&&!this.rested)this.pause=2*r.n}
      else{const i=clamp(CHANCES.indexOf(arm.chance)+(r.a==="chance_baixa"?-2:2),0,CHANCES.length-1);arm=ARMS.find(x=>x.side===arm.side&&x.chance===CHANCES[i])}}
    this.rested=false;if(proven)this.pause=0;
    if(this.pause>0){this.pause--;this.sit=true;if(!this.pause)this.rested=true}
    else if(g.minEV>-1&&Math.random()>=g.explore&&this.post(U,arm.i,g.ctx?ctxOf(U):-1).mean<g.minEV)this.sit=true;
    return arm}
  pickArm(U){if(!this.run||!this.run.c0)this.startRun(U);
    const g=this.g,ac=this.altChance(),allowed=U.edge.z>=POL.zEdge?ARMS:ARMS.filter(a=>ac!=null?a.chance===ac:a.chance>=g.chanceMin&&a.chance<=g.chanceMax),pool=allowed.length?allowed:ARMS;
    if(Math.random()<g.explore)return pick(pool);
    const c=g.ctx?ctxOf(U):-1;let best=-Infinity,arm=pool[0];
    for(const a of pool){const p=this.post(U,a.i,c);
      const s=p.mean+p.se*randn()+g.driftWeight*U.drift[a.i]+(a.side==="ABOVE"?1:-1)*(g.sideBias-.5)*.002;
      if(s>best){best=s;arm=a}}
    return arm}
  // aplica a progressão do próprio agente à aposta seguinte (1 = base bet)
  progress(win){const g=this.g,mode=win?g.winMode:g.lossMode,p=win?g.winPct:g.lossPct;
    this.prog=mode==="base"?1:clamp((this.prog||1)*(1+p/100),.1,64)}
  stake(U,arm,ref){const g=this.g;let base=ref*g.stakeFrac,st=base;
    switch(g.rule){
      case"percentual":st=base*(this.prog||1);break;
      case"martingale":st=base*Math.pow(2,Math.min(this.lossStreak,g.maxStreak));break;
      case"anti":st=base*Math.pow(1.5,Math.min(this.winStreak,g.maxStreak));break;
      case"dalembert":st=base*(1+.5*Math.min(this.unit,g.maxStreak*2));break;
      case"bold":{const m=F(U)/arm.chance,need=this.sstart*(1+g.target)-this.bank;st=m>1?Math.max(need,base)/(m-1):base;break}
      case"kelly":{const p=this.post(U,arm.i,this.g.ctx?ctxOf(U):-1),e=p.mean-p.se;st=e>0?clamp(.5*e/p.var,0,g.stakeFrac*3)*ref:base*.1;break}}
    if(this.bets>=300){let ub=-Infinity;for(const a of ARMS){const p=this.post(U,a.i,this.g.ctx?ctxOf(U):-1);ub=Math.max(ub,p.mean+2*p.se)}
      this.gov=ub<0;if(this.gov)st*=.25}
    st*=this.mul;
    st*=U.risk;   // sem evidência estatística de vantagem → aposta pequena
    return clamp(st,U.minBet,g.rule==="bold"?Math.max(U.minBet,ref):Math.max(U.minBet,ref*POL.vCap))}
  learn(U,res,noAlt){const r=res.profit/res.bet;this.since++;let gc=0;
    if(this.sit){this.skips++;welford(this.rs,0);return}   // ficou de fora: não ganha nem perde
    if(res.profit>0)this.gain+=res.profit;else this.loss-=res.profit;
    const rk=rakeRate(U),gp=growthOf(U,res,res.bet/this.bank)+Math.log1p(res.bet/this.bank*rk);welford(this.rs,gp);U.vg=(U.vg||0)+gp;U.vn=(U.vn||0)+1;
    if(!noAlt){const s=(U.as||(U.as={}))[this.strat]||(U.as[this.strat]={n:0,vp:0,vv:0});s.n++;s.vp+=res.profit;s.vv+=res.bet}
    if(!noAlt&&this.run&&this.coin>0){   // mesma fração de banca, aplicada ao saldo em moeda, respeitando a aposta mínima
      const cb=Math.min(this.coin,Math.max(U.coinMin,r8(res.bet/this.bank*this.coin)));gc=growthOf(U,res,cb/this.coin)+Math.log1p(cb/this.coin*rk);this.coin=Math.max(0,r8(this.coin+cb*(r+rk)))}
    this.bets++;this.bank+=(res.profit+res.bet*rk)*U.scale;this.wagered+=res.bet;
    this.progress(res.win);
    if(res.win){this.winStreak++;this.lossStreak=0;this.unit=Math.max(0,this.unit-1)}else{this.lossStreak++;this.winStreak=0;this.unit++}
    this.peak=Math.max(this.peak,this.bank);this.maxDD=Math.max(this.maxDD,1-this.bank/this.peak);
    if(this.bets%5===0){this.hist.push(this.bank/this.start);if(this.hist.length>300)this.hist.shift()}
    const up=this.sstart*(1+this.g.target),dn=this.sstart*(1-this.g.stop);
    if(this.bank>=up||this.bank<=dn){this.sess.n++;this.bank>=up?this.sess.won++:this.sess.lost++;welford(this.sw,this.bank/this.sstart-1);if(U.sa){U.sa.n++;if(this.bank>=up)U.sa.won++;U.sa.sum+=this.bank/this.sstart-1}this.sstart=this.bank}
    if(!noAlt&&this.run){const u=this.run;u.n++;u.g=(u.g||0)+gc;
      // terminou o período que o próprio agente escolheu: anota como foi e decide de novo, podendo repetir
      if(u.n>=u.d||this.coin<U.coinMin){bookAdd(this.book,u.t,this.cur,u.d,1+Math.tanh(u.g/u.n*300));this.startRun(U)}}
    if(this.bank<this.start*.4)this.dead=true}
}

/* ---- enxame / evolução ---- */
function buildSwarm(U){U.agents=[];for(let i=0;i<POL.agents;i++)U.agents.push(new Agent(i,randomGenome(),POL.paperBank))}
function gdist(a,b){const ix=g=>CHANCES.indexOf(g.chanceMin),jx=g=>CHANCES.indexOf(g.chanceMax);
  return Math.abs(a.sideBias-b.sideBias)+(Math.abs(ix(a)-ix(b))+Math.abs(jx(a)-jx(b)))/9+Math.abs(Math.log(a.stakeFrac/b.stakeFrac))/2
    +(a.rule===b.rule?0:.6)+Math.abs(a.maxStreak-b.maxStreak)/10+Math.abs(a.explore-b.explore)+(!!a.ctx===!!b.ctx?0:.3)+(a.target===b.target?0:.15)+(a.stop===b.stop?0:.15)+((a.alt||"livre")===(b.alt||"livre")?0:.3)
    +Math.abs((a.trust||0)-(b.trust||0))/3+(progText(a)===progText(b)?0:.2)+(JSON.stringify(a.rules||[])===JSON.stringify(b.rules||[])?0:.3)}
function diversity(U){const p=U.agents;let s=0,c=0;for(let i=0;i<p.length;i++)for(let j=i+1;j<p.length;j++){s+=gdist(p[i].g,p[j].g);c++}return c?s/c:0}
// evolui SÓ quando todos os agentes vivos atingiram o mínimo de lances desde a última geração
const HP=U=>U.hp||POL;
function genReady(U){const pop=U.agents.filter(a=>!a.dead),ge=HP(U).genEvery;return !pop.length||pop.every(a=>a.since>=ge)}
/* ---- meta-aprendizado: o enxame calibra os próprios hiperparâmetros (bandido de Thompson) ----
   recompensa = retorno por unidade apostada de TODOS os agentes durante a época (mede a qualidade real das decisões) */
const HP_SET=[{selRate:.4,mutBase:.12,genEvery:600},{selRate:.5,mutBase:.2,genEvery:400},{selRate:.3,mutBase:.08,genEvery:1000},
  {selRate:.4,mutBase:.15,genEvery:300},{selRate:.5,mutBase:.1,genEvery:1500},{selRate:.25,mutBase:.25,genEvery:600}];
function metaStep(U){
  const m=U.meta||(U.meta={arm:0,gens:0,ep:0,vp0:U.vg||0,vv0:U.vn||0,cfg:HP_SET.map(c=>({...c})),st:HP_SET.map(()=>({n:0,mean:0}))});
  if(++m.gens<POL.metaEpoch)return;
  const dv=(U.vn||0)-m.vv0,r=dv>0?clamp(((U.vg||0)-m.vp0)/dv*50,-.2,.2):0,s=m.st[m.arm];s.n++;s.mean+=(r-s.mean)/s.n;m.ep++;
  // o próprio conjunto de configurações evolui: a cada 8 épocas a pior (com ≥2 amostras) é trocada por uma mutação da melhor
  if(m.ep%8===0){let bi=0,wi=-1;m.st.forEach((x,i)=>{if(x.mean>m.st[bi].mean)bi=i;if(x.n>=2&&(wi<0||x.mean<m.st[wi].mean))wi=i});
    if(wi>=0&&wi!==bi){const b=m.cfg[bi];m.cfg[wi]={selRate:+clamp(b.selRate+randn()*.05,.2,.6).toFixed(3),mutBase:+clamp(b.mutBase*Math.exp(randn()*.3),.04,.35).toFixed(3),genEvery:Math.round(clamp(b.genEvery*Math.exp(randn()*.3),300,1500))};m.st[wi]={n:0,mean:0};
      logLine(`meta-aprendizado: config #${wi} descartada e substituída por mutação da #${bi}`,"i")}}
  let best=-Infinity,pk=0;m.st.forEach((x,i)=>{const sc=x.mean+(.05/Math.sqrt(x.n+1))*randn();if(sc>best){best=sc;pk=i}});
  m.arm=pk;m.gens=0;m.vp0=U.vg||0;m.vv0=U.vn||0;U.hp={...m.cfg[pk]};
  logLine(`meta-aprendizado: época com nota ${fmt(r,4)} · próxima config #${pk} (seleção ${U.hp.selRate}, mutação ${U.hp.mutBase}, ${U.hp.genEvery} lances/geração)`)}
function resetAgent(U,a){a.bank=a.start;a.peak=a.start;a.maxDD=0;a.hist=[1];a.dead=false;a.bets=0;a.wagered=0;
  a.winStreak=a.lossStreak=a.unit=0;a.prog=1;a.sit=false;a.pause=0;a.skips=0;a.gain=0;a.loss=0;a.mul=1;a.born=U.gen+1;a.rs=W();a.since=0;a.gov=false;a.sess={won:0,lost:0,n:0};a.sw=W();a.sstart=a.start;a.cur=null;a.run=null;a.coin=null}
function evolve(U){
  const pop=U.agents.slice().sort((x,y)=>y.score-x.score);if(pop.length<2)return;
  const k=Math.max(1,Math.floor(pop.length*(1-HP(U).selRate))),losers=new Set(pop.slice(k));
  pop.forEach(a=>{if(a.dead)losers.add(a)});
  for(let i=1;i<pop.length;i++)for(let j=0;j<i;j++)if(!losers.has(pop[j])&&gdist(pop[i].g,pop[j].g)<.25){losers.add(pop[i]);break}
  let parents=pop.filter(a=>!losers.has(a));if(!parents.length){parents=[pop[0]];losers.delete(pop[0])}
  const best=pop[0];
  // mutação adaptativa: sobe na estagnação ou perda de diversidade; desce quando o melhor progride
  if(best.score>U.lastBest+1e-9)U.mutMul=Math.max(.5,U.mutMul*.9);else U.mutMul=Math.min(POL.mutMax,U.mutMul*1.05);
  if(diversity(U)<.5)U.mutMul=Math.min(POL.mutMax,U.mutMul*1.2);
  U.lastBest=U.lastBest<=-1?best.score:.8*U.lastBest+.2*best.score;
  let immigrant=true;
  for(const a of losers){if(immigrant){a.g=randomGenome();a.book={};immigrant=false}else{const p1=pick(parents),p2=pick(parents);a.g=mutate((p1!==p2&&Math.random()<.5)?cross(p1.g,p2.g):p1.g,U.mutMul,HP(U).mutBase);a.book=JSON.parse(JSON.stringify(p1.book))}resetAgent(U,a)}
  if(best.dead)resetAgent(U,best);
  U.agents.forEach(a=>{a.since=0});U.gen++;if(U.live)metaStep(U);
  U.bestGenome={...best.g,agente:best.name,apostas:best.rs.n,score:+best.score.toFixed(4)};
  logLine(`geração ${U.gen}: campeão ${best.name} score ${fmt(best.score,4)} · ${losers.size} substituídos · mutação ×${U.mutMul.toFixed(2)} · diversidade ${diversity(U).toFixed(2)}`);
}

/* ---- liquidação de uma aposta (comum a sim e live) ---- */
function settle(U,a,arm,res){
  a.learn(U,res,U.live);if(!a.sit){U.vp=(U.vp||0)+res.profit*U.scale;U.vv=(U.vv||0)+res.bet*U.scale}
  observe(U,res,a.sit)}
// parte compartilhada: UM roll real ensina todos os braços (contrafactual) e alimenta os detectores
function observe(U,res,sat){
  const r=res.profit/res.bet;
  if(!sat)welford(U.ret,r);
  // aprendizado contrafactual: o roll revela o desfecho de TODOS os braços; controle virtual aleatório no mesmo roll
  const f=F(U),cArm=pick(ARMS),cc=ctxOf(U);let rc=0;
  for(const x of ARMS){const win=dice.wins(res.roll,x.target,x.side),v=win?f/x.chance-1:-1,s=U.shared[x.i];s.n++;s.sum+=v;s.sq+=v*v;if(cc>=0){const t=U.sharedC[cc][x.i];t.n++;t.sum+=v;t.sq+=v*v}if(U.cand&&x.i===U.cand.arm&&(U.cand.ctx<0||cc===U.cand.ctx))welford(U.cand.w,v);if(x===cArm)rc=v}
  welford(U.ctl,rc);if(!sat)welford(U.diff,r-rc);
  if(U.collectLate&&!sat){welford(U.late,r);welford(U.lateCtl,rc);welford(U.lateDiff,r-rc)}
  if(!U.pred){U.pred=newPred();predGuess(U.pred)}predLearn(U.pred,res.roll);
  U.bets++;if(!sat){U.wagered+=res.bet;U.pnl+=res.profit}U.prev=res.roll;
  diagUpdate(U,res.roll);U.rolls.push(res.roll);if(U.rolls.length>2500)U.rolls.splice(0,500);
  if(U.bets%25===0)refreshDrift(U);
}
/* ---- detectores de sequência: usam a distribuição inteira do roll, muito mais sensíveis que o EV de um braço ---- */
function diagUpdate(U,roll){
  const d=U.dg||(U.dg={n:0,bins:new Array(100).fill(0),ac:new Array(9).fill(0),last:[]});
  const x=(roll-50)/28.8675;d.n++;d.bins[Math.min(99,Math.floor(roll))]++;
  for(let k=1;k<=8;k++)if(d.last.length>=k)d.ac[k]+=x*d.last[d.last.length-k];
  d.last.push(x);if(d.last.length>8)d.last.shift()}
function diagStats(U){
  const d=U.dg;if(!d||d.n<500)return{n:d?d.n:0,chiZ:0,acZ:0,lag:0,flag:false};
  const ex=d.n/100;let chi=0;for(const o of d.bins)chi+=(o-ex)**2/ex;const df=99;
  const chiZ=(Math.cbrt(chi/df)-(1-2/(9*df)))/Math.sqrt(2/(9*df));      // Wilson–Hilferty: χ² → z
  let acZ=0,lag=0;for(let k=1;k<=8;k++){const z=d.ac[k]/Math.sqrt(Math.max(1,d.n-k));if(Math.abs(z)>Math.abs(acZ)){acZ=z;lag=k}}
  return{n:d.n,chiZ,acZ,lag,flag:chiZ>4||Math.abs(acZ)>4.5}}   // 4,5 ≈ Bonferroni sobre 8 lags
function refreshDrift(U){const w=U.rolls.slice(-400);if(w.length<100){return}
  ARMS.forEach(a=>{const[lo,hi]=dice.zone(a.target,a.side);let c=0;for(const r of w)if(r>=lo&&r<=hi)c++;U.drift[a.i]=a.chance/100-c/w.length})}
function refreshEdge(U){U.edge=bestZ(U);U.risk=U.edge.z>=POL.zEdge?1:.25}

/* ---- NOTA DE EVOLUÇÃO: agente treinado x agente aleatório, mesma banca e mesmos rolls ----
   É só medição: não aposta nada no site, não ensina ninguém e não entra no z.
   Cada par joga até as duas bancas caírem à metade ou completarem evBets jogadas. */
const EVC={pairs:16,bets:300,block:300};
const PROBES=new WeakMap();
const evZero=()=>({broke:0,bets:0,left:0,stake:0});
function mkProbe(U,trained,c0){
  const alive=U.agents.filter(a=>!a.dead),src=trained&&alive.length?pick(alive):null;
  const a=new Agent(0,src?{...src.g}:randomGenome(),POL.paperBank);
  a.startRun=function(){const t=tierOf(this,U.coinMin);let best=null,top=-Infinity;
    for(const[k,x]of Object.entries(src&&src.book[t]||{})){const v=x.sum/(x.n+5);if(x.n>=5&&v>top){top=v;best=k}}
    const[s,d]=best?best.split("|"):bookPick({},t);this.cur=s;this.run={t,d:+d,n:0,c0:this.coin}};
  a.coin=c0;return{a,c0,n:0,stake:0,done:false,broke:false}}
function probeBet(U,p,roll){if(p.done)return;const a=p.a,min=U.coinMin;
  if(!a.run||a.run.n>=a.run.d)a.startRun();
  const arm=a.chooseArm(U),bet=Math.min(a.coin,Math.max(min,a.stake(U,arm,a.bank)/a.bank*a.coin)),win=dice.wins(roll,arm.target,arm.side);
  if(a.sit){p.n++;a.run.n++;if(p.n>=EVC.bets)p.done=true;return}
  p.stake+=bet/a.coin;a.coin+=win?bet*(F(U)/arm.chance-1):-bet;a.bank=a.start*a.coin/p.c0;
  a.progress(win);a.bets++;p.n++;a.run.n++;a.peak=Math.max(a.peak,a.bank);
  if(win){a.winStreak++;a.lossStreak=0;a.unit=Math.max(0,a.unit-1)}else{a.lossStreak++;a.winStreak=0;a.unit++}
  if(a.bank>=a.sstart*(1+a.g.target)||a.bank<=a.sstart*(1-a.g.stop))a.sstart=a.bank;
  if(a.coin<=p.c0*.5){p.done=p.broke=true}else if(p.n>=EVC.bets)p.done=true}
function evalStep(U,roll,control){   // chamar ANTES de observe(): a decisão não pode ver o roll atual
  let ps=PROBES.get(U);if(!ps)PROBES.set(U,ps=[]);
  const ev=U.ev||(U.ev={n:0,t:evZero(),r:evZero(),hist:[]});
  for(let i=0;i<EVC.pairs;i++){
    if(!ps[i]){const c0=drawCoin(U.coinMin)*100;ps[i]={t:mkProbe(U,!control,c0),r:mkProbe(U,false,c0)}}
    const q=ps[i];probeBet(U,q.t,roll);probeBet(U,q.r,roll);
    if(q.t.done&&q.r.done){
      for(const k of["t","r"]){const p=q[k],s=ev[k];s.broke+=p.broke;s.bets+=p.n;s.left+=Math.min(p.a.coin/p.c0,3);s.stake+=p.stake/p.n}
      ps[i]=null;
      if(++ev.n>=EVC.block){const f=s=>({broke:s.broke/ev.n,bets:s.bets/ev.n,left:s.left/ev.n,stake:s.stake/ev.n});
        ev.hist.push({rolls:U.bets,t:f(ev.t),r:f(ev.r)});if(ev.hist.length>200)ev.hist.shift();
        ev.n=0;ev.t=evZero();ev.r=evZero()}}
  }}

/* ---- LABORATÓRIO DE PROGRAMAS DE LUCRO: 24 "modos automáticos" completos que jogam cada roll real na banca virtual ----
   Cada programa: sequência de multiplicadores, lado, incremento da aposta na perda e no ganho, subir o multiplicador na perda,
   limite de passos, stop win e stop loss. Cada sessão começa com banca 1; a nota é o lucro médio por sessão (com o rakeback). */
const LAB_N=24,LAB_EVERY=3000;
const LOWCH=[2,5,10,20,35];   // chances baixas = multiplicadores altos (x2,8 a x49,5): foco pedido
const newProg=()=>({base:+(10**rnd(-2,-3.3)).toFixed(5),recover:Math.random()<.6,seq:Array.from({length:1+Math.floor(rnd(4))},()=>pick(Math.random()<.85?LOWCH:CHANCES)).sort((a,b)=>b-a),
  side:pick(["ABOVE","BELOW","alt","pred","anti"]),conf:pick([0,0,.005,.01,.02]),lossInc:pick([0,25,50,100,150]),winInc:pick([-100,-100,0,25,50]),stepUp:Math.random()<.5,
  maxStep:2+Math.floor(rnd(8)),stopWin:pick([.03,.05,.1,.2,.5,1]),stopLoss:pick([.1,.2,.3,.5,1])});
const labState=p=>({debt:0,p,bank:1,sstart:1,scale:1,idx:0,step:0,flip:0,bets:0,ses:W(),sesWin:0,ret:W(),vol:0,pnl:0,elite:false,oos:{ses:W(),ret:W(),win:0,vol:0,pnl:0}});
function wMerge(a,b){if(!b.n)return;if(!a.n){Object.assign(a,b);return}const n=a.n+b.n,d=b.mean-a.mean;a.m2+=b.m2+d*d*a.n*b.n/n;a.mean+=d*b.n/n;a.n=n}
const progText2=p=>`${p.side==="alt"?"alterna":p.side==="pred"?"segue o previsor":p.side==="anti"?"contraria o previsor":p.side==="ABOVE"?"acima":"abaixo"} · x${fmt(99/p.seq[0],1)}${p.seq.length>1?" a x"+fmt(99/p.seq[p.seq.length-1],1):""}${p.stepUp?" (sobe na perda)":""}${p.conf?" · multiplicador máximo se o previsor passar de "+fmt(50+p.conf*100,1)+"%":""}${p.recover?" · recupera as perdas na próxima vitória":""} · perda ${p.lossInc?"+"+p.lossInc+"%":"mantém"} · ganho ${p.winInc===-100?"volta à base":p.winInc?"+"+p.winInc+"%":"mantém"} · até ${p.maxStep} passos · base ${fmt(p.base*100,2)}% · win +${p.stopWin*100}% / loss −${p.stopLoss*100}%`;
function labStep(U,roll){
  const L=U.lab||(U.lab={gen:0,at:0,list:Array.from({length:LAB_N},()=>labState(newProg()))}),rk=rakeRate(U),f=F(U);
  for(const s of L.list){const p=s.p;
    const pn=U.pred?U.pred.next:.5,fav=pn<.5?"BELOW":"ABOVE",
      // previsor confiante (distância de 50% >= conf): usa o multiplicador mais alto da sequência; senão, o passo normal
      chance=(p.conf>0&&Math.abs(pn-.5)>=p.conf)?p.seq[p.seq.length-1]:p.seq[Math.min(s.idx,p.seq.length-1)],
      side=p.side==="alt"?(s.flip%2?"BELOW":"ABOVE"):p.side==="pred"?fav:p.side==="anti"?(fav==="ABOVE"?"BELOW":"ABOVE"):p.side;
    const arm=ARMS.find(a=>a.side===side&&a.chance===chance),mult=f/chance,unit=s.bank*p.base*s.scale,   // recover: aposta o suficiente para, na próxima vitória, pagar a dívida da sequência e ainda lucrar uma unidade base
      bet=Math.min(s.bank,p.recover&&s.debt>0?Math.max(unit,(s.debt+s.bank*p.base)/(mult-1)):unit),win=dice.wins(roll,arm.target,arm.side),
      profit=win?bet*(f/chance-1):-bet,gain=profit+bet*rk;
    s.debt=win?0:s.debt+bet;s.bank+=gain;s.bets++;s.vol+=bet;s.pnl+=gain;welford(s.ret,gain/bet);s.flip++;
    if(win){s.step=0;if(p.winInc===-100){s.scale=1;s.idx=0}else s.scale=Math.min(64,s.scale*(1+p.winInc/100))}
    else{s.step++;s.scale=Math.min(64,s.scale*(1+p.lossInc/100));if(p.stepUp)s.idx=Math.min(p.seq.length-1,s.idx+1);
      if(s.step>p.maxStep){s.step=0;s.scale=1;s.idx=0}}   // desiste da perseguição
    if(s.bank>=s.sstart*(1+p.stopWin)||s.bank<=s.sstart*(1-p.stopLoss)||s.bank<1e-6){
      const r=s.bank/s.sstart-1;welford(s.ses,r);if(r>0)s.sesWin++;s.bank=1;s.sstart=1;s.scale=1;s.idx=0;s.step=0}}
  if(++L.at>=LAB_EVERY)labEvolve(U)}
// Seleção usa só a geração atual. O resultado EXIBIDO (oos) soma apenas gerações jogadas depois de o programa já ter sido escolhido: sem viés de sorte.
const labScore=s=>s.ses.n<8?-Infinity:s.ses.mean-wSE(s.ses);
function labEvolve(U){const L=U.lab;L.at=0;L.gen++;
  for(const s of L.list)if(s.elite){wMerge(s.oos.ses,s.ses);wMerge(s.oos.ret,s.ret);s.oos.win+=s.sesWin;s.oos.vol+=s.vol;s.oos.pnl+=s.pnl}
  const rank=L.list.slice().sort((a,b)=>labScore(b)-labScore(a)),keep=rank.slice(0,8);
  for(const s of keep){s.elite=true;s.ses=W();s.ret=W();s.sesWin=0;s.vol=0;s.pnl=0;s.bank=1;s.sstart=1;s.scale=1;s.idx=0;s.step=0}
  const mut=p=>{const q=JSON.parse(JSON.stringify(p));
    if(Math.random()<.4)q.base=+clamp(q.base*Math.exp(randn()*.5),.0003,.03).toFixed(5);
    if(Math.random()<.4)q.seq=q.seq.map(c=>Math.random()<.3?pick(LOWCH):c).sort((a,b)=>b-a);if(Math.random()<.1)q.recover=!q.recover;
    if(Math.random()<.2)q.seq.length<6?q.seq.push(pick(LOWCH)):q.seq.pop(),q.seq.sort((a,b)=>b-a);
    if(!q.seq.length)q.seq=[pick(CHANCES)];
    if(Math.random()<.3)q.lossInc=pick([0,25,50,100,150]);if(Math.random()<.3)q.winInc=pick([-100,-100,0,25,50]);
    if(Math.random()<.2)q.side=pick(["ABOVE","BELOW","alt","pred","anti"]);if(Math.random()<.2)q.conf=pick([0,.005,.01,.02]);if(Math.random()<.2)q.stepUp=!q.stepUp;
    if(Math.random()<.3)q.maxStep=clamp(q.maxStep+Math.round(randn()*1.5),1,12);
    if(Math.random()<.2)q.stopWin=pick([.03,.05,.1,.2,.5,1]);if(Math.random()<.2)q.stopLoss=pick([.1,.2,.3,.5,1]);return q};
  const keepSet=new Set(keep),next=[...keep];
  while(next.length<LAB_N)next.push(labState(next.length>=LAB_N-3?newProg():mut(pick(keep).p)));
  L.list=next;logLine(`laboratório de lucro, geração ${L.gen}: ${keep.length} programas mantidos, o resto substituído`)}
function labReport(U){const L=U.lab;if(!L)return null;
  return L.list.filter(s=>s.oos.ses.n>=5).map(s=>({txt:progText2(s.p),ses:s.oos.ses.n,win:s.oos.win/s.oos.ses.n,mean:s.oos.ses.mean,vol:s.oos.vol,perVol:s.oos.vol?s.oos.pnl/s.oos.vol:0,z:s.oos.ret.n>30?s.oos.ret.mean/wSE(s.oos.ret):0,n:s.oos.ret.n}))
    .sort((a,b)=>b.mean-a.mean).slice(0,6)}

/* ---- SIMULAÇÃO / AUTOTESTE ---- */
function simBet(U,amt,arm){
  let roll=Math.floor(Math.random()*10000)/100;
  if(U.bias>0&&Math.random()<U.bias)roll=Math.floor(Math.random()*2500)/100;   // viés oculto: parte dos rolls cai em 0–25
  if(U.seq>0&&U.lastRoll!=null&&Math.random()<U.seq)roll=U.lastRoll<50?Math.floor(Math.random()*2500)/100:75+Math.floor(Math.random()*2500)/100;   // dependência serial oculta
  U.lastRoll=roll;
  const win=dice.wins(roll,arm.target,arm.side),m=F(U)/arm.chance;
  return{roll,win,bet:amt,mult:m,profit:win?amt*(m-1):-amt,target:arm.target,side:arm.side}}
function simTick(U){
  if(U.total&&U.bets>=U.total*.75)U.collectLate=true;
  for(const a of U.agents){if(a.dead)continue;const arm=a.chooseArm(U),amt=a.stake(U,arm,a.bank);settle(U,a,arm,simBet(U,amt,arm))}
  refreshEdge(U);if(genReady(U))evolve(U)}
async function runSim(name,bias,total,seq){
  const U=mkU(name,{bias,seq:seq||0,total});buildSwarm(U);let lastUi=0;
  while(U.bets<total){
    const t=performance.now();while(performance.now()-t<20&&U.bets<total)simTick(U);
    const now=performance.now();if(now-lastUi>250){lastUi=now;HOOK.progress(name,U.bets/total);HOOK.render()}
    await sleep(0)}
  return U}
function judge(U,kind){
  const e=bestZ(U),ci=ciOf(U.ret),lci=ciOf(U.late),arm=e.arm>=0?ARMS[e.arm]:null;
  const dz=U.lateDiff.n>30?U.lateDiff.mean/wSE(U.lateDiff):0;
  const info={bestZ:e.z,zg:e.zg,zc:e.zc,arm:armLabel(e),ev:U.ret.mean,ciLo:ci?ci[0]:null,ciHi:ci?ci[1]:null,
    lateEv:U.late.mean,lateLo:lci?lci[0]:null,lateCtl:U.lateCtl.mean,diffZ:dz,bets:U.bets};
  if(kind==="seq")info.pass=e.zc>=POL.zEdge&&e.zc>e.zg&&!!lci&&lci[0]>0&&dz>2;
  else info.pass=kind==="fair"?(!(e.z>=POL.zEdge)&&!(ci&&ci[0]>0)&&dz<3)
    :(e.z>=POL.zEdge&&!!arm&&arm.side==="BELOW"&&!!lci&&lci[0]>0&&dz>2);
  return info}
const ST={running:false,result:null,promise:null};
function cachedTest(){const o=STORE.get(TKEY);return(o&&o.v===VER&&o.pass&&Date.now()-o.ts<864e5)?o:null}
function selfTest(){
  if(ST.promise)return ST.promise;
  ST.promise=(async()=>{
    ST.running=true;const out={v:VER,ts:Date.now()};
    for(const[key,bias,seq]of[["fair",0,0],["biased",POL.plantBias,0],["seq",0,POL.plantSeq]]){
      let info;for(let k=0;k<2;k++){const U=await runSim(key,bias,POL.simBets,seq);info=judge(U,key);info.tries=k+1;ST[key]=info;HOOK.render();if(info.pass)break}
      out[key]=info}
    out.pass=!!(out.fair.pass&&out.biased.pass&&out.seq.pass);ST.result=out;ST.running=false;
    STORE.set(TKEY,out);
    HOOK.render();return out})();
  return ST.promise}


if(typeof module!=="undefined"&&module.exports)module.exports={labStep,labReport,newProg,labEvolve,progText,rakeRate,EXPERTS,predZ,ruleText,newPred,evalStep,EVC,VER,POL,tierOf,ARMS,CHANCES,HOOK,STORE,ST,mkU,buildSwarm,Agent,settle,observe,HP,HP_SET,refreshEdge,evolve,genReady,selfTest,cachedTest,
  bestZ,diagStats,simTick,armLabel,ctxOf,postStats,diversity,dice,fmt,clamp,pick,W,welford,wSE,ciOf,F,runSim,judge,logLine};
