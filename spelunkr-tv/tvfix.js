// Samsung's TV media player fails (MEDIA_ERR_NETWORK) when it seeks inside a file behind
// archive.org's 302 redirect, and spelunkr always seeks to the live offset. Point every
// archive.org/download URL straight at the storage server from the item's metadata.
(function () {
  if (window.__spelunkrTvFix) return;
  window.__spelunkrTvFix = true;

  var DOWNLOAD = /^https?:\/\/archive\.org\/download\/([^/?#]+)\/([^?#]+)(.*)$/;
  var TIMEOUT = 8000;
  var locations = {}; // item -> its folder on the storage server
  var requests = {};  // item -> the promise of a request that runs

  // Never blocks: archive.org can take seconds to answer, and a synchronous request stops the full app.
  function locate(id) {
    if (locations[id]) return Promise.resolve(locations[id]);
    if (requests[id]) return requests[id];
    return requests[id] = new Promise(function (resolve) {
      var x = new XMLHttpRequest();
      x.open("GET", "https://archive.org/metadata/" + encodeURIComponent(id), true);
      x.timeout = TIMEOUT;
      x.onloadend = function () {
        delete requests[id]; // after an error, the next call asks again
        try {
          if (x.status === 200) {
            var m = JSON.parse(x.responseText);
            var alt = m.alternate_locations && m.alternate_locations.servers && m.alternate_locations.servers[0];
            var server = (alt && alt.server) || m.server || m.d1;
            var dir = (alt && alt.dir) || m.dir;
            if (server && dir) locations[id] = "https://" + server + dir + "/";
          }
        } catch (e) { /* keep the original URL */ }
        resolve(locations[id]);
      };
      x.send();
    });
  }
  // legacy.js calls this for the channels that the viewer can go to next.
  window.__tvLocate = locate;

  // The site compares src/currentSrc with the URL it set (and sets it again when they differ),
  // so the getters give back the original URL.
  var original = new WeakMap();
  // A <video> that waits for the location: the URL, and what the site did in the meantime.
  var waiting = new WeakMap();

  function setSrc(el, value, write) {
    cancel(el);
    var m = value.match(DOWNLOAD);
    if (!m) { original.delete(el); write(value); return; }
    var id = decodeURIComponent(m[1]);
    function finish(base) {
      var url = base ? base + m[2] + m[3] : value;
      if (base) original.set(el, { from: value, to: new URL(url).href });
      else original.delete(el);
      write(url);
    }
    if (locations[id]) { finish(locations[id]); return; }
    var w = { url: new URL(value).href, time: null, plays: [] };
    waiting.set(el, w);
    locate(id).then(function (base) {
      if (waiting.get(el) !== w) return;
      waiting.delete(el);
      finish(base);
      if (w.time !== null) el.currentTime = w.time;
      if (w.plays.length) {
        var started = el.play();
        w.plays.forEach(function (p) { started.then(p.resolve, p.reject); });
      }
    });
  }
  function stopPlays(w) {
    w.plays.splice(0).forEach(function (p) { p.reject(new DOMException("The play() request was interrupted", "AbortError")); });
  }
  function cancel(el) {
    var w = waiting.get(el);
    if (!w) return;
    waiting.delete(el);
    stopPlays(w);
  }
  function readSrc(el, real) {
    var w = waiting.get(el), o = original.get(el);
    return w ? w.url : o && real === o.to ? o.from : real;
  }

  // While a <video> waits, it still has the previous file. The site must not see the events of that file.
  ["loadedmetadata", "canplay", "playing", "waiting", "error"].forEach(function (name) {
    window.addEventListener(name, function (e) { if (waiting.has(e.target)) e.stopImmediatePropagation(); }, true);
  });
  var media = HTMLMediaElement.prototype, play = media.play, pause = media.pause, load = media.load;
  media.play = function () {
    var w = waiting.get(this);
    if (!w) return play.call(this);
    return new Promise(function (resolve, reject) { w.plays.push({ resolve: resolve, reject: reject }); });
  };
  media.pause = function () {
    var w = waiting.get(this);
    if (w) stopPlays(w);
    return pause.call(this);
  };
  media.load = function () { if (!waiting.has(this)) load.call(this); };
  var currentTime = Object.getOwnPropertyDescriptor(media, "currentTime");
  Object.defineProperty(media, "currentTime", {
    configurable: true,
    enumerable: currentTime.enumerable,
    get: currentTime.get,
    set: function (v) {
      var w = waiting.get(this);
      if (w) w.time = v; else currentTime.set.call(this, v);
    },
  });

  var src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
  Object.defineProperty(HTMLMediaElement.prototype, "src", {
    configurable: true,
    enumerable: src.enumerable,
    get: function () { return readSrc(this, src.get.call(this)); },
    set: function (v) {
      var el = this;
      if (el.tagName !== "VIDEO") return src.set.call(el, v);
      setSrc(el, String(v), function (u) { src.set.call(el, u); });
    },
  });

  var currentSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentSrc");
  Object.defineProperty(HTMLMediaElement.prototype, "currentSrc", {
    configurable: true,
    enumerable: currentSrc.enumerable,
    get: function () { return readSrc(this, currentSrc.get.call(this)); },
  });

  var setAttribute = Element.prototype.setAttribute;
  var getAttribute = Element.prototype.getAttribute;
  var removeAttribute = Element.prototype.removeAttribute;
  Element.prototype.removeAttribute = function (name) {
    if (this.tagName === "VIDEO" && String(name).toLowerCase() === "src") cancel(this);
    return removeAttribute.call(this, name);
  };
  Element.prototype.setAttribute = function (name, value) {
    var el = this;
    if (el.tagName !== "VIDEO" || String(name).toLowerCase() !== "src") return setAttribute.call(el, name, value);
    setSrc(el, String(value), function (u) { setAttribute.call(el, name, u); });
  };
  Element.prototype.getAttribute = function (name) {
    var v = getAttribute.call(this, name);
    return this.tagName === "VIDEO" && String(name).toLowerCase() === "src" ? readSrc(this, v) : v;
  };
})();
