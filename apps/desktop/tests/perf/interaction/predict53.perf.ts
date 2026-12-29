import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { cpus, uptime } from 'node:os';
import { held, say, type ModelRequest } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';
import { input, waitForFeedback, withRenderer } from './browser';
import { measureAction } from './action';
import { current, seed, withSession } from './fixture';
import { screenshot } from './images';
import { syncClock } from './sampling';

const outcome = 'Ready for your question.';
const question = 'Please check the layout.';
const first = 'I checked the layout.';
const manual = 'which part needs work?';
const second = 'The footer needs work.';
const suggestion = 'Check the footer';
const third = 'The footer is ready.';
const extra = 'Check the navigation too.';
const fourth = 'Navigation verified.';
const no = say(JSON.stringify({show:'no',message:''}));
const yes = say(JSON.stringify({show:'yes',message:suggestion}));
const now = () => performance.now();
const out = process.env['PERF_SAMPLES_DIR']!;
const write = async (name:string, value:unknown) => writeFile(join(out, name+'.json'), JSON.stringify(value));
const imageUrls = (r:ModelRequest) => r.view.messages.flatMap(m=>m.parts.flatMap(p=>p.type==='image'?[p.url]:[]));
function sizes(r:ModelRequest) {
  const pictures=imageUrls(r);
  return { index:r.index, lane:r.lane, state:r.state, bytes:Buffer.byteLength(r.rawBody),
    image:pictures.map(p=>[p.length,createHash('sha256').update(p).digest('hex').slice(0,12)]),
    at:r.receivedAt, end:r.settledAt,step:r.metadata?.stepReason };
}

async function round(mode:string, photo:Buffer|undefined, label:string) {
  const defaults=mode!=='off';
  const result:Record<string,unknown>={label,defaults,photo:photo?.length??0,sha:process.env['GITHUB_SHA'],run:process.env['GITHUB_RUN_ID'],
    attempt:process.env['GITHUB_RUN_ATTEMPT'],platform:process.platform,node:process.version,surface:process.env['PERF_SURFACE']??'web',cores:cpus().length,up:uptime()};
  const stage=async (s:string)=>{result['stage']=s;await write(label,result);};
  await stage('start');
  await withSession(current, async session=>{
    const {home,server,model}=session;
    const lane = model.route('predict',r=>r.userTextsSinceReply.at(-1)?.includes('[SUGGESTION MODE:')===true);
    lane.unscripted({reply:no});
    const id=await seed(session,'Layout review',outcome);
    if(defaults) await expect.poll(()=>lane.requests()[0]?.state).toBe('finished');
    expect(lane.requests()).toHaveLength(Number(defaults));
    if(photo)await writeFile(join(home.workspace,'layout.png'),photo);
    await stage('seed');
    await withRenderer(session,async page=>{
      page.setDefaultTimeout(12000);
      const calls:number[]=[];
      const uploadsAt:number[]=[];
      const sentToKap:number[]=[];
      const ack:number[]=[];
      page.on('response',r=>{
        if(r.request().method()==='PUT'&&r.url().includes('/prompts/'))ack.push(now());
      });
      page.on('request',r=>{
        const url=new URL(r.url());
        if(url.pathname.includes('/prompts/')&&r.method()==='PUT')sentToKap.push(now());
        if(url.pathname.endsWith(':predict-prompt'))calls.push(now());
        if(url.pathname.endsWith('/files')&&r.method()==='POST')uploadsAt.push(now());
      });
      const field=input(page);
      const send=page.getByRole('button',{name:'Send ↵',exact:true,disabled:false});
      const answer=(s:string)=>page.getByText(s,{exact:true}).last().waitFor();
      await answer(outcome);
      const socket=await server.connect();
      await socket.subscribe(id);
      const ended=()=>socket.waitFor(f=>f.type==='turn.ended'&&f['session_id']===id&&f['agent_id']==='main',{after:socket.frames.length}).then(()=>now());
      const begin=model.requests('main').length;
      expect(begin).toBe(1);
      const gates=['ask','manual','third','suggest'].map(name=>model.hold(name));
      const [g1,g2,g3,slow]=gates;
      let released=false;
      const main=()=>model.requests('main').slice(begin);
      const pred=()=>lane.requests().slice(Number(defaults));
      model.script(held('ask',say(first)),held('manual',say(second)),held('third',say(third)),say(fourth));
      if(defaults)lane.script(mode==='settled'?no:held('suggest',yes),yes);
      const sendNow=async(text:string,idx:number)=>{
        const started=socket.waitFor(f=>f.type==='turn.started'&&f['session_id']===id&&f['agent_id']==='main',{after:socket.frames.length}).then(()=>now());
        let pressed=0;
        const echoed=await measureAction(page,{key:'enter'},{timedPrompt:text},async()=>{
          pressed=now();
          await page.keyboard.press('Enter');
        });
        const [request,turn]=await Promise.all([gates[idx]!.reached({timeoutMs:7000}),started]);
        const clock=await syncClock(page);
        const cap=idx===0 && photo ? (model.uploads()[0] as unknown as {observedAt:number}).observedAt-pressed : null;
        await expect.poll(()=>ack.length).toBe(idx+1);
        result['stages'+idx]={put:sentToKap[idx]!-pressed,ack:ack[idx]!-pressed,turn:turn-pressed,receive:request.receivedAt-pressed,
          upload:cap,feedback:echoed.feedback,echo:echoed.shown+clock.offset-pressed,uncertainty:clock.uncertainty};
        return {pressed,request};
      };
      try{
        let picked:number|undefined;
        if(photo){
          await stage('attach');
          await page.getByRole('button',{name:'Add',exact:true}).first().click();
          const chooser=page.waitForEvent('filechooser');
          await page.getByRole('menuitem',{name:/^Files\b/}).click();
          const picker=await chooser;
          const start=now();picked=start;
          await picker.setFiles(join(home.workspace,'layout.png'));
          const rail=page.getByRole('list',{name:'Media rail'}).getByRole('button',{name:'layout.png',exact:true});
          await waitForFeedback(rail);
          result['attachment']=now()-start;
        }
        await field.click();
        await page.keyboard.insertText(question);
        await waitForFeedback(send);
        const {pressed:start,request:one}=await sendNow(question,0);
        if(picked!==undefined)result['pickToSend']=start-picked;
        result['firstRequest']=one.receivedAt-start;
        expect(one.userTextsSinceReply.join(' ')).toContain(question);
        expect(imageUrls(one)).toHaveLength(Number(!!photo));
        await page.getByRole('button',{name:'Interrupt',exact:true}).waitFor();
        await stage('type-during-prediction');
        const turn=ended();g1!.release();const done=await turn;
        const key=await measureAction(page,{key:'w'},{session:id,message:first,draft:'w',focused:true},async()=>{
          await field.click();
          await page.keyboard.press('w');
        });
        const offset=await syncClock(page);
        result['typing']={key,keyDelay:key.shown+offset.offset-done,align:offset.uncertainty};
        await page.keyboard.insertText(manual.slice(1));
        expect((await field.innerText()).trim()).toBe(manual);
        await waitForFeedback(send);
        const heldAtSend=pred()[0]?.state??'absent';
        const {pressed:sent,request:two}=await sendNow(manual,1);
        result['manual']={fromEnd:two.receivedAt-done,dispatch:two.receivedAt-sent,heldAtSend,
          predFromEnd:pred()[0]?pred()[0]!.receivedAt-done:null,predVsKey:pred()[0]?pred()[0]!.receivedAt-(key.received+offset.offset):null};
        expect(two.userTextsSinceReply).toEqual([manual]);
        expect(two.texts('assistant')).toContain(first);
        if(mode==='settled'){
          expect(heldAtSend).toBe('finished');
          expect(pred()[0]!.settledAt!).toBeLessThan(sent);
        }else if(defaults){
          expect(heldAtSend).toBe('held');
          expect(pred()[0]!.settledAt! >= sent || pred()[0]!.state==='held').toBe(true);
          await expect.poll(()=>pred()[0]?.state).toBe('aborted');
          result['cancel']=pred()[0]!.settledAt!-sent;
          slow!.release();released=true;
        } else expect(pred()).toHaveLength(0);
        await stage('accept');
        const turn2=ended();g2!.release();const done2=await turn2;
        await answer(second);
        await field.click();
        if(defaults){
          const shown=await page.waitForFunction(s=>document.querySelector('[aria-label="Message input"]')?.getAttribute('aria-placeholder')===s&&performance.now(),suggestion);
          const placeholder=await shown.jsonValue();
          const clock=await syncClock(page);
          const three=pred()[1]!;
          expect(three.state).toBe('finished');
          const tab=await measureAction(page,{key:'tab'},{session:id,message:second,draft:suggestion,focused:true},()=>page.keyboard.press('Tab'));
          result['suggestion']={fromEnd:Number(placeholder)+clock.offset-done2,afterResponse:Number(placeholder)+clock.offset-three.settledAt!,tab,align:clock.uncertainty};
        } else await page.keyboard.insertText(suggestion);
        expect((await field.innerText()).trim()).toBe(suggestion);
        expect(main()).toHaveLength(2);
        await page.keyboard.press('End');await page.keyboard.press('.');
        await waitForFeedback(send);
        const start3=now();await page.keyboard.press('Enter');
        const q=await g3!.reached();
        result['edited']=q.receivedAt-start3;
        expect(q.userTextsSinceReply).toEqual([suggestion+'.']);
        await stage('queue');
        await page.getByRole('button',{name:'Interrupt',exact:true}).waitFor();
        await field.click();await page.keyboard.insertText(extra);
        const clock=await syncClock(page);
        const startQueue=now();
        const visible=page.waitForFunction(text=>{
          const b=Array.from(document.querySelectorAll('button')).find(el=>el.textContent?.trim()===text&&!el.closest('[aria-busy="true"]'));
          if(!b||!b.checkVisibility({opacityProperty:true,visibilityProperty:true})||document.hidden)return false;
          const r=b.getBoundingClientRect();
          return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))&&performance.now();
        },extra);
        await page.keyboard.press('ControlOrMeta+Enter');
        const queued=Number(await (await visible).jsonValue())+clock.offset;
        await page.getByText(/1 waiting to send$/).first().waitFor();
        expect((await field.innerText()).trim()).toBe('');
        expect(main()).toHaveLength(3);
        const last=ended();const release=now();g3!.release();
        const end3=await last;
        await answer(fourth);
        expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
        const requests=main();
        expect(requests.map(r=>r.state)).toEqual(['finished','finished','finished','finished']);
        expect(requests[3]!.userTextsSinceReply).toEqual([extra]);
        expect(requests[3]!.texts('assistant')).toContain(third);
        expect(requests[3]!.receivedAt).toBeGreaterThan(release);
        result['queue']={shown:queued-startQueue,afterRelease:requests[3]!.receivedAt-release,
          afterEnd:requests[3]!.receivedAt-end3,afterReply:requests[3]!.receivedAt-q.settledAt!,align:clock.uncertainty};
        await expect.poll(()=>page.getByText(/waiting to send$/).count()).toBe(0);
        expect(await server.turns(id)).toHaveLength(5);
        if (defaults)await expect.poll(()=>pred().at(-1)?.texts('assistant').at(-1)).toBe(fourth);
        else expect(lane.requests()).toHaveLength(0);
        if(defaults)await expect.poll(()=>pred().at(-1)?.state).toBe('finished');
        const uploads=model.uploads();
        result['uploads']=await Promise.all(uploads.map(async x=>({state:x.state,size:(await x.fileBytes()).length})));
        expect(uploads).toHaveLength(Number(!!photo));
        if(photo){
          expect(uploads[0]!.state).toBe('stored');
          expect(Buffer.from(await uploads[0]!.fileBytes()).equals(photo)).toBe(true);
          expect(imageUrls(one)[0]).toContain(uploads[0]!.id);
          for(const r of model.requests().filter(r=>r.index>one.index))expect(imageUrls(r)).toEqual(imageUrls(one));
        }
        result['rendererRequests']={predictions:calls.length,filePosts:uploadsAt.length};
        for(const req of lane.requests()){
          expect(req.metadata?.stepReason).not.toBe('turn_start');
          expect((req.body as {response_format?:{json_schema?:{name:string}}}).response_format?.json_schema?.name).toBe('next_prompt_prediction');
        }
        const primary=model.requests('main');
        for(let i=1;i<primary.length;i++){
          const prev=primary[i-1]!;
          const delta=model.promptDifference(prev.index,primary[i]!.index);
          expect(delta===undefined||delta.endsWith(' was added')).toBe(true);
        }
        const rows=model.promptCache();
        const changes=rows.filter(r=>r.break);
        result['cache']=rows.map(r=>[r.request,r.baseline,r.reusedFrom,r.break?.part,r.break?.previous]);
        for(const item of changes){
          expect(defaults).toBe(true);
          const earlier=model.requests()[item.baseline!]!;
          const later=model.requests()[item.request]!;
          expect([earlier.lane,later.lane].sort()).toEqual(['main','predict']);
          expect(item.break!.previous).toBe('params');
          expect(item.break!.detail).toContain('response_format');
          model.allowCacheBreak(item.request,'Interleaved forecast changes response_format only at the boundary of these two request types');
        }
        expect(model.promptCacheProblems()).toEqual([]);
        result['ok']=true;
      }finally{
        result['requests']=model.requests().map(sizes);
        await write(label,result);
        for(const [i,g] of gates.entries())if(g.isReached&&!(i===3&&released)&&!g.isSettled)g.release();
      }
    });
  },{defaults,capabilities:['image_in']});
  await stage('verified');
}
it('times predictions and queued input without consuming a scripted primary request', async()=>{
  await mkdir(out,{recursive:true});
  const png=screenshot(1);
  const local=!process.env['CI'];
  const count=local?1:6;
  const failed:string[]=[];
  const modes=['off','pending','settled'];
  for(let i=0;i<count;i++){
    const order=modes.slice(i%3).concat(modes.slice(0,i%3));
    if(i>=3)order.reverse();
    order.splice(i%2?order.indexOf('pending'):order.indexOf('pending')+1,0,'image');
    for(const mode of order){
      const label=[i,mode].join('-');
      console.log(label);
      try{await round(mode,mode==='image'?png:undefined,label);}catch(e){
        failed.push(label);console.error(label,String(e).slice(0,420));
        if(local||failed.length===3)throw e;
      }
    }
  }
  expect(failed).toEqual([]);
});
