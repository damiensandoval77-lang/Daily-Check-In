import assert from 'node:assert/strict';
import '../energy-tools.js';

// Entirely synthetic profile and journal. No personal journal data belongs here.
const energy = globalThis.DailyEnergy;
const DATE = '2030-06-10';
const profile = {age:30, heightIn:70, sex:'male', baselineFactor:1.2};
const base = () => ({weight:180, heightIn:70, energyProfile:{...profile}, energyMode:'auto'});
const kg = 81.6466266;
const close = (actual, expected, tolerance=1e-8) => assert.ok(Math.abs(actual-expected)<tolerance, `${actual} != ${expected}`);
let passed = 0;
const check = (name, fn) => {fn(); passed++; console.log(`PASS ${name}`);};

check('exact unit conversions produce the expected adult resting and day estimates', () => {
  const result=energy.resolve(base(),[],DATE);
  assert.equal(result.resting,1783); assert.equal(result.baseline,2139);
  assert.equal(result.total,2139); assert.equal(result.active,0);
  assert.equal(result.pending.length,0); assert.equal(result.weight.carried,false);
});

check('female equation uses its own constant with otherwise identical inputs', () => {
  const data=base(); data.energyProfile.sex='female';
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.resting,1617); assert.equal(result.total,1940);
});

check('today uses its new weight instead of a prior or future weight', () => {
  const result=energy.resolve(base(),[
    {entry_date:'2030-06-09',data:{weight:190}},
    {entry_date:'2030-06-11',data:{weight:210}},
  ],DATE);
  assert.equal(result.weight.value,180); assert.equal(result.weight.date,DATE);
});

check('tomorrow carries the last observed weight without inventing a weigh-in', () => {
  const records=[{entry_date:DATE,data:base()}];
  const tomorrow=energy.prepare({},records,'2030-06-11');
  assert.equal(tomorrow.tdee,2139); assert.equal(Object.hasOwn(tomorrow,'weight'),false);
  assert.equal(tomorrow.expenditureSnapshot.weight,180);
  assert.equal(tomorrow.expenditureSnapshot.weightDate,DATE);
  assert.equal(energy.resolve(tomorrow,records,'2030-06-11').weight.carried,true);
});

check('profile inheritance selects the latest eligible profile, never the future', () => {
  const records=[
    {entry_date:'2030-06-08',data:{energyProfile:{...profile,age:40}}},
    {entry_date:'2030-06-09',data:{energyProfile:{...profile}}},
    {entry_date:'2030-06-11',data:{energyProfile:{...profile,age:60}}},
  ];
  const result=energy.resolve({weight:180},records,DATE);
  assert.equal(result.profile.age,30); assert.equal(result.total,2139);
  const historical=energy.resolve({weight:180},records,'2030-06-07');
  assert.equal(historical.total,null); assert.equal(historical.missing,'profile');
});

check('unknown profile yields unavailable total, even when a weight is present', () => {
  const result=energy.resolve({weight:180},[],DATE);
  assert.equal(result.total,null); assert.equal(result.missing,'profile');
});

check('missing weight never becomes a zero-weight estimate', () => {
  const data=base(); delete data.weight;
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.total,null); assert.equal(result.missing,'weight');
});

check('invalid age, missing sex and invalid factor do not silently use a default profile', () => {
  for(const change of [{age:10},{sex:'unknown'},{baselineFactor:2},{heightIn:10}]) {
    const data=base(); delete data.heightIn;
    data.energyProfile={...data.energyProfile,...change};
    const result=energy.resolve(data,[],DATE);
    assert.equal(result.total,null); assert.equal(result.missing,'profile');
  }
});

check('legacy historical full-day values and original bounds remain manual', () => {
  const data={...base(),status:'Saved',tdee:3100,tdeeLow:2900,tdeeHigh:3300};
  delete data.energyMode;
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.mode,'manual'); assert.equal(result.total,3100);
  assert.deepEqual(energy.prepare(data,[],DATE),data);
});

check('an explicit manual override replaces all automatic calculations', () => {
  const data={...base(),energyMode:'manual',tdee:2800,cardio:[{activeCalories:500}]};
  assert.equal(energy.resolve(data,[],DATE).total,2800);
  assert.deepEqual(energy.prepare(data,[],DATE),data);
});

check('explicit automatic mode ignores a stale stored full-day total', () => {
  const data={...base(),tdee:9999};
  assert.equal(energy.resolve(data,[],DATE).total,2139);
  assert.equal(energy.prepare(data,[],DATE).tdee,2139);
});

check('food edits and reopening a day do not change energy expenditure', () => {
  const data={...base(),status:'Saved',cardio:[{activeCalories:200}]};
  const before=energy.resolve(data,[],DATE).total;
  data.status='In progress'; data.meals=[{name:'Synthetic meal',calories:600,protein:20}];
  assert.equal(energy.resolve(data,[],DATE).total,before);
});

check('treadmill equation takes incline as percent and excludes resting component', () => {
  const result=energy.workout({name:'Synthetic walk',kind:'treadmill-walk',minutes:60,speedMph:3,inclinePercent:3},kg);
  close(result.active,303.52824495597537); assert.equal(result.method,'acsm-walking');
});

check('walking model does not extrapolate outside the supported speed/grade range', () => {
  for(const change of [{speedMph:1},{speedMph:5},{inclinePercent:-1},{inclinePercent:30}]) {
    const result=energy.workout({kind:'treadmill-walk',minutes:60,speedMph:3,inclinePercent:3,...change},kg);
    assert.equal(result.active,null); assert.equal(result.method,'pending');
  }
});

check('all basketball categories use explicit Compendium values', () => {
  for(const [intensity,met] of Object.entries({shooting:5,'non-game':6,general:7.5,game:8,drills:9.3})) {
    const result=energy.workout({kind:'basketball',minutes:90,intensity},kg);
    assert.equal(result.met,met); close(result.active,(met-1)*1.4288159655*90);
  }
});

check('unrecognized basketball effort remains pending rather than becoming vigorous', () => {
  const result=energy.workout({kind:'basketball',minutes:90,intensity:'very sweaty'},kg);
  assert.equal(result.active,null); assert.equal(result.method,'pending');
});

check('a supplied active-calorie reading replaces gross/model estimates exactly once', () => {
  const data={...base(),cardio:[{kind:'basketball',minutes:90,intensity:'game',activeCalories:123,grossCalories:1000}]};
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.active,123); assert.equal(result.total,2262);
  assert.equal(result.workouts.length,1); assert.equal(result.workouts[0].method,'reported-active');
});

check('explicit zero active calories remain a zero reading rather than being modeled', () => {
  const result=energy.workout({kind:'basketball',minutes:90,intensity:'game',activeCalories:0},kg);
  assert.equal(result.active,0); assert.equal(result.method,'reported-active');
});

check('reported active calories can be retained without duration or weight', () => {
  const result=energy.workout({activeCalories:150},null);
  assert.equal(result.active,150); assert.equal(result.method,'reported-active');
});

check('reported gross calories have the standard resting component removed', () => {
  const result=energy.workout({minutes:60,grossCalories:500},kg);
  close(result.active,414.27104207); assert.equal(result.method,'reported-gross-minus-rest');
});

check('gross calorie readings require duration and weight for net conversion', () => {
  assert.equal(energy.workout({grossCalories:500},kg).active,null);
  assert.equal(energy.workout({grossCalories:500,minutes:60},null).active,null);
});

check('a low gross reading cannot generate negative active calories', () => {
  assert.equal(energy.workout({grossCalories:20,minutes:60},kg).active,0);
});

check('editing workout duration replaces the contribution instead of accumulating it', () => {
  const data={...base(),cardio:[{kind:'basketball',minutes:45,intensity:'non-game'}]};
  const first=energy.prepare(data,[],DATE);
  first.cardio=[{...first.cardio[0],minutes:90}];
  const second=energy.prepare(first,[],DATE);
  assert.equal(first.expenditureSnapshot.activeCalories,321);
  assert.equal(second.expenditureSnapshot.activeCalories,643);
  assert.equal(second.tdee,2782);
  assert.deepEqual(energy.prepare(second,[],DATE),second);
});

check('weight changes recalculate modeled activities but retain reported active readings', () => {
  const data={...base(),cardio:[{kind:'basketball',minutes:90,intensity:'non-game'},{activeCalories:100}]};
  const first=energy.resolve(data,[],DATE);
  data.weight=182;
  const second=energy.resolve(data,[],DATE);
  assert.equal(second.resting,1792); assert.ok(second.total>first.total);
  assert.equal(second.workouts[1].active,100);
  close(second.workouts[0].active/first.workouts[0].active,182/180);
});

check('lifting sets and load alone create a pending session without invented calories', () => {
  const data={...base(),strength:[{name:'Synthetic lift',sets:4,reps:10,weight:50}]};
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.total,2139); assert.equal(result.active,0);
  assert.equal(result.pending.length,1); assert.equal(result.pending[0].label,'Strength session');
});

check('one strength session estimate covers all its lifts exactly once', () => {
  const data={...base(),strength:[{sets:4,reps:10,weight:50},{sets:3,reps:8,weight:80}],strengthSession:{minutes:60,intensity:'moderate'}};
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.workouts.length,1); assert.equal(result.pending.length,0);
  close(result.workouts[0].active,214.322394825);
});

check('known activity and pending sessions are both represented without a false complete total', () => {
  const data={...base(),cardio:[{activeCalories:100},{kind:'basketball',intensity:'game'}],strength:[{sets:2,reps:10}]};
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.active,100); assert.equal(result.total,2239);
  assert.equal(result.pending.length,2);
  const saved=energy.prepare(data,[],DATE);
  assert.equal(saved.expenditureSnapshot.pendingWorkouts,2);
  assert.match(saved.expenditureNote,/pending/);
});

check('combined activities use an unrounded sum before rounding the full-day forecast', () => {
  const data={...base(),cardio:[{kind:'treadmill-walk',minutes:60,speedMph:3,inclinePercent:3},{kind:'basketball',minutes:90,intensity:'non-game'}]};
  const result=energy.resolve(data,[],DATE);
  assert.equal(result.total,3086); assert.equal(result.active,946);
});

check('automatic preparation removes unsupported bounds and leaves input unmutated', () => {
  const data={...base(),tdeeLow:1900,tdeeHigh:2300,notes:'Synthetic note',meals:[{calories:200}]};
  const snapshot=JSON.stringify(data); const next=energy.prepare(data,[],DATE);
  assert.equal(JSON.stringify(data),snapshot);
  assert.equal(Object.hasOwn(next,'tdeeLow'),false); assert.equal(Object.hasOwn(next,'tdeeHigh'),false);
  assert.equal(next.notes,'Synthetic note'); assert.deepEqual(next.meals,data.meals);
  assert.match(next.expenditureNote,/Full-day estimate/);
  assert.match(next.expenditureNote,/Not calories burned so far/);
});

check('invalid numeric workout inputs stay pending without non-finite arithmetic', () => {
  for(const minutes of [null,'',-5,0,1500,NaN,Infinity]) {
    const result=energy.workout({kind:'basketball',intensity:'game',minutes},kg);
    assert.equal(result.active,null);
  }
});

check('impossible or malformed selected dates cannot produce an estimate', () => {
  for(const date of [undefined,null,'2030-02-30','2030-13-01','2030-1-01','not-a-date']) {
    const result=energy.resolve(base(),[],date);
    assert.equal(result.total,null); assert.equal(result.missing,'date');
  }
});

check('invalid record dates cannot supply an inherited weight or profile', () => {
  const records=[{entry_date:'2030-02-30',data:base()}];
  const result=energy.resolve({},records,'2030-03-03');
  assert.equal(result.total,null); assert.equal(result.weight,null); assert.equal(result.profile,null);
});

check('implausible explicit weights are rejected without silently using history', () => {
  const records=[{entry_date:'2030-06-09',data:base()}];
  for(const weight of [-10,0,19,1501,1e100]) {
    const result=energy.resolve({...base(),weight},records,DATE);
    assert.equal(result.total,null); assert.equal(result.weight,null); assert.equal(result.missing,'weight');
  }
});

check('implausible historical weights are skipped for the last valid observation', () => {
  const data=base(); delete data.weight;
  const records=[{entry_date:'2030-06-09',data:{weight:1e100}},{entry_date:'2030-06-08',data:{weight:180}}];
  const result=energy.resolve(data,records,DATE);
  assert.equal(result.weight.value,180); assert.equal(result.weight.date,'2030-06-08');
});

check('negative and excessive manual full-day entries are unavailable', () => {
  for(const tdee of [-500,50001,1e100]) {
    const result=energy.resolve({...base(),energyMode:'manual',tdee},[],DATE);
    assert.equal(result.mode,'manual'); assert.equal(result.total,null);
  }
});

check('invalid entered active readings remain pending rather than using a different model', () => {
  for(const activeCalories of [-1,50001,1e100]) {
    const result=energy.workout({kind:'basketball',minutes:90,intensity:'game',activeCalories},kg);
    assert.equal(result.active,null); assert.equal(result.method,'pending');
  }
});

check('invalid entered gross readings remain pending rather than using a different model', () => {
  for(const grossCalories of [-1,50001,1e100]) {
    const result=energy.workout({kind:'basketball',minutes:90,intensity:'game',grossCalories},kg);
    assert.equal(result.active,null); assert.equal(result.method,'pending');
  }
});

check('a named or partially entered lift remains pending even without complete sets and reps', () => {
  for(const strength of [[{name:'Synthetic lift'}],[{sets:2}]]) {
    const result=energy.resolve({...base(),strength},[],DATE);
    assert.equal(result.pending.length,1); assert.equal(result.active,0);
  }
});

check('unknown intensity strings never resolve inherited object properties', () => {
  for(const kind of ['basketball','strength']) for(const intensity of ['constructor','toString','__proto__']) {
    const result=energy.workout({kind,minutes:60,intensity},kg);
    assert.equal(result.active,null); assert.equal(result.method,'pending');
  }
});

console.log(`\n${passed} synthetic energy-model checks passed.`);
