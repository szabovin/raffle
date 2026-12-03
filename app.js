// Raffle: the big screen (host) and the phones talk directly over WebRTC (PeerJS).
// The host page holds the game state and keeps it in localStorage, so a reload
// keeps the room, the players and the drawn numbers.
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var app = document.getElementById('app');
  var statusEl = document.getElementById('status');

  // Optional own PeerServer for testing: ?ps=host:port[:secure]
  function peerOptions() {
    var ps = params.get('ps');
    if (!ps) return { debug: 1 };
    var p = ps.split(':');
    return { host: p[0], port: Number(p[1]), path: '/', secure: p[2] === 's', debug: 1 };
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function randId(n) {
    var abc = 'abcdefghijkmnpqrstuvwxyz23456789', a = new Uint32Array(n), s = '';
    crypto.getRandomValues(a);
    for (var i = 0; i < n; i++) s += abc[a[i] % abc.length];
    return s;
  }
  // Unbiased random integer in [0, max)
  function randInt(max) {
    var limit = Math.floor(0x100000000 / max) * max, a = new Uint32Array(1);
    do { crypto.getRandomValues(a); } while (a[0] >= limit);
    return a[0] % max;
  }
  function setStatus(text, bad) {
    statusEl.textContent = text;
    statusEl.className = 'status' + (bad ? ' bad' : '');
  }
  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function save(key, v) { localStorage.setItem(key, JSON.stringify(v)); }

  if (params.get('join')) phone(params.get('join')); else host();

  // ───────────────────────────── HOST ─────────────────────────────
  function host() {
    var KEY = 'raffle-host';
    var S = load(KEY);
    if (!S || !S.room) S = newState();
    function newState() { return { room: 'raffle-' + randId(10), round: 1, phase: 'lobby', players: {}, showAll: false }; }
    function persist() { save(KEY, S); }

    var conns = {};   // clientId -> DataConnection
    var peer = null;
    var lastRevealed = null;

    function joinUrl() {
      var url = location.origin + location.pathname + '?join=' + S.room;
      if (params.get('ps')) url += '&ps=' + encodeURIComponent(params.get('ps'));
      return url;
    }

    function start() {
      if (peer) { try { peer.destroy(); } catch (e) {} }
      setStatus('Connecting…');
      peer = new Peer(S.room, peerOptions());
      peer.on('open', function () { setStatus('Online'); });
      peer.on('connection', onConn);
      peer.on('disconnected', function () {
        setStatus('Reconnecting…', true);
        setTimeout(function () { if (peer && !peer.destroyed) peer.reconnect(); }, 1500);
      });
      peer.on('error', function (err) {
        if (err.type === 'unavailable-id') {
          // Usually our own old tab/session not yet released by the server.
          setStatus('Room still busy, retrying…', true);
          setTimeout(start, 4000);
        } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') {
          setStatus('Network problem, retrying…', true);
          setTimeout(start, 4000);
        } else if (err.type !== 'peer-unavailable') {
          setStatus('Error: ' + err.type, true);
        }
      });
    }

    function send(cid, msg) {
      var c = conns[cid];
      if (c && c.open) { try { c.send(msg); } catch (e) {} }
    }
    function numbered() { return Object.keys(S.players).filter(function (c) { return S.players[c].number; }); }
    function waiting() { return Object.keys(S.players).filter(function (c) { return S.players[c].waiting; }); }
    function messageFor(cid) {
      var p = S.players[cid];
      if (S.phase === 'lobby') {
        var total = Object.keys(S.players).length;
        return p ? { type: 'lobby', round: S.round, count: total, name: p.name } : { type: 'lobby', round: S.round, count: total };
      }
      if (p && p.number) return { type: 'ticket', round: S.round, number: p.number, total: numbered().length, name: p.name };
      if (p && p.waiting) return { type: 'waiting', count: waiting().length, from: numbered().length + 1 };
      return { type: 'late' };
    }
    function broadcast() {
      Object.keys(conns).forEach(function (cid) { if (S.players[cid]) send(cid, messageFor(cid)); });
    }
    function addPlayer(cid, name, offline) {
      var p = { name: name, joined: Date.now() };
      if (offline) p.offline = true;
      if (S.phase === 'drawn') p.waiting = true;
      S.players[cid] = p;
    }

    function onConn(conn) {
      var cid = null;
      conn.on('data', function (msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'hello') {
          cid = String(msg.cid || '').slice(0, 40);
          if (!cid) return;
          if (conns[cid] && conns[cid] !== conn) { try { conns[cid].close(); } catch (e) {} }
          conns[cid] = conn;
          var name = String(msg.name || '').trim().slice(0, 24);
          var pl = S.players[cid];
          if (S.phase === 'drawn' && pl && pl.number && !pl.revealed && Array.isArray(msg.revealed) && msg.revealed.indexOf(S.round) >= 0) {
            pl.revealed = true; lastRevealed = cid;
          }
          if (name) {
            if (!pl) { addPlayer(cid, name, false); persist(); render(); broadcast(); return; }
            if (pl.name !== name) { pl.name = name; persist(); render(); broadcast(); return; }
          }
          persist();
          send(cid, messageFor(cid));
          render();
        } else if (msg.type === 'ping') {
          try { conn.send({ type: 'pong' }); } catch (e) {}
        } else if (msg.type === 'reveal' && cid && S.players[cid] && S.players[cid].number && S.phase === 'drawn') {
          if (!S.players[cid].revealed) {
            S.players[cid].revealed = true;
            lastRevealed = cid;
            persist();
            render();
          }
        }
      });
      conn.on('close', function () {
        if (cid && conns[cid] === conn) { delete conns[cid]; render(); }
      });
      conn.on('error', function () {});
    }

    // Give the numbers from+1 … from+ids.length to ids in random order.
    function assign(ids, from) {
      var nums = ids.map(function (_, i) { return from + i + 1; });
      for (var i = nums.length - 1; i > 0; i--) {
        var j = randInt(i + 1), t = nums[i]; nums[i] = nums[j]; nums[j] = t;
      }
      ids.forEach(function (cid, i) {
        var p = S.players[cid];
        p.number = nums[i];
        p.revealed = !!p.offline; // offline players have no phone: show them right away
        delete p.waiting;
      });
    }
    function draw() {
      var ids = Object.keys(S.players);
      if (!ids.length) return;
      assign(ids, 0);
      S.phase = 'drawn';
      S.showAll = false;
      persist(); broadcast(); render();
    }
    function extraDraw() {
      var ids = waiting();
      if (!ids.length) return;
      assign(ids, numbered().length);
      persist(); broadcast(); render();
    }
    function newRound() {
      S.round++;
      S.phase = 'lobby';
      S.showAll = false;
      Object.keys(S.players).forEach(function (cid) {
        var p = S.players[cid];
        delete p.number; delete p.revealed; delete p.waiting;
      });
      persist(); broadcast(); render();
    }
    function newRoom() {
      if (!confirm('Start a brand new room? Everyone has to scan the new QR code.')) return;
      Object.keys(conns).forEach(function (cid) { send(cid, { type: 'closed' }); });
      S = newState();
      persist();
      conns = {};
      start();
      render();
    }
    function kick(cid) {
      send(cid, { type: 'kicked' });
      delete S.players[cid];
      persist(); render(); broadcast();
    }
    function addOffline() {
      var inp = document.getElementById('offname');
      var name = inp.value.trim().slice(0, 24);
      if (!name) { inp.focus(); return; }
      addPlayer('off-' + randId(10), name, true);
      inp.value = '';
      persist(); render(); broadcast();
      var again = document.getElementById('offname');
      if (again) again.focus();
    }

    function qrSvg(text) {
      var qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      return qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
    }

    function nameHtml(p) { return esc(p.name) + (p.offline ? ' <span title="No phone">📵</span>' : ''); }
    function playerChip(cid) {
      var p = S.players[cid];
      var dot = p.offline ? '' : '<span class="dot' + (conns[cid] ? '' : ' off') + '"></span>';
      return '<li><span>' + dot + nameHtml(p) + '</span>' +
        '<button class="x" data-kick="' + esc(cid) + '" title="Remove">×</button></li>';
    }
    var offlineForm =
      '<form class="row addoff" id="offform"><input id="offname" maxlength="24" placeholder="Name of someone without a phone">' +
      '<button class="secondary" type="submit">Add offline player</button></form>';

    function render() {
      // keep what the host is typing in the offline-player box across re-renders
      var oldInp = document.getElementById('offname');
      var typed = oldInp ? oldInp.value : '', hadFocus = oldInp && document.activeElement === oldInp;

      var ids = Object.keys(S.players).sort(function (a, b) { return S.players[a].joined - S.players[b].joined; });
      var url = joinUrl();
      var left =
        '<div><div class="qr">' + qrSvg(url) + '</div>' +
        '<div class="link muted">' + esc(url) + '</div></div>';
      var right;
      if (S.phase === 'lobby') {
        right =
          '<h1>Scan to join the raffle</h1>' +
          '<div class="row" style="margin:16px 0"><span class="count">' + ids.length + '</span>' +
          '<span class="muted" style="font-size:22px">player' + (ids.length === 1 ? '' : 's') + ' in' + (S.round > 1 ? ' · round ' + S.round : '') + '</span></div>' +
          '<ul class="players">' + ids.map(playerChip).join('') + '</ul>' +
          offlineForm +
          '<div class="row"><button id="draw"' + (ids.length ? '' : ' disabled') + '>Start the raffle 🎟️</button>' +
          '<button class="secondary small" id="newroom">New room</button></div>';
      } else {
        var num = numbered().sort(function (a, b) { return S.players[a].number - S.players[b].number; });
        var wait = waiting().sort(function (a, b) { return S.players[a].joined - S.players[b].joined; });
        var revealed = num.filter(function (cid) { return S.players[cid].revealed; }).length;
        var lateBox = '';
        if (wait.length) {
          var from = num.length + 1, to = num.length + wait.length;
          lateBox =
            '<div class="late">' +
            '<h2>Late joiners (' + wait.length + ')</h2>' +
            '<ul class="players">' + wait.map(playerChip).join('') + '</ul>' +
            '<button id="extra">Extra draw for latecomers: ' + (from === to ? '#' + from : '#' + from + '–' + to) + '</button>' +
            '</div>';
        }
        right =
          '<h1>The order</h1>' +
          '<p class="muted" style="font-size:20px">' + revealed + ' / ' + num.length + ' revealed · latecomers: scan the code to get in the extra draw</p>' +
          '<ul class="order">' + num.map(function (cid) {
            var p = S.players[cid], show = S.showAll || p.revealed;
            return '<li class="' + (show ? '' : 'hidden') + (cid === lastRevealed ? ' pop' : '') + '"><span class="n">' + p.number + '.</span>' +
              '<span class="name">' + (show ? nameHtml(p) : '? ? ?') + '</span></li>';
          }).join('') + '</ul>' +
          lateBox +
          offlineForm +
          '<div class="row">' +
          (S.showAll || revealed === num.length ? '' : '<button id="showall">Show everyone</button>') +
          '<button class="secondary" id="again">New round (everyone)</button>' +
          '<button class="secondary small" id="newroom">New room</button></div>';
      }
      app.innerHTML = '<div class="host">' + left + '<div>' + right + '</div></div>';
      lastRevealed = null;

      var inp = document.getElementById('offname');
      if (inp) { inp.value = typed; if (hadFocus) inp.focus(); }
      var b;
      if ((b = document.getElementById('offform'))) b.onsubmit = function (e) { e.preventDefault(); addOffline(); };
      if ((b = document.getElementById('draw'))) b.onclick = draw;
      if ((b = document.getElementById('extra'))) b.onclick = extraDraw;
      if ((b = document.getElementById('again'))) b.onclick = function () { if (confirm('Draw a new round with everyone, latecomers included?')) newRound(); };
      if ((b = document.getElementById('showall'))) b.onclick = function () { S.showAll = true; persist(); render(); };
      if ((b = document.getElementById('newroom'))) b.onclick = newRoom;
      Array.prototype.forEach.call(document.querySelectorAll('[data-kick]'), function (el) {
        el.onclick = function () {
          var cid = el.getAttribute('data-kick');
          if (confirm('Remove ' + S.players[cid].name + '?')) kick(cid);
        };
      });
    }

    render();
    start();
  }

  // ───────────────────────────── PHONE ─────────────────────────────
  function phone(room) {
    var KEY = 'raffle-phone';
    var me = load(KEY) || {};
    if (!me.cid) { me.cid = randId(16); save(KEY, me); }
    var name = me.name || '';
    var revealedKey = 'raffle-revealed-' + room;
    var revealedRounds = load(revealedKey) || [];

    var peer = null, conn = null, retryTimer = null, connStarted = 0;
    var view = name ? { type: 'connecting' } : { type: 'name' };

    function hello() { return { type: 'hello', cid: me.cid, name: name, revealed: revealedRounds }; }

    // Heartbeat: a dead WebRTC link is often not reported, so check it ourselves.
    var lastPong = Date.now();
    setInterval(function () {
      if (!name) return;
      if (conn && conn.open) {
        try { conn.send({ type: 'ping' }); } catch (e) {}
        if (Date.now() - lastPong > 9000) {
          var c = conn; conn = null;
          try { c.close(); } catch (e) {}
          setStatus('Reconnecting…', true);
          connect();
        }
      } else {
        connect();
      }
    }, 3000);

    function scheduleRetry() {
      if (retryTimer) return;
      retryTimer = setTimeout(function () { retryTimer = null; connect(); }, 2500);
    }

    function connect() {
      if (!name) return;
      if (conn && conn.open) return;
      if (conn && Date.now() - connStarted < 8000) return; // still opening
      if (!peer || peer.destroyed) {
        setStatus('Connecting…');
        peer = new Peer(peerOptions());
        peer.on('open', openConn);
        peer.on('disconnected', function () { if (!peer.destroyed) peer.reconnect(); });
        peer.on('error', function (err) {
          if (err.type === 'peer-unavailable') setStatus('Waiting for the big screen…', true);
          else setStatus('Connection problem, retrying…', true);
          if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') {
            try { peer.destroy(); } catch (e) {}
          }
          scheduleRetry();
        });
      } else if (peer.open) {
        openConn();
      } else if (peer.disconnected) {
        peer.reconnect();
      }
    }
    function openConn() {
      if (conn) { try { conn.close(); } catch (e) {} }
      connStarted = Date.now();
      var c = peer.connect(room, { reliable: true });
      conn = c;
      c.on('open', function () {
        lastPong = Date.now();
        setStatus('Connected');
        c.send(hello());
      });
      c.on('data', onMsg);
      c.on('close', function () {
        if (conn === c) { conn = null; setStatus('Disconnected, retrying…', true); scheduleRetry(); }
      });
      c.on('error', function () { scheduleRetry(); });
    }

    function onMsg(msg) {
      if (!msg || typeof msg !== 'object') return;
      lastPong = Date.now();
      if (msg.type === 'pong') return;
      if (msg.type === 'kicked') {
        view = { type: 'info', title: 'You were removed', text: 'Ask the host if this was a mistake, then rejoin below.', rejoin: true };
        render();
        return;
      }
      view = msg;
      render();
    }

    function reveal() {
      if (revealedRounds.indexOf(view.round) < 0) {
        revealedRounds.push(view.round);
        save(revealedKey, revealedRounds);
      }
      if (conn && conn.open) conn.send({ type: 'reveal' });
      var t = document.querySelector('.ticket');
      if (t) t.classList.add('flipped');
      if (navigator.vibrate) navigator.vibrate([60, 40, 120]);
    }

    function render() {
      var v = view, html;
      if (v.type === 'name') {
        html =
          '<h1>🎟️ Raffle</h1><p class="muted">Type your name to join.</p>' +
          '<form id="f"><input id="n" maxlength="24" autocomplete="nickname" placeholder="Your name" value="' + esc(name) + '" required>' +
          '<button type="submit">Join</button></form>';
      } else if (v.type === 'connecting') {
        html = '<h1>🎟️ Raffle</h1><div class="spinner"></div><p class="muted">Connecting to the big screen…</p>';
      } else if (v.type === 'lobby') {
        html =
          '<h1>You\'re in, ' + esc(name) + '!</h1>' +
          '<div class="spinner"></div>' +
          '<p class="muted" style="font-size:20px">' + v.count + ' player' + (v.count === 1 ? '' : 's') + ' joined.<br>Wait for the draw…</p>' +
          '<p style="margin-top:40px"><button class="secondary small" id="rename">Change name</button></p>';
      } else if (v.type === 'ticket') {
        var done = revealedRounds.indexOf(v.round) >= 0;
        html =
          '<h2>' + esc(name) + ', here is your ticket</h2>' +
          '<div class="ticket-wrap"><div class="ticket' + (done ? ' flipped' : '') + '" id="ticket">' +
          '<div class="face front">TAP TO<br>REVEAL</div>' +
          '<div class="face back"><div class="muted" style="color:#666;font-size:20px">Your number</div>' +
          '<div class="big">' + v.number + '</div><div style="color:#666;font-size:18px">of ' + v.total + '</div></div>' +
          '</div></div>' +
          (v.round > 1 ? '<p class="muted">Round ' + v.round + '</p>' : '');
      } else if (v.type === 'waiting') {
        html =
          '<h1>You\'re on the late list, ' + esc(name) + '</h1>' +
          '<div class="spinner"></div>' +
          '<p class="muted" style="font-size:20px">The main draw already happened.<br>' +
          'Latecomers get the numbers from <b>' + v.from + '</b> up.<br>' + v.count + ' waiting for the extra draw…</p>';
      } else if (v.type === 'late') {
        html = '<h1>Too late 😅</h1><p class="muted">The draw already happened. Ask the host to start a new round.</p>';
      } else if (v.type === 'closed') {
        html = '<h1>Room closed</h1><p class="muted">The host started a new room. Scan the new QR code on the big screen.</p>';
      } else {
        html = '<h1>' + esc(v.title || '') + '</h1><p class="muted">' + esc(v.text || '') + '</p>' +
          (v.rejoin ? '<button id="rejoin">Rejoin</button>' : '');
      }
      app.innerHTML = '<div class="phone">' + html + '</div>';

      var f = document.getElementById('f');
      if (f) {
        f.onsubmit = function (e) {
          e.preventDefault();
          name = document.getElementById('n').value.trim().slice(0, 24);
          if (!name) return;
          me.name = name; save(KEY, me);
          if (conn && conn.open) conn.send(hello());
          else { view = { type: 'connecting' }; render(); connect(); }
        };
        document.getElementById('n').focus();
      }
      var t = document.getElementById('ticket');
      if (t && !t.classList.contains('flipped')) t.onclick = reveal;
      var r = document.getElementById('rename');
      if (r) r.onclick = function () { view = { type: 'name' }; render(); };
      var rj = document.getElementById('rejoin');
      if (rj) rj.onclick = function () { if (conn && conn.open) conn.send(hello()); else connect(); };
    }

    // Phones lock their screens; reconnect when the page comes back.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') connect();
    });
    window.addEventListener('online', connect);

    render();
    connect();
  }
})();
