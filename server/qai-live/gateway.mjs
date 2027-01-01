import {configured} from './credential.mjs';
import {randomUUID} from 'node:crypto';
import {protect} from '../qai-gateway.mjs';
import {reserveDailyQuota} from '../../api/_daily-quota.js';
import {loadAiConfig,findBlockedKeyword,resolveOverrideLimit} from '../../api/_ai-config.js';
import {connect,controller,validate} from './controller.mjs';

let current;
function end(s){
  clearTimeout(s.timer);
  s.client?.close();
  if(current===s)current=null;
}
function expire(s){
  clearTimeout(s.timer);
  s.timer=setTimeout(()=>end(s),Math.max(0,Math.min(36000,s.until-Date.now())));
  s.timer.unref();
}
export default async function live(req,res){
  const account=protect(req,res);
  if(!account)return;
  const available=await configured();
  if(req.method==='GET')return res.status(200).json({available});
  if(!available)return res.status(503).json({error:'动态浏览器尚未接入'});
  if(req.method!=='POST'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||!validate(req.body))
    return res.status(400).json({error:'仅限公开 HTTPS 首页或路径（无参数），以及简短公开检索词和有效控件编号'});
  const a=req.body;
  const opening=a.action==='open';
  let s=current;
  if(opening){
    if(s)return res.status(429).json({error:'浏览器正在使用中，请稍后再试'});
    current=s={id:randomUUID(),owner:account.subject,until:Date.now()+125000};
  }else if(!s||s.owner!==account.subject||a.id!==s.id){
    return res.status(410).json({error:'会话已结束，请勿重复操作'});
  }
  if(a.action==='close'){end(s);return res.status(200).json({closed:true})}
  if(s.busy)return res.status(409).json({error:'请等待上一步完成'});
  s.busy=true;
  expire(s);
  res.once('close',()=>{if(!res.writableEnded)end(s)});
  try{
    const config=await loadAiConfig(),ip=req.headers['x-real-ip'];
    if(!config.enabled||config.blockedIps.includes(ip)||resolveOverrideLimit(config,ip,account)===0||
      findBlockedKeyword(config,[{role:'user',content:JSON.stringify(a)}])){
      end(s);return res.status(403).json({error:'站点策略限制'});
    }
    if(opening){
      delete req.headers['x-vercel-forwarded-for'];
      const limit=await reserveDailyQuota(req,'qai_live_quota',{guestLimit:0,accountLimit:2,siteLimit:4});
      if(limit){end(s);return res.status(429).json(limit)}
      if(s!==current)throw Error('expired');
      const u=new URL(a.url);
      s.client=await controller(await connect(u.hostname),u.origin);
    }
    if(s!==current)throw Error('expired');
    const state=await s.client.step(a);
    if(s!==current)throw Error('expired');
    expire(s);
    return res.status(200).json({id:s.id,...state});
  }catch{
    end(s);
    return res.status(502).json({error:'动态会话中断或页面无法稳定读取，未确认结果，请勿自动重试'});
  }finally{s.busy=false}
}
