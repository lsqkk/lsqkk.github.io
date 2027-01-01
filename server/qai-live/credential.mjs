import {readFile,stat} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const home='/etc/qai-browser';
const profile=home+'/.config/cloudflare/config/default.json';
const exec=promisify(execFile);

async function load(){
  const dir=await stat(home);
  if(dir.uid!==0||(dir.mode&0o077)!==0)throw Error('unsafe profile');
  const data=JSON.parse(await readFile(profile,'utf8'));
  if(!data.scopes.includes('browser:write')||data.scopes.some(s=>!['offline_access','browser:write'].includes(s)))throw Error('scope');
  return data;
}

export async function configured(){
  if(!/^[a-f0-9]{32}$/i.test(process.env.CLOUDFLARE_ACCOUNT_ID||''))return false;
  if(process.env.CLOUDFLARE_BROWSER_TOKEN)return true;
  if(process.env.QAI_BROWSER_CF_LOGIN!=='1')return false;
  try{
    const data=await load();
    return !!data.oauth_token&&(Date.parse(data.expiration_time)>Date.now()||!!data.refresh_token);
  }catch{return false}
}

export async function credential(){
  if(process.env.CLOUDFLARE_BROWSER_TOKEN)return process.env.CLOUDFLARE_BROWSER_TOKEN;
  if(process.env.QAI_BROWSER_CF_LOGIN!=='1')throw Error('disabled');
  let data=await load();
  if(Date.parse(data.expiration_time)<=Date.now()+10000){
    // The CLI owns OAuth refresh and rotation. Never inherit site credentials.
    await exec(home+'/node_modules/.bin/cf',['auth','whoami'],{
      cwd:home,timeout:14000,maxBuffer:32768,
      env:{HOME:home,PATH:'/usr/bin:/bin',WRANGLER_SEND_METRICS:'false',NODE_OPTIONS:'--max-old-space-size=64'}
    }).catch(()=>{});
    data=await load();
  }
  if(!data.oauth_token||!(Date.parse(data.expiration_time)>Date.now()))throw Error('expired');
  return data.oauth_token;
}
