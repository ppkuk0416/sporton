'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../sports-core.js'),O=require('../server/official.cjs'),{collect}=require('../server/domestic.cjs');
const L=id=>C.LEAGUES.find(l=>l.id===id);
// Shapes follow api.kbl.or.kr/match/list and kleague.com/getScheduleList.do; values are test data.
const kbl=[
 {gmkey:'S48G01N101',gameDate:'20261129',gameStart:'1400',tcodeH:'60',tnameH:'부산 KCC',tcodeA:'55',tnameA:'서울 SK',scoreH:81,scoreA:79,isStarted:1,isEnded:1,playingQuarter:'X'},
 {gmkey:'S48G01N102',gameDate:'20261129',gameStart:'1600',tcodeH:'64',tnameH:'대구 한국가스공사',tcodeA:'66',tnameA:'고양 소노',scoreH:40,scoreA:38,isStarted:1,isEnded:0,playingQuarter:'2'},
 {gmkey:'S48G01N103',gameDate:'20261130',gameStart:'1900',tcodeH:'06',tnameH:'수원 KT',tcodeA:'16',tnameA:'원주 DB',scoreH:0,scoreA:0,isStarted:0,isEnded:0}
];
const kl=(games)=>({resultCode:'200',data:{scheduleList:games}});
const k1={year:2026,leagueId:1,roundId:38,gameId:220,gameDate:'2026.11.29',gameTime:'14:00',homeTeam:'K05',homeTeamName:'전북',awayTeam:'K26',awayTeamName:'부천',homeGoal:2,awayGoal:3,gameStatus:'FE',endYn:'Y',fieldNameFull:'전주 월드컵 경기장',meetSeq:1};
test('KBL official schedule maps to SPORTON matches with the catalog team codes',()=>{
 const m=O.normalizeKBL(kbl,L('kbl'));
 assert.equal(m.length,3);
 assert.deepEqual([m[0].homeTeamId,m[0].awayTeamId,m[0].homeScore,m[0].awayScore,m[0].status],['60','55',81,79,'finished']);
 assert.equal(m[0].isoDate,'2026-11-29T14:00:00+09:00');assert.equal(m[0].rawDate,'2026-11-29');
 assert.deepEqual([m[1].status,m[1].time],['live','2쿼터']);
 assert.deepEqual([m[2].status,m[2].homeScore,m[2].awayScore],['upcoming',null,null],'scheduled 0:0 is not a score');
 assert.ok(m.every(x=>x.source==='KBL 공식'&&x.detailAvailable===false));
});
test('K League official codes map K05 to 05, and conflicting or unknown codes are rejected',()=>{
 const m=O.normalizeKLeague(kl([k1,{...k1,leagueId:2,gameId:221}]),L('kleague'));
 assert.equal(m.length,1,'K리그2 rows stay out of K리그1');
 assert.deepEqual([m[0].homeTeamId,m[0].awayTeamId,m[0].homeScore,m[0].round,m[0].venue],['05','26',2,38,'전주 월드컵 경기장']);
 assert.equal(O.teamId('kleague','K05','울산'),null,'a code whose catalog name differs is not trusted');
 assert.equal(O.teamId('kleague','05','전북'),null,'only the official K-prefixed form is accepted');
 assert.equal(O.teamId('kbl','6','수원 KT'),null);
 assert.equal(O.normalizeKLeague(kl([{...k1,homeTeam:'K05',homeTeamName:'울산'}]),L('kleague')).length,0);
 assert.throws(()=>O.normalizeKLeague({data:{}},L('kleague')));assert.throws(()=>O.normalizeKBL({},L('kbl')));
});
test('a Naver outage falls back to official schedules for KBL/K League only, with reasons recorded',async()=>{
 const calls=[];
 const fetcher=async(url,init={})=>{const u=String(url);calls.push(u);
  if(u.includes('sports.naver.com'))return {ok:false,status:403,json:async()=>({})};
  if(u.includes('api.kbl.or.kr'))return {ok:true,status:200,json:async()=>kbl};
  if(u.includes('kleague.com')){const body=JSON.parse(init.body);return {ok:true,status:200,json:async()=>kl(body.leagueId===1?[k1]:[])};}
  throw TypeError('unexpected '+u);};
 const out=await collect('2026-11-29','2026-11-30',fetcher);
 const feed=id=>out.feeds.find(f=>f.leagueId===id);
 assert.equal(feed('kbl').state,'ok');assert.equal(feed('kbl').source,'KBL 공식');assert.equal(feed('kbl').fallback.errorCode,'upstream-403');assert.equal(feed('kbl').matches.length,3);
 assert.equal(feed('kleague').state,'ok');assert.equal(feed('kleague').matches[0].homeTeam,'전북');
 assert.equal(feed('kleague2').state,'ok');assert.equal(feed('kleague2').matches.length,0);
 for(const id of ['kbo','wkbl','kovo','wkovo']){assert.equal(feed(id).state,'error');assert.deepEqual(feed(id).errorCodes,['upstream-403']);}
 // Second collection inside a minute reuses the cached official responses.
 const before=calls.filter(u=>!u.includes('naver')).length;await collect('2026-11-29','2026-11-30',fetcher);
 assert.equal(calls.filter(u=>!u.includes('naver')).length,before);
});
