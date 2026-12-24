import http from 'http';import fs from 'fs';import path from 'path';import {fileURLToPath} from 'url';
const d=path.dirname(fileURLToPath(import.meta.url));
const T={'.html':'text/html; charset=utf-8','.js':'text/javascript','.jpg':'image/jpeg','.png':'image/png','.css':'text/css'};
http.createServer((q,r)=>{
  let p=decodeURIComponent((q.url||'/').split('?')[0]);
  if(p==='/')p='/index.html';
  const f=path.normalize(path.join(d,p));
  if(!f.startsWith(d)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.statusCode=404;return r.end('not found')}
  r.setHeader('content-type',T[path.extname(f)]||'application/octet-stream');
  fs.createReadStream(f).pipe(r);
}).listen(5199);
