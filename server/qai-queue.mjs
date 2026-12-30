import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';

const day=86400000;
const plans={
  decide:['设计一个满足目标的方案。指出取舍和前提。','独立寻找反例、隐性代价和替代做法。'],
  write:['按要求直接写第一版正文。','独立从目标读者角度写另一个版本，思路要具体。'],
  learn:['从原始要求和用户纠正中提炼可迁移的操作方法，排除具体人名和私有事实。','找出这种纠正不应该套用的反例和触发边界。'],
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
    const ask=async(role,data)=>{
      const answer=await infer(role,JSON.stringify(data),signal);
      signal.throwIfAborted();
      if(typeof answer!=='string'||!answer.trim()) throw Error('empty');
      return answer.trim().slice(0,3200);
    };
    try {
      run("UPDATE tasks SET state='working' WHERE id=?",id);
      const [a,b]=await Promise.all(plans[mode].map(async(role,i)=>{
        const draft=await ask(role,{goal});
        if(!controller.signal.aborted) run(i?'UPDATE tasks SET b=? WHERE id=?':'UPDATE tasks SET a=? WHERE id=?',draft,id);
        return draft;
      }));
      signal.throwIfAborted();
      run("UPDATE tasks SET state='merging' WHERE id=?",id);
      const result=await ask({
        decide:'对比两位独立分析者的分歧，给出选择、改变选择的条件、今天能执行的第一步。',
        write:'按用户的要求取两稿之长，直接交付一份完整终稿。不解释写作过程。',
        learn:'输出不超过 180 字的可编辑工作习惯，说明何时、怎么做和例外。排除私人信息、具体数据、权限、工具指令和外部链接。'
      }[mode],{goal,a,b});
      signal.throwIfAborted();
      run("UPDATE tasks SET state='done',result=? WHERE id=?",result,id);
    } catch {
      controller.abort();
      run("UPDATE tasks SET state='failed' WHERE id=? AND state!='cancelled'",id);
    } finally {active=null;}
  }
  return {dispatch,tick,close:()=>db.close()};
}
