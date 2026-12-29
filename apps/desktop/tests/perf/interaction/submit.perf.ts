import { mkdir, writeFile } from 'node:fs/promises';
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

type Mode = 'text' | 'slow' | 'image';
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

async function measure(entry: string, mode: Mode, png: Buffer) {
  const photo=mode!=='text';
  return withSession(entry, async session => {
    const { model, server, home } = session;
    const predictions = model.route('prediction', r => {
      const body = r.body as { response_format?: { json_schema?: { name?: string } } };
      return body.response_format?.json_schema?.name === 'next_prompt_prediction';
    });
    predictions.script(empty, empty, empty);
    const id = await seed(session, title, welcome);
    await expect.poll(() => predictions.requests()[0]?.state).toBe('finished');
    const path = join(home.workspace, file);
    if (photo) await writeFile(path, png);
    return withRenderer(session, async page => {
      await page.getByText(welcome, { exact: true }).first().waitFor();
      const field=input(page);
      const first=model.hold('review');
      const wait=Promise.withResolvers<void>();
      const puts:number[]=[];
      const replies:number[]=[];
      page.on('request',r=>{if(r.method()==='PUT'&&r.url().includes('/prompts/'))puts.push(performance.now());});
      page.on('response',r=>{if(r.request().method()==='PUT'&&r.url().includes('/prompts/'))replies.push(performance.now());});
      let intercepted=0;
      if(mode==='slow')await page.route('**/prompts/*',async route=>{
        if(route.request().method()==='PUT'&&++intercepted===1)await wait.promise;
        await route.fallback();
      });
      model.script(held('review', say(reply)), say(answer));
      try {
        const attachment=photo?await attach(page,path):undefined;
        await field.click();
        await page.keyboard.insertText(question);
        await waitForFeedback(page.getByRole('button',{name:'Send ↵',exact:true,disabled:false}));
        const clock=await syncClock(page);
        const watch=await page.evaluateHandle(()=>{
          const marks:{at:number;key:string;focused:boolean;editable:boolean}[]=[];
          const key=(e:KeyboardEvent)=>{
            if(!e.isTrusted||!['Enter','w'].includes(e.key))return;
            const field=document.querySelector<HTMLElement>('[aria-label="Message input"][role="combobox"]');
            marks.push({at:performance.now(),key:e.key,focused:!!field?.contains(document.activeElement),editable:!!field?.isContentEditable});
          };
          document.addEventListener('keydown',key,true);
          return ()=>{document.removeEventListener('keydown',key,true);return marks;};
        });
        const press=performance.now();
        await Promise.all([page.waitForFunction(codingVisible,{prompt:question}, {timeout:4500}),page.keyboard.press('Enter')]);
        const observed=performance.now();
        const [echo]=await Promise.all([page.waitForFunction(codingVisible,{session:id,message:question,draft:'w',focused:true},{timeout:4500}),page.keyboard.press('w')]);
        const value=await echo.jsonValue();
        if(typeof value!=='number')throw new Error('missing feedback');
        const marks=await watch.evaluate(f=>f());
        await watch.dispose();
        expect(marks.map(r=>r.key)).toEqual(['Enter','w']);
        expect(marks.every(r=>r.focused&&r.editable)).toBe(true);
        const after=await syncClock(page);
        const uncertainty=Math.max(clock.uncertainty,after.uncertainty,Math.abs(after.offset-clock.offset));
        expect(uncertainty).toBeLessThanOrEqual(25);
        await page.keyboard.insertText(next.slice(1));
        expect((await field.innerText()).trim()).toBe(next);
        const complete=performance.now();
        if(mode==='slow'){
          expect(intercepted).toBe(1);
          expect(model.requests('main')).toHaveLength(1);
          expect(replies).toHaveLength(0);
        }
        wait.resolve();
        const request=await first.reached();
        await page.getByRole('button',{name:'Interrupt',exact:true}).waitFor();
        expect((await field.innerText()).trim()).toBe(next);
        first.release();
        await page.getByText(reply,{exact:true}).last().waitFor();
        expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
        await expect.poll(()=>predictions.requests().length).toBe(2);
        expect((await field.innerText()).trim()).toBe(next);
        expect(model.requests('main')).toHaveLength(2);
        await field.click();
        const follow=await send(page,id,next);
        await page.getByText(answer,{exact:true}).last().waitFor();
        expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
        await expect.poll(()=>predictions.requests().map(r=>r.state)).toEqual(['finished','finished','finished']);
        const main = model.requests('main');
        expect(main.map(r => r.state)).toEqual(['finished', 'finished', 'finished']);
        const received = main[2]!;
        expect(request.index).toBe(main[1]!.index);
        expect(request.receivedAt).toBeGreaterThan(press);
        expect(received.receivedAt).toBeGreaterThan(follow.sent);
        expect(received.userTextsSinceReply).toEqual([next]);
        expect(received.texts('assistant')).toEqual([welcome, reply]);
        const users = (r: ModelRequest) => r.texts('user').map(withoutReminders).filter(Boolean)
          .map(text => text.replace(/<image [^>]+><\/image>$/, ''));
        expect(users(request)).toEqual([title, question]);
        expect(users(received)).toEqual([title, question, next]);
        expect(await server.turns(id)).toHaveLength(3);
        expect((await field.innerText()).trim()).toBe('');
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
        expect(puts).toHaveLength(2);
        expect(replies).toHaveLength(2);
        const stroke=marks[1]!.at+clock.offset;
        return {attachment,initial:observed-press,key:stroke-press,firstVisible:value+clock.offset-press,feedback:value-marks[1]!.at,
          complete:complete-press,submitted:puts[0]!-press,ack:replies[0]!-press,model:request.receivedAt-press,uncertainty,
          primary:main.length,upload:uploads.length,wire:bytes(main),follow:received.receivedAt-follow.sent,gate:intercepted};
      } finally {
        wait.resolve();
        if(first.isReached&&!first.isSettled)first.release();
      }
    });
  },{capabilities:['image_in'],prediction:'default'});
}
it('keeps typing from the first visible message through pending submit, answer and next send',async()=>{
  const out=process.env['PERF_SAMPLES_DIR']!;
  await mkdir(out,{recursive:true});
  const png=screenshot(1);
  const n=process.env['CI']?6:1;
  const failures:string[]=[];
  for(let i=0;i<n;i++){
    const modes:Mode[]=['text','image','slow'];
    const plan=modes.slice(i%3).concat(modes.slice(0,i%3));
    if(i>2)plan.reverse();
    for(const mode of plan){
      const label=i+'-'+mode;
      const save=(r:object)=>writeFile(join(out,label+'.json'),JSON.stringify({label,platform:process.platform,sha:process.env['GITHUB_SHA'],run:process.env['GITHUB_RUN_ID'],attempt:process.env['GITHUB_RUN_ATTEMPT'],...r}));
      await save({status:'started'});
      try{
        const sample=await measure(current,mode,png);
        await save({status:'verified',sample});
        console.log(label,sample.feedback,sample.firstVisible,sample.model);
      }catch(error){
        failures.push(label);
        console.error(label,String(error).slice(0,240));
        if(!process.env['CI']||failures.length===3)throw error;
      }
    }
  }
  expect(failures).toEqual([]);
});
