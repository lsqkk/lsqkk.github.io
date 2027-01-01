// Developer preview only. Never mount in the site's API or on the relay.
import {createServer} from 'node:http';
import {readFile,realpath,stat} from 'node:fs/promises';
import path from 'node:path';
import {readVisual} from '../api/_qai-visual.js';
import mime from 'mime-types';
const root=await realpath('dist');
const host='127.0.0.1', port=4321, authority=host+':'+port;
const origin='http://'+authority;
let active=0,hits=[];
createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  res.setHeader('Referrer-Policy','no-referrer');
  const end=(status,data)=>{res.writeHead(status);res.end(data);};
  if(req.headers.host!==authority)return end(403);
  try{
    if(req.url==='/__qai/view'){
      res.setHeader('Content-Type','application/json');
      if(req.method!=='POST'||req.headers.origin!==origin||req.headers['sec-fetch-site']!=='same-origin'||
        req.headers['content-type']!=='application/json'||!(Number(req.headers['content-length'])<=4096))return end(403);
      hits=hits.filter(t=>Date.now()-t<60000);
      if(active>=5||hits.length>=100)return end(429,JSON.stringify({error:'本机读取繁忙，请稍后重试'}));
      hits.push(Date.now());active++;
      try{
        let body='';req.setEncoding('utf8');
        for await(const chunk of req)body+=chunk;
        const {url,kind}=JSON.parse(body);
        const output=await readVisual(url,kind);
        return end(200,JSON.stringify(output));
      }catch(e){return end(400,JSON.stringify({error:e.message.length<100?e.message:'本机渲染未完成'}));}
      finally{active--;}
    }
    if(!['HEAD','GET'].includes(req.method))return end(405);
    const url=new URL(req.url,origin);
    let file=path.resolve(root,'.'+decodeURIComponent(url.pathname));
    if(!file.startsWith(root+path.sep)&&file!==root)return end(403);
    if((await stat(file)).isDirectory())file=path.join(file,'index.html');
    file=await realpath(file);
    if(!file.startsWith(root+path.sep))return end(403);
    res.setHeader('Content-Type',mime.contentType(path.extname(file))||'application/octet-stream');
    let data=await readFile(file);
    if(file===path.join(root,'a','qai','index.html'))data=data.toString().replace('</head>','<meta name="qai-local-preview" content="1"></head>');
    end(200,data);
  }catch{end(404);}
}).listen(port,host,()=>console.log(origin+'/a/qai/'));
