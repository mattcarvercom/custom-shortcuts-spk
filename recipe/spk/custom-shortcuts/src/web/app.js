'use strict';
(function () {
  var BASE = location.pathname.replace(/[^/]*$/, '');               // /custom-shortcuts/
  var SIZES = [16, 24, 32, 48, 64, 72, 256];
  var hash = new URLSearchParams(location.hash.slice(1));
  var token = hash.get('t') || '';
  var notice = hash.get('n');
  if (token) history.replaceState(null, '', location.pathname);       // keep the token out of the address bar
  var $ = function (id) { return document.getElementById(id); };
  var state = { items: [], editing: null, icons: null, iconTouched: false, selected: {}, pending: 0, settings: {}, importFile: null, rules: null };

  function h(tag, props) {
    var el = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) { if (k === 'text') el.textContent = props[k]; else el.setAttribute(k, props[k]); });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]);
    return el;
  }
  function say(msg, isError) { var s = $('status'); s.hidden = !msg; s.textContent = msg || ''; s.className = isError ? 'error' : ''; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function api(method, path, body) {
    var opts = { method: method, headers: { 'X-SYNO-TOKEN': token }, credentials: 'same-origin' };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(BASE + 'api/' + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }

  // ---- the DSM menu: changes are saved at once, the menu itself is rebuilt in one step ------------------------------
  // DSM only rebuilds its main menu when a package restarts, and the restart closes this window. So saving a change
  // never restarts anything: it just raises the "not in the menu yet" notice, and the Update menu button restarts the
  // package once for the whole batch. The DSM window around this page does the restart.
  function applyMenu() {
    if (window.parent === window) { return Promise.resolve(true); }       // opened on its own: nothing to ask
    return new Promise(function (resolve) {
      var done = false, timer;
      function finish(ok) { if (done) { return; } done = true; clearTimeout(timer); window.removeEventListener('message', onMsg); resolve(ok); }
      function onMsg(ev) { if (ev.source === window.parent && ev.origin === location.origin && ev.data && ev.data.type === 'custom-shortcuts:applied') { finish(ev.data.ok !== false); } }
      window.addEventListener('message', onMsg);
      timer = setTimeout(function () { finish(false); }, 90000);
      window.parent.postMessage({ type: 'custom-shortcuts:apply' }, location.origin);
    });
  }
  function showPending(n, fresh) {
    state.pending = n;
    $('pending').hidden = n === 0;
    $('pendingText').textContent = plural(n, 'change is', 'changes are') + ' saved but not in the DSM menu yet.';
    if (window.parent !== window) { try { window.parent.postMessage({ type: 'custom-shortcuts:pending', pending: n, fresh: fresh || [] }, location.origin); } catch (e) { /* no parent */ } }
  }
  function refreshPending() { return api('GET', 'menu').then(function (m) { showPending(m.pending, m.fresh); }).catch(function () {}); }
  $('applyMenu').onclick = function () {
    enable(false); say('Updating the DSM menu…');
    applyMenu().then(function (ok) {
      enable(true);
      return load().then(refreshPending).catch(function () {}).then(function () {
        if (ok) { say('The menu is updated. Reload the DSM page to see it in the main menu.'); }
        else { say('The menu could not be updated automatically: restart Custom Shortcuts in Package Center, then reload the DSM page.', true); }
      });
    });
  };
  // after a stored change: refresh the list and the "not in the menu yet" notice
  function afterChange(done) {
    return load().then(refreshPending).then(function () { say(done); });
  }

  var CONTROLS = ['add', 'export', 'import', 'proxy', 'settings', 'filter', 'checkNow', 'showAll', 'hideAll'];
  function enable(on) { CONTROLS.forEach(function (id) { $(id).disabled = !on; }); $('applyMenu').disabled = !on; }

  // ---- the list -------------------------------------------------------------------------------------------------------
  function selectedIds() { return state.items.filter(function (it) { return state.selected[it.id]; }).map(function (it) { return it.id; }); }
  function renderSelection() {
    var ids = selectedIds(); $('selbar').hidden = ids.length === 0;
    $('selCount').textContent = plural(ids.length, 'shortcut', 'shortcuts') + ' selected';
  }
  function render() {
    var ul = $('list'); ul.textContent = '';
    var total = state.items.length, needle = $('filter').value.trim().toLowerCase();
    var onlyOutside = state.rules && $('proxyFilter').checked;
    var shown = state.items.filter(function (it) {
      if (onlyOutside && proxyRule(it)) return false;
      return !needle || (it.title + '\n' + it.url + '\n' + it.comment).toLowerCase().indexOf(needle) !== -1;
    });
    $('count').textContent = total === 0 ? '' : (needle || onlyOutside) ? shown.length + ' of ' + total + ' shortcuts' : total + (total === 1 ? ' shortcut' : ' shortcuts');
    shown.forEach(function (it) {
      var icon = it.icon ? h('img', { src: it.icon, alt: '' }) : h('div', { 'class': 'noicon' });
      var pick = h('input', { type: 'checkbox', 'class': 'pick', 'aria-label': 'Select ' + it.title });
      pick.checked = !!state.selected[it.id];
      pick.onchange = function () { if (pick.checked) state.selected[it.id] = true; else delete state.selected[it.id]; renderSelection(); };
      var vis = h('button', { type: 'button', text: it.hidden || it.autoHidden ? 'Show' : 'Hide', title: it.hidden || it.autoHidden ? 'Put this shortcut back in the menu.' : 'Take this shortcut out of the menu without deleting it.' });
      var edit = h('button', { type: 'button', text: 'Edit' }), clone = h('button', { type: 'button', text: 'Clone', title: 'Start a new shortcut from a copy of this one.' });
      var exp = h('button', { type: 'button', text: 'Export', title: 'Save just this shortcut, with its icon, to a file you can share.' });
      var del = h('button', { type: 'button', 'class': 'danger', text: 'Delete' });
      vis.onclick = function () { setHidden([it.id], !(it.hidden || it.autoHidden)); };
      edit.onclick = function () { openEditor(it); };
      clone.onclick = function () { openClone(it); };
      exp.onclick = function () { exportIds([it.id], false); };
      del.onclick = function () { remove(it); };
      var name = h('div', { 'class': 'name' }, statusDot(it), document.createTextNode(it.title), h('span', { 'class': 'badge', text: it.audience === 'everyone' ? 'Everyone' : 'Administrators' }));
      if (it.hidden) name.appendChild(h('span', { 'class': 'badge', text: 'Hidden' }));
      if (it.autoHidden) name.appendChild(h('span', { 'class': 'badge warnb', text: 'Hidden: target not answering' }));
      if (state.rules && !proxyRule(it)) name.appendChild(h('span', { 'class': 'badge', text: 'Not behind the DSM proxy', title: 'No DSM reverse proxy rule publishes this address.' }));
      ul.appendChild(h('li', { 'class': 'item' + (it.hidden || it.autoHidden ? ' hidden' : '') }, pick, icon,
        h('div', { 'class': 'text' }, name, h('div', { 'class': 'meta', text: (it.comment ? it.comment + ' · ' : '') + it.url + (state.rules && proxyRule(it) ? ' · proxy rule: ' + proxyRule(it).description : '') })),
        h('div', { 'class': 'btns' }, vis, edit, clone, exp, del)));
    });
    $('empty').hidden = total > 0;
    $('nomatch').hidden = total === 0 || shown.length > 0;
    renderSelection();
  }
  function load() {
    return api('GET', 'shortcuts').then(function (list) {
      state.items = list;
      var keep = {}; list.forEach(function (it) { if (state.selected[it.id]) keep[it.id] = true; }); state.selected = keep;   // forget deleted ones
      render();
    });
  }

  // ---- is anything answering? -----------------------------------------------------------------------------------------
  function ago(ms) { var s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago'; }
  function statusDot(it) {
    var st = it.status;
    var tip = !st ? 'Not checked yet. Use Check now.' : st.state === 'up' ? 'Answering' + (st.code ? ' (HTTP ' + st.code + ')' : '') + ', checked ' + ago(st.at) + '.' : 'Not answering (' + (st.reason || 'no reason given') + '), checked ' + ago(st.at) + '.';
    return h('span', { 'class': 'dot ' + (!st ? 'unk' : st.state), title: tip, role: 'img', 'aria-label': tip });
  }
  $('checkNow').onclick = function () {
    enable(false); say('Checking ' + plural(state.items.length, 'address', 'addresses') + '…');
    api('POST', 'check', {}).then(function () { return load(); }).then(function () {
      var down = state.items.filter(function (it) { return it.status && it.status.state === 'down'; }).length;
      say(down ? plural(down, 'address is', 'addresses are') + ' not answering.' : 'Every address answered.', down > 0);
    }).catch(function (e) { say(e.message, true); }).then(function () { enable(true); });
  };
  // while the background check runs, keep the dots fresh
  setInterval(function () { if (state.settings.monitor && !document.hidden && !$('editor').open) load().catch(function () {}); }, 30000);

  // ---- reverse proxy rules ---------------------------------------------------------------------------------------------
  function hostOf(url) { try { var u = new URL(url); return { scheme: u.protocol.replace(':', ''), host: u.hostname.toLowerCase(), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) }; } catch (e) { return null; } }
  function proxyRule(it) {
    var a = hostOf(it.url); if (!a || !state.rules) return null;
    return state.rules.filter(function (r) { return r.scheme === a.scheme && r.host === a.host && r.port === a.port; })[0] || null;
  }
  function loadRules() {
    return api('GET', 'proxy').then(function (r) { state.rules = r.rules; $('proxyFilterWrap').hidden = false; render(); }).catch(function () { state.rules = null; $('proxyFilterWrap').hidden = true; });
  }
  $('proxyFilter').onchange = render;
  function titleFromRule(r) { var t = String(r.description || '').replace(/\s+/g, ' ').trim(); t = t ? t.charAt(0).toUpperCase() + t.slice(1) : r.host; return Rules.title(t) ? r.host.slice(0, 60) : t; }
  function colorFor(text) { var n = 0; for (var i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) >>> 0; return 'hsl(' + (n % 360) + ',55%,42%)'; }
  function masterFromDataUrl(src) {
    return new Promise(function (ok, no) { var img = new Image(); img.onload = function () { try { ok({ master: masterFromImage(img), size: Math.max(img.naturalWidth || 0, img.naturalHeight || 0) }); } catch (e) { no(e); } }; img.onerror = function () { no(new Error('unreadable image')); }; img.src = src; });
  }
  $('proxy').onclick = function () {
    $('proxyError').hidden = true; $('proxyProgress').textContent = '';
    api('GET', 'proxy').then(function (r) {
      state.rules = r.rules; $('proxyFilterWrap').hidden = false; render();
      var known = {}; state.items.forEach(function (it) { var a = hostOf(it.url); if (a) known[a.scheme + '|' + a.host + '|' + a.port] = true; });
      var fresh = r.rules.filter(function (x) { return !known[x.scheme + '|' + x.host + '|' + x.port]; });
      var box = $('proxyList'); box.textContent = '';
      if (!fresh.length) { box.appendChild(h('span', { 'class': 'none', text: r.rules.length ? 'Every proxy rule already has a shortcut.' : 'DSM has no reverse proxy rules.' })); }
      fresh.forEach(function (x, i) {
        var cb = h('input', { type: 'checkbox', 'data-i': String(i) }); cb.checked = true; cb.onchange = function () { $('proxyGo').disabled = !box.querySelector('input:checked'); };
        box.appendChild(h('label', { 'class': 'check' }, cb, h('span', {}, document.createTextNode(titleFromRule(x)), h('small', { text: x.url }))));
      });
      state.freshRules = fresh;
      $('proxyGo').disabled = fresh.length === 0;
      $('proxyDlg').showModal();
    }).catch(function (e) { say(e.message, true); });
  };
  $('proxyCancel').onclick = function () { $('proxyDlg').close(); };
  $('proxyForm').onsubmit = function (ev) {
    ev.preventDefault();
    var picked = [].slice.call($('proxyList').querySelectorAll('input:checked')).map(function (c) { return state.freshRules[Number(c.getAttribute('data-i'))]; });
    if (!picked.length) return;
    var fetchIt = $('proxyFetch').checked, out = [];
    $('proxyGo').disabled = true; $('proxyError').hidden = true;
    picked.reduce(function (chain, rule, i) {
      return chain.then(function () {
        $('proxyProgress').textContent = (fetchIt ? 'Reading ' : 'Preparing ') + (i + 1) + ' of ' + picked.length + '…';
        var sc = { title: titleFromRule(rule), comment: '', url: rule.url, audience: 'admins' };
        var tile = function () { sc.icons = sizedFrom(masterFromTile(Array.from(sc.title)[0] || '?', colorFor(rule.host))); };
        if (!fetchIt) { tile(); out.push(sc); return; }
        return api('POST', 'fetch', { url: rule.url }).then(function (f) {
          if (f.title && !Rules.title(f.title)) sc.title = f.title;
          if (f.comment && !Rules.comment(f.comment)) sc.comment = f.comment;
          return f.icon ? masterFromDataUrl(f.icon.dataUrl).then(function (m) { sc.icons = sizedFrom(m.master); }, tile) : tile();
        }).catch(tile).then(function () { out.push(sc); });
      });
    }, Promise.resolve()).then(function () {
      return api('POST', 'import', { format: 'custom-shortcuts', schemaVersion: 2, mode: 'add', shortcuts: out });
    }).then(function (r) {
      $('proxyDlg').close(); return afterChange('Added ' + plural(r.new.length, 'shortcut', 'shortcuts') + ' from the reverse proxy rules.');
    }).catch(function (e) { $('proxyError').hidden = false; $('proxyError').textContent = e.message; $('proxyGo').disabled = false; });
  };

  // ---- fetch title, comment and icon from the address (one button press, suggestions only) -------------------
  var suggestion = null;
  function fetchMessage(t, isErr) { $('fetchMsg').textContent = t || ''; $('fetchMsg').className = 'hint small' + (isErr ? ' error' : ''); }
  $('fetchBtn').onclick = function () {
    var u = $('fUrl').value.trim();
    if (Rules.url(u)) { fetchMessage('Type a valid address first.', true); return; }
    $('fetchBtn').disabled = true; $('fetchBox').hidden = true; fetchMessage('Reading ' + u + '…');
    api('POST', 'fetch', { url: u }).then(function (f) {
      var iconP = f.icon ? masterFromDataUrl(f.icon.dataUrl).catch(function () { return null; }) : Promise.resolve(null);
      return iconP.then(function (m) {
        suggestion = { title: f.title, comment: f.comment, icon: m };
        if (!f.title && !f.comment && !m) { fetchMessage((f.notes && f.notes.join(' ')) || 'Nothing useful was found at this address.'); return; }
        fetchMessage((f.notes || []).join(' '));
        $('sugTitle').textContent = f.title || '(none found)'; $('sugComment').textContent = f.comment || '(none found)';
        $('useTitle').disabled = !f.title; $('useTitle').checked = !!f.title && !$('fTitle').value.trim();
        $('useComment').disabled = !f.comment; $('useComment').checked = !!f.comment && !$('fComment').value.trim();
        $('useIcon').disabled = !m; $('useIcon').checked = !!m && !state.iconTouched && !(state.editing && state.editing.icon);
        $('sugIconNote').textContent = m ? '(' + (f.icon.source || 'found') + (m.size ? ', ' + m.size + ' px' : '') + (m.size && m.size < 256 ? ' — small, may look soft' : '') + ')' : '(none found)';
        var c = $('fetchIcon').getContext('2d'); c.clearRect(0, 0, 48, 48); if (m) c.drawImage(m.master, 0, 0, 48, 48);
        $('fetchBox').hidden = false;
      });
    }).catch(function (e) { fetchMessage(e.message, true); }).then(function () { $('fetchBtn').disabled = false; });
  };
  $('fetchDismiss').onclick = function () { $('fetchBox').hidden = true; suggestion = null; };
  $('fetchApply').onclick = function () {
    if (!suggestion) return;
    if ($('useTitle').checked && suggestion.title) { $('fTitle').value = suggestion.title; $('fTitle').dataset.touched = '1'; }
    if ($('useComment').checked && suggestion.comment) { $('fComment').value = suggestion.comment; }
    if ($('useIcon').checked && suggestion.icon) { setIcons(suggestion.icon.master, suggestion.icon.size); }
    $('fetchBox').hidden = true; suggestion = null; fetchMessage(''); validateForm(false);
  };

  // ---- show / hide ----------------------------------------------------------------------------------------------------
  function setHidden(ids, hidden) {
    var call = ids.length === 1 ? api('PATCH', 'shortcuts/' + ids[0], { hidden: hidden }) : api('POST', 'visibility', { hidden: hidden, ids: ids });
    return call.then(function () { return afterChange(hidden ? 'Hidden from the menu.' : 'Back in the menu.'); }).catch(function (e) { say(e.message, true); });
  }
  $('hideAll').onclick = function () {
    if (!state.items.length) return;
    if (!window.confirm('Hide all ' + state.items.length + ' shortcuts from the menu? Nothing is deleted; Show all brings them back.')) return;
    api('POST', 'visibility', { hidden: true }).then(function () { return afterChange('All shortcuts hidden.'); }).catch(function (e) { say(e.message, true); });
  };
  $('showAll').onclick = function () {
    api('POST', 'visibility', { hidden: false }).then(function () { return afterChange('All shortcuts shown.'); }).catch(function (e) { say(e.message, true); });
  };
  $('selHide').onclick = function () { setHidden(selectedIds(), true); };
  $('selShow').onclick = function () { setHidden(selectedIds(), false); };
  $('selClear').onclick = function () { state.selected = {}; render(); };

  // ---- settings -------------------------------------------------------------------------------------------------------
  var SETTING_BOXES = { enabled: 'sEnabled', mark: 'sMark', monitor: 'sMonitor', autohide: 'sAutohide', desktop: 'sDesktop' };
  function loadSettings() {
    return api('GET', 'settings').then(function (s) { state.settings = s; Object.keys(SETTING_BOXES).forEach(function (k) { $(SETTING_BOXES[k]).checked = !!s[k]; }); });
  }
  $('settings').onclick = function () { $('settingsDlg').showModal(); };
  Object.keys(SETTING_BOXES).forEach(function (k) {
    $(SETTING_BOXES[k]).onchange = function () {
      var body = {}; body[k] = this.checked;
      api('PUT', 'settings', body).then(function (s) { state.settings = s; return afterChange('Setting saved.'); }).catch(function (e) { say(e.message, true); return loadSettings(); });
    };
  });

  // ---- icons: everything is drawn in the browser, the server only stores PNGs ----------------------------------
  function canvasFor(size) { var c = document.createElement('canvas'); c.width = c.height = size; return c; }
  function sizedFrom(master) {
    var out = {};
    SIZES.forEach(function (s) {
      var c = canvasFor(s), x = c.getContext('2d');
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(master, 0, 0, s, s);
      out[String(s)] = c.toDataURL('image/png');
    });
    return out;
  }
  function masterFromImage(img) {
    var c = canvasFor(256), x = c.getContext('2d');
    var iw = img.naturalWidth || img.width || 256, ih = img.naturalHeight || img.height || 256;
    var r = Math.min(256 / iw, 256 / ih) || 1;
    var w = iw * r, hgt = ih * r;
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, (256 - w) / 2, (256 - hgt) / 2, w, hgt);
    return c;
  }
  function masterFromTile(letter, color) {
    var c = canvasFor(256), x = c.getContext('2d');
    x.fillStyle = color; x.beginPath();
    if (x.roundRect) x.roundRect(0, 0, 256, 256, 56); else x.rect(0, 0, 256, 256);
    x.fill();
    x.fillStyle = '#fff'; x.font = '600 150px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText((letter || '?').toUpperCase(), 128, 138);
    return c;
  }
  function setIcons(master, sourceSize) {
    state.icons = sizedFrom(master); state.iconTouched = true;
    var p = $('preview').getContext('2d'); p.clearRect(0, 0, 64, 64); p.drawImage(master, 0, 0, 64, 64);
    // a source smaller than the biggest menu icon is stretched: say so instead of silently making it soft
    $('iconNote').textContent = sourceSize && sourceSize < 256
      ? 'This image is only ' + sourceSize + ' pixels wide, so the largest menu icons will look soft. A bigger image looks better.'
      : 'Square images work best. They are resized in your browser.';
  }
  function firstLetter() { var t = $('fTitle').value.trim(); return t ? Array.from(t)[0] : '?'; }
  function useImageSource(src, onFail) {
    var img = new Image();
    img.onload = function () { try { setIcons(masterFromImage(img), Math.max(img.naturalWidth || 0, img.naturalHeight || 0)); } catch (e) { onFail('Could not use that image.'); } };
    img.onerror = function () { onFail('That is not an image the browser can read.'); };
    img.src = src;
  }
  function useImageBlob(file) {
    if (!/^image\//.test(file.type)) { formError('That is not an image.'); return; }
    if (file.size > 8 * 1024 * 1024) { formError('That image is too large (over 8 MB).'); return; }
    var fr = new FileReader();
    fr.onload = function () { formError(''); useImageSource(fr.result, formError); };
    fr.readAsDataURL(file);
  }
  $('pick').onclick = function () { $('iconFile').click(); };
  $('iconFile').onchange = function () { var f = this.files[0]; this.value = ''; if (f) useImageBlob(f); };
  $('tile').onclick = function () { setIcons(masterFromTile(firstLetter(), $('fColor').value)); };
  // paste an image from the clipboard (focus the paste box and press Ctrl+V), or drop an image file on it
  function fromClipboard(ev, strict) {
    var items = (ev.clipboardData && ev.clipboardData.items) || [], file = null;
    for (var i = 0; i < items.length; i++) if (items[i].kind === 'file' && /^image\//.test(items[i].type)) { file = items[i].getAsFile(); break; }
    if (file) { ev.preventDefault(); useImageBlob(file); }
    else if (strict) { ev.preventDefault(); formError('The clipboard has no image. Copy an image first (for example Copy Image in a browser).'); }
  }
  $('pasteZone').addEventListener('paste', function (ev) { fromClipboard(ev, true); });
  $('editor').addEventListener('paste', function (ev) { if (ev.target && /^(INPUT|TEXTAREA)$/.test(ev.target.tagName)) return; fromClipboard(ev, false); });
  ['dragenter', 'dragover'].forEach(function (n) { $('pasteZone').addEventListener(n, function (ev) { ev.preventDefault(); $('pasteZone').classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (n) { $('pasteZone').addEventListener(n, function () { $('pasteZone').classList.remove('over'); }); });
  $('pasteZone').addEventListener('drop', function (ev) { ev.preventDefault(); var f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]; if (f) useImageBlob(f); });
  $('pasteZone').addEventListener('click', function () { $('pasteZone').focus(); });

  // ---- editor ---------------------------------------------------------------------------------------------------
  function formError(msg) { var e = $('formError'); e.hidden = !msg; e.textContent = msg || ''; }
  // Live validation: a field is checked as you type once it has content, and always when you leave it. Save stays
  // disabled until every field passes. The rules live in validate.js, shared with the server.
  var FIELDS = [['fTitle', 'eTitle', Rules.title], ['fUrl', 'eUrl', Rules.url], ['fComment', 'eComment', Rules.comment]];
  function checkField(f, show) {
    var input = $(f[0]), msg = f[2](input.value), box = $(f[1]);
    var showIt = show && !!msg;
    input.setAttribute('aria-invalid', showIt ? 'true' : 'false');
    box.hidden = !showIt; box.textContent = showIt ? msg : '';
    return !msg;
  }
  // a gentle heads-up, not an error: another shortcut already opens this address
  function checkDuplicate() {
    var v = $('fUrl').value, w = $('wUrl'); w.hidden = true;
    if (Rules.url(v)) return;
    var key = Rules.urlKey(v), other = state.items.filter(function (it) { return (!state.editing || it.id !== state.editing.id) && Rules.urlKey(it.url) === key; })[0];
    if (other) { w.textContent = 'The shortcut "' + other.title + '" already uses this address.'; w.hidden = false; }
  }
  function validateForm(showAll) {
    var ok = true;
    FIELDS.forEach(function (f) { var touched = showAll || $(f[0]).dataset.touched === '1' || $(f[0]).value !== ''; if (!checkField(f, touched)) ok = false; });
    $('save').disabled = !ok; checkDuplicate();
    return ok;
  }
  FIELDS.forEach(function (f) {
    $(f[0]).addEventListener('input', function () { formError(''); validateForm(false); });
    $(f[0]).addEventListener('blur', function () { $(f[0]).dataset.touched = '1'; validateForm(false); });
  });
  function paintPreview(src) {
    var p = $('preview').getContext('2d'); p.clearRect(0, 0, 64, 64);
    if (src) { var img = new Image(); img.onload = function () { p.drawImage(img, 0, 0, 64, 64); }; img.src = src; }
  }
  function openEditor(it, from) {
    state.editing = it || null; state.icons = null; state.iconTouched = false; formError(''); $('fetchBox').hidden = true; fetchMessage(''); suggestion = null;
    FIELDS.forEach(function (f) { delete $(f[0]).dataset.touched; });
    var src = it || from;
    $('editorTitle').textContent = it ? 'Edit shortcut' : from ? 'Clone shortcut' : 'Add shortcut';
    $('fTitle').value = it ? it.title : from ? from.title + ' copy' : ''; $('fComment').value = src ? src.comment : ''; $('fUrl').value = src ? src.url : '';
    $('fAudience').value = src ? src.audience : 'admins';
    paintPreview(src && src.icon);
    $('iconNote').textContent = it ? 'Leave the icon as it is, or choose a new one.' : from ? 'The icon is copied. Choose another if you like.' : 'Square images work best. They are resized in your browser. Without a choice, a letter tile is used.';
    $('editor').showModal(); validateForm(false);
    if (from) { $('fUrl').focus(); $('fUrl').select(); } else { $('fTitle').focus(); }
  }
  // a clone carries the full-size icons too, so fetch them with an export of just that shortcut
  function openClone(it) {
    api('GET', 'export?ids=' + it.id).then(function (f) {
      var sc = f.shortcuts[0]; openEditor(null, it);
      if (sc && sc.icons) { state.icons = sc.icons; state.iconTouched = true; }
    }).catch(function (e) { say(e.message, true); });
  }
  $('add').onclick = function () { openEditor(null); };
  $('cancel').onclick = function () { $('editor').close(); };
  $('form').onsubmit = function (ev) {
    ev.preventDefault(); formError('');
    if (!validateForm(true)) return;
    var body = { title: $('fTitle').value.trim(), comment: $('fComment').value.trim(), url: $('fUrl').value.trim(), audience: $('fAudience').value };
    if (!state.editing && !state.iconTouched) setIcons(masterFromTile(firstLetter(), $('fColor').value));
    if (state.iconTouched) body.icons = state.icons;
    $('save').disabled = true;
    var req = state.editing ? api('PUT', 'shortcuts/' + state.editing.id, body) : api('POST', 'shortcuts', body);
    req.then(function () { $('editor').close(); return afterChange('Saved.'); })
      .catch(function (e) {
        // a 502 means the shortcut was stored but DSM would not update who can see it: show it, the list is current
        if (e.status === 502) { $('editor').close(); say(e.message + '. The shortcut is saved; reopen this window to retry.', true); return load(); }
        formError(e.message);
      })
      .then(function () { $('save').disabled = false; });
  };
  function remove(it) {
    if (!window.confirm('Delete the shortcut "' + it.title + '"?')) return;
    api('DELETE', 'shortcuts/' + it.id).then(function () { return afterChange('Deleted.'); }).catch(function (e) { say(e.message, true); });
  }

  $('filter').oninput = render;

  // ---- export ---------------------------------------------------------------------------------------------------------
  function download(data, name) {
    var a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  // withoutHost: the file keeps the path and port; whoever imports it types their own host name once
  function templated(file) {
    file.shortcuts.forEach(function (sc) {
      try { var u = new URL(sc.url); sc.urlTemplate = u.protocol + '//{host}' + (u.port ? ':' + u.port : '') + u.pathname + u.search; delete sc.url; } catch (e) { /* keep the address */ }
    });
    return file;
  }
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'shortcut'; }
  function exportIds(ids, withoutHost) {
    api('GET', ids ? 'export?ids=' + ids.join(',') : 'export').then(function (data) {
      if (withoutHost) data = templated(data);
      var name = ids && ids.length === 1 ? 'shortcut-' + slug(data.shortcuts[0] ? data.shortcuts[0].title : '') + '.json' : ids ? 'custom-shortcuts-selection.json' : 'custom-shortcuts.json';
      download(data, name);
    }).catch(function (e) { say(e.message, true); });
  }
  $('export').onclick = function () { exportIds(null, false); };
  $('selExport').onclick = function () { exportIds(selectedIds(), $('selNoHost').checked); };

  // ---- import: choose a file, choose what to do with shortcuts that exist, see the result, then apply -------------
  function importFileReady(file) {
    var needsHost = file.shortcuts.some(function (sc) { return !sc.url && typeof sc.urlTemplate === 'string'; });
    state.importFile = file;
    $('importInfo').textContent = 'The file has ' + plural(file.shortcuts.length, 'shortcut', 'shortcuts') + '.';
    $('hostRow').hidden = !needsHost; $('eHost').hidden = true; $('importHost').value = needsHost && state.lastHost ? state.lastHost : '';
    document.querySelector('input[name=mode][value=add]').checked = true;
    $('importError').hidden = true; $('importGo').disabled = true; $('preview2').textContent = '';
    $('importDlg').showModal(); previewImport();
  }
  function importMode() { return document.querySelector('input[name=mode]:checked').value; }
  // fill the host into templated addresses; returns null (and says why) when the host is missing or wrong
  function resolved() {
    var f = state.importFile, host = $('importHost').value.trim();
    var needsHost = !$('hostRow').hidden;
    var out = f.shortcuts.map(function (sc) {
      var copy = Object.assign({}, sc);
      if (!copy.url && typeof copy.urlTemplate === 'string') { copy.url = copy.urlTemplate.replace(/\{host\}/g, host); }
      delete copy.urlTemplate;
      return copy;
    });
    if (needsHost) {
      var bad = !host || /[\s\/:@?#]/.test(host) ? 'Type just the host name, for example nas.local' : '';
      $('eHost').hidden = !bad || !host; $('eHost').textContent = bad;
      if (bad) return null;
    }
    return Object.assign({}, f, { shortcuts: out });
  }
  var previewSeq = 0;
  function previewImport() {
    var body = resolved(), box = $('preview2'), seq = ++previewSeq;
    $('importError').hidden = true;
    if (!body) { box.textContent = ''; box.appendChild(h('span', { 'class': 'none', text: 'Enter the host name to see what would change.' })); $('importGo').disabled = true; return; }
    api('POST', 'import', Object.assign({}, body, { mode: importMode(), dryRun: true })).then(function (r) {
      if (seq !== previewSeq) return;
      box.textContent = '';
      var parts = [];
      function list(label, titles) { if (titles.length) { parts.push(h('div', {}, document.createTextNode(label + ' (' + titles.length + ')'), h('ul', {}, ...titles.slice(0, 12).map(function (t) { return h('li', { text: t }); }), titles.length > 12 ? h('li', { text: '… and ' + (titles.length - 12) + ' more' }) : null))); } }
      list('New', r.new); list('Updated', r.updated); list('Unchanged', r.unchanged);
      list('Skipped', r.skipped.map(function (s) { return s.title + ' — ' + s.why; }));
      if (r.mode === 'replace') parts.unshift(h('div', { 'class': 'error', text: r.removed + ' current ' + (r.removed === 1 ? 'shortcut is' : 'shortcuts are') + ' deleted first.' }));
      if (!parts.length) parts.push(h('span', { 'class': 'none', text: 'Nothing in the file.' }));
      parts.forEach(function (p) { box.appendChild(p); });
      $('importGo').disabled = r.new.length + r.updated.length + (r.mode === 'replace' ? r.removed : 0) === 0;
      state.lastPreview = r;
    }).catch(function (e) { if (seq !== previewSeq) return; box.textContent = ''; $('importError').hidden = false; $('importError').textContent = e.message; $('importGo').disabled = true; });
  }
  $('import').onclick = function () { $('importFile').click(); };
  $('importFile').onchange = function () {
    var f = this.files[0]; this.value = '';
    if (!f) return;
    f.text().then(function (t) { return JSON.parse(t); }).then(function (file) {
      if (!file || file.format !== 'custom-shortcuts' || !Array.isArray(file.shortcuts)) { say('That is not a Custom Shortcuts file.', true); return; }
      importFileReady(file);
    }).catch(function () { say('That file is not valid JSON.', true); });
  };
  document.querySelectorAll('input[name=mode]').forEach(function (r) { r.onchange = previewImport; });
  $('importHost').addEventListener('input', previewImport);
  $('importCancel').onclick = function () { $('importDlg').close(); };
  $('importForm').onsubmit = function (ev) {
    ev.preventDefault();
    var body = resolved(); if (!body) return;
    var mode = importMode();
    if (mode === 'replace' && !window.confirm('Delete all ' + state.items.length + ' current shortcuts and import this file instead? This cannot be undone.')) return;
    state.lastHost = $('importHost').value.trim();
    $('importGo').disabled = true;
    api('POST', 'import', Object.assign({}, body, { mode: mode })).then(function (r) {
      $('importDlg').close();
      var bits = [];
      if (r.new.length) bits.push(r.new.length + ' added'); if (r.updated.length) bits.push(r.updated.length + ' updated'); if (r.skipped.length) bits.push(r.skipped.length + ' skipped');
      return afterChange('Imported: ' + (bits.join(', ') || 'nothing changed') + '.');
    }).catch(function (e) { $('importError').hidden = false; $('importError').textContent = e.message; $('importGo').disabled = false; });
  };

  // ---- start ----------------------------------------------------------------------------------------------------------
  if (!token) { say('Open Custom Shortcuts from the DSM main menu.', true); return; }
  api('GET', 'me').then(function (me) {
    if (!me.isAdmin) { say('Only DSM administrators can manage shortcuts. You are signed in as ' + me.user + '.', true); $('hint').hidden = true; return; }
    enable(true);
    return load().then(loadSettings).then(refreshPending).then(function () { loadRules(); }).then(function () {
      // re-apply who may see each shortcut: heals any rule DSM lost, costs two quick calls
      return api('POST', 'sync').then(function () {
        if (notice === 'applied') { say('The menu is updated. Reload the DSM page to see it in the main menu.'); }
      }).catch(function (e) { say('Could not update who can see the shortcuts: ' + e.message, true); });
    });
  }).catch(function (e) { say(e.status === 401 ? 'Your DSM session has expired. Reload the page.' : e.message, true); });
})();
