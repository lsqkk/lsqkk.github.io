import test from 'node:test';
import assert from 'node:assert/strict';
import {turnControl,allowedInPlan} from '../assets/js/qai-control.mjs';
import {rememberWrites,undoWrites} from '../assets/js/qai-workspace.mjs';

test('pause blocks tools and nested model requests, abort releases waiters, budget shared',async()=>{
  const button={},abort=new AbortController();
  const c=turnControl({button,limit:2});
  button.onclick();
  const request=c.beforeRequest();
  const tool=c.beforeTool('read_file',{},abort.signal);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.match(button.title,/0 \/ 2/);
  abort.abort();
  await assert.rejects(tool,/abort/i);
  button.onclick();
  await request;
  const results=await Promise.allSettled([c.beforeRequest(),c.beforeRequest()]);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
});
test('review serializes parallel requests, denies repeated action, grants expire',async()=>{
  let n=0;
  const create=()=>turnControl({policy:'review',button:{},ask:async()=>({choice:n++?1:0,answers:['不要改']})});
  const c=create();
  await assert.rejects(c.beforeTool('patch_file',{id:1}),/不要改/);
  await Promise.all([2,3,4].map(id=>c.beforeTool('patch_file',{id})));
  await assert.rejects(c.beforeTool('patch_file',{id:1}),/拒绝/);
  assert.equal(n,2);
  await create().beforeTool('patch_file',{id:2});
  assert.equal(n,3);
  for(const name of ['generate_document','assign','browser','run_code','job_submit','unknown'])assert.equal(allowedInPlan(name),false);
});
test('undo preserves unrelated files and refuses concurrent edits',async()=>{
  const before={a:{version:1}};
  const state={files:{a:{version:2},b:{version:1}}};
  const work={state,touch(){},async commit(){}};
  rememberWrites(state,before);
  state.files.c={version:1};
  state.files.b.version++;
  await assert.rejects(undoWrites(work),/变化/);
  assert.equal(state.files.a.version,2);
  state.files.b.version--;
  await undoWrites(work);
  assert.deepEqual(state.files,{...before,c:{version:1}});
});

test('plan denies online currency lookup and decision time is free for workers',async()=>{
  const button={},controller=new AbortController();
  const c=turnControl({button,policy:'plan',signal:controller.signal});
  await assert.rejects(c.beforeTool('calculate_math',{fx:{}}),/只读/);
  await c.beforeTool('calculate_math',{expression:'2+3'});
  button.onclick();
  const clock=c.deadline(15);
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.ok(!clock.signal.aborted);
  button.onclick();
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.ok(clock.signal.aborted);
  c.finish();
});
test('skip is final and records no invented answer',async()=>{
  let prompts=0;
  const c=turnControl({button:{},signal:new AbortController().signal,record:()=>assert.fail(),
    ask:async()=>{prompts++;return {choice:0,answers:[]}}});
  const ask=()=>c.questionTool.run({questions:[{question:'报价？'}]});
  assert.equal((await ask()).result.error.code,'SKIPPED');
  await assert.rejects(ask(),/已有信息/);
  assert.equal(prompts,1);
});
import {shortCopyLimit} from '../assets/js/qai-control.mjs';
test('explicit short copy constraints exclude per-item requests and file sizes',()=>{
  assert.equal(shortCopyLimit('群里的结算消息，别超过60字。'),60);
  assert.equal(shortCopyLimit('给我一条100字以内的通知'),100);
  assert.equal(shortCopyLimit('生成三段文案，每段不超过60字'),0);
  assert.equal(shortCopyLimit('通知限制不超过256字节'),0);
});
test('overlong copy gets a single text-only correction under shared budget',async()=>{
  const {runHarness}=await import('../assets/js/llm-harness.mjs');
  globalThis.window={QuarkLLMConfig:{}};
  let count=0;
  const result=await runHarness({settings:{},body:{model:'test',messages:[{role:'user',content:'写通知'}]},copyLimit:5,
    control:turnControl({button:{},limit:2}),
    requestChat:async(_,req)=>{
      count++;
      if(count===2){
        assert.match(req.messages.at(-1).content,/5 字/);
        assert.equal(req.tools,undefined);
      }
      return Response.json({choices:[{message:{role:'assistant',content:count===1?'通知大家，明天休息。':'明天休息。'},finish_reason:'stop'}]});
    }});
  assert.equal(count,2);
  assert.equal(result.text,'明天休息。');
});
