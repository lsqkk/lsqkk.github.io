import test from 'node:test';
import assert from 'node:assert/strict';
import {readingPlan,validateAnswer,summarize} from '../assets/js/qai-field.mjs';
import {getAllAvailableSkills,matchRelevantSkills} from '../assets/js/qai-skills.mjs';
const plan={question:'三处温度',channel:'number',labels:['早','中','晚'],unit:'°C'};
test('field observations retain signed values and validate every channel before summarizing',()=>{
  const p=readingPlan(plan);
  const a=validateAnswer(p,{series:[[-5],[0],[7.5]],other:'untrusted'});
  assert.deepEqual(summarize(p,[a]).series[0].map(s=>s.mean),[-5,0,7.5]);
  assert.equal(a.other,undefined);
  for(const series of [[[1]],[[1],[NaN],[3]],[[1],[1,2],[3]]])assert.equal(validateAnswer(p,{series}),null);
  for(const channel of ['sound','motion','timer']){
    const p=readingPlan({...plan,channel,seconds:8,labels:['工作台']});
    assert.equal(validateAnswer(p,{series:[[-1]]}),null);
    const series=[Array(channel==='timer'?1:80).fill(0.02)];
    assert.ok(validateAnswer(p,{series}));
    assert.equal(validateAnswer(p,{series:[series[0].concat(1)]}),null);
  }
  for(const bad of [{channel:'camera'},{seconds:9},{labels:[]},{labels:Array(7).fill('a')}])assert.throws(()=>readingPlan({...plan,...bad}));
});
test('natural prompts route to skills available in the app',()=>{
  const skills=getAllAvailableSkills();
  for(const [text,key] of [['acfun官网现在长啥样','browse-pages'],['我想用手机测一下三个位置哪个最安静','field-work'],['甲、乙和丙哪个合适？给个对照表','parallel-work']]){
    assert.ok(matchRelevantSkills(text).some(s=>s.id===key));
    const skill=skills.find(s=>s.id===key);
    assert.ok(skill?.content&&!skill.content.includes('"evals":'));
  }
});
