"""Run core cases, then separately audit omitted cases. Never substitute an audit for the first result."""
from pathlib import Path
import collections
import json
import os
import re
import subprocess
import sys
from time import monotonic
import observe as obs

TEMP=obs.TEMP
OUT=TEMP/'selected.json'
SAMPLE=json.loads(os.environ['SAMPLE'])
PLAN,=[row for line in (TEMP/'decision'/'decisions.jsonl').read_text().splitlines()
       if (row:=json.loads(line))['pr']==SAMPLE['pr']]
assert PLAN['tree']==SAMPLE['tree']
assert obs.git('rev-parse','HEAD')==PLAN['tree'] and obs.git('rev-parse','HEAD^')==PLAN['base']


def save(info):
    OUT.write_text(json.dumps(info,sort_keys=True,separators=(',',':'))+'\n')


def groups(stage,items):
    for start in range(0,len(items['unit']),12):
        yield 'unit',f'unit-{start//12}',items['unit'][start:start+12],[]
    by_project=collections.defaultdict(list)
    for name in items['e2e']:
        project,path=name.split('|')
        by_project[project].append(path.removeprefix('tests/e2e/'))
    for project,files in sorted(by_project.items()):
        assert project in ('acp','tui')
        yield 'e2e',project,files,[project]


def execute(info,stage,items,audit):
    for layer,group,files,projects in groups(stage,items):
        label=('audit-' if audit else '')+group
        dest=info['evidence'].setdefault(label,{'layer':layer,'files':{},'runs':{}})
        dest['files'][stage]=files
        records=dest['runs']
        if not audit and stage=='C' and 'B' in records and 'error' not in records['B']:
            check=dict(runs={layer:records},nonProductChanges=info['nonProductChanges'],
                       phases={'old':{layer:dest['files']['B']},'new':{layer:files}})
            if obs.reuse_allowed(check,layer):
                records['C']=dict(records['B'],reused='B',elapsed=0,testSeconds=0)
                save(info)
                continue
        obs.TEMP=TEMP/(label+'-'+stage)
        obs.TEMP.mkdir()
        obs.OUT=obs.TEMP/'scratch.json'
        batch=dict(phases={'new' if stage=='C' else 'old':{layer:files}},projects=projects,
                   runs={},points=info['points'])
        print(label,stage,len(files),flush=True)
        try:
            obs.run(batch,layer,stage,coverage=stage!='A' and (not audit or layer=='e2e'))
            records[stage]=batch['runs'][layer][stage]
        except (ValueError,KeyError,OSError,subprocess.SubprocessError) as e:
            reason=str(e)[:130] if type(e)==ValueError else type(e).__name__
            print('Incomplete',label,stage,reason,flush=True)
            records[stage]=dict(error=reason)
        save(info)


def dependencies():
    for p in PLAN['paths']:
        if p.endswith(('pnpm-lock.yaml','pnpm-workspace.yaml')):
            raise ValueError('dependency graph changed')
        if p.endswith('/package.json') or p=='package.json':
            docs=[json.loads(obs.git('show',PLAN[key]+':'+p)) for key in ('base','tree')]
            for doc in docs:
                doc.pop('scripts',None)
            assert docs[0]==docs[1], 'dependency manifest changed'


def run(audit):
    start=monotonic()
    if audit:
        info=obs.read(OUT)
        assert info['sample']==PLAN and 'main' in info['seconds']
        if not any(PLAN['probe'].values()):
            return
    else:
        dependencies()
        info=dict(sample=PLAN,points=obs.inventory(PLAN['base'],PLAN['tree']),evidence={},seconds={})
        save(info)
    for stage in ('AB' if audit else 'ABC'):
        oid=obs.checkout(info,stage)
        if audit:
            assert oid==info[stage+'Tree']
        else:
            info[stage+'Tree']=oid
            if stage=='B':
                info['nonProductChanges']=obs.git('diff','--no-renames','--name-only',oid,PLAN['tree']).splitlines()
        items=PLAN['probe' if audit else 'current' if stage=='C' else 'selected']
        execute(info,stage,items,audit)
    if audit:
        assert obs.checkout(info,'C')==info['CTree']
    info['seconds']['audit' if audit else 'main']=round(monotonic()-start,3)
    save(info)


def report():
    obs.note(f"### Advisory sample {SAMPLE['pr']} at `{PLAN['tree']}`")
    if not OUT.exists() or 'main' not in obs.read(OUT)['seconds']:
        obs.note('Incomplete observation. Check the steps. No score.')
        return
    info=obs.read(OUT)
    obs.note(f"Selected {len(PLAN['selected']['unit'])} old Vitest files and {len(PLAN['selected']['e2e'])} TUI/ACP pairs. "
             f"Included {len(PLAN['extra'])} additional changed scenarios. Seconds {info['seconds']}")
    for name,d in sorted(info['evidence'].items()):
        status=[]
        for key,r in d['runs'].items():
            if 'error' in r:
                status.append(f"{key} incomplete")
                continue
            counts=collections.Counter(r['status'].values())
            hits=''.join(r.get('coverage',{}).values())
            status.append(f"{key} {dict(counts)} loads {len(r['loads'])} hit {hits.count('+')}/{len(hits)} "
                          f"unknown {hits.count('?')}" + (' reused' if r.get('reused') else ''))
        obs.note(f"- {name} " + ' / '.join(status))
    obs.note('Audit groups were excluded from the selection and timed separately. No score for missing data or empty denominators.')


if __name__=='__main__':
    if sys.argv[1]=='summary':
        report()
    else:
        run(sys.argv[1]=='audit')
