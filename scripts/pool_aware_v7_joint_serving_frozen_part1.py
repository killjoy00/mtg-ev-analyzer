#!/usr/bin/env python3
"""Frozen J2-s1 development-only serving rules proxy. Aggregate outputs only."""
import argparse, hashlib, io, itertools, json, zipfile
from pathlib import Path
import numpy as np
from scipy.stats import rankdata

LABEL='Development-proxy strong draft decisions, not served inventory or player outcomes'
ARM='J2-s1'; SELECTABLE={'hbg','pio','sir'}; BANDS=['E','M','H']; FLOORS=[20,25,30,35]; FINDS=[.05,.10,.12,.15,.20]
MIXES={'current_family':[(1,6,1),(1,5,2),(1,4,3)],'current_exact':[(1,5,2)],'more_easy':[(2,4,2)],'more_hard':[(1,3,4)]}
GATES={'shape_current':(.75,.2),'cap85':(.85,.2),'cap90':(.90,.2),'structural_only':(1.,0.)}
KEYS=['v6_ratio','ratio','findability','expected_score','literal_expected']

def grade(r,cap=95): return np.floor(cap*r+.5).astype(np.int16)
def sha(path):
    with path.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
def stats(x):
    return None if not len(x) else {'n':len(x),'mean':float(np.mean(x)),'sd':float(np.std(x)),**dict(zip(['p05','p25','p50','p75','p95'],map(float,np.quantile(x,[.05,.25,.5,.75,.95]))))}
def patterns(e,m,h):
    out=[]
    for es in itertools.combinations(range(5),e):
        for hs in itertools.combinations([i for i in range(8) if i not in es],h):
            early=sum(i<5 for i in hs)
            if h>=2 and (not 0<early<h or (h==2 and early!=1) or (h==4 and early!=2)): continue
            out.append(tuple(0 if i in es else 2 if i in hs else 1 for i in range(8)))
    return out
PAT={k:[patterns(*m) for m in v] for k,v in MIXES.items()}
def windows(s,pick): return [2,3,4,5,6,7,8,9] if s=='powered-cube' else [2,2,3,4,5,6,7,8] if pick.min()==2 else list(range(1,9))
def gate(v,cap,ratio): return (v['size']>=4)&(v['leader']>0)&(v['leader']<=cap)&(v['runner_ratio']>=ratio)
def incumbent_gate(v): return (v['size']>=4)&(v['v6_leader']>0)&(v['v6_leader']<=.75)&(v['v6_runner_ratio']>=.2)
def pass_find(v,t=.12): return (v['size']>=4)&(v['findability']>=100*t)
def fit_tau(r,v6):
    n=int((v6<25).sum()); zero=int((r==0).sum()); bounds=np.sort(np.log(r[(r>0)&(r<1)])/np.log(24.5/95)); k=len(bounds)-(n-zero)
    if not (0<=k<=len(bounds)): raise ValueError('impossible target')
    lo=bounds[k-1] if k else 0.; hi=bounds[k] if k<len(bounds) else np.inf
    t=1. if lo<1.<hi else (lo+hi)/2 if np.isfinite(hi) else max(1.,lo+1.)
    if int((grade(r**(1/t))<25).sum())!=n: raise ValueError('tail mismatch')
    return dict(tau=float(t),interval=[float(lo),float(hi) if np.isfinite(hi) else None],target=n,n=len(r),achieved=int((grade(r**(1/t))<25).sum()))
def expected_rows(root,s,temp,tau=None):
    with zipfile.ZipFile(root/f'joint-r3-{s}.zip') as z:
        meta=json.loads(z.read('development.json'))
        if meta['validation_opened'] is not False or meta['protocol']!='v7-joint-v1' or meta['set']!=s: raise ValueError('bad phase or identity')
        with np.load(io.BytesIO(z.read('holdout-probabilities-J2-s1.npz')),allow_pickle=False) as a:
            o=a['cand_offsets']; starts=o[:-1]; size=np.diff(o); mask=a['cohort']==0; c=starts+a['chosen']; rr=np.repeat(np.arange(len(starts)),size); p=a['probability']; v=a['v6_probability'];
            if len(mask)!=len(starts) or np.any(a['chosen']<0) or np.any(a['chosen']>=size) or np.any(p<0) or np.any(v<0) or not np.isfinite(p).all() or not np.isfinite(v).all(): raise ValueError('invalid pack')
            if not np.allclose(np.add.reduceat(p,starts),1,atol=1e-10) or not np.allclose(np.add.reduceat(v,starts),1,atol=1e-10): raise ValueError('probability normalization')
            loss=float(-np.log(p[c][mask]).mean()); ref=meta['arms'][ARM]['holdout_strong']; assert int(mask.sum())==ref['decisions']==meta['rows']['holdout_strong'] and abs(loss-ref['log_loss'])<1e-9
            pp=p**temp; pp=pp/np.add.reduceat(pp,starts)[rr]; lead=np.maximum.reduceat(pp,starts); vl=np.maximum.reduceat(v,starts); ix=np.arange(len(p));
            # Max excluding one occurrence of the leader, including ties.
            top=np.minimum.reduceat(np.where(pp==lead[rr],ix,len(p)),starts); vt=np.minimum.reduceat(np.where(v==vl[rr],ix,len(v)),starts)
            sec=np.maximum.reduceat(np.where(ix==top[rr],0.,pp),starts); vs=np.maximum.reduceat(np.where(ix==vt[rr],0.,v),starts)
            r=pp[c]/lead; vr=v[c]/vl; q=dict(pick=a['pick'][mask],draft=np.unique(a['draft'][mask],return_inverse=True)[1],size=size[mask],leader=lead[mask],v6_leader=vl[mask],runner_ratio=(sec/lead)[mask],v6_runner_ratio=(vs/vl)[mask],ratio=grade(sec/lead,100)[mask],v6_ratio=grade(vs/vl,100)[mask],findability=100*pp[c][mask],actual_ratio=r[mask],v6_implied=grade(vr)[mask],tempered_loss=-np.log(pp[c][mask]),raw_loss=loss)
            if tau is not None:
                mapped=95*(pp/lead[rr])**(1/tau); rounded=np.floor(mapped+.5); rounded[c]=100
                q['expected_score']=np.add.reduceat(pp*rounded,starts)[mask]; q['literal_expected']=np.add.reduceat(pp*mapped,starts)[mask]; q['mapped_implied']=grade(r**(1/tau))[mask]
                assert np.all(q['expected_score']<=100+1e-8)
            return meta,q

def counts(v,m):
    n=int(m.sum());
    if n==0:return {'n':0}
    f=pass_find(v); old=incumbent_gate(v); g=gate(v,.75,.2); v6f=v['v6_implied']>=20; cur=v6f&old; struct=v['size']>=4
    out={'n':n,'v6_floor20_fail':int((m&~v6f).sum()),'v6_floor40_fail':int((m&(v['v6_implied']<40)).sum()),'findability_fail':{str(t):int((m&~pass_find(v,t)).sum()) for t in FINDS},'map_b_floor_fail':{str(t):int((m&(v['mapped_implied']<t)).sum()) for t in FLOORS},'v6_gate_fail':int((m&~old).sum()),'j_gate_fail':int((m&~g).sum()),'j_new_gate_fail':int((m&old&~g).sum()),'j_new_gate_pass':int((m&~old&g).sum()),'gate_fail_size':int((m&~struct).sum()),'gate_fail_leader':int((m&struct&(v['leader']>.75)).sum()),'gate_fail_ratio':int((m&struct&(v['runner_ratio']<.2)).sum()),'gate_fail_both_shape':int((m&struct&(v['leader']>.75)&(v['runner_ratio']<.2)).sum()),'v6_full_keep':int((m&cur).sum()),'findability_keep':int((m&f).sum()),'findability_and_gate_keep':{k:int((m&f&gate(v,*spec)).sum()) for k,spec in GATES.items()},'full_newly_removed':int((m&cur&~(f&g)).sum()),'full_newly_admitted':int((m&~cur&f&g).sum()),'find_only_newly_removed':int((m&cur&~f).sum()),'find_only_newly_admitted':int((m&~cur&f).sum()),'expected_score':stats(v['expected_score'][m]),'findability':stats(v['findability'][m]),'easy_findability_50':int((m&f&(v['findability']>=50)).sum()),'easy_findability_60':int((m&f&(v['findability']>=60)).sum())}
    return out

def cells(v,m): return {'all':counts(v,m),**{b:counts(v,m&(v['band']==i)) for i,b in enumerate(BANDS)}}
def comparison(v):
    eligible=v['v6_implied']>=20; old=eligible&(v['v6_implied']<40); t=float(np.quantile(v['findability'][eligible],old.sum()/eligible.sum())); new=eligible&(v['findability']<t); f12=eligible&(v['findability']<12); groups={}
    def desc(m): return {'n':int(m.sum()),'v6_implied':float(v['v6_implied'][m].mean()) if m.any() else None,'findability':float(v['findability'][m].mean()) if m.any() else None,'map_b_implied':float(v['mapped_implied'][m].mean()) if m.any() else None,'j_top':float((v['actual_ratio'][m]>=1-1e-12).mean()) if m.any() else None}
    for k,m in [('both',old&new),('only_v6_floor',old&~new),('only_matched_findability',new&~old),('kept_both',eligible&~old&~new)]:groups[k]=desc(m)
    return {'eligible':int(eligible.sum()),'v6_remove':int(old.sum()),'matched_threshold_percent':t,'matched_remove':int(new.sum()),'find12_remove':int(f12.sum()),'groups':groups,'findability_sweep':{str(t):int((eligible&(v['findability']<100*t)).sum()) for t in FINDS}}

def distinct_feasible(groups):
    # Bipartite matching, slot to source draft, without enumerating products.
    assigned={}
    def place(i,seen):
        for d in groups[i]:
            if d in seen:continue
            seen.add(d)
            if d not in assigned or place(assigned[d],seen): assigned[d]=i; return True
        return False
    return all(place(i,set()) for i in sorted(range(len(groups)),key=lambda i:len(groups[i])))

def pools_for(v,win,keep,easy_find=0):
    p=v['pick']; b=v['band']; f=v['findability']; return {(k,i):np.flatnonzero(keep&(p==k)&(b==i)&((f>=easy_find) if i==0 else True)) for k in set(win) for i in range(3)}
def feasibility(v,win,keep,easy_find=0):
    pools=pools_for(v,win,keep,easy_find); groups={k:set(v['draft'][q].tolist()) for k,q in pools.items()}
    return {'supply':{str(p):{b:{'rows':len(pools[p,i]),'distinct_drafts':len(groups[p,i])} for i,b in enumerate(BANDS)} for p in sorted(set(win))},'patterns':{k:[{'feasible':sum(distinct_feasible([groups[p,b] for p,b in zip(win,pat)]) for pat in ps),'total':len(ps)} for ps in patlist] for k,patlist in PAT.items()}}
def simulate(v,win,keep,kind,seed,easy_find=0,n=1000):
    rng=np.random.default_rng(seed); pools=pools_for(v,win,keep,easy_find); scores=[]; attempt=np.zeros((8,3),int); fail=np.zeros((8,3),int)
    for _ in range(n):
        ps=PAT[kind][rng.integers(len(PAT[kind]))]; pat=ps[rng.integers(len(ps))]; used=set(); total=0; success=True
        for j,(p,b) in enumerate(zip(win,pat)):
            attempt[j,b]+=1; pool=pools[p,b]; row=None
            if len(pool):
                for _ in range(20):
                    idx=int(pool[rng.integers(len(pool))]);
                    if int(v['draft'][idx]) not in used: row=idx; break
                if row is None:
                    legal=pool[~np.isin(v['draft'][pool],list(used))]
                    if len(legal):row=int(legal[rng.integers(len(legal))])
            if row is None:fail[j,b]+=1;success=False
            else:used.add(int(v['draft'][row]));total+=v['expected_score'][row]
        if success:scores.append(total)
    return np.asarray(scores),{'n':n,'complete':len(scores),'score':stats(scores),'slots':[{'round':j+1,'pick':p,'attempts':dict(zip(BANDS,map(int,attempt[j]))),'shortfalls':dict(zip(BANDS,map(int,fail[j])))} for j,p in enumerate(win)]}

def run(root,digests,tau_override=None):
    dg=dict(line.split() for line in Path(digests).read_text().splitlines() if line.strip()); assert len(dg)==32
    for s,h in dg.items():
        assert sha(root/f'joint-r3-{s}.zip')==h, f'digest mismatch {s}'
    with zipfile.ZipFile(root/'joint-r3-pooled-final.zip') as z: pooled=json.loads(z.read('pooled.json'))
    assert pooled['phase']=='development' and pooled['validation_opened'] is False and pooled['protocol']=='v7-joint-v1' and len(pooled['formats'])==31 and set(pooled['formats'])==set(dg)-{'pooled-final'}
    scopes={s:('selectable-only' if s in SELECTABLE else next(k for k in ('strict','legacy','powered-cube') if s in pooled['scopes'][k])) for s in pooled['formats']}; temps={}; initial={}; group={}
    for s in pooled['formats']:
        scope=scopes[s]; t=1. if s=='powered-cube' else 1.1; temps[s]=t; meta,v=expected_rows(root,s,t); initial[s]=v; group[s]='powered-cube' if s=='powered-cube' else 'regular'; assert len(v['pick'])==pooled['per_format'][s][ARM]['decisions'] and abs(v['raw_loss']-pooled['per_format'][s][ARM]['log_loss_raw'])<1e-9
    for scope in ('strict','legacy','powered-cube'):
        s=[k for k in initial if scopes[k]==scope]; loss=np.concatenate([initial[k]['tempered_loss'] for k in s]); assert len(loss)==pooled['arms'][ARM][scope]['decisions'] and abs(loss.mean()-pooled['arms'][ARM][scope]['log_loss_tempered'])<1e-9
    tau={}
    for key in ['regular','powered-cube']:
        sets=[s for s in initial if group[s]==key and s not in SELECTABLE]; r=np.concatenate([initial[s]['actual_ratio'] for s in sets]); v6=np.concatenate([initial[s]['v6_implied'] for s in sets]); tau[key]=fit_tau(r,v6)
        if tau_override is not None:
            t=float(tau_override[key]); assert t>0 and int((grade(r**(1/t))<25).sum())==int((v6<25).sum()); tau[key]['tau']=t; tau[key]['source']='official override verified by exact tail parity'
    print('tau',tau,flush=True); del initial
    data={}; cut={}
    for s in pooled['formats']:
        meta,v=expected_rows(root,s,temps[s],tau[group[s]]['tau']); v['active']=np.isin(v['pick'],windows(s,v['pick'])); data[s]=v
        print('verified',s,len(v['pick']),flush=True)
    for g in ('regular','powered-cube'):
        x=np.concatenate([v['expected_score'][v['active']&pass_find(v)] for s,v in data.items() if group[s]==g and s not in SELECTABLE]); cut[g]=list(map(float,np.quantile(x,[.25,.75])))
    for s,v in data.items():
        lo,hi=cut[group[s]];v['band']=np.where(v['expected_score']<lo,2,np.where(v['expected_score']>=hi,0,1))
    report={'label':LABEL,'phase':'development','arm':ARM,'source_runs':[46284666821,46310120996,46316888773],'pooled_sha256':dg['pooled-final'],'validated_artifacts':len(dg),'validation_opened':False,'production_accessed':False,'temperatures':{'strict':1.1,'legacy':1.1,'powered-cube':1.},'tau_status':'official override' if tau_override else 'provisional independent fit, not frozen','tau':tau,'cutpoints':cut,'mixes':MIXES,'formats':{},'scopes':{},'gate':GATES}; sums={}
    for si,(s,v) in enumerate(data.items()):
        win=windows(s,v['pick']); f=pass_find(v); g=gate(v,.75,.2); o={'label':LABEL,'scope':scopes[s],'windows':win,'all':cells(v,np.ones(len(f),bool)),'active':cells(v,v['active']),'by_pick':{str(p):cells(v,v['pick']==p) for p in sorted(set(v['pick']))},'floor_comparison':comparison(v),'feasibility':{},'runs':{}}
        for name,spec in GATES.items():
            keep=f&gate(v,*spec); o['feasibility'][name]=feasibility(v,win,keep)
        for x in (50,60):
            for name,keep in [('structural_only',f),('shape_current',f&g)]:o['feasibility'][f'{name}_easy{x}']=feasibility(v,win,keep,x)
        for t in FLOORS:o['feasibility'][f'map_b_floor_{t}']=feasibility(v,win,(v['size']>=4)&(v['mapped_implied']>=t))
        for gi,(name,keep) in enumerate([('structural_only',f),('shape_current',f&g)]):
            o['runs'][name]={}
            for mi,kind in enumerate(MIXES):
                scores,res=simulate(v,win,keep,kind,1863+1000*si+100*gi+mi);o['runs'][name][kind]=res;sums[s,name,kind]=scores
        report['formats'][s]=o;print('simulation',s,flush=True)
    for scope in ('regular','strict','legacy','powered-cube','selectable-only'):
        sets=[s for s in data if (scope=='regular' and scopes[s] in ('strict','legacy')) or scopes[s]==scope]; keys=next(iter(data.values())).keys(); v={k:np.concatenate([data[s][k] for s in sets]) for k in keys if k!='raw_loss'}; n=len(v['pick']); cor=np.corrcoef(np.array([rankdata(v[k]) for k in KEYS])); o={'label':LABEL,'sets':sets,'distributions':{k:stats(v[k]) for k in KEYS},'rank_correlations':{k:dict(zip(KEYS,map(float,cor[i]))) for i,k in enumerate(KEYS)},'all':cells(v,np.ones(n,bool)),'active':cells(v,v['active']),'floor_comparison':comparison(v),'runs':{}}
        for g in ('structural_only','shape_current'):
            o['runs'][g]={k:{'trials':1000*len(sets),'complete':sum(len(sums[s,g,k]) for s in sets),'score':stats(np.concatenate([sums[s,g,k] for s in sets]))} for k in MIXES}
        report['scopes'][scope]=o
    return report

if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('--root',type=Path,required=True);a.add_argument('--digests',required=True);a.add_argument('--output',type=Path,required=True);a.add_argument('--tau-json');args=a.parse_args(); assert len(PAT['current_exact'][0])==60; assert grade(np.array([19.49,19.5,24.49,24.5])/95).tolist()==[19,20,24,25]; assert distinct_feasible([{1,2},{1}]) and not distinct_feasible([{1},{1}]); report=run(args.root,args.digests,json.loads(args.tau_json) if args.tau_json else None);args.output.write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
