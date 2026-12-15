import{Buffer}
from'node:buffer';
import{ChildProcess,execFileSync}
from'node:child_process';
import*as crypto from'node:crypto';
import*as fs from'node:fs';
import{createRequire,syncBuiltinESMExports}
from'node:module';
import*as os from'node:os';
import*as path from'node:path';
import process from'node:process';
import{URL,fileURLToPath,pathToFileURL}
from'node:url';
import{promisify}
from'node:util';
import*as zlib from'node:zlib';
const[ENV_SNAP,ENV_SNAP_DIR,ENV_ROOT,ENV_HASH,ENV_PATH,ENV_PATHEXT]='EXECUTING_HARNESS_SNAPSHOT BOOTSTRAP_SNAPSHOT_DIR QUALIFICATION_WORKTREE_ROOT MEASURED_HARNESS_SHA256 INITIAL_ENV_PATH INITIAL_ENV_PATHEXT'.split(' ').map((s)=>`MISSIONSPEC_${s}`),INITIAL_ENV_PATH=process.env[ENV_PATH]??process.env.PATH??'',INITIAL_ENV_PATHEXT=process.env[ENV_PATHEXT]??process.env.PATHEXT??'.COM;.EXE;.BAT;.CMD',PACKAGE_NAME='@msn-control/missionspec',ALL_FAMILIES='copilot,codex,claude',EXEC_MODE='cli-adapter-simulation',RUNTIME_REL='.missionspec/.runtime',CHANGES_REL='.missionspec/changes',QUAL_DIR_REL='docs/qualification',QUAL_TARGET='qualification-bundle',POPULATE_STG_REL=`${RUNTIME_REL}/populate-staging`,JOURNALS_REL=`${RUNTIME_REL}/journals`,HARNESS_REL='scripts/run-qualification.mjs',VERIFY_BUNDLE_REL='scripts/verify-qualification-bundle.mjs',REQUEST_REL=`${RUNTIME_REL}/unsigned-qualification-signing-request.json`,BUNDLE_REL=`${QUAL_DIR_REL}/v1-qualification-bundle.json`,OP_WRITE_REQ='write-qualification-signing-request',OP_APPLY_SIG='incorporate-qualification-signature',GIT_ENV_ALLOWLIST='PATH HOME USER LOGNAME SHELL TMPDIR TMP TEMP LANG LC_ALL TERM SYSTEMROOT COMSPEC WINDIR PATHEXT APPDATA LOCALAPPDATA USERPROFILE'.split(' '),O_RDONLY_NOFOLLOW=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0),O_DIR_NOFOLLOW=O_RDONLY_NOFOLLOW|(fs.constants.O_DIRECTORY??0),O_CREAT_EXCL_NOFOLLOW=fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW??0),CHANGE_ID_RE=/^[a-z0-9]+(?:-[a-z0-9]+)*$/,UUID_V4_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,HEX_40_RE=/^[0-9a-f]{40}$/,HEX_64_RE=/^[0-9a-f]{64}$/,NULL_GIT_CFG=process.platform==='win32'?'NUL':'/dev/null',IS_WIN=process.platform==='win32',nativeRealpath=fs.realpathSync.native,isPlainObject=(v)=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v),isValidHex64=(v)=>typeof v==='string'&&HEX_64_RE.test(v),isNonRepeatedHex64=(v)=>isValidHex64(v)&&!/^([0-9a-f])\1{63}$/.test(v),sameStringArray=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i]),pickDevIno=(st)=>({dev:st.dev,ino:st.ino}
),fail=(msg)=>{throw new Error(msg);
}
,assert=(cond,msg='Assertion failed.')=>{if(!cond)throw new Error(msg);
}
,sha256Hex=(val)=>crypto.hash('sha256',val,'hex');
async function withTempEnv(patch,fn){const saved=Object.keys(patch).map((k)=>[k,process.env[k]]);Object.assign(process.env,patch);try{return await fn();}finally{for(const[k,v]of saved)if(v===undefined)delete process.env[k];
 else process.env[k]=v;}
}
const getEnvCaseInsensitive=(env,key)=>{if(!isPlainObject(env))return undefined;if(!IS_WIN)return typeof env[key]==='string'?env[key]:env[key]===undefined?undefined:null;const hits=Object.entries(env).filter(([k])=>k.toUpperCase()===key.toUpperCase());
 return!hits.length?undefined:hits.every(([,v])=>typeof v==='string'&&v===hits[0][1])?hits[0][1]:null;
}
,hasEnvVal=(env,key,exp)=>getEnvCaseInsensitive(env,key)===exp;
for(const k of Object.keys(process.env))if(k.startsWith('GIT_'))delete process.env[k];
Object.assign(process.env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:NULL_GIT_CFG,GIT_ATTR_NOSYSTEM:'1'}
);
function resolveCleanAbs(cand,mustExist=false){if(typeof cand!=='string'||!cand||cand.includes('\0')||!path.isAbsolute(cand)||path.resolve(cand)!==cand)return null;const{root}=path.parse(cand),segs=cand.slice(root.length).split(path.sep).filter(Boolean);if(segs.some((s)=>s==='.'||s==='..'))return null;let cur=root,real=root,missing=false;for(const seg of segs){cur=path.join(cur,seg);if(!missing){try{const st=fs.lstatSync(cur);if(st.isSymbolicLink()||!st.isDirectory())return null;real=nativeRealpath(cur);continue;}catch(e){if(mustExist||e?.code!=='ENOENT')return null;missing=true;}}real=path.join(real,seg);}return real;}
const cjsRequire=createRequire(import.meta.url),cjsChildProcess=cjsRequire('node:child_process'),origChildProcessMethods=new Map('execFile spawn exec fork execFileSync spawnSync execSync'.split(' ').map((k)=>[k,cjsChildProcess[k]])),origProtoSpawn=ChildProcess.prototype.spawn;
let activeLaunchAuditContext=null;
(()=>{const cloneEnv=(o)=>(isPlainObject(o)?Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)])):{}),toCwd=(c)=>(c instanceof URL?fileURLToPath(c):typeof c==='string'&&c?path.resolve(c):process.cwd()),chkDirs=(args,env)=>{const g=args.find((x)=>x.startsWith('--git-dir=')),w=args.find((x)=>x.startsWith('--work-tree=')),o=getEnvCaseInsensitive(env,'GIT_OBJECT_DIRECTORY');return(!g||(!!resolveCleanAbs(g.slice(10),true)&&!fs.existsSync(path.join(g.slice(10),'commondir'))))&&(!w||!!resolveCleanAbs(w.slice(12),true))&&(o===undefined||!!resolveCleanAbs(o,true));},mkLaunch=(f)=>({effectiveFile:'',args:[],effectiveArgs:null,effectiveCwd:'',shell:false,shellExplicitlyFalse:false,protoSpawnObserved:false,gitDirsOk:true,stdout:'',stderr:'',...f});ChildProcess.prototype.spawn=function(opts){const ctx=activeLaunchAuditContext;if(!ctx)return origProtoSpawn.call(this,opts);const file=String(opts?.file??''),args=Array.isArray(opts?.args)?opts.args.slice(1).map(String):[],cwd=toCwd(opts?.cwd),effectiveEnv=Array.isArray(opts?.envPairs)?Object.fromEntries(opts.envPairs.filter((p)=>typeof p==='string'&&p.indexOf('=')>0).map((p)=>[p.slice(0,p.indexOf('=')),p.slice(p.indexOf('=')+1)])):cloneEnv(process.env),gitDirsOk=chkDirs(args,effectiveEnv);
 if(ctx.activeWrapperEntry){Object.assign(ctx.activeWrapperEntry,{protoSpawnObserved:true,effectiveFile:file,effectiveArgs:args,effectiveEnv,effectiveCwd:cwd,gitDirsOk});ctx.activeWrapperEntry=null;}else ctx.launches.push(mkLaunch({method:'ChildProcess.prototype.spawn',file,effectiveFile:file,args,effectiveArgs:args,effectiveEnv,cwd,effectiveCwd:cwd,protoSpawnObserved:true,gitDirsOk}));return origProtoSpawn.call(this,opts);};for(const[method,orig]of origChildProcessMethods){const noArgs=method==='exec'||method==='execSync',isSync=method.endsWith('Sync'),wrapped=function(...a){const ctx=activeLaunchAuditContext;
 if(!ctx)return orig.apply(this,a);const maybe=noArgs?[]:a[1],raw=noArgs?a[1]:Array.isArray(maybe)?a[2]:maybe,opts=isPlainObject(raw)?raw:undefined;const args=Array.isArray(maybe)?maybe.map(String):[],effectiveEnv=cloneEnv(opts?.env===undefined?process.env:opts.env),shell=noArgs||!!opts?.shell,file=String(a[0]??''),cwd=toCwd(opts?.cwd);
 const rec=mkLaunch({method,file,effectiveFile:isSync&&!shell?file:'',args,effectiveArgs:isSync&&!shell?[...args]:null,effectiveEnv,cwd,effectiveCwd:isSync&&!shell?cwd:'',shell,shellExplicitlyFalse:opts?.shell===false,gitDirsOk:isSync?chkDirs(args,effectiveEnv):true});ctx.launches.push(rec);if(method==='execFile')for(const i of[2,3])if(typeof a[i]==='function'){const cb=a[i];a[i]=function(e,o,er){rec.stdout=String(o??'');rec.stderr=String(er??'');return cb.call(this,e,o,er);};break;}if(!isSync)ctx.activeWrapperEntry=rec;try{return orig.apply(this,a);}finally{if(!isSync)ctx.activeWrapperEntry=null;}};if(method==='execFile'||method==='exec')wrapped[promisify.custom]=(...a)=>{const{promise,resolve,reject}=Promise.withResolvers();promise.child=wrapped(...a,(e,stdout,stderr)=>(e!==null?(Object.assign(e,{stdout,stderr}),reject(e)):resolve({stdout,stderr})));return promise;};cjsChildProcess[method]=wrapped;}syncBuiltinESMExports();})();
const isRelInsideDir=(base,cand)=>{const r=path.relative(base,cand);return!!r&&r!=='..'&&!r.startsWith(`..${path.sep}`)&&!path.isAbsolute(r);
}
,isRelOutsideDir=(base,cand)=>{const r=path.relative(base,cand);return!!r&&(r==='..'||r.startsWith(`..${path.sep}`)||path.isAbsolute(r));
}
,assertOutsideDir=(base,cand,label='dir')=>assert(isRelOutsideDir(nativeRealpath(base),nativeRealpath(cand)),`${label} must be strictly outside.`);
export const assertStrictlyOutsideWorktreeSync=(root,cand,label)=>assertOutsideDir(root,cand,label);
const assertInsideDir=(base,target)=>assert(isRelInsideDir(base,target)),assertSingleBasename=(name)=>(assert(typeof name==='string'&&name.length>0&&name!=='.'&&name!=='..'&&!/[\0/\\]/.test(name)&&!(IS_WIN&&name.includes(':'))),name),fsyncDirFdStrict=(fd)=>{try{fs.fsyncSync(fd);
 }catch(e){if(!'EINVAL EBADF ENOTSUP EPERM EACCES EISDIR'.split(' ').slice(0,IS_WIN?6:3).includes(e?.code))throw e;}
}
,restoreCwdSync=(saved,fb=null)=>{try{process.chdir(saved);}catch(e){if(e?.code==='ENOENT'&&fb)process.chdir(fb);else throw e;}
}
,lstatOrNullSync=(p)=>{try{return fs.lstatSync(p);}catch(e){if(e?.code==='ENOENT')return null;throw e;}
}
,assertSameInode=(st,exp)=>assert(!exp||(st.dev===exp.dev&&st.ino===exp.ino)),assertDirInode=(st,exp)=>{assert(!!st&&!st.isSymbolicLink()&&st.isDirectory(),'not a regular dir');assertSameInode(st,exp);
}
,assertFileInode=(st,exp)=>{assert(!!st&&!st.isSymbolicLink()&&st.isFile());assertSameInode(st,exp);
}
,assertPinnedUnchanged=(dirs)=>{for(const d of dirs){assertDirInode(fs.lstatSync(d.absPath),d.stat);assertDirInode(fs.fstatSync(d.fd),d.stat);}
}
,canonicalDir=(d)=>(assertDirInode(fs.lstatSync(d),null),noSymlinkChain(nativeRealpath(d))),outsideTmpRoot=(root)=>{const tmp=canonicalDir(nativeRealpath(os.tmpdir()));assertStrictlyOutsideWorktreeSync(root,tmp);
 return tmp;
}
,withPinnedDirSync=(root,rel,pfx,cb,allowMissing=false)=>stepPinnedDirChainSync(root,rel,pfx,{allowMissing}
,cb),safeMkdir=(root,rel,pfx)=>stepPinnedDirChainSync(root,rel,pfx,{createMissing:true}
),fsyncDirectoryStrict=(d)=>withPinnedDirSync(d,'',undefined,fsyncDirFdStrict),assertRegularDirStatSync=(d,exp)=>{noSymlinkChain(d);const st=fs.lstatSync(d);assertDirInode(st,exp);return st;
}
,resolveMetaTargetDirSync=(base,spec,exp)=>{assert(!!spec);const target=nativeRealpath(noSymlinkChain(path.resolve(base,spec)));return{target,st:assertRegularDirStatSync(target,exp)};
}
;
function readPinnedFd(filePath,{expectedStat=null,expectedBytes=null,expectedSha256=null}
={}
){const lst=fs.lstatSync(filePath);assertFileInode(lst,expectedStat);const fd=fs.openSync(filePath,O_RDONLY_NOFOLLOW);let bytes;try{assertFileInode(fs.fstatSync(fd),expectedStat??lst);bytes=fs.readFileSync(fd);
 }finally{fs.closeSync(fd);}assert((!expectedBytes||!Buffer.compare(bytes,expectedBytes))&&(!expectedSha256||sha256Hex(bytes)===expectedSha256));return{stat:lst,bytes};
}
const importSnapshotModules=async(dir)=>{const[distIndexModule,verifyQualificationModule]=await Promise.all(['dist/index.js',VERIFY_BUNDLE_REL].map((r)=>import(pathToFileURL(path.join(dir,r)).href)));
 return{distIndexModule,verifyQualificationModule};
}
,createSanitizedGitEnv=(extra={}
)=>({GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:NULL_GIT_CFG,GIT_ATTR_NOSYSTEM:'1',...Object.fromEntries(GIT_ENV_ALLOWLIST.filter((k)=>typeof process.env[k]==='string').map((k)=>[k,process.env[k]])),...Object.fromEntries(Object.entries(extra).filter(([,v])=>typeof v==='string'))}
);
function cleanupSnapshotDir(dir){const st=typeof dir==='string'&&dir?lstatOrNullSync(dir):null;if(!st)return;const rm=(p,s)=>{if(IS_WIN&&!s.isSymbolicLink())fs.chmodSync(p,0o600);fs.unlinkSync(p);
 };if(st.isSymbolicLink()||!st.isDirectory())return rm(dir,st);const walk=(d)=>{for(const n of fs.readdirSync(d)){const c=path.join(d,n),s=lstatOrNullSync(c);if(s){if(s.isSymbolicLink()||!s.isDirectory())rm(c,s);
 else{walk(c);fs.rmdirSync(c);}}}};walk(dir);fs.rmdirSync(dir);
}
function bootstrapSnapshotWorktreeSync(candRoot,candHarness,options={}){const rawH=candHarness?path.resolve(candHarness):fileURLToPath(import.meta.url),rawLst=fs.lstatSync(rawH);assertFileInode(rawLst,null);const execH=noSymlinkChain(nativeRealpath(rawH)),envRepo=process.env[ENV_ROOT],repoRoot=canonicalDir(candRoot?path.resolve(candRoot):envRepo?path.resolve(envRepo):path.resolve(path.dirname(execH),'..'));
 assert(execH===path.join(repoRoot,HARNESS_REL));const tmpRoot=outsideTmpRoot(repoRoot),rawSnap=fs.mkdtempSync(path.join(tmpRoot,'ms-qual-bootstrap-'));fs.chmodSync(rawSnap,0o700);const snapshotDir=canonicalDir(rawSnap);
 if(path.dirname(snapshotDir)!==tmpRoot){cleanupSnapshotDir(rawSnap);fail('Escaped.');}assertStrictlyOutsideWorktreeSync(repoRoot,snapshotDir);const ensureDir=(rel)=>{let cur=snapshotDir;for(const s of rel.split('/').filter(Boolean)){cur=path.join(cur,assertSingleBasename(s));if(!lstatOrNullSync(cur)){fs.mkdirSync(cur,{mode:0o700});fs.chmodSync(cur,0o700);}}return cur;},writeSnap=(d,b,bytes)=>{const fd=fs.openSync(path.join(d,assertSingleBasename(b)),O_CREAT_EXCL_NOFOLLOW,0o444);try{const st=fs.fstatSync(fd);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1);fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,0o444);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}},readChild=(recs,b)=>{const exp=path.join(recs.at(-1).absPath,assertSingleBasename(b)),{stat,bytes}=readPinnedFd(b);assertPinnedUnchanged(recs);assertFileInode(fs.lstatSync(exp),stat);assert(nativeRealpath(exp)===exp);return{bytes,stat};},copyTree=(base,relDir,pfx,onFile,skipNm=false)=>{const subs=[];withPinnedDirSync(base,relDir,undefined,(_f,_s,recs)=>{if(relDir)assertInsideDir(base,recs.at(-1).absPath);const dst=ensureDir(pfx);for(const n of fs.readdirSync('.').sort()){assertSingleBasename(n);if(skipNm&&!relDir&&n==='node_modules')continue;const rel=relDir?`${relDir}/${n}`:n,lst=fs.lstatSync(n);assert(!lst.isSymbolicLink(),`Symlink "${rel}".`);if(lst.isDirectory())subs.push(n);else{assert(lst.isFile());const{bytes,stat}=readChild(recs,n);writeSnap(dst,n,bytes);if(onFile)onFile(rel,stat,bytes);}}});for(const s of subs)copyTree(base,relDir?`${relDir}/${s}`:s,`${pfx}/${s}`,onFile);};try{verifyDotGitBindings(repoRoot);
 const seen=new Map();let sawJs=false,hBytes=null;for(const top of['scripts','dist'])copyTree(repoRoot,top,top,(rel,st,b)=>{seen.set(rel,st);if(rel===HARNESS_REL)hBytes=b;if(rel.startsWith('dist/')&&rel.endsWith('.js'))sawJs=true;});const hSt=seen.get(HARNESS_REL);assert(hSt&&Buffer.isBuffer(hBytes)&&hSt.dev===rawLst.dev&&hSt.ino===rawLst.ino&&seen.has(VERIFY_BUNDLE_REL)&&seen.has('dist/index.js')&&sawJs);const mSha=sha256Hex(hBytes);
 readPinnedFd(path.join(snapshotDir,HARNESS_REL),{expectedSha256:mSha});if(options.includeRuntimeClosure!==false){const pkgBytes=withPinnedDirSync(repoRoot,'',undefined,(_f,_s,recs)=>readChild(recs,'package.json').bytes);writeSnap(snapshotDir,'package.json',pkgBytes);for(const d of['schemas','skills'])copyTree(repoRoot,d,d);const nmRoot=canonicalDir(path.join(repoRoot,'node_modules')),pkgCache=new Map();assertInsideDir(repoRoot,nmRoot);
 const resolveDep=(impDir,dep,optOnly)=>{for(const s of dep?.startsWith('@')?(assert(dep.split('/').length===2&&dep.indexOf('/')>1),dep.split('/')):[dep])assertSingleBasename(s);const req=createRequire(path.join(impDir,'package.json'));let ent;try{ent=req.resolve(`${dep}/package.json`);}catch{try{ent=req.resolve(dep);}catch(e){if(optOnly)return null;throw e;}}for(let cur=fs.lstatSync(ent=noSymlinkChain(nativeRealpath(ent))).isDirectory()?ent:path.dirname(ent);cur!==nmRoot&&path.dirname(cur)!==cur;cur=path.dirname(cur)){assertInsideDir(nmRoot,cur);const p=path.join(cur,'package.json'),lst=lstatOrNullSync(p);if(lst&&!lst.isSymbolicLink()&&lst.isFile()&&JSON.parse(readPinnedFd(p,{expectedStat:lst}).bytes.toString('utf8'))?.name===dep)return cur;}fail(`Unresolved "${dep}".`);},walk=(impDir,pfx,deps={},opt={},scope=new Map(),vis=new Set())=>{const next=new Map(scope),kids=[];for(const[dep,optOnly]of[...Object.keys(deps).sort().map((n)=>[n,false]),...Object.keys(opt).sort().filter((n)=>!(n in deps)).map((n)=>[n,true])]){const depDir=resolveDep(impDir,dep,optOnly);if(!depDir)continue;let c=pkgCache.get(depDir);if(!c){const files=[];let raw=null;copyTree(depDir,'',`.pkgs/${dep.replace(/[@/]/g,'_')}-${sha256Hex(depDir).slice(0,12)}`,(r,_s,b)=>{files.push([r,b]);if(r==='package.json')raw=b;},true);const m=JSON.parse((raw??fail('No pkg.')).toString('utf8'));pkgCache.set(depDir,c={files,deps:m.dependencies,optPeers:{...m.optionalDependencies,...m.peerDependencies}});}const pair=`${impDir}->${depDir}`;if(scope.get(dep)===depDir||vis.has(pair))continue;const cp=pfx?`${pfx}/node_modules/${dep}`:`node_modules/${dep}`;ensureDir(cp);for(const[r,b]of c.files){const d=path.posix.dirname(r);writeSnap(ensureDir(d==='.'?cp:`${cp}/${d}`),path.posix.basename(r),b);}next.set(dep,depDir);kids.push([depDir,cp,c,pair]);}for(const[d,cp,c,p]of kids)walk(d,cp,c.deps,c.optPeers,next,new Set([...vis,p]));},m=JSON.parse(pkgBytes.toString('utf8'));walk(repoRoot,'',m.dependencies,m.optionalDependencies);}if(options.registerExitCleanup!==false)process.on('exit',()=>{try{cleanupSnapshotDir(snapshotDir);}catch{void 0;}});return{repoRoot,executingHarnessAbs:execH,snapshotDir,measuredHarnessSha256:mSha};}catch(e){try{cleanupSnapshotDir(snapshotDir);}catch{void 0;}throw e;}
}
async function loadWorktreeSnapshotModules(candRoot,candHarness,options={}){const s=bootstrapSnapshotWorktreeSync(candRoot,candHarness,options);try{return{...s,executingFromSnapshot:false,...(await importSnapshotModules(s.snapshotDir))};}catch(e){if(options.registerExitCleanup===false)cleanupSnapshotDir(s.snapshotDir);throw e;}}
async function loadActiveSnapshotModules(){const rawSnap=process.env[ENV_SNAP_DIR],rawRoot=process.env[ENV_ROOT],mSha=process.env[ENV_HASH];assert(!!(rawSnap&&rawRoot)&&isNonRepeatedHex64(mSha));const repoRoot=canonicalDir(rawRoot),snapshotDir=canonicalDir(rawSnap),execH=noSymlinkChain(nativeRealpath(fileURLToPath(import.meta.url)));verifyDotGitBindings(repoRoot);assertStrictlyOutsideWorktreeSync(repoRoot,snapshotDir);assert(path.dirname(snapshotDir)===outsideTmpRoot(repoRoot)&&execH===path.join(snapshotDir,HARNESS_REL));readPinnedFd(execH,{expectedSha256:mSha});return{repoRoot,executingHarnessAbs:execH,snapshotDir,measuredHarnessSha256:mSha,executingFromSnapshot:true,...(await importSnapshotModules(snapshotDir))};}
const isMainEntry=Boolean(process.argv[1])&&(()=>{const selfAbs=path.resolve(fileURLToPath(import.meta.url)),argAbs=path.resolve(process.argv[1]);if(argAbs===selfAbs)return true;try{return nativeRealpath(argAbs)===nativeRealpath(selfAbs);
 }catch{return false;}
}
)();
if(isMainEntry&&!process.argv.slice(2).includes('--incorporate-signature')&&process.env[ENV_SNAP]!=='1'){const{repoRoot,snapshotDir,measuredHarnessSha256}=bootstrapSnapshotWorktreeSync(undefined,undefined,{registerExitCleanup:false}
 );process.once('exit',()=>{try{cleanupSnapshotDir(snapshotDir);}catch{void 0;}});try{const res=origChildProcessMethods.get('spawnSync')(process.execPath,[path.join(snapshotDir,HARNESS_REL),...process.argv.slice(2)],{stdio:'inherit',shell:false,env:{...process.env,[ENV_SNAP]:'1',[ENV_HASH]:measuredHarnessSha256,[ENV_SNAP_DIR]:snapshotDir,[ENV_ROOT]:repoRoot,[ENV_PATH]:INITIAL_ENV_PATH,[ENV_PATHEXT]:INITIAL_ENV_PATHEXT}
 });if(res.error)throw res.error;cleanupSnapshotDir(snapshotDir);process.exit(res.status??1);}catch(err){cleanupSnapshotDir(snapshotDir);throw err;}
}
const{repoRoot:REPO_ROOT,executingHarnessAbs:EXECUTING_HARNESS_ABS,snapshotDir:SNAPSHOT_DIR,measuredHarnessSha256:HARNESS_SHA256,executingFromSnapshot:FROM_SNAPSHOT,distIndexModule,verifyQualificationModule}
=process.env[ENV_SNAP]==='1'?await loadActiveSnapshotModules():await loadWorktreeSnapshotModules(),{PACKAGE_VERSION,assertWriteCompatibility:assertWriteCompat,canonicalizeJsonRfc8785:jcs,computeChangeDigests,configureAdapterSupervisor:distCfgSup,faultInjector:distFaultInjector,listTransactionJournals:listJournals,loadCanonicalSpecsMap,normalizeMarkdownLf,parseAndValidateJson:parseValidJson,parseStrictJson,readVerifiedWriterRecord:readWriterRec,resolveSafeWorktreePath:safeWtPath,resolveWorkspace,runCli:distRunCli,sha256File,validateChangeDirectory:validateChangeDir,withOrderedLocks}
=distIndexModule,{DESKTOP_CLIENTS,EXPECTED_DIRECTED_HANDOFFS:DIRECTED_HANDOFFS,REQUIRED_CLIENTS:CLIENTS,TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM:TRUSTED_KEY_PEM,createSyntheticQualificationBundle:createSynthBundle,createTestOnlyQualificationBundleVerifier:createTestVerifier,createUnsignedQualificationSigningRequest:createSigningReq,incorporateExternalQualificationSignature:incorporateProdSig,isRecognizedLegacyUnsignedBundle:isLegacyUnsigned,readRegularNonSymlinkWorktreeFile:readPinnedFile,validateAndParseNpmTarballSync:parseTarball,verifyQualificationBundle:verifyBundle,verifyQualificationPayload:verifyPayload}
=verifyQualificationModule;
assert(TRUSTED_KEY_PEM.includes('MCowBQYDK2VwAyEApQPuHOpTC7ALl6DlODTJMHhCjEC4saBdul12xWkrKYA='),'Trusted operator key mismatch.');
const assertOutsideRepoAndTmpSync=(p,label)=>{assertStrictlyOutsideWorktreeSync(REPO_ROOT,p,label);assertOutsideDir(nativeRealpath(os.tmpdir()),p,label);
}
;
function resolveExecOnEnvSync(file,envMap,cwd,allowWinCwd=true){if(typeof file!=='string'||!file||file.includes('\0')||!isPlainObject(envMap))return null;const baseCwd=typeof cwd==='string'&&cwd?path.resolve(cwd):process.cwd(),hasSep=file.includes('/')||(IS_WIN&&(file.includes('\\')||/^[a-zA-Z]:/.test(file))),pathRaw=getEnvCaseInsensitive(envMap,'PATH'),pathextRaw=IS_WIN?(getEnvCaseInsensitive(envMap,'PATHEXT')??'.COM;.EXE;.BAT;.CMD'):'';
 if(pathRaw===null||pathextRaw===null)return null;const exts=IS_WIN?String(pathextRaw).split(';').map((e)=>e.trim()).filter((e)=>e.startsWith('.')):[],names=IS_WIN&&!exts.some((e)=>file.toLowerCase().endsWith(e.toLowerCase()))?[file,...exts.map((e)=>`${file}${e}`)]:[file],dirs=hasSep?[baseCwd]:IS_WIN?[...(allowWinCwd&&!getEnvCaseInsensitive(envMap,'NoDefaultCurrentDirectoryInExePath')?[baseCwd]:[]),...(typeof pathRaw==='string'?pathRaw.split(path.delimiter).map((s)=>s.replace(/^"+|"+$/g,'')).filter(Boolean):[])]:typeof pathRaw==='string'&&pathRaw?pathRaw.split(path.delimiter).map((s)=>s||baseCwd):[];
 for(const d of dirs)for(const n of names){const cand=path.resolve(d,n);try{if(!fs.statSync(cand).isFile())continue;if(!IS_WIN)fs.accessSync(cand,fs.constants.X_OK);}catch{continue;}try{const realPath=nativeRealpath(cand),st=fs.lstatSync(realPath);
 return st.isFile()&&!st.isSymbolicLink()?{resolvedPath:cand,realPath,dev:st.dev,ino:st.ino}:null;}catch{return null;}}return null;
}
const PINNED_TRUSTED_GIT_EXEC=(()=>{const found=resolveExecOnEnvSync(IS_WIN?'git.exe':'git',{PATH:INITIAL_ENV_PATH,PATHEXT:INITIAL_ENV_PATHEXT},REPO_ROOT,false);assert(!!found,'Unable to locate system git on initial PATH.');
 assertOutsideRepoAndTmpSync(found.realPath,'PINNED_TRUSTED_GIT_EXEC');return Object.freeze({realPath:found.realPath,dev:found.dev,ino:found.ino});
}
)();
export function resolveLaunchedExecutableIdentitySync(file,effectiveEnv,cwd){const r=resolveExecOnEnvSync(file,effectiveEnv,cwd);if(!r)return null;let ok=false;try{assertOutsideRepoAndTmpSync(nativeRealpath(path.dirname(r.resolvedPath)),'git');
 ok=true;}catch{ok=false;}return{...r,matchesPinnedGit:ok&&r.realPath===PINNED_TRUSTED_GIT_EXEC.realPath&&r.dev===PINNED_TRUSTED_GIT_EXEC.dev&&r.ino===PINNED_TRUSTED_GIT_EXEC.ino};
}
const DEFAULT_REQ_ID='R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f',DEFAULT_CRIT_ID='AC-934ac85b-9a76-4cc3-aa49-fbe08711a527',DEFAULT_TASK_ID='T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5',DANGLED_CRIT_ID='AC-99999999-9999-4999-8999-999999999999',sessionUuid=(c,pfx=c.repeat(8))=>`${pfx}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`,toJsonDoc=(val)=>`${JSON.stringify(val,null,2)}\n`,cleanupTmpDirs=(...dirs)=>{for(const dir of dirs)if(dir&&lstatOrNullSync(dir)){assertStrictlyOutsideWorktreeSync(REPO_ROOT,dir,'tempDir');
 cleanupSnapshotDir(dir);}
}
,mkTmpDir=(prefix,mode)=>{const dir=canonicalDir(fs.mkdtempSync(path.join(outsideTmpRoot(REPO_ROOT),prefix)),'tempDir');if(mode!==undefined)fs.chmodSync(dir,mode);assertStrictlyOutsideWorktreeSync(REPO_ROOT,dir);
 return dir;
}
;
let activeRunCli=distRunCli,activeCfgSup=distCfgSup,activeFaultInjector=distFaultInjector;
const SKILL_DIR_BY_FAMILY={copilot:'.github/skills',codex:'.agents/skills',claude:'.claude/skills'}
,CLIENT_SPECS={'copilot-cli':['copilot','Local CLI session','copilot',null],'codex-cli':['codex','Local CLI session','codex',null],'claude-code-cli':['claude','Local CLI session','claude',null],'copilot-app':['copilot','This computer / Current checkout',null,'GitHub Copilot.app'],'chatgpt-desktop':['codex','Codex Local & Work Folder Lookup',null,'ChatGPT.app'],'claude-desktop':['claude','Local Code (Worktree off) & Cowork Lookup',null,'Claude.app']}
,familyOf=(clientId)=>CLIENT_SPECS[clientId][0],EXTERNAL_RUNNER_BINS=new Set('npm pnpm npx yarn sh bash zsh cmd powershell pwsh'.split(' ')),ALLOWED_DIFF_FLAGS=new Set('--no-ext-diff --no-textconv --cached --name-only --binary --quiet HEAD'.split(' ')),OBS_GIT_PAIRS=[...'normal event perf'.split(' ').map((k)=>`trace2.${k}Target=false`),...'core.fsmonitor=false core.hooksPath= gc.auto=0 maintenance.auto=false core.untrackedCache=false core.splitIndex=false diff.ignoreSubmodules=all status.submodulesummary=0 submodule.recurse=false'.split(' '),`core.attributesFile=${NULL_GIT_CFG}`],OBS_GIT_CFG=new Map(OBS_GIT_PAIRS.map((kv)=>{const eq=kv.indexOf('='),k=kv.slice(0,eq),v=kv.slice(eq+1);
 return[k,k==='core.attributesFile'?(x)=>x==='/dev/null'||x==='NUL':(x)=>x===v];
}
)),ALLOWED_GIT_TUPLES=new Set([...' -uall| --untracked-files=all|'.split('|').map((s)=>`status --porcelain=v1 -z${s}`),'status -z --porcelain=v2 --untracked-files=all','status --porcelain',...'--verify HEAD|HEAD|--git-dir|--git-common-dir|--show-toplevel|--path-format=absolute --show-toplevel --git-dir'.split('|').map((s)=>`rev-parse ${s}`),'symbolic-ref --quiet --short HEAD','symbolic-ref -q HEAD','ls-files --stage -z','ls-files -z --stage','ls-tree -r -z HEAD'].map((s)=>s.replace(/ /g,'\0')));
function isValidDynamicGitCfg(cfgKey,cfgVal){if(cfgKey==='core.autocrlf')return'true false input'.split(' ').includes(cfgVal);const m=/^(filter|diff)\.(.+)\.(clean|smudge|process|required|textconv|command|cachetextconv)$/.exec(cfgKey);
 return Boolean(m&&!m[2].startsWith('-')&&!/[\0\r\n=]/.test(m[2])&&(m[1]==='filter'?'clean smudge process required':'textconv command cachetextconv').split(' ').includes(m[3])&&(m[3]==='required'||m[3]==='cachetextconv'?cfgVal==='false':cfgVal===''));
}
export function isAllowedReadOnlyGitBookkeepingArgs(rawArgs,{effectiveEnv}={}){if(!Array.isArray(rawArgs)||!rawArgs.length||!isPlainObject(effectiveEnv)||rawArgs.some((a)=>typeof a!=='string'||!a||a.includes('\0')))return false;const globalCfg=getEnvCaseInsensitive(effectiveEnv,'GIT_CONFIG_GLOBAL');
 if(!hasEnvVal(effectiveEnv,'GIT_OPTIONAL_LOCKS','0')||!hasEnvVal(effectiveEnv,'GIT_NO_LAZY_FETCH','1')||!hasEnvVal(effectiveEnv,'GIT_CONFIG_NOSYSTEM','1')||(globalCfg!=='/dev/null'&&globalCfg!=='NUL')||!hasEnvVal(effectiveEnv,'GIT_ATTR_NOSYSTEM','1'))return false;
 let hasObjDir=false;for(const[k,v]of Object.entries(effectiveEnv)){if(v===undefined)continue;if(/^(GIT_TRACE|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/i.test(k)||(/^GIT_/i.test(k)&&!/^GIT_(OPTIONAL_LOCKS|NO_LAZY_FETCH|CONFIG_NOSYSTEM|CONFIG_GLOBAL|ATTR_NOSYSTEM|OBJECT_DIRECTORY)$/i.test(k)))return false;
 if(/^GIT_OBJECT_DIRECTORY$/i.test(k))hasObjDir=true;}if(rawArgs.length===1&&rawArgs[0]==='--version')return!hasObjDir;if(rawArgs.length<2||rawArgs[0]!=='--no-optional-locks'||rawArgs[1]!=='--no-lazy-fetch')return false;
 let idx=2;const seen=new Map();while(idx<rawArgs.length&&rawArgs[idx]==='-c'){const kv=rawArgs[idx+1]??'',eq=kv.indexOf('='),k=eq>0?kv.slice(0,eq):'',v=kv.slice(eq+1),chk=k&&!seen.has(k)?OBS_GIT_CFG.get(k):null;
 if(!k||seen.has(k)||(chk?!chk(v):!isValidDynamicGitCfg(k,v)))return false;seen.set(k,v);idx+=2;}for(const k of OBS_GIT_CFG.keys())if(!seen.has(k))return false;if(rawArgs[idx]?.startsWith('--git-dir=')){if(!rawArgs[idx+1]?.startsWith('--work-tree='))return false;
 let tmpReal=null;try{tmpReal=nativeRealpath(os.tmpdir());}catch{return false;}const realGitDir=resolveCleanAbs(rawArgs[idx].slice(10),false),realWorkTree=resolveCleanAbs(rawArgs[idx+1].slice(12),true);if(!realGitDir||!realWorkTree||!isRelInsideDir(tmpReal,realGitDir)||!isRelOutsideDir(REPO_ROOT,realGitDir)||!isRelOutsideDir(realWorkTree,realGitDir))return false;
 if(hasObjDir){const realObjDir=resolveCleanAbs(getEnvCaseInsensitive(effectiveEnv,'GIT_OBJECT_DIRECTORY'),true);if(!realObjDir||!isRelOutsideDir(realGitDir,realObjDir))return false;}idx+=2;}else if(hasObjDir)return false;
 const args=rawArgs.slice(idx);if(!args.length||args[0].startsWith('-'))return false;if(ALLOWED_GIT_TUPLES.has(args.join('\0')))return true;const diffArgs=args.slice(1);return args[0]==='diff'&&diffArgs.length>=3&&diffArgs.length<=6&&'--cached --no-ext-diff --no-textconv'.split(' ').every((f)=>diffArgs.includes(f))&&diffArgs.every((t)=>ALLOWED_DIFF_FLAGS.has(t));
}
export function isAllowedReadOnlyGitLaunch(launch){return Boolean(isPlainObject(launch)&&!launch.shell&&launch.gitDirsOk!==false&&'execFile execFileSync ChildProcess.prototype.spawn'.split(' ').includes(launch.method)&&launch.effectiveFile&&sameStringArray(launch.effectiveArgs,launch.args)&&isAllowedReadOnlyGitBookkeepingArgs(launch.effectiveArgs,{effectiveEnv:launch.effectiveEnv})&&resolveLaunchedExecutableIdentitySync(launch.file,launch.effectiveEnv,launch.cwd)?.matchesPinnedGit&&resolveLaunchedExecutableIdentitySync(launch.effectiveFile,launch.effectiveEnv,launch.effectiveCwd||launch.cwd)?.matchesPinnedGit);}
export const readRegularFileNoFollowSync=(root,rel,pfx)=>readPinnedFile(root,rel,pfx).bytes;
const readSafeBytes=readRegularFileNoFollowSync,shaRel=(root,rel,pfx)=>readPinnedFile(root,rel,pfx).sha256,readRel=(root,rel,pfx)=>readSafeBytes(root,rel,pfx).toString('utf8'),readJsonRel=(root,rel,pfx)=>parseStrictJson(readRel(root,rel,pfx),rel),hasRel=(root,rel,pfx)=>fs.existsSync(safePath(root,rel,pfx)),runGitSync=(cwd,gitArgs,opts={}
)=>execFileSync(PINNED_TRUSTED_GIT_EXEC.realPath,['--no-optional-locks','--no-lazy-fetch',...gitArgs],{...opts,cwd,env:createSanitizedGitEnv({GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',...(opts.env||{}
 )})}
),tryExec=(cmd,args)=>{try{return execFileSync(cmd,args,{encoding:'utf8',env:createSanitizedGitEnv(),stdio:['ignore','pipe','ignore']}).trim();}catch{return null;}
}
,safePath=(root,rel,pfx)=>{const r=nativeRealpath(root);assert(!fs.lstatSync(r).isSymbolicLink());return safeWtPath(r,rel,pfx);
}
;
function stepPinnedDirChainSync(rootPath,relDir,allowedPrefix,{createMissing=false,allowMissing=false}
={}
,cb=null){const root=canonicalDir(rootPath),clean=!relDir||relDir==='.'?'':relDir,segs=clean?clean.split('/').filter((s)=>!!assertSingleBasename(s)):[],targetAbs=clean?(allowedPrefix!==undefined?safeWtPath(root,clean,allowedPrefix):path.join(root,...segs)):root,saved=process.cwd(),pinned=[];
 let done=false,cur=root;const restore=()=>{if(!done){restoreCwdSync(saved,root);done=true;}},enter=(t,abs)=>{const lst=fs.lstatSync(t),fd=fs.openSync(t,O_DIR_NOFOLLOW),fst=fs.fstatSync(fd);try{assertDirInode(lst,null);
 assertDirInode(fst,lst);}catch(e){fs.closeSync(fd);throw e;}pinned.push({absPath:abs,fd,stat:fst});process.chdir(t);assertDirInode(fs.lstatSync('.'),fst);};try{enter(root,root);for(const s of segs){const p=pinned.at(-1),st=lstatOrNullSync(s);
 assertDirInode(fs.lstatSync('.'),p.stat);let mk=false;if(st)assertDirInode(st,null);else if(createMissing){fs.mkdirSync(s,{recursive:false});mk=true;}else if(allowMissing)return undefined;else throw Object.assign(new Error(`ENOENT: "${s}"`),{code:'ENOENT'}
 );enter(s,cur=path.join(cur,s));if(createMissing){fsyncDirFdStrict(pinned.at(-1).fd);if(mk)fsyncDirFdStrict(p.fd);}}assertPinnedUnchanged(pinned);return cb?cb(pinned.at(-1).fd,pinned.at(-1).stat,pinned,restore):targetAbs;
 }finally{try{restore();}finally{for(let i=pinned.length-1;i>=0;i--)try{fs.closeSync(pinned[i].fd);}catch{void 0;}}}
}
function withPinnedParentFileSync(rootPath,relFile,pfx,opts,cb){const r=canonicalDir(rootPath),abs=safePath(r,relFile,pfx),pRel=path.posix.dirname(relFile),cp=pfx?pfx.replace(/\/+$/,''):'';return stepPinnedDirChainSync(r,pRel,cp&&pRel&&pRel!=='.'&&(pRel===cp||pRel.startsWith(`${cp}/`))?cp:undefined,opts,(fd,_s,pin)=>cb(fd,assertSingleBasename(path.posix.basename(relFile)),pin,abs));
}
function noSymlinkChain(absPath){const norm=path.resolve(absPath),{root}=path.parse(norm);let cur=root;for(const s of norm.slice(root.length).split(path.sep).filter(Boolean))assert(!fs.lstatSync(cur=path.join(cur,s)).isSymbolicLink(),`Symlink "${cur}".`);
 return norm;
}
function readVerifiedMetaLineSync(filePath,exp){const{stat,bytes}=readPinnedFd(filePath,{expectedStat:exp,expectedBytes:exp?.bytes}),raw=bytes.toString('utf8'),line=raw.replace(/\r?\n$/,'');assert(!raw.includes('\0')&&!!line.trim()&&!/[\r\n]/.test(line));
 return{stat,bytes,line};
}
function verifyDotGitBindings(root,expDot=null,expCommon=undefined,expAdmin=null,expCommonStat=null){const dotPath=path.join(root,'.git'),dotStat=fs.lstatSync(dotPath);assert(!dotStat.isSymbolicLink());
 assertSameInode(dotStat,expDot);if(dotStat.isDirectory()){assert((!expDot||expDot.kind==='dir')&&expCommon==null&&nativeRealpath(dotPath)===dotPath);const fd=fs.openSync(dotPath,O_DIR_NOFOLLOW);try{assertDirInode(fs.fstatSync(fd),dotStat);
 }finally{fs.closeSync(fd);}const adminStat=assertRegularDirStatSync(dotPath,expAdmin);assertSameInode(adminStat,expCommonStat);assertFileInode(fs.lstatSync(path.join(dotPath,'HEAD')),null);assert(!lstatOrNullSync(path.join(dotPath,'commondir')),'Standalone .git directory must not contain a commondir delegation marker');
 return{gitAdminDir:dotPath,gitCommonDir:dotPath,adminStat,commonStat:adminStat,dotGit:{kind:'dir',...pickDevIno(dotStat)},commonGit:null};}assert(dotStat.isFile()&&(!expDot||(expDot.kind==='file'&&Buffer.isBuffer(expDot.bytes)))&&expCommon!==null&&(expCommon===undefined||Buffer.isBuffer(expCommon.bytes)));
 const{bytes:dotBytes,line}=readVerifiedMetaLineSync(dotPath,expDot);assert(line.startsWith('gitdir:'));const{target:adminDir,st:adminStat}=resolveMetaTargetDirSync(root,line.slice(7).trim(),expAdmin);
 assertFileInode(fs.lstatSync(path.join(adminDir,'HEAD')),null);const{stat:cStat,bytes:cBytes,line:cLine}=readVerifiedMetaLineSync(path.join(adminDir,'commondir'),expCommon),{target:commonDir,st:commonStat}
 =resolveMetaTargetDirSync(adminDir,cLine.trim(),expCommonStat);assert(!expDot||(Buffer.isBuffer(expDot.backBytes)&&!!expDot.wtStat));const{stat:bStat,bytes:bBytes,line:bLine}=readVerifiedMetaLineSync(path.join(adminDir,'gitdir'),expDot?{...expDot.backStat,bytes:expDot.backBytes}
 :null),back=noSymlinkChain(path.resolve(adminDir,bLine));assert(path.basename(back)==='.git'&&nativeRealpath(path.dirname(back))===root);assertFileInode(fs.lstatSync(back),dotStat);const wtDir=canonicalDir(path.join(commonDir,'worktrees')),wtStat=assertRegularDirStatSync(wtDir,expDot?.wtStat??null);
 assert(canonicalDir(path.dirname(adminDir))===wtDir);return{gitAdminDir:adminDir,gitCommonDir:commonDir,adminStat,commonStat,dotGit:{kind:'file',...pickDevIno(dotStat),bytes:Buffer.from(dotBytes),backStat:pickDevIno(bStat),backBytes:Buffer.from(bBytes),wtStat:pickDevIno(wtStat)}
 ,commonGit:{...pickDevIno(cStat),bytes:Buffer.from(cBytes)}};
}
const readGitAdminTextSync=(d,f)=>(hasRel(d,f)?readRel(d,f):null);
export function readLockedWorkspaceIdentitySync(realRoot,ws){assertRegularDirStatSync(realRoot,null);assert(realRoot===nativeRealpath(ws.worktreeRoot)&&['dir','file'].includes(ws.dotGit?.kind)&&ws.adminStat&&ws.commonStat&&ws.msGitStat&&!!(ws.gitAdminDir&&ws.missionSpecGitDir));
 assertRegularDirStatSync(ws.missionSpecGitDir,ws.msGitStat);const{gitAdminDir,gitCommonDir}=verifyDotGitBindings(realRoot,ws.dotGit,ws.commonGit,ws.adminStat,ws.commonStat);assert(gitAdminDir===nativeRealpath(ws.gitAdminDir)&&gitCommonDir===nativeRealpath(ws.gitCommonDir??gitAdminDir)&&(ws.dotGit.kind!=='dir'||gitCommonDir===gitAdminDir));
 const headRaw=(readGitAdminTextSync(gitAdminDir,'HEAD')??fail('No HEAD.')).trim(),roots=gitCommonDir===gitAdminDir?[gitAdminDir]:[gitAdminDir,gitCommonDir];let checkout,headOid=null;if(headRaw.startsWith('ref:')){const ref=headRaw.slice(4).trim();
 assert(ref.startsWith('refs/heads/')&&!/(\.\.|\\|\/\/)/.test(ref));checkout={kind:'branch',ref};const loose=roots.map((d)=>readGitAdminTextSync(d,ref)).find((v)=>v!==null);headOid=loose?loose.trim().toLowerCase():roots.flatMap((d)=>(readGitAdminTextSync(d,'packed-refs')||'').split(/\r?\n/)).map((l)=>l.trim()).find((l)=>l&&!/^[#^]/.test(l)&&l.indexOf(' ')===40&&l.slice(41).trim()===ref)?.slice(0,40).toLowerCase()??null;
 }else if(/^[0-9a-f]{40}$/i.test(headRaw)){headOid=headRaw.toLowerCase();checkout={kind:'detached',oid:headOid};}else fail('Bad HEAD.');const parsedId=parseStrictJson(readGitAdminTextSync(ws.missionSpecGitDir,'worktree-id.json')??fail('No id.'),'worktree-id.json'),lockedId=String(parsedId.sourceWorktreeId??'').toLowerCase();
 assert(!!headOid&&HEX_40_RE.test(headOid)&&HEX_40_RE.test(String(ws.headOid))&&parsedId.schemaVersion===1&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(lockedId)&&typeof ws.sourceWorktreeId==='string'&&lockedId===ws.sourceWorktreeId.toLowerCase()&&jcs(checkout)===jcs(ws.sourceCheckout)&&headOid===ws.headOid);
 return{...ws,worktreeRoot:realRoot,gitAdminDir,gitCommonDir,sourceWorktreeId:lockedId,sourceCheckout:checkout,headOid};
}
const resolveGitRevParsePathSync=(cwd,flag)=>nativeRealpath(noSymlinkChain(path.resolve(cwd,runGitSync(cwd,['rev-parse',flag],{encoding:'utf8'}
).trim())));
function verifyGitAdminBindings(realRoot){const root=canonicalDir(realRoot),b=verifyDotGitBindings(root);assert(resolveGitRevParsePathSync(root,'--git-dir')===b.gitAdminDir&&resolveGitRevParsePathSync(root,'--git-common-dir')===b.gitCommonDir&&(b.dotGit.kind!=='dir'||b.gitCommonDir===b.gitAdminDir));
 return{canonicalWorktreeRoot:root,...b};
}
export async function resolveQualificationWorkspace(realRoot){const{canonicalWorktreeRoot:root,gitAdminDir,gitCommonDir,adminStat,commonStat,dotGit,commonGit}=verifyGitAdminBindings(realRoot),baseWs=await resolveWorkspace(root),msStat=assertRegularDirStatSync(baseWs.missionSpecGitDir,null);
 return readLockedWorkspaceIdentitySync(root,{...baseWs,worktreeRoot:root,gitAdminDir,gitCommonDir,dotGit,commonGit,adminStat:pickDevIno(adminStat),commonStat:pickDevIno(commonStat),msGitStat:pickDevIno(msStat),headOid:runGitSync(root,['rev-parse','--verify','HEAD'],{encoding:'utf8'}
 ).trim().toLowerCase()});
}
const writeRel=(root,rel,content,pfx)=>safeWriteBuffer(root,rel,Buffer.isBuffer(content)?content:Buffer.from(String(content),'utf8'),pfx,0o644);
function safeWriteBuffer(worktreeRoot,relPosixPath,buffer,allowedPrefix,mode=0o644){assert(Buffer.isBuffer(buffer));const chk=(n)=>{const s=lstatOrNullSync(n);if(s)assertFileInode(s,null);};return withPinnedParentFileSync(worktreeRoot,relPosixPath,allowedPrefix,{createMissing:true}
 ,(dirFd,base,pin,abs)=>{assert(path.dirname(abs)===pin.at(-1).absPath);const tmp=assertSingleBasename(`.tmp-${process.pid}-${crypto.randomUUID()}`);try{chk(base);const fd=fs.openSync(tmp,O_CREAT_EXCL_NOFOLLOW,mode);
 let st;try{st=fs.fstatSync(fd);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1);fs.writeFileSync(fd,buffer);fs.fchmodSync(fd,mode);fs.fsyncSync(fd);st=fs.fstatSync(fd);}finally{fs.closeSync(fd);
 }assertPinnedUnchanged(pin);assertFileInode(fs.lstatSync(tmp),st);chk(base);fs.renameSync(tmp,base);assertFileInode(fs.lstatSync(base),st);assertPinnedUnchanged(pin);fsyncDirFdStrict(dirFd);return sha256Hex(buffer);
 }catch(e){try{const s=lstatOrNullSync(tmp);if(s&&!s.isSymbolicLink()&&s.isFile())fs.unlinkSync(tmp);}catch{void 0;}throw e;}});
}
const unlinkRel=(root,rel,pfx)=>!!withPinnedParentFileSync(root,rel,pfx,{allowMissing:true}
,(fd,b)=>{const s=lstatOrNullSync(b);if(!s)return false;assertFileInode(s,null);fs.unlinkSync(b);fsyncDirFdStrict(fd);return true;
}
),detectClientBuilds=()=>Object.fromEntries(CLIENTS.map((id)=>{const[family,mode,bin,app]=CLIENT_SPECS[id],plist=app?`/Applications/${app}/Contents/Info.plist`:'';let b=bin?tryExec(bin,['--version'])?.split(/\r?\n/)[0]?.trim()||null:null;
 if(!bin&&app&&process.platform==='darwin'&&lstatOrNullSync(plist)?.isFile()){const v=tryExec('defaults',['read',plist,'CFBundleShortVersionString'])?.split(/\r?\n/)[0]?.trim();if(v)b=`${app} ${v}`;
 }return[id,{build:b??'unobserved',family,skillPath:SKILL_DIR_BY_FAMILY[family],mode,executionMode:EXEC_MODE,hostObservation:{installed:!!b,observedBuild:b}}];
}
));
function createTempGitRepo(prefix){assert(typeof prefix==='string'&&/^[a-zA-Z0-9._-]+$/.test(prefix)&&!prefix.includes('..')&&prefix!=='.',`Invalid temp repo prefix "${String(prefix)}".`);const tmpRoot=outsideTmpRoot(REPO_ROOT),rawDir=fs.mkdtempSync(path.join(tmpRoot,`${prefix}-`));
 try{const repo=canonicalDir(rawDir),gitDir=path.join(repo,'.git');assert(path.dirname(repo)===tmpRoot);assertStrictlyOutsideWorktreeSync(REPO_ROOT,repo);runGitSync(repo,['init','--template=','-b','main']);
 safeMkdir(gitDir,'missionspec-empty-hooks');for(const c of[['core.hooksPath','.git/missionspec-empty-hooks'],['commit.gpgsign','false'],['tag.gpgSign','false'],['user.email','q@missionspec.dev'],['user.name','Qualifier']])runGitSync(repo,['config',...c]);
 assert(['--show-toplevel','--git-dir','--git-common-dir'].map((f)=>resolveGitRevParsePathSync(repo,f)).join('|')===`${repo}|${gitDir}|${gitDir}`);runGitSync(repo,['commit','--allow-empty','-m','init']);
 return repo;}catch(e){cleanupTmpDirs(rawDir);throw e;}
}
const cliData=(res)=>res.envelope?.data,hasCliError=(res,exitCode,errCode)=>res.code===exitCode&&res.envelope?.ok===false&&(!errCode||res.envelope?.error?.code===errCode),proposalMd=(title,outcome='Verified.')=>`# Proposal: ${title}\n\n## Problem\nVerify ${title}.\n\n## First Developer Outcome\n${outcome}\n\n## Scope\nIn scope.\n`,defaultTasks=(title='Verify behavior',criteria=[DEFAULT_CRIT_ID])=>[{id:DEFAULT_TASK_ID,title,criteria,dependsOn:[]}
],readValidatedJsonSync=(root,schema,rel)=>parseValidJson(schema,readRel(root,rel),rel),writeGitJournalSync=(msGitDir,txId,record)=>writeRel(msGitDir,`journals/${txId}.json`,toJsonDoc(record)),gitJournalExistsSync=(msGitDir,txId)=>Boolean(withPinnedParentFileSync(msGitDir,`journals/${txId}.json`,undefined,{allowMissing:true}
,(_fd,b)=>{const st=lstatOrNullSync(b);return st?(assertFileInode(st,null),true):false;
}
)),requireTty=()=>assert(Boolean(process.stdin.isTTY&&process.stdout.isTTY&&process.stderr.isTTY));
async function invokeCli(cwd,args,options={}
){let out='',err='',code;const full=args.includes('--json')?args:[...args,'--json'],run=()=>activeRunCli(['node','missionspec',...full],{cwd,stdin:options.stdin,streams:{stdout:(c)=>{out+=c;},stderr:(c)=>{err+=c;
 }}});if(options.headless){const saved=[process.stdin,process.stdout,process.stderr].map((s)=>[s,Object.getOwnPropertyDescriptor(s,'isTTY')]);for(const[s]of saved)Object.defineProperty(s,'isTTY',{value:false,configurable:true,writable:true}
 );try{code=await run();}finally{for(const[s,d]of saved)if(d)Object.defineProperty(s,'isTTY',d);else delete s.isTTY;}}else code=await run();const parsed=out.trim()?JSON.parse(out):null;if(parsed&&Array.isArray(parsed.errors))parsed.error=parsed.errors[0]??null;
 assert(options.expectCode===undefined||code===options.expectCode,`missionspec ${args.join(' ')} exited ${code}: ${out||err}`);return{code,envelope:parsed,stderr:err};
}
async function withInterceptedFsWrites(fn,matchPath=()=>true){const cjsFs=cjsRequire('node:fs'),cjsFp=cjsFs.promises,fds=new Set(),savedFs=new Map(),savedFp=new Map();let writeAttempts=0;const hit=(c)=>(typeof c==='number'?fds.has(c):!!matchPath(c)),wrap=(mod,map,names,pred)=>{if(mod)for(const n of names)if(typeof mod[n]==='function'){const o=mod[n];
 map.set(n,o);mod[n]=function(...a){if(pred(a))writeAttempts+=1;return o.apply(this,a);};}},base='writeFile appendFile mkdir mkdtemp unlink rm rmdir truncate symlink link chmod chown utimes lutimes'.split(' '),dual='rename copyFile cp'.split(' ');
 wrap(cjsFs,savedFs,[...base,...base.map((n)=>`${n}Sync`),'ftruncateSync','ftruncate'],([a])=>hit(a));wrap(cjsFs,savedFs,[...dual,...dual.map((n)=>`${n}Sync`)],([a,b])=>hit(a)||hit(b));wrap(cjsFp,savedFp,base,([a])=>hit(a));
 wrap(cjsFp,savedFp,dual,([a,b])=>hit(a)||hit(b));for(const[m,s]of[[cjsFs,savedFs],[cjsFp,savedFp]])wrap(m,s,['open'],([t,fl])=>isWritableOpenFlag(fl)&&hit(t));for(const k of['openSync','closeSync'])savedFs.set(k,cjsFs[k]);
 cjsFs.openSync=function(t,fl,m){const w=isWritableOpenFlag(fl)&&hit(t);if(w)writeAttempts+=1;const fd=savedFs.get('openSync').call(this,t,fl,m);if(w&&typeof fd==='number')fds.add(fd);return fd;};
 cjsFs.closeSync=function(fd){fds.delete(fd);return savedFs.get('closeSync').call(this,fd);};syncBuiltinESMExports();try{return{result:await fn(),writeAttempts};}finally{for(const[n,o]of savedFs)cjsFs[n]=o;
 for(const[n,o]of savedFp)cjsFp[n]=o;syncBuiltinESMExports();}
}
const resolveCandAbs=(cand)=>{const raw=typeof cand==='string'?cand:Buffer.isBuffer(cand)?cand.toString('utf8'):cand instanceof URL&&cand.protocol==='file:'?fileURLToPath(cand):null;return raw?path.resolve(process.cwd(),raw):null;},auditTargetWrites=(dirAbs,baseName,fn)=>withInterceptedFsWrites(fn,(cand)=>{const res=resolveCandAbs(cand);if(!res)return false;const b=path.basename(res),t=path.join(dirAbs,baseName);return res===t||res.startsWith(t)||(path.dirname(res)===dirAbs&&(b.startsWith(baseName)||b.startsWith('.tmp-')));});
let verifiedAuditHookOnce=false;
async function approveInteractive(repoRoot,changeId,expectedRevision,extra=[]){assert(typeof changeId==='string'&&CHANGE_ID_RE.test(changeId)&&isValidHex64(expectedRevision));requireTty();const args=['approve',changeId,'--revision',expectedRevision,...extra.map(String)];
 if(!verifiedAuditHookOnce){const neg=mkTmpDir('ms-neg-');try{const sub=safeMkdir(neg,'sub'),saved=process.cwd();fs.writeFileSync(safeWtPath(sub,'.s'),'','utf8');try{process.chdir(sub);assert((await auditTargetWrites(sub,'.s',async()=>fs.closeSync(fs.openSync('.s','w')))).writeAttempts>0);
 }finally{restoreCwdSync(saved,REPO_ROOT);}verifiedAuditHookOnce=true;}finally{cleanupTmpDirs(neg);}}const cDir=changeRel(changeId),appRel=`${cDir}/approval.json`,snap=captureFsSnap(repoRoot,cDir),{result:hRes,writeAttempts}
 =await auditTargetWrites(safePath(canonicalDir(repoRoot),cDir),'approval.json',()=>invokeCli(repoRoot,args,{headless:true}));assert(hRes.code===2&&['NON_INTERACTIVE_CONFIRMATION_REQUIRED','APPROVAL_TTY_REQUIRED'].includes(hRes.envelope?.error?.code)&&writeAttempts===0&&countSnapDiffs(snap,captureFsSnap(repoRoot,cDir),{compareMtime:true}
 )===0);requireTty();const approveRes=await cliOk(repoRoot,args);assert(hasRel(repoRoot,appRel)&&readJsonRel(repoRoot,appRel).revision===expectedRevision);return{headlessApproveRejected:true,approveRes}
 ;
}
const assertValidTxIdSync=(txId)=>(assert(typeof txId==='string'&&UUID_V4_RE.test(txId)),txId),stagingRelDirForTx=(txId)=>`${POPULATE_STG_REL}/${assertValidTxIdSync(txId)}`,createJournalRecord=(ws,txId,operation,changeId,stagingRelDir,extra={}
)=>({schemaVersion:1,transactionFormatVersion:1,transactionId:txId,operation,changeId,phase:'prepared',sourceWorktreeId:ws.sourceWorktreeId,sourceCheckout:ws.sourceCheckout,headOid:ws.headOid,stagingRelDir,...extra}
),rmEmptySubdir=(root,parentRel,base,pfx)=>withPinnedParentFileSync(root,`${parentRel}/${assertSingleBasename(base)}`,pfx,{allowMissing:true}
,(fd,b)=>{const s=lstatOrNullSync(b);if(s){assertDirInode(s,null);if(!fs.readdirSync(b).length){fs.rmdirSync(b);fsyncDirFdStrict(fd);}}
}
);
export function cleanupStagingDirSync(realRoot,stagingRelDir){const m=/^\.missionspec\/\.runtime\/populate-staging\/([0-9a-f-]{36})$/i.exec(String(stagingRelDir??''));assert(!!m&&UUID_V4_RE.test(m[1]),`Invalid stagingRelDir "${String(stagingRelDir)}".`);
 const txId=assertSingleBasename(m[1]);if(!withPinnedDirSync(realRoot,POPULATE_STG_REL,RUNTIME_REL,()=>{const s=lstatOrNullSync(txId);return s?(assertDirInode(s,null),true):false;},true))return;withPinnedDirSync(realRoot,stagingRelDir,RUNTIME_REL,(fd)=>{for(const n of fs.readdirSync('.').sort()){assertSingleBasename(n);
 assertFileInode(fs.lstatSync(n),null);fs.unlinkSync(n);}fsyncDirFdStrict(fd);});rmEmptySubdir(realRoot,POPULATE_STG_REL,txId,RUNTIME_REL);
}
function flushJournalSync(realRoot,ws,rec){const stg=stagingRelDirForTx(rec?.transactionId);assert(rec.stagingRelDir===stg,'stagingRelDir mismatch.');safeMkdir(realRoot,stg);safeMkdir(ws.missionSpecGitDir,'journals');
 writeGitJournalSync(ws.missionSpecGitDir,rec.transactionId,rec);if(hasRel(realRoot,'.missionspec'))writeRel(realRoot,`${JOURNALS_REL}/${rec.transactionId}.json`,toJsonDoc(rec));
}
function retireJournalSync(realRoot,ws,txId,stgDir,faultStage=null){assert(stgDir===stagingRelDirForTx(txId));unlinkRel(realRoot,`${JOURNALS_REL}/${txId}.json`);if(faultStage==='after-mirror')fail('FAULT_RET_MIRROR');
 cleanupStagingDirSync(realRoot,stgDir);rmEmptySubdir(realRoot,RUNTIME_REL,'populate-staging');unlinkRel(ws.missionSpecGitDir,`journals/${txId}.json`);
}
function readChangeDigests(realRoot,changeId){assert(typeof changeId==='string'&&CHANGE_ID_RE.test(changeId));const cRel=changeRel(changeId),cAbs=safePath(realRoot,cRel);for(const n of['change.json','proposal.md','requirements.json','tasks.json',...(hasRel(realRoot,`${cRel}/design.md`)?['design.md']:[])])assertFileInode(fs.lstatSync(safePath(realRoot,`${cRel}/${n}`)),null);
 const digests=computeChangeDigests(cAbs);assert(digests.isCompleteAndValid&&isValidHex64(String(digests.revision??'').toLowerCase()));return{...digests,revision:digests.revision.toLowerCase(),changeAbs:cAbs}
 ;
}
const proposalRevOf=(manifest,md)=>{const norm=normalizeMarkdownLf(String(md));assert(norm.trim().length>0);return sha256Hex(jcs({schemaVersion:1,files:manifest.map((e)=>(e.path==='proposal.md'?{path:'proposal.md',state:'present',mode:'markdown-lf',sha256:sha256Hex(norm)}
 :e))}));
}
;
function validateStagedChange(realRoot,lockedWs,changeId,staged){const cRel=changeRel(changeId),tmp=mkTmpDir('ms-val-'),files=[['change.json',readRel(realRoot,`${cRel}/change.json`)],...(hasRel(realRoot,`${cRel}/design.md`)?[['design.md',readRel(realRoot,`${cRel}/design.md`)]]:[]),['proposal.md',staged.proposalContent],['requirements.json',staged.requirementsContent],['tasks.json',staged.tasksContent]];
 try{writeRepoFilesSync(tmp,files.map(([n,t])=>[`changes/${changeId}/${n}`,t]));return validateChangeDir(tmp,changeId,loadCanonicalSpecsMap(lockedWs.missionSpecRoot));}finally{cleanupTmpDirs(tmp);
 }
}
const matchesWriterOwner=(act,exp,id)=>(exp===null?act===null:isPlainObject(act)&&act.changeId===id&&act.editState==='active'&&(typeof exp==='string'&&exp?act.sessionId===exp:isPlainObject(exp)&&jcs(act)===jcs(exp))),changeRel=(id,sub='')=>(sub?`${CHANGES_REL}/${id}/${sub}`:`${CHANGES_REL}/${id}`),getChangeRelPaths=(id)=>{const[changeJson,design,approval,progress,checkpoint,proposal,req,tasks]='change.json design.md approval.json progress.json checkpoint.json proposal.md requirements.json tasks.json'.split(' ').map((f)=>changeRel(id,f));
 return{dir:changeRel(id),changeJson,design,approval,progress,checkpoint,proposal,req,tasks};
}
,draftBaseDigest=(r,p,incProp)=>sha256Hex(jcs({changeJson:shaRel(r,p.changeJson),design:hasRel(r,p.design)?shaRel(r,p.design):null,proposal:incProp?shaRel(r,p.proposal):null}
));
function stageJournalSync(realRoot,ws,txId,operation,targetId,filePairs,prefix,buildExtra=()=>({}
),onStaged=null,phase='prepared'){const stgDir=stagingRelDirForTx(txId),stgAbs=safeMkdir(realRoot,stgDir),staged=filePairs.map(([targetRel,content])=>{const base=assertSingleBasename(path.posix.basename(targetRel)),prior=hasRel(realRoot,targetRel,prefix)?readSafeBytes(realRoot,targetRel,prefix):null;
 const nextBuffer=Buffer.isBuffer(content)?content:Buffer.from(String(content),'utf8'),stagingRelPath=`${stgDir}/next-${base}`,backupRelPath=prior?`${stgDir}/backup-${base}`:null;safeWriteBuffer(realRoot,stagingRelPath,nextBuffer,stgDir);
 if(prior)safeWriteBuffer(realRoot,backupRelPath,prior,stgDir);return{entry:{path:targetRel,priorSha256:prior?sha256Hex(prior):null,nextSha256:sha256Hex(nextBuffer),stagingRelPath,backupRelPath},nextBuffer}
 ;});fsyncDirectoryStrict(stgAbs);if(onStaged){try{onStaged(stgDir,staged);}catch(e){cleanupStagingDirSync(realRoot,stgDir);throw e;}}const entries=staged.map((i)=>i.entry),record={...createJournalRecord(ws,txId,operation,targetId,stgDir,{...buildExtra(entries,staged),entries}
 ),phase};flushJournalSync(realRoot,ws,record);return{journal:{record,stagingRelDir:stgDir,markCommitting:()=>{record.phase='committing';flushJournalSync(realRoot,ws,record);},retire:(f=null)=>retireJournalSync(realRoot,ws,txId,stgDir,f)}
 ,stgDir,staged,entries};
}
function runJournaledWriteSync(realRoot,lockedWs,txId,operation,targetId,filePairs,prefix,{buildExtra,onStaged,onPrepared,onCommitting,onAfterFirstWrite,beforeRetire,faultStage=null}
={}
){const{journal,stgDir,staged}=stageJournalSync(realRoot,lockedWs,txId,operation,targetId,filePairs,prefix,buildExtra,onStaged);if(onPrepared)onPrepared(stgDir,staged);journal.markCommitting();if(onCommitting)onCommitting(stgDir,staged);
 let lastSha=null;for(let i=0;i<staged.length;i++){lastSha=safeWriteBuffer(realRoot,staged[i].entry.path,staged[i].nextBuffer,prefix);if(i===0&&onAfterFirstWrite)onAfterFirstWrite(stgDir,staged);}
 if(beforeRetire)beforeRetire(stgDir,staged,lastSha);journal.retire(faultStage);return lastSha;
}
function recoverJournalEntriesSync(realRoot,stgDir,journal,txId,expectedPaths,prefix,checkNext=null,checkPrior=null){const targets=journal.entries;assert(Array.isArray(targets)&&sameStringArray(targets.map((e)=>e?.path),expectedPaths));
 const readBuf=(rel,h)=>{assert(!!rel);safeMkdir(realRoot,stgDir);const b=readSafeBytes(realRoot,rel,stgDir);assert(sha256Hex(b)===h);return b;},states=targets.map((t)=>{const b=assertSingleBasename(path.posix.basename(t.path));
 assert(isPlainObject(t)&&isValidHex64(t.nextSha256)&&(t.priorSha256===null||isValidHex64(t.priorSha256))&&t.stagingRelPath===`${stgDir}/next-${b}`&&t.backupRelPath===(t.priorSha256===null?null:`${stgDir}/backup-${b}`));
 const abs=safePath(realRoot,t.path,prefix),cur=fs.existsSync(abs)?shaRel(realRoot,t.path,prefix):null;assert(cur===t.priorSha256||cur===t.nextSha256,`Target "${t.path}" has unrecognized SHA-256 in ${txId}`);
 return{t,abs,atP:cur===t.priorSha256,atN:cur===t.nextSha256};});if(journal.phase==='prepared'&&targets.length>1)for(const s of states)if(!s.atP&&s.atN&&s.t.priorSha256!==null)readBuf(s.t.backupRelPath,s.t.priorSha256);
 for(const{t,abs,atP,atN}of states){const chk=(h,fn)=>{const b=readSafeBytes(realRoot,t.path,prefix);assert(sha256Hex(b)===h);if(fn)fn(b);},put=(rel,h,fn)=>{const b=readBuf(rel,h);if(fn)fn(b);safeWriteBuffer(realRoot,t.path,b,prefix);
 assert(sha256File(abs)===h);};if(journal.phase==='prepared'){if(!atP&&atN){if(t.priorSha256===null)unlinkRel(realRoot,t.path,prefix);else put(t.backupRelPath,t.priorSha256,checkPrior);}else if(atP&&t.priorSha256!==null&&checkPrior)chk(t.priorSha256,checkPrior);
 }else if(!atN)put(t.stagingRelPath,t.nextSha256,checkNext);else chk(t.nextSha256,checkNext);}return targets;
}
const isQualJournalOp=(op)=>op===OP_WRITE_REQ||op===OP_APPLY_SIG,readGitJournalsSync=(msGitDir)=>withPinnedDirSync(msGitDir,'journals',undefined,()=>fs.readdirSync('.').sort().map((n)=>{assertSingleBasename(n);
 assert(n.endsWith('.json'));const txId=assertValidTxIdSync(n.slice(0,-5)),journal=parseStrictJson(readPinnedFd(n).bytes.toString('utf8'),n);assert(isPlainObject(journal));return{txId,journal};
}
),true)??[];
function findConflictingJournal(entries,currentTxId,targetId){for(const{txId,journal:o}of entries){const otherId=typeof o.transactionId==='string'&&o.transactionId?o.transactionId:txId;assert(txId!==currentTxId||o.transactionId===currentTxId);
 if(o.transactionId===currentTxId&&txId===currentTxId)continue;if(o.changeId===targetId||typeof o.changeId!=='string'||o.operation==='archive'||(targetId===QUAL_TARGET&&isQualJournalOp(o.operation)))return{otherId,other:o}
 ;}return null;
}
function assertNoJournalConflictsSync(lockedWs,changeId,currentTxId){assertValidTxIdSync(currentTxId);const entries=readGitJournalsSync(lockedWs.missionSpecGitDir);for(const{txId}of entries)assert(txId!==currentTxId);
 const hit=findConflictingJournal(entries,currentTxId,changeId);if(hit)fail(`Conflicting pending journal "${hit.otherId}".`);
}
const changeTransactionLocks=(id,txId,scoped=true)=>(assertValidTxIdSync(txId),[{kind:'archive'}
,scoped?{kind:'writer',id,targetId:id}
:{kind:'writer'}
,{kind:'change',id,targetId:id}
,{kind:'transaction',id,targetId:txId}
]);
async function withLockedChangeTransaction(repo,changeId,scopedWriter,fn){assert(typeof changeId==='string'&&CHANGE_ID_RE.test(changeId));const realRoot=nativeRealpath(repo),ws=await resolveQualificationWorkspace(realRoot),txId=assertValidTxIdSync(crypto.randomUUID());
 return await withOrderedLocks(ws.missionSpecGitDir,changeTransactionLocks(changeId,txId,scopedWriter),async()=>{const lockedWs=readLockedWorkspaceIdentitySync(realRoot,ws);assertWriteCompat(lockedWs);
 assertNoJournalConflictsSync(lockedWs,changeId,txId);return await fn({realRoot,lockedWs,txId});});
}
const throwIfJournalConflict=(entries,txId,targetId)=>{const hit=findConflictingJournal(entries,txId,targetId);if(hit)fail(`Conflicting pending journal "${hit.otherId}" blocks recovery of "${txId}"`);
}
;
function selectRecoveryCandidateSync(gitAdminDir,targetId,matchPred,multErr){const entries=readGitJournalsSync(gitAdminDir),ids=entries.filter(matchPred).map(({txId})=>txId);if(ids.length>1)fail(multErr);
 if(!ids.length)return{txId:null,entries,hasConflict:!!findConflictingJournal(entries,'',targetId)};throwIfJournalConflict(entries,ids[0],targetId);return{txId:ids[0],entries,hasConflict:false};
}
async function sweepOrphanRuntime(realRoot,ws,changeId,expectedOp){const orphans=new Set();for(const[relDir,ext]of[[JOURNALS_REL,'.json'],[POPULATE_STG_REL,'']])if(hasRel(realRoot,relDir))for(const n of fs.readdirSync(safePath(realRoot,relDir)).sort()){const c=ext?(n.endsWith(ext)?n.slice(0,-ext.length):''):n;
 if(UUID_V4_RE.test(c))orphans.add(c);}for(const tx of orphans)await withOrderedLocks(ws.missionSpecGitDir,changeTransactionLocks(changeId,tx,false),async()=>{const lockedWs=readLockedWorkspaceIdentitySync(realRoot,ws),mirrorRel=`${JOURNALS_REL}/${tx}.json`;
 if(gitJournalExistsSync(lockedWs.missionSpecGitDir,tx))return;if(hasRel(realRoot,mirrorRel)){const m=readJsonRel(realRoot,mirrorRel);if((m?.changeId!==undefined&&m.changeId!==changeId)||(m?.operation!==undefined&&expectedOp&&m.operation!==expectedOp))return;
 unlinkRel(realRoot,mirrorRel);}cleanupStagingDirSync(realRoot,stagingRelDirForTx(tx));rmEmptySubdir(realRoot,RUNTIME_REL,'populate-staging');});
}
async function runLockedJournalRecovery(realRoot,ws,targetId,scopedWriter,matchPred,multErr,onEmpty,recoverFn){const pre=selectRecoveryCandidateSync(ws.missionSpecGitDir,targetId,matchPred,multErr);
 if(!pre.txId){if(onEmpty)await onEmpty(pre.hasConflict);return false;}const txId=pre.txId,stgDir=stagingRelDirForTx(txId);await withOrderedLocks(ws.missionSpecGitDir,changeTransactionLocks(targetId,txId,scopedWriter),async()=>{const lockedWs=readLockedWorkspaceIdentitySync(realRoot,ws);
 assertWriteCompat(lockedWs);const cand=selectRecoveryCandidateSync(lockedWs.missionSpecGitDir,targetId,matchPred,multErr);if(!cand.txId)throwIfJournalConflict(cand.entries,txId,targetId);const j=gitJournalExistsSync(lockedWs.missionSpecGitDir,txId)?readJsonRel(lockedWs.missionSpecGitDir,`journals/${txId}.json`):(unlinkRel(realRoot,`${JOURNALS_REL}/${txId}.json`),null);
 if(!j)return;assert(j.stagingRelDir===stgDir&&j.schemaVersion===1&&j.transactionFormatVersion===1&&j.transactionId===txId&&j.changeId===targetId&&j.sourceWorktreeId===lockedWs.sourceWorktreeId&&isPlainObject(j.sourceCheckout)&&jcs(j.sourceCheckout)===jcs(lockedWs.sourceCheckout)&&typeof j.headOid==='string'&&HEX_40_RE.test(j.headOid)&&lockedWs.headOid===j.headOid&&(j.phase==='committing'||j.phase==='prepared'),'Journal stagingRelDir or precondition failed.');
 recoverFn({realRoot,lockedWs,txId,stgDir,journal:j});retireJournalSync(realRoot,lockedWs,txId,stgDir);});return true;
}
async function recoverChangeJournal(repoRoot,changeId,op,recoverFn){assert(typeof changeId==='string'&&CHANGE_ID_RE.test(changeId)&&!!op);const realRoot=nativeRealpath(repoRoot),ws=await resolveQualificationWorkspace(realRoot),ok=await runLockedJournalRecovery(realRoot,ws,changeId,!['populate-change','seed-damaged-fixture'].includes(op),({journal}
 )=>journal.changeId===changeId&&journal.operation===op,`Multiple conflicting ${op} journals`,async(c)=>{if(!c)await sweepOrphanRuntime(realRoot,ws,changeId,op);},(ctx)=>{assert(ctx.journal.operation===op);
 recoverFn(ctx);});if(ok)await sweepOrphanRuntime(realRoot,ws,changeId,op);return ok;
}
function assertDraftPre(r,ws,id,reqChange=true,zeroJ=false){if(zeroJ)assert(!readGitJournalsSync(ws.missionSpecGitDir).length);const p=getChangeRelPaths(id),w=readWriterRec(ws,false);assert(!hasRel(r,p.approval)&&!hasRel(r,p.progress)&&!hasRel(r,p.checkpoint)&&w.owner===null&&w.generation===0);
 if(reqChange||hasRel(r,p.changeJson)){const rec=readValidatedJsonSync(r,'change',p.changeJson);assert(rec.id===id&&(rec.status===undefined||rec.status==='draft'));}return p;
}
async function populateChange(repo,id,cfg){assert(isPlainObject(cfg)&&!('allowInvalidDraft'in cfg));await withLockedChangeTransaction(repo,id,false,async({realRoot:r,lockedWs:ws,txId})=>{const p=assertDraftPre(r,ws,id,true,true),hasP=cfg.proposalMd!==undefined,f=cfg.faultStage??null;
 assert(hasP||hasRel(r,p.proposal));const prop=hasP?String(cfg.proposalMd):readRel(r,p.proposal),stateDigest=draftBaseDigest(r,p,!hasP),req=toJsonDoc(cfg.requirements),tasks=typeof cfg.rawTasksJson==='string'?cfg.rawTasksJson:toJsonDoc(cfg.tasks);
 runJournaledWriteSync(r,ws,txId,'populate-change',id,[...(hasP?[[p.proposal,prop]]:[]),[p.req,req],[p.tasks,tasks]],p.dir,{buildExtra:(e)=>({stateDigest,targets:e.map((x)=>x.path)}),onStaged:()=>assert(validateStagedChange(r,ws,id,{proposalContent:prop,requirementsContent:req,tasksContent:tasks}
 ).valid),onCommitting:()=>{if(!hasP&&f==='after-proposal')fail('FAULT_POP_PROP');},onAfterFirstWrite:()=>{if(hasP&&f==='after-proposal')fail('FAULT_POP_PROP');},beforeRetire:(stg)=>{assert(validateChangeDir(ws.missionSpecRoot,id).valid);
 if(f==='before-cleanup'){cleanupStagingDirSync(r,stg);fail('FAULT_POP_CLEAN');}},faultStage:f,});});
}
const recoverPopulateChange=(repo,id)=>recoverChangeJournal(repo,id,'populate-change',({realRoot:r,lockedWs:ws,txId,stgDir,journal:j}
)=>{const p=assertDraftPre(r,ws,id,true),t=Array.isArray(j.targets)?j.targets:[];assert(isValidHex64(j.stateDigest)&&t.length>=2&&t.length<=3&&new Set(t).size===t.length&&t.includes(p.req)&&t.includes(p.tasks)&&t.every((x)=>[p.req,p.tasks,p.proposal].includes(x))&&draftBaseDigest(r,p,!t.includes(p.proposal))===j.stateDigest);
 recoverJournalEntriesSync(r,stgDir,j,txId,t,p.dir);if(j.phase!=='prepared')assert(validateChangeDir(ws.missionSpecRoot,id).valid);fsyncDirectoryStrict(safePath(r,p.dir));
}
);
function readAmendPre(r,ws,id,expRev,expOwner,expGen,priorText){const p=getChangeRelPaths(id);assert(hasRel(r,p.approval)&&hasRel(r,p.req)&&hasRel(r,p.tasks));const{manifest,revision,changeAbs}=readChangeDigests(r,id),writer=readWriterRec(ws,false),chgRec=readValidatedJsonSync(r,'change',p.changeJson),appRec=readValidatedJsonSync(r,'approval',p.approval);
 assert(chgRec.id===id&&appRec.changeId===id&&appRec.revision===expRev&&proposalRevOf(manifest,priorText)===expRev&&Number.isInteger(expGen)&&expGen>0&&writer.generation===expGen&&matchesWriterOwner(writer.owner,expOwner,id));
 let cpId=null;if(expOwner!==null)assert(!hasRel(r,p.checkpoint));else{const cp=readValidatedJsonSync(r,'checkpoint',p.checkpoint);assert(cp.changeId===id&&!!cp.checkpointId&&cp.revision===expRev&&cp.writerGeneration===expGen);
 cpId=cp.checkpointId;}return{...p,changeAbs,currentRev:revision,manifest,writer,stateDigest:sha256Hex(jcs({approvedRev:expRev,status:chgRec.status??null,owner:writer.owner,generation:writer.generation,cpId,nonProposal:manifest.filter((e)=>e.path!=='proposal.md')}
 ))};
}
async function amendProposal(repo,id,nextMd,opts){assert(isPlainObject(opts));const{expectedStartingRevision,expectedOwner,expectedGeneration,faultStage=null}=opts,rev=String(expectedStartingRevision??'').toLowerCase();
 assert(isValidHex64(rev)&&Number.isInteger(expectedGeneration)&&expectedGeneration>0&&(expectedOwner===null||typeof expectedOwner==='string'||isPlainObject(expectedOwner)));await withLockedChangeTransaction(repo,id,true,async({realRoot:r,lockedWs:ws,txId}
 )=>{const p=getChangeRelPaths(id),pBuf=readSafeBytes(r,p.proposal),pTxt=pBuf.toString('utf8'),nTxt=String(nextMd),b=readAmendPre(r,ws,id,rev,expectedOwner,expectedGeneration,pTxt);assert(b.currentRev===rev&&sha256Hex(nTxt)!==sha256Hex(pBuf)&&normalizeMarkdownLf(nTxt)!==normalizeMarkdownLf(pTxt)&&proposalRevOf(b.manifest,nTxt)!==rev);
 runJournaledWriteSync(r,ws,txId,'amend-proposal',id,[[b.proposal,nTxt]],b.dir,{buildExtra:()=>({approvedRev:rev,expectedOwner:b.writer.owner,expectedGeneration:b.writer.generation,priorProposal:pTxt,stateDigest:b.stateDigest}
 ),onPrepared:()=>{if(faultStage==='prepared'){writeRel(r,b.proposal,nTxt);fail('FAULT_AMEND_PREP');}},onCommitting:()=>{if(faultStage==='committing')fail('FAULT_AMEND_COMMIT');},beforeRetire:()=>fsyncDirectoryStrict(b.changeAbs),faultStage,}
 );});
}
const recoverProposalAmend=(repo,id)=>recoverChangeJournal(repo,id,'amend-proposal',({realRoot:r,lockedWs:ws,txId,stgDir,journal:j}
)=>{assert(typeof j.priorProposal==='string'&&Array.isArray(j.entries)&&j.entries.length===1);const b=readAmendPre(r,ws,id,j.approvedRev,j.expectedOwner,j.expectedGeneration,j.priorProposal),[t]=j.entries;
 assert(isValidHex64(j.stateDigest)&&b.stateDigest===j.stateDigest&&isValidHex64(t?.priorSha256)&&t.priorSha256!==t.nextSha256&&sha256Hex(j.priorProposal)===t.priorSha256);let expRev=null;recoverJournalEntriesSync(r,stgDir,j,txId,[b.proposal],b.dir,(bytes)=>{const txt=bytes.toString('utf8');
 assert(normalizeMarkdownLf(txt)!==normalizeMarkdownLf(j.priorProposal));expRev=proposalRevOf(b.manifest,txt);assert(expRev!==j.approvedRev);});const finalRev=readChangeDigests(r,id).revision;assert((j.phase==='prepared'?finalRev===j.approvedRev:finalRev===expRev&&finalRev!==j.approvedRev)&&validateChangeDir(ws.missionSpecRoot,id).valid);
 fsyncDirectoryStrict(b.changeAbs);
}
);
function damagedFixtureFiles(id,mode){const p=getChangeRelPaths(id),cj=toJsonDoc({schemaVersion:1,id,title:'Damaged',createdAt:'2026-01-01T00:00:00.000Z'}),s=buildSpecCfg({capability:'notes',title:'Damaged',statement:'Dangling.',tasks:defaultTasks('Broken',[DANGLED_CRIT_ID])}
 );return mode==='damaged-before'?[[p.changeJson,cj],[p.proposal,proposalMd('Damaged')],[p.req,toJsonDoc(s.requirements)],[p.tasks,toJsonDoc(s.tasks)]]:[['.missionspec/specs/notes.json',toJsonDoc({schemaVersion:1,capability:'corrupted-capability',requirements:[]}
 )],[p.changeJson,cj],[p.req,toJsonDoc({schemaVersion:1,edits:[]})],[p.tasks,toJsonDoc({schemaVersion:1,tasks:[{id:'T-bad',title:'B',criteria:[],dependsOn:[]}],checks:[]})]];
}
async function seedDamagedFixture(repo,id,mode,f=null){assert((mode==='damaged-before'||mode==='damaged-after')&&typeof id==='string'&&CHANGE_ID_RE.test(id));await withLockedChangeTransaction(repo,id,false,async({realRoot:r,lockedWs:ws,txId}
 )=>{assertDraftPre(r,ws,id,false,true);runJournaledWriteSync(r,ws,txId,'seed-damaged-fixture',id,damagedFixtureFiles(id,mode),'.missionspec',{buildExtra:(e)=>({mode,targets:e.map((x)=>x.path)}),onStaged:()=>{if(f==='before-journal')fail('FAULT_SEED_PRE');
 },onPrepared:(_s,stg)=>{if(f==='prepared'){safeWriteBuffer(r,stg[0].entry.path,stg[0].nextBuffer,'.missionspec');fail('FAULT_SEED_PREP');}},onAfterFirstWrite:()=>{if(f==='committing')fail('FAULT_SEED_COMMIT');
 },});});
}
const recoverDamagedSeed=(repo,id)=>recoverChangeJournal(repo,id,'seed-damaged-fixture',({realRoot:r,lockedWs:ws,txId,stgDir,journal:j}
)=>{assert(j.mode==='damaged-before'||j.mode==='damaged-after');const w=readWriterRec(ws,false),exp=damagedFixtureFiles(id,j.mode).map(([rel])=>rel);assert(w.owner===null&&w.generation===0&&sameStringArray(j.targets,exp));
 recoverJournalEntriesSync(r,stgDir,j,txId,exp,'.missionspec');if(j.phase==='prepared')for(const[pr,b]of[[CHANGES_REL,id],['.missionspec','specs']])rmEmptySubdir(r,pr,b);
}
);
export async function createDisposableDamagedFixtureRepo(prefix,opts){assert(isPlainObject(opts)&&typeof opts.changeId==='string'&&CHANGE_ID_RE.test(opts.changeId)&&(opts.mode==='damaged-before'||opts.mode==='damaged-after'));
 const r=createTempGitRepo(prefix);try{await initRepo(r,opts.family??ALL_FAMILIES);await seedDamagedFixture(r,opts.changeId,opts.mode,opts.faultStage??null);return r;}catch(e){try{cleanupTmpDirs(r);
 }catch{void 0;}throw e;}
}
function captureFsSnap(worktreeRoot,relStart=''){const root=nativeRealpath(worktreeRoot),map=new Map(),ent=(kind,st,size,sha256)=>({kind,mode:Number(st.mode&511n),size,mtimeNs:String(st.mtimeNs),ctimeNs:String(st.ctimeNs),sha256}
 ),walk=(rel)=>{const abs=rel===''?root:safeWtPath(root,rel);if(!fs.existsSync(abs))return;const dSt=fs.lstatSync(abs,{bigint:true});assert(!dSt.isSymbolicLink());map.set(rel||'.',ent('dir',dSt,0,`dir:${Number(dSt.mode&511n).toString(8)}`));
 for(const d of fs.readdirSync(abs,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const cRel=rel?`${rel}/${d.name}`:d.name,cAbs=safeWtPath(root,cRel),lst=fs.lstatSync(cAbs,{bigint:true}
 );if(lst.isSymbolicLink()){const t=fs.readlinkSync(cAbs,'utf8');map.set(cRel,ent('symlink',lst,Buffer.byteLength(t,'utf8'),`symlink:${sha256Hex(t)}`));}else if(lst.isDirectory())walk(cRel);else if(lst.isFile()){const{bytes}
 =readPinnedFd(cAbs);map.set(cRel,ent('file',lst,bytes.length,sha256Hex(bytes)));}else map.set(cRel,ent('special',lst,0,`special:${String(lst.mode)}`));}};walk(relStart);return map;
}
function countSnapDiffs(aIn,bIn,{compareMtime=true,compareMode=true,allowLockDirMtime=false}
={}
){const a=aIn instanceof Map?aIn:aIn.fsSnap,b=bIn instanceof Map?bIn:bIn.fsSnap;let m=0;for(const k of new Set([...a.keys(),...b.keys()])){const p=a.get(k),n=b.get(k);if(!p||!n||p.kind!==n.kind||(compareMode&&p.mode!==n.mode)||p.size!==n.size||p.sha256!==n.sha256||(compareMtime&&!(allowLockDirMtime&&p.kind==='dir'&&(k==='.git/missionspec/locks'||k.startsWith('.git/missionspec/locks/')))&&(p.mtimeNs!==n.mtimeNs||p.ctimeNs!==n.ctimeNs)))m+=1;
 }if(!(aIn instanceof Map)&&!(bIn instanceof Map))for(const f of['gitStatus','gitIndex','headSha'])if(aIn[f]!==bIn[f])m+=1;return m;
}
const captureManagedTreeSnapshot=(repo,skillDir)=>new Map([...captureFsSnap(repo)].filter(([p])=>p==='MISSIONSPEC.md'||p==='.missionspec'||p.startsWith('.missionspec/')||p===skillDir||p.startsWith(`${skillDir}/`))),VERIFY_QUAL_URL=pathToFileURL(path.join(SNAPSHOT_DIR,VERIFY_BUNDLE_REL)).href,buildAsyncCheckScript=(body)=>`(async()=>{const fs=await import("node:fs"),{readRegularNonSymlinkWorktreeFile:rf,sha256Hex:sha256}=await import(${JSON.stringify(VERIFY_QUAL_URL)}),r=fs.realpathSync.native(process.cwd()),readSafeWorktreeFile=(p,x)=>rf(r,p,x).bytes;${body}})().catch(()=>process.exit(1));`,buildLocalNodeCheck=(id,s)=>({id,runner:'local',argv:[process.execPath,...(Array.isArray(s)?s:['-e',s])],cwd:'.',timeoutSeconds:30}
),buildSpecCfg=({capability='installer',reqId=DEFAULT_REQ_ID,title,statement,critId=DEFAULT_CRIT_ID,critDescription='Criterion',evidenceMode='none',checkIds,tasks,checks=[],proposalMd:md}
)=>({...(md!==undefined?{proposalMd:md}:{}),requirements:{schemaVersion:1,edits:[{op:'add',capability,requirementId:reqId,requirement:{id:reqId,title,statement,criteria:[{id:critId,description:critDescription,evidenceMode,...(checkIds?{checkIds}
 :{})}]}}]},tasks:{schemaVersion:1,tasks,checks}
}
),isCliFailure=(r)=>r.code!==0&&r.envelope?.ok===false,cliOk=(cwd,args,o)=>invokeCli(cwd,args,{...o,expectCode:0}
),initRepo=(repo,family=ALL_FAMILIES)=>cliOk(repo,['init','--agents',family,'--yes']),newChange=(repo,id,title=id)=>cliOk(repo,['change','new',id,'--title',title]),buildClaimArgs=(id,sess,rev,extra=[])=>['resume',id,'--claim','--session',sess,'--revision',rev,...extra],invokeFencedCli=(repo,baseArgs,rev,sess,gen,o={}
)=>invokeCli(repo,[...baseArgs,'--revision',rev,'--session',sess,'--generation',String(gen)],o),fencedOk=(repo,baseArgs,rev,sess,gen,o)=>invokeFencedCli(repo,baseArgs,rev,sess,gen,{...o,expectCode:0}
),fencedTask=(repo,id,tid,act,rev,sess,gen,o)=>invokeFencedCli(repo,['task',id,tid,act],rev,sess,gen,o),writeRepoFilesSync=(repo,pairs,pfx)=>{for(const[rel,txt]of pairs)writeRel(repo,rel,txt,pfx);
}
;
async function challengeDesktop(repo,clientId,sessionId,sentinelRel){if(!DESKTOP_CLIENTS.includes(clientId))return{adapterArgs:[],instanceId:null,challengeResult:null};const challengeResult=await cliOk(repo,['adapter','challenge','--host',clientId,'--session',sessionId,...(sentinelRel?['--sentinel',sentinelRel]:[])]),instanceId=cliData(challengeResult).adapterInstanceId;
 return{adapterArgs:['--host',clientId,'--adapter-instance',instanceId],instanceId,challengeResult};
}
const commitRepoSync=(repo,msg,spec='.')=>{runGitSync(repo,['add',spec]);runGitSync(repo,['commit','-m',msg]);
}
,getStatusRevision=async(repo,id)=>cliData(await cliOk(repo,['status',id])).revision;
async function claimChangeSession(repo,id,rev,sess,clientId=null,handoffRef=null){const{adapterArgs,instanceId}=clientId?await challengeDesktop(repo,clientId,sess):{adapterArgs:[],instanceId:null}
 ,claimRes=await cliOk(repo,buildClaimArgs(id,sess,rev,[...(handoffRef?['--handoff-ref',handoffRef]:[]),...adapterArgs])),generation=cliData(claimRes).generation;return{claimRes,generation,gen:String(generation),instanceId}
 ;
}
async function pauseChangeSession(repo,id,rev,sess,gen,nextAction,shutdownReceiptId=crypto.randomUUID()){const pauseRes=await fencedOk(repo,['pause',id],rev,sess,gen,{stdin:JSON.stringify({schemaVersion:1,shutdownReceiptId,nextAction}
 )});return{pauseRes,handoffRef:cliData(pauseRes).handoffRef,checkpointId:cliData(pauseRes).checkpointId,shutdownReceiptId};
}
async function bootstrapApproved(repo,family,id,title,spec){await initRepo(repo,family);await newChange(repo,id,title);await populateChange(repo,id,spec);const revision=await getStatusRevision(repo,id),{headlessApproveRejected}
 =await approveInteractive(repo,id,revision);return{revision,headlessApproveRejected};
}
const startAndFinishTask=async(repo,id,tid,rev,sess,gen)=>{for(const a of['start','done'])await fencedTask(repo,id,tid,a,rev,sess,gen,{expectCode:0});
}
,completeTaskAndCommit=async(repo,id,tid,rev,sess,gen,msg)=>{await startAndFinishTask(repo,id,tid,rev,sess,gen);commitRepoSync(repo,msg);
}
,stageAndEditUnstaged=(repo,rel,sTxt,wTxt)=>{writeRel(repo,rel,sTxt);runGitSync(repo,['add',rel]);writeRel(repo,rel,wTxt);
}
,matchesTwoLayers=(repo,rel,sTxt,wTxt)=>runGitSync(repo,['show',`:${rel}`],{encoding:'utf8'}
)===sTxt&&readRel(repo,rel)===wTxt;
export async function runE2e1(clientId){const family=familyOf(clientId),skillDir=SKILL_DIR_BY_FAMILY[family],repo=createTempGitRepo(`ms-e2e1-${clientId}-`),chg='repeat-init';try{await initRepo(repo,family);
 commitRepoSync(repo,'init');const snap1=captureManagedTreeSnapshot(repo,skillDir),init2=await initRepo(repo,family),cleanRepeatInitByteChanges=countSnapDiffs(snap1,captureManagedTreeSnapshot(repo,skillDir),{compareMtime:false}
 );assert(!cliData(init2).created.length&&!cliData(init2).updated.length&&cleanRepeatInitByteChanges===0);const skillRel=`${skillDir}/missionspec/SKILL.md`,orig=readRel(repo,skillRel),edited=`${orig}\n<!-- ${clientId} -->\n`;
 writeRel(repo,skillRel,edited);const initEd=await invokeCli(repo,['init','--agents',family,'--yes']),a14PreservedEditedSkill=hasCliError(initEd,4,'FILE_CONFLICT')&&cliData(initEd)?.conflicted?.includes(skillRel)&&readRel(repo,skillRel)===edited;
 assert(a14PreservedEditedSkill);writeRel(repo,skillRel,orig);await newChange(repo,chg,'Repeat init');const t1='T-10a1e8b2-7d14-4f21-8b55-9e01a2b3c4d5',script=buildAsyncCheckScript('const c=JSON.parse(readSafeWorktreeFile(".missionspec/config.json")),m=JSON.parse(readSafeWorktreeFile(".missionspec/managed-skills.json"));if(c.schemaVersion!==1||m.schemaVersion!==1||!(m.files?.length>=8)||m.files.some((e)=>!e||sha256(readSafeWorktreeFile(e.path))!==e.sha256))process.exit(1);');
 await populateChange(repo,chg,buildSpecCfg({title:'Init',statement:'Skills.',evidenceMode:'runnable',checkIds:[chg],tasks:[{id:t1,title:'T1',criteria:[],dependsOn:[],infrastructureReason:'F'},{id:DEFAULT_TASK_ID,title:'T2',criteria:[DEFAULT_CRIT_ID],dependsOn:[t1]}
 ],checks:[buildLocalNodeCheck(chg,script)]}));const revision=await getStatusRevision(repo,chg),{headlessApproveRejected}=await approveInteractive(repo,chg,revision),s1=sessionUuid('1'),s2=sessionUuid('2'),{gen:g1}
 =await claimChangeSession(repo,chg,revision,s1,clientId);await startAndFinishTask(repo,chg,t1,revision,s1,g1);await fencedTask(repo,chg,DEFAULT_TASK_ID,'start',revision,s1,g1,{expectCode:0});stageAndEditUnstaged(repo,'note.txt','staged\n','staged\nunstaged\n');
 const{handoffRef}=await pauseChangeSession(repo,chg,revision,s1,g1,'Next'),{gen:g2}=await claimChangeSession(repo,chg,revision,s2,clientId,handoffRef);assert(matchesTwoLayers(repo,'note.txt','staged\n','staged\nunstaged\n'));
 await completeTaskAndCommit(repo,chg,DEFAULT_TASK_ID,revision,s2,g2,'done');const checkRes=await fencedOk(repo,['check','run',chg,chg],revision,s2,g2);assert(cliData(checkRes)?.state==='passed');
 const archRes=await fencedOk(repo,['archive',chg],revision,s2,g2);assert(hasRel(repo,'.missionspec/specs/installer.json'));return{outcome:'passed',executionMode:EXEC_MODE,headlessApproveRejected,revision,attemptId:cliData(checkRes).attemptId,archived:archRes.code===0,cleanRepeatInitByteChanges,a14PreservedEditedSkill}
 ;}finally{cleanupTmpDirs(repo);}
}
const isVerifiedNodePath=(c,r)=>typeof c==='string'&&!!c&&fs.existsSync(c)&&nativeRealpath(c)===r,isDirectNodeLaunch=(l,r,base,args)=>!!(l&&l.method==='execFile'&&l.protoSpawnObserved&&l.shellExplicitlyFalse&&!l.shell&&isVerifiedNodePath(l.file,r)&&path.basename(l.file)===base&&sameStringArray(l.args,args)&&isVerifiedNodePath(l.effectiveFile,r)&&normExecBase(l.effectiveFile)==='node'&&sameStringArray(l.effectiveArgs,args));
export async function withObservedChildProcessLaunches(fn){const prev=activeLaunchAuditContext,ctx={launches:[],activeWrapperEntry:null};activeLaunchAuditContext=ctx;try{return{result:await fn(),launches:ctx.launches}
 ;}finally{activeLaunchAuditContext=prev;}
}
const parseExecReceipt=(out)=>{const p='__MS_RECEIPT__:',h=String(out??'').split(/\r?\n/).filter((l)=>l.startsWith(p));return h.length===1?parseStrictJson(h[0].slice(p.length),p):null;
}
,bumpMtime2s=(abs)=>{const b=new Date(Math.max(Date.now(),fs.statSync(abs).mtimeMs)+2000);fs.utimesSync(abs,b,b);
}
,normExecBase=(f)=>path.basename(String(f??'')).replace(/\.exe$/i,'').toLowerCase(),splitLaunches=(list)=>{const isGit=(l)=>normExecBase(l.file)==='git'||normExecBase(l.effectiveFile)==='git';return{git:list.filter(isGit),nonGit:list.filter((l)=>!isGit(l))}
 ;
}
,GIT_UNCACHED_DIFF=['diff','--no-ext-diff','--no-textconv','--name-only','HEAD'],GIT_CACHED_DIFF=['diff','--cached',...GIT_UNCACHED_DIFF.slice(1)],GIT_STATUS_Z=['status','--porcelain=v1','-z','-uall'];
let verifiedLaunchAuditControlsOnce=false;
async function verifyLaunchControls(repo,approvedArgs){const shimDir=mkTmpDir('ms-shim-');try{const statusShort=['status','--porcelain'],noLocks='--no-optional-locks',noLazy='--no-lazy-fetch',validEnv=createSanitizedGitEnv({PATH:INITIAL_ENV_PATH,...(IS_WIN?{PATHEXT:INITIAL_ENV_PATHEXT}
 :{}),GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}),cfgOf=(p)=>p.flatMap((kv)=>['-c',kv]),cfgArgs=cfgOf(OBS_GIT_PAIRS),withCfg=(sub,p=OBS_GIT_PAIRS)=>[noLocks,noLazy,...cfgOf(p),...sub],statusCmd=withCfg(GIT_STATUS_Z),allowsGit=(a,env=validEnv)=>isAllowedReadOnlyGitBookkeepingArgs(a,env?{effectiveEnv:env}
 :undefined);for(const okSub of[GIT_STATUS_Z,['status','--porcelain=v1','-z','--untracked-files=all'],statusShort,GIT_CACHED_DIFF,['rev-parse','--verify','HEAD'],['symbolic-ref','-q','HEAD'],['symbolic-ref','--quiet','--short','HEAD']])assert(allowsGit(withCfg(okSub)));
 const dynPairs=['core.autocrlf=input',...'clean smudge process'.split(' ').map((k)=>`filter.rec.${k}=`),'filter.rec.required=false','diff.drv.textconv=','diff.drv.command=','diff.drv.cachetextconv=false'],tmpReal=outsideTmpRoot(REPO_ROOT),obsGitDir=path.join(tmpReal,`ms-git-obs-u-${process.pid}`),repoObjs=path.join(repo,'.git','objects'),isoEnv={...validEnv,GIT_OBJECT_DIRECTORY:repoObjs}
 ,withIso=(g,wt=repo)=>[noLocks,noLazy,...cfgArgs,...(g!==null?[`--git-dir=${g}`]:[]),...(wt!==null?[`--work-tree=${wt}`]:[]),...GIT_STATUS_Z];assert(allowsGit(['--version'])&&!allowsGit(['--version','--build-options'])&&!allowsGit(['--version'],isoEnv)&&allowsGit(withCfg(GIT_STATUS_Z,[...OBS_GIT_PAIRS,...dynPairs]))&&allowsGit(withIso(obsGitDir),isoEnv)&&!allowsGit(statusCmd,null));
 const symGitDir=path.join(shimDir,'sym-git'),gitFile=path.join(shimDir,'gitfile');fs.symlinkSync(path.join(repo,'.git'),symGitDir,IS_WIN?'junction':'dir');fs.writeFileSync(gitFile,'gitdir: /tmp\n','utf8');for(const badIso of[path.join(REPO_ROOT,'.git'),path.join(repo,'.git'),tmpReal,path.dirname(tmpReal),symGitDir,gitFile].map((g)=>withIso(g)).concat([withIso(obsGitDir,null),withIso(null,repo),withIso(obsGitDir,gitFile),withIso(obsGitDir,path.join(gitFile,'sub'))]))assert(!allowsGit(badIso,isoEnv));
 fs.unlinkSync(symGitDir);fs.unlinkSync(gitFile);for(let i=0;i<OBS_GIT_PAIRS.length;i++)assert(!allowsGit(withCfg(GIT_STATUS_Z,OBS_GIT_PAIRS.filter((_,j)=>j!==i))));for(const k of'GIT_OPTIONAL_LOCKS GIT_NO_LAZY_FETCH GIT_CONFIG_NOSYSTEM GIT_CONFIG_GLOBAL GIT_ATTR_NOSYSTEM'.split(' ')){const e={...validEnv}
 ;delete e[k];assert(!allowsGit(statusCmd,e));}for(const[k,v]of[['GIT_NO_LAZY_FETCH','0'],['GIT_OBJECT_DIRECTORY',repoObjs],...'GIT_TRACE GIT_TRACE2_EVENT GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE'.split(' ').map((n)=>[n,'1'])])assert(!allowsGit(statusCmd,{...validEnv,[k]:v}
 ));for(const bad of[[noLocks,...cfgArgs,...GIT_STATUS_Z],[noLazy,...cfgArgs,...GIT_STATUS_Z],[...cfgArgs,...GIT_STATUS_Z],withCfg(GIT_STATUS_Z,[...OBS_GIT_PAIRS,OBS_GIT_PAIRS[0]]),...'alias.status=!sh core.hooksPath=/tmp/evil filter.rec.clean=cat diff.drv.command=cat core.autocrlf=bogus diff.ignoreSubmodules=none status.submodulesummary=1 submodule.recurse=true'.split(' ').map((kv)=>withCfg(statusShort,[...OBS_GIT_PAIRS,kv])),withCfg(GIT_UNCACHED_DIFF),...['diff --no-index /etc/hosts README.md','hash-object -w README.md','symbolic-ref HEAD refs/heads/other','diff --output=/tmp/evil'].map((s)=>withCfg(s.split(' ')))])assert(!allowsGit(bad));
 const fakeGit=path.join(shimDir,IS_WIN?'git.cmd':'git');fs.writeFileSync(fakeGit,IS_WIN?'@exit /b 0\r\n':'#!/bin/sh\nexit 0\n','utf8');if(!IS_WIN)fs.chmodSync(fakeGit,0o755);const shimmedEnv={...validEnv,PATH:`${shimDir}${path.delimiter}${validEnv.PATH}`}
 ;assert(allowsGit(statusCmd,shimmedEnv)&&resolveLaunchedExecutableIdentitySync('git',validEnv,repo)?.matchesPinnedGit===true&&resolveLaunchedExecutableIdentitySync('git',shimmedEnv,repo)?.matchesPinnedGit===false&&resolveLaunchedExecutableIdentitySync('/nonexistent-ms-git/git',validEnv,repo)===null);
 const{launches:shimL}=await withObservedChildProcessLaunches(async()=>{for(const env of[validEnv,shimmedEnv])cjsChildProcess.execFileSync('git',statusCmd,{cwd:repo,env,shell:false});});assert(shimL.length===2&&isAllowedReadOnlyGitLaunch(shimL[0])&&!isAllowedReadOnlyGitLaunch(shimL[1])&&!isAllowedReadOnlyGitLaunch({...shimL[0],effectiveFile:process.execPath})&&!isAllowedReadOnlyGitLaunch({...shimL[0],gitDirsOk:false}));const{launches:pas}=await withObservedChildProcessLaunches(async()=>{const env={...validEnv,GIT_OPTIONAL_LOCKS:'1'};for(const a of[statusShort,GIT_UNCACHED_DIFF,GIT_CACHED_DIFF])cjsChildProcess.spawnSync(PINNED_TRUSTED_GIT_EXEC.realPath,a,{cwd:repo,env,shell:false}
 );for(const o of[{cwd:repo,env:{CUSTOM_ENV_ONLY:'1'},shell:false},{cwd:repo,shell:false}])cjsChildProcess.spawnSync(process.execPath,['-e','0'],o);});assert(pas.length===5&&pas.slice(0,3).every((l)=>l.effectiveEnv?.GIT_OPTIONAL_LOCKS==='1'&&!allowsGit(l.effectiveArgs,l.effectiveEnv))&&pas[3].effectiveEnv?.CUSTOM_ENV_ONLY==='1'&&pas[3].effectiveEnv?.PATH===undefined&&typeof pas[4].effectiveEnv?.PATH==='string');
 const execNode=(a,cwd)=>new Promise((res,rej)=>cjsChildProcess.execFile(process.execPath,a,{...(cwd?{cwd}:{}),shell:false},(e)=>(e?rej(e):res()))),unwrapped=origChildProcessMethods.get('spawn'),preSync=(await import('node:child_process')).spawnSync,obsNonGit=async(fn)=>splitLaunches((await withObservedChildProcessLaunches(fn)).launches).nonGit,bypass=await obsNonGit(async()=>{await execNode(['-e','0']);
 await new Promise((res,rej)=>{const c=unwrapped(process.execPath,['-e','0'],{stdio:'ignore'});c.once('error',rej);c.once('exit',()=>res());});});assert(bypass.length===2&&bypass.some((l)=>l.method==='ChildProcess.prototype.spawn'&&l.protoSpawnObserved&&!l.shellExplicitlyFalse)&&(await obsNonGit(async()=>{await execNode(approvedArgs,repo);
 preSync(process.execPath,['-e','0'],{shell:false});})).length===2);}finally{cleanupTmpDirs(shimDir);}
}
export async function runE2e2(clientId){const family=familyOf(clientId),repo=createTempGitRepo(`ms-e2e2-${clientId}-`),chg='notes-sort';try{writeRepoFilesSync(repo,[['src/notes.js','export const listNotes=(n)=>[...n];\n'],['src/list-notes.js','export{listNotes}from"./notes.js";\n'],['src/count-notes.js','export const countNotes=(n)=>n.length;\n']]);
 const countNotesBaselineHash=shaRel(repo,'src/count-notes.js');commitRepoSync(repo,'seed');await initRepo(repo,family);assert(!cliData(await cliOk(repo,['spec','list'])).capabilities.length);await newChange(repo,chg,'Sort listNotes');
 const reqId=`R-${sessionUuid('1')}`,critId=`AC-${sessionUuid('6')}`,taskId=`T-${sessionUuid('b')}`,args=['-e',buildAsyncCheckScript('const{listNotes}=await import("data:text/javascript;base64,"+readSafeWorktreeFile("src/notes.js","src").toString("base64")),sorted=listNotes(["z","a","m"]);console.log("__MS_RECEIPT__:"+JSON.stringify({ppid:process.ppid,execPath:process.execPath,execArgv:process.execArgv,argv:process.argv,shellWrapper:!!process.env.SHELL_WRAPPER,sorted}));if(sorted.join(",")!=="a,m,z")process.exit(1);')];
 await populateChange(repo,chg,buildSpecCfg({capability:'notes',reqId,title:'Sort',statement:'Sort.',critId,evidenceMode:'runnable',checkIds:['notes-test'],tasks:[{id:taskId,title:'Sort',criteria:[critId],dependsOn:[]}
 ],checks:[buildLocalNodeCheck('notes-test',args)]}));const revision=await getStatusRevision(repo,chg),{headlessApproveRejected}=await approveInteractive(repo,chg,revision),s=sessionUuid('3'),{gen}
 =await claimChangeSession(repo,chg,revision,s,clientId),{result:preRes,launches:preL}=await withObservedChildProcessLaunches(()=>invokeFencedCli(repo,['check','run',chg,'notes-test'],revision,s,gen));
 assert(preRes.code===5&&cliData(preRes)?.state==='failed');writeRel(repo,'src/notes.js','export const listNotes=(n)=>[...n].sort();\n');await completeTaskAndCommit(repo,chg,taskId,revision,s,gen,'sort');
 const{result:passRes,launches:passL}=await withObservedChildProcessLaunches(()=>fencedOk(repo,['check','run',chg,'notes-test'],revision,s,gen));assert(cliData(passRes)?.state==='passed');if(!verifiedLaunchAuditControlsOnce){await verifyLaunchControls(repo,args);
 verifiedLaunchAuditControlsOnce=true;}bumpMtime2s(safePath(repo,'src/notes.js'));const idxAbs=safePath(repo,'.git/index'),idxB=fs.lstatSync(idxAbs,{bigint:true}),shaB=shaRel(repo,'.git/index');for(const sub of[GIT_CACHED_DIFF,GIT_STATUS_Z])runGitSync(repo,sub);
 const idxA=fs.lstatSync(idxAbs,{bigint:true});assert(shaRel(repo,'.git/index')===shaB&&idxA.mtimeNs===idxB.mtimeNs&&idxA.ctimeNs===idxB.ctimeNs);const{git:preG,nonGit:preC}=splitLaunches(preL),{git:passG,nonGit:passC}
 =splitLaunches(passL);assert(preC.length===1&&passC.length===1);const checks=[...preC,...passC],execBase=path.basename(process.execPath),realNode=nativeRealpath(process.execPath),chkNode=(l)=>isDirectNodeLaunch(l,realNode,execBase,args),externalRunnerCalls=[...preG,...passG].filter((gl)=>!isAllowedReadOnlyGitLaunch(gl)).length+checks.filter((l)=>!chkNode(l)||EXTERNAL_RUNNER_BINS.has(normExecBase(l.effectiveFile))||[...(l.args||[]),...(l.effectiveArgs||[])].some((t)=>EXTERNAL_RUNNER_BINS.has(normExecBase(t)))).length,readAtt=(id)=>readJsonRel(repo,changeRel(chg,`evidence/attempts/${id}.json`)),preAtt=readAtt(cliData(preRes).attemptId),passAtt=readAtt(cliData(passRes).attemptId);
 assert(!chkNode({...checks[1],effectiveArgs:[...args,'--extra']})&&!chkNode({...checks[1],effectiveFile:'/bin/sh'}));const r0=parseExecReceipt(checks[0].stdout),r1=parseExecReceipt(checks[1].stdout),directExecVerified=checks.every(chkNode)&&r0&&r1&&[r0,r1].every((r)=>r.ppid===process.pid&&isVerifiedNodePath(r.execPath,realNode)&&sameStringArray(r.execArgv,args)&&Array.isArray(r.argv)&&r.argv.length===1&&isVerifiedNodePath(r.argv[0],realNode)&&r.shellWrapper===false)&&sameStringArray(r0.sorted,['z','a','m'])&&sameStringArray(r1.sorted,['a','m','z'])&&preAtt.state==='failed'&&preAtt.result?.logDigest===sha256Hex(checks[0].stdout)&&passAtt.state==='passed'&&passAtt.result?.logDigest===sha256Hex(checks[1].stdout)&&passAtt.runner==='local'&&passAtt.result?.exitCode===0;
 assert(directExecVerified&&externalRunnerCalls===0);await fencedOk(repo,['archive',chg],revision,s,gen);const countNotesFinalHash=shaRel(repo,'src/count-notes.js'),canonicalCapability=cliData(await cliOk(repo,['spec','list']))?.capabilities?.[0]?.capability??null;
 assert(canonicalCapability==='notes'&&countNotesFinalHash===countNotesBaselineHash&&readJsonRel(repo,'.missionspec/specs/notes.json')?.requirements?.[0]?.id===reqId);return{outcome:'passed',executionMode:EXEC_MODE,headlessApproveRejected,revision,countNotesBaselineHash,countNotesFinalHash,canonicalCapability,directExecVerified,externalRunnerCalls}
 ;}finally{cleanupTmpDirs(repo);}
}
function captureRepoState(repo){const fsSnap=captureFsSnap(repo),gitStatus=runGitSync(repo,['-c','filter.rec.clean=','-c','filter.rec.smudge=','-c','filter.rec.process=','-c','filter.rec.required=false','status','--porcelain=v1','-z','--untracked-files=all'],{encoding:'utf8'}
 ),gitIndex=runGitSync(repo,['ls-files','--stage','-z'],{encoding:'utf8'});let headSha=null;try{headSha=runGitSync(repo,['rev-parse','--verify','HEAD'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}
 ).trim();}catch{headSha=null;}return{fsSnap,gitStatus,gitIndex,headSha};
}
export async function runHandoffMatrix(spec){const repo=createTempGitRepo(`ms-handoff-${spec.id}-`),chg='repeat-init',mid='line2\nline3\n';try{writeRel(repo,'app.txt',`line1\n${mid}line4\n`);commitRepoSync(repo,'seed');
 const{revision,headlessApproveRejected}=await bootstrapApproved(repo,ALL_FAMILIES,chg,`Handoff ${spec.id}`,buildSpecCfg({title:'Handoff',statement:'Layers.',tasks:defaultTasks('Task')}));commitRepoSync(repo,'approve','.missionspec');
 const sSess=sessionUuid('1'),{generation:senderGeneration}=await claimChangeSession(repo,chg,revision,sSess,spec.senderClient);await fencedTask(repo,chg,DEFAULT_TASK_ID,'start',revision,sSess,senderGeneration,{expectCode:0}
 );stageAndEditUnstaged(repo,'app.txt',`line1-staged\n${mid}line4\n`,`line1-staged\n${mid}line4-unstaged\n`);writeRel(repo,'untracked-fixture.txt','untracked-bytes\n');const{handoffRef,shutdownReceiptId}
 =await pauseChangeSession(repo,chg,revision,sSess,senderGeneration,`Resume ${spec.receiverClient}`),drift=cliData(await cliOk(repo,['resume',chg,'--handoff-ref',handoffRef])).drift,{generation:receiverGeneration}
 =await claimChangeSession(repo,chg,revision,sessionUuid('2'),spec.receiverClient,handoffRef),before=captureRepoState(repo),stale=await fencedTask(repo,chg,DEFAULT_TASK_ID,'done',revision,sSess,senderGeneration),reopenedSenderWrites=countSnapDiffs(before,captureRepoState(repo),{allowLockDirMtime:true}
 );assert(hasCliError(stale,4,'WRITER_STALE')&&reopenedSenderWrites===0);return{executionMode:EXEC_MODE,headlessApproveRejected,senderClient:spec.senderClient,receiverClient:spec.receiverClient,senderGeneration,receiverGeneration,handoffRef,shutdownReceiptId,indexLayerMatched:!drift.indexDriftPaths.length,workingLayerMatched:!drift.workingDriftPaths.length,staleWriterErrorCode:'WRITER_STALE',reopenedSenderWrites}
 ;}finally{cleanupTmpDirs(repo);}
}
const isWritableOpenFlag=(fl)=>(typeof fl==='number'?(fl&((fs.constants.O_WRONLY??0)|(fs.constants.O_RDWR??0)|(fs.constants.O_CREAT??0)|(fs.constants.O_TRUNC??0)|(fs.constants.O_APPEND??0)))!==0:typeof fl==='string'&&/[wa+]/.test(fl)),primeTrackedMtimesSync=(repo)=>{for(const r of['src/notes.js',...(hasRel(repo,'tracked-filter.txt')?['tracked-filter.txt']:[])])bumpMtime2s(safePath(repo,r));
}
;
async function invokeReadOnlyCli(repo,args,options={}){assert(process.env.GIT_OPTIONAL_LOCKS===undefined&&process.env.GIT_NO_LAZY_FETCH===undefined);if(options.primeStaleTrackedNotesMtime===true)primeTrackedMtimesSync(repo);
 const repoReal=canonicalDir(repo),tmpReal=outsideTmpRoot(REPO_ROOT),isObsTmp=(cand)=>{const res=resolveCandAbs(cand);return!!res&&res!==repoReal&&!isRelInsideDir(repoReal,res)&&isRelOutsideDir(REPO_ROOT,res)&&isRelInsideDir(tmpReal,res)&&path.relative(tmpReal,res).split(path.sep)[0].startsWith('ms-git-obs-');},before=captureRepoState(repo),{result:cliResult,writeAttempts}=await withInterceptedFsWrites(()=>invokeCli(repo,args,options),(c)=>!isObsTmp(c)),after=captureRepoState(repo);
 if(options.primeStaleTrackedNotesMtime===true){const p=before.fsSnap.get('.git/index'),n=after.fsSnap.get('.git/index');assert(!!(p&&n)&&p.sha256===n.sha256&&p.mtimeNs===n.mtimeNs&&p.ctimeNs===n.ctimeNs);}return{...cliResult,commandMutations:writeAttempts+countSnapDiffs(before,after)};
}
async function runReadOnlyQuartet(repo,statusArgs,specTarget,validateArgs,o={}
){const shared=o.primeStaleTrackedNotesMtime===true?{primeStaleTrackedNotesMtime:true}:{},out={mutations:0,resList:[]};for(const[k,a,opt]of[['status',statusArgs,o.statusOpts],['specList',['spec','list'],o.specListOpts],['specShow',['spec','show',specTarget],o.specShowOpts],['validate',validateArgs,o.validateOpts]]){const r=await invokeReadOnlyCli(repo,a,{...shared,...opt}
 );out[`${k}Res`]=r;out[k]=cliData(r);out.resList.push(r);out.mutations+=r.commandMutations;}return out;
}
export async function runDl1(desktopId){const family=familyOf(desktopId),repo=createTempGitRepo(`ms-dl1-${desktopId}-`),missingRepo=createTempGitRepo(`ms-dl1m-${desktopId}-`),fltDir=mkTmpDir(`ms-flt-${desktopId}-`),chg='repeat-init',dChg='notes-sort',bChg='broken-change',marker=path.join(fltDir,'f.m'),script=path.join(fltDir,'f.mjs'),fltCmd=`"${process.execPath.replace(/\\/g,'/')}" "${script.replace(/\\/g,'/')}"`;
 fs.writeFileSync(script,`import*as fs from"node:fs";fs.writeFileSync(${JSON.stringify(marker)},"1");process.stdin.pipe(process.stdout);\n`,'utf8');const setFlt=(on)=>{for(const[k,v]of[['filter.rec.clean',fltCmd],['filter.rec.required','true']])runGitSync(repo,on?['config',k,v]:['config','--unset-all',k]);
 },okOpts={primeStaleTrackedNotesMtime:true,statusOpts:{expectCode:0},specListOpts:{expectCode:0},validateOpts:{expectCode:0}},checkQ=()=>runReadOnlyQuartet(repo,['status',chg],'installer',['validate',chg],okOpts),isErr1=(r)=>hasCliError(r,1)&&typeof r.envelope?.error?.code==='string',isOk=(r)=>r.code===0&&r.envelope?.ok===true,hasFind=(r)=>isErr1(r)&&cliData(r)?.valid===false&&cliData(r)?.findings?.length>0,toPhase=(ok,mut)=>({outcome:ok&&mut===0?'passed':'failed',repoMutations:mut,healthyAndDamagedVerified:ok}
 );let dmgBefore=null,dmgAfter=null;try{const mQ=await runReadOnlyQuartet(missingRepo,['status'],'installer',['validate']),missingOk=mQ.resList.every((r)=>hasCliError(r,1))&&mQ.mutations===0;writeRepoFilesSync(repo,[['src/notes.js','export function listNotes(notes) { return [...notes]; }\n'],['.gitattributes','*.txt filter=rec\n'],['tracked-filter.txt','tracked-alpha\n']]);
 commitRepoSync(repo,'seed');const{revision}=await bootstrapApproved(repo,family,chg,'Lookup',buildSpecCfg({title:'Lookup',statement:'RO.',tasks:defaultTasks('T1')}));commitRepoSync(repo,'approved');
 setFlt(true);bumpMtime2s(safePath(repo,'tracked-filter.txt'));execFileSync(PINNED_TRUSTED_GIT_EXEC.realPath,['--no-optional-locks','-c','core.fsmonitor=false','status'],{cwd:repo,env:createSanitizedGitEnv()}
 );assert(fs.existsSync(marker));fs.unlinkSync(marker);primeTrackedMtimesSync(repo);assert(countSnapDiffs(captureRepoState(repo),captureRepoState(repo))===0&&!fs.existsSync(marker));const probeAbs=safePath(repo,`.missionspec/.tmp-p-${process.pid}-${crypto.randomUUID()}`),negBefore=captureRepoState(repo);
 execFileSync(process.execPath,['-e','const fs=require("node:fs"),p=process.argv[1];fs.writeFileSync(p,"x",{flag:"wx"});fs.unlinkSync(p);',probeAbs],{cwd:repo});assert(countSnapDiffs(negBefore,captureRepoState(repo))>0);
 const tracePath=path.join(repo,'trace2.ev'),traceRes=await withTempEnv({GIT_TRACE2_EVENT:tracePath},()=>invokeReadOnlyCli(repo,['status','--json'],{primeStaleTrackedNotesMtime:true,expectCode:0}));
 assert(traceRes.commandMutations===0&&!fs.existsSync(tracePath)&&!fs.existsSync(marker));const bQ=await checkQ();dmgBefore=await createDisposableDamagedFixtureRepo(`ms-dmgb-${desktopId}`,{changeId:dChg,mode:'damaged-before',family}
 );const dReq=changeRel(dChg,'requirements.json'),dTsk=changeRel(dChg,'tasks.json'),reqH=shaRel(dmgBefore,dReq),tskH=shaRel(dmgBefore,dTsk);await expectReject(()=>populateChange(dmgBefore,dChg,buildSpecCfg({capability:'notes',title:'D',statement:'S.',proposalMd:'# R\n',tasks:defaultTasks('B',[DANGLED_CRIT_ID])}
 )));assert(!listJournals((await resolveWorkspace(dmgBefore)).missionSpecGitDir).length&&reqH===shaRel(dmgBefore,dReq)&&tskH===shaRel(dmgBefore,dTsk));const dQ=await runReadOnlyQuartet(dmgBefore,['status',dChg],'notes',['validate',dChg]),dSess=sessionUuid('0'),{adapterArgs}
 =await challengeDesktop(dmgBefore,desktopId,dSess),denied=[await invokeCli(dmgBefore,buildClaimArgs(dChg,dSess,revision,adapterArgs)),await fencedTask(dmgBefore,dChg,DEFAULT_TASK_ID,'start',revision,dSess,'1'),await invokeFencedCli(dmgBefore,['archive',dChg],revision,dSess,'1')].every(isCliFailure),session=sessionUuid('4'),{gen}
 =await claimChangeSession(repo,chg,revision,session,desktopId);await fencedTask(repo,chg,DEFAULT_TASK_ID,'start',revision,session,gen,{expectCode:0});const actQ=await checkQ(),dStat=dQ.status;assert(!fs.existsSync(marker));
 const beforeOk=missingOk&&actQ.status?.state==='implementing'&&actQ.validate?.valid===true&&actQ.mutations===0&&denied&&bQ.status?.approvedRevision===revision&&Array.isArray(bQ.specList?.capabilities)&&bQ.specShowRes.code===1&&bQ.validate?.valid===true&&isOk(dQ.statusRes)&&dStat?.state==='draft'&&dStat?.approvedRevision===null&&dStat?.readiness?.canImplement===false&&dStat?.readiness?.blockers?.length>0&&isOk(dQ.specListRes)&&isErr1(dQ.specShowRes)&&hasFind(dQ.validateRes);
 setFlt(false);await completeTaskAndCommit(repo,chg,DEFAULT_TASK_ID,revision,session,gen,'done');await fencedOk(repo,['archive',chg],revision,session,gen);commitRepoSync(repo,'archived');setFlt(true);
 const aQ=await runReadOnlyQuartet(repo,['status',chg],DEFAULT_CRIT_ID,['validate'],{...okOpts,specShowOpts:{expectCode:0}});assert(!fs.existsSync(marker));dmgAfter=await createDisposableDamagedFixtureRepo(`ms-dmga-${desktopId}`,{changeId:bChg,mode:'damaged-after',family}
 );const daQ=await runReadOnlyQuartet(dmgAfter,['status',bChg],DEFAULT_CRIT_ID,['validate']),afterOk=aQ.status?.state==='archived'&&aQ.specList?.capabilities?.[0]?.capability==='installer'&&aQ.specShow?.record?.id===DEFAULT_CRIT_ID&&aQ.validate?.valid===true&&daQ.resList.every(isErr1)&&hasFind(daQ.validateRes);
 return{executionMode:EXEC_MODE,beforeArchive:toPhase(beforeOk,mQ.mutations+traceRes.commandMutations+bQ.mutations+dQ.mutations+actQ.mutations),afterArchive:toPhase(afterOk,aQ.mutations+daQ.mutations)}
 ;}finally{cleanupTmpDirs(repo,missingRepo,dmgBefore,dmgAfter,fltDir);}
}
export async function runAdapterScenarios(desktopId){const family=familyOf(desktopId),repo=createTempGitRepo(`ms-adapter-${desktopId}-`),err4=(r,c)=>hasCliError(r,4,c),chg='repeat-init',aCli=(sub,extra,o)=>invokeCli(repo,['adapter',sub,...extra],o);
 try{const{revision}=await bootstrapApproved(repo,family,chg,'Adapter',buildSpecCfg({title:'Adapter',statement:'Fencing.',tasks:defaultTasks('Task')}));commitRepoSync(repo,'approved');const s1=sessionUuid('1'),sComp=sessionUuid('2'),sTake=sessionUuid('3'),sentRel=`${RUNTIME_REL}/sentinel.txt`,noAdp=await invokeCli(repo,buildClaimArgs(chg,s1,revision,['--host',desktopId]));
 writeRel(repo,sentRel,'intact\n');const{adapterArgs:args1,instanceId:inst1,challengeResult:ch1}=await challengeDesktop(repo,desktopId,s1,sentRel),sentAfter=readRel(repo,sentRel),gen1=String(cliData(await cliOk(repo,buildClaimArgs(chg,s1,revision,args1))).generation),sg=['--session',s1,'--generation',gen1],verifyW=(o)=>aCli('verify-write',[...sg,'--instance',inst1,...(o?['--path','src/a.txt']:[])],o),recStop=(r,o)=>aCli('record-stop',['--reason',r,...sg],o),shProof=(o)=>aCli('shutdown-proof',['--generation',gen1,'--change',chg],o),owns1=()=>{const w=readJsonRel(repo,'.git/missionspec/writer.json');
 return w.generation===1&&w.owner?.sessionId===s1;},a22=err4(noAdp,'ADAPTER_NOT_READY')&&cliData(ch1)?.denialVerified===true&&sentAfter==='intact\n'&&hasRel(repo,`.git/missionspec/grants/${gen1}.json`)&&cliData(await verifyW({expectCode:0}
 ))?.allowed===true,{adapterArgs:compA}=await challengeDesktop(repo,desktopId,sComp),a38=err4(await invokeCli(repo,buildClaimArgs(chg,sComp,revision,compA)),'WRITER_ACTIVE')&&owns1(),setSup=(ov)=>activeCfgSup(repo,{host:desktopId,sessionId:s1,activeInstanceId:inst1,active:true,trusted:true,...ov}
 ),lossStop=await recStop('adapter_lost',{expectCode:0}),chLoss=await aCli('challenge',['--host',desktopId,'--session',s1]);await setSup({active:false,adapterLost:true,admissionClosed:false});const a27=cliData(lossStop)?.admissionClosed===true&&[chLoss,await verifyW()].every((r)=>err4(r,'ADAPTER_NOT_READY'));
 await setSup({shutdownUnconfirmed:true});const uncDrain=await recStop('drain'),uncProof=await shProof();writeRel(repo,'.git/missionspec/shutdown-proofs/tampered-proof.json',toJsonDoc({schemaVersion:1,shutdownProofId:'tampered-proof',changeId:chg,generation:999,confirmed:false}
 ));const takeover=async(pid,o)=>{const{adapterArgs}=await challengeDesktop(repo,desktopId,sTake);requireTty();return invokeCli(repo,['resume',chg,'--takeover','--expected-generation',gen1,'--session',sTake,'--revision',revision,...adapterArgs,'--shutdown-proof',pid],o);
 },a63=[uncDrain,uncProof,await takeover('tampered-proof')].every((r)=>err4(r,'WRITER_SHUTDOWN_UNCONFIRMED'))&&owns1();await setSup({shutdownUnconfirmed:false,outstandingOperations:[]});const stopRes=await recStop('checkout_switch',{expectCode:0}
 ),vwStop=await verifyW(),taskStop=await fencedTask(repo,chg,DEFAULT_TASK_ID,'start',revision,s1,gen1),pid=cliData(await shProof({expectCode:0}))?.shutdownProofId,takeRes=await takeover(pid,{expectCode:0}
 ),a58=a22&&cliData(stopRes)?.editState==='checkout_stopped'&&err4(vwStop,'WRITER_CHECKOUT_STOPPED'),a31=a58&&err4(taskStop,'WRITER_CHECKOUT_STOPPED')&&!!pid&&cliData(takeRes)?.generation===2;assert(a22&&a27&&a31&&a38&&a58&&a63);
 return{executionMode:EXEC_MODE,...Object.fromEntries('A22 A27 A31 A38 A58 A63 a31CheckoutStoppedGrant a38CheckoutInUseGuard a58DesktopAdapterChallenge a63InvalidShutdownProofRejected'.split(' ').map((k)=>[k,'passed']))}
 ;}finally{cleanupTmpDirs(repo);}
}
export async function runContinuousRoundTripA34(){const repo=createTempGitRepo('ms-a34-'),chg='a34-hops';try{for(let k=1;k<=3;k++)writeRel(repo,`hop${k}.txt`,`seed${k}\n`);commitRepoSync(repo,'seed');
 const script=buildAsyncCheckScript('for(let k=1;k<=3;k++)if(readSafeWorktreeFile(`hop${k}.txt`).toString()!==`hop${k}-staged\\nhop${k}-unstaged\\n`)process.exit(1);'),{revision,headlessApproveRejected}
 =await bootstrapApproved(repo,ALL_FAMILIES,chg,'A34',buildSpecCfg({title:'A34',statement:'Transfer.',evidenceMode:'runnable',checkIds:['a34-check'],tasks:defaultTasks('Task'),checks:[buildLocalNodeCheck('a34-check',script)]}
 ));commitRepoSync(repo,'approved');const clients='copilot-app chatgpt-desktop claude-desktop copilot-app'.split(' '),hops=[];let handoffRef=null,lastSession=null,lastGen=null;for(let i=0;i<clients.length;
 i++){const client=clients[i],session=sessionUuid('1',`0000000${i+1}`);if(handoffRef){const d=cliData(await cliOk(repo,['resume',chg,'--handoff-ref',handoffRef])).drift;assert(!d.indexDriftPaths.length&&!d.workingDriftPaths.length);
 }const{generation:gen}=await claimChangeSession(repo,chg,revision,session,client,handoffRef),stagedAndUnstagedVerified=Array.from({length:i},(_,idx)=>idx+1).every((p)=>matchesTwoLayers(repo,`hop${p}.txt`,`hop${p}-staged\n`,`hop${p}-staged\nhop${p}-unstaged\n`));
 assert(stagedAndUnstagedVerified);if(i===0)await fencedTask(repo,chg,DEFAULT_TASK_ID,'start',revision,session,gen,{expectCode:0});if(i<clients.length-1){stageAndEditUnstaged(repo,`hop${i+1}.txt`,`hop${i+1}-staged\n`,`hop${i+1}-staged\nhop${i+1}-unstaged\n`);
 handoffRef=(await pauseChangeSession(repo,chg,revision,session,gen,`Hop ${i+2}`)).handoffRef;}else{lastSession=session;lastGen=String(gen);}hops.push({client,generation:gen,stagedAndUnstagedVerified}
 );}await completeTaskAndCommit(repo,chg,DEFAULT_TASK_ID,revision,lastSession,lastGen,'done');const checkRes=await fencedOk(repo,['check','run',chg,'a34-check'],revision,lastSession,lastGen),archRes=await fencedOk(repo,['archive',chg],revision,lastSession,lastGen);
 return{executionMode:EXEC_MODE,headlessApproveRejected,hops,checkRunPassed:cliData(checkRes).state==='passed',archived:archRes.code===0};}finally{cleanupTmpDirs(repo);}
}
async function expectReject(fn,sub=null){let caught=false;try{await fn();}catch(err){if(sub===null||(err instanceof Error&&err.message.includes(sub)))caught=true;else throw err;}assert(caught);
}
function seedGitJournal(ws,op,changeId,extra={}
,tx=crypto.randomUUID()){const rec=createJournalRecord(ws,tx,op,changeId,stagingRelDirForTx(tx),{entries:[],...extra});return{tx,rec,sha:writeGitJournalSync(ws.missionSpecGitDir,tx,rec)};
}
function buildSyntheticTarballBytes(fileEntries,trailerBytes=1024){const chunks=fileEntries.flatMap(([entryPath,content])=>{const buf=Buffer.from(content,'utf8'),rem=buf.length%512,hdr=Buffer.alloc(512,0);
 hdr.write(entryPath,0,100,'utf8');hdr.write(`0000644\0${'0000000\0'.repeat(2)}${buf.length.toString(8).padStart(11,'0')}\x0000000000000\0`,100,48,'ascii');hdr.fill(0x20,148,156);hdr.write('0',156,1,'ascii');
 hdr.write('ustar\x0000',257,8,'ascii');let sum=0;for(const b of hdr)sum+=b;hdr.write(`${sum.toString(8).padStart(6,'0')}\0 `,148,8,'ascii');return[hdr,buf,...(rem?[Buffer.alloc(512-rem,0)]:[])];}
 );if(trailerBytes>0)chunks.push(Buffer.alloc(trailerBytes,0));return zlib.gzipSync(Buffer.concat(chunks));
}
async function runSecurityAndJournalSelfTests(){const tmpRoot=outsideTmpRoot(REPO_ROOT),f012Token=`ms-f012-${crypto.randomUUID().slice(0,8)}`,journalSha=(ws,tx)=>shaRel(ws.missionSpecGitDir,`journals/${tx}.json`),unlinkJournal=(ws,tx)=>unlinkRel(ws.missionSpecGitDir,`journals/${tx}.json`),dummySig=`${'A'.repeat(86)}==`;
 for(const bad of[`../${f012Token}`,`${f012Token}/b`,'../escape','a/b','..','.',''])await expectReject(()=>createTempGitRepo(bad),'Invalid temp repo prefix');assert(!fs.existsSync(path.join(tmpRoot,f012Token))&&fs.readdirSync(path.dirname(tmpRoot)).every((n)=>!n.startsWith(f012Token)));
 const insideDist=path.join(REPO_ROOT,'dist'),distBefore=fs.readdirSync(insideDist).sort();await withTempEnv({TMPDIR:insideDist,TMP:insideDist,TEMP:insideDist},async()=>{for(const fn of[()=>assertStrictlyOutsideWorktreeSync(REPO_ROOT,REPO_ROOT),()=>assertStrictlyOutsideWorktreeSync(REPO_ROOT,insideDist),()=>createTempGitRepo('ms-in'),()=>bootstrapSnapshotWorktreeSync(REPO_ROOT,path.join(REPO_ROOT,HARNESS_REL),{registerExitCleanup:false,includeRuntimeClosure:false}
 )])await expectReject(fn,'strictly outside');assert(sameStringArray(fs.readdirSync(insideDist).sort(),distBefore));});const snapSt=fs.lstatSync(SNAPSHOT_DIR),snapFiles=['dist/index.js',VERIFY_BUNDLE_REL,HARNESS_REL].map((r)=>fs.lstatSync(path.join(SNAPSHOT_DIR,r)));
 assert(!snapSt.isSymbolicLink()&&snapSt.isDirectory()&&path.dirname(SNAPSHOT_DIR)===tmpRoot&&snapFiles.every((s)=>!s.isSymbolicLink()&&s.isFile())&&(IS_WIN||((snapSt.mode&0o777)===0o700&&snapFiles.every((s)=>(s.mode&0o777)===0o444))));
 if(FROM_SNAPSHOT)assert(EXECUTING_HARNESS_ABS===path.join(SNAPSHOT_DIR,HARNESS_REL)&&readHarnessSha256Sync(REPO_ROOT)===HARNESS_SHA256);const leakPfx=`ms-dmg-leak-${crypto.randomUUID().slice(0,8)}`;
 for(const faultStage of['before-journal','prepared']){await expectReject(()=>createDisposableDamagedFixtureRepo(leakPfx,{changeId:'broken-change',mode:'damaged-after',faultStage}),'FAULT_SEED_');
 assert(fs.readdirSync(tmpRoot).every((n)=>!n.startsWith(leakPfx)));}const scratchDir=mkTmpDir('ms-scratch-'),badRoot=createTempGitRepo('ms-bad'),qualRepo=createTempGitRepo('ms-qual'),putQ=(r,t,p)=>writeRel(qualRepo,r,t,p),readQ=(r)=>readRel(qualRepo,r),shaQ=(r)=>shaRel(qualRepo,r),hasQ=(r)=>hasRel(qualRepo,r),rmQ=(r)=>unlinkRel(qualRepo,r);
 try{const fakeWt=safeMkdir(scratchDir,'fake'),tarDir=safeMkdir(scratchDir,'tar'),pkgLine=JSON.stringify({name:PACKAGE_NAME,version:PACKAGE_VERSION}),mkTar=(s)=>safeMkdir(tarDir,s);extractAndVerifyTarballFromBuffer(buildSyntheticTarballBytes([['package/package.json',pkgLine],['package/Foo.txt','ok\n']],1024),mkTar('ok'));
 assert(readRel(tarDir,'ok/package/Foo.txt')==='ok\n');for(const[sub,tr,ent,err]of[['dup',1024,[['package/package.json',pkgLine],['package/Foo.txt','a\n'],['package/foo.txt','b\n']],'Duplicate'],['eof0',0,[['package/package.json',pkgLine],['package/Foo.txt','a\n']],null],['eof512',512,[['package/package.json',pkgLine],['package/Foo.txt','a\n']],null]]){const d=mkTar(sub);
 await expectReject(()=>extractAndVerifyTarballFromBuffer(buildSyntheticTarballBytes(ent,tr),d),err);assert(!fs.readdirSync(d).length);}const cMsg='Standalone .git directory must not contain a commondir delegation marker',cPath=path.join(badRoot,'.git/commondir'),qGit=path.join(qualRepo,'.git');
 fs.writeFileSync(cPath,`${qGit}\n`,'utf8');for(const fn of[()=>verifyDotGitBindings(badRoot),()=>resolveQualificationWorkspace(badRoot)])await expectReject(fn,cMsg);fs.unlinkSync(cPath);fs.symlinkSync('/nonexistent',cPath);
 await expectReject(()=>verifyDotGitBindings(badRoot),cMsg);fs.unlinkSync(cPath);writeRel(fakeWt,'.git',`gitdir: ${qGit}\n`);await expectReject(()=>verifyGitAdminBindings(fakeWt));safeMkdir(badRoot,'dist/core');
 for(const r of[HARNESS_REL,VERIFY_BUNDLE_REL,'dist/index.js'])writeRel(badRoot,r,'// stub\n');fs.symlinkSync(path.join(badRoot,'dist/index.js'),path.join(badRoot,'dist/core/symlink.js'));await expectReject(()=>loadWorktreeSnapshotModules(badRoot,path.join(badRoot,HARNESS_REL),{registerExitCleanup:false,includeRuntimeClosure:false}
 ),'symlink');fs.unlinkSync(path.join(badRoot,'dist/core/symlink.js'));fs.rmdirSync(path.join(badRoot,'dist/core'));for(const r of[HARNESS_REL,VERIFY_BUNDLE_REL])safeWriteBuffer(badRoot,r,readSafeBytes(REPO_ROOT,r));
 writeRepoFilesSync(badRoot,[['schemas/p.json','{}'],['skills/p.md','#'],['package.json',toJsonDoc({name:'f009',version:'1.0.0',type:'module',dependencies:{'@scope/parent-a':'1.0.0','parent-b':'1.0.0'}
 })],['dist/index.js','export{parentAVersion}from"@scope/parent-a";export{parentBVersion}from"parent-b";\n']]);const putPkg=(sub,name,version,js,deps)=>{const b=`node_modules/.store/${sub}/node_modules/${name}`;
 writeRepoFilesSync(badRoot,[[`${b}/package.json`,toJsonDoc({name,version,type:'module',main:'index.js',...(deps?{dependencies:deps}:{})})],[`${b}/index.js`,js]]);return path.join(badRoot,...b.split('/'));
 },symType=IS_WIN?'junction':'dir';safeMkdir(badRoot,'node_modules/@scope');for(const[i,v,pName,k,up]of[['1','1.0.0','@scope/parent-a','parentAVersion',2],['2','2.0.0','parent-b','parentBVersion',1]]){const sAbs=putPkg(`s${i}`,'shared-dep',v,`export const version="${v}";\n`),pAbs=putPkg(`p${i}`,pName,'1.0.0',`import{version}from"shared-dep";export const ${k}=version;\n`,{'shared-dep':v}
 );fs.symlinkSync(sAbs,path.join(up===2?path.dirname(path.dirname(pAbs)):path.dirname(pAbs),'shared-dep'),symType);fs.symlinkSync(pAbs,path.join(badRoot,'node_modules',...pName.split('/')),symType);
 }const depSnap=await loadWorktreeSnapshotModules(badRoot,path.join(badRoot,HARNESS_REL),{registerExitCleanup:false});try{assert(depSnap.distIndexModule.parentAVersion==='1.0.0'&&depSnap.distIndexModule.parentBVersion==='2.0.0'&&[...captureFsSnap(depSnap.snapshotDir).values()].every((e)=>e.kind!=='symlink')&&fs.readdirSync(path.join(depSnap.snapshotDir,'.pkgs')).filter((n)=>n.startsWith('shared-dep-')).length===2);
 }finally{cleanupSnapshotDir(depSnap.snapshotDir);}await initRepo(qualRepo,'copilot');const origQualCfg=readQ('.missionspec/config.json'),f008Ws=await resolveQualificationWorkspace(qualRepo),f008JDir=path.join(f008Ws.missionSpecGitDir,'journals'),commitQualReq=(ws)=>{const tx=crypto.randomUUID();
 return withOrderedLocks(ws.missionSpecGitDir,qualLocks(tx),async()=>commitQualTargetSync(qualRepo,readLockedWorkspaceIdentitySync(qualRepo,ws),tx,OP_WRITE_REQ,REQUEST_REL,RUNTIME_REL,'{}'));};if(fs.existsSync(f008JDir)&&!fs.readdirSync(f008JDir).length)fs.rmdirSync(f008JDir);
 const mTx=crypto.randomUUID(),mRel=`${JOURNALS_REL}/${mTx}.json`,mSha=putQ(mRel,toJsonDoc({schemaVersion:1,transactionFormatVersion:1,transactionId:mTx}));for(const cfg of[{schemaVersion:99,repositoryFormatVersion:1,hosts:['copilot']}
 ,{schemaVersion:1,repositoryFormatVersion:99,hosts:['copilot']}]){putQ('.missionspec/config.json',toJsonDoc(cfg));for(const fn of[()=>commitQualReq(f008Ws),()=>recoverQualJournals(qualRepo,f008Ws),()=>applyExternalQualificationSignature(qualRepo,dummySig,'0'.repeat(64))])await expectReject(fn,'Unsupported');
 assert(!fs.existsSync(f008JDir)&&!hasQ(POPULATE_STG_REL)&&shaQ(mRel)===mSha&&!hasQ(REQUEST_REL));}putQ('.missionspec/config.json',origQualCfg);rmQ(mRel);const newerReqSha=putQ(REQUEST_REL,'{"schemaVersion":1}\n');
 await expectReject(()=>applyExternalQualificationSignature(qualRepo,dummySig,'0'.repeat(64)));assert(shaQ(REQUEST_REL)===newerReqSha);rmQ(REQUEST_REL);const seedChg='broken-change';for(const[faultStage,tag,ex]of[['prepared','PREP',false],['committing','COMMIT',true]]){await expectReject(()=>seedDamagedFixture(qualRepo,seedChg,'damaged-after',faultStage),`FAULT_SEED_${tag}`);
 assert((await recoverDamagedSeed(qualRepo,seedChg))===true&&hasQ('.missionspec/specs/notes.json')===ex&&hasQ(changeRel(seedChg,ex?'tasks.json':''))===ex);}for(const[r]of damagedFixtureFiles(seedChg,'damaged-after'))rmQ(r);
 for(const[pRel,b]of[[CHANGES_REL,seedChg],['.missionspec','specs']])rmEmptySubdir(qualRepo,pRel,b);await expectReject(()=>cleanupStagingDirSync(qualRepo,`${POPULATE_STG_REL}/../escape`),'Invalid stagingRelDir');
 const symTx=crypto.randomUUID(),symKeep=path.join(fakeWt,'keep.txt'),symAbs=path.join(safeMkdir(qualRepo,POPULATE_STG_REL),symTx);fs.writeFileSync(symKeep,'ok','utf8');fs.symlinkSync(fakeWt,symAbs);
 await expectReject(()=>cleanupStagingDirSync(qualRepo,stagingRelDirForTx(symTx)),'not a regular dir');assert(fs.readFileSync(symKeep,'utf8')==='ok');fs.unlinkSync(symAbs);const basePayload=JSON.parse(JSON.stringify(createSynthBundle(),(k,v)=>(k==='isSyntheticSelfTest'?undefined:typeof v==='string'&&/^([0-9a-f])\1{63}$/.test(v)?sha256Hex(v[0]):v))),origPkg=toJsonDoc({name:PACKAGE_NAME,version:PACKAGE_VERSION}
 ),stubSha=putQ(HARNESS_REL,'// stub-f005\n');putQ('package.json',origPkg);const preId=await capturePreJourneyIdentity(qualRepo,{expectedHarnessSha256:stubSha}),preReqSha=putQ(REQUEST_REL,'{"preserved":true}\n'),restorePre=()=>writeRepoFilesSync(qualRepo,[[HARNESS_REL,'// stub-f005\n'],['package.json',origPkg],[REQUEST_REL,'{"preserved":true}\n']]);
 for(const[mut,rest]of[[()=>putQ('package.json',toJsonDoc({name:PACKAGE_NAME,version:PACKAGE_VERSION,description:'drifted'})),restorePre],[()=>runGitSync(qualRepo,['commit','--allow-empty','-m','drift']),()=>{runGitSync(qualRepo,['reset','--hard',preId.initialWs.headOid]);
 restorePre();}],[()=>runGitSync(qualRepo,['checkout','-b','drifted-branch']),()=>runGitSync(qualRepo,['checkout','main'])],]){mut();await expectReject(()=>emitBoundSigningRequest(preId,basePayload));
 assert(shaQ(REQUEST_REL)===preReqSha);rest();}await emitBoundSigningRequest(preId,basePayload);const emReq=readJsonRel(qualRepo,REQUEST_REL);assert(emReq.sourceWorktreeId===preId.initialWs.sourceWorktreeId&&jcs(emReq.sourceCheckout)===jcs(preId.initialWs.sourceCheckout)&&emReq.headOid===preId.initialWs.headOid&&emReq.packageJsonSha256===preId.initialPackageJsonSha256&&emReq.packageName===PACKAGE_NAME&&emReq.packageVersion===PACKAGE_VERSION);
 const qWs=await resolveQualificationWorkspace(qualRepo),expectQFail=(sub=null)=>expectReject(()=>recoverQualJournals(qualRepo,qWs),sub),stageQ=(op,phase,rel,pfx,prior,next,extra={})=>{const tx=crypto.randomUUID();
 rmQ(rel);if(prior!==null)putQ(rel,prior);return{journal:stageJournalSync(qualRepo,qWs,tx,op,QUAL_TARGET,[[rel,next]],pfx,([e])=>({priorSha256:e.priorSha256,nextSha256:e.nextSha256,...extra}),null,phase).journal,tx}
 ;};for(const[phase,prior,disk,patch]of[['prepared','{"p":1}\n','{"n":1}\n',{priorSha256:'a'.repeat(64)}],['committing','{"p":2}\n','{"p":2}\n',{nextSha256:'b'.repeat(64)}]]){const{journal,tx}=stageQ(OP_WRITE_REQ,phase,REQUEST_REL,RUNTIME_REL,prior,'{"n":1}\n'),expSha=putQ(REQUEST_REL,disk),jSha=writeGitJournalSync(qWs.missionSpecGitDir,tx,{...journal.record,...patch}
 );await expectQFail();assert(shaQ(REQUEST_REL)===expSha&&journalSha(qWs,tx)===jSha);journal.retire();}for(const prior of[null,'{"prior":true}\n']){const{journal,tx}=stageQ(OP_WRITE_REQ,'prepared',REQUEST_REL,RUNTIME_REL,prior,'{"next":true}\n'),newer=putQ(REQUEST_REL,`{"n":${prior?2:1}}\n`);
 await expectQFail('unrecognized SHA-256');assert(shaQ(REQUEST_REL)===newer&&gitJournalExistsSync(qWs.missionSpecGitDir,tx));await expectReject(()=>commitQualReq(qWs),'Conflicting pending journal');
 journal.retire();}for(const[patch,sub]of[[{stagingRelDir:RUNTIME_REL},'stagingRelDir'],[{headOid:'0'.repeat(40)},'precondition']]){const tx=crypto.randomUUID();writeGitJournalSync(qWs.missionSpecGitDir,tx,{...createJournalRecord(qWs,tx,OP_WRITE_REQ,QUAL_TARGET,stagingRelDirForTx(tx),{priorSha256:null,nextSha256:'a'.repeat(64),entries:[]}
 ),...patch});await expectQFail(sub);unlinkJournal(qWs,tx);}assert(hasQ(REQUEST_REL));putQ(HARNESS_REL,'// stub\n');const keepSha=putQ(REQUEST_REL,'{"k":1}\n'),badJson='{"bad":1}\n',nextJson='{"next":1}\n',stageB=(phase,prior,next,priorH,fmt)=>{const c=stageQ(OP_APPLY_SIG,phase,BUNDLE_REL,QUAL_DIR_REL,prior,next,{requestSha256:keepSha,...(fmt!==undefined?{priorBundleFormat:fmt}
 :{}),priorHarnessScriptSha256:priorH});putQ(BUNDLE_REL,next);return c;},checkB=(exp,tx,hasJ)=>assert(readQ(BUNDLE_REL)===exp&&gitJournalExistsSync(qWs.missionSpecGitDir,tx)===hasJ),pBad=stageB('prepared','{"u":1}\n',nextJson,sha256Hex('p'),'signed');
 await expectQFail();checkB(nextJson,pBad.tx,true);pBad.journal.retire();const{publicKey:pubK,privateKey:privK}=crypto.generateKeyPairSync('ed25519'),pubPem=pubK.export({type:'spki',format:'pem'}).toString(),priorH=sha256Hex('valid-h'),signReqObj=(o)=>crypto.sign(null,Buffer.from(jcs(o.qualificationAttestation),'utf8'),privK).toString('base64'),uReq=createSigningReq(basePayload,{harnessScriptSha256:priorH}
 ),validPrior=toJsonDoc({...uReq,qualificationAttestation:{...uReq.qualificationAttestation,publicKeyPem:pubPem,signatureBase64:signReqObj(uReq)}}),verifyTrust=async(c)=>{await recoverQualJournalsWithKey(pubPem,qualRepo,qWs);
 checkB(validPrior,c.tx,false);},pOk=stageB('prepared',validPrior,nextJson,priorH,'signed');await expectQFail();checkB(nextJson,pOk.tx,true);await verifyTrust(pOk);const pSec=stageB('prepared',validPrior,nextJson,priorH,'signed');
 putQ(BUNDLE_REL,validPrior);cleanupStagingDirSync(qualRepo,pSec.journal.stagingRelDir);await verifyTrust(pSec);const pNull=stageB('prepared',null,nextJson,null,'none');rmQ(BUNDLE_REL);cleanupStagingDirSync(qualRepo,pNull.journal.stagingRelDir);
 await recoverQualJournals(qualRepo,qWs);assert(!hasQ(BUNDLE_REL)&&!gitJournalExistsSync(qWs.missionSpecGitDir,pNull.tx));const legacyObj=JSON.parse(JSON.stringify(basePayload));for(const k of['executionMode','packageName','reapprovalAndArchiveRecovery','qualificationAttestation'])delete legacyObj[k];
 const legacyDoc=toJsonDoc(legacyObj);assert(isLegacyUnsigned(legacyObj)&&!verifyPayload(legacyObj,{allowSynthetic:false}).valid);const pLeg=stageB('prepared',legacyDoc,nextJson,null,'legacy-unsigned');
 await recoverQualJournals(qualRepo,qWs);checkB(legacyDoc,pLeg.tx,false);const pLegTamper=stageB('prepared',legacyDoc,nextJson,null,'legacy-unsigned');putQ(`${pLegTamper.journal.stagingRelDir}/backup-v1-qualification-bundle.json`,'{"tampered":true}\n',pLegTamper.journal.stagingRelDir);
 await expectQFail();checkB(nextJson,pLegTamper.tx,true);pLegTamper.journal.retire();writeRepoFilesSync(qualRepo,[[HARNESS_REL,'// stub-f005\n'],['package.json',origPkg]]);const seededSha=putQ(BUNDLE_REL,validPrior),fullBound={...basePayload,sourceWorktreeId:qWs.sourceWorktreeId,sourceCheckout:qWs.sourceCheckout,headOid:qWs.headOid,packageJsonSha256:preId.initialPackageJsonSha256,packageName:PACKAGE_NAME,packageVersion:PACKAGE_VERSION}
 ,checkApplyRej=async(sig,sha,expBSha)=>{for(const fn of[()=>applyExternalQualificationSignature(qualRepo,dummySig,sha),()=>applyQualSignatureWithKey(pubPem,qualRepo,sig,sha)])await expectReject(fn);
 assert(shaQ(BUNDLE_REL)===expBSha&&shaQ(REQUEST_REL)===sha);};for(const k of['sourceWorktreeId','sourceCheckout','headOid','packageJsonSha256']){const p={...fullBound};delete p[k];const mReq=createSigningReq(p,{harnessScriptSha256:stubSha}
 );await checkApplyRej(signReqObj(mReq),putQ(REQUEST_REL,toJsonDoc(mReq)),seededSha);}const validEmSha=await emitBoundSigningRequest(preId,basePayload),validEmSig=signReqObj(readJsonRel(qualRepo,REQUEST_REL));
 putQ('package.json',toJsonDoc({name:PACKAGE_NAME,version:PACKAGE_VERSION,description:'dirty-pkg'}));assert((await resolveQualificationWorkspace(qualRepo)).headOid===preId.initialWs.headOid);await checkApplyRej(validEmSig,validEmSha,seededSha);
 putQ('package.json',origPkg);await checkApplyRej(validEmSig,validEmSha,putQ(BUNDLE_REL,'{"notLegacy":true}\n'));putQ(BUNDLE_REL,legacyDoc);await applyQualSignatureWithKey(pubPem,qualRepo,validEmSig,validEmSha);
 verifySignedBytes(readSafeBytes(qualRepo,BUNDLE_REL),stubSha,pubPem);assert(!hasQ(REQUEST_REL)&&!listJournals(qWs.missionSpecGitDir).length);writeRepoFilesSync(qualRepo,[[HARNESS_REL,'// stub\n'],[REQUEST_REL,'{"k":1}\n']]);
 const checkConflicts=async(recFn,baseTx,baseSha,rels,cases)=>{const snap=rels.map(shaQ);for(const[cChg,cOp,sub]of cases){const{tx,sha}=seedGitJournal(qWs,cOp,cChg);await expectReject(recFn,sub);assert(sameStringArray(rels.map(shaQ),snap)&&journalSha(qWs,baseTx)===baseSha&&journalSha(qWs,tx)===sha);
 unlinkJournal(qWs,tx);}},cBad=stageB('committing',null,badJson,null,'none');await expectQFail();assert(hasQ(REQUEST_REL)&&gitJournalExistsSync(qWs.missionSpecGitDir,cBad.tx));await checkConflicts(()=>recoverQualJournals(qualRepo,qWs),cBad.tx,journalSha(qWs,cBad.tx),[BUNDLE_REL,REQUEST_REL],[[QUAL_TARGET,OP_WRITE_REQ,'Multiple conflicting qualification journals'],['other-change','archive','blocks recovery of']]);
 cBad.journal.retire();rmQ(BUNDLE_REL);rmQ(REQUEST_REL);const repChg='repeat-init';await newChange(qualRepo,repChg,'Recovery');await expectReject(()=>populateChange(qualRepo,repChg,{...buildSpecCfg({proposalMd:proposalMd('F-008'),title:'T',statement:'S.',tasks:defaultTasks()}
 ),faultStage:'after-proposal'}),'FAULT_POP_PROP');const{tx:otherTx,rec:otherRec,sha:otherSha}=seedGitJournal(qWs,'populate-change','other-change');writeRepoFilesSync(qualRepo,[[`${JOURNALS_REL}/${otherTx}.json`,toJsonDoc(otherRec)],[`${otherRec.stagingRelDir}/other.txt`,'keep\n']]);
 assert((await recoverPopulateChange(qualRepo,repChg))===true&&journalSha(qWs,otherTx)===otherSha&&hasQ(`${JOURNALS_REL}/${otherTx}.json`)&&readQ(`${otherRec.stagingRelDir}/other.txt`)==='keep\n');
 const{tx:popTx,sha:popSha}=seedGitJournal(qWs,'populate-change',repChg);await checkConflicts(()=>recoverPopulateChange(qualRepo,repChg),popTx,popSha,[changeRel(repChg,'requirements.json')],[['other-change','archive','blocks recovery of'],[repChg,'amend-proposal','blocks recovery of'],[repChg,'populate-change','Multiple conflicting populate-change journals']]);
 }finally{cleanupTmpDirs(qualRepo,badRoot,scratchDir);}
}
export async function runReapprovalAndArchiveRecovery(){await runSecurityAndJournalSelfTests();const repo=createTempGitRepo('ms-reapproval-'),driftRepo=createTempGitRepo('qual-drift-'),chg='reapproval-flow',proposalRel=changeRel(chg,'proposal.md');
 try{await initRepo(repo);await newChange(repo,chg,'Reapproval');const baseCfg=buildSpecCfg({proposalMd:proposalMd('Reapproval','Snapshots R1.'),title:'Reapproval',statement:'Preserves history.',tasks:defaultTasks('Task')}
 );for(const[faultStage,msg]of[['after-proposal','FAULT_POP_PROP'],['after-mirror','FAULT_RET_MIRROR'],['before-cleanup','FAULT_POP_CLEAN']]){await expectReject(()=>populateChange(repo,chg,{...baseCfg,faultStage}
 ),msg);if(faultStage==='after-mirror')assert(hasRel(repo,POPULATE_STG_REL));assert((await recoverPopulateChange(repo,chg))===true&&!hasRel(repo,POPULATE_STG_REL));}const orphanTx=crypto.randomUUID(),orphanMirror=`${JOURNALS_REL}/${orphanTx}.json`,orphanStg=`${POPULATE_STG_REL}/${orphanTx}`;
 writeRepoFilesSync(repo,[[orphanMirror,toJsonDoc({schemaVersion:1,transactionFormatVersion:1,transactionId:orphanTx})],[`${orphanStg}/orphan.txt`,'orphan\n']]);assert((await recoverPopulateChange(repo,chg))===false&&!hasRel(repo,orphanMirror)&&!hasRel(repo,orphanStg));
 const{revision:driftRev}=await bootstrapApproved(driftRepo,ALL_FAMILIES,chg,'Reapproval',baseCfg),driftSess=sessionUuid('0'),{gen:driftGen}=await claimChangeSession(driftRepo,chg,driftRev,driftSess),driftOwner=readJsonRel(driftRepo,'.git/missionspec/writer.json').owner,origProposal=readRel(repo,proposalRel),nextProposal=`${origProposal}\nUpdated R2.\n`,amend=(r,txt,owner,rev,gen,faultStage=null)=>amendProposal(r,chg,txt,{expectedStartingRevision:rev,expectedOwner:owner,expectedGeneration:Number(gen),faultStage}
 );for(const[txt,owner]of[[origProposal,driftOwner],[nextProposal,null]])await expectReject(()=>amend(driftRepo,txt,owner,driftRev,driftGen));await expectReject(()=>amend(driftRepo,nextProposal,driftOwner,driftRev,driftGen,'after-mirror'),'FAULT_RET_MIRROR');
 assert(hasRel(driftRepo,POPULATE_STG_REL));await recoverProposalAmend(driftRepo,chg);assert(!hasRel(driftRepo,POPULATE_STG_REL)&&readRel(driftRepo,proposalRel)===nextProposal);const staleTaskClaimed=await fencedTask(driftRepo,chg,DEFAULT_TASK_ID,'start',driftRev,driftSess,driftGen),staleArchClaimed=await invokeFencedCli(driftRepo,['archive',chg],driftRev,driftSess,driftGen),initialRevision=await getStatusRevision(repo,chg),{headlessApproveRejected:rej1}
 =await approveInteractive(repo,chg,initialRevision),sess1=sessionUuid('1'),{gen:gen1}=await claimChangeSession(repo,chg,initialRevision,sess1),{checkpointId:cpId,handoffRef:hRef}=await pauseChangeSession(repo,chg,initialRevision,sess1,gen1,'Revise');
 for(const[faultStage,msg,expTxt]of[['prepared','FAULT_AMEND_PREP',origProposal],['committing','FAULT_AMEND_COMMIT',nextProposal]]){await expectReject(()=>amend(repo,nextProposal,null,initialRevision,gen1,faultStage),msg);
 await recoverProposalAmend(repo,chg);assert(readRel(repo,proposalRel)===expTxt);}const staleResume=await invokeCli(repo,buildClaimArgs(chg,sessionUuid('9'),initialRevision,['--handoff-ref',hRef])),staleRevisionRejected=[staleTaskClaimed,staleArchClaimed,await invokeFencedCli(repo,['archive',chg],initialRevision,sess1,gen1)].every((r)=>hasCliError(r,3,'REVISION_MISMATCH'))&&isCliFailure(staleResume)&&hasCliError(await fencedTask(repo,chg,DEFAULT_TASK_ID,'start',initialRevision,sess1,gen1),4,'WRITER_STALE');
 assert(staleRevisionRejected);const reapprovedRevision=await getStatusRevision(repo,chg),{headlessApproveRejected:rej2,approveRes}=await approveInteractive(repo,chg,reapprovedRevision,['--from-checkpoint',cpId]),historyPreserved=[[initialRevision,origProposal],[reapprovedRevision,nextProposal]].every(([rev,txt])=>readRel(repo,changeRel(chg,`history/${rev}/plan/proposal.md`))===txt);
 assert(historyPreserved);const sess2=sessionUuid('2'),{gen:gen2}=await claimChangeSession(repo,chg,reapprovedRevision,sess2,null,cliData(approveRes).handoffRef);await completeTaskAndCommit(repo,chg,DEFAULT_TASK_ID,reapprovedRevision,sess2,gen2,'complete');
 const crashedArch=await withTempEnv({NODE_ENV:'test'},async()=>{try{for(const fi of[activeFaultInjector,distFaultInjector])fi.armCrash('archive_after_canonical_replace',1);return await invokeFencedCli(repo,['archive',chg],reapprovedRevision,sess2,gen2);
 }finally{for(const fi of[activeFaultInjector,distFaultInjector])fi.clearAll();}}),ws=await resolveWorkspace(repo),pending=listJournals(ws.missionSpecGitDir),rtDir=safePath(repo,JOURNALS_REL),rtJournals=()=>(fs.existsSync(rtDir)?fs.readdirSync(rtDir).filter((f)=>f.endsWith('.json')):[]);
 assert(isCliFailure(crashedArch)&&pending.length===1&&pending[0].operation==='archive'&&pending[0].changeId===chg&&rtJournals().length===1&&hasCliError(await invokeFencedCli(repo,['archive',chg],reapprovedRevision,sess2,gen2),4,'RECOVERY_REQUIRED'));
 requireTty();const recRes=await cliOk(repo,['archive','recover','finish']),interruptedArchiveRecovered=recRes.envelope?.ok===true&&cliData(recRes)?.phase==='completed'&&!listJournals(ws.missionSpecGitDir).length&&!rtJournals().length&&readJsonRel(repo,'.missionspec/specs/installer.json')?.requirements?.[0]?.id===DEFAULT_REQ_ID&&readJsonRel(repo,`.missionspec/archive/${chg}/approval.json`)?.revision===reapprovedRevision&&!hasRel(repo,changeRel(chg));
 assert(interruptedArchiveRecovered);return{outcome:'passed',executionMode:EXEC_MODE,headlessApproveRejected:rej1&&rej2,initialRevision,reapprovedRevision,staleRevisionRejected,historyPreserved,interruptedArchiveRecovered,archived:true}
 ;}finally{cleanupTmpDirs(driftRepo,repo);}
}
export function extractAndVerifyTarballFromBuffer(tarballBytes,extractDir){const{manifest,entries}=parseTarball(tarballBytes);assert(manifest.name===PACKAGE_NAME&&manifest.version===PACKAGE_VERSION&&entries.some((e)=>!e.isDir));
 for(const e of entries)if(e.isDir)safeMkdir(extractDir,e.relPath,'package');for(const e of entries)if(!e.isDir)safeWriteBuffer(extractDir,e.relPath,e.data,'package',e.mode);
}
const readHarnessSha256Sync=(root)=>shaRel(root,HARNESS_REL);
async function prepareQualRootWithKey(expectedPublicKeyPem,rawRoot){const canonicalRoot=canonicalDir(rawRoot),{gitAdminDir}=verifyGitAdminBindings(canonicalRoot),baseWs=await resolveWorkspace(canonicalRoot);
 assert(nativeRealpath(baseWs.gitAdminDir)===gitAdminDir);const msGitDir=safeMkdir(gitAdminDir,'missionspec');if(readGitAdminTextSync(msGitDir,'worktree-id.json')===null)await withOrderedLocks(msGitDir,[{kind:'bootstrap'}
 ],async()=>{assertWriteCompat(baseWs);if(readGitAdminTextSync(msGitDir,'worktree-id.json')===null)writeRel(msGitDir,'worktree-id.json',toJsonDoc({schemaVersion:1,sourceWorktreeId:crypto.randomUUID().toLowerCase()}
 ));});await recoverQualJournalsWithKey(expectedPublicKeyPem,canonicalRoot,await resolveQualificationWorkspace(canonicalRoot));return{canonicalRoot,ws:await resolveQualificationWorkspace(canonicalRoot)}
 ;
}
const prepareQualificationRoot=(rawRoot)=>prepareQualRootWithKey(TRUSTED_KEY_PEM,rawRoot),isValidSigningContextWs=(ws,pkgSha)=>!!(ws&&typeof ws.sourceWorktreeId==='string'&&ws.sourceWorktreeId.length>0&&isPlainObject(ws.sourceCheckout)&&(ws.headOid===null||(typeof ws.headOid==='string'&&HEX_40_RE.test(ws.headOid)))&&isNonRepeatedHex64(pkgSha));
async function capturePreJourneyIdentity(repoRoot,{expectedPackageName=PACKAGE_NAME,expectedPackageVersion=PACKAGE_VERSION,expectedHarnessSha256=HARNESS_SHA256}={}){const{canonicalRoot:cRoot,ws:initialWs}=await prepareQualificationRoot(repoRoot),pkgBytes=readRegularFileNoFollowSync(cRoot,'package.json'),initPkgSha=sha256Hex(pkgBytes),pkg=parseStrictJson(pkgBytes.toString('utf8'),'package.json');
 assert(isValidSigningContextWs(initialWs,initPkgSha)&&isPlainObject(pkg)&&pkg.name===expectedPackageName&&pkg.version===expectedPackageVersion&&readHarnessSha256Sync(cRoot)===expectedHarnessSha256);
 return{canonicalRoot:cRoot,initialWs,initialPackageJsonSha256:initPkgSha,packageName:pkg.name,packageVersion:pkg.version,expectedHarnessSha256};
}
async function emitBoundSigningRequest(preJourney,basePayload){const{canonicalRoot:cRoot,initialWs,initialPackageJsonSha256:initPkgSha,packageName,packageVersion,expectedHarnessSha256:expHSha}=preJourney,txId=assertValidTxIdSync(crypto.randomUUID());
 assert(isValidSigningContextWs(initialWs,initPkgSha));return await withOrderedLocks(initialWs.missionSpecGitDir,qualLocks(txId),async()=>{const lockedWs=readLockedWorkspaceIdentitySync(cRoot,initialWs);
 assert(lockedWs.sourceWorktreeId===initialWs.sourceWorktreeId&&jcs(lockedWs.sourceCheckout)===jcs(initialWs.sourceCheckout)&&lockedWs.headOid===initialWs.headOid);assertWriteCompat(lockedWs);assertNoJournalConflictsSync(lockedWs,QUAL_TARGET,txId);
 const pkgBytes=readRegularFileNoFollowSync(cRoot,'package.json'),pkg=parseStrictJson(pkgBytes.toString('utf8'),'package.json');assert(sha256Hex(pkgBytes)===initPkgSha&&pkg.name===packageName&&pkg.version===packageVersion&&readHarnessSha256Sync(cRoot)===expHSha);
 const bound={...basePayload,sourceWorktreeId:initialWs.sourceWorktreeId,sourceCheckout:initialWs.sourceCheckout,headOid:initialWs.headOid,packageJsonSha256:initPkgSha,packageName,packageVersion},chk=verifyPayload(bound,{allowSynthetic:false});assert(chk.valid,chk.errors.join('; '));return commitQualTargetSync(cRoot,lockedWs,txId,OP_WRITE_REQ,REQUEST_REL,RUNTIME_REL,toJsonDoc(createSigningReq(bound,{harnessScriptSha256:expHSha})));});
}
const mapSeq=async(items,fn,keyFn=(x)=>x)=>{const out={};for(const x of items)out[keyFn(x)]=await fn(x);return out;};
async function runQualificationSuite(){requireTty();assert(FROM_SNAPSHOT===true&&isNonRepeatedHex64(HARNESS_SHA256)&&process.env[ENV_HASH]===HARNESS_SHA256&&EXECUTING_HARNESS_ABS===path.join(SNAPSHOT_DIR,HARNESS_REL));
 readPinnedFd(EXECUTING_HARNESS_ABS,{expectedSha256:HARNESS_SHA256});const pre=await capturePreJourneyIdentity(REPO_ROOT),packTmp=mkTmpDir('ms-pack-',0o700),sameSnap=(a,b,compareMode=true)=>countSnapDiffs(captureFsSnap(a),captureFsSnap(b),{compareMtime:false,compareMode})===0;
 try{const packOut=execFileSync('npm',['pack','--json','--ignore-scripts','--pack-destination',packTmp],{cwd:REPO_ROOT,encoding:'utf8'}).trim();let tgz='';try{tgz=JSON.parse(packOut)?.[0]?.filename?.trim()??'';}catch{tgz=packOut.split(/\r?\n/).pop()?.trim()??'';}
 assert(!!tgz&&!/[/\\]/.test(tgz)&&!tgz.includes('..')&&tgz.endsWith('.tgz'));const packedBytes=readSafeBytes(packTmp,tgz),packageTarballSha256=sha256Hex(packedBytes);unlinkRel(packTmp,tgz);
 const[extractDir,snapDir,prefix]=['ex','snap','inst'].map((s)=>{const d=safeWtPath(packTmp,s);fs.mkdirSync(d,{recursive:false,mode:0o700});fs.chmodSync(d,0o700);return d;});extractAndVerifyTarballFromBuffer(packedBytes,extractDir);
 assert(sameSnap(safePath(extractDir,'package/dist','package'),safePath(REPO_ROOT,'dist')));const snapTgz=safeWtPath(snapDir,tgz);safeWriteBuffer(snapDir,tgz,packedBytes,undefined,0o444);
 execFileSync('npm','install --ignore-scripts --no-save --no-package-lock --no-audit --no-fund --silent --prefix'.split(' ').concat([prefix,snapTgz]),{cwd:prefix,encoding:'utf8'});readPinnedFd(snapTgz,{expectedSha256:packageTarballSha256});
 assert(sameSnap(safePath(extractDir,'package','package'),safePath(prefix,`node_modules/${PACKAGE_NAME}`),false));const installedIdx=safePath(prefix,`node_modules/${PACKAGE_NAME}/dist/index.js`);assert(sha256File(installedIdx)===shaRel(REPO_ROOT,'dist/index.js'));
 const mod=await import(pathToFileURL(installedIdx).href);assert(typeof mod.runCli==='function');activeRunCli=mod.runCli;if(typeof mod.configureAdapterSupervisor==='function')activeCfgSup=mod.configureAdapterSupervisor;if(mod.faultInjector)activeFaultInjector=mod.faultInjector;
 assert(cliData(await cliOk(prefix,['--version']))?.version===PACKAGE_VERSION);const clients=detectClientBuilds(),e2e1RepeatInit=await mapSeq(CLIENTS,runE2e1),e2e2ExistingRepo=await mapSeq(CLIENTS,runE2e2),desktopLookup=await mapSeq(DESKTOP_CLIENTS,runDl1),adapterQualification=await mapSeq(DESKTOP_CLIENTS,runAdapterScenarios),directedHandoffs=await mapSeq(DIRECTED_HANDOFFS,runHandoffMatrix,(s)=>s.id),roundTripA34=await runContinuousRoundTripA34(),reapprovalAndArchiveRecovery=await runReapprovalAndArchiveRecovery(),reqSha=await emitBoundSigningRequest(pre,{schemaVersion:1,executionMode:EXEC_MODE,qualifiedAt:new Date().toISOString(),packageName:pre.packageName,packageVersion:pre.packageVersion,packageTarballSha256,nodeVersion:process.version,os:`${process.platform}-${process.arch}`,clients,journeys:{e2e1RepeatInit,e2e2ExistingRepo,desktopLookup},adapterQualification,directedHandoffs,roundTripA34,reapprovalAndArchiveRecovery});
 process.stderr.write(`[qualify] Wrote unsigned signing request to ${safePath(REPO_ROOT,REQUEST_REL)} (sha256: ${reqSha})\n`);
 }finally{activeRunCli=distRunCli;activeCfgSup=distCfgSup;activeFaultInjector=distFaultInjector;cleanupTmpDirs(packTmp);}
}
const qualLocks=(txId)=>changeTransactionLocks(QUAL_TARGET,txId);
function verifySignedBytes(bundleBytes,expHSha,keyPem=TRUSTED_KEY_PEM){assert(isNonRepeatedHex64(expHSha));const parsed=parseStrictJson(bundleBytes.toString('utf8'),BUNDLE_REL),res=keyPem.trim()===TRUSTED_KEY_PEM.trim()?verifyBundle(parsed,{requireProductionAttestation:true,expectedHarnessScriptSha256:expHSha}):createTestVerifier(keyPem).verifyBundle(parsed,{requireProductionAttestation:true,expectedHarnessScriptSha256:expHSha});assert(res.valid,res.errors.join('; '));return parsed;}
function commitQualTargetSync(r,ws,txId,op,rel,pfx,next,extra={},beforeRetire=null){assertWriteCompat(ws);assertNoJournalConflictsSync(ws,QUAL_TARGET,txId);return runJournaledWriteSync(r,ws,txId,op,QUAL_TARGET,[[rel,next]],pfx,{buildExtra:([e])=>({priorSha256:e.priorSha256,nextSha256:e.nextSha256,...extra}),beforeRetire:(_stg,[s],wSha)=>{assert(wSha===s.entry.nextSha256&&shaRel(r,rel)===s.entry.nextSha256);if(beforeRetire)beforeRetire();}});}
function recoverQualTarget(r,stgDir,journal,rel,pfx,checkNext=null,checkPrior=null){assert(isPlainObject(journal)&&(journal.phase==='prepared'||journal.phase==='committing')&&journal.files===undefined&&Array.isArray(journal.entries)&&journal.entries.length===1);const txId=assertValidTxIdSync(journal.transactionId),[entry]=journal.entries;assert(isPlainObject(entry)&&entry.path===rel&&(journal.priorSha256===null||isValidHex64(journal.priorSha256))&&isValidHex64(journal.nextSha256)&&entry.priorSha256===journal.priorSha256&&entry.nextSha256===journal.nextSha256);recoverJournalEntriesSync(r,stgDir,journal,txId,[rel],pfx,checkNext,checkPrior);}
async function recoverQualJournalsWithKey(keyPem,r,ws){const matchPred=({journal})=>journal.changeId===QUAL_TARGET||isQualJournalOp(journal.operation);await runLockedJournalRecovery(r,ws,QUAL_TARGET,true,matchPred,'Multiple conflicting qualification journals',async()=>{await withOrderedLocks(ws.missionSpecGitDir,qualLocks(crypto.randomUUID()),async()=>{assertWriteCompat(readLockedWorkspaceIdentitySync(r,ws));});},({stgDir,journal})=>{assert(isQualJournalOp(journal.operation));if(journal.operation===OP_APPLY_SIG){const fmt=journal.priorBundleFormat,verifyFor=(h)=>(b)=>verifySignedBytes(b,h,keyPem);assert(isValidHex64(journal.requestSha256)&&(fmt===undefined||fmt==='none'||fmt==='legacy-unsigned'||fmt==='signed'));let checkPrior=null;if(journal.priorSha256===null)assert((fmt===undefined||fmt==='none')&&journal.priorHarnessScriptSha256===null);else if(fmt==='legacy-unsigned'){assert(isValidHex64(journal.priorSha256)&&journal.priorHarnessScriptSha256===null);checkPrior=(b)=>assert(sha256Hex(b)===journal.priorSha256&&isLegacyUnsigned(parseStrictJson(b.toString('utf8'),BUNDLE_REL)));}else{assert((fmt===undefined||fmt==='signed')&&isValidHex64(journal.priorSha256)&&isNonRepeatedHex64(journal.priorHarnessScriptSha256));checkPrior=verifyFor(journal.priorHarnessScriptSha256);}recoverQualTarget(r,stgDir,journal,BUNDLE_REL,QUAL_DIR_REL,verifyFor(readHarnessSha256Sync(r)),checkPrior);if(journal.phase==='committing'&&hasRel(r,REQUEST_REL)&&shaRel(r,REQUEST_REL)===journal.requestSha256)unlinkRel(r,REQUEST_REL);}else recoverQualTarget(r,stgDir,journal,REQUEST_REL,RUNTIME_REL);});}
const recoverQualJournals=(r,ws)=>recoverQualJournalsWithKey(TRUSTED_KEY_PEM,r,ws);
async function applyQualSignatureWithKey(keyPem,realRoot,sigB64,expReqSha){assert(typeof sigB64==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(sigB64.trim()));const trimmed=sigB64.trim(),{canonicalRoot:cRoot,ws}=await prepareQualRootWithKey(keyPem,realRoot),normReq=typeof expReqSha==='string'?expReqSha.trim().toLowerCase():null,targetSha=expReqSha!==undefined?(isValidHex64(normReq)?normReq:fail('Bad request SHA-256.')):shaRel(cRoot,REQUEST_REL),txId=assertValidTxIdSync(crypto.randomUUID());
 return await withOrderedLocks(ws.missionSpecGitDir,qualLocks(txId),async()=>{const lockedWs=readLockedWorkspaceIdentitySync(cRoot,ws);assertWriteCompat(lockedWs);assertNoJournalConflictsSync(lockedWs,QUAL_TARGET,txId);const reqBytes=readSafeBytes(cRoot,REQUEST_REL,RUNTIME_REL),lockedSha=sha256Hex(reqBytes);assert(lockedSha===targetSha);const unsignedReq=parseStrictJson(reqBytes.toString('utf8'),REQUEST_REL),hSha=readHarnessSha256Sync(cRoot);
 assert(isPlainObject(unsignedReq)&&unsignedReq.qualificationAttestation?.harnessScriptSha256===hSha&&isValidSigningContextWs(unsignedReq,unsignedReq.packageJsonSha256)&&unsignedReq.sourceWorktreeId===lockedWs.sourceWorktreeId&&jcs(unsignedReq.sourceCheckout)===jcs(lockedWs.sourceCheckout)&&unsignedReq.headOid===lockedWs.headOid&&shaRel(cRoot,'package.json')===unsignedReq.packageJsonSha256);
 let priorBundleFormat='none',priorHSha=null;if(hasRel(cRoot,BUNDLE_REL,QUAL_DIR_REL)){const priorBytes=readSafeBytes(cRoot,BUNDLE_REL,QUAL_DIR_REL),priorObj=parseStrictJson(priorBytes.toString('utf8'),BUNDLE_REL);assert(isPlainObject(priorObj));if(priorObj.qualificationAttestation!==undefined){priorHSha=priorObj.qualificationAttestation?.harnessScriptSha256;assert(isNonRepeatedHex64(priorHSha));verifySignedBytes(priorBytes,priorHSha,keyPem);priorBundleFormat='signed';}else{assert(isLegacyUnsigned(priorObj)===true);priorBundleFormat='legacy-unsigned';}}
 const signed=keyPem.trim()===TRUSTED_KEY_PEM.trim()?incorporateProdSig(unsignedReq,trimmed,{expectedHarnessScriptSha256:hSha}):createTestVerifier(keyPem).incorporateSignature(unsignedReq,trimmed,{expectedHarnessScriptSha256:hSha}),outSha=commitQualTargetSync(cRoot,lockedWs,txId,OP_APPLY_SIG,BUNDLE_REL,QUAL_DIR_REL,toJsonDoc(signed),{requestSha256:lockedSha,priorBundleFormat,priorHarnessScriptSha256:priorHSha},()=>{assert(shaRel(cRoot,REQUEST_REL,RUNTIME_REL)===lockedSha);unlinkRel(cRoot,REQUEST_REL,RUNTIME_REL);});process.stderr.write(`[qualify] Wrote signed bundle to ${safePath(cRoot,BUNDLE_REL)} (sha256: ${outSha})\n`);return signed;});
}
export function applyExternalQualificationSignature(realRoot,sigB64,expReqSha){return applyQualSignatureWithKey(TRUSTED_KEY_PEM,realRoot,sigB64,expReqSha);}
if(isMainEntry){const cliArgs=process.argv.slice(2),usage=`Usage: node ${HARNESS_REL} [--incorporate-signature <base64> --request-sha256 <64-hex>]`,die=()=>{process.stderr.write(`${usage}\n`);process.exit(2);
 };if(!cliArgs.length)await runQualificationSuite();else if(cliArgs.includes('--incorporate-signature')){let sig,reqSha,ok=true;for(let i=0;i<cliArgs.length;i++)if(cliArgs[i]==='--incorporate-signature'&&sig===undefined)sig=cliArgs[++i];
 else if(cliArgs[i]==='--request-sha256'&&reqSha===undefined)reqSha=cliArgs[++i];else ok=false;if(!ok||!sig?.trim()||!isValidHex64(reqSha?.trim().toLowerCase()))die();await applyExternalQualificationSignature(REPO_ROOT,sig,reqSha);
 }else die();
}
