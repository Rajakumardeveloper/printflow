const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
// On Render, set STORAGE_DIR to a mounted persistent disk (for example /opt/render/project/src/storage).
const STORAGE_DIR = process.env.STORAGE_DIR || ROOT;
const DATA_DIR = path.join(STORAGE_DIR, 'data');
const UPLOAD_DIR = path.join(STORAGE_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'jobs.json');
const PORT = Number(process.env.PORT || 3000);
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-me-now';
const MAX_SIZE = 100 * 1024 * 1024;
const ALLOWED = new Set(['.pdf','.doc','.docx','.ppt','.pptx','.xls','.xlsx','.txt','.jpg','.jpeg','.png','.webp','.bmp','.zip','.rar']);

async function setup() { await fsp.mkdir(DATA_DIR, {recursive:true}); await fsp.mkdir(UPLOAD_DIR, {recursive:true}); try { await fsp.access(DB_FILE); } catch { await writeDb([]); } }
async function readDb() { try { return JSON.parse(await fsp.readFile(DB_FILE, 'utf8')); } catch { return []; } }
async function writeDb(jobs) { const tmp = `${DB_FILE}.${process.pid}.tmp`; await fsp.writeFile(tmp, JSON.stringify(jobs, null, 2)); await fsp.rename(tmp, DB_FILE); }
function json(res, code, payload) { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(payload)); }
function text(res, code, body) { res.writeHead(code, {'Content-Type':'text/plain; charset=utf-8'}); res.end(body); }
function typeFor(file) { return {'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.txt':'text/plain'}[path.extname(file).toLowerCase()] || 'application/octet-stream'; }
function needsAuth(req, res) { const auth = req.headers.authorization || ''; const expected = `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}`; if (auth === expected) return false; res.writeHead(401, {'WWW-Authenticate':'Basic realm="PrintFlow Admin"'}); res.end('Admin authentication required'); return true; }
async function body(req) { const parts=[]; let size=0; for await (const c of req) { size += c.length; if(size > MAX_SIZE + 2*1024*1024) throw new Error('Upload is larger than 100 MB'); parts.push(c); } return Buffer.concat(parts); }
function parseMultipart(buffer, boundary) { const marker = Buffer.from(`--${boundary}`); const result=[]; let at=buffer.indexOf(marker); while (at !== -1) { let start = at + marker.length; if (buffer.slice(start,start+2).toString()==='--') break; if (buffer.slice(start,start+2).toString()==='\r\n') start +=2; const end=buffer.indexOf(marker,start); if(end === -1) break; const part=buffer.slice(start,end-2); const headerEnd=part.indexOf(Buffer.from('\r\n\r\n')); if(headerEnd!==-1) { const header=part.slice(0,headerEnd).toString('utf8'); const data=part.slice(headerEnd+4); const name=/(?:^|;)\s*name="([^"]+)"/.exec(header)?.[1]; const filename=/filename="([^"]*)"/.exec(header)?.[1]; if(name) result.push({name,filename, data}); } at=end; } return result; }
function safeName(name) { return path.basename(name).replace(/[^a-zA-Z0-9._ -]/g,'_').slice(0,120) || 'file'; }
async function upload(req,res) { try { const match=/boundary=([^;]+)/i.exec(req.headers['content-type']||''); if(!match) return json(res,400,{error:'Expected a multipart upload.'}); const parts=parseMultipart(await body(req),match[1]); const customer=(parts.find(p=>p.name==='customerName')?.data.toString().trim()||'').slice(0,100); const whatsapp=(parts.find(p=>p.name==='whatsapp')?.data.toString().trim()||'').slice(0,30); const files=parts.filter(p=>p.name==='files' && p.filename && p.data.length);
    if(!customer) return json(res,400,{error:'Customer name is required.'}); if(!files.length) return json(res,400,{error:'Select at least one file.'}); if(files.some(f=>f.data.length>MAX_SIZE || !ALLOWED.has(path.extname(f.filename).toLowerCase()))) return json(res,400,{error:'One or more files are unsupported or exceed 100 MB.'});
    const fingerprint=crypto.createHash('sha256').update(customer+whatsapp+files.map(f=>f.filename+f.data.length+crypto.createHash('sha1').update(f.data).digest('hex')).join('|')).digest('hex'); const jobs=await readDb(); if(jobs.some(j=>j.fingerprint===fingerprint && Date.now()-new Date(j.createdAt).getTime()<10*60*1000)) return json(res,409,{error:'This looks like a duplicate upload. Please wait before submitting again.'});
    const id=`PF-${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`; const stored=[]; for (const file of files) { const original=safeName(file.filename); const diskName=`${id}-${crypto.randomUUID()}-${original}`; await fsp.writeFile(path.join(UPLOAD_DIR,diskName),file.data,{flag:'wx'}); stored.push({originalName:original,diskName,size:file.data.length,type:path.extname(original).slice(1).toUpperCase()}); }
    const job={id, customer, whatsapp, files:stored, status:'Pending', createdAt:new Date().toISOString(), fingerprint}; jobs.unshift(job); await writeDb(jobs); json(res,201,{message:'Your documents have been uploaded successfully. The print shop has received your files.',jobId:id});
  } catch(e) { json(res,400,{error:e.message || 'Could not process upload.'}); } }
function publicJob(j) { const {fingerprint,...safe}=j; return safe; }
async function api(req,res,url) { if(req.method==='POST' && url.pathname==='/api/upload') return upload(req,res); if(!url.pathname.startsWith('/api/admin')) return json(res,404,{error:'Not found'}); if(needsAuth(req,res)) return; let jobs=await readDb();
  if(req.method==='GET' && url.pathname==='/api/admin/jobs') return json(res,200,jobs.map(publicJob));
  if(req.method==='GET' && url.pathname==='/api/admin/export') { const rows=['Job ID,Customer,WhatsApp,Files,Status,Uploaded']; jobs.forEach(j=>rows.push([j.id,j.customer,j.whatsapp,j.files.map(f=>f.originalName).join(' | '),j.status,j.createdAt].map(v=>`"${String(v||'').replace(/"/g,'""')}"`).join(','))); res.writeHead(200,{'Content-Type':'text/csv','Content-Disposition':'attachment; filename="print-jobs.csv"'}); return res.end(rows.join('\n')); }
  const m=/^\/api\/admin\/jobs\/([^/]+)(?:\/(status))?$/.exec(url.pathname); if(m && req.method==='PATCH' && m[2]) { const incoming=JSON.parse((await body(req)).toString()||'{}'); const job=jobs.find(j=>j.id===m[1]); if(!job || !['Pending','Printed'].includes(incoming.status)) return json(res,400,{error:'Invalid request'}); job.status=incoming.status; job.printedAt=incoming.status==='Printed'?new Date().toISOString():null; await writeDb(jobs); return json(res,200,publicJob(job)); }
  if(m && req.method==='DELETE') { const index=jobs.findIndex(j=>j.id===m[1]); if(index<0) return json(res,404,{error:'Job not found'}); const [job]=jobs.splice(index,1); await writeDb(jobs); await Promise.all(job.files.map(f=>fsp.unlink(path.join(UPLOAD_DIR,f.diskName)).catch(()=>{}))); return json(res,200,{ok:true}); }
  const fileMatch=/^\/api\/admin\/files\/([^/]+)\/(view|download)$/.exec(url.pathname); if(fileMatch && req.method==='GET') { const job=jobs.find(j=>j.id===fileMatch[1]); const file=job?.files.find(f=>f.diskName===url.searchParams.get('file')); if(!file) return text(res,404,'File not found'); const headers={'Content-Type':typeFor(file.originalName),'X-Content-Type-Options':'nosniff'}; if(fileMatch[2]==='download') headers['Content-Disposition']=`attachment; filename="${file.originalName.replace(/"/g,'')}"`; res.writeHead(200,headers); return fs.createReadStream(path.join(UPLOAD_DIR,file.diskName)).pipe(res); }
  json(res,404,{error:'Not found'});
}
async function serve(req,res,url) { if(url.pathname.startsWith('/api/')) return api(req,res,url); let name=url.pathname==='/admin'?'admin.html':url.pathname==='/'?'index.html':url.pathname.slice(1); const file=path.resolve(ROOT,'public',name); if(!file.startsWith(path.join(ROOT,'public')) || !fs.existsSync(file)) return text(res,404,'Not found'); res.writeHead(200,{'Content-Type': name.endsWith('.css')?'text/css':name.endsWith('.js')?'application/javascript':'text/html','X-Content-Type-Options':'nosniff'}); fs.createReadStream(file).pipe(res); }
setup().then(()=>http.createServer((req,res)=>serve(req,res,new URL(req.url,`http://${req.headers.host}`))).listen(PORT, '0.0.0.0', ()=>console.log(`PrintFlow is running on port ${PORT}`)));
