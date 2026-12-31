/*
 * "Badilisha namba ya mzazi": ONE change of a parent's phone, used by the Student List, Admissions and Mawasiliano.
 *  1. Finds every child whose record has the old number (and, where the school has one, its Preform One list).
 *  2. The office ticks which children change.
 *  3. In each ticked record, every phone field that holds the old number gets the new one (nothing else changes),
 *     so parent login takes the new number and no longer the old one.
 *  4. The SMS Worker then changes its own numbers (this year and next) and moves the family's homework, fee
 *     statement, plan and Ada links, and keeps who changed it, when, and the old number. finance.html is not needed.
 * The Worker refuses anyone who does not edit students (admin, head teacher, secretary, HQ) before anything is written.
 *
 * Use: SomapPhoneChange.open({ old: '0712...' })   (needs firebase compat app+auth+database, SOMAP context, shared/sms_core.js + smshtml/sms-service.js)
 */
(function (root) {
  'use strict';
  // Schools that keep a separate Preform One list (same paths the Preform One pages use).
  var PREFONE = { 'socrates-school': function (year) { return 'schools/Socrates School Preform one/' + year + '/students'; } };
  var PHONE_KEY = /phone|contact|simu|mobile|tel/i;

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function norm(p) {
    var core = root.SomapSmsCore;
    if (core && core.normalizeTzPhone) { var r = core.normalizeTzPhone(String(p || '')); return r.status === 'VALID' ? r.msisdn : null; }
    var d = String(p || '').replace(/\D/g, '');
    if (/^0[67]\d{8}$/.test(d)) return '255' + d.slice(1);
    if (/^255[67]\d{8}$/.test(d)) return d;
    if (/^[67]\d{8}$/.test(d)) return '255' + d;
    return null;
  }
  var local = function (m) { return '0' + String(m).slice(3); };
  // Replace the old number inside one field's text (a field may hold two numbers: "0712... / 0755...").
  function swapIn(text, oldM, newLocal) {
    var parts = String(text).split(/([,;/|]|\s+na\s+|\s+or\s+)/i);
    var hit = false;
    var out = parts.map(function (p) { if (norm(p) === oldM) { hit = true; return (p.match(/^\s*/)[0]) + newLocal + (p.match(/\s*$/)[0]); } return p; }).join('');
    return hit ? out : null;
  }
  // Every phone field of a record (two levels deep: parents/guardian objects too) that holds the old number.
  function phoneFields(rec, oldM, newLocal, base) {
    var out = [];
    Object.keys(rec || {}).forEach(function (k) {
      var v = rec[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && (base || '').split('/').length < 2) { out = out.concat(phoneFields(v, oldM, newLocal, (base ? base + '/' : '') + k)); return; }
      if (typeof v !== 'string' && typeof v !== 'number') return;
      if (!PHONE_KEY.test(k)) return;
      var nv = swapIn(v, oldM, newLocal);
      if (nv != null) out.push({ path: (base ? base + '/' : '') + k, from: String(v), to: nv });
    });
    return out;
  }
  function nameOf(r) { return [r.firstName, r.middleName, r.lastName].filter(Boolean).join(' ') || r.fullName || r.name || r.studentName || '(bila jina)'; }
  function classOf(r) { return r.classLevel || r.class || r.className || r.grade || ''; }

  var css = '#spcBack{position:fixed;inset:0;background:rgba(10,26,63,.45);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:24px 10px}' +
    '#spc{background:#fff;color:#18213a;border-radius:18px;max-width:640px;width:100%;padding:18px;box-shadow:0 20px 60px rgba(0,0,0,.25);font:15px/1.45 system-ui,sans-serif}' +
    '#spc h3{margin:0 0 6px;font-size:19px;color:#0a1a3f}#spc .row{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}#spc input[type=tel]{flex:1 1 160px;padding:9px 10px;border:1px solid #cfd6e4;border-radius:10px;font-size:15px}' +
    '#spc button{border:1px solid #cfd6e4;background:#fff;border-radius:10px;padding:9px 13px;font-weight:700;cursor:pointer}#spc button.main{background:#13306b;color:#fff;border-color:#13306b}#spc button:disabled{opacity:.5}' +
    '#spc .kid{border:1px solid #e7e0cf;border-radius:12px;padding:8px 10px;margin:6px 0;display:flex;gap:10px;align-items:flex-start}#spc .muted{color:#5d6680;font-size:13px}' +
    '#spc .warn{background:#fff7e6;border:1px solid #f3d48b;border-radius:10px;padding:8px 10px;margin:8px 0}#spc .bad{background:#fdecea;border:1px solid #f3b4ad;color:#b42318;border-radius:10px;padding:8px 10px;margin:8px 0}#spc .ok{background:#e3f4ec;border:1px solid #9fd8bf;color:#13795b;border-radius:10px;padding:8px 10px;margin:8px 0}';

  function open(opts) {
    opts = opts || {};
    if (!root.firebase || !root.firebase.database) { alert('Firebase haijapakiwa kwenye ukurasa huu.'); return; }
    if (!document.getElementById('spcCss')) { var st = document.createElement('style'); st.id = 'spcCss'; st.textContent = css; document.head.appendChild(st); }
    var back = document.createElement('div'); back.id = 'spcBack';
    back.innerHTML = '<div id="spc" role="dialog" aria-modal="true" aria-label="Badilisha namba ya mzazi"><h3>Badilisha namba ya mzazi</h3>' +
      '<div class="muted">Inabadilisha rekodi ya mtoto, namba za SMS, na viungo vya kazi, ada na mpango. Mzazi ataingia kwa namba mpya tu.</div>' +
      '<div class="row"><input type="tel" id="spcOld" placeholder="Namba ya zamani" value="' + esc(opts.old || '') + '"><input type="tel" id="spcNew" placeholder="Namba mpya" value="' + esc(opts.new || '') + '"><button id="spcFind">Tafuta watoto</button></div>' +
      '<div id="spcList"></div>' +
      '<fieldset id="spcOwner" hidden style="border:1px solid #e7e0cf;border-radius:12px;padding:8px 10px;margin:8px 0"><legend style="font-weight:700">Namba ya zamani ni ya nani?</legend>' +
      '<label style="display:block;margin:4px 0"><input type="radio" name="spcOwn" value="same"> Ni mzazi yule yule, amepata namba mpya <span class="muted">(viungo vya familia vinabaki vile vile)</span></label>' +
      '<label style="display:block;margin:4px 0"><input type="radio" name="spcOwn" value="other"> Namba ilikuwa si sahihi, au ni ya mtu mwingine <span class="muted">(viungo vya zamani vinafungwa, familia inapata viungo vipya; historia inabaki)</span></label>' +
      '<div class="muted">Hakuna SMS inayotumwa.</div></fieldset>' +
      '<div class="row" style="justify-content:flex-end"><button id="spcClose">Funga</button><button class="main" id="spcGo" disabled>Badilisha</button></div></div>';
    document.body.appendChild(back);
    var $ = function (id) { return document.getElementById(id); };
    var found = [];
    var close = function () { back.remove(); };
    $('spcClose').onclick = close;
    back.addEventListener('click', function (e) { if (e.target === back) close(); });
    var svc = opts.svc || ((root.SomapSms && root.SomapSms.create) ? root.SomapSms.create() : null);
    var schoolId = opts.schoolId || (root.SOMAP && root.SOMAP.getSchoolId && root.SOMAP.getSchoolId()) || '';
    if (!schoolId) { back.remove(); alert('Chagua shule kwanza.'); return; }
    var year = Number(opts.year) || new Date().getFullYear();
    var db = root.firebase.database();
    var studentsPath = root.SOMAP && root.SOMAP.P ? root.SOMAP.P('students') : 'students';

    $('spcFind').onclick = function () {
      var oldM = norm($('spcOld').value), newM = norm($('spcNew').value);
      var list = $('spcList');
      if (!oldM) { list.innerHTML = '<div class="bad">Namba ya zamani si sahihi.</div>'; return; }
      if (!newM) { list.innerHTML = '<div class="bad">Andika namba mpya sahihi (mfano 0712345678).</div>'; return; }
      if (oldM === newM) { list.innerHTML = '<div class="bad">Namba mpya ni ile ile.</div>'; return; }
      list.innerHTML = '<div class="muted">Inatafuta…</div>';
      var reads = [db.ref(studentsPath).once('value')];
      var pf = PREFONE[schoolId];
      if (pf) reads.push(db.ref(pf(year)).once('value'), db.ref(pf(year + 1)).once('value'));
      Promise.all(reads).then(function (snaps) {
        found = [];
        var add = function (where, base, data) {
          Object.keys(data || {}).forEach(function (id) {
            var rec = data[id]; if (!rec || typeof rec !== 'object') return;
            var f = phoneFields(rec, oldM, local(newM));
            if (f.length) found.push({ where: where, base: base, id: id, name: nameOf(rec), cls: classOf(rec), fields: f });
          });
        };
        add('students', studentsPath, snaps[0].val());
        if (pf) { add('prefone', pf(year), snaps[1].val()); add('prefone', pf(year + 1), snaps[2].val()); }
        if (!found.length) { $('spcOwner').hidden = true; list.innerHTML = '<div class="warn">Hakuna mtoto mwenye namba ' + esc(local(oldM)) + ' kwenye rekodi.</div>'; $('spcGo').disabled = true; return; }
        list.innerHTML = '<div class="muted">Watoto wenye namba ' + esc(local(oldM)) + '. Weka alama kwa wanaobadilika:</div>' + found.map(function (k, i) {
          return '<label class="kid"><input type="checkbox" data-i="' + i + '" checked><span><b>' + esc(k.name) + '</b> · ' + esc(k.cls) + (k.where === 'prefone' ? ' · <b>Preform One</b>' : '') +
            '<div class="muted">' + k.fields.map(function (f) { return esc(f.path) + ': ' + esc(f.from) + ' → ' + esc(f.to); }).join('<br>') + '</div></span></label>';
        }).join('');
        $('spcOwner').hidden = false;
        $('spcGo').disabled = !owner();
      }).catch(function (e) { list.innerHTML = '<div class="bad">Imeshindwa kusoma rekodi: ' + esc(e && e.message || e) + '</div>'; });
    };

    var owner = function () { var r = document.querySelector('#spcOwner input[name=spcOwn]:checked'); return r ? r.value : ''; };
    $('spcOwner').addEventListener('change', function () { if (found.length) $('spcGo').disabled = !owner(); });
    $('spcGo').onclick = function () {
      var oldM = norm($('spcOld').value), newM = norm($('spcNew').value);
      var picked = [].slice.call(document.querySelectorAll('#spcList input[data-i]:checked')).map(function (x) { return found[+x.dataset.i]; });
      var list = $('spcList');
      if (!picked.length) { list.insertAdjacentHTML('afterbegin', '<div class="bad">Chagua angalau mtoto mmoja.</div>'); return; }
      if (!owner()) { list.insertAdjacentHTML('afterbegin', '<div class="bad">Jibu kwanza: namba ya zamani ni ya nani?</div>'); return; }
      if (!svc) { list.insertAdjacentHTML('afterbegin', '<div class="bad">Huduma ya SMS haijapakiwa.</div>'); return; }
      $('spcGo').disabled = true;
      var studentIds = picked.filter(function (k) { return k.where === 'students'; }).map(function (k) { return k.id; });
      var prefoneIds = picked.filter(function (k) { return k.where === 'prefone'; }).map(function (k) { return k.id; });
      var body = { old: oldM, new: newM, oldOwner: owner(), studentIds: studentIds, prefoneIds: prefoneIds, fields: picked.map(function (k) { return { id: k.id, where: k.where, fields: k.fields.map(function (f) { return f.path; }) }; }) };
      // The Worker says first whether this person may change students; only then is the record written.
      var stage = 'check';
      var finish = function () { stage = 'worker'; return svc.phoneChange(schoolId, body); };
      svc.phoneChange(schoolId, Object.assign({}, body, { dryRun: true })).then(function () {
        stage = 'record';
        var updates = {};
        picked.forEach(function (k) {
          k.fields.forEach(function (f) { updates[k.base + '/' + k.id + '/' + f.path] = f.to; });
          updates[k.base + '/' + k.id + '/updatedAt'] = root.firebase.database.ServerValue.TIMESTAMP;
        });
        return db.ref().update(updates);
      }).then(finish).catch(function (e) {
        // The record is already changed: the Worker part is tried again (it is safe to repeat), then offered as a button.
        if (stage !== 'worker') throw e;
        return new Promise(function (ok) { setTimeout(ok, 2500); }).then(finish);
      }).then(function (r) {
        list.innerHTML = '<div class="ok"><b>Imebadilishwa.</b> Watoto ' + picked.length + ' sasa wana namba ' + esc(local(newM)) + '. Namba za SMS ' + r.snapshots + ', viungo: kazi ' + r.links.kazi + ', taarifa ' + r.links.statement + ', mpango ' + r.links.plan + ', ada ' + r.links.ada + '.' +
          (r.owner === 'other' ? '<br>Viungo vya zamani vimefungwa: aliye na SMS ya zamani hawezi kuvifungua tena. Familia ina viungo vipya; hakuna SMS iliyotumwa.' : '') + '<br>Mzazi ataingia kwa ' + esc(local(newM)) + '; ' + esc(local(oldM)) + ' haitakubaliwa tena kwa watoto hawa.</div>';
        if (typeof opts.onDone === 'function') opts.onDone({ old: oldM, new: newM, children: picked });
      }).catch(function (e) {
        if (stage === 'worker') {
          list.insertAdjacentHTML('afterbegin', '<div class="bad">Rekodi ya mtoto imebadilishwa, lakini namba za SMS bado: ' + esc(e && e.message || e) + ' <button id="spcFinish">Maliza sasa</button></div>');
          $('spcFinish').onclick = function () { this.disabled = true; finish().then(function () { list.insertAdjacentHTML('afterbegin', '<div class="ok">Imekamilika.</div>'); }).catch(function (x) { list.insertAdjacentHTML('afterbegin', '<div class="bad">' + esc(x && x.message || x) + '</div>'); }); };
          return;
        }
        $('spcGo').disabled = false;
        list.insertAdjacentHTML('afterbegin', '<div class="bad">' + esc(e && e.message || e) + '</div>');
      });
    };
    if (opts.old && opts.new) $('spcFind').click();
    setTimeout(function () { ($('spcNew').value ? $('spcFind') : $('spcNew')).focus(); }, 50);
  }

  // Any page: a button with data-spc-old="<number>" (may be empty) opens the change. With data-spc-input="<id>",
  // that form field shows the new number afterwards, so a later "Save" of the form does not put the old one back.
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-spc-old]') : null;
      if (!b) return;
      e.preventDefault();
      var inputId = b.getAttribute('data-spc-input');
      var input = inputId ? document.getElementById(inputId) : null;
      var old = input ? input.value : b.getAttribute('data-spc-old');
      open({ old: old, onDone: function (r) {
        if (input && norm(input.value) === r.old) input.value = local(r.new);
      } });
    });
  }

  var api = { open: open, _phoneFields: phoneFields, _swapIn: swapIn, _norm: norm };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.SomapPhoneChange = api;
})(typeof self !== 'undefined' ? self : this);
