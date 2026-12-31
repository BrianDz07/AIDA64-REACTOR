const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const html=fs.readFileSync(__dirname+'/public/index.html','utf8');
const source=fs.readFileSync(__dirname+'/public/app.js','utf8');
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);
const scenarios={idle:'normal',load:'engaged',thermal:'cpu1',stage2:'cpu2',gpu:'gpu',dual:'dual'};
for(const [scene,event] of Object.entries(scenarios)){
 for(const [width,height] of [[980,2184],[980,378]]){
  const elements={};
  const noop=()=>{};
  const canvas=new Proxy({}, {get:(obj,key)=>key==='createRadialGradient'||key==='createLinearGradient'?()=>({addColorStop:noop}):obj[key]||noop,set:(obj,key,v)=>(obj[key]=v,true)});
  function el(){
   return {textContent:'',style:{setProperty:noop,width:''},dataset:{},classList:{toggle:noop},setAttribute:noop,addEventListener:noop,replaceChildren:noop,firstElementChild:{textContent:''},parentElement:{classList:{toggle:noop}},getContext:()=>canvas,getBoundingClientRect:()=>({width:width===980&&height>1000?780:220,height:height>1000?400:220}),focus:noop};
  }
  for(const id of ids)elements[id]=el();
  let frame,now=0;
  const context=vm.createContext({document:{getElementById:id=>{assert.ok(elements[id],'missing HTML element: '+id);return elements[id]},createTextNode:s=>s,createElement:()=>el(),addEventListener:noop,hidden:false},
   location:{search:'?demo=1&scene='+scene},URLSearchParams,localStorage:{getItem:()=>null,setItem:noop},matchMedia:()=>({matches:false}),performance:{now:()=>now},window:{devicePixelRatio:1,addEventListener:noop},requestAnimationFrame:fn=>frame=fn,setInterval:noop,console});
  vm.runInContext(source,context);
  assert.equal(elements.dashboard.dataset.event,event,scene);
  for(let i=0;i<4;i++){now+=100;frame(now)}
  assert.equal(elements.connectionText.textContent,'DEMO');
  assert.notEqual(elements.cpuTemp.textContent,'-');
 }
}
console.log('PASS: 12 simulated full dashboard scene/render tests. All HTML IDs found; canvas code ran.');
