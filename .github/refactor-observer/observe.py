"""Read-only PR observation. Never change PR status based on a historical test."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from time import monotonic

HERE = Path(__file__).resolve().parent
ROOT = Path.cwd()
TEMP = Path(os.environ.get('RUNNER_TEMP', '/tmp'))
OUT = TEMP / 'observation.json'
PRODUCT = [':(glob)packages/*/src/**', ':(glob)apps/*/src/**',
           ':(exclude)packages/testkit/**', ':(exclude,glob)**/*.test.ts', ':(exclude,glob)**/*.spec.ts']


def read(path):
    return json.loads(path.read_text())


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def changed(base, tree):
    return git('diff', '--name-only', '-M', base, tree).splitlines()


def select(paths):
    # Bounded pilot: choose at most one paired target per change.
    return [t for t in read(HERE/'targets.json') if t[0] in paths]


def note(message):
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as stream:
        print(message, file=stream)


def plan():
    pr = read(Path(os.environ['GITHUB_EVENT_PATH']))['pull_request']
    # The PR payload's base can lag the actual test merge. Pair both trees from the checkout.
    current = dict(pr=pr['number'], base=git('rev-parse','HEAD^1'), head=pr['head']['sha'], tree=os.environ['GITHUB_SHA'])
    print('merge', current['tree'], 'first parent', current['base'], 'payload base', pr['base']['sha'],
          'second parent', git('rev-parse','HEAD^2'), 'PR head', current['head'])
    check(git('rev-parse','HEAD') == current['tree'], 'unexpected event tree')
    check(git('rev-parse','HEAD^2') == current['head'], 'PR head is not the second parent')
    matched = select(changed(current['base'],current['tree']))
    # Only the owner's draft is enabled by the workflow. Other PRs are pinned snapshots.
    rows = ([current] if matched else []) + [s for s in read(HERE/'samples.json') if s['head']]
    note(f"PR #{current['pr']} at `{current['tree']}` · {len(matched)} matched targets. "
         f"Unmatched changes have no estimate. {len(rows)} observations including the pilot snapshots.")
    with open(os.environ['GITHUB_OUTPUT'], 'a') as stream:
        print('samples='+json.dumps(rows,separators=(',',':')),file=stream)


def node(mode, path='', data=None):
    result = subprocess.check_output(['node',HERE/'lines.cjs',mode,str(path)],
                                     input=json.dumps(data),text=True)
    return json.loads(result)


def inventory(base, tree):
    lines = {}
    path = None
    for row in git('diff','-M','-U0',base,tree,'--',*PRODUCT).splitlines():
        if row.startswith('diff --git '):
            path = None
        if row.startswith('+++ b/'):
            path = row[6:]
        if path and path.endswith('.ts') and not path.endswith('.d.ts') and row.startswith('@@ '):
            loc = re.search(r'\+(\d+)(?:,(\d+))? @@',row)
            start = int(loc[1])
            lines.setdefault(path,[]).extend(range(start,start+int(loc[2] or 1)))
    return node('inventory', data=lines)


def prepare(sample):
    base,tree = sample['base'],sample['tree']
    check(git('rev-parse','HEAD')==tree and git('rev-parse','HEAD^1')==base, 'wrong tree or base')
    if sample['head']:
        check(git('rev-parse','HEAD^2')==sample['head'], 'wrong PR head')
    paths = changed(base,tree)
    check(not any(p.endswith(('pnpm-lock.yaml','package.json','pnpm-workspace.yaml')) for p in paths),
          'different dependency inputs')
    targets = select(paths)
    check(targets, 'no matching path')
    path, units, projects, scenarios = targets[0]
    renamed = {}
    for line in git('diff','--name-status','-M',base,tree).splitlines():
        if line.startswith('R'):
            _,src,dst = line.split('\t')
            renamed[dst] = src
    phases = {}
    for phase,ref in [('old',base),('new',tree)]:
        present = set(git('ls-tree','-r','--name-only',ref).splitlines())
        tests = [renamed.get(f,f) if phase=='old' else f for f in units]
        specs = ['scenarios/'+s+'.spec.ts' for s in scenarios]
        phases[phase] = {'unit':[p for p in tests if p in present],
                         'e2e':[p for p in specs if 'tests/e2e/'+p in present]}
    layers = [k for k in ['unit','e2e'] if phases['old'][k] or phases['new'][k]]
    check(all(phases['old'][k] and phases['new'][k] for k in layers) and layers, 'unpaired selection')
    return dict(sample=sample, rule=path, alsoMatched=[t[0] for t in targets[1:]], phases=phases,
                projects=projects, layers=layers, points=inventory(base,tree), runs={}, seconds={})


def checkout(info, stage):
    base,tree = info['sample']['base'],info['sample']['tree']
    ref = tree if stage=='C' else base
    git('restore','--source='+ref,'--staged','--worktree','--','.')
    if stage=='B':
        git('restore','--source='+tree,'--staged','--worktree','--',*PRODUCT)
        git('diff','--quiet',tree,'--',*PRODUCT)
        git('diff','--quiet',base,'--','tests','packages/testkit',':(glob)**/test/**',':(glob)**/tests/**')
    else:
        git('diff','--quiet',ref)
    git('diff','--quiet')
    return git('write-tree')


def points_for(info, layer):
    return {p:ls for p,ls in info['points'].items()
            if layer=='unit' or not re.match(r'^(apps/(desktop|vscode|vis)|packages/app-[^/]+)/',p)}


def unit_result(doc, files):
    states, loads, found = {}, [], []
    for suite in doc['testResults']:
        path = str(Path(suite['name']).relative_to(ROOT))
        found.append(path)
        if not suite['assertionResults'] and suite['status']=='failed':
            check('Cannot find module' in suite['message'], 'unclassified suite failure')
            loads.append(path)
        for case in suite['assertionResults']:
            uid = path+'#'+hashlib.sha256(case['fullName'].encode()).hexdigest()[:20]
            check(uid not in states, 'duplicate test')
            states[uid] = case['status']
    check(sorted(found)==sorted(files) and len(states)==doc['numTotalTests'], 'unit file or total mismatch')
    for status,key in [('passed','numPassedTests'),('failed','numFailedTests')]:
        check(list(states.values()).count(status)==doc[key], 'unit totals disagree')
    return states, sorted(loads)


def e2e_result(doc, files, projects):
    check(not doc['errors'], 'runner errors')
    states = {}
    planned = {(p,f) for p in projects for f in files}
    for suite in doc['suites']:
        check(not suite.get('suites'), 'unexpected grouping')
        for spec in suite['specs']:
            for case in spec['tests']:
                key = (case['projectName'],suite['file'])
                check(key in planned and len(case['results'])==1, 'extra, repeated or missing result')
                planned.remove(key)
                states['|'.join((*key,spec['title']))] = case['results'][0]['status']
    values = list(states.values())
    check(not planned and values.count('passed')==doc['stats']['expected']
          and values.count('skipped')==doc['stats']['skipped'], 'E2E plan mismatch')
    return states, []


def run(info, layer, key, coverage=False):
    folder = TEMP/(layer+'-'+key)
    folder.mkdir()
    report = folder/'report.json'
    files = info['phases']['new' if key.startswith('C') else 'old'][layer]
    points = points_for(info, layer)
    cov = coverage and bool(points)
    raw = folder/'coverage'
    env = os.environ.copy()
    cwd = ROOT
    if layer=='unit':
        cmd = ['node_modules/.bin/vitest','run','--maxWorkers=2','--reporter=json','--outputFile='+str(report)]
        if cov:
            cmd += ['--coverage','--coverage.reportOnFailure','--coverage.reporter=json',
                    '--coverage.reportsDirectory='+str(raw),*['--coverage.include='+p for p in points]]
    else:
        cwd = ROOT/'tests/e2e'
        cmd = ['node','node_modules/@playwright/test/cli.js','test','--workers=2','--reporter=json',
               *['--project='+p for p in info['projects']]]
        env['PLAYWRIGHT_JSON_OUTPUT_FILE'] = str(report)
        if cov:
            raw.mkdir()
            env['E2E_CODE_COVERAGE_DIR'] = str(raw)
    start = monotonic()
    proc = subprocess.run(cmd+files, cwd=cwd, env=env, timeout=240,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    duration = monotonic()-start
    doc = read(report)
    states, loads = unit_result(doc,files) if layer=='unit' else e2e_result(doc,files,info['projects'])
    check(proc.returncode in (0,1) and bool(proc.returncode)==bool(loads or
          any(v in ('failed','timedOut') for v in states.values())), 'unexplained test exit')
    result = dict(status=states, loads=loads, exit=proc.returncode, warning=b'Timeout terminating' in proc.stdout,
                  testSeconds=round(duration,3))
    if layer=='unit':
        errors = [case['failureMessages'] for suite in doc['testResults'] for case in suite['assertionResults']
                  if case['status']=='failed']
        result['failedAssertions'] = [{'line':int(location[1]) if (location:=re.search(r'\.test\.ts:(\d+):',str(lines))) else None,
                                      'type':'assertion' if 'AssertionError' in str(lines) else 'type' if 'TypeError' in str(lines) else 'other'}
                                     for lines in errors]
        result['missingQueuedPrompts'] = sum('queuedPrompts is not a function' in str(lines) for lines in errors)
    if cov:
        if layer=='unit':
            by_line = {}
            for path,entry in read(raw/'coverage-final.json').items():
                rel = str(Path(path).relative_to(ROOT))
                for i,s in entry['statementMap'].items():
                    loc = rel, s['start']['line']
                    by_line[loc] = by_line.get(loc,False) or entry['s'][i]>0
            values = {p:''.join('?' if (p,l) not in by_line else '+' if by_line[p,l] else '0'
                                for l in ls) for p,ls in points.items()}
        else:
            data = node('reduce',raw)
            result['processes'] = data['processes']
            values = {}
            for p,ls in points.items():
                mapped,hits = data['files'].get(p,[[],[]])
                values[p] = ''.join('+' if any(a<=l<=b for a,b in hits) else
                                    '0' if any(a<=l<=b for a,b in mapped) else '?' for l in ls)
        result['coverage'] = values
    result['elapsed'] = round(monotonic()-start,3)
    info['runs'].setdefault(layer,{})[key] = result
    print(layer,key,proc.returncode,len(states),result['elapsed'],flush=True)
    save(info)


def save(info):
    OUT.write_text(json.dumps(info,sort_keys=True,separators=(',',':'))+'\n')


def reuse_allowed(info, layer):
    if info['runs'][layer]['B']['exit'] or info['phases']['old'][layer] != info['phases']['new'][layer]:
        return False
    for path in info['nonProductChanges']:
        if path.startswith(('.changeset/', 'docs/')) or path=='scripts/checks/baselines/oxlint-ratchet.json':
            continue
        if layer=='e2e' and (path=='tests/scenarios/request-cost.json'
                             or re.fullmatch(r'(apps|packages)/[^/]+/tests?/.+\.test\.ts',path)):
            continue
        return False
    return True


def preflight(sample):
    info = prepare(sample)
    git('diff','--quiet','HEAD')
    run(info,'unit','Cfresh')
    OUT.rename(TEMP/'preflight.json')


def measure(sample):
    start = monotonic()
    info = prepare(sample)
    if (TEMP/'preflight.json').exists():
        fresh = read(TEMP/'preflight.json')
        check(fresh['sample']==sample,'preflight mismatch')
        info['runs'] = fresh['runs']
    for stage in 'ABC':
        info[stage+'Tree'] = checkout(info,stage)
        if stage=='B':
            info['nonProductChanges'] = git('diff','--no-renames','--name-only',info['BTree'],sample['tree']).splitlines()
        for layer in info['layers']:
            if stage=='C' and reuse_allowed(info,layer):
                info['runs'][layer]['C'] = dict(info['runs'][layer]['B'], reused='B',elapsed=0,testSeconds=0)
                continue
            run(info,layer,stage,coverage=stage!='A')
    info['seconds']['measure'] = round(monotonic()-start,3)
    save(info)


def calibrate():
    start = monotonic()
    info = read(OUT)
    for stage in 'CB':
        check(info[stage+'Tree']==checkout(info,stage),'tree drift')
        for layer in info['layers']:
            run(info,layer,stage+'plain')
    for layer in info['layers']:
        points = points_for(info,layer)
        if not points:
            continue
        marker = TEMP/(layer+'.marker')
        try:
            sites = node('mark',marker,points)
            if not sites:
                continue
            run(info,layer,'marked')
            hit = set(map(int,marker.read_text().strip(',').split(','))) if marker.exists() else set()
            data = info['runs'][layer]
            data['sites'] = [[p,l,int(i in hit)] for i,(p,l) in enumerate(sites)]
            data['marker'] = bool(hit)
            save(info)
        finally:
            git('restore','--worktree','--',*PRODUCT)
            git('diff','--quiet')
    checkout(info,'C')
    info['seconds']['calibrate'] = round(monotonic()-start,3)
    save(info)


def spot():
    # Recheck a discrepancy from the previous run with V8 and two markers together.
    info = read(OUT)
    check(info['BTree']==checkout(info,'B'),'wrong frozen tree')
    path = 'packages/acp-server/src/acp-terminal/acpTerminalRunner.ts'
    check('const previous = this.previous;' in Path(path).read_text().splitlines()[168]
          and 'if (overlap.length' in Path(path).read_text().splitlines()[178], 'probe locations changed')
    for layer in info['layers']:
        marker = TEMP/(layer+'.spot')
        try:
            sites = node('mark', marker, {path:[169,179]})
            check(len(sites)==2,'unsupported marker locations')
            run(info,layer,'spot',coverage=True)
            hits = marker.read_text().strip(',').split(',')
            info['runs'][layer]['spotCounts'] = {str(n):hits.count(str(i)) for i,(_,n) in enumerate(sites)}
            save(info)
        finally:
            git('restore','--worktree','--',*PRODUCT)
    checkout(info,'C')


def same(a,b):
    return all(a[k]==b[k] for k in ('status','loads','exit'))


def metrics(data):
    a,b,c = [data[k] for k in 'ABC']
    old = {k for k,v in a['status'].items() if v=='passed'}
    missing = old - b['status'].keys()
    loaded = {k for k in missing if k.split('#')[0] in b['loads']}
    check(missing==loaded and not b['status'].keys()-a['status'].keys(), 'unmatched frozen cases')
    passed = sum(b['status'].get(k)=='passed' for k in old)
    failed = sum(b['status'].get(k) in ('failed','timedOut') for k in old)
    check(len(old)==passed+failed+len(loaded), 'old case skipped or missing')
    reach = 'N/A'
    if 'coverage' in b and 'coverage' in c:
        check({k:len(v) for k,v in b['coverage'].items()}=={k:len(v) for k,v in c['coverage'].items()},'different point sets')
        pairs = [(x,y) for p,v in b['coverage'].items() for x,y in zip(v,c['coverage'][p])]
        if pairs:
            reach = f"{sum(x=='+' for x,y in pairs)} / {sum(y=='+' for x,y in pairs)} of {len(pairs)}, " \
                    f"C-only {pairs.count(('0','+'))}, unmapped {sum('?' in pair for pair in pairs)}"
    return len(old),passed,failed,len(loaded),reach


def summary():
    sample = json.loads(os.environ['SAMPLE'])
    note(f"### PR #{sample['pr']} · observation only · `{sample['tree']}`")
    if not OUT.exists() or 'measure' not in read(OUT)['seconds']:
        note('Incomplete measurement. Check setup or execution logs. No score.')
        return
    info = read(OUT)
    check(sample==info['sample'],'sample mismatch')
    note(f"Base `{sample['base']}` · selected by `{info['rule']}` · {len(info['alsoMatched'])} other matching rules not run.")
    for layer,data in info['runs'].items():
        old,passed,failed,loads,reach = metrics(data)
        provenance = 'reused frozen result' if data['C'].get('reused') else 'executed merged suite'
        check(data['A']['exit']==0, 'baseline failed')
        note(f"\n**{layer}** · parent passes {old}, frozen passes {passed}, failed {failed}, blocked {loads}. "
             f"Changed TS statements B / C: {reach}. C: {provenance}.")
        if any(data[s]['warning'] for s in 'ABC'):
            note('Worker teardown warning. Review results separately.')
        if data['B']['loads']:
            note(f"Blocked files: {len(data['B']['loads'])}. No assertion result for their cases.")
    note(f"\nTimed seconds: {info['seconds']}. See the artifact for identities, skipped cases and line-level data.")


if __name__=='__main__':
    task = sys.argv[1]
    if task=='plan':
        try:
            plan()
        except Exception:
            note('Selection incomplete. No test or coverage result.')
            raise
    elif task=='preflight':
        preflight(json.loads(os.environ['SAMPLE']))
    elif task=='measure':
        measure(json.loads(os.environ['SAMPLE']))
    elif task=='calibrate':
        calibrate()
    elif task=='spot':
        spot()
    elif task=='summary':
        summary()
