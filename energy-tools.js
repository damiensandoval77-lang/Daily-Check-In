(function (root) {
  'use strict';
  const VERSION = 'mifflin-activity-v1';
  const number = value => value == null || value === '' || typeof value === 'boolean' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
  const positive = value => number(value) > 0 ? Number(value) : null;
  const array = value => Array.isArray(value) ? value : [];
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T12:00:00Z')) && new Date(value+'T12:00:00Z').toISOString().slice(0,10) === value;
  const validWeight = value => number(value) >= 20 && number(value) <= 1500;
  const SOURCES = [
    {title:'Mifflin et al. — resting energy equation',url:'https://pubmed.ncbi.nlm.nih.gov/2305711/'},
    {title:'Compendium — MET conversion and treadmill walking',url:'https://pacompendium.com/unite-conversions/'},
    {title:'Compendium — basketball',url:'https://pacompendium.com/sports/'},
    {title:'Compendium — resistance exercise',url:'https://pacompendium.com/conditioning-exercise/'}
  ];

  function profileFor(data, records, date) {
    // A private, dated profile may be inherited; never assume demographics.
    const prior = array(records).filter(r => validDate(r.entry_date) && r.entry_date <= date && r.data?.energyProfile).sort((a,b) => b.entry_date.localeCompare(a.entry_date));
    const raw = data.energyProfile || prior[0]?.data.energyProfile;
    if (!raw || typeof raw !== 'object') return null;
    const age = positive(raw.age), heightIn = positive(data.heightIn) || positive(raw.heightIn);
    const sex = ['male','female'].includes(raw.sex) ? raw.sex : null;
    if (age == null || age < 19 || age > 120 || heightIn == null || heightIn < 36 || heightIn > 100 || !sex) return null;
    // 1.2 is a quiet-day planning assumption, not a measured activity factor.
    const factor = number(raw.baselineFactor) ?? 1.2;
    if (factor < 1 || factor > 1.4) return null;
    return {...raw, age, heightIn, sex, baselineFactor:factor};
  }

  function weightFor(data, records, date) {
    if (number(data.weight) != null) return validWeight(data.weight) ? {value:Number(data.weight),date,carried:false} : null;
    const previous = array(records).filter(r => validDate(r.entry_date) && r.entry_date < date && validWeight(r.data?.weight)).sort((a,b) => b.entry_date.localeCompare(a.entry_date))[0];
    return previous ? {value:Number(previous.data.weight),date:previous.entry_date,carried:true} : null;
  }

  function workout(item, weightKg, kind = 'cardio') {
    const label = String(item?.name || (kind === 'strength' ? 'Strength session' : 'Workout'));
    const pending = reason => ({label,active:null,method:'pending',reason});
    if (!item || typeof item !== 'object') return pending('Add workout details.');
    // A supplied active reading replaces the model for this session, never adds to it.
    const active = number(item.activeCalories);
    if (active != null) return active >= 0 && active <= 50000 ? {label,active,method:'reported-active',reason:'Entered active calories; excludes resting calories.'} : pending('Check the entered active calories.');
    const minutes = positive(item.minutes);
    if (minutes == null) return pending('Add session duration.');
    if (minutes > 1440) return pending('Check session duration.');
    if (!positive(weightKg)) return pending('Add a weight to estimate this workout.');
    // Gross machine readings require a duration so the resting component can be removed.
    const gross = number(item.grossCalories);
    if (gross != null) return gross >= 0 && gross <= 50000 ? {label,active:Math.max(0,gross - 3.5 * weightKg / 200 * minutes),method:'reported-gross-minus-rest',reason:'Entered total workout calories minus standard resting energy.'} : pending('Check the entered total workout calories.');
    const type = item.kind || (kind === 'strength' ? 'strength' : '');
    if (type === 'treadmill-walk') {
      const speed = positive(item.speedMph), grade = number(item.inclinePercent);
      if (speed == null || grade == null) return pending('Add walking speed and incline.');
      if (speed < 1.9 || speed > 3.7 || grade < 0 || grade > 20) return pending('Walking model needs 1.9–3.7 mph and 0–20% incline; otherwise enter active calories.');
      const velocity = speed * 26.8224;
      return {label,active:(0.1*velocity + 1.8*velocity*grade/100)*weightKg/200*minutes,method:'acsm-walking',reason:'Walking equation; standard resting component excluded.'};
    }
    let met = null;
    const activities = type === 'basketball' ? {shooting:5,'non-game':6,general:7.5,game:8,drills:9.3} : type === 'strength' ? {moderate:3.5,vigorous:6,circuit:5.8} : {};
    if (Object.hasOwn(activities,item.intensity)) met = activities[item.intensity];
    if (met == null && positive(item.met) && Number(item.met) <= 30) met = Number(item.met);
    if (met == null) return pending('Add activity type and effort, or enter active calories.');
    return {label,active:Math.max(0,met-1)*3.5*weightKg/200*minutes,method:'met-minus-rest',met,reason:met+' MET activity assumption; standard resting component excluded.'};
  }

  function resolve(data = {}, records = [], date) {
    if (!validDate(date)) return {mode:'auto',total:null,baseline:null,resting:null,active:null,pending:[],workouts:[],profile:null,weight:null,method:VERSION,missing:'date'};
    const profile = profileFor(data,records,date), weight = weightFor(data,records,date);
    const manual = data.energyMode === 'manual' || (!data.energyMode && number(data.tdee) != null);
    if (manual) return {mode:'manual',total:number(data.tdee) >= 0 && number(data.tdee) <= 50000 ? number(data.tdee) : null,baseline:null,resting:null,active:null,pending:[],workouts:[],profile,weight,method:'manual'};
    const kg = weight ? weight.value * 0.45359237 : null;
    const workouts = array(data.cardio).map(item => workout(item,kg));
    const hasStrength = array(data.strength).some(item => item?.name || positive(item?.sets));
    if (data.strengthSession && typeof data.strengthSession === 'object') workouts.push(workout(data.strengthSession,kg,'strength'));
    else if (hasStrength) workouts.push({label:'Strength session',active:null,method:'pending',reason:'Add session duration and effort; sets and load alone do not determine calories.'});
    const pending = workouts.filter(item => item.active == null);
    const active = workouts.reduce((total,item) => total + (item.active ?? 0),0);
    if (!profile || !weight) return {mode:'auto',total:null,baseline:null,resting:null,active:Math.round(active),pending,workouts,profile,weight,method:VERSION,missing:!profile?'profile':'weight'};
    const resting = 10*kg + 6.25*profile.heightIn*2.54 - 5*profile.age + (profile.sex === 'male' ? 5 : -161);
    if (resting <= 0) return {mode:'auto',total:null,baseline:null,resting:null,active:Math.round(active),pending,workouts,profile,weight,method:VERSION,missing:'profile'};
    const baseline = resting * profile.baselineFactor;
    // Recompute from the current sessions on every read; never accumulate old totals.
    return {mode:'auto',total:Math.round(baseline+active),baseline:Math.round(baseline),resting:Math.round(resting),active:Math.round(active),pending,workouts,profile,weight,method:VERSION};
  }

  function prepare(data, records, date) {
    const energy = resolve(data,records,date);
    if (energy.mode === 'manual') return {...data};
    const next = {...data,energyMode:'auto',tdee:energy.total,bmr:energy.resting};
    if (energy.profile) next.energyProfile = {...energy.profile};
    next.expenditureSnapshot = {method:VERSION,baselineCalories:energy.baseline,activeCalories:energy.active,pendingWorkouts:energy.pending.length,weight:energy.weight?.value??null,weightDate:energy.weight?.date??null};
    next.expenditureNote = 'Full-day estimate: Mifflin–St Jeor resting estimate × '+(energy.profile?.baselineFactor ?? 1.2)+' quiet-day planning factor, plus logged active exercise. Not calories burned so far.'+(energy.pending.length?' Some workout estimates are pending.':'');
    // Previous hand-entered bounds are not a validated confidence interval for this model.
    delete next.tdeeLow; delete next.tdeeHigh;
    return next;
  }

  root.DailyEnergy = Object.freeze({resolve,prepare,workout,profileFor,weightFor,sources:SOURCES,version:VERSION});
})(typeof window === 'undefined' ? globalThis : window);
