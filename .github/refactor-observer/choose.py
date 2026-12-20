"""Select old tests from product changes and a previous TUI/ACP line index."""
import argparse
import collections
import json
import math
from pathlib import Path
import posixpath
import re
import subprocess as sp
from time import monotonic

SEED = '8a0018e6a8a1bd5ad3d6e4e86d9bc3f6eaa5852f'
TIP = '4c099cb1c7c14390848ecc26248cb242f45ca607'
PRODUCT = re.compile(r'^(?:apps|packages)/(?!testkit/|vite-preset/)[^/]+/src/.*\.(?:[cm]?[jt]sx?|vue)$')
SCENARIOS = 'tests/e2e/scenarios/'
UNIT = re.compile(r'^(?:packages/(?!testkit/)[^/]+|apps/kimi-code)/tests?/(?!e2e/).*\.test\.ts$')
IGNORE = re.compile(r'(?:\.test|\.spec|\.d)\.ts$')
IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([.#][^'"]+)['"]""")
HUNK = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@',re.M)


def git(*args):
    return sp.check_output(['git',*args]).decode()


def ls(ref):
    return {p:meta.split()[2] for meta,p in
            (row.split('\t',1) for row in git('ls-tree','-rz',ref).split('\0') if row)}


def changed(a,b):
    return git('diff','--name-only','--no-renames','-z',a,b).split('\0')[:-1]


def product(path):
    return PRODUCT.search(path) and not IGNORE.search(path)


def owner(path):
    return '/'.join(path.split('/')[:2])


def hunks(base,tree,paths):
    blocks=collections.defaultdict(list)
    if not paths:
        return blocks
    for line in git('diff','--no-renames','-U0',base,tree,'--',*paths).splitlines():
        if line.startswith('diff --git '):
            path=line[13:].split(' b/',1)[0]
        match=HUNK.match(line)
        if match:
            blocks[path].append(tuple(int(n) if n is not None else 1 for n in match.groups()))
    return blocks


def transport(changes,line):
    # Map a line on the left of a diff to an unchanged line on the right.
    delta=0
    for start,n,_,m in changes:
        if line<start or (n==0 and line==start):
            break
        if line<start+n:
            return None
        delta+=m-n
    return line+delta


def surface(path):
    if path.startswith(('packages/app-','apps/desktop/','apps/vscode/','apps/vis/')):
        return set()
    if path.startswith(('packages/acp-server/',)):
        return {'acp'}
    if path.startswith(('apps/kimi-code/src/tui/','packages/pi-tui/')):
        return {'tui'}
    return {'tui','acp'}


def locations(seed,base,tree,sources,old):
    known=[p for p in sources if p in old and p.endswith('.ts') and surface(p)]
    edits=hunks(base,tree,known)
    offsets=hunks(base,seed,known)
    result={}
    for path,blocks in edits.items():
        for index,(start,n,_,_) in enumerate(blocks):
            nearby=range(start,start+n) if n else (start,start+1)
            translated=sorted({v for x in nearby if x>=1 and (v:=transport(offsets[path],x)) is not None})
            if translated:
                result[(path,index)]=(translated,bool(n))
    return result


def profile(directory,wanted):
    groups=collections.defaultdict(list)
    for file in sorted(directory.glob('profile-prior-*')):
        path=file/'cases.jsonl' if file.is_dir() else file
        with path.open() as stream:
            for line in stream:
                item=json.loads(line)
                assert item['sha']==SEED
                key=item['project']+'|tests/e2e/'+item['file']
                groups[key].append((item['status'],item['processes'],item['unreadable'],
                                    {p:hit for p,(_,hit) in item['files'].items() if p in wanted}))
    index={}
    for key,records in groups.items():
        state='skipped'
        combined=collections.defaultdict(list)
        processes=unreadable=0
        for status,n,invalid,files in records:
            if status=='skipped':
                continue
            if status!='passed' or not n or invalid:
                state='incomplete'
                break
            state='passed'
            processes+=n
            for p,spans in files.items():
                combined[p].extend(spans)
        index[key]=(state,processes,unreadable,combined)
    expected={s+'|'+p for s in ['tui','acp'] for p in ls(SEED) if p.startswith(SCENARIOS) and p.endswith('.spec.ts')}
    assert index.keys()==expected,(len(index),len(expected),list(expected-index.keys())[:3])
    return index


def unit_links(files,sources,cache):
    packages={owner(p) for p in sources}
    choose={p:oid for p,oid in files.items() if UNIT.search(p) and owner(p) in packages}
    missing=sorted(set(choose.values())-cache.keys())
    if missing:
        content=sp.check_output(['git','cat-file','--batch'],input=('\n'.join(missing)+'\n').encode())
        pos=0
        for key in missing:
            stop=content.index(b'\n',pos)
            obj,kind,size=content[pos:stop].split()
            assert obj.decode()==key and kind==b'blob'
            end=stop+1+int(size)
            cache[key]=set(IMPORT.findall(content[stop+1:end].decode(errors='replace')))
            pos=end+1
    by_name=collections.defaultdict(set)
    for src in sources:
        by_name[re.sub(r'\.[^.]+$','',src)].add(src)
    links={}
    for file,oid in choose.items():
        reached=set()
        for imp in cache[oid]:
            if imp.startswith('#/'):
                resolved=owner(file)+'/src/'+imp[2:]
            elif imp.startswith('.'):
                resolved=posixpath.normpath(posixpath.join(posixpath.dirname(file),imp))
            else:
                continue
            resolved=re.sub(r'\.[cm]?[jt]sx?$','',resolved)
            reached.update(by_name.get(resolved,()))
            reached.update(by_name.get(resolved+'/index',()))
        if reached:
            links[file]=sorted(reached)
    return links


def features(base,old,links):
    ids=collections.defaultdict(set)
    for p in old:
        if p.startswith('tests/e2e/feature-map/features/') and p.endswith('.json'):
            for row in json.loads(git('show',base+':'+p))['features']:
                ids[row['id']].update(t for t in row.get('tests',[]) if t in links)
    result=collections.defaultdict(set)
    for row in json.loads(git('show',base+':tests/e2e/feature-map/scenarios.json'))['scenarios']:
        for key in row['features']:
            if ids[key]:
                result[SCENARIOS+row['file']].add(key)
    return result


def reaches(spans,lines):
    return any(a<=n<=b for n in lines for a,b in spans)


def rank(points,trace,bridge):
    options=collections.defaultdict(set)
    weight={}
    for key,(lines,exact) in points.items():
        path,block=key
        actors=[case for case,data in trace.items() if case.split('|')[0] in surface(path)
                and reaches(data.get(path,()),lines)]
        for case in actors:
            options[case].add(key)
        if actors:
            weight[key]=(1 if exact else .25)/math.sqrt(len(actors))
    for case in trace:
        for feature in bridge.get(case.split('|')[1],()):
            key=('feature',feature)
            options[case].add(key)
            weight[key]=.08
    ranked=[]
    covered=set()
    while len(ranked)<8 and options:
        def order(case):
            gain=sum(weight[p] for p in sorted(options[case]-covered))
            raw=sum(weight[p] for p in sorted(options[case]))
            return (-round(gain+.05*raw,8),-round(raw,8),case)
        best=min(options,key=order)
        evidence=options.pop(best)
        covered.update(evidence)
        ranked.append(dict(case=best,exact=sum(k in points and points[k][1] for k in evidence),
                           near=sum(k in points and not points[k][1] for k in evidence),
                           features=sorted(k[1] for k in evidence if k[0]=='feature')))
    return ranked


def plan(base,tree,paths,profile_data,cache):
    old,new=ls(base),ls(tree)
    sources=sorted(p for p in paths if product(p))
    spec=[p for p in paths if p.startswith(SCENARIOS) and p.endswith('.spec.ts')]
    unit=[p for p in paths if UNIT.search(p)]
    info=dict(base=base,tree=tree,paths=paths,sources=sources,spec=spec,unit=unit)
    if not sources:
        return info
    points=locations(SEED,base,tree,sources,old)
    eligible={case:files for case,(state,n,unreadable,files) in profile_data.items()
              if state=='passed' and n and not unreadable and case.split('|')[1] in old}
    links=unit_links(old,sources,cache)
    ranked=rank(points,eligible,features(base,old,links))
    core=[x['case'] for x in ranked[:3]]
    def priority(case):
        p=case.split('|')[-1]
        return (p in new,case)
    touched=sorted([case for case in eligible if case.split('|')[1] in spec],key=priority)
    extra=[case for case in touched if case not in core][:2]
    direct=sorted(links,key=lambda t:(-len(links[t]),t))
    unit_touch=sorted(p for p in unit if p in old)
    selected=direct[:2]+[p for p in unit_touch if p not in direct[:2]][:1]
    suites={'unit':selected,'e2e':core+extra}
    compare={'unit':unit_touch,'e2e':touched}
    probe={'unit':[k for k in unit_touch if k not in selected],
           'e2e':sorted((set(touched)|{x['case'] for x in ranked[3:6]})-set(suites['e2e']))}
    def current(k):
        return [key for key in suites[k] if key.split('|')[-1] in new]
    info.update(ranked=ranked,links=links,blocks=len(points),extra=extra,
                selected=suites,reference=compare,probe=probe,current={k:current(k) for k in suites},
                newTests=[t for t in spec+unit if t not in old],
                noIndex=[t for t in spec if t in old and not any(q.endswith('|'+t) for q in touched)])
    return info


def write(args):
    start=monotonic()
    snapshots=[]
    allpaths=set()
    for r in git('log','--first-parent','--format=%H %P %s','-n',str(args.count),args.tip).splitlines():
        tree,base,title=r.split(' ',2)
        pr=int(re.search(r'\(#(\d+)\)$',title)[1])
        paths=changed(base,tree)
        allpaths.update(p for p in paths if product(p))
        snapshots.append((pr,base,tree,paths))
    assert len(snapshots)==args.count
    data=profile(args.directory,allpaths)
    indexed=monotonic()
    cache={}
    jobs=[]
    with args.out.open('w') as stream:
        for pr,base,tree,paths in snapshots:
            info=plan(base,tree,paths,data,cache)
            info.update(pr=pr)
            stream.write(json.dumps(info,sort_keys=True,separators=(',',':'))+'\n')
            if info['sources']:
                jobs.append(dict(pr=pr,tree=tree))
    print('read',round(indexed-start,3),'plan',round(monotonic()-indexed,3),'counts',len(snapshots),len(jobs))
    if args.output:
        with open(args.output,'a') as fp:
            print('samples='+json.dumps(jobs,separators=(',',':')),file=fp)


if __name__=='__main__':
    cli=argparse.ArgumentParser()
    cli.add_argument('directory',type=Path)
    cli.add_argument('out',type=Path)
    cli.add_argument('--count',type=int,default=40)
    cli.add_argument('--tip',default=TIP)
    cli.add_argument('--output')
    write(cli.parse_args())
