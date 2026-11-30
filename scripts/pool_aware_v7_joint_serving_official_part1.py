#!/usr/bin/env python3
"""Development only. Arm, official tau and pooled artifacts are explicit inputs."""
import argparse, hashlib, io, itertools, json, zipfile
from pathlib import Path
import numpy as np
from scipy.stats import rankdata
LABEL='Development proxy, not served inventory or player outcomes'
SELECTABLE={'hbg','pio','sir'}; BANDS=('E','M','H'); FLOORS=(20,25,30,35); FINDS=(.05,.10,.12,.15,.20)
MIXES={'current_family':[(1,6,1),(1,5,2),(1,4,3)],'current_exact':[(1,5,2)],'more_easy':[(2,4,2)],'more_hard':[(1,3,4)]}
SIM=('shape_current','structural_only','upper85','upper90','upper95'); KEYS=('v6_ratio','ratio','findability','expected','literal_expected')
def grade(r,cap=95): return np.floor(cap*r+.5).astype(np.int16)
def stats(x):
    return None if not len(x) else dict(n=len(x),mean=float(np.mean(x)),sd=float(np.std(x)),**dict(zip(('p05','p25','p50','p75','p95'),map(float,np.quantile(x,[.05,.25,.5,.75,.95])))))
def patterns(e,m,h):
    out=[]
    for es in itertools.combinations(range(5),e):
        for hs in itertools.combinations([i for i in range(8) if i not in es],h):
            early=sum(i<5 for i in hs)
            if h>=2 and (not 0<early<h or (h==2 and early!=1) or (h==4 and early!=2)): continue
            out.append(tuple(0 if i in es else 2 if i in hs else 1 for i in range(8)))
    return np.array(out)
PAT={k:[patterns(*m) for m in v] for k,v in MIXES.items()}
def windows(s,p): return [2,3,4,5,6,7,8,9] if s=='powered-cube' else [2,2,3,4,5,6,7,8] if p.min()==2 else list(range(1,9))
def load(root,s,arm,pooled,tau):
    with zipfile.ZipFile(root/f'joint-r3-{s}.zip') as z:
        meta=json.loads(z.read('development.json')); assert meta['validation_opened'] is False and meta['protocol']=='v7-joint-v1' and meta['set']==s
        evidence='powered-cube' if s=='powered-cube' else 'strict' if meta['evidence_class']=='strict_game_time' else 'legacy'
        if s not in SELECTABLE: assert s in pooled['scopes'][evidence],(s,meta['evidence_class'])
        temp=pooled['arms'][arm][evidence]['temperature_exponent']; assert temp>0 and tau>0
        with np.load(io.BytesIO(z.read(f'holdout-probabilities-{arm}.npz')),allow_pickle=False) as a:
            o=a['cand_offsets']; st=o[:-1]; size=np.diff(o); c=st+a['chosen']; mask=a['cohort']==0; rr=np.repeat(np.arange(len(st)),size); p=a['probability']; v=a['v6_probability']; idx=np.arange(len(p))
            assert len(st)==len(mask) and np.all(a['chosen']>=0) and np.all(a['chosen']<size) and np.all(np.isfinite(p)) and np.all(np.isfinite(v)) and np.all(p>=0) and np.all(v>=0)
            assert np.allclose(np.add.reduceat(p,st),1,atol=1e-10) and np.allclose(np.add.reduceat(v,st),1,atol=1e-10)
            ref=pooled['per_format'][s][arm]; assert int(mask.sum())==ref['decisions']==meta['rows']['holdout_strong']; assert abs(-np.log(p[c][mask]).mean()-ref['log_loss_raw'])<1e-9
            pp=p**temp; pp/=np.add.reduceat(pp,st)[rr]; l=np.maximum.reduceat(pp,st); vl=np.maximum.reduceat(v,st)
            top=np.minimum.reduceat(np.where(pp==l[rr],idx,len(p)),st); vt=np.minimum.reduceat(np.where(v==vl[rr],idx,len(v)),st)
            r=np.maximum.reduceat(np.where(idx==top[rr],0.,pp),st)/l; vr=np.maximum.reduceat(np.where(idx==vt[rr],0.,v),st)/vl
            ratio=pp[c]/l; raw=95*(pp/l[rr])**(1/tau); awards=np.floor(raw+.5); awards[c]=100
            d=dict(pick=a['pick'],size=size,leader=l,v6_leader=vl,runner=r,v6_runner=vr,ratio=grade(r,100),v6_ratio=grade(vr,100),findability=100*pp[c],expected=np.add.reduceat(pp*awards,st),literal_expected=np.add.reduceat(pp*raw,st),implied=grade(ratio**(1/tau)),v6_implied=grade(v[c]/vl),top=(ratio>=1-1e-12),loss=-np.log(pp[c])); d={k:x[mask] for k,x in d.items()}; d['draft']=np.unique(a['draft'][mask],return_inverse=True)[1]
            assert np.all(d['expected']<=100+1e-8); d['active']=np.isin(d['pick'],windows(s,d['pick'])); return d,evidence,temp

def policies(v):
    b=(v['size']>=4)&(v['findability']>=12); s=v['runner']>=.2
    return dict(shape_current=b&s&(v['leader']<=.75),leader85=b&s&(v['leader']<=.85),leader90=b&s&(v['leader']<=.90),structural_only=b,**{f'upper{c}':b&(v['findability']<=c) for c in (85,90,95)})
def summarize(v,m):
    n=int(m.sum()); p=policies(v); bn=int((m&p['structural_only']).sum()); old=(v['size']>=4)&(v['v6_leader']<=.75)&(v['v6_runner']>=.2); j=(v['size']>=4)&(v['leader']<=.75)&(v['runner']>=.2); v6f=v['v6_implied']>=20
    r=dict(n=n,v6_below25=int((m&(v['v6_implied']<25)).sum()),map_b_below25=int((m&(v['implied']<25)).sum()),v6_floor20_fail=int((m&~v6f).sum()),v6_floor40_fail=int((m&(v['v6_implied']<40)).sum()),v6_gate_fail=int((m&~old).sum()),j_gate_fail=int((m&~j).sum()),new_gate_fail=int((m&old&~j).sum()),new_gate_pass=int((m&~old&j).sum()),size_fail=int((m&(v['size']<4)).sum()),leader_fail=int((m&(v['size']>=4)&(v['leader']>.75)).sum()),runner_fail=int((m&(v['size']>=4)&(v['runner']<.2)).sum()),both_shape_fail=int((m&(v['size']>=4)&(v['leader']>.75)&(v['runner']<.2)).sum()),v6_full_keep=int((m&old&v6f).sum()),findability_fail={str(t):int((m&((v['size']<4)|(v['findability']<100*t))).sum()) for t in FINDS},map_b_floor_fail={str(t):int((m&(v['implied']<t)).sum()) for t in FLOORS},expected=stats(v['expected'][m]),findability=stats(v['findability'][m]),policies={})
    for k,keep in p.items():
        z=m&keep; count=int(z.sum()); bs={b:int((z&(v['band']==i)).sum()) for i,b in enumerate(BANDS)}; r['policies'][k]=dict(keep=count,removed=n-count,removed_pct=(100*(n-count)/n if n else None),incremental_removed=bn-count,incremental_removed_pct=(100*(bn-count)/bn if bn else None),bands=bs,band_mix_pct={b:100*x/count if count else None for b,x in bs.items()})
    return r

def cells(v,m): return {'all':summarize(v,m),**{b:summarize(v,m&(v['band']==i)) for i,b in enumerate(BANDS)}}
def compare(v):
    eligible=v['v6_implied']>=20; old=eligible&(v['v6_implied']<40); threshold=float(np.quantile(v['findability'][eligible],old.sum()/eligible.sum())); new=eligible&(v['findability']<threshold)
    def desc(m): return dict(n=int(m.sum()),v6_implied=stats(v['v6_implied'][m]),findability=stats(v['findability'][m]),map_b_implied=stats(v['implied'][m]),j_top=float(v['top'][m].mean()) if m.any() else None)
    return dict(eligible=int(eligible.sum()),v6_remove=int(old.sum()),matched_threshold_percent=threshold,matched_remove=int(new.sum()),groups={k:desc(m) for k,m in [('both',old&new),('only_v6',old&~new),('only_findability',new&~old),('kept_both',eligible&~old&~new)]},findability_sweep={str(t):int((eligible&(v['findability']<100*t)).sum()) for t in FINDS})
def pools(v,win,keep,easy=0): return {(p,b):np.flatnonzero(keep&(v['pick']==p)&(v['band']==b)&((v['findability']>=easy) if b==0 else True)) for p in set(win) for b in range(3)}
def match(groups):
    if min(map(len,groups))>=len(groups): return True
    assigned={}
    def place(i,seen):
        for d in groups[i]:
            if d in seen: continue
            seen.add(d)
            if d not in assigned or place(assigned[d],seen): assigned[d]=i; return True
        return False
    return all(place(i,set()) for i in sorted(range(len(groups)),key=lambda i:len(groups[i])))
def feasibility(v,win,keep,easy=0):
    p=pools(v,win,keep,easy); g={k:set(v['draft'][x].tolist()) for k,x in p.items()}
    return dict(supply={str(k):{b:dict(rows=len(p[k,i]),distinct_drafts=len(g[k,i])) for i,b in enumerate(BANDS)} for k in sorted(set(win))},patterns={k:[dict(feasible=sum(match([g[w,b] for w,b in zip(win,pat)]) for pat in ps),total=len(ps)) for ps in patlist] for k,patlist in PAT.items()})
def simulate(v,win,keep,kind,seed,n=1000):
    rng=np.random.default_rng(seed); p=pools(v,win,keep); mix=rng.integers(len(PAT[kind]),size=n); pat=np.empty((n,8),int)
    for i,ps in enumerate(PAT[kind]):
        mask=mix==i; pat[mask]=ps[rng.integers(len(ps),size=int(mask.sum()))]
    draft=np.full((n,8),-1,int); total=np.zeros(n); complete=np.ones(n,bool); slots=[]
    for j,w in enumerate(win):
        attempts={}; failures={}
        for b,name in enumerate(BANDS):
            ix=np.flatnonzero(pat[:,j]==b); pool=p[w,b]; attempts[name]=len(ix); failures[name]=0
            if not len(ix): continue
            if not len(pool): complete[ix]=False; failures[name]=len(ix); continue
            choice=pool[rng.integers(len(pool),size=len(ix))]; bad=np.any(draft[ix,:j]==v['draft'][choice,None],axis=1)
            for i in np.flatnonzero(bad):
                allowed=pool[~np.isin(v['draft'][pool],draft[ix[i],:j])]
                if len(allowed): choice[i]=allowed[rng.integers(len(allowed))]
                else: choice[i]=-1; complete[ix[i]]=False; failures[name]+=1
            ok=choice>=0; draft[ix[ok],j]=v['draft'][choice[ok]]; total[ix[ok]]+=v['expected'][choice[ok]]
        slots.append(dict(round=j+1,pick=w,attempts=attempts,shortfalls=failures))
    scores=total[complete]; return scores,dict(trials=n,complete=len(scores),score=stats(scores),slots=slots)
def run(a):
    manifest=dict(l.split() for l in a.digests.read_text().splitlines() if l.strip()); assert len(manifest)==32
    for s,h in manifest.items():
        with (a.root/f'joint-r3-{s}.zip').open('rb') as f: assert hashlib.file_digest(f,'sha256').hexdigest()==h,s
    with zipfile.ZipFile(a.root/'joint-r3-pooled-final.zip') as z: pooled=json.loads(z.read('pooled.json'))
    assert pooled['phase']=='development' and pooled['validation_opened'] is False and pooled['protocol']=='v7-joint-v1' and len(pooled['formats'])==31 and set(pooled['formats'])==set(manifest)-{'pooled-final'}
    data={}; scopes={}; temps={}; tau={'regular':a.tau_regular,'powered-cube':a.tau_cube}
    for s in sorted(pooled['formats']):
        v,e,t=load(a.root,s,a.arm,pooled,tau['powered-cube' if s=='powered-cube' else 'regular']); data[s]=v; temps[s]=t; scopes[s]='selectable-only' if s in SELECTABLE else e; print('verified',s,len(v['pick']),flush=True)
    groups={k:[s for s in data if scopes[s]==k] for k in ('strict','legacy','powered-cube','selectable-only')}; groups['regular']=groups['strict']+groups['legacy']; groups['all-regular']=groups['regular']+groups['selectable-only']
    for k in ('strict','legacy','powered-cube','regular'):
        loss=np.concatenate([data[s]['loss'] for s in groups[k]]); ref=pooled['arms'][a.arm][k]; assert len(loss)==ref['decisions'] and abs(loss.mean()-ref['log_loss_tempered'])<1e-9
    parity={}
    for k,g in [('regular','all-regular'),('powered-cube','powered-cube')]:
        x=np.concatenate([data[s]['v6_implied'] for s in groups[g]]); y=np.concatenate([data[s]['implied'] for s in groups[g]]); parity[k]=dict(n=len(x),v6=int((x<25).sum()),j=int((y<25).sum())); assert parity[k]['v6']==parity[k]['j'],parity
    cuts={}
    for k in ('regular','powered-cube'):
        x=np.concatenate([data[s]['expected'][data[s]['active']&policies(data[s])['structural_only']] for s in groups[k]]); cuts[k]=list(map(float,np.quantile(x,[.25,.75])))
    for s,v in data.items():
        lo,hi=cuts['powered-cube' if s=='powered-cube' else 'regular']; v['band']=np.where(v['expected']<lo,2,np.where(v['expected']>=hi,0,1))
    report=dict(label=LABEL,phase='development',arm=a.arm,source_runs=a.source_runs,pooled_sha256=manifest['pooled-final'],validated_artifacts=len(manifest),validation_opened=False,assessment_opened=False,production_accessed=False,temperatures=temps,tau=tau,tau_parity=parity,cutpoints=cuts,mixes=MIXES,lower_findability_provisional=.12,formats={},scopes={}); scores={}
    for si,(s,v) in enumerate(data.items()):
        win=windows(s,v['pick']); p=policies(v); o=dict(scope=scopes[s],windows=win,all=cells(v,np.ones(len(v['pick']),bool)),active=cells(v,v['active']),by_pick={str(k):cells(v,v['pick']==k) for k in sorted(set(v['pick']))},floor_comparison=compare(v),feasibility={},runs={})
        for k,keep in p.items():
            o['feasibility'][k]=feasibility(v,win,keep)
            if k in SIM:
                for ef in (50,60): o['feasibility'][f'{k}_easy{ef}']=feasibility(v,win,keep,ef)
                o['runs'][k]={}
                for mi,m in enumerate(MIXES): scores[s,k,m],o['runs'][k][m]=simulate(v,win,keep,m,1863+si*1000+mi,a.trials)
        for t in FLOORS: o['feasibility'][f'map_b_floor_{t}']=feasibility(v,win,(v['size']>=4)&(v['implied']>=t))
        report['formats'][s]=o; print('simulated',s,flush=True)
    for k,sets in groups.items():
        v={c:np.concatenate([data[s][c] for s in sets]) for c in next(iter(data.values())) if c!='draft'}; corr=np.corrcoef(np.array([rankdata(v[c]) for c in KEYS])); o=dict(sets=sets,distributions={c:stats(v[c]) for c in KEYS},rank_correlations={c:dict(zip(KEYS,map(float,corr[i]))) for i,c in enumerate(KEYS)},all=cells(v,np.ones(len(v['pick']),bool)),active=cells(v,v['active']),floor_comparison=compare(v),runs={})
        for g in SIM:
            o['runs'][g]={}
            for m in MIXES:
                q=np.concatenate([scores[s,g,m] for s in sets]); o['runs'][g][m]=dict(trials=a.trials*len(sets),complete=len(q),score=stats(q))
        report['scopes'][k]=o
    return report
if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__); p.add_argument('--root',type=Path,required=True); p.add_argument('--digests',type=Path,required=True); p.add_argument('--arm',required=True); p.add_argument('--tau-regular',type=float,required=True); p.add_argument('--tau-cube',type=float,required=True); p.add_argument('--source-runs',nargs='+',type=int,required=True); p.add_argument('--trials',type=int,default=1000); p.add_argument('--output',type=Path,required=True); a=p.parse_args(); assert len(PAT['current_exact'][0])==60; assert grade(np.array([19.49,19.5,24.49,24.5])/95).tolist()==[19,20,24,25]; assert match([{1,2},{1}]) and not match([{1},{1}]); a.output.write_text(json.dumps(run(a),indent=2,allow_nan=False)+'\n')
