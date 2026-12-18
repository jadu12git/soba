const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1024,height:1024}});
for (const [src,out,size] of JSON.parse(process.argv[2])){await p.setViewportSize({width:size,height:size});
await p.goto('file://'+src);await p.evaluate(s=>{const v=document.querySelector('svg');v.setAttribute('width',s);v.setAttribute('height',s)},size);
await p.screenshot({path:out,omitBackground:true});}
await b.close();})();
