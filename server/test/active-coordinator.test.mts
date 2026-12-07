import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mobileFixture, MOBILE_TEST_TOKEN } from './mobile-fixture.mjs';
import { Db } from '../src/db.mjs';
import { COORDINATOR_KEY } from '../src/coordinator.mjs';
async function fixture() {
 const f=await mobileFixture();f.fa.perms=[];const template=f.fa.sessions[0];
 f.fa.sessions=['jarl-a','jarl-b','worker'].map(id=>({...template,sessionId:id,name:id,tool:'codex',tmux:null,managed:true,writable:true,state:'idle',recipe:{cwd:template.cwd,tool:'codex',role:id==='worker'?'worker':'jarl'}}));
 await f.hub.refresh('test-node');
 const request=async(body?:any,token?:string)=>{const r=await fetch(f.base+'/api/settings/coordinator',{method:body?'POST':'GET',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{cookie:'longhall_sid=synthetic-mobile-panel-session'})},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json() as any};};
 const choose=(sid:string,revision:number,more:any={})=>request({machine:'test-node',sessionId:sid,expectedRevision:revision,confirm:true,...more});return{...f,request,choose};
}
test('active Jarl: confirmed web selection persists, transfers routing and preserves old sessions and queued recipients',async()=>{
 const f=await fixture();try{
  assert.equal((await f.request()).body.selection,null);
  const body={machine:'test-node',sessionId:'jarl-a',expectedRevision:0,confirm:true};
  assert.equal((await f.request(body,MOBILE_TEST_TOKEN)).status,403);
  const token=f.db.createServiceToken('selection-dispatcher',['read','sessions']);assert.equal((await f.request(body,token)).status,403);
  assert.equal((await f.choose('jarl-a',0,{confirm:false})).status,400);
  const first=await f.choose('jarl-a',0);assert.equal(first.status,200,JSON.stringify(first));
  const reopened=new Db(f.cfg.dbPath);try{assert.equal(reopened.kvGet<any>(COORDINATOR_KEY).sessionId,'jarl-a');}finally{reopened.close();}
  const ctx={actor:'service:test',service:true};assert.equal((await f.hub.call(ctx,'test-node','sessions.get',{sessionId:'jarl'})).sessionId,'jarl-a');
  const worker=f.hub.tree()[0].dirs.flatMap(d=>d.sessions).find(s=>s.sessionId==='worker')!;
  assert.deepEqual(f.srv.worker.peersOf('test-node',worker).filter(p=>p.why==='coordinator').map(p=>p.sessionId),['jarl-a']);
  const sent:string[]=[];f.fa.handlers['sessions.send']=p=>{if(f.fa.sessions.find(s=>s.sessionId===p.sessionId)?.dialog)throw Object.assign(new Error('Decision open'),{code:-32011});sent.push(p.sessionId);return{ok:true};};
  f.fa.sessions[0].state='permission';f.fa.sessions[0].dialog={kind:'question'};
  const q=await f.srv.inbox.send({kind:'web',id:'fixture'},{actor:'web:fixture',service:false},'test-node','jarl-a',{text:'accepted earlier',queue:true},p=>f.hub.call(ctx,'test-node','sessions.send',p));assert.equal(q.queued,true);
  assert.equal((await f.choose('jarl-b',1)).status,200);assert.equal((await f.choose('jarl-a',1)).status,409);
  await f.hub.call(ctx,'test-node','sessions.send',{sessionId:'jarl',text:'new report'});assert.deepEqual(sent,['jarl-b']);
  assert.deepEqual(f.srv.worker.peersOf('test-node',worker).filter(p=>p.why==='coordinator').map(p=>p.sessionId),['jarl-b']);
  f.fa.sessions[0].state='idle';delete f.fa.sessions[0].dialog;await f.srv.inbox.sweep();assert.deepEqual(sent,['jarl-b','jarl-a']);
  assert.deepEqual(f.fa.sessions.slice(0,2).map(s=>s.recipe.role),['jarl','jarl']);
  assert.ok(!f.fa.calls.some(c=>['sessions.kill','sessions.restart','sessions.set'].includes(c.method)));
  assert.equal(f.db.auditList(100).filter(a=>a.method==='settings.coordinator').length,2);
  const oldToken=f.db.createServiceToken('old-relay',['read','relay'],{machine:'test-node',sessionId:'jarl-a'});
  const r=await fetch(f.base+'/api/machines/test-node/sessions/worker/relay',{method:'POST',headers:{authorization:`Bearer ${oldToken}`,'content-type':'application/json'},body:JSON.stringify({quote:'Synthetic decision',subject:'Fixture',requestId:'test-relay',decidedAt:new Date().toISOString()})});assert.equal(r.status,403);assert.equal(f.db.relays().length,0);
 }finally{await f.close();}
});
test('active Jarl: eligibility, concurrent choices, unavailable selection and machine scope fail closed',async()=>{
 const f=await fixture();try{
  const s=f.fa.sessions[0];
  for(const change of [{managed:false},{writable:false},{state:'ended'},{tool:'other'},{recipe:{role:'jarl',adopted:true}},{recipe:{role:'worker'}}]){const before={...s};Object.assign(s,change);assert.equal((await f.choose('jarl-a',0)).status,409);Object.assign(s,before);}
  assert.equal((await f.choose('jarl',0)).status,400);assert.equal((await f.choose('jarl-',0)).status,409);
  const results=await Promise.all([f.choose('jarl-a',0),f.choose('jarl-b',0)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const selected=f.hub.coordinatorSelection()!,chosen=f.fa.sessions.find(s=>s.sessionId===selected.sessionId)!;chosen.state='ended';
  await assert.rejects(f.hub.call({actor:'web:test'},'test-node','sessions.get',{sessionId:'jarl'}),(e:any)=>e.code==='COORDINATOR_UNAVAILABLE');
  assert.equal(f.hub.coordinatorSelection()!.sessionId,selected.sessionId);
  f.db.kvSet(COORDINATOR_KEY,{...selected,machine:'other-node'});
  await assert.rejects(f.hub.call({actor:'web:test'},'test-node','sessions.get',{sessionId:'jarl'}),(e:any)=>e.code==='COORDINATOR_MACHINE');
 }finally{await f.close();}
});

test('active Jarl changes during alias write guards refuse delivery without replay', async () => {
 const f=await fixture();
 try {
  await f.choose('jarl-a',0);
  const selected=f.hub.coordinatorSelection()!;
  const sent:string[]=[];
  f.fa.handlers['sessions.send']=p=>{sent.push(p.sessionId);return {ok:true};};
  f.fa.handlers['sessions.get']=p=>{
   const target=f.fa.sessions.find(s=>s.sessionId===p.sessionId);
   f.db.kvSet(COORDINATOR_KEY,{...selected,sessionId:'jarl-b',revision:2});
   return target;
  };
  await assert.rejects(f.hub.call({actor:'service:test',service:true},'test-node','sessions.send',{sessionId:'jarl',text:'do not replay'}),(e:any)=>e.code==='COORDINATOR_CHANGED');
  assert.deepEqual(sent,[]);
 }finally{await f.close();}
});

// ---------- 0.23.1: the selection follows a restarted coordinator (same name, old session gone or ended) ----------
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(pred:()=>boolean|Promise<boolean>,ms=5000){const t0=Date.now();while(Date.now()-t0<ms){if(await pred())return;await sleep(20);}throw new Error('condition not met in time');}
const restarted=(f:any,id:string,name:string,extra:any={})=>({...f.fa.sessions[0],sessionId:id,name,state:'idle',...extra,recipe:{...f.fa.sessions[0].recipe,role:'jarl'}});

test('0.23.1: the active Jarl follows a restart with the same name: revision, audit, event, once; manual choice after it',async()=>{
 const f=await fixture();try{
  f.fa.sessions[0].name='coordinator';assert.equal((await f.choose('jarl-a',0)).status,200);
  const events:any[]=[];f.hub.on('event',(e:any)=>{if(e.type==='settings'&&e.key==='coordinator')events.push(e);});
  // the old session ends; the user starts the coordinator again under the same name
  f.fa.sessions[0].state='ended';f.fa.sessions.push(restarted(f,'jarl-a-2','coordinator'));
  await f.hub.refresh('test-node');
  const sel=f.hub.coordinatorSelection()!;
  assert.deepEqual({machine:sel.machine,sessionId:sel.sessionId,name:sel.name,revision:sel.revision,changedBy:sel.changedBy},{machine:'test-node',sessionId:'jarl-a-2',name:'coordinator',revision:2,changedBy:'auto:restart'});
  const audit=f.db.auditList(100).filter((a:any)=>a.method==='settings.coordinator');
  assert.equal(audit.length,2);
  const auto=audit.find((a:any)=>a.actor==='auto:restart')!;
  const p=typeof auto.params==='string'?JSON.parse(auto.params):auto.params;
  assert.equal(p.automatic,true);assert.equal(p.previous.sessionId,'jarl-a');assert.equal(p.selection.sessionId,'jarl-a-2');
  assert.equal(events.length,1);assert.equal(events[0].selection.sessionId,'jarl-a-2');
  // exactly once: later refreshes leave it
  await f.hub.refresh('test-node');await sleep(250);
  assert.equal(f.hub.coordinatorSelection()!.revision,2);assert.equal(events.length,1);
  // a selection whose name is only the session id never follows (no name to match)
  assert.equal((await import('../src/coordinator.mjs')).restartedCoordinator({...sel,name:sel.sessionId},'test-node',[{...f.fa.sessions[0],sessionId:'x',name:sel.sessionId}]),null);
  // the alias resolves to the new session
  assert.equal((await f.hub.call({actor:'service:test',service:true},'test-node','sessions.get',{sessionId:'jarl'})).sessionId,'jarl-a-2');
  // manual choice with the new revision works (the old one is refused)
  assert.equal((await f.choose('jarl-b',1)).status,409);
  const manual=await f.choose('jarl-b',2);assert.equal(manual.status,200);assert.equal(manual.body.selection?.revision ?? f.hub.coordinatorSelection()!.revision,3);
  assert.notEqual(f.hub.coordinatorSelection()!.changedBy,'auto:restart');
 }finally{await f.close();}
});

test('0.23.1: follows when the old session is gone from the list, and on alias resolution before a refresh',async()=>{
 const f=await fixture();try{
  f.fa.sessions[0].name='coordinator';assert.equal((await f.choose('jarl-a',0)).status,200);
  // stop the poll from seeing it first: the alias path resolves the restart itself
  const m:any=(f.hub as any).machines.get('test-node');
  f.fa.sessions=f.fa.sessions.filter((s:any)=>s.sessionId!=='jarl-a');f.fa.sessions.push(restarted(f,'jarl-a-2','coordinator'));
  const got=await f.hub.call({actor:'service:test',service:true},'test-node','sessions.get',{sessionId:'jarl'});
  assert.equal(got.sessionId,'jarl-a-2');
  assert.equal(f.hub.coordinatorSelection()!.sessionId,'jarl-a-2');assert.equal(f.hub.coordinatorSelection()!.revision,2);
  assert.ok(m);
 }finally{await f.close();}
});

test('0.23.1: does not follow with another name, two candidates, the old session alive, or a stale machine',async()=>{
 const f=await fixture();try{
  f.fa.sessions[0].name='coordinator';assert.equal((await f.choose('jarl-a',0)).status,200);
  const keep=async(why:string)=>{await f.hub.refresh('test-node');const s=f.hub.coordinatorSelection()!;assert.equal(s.sessionId,'jarl-a',why);assert.equal(s.revision,1,why);};
  // old alive (idle) and a second session with the same name: never taken over
  f.fa.sessions.push(restarted(f,'jarl-a-2','coordinator'));await keep('old session alive');
  // another name
  f.fa.sessions[0].state='ended';f.fa.sessions=f.fa.sessions.filter((s:any)=>s.sessionId!=='jarl-a-2');f.fa.sessions.push(restarted(f,'other','coordinator-2'));await keep('different name');
  // two eligible sessions with that name
  f.fa.sessions.push(restarted(f,'jarl-a-2','coordinator'),restarted(f,'jarl-a-3','coordinator'));await keep('two candidates');
  // a role alone (same name but not eligible: worker role) never takes it over
  f.fa.sessions=f.fa.sessions.filter((s:any)=>s.sessionId!=='jarl-a-3');f.fa.sessions.find((s:any)=>s.sessionId==='jarl-a-2').recipe.role='worker';await keep('not eligible');
  f.fa.sessions.find((s:any)=>s.sessionId==='jarl-a-2').recipe.role='jarl';
  // a stale machine (unknown is not ended)
  const m:any=(f.hub as any).machines.get('test-node');
  m.stale=true;assert.equal(f.hub.followCoordinator('test-node',f.fa.sessions),null);assert.equal(f.hub.coordinatorSelection()!.sessionId,'jarl-a');
  m.stale=false;
  // an offline machine
  const st=m.conn.status;Object.defineProperty(m.conn,'status',{value:'offline',configurable:true,writable:true});
  assert.equal(f.hub.followCoordinator('test-node',f.fa.sessions),null);assert.equal(f.hub.coordinatorSelection()!.sessionId,'jarl-a');
  Object.defineProperty(m.conn,'status',{value:st,configurable:true,writable:true});delete m.conn.status;
  // a selection on another machine is never moved
  assert.equal(f.hub.followCoordinator('other-node',f.fa.sessions),null);
 }finally{await f.close();}
});

test('0.23.1: reports collected for the ended coordinator wait, then follow the restarted session in order; direct messages fail',async()=>{
 const f=await fixture();try{
  f.fa.sessions[0].name='coordinator';assert.equal((await f.choose('jarl-a',0)).status,200);
  const sent:string[]=[];f.fa.handlers['sessions.send']=p=>{sent.push(`${p.sessionId}:${p.text}`);return{ok:true};};
  const ctx={actor:'service:worker',service:true};
  // the coordinator is busy: the reports are collected on the hub
  f.fa.sessions[0].state='working';await f.hub.refresh('test-node');
  f.srv.inbox.collect(ctx,'test-node','jarl-a','first report','question');
  f.srv.inbox.collect(ctx,'test-node','jarl-a','second report','blocker');
  const direct=f.db.inboxAdd({machine:'test-node',sessionId:'jarl-a',text:'direct',force:false,submit:true,confirm:false,actor:'web:x',service:false,reason:'test',kind:null,batch:null,notBefore:null} as any);
  // it ends; the hub has not seen a restart yet: the collected reports stay queued, the direct message fails
  f.fa.sessions[0].state='ended';await f.srv.inbox.sweep();
  const open=f.db.inboxOpen('test-node','jarl-a');
  assert.deepEqual(open.map((r:any)=>r.text),['first report','second report']);
  assert.equal(f.db.inboxList('test-node','jarl-a').find((r:any)=>r.id===direct)?.status,'failed');
  // the restart is seen: the selection follows and the reports are re-addressed and delivered together, in order
  f.fa.sessions.push(restarted(f,'jarl-a-2','coordinator'));await f.hub.refresh('test-node');
  assert.equal(f.hub.coordinatorSelection()!.sessionId,'jarl-a-2');
  await until(async()=>{await f.srv.inbox.sweep();return sent.length>0;});
  assert.equal(sent.length,1);assert.ok(sent[0].startsWith('jarl-a-2:'));
  assert.ok(sent[0].indexOf('second report')<sent[0].indexOf('first report'),'blocker first (the batch order), both in one delivery');
  assert.equal(f.db.inboxOpen('test-node','jarl-a').length,0);
 }finally{await f.close();}
});

test('0.23.9: the selected coordinator relays with its own session token; relay tokens follow the selection',async()=>{
 const f=await fixture();try{
  const post=async(token:string,path:string,body:any)=>{const r=await fetch(f.base+path,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)});return{status:r.status,body:await r.json() as any};};
  const decision=(requestId:string)=>({quote:'Synthetic decision',subject:'Fixture',requestId,decidedAt:'2026-01-01T10:00:00Z'});
  const own=(token:string,requestId:string,sessionId='worker')=>post(token,'/api/worker/relay',{machine:'test-node',sessionId,...decision(requestId)});
  const bound=(name:string)=>JSON.parse(f.db.serviceTokens().find((t:any)=>t.name===name).relay_binding).sessionId;
  const at=(sid:string)=>({machine:'test-node',sessionId:sid});
  const tokA=f.db.createServiceToken('worker-a',['worker'],at('jarl-a')),tokB=f.db.createServiceToken('worker-b',['worker'],at('jarl-b')),tokW=f.db.createServiceToken('worker-w',['worker'],at('worker'));
  const file=f.db.createServiceToken('coordinator-relay',['read','relay'],at('jarl-a'));
  const other=f.db.createServiceToken('other-relay',['read','relay'],at('worker'));
  const sent:string[]=[];f.fa.handlers['sessions.send']=(p:any)=>{sent.push(p.sessionId);return{ok:true};};
  // a role alone is not enough for a session token: an explicit selection of exactly that session is required
  assert.equal((await own(tokA,'r0')).status,403);assert.equal(f.db.relays().length,0);
  assert.equal((await f.choose('jarl-a',0)).status,200);
  const first=await own(tokA,'r1');assert.equal(first.status,200,JSON.stringify(first.body));
  assert.equal(first.body.relay.delivery,'delivered');assert.deepEqual(first.body.relay.source,at('jarl-a'));assert.equal(first.body.relay.actor,'service:worker-a');
  assert.deepEqual(sent,['worker']);
  assert.equal((await own(tokA,'r1')).body.duplicate,true);assert.deepEqual(sent,['worker']);
  // another coordinator-role session, an ordinary session and a dispatcher token cannot
  for(const denied of [tokB,tokW])assert.equal((await own(denied,'r2')).status,403);
  assert.equal((await own(f.db.createServiceToken('dispatcher-x',['read','sessions','orders']),'r2')).status,403);
  // the session token opens nothing but the worker routes
  assert.equal((await post(tokA,'/api/machines/test-node/sessions/worker/relay',decision('r3'))).status,403);
  // the role is still checked live
  f.fa.sessions[0].recipe.role='worker';assert.equal((await own(tokA,'r4')).status,403);f.fa.sessions[0].recipe.role='jarl';
  // the user chooses another coordinator: the relay token bound to the previous one moves, others stay
  f.fa.sessions[1].name='coordinator';assert.equal((await f.choose('jarl-b',1)).status,200);
  assert.equal(bound('coordinator-relay'),'jarl-b');assert.equal(bound('other-relay'),'worker');assert.equal(bound('worker-a'),'jarl-a');
  const rebind=f.db.auditList(100).filter((a:any)=>a.method==='service-token.rebind');assert.equal(rebind.length,1);
  const rp=typeof rebind[0].params==='string'?JSON.parse(rebind[0].params):rebind[0].params;
  assert.deepEqual(rp.tokens,['coordinator-relay']);assert.equal(rp.from.sessionId,'jarl-a');assert.equal(rp.to.sessionId,'jarl-b');
  assert.ok(!JSON.stringify(f.db.auditList(100)).includes(file),'no token value in the audit');
  assert.equal((await own(tokA,'r5')).status,403);
  const viaB=await own(tokB,'r5');assert.equal(viaB.status,200);assert.deepEqual(viaB.body.relay.source,at('jarl-b'));
  const viaFile=await post(file,'/api/machines/test-node/sessions/worker/relay',decision('r6'));
  assert.equal(viaFile.status,200,JSON.stringify(viaFile.body));assert.deepEqual(viaFile.body.relay.source,at('jarl-b'));
  // the coordinator is restarted under the same name: selection and relay token follow, the new session token works
  f.fa.sessions[1].state='ended';f.fa.sessions.push(restarted(f,'jarl-b-2','coordinator'));
  await until(async()=>{await f.hub.refresh('test-node');return f.hub.coordinatorSelection()!.sessionId==='jarl-b-2';});
  assert.equal(bound('coordinator-relay'),'jarl-b-2');
  assert.equal(f.db.auditList(100).filter((a:any)=>a.method==='service-token.rebind'&&a.actor==='auto:restart').length,1);
  assert.equal((await own(tokB,'r7')).status,403);
  const tokB2=f.db.createServiceToken('worker-b2',['worker'],at('jarl-b-2'));
  assert.equal((await own(tokB2,'r7')).status,200);
  assert.equal((await post(file,'/api/machines/test-node/sessions/worker/relay',decision('r8'))).status,200);
  assert.equal(f.db.relays().filter((r:any)=>r.delivery==='delivered').length,5);
 }finally{await f.close();}
});
