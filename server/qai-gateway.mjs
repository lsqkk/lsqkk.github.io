import http from 'node:http';
import {quotaAccount} from '../api/_quota-session.js';
import {loadAiConfig, findBlockedKeyword, resolveOverrideLimit} from '../api/_ai-config.js';
import {isIP} from 'node:net';

const origins=new Set(['https://lsqkk.github.io','https://130923.xyz','https://www.130923.xyz']);
const rates=new Map();
function allow(key,max) {
  const minute=Math.floor(Date.now()/60000);
  if(rates.size>2048) {
    for(const [id,item] of rates) if(item.minute!==minute) rates.delete(id);
    if(rates.size>2048) return false;
  }
  let current=rates.get(key);
  if(current?.minute!==minute) rates.set(key,current={minute,count:0});
  return ++current.count<=max;
}

export function protect(req,res) {
  const origin=req.headers.origin;
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Vary','Origin');
  if(!origins.has(origin)) {res.status(403).json({error:'来源不可用'});return;}
  res.setHeader('Access-Control-Allow-Origin',origin);
  res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
  if(req.method==='OPTIONS') {res.status(204).end();return;}
  const ip=req.headers['x-real-ip'];
  if(!isIP(ip)||!allow(ip,75)) {res.status(429).json({error:'请稍后重试'});return;}
  const account=quotaAccount(req);
  if(!account) {res.status(401).json({error:'请重新登录后使用'});return;}
  if(!allow(account.subject,40)) {res.status(429).json({error:'请求过快'});return;}
  return account;
}

function forward(owner,body) {
  const data=JSON.stringify({owner,body});
  return new Promise((resolve,reject)=>{
    const request=http.request({socketPath:'/run/qai-worker/control.sock',path:'/',method:'POST',
      signal:AbortSignal.timeout(4000),headers:{'Content-Length':Buffer.byteLength(data)}},response=>{
      const chunks=[];
      let size=0;
      response.on('data',chunk=>{
        if((size+=chunk.length)>220000) response.destroy(new Error('limit'));
        else chunks.push(chunk);
      });
      response.on('error',reject);
      response.on('end',()=>{
        try {resolve({code:response.statusCode,data:JSON.parse(Buffer.concat(chunks).toString())});}
        catch(e) {reject(e);}
      });
    });
    request.on('error',reject);
    request.end(data);
  });
}

export default async function gateway(req,res) {
  const account=protect(req,res);
  if(!account) return;
  if(req.method!=='POST'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))
    return res.status(405).json({error:'需要 JSON POST'});
  const body=req.body;
  if(!body||!['start','get','cancel','list','delete'].includes(body.op)||
    Object.keys(body).some(k=>!['op','id','mode','goal','delay'].includes(k)))
    return res.status(400).json({error:'不支持的操作'});
  try {
    if(body.op==='start') {
      const ip=req.headers['x-real-ip'];
      const config=await loadAiConfig();
      if(typeof body.goal!=='string'||!config.enabled||config.blockedIps.includes(ip)||
        resolveOverrideLimit(config,ip,account)===0||findBlockedKeyword(config,[{role:'user',content:body.goal}]))
        return res.status(403).json({error:'该任务受站点策略限制'});
      if(!allow('start:'+ip,4)) return res.status(429).json({error:'提交过快'});
    }
    const reply=await forward(account.subject,body);
    return res.status(reply.code).json(reply.data);
  } catch {return res.status(503).json({error:'后台服务暂不可用'});}
}
