import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { listEc2 } from '../server/aws.mjs';
import { listWorkflowRuns } from '../server/github.mjs';
import { createLocalServer } from '../server/local.mjs';
import { createRehearsals, restoreStep, maintenanceStep } from '../public/rehearsal.js';

test('EC2 keeps successful regions, labels partial results, and bounds CLI arguments', async () => {
  const result = await listEc2('ap-south-1,us-east-1,ap-south-1', async (file, args) => {
    assert.equal(file, 'aws');
    assert.deepEqual(args.slice(0, 4), ['ec2', 'describe-instances', '--region', args[3]]);
    if (args[3] === 'us-east-1') throw Object.assign(new Error('private'), { stderr: 'UnauthorizedOperation' });
    return { stdout: JSON.stringify({
      Reservations: [{ Instances: [{
        InstanceId:'i-123', InstanceType:'t3.small', State:{ Name:'running' },
        Tags:[{Key:'Name',Value:'staging-worker'}], PrivateIpAddress:'10.0.0.30'
      }] }],
      NextToken:'private-pagination-value'
    }) };
  });
  assert.deepEqual(result.regions[0], { region:'ap-south-1', limited:true, instances:[
    { id:'i-123', name:'staging-worker', region:'ap-south-1', state:'running', size:'t3.small' }
  ] });
  assert.match(result.regions[1].error, /credentials/);
  assert.equal(result.regions.length, 2);
  await assert.rejects(listEc2('--endpoint-url'), /valid AWS region/);
});

test('GitHub discovery sends a scoped read, normalizes data and builds canonical run links', async () => {
  const result = await listWorkflowRuns('org/repo','fixture',async (url,request) => {
    assert.equal(url.href,'https://api.github.com/repos/org/repo/actions/runs?per_page=25');
    assert.equal(request.method,'GET');
    assert.equal(request.redirect,'error');
    assert.equal(request.headers.Authorization,'Bearer fixture');
    return Response.json({ workflow_runs:[
      { id:23,name:'Test',head_branch:'main',head_sha:'abc',conclusion:'success',
        html_url:'https://arbitrary.invalid',created_at:'2026-11-25T10:00:00Z' }
    ] });
  });
  assert.equal(result.runs[0].url,'https://github.com/org/repo/actions/runs/23');
  assert.doesNotMatch(JSON.stringify(result),/arbitrary|fixture/);
  await assert.rejects(listWorkflowRuns('org/..','fixture'),/owner\/repository/);
});

test('local runtime keeps provider routes read-only, caches results and rejects cross-origin requests', async () => {
  let calls = 0;
  let clock = 10_000;
  const server = createLocalServer({
    token:'fixture', clock:() => clock, fetcher:async url => {
      calls++;
      assert.equal(url.origin,'https://api.digitalocean.com');
      return Response.json({ droplets:[{ id:1, name:'sample', status:'active' }] });
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const url = 'http://127.0.0.1:' + server.address().port;
    const path = url + '/api/digitalocean/droplets';
    assert.equal((await fetch(path,{method:'POST'})).status,405);
    assert.equal((await fetch(path,{headers:{Origin:'http://localhost:1234'}})).status,403);
    assert.equal((await fetch(path,{headers:{'sec-fetch-site':'same-site'}})).status,403);
    assert.equal((await fetch(url+'/server/local.mjs')).status,404);
    const first = await fetch(path);
    assert.equal(first.headers.get('cache-control'),'no-store');
    assert.deepEqual((await first.json()).droplets[0],{id:1,name:'sample',state:'Running',size:'Unknown',region:'Unknown'});
    await fetch(path);
    assert.equal(calls,1);
    clock += 60_001;
    await Promise.all([fetch(path),fetch(path)]);
    assert.equal(calls,2);
    assert.equal((await fetch(url+'/api/aws/instances')).status,503);
    assert.equal((await fetch(url+'/api/github/workflows')).status,503);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('the sample restore requires validation and a separate reviewer before cutover', () => {
  const { restore } = createRehearsals();
  assert.throws(() => restoreStep(restore,'start','12:12'),/prior restore step/);
  restoreStep(restore,'start','10:35');
  assert.throws(() => restoreStep(restore,'request'),/prior restore step/);
  restoreStep(restore,'validate');
  restoreStep(restore,'request');
  assert.throws(() => restoreStep(restore,'approve','operator'),/requesting operator/);
  assert.throws(() => restoreStep(restore,'cutover'),/prior restore step/);
  restoreStep(restore,'approve','reviewer');
  restoreStep(restore,'cutover');
  assert.equal(restore.stage,'Succeeded');
});

test('maintenance retries only the verified failure and reconciles an uncertain outcome', () => {
  const { maintenance } = createRehearsals();
  maintenanceStep(maintenance,'run');
  assert.throws(() => maintenanceStep(maintenance,'retry','sandbox-01'),/confirmed failure/);
  assert.throws(() => maintenanceStep(maintenance,'retry','sandbox-03'),/confirmed failure/);
  maintenanceStep(maintenance,'retry','sandbox-02');
  maintenanceStep(maintenance,'reconcile','sandbox-03');
  assert.deepEqual(maintenance.hosts.map(host => host.attempts),[1,2,1]);
  assert.deepEqual(maintenance.hosts.map(host => host.status),['Succeeded','Succeeded','Succeeded']);
});
