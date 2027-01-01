import test from 'node:test';
import assert from 'node:assert/strict';
import {createCrew} from '../assets/js/qai-crew.mjs';
import {matchRelevantSkills,buildSkillsIndexPrompt} from '../assets/js/qai-skills.mjs';

const tools=['read_file','calculate_math','web_search','generate_document','assign'].map(name=>({
  definition:{function:{name}},run:async()=>({result:{ok:true}})
}));
const job=(name,after=[],scope='files')=>({name,goal:'处理'+name,after,scope});
test('dependency order, capability separation, feedback, bounded retries',async()=>{
  let live=0,peak=0;
  const calls=[];
  const crew=createCrew({settings:{model:'test'},tools,runHarness:async({body,extraTools})=>{
    const input=JSON.parse(body.messages[1].content);
    calls.push(input);
    const names=extraTools.map(t=>t.definition.function.name);
    assert.ok(!names.includes('assign')&&!names.includes('generate_document'));
    assert.notEqual(names.includes('read_file'),names.includes('web_search'));
    peak=Math.max(peak,++live);
    await new Promise(resolve=>setTimeout(resolve,10));
    live--;
    return {text:input.you+'的结果'};
  }});
  const start=tasks=>crew.run({tasks});
  assert.equal((await start([job('A',['B']),job('B',['A'])])).result.ok,false);
  assert.equal((await start([job('A'),job('B',['A'],'web')])).result.ok,false);
  assert.equal(calls.length,0);
  const result=await start([job('C',['A','B']),job('A'),job('B',[],'web')]);
  assert.ok(result.result.ok);
  assert.equal(peak,2);
  assert.equal(calls[2].you,'C');
  assert.equal(calls[2].team.find(t=>t.name==='A').report,'A的结果');
  assert.ok(!calls[1].team.some(t=>t.name==='A'));
  await start([{...job('A'),goal:'更正'}]);
  assert.equal(calls[3].feedback,'更正');
  assert.equal(calls[3].team.find(t=>t.name==='A').report,'A的结果');
  await start(['D','E','F','G'].map(n=>job(n)));
  assert.equal((await start([job('H')])).result.ok,false);
  assert.equal(calls.length,8);
});
test('failed dependencies are not silently used and abort propagates',async()=>{
  const controller=new AbortController();
  let n=0;
  const crew=createCrew({settings:{model:'test'},tools,signal:controller.signal,runHarness:async()=>{n++;throw Error('failed')}});
  const reply=await crew.run({tasks:[job('X'),job('Y',['X'])]});
  assert.equal(reply.result.data.team[1].status,'前置任务未完成');
  assert.equal(n,1);
  controller.abort();
  await assert.rejects(crew.run({tasks:[job('Z')]}),{name:'AbortError'});
});
test('implicit skill routing respects opt-out',()=>{
  const prompt='比较甲和乙官网价格表';
  const ids=canDelegate=>matchRelevantSkills(prompt,{canDelegate}).map(s=>s.id);
  assert.ok(ids(true).includes('browse-pages')&&ids(true).includes('parallel-work'));
  assert.ok(!ids(false).includes('parallel-work'));
  assert.doesNotMatch(buildSkillsIndexPrompt([],{canDelegate:false}),/parallel-work/);
});
