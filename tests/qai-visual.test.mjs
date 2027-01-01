import test from 'node:test';
import assert from 'node:assert/strict';
import {readVisual} from '../api/_qai-visual.js';

import resources from '../api/resources.js';
import {matchRelevantSkills} from '../assets/js/qai-skills.mjs';

test('every visual route requires allowed origin and valid session before fetching',async()=>{
  for(const visual of ['page','image','css']){
    for(const [origin,status] of [['https://lsqkk.github.io',401],['https://elsewhere.example',403]]){
      const res={status(x){this.code=x;return this},json(){},end(){},setHeader(){}};
      await resources({method:'GET',headers:{origin},query:{resourceRoute:'qai-fetch',visual}},res);
      assert.equal(res.code,status);
    }
  }
});
test('bounded typed relay rejects active content, oversize assets and non-public targets',async()=>{
  const url='https://example.org/';
  const fake=(type,bytes)=>async(u,opts)=>{
    assert.ok(opts.limit<=512*1024);
    return {status:200,headers:{'content-type':type},body:Buffer.alloc(bytes),url:new URL(u)};
  };
  for(const kind of ['css','image'])await assert.rejects(readVisual(url,kind,fake('text/html',20)));
  await assert.rejects(readVisual(url,'image',fake('image/svg+xml',120)));
  await assert.rejects(readVisual(url,'css',fake('text/css',262145)));
  await assert.rejects(readVisual(url,'script',fake('text/javascript',90)));
  await assert.rejects(readVisual('https://127.0.0.1/','page'));
  assert.match((await readVisual(url,'image',fake('image/jpeg',100))).image,/^data:image\/jpeg/);
});

test('multi-source research activates across independent guides while respecting opt-out',()=>{
  const query='三个前端项目分别升级，按各自官方升级指南做兼容矩阵';
  assert.ok(matchRelevantSkills(query).some(s=>s.id==='parallel-work'));
  assert.ok(!matchRelevantSkills(query,{canDelegate:false}).some(s=>s.id==='parallel-work'));
});
test('a model-provided CSV marker never becomes part of the first column name',async()=>{
  const {createWorkspaceVfs}=await import('../assets/js/qai-vfs.mjs');
  const vfs=createWorkspaceVfs({workspaceId:'bom'});
  const {file}=vfs.upsert({filename:'example.csv',content:'\uFEFF名称,价格\nA,3'});
  assert.equal(file.content,'名称,价格\nA,3');
});
