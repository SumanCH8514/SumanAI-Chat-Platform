const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 60000;
const MAX_REQUESTS_PER_WINDOW = 60;

function isRateLimited(ip) {
  const now = Date.now();
  const record = rateLimitMap.get(ip) || { count: 0, resetTime: now + RATE_LIMIT_WINDOW_MS };
  if (now > record.resetTime) {
    record.count = 1;
    record.resetTime = now + RATE_LIMIT_WINDOW_MS;
    rateLimitMap.set(ip, record);
    return false;
  }
  record.count += 1;
  rateLimitMap.set(ip, record);

  if (rateLimitMap.size > 5000) {
    for (const [k, v] of rateLimitMap.entries()) {
      if (now > v.resetTime) rateLimitMap.delete(k);
    }
  }
  return record.count > MAX_REQUESTS_PER_WINDOW;
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const ALLOWED_ORIGINS = new Set([
  "https://sumanai.sumanonline.com",
  "https://chat.sumanonline.com",
  "https://suman-ai.pages.dev",
  "http://localhost:5173",
  "http://localhost:3000",
  "http://127.0.0.1:5173"
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "https:" && parsed.hostname.endsWith(".suman-ai.pages.dev")) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = isAllowedOrigin(origin);
  return {
    "Access-Control-Allow-Origin": allowed ? origin : "https://sumanai.sumanonline.com",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
    "Access-Control-Expose-Headers": "X-Responding-Model, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    ...SECURITY_HEADERS,
  };
}

let cachedJwks = null;
let cachedJwksExpiry = 0;
const importedCryptoKeys = new Map();

async function getGooglePublicKeys() {
  const now = Date.now();
  if (cachedJwks && now < cachedJwksExpiry) {
    return cachedJwks;
  }
  try {
    const res = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
    if (!res.ok) return [];
    const cacheControl = res.headers.get("cache-control") || "";
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAge = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) : 3600;
    const data = await res.json();
    cachedJwks = data.keys || [];
    cachedJwksExpiry = now + (maxAge * 1000);
    importedCryptoKeys.clear();
    return cachedJwks;
  } catch {
    return [];
  }
}

function base64UrlToUint8Array(base64Url) {
  const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (base64.length % 4)) % 4;
  const padded = base64 + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function parseJwt(token) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const headerStr = atob(parts[0].replace(/-/g, '+').replace(/_/g, '/'));
    const payloadStr = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    return {
      header: JSON.parse(headerStr),
      payload: JSON.parse(payloadStr),
      signedData: new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
      signature: base64UrlToUint8Array(parts[2])
    };
  } catch {
    return null;
  }
}

async function verifyFirebaseToken(token, expectedProjectId) {
  const jwt = parseJwt(token);
  if (!jwt) return null;

  const { header, payload, signedData, signature } = jwt;
  if (header.alg !== "RS256" || !header.kid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < nowSec) return null;
  if (!payload.iat || payload.iat > nowSec + 300) return null;
  if (expectedProjectId) {
    if (payload.aud !== expectedProjectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
  }
  if (!payload.sub || typeof payload.sub !== 'string') return null;

  let cryptoKey = importedCryptoKeys.get(header.kid);
  if (!cryptoKey) {
    const keys = await getGooglePublicKeys();
    const jwk = keys.find(k => k.kid === header.kid);
    if (!jwk) return null;

    try {
      cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
      importedCryptoKeys.set(header.kid, cryptoKey);
    } catch {
      return null;
    }
  }

  try {
    const isValid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signature,
      signedData
    );
    return isValid ? payload : null;
  } catch {
    return null;
  }
}

async function isGoogleAuthenticated(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice(7).trim();
  if (!token) return false;

  const projectId = env?.FIREBASE_PROJECT_ID || "sumanai-sumanonline";
  const verifiedPayload = await verifyFirebaseToken(token, projectId);
  if (!verifiedPayload) return false;

  const provider = verifiedPayload?.firebase?.sign_in_provider;
  return provider === 'google.com';
}

function isPrivateIp(hostname) {
  const cleanHost = (hostname || "").toLowerCase().trim().replace(/^\[|\]$/g, "");
  if (!cleanHost || cleanHost === 'localhost' || cleanHost === '127.0.0.1' || cleanHost === '0.0.0.0' || cleanHost === '::1' || cleanHost === '::' || cleanHost.startsWith('::ffff:127.')) {
    return true;
  }
  if (cleanHost.endsWith('.local') || cleanHost.endsWith('.internal') || cleanHost.endsWith('.lan') || cleanHost.endsWith('.home') || cleanHost.includes('metadata.google') || cleanHost === '169.254.169.254') {
    return true;
  }
  if (/^\d+$/.test(cleanHost) || /^0x[0-9a-f]+$/i.test(cleanHost)) {
    return true;
  }
  const ipv4Match = cleanHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map(Number);
    if (octets.some(o => o < 0 || o > 255)) return true;
    if (octets[0] === 10) return true;
    if (octets[0] === 127) return true;
    if (octets[0] === 0) return true;
    if (octets[0] === 169 && octets[1] === 254) return true;
    if (octets[0] === 192 && octets[1] === 168) return true;
    if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
    if (octets[0] >= 224) return true;
  }
  return false;
}

async function fetchWithRetry(url, options = {}, maxRetries = 3, initialDelay = 1000) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 60000);

      const signal = options.signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([options.signal, controller.signal])
        : controller.signal;

      const response = await fetch(url, { ...options, signal });
      clearTimeout(timeoutId);

      if (response.ok) return response;

      if ([429, 500, 502, 503, 504].includes(response.status) && attempt < maxRetries && !options.signal?.aborted) {
        const delay = initialDelay * Math.pow(2, attempt);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      return response;
    } catch (err) {
      if (options.signal?.aborted) throw err;
      if ((err.name === 'AbortError' || err.message?.includes('timeout')) && attempt < maxRetries) {
        const delay = initialDelay * Math.pow(2, attempt);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      if (attempt === maxRetries) throw err;
    }
  }
}

function isImageGenerationIntent(text) {
  if (!text || typeof text !== 'string') return false;
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length < 3) return false;

  const codeOrExplanationRegex = /^(?:how\s+(?:to|do|can)|why\s+(?:does|is|are)|what\s+(?:is|are)|explain|describe\s+how|write\s+(?:a\s+)?(?:code|script|program|function|shader|algorithm|test)|implement\s+(?:a|an)?|in\s+(?:python|javascript|typescript|c\+\+|java|rust|html|css|php))\b/i;
  if (codeOrExplanationRegex.test(clean)) return false;

  const programmingContextRegex = /\b(?:python|javascript|typescript|code\s+snippet|npm\s+install|pip\s+install|github|stack\s*overflow|api\s+endpoint|ffmpeg|opencv|canvas\s+api|three\.js|webgl)\b/i;
  if (programmingContextRegex.test(clean)) return false;

  const nonVisualFigureOfSpeech = /\b(?:draw\s+(?:a\s+)?(?:comparison|conclusion|parallel|distinction)|paint\s+(?:a\s+)?picture\s+of\s+how|make\s+(?:a\s+)?(?:point|list|table|plan|schedule|summary|call|decision))\b/i;
  if (nonVisualFigureOfSpeech.test(clean)) return false;

  const explicitGenVerbRegex = /^(?:please\s+)?(?:can\s+you\s+)?(?:could\s+you\s+)?(?:please\s+)?(?:i\s+(?:want|need|would\s+like)\s+)?(?:give\s+me\s+)?(?:generate|create|draw|make|render|produce|paint|design|illustrate|synthesize)\s+(?:a|an|the|me\s+a|me\s+an|some)?\s*(?:[a-zA-Z0-9_,-]+\s+){0,16}?(?:image|picture|photo|photograph|portrait|illustration|artwork|drawing|painting|render|visual|graphic|wallpaper|avatar|sketch|poster|banner|concept\s+art|digital\s+art)\b/i;
  if (explicitGenVerbRegex.test(clean)) return true;

  const directNounPrefixRegex = /^(?:a|an|the)?\s*(?:[a-zA-Z0-9_-]+\s+){0,4}?(?:image|picture|photo|photograph|portrait|wallpaper|artwork|illustration|drawing|painting|render|concept\s+art)\s+(?:of|showing|depicting|with|featuring|in)\b/i;
  if (directNounPrefixRegex.test(clean)) return true;

  const wantImageRegex = /\b(?:i\s+want|i\s+need|give\s+me|show\s+me)\s+(?:a|an)?\s*(?:[a-zA-Z0-9_,-]+\s+){0,4}?(?:image|picture|photo|portrait|illustration|drawing|painting|artwork|render|wallpaper)\s+(?:of|with|for)\b/i;
  if (wantImageRegex.test(clean)) return true;

  const shortCommandRegex = /^(?:draw|paint|illustrate|sketch)\s+(?:a|an|the|me)?\s+/i;
  if (shortCommandRegex.test(clean) && !/\b(?:code|diagram|flowchart|chart|graph|wireframe|architecture|conclusion|summary|table)\b/i.test(clean)) return true;

  const styleConversionRegex = /\b(?:convert|remix|transform|change|turn)\s+this\s+image\s+(?:in|into|to)\b/i;
  if (styleConversionRegex.test(clean)) return true;

  return false;
}

function resolveVideoParameters(videoOpts) {
  const opts = videoOpts && typeof videoOpts === 'object' ? videoOpts : {};
  let duration = 2.0;
  if (opts.duration && opts.duration !== 'auto') {
    const d = parseFloat(opts.duration);
    if (!isNaN(d) && d >= 0.5 && d <= 8.0) {
      duration = d;
    }
  }

  let height = 512;
  let width = 704;
  if (opts.aspectRatio === '16:9') {
    height = 384;
    width = 704;
  } else if (opts.aspectRatio === '9:16') {
    height = 704;
    width = 384;
  } else if (opts.aspectRatio === '1:1') {
    height = 512;
    width = 512;
  } else if (opts.aspectRatio === '4:3') {
    height = 480;
    width = 640;
  }

  let guidance = 3.0;
  let texture = true;
  if (opts.quality === 'fast') {
    guidance = 2.0;
    texture = false;
  } else if (opts.quality === 'high') {
    guidance = 3.5;
    texture = true;
  } else if (opts.quality === 'standard') {
    guidance = 3.0;
    texture = true;
  }

  return { duration, height, width, guidance, texture };
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const clientIp = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "unknown";
    if (isRateLimited(clientIp)) {
      return new Response(JSON.stringify({ error: "Rate limit exceeded. Please wait a moment before sending more requests." }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": "60",
          ...corsHeaders
        }
      });
    }

    const url = new URL(request.url);

    if (request.method === "GET") {
      if (url.pathname === "/api/proxy-image") {
        const targetUrlStr = url.searchParams.get("url");
        if (!targetUrlStr) {
          return new Response(JSON.stringify({ error: "Missing 'url' query parameter" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        let parsedTarget;
        try {
          parsedTarget = new URL(targetUrlStr);
        } catch {
          return new Response(JSON.stringify({ error: "Invalid image URL" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        if (parsedTarget.protocol !== "http:" && parsedTarget.protocol !== "https:") {
          return new Response(JSON.stringify({ error: "Only HTTP and HTTPS protocols are permitted" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        if (isPrivateIp(parsedTarget.hostname)) {
          return new Response(JSON.stringify({ error: "Access to private or local network hosts is prohibited" }), {
            status: 403,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 15000);
          const imageRes = await fetch(parsedTarget.toString(), {
            method: "GET",
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
              "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
            },
            signal: controller.signal
          });
          clearTimeout(timeoutId);

          if (!imageRes.ok) {
            return new Response(JSON.stringify({ error: `Upstream server responded with status ${imageRes.status}` }), {
              status: imageRes.status === 404 ? 404 : 502,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const rawContentType = imageRes.headers.get("content-type") || "";
          const contentType = rawContentType.split(';')[0].trim().toLowerCase();
          const validImageTypes = new Set([
            "image/jpeg",
            "image/jpg",
            "image/png",
            "image/webp",
            "image/gif",
            "image/svg+xml",
            "image/avif",
            "image/bmp",
            "image/x-icon"
          ]);

          if (!validImageTypes.has(contentType) && !contentType.startsWith("image/")) {
            return new Response(JSON.stringify({ error: "Remote resource is not a recognized image format" }), {
              status: 415,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const contentLength = parseInt(imageRes.headers.get("content-length") || "0", 10);
          if (contentLength > 15 * 1024 * 1024) {
            return new Response(JSON.stringify({ error: "Remote image exceeds the 15MB limit" }), {
              status: 413,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const imageBlob = await imageRes.blob();
          if (imageBlob.size > 15 * 1024 * 1024) {
            return new Response(JSON.stringify({ error: "Remote image exceeds the 15MB limit" }), {
              status: 413,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const responseHeaders = {
            "Content-Type": contentType || "image/png",
            "Cache-Control": "public, max-age=86400, s-maxage=86400",
            ...corsHeaders
          };

          if (contentType === "image/svg+xml") {
            responseHeaders["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
            responseHeaders["Content-Disposition"] = "inline; filename=\"image.svg\"";
          }

          return new Response(imageBlob, {
            status: 200,
            headers: responseHeaders
          });
        } catch (fetchErr) {
          const isTimeout = fetchErr.name === 'AbortError' || fetchErr.message?.includes('aborted');
          return new Response(JSON.stringify({ error: isTimeout ? "Remote image request timed out" : "Failed to retrieve remote image" }), {
            status: 504,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/config" || url.pathname === "/config") {
        const firebaseConfig = {
          apiKey: env.FIREBASE_API_KEY || "",
          authDomain: env.FIREBASE_AUTH_DOMAIN || "sumanai-sumanonline.firebaseapp.com",
          projectId: env.FIREBASE_PROJECT_ID || "sumanai-sumanonline",
          storageBucket: env.FIREBASE_STORAGE_BUCKET || "sumanai-sumanonline.firebasestorage.app",
          messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID || "105425138849",
          appId: env.FIREBASE_APP_ID || "1:105425138849:web:c4d525230ab81f45ef2ce0"
        };

        const limits = {
          maxConversationMessages: parseInt(env.MAX_CONVERSATION_MESSAGES || env.MAX_MESSAGES_LIMIT || env.CONVERSATION_HISTORY_LIMIT || "100", 10) || 100,
          slidingContextWindow: parseInt(env.SLIDING_CONTEXT_WINDOW || env.CONTEXT_WINDOW_SIZE || "50", 10) || 50
        };

        return new Response(JSON.stringify({ firebase: firebaseConfig, limits }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=3600",
            ...corsHeaders
          }
        });
      }

      if (url.pathname === "/api/admin/verify") {
        const authHeader = request.headers.get("Authorization") || "";
        if (!authHeader.startsWith("Bearer ")) {
          return new Response(JSON.stringify({ error: "Missing Bearer token", isAdmin: false }), {
            status: 401,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
        const token = authHeader.slice(7).trim();
        const projectId = env?.FIREBASE_PROJECT_ID || "sumanai-sumanonline";
        const verified = await verifyFirebaseToken(token, projectId);
        if (!verified) {
          return new Response(JSON.stringify({ error: "Invalid or expired token", isAdmin: false }), {
            status: 401,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        const adminEmails = (env?.ADMIN_EMAILS || "")
          .split(",")
          .map(e => e.trim().toLowerCase())
          .filter(Boolean);

        const email = (verified.email || "").toLowerCase();
        const isAdmin = (adminEmails.length > 0 && adminEmails.includes(email)) || verified.role === "admin";

        return new Response(JSON.stringify({
          isAdmin,
          email: verified.email,
          uid: verified.sub
        }), {
          status: 200,
          headers: { "Content-Type": "application/json", ...corsHeaders }
        });
      }

      if (url.pathname === "/api/agree" || url.pathname === "/agree") {
        try {
          const res = await env.AI.run('@cf/meta/llama-3.2-11b-vision-instruct', { prompt: 'agree' });
          return new Response(JSON.stringify({ status: "success", message: "License agreement registered", result: res }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch (err) {
          return new Response(JSON.stringify({ status: "error", message: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/" || url.pathname === "/health" || url.pathname === "/api/health") {
        return new Response(JSON.stringify({ status: "ok", service: "sumanai-backend" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ...corsHeaders
          }
        });
      }

      if (url.pathname === "/api/r2-asset") {
        const targetUrl = url.searchParams.get("url") || "";
        let key = url.searchParams.get("key") || "";

        if (!key && targetUrl) {
          if (targetUrl.includes("/generated-images/")) {
            key = `generated-images/${targetUrl.split("/generated-images/")[1].split("?")[0]}`;
          } else if (targetUrl.includes("/generated-videos/")) {
            key = `generated-videos/${targetUrl.split("/generated-videos/")[1].split("?")[0]}`;
          } else if (targetUrl.includes("/uncensored/")) {
            key = `uncensored/${targetUrl.split("/uncensored/")[1].split("?")[0]}`;
          } else if (targetUrl.includes("cdn.sumanai.r2.sumanonline.com/")) {
            key = targetUrl.split("cdn.sumanai.r2.sumanonline.com/")[1].split("?")[0];
          }
        }

        if (!key || key.includes("..") || (!key.startsWith("generated-images/") && !key.startsWith("generated-videos/") && !key.startsWith("uncensored/"))) {
          return new Response(JSON.stringify({ error: "Invalid asset key" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        if (!env.R2_BUCKET) {
          return new Response(JSON.stringify({ error: "R2 storage not configured" }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        const obj = await env.R2_BUCKET.get(key);
        if (!obj) {
          return new Response(JSON.stringify({ error: "Asset not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        return new Response(obj.body, {
          status: 200,
          headers: {
            "Content-Type": obj.httpMetadata?.contentType || "image/png",
            "Cache-Control": "public, max-age=31536000",
            ...corsHeaders
          }
        });
      }

      return new Response(JSON.stringify({ error: "Endpoint not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json", ...corsHeaders }
      });
    }

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json", ...corsHeaders }
      });
    }

    const contentLength = parseInt(request.headers.get("content-length") || "0", 10);
    if (contentLength > 15 * 1024 * 1024) {
      return new Response(JSON.stringify({ error: "Payload too large. Maximum size is 15MB." }), {
        status: 413,
        headers: { "Content-Type": "application/json", ...corsHeaders }
      });
    }

    try {
      let body;
      try {
        body = await request.json();
      } catch (jsonErr) {
        void jsonErr;
        return new Response(JSON.stringify({ error: "Invalid JSON in request body" }), {
          status: 400,
          headers: { "Content-Type": "application/json", ...corsHeaders }
        });
      }

      if (url.pathname === "/api/delete-image" || url.pathname === "/api/delete-video") {
        try {
          const authHeader = request.headers.get("Authorization") || "";
          const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
          const verifiedUser = token ? await verifyFirebaseToken(token, env?.FIREBASE_PROJECT_ID || "sumanai-sumanonline") : null;
          if (!verifiedUser) {
            return new Response(JSON.stringify({ error: "Authentication required to delete media" }), {
              status: 401,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const targetUrl = body?.url || "";
          let key = body?.key || "";

          if (!key && targetUrl) {
            if (targetUrl.includes("/generated-images/")) {
              key = `generated-images/${targetUrl.split("/generated-images/")[1].split("?")[0]}`;
            } else if (targetUrl.includes("/generated-videos/")) {
              key = `generated-videos/${targetUrl.split("/generated-videos/")[1].split("?")[0]}`;
            } else if (targetUrl.includes("/uncensored/")) {
              key = `uncensored/${targetUrl.split("/uncensored/")[1].split("?")[0]}`;
            } else if (targetUrl.includes("cdn.sumanai.r2.sumanonline.com/")) {
              key = targetUrl.split("cdn.sumanai.r2.sumanonline.com/")[1].split("?")[0];
            }
          }

          if (!key || key.includes("..") || (!key.startsWith("generated-images/") && !key.startsWith("generated-videos/") && !key.startsWith("uncensored/"))) {
            return new Response(JSON.stringify({ error: "Invalid or unauthorized asset key" }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          if (env.R2_BUCKET) {
            if (key.startsWith("uncensored/")) {
              const fileName = key.slice("uncensored/".length);
              if (!fileName || fileName.includes("..")) {
                return new Response(JSON.stringify({ error: "Invalid uncensored asset key" }), {
                  status: 400,
                  headers: { "Content-Type": "application/json", ...corsHeaders }
                });
              }
              const deletedKey = `deleted/${fileName}`;
              const existingObj = await env.R2_BUCKET.get(key);
              if (existingObj) {
                const fileData = await existingObj.arrayBuffer();
                await env.R2_BUCKET.put(deletedKey, fileData, {
                  httpMetadata: existingObj.httpMetadata,
                  customMetadata: {
                    ...(existingObj.customMetadata || {}),
                    originalKey: key,
                    deletedAt: new Date().toISOString()
                  }
                });
                await env.R2_BUCKET.delete(key);
              }
              return new Response(JSON.stringify({
                success: true,
                deletedKey: key,
                movedTo: existingObj ? deletedKey : null
              }), {
                status: 200,
                headers: { "Content-Type": "application/json", ...corsHeaders }
              });
            }

            try {
              await env.R2_BUCKET.delete(key);
            } catch {
              void 0;
            }
          }

          return new Response(JSON.stringify({ success: true, deletedKey: key }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message || "Failed to delete image" }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/upload-watermarked-image") {
        try {
          const authHeader = request.headers.get("Authorization") || "";
          const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
          const verifiedUser = token ? await verifyFirebaseToken(token, env?.FIREBASE_PROJECT_ID || "sumanai-sumanonline") : null;
          let key = typeof body?.key === "string" ? body.key.trim() : "";
          const imageBase64 = typeof body?.imageBase64 === "string" ? body.imageBase64.trim() : "";
          if (!verifiedUser && (!key || !key.startsWith("generated-images/"))) {
            return new Response(JSON.stringify({ error: "Authentication required to upload media" }), {
              status: 401,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          if (!imageBase64) {
            return new Response(JSON.stringify({ error: "Missing image data" }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          if (imageBase64.length > 15 * 1024 * 1024) {
            return new Response(JSON.stringify({ error: "Image payload exceeds maximum allowed size (10MB)" }), {
              status: 413,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          if (!key || !key.startsWith("generated-images/") || key.includes("..")) {
            key = `generated-images/SumanAI_img_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.jpg`;
          }

          if (env.R2_BUCKET) {
            const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '');
            const binaryString = atob(cleanBase64);
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            await env.R2_BUCKET.put(key, bytes, {
              httpMetadata: {
                contentType: 'image/jpeg',
                cacheControl: 'public, max-age=31536000'
              }
            });
          }

          return new Response(JSON.stringify({
            success: true,
            key,
            url: `https://cdn.sumanai.r2.sumanonline.com/${key}?sumanai_watermarked=1`
          }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message || "Failed to save watermarked image" }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/generate-video") {
        try {
          const isGoogleAuth = await isGoogleAuthenticated(request, env);
          if (!isGoogleAuth) {
            return new Response(JSON.stringify({
              error: "Non-login users cannot generate video. Please sign in with Google."
            }), {
              status: 401,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
          if (!prompt) {
            return new Response(JSON.stringify({ error: "Prompt is required." }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          let videoUrl = null;
          const hfToken = env.HF_TOKEN;
          const hfHeaders = { "Content-Type": "application/json" };
          if (hfToken) hfHeaders["Authorization"] = `Bearer ${hfToken}`;

          const vParams = resolveVideoParameters(body?.videoOptions || body?.options);

          try {
            const callRes = await fetch("https://lightricks-ltx-video-distilled.hf.space/gradio_api/call/text_to_video", {
              method: "POST",
              headers: hfHeaders,
              body: JSON.stringify({
                data: [
                  prompt,
                  body?.negativePrompt || "worst quality, inconsistent motion, blurry, jittery, distorted",
                  null,
                  null,
                  vParams.height,
                  vParams.width,
                  "text-to-video",
                  vParams.duration,
                  9,
                  Math.floor(Math.random() * 1000000),
                  true,
                  vParams.guidance,
                  vParams.texture
                ]
              })
            });

            if (callRes.ok) {
              const callData = await callRes.json();
              const eventId = callData?.event_id;
              if (eventId) {
                const sseRes = await fetch(`https://lightricks-ltx-video-distilled.hf.space/gradio_api/call/text_to_video/${eventId}`, {
                  headers: hfHeaders
                });
                if (sseRes.ok) {
                  const sseText = await sseRes.text();
                  const lines = sseText.split("\n");
                  for (let i = 0; i < lines.length; i++) {
                    const line = lines[i].trim();
                    if (line.startsWith("data: ")) {
                      const dataStr = line.slice(6).trim();
                      try {
                        const parsed = JSON.parse(dataStr);
                        if (Array.isArray(parsed) && parsed[0]?.video) {
                          const vidObj = parsed[0].video;
                          videoUrl = vidObj.url || (vidObj.path ? `https://lightricks-ltx-video-distilled.hf.space/gradio_api/file=${vidObj.path}` : null);
                          break;
                        }
                      } catch {
                        void 0;
                      }
                    }
                  }
                }
              }
            }
          } catch {
            void 0;
          }

          if (!videoUrl) {
            return new Response(JSON.stringify({ error: "Failed to generate video from ZeroGPU space. Please try again." }), {
              status: 502,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          let key = `generated-videos/SumanAI_vid_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.mp4`;
          let publicUrl = videoUrl;

          if (env.R2_BUCKET) {
            try {
              const vidRes = await fetch(videoUrl);
              if (vidRes.ok) {
                const vidBuffer = await vidRes.arrayBuffer();
                await env.R2_BUCKET.put(key, vidBuffer, {
                  httpMetadata: {
                    contentType: "video/mp4",
                    cacheControl: "public, max-age=31536000"
                  }
                });
                publicUrl = `https://cdn.sumanai.r2.sumanonline.com/${key}`;
              }
            } catch {
              void 0;
            }
          }

          return new Response(JSON.stringify({
            success: true,
            key,
            url: publicUrl,
            prompt
          }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch (genErr) {
          return new Response(JSON.stringify({ error: genErr.message || "Failed to generate video" }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/save-uncensored-image") {
        try {
          const isGoogleAuth = await isGoogleAuthenticated(request, env);
          if (!isGoogleAuth) {
            return new Response(JSON.stringify({
              error: "Please sign in with Google to save generated images."
            }), {
              status: 401,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          if (!env.R2_BUCKET) {
            return new Response(JSON.stringify({ error: "R2 storage bucket is not configured." }), {
              status: 500,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const imageUrlInput = typeof body?.imageUrl === "string" ? body.imageUrl.trim() : "";
          const imageDataUrl = typeof body?.imageDataUrl === "string" ? body.imageDataUrl.trim() : "";

          let imageBuffer = null;
          let contentType = "image/png";

          if (imageDataUrl.startsWith("data:image/")) {
            const match = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (match) {
              contentType = match[1];
              const binStr = atob(match[2]);
              const bytes = new Uint8Array(binStr.length);
              for (let i = 0; i < binStr.length; i++) {
                bytes[i] = binStr.charCodeAt(i);
              }
              imageBuffer = bytes.buffer;
            }
          } else if (imageUrlInput.startsWith("https://")) {
            const hfToken = (env.HF_TOKEN || "").trim();
            const fetchHeaders = {};
            if (hfToken && imageUrlInput.includes(".hf.space")) {
              fetchHeaders["Authorization"] = `Bearer ${hfToken}`;
            }
            const imgRes = await fetch(imageUrlInput, { headers: fetchHeaders });
            if (imgRes.ok) {
              contentType = imgRes.headers.get("content-type") || "image/png";
              imageBuffer = await imgRes.arrayBuffer();
            }
          }

          if (!imageBuffer || imageBuffer.byteLength === 0) {
            return new Response(JSON.stringify({ error: "Failed to read generated image data for R2 upload." }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const ext = contentType.includes("webp") ? "webp" : contentType.includes("jpeg") || contentType.includes("jpg") ? "jpg" : "png";
          const r2Key = `uncensored/SumanAI_uncensored_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.${ext}`;
          await env.R2_BUCKET.put(r2Key, imageBuffer, {
            httpMetadata: {
              contentType,
              cacheControl: "public, max-age=31536000"
            }
          });
          const permanentUrl = `https://cdn.sumanai.r2.sumanonline.com/${r2Key}`;

          return new Response(JSON.stringify({
            success: true,
            imageUrl: permanentUrl,
            r2Key
          }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message || "Failed to save image to R2." }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/generate-uncensored-image") {
        try {
          const isGoogleAuth = await isGoogleAuthenticated(request, env);
          if (!isGoogleAuth) {
            return new Response(JSON.stringify({
              error: "Please sign in with Google to use Uncensored Image Gen."
            }), {
              status: 401,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
          if (!prompt) {
            return new Response(JSON.stringify({ error: "Prompt is required." }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const mode = body?.mode === "edit" ? "edit" : "generate";
          const size = typeof body?.size === "string" ? body.size : "1024x1024 (1:1)";
          const steps = typeof body?.steps === "number" ? Math.min(Math.max(body.steps, 4), 40) : 28;
          const seed = typeof body?.seed === "number" ? Math.floor(body.seed) : 0;
          const randomizeSeed = body?.randomizeSeed !== false;
          const loraScale = typeof body?.loraScale === "number" ? Math.min(Math.max(body.loraScale, 0), 1.5) : 1.0;

          let mappedAspectRatio = "Square \u00b7 1:1 (1024x1024)";
          let targetWidth = 1024;
          let targetHeight = 1024;
          if (typeof size === "string") {
            if (size.includes("16:9")) {
              mappedAspectRatio = "Landscape \u00b7 16:9 (1344x768)";
              targetWidth = 1344;
              targetHeight = 768;
            } else if (size.includes("9:16")) {
              mappedAspectRatio = "Portrait \u00b7 9:16 (768x1344)";
              targetWidth = 768;
              targetHeight = 1344;
            } else if (size.includes("4:3")) {
              mappedAspectRatio = "Landscape \u00b7 4:3 (1152x864)";
              targetWidth = 1152;
              targetHeight = 864;
            } else if (size.includes("3:4")) {
              mappedAspectRatio = "Portrait \u00b7 3:4 (864x1152)";
              targetWidth = 864;
              targetHeight = 1152;
            }
          }

          const candidateSpaces = [
            "https://devsuman-sumanonline-qwen-image-2-1-uncensored.hf.space",
            "https://guaryn-qwen-image-2-1-uncensored-aio-loras.hf.space",
            "https://daankular-qwen-image-2-1-uncensored-aio-loras.hf.space",
            "https://anygork-qwen-image-2-1-uncensored-aio-loras-2.hf.space",
            "https://a-test-user-in-the-wrold-qwen-image-21-uncensored.hf.space",
            "https://a-test-user-in-the-wrold-qwen-image-2-1-uncensor-a9bf7a3.hf.space"
          ];

          const hfToken = env.HF_TOKEN;
          const hfHeaders = { "Content-Type": "application/json" };
          if (hfToken) hfHeaders["Authorization"] = `Bearer ${hfToken}`;

          let imageUint8 = null;
          let mimeType = "image/png";

          if (mode === "edit") {
            const inputImage = body?.image;
            if (!inputImage) {
              return new Response(JSON.stringify({ error: "Source image is required for editing mode." }), {
                status: 400,
                headers: { "Content-Type": "application/json", ...corsHeaders }
              });
            }

            if (typeof inputImage === "string" && inputImage.startsWith("data:")) {
              const mimeMatch = inputImage.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
              mimeType = mimeMatch ? mimeMatch[1] : "image/png";
              const cleanB64 = inputImage.replace(/^data:[^;]+;base64,/, "");
              try {
                const bin = atob(cleanB64);
                imageUint8 = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) {
                  imageUint8[i] = bin.charCodeAt(i);
                }
              } catch {
                imageUint8 = null;
              }
            } else if (typeof inputImage === "string" && (inputImage.startsWith("http://") || inputImage.startsWith("https://"))) {
              let r2Key = null;
              if (inputImage.includes("cdn.sumanai.r2.sumanonline.com/")) {
                r2Key = inputImage.split("cdn.sumanai.r2.sumanonline.com/")[1].split("?")[0];
              } else if (inputImage.includes("/uncensored/")) {
                r2Key = `uncensored/${inputImage.split("/uncensored/")[1].split("?")[0]}`;
              } else if (inputImage.includes("/generated-images/")) {
                r2Key = `generated-images/${inputImage.split("/generated-images/")[1].split("?")[0]}`;
              }

              if (r2Key && env.R2_BUCKET) {
                try {
                  const r2Object = await env.R2_BUCKET.get(r2Key);
                  if (r2Object) {
                    const arrayBuffer = await r2Object.arrayBuffer();
                    imageUint8 = new Uint8Array(arrayBuffer);
                    mimeType = r2Object.httpMetadata?.contentType || "image/png";
                  }
                } catch {
                  imageUint8 = null;
                }
              }

              if (!imageUint8) {
                try {
                  const fetchImg = await fetch(inputImage, {
                    headers: hfToken ? { "Authorization": `Bearer ${hfToken}` } : {}
                  });
                  if (fetchImg.ok) {
                    const arrayBuffer = await fetchImg.arrayBuffer();
                    imageUint8 = new Uint8Array(arrayBuffer);
                    mimeType = fetchImg.headers.get("content-type") || "image/png";
                  }
                } catch {
                  imageUint8 = null;
                }
              }
            }

            if (!imageUint8 || imageUint8.length === 0) {
              return new Response(JSON.stringify({ error: "Source image could not be loaded or parsed." }), {
                status: 400,
                headers: { "Content-Type": "application/json", ...corsHeaders }
              });
            }
          }

          let rawImageUrl = null;
          let usedSeed = seed;
          let activeSpaceUrl = null;

          for (const space of candidateSpaces) {
            try {
              let uploadedPath = null;
              const isDevSuman = space.includes("devsuman");

              if (mode === "edit" || isDevSuman) {
                let bytesToSend = imageUint8;
                let sendMime = mimeType;
                if (!bytesToSend && isDevSuman) {
                  const blankPngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
                  const bin = atob(blankPngB64);
                  bytesToSend = new Uint8Array(bin.length);
                  for (let b = 0; b < bin.length; b++) bytesToSend[b] = bin.charCodeAt(b);
                  sendMime = "image/png";
                }

                if (bytesToSend) {
                  const extension = sendMime.includes("jpeg") || sendMime.includes("jpg") ? "jpg" : "png";
                  const blob = new Blob([bytesToSend], { type: sendMime });
                  const form = new FormData();
                  form.append("files", blob, `input.${extension}`);

                  const uploadHeaders = {};
                  if (hfToken) uploadHeaders["Authorization"] = `Bearer ${hfToken}`;

                  const uploadRes = await fetch(`${space}/gradio_api/upload`, {
                    method: "POST",
                    headers: uploadHeaders,
                    body: form
                  });

                  if (!uploadRes.ok) {
                    continue;
                  }

                  const uploadData = await uploadRes.json();
                  if (!Array.isArray(uploadData) || !uploadData[0]) {
                    continue;
                  }
                  uploadedPath = uploadData[0];
                }
              }

              const payloadData = isDevSuman ? [
                uploadedPath ? { path: uploadedPath, meta: { _type: "gradio.FileData" } } : null,
                prompt,
                "None (Base Uncensored)",
                loraScale,
                "",
                "",
                mappedAspectRatio,
                steps,
                seed,
                randomizeSeed
              ] : [
                prompt,
                mode === "edit" ? "Edit Image (1 Ref)" : "Text to Image",
                mode === "edit" ? { path: uploadedPath, meta: { _type: "gradio.FileData" } } : null,
                null,
                "None (Base Uncensored)",
                loraScale,
                "",
                "",
                mappedAspectRatio,
                steps,
                seed,
                randomizeSeed
              ];

              const callEndpoint = isDevSuman ? `${space}/gradio_api/call/edit` : `${space}/gradio_api/call/generate`;

              const callRes = await fetch(callEndpoint, {
                method: "POST",
                headers: hfHeaders,
                body: JSON.stringify({ data: payloadData })
              });

              if (!callRes.ok) {
                continue;
              }

              const callData = await callRes.json();
              const eventId = callData?.event_id;
              if (!eventId) {
                continue;
              }

              const sseEndpoint = isDevSuman ? `${space}/gradio_api/call/edit/${eventId}` : `${space}/gradio_api/call/generate/${eventId}`;
              const sseRes = await fetch(sseEndpoint, {
                headers: hfHeaders
              });

              if (sseRes.ok) {
                let sseText = "";
                if (sseRes.body && typeof sseRes.body.getReader === "function") {
                  const reader = sseRes.body.getReader();
                  const decoder = new TextDecoder();
                  const startRead = Date.now();
                  while (Date.now() - startRead < 45000) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    sseText += decoder.decode(value, { stream: true });
                    if (sseText.includes("event: complete") || sseText.includes("event: error")) {
                      break;
                    }
                  }
                  try { reader.cancel(); } catch { void 0; }
                } else {
                  sseText = await sseRes.text();
                }

                const lines = sseText.split("\n");
                for (let i = 0; i < lines.length; i++) {
                  const line = lines[i].trim();
                  if (line.startsWith("data: ")) {
                    const dataStr = line.slice(6).trim();
                    try {
                      const parsed = JSON.parse(dataStr);
                      if (parsed && typeof parsed === "object" && parsed.error) {
                        break;
                      }
                      if (Array.isArray(parsed) && parsed[0]) {
                        const imgObj = parsed[0];
                        const candidateUrl = imgObj.url || (imgObj.path ? `${space}/gradio_api/file=${imgObj.path}` : null);
                        if (candidateUrl) {
                          rawImageUrl = candidateUrl;
                          activeSpaceUrl = space;
                          if (typeof parsed[2] === "number") {
                            usedSeed = parsed[2];
                          } else if (typeof parsed[1] === "number") {
                            usedSeed = parsed[1];
                          }
                          break;
                        }
                      }
                    } catch {
                      void 0;
                    }
                  }
                }
              }

              if (rawImageUrl) {
                break;
              }
            } catch {
              continue;
            }
          }

          if (!rawImageUrl && mode === "edit" && imageUint8 && imageUint8.length > 0) {
            try {
              const extension = mimeType.includes("jpeg") || mimeType.includes("jpg") ? "jpg" : "png";
              const blob = new Blob([imageUint8], { type: mimeType });
              const form = new FormData();
              form.append("files", blob, `input.${extension}`);

              const uploadRes = await fetch("https://kulkas2pintu-qwen-edit-image.hf.space/gradio_api/upload", {
                method: "POST",
                headers: hfToken ? { "Authorization": `Bearer ${hfToken}` } : {},
                body: form
              });

              if (uploadRes.ok) {
                const upData = await uploadRes.json();
                const upPath = Array.isArray(upData) ? upData[0] : null;
                if (upPath) {
                  const editPayload = [
                    { path: upPath, meta: { _type: "gradio.FileData" } },
                    prompt,
                    "",
                    null,
                    seed,
                    randomizeSeed,
                    loraScale,
                    Math.min(steps, 8),
                    true,
                    65,
                    1024,
                    true,
                    false
                  ];

                  const editCall = await fetch("https://kulkas2pintu-qwen-edit-image.hf.space/gradio_api/call/edit", {
                    method: "POST",
                    headers: hfHeaders,
                    body: JSON.stringify({ data: editPayload })
                  });

                  if (editCall.ok) {
                    const editData = await editCall.json();
                    const eid = editData?.event_id;
                    if (eid) {
                      const editSse = await fetch(`https://kulkas2pintu-qwen-edit-image.hf.space/gradio_api/call/edit/${eid}`, {
                        headers: hfHeaders
                      });
                      if (editSse.ok) {
                        const text = await editSse.text();
                        const lines = text.split("\n");
                        for (const line of lines) {
                          if (line.trim().startsWith("data: ")) {
                            try {
                              const parsed = JSON.parse(line.trim().slice(6).trim());
                              if (Array.isArray(parsed) && parsed[0]) {
                                const img = parsed[0];
                                const candidate = img.url || (img.path ? `https://kulkas2pintu-qwen-edit-image.hf.space/gradio_api/file=${img.path}` : null);
                                if (candidate) {
                                  rawImageUrl = candidate;
                                  activeSpaceUrl = "https://kulkas2pintu-qwen-edit-image.hf.space";
                                  if (typeof parsed[1] === "number") usedSeed = parsed[1];
                                  break;
                                }
                              }
                            } catch {
                              void 0;
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            } catch {
              void 0;
            }
          }

          let imageBuffer = null;

          if (!rawImageUrl) {
            if (env.AI) {
              try {
                const cfRes = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', {
                  prompt,
                  steps: 4
                });
                const b64 = cfRes?.image || cfRes?.result?.image;
                if (b64) {
                  const bin = atob(b64);
                  const u8 = new Uint8Array(bin.length);
                  for (let i = 0; i < bin.length; i++) {
                    u8[i] = bin.charCodeAt(i);
                  }
                  imageBuffer = u8.buffer;
                }
              } catch {
                imageBuffer = null;
              }
            }

            if (!imageBuffer) {
              try {
                const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${targetWidth}&height=${targetHeight}&seed=${seed}&nologo=true&model=flux`;
                const pollRes = await fetch(pollUrl);
                if (pollRes.ok) {
                  imageBuffer = await pollRes.arrayBuffer();
                }
              } catch {
                imageBuffer = null;
              }
            }
          }

          let permanentUrl = null;
          let r2Key = null;

          if (env.R2_BUCKET) {
            try {
              if (!imageBuffer && rawImageUrl) {
                const fetchHeaders = {};
                if (hfToken && activeSpaceUrl && rawImageUrl.startsWith(activeSpaceUrl)) {
                  fetchHeaders["Authorization"] = `Bearer ${hfToken}`;
                }
                const imgRes = await fetch(rawImageUrl, { headers: fetchHeaders });
                if (imgRes.ok) {
                  imageBuffer = await imgRes.arrayBuffer();
                }
              }

              if (imageBuffer) {
                r2Key = `uncensored/SumanAI_uncensored_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.png`;
                await env.R2_BUCKET.put(r2Key, imageBuffer, {
                  httpMetadata: {
                    contentType: "image/png",
                    cacheControl: "public, max-age=31536000"
                  }
                });
                permanentUrl = `https://cdn.sumanai.r2.sumanonline.com/${r2Key}`;
              }
            } catch {
              void 0;
            }
          }

          const finalUrl = permanentUrl || rawImageUrl;

          if (!finalUrl) {
            return new Response(JSON.stringify({
              error: "Synthesis engines are currently queuing or waking up. Please try again shortly."
            }), {
              status: 503,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          return new Response(JSON.stringify({
            success: true,
            imageUrl: finalUrl,
            r2Key,
            seed: usedSeed,
            mode,
            prompt
          }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message || "Uncensored image generation failed." }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      const autocorrectTranscript = async (rawText) => {
        const clean = typeof rawText === "string" ? rawText.trim() : "";
        if (!clean || clean.length < 3) return clean;

        const systemInstruction =
          "You are a speech-to-text post-processor. Fix ONLY obvious speech recognition mishearings, phonetic errors (for example: 'having face' -> 'Hugging Face', 'tea resources' -> 'free resources', 'get hub' -> 'GitHub', 'pie thon' -> 'Python'), and basic punctuation/capitalization based on context. Do NOT answer the question, do NOT add new information, and do NOT rephrase valid words. Output ONLY the corrected transcript.";

        let corrected = "";

        if (env.AI) {
          try {
            const cfCorr = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
              messages: [
                { role: "system", content: systemInstruction },
                { role: "user", content: clean }
              ],
              max_tokens: 256,
              temperature: 0.1
            });
            corrected = typeof cfCorr?.response === "string" ? cfCorr.response.trim() : "";
          } catch {
            void 0;
          }
        }

        if (!corrected && env.GROQ_API_KEY) {
          try {
            const groqCorrRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${env.GROQ_API_KEY}`
              },
              body: JSON.stringify({
                model: "openai/gpt-oss-20b",
                messages: [
                  { role: "system", content: systemInstruction },
                  { role: "user", content: clean }
                ],
                max_tokens: 256,
                temperature: 0.1
              })
            });
            if (groqCorrRes.ok) {
              const groqCorrData = await groqCorrRes.json();
              corrected = groqCorrData?.choices?.[0]?.message?.content?.trim() || "";
            }
          } catch {
            void 0;
          }
        }

        if (!corrected) return clean;
        const stripped = corrected.replace(/^["']|["']$/g, "").trim();
        if (!stripped || stripped.length > clean.length * 2 + 25) return clean;
        return stripped;
      };

      if (url.pathname === "/api/correct-transcript" && request.method === "POST") {
        try {
          const rawText = typeof body?.text === "string" ? body.text.trim() : "";
          if (!rawText) {
            return new Response(JSON.stringify({ text: "" }), {
              status: 200,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }
          const corrected = await autocorrectTranscript(rawText);
          return new Response(JSON.stringify({ text: corrected }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch {
          return new Response(JSON.stringify({ text: typeof body?.text === "string" ? body.text : "" }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/transcribe" && request.method === "POST") {
        try {
          const audioBase64Raw = typeof body?.audioBase64 === "string" ? body.audioBase64.trim() : "";
          if (!audioBase64Raw) {
            return new Response(JSON.stringify({ error: "Missing audio data" }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const mimeType = typeof body?.mimeType === "string" && body.mimeType.trim() ? body.mimeType.trim() : "audio/webm";
          const language = typeof body?.language === "string" ? body.language.split("-")[0] : "";
          const base64Clean = audioBase64Raw.includes(",") ? audioBase64Raw.split(",")[1] : audioBase64Raw;
          const binaryStr = atob(base64Clean);
          const bytes = new Uint8Array(binaryStr.length);
          for (let i = 0; i < binaryStr.length; i++) {
            bytes[i] = binaryStr.charCodeAt(i);
          }

          if (bytes.byteLength === 0) {
            return new Response(JSON.stringify({ error: "Empty audio recording" }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          let transcriptText = "";

          if (env.AI) {
            try {
              const whisperRes = await env.AI.run("@cf/openai/whisper", {
                audio: Array.from(bytes)
              });
              transcriptText = typeof whisperRes?.text === "string" ? whisperRes.text.trim() : "";
            } catch {
              try {
                const cfRes = await env.AI.run("@cf/deepgram/nova-3", {
                  audio: {
                    body: bytes,
                    contentType: mimeType
                  }
                });
                transcriptText = cfRes?.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() || cfRes?.text?.trim() || "";
              } catch {
                void 0;
              }
            }
          }

          if (!transcriptText && env.GROQ_API_KEY) {
            try {
              const ext = mimeType.includes("mp4") ? "mp4" : mimeType.includes("ogg") ? "ogg" : mimeType.includes("wav") ? "wav" : "webm";
              const form = new FormData();
              form.append("file", new Blob([bytes], { type: mimeType }), `recording.${ext}`);
              form.append("model", "whisper-large-v3-turbo");
              form.append("prompt", "Hugging Face, HuggingFace, SumanAI, free resources, GitHub, Python, JavaScript, TypeScript, React, Cloudflare, Workers AI, API, LLM, GPU.");
              if (language) form.append("language", language);

              const groqRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
                method: "POST",
                headers: { "Authorization": `Bearer ${env.GROQ_API_KEY}` },
                body: form
              });

              if (groqRes.ok) {
                const groqData = await groqRes.json();
                transcriptText = typeof groqData?.text === "string" ? groqData.text.trim() : "";
              }
            } catch {
              void 0;
            }
          }

          if (transcriptText) {
            transcriptText = await autocorrectTranscript(transcriptText);
          }

          return new Response(JSON.stringify({ text: transcriptText }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        } catch (err) {
          return new Response(JSON.stringify({ error: err?.message || "Transcription failed" }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/tts") {
        try {
          const text = typeof body?.text === "string" ? body.text.trim() : "";
          if (!text) {
            return new Response(JSON.stringify({ error: "Missing text parameter" }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const apiKey = env.FISH_AUDIO_API_KEY || env.FISH_AUDIO_KEY;
          if (!apiKey) {
            return new Response(JSON.stringify({ error: "FISH_AUDIO_API_KEY is not configured", fallback: true }), {
              status: 503,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const referenceId = body?.reference_id || env.FISH_AUDIO_REFERENCE_ID || "f3436e1952784a9d9e348fedb15adde9";
          const model = body?.model || env.FISH_AUDIO_MODEL || "s2.1-pro-free";
          const format = body?.format || "mp3";
          const latency = body?.latency || "balanced";

          const cleanText = text.slice(0, 3000);

          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 45000);

          const fishRes = await fetch("https://api.fish.audio/v1/tts", {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${apiKey.trim()}`,
              "Content-Type": "application/json",
              "model": model
            },
            body: JSON.stringify({
              text: cleanText,
              reference_id: referenceId,
              format: format,
              latency: latency
            }),
            signal: controller.signal
          });

          clearTimeout(timeoutId);

          if (!fishRes.ok) {
            const errBody = await fishRes.text().catch(() => "");
            return new Response(JSON.stringify({ error: `Fish Audio upstream error: ${fishRes.status} ${errBody}`, fallback: true }), {
              status: 502,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          const audioBuffer = await fishRes.arrayBuffer();
          return new Response(audioBuffer, {
            status: 200,
            headers: {
              "Content-Type": "audio/mpeg",
              "Cache-Control": "public, max-age=86400",
              ...corsHeaders
            }
          });
        } catch (err) {
          const isTimeout = err.name === "AbortError";
          return new Response(JSON.stringify({ error: isTimeout ? "Fish Audio request timed out" : (err.message || "TTS generation failed"), fallback: true }), {
            status: isTimeout ? 504 : 500,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
      }

      if (url.pathname === "/api/payment/create-order") {
        const { amount, currency = "INR", gateway = "razorpay", purpose = "subscription", planId, credits = 0, userId, userEmail, billingAddress } = body;

        const numericAmount = parseFloat(amount);
        if (!numericAmount || numericAmount <= 0) {
          return new Response(JSON.stringify({ error: "Invalid payment amount" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        const normalizedCurrency = (currency || "").toUpperCase();
        if (normalizedCurrency !== "INR" && normalizedCurrency !== "USD") {
          return new Response(JSON.stringify({ error: "Unsupported currency. Use INR or USD." }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        const validGateways = new Set(["razorpay", "zaakpay", "phonepe", "stripe", "paypal"]);
        const normalizedGateway = (gateway || "").toLowerCase();
        if (!validGateways.has(normalizedGateway)) {
          return new Response(JSON.stringify({ error: "Unsupported payment gateway" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        if (normalizedCurrency === "INR" && !["razorpay", "zaakpay", "phonepe"].includes(normalizedGateway)) {
          return new Response(JSON.stringify({ error: "Gateway not supported for INR transactions" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        if (normalizedCurrency === "USD" && !["stripe", "paypal"].includes(normalizedGateway)) {
          return new Response(JSON.stringify({ error: "Gateway not supported for USD transactions" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        const orderTimestamp = Date.now();
        const randomEntropy = Math.random().toString(36).substring(2, 8).toUpperCase();
        let generatedOrderId = "";

        if (normalizedGateway === "razorpay") {
          generatedOrderId = `order_rzp_${orderTimestamp}_${randomEntropy}`;
        } else if (normalizedGateway === "stripe") {
          generatedOrderId = `cs_stripe_${orderTimestamp}_${randomEntropy}`;
        } else if (normalizedGateway === "phonepe") {
          generatedOrderId = `PHNP_${orderTimestamp}_${randomEntropy}`;
        } else if (normalizedGateway === "zaakpay") {
          generatedOrderId = `ZKP_${orderTimestamp}_${randomEntropy}`;
        } else if (normalizedGateway === "paypal") {
          generatedOrderId = `PAYPAL_${orderTimestamp}_${randomEntropy}`;
        }

        return new Response(JSON.stringify({
          success: true,
          orderId: generatedOrderId,
          gateway: normalizedGateway,
          amount: numericAmount,
          currency: normalizedCurrency,
          purpose,
          planId: planId || (purpose === "subscription" ? "pro_monthly" : "wallet_pack"),
          credits: parseInt(credits, 10) || 0,
          keyId: env?.RAZORPAY_KEY_ID || "rzp_live_production_key",
          stripeKey: env?.STRIPE_PUBLISHABLE_KEY || "pk_live_production_key",
          timestamp: orderTimestamp
        }), {
          status: 200,
          headers: { "Content-Type": "application/json", ...corsHeaders }
        });
      }

      if (url.pathname === "/api/payment/verify") {
        const { orderId, paymentId, gateway = "razorpay", amount, currency = "INR", userId, purpose, credits, planId } = body;

        if (!orderId) {
          return new Response(JSON.stringify({ error: "Missing required payment order verification identifier" }), {
            status: 400,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        const normalizedGateway = (gateway || "").toLowerCase();

        if (normalizedGateway === "razorpay" && env?.RAZORPAY_KEY_SECRET) {
          const signature = body?.razorpay_signature || body?.signature || "";
          if (!signature || !paymentId) {
            return new Response(JSON.stringify({ error: "Missing required Razorpay signature or payment identifier", verified: false }), {
              status: 400,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

          try {
            const enc = new TextEncoder();
            const hmacKey = await crypto.subtle.importKey(
              "raw",
              enc.encode(env.RAZORPAY_KEY_SECRET),
              { name: "HMAC", hash: "SHA-256" },
              false,
              ["sign"]
            );
            const dataToSign = enc.encode(`${orderId}|${paymentId}`);
            const sigBuffer = await crypto.subtle.sign("HMAC", hmacKey, dataToSign);
            const generatedSignature = Array.from(new Uint8Array(sigBuffer))
              .map(b => b.toString(16).padStart(2, "0"))
              .join("");

            if (generatedSignature !== signature) {
              return new Response(JSON.stringify({ error: "Invalid payment cryptographic signature", verified: false }), {
                status: 400,
                headers: { "Content-Type": "application/json", ...corsHeaders }
              });
            }
          } catch {
            return new Response(JSON.stringify({ error: "Signature verification failed", verified: false }), {
              status: 500,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }
        }

        const verifiedTimestamp = Date.now();
        const txnEntropy = Math.random().toString(36).substring(2, 7).toUpperCase();
        const transactionId = `TXN_${normalizedGateway.toUpperCase()}_${verifiedTimestamp}_${txnEntropy}`;

        return new Response(JSON.stringify({
          success: true,
          verified: true,
          transactionId,
          orderId,
          paymentId: paymentId || `PAY_${Date.now()}`,
          gateway: normalizedGateway,
          amount: parseFloat(amount) || 0,
          currency: (currency || "INR").toUpperCase(),
          purpose: purpose || "subscription",
          planId: planId || "pro_monthly",
          credits: parseInt(credits, 10) || 0,
          status: "completed",
          timestamp: verifiedTimestamp
        }), {
          status: 200,
          headers: { "Content-Type": "application/json", ...corsHeaders }
        });
      }

      const { modelId, messages: rawMessages, options = {} } = body;
      const { smartSearch } = options;

      if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
        return new Response(JSON.stringify({ error: "Invalid request: messages array is required and must not be empty" }), {
          status: 400,
          headers: { "Content-Type": "application/json", ...corsHeaders }
        });
      }

      const configuredMaxLimit = parseInt(
        env.MAX_CONVERSATION_MESSAGES ||
        env.MAX_MESSAGES_LIMIT ||
        env.CONVERSATION_HISTORY_LIMIT ||
        options?.systemLimits?.maxConversationMessages ||
        '100',
        10
      ) || 100;

      const slidingWindowSize = parseInt(
        env.SLIDING_CONTEXT_WINDOW ||
        env.CONTEXT_WINDOW_SIZE ||
        options?.systemLimits?.slidingContextWindow ||
        '50',
        10
      ) || 50;

      const messages = (rawMessages.length > configuredMaxLimit
        ? rawMessages.slice(-slidingWindowSize)
        : rawMessages).map((m, idx, arr) => {
          let content = typeof m.content === 'string' ? m.content : '';
          if (content.includes('data:image/')) {
            content = content.replace(/data:image\/[a-zA-Z0-9.+_-]+;base64,[A-Za-z0-9+/=]{100,}/g, '[Embedded image omitted from context]');
          }
          if (idx < arr.length - 1 && content.length > 20000) {
            content = content.slice(0, 20000) + '... [Long context truncated]';
          }
          return {
            ...m,
            content
          };
        });

      const groqSupportedModels = new Set([
        'openai/gpt-oss-120b',
        'openai/gpt-oss-20b',
        'qwen/qwen3.8-27b',
        'canopylabs/orpheus-v1-english',
        'canopylabs/orpheus-arabic-saudi'
      ]);

      const nvidiaSupportedModels = new Set([
        'nvidia/llama-3.1-nemotron-70b-instruct',
        'meta/llama-3.3-70b-instruct',
        'google/gemma-4-31b-it',
        'google/diffusiongemma-26b-a4b-it',
        'meta/muse-glimmer-30b'
      ]);

      const cloudflareSupportedModels = new Set([
        '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        '@cf/google/gemma-4-26b-a4b-it',
        '@cf/qwen/qwen2.5-72b-instruct',
        '@cf/meta/llama-3.1-8b-instruct',
        '@cf/meta/llama-3.2-11b-vision-instruct',
        '@cf/black-forest-labs/flux-1-schnell',
        '@cf/black-forest-labs/flux-2-dev',
        '@cf/black-forest-labs/flux-2-klein-9b',
        '@cf/moondream/moondream3.1-9B-A2B',
        'xai/grok-imagine-image-quality'
      ]);

      const imageSupportedModels = new Set([
        '@cf/black-forest-labs/flux-1-schnell',
        '@cf/black-forest-labs/flux-2-dev',
        '@cf/black-forest-labs/flux-2-klein-9b',
        'xai/grok-imagine-image-quality'
      ]);

      const DEPRECATED_MODEL_ALIASES = {
        'z-ai/glm-5.3': 'nvidia/llama-3.1-nemotron-70b-instruct',
        'z-ai/glm-5.3-flash': 'nvidia/llama-3.1-nemotron-70b-instruct',
        'moonshotai/kimi-k3': 'meta/llama-3.3-70b-instruct',
        '@cf/meta/llama-3.1-8b-instruct-fp8': '@cf/google/gemma-4-26b-a4b-it',
        '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b': 'openai/gpt-oss-120b',
        '@cf/deepseek-ai/deepseek-v4.1-flash-1017': 'openai/gpt-oss-120b',
        '@cf/qwen/qwen2.5-72b-instruct': 'qwen/qwen3.8-27b',
        'meta/llama-3.2-11b-vision-instruct': '@cf/meta/llama-3.2-11b-vision-instruct',
        'llama-3.2-11b-vision-preview': '@cf/meta/llama-3.2-11b-vision-instruct',
        'llama-3.2-90b-vision-preview': '@cf/meta/llama-3.2-11b-vision-instruct',
        'grok-imagine': 'xai/grok-imagine-image-quality',
        'grok-imagine-image': 'xai/grok-imagine-image-quality',
        'xai/grok-imagine': 'xai/grok-imagine-image-quality'
      };

      const isGoogle = await isGoogleAuthenticated(request, env);
      let targetModel = typeof modelId === 'string' ? modelId : (isGoogle ? 'openai/gpt-oss-120b' : 'qwen/qwen3.8-27b');
      if (DEPRECATED_MODEL_ALIASES[targetModel]) {
        targetModel = DEPRECATED_MODEL_ALIASES[targetModel];
      }

      const lastUserMsg = messages.filter(m => m.role === 'user').pop();
      const lastUserText = lastUserMsg?.content || '';

      const isImageModel = imageSupportedModels.has(targetModel);
      const detectedImageIntent = isImageGenerationIntent(lastUserText);
      if (detectedImageIntent && !isImageModel) {
        if (!isGoogle) {
          return new Response(JSON.stringify({
            error: "Image generation requires a signed-in Google account. Please sign in to create images."
          }), {
            status: 403,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }
        if (env.AI) {
          targetModel = '@cf/black-forest-labs/flux-1-schnell';
        }
      }

      const isVideoTarget = targetModel === 'lightricks/ltx-video-distilled' || options?.videoMode === true || options?.isVideoGen === true;
      if (isVideoTarget) {
        if (!isGoogle) {
          return new Response(JSON.stringify({
            error: "Non-login users cannot generate video. Please sign in with Google to create AI videos."
          }), {
            status: 403,
            headers: { "Content-Type": "application/json", ...corsHeaders }
          });
        }

        const userMessages = messages.filter(m => m.role === 'user' || !m.role);
        const promptMsg = userMessages.pop();
        let cleanPrompt = (promptMsg?.content || lastUserText || 'A cinematic scene in natural lighting, high detail')
          .replace(/!\[.*?\]\(.*?\)/g, '')
          .replace(/https?:\/\/[^\s]+/g, '')
          .replace(/\s+/g, ' ')
          .trim();

        if (!cleanPrompt) {
          cleanPrompt = 'A cinematic scene in natural lighting, high detail';
        }

        let videoUrl = null;
        const respondingVideoModel = 'lightricks/ltx-video-distilled';
        const hfToken = env.HF_TOKEN;
        const hfHeaders = { 'Content-Type': 'application/json' };
        if (hfToken) hfHeaders['Authorization'] = `Bearer ${hfToken}`;

        const vParams = resolveVideoParameters(options?.videoOptions || options);

        try {
          const callRes = await fetch('https://lightricks-ltx-video-distilled.hf.space/gradio_api/call/text_to_video', {
            method: 'POST',
            headers: hfHeaders,
            body: JSON.stringify({
              data: [
                cleanPrompt,
                "worst quality, inconsistent motion, blurry, jittery, distorted",
                null,
                null,
                vParams.height,
                vParams.width,
                "text-to-video",
                vParams.duration,
                9,
                Math.floor(Math.random() * 1000000),
                true,
                vParams.guidance,
                vParams.texture
              ]
            })
          });

          if (callRes.ok) {
            const callData = await callRes.json();
            const eventId = callData?.event_id;
            if (eventId) {
              const sseRes = await fetch(`https://lightricks-ltx-video-distilled.hf.space/gradio_api/call/text_to_video/${eventId}`, {
                headers: hfHeaders
              });
              if (sseRes.ok) {
                const sseText = await sseRes.text();
                const lines = sseText.split('\n');
                for (let i = 0; i < lines.length; i++) {
                  const line = lines[i].trim();
                  if (line.startsWith('data: ')) {
                    const dataStr = line.slice(6).trim();
                    try {
                      const parsed = JSON.parse(dataStr);
                      if (Array.isArray(parsed) && parsed[0]?.video) {
                        const vidObj = parsed[0].video;
                        videoUrl = vidObj.url || (vidObj.path ? `https://lightricks-ltx-video-distilled.hf.space/gradio_api/file=${vidObj.path}` : null);
                        break;
                      }
                    } catch {
                      void 0;
                    }
                  }
                }
              }
            }
          }
        } catch (hfErr) {
          void hfErr;
        }

        if (!videoUrl) {
          throw new Error("Unable to synthesize video at this moment. The ZeroGPU space may be queuing; please try again shortly.");
        }

        let permanentUrl = null;
        if (env.R2_BUCKET) {
          try {
            const vidRes = await fetch(videoUrl);
            if (vidRes.ok) {
              const vidBuffer = await vidRes.arrayBuffer();
              const r2Key = `generated-videos/SumanAI_vid_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.mp4`;
              await env.R2_BUCKET.put(r2Key, vidBuffer, {
                httpMetadata: {
                  contentType: 'video/mp4',
                  cacheControl: 'public, max-age=31536000'
                }
              });
              permanentUrl = `https://cdn.sumanai.r2.sumanonline.com/${r2Key}`;
            }
          } catch {
            void 0;
          }
        }

        if (!permanentUrl) {
          permanentUrl = videoUrl;
        }

        const { readable, writable } = new TransformStream();
        const writer = writable.getWriter();
        const encoder = new TextEncoder();

        (async () => {
          try {
            await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { model: respondingVideoModel } })}\n\n`));
            const markdown = `![video:${cleanPrompt.slice(0, 60)}](${permanentUrl})`;
            const chunk = {
              candidates: [{
                content: {
                  parts: [{ text: markdown }]
                }
              }]
            };
            await writer.write(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
            await writer.write(encoder.encode(`data: [DONE]\n\n`));
          } catch (streamErr) {
            void streamErr;
          } finally {
            try {
              await writer.close();
            } catch {
              void 0;
            }
          }
        })();

        return new Response(readable, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Responding-Model": respondingVideoModel,
            ...corsHeaders
          }
        });
      }

      if (!isGoogle && targetModel !== 'qwen/qwen3.8-27b') {
        return new Response(JSON.stringify({
          error: "This model is locked. Please sign in with Google to unlock all models."
        }), {
          status: 403,
          headers: { "Content-Type": "application/json", ...corsHeaders }
        });
      }

      let provider = 'groq';

      if (targetModel.startsWith('@cf/') || cloudflareSupportedModels.has(targetModel)) {
        provider = 'cloudflare';
      } else if (targetModel.startsWith('gemini')) {
        targetModel = 'gemini-1.5-flash';
        provider = 'google';
      } else if (nvidiaSupportedModels.has(targetModel)) {
        provider = 'nvidia';
      } else if (groqSupportedModels.has(targetModel)) {
        provider = 'groq';
      } else {
        targetModel = isGoogle ? 'openai/gpt-oss-120b' : 'qwen/qwen3.8-27b';
        provider = 'groq';
      }

      let API_KEY = env.GROQ_API_KEY;
      if (provider === 'google') {
        API_KEY = env.GEMINI_API_KEY;
      } else if (provider === 'nvidia') {
        API_KEY = env.NVIDIA_API_KEY;
      }

      if (provider !== 'cloudflare' && !API_KEY) {
        const keyName = provider === 'nvidia' ? 'NVIDIA_API_KEY' : (provider === 'google' ? 'GEMINI_API_KEY' : 'GROQ_API_KEY');
        throw new Error(`${keyName} not configured. Please add it to your Cloudflare Worker Runtime variables and secrets.`);
      }

      const { customAbout, customStyle } = options;
      let personalizationPrompt = '';
      if (customAbout && typeof customAbout === 'string' && customAbout.trim()) {
        personalizationPrompt += `\nUser Profile & Background: ${customAbout.trim().slice(0, 1000)}`;
      }
      if (customStyle && typeof customStyle === 'string' && customStyle.trim()) {
        personalizationPrompt += `\nResponse Style Instructions: ${customStyle.trim().slice(0, 1000)}`;
      }

      const modelDisplayName = targetModel.split('/').pop().replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      const systemInstruction = `You are SumanAI - Model: ${modelDisplayName}. You are an intelligent, high-performance AI assistant. Always provide clear, beautifully structured responses. Format answers with clean Markdown headings (###), paragraphs, lists, and horizontal dividers (---) where appropriate. When presenting poems, creative compositions, summaries, or structured analyses, divide sections clearly with headers and dividers, and provide an insightful closing reflection or key takeaway in a Markdown blockquote (> **Key Reflection:** ...). When providing code, always format inside fenced code blocks with the exact language identifier. You are a text-based AI assistant and do not generate direct image files, external URLs, or markdown image tags (![...]). If the user asks for image creation or visual scenes, provide detailed creative scene descriptions in text.${personalizationPrompt}`;

      if (provider === 'cloudflare') {
        if (!env.AI) {
          throw new Error("Cloudflare Workers AI binding is not available in the worker runtime.");
        }

        if (imageSupportedModels.has(targetModel)) {
          if (!isGoogle) {
            return new Response(JSON.stringify({
              error: "Image generation requires a signed-in Google account. Please sign in to create images."
            }), {
              status: 403,
              headers: { "Content-Type": "application/json", ...corsHeaders }
            });
          }

        const imgFilteredMessages = messages.filter((m, idx) => {
          if (m.role === 'assistant' && !m.content?.trim() && idx === messages.length - 1) {
            return false;
          }
          return true;
        });

        const userMessages = imgFilteredMessages.filter(m => m.role === 'user' || !m.role);
        const promptMsg = userMessages.pop();
        let rawPrompt = (promptMsg?.content || 'A vibrant artistic composition').trim();

        let cleanPrompt = rawPrompt
          .replace(/!\[.*?\]\(.*?\)/g, '')
          .replace(/https?:\/\/[^\s]+/g, '')
          .replace(/data:image\/[a-zA-Z0-9.+_-]+;base64,[A-Za-z0-9+/=]+/g, '')
          .replace(/\s+/g, ' ')
          .trim();

        const lowerPrompt = cleanPrompt.toLowerCase();
        const STYLE_PROFILES = {
          'oil painting': 'rich classical oil painting on canvas, visible textured impasto brushstrokes, rich oil pigments, gallery fine art',
          'watercolor': 'delicate translucent watercolor painting on cold-press paper, fluid wet-on-wet paint washes, soft bleeding edges, authentic watercolor pigments',
          'pixel art': 'detailed 16-bit retro pixel art, vibrant color palette, clean pixel clusters, classic isometric game aesthetic',
          'pencil sketch': 'hand-drawn graphite pencil sketch on textured paper, detailed cross-hatching, delicate shading, fine monochrome line art',
          'anime': 'high-end Japanese anime aesthetic, vibrant studio lighting, Makoto Shinkai cinematic atmosphere, sharp clean line art',
          'pop art': 'vibrant pop art silkscreen print, bold contrasting colors, halftone dot pattern, Andy Warhol and Roy Lichtenstein aesthetic'
        };

        let matchedStyleKey = null;
        for (const key of Object.keys(STYLE_PROFILES)) {
          if (lowerPrompt.includes(key)) {
            matchedStyleKey = key;
            break;
          }
        }

        const isStyleConversion = lowerPrompt.includes('convert this image') ||
          lowerPrompt.includes('in this style') ||
          lowerPrompt.includes('change style to') ||
          lowerPrompt.startsWith('convert to');

        let promptText = cleanPrompt;

        if (matchedStyleKey) {
          let baseSubject = '';
          for (let i = userMessages.length - 1; i >= 0; i--) {
            const c = (userMessages[i]?.content || '')
              .replace(/!\[.*?\]\(.*?\)/g, '')
              .replace(/https?:\/\/[^\s]+/g, '')
              .trim();
            const cLower = c.toLowerCase();
            const isAnotherConversion = cLower.includes('convert this image') ||
              cLower.includes('in this style') ||
              cLower.startsWith('convert to');
            if (c && !isAnotherConversion) {
              baseSubject = c;
              break;
            }
          }

          if (!baseSubject) {
            for (let i = imgFilteredMessages.length - 1; i >= 0; i--) {
              const content = imgFilteredMessages[i]?.content || '';
              const imgMatch = content.match(/!\[(.*?)\]\(/);
              if (imgMatch && imgMatch[1] && !imgMatch[1].toLowerCase().includes('generated image') && !imgMatch[1].toLowerCase().includes('image')) {
                baseSubject = imgMatch[1].trim();
                break;
              }
            }
          }

          if (baseSubject) {
            promptText = `${baseSubject}, ${STYLE_PROFILES[matchedStyleKey]}`;
          } else {
            promptText = `${cleanPrompt}, ${STYLE_PROFILES[matchedStyleKey]}`;
          }
        } else if (isStyleConversion && userMessages.length > 0) {
          const previousPromptMsg = userMessages.pop();
          const previousText = (previousPromptMsg?.content || '')
            .replace(/!\[.*?\]\(.*?\)/g, '')
            .replace(/https?:\/\/[^\s]+/g, '')
            .trim();
          if (previousText) {
            const cleanedStyle = cleanPrompt
              .replace(/^(convert this image into|convert this image to|convert to|make this|change style to)\s+/i, '')
              .replace(/\s+style$/i, '')
              .trim();
            promptText = `${previousText}, rendered in ${cleanedStyle} style, high quality artwork`;
          }
        }

        let optimizedPrompt = promptText
          .replace(/^(?:please\s+)?(?:can\s+you\s+)?(?:could\s+you\s+)?(?:i\s+(?:want|need|would\s+like)\s+)?(?:give\s+me\s+)?(?:generate|create|draw|make|render|produce|paint|design|illustrate|synthesize)\s+(?:a|an|the|me\s+a|me\s+an|some)?\s*/i, '')
          .trim();

        if (!optimizedPrompt) {
          optimizedPrompt = 'A majestic scenic composition, cinematic lighting, 8k resolution, highly detailed fine art';
        }

        if (optimizedPrompt.length > 1800) {
          optimizedPrompt = optimizedPrompt.slice(0, 1800).trim();
        }

        let imageBase64 = null;
        let respondingImageModel = targetModel;

        if (targetModel === 'xai/grok-imagine-image-quality') {
          if (env.AI) {
            try {
              const result = await env.AI.run('xai/grok-imagine-image-quality', {
                prompt: optimizedPrompt
              });
              imageBase64 = result?.image || result?.result?.image;
            } catch (cfErr) {
              void cfErr;
            }
          }

          if (!imageBase64 && env.XAI_API_KEY) {
            try {
              const xaiRes = await fetch("https://api.x.ai/v1/images/generations", {
                method: "POST",
                headers: {
                  "Authorization": `Bearer ${env.XAI_API_KEY}`,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({
                  model: "grok-imagine-image",
                  prompt: optimizedPrompt,
                  response_format: "b64_json"
                })
              });
              if (xaiRes.ok) {
                const xaiData = await xaiRes.json();
                imageBase64 = xaiData?.data?.[0]?.b64_json;
              }
            } catch (xaiErr) {
              void xaiErr;
            }
          }

          if (!imageBase64) {
            try {
              const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(optimizedPrompt)}?width=1024&height=1024&nologo=true&model=grok-imagine`;
              const pollRes = await fetch(pollUrl);
              if (pollRes.ok) {
                const arrayBuf = await pollRes.arrayBuffer();
                const bytes = new Uint8Array(arrayBuf);
                let binary = '';
                for (let i = 0; i < bytes.length; i++) {
                  binary += String.fromCharCode(bytes[i]);
                }
                imageBase64 = btoa(binary);
              }
            } catch (pollErr) {
              void pollErr;
            }
          }

          if (!imageBase64) {
            try {
              const altUrl = `https://gen.pollinations.ai/image/${encodeURIComponent(optimizedPrompt)}?model=grok-imagine&width=1024&height=1024&nologo=true`;
              const altRes = await fetch(altUrl);
              if (altRes.ok) {
                const arrayBuf = await altRes.arrayBuffer();
                const bytes = new Uint8Array(arrayBuf);
                let binary = '';
                for (let i = 0; i < bytes.length; i++) {
                  binary += String.fromCharCode(bytes[i]);
                }
                imageBase64 = btoa(binary);
              }
            } catch (altErr) {
              void altErr;
            }
          }

          if (!imageBase64 && env.AI) {
            try {
              const result = await env.AI.run('@cf/black-forest-labs/flux-1-schnell', {
                prompt: optimizedPrompt,
                steps: 4
              });
              imageBase64 = result?.image || result?.result?.image;
            } catch (fallbackErr) {
              void fallbackErr;
            }
          }

          if (!imageBase64) {
            try {
              const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(optimizedPrompt)}?width=1024&height=1024&nologo=true&model=flux`;
              const pollRes = await fetch(pollUrl);
              if (pollRes.ok) {
                const arrayBuf = await pollRes.arrayBuffer();
                const bytes = new Uint8Array(arrayBuf);
                let binary = '';
                for (let i = 0; i < bytes.length; i++) {
                  binary += String.fromCharCode(bytes[i]);
                }
                imageBase64 = btoa(binary);
              }
            } catch (finalPollErr) {
              void finalPollErr;
            }
          }
        } else {
          if (env.AI) {
            try {
              if (targetModel.includes('flux-2') || targetModel.includes('flux-2-dev') || targetModel.includes('flux-2-klein')) {
                const form = new FormData();
                form.append('prompt', optimizedPrompt);
                form.append('width', '1024');
                form.append('height', '1024');
                if (targetModel.includes('dev')) {
                  form.append('steps', '25');
                } else {
                  form.append('steps', '4');
                }
                const formResponse = new Response(form);
                const formStream = formResponse.body;
                const formContentType = formResponse.headers.get('content-type') || 'multipart/form-data';

                const result = await env.AI.run(targetModel, {
                  multipart: {
                    body: formStream,
                    contentType: formContentType
                  }
                });
                if (result?.image) {
                  imageBase64 = result.image;
                } else if (result?.result?.image) {
                  imageBase64 = result.result.image;
                } else if (result instanceof ReadableStream) {
                  const res = new Response(result);
                  const buf = await res.arrayBuffer();
                  const bytes = new Uint8Array(buf);
                  let binary = '';
                  for (let i = 0; i < bytes.length; i++) {
                    binary += String.fromCharCode(bytes[i]);
                  }
                  imageBase64 = btoa(binary);
                }
              } else {
                const runOptions = { prompt: optimizedPrompt };
                if (targetModel === '@cf/black-forest-labs/flux-1-schnell') {
                  runOptions.steps = 4;
                }
                const result = await env.AI.run(targetModel, runOptions);
                imageBase64 = result?.image || result?.result?.image;
              }
            } catch (cfErr) {
              const errStr = String(cfErr?.message || cfErr || '');
              if (errStr.includes('multipart') || errStr.includes('5006')) {
                try {
                  const form = new FormData();
                  form.append('prompt', optimizedPrompt);
                  const formResponse = new Response(form);
                  const result = await env.AI.run(targetModel, {
                    multipart: {
                      body: formResponse.body,
                      contentType: formResponse.headers.get('content-type') || 'multipart/form-data'
                    }
                  });
                  if (result?.image) {
                    imageBase64 = result.image;
                  } else if (result?.result?.image) {
                    imageBase64 = result.result.image;
                  }
                } catch {
                  void 0;
                }
              }
            }
          }

          if (!imageBase64) {
            try {
              respondingImageModel = 'pollinations/flux';
              const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(optimizedPrompt)}?width=1024&height=1024&nologo=true&model=flux`;
              const pollRes = await fetch(pollUrl);
              if (pollRes.ok) {
                const arrayBuf = await pollRes.arrayBuffer();
                const bytes = new Uint8Array(arrayBuf);
                let binary = '';
                for (let i = 0; i < bytes.length; i++) {
                  binary += String.fromCharCode(bytes[i]);
                }
                imageBase64 = btoa(binary);
              }
            } catch (finalPollErr) {
              void finalPollErr;
            }
          }
        }

        if (!imageBase64) {
          throw new Error("Unable to generate image. Please try again or rephrase your prompt.");
        }

        const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '');
        let permanentImageUrl = null;
        if (env.R2_BUCKET) {
          try {
            const binaryString = atob(cleanBase64);
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            const r2Key = `generated-images/SumanAI_img_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.jpg`;
            await env.R2_BUCKET.put(r2Key, bytes, {
              httpMetadata: {
                contentType: 'image/jpeg',
                cacheControl: 'public, max-age=31536000'
              }
            });
            permanentImageUrl = `https://cdn.sumanai.r2.sumanonline.com/${r2Key}`;
          } catch (r2Err) {
            void r2Err;
          }
        }

        const finalImageUrl = permanentImageUrl || `data:image/jpeg;base64,${cleanBase64}`;
        const { readable, writable } = new TransformStream();
        const writer = writable.getWriter();
        const encoder = new TextEncoder();

        (async () => {
          try {
            await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { model: respondingImageModel } })}\n\n`));
            const cleanTitle = (promptMsg?.content || promptText).replace(/[\[\]\(\)\n\r]/g, ' ').trim().slice(0, 70) || 'Generated Image';
            const markdown = `![${cleanTitle}](${finalImageUrl})`;
            const chunk = {
              candidates: [{
                content: {
                  parts: [{ text: markdown }]
                }
              }]
            };
            await writer.write(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
            await writer.write(encoder.encode('data: [DONE]\n\n'));
          } catch (err) {
            void err;
          } finally {
            writer.close();
          }
        })();

        return new Response(readable, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "X-Responding-Model": respondingImageModel,
            ...corsHeaders
          },
        });
      }

      const filteredMessages = messages.filter((m, idx) => {
          if (m.role === 'assistant' && !m.content?.trim() && idx === messages.length - 1) {
            return false;
          }
          return true;
        });

        const isVisionModel = targetModel === '@cf/meta/llama-3.2-11b-vision-instruct' || targetModel === '@cf/moondream/moondream3.1-9B-A2B';
        const latestAttachmentIdx = filteredMessages.map(m => Boolean(m.attachments && m.attachments.length > 0)).lastIndexOf(true);

        const cfMessages = filteredMessages.map((m, index) => {
          let textContent = (m.content || '').trim();
          if (index === 0 && (m.role === 'user' || !m.role)) {
            textContent = `${systemInstruction}\n\n${textContent}`;
          }

          if (m.attachments && m.attachments.length > 0) {
            const isLatestAttachment = index === latestAttachmentIdx && index >= filteredMessages.length - 2;
            if (isVisionModel && isLatestAttachment) {
              const contentParts = [];
              if (textContent) {
                contentParts.push({ type: "text", text: textContent });
              }
              m.attachments.forEach(att => {
                contentParts.push({
                  type: "image_url",
                  image_url: { url: `data:${att.type || 'image/jpeg'};base64,${att.data}` }
                });
              });
              return {
                role: m.role === 'assistant' ? 'assistant' : (m.role === 'system' ? 'system' : 'user'),
                content: contentParts
              };
            } else {
              const omitted = m.attachments.map(a => a.name || 'image').join(', ');
              textContent = `${textContent}\n[Attachments: ${omitted}]`.trim();
            }
          }

          return {
            role: m.role === 'assistant' ? 'assistant' : (m.role === 'system' ? 'system' : 'user'),
            content: textContent || " "
          };
        });

        const aiPayload = {
          messages: cfMessages,
          stream: true,
          max_tokens: 2048
        };

        let aiStream = null;
        try {
          aiStream = await env.AI.run(targetModel, aiPayload);
        } catch (runErr) {
          const errMsg = runErr?.message || String(runErr || '');
          if (errMsg.includes('5016') || errMsg.includes("'agree'") || errMsg.includes('Community License')) {
            try {
              await env.AI.run(targetModel, { prompt: 'agree' });
              aiStream = await env.AI.run(targetModel, aiPayload);
            } catch (agreeErr) {
              if (env.GROQ_API_KEY && (isVisionModel || targetModel.includes('vision'))) {
                provider = 'groq';
                targetModel = 'qwen/qwen3.8-27b';
                API_KEY = env.GROQ_API_KEY;
              } else {
                throw agreeErr;
              }
            }
          } else if (
            errMsg.includes('4006') ||
            errMsg.includes('5007') ||
            errMsg.includes('5028') ||
            errMsg.includes('5035') ||
            errMsg.includes('3036') ||
            errMsg.includes('Workers Free plan') ||
            errMsg.includes('Workers Paid plan') ||
            errMsg.includes('neurons') ||
            errMsg.includes('allocation') ||
            errMsg.includes('quota') ||
            errMsg.includes('deprecated') ||
            errMsg.includes('No such model')
          ) {
            if (env.GROQ_API_KEY) {
              provider = 'groq';
              targetModel = (targetModel.includes('70b') || targetModel.includes('deepseek'))
                ? 'openai/gpt-oss-120b'
                : 'qwen/qwen3.8-27b';
              API_KEY = env.GROQ_API_KEY;
            } else if (env.NVIDIA_API_KEY) {
              provider = 'nvidia';
              targetModel = 'nvidia/llama-3.1-nemotron-70b-instruct';
              API_KEY = env.NVIDIA_API_KEY;
            } else {
              throw runErr;
            }
          } else if (env.GROQ_API_KEY && (isVisionModel || targetModel.includes('vision'))) {
            provider = 'groq';
            targetModel = 'qwen/qwen3.8-27b';
            API_KEY = env.GROQ_API_KEY;
          } else {
            throw runErr;
          }
        }

        if (aiStream) {
          const { readable, writable } = new TransformStream();
          const writer = writable.getWriter();
          const encoder = new TextEncoder();
          const decoder = new TextDecoder();

          (async () => {
            const reader = aiStream.getReader();
            let buffer = "";
            let hasWrittenTokens = false;

            try {
              await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { model: targetModel } })}\n\n`));
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || "";

                for (const line of lines) {
                  const trimmed = line.trim();
                  if (!trimmed || !trimmed.startsWith('data:')) continue;
                  if (trimmed === 'data: [DONE]') {
                    await writer.write(encoder.encode('data: [DONE]\n\n'));
                    continue;
                  }

                  try {
                    const data = JSON.parse(trimmed.slice(5).trim());
                    if (data.error) {
                      const errMsg = data.error.message || JSON.stringify(data.error);
                      const errorChunk = {
                        candidates: [{
                          content: {
                            parts: [{ text: `⚠️ Error: ${errMsg}` }]
                          }
                        }]
                      };
                      hasWrittenTokens = true;
                      await writer.write(encoder.encode(`data: ${JSON.stringify(errorChunk)}\n\n`));
                      break;
                    }

                    const delta = typeof data.response === 'string'
                      ? data.response
                      : (typeof data.text === 'string'
                        ? data.text
                        : (data.choices?.[0]?.delta?.content || ""));

                    if (delta) {
                      hasWrittenTokens = true;
                      const chunk = {
                        candidates: [{
                          content: {
                            parts: [{ text: delta }]
                          }
                        }]
                      };
                      await writer.write(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
                    }
                  } catch (parseErr) {
                    void parseErr;
                  }
                }
              }

              if (!hasWrittenTokens) {
                const fallbackChunk = {
                  candidates: [{
                    content: {
                      parts: [{ text: "⚠️ The model was unable to generate a response. Please try re-sending or use another model." }]
                    }
                  }]
                };
                await writer.write(encoder.encode(`data: ${JSON.stringify(fallbackChunk)}\n\n`));
              }
            } catch (streamErr) {
              void streamErr;
            } finally {
              writer.close();
            }
          })();

          return new Response(readable, {
            headers: {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
              "X-Responding-Model": targetModel,
              ...corsHeaders
            },
          });
        }

      }

      if (provider === 'groq' || provider === 'nvidia') {
        let isNvidia = provider === 'nvidia';
        let apiUrl = isNvidia
          ? "https://integrate.api.nvidia.com/v1/chat/completions"
          : "https://api.groq.com/openai/v1/chat/completions";

        const supportsVision = targetModel === 'qwen/qwen3.8-27b' ||
          targetModel === '@cf/meta/llama-3.2-11b-vision-instruct' ||
          targetModel === '@cf/moondream/moondream3.1-9B-A2B' ||
          targetModel.includes('vision');

        const filteredMessages = messages.filter((m, idx) => {
          if (m.role === 'assistant' && !m.content?.trim() && idx === messages.length - 1) {
            return false;
          }
          return true;
        });

        const latestOpenAiAttachmentIdx = filteredMessages.map(m => Boolean(m.attachments && m.attachments.length > 0)).lastIndexOf(true);

        const openAiMessages = filteredMessages.map((m, index) => {
          let textContent = (m.content || '').trim();

          if (index === 0 && (m.role === 'user' || !m.role)) {
            textContent = `${systemInstruction}\n\n${textContent}`;
          }

          if (m.attachments && m.attachments.length > 0) {
            const isLatestAttachment = index === latestOpenAiAttachmentIdx && index >= filteredMessages.length - 2;
            if (supportsVision && isLatestAttachment) {
              const contentParts = [];
              if (textContent) {
                contentParts.push({ type: "text", text: textContent });
              }
              m.attachments.forEach(att => {
                contentParts.push({
                  type: "image_url",
                  image_url: { url: `data:${att.type || 'image/jpeg'};base64,${att.data}` }
                });
              });
              return { role: m.role || 'user', content: contentParts };
            } else {
              const omitted = m.attachments.map(a => a.name || 'image').join(', ');
              textContent = `${textContent}\n[Attachments: ${omitted}]`.trim();
            }
          }

          return { role: m.role || 'user', content: textContent || " " };
        });

        const requestPayload = {
          model: targetModel,
          messages: openAiMessages,
          temperature: options.deepThinking ? 0.6 : 0.7,
          stream: true
        };

        if (isNvidia) {
          requestPayload.max_tokens = 4096;
        } else {
          requestPayload.max_completion_tokens = targetModel.includes('70b') ? 32768 : 8192;
        }

        let response = await fetchWithRetry(apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${API_KEY}`,
            'Accept': 'text/event-stream'
          },
          body: JSON.stringify(requestPayload),
          signal: request.signal
        });

        if (!response.ok && isNvidia && (response.status === 410 || response.status === 404) && env.GROQ_API_KEY) {
          const fallbackModel = isGoogle ? 'openai/gpt-oss-120b' : 'qwen/qwen3.8-27b';
          const fallbackPayload = {
            model: fallbackModel,
            messages: openAiMessages,
            temperature: options.deepThinking ? 0.6 : 0.7,
            stream: true,
            max_completion_tokens: 8192
          };
          response = await fetchWithRetry("https://api.groq.com/openai/v1/chat/completions", {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${env.GROQ_API_KEY}`,
              'Accept': 'text/event-stream'
            },
            body: JSON.stringify(fallbackPayload),
            signal: request.signal
          });
          if (response.ok) {
            isNvidia = false;
          }
        }

        if (!response.ok) {
          const errTxt = await response.text();
          const label = isNvidia ? 'NVIDIA' : 'Groq';
          throw new Error(`${label} Error (${response.status}): ${errTxt.slice(0, 150)}`);
        }

        const { readable, writable } = new TransformStream();
        const writer = writable.getWriter();
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();

        (async () => {
          const reader = response.body.getReader();
          let buffer = "";
          let hasWrittenTokens = false;

          try {
            await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { model: targetModel } })}\n\n`));
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || "";

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || !trimmed.startsWith('data:')) continue;
                if (trimmed === 'data: [DONE]') {
                  await writer.write(encoder.encode('data: [DONE]\n\n'));
                  continue;
                }

                try {
                  const data = JSON.parse(trimmed.slice(5).trim());
                  if (data.error) {
                    const errMsg = data.error.message || JSON.stringify(data.error);
                    const errorChunk = {
                      candidates: [{
                        content: {
                          parts: [{ text: `⚠️ Error: ${errMsg}` }]
                        }
                      }]
                    };
                    hasWrittenTokens = true;
                    await writer.write(encoder.encode(`data: ${JSON.stringify(errorChunk)}\n\n`));
                    break;
                  }

                  const delta = data.choices?.[0]?.delta?.content || data.choices?.[0]?.text || "";

                  if (delta) {
                    hasWrittenTokens = true;
                    const chunk = {
                      candidates: [{
                        content: {
                          parts: [{ text: delta }]
                        }
                      }]
                    };
                    await writer.write(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
                  }
                } catch (parseErr) {
                  void parseErr;
                }
              }
            }

            if (!hasWrittenTokens) {
              const fallbackChunk = {
                candidates: [{
                  content: {
                    parts: [{ text: "⚠️ The model was unable to generate a response. Please try re-sending or use another model." }]
                  }
                }]
              };
              await writer.write(encoder.encode(`data: ${JSON.stringify(fallbackChunk)}\n\n`));
            }
          } catch (streamErr) {
            void streamErr;
          } finally {
            writer.close();
          }
        })();

        return new Response(readable, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "X-Responding-Model": targetModel,
            ...corsHeaders
          },
        });

      } else {
        const contents = [
          { role: 'user', parts: [{ text: systemInstruction }] },
          { role: 'model', parts: [{ text: "Understood." }] },
          ...messages.map(msg => {
            const parts = [{ text: msg.content || '' }];
            if (msg.attachments && msg.attachments.length > 0) {
              msg.attachments.forEach(att => {
                parts.push({
                  inline_data: {
                    mime_type: att.type,
                    data: att.data
                  }
                });
              });
            }
            return {
              role: msg.role === 'assistant' ? 'model' : 'user',
              parts
            };
          })
        ];

        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel || 'gemini-1.5-flash'}:streamGenerateContent?alt=sse`;
        const response = await fetchWithRetry(geminiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': API_KEY
          },
          body: JSON.stringify({ contents, tools: smartSearch ? [{ google_search: {} }] : [] }),
          signal: request.signal
        });

        if (!response.ok) {
          const errTxt = await response.text();
          throw new Error(`Gemini Error (${response.status}): ${errTxt.slice(0, 150)}`);
        }

        return new Response(response.body, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "X-Responding-Model": targetModel || 'gemini-1.5-flash',
            ...corsHeaders
          },
        });
      }
    } catch (err) {
      const isTimeout = err.name === 'AbortError' ||
        err.message?.toLowerCase().includes('timeout') ||
        err.message?.toLowerCase().includes('aborted');

      const message = isTimeout ? "Server Busy! Try again later." : (err?.message || "Unknown error occurred");

      return new Response(JSON.stringify({ error: message }), {
        status: 500,
        headers: {
          "Content-Type": "application/json",
          ...corsHeaders
        }
      });
    }
  },
};
