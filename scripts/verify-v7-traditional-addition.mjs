import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {
  TRADITIONAL_V7_PHASE2_COMPONENT_VERSION as component,
  V7_CONTEXT_MODEL_VERSION as model,
  V7_PARENT_CORPUS_VERSION as parent,
} from '../corpus-components.mjs';
import {interestingDraftRunPuzzle,validateDraftRunPuzzle} from '../draft-run.mjs';
import {meetsServingQuality,FINDABILITY_SERVING_POLICY_VERSION} from '../serving-quality.mjs';

const approvals = JSON.parse(fs.readFileSync(new URL('../research/v7-traditional-addition-pins.json',import.meta.url)));
export const v7AdditionSets=Object.freeze(Object.keys(approvals).sort());
const hex = (length,value) => typeof value==='string' && value.length===length && /^[a-f0-9]+$/.test(value);
const checksum = value => createHash('sha256').update(value).digest('hex');

function readRecords(directory,name,expected) {
  const bytes=fs.readFileSync(path.join(directory,name+'.jsonl.gz'));
  assert.equal(checksum(bytes),expected,'Candidate file checksum differs');
  return gunzipSync(bytes).toString('utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
}

export function readVerifiedAddition(directory,set) {
  const approval=approvals[set];
  assert.ok(approval,'Format is outside the approved additions');
  const first=approval.first_pick,last=approval.last_pick;
  const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json')));
  assert.equal(manifest.schema,'v7-traditional-addition-v1');
  assert.equal(manifest.id,set);
  assert.equal(manifest.component_version,component);
  assert.equal(manifest.parent_corpus_version,parent);
  assert.equal(manifest.model_version,model);
  assert.equal(manifest.model_source_event,'PremierDraft');
  assert.equal(manifest.source_event_type,'TradDraft');
  assert.equal(manifest.research_report_sha256,approval.report_sha256);
  assert.ok(hex(64,manifest.model_input_signature)&&hex(64,manifest.source_archive.sha256));
  assert.deepEqual(manifest.serving_window,{first_pick:first,last_pick:last});

  const ledger=readRecords(directory,'trophies',manifest.ledger_file_sha256);
  const sources=new Map();
  for(const row of ledger) {
    assert.ok(hex(32,row.source_draft_hash)&&!sources.has(row.source_draft_hash),'Invalid trophy identity');
    assert.equal(row.event_type,'TradDraft');
    assert.equal(row.wins,3);
    assert.equal(row.losses,0);
    if(row.status==='included') {
      assert.equal(row.qualified,true);
      assert.equal(row.puzzles,last-first+1);
      assert.ok(hex(64,row.source_fingerprint),'Invalid trajectory fingerprint');
    } else {
      assert.equal(row.status,'excluded');
      assert.equal(row.puzzles,0);
      assert.ok(row.reason,'Missing trophy exclusion reason');
    }
    sources.set(row.source_draft_hash,row);
  }
  assert.equal(sources.size,manifest.source_trophies);

  const puzzles=readRecords(directory,'puzzles',manifest.puzzle_file_sha256);
  assert.equal(puzzles.length,manifest.puzzles);
  const ids=new Set(),priorBySource=new Map();
  const eligible=Object.fromEntries(Array.from({length:last-first+1},(_,i)=>[first+i,0]));
  for(const p of puzzles) {
    assert.ok(p.set_id===set&&validateDraftRunPuzzle(p,component),'Invalid Traditional payload');
    assert.ok(hex(32,p.puzzle_id)&&!ids.has(p.puzzle_id),'Invalid puzzle identity');
    ids.add(p.puzzle_id);
    const row=sources.get(p.source_draft_hash);
    assert.ok(row?.status==='included'&&p.source_fingerprint===row.source_fingerprint,'Puzzle has no matching trophy ledger entry');
    const prior=priorBySource.get(p.source_draft_hash)??p.prior_picks.slice(0,first-1).map(card=>card.id);
    assert.ok(p.pick_number>=first&&p.pick_number<=last&&p.pick_number===prior.length+1,'Unexpected pick number');
    assert.ok(p.prior_picks.every((card,i)=>card.id===prior[i]),'Prior picks changed');
    prior.push(p.historical_pick_id);
    priorBySource.set(p.source_draft_hash,prior);
    assert.ok([...p.candidates,...p.prior_picks].every(card=>card.image_url?.startsWith('https://')),'Missing pinned card image');
    assert.ok(Math.abs(p.candidates.reduce((total,card)=>total+card.model_probability,0)-1)<=1e-4,'Invalid probability sum');
    if(interestingDraftRunPuzzle(p)&&meetsServingQuality(p,FINDABILITY_SERVING_POLICY_VERSION))eligible[p.pick_number]++;
  }
  for(const [id,row] of sources) {
    if(row.status==='included')assert.equal(priorBySource.get(id)?.length,last,'Incomplete trophy trajectory');
  }
  assert.ok(Object.values(eligible).every(n=>n>0),'Missing eligible puzzles for an approved pick');
  assert.deepEqual(eligible,manifest.eligible_by_pick);
  return {manifest,puzzles,sources,summary:{set,puzzles:puzzles.length,source_trophies:sources.size,eligible_by_pick:eligible}};
}

export function verifyAddition(directory,set) {
  return readVerifiedAddition(directory,set).summary;
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [directory,set]=process.argv.slice(2);
  console.log(JSON.stringify(verifyAddition(directory,set)));
}
