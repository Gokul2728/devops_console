import pathlib, tempfile, os, subprocess, textwrap, re
source=pathlib.Path('deploy/aws/deploy-dashboard.sh').read_text()
reg='123456789012.dkr.ecr.ap-south-1.amazonaws.com'
old=f'{reg}/ops-dashboard:migrated'
digest='sha256:'+'a'*64
new=f'{reg}/ops-dashboard@{digest}'
# Only test harness substitutes the host root/config and lock locations.
# No genuine AWS, Docker or host configuration is touched.
for scenario in ('success','preflight-fail','health-fail','up-fail','bad-digest','already-running'):
    with tempfile.TemporaryDirectory() as d:
        p=pathlib.Path(d)
        (p/'bin').mkdir()
        (p/'project').mkdir()
        project=p/'project'
        expected= new if scenario=='already-running' else old
        (project/'compose.dashboard.yaml').write_text(f'services:\n  ops-dashboard:\n    image: {expected}\n    mem_limit: 1024m\n')
        for f in ['compose.proxy.yaml','compose.apps.yaml']:
            (project/f).write_text('services: {}\n')
        (p/'state').write_text(expected)
        conf=p/'config'
        conf.write_text(f'AWS_REGION=ap-south-1\nECR_REGISTRY={reg}\nPROJECT_DIR={project}\nDASHBOARD_HOST=dashboard.example.com\n')
        conf.chmod(0o600)
        script=p/'script.sh'
        script.write_text(source.replace('[[ $EUID == 0 ]]','[[ $EUID == '+str(os.getuid())+' ]]').replace('0:600',str(os.getuid())+':600').replace('/etc/opsdeck-deploy.conf',str(conf)).replace('/run/lock/opsdeck-dashboard-deploy.lock',str(p/'lock')))
        cmds={
            'docker': '''#!/usr/bin/env python3
import os,sys,pathlib,re
a=sys.argv[1:]; p=pathlib.Path(os.environ['MOCK_ROOT']); s=os.environ['SCENARIO']; state=p/'state'
with (p/'calls').open('a') as f: f.write(' '.join(a[:12])+'\\n')
if a[0]=='--config': sys.exit(0)
if a[:2]==['image','inspect'] or a[0]=='rm': sys.exit(0)
if a[0]=='info': print(p);sys.exit(0)
if a[0]=='inspect':
    if 'State.Health' in a[2]: print('unhealthy' if s=='health-fail' and '@sha256:' in state.read_text() else 'healthy')
    else: print(state.read_text())
    sys.exit(0)
if a[0]=='compose':
    if 'ps' in a: print('container-id');sys.exit(0)
    if 'run' in a: sys.exit(1 if s=='preflight-fail' else 0)
    if 'up' in a:
        img=re.search(r'(?m)^ +image: *(\\S+)',(p/'project'/'compose.dashboard.yaml').read_text()).group(1)
        state.write_text(img)
        sys.exit(1 if s=='up-fail' and '@sha256:' in img else 0)
sys.exit(2)
''',
            'aws':'#!/bin/sh\necho mock-token\n',
            'curl':'#!/bin/sh\nprintf \'{"status":"ready"}\\n\'\n',
            'df':'#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/mock 10000000 1 9999999 1%% /\\n"\n',
            'sleep':'#!/bin/sh\nexit 0\n'
        }
        for name, content in cmds.items():
            f=p/'bin'/name; f.write_text(content); f.chmod(0o755)
        env=os.environ.copy()
        env.update(PATH=str(p/'bin')+':'+env['PATH'],MOCK_ROOT=str(p),SCENARIO=scenario)
        proc=subprocess.run(['bash',str(script),'invalid' if scenario=='bad-digest' else digest],env=env,text=True,capture_output=True,timeout=30)
        final=(project/'compose.dashboard.yaml').read_text()
        success=scenario in ('success','already-running')
        assert (proc.returncode==0)==success,(scenario,proc.returncode,proc.stdout,proc.stderr)
        assert f'image: {new if success else old}' in final,(scenario,final,proc.stderr)
        assert 'mem_limit: 1024m' in final
        if scenario in ('health-fail','up-fail'):
            assert 'Previous dashboard restored and healthy.' in proc.stderr,proc.stderr
            assert (p/'state').read_text()==old
        if scenario=='preflight-fail':
            assert ' up -d ' not in (p/'calls').read_text()
        if scenario=='bad-digest': assert not (p/'calls').exists()
        print('PASS',scenario)
# Verify embedded Node preflight is valid JavaScript.
js=source.split("node --input-type=module -e '\n",1)[1].split("\n'\n",1)[0]
subprocess.run(['node','--input-type=module','--check'],input=js,text=True,check=True)
print('PASS preflight JavaScript syntax')
