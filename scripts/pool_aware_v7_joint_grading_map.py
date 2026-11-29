#!/usr/bin/env python3
"""Development-only joint grading audit; see research/V7-JOINT-GRADING-MAP.md."""
import argparse
import io
import json
from pathlib import Path
import subprocess
import zipfile
import numpy as np

BANDS = ('0-19', '20-39', '40-59', '60-79', '80-89', '90-95')
CUT = [20, 40, 60, 80, 90]
ALL = set('blb bro dft dmu dsk ecl eoe fdn fin fra hbg hob ktk lci ltr mh3 mkm mom msh neo one otj pio powered-cube sir snc sos tdm tla tmt woe'.split())
EXCLUDE = {'hbg', 'pio', 'sir'}
REPO = 'killjoy00/mtg-ev-analyzer'
PREFIX = 'pool-aware-v7-joint-develop-'


def grade(r):
    return np.floor(95 * np.clip(r, 0, 1) + .5).astype(np.int16)


def prob(r):
    return r / (1 + r)


def extract(z, key):
    offsets = z['cand_offsets']; sizes = np.diff(offsets); n = len(sizes)
    p = z[key]; card = z['card']; cohort = z['cohort']; pick = z['pick']; chosen = z['chosen']
    if (len(offsets) != n + 1 or offsets[0] != 0 or offsets[-1] != len(p) or
        len(card) != len(p) or np.any(sizes < 2) or len(chosen) != n or
        np.any(chosen < 0) or np.any(chosen >= sizes) or len(cohort) != n or
        len(pick) != n or len(z['draft']) != n or len(np.unique(z['rows'])) != n or
        not np.isin(cohort, [0, 1]).all() or not np.isfinite(p).all() or
        np.any(p < 0) or not np.allclose(np.add.reduceat(p, offsets[:-1]), 1, atol=1e-7)):
        raise ValueError('invalid probability export')
    row = np.repeat(np.arange(n), sizes); ix = np.arange(len(p)); c = offsets[:-1] + chosen
    order = np.lexsort((card, -p, row)); lead = order[offsets[:-1]]; second = order[offsets[:-1] + 1]
    r = np.clip(p / p[lead[row]], 0, 1); strong = cohort == 0
    mask = strong[row] & (ix != lead[row]) & (p > 0) & ((c[row] == lead[row]) | (ix == c[row]))
    _, ids = np.unique(z['draft'][strong], return_inverse=True)
    row_ids = np.full(n, -1, dtype=np.int64); row_ids[strong] = ids
    return {'actual': r[c[strong]], 'runner': r[second[strong]], 'r': r[mask],
            'y': (ix[mask] == c[row[mask]]).astype(np.int8), 'draft': row_ids[row[mask]],
            'pick': pick[row[mask]], 'ndraft': len(np.unique(ids)), 'n': int(strong.sum()),
            'top1': int((c[strong] == lead[strong]).sum()),
            'loss': float(-np.log(np.maximum(p[c[strong]], 1e-300)).sum())}


def open_inputs(root, arm):
    formats = {}; pooled = None
    def add(read, names):
        nonlocal pooled
        if 'pooled.json' in names:
            if pooled is not None: raise ValueError('duplicate pooled report')
            pooled = json.loads(read('pooled.json')); return
        if 'development.json' not in names: return
        d = json.loads(read('development.json')); s = d['set']
        if d.get('protocol') != 'v7-joint-v1' or d.get('validation_opened') is not False or s not in ALL:
            raise ValueError('not a recognized development artifact')
        if s in EXCLUDE: return
        if s in formats: raise ValueError('duplicate format ' + s)
        with np.load(io.BytesIO(read(f'holdout-probabilities-{arm}.npz')), allow_pickle=False) as z:
            if np.any(z['pick'] < 1) or np.any(z['pick'] > (11 if s == 'powered-cube' else 10)):
                raise ValueError('unexpected pick slice')
            data = {a: extract(z, k) for a, k in [('v6', 'v6_probability'), (arm, 'probability')]}
        with np.load(io.BytesIO(read('draft-losses.npz')), allow_pickle=False) as z:
            losses = {a: z[a+'__loss'].sum(axis=0) for a in data}
            for a, x in data.items():
                expected = d['arms'][a]['holdout_strong']
                if (x['n'] != expected['decisions'] or x['n'] != int(z[a+'__n'].sum()) or
                    x['n'] != d['rows']['holdout_strong'] or
                    not np.isclose(x['loss']/x['n'], expected['log_loss'], atol=1e-8)):
                    raise ValueError('export / official metric mismatch ' + s + ' ' + a)
                # Top-1 may differ only on exact ties due to lexical audit tie rule.
                x['official_top1'] = int(z[a+'__hits'].sum())
        formats[s] = (d, data, losses)
    for path in sorted(root.rglob('*.zip')):
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            for name in names:
                if Path(name).name in ('pooled.json', 'development.json'):
                    prefix = name[:-len(Path(name).name)]
                    add(lambda k: z.read(prefix+k), {n[len(prefix):] for n in names if n.startswith(prefix)})
    for name in ('pooled.json', 'development.json'):
        for path in sorted(root.rglob(name)):
            add(lambda k: (path.parent/k).read_bytes(), {p.name for p in path.parent.iterdir()})
    return formats, pooled


def pool(formats, sets, arm):
    xs = [formats[s][1][arm] for s in sets]
    data = {k: np.concatenate([x[k] for x in xs]) for k in ('actual','runner','r','y','pick')}
    data['draft'] = np.concatenate([x['draft']+sum(z['ndraft'] for z in xs[:i]) for i,x in enumerate(xs)])
    data['n'] = sum(x['n'] for x in xs); data['ndraft'] = sum(x['ndraft'] for x in xs)
    data['top1_tie_rule_delta'] = sum(x['top1']-x['official_top1'] for x in xs)
    return data


def cell(p, y, ids):
    n = len(y)
    if not n: return {'n': 0, 'expected_sum': 0., 'observed_sum': 0, 'oe': None, 'gap': None, 'gap_ci95': None}
    e = float(p.sum()); o = int(y.sum()); gap = (o-e)/n
    counts = np.bincount(ids); residual = np.bincount(ids, weights=y-p, minlength=len(counts))
    g = int(np.count_nonzero(counts)); se = np.sqrt(np.sum((residual-gap*counts)**2)*g/(g-1))/n if g>1 else None
    return {'n': n, 'drafts': g, 'expected_sum': e, 'observed_sum': o, 'expected': e/n, 'observed': o/n,
            'oe': o/e if e else None, 'gap': gap, 'gap_ci95': [gap-1.96*se,gap+1.96*se] if se is not None else None}


def bands(x, g, expected, mask=None):
    b = np.digitize(g, CUT); mask = np.ones(len(b), dtype=bool) if mask is None else mask
    return {name: cell(expected[m], x['y'][m], x['draft'][m]) for i,name in enumerate(BANDS) for m in [mask & (b==i)]}


def audit(x, a):
    r = x['r']; p = prob(r**a); g = grade(r**a)
    return {'all': bands(x,g,p), 'p1-8': bands(x,g,p,x['pick']<=8),
            'by_pick': {str(k): bands(x,g,p,x['pick']==k) for k in np.unique(x['pick'])},
            'fixed_raw_bands': bands(x,grade(r),p)}


def fit_b(r, target):
    c = np.sort(np.log(r[(r>0)&(r<1)])/np.log(24.5/95))
    if not len(c): return 1.
    u = np.unique(c); tau = np.r_[u[0]/2, (u[:-1]+u[1:])/2, u[-1]*2, 1.]
    count = len(c)-np.searchsorted(c,tau,side='right')+np.count_nonzero(r==0)
    # Evaluate tau=1 via actual rounded grade; interval representatives avoid crossing ties.
    count[-1] = np.count_nonzero(grade(r)<25)
    i = np.lexsort((tau,abs(tau-1),abs(count-target)))[0]
    return float(tau[i])


def fit_c(x):
    r,y = x['r'],x['y']; best = None
    for tau in np.arange(10,321)/40:
        mapped = r**(1/tau); b = np.digitize(grade(mapped), CUT)
        e = np.bincount(b,weights=prob(mapped),minlength=6)[1:4]
        o = np.bincount(b,weights=y,minlength=6)[1:4]
        if np.any(e<20): continue
        key = (float(np.sum((o/e-1)**2)),abs(tau-1),float(tau))
        if best is None or key<best: best=key
    return None if best is None else {'tau': best[2], 'objective': best[0]}


def metrics(x,tau,a):
    r=x['r']; m=r**(1/tau); g=grade(m); actual=grade(x['actual']**(1/tau))
    return {'tau':tau, 'below25':float(np.mean(actual<25)), 'below40':float(np.mean(actual<40)),
            'mean_grade':float(actual.mean()), 'runner_ge80':float(np.mean(grade(x['runner']**(1/tau))>=80)),
            'current_floor_fail':float(np.mean(grade(x['actual'])<20)), 'mapped_floor_fail':float(np.mean(actual<20)),
            'grade_implied_oe':bands(x,g,prob(m)), 'raw_model_oe':bands(x,g,prob(r)),
            'tempered_model_oe':bands(x,g,prob(r**a))}


def difficulty(r):
    return np.digitize(np.floor(100*r+.5).astype(int),[50,80])


def ratios(v,j):
    vband,jband=difficulty(v),difficulty(j)
    def one(r,b):
        return {'quantiles':dict(zip(['p10','p25','p50','p75','p90'],map(float,np.quantile(r,[.1,.25,.5,.75,.9])))),
                'mean':float(r.mean()), 'band_shares':dict(zip(['easy','medium','hard'],(np.bincount(b,minlength=3)/len(b)).tolist()))}
    return {'v6':one(v,vband),'joint':one(j,jband),'paired_mean_delta':float((j-v).mean()),
            'transition_counts_v6_rows_joint_columns':np.bincount(3*vband+jband,minlength=9).reshape(3,3).tolist()}


def analyze(formats, official, arm, partial, run_id):
    if not formats: raise ValueError('no eligible development formats')
    sc={'strict': sorted(s for s in formats if s!='powered-cube' and formats[s][0]['evidence_class']=='strict_game_time'),
        'legacy': sorted(s for s in formats if s!='powered-cube' and formats[s][0]['evidence_class']!='strict_game_time'),
        'powered-cube': ['powered-cube'] if 'powered-cube' in formats else []}
    if not partial:
        if official is None or official.get('phase')!='development' or official.get('validation_opened') is not False or official.get('protocol')!='v7-joint-v1':
            raise ValueError('official development pooled.json required')
        if set(official['formats'])!=ALL or set(formats)!=ALL-EXCLUDE or any(sc[s]!=sorted(official['scopes'][s]) for s in sc):
            raise ValueError('incomplete format coverage; use --partial only for explicitly provisional subset')
    report={'run_id':run_id,'arm':arm,'phase':'development','validation_opened':False,'release_allowed':False,
            'partial':partial,'status':'PRELIMINARY — tables v2 chronology leaks' if run_id==46265920917 else 'development only — verify corrected v3 provenance before owner decision',
            'missing_formats':sorted((ALL-EXCLUDE)-set(formats)), 'scopes':{}}
    for scope,sets in sc.items():
        if not sets: continue
        xs={a:pool(formats,sets,a) for a in ('v6',arm)}; v,j=xs['v6'],xs[arm]
        if v['n']!=j['n']: raise ValueError('unpaired rows')
        ts={}
        for a,x in xs.items():
            grids={tuple(formats[s][0]['grid']) for s in sets}
            if len(grids)!=1: raise ValueError('inconsistent grids')
            grid=next(iter(grids)); loss=sum(formats[s][2][a] for s in sets)
            ts[a]=float(grid[int(np.argmin(loss))])
            if not partial:
                m=official['arms'][a][scope]
                if m['decisions']!=x['n'] or not np.isclose(ts[a],m['temperature_exponent']): raise ValueError('pooled temperature/count mismatch')
        baseline=metrics(v,1.,ts['v6']); target=int(np.count_nonzero(grade(v['actual'])<25)); b=fit_b(j['actual'],target); c=fit_c(j)
        maps={'a_linear':metrics(j,1.,ts[arm]),'b_tail_match':metrics(j,b,ts[arm]),'c_band_match':metrics(j,c['tau'],ts[arm]) if c else None}
        maps['b_tail_match']['target_below25']=baseline['below25']; maps['b_tail_match']['tail_delta']=maps['b_tail_match']['below25']-baseline['below25']
        if c: maps['c_band_match']['objective']=c['objective']
        report['scopes'][scope]={'formats':sets,'n':j['n'],'drafts':j['ndraft'],'temperature_exponents':ts,
            'temperature_source':'partial subset grid' if partial else 'official pooled.json verified',
            'v6_production':baseline,'maps':maps,'difficulty':ratios(v['runner'],j['runner']),
            'audit':{a:{'raw':audit(x,1.),'tempered':audit(x,ts[a]),'top1_tie_rule_delta':x['top1_tie_rule_delta']} for a,x in xs.items()}}
    return report


def self_test():
    z={'cand_offsets':np.array([0,3,6,9]),'probability':np.array([.6,.3,.1,.5,.4,.1,.55,.25,.2]),
       'card':np.array(list('abc')*3),'cohort':np.zeros(3,int),'pick':np.array([1,2,3]),'chosen':np.array([0,1,2]),
       'rows':np.arange(3),'draft':np.array(['a','a','b'])}
    x=extract(z,'probability')
    assert x['y'].tolist()==[0,0,1,1] and grade(x['r']).tolist()==[48,16,76,35]
    assert np.isclose(prob(x['r'])[0],1/3) and grade(np.array([19.5/95,24.5/95])).tolist()==[20,25]
    assert difficulty(np.array([.4949,.495,.7949,.795])).tolist()==[0,1,1,2]
    assert abs(np.mean(grade(x['actual']**(1/fit_b(x['actual'],1)))<25)-1/3)<1e-10
    print('Prior pair fixture, grade rounding, serving and difficulty boundaries, tail match passed.')


def main():
    p=argparse.ArgumentParser(description=__doc__); p.add_argument('--run-id',type=int); p.add_argument('--arm',default='J1'); p.add_argument('--input',type=Path,default=Path('artifacts/joint-grading')); p.add_argument('--output',type=Path); p.add_argument('--partial',action='store_true'); p.add_argument('--download',action='store_true'); p.add_argument('--self-test',action='store_true')
    a=p.parse_args()
    if a.self_test: self_test(); return
    if not a.run_id or not a.output: p.error('--run-id and --output required')
    if a.download:
        a.input.mkdir(parents=True,exist_ok=True)
        if any(a.input.iterdir()): p.error('download requires empty input directory')
        subprocess.run(['gh','run','download',str(a.run_id),'-R',REPO,'--pattern',PREFIX+'*','--dir',str(a.input)],check=True)
    f,o=open_inputs(a.input,a.arm); report=analyze(f,o,a.arm,a.partial,a.run_id)
    a.output.parent.mkdir(parents=True,exist_ok=True); a.output.write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
    print(json.dumps({s:{'n':x['n'],'formats':x['formats'],'temperatures':x['temperature_exponents'],'maps':{k:{m:y[m] for m in ('tau','below25','below40','mean_grade','runner_ge80','current_floor_fail','mapped_floor_fail')} if y else None for k,y in {'v6':x['v6_production'],**x['maps']}.items()}} for s,x in report['scopes'].items()},indent=2))

if __name__=='__main__': main()
