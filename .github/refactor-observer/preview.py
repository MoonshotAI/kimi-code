"""Proposed add-only selection on fixed examples. No target PR results or merge observations as input."""
from collections import defaultdict
from pathlib import Path
import json
import os
import sys
from catalog import SYSTEMS
from check_pool import runner
from matrix import CAT,UNIT,ls,old

HERE=Path(__file__).resolve().parent


def decision(row,previous,tools,cache):
    parent=ls(row['base'])
    fixtures=[p for p in row['paths'] if p in parent and not UNIT.search(p)
              and ('/test/' in p or '/tests/' in p or p.startswith('tests/scenarios/'))]
    links=old.unit_links(parent,fixtures,cache) if fixtures else {}
    reasons=defaultdict(list)
    for reason,files in [('cochanged',row['touched']),('script',tools),('ranked',row['extra']),('fixture',links)]:
        for path in files:
            assert path in parent
            reasons[path].append(reason)
    units=[dict(file=f,projects=runner(f),reasons=rs) for f,rs in sorted(reasons.items())]
    assert previous['completed']<previous['cutoff'] and previous['sha']!=row['tree']
    known={tuple(k) for k in previous['failed']}
    across={k[1:] for k in known}
    candidates=defaultdict(set)
    flags=set()
    for system,groups in row['e2e'].items():
        for project,items in groups.items():
            for f,evidence in items:
                candidates[system,project,f].add('ranked' if evidence else 'no signal')
                if not evidence: flags.add('no signal')
    eligible=set()
    for f,cases in CAT[row['catalog']].items():
        for title,projects,skip in cases:
            for system,allowed in SYSTEMS.items():
                if system in skip: continue
                for project in set(projects)&set(allowed):
                    key=system,project,f,title
                    eligible.add(key)
                    if key[1:] in across:
                        candidates[key[:3]].add('recent failure' if key in known else 'other OS failure')
    assert known<=eligible and candidates.keys()<={k[:3] for k in eligible}
    if row['driver'] or any(p.startswith(('scripts/test-infra/','.github/workflows/','packages/testkit/')) for p in row['paths']):
        flags.add('test infrastructure')
    if len(row['surfaces'])==4: flags.add('shared implementation')
    if not row['sources'] and not units: flags.add('no product or unit match')
    return dict(pr=row['pr'],tree=row['tree'],base=row['base'],priorRun=previous['run'],unit=units,
                e2e=[dict(os=o,project=p,file=f,reasons=sorted(rs)) for (o,p,f),rs in sorted(candidates.items())],
                titles=sum(key[:3] in candidates for key in eligible),retainExistingChecks=True,
                review=sorted(flags))


def preview(folder):
    rows=json.loads((folder/'plan.json').read_bytes())
    extras=json.loads((folder/'extras.json').read_bytes())
    previous=json.loads((HERE/'previous.json').read_bytes())
    tools=defaultdict(list)
    for task in extras:
        if task['mode']=='tool': tools[task['pr']].extend(task['files'])
    cache={}
    docs=[decision(r,previous[str(r['pr'])],tools[r['pr']],cache) for r in rows if r['group']!='stress']
    assert set(previous)=={str(d['pr']) for d in docs}
    (folder/'preview.json').write_text(json.dumps(docs,sort_keys=True,separators=(',',':'))+'\n')
    print('Historical preview',len(docs),'changes',sum(len(d['unit']) for d in docs),'unit files',
          sum(d['titles'] for d in docs),'scenario titles')
    if 'GITHUB_STEP_SUMMARY' in os.environ:
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as f:
            print('## Historical selection preview\n',file=f)
            print('Planning only. Keep existing suites. Prior failures and fixture imports are post-hoc additions.\n',file=f)
            print('| Example | Unit files | Native project files | Titles | Earlier main run | Review |',file=f)
            print('|---|---:|---:|---:|---|---|',file=f)
            for d in docs:
                print('|',d['pr'],'|',len(d['unit']),'|',len(d['e2e']),'|',d['titles'],'|',d['priorRun'],'|',
                      ', '.join(d['review']) or 'standard','|',file=f)


if __name__=='__main__': preview(Path(sys.argv[1]))
