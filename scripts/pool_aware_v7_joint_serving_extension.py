#!/usr/bin/env python3
"""Development-proxy metrics, quantile bands, run mix and floor sensitivity."""
import argparse, io, itertools, json, zipfile
from pathlib import Path
import numpy as np
from scipy.stats import rankdata
from pool_aware_v7_joint_serving_rules import ALL, ARMS, LABEL, load, grade, fit_b, match

FLOORS=(20,25,30,35)
MIXES={'current_family':[(1,6,1),(1,5,2),(1,4,3)],'current_exact':[(1,5,2)],'more_easy':[(2,4,2)],'more_hard':[(1,3,4)]}
BANDS=('easy','medium','hard')
KEYS=('ratio','trophy_probability','expected_score','literal_implied_score','v6_ratio')
TRIALS=1000

def windows(s,p):
    return [2,3,4,5,6,7,8,9] if s=='powered-cube' else [2,2,3,4,5,6,7,8] if p.min()==2 else list(range(1,9))

def stats(v):
    if not len(v): return None
    return dict(n=len(v),mean=float(np.mean(v)),sd=float(np.std(v)),**dict(zip(('p05','p25','p50','p75','p95'),map(float,np.quantile(v,[.05,.25,.5,.75,.95])))))

def patterns(e,m,h):
    out=[]
    for easy in itertools.combinations(range(5),e):
        for hard in itertools.combinations([i for i in range(8) if i not in easy],h):
            early=sum(i<5 for i in hard)
            if h>=2 and not (early==(2 if h==4 else 1) or (h==3 and early==2)): continue
            if h>=2 and not 0<early<h: continue
            out.append(tuple(0 if i in easy else 2 if i in hard else 1 for i in range(8)))
    return out
PAT={k:[patterns(*m) for m in mixes] for k,mixes in MIXES.items()}

def expected(z,t):
    off=z['cand_offsets']; sizes=np.diff(off); mask=z['cohort']==0
    p=z['probability']; lead=np.maximum.reduceat(p,off[:-1]); ratio=p/np.repeat(lead,sizes)
    ix=off[:-1]+z['chosen']; mapped=95*ratio**(1/t); award=np.floor(mapped+.5); award[ix]=100
    ex=np.add.reduceat(p*award,off[:-1]); literal=np.add.reduceat(p*mapped,off[:-1]); actual=p[ix]
    if not np.isfinite(ex).all() or np.any(ex<0) or np.any(ex>100+1e-6): raise ValueError('expected score range')
    return actual[mask]*100,ex[mask],literal[mask]

def pool_tau(f,sets):
    v=np.concatenate([f[s]['data']['v6']['actual'] for s in sets]); target=int((grade(v)<25).sum())
    out={}
    for arm in ARMS[1:]:
        r=np.concatenate([f[s]['data'][arm]['actual'] for s in sets]); t=fit_b(r,target)
        if abs(int((grade(r**(1/t))<25).sum())-target)>1: raise ValueError('tail parity')
        out[arm]=t
    return out

def cells(v,mask):
    n=int(mask.sum()); base=int((mask&(v['floor']>=20)).sum()); out={}
    for t in FLOORS:
        keep=int((mask&(v['floor']>=t)).sum()); out[str(t)]=dict(n=n,failed=n-keep,remaining=keep,failure_rate=(n-keep)/n if n else None,loss_vs20=base-keep,loss_vs20_rate=(base-keep)/base if base else None)
    return out

def summarize_cells(v,mask):
    return {'all':cells(v,mask),**{b:cells(v,mask&(v['band']==j)) for j,b in enumerate(BANDS)}}

def feasible(groups,win,pat):
    return sum(match([groups[(p,b)] for p,b in zip(win,q)]) for q in pat)

def simulate(v,pick,draft,win,kind,rng):
    pools={(p,b):np.flatnonzero((pick==p)&(v['band']==b)&(v['floor']>=20)) for p in set(win) for b in range(3)}
    sums=[]; missed=np.zeros((8,3),int); attempts=np.zeros((8,3),int)
    for _ in range(TRIALS):
        ps=PAT[kind][rng.integers(len(PAT[kind]))]; pat=ps[rng.integers(len(ps))]; used=set(); total=0.; ok=True
        for i,(p,b) in enumerate(zip(win,pat)):
            attempts[i,b]+=1; pool=pools[p,b]
            # Rejection sampling is uniform over currently eligible rows.
            row=None
            if len(pool):
                for j in range(20):
                    k=int(pool[rng.integers(len(pool))]);
                    if int(draft[k]) not in used: row=k; break
                if row is None:
                    choices=[int(k) for k in pool if int(draft[k]) not in used]
                    if choices: row=choices[rng.integers(len(choices))]
            if row is None: missed[i,b]+=1; ok=False
            else: used.add(int(draft[row])); total+=v['expected_score'][row]
        if ok: sums.append(total)
    return np.array(sums),dict(trials=TRIALS,complete=len(sums),incomplete=TRIALS-len(sums),score=stats(sums),slots=[dict(round=i+1,pick=p,attempts=dict(zip(BANDS,map(int,attempts[i]))),shortfalls=dict(zip(BANDS,map(int,missed[i])))) for i,p in enumerate(win)])

def run(root,manifest,companion):
    f=load(root,manifest,companion)
    reg=[s for s,x in f.items() if x['scope'] in ('strict','legacy')]
    tau={'regular':pool_tau(f,reg),'powered-cube':pool_tau(f,['powered-cube'])}
    data={}; cut={}; o=dict(label=LABEL,phase='development',validation_opened=False,assessment_opened=False,production_accessed=False,missing=sorted(ALL-set(f)),tau=tau,scopes={},formats={},cutpoints=cut,mixes=MIXES,pattern_counts={k:[len(p) for p in ps] for k,ps in PAT.items()},sources={s:x['source'] for s,x in f.items()})
    for s,x in f.items():
        t=tau['powered-cube' if s=='powered-cube' else 'regular']; data[s]={}
        with zipfile.ZipFile(root/f'joint-r3-{s}.zip') as z:
            for arm in ARMS[1:]:
                with np.load(io.BytesIO(z.read(f'holdout-probabilities-{arm}.npz')),allow_pickle=False) as q:
                    prob,ex,literal=expected(q,t[arm]); v=x['data'][arm]
                    data[s][arm]=dict(ratio=grade(v['runner'],100),trophy_probability=prob,expected_score=ex,literal_implied_score=literal,v6_ratio=grade(x['data']['v6']['runner'],100),floor=grade(v['actual']**(1/t[arm])),active=np.isin(x['pick'],windows(s,x['pick'])))
        print('loaded expectations',s,flush=True)
    for name,sets in [('regular',reg),('powered-cube',['powered-cube'])]:
        cut[name]={}
        for arm in ARMS[1:]:
            pool=np.concatenate([v['expected_score'][v['active']&(v['floor']>=20)] for s in sets for v in [data[s][arm]]]); cut[name][arm]=list(map(float,np.quantile(pool,[.25,.75])))
    allruns={}
    for si,(s,x) in enumerate(f.items()):
        win=windows(s,x['pick']); pick=x['pick']; _,draft=np.unique(x['draft'],return_inverse=True); scope=x['scope']; fmt=dict(label=LABEL,scope=scope,n=x['n'],windows=win,arms={}); o['formats'][s]=fmt
        for ai,arm in enumerate(ARMS[1:]):
            v=data[s][arm]; lo,hi=cut['powered-cube' if s=='powered-cube' else 'regular'][arm]; v['band']=np.where(v['expected_score']<lo,2,np.where(v['expected_score']>=hi,0,1))
            a=dict(floors=summarize_cells(v,np.ones(len(pick),bool)),active_floors=summarize_cells(v,v['active']),by_pick={str(k):summarize_cells(v,pick==k) for k in sorted(set(pick))},runs={},feasibility={}); fmt['arms'][arm]=a
            for floor in FLOORS:
                groups={(p,b):set(draft[(pick==p)&(v['band']==b)&(v['floor']>=floor)]) for p in set(win) for b in range(3)}
                a['feasibility'][str(floor)]={kind:[dict(feasible=feasible(groups,win,pat),patterns=len(pat)) for pat in pats] for kind,pats in PAT.items()}
            for mi,kind in enumerate(MIXES):
                sums,report=simulate(v,pick,draft,win,kind,np.random.default_rng(1863+1000*si+10*ai+mi)); a['runs'][kind]=report; allruns[(s,arm,kind)]=sums
        print('simulated',s,flush=True)
    for scope in ('strict','legacy','powered-cube','selectable-only'):
        sets=[s for s,x in f.items() if x['scope']==scope]; o['scopes'][scope]={'label':LABEL,'formats':sets,'arms':{}}
        for arm in ARMS[1:]:
            v={k:np.concatenate([data[s][arm][k] for s in sets]) for k in (*KEYS,'floor','band','active')}; corr=np.corrcoef(np.array([rankdata(v[k]) for k in KEYS])); a=dict(distributions={k:stats(v[k]) for k in KEYS},rank_correlation={k:dict(zip(KEYS,map(float,corr[i]))) for i,k in enumerate(KEYS)},floors=summarize_cells(v,np.ones(len(v['floor']),bool)),active_floors=summarize_cells(v,v['active']),runs={}); o['scopes'][scope]['arms'][arm]=a
            for kind in MIXES:
                sums=np.concatenate([allruns[s,arm,kind] for s in sets]); a['runs'][kind]=dict(trials=TRIALS*len(sets),complete=len(sums),score=stats(sums),weighting='equal trials per format, conditional on completion')
    return o

def self_test():
    assert len(PAT['current_exact'][0])==60
    for k,ps in PAT.items():
        for mix,pat in zip(MIXES[k],ps):
            assert len(set(pat))==len(pat) and all(tuple(p.count(b) for b in range(3))==mix for p in pat)
    q={'cand_offsets':np.array([0,2,4]),'cohort':np.array([0,0]),'chosen':np.array([0,1]),'probability':np.array([.8,.2,.8,.2])}
    p,ex,lit=expected(q,1); assert np.allclose(p,[80,20]) and np.allclose(ex,[84.8,96]) and np.allclose(lit,[80.75,80.75])
    v={'floor':np.array([19,20,24,25,30,35]),'band':np.array([0,1,2,0,1,2])}; c=cells(v,np.ones(6,bool)); assert c['25']['failed']==3 and c['35']['loss_vs20']==4
    print('synthetic expectation, band pattern and floor tests passed')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__); p.add_argument('--input',type=Path); p.add_argument('--manifest',type=Path); p.add_argument('--output',type=Path); p.add_argument('--mom-run-id',type=int); p.add_argument('--self-test',action='store_true'); a=p.parse_args()
    if a.self_test: self_test()
    else:
        if not all([a.input,a.manifest,a.output]): p.error('input, manifest, output required')
        a.output.write_text(json.dumps(run(a.input,json.loads(a.manifest.read_text()),a.mom_run_id),indent=2,allow_nan=False)+'\n')
