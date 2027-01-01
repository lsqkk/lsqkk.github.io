import test from 'node:test';
import assert from 'node:assert/strict';
import {createQueue} from '../server/qai-queue.mjs';
import {protect} from '../server/qai-gateway.mjs';
import {issueQuotaSession} from '../api/_quota-session.js';
import resources from '../api/resources.js';

const a='a'.repeat(64),b='b'.repeat(64);
const start={op:'start',mode:'decide',goal:'Compare'};
test('adaptive delegation, revision, schedule, owner isolation, quota and expiry', async()=>{
  const calls=[];
  let time=0;
  const q=createQueue(':memory:',async (role,input,signal,limit)=>{
    calls.push({role,input,limit});
    return ['{"tasks":[{"name":"甲","goal":"估价"},{"name":"乙","goal":"核对"}]}','报价 20','遗漏运费',
      '{"tasks":[{"name":"甲","goal":"加上运费"}]}','报价 28','交付 28'][calls.length-1];
  },()=>time);
  const {id}=q.dispatch(a,{...start,delay:1});
  assert.equal(q.dispatch(a,start).status,429);
  for(const op of ['get','cancel','delete']) assert.equal(q.dispatch(b,{op,id}).status,404);
  await q.tick();
  assert.equal(calls.length,0);
  time+=60000;
  await q.tick();
  assert.equal(calls.length,6);
  assert.equal(JSON.parse(calls[4].input).notes[1].report,'遗漏运费');
  assert.equal(JSON.parse(calls[5].input).notes[2].report,'报价 28');
  assert.equal(calls.reduce((n,c)=>n+c.limit,0),2700);
  assert.equal(q.dispatch(a,{op:'get',id}).task.result,'交付 28');
  assert.equal(q.dispatch(a,{op:'get',id}).task.state,'done');
  for(let i=0;i<2;i++){
    const job=q.dispatch(a,start);
    q.dispatch(a,{op:'cancel',id:job.id});
    q.dispatch(a,{op:'delete',id:job.id});
  }
  assert.equal(q.dispatch(a,start).status,429);
  time+=86400001;
  assert.equal(q.dispatch(a,{op:'list'}).tasks.length,0);
  assert.ok(q.dispatch(a,start).id);
  q.close();
});
test('direct delivery does not create unnecessary workers',async()=>{
  let n=0;
  const q=createQueue(':memory:',async()=>{n++;return '直接交付'});
  const {id}=q.dispatch(a,start);
  await q.tick();
  assert.equal(n,1);
  assert.equal(q.dispatch(a,{op:'get',id}).task.result,'直接交付');
  q.close();
});
test('reject malformed work and stop running requests before merge',async()=>{
  let calls=0;
  const q=createQueue(':memory:',(_,__,signal)=>new Promise((_,reject)=>{
    calls++; signal.addEventListener('abort',()=>reject(Error('abort')));
  }));
  for(const override of [{goal:'x'.repeat(4001)},{mode:'__proto__'},{delay:-1},{mode:'exec'}])
    assert.equal(q.dispatch(a,{...start,...override}).status,400);
  const {id}=q.dispatch(a,start),wait=q.tick();
  assert.equal(calls,1);
  q.dispatch(a,{op:'cancel',id});
  await wait;
  assert.equal(q.dispatch(a,{op:'get',id}).task.state,'cancelled');
  assert.equal(calls,1);
  q.close();
});
test('gateway and public reader enforce origin and signed accounts',()=>{
  const req={headers:{origin:'https://lsqkk.github.io','x-real-ip':'203.0.113.5'},method:'POST',query:{resourceRoute:'qai-fetch'}};
  const res={status(n){this.code=n;return this},end(){},setHeader(){},json(){}};
  resources(req,res);
  assert.equal(res.code,401);
  protect(req,res);
  assert.equal(res.code,401);
  process.env.FIREBASE_SERVICE_ACCOUNT='unit-test-only';
  req.headers.authorization='Bearer '+issueQuotaSession('example').token;
  assert.ok(protect(req,res).subject);
  req.headers.origin='https://example.org';
  assert.equal(protect(req,res),undefined);
  assert.equal(res.code,403);
});

test('an authenticated field participant cannot poll or close another account’s room',()=>{
  process.env.FIREBASE_SERVICE_ACCOUNT='unit-test-only';
  const call=(identity,body)=>{
    const req={method:'POST',headers:{origin:'https://lsqkk.github.io'},query:{resourceRoute:'qai-field'},body};
    if(identity)req.headers.authorization='Bearer '+issueQuotaSession(identity).token;
    const res={setHeader(){},status(n){this.code=n;return this},json(data){this.data=data},end(){}};
    resources(req,res);
    return res;
  };
  const create={op:'create',payload:'a'.repeat(48)};
  assert.equal(call(null,create).code,401);
  const room=call('first',create).data;
  assert.equal(call('first',create).code,429);
  assert.equal(call(null,{op:'join',id:room.id}).code,401);
  assert.equal(call('second',{...room,op:'poll'}).code,403);
  assert.equal(call('second',{...room,op:'close'}).code,403);
  assert.equal(call('first',{...room,op:'close'}).code,200);
});

test('a queued task survives DB reopen and a failed model never yields a fabricated result',async()=>{
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {unlinkSync}=await import('node:fs');
  const {randomUUID}=await import('node:crypto');
  const file=join(tmpdir(),randomUUID()+'.sqlite');
  let q=createQueue(file,async()=>null);
  const {id}=q.dispatch(a,start);
  q.close();
  q=createQueue(file,async()=>{throw Error('provider failed');});
  try {
    assert.equal(q.dispatch(a,{op:'get',id}).task.state,'queued');
    await q.tick();
    const job=q.dispatch(a,{op:'get',id}).task;
    assert.equal(job.state,'failed');
    assert.equal(job.result,null);
  }finally{q.close();unlinkSync(file);}
});
