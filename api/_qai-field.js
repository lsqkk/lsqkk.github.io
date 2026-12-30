import {allowOrigin, SITE_ORIGINS} from './_cors.js';
import {randomUUID} from 'node:crypto';

// Temporary ciphertext mailboxes on the single-process ECS adapter. Never persist prompts or readings.
const rooms = new Map();
const purge = () => {
  for (const [id,room] of rooms) if (room.expires <= Date.now()) rooms.delete(id);
};
setInterval(purge,30000).unref();
export default function field(req,res) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Vary','Origin');
  res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type');
  if (!allowOrigin(req,res,SITE_ORIGINS)) return res.status(403).end();
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end();
  const {op,id,owner,payload,after} = req.body || {};
  const send = (data,status=200)=>res.status(status).json(data);
  if (op === 'create' || op === 'submit') {
    if (typeof payload !== 'string' || payload.length > 12000 || !/^[\w+/=]{40,}$/.test(payload)) return send({error:'数据格式错误或过长'},400);
  }
  purge();
  if (!req.fieldAccount) return send({error:'请登录后使用'},401);
  if (op === 'create') {
    if([...rooms.values()].some(r=>r.account===req.fieldAccount))return send({error:'已有一场实验在进行，请结束后再试'},429);
    if (rooms.size >= 24) return send({error:'房间已满，请稍后重试'},429);
    const id = randomUUID(), owner = randomUUID(), expires = Date.now()+900000;
    rooms.set(id,{owner,account:req.fieldAccount,expires,payload,answers:[]});
    return send({id,owner,expires});
  }
  const room = rooms.get(id);
  if (!room) return send({error:'本次采样已结束或过期'},410);
  if (op === 'join') return send({payload:room.payload,expires:room.expires});
  if (op === 'submit') {
    if (room.answers.length >= 32) return send({error:'本次采样已满'},429);
    if (!room.answers.includes(payload)) room.answers.push(payload);
    return send({ok:true});
  }
  if (room.owner !== owner || room.account!==req.fieldAccount) return send({error:'仅发起人可操作'},403);
  if (op === 'poll') return send({answers:room.answers.slice(Math.max(0,Number(after)||0))});
  if (op === 'close') { rooms.delete(id); return send({ok:true}); }
  return send({error:'未知操作'},400);
}
