import { createRequire } from 'node:module'; import { existsSync } from 'node:fs';
const W=import.meta.dirname; let pw;
for (const b of ['/Users/matthewbelinkie/Desktop/ONGOING/VERA Script to Timeline/','/Users/matthewbelinkie/Desktop/ONGOING/VERA Script to Timeline/packages/project-service-host/','/Users/matthewbelinkie/Desktop/ONGOING/VERA Research Video Clips/']) for (const n of ['playwright','playwright-core','@playwright/test']) { try { pw??=createRequire(b)(n); } catch {} }
if(!pw) throw new Error('no playwright'); const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let br; try{br=await pw.chromium.launch()}catch{br=await pw.chromium.launch({executablePath:existsSync(chrome)?chrome:undefined})}
const pg=await br.newPage({viewport:{width:1280,height:860}}); const errs=[]; pg.on('pageerror',e=>errs.push(e.message));
await pg.goto('file://'+W+'/library-add-to-words-r2.html');
for(let i=0;i<8;i++){await pg.click(`[data-go="${i}"]`);await pg.screenshot({path:`${W}/r2-state-${i+1}.png`})}
// Matthew's sequence by real mouse
await pg.click('[data-go="0"]'); const w=i=>pg.locator(`[data-r="0"] [data-i="${i}"]`); const A=await w(10).boundingBox(),B=await w(17).boundingBox();
await pg.mouse.move(A.x+1,A.y+A.height/2);await pg.mouse.down();await pg.mouse.move(B.x+B.width-2,B.y+B.height/2,{steps:12});await pg.mouse.up();
const sel=()=>pg.locator('.w.sel').allTextContents().then(x=>x.join('').trim()); const out={selected:await sel(),buttons:await pg.locator('.add').allTextContents()};
await pg.click('[data-c="dusk"] .ti'); const T=await pg.locator('.track').boundingBox();
await pg.mouse.click(T.x+T.width*5/12,T.y+5);await pg.click('[data-set="in"]');out.setIn=await pg.locator('.pbox').allTextContents();
await pg.mouse.click(T.x+T.width*9/12,T.y+5);await pg.click('[data-set="out"]');out.setOut=await pg.locator('.pbox').allTextContents();
await pg.mouse.click(T.x+T.width*11.5/12,T.y+5);await pg.click('[data-set="in"]');out.inPastLimit=await pg.locator('.pbox').allTextContents();
await pg.mouse.click(T.x+T.width*5/12,T.y+5);await pg.click('[data-set="in"]');
await pg.click('[data-x]');out.afterClose=await sel();await pg.click('[data-add="dusk"]');out.card=await pg.textContent('.vc.f');out.afterAdd=await sel();
await pg.click('[data-undo]');out.afterUndo=[await pg.locator('.vc.f').count(),await sel()];
await pg.click('#script h2');out.clickedElsewhere=[await sel(),await pg.textContent('[data-add="dusk"]')];
const pos=()=>pg.evaluate(()=>[...document.querySelectorAll('#lib .seg,#lib input,#cards .card,#cards .th,#cards .ti,#cards .tr,#cards .add')].map(n=>{const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(v=>+v.toFixed(2)).join()}));
const ppos=()=>pg.evaluate(()=>['#pl','.stage','.track','.pts'].map(q=>{const r=document.querySelector(q).getBoundingClientRect();return [r.y,r.height].map(v=>+v.toFixed(2)).join()}).join(' '));
await pg.click('[data-go="0"]');const base=await pos();out.libraryItems=base.length;out.moved=[];const P=[];
for(let i=0;i<8;i++){await pg.click(`[data-go="${i}"]`);const q=await pos();q.forEach((v,k)=>v===base[k]||out.moved.push([i+1,k,base[k],v]));if(await pg.locator('#pl').isVisible())P.push(await ppos())}
out.playerLayouts=[...new Set(P)];
await pg.evaluate(()=>{S.sel={r:0,a:0,b:17};S.open='ferry';draw()});out.longSelection=[await ppos(),(await pos()).every((v,k)=>v===base[k])];
await pg.evaluate(()=>go(6));out.short=[await pg.textContent('[data-add="bell"]'),await pg.textContent('.hint')];out.overflow=await pg.evaluate(()=>[...document.querySelectorAll('.add,.pbox,.hint')].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.textContent));
console.log(JSON.stringify(out,null,1),'errors',errs);await br.close();
