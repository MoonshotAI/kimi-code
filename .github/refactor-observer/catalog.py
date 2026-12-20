"""Freeze Playwright --list eligibility separately from outcome data."""
from pathlib import Path
import hashlib
import json
import os
import sys

VARIANTS={'acp-bare':'bare-editor','tui-dom':'dom','web-insecure':'insecure-origin',
          'tui-kitty':'kitty-keyboard','tui-regular':'regular'}
SYSTEMS={'linux':['tui','tui-regular','tui-kitty','tui-dom','acp','acp-bare','web','web-insecure','desktop'],
         'win32':['tui','acp','web','web-insecure','desktop'],
         'darwin':['tui','acp','desktop','web','web-insecure']}
SEEDS=('942eaa9e','de6c33ab','4c099cb1')


def identity(title):
    return hashlib.sha256(title.encode()).hexdigest()[:20]


def catalog(filename):
    report=json.loads(filename.read_bytes())
    assert not report['errors']
    table={}
    for suite in report['suites']:
        assert not suite.get('suites') and suite['file'].startswith('scenarios/')
        cases=[]
        for spec in suite['specs']:
            projects=[]
            excluded={}
            for test in spec['tests']:
                project=test['projectName']
                assert project in SYSTEMS['linux']
                blocked={(a['type'],a['description'].split(':')[0]) for a in test['annotations'] if a['type'].startswith('not run on ')}
                if ('not run on surface',project.split('-')[0]) in blocked: continue
                if ('not run on variant',VARIANTS.get(project)) in blocked: continue
                projects.append(project)
                excluded[project]=sorted(k for t,k in blocked if t=='not run on platform')
            assert len({tuple(v) for v in excluded.values()})<=1
            cases.append([identity(spec['title']),sorted(projects),next(iter(excluded.values()),[])])
        assert len({c[0] for c in cases})==len(cases)
        table[suite['file']]=cases
    return table


if __name__=='__main__':
    results={key:catalog(Path(sys.argv[1])/('list-'+key)) for key in SEEDS}
    assert results[SEEDS[0]]==results[SEEDS[1]]
    results.pop(SEEDS[1])
    Path(sys.argv[2]).write_text(json.dumps(results,sort_keys=True,separators=(',',':'))+'\n')
