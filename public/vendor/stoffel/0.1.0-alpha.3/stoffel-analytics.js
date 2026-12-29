// src/custody.ts
var CUSTODY_ENVELOPE_VERSION = 1;
var CUSTODY_AAD = `participant:custody:v${String(CUSTODY_ENVELOPE_VERSION)}`;

// src/coordinator.ts
var cp08RefusalMessages = {
  Nonparty: "is not a registered participant",
  UnknownExecution: "is not an open admission state",
  ClosedPhase: "frozen: late admission is refused",
  RoundMismatch: "does not match the execution's current round",
  DuplicateIdentity: "registration is only for new identities",
  DuplicateSession: "session token is already bound to an admission",
  ConflictingSession: "is bound to another party",
  InvalidSession: "was never issued",
  UnknownSession: "unknown session",
  ConflictingSlot: "is already bound to party",
  BatchNotAtomic: "batch refused atomically",
  RecipientMismatch: "is not the execution's bound recipient",
  SoftwareAssertionMisuse: "does not open an admission",
  Replay: "was already accepted with different material",
  Capacity: "capacity is exhausted; request stays held"
};
var CP08_REFUSAL_CODES = Object.keys(cp08RefusalMessages);

// src/client.ts
var CLIENT_REFUSALS = {
  SSR_CONSTRUCTION: "participant.client.refusal.ssr_construction",
  HARDWARE_OR_HUMAN_CLAIM: "participant.client.refusal.hardware_or_human_claim"
};
function createParticipantClient(_options = {}) {
  const c = globalThis.crypto;
  if (c === void 0 || c.subtle === void 0) {
    return {
      ok: false,
      code: CLIENT_REFUSALS.SSR_CONSTRUCTION,
      reason: "server-side rendering cannot construct a participant client; browser-only Web Crypto is required"
    };
  }
  let identity;
  return {
    ok: true,
    value: {
      get identity() {
        return identity;
      },
      async ensureIdentity() {
        _options.cryptoHook?.();
        const subtle = globalThis.crypto.subtle;
        const pair = await subtle.generateKey(
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          // non-extractable: the raw key material never leaves WebCrypto
          ["sign", "verify"]
        );
        const spki = await subtle.exportKey("spki", pair.publicKey);
        const digest = await subtle.digest("SHA-256", spki);
        identity = {
          keyId: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
        };
        return { ok: true, value: identity };
      }
    }
  };
}

// ../crypto/src/index.ts
var CRYPTO_REFUSALS = {
  WASM_UNAVAILABLE: "participant.crypto.refusal.wasm_unavailable"
};
async function initParticipantCrypto(wrapperUrl) {
  let mod;
  try {
    mod = await import(
      /* @vite-ignore */
      wrapperUrl
    );
  } catch (e) {
    return {
      ok: false,
      code: CRYPTO_REFUSALS.WASM_UNAVAILABLE,
      reason: `wasm wrapper import failed: ${e.message}`
    };
  }
  const init = mod.default;
  if (typeof init !== "function" || mod.AnalyticsParticipantCrypto === void 0) {
    return {
      ok: false,
      code: CRYPTO_REFUSALS.WASM_UNAVAILABLE,
      reason: "wasm wrapper module is missing the expected exports (not an analytics-client-crypto pkg)"
    };
  }
  try {
    await init();
  } catch (e) {
    return {
      ok: false,
      code: CRYPTO_REFUSALS.WASM_UNAVAILABLE,
      reason: `wasm instantiation failed: ${e.message}`
    };
  }
  return { ok: true, wasm: mod };
}

// src/sdk.ts
var MAX_BATCH_EVENTS = 256;
var SDK_REFUSALS = {
  SSR_CONSTRUCTION: "participant.sdk.refusal.ssr_construction",
  KEY_GRAMMAR: "participant.sdk.refusal.key_grammar",
  LABEL_GRAMMAR: "participant.sdk.refusal.label_grammar",
  BATCH_OVERFLOW: "participant.sdk.refusal.batch_overflow",
  ORIGIN_NOT_REGISTERED: "participant.sdk.refusal.origin_not_registered",
  KEY_INVALID: "participant.sdk.refusal.key_invalid",
  KEY_REQUIRED: "participant.sdk.refusal.key_required",
  ADMISSION_UNAVAILABLE: "participant.sdk.refusal.admission_unavailable",
  CRYPTO_UNAVAILABLE: "participant.sdk.refusal.crypto_unavailable"
};
function dimensionBucketsFromUa(ua) {
  let browser = "unknown";
  if (/Edg(?:A|iOS)?\//.test(ua)) browser = "edge";
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = "firefox";
  else if (/Silk\//.test(ua)) browser = "unknown";
  else if (/Chrome\/|CriOS\/|Chromium\//.test(ua)) browser = "chrome";
  else if (/Version\/.*Safari\//.test(ua)) browser = "safari";
  let os = "unknown";
  if (/Windows/.test(ua)) os = "windows";
  else if (/Android/.test(ua)) os = "android";
  else if (/iPhone|iPad|iPod/.test(ua)) os = "ios";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macos";
  else if (/Linux/.test(ua)) os = "linux";
  let device = "unknown";
  if (/Smart[- ]?TV|HbbTV|AppleTV|GoogleTV|Android TV|AFTS|BRAVIA/i.test(ua)) device = "tv";
  else if (/iPad|Tablet/i.test(ua) || /Android/.test(ua) && !/Mobile/.test(ua)) device = "tablet";
  else if (/Mobi|iPhone|iPod|Android/.test(ua)) device = "mobile";
  else if (/Windows|Macintosh|Mac OS X|X11|CrOS|Linux x86_64/.test(ua)) device = "desktop";
  return { device, browser, os };
}
function referrerHostnameOf() {
  if (typeof document === "undefined" || typeof document.referrer !== "string") return void 0;
  if (document.referrer === "") return void 0;
  try {
    const hostname = new URL(document.referrer).hostname;
    return hostname === "" ? void 0 : hostname;
  } catch {
    return void 0;
  }
}
function mintClientKey() {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === "function") {
    const bytes = new Uint8Array(8);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  let hex = "";
  for (let i = 0; i < 16; i += 1) hex += Math.floor(Math.random() * 16).toString(16);
  return hex;
}
var KEY_RE = /^spk_[0-9a-f]{32}$/;
var PUBLISHABLE_KEY_RE = KEY_RE;
function refusal(code, reason) {
  return { ok: false, code, reason };
}
function validateLabel(label) {
  if (label.length === 0 || label.length > 128) {
    return refusal(SDK_REFUSALS.LABEL_GRAMMAR, "event label must be 1..128 chars");
  }
  return void 0;
}
function labelBindingHexFromWasm(wasm, label) {
  const bytes = wasm.labelBinding(label);
  return Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}
function mapAdmissionRefusal(status, serverCode) {
  switch (serverCode) {
    case "sdk_origin_not_registered":
      return refusal(
        SDK_REFUSALS.ORIGIN_NOT_REGISTERED,
        "this page's origin is not on the workspace's registered origin allowlist"
      );
    case "sdk_key_invalid":
      return refusal(SDK_REFUSALS.KEY_INVALID, "the publishable key is not bound to this workspace");
    case "sdk_key_required":
      return refusal(SDK_REFUSALS.KEY_REQUIRED, "the admission path requires a publishable key");
    default:
      return refusal(
        SDK_REFUSALS.ADMISSION_UNAVAILABLE,
        `admission refused (${status} ${serverCode || "unknown"})`
      );
  }
}
function initAnalytics(init) {
  if (!KEY_RE.test(init.publishableKey)) {
    return refusal(
      SDK_REFUSALS.KEY_GRAMMAR,
      "publishable key grammar is spk_ followed by 32 lowercase hex chars (copy it from the console integration doc)"
    );
  }
  const clientResult = createParticipantClient();
  if (!clientResult.ok) {
    return refusal(SDK_REFUSALS.SSR_CONSTRUCTION, clientResult.reason);
  }
  const client = clientResult.value;
  const events = [];
  const clientKey = mintClientKey();
  let clientSeq = 0;
  const endpoint = init.endpoint.replace(/\/+$/, "");
  const wrapperUrl = init.cryptoWrapperUrl ?? new URL("./analytics_client_crypto.js", import.meta.url).href;
  let wasm;
  let wasmInit;
  const ensureCrypto = () => {
    wasmInit ??= initParticipantCrypto(wrapperUrl).then(
      (r) => r.ok ? { ok: true, wasm: wasm = r.wasm } : refusal(SDK_REFUSALS.CRYPTO_UNAVAILABLE, r.reason)
    );
    return wasmInit;
  };
  return {
    ok: true,
    value: {
      workspaceId: init.workspaceId,
      clientKey,
      get identity() {
        return client.identity;
      },
      get pendingEvents() {
        return events;
      },
      get cryptoBackend() {
        return wasm === void 0 ? void 0 : "wasm:analytics-client-crypto";
      },
      async track(label, count = 1, value) {
        const invalidLabel = validateLabel(label);
        if (invalidLabel !== void 0) return invalidLabel;
        if (!Number.isSafeInteger(count) || count <= 0) {
          return refusal(SDK_REFUSALS.LABEL_GRAMMAR, "count must be a positive safe integer");
        }
        if (value !== void 0 && (!Number.isSafeInteger(value) || value < 0)) {
          return refusal(SDK_REFUSALS.LABEL_GRAMMAR, "value must be a non-negative safe integer when present");
        }
        if (events.length >= MAX_BATCH_EVENTS) {
          return refusal(
            SDK_REFUSALS.BATCH_OVERFLOW,
            `batch cap ${MAX_BATCH_EVENTS} reached; flush before tracking more`
          );
        }
        const crypto = await ensureCrypto();
        if (!crypto.ok) return crypto;
        const ua = typeof navigator !== "undefined" && typeof navigator.userAgent === "string" ? navigator.userAgent : "";
        const buckets = dimensionBucketsFromUa(ua);
        const referrer = referrerHostnameOf();
        events.push({
          label,
          labelBinding: labelBindingHexFromWasm(crypto.wasm, label),
          count,
          ...value !== void 0 ? { value } : {},
          device: buckets.device,
          browser: buckets.browser,
          os: buckets.os,
          ...referrer !== void 0 ? { referrer } : {},
          // C5: both fields of the client pair are attached HERE, at the
          // single event-construction site — there is no code path that
          // emits one without the other (both-or-neither is structural,
          // never a runtime check). Every tracked event carries the pair.
          clientKey,
          clientSeq: clientSeq += 1,
          at: Date.now()
        });
        return { ok: true };
      },
      async flush() {
        let res;
        const admitUrl = init.workspaceId === void 0 ? `${endpoint}/v1/submissions/admit` : `${endpoint}/v1/submissions/${encodeURIComponent(init.workspaceId)}/admit`;
        const sentPrefix = events.length;
        try {
          res = await fetch(admitUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-stoffel-publishable-key": init.publishableKey
            },
            body: JSON.stringify({ events })
          });
        } catch (e) {
          return refusal(SDK_REFUSALS.ADMISSION_UNAVAILABLE, `admission unreachable: ${e.message}`);
        }
        if (!res.ok) {
          let code = "";
          try {
            code = (await res.json()).error ?? "";
          } catch {
          }
          return mapAdmissionRefusal(res.status, code);
        }
        events.splice(0, sentPrefix);
        return { ok: true, admitted: sentPrefix };
      },
      ensureIdentity: () => client.ensureIdentity()
    }
  };
}

// src/snippet.ts
var SNIPPET_MODULE = "participant.snippet";
var SNIPPET_REFUSALS = {
  SSR: "sdk_ssr",
  KEY_REQUIRED: "sdk_key_required",
  KEY_INVALID: "sdk_key_invalid",
  KEY_CONFLICT: "sdk_key_conflict",
  ENDPOINT_INVALID: "sdk_endpoint_invalid",
  INIT_FAILED: "sdk_init_failed",
  TRACK_FAILED: "sdk_track_failed",
  FLUSH_FAILED: "sdk_flush_failed"
};
var FILE_DOWNLOAD_EXTENSIONS = [
  "pdf",
  "zip",
  "dmg",
  "exe",
  "csv",
  "xlsx",
  "doc",
  "docx",
  "pptx",
  "mp4",
  "mp3"
];
var instances = /* @__PURE__ */ new Map();
function resetSnippetStateForTests() {
  instances.clear();
}
function refuse(env, code, reason) {
  env.console?.warn(code, reason);
  return { ok: false, code, reason };
}
function absoluteHref(anchor, pageHref) {
  const prop = anchor.href;
  const raw = typeof prop === "string" && prop !== "" ? prop : anchor.getAttribute("href");
  if (raw === null || raw === "") return void 0;
  try {
    return new URL(raw, pageHref).href;
  } catch {
    return void 0;
  }
}
function isSnippetElement(value) {
  return typeof value === "object" && value !== null && typeof value.closest === "function" && typeof value.getAttribute === "function";
}
function eventTarget(event) {
  if (typeof event.composedPath === "function") {
    for (const entry of event.composedPath()) {
      if (isSnippetElement(entry)) return entry;
    }
  }
  return event.target;
}
function bootSnippet(env) {
  const doc = env.document;
  const win = env.window;
  if (doc === void 0 || win === void 0) {
    return {
      ok: false,
      code: SNIPPET_REFUSALS.SSR,
      reason: "the analytics snippet requires a browser document/window; SSR evaluation is a no-op"
    };
  }
  const scriptEl = doc.currentScript ?? doc.querySelector("script[data-stoffel-key]");
  const key = scriptEl?.getAttribute("data-stoffel-key");
  if (scriptEl === null || key === null || key === void 0 || key === "") {
    return refuse(
      env,
      SNIPPET_REFUSALS.KEY_REQUIRED,
      "data-stoffel-key is required on the analytics script tag (copy the tag from the console integration doc)"
    );
  }
  if (!PUBLISHABLE_KEY_RE.test(key)) {
    return refuse(
      env,
      SNIPPET_REFUSALS.KEY_INVALID,
      "data-stoffel-key grammar is spk_ followed by 32 lowercase hex chars (copy it from the console integration doc)"
    );
  }
  const autocapture = scriptEl.getAttribute("data-stoffel-autocapture") !== "off";
  const autoFlush = scriptEl.getAttribute("data-stoffel-auto-flush") !== "off";
  const delegate = scriptEl.getAttribute("data-stoffel-delegate") !== "off";
  let endpoint;
  const endpointOverride = scriptEl.getAttribute("data-stoffel-endpoint");
  if (endpointOverride !== null && endpointOverride !== "") {
    try {
      const u = new URL(endpointOverride);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("not http(s)");
      endpoint = endpointOverride;
    } catch {
      return refuse(
        env,
        SNIPPET_REFUSALS.ENDPOINT_INVALID,
        "data-stoffel-endpoint must be an absolute http(s) URL when present"
      );
    }
  } else {
    try {
      endpoint = new URL("/", scriptEl.src).origin;
    } catch {
      return refuse(
        env,
        SNIPPET_REFUSALS.ENDPOINT_INVALID,
        "the script element carries no resolvable src origin and no data-stoffel-endpoint override"
      );
    }
  }
  const bindStoffel = (sdk2) => {
    win.stoffel = {
      track: (label, count) => sdk2.track(label, count),
      flush: () => sdk2.flush()
    };
  };
  const existing = instances.get(key);
  if (existing !== void 0) {
    bindStoffel(existing);
    return { ok: true, sdk: existing, reused: true };
  }
  if (instances.size > 0) {
    return refuse(
      env,
      SNIPPET_REFUSALS.KEY_CONFLICT,
      "a different publishable key is already initialized on this page; refusing to re-init"
    );
  }
  const initImpl = env.initAnalytics ?? initAnalytics;
  let sdk;
  try {
    const res = initImpl({ publishableKey: key, endpoint });
    if (!res.ok) return refuse(env, res.code, res.reason);
    sdk = res.value;
  } catch (e) {
    return refuse(
      env,
      SNIPPET_REFUSALS.INIT_FAILED,
      `analytics init threw and was contained: ${e instanceof Error ? e.message : String(e)}`
    );
  }
  instances.set(key, sdk);
  bindStoffel(sdk);
  const pageHref = win.location.href;
  const pageHost = win.location.host;
  const fireTrack = (label) => {
    void sdk.track(label).then(
      (r) => {
        if (!r.ok) env.console?.warn(r.code, r.reason);
      },
      (e) => env.console?.warn(
        SNIPPET_REFUSALS.TRACK_FAILED,
        `track(${JSON.stringify(label)}) rejected and was contained: ${e instanceof Error ? e.message : String(e)}`
      )
    );
  };
  if (autocapture) {
    fireTrack("Page View");
    if (doc.referrer !== "") {
      try {
        if (new URL(doc.referrer).host !== pageHost) fireTrack("Referred Visit");
      } catch {
      }
    }
    try {
      for (const param of new URL(pageHref).searchParams.keys()) {
        if (param.startsWith("utm_")) {
          fireTrack("Campaign Visit");
          break;
        }
      }
    } catch {
    }
  }
  if (delegate) {
    doc.addEventListener("click", (event) => {
      const target = eventTarget(event);
      if (target === null) return;
      if (autocapture) {
        const anchor = target.closest("a[href]");
        if (anchor !== null) {
          const href = absoluteHref(anchor, pageHref);
          if (href !== void 0) {
            let u;
            try {
              u = new URL(href);
            } catch {
              u = void 0;
            }
            if (u !== void 0) {
              if (u.protocol === "mailto:") {
                fireTrack("Email Link Click");
              } else if (u.protocol === "tel:") {
                fireTrack("Phone Link Click");
              } else {
                const path = u.pathname.toLowerCase();
                if (anchor.hasAttribute("download") || FILE_DOWNLOAD_EXTENSIONS.some((ext) => path.endsWith(`.${ext}`))) {
                  fireTrack("File Download");
                }
                if ((u.protocol === "http:" || u.protocol === "https:") && u.host !== "" && u.host !== pageHost) {
                  fireTrack("Outbound Link Click");
                }
              }
            }
          }
        }
      }
      const declarative = target.closest("[data-stoffel-event]");
      if (declarative !== null) {
        const label = declarative.getAttribute("data-stoffel-event");
        if (label !== null) fireTrack(label);
      }
    });
  }
  if (autocapture) {
    doc.addEventListener("submit", (event) => {
      const target = event.target;
      if (target === null) return;
      if (target.closest("form") !== null) fireTrack("Form Submit");
    });
  }
  if (autoFlush) {
    let flushInFlight = false;
    const guardedFlush = () => {
      if (flushInFlight) return;
      flushInFlight = true;
      void sdk.flush().then(
        (r) => {
          flushInFlight = false;
          if (!r.ok) env.console?.warn(r.code, r.reason);
        },
        (e) => {
          flushInFlight = false;
          env.console?.warn(
            SNIPPET_REFUSALS.FLUSH_FAILED,
            `auto-flush rejected and was contained: ${e instanceof Error ? e.message : String(e)}`
          );
        }
      );
    };
    win.addEventListener("pagehide", guardedFlush);
    doc.addEventListener("visibilitychange", () => {
      if (doc.visibilityState === "hidden") guardedFlush();
    });
  }
  return { ok: true, sdk, reused: false };
}
var globalDocument = typeof document !== "undefined" ? document : void 0;
var globalWindow = typeof window !== "undefined" ? window : void 0;
if (globalDocument !== void 0 && globalWindow !== void 0) {
  try {
    bootSnippet({
      document: globalDocument,
      window: globalWindow,
      console
    });
  } catch (e) {
    try {
      console.warn(
        SNIPPET_REFUSALS.INIT_FAILED,
        `snippet evaluation failed open: ${e instanceof Error ? e.message : String(e)}`
      );
    } catch {
    }
  }
}
export {
  FILE_DOWNLOAD_EXTENSIONS,
  SNIPPET_MODULE,
  SNIPPET_REFUSALS,
  bootSnippet,
  resetSnippetStateForTests
};
