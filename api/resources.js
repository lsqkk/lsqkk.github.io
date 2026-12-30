import { quotaAccount } from './_quota-session.js';
import remoteImport from './_remote-import.js';
import terminalHttp from './_terminal-http.js';
import field from './_qai-field.js';
import qaiFetch from './_qai-fetch.js';

let readers=0;
const handlers = new Map([
    ['remote-import', remoteImport],
    ['terminal-http', terminalHttp],
    ['qai-field', field],
    ['qai-fetch', qaiFetch]
]);

export default function handler(req, res) {
    const route = handlers.get(req.query?.resourceRoute);
    if (!route) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(404).json({ error: 'Unknown resource route' });
    }
    if (route===qaiFetch || route===field) {
        const origin=req.headers.origin;
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Vary','Origin');
        if (!['https://lsqkk.github.io','https://130923.xyz','https://www.130923.xyz'].includes(origin)) return res.status(403).end();
        res.setHeader('Access-Control-Allow-Origin',origin);
        res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods',route===field?'POST, OPTIONS':'GET, OPTIONS');
        if(req.method==='OPTIONS') return res.status(204).end();
        const account=quotaAccount(req);
        if(!account) return res.status(401).json({error:'请登录后使用工作区联网功能'});
        if(route===qaiFetch) {
            if(process.env.QUARK_API_SERVER==='1') delete req.headers['x-vercel-forwarded-for'];
            if(readers>=5) return res.status(429).json({error:'网页读取繁忙，请稍后再试'});
            readers++;
            return Promise.resolve().then(()=>route(req,res)).finally(()=>{readers--;});
        }
        req.fieldAccount=account.subject;
    }
    return route(req, res);
}
