#!/usr/bin/env python3
"""Freeze Map B from authenticated development-only anonymous ratio histograms."""
import argparse
import gzip
import json
from pathlib import Path
import numpy as np

SETS = set('blb bro dft dmu dsk ecl eoe fdn fin fra hbg hob ktk lci ltr mh3 mkm mom msh neo one otj pio powered-cube sir snc sos tdm tla tmt woe'.split())
ARMS = ('J2', 'J2-S')
SELECTABLE = {'hbg','pio','sir'}

def fit_b(r, counts, target):
    """Same threshold-interval search and tie-break as grading agent, weighted."""
    r, counts = np.asarray(r,dtype=float), np.asarray(counts,dtype=np.int64)
    assert r.shape == counts.shape and np.all(np.isfinite(r)) and np.all((r>=0)&(r<=1)) and np.all(counts>0)
    mask = (r>0)&(r<1)
    c = np.log(r[mask])/np.log(24.5/95)
    order = np.argsort(c)
    c, w = c[order], counts[mask][order]
    zero = int(counts[r==0].sum())
    if not len(c): return 1., zero
    u = np.unique(c)
    tau = np.r_[u[0]/2, (u[:-1]+u[1:])/2, u[-1]*2, 1.]
    cum = np.r_[0,np.cumsum(w)]
    predicted = zero + cum[-1] - cum[np.searchsorted(c,tau,side='right')]
    predicted[-1] = int(counts[np.floor(95*r+.5)<25].sum())
    i = np.lexsort((tau,abs(tau-1),abs(predicted-target)))[0]
    selected = float(tau[i])
    actual = int(counts[np.floor(95*r**(1/selected)+.5)<25].sum())
    assert abs(actual-target) == abs(int(predicted[i])-target), 'floating-point threshold mismatch'
    return selected, actual

def calibrate(root, run_id, output):
    formats = {}
    for path in sorted(root.rglob('map-b-input.json.gz')):
        with gzip.open(path,'rt') as f: x=json.load(f)
        sid=x['set']
        assert x['protocol']=='v7-joint-map-b-input-v1' and x['phase']=='development' and x['validation_opened'] is False
        assert x['run_id']==run_id and sid in SETS and sid not in formats and set(x['arms'])==set(ARMS)
        # Only take inputs from successfully completed raw Map A measurements.
        report=json.loads((path.parent/'raw'/'report.json').read_text())
        assert report['grade_map']=='A' and report['validation_opened'] is False and report['read_audit']['verified']
        assert report['probability_sha256']==x['probability_sha256'] and report['decisions']['elite']==x['n']
        g=report['arms']['v6-control']['guard']
        assert round(g['v6_below_25']*g['decisions'])==x['target_count']
        assert 0<=x['target_count']<=x['n'] and all(sum(a['count'])==x['n'] for a in x['arms'].values())
        formats[sid]=x
    assert formats, 'no successful raw Map A reports'
    scopes={s:sorted(k for k,x in formats.items() if x['scope']==s) for s in ('strict','legacy','powered-cube')}
    scopes['regular']=sorted(set(scopes['strict'])|set(scopes['legacy']))
    result={'protocol':'v7-joint-map-b-v1','run_id':run_id,'phase':'development','validation_opened':False,
            'complete':set(formats)==SETS,'formats':sorted(formats),'missing_formats':sorted(SETS-set(formats)),
            'source_runs':{s:x['source_run_id'] for s,x in formats.items()},'scopes':{}}
    for scope, ids in scopes.items():
        if not ids: continue
        xs=[formats[s] for s in ids]
        n=sum(x['n'] for x in xs); target=sum(x['target_count'] for x in xs)
        entry={'formats':ids,'n':n,'target_count':target,'target_share':target/n}
        for a in ARMS:
            r=np.concatenate([x['arms'][a]['ratio'] for x in xs])
            w=np.concatenate([x['arms'][a]['count'] for x in xs])
            tau,count=fit_b(r,w,target)
            entry[a]={'tau':tau,'grade_exponent':1/tau,'below25_count':count,'below25_share':count/n,'delta':(count-target)/n}
        result['scopes'][scope]=entry
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(result,indent=2,allow_nan=False)+'\n')
    print(json.dumps(result,indent=2))
    return result

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input',type=Path);p.add_argument('--output',type=Path);p.add_argument('--run-id',type=int)
    p.add_argument('--self-test',action='store_true')
    a=p.parse_args()
    if a.self_test:
        tau,count=fit_b([.08,.12,.24,.5,1.],[1,1,1,1,1],1)
        assert count==1 and tau>1
        assert fit_b([0,1],[2,3],2)==(1.,2)
        print('Map B weighted threshold fixtures passed.')
    else:
        assert a.input and a.output and a.run_id
        calibrate(a.input,a.run_id,a.output)
if __name__=='__main__': main()
