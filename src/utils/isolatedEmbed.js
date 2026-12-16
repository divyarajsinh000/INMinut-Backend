// Universal HTML is stored as opaque text; it is NEVER evaluated on the server.
const { normalizeEmbedUrl } = require("./embedContent");

const MAX_EMBED_BYTES = 256 * 1024;
const LEGACY_PLACEHOLDER = '<div style="padding:16px;text-align:center;font:14px sans-serif;color:#64748b">Update the app to view this widget.</div>';
const FRAME_SANDBOX = "allow-scripts allow-forms allow-popups allow-presentation";
// No allow-same-origin, top navigation, native bridge, workers or object embeds.
// HTTPS third-party resources and inline scripts are allowed for these widgets only.
const RESOURCE_POLICY = [
  "default-src 'none'",
  "script-src https: 'unsafe-inline'",
  "style-src https: 'unsafe-inline'",
  "img-src https: data: blob:",
  "font-src https: data:",
  "connect-src https:",
  "frame-src https: about:",
  "media-src https: blob:",
  "object-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action https:",
].join("; ");
const RENDER_POLICY = RESOURCE_POLICY + "; frame-ancestors 'none'; sandbox " + FRAME_SANDBOX;

function directEmbedUrl(value) {
  const text = value.trim();
  if (!/^(https:\/\/|\/\/)/i.test(text) || /\s/.test(text)) return "";
  const normalized = normalizeEmbedUrl(text);
  if (!normalized || !normalized.startsWith("https://")) return "";
  const url = new URL(normalized);
  if (url.hostname === "open.spotify.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    const [kind, id] = parts[0] === "embed" ? parts.slice(1) : parts;
    if (["track", "episode", "album", "playlist", "show", "artist"].includes(kind) && /^[a-zA-Z0-9]+$/.test(id || "")) {
      return "https://open.spotify.com/embed/" + kind + "/" + id;
    }
  }
  return normalized;
}

function prepareIsolatedSource(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Embed code is required");
  if (Buffer.byteLength(value, "utf8") > MAX_EMBED_BYTES) throw new Error("Embed code must not exceed 256 KB");
  if (value.includes("\0")) throw new Error("Embed code contains an invalid null character");
  if (!value.trim().startsWith("<") && !directEmbedUrl(value)) {
    throw new Error("Paste HTML (including script tags) or a valid HTTPS embed URL");
  }
  // Preserve whitespace, attributes, inline JS and CSS exactly as provided.
  return value;
}

function renderPath(id) {
  return "/api/embeds/" + String(id) + "/render";
}

// Optional cookieless origin for deployment. It must proxy ONLY the render route.
function renderUrl(id) {
  const path = renderPath(id);
  const configured = process.env.EMBED_RENDER_ORIGIN;
  if (!configured) return path;
  try {
    const url = new URL(configured);
    if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) {
      return url.origin + path;
    }
  } catch { /* Fall back to the relative API path. */ }
  return path;
}

function publicEmbed(doc) {
  if (!doc) return doc;
  const data = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete data.sourceCode;
  data.renderMode = data.renderMode || "legacy";
  if (data.renderMode === "isolated") {
    // Never expose the executable source or the renderer as legacy embedCode.
    data.embedCode = LEGACY_PLACEHOLDER;
    data.renderUrl = data.isEnabled !== false ? renderUrl(data._id) : null;
  }
  return data;
}

const escapeAttr = value => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const bounded = (value, min, max, fallback) => {
  const n = Number(value);
  return value == null || value === "" || !Number.isFinite(n) ? fallback : Math.max(min, Math.min(max, Math.round(n)));
};

// Mirrors the existing admin sizing controls; cross-origin iframe internals cannot
// be measured. The child may send a height hint, never a command to the native app.
function buildWidgetDocument(source, embed) {
  const height = bounded(embed.height, 80, 4000, 250);
  const paddingX = bounded(embed.paddingHorizontal, 0, 50, 8);
  const paddingY = bounded(embed.paddingVertical, 0, 50, 8);
  const auto = embed.autoSize === true;
  const presetWidth = /cdorgapi\.b-cdn\.net\/widgets\/vmatchlist\.js/i.test(source) ? 250
    : /cdorgapi\.b-cdn\.net\/widgets\/matchlist\.js/i.test(source) ? 400
    : /cdorgapi\.b-cdn\.net\/widgets\/score\.js/i.test(source) ? 300 : null;
  const width = bounded(embed.width, 50, 2000, auto ? presetWidth : null);
  const widthMode = ["fill", "contain", "original"].includes(embed.widthMode) ? embed.widthMode : "contain";
  const alignment = ["left", "center", "right"].includes(embed.alignment) ? embed.alignment : "center";
  const url = directEmbedUrl(source);
  const content = url
    ? '<iframe src="' + escapeAttr(url) + '" width="100%" height="' + Math.max(60, height - 2 * paddingY) + '" style="border:0" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="no-referrer"></iframe>'
    : source;
  const widget = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;padding:0;width:100%;}body{box-sizing:border-box;padding:' + paddingY + 'px ' + paddingX + 'px;}#embed-fit{width:100%;position:relative;height:' + Math.max(60, height - 2 * paddingY) + 'px;overflow-x:' + (widthMode === "original" ? "auto" : "hidden") + ';overflow-y:hidden;}#embed-content{display:flow-root;position:absolute;top:0;left:0;width:' + (width ? width + "px" : "100%") + ';transform-origin:top left;}#embed-content iframe,#embed-content img,#embed-content video,#embed-content embed{max-width:100%;box-sizing:border-box;}#embed-content iframe{display:block;margin:' + (alignment === "left" ? "0 auto 0 0" : alignment === "right" ? "0 0 0 auto" : "0 auto") + ';}</style></head><body><div id="embed-fit"><div id="embed-content">' + content + '</div></div>' +
    ( /instagram-media/i.test(source) && !/instagram\.com\/embed\.js/i.test(source) ? '<script async src="https://www.instagram.com/embed.js"></script>' : "") +
    '<script>(function(){var root=document.getElementById("embed-content"),fit=document.getElementById("embed-fit");if(!root||!fit)return;var design=' + JSON.stringify(width) + ',mode=' + JSON.stringify(widthMode) + ',alignment=' + JSON.stringify(alignment) + ',auto=' + JSON.stringify(auto) + ',padding=' + paddingY + ',last=0,pending=false;function measure(){pending=false;var available=fit.clientWidth;if(!available)return;var w=design||available,scale=mode==="fill"?available/w:mode==="original"?1:Math.min(1,available/w);var free=Math.max(0,available-w*scale);root.style.transform="scale("+scale+")";root.style.left=(alignment==="left"?0:alignment==="right"?free:free/2)+"px";var h=Math.max(root.scrollHeight,root.offsetHeight);if(!h)return;fit.style.height=Math.ceil(h*scale)+"px";if(auto){var next=Math.max(80,Math.min(4000,Math.ceil(h*scale+2*padding)));if(Math.abs(next-last)>=2){last=next;parent.postMessage({type:"inminut-widget-height",height:next},"*");}}}function schedule(){if(!pending){pending=true;requestAnimationFrame(measure);}}if(window.ResizeObserver)new ResizeObserver(schedule).observe(root);if(window.MutationObserver)new MutationObserver(schedule).observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:["src","width","height"]});window.addEventListener("resize",schedule);root.addEventListener("load",schedule,true);window.addEventListener("load",schedule);schedule();setTimeout(schedule,500);setTimeout(schedule,1500);setTimeout(schedule,3500);})();</script></body></html>';

  // The parent document is generated by the application, not by the administrator.
  // Escape the ENTIRE inner document as an attribute so it cannot close the iframe.
  // The child is sandboxed even if an intermediary strips the CSP response header.
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>INMinut widget</title><style>html,body{margin:0;padding:0;width:100%;background:#fff;}#widget{display:block;width:100%;border:0;height:' + height + 'px;}</style></head><body><iframe id="widget" title="Embedded content" sandbox="' + FRAME_SANDBOX + '" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="no-referrer" srcdoc="' + escapeAttr(widget) + '"></iframe>' +
    (auto ? '<script>(function(){var frame=document.getElementById("widget");window.addEventListener("message",function(e){if(e.source!==frame.contentWindow||e.origin!=="null")return;var d=e.data;if(!d||d.type!=="inminut-widget-height"||typeof d.height!=="number"||!Number.isFinite(d.height))return;frame.style.height=Math.max(80,Math.min(4000,Math.round(d.height)))+"px";});})();</script>' : "") + '</body></html>';
}

module.exports = { MAX_EMBED_BYTES, LEGACY_PLACEHOLDER, RENDER_POLICY, prepareIsolatedSource, publicEmbed, buildWidgetDocument };
