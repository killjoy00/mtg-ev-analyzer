// Fake Google Play Developer API for release-script tests. The scenario comes
// from PLAY_MOCK (JSON); every request is appended to PLAY_MOCK_LOG.
import {appendFileSync} from 'node:fs';
const scenario=JSON.parse(process.env.PLAY_MOCK||'{}');
globalThis.fetch=async(url,{method='GET'}={})=>{
  appendFileSync(process.env.PLAY_MOCK_LOG,JSON.stringify({method,url:String(url)})+'\n');
  const path=String(url).replace(/^https:\/\/androidpublisher\.googleapis\.com\/(upload\/)?androidpublisher\/v3\/applications\/[^/]+/,'');
  const reply=body=>new Response(body===undefined?'':JSON.stringify(body),{status:200});
  if(method==='POST'&&path==='/edits')return reply({id:'edit-1'});
  if(method==='GET'&&path==='/edits/edit-1/bundles')return reply({bundles:scenario.bundles||[]});
  if(method==='POST'&&path.startsWith('/edits/edit-1/bundles'))return reply(scenario.uploaded);
  if(method==='PUT'&&path==='/edits/edit-1/tracks/internal')return reply({});
  if(method==='POST'&&path==='/edits/edit-1:commit')return reply({});
  if(method==='DELETE')return reply();
  return new Response(JSON.stringify({error:'unexpected '+method+' '+path}),{status:500});
};
