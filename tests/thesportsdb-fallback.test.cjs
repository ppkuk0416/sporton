'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../sports-core.js'),S=require('../server/thesportsdb.cjs'),{collect}=require('../server/domestic.cjs');
const L=id=>C.LEAGUES.find(l=>l.id===id);
// Shapes follow eventsday.php; values are test data.
const row=(home,away,extra={})=>({idLeague:'5756',strTimestamp:'2026-12-25T07:00:00',idHomeTeam:home,idAwayTeam:away,intHomeScore:null,intAwayScore:null,strStatus:null,strPostponed:'no',...extra});
const before=Date.parse('2026-12-25T00:00:00Z'),after=Date.parse('2026-12-25T12:00:00Z');
const one=(extra,now)=>S.normalize({events:[row('154034','154033',extra)]},L('wkovo'),now)[0];
test('schedule and result rows of one V리그 match merge under a stable ID',()=>{
 const planned=row('154032','154034'),result=row('154027','154034',{intHomeScore:'3',intAwayScore:'1',strStatus:'FT'});
 const early=S.normalize({events:[planned]},L('wkovo'),before);
 assert.deepEqual([early[0].status,early[0].homeScore,early[0].isoDate,early[0].rawDate],['upcoming',null,'2026-12-25T16:00:00+09:00','2026-12-25']);
 for(const events of [[planned,result],[result,planned]]){
  const m=S.normalize({events},L('wkovo'),after);
  assert.equal(m.length,1);assert.equal(m[0].id,early[0].id);
  assert.deepEqual([m[0].homeTeam,m[0].homeTeamId,m[0].awayTeam,m[0].homeScore,m[0].awayScore,m[0].status],['정관장','2003','GS칼텍스',3,1,'finished']);
 }
});
test('a started match without a confirmed result has no score and is not called finished',()=>{
 for(const extra of [{},{strStatus:'NS'},{strStatus:'FT'},{strStatus:'FT',intHomeScore:'2',intAwayScore:'1'},{strStatus:'FT',intHomeScore:'3',intAwayScore:'3'}]){
  const m=one(extra,after);assert.deepEqual([m.status,m.homeScore,m.awayScore],['unknown',null,null]);
 }
 assert.equal(one({strStatus:'PST'},before).status,'postponed');
});
test('unknown teams, other leagues and changed formats are rejected',()=>{
 const n=events=>S.normalize({events},L('wkovo'),before);
 assert.equal(n([row('999999','154034'),row('154034','154034'),row('154034','154033',{idLeague:'5757'}),row('154034','154033',{strTimestamp:null})]).length,0);
 assert.deepEqual(n(null),[]);
 assert.throws(()=>S.normalize({},L('wkovo')));assert.throws(()=>S.normalize({events:'x'},L('wkovo')));
});
test('V리그 falls back to TheSportsDB only with a key, and the key never reaches the payload',async t=>{
 const old=process.env.SPORTSDB_KEY;t.after(()=>{if(old===undefined)delete process.env.SPORTSDB_KEY;else process.env.SPORTSDB_KEY=old;});
 let calls=0,ok=true;
 const fetcher=async url=>{const u=String(url);
  if(!u.includes('thesportsdb.com'))return {ok:false,status:403,json:async()=>({})};
  calls++;assert.ok(u.includes('/testkey99/'));
  return {ok,status:ok?200:429,json:async()=>({events:u.endsWith('l=5756')&&u.includes('d=2026-12-25')?[row('154034','154033')]:null})};};
 const feed=(out,id)=>out.feeds.find(f=>f.leagueId===id);
 delete process.env.SPORTSDB_KEY;
 let out=await collect('2026-12-25','2026-12-26',fetcher);
 assert.equal(calls,0);assert.deepEqual([feed(out,'wkovo').state,feed(out,'wkovo').errorCodes],['error',['upstream-403']]);
 process.env.SPORTSDB_KEY='testkey99';
 out=await collect('2026-12-25','2026-12-26',fetcher);
 assert.deepEqual([feed(out,'wkovo').state,feed(out,'wkovo').source,feed(out,'wkovo').matches.length,feed(out,'kovo').state],['ok','TheSportsDB',1,'ok']);
 assert.equal(feed(out,'wkbl').state,'error');assert.ok(!JSON.stringify(out).includes('testkey99'));
 assert.equal(calls,4);await collect('2026-12-25','2026-12-26',fetcher);assert.equal(calls,4,'responses are cached');
 ok=false;out=await collect('2026-12-28','2026-12-28',fetcher);
 assert.deepEqual(feed(out,'kovo').errorCodes,['upstream-403','thesportsdb-upstream-429']);
});
