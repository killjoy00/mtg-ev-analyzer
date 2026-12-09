import assert from 'node:assert/strict';
import test from 'node:test';
import {classifyContent,credibleEasy,dominantPick,parseRecord} from './replay.mjs';

const bounds={easyMin:.67,easyMax:.90,normalMax:.64};
const policy={bounds,dominance:{}};
const pick=(x={})=>({round:4,raw:.70,off:false,margin:0,credible:2,t:.68,s:.82,slot:'e',...x});

test('Easy and Medium have the same boundary at every pick depth',()=>{
  assert.equal(classifyContent(pick({round:6,slot:'n'}),policy),'easy');
  assert.equal(classifyContent(pick({t:.64,s:.79,slot:'n'}),policy),'medium-normal');
  assert.equal(classifyContent(pick({t:.65,s:.80,slot:'n'}),policy),null);
  assert.equal(classifyContent(pick({t:.91,s:.92}),policy),null);
});

test('A dominant pick cannot reach either slot or its fallback group',()=>{
  const obviouslyEasy=pick({t:.98,s:.98,raw:.9999,margin:5.5,credible:1});
  const mislabeledMedium=pick({t:.75,s:.77,raw:.98,margin:-1,slot:'n',credible:1});
  for(const row of [obviouslyEasy,mislabeledMedium]){
    assert.equal(dominantPick(row),true);
    assert.equal(classifyContent(row,policy),null);
  }
});

test('Corroborating evidence changes which high-support picks are screened',()=>{
  const row=pick({raw:.94,margin:2.5,credible:1});
  assert.equal(dominantPick(row),true);
  assert.equal(dominantPick({...row,margin:null}),false);
  assert.equal(dominantPick({...row,off:true}),false);
  assert.equal(classifyContent(pick({raw:.96,margin:.5,credible:1}),policy),'easy');
  assert.equal(classifyContent(pick({raw:.96,margin:.5,credible:1}),{rawCap:.95}),null);
});

test('Hard and Split retain their independent evidence unless screened',()=>{
  for(const [slot,band] of [['h','hard'],['s','medium-split']]){
    assert.equal(classifyContent(pick({slot,t:.44,s:.80,raw:.42}),policy),band);
    assert.equal(classifyContent(pick({slot,t:.44,s:.80,raw:.99}),policy),null);
  }
});

test('Easy can prefer a close call while requiring evidence for the trophy card',()=>{
  const close=pick({pick:4,margin:-.5,clear:false});
  assert.equal(credibleEasy(close),true);
  assert.equal(credibleEasy({...close,credible:1}),false);
  assert.equal(credibleEasy({...close,off:true}),false);
  assert.equal(credibleEasy({...close,margin:null}),false);
  assert.equal(credibleEasy({...close,pick:2,off:true}),true);
  assert.equal(classifyContent(pick({pick:2,t:.665,s:.86,raw:.62}),{
    bounds:{easyMin:.65,easyMax:.90,normalMax:.649},rawCap:.975,
  }),'easy');
});

test('Binary export decodes negative margins and missing context',()=>{
  const encoded=[.69,.81,.57].map(x=>{const b=Buffer.alloc(8);b.writeDoubleBE(x);return b.toString('hex');});
  const row=parseRecord('0123456789ab--------4n'+encoded.join('')+'ff85uu0','powered-cube',3);
  assert.deepEqual([row.round,row.pick,row.t,row.s,row.raw,row.margin,row.card,row.off,row.credible],
    [4,5,.69,.81,.57,-1.23,null,null,null]);
});
