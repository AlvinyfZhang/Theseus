const {chromium}=require(require('path').resolve('web/node_modules/playwright-core'))
const fs=require('fs'),path=require('path')
;(async()=>{
 const spec=JSON.parse(fs.readFileSync(0,'utf8')),dir=spec.dir
 const browser=await chromium.launch({channel:'chrome',headless:true})
 try{
 const ctx=await browser.newContext({viewport:{width:1280,height:800},acceptDownloads:false,serviceWorkers:'block',storageState:spec.restore?path.join(spec.restore,'storage.json'):undefined})
 const origin=new URL(spec.url).origin
 await ctx.route('**/*',r=>{const loc=new URL(r.request().url());return (loc.origin===origin||['blob:','data:'].includes(loc.protocol))?r.continue():r.abort()})
 const p=await ctx.newPage()
 p.setDefaultTimeout(9000)
 if(spec.restore){
   const old=JSON.parse(fs.readFileSync(path.join(spec.restore,'session.json'),'utf8'))
   await p.addInitScript(data=>{for(const [k,v] of Object.entries(data))sessionStorage.setItem(k,v)},old.session)
   await p.goto(old.url,{waitUntil:'domcontentloaded'})
   await p.evaluate(d=>{
     for (const item of d.fields) {
       const e=document.querySelectorAll('input,textarea,select')[item.index]
       if(e&&e.type===item.type){e.value=item.value;e.checked=item.checked;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))}
     }
     scrollTo(d.x,d.y)
   },old)
 }else await p.goto(spec.url,{waitUntil:'domcontentloaded'})
 for(const a of spec.actions){
   if(a.action==='click')await p.locator(a.selector).first().click()
   if(a.action==='fill')await p.locator(a.selector).first().fill(a.value)
   if(a.action==='press')await p.locator(a.selector).first().press(a.value)
   if(a.action==='assert')await p.getByText(a.value,{exact:false}).first().waitFor({state:'visible'})
   if(a.action==='wait')await p.waitForTimeout(Math.min(3000,Math.max(0,Number(a.value)||100)))
 }
 await p.waitForTimeout(240)
 if(new URL(p.url()).origin!==origin)throw Error('Origin changed')
 await ctx.storageState({path:path.join(dir,'storage.json'),indexedDB:true})
 const state=await p.evaluate(()=>({url:location.href,x:scrollX,y:scrollY,session:{...sessionStorage},fields:Array.from(document.querySelectorAll('input,textarea,select')).map((e,index)=>({index,type:e.type,value:e.value,checked:e.checked})).filter(e=>!['password','hidden','file'].includes(e.type))}))
 fs.writeFileSync(path.join(dir,'session.json'),JSON.stringify(state))
 fs.writeFileSync(path.join(dir,'dom.html'),await p.content())
 await p.screenshot({path:path.join(dir,'page.png')})
 console.log(JSON.stringify({title:await p.title(),fields:state.fields.length,url:state.url}))
 }finally{await browser.close()}
})().catch(e=>{console.error(e.name);process.exitCode=1})
