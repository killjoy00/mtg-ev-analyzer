#!/usr/bin/env python3
"""Development-only supplement: mixed feasibility and pooled display parity."""
import argparse, itertools, json
from pathlib import Path
import numpy as np
from pool_aware_v7_joint_serving_rules import load, analyze, grade, fit_b, match, views, ARMS, LABEL

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--input',type=Path,required=True); p.add_argument('--manifest',type=Path,required=True); p.add_argument('--mom-run-id',type=int); p.add_argument('--output',type=Path,required=True)
a=p.parse_args(); f=load(a.input,json.loads(a.manifest.read_text()),a.mom_run_id); r=analyze(f)
reg=[s for s in f if f[s]['scope'] in ('strict','legacy')]; grid=f[reg[0]]['grid']; n=sum(f[s]['n'] for s in reg)
out=dict(label=LABEL,phase='development',validation_opened=False,assessment_opened=False,production_accessed=False,missing=r['missing'],pooled_display={},mixed_proxy={},tail={},prior_snapshot={})
for arm in ARMS:
    loss=sum(f[s]['losses'][arm] for s in reg)/n
    out['pooled_display'][arm]=dict(exponent=float(grid[loss.argmin()]),loss=float(loss.min()),raw=float(loss[grid==1][0]),at_175=float(loss[grid==1.75][0]))
for scope,sets in [('regular',reg),('powered-cube',['powered-cube'])]:
    v=np.concatenate([f[s]['data']['v6']['actual'] for s in sets]); target=int((grade(v)<25).sum())
    out['tail'][scope]=dict(n=len(v),v6=target,**{arm:int((grade(np.concatenate([f[s]['data'][arm]['actual'] for s in sets])**(1/r['tau'][scope][arm]))<25).sum()) for arm in ARMS[1:]})
prior=set('blb dft dsk ecl eoe fdn fra hob ktk lci mh3 msh tmt bro neo one powered-cube'.split())
if prior<=set(f):
    for scope in ('strict','legacy','powered-cube'):
        sets=[s for s in f if s in prior and f[s]['scope']==scope]; v=np.concatenate([f[s]['data']['v6']['actual'] for s in sets])
        out['prior_snapshot'][scope]={arm:fit_b(np.concatenate([f[s]['data'][arm]['actual'] for s in sets]),int((grade(v)<25).sum())) for arm in ARMS[1:]}
req=['hob','msh','sos'] # Checked-in latest three, not a claim about live releases.
for view in ['v6','J2 raw','J2 B','J2-S raw','J2-S B']:
    vs={s:views(f[s],r['tau']['regular'])[view] for s in reg}; counts=0
    for e,h,l in itertools.product(range(5),range(5),range(5,8)):
        if e==h: continue
        bands=[0 if i==e else 2 if i in (h,l) else 1 for i in range(8)]
        groups=[{s for s in reg if np.any(vs[s][0]&(vs[s][1]==j)&(f[s]['pick']==i+1))} for i,j in enumerate(bands)]
        for slots in itertools.permutations(range(8),3):
            if all(s in groups[i] for s,i in zip(req,slots)) and match([g-set(req) for i,g in enumerate(groups) if i not in slots]): counts+=1; break
    out['mixed_proxy'][view]=dict(patterns=60,feasible=counts,required_sets=req,distinct_sets=True)
a.output.write_text(json.dumps(out,indent=2,allow_nan=False)+'\n')
