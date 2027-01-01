// Only reached after origin, login, concurrency and daily quota checks in
// resources.js + publicResourceEndpoint. Never launch a browser on this host.
import {publicResource,RelayError} from './_public-resource.js';

export async function readVisual(url,kind,read=publicResource){
  const page=kind==='page', css=kind==='css';
  if(!page&&!css&&kind!=='image')throw new RelayError('资源类型错误',400);
  const limit=page?512*1024:css?256*1024:160*1024;
  const response=await read(url,{limit,prefixOnly:page,accept:page?'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1':css?'text/css':'image/webp,image/png,image/jpeg,image/gif'});
  const type=(response.headers['content-type']||'').split(';')[0].trim().toLowerCase();
  if(response.status!==200)throw new RelayError('目标站点返回 HTTP '+response.status);
  const supported=page?/^(text\/(html|plain|markdown)|application\/(xhtml\+xml|json))$/:css?/^text\/css$/:/^image\/(png|jpeg|webp|gif)$/;
  if(!supported.test(type))throw new RelayError('该资源类型不支持预览',415);
  const {body}=response;
  if(body.length>limit)throw new RelayError('资源过大',413);
  const out={url:response.url.href,type,truncated:body.length===limit};
  if(!page&&!css)return {...out,image:'data:'+type+';base64,'+body.toString('base64')};
  const encoding=/charset=["']?(gbk|gb2312|gb18030)/i.test(response.headers['content-type']+' '+body.subarray(0,1024).toString())?'gb18030':'utf-8';
  return {...out,content:new TextDecoder(encoding).decode(body)};
}
