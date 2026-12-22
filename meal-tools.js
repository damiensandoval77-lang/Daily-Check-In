/* Compact meal shortcuts. Values remain tied to recorded portions and sources. */
(function (global) {
  'use strict';
  const KEYS = ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sodium'];
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const copy = value => JSON.parse(JSON.stringify(value));
  const number = value => value == null || value === '' || typeof value === 'boolean' || !Number.isFinite(Number(value)) || Number(value) < 0 ? null : Number(value);
  const fmt = value => number(value) == null ? '—' : Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const id = () => global.crypto?.randomUUID?.() || 'meal-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
  const mealsOf = data => Array.isArray(data?.meals) ? data.meals : [];
  const factorOf = item => number(item?.portionMultiplier) > 0 ? Number(item.portionMultiplier) : 1;
  const validFactor = factor => {
    const value = number(factor);
    if (value == null || value <= 0 || value > 100) throw Error('Enter a portion multiplier greater than 0 and no more than 100.');
    return value;
  };
  function baseOf(item) {
    const base = copy(item?.portionBase && typeof item.portionBase === 'object' ? item.portionBase : item);
    for (const key of ['portionBase', 'portionMultiplier', 'mealTemplateId', 'mealGroupId', 'mealEntryId', 'mealOperationId']) delete base[key];
    return base;
  }
  function setPortion(item, factor) {
    factor = validFactor(factor);
    if (!item || typeof item !== 'object') throw Error('Choose a recorded food first.');
    const base = baseOf(item), next = { ...copy(item), portionBase: base, portionMultiplier: factor };
    for (const key of KEYS) if (key in base || key in next) next[key] = number(base[key]) == null ? null : round(Number(base[key]) * factor);
    return next;
  }
  function multiplyPortion(item, factor) { return setPortion(item, factorOf(item) * validFactor(factor)); }
  function totals(items) {
    return Object.fromEntries(KEYS.map(key => [key, items.length && items.every(item => number(item[key]) != null) ? round(items.reduce((sum, item) => sum + Number(item[key]), 0)) : null]));
  }
  function summary(items) {
    const t = totals(items);
    return fmt(t.calories) + ' kcal · P ' + fmt(t.protein) + ' g · C ' + fmt(t.carbs) + ' g · F ' + fmt(t.fat) + ' g';
  }
  function portionText(item) {
    const f = factorOf(item);
    return f === 1 ? '' : fmt(f) + '× recorded portion';
  }
  function templateCandidates(records) {
    const latest = new Map();
    for (const record of Array.isArray(records) ? records : []) {
      for (const entry of Array.isArray(record?.data?.savedMeals) ? record.data.savedMeals : []) {
        if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.name !== 'string') continue;
        const time = Date.parse(entry.updatedAt || record.updated_at || record.entry_date) || 0;
        const prior = latest.get(entry.id);
        if (!prior || time >= prior.time) latest.set(entry.id, { value: copy(entry), time });
      }
    }
    return [...latest.values()].map(x => x.value);
  }
  function collectTemplates(records) {
    return templateCandidates(records).filter(x => !x.deletedAt && Array.isArray(x.items) && x.items.length).sort((a, b) => a.name.localeCompare(b.name));
  }
  function saveTemplate(data, indices, name, options = {}) {
    const foods = mealsOf(data), chosen = [...new Set(indices.map(Number))];
    name = String(name || '').trim();
    if (!name || name.length > 100) throw Error('Give this meal a name of 1–100 characters.');
    if (!chosen.length || chosen.some(index => !Number.isInteger(index) || index < 0 || index >= foods.length)) throw Error('Choose at least one food from this day.');
    const stamp = options.now || new Date().toISOString();
    const entry = { id: options.id || id(), name, updatedAt: stamp, sourceDate: options.date || '', items: chosen.map(index => copy(foods[index])) };
    const saved = (Array.isArray(data.savedMeals) ? data.savedMeals : []).filter(x => x.id !== entry.id);
    return { ...copy(data), savedMeals: [...saved, entry] };
  }
  function changedNutrition(data, meals, stamp) {
    const next = { ...copy(data), meals, status: 'In progress', nutritionEditedAt: stamp || new Date().toISOString(), nutritionReviewSnapshot: JSON.stringify(data.ratings || []) };
    delete next.finishedAt;
    return next;
  }
  function repeatTemplate(data, template, factor = 1, options = {}) {
    if (!Array.isArray(template?.items) || !template.items.length) throw Error('This saved meal has no foods.');
    const operationId = options.operationId || id();
    if (mealsOf(data).some(x => x.mealOperationId === operationId)) return copy(data);
    const added = template.items.map(item => ({ ...multiplyPortion(item, factor), mealTemplateId: template.id, mealGroupId: operationId, mealEntryId: id(), mealOperationId: operationId }));
    return changedNutrition(data, [...copy(mealsOf(data)), ...added], options.now);
  }
  function changePortion(data, index, factor, options = {}) {
    const meals = copy(mealsOf(data));
    if (!Number.isInteger(index) || !meals[index]) throw Error('That food is no longer in this day.');
    meals[index] = setPortion(meals[index], factor);
    return changedNutrition(data, meals, options.now);
  }
  function swapFood(data, index, replacements, factor = 1, options = {}) {
    const meals = copy(mealsOf(data));
    if (!Number.isInteger(index) || !meals[index]) throw Error('That food is no longer in this day.');
    if (!Array.isArray(replacements) || !replacements.length) throw Error('Choose a replacement food.');
    const operationId = options.operationId || id();
    if (meals.some(x => x.mealOperationId === operationId)) return copy(data);
    const added = replacements.map(item => ({ ...multiplyPortion(item, factor), mealGroupId: meals[index].mealGroupId || operationId, mealEntryId: id(), mealOperationId: operationId }));
    meals.splice(index, 1, ...added);
    return changedNutrition(data, meals, options.now);
  }
  function foodChoices(records) {
    const result = [], seen = new Set();
    const ordered = [...(Array.isArray(records) ? records : [])].sort((a, b) => String(b.entry_date).localeCompare(String(a.entry_date)));
    for (const record of ordered) for (const food of mealsOf(record.data)) {
      if (!food || typeof food.name !== 'string') continue;
      const signature = JSON.stringify([food.name, ...KEYS.map(key => food[key] ?? null), food.portionMultiplier ?? 1, food.source ?? '', food.assumptions ?? '', food.portion ?? '']);
      if (!seen.has(signature)) { seen.add(signature); result.push({ label: food.name + (portionText(food) ? ' · ' + portionText(food) : ''), item: copy(food), date: record.entry_date }); }
      if (result.length === 100) return result;
    }
    return result;
  }
  function sourceText(food) {
    const bits = [];
    for (const key of ['portion', 'portionDescription', 'source', 'assumptions']) {
      const value = food[key];
      if (typeof value === 'string' && value.trim() && !bits.includes(value.trim())) bits.push(value.trim());
    }
    if (portionText(food)) bits.unshift(portionText(food));
    return bits.join(' · ');
  }
  function render(data, records, date) {
    const meals = mealsOf(data), saved = collectTemplates(records).length;
    return '<div class="meal-tools" data-meal-date="' + esc(date) + '"><div class="meal-toolbar"><button type="button" data-meal-action="library">Saved meals' + (saved ? ' · ' + saved : '') + '</button><button type="button" data-meal-action="save-template"' + (meals.length ? '' : ' disabled') + '>Save a meal</button></div>' +
      (meals.length ? meals.map((item, index) => '<div class="line meal-line"><div class="row"><b>' + esc(item.name) + '</b><span>' + fmt(item.calories) + ' kcal</span></div><small>Protein ' + fmt(item.protein) + ' g · Carbs ' + fmt(item.carbs) + ' g · Fat ' + fmt(item.fat) + ' g</small>' +
        (sourceText(item) ? '<small class="meal-source">' + esc(sourceText(item)) + '</small>' : '') +
        '<details class="meal-actions" data-meal-disclosure="' + index + '"><summary>Adjust</summary><div class="meal-toolbar"><button type="button" data-meal-action="portion" data-meal-index="' + index + '">Change portion</button><button type="button" data-meal-action="swap" data-meal-index="' + index + '">Swap food</button></div></details></div>').join('') : '<p class="muted compact">Nothing logged yet. Add a saved meal to get started.</p>') + '</div>';
  }
  const bindings = new WeakMap();
  function bind(root, api) {
    if (!root?.addEventListener) return;
    if (bindings.has(root)) root.removeEventListener('click', bindings.get(root));
    const handler = event => {
      const button = event.target.closest('[data-meal-action]');
      if (!button || !root.contains(button) || button.disabled) return;
      const action = button.dataset.mealAction, date = api.getDate(), openedMeals = JSON.stringify(mealsOf(api.getData()));
      const checkCurrent = () => {
        if (api.getDate() !== date || JSON.stringify(mealsOf(api.getData())) !== openedMeals) throw Error('This day changed while you were editing. Close this panel and review the latest entry.');
      };
      function panel(title, body, setup) {
        const old = document.querySelector('#meal-panel');
        if (old) { old.close(); old.remove(); }
        const dialog = document.createElement('dialog');
        dialog.id = 'meal-panel'; dialog.className = 'meal-dialog'; dialog.setAttribute('aria-labelledby', 'meal-panel-title');
        dialog.innerHTML = '<div class="meal-dialog-heading"><h2 id="meal-panel-title">' + esc(title) + '</h2><button type="button" class="meal-close" aria-label="Close meal panel">Close</button></div><p class="meal-date muted">' + esc(date) + '</p>' + body + '<p id="meal-status" class="muted" role="status"></p><p id="meal-error" class="notice" role="alert"></p>';
        let busy = false;
        const close = () => { if (!busy) { dialog.close(); dialog.remove(); } };
        dialog.querySelector('.meal-close').onclick = close;
        dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
        dialog.addEventListener('close', () => dialog.remove());
        document.body.append(dialog); dialog.showModal();
        const commit = async (next, message, nutritionChanged, intent) => {
          if (busy) return;
          try {
            checkCurrent(); busy = true;
            dialog.setAttribute('aria-busy', 'true');
            dialog.querySelector('#meal-status').textContent = 'Saving…';
            dialog.querySelector('#meal-error').textContent = '';
            dialog.querySelectorAll('button,input,select').forEach(control => { control.disabled = true; });
            await api.commit(next, message, { nutritionChanged, expectedDate: date, expectedMeals: openedMeals, intent });
            busy = false; close();
          } catch (error) {
            busy = false;
            if (dialog.isConnected) {
              dialog.removeAttribute('aria-busy');
              dialog.querySelector('#meal-status').textContent = '';
              dialog.querySelectorAll('button,input,select').forEach(control => { control.disabled = Boolean(control.closest('[hidden]')); });
              dialog.querySelector('#meal-error').textContent = error.message || 'Could not save. Try again.';
            }
          }
        };
        const form = (selector, fn) => {
          dialog.querySelector(selector).onsubmit = event => {
            event.preventDefault(); if (busy) return;
            try {
              checkCurrent();
              const controls = new FormData(event.target);
              const intent = { owner: event.target, key: JSON.stringify([selector, [...controls]]) };
              fn(controls, (next, message, nutritionChanged) => commit(next, message, nutritionChanged, intent));
            }
            catch (error) { dialog.querySelector('#meal-error').textContent = error.message; }
          };
        };
        setup?.(dialog, form, commit);
        return dialog;
      }
      function previewItems(items) {
        return '<div class="meal-preview-list">' + items.map(item => '<div><b>' + esc(item.name) + '</b>' + (portionText(item) ? '<small>' + esc(portionText(item)) + '</small>' : '') + '<small>' + esc(summary([item])) + '</small></div>').join('') + '</div><p><b>' + esc(summary(items)) + '</b></p>';
      }
      const factorField = (value = 1, label = 'Portion multiplier') => '<label>' + label + '<input name="factor" type="number" inputmode="decimal" min="0.01" max="100" step="any" value="' + esc(value) + '" required></label>';
      function repeat(template) {
        const operationId = id();
        panel('Repeat ' + template.name, '<form id="meal-repeat-form"><p class="compact muted">1× repeats the saved portions. Review the foods below before adding them.</p>' + factorField() + '<div id="meal-preview">' + previewItems(template.items) + '</div><button type="submit" class="primary full">Add meal</button></form>', (dialog, form) => {
          dialog.querySelector('[name="factor"]').oninput = event => { try { dialog.querySelector('#meal-preview').innerHTML = previewItems(template.items.map(item => multiplyPortion(item, event.target.value))); } catch { dialog.querySelector('#meal-preview').textContent = 'Enter a valid portion multiplier.'; } };
          form('#meal-repeat-form', (fields, commit) => commit(repeatTemplate(api.getData(), template, fields.get('factor'), { operationId }), 'Meal added. Day is in progress.', true));
        });
      }
      if (action === 'library') {
        const templates = collectTemplates(api.getRecords());
        panel('Saved meals', templates.length ? '<div class="meal-library">' + templates.map(template => '<button type="button" data-repeat-template="' + esc(template.id) + '"><b>' + esc(template.name) + '</b><small>' + esc(summary(template.items)) + '</small><small>' + template.items.length + ' foods · Repeat meal</small></button>').join('') + '</div>' : '<p>No saved meals yet. Choose “Save a meal” beside your food log to pick the foods and portions to remember.</p>', dialog => {
          dialog.querySelectorAll('[data-repeat-template]').forEach(button => { button.onclick = () => repeat(templates.find(item => item.id === button.dataset.repeatTemplate)); });
        });
      } else if (action === 'save-template') {
        const foods = mealsOf(api.getData()), templateId = id();
        panel('Save a meal', '<form id="meal-save-form"><label>Meal name<input name="meal-name" maxlength="100" placeholder="My usual lunch" required></label><p class="compact muted">Choose the foods that belong together. Their recorded portions, values and source notes will be remembered.</p><div class="meal-pick-list">' + foods.map((item, index) => '<label class="meal-pick"><input type="checkbox" name="meal-item" value="' + index + '"><span><b>' + esc(item.name) + '</b><small>' + esc(summary([item])) + '</small></span></label>').join('') + '</div><div id="meal-preview" class="compact muted">Choose foods to see the meal total.</div><button type="submit" class="primary full">Save meal</button></form>', (dialog, form) => {
          dialog.querySelectorAll('[name="meal-item"]').forEach(box => { box.onchange = () => { const picked = [...dialog.querySelectorAll('[name="meal-item"]:checked')].map(input => foods[Number(input.value)]); dialog.querySelector('#meal-preview').textContent = picked.length ? summary(picked) : 'Choose foods to see the meal total.'; }; });
          form('#meal-save-form', (fields, commit) => commit(saveTemplate(api.getData(), fields.getAll('meal-item'), fields.get('meal-name'), { id: templateId, date }), 'Meal saved for next time.', false));
        });
      } else if (action === 'portion') {
        const index = Number(button.dataset.mealIndex), item = mealsOf(api.getData())[index];
        if (!item) return;
        panel('Change portion', '<form id="meal-portion-form"><p><b>' + esc(item.name) + '</b></p><p class="compact muted">1× means the original recorded portion. 0.5× is half; 2× is double. The original food description stays as your reference.</p>' + factorField(factorOf(item)) + '<div id="meal-preview">' + previewItems([item]) + '</div><button type="submit" class="primary full">Save portion</button></form>', (dialog, form) => {
          dialog.querySelector('[name="factor"]').oninput = event => { try { dialog.querySelector('#meal-preview').innerHTML = previewItems([setPortion(item, event.target.value)]); } catch { dialog.querySelector('#meal-preview').textContent = 'Enter a valid portion multiplier.'; } };
          form('#meal-portion-form', (fields, commit) => commit(changePortion(api.getData(), index, fields.get('factor')), 'Portion updated. Day is in progress.', true));
        });
      } else if (action === 'swap') {
        const index = Number(button.dataset.mealIndex), item = mealsOf(api.getData())[index];
        if (!item) return;
        const choices = [
          ...collectTemplates(api.getRecords()).map(template => ({ key: 'saved:' + template.id, label: template.name + ' · saved meal', items: template.items })),
          ...foodChoices(api.getRecords()).map((choice, index) => ({ key: 'food:' + index, label: choice.label + ' · ' + choice.date, items: [choice.item] })),
        ];
        const operationId = id();
        const fields = '<div id="meal-new-food" hidden><label>Food and portion<input name="new-name" maxlength="160" placeholder="Food name · whole package / measured amount"></label><p class="compact muted">Enter nutrition for that entire portion. Leave unknown values blank.</p><div class="meal-nutrient-fields">' + [['calories', 'Calories (kcal)'], ['protein', 'Protein (g)'], ['carbs', 'Carbs (g)'], ['fat', 'Fat (g)']].map(([key, label]) => '<label>' + label + '<input name="new-' + key + '" type="number" inputmode="decimal" min="0" step="any"></label>').join('') + '</div><label>Values from<select name="new-source"><option value="">Not specified</option><option value="Package label">Package label</option><option value="Estimate">Estimate</option></select></label></div>';
        panel('Swap food', '<form id="meal-swap-form"><p class="compact">Replacing <b>' + esc(item.name) + '</b> · ' + esc(summary([item])) + '</p><label>Replace with<select name="replacement" required><option value="">Choose a food or saved meal</option>' + choices.map(choice => '<option value="' + esc(choice.key) + '">' + esc(choice.label) + '</option>').join('') + '<option value="new">Enter a new food</option></select></label>' + fields + factorField() + '<div id="meal-preview" class="compact muted">Choose a replacement to preview it.</div><button type="submit" class="primary full">Replace food</button></form>', (dialog, form) => {
          const replacement = data => {
            if (data.get('replacement') === 'new') {
              const name = String(data.get('new-name') || '').trim();
              if (!name) throw Error('Enter the replacement food and portion.');
              const newItem = { name, source: String(data.get('new-source')) };
              for (const key of ['calories', 'protein', 'carbs', 'fat']) {
                const raw = data.get('new-' + key);
                if (raw !== '' && number(raw) == null) throw Error('Nutrition values must be zero or greater, or left blank.');
                newItem[key] = number(raw);
              }
              return [newItem];
            }
            const choice = choices.find(choice => choice.key === data.get('replacement'));
            if (!choice) throw Error('Choose a replacement first.');
            return choice.items;
          };
          const update = () => {
            const custom = dialog.querySelector('#meal-new-food'), isNew = dialog.querySelector('[name="replacement"]').value === 'new';
            custom.hidden = !isNew;
            custom.querySelectorAll('input,select').forEach(control => { control.disabled = !isNew; });
            const data = new FormData(dialog.querySelector('form'));
            try { dialog.querySelector('#meal-preview').innerHTML = previewItems(replacement(data).map(item => multiplyPortion(item, data.get('factor')))); }
            catch { dialog.querySelector('#meal-preview').textContent = data.get('replacement') === 'new' ? 'Enter the food details to preview the replacement.' : 'Choose a replacement and portion to preview it.'; }
          };
          dialog.querySelectorAll('select,input').forEach(control => control.addEventListener('input', update));
          update();
          form('#meal-swap-form', (fields, commit) => commit(swapFood(api.getData(), index, replacement(fields), fields.get('factor'), { operationId }), 'Food replaced. Day is in progress.', true));
        });
      }
    };
    bindings.set(root, handler); root.addEventListener('click', handler);
  }
  global.DailyMeals = Object.freeze({ render, bind, collectTemplates, saveTemplate, repeatTemplate, changePortion, swapFood, setPortion, multiplyPortion, totals, foodChoices });
})(globalThis);
