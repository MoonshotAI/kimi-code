"""Plan against parents and fixed historical inputs. No observations are read."""
import json
import os
import re
import sys
from collections import Counter,defaultdict
from pathlib import Path
from time import monotonic
from catalog import SYSTEMS
import choose as old
from choose import git,ls,changed,product

HERE=Path(__file__).resolve().parent
TIP='25bb7ed9a53562fe45cf722b91e65fb97603a55d'
BEFORE='8a0018e6a8a1bd5ad3d6e4e86d9bc3f6eaa5852f'
TRACE='4c099cb1c7c14390848ecc26248cb242f45ca607'
STRESS='306a79b7c4888244dcbf723a1d36153c2c95fa6f'
UNIT=re.compile(r'^(?:(?:apps|packages)/[^/]+/|tests/scenarios/).+\.(?:test|spec)\.[cm]?[jt]sx?$')
old.UNIT=UNIT
CAT=json.loads((HERE/'eligibility.json').read_text())
HISTORY=HERE/'prior-hits.json'
STOP=set('src app apps packages cli core server tests test specs spec client code kimi components unit index main use app shared lib common tools util utils user ts js tsx vue mjs the and not with from into when for all after new request api first feature features agent'.split())


def samples():
    for tip,n,group in [(TIP,2,'new'),(BEFORE,24,'adjacent'),(STRESS,3,'stress')]:
        changes=git('log','--first-parent','--format=%H %P %s','-n',str(n),tip).splitlines()
        assert len(changes)==n
        for line in changes:
            tree,base,title=line.split(' ',2)
            pr=int(re.search(r'\(#(\d+)\)$',title)[1])
            yield dict(pr=pr,group=group,tree=tree,base=base)


def reduce(index):
    wanted={p for row in samples() if row['group']=='new' for p in changed(row['base'],row['tree']) if product(p)}
    data=defaultdict(lambda:defaultdict(list))
    for n in range(1,7):
        for r in map(json.loads,(index/f'profile-check-{n}/cases.jsonl').open()):
            assert r['sha']==TRACE
            if r['status']=='skipped': continue
            assert r['status']=='passed' and r['processes'] and not r['unreadable']
            target=data[r['project']+'|tests/e2e/'+r['file']]
            for path,(_,hits) in r['files'].items():
                if path in wanted and hits: target[path].extend(hits)
    HISTORY.write_text(json.dumps(data,sort_keys=True,separators=(',',':'))+'\n')


def words(text):
    text=re.sub('([a-z])([A-Z])',r'\1 \2',text)
    return {w.removesuffix('s') for w in re.findall('[a-z]{3,}',text.lower()) if w not in STOP}


def surfaces(path):
    if path.startswith(('apps/desktop/src/main/','apps/desktop/src/preload/')): return {'desktop'}
    if path.startswith(('apps/desktop/','packages/app-')): return {'web','desktop'}
    if path.startswith(('apps/kimi-code/src/tui/','packages/pi-tui/')): return {'tui'}
    if path.startswith('packages/acp-server/'): return {'acp'}
    return {'desktop','tui','web','acp'}


def old_units(row,paths,files,sources,cache):
    touched=sorted(p for p in paths if UNIT.search(p) and p in files)
    links=old.unit_links(files,sources,cache)
    vocabulary=words(' '.join(sources))
    owners={old.owner(p) for p in sources}
    nearby=[p for p in files if UNIT.search(p) and old.owner(p) in owners and words(p)&vocabulary]
    rank=lambda p:(-len(links.get(p,[])),-len(words(p)&vocabulary),p)
    supplements=[p for p in sorted(set(links)|set(nearby),key=rank) if p not in touched][:2]
    row.update(touched=touched,extra=supplements,unit=touched+supplements,
               added=sorted(p for p in paths if UNIT.search(p) and p not in files))
    return links


def e2e(row,paths,files,links):
    key='4c099cb1' if row['group']=='new' else '942eaa9e'
    cases=CAT[key]
    manifest={p.removeprefix('tests/e2e/') for p in files if p.startswith('tests/e2e/scenarios/') and p.endswith('.spec.ts')}
    assert manifest==cases.keys()
    base,tree,sources=row['base'],row['tree'],row['sources']
    touches={p.removeprefix('tests/e2e/') for p in paths if p.startswith('tests/e2e/scenarios/') and p in files and p.endswith('.spec.ts')}
    bridge=old.features(base,files,set(links)|set(row['touched']))
    counts=Counter(word for path in cases for word in words(path))
    relevant=set().union(*(surfaces(p) for p in sources))
    tokens=words(' '.join(sources+row['touched']))
    trace={}
    if row['group']=='new':
        trace=json.loads(HISTORY.read_text())
    blocks=old.locations(TRACE if trace else base,base,tree,sources,files)
    large=len(blocks)>=100
    row.update(catalog=key,blocks=len(blocks),surfaces=sorted(relevant),e2e={},mandatory=sorted(touches))
    for system,projects in SYSTEMS.items():
        picked={}
        for project in projects:
            client=project.split('-')[0]
            pool={f for f,items in cases.items() if any(project in ids and system not in excluded for _,ids,excluded in items)}
            mandatory=sorted(pool&touches)
            if client not in relevant and not mandatory: continue
            options={}
            for f in sorted(pool):
                hints={('feature',x):2. for x in bridge.get('tests/e2e/'+f,())}
                hints.update({('word',w):4/(counts[w]**.5) for w in words(f)&tokens})
                if system=='win32' and 'windows' in f: hints['platform']=2.
                if system=='darwin' and 'macos' in f: hints['platform']=2.
                history=trace.get(project+'|tests/e2e/'+f,{})
                for (path,num),(lines,exact) in blocks.items():
                    if old.reaches(history.get(path,()),lines):
                        hints[path,num]=1 if exact else .25
                options[f]=hints
            ranked=[]
            covered=set()
            budget=(1 if '-' in project else (6 if large else 3))
            while options and (len(ranked)<budget or len(ranked)<len(mandatory)):
                def key_for(f):
                    weights=options[f]
                    gain=sum(weights[k] for k in sorted(weights,key=str) if k not in covered)
                    raw=sum(weights[k] for k in sorted(weights,key=str))
                    return (f not in touches,-round(gain+.05*raw,7),-round(raw,7),f)
                f=min(options,key=key_for)
                hints=options.pop(f)
                covered.update(hints)
                ranked.append([f,len(hints)])
            assert set(mandatory)<={f for f,_ in ranked}
            if ranked: picked[project]=ranked
        if picked: row['e2e'][system]=picked


def plan():
    cache={}
    for row in samples():
        paths=changed(row['base'],row['tree'])
        files=ls(row['base'])
        row['paths']=paths
        sources=row['sources']=sorted(p for p in paths if product(p))
        row['driver']=[p for p in paths if p.startswith('tests/e2e/') and not p.startswith('tests/e2e/scenarios/')]
        links=old_units(row,paths,files,sources,cache)
        if row['group']!='stress':
            e2e(row,paths,files,links)
        yield row


def jobs(rows):
    units=[]
    builds=set()
    native=[]
    for row in rows:
        pr=row['pr']
        for n in range(0,len(row['unit']),12):
            units.append(dict(pr=pr,offset=n,tree=row['tree']))
        if row.get('e2e'):
            builds.update((row['base'],row['tree']))
            native.append(dict(pr=pr,tree=row['tree'],base=row['base'],desktop='desktop' in row['surfaces'],
                               browser=bool({'desktop','web'}&set(row['surfaces']))))
    # Only resume whole project pairs that have no complete observation from the first job.
    complete=json.loads((HERE/'complete.json').read_bytes())
    pending={}
    for label,system in [('windows','win32'),('macos','darwin'),('linux','linux')]:
        pending[label]=[]
        for task in native:
            row,=[r for r in rows if r['pr']==task['pr']]
            existing=complete.get(system,{}).get(str(row['pr']),[])
            projects=set(row['e2e'][system])
            assert set(existing)<=projects
            needed=sorted(projects-set(existing))
            if needed:
                pending[label].append(dict(task,projects=needed,desktop='desktop' in needed,
                                           browser=bool(set(needed)&{'desktop','web','web-insecure'})))
    # Separate post-hoc controls. Never count these as selected.
    for pr,labels,project,files in [
        (6549,['linux','windows'],'web',['layout/narrow-window-keeps-steer-tip-aligned']),
        (6583,['windows'],'web',['sessions/archived-session-leaves-the-list-and-others-stay',
                                  'sidebar/pinned-conversation-stays-separate-from-work-queued-in-another-session']),
        (6571,['linux'],'tui-dom',['files/mentioned-file-reaches-the-model']),
    ]:
        row,=[r for r in rows if r['pr']==pr]
        assert {row['tree'],row['base']}<=builds
        paths=['scenarios/'+f+'.spec.ts' for f in files]
        assert all(f in CAT[row['catalog']] for f in paths)
        assert not git('diff','--name-only',row['base'],row['tree'],'--','tests/e2e/scenarios/*.spec.ts')
        for label in labels:
            pending[label].append(dict(pr=pr,tree=row['tree'],base=row['base'],desktop=False,
                                       browser=project=='web',check=project,files=paths,suffix='-control'))
    # Independent negative controls across three adjacent changes. Keep the selector unchanged.
    model='scenarios/model/subagents-use-the-model-picked-for-them.spec.ts'
    mention='scenarios/files/mentioned-file-reaches-the-model.spec.ts'
    narrow='scenarios/layout/narrow-window-keeps-steer-tip-aligned.spec.ts'
    linux={'tui':[model],'tui-dom':[model,mention],'tui-kitty':[model],'tui-regular':[model],
           'desktop':[model],'web':[model,narrow]}
    for key,prs,controls in [('contrastLinux',[6550,6549,6564],linux),
                             ('contrastWindows',[6549,6564],{'web':[narrow]})]:
        pending[key]=[]
        for pr in prs:
            row,=[r for r in rows if r['pr']==pr]
            assert {row['tree'],row['base']}<=builds
            assert not git('diff','--name-only',row['base'],row['tree'],'--','tests/e2e/scenarios/*.spec.ts')
            if pr==6549:
                assert all(f.startswith(('tests/e2e/surfaces/','tests/e2e/probes/')) for f in row['paths'])
            pending[key].append(dict(pr=pr,tree=row['tree'],base=row['base'],desktop='desktop' in controls,
                                     browser=True,contrast=controls,suffix='-contrast'))
    return dict(units=units,builds=sorted(builds),native=native,**pending)


if __name__=='__main__':
    if sys.argv[1]=='reduce':
        reduce(Path(sys.argv[2]))
    else:
        start=monotonic()
        rows=list(plan())
        print(round(monotonic()-start,2),'s',len(rows),'PRs')
        Path(sys.argv[1]).write_text(json.dumps(rows,sort_keys=True,separators=(',',':'))+'\n')
        for k,v in jobs(rows).items():
            print(k,len(v))
            if 'GITHUB_OUTPUT' in os.environ:
                with open(os.environ['GITHUB_OUTPUT'],'a') as out:
                    print(k+'='+json.dumps(v,separators=(',',':')),file=out)
