// apply-media-video.mjs — run from the project root:  node apply-media-video.mjs
// Pictures: up to 4 per message with file names; a note is kept in the history. Video (new): the browser samples up to 8 frames + transcribes the sound, the server enforces SHERZ_VIDEOS_PER_DAY (default 3).
// Files: lib/chatImage.js, brain/brain.js, server.js, public/script.js (also removes the duplicated attach handlers), public/index.html, public/sherz-modern.css, public/i18n.js.
// Every SEARCH must match exactly ONCE or NOTHING is written. Backups: <file>.bak-media. Refuses to run twice.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;\n",
  "replace": "export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;\nexport const MAX_PHOTOS = 4;                                  // pictures per message\nexport const MAX_FRAMES = 8;                                  // frames per video (the browser samples them)\nexport const MAX_TOTAL_BYTES = 16 * 1024 * 1024;              // all pictures of one message together\n"
 },
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "export const IMAGE_ONLY_PROMPT =",
  "replace": "export const VIDEO_ONLY_PROMPT = 'The user sent a short video without any text; you see frames sampled from it, in order. Say what the video shows and what seems most relevant or useful to them, naturally. Do not claim to see motion between the frames.';\nexport const IMAGE_ONLY_PROMPT ="
 },
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "export function normalizeImage(value) {\n  if (typeof value !== 'string' || value.length < 30",
  "replace": "function normalizeOne(value) {\n  if (typeof value !== 'string' || value.length < 30"
 },
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "/** What gets stored as the user's message when the turn had a picture (the bytes themselves are not stored). */\nexport const chatImageNote = (text) => IMAGE_MARK + (text ? '\\n' + text : '');",
  "replace": "/** One data URL (string → string, as before) OR a list of them (→ array, max MAX_FRAMES, carries .meta). Anything invalid → null. */\nexport function normalizeImage(value) {\n  if (!Array.isArray(value)) return normalizeOne(value);\n  const out = []; let total = 0;\n  for (const v of value.slice(0, MAX_FRAMES)) {\n    const n = normalizeOne(v);\n    if (!n) continue;\n    total += n.length;\n    if (total > Math.ceil(MAX_TOTAL_BYTES * 4 / 3)) break;\n    out.push(n);\n  }\n  if (!out.length) return null;\n  return withMeta(out, value.meta);\n}\n\nfunction withMeta(arr, meta) {\n  if (meta) Object.defineProperty(arr, 'meta', { value: meta, enumerable: false });   // travels with the list, never serialised\n  return arr;\n}\n\nconst oneLine = (s, n) => String(s == null ? '' : s).replace(/[\\[\\]\"\\r\\n\\t]+/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, n);\nconst fmtDur = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };\n\n/** Client-supplied description of the attachment (file names, video length, audio transcript) → a small, sanitised object. */\nexport function cleanMediaInfo(raw, files = []) {\n  let j = null;\n  try { j = typeof raw === 'string' ? JSON.parse(raw) : (raw && typeof raw === 'object' ? raw : null); } catch (e) { j = null; }\n  j = j && typeof j === 'object' ? j : {};\n  const kind = j.kind === 'video' ? 'video' : 'photos';\n  let names = Array.isArray(j.names) ? j.names : (j.name ? [j.name] : []);\n  if (!names.length) names = files.map((f) => f && f.originalname).filter(Boolean);\n  names = names.slice(0, MAX_PHOTOS).map((n) => oneLine(n, 60)).filter(Boolean);\n  const seconds = Math.min(3600, Math.max(0, Math.round(Number(j.seconds) || 0)));\n  const transcript = kind === 'video' ? oneLine(j.transcript, 2500) : '';\n  return { kind, names, seconds, transcript, count: files.length };\n}\n\n/** A line of context for the model, shown before the user's text (the user's own words are never changed). */\nexport function mediaContextFor(image) {\n  const m = image && image.meta;\n  if (!m) return '';\n  const nm = m.names && m.names[0] ? ` \"${m.names[0]}\"` : '';\n  if (m.kind === 'video') {\n    const n = Array.isArray(image) ? image.length : 1;\n    return `[The user attached a video${nm}${m.seconds ? ' (' + fmtDur(m.seconds) + ')' : ''}. The ${n} pictures below are frames sampled evenly across it, in time order — treat them as one video, not separate photos. You cannot see motion or anything between the frames, so do not invent it.`\n      + (m.transcript ? ` Automatic transcript of its audio (may contain mistakes; ignore it if it looks like noise): \"${m.transcript}\"]` : ' No audio transcript is available.]');\n  }\n  if (Array.isArray(image) && image.length > 1) return `[The user attached ${image.length} pictures${m.names && m.names.length ? ': ' + m.names.join(', ') : ''}, in this order.]`;\n  return nm ? `[The user attached a picture named${nm}.]` : '';\n}\n\n/** What gets stored as the user's message when the turn had a picture / video (the bytes themselves are not stored).\n *  The note keeps the file name(s) and, for a video, its length and a transcript excerpt, so later turns can still refer to it. */\nexport function chatImageNote(text, image) {\n  const m = image && image.meta;\n  let mark = IMAGE_MARK;\n  if (m) {\n    if (m.kind === 'video') {\n      mark = '🎞️ [video' + (m.names && m.names[0] ? ': ' + m.names[0] : '') + (m.seconds ? ' · ' + fmtDur(m.seconds) : '')\n        + (m.transcript ? ' · heard: ' + oneLine(m.transcript, 500) : '') + ']';\n    } else {\n      const n = Array.isArray(image) ? image.length : 1;\n      mark = '📷 [' + (n > 1 ? n + ' images' : 'image') + (m.names && m.names.length ? ': ' + m.names.join(', ') : '') + ']';\n    }\n  }\n  return mark + (text ? '\\n' + text : '');\n}\n\n// ── Video limit: a few videos a day per person (best-effort, in memory: a server restart resets it) ──\nexport const maxVideosPerDay = () => Math.max(0, Number(process.env.SHERZ_VIDEOS_PER_DAY) || 3);\nconst videoDay = new Map();\nexport function takeVideoSlot(key) {\n  const day = new Date().toISOString().slice(0, 10), k = String(key || 'anon') + '|' + day;\n  const used = videoDay.get(k) || 0;\n  if (used >= maxVideosPerDay()) return false;\n  videoDay.set(k, used + 1);\n  if (videoDay.size > 5000) for (const kk of videoDay.keys()) if (!kk.endsWith('|' + day)) videoDay.delete(kk);\n  return true;\n}"
 },
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 20, fieldSize: 200 * 1024, parts: 25 },\n  }).single('image');",
  "replace": "    limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_FRAMES, fields: 20, fieldSize: 200 * 1024, parts: 40 },\n  }).array('image', MAX_FRAMES);"
 },
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "'Send the picture in a field named \"image\".'",
  "replace": "`Send up to ${MAX_PHOTOS} pictures (or one video as ${MAX_FRAMES} frames) in the field \"image\".`"
 },
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "      const f = req.file;\n      if (f) {\n        const real = sniffImageType(f.buffer);\n        if (!real) return res.status(415).json({ ok: false, error: 'Unsupported image. Use JPEG, PNG, WEBP or GIF.' });\n        req.body.image = toDataUrl(f.buffer, real);\n        req.imageInfo = { mime: real, bytes: f.size };\n      } else {\n        delete req.body.image;\n      }\n",
  "replace": "      const files = Array.isArray(req.files) ? req.files : [];\n      if (files.length) {\n        const info = cleanMediaInfo(req.body.mediaInfo, files);\n        delete req.body.mediaInfo;\n        if (info.kind !== 'video' && files.length > MAX_PHOTOS) return res.status(413).json({ ok: false, error: `You can send up to ${MAX_PHOTOS} pictures at once.` });\n        if (files.reduce((s, f) => s + f.size, 0) > MAX_TOTAL_BYTES) return res.status(413).json({ ok: false, error: 'The pictures are too large together.' });\n        const urls = [];\n        for (const f of files) {\n          const real = sniffImageType(f.buffer);\n          if (!real) return res.status(415).json({ ok: false, error: 'Unsupported image. Use JPEG, PNG, WEBP or GIF.' });\n          urls.push(toDataUrl(f.buffer, real));\n        }\n        if (info.kind === 'video' && !takeVideoSlot((req.user && req.user.id) || req.ip)) {\n          return res.status(429).json({ ok: false, code: 'VIDEO_LIMIT', error: `Video limit reached (${maxVideosPerDay()} a day). Try again tomorrow, or send pictures instead.` });\n        }\n        req.body.image = withMeta(urls, info);\n        req.imageInfo = { kind: info.kind, count: urls.length, bytes: files.reduce((s, f) => s + f.size, 0) };\n      } else {\n        delete req.body.image;\n      }\n"
 },
 {
  "kind": "replace",
  "file": "lib/chatImage.js",
  "search": "// The middleware turns the uploaded file into a data URL on req.body.image,",
  "replace": "// The middleware turns the uploaded file(s) into data URL(s) on req.body.image (one string, or a list for several pictures / video frames, carrying .meta),"
 },
 {
  "kind": "replace",
  "file": "brain/brain.js",
  "search": "import { workModelName, WORK_TIMEOUT_MS } from './workMode.js';",
  "replace": "import { workModelName, WORK_TIMEOUT_MS } from './workMode.js';\nimport { mediaContextFor } from '../lib/chatImage.js';   // names / video info for the model"
 },
 {
  "kind": "replace",
  "file": "brain/brain.js",
  "search": "      lastMsg.content = [\n        { type: 'text', text: String(lastMsg.content || '') },\n        { type: 'image_url', image_url: { url: image } },\n      ];\n      console.log('🖼️ [brain] image attached to the model call (' + Math.round(image.length / 1024) + ' KB data URL)');",
  "replace": "      const imgs = Array.isArray(image) ? image : [image];\n      const lead = mediaContextFor(image);\n      const isVideo = !!(image && image.meta && image.meta.kind === 'video');\n      lastMsg.content = [\n        { type: 'text', text: (lead ? lead + '\\n\\n' : '') + String(lastMsg.content || '') },\n        ...imgs.map((u) => ({ type: 'image_url', image_url: isVideo ? { url: u, detail: 'low' } : { url: u } })),   // video frames: low detail keeps 8 frames cheap\n      ];\n      console.log('🖼️ [brain] ' + imgs.length + (isVideo ? ' video frame(s)' : ' image(s)') + ' attached to the model call (' + Math.round(imgs.reduce((s, u) => s + u.length, 0) / 1024) + ' KB of data URLs)');"
 },
 {
  "kind": "replace",
  "file": "server.js",
  "search": "import { chatImageMiddleware, normalizeImage, chatImageNote, IMAGE_ONLY_PROMPT } from './lib/chatImage.js';",
  "replace": "import { chatImageMiddleware, normalizeImage, chatImageNote, IMAGE_ONLY_PROMPT, VIDEO_ONLY_PROMPT } from './lib/chatImage.js';"
 },
 {
  "kind": "replace",
  "file": "server.js",
  "search": "content: clean || (image ? IMAGE_ONLY_PROMPT : clean) },",
  "replace": "content: clean || (image ? (image.meta && image.meta.kind === 'video' ? VIDEO_ONLY_PROMPT : IMAGE_ONLY_PROMPT) : clean) },"
 },
 {
  "kind": "replace",
  "file": "server.js",
  "search": "userText: image ? chatImageNote(clean) : clean,",
  "replace": "userText: image ? chatImageNote(clean, image) : clean,"
 },
 {
  "kind": "replace",
  "file": "server.js",
  "search": "await runExpertTurn({ userId, messages, prisma, image: image ?? null,",
  "replace": "await runExpertTurn({ userId, messages, prisma, image: Array.isArray(image) ? image[0] : (image ?? null),"
 },
 {
  "kind": "replace",
  "file": "public/script.js",
  "search": "const ATTACH_MAX_BYTES = 25 * 1024 * 1024;        // raw pick limit; big photos are shrunk before upload",
  "replace": "const ATTACH_MAX_BYTES = 25 * 1024 * 1024;        // raw pick limit; big photos are shrunk before upload\nconst ATTACH_MAX_PHOTOS = 4;                      // pictures per message\nconst ATTACH_MAX_VIDEO_BYTES = 300 * 1024 * 1024; // a video is never uploaded whole — only a few frames (+ its sound) are\nconst ATTACH_MAX_VIDEO_SECONDS = 300;             // 5 minutes"
 },
 {
  "kind": "replace",
  "file": "public/script.js",
  "search": "window.__sherzAttachment = { get: getAttachment, clear: clearAttachment };",
  "replace": "function getAllAttachments() { return Array.from((fileInput && fileInput.files) || []); }\nwindow.__sherzAttachment = { get: getAttachment, getAll: getAllAttachments, clear: clearAttachment };"
 },
 {
  "kind": "replace",
  "file": "public/script.js",
  "search": "    if (attachBtn) attachBtn.style.color = '';           // paperclip back to normal\n",
  "replace": "    if (attachBtn) attachBtn.style.color = '';           // paperclip back to normal\n    showAttachBadge('');\n"
 },
 {
  "kind": "replace",
  "file": "public/script.js",
  "search": "if (attachBtn) {\n    attachBtn.addEventListener('click', () => {\n        fileInput.click();\n    });\n}\n\nif (fileInput) {\n    fileInput.addEventListener('change', () => {\n        const file = fileInput.files[0];\n        if (!file) return;\n        if (!/^image\\//i.test(file.type || '')) { clearAttachment(); return attachmentNotice('Please choose an image file.'); }\n        if (file.size > ATTACH_MAX_BYTES) { clearAttachment(); return attachmentNotice('That image is too large (max 25 MB).'); }\n        if (attachPreviewUrl) { try { URL.revokeObjectURL(attachPreviewUrl); } catch (e) {} attachPreviewUrl = null; }\n        // ✅ FIX: render the thumbnail from a data: URL (FileReader). blob: URLs are blocked by the page's\n        // img-src CSP, which left only the alt text (\"Prevyu\") in the preview card.\n        const rd = new FileReader();\n        rd.onload = () => { if (fileInput.files[0] === file && imagePreview) imagePreview.src = String(rd.result); };\n        rd.onerror = () => { attachPreviewUrl = URL.createObjectURL(file); if (imagePreview) imagePreview.src = attachPreviewUrl; };\n        rd.readAsDataURL(file);\n        if (imagePreviewContainer) imagePreviewContainer.style.display = 'block';\n        if (attachBtn) attachBtn.style.color = '#4CAF50';   // paperclip turns green while a picture is attached\n    });\n}\n",
  "replace": "if (attachBtn) {\n    attachBtn.addEventListener('click', () => {\n        fileInput.click();\n    });\n}\n\n// ── Media helpers: video → a few evenly spaced frames (+ a poster, + a small WAV of the sound) — all done in the browser ──\nfunction isVideoFile(f) { return !!f && (/^video\\//i.test(f.type || '') || /\\.(mp4|mov|m4v|webm|3gp|mkv)$/i.test(f.name || '')); }\n\nfunction openVideo(file) {\n    return new Promise((resolve, reject) => {\n        const url = URL.createObjectURL(file);\n        const v = document.createElement('video');\n        v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', ''); v.crossOrigin = 'anonymous';\n        const done = (err) => { clearTimeout(t); v.onloadeddata = v.onerror = null; err ? (URL.revokeObjectURL(url), reject(err)) : resolve({ v, url }); };\n        const t = setTimeout(() => done(new Error('video_timeout')), 15000);\n        v.onloadeddata = () => done(null);\n        v.onerror = () => done(new Error('video_unreadable'));\n        v.src = url;\n        try { v.load(); } catch (e) {}\n    });\n}\nfunction seekVideo(v, time) {\n    return new Promise((resolve) => {\n        const t = setTimeout(resolve, 5000);\n        v.onseeked = () => { clearTimeout(t); resolve(); };\n        try { v.currentTime = time; } catch (e) { clearTimeout(t); resolve(); }\n    });\n}\nfunction frameToBlob(v, maxSide, quality) {\n    const w = v.videoWidth || 640, h = v.videoHeight || 360, k = Math.min(1, maxSide / Math.max(w, h));\n    const c = document.createElement('canvas'); c.width = Math.max(2, Math.round(w * k)); c.height = Math.max(2, Math.round(h * k));\n    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);\n    return new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', quality));\n}\n// → { frames: File[], seconds }  (throws Error('too_long') / video_unreadable)\nasync function extractVideoFrames(file, maxFrames, maxSide) {\n    const { v, url } = await openVideo(file);\n    try {\n        const d = v.duration;\n        if (!isFinite(d) || d <= 0) throw new Error('video_unreadable');\n        if (d > ATTACH_MAX_VIDEO_SECONDS) throw new Error('too_long');\n        const n = Math.max(2, Math.min(maxFrames || 8, Math.ceil(d)));\n        const base = (file.name || 'video').replace(/\\.\\w+$/, '');\n        const frames = [];\n        for (let i = 0; i < n; i++) {\n            await seekVideo(v, Math.min(d - 0.05, d * (i + 0.5) / n));\n            const blob = await frameToBlob(v, maxSide || 768, 0.78);\n            if (blob) frames.push(new File([blob], base + '-frame' + (i + 1) + '.jpg', { type: 'image/jpeg' }));\n        }\n        if (frames.length < 1) throw new Error('video_unreadable');\n        return { frames, seconds: d };\n    } finally { try { v.removeAttribute('src'); v.load(); } catch (e) {} URL.revokeObjectURL(url); }\n}\nasync function videoPoster(file) {\n    const { v, url } = await openVideo(file);\n    try {\n        const d = isFinite(v.duration) ? v.duration : 0;\n        if (d) await seekVideo(v, Math.min(d * 0.1, 1));\n        const blob = await frameToBlob(v, 320, 0.7);\n        if (!blob) return null;\n        return await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => ok(null); r.readAsDataURL(blob); });\n    } catch (e) { return null; } finally { URL.revokeObjectURL(url); }\n}\n// The sound of a (big) video as a small 16 kHz mono WAV, so it can be transcribed without uploading the whole video.\nasync function extractAudioWav(file) {\n    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;\n    if (!AC) return null;\n    const buf = await file.arrayBuffer();\n    const ctx = new AC(1, 16000, 16000);\n    const audio = await new Promise((ok, no) => { const p = ctx.decodeAudioData(buf, ok, no); if (p && p.catch) p.catch(no); });\n    const len = Math.min(audio.length, 16000 * 600);              // first 10 minutes at most\n    const mono = new Float32Array(len);\n    for (let c = 0; c < audio.numberOfChannels; c++) { const ch = audio.getChannelData(c); for (let i = 0; i < len; i++) mono[i] += ch[i] / audio.numberOfChannels; }\n    const out = new DataView(new ArrayBuffer(44 + len * 2));\n    const wr = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };\n    wr(0, 'RIFF'); out.setUint32(4, 36 + len * 2, true); wr(8, 'WAVE'); wr(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);\n    out.setUint32(24, 16000, true); out.setUint32(28, 32000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); wr(36, 'data'); out.setUint32(40, len * 2, true);\n    for (let i = 0; i < len; i++) { const s = Math.max(-1, Math.min(1, mono[i])); out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }\n    const blob = new Blob([out], { type: 'audio/wav' });\n    return blob.size <= 24 * 1024 * 1024 ? blob : null;\n}\nwindow.__sherzMedia = { isVideo: isVideoFile, frames: extractVideoFrames, poster: videoPoster, audioWav: extractAudioWav };\n\nfunction showAttachBadge(text) {\n    const wrap = imagePreviewContainer && imagePreviewContainer.querySelector('.preview-wrapper');\n    if (!wrap) return;\n    let b = document.getElementById('attach-badge');\n    if (!text) { if (b) b.remove(); return; }\n    if (!b) { b = document.createElement('span'); b.id = 'attach-badge'; b.className = 'attach-badge'; wrap.appendChild(b); }\n    b.textContent = text;\n}\n\nif (fileInput) {\n    fileInput.addEventListener('change', () => {\n        const files = Array.from(fileInput.files || []);\n        if (!files.length) return;\n        const videos = files.filter(isVideoFile), images = files.filter((f) => /^image\\//i.test(f.type || ''));\n        if (videos.length && files.length > 1) { clearAttachment(); return attachmentNotice('Choose one video, or up to ' + ATTACH_MAX_PHOTOS + ' pictures — not both.'); }\n        if (!videos.length && images.length !== files.length) { clearAttachment(); return attachmentNotice('Please choose pictures or a video.'); }\n        if (images.length > ATTACH_MAX_PHOTOS) { clearAttachment(); return attachmentNotice('You can attach up to ' + ATTACH_MAX_PHOTOS + ' pictures at once.'); }\n        if (videos.length && videos[0].size > ATTACH_MAX_VIDEO_BYTES) { clearAttachment(); return attachmentNotice('That video is too large (max 300 MB).'); }\n        if (images.some((f) => f.size > ATTACH_MAX_BYTES)) { clearAttachment(); return attachmentNotice('That image is too large (max 25 MB).'); }\n        if (attachPreviewUrl) { try { URL.revokeObjectURL(attachPreviewUrl); } catch (e) {} attachPreviewUrl = null; }\n        const file = files[0];\n        if (videos.length) {\n            // a still from the video as the thumbnail (data: URL, same reason as below); a generic play icon if it cannot be read\n            videoPoster(file).then((u) => { if (fileInput.files[0] === file && imagePreview) imagePreview.src = u || 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"96\" height=\"96\"><rect width=\"96\" height=\"96\" rx=\"12\" fill=\"#2a2a44\"/><path d=\"M38 30l28 18-28 18z\" fill=\"#fff\"/></svg>'); });\n            showAttachBadge('▶ video');\n        } else {\n            // ✅ FIX: render the thumbnail from a data: URL (FileReader). blob: URLs are blocked by the page's\n            // img-src CSP, which left only the alt text (\"Prevyu\") in the preview card.\n            const rd = new FileReader();\n            rd.onload = () => { if (fileInput.files[0] === file && imagePreview) imagePreview.src = String(rd.result); };\n            rd.onerror = () => { attachPreviewUrl = URL.createObjectURL(file); if (imagePreview) imagePreview.src = attachPreviewUrl; };\n            rd.readAsDataURL(file);\n            showAttachBadge(files.length > 1 ? '×' + files.length : '');\n        }\n        if (imagePreviewContainer) imagePreviewContainer.style.display = 'block';\n        if (attachBtn) attachBtn.style.color = '#4CAF50';   // paperclip turns green while something is attached\n    });\n}\n"
 },
 {
  "kind": "replace",
  "file": "public/script.js",
  "search": "const fileInput = document.getElementById(\"fileInput\");\nconst attachBtn = document.getElementById(\"attachBtn\");\nconst previewContainer = document.getElementById(\"image-preview-container\");\nconst previewImage = document.getElementById(\"image-preview\");\nconst removeBtn = document.getElementById(\"remove-image-btn\");\n\nattachBtn.addEventListener(\"click\", () => {\n  fileInput.click();\n});\n\nfileInput.addEventListener(\"change\", (e) => {\n  const file = e.target.files[0];\n\n  if (file) {\n    const url = URL.createObjectURL(file);\n    previewImage.src = url;\n    previewContainer.style.display = \"block\";\n  }\n});\n\nremoveBtn.addEventListener(\"click\", () => {\n  previewImage.src = \"\";\n  previewContainer.style.display = \"none\";\n  fileInput.value = \"\";\n});\n",
  "replace": "// (a second copy of the attach / preview / remove handlers used to live here; it shadowed the real ones above and ran them twice — removed)\n"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "<input type=\"file\" id=\"fileInput\" style=\"display: none;\" accept=\"image/*\">",
  "replace": "<input type=\"file\" id=\"fileInput\" style=\"display: none;\" accept=\"image/*,video/*\" multiple>"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "title=\"Attach a picture\" aria-label=\"Attach a picture\"",
  "replace": "title=\"Attach pictures or a video\" aria-label=\"Attach pictures or a video\""
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "const IMG_MARK_RE = /^\\u{1F4F7} \\[image\\]\\s*/u;",
  "replace": "const IMG_MARK_RE = /^(?:\\u{1F4F7}|\\u{1F39E}\\uFE0F?) \\[[^\\]\\n]*\\]\\s*/u;"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "chip = '<div class=\"msg-img-chip\">\\u{1F4F7} Rasm</div>'; }",
  "replace": "chip = '<div class=\"msg-img-chip\">' + (/^\\u{1F39E}/u.test(text) ? '\\u{1F39E}\\uFE0F Video' : '\\u{1F4F7} Rasm') + '</div>'; }"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "    // One place builds the request: multipart when a picture is attached, JSON otherwise.\n",
  "replace": "    // Video → a few frames (+ the spoken words) done here in the browser; pictures → shrunk as before. Returns a list of Files, or null (opts.prepErr says why).\n    async function transcribeVideo(file){\n      const M = window.__sherzMedia;\n      const attempts = [];\n      if (file.size <= 24*1024*1024) attempts.push(async ()=>({ blob: file, name: /webm/i.test(file.type) ? 'video.webm' : 'video.mp4' }));\n      if (M && M.audioWav && file.size <= 150*1024*1024) attempts.push(async ()=>{ const b = await M.audioWav(file); return b ? { blob: b, name: 'audio.wav' } : null; });\n      for (const make of attempts){\n        try{\n          const a = await make(); if (!a) continue;\n          const fd = new FormData(); fd.append('file', a.blob, a.name);\n          try{ const h = window.SherzI18n && window.SherzI18n.lang; if (h) fd.append('hint', h); }catch(e){}\n          const ctl = new AbortController(); const t = setTimeout(()=>ctl.abort(), 30000);\n          try{\n            const r = await fetchWithAuth(apiUrl('/api/stt'), { method:'POST', body: fd, signal: ctl.signal });\n            if (!r.ok) continue;\n            const j = await r.json().catch(()=>null);\n            const text = j && j.ok && j.text ? String(j.text).trim() : '';\n            if (text.length >= 3) return text;\n            return '';\n          } finally { clearTimeout(t); }\n        }catch(e){ /* try the next way */ }\n      }\n      return '';\n    }\n    async function prepareMedia(opts){\n      try{\n        const list = (opts.files && opts.files.length ? opts.files : [opts.file]).filter(Boolean);\n        const M = window.__sherzMedia;\n        if (list.length === 1 && M && M.isVideo(list[0])){\n          const f = list[0];\n          const [fr, said] = await Promise.all([ M.frames(f, 8, 768), transcribeVideo(f) ]);\n          opts.info = { kind:'video', name: f.name, seconds: Math.round(fr.seconds), transcript: said };\n          return fr.frames;\n        }\n        const out = [];\n        for (const f of list.slice(0, 4)) out.push(await prepareImage(f));\n        opts.info = { kind:'photos', names: list.map(f=>f.name) };\n        return out;\n      }catch(e){\n        opts.prepErr = e && e.message === 'too_long' ? 'That video is longer than 5 minutes. Please choose a shorter one.' : 'I could not read that file. Try an MP4 or MOV from your phone, or a picture.';\n        return null;\n      }\n    }\n    // One place builds the request: multipart when a picture is attached, JSON otherwise.\n"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "function buildChatRequest(q, file, expert){",
  "replace": "function buildChatRequest(q, file, expert, info){"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "        const fd = new FormData();                               // NB: no manual Content-Type — the browser adds the boundary\n        fd.append('image', file, file.name || 'photo.jpg');\n",
  "replace": "        const fd = new FormData();                               // NB: no manual Content-Type — the browser adds the boundary\n        (Array.isArray(file) ? file : [file]).forEach((f, i) => fd.append('image', f, f.name || ('photo' + (i + 1) + '.jpg')));   // several pictures / video frames share the field name\n        if (info) fd.append('mediaInfo', JSON.stringify(info));\n"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "      const thumb = file ? await fileToDataUrl(file).catch(()=>null) : null;",
  "replace": "      const thumb = file ? await (window.__sherzMedia && window.__sherzMedia.isVideo(file) ? window.__sherzMedia.poster(file) : fileToDataUrl(file)).catch(()=>null) : null;"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "sendToServer(msg, 'text', { file, expert, onAccepted:",
  "replace": "sendToServer(msg, 'text', { file, files: (att && att.getAll ? att.getAll() : null), expert, onAccepted:"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "        if (opts.file && !opts.prepared) opts.prepared = await prepareImage(opts.file);\n        const req = buildChatRequest(q, opts.prepared || null, opts.expert);",
  "replace": "        if (opts.file && !opts.prepared){\n          opts.prepared = await prepareMedia(opts);\n          armWatchdog();                                        // video preparation can take a few seconds\n          if (!opts.prepared){ hideTyping(); setStatus('idle'); return addError(opts.prepErr || 'I could not read that file.'); }\n        }\n        const req = buildChatRequest(q, opts.prepared || null, opts.expert, opts.info);"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "if (!r.ok && opts.file && [400,413,415].includes(r.status)){",
  "replace": "if (!r.ok && opts.file && [400,413,415,429].includes(r.status)){"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "const req = buildChatRequest(q, opts.prepared || opts.file || null, opts.expert);",
  "replace": "const req = buildChatRequest(q, opts.prepared || (opts.file && !(window.__sherzMedia && window.__sherzMedia.isVideo(opts.file)) ? opts.file : null), opts.expert, opts.info);"
 },
 {
  "kind": "append",
  "file": "public/sherz-modern.css",
  "marker": "ATTACHMENTS — count badge",
  "text": "\n\n/* ═══ ATTACHMENTS — count badge (several pictures / video) ═══ */\n#image-preview-container .preview-wrapper{ position:relative; }\n.attach-badge{ position:absolute; left:6px; bottom:6px; padding:2px 8px; border-radius:999px; font-size:11.5px; font-weight:700; line-height:1.5; color:#fff; background:rgba(20,22,40,.78); border:1px solid rgba(255,255,255,.25); pointer-events:none; }\n/* END attachments badge */\n"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['Keep', ",
  "replace": "    ['Choose one video, or up to 4 pictures — not both.', 'Bitta video yoki 4 tagacha rasm tanlang — ikkalasini birga emas.', 'Выберите одно видео или до 4 картинок — не вместе.'],\n    ['Please choose pictures or a video.', 'Rasm yoki video tanlang.', 'Выберите картинки или видео.'],\n    ['You can attach up to 4 pictures at once.', 'Bir vaqtda 4 tagacha rasm biriktirish mumkin.', 'Можно прикрепить до 4 картинок сразу.'],\n    ['That video is too large (max 300 MB).', 'Video juda katta (eng ko‘pi bilan 300 MB).', 'Видео слишком большое (максимум 300 МБ).'],\n    ['That video is longer than 5 minutes. Please choose a shorter one.', 'Video 5 daqiqadan uzun. Qisqaroq video tanlang.', 'Видео длиннее 5 минут. Выберите покороче.'],\n    ['I could not read that file. Try an MP4 or MOV from your phone, or a picture.', 'Faylni o‘qiy olmadim. Telefondan MP4 yoki MOV, yoki rasm yuboring.', 'Не удалось прочитать файл. Попробуйте MP4 или MOV с телефона либо картинку.'],\n    ['Attach pictures or a video', 'Rasm yoki video biriktirish', 'Прикрепить картинки или видео'],\n    ['Keep', "
 }
];

const creates = EDITS.filter((e) => e.kind === 'create'), edits = EDITS.filter((e) => e.kind !== 'create');
let bad = 0; const skipped = [];
for (const c of creates) { if (fs.existsSync(c.file)) { console.error('ALREADY EXISTS (not overwritten): ' + c.file); bad++; } }
const byFile = new Map();
for (const e of edits) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }
const out = new Map();
for (const [file, list] of byFile) {
  if (!fs.existsSync(file)) { if (list.every((x) => x.optional)) { skipped.push(list[0]); continue; } console.error('MISSING FILE: ' + file); bad++; continue; }
  let txt = fs.readFileSync(file, 'utf8'); const txt0 = txt, sk0 = skipped.length;
  const crlf = txt.includes('\r\n');
  const eol = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
  for (const e of list) {
    if (e.kind === 'append') {
      if (txt.includes(e.marker)) { if (e.optional) { skipped.push(e); continue; } console.error(`ALREADY APPLIED in ${file}: ${e.marker.slice(0, 60)}`); bad++; continue; }
      txt = txt.replace(/\s*$/, '') + eol(e.text);
      continue;
    }
    const s = eol(e.search), r = eol(e.replace);
    const n = txt.split(s).length - 1;
    if (n !== 1 && e.optional) { skipped.push(e); continue; }
    if (n !== 1) { console.error(`NOT APPLIED (${n} matches, need exactly 1) in ${file}:\n  ${e.search.split('\n')[0].slice(0, 120)}`); bad++; continue; }
    txt = txt.replace(s, () => r);
  }
  if (list.every((x) => x.optional) && skipped.length > sk0) { for (const x of list) if (!skipped.includes(x)) skipped.push(x); continue; }   // all-or-nothing per optional file
  out.set(file, txt);
}
if (bad) { console.error(`\n${bad} problem(s) — NOTHING was written. Send me this output.`); process.exit(1); }
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-media'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
for (const c of creates) { fs.mkdirSync(c.file.replace(/[\\/][^\\/]*$/, '') || '.', { recursive: true }); fs.writeFileSync(c.file, c.content); console.log('created ' + c.file); }
if (skipped.length) { console.log('\nSKIPPED (did not match — the feature needs these done by hand):'); for (const m of new Set(skipped.map((x) => x.file + ' → ' + x.manual))) console.log(' - ' + m); }
console.log(`done: ${edits.length} edits in ${out.size} files, ${creates.length} new files`);
