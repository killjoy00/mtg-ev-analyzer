import test from 'node:test';
import assert from 'node:assert/strict';
import {mapBTau,mapBAward} from '../map-b.mjs';
import {dailyGradeGatePasses,dailyGradeGateSql,dailyGradeRuleTag} from '../daily-grade-gates.mjs';

function pack(set_id,grades,trophyIndex=0) {
  const raw=grades.map((g,i)=>i===trophyIndex?1:(g/95)**mapBTau(set_id));
  const total=raw.reduce((a,b)=>a+b,0);
  return {set_id,historical_pick_id:'c'+trophyIndex,candidates:raw.map((p,i)=>({id:'c'+i,model_probability:p/total}))};
}
for(const set of ['fra','powered-cube']) {
  test(set+' grade gates include both endpoints and count distinct cards',()=>{
    for(const [grades,normal,hard] of [
      [[100,30,1,0],true,false],
      [[100,80,1,0],true,false],
      [[100,29,1,0],false,false],
      [[100,81,1,0],false,false],
      [[100,20,70,0],true,true],
      [[100,19,70,0],true,false],
      [[100,20,71,0],true,false],
      [[100,20,20,0],false,true],
      [[100,95,95,0],false,false],
      [[100,56,49,32,32,15,6,6],true,true],
      [[100,44,9,2,1,1,0],true,false],
    ]) {
      const p=pack(set,grades);
      const leader=Math.max(...p.candidates.map(c=>c.model_probability));
      assert.deepEqual(p.candidates.map((c,i)=>i===0?100:mapBAward(c.model_probability,leader,set)),grades);
      assert.equal(dailyGradeGatePasses(p,'medium-normal'),normal,grades.join());
      assert.equal(dailyGradeGatePasses(p,'hard'),hard,grades.join());
      assert.equal(dailyGradeGatePasses(p,'easy'),true);
      assert.equal(dailyGradeGatePasses(p,'medium-split'),true);
    }
    const duplicated=pack(set,[100,40,10,0]);
    duplicated.candidates.push({...duplicated.candidates[1]});
    assert.equal(dailyGradeGatePasses(duplicated,'hard'),false);
    const nonleaderTrophy={set_id:set,historical_pick_id:'t',candidates:[
      {id:'a',model_probability:.6},{id:'t',model_probability:.2},{id:'b',model_probability:.1},{id:'c',model_probability:.1}]};
    assert.equal(dailyGradeGatePasses(nonleaderTrophy,'hard'),true);
  });
}
test('SQL gate and schedule provenance',()=>{
  assert.match(dailyGradeGateSql(),/BETWEEN 20 AND 70\)\s*>=2/);
  assert.match(dailyGradeGateSql(),/BETWEEN 30 AND 80\)\s*>=1/);
  assert.equal(dailyGradeRuleTag(null),'grade-gates-v1');
  assert.equal(dailyGradeRuleTag('mixed-stakes-v4'),'mixed-stakes-v4+grade-gates-v1');
});
