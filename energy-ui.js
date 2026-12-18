(function(root){
  'use strict';
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number=value=>value==null||value===''?null:Number.isFinite(Number(value))?Number(value):null;
  const fmt=value=>value==null?'—':Math.round(value).toLocaleString();
  function summary(data,records,date){
    const e=DailyEnergy.resolve(data,records,date);
    if(e.mode==='manual')return '<p class="compact muted" id="energy-summary">Saved full-day estimate · manual. Change to automatic in Edit entry.</p>';
    const heading=e.total==null?'Set up your burn estimate':fmt(e.baseline)+' baseline + '+fmt(e.active)+' logged activity'+(e.pending.length?' · '+e.pending.length+' pending':'');
    const weight=e.weight?(e.weight.carried?'Using last weight: ':'Using weight: ')+e.weight.value+' lb'+(e.weight.carried?' from '+e.weight.date:'')+'.':'Add a weigh-in to start your estimate.';
    const sessions=e.workouts.map((item,index)=>'<div class="line"><div class="row"><span><b>'+esc(item.label)+'</b><br><small>'+(item.active==null?'Burn pending':fmt(item.active)+' active kcal (est.)')+'</small></span><button type="button" data-edit-workout="'+index+'" aria-label="Edit '+esc(item.label)+'">Edit</button></div><p class="compact muted">'+esc(item.reason)+'</p></div>').join('');
    return (e.weight?.carried?'<p class="compact muted energy-weight-source">Using last weight: '+esc(e.weight.value)+' lb · '+esc(e.weight.date)+'</p>':'')+'<details class="dashdetail" data-view-detail="energy"><summary id="energy-summary">'+esc(heading)+'</summary><p class="compact muted">Full-day forecast, not calories burned so far. '+esc(weight)+'</p><p class="compact muted">'+(e.profile?fmt(e.resting)+' resting calories × '+e.profile.baselineFactor+' quiet-day factor. The factor is a planning assumption.':'Add age, height and equation setting in Edit entry.')+' Activity estimates exclude the standard resting component; actual expenditure varies.</p>'+sessions+'<div class="study-links compact">'+DailyEnergy.sources.map(s=>'<a href="'+s.url+'" target="_blank" rel="noopener noreferrer">'+esc(s.title)+'</a>').join(' · ')+'</div></details>';
  }
  function settings(data,records,date){
    const e=DailyEnergy.resolve(data,records,date),p=e.profile||{};
    return '<details class="dashdetail"><summary>Burn estimate settings</summary><label>Estimate mode<select name="energyMode"><option value="auto" '+(e.mode==='auto'?'selected':'')+'>Automatic: baseline + workouts</option><option value="manual" '+(e.mode==='manual'?'selected':'')+'>Manual full-day total</option></select></label><div id="energy-manual" '+(e.mode==='auto'?'hidden':'')+'><label>Full-day burn (kcal)<input name="manualTdee" type="number" min="0" step="any" value="'+esc(data.tdee??'')+'"></label><p class="compact muted">A manual total already includes the day’s activity. Workouts will not be added again.</p></div><div id="energy-profile" '+(e.mode==='manual'?'hidden':'')+'><div class="grid"><label>Age<input name="energyAge" type="number" min="19" max="120" step="1" value="'+esc(p.age??'')+'"></label><label>Height (inches)<input name="energyHeight" type="number" min="36" max="100" step="any" value="'+esc(p.heightIn??'')+'"></label></div><label>Mifflin equation setting<select name="energySex"><option value="">Choose</option><option value="male" '+(p.sex==='male'?'selected':'')+'>Male</option><option value="female" '+(p.sex==='female'?'selected':'')+'>Female</option></select></label><p class="compact muted">Uses your current or most recent weight and a '+esc(p.baselineFactor??1.2)+' quiet-day planning factor. Profile settings carry forward to new days.</p></div></details>';
  }
  function bindSettings(form){
    const mode=form.querySelector('[name="energyMode"]');
    mode.onchange=()=>{form.querySelector('#energy-manual').hidden=mode.value!=='manual';form.querySelector('#energy-profile').hidden=mode.value!=='auto';};
  }
  function readSettings(form,data,date){
    const values=new FormData(form),mode=values.get('energyMode');data.energyMode=mode;
    if(mode==='manual'){
      const value=number(values.get('manualTdee'));
      if(value==null||value<0)throw Error('Enter a valid full-day burn estimate, or choose automatic.');
      data.tdee=value;delete data.expenditureSnapshot;return data;
    }
    const age=number(values.get('energyAge')),heightIn=number(values.get('energyHeight')),sex=values.get('energySex');
    if(age!=null||heightIn!=null||sex){
      if(age==null||age<19||age>120||heightIn==null||heightIn<36||heightIn>100||!['male','female'].includes(sex))throw Error('Add a valid age, height and equation setting for the burn estimate.');
      data.energyProfile={...(data.energyProfile||{}),age,heightIn,sex,baselineFactor:data.energyProfile?.baselineFactor??1.2,asOf:date};data.heightIn=heightIn;
    }
    return data;
  }
  function bind(container,context){
    const add=container.querySelector('#add-workout');if(add)add.onclick=()=>open(context);
    container.querySelectorAll('[data-edit-workout]').forEach(button=>button.onclick=()=>open(context,Number(button.dataset.editWorkout)));
  }
  function open(context,editIndex=null){
    if(document.querySelector('#workout-panel'))return;
    const snapshot=JSON.parse(JSON.stringify(context.getData())),date=context.getDate(),cardio=Array.isArray(snapshot.cardio)?snapshot.cardio:[];
    const strengthEdit=editIndex!=null&&editIndex>=cardio.length,existing=editIndex==null?{}:strengthEdit?(snapshot.strengthSession||{}):cardio[editIndex];
    let kind=existing.kind||(strengthEdit?'strength':'');
    if(!['treadmill-walk','basketball','strength'].includes(kind))kind=editIndex==null?'treadmill-walk':'active';
    const dialog=document.createElement('dialog');dialog.id='workout-panel';dialog.className='finish-dialog';dialog.setAttribute('aria-labelledby','workout-title');
    dialog.innerHTML='<h2 id="workout-title">'+(editIndex==null?'Log workout':'Edit workout')+'</h2><form id="workout-form"><label>Workout<select name="kind"><option value="treadmill-walk">Treadmill walking</option><option value="basketball">Basketball</option><option value="strength">Strength session</option><option value="active">Enter active calories</option></select></label><label id="workout-name-field">Workout name<input name="name" maxlength="100" value="'+esc(existing.name||'')+'"></label><label>Session duration (minutes)<input name="minutes" type="number" min="1" max="1440" step="any" value="'+esc(existing.minutes??'')+'"></label><div id="walking-fields" class="grid"><label>Speed (mph)<input name="speedMph" type="number" min="1.9" max="3.7" step="any" value="'+esc(existing.speedMph??'')+'"></label><label>Incline (%)<input name="inclinePercent" type="number" min="0" max="20" step="any" value="'+esc(existing.inclinePercent??'')+'"></label></div><label id="basketball-field">Basketball type<select name="basketballIntensity"><option value="">Choose</option><option value="shooting">Shooting baskets</option><option value="non-game">Casual / non-game</option><option value="general">General basketball</option><option value="game">Playing a game</option><option value="drills">Drills / practice</option></select></label><label id="strength-field">Strength effort<select name="strengthIntensity"><option value="">Choose</option><option value="moderate">Standard lifting with rests</option><option value="vigorous">Vigorous lifting</option><option value="circuit">Circuit / supersets</option></select></label><label id="active-field">Active calories (excludes resting burn)<input name="activeCalories" type="number" min="0" step="any" value="'+esc(existing.activeCalories??'')+'"></label><p class="compact muted" id="workout-help"></p><p class="notice" id="workout-error" role="alert"></p><div class="day-actions"><button type="button" id="cancel-workout">Cancel</button>'+(editIndex!=null?'<button type="button" id="remove-workout">Remove</button>':'')+'<button type="submit" class="primary">Save workout</button></div></form>';
    const form=dialog.querySelector('form'),control=name=>form.elements.namedItem(name);
    control('kind').value=kind;control('basketballIntensity').value=existing.intensity||'';control('strengthIntensity').value=existing.intensity||'';
    if(strengthEdit)control('kind').disabled=true;
    if(editIndex!=null&&!strengthEdit)control('kind').querySelector('option[value="strength"]').disabled=true;
    function updateFields(){
      const value=control('kind').value;
      [['#walking-fields','treadmill-walk'],['#basketball-field','basketball'],['#strength-field','strength'],['#active-field','active'],['#workout-name-field','active']].forEach(([selector,type])=>{dialog.querySelector(selector).hidden=value!==type;dialog.querySelector(selector).querySelectorAll('input,select').forEach(el=>el.disabled=value!==type);});
      dialog.querySelector('#workout-help').textContent=value==='strength'?'Use the whole lifting session including normal rests. One session estimate covers your logged sets; saving it replaces the existing session estimate.':value==='active'?'Enter the workout’s active calories. A machine’s total calories may include resting energy. Duration is optional for an active reading.':'Duration and workout settings update the full-day estimate. Missing details leave this workout’s burn pending.';
    }
    control('kind').onchange=updateFields;updateFields();
    let busy=false;const close=()=>{if(!busy){dialog.close();dialog.remove();}};
    dialog.querySelector('#cancel-workout').onclick=close;
    dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();
    async function commit(next){
      busy=true;dialog.querySelectorAll('button').forEach(button=>button.disabled=true);
      next.status='In progress';delete next.finishedAt;
      try{await context.commit(next,'Workout saved. Burn estimate updated.',{expectedDate:date,expectedData:snapshot});busy=false;close();}
      catch(error){busy=false;dialog.querySelectorAll('button').forEach(button=>button.disabled=false);dialog.querySelector('#workout-error').textContent=error.message;}
    }
    form.onsubmit=async event=>{
      event.preventDefault();if(busy)return;
      const value=control('kind').value,minutes=number(control('minutes').value),item={...existing,kind:value,minutes};
      delete item.activeCalories;delete item.grossCalories;delete item.met;delete item.intensity;delete item.speedMph;delete item.inclinePercent;
      if(minutes!=null&&(minutes<=0||minutes>1440)){dialog.querySelector('#workout-error').textContent='Enter a valid session duration.';return;}
      if(value==='treadmill-walk'){item.name='Treadmill walking';item.speedMph=number(control('speedMph').value);item.inclinePercent=number(control('inclinePercent').value);item.details=(item.speedMph??'Speed pending')+' mph · '+(item.inclinePercent??'Incline pending')+'% incline';}
      else if(value==='basketball'){item.name='Basketball';item.intensity=control('basketballIntensity').value;item.details=control('basketballIntensity').selectedOptions[0]?.text||'Effort pending';}
      else if(value==='strength'){item.name='Strength session';item.intensity=control('strengthIntensity').value;}
      else{item.name=control('name').value.trim()||'Workout';item.activeCalories=number(control('activeCalories').value);if(item.activeCalories==null||item.activeCalories<0){dialog.querySelector('#workout-error').textContent='Enter active calories for this workout.';return;}}
      const next={...snapshot};
      if(value==='strength')next.strengthSession=item;
      else{next.cardio=[...cardio];if(editIndex==null)next.cardio.push(item);else next.cardio[editIndex]=item;}
      await commit(next);
    };
    const remove=dialog.querySelector('#remove-workout');if(remove)remove.onclick=async()=>{if(busy||!confirm('Remove this workout entry?'))return;const next={...snapshot};if(strengthEdit){delete next.strengthSession;}else next.cardio=cardio.filter((_,i)=>i!==editIndex);await commit(next);};
  }
  root.DailyEnergyUI=Object.freeze({summary,settings,bindSettings,readSettings,bind});
})(window);
