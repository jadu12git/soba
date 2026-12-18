const {chromium}=require('playwright');
(async()=>{const [src,dir,size,fps,dur,only]=process.argv.slice(2);const b=await chromium.launch();
const p=await b.newPage({viewport:{width:+size,height:+size}});
await p.goto('file://'+src); await p.evaluate(()=>document.body.classList.add('rec'));
const n=Math.round(fps*dur); const list= only? only.split(',').map(Number) : [...Array(n).keys()].map(i=>i/fps);
let k=0; for (const t of list){ await p.evaluate(t=>{document.getAnimations().forEach(a=>{a.pause();a.currentTime=t*1000})},t);
 await p.screenshot({path:`${dir}/f${String(k++).padStart(4,'0')}.png`}); }
await b.close();})();
