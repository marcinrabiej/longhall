import '../../testing/tmpclean.mjs'; // removes the temp dirs this file creates, on exit
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, cpSync, readFileSync, rmSync, symlinkSync, statSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { paths, write, json, quote, run, nameCheck, portCheck } from '../core.mjs';
import { renderService } from '../services.mjs';
import { configureMcp, removeMcp, verifyMcp } from '../tools.mjs';
import { createServer } from 'node:http';
import { hubOperation, sshArgs } from '../pairing.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(realpathSync('/tmp'),'lh-wizard-'));
  const p = paths(realpathSync(dir));
  mkdirSync(join(p.share,'installer'),{recursive:true});
  cpSync(new URL('../../agent/build/armory/toml.mjs',import.meta.url),join(p.share,'installer/toml.mjs'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return p;
}
test('shell values cannot execute commands; paths reject broad roots and symlink traversal', t => {
  const value = "spaces ' $(echo bad); `echo bad`";
  assert.equal(run('/bin/sh',['-c',`printf %s ${quote(value)}`]),value);
  for (const p of ['/', homedir(), join(homedir(),'.codex'), join(homedir(),'.local/share/longhall'),'/tmp/a\nb']) assert.throws(() => paths(p));
  const p=fixture(t); symlinkSync(p.root,join(p.root,'link'));
  assert.throws(() => paths(join(p.root,'link','new')),/symlink/);
});
test('atomic secret writes are private and refuse symlink overwrite', t => {
  const p=fixture(t), file=join(p.config,'secret'); write(file,'first'); write(file,'second');
  assert.equal(readFileSync(file,'utf8'),'second'); assert.equal(statSync(file).mode & 0o777,0o600);
  symlinkSync(file,join(p.config,'link')); assert.throws(() => write(join(p.config,'link'),'bad'),/symlink/);
  assert.equal(readFileSync(file,'utf8'),'second');
});
test('validation rejects SSH options, invalid identifiers and ports', () => {
  for (const name of ['a','../host','a b','host;echo']) assert.throws(() => nameCheck(name));
  for (const port of [0,22,65536,'wat']) assert.throws(() => portCheck(port));
  for (const hub of ['-oProxyCommand=evil','user@host;echo','$(id)']) assert.throws(() => sshArgs({hub}));
  assert.ok(sshArgs({hub:'dev@hub.example'}).includes('StrictHostKeyChecking=yes'));
});
test('launchd and systemd carry explicit isolation, restart and safely escaped arguments', () => {
  const p={root:'/home/user/longhall & test',state:'/home/user/longhall & test/state',config:'/home/user/longhall & test/config',id:'longhall-123'};
  const mac=renderService(p,'agent',['/opt/node','a<&"b'],'darwin');
  assert.match(mac,/a&lt;&amp;&quot;b/); assert.match(mac,/LONGHALL_STATE_DIR/); assert.match(mac,/KeepAlive/);
  const linux=renderService(p,'hub',['/opt/node','a"b%$'],'linux');
  assert.match(linux,/a\\"b%%\$\$/); assert.match(linux,/Restart=on-failure/); assert.match(linux,/UMask=0077/);
});
test('MCP setup is repeatable for all tools; uninstall preserves unrelated edits', async t => {
  const p=fixture(t);
  const tools=[{id:'claude',file:join(p.root,'claude.json'),installed:true},{id:'codex',file:join(p.root,'config.toml'),installed:true},{id:'antigravity',file:join(p.root,'agy.json'),installed:true}];
  json(tools[0].file,{theme:'dark',mcpServers:{other:{command:'other'}}});
  write(tools[1].file,'# keep this\nmodel = "model-x"\n[mcp_servers.other]\ncommand = "other"\n');
  json(tools[2].file,{mcpServers:{other:{command:'other'}}});
  await configureMcp(p,tools,'http://127.0.0.1:8740');
  assert.match(await verifyMcp(p), /3 owned/);
  const once=tools.map(x => readFileSync(x.file,'utf8'));
  await configureMcp(p,tools,'http://127.0.0.1:8740');
  assert.deepEqual(tools.map(x => readFileSync(x.file,'utf8')),once);
  const claude=JSON.parse(readFileSync(tools[0].file,'utf8'));claude.theme='light';json(tools[0].file,claude);
  await removeMcp(p); await removeMcp(p);
  assert.equal(JSON.parse(readFileSync(tools[0].file,'utf8')).theme,'light');
  for (const x of tools) { assert.match(readFileSync(x.file,'utf8'),/other/); assert.doesNotMatch(readFileSync(x.file,'utf8'),/mcp-token/); }
  assert.match(readFileSync(tools[1].file,'utf8'),/# keep this/);
});
test('MCP never takes over another installation or destroys an edited registration', async t => {
  const p=fixture(t), tool={id:'claude',file:join(p.root,'claude.json'),installed:true};
  json(tool.file,{mcpServers:{longhall:{command:'custom'}}});
  await assert.rejects(configureMcp(p,[tool],'http://localhost'),/not owned/);
  json(tool.file,{}); await configureMcp(p,[tool],'http://localhost');
  const obj=JSON.parse(readFileSync(tool.file,'utf8'));obj.mcpServers.longhall.command='changed';json(tool.file,obj);
  await assert.rejects(verifyMcp(p),/changed/);
  await assert.rejects(removeMcp(p),/edited/);
  assert.equal(JSON.parse(readFileSync(tool.file,'utf8')).mcpServers.longhall.command,'changed');
});
test('malformed or inline Codex config is refused without data loss', async t => {
  const p=fixture(t), tool={id:'codex',file:join(p.root,'config.toml'),installed:true};
  write(tool.file,'not valid toml !');
  await assert.rejects(configureMcp(p,[tool],'http://localhost'));
  assert.equal(readFileSync(tool.file,'utf8'),'not valid toml !');
});


test('SSH pairing reuses identity and credentials, rejects takeover, and removal tolerates interruption', async t => {
  const p=fixture(t);
  let machines=[];
  const api=createServer(async(req,res)=>{
    let body='';for await(const c of req) body+=c;
    const input=body?JSON.parse(body):{};
    res.setHeader('content-type','application/json');
    if(req.url==='/api/machines') res.end(JSON.stringify({machines}));
    else if(req.url==='/api/machines/attach') {machines.push({name:input.name,status:'online'});res.end('{}');}
    else if(req.url.endsWith('/remove')) {machines=[];res.end('{}');}
    else res.end('{}');
  });
  await new Promise(r=>api.listen(0,'127.0.0.1',r));
  t.after(()=>api.close());
  const port=api.address().port;
  json(join(p.config,'server.json'),{host:'127.0.0.1',port,token:'test-admin'});
  // A standalone CLI fixture isolates credential plumbing from server's existing token tests.
  write(join(p.share,'server/server.mjs'), `
    if (process.argv.includes('--revoke')) console.log('revoked');
    else if (process.argv[2] !== 'host-pairing') throw new Error('Direct token creation forbidden');
    else if (process.argv[3] === 'issue') console.log(JSON.stringify({code:'x'.repeat(43)}));
    else {
      let text=''; for await(const c of process.stdin) text+=c;
      if(JSON.parse(text).code !== 'x'.repeat(43)) throw new Error('Missing shared code');
      console.log(JSON.stringify({token:'test-service-token',tokenName:'wizard-fixture'}));
    }
  `);
  const body={name:'test-peer',installId:'11111111-1111-1111-1111-111111111111',localPort:port,mcp:true};
  const manifest={mode:'hub',service:'none'};
  const first=await hubOperation(p,manifest,'provision',body);
  assert.deepEqual(await hubOperation(p,manifest,'provision',body),first);
  await assert.rejects(hubOperation(p,manifest,'provision',{...body,installId:'22222222-2222-2222-2222-222222222222'}),/identity differs/);
  assert.equal(statSync(join(p.config,'paired-hosts/test-peer.json')).mode & 0o777,0o600);
  write(first.socket,'fixture');
  await hubOperation(p,manifest,'finish',{...body,enroll:['claude','codex','antigravity']});
  assert.equal(machines.length,1);
  await hubOperation(p,manifest,'remove',body);
  await hubOperation(p,manifest,'remove',body);
  assert.equal(machines.length,0);
});
