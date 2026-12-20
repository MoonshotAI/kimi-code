"""Audit all eligible direct imports outside the fixed decision. Separate exceptional runners."""
import json
from pathlib import Path
import os
import re
import sys
from matrix import old,ls,UNIT,git

def runner(f):
    if f.startswith(('packages/pi-tui/','scripts/')): return ('node:test',)
    if f.startswith('apps/kimi-code/test/tui/'): return ('cli','cli-tui-dom')
    return ('unit',)


def jobs(rows):
    cache={}
    out=[]
    for r in rows:
        tree,pr=r['tree'],r['pr']
        files=ls(r['base'])
        fix=[p for p in r['unit'] if runner(p)!=('unit',)]
        tooling=[p for p in r['paths'] if p.startswith('scripts/') and p.endswith('.test.mjs') and p in files]
        audit=[]
        if r['group']!='stress' and r['sources']:
            links=old.unit_links(files,r['sources'],cache)
            audit=sorted(set(links)-set(r['unit']))
        for action,paths in [('runner',fix),('tool',tooling),('audit',audit)]:
            for offset in range(0,len(paths),24):
                out.append(dict(tree=tree,pr=pr,mode=action,offset=offset,files=paths[offset:offset+24]))
    return out


if __name__=='__main__':
    path=Path(sys.argv[1])
    batch=jobs(json.loads((path/'plan.json').read_text()))
    (path/'extras.json').write_text(json.dumps(batch,sort_keys=True,separators=(',',':'))+'\n')
    print('tasks',len(batch),'files',sum(len(t['files']) for t in batch))
    if 'GITHUB_OUTPUT' in os.environ:
        with open(os.environ['GITHUB_OUTPUT'],'a') as out:
            print('extra='+json.dumps([{k:v for k,v in r.items() if k!='files'} for r in batch],separators=(',',':')),file=out)
