"""Read-only observation in a disposable checkout. Persist each test result before optional analysis."""
from collections import Counter
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
from time import monotonic
from catalog import identity
from check_pool import runner
from matrix import CAT,git,ls

TMP=Path(os.environ['RUNNER_TEMP'])
TASK=json.loads(os.environ['TASK'])
PLAN,=[r for r in json.loads((TMP/'decision/plan.json').read_text()) if r['pr']==TASK['pr']]
assert PLAN['tree']==TASK['tree']==git('rev-parse','HEAD').strip()
assert PLAN['base']==git('rev-parse','HEAD^').strip()
OUT=TMP/'observed.json'
PRODUCT=[':(glob)packages/*/src/**',':(glob)apps/*/src/**',':(exclude)packages/testkit/**',
         ':(exclude,glob)**/*.test.ts',':(exclude,glob)**/*.spec.ts']
RESULT=dict(task=TASK,os=sys.platform,stages={},groups=[])


def save():
    pending=OUT.with_suffix('.tmp')
    pending.write_text(json.dumps(RESULT,sort_keys=True,separators=(',',':'))+'\n')
    pending.replace(OUT)


def checkout(stage):
    base,tree=PLAN['base'],PLAN['tree']
    ref=tree if stage=='C' else base
    git('restore','--source='+ref,'--staged','--worktree','--','.')
    if stage=='B':
        git('restore','--source='+tree,'--staged','--worktree','--',*PRODUCT)
        git('diff','--quiet',tree,'--',*PRODUCT)
        git('diff','--quiet',base,'--','tests','packages/testkit',':(glob)**/test/**',':(glob)**/tests/**')
    git('diff','--quiet')
    RESULT['stages'][stage]=git('write-tree').strip()
    save()


def units(report,files):
    actual={}
    for suite in report['testResults']:
        name=Path(suite['name']).relative_to(Path.cwd()).as_posix()
        assert name in files and name not in actual
        cases=[]
        for test in suite['assertionResults']:
            loc=test.get('location') or {}
            failure=' '.join(test.get('failureMessages',[]))
            kind=('timeout' if 'timed out' in failure.lower() else 'assertion' if 'AssertionError' in failure else
                  'type' if 'TypeError' in failure else 'other') if failure else ''
            cases.append([identity(test['fullName']),loc.get('line'),loc.get('column'),test['status'],kind])
        msg=suite.get('message') or ''
        missing=re.search(r"Cannot find module ['\"]([^'\"]+)['\"]",msg)
        actual[name]=dict(cases=cases,state=suite['status'],missing=identity(missing[1]) if missing else '')
    assert set(actual)==set(files)
    return actual


def scenario(report,files,project):
    assert not report['errors']
    actual={}
    for suite in report['suites']:
        path=suite['file'].replace('\\','/')
        assert path in files and path not in actual
        cases=[]
        for spec in suite['specs']:
            test,=spec['tests']
            assert test['projectName']==project
            result,=test['results']
            cases.append([identity(spec['title']),result['status'],result['duration']])
        actual[path]=cases
    assert set(actual)==set(files)
    for path,tests in actual.items():
        # --project also emits skipped titles belonging to other surfaces in this file.
        catalog=CAT[PLAN['catalog']][path]
        known={k for k,_,_ in catalog}
        eligible={k for k,projects,excluded in catalog if project in projects and sys.platform not in excluded}
        seen=Counter(t[0] for t in tests)
        assert eligible<=set(seen)<=known and max(seen.values())==1
        assert all(key in eligible or state=='skipped' for key,state,_ in tests)
    return actual


def node_records(output,files):
    actual={f:dict(cases=[],state='passed',missing='') for f in files}
    for test in map(json.loads,output.read_bytes().splitlines()):
        path=Path(test['file']).relative_to(Path.cwd()).as_posix()
        suite=actual[path]
        if test['state']=='failed':
            suite['state']='failed'
        if test['reason']=='testCodeFailure' and (not test.get('line') or test['name']==path):
            suite['missing']='node:load'
        else:
            suite['cases'].append([identity(test['name']),test.get('line'),test.get('column'),test['state'],test['reason']])
    assert all(s['cases'] or s['missing'] for s in actual.values())
    return actual


def measure(stage,files,project='unit',retry=False):
    if not files: return
    result=TMP/('report-'+str(len(RESULT['groups']))+'.json')
    item=dict(stage=stage,project=project,files=files,retry=retry)
    RESULT['groups'].append(item)
    save()
    env=os.environ.copy()
    cwd=Path.cwd()
    is_unit=project in ('unit','cli','cli-tui-dom','node:test')
    if project=='node:test':
        reporter=Path(__file__).with_name('node-results.mjs').resolve()
        command=['node','--test','--test-concurrency=2','--test-reporter='+str(reporter),
                 '--test-reporter-destination='+str(result),*files]
    elif is_unit:
        command=['node_modules/.bin/vitest','run','--maxWorkers=2','--includeTaskLocation',
                 '--reporter=json','--outputFile='+str(result),*files]
        if project!='unit': command.insert(2,'--project='+project)
    else:
        cwd=cwd/'tests/e2e'
        filters=[r'(^|[\\/])'+re.escape(Path(path).name)+'$' for path in files]
        command=['node','node_modules/@playwright/test/cli.js','test','--workers=2','--reporter=json',
                 '--project='+project,*filters]
        env.update(TESTKIT_CLI_BUILD='dist',PLAYWRIGHT_JSON_OUTPUT_FILE=str(result))
        if project=='desktop' and sys.platform=='win32':
            env.update(E2E_EXPECT_WINDOWS_BASH='fallback')
    start=monotonic()
    try:
        proc=sp.run(command,cwd=cwd,env=env,timeout=1200 if TASK.get('slow') else 200 if is_unit else 360,stdout=sp.PIPE,stderr=sp.STDOUT)
        item.update(exit=proc.returncode,cleanup=b'Timeout terminating' in proc.stdout)
        if project=='node:test':
            records=node_records(result,files)
        else:
            doc=json.loads(result.read_bytes())
            records=units(doc,files) if is_unit else scenario(doc,files,project)
        item['records']=records
        if proc.returncode:
            if is_unit:
                red=any(v['state']=='failed' or any(c[3]=='failed' for c in v['cases']) for v in records.values())
            else:
                red=any(c[1] in ('failed','timedOut') for v in records.values() for c in v)
            if not red: item['warning']='unexplained exit'
    except (ValueError,KeyError,AssertionError,TypeError,OSError,sp.SubprocessError) as error:
        item['error']=type(error).__name__
    item['seconds']=round(monotonic()-start,3)
    save()
    print(stage,project,len(files),item.get('exit'),item.get('error',''),item['seconds'],flush=True)
    if is_unit and 'error' in item and len(files)>1:
        for f in files: measure(stage,[f],project,retry=True)


def run_units():
    mode=TASK.get('mode','main')
    if mode=='main':
        start=TASK['offset']
        files=PLAN['unit'][start:start+12]
    else:
        batch=json.loads((TMP/'decision/extras.json').read_bytes())
        item,=[r for r in batch if all(r[k]==v for k,v in TASK.items())]
        files=item['files']
    current=ls(PLAN['tree'])
    if TASK.get('slow'):
        files=['apps/kimi-code/test/cli/v2-run-print.test.ts']
        assert TASK['pr']==6455 and files[0] in PLAN['unit']
    for stage in ('AB' if mode=='audit' or TASK.get('slow') else 'ABC'):
        checkout(stage)
        if mode=='tool' and stage=='B':
            scripts=[p for p in PLAN['paths'] if p.startswith(('scripts/','.github/workflows/')) and not p.endswith('.test.mjs')]
            if scripts:
                git('restore','--source='+PLAN['tree'],'--staged','--worktree','--',*scripts)
                git('diff','--quiet',PLAN['base'],'--',*files)
                RESULT['stages'][stage]=git('write-tree').strip()
        for project in ('unit','cli','cli-tui-dom','node:test'):
            group=[f for f in files if (stage!='C' or f in current) and project in runner(f)]
            for pos in range(0,len(group),4):
                measure(stage,group[pos:pos+4],project)


def run_e2e():
    check=TASK.get('check')
    contrast=TASK.get('contrast')
    driver=PLAN['pr']==6549 and bool(check=='web' or contrast)
    assert driver or not PLAN['driver']
    for stage,ref in [('A','base'),('C' if driver else 'B','tree')]:
        checkout(stage)
        source=TMP/('out-A' if ref=='base' else 'out-B')
        assert (source/'version').read_text().strip()==PLAN[ref]
        for folder in ['apps/kimi-code/dist','apps/kimi-code/web-dist','apps/kimi-code/native',
                       'apps/desktop/out','apps/desktop/desktop-dist']:
            if not (source/folder).exists(): continue
            dest=Path(folder)
            assert not git('ls-files','--',folder).strip()
            if dest.exists(): shutil.rmtree(dest)
            shutil.copytree(source/folder,dest)
        if contrast:
            for project,files in sorted(contrast.items()):
                measure(stage,files,project)
            continue
        if check:
            measure(stage,TASK['files'],check)
            continue
        for project,items in sorted(PLAN['e2e'][sys.platform].items()):
            if project in TASK.get('projects',[project]):
                measure(stage,[f for f,_ in items],project)


if __name__=='__main__':
    start=monotonic()
    save()
    if sys.argv[1] in ('unit','extra'): run_units()
    else: run_e2e()
    RESULT['seconds']=round(monotonic()-start,3)
    save()
    with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as note:
        print(f"Historical #{PLAN['pr']} on {sys.platform}. Read-only comparison. Incomplete groups are unknown.",file=note)
        for g in RESULT['groups']:
            state=Counter(c[3] if g['project'] in ('unit','cli','cli-tui-dom','node:test') else c[1] for x in g.get('records',{}).values()
                          for c in (x['cases'] if g['project'] in ('unit','cli','cli-tui-dom','node:test') else x))
            print('-',g['stage'],g['project'],dict(state),g.get('error',''),g.get('warning',''),g['seconds'],'s',file=note)
