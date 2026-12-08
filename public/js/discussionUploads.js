/* Files for class discussions (loaded by classDiscussions.js when someone adds a file). Everything goes straight to private
   storage: this script asks the server for a short-lived upload address, sends the file with progress (and a way to cancel), and
   asks the server to check it. Pictures are made smaller here first (at most 1600 px, WebP or JPEG, no camera or location data);
   a video gets a poster taken from one of its frames. The server checks every file again (size, first bytes, macros, scripts). */
(function () {
  'use strict';
  if (window.ManagiraDiscussionUploads) return;

  var MB = 1048576;
  var KINDS = {
    image: { exts: ['.jpg', '.jpeg', '.png', '.gif', '.webp'], mb: 15, label: 'a picture' },
    video: { exts: ['.mp4', '.m4v', '.mov', '.webm', '.ogv'], mb: 250, label: 'a video' },
    audio: { exts: ['.mp3', '.m4a', '.wav', '.ogg', '.oga', '.weba', '.aac'], mb: 50, label: 'a recording' },
    file: { exts: ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.rtf'], mb: 25, label: 'a document' }
  };
  var ACCEPT = Object.keys(KINDS).reduce(function (a, k) { return a.concat(KINDS[k].exts); }, []);
  var SIDE = 1600;

  function extOf(name) { var m = /\.[A-Za-z0-9]+$/.exec(String(name || '')); return m ? m[0].toLowerCase() : ''; }
  function kindOf(name) { var e = extOf(name); return Object.keys(KINDS).filter(function (k) { return KINDS[k].exts.indexOf(e) >= 0; })[0] || null; }
  // null when the file may be sent, otherwise words for why not.
  function problem(file) {
    var kind = kindOf(file.name);
    if (!kind) return file.name + ': only pictures, videos, recordings, PDF, Word, Excel, PowerPoint, text and CSV files can be sent.';
    if (!file.size) return file.name + ': it is empty.';
    if (file.size > KINDS[kind].mb * MB) return file.name + ': it is over ' + KINDS[kind].mb + ' MB for ' + KINDS[kind].label + '.';
    return null;
  }

  function canvasBlob(canvas, type, quality) {
    return new Promise(function (resolve) { canvas.toBlob(function (b) { resolve(b); }, type, quality); });
  }
  // A picture, drawn again at most 1600 px on a side as WebP (JPEG where WebP can't be made). Dropping the original bytes drops the
  // camera and location data. Rejects when the browser can't read it.
  function shrinkImage(file) {
    var bitmapP = window.createImageBitmap
      ? createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); })
      : new Promise(function (resolve, reject) { var img = new Image(); var url = URL.createObjectURL(file); img.onload = function () { URL.revokeObjectURL(url); resolve(img); }; img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('read')); }; img.src = url; });
    return bitmapP.then(function (bmp) {
      var w = bmp.width, h = bmp.height, scale = Math.min(1, SIDE / Math.max(w, h));
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
      var ctx = canvas.getContext('2d');
      var png = extOf(file.name) === '.png' || extOf(file.name) === '.gif' || extOf(file.name) === '.webp';
      if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      if (bmp.close) bmp.close();
      return canvasBlob(canvas, 'image/webp', 0.82).then(function (blob) {
        if (blob && blob.type === 'image/webp') return { blob: blob, ext: '.webp', width: canvas.width, height: canvas.height };
        return canvasBlob(canvas, 'image/jpeg', 0.84).then(function (jpeg) { return { blob: jpeg, ext: '.jpg', width: canvas.width, height: canvas.height }; });
      });
    });
  }
  // One frame of a video as a small picture (best effort: a video the browser can't show just gets no poster).
  function videoPoster(file) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file), v = document.createElement('video'), done = false;
      function finish(blob) { if (done) return; done = true; URL.revokeObjectURL(url); v.removeAttribute('src'); v.load(); resolve(blob || null); }
      var timer = setTimeout(function () { finish(null); }, 6000);
      v.muted = true; v.playsInline = true; v.preload = 'metadata';
      v.addEventListener('error', function () { clearTimeout(timer); finish(null); });
      v.addEventListener('loadedmetadata', function () { try { v.currentTime = Math.min(1, (v.duration || 1) / 10); } catch (e) { finish(null); } });
      v.addEventListener('seeked', function () {
        try {
          var w = v.videoWidth || 640, h = v.videoHeight || 360, scale = Math.min(1, 480 / Math.max(w, h));
          var c = document.createElement('canvas'); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
          c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
          c.toBlob(function (b) { clearTimeout(timer); finish(b); }, 'image/jpeg', 0.7);
        } catch (e) { clearTimeout(timer); finish(null); }
      });
      v.src = url;
    });
  }

  function json(xhrOrRes) { try { return JSON.parse(xhrOrRes); } catch (e) { return null; } }
  function call(method, url, body, form) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      var payload = null;
      if (form) payload = form; else if (body !== undefined) { xhr.setRequestHeader('Content-Type', 'application/json'); payload = JSON.stringify(body); }
      xhr.onload = function () {
        var data = json(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && data && data.success !== false) return resolve(data);
        var err = new Error((data && data.message) || (xhr.status === 0 || !data ? 'Your session may have ended. Reload the page and try again.' : "That didn't work. Try again."));
        err.status = xhr.status; err.code = data && data.code; reject(err);
      };
      xhr.onerror = function () { var e = new Error("We couldn't reach Managira. Check your connection and try again."); e.status = 0; reject(e); };
      xhr.timeout = 60000; xhr.ontimeout = function () { var e = new Error('That took too long. Try again.'); e.status = 0; reject(e); };
      xhr.send(payload);
    });
  }

  // The whole journey of one file. `item` is { file, name, kind, ... }; callbacks: onState(item). `urls` = { start, complete(id), poster(id), cancel(id) }.
  // Returns { promise, cancel }.
  function send(item, urls, onState) {
    var cancelled = false, xhr = null;
    function set(patch) { Object.keys(patch).forEach(function (k) { item[k] = patch[k]; }); onState(item); }
    var run = (function () {
      var blob = item.file, name = item.file.name;
      var prep = Promise.resolve();
      if (item.kind === 'image') {
        set({ status: 'preparing', progress: 0 });
        prep = shrinkImage(item.file).then(function (r) {
          if (!r.blob) throw new Error(item.file.name + ": that picture couldn't be read.");
          blob = r.blob; name = item.file.name.replace(/\.[^.]+$/, '') + r.ext;
          set({ preview: URL.createObjectURL(blob), size: blob.size, width: r.width, height: r.height });
        }, function () { throw new Error(item.file.name + ": that picture couldn't be read."); });
      } else if (item.kind === 'video') {
        prep = videoPoster(item.file).then(function (poster) { if (poster) set({ posterBlob: poster, preview: URL.createObjectURL(poster) }); });
      }
      return prep.then(function () {
        if (cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true });
        set({ status: 'uploading', progress: 0 });
        return call('POST', urls.start, { name: name, size: blob.size, type: blob.type || '' });
      }).then(function (started) {
        if (cancelled) { call('POST', urls.cancel(started.uploadId), {}).catch(function () {}); throw Object.assign(new Error('cancelled'), { cancelled: true }); }
        set({ uploadId: started.uploadId });
        return new Promise(function (resolve, reject) {
          xhr = new XMLHttpRequest();
          xhr.open(started.method || 'PUT', started.url, true);
          Object.keys(started.headers || {}).forEach(function (k) { xhr.setRequestHeader(k, started.headers[k]); });
          xhr.upload.onprogress = function (e) { if (e.lengthComputable) set({ progress: e.loaded / e.total }); };
          xhr.onload = function () { if (xhr.status >= 200 && xhr.status < 300) resolve(); else reject(new Error(item.file.name + ": it couldn't be sent. Try again.")); };
          xhr.onerror = function () { reject(cancelled ? Object.assign(new Error('cancelled'), { cancelled: true }) : new Error("We couldn't reach the file storage. Check your connection and try again.")); };
          xhr.onabort = function () { reject(Object.assign(new Error('cancelled'), { cancelled: true })); };
          xhr.send(blob);
        });
      }).then(function () {
        if (cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true });
        set({ status: 'checking', progress: 1 });
        var poster = item.posterBlob ? (function () { var f = new FormData(); f.append('poster', item.posterBlob, 'poster.jpg'); return call('POST', urls.poster(item.uploadId), undefined, f).catch(function () {}); })() : Promise.resolve();
        return poster.then(function () { return call('POST', urls.complete(item.uploadId), {}); });
      }).then(function (done) {
        set({ status: 'ready', name: done.name || name, size: done.size, width: done.width || item.width });
        return item;
      });
    })();
    return {
      promise: run,
      cancel: function () {
        cancelled = true;
        if (xhr) { try { xhr.abort(); } catch (e) { /* done */ } }
        if (item.uploadId) call('POST', urls.cancel(item.uploadId), {}).catch(function () {});
      }
    };
  }

  window.ManagiraDiscussionUploads = { KINDS: KINDS, ACCEPT: ACCEPT, kindOf: kindOf, extOf: extOf, problem: problem, send: send, shrinkImage: shrinkImage, videoPoster: videoPoster };
})();
