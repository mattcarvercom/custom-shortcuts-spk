'use strict';
(function () {
  var BASE = location.pathname.replace(/[^/]*$/, '');               // /custom-shortcuts/
  var SIZES = [16, 24, 32, 48, 64, 72, 256];
  var token = new URLSearchParams(location.hash.slice(1)).get('t') || '';
  var notice = new URLSearchParams(location.hash.slice(1)).get('n');
  if (token) history.replaceState(null, '', location.pathname);       // keep the token out of the address bar
  var $ = function (id) { return document.getElementById(id); };
  var state = { items: [], editing: null, icons: null, iconTouched: false };

  function h(tag, props) {
    var el = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) { if (k === 'text') el.textContent = props[k]; else el.setAttribute(k, props[k]); });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]);
    return el;
  }
  function say(msg, isError) { var s = $('status'); s.hidden = !msg; s.textContent = msg || ''; s.className = isError ? 'error' : ''; }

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

  // DSM only rebuilds its main menu when a package restarts. The DSM window around this page does that on request.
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
  // after a stored change: refresh the list, then have DSM pick the change up for the menu
  function afterChange(done) {
    return load().then(function () {
      say(done + ' Updating the DSM menu…'); enable(false);
      return applyMenu();
    }).then(function (ok) {
      enable(true);
      return load().catch(function () {}).then(function () {
        if (ok) { say(done + ' Reload the DSM page to see it in the main menu.'); }
        else { say(done + ' The menu could not be refreshed automatically: restart Custom Shortcuts in Package Center, then reload the DSM page.', true); }
      });
    });
  }

  function enable(on) { ['add', 'export', 'import', 'filter'].forEach(function (id) { $(id).disabled = !on; }); }

  function render() {
    var ul = $('list'); ul.textContent = '';
    var total = state.items.length, needle = $('filter').value.trim().toLowerCase();
    var shown = !needle ? state.items : state.items.filter(function (it) {
      return (it.title + '\n' + it.url + '\n' + it.comment).toLowerCase().indexOf(needle) !== -1;
    });
    $('count').textContent = total === 0 ? '' : needle ? shown.length + ' of ' + total + ' shortcuts' : total + (total === 1 ? ' shortcut' : ' shortcuts');
    shown.forEach(function (it) {
      var icon = it.icon ? h('img', { src: it.icon, alt: '' }) : h('div', { 'class': 'noicon' });
      var edit = h('button', { type: 'button', text: 'Edit' }), del = h('button', { type: 'button', 'class': 'danger', text: 'Delete' });
      edit.onclick = function () { openEditor(it); };
      del.onclick = function () { remove(it); };
      ul.appendChild(h('li', { 'class': 'item' }, icon,
        h('div', { 'class': 'text' }, h('div', { 'class': 'name' }, document.createTextNode(it.title), h('span', { 'class': 'badge', text: it.audience === 'everyone' ? 'Everyone' : 'Administrators' })),
          h('div', { 'class': 'meta', text: (it.comment ? it.comment + ' · ' : '') + it.url })),
        h('div', { 'class': 'btns' }, edit, del)));
    });
    $('empty').hidden = total > 0;
    $('nomatch').hidden = total === 0 || shown.length > 0;
  }
  function load() {
    return api('GET', 'shortcuts').then(function (list) { state.items = list; render(); });
  }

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
    var r = Math.min(256 / img.naturalWidth, 256 / img.naturalHeight) || 1;
    var w = img.naturalWidth * r, hgt = img.naturalHeight * r;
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
  function setIcons(master) {
    state.icons = sizedFrom(master); state.iconTouched = true;
    var p = $('preview').getContext('2d'); p.clearRect(0, 0, 64, 64); p.drawImage(master, 0, 0, 64, 64);
  }
  function firstLetter() { var t = $('fTitle').value.trim(); return t ? Array.from(t)[0] : '?'; }

  $('pick').onclick = function () { $('iconFile').click(); };
  $('iconFile').onchange = function () {
    var f = this.files[0]; this.value = '';
    if (!f) return;
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () { try { setIcons(masterFromImage(img)); } catch (e) { formError('Could not use that image.'); } };
      img.onerror = function () { formError('That file is not an image the browser can read.'); };
      img.src = fr.result;
    };
    fr.readAsDataURL(f);
  };
  $('tile').onclick = function () { setIcons(masterFromTile(firstLetter(), $('fColor').value)); };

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
  function validateForm(showAll) {
    var ok = true;
    FIELDS.forEach(function (f) { var touched = showAll || $(f[0]).dataset.touched === '1' || $(f[0]).value !== ''; if (!checkField(f, touched)) ok = false; });
    $('save').disabled = !ok;
    return ok;
  }
  FIELDS.forEach(function (f) {
    $(f[0]).addEventListener('input', function () { formError(''); validateForm(false); });
    $(f[0]).addEventListener('blur', function () { $(f[0]).dataset.touched = '1'; validateForm(false); });
  });
  function openEditor(it) {
    state.editing = it || null; state.icons = null; state.iconTouched = false; formError('');
    FIELDS.forEach(function (f) { delete $(f[0]).dataset.touched; });
    $('editorTitle').textContent = it ? 'Edit shortcut' : 'Add shortcut';
    $('fTitle').value = it ? it.title : ''; $('fComment').value = it ? it.comment : ''; $('fUrl').value = it ? it.url : '';
    $('fAudience').value = it ? it.audience : 'admins';
    var p = $('preview').getContext('2d'); p.clearRect(0, 0, 64, 64);
    if (it && it.icon) { var img = new Image(); img.onload = function () { p.drawImage(img, 0, 0, 64, 64); }; img.src = it.icon; }
    $('iconNote').textContent = it ? 'Leave the icon as it is, or choose a new one.' : 'Square images work best. They are resized in your browser. Without a choice, a letter tile is used.';
    $('editor').showModal(); validateForm(false); $('fTitle').focus();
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

  // ---- export / import --------------------------------------------------------------------------------------------
  $('export').onclick = function () {
    api('GET', 'export').then(function (data) {
      var a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: 'custom-shortcuts.json' });
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }).catch(function (e) { say(e.message, true); });
  };
  $('import').onclick = function () { $('importFile').click(); };
  $('importFile').onchange = function () {
    var f = this.files[0]; this.value = '';
    if (!f) return;
    f.text().then(function (t) { return api('POST', 'import', JSON.parse(t)); })
      .then(function (r) { return afterChange('Imported ' + r.imported + ' shortcut' + (r.imported === 1 ? '' : 's') + '.'); })
      .catch(function (e) { say(e instanceof SyntaxError ? 'That file is not valid JSON.' : e.message, true); });
  };

  // ---- start ----------------------------------------------------------------------------------------------------------
  if (!token) { say('Open Custom Shortcuts from the DSM main menu.', true); return; }
  api('GET', 'me').then(function (me) {
    if (!me.isAdmin) { say('Only DSM administrators can manage shortcuts. You are signed in as ' + me.user + '.', true); $('hint').hidden = true; return; }
    enable(true);
    return load().then(function () {
      // re-apply who may see each shortcut: heals any rule DSM lost, costs two quick calls
      return api('POST', 'sync').then(function () {
        if (notice === 'applied') { say('Changes saved. Reload the DSM page to see them in the main menu.'); }
      }).catch(function (e) { say('Could not update who can see the shortcuts: ' + e.message, true); });
    });
  }).catch(function (e) { say(e.status === 401 ? 'Your DSM session has expired. Reload the page.' : e.message, true); });
})();
