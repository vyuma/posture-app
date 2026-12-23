import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { cleanup } from '../server/maintenance.ts';

let mf,db,bucket,temp,options;
const mail=[];let mailFailure=false;
const origin='https://test.piiin.invalid';
const tokens={alice:'test-alice-session-token-0123456789',bob:'test-bob-session-token-0123456789'};
const makeSummary=(id,generation=1)=>({schemaVersion:1,measurementId:id,installationId:'f3d371d2-7ce5-40ef-9d22-427e8b3966e8',startedAt:'2026-01-01T00:00:00Z',endedAt:'2026-01-01T00:00:02Z',timeZone:'Asia/Tokyo',platform:'web',channel:'web',appVersion:'0.1.9',status:'completed',mode:'automatic',metadataBasis:'recorded',consentVersion:'2026-11-09-v2',consentGeneration:generation,focusMs:2000,validMs:1000,goodMs:1000,elapsedMs:2000,ratioBasis:'focus-v1',legacyGoodRatio:null,settings:{focusMinutes:1,restMinutes:0,cycles:1},calibrations:[{id:'baseline-1',focusMs:0,elapsedMs:0,scoreVersion:'test-v1'}],sampleCount:2,eventCount:1,chunkCount:1});
const chunk={index:0,samples:[{sequence:0,focusMs:1000,elapsedMs:1000,calibrationId:'baseline-1',segment:0,score:100,deviation:0,state:'good'},{sequence:1,focusMs:2000,elapsedMs:2000,calibrationId:'baseline-1',segment:0,score:null,deviation:null,state:'untracked'}],events:[{kind:'finish',focusMs:2000,elapsedMs:2000,segment:0}]};
const call=(path,method='GET',body,user='alice',headers={})=>mf.dispatchFetch(origin+path,{method,headers:{Origin:origin,...(user?{Authorization:`Bearer ${tokens[user]}`,'X-Piiin-Account':user}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
async function ok(response,status=200){const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;}
before(async()=>{
  temp=await mkdtemp(join(tmpdir(),'piiin-worker-test-'));
  const output=join(temp,'worker.mjs');
  await build({entryPoints:['server/worker.ts'],outfile:output,bundle:true,format:'esm',platform:'node',target:'es2022',external:['node:*'],logLevel:'silent'});
  const appleKey=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const applePem=`-----BEGIN PRIVATE KEY-----\n${Buffer.from(await crypto.subtle.exportKey('pkcs8',appleKey.privateKey)).toString('base64')}\n-----END PRIVATE KEY-----`;
  options={modules:true,unsafeTriggerHandlers:true,script:await readFile(output,'utf8'),compatibilityDate:'2026-11-08',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],r2Buckets:['TELEMETRY'],bindings:{APP_ORIGIN:origin,BETTER_AUTH_SECRET:'local-test-secret-not-for-production-12345678',EXPORT_TOKEN:'local-export-test-token',GOOGLE_CLIENT_ID:'test-client.apps.googleusercontent.com',GOOGLE_CLIENT_SECRET:'test-google-secret'},serviceBindings:{ASSETS:()=>new Response('asset')}};
  options.outboundService=async request=>{assert.equal(new URL(request.url).origin,'https://api.resend.com');if(mailFailure)return new Response('{}',{status:429});mail.push(await request.json());return Response.json({id:crypto.randomUUID()});};
  options.bindings.RESEND_API_KEY='test-resend-key';
  Object.assign(options.bindings,{PIIIN_DEV_USERNAME:'test-developer',PIIIN_DEV_PASSWORD:'test-developer-password',PIIIN_DEV_SESSION_SECRET:'test-developer-session-secret-long-enough-123456789'});
  Object.assign(options.bindings,{APPLE_CLIENT_ID:'test.piiin.web',APPLE_TEAM_ID:'TESTTEAM',APPLE_KEY_ID:'TESTKEY',APPLE_PRIVATE_KEY:applePem});
  mf=new Miniflare(convertV4MiniflareOptions(options));
  db=await mf.getD1Database('DB');bucket=await mf.getR2Bucket('TELEMETRY');
  for(const file of (await readdir('server/migrations')).sort())for(const sql of (await readFile(`server/migrations/${file}`,'utf8')).split(';').filter(s=>s.trim()))await db.prepare(sql).run();
  for(const user of Object.keys(tokens)) {
    const now=Date.now();
    await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)').bind(user,user,`${user}@example.invalid`,now,now).run();
    await db.prepare('INSERT INTO session(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)').bind(`session-${user}`,tokens[user],user,now+3600_000,now,now).run();
  }
});
after(async()=>{await mf?.dispose();if(temp)await rm(temp,{recursive:true,force:true});});
test('a backlog larger than one deletion batch cannot block later requests for 24 hours',async()=>{
  const now=Date.now()-86400_000;
  const env={DB:db,TELEMETRY:bucket};
  await db.batch(Array.from({length:101},(_,i)=>db.prepare(
    'INSERT INTO deletion_jobs(id,user_id,prefix,created_at,through_generation) VALUES(?,?,?,?,?)'
  ).bind(`bulk-${i}`,`bulk-${i}`,`bulk-${i}/`,now-100+i,1)));
  await bucket.put('bulk-100/1/last/0','old');
  await bucket.put('bulk-100/2/new/0','new');
  await cleanup(env,now);
  await cleanup(env,now+15*60_000);
  assert.equal(await bucket.head('bulk-100/1/last/0'),null);
  assert.ok(await bucket.head('bulk-100/2/new/0'));

  // Upload already in flight when its generation was erased.
  await bucket.put('bulk-0/1/late/0','late');
  await cleanup(env,now+30*60_000);
  assert.equal(await bucket.head('bulk-0/1/late/0'),null);
  await cleanup(env,now+86400_000);
  await cleanup(env,now+86400_000);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM deletion_jobs WHERE id LIKE 'bulk-%'").first()).n,0);
  await bucket.delete('bulk-100/2/new/0');
});
test('one failed deletion does not block its peers and is retried after the lease', async()=>{
  const now=Date.now();
  for(const id of ['retry-file','other-file']){
    await db.prepare('INSERT INTO deletion_jobs(id,user_id,prefix,created_at,through_generation) VALUES(?,?,?,?,?)')
      .bind(id,id,id+'/',now-86400_000,1).run();
    await bucket.put(id+'/1/file','old');
  }
  const flaky={
    list:options=>bucket.list(options),
    delete:keys=>{
      if(keys[0].startsWith('retry-file/'))throw new Error('temporary storage error');
      return bucket.delete(keys);
    },
  };
  await assert.rejects(cleanup({DB:db,TELEMETRY:flaky},now),/pending retry/);
  assert.equal(await bucket.head('other-file/1/file'),null);
  assert.ok(await bucket.head('retry-file/1/file'));
  await cleanup({DB:db,TELEMETRY:bucket},now+15*60_000);
  assert.equal(await bucket.head('retry-file/1/file'),null);
});
test('Google authorization uses the deployment callback, safe cookies and only basic scopes',async()=>{
  const response=await call('/api/auth/sign-in/social','POST',{provider:'google',callbackURL:origin+'/app',disableRedirect:true},null);
  const result=await ok(response);
  const redirect=new URL(result.url);
  assert.equal(redirect.origin,'https://accounts.google.com');
  assert.equal(redirect.searchParams.get('redirect_uri'),origin+'/api/auth/callback/google');
  assert.equal(redirect.searchParams.get('client_id'),'test-client.apps.googleusercontent.com');
  assert.ok(redirect.searchParams.get('state'));
  assert.deepEqual(new Set(redirect.searchParams.get('scope').split(' ')),new Set(['openid','email','profile']));
  const cookies=response.headers.getSetCookie().join(';');
  assert.match(cookies,/HttpOnly/i);assert.match(cookies,/Secure/i);assert.match(cookies,/SameSite=Lax/i);
  assert.equal(result.url.includes('test-google-secret'),false);
  assert.equal((await db.prepare('SELECT count(*) n FROM participants').first()).n,0);
  await ok(await call('/api/auth/sign-in/social','POST',{provider:'google',callbackURL:'https://attacker.invalid/app',disableRedirect:true},null),403);
  await ok(await call('/api/auth/sign-in/social','POST',{provider:'google',scopes:['https://www.googleapis.com/auth/user.birthday.read'],disableRedirect:true},null),400);
});
test('Apple form callback accepts only Apple origin and still requires valid OAuth state',async()=>{
  const response=await call('/api/auth/sign-in/social','POST',{provider:'apple',callbackURL:origin+'/app',disableRedirect:true},null);
  const result=await ok(response),redirect=new URL(result.url);
  assert.equal(redirect.origin,'https://appleid.apple.com');
  assert.equal(redirect.searchParams.get('client_id'),'test.piiin.web');
  assert.equal(redirect.searchParams.get('redirect_uri'),origin+'/api/auth/callback/apple');
  assert.equal(redirect.searchParams.get('response_mode'),'form_post');
  assert.ok(redirect.searchParams.get('state'));
  const post=(source,cookie)=>mf.dispatchFetch(origin+'/api/auth/callback/apple',{method:'POST',redirect:'manual',headers:{Origin:source,'Content-Type':'application/x-www-form-urlencoded',...(cookie?{Cookie:'unrelated=1'}:{})},body:'code=fake-code&state=invalid-state'});
  for(const cookie of [false,true]) {
    const callback=await post('https://appleid.apple.com',cookie);
    assert.equal(callback.status,302);
    const location=new URL(callback.headers.get('Location'));
    assert.equal(location.origin,origin);assert.equal(location.pathname,'/api/auth/callback/apple');
    const rejected=await mf.dispatchFetch(location.href,{redirect:'manual'});
    assert.equal(rejected.status,302);
    assert.match(rejected.headers.get('Location'),/error=/);
    assert.equal(rejected.headers.getSetCookie().some(value=>value.includes('session_token=')),false);
  }
  assert.equal((await post('https://attacker.invalid',false)).status,403);
  assert.equal((await post('https://appleid.apple.com.attacker.invalid',false)).status,403);
  await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true},'alice',{Origin:'https://appleid.apple.com'}),403);
  assert.equal((await db.prepare('SELECT count(*) n FROM participants').first()).n,0);
});
test('Apple state survives the POST to GET round trip and expired state returns to app retry',async()=>{
  for(const expired of [false,true]) {
    const start=await call('/api/auth/sign-in/social','POST',{provider:'apple',callbackURL:origin+'/app?account=return',errorCallbackURL:origin+'/app?account=error',disableRedirect:true},null);
    const cookie=start.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    const state=new URL((await ok(start)).url).searchParams.get('state');
    if(expired) {
      // Model the scheduled deletion of the ten-minute verification record.
      const deleted=await db.prepare("DELETE FROM verification WHERE json_extract(value,'$.oauthState')=?").bind(state).run();
      assert.equal(deleted.meta.changes,1);
    }
    const post=await mf.dispatchFetch(origin+'/api/auth/callback/apple',{method:'POST',redirect:'manual',headers:{Origin:'https://appleid.apple.com','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({state,error:'access_denied'}).toString()});
    assert.equal(post.status,302);
    const get=await mf.dispatchFetch(post.headers.get('Location'),{redirect:'manual',headers:{Cookie:cookie}});
    assert.equal(get.status,302);
    const target=new URL(get.headers.get('Location'));
    assert.equal(target.origin,origin);assert.equal(target.pathname,expired?'/login':'/app');
    if(!expired)assert.equal(target.searchParams.get('account'),'error');
    assert.equal(target.searchParams.get('error'),expired?'oauth':'access_denied');
    assert.equal(get.headers.getSetCookie().some(value=>value.includes('session_token=')),false);
  }
});
test('native sign-in does not create a survey profile or request optional Google scopes',async()=>{
  const profile=()=>db.prepare("SELECT analysis_id FROM analysis_profiles WHERE user_id='alice'").first();
  assert.equal(await profile(),null);
  const info=await ok(await call('/api/me?accountOnly=1'));
  assert.equal(info.user.id,'alice');
  assert.equal(info.googleProfileEnabled,false);
  assert.equal(info.profile,undefined);
  assert.equal(await profile(),null);
});
test('auth requires consent; A cannot upload with B cookie or forged owner',async()=>{
  assert.equal((await ok(await call('/api/me'))).user.id,'alice');
  assert.equal((await ok(await call('/api/me','GET',undefined,null))).user,null);
  await ok(await call('/api/measurements','POST',makeSummary('before-consent')),409);
  await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true}));
  await ok(await call('/api/measurements','POST',makeSummary('forged'),'bob',{'X-Piiin-Account':'alice'}),409);
  await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true},'alice',{Origin:'https://attacker.invalid'}),403);
  await ok(await call('/api/measurements','POST',{...makeSummary('raw-leak'),landmarks:[1,2,3]}),400);
});
test('partial upload, retries, concurrent duplicate chunks, and immutable completion',async()=>{
  const summary=makeSummary('retry');
  const initial=await ok(await call('/api/measurements','POST',summary));
  const manual=await ok(await call('/api/measurements','POST',{...summary,mode:'manual'}));
  assert.equal(manual.receivedAt,initial.receivedAt);
  assert.equal(JSON.parse((await db.prepare("SELECT summary FROM measurements WHERE id='retry'").first()).summary).mode,'automatic');
  await ok(await call('/api/measurements','POST',{...summary,goodMs:0,mode:'manual'}),409);
  await ok(await call('/api/measurements/retry/complete?generation=1','POST',{}),409);
  const responses=await Promise.all([call('/api/measurements/retry/0?generation=1','POST',chunk),call('/api/measurements/retry/0?generation=1','POST',chunk)]);
  for(const r of responses)await ok(r);
  await ok(await call('/api/measurements/retry/0?generation=1','POST',{...chunk,samples:[{...chunk.samples[0],score:50},chunk.samples[1]]}),409);
  await ok(await call('/api/measurements/retry/complete?generation=1','POST',{}));
  const again=await ok(await call('/api/measurements','POST',summary));assert.equal(again.complete,true);assert.equal(again.expiresAt,initial.expiresAt);
  assert.equal((await bucket.list()).objects.length,1);
  assert.equal((await db.prepare("SELECT count(*) n FROM measurements WHERE id='retry'").first()).n,1);
  const exportData=await ok(await call('/api/operator/export','GET',undefined,null,{Authorization:'Bearer local-export-test-token'}));
  assert.equal(exportData.records[0].appGoodRatio,0.5);assert.equal(exportData.records[0].observableRatio,0.5);assert.equal(exportData.records[0].complete,true);
  assert.equal(JSON.stringify(exportData).includes('@example.invalid'),false);
  const series=await ok(await call('/api/operator/export?view=series&user=alice&platform=web','GET',undefined,null,{Authorization:'Bearer local-export-test-token'}));
  assert.equal(series.records.length,3);assert.equal(series.records[1].state,'untracked');assert.equal(series.records[1].score,null);
  assert.equal(series.records[0].scoreVersion,'test-v1');assert.equal(series.records[2].kind,'finish');
  const filtered=await ok(await call('/api/operator/export?view=series&user=bob','GET',undefined,null,{Authorization:'Bearer local-export-test-token'}));assert.equal(filtered.records.length,0);
  const csv=await call('/api/operator/export?view=series&format=csv','GET',undefined,null,{Authorization:'Bearer local-export-test-token'});assert.equal(csv.status,200);assert.match(await csv.text(),/"untracked"/);
});
test('zero observation exports null ratios and partial uploads remain explicitly incomplete',async()=>{
  await ok(await call('/api/measurements','POST',{...makeSummary('unobserved'),validMs:0,goodMs:0}));
  const exported=await ok(await call('/api/operator/export','GET',undefined,null,{Authorization:'Bearer local-export-test-token'}));
  const row=exported.records.find(r=>r.measurementId==='unobserved');
  assert.equal(row.complete,false);assert.equal(row.appGoodRatio,null);assert.equal(row.goodObservedRatio,null);assert.equal(row.observableRatio,0);
});
test('exports compare instants across offsets and include only the start of a half-open interval',async()=>{
  const {consent}=await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true}));
  for (const [id,startedAt] of [
    ['before','2026-02-01T00:14:59.999Z'],
    ['at-start','2026-02-01T09:15:00+09:00'],
    ['same-time','2026-02-01T00:15:00.000Z'],
    ['negative-offset','2026-01-31T19:59:59.999-05:00'],
    ['at-end','2026-02-01T01:00:00Z'],
  ]) {
    const endedAt = new Date(Date.parse(startedAt) + 2000).toISOString();
    await ok(await call('/api/measurements','POST',{...makeSummary(id,consent.generation),startedAt,endedAt}));
    await ok(await call(`/api/measurements/${id}/0?generation=${consent.generation}`,'POST',chunk));
  }
  for (const view of ['summaries','series']) {
    const query = new URLSearchParams({view,from:'2026-02-01T00:15:00Z',to:'2026-02-01T10:00:00+09:00'});
    const data = await ok(await call('/api/operator/export?'+query,'GET',undefined,null,{Authorization:'Bearer local-export-test-token'}));
    assert.deepEqual([...new Set(data.records.map(r=>r.measurementId))],['at-start','same-time','negative-offset']);
    assert.equal(data.records[0].startedAt,'2026-02-01T09:15:00+09:00');
  }
});
test('revocation invalidates queued generations; manual resend never duplicates completed records',async()=>{
  await ok(await call('/api/consent','DELETE'));
  await ok(await call('/api/measurements','POST',makeSummary('stopped')),409);
  const {consent}=await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true}));assert.equal(consent.generation,3);
  const complete=await ok(await call('/api/measurements','POST',{...makeSummary('retry',3),mode:'manual'}));assert.equal(complete.complete,true);
  assert.equal((await db.prepare("SELECT count(*) n FROM measurements WHERE id='retry'").first()).n,1);
});
test('retention deadline cannot be extended and deleted IDs cannot resurrect',async()=>{
  await ok(await call('/api/measurements','POST',makeSummary('expired',3)));
  await db.prepare("UPDATE measurement_receipts SET expires_at=? WHERE measurement_id='expired'").bind(Date.now()-1).run();
  await ok(await call('/api/measurements','POST',makeSummary('expired',3)),410);
  await ok(await call('/api/analysis','DELETE'));
  const {consent}=await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true}));
  await ok(await call('/api/measurements','POST',{...makeSummary('retry',consent.generation),mode:'manual'}),410);
  assert.equal((await db.prepare('SELECT count(*) n FROM measurements').first()).n,0);
});
test('native handoff proves verifier and consumes approval once',async()=>{
  const verifier='valid-native-verifier-with-at-least-forty-three-characters';
  const challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('hex');
  const {id}=await ok(await call('/api/native/create','POST',{challenge},null));
  await ok(await call('/api/native/exchange','POST',{id,verifier},null),202);
  await ok(await call('/api/native/approve','POST',{id}));
  await ok(await call('/api/native/exchange','POST',{id,verifier:'wrong-native-verifier-with-at-least-forty-three-characters'},null),410);
  const result=await ok(await call('/api/native/exchange','POST',{id,verifier},null));assert.equal(result.userId,'alice');assert.ok(result.token);
  await ok(await call('/api/native/exchange','POST',{id,verifier},null),410);
});
test('scheduled expiry removes detailed objects and profile history without deleting new consent generations',async()=>{
  const participation=(await ok(await call('/api/me'))).consent;
  await ok(await call('/api/measurements','POST',makeSummary('cron-expiry',participation.generation)));
  await ok(await call(`/api/measurements/cron-expiry/0?generation=${participation.generation}`,'POST',chunk));
  await ok(await call('/api/measurements','POST',makeSummary('keep-new-generation',participation.generation)));
  await ok(await call(`/api/measurements/keep-new-generation/0?generation=${participation.generation}`,'POST',chunk));
  await db.prepare("UPDATE measurements SET expires_at=? WHERE id='cron-expiry'").bind(Date.now()-1).run();
  await db.prepare('INSERT INTO profile_snapshots(id,user_id,observed_at,expires_at,source) VALUES(?,?,?,?,?)').bind('expired-profile','alice',1,2,'google-people').run();
  const response=await mf.dispatchFetch(origin+'/cdn-cgi/local/scheduled');assert.equal(response.status,200);
  assert.equal(await db.prepare("SELECT id FROM measurements WHERE id='cron-expiry'").first(),null);
  assert.equal(await db.prepare("SELECT id FROM profile_snapshots WHERE id='expired-profile'").first(),null);
  assert.equal((await bucket.list({prefix:`alice/${participation.generation}/cron-expiry/`})).objects.length,0);
  assert.equal((await bucket.list({prefix:`alice/${participation.generation}/keep-new-generation/`})).objects.length,1);
});
test('legacy developer login remains separate from ordinary analysis sessions',async()=>{
  const ordinary=await ok(await call('/api/dev-session'));assert.equal(ordinary.authenticated,false);
  await ok(await call('/api/dev-login','POST',{username:'test-developer',password:'wrong'},null),401);
  const login=await call('/api/dev-login','POST',{username:'test-developer',password:'test-developer-password'},null);
  assert.equal((await ok(login)).authenticated,true);
  const cookie=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
  assert.equal((await ok(await call('/api/dev-session','GET',undefined,null,{Cookie:cookie}))).authenticated,true);
  assert.equal((await ok(await call('/api/me','GET',undefined,null,{Cookie:cookie}))).user,null);
  const normalLogin=await call('/api/auth/sign-in/social','POST',{provider:'google',callbackURL:origin+'/app',disableRedirect:true},null,{Cookie:cookie});
  const cleared=normalLogin.headers.getSetCookie().find(value=>value.startsWith(cookie.split('=')[0]+'='));assert.ok(cleared);assert.match(cleared,/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
  assert.equal((await ok(await call('/api/dev-session','GET',undefined,null,{Cookie:cleared.split(';')[0]}))).authenticated,false);
});
test('adult consent, verified email and current version are enforced on the server',async()=>{
  await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true},'bob'),400);
  await ok(await call('/api/consent','POST',{version:'2026-11-08-v1',agree:true,adult:true},'bob'),400);
  await db.prepare("UPDATE user SET emailVerified=0 WHERE id='bob'").run();
  await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true},'bob'),403);
  await db.prepare("UPDATE user SET emailVerified=1 WHERE id='bob'").run();
});
test('survey retries, isolation, skip, language, expiry and clear preserve stable analysis identity',async()=>{
  const before=await ok(await call('/api/me'));
  const body={requestId:crypto.randomUUID(),revision:before.profile.revision,generation:before.consent.generation,ageYears:30,sexAtBirth:'female',ageSource:'google_prefill',sexSource:'user',language:'ja'};
  const saved=await ok(await call('/api/profile','POST',body));
  assert.notEqual(saved.profile.analysisId,'alice');assert.equal(saved.profile.ageYears,30);
  const snapshot=await db.prepare('SELECT * FROM survey_responses WHERE id=?').bind(body.requestId).first();
  await ok(await call('/api/profile','POST',body));
  assert.deepEqual(await db.prepare('SELECT * FROM survey_responses WHERE id=?').bind(body.requestId).first(),snapshot);
  await ok(await call('/api/profile','POST',{...body,ageYears:31}),409);
  await ok(await call('/api/profile','POST',{...body,requestId:crypto.randomUUID()}),409);
  await ok(await call('/api/profile','GET',undefined,'bob',{'X-Piiin-Account':'alice'}),409);
  await ok(await call('/api/profile/language','POST',{language:'ko'}));
  const languageProfile=(await ok(await call('/api/profile'))).profile;
  assert.equal(languageProfile.language,'ko');assert.equal(languageProfile.observedAt,saved.profile.observedAt);
  const exports=await ok(await call('/api/operator/export?version=2&view=profiles','GET',undefined,null,{Authorization:'Bearer local-export-test-token'}));
  assert.equal(exports.records[0].analysisId,saved.profile.analysisId);assert.equal(exports.records[0].sexSource,'user');assert.equal(exports.records[0].exportVersion,2);
  assert.equal(JSON.stringify(exports).includes('alice@example.invalid'),false);
  const skipped=await ok(await call('/api/profile/skip','POST',{...body,revision:saved.profile.revision,requestId:crypto.randomUUID()}));
  assert.equal(skipped.profile.ageYears,null);assert.equal(skipped.profile.sexAtBirth,null);assert.equal(skipped.profile.surveyStatus,'skipped');
  await ok(await call('/api/profile','DELETE',{revision:skipped.profile.revision}));
  assert.equal((await db.prepare("SELECT count(*) n FROM survey_responses WHERE user_id='alice'").first()).n,0);
  await ok(await call('/api/profile','POST',{...body,requestId:crypto.randomUUID()}),409);
  const cleared=(await ok(await call('/api/profile'))).profile;
  assert.equal(cleared.analysisId,saved.profile.analysisId);assert.equal(cleared.surveyStatus,'skipped');
  await ok(await call('/api/profile','POST',{...body,revision:cleared.revision,requestId:crypto.randomUUID()}));
  await db.prepare("UPDATE survey_responses SET expires_at=1 WHERE user_id='alice'").run();
  const expired=(await ok(await call('/api/profile'))).profile;assert.equal(expired.ageYears,null);assert.equal(expired.surveyStatus,'completed');
  await mf.dispatchFetch(origin+'/cdn-cgi/local/scheduled');
  assert.equal((await db.prepare("SELECT count(*) n FROM survey_responses WHERE user_id='alice'").first()).n,0);
});
test('underage answer stops uploads without recording the minor profile',async()=>{
  await ok(await call('/api/consent','POST',{version:'2026-11-09-v2',agree:true,adult:true},'bob'));
  const info=await ok(await call('/api/me','GET',undefined,'bob'));
  const result=await ok(await call('/api/profile','POST',{requestId:crypto.randomUUID(),revision:info.profile.revision,generation:info.consent.generation,ageYears:17,sexAtBirth:null,ageSource:'user',sexSource:null,language:'ja'},'bob'));
  assert.equal(result.ineligible,true);
  await ok(await call('/api/measurements','POST',makeSummary('minor',info.consent.generation),'bob'),409);
  assert.equal((await db.prepare("SELECT count(*) n FROM survey_responses WHERE user_id='bob'").first()).n,0);
});
test('email signup verifies on a different device, resets credentials and revokes sessions',async()=>{
  const email='new@example.invalid',password='correct-test-password-123';
  const resetLimits=()=>db.prepare('DELETE FROM rate_limits').run();
  const signup=await ok(await call('/api/auth/sign-up/email','POST',{email,password,name:'PiiiN',callbackURL:origin+'/login?verified=1'},null));
  assert.equal(signup.token,null);assert.equal(mail.length,1);assert.equal(mail[0].reply_to,'piiin.contact@gmail.com');
  const stored=await db.prepare("SELECT password FROM account WHERE userId=? AND providerId='credential'").bind(signup.user.id).first();assert.notEqual(stored.password,password);
  await ok(await call('/api/auth/sign-in/email','POST',{email,password},null),403);
  const link=mail[0].text.match(/https:\/\/[^\s]+/)[0];
  const verified=await mf.dispatchFetch(link,{redirect:'manual'});assert.equal(verified.status,302);assert.match(verified.headers.get('Location'),/verified=1/);
  await resetLimits();
  const session=await ok(await call('/api/auth/sign-in/email','POST',{email,password},null));assert.ok(session.token);
  await ok(await call('/api/auth/request-password-reset','POST',{email,redirectTo:origin+'/reset-password'},null));
  const resetLink=mail.at(-1).text.match(/https:\/\/[^\s]+/)[0];
  const redirected=await mf.dispatchFetch(resetLink,{redirect:'manual'});const token=new URL(redirected.headers.get('Location')).searchParams.get('token');assert.ok(token);
  await ok(await call('/api/auth/reset-password','POST',{token,newPassword:'replacement-test-password-123'},null));
  await resetLimits();
  await ok(await call('/api/auth/sign-in/email','POST',{email,password},null),401);
  assert.equal((await ok(await call('/api/me','GET',undefined,null,{Authorization:`Bearer ${session.token}`}))).user,null);
  await ok(await call('/api/auth/sign-in/email','POST',{email,password:'replacement-test-password-123'},null));
  await ok(await call('/api/auth/reset-password','POST',{token,newPassword:'replacement-test-password-456'},null),400);
});
test('SSO-only reset, nonexistent accounts, duplicate signup, quotas and delivery failures are safe',async()=>{
  await db.prepare('DELETE FROM rate_limits').run();
  const count=mail.length;
  await db.prepare("INSERT INTO account(id,accountId,providerId,userId,createdAt,updatedAt) VALUES('bob-google','test-google-bob','google','bob',?,?)").bind(Date.now(),Date.now()).run();
  const repeated=await ok(await call('/api/auth/sign-up/email','POST',{email:'bob@example.invalid',password:'new-test-password-123',name:'PiiiN'},null));
  assert.equal(repeated.token,null);assert.equal(mail.length,count);
  assert.equal((await db.prepare("SELECT count(*) n FROM account WHERE userId='bob' AND providerId='credential'").first()).n,0);
  const social=await ok(await call('/api/auth/request-password-reset','POST',{email:'bob@example.invalid'},null));
  const absent=await ok(await call('/api/auth/request-password-reset','POST',{email:'absent@example.invalid'},null));
  assert.deepEqual(social,absent);assert.equal(mail.length,count);
  await ok(await call('/api/auth/set-password','POST',{newPassword:'malicious-password-123'},'bob'),404);
  const duplicate=await ok(await call('/api/auth/sign-up/email','POST',{email:'new@example.invalid',password:'replacement-test-password-123',name:'PiiiN'},null));assert.equal(duplicate.token,null);
  await db.prepare('DELETE FROM rate_limits').run();
  mailFailure=true;
  const failed=await call('/api/auth/sign-up/email','POST',{email:'failure@example.invalid',password:'valid-password-123',name:'PiiiN'},null);assert.ok(failed.status>=400);mailFailure=false;
  const day=new Date().toISOString().slice(0,10);
  await db.prepare("UPDATE mail_quotas SET count=100 WHERE bucket=?").bind(`day:${day}`).run();
  await ok(await call('/api/auth/send-verification-email','POST',{email:'failure@example.invalid'},null),429);
  await ok(await call('/api/auth/sign-in/social','POST',{provider:'google',callbackURL:origin+'/app',disableRedirect:true},null));
  await db.prepare('DELETE FROM mail_quotas').run();await db.prepare('DELETE FROM rate_limits').run();
});
test('account deletion revokes all sessions while preserving deletion receipts',async()=>{
  await ok(await call('/api/account','DELETE'));
  assert.equal((await ok(await call('/api/me'))).user,null);
  assert.ok(await db.prepare("SELECT user_id FROM deletion_tombstones WHERE user_id='alice'").first());
  assert.equal((await ok(await call('/api/me','GET',undefined,'bob'))).user.id,'bob');
});
test('restoring D1 replays the independent deletion ledger before reopening APIs',async()=>{
  await ok(await call('/api/operator/reconcile','POST',{},null,{Authorization:'Bearer local-export-test-token'}),409);
  // Simulate a point-in-time database restore which resurrected a deleted identity/session.
  const now=Date.now();
  await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)').bind('alice','alice','alice@example.invalid',now-86400_000,now-86400_000).run();
  await db.prepare('INSERT INTO session(id,token,userId,expiresAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?)').bind('restored-session',tokens.alice,'alice',now+3600_000,now-86400_000,now-86400_000).run();
  await mf.setOptions(convertV4MiniflareOptions({...options,bindings:{...options.bindings,RESTORE_LOCK:'true'}}));
  await ok(await call('/api/me'),503);
  await ok(await call('/api/operator/reconcile','POST',{},null),401);
  const result=await ok(await call('/api/operator/reconcile','POST',{},null,{Authorization:'Bearer local-export-test-token'}));assert.ok(result.reconciled>0);
  db=await mf.getD1Database('DB');
  assert.equal(await db.prepare("SELECT id FROM user WHERE id='alice'").first(),null);
  assert.equal(await db.prepare("SELECT id FROM session WHERE userId='alice'").first(),null);
  assert.ok(await db.prepare("SELECT id FROM user WHERE id='bob'").first());
});
