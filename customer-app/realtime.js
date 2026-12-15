// Live updates for the customer app, without a library and without polling.
//
// Supabase Realtime speaks the Phoenix socket protocol: join a topic, then hear
// `broadcast` frames on it. That is all this app needs, so it talks to the
// socket directly instead of shipping the whole SDK.
//
// The channel is one per shop (`shop:<id>`). The shop's PC broadcasts after it
// pushes changes, and the app broadcasts after it sends a message, so both
// sides hear each other. If the socket cannot be reached the app keeps working
// from its own refresh, it just falls back to the slow check.
(function () {
  function create(opts) {
    // Supabase Realtime resolves a channel topic as `realtime:<name>`.
    var topic = /^realtime:/.test(opts.topic) ? opts.topic : 'realtime:' + opts.topic;
    var ws = null, ref = 0, joined = false, closed = false, backoff = 1000, heartbeat = null, retryTimer = null;
    var base = String(opts.url).replace(/^http/, 'ws').replace(/\/+$/, '');
    var endpoint = base + '/realtime/v1/websocket?apikey=' + encodeURIComponent(opts.key) + '&vsn=1.0.0';

    function nextRef() { ref += 1; return String(ref); }
    function sendRaw(obj) {
      if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (e) {} }
    }
    function clearTimers() {
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    }
    function join() {
      sendRaw({
        topic: topic, event: 'phx_join', ref: nextRef(),
        payload: {
          config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [] },
          private: false,
          access_token: opts.key
        }
      });
    }
    function scheduleRetry() {
      if (closed || retryTimer) return;
      retryTimer = setTimeout(function () { retryTimer = null; connect(); }, backoff);
      backoff = Math.min(backoff * 2, 30000);
    }
    function connect() {
      if (closed) return;
      try { ws = new WebSocket(endpoint); } catch (e) { return scheduleRetry(); }
      ws.onopen = function () {
        joined = false;
        join();
        heartbeat = setInterval(function () {
          sendRaw({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: nextRef() });
        }, 25000);
      };
      ws.onmessage = function (ev) {
        var msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg.event === 'phx_reply' && msg.payload && msg.payload.status === 'ok' && msg.topic === topic) {
          joined = true; backoff = 1000;
          if (opts.onOpen) { try { opts.onOpen(); } catch (e) {} }
          return;
        }
        if (msg.event === 'phx_error' || (msg.event === 'phx_reply' && msg.payload && msg.payload.status === 'error')) {
          joined = false;
          return;
        }
        if (msg.event === 'broadcast') {
          // The frame wraps the sender's payload: {event, payload, type}.
          var data = (msg.payload && msg.payload.payload) || {};
          try { opts.onEvent(data); } catch (e) {}
        }
      };
      ws.onclose = function () { clearTimers(); joined = false; scheduleRetry(); };
      ws.onerror = function () { try { ws.close(); } catch (e) {} };
    }

    return {
      start: connect,
      stop: function () { closed = true; clearTimers(); try { if (ws) ws.close(); } catch (e) {} },
      isJoined: function () { return joined; },
      // Tell the other side something changed. The payload is only a hint; the
      // receiver re-reads its own data through the shop's own functions.
      send: function (event, payload) {
        sendRaw({ topic: topic, event: 'broadcast', ref: nextRef(),
          payload: { type: 'broadcast', event: event || 'change', payload: payload || {} } });
      }
    };
  }
  window.ElRealtime = { create: create };
})();
