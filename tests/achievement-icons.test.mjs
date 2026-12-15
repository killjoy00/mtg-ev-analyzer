// Keep achievement definitions and badge registrations in lockstep.
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAchievements} from '../worker/account-achievements.mjs';
import {achievementIconIds,achievementMark} from '../achievement-icons.mjs';

const progress = (changes={}) => buildAchievements({
  summary:{},bySet:[],byMode:[],streak:0,dailyHistory:[],environmentTotal:0,...changes,
});

test('every returned achievement has one registered badge including both catalog states',()=>{
  for(const environmentTotal of [0,12]){
    const rows=progress({environmentTotal});
    assert.deepEqual(rows.map(row=>row.id).sort(),[...achievementIconIds].sort());
    assert.equal(rows.find(row=>row.id==='archive_complete').unlocked,false);
  }
});

test('achievement thresholds exclude provisional finishes and preserve ties and capped progress',()=>{
  const rows=progress({summary:{games:110,environments_played:1},environmentTotal:1,
    streak:6,bySet:[{set_id:'hob',games:5,average_score:85}],
    dailyHistory:[{final:false,percentile:1},{percentile:10},{final:true,percentile:10}]});
  const find=id=>rows.find(row=>row.id===id);
  assert.equal(find('archive_complete').unlocked,true);
  assert.equal(find('hundred_games').current,100);
  assert.equal(find('top1').unlocked,false);
  assert.equal(find('top10_repeat').current,2);
  assert.equal(find('set_specialist').unlocked,true);
  assert.equal(find('streak7').unlocked,false);
});

test('achievement badge markup is accessible and deterministic',()=>{
  for(const id of achievementIconIds){
    const markup=achievementMark(id);
    assert.match(markup,new RegExp('data-achievement-mark="'+id+'"'));
    assert.match(markup,/<svg /);
    assert.match(markup,/role="img"/);
    const decorative=achievementMark(id,{decorative:true,compact:true});
    assert.match(decorative,/aria-hidden="true"/);
    assert.match(decorative,/ compact"/);
  }
  assert.equal(achievementMark('not-real'),'');
});
