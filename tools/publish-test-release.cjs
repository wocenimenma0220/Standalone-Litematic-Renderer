'use strict';
// 复用仓库凭据助手，凭据仅保留在内存并用于当前仓库的 GitHub 发布端点。

const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),repo='wocenimenma0220/Standalone-Litematic-Renderer';
const verMod=require('./version.cjs'),version=verMod.sync(root),relMeta=verMod.releaseInfo(root),tag='v'+version.display;
const changes = fs.readFileSync(path.join(root, 'docs/修复记录.md'), 'utf8');
const body = changes.split(/<details>\s*<summary>历史版本/)[0].trim();
const title = process.env.LITEMATIC_RELEASE_TITLE || version.title;
const prerelease=version.version.includes('-'),makeLatest=prerelease?'false':'true';
const report=path.join(root,'tools/verify/publish-output/release-'+version.version+'.json');
function credential(){const raw=cp.execFileSync('git',['-c','credential.interactive=never','credential','fill'],{cwd:root,input:`protocol=https\nhost=github.com\npath=${repo}.git\n\n`,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'},timeout:15000,stdio:['pipe','pipe','pipe']}).toString();const fields=Object.fromEntries(raw.trim().split(/\r?\n/).map(line=>{const i=line.indexOf('=');return[line.slice(0,i),line.slice(i+1)];}));if(!fields.password)throw Error('GitHub authentication unavailable');return fields.password;}
async function main(){
 const token=credential(),base=`https://api.github.com/repos/${repo}`;
 async function request(url,method='GET',data,headers={}){const target=new URL(url);if(!['api.github.com','uploads.github.com'].includes(target.hostname)||!target.pathname.startsWith(`/repos/${repo}/`)&&target.pathname!==`/repos/${repo}`)throw Error('Unexpected GitHub destination');const response=await fetch(url,{method,headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${token}`,'X-GitHub-Api-Version':'2026-03-10','User-Agent':'Litematic-Viewer-release',...headers},body:data,duplex:data&&typeof data!=='string'?'half':undefined,redirect:'error',signal:AbortSignal.timeout(15*60*1000)});if(response.status===204)return null;const value=await response.json();if(!response.ok)throw Error(`GitHub ${method} failed (${response.status}): ${value.message||'Request rejected'}`);return value;}
 if(process.argv[2]==='probe'){const data=await request(base);console.log(JSON.stringify({authenticated:true,repository:data.full_name,canPush:data.permissions?.push}));return;}
 const sha=process.argv[2];if(!/^[a-f0-9]{40}$/.test(sha))throw Error('Expected verified commit SHA');if(cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sha)throw Error('Local commit changed');
 const remote=await request(base+'/commits/'+sha);if(remote.sha!==sha)throw Error('Source commit is not on GitHub');
 const candidates=[
  {name:version.zipName+'.zip',file:'dist/'+version.zipName+'.zip',type:'application/zip',verifySum:true},
  {name:relMeta.setupExeName,file:'dist/'+relMeta.setupExeName,type:'application/vnd.microsoft.portable-executable',verifySum:true,optional:true},
  {name:relMeta.patchZipName,file:'dist/'+relMeta.patchZipName,type:'application/zip',verifySum:true,optional:true},
  {name:relMeta.manifestName,file:'dist/'+relMeta.manifestName,type:'application/json',verifySum:false,optional:true},
  {name:'Changes.md',file:'docs/修复记录.md',type:'text/markdown; charset=utf-8',verifySum:true},
  {name:'SHA256SUMS.txt',file:'dist/SHA256SUMS-'+version.display+'.txt',type:'text/plain',verifySum:false}
 ];
 const assets=candidates.filter(a=>!a.optional||fs.existsSync(path.join(root,a.file))).map(a=>{const file=path.join(root,a.file),bytes=fs.readFileSync(file);return{...a,file,size:bytes.length,digest:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')};});
 const sumAsset=assets.find(a=>a.name==='SHA256SUMS.txt');
 const sums=fs.readFileSync(sumAsset.file,'utf8').toLowerCase();for(const a of assets)if(a.verifySum&&!sums.includes(a.digest.slice(7)+'  '+a.name.toLowerCase()))throw Error('Checksum file mismatch: '+a.name);
 const tagRefs=await request(base+'/git/matching-refs/tags/'+tag);if(tagRefs.some(ref=>ref.ref==='refs/tags/'+tag&&ref.object.sha!==sha))throw Error('Version tag already targets another commit');
 // Let GitHub create the tag at publication, after all draft assets have been verified.
 const releases=await request(base+'/releases?per_page=100');let release=releases.find(r=>r.tag_name===tag||r.tag_name.startsWith('untagged-')&&(r.name===tag||r.name===title)&&r.body===body);if(release&&release.target_commitish!==sha){if(!release.draft&&!release.tag_name.startsWith('untagged-'))throw Error('Existing published release targets another commit');const changed=cp.execFileSync('git',['diff','--name-only',release.target_commitish,sha],{cwd:root,encoding:'utf8'}).trim().split(/\r?\n/).filter(Boolean);if(changed.some(file=>file!=='tools/publish-test-release.cjs'))throw Error('Packaged application changed since draft creation');const refs=await request(base+'/git/matching-refs/tags/'+tag);if(refs.some(ref=>ref.object.sha!==sha))throw Error('Version tag targets another commit');release=await request(base+'/releases/'+release.id,'PATCH',JSON.stringify({tag_name:tag,target_commitish:sha}),{'Content-Type':'application/json'});if(release.target_commitish!==sha)throw Error('Draft commit update failed');}
 if(!release)release=await request(base+'/releases','POST',JSON.stringify({tag_name:tag,target_commitish:sha,name:title,body,draft:true,prerelease,generate_release_notes:false}),{'Content-Type':'application/json'});
 fs.mkdirSync(path.dirname(report),{recursive:true});fs.writeFileSync(report,JSON.stringify({stage:'draft',id:release.id,commit:sha},null,2));console.log(JSON.stringify({stage:'draft',id:release.id,tag}));
 for(const asset of assets){let old=release.assets.find(a=>a.name===asset.name);if(!old&&asset.name==='2D-TNT-and-Entities.md'){const renamed=release.assets.find(a=>a.name==='default.md'&&a.size===asset.size&&a.digest===asset.digest);if(renamed){if(!release.draft)throw Error('Cannot rename an already published asset');old=await request(base+'/releases/assets/'+renamed.id,'PATCH',JSON.stringify({name:asset.name,label:'二维 TNT 与实体说明（中文）'}),{'Content-Type':'application/json'});release.assets=release.assets.map(a=>a.id===old.id?old:a);}}if(old){if(old.state==='uploaded'&&old.size===asset.size&&old.digest===asset.digest)continue;if(release.draft&&asset.name==='SHA256SUMS.txt'){await request(base+'/releases/assets/'+old.id,'DELETE');release.assets=release.assets.filter(a=>a.id!==old.id);}else throw Error('Existing asset differs: '+asset.name);}if(!release.draft)throw Error('Published release is missing an asset');let read=0,next=32*1024*1024;async function* chunks(){for await(const c of fs.createReadStream(asset.file)){read+=c.length;if(read>=next){console.log(JSON.stringify({stage:'uploading',name:asset.name,readMiB:Math.round(read/1048576),totalMiB:Math.round(asset.size/1048576)}));next+=32*1024*1024;}yield c;}}
  const saved=await request(release.upload_url.replace(/\{.*$/,'')+'?name='+encodeURIComponent(asset.name),'POST',chunks(),{'Content-Type':asset.type,'Content-Length':String(asset.size)});if(saved.state!=='uploaded'||saved.size!==asset.size||saved.digest!==asset.digest)throw Error('Asset verification failed: '+asset.name);console.log(JSON.stringify({stage:'uploaded',name:asset.name,size:saved.size,digest:saved.digest}));release=await request(base+'/releases/'+release.id);
 }
 for(const a of assets)if(!release.assets.some(x=>x.name===a.name&&x.state==='uploaded'&&x.size===a.size&&x.digest===a.digest))throw Error('Missing verified asset');
 if(release.draft)release=await request(base+'/releases/'+release.id,'PATCH',JSON.stringify({tag_name:tag,target_commitish:sha,draft:false,prerelease,name:title,body,make_latest:makeLatest}),{'Content-Type':'application/json'});
 const published=await request(base+'/releases/tags/'+tag);if(published.id!==release.id||published.draft||published.prerelease!==prerelease||published.body!==body)throw Error('Published release verification failed');
 if(!prerelease&&(await request(base+'/releases/latest')).id!==published.id)throw Error('Stable release was not marked latest');
 const ref=await request(base+'/git/ref/tags/'+tag);if(ref.object.sha!==sha)throw Error('Release tag differs from tested commit');const result={pass:true,url:published.html_url,tag:published.tag_name,commit:sha,body:published.body,prerelease:published.prerelease,assets:published.assets.map(a=>({name:a.name,size:a.size,digest:a.digest,url:a.browser_download_url}))};fs.writeFileSync(report,JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
main().catch(error=>{console.error(JSON.stringify({message:error.message,cause:error.cause?.message,code:error.cause?.code}));process.exitCode=1;});
