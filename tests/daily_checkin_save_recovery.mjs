// Uses the exact inline journal save paths against an in-memory revision guard.
// No production URL, auth token, journal entry or network request is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const functions=[
  html.slice(html.indexOf('async function load()'),html.indexOf('function journalValue')),
  html.slice(html.indexOf('function journalValue'),html.indexOf('async function commitMeal')),
  html.slice(html.indexOf('function backupLabel()'),html.indexOf('function journal()')),
  html.slice(html.indexOf('function exportJournalSnapshot()'),html.indexOf('function edit()')),
].join('\n');
assert.match(functions,/async function save\(/);
const date='2026-05-14';
const original={entry_date:date,updated_at:'2026-05-14T15:00:00Z',data:{notes:'Original fixture'}};
const draft={notes:'My synthetic draft',collection:[{b:2,a:1}]};
const copied=x=>JSON.parse(JSON.stringify(x));
function fixture(mode,{start=original,older=null}={}){
  let server=start?copied(start):null, writes=0, lists=0, renders=0, offline=false, nextFault=mode;
  const owner={code:'synthetic'};
  let olderServer=older?copied(older):null,clock=Date.parse('2026-05-14T15:00:00Z'),download,filename;
  const rows=()=>[server,olderServer].filter(Boolean).map(copied);
  class Clock extends Date{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}}
  const context=vm.createContext({session:owner,selected:date,records:rows(),pendingSave:null,
    saveBusy:false,dataGeneration:0,lastSyncAt:null,lastSaveAckAt:null,syncError:'',msg:'',
    Date:Clock,Blob,URL:{createObjectURL(blob){download=blob;return 'blob:fixture';},revokeObjectURL(){}},
    document:{createElement(){return {click(){filename=this.download;}};}},setTimeout(){},
    DailyEnergy:{prepare:copied},captureView(){},restoreView(){},render(){renders++},updateSyncLabel(){},
    async req(action,body){
      if(action==='list'){
        lists++;
        if(offline)throw new Error('offline');
        const data=server?.data;
        // The database can reorder JSON object keys.
        return [server?{...server,data:data?.collection?{...data,collection:[{a:1,b:2}]}:data}:null,olderServer].filter(Boolean).map(copied);
      }
      assert.equal(action,'save');assert.equal(body.date,date);writes++;
      const fault=nextFault;nextFault=null;
      if(fault==='never-committed')throw new Error('lost network');
      if(fault==='invalid-ack')return {saved:true,entry:{entry_date:'2026-05-15',data:{},updated_at:'invalid'}};
      if(fault==='conflict'){
        server={...original,updated_at:'2026-05-14T16:30:00Z',data:{notes:'Another device'}};
      }
      if(body.expected_updated_at!==(server?.updated_at??null))throw Object.assign(new Error('conflict'),{status:409});
      server={entry_date:date,updated_at:'2026-05-14T16:00:00Z',data:copied(body.data)};
      if(fault==='lost-ack'||fault==='lost-ack-offline'){
        offline=fault==='lost-ack-offline';throw new Error('connection lost');
      }
      if(fault==='partial-ack'){offline=true;return {saved:true};}
      return {saved:true,entry:copied(server)};
    },
  });
  vm.runInContext(functions,context);
  return {context,save:(value=draft,expected=original.data,intent)=>context.save(value,'Saved',{expectedDate:date,expectedData:expected,intent}),
    stats:()=>[writes,lists,renders],online:()=>offline=false,server:()=>server,
    time:value=>clock=Date.parse(value),editOlder:value=>olderServer=copied(value),
    export:async()=>{context.exportJournalSnapshot();return {filename,rows:JSON.parse(await download.text())}}};
}
{
  const f=fixture('normal');await f.save();assert.deepEqual(f.stats(),[1,0,1]);
}
{
  const f=fixture('lost-ack');await f.save();assert.deepEqual(f.stats(),[1,1,1]);assert.equal(f.context.records[0].data.notes,draft.notes);
}
{
  const f=fixture('lost-ack',{start:null});await f.save(draft,{});assert.deepEqual(f.stats(),[1,1,1]);
}
for(const [mode,re] of [['partial-ack',/Saved, but/],['lost-ack-offline',/Couldn't verify/]]){
  const f=fixture(mode);await assert.rejects(f.save(),re);await assert.rejects(f.save(),re);
  assert.deepEqual(f.stats(),[1,2,0]);assert.equal(f.context.records[0].data.notes,original.data.notes);
  f.online();await f.save();assert.deepEqual(f.stats(),[1,3,1]);
}
{
  const f=fixture('never-committed');await assert.rejects(f.save(),/couldn't find/i);
  assert.equal(f.server().data.notes,original.data.notes);assert.deepEqual(f.stats(),[1,1,0]);
  await f.save();assert.deepEqual(f.stats(),[2,1,1]);
}
{
  const f=fixture('conflict');await assert.rejects(f.save(),/different version/);
  await assert.rejects(f.save(),/entry changed/);assert.deepEqual(f.stats(),[1,1,0]);
  assert.equal(f.server().data.notes,'Another device');
}
{
  const f=fixture('partial-ack');await assert.rejects(f.save(),/Saved, but/);f.online();
  await assert.rejects(f.save({notes:'I edited my draft since the interruption'}),/draft has changed/);
  assert.deepEqual(f.stats(),[1,2,0]);assert.equal(f.server().data.notes,draft.notes);
}
{
  const f=fixture('invalid-ack');await assert.rejects(f.save(),/Saved, but/);
  assert.deepEqual(f.stats(),[1,1,0]);assert.equal(f.context.records[0].entry_date,date);
}
for (const key of ['finish-day','meal-portion']) {
  const f=fixture('lost-ack-offline');
  const intent={owner:{},key};
  const field=key==='finish-day'?'finishedAt':'nutritionEditedAt';
  await assert.rejects(f.save({...draft,[field]:'first'},original.data,intent),/Couldn't verify/);
  f.online();
  await f.save({...draft,[field]:'later'},original.data,intent);
  assert.deepEqual(f.stats(),[1,2,1]);
  assert.equal(f.server().data[field],'first');
}
{
  const f=fixture('lost-ack-offline'),owner={};
  await assert.rejects(f.save(draft,original.data,{owner,key:'first'}),/Couldn't verify/);
  f.online();
  await assert.rejects(f.save({...draft,notes:'New draft'},original.data,{owner,key:'different'}),/draft has changed/);
  assert.deepEqual(f.stats(),[1,2,0]);
}
{
 const old={entry_date:'2026-05-13',updated_at:'2026-05-14T14:00:00Z',data:{notes:'Old copy'}};
 const corrected={...old,updated_at:'2026-05-14T15:30:00Z',data:{notes:'Other device correction'}};
 const f=fixture('normal',{older:old});
 await f.context.load();
 assert.equal(f.context.lastSyncAt.toISOString(),'2026-05-14T15:00:00.000Z');
 f.editOlder(corrected);f.time('2026-05-14T16:00:00Z');
 f.context.syncError='Full refresh unavailable';
 await f.save();
 assert.equal(f.context.lastSyncAt.toISOString(),'2026-05-14T15:00:00.000Z');
 assert.equal(f.context.lastSaveAckAt.toISOString(),'2026-05-14T16:00:00.000Z');
 assert.equal(f.context.syncError,'Full refresh unavailable');
 assert.match(f.context.backupLabel(),/Full journal checked 2026-05-14 15:00 UTC/);
 assert.match(f.context.backupLabel(),/later confirmed saves/);
 const before=f.stats(),snapshot=await f.export();
 assert.deepEqual(f.stats(),before);
 assert.match(snapshot.filename,/full-check-2026-05-14T15-00/);
 assert.ok(Array.isArray(snapshot.rows));
 assert.equal(snapshot.rows.find(r=>r.entry_date===date).data.notes,draft.notes);
 assert.equal(snapshot.rows.find(r=>r.entry_date===old.entry_date).data.notes,'Old copy');
 f.time('2026-05-14T16:05:00Z');await f.context.load();
 assert.equal(f.context.lastSyncAt.toISOString(),'2026-05-14T16:05:00.000Z');
 assert.equal(f.context.lastSaveAckAt,null);assert.equal(f.context.syncError,'');
 const fresh=await f.export();assert.match(fresh.filename,/full-check-2026-05-14T16-05/);
 assert.equal(fresh.rows.find(r=>r.entry_date===old.entry_date).data.notes,'Other device correction');
}
{
 const f=fixture('lost-ack');await f.context.load();
 f.time('2026-05-14T16:00:00Z');await f.save();
 assert.equal(f.context.lastSyncAt.toISOString(),'2026-05-14T16:00:00.000Z');
 assert.equal(f.context.lastSaveAckAt,null);
 assert.deepEqual(f.stats(),[1,2,2]);
}
console.log('14 synthetic save-recovery and snapshot coverage paths passed; no network used.');
