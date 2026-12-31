/* AIDA64-REACTOR — a responsive, animated, read-only dashboard. */
'use strict';
const $ = id => document.getElementById(id);
const state = { sensors: {}, mode: 'waiting', demo: false, reduced: false, gpuChoice: 'auto', autoGpu: null, historyCPU: [], historyGPU: [], gpuPeaks: {}, targets: {cpu: 0, gpu: 0, peak: 0}, displayed: {cpu: 0, gpu: 0, peak: 0}, lastGood: 0, lastLabel: '—', isPolling: false };
const query = new URLSearchParams(location.search);
const dash = $('dashboard');
const palette = { violet:'#ae8dff', cyan:'#62e4f1', pink:'#f1a3da' };
const maxPoints = 60;
const clamp = (v, lo=0, hi=100) => Math.min(hi, Math.max(lo, v));
const sane = v => typeof v === 'number' && Number.isFinite(v);
const getStore = (key, fallback) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } };
const setStore = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
state.gpuChoice = getStore('reactor.gpu', 'auto');
state.reduced = getStore('reactor.motion', matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full') === 'reduced';
state.demo = query.get('demo') === '1';
const customName=query.get('name');
if(customName&&/^[A-Za-z0-9 _-]{1,20}$/.test(customName)){
  $('deviceName').textContent=customName.toUpperCase();
  $('projectWord').textContent='REACTOR';
  document.title=customName.toUpperCase()+' // REACTOR';
}

function value(...ids){ for (const id of ids) { const v = state.sensors[id]?.value; if (sane(v)) return v; } return null; }
function gpuValue(index,suffix, prefix='SGPU'){ return value(prefix+index+suffix); }
function gpuList(){
  const ids = new Set();
  for(const k of Object.keys(state.sensors)) { const m=k.match(/^(?:SGPU|TGPU|FGPU|PGPU)(\d+)/); if(m) ids.add(Number(m[1])); }
  return [...ids].sort((a,b)=>a-b);
}
function gpuIndex(){
  const ids = gpuList();
  if (state.gpuChoice !== 'auto' && ids.includes(Number(state.gpuChoice))) return Number(state.gpuChoice);
  if(!ids.length) return 1;
  if(state.autoGpu && ids.includes(state.autoGpu)) return state.autoGpu;
  state.autoGpu = ids.slice().sort((a,b)=>{
    const mem = i => gpuValue(i,'TOTALDEMEM') ?? gpuValue(i,'DEMEM') ?? gpuValue(i,'USEDDEMEM') ?? 0;
    return mem(b)-mem(a) || (gpuValue(b,'UTI')??0)-(gpuValue(a,'UTI')??0) || a-b;
  })[0];
  return state.autoGpu;
}
const integer = v => sane(v) ? String(Math.round(v)) : '—';
const pct = v => sane(v) ? `${Math.round(clamp(v))}%` : '—%';
const temp = v => sane(v) ? `${Math.round(v)}°C` : '—';
const ghz = v => sane(v) ? `${(v/1000).toFixed(2)} GHz` : '—';
const mhz = v => sane(v) ? `${Math.round(v)} MHz` : '—';
const rpm = v => sane(v) ? `${Math.round(v)} RPM` : '—';
const watts = v => sane(v) ? `${Math.round(v)} W` : '—';
const gb = v => sane(v) ? `${(v/1024).toFixed(1)} GB` : '—';
function put(id, text){ $(id).textContent = text; }
function bar(id, v){ $(id).style.width = sane(v) ? `${clamp(v)}%` : '0%'; }
function fan(id, rpmValue){
  const el=$(id), active=sane(rpmValue)&&rpmValue>0;
  el.classList.toggle('running', active && !state.reduced);
  // Visual rate scales with measured RPM, but is intentionally slowed to avoid aliasing.
  el.style.setProperty('--fan-duration', active ? `${clamp(1.8-rpmValue/2200,.25,1.8)}s` : '1s');
}
function historyPush(history, v){ history.push(sane(v)?clamp(v):null); if(history.length>maxPoints)history.shift(); }
function clearHistory(){ state.historyCPU=[];state.historyGPU=[];state.gpuPeaks={};state.autoGpu=null; }
function readReference(id){
  const raw=getStore(`reactor.gpuRef.${id}`,'');
  const n=Number(raw);return raw&&Number.isFinite(n)&&n>=100&&n<=10000?n:null;
}
function formatSigned(n,digits=0){return `${n>0?'+':n<0?'−':''}${Math.abs(n).toFixed(digits)}`;}
function fpsReading(){
  const aida=value('SAIDAFPS'),rtss=value('SRTSSFPS');
  if(sane(aida)&&aida>0)return {fps:aida,source:state.demo?'DEMO':'AIDA'};
  if(sane(rtss)&&rtss>0)return {fps:rtss,source:'RTSS'};
  return {fps:null,source:'NO SIGNAL'};
}

function gather(){
  const gpuId=gpuIndex(), ids=gpuList();
  const cpuLoad=value('SCPUUTI'), gpuLoad=gpuValue(gpuId,'UTI'), ramLoad=value('SMEMUTI');
  const cpuTemp=value('TCPU','TCPUPKG','TCPUDIO','TCPU1'), gpuTemp=value('TGPU'+gpuId,'TGPU'+gpuId+'GPU1');
  const cpuFan=value('FCPU','FCPU1','FCPUOPT'), gpuFan=value('FGPU'+gpuId), caseFan=value('FCHA1','FSYS','FCHA2');
  const cpuClock=value('SCPUCLK'), gpuClock=gpuValue(gpuId,'CLK'), vram=gpuValue(gpuId,'USEDDEMEM');
  const driveTemps=Object.keys(state.sensors).filter(k=>/^THDD\d+(?:TS\d+)?$|^TM2\d*$/.test(k)).map(k=>value(k)).filter(sane);
  const peak = [cpuLoad,gpuLoad].filter(sane);
  return { gpuId,ids,cpuLoad,gpuLoad,ramLoad,cpuTemp,gpuTemp,cpuFan,gpuFan,caseFan,cpuClock,gpuClock,vram,peak:peak.length?Math.max(...peak):null,drive:driveTemps.length?Math.max(...driveTemps):null };
}

// REACTOR_FX_BEGIN - pure, testable sensor event state machine.
const REACTOR_LIMITS=Object.freeze({cpuWarm:70,cpuStage2:80,cpuRelease:67,cpuStage2Release:77,gpuWarm:80,gpuRelease:76,loadOn:90,loadOff:80,cooldownMs:10000});
function createReactorFX(){
  let cpu=0,gpu=false,load=false,coolingUntil=0,previous='offline',entered=0,source='';
  return function update(v,mode,now){
    const good=mode==='live'||mode==='demo';
    if(!good||mode!==source){cpu=0;gpu=false;load=false;coolingUntil=0;previous='offline';entered=now;source=mode;}
    if(good){
      const hadCpu=cpu>0,hadGpu=gpu,hadHeat=hadCpu||hadGpu;
      if(!sane(v.cpuTemp))cpu=0;
      else if(v.cpuTemp>=REACTOR_LIMITS.cpuStage2)cpu=2;
      else if(cpu===2&&v.cpuTemp>REACTOR_LIMITS.cpuStage2Release)cpu=2;
      else if(v.cpuTemp>=REACTOR_LIMITS.cpuWarm||(cpu>0&&v.cpuTemp>REACTOR_LIMITS.cpuRelease))cpu=1;
      else cpu=0;
      gpu=sane(v.gpuTemp)&&(v.gpuTemp>=REACTOR_LIMITS.gpuWarm||(gpu&&v.gpuTemp>REACTOR_LIMITS.gpuRelease));
      load=sane(v.peak)&&(v.peak>=REACTOR_LIMITS.loadOn||(load&&v.peak>REACTOR_LIMITS.loadOff));
      const heat=cpu>0||gpu;
      // Loss of a sensor is not a genuine cooldown.
      if(!heat&&hadHeat&&(!hadCpu||sane(v.cpuTemp))&&(!hadGpu||sane(v.gpuTemp)))coolingUntil=now+REACTOR_LIMITS.cooldownMs;
      if(heat)coolingUntil=0;
    }
    const event=!good?'offline':cpu===2?'cpu2':cpu===1&&gpu?'dual':cpu===1?'cpu1':gpu?'gpu':now<coolingUntil?'cooldown':load?'engaged':'normal';
    if(event!==previous){entered=now;previous=event;}
    return {event,cpu,gpu,load,entered,coolingUntil};
  };
}
// REACTOR_FX_END
const updateFX=createReactorFX();
const fxLooks={
  offline:{rgb:'107,115,152',color:'#8490b6',light:'#b4bdd2'},
  normal:{rgb:'155,105,255',color:'#b38aff',light:'#dfcbff'},
  engaged:{rgb:'185,86,255',color:'#ce82ff',light:'#efcaff'},
  cpu1:{rgb:'255,135,44',color:'#ff9d48',light:'#ffe1a6'},
  dual:{rgb:'255,119,49',color:'#ff8e51',light:'#ffe0b1'},
  cpu2:{rgb:'255,65,91',color:'#ff687c',light:'#ffd3d0'},
  gpu:{rgb:'255,181,63',color:'#ffd071',light:'#fff0bc'},
  cooldown:{rgb:'64,193,255',color:'#6edfff',light:'#d3faff'}
};
state.fx={event:'offline',cpu:0,gpu:false,load:false,entered:performance.now()};
state.demoStarted=performance.now();
const demoScene=query.get('scene')||'cycle';
function syncFX(v){
  const fx=state.fx=updateFX(v,state.mode,performance.now());
  dash.dataset.event=fx.event;dash.dataset.cpuThermal=String(fx.cpu);dash.dataset.gpuThermal=fx.gpu?'1':'0';
  const ct=sane(v.cpuTemp)?Math.round(v.cpuTemp)+'\u00b0C':'-';
  const gt=sane(v.gpuTemp)?Math.round(v.gpuTemp)+'\u00b0C':'-';
  const info={
    offline:[state.mode==='stale'?'SIGNAL INTERRUPTED':'AWAITING TELEMETRY',state.mode==='stale'?'SIGNAL LOST':'NO DATA'],
    normal:['HARDWARE TELEMETRY',v.peak===null?'NO DATA':v.peak>=30?'ACTIVE':'IDLE'],
    engaged:['REACTOR ENGAGED / '+pct(v.peak)+' LOAD','ENGAGED'],
    cpu1:['THERMAL SURGE / CPU '+ct,'THERMAL SURGE'],
    dual:['DUAL THERMAL / CPU '+ct+' / GPU '+gt,'DUAL THERMAL'],
    cpu2:['THERMAL STAGE 2 / CPU '+ct,'STAGE 2'],
    gpu:['GPU THERMAL / '+gt,'GPU HEAT'],
    cooldown:['THERMAL STABILIZING','COOLDOWN']
  }[fx.event];
  put('eventBanner',info[0]);put('coreMode',info[1]);
  $('eventBanner').title=state.demo?'Simulated event preview':info[0];
  $('cpuTemp').parentElement.classList.toggle('hot',fx.cpu>0);
  $('gpuTemp').parentElement.classList.toggle('hot',fx.gpu);
}
function updateDisplay(pushHistory=false){
  const v=gather();
  put('cpuTemp',integer(v.cpuTemp)); put('gpuTemp',integer(v.gpuTemp));
  put('cpuLoad',pct(v.cpuLoad)); put('gpuLoad',pct(v.gpuLoad)); put('ramLoad',integer(v.ramLoad));
  put('cpuClock',ghz(v.cpuClock)); put('gpuClock',ghz(v.gpuClock)); put('cpuPower',watts(value('PCPUPKG','PCPU')));
  if(pushHistory&&(state.mode==='live'||state.mode==='demo')&&sane(v.gpuClock)&&v.gpuClock>0){state.gpuPeaks[v.gpuId]=Math.max(state.gpuPeaks[v.gpuId]||0,v.gpuClock);}
  put('gpuPeak',ghz(state.gpuPeaks[v.gpuId]??null));
  const reference=readReference(v.gpuId),delta=reference!==null&&sane(v.gpuClock)?v.gpuClock-reference:null;
  const deltaEl=$('gpuDelta');
  deltaEl.textContent=delta!==null?`${formatSigned(delta)} (${formatSigned(delta/reference*100,1)}%)`:reference===null?'Set ref.':'—';
  deltaEl.classList.toggle('above',delta!==null&&delta>0);deltaEl.classList.toggle('below',delta!==null&&delta<0);
  deltaEl.title=reference===null?'Tap REF to set a stock-clock reference.':`Current GPU clock minus ${reference} MHz reference; not an OC profile detector.`;
  put('cpuFan',rpm(v.cpuFan)); put('gpuFan',rpm(v.gpuFan)); put('caseFan',rpm(v.caseFan));
  put('gpuVram',gb(v.vram)); put('ramUsed',gb(value('SMEMUSED'))); put('ramClock',mhz(value('SMEMCLK')));
  put('boardTemp',temp(value('TMOBO'))); put('driveTemp',temp(v.drive));
  put('coreCpu',pct(v.cpuLoad)); put('coreGpu',pct(v.gpuLoad));
  // Keep simulated data visibly marked and never substitute it for missing live sensors.
  put('gpuLabel', `GPU ${v.gpuId} · ${state.gpuChoice==='auto'?'AUTO':'SELECTED'}`);
  $('gpuCycle').hidden=v.ids.length<2;
  bar('cpuBar',v.cpuLoad);bar('gpuBar',v.gpuLoad);bar('ramBar',v.ramLoad);
  fan('cpuFanIcon',v.cpuFan);fan('gpuFanIcon',v.gpuFan);fan('caseFanIcon',v.caseFan);
  $('cpuTemp').parentElement.classList.toggle('hot',sane(v.cpuTemp)&&v.cpuTemp>=85);
  $('gpuTemp').parentElement.classList.toggle('hot',sane(v.gpuTemp)&&v.gpuTemp>=85);
  const frame=fpsReading();put('fps',integer(frame.fps));put('fpsSource',frame.source);$('fps').parentElement.classList.toggle('inactive',frame.fps===null);
  state.targets={cpu:clamp(v.cpuLoad??0)/100,gpu:clamp(v.gpuLoad??0)/100,peak:clamp(v.peak??0)/100};
  const core=$('coreValue');core.replaceChildren(document.createTextNode(integer(v.peak)),Object.assign(document.createElement('small'),{textContent:'%'}));
  syncFX(v);
  dash.style.setProperty('--load',String(state.targets.peak));
  if(pushHistory){historyPush(state.historyCPU,v.cpuLoad);historyPush(state.historyGPU,v.gpuLoad);}
  drawTrend($('cpuChart'),state.historyCPU,palette.violet);drawTrend($('gpuChart'),state.historyGPU,palette.cyan);
}

function status(mode, detail){
  state.mode=mode;
  $('connection').className=`connection ${mode}`;
  put('connectionText',({live:'LIVE',demo:'DEMO',waiting:'WAITING',stale:'STALE'})[mode]||'OFFLINE');
  const label=mode==='live'?'LOCAL / AIDA64 LIVE':mode==='demo'?'SIMULATED SENSOR DATA':mode==='stale'?'SIGNAL LOST / LAST READING':'LOCAL / WAITING FOR AIDA64';
  put('sourceText',label);$('sourceText').title=detail||label;
  $('demoToggle').textContent=state.demo?'Return to live':'Preview animation';
}

function demoSample(){
  const t=performance.now()/1000;
  const wave=(base,amp,speed,offset=0)=>base+amp*Math.sin(t*speed+offset);
  const sample={TCPU:wave(57,7,.13),TGPU1:wave(63,8,.11,1),SCPUUTI:wave(39,24,.25),SGPU1UTI:wave(67,28,.17,2),SCPUCLK:wave(4700,420,.22),SGPU1CLK:wave(2480,260,.15),PCPUPKG:wave(71,22,.2),FCPU:wave(1360,220,.15),FGPU1:wave(1420,310,.11),FCHA1:wave(840,120,.09),SGPU1USEDDEMEM:wave(7280,1120,.08),SMEMUTI:wave(46,4,.08),SMEMUSED:wave(15000,1300,.07),SMEMCLK:3000,TMOBO:wave(34,3,.09),THDD1:wave(39,2,.06),SAIDAFPS:wave(118,22,.41)};
  // A complete animation showcase without heating or stressing the real machine.
  const elapsed=(performance.now()-state.demoStarted)/1000, cycle=elapsed%43;
  const scene=demoScene==='cycle'?(cycle<5?'idle':cycle<11?'load':cycle<18?'thermal':cycle<24?'stage2':cycle<30?'gpu':cycle<40?'recovery':'idle'):demoScene;
  const simulated={
    idle:[52,53,15,24],load:[64,69,78,96],thermal:[74,69,82,87],
    stage2:[83,74,93,96],gpu:[65,82,67,93],dual:[75,82,86,93],recovery:[64,71,24,34],
    cooldown:elapsed<3?[75,65,88,55]:[64,67,22,32]
  }[scene]||[57,63,40,67];
  sample.TCPU=simulated[0]+Math.sin(t*.9)*.6;sample.TGPU1=simulated[1]+Math.sin(t*.7)*.6;
  sample.SCPUUTI=simulated[2]+Math.sin(t*.8)*1.2;sample.SGPU1UTI=simulated[3]+Math.sin(t*.6)*1.2;
  sample.FCPU=850+Math.max(0,sample.TCPU-48)*42;sample.FGPU1=700+Math.max(0,sample.TGPU1-48)*35;
  return Object.fromEntries(Object.entries(sample).map(([key,v])=>[key,{value:Math.round(v*10)/10,label:key}]));
}

async function poll(){
  if(state.demo){state.sensors=demoSample();status('demo','Preview only: readings are simulated');put('lastUpdate','DEMO');updateDisplay(true);return;}
  if(state.isPolling)return;
  state.isPolling=true;
  const abort=new AbortController();const timeout=setTimeout(()=>abort.abort(),2500);
  try{
    const res=await fetch('/api/telemetry',{cache:'no-store',signal:abort.signal});if(!res.ok)throw Error('HTTP '+res.status);
    const data=await res.json();
    if(state.demo)return;
    if(data.status==='live'&&data.sensors&&Object.keys(data.sensors).length){
      state.sensors=data.sensors;state.lastGood=Date.now();state.lastLabel=new Date(data.timestamp||Date.now()).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
      status('live',data.detail);put('lastUpdate',state.lastLabel);updateDisplay(true);
    }else{
      state.sensors={};state.lastGood=0;status('waiting',data.detail);put('lastUpdate','—');updateDisplay(true);
    }
  }catch(err){
    if(!state.demo){if(state.lastGood&&Date.now()-state.lastGood<10000){status('stale','Connection interrupted; values are not live');put('lastUpdate',state.lastLabel);}else{state.sensors={};status('waiting','Cannot reach REACTOR telemetry bridge');put('lastUpdate','—');}updateDisplay(true);}
  }finally{clearTimeout(timeout);state.isPolling=false;}
}

function canvasSize(canvas){
  const rect=canvas.getBoundingClientRect();
  const w=Math.max(1,Math.round(rect.width)),h=Math.max(1,Math.round(rect.height)),dpr=Math.min(window.devicePixelRatio||1,1.5);
  const dw=Math.max(1,Math.round(w*dpr)),dh=Math.max(1,Math.round(h*dpr));
  if(canvas.width!==dw||canvas.height!==dh){canvas.width=dw;canvas.height=dh;}
  const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);return {ctx,w,h};
}
function drawTrend(canvas,history,color){
  const {ctx,w,h}=canvasSize(canvas);if(w<=2||h<=2)return;
  ctx.clearRect(0,0,w,h);ctx.lineWidth=1;
  ctx.strokeStyle='#42476144';for(let i=1;i<=3;i++){let y=h*i/4;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
  if(history.filter(sane).length<2)return;
  const offset=maxPoints-history.length;
  const pts=history.map((v,i)=>({x:(offset+i)/(maxPoints-1)*w,y:sane(v)?h-2-clamp(v)/100*(h-4):null}));
  ctx.beginPath();let run=false;let first=null,last=null;
  for(const p of pts){if(p.y===null){run=false;continue;}if(!run){ctx.moveTo(p.x,p.y);run=true;if(!first)first=p;}else ctx.lineTo(p.x,p.y);last=p;}
  ctx.strokeStyle=color;ctx.lineWidth=1.45;ctx.stroke();if(last&&first){ctx.lineTo(last.x,h);ctx.lineTo(first.x,h);ctx.closePath();const gradient=ctx.createLinearGradient(0,0,0,h);gradient.addColorStop(0,color+'49');gradient.addColorStop(1,color+'00');ctx.fillStyle=gradient;ctx.fill();}
}

const TAU=Math.PI*2;
let lastDraw=0,lastFrame=0,phase=0;
function arc(ctx,cx,cy,r,start,end,color,width,shadow=0){if(r<=0||end<=start)return;ctx.beginPath();ctx.arc(cx,cy,r,start,end);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineCap='round';ctx.shadowColor=color;ctx.shadowBlur=shadow;ctx.stroke();ctx.shadowBlur=0;}
function drawReactor(now){
  const {ctx,w,h}=canvasSize($('reactorCanvas'));ctx.clearRect(0,0,w,h);if(w<10||h<10)return;
  const cx=w/2,cy=h/2,R=Math.min(w,h)*.468;
  const intensity=state.displayed.peak, motion=state.reduced?0:phase;
  const fx=state.fx,look=fxLooks[fx.event]||fxLooks.normal,hot=fx.cpu>0||fx.gpu,energy=hot ? .95 : fx.load ? 1 : .26+intensity*.5;
  const glow=ctx.createRadialGradient(cx,cy,R*.10,cx,cy,R*1.20);
  glow.addColorStop(0,`rgba(${look.rgb},${.10+.19*energy})`);
  glow.addColorStop(.48,`rgba(${look.rgb},${.045+.08*energy})`);
  glow.addColorStop(1,`rgba(${look.rgb},0)`);
  ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);
  // Outside instrument scale: fine calibrated marks, stable against the moving inner rings.
  for(let i=0;i<60;i++){let a=i/60*TAU-Math.PI/2;let outer=R*.99,inner=R*(i%5===0?.91:.95);ctx.beginPath();ctx.moveTo(cx+Math.cos(a)*inner,cy+Math.sin(a)*inner);ctx.lineTo(cx+Math.cos(a)*outer,cy+Math.sin(a)*outer);ctx.lineWidth=i%5===0?1.4:1;ctx.strokeStyle=i%5===0?'#8f82b7a0':'#5c527a80';ctx.stroke();}
  arc(ctx,cx,cy,R*.85,0,TAU,'#44305f',1.5);arc(ctx,cx,cy,R*.71,0,TAU,'#273948',1.5);
  // True CPU/GPU normalized load arcs; no fake data is used for the live arcs.
  const start=-Math.PI/2,gap=.09,sweep=TAU-gap*2;
  arc(ctx,cx,cy,R*.85,start+gap,start+TAU-gap,'#332742',Math.max(4,R*.043));
  arc(ctx,cx,cy,R*.71,start+gap,start+TAU-gap,'#20353e',Math.max(4,R*.043));
  const cpu=state.displayed.cpu,gpu=state.displayed.gpu;
  if(cpu>.001)arc(ctx,cx,cy,R*.85,start+gap,start+gap+sweep*cpu,fx.cpu?look.color:palette.violet,Math.max(4,R*.043),5+intensity*10);
  if(gpu>.001)arc(ctx,cx,cy,R*.71,start+gap,start+gap+sweep*gpu,fx.gpu?fxLooks.gpu.color:palette.cyan,Math.max(4,R*.043),4+intensity*8);
  // Decorative rotating segmented inner ring, deliberately independent from numeric gauges.
  for(let i=0;i<8;i++){const a=i*TAU/8+motion*.33;arc(ctx,cx,cy,R*.57,a,a+.19+(i%2)*.09,i%2===0?look.color+'70':'#62e4f134',Math.max(1.3,R*.014));}
  for(let i=0;i<4;i++){const a=i*TAU/4-motion*.18;arc(ctx,cx,cy,R*.63,a,a+.35,look.color+'70',1.1);}
  // Subtle particles respond to workload; deterministic and low-cost for the A13.
  for(let i=0;i<(hot||fx.load?28:18);i++){
    let a=i*2.399963+motion*(.17+(i%4)*.045)*(i%2?1:-1),radius=R*(.56+((i*17)%31)/100),p=.45+.4*Math.sin(motion*.92+i);
    ctx.beginPath();ctx.arc(cx+Math.cos(a)*radius,cy+Math.sin(a)*radius,Math.max(.65,R*.012)*(1+.6*intensity),0,TAU);ctx.fillStyle=`rgba(${look.rgb},${(.12+.22*intensity)*p})`;ctx.fill();
  }
  // Segmented containment cage, illuminated plasma and travelling energy packets.
  // All moving effects are decorative; the numeric load arcs above remain measured.
  const active=fx.event!=='normal'&&fx.event!=='offline';
  for(let i=0;i<12;i++){
    const a=i*TAU/12+motion*.11, illumination=.25+.55*(.5+.5*Math.sin(motion*1.65-i*.73));
    arc(ctx,cx,cy,R*.945,a+.055,a+.30,active?look.color+Math.round(illumination*195).toString(16).padStart(2,'0'):'#594b7770',Math.max(1.1,R*.018));
  }
  const streamCount=active?12:6;
  for(let i=0;i<streamCount;i++){
    const a=i*TAU/streamCount-motion*(.48+.18*energy),rad=R*(.66+((i*13)%19)/100);
    const len=.035+.12*energy;
    arc(ctx,cx,cy,rad,a,a+len,look.color+'9e',Math.max(.8,R*.016));
    const tip=a+len;
    ctx.beginPath();ctx.arc(cx+Math.cos(tip)*rad,cy+Math.sin(tip)*rad,Math.max(.8,R*.015),0,TAU);ctx.fillStyle=look.light;ctx.fill();
  }
  // Containment brackets provide a crisp instrument-like frame on wide displays.
  if(w>h*1.18){
    const side=Math.min((w/2-R)*.70,40),x0=cx-R-3,x1=cx+R+3;
    if(side>7)for(const sign of [-1,1]){
      const x=sign<0?x0:x1,end=x+sign*side;
      ctx.beginPath();ctx.moveTo(x,cy-R*.43);ctx.lineTo(end,cy-R*.25);ctx.lineTo(end,cy+R*.25);ctx.lineTo(x,cy+R*.43);
      ctx.strokeStyle=look.color+'66';ctx.lineWidth=1.2;ctx.stroke();
      ctx.beginPath();ctx.arc(end,cy-R*.17+R*.34*(.5+.5*Math.sin(motion*1.1+sign)),Math.max(1,R*.015),0,TAU);ctx.fillStyle=look.light;ctx.fill();
    }
  }
  // One slow, expanding wave when the event changes, rather than repeated flashes.
  const age=(now-fx.entered)/1000;
  if(active&&!state.reduced&&age>=0&&age<2.4){
    const t=age/2.4;
    arc(ctx,cx,cy,R*(.54+.48*t),0,TAU,look.color+Math.round(155*(1-t)*(1-t)).toString(16).padStart(2,'0'),Math.max(1,R*.025*(1-t)));
  }
  arc(ctx,cx,cy,R*.49,0,TAU,look.color+'42',1.2);
}
function anim(now){
  requestAnimationFrame(anim);
  if(document.hidden||now-lastDraw<(state.reduced?500:33))return;
  const dt=lastFrame?Math.min((now-lastFrame)/1000,.16):.033;lastFrame=now;lastDraw=now;
  const ease=state.reduced?1:1-Math.exp(-dt*5.2);
  ['cpu','gpu','peak'].forEach(k=>state.displayed[k]+=(state.targets[k]-state.displayed[k])*ease);
  if(!state.reduced)phase+=dt*(.40+state.displayed.peak*1.65+((state.fx.cpu>0||state.fx.gpu) ? .85 : state.fx.load ? .55 : 0));
  drawReactor(now);
}

function applyMotion(){dash.classList.toggle('reduced',state.reduced);$('motionToggle').setAttribute('aria-pressed',String(state.reduced));$('motionToggle').setAttribute('aria-label',state.reduced?'Enable animation':'Reduce animation');$('motionToggle').title=state.reduced?'Enable animation':'Reduce animation';$('motionToggle').firstElementChild.textContent=state.reduced?'▷':'Ⅱ';updateDisplay(false);}
$('motionToggle').addEventListener('click',()=>{state.reduced=!state.reduced;setStore('reactor.motion',state.reduced?'reduced':'full');applyMotion();});
$('demoToggle').addEventListener('click',()=>{state.demo=!state.demo;state.demoStarted=performance.now();state.sensors={};state.lastGood=0;clearHistory();status(state.demo?'demo':'waiting');updateDisplay(false);poll();});
$('gpuCycle').addEventListener('click',()=>{const choices=['auto',...gpuList().map(String)];const current=choices.indexOf(state.gpuChoice);state.gpuChoice=choices[(current+1)%choices.length];setStore('reactor.gpu',state.gpuChoice);state.historyGPU=[];state.autoGpu=null;updateDisplay(false);});
let referenceGpuId=1;
function closeReference(){ $('referenceOverlay').hidden=true;$('referenceOpen').focus(); }
$('referenceOpen').addEventListener('click',()=>{
  referenceGpuId=gpuIndex();$('refTitle').textContent=`GPU ${referenceGpuId} clock reference`;
  const existing=readReference(referenceGpuId);$('refInput').value=existing===null?'':String(existing);$('referenceOverlay').hidden=false;$('refInput').focus();
});
$('referenceForm').addEventListener('submit',event=>{event.preventDefault();const n=Number($('refInput').value);if(Number.isFinite(n)&&n>=100&&n<=10000){setStore(`reactor.gpuRef.${referenceGpuId}`,String(Math.round(n)));closeReference();updateDisplay(false);}});
$('referenceClear').addEventListener('click',()=>{setStore(`reactor.gpuRef.${referenceGpuId}`,'');closeReference();updateDisplay(false);});
$('referenceCancel').addEventListener('click',closeReference);
$('referenceOverlay').addEventListener('click',event=>{if(event.target===$('referenceOverlay'))closeReference();});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!$('referenceOverlay').hidden)closeReference();});
window.addEventListener('resize',()=>{drawTrend($('cpuChart'),state.historyCPU,palette.violet);drawTrend($('gpuChart'),state.historyGPU,palette.cyan);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll();});
applyMotion();status(state.demo?'demo':'waiting');poll();setInterval(poll,1000);requestAnimationFrame(anim);
