import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateBoard,sameStandings} from '../scripts/verify-production-leaderboards.mjs';

const today='2040-01-10',row={player_id:'synthetic-player',rank:1,days:1,score:86,average_score:86};
const day={environment:'mixed',period:'daily',today,start:today,best_of:null,rows:[row]};
test('live parity verifier preserves exact current Daily standings',()=>{
  validateBoard(day,'mixed','daily',today,null);
  assert.equal(sameStandings(day.rows,[{...row}],'daily'),true);
  assert.equal(sameStandings(day.rows,[{...row,score:85}],'daily'),false);
  assert.equal(sameStandings(day.rows,[{...row,rank:2}],'daily'),false);
  assert.equal(sameStandings(day.rows,[],'daily'),false);
  assert.throws(()=>validateBoard({...day,rows:[{...row,days:2}]},'mixed','daily',today,null));
  assert.throws(()=>validateBoard({...day,rows:[row,row]},'mixed','daily',today,null));
});
test('weekly and season boards validate period metadata and rating precision',()=>{
  const week={...day,period:'week',start:'2040-01-09',best_of:3,rows:[{...row,score:28.7}]};
  validateBoard(week,'mixed','week',today,null);
  assert.throws(()=>validateBoard({...week,best_of:null},'mixed','week',today,null));
  const season={id:'synthetic-season',start_date:'2040-01-01'};
  const seasonal={...day,period:'season',start:season.start_date,season,rows:[{...row,score:70.1,rating:70.123}]};
  validateBoard(seasonal,'mixed','season',today,season);
  assert.equal(sameStandings(seasonal.rows,seasonal.rows,'season'),true);
  assert.equal(sameStandings(seasonal.rows,[{...seasonal.rows[0],rating:70.124}],'season'),false);
  assert.throws(()=>validateBoard({...seasonal,season:{...season,id:'another-season'}},'mixed','season',today,season));
});
