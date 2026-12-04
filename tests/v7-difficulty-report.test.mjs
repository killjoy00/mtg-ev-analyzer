// Issue #1863: per-format difficulty bands for the v7 candidate next to v6's
// (owner decision 2026-12-04). Synthetic puzzles only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {tally} from '../scripts/v7-difficulty-report.mjs';

// Second-to-first ratio sets the band: <0.5 easy, <0.8 medium, else hard.
const ratios={easy:.3,medium:.6,hard:.9};
const puzzle=(set,pick,band,{trophy=0,cards=6,leader=.5}={})=>{
  const p=[leader,leader*ratios[band]];
  while(p.length<cards)p.push(Math.max(0,(1-p.reduce((a,b)=>a+b,0))/(cards-p.length)));
  return {set_id:set,pack_number:1,pick_number:pick,historical_pick_id:`c${trophy}`,
    candidates:p.map((model_probability,i)=>({id:`c${i}`,name:`C${i}`,model_probability}))};
};
const fullFormat=(t,side,set,first=1)=>{
  for(let pick=first;pick<first+8;pick++)for(const band of ['easy','medium','hard'])t.add(side,puzzle(set,pick,band));
};

test('a format with every round and band covered can fill a run',()=>{
  const t=tally();
  fullFormat(t,'v6','ktk');fullFormat(t,'v7','ktk');fullFormat(t,'v7','powered-cube',2);fullFormat(t,'v6','powered-cube',2);
  const r=t.report('eight-pick-v4');
  assert.deepEqual(r.short,[]);
  assert.deepEqual(r.formats.ktk.v7,{stored:24,servable:24,easy:8,medium:8,hard:8,smallest_round_band:1,can_fill_run:true,missing:[]});
  assert.equal(r.formats['powered-cube'].v7.can_fill_run,true);
});

test('missing late Medium or Hard, or no Easy at all, is flagged; serving rules and eligibility apply',()=>{
  const t=tally();
  for(let pick=1;pick<=8;pick++)for(const band of ['medium','hard'])if(!(pick===7&&band==='hard'))t.add('v7',puzzle('ktk',pick,band));
  // ineligible or unservable puzzles do not count
  t.add('v7',puzzle('ktk',1,'easy',{trophy:5}));                      // findability under 12%
  t.add('v7',puzzle('ktk',2,'easy',{cards:3}));                      // under four candidates
  t.add('v7',{...puzzle('ktk',3,'easy'),pack_number:2});             // not pack 1
  const r=t.report('eight-pick-v4');
  assert.deepEqual(r.short,['ktk']);
  assert.equal(r.formats.ktk.v7.stored,18);assert.equal(r.formats.ktk.v7.servable,15);assert.equal(r.formats.ktk.v7.easy,0);
  assert.deepEqual(r.formats.ktk.v7.missing,['round 7 hard','no easy in rounds 1-5']);
  assert.equal(r.formats.ktk.v7.smallest_round_band,0);
  assert.equal(r.formats.ktk.v6.stored,0);assert.equal(r.formats.ktk.v6.can_fill_run,false);
});

test('the CLI reads the parents file and the candidate parts and prints aggregates only',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-difficulty-'));
  const parents=[],parts=[];
  for(let pick=1;pick<=8;pick++)for(const band of ['easy','medium','hard']) {
    parents.push({...puzzle('blb',pick,band),puzzle_id:`secret-parent-${pick}-${band}`});
    parts.push({...puzzle('blb',pick,band),puzzle_id:`secret-v7-${pick}-${band}`});
  }
  fs.writeFileSync(path.join(dir,'parents.jsonl'),parents.map(p=>JSON.stringify(p)).join('\n')+'\n');
  fs.mkdirSync(path.join(dir,'candidate'));
  fs.writeFileSync(path.join(dir,'candidate','blb.v7.jsonl'),parts.map(p=>JSON.stringify(p)).join('\n')+'\n');
  fs.writeFileSync(path.join(dir,'candidate','catalog.json'),'{}');
  const run=spawnSync(process.execPath,['scripts/v7-difficulty-report.mjs',path.join(dir,'parents.jsonl'),path.join(dir,'candidate')],{encoding:'utf8'});
  fs.rmSync(dir,{recursive:true,force:true});
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/secret/);
  const r=JSON.parse(run.stdout);
  assert.equal(r.formats.blb.v6.servable,24);assert.equal(r.formats.blb.v7.servable,24);assert.deepEqual(r.short,[]);
});

test('the rebuild reports the bands from the private files before removing them',()=>{
  const rebuild=fs.readFileSync('.github/workflows/rebuild-v7-draft-run-corpus.yml','utf8');
  const report=rebuild.indexOf('node scripts/v7-difficulty-report.mjs "$RUNNER_TEMP/v7-private/parents.jsonl" "$RUNNER_TEMP/v7-private/candidate" > artifacts/v7-candidate/difficulty-bands.json');
  assert.ok(report>rebuild.indexOf('node scripts/v7-corpus.mjs build'),'after the build');
  assert.ok(report<rebuild.indexOf('- name: Remove private files'),'before the private files are removed');
  assert.ok(report<rebuild.indexOf('path: artifacts/v7-candidate'),'uploaded with the aggregates');
});
