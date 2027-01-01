import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';

const day=86400000;
const plans={
  solo:'直接交付。',
  'solo-learn':'用不超过180字归纳不含隐私的工作习惯和适用条件。',
  decide:'给出选择、成立条件、取舍和下一步。',
  write:'按用户目标直接交付成品。',
  learn:'用不超过180字说明何时、怎么做和例外。排除私人事实、权限、工具指令和链接。'
};
const failure=(status,error)=>({status,error});
const finished=new Set(['done','cancelled','failed']);

export function createQueue(path,infer,now=Date.now) {
  const db=new DatabaseSync(path);
  db.exec('PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE; PRAGMA max_page_count=4096; '+
    'CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, owner TEXT, created INTEGER, due INTEGER, mode TEXT, goal TEXT, state TEXT, a TEXT,b TEXT,result TEXT);'+
    'CREATE TABLE IF NOT EXISTS usage(owner TEXT,created INTEGER);'+
    "UPDATE tasks SET state='failed' WHERE state IN ('working','merging')");
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  let active;
  function purge() {
    run('DELETE FROM tasks WHERE created<=?',now()-day);
    run('DELETE FROM usage WHERE created<=?',now()-day);
  }
  function dispatch(owner,{op,id,goal,mode,delay=0}) {
    purge();
    if(!/^[a-f0-9]{64}$/.test(owner)) return failure(401,'请登录');
    if(op==='list') return {tasks:db.prepare('SELECT id,created,due,mode,goal,state,a,b,result FROM tasks WHERE owner=? ORDER BY created DESC').all(owner)};
    if(op==='start') {
      if(typeof goal!=='string'||!goal.trim()||goal.length>4000||typeof mode!=='string'||!Object.hasOwn(plans,mode)||
         !Number.isInteger(delay)||delay<0||delay>360) return failure(400,'请检查任务类型、内容和时间');
      if(one('SELECT count(*) n FROM usage').n>=24 || one('SELECT count(*) n FROM usage WHERE owner=?',owner).n>=3)
        return failure(429,'过去 24 小时的协作额度已用完');
      if(one("SELECT count(*) n FROM tasks WHERE state IN ('queued','working','merging')").n>=6 ||
        one("SELECT id FROM tasks WHERE owner=? AND state IN ('queued','working','merging')",owner))
        return failure(429,'已有任务在排队或运行，请稍后再试');
      const key=randomUUID(),created=now(),due=created+delay*60000;
      db.exec('BEGIN IMMEDIATE');
      try {
        run("INSERT INTO tasks VALUES (?,?,?,?,?,?,'queued',NULL,NULL,NULL)",key,owner,created,due,mode,goal.trim());
        run('INSERT INTO usage VALUES (?,?)',owner,created);
        db.exec('COMMIT');
      } catch(e) {db.exec('ROLLBACK'); throw e;}
      return {id:key,due,state:'queued'};
    }
    if(typeof id!=='string') return failure(400,'缺少任务编号');
    const job=one('SELECT * FROM tasks WHERE owner=? AND id=?',owner,id);
    if(!job) return failure(404,'找不到任务或已过期');
    delete job.owner;
    if(op==='get') return {task:job};
    if(op==='cancel'&&!finished.has(job.state)) {
      run("UPDATE tasks SET state='cancelled',a=NULL,b=NULL WHERE id=?",id);
      if(active?.id===id) active.controller.abort();
      return {state:'cancelled'};
    }
    if(op==='delete'&&finished.has(job.state)) {
      run('DELETE FROM tasks WHERE id=?',id);
      return {deleted:true};
    }
    return failure(409,'任务状态已变化，请刷新');
  }
  async function tick() {
    if(active) return;
    purge();
    const job=one("SELECT * FROM tasks WHERE state='queued' AND due<=? ORDER BY due,created LIMIT 1",now());
    if(!job) return;
    const {id,mode,goal}=job, controller=new AbortController();
    active={id,controller};
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(100000)]);
    let budget=2700;
    const ask=async(role,data,limit)=>{
      signal.throwIfAborted();
      budget-=limit;
      if(budget<0)throw Error('budget');
      const answer=await infer(role,JSON.stringify(data),signal,limit);
      signal.throwIfAborted();
      if(typeof answer!=='string'||!answer.trim()) throw Error('empty');
      return answer.trim().slice(0,3200);
    };
    try {
      run("UPDATE tasks SET state='working' WHERE id=?",id);
      const notes=[];
      let result=mode.startsWith('solo')?await ask(plans[mode],{goal},900):null;
      while(!result&&budget>=1200){
        const decision=await ask('你是负责人。'+plans[mode]+' 简单任务或已有充分资料直接给最终正文。需要独立处理或纠错时仅输出 JSON {"tasks":[{"name":"成员名","goal":"具体要求"}]}，最多两项，同名表示返工。用已有结果处理分歧，不要复述分工。',{goal,notes},600);
        let parsed;
        try{parsed=JSON.parse(decision.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''));}catch{}
        if(!Array.isArray(parsed?.tasks)){result=decision;break;}
        const batch=parsed.tasks.slice(0,2).filter(t=>typeof t?.name==='string'&&t.name.trim()&&typeof t.goal==='string'&&t.goal.trim())
          .map(t=>({name:t.name.slice(0,32),goal:t.goal.slice(0,500)}));
        if(!batch.length||budget<600+batch.length*250)break;
        const size=Math.min(300,Math.floor((budget-600)/batch.length));
        const reports=await Promise.all(batch.map(async task=>({...task,report:await ask(
          '只解决分配给你的部分。收到之前的工作时针对问题修正或回应同伴，明确给出结果及缺口。',{goal,task,notes},size)})));
        signal.throwIfAborted();
        notes.push(...reports);
        run("UPDATE tasks SET a=? WHERE id=?",JSON.stringify(notes),id);
      }
      if(!result){
        run("UPDATE tasks SET state='merging' WHERE id=?",id);
        result=await ask('根据已有工作解决分歧，直接交付最终正文，不能再分派。'+plans[mode],{goal,notes},Math.min(budget,900));
      }
      signal.throwIfAborted();
      run("UPDATE tasks SET state='done',result=? WHERE id=?",result,id);
    } catch {
      controller.abort();
      run("UPDATE tasks SET state='failed' WHERE id=? AND state!='cancelled'",id);
    } finally {active=null;}
  }
  return {dispatch,tick,close:()=>db.close()};
}
