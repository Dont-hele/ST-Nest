import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const sha=()=>createHash('sha256');
// Source bundles may contain literal control characters in strings.
const sourceText=/\.(?:[cm]?[jt]sx?|html?|css|scss|less|json[cl]?|md|txt|svg|ya?ml|xml|vue|svelte|toml|sh)$/i;
const binary=/\.(?:png|jpe?g|gif|bmp|ico|webp|avif|tiff?|woff2?|ttf|otf|eot|zip|gz|xz|7z|rar|tar|br|pdf|bin|dat|exe|dll|so|node|wasm|db|sqlite3?|mp[34]|ogg|wav|flac|webm|mkv|mov|pack|class|jar|p12|der)$/i;

// Hash bytes in parallel with a candidate text stream. Late binary evidence
// discards the entire text candidate. Preserve BOM, lone CR and final newline.
export async function fingerprint(chunks,name){
 const raw=sha(),lf=sha(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 const known=sourceText.test(name);
 let text=!binary.test(name),pending='';
 function consume(buf,last){
  if(!text)return;
  let value;
  try{value=pending+decoder.decode(buf,{stream:!last});}
  catch{text=false;return;}
  if(value.includes('\0')||(!known&&/[\x01-\x08\x0b\x0e-\x1f\x7f-\x9f]/.test(value))){text=false;return;}
  pending=!last&&value.endsWith('\r')?'\r':'';
  if(pending)value=value.slice(0,-1);
  lf.update(value.replaceAll('\r\n','\n'));
 }
 for await(const buf of chunks){raw.update(buf);consume(buf,false);}
 consume(undefined,true);
 const exact=raw.digest('base64url'),code=text?lf.digest('base64url'):exact;
 return code===exact?[code]:[code,exact];
}

export async function addonHash(dir){
 const h=sha(),entries=[];
 let bytes=0,partial=false;
 async function visit(parent){
  for(const n of (await fs.readdir(parent)).sort()){
   if(n.startsWith('.')||/^(node_modules|data|logs|backups)$/i.test(n))continue;
   const file=path.join(parent,n),st=await fs.lstat(file);
   if(st.isDirectory()){await visit(file);continue;}
   if(!st.isFile()||st.nlink!==1)throw Error('无法校验文件');
   const rel=path.relative(dir,file).split(path.sep).join('/');
   const stream=st.size<=262144?[await fs.readFile(file)]:(await fs.open(file,'r')).createReadStream();
   const sums=await fingerprint(stream,n);
   h.update(JSON.stringify([rel,sums[0]]));
   const row=[rel,...sums];
   bytes+=Buffer.byteLength(JSON.stringify(row))+1;
   if(bytes<=131072)entries.push(row);
   else partial=true;
  }
 }
 await visit(dir);
 return {code:h.digest('hex'),entries,partial};
}

// Limit diagnostics independently of the complete comparison. Use a stable
// order so that concurrent directory scans give identical beacon signatures.
export function limitDetails(addons,limit=524288){
 for(const a of addons){
  if(!a.entries)continue;
  let count=0;
  for(const row of a.entries){
   const len=Buffer.byteLength(JSON.stringify(row))+1;
   if(len>limit)break;
   limit-=len;count++;
  }
  if(count<a.entries.length){a.entries.length=count;a.partial=true;}
 }
}
export function details(a,b){
 if(!a?.entries||!b?.entries)return null;
 const rows=new Map(b.entries.map(row=>[row[0],row]));
 const counts={format:0,content:0,local:0,remote:0};
 // Bound memory even when most differences are line endings.
 const buckets={content:[],local:[],remote:[],format:[]};
 function add(kind,file){
  counts[kind]++;
  if(buckets[kind].length<100)buckets[kind].push({kind,file});
 }
 for(const [file,code,raw=code] of a.entries){
  const r=rows.get(file);
  if(!r){if(!b.partial)add('local',file);continue;}
  rows.delete(file);
  if(r[1]!==code)add('content',file);
  else if((r[2]??r[1])!==raw)add('format',file);
 }
 if(!a.partial)for(const file of rows.keys())add('remote',file);
 return {counts,files:Object.values(buckets).flat().slice(0,100),partial:!!(a.partial||b.partial)};
}
