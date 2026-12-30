import test from 'node:test';
import assert from 'node:assert/strict';
import {createQaiAgentTools} from '../assets/js/qai-tools.mjs';
import {createWorkspaceVfs,validateFileContent} from '../assets/js/qai-vfs.mjs';
import {checkSkill,getAllAvailableSkills,matchRelevantSkills} from '../assets/js/qai-skills.mjs';
import {review} from '../assets/js/qai-review.mjs';

function harness(confirm) {
  const state={files:{},ledger:[],recipes:[]};
  const vfs=createWorkspaceVfs({storage:{loadBucket:()=>state.files,saveBucket:f=>state.files=f}});
  const workspace={state,vfs,touch(){},record(k,v){state[k].unshift(v)}};
  const tools=createQaiAgentTools({workspace,onConfirmRequest:confirm});
  return {state,vfs,run:async(name,args={})=>(await tools.find(t=>t.definition.function.name===name).run(args)).result};
}

test('JSON projection before pagination; literal grep in minified data; no bogus head on miss',async t=>{
  const {run}=harness();
  const url='https://example.com/a';
  const content=JSON.stringify({padding:'x'.repeat(6800),data:[{stars:72,private:'ignored'}]});
  t.mock.method(globalThis,'fetch',async ()=>Response.json({content,truncated:false}));
  const json=await run('fetch_url',{url,mode:'json',max_chars:400,json_path:'data',fields:['stars']});
  assert.deepEqual(JSON.parse(json.data.content),[{stars:72}]);
  const hit=await run('fetch_url',{url,mode:'raw',max_chars:400,grep:'stars'});
  assert.match(hit.data.content,/stars/);
  assert.equal(hit.data.matches.length,1);
  const miss=await run('fetch_url',{url,mode:'raw',grep:'other'});
  assert.equal(miss.data.content,'');
  const page=await run('fetch_url',{url,mode:'json',offset:400,max_chars:400});
  assert.equal(page.data.next_offset,800);
});

test('empty pages degrade explicitly and batch URLs deduplicate',async t=>{
  const {run}=harness();
  const url='https://example.com/empty';
  t.mock.method(globalThis,'fetch',async ()=>Response.json({content_md:'',title:'请先登录'}));
  const res=await run('fetch_url',{url});
  assert.equal(res.ok,false);
  assert.equal(res.meta.block_reason,'login_wall');
  assert.equal(res.meta.degraded,true);
  const batch=await run('fetch_urls',{urls:[url,url]});
  assert.equal(batch.data.failed,1);
  assert.equal(batch.data.total,1);
});

test('direct JSON POST requires confirmation, never retries or relays credentials',async t=>{
  const args={url:'https://example.com/query',mode:'json',method:'POST',body:'{"id":42}'};
  const calls=t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.method,'POST');
    return Response.json({total:4});
  });
  assert.equal((await harness().run('fetch_url',args)).error.code,'USER_REJECTED');
  const {run}=harness(({preview})=>({approved:preview.includes('42')}));
  assert.equal((await run('fetch_url',{...args,headers:{Cookie:'deny'}})).error.code,'INVALID_ARGS');
  assert.equal((await run('fetch_url',args)).ok,true);
  assert.equal(calls.mock.callCount(),1);
});

test('bulk delete is fail closed; GC preserves uploads, restore keeps undo',async()=>{
  let count=0;
  const {run,vfs}=harness(()=>({approved:++count>1}));
  for(let i=0;i<60;i++) vfs.upsert({filename:'tmp-'+i+'.txt',source:'sandbox',content:'x'});
  vfs.upsert({filename:'tmp-user.txt',source:'upload',content:'user'});
  const files=(await run('list_files',{pattern:'tmp*txt',limit:5,summary:true})).data;
  assert.equal(files.count,61);
  assert.equal(files.next_offset,5);
  const snap=(await run('snapshot')).data.snapshots[0];
  assert.equal((await run('delete_file',{file_ids:files.files.map(a=>a[0])})).ok,false);
  assert.equal(vfs.list().length,61);
  assert.equal((await run('workspace_gc',{pattern:'tmp',apply:true})).data.deleted_file_ids.length,60);
  assert.equal(count,2);
  assert.equal(vfs.list()[0].filename,'tmp-user.txt');
  const undo=(await run('restore',{snap_id:snap.id})).data.undo;
  assert.equal(vfs.list().length,61);
  await run('restore',{snap_id:undo});
  assert.equal(vfs.list().length,1);
});

test('coverage requires live exact claim and number, excludes list markers, flags padding',()=>{
  assert.equal(validateFileContent({filename:'a.txt',content:'x'.repeat(399000)}).valid,false);
  const result=review({content:'1. 收入 42 元\n利润 42 元\n人数 30'},[
    {claim:'收入 42 元',quote:'销售额 42 元',found:true,file_id:'a'},
    {claim:'人数 30',quote:'人数 300',found:true,file_id:'b'}]);
  assert.deepEqual([result.total,result.covered,result.missing],[3,1,2]);
});

test('all built-in playbooks exercise routing; custom avoid and explicit invocation',()=>{
  for(const s of getAllAvailableSkills()) assert.ok(checkSkill(s).passed,s.id);
  const userSkills=[{name:'paper',trigger:'paper',prompt:'~~~qai-eval\n{"use":["精读"],"avoid":["解释"]}\n~~~'.replaceAll('~~~','\x60\x60\x60')}];
  assert.equal(matchRelevantSkills('精读',{userSkills})[0].id,'paper');
  assert.equal(matchRelevantSkills('解释精读',{userSkills}).length,0);
  assert.equal(matchRelevantSkills('/paper 解释精读',{userSkills})[0].id,'paper');
});

test('cross-check rejects mixed inputs and reports numerical discrepancies',async()=>{
  const {state,run}=harness();
  state.recipes=[{language:'python',inputs:[],stdout:'1.01'},{language:'js',inputs:[],stdout:'1'}];
  assert.equal((await run('cross_check')).data.match,false);
  assert.equal((await run('cross_check',{tolerance:.1})).data.match,true);
  state.recipes[1].stdin='other';
  assert.equal((await run('cross_check')).error.code,'INPUT_CHANGED');
});
