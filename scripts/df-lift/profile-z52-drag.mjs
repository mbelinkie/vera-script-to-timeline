/* global performance, setTimeout, clearTimeout, document, requestAnimationFrame, CSS, URL, PointerEvent, NodeFilter, innerWidth, innerHeight, window, PerformanceObserver */
// Manual paired benchmark for #1859. Copy this identical driver into each pinned checkout.
// Full synthetic fixture setup is outside all drag timing. A step deadline identifies stalls.
// Large is a test-only 125% document-body zoom, not an exposed product setting.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { AppSession } from '../seed-design-script.mjs';
import { withSeed, enrolledContext, isNextFrameRequest, isNextLibraryRead } from './measure-seed.mjs';
import { openTypedCopy, typeInside } from './typed-bracket-fixture.mjs';
import { LAUNCH_ARGS } from '../visual-fidelity-capture.mjs';
import { bracketEndpoints } from '../../packages/project-service-host/browser/next/z22-data.js';
import { savedConnectors } from '../../packages/project-service-host/browser/next/z34-connector-data.js';
const unresolved = process.argv.includes("--unresolved");
const evidenceDir = process.argv.find(arg => arg.startsWith("--evidence-dir="))?.slice("--evidence-dir=".length);
if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
const selectedCases = process.argv.filter(arg => arg.startsWith("--case=")).map(arg => arg.slice(7));
const cases = [
  {name:'desktop',size:{width:1280,height:800}},
  {name:'compact',size:{width:1024,height:768}},
  {name:'wide',size:{width:1600,height:900}},
  {name:'large',size:{width:1280,height:800},zoom:1.25},
].filter(c => !selectedCases.length || selectedCases.includes(c.name));
assert.ok(cases.length, 'at least one valid benchmark case');
const step = async (label, run, ms=45_000, log=true) => {
  let timer;
  const start=performance.now();
  if(log) console.log('STEP_START',label);
  try {
    return await Promise.race([Promise.resolve().then(run),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('STEP_TIMEOUT '+label+' '+ms+'ms')),ms);
    })]);
  } finally {
    clearTimeout(timer);
    if(log) console.log('STEP_END',label,Math.round(performance.now()-start));
  }
};
const originalRequest=AppSession.prototype.request;
let seedRequests=0, seedReady=false;
AppSession.prototype.request=function(path,method,body) {
  const label='seed-request '+(++seedRequests)+' '+(method??'GET')+' '+path+' '+(body?.command?.kind??'');
  return step(label,()=>originalRequest.call(this,path,method,body),45_000,!seedReady);
};
const seedStart=performance.now();
console.log('SEED_START',process.version);
const percentile = (values,p) => { const sorted=[...values].sort((a,b)=>a-b); return sorted[Math.max(0,Math.ceil(p*sorted.length)-1)] ?? null; };
const summarize = values => ({n:values.length,p50:percentile(values,.5),p95:percentile(values,.95),max:percentile(values,1)});
const expectedPin = c => Math.max(0,Math.min(Math.round(c.cellHeight/c.zoom)-18,Math.round((c.capTop-c.cellTop)/c.zoom+3)));
// Capture actual Chromium renderer events in the warm-up trial only, so
// recording overhead is not mixed into the reported non-warm-up timings.
async function beginTrace(context, page) {
  const session=await context.newCDPSession(page), events=[];
  session.on('Tracing.dataCollected',({value})=>events.push(...value));
  await session.send('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline.frame,disabled-by-default-devtools.timeline.invalidationTracking,disabled-by-default-devtools.timeline.stack,blink.user_timing,benchmark',options:'record-as-much-as-possible'});
  return async () => {
    const complete=new Promise(resolve=>session.once('Tracing.tracingComplete',resolve));
    await session.send('Tracing.end'); await complete;
    writeFileSync(join(evidenceDir,'desktop-warmup-trace.json'),JSON.stringify({traceEvents:events}));
    console.log('PROFILE_TRACE',JSON.stringify({events:events.length,names:[...new Set(events.map(e=>e.name))].sort()}));
    await session.detach();
  };
}
await withSeed(async seed => {
  seedReady=true;
  console.log('SEED_READY',JSON.stringify({ms:Math.round(performance.now()-seedStart),requests:seedRequests,project:seed.projectId,revision:seed.saved.revision}));
  const browser = await step('benchmark-browser',()=>chromium.launch({args:LAUNCH_ARGS}));
  try {
    const context = await step('enrol',()=>enrolledContext(browser,seed.page));
    const failures=[];
    const rows = seed.saved.document.activeDraft.blocks.filter(r=>r.type==='narration' && r.state==='active' && !r.plainDirection).map(row=>{
      const brackets=bracketEndpoints(row), words=row.tokens.filter(t=>t.spoken!==false);
      const eligible=brackets.filter(b=>b.endTokenIndexExclusive-b.startTokenIndex>=4 && brackets.every(o=>o===b || o.startTokenIndex!==b.startTokenIndex));
      eligible.sort((a,b)=>(b.endTokenIndexExclusive-b.startTokenIndex)-(a.endTokenIndexExclusive-a.startTokenIndex));
      return {row,brackets,words,bracket:eligible[0]};
    }).filter(r=>r.bracket);
    const long=[...rows].sort((a,b)=>b.words.length-a.words.length)[0];
    const dense=[...rows].filter(r=>r!==long).sort((a,b)=>b.brackets.length-a.brackets.length || b.words.length-a.words.length)[0];
    assert.ok(long && dense && dense.brackets.length>=2,'distinct long and multi-range rows');
    console.log('PROFILE_ENV',JSON.stringify({browser:browser.version(),node:process.version,rows:[long,dense].map(r=>({id:r.row.id,words:r.words.length,brackets:r.brackets.length,range:r.bracket.endTokenIndexExclusive-r.bracket.startTokenIndex}))}));
    for (const scenario of cases) for (const [kind,selection] of (unresolved
      ? (scenario.name === 'compact' ? [] : [['dense',dense]])
      : [['long',long],['dense',dense]])) {
      const {size,name,zoom}=scenario;
      const key=name+'/'+kind;
      const next=await context.newPage();
      next.setDefaultTimeout(15_000);
      next.setDefaultNavigationTimeout(30_000);
      try {
      const copy=await step(key+' copy and navigation',()=>openTypedCopy({...seed,next},size),90_000);
      const settleZoom=async()=>{
        if(!zoom)return;
        await next.locator('#next-doc-body').evaluate((el,z)=>{el.style.zoom=String(z);},zoom);
        // The synthetic zoom is not a product preference: force the actual
        // resize lifecycle after setting it, so Z34 does not retain offsets
        // measured before the zoom changed. Keep the intended viewport.
        const viewport=next.viewportSize();
        await next.setViewportSize({...viewport,height:viewport.height+1});
        await next.setViewportSize(viewport);
        await next.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))));});
      };
      if(zoom) await step(key+' enlarge and settle',settleZoom);
      // Wait for actual Z34 lanes after sibling mounts and fonts. The lane
      // root itself has zero height because its pin/dot are positioned
      // children; require visible child geometry and a matching full card.
      await next.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
      const lanes=await next.locator('[data-z34-lane]').evaluateAll(nodes=>nodes.flatMap(n=>{
        const cell=n.parentElement,id=n.dataset.z34Lane,box=n.getBoundingClientRect();
        const cards=[...cell.children].filter(c=>c.dataset.nextCardSlot===id&&['z31','z32','z33'].includes(c.dataset.nextCardOwner));
        const pin=n.children[1]?.getBoundingClientRect(),dot=n.children[5]?.getBoundingClientRect();
        return box.width>0&&pin?.width>0&&pin?.height>0&&dot?.width>0&&dot?.height>0&&cards.length===1&&cards[0].dataset.nextCardPayload===n.dataset.z34Payload
          ? [{rowId:n.dataset.z34Row,slotId:id,payload:n.dataset.z34Payload}]:[];
      }));
      console.log('PROFILE_LANES',JSON.stringify({key,lanes}));
      let row=copy.head.document.activeDraft.blocks.find(r=>r.id===selection.row.id);
      const bracket=bracketEndpoints(row).find(b=>b.slotId===selection.bracket.slotId);
      if(unresolved) assert.ok(lanes.some(l=>l.rowId===row.id&&l.slotId===bracket.slotId&&l.payload===bracket.payloadId),
        'dense stress fixture must expose the real connector and matching full card');
      console.log('PROFILE_SELECTED',JSON.stringify({key,row:row.id,slot:bracket.slotId,range:[bracket.startTokenIndex,bracket.endTokenIndexExclusive]}));
      const prose=next.locator(`[data-prose="${row.id}"]`);
      const cap=prose.locator(`[data-z22-cap="start"][data-z22-slot="${bracket.slotId}"]`);
      const a=bracket.startTokenIndex, b=bracket.endTokenIndexExclusive;
      const adjacent=()=>cap.evaluate(node=>{for(let n=node.nextElementSibling;n;n=n.nextElementSibling){const id=n.dataset.w??n.querySelector('[data-w]')?.dataset.w;if(id)return id;}return null;});
      const connectorSnapshot=()=>cap.evaluate(node=>{
        const lane=document.querySelector('[data-z34-lane="'+CSS.escape(node.dataset.z22Slot)+'"]');
        const cell=lane?.parentElement,card=cell&&[...cell.children].find(n=>n.dataset.nextCardSlot===node.dataset.z22Slot&&n.dataset.nextCardPayload===lane.dataset.z34Payload);
        if(!lane||!card)return null;
        const cellBox=cell.getBoundingClientRect(),dot=lane.children[5].getBoundingClientRect(),cardBox=card.getBoundingClientRect();
        return {capTop:node.getBoundingClientRect().top,cellTop:cellBox.top,cellHeight:cellBox.height,zoom:cell.currentCSSZoom,
          pin:parseFloat(lane.style.top),dotRight:dot.right-cardBox.left,dotTop:dot.top-cardBox.top,dotBottom:cardBox.bottom-dot.bottom,
          offsets:[...cell.children].filter(n=>n.hasAttribute('data-z34-offset')).map(n=>[n.dataset.z34Offset,n.style.height])};
      });
      // Independent live-layout oracle: use actual previous card bottoms and
      // subtract only this spacer from its slot. Do not call alignOffsets or
      // accept a stale pre-drag layout as the cancellation reference.
      const alignmentOracle=async doc=>cap.evaluate((node,ranges)=>{
        const band=node.closest('[data-rowband]'), cell=band.querySelector('[data-z20-mount=right]');
        const scale=cell.currentCSSZoom;
        let previous=null;
        return [...cell.children].filter(n=>n.hasAttribute('data-z34-offset')).map(spacer=>{
          const id=spacer.dataset.z34Offset, range=ranges.find(r=>r.occurrenceId===id);
          const slot=spacer.nextElementSibling;
          const card=[...cell.children].find(n=>n.dataset.nextCardSlot===id&&n.dataset.nextCardPayload===range?.payloadId);
          const anchor=band.querySelector(range?.kind==='overlay'
            ? '[data-z34-cap="'+CSS.escape(id)+'"][data-overlay-cap=open]'
            : '[data-z22-slot="'+CSS.escape(id)+'"][data-z22-cap=start]');
          if(!range||!slot||!card||!anchor||!(scale>0))throw Error('missing independent alignment input '+id);
          const actual=Number.parseFloat(spacer.style.height);
          const natural=slot.getBoundingClientRect().top-spacer.getBoundingClientRect().height;
          const capTarget=anchor.getBoundingClientRect().top-14*scale;
          const target=previous===null?capTarget:Math.max(capTarget,previous+(range.transition?24:6)*scale);
          previous=card.getBoundingClientRect().bottom;
          return {id,actual,expected:Math.max(0,Math.round((target-natural)/scale)),scale};
        });
      },savedConnectors(doc).filter(r=>r.rowId===row.id));
      const commands=[],network=[],requestTimes=new WeakMap();const request=req=>{
        const entry={method:req.method(),path:new URL(req.url()).pathname};
        requestTimes.set(req,{entry,start:performance.now()});
        network.push(entry);
        if(req.method()!=='GET'&&!isNextFrameRequest(req,seed.origin)&&!isNextLibraryRead(req,seed.origin))
          commands.push({...entry,command:entry.path==='/authoring/command'?req.postDataJSON().command:null});
      };
      const finished=req=>{const timing=requestTimes.get(req);if(timing)timing.entry.elapsedMs=performance.now()-timing.start;};
      next.on('request',request);next.on('requestfinished',finished);
      try {
        for (const trial of (unresolved && kind==='dense' ? [0,3] : [0,1,2,3])) {
          console.log('TRIAL_START',key,trial);
          await step(key+' trial '+trial,async()=>{
          // Warm once; repeat twice without typing; last trial uses a native typing edit and a live resize/scroll.
          let typed=false;
          if(trial===3){const word=row.tokens.find(t=>/^[a-z]{3,}$/iu.test(t.value)&&t.id!==row.tokens[a]?.id);if(word){await step(key+' native typing',()=>typeInside(next,prose,row,word));row=(await step(key+' read typed',()=>copy.read())).document.activeDraft.blocks.find(r=>r.id===row.id);typed=true;}}
          const words=row.tokens.filter(t=>t.spoken!==false), initial=words[a].id;
          await cap.scrollIntoViewIfNeeded();
          const idleFrames=await next.evaluate(async()=>{const times=[];for(let i=0;i<4;i++)times.push(await new Promise(r=>requestAnimationFrame(r)));return times.slice(1).map((t,i)=>t-times[i]);});
          if(zoom)await settleZoom();
          const originalConnector=unresolved?await connectorSnapshot():null;
          if(zoom&&unresolved){
            const oracle=await alignmentOracle((await copy.read()).document);
            console.log('PROFILE_PRE_DRAG_GEOMETRY',JSON.stringify({key,trial,oracle,originalConnector}));
            assert.ok(oracle.length>=2&&oracle.every(o=>Math.abs(o.scale-zoom)<.001&&Math.abs(o.actual-o.expected)<=1),'pre-drag zoom alignment independently correct');
            assert.ok(originalConnector&&Math.abs(originalConnector.pin-expectedPin(originalConnector))<=1,'pre-drag zoom pin independently correct');
          }
          const originalLane=unresolved&&trial===0?await next.locator('[data-z34-lane="'+bracket.slotId+'"]').elementHandle():null;
          const stopTrace=evidenceDir&&name==='desktop'&&kind==='dense'&&trial===0?await beginTrace(context,next):null;
          const before=commands.length,networkBefore=network.length;
          await cap.evaluate(node=>node.dispatchEvent(new PointerEvent('pointerdown',{pointerId:77,button:0,bubbles:true,cancelable:true})));
          const samples=[];
          try {
          for(let frame=0;frame<4;frame++){
            if(trial===3&&frame===3){
              await step(key+' resize',()=>next.setViewportSize({width:size.width===1024?1280:1024,height:size.height}));
              await step(key+' scroll',()=>next.locator('#next-page-scroller').evaluate(el=>{el.scrollTop+=15;}));
              if(zoom) await settleZoom();
            }
            // Only points with a live text hit are eligible. The second burst
            // in the first paired run failed on both SHAs because the old
            // oracle assumed a pre-burst rectangle remained a valid hit.
            const liveCoords=()=>prose.evaluate(async (el,words)=>{
              const {tokenAtPoint}=await import('/next/narration-region.js');
              const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);const nodes=[];let offset=0;
              while(walker.nextNode()){const n=walker.currentNode;nodes.push({n,offset,end:offset+n.length});offset+=n.length;}
              return words.flatMap(word=>{const piece=nodes.find(x=>x.offset<=word.startOffset&&x.end>=word.endOffset);if(!piece)return[];
                const r=document.createRange();r.setStart(piece.n,word.startOffset-piece.offset);r.setEnd(piece.n,word.endOffset-piece.offset);
                if(r.toString()!==word.value)return[];const box=r.getClientRects()[0];if(!box?.width)return[];const p=[box.x+box.width/2,box.y+box.height/2];
                return p[0]>=0&&p[0]<innerWidth&&p[1]>=90&&p[1]<innerHeight-35&&tokenAtPoint(el,...p)===word.id?[{id:word.id,p}]:[];});
            },words.slice(a,b));
            let coords=await liveCoords();
            if(trial===3&&frame===3&&!coords.some(c=>c.id!==initial)){
              // Resize can move the whole row beyond the viewport. Reveal a
              // saved interior word by its live Range rectangle; never change
              // the expected ID or accept an offscreen/synthetic-only hit.
              const reveal=await prose.evaluate((el,words)=>{
                const scroller=document.querySelector('#next-page-scroller');
                const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),nodes=[];let offset=0;
                while(walker.nextNode()){const n=walker.currentNode;nodes.push({n,offset,end:offset+n.length});offset+=n.length;}
                for(const w of words){const piece=nodes.find(x=>x.offset<=w.startOffset&&x.end>=w.endOffset);if(!piece)continue;
                  const r=document.createRange();r.setStart(piece.n,w.startOffset-piece.offset);r.setEnd(piece.n,w.endOffset-piece.offset);
                  const rect=r.getClientRects()[0];if(r.toString()!==w.value||!rect?.width)continue;
                  const before=scroller.scrollTop;scroller.scrollTop+=rect.top+rect.height/2-innerHeight/2;
                  return {id:w.id,before,after:scroller.scrollTop};}
                return null;
              },words.slice(a+1,b));
              console.log('PROFILE_REVEAL',JSON.stringify({key,trial,frame,reveal}));
              await next.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
              coords=await liveCoords();
            }
            assert.ok(coords.some(c=>c.id!==initial),'visible changed target');
            const changed=coords.filter(c=>c.id!==initial), last=changed[(frame%2?changed.length-1:0)];
            const first=coords[0], alternate=coords.at(-1);
            const sample=await step(key+' trial '+trial+' drag burst '+frame,()=>cap.evaluate(async (node,{first,alternate,last,words,initial})=>{
              const {tokenAtPoint}=await import('/next/narration-region.js');
              const prose=node.closest('[data-prose]');
              const allowed=new Set(words.map(w=>w.id));
              const now=()=>performance.now(), elapsed=[], work=[], tasks=[]; let hits=0,track=true;
              const point=document.elementFromPoint.bind(document), raf=window.requestAnimationFrame.bind(window);
              const observer=new PerformanceObserver(list=>tasks.push(...list.getEntries().map(x=>x.duration)));
              if(PerformanceObserver.supportedEntryTypes.includes('longtask'))observer.observe({type:'longtask',buffered:false});
              document.elementFromPoint=(...args)=>{if(track)hits++;return point(...args);};
              window.requestAnimationFrame=fn=>raf(t=>{const start=now();try{return fn(t);}finally{work.push(now()-start);}});
              const get=()=>{for(let n=node.nextElementSibling;n;n=n.nextElementSibling){const id=n.dataset.w??n.querySelector('[data-w]')?.dataset.w;if(id)return id;}return null;};
              try{
                const previous=get();let lastAt=0;
                const dispatch=target=>{lastAt=now();document.dispatchEvent(new PointerEvent('pointermove',{pointerId:77,clientX:target.p[0],clientY:target.p[1],bubbles:true,cancelable:true}));elapsed.push(now()-lastAt);};
                // Seven identical burst coordinates, then a live validated final
                // point. The synchronous baseline may have moved its cap and
                // reflowed text between events; don't compare against stale IDs.
                for(const target of [first,alternate,first,alternate,first,alternate,first])dispatch(target);
                track=false;
                const oracleStart=now();
                const liveHit=p=>tokenAtPoint(prose,...p);
                let target=last,desired=liveHit(last.p);
                if(!allowed.has(desired)||desired===initial){
                  const walker=document.createTreeWalker(prose,NodeFilter.SHOW_TEXT),nodes=[];
                  let offset=0;
                  while(walker.nextNode()){const n=walker.currentNode;nodes.push({n,offset,end:offset+n.length});offset+=n.length;}
                  for(const w of words){
                    if(w.id===initial)continue;
                    const piece=nodes.find(x=>x.offset<=w.startOffset&&x.end>=w.endOffset);
                    if(!piece)continue;
                    const r=document.createRange();r.setStart(piece.n,w.startOffset-piece.offset);r.setEnd(piece.n,w.endOffset-piece.offset);
                    if(r.toString()!==w.value)continue;
                    const rect=r.getClientRects()[0];if(!rect?.width)continue;
                    const p=[rect.x+rect.width/2,rect.y+rect.height/2];
                    if(p[0]>=0&&p[0]<innerWidth&&p[1]>=90&&p[1]<innerHeight-35&&liveHit(p)===w.id){target={id:w.id,p};desired=w.id;break;}
                  }
                }
                const oracleMs=now()-oracleStart;
                track=true;
                if(!allowed.has(desired)||desired===initial)throw new Error('no valid changed final hit after burst');
                dispatch(target);
                const synchronous=get();const firstFrame=await new Promise(resolve=>raf(t=>resolve({t,observed:now()-lastAt,id:get()})));
                const secondFrame=await new Promise(resolve=>raf(t=>resolve(t)));tasks.push(...observer.takeRecords().map(x=>x.duration));
                const slot=node.dataset.z22Slot;
                const wash=node.closest('[data-z52-wash]');
                const lane=document.querySelector('[data-z34-lane="'+CSS.escape(slot)+'"]');
                const cell=lane?.parentElement, card=cell&&[...cell.children].find(n=>n.dataset.nextCardSlot===slot&&n.dataset.nextCardPayload===lane.dataset.z34Payload);
                const capBox=node.getBoundingClientRect(), washBox=wash?.getBoundingClientRect(), laneBox=lane?.getBoundingClientRect();
                const pinBox=lane?.children[1]?.getBoundingClientRect(),dotBox=lane?.children[5]?.getBoundingClientRect();
                const cardBox=card?.getBoundingClientRect();
                const connector=lane&&cardBox?{slot,capTop:capBox.top,cellTop:cell.getBoundingClientRect().top,cellHeight:cell.getBoundingClientRect().height,zoom:cell.currentCSSZoom,pin:parseFloat(lane.style.top),dotRight:dotBox?.right-cardBox.left,dotTop:dotBox?.top-cardBox.top,dotBottom:cardBox.bottom-dotBox?.bottom}:null;
                return {connector,feedback:{cap:capBox.width>0&&capBox.height>0,wash:!!washBox&&washBox.width>0&&washBox.height>0&&wash.dataset.z52Wash===slot,lane:!!laneBox&&laneBox.width>0&&pinBox?.width>0&&pinBox?.height>0&&dotBox?.width>0&&dotBox?.height>0},previous,synchronous,visible:firstFrame.id,planned:last.id,desired,oracleMs,latencyMs:firstFrame.observed,dispatchMs:elapsed.reduce((a,b)=>a+b,0),rafWorkMs:work.reduce((a,b)=>a+b,0),frameIntervalMs:secondFrame-firstFrame.t,hits,longTasksMs:tasks,crossLine:Math.abs(first.p[1]-alternate.p[1])>5};
              }finally{document.elementFromPoint=point;window.requestAnimationFrame=raf;observer.disconnect();}
            },{first,alternate,last,words:words.slice(a,b),initial}),15_000);
            samples.push(sample);
            console.log('PROFILE_BURST',JSON.stringify({key,trial,frame,...sample}));
            assert.equal(sample.visible,sample.desired,key+' latest displayed word');
            assert.ok(sample.feedback.cap && sample.feedback.wash,key+' visible cap and wash');
            if(unresolved){
              // Same exact identity as the selected full card; the locked
              // Z34 seed expects the pin three CSS pixels below the live cap.
              const c=sample.connector;
              assert.ok(sample.feedback.lane&&c&&c.zoom>0&&c.dotRight>=1,key+' real connector reaches matching card');
              if(Math.abs(c.pin-expectedPin(c))>1)
                failures.push({key,trial,frame,error:'connector pin does not follow live cap',connector:c});
              if(c.dotTop< -1||c.dotBottom< -1)
                failures.push({key,trial,frame,error:'connector dot misses the card vertically',connector:c});
            }
          }
          } finally { if(stopTrace) await stopTrace(); }
          if(evidenceDir&&trial===0) await next.screenshot({path:join(evidenceDir,name+'-dense-held.png')});
          assert.equal(commands.length,before,'no writes while pointer held');
          const shown=await adjacent();
          let releaseMs=null,releaseCommands=[];
          if(trial===3 && shown!==initial){
            const revision=await next.evaluate(async()=>(await import('/next/app.js')).currentEdits().revision);
            const started=performance.now();await cap.evaluate(()=>document.dispatchEvent(new PointerEvent('pointerup',{pointerId:77,bubbles:true,cancelable:true})));
            const app=await next.evaluateHandle(()=>import('/next/app.js'));
            await next.waitForFunction(([app,revision])=>{const s=app.currentEdits();return s.message||s.save==='saved'&&s.revision>revision;},[app,revision],{timeout:15000});await app.dispose();releaseMs=performance.now()-started;
            releaseCommands=commands.slice(before).filter(x=>x.command?.kind==='set_visual_range');
            assert.equal(releaseCommands.length,1);assert.equal(releaseCommands[0].command.startTokenId,shown);
          }else{
            await next.keyboard.press('Escape');assert.equal(await adjacent(),initial);assert.equal(commands.length,before);
            if(unresolved){
              const restored=await connectorSnapshot();
              assert.ok(restored&&Math.abs(restored.pin-expectedPin(restored))<=1,'cancel restores connector to live saved cap');
              assert.deepEqual(restored.offsets,originalConnector.offsets,'cancel restores original alignment offsets');
              if(originalLane){
                assert.ok(await originalLane.evaluate(node=>node.isConnected),'held drag and cancel do not replace the existing lane');
                await originalLane.dispose();
              }
              if(evidenceDir) await next.screenshot({path:join(evidenceDir,name+'-dense-cancelled.png')});
            }
          }
          console.log('PROFILE_TRIAL',JSON.stringify({kind,name,size,zoom:zoom??1,trial,warmup:trial===0,idleFrames,typed,shown,initial,releaseMs,releaseCommands:releaseCommands.length,network:network.slice(networkBefore),latency:summarize(samples.map(s=>s.latencyMs)),dispatch:summarize(samples.map(s=>s.dispatchMs)),rafWork:summarize(samples.map(s=>s.rafWorkMs)),frameInterval:summarize(samples.map(s=>s.frameIntervalMs)),frameIntervalsOver25:samples.filter(s=>s.frameIntervalMs>25).length,hitTests:samples.reduce((n,s)=>n+s.hits,0),longTasks:samples.flatMap(s=>s.longTasksMs),crossLineBursts:samples.filter(s=>s.crossLine).length,matchingTarget:samples.filter(s=>s.desired===s.visible).length,samples}));
          if(trial===3)await next.setViewportSize(size);
          },120_000);
        }
      }finally{next.off('request',request);next.off('requestfinished',finished);}
      }catch(error){
        failures.push({key,error:String(error.stack??error)});
        console.log('PROFILE_CASE_FAILURE',JSON.stringify(failures.at(-1)));
      }finally{await next.close();}
    }
    assert.deepEqual(await seed.readSaved(),seed.saved,'shared seed unchanged');
    await context.close();
    assert.deepEqual(failures,[],'every independent case must complete');
  }finally{await browser.close();}
});
