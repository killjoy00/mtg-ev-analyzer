#!/usr/bin/env python3
"""Development-only joint cold-start cell audit and paired summary."""
import argparse
import hashlib
import json
import time
from dataclasses import asdict
from pathlib import Path

import numpy as np

FORMATS = ('ktk', 'tmt', 'hob', 'fra', 'msh', 'fdn')
LIMITS = ('05', '10', '25', '100')
ARMS = ('J2-s1-embedding-hl14-norm', 'v6_crossfit')
BASE = '667580530d1853bcc3dcf0b11ab546424b15e014'
DRAWS = 400
SEED = 20261129


def require(test, why):
    if not test:
        raise ValueError(why)


def read(path):
    return json.loads(Path(path).read_text())


def write(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, sort_keys=True, allow_nan=False) + '\n')


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for block in iter(lambda: handle.read(2**20), b''):
            h.update(block)
    return h.hexdigest()


def recipe(config):
    c = read(config)
    require(c['protocol'] == 'v7-joint-v1' and c['status'] in ('recipe-frozen', 'frozen')
            and c['recipe']['name'] == ARMS[0] and c['recipe']['embedding'] is True
            and c['recipe']['half_life_days']==14 and c['recipe']['weight_mode']=='normalised'
            and c['recipe']['embedding_ridges']==[.1,.3,1.,10.,30.,100.], 'wrong selected recipe')
    return c


def table_identity(path, sid, limit):
    m = read(path.with_suffix('.json'))
    f = float(int(limit)/100)
    a = m['training_limit']
    require(m['protocol'] == 'v7-joint-v1' and m['schema'] == 'v7-joint-tables-v5'
            and m['set'] == sid and m['phase'] == 'development'
            and m['validation_opened'] is False and m['release_allowed'] is False
            and m['production_shadow'] is None and m.get('traditional') is None
            and m['tables_sha256'] == sha(path)
            and a['fraction'] == f and 0 < a['training_drafts_kept'] <= a['training_drafts_full']
            and (f != 1 or a['training_drafts_kept'] == a['training_drafts_full']),
            'table identity/limit/phase mismatch')
    require(a['training_drafts_kept'] >= max(1, round(f*a['training_drafts_full'])),
            'chronological limit count mismatch')
    return m


def validate_bank(loss,hits,n,grid,arm):
    # The frozen model shares 1/k credit when k candidates tie at the top.
    # Per-draft sums are legitimately fractional, especially at low counts.
    require(loss.shape==(len(n),len(grid)) and hits.shape==n.shape,
            'invalid bank shape: '+arm)
    require(np.isfinite(loss).all() and (loss>=0).all(), 'invalid loss bank: '+arm)
    require(np.isfinite(hits).all() and (hits>=0).all() and (hits<=n).all(),
            'invalid top1 bank: '+arm)


def verify_grid(e):
    require(e['trials_converged'] is True and set(e['rank_grid'])=={4,8,16}
            and set(e['ridge_grid'])=={.1,.3,1.,10.,30.,100.}
            and e['half_life_days']==14 and e['weight_mode']=='normalised'
            and e['inner_tune_strong']>0, 'missing full inner grid or age-weight audit')
    trials=e['trials']
    require(len(trials)==18 and {(x['rank'],x['ridge']) for x in trials}==
            {(k,r) for k in (4,8,16) for r in (.1,.3,1.,10.,30.,100.)}
            and all(x['converged'] and np.isfinite(x['inner_strong_log_loss']) for x in trials),
            'incomplete or unconverged grid')
    best=min(trials,key=lambda x:(x['inner_strong_log_loss'],x['rank'],-x['ridge']))
    require((e['rank'],e['ridge'])==(best['rank'],best['ridge']), 'not inner-grid argmin')


def fit(tables, config, sid, limit, output):
    # The ordinary develop() does not fit embeddings. The selected recipe's
    # fit_embedding() uses the compact outer training view, inner aux fold 0
    # and staged optimization, then scores only held-out rows. Deliberately
    # pass fixed=None: this is a new-set simulation, not a frozen-format refit.
    import pool_aware_v7_joint_model as j
    m=table_identity(tables,sid,limit)
    c=recipe(config)
    with np.load(tables,allow_pickle=False) as z:
        p,s,d=z['row_phase'],z['row_split'],z['row_draft']
        require(np.isin(p,(0,1)).all() and np.isin(s,(0,1)).all()
                and (p[s==1]==1).all() and not np.intersect1d(d[s==0],d[s==1]).size,
                'not a disjoint development table')
        require(np.isfinite(z['training_end_time']).all()
                and np.isfinite(z['draft_time'][d[s==0]]).all()
                and (z['draft_time'][d[s==0]]<=z['training_end_time']+1e-6).all(),
                'training date cutoff mismatch')
    started=time.monotonic()
    t=j.Tables(tables)
    hold=(~t.train)&t.strong
    require(hold.any() and t.residual[hold].all() and not t.validation.any()
            and not t.production.any(), 'invalid holdout')
    cfg=j.Config(**c['recipe'])
    a=time.monotonic()
    w,design,u,info,extra=j.fit_embedding(t,cfg,shared=None,fixed=None)
    embed_seconds=time.monotonic()-a
    e={k:extra[k] for k in ('rank','ridge','inner_delta_vs_base','inner_tune_strong',
        'trials_converged','module_sha256','rank_grid','ridge_grid','trials',
        'half_life_days','weight_mode')}
    verify_grid(e)
    require(info['converged'] is True, 'unconverged final fit')
    ev=j.evaluate(t,u,hold)
    bank={ARMS[0]:j.per_draft(t,u,hold)}
    del w,design,u,extra
    ux=j.v6_utilities(t,'cand_v6_xf')
    xv=j.evaluate(t,ux,hold)
    bank[ARMS[1]]=j.per_draft(t,ux,hold)
    output.mkdir(parents=True,exist_ok=True)
    np.savez_compressed(output/'draft-losses.npz',
                        **{f'{k}__{part}':v for k,vals in bank.items()
                           for part,v in zip(('ids','loss','n','hits'),vals)})
    runtime={'table_build_seconds':m['runtime_seconds'],'embedding_fit_seconds':embed_seconds,
             'fit_and_score_seconds':time.monotonic()-started}
    result={'protocol':j.PROTOCOL,'phase':'development','validation_opened':False,
            'set':sid,'tables_sha256':m['tables_sha256'],'grid':j.GRID.tolist(),
            'rows':{'train_strong':int((t.train&t.strong).sum()),
                    'train_ordinary':int((t.train&~t.strong).sum()),
                    'holdout_strong':int(hold.sum()),'holdout_ordinary':int(((~t.train)&~t.strong).sum())},
            'arms':{ARMS[0]:{'config':asdict(cfg),'fit':info,'embedding':e,'holdout_strong':ev},
                    ARMS[1]:{'holdout_strong':xv}},'runtime':runtime}
    write(output/'development.json',result)
    print(json.dumps({'arm':ARMS[0],'set':sid,'limit':limit,'rank':e['rank'],'ridge':e['ridge'],
                      'runtime':runtime,'holdout_strong':ev,'crossfit':xv}),flush=True)


def cell(tables, fitted, config, sid, limit, output):
    m = table_identity(tables, sid, limit)
    d = read(fitted/'development.json')
    c = recipe(config)
    require(d['protocol'] == m['protocol'] and d['validation_opened'] is False
            and d['set'] == sid and d['tables_sha256'] == m['tables_sha256'],
            'fit provenance mismatch')
    actual = d['arms'][ARMS[0]]['config']
    require(all(actual[k] == v for k, v in c['recipe'].items())
            and d['arms'][ARMS[0]]['fit']['converged'] is True,
            'wrong or unconverged recipe')
    verify_grid(d['arms'][ARMS[0]]['embedding'])
    require(d['runtime']['embedding_fit_seconds']>0 and d['runtime']['fit_and_score_seconds']>=d['runtime']['embedding_fit_seconds'], 'missing runtime')
    with np.load(tables, allow_pickle=False) as z:
        splits = z['row_split']
        phases = z['row_phase']
        cohorts = z['row_cohort']
        drafts = z['drafts']
        row_draft = z['row_draft']
        pick = z['row_pick']
        chosen = z['row_chosen']
        offsets = z['cand_offsets']
        cards = z['cards']
        cand = z['cand_card']
        require(np.isin(splits,[0,1]).all() and np.isin(phases,[0,1]).all()
                and np.isin(cohorts,[0,1]).all()
                and (phases[splits == 1] == 1).all(), 'not development rows')
        hold = np.flatnonzero(splits == 1)
        require(len(hold) > 0 and not set(row_draft[hold]) & set(row_draft[splits == 0]),
                'overlapping train and holdout')
        # Table-local row/draft/card indexes may change when training is shortened.
        # Hash canonical identities, not indexes, and disclose only the aggregate digest.
        order = sorted(hold, key=lambda i: (str(drafts[row_draft[i]]), int(pick[i])))
        require(len({(int(row_draft[i]), int(pick[i])) for i in hold}) == len(hold),
                'duplicate holdout source/pick')
        h = hashlib.sha256()
        for i in order:
            names = cards[cand[offsets[i]:offsets[i+1]]].tolist()
            require(0 <= chosen[i] < len(names), 'invalid chosen index')
            h.update((json.dumps([str(drafts[row_draft[i]]),int(pick[i]),int(cohorts[i]),
                                  names,int(chosen[i])], separators=(',',':'))+'\n').encode())
        strong = hold[cohorts[hold] == 0]
        ids, n = np.unique(row_draft[strong], return_counts=True)
        canonical = np.argsort(drafts[ids], kind='stable')
        require(len(ids)>1 and len(strong)==d['rows']['holdout_strong']
                and len(hold)-len(strong)==d['rows']['holdout_ordinary'],
                'holdout count mismatch')
        train_strong = len(np.unique(row_draft[(splits==0)&(cohorts==0)]))
        train_all = len(np.unique(row_draft[splits==0]))
        train_ordinary = len(np.unique(row_draft[(splits==0)&(cohorts==1)]))
        require(train_strong>0 and train_all==train_strong+train_ordinary
                and train_strong <= m['folds']['training_strong_drafts']
                and train_all <= m['training_limit']['training_drafts_kept'],
                'training draft count mismatch')
    grid = np.asarray(d['grid'],dtype=float)
    require(np.array_equal(grid,np.round(np.arange(.5,3.0001,.05),2)), 'wrong temperature grid')
    raw = int(np.flatnonzero(grid==1)[0])
    banks = {'n':n[canonical], 'grid':grid}
    with np.load(fitted/'draft-losses.npz',allow_pickle=False) as z:
        for arm in ARMS:
            loss, hits = z[arm+'__loss'], z[arm+'__hits']
            require(np.array_equal(z[arm+'__ids'],ids) and np.array_equal(z[arm+'__n'],n),
                    'unpaired draft identities/counts: '+arm)
            validate_bank(loss,hits,n,grid,arm)
            ev=d['arms'][arm]['holdout_strong']
            require(ev['decisions']==int(n.sum())
                    and np.isclose(loss[:,raw].sum()/n.sum(),ev['log_loss'],rtol=0,atol=1e-10)
                    and np.isclose(hits.sum()/n.sum(),ev['top1'],rtol=0,atol=1e-12),
                    'raw score parity failed')
            banks[arm+'__loss']=loss[canonical]
            banks[arm+'__hits']=hits[canonical]
    output.mkdir(parents=True,exist_ok=True)
    np.savez_compressed(output/'anonymous-draft-bank.npz',**banks)
    meta={'protocol':'v7-joint-cold-start-selected-v1','phase':'development','validation_opened':False,
          'release_allowed':False,'base':BASE,'set':sid,'limit':limit,
          'config_sha256':sha(config),'table_sha256':m['tables_sha256'],
          'table_code_sha256':m['code_sha256'],'evidence_class':m['provenance']['evidence_class'],
          'holdout_sha256':h.hexdigest(),'strong_holdout_drafts':len(n),'strong_holdout_picks':int(n.sum()),
          'ordinary_holdout_picks':int(len(hold)-n.sum()),
          'training_limit':m['training_limit'],'training_strong_drafts':m['folds']['training_strong_drafts'],
          'training_table_strong_drafts':train_strong,'training_table_ordinary_drafts':train_ordinary,
          'training_aux_drafts':m['auxiliary_pair_counts']['training_drafts'],
          'train_rows':{k:v for k,v in d['rows'].items() if k.startswith('train_')},
          'game_audit':m['game_audit'],'outcome_strength':m['outcome_strength'],
          'fit':d['arms'][ARMS[0]]['fit'],'embedding':d['arms'][ARMS[0]]['embedding'],
          'runtime':d['runtime'],'bank_sha256':sha(output/'anonymous-draft-bank.npz')}
    write(output/'cell.json',meta)
    print('Verified development cell',sid,limit,'strong picks',int(n.sum()),flush=True)


def load_cells(folder, config):
    cells = {}
    for path in sorted(Path(folder).rglob('cell.json')):
        m = read(path)
        key = (m['set'],m['limit'])
        require(key not in cells and key[0] in FORMATS and key[1] in LIMITS
                and m['base']==BASE and m['protocol']=='v7-joint-cold-start-selected-v1'
                and m['phase']=='development' and m['validation_opened'] is False
                and m['release_allowed'] is False and m['config_sha256']==sha(config)
                and m['fit']['converged'] is True
                and m['bank_sha256']==sha(path.parent/'anonymous-draft-bank.npz'),
                'bad or duplicate cell')
        verify_grid(m['embedding'])
        require(m['runtime']['embedding_fit_seconds']>0,'missing fit runtime')
        with np.load(path.parent/'anonymous-draft-bank.npz',allow_pickle=False) as z:
            bank={k:z[k] for k in z.files}
        require(len(bank['n'])==m['strong_holdout_drafts']
                and bank['n'].sum()==m['strong_holdout_picks'], 'anonymous bank counts')
        cells[key]=(m,bank)
    require(set(cells)=={(s,l) for s in FORMATS for l in LIMITS},
            'incomplete 24-cell coverage: '+str(sorted({(s,l) for s in FORMATS for l in LIMITS}-set(cells))))
    for s in FORMATS:
        prev = None
        for l in LIMITS:
            m,b=cells[s,l]; m0,b0=cells[s,'100']
            require(m['holdout_sha256']==m0['holdout_sha256']
                    and np.array_equal(b['n'],b0['n']) and np.array_equal(b['grid'],b0['grid'])
                    and m['training_limit']['training_drafts_full']==m0['training_limit']['training_drafts_full']
                    and m['table_code_sha256']==m0['table_code_sha256']
                    and m['evidence_class']==m0['evidence_class'],
                    'holdout or source parity mismatch '+s)
            count=m['training_limit']['training_drafts_kept']
            require(prev is None or count>=prev,'nonmonotonic training counts')
            prev=count
    return cells


def metrics(bank, indices, rng):
    n=bank['n']; size=int(n.sum())
    data=np.column_stack([bank[ARMS[0]+'__loss'][:,indices[0]],bank[ARMS[1]+'__loss'][:,indices[1]],
                          bank[ARMS[0]+'__hits'],bank[ARMS[1]+'__hits'],n])
    v=data.sum(axis=0)
    draws=np.empty((DRAWS,5))
    for i in range(DRAWS):
        draws[i]=data[rng.integers(0,len(n),size=len(n))].sum(axis=0)
    return v,draws


def summarize(v, draws):
    x=v[:4]/v[4]; b=draws[:,:4]/draws[:,4,None]
    ci=lambda z: np.quantile(z,[.025,.975]).tolist()
    return {'J':{'loss':float(x[0]),'loss_ci95':ci(b[:,0]),'top1':float(x[2]),'top1_ci95':ci(b[:,2])},
            'v6_crossfit':{'loss':float(x[1]),'loss_ci95':ci(b[:,1]),'top1':float(x[3]),'top1_ci95':ci(b[:,3])},
            'delta_loss':float(x[0]-x[1]),'delta_loss_ci95':ci(b[:,0]-b[:,1]),
            'delta_top1':float(x[2]-x[3]),'delta_top1_ci95':ci(b[:,2]-b[:,3]),'strong_picks':int(v[4])}


def aggregate(folder, config, output):
    c=recipe(config); cells=load_cells(folder,config)
    results={}; criteria={}
    for l in LIMITS:
        grid=cells[FORMATS[0],l][1]['grid']
        banks={s:cells[s,l][1] for s in FORMATS}
        require(all(np.array_equal(b['grid'],grid) for b in banks.values()),'unequal grids')
        ix=[int(np.argmin(sum(b[a+'__loss'].sum(axis=0) for b in banks.values()))) for a in ARMS]
        pooled_v=np.zeros(5); pooled_draws=np.zeros((DRAWS,5))
        by={}
        for j,s in enumerate(FORMATS):
            m,b=cells[s,l]
            rng=lambda:np.random.default_rng(SEED+j)
            v,draws=metrics(b,ix,rng())
            pooled_v+=v;pooled_draws+=draws
            local=[int(np.argmin(b[a+'__loss'].sum(axis=0))) for a in ARMS]
            scope='strict' if m['evidence_class']=='strict_game_time' else 'legacy'
            fixed=[int(np.flatnonzero(grid==c['temperature_exponents'][a][scope])[0]) for a in ('J','v6')]
            by[s]={'primary':summarize(v,draws),
                   'local_temperature':{'a':dict(zip(ARMS,grid[local].tolist())),
                                        **summarize(*metrics(b,local,rng()))},
                   'fixed_temperature':{'a':dict(zip(ARMS,grid[fixed].tolist())),
                                         **summarize(*metrics(b,fixed,rng()))},
                   'training':m}
        results[l]={'a':dict(zip(ARMS,grid[ix].tolist())),'pooled':summarize(pooled_v,pooled_draws),'formats':by}
        primary=[x['primary'] for x in by.values()]
        criteria[l]={'all_loss_point':all(x['delta_loss']<0 for x in primary),
                     'all_loss_ci_upper_negative':all(x['delta_loss_ci95'][1]<0 for x in primary),
                     'all_both_point':all(x['delta_loss']<0 and x['delta_top1']>=0 for x in primary),
                     'all_fixed_loss_point':all(x['fixed_temperature']['delta_loss']<0 for x in by.values())}
    first={k:next((l for l in LIMITS if criteria[l][k]),None) for k in criteria[LIMITS[0]]}
    sustained={k:next((l for i,l in enumerate(LIMITS) if all(criteria[t][k] for t in LIMITS[i:])),None)
               for k in first}
    report={'protocol':'v7-joint-cold-start-selected-v1','base':BASE,'phase':'development','validation_opened':False,
            'release_allowed':False,'config_sha256':sha(config),'bootstrap_draws':DRAWS,'seed':SEED,
            'reference':'v6_crossfit','formats':list(FORMATS),'limits':list(LIMITS),
            'first':first,'sustained_first':sustained,'criteria':criteria,'results':results}
    write(output/'report.json',report)
    lines=['# Cold-start study: all 24 development cells',
           'Primary: separately pooled grid temperatures per arm/limit; paired whole-draft 95% intervals.',
           '| Limit | Set | Kept / full training drafts | Strong training drafts | J loss | Crossfit loss | Loss delta [95% CI] | J top1 | Crossfit top1 | Top1 delta pp [95% CI] |',
           '|---|---|---:|---:|---:|---:|---|---:|---:|---|']
    def line(l,s,r,kept='',strong=''):
        j,q=r['J'],r['v6_crossfit']; a,b=r['delta_loss_ci95'];u,w=r['delta_top1_ci95']
        return f"| {int(l)}% | {s} | {kept} | {strong} | {j['loss']:.5f} | {q['loss']:.5f} | {r['delta_loss']:+.5f} [{a:+.5f}, {b:+.5f}] | {100*j['top1']:.2f}% | {100*q['top1']:.2f}% | {100*r['delta_top1']:+.2f} [{100*u:+.2f}, {100*w:+.2f}] |"
    for l,x in results.items():
        for s,y in x['formats'].items():
            m=y['training']; t=m['training_limit']
            lines.append(line(l,s,y['primary'],f"{t['training_drafts_kept']}/{t['training_drafts_full']}",m['training_strong_drafts']))
        lines.append(line(l,'POOLED',x['pooled']))
    lines+=['','First tested limit: '+json.dumps(first),'Sustained at all larger tested limits: '+json.dumps(sustained),
            'Temperatures: '+json.dumps({l:x['a'] for l,x in results.items()}),
            'Retrospective cohorts/holdout; no 0% cell. Counts are not universal launch-day thresholds.',
            'Fixed-temperature and local-temperature sensitivity and absolute CIs are in report.json.']
    lines+=['','| Limit | Set | Rank | Ridge | Table build s | Embedding fit s | Fit+score s |',
            '|---|---|---:|---:|---:|---:|---:|']
    for l,x in results.items():
        for s,y in x['formats'].items():
            m=y['training']; e=m['embedding']; q=m['runtime']
            lines.append(f"| {int(l)}% | {s} | {e['rank']} | {e['ridge']} | {q['table_build_seconds']} | {q['embedding_fit_seconds']:.1f} | {q['fit_and_score_seconds']:.1f} |")
    (output/'report.md').write_text('\n'.join(lines)+'\n')
    print('\n'.join(lines))


def self_test():
    n=np.array([2,3,4]); grid=np.array([1.,1.1])
    bank={'n':n,'grid':grid,'J2-s1-embedding-hl14-norm__loss':np.column_stack([n*.9,n*.8]),
          'v6_crossfit__loss':np.column_stack([n,n*1.1]),
          'J2-s1-embedding-hl14-norm__hits':n,'v6_crossfit__hits':np.zeros(3)}
    r=summarize(*metrics(bank,[1,0],np.random.default_rng(SEED)))
    require(np.isclose(r['delta_loss'],-.2) and np.allclose(r['delta_loss_ci95'],[-.2,-.2])
            and r['delta_top1']==1 and r['delta_top1_ci95']==[1,1], 'bootstrap fixture')
    # Accept legitimate fractional ties but still reject invalid counts.
    tied=np.array([.5,1./3,2.5])
    validate_bank(bank['J2-s1-embedding-hl14-norm__loss'],tied,n,grid,'fractional tie fixture')
    for bad in (np.array([-.1,1.,2.]),np.array([3.,1.,2.]),np.array([np.nan,1.,2.])):
        try:
            validate_bank(bank['J2-s1-embedding-hl14-norm__loss'],bad,n,grid,'negative fixture')
        except ValueError:
            pass
        else:
            raise AssertionError('invalid top1 bank accepted')
    print('Cold-start paired bootstrap and fractional top1 tie fixtures passed.')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    sub=p.add_subparsers(dest='cmd',required=True)
    sub.add_parser('self-test')
    s=sub.add_parser('fit')
    for k in ('tables','config','output'):
        s.add_argument('--'+k,type=Path,required=True)
    s.add_argument('--set',choices=FORMATS,required=True)
    s.add_argument('--limit',choices=LIMITS,required=True)
    s=sub.add_parser('cell')
    for k in ('tables','fitted','config','output'):
        s.add_argument('--'+k,type=Path,required=True)
    s.add_argument('--set',choices=FORMATS,required=True)
    s.add_argument('--limit',choices=LIMITS,required=True)
    s=sub.add_parser('aggregate')
    for k in ('input','config','output'):
        s.add_argument('--'+k,type=Path,required=True)
    a=p.parse_args()
    if a.cmd=='self-test':self_test()
    elif a.cmd=='fit':fit(a.tables,a.config,a.set,a.limit,a.output)
    elif a.cmd=='cell':cell(a.tables,a.fitted,a.config,a.set,a.limit,a.output)
    else:aggregate(a.input,a.config,a.output)


if __name__=='__main__':main()
