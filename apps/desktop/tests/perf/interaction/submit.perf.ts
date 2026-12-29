import { cpus } from 'node:os';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { held, say, withoutReminders, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';
import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { measureAction } from './action';
import { input, waitForFeedback, withRenderer } from './browser';
import { codingVisible } from './coding-view';
import { seed, withSession } from './fixture';
import { screenshot } from './images';
import { current } from './fixture';
import { syncClock } from './sampling';

type Mode = 'pending' | 'settled' | 'off' | 'image';
const welcome = 'Ready for your question.';
const question = 'Please check the layout.';
const reply = 'I checked the layout.';
const next = 'which part needs work?';
const answer = 'The footer needs work.';
const file = 'layout.png';
const title = 'Layout review';
const empty = say(JSON.stringify({ show: 'no', message: '' }));

async function attach(page: Page, path: string) {
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: /^Files\b/ }).click();
  const picker = await chooser;
  const clock = await syncClock(page);
  const picked = performance.now();
  const [frame] = await Promise.all([page.waitForFunction(codingVisible, { thumbnail: file }), picker.setFiles(path)]);
  const shown = await frame.jsonValue();
  await frame.dispose();
  const end = await syncClock(page);
  expect(Math.max(clock.uncertainty, end.uncertainty, Math.abs(clock.offset - end.offset))).toBeLessThanOrEqual(25);
  if (typeof shown !== 'number') throw new Error('Missing the screenshot preview frame');
  return { picked, preview: shown + clock.offset - picked };
}

async function send(page: Page, session: string, message: string) {
  await waitForFeedback(page.getByRole('button', { name: 'Send ↵', exact: true, disabled: false }));
  let sent = 0;
  const echo = await measureAction(page, { key: 'enter' }, { session, message, draft: '' }, async () => {
    sent = performance.now();
    await page.keyboard.press('Enter');
  });
  return { sent, echo };
}

function images(request: ModelRequest) {
  return request.view.messages.flatMap(m => m.parts.flatMap(p => p.type === 'image' ? [p.url] : []));
}

function verifyPrompts(model: FakeModel) {
  const requests = model.requests();
  const main = model.requests('main');
  for (const [index, current] of main.entries()) {
    if (index === 0) continue;
    const previous = main[index - 1]!;
    expect(model.promptDifference(previous.index, current.index, { keepsBefore: index === 1 ? title : question })).toBeUndefined();
  }
  for (const change of model.promptCache()) {
    if (!change.break) continue;
    expect(change.break.previous).toBe('params');
    expect(change.break.detail).toContain('response_format');
    const from = requests[change.baseline!]!;
    const to = requests[change.request]!;
    expect([from.lane, to.lane].toSorted()).toEqual(['main', 'prediction']);
    for (const key of ['model', 'reasoning_effort', 'thinking']) {
      expect((from.body as Record<string, unknown>)[key]).toEqual((to.body as Record<string, unknown>)[key]);
    }
    model.allowCacheBreak(change.request, 'Only next-prompt predictions request a structured response');
  }
}

function bytes(rows: readonly ModelRequest[]) {
  return rows.reduce((sum, r) => sum + Buffer.byteLength(r.rawBody), 0);
}


const out=process.env['PERF_SAMPLES_DIR']!;
const flavor=process.env['STUDY']??'drive';
const absolute=()=>performance.timeOrigin+performance.now();
const check=async(path:string)=>{
  const t=absolute();
  const h=await open(path,'w');
  const opened=absolute();
  try{
    await h.writeFile(Buffer.alloc(4096));
    const written=absolute();await h.sync();
    const flushed=absolute();
    return [t,opened-t,written-opened,flushed-written];
  } finally{await h.close();}
};
async function heartbeat(home:string){
  const drive:number[][]=[];
  const gaps:number[][]=[];
  const path=join(home,'control.bin');
  let last=absolute();
  const sample=flavor==='plain'?null:await check(path);
  const timer=setInterval(()=>{const t=absolute();if(t-last>45)gaps.push([last,t-last]);last=t;},10);
  let busy:Promise<void>|undefined;
  const disk=flavor==='drive'?setInterval(()=>{
     if(!busy)busy=check(path).then(v=>{drive.push(v);}).finally(()=>{busy=undefined;});
  },125):undefined;
  return async()=>{
    clearInterval(timer);clearInterval(disk);
    await busy;
    return {sample,drive,gaps,after:flavor==='plain'?null:await check(path)};
  };
}

async function measure(entry: string, mode: Mode, png: Buffer) {
  const enabled = mode !== 'off';
  const pending = mode === 'pending' || mode === 'image';
  return withSession(entry, async session => {
    const { model, server, home } = session;
    const predictions = model.route('prediction', r => {
      const body = r.body as { response_format?: { json_schema?: { name?: string } } };
      return body.response_format?.json_schema?.name === 'next_prompt_prediction';
    });
    if (enabled) predictions.script(empty, pending ? held('prediction', empty) : empty, empty);
    const id = await seed(session, title, welcome);
    if (enabled) await expect.poll(() => predictions.requests()[0]?.state).toBe('finished');
    const path = join(home.workspace, file);
    if (mode === 'image') await writeFile(path, png);
    return withRenderer(session, async page => {
      await page.getByText(welcome, { exact: true }).first().waitFor();
      const socket = await server.connect();
      await socket.subscribe(id);
      const field = input(page);
      const network:Record<string,number[]>={file:[],submit:[]};
      const route=(method:string,url:string)=>{
        const path=new URL(url).pathname;
        return method==='POST'&&path.endsWith('/files')?'file':method==='PUT'&&path.includes('/prompts/')?'submit':null;
      };
      page.on('request',r=>{const k=route(r.method(),r.url()); if(k)network[k]!.push(performance.now());});
      page.on('response',r=>{const k=route(r.request().method(),r.url()); if(k)network[k]!.push(performance.now());});
      const clock=await syncClock(page);
      const raf=await page.evaluateHandle(()=>{
        const gaps:number[][]=[];
        const long:number[][]=[];
        const tasks=new PerformanceObserver(entries=>{for(const e of entries.getEntries())long.push([e.startTime,e.duration]);});
        tasks.observe({type:'longtask'});
        let t=performance.now();
        function frame(){const n=performance.now();if(n-t>45)gaps.push([t,n-t]);t=n;token=requestAnimationFrame(frame);}
        let token=requestAnimationFrame(frame);
        return ()=>{cancelAnimationFrame(token);tasks.disconnect();return {gaps,long};};
      });
      const finishBeat=await heartbeat(home.root);
      const first = model.hold('review');
      const forecast = model.hold('prediction');
      model.script(held('review', say(reply)), say(answer));
      try {
        const attachment = mode === 'image' ? await attach(page, path) : undefined;
        await field.click();
        await page.keyboard.insertText(question);
        const turn=socket.waitFor(f=>f.type==='turn.started'&&f['session_id']===id&&f['agent_id']==='main',{after:socket.frames.length}).then(()=>performance.now());
        const ask = await send(page, id, question);
        const request = await first.reached();
        const begin=await turn;
        await page.getByRole('button', { name: 'Interrupt', exact: true }).waitFor();
        const ended = socket.waitFor(f => f.type === 'turn.ended' && f['session_id'] === id && f['agent_id'] === 'main',
          { after: socket.frames.length }).then(() => performance.now());
        first.release();
        const done = await ended;
        const typed = await measureAction(page, { key: 'w' }, { session: id, message: reply, draft: 'w', focused: true }, async () => {
          await field.click();
          await page.keyboard.press('w');
        });
        await page.keyboard.insertText(next.slice(1));
        expect((await field.innerText()).trim()).toBe(next);
        if (mode === 'settled') await expect.poll(() => predictions.requests()[1]?.state).toBe('finished');
        const prediction = predictions.requests()[1];
        expect(prediction?.state).toBe(pending ? 'held' : enabled ? 'finished' : undefined);
        const follow = await send(page, id, next);
        await page.getByText(answer, { exact: true }).last().waitFor();
        expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
        if (enabled) await expect.poll(() => predictions.requests().map(r => r.state))
          .toEqual(['finished', pending ? 'aborted' : 'finished', 'finished']);
        else expect(predictions.requests()).toHaveLength(0);
        const main = model.requests('main');
        expect(main.map(r => r.state)).toEqual(['finished', 'finished', 'finished']);
        const received = main[2]!;
        expect(request.index).toBe(main[1]!.index);
        expect(request.receivedAt).toBeGreaterThan(ask.sent);
        expect(received.receivedAt).toBeGreaterThan(follow.sent);
        expect(received.userTextsSinceReply).toEqual([next]);
        expect(received.texts('assistant')).toEqual([welcome, reply]);
        const users = (r: ModelRequest) => r.texts('user').map(withoutReminders).filter(Boolean)
          .map(text => text.replace(/<image [^>]+><\/image>$/, ''));
        expect(users(request)).toEqual([title, question]);
        expect(users(received)).toEqual([title, question, next]);
        expect(await server.turns(id)).toHaveLength(3);
        expect((await field.innerText()).trim()).toBe('');
        if (pending) {
          expect(prediction!.receivedAt).toBeLessThanOrEqual(typed.shownAt - typed.feedback + typed.uncertainty);
          expect(prediction!.settledAt!).toBeGreaterThanOrEqual(follow.sent);
        }
        if (enabled) expect(predictions.requests().map(r => r.texts('assistant').at(-1))).toEqual([welcome, reply, answer]);
        verifyPrompts(model);
        const uploads = model.uploads();
        expect(uploads).toHaveLength(attachment ? 1 : 0);
        if (attachment) {
          const upload = uploads[0]!;
          expect(upload.state).toBe('stored');
          expect(Buffer.from(await upload.fileBytes()).equals(png)).toBe(true);
          expect(images(request)).toEqual([`ms://${upload.id}`]);
        } else expect(images(request)).toHaveLength(0);
        for (const r of model.requests().filter(row => row.index > request.index)) expect(images(r)).toEqual(images(request));
        const paint=await raf.evaluate(f=>f());
        const clockEnd=await syncClock(page);
        return {
          network,paint,clock,clockEnd,begin,upload:(uploads[0] as unknown as {observedAt:number}|undefined)?.observedAt,
          attachment, ask, follow, typed, done,
          first: request.receivedAt - ask.sent,
          dispatch: received.receivedAt - follow.sent,
          total: received.receivedAt - done,
          mainRequests: main.length - 1, mainBytes: bytes(main.slice(1)),
          predictions: predictions.requests().slice(1).map(r => r.state), predictionBytes: bytes(predictions.requests().slice(1)),
          predictionStart: prediction && prediction.receivedAt - done,
          predictionEnd: prediction && prediction.settledAt! - follow.sent,
        };
      } finally {
        try{lastBeat=await finishBeat();}finally{await raf.dispose();}
        for (const gate of [first, forecast]) if (gate.isReached && !gate.isSettled) gate.release();
      }
    });
  }, { capabilities: ['image_in'], ...(enabled && { prediction: 'default' as const }) });
}

let lastBeat:Awaited<ReturnType<Awaited<ReturnType<typeof heartbeat>>>>|undefined;
it('checks interleaved fresh text and image flows',async()=>{
  await mkdir(out,{recursive:true});
  const png=screenshot(1);
  const build=createHash('sha256').update(await readFile(join(current,'../app.mjs'))).digest('hex');
  const failures:string[]=[];
  const n=process.env['CI']?12:1;
  for(let pair=0;pair<n;pair++){
    const modes:Mode[]=['image','pending'];
    if(pair%2)modes.reverse();
    for(const mode of modes){
      const label=pair+'-'+mode;
      const path=join(out,label+'.json');
      const write=(v:object)=>writeFile(path,JSON.stringify({label,build,flavor,node:process.version,pid:process.pid,platform:process.platform,cores:cpus().length,origin:performance.timeOrigin,sha:process.env['GITHUB_SHA'],run:process.env['GITHUB_RUN_ID'],attempt:process.env['GITHUB_RUN_ATTEMPT'],...v}));
      await write({status:'started'});
      if(flavor!=='plain')process.env['TRACE_53_OUT']=join(out,label+'-fs.json');
      try{
        const sample=await measure(current,mode,png);
        if(flavor!=='plain'){
          const fs=JSON.parse(await readFile(join(out,label+'-fs.json'),'utf8')) as unknown[][];
          expect(fs.some(e=>e[0]==='http'&&e[1]==='prompt')).toBe(true);
          expect(fs.some(e=>e[0]==='sync'||e[0]==='fsync')).toBe(true);
        }
        expect(sample.network['submit']!.length).toBe(4);
        expect(sample.network['file']!.length).toBe(mode==='image'?2:0);
        if(mode==='image')expect(sample.upload).toBeGreaterThan(sample.ask.sent);
        await write({status:'measured',sample,control:lastBeat});
        console.log(label,JSON.stringify({preview:sample.attachment?.preview,dispatch:sample.first,total:sample.attachment?sample.ask.sent-sample.attachment.picked+sample.first:null,follow:sample.dispatch}));
      }catch(error){
        console.error(label,String(error).slice(0,320));
        failures.push(label);
        if(!process.env['CI']||failures.length===2)throw error;
      }
    }
  }
  expect(failures).toEqual([]);
});
