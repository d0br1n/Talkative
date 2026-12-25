(function () {
  'use strict';

  var MODES = ['listening', 'working', 'speaking'];

  // Five slanted bars, as in the app (VoiceBars.swift) and its icon. A height
  // is a share of the full mark.
  var SHAPE = [0.42, 0.78, 1, 0.62, 0.34];

  // How the bars stand when nothing moves: after a run, and with Reduce Motion.
  var POSES = {
    listening: [0.17, 0.25, 0.28, 0.22, 0.16],
    working: [0.24, 0.42, 0.61, 0.5, 0.29],
    speaking: SHAPE,
    waiting: SHAPE.map(function (h) { return h * 0.4; })
  };

  function wave(t, low, top, speed) {
    return SHAPE.map(function (h, b) {
      return low + (top - low) * Math.pow(0.5 + 0.5 * Math.sin(t * speed - b * 0.9), 2);
    });
  }

  // A made-up voice: it rises and falls, and takes a breath now and then.
  function voice(t) {
    var breath = Math.min(1, Math.abs(Math.sin(t * 1.25 + 0.5)) * 2.2);
    return SHAPE.map(function (h, b) {
      var v = 0.5 * Math.sin(t * 9 + b * 1.7) + 0.5 * Math.sin(t * 5.3 + b * 2.9);
      return h * (0.58 + 0.42 * v) * (0.25 + 0.75 * breath);
    });
  }

  // The bars at t seconds. Listening ripples until a voice comes in.
  function heights(mode, t) {
    if (mode === 'speaking') return voice(t).map(function (h) { return Math.max(0.12, h); });
    if (mode === 'working') return wave(t, 0.18, 0.62, 3.3);
    if (mode === 'listening') {
      var heard = t > 1.2 && t < 3.4 ? 0.62 : 0;
      var ripple = wave(t, 0.16, 0.28, 1.8);
      return voice(t * 0.9 + 2).map(function (h, b) { return Math.max(ripple[b], h * heard); });
    }
    return POSES[mode];
  }

  var still = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduced() { return !!(still && still.matches); }

  // Moves one mark. WCAG 2.2.2: a run lasts at most 5 seconds, then the bars
  // settle and stand still until somebody presses something. A run stops when
  // the mark leaves the screen, and waits while the tab is hidden. With Reduce
  // Motion there are no runs, only poses.
  function bars(svg) {
    var MAX_MS = 5000;
    var SETTLE_MS = 450;
    var rects = svg.querySelectorAll('rect');
    var now = SHAPE.slice();
    var mode = 'speaking';
    var used = 0;      // ms of this run already played
    var last = 0;
    var frame = null;
    var running = false;
    var onScreen = true;

    function draw(h) {
      now = h;
      Array.prototype.forEach.call(rects, function (rect, b) {
        rect.setAttribute('transform', 'scale(1 ' + h[b].toFixed(3) + ')');
      });
    }
    function finish() {
      running = false;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      draw(POSES[mode]);
    }
    function step(at) {
      var gone = Math.max(0, at - last);
      last = at;
      used += gone;
      // The frame after this one could land past the cap.
      if (used + 34 > MAX_MS) { finish(); return; }
      var goal = used > MAX_MS - SETTLE_MS ? POSES[mode] : heights(mode, used / 1000);
      var near = 1 - Math.exp(-gone / 70);
      draw(now.map(function (h, b) { return h + (goal[b] - h) * near; }));
      frame = requestAnimationFrame(step);
    }
    function play() {
      if (!running || frame !== null || document.hidden) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
    function pause() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pause();
      else play();
    });
    if (still && still.addEventListener) {
      still.addEventListener('change', function () { if (reduced()) finish(); });
    }
    if (typeof window.IntersectionObserver === 'function') {
      new window.IntersectionObserver(function (entries) {
        onScreen = entries[entries.length - 1].isIntersecting;
        if (!onScreen && running) finish();
      }).observe(svg);
    }

    return {
      // A new run, in this mode.
      run: function (name) {
        mode = name;
        used = 0;
        if (reduced() || !onScreen) { finish(); return; }
        running = true;
        play();
      },
      // Another mode, in what is left of the run.
      turn: function (name) {
        mode = name;
        if (!running) finish();
      },
      pose: function (name) {
        mode = name;
        finish();
      }
    };
  }

  // Slides the thumb of a segmented control under the pressed button.
  function press(control, button) {
    var buttons = control.querySelectorAll('button');
    Array.prototype.forEach.call(buttons, function (b, i) {
      b.setAttribute('aria-pressed', b === button ? 'true' : 'false');
      if (b === button) control.querySelector('.thumb').style.setProperty('--i', i);
    });
  }

  // The hero: the bars speak once when the page opens. The control lets you
  // see each of the three things they show.
  function initVoice() {
    var svg = document.getElementById('hero-mark');
    var box = document.querySelector('[data-voice]');
    if (!svg || !box) return;
    var mark = bars(svg);
    var control = box.querySelector('.segmented');
    var note = box.querySelector('.voice-note');
    var notes = box.querySelectorAll('[data-note]');

    Array.prototype.forEach.call(control.querySelectorAll('button'), function (button) {
      var mode = button.getAttribute('data-mode');
      if (MODES.indexOf(mode) < 0) return;
      button.addEventListener('click', function () {
        note.setAttribute('aria-live', 'polite');
        press(control, button);
        Array.prototype.forEach.call(notes, function (n) {
          n.hidden = n.getAttribute('data-note') !== mode;
        });
        mark.run(mode);
      });
    });
    press(control, control.querySelector('[aria-pressed="true"]'));
    box.hidden = false;
    mark.run('speaking');
  }

  // The drawing of the app. Its approval really answers, with the states the
  // app gives it: ready, in progress, done. Nothing runs and nothing is sent.
  function initDemo() {
    var demo = document.querySelector('[data-demo]');
    if (!demo) return;
    var mark = bars(document.getElementById('demo-mark'));
    var ask = demo.querySelector('[data-ask]');
    var again = demo.querySelector('[data-demo-again]');
    var hint = demo.querySelector('[data-demo-hint]');
    var status = demo.querySelector('[data-demo-status]');
    var said = demo.querySelector('[data-demo-said]');
    var answers = ask.querySelectorAll('[data-answer]');
    var outcomes = demo.querySelectorAll('[data-outcome]');
    var WORDS = {
      approve: ['Approve', 'Approving', 'Approved'],
      deny: ['Deny', 'Denying', 'Denied']
    };
    var STATUS = { waiting: 'Waiting for you', working: 'Working', speaking: 'Speaking', listening: 'Listening' };

    function state(name) {
      demo.setAttribute('data-state', name);
      status.textContent = STATUS[name];
    }
    function label(button, step) {
      button.querySelector('span').textContent = WORDS[button.getAttribute('data-answer')][step];
      button.classList.toggle('is-busy', step === 1);
      button.classList.toggle('is-done', step === 2);
    }
    function reset(isNew) {
      Array.prototype.forEach.call(answers, function (b) {
        b.disabled = false;
        b.removeAttribute('aria-disabled');
        b.classList.remove('is-unchosen');
        label(b, 0);
      });
      Array.prototype.forEach.call(outcomes, function (o) {
        o.hidden = true;
        o.querySelector('[data-reply]').hidden = true;
      });
      ask.classList.remove('is-leaving');
      ask.classList.toggle('is-new', isNew);
      ask.hidden = false;
      again.hidden = true;
      hint.hidden = false;
      said.textContent = '';
      state('waiting');
      mark.pose('waiting');
    }
    function answer(button) {
      var name = button.getAttribute('data-answer');
      var outcome = demo.querySelector('[data-outcome="' + name + '"]');
      var reply = outcome.querySelector('[data-reply]');
      var steps = [
        [900, function () { label(button, 2); }],
        [800, function () { ask.classList.add('is-leaving'); }],
        [240, function () {
          var had = ask.contains(document.activeElement);
          ask.hidden = true;
          outcome.hidden = false;
          hint.hidden = true;
          again.hidden = false;
          if (had) again.focus({ preventScroll: true });
          state('working');
          mark.run('working');
        }],
        [1300, function () {
          reply.setAttribute('data-said', '0');
          reply.hidden = false;
          state('speaking');
          mark.turn('speaking');
          said.textContent = WORDS[name][2] + '. ' + reply.textContent;
        }],
        [900, function () { reply.setAttribute('data-said', '1'); }],
        [1900, function () {
          reply.removeAttribute('data-said');
          state('listening');
          mark.turn('listening');
        }]
      ];
      Array.prototype.forEach.call(answers, function (b) {
        // Not the disabled property: that would drop the keyboard focus.
        b.setAttribute('aria-disabled', 'true');
        b.classList.toggle('is-unchosen', b !== button);
      });
      label(button, 1);
      (function next() {
        var step = steps.shift();
        if (!step) return;
        timer = setTimeout(function () { step[1](); next(); }, step[0]);
      })();
    }

    var timer = null;
    Array.prototype.forEach.call(answers, function (button) {
      button.addEventListener('click', function () {
        if (!button.hasAttribute('aria-disabled')) answer(button);
      });
    });
    again.addEventListener('click', function () {
      clearTimeout(timer);
      reset(true);
      ask.querySelector('[data-answer="approve"]').focus({ preventScroll: true });
    });
    reset(false);
  }

  function initToggle() {
    var buttons = document.querySelectorAll('button[data-diagram]');
    if (!buttons.length) return;
    var control = document.querySelector('[data-setups]');
    var items = [];
    Array.prototype.forEach.call(buttons, function (btn) {
      var d = document.getElementById('diagram-' + btn.getAttribute('data-diagram'));
      if (d) items.push({ btn: btn, diagram: d });
    });
    if (!items.length) return;

    function show(name) {
      items.forEach(function (it) {
        it.diagram.hidden = it.btn.getAttribute('data-diagram') !== name;
      });
    }
    items.forEach(function (it) {
      it.btn.hidden = false;
      it.btn.addEventListener('click', function () {
        var name = it.btn.getAttribute('data-diagram');
        press(control, it.btn);
        // Where the browser can, the two boxes grow into one.
        if (document.startViewTransition && !reduced()) {
          document.startViewTransition(function () { show(name); });
        } else {
          show(name);
        }
      });
    });
    control.querySelector('.thumb').hidden = false;
    show('split');
  }

  function initForm() {
    var form = document.querySelector('form[data-notify-form]');
    if (!form) return;
    var status = form.querySelector('[role="status"]');
    // TODO(owner): notify endpoint
    var button = form.querySelector('button[type="submit"]');
    var input = form.querySelector('input[type="email"]');
    var pending = null;

    // Amber once there is an address to send, as the send button in the app.
    function light() {
      button.classList.toggle('is-live', input.value !== '' && input.validity.valid);
    }
    input.addEventListener('input', light);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!status) return;
      // Clear, then set on a later tick, so a repeat submit is announced again.
      status.textContent = '';
      if (pending !== null) clearTimeout(pending);
      pending = setTimeout(function () {
        pending = null;
        status.textContent = 'Not wired up yet. Check back here for news.';
      }, 50);
    });
    // The button ships disabled so the no-JS form cannot submit at all.
    button.disabled = false;
    light();
  }

  document.documentElement.classList.add('js');
  // Without a touch listener Safari on iPhone shows no pressed state.
  document.addEventListener('touchstart', function () {}, { passive: true });
  initVoice();
  initDemo();
  initToggle();
  initForm();
})();
