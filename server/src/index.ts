import {JS_TEMPLATES,galleryIndex} from './js-templates';
import {APP_UI_SOURCE} from './app-ui';
import type {AppLayout} from './app-layout';
import {lookupPublicApis} from './public-apis';
import {handleAiCredRoute,getDeviceAiCredPayload,pendingDeviceAiCredRev,purgeLegacyServerAiCred,readCallerBrowserCred} from './dsh-auth';
import {decodePage,interactivePages} from './interactive';
import {Accounts,Principal,problem,same} from './accounts';
import {Budget,LIMITS} from './budget';
import {zipSync,strToU8} from 'fflate';
import {Spec,defaults,compile,renderPage,templateSpec,ensureVoiceComponentSource} from './compiler';
import {taskSkills} from './skills';
import {Hosted,SERVICE_TEMPLATES} from './hosted';
import {CAPABILITIES} from './capabilities';
import {checkJs,runPlaytest} from './vm-check';
import {lockedRegressionCases,mergeRecordedPlaytest,parsePlaytestSuite} from './playtest';
import benchmarks from '../../examples/benchmarks.generated.json';
import {ModelRouter,AGENT_LIMITS} from './model-router';
import {RelayHub} from './relay';
import {runAgent} from './agent';
import {projectWiki} from './agent-round';
import {validateAgentSdkWrite} from './agent-sdk';
import {AgentFollowUps} from './agent-follow-up';
import {AgentRepairs} from './agent-repair';
import {appendAgentRecovery,type AgentChangeset} from './agent-state';
import {modelWork,textBytes,sanitizeMessages,workWriteReceipt} from './context';
import {cleanupWork,archiveWork} from './work-maintenance';
import {readJSON} from './http';
import type {GreenRingSnapshot} from '../../shared/unified-app/offline-green-ring.mjs';
import protocol from '../../shared/protocol.json';
import {digest,inspectImage,newer} from './ota';
import {DevicePublish,deviceArtifact,deviceSyncSupport,transportOf} from './device-publish';
import {DeviceStateSync} from './device-state-sync';
import {NoteNext,type NoteNextEnv} from './note-next';
import {assertPortableSource,importRoot,portableSpec,validateBackup,validateStudioImport,type ImportLineage} from './studio-import';
import {boundedBody} from './note-next-voice';
import sdk from '../../web/note4-sdk.json';
import {inspectSdkMigration,sdkMigrationCandidate,type SdkMigrationRecord} from './sdk-migration';
import {TargetRoutes} from './target-routes';
import {dualTargetStarter,projectSpec} from './unified-project';
import type {NextBinding} from './next-target';
import {inspectTargetState,type Target} from './target-state';
import {StudioConfirm,confirmToken,studioError} from './studio-confirm';
import {finishHints} from './finish-diagnostic';
import {assertSdkSource,unsupportedSdk} from './sdk-check';
import {bundleProject,diffVirtualProject,editProjectFile,exportVirtualProjectBundle,importVirtualProjectBundle,readProjectFile} from '../../shared/unified-app/virtual-project.mjs';
import {hashProjectFiles,validPlanCase,validateSuggestions,type RevisionNode} from './project-agent';
interface Env extends NoteNextEnv {PLATFORM:any;NEXT_TARGET?:NextBinding;ASSETS:Fetcher;DEV_MODE?:string;API_TOKEN?:string;DEVICE_TOKENS?:string;MODEL_API_KEY?:string;MODEL_BASE_URL?:string;MODEL_NAME?:string;MODEL_THINKING?:string;MODEL_MAX_CONCURRENT?:string;MODEL_ROUTING?:string;MAX_ACCOUNTS?:string;MCP_GRANTS?:string;BOOTSTRAP_TOKEN?:string;APP_SEAL_KEY?:string;SSO_ISSUER?:string;SSO_CLIENT_ID?:string;SSO_KEY_ID?:string;SSO_REDIRECT_URI?:string;SSO_CLIENT_HMAC_SECRET?:string;safeFetch?:typeof fetch;modelFetch?:typeof fetch;hostMetrics?:()=>Promise<any>;modelProbe?:(model:string,transport:string)=>Promise<any>;MODEL_CANDIDATES?:string;MODEL_BACKENDS_JSON?:string}
const enc=new TextEncoder();const id=(p:string)=>p+'_'+crypto.randomUUID();const now=()=>Date.now();const json=(v:any,status=200)=>Response.json(v,{status});const fail=(m:string,status=400):never=>{throw Object.assign(Error(m),{status});};
export default {async fetch(r:Request,e:Env){const u=new URL(r.url);if(u.pathname.startsWith('/api/')||u.pathname==='/mcp')return e.PLATFORM.get(e.PLATFORM.idFromName('single-user-v1')).fetch(r);return e.ASSETS.fetch(r);}} satisfies ExportedHandler<Env>;
export class Platform {
 ctx:DurableObjectState;env:Env;
 inspectSdkMigration=inspectSdkMigration;
 inspectTargetState=(work:{id:string;rev:number;spec:any},target:Target)=>inspectTargetState(new TargetRoutes(this).attach(work),target);
 private noteNext?:NoteNext;
 accounts=new Accounts(this as any);budget=new Budget(this as any);hosted=new Hosted(this);router=new ModelRouter(this);relay=new RelayHub(this);
 listeners=new Map<string,Set<(value:any)=>void>>();
 notify(type:string,value:any){for(const listener of this.listeners.get(type+':'+value.id)??[])listener(value);}
 followUps=new AgentFollowUps(this);
 repairs=new AgentRepairs(this);
 devicePublish=new DevicePublish(this);
 deviceState=new DeviceStateSync(this,this.devicePublish);
 async scheduleAlarm(){
  const service=this.ctx.storage.sql.exec<{n:number|null}>("SELECT MIN(CAST(json_extract(data,'$.next_run_at') AS INTEGER)) AS n FROM records WHERE type='service' AND json_extract(data,'$.state')='published'").toArray()[0]?.n;
  const deadlines=[service,this.followUps.nextCheck()].filter((t):t is number=>typeof t==='number');
  if(deadlines.length)await this.ctx.storage.setAlarm(Math.max(now()+10,Math.min(...deadlines)));
  else await this.ctx.storage.deleteAlarm();
 }
 queueAlarm(){this.ctx.waitUntil(this.scheduleAlarm().catch(error=>console.error('NOTE4_ALARM_SCHEDULE_FAILED',error?.name??'Error')));}
 async alarm(){
  try{await this.hosted.alarm();}
  finally{try{await this.followUps.runDue();}finally{await this.scheduleAlarm();}}
 }
 controllers=new Map<string,AbortController>();
 lastSeen=new Map<string,number>();
 constructor(ctx:any,env:Env){this.ctx=ctx;this.env=env;ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS records (type TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(type,id)); CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY,data BLOB NOT NULL);');try{ctx.storage.sql.exec("DELETE FROM records WHERE type IN ('rate','ratelimit')");}catch{}purgeLegacyServerAiCred(this);this.budget.initialize();for(const t of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM records WHERE type='task' AND json_extract(data,'$.state') IN ('queued','running')").toArray().map(x=>JSON.parse(x.data))){t.state='paused';t.agent_state??={round:t.model_calls??0,recovery:[]};appendAgentRecovery(t.agent_state,'interrupted',t.model_calls??0,'SERVICE_RESTART');this.recoverChangeset(t);t.error='Service restarted; checkpoint retained, resume explicitly';this.put('task',t);}for(const run of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM records WHERE type='service_run' AND json_extract(data,'$.state') IN ('queued','running')").toArray().map(x=>JSON.parse(x.data))){const unknown=run.effects?.some((x:any)=>['attempting','unknown'].includes(x.state));run.state=unknown?'unknown':'failed';run.error='Service restarted; no execution replay';run.finished_at=now();this.put('service_run',run);if(unknown){const service=this.get('service',run.service_id);if(service){service.state='paused';service.next_run_at=null;service.last_error='External effect unknown after restart';this.put('service',service);}}}for(const charge of this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM records WHERE type='charge' AND json_extract(data,'$.state')='reserved'").toArray().map(x=>JSON.parse(x.data))){const task=this.get('task',charge.id);this.budget.settle(charge.id,Math.min(charge.credits,task?Math.ceil((task.tokens??0)/1000):0));}if(this.followUps.nextCheck()!=null)this.queueAlarm();}
 recoverChangeset(task:any){
  const pending=task.agent_state.changeset;
  if(pending?.status!=='checking')return;
  const revision=this.get('revision',task.work_id+':'+(pending.base_rev+1));
  if(revision?.agent_change?.task_id!==task.id){pending.status='rejected';return;}
  const saved=revision.agent_change.manifest as AgentChangeset;
  task.agent_state.changeset=saved;
  task.agent_state.checkpoint={revision:saved.revision,at:Date.now()};
  if(saved.status==='applied')task.applied_changeset=saved;
  else delete task.applied_changeset;
 }
 get(type:string,id:string):any{return this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM records WHERE type=? AND id=?',type,id).toArray().map(x=>JSON.parse(x.data))[0];}
 all(type:string):any[]{return this.ctx.storage.sql.exec<{data:string}>('SELECT data FROM records WHERE type=? ORDER BY rowid',type).toArray().map(x=>JSON.parse(x.data));}
 put(type:string,v:any,key=v.id){const text=this.budget.checkRecord(type,v,key);this.ctx.storage.sql.exec('INSERT INTO records(type,id,data) VALUES(?,?,?) ON CONFLICT(type,id) DO UPDATE SET data=excluded.data',type,key,text);if(type==='receipt'||type==='operation'){const max=type==='receipt'?protocol.max_receipts_per_device:protocol.max_operations_per_device;const rows=this.byDevice(type,v.device_id).filter(x=>x.device_id===v.device_id);for(const old of rows.slice(0,Math.max(0,rows.length-max))){if(type==='receipt'||protocol.terminal_states.includes(old.state))this.ctx.storage.sql.exec('DELETE FROM records WHERE type=? AND id=?',type,old.id);}}this.notify(type,v);return v;}
 byDevice(type:string,device:string):any[]{return this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM records WHERE type=? AND json_extract(data,'$.device_id')=? ORDER BY rowid",type,device).toArray().map(x=>JSON.parse(x.data));}
 owned(type:string,owner:string):any[]{return this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM records WHERE type=? AND json_extract(data,'$.owner')=?",type,owner).toArray().map(x=>JSON.parse(x.data));}
 isDev(r:Request){return this.env.DEV_MODE==='true'&&['localhost','127.0.0.1','[::1]'].includes(new URL(r.url).hostname);}
 async principal(r:Request):Promise<Principal>{const user=await this.accounts.principal(r);if(user)return user;const token=r.headers.get('Authorization')?.replace(/^Bearer /,'');if(this.isDev(r)&&!token)return {id:'dev-user',works:null as string[]|null,role:'admin' as const};if(this.env.API_TOKEN&&token&&same(token,this.env.API_TOKEN))return {id:'owner',works:null as string[]|null,role:'admin' as const};const grants=JSON.parse(this.env.MCP_GRANTS||'{}');const g=token&&Object.hasOwn(grants,token)?grants[token]:null;if(g&&!g.revoked&&typeof g.owner==='string'&&g.owner&&Array.isArray(g.works))return {id:g.owner,works:g.works as string[],role:'external' as const};return fail('Unauthorized',401);}
 async device(r:Request){const token=r.headers.get('Authorization')?.replace(/^Bearer /,'')||'';if(this.isDev(r)&&/^dev-device:[a-zA-Z0-9_-]{1,80}$/.test(token))return token.slice(11);const saved=token?this.get('credential',await digest(enc.encode(token))):null;const devMap=JSON.parse(this.env.DEVICE_TOKENS||'{}');const device=saved?.device_id??(token&&Object.hasOwn(devMap,token)?devMap[token]:undefined);if(typeof device!=='string'||!device)fail('Device authentication required',401);return device;}
 work(uid:string,wid:string,scope:string[]|null=null){const w=this.get('work',wid);if(!w||w.owner!==uid||(scope&&!scope.includes(wid)))fail('Work unavailable',403);return new TargetRoutes(this).attach(w);}
 async getProjectWiki(w:any,round?:number,persist=true){
  const prior=this.get('project_wiki',w.id)?.wiki;
  const priorFiles=prior&&prior.revision!==w.rev?this.get('revision',w.id+':'+prior.revision)?.spec.js?.files:w.spec.js?.files;
  const wiki=await projectWiki(w,prior,round,priorFiles,this.inspectTargetState);
  const latest=this.get('work',w.id);
  if(persist&&wiki&&wiki!==prior&&latest?.rev===w.rev&&latest.last_green_rev===w.last_green_rev){
   this.put('project_wiki',{id:w.id,owner:w.owner,wiki});
  }
  return wiki;
 }
 async recordProjectGate(uid:string,wid:string,rev:number,scope:string[]|null,status:RevisionNode['gate_status'],summary:string,verification:string,suggestions?:string[]){
  const w=this.work(uid,wid,scope);
  if(w.rev!==rev)fail('Revision conflict (current_rev='+w.rev+')',409);
  const files_hash=await hashProjectFiles(w.spec.js);
  const latest=this.work(uid,wid,scope);
  if(latest.rev!==rev)fail('Revision conflict (current_rev='+latest.rev+')',409);
  const node:RevisionNode={rev,parent_rev:rev>1?rev-1:null,summary:summary.slice(0,240),files_hash,gate_status:status,playtest_summary:verification.slice(0,500),created_at:now(),...(status==='green'&&suggestions?{next_suggestions:validateSuggestions(suggestions)}:{})};
  return this.ctx.storage.transactionSync(()=>{
   const key=wid+':'+rev+':'+status;
   const existing=this.get('revision_gate',key);
   if(existing)return existing;
   const saved=this.put('revision_gate',{...node,id:key,owner:uid,work_id:wid});
   if(status==='green')this.put('work',{...latest,last_green_rev:rev});
   return saved;
  });
 }
 save(uid:string,spec:any,wid?:string,base?:number,scope:string[]|null=null,agentChange?:{task_id:string;manifest:AgentChangeset;onCommit?:(revision:number)=>void},lineage?:ImportLineage,migration?:SdkMigrationRecord,unifiedWrite=false){const previous=wid?this.work(uid,wid,scope):undefined;if(previous?.spec.unified_project||spec?.unified_project!==undefined){if(scope||!unifiedWrite&&!lineage)studioError(403,'FORBIDDEN','Use the owner unified-project write path');if(previous?.spec.unified_project&&!spec?.unified_project)studioError(400,'INVALID_REQUEST','Cannot silently remove the unified model');spec=projectSpec(spec,previous?.spec);}spec=Spec.parse(spec);let w;let layoutContext:Record<string,unknown>|undefined;if(wid){w=this.work(uid,wid,scope);if(w.archived)fail('作品已归档，请先恢复',409);if(w.rev!==base)fail('Revision conflict (current_rev='+w.rev+')',409);const context=this.get('work_context',w.id);if(context?.layout_rev===w.rev&&spec.kind==='js'&&w.spec.kind==='js'&&JSON.stringify(w.spec.js)===JSON.stringify(spec.js))layoutContext=context;}else {if(scope)fail('Scoped grant cannot create works',403);if(this.owned('work',uid).filter(w=>!w.archived).length>=LIMITS.works_per_user)fail('作品数量已达上限',429);w={id:id('w'),owner:uid,rev:0,...(lineage?{lineage}:{})};}w={...w,rev:w.rev+1,spec,...(migration?{sdk_migration:migration}:{}),updated_at:now()};this.budget.checkStorage(uid,enc.encode(JSON.stringify(w)).length*2);this.ctx.storage.transactionSync(()=>{this.put('work',w);if(layoutContext)this.put('work_context',{...layoutContext,layout_rev:w.rev});this.put('revision',{...w,id:w.id+':'+w.rev,work_id:w.id,...(agentChange?{agent_change:{task_id:agentChange.task_id,manifest:agentChange.manifest}}:{})});agentChange?.onCommit?.(w.rev);});if(wid&&this.followUps.replace(uid,w.id))this.queueAlarm();return w;}
 build(uid:string,wid:string,base:number,scope:string[]|null=null){
  const w=this.work(uid,wid,scope);if(w.rev!==base)fail('Revision conflict',409);
  const prior=this.owned('build',uid).find(x=>x.work_id===wid&&x.rev===base);if(prior)return prior;
  const build_id=id('b');this.budget.reserve(uid,build_id,LIMITS.build_cost,'build');
  try{const c=compile(w.spec,build_id);this.budget.checkStorage(uid,c.bytes.length+4096);const b={id:build_id,build_id,owner:uid,work_id:wid,rev:w.rev,manifest:c.manifest,checks:c.checks,byte_length:c.bytes.length,artifact_url:'/api/builds/'+build_id+'/artifact',created_at:now()};
   this.ctx.storage.transactionSync(()=>{this.ctx.storage.sql.exec('INSERT INTO blobs VALUES(?,?)',build_id,c.bytes);this.put('build',b);this.budget.settle(build_id,LIMITS.build_cost);});return b;
  }catch(e){this.budget.settle(build_id,0);throw e;}
 }
 async fetch(r:Request):Promise<Response>{let response:Response;try{response=await this.route(r);}catch(e:any){const isZod=e?.name==='ZodError';const status=e?.status??(isZod?400:500);const msg=e?.status?e.message:isZod?'Invalid spec: '+(e.issues??[]).slice(0,3).map((i:any)=>i.path.join('.')+' '+i.message).join('; '):'Internal server error';if((!e?.status&&!isZod)||new URL(r.url).pathname.startsWith('/api/device/'))console.error('NOTE4_ERR',new URL(r.url).pathname,status,e?.stack??e?.message);const hints=finishHints(e);const v40=/^\/api\/(?:target-imports(?:\/|$)|works\/[^/]+\/targets(?:\/|$)|devices\/[^/]+\/target-publish(?:\/|$)|builds\/bt_)/.test(new URL(r.url).pathname);const v35=v40||/^\/api\/(?:project-bundles|import)(?:\/|$)|^\/api\/works\/[^/]+\/sdk-migration(?:\/|$)/.test(new URL(r.url).pathname);response=json({...(v40&&e?.preflight?{preflight:e.preflight}:{}),...(v40&&e?.snapshot?{snapshot:e.snapshot}:{}),...(v40&&e?.checks?{checks:e.checks}:{}),...(e?.current_rev!==undefined?{current_rev:e.current_rev}:{}),...(hints.length?{fix_hints:hints}:{}),retryable:status>=500||[408,429].includes(status),error:msg,code:e?.code??(status===409?'REV_CONFLICT':status===401?(v35?'AUTH_REQUIRED':'UNAUTHORIZED'):status===403&&v35?'FORBIDDEN':status===404&&v35?'NOT_FOUND':status>=500?'INTERNAL_ERROR':'INVALID_REQUEST')},status);}const pn=new URL(r.url).pathname;if(pn.startsWith('/api/invoke/')||pn.startsWith('/api/relay/')){response.headers.set('Access-Control-Allow-Origin','*');response.headers.set('Vary','Origin');}return response;}
 async route(r:Request):Promise<Response>{const u=new URL(r.url),p=u.pathname.split('/').filter(Boolean),method=r.method;const body=async()=>{if(Number(r.headers.get('content-length'))>1500000)fail('Body too large',413);return readJSON(r,1500000);};
 if(u.pathname.startsWith('/api/note-next/'))return (await (this.noteNext??=new NoteNext(this)).route(r))!;
 const accountResponse=await this.accounts.route(r);if(accountResponse)return accountResponse;
 if(p[1]!=='invoke'&&p[1]!=='relay')this.accounts.checkOrigin(r);
 const relayPublic=await this.relay.publicRoute(r);if(relayPublic)return relayPublic;
 if(p[1]==='config')return json({dev_mode:this.isDev(r),model:this.router.publicDescribe(),deployment:'local-or-configured-worker',templates:['runner@1.0.0','cards@1.0.0'],defaults:{runner:defaults(),cards:defaults('cards')}});
 if(p[1]==='device'&&p[2]==='register'&&method==='POST'){const b=await body();if(typeof b.device_id!=='string'||typeof b.enrollment_code!=='string'||typeof b.device_token!=='string'||b.device_token.length<32||b.device_token.length>256)fail('Invalid registration');const credentialId=await digest(enc.encode(b.device_token)),existing=this.get('credential',credentialId);if(existing?.device_id===b.device_id)return json({registered:true,device_id:b.device_id});if(existing)fail('Device credential already assigned',409);const enrollment=this.get('enrollment',b.device_id);if(!enrollment||enrollment.used||enrollment.expires_at<now()||(enrollment.attempts??0)>=8)fail('Enrollment invalid or expired',403);enrollment.attempts=(enrollment.attempts??0)+1;this.put('enrollment',enrollment);if(enrollment.code_hash!==await digest(enc.encode(b.enrollment_code)))fail('Enrollment invalid or expired',403);if(this.all('credential').some(c=>c.device_id===b.device_id)||this.get('device',b.device_id))fail('Device already registered',409);this.ctx.storage.transactionSync(()=>{this.put('credential',{id:credentialId,device_id:b.device_id,created_at:now()});enrollment.used=true;delete enrollment.code_hash;this.put('enrollment',enrollment);});return json({registered:true,device_id:b.device_id});}
 if(p[1]==='device'){const did=await this.device(r);let d=this.get('device',did);if(p[2]==='hello'&&method==='POST'){const b=await body();if(!b.boot_id||typeof b.boot_id!=='string'||b.boot_id.length>128)fail('boot_id required');const epoch=b.connection_epoch??0;if(!Number.isSafeInteger(epoch)||epoch<0)fail('Invalid connection_epoch');if(d?.boot_id===b.boot_id&&epoch<(d.connection_epoch??0))fail('Stale connection epoch',409);if(d?.boot_id!==b.boot_id&&d?.retired_boots?.includes(b.boot_id))fail('Retired boot',409);let observed=d?.observed?.boot_id===b.boot_id?d.observed:null;if(b.observed!==undefined){const o=b.observed;if(!o||!protocol.runtime_states.includes(o.state)||typeof o.build_id!=='string'||o.build_id.length>128||typeof o.run_id!=='string'||o.run_id.length>128||!Number.isSafeInteger(o.tick)||o.tick<0)fail('Invalid observed runtime');observed={build_id:o.build_id,run_id:o.run_id,state:o.state,tick:o.tick,...(Number.isSafeInteger(o.page)&&o.page>=0&&o.page<8?{page:o.page}:{}),boot_id:b.boot_id,connection_epoch:epoch,at:now(),source:'device-observation'};}const retired=d?.boot_id&&d.boot_id!==b.boot_id?[...(d.retired_boots??[]),d.boot_id].slice(-16):d?.retired_boots??[];d={...d,id:did,boot_id:b.boot_id,connection_epoch:epoch,retired_boots:retired,observed,readiness:b.readiness??d?.readiness??null,firmware:b.firmware??d?.firmware??null,capabilities:b.capabilities??d?.capabilities??[],simulated:this.env.DEV_MODE==='true'&&b.simulated===true,last_seen:now(),sync_minutes:Number.isSafeInteger(b.sync_minutes)&&b.sync_minutes>=0&&b.sync_minutes<=1440?b.sync_minutes:d?.sync_minutes};d.v34_simulator=d.simulated&&this.isDev(r)&&r.headers.get('Authorization')==='Bearer dev-device:'+did;if(d.v34_simulator&&b.simulated_transport==='usb')d.transport='usb';if(!d.owner&&(!d.pair_expires||d.pair_expires<now())){d.pair_code=String(crypto.getRandomValues(new Uint32Array(1))[0]%900000+100000);d.pair_expires=now()+600000;d.pair_attempts=0;}if(d.cred_clear_rev>0){const reported=Math.max(Number(b.readiness?.telemetry?.ai_cred_rev??0)||0,Number(d.observed?.ai_cred_rev??0)||0);if(reported>=d.cred_clear_rev)delete d.cred_clear_rev;}this.put('device',d);const ai_cred_rev=pendingDeviceAiCredRev(did,d.owner,d.cred_clear_rev??0);return json({server_time_ms:now(),device_id:did,pair_code:d.owner?null:d.pair_code,pair_expires:d.pair_expires,bound:!!d.owner,ai_cred_rev});}if(!d)fail('hello required',409);if(p[2]==='state-sync')return this.deviceState.exchange(r,d,'wifi');
 if(p[2]==='ai-cred'&&method==='GET')return json(await getDeviceAiCredPayload(this,d.owner,did,d.cred_clear_rev??0));
 if(p[2]==='ota-status'){const op=this.get('operation',u.searchParams.get('command_id')??'');if(!op||op.device_id!==did||op.op!=='ota')fail('OTA unavailable',404);return json({state:op.state,cancel_requested:!!op.cancel_requested});}
 if(p[2]==='next'){const boot=u.searchParams.get('boot_id');if(boot&&boot!==d.boot_id)fail('hello required for new boot',409);this.lastSeen.set(did,now());if(now()-d.last_seen>=protocol.heartbeat_write_ms){d.last_seen=now();this.put('device',d);}const pending=this.byDevice('operation',did).find(o=>o.device_id===did&&o.transport!=='usb'&&!protocol.terminal_states.includes(o.state)&&!(o.op==='ota'&&['rebooting','ready'].includes(o.state)));return json({poll_after_ms:pending?protocol.poll_active_ms:protocol.poll_idle_ms,command:pending?{...pending,artifact_url:pending.artifact_url?u.origin+pending.artifact_url:undefined,...(pending.release?{release:{...pending.release,url:u.origin+pending.release.url}}:{})}:null});}
 if(p[2]==='receipts'&&method==='POST'){const b=await body();if(JSON.stringify(b.detail??'').length>2048)fail('Receipt detail too large');const op=this.get('operation',b.command_id);if(!op||op.device_id!==did||(op.build_id||null)!==(b.build_id||null)||op.run_id!==b.run_id)fail('Receipt identity mismatch');if(op.op==='ota')return this.otaReceipt(d,op,b);if(!protocol.work_receipt_states.includes(b.state))fail('Unknown state');const newest=this.byDevice('operation',did).filter(x=>x.device_id===did&&(op.scope==='audio'?x.scope==='audio':x.scope!=='audio')).at(-1);const stageOrder=protocol.work_stages;const terminal=['stopped','failed','cancelled','completed','duplicate'];const staleStage=(terminal.includes(op.state)&&b.state!==op.state)||(stageOrder.includes(b.state)&&stageOrder.indexOf(b.state)<stageOrder.indexOf(op.state));const wrongPublish=op.publish_id&&(op.owner!==d.owner||op.transport!=='wifi'||(['staged','activating','running','completed'].includes(b.state)&&b.sha256!==op.publish_manifest.sha256));const late=wrongPublish||staleStage||b.boot_id!==d.boot_id||Number(b.connection_epoch??0)<Number(d.connection_epoch??0)||newest?.command_id!==b.command_id;this.put('receipt',{...b,id:id('receipt'),device_id:did,received_at:now(),late});if(!late){if(op.publish_id)this.devicePublish.observe(op,'wifi',b);const order=protocol.work_stages;if(['failed','cancelled','stopped','completed','duplicate'].includes(b.state)||order.indexOf(b.state)>=order.indexOf(op.state)){op.state=b.state;op.detail=b.detail;op.updated_at=now();this.put('operation',op,op.command_id);}d.last_seen=now();if(op.scope==='audio')d.audio_report={...b,at:now()};else d.last_report={...b,at:now()};if(b.state==='running'&&op.scope!=='audio')d.active_run={build_id:b.build_id,run_id:b.run_id,reported_at:now()};if(['stopped','completed'].includes(b.state)&&op.scope!=='audio')d.active_run=null;this.put('device',d);}return json({accepted:true,late});}fail('Unknown device route',404);}
 if(p[1]==='builds'&&p[2]?.startsWith('bt_')&&p[3]==='artifact'&&p.length===4&&['GET','HEAD'].includes(method))return new TargetRoutes(this).artifact(r,p[2],()=>this.principal(r));
 if(p[1]==='builds'&&p[3]==='artifact'){const b=this.get('build',p[2]);if(!b)fail('Build missing',404);try{const did=await this.device(r);if(!this.byDevice('operation',did).some(o=>o.device_id===did&&o.build_id===b.id&&o.owner===this.get('device',did)?.owner))fail('Not assigned',403);}catch(e:any){const a=await this.principal(r);this.work(a.id,b.work_id,a.works);}const bytes=this.ctx.storage.sql.exec<{data:ArrayBuffer}>('SELECT data FROM blobs WHERE id=?',b.id).one().data;return deviceArtifact(r,bytes);}
 if(p[1]==='releases'&&p[3]==='artifact'){const release=this.get('release',p[2]);if(!release)fail('Release missing',404);let permitted=false;try{const did=await this.device(r);permitted=this.byDevice('operation',did).some(o=>o.device_id===did&&o.op==='ota'&&o.release_id===release.id&&o.owner===this.get('device',did)?.owner&&!['cancelled','failed','rolled_back'].includes(o.state));}catch{}if(!permitted){const a=await this.principal(r);if(a.works||release.owner!==a.id)fail('Release unavailable',403);}let part=0;const stream=new ReadableStream({pull:controller=>{if(part>=release.parts){controller.close();return;}const bytes=this.ctx.storage.sql.exec<{data:ArrayBuffer}>('SELECT data FROM blobs WHERE id=?',release.id+':'+part++).one().data;controller.enqueue(new Uint8Array(bytes));}});return new Response(stream,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(release.byte_length)}});}
 if(p[1]==='invoke'&&method==='OPTIONS')return new Response(null,{status:204,headers:{'Access-Control-Allow-Methods':'POST, GET','Access-Control-Allow-Headers':'Authorization, Content-Type, Idempotency-Key','Access-Control-Max-Age':'600'}});
 if(p[1]==='invoke'&&['POST','GET'].includes(method)){const token=r.headers.get('Authorization')?.replace(/^Bearer /,'');const grant=token?this.get('invoke_token',await digest(enc.encode(token))):null;if(!grant||grant.revoked||grant.service_id!==p[2]||this.get('user',grant.owner)?.disabled)fail('Invocation unauthorized',401);this.accounts.rate('invoke:'+grant.id,30);
 if(method==='GET'){const run=this.get('service_run',p[4]);if(p[3]!=='runs'||!run||run.owner!==grant.owner||run.service_id!==grant.service_id)fail('Run unavailable',403);return json(run);}
 const b=await body();const requestId=r.headers.get('Idempotency-Key')??b.request_id;if(typeof requestId!=='string'||requestId.length>128)fail('Idempotency-Key required');const run=await this.hosted.start(grant.owner,grant.service_id,b.input??{},requestId);if(r.headers.get('Prefer')==='respond-async')return json(run,202);const final=await this.hosted.wait(run,r.signal);if(final.result_pruned)return json({state:final.state,run_id:final.id,error:'已执行，结果已清理；不会重发'},410);if(final.state!=='completed')return json({run_id:final.id,state:final.state,error:final.error},final.state==='unknown'?409:422);return new Response([204,205,304].includes(final.result.status)?null:JSON.stringify(final.result.body),{status:final.result.status,headers:{'Content-Type':'application/json','X-Note4-Run':final.id,'Access-Control-Expose-Headers':'X-Note4-Run'}});}

 const auth=await this.principal(r);const uid=auth.id;if(typeof uid!=='string'||!uid)fail('Unauthorized',401);this.accounts.rate('api:'+uid,LIMITS.request_per_minute);this.accounts.rate('api:platform',LIMITS.request_platform_per_minute);
 if(p[1]==='devices'&&p[3]==='green-ring'){
  if(auth.works)fail('Device operations not in work grant',403);
  const d=this.get('device',p[2]);if(!d||d.owner!==uid)fail('Device unavailable',403);
  if(p.length===4&&method==='GET'){
   const snapshot:GreenRingSnapshot={source:'device',device_id:d.id,supported:false,reason:'firmware_unsupported'};
   return json(snapshot);
  }
  if(p.length===5&&p[4]==='switch'&&method==='POST')problem('Offline green ring is not supported by this firmware',409,'GREEN_RING_UNSUPPORTED');
  fail('Not found',404);
 }
 if(p[1]==='admin'&&p[2]==='metrics'){if(auth.role!=='admin')fail('Admin required',403);if(!this.env.hostMetrics)fail('Host metrics unavailable',501);return json({...await this.env.hostMetrics!(),model_active:this.router.active,model_queued:this.router.queue.length,subscriptions:[...this.listeners.values()].reduce((n,set)=>n+set.size,0)});}
 if(p[1]==='capabilities')return json({...CAPABILITIES,v40:await new TargetRoutes(this).capabilities(),service_templates:SERVICE_TEMPLATES});
 if(p[1]==='target-imports')return new TargetRoutes(this).importRoute(r,u,p,auth,body);
 if(p[1]==='devices'&&p[3]==='target-publish')return new TargetRoutes(this).publishRoute(r,p,auth,body);
 if(p[1]==='admin'&&p[2]==='model-runtime'&&method==='POST'){if(auth.role!=='admin')fail('Admin required',403);const b=await body();if(b.clear){this.ctx.storage.sql.exec("DELETE FROM records WHERE type='model_runtime' AND id='default'");this.router.resetHealth();return json({...this.router.describe(),status:this.router.configured()?'CONFIGURED':'UNCONFIGURED'});}const base_url=String(b.base_url??'').trim().replace(/\/+$/,''),model=String(b.model??'').trim(),existing=this.get('model_runtime','default'),api_key=String(b.api_key??'').trim()||existing?.api_key||'';if(!/^https?:\/\/.+/.test(base_url)||base_url.length>256)fail('请填写有效的 Base URL（如 https://api.deepseek.com/v1）');if(base_url.startsWith('http://')&&this.env.DEV_MODE!=='true')fail('线上环境需使用 https:// 地址');if(!model||model.length>120)fail('请填写模型名称');if(!api_key||api_key.length>512)fail('请填写 API Key');if(b.probe){const endpoint=base_url.endsWith('/chat/completions')?base_url:base_url+'/chat/completions';const doFetch=base_url.startsWith('http://')?fetch:(this.env.modelFetch??fetch);const res=await doFetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+api_key,'Content-Type':'application/json','User-Agent':'NOTE4-Platform/2.0.0'},body:JSON.stringify({model,messages:[{role:'user',content:'Reply OK'}],max_tokens:16,temperature:0}),signal:AbortSignal.timeout(15000)});if(!res.ok){const err:any=await readJSON(res,8192).catch(()=>({}));fail('模型连通测试失败（HTTP '+res.status+'）：'+String(err.error?.message??err.message??'请核对地址、Key 与模型名').slice(0,200),502);}}this.put('model_runtime',{id:'default',base_url,api_key,model,updated_at:now()});this.router.resetHealth();return json({...this.router.describe(),status:this.router.configured()?'CONFIGURED':'UNCONFIGURED'});}
 if(p[1]==='admin'&&p[2]==='models'){if(auth.role!=='admin')fail('Admin required',403);if(p[3]==='probe'&&method==='POST'){const b=await body();if(b.transport){if(!['native','curl-h1','curl-h2'].includes(b.transport)||!this.env.modelProbe)fail('Unsupported diagnostic',400);await this.router.slot();try{return json(await this.env.modelProbe!(String(b.model),b.transport));}finally{this.router.release();}}const tgt=this.router.adminTarget(typeof b.model==='string'?b.model:undefined);if(!tgt.base||!tgt.key)fail('Model backend not configured',400);const endpoint=tgt.base.endsWith('/chat/completions')?tgt.base:tgt.base+'/chat/completions';const response=await (tgt.base.startsWith('http://')?fetch:(this.env.modelFetch??fetch))(endpoint,{method:'POST',headers:{Authorization:'Bearer '+tgt.key,'Content-Type':'application/json','User-Agent':'NOTE4-Platform/2.0.0'},body:JSON.stringify({model:String(b.model).slice(0,120),messages:[{role:'user',content:'Return the JSON {"ok":true}'}],max_tokens:64,temperature:0}),signal:AbortSignal.timeout(15000)});const data:any=await response.json();return json({status:response.status,model:data.model,content:data.choices?.[0]?.message?.content,error:String(data.error?.message??data.message??'').replace(/sk-[a-zA-Z0-9_-]+/g,'[redacted]').slice(0,300)});}if(p[3]==='discover'){const tgt=this.router.adminTarget();if(!tgt.base||!tgt.key)fail('Model backend not configured',400);const response=await (tgt.base.startsWith('http://')?fetch:(this.env.modelFetch??fetch))(tgt.base.replace(/\/chat\/completions$/,'')+'/models',{headers:{Authorization:'Bearer '+tgt.key},signal:AbortSignal.timeout(15000)});if(!response.ok)fail('Model list HTTP '+response.status,502);const data:any=await readJSON(response,262144);return json({models:(data.data??[]).map((x:any)=>({id:x.id}))});}if(method==='GET')return json(this.router.describe());const b=await body();if(!Array.isArray(b.backends)||b.backends.length>12)fail('Invalid model list');const existingBackends=new Map((this.get('model_config','auto')?.backends??[]).map((x:any)=>[x.id,x]));const seenIds=new Set<string>();const backends=b.backends.map((x:any)=>{if(typeof x.id!=='string'||!/^[-a-zA-Z0-9_]{1,64}$/.test(x.id)||typeof x.model!=='string'||!x.model.trim()||x.model.length>120||!Number.isInteger(x.context_tokens)||x.context_tokens<8192||x.context_tokens>1048576||!Number.isInteger(x.max_output_tokens)||x.max_output_tokens<256||x.max_output_tokens>x.context_tokens)fail('Invalid model capability');if(seenIds.has(x.id))fail('Duplicate backend id');seenIds.add(x.id);const prev:any=existingBackends.get(x.id);let base_url:string|undefined;if(typeof x.base_url==='string'&&x.base_url.trim()){const raw=x.base_url.trim();if(raw.length>256||/\s/.test(raw))fail('Invalid backend base_url');let parsed:URL;try{parsed=new URL(raw);}catch{return fail('Invalid backend base_url');}if(!['https:','http:'].includes(parsed.protocol)||parsed.username||parsed.password||(parsed.protocol==='http:'&&this.env.DEV_MODE!=='true'))fail('Invalid backend base_url');base_url=parsed.toString().replace(/\/+$/,'');}const api_key=x.clear_api_key===true?undefined:(typeof x.api_key==='string'&&x.api_key.trim()?x.api_key.trim().slice(0,512):prev?.api_key);return {id:x.id,model:x.model.trim(),context_tokens:x.context_tokens,max_output_tokens:x.max_output_tokens,enabled:x.enabled!==false,thinking:x.thinking==='disabled'?'disabled':'omit',...(base_url?{base_url}:{}),...(api_key?{api_key}:{})};});this.put('model_config',{id:'auto',backends});this.router.resetHealth();return json(this.router.describe());}
 if(p[1]==='usb'){
  if(auth.works)fail('USB requires owner session',403);const b=await body();
  if(p[2]==='wifi'&&method==='POST'){const identity=b.identity;if(!identity||typeof identity.token!=='string'||!/^[a-f0-9]{64}$/.test(identity.token))fail('Invalid USB identity');const hashed=await digest(enc.encode(identity.token));if(identity.device_id!=='usb-'+hashed.slice(0,32))fail('USB identity mismatch');const d=this.get('device',identity.device_id);if(!d||d.owner!==auth.id)fail('Device unavailable',403);if(d.cred_clear_rev>0&&b.cred_cleared!==true)fail('Device voice credential clear required before WiFi provisioning',409);const bytes=crypto.getRandomValues(new Uint8Array(32));const device_token=[...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');this.ctx.storage.transactionSync(()=>{for(const old of this.all('credential').filter(c=>c.device_id===d.id))this.ctx.storage.sql.exec('DELETE FROM records WHERE type=? AND id=?','credential',old.id);});this.put('credential',{id:await digest(enc.encode(device_token)),device_id:d.id,created_at:now()});d.wifi=true;d.transport='wifi';delete d.cred_clear_rev;this.put('device',d);return json({device_id:d.id,device_token,base_url:u.origin});}
  if(p[2]==='attach'&&method==='POST'){const identity=b.identity;if(!identity||typeof identity.token!=='string'||!/^[a-f0-9]{64}$/.test(identity.token))fail('Invalid USB identity');const hashed=await digest(enc.encode(identity.token));if(identity.device_id!=='usb-'+hashed.slice(0,32))fail('USB identity mismatch');const prior=this.get('device',identity.device_id);if(prior?.owner&&prior.owner!==auth.id)fail('Device belongs to another account; unbind first',403);if(!prior?.owner&&this.owned('device',auth.id).length>=LIMITS.devices_per_user)fail('Device quota',429);const clearRev=prior?.cred_clear_rev??0;const needsCredClear=clearRev>0&&!(b.status?.ai_cred_kind==='none'||Number(b.status?.ai_cred_rev??0)>=clearRev);const keepClearPending=needsCredClear&&b.status?.ai_cred_kind!==undefined;const d:any={...prior,id:identity.device_id,owner:auth.id,transport:'usb',...(prior?.owner?{}:{wifi:false}),boot_id:identity.boot_id,firmware:{version:b.status?.firmware,model:protocol.device_model,layout:protocol.partition_layout,abi:1},capabilities:['motion4','static16','buttons','ultrasonic-events',...(b.status?.interactive_abi===2?['interactive2']:[]),...(b.status?.nfc_ready?['nfc-field']:[])],last_seen:now(),observed:{...b.status,at:now(),source:'usb-device-observation'},simulated:false};if(keepClearPending)d.cred_clear_rev=clearRev;else delete d.cred_clear_rev;this.ctx.storage.transactionSync(()=>{this.put('credential',{id:hashed,device_id:d.id,created_at:now()});this.put('device',d);});return json(needsCredClear?{...d,cred_clear_rev:clearRev}:d);}
  if(p[2]==='observed'&&method==='POST'){const d=this.get('device',b.device_id);if(!d||d.owner!==auth.id||d.transport!=='usb')fail('Device unavailable',403);const op=this.get('operation',b.command_id);if(!op||op.owner!==auth.id||op.device_id!==d.id)fail('Operation unavailable',403);if(op.publish_id)return this.devicePublish.observeUsb(d,op,b);if(b.error){op.state='failed';op.error=String(b.error).slice(0,300);}else{if(!b.status||b.status.build_id!==op.build_id||b.status.run_id!==op.command_id)fail('USB runtime identity mismatch',409);if(!['running','completed','stopped'].includes(b.status.state))fail('USB state invalid');op.state=b.status.state;d.observed={...b.status,at:now(),source:'usb-device-observation'};d.last_seen=now();this.put('device',d);}op.updated_at=now();this.put('operation',op);return json(op);}
 }
 const hostedResponse=await this.hosted.route(r,auth);if(hostedResponse)return hostedResponse;
 const adminResponse=await this.accounts.admin(r,auth);if(adminResponse)return adminResponse;if(p[1]==='usage')return json(this.budget.status(uid));if(p[1]==='admin'&&p[2]==='credits'&&method==='POST'){if(auth.role!=='admin')fail('Admin required',403);const b=await body();return json(this.budget.grant(b.user_id,b.credits));}if(auth.works&&u.pathname!=='/mcp')fail('External grants are MCP-only',403);
 if(u.pathname==='/mcp')return this.mcp(r,auth);
 if(p[1]==='enrollments'&&method==='POST'){const b=await body();if(!/^[a-zA-Z0-9_-]{1,80}$/.test(b.device_id??'')||typeof b.enrollment_code!=='string'||b.enrollment_code.length<24||b.enrollment_code.length>256)fail('Supply unique device_id and at least 24-character independent short-lived enrollment code');if(this.owned('enrollment',uid).length>=32)fail('Enrollment quota',429);if(this.get('device',b.device_id)||this.all('credential').some(c=>c.device_id===b.device_id))fail('Device already registered',409);if(Object.values(JSON.parse(this.env.DEVICE_TOKENS||'{}')).includes(b.device_id))fail('Device already preconfigured',409);const record={id:b.device_id,owner:uid,code_hash:await digest(enc.encode(b.enrollment_code)),expires_at:now()+Math.min(3600,Math.max(60,Number(b.ttl_seconds)||600))*1000,used:false};this.put('enrollment',record);return json({device_id:record.id,expires_at:record.expires_at},201);}
 if(p[1]==='releases'){if(auth.role!=='admin')fail('Admin required',403);if(p.length===2&&method==='GET')return json({releases:this.all('release').filter(x=>x.owner===uid).map(({owner,parts,...x})=>x)});if(p.length===2&&method==='POST'){const raw=await r.arrayBuffer();if(raw.byteLength>protocol.ota_slot_bytes+65536)fail('Release upload too large',413);let form:FormData,metadata:any;try{form=await new Request(r.url,{method:'POST',headers:r.headers,body:raw}).formData();metadata=JSON.parse(String(form.get('metadata')??'{}'));}catch{return fail('Invalid release multipart or metadata',400);}const image=form.get('image');if(!image||typeof image==='string')fail('Multipart image required');const bytes=new Uint8Array(await (image as unknown as File).arrayBuffer()),info=await inspectImage(bytes,metadata);if(this.all('release').filter(x=>x.owner===uid).length>=16)fail('Release retention limit 16 reached; withdraw and remove unused release',409);const release_id=id('rel'),release={id:release_id,release_id,owner:uid,...info,url:'/api/releases/'+release_id+'/artifact',created_at:now(),status:'available',parts:Math.ceil(bytes.length/65536)};this.ctx.storage.transactionSync(()=>{for(let n=0;n<release.parts;n++)this.ctx.storage.sql.exec('INSERT INTO blobs VALUES(?,?)',release.id+':'+n,bytes.slice(n*65536,(n+1)*65536));this.put('release',release);});return json(release,201);}const release=this.get('release',p[2]);if(!release||release.owner!==uid)fail('Release unavailable',403);if(p.length===3&&method==='DELETE'){if(this.all('operation').some(o=>o.release_id===release.id&&!protocol.terminal_states.includes(o.state)))fail('Release is in active upgrade',409);this.ctx.storage.transactionSync(()=>{for(let n=0;n<release.parts;n++)this.ctx.storage.sql.exec('DELETE FROM blobs WHERE id=?',release.id+':'+n);this.ctx.storage.sql.exec('DELETE FROM records WHERE type=? AND id=?','release',release.id);});return json({deleted:true});}if(p[3]==='withdraw'&&method==='POST'){release.status='withdrawn';this.put('release',release);return json(release);}}
 if(p[1]==='operations'&&p[3]==='cancel'&&method==='POST'){const op=this.get('operation',p[2]);if(!op||op.owner!==uid||op.op!=='ota')fail('OTA operation unavailable',403);if(['rebooting','ready','confirmed','rolled_back'].includes(op.state))fail('Boot selection already started; cancellation unsafe/too late',409);if(['failed','cancelled'].includes(op.state))return json(op);op.cancel_requested=true;op.cancel_requested_at=now();this.put('operation',op,op.command_id);return json(op);}
 if(p[1]==='templates'&&method==='GET')return json(p[2]?(JS_TEMPLATES[p[2]]?{id:p[2],...JS_TEMPLATES[p[2]]}:fail('Unknown template',404)):{templates:galleryIndex()});
 if(p[1]==='public-apis'&&method==='GET')return json(lookupPublicApis(u.searchParams.get('q')??undefined,u.searchParams.get('category')??undefined));
 if(p[1]==='benchmarks'){
  if(method!=='GET')return fail('只支持读取基准项目',405);
  if(p.length===2)return json({benchmarks:benchmarks.map(({id,title})=>({id,title})),dual_target_starters:[dualTargetStarter]});
  if(p.length===3&&p[2]===dualTargetStarter.id)return json(dualTargetStarter);
  const benchmark=p.length===3?benchmarks.find(({id})=>id===p[2]):undefined;
  return benchmark?json(benchmark):fail('找不到基准项目',404);
 }
 if((p[1]==='project-bundles'||p[1]==='import')&&(p.length===2||p.length===3&&p[2]==='preview')&&method==='POST'){
  if(auth.works)studioError(403,'FORBIDDEN','Scoped grants cannot import');
  const confirmation=new StudioConfirm(this.ctx.storage.sql);
  if(p.length===2){
   const token=confirmToken(await body(),'preview_token');
   const created=this.ctx.storage.transactionSync(()=>{
    const {spec,lineage,version}=confirmation.take<{spec:any;lineage:ImportLineage;version:string}>(uid,p[1],token,'IMPORT');
    if(version!==sdk.version)studioError(409,'IMPORT_STALE','SDK changed since preview');
    return this.save(uid,spec,undefined,undefined,null,undefined,lineage);
   });
   return json(created,201);
  }
  const preview=(spec:any,lineage:ImportLineage)=>{
   const {token,expires_at}=confirmation.issue(uid,p[1],{spec,lineage,version:sdk.version});
   return json({preview_token:token,digest:lineage.digest,expires_at,title:spec.title,lineage,...(p[1]==='import'?{targets:spec.unified_project?['note4-nd4a','next-zxa']:['note4-nd4a']}:{})});
  };
  if(p[1]==='import'){
   const bytes=await boundedBody(r,1000000);
   if(!bytes)studioError(413,'BODY_LIMIT','ZIP too large');
   return preview(...await validateBackup(bytes!));
  }
  const input=await body();
  if(input&&typeof input==='object'&&(Object.hasOwn(input,'nd4a')||Object.hasOwn(input,'source'))){
   const {spec,lineage}=await validateStudioImport(input);
   return preview(spec,lineage);
  }
  if(!input||typeof input!=='object'||Object.keys(input).length!==1||!Object.hasOwn(input,'bundle'))studioError(400,'INVALID_REQUEST','Expected one project bundle');
  const imported=importVirtualProjectBundle(input?.bundle);
  if(!imported.ok)return fail(imported.error,400);
  const spec=defaults('js');
  let refresh=spec.js?.refresh;
  try{const hint=JSON.parse(imported.files['manifest.json']??'{}')?.js?.refresh;if(['fast','gray','tuned','flash','clear'].includes(hint))refresh=hint;}catch{}
  const abi=imported.sdk_abi??sdk.legacyAbi;
  if(!sdk.compatibleAbis.includes(abi))throw unsupportedSdk(abi);
  assertPortableSource(Object.values(imported.files));
  const parsed=Spec.safeParse({...spec,title:imported.title??'导入的工程',js:{...spec.js,sdk_abi:abi,refresh,files:imported.files}});
  if(!parsed.success)return fail('工程无法导入：'+parsed.error.issues[0]?.message,400);
  let projectSource:string;
  try{projectSource=bundleProject(parsed.data.js!).source;}catch{return fail('工程无法导入：无效的应用源码',400);}
  try{assertSdkSource(projectSource,abi);}catch(error){studioError(400,'INVALID_REQUEST',(error as Error).message,{fix_hints:finishHints(error)});}
  try{compile(parsed.data,'check');}catch{return fail('工程无法导入：无效的应用源码',400);}
  const hash=await digest(enc.encode(typeof input.bundle==='string'?input.bundle:JSON.stringify(input.bundle)));
  return preview(parsed.data,importRoot('project',hash,abi));
 }
 if(!auth.works){const aiCredRes=await handleAiCredRoute(this,r,uid);if(aiCredRes)return aiCredRes;const relayOwner=await this.relay.ownerRoute(r,uid);if(relayOwner)return relayOwner;}
 if(p[1]==='works'&&p.length===3&&method==='GET'){
  const w=this.work(uid,p[2],auth.works);
  const wiki=await this.getProjectWiki(w,undefined,false);
  if(auth.works&&w.spec.js){delete w.spec.js.secret;delete w.spec.js.relay_url;}
  return json(wiki?{...w,project_wiki:wiki}:w);
 }
 if(p[1]==='works'){if(p.length===2){if(method==='GET')return json({works:this.owned('work',uid).filter(w=>(u.searchParams.get('archived')==='1'?w.archived:!w.archived)&&(!auth.works||auth.works.includes(w.id))).map(w=>w.spec?.js?{...w,has_secret:!!w.spec.js.secret,has_relay:!!w.spec.js.relay_url,spec:{...w.spec,js:{...w.spec.js,photos:undefined,secret:undefined,relay_url:undefined}}}:w)});if(method==='POST'){const b=await body();if(b===null||typeof b!=='object'||Array.isArray(b))fail('Work body must be an object',400);let created=this.save(uid,b.template?templateSpec(b.template,b.photos):b.spec??defaults(b.kind),undefined,undefined,auth.works,undefined,undefined,undefined,true);if(!auth.works&&created.spec?.js?.conn_mode==='relay'){await this.relay.ensure(uid,created.id,u.origin,false);created=this.work(uid,created.id);}return json(created,201);}}if(p[3]==='sdk-migration'&&!this.get('work',p[2]))studioError(404,'NOT_FOUND','Work not found');const w=this.work(uid,p[2],auth.works);if(p[3]==='targets')return new TargetRoutes(this).workRoute(r,u,p,w,auth,body);if(p.length===3){if(method==='DELETE'){if(auth.works)fail('Owner action required',403);return json(archiveWork(this,uid,w.id));}if(method==='PATCH'){const b=await body();if(w.spec.unified_project||b?.spec?.unified_project!==undefined){if(auth.works)studioError(403,'FORBIDDEN','Owner confirmation required');if(b.base_rev!==w.rev)studioError(409,'REVISION_CONFLICT','The work changed',{current_rev:w.rev});if(!w.spec.unified_project&&b.confirm_unified!==true)studioError(409,'UNIFIED_CONFIRM_REQUIRED','Confirm replacing the ES5 projection');return json(this.save(uid,b.spec,w.id,b.base_rev,null,undefined,undefined,undefined,true));}if(auth.works&&b.spec?.js){if(w.spec?.js?.secret)b.spec.js.secret=w.spec.js.secret;if(w.spec?.js?.relay_url)b.spec.js.relay_url=w.spec.js.relay_url;}return json(this.save(uid,b.spec,w.id,b.base_rev,auth.works));}}
 if(p[3]==='unarchive'&&method==='POST'){if(auth.works)fail('Owner action required',403);return json(archiveWork(this,uid,w.id,true));}
 if(p[3]==='sdk-migration'&&p.length===5&&method==='POST'){
  const input=await body();
  const confirmation=new StudioConfirm(this.ctx.storage.sql);
  if(p[4]==='preview'){
   if(!input||typeof input!=='object'||Object.keys(input).length!==2||!Number.isSafeInteger(input.base_rev)||!Number.isSafeInteger(input.to_abi))studioError(400,'INVALID_REQUEST','Expected base_rev and to_abi');
   if(w.rev!==input.base_rev)studioError(409,'MIGRATION_STALE','Work revision changed',{current_rev:w.rev});
   const inspection=await inspectSdkMigration(w,input.to_abi);
   if(inspection.status!=='verified'||auth.works||w.archived)return json(inspection);
   const {candidate}=sdkMigrationCandidate(w.spec,inspection.from_abi,inspection.to_abi);
   if(this.lockedPlaytest(w)&&!(await checkJs(candidate,undefined,{lockedPlaytest:this.lockedPlaytest(w)})).finish_gate_passed){
    return json({...inspection,status:'blocked',evidence:'finish_gate_failed'});
   }
   const record:SdkMigrationRecord={source_rev:w.rev,from_abi:inspection.from_abi,to_abi:inspection.to_abi,
    applied_fixes:inspection.compatibility.filter((fix):fix is typeof fix & {replacement:string}=>!!fix.replacement),
    diagnostics_digest:await digest(enc.encode(JSON.stringify(inspection)))};
   const current=this.work(uid,w.id,auth.works);
   if(current.rev!==w.rev||current.archived)studioError(409,'MIGRATION_STALE','Work revision changed',{current_rev:current.rev});
   const {token,expires_at}=confirmation.issue(uid,'sdk:'+w.id,{candidate,record,version:sdk.version});
   return json({...inspection,migration_token:token,expires_at});
  }
  if(p[4]==='apply'){
   if(auth.works)studioError(403,'FORBIDDEN','Owner action required');
   const token=confirmToken(input,'migration_token');
   const updated=this.ctx.storage.transactionSync(()=>{
    const {candidate,record,version}=confirmation.take<{candidate:any;record:SdkMigrationRecord;version:string}>(uid,'sdk:'+w.id,token,'MIGRATION');
    if(w.archived||w.rev!==record.source_rev||sdk.version!==version)studioError(409,'MIGRATION_STALE','Work revision or SDK changed',{current_rev:w.rev});
    return this.save(uid,candidate,w.id,w.rev,null,undefined,undefined,record);
   });
   return json(updated);
  }
  studioError(404,'NOT_FOUND','Unknown SDK migration action');
 }
 if(p[3]==='cleanup'&&method==='POST'){if(auth.works)fail('Owner action required',403);const b=await body();return json(cleanupWork(this,uid,w.id,b.base_rev??w.rev,b.confirm===true));}
 if(p[3]==='context'&&p[4]==='reset'&&method==='POST'){if(auth.works)fail('Owner action required',403);this.ctx.storage.sql.exec("DELETE FROM records WHERE type='work_context' AND id=?",w.id);return json({ok:true,reset:true,work_id:w.id});}
 if(p.length===5&&p[3]==='playtest'&&p[4]==='recording'&&method==='POST'){
  const b=await body();
  if(w.rev!==b?.base_rev)fail('Revision conflict (current_rev='+w.rev+')',409);
  const files=w.spec.js?.files;
  if(!files||!w.spec.js)return fail('只有虚拟项目可录制回放用例',400);
  let merged:ReturnType<typeof mergeRecordedPlaytest>;
  try{merged=mergeRecordedPlaytest(files['tests/playtest.json'],b.steps);}catch(err){return json({error:(err as Error).message},400);}
  if(b.save===true){
   const spec={...w.spec,js:{...w.spec.js,files:{...files,'tests/playtest.json':merged.source}}};
   return json({...merged,work:this.save(uid,spec,w.id,w.rev,auth.works)});
  }
  return json(merged);
 }
 if(p.length===4&&p[3]==='playtest'&&method==='POST'){
  const b=await body();
  if(w.rev!==b?.base_rev)fail('Revision conflict (current_rev='+w.rev+')',409);
  let suite:ReturnType<typeof parsePlaytestSuite>;
  try{suite=parsePlaytestSuite(w.spec.js?.files?.['tests/playtest.json']);}catch(err){return json({error:(err as Error).message},400);}
  const test=suite.find(test=>test.id===b.case_id);
  if(!test)return fail('找不到回放用例',404);
  return json({...await runPlaytest(w.spec,test.steps),revision:w.rev,case_id:test.id});
 }
 if(p.length===4&&p[3]==='project-bundle'&&method==='GET'){
  if(!w.spec.js?.files)return fail('只有虚拟工程可以导出',400);
  assertPortableSource(Object.values(w.spec.js.files));
  return json({bundle:exportVirtualProjectBundle(w.spec.js.files,{title:w.spec.title,
   ...(w.spec.js.sdk_abi===sdk.legacyAbi?{}:{sdk_abi:w.spec.js.sdk_abi})}),revision:w.rev});
 }
 if(p.length===4&&p[3]==='green-diff'&&method==='GET'){
  const green=w.last_green_rev?this.get('revision',w.id+':'+w.last_green_rev):undefined;
  if(!green?.spec.js?.files||!w.spec.js?.files)return fail('没有可对比的虚拟项目绿灯版本',404);
  return json({revision:w.rev,green_revision:w.last_green_rev,...diffVirtualProject(green.spec.js.files,w.spec.js.files)});
 }
 if(p[3]==='revisions'&&method==='GET'){
  const gates=this.owned('revision_gate',uid).filter(x=>x.work_id===w.id);
  const byRev=new Map(gates.sort((a,b)=>Number(a.gate_status==='green')-Number(b.gate_status==='green')).map(g=>[g.rev,g]));
  return json({last_green_rev:w.last_green_rev??null,revisions:this.all('revision').filter(x=>x.work_id===w.id).map(({id,work_id,rev,updated_at,spec}:any)=>{
   const {id:_id,owner:_owner,work_id:_work,...gate}=byRev.get(rev)??{};
   return {id,work_id,rev,updated_at,title:spec?.title,...gate};
  })});
 }
 if(p[3]==='restore'&&method==='POST'){
  const b=await body(),target=b.rev==='last_green'?w.last_green_rev:b.rev;
  const rev=this.get('revision',w.id+':'+target);
  if(!rev)fail('Revision missing',404);
  const unifiedWrite=!!rev.spec.unified_project;
  const green=b.rev==='last_green'&&!unifiedWrite?this.get('revision_gate',rev.id+':green'):undefined;
  let verification=green?.playtest_summary;
  if(green&&lockedRegressionCases(rev.spec.js?.files?.['tests/playtest.json'],undefined).length){
   if(w.rev!==b.base_rev)fail('Revision conflict (current_rev='+w.rev+')',409);
   const report=await checkJs(rev.spec);
   if(!report.finish_gate_passed)fail('Cannot restore green revision: Finish Gate failed');
   verification='WASM Finish Gate + Playtest regressions passed: '+report.regression_cases.join(', ');
  }
  const restoredSpec=unifiedWrite?{...rev.spec,js:{...rev.spec.js,source:undefined}}:rev.spec;
  const restored=this.save(uid,restoredSpec,w.id,b.base_rev,auth.works,undefined,undefined,undefined,unifiedWrite);
  if(b.rev==='last_green'){
   if(green)await this.recordProjectGate(uid,w.id,restored.rev,auth.works,'green','Restored green revision '+target,verification,green.next_suggestions);
   return json(this.work(uid,w.id,auth.works));
  }
  return json(restored);
 }
 if(p[3]==='preview'&&method==='POST'){const b=await body();if(w.rev!==b.base_rev)fail('Revision conflict',409);if(['reader','quiz'].includes(w.spec.kind)){const pages=interactivePages(w.spec),index=b.page??0;if(!Number.isInteger(index)||index<0||index>=pages.length)fail('Page unavailable',400);const raw=renderPage(pages[index]);return json({page:index,page_count:pages.length,pages:[btoa(String.fromCharCode(...raw))]});}if(w.spec.kind==='js')return json({js:true,source:w.spec.js.source,refresh:w.spec.js.refresh,wave:w.spec.js.wave,voice:w.spec.js.voice??null});const c=compile(w.spec,'preview');const start=12+new DataView(c.bytes.buffer).getUint32(4,true);return json({manifest:c.manifest,pages:c.manifest.pages.filter((pg:any,i:number)=>!['reader','quiz'].includes(w.spec.kind)||i===(b.page??0)).map((pg:any)=>{let raw=c.bytes.subarray(start+pg.offset,start+pg.offset+pg.length);if(pg.encoding==='deflate4')raw=decodePage(raw);return btoa(String.fromCharCode(...raw));})});}
 if(p[3]==='build'&&method==='POST'){const b=await body();return json(this.build(uid,w.id,b.base_rev,auth.works),201);}
 if(p[3]==='export'){const exportSpec=portableSpec(w.spec);const c=compile(exportSpec,'portable');const pkg=zipSync({'manifest.json':strToU8(JSON.stringify({format:'note4.work/1',template:w.spec.template,files:['work.json','artifact.nd4a'],private_state:false})),'work.json':strToU8(JSON.stringify(exportSpec)),'artifact.nd4a':c.bytes});return new Response(pkg,{headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="note4-work.zip"'}});}}
 if(p[1]==='devices'){if(auth.works)fail('Device operations not in work grant',403);if(p.length===2)return json({devices:this.all('device').filter(d=>d.owner===uid).map(({pair_code,pair_expires,...d})=>({...d,online:d.last_seen?now()-(this.lastSeen.get(d.id)??d.last_seen)<Math.max(protocol.offline_after_ms,(d.sync_minutes===65535?1:d.sync_minutes??0)*120000+120000):false,published:this.lastInstall(d.id),device_sync:deviceSyncSupport(d),v40:new TargetRoutes(this).deviceCapabilities(d)}))});if(p[2]==='claim'&&method==='POST'){const b=await body();if(this.owned('device',uid).length>=LIMITS.devices_per_user)fail('Device quota',429);this.accounts.rate('claim:'+uid,5);const d=this.all('device').find(d=>d.pair_code===String(b.code)&&d.pair_expires>now()&&!d.owner);if(!d)fail('Code invalid or expired',409);d.owner=uid;delete d.pair_code;delete d.pair_expires;this.put('device',d);return json({id:d.id,bound:true});}const d=this.get('device',p[2]);if(!d||d.owner!==uid)fail('Device unavailable',403);if(p[3]==='publish')return this.devicePublish.route(r,uid,d,p.slice(4));if(p[3]==='sync'){if(p.length===4)return this.deviceState.route(r,uid,d);if(p.length===5&&p[4]==='usb')return this.deviceState.exchange(r,d,'usb');if(p.length===5&&p[4]==='state')return this.deviceState.exchange(r,d,transportOf(u.searchParams.get('transport')),'studio');return json({error:'Unknown sync route',code:'NOT_FOUND'},404);}if(p[3]==='ota'&&method==='POST'){const b=await body(),release=this.get('release',b.release_id);if(!release||release.owner!==uid||release.status!=='available')fail('Release unavailable',403);if(!d.firmware||d.firmware.model!==release.model||d.firmware.layout!==release.layout||d.firmware.abi!==release.abi)fail('Device requires compatible OTA initial installation (model/layout/ABI)',409);if(!newer(release.version,d.firmware.version))fail('Release must be newer than reported device version',409);if(this.byDevice('operation',d.id).some(o=>o.device_id===d.id&&o.op==='ota'&&!protocol.terminal_states.includes(o.state)))fail('OTA already in progress',409);for(const pending of this.byDevice('operation',d.id).filter(o=>o.device_id===d.id&&o.op!=='ota'&&!protocol.terminal_states.includes(o.state))){pending.state='cancelled';pending.detail='Superseded by explicit firmware upgrade';this.put('operation',pending,pending.id);}const command_id=id('cmd'),op={id:command_id,command_id,run_id:id('run'),build_id:null,release_id:release.id,previous_version:d.firmware.version,initial_boot_id:d.boot_id,release:{release_id:release.id,version:release.version,model:release.model,layout:release.layout,abi:release.abi,url:release.url,byte_length:release.byte_length,sha256:release.sha256},device_id:d.id,owner:uid,op:'ota',scope:'device-run',state:'created',created_at:now(),cancel_requested:false,simulated:d.simulated};this.put('operation',op,op.id);return json(op,201);}if(p[3]==='unbind'&&method==='POST'){for(const pending of this.byDevice('operation',d.id).filter(o=>o.device_id===d.id&&o.owner===uid&&o.op!=='ota'&&!protocol.terminal_states.includes(o.state))){pending.state='cancelled';pending.detail='Device unbound';this.put('operation',pending,pending.id);}delete d.owner;delete d.pair_code;d.pair_expires=0;d.cred_clear_rev=Math.max(Math.floor(now()/1000)+1,(Number(d.observed?.ai_cred_rev??0)||0)+1,(Number(d.readiness?.telemetry?.ai_cred_rev??0)||0)+1,(Number(d.cred_clear_rev??0)||0)+1);this.put('device',d);return json({unbound:true,cred_clear_rev:d.cred_clear_rev});}if((p[3]==='install'||p[3]==='stop')&&method==='POST'){const b=await body();if(this.byDevice('operation',d.id).filter(o=>o.device_id===d.id&&!protocol.terminal_states.includes(o.state)).length>=8)fail('Pending command limit reached',429);const activeOTA=this.byDevice('operation',d.id).find(o=>o.device_id===d.id&&o.op==='ota'&&!protocol.terminal_states.includes(o.state));if(activeOTA){if(p[3]==='install')fail('Firmware upgrade in progress',409);if(!['rebooting','ready'].includes(activeOTA.state)){activeOTA.cancel_requested=true;this.put('operation',activeOTA,activeOTA.id);}else fail('Firmware reboot confirmation in progress',409);}const scope=b.scope??'device-run';if(!['app','device-run','audio'].includes(scope)||p[3]==='install'&&scope==='audio')fail('Invalid command scope');const prior=b.command_id&&this.get('operation',b.command_id);if(prior){if(prior.device_id!==d.id||prior.op!==p[3]||prior.scope!==scope||(p[3]==='install'&&prior.build_id!==b.build_id))fail('Idempotency conflict',409);return json(prior);}let build;if(p[3]==='install'){build=this.get('build',b.build_id);if(!build||build.owner!==uid)fail('Build unavailable',403);
 const buildSpec=this.get('revision',build.work_id+':'+build.rev)?.spec;
 if(buildSpec?.unified_project||this.get('work',build.work_id)?.spec?.unified_project)studioError(409,'PREFLIGHT_BLOCKED','Use target publish for a unified project');
 const required=['reader','quiz'].includes(build.manifest.template)?'interactive2':build.manifest.template==='card'?'static16':'motion4';if(!Array.isArray(d.capabilities)||!d.capabilities.includes(required))fail('Device lacks '+required,409);}if(scope!=='audio'){for(const pending of this.byDevice('operation',d.id).filter(o=>o.device_id===d.id&&o.op!=='ota'&&!protocol.terminal_states.includes(o.state))){pending.state='cancelled';pending.detail='Superseded by new '+p[3]+' command';this.put('operation',pending,pending.command_id);}}const command_id=b.command_id??id('cmd'),op={id:command_id,command_id,device_id:d.id,owner:uid,op:p[3],scope,build_id:build?.id??null,run_id:d.transport==='usb'?command_id:id('run'),artifact_url:build?.artifact_url,byte_length:build?.byte_length,title:build?this.get('work',build.work_id)?.spec?.title?.slice(0,20):undefined,state:'created',created_at:now(),simulated:d.simulated};this.put('operation',op,command_id);return json(op,201);}}
 if(p[1]==='operations')return json({operations:this.all('operation').filter(o=>o.owner===uid&&(!auth.works||this.get('build',o.build_id)&&auth.works.includes(this.get('build',o.build_id).work_id))),receipts:this.all('receipt').filter(x=>{const op=this.get('operation',x.command_id),build=op&&this.get('build',op.build_id);return this.get('device',x.device_id)?.owner===uid&&(!auth.works||build&&auth.works.includes(build.work_id));})});
 if(p[1]==='ai'&&p[2]==='tasks'){
  const userRt=readCallerBrowserCred(r,this.env.DEV_MODE==='true')??undefined;
  if(p.length===3&&method==='GET')return json({tasks:this.owned('task',uid).filter(t=>!auth.works||auth.works.includes(t.work_id)).slice(-30).map(({context,...t})=>t)});
  if(p.length===3&&method==='POST'){const b=await body();return this.createTask(auth,b,undefined,u.origin,userRt);}
  const task=this.get('task',p[3]);if(!task||task.owner!==uid||auth.works&&!auth.works.includes(task.work_id))fail('Task unavailable',403);
  if(p[4]==='events'&&method==='GET')return this.taskEvents(task,r.signal);
  if(p[4]==='repair'){
   if(method!=='POST'||p.length!==6||!['approve','reject'].includes(p[5]))fail('Repair action unavailable',404);
   if(auth.role==='external')fail('Owner action required',403);
   const b=await body();await this.repairs.decide(auth,task.id,b?.base_rev,b?.proposal_id,p[5]==='approve');
  }
  if(p[4]==='cancel'&&method==='POST'){if(['queued','running'].includes(task.state)){task.state='cancelled';task.cancelled_at=now();task.completed_at=now();this.put('task',task);this.controllers.get(task.id)?.abort();}else if(this.followUps.stop(task,'cancelled'))this.queueAlarm();this.repairs.stop(this.get('task',task.id));}
  if(p[4]==='resume'&&method==='POST'){
   if(['queued','running'].includes(task.state))fail('Task is active',409);
   const b=await body(), work=this.work(uid,task.work_id,auth.works), repair=this.get('task',task.id)?.agent_state?.repair;
   if(repair?.status==='pending'&&repair.target.revision===work.rev&&repair.expires_at>now())fail('Approve or reject the pending repair before resuming',409);
   return this.createTask(auth,{work_id:task.work_id,base_rev:work.rev,message:String(b.message||'Continue the saved task; fix remaining errors.')},this.get('task',task.id),u.origin,userRt);
  }
  const {context,...safe}=this.get('task',task.id);return json(safe);
 }
 return fail('Not found',404);}
 lastInstall(device_id:string){const op=this.byDevice('operation',device_id).filter(o=>o.device_id===device_id&&o.op==='install').sort((a,b)=>(b.created_at??0)-(a.created_at??0))[0];if(!op)return null;const build=this.get('build',op.build_id);return {state:op.state,work_id:build?.work_id??null,rev:build?.rev??null,at:op.created_at};}
 otaReceipt(d:any,op:any,b:any){if(!protocol.ota_receipt_states.includes(b.state))fail('Unknown OTA state');const terminal=['confirmed','failed','cancelled','rolled_back'];const stage=protocol.ota_stages;const actualRollback=b.state==='rolled_back'&&d.firmware?.version===op.previous_version&&d.firmware?.model===op.release.model&&d.firmware?.layout===op.release.layout&&b.boot_id===d.boot_id&&b.boot_id!==op.initial_boot_id&&b.boot_id!==op.failure_boot_id;if(b.state==='rolled_back'&&!actualRollback)fail('Previous firmware must report a distinct actual boot before rollback confirmation',409);let late=(terminal.includes(op.state)&&b.state!==op.state&&!(op.state==='failed'&&actualRollback))||(stage.includes(b.state)&&stage.indexOf(b.state)<stage.indexOf(op.state));const bootMatches=b.boot_id===d.boot_id&&Number(b.connection_epoch??0)>=Number(d.connection_epoch??0);late=late||!bootMatches;if(['ready','confirmed'].includes(b.state)){if(d.firmware?.version!==op.release.version||d.firmware?.model!==op.release.model||d.firmware?.layout!==op.release.layout)fail('New firmware hello required before ready/confirm',409);if(b.state==='confirmed'&&op.state!=='ready'&&op.state!=='confirmed')fail('Ready acknowledgement required before confirmation',409);}this.put('receipt',{...b,id:id('receipt'),device_id:d.id,received_at:now(),late});if(!late){op.state=b.state;op.detail=b.detail;if(b.state==='failed')op.failure_boot_id=b.boot_id;op.updated_at=now();this.put('operation',op,op.id);d.ota_report={...b,at:now(),release_id:op.release_id};d.last_seen=now();this.put('device',d);}return json({accepted:true,late});}
 async checkWork(uid:string,wid:string,rev:number,scope:string[]|null=null,mockNet?:Record<string,{status?:number;body?:unknown}>,layout?:AppLayout){
  const w=this.work(uid,wid,scope);if(w.rev!==rev)fail('Revision conflict (current_rev='+w.rev+')',409);
  const previous=this.get('work_context',wid);
  const appLayout=layout??(previous?.layout_rev===rev?previous.layout_spec:undefined);
  return this.checkWorkCandidate(w,w.spec,mockNet,appLayout);
 }
 lockedPlaytest(w:any):string|undefined{
  const green=w.last_green_rev?this.get('revision',w.id+':'+w.last_green_rev):undefined;
  return green?.spec.js?.files?.['tests/playtest.json'];
 }
 async checkWorkCandidate(w:any,spec:any,mockNet?:Record<string,{status?:number;body?:unknown}>,appLayout?:AppLayout){
  const c=compile(spec,'check');
  const lockedPlaytest=this.lockedPlaytest(w);
  if(spec.kind!=='js')lockedRegressionCases(undefined,lockedPlaytest);
  const js=spec.kind==='js'?await checkJs(spec,mockNet,{lockedPlaytest,appLayout}):undefined;
  return {ok:js?js.finish_gate_passed!==false:true,revision:w.rev,checks:c.checks,...(js?{js}:{}),byte_length:c.bytes.length,hardware:'UNVERIFIED'};
 }
 toolDefs(){const ref={work_id:{type:'string'},base_rev:{type:'integer'}};return [
 {name:'get_work',description:'Read the current work and revision; image bytes remain stored privately',inputSchema:{type:'object',properties:{work_id:ref.work_id},required:['work_id']}},
 {name:'read_file',description:'Read up to 200 1-based inclusive lines from a virtual project file',inputSchema:{type:'object',properties:{...ref,path:{type:'string'},start:{type:'integer'},end:{type:'integer'}},required:['work_id','base_rev','path']}},
 {name:'edit_file',description:'Replace text matching exactly once in a virtual project file at base_rev',inputSchema:{type:'object',properties:{...ref,path:{type:'string'},old:{type:'string'},new:{type:'string'}},required:['work_id','base_rev','path','old','new']}},
 {name:'get_template',description:'Read a complete tested js app to adapt. ids: '+Object.keys(JS_TEMPLATES).join(', '),inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id']}},
 {name:'get_ui_kit',description:'Get reusable ES5 source for built-in NOTE4 icons, header, list, tabs, stat card, dialog and key hints. Paste needed functions into the app.',inputSchema:{type:'object',properties:{}}},
 {name:'lookup_public_api',description:'Find registered zero-key public APIs and their endpoint, limits, response shape and offline fixture. Pass keywords like "成都 天气" or "list".',inputSchema:{type:'object',properties:{query:{type:'string'},category:{type:'string'}},required:[]}},
 {name:'discover_capabilities',description:'Read supported templates, SDK, defaults and actual limits',inputSchema:{type:'object',properties:{}}},
 {name:'edit_source',description:'Apply targeted unique find-and-replace edits to js.source at base_rev (plus optional metadata fields like title, js.refresh, js.wave, js.conn_mode, js.secret_label). Prefer this over patch_fields when modifying existing JS code so prior features stay intact and tokens are saved.',inputSchema:{type:'object',properties:{...ref,edits:{type:'array',items:{type:'object',properties:{old_text:{type:'string'},new_text:{type:'string'}},required:['old_text','new_text']}},fields:{type:'object'}},required:['work_id','base_rev','edits']}},
 {name:'patch_fields',description:'Set dotted spec fields at pinned revision (use for initial creation, full source replacement, or metadata updates). Omitted fields and images are preserved. Null deletes optional field.',inputSchema:{type:'object',properties:{...ref,changes:{type:'object'}},required:['work_id','base_rev','changes']}},
 {name:'patch_work',description:'Replace structured spec at base_rev; get current first, preserve fields',inputSchema:{type:'object',properties:{...ref,spec:{type:'object'}},required:['work_id','base_rev','spec']}},
 {name:'check_work',description:'Validate pinned work on the device WASM engine (layout, keys, offline net and locked tests/playtest.json regressions). For networked or relay apps, optionally pass mock_net (e.g. {"rb":{"status":200,"body":"..."}}) to verify populated data rendering in sandbox.',inputSchema:{type:'object',properties:{...ref,mock_net:{type:'object'}},required:['work_id','base_rev']}},
 {name:'run_playtest',description:'Replay up to 32 key, touch, tick, or net_mock steps on the pinned JS work; returns state, frame and performance evidence without writes or network. For automatic gating save cases in tests/playtest.json.',inputSchema:{type:'object',properties:{...ref,steps:{type:'array',items:{type:'object'},minItems:1,maxItems:32}},required:['work_id','base_rev','steps']}},
 {name:'build_work',description:'Compile checked pinned work into device package; never installs automatically',inputSchema:{type:'object',properties:ref,required:['work_id','base_rev']}},
 {name:'draft_service',description:'Create a NEW short async JS service bound automatically to this work. Omit service_id and base_rev; server generates them. Query discover_capabilities for full spec and templates. No publish or network during draft.',inputSchema:{type:'object',properties:{spec:{type:'object'}},required:['spec']}},
 {name:'update_service',description:'Update a known service at its current base_rev using a complete spec',inputSchema:{type:'object',properties:{service_id:{type:'string'},base_rev:{type:'integer'},spec:{type:'object'}},required:['service_id','base_rev','spec']}},
 {name:'get_service',description:'Read an allowed service draft and its revision',inputSchema:{type:'object',properties:{service_id:{type:'string'}},required:['service_id']}},
 {name:'check_service',description:'Execute explicit fixture tests against exact service revision; no real network; required before user publishes',inputSchema:{type:'object',properties:{service_id:{type:'string'},base_rev:{type:'integer'}},required:['service_id','base_rev']}}
 ];}
 async callTool(name:string,a:any,auth:{id:string,works:string[]|null,task_work_id?:string,app_layout?:AppLayout},signal?:AbortSignal){if(signal?.aborted)fail('Cancelled',409);switch(name){
 case'get_template':{const t=JS_TEMPLATES[a.id];if(!t)fail('Unknown template');return {ok:true,...t};}
 case'get_ui_kit':return {ok:true,source:APP_UI_SOURCE,...CAPABILITIES.app_ui_sdk};
 case'lookup_public_api':return lookupPublicApis(a?.query,a?.category);
 case'get_work':{const original=this.work(auth.id,a.work_id,auth.works);if(original.spec.js?.files)return modelWork(original);const w=structuredClone(original);for(const p of w.spec.pages??[])if(p.image_data_url){delete p.image_data_url;p.stored_image_preserved=true;}if(w.spec.js?.photos){w.spec.js.stored_photos=w.spec.js.photos.length;delete w.spec.js.photos;}if(w.spec.js?.secret){delete w.spec.js.secret;w.spec.js.stored_secret=true;}if(w.spec.js?.relay_url){delete w.spec.js.relay_url;w.spec.js.stored_relay=true;}return w;}
 case'read_file':
 case'edit_file':{
  const w=this.work(auth.id,a.work_id,auth.works);
  if(w.rev!==a.base_rev)fail('Revision conflict (current_rev='+w.rev+')',409);
  if(w.spec.kind!=='js'||!w.spec.js?.files)fail('Work has no virtual files');
  if(name==='read_file')return {ok:true,rev:w.rev,...readProjectFile(w.spec.js.files,a.path,a.start,a.end)};
  const spec=structuredClone(w.spec);
  spec.js.files=editProjectFile(spec.js.files,a.path,a.old,a.new);
  if(auth.task_work_id)validateAgentSdkWrite(w.spec,spec);const updated=this.save(auth.id,spec,w.id,a.base_rev,auth.works);
  return workWriteReceipt(updated,['js.files'],{path:a.path,edits_applied:1});
 }
 case'discover_capabilities':return {...CAPABILITIES,v40:await new TargetRoutes(this).capabilities(),connections:this.hosted.connections(auth.id).map((c:any)=>({id:c.id,title:c.title,origin:c.origin,methods:c.methods,approved:c.approved})),service_templates:SERVICE_TEMPLATES.map(({id,description,...spec})=>({id,description,spec:{...spec,schedule_seconds:0}})),service_contract:{required:['title','code','work_id','capabilities','tests'],capabilities:{http:'approved connection ids',state:'boolean',write_card:'boolean',ai_json:'boolean'},test:{name:'string',input:'JSON',expected_body:'JSON',fixtures:'http:connection or aiJSON'}}};
 case'create_work':return this.save(auth.id,a.spec??defaults(a.kind),undefined,undefined,auth.works);
 case'edit_source':{const w=this.work(auth.id,a.work_id,auth.works);if(w.spec.kind!=='js'||!w.spec.js)fail('edit_source is only supported on js works');if(w.spec.js.files)fail('Use edit_file for virtual projects');if(!Array.isArray(a.edits)||!a.edits.length||a.edits.length>20)fail('edits must be a non-empty array of 1..20 items');const spec=structuredClone(w.spec);let src=String(spec.js.source??'');for(let idx=0;idx<a.edits.length;idx++){const ed=a.edits[idx];if(!ed||typeof ed.old_text!=='string'||!ed.old_text||typeof ed.new_text!=='string')fail(`edit[${idx}] requires non-empty old_text and string new_text`);const first=src.indexOf(ed.old_text);if(first===-1)fail(`edit[${idx}] old_text not found in current js.source; call get_work if unsure of exact lines`);const second=src.indexOf(ed.old_text,first+1);if(second!==-1)fail(`edit[${idx}] old_text matched multiple locations; include a bit more surrounding context`);src=src.slice(0,first)+ed.new_text+src.slice(first+ed.old_text.length);}spec.js.source=src;const changed=['js.source'];if(a.fields&&typeof a.fields==='object'&&!Array.isArray(a.fields)){if(Object.keys(a.fields).length>20)fail('Too many fields');for(const [path,value] of Object.entries(a.fields)){if(path==='js.secret'||path==='js.relay_url'||path==='js.source')fail('Field not allowed in edit_source.fields: '+path);if(path==='js'&&value&&typeof value==='object'&&!Array.isArray(value)){const vObj:any={...value};delete vObj.secret;delete vObj.relay_url;delete vObj.source;spec.js={...spec.js,...vObj};changed.push('js');continue;}const parts=path.split('.');if(parts.length>5||parts.some(k=>!/^([a-z_]+|[0-7])$/.test(k)||['__proto__','constructor','prototype'].includes(k)))fail('Invalid field path');let target:any=spec;for(const p of parts.slice(0,-1)){if(target[p]===undefined)target[p]={};target=target[p];if(!target||typeof target!=='object')fail('Invalid parent field');}if(value===null)delete target[parts.at(-1)!];else target[parts.at(-1)!]=value;changed.push(path);}}if(auth.task_work_id)validateAgentSdkWrite(w.spec,spec);const updated=this.save(auth.id,spec,w.id,a.base_rev,auth.works);return workWriteReceipt(updated,changed,{edits_applied:a.edits.length});}
 case'patch_work':{const old=this.work(auth.id,a.work_id,auth.works);const spec=structuredClone(a.spec);if(spec.js&&old.spec.js){if(old.spec.js.files&&!Object.hasOwn(spec.js,'files'))spec.js.files=old.spec.js.files;delete spec.js.stored_photos;delete spec.js.stored_secret;delete spec.js.stored_relay;if(old.spec.js.secret)spec.js.secret=old.spec.js.secret;else delete spec.js.secret;if(old.spec.js.relay_url)spec.js.relay_url=old.spec.js.relay_url;else delete spec.js.relay_url;if(old.spec.js.photos&&!spec.js.photos)spec.js.photos=old.spec.js.photos;if(old.spec.js.asset&&!spec.js.asset)spec.js.asset=old.spec.js.asset;}if(spec.kind==='reader'&&old.spec.kind==='reader'&&!('text' in (spec.reader??{})))spec.reader=old.spec.reader;for(let i=0;i<(spec.pages?.length??0);i++)if(old.spec.pages?.[i]?.image_data_url&&!('image_data_url'in spec.pages[i]))spec.pages[i].image_data_url=old.spec.pages[i].image_data_url;if(auth.task_work_id)validateAgentSdkWrite(old.spec,spec);const updated=this.save(auth.id,spec,a.work_id,a.base_rev,auth.works);return workWriteReceipt(updated,['spec']);}
 case'patch_fields':{const w=this.work(auth.id,a.work_id,auth.works),spec=structuredClone(w.spec);if(!a.changes||Object.keys(a.changes).length>40)fail('Invalid changes');if(w.spec.js?.files&&Object.hasOwn(a.changes,'js.source')&&!Object.hasOwn(a.changes,'js.files'))fail('Use edit_file for virtual projects');for(const [path,value] of Object.entries(a.changes)){if(path==='js.secret'||path==='js.relay_url')fail('Secrets and relay URLs are configured by the user in the Studio UI');if(path==='js'&&value&&typeof value==='object'&&!Array.isArray(value)){const vObj:any={...value};delete vObj.secret;delete vObj.relay_url;spec.js={...(spec.js??{}),...vObj};continue;}const parts=path.split('.');if(parts.length>5||parts.some(k=>!/^([a-z_]+|[0-7])$/.test(k)||['__proto__','constructor','prototype'].includes(k)))fail('Invalid field path');let target:any=spec;for(const p of parts.slice(0,-1)){if(target[p]===undefined)target[p]={};target=target[p];if(!target||typeof target!=='object')fail('Invalid parent field');}if(value===null)delete target[parts.at(-1)!];else target[parts.at(-1)!]=value;}if(auth.task_work_id)validateAgentSdkWrite(w.spec,spec);const updated=this.save(auth.id,spec,w.id,a.base_rev,auth.works);return workWriteReceipt(updated,Object.keys(a.changes));}
 case'check_work':return this.checkWork(auth.id,a.work_id,a.base_rev,auth.works,a.mock_net,auth.app_layout);
 case'run_playtest':{
  const w=this.work(auth.id,a.work_id,auth.works);
  if(w.rev!==a.base_rev)fail('Revision conflict (current_rev='+w.rev+')',409);
  return {...await runPlaytest(w.spec,a.steps),revision:w.rev};
 }
 case'build_work':return this.build(auth.id,a.work_id,a.base_rev,auth.works);
 case'draft_service':if(auth.works)fail('No service permission',403);return this.hosted.draft(auth.id,{...a.spec,work_id:auth.task_work_id??a.spec.work_id},undefined,undefined);
 case'update_service':{const service=this.hosted.get(auth.id,a.service_id);this.work(auth.id,service.spec.work_id,auth.works);if(auth.task_work_id&&service.spec.work_id!==auth.task_work_id)fail('Task service scope',403);return this.hosted.draft(auth.id,{...a.spec,work_id:service.spec.work_id},service.id,a.base_rev);}
 case'get_service':{const service=this.hosted.get(auth.id,a.service_id);this.work(auth.id,service.spec.work_id,auth.works);return service;}
 case'check_service':{const service=this.hosted.get(auth.id,a.service_id);this.work(auth.id,service.spec.work_id,auth.works);return this.hosted.check(auth.id,a.service_id,a.base_rev,signal);}
 default:fail('Unknown tool');}}
 createTask(auth:any,b:any,parent?:any,origin?:string,userRt?:any){const w=this.work(auth.id,b.work_id,auth.works);if(w.rev!==b.base_rev)fail('应用版本已更新，请刷新后重试',409);const message=String(b.message??'');const maxMsg=w.spec.kind==='reader'?131072:16384;if(textBytes(message)>maxMsg)fail(w.spec.kind==='reader'?'创作输入超过128KiB，请拆分请求':'单次对话输入超过16KiB，请精简描述',413);this.budget.checkStorage(auth.id,1048576);const previous=this.get('work_context',w.id);if(this.owned('task',auth.id).some(t=>['queued','running'].includes(t.state)))fail('当前已有 AI 任务正在运行，请稍候或先点停止',429);const canQueue=!!userRt||this.router.configured();const task:any={id:id('task'),owner:auth.id,work_id:w.id,base_rev:w.rev,message,voice_component:b.voice_component===true||(parent?.voice_component===true),self_funded:!!userRt,...(userRt?{user_model:userRt.model}:{}),origin:origin||parent?.origin,state:canQueue?'queued':'unconfigured',steps:parent?.steps??(w.spec.js?.files?previous?.project_receipts??[]:[]),created_at:now(),requirements:[...(parent?.requirements??previous?.requirements??[]),{id:id('req'),text:message}],service_ids:parent?.service_ids??this.hosted.list(auth.id).filter((x:any)=>x.spec.work_id===w.id).map((x:any)=>x.id)};
 if(parent||previous){task.parent_id=parent?.id??previous.last_task_id;const context=parent?.context??previous;task.context={messages:sanitizeMessages(structuredClone(context?.messages??[])),summary:context?.summary,sdk:context?.sdk};task.is_resume=!!parent;if(parent?.agent_state)task.agent_state={...parent.agent_state,round:0,context:undefined,follow_up:undefined,repair:undefined,sdk_migration:parent.agent_state.sdk_migration?.target.revision===w.rev?parent.agent_state.sdk_migration:undefined};if(parent?.applied_changeset?.revision===w.rev)task.applied_changeset=parent.applied_changeset;}
 if(Array.isArray(parent?.plan)&&parent.plan.every((step:any)=>validPlanCase(step.verify_case,!!w.spec.unified_project)))task.plan=structuredClone(parent.plan);
 const repair=parent?.agent_state?.repair;
 if(w.last_green_rev!==w.rev&&(parent?.finalize_repair_rev===w.rev||
  (repair?.status==='applied'&&repair.target.work_id===w.id&&repair.applied_revision===w.rev)))task.finalize_repair_rev=w.rev;
 const layout=parent?.layout_spec??(previous?.layout_rev===w.rev?previous.layout_spec:undefined);if(layout)task.layout_spec=structuredClone(layout);
 if(parent)task.original_request=parent.original_request??parent.message;
 task.requirements=task.requirements.slice(-12).map((r:any,index:number,items:any[])=>index===items.length-1?r:{...r,text:String(r.text??'').slice(0,320)});task.inherited_facts=parent?.checkpoint?.canonical??previous?.canonical;
 if(task.state==='queued'){if(userRt){task.token_budget=AGENT_LIMITS.total_tokens;}else{const credits=Math.min(2098,Math.max(0,this.budget.status(auth.id).remaining-10));if(credits<1)fail('免费公益额度已用完，请点击右上角「登录 DeepSeek」切换为个人账号继续制作',402);this.budget.reserve(auth.id,task.id,credits,'ai');task.reservation_id=task.id;task.token_budget=credits*1000;}}
 if(parent&&task.state==='queued')this.repairs.stop(parent);
 this.put('task',task);for(const old of this.owned('task',auth.id).filter((x:any)=>x.id!==task.id&&!this.controllers.has(x.id)&&(!auth.works||auth.works.includes(x.work_id))&&(x.context||x.checkpoint||x.inherited_facts||x.requirements)&&['completed','failed','cancelled'].includes(x.state))){delete old.context;delete old.checkpoint;delete old.inherited_facts;delete old.requirements;this.put('task',old);}for(const old of this.owned('task',auth.id).filter((x:any)=>x.agent_state?.follow_up?.status!=='pending'&&!this.controllers.has(x.id)&&(!auth.works||auth.works.includes(x.work_id))&&['completed','failed','cancelled','unconfigured'].includes(x.state)).sort((a:any,b:any)=>a.created_at<b.created_at?-1:a.created_at>b.created_at?1:0).slice(0,-30))this.ctx.storage.sql.exec('DELETE FROM records WHERE type=? AND id=?','task',old.id);if(task.state==='queued')this.ctx.waitUntil(this.runAI(task,auth,userRt));const {context,...safe}=task;return json(safe,202);}
 taskEvents(task:any,signal:AbortSignal,type='task'){const key=type+':'+task.id;const set=this.listeners.get(key)??new Set();if(set.size>=4||[...this.listeners.values()].reduce((n,s)=>n+s.size,0)>=32)fail('Subscription limit',429);let cleanup=()=>{};const stream=new ReadableStream({start:controller=>{let keepalive:any=null;const send=(value:any)=>{if(!value)return;const {context,...safe}=value;try{controller.enqueue(enc.encode('data: '+JSON.stringify(safe)+'\n\n'));}catch{cleanup();return;}if(!['queued','running'].includes(value.state)){cleanup();try{controller.close();}catch{}}};cleanup=()=>{if(keepalive){clearInterval(keepalive);keepalive=null;}set.delete(send);if(!set.size)this.listeners.delete(key);signal.removeEventListener('abort',stop);};const stop=()=>{cleanup();try{controller.close();}catch{}};set.add(send);this.listeners.set(key,set);signal.addEventListener('abort',stop,{once:true});keepalive=setInterval(()=>{try{controller.enqueue(enc.encode(': keepalive\n\n'));}catch{cleanup();}},15000);if(signal.aborted){cleanup();try{controller.close();}catch{}return;}send(this.get(type,task.id));},cancel:()=>cleanup()});return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'}});}
 async mcp(r:Request,auth:{id:string,works:string[]|null}){if(r.method==='GET')return new Response(null,{status:405,headers:{Allow:'POST'}});if(r.method==='DELETE')return new Response(null,{status:204});const b:any=await r.json();if(b.method?.startsWith('notifications/'))return new Response(null,{status:202});const grants=JSON.parse(this.env.MCP_GRANTS||'{}');const token=r.headers.get('Authorization')?.replace(/^Bearer /,'');const grant=token&&Object.hasOwn(grants,token)?grants[token]:null;let result;try{switch(b.method){case'initialize':result={protocolVersion:'2025-03-26',capabilities:{tools:{listChanged:false}},serverInfo:{name:'note4-platform',version:'2.1.0'}};break;case'ping':result={};break;case'tools/list':{result={tools:this.toolDefs().filter(t=>(!grant?.tools||grant.tools.includes(t.name))&&(!auth.works||t.name!=='create_work'))};break;}case'tools/call':try{if(grant?.tools&&!grant.tools.includes(b.params.name))fail('Tool permission denied',403);result={content:[{type:'text',text:JSON.stringify(await this.callTool(b.params.name,b.params.arguments??{},auth))}]};}catch(e:any){result={isError:true,content:[{type:'text',text:e.message}]};}break;default:return json({jsonrpc:'2.0',id:b.id,error:{code:-32601,message:'Method not found'}});}return json({jsonrpc:'2.0',id:b.id,result});}catch(e:any){return json({jsonrpc:'2.0',id:b.id,error:{code:-32602,message:e.message}});}}
 async runAI(task:any,auth:any,userRt?:any){return runAgent(this,task,auth,userRt);}
}
