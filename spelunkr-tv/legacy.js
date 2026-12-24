// Runs spelunkr.tv on old TV engines: Tizen 5.0 (Chromium 63), Tizen 5.5 (69), and every other
// TV before the engine has the features tested in `needed`. On a newer TV this file does nothing.
//
// Loaded two times: by index.html, where boot.js calls prepare(), and by the written page,
// where it adds the missing APIs before the site's code runs.
// Keep the syntax of this file at ES2017 plus import(): Chromium 63 must parse it.
(function () {
  if (window.__legacy) return;
  var SITE = "https://spelunkr.tv/";

  function supports(property, value) { return CSS.supports(property, value); }
  function selectorWorks(selector) {
    try { document.createDocumentFragment().querySelector(selector); return true; } catch (e) { return false; }
  }

  var needed = !(window.navigation && supports("height", "1dvh") && selectorWorks(":has(a)"));
  var legacy = window.__legacy = { needed: needed };
  if (!needed) return;

  // ---- 1. Missing APIs ----

  function define(target, name, value) {
    if (!(name in target)) Object.defineProperty(target, name, { value: value, writable: true, configurable: true });
  }

  define(window, "globalThis", window);
  define(window, "queueMicrotask", function (f) {
    Promise.resolve().then(f).catch(function (e) { setTimeout(function () { throw e; }, 0); });
  });
  define(Object, "fromEntries", function (entries) {
    var o = {};
    for (var e of entries) o[e[0]] = e[1];
    return o;
  });
  define(Object, "hasOwn", function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); });
  define(Promise, "allSettled", function (list) {
    return Promise.all(Array.from(list, function (p) {
      return Promise.resolve(p).then(
        function (value) { return { status: "fulfilled", value: value }; },
        function (reason) { return { status: "rejected", reason: reason }; });
    }));
  });
  define(Array.prototype, "flat", function flat(depth) {
    depth = depth === undefined ? 1 : depth;
    return this.reduce(function (out, v) {
      return out.concat(Array.isArray(v) && depth >= 1 ? flat.call(v, depth - 1) : [v]);
    }, []);
  });
  define(Array.prototype, "flatMap", function (f, self) { return this.map(f, self).flat(); });
  function at(i) {
    i = Math.trunc(i) || 0;
    return this[i < 0 ? this.length + i : i];
  }
  define(Array.prototype, "at", at);
  define(String.prototype, "at", at);
  define(String.prototype, "trimStart", String.prototype.trimLeft);
  define(String.prototype, "trimEnd", String.prototype.trimRight);
  define(String.prototype, "replaceAll", function (from, to) {
    if (from instanceof RegExp) return this.replace(from, to);
    return this.replace(new RegExp(String(from).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), to);
  });
  define(String.prototype, "matchAll", function (re) {
    var out = [], m, copy = new RegExp(re.source, re.flags);
    while ((m = copy.exec(this))) {
      out.push(m);
      if (m[0] === "") copy.lastIndex++;
    }
    return out[Symbol.iterator]();
  });
  define(Element.prototype, "replaceChildren", function () {
    while (this.firstChild) this.removeChild(this.firstChild);
    this.append.apply(this, arguments);
  });

  // Array.sort is stable only since Chromium 70, and all viewers must compute the same order.
  (function () {
    var probe = [];
    for (var i = 0; i < 512; i++) probe.push({ k: i % 2, i: i });
    probe.sort(function (a, b) { return a.k - b.k; });
    if (probe.every(function (p, n) { return !n || probe[n - 1].k !== p.k || probe[n - 1].i < p.i; })) return;
    var sort = Array.prototype.sort;
    Object.defineProperty(Array.prototype, "sort", {
      writable: true, configurable: true,
      value: function (compare) {
        if (!compare) return sort.call(this);
        var list = this, count = 0;
        var items = Array.prototype.filter.call(list, function (v) { return v !== undefined; })
          .map(function (v, n) { return { v: v, n: n }; });
        sort.call(items, function (a, b) { return compare(a.v, b.v) || a.n - b.n; });
        items.forEach(function (item) { list[count++] = item.v; });
        // undefined goes last, as in the real sort.
        while (count < list.length) list[count++] = undefined;
        return list;
      },
    });
  })();

  if (!window.AbortController) {
    var Signal = function () {
      var signal = document.createDocumentFragment(); // an EventTarget: Chromium 63 cannot construct one
      signal.aborted = false;
      signal.reason = undefined;
      signal.onabort = null;
      signal.throwIfAborted = function () { if (signal.aborted) throw signal.reason; };
      return signal;
    };
    window.AbortController = function () { this.signal = Signal(); };
    window.AbortController.prototype.abort = function (reason) {
      var signal = this.signal;
      if (signal.aborted) return;
      signal.aborted = true;
      signal.reason = reason === undefined ? new DOMException("The operation was aborted.", "AbortError") : reason;
      var event = new Event("abort");
      if (signal.onabort) signal.onabort(event);
      signal.dispatchEvent(event);
    };
    // The request itself continues, but the caller gets the rejection.
    var realFetch = window.fetch;
    window.fetch = function (input, init) {
      var signal = init && init.signal;
      if (!signal) return realFetch.call(window, input, init);
      var options = Object.assign({}, init);
      delete options.signal;
      return new Promise(function (resolve, reject) {
        if (signal.aborted) return reject(signal.reason);
        signal.addEventListener("abort", function () { reject(signal.reason); });
        realFetch.call(window, input, options).then(resolve, reject);
      });
    };
  }

  if (!window.ResizeObserver) {
    var observers = [], queued = false;
    var checkSizes = function () {
      queued = false;
      observers.slice().forEach(function (o) { o._check(); });
    };
    var queueCheck = function () {
      if (queued || !observers.length) return;
      queued = true;
      // After the frame, when the sizes are known. A read before it would make the engine do the layout twice.
      requestAnimationFrame(function () { setTimeout(checkSizes, 0); });
    };
    window.ResizeObserver = function (callback) { this._callback = callback; this._sizes = new Map(); };
    window.ResizeObserver.prototype = {
      observe: function (el) {
        if (!this._sizes.has(el)) this._sizes.set(el, "");
        if (observers.indexOf(this) === -1) observers.push(this);
        queueCheck();
      },
      unobserve: function (el) { this._sizes.delete(el); },
      disconnect: function () {
        this._sizes.clear();
        observers = observers.filter(function (o) { return o !== this; }, this);
      },
      _check: function () {
        var entries = [], sizes = this._sizes;
        sizes.forEach(function (old, el) {
          var style = getComputedStyle(el), box = el.getBoundingClientRect();
          var width = el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
          var height = el.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
          if (!(el instanceof HTMLElement)) { width = box.width; height = box.height; }
          if (old === width + "x" + height) return;
          sizes.set(el, width + "x" + height);
          entries.push({
            target: el,
            contentRect: { x: 0, y: 0, left: 0, top: 0, width: width, height: height, right: width, bottom: height },
            contentBoxSize: [{ inlineSize: width, blockSize: height }],
            borderBoxSize: [{ inlineSize: box.width, blockSize: box.height }],
          });
        });
        if (entries.length) this._callback(entries, this);
      },
    };
    window.addEventListener("resize", queueCheck);
    new MutationObserver(queueCheck).observe(document,
      { childList: true, subtree: true, characterData: true, attributes: true });
  }

  // ---- 2. Site scripts ----

  // Chromium 63 has no `catch {` (66) and no import.meta (64). Before Chromium 102 there is no
  // Navigation API to stop a reload (see tvshell.js), so the reload calls change instead.
  function lowerReloads(code) {
    return code.replace(/(?:[\w$]+\.)?\blocation\.reload\(\)/g, "window.__tvRestart()");
  }

  // The site draws the full guide again for each channel schedule that arrives: 40 times after the start.
  // This puts the updates together, and lets the remote go first. The first one goes through immediately.
  var updates = new Map(), lastKey = 0;
  legacy.update = function (listeners, value) {
    var u = updates.get(listeners);
    if (!u) updates.set(listeners, u = { last: 0, timer: 0 });
    if (u.timer) return;
    var first = Date.now();
    (function send() {
      var now = Date.now(), wait = u.last + 1000 - now;
      if (now - first < 3000) wait = Math.max(wait, lastKey + 400 - now);
      if (wait > 0) { u.timer = setTimeout(send, wait); return; }
      u.timer = 0;
      u.last = now;
      listeners.forEach(function (listener) { listener(value()); });
    })();
  };
  function lowerUpdates(code) {
    return code.replace(/\bfor\(const (\w+) of ([\w$]+)\)\1\(([\w$]+)\)\}/g, function (all, item, listeners, value, at) {
      if (code.slice(at - value.length - 3, at) !== value + "++;") return all;
      return "window.__legacy.update(" + listeners + ",function(){return " + value + "})}";
    });
  }

  // The site draws all rows of the guide again when the highlight moves. This skips the rows that did not change.
  legacy.row = function (component) {
    if (!component || component.__tvRow) return;
    component.__tvRow = true;
    component.shouldComponentUpdate = function (next) {
      var now = this.props;
      return Object.keys(next).concat(Object.keys(now)).some(function (k) { return next[k] !== now[k]; });
    };
  };
  // The guide cells tell what plays now on each channel. archive.org needs time to give the location of a video, so
  // this asks for it when the highlight comes near a channel, before the site loads the video.
  var playing = {}, askTimer = 0;
  legacy.playing = function (channel, item) {
    if (channel && item && item.id) playing[channel.id] = item.id;
  };
  function askLocations() {
    var row = document.querySelector(".grid-row.highlighted");
    if (!row || !window.__tvLocate) return;
    [row, row.nextElementSibling, row.previousElementSibling].reduce(function (before, r) {
      var id = r && playing[r.getAttribute("data-channel")];
      return id ? before.then(function () { return window.__tvLocate(id); }) : before;
    }, Promise.resolve());
  }
  function lowerGuide(code) {
    return code
      .replace(/function [\w$]+\(\{channel:[\w$]+,channelNumber:[\w$]+,schedule:[^{}]*\bisHighlighted:[^{}]*\}\)\{/,
        "$&window.__legacy.row(this);")
      .replace(/function [\w$]+\(\{channel:([\w$]+),item:([\w$]+),isCurrent:([\w$]+),[^{}]*\}\)\{/,
        "$&$3&&window.__legacy.playing($1,$2);")
      .replace(/function [\w$]+\(\{channel:([\w$]+),cell:([\w$]+),[^{}]*\}\)\{/,
        "$&$2.isCurrent&&window.__legacy.playing($1,$2.onNow);");
  }
  function lowerScript(code, url) {
    return lowerGuide(lowerUpdates(lowerReloads(code)))
      .replace(/\bcatch\s*\{/g, "catch(__unused){")
      .replace(/\bimport\.meta\b/g, "({url:" + JSON.stringify(url) + "})")
      .replace(/\bimport\(/g, "window.__legacy.load(" + JSON.stringify(url) + ",");
  }

  function request(url, type) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open("GET", url, true);
      x.responseType = type || "text";
      x.timeout = 30000;
      x.onload = function () { x.status === 200 ? resolve(x.response) : reject(new Error(url + " answered " + x.status)); };
      x.onerror = x.ontimeout = function () { reject(new Error("could not load " + url)); };
      x.send();
    });
  }

  // Each changed module becomes a blob: URL. A module must have one URL only, or it runs twice.
  var modules = {};
  function moduleBlob(url, source) {
    if (!modules[url]) {
      modules[url] = (source === undefined ? request(url) : Promise.resolve(source)).then(function (code) {
        code = lowerScript(code, url);
        var statement = /\b(from|import)\s*(["'])(\.{0,2}\/[^"'\s]+\.js)\2/g, imports = [], m;
        while ((m = statement.exec(code))) imports.push(new URL(m[3], url).href);
        return Promise.all(imports.map(function (u) { return moduleBlob(u); })).then(function (blobs) {
          var n = 0;
          code = code.replace(statement, function (all, word) { return word + JSON.stringify(blobs[n++]); });
          return URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        });
      });
      // The site tries a failed chunk again.
      modules[url].catch(function () { delete modules[url]; });
    }
    return modules[url];
  }
  legacy.load = function (from, specifier) {
    return moduleBlob(new URL(specifier, from).href).then(function (blob) { return import(blob); });
  };

  // ---- 3. Site CSS ----

  var has = {
    math: supports("width", "min(1px, 2px)"),
    dvh: supports("height", "1dvh"),
    env: supports("padding-top", "env(x, 0px)"),
    inset: supports("inset", "0"),
    logical: supports("margin-inline", "0"),
    clip: supports("overflow", "clip"),
    mask: supports("mask", "none"),
    contents: supports("display", "contents"),
    flexGap: flexGapWorks(),
    is: selectorWorks(":is(a, b)"),
    has: selectorWorks(":has(a)"),
    focusVisible: selectorWorks(":focus-visible"),
    notList: selectorWorks(":not(a, b)"),
  };

  function flexGapWorks() {
    var box = document.createElement("div");
    box.style.cssText = "display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden";
    box.appendChild(document.createElement("div"));
    box.appendChild(document.createElement("div"));
    document.documentElement.appendChild(box);
    var works = box.scrollHeight === 1;
    box.parentNode.removeChild(box);
    return works;
  }

  // Index just after the ")" that closes the "(" at `open`.
  function closing(s, open) {
    var depth = 0, quote = "";
    for (var i = open; i < s.length; i++) {
      var c = s[i];
      if (c === "\\") i++;
      else if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return i + 1;
    }
    return s.length;
  }
  function split(s, separator) {
    var parts = [], depth = 0, quote = "", start = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === "\\") i++;
      else if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth--;
      else if (c === separator && depth === 0) { parts.push(s.slice(start, i)); start = i + 1; }
    }
    parts.push(s.slice(start));
    return parts;
  }

  // min(), max() and clamp() (Chromium 79): the TV screen has a fixed size, so most of them are numbers.
  var UNITS = {
    "": 0, px: 1, vw: innerWidth / 100, vh: innerHeight / 100, dvw: innerWidth / 100, dvh: innerHeight / 100,
    svh: innerHeight / 100, lvh: innerHeight / 100, vmin: Math.min(innerWidth, innerHeight) / 100,
    vmax: Math.max(innerWidth, innerHeight) / 100,
  };
  var rem = 16;

  // Value of a math expression as { n, px }, or null when it needs the element (%, em, var()).
  function evaluate(text) {
    var tokens = text.match(/[a-z-]*\(|[\d.]+(?:e[+-]?\d+)?[a-z%]*|[-+*/(),]|[^\s]/gi) || [], i = 0;
    var BAD = {};
    function args() {
      var list = [sum()];
      while (tokens[i] === ",") { i++; list.push(sum()); }
      if (tokens[i++] !== ")") throw BAD;
      return list;
    }
    function same(list) {
      if (list.some(function (v) { return v.px !== list[0].px; })) throw BAD;
      return list.map(function (v) { return v.n; });
    }
    function value() {
      var t = tokens[i++], m;
      if (t === "-") { var v = value(); return { n: -v.n, px: v.px }; }
      if (t === "+") return value();
      if (t === "(" || t === "calc(") {
        var inner = args();
        if (inner.length !== 1) throw BAD;
        return inner[0];
      }
      if (t === "min(" || t === "max(" || t === "clamp(") {
        var list = args(), n = same(list);
        if (t === "clamp(" && n.length !== 3) throw BAD;
        return {
          n: t === "clamp(" ? Math.max(n[0], Math.min(n[1], n[2])) : Math[t.slice(0, -1)].apply(null, n),
          px: list[0].px,
        };
      }
      if (t && (m = t.match(/^(\d*\.?\d+(?:e[+-]?\d+)?)([a-z%]*)$/i))) {
        var unit = m[2].toLowerCase(), size = unit === "rem" ? rem : UNITS[unit];
        if (size === undefined) throw BAD;
        return { n: m[1] * (unit ? size : 1), px: !!unit };
      }
      throw BAD;
    }
    function product() {
      var a = value();
      while (tokens[i] === "*" || tokens[i] === "/") {
        var op = tokens[i++], b = value();
        if (op === "*" ? a.px && b.px : b.px) throw BAD;
        a = { n: op === "*" ? a.n * b.n : a.n / b.n, px: a.px || b.px };
      }
      return a;
    }
    function sum() {
      var a = product();
      while (tokens[i] === "+" || tokens[i] === "-") {
        var op = tokens[i++], b = product();
        same([a, b]);
        a = { n: op === "+" ? a.n + b.n : a.n - b.n, px: a.px };
      }
      return a;
    }
    try {
      var result = sum();
      return i === tokens.length && isFinite(result.n) ? result : null;
    } catch (e) {
      if (e === BAD) return null;
      throw e;
    }
  }

  function lowerMath(value) {
    var out = "", re = /(^|[^\w-])(min|max|clamp)\(/g, last = 0, m;
    while ((m = re.exec(value))) {
      var start = m.index + m[1].length, open = start + m[2].length, end = closing(value, open);
      var call = value.slice(start, end), number = evaluate(call);
      out += value.slice(last, start);
      if (number) out += +number.n.toFixed(3) + (number.px ? "px" : "");
      else {
        // Not a number before layout. Take the preferred value of clamp(), and else the
        // argument that is not only a percentage.
        var list = split(value.slice(open + 1, end - 1), ",");
        var pick = m[2] === "clamp" ? list[1]
          : list.filter(function (a) { return !/^\s*[\d.]+%\s*$/.test(a); })[0] || list[0];
        out += "calc(" + lowerMath(pick).trim() + ")";
      }
      last = re.lastIndex = end;
    }
    return out + value.slice(last);
  }

  function lowerValue(value) {
    if (!has.math && /\b(min|max|clamp)\(/.test(value)) value = lowerMath(value);
    if (!has.dvh) value = value.replace(/([\d.])[dsl]v([hw])\b/g, "$1v$2");
    if (!has.env) {
      for (var at; (at = value.search(/\benv\(/)) !== -1;) {
        var end = closing(value, at + 3), fallback = split(value.slice(at + 4, end - 1), ",").slice(1).join(",").trim();
        value = value.slice(0, at) + (fallback || "0px") + value.slice(end);
      }
    }
    return value;
  }

  // "a b" -> [a, b], "a" -> [a, a]
  function pair(value) {
    var parts = split(value.replace(/\s+/g, " ").trim(), " ");
    return [parts[0], parts.length > 1 ? parts[1] : parts[0]];
  }

  function lowerDeclaration(text) {
    var colon = text.indexOf(":");
    if (colon === -1) return text;
    var name = text.slice(0, colon).trim(), raw = text.slice(colon + 1), value = lowerValue(raw);
    var important = /\s*!important\s*$/.test(value) ? "!important" : "";
    var plain = important ? value.replace(/\s*!important\s*$/, "") : value;
    function put(n, v) { return n + ":" + v + important; }
    var p, m;

    if (name === "inset" && !has.inset) {
      p = split(plain.replace(/\s+/g, " ").trim(), " ");
      return [put("top", p[0]), put("right", p[1] || p[0]), put("bottom", p[2] || p[0]), put("left", p[3] || p[1] || p[0])].join(";");
    }
    if (!has.logical && (m = name.match(/^(margin|padding)-(inline|block)$/))) {
      p = pair(plain);
      return m[2] === "inline"
        ? put(m[1] + "-left", p[0]) + ";" + put(m[1] + "-right", p[1])
        : put(m[1] + "-top", p[0]) + ";" + put(m[1] + "-bottom", p[1]);
    }
    if (!has.clip && /^overflow(-[xy])?$/.test(name) && plain.trim() === "clip") return put(name, "hidden");
    if (!has.mask && name === "mask") return put("-webkit-mask", plain) + ";" + put(name, plain);
    if (!has.flexGap && (m = name.match(/^(row-|column-)?gap$/))) {
      // `gap` still works in a grid. The custom properties are for spaceFlexItems().
      p = m[1] ? [plain, plain] : pair(plain);
      return put("grid-" + name, plain) + ";" + put(name, plain) +
        (m[1] === "column-" ? "" : ";" + put("--gap-row", p[0])) +
        (m[1] === "row-" ? "" : ";" + put("--gap-column", p[1]));
    }
    return value === raw ? text : name + ":" + value;
  }

  // `a:has(b) c` (Chromium 105) -> `a[data-has-1] c`. markHas() sets the attribute.
  var hasRules = [];
  function lowerHas(selector) {
    for (var at; (at = selector.indexOf(":has(")) !== -1;) {
      var end = closing(selector, at + 4), inner = selector.slice(at + 5, end - 1);
      var subject = selector.slice(0, at).replace(/:not\($/, "");
      if (/[\s>+~]$|^$/.test(subject)) subject += "*";
      var find = split(inner, ",").map(function (s) { return ":scope " + s.trim(); }).join(",");
      if (!selectorWorks(subject) || !selectorWorks(find)) return selector;
      for (var n = 0; n < hasRules.length; n++) {
        if (hasRules[n].subject === subject && hasRules[n].find === find) break;
      }
      if (n === hasRules.length) hasRules.push({ subject: subject, find: find });
      selector = selector.slice(0, at) + "[data-has-" + n + "]" + selector.slice(end);
    }
    return selector;
  }
  // Marks the subjects that the DOM changes can affect, or all of them without `records`. The guide has
  // thousands of elements and changes all the time, so a search of the full page for each change is too slow.
  // In order: the subject of a rule can use the attribute of an earlier rule.
  function markHas(records) {
    var root = document.documentElement, up = new Set(), down = new Set();
    function addUp(el) { for (; el && !up.has(el); el = el.parentElement) up.add(el); }
    if (!Array.isArray(records)) down.add(root);
    else records.forEach(function (r) {
      addUp(r.target);
      if (r.type === "attributes") down.add(r.target);
      else r.addedNodes.forEach(function (n) { if (n.nodeType === 1 && root.contains(n)) down.add(n); });
    });
    var all = down.has(root);
    if (all) down = new Set([root]);

    hasRules.forEach(function (rule, n) {
      var name = "data-has-" + n, subjects = new Set();
      // Most rules are for a look (a class on <html>) that is not on.
      if (rule.root === undefined) rule.root = (rule.subject.match(/^html[^\s>+~]*(?=[\s>])/) || [""])[0];
      if (rule.root && !root.matches(rule.root)) {
        if (all) document.querySelectorAll("[" + name + "]").forEach(function (el) { el.removeAttribute(name); });
        return;
      }
      // A change can also affect the siblings of the element.
      if (rule.siblings === undefined) rule.siblings = /[+~]|:(first|last|nth|only|empty)/.test(rule.subject);
      up.forEach(function (el) { if (el.matches(rule.subject)) subjects.add(el); });
      down.forEach(function (el) {
        var within = rule.siblings && el.parentElement || el;
        if (within.matches(rule.subject)) subjects.add(within);
        within.querySelectorAll(rule.subject).forEach(function (e) { subjects.add(e); });
        // These can have the attribute from before the change.
        if (el.hasAttribute(name)) subjects.add(el);
        el.querySelectorAll("[" + name + "]").forEach(function (e) { subjects.add(e); });
      });
      subjects.forEach(function (el) {
        var on = el.matches(rule.subject) && !!el.querySelector(rule.find);
        if (on === el.hasAttribute(name)) return;
        if (on) el.setAttribute(name, ""); else el.removeAttribute(name);
        down.add(el);
      });
    });
  }

  // One selector -> the list of selectors without :is(), :where() and :not(a, b).
  function expandSelector(selector) {
    if (!has.focusVisible) selector = selector.replace(/:focus-visible/g, ":focus");
    if (!has.notList) {
      for (var from = 0, at; (at = selector.indexOf(":not(", from)) !== -1; from = at + 5) {
        var close = closing(selector, at + 4), inner = split(selector.slice(at + 5, close - 1), ",");
        var chain = inner.map(function (s) {
          s = s.trim();
          // :not(svg *) and the like: old engines take only a compound selector here.
          return /[\s>+~]/.test(s.replace(/\([^)]*\)|\[[^\]]*\]/g, "")) ? "" : ":not(" + s + ")";
        }).join("");
        selector = selector.slice(0, at) + chain + selector.slice(close);
        if (!chain) from = at - 5;
      }
    }
    if (has.is) return [selector];
    var m = selector.match(/:(is|where)\(/);
    if (!m) return [selector];
    var open = m.index + m[0].length - 1, end = closing(selector, open);
    var before = selector.slice(0, m.index), after = selector.slice(end), out = [];
    split(selector.slice(open + 1, end - 1), ",").forEach(function (option) {
      option = option.trim();
      // A tag name must come first in its compound: ".a:is(button)" -> "button.a".
      var compound = before.match(/[^\s>+~(]*$/)[0], joined = before + option + after;
      if (compound && /^[a-z*]/i.test(option)) {
        joined = before.slice(0, before.length - compound.length) + option + compound + after;
      }
      out = out.concat(expandSelector(joined));
    });
    return out;
  }

  function lowerSelectors(prelude) {
    if (!/:(is|where|has|not|focus-visible)\b/.test(prelude)) return prelude;
    var list = [];
    split(prelude, ",").forEach(function (s) { list = list.concat(expandSelector(s.trim())); });
    if (!has.has) list = list.map(lowerHas);
    // One selector that the engine does not know makes it drop the full rule.
    return list.filter(selectorWorks).join(",");
  }

  var gapClasses = {}, autoMargins = [];
  function keyClasses(prelude) {
    return split(prelude, ",").map(function (s) {
      var classes = s.replace(/\([^)]*\)/g, "").match(/[^\s>+~]*$/)[0].match(/\.[\w-]+/g);
      return classes ? classes[classes.length - 1].slice(1) : "";
    }).filter(Boolean);
  }

  function lowerRule(prelude, body) {
    var selectors = lowerSelectors(prelude);
    if (!selectors) return "";
    var out = split(body, ";").map(lowerDeclaration).join(";");
    if (!has.flexGap) {
      if (/--gap-(row|column):/.test(out)) keyClasses(selectors).forEach(function (c) { gapClasses[c] = true; });
      if (/(^|;)\s*margin-left:\s*auto|(^|;)\s*margin:[^;]*auto/.test(out)) {
        autoMargins.push(selectors);
      }
    }
    return selectors + "{" + out + "}";
  }

  function lowerBlock(css) {
    var out = "", start = 0, i = 0;
    while (i < css.length) {
      var c = css[i];
      if (c === "\\") i += 2;
      else if (c === '"' || c === "'") { i = css.indexOf(c, i + 1) + 1 || css.length; }
      else if (c === "(") i = closing(css, i);
      else if (c === ";") { out += css.slice(start, i + 1); start = ++i; }
      else if (c === "{") {
        var prelude = css.slice(start, i).trim(), depth = 1, bodyStart = ++i;
        for (; i < css.length && depth; i++) {
          c = css[i];
          if (c === "\\") i++;
          else if (c === '"' || c === "'") i = css.indexOf(c, i + 1);
          else if (c === "{") depth++;
          else if (c === "}") depth--;
          if (i === -1) i = css.length;
        }
        var body = css.slice(bodyStart, i - 1);
        if (/^@(media|supports|layer|container)\b/.test(prelude)) out += prelude + "{" + lowerBlock(body) + "}";
        else if (prelude[0] === "@") out += prelude + "{" + body + "}";
        else out += lowerRule(prelude, body);
        start = i;
      } else i++;
    }
    return out + css.slice(start);
  }

  function lowerCss(css, url) {
    css = css.replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/url\((["']?)(\.{0,2}\/[^"')]+)\1\)/g, function (all, quote, path) {
        return "url(" + quote + new URL(path, url).href + quote + ")";
      });
    var root = css.match(/(?:^|[},])html(?:,body)?\{[^}]*?font-size:([\d.]+)px/);
    if (root) rem = +root[1];
    return lowerBlock(css);
  }

  // Chromium 63 crashes when it draws an animated GIF that is still loading (the TV static of the
  // home page). A data: URL gives it all frames at once. Without the file, there is no picture.
  function inlineGifs(css) {
    var re = /url\((["']?)([^"')]+\.gif)\1\)/g, files = {}, m;
    while ((m = re.exec(css))) files[m[2]] = "none";
    return Promise.all(Object.keys(files).map(function (file) {
      return request(new URL(file, SITE).href, "blob").then(function (blob) {
        return new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onloadend = function () {
            if (reader.result) files[file] = "url(" + reader.result + ")";
            resolve();
          };
          reader.readAsDataURL(blob);
        });
      }).catch(function () {});
    })).then(function () {
      // One copy of each file, because the CSS uses it several times.
      function name(file) { return "--file" + file.replace(/\W/g, "-"); }
      css = css.replace(re, function (all, quote, file) { return "var(" + name(file) + ")"; });
      return css + ":root{" + Object.keys(files).map(function (f) { return name(f) + ":" + files[f]; }).join(";") + "}";
    });
  }
  function getCss(url) {
    return request(url).then(function (css) {
      css = lowerCss(css, url);
      return has.contents ? css : inlineGifs(css);
    });
  }

  // Before the site's rules, so that an element does not take the gap of a parent.
  function gapReset(classes) {
    var list = Object.keys(classes);
    return list.length ? "." + list.join(",.") + "{--gap-row:0px;--gap-column:0px}" +
      "[data-gap-before=Right]::before{margin-right:calc(var(--gap-column))!important}" +
      "[data-gap-before=Bottom]::before{margin-bottom:calc(var(--gap-row))!important}" +
      "[data-gap-after=Left]::after{margin-left:calc(var(--gap-column))!important}" +
      "[data-gap-after=Top]::after{margin-top:calc(var(--gap-row))!important}" : "";
  }

  // The site's player bar is a grid whose items sit in `display: contents` wrappers (Chromium 65).
  // Here each wrapper is a layer on top of that grid with the same rows and columns. A layer cannot
  // see the automatic sizes of another layer: the row of the description gets a fixed height,
  // and placeClock() measures where the elapsed time goes.
  function pagePatches() {
    // Engines without flex gap also shrink the heading of the text pages to nothing.
    var patches = has.flexGap ? "" : ".about-main>*{flex-shrink:0}";
    // Old engines give each element after a moving one its own layer: 400 layers in the guide for the snow on
    // one channel. The progress bar moves less than a pixel each second, but its transition does a layout of the
    // page for each frame.
    patches += ".grid-row *,.grid-row *::before,.grid-row *::after{animation:none!important;will-change:auto!important}" +
      ".grid-row[data-away]>*{display:none!important}" +
      ".vcr-bar-fill,.vcr-bar-thumb{transition:none!important}" +
      ".app--guide .stage-info-col,.app--guide .tv-grid{contain:layout paint}";
    if (has.contents) return patches;
    var watch = "html.theme-8s.tv .stage--watch ", wide = "html.theme-8s.tv:not(.crt) .stage--watch .stage-video-col ";
    return patches + ".app>.app--guide{min-height:0;height:auto}" + // has an inline display:contents
      [".stage-player-header", ".stage-player-info", ".desc-box", ".player-info-current", ".player-info-title-row",
      ".vcr-progress", ".stage-keys"].map(function (c) { return watch + c; }).join(",") +
      "{display:grid;position:absolute;top:0;right:0;bottom:0;left:0;width:auto;height:auto;max-width:none;max-height:none;" +
      "margin:0;padding:0;border:0;background:none;box-shadow:none;overflow:visible;" +
      "grid-template-columns:inherit;grid-template-rows:inherit;grid-gap:0}" +
      "html.theme-8s.tv:not(.crt) .stage--watch .stage-video-col{grid-template-rows:minmax(0,1fr) calc(var(--u) * 4) " +
      "calc(var(--u) * 28) calc(var(--8s-text-lh) * 2) calc(var(--u) * 34) calc(var(--u) * 4) var(--tv-y)}" +
      watch + ".player-info-title-row .tvma-tag{display:none}" + // a newer engine draws it behind the video
      wide + ".vcr-elapsed," + wide + ".vcr-remaining{grid-column:3 / 8;justify-self:start}" +
      wide + ".vcr-elapsed{margin-left:calc(var(--name-end, 0px) + var(--u) * 18)}" +
      wide + ".vcr-remaining{margin-left:calc(var(--elapsed-end, 0px) + var(--u) * 8)}";
  }
  function placeClock() {
    var bar = document.querySelector(".stage--watch .stage-video-col");
    var number = bar && bar.querySelector(".player-channel-surf"), name = bar && bar.querySelector(".player-channel-name");
    if (!number || !name) return;
    var left = number.getBoundingClientRect().left, elapsed = bar.querySelector(".vcr-elapsed");
    function put(property, el) {
      var end = Math.round(el.getBoundingClientRect().right - left) + "px";
      if (bar.style.getPropertyValue(property) !== end) bar.style.setProperty(property, end);
    }
    put("--name-end", name);
    if (elapsed) put("--elapsed-end", elapsed);
  }

  // ---- 4. Flex gap (Chromium 84) ----

  // Puts margins between the items of each flex box that has a gap. Runs before the next paint.
  var given = new WeakMap(); // item -> the margin properties set here
  function marginWrite(item, side, gap) {
    var name = "margin" + side, base = getComputedStyle(item)[name];
    return function () {
      item.style[name] = base === "0px" ? "calc(" + gap + ")" : "calc(" + base + " + (" + gap + "))";
      given.set(item, (given.get(item) || []).concat(name));
    };
  }
  function clearMargins(item) {
    (given.get(item) || []).forEach(function (name) { item.style[name] = ""; });
    given.delete(item);
  }
  function zero(gap) { return !gap || /^0(\.0+)?(px)?$/.test(gap); }

  function inFlow(style) {
    return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed";
  }
  function hasPseudo(box, pseudo) {
    var style = getComputedStyle(box, pseudo);
    return !!style.content && style.content !== "none" && style.content !== "normal" && inFlow(style);
  }
  function hasAutoMargin(item) {
    return autoMargins.some(function (selectors) { return item.matches(selectors); });
  }

  // First all changes, then all reads, then all changes again: a read after a change makes the engine
  // calculate the styles of the page again.
  function spaceBoxes(boxes) {
    var writes = [], wraps = [];
    boxes.forEach(function (box) {
      for (var i = 0; i < box.children.length; i++) clearMargins(box.children[i]);
      if (box.hasAttribute("data-gap-before")) box.removeAttribute("data-gap-before");
      if (box.hasAttribute("data-gap-after")) box.removeAttribute("data-gap-after");
    });
    boxes.forEach(function (box) { spaceItems(box, writes, wraps); });
    writes.forEach(function (write) { write(); });
    wraps.forEach(function (wrap) { wrap(); });
  }

  function spaceItems(box, writes, wraps) {
    var i, items = [], style = getComputedStyle(box);
    if (style.display !== "flex" && style.display !== "inline-flex") return;
    var row = style.getPropertyValue("--gap-row").trim(), column = style.getPropertyValue("--gap-column").trim();
    var vertical = style.flexDirection.indexOf("column") === 0, reverse = /reverse/.test(style.flexDirection);
    var gap = vertical ? row : column, wrap = style.flexWrap;
    if (zero(gap) && (zero(row) || wrap === "nowrap")) return;

    var order = new Map();
    box.childNodes.forEach(function (node) {
      if (node.nodeType === 3) { if (node.data.trim()) items.push(null); return; } // text is an item without a margin
      if (node.nodeType !== 1) return;
      var s = getComputedStyle(node);
      if (!inFlow(s)) return;
      items.push(node);
      order.set(node, +s.order || 0);
    });
    items = items.map(function (item, n) { return { item: item, n: n, order: order.get(item) || 0 }; })
      .sort(function (a, b) { return a.order - b.order || a.n - b.n; })
      .map(function (x) { return x.item; });
    if (!zero(gap)) {
      for (i = 1; i < items.length; i++) {
        var item = items[i], before = items[i - 1];
        // margin-left:auto already makes the space.
        if (item && !vertical && getComputedStyle(item).marginLeft !== "0px" && hasAutoMargin(item)) continue;
        if (item) writes.push(marginWrite(item, vertical ? (reverse ? "Bottom" : "Top") : (reverse ? "Right" : "Left"), gap));
        else if (before) writes.push(marginWrite(before, vertical ? "Bottom" : "Right", gap));
      }
      if (items.length && !reverse) {
        if (hasPseudo(box, "::before")) writes.push(function () { box.setAttribute("data-gap-before", vertical ? "Bottom" : "Right"); });
        if (hasPseudo(box, "::after")) writes.push(function () { box.setAttribute("data-gap-after", vertical ? "Top" : "Left"); });
      }
    }
    if (!vertical && wrap === "wrap") wraps.push(function () { spaceLines(items, row); });
  }
  function spaceLines(items, row) {
    var first = items.filter(Boolean)[0], top = first && first.offsetTop + first.offsetHeight, last = top, wrapped = [];
    items.forEach(function (item) {
      if (!item || item.offsetTop < top) return;
      wrapped.push({ item: item, start: item.offsetTop >= last });
      last = Math.max(last, item.offsetTop + item.offsetHeight);
    });
    wrapped.forEach(function (w) {
      if (w.start) w.item.style.marginLeft = "";
      if (!zero(row)) marginWrite(w.item, "Top", row)();
    });
  }

  var gapSelector = "";
  function setGapSelector() { gapSelector = Object.keys(gapClasses).map(function (c) { return "." + c; }).join(","); }
  function spaceWithin(roots, boxes) {
    if (!gapSelector) return;
    function add(box) { if (!box.closest("[data-away]")) boxes.add(box); }
    roots.forEach(function (el) {
      if (el.nodeType !== 1 || !el.isConnected && !document.contains(el)) return;
      if (el.parentElement && el.parentElement.matches(gapSelector)) add(el.parentElement);
      if (el.matches(gapSelector)) add(el);
      el.querySelectorAll(gapSelector).forEach(add);
    });
    if (boxes.size) spaceBoxes(boxes);
  }
  function watchFlexGaps() {
    new MutationObserver(function (records) {
      var roots = new Set(), boxes = new Set();
      records.forEach(function (r) {
        if (r.type === "attributes") { roots.add(r.target); return; }
        if (r.target.nodeType === 1 && gapSelector && r.target.matches(gapSelector)) roots.add(r.target);
        r.addedNodes.forEach(function (n) { roots.add(n); });
      });
      spaceWithin(roots, boxes);
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    window.addEventListener("resize", function () { spaceWithin([document.documentElement], new Set()); });
  }

  // ---- 5. The rows of the guide ----

  // The guide has 43 channels and shows 6. This hides the content of the rows that are more than a screen away,
  // like content-visibility (Chromium 85). The row itself keeps its height, so the scroll position stays correct.
  var away = { grid: null, rows: null, state: "", off: false };
  function placeRows() {
    var grid = away.grid, rows = away.rows, view = grid.getBoundingClientRect(), shown = [], hidden = [];
    if (!view.height) return;
    var boxes = [].map.call(rows, function (row) { return row.getBoundingClientRect(); });
    boxes.forEach(function (box, n) {
      var near = box.bottom > view.top - view.height && box.top < view.bottom + view.height;
      if (near === !rows[n].hasAttribute("data-away")) return;
      (near ? shown : hidden).push(rows[n]);
    });
    shown.forEach(function (row) { row.removeAttribute("data-away"); });
    var height = hidden.length && !away.checked ? grid.scrollHeight : 0;
    hidden.forEach(function (row) { row.setAttribute("data-away", ""); });
    if (height) {
      away.checked = true;
      if (grid.scrollHeight !== height) { // the content sets the height of a row
        away.off = true;
        shown = [].filter.call(rows, function (row) { return row.hasAttribute("data-away"); });
        shown.forEach(function (row) { row.removeAttribute("data-away"); });
      }
    }
    if (!has.flexGap && shown.length) spaceWithin(shown, new Set());
  }
  function checkRows() {
    var grid = document.querySelector(".tv-grid");
    if (!grid || away.off) return;
    if (grid !== away.grid) {
      away = { grid: grid, rows: grid.getElementsByClassName("grid-row"), state: "", off: false, checked: false };
      // This event comes before the frame, so the rows are there when the guide moves.
      grid.addEventListener("scroll", function () { if (!away.off && away.grid === grid) placeRows(); });
    }
    var app = grid.closest(".app"), state = away.rows.length + document.documentElement.className + (app && app.className);
    if (state === away.state) return;
    away.state = state;
    if (away.rows.length) placeRows();
  }
  function watchRows() {
    new MutationObserver(checkRows).observe(document,
      { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", function () { away.state = ""; checkRows(); });
  }

  // ---- 6. The page ----

  // boot.js calls this with the site's HTML and gets back HTML that this engine can run.
  legacy.prepare = function (html) {
    var jobs = [], entry = "", state;
    html = lowerReloads(html).replace(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"[^>]*><\/script>/i, function (all, src) {
      entry = new URL(src, SITE).href;
      return "";
    });
    if (!entry) return Promise.reject(new Error("The site has no module script"));
    var links = /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"[^>]*>/gi, m;
    while ((m = links.exec(html))) jobs.push({ tag: m[0], url: new URL(m[1], SITE).href });
    return Promise.all([request(entry)].concat(jobs.map(function (j) { return getCss(j.url); }))).then(function (texts) {
      jobs.forEach(function (j, n) {
        var css = texts[n + 1].replace(/<\/style/gi, "<\\/style");
        html = html.replace(j.tag, function () { return "<style>" + css + pagePatches() + "</style>"; });
      });
      state = { entry: entry, code: texts[0], rem: rem, gaps: gapClasses, autos: autoMargins, has: hasRules };
      window.__legacyState = state;
      html = html.replace(/<head[^>]*>/i, function (tag) { return tag + "<style>" + gapReset(gapClasses) + "</style>"; });
      return html.replace(/<\/body>/i, function (tag) { return "<script>window.__legacy.run()</script>" + tag; });
    });
  };

  // Starts the site in the written page. `run` is called at the end of <body>.
  legacy.run = function () {
    var state = window.__legacyState;
    rem = state.rem;
    gapClasses = state.gaps;
    autoMargins = state.autos;
    hasRules = state.has;
    // Here and not at the top of the file: document.open() removes the listeners on window.
    window.addEventListener("keydown", function () {
      lastKey = Date.now();
      clearTimeout(askTimer);
      askTimer = setTimeout(askLocations, 200);
    }, true);
    if (!has.has) {
      // Before the gap observer, because these rules can change a gap.
      new MutationObserver(markHas).observe(document,
        { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "open"] });
    }
    if (!has.flexGap) setGapSelector();
    watchRows(); // before the gap observer, which skips the hidden rows
    if (!has.flexGap) watchFlexGaps();
    if (!has.contents) {
      new MutationObserver(placeClock).observe(document, { childList: true, subtree: true });
      setInterval(placeClock, 1000); // the width of the time text changes
    }

    // The CSS of a page that the site loads later comes as a <link> in <head>.
    var append = document.head.appendChild;
    document.head.appendChild = function (node) {
      if (node.tagName !== "LINK" || node.rel !== "stylesheet" || !/\/assets\/[^/]+\.css/.test(node.href)) {
        return append.call(document.head, node);
      }
      getCss(node.href).then(function (css) {
        var style = document.createElement("style");
        style.textContent = gapReset(gapClasses) + css;
        append.call(document.head, style);
        markHas();
        setGapSelector();
        node.dispatchEvent(new Event("load"));
      }, function () { node.dispatchEvent(new Event("error")); });
      return node;
    };

    moduleBlob(state.entry, state.code).then(function (blob) { return import(blob); }).catch(function (e) {
      console.error("The site did not start:", e);
      setTimeout(window.__tvRestart, 10000);
    });
    state.code = "";
  };
})();
