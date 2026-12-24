// src/main.ts
import * as THREE3 from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

// ../opt/pillowfort/web-kit/platform.ts
var HOST_STORAGE_TIMEOUT_MS = 2e3;
var timedOutStorages = /* @__PURE__ */ new WeakSet();
function getPillowfort() {
  return globalThis.pillowfort;
}
function callHostStorage(storage, fn) {
  if (timedOutStorages.has(storage)) {
    return Promise.reject(new Error("Host storage timed out"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      timedOutStorages.add(storage);
      console.warn(
        "[web-kit] host storage timed out; falling back to localStorage for this session."
      );
      reject(new Error("Host storage timed out"));
    }, HOST_STORAGE_TIMEOUT_MS);
    Promise.resolve().then(fn).then(
      (value) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(value);
        }
      },
      (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}
function readLocalStorage(key, defaultValue) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw === null || raw === void 0) return defaultValue;
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}
function writeLocalStorage(key, value) {
  try {
    if (value === void 0) {
      globalThis.localStorage?.removeItem(key);
      return;
    }
    const serialized = JSON.stringify(value);
    if (serialized !== void 0) {
      globalThis.localStorage?.setItem(key, serialized);
    }
  } catch {
  }
}
async function loadState(key, defaultValue) {
  const storage = getPillowfort()?.storage;
  if (storage?.get) {
    try {
      const value = await callHostStorage(
        storage,
        () => storage.get(key, defaultValue)
      );
      return value === null || value === void 0 ? defaultValue : value;
    } catch {
    }
  }
  return readLocalStorage(key, defaultValue);
}
async function saveState(key, value) {
  const storage = getPillowfort()?.storage;
  if (storage?.set) {
    try {
      return await callHostStorage(storage, () => storage.set(key, value));
    } catch {
    }
  }
  writeLocalStorage(key, value);
  return value;
}

// ../opt/pillowfort/web-kit/audio.ts
function clamp01(v) {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
async function readSavedMute(key) {
  const val = await loadState(key, null);
  return typeof val === "boolean" ? val : null;
}
function writeSavedMute(key, muted) {
  void saveState(key, muted);
}
function createAudio(options = {}) {
  let bgmVolume = clamp01(options.bgmVolume ?? 0.5);
  let sfxVolume = clamp01(options.sfxVolume ?? 0.8);
  let muted = Boolean(options.muted ?? false);
  const muteStorageKey = options.muteStorageKey;
  const defaultSfxMinGapMs = Math.max(0, options.defaultSfxMinGapMs ?? 40);
  const now = options.now ?? (() => performance.now());
  let ctx = null;
  let masterGain = null;
  let bgmGain = null;
  let sfxGain = null;
  let disposed = false;
  let muteExplicitlySet = false;
  const rawBytes = /* @__PURE__ */ new Map();
  const decoded = /* @__PURE__ */ new Map();
  const pendingLoads = /* @__PURE__ */ new Map();
  const registeredKeys = /* @__PURE__ */ new Set();
  const pendingDecodes = /* @__PURE__ */ new Map();
  const lastSfxAt = /* @__PURE__ */ new Map();
  let currentBgm = null;
  let pendingBgm = null;
  let loadingBgmKey = null;
  let bgmGeneration = 0;
  if (muteStorageKey) {
    void readSavedMute(muteStorageKey).then((saved) => {
      if (!disposed && !muteExplicitlySet && saved !== null) {
        muted = saved;
        syncGains();
      }
    });
  }
  function syncGains() {
    if (masterGain) masterGain.gain.value = muted ? 0 : 1;
    if (bgmGain) bgmGain.gain.value = bgmVolume;
    if (sfxGain) sfxGain.gain.value = sfxVolume;
  }
  function ensureContext() {
    if (disposed) return null;
    if (ctx) return ctx;
    const ctor = options.createContext ?? (() => {
      const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!AudioCtx) throw new Error("AudioContext unavailable");
      return new AudioCtx();
    });
    try {
      ctx = ctor();
      masterGain = ctx.createGain();
      bgmGain = ctx.createGain();
      sfxGain = ctx.createGain();
      bgmGain.connect(masterGain);
      sfxGain.connect(masterGain);
      masterGain.connect(ctx.destination);
      syncGains();
      return ctx;
    } catch {
      ctx = null;
      return null;
    }
  }
  async function fetchBytes(url) {
    try {
      const res = await fetch(String(url));
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }
  async function resolveBuffer(keyOrUrl) {
    if (disposed) return null;
    const cached = decoded.get(keyOrUrl);
    if (cached) return cached;
    const inflight = pendingDecodes.get(keyOrUrl);
    if (inflight) return inflight;
    const task = (async () => {
      try {
        const pendingLoad = pendingLoads.get(keyOrUrl);
        if (pendingLoad) {
          await pendingLoad;
          if (disposed) return null;
          const afterLoad = decoded.get(keyOrUrl);
          if (afterLoad) return afterLoad;
        }
        const audioCtx = ensureContext();
        if (!audioCtx) return null;
        let bytes = rawBytes.get(keyOrUrl);
        if (!bytes) {
          if (registeredKeys.has(keyOrUrl)) return null;
          const fetched = await fetchBytes(keyOrUrl);
          if (!fetched || disposed) return null;
          bytes = fetched;
        }
        const buf = await audioCtx.decodeAudioData(bytes.slice(0));
        if (disposed) return null;
        rawBytes.delete(keyOrUrl);
        decoded.set(keyOrUrl, buf);
        return buf;
      } catch {
        rawBytes.delete(keyOrUrl);
        return null;
      } finally {
        pendingDecodes.delete(keyOrUrl);
      }
    })();
    pendingDecodes.set(keyOrUrl, task);
    return task;
  }
  function stopBgm(fadeMs = 0) {
    bgmGeneration++;
    pendingBgm = null;
    loadingBgmKey = null;
    if (!currentBgm) return;
    const active = currentBgm;
    currentBgm = null;
    try {
      if (fadeMs > 0 && ctx && active.gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        active.gain.gain.cancelScheduledValues?.(t);
        active.gain.gain.setValueAtTime?.(active.gain.gain.value, t);
        active.gain.gain.linearRampToValueAtTime(0, t + fadeMs / 1e3);
        active.source.stop(t + fadeMs / 1e3);
      } else {
        active.source.stop();
      }
    } catch {
    }
  }
  function startBgmNow(key, opts, gen) {
    loadingBgmKey = key;
    void resolveBuffer(key).then((buffer) => {
      if (gen === bgmGeneration && loadingBgmKey === key) {
        loadingBgmKey = null;
      }
      if (disposed || gen !== bgmGeneration || !buffer || !ctx || !bgmGain) {
        return;
      }
      if (ctx.state === "suspended") {
        pendingBgm = { key, opts };
        return;
      }
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      const targetVol = clamp01(opts.volume ?? 1);
      source.buffer = buffer;
      source.loop = opts.loop ?? true;
      source.connect(gain);
      gain.connect(bgmGain);
      const fadeMs = Math.max(0, opts.fadeMs ?? 0);
      if (fadeMs > 0 && gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        gain.gain.setValueAtTime?.(0, t);
        gain.gain.linearRampToValueAtTime(targetVol, t + fadeMs / 1e3);
      } else {
        gain.gain.value = targetVol;
      }
      source.onended = () => {
        if (currentBgm?.source === source) {
          currentBgm = null;
        }
      };
      source.start();
      currentBgm = { key, source, gain };
    });
  }
  function playBgm(keyOrUrl, opts = {}) {
    if (disposed) return;
    if (currentBgm?.key === keyOrUrl || loadingBgmKey === keyOrUrl) return;
    stopBgm(opts.fadeMs ?? 0);
    const gen = ++bgmGeneration;
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state === "suspended") {
      pendingBgm = { key: keyOrUrl, opts };
      return;
    }
    startBgmNow(keyOrUrl, opts, gen);
  }
  async function unlock() {
    if (disposed) return;
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    if (audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {
        return;
      }
    }
    if (audioCtx.state === "running") {
      abort.abort();
      if (pendingBgm && !disposed) {
        const { key, opts } = pendingBgm;
        pendingBgm = null;
        startBgmNow(key, opts, bgmGeneration);
      }
    }
  }
  const abort = new AbortController();
  const win = globalThis.window;
  if (win?.addEventListener) {
    const onGesture = () => {
      void unlock();
    };
    win.addEventListener("pointerdown", onGesture, { signal: abort.signal });
    win.addEventListener("keydown", onGesture, { signal: abort.signal });
  }
  return {
    get context() {
      return ctx;
    },
    get bgmGain() {
      return bgmGain;
    },
    get sfxGain() {
      return sfxGain;
    },
    unlock,
    async load(tracks) {
      if (disposed) return { loaded: [], failed: Object.keys(tracks) };
      const loaded = [];
      const failed = [];
      await Promise.all(
        Object.entries(tracks).map(([key, url]) => {
          registeredKeys.add(key);
          const task = (async () => {
            const bytes = await fetchBytes(url);
            if (!bytes || disposed) {
              failed.push(key);
              return;
            }
            if (ctx) {
              try {
                const buf = await ctx.decodeAudioData(bytes.slice(0));
                if (disposed) {
                  failed.push(key);
                  return;
                }
                decoded.set(key, buf);
                loaded.push(key);
                return;
              } catch {
                failed.push(key);
                return;
              }
            }
            rawBytes.set(key, bytes);
            loaded.push(key);
          })();
          const tracked = task.finally(() => {
            if (pendingLoads.get(key) === tracked) {
              pendingLoads.delete(key);
            }
          });
          pendingLoads.set(key, tracked);
          return tracked;
        })
      );
      return { loaded, failed };
    },
    playBgm,
    stopBgm,
    playSfx(keyOrUrl, opts = {}) {
      if (disposed || muted) return;
      const audioCtx = ensureContext();
      if (!audioCtx || audioCtx.state === "suspended" || !sfxGain) return;
      const minGap = opts.minGapMs ?? defaultSfxMinGapMs;
      const t = now();
      const prev = lastSfxAt.get(keyOrUrl);
      if (minGap > 0 && prev !== void 0 && t - prev < minGap) return;
      lastSfxAt.set(keyOrUrl, t);
      void resolveBuffer(keyOrUrl).then((buffer) => {
        if (disposed || muted || !buffer || !ctx || !sfxGain) return;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        const baseRate = opts.rate ?? 1;
        const jitter = opts.jitter ?? 0;
        if (source.playbackRate) {
          source.playbackRate.value = jitter > 0 ? Math.max(0.25, baseRate + (Math.random() * 2 - 1) * jitter) : baseRate;
        }
        gain.gain.value = clamp01(opts.volume ?? 1);
        source.connect(gain);
        gain.connect(sfxGain);
        source.start();
      });
    },
    setMuted(next) {
      muteExplicitlySet = true;
      muted = Boolean(next);
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
    },
    toggleMute() {
      muteExplicitlySet = true;
      muted = !muted;
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
      return muted;
    },
    isMuted: () => muted,
    setBgmVolume(volume) {
      bgmVolume = clamp01(volume);
      syncGains();
    },
    setSfxVolume(volume) {
      sfxVolume = clamp01(volume);
      syncGains();
    },
    dispose() {
      disposed = true;
      stopBgm();
      abort.abort();
      const toClose = ctx;
      ctx = null;
      masterGain = null;
      bgmGain = null;
      sfxGain = null;
      void toClose?.close?.().catch(() => {
      });
    }
  };
}

// src/data.ts
var PROFILE = {
  name: "Salek Masud Parvez",
  brand: "PARVEZ.DEV",
  workspaceTitle: "Parvez Neural Workspace",
  availability: "Open to AI/ML & Full-Stack Roles",
  location: "Remote / Hybrid \xB7 Global Collaboration",
  tagline: "AI/ML Engineer | Full-Stack Developer | MLOps",
  bio: "Architecting production AI/ML pipelines, high-throughput async FastAPI backends, and responsive Next.js & React web applications built for scale.",
  impactHighlights: [
    { value: "< 18ms", label: "Async API P95" },
    { value: "PyTorch", label: "End-to-End MLOps" },
    { value: "98/100", label: "Next.js Web Perf" }
  ],
  contact: {
    website: "parvez.dev",
    websiteUrl: "https://parvez.dev",
    email: "salekmasudparvez@gmail.com",
    whatsapp: "+8801829134844",
    whatsappUrl: "https://wa.me/8801829134844"
  },
  resume: {
    headline: "AI/ML Engineer \xB7 Full-Stack Developer \xB7 MLOps Specialist",
    summary: "Production-focused engineer bridging deep learning systems and full-stack web products. Experienced in designing low-latency async FastAPI + PostgreSQL architectures, containerized PyTorch training & serving pipelines, and high-converting Next.js/TypeScript web platforms with real-world payment integrations.",
    coreSkills: [
      {
        group: "AI / ML & MLOps",
        items: "PyTorch, Deep Learning Pipelines, TorchScript/ONNX Serving, Experiment Tracking, Model Evaluation & Drift Monitoring"
      },
      {
        group: "Backend & Data",
        items: "Python, FastAPI, Async SQLAlchemy 2.0, PostgreSQL, Alembic, Prisma ORM, Node.js, JWT/OAuth2, Redis Rate Limiting"
      },
      {
        group: "Frontend & Product",
        items: "Next.js (App Router / SSR / ISR), React, TypeScript, Tailwind CSS, Payment Gateway Integration (Nagad Merchant API)"
      },
      {
        group: "Infrastructure & Tooling",
        items: "Docker, Rootless Podman, Linux (Fedora), Git CI/CD, Vercel, Render, Structured Observability"
      }
    ],
    experienceHighlights: [
      {
        title: "Production FastAPI + PostgreSQL Backend",
        role: "Lead Backend & Infrastructure Engineer",
        bullets: [
          "Engineered an async FastAPI + SQLAlchemy 2.0 service sustaining < 18ms P95 latency under concurrent load.",
          "Implemented OAuth2 RBAC, rotating JWT tokens, Redis sliding-window rate limiting, and zero-downtime Alembic CI migrations."
        ]
      },
      {
        title: "Full-Stack E-Commerce Platform with Nagad Merchant API",
        role: "Full-Stack Architect",
        bullets: [
          "Built an SSR/ISR Next.js + TypeScript storefront and merchant analytics dashboard achieving 98/100 Lighthouse performance.",
          "Delivered signed Nagad Merchant API checkout flows with idempotent webhook verification and real-time order state tracking."
        ]
      },
      {
        title: "End-to-End PyTorch Deep Learning & MLOps Pipeline",
        role: "ML & MLOps Engineer",
        bullets: [
          "Automated dataset validation, mixed-precision PyTorch training, checkpoint versioning, and F1/drift evaluation gates.",
          "Packaged TorchScript/ONNX inference behind async FastAPI endpoints in reproducible Docker/Podman GPU containers."
        ]
      }
    ]
  }
};
var SECTION_ORDER = ["about", "tech", "projects", "contact"];
var ZONE_CAMERAS = {
  about: {
    id: "about",
    label: "About",
    position: [-1.4, 2.55, 8.6],
    target: [-0.9, 1.85, 0],
    mobilePosition: [1.15, 2.5, 9.4],
    mobileTarget: [1.15, 0.75, 0]
  },
  tech: {
    id: "tech",
    label: "Tech Stack",
    position: [12, 3.1, 7.6],
    target: [12, 2.25, -2.5],
    mobilePosition: [12, 3.05, 10.6],
    mobileTarget: [12, 1.85, -2.5]
  },
  projects: {
    id: "projects",
    label: "Projects",
    position: [-12, 2.65, 6.4],
    target: [-12, 2.2, -2.6],
    mobilePosition: [-12, 2.65, 9.6],
    mobileTarget: [-12, 1.75, -2.6]
  },
  contact: {
    id: "contact",
    label: "Contact",
    position: [0, 2.8, -4.4],
    target: [0, 2.1, -13.5],
    mobilePosition: [0, 2.95, -2.8],
    mobileTarget: [0, 1.9, -13.5]
  }
};
var TECH_CATEGORIES = [
  { id: "all", label: "All Nodes", color: "#00f0ff" },
  { id: "ai-backend", label: "AI / ML & Backend", color: "#00f0ff" },
  { id: "frontend", label: "Frontend", color: "#2b8cff" },
  { id: "env-tools", label: "Env & Tools", color: "#00e5a0" }
];
var TECH_NODES = [
  // Ring 0: AI / ML & Backend (8 nodes)
  {
    id: "python",
    name: "Python",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "Primary language for deep learning, async APIs, and automated ML workflows.",
    color: "#00f0ff",
    ringIndex: 0
  },
  {
    id: "pytorch",
    name: "PyTorch",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "Neural network training, custom architectures, evaluation & GPU inference.",
    color: "#00f0ff",
    ringIndex: 0
  },
  {
    id: "fastapi",
    name: "FastAPI",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "High-performance async Python REST microservices with OpenAPI & Pydantic.",
    color: "#00f0ff",
    ringIndex: 0
  },
  {
    id: "mlops",
    name: "MLOps",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "Reproducible training pipelines, model registries, CI/CD & container deployment.",
    color: "#00f0ff",
    ringIndex: 0
  },
  {
    id: "postgresql",
    name: "PostgreSQL",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "Production relational database design, indexing, transactions & query tuning.",
    color: "#00f0ff",
    ringIndex: 0
  },
  {
    id: "prisma",
    name: "Prisma ORM",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "Type-safe database schema modeling and migrations for Node.js & Next.js apps.",
    color: "#00f0ff",
    ringIndex: 0
  },
  {
    id: "sqlalchemy",
    name: "SQLAlchemy",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "Async ORM & SQL toolkit powering scalable FastAPI + PostgreSQL services.",
    color: "#00f0ff",
    ringIndex: 0
  },
  {
    id: "docker-podman",
    name: "Docker/Podman",
    category: "ai-backend",
    categoryLabel: "AI / ML & Backend",
    summary: "Rootless & containerized deployments for ML services and backend stacks.",
    color: "#00f0ff",
    ringIndex: 0
  },
  // Ring 1: Frontend (5 nodes)
  {
    id: "nextjs",
    name: "Next.js",
    category: "frontend",
    categoryLabel: "Frontend",
    summary: "Full-stack React framework with App Router, SSR, and edge-ready APIs.",
    color: "#2b8cff",
    ringIndex: 1
  },
  {
    id: "react",
    name: "React",
    category: "frontend",
    categoryLabel: "Frontend",
    summary: "Component-driven interactive web applications and state architecture.",
    color: "#2b8cff",
    ringIndex: 1
  },
  {
    id: "nodejs",
    name: "Node.js",
    category: "frontend",
    categoryLabel: "Frontend",
    summary: "MERN backend services, payment integrations, and real-time event APIs.",
    color: "#2b8cff",
    ringIndex: 1
  },
  {
    id: "tailwind",
    name: "Tailwind CSS",
    category: "frontend",
    categoryLabel: "Frontend",
    summary: "Utility-first responsive design systems with crisp modern aesthetics.",
    color: "#2b8cff",
    ringIndex: 1
  },
  {
    id: "js-ts",
    name: "JS / TypeScript",
    category: "frontend",
    categoryLabel: "Frontend",
    summary: "End-to-end static typing and modern ESNext across frontend and backend.",
    color: "#2b8cff",
    ringIndex: 1
  },
  // Ring 2: Environment & Tools (5 nodes)
  {
    id: "fedora",
    name: "Linux (Fedora)",
    category: "env-tools",
    categoryLabel: "Environment & Tools",
    summary: "Daily-driver Linux engineering workstation, shell automation & systemd.",
    color: "#00e5a0",
    ringIndex: 2
  },
  {
    id: "git",
    name: "Git",
    category: "env-tools",
    categoryLabel: "Environment & Tools",
    summary: "Clean branching workflows, code reviews, and automated release pipelines.",
    color: "#00e5a0",
    ringIndex: 2
  },
  {
    id: "alembic",
    name: "Alembic",
    category: "env-tools",
    categoryLabel: "Environment & Tools",
    summary: "Versioned, zero-downtime PostgreSQL schema migrations for SQLAlchemy.",
    color: "#00e5a0",
    ringIndex: 2
  },
  {
    id: "vercel",
    name: "Vercel",
    category: "env-tools",
    categoryLabel: "Environment & Tools",
    summary: "Global edge hosting and preview deployments for Next.js applications.",
    color: "#00e5a0",
    ringIndex: 2
  },
  {
    id: "render",
    name: "Render",
    category: "env-tools",
    categoryLabel: "Environment & Tools",
    summary: "Managed cloud infrastructure for containerized FastAPI services & Postgres.",
    color: "#00e5a0",
    ringIndex: 2
  }
];
var PROJECTS = [
  {
    id: "fastapi-postgres",
    title: "Production FastAPI + PostgreSQL Backend",
    shortTitle: "FastAPI + Postgres",
    subtitle: "High-Concurrency Async API Architecture",
    category: "BACKEND / INFRA",
    accentColor: "#00f0ff",
    role: "Lead Backend & Infrastructure Engineer",
    timeline: "Production API System \xB7 Solo Architecture",
    summary: "Enterprise-grade asynchronous REST backend engineered with FastAPI and Async SQLAlchemy on PostgreSQL, featuring hardened JWT/OAuth2 authentication, Alembic schema migrations, and Redis-backed rate limiting.",
    outcomes: [
      "Sustained < 18ms P95 API latency under concurrent async traffic via tuned connection pooling",
      "Eliminated migration downtime with automated Alembic CI verification and rollback safety",
      "Hardened endpoint security with OAuth2 RBAC scopes, token rotation, and sliding-window rate limits"
    ],
    highlights: [
      "Fully async SQLAlchemy 2.0 connection pooling & clean repository/service layers",
      "JWT access/refresh token rotation with OAuth2 RBAC scopes & hashed token revocation",
      "Automated Alembic migrations with zero-downtime rollout scripts and schema linting",
      "Sliding-window rate limiting, structured telemetry & rootless Docker/Podman packaging"
    ],
    tags: ["FastAPI", "PostgreSQL", "Async SQLAlchemy", "JWT/OAuth2", "Alembic", "Docker"],
    liveUrl: "https://api.parvez.dev/docs",
    githubUrl: "https://github.com/parvez-dev/fastapi-postgres-prod",
    metrics: [
      { label: "P95 Latency", value: "< 18ms" },
      { label: "Auth Layer", value: "OAuth2 + JWT" },
      { label: "Migrations", value: "Zero-Downtime" }
    ]
  },
  {
    id: "ecommerce-nagad",
    title: "Full-Stack E-Commerce Web App",
    shortTitle: "E-Commerce + Nagad",
    subtitle: "Next.js Commerce Platform & Merchant Gateway",
    category: "FULL-STACK / MERN",
    accentColor: "#2b8cff",
    role: "Full-Stack Architect & Payments Engineer",
    timeline: "End-to-End Commerce \xB7 Storefront + Admin",
    summary: "Modern full-stack e-commerce storefront and merchant dashboard built with Next.js, Node.js, and Prisma ORM, featuring secure end-to-end Nagad Merchant API payment gateway integration and real-time order tracking.",
    outcomes: [
      "Achieved 98/100 Lighthouse performance using Next.js SSR/ISR caching and lean client bundles",
      "Delivered reliable Nagad Merchant API checkout with signed callbacks and idempotent webhooks",
      "Streamlined merchant operations via real-time inventory, fulfillment, and revenue analytics"
    ],
    highlights: [
      "SSR/ISR Next.js storefront with Tailwind CSS & optimistic cart synchronization",
      "Signed Nagad Merchant API checkout, callback verification & idempotent webhook handlers",
      "Admin inventory, order fulfillment, and revenue analytics dashboard backed by Prisma ORM",
      "End-to-end TypeScript contracts deployed on Vercel & Render with preview environments"
    ],
    tags: ["Next.js", "Node.js", "Nagad API", "TypeScript", "Prisma ORM", "Tailwind CSS"],
    liveUrl: "https://shop.parvez.dev",
    githubUrl: "https://github.com/parvez-dev/nextjs-nagad-commerce",
    metrics: [
      { label: "Payments", value: "Nagad API" },
      { label: "Lighthouse", value: "98 / 100" },
      { label: "Architecture", value: "SSR + Prisma" }
    ]
  },
  {
    id: "dl-ml-pipeline",
    title: "Deep Learning & ML Pipeline",
    shortTitle: "PyTorch ML Pipeline",
    subtitle: "End-to-End Training, Eval & Containerized Serving",
    category: "AI / MLOPS",
    accentColor: "#00e5a0",
    role: "AI/ML & MLOps Engineer",
    timeline: "Training-to-Production Serving Pipeline",
    summary: "Production-ready PyTorch deep learning workflow automating dataset validation, mixed-precision model training, benchmark evaluation, and containerized low-latency FastAPI inference deployment.",
    outcomes: [
      "Standardized reproducible GPU experiments with automated dataset checks and checkpoint registries",
      "Caught regressions before release via automated F1, confusion matrix, and drift evaluation gates",
      "Reduced serving friction by packaging TorchScript/ONNX models behind async FastAPI containers"
    ],
    highlights: [
      "Modular PyTorch training loop with AMP mixed precision, experiment tracking & checkpoint versioning",
      "Automated evaluation suite reporting F1, confusion matrices, and data drift checks",
      "Optimized TorchScript/ONNX inference served behind async FastAPI endpoints",
      "Reproducible Podman/Docker GPU containers for cloud or Fedora workstation runs"
    ],
    tags: ["PyTorch", "Python", "MLOps", "FastAPI", "Docker/Podman", "Linux"],
    liveUrl: "https://ml.parvez.dev",
    githubUrl: "https://github.com/parvez-dev/pytorch-mlops-pipeline",
    metrics: [
      { label: "Framework", value: "PyTorch 2.x" },
      { label: "Serving", value: "ONNX + FastAPI" },
      { label: "Runtime", value: "Podman / GPU" }
    ]
  }
];

// src/scene/neuralWorld.ts
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
function createTechBadgeTexture(node) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 176;
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 512, 176);
  grad.addColorStop(0, "rgba(7, 16, 34, 0.94)");
  grad.addColorStop(1, "rgba(4, 10, 24, 0.96)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 176);
  ctx.fillStyle = "rgba(0, 240, 255, 0.035)";
  for (let y = 0; y < 176; y += 6) {
    ctx.fillRect(0, y, 512, 2);
  }
  ctx.fillStyle = node.color;
  ctx.fillRect(0, 0, 12, 176);
  ctx.strokeStyle = node.color;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 508, 172);
  ctx.font = '600 22px "Space Mono", monospace';
  ctx.fillStyle = node.color;
  ctx.textBaseline = "top";
  ctx.fillText(node.categoryLabel.toUpperCase(), 32, 26);
  ctx.font = '700 48px "Chakra Petch", sans-serif';
  ctx.fillStyle = "#eef8ff";
  ctx.fillText(node.name, 32, 68);
  ctx.beginPath();
  ctx.arc(472, 38, 8, 0, Math.PI * 2);
  ctx.fillStyle = node.color;
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
function createProjectCardTexture(project) {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 840;
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 640, 840);
  grad.addColorStop(0, "#071226");
  grad.addColorStop(0.5, "#050c1a");
  grad.addColorStop(1, "#08172e");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 640, 840);
  ctx.strokeStyle = "rgba(0, 240, 255, 0.06)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= 640; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 840);
    ctx.stroke();
  }
  for (let y2 = 0; y2 <= 840; y2 += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y2);
    ctx.lineTo(640, y2);
    ctx.stroke();
  }
  const topBar = ctx.createLinearGradient(0, 0, 640, 0);
  topBar.addColorStop(0, project.accentColor);
  topBar.addColorStop(1, "#0066ff");
  ctx.fillStyle = topBar;
  ctx.fillRect(0, 0, 640, 12);
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 5;
  ctx.strokeRect(10, 10, 620, 820);
  ctx.fillStyle = "rgba(0, 240, 255, 0.14)";
  ctx.fillRect(36, 46, 260, 42);
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 46, 260, 42);
  ctx.font = '700 20px "Space Mono", monospace';
  ctx.fillStyle = project.accentColor;
  ctx.textBaseline = "middle";
  ctx.fillText(project.category, 52, 67);
  ctx.fillStyle = "rgba(0, 102, 255, 0.12)";
  ctx.fillRect(36, 114, 568, 160);
  ctx.strokeStyle = "rgba(0, 240, 255, 0.35)";
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 114, 568, 160);
  const pts = [
    [95, 195],
    [195, 152],
    [225, 232],
    [335, 175],
    [430, 230],
    [480, 155],
    [550, 200]
  ];
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (let i = 0; i < pts.length - 1; i++) {
    ctx.moveTo(pts[i][0], pts[i][1]);
    ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
  }
  ctx.moveTo(pts[1][0], pts[1][1]);
  ctx.lineTo(pts[3][0], pts[3][1]);
  ctx.moveTo(pts[2][0], pts[2][1]);
  ctx.lineTo(pts[4][0], pts[4][1]);
  ctx.stroke();
  for (const [px, py] of pts) {
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, Math.PI * 2);
    ctx.fillStyle = "#071226";
    ctx.fill();
    ctx.strokeStyle = project.accentColor;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  ctx.font = '700 40px "Chakra Petch", sans-serif';
  ctx.fillStyle = "#f2f9ff";
  ctx.textBaseline = "top";
  const words = project.title.split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > 560) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  let y = 304;
  for (const line of lines.slice(0, 3)) {
    ctx.fillText(line, 36, y);
    y += 48;
  }
  ctx.font = '400 24px "Chakra Petch", sans-serif';
  ctx.fillStyle = "#8ec5e8";
  ctx.fillText(project.subtitle, 36, y + 8);
  const metricY = y + 66;
  const colW = 180;
  project.metrics.forEach((m, idx) => {
    const mx = 36 + idx * (colW + 14);
    ctx.fillStyle = "rgba(0, 240, 255, 0.08)";
    ctx.fillRect(mx, metricY, colW, 82);
    ctx.strokeStyle = "rgba(0, 240, 255, 0.25)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(mx, metricY, colW, 82);
    ctx.font = '400 16px "Space Mono", monospace';
    ctx.fillStyle = "#7ba8c7";
    ctx.fillText(m.label.toUpperCase(), mx + 12, metricY + 14);
    ctx.font = '700 22px "Chakra Petch", sans-serif';
    ctx.fillStyle = project.accentColor;
    ctx.fillText(m.value, mx + 12, metricY + 42);
  });
  let tx = 36;
  let ty = metricY + 108;
  ctx.font = '600 18px "Space Mono", monospace';
  for (const tag of project.tags.slice(0, 6)) {
    const w = ctx.measureText(tag).width + 26;
    if (tx + w > 604) {
      tx = 36;
      ty += 42;
    }
    ctx.fillStyle = "rgba(15, 36, 68, 0.9)";
    ctx.fillRect(tx, ty, w, 32);
    ctx.strokeStyle = "rgba(0, 240, 255, 0.4)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(tx, ty, w, 32);
    ctx.fillStyle = "#d7f3ff";
    ctx.fillText(tag, tx + 13, ty + 6);
    tx += w + 10;
  }
  ctx.fillStyle = "rgba(0, 240, 255, 0.16)";
  ctx.fillRect(36, 750, 568, 52);
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 750, 568, 52);
  ctx.font = '700 22px "Space Mono", monospace';
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.fillText("[ CLICK CARD TO INSPECT ARCHITECTURE ]", 320, 764);
  ctx.textAlign = "left";
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
async function buildNeuralWorld(renderer) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#040812");
  scene.fog = new THREE.FogExp2("#050b18", 0.022);
  const textures = [];
  const disposableGeos = [];
  const disposableMats = [];
  const texLoader = new THREE.TextureLoader();
  try {
    const envTex = await texLoader.loadAsync("assets/textures/neural_env.png");
    envTex.mapping = THREE.EquirectangularReflectionMapping;
    envTex.colorSpace = THREE.SRGBColorSpace;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromEquirectangular(envTex);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.65;
    pmrem.dispose();
    envTex.dispose();
  } catch {
  }
  const skyGeo = new THREE.SphereGeometry(95, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: new THREE.Color("#060f24") },
      uHorizon: { value: new THREE.Color("#132c58") },
      uGround: { value: new THREE.Color("#040917") }
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(mat3(modelMatrix) * position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      varying vec3 vWorldDir;
      void main() {
        float h = clamp(vWorldDir.y, -1.0, 1.0);
        vec3 col = h >= 0.0
          ? mix(uHorizon, uZenith, pow(max(h, 1e-4), 0.58))
          : mix(uHorizon, uGround, pow(max(-h, 1e-4), 0.45));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  scene.add(skyDome);
  disposableGeos.push(skyGeo);
  disposableMats.push(skyMat);
  const hemiLight = new THREE.HemisphereLight("#70c6ff", "#0c1a36", 1.65);
  scene.add(hemiLight);
  const keyLight = new THREE.DirectionalLight("#bfe9ff", 2.2);
  keyLight.position.set(10, 18, 12);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight("#0066ff", 1.25);
  rimLight.position.set(-14, 8, -12);
  scene.add(rimLight);
  const corePointLight = new THREE.PointLight("#00f0ff", 14, 22, 1.8);
  corePointLight.position.set(0, 2.5, 0);
  scene.add(corePointLight);
  const accentPointLight = new THREE.PointLight("#0066ff", 10, 28, 1.8);
  accentPointLight.position.set(0, 3, -13.5);
  scene.add(accentPointLight);
  const floorGeo = new THREE.PlaneGeometry(110, 110, 1, 1);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uCyan: { value: new THREE.Color("#00f0ff") },
      uBlue: { value: new THREE.Color("#0066ff") }
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uCyan;
      uniform vec3 uBlue;
      varying vec3 vWorldPos;
      void main() {
        vec2 p = vWorldPos.xz;
        float dist = length(p);
        float fade = smoothstep(42.0, 4.0, dist);

        // Primary 1.5m grid + sub-grid
        vec2 g1 = abs(fract(p / 1.5 - 0.5) - 0.5) / fwidth(p / 1.5);
        float line1 = 1.0 - min(min(g1.x, g1.y), 1.0);

        vec2 g2 = abs(fract(p / 6.0 - 0.5) - 0.5) / fwidth(p / 6.0);
        float line2 = 1.0 - min(min(g2.x, g2.y), 1.0);

        // Radial neural pulse wave
        float wave = exp(-pow(fract(dist * 0.06 - uTime * 0.14) - 0.5, 2.0) * 90.0);
        vec3 col = mix(uBlue, uCyan, clamp(line2 + wave * 0.9, 0.0, 1.0));
        float alpha = (line1 * 0.18 + line2 * 0.34 + wave * 0.16) * fade;

        gl_FragColor = vec4(col * (0.85 + wave * 0.9), alpha);
      }
    `
  });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.position.y = 0;
  scene.add(floorMesh);
  disposableGeos.push(floorGeo);
  disposableMats.push(floorMat);
  const particleCount = 420;
  const pPos = new Float32Array(particleCount * 3);
  const pSeed = new Float32Array(particleCount);
  for (let i = 0; i < particleCount; i++) {
    pPos[i * 3 + 0] = (Math.random() - 0.5) * 48;
    pPos[i * 3 + 1] = 0.4 + Math.random() * 9.5;
    pPos[i * 3 + 2] = (Math.random() - 0.5) * 44 - 4;
    pSeed[i] = Math.random() * 6.2831;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute("aSeed", new THREE.BufferAttribute(pSeed, 1));
  const pMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) }
    },
    vertexShader: `
      attribute float aSeed;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vAlpha;
      void main() {
        vec3 pos = position;
        pos.y += sin(uTime * 0.65 + aSeed) * 0.35;
        pos.x += cos(uTime * 0.35 + aSeed * 1.7) * 0.22;
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((18.0 * uPixelRatio) / max(-mv.z, 1.0), 2.0, 9.0);
        vAlpha = 0.35 + 0.55 * (0.5 + 0.5 * sin(uTime * 1.4 + aSeed * 3.0));
      }
    `,
    fragmentShader: `
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float glow = smoothstep(0.5, 0.05, d);
        vec3 col = mix(vec3(0.0, 0.4, 1.0), vec3(0.0, 0.94, 1.0), glow);
        gl_FragColor = vec4(col, glow * vAlpha * 0.75);
      }
    `
  });
  const particles = new THREE.Points(pGeo, pMat);
  scene.add(particles);
  disposableGeos.push(pGeo);
  disposableMats.push(pMat);
  const corePivot = new THREE.Group();
  corePivot.position.set(1.15, 0, 0);
  scene.add(corePivot);
  let gyroOuter = null;
  let gyroMid = null;
  let gyroInner = null;
  let coreShell = null;
  const gltfLoader = new GLTFLoader();
  try {
    const gltf = await gltfLoader.loadAsync("assets/models/neural_core.glb");
    const model = gltf.scene;
    model.scale.setScalar(1.08);
    corePivot.add(model);
    gyroOuter = model.getObjectByName("GyroRingOuter") ?? null;
    gyroMid = model.getObjectByName("GyroRingMid") ?? null;
    gyroInner = model.getObjectByName("GyroRingInner") ?? null;
    coreShell = model.getObjectByName("CoreShell") ?? null;
  } catch (err) {
    console.warn("Could not load neural_core.glb, creating fallback core:", err);
    const fbGeo = new THREE.IcosahedronGeometry(1.1, 1);
    const fbMat = new THREE.MeshStandardMaterial({
      color: "#091529",
      emissive: "#00f0ff",
      emissiveIntensity: 0.7,
      wireframe: true
    });
    const fb = new THREE.Mesh(fbGeo, fbMat);
    fb.position.y = 2;
    corePivot.add(fb);
    coreShell = fb;
    disposableGeos.push(fbGeo);
    disposableMats.push(fbMat);
  }
  const synapseGroup = new THREE.Group();
  synapseGroup.position.set(0, 2.15, 0);
  corePivot.add(synapseGroup);
  const synPoints = [];
  const synNodeCount = 26;
  for (let i = 0; i < synNodeCount; i++) {
    const phi = Math.acos(1 - 2 * (i + 0.5) / synNodeCount);
    const theta = Math.PI * (1 + Math.sqrt(5)) * i;
    const r = 2.25 + i % 3 * 0.32;
    synPoints.push(
      new THREE.Vector3(
        r * Math.sin(phi) * Math.cos(theta),
        r * Math.cos(phi) * 0.82,
        r * Math.sin(phi) * Math.sin(theta)
      )
    );
  }
  const synSphereGeo = new THREE.SphereGeometry(0.055, 10, 10);
  const synSphereMat = new THREE.MeshBasicMaterial({ color: "#00f0ff" });
  const synInst = new THREE.InstancedMesh(synSphereGeo, synSphereMat, synNodeCount);
  const dummy = new THREE.Object3D();
  synPoints.forEach((pt, idx) => {
    dummy.position.copy(pt);
    dummy.updateMatrix();
    synInst.setMatrixAt(idx, dummy.matrix);
  });
  synInst.instanceMatrix.needsUpdate = true;
  synapseGroup.add(synInst);
  disposableGeos.push(synSphereGeo);
  disposableMats.push(synSphereMat);
  const edgeVerts = [];
  for (let i = 0; i < synPoints.length; i++) {
    for (let j = i + 1; j < synPoints.length; j++) {
      if (synPoints[i].distanceTo(synPoints[j]) < 2.05) {
        edgeVerts.push(
          synPoints[i].x,
          synPoints[i].y,
          synPoints[i].z,
          synPoints[j].x,
          synPoints[j].y,
          synPoints[j].z
        );
      }
    }
  }
  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute("position", new THREE.Float32BufferAttribute(edgeVerts, 3));
  const edgeMat = new THREE.LineBasicMaterial({
    color: "#00b7ff",
    transparent: true,
    opacity: 0.34
  });
  synapseGroup.add(new THREE.LineSegments(edgeGeo, edgeMat));
  disposableGeos.push(edgeGeo);
  disposableMats.push(edgeMat);
  const conduitTargets = [
    new THREE.Vector3(12, 0.04, -2.5),
    new THREE.Vector3(-12, 0.04, -2.6),
    new THREE.Vector3(0, 0.04, -13.5)
  ];
  const conduitMat = new THREE.LineBasicMaterial({
    color: "#00f0ff",
    transparent: true,
    opacity: 0.38
  });
  disposableMats.push(conduitMat);
  for (const dest of conduitTargets) {
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(1.15, 0.04, 0),
      new THREE.Vector3((1.15 + dest.x) * 0.5, 0.04, dest.z * 0.25),
      dest
    );
    const pts = curve.getPoints(28);
    const cGeo = new THREE.BufferGeometry().setFromPoints(pts);
    scene.add(new THREE.Line(cGeo, conduitMat));
    disposableGeos.push(cGeo);
  }
  const techZoneGroup = new THREE.Group();
  techZoneGroup.position.set(12, 2.25, -2.5);
  scene.add(techZoneGroup);
  const ringConfigs = [
    { radius: 4.15, y: 1.35, color: "#00f0ff" },
    { radius: 3.45, y: 0, color: "#2b8cff" },
    { radius: 3.85, y: -1.35, color: "#00e5a0" }
  ];
  for (const rc of ringConfigs) {
    const rGeo = new THREE.TorusGeometry(rc.radius, 0.02, 10, 80);
    rGeo.rotateX(Math.PI / 2);
    const rMat = new THREE.MeshBasicMaterial({
      color: rc.color,
      transparent: true,
      opacity: 0.32
    });
    const rMesh = new THREE.Mesh(rGeo, rMat);
    rMesh.position.y = rc.y - 0.42;
    techZoneGroup.add(rMesh);
    disposableGeos.push(rGeo);
    disposableMats.push(rMat);
  }
  const techCoreGeo = new THREE.OctahedronGeometry(0.65, 0);
  const techCoreMat = new THREE.MeshStandardMaterial({
    color: "#07142b",
    emissive: "#0066ff",
    emissiveIntensity: 1.1,
    metalness: 0.85,
    roughness: 0.2
  });
  const techCoreMesh = new THREE.Mesh(techCoreGeo, techCoreMat);
  techZoneGroup.add(techCoreMesh);
  disposableGeos.push(techCoreGeo);
  disposableMats.push(techCoreMat);
  const techNodes = [];
  const interactiveMeshes = [];
  const badgeGeo = new THREE.PlaneGeometry(1.78, 0.62);
  const frameGeo = new THREE.BoxGeometry(1.86, 0.7, 0.08);
  disposableGeos.push(badgeGeo, frameGeo);
  const nodesByRing = [[], [], []];
  for (const n of TECH_NODES) nodesByRing[n.ringIndex].push(n);
  nodesByRing.forEach((ringNodes, rIdx) => {
    const rc = ringConfigs[rIdx];
    const count = ringNodes.length;
    const speed = rIdx === 0 ? 0.12 : rIdx === 1 ? -0.15 : 0.11;
    ringNodes.forEach((nodeData, idx) => {
      const angle = idx / count * Math.PI * 2 + rIdx * 0.45;
      const g = new THREE.Group();
      const tex = createTechBadgeTexture(nodeData);
      textures.push(tex);
      const frameMat = new THREE.MeshStandardMaterial({
        color: "#061224",
        emissive: new THREE.Color(nodeData.color),
        emissiveIntensity: 0.45,
        metalness: 0.8,
        roughness: 0.25,
        transparent: true,
        opacity: 0.96
      });
      const faceMat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.98
      });
      disposableMats.push(frameMat, faceMat);
      const frameMesh = new THREE.Mesh(frameGeo, frameMat);
      frameMesh.userData = { kind: "tech", id: nodeData.id };
      g.add(frameMesh);
      const frontFace = new THREE.Mesh(badgeGeo, faceMat);
      frontFace.position.z = 0.044;
      frontFace.userData = { kind: "tech", id: nodeData.id };
      g.add(frontFace);
      const backFace = new THREE.Mesh(badgeGeo, faceMat);
      backFace.position.z = -0.044;
      backFace.rotation.y = Math.PI;
      backFace.userData = { kind: "tech", id: nodeData.id };
      g.add(backFace);
      const lx = Math.sin(angle) * rc.radius;
      const lz = Math.cos(angle) * rc.radius * 0.55;
      g.position.set(lx, rc.y, lz);
      techZoneGroup.add(g);
      interactiveMeshes.push(frameMesh, frontFace);
      techNodes.push({
        data: nodeData,
        group: g,
        hitMesh: frameMesh,
        frameMat,
        faceMat,
        baseLocalPos: new THREE.Vector3(lx, rc.y, lz),
        orbitAngle: angle,
        orbitRadius: rc.radius,
        orbitHeight: rc.y,
        orbitSpeed: speed,
        hoverAmount: 0
      });
    });
  });
  const projectsZoneGroup = new THREE.Group();
  projectsZoneGroup.position.set(-12, 2.2, -2.6);
  scene.add(projectsZoneGroup);
  const projectCards = [];
  const cardFaceGeo = new THREE.PlaneGeometry(2.45, 3.22);
  const cardFrameGeo = new THREE.BoxGeometry(2.58, 3.35, 0.1);
  disposableGeos.push(cardFaceGeo, cardFrameGeo);
  PROJECTS.forEach((proj, idx) => {
    const offset = idx - 1;
    const basePos = new THREE.Vector3(offset * 3.1, 0, Math.abs(offset) * 0.45);
    const baseRotY = -offset * 0.22;
    const g = new THREE.Group();
    g.position.copy(basePos);
    g.rotation.y = baseRotY;
    const tex = createProjectCardTexture(proj);
    textures.push(tex);
    const frameMat = new THREE.MeshStandardMaterial({
      color: "#061224",
      emissive: new THREE.Color(proj.accentColor),
      emissiveIntensity: 0.55,
      metalness: 0.85,
      roughness: 0.2
    });
    const faceMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.98
    });
    disposableMats.push(frameMat, faceMat);
    const frameMesh = new THREE.Mesh(cardFrameGeo, frameMat);
    frameMesh.userData = { kind: "project", id: proj.id };
    g.add(frameMesh);
    const frontFace = new THREE.Mesh(cardFaceGeo, faceMat);
    frontFace.position.z = 0.055;
    frontFace.userData = { kind: "project", id: proj.id };
    g.add(frontFace);
    projectsZoneGroup.add(g);
    interactiveMeshes.push(frameMesh, frontFace);
    projectCards.push({
      data: proj,
      group: g,
      hitMesh: frameMesh,
      frameMat,
      basePos,
      baseRotY,
      hoverAmount: 0
    });
  });
  const projBaseGeo = new THREE.RingGeometry(4.2, 4.45, 48);
  projBaseGeo.rotateX(-Math.PI / 2);
  const projBaseMat = new THREE.MeshBasicMaterial({
    color: "#00f0ff",
    transparent: true,
    opacity: 0.28,
    side: THREE.DoubleSide
  });
  const projBase = new THREE.Mesh(projBaseGeo, projBaseMat);
  projBase.position.set(0, -2.15, 0.2);
  projectsZoneGroup.add(projBase);
  disposableGeos.push(projBaseGeo);
  disposableMats.push(projBaseMat);
  const contactZoneGroup = new THREE.Group();
  contactZoneGroup.position.set(0, 2.1, -13.5);
  scene.add(contactZoneGroup);
  const portalOuterGeo = new THREE.TorusGeometry(3.4, 0.06, 12, 72);
  const portalOuterMat = new THREE.MeshStandardMaterial({
    color: "#071428",
    emissive: "#00f0ff",
    emissiveIntensity: 1.25,
    metalness: 0.9,
    roughness: 0.2
  });
  const portalOuter = new THREE.Mesh(portalOuterGeo, portalOuterMat);
  contactZoneGroup.add(portalOuter);
  const portalInnerGeo = new THREE.TorusGeometry(2.85, 0.035, 10, 64);
  const portalInnerMat = new THREE.MeshStandardMaterial({
    color: "#071428",
    emissive: "#0066ff",
    emissiveIntensity: 1.4,
    metalness: 0.9,
    roughness: 0.2
  });
  const portalInner = new THREE.Mesh(portalInnerGeo, portalInnerMat);
  portalInner.position.z = -0.35;
  contactZoneGroup.add(portalInner);
  const portalPulseGeo = new THREE.TorusGeometry(2.35, 0.025, 10, 48);
  const portalPulseMat = new THREE.MeshStandardMaterial({
    color: "#00ff9d",
    emissive: "#00ff9d",
    emissiveIntensity: 0.9,
    transparent: true,
    opacity: 0.75
  });
  const portalPulse = new THREE.Mesh(portalPulseGeo, portalPulseMat);
  portalPulse.position.z = -0.65;
  contactZoneGroup.add(portalPulse);
  disposableGeos.push(portalOuterGeo, portalInnerGeo, portalPulseGeo);
  disposableMats.push(portalOuterMat, portalInnerMat, portalPulseMat);
  let contactPulseBoost = 0;
  return {
    scene,
    techNodes,
    projectCards,
    interactiveMeshes,
    textures,
    setContactPulseBoost(boost) {
      contactPulseBoost = boost;
    },
    update(dt, elapsed, pointerNdc, activeCategory, hoveredId) {
      floorMat.uniforms.uTime.value = elapsed;
      pMat.uniforms.uTime.value = elapsed;
      corePivot.rotation.y += dt * 0.16;
      const targetTiltX = pointerNdc.y * 0.16;
      const targetTiltZ = -pointerNdc.x * 0.16;
      corePivot.rotation.x += (targetTiltX - corePivot.rotation.x) * Math.min(1, dt * 4.5);
      corePivot.rotation.z += (targetTiltZ - corePivot.rotation.z) * Math.min(1, dt * 4.5);
      if (gyroOuter) {
        gyroOuter.rotation.z += dt * 0.34;
        gyroOuter.rotation.x += dt * 0.18;
      }
      if (gyroMid) {
        gyroMid.rotation.y -= dt * 0.48;
        gyroMid.rotation.z += dt * 0.14;
      }
      if (gyroInner) {
        gyroInner.rotation.x += dt * 0.65;
        gyroInner.rotation.y += dt * 0.32;
      }
      if (coreShell) {
        coreShell.rotation.y -= dt * 0.25;
      }
      synapseGroup.rotation.y -= dt * 0.11;
      synapseGroup.rotation.x = Math.sin(elapsed * 0.4) * 0.12;
      techCoreMesh.rotation.y += dt * 0.6;
      techCoreMesh.rotation.x += dt * 0.35;
      for (const node of techNodes) {
        const isHovered = hoveredId === `tech:${node.data.id}`;
        const matchesCat = activeCategory === "all" || node.data.category === activeCategory;
        if (!isHovered) {
          node.orbitAngle += dt * node.orbitSpeed * (matchesCat ? 1 : 0.45);
        }
        const targetHover = isHovered ? 1 : 0;
        node.hoverAmount += (targetHover - node.hoverAmount) * Math.min(1, dt * 10);
        const lx = Math.sin(node.orbitAngle) * node.orbitRadius;
        const lz = Math.cos(node.orbitAngle) * node.orbitRadius * 0.56;
        const bob = Math.sin(elapsed * 1.4 + node.orbitAngle * 2) * 0.08;
        node.group.position.set(
          lx,
          node.orbitHeight + bob + node.hoverAmount * 0.12,
          lz + node.hoverAmount * 0.85
        );
        const s = (matchesCat ? 1 : 0.86) + node.hoverAmount * 0.18;
        node.group.scale.setScalar(s);
        node.group.rotation.y = Math.sin(node.orbitAngle) * 0.25 * (1 - node.hoverAmount);
        const baseEmissive = matchesCat ? 0.48 : 0.14;
        node.frameMat.emissiveIntensity = baseEmissive + node.hoverAmount * 1.35;
        node.faceMat.opacity = matchesCat ? 0.98 : 0.34;
        node.frameMat.opacity = matchesCat ? 0.96 : 0.32;
      }
      for (let i = 0; i < projectCards.length; i++) {
        const card = projectCards[i];
        const isHovered = hoveredId === `project:${card.data.id}`;
        const targetHover = isHovered ? 1 : 0;
        card.hoverAmount += (targetHover - card.hoverAmount) * Math.min(1, dt * 9);
        const bob = Math.sin(elapsed * 1.35 + i * 1.6) * 0.09;
        card.group.position.set(
          card.basePos.x,
          card.basePos.y + bob + card.hoverAmount * 0.18,
          card.basePos.z + card.hoverAmount * 0.72
        );
        card.group.rotation.y = card.baseRotY * (1 - card.hoverAmount * 0.65) + pointerNdc.x * 0.1 * card.hoverAmount;
        card.group.rotation.x = -pointerNdc.y * 0.08 * card.hoverAmount;
        card.group.scale.setScalar(1 + card.hoverAmount * 0.07);
        card.frameMat.emissiveIntensity = 0.55 + card.hoverAmount * 1.15;
      }
      contactPulseBoost = Math.max(0, contactPulseBoost - dt * 0.85);
      portalOuter.rotation.z += dt * (0.22 + contactPulseBoost * 1.2);
      portalInner.rotation.z -= dt * (0.35 + contactPulseBoost * 1.6);
      portalPulse.rotation.z += dt * (0.55 + contactPulseBoost * 2);
      portalPulseMat.emissiveIntensity = 0.95 + Math.sin(elapsed * 2.5) * 0.35 + contactPulseBoost * 1.8;
    },
    dispose() {
      for (const t of textures) t.dispose();
      for (const g of disposableGeos) g.dispose();
      for (const m of disposableMats) m.dispose();
    }
  };
}

// src/shaderWarmup.ts
import * as THREE2 from "three";
async function warmupShaders({
  renderer,
  scene,
  camera,
  composer,
  textures = []
}) {
  const savedState = [];
  const liveVisibleLights = /* @__PURE__ */ new Set();
  scene.traverseVisible((obj) => {
    if (obj instanceof THREE2.Light) liveVisibleLights.add(obj);
  });
  const prevTarget = renderer.getRenderTarget();
  const usesOffscreenPass = composer !== void 0 && composer.passes.filter((pass) => pass.enabled).length > 1;
  try {
    scene.traverse((obj) => {
      if (obj instanceof THREE2.Light) {
        if (obj.visible && !liveVisibleLights.has(obj)) {
          savedState.push({
            obj,
            visible: obj.visible,
            frustumCulled: obj.frustumCulled
          });
          obj.visible = false;
        }
        return;
      }
      if (obj instanceof THREE2.Camera) return;
      if (!obj.visible || obj.frustumCulled) {
        savedState.push({
          obj,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled
        });
        obj.visible = true;
        obj.frustumCulled = false;
      }
    });
    for (const tex of textures) renderer.initTexture(tex);
    if (usesOffscreenPass && composer) {
      renderer.setRenderTarget(composer.readBuffer);
    }
    await renderer.compileAsync(scene, camera);
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);
    if (composer) composer.render();
    else renderer.render(scene, camera);
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  } finally {
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);
    for (const entry of savedState) {
      entry.obj.visible = entry.visible;
      entry.obj.frustumCulled = entry.frustumCulled;
    }
  }
}

// src/ui/overlay.ts
function copyTextToClipboard(val) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(val).catch(() => {
    });
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = val;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } catch {
  }
  document.body.removeChild(ta);
}
function buildPlainTextResume() {
  const r = PROFILE.resume;
  const lines = [
    `${PROFILE.name.toUpperCase()}`,
    `${r.headline}`,
    `${PROFILE.availability} | ${PROFILE.location}`,
    `Website: ${PROFILE.contact.websiteUrl} | Email: ${PROFILE.contact.email} | WhatsApp: ${PROFILE.contact.whatsapp}`,
    "",
    "EXECUTIVE SUMMARY",
    "-----------------",
    r.summary,
    "",
    "CORE TECHNICAL COMPETENCIES",
    "---------------------------",
    ...r.coreSkills.map((s) => `\u2022 ${s.group}: ${s.items}`),
    "",
    "FEATURED ENGINEERING IMPACT",
    "---------------------------",
    ...r.experienceHighlights.flatMap((exp) => [
      `${exp.title} \u2014 ${exp.role}`,
      ...exp.bullets.map((b) => `  - ${b}`),
      ""
    ])
  ];
  return lines.join("\n");
}
function createOverlay(callbacks) {
  const loadingEl = document.getElementById("loading-screen");
  const navButtons = Array.from(document.querySelectorAll("[data-nav]"));
  const muteBtn = document.getElementById("btn-mute");
  const heroPanel = document.getElementById("zone-about");
  const techPanel = document.getElementById("zone-tech");
  const projectsPanel = document.getElementById("zone-projects");
  const contactPanel = document.getElementById("zone-contact");
  const tooltipEl = document.getElementById("node-tooltip");
  const modalBackdrop = document.getElementById("project-modal-backdrop");
  const modalContent = document.getElementById("project-modal-body");
  const resumeBackdrop = document.getElementById("resume-modal-backdrop");
  const resumeContent = document.getElementById("resume-modal-body");
  const toastEl = document.getElementById("toast-banner");
  const scrollHintEl = document.getElementById("scroll-hint");
  const projectsHintEl = document.getElementById("projects-hint-text");
  let toastTimer = null;
  let copyBtnTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("visible");
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove("visible");
    }, 2600);
  }
  navButtons.forEach((btn) => {
    btn.addEventListener("mouseenter", () => callbacks.onHoverUi());
    btn.addEventListener("click", () => {
      const sec = btn.dataset.nav;
      callbacks.onSelectSection(sec);
    });
  });
  muteBtn.addEventListener("mouseenter", () => callbacks.onHoverUi());
  muteBtn.addEventListener("click", () => callbacks.onToggleMute());
  const ctaResume = document.getElementById("cta-resume");
  const ctaCopyEmail = document.getElementById("cta-copy-email");
  const ctaTech = document.getElementById("cta-tech");
  const ctaProjects = document.getElementById("cta-projects");
  ctaResume?.addEventListener("mouseenter", () => callbacks.onHoverUi());
  ctaResume?.addEventListener("click", () => callbacks.onOpenResume());
  ctaCopyEmail?.addEventListener("mouseenter", () => callbacks.onHoverUi());
  ctaCopyEmail?.addEventListener("click", () => {
    callbacks.onClickUi();
    copyTextToClipboard(PROFILE.contact.email);
    showToast(`Email copied: ${PROFILE.contact.email}`);
    if (ctaCopyEmail) {
      ctaCopyEmail.textContent = "Email Copied \u2713";
      ctaCopyEmail.classList.add("copied");
      if (copyBtnTimer !== null) window.clearTimeout(copyBtnTimer);
      copyBtnTimer = window.setTimeout(() => {
        ctaCopyEmail.textContent = "Copy Email";
        ctaCopyEmail.classList.remove("copied");
      }, 2200);
    }
  });
  ctaTech?.addEventListener("mouseenter", () => callbacks.onHoverUi());
  ctaTech?.addEventListener("click", () => callbacks.onSelectSection("tech"));
  ctaProjects?.addEventListener("mouseenter", () => callbacks.onHoverUi());
  ctaProjects?.addEventListener("click", () => callbacks.onSelectSection("projects"));
  const contactResumeBtn = document.getElementById("btn-contact-resume");
  contactResumeBtn?.addEventListener("mouseenter", () => callbacks.onHoverUi());
  contactResumeBtn?.addEventListener("click", () => callbacks.onOpenResume());
  const catBar = document.getElementById("tech-category-bar");
  const catButtons = [];
  for (const cat of TECH_CATEGORIES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-pill" + (cat.id === "all" ? " active" : "");
    btn.dataset.cat = cat.id;
    btn.innerHTML = `<span class="cat-dot" style="background:${cat.color};box-shadow:0 0 8px ${cat.color}"></span>${cat.label}`;
    btn.addEventListener("mouseenter", () => callbacks.onHoverUi());
    btn.addEventListener("click", () => callbacks.onSelectCategory(cat.id));
    catBar.appendChild(btn);
    catButtons.push(btn);
  }
  const projBar = document.getElementById("projects-quick-bar");
  for (const proj of PROJECTS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "proj-pill";
    btn.innerHTML = `<span class="cat-dot" style="background:${proj.accentColor}"></span>${proj.shortTitle}`;
    btn.addEventListener("mouseenter", () => callbacks.onHoverUi());
    btn.addEventListener("click", () => callbacks.onSelectProject(proj.id));
    projBar.appendChild(btn);
  }
  const modalCloseBtn = document.getElementById("project-modal-close");
  modalCloseBtn.addEventListener("click", () => callbacks.onCloseProject());
  modalBackdrop.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) callbacks.onCloseProject();
  });
  const resumeCloseBtn = document.getElementById("resume-modal-close");
  resumeCloseBtn.addEventListener("click", () => callbacks.onCloseResume());
  resumeBackdrop.addEventListener("click", (e) => {
    if (e.target === resumeBackdrop) callbacks.onCloseResume();
  });
  function renderResumeModalContent() {
    const r = PROFILE.resume;
    resumeContent.innerHTML = `
      <div class="rm-header">
        <div class="availability-badge">
          <span class="avail-dot"></span>
          <span>${PROFILE.availability}</span>
        </div>
        <h2 class="rm-name">${PROFILE.name}</h2>
        <div class="rm-headline">${r.headline}</div>
        <div class="rm-contact-row">
          <span>${PROFILE.contact.website}</span>
          <span>\xB7</span>
          <span>${PROFILE.contact.email}</span>
          <span>\xB7</span>
          <span>${PROFILE.contact.whatsapp}</span>
        </div>
      </div>

      <div class="rm-section">
        <div class="pm-section-label">EXECUTIVE SUMMARY</div>
        <p class="rm-summary">${r.summary}</p>
      </div>

      <div class="rm-section">
        <div class="pm-section-label">CORE TECHNICAL COMPETENCIES</div>
        <div class="rm-skills-grid">
          ${r.coreSkills.map(
      (sk) => `
            <div class="rm-skill-card">
              <div class="rm-skill-group">${sk.group}</div>
              <div class="rm-skill-items">${sk.items}</div>
            </div>`
    ).join("")}
        </div>
      </div>

      <div class="rm-section">
        <div class="pm-section-label">FEATURED ENGINEERING IMPACT</div>
        <div class="rm-exp-list">
          ${r.experienceHighlights.map(
      (exp) => `
            <div class="rm-exp-item">
              <div class="rm-exp-top">
                <strong>${exp.title}</strong>
                <span>${exp.role}</span>
              </div>
              <ul class="pm-highlights rm-bullets">
                ${exp.bullets.map((b) => `<li>${b}</li>`).join("")}
              </ul>
            </div>`
    ).join("")}
        </div>
      </div>

      <div class="pm-actions rm-actions no-print">
        <button type="button" id="rm-btn-print" class="pm-btn pm-btn-primary">Print / Save PDF</button>
        <button type="button" id="rm-btn-download" class="pm-btn pm-btn-secondary">Download .TXT</button>
        <button type="button" id="rm-btn-copy-email" class="pm-btn pm-btn-secondary">Copy Email</button>
        <button type="button" id="rm-btn-contact" class="pm-btn pm-btn-secondary">Contact Now</button>
      </div>
    `;
    const printBtn = document.getElementById("rm-btn-print");
    const dlBtn = document.getElementById("rm-btn-download");
    const rmCopyBtn = document.getElementById("rm-btn-copy-email");
    const rmContactBtn = document.getElementById("rm-btn-contact");
    printBtn?.addEventListener("click", () => {
      callbacks.onClickUi();
      window.print();
    });
    dlBtn?.addEventListener("click", () => {
      callbacks.onClickUi();
      const blob = new Blob([buildPlainTextResume()], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "Salek_Masud_Parvez_Resume.txt";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1e3);
      showToast("Resume summary downloaded (.txt)");
    });
    rmCopyBtn?.addEventListener("click", () => {
      callbacks.onClickUi();
      copyTextToClipboard(PROFILE.contact.email);
      showToast(`Email copied: ${PROFILE.contact.email}`);
    });
    rmContactBtn?.addEventListener("click", () => {
      callbacks.onCloseResume();
      callbacks.onSelectSection("contact");
    });
  }
  renderResumeModalContent();
  const copyLinks = Array.from(document.querySelectorAll("[data-copy]"));
  copyLinks.forEach((el) => {
    el.addEventListener("mouseenter", () => callbacks.onHoverUi());
    const triggerCopy = () => {
      callbacks.onClickUi();
      const val = el.dataset.copy ?? "";
      copyTextToClipboard(val);
      showToast(`Copied to clipboard: ${val}`);
    };
    el.addEventListener("click", triggerCopy);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        triggerCopy();
      }
    });
  });
  const contactForm = document.getElementById("contact-form");
  const formSuccess = document.getElementById("contact-success");
  const resetFormBtn = document.getElementById("btn-reset-form");
  contactForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const nameInput = document.getElementById("field-name");
    const emailInput = document.getElementById("field-email");
    const msgInput = document.getElementById("field-message");
    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const message = msgInput.value.trim();
    if (!name || !email || !message) {
      showToast("Please fill in Name, Email, and Message.");
      return;
    }
    callbacks.onFormSubmit(name, email, message);
    contactForm.classList.add("hidden");
    formSuccess.classList.remove("hidden");
    const summaryEl = document.getElementById("success-sender-name");
    if (summaryEl) summaryEl.textContent = name;
  });
  resetFormBtn.addEventListener("click", () => {
    callbacks.onClickUi();
    contactForm.reset();
    formSuccess.classList.add("hidden");
    contactForm.classList.remove("hidden");
  });
  const isCoarse = window.matchMedia?.("(pointer: coarse)").matches;
  scrollHintEl.textContent = isCoarse ? "Tap nav \xB7 Drag to orbit \xB7 Tap 3D nodes & cards" : "Scroll or click nav \xB7 Move mouse for parallax \xB7 Hover nodes & click cards";
  if (projectsHintEl) {
    projectsHintEl.textContent = isCoarse ? "TAP ANY 3D CARD TO INSPECT" : "CLICK ANY 3D CARD TO INSPECT";
  }
  const heroAvail = document.getElementById("hero-availability");
  const heroName = document.getElementById("hero-name");
  const heroTagline = document.getElementById("hero-tagline");
  const heroBio = document.getElementById("hero-bio");
  const heroImpactStrip = document.getElementById("hero-impact-strip");
  if (heroAvail) heroAvail.textContent = PROFILE.availability;
  if (heroName) heroName.textContent = PROFILE.name;
  if (heroTagline) heroTagline.textContent = PROFILE.tagline;
  if (heroBio) heroBio.textContent = PROFILE.bio;
  if (heroImpactStrip) {
    heroImpactStrip.innerHTML = PROFILE.impactHighlights.map(
      (item) => `
        <div class="impact-chip">
          <span class="impact-val">${item.value}</span>
          <span class="impact-label">${item.label}</span>
        </div>`
    ).join("");
  }
  const techCountEl = document.getElementById("tech-node-count");
  if (techCountEl) techCountEl.textContent = `${TECH_NODES.length} ACTIVE NODES`;
  const sectionPanels = {
    about: heroPanel,
    tech: techPanel,
    projects: projectsPanel,
    contact: contactPanel
  };
  return {
    setReady() {
      loadingEl.setAttribute("data-gate", "ready");
      loadingEl.classList.add("fade-out");
      window.setTimeout(() => {
        loadingEl.style.display = "none";
      }, 450);
    },
    setSection(section) {
      navButtons.forEach((btn) => {
        const active = btn.dataset.nav === section;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-current", active ? "page" : "false");
      });
      for (const id of SECTION_ORDER) {
        sectionPanels[id].classList.toggle("active", id === section);
      }
      if (section !== "tech") {
        tooltipEl.classList.remove("visible");
      }
    },
    setCategory(cat) {
      catButtons.forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.cat === cat);
      });
    },
    showTooltip(node, screenX, screenY) {
      if (!node) {
        tooltipEl.classList.remove("visible");
        return;
      }
      const compactTouch = window.innerWidth < 820 || window.matchMedia?.("(pointer: coarse)").matches;
      tooltipEl.innerHTML = `
        <div class="tt-cat" style="color:${node.color}">${node.categoryLabel}</div>
        <div class="tt-title">${node.name}</div>
        <div class="tt-desc">${node.summary}</div>
      `;
      tooltipEl.style.borderColor = node.color;
      tooltipEl.classList.add("visible");
      const pad = 14;
      const w = Math.min(260, window.innerWidth - pad * 2);
      const h = tooltipEl.offsetHeight || 116;
      let targetX = screenX + 18;
      let targetY = screenY - 24;
      if (compactTouch) {
        targetX = screenX - w * 0.5;
        targetY = screenY - h - 24;
        if (targetY < 74) {
          targetY = Math.min(screenY + 24, window.innerHeight - h - 130);
        }
      }
      const maxY = compactTouch ? window.innerHeight - h - 120 : window.innerHeight - h - pad;
      const clampedX = Math.min(Math.max(targetX, pad), Math.max(pad, window.innerWidth - w - pad));
      const clampedY = Math.min(Math.max(targetY, 72), Math.max(72, maxY));
      tooltipEl.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;
    },
    openProjectModal(project) {
      modalContent.innerHTML = `
        <div class="pm-kicker" style="color:${project.accentColor}">${project.category}</div>
        <h2 class="pm-title">${project.title}</h2>
        <p class="pm-subtitle">${project.subtitle}</p>
        <div class="pm-role-row">
          <span class="pm-role-pill">ROLE: ${project.role}</span>
          <span class="pm-timeline-pill">${project.timeline}</span>
        </div>
        <p class="pm-summary">${project.summary}</p>
        <div class="pm-section-label">KEY IMPACT &amp; METRICS</div>
        <div class="pm-metrics">
          ${project.metrics.map(
        (m) => `
            <div class="pm-metric-box">
              <span class="pm-metric-label">${m.label}</span>
              <span class="pm-metric-val" style="color:${project.accentColor}">${m.value}</span>
            </div>`
      ).join("")}
        </div>
        <div class="pm-section-label">ROLE &amp; OUTCOMES</div>
        <ul class="pm-highlights pm-outcomes">
          ${project.outcomes.map((o) => `<li>${o}</li>`).join("")}
        </ul>
        <div class="pm-section-label">ARCHITECTURE HIGHLIGHTS</div>
        <ul class="pm-highlights">
          ${project.highlights.map((h) => `<li>${h}</li>`).join("")}
        </ul>
        <div class="pm-section-label">TECH STACK</div>
        <div class="pm-tags">
          ${project.tags.map((t) => `<span class="pm-tag">${t}</span>`).join("")}
        </div>
        <div class="pm-actions">
          <a class="pm-btn pm-btn-primary" href="${project.liveUrl}" target="_blank" rel="noopener noreferrer">
            Live Deployment \u2197
          </a>
          <a class="pm-btn pm-btn-secondary" href="${project.githubUrl}" target="_blank" rel="noopener noreferrer">
            GitHub Repository \u2197
          </a>
        </div>
      `;
      modalBackdrop.classList.add("open");
      modalBackdrop.setAttribute("aria-hidden", "false");
      document.getElementById("ui-overlay")?.classList.add("modal-hidden");
    },
    closeProjectModal() {
      modalBackdrop.classList.remove("open");
      modalBackdrop.setAttribute("aria-hidden", "true");
      if (!resumeBackdrop.classList.contains("open")) {
        document.getElementById("ui-overlay")?.classList.remove("modal-hidden");
      }
    },
    openResumeModal() {
      resumeBackdrop.classList.add("open");
      resumeBackdrop.setAttribute("aria-hidden", "false");
      document.getElementById("ui-overlay")?.classList.add("modal-hidden");
    },
    closeResumeModal() {
      resumeBackdrop.classList.remove("open");
      resumeBackdrop.setAttribute("aria-hidden", "true");
      if (!modalBackdrop.classList.contains("open")) {
        document.getElementById("ui-overlay")?.classList.remove("modal-hidden");
      }
    },
    setMuted(muted) {
      muteBtn.classList.toggle("muted", muted);
      muteBtn.setAttribute("aria-label", muted ? "Unmute ambient audio" : "Mute ambient audio");
      muteBtn.innerHTML = muted ? '<span class="audio-full">AUDIO OFF</span><span class="audio-short">OFF</span>' : '<span class="audio-full">AUDIO ON</span><span class="audio-short">ON</span>';
    },
    showToast
  };
}

// src/main.ts
async function bootstrap() {
  const canvas = document.getElementById("scene-canvas");
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }
  const renderer = new THREE3.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance"
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE3.SRGBColorSpace;
  renderer.toneMapping = THREE3.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  const camera = new THREE3.PerspectiveCamera(48, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 180);
  const audio = createAudio({
    bgmVolume: 0.24,
    sfxVolume: 0.45,
    muteStorageKey: "parvez_neural_muted",
    defaultSfxMinGapMs: 55
  });
  let audioStarted = false;
  audio.load({
    bgm: "assets/audio/ambient_neural.mp3",
    hover: "assets/audio/sfx_hover.wav",
    click: "assets/audio/sfx_click.wav",
    whoosh: "assets/audio/sfx_whoosh.wav",
    open: "assets/audio/sfx_open.wav",
    success: "assets/audio/sfx_success.wav"
  }).catch(() => {
  });
  function ensureAudioUnlocked() {
    audio.unlock();
    if (!audioStarted) {
      audioStarted = true;
      audio.playBgm("bgm", { loop: true, volume: 0.24, fadeMs: 900 });
    }
  }
  const state = {
    screen: "playing",
    section: "about",
    score: 0,
    lives: 1,
    player: { x: 0, y: 2.5, z: 8.6 },
    activeProject: null,
    resumeOpen: false,
    hoveredNode: null,
    activeCategory: "all",
    formSubmitted: false,
    muted: audio.isMuted(),
    ready: false,
    visitedSections: ["about"]
  };
  const world = await buildNeuralWorld(renderer);
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(world.scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE3.Vector2(Math.max(1, Math.floor(window.innerWidth / 2)), Math.max(1, Math.floor(window.innerHeight / 2))),
    0.34,
    0.45,
    0.88
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  const currentCamPos = new THREE3.Vector3();
  const desiredCamPos = new THREE3.Vector3();
  const currentLookAt = new THREE3.Vector3();
  const desiredLookAt = new THREE3.Vector3();
  const pointerNdc = new THREE3.Vector2(0, 0);
  const smoothPointer = new THREE3.Vector2(0, 0);
  const orbitOffset = new THREE3.Vector2(0, 0);
  const targetOrbitOffset = new THREE3.Vector2(0, 0);
  function getViewportMetrics() {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const aspect = w / h;
    const isPortrait = aspect < 0.92;
    const isCompactLandscape = h < 500 && aspect >= 1.2;
    const narrowT = THREE3.MathUtils.clamp((1.1 - aspect) / 0.65, 0, 1);
    return { aspect, isPortrait, isCompactLandscape, narrowT };
  }
  function applyZoneTarget(sec, snap = false) {
    const cfg = ZONE_CAMERAS[sec];
    const { isPortrait, isCompactLandscape, narrowT } = getViewportMetrics();
    const targetFov = THREE3.MathUtils.lerp(48, 62, narrowT);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov = targetFov;
      camera.updateProjectionMatrix();
    }
    const usePortraitFraming = isPortrait || window.innerWidth < 820 && !isCompactLandscape;
    const pos = usePortraitFraming ? cfg.mobilePosition : cfg.position;
    const tgt = usePortraitFraming ? cfg.mobileTarget : cfg.target;
    let zPullback = 0;
    if (narrowT > 0.01) {
      if (sec === "about") zPullback = narrowT * 1.4;
      else if (sec === "tech") zPullback = narrowT * 3.8;
      else if (sec === "projects") zPullback = narrowT * 5.2;
      else if (sec === "contact") zPullback = narrowT * 1.1;
    }
    desiredCamPos.set(pos[0], pos[1], pos[2] + zPullback);
    desiredLookAt.set(tgt[0], tgt[1], tgt[2]);
    targetOrbitOffset.set(0, 0);
    if (snap) {
      currentCamPos.copy(desiredCamPos);
      currentLookAt.copy(desiredLookAt);
      camera.position.copy(currentCamPos);
      camera.lookAt(currentLookAt);
    }
  }
  applyZoneTarget("about", true);
  const overlay = createOverlay({
    onSelectSection(sec) {
      ensureAudioUnlocked();
      goToSection(sec);
    },
    onSelectCategory(cat) {
      ensureAudioUnlocked();
      audio.playSfx("click", { volume: 0.4 });
      setCategoryFilter(cat);
    },
    onSelectProject(projectId) {
      ensureAudioUnlocked();
      openProject(projectId);
    },
    onCloseProject() {
      audio.playSfx("click", { volume: 0.35 });
      closeProject();
    },
    onOpenResume() {
      ensureAudioUnlocked();
      openResume();
    },
    onCloseResume() {
      audio.playSfx("click", { volume: 0.35 });
      closeResume();
    },
    onToggleMute() {
      ensureAudioUnlocked();
      audio.toggleMute();
      state.muted = audio.isMuted();
      overlay.setMuted(state.muted);
    },
    onFormSubmit(_name, _email, _message) {
      ensureAudioUnlocked();
      audio.playSfx("success", { volume: 0.55 });
      state.formSubmitted = true;
      state.score += 50;
      world.setContactPulseBoost(1.6);
    },
    onHoverUi() {
      if (audioStarted) audio.playSfx("hover", { volume: 0.22, jitter: 0.06 });
    },
    onClickUi() {
      ensureAudioUnlocked();
      audio.playSfx("click", { volume: 0.38 });
    }
  });
  overlay.setMuted(state.muted);
  overlay.setSection("about");
  function goToSection(sec) {
    if (state.section !== sec) {
      audio.playSfx("whoosh", { volume: 0.42 });
    } else {
      audio.playSfx("click", { volume: 0.3 });
    }
    state.section = sec;
    if (!state.visitedSections.includes(sec)) {
      state.visitedSections.push(sec);
      state.score += 25;
    }
    applyZoneTarget(sec, false);
    overlay.setSection(sec);
    if (state.activeProject) closeProject();
    if (state.resumeOpen) closeResume();
  }
  function setCategoryFilter(cat) {
    state.activeCategory = cat;
    overlay.setCategory(cat);
  }
  function openProject(projectId) {
    const proj = PROJECTS.find((p) => p.id === projectId);
    if (!proj) return;
    if (state.resumeOpen) closeResume();
    state.activeProject = proj.id;
    state.score += 15;
    audio.playSfx("open", { volume: 0.48 });
    overlay.openProjectModal(proj);
  }
  function closeProject() {
    state.activeProject = null;
    overlay.closeProjectModal();
  }
  function openResume() {
    if (state.activeProject) closeProject();
    state.resumeOpen = true;
    audio.playSfx("open", { volume: 0.42 });
    overlay.openResumeModal();
  }
  function closeResume() {
    state.resumeOpen = false;
    overlay.closeResumeModal();
  }
  await warmupShaders({
    renderer,
    scene: world.scene,
    camera,
    composer,
    textures: world.textures
  });
  state.ready = true;
  overlay.setReady();
  const raycaster = new THREE3.Raycaster();
  let lastHoveredKey = null;
  let lastPointerClient = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 };
  let activePointerId = null;
  let isDragging = false;
  let dragOrigin = { x: 0, y: 0 };
  let dragLast = { x: 0, y: 0 };
  let dragMoved = false;
  function isModalOpen() {
    return state.activeProject !== null || state.resumeOpen;
  }
  function updatePointerCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    pointerNdc.x = (clientX - rect.left) / Math.max(1, rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    lastPointerClient = { x: clientX, y: clientY };
  }
  function performRaycast() {
    if (isModalOpen()) return null;
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(world.interactiveMeshes, false);
    if (hits.length === 0) return null;
    const ud = hits[0].object.userData;
    if (ud.kind && ud.id) return { kind: ud.kind, id: ud.id };
    return null;
  }
  canvas.addEventListener("pointerdown", (e) => {
    if (isModalOpen()) return;
    if (activePointerId !== null) return;
    ensureAudioUnlocked();
    activePointerId = e.pointerId;
    updatePointerCoords(e.clientX, e.clientY);
    isDragging = true;
    dragMoved = false;
    dragOrigin = { x: e.clientX, y: e.clientY };
    dragLast = { x: e.clientX, y: e.clientY };
    canvas.style.cursor = "grabbing";
  });
  canvas.addEventListener("pointermove", (e) => {
    if (isModalOpen()) return;
    if (isDragging) {
      if (e.pointerId !== activePointerId) return;
      updatePointerCoords(e.clientX, e.clientY);
      const totalDist = Math.hypot(e.clientX - dragOrigin.x, e.clientY - dragOrigin.y);
      const threshold = e.pointerType === "touch" ? 12 : 6;
      if (totalDist > threshold) dragMoved = true;
      const dx = e.clientX - dragLast.x;
      const dy = e.clientY - dragLast.y;
      const sensX = e.pointerType === "touch" ? 95e-4 : 8e-3;
      const sensY = e.pointerType === "touch" ? 7e-3 : 6e-3;
      targetOrbitOffset.x = THREE3.MathUtils.clamp(targetOrbitOffset.x - dx * sensX, -2.4, 2.4);
      targetOrbitOffset.y = THREE3.MathUtils.clamp(targetOrbitOffset.y + dy * sensY, -1.2, 1.5);
      dragLast = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.pointerType === "touch") return;
    updatePointerCoords(e.clientX, e.clientY);
    const hit = performRaycast();
    const key = hit ? `${hit.kind}:${hit.id}` : null;
    if (key !== lastHoveredKey) {
      lastHoveredKey = key;
      state.hoveredNode = key;
      if (key && audioStarted) {
        audio.playSfx("hover", { volume: 0.28, jitter: 0.05 });
      }
    }
    canvas.style.cursor = hit ? "pointer" : "grab";
    if (hit && hit.kind === "tech") {
      const node = TECH_NODES.find((n) => n.id === hit.id) ?? null;
      overlay.showTooltip(node, lastPointerClient.x, lastPointerClient.y);
    } else {
      overlay.showTooltip(null, 0, 0);
    }
  });
  function finishPointerGesture(e, cancelled) {
    if (!isDragging || e.pointerId !== activePointerId) return;
    isDragging = false;
    activePointerId = null;
    canvas.style.cursor = lastHoveredKey ? "pointer" : "grab";
    if (cancelled || dragMoved || isModalOpen()) return;
    updatePointerCoords(e.clientX, e.clientY);
    const hit = performRaycast();
    if (hit) {
      if (hit.kind === "project") {
        if (e.pointerType === "touch") navigator.vibrate?.(12);
        openProject(hit.id);
      } else if (hit.kind === "tech") {
        const node = TECH_NODES.find((n) => n.id === hit.id) ?? null;
        if (node) {
          lastHoveredKey = `tech:${node.id}`;
          state.hoveredNode = lastHoveredKey;
          audio.playSfx("click", { volume: 0.35 });
          if (e.pointerType === "touch") navigator.vibrate?.(10);
          overlay.showTooltip(node, lastPointerClient.x, lastPointerClient.y);
        }
      }
    } else if (e.pointerType === "touch" || lastHoveredKey?.startsWith("tech:")) {
      lastHoveredKey = null;
      state.hoveredNode = null;
      overlay.showTooltip(null, 0, 0);
    }
  }
  window.addEventListener("pointerup", (e) => finishPointerGesture(e, false));
  window.addEventListener("pointercancel", (e) => finishPointerGesture(e, true));
  let lastWheelTime = 0;
  window.addEventListener(
    "wheel",
    (e) => {
      if (isModalOpen()) return;
      const target = e.target;
      if (target && target.closest(".scrollable-panel")) return;
      const now = performance.now();
      if (now - lastWheelTime < 550) return;
      if (Math.abs(e.deltaY) < 18) return;
      ensureAudioUnlocked();
      lastWheelTime = now;
      const idx = SECTION_ORDER.indexOf(state.section);
      const nextIdx = e.deltaY > 0 ? Math.min(SECTION_ORDER.length - 1, idx + 1) : Math.max(0, idx - 1);
      if (nextIdx !== idx) {
        goToSection(SECTION_ORDER[nextIdx]);
      }
    },
    { passive: true }
  );
  window.addEventListener("keydown", (e) => {
    const activeTag = (document.activeElement?.tagName ?? "").toLowerCase();
    const typing = activeTag === "input" || activeTag === "textarea";
    if (e.key === "Escape") {
      if (state.activeProject) {
        closeProject();
        return;
      }
      if (state.resumeOpen) {
        closeResume();
        return;
      }
    }
    if (typing || isModalOpen()) return;
    if (e.key === "1") goToSection("about");
    else if (e.key === "2") goToSection("tech");
    else if (e.key === "3") goToSection("projects");
    else if (e.key === "4") goToSection("contact");
    else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      const idx = SECTION_ORDER.indexOf(state.section);
      if (idx < SECTION_ORDER.length - 1) goToSection(SECTION_ORDER[idx + 1]);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      const idx = SECTION_ORDER.indexOf(state.section);
      if (idx > 0) goToSection(SECTION_ORDER[idx - 1]);
    }
  });
  function handleResize() {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    camera.aspect = w / h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloomPass.resolution.set(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
    applyZoneTarget(state.section, false);
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", handleResize);
  window.addEventListener("orientationchange", () => {
    window.setTimeout(handleResize, 120);
  });
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
  });
  let paused = false;
  document.addEventListener("visibilitychange", () => {
    paused = document.hidden;
  });
  let elapsed = 0;
  function step(dt) {
    elapsed += dt;
    smoothPointer.lerp(pointerNdc, Math.min(1, dt * 6));
    orbitOffset.lerp(targetOrbitOffset, Math.min(1, dt * 5));
    const lerpFactor = 1 - Math.exp(-4.2 * dt);
    currentCamPos.lerp(desiredCamPos, lerpFactor);
    currentLookAt.lerp(desiredLookAt, lerpFactor);
    const parallaxX = smoothPointer.x * 0.45 + orbitOffset.x;
    const parallaxY = smoothPointer.y * 0.26 + orbitOffset.y;
    camera.position.set(
      currentCamPos.x + parallaxX,
      Math.max(0.85, currentCamPos.y + parallaxY),
      currentCamPos.z
    );
    camera.lookAt(currentLookAt);
    state.player.x = Number(camera.position.x.toFixed(2));
    state.player.y = Number(camera.position.y.toFixed(2));
    state.player.z = Number(camera.position.z.toFixed(2));
    world.update(dt, elapsed, smoothPointer, state.activeCategory, lastHoveredKey);
  }
  window.game = {
    state,
    sim(seconds) {
      const steps = Math.max(1, Math.round(seconds * 60));
      const dt = seconds / steps;
      for (let i = 0; i < steps; i++) step(dt);
    },
    goToSection,
    openProject,
    closeProject,
    openResume,
    closeResume,
    setCategoryFilter,
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    }
  };
  const timer = new THREE3.Timer();
  function animate(time) {
    requestAnimationFrame(animate);
    timer.update(time);
    if (paused) return;
    const dt = Math.min(timer.getDelta(), 0.05);
    step(dt);
    composer.render();
  }
  requestAnimationFrame(animate);
}
bootstrap().catch((err) => {
  console.error("Failed to bootstrap Parvez Neural Workspace:", err);
});
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL21haW4udHMiLCAiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9kYXRhLnRzIiwgIi4uL3NyYy9zY2VuZS9uZXVyYWxXb3JsZC50cyIsICIuLi9zcmMvc2hhZGVyV2FybXVwLnRzIiwgIi4uL3NyYy91aS9vdmVybGF5LnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgKiBhcyBUSFJFRSBmcm9tICd0aHJlZSc7XG5pbXBvcnQgeyBFZmZlY3RDb21wb3NlciB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9FZmZlY3RDb21wb3Nlci5qcyc7XG5pbXBvcnQgeyBSZW5kZXJQYXNzIH0gZnJvbSAndGhyZWUvYWRkb25zL3Bvc3Rwcm9jZXNzaW5nL1JlbmRlclBhc3MuanMnO1xuaW1wb3J0IHsgVW5yZWFsQmxvb21QYXNzIH0gZnJvbSAndGhyZWUvYWRkb25zL3Bvc3Rwcm9jZXNzaW5nL1VucmVhbEJsb29tUGFzcy5qcyc7XG5pbXBvcnQgeyBPdXRwdXRQYXNzIH0gZnJvbSAndGhyZWUvYWRkb25zL3Bvc3Rwcm9jZXNzaW5nL091dHB1dFBhc3MuanMnO1xuaW1wb3J0IHsgY3JlYXRlQXVkaW8gfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvJztcbmltcG9ydCB7IFBST0pFQ1RTLCBTRUNUSU9OX09SREVSLCBURUNIX05PREVTLCBaT05FX0NBTUVSQVMgfSBmcm9tICcuL2RhdGEnO1xuaW1wb3J0IHsgYnVpbGROZXVyYWxXb3JsZCB9IGZyb20gJy4vc2NlbmUvbmV1cmFsV29ybGQnO1xuaW1wb3J0IHsgd2FybXVwU2hhZGVycyB9IGZyb20gJy4vc2hhZGVyV2FybXVwJztcbmltcG9ydCB7IGNyZWF0ZU92ZXJsYXkgfSBmcm9tICcuL3VpL292ZXJsYXknO1xuaW1wb3J0IHR5cGUgeyBQb3J0Zm9saW9TdGF0ZSwgU2VjdGlvbklkLCBUZWNoQ2F0ZWdvcnkgfSBmcm9tICcuL3R5cGVzJztcblxuYXN5bmMgZnVuY3Rpb24gYm9vdHN0cmFwKCk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBjYW52YXMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnc2NlbmUtY2FudmFzJykgYXMgSFRNTENhbnZhc0VsZW1lbnQ7XG5cbiAgLy8gV2FpdCBmb3IgYnVuZGxlZCBvZmZsaW5lIGZvbnRzIHNvIGNhbnZhcyB0ZXh0dXJlcyByZW5kZXIgd2l0aCBDaGFrcmEgUGV0Y2ggJiBTcGFjZSBNb25vXG4gIGlmIChkb2N1bWVudC5mb250cz8ucmVhZHkpIHtcbiAgICBhd2FpdCBkb2N1bWVudC5mb250cy5yZWFkeTtcbiAgfVxuXG4gIC8vIFJlbmRlcmVyIHNldHVwIChEUFIgY2FwcGVkIGF0IDEuNSBmb3Igc21vb3RoIDYwZnBzIHdpdGggYmxvb20gb24gZGVza3RvcCAmIEFuZHJvaWQgbW9iaWxlKVxuICBjb25zdCByZW5kZXJlciA9IG5ldyBUSFJFRS5XZWJHTFJlbmRlcmVyKHtcbiAgICBjYW52YXMsXG4gICAgYW50aWFsaWFzOiB0cnVlLFxuICAgIHBvd2VyUHJlZmVyZW5jZTogJ2hpZ2gtcGVyZm9ybWFuY2UnLFxuICB9KTtcbiAgcmVuZGVyZXIuc2V0UGl4ZWxSYXRpbyhNYXRoLm1pbih3aW5kb3cuZGV2aWNlUGl4ZWxSYXRpbyB8fCAxLCAxLjUpKTtcbiAgcmVuZGVyZXIuc2V0U2l6ZSh3aW5kb3cuaW5uZXJXaWR0aCwgd2luZG93LmlubmVySGVpZ2h0LCBmYWxzZSk7XG4gIHJlbmRlcmVyLm91dHB1dENvbG9yU3BhY2UgPSBUSFJFRS5TUkdCQ29sb3JTcGFjZTtcbiAgcmVuZGVyZXIudG9uZU1hcHBpbmcgPSBUSFJFRS5BQ0VTRmlsbWljVG9uZU1hcHBpbmc7XG4gIHJlbmRlcmVyLnRvbmVNYXBwaW5nRXhwb3N1cmUgPSAxLjA4O1xuXG4gIGNvbnN0IGNhbWVyYSA9IG5ldyBUSFJFRS5QZXJzcGVjdGl2ZUNhbWVyYSg0OCwgd2luZG93LmlubmVyV2lkdGggLyBNYXRoLm1heCgxLCB3aW5kb3cuaW5uZXJIZWlnaHQpLCAwLjEsIDE4MCk7XG5cbiAgLy8gQXVkaW8gc3lzdGVtICh1bmxvY2tzIGNsZWFubHkgb24gZmlyc3QgcG9pbnRlci9rZXkgZ2VzdHVyZSlcbiAgY29uc3QgYXVkaW8gPSBjcmVhdGVBdWRpbyh7XG4gICAgYmdtVm9sdW1lOiAwLjI0LFxuICAgIHNmeFZvbHVtZTogMC40NSxcbiAgICBtdXRlU3RvcmFnZUtleTogJ3BhcnZlel9uZXVyYWxfbXV0ZWQnLFxuICAgIGRlZmF1bHRTZnhNaW5HYXBNczogNTUsXG4gIH0pO1xuICBsZXQgYXVkaW9TdGFydGVkID0gZmFsc2U7XG4gIGF1ZGlvXG4gICAgLmxvYWQoe1xuICAgICAgYmdtOiAnYXNzZXRzL2F1ZGlvL2FtYmllbnRfbmV1cmFsLm1wMycsXG4gICAgICBob3ZlcjogJ2Fzc2V0cy9hdWRpby9zZnhfaG92ZXIud2F2JyxcbiAgICAgIGNsaWNrOiAnYXNzZXRzL2F1ZGlvL3NmeF9jbGljay53YXYnLFxuICAgICAgd2hvb3NoOiAnYXNzZXRzL2F1ZGlvL3NmeF93aG9vc2gud2F2JyxcbiAgICAgIG9wZW46ICdhc3NldHMvYXVkaW8vc2Z4X29wZW4ud2F2JyxcbiAgICAgIHN1Y2Nlc3M6ICdhc3NldHMvYXVkaW8vc2Z4X3N1Y2Nlc3Mud2F2JyxcbiAgICB9KVxuICAgIC5jYXRjaCgoKSA9PiB7fSk7XG5cbiAgZnVuY3Rpb24gZW5zdXJlQXVkaW9VbmxvY2tlZCgpOiB2b2lkIHtcbiAgICBhdWRpby51bmxvY2soKTtcbiAgICBpZiAoIWF1ZGlvU3RhcnRlZCkge1xuICAgICAgYXVkaW9TdGFydGVkID0gdHJ1ZTtcbiAgICAgIGF1ZGlvLnBsYXlCZ20oJ2JnbScsIHsgbG9vcDogdHJ1ZSwgdm9sdW1lOiAwLjI0LCBmYWRlTXM6IDkwMCB9KTtcbiAgICB9XG4gIH1cblxuICAvLyBQb3J0Zm9saW8gc3RhdGUgZXhwb3NlZCBvbiB3aW5kb3cuZ2FtZVxuICBjb25zdCBzdGF0ZTogUG9ydGZvbGlvU3RhdGUgPSB7XG4gICAgc2NyZWVuOiAncGxheWluZycsXG4gICAgc2VjdGlvbjogJ2Fib3V0JyxcbiAgICBzY29yZTogMCxcbiAgICBsaXZlczogMSxcbiAgICBwbGF5ZXI6IHsgeDogMCwgeTogMi41LCB6OiA4LjYgfSxcbiAgICBhY3RpdmVQcm9qZWN0OiBudWxsLFxuICAgIHJlc3VtZU9wZW46IGZhbHNlLFxuICAgIGhvdmVyZWROb2RlOiBudWxsLFxuICAgIGFjdGl2ZUNhdGVnb3J5OiAnYWxsJyxcbiAgICBmb3JtU3VibWl0dGVkOiBmYWxzZSxcbiAgICBtdXRlZDogYXVkaW8uaXNNdXRlZCgpLFxuICAgIHJlYWR5OiBmYWxzZSxcbiAgICB2aXNpdGVkU2VjdGlvbnM6IFsnYWJvdXQnXSxcbiAgfTtcblxuICAvLyBCdWlsZCAzRCBOZXVyYWwgV29ybGRcbiAgY29uc3Qgd29ybGQgPSBhd2FpdCBidWlsZE5ldXJhbFdvcmxkKHJlbmRlcmVyKTtcblxuICAvLyBFZmZlY3RDb21wb3NlciB3aXRoIGRpc2NpcGxpbmVkIGhhbGYtcmVzIHNlbGVjdGl2ZSBibG9vbVxuICBjb25zdCBjb21wb3NlciA9IG5ldyBFZmZlY3RDb21wb3NlcihyZW5kZXJlcik7XG4gIGNvbXBvc2VyLmFkZFBhc3MobmV3IFJlbmRlclBhc3Mod29ybGQuc2NlbmUsIGNhbWVyYSkpO1xuICBjb25zdCBibG9vbVBhc3MgPSBuZXcgVW5yZWFsQmxvb21QYXNzKFxuICAgIG5ldyBUSFJFRS5WZWN0b3IyKE1hdGgubWF4KDEsIE1hdGguZmxvb3Iod2luZG93LmlubmVyV2lkdGggLyAyKSksIE1hdGgubWF4KDEsIE1hdGguZmxvb3Iod2luZG93LmlubmVySGVpZ2h0IC8gMikpKSxcbiAgICAwLjM0LFxuICAgIDAuNDUsXG4gICAgMC44OFxuICApO1xuICBjb21wb3Nlci5hZGRQYXNzKGJsb29tUGFzcyk7XG4gIGNvbXBvc2VyLmFkZFBhc3MobmV3IE91dHB1dFBhc3MoKSk7XG5cbiAgLy8gQ2FtZXJhIHN0YXRlICYgc21vb3RoIGludGVycG9sYXRpb24gdmVjdG9yc1xuICBjb25zdCBjdXJyZW50Q2FtUG9zID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgY29uc3QgZGVzaXJlZENhbVBvcyA9IG5ldyBUSFJFRS5WZWN0b3IzKCk7XG4gIGNvbnN0IGN1cnJlbnRMb29rQXQgPSBuZXcgVEhSRUUuVmVjdG9yMygpO1xuICBjb25zdCBkZXNpcmVkTG9va0F0ID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgY29uc3QgcG9pbnRlck5kYyA9IG5ldyBUSFJFRS5WZWN0b3IyKDAsIDApO1xuICBjb25zdCBzbW9vdGhQb2ludGVyID0gbmV3IFRIUkVFLlZlY3RvcjIoMCwgMCk7XG4gIGNvbnN0IG9yYml0T2Zmc2V0ID0gbmV3IFRIUkVFLlZlY3RvcjIoMCwgMCk7XG4gIGNvbnN0IHRhcmdldE9yYml0T2Zmc2V0ID0gbmV3IFRIUkVFLlZlY3RvcjIoMCwgMCk7XG5cbiAgZnVuY3Rpb24gZ2V0Vmlld3BvcnRNZXRyaWNzKCk6IHsgYXNwZWN0OiBudW1iZXI7IGlzUG9ydHJhaXQ6IGJvb2xlYW47IGlzQ29tcGFjdExhbmRzY2FwZTogYm9vbGVhbjsgbmFycm93VDogbnVtYmVyIH0ge1xuICAgIGNvbnN0IHcgPSB3aW5kb3cuaW5uZXJXaWR0aDtcbiAgICBjb25zdCBoID0gTWF0aC5tYXgoMSwgd2luZG93LmlubmVySGVpZ2h0KTtcbiAgICBjb25zdCBhc3BlY3QgPSB3IC8gaDtcbiAgICBjb25zdCBpc1BvcnRyYWl0ID0gYXNwZWN0IDwgMC45MjtcbiAgICBjb25zdCBpc0NvbXBhY3RMYW5kc2NhcGUgPSBoIDwgNTAwICYmIGFzcGVjdCA+PSAxLjI7XG4gICAgLy8gMCBvbiBkZXNrdG9wL2xhbmRzY2FwZSAoPj0gMS4xKSwgc21vb3RobHkgcmFtcHMgdG8gMS4wIG9uIG5hcnJvdyBBbmRyb2lkIHBvcnRyYWl0ICh+MC40NSlcbiAgICBjb25zdCBuYXJyb3dUID0gVEhSRUUuTWF0aFV0aWxzLmNsYW1wKCgxLjEgLSBhc3BlY3QpIC8gMC42NSwgMCwgMSk7XG4gICAgcmV0dXJuIHsgYXNwZWN0LCBpc1BvcnRyYWl0LCBpc0NvbXBhY3RMYW5kc2NhcGUsIG5hcnJvd1QgfTtcbiAgfVxuXG4gIGZ1bmN0aW9uIGFwcGx5Wm9uZVRhcmdldChzZWM6IFNlY3Rpb25JZCwgc25hcCA9IGZhbHNlKTogdm9pZCB7XG4gICAgY29uc3QgY2ZnID0gWk9ORV9DQU1FUkFTW3NlY107XG4gICAgY29uc3QgeyBpc1BvcnRyYWl0LCBpc0NvbXBhY3RMYW5kc2NhcGUsIG5hcnJvd1QgfSA9IGdldFZpZXdwb3J0TWV0cmljcygpO1xuXG4gICAgLy8gQWRhcHQgdmVydGljYWwgRk9WIGZvciBuYXJyb3cgcG9ydHJhaXQgcGhvbmVzIHNvIDNEIGxhbmRtYXJrcyBzdGF5IGNsZWFubHkgZnJhbWVkXG4gICAgY29uc3QgdGFyZ2V0Rm92ID0gVEhSRUUuTWF0aFV0aWxzLmxlcnAoNDgsIDYyLCBuYXJyb3dUKTtcbiAgICBpZiAoTWF0aC5hYnMoY2FtZXJhLmZvdiAtIHRhcmdldEZvdikgPiAwLjA1KSB7XG4gICAgICBjYW1lcmEuZm92ID0gdGFyZ2V0Rm92O1xuICAgICAgY2FtZXJhLnVwZGF0ZVByb2plY3Rpb25NYXRyaXgoKTtcbiAgICB9XG5cbiAgICAvLyBVc2UgbW9iaWxlIGZyYW1pbmcgb24gcG9ydHJhaXQgcGhvbmVzOyBvbiBjb21wYWN0IGxhbmRzY2FwZSBwaG9uZXMga2VlcCBsZWZ0LXNpZGUgSGVybyBmcmFtaW5nXG4gICAgY29uc3QgdXNlUG9ydHJhaXRGcmFtaW5nID0gaXNQb3J0cmFpdCB8fCAod2luZG93LmlubmVyV2lkdGggPCA4MjAgJiYgIWlzQ29tcGFjdExhbmRzY2FwZSk7XG4gICAgY29uc3QgcG9zID0gdXNlUG9ydHJhaXRGcmFtaW5nID8gY2ZnLm1vYmlsZVBvc2l0aW9uIDogY2ZnLnBvc2l0aW9uO1xuICAgIGNvbnN0IHRndCA9IHVzZVBvcnRyYWl0RnJhbWluZyA/IGNmZy5tb2JpbGVUYXJnZXQgOiBjZmcudGFyZ2V0O1xuXG4gICAgLy8gUHVsbCBjYW1lcmEgYmFjayBwcm9wb3J0aW9uYWxseSBvbiBuYXJyb3cgYXNwZWN0IHJhdGlvcyBzbyBUZWNoIGNsdXN0ZXIgJiBQcm9qZWN0IGNhcmRzIGZpdCBjbGVhbmx5XG4gICAgbGV0IHpQdWxsYmFjayA9IDA7XG4gICAgaWYgKG5hcnJvd1QgPiAwLjAxKSB7XG4gICAgICBpZiAoc2VjID09PSAnYWJvdXQnKSB6UHVsbGJhY2sgPSBuYXJyb3dUICogMS40O1xuICAgICAgZWxzZSBpZiAoc2VjID09PSAndGVjaCcpIHpQdWxsYmFjayA9IG5hcnJvd1QgKiAzLjg7XG4gICAgICBlbHNlIGlmIChzZWMgPT09ICdwcm9qZWN0cycpIHpQdWxsYmFjayA9IG5hcnJvd1QgKiA1LjI7XG4gICAgICBlbHNlIGlmIChzZWMgPT09ICdjb250YWN0JykgelB1bGxiYWNrID0gbmFycm93VCAqIDEuMTtcbiAgICB9XG5cbiAgICBkZXNpcmVkQ2FtUG9zLnNldChwb3NbMF0sIHBvc1sxXSwgcG9zWzJdICsgelB1bGxiYWNrKTtcbiAgICBkZXNpcmVkTG9va0F0LnNldCh0Z3RbMF0sIHRndFsxXSwgdGd0WzJdKTtcbiAgICB0YXJnZXRPcmJpdE9mZnNldC5zZXQoMCwgMCk7XG5cbiAgICBpZiAoc25hcCkge1xuICAgICAgY3VycmVudENhbVBvcy5jb3B5KGRlc2lyZWRDYW1Qb3MpO1xuICAgICAgY3VycmVudExvb2tBdC5jb3B5KGRlc2lyZWRMb29rQXQpO1xuICAgICAgY2FtZXJhLnBvc2l0aW9uLmNvcHkoY3VycmVudENhbVBvcyk7XG4gICAgICBjYW1lcmEubG9va0F0KGN1cnJlbnRMb29rQXQpO1xuICAgIH1cbiAgfVxuXG4gIGFwcGx5Wm9uZVRhcmdldCgnYWJvdXQnLCB0cnVlKTtcblxuICAvLyBPdmVybGF5IFVJXG4gIGNvbnN0IG92ZXJsYXkgPSBjcmVhdGVPdmVybGF5KHtcbiAgICBvblNlbGVjdFNlY3Rpb24oc2VjKSB7XG4gICAgICBlbnN1cmVBdWRpb1VubG9ja2VkKCk7XG4gICAgICBnb1RvU2VjdGlvbihzZWMpO1xuICAgIH0sXG4gICAgb25TZWxlY3RDYXRlZ29yeShjYXQpIHtcbiAgICAgIGVuc3VyZUF1ZGlvVW5sb2NrZWQoKTtcbiAgICAgIGF1ZGlvLnBsYXlTZngoJ2NsaWNrJywgeyB2b2x1bWU6IDAuNCB9KTtcbiAgICAgIHNldENhdGVnb3J5RmlsdGVyKGNhdCk7XG4gICAgfSxcbiAgICBvblNlbGVjdFByb2plY3QocHJvamVjdElkKSB7XG4gICAgICBlbnN1cmVBdWRpb1VubG9ja2VkKCk7XG4gICAgICBvcGVuUHJvamVjdChwcm9qZWN0SWQpO1xuICAgIH0sXG4gICAgb25DbG9zZVByb2plY3QoKSB7XG4gICAgICBhdWRpby5wbGF5U2Z4KCdjbGljaycsIHsgdm9sdW1lOiAwLjM1IH0pO1xuICAgICAgY2xvc2VQcm9qZWN0KCk7XG4gICAgfSxcbiAgICBvbk9wZW5SZXN1bWUoKSB7XG4gICAgICBlbnN1cmVBdWRpb1VubG9ja2VkKCk7XG4gICAgICBvcGVuUmVzdW1lKCk7XG4gICAgfSxcbiAgICBvbkNsb3NlUmVzdW1lKCkge1xuICAgICAgYXVkaW8ucGxheVNmeCgnY2xpY2snLCB7IHZvbHVtZTogMC4zNSB9KTtcbiAgICAgIGNsb3NlUmVzdW1lKCk7XG4gICAgfSxcbiAgICBvblRvZ2dsZU11dGUoKSB7XG4gICAgICBlbnN1cmVBdWRpb1VubG9ja2VkKCk7XG4gICAgICBhdWRpby50b2dnbGVNdXRlKCk7XG4gICAgICBzdGF0ZS5tdXRlZCA9IGF1ZGlvLmlzTXV0ZWQoKTtcbiAgICAgIG92ZXJsYXkuc2V0TXV0ZWQoc3RhdGUubXV0ZWQpO1xuICAgIH0sXG4gICAgb25Gb3JtU3VibWl0KF9uYW1lLCBfZW1haWwsIF9tZXNzYWdlKSB7XG4gICAgICBlbnN1cmVBdWRpb1VubG9ja2VkKCk7XG4gICAgICBhdWRpby5wbGF5U2Z4KCdzdWNjZXNzJywgeyB2b2x1bWU6IDAuNTUgfSk7XG4gICAgICBzdGF0ZS5mb3JtU3VibWl0dGVkID0gdHJ1ZTtcbiAgICAgIHN0YXRlLnNjb3JlICs9IDUwO1xuICAgICAgd29ybGQuc2V0Q29udGFjdFB1bHNlQm9vc3QoMS42KTtcbiAgICB9LFxuICAgIG9uSG92ZXJVaSgpIHtcbiAgICAgIGlmIChhdWRpb1N0YXJ0ZWQpIGF1ZGlvLnBsYXlTZngoJ2hvdmVyJywgeyB2b2x1bWU6IDAuMjIsIGppdHRlcjogMC4wNiB9KTtcbiAgICB9LFxuICAgIG9uQ2xpY2tVaSgpIHtcbiAgICAgIGVuc3VyZUF1ZGlvVW5sb2NrZWQoKTtcbiAgICAgIGF1ZGlvLnBsYXlTZngoJ2NsaWNrJywgeyB2b2x1bWU6IDAuMzggfSk7XG4gICAgfSxcbiAgfSk7XG5cbiAgb3ZlcmxheS5zZXRNdXRlZChzdGF0ZS5tdXRlZCk7XG4gIG92ZXJsYXkuc2V0U2VjdGlvbignYWJvdXQnKTtcblxuICBmdW5jdGlvbiBnb1RvU2VjdGlvbihzZWM6IFNlY3Rpb25JZCk6IHZvaWQge1xuICAgIGlmIChzdGF0ZS5zZWN0aW9uICE9PSBzZWMpIHtcbiAgICAgIGF1ZGlvLnBsYXlTZngoJ3dob29zaCcsIHsgdm9sdW1lOiAwLjQyIH0pO1xuICAgIH0gZWxzZSB7XG4gICAgICBhdWRpby5wbGF5U2Z4KCdjbGljaycsIHsgdm9sdW1lOiAwLjMgfSk7XG4gICAgfVxuICAgIHN0YXRlLnNlY3Rpb24gPSBzZWM7XG4gICAgaWYgKCFzdGF0ZS52aXNpdGVkU2VjdGlvbnMuaW5jbHVkZXMoc2VjKSkge1xuICAgICAgc3RhdGUudmlzaXRlZFNlY3Rpb25zLnB1c2goc2VjKTtcbiAgICAgIHN0YXRlLnNjb3JlICs9IDI1O1xuICAgIH1cbiAgICBhcHBseVpvbmVUYXJnZXQoc2VjLCBmYWxzZSk7XG4gICAgb3ZlcmxheS5zZXRTZWN0aW9uKHNlYyk7XG4gICAgaWYgKHN0YXRlLmFjdGl2ZVByb2plY3QpIGNsb3NlUHJvamVjdCgpO1xuICAgIGlmIChzdGF0ZS5yZXN1bWVPcGVuKSBjbG9zZVJlc3VtZSgpO1xuICB9XG5cbiAgZnVuY3Rpb24gc2V0Q2F0ZWdvcnlGaWx0ZXIoY2F0OiBUZWNoQ2F0ZWdvcnkgfCAnYWxsJyk6IHZvaWQge1xuICAgIHN0YXRlLmFjdGl2ZUNhdGVnb3J5ID0gY2F0O1xuICAgIG92ZXJsYXkuc2V0Q2F0ZWdvcnkoY2F0KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIG9wZW5Qcm9qZWN0KHByb2plY3RJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcHJvaiA9IFBST0pFQ1RTLmZpbmQoKHApID0+IHAuaWQgPT09IHByb2plY3RJZCk7XG4gICAgaWYgKCFwcm9qKSByZXR1cm47XG4gICAgaWYgKHN0YXRlLnJlc3VtZU9wZW4pIGNsb3NlUmVzdW1lKCk7XG4gICAgc3RhdGUuYWN0aXZlUHJvamVjdCA9IHByb2ouaWQ7XG4gICAgc3RhdGUuc2NvcmUgKz0gMTU7XG4gICAgYXVkaW8ucGxheVNmeCgnb3BlbicsIHsgdm9sdW1lOiAwLjQ4IH0pO1xuICAgIG92ZXJsYXkub3BlblByb2plY3RNb2RhbChwcm9qKTtcbiAgfVxuXG4gIGZ1bmN0aW9uIGNsb3NlUHJvamVjdCgpOiB2b2lkIHtcbiAgICBzdGF0ZS5hY3RpdmVQcm9qZWN0ID0gbnVsbDtcbiAgICBvdmVybGF5LmNsb3NlUHJvamVjdE1vZGFsKCk7XG4gIH1cblxuICBmdW5jdGlvbiBvcGVuUmVzdW1lKCk6IHZvaWQge1xuICAgIGlmIChzdGF0ZS5hY3RpdmVQcm9qZWN0KSBjbG9zZVByb2plY3QoKTtcbiAgICBzdGF0ZS5yZXN1bWVPcGVuID0gdHJ1ZTtcbiAgICBhdWRpby5wbGF5U2Z4KCdvcGVuJywgeyB2b2x1bWU6IDAuNDIgfSk7XG4gICAgb3ZlcmxheS5vcGVuUmVzdW1lTW9kYWwoKTtcbiAgfVxuXG4gIGZ1bmN0aW9uIGNsb3NlUmVzdW1lKCk6IHZvaWQge1xuICAgIHN0YXRlLnJlc3VtZU9wZW4gPSBmYWxzZTtcbiAgICBvdmVybGF5LmNsb3NlUmVzdW1lTW9kYWwoKTtcbiAgfVxuXG4gIC8vIFdhcm0gdXAgV2ViR0wyIHNoYWRlcnMgYmVoaW5kIHRoZSBzdWJ0bGUgbG9hZGluZyBzY3JlZW5cbiAgYXdhaXQgd2FybXVwU2hhZGVycyh7XG4gICAgcmVuZGVyZXIsXG4gICAgc2NlbmU6IHdvcmxkLnNjZW5lLFxuICAgIGNhbWVyYSxcbiAgICBjb21wb3NlcixcbiAgICB0ZXh0dXJlczogd29ybGQudGV4dHVyZXMsXG4gIH0pO1xuXG4gIHN0YXRlLnJlYWR5ID0gdHJ1ZTtcbiAgb3ZlcmxheS5zZXRSZWFkeSgpO1xuXG4gIC8vIFJheWNhc3RpbmcgJiBDbGVhbiBQb2ludGVyIC8gQW5kcm9pZCBUb3VjaCBIYW5kbGluZ1xuICBjb25zdCByYXljYXN0ZXIgPSBuZXcgVEhSRUUuUmF5Y2FzdGVyKCk7XG4gIGxldCBsYXN0SG92ZXJlZEtleTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIGxldCBsYXN0UG9pbnRlckNsaWVudCA9IHsgeDogd2luZG93LmlubmVyV2lkdGggKiAwLjUsIHk6IHdpbmRvdy5pbm5lckhlaWdodCAqIDAuNSB9O1xuICBsZXQgYWN0aXZlUG9pbnRlcklkOiBudW1iZXIgfCBudWxsID0gbnVsbDtcbiAgbGV0IGlzRHJhZ2dpbmcgPSBmYWxzZTtcbiAgbGV0IGRyYWdPcmlnaW4gPSB7IHg6IDAsIHk6IDAgfTtcbiAgbGV0IGRyYWdMYXN0ID0geyB4OiAwLCB5OiAwIH07XG4gIGxldCBkcmFnTW92ZWQgPSBmYWxzZTtcblxuICBmdW5jdGlvbiBpc01vZGFsT3BlbigpOiBib29sZWFuIHtcbiAgICByZXR1cm4gc3RhdGUuYWN0aXZlUHJvamVjdCAhPT0gbnVsbCB8fCBzdGF0ZS5yZXN1bWVPcGVuO1xuICB9XG5cbiAgZnVuY3Rpb24gdXBkYXRlUG9pbnRlckNvb3JkcyhjbGllbnRYOiBudW1iZXIsIGNsaWVudFk6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IHJlY3QgPSBjYW52YXMuZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gICAgcG9pbnRlck5kYy54ID0gKChjbGllbnRYIC0gcmVjdC5sZWZ0KSAvIE1hdGgubWF4KDEsIHJlY3Qud2lkdGgpKSAqIDIgLSAxO1xuICAgIHBvaW50ZXJOZGMueSA9IC0oKGNsaWVudFkgLSByZWN0LnRvcCkgLyBNYXRoLm1heCgxLCByZWN0LmhlaWdodCkpICogMiArIDE7XG4gICAgbGFzdFBvaW50ZXJDbGllbnQgPSB7IHg6IGNsaWVudFgsIHk6IGNsaWVudFkgfTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHBlcmZvcm1SYXljYXN0KCk6IHsga2luZDogJ3RlY2gnIHwgJ3Byb2plY3QnOyBpZDogc3RyaW5nIH0gfCBudWxsIHtcbiAgICBpZiAoaXNNb2RhbE9wZW4oKSkgcmV0dXJuIG51bGw7XG4gICAgcmF5Y2FzdGVyLnNldEZyb21DYW1lcmEocG9pbnRlck5kYywgY2FtZXJhKTtcbiAgICBjb25zdCBoaXRzID0gcmF5Y2FzdGVyLmludGVyc2VjdE9iamVjdHMod29ybGQuaW50ZXJhY3RpdmVNZXNoZXMsIGZhbHNlKTtcbiAgICBpZiAoaGl0cy5sZW5ndGggPT09IDApIHJldHVybiBudWxsO1xuICAgIGNvbnN0IHVkID0gaGl0c1swXS5vYmplY3QudXNlckRhdGEgYXMgeyBraW5kPzogJ3RlY2gnIHwgJ3Byb2plY3QnOyBpZD86IHN0cmluZyB9O1xuICAgIGlmICh1ZC5raW5kICYmIHVkLmlkKSByZXR1cm4geyBraW5kOiB1ZC5raW5kLCBpZDogdWQuaWQgfTtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIGNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIChlKSA9PiB7XG4gICAgaWYgKGlzTW9kYWxPcGVuKCkpIHJldHVybjtcbiAgICBpZiAoYWN0aXZlUG9pbnRlcklkICE9PSBudWxsKSByZXR1cm47IC8vIElnbm9yZSBzZWNvbmRhcnkgZmluZ2VycyBvbiBtdWx0aS10b3VjaFxuICAgIGVuc3VyZUF1ZGlvVW5sb2NrZWQoKTtcbiAgICBhY3RpdmVQb2ludGVySWQgPSBlLnBvaW50ZXJJZDtcbiAgICB1cGRhdGVQb2ludGVyQ29vcmRzKGUuY2xpZW50WCwgZS5jbGllbnRZKTtcbiAgICBpc0RyYWdnaW5nID0gdHJ1ZTtcbiAgICBkcmFnTW92ZWQgPSBmYWxzZTtcbiAgICBkcmFnT3JpZ2luID0geyB4OiBlLmNsaWVudFgsIHk6IGUuY2xpZW50WSB9O1xuICAgIGRyYWdMYXN0ID0geyB4OiBlLmNsaWVudFgsIHk6IGUuY2xpZW50WSB9O1xuICAgIGNhbnZhcy5zdHlsZS5jdXJzb3IgPSAnZ3JhYmJpbmcnO1xuICB9KTtcblxuICBjYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcm1vdmUnLCAoZSkgPT4ge1xuICAgIGlmIChpc01vZGFsT3BlbigpKSByZXR1cm47XG5cbiAgICBpZiAoaXNEcmFnZ2luZykge1xuICAgICAgaWYgKGUucG9pbnRlcklkICE9PSBhY3RpdmVQb2ludGVySWQpIHJldHVybjtcbiAgICAgIHVwZGF0ZVBvaW50ZXJDb29yZHMoZS5jbGllbnRYLCBlLmNsaWVudFkpO1xuICAgICAgY29uc3QgdG90YWxEaXN0ID0gTWF0aC5oeXBvdChlLmNsaWVudFggLSBkcmFnT3JpZ2luLngsIGUuY2xpZW50WSAtIGRyYWdPcmlnaW4ueSk7XG4gICAgICBjb25zdCB0aHJlc2hvbGQgPSBlLnBvaW50ZXJUeXBlID09PSAndG91Y2gnID8gMTIgOiA2O1xuICAgICAgaWYgKHRvdGFsRGlzdCA+IHRocmVzaG9sZCkgZHJhZ01vdmVkID0gdHJ1ZTtcblxuICAgICAgY29uc3QgZHggPSBlLmNsaWVudFggLSBkcmFnTGFzdC54O1xuICAgICAgY29uc3QgZHkgPSBlLmNsaWVudFkgLSBkcmFnTGFzdC55O1xuICAgICAgY29uc3Qgc2Vuc1ggPSBlLnBvaW50ZXJUeXBlID09PSAndG91Y2gnID8gMC4wMDk1IDogMC4wMDg7XG4gICAgICBjb25zdCBzZW5zWSA9IGUucG9pbnRlclR5cGUgPT09ICd0b3VjaCcgPyAwLjAwNyA6IDAuMDA2O1xuICAgICAgdGFyZ2V0T3JiaXRPZmZzZXQueCA9IFRIUkVFLk1hdGhVdGlscy5jbGFtcCh0YXJnZXRPcmJpdE9mZnNldC54IC0gZHggKiBzZW5zWCwgLTIuNCwgMi40KTtcbiAgICAgIHRhcmdldE9yYml0T2Zmc2V0LnkgPSBUSFJFRS5NYXRoVXRpbHMuY2xhbXAodGFyZ2V0T3JiaXRPZmZzZXQueSArIGR5ICogc2Vuc1ksIC0xLjIsIDEuNSk7XG4gICAgICBkcmFnTGFzdCA9IHsgeDogZS5jbGllbnRYLCB5OiBlLmNsaWVudFkgfTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICAvLyBIb3ZlciByYXljYXN0IGZvciBtb3VzZS9wZW4gb25seSAodG91Y2ggdXNlcyBleHBsaWNpdCB0YXAgb24gcG9pbnRlcnVwKVxuICAgIGlmIChlLnBvaW50ZXJUeXBlID09PSAndG91Y2gnKSByZXR1cm47XG4gICAgdXBkYXRlUG9pbnRlckNvb3JkcyhlLmNsaWVudFgsIGUuY2xpZW50WSk7XG5cbiAgICBjb25zdCBoaXQgPSBwZXJmb3JtUmF5Y2FzdCgpO1xuICAgIGNvbnN0IGtleSA9IGhpdCA/IGAke2hpdC5raW5kfToke2hpdC5pZH1gIDogbnVsbDtcbiAgICBpZiAoa2V5ICE9PSBsYXN0SG92ZXJlZEtleSkge1xuICAgICAgbGFzdEhvdmVyZWRLZXkgPSBrZXk7XG4gICAgICBzdGF0ZS5ob3ZlcmVkTm9kZSA9IGtleTtcbiAgICAgIGlmIChrZXkgJiYgYXVkaW9TdGFydGVkKSB7XG4gICAgICAgIGF1ZGlvLnBsYXlTZngoJ2hvdmVyJywgeyB2b2x1bWU6IDAuMjgsIGppdHRlcjogMC4wNSB9KTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBjYW52YXMuc3R5bGUuY3Vyc29yID0gaGl0ID8gJ3BvaW50ZXInIDogJ2dyYWInO1xuXG4gICAgaWYgKGhpdCAmJiBoaXQua2luZCA9PT0gJ3RlY2gnKSB7XG4gICAgICBjb25zdCBub2RlID0gVEVDSF9OT0RFUy5maW5kKChuKSA9PiBuLmlkID09PSBoaXQuaWQpID8/IG51bGw7XG4gICAgICBvdmVybGF5LnNob3dUb29sdGlwKG5vZGUsIGxhc3RQb2ludGVyQ2xpZW50LngsIGxhc3RQb2ludGVyQ2xpZW50LnkpO1xuICAgIH0gZWxzZSB7XG4gICAgICBvdmVybGF5LnNob3dUb29sdGlwKG51bGwsIDAsIDApO1xuICAgIH1cbiAgfSk7XG5cbiAgZnVuY3Rpb24gZmluaXNoUG9pbnRlckdlc3R1cmUoZTogUG9pbnRlckV2ZW50LCBjYW5jZWxsZWQ6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBpZiAoIWlzRHJhZ2dpbmcgfHwgZS5wb2ludGVySWQgIT09IGFjdGl2ZVBvaW50ZXJJZCkgcmV0dXJuO1xuICAgIGlzRHJhZ2dpbmcgPSBmYWxzZTtcbiAgICBhY3RpdmVQb2ludGVySWQgPSBudWxsO1xuICAgIGNhbnZhcy5zdHlsZS5jdXJzb3IgPSBsYXN0SG92ZXJlZEtleSA/ICdwb2ludGVyJyA6ICdncmFiJztcblxuICAgIGlmIChjYW5jZWxsZWQgfHwgZHJhZ01vdmVkIHx8IGlzTW9kYWxPcGVuKCkpIHJldHVybjtcblxuICAgIHVwZGF0ZVBvaW50ZXJDb29yZHMoZS5jbGllbnRYLCBlLmNsaWVudFkpO1xuICAgIGNvbnN0IGhpdCA9IHBlcmZvcm1SYXljYXN0KCk7XG4gICAgaWYgKGhpdCkge1xuICAgICAgaWYgKGhpdC5raW5kID09PSAncHJvamVjdCcpIHtcbiAgICAgICAgaWYgKGUucG9pbnRlclR5cGUgPT09ICd0b3VjaCcpIG5hdmlnYXRvci52aWJyYXRlPy4oMTIpO1xuICAgICAgICBvcGVuUHJvamVjdChoaXQuaWQpO1xuICAgICAgfSBlbHNlIGlmIChoaXQua2luZCA9PT0gJ3RlY2gnKSB7XG4gICAgICAgIGNvbnN0IG5vZGUgPSBURUNIX05PREVTLmZpbmQoKG4pID0+IG4uaWQgPT09IGhpdC5pZCkgPz8gbnVsbDtcbiAgICAgICAgaWYgKG5vZGUpIHtcbiAgICAgICAgICBsYXN0SG92ZXJlZEtleSA9IGB0ZWNoOiR7bm9kZS5pZH1gO1xuICAgICAgICAgIHN0YXRlLmhvdmVyZWROb2RlID0gbGFzdEhvdmVyZWRLZXk7XG4gICAgICAgICAgYXVkaW8ucGxheVNmeCgnY2xpY2snLCB7IHZvbHVtZTogMC4zNSB9KTtcbiAgICAgICAgICBpZiAoZS5wb2ludGVyVHlwZSA9PT0gJ3RvdWNoJykgbmF2aWdhdG9yLnZpYnJhdGU/LigxMCk7XG4gICAgICAgICAgb3ZlcmxheS5zaG93VG9vbHRpcChub2RlLCBsYXN0UG9pbnRlckNsaWVudC54LCBsYXN0UG9pbnRlckNsaWVudC55KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSBpZiAoZS5wb2ludGVyVHlwZSA9PT0gJ3RvdWNoJyB8fCBsYXN0SG92ZXJlZEtleT8uc3RhcnRzV2l0aCgndGVjaDonKSkge1xuICAgICAgLy8gVGFwcGluZyBlbXB0eSBzcGFjZSBkaXNtaXNzZXMgYW55IHBpbm5lZCB0ZWNoIG5vZGUgdG9vbHRpcFxuICAgICAgbGFzdEhvdmVyZWRLZXkgPSBudWxsO1xuICAgICAgc3RhdGUuaG92ZXJlZE5vZGUgPSBudWxsO1xuICAgICAgb3ZlcmxheS5zaG93VG9vbHRpcChudWxsLCAwLCAwKTtcbiAgICB9XG4gIH1cblxuICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcnVwJywgKGUpID0+IGZpbmlzaFBvaW50ZXJHZXN0dXJlKGUsIGZhbHNlKSk7XG4gIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyY2FuY2VsJywgKGUpID0+IGZpbmlzaFBvaW50ZXJHZXN0dXJlKGUsIHRydWUpKTtcblxuICAvLyBTY3JvbGwgV2hlZWwgU2VjdGlvbiBOYXZpZ2F0aW9uIChkZWJvdW5jZWQgc28gb25lIHNjcm9sbCBzbW9vdGhseSB0cmFuc2l0aW9ucyB0byBuZXh0L3ByZXYgem9uZSlcbiAgbGV0IGxhc3RXaGVlbFRpbWUgPSAwO1xuICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcihcbiAgICAnd2hlZWwnLFxuICAgIChlKSA9PiB7XG4gICAgICBpZiAoaXNNb2RhbE9wZW4oKSkgcmV0dXJuO1xuICAgICAgLy8gQWxsb3cgc2Nyb2xsaW5nIGluc2lkZSBjb250YWN0IGZvcm0gb3Igc2Nyb2xsYWJsZSBwYW5lbHMgd2l0aG91dCBoaWphY2tpbmdcbiAgICAgIGNvbnN0IHRhcmdldCA9IGUudGFyZ2V0IGFzIEhUTUxFbGVtZW50IHwgbnVsbDtcbiAgICAgIGlmICh0YXJnZXQgJiYgdGFyZ2V0LmNsb3Nlc3QoJy5zY3JvbGxhYmxlLXBhbmVsJykpIHJldHVybjtcblxuICAgICAgY29uc3Qgbm93ID0gcGVyZm9ybWFuY2Uubm93KCk7XG4gICAgICBpZiAobm93IC0gbGFzdFdoZWVsVGltZSA8IDU1MCkgcmV0dXJuO1xuICAgICAgaWYgKE1hdGguYWJzKGUuZGVsdGFZKSA8IDE4KSByZXR1cm47XG5cbiAgICAgIGVuc3VyZUF1ZGlvVW5sb2NrZWQoKTtcbiAgICAgIGxhc3RXaGVlbFRpbWUgPSBub3c7XG4gICAgICBjb25zdCBpZHggPSBTRUNUSU9OX09SREVSLmluZGV4T2Yoc3RhdGUuc2VjdGlvbik7XG4gICAgICBjb25zdCBuZXh0SWR4ID0gZS5kZWx0YVkgPiAwXG4gICAgICAgID8gTWF0aC5taW4oU0VDVElPTl9PUkRFUi5sZW5ndGggLSAxLCBpZHggKyAxKVxuICAgICAgICA6IE1hdGgubWF4KDAsIGlkeCAtIDEpO1xuICAgICAgaWYgKG5leHRJZHggIT09IGlkeCkge1xuICAgICAgICBnb1RvU2VjdGlvbihTRUNUSU9OX09SREVSW25leHRJZHhdKTtcbiAgICAgIH1cbiAgICB9LFxuICAgIHsgcGFzc2l2ZTogdHJ1ZSB9XG4gICk7XG5cbiAgLy8gS2V5Ym9hcmQgTmF2aWdhdGlvbiAoRXNjYXBlIGNsb3NlcyBtb2RhbCwgTGVmdC9SaWdodCBvciAxLTQgc3dpdGNoIHNlY3Rpb25zKVxuICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIChlKSA9PiB7XG4gICAgY29uc3QgYWN0aXZlVGFnID0gKGRvY3VtZW50LmFjdGl2ZUVsZW1lbnQ/LnRhZ05hbWUgPz8gJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgY29uc3QgdHlwaW5nID0gYWN0aXZlVGFnID09PSAnaW5wdXQnIHx8IGFjdGl2ZVRhZyA9PT0gJ3RleHRhcmVhJztcbiAgICBpZiAoZS5rZXkgPT09ICdFc2NhcGUnKSB7XG4gICAgICBpZiAoc3RhdGUuYWN0aXZlUHJvamVjdCkge1xuICAgICAgICBjbG9zZVByb2plY3QoKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKHN0YXRlLnJlc3VtZU9wZW4pIHtcbiAgICAgICAgY2xvc2VSZXN1bWUoKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgIH1cbiAgICBpZiAodHlwaW5nIHx8IGlzTW9kYWxPcGVuKCkpIHJldHVybjtcblxuICAgIGlmIChlLmtleSA9PT0gJzEnKSBnb1RvU2VjdGlvbignYWJvdXQnKTtcbiAgICBlbHNlIGlmIChlLmtleSA9PT0gJzInKSBnb1RvU2VjdGlvbigndGVjaCcpO1xuICAgIGVsc2UgaWYgKGUua2V5ID09PSAnMycpIGdvVG9TZWN0aW9uKCdwcm9qZWN0cycpO1xuICAgIGVsc2UgaWYgKGUua2V5ID09PSAnNCcpIGdvVG9TZWN0aW9uKCdjb250YWN0Jyk7XG4gICAgZWxzZSBpZiAoZS5rZXkgPT09ICdBcnJvd1JpZ2h0JyB8fCBlLmtleSA9PT0gJ0Fycm93RG93bicpIHtcbiAgICAgIGNvbnN0IGlkeCA9IFNFQ1RJT05fT1JERVIuaW5kZXhPZihzdGF0ZS5zZWN0aW9uKTtcbiAgICAgIGlmIChpZHggPCBTRUNUSU9OX09SREVSLmxlbmd0aCAtIDEpIGdvVG9TZWN0aW9uKFNFQ1RJT05fT1JERVJbaWR4ICsgMV0pO1xuICAgIH0gZWxzZSBpZiAoZS5rZXkgPT09ICdBcnJvd0xlZnQnIHx8IGUua2V5ID09PSAnQXJyb3dVcCcpIHtcbiAgICAgIGNvbnN0IGlkeCA9IFNFQ1RJT05fT1JERVIuaW5kZXhPZihzdGF0ZS5zZWN0aW9uKTtcbiAgICAgIGlmIChpZHggPiAwKSBnb1RvU2VjdGlvbihTRUNUSU9OX09SREVSW2lkeCAtIDFdKTtcbiAgICB9XG4gIH0pO1xuXG4gIC8vIFJlc3BvbnNpdmUgUmVzaXplIEhhbmRsZXIgKGhhbmRsZXMgQW5kcm9pZCBDaHJvbWUgYWRkcmVzcyBiYXIgcmVzaXplICYgb3JpZW50YXRpb24gZmxpcHMpXG4gIGZ1bmN0aW9uIGhhbmRsZVJlc2l6ZSgpOiB2b2lkIHtcbiAgICBjb25zdCB3ID0gd2luZG93LmlubmVyV2lkdGg7XG4gICAgY29uc3QgaCA9IE1hdGgubWF4KDEsIHdpbmRvdy5pbm5lckhlaWdodCk7XG4gICAgY2FtZXJhLmFzcGVjdCA9IHcgLyBoO1xuICAgIHJlbmRlcmVyLnNldFBpeGVsUmF0aW8oTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMS41KSk7XG4gICAgcmVuZGVyZXIuc2V0U2l6ZSh3LCBoLCBmYWxzZSk7XG4gICAgY29tcG9zZXIuc2V0U2l6ZSh3LCBoKTtcbiAgICBibG9vbVBhc3MucmVzb2x1dGlvbi5zZXQoTWF0aC5tYXgoMSwgTWF0aC5mbG9vcih3IC8gMikpLCBNYXRoLm1heCgxLCBNYXRoLmZsb29yKGggLyAyKSkpO1xuICAgIGFwcGx5Wm9uZVRhcmdldChzdGF0ZS5zZWN0aW9uLCBmYWxzZSk7XG4gICAgY2FtZXJhLnVwZGF0ZVByb2plY3Rpb25NYXRyaXgoKTtcbiAgfVxuICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigncmVzaXplJywgaGFuZGxlUmVzaXplKTtcbiAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ29yaWVudGF0aW9uY2hhbmdlJywgKCkgPT4ge1xuICAgIHdpbmRvdy5zZXRUaW1lb3V0KGhhbmRsZVJlc2l6ZSwgMTIwKTtcbiAgfSk7XG5cbiAgLy8gV2ViR0wgQ29udGV4dCBMb3N0IFNhZmVndWFyZFxuICBjYW52YXMuYWRkRXZlbnRMaXN0ZW5lcignd2ViZ2xjb250ZXh0bG9zdCcsIChlKSA9PiB7XG4gICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICB9KTtcblxuICAvLyBQYXVzZSByZW5kZXJpbmcgd2hlbiB0YWIgaXMgaGlkZGVuXG4gIGxldCBwYXVzZWQgPSBmYWxzZTtcbiAgZG9jdW1lbnQuYWRkRXZlbnRMaXN0ZW5lcigndmlzaWJpbGl0eWNoYW5nZScsICgpID0+IHtcbiAgICBwYXVzZWQgPSBkb2N1bWVudC5oaWRkZW47XG4gIH0pO1xuXG4gIC8vIERldGVybWluaXN0aWMgU2ltdWxhdGlvbiBTdGVwXG4gIGxldCBlbGFwc2VkID0gMDtcbiAgZnVuY3Rpb24gc3RlcChkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgZWxhcHNlZCArPSBkdDtcblxuICAgIHNtb290aFBvaW50ZXIubGVycChwb2ludGVyTmRjLCBNYXRoLm1pbigxLCBkdCAqIDYpKTtcbiAgICBvcmJpdE9mZnNldC5sZXJwKHRhcmdldE9yYml0T2Zmc2V0LCBNYXRoLm1pbigxLCBkdCAqIDUpKTtcblxuICAgIGNvbnN0IGxlcnBGYWN0b3IgPSAxIC0gTWF0aC5leHAoLTQuMiAqIGR0KTtcbiAgICBjdXJyZW50Q2FtUG9zLmxlcnAoZGVzaXJlZENhbVBvcywgbGVycEZhY3Rvcik7XG4gICAgY3VycmVudExvb2tBdC5sZXJwKGRlc2lyZWRMb29rQXQsIGxlcnBGYWN0b3IpO1xuXG4gICAgLy8gQXBwbHkgc3VidGxlIG1vdXNlIHBhcmFsbGF4ICsgdG91Y2gtZHJhZyBvcmJpdCBvZmZzZXRcbiAgICBjb25zdCBwYXJhbGxheFggPSBzbW9vdGhQb2ludGVyLnggKiAwLjQ1ICsgb3JiaXRPZmZzZXQueDtcbiAgICBjb25zdCBwYXJhbGxheFkgPSBzbW9vdGhQb2ludGVyLnkgKiAwLjI2ICsgb3JiaXRPZmZzZXQueTtcblxuICAgIGNhbWVyYS5wb3NpdGlvbi5zZXQoXG4gICAgICBjdXJyZW50Q2FtUG9zLnggKyBwYXJhbGxheFgsXG4gICAgICBNYXRoLm1heCgwLjg1LCBjdXJyZW50Q2FtUG9zLnkgKyBwYXJhbGxheFkpLFxuICAgICAgY3VycmVudENhbVBvcy56XG4gICAgKTtcbiAgICBjYW1lcmEubG9va0F0KGN1cnJlbnRMb29rQXQpO1xuXG4gICAgc3RhdGUucGxheWVyLnggPSBOdW1iZXIoY2FtZXJhLnBvc2l0aW9uLngudG9GaXhlZCgyKSk7XG4gICAgc3RhdGUucGxheWVyLnkgPSBOdW1iZXIoY2FtZXJhLnBvc2l0aW9uLnkudG9GaXhlZCgyKSk7XG4gICAgc3RhdGUucGxheWVyLnogPSBOdW1iZXIoY2FtZXJhLnBvc2l0aW9uLnoudG9GaXhlZCgyKSk7XG5cbiAgICB3b3JsZC51cGRhdGUoZHQsIGVsYXBzZWQsIHNtb290aFBvaW50ZXIsIHN0YXRlLmFjdGl2ZUNhdGVnb3J5LCBsYXN0SG92ZXJlZEtleSk7XG4gIH1cblxuICAvLyBFeHBvc2Ugd2luZG93LmdhbWUgZGVidWcgJiBwbGF5dGVzdCBBUElcbiAgd2luZG93LmdhbWUgPSB7XG4gICAgc3RhdGUsXG4gICAgc2ltKHNlY29uZHM6IG51bWJlcikge1xuICAgICAgY29uc3Qgc3RlcHMgPSBNYXRoLm1heCgxLCBNYXRoLnJvdW5kKHNlY29uZHMgKiA2MCkpO1xuICAgICAgY29uc3QgZHQgPSBzZWNvbmRzIC8gc3RlcHM7XG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHN0ZXBzOyBpKyspIHN0ZXAoZHQpO1xuICAgIH0sXG4gICAgZ29Ub1NlY3Rpb24sXG4gICAgb3BlblByb2plY3QsXG4gICAgY2xvc2VQcm9qZWN0LFxuICAgIG9wZW5SZXN1bWUsXG4gICAgY2xvc2VSZXN1bWUsXG4gICAgc2V0Q2F0ZWdvcnlGaWx0ZXIsXG4gICAgcGF1c2UoKSB7XG4gICAgICBwYXVzZWQgPSB0cnVlO1xuICAgIH0sXG4gICAgcmVzdW1lKCkge1xuICAgICAgcGF1c2VkID0gZmFsc2U7XG4gICAgfSxcbiAgfTtcblxuICAvLyBNYWluIEFuaW1hdGlvbiBMb29wIHVzaW5nIFRIUkVFLlRpbWVyXG4gIGNvbnN0IHRpbWVyID0gbmV3IFRIUkVFLlRpbWVyKCk7XG4gIGZ1bmN0aW9uIGFuaW1hdGUodGltZTogbnVtYmVyKTogdm9pZCB7XG4gICAgcmVxdWVzdEFuaW1hdGlvbkZyYW1lKGFuaW1hdGUpO1xuICAgIHRpbWVyLnVwZGF0ZSh0aW1lKTtcbiAgICBpZiAocGF1c2VkKSByZXR1cm47XG4gICAgY29uc3QgZHQgPSBNYXRoLm1pbih0aW1lci5nZXREZWx0YSgpLCAwLjA1KTtcbiAgICBzdGVwKGR0KTtcbiAgICBjb21wb3Nlci5yZW5kZXIoKTtcbiAgfVxuICByZXF1ZXN0QW5pbWF0aW9uRnJhbWUoYW5pbWF0ZSk7XG59XG5cbmJvb3RzdHJhcCgpLmNhdGNoKChlcnIpID0+IHtcbiAgY29uc29sZS5lcnJvcignRmFpbGVkIHRvIGJvb3RzdHJhcCBQYXJ2ZXogTmV1cmFsIFdvcmtzcGFjZTonLCBlcnIpO1xufSk7XG4iLCAiLyoqXG4gKiBAZmlsZW92ZXJ2aWV3IFBsYXRmb3JtIHN0b3JhZ2UsIGF1dG8tc2F2ZSwgYW5kIHRvdWNoLWdhbWVwYWQgaGVscGVycyBmb3JcbiAqIFBpbGxvd2ZvcnQgV2ViIGdhbWVzLlxuICpcbiAqIFdyYXBzIGB3aW5kb3cucGlsbG93Zm9ydD8uc3RvcmFnZWAgKHdpdGggYSBzYWZlIGBsb2NhbFN0b3JhZ2VgIGZhbGxiYWNrIGZvclxuICogbG9jYWwgcGxheXRlc3RzIGFuZCBzdGFuZGFsb25lIHByZXZpZXdzKSBhbmQgYHdpbmRvdy5waWxsb3dmb3J0Py5nYW1lcGFkYFxuICogc28gZ2FtZXMgZG8gbm90IG5lZWQgdG8gcmUtaW1wbGVtZW50IHBlcnNpc3RlbmNlIHBsdW1iaW5nIG9yIHJlYWQgU0RLIGAuZC50c2BcbiAqIGZpbGVzIG9uIGV2ZXJ5IGJ1aWxkLlxuICovXG5cbi8qKiBBIHRvdWNoLWdhbWVwYWQgYnV0dG9uIHNwZWMgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvZ2FtZXBhZC5kLnRzYC4gKi9cbmV4cG9ydCB0eXBlIEdhbWVwYWRCdXR0b24gPSB0cnVlIHwgc3RyaW5nIHwge2xhYmVsOiBzdHJpbmc7IGtleTogc3RyaW5nfTtcblxuLyoqIFRvdWNoLWdhbWVwYWQgY29udHJvbCBsYXlvdXQgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvZ2FtZXBhZC5kLnRzYC4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgR2FtZXBhZENvbnRyb2xzIHtcbiAgZHBhZD86IHRydWUgfCAnYXJyb3dzJyB8ICd3YXNkJztcbiAgYT86IEdhbWVwYWRCdXR0b247XG4gIGI/OiBHYW1lcGFkQnV0dG9uO1xuICB4PzogR2FtZXBhZEJ1dHRvbjtcbiAgeT86IEdhbWVwYWRCdXR0b247XG4gIGxvb2s/OiAoZHg6IG51bWJlciwgZHk6IG51bWJlcikgPT4gdm9pZDtcbiAgem9vbT86IHRydWU7XG59XG5cbi8qKiBPcHRpb25zIGZvciByZWdpc3RlckF1dG9TYXZlKCksIG1hdGNoaW5nIGBwaWxsb3dmb3J0L3N0b3JhZ2UuZC50c2AuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1dG9TYXZlT3B0aW9ucyB7XG4gIC8qKiBQZXJpb2RpYyBzYXZlIGludGVydmFsIGluIG1zIChkZWZhdWx0IDEwMDAwLCBtaW4gMTAwMDsgMCBkaXNhYmxlcykuICovXG4gIGludGVydmFsTXM/OiBudW1iZXI7XG4gIC8qKiBXaGVuIHNldCwgcGVyc2lzdHMgdGhlIGNhbGxiYWNrJ3MgcmV0dXJuIHZhbHVlIHVuZGVyIHRoaXMgc2luZ2xlIGtleS4gKi9cbiAga2V5Pzogc3RyaW5nO1xufVxuXG4vKiogQ2FsbGJhY2sgcGFzc2VkIHRvIHJlZ2lzdGVyQXV0b1NhdmUoKS4gKi9cbmV4cG9ydCB0eXBlIEF1dG9TYXZlQ2FsbGJhY2sgPSAoXG4gIHJlYXNvbjogc3RyaW5nLFxuKSA9PlxuICB8IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHwgdW5rbm93blxuICB8IHZvaWRcbiAgfCBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5rbm93biB8IHZvaWQ+O1xuXG5pbnRlcmZhY2UgUGlsbG93Zm9ydFN0b3JhZ2Uge1xuICBnZXQ8VCA9IHVua25vd24+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU/OiBUKTogUHJvbWlzZTxUIHwgbnVsbD47XG4gIHNldDxUPihrZXk6IHN0cmluZywgdmFsdWU6IFQpOiBQcm9taXNlPFQ+O1xuICBkZWxldGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+O1xuICBvbkF1dG9TYXZlKGNhbGxiYWNrOiBBdXRvU2F2ZUNhbGxiYWNrLCBvcHRpb25zPzogQXV0b1NhdmVPcHRpb25zKTogKCkgPT4gdm9pZDtcbn1cblxuaW50ZXJmYWNlIFBpbGxvd2ZvcnRHbG9iYWwge1xuICBzdG9yYWdlPzogUGlsbG93Zm9ydFN0b3JhZ2U7XG4gIGdhbWVwYWQ/OiB7XG4gICAgc2V0Q29udHJvbHMoY29udHJvbHM6IEdhbWVwYWRDb250cm9scyB8IG51bGwpOiB2b2lkO1xuICB9O1xufVxuXG4vKipcbiAqIE1heCB0aW1lIChtcykgdG8gd2FpdCBmb3IgdGhlIHBhcmVudC1mcmFtZSBzdG9yYWdlIGJyaWRnZSBiZWZvcmUgZmFsbGluZyBiYWNrXG4gKiB0byBgbG9jYWxTdG9yYWdlYC4gUHJldmVudHMgMTVzIGZyZWV6ZXMgd2hlbiBhIGdhbWUgaXMgZW1iZWRkZWQgaW4gYW4gaWZyYW1lXG4gKiB3aXRob3V0IFBpbGxvd2ZvcnQncyBzdG9yYWdlIGhvc3QgKGUuZy4gWmlwbGluZSBTeFMgb3IgQ3Jvd2RQaXgpLlxuICovXG5jb25zdCBIT1NUX1NUT1JBR0VfVElNRU9VVF9NUyA9IDIwMDA7XG5cbi8qKiBTdG9yYWdlIGluc3RhbmNlcyB0aGF0IHRpbWVkIG91dCB3aXRoIG5vIGhvc3QgcmVzcG9uZGVyIChjaXJjdWl0IGJyZWFrZXIpLiAqL1xuY29uc3QgdGltZWRPdXRTdG9yYWdlcyA9IG5ldyBXZWFrU2V0PFBpbGxvd2ZvcnRTdG9yYWdlPigpO1xuXG5mdW5jdGlvbiBnZXRQaWxsb3dmb3J0KCk6IFBpbGxvd2ZvcnRHbG9iYWwgfCB1bmRlZmluZWQge1xuICByZXR1cm4gKGdsb2JhbFRoaXMgYXMge3BpbGxvd2ZvcnQ/OiBQaWxsb3dmb3J0R2xvYmFsfSkucGlsbG93Zm9ydDtcbn1cblxuZnVuY3Rpb24gY2FsbEhvc3RTdG9yYWdlPFQ+KFxuICBzdG9yYWdlOiBQaWxsb3dmb3J0U3RvcmFnZSxcbiAgZm46ICgpID0+IFByb21pc2U8VD4sXG4pOiBQcm9taXNlPFQ+IHtcbiAgaWYgKHRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgcmV0dXJuIFByb21pc2UucmVqZWN0KG5ldyBFcnJvcignSG9zdCBzdG9yYWdlIHRpbWVkIG91dCcpKTtcbiAgfVxuICByZXR1cm4gbmV3IFByb21pc2U8VD4oKHJlc29sdmUsIHJlamVjdCkgPT4ge1xuICAgIGxldCBzZXR0bGVkID0gZmFsc2U7XG4gICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgIGlmIChzZXR0bGVkKSByZXR1cm47XG4gICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgIHRpbWVkT3V0U3RvcmFnZXMuYWRkKHN0b3JhZ2UpO1xuICAgICAgY29uc29sZS53YXJuKFxuICAgICAgICAnW3dlYi1raXRdIGhvc3Qgc3RvcmFnZSB0aW1lZCBvdXQ7IGZhbGxpbmcgYmFjayB0byBsb2NhbFN0b3JhZ2UgZm9yIHRoaXMgc2Vzc2lvbi4nLFxuICAgICAgKTtcbiAgICAgIHJlamVjdChuZXcgRXJyb3IoJ0hvc3Qgc3RvcmFnZSB0aW1lZCBvdXQnKSk7XG4gICAgfSwgSE9TVF9TVE9SQUdFX1RJTUVPVVRfTVMpO1xuXG4gICAgUHJvbWlzZS5yZXNvbHZlKClcbiAgICAgIC50aGVuKGZuKVxuICAgICAgLnRoZW4oXG4gICAgICAgICh2YWx1ZSkgPT4ge1xuICAgICAgICAgIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICAgICAgaWYgKCFzZXR0bGVkKSB7XG4gICAgICAgICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHJlc29sdmUodmFsdWUpO1xuICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICAgKGVycikgPT4ge1xuICAgICAgICAgIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICAgICAgaWYgKCFzZXR0bGVkKSB7XG4gICAgICAgICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHJlamVjdChlcnIpO1xuICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICk7XG4gIH0pO1xufVxuXG5mdW5jdGlvbiByZWFkTG9jYWxTdG9yYWdlPFQ+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU6IFQpOiBUIHtcbiAgdHJ5IHtcbiAgICBjb25zdCByYXcgPSBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8uZ2V0SXRlbShrZXkpO1xuICAgIGlmIChyYXcgPT09IG51bGwgfHwgcmF3ID09PSB1bmRlZmluZWQpIHJldHVybiBkZWZhdWx0VmFsdWU7XG4gICAgcmV0dXJuIEpTT04ucGFyc2UocmF3KSBhcyBUO1xuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gZGVmYXVsdFZhbHVlO1xuICB9XG59XG5cbmZ1bmN0aW9uIHdyaXRlTG9jYWxTdG9yYWdlKGtleTogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xuICB0cnkge1xuICAgIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8ucmVtb3ZlSXRlbShrZXkpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBjb25zdCBzZXJpYWxpemVkID0gSlNPTi5zdHJpbmdpZnkodmFsdWUpO1xuICAgIGlmIChzZXJpYWxpemVkICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5zZXRJdGVtKGtleSwgc2VyaWFsaXplZCk7XG4gICAgfVxuICB9IGNhdGNoIHtcbiAgICAvLyBPcGFxdWUgYmxvYjogaWZyYW1lcyBhbmQgcXVvdGEgZXJyb3JzIHRocm93OyBpZ25vcmUgc2FmZWx5LlxuICB9XG59XG5cbi8qKlxuICogUmVhZHMgcGVyc2lzdGVkIEpTT04gZm9yIGBrZXlgLCBmYWxsaW5nIGJhY2sgdG8gYGxvY2FsU3RvcmFnZWAgYW5kIHRoZW5cbiAqIGBkZWZhdWx0VmFsdWVgIHdoZW4gbWlzc2luZyBvciB1bnJlYWRhYmxlLlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZFN0YXRlPFQ+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU6IFQpOiBQcm9taXNlPFQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LmdldCkge1xuICAgIHRyeSB7XG4gICAgICBjb25zdCB2YWx1ZSA9IGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PlxuICAgICAgICBzdG9yYWdlLmdldDxUPihrZXksIGRlZmF1bHRWYWx1ZSksXG4gICAgICApO1xuICAgICAgcmV0dXJuIHZhbHVlID09PSBudWxsIHx8IHZhbHVlID09PSB1bmRlZmluZWQgPyBkZWZhdWx0VmFsdWUgOiB2YWx1ZTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHJldHVybiByZWFkTG9jYWxTdG9yYWdlKGtleSwgZGVmYXVsdFZhbHVlKTtcbn1cblxuLyoqXG4gKiBQZXJzaXN0cyBKU09OLXNlcmlhbGl6YWJsZSBgdmFsdWVgIHVuZGVyIGBrZXlgIHZpYSBwbGF0Zm9ybSBzdG9yYWdlLCBmYWxsaW5nXG4gKiBiYWNrIHRvIGBsb2NhbFN0b3JhZ2VgLiBOZXZlciB0aHJvd3Mgb24gc3RvcmFnZSB1bmF2YWlsYWJpbGl0eS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNhdmVTdGF0ZTxUPihrZXk6IHN0cmluZywgdmFsdWU6IFQpOiBQcm9taXNlPFQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LnNldCkge1xuICAgIHRyeSB7XG4gICAgICByZXR1cm4gYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+IHN0b3JhZ2Uuc2V0KGtleSwgdmFsdWUpKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHdyaXRlTG9jYWxTdG9yYWdlKGtleSwgdmFsdWUpO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbi8qKiBEZWxldGVzIGBrZXlgIGZyb20gcGxhdGZvcm0gc3RvcmFnZSAob3IgYGxvY2FsU3RvcmFnZWAgZmFsbGJhY2spLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGRlbGV0ZVN0YXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5kZWxldGUpIHtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+IHN0b3JhZ2UuZGVsZXRlKGtleSkpO1xuICAgICAgcmV0dXJuO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gRmFsbCB0aHJvdWdoIHRvIGxvY2FsU3RvcmFnZSBmYWxsYmFjay5cbiAgICB9XG4gIH1cbiAgdHJ5IHtcbiAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8ucmVtb3ZlSXRlbShrZXkpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgaW4gb3BhcXVlIGlmcmFtZXMuXG4gIH1cbn1cblxuZnVuY3Rpb24gbWlycm9yQXV0b1NhdmVUb0xvY2FsU3RvcmFnZShcbiAgZGF0YTogdW5rbm93bixcbiAgb3B0aW9uczogQXV0b1NhdmVPcHRpb25zLFxuKTogdm9pZCB7XG4gIGlmIChkYXRhID09PSB1bmRlZmluZWQgfHwgZGF0YSA9PT0gbnVsbCkgcmV0dXJuO1xuICBpZiAob3B0aW9ucy5rZXkpIHtcbiAgICB3cml0ZUxvY2FsU3RvcmFnZShvcHRpb25zLmtleSwgZGF0YSk7XG4gIH0gZWxzZSBpZiAodHlwZW9mIGRhdGEgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGRhdGEpKSB7XG4gICAgZm9yIChjb25zdCBbaywgdl0gb2YgT2JqZWN0LmVudHJpZXMoZGF0YSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikpIHtcbiAgICAgIGlmICh2ICE9PSB1bmRlZmluZWQpIHdyaXRlTG9jYWxTdG9yYWdlKGssIHYpO1xuICAgIH1cbiAgfVxufVxuXG5hc3luYyBmdW5jdGlvbiBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoXG4gIGRhdGE6IHVua25vd24sXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyxcbik6IFByb21pc2U8dm9pZD4ge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkIHx8IGRhdGEgPT09IG51bGwpIHJldHVybjtcbiAgaWYgKG9wdGlvbnMua2V5KSB7XG4gICAgYXdhaXQgc2F2ZVN0YXRlKG9wdGlvbnMua2V5LCBkYXRhKTtcbiAgfSBlbHNlIGlmICh0eXBlb2YgZGF0YSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoZGF0YSkpIHtcbiAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgIE9iamVjdC5lbnRyaWVzKGRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pXG4gICAgICAgIC5maWx0ZXIoKFssIHZdKSA9PiB2ICE9PSB1bmRlZmluZWQpXG4gICAgICAgIC5tYXAoKFtrLCB2XSkgPT4gc2F2ZVN0YXRlKGssIHYpKSxcbiAgICApO1xuICB9XG59XG5cbi8qKlxuICogUmVnaXN0ZXJzIGFuIGF1dG8tc2F2ZSBjYWxsYmFjayB1c2luZyBgcGlsbG93Zm9ydC5zdG9yYWdlLm9uQXV0b1NhdmVgIHdoZW5cbiAqIGF2YWlsYWJsZSwgb3IgZmFsbHMgYmFjayB0byBgdmlzaWJpbGl0eWNoYW5nZWAsIGBwYWdlaGlkZWAsIGFuZCBhIHBlcmlvZGljXG4gKiB0aW1lciB3cml0aW5nIHRocm91Z2ggYHNhdmVTdGF0ZWAuIFJldHVybnMgYHVuc3Vic2NyaWJlKClgLlxuICovXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJBdXRvU2F2ZShcbiAgY2FsbGJhY2s6IEF1dG9TYXZlQ2FsbGJhY2ssXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyA9IHt9LFxuKTogKCkgPT4gdm9pZCB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5vbkF1dG9TYXZlICYmICF0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgIHJldHVybiBzdG9yYWdlLm9uQXV0b1NhdmUoYXN5bmMgKHJlYXNvbikgPT4ge1xuICAgICAgY29uc3QgZGF0YSA9IGF3YWl0IGNhbGxiYWNrKHJlYXNvbik7XG4gICAgICBpZiAodGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICAgICAgYXdhaXQgcGVyc2lzdEF1dG9TYXZlUmVzdWx0KGRhdGEsIG9wdGlvbnMpO1xuICAgICAgICByZXR1cm4gdW5kZWZpbmVkO1xuICAgICAgfVxuICAgICAgLy8gTWlycm9yIHRvIGxvY2FsU3RvcmFnZSAoY2F1Z2h0IG5vLW9wIGluIHJlYWwgUGlsbG93Zm9ydCBnYW1lIGlmcmFtZXMpXG4gICAgICAvLyBzbyBob3N0bGVzcyBpZnJhbWVzIHN0aWxsIHBlcnNpc3QgaWYgbm8gZWFybGllciByZWFkIHRpbWVkIG91dCwgd2hpbGVcbiAgICAgIC8vIHJldHVybmluZyBgZGF0YWAgcHJlc2VydmVzIHN0b3JhZ2UuanMncyBzZXRCYXRjaCArIGZsdXNoSW1tZWRpYXRlLlxuICAgICAgbWlycm9yQXV0b1NhdmVUb0xvY2FsU3RvcmFnZShkYXRhLCBvcHRpb25zKTtcbiAgICAgIHJldHVybiBkYXRhO1xuICAgIH0sIG9wdGlvbnMpO1xuICB9XG5cbiAgbGV0IGRpc3Bvc2VkID0gZmFsc2U7XG4gIGNvbnN0IHJ1biA9IGFzeW5jIChyZWFzb246IHN0cmluZykgPT4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIHRyeSB7XG4gICAgICBjb25zdCBkYXRhID0gYXdhaXQgY2FsbGJhY2socmVhc29uKTtcbiAgICAgIGF3YWl0IHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChkYXRhLCBvcHRpb25zKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgY29uc29sZS5lcnJvcignW3dlYi1raXRdIGF1dG8tc2F2ZTonLCBlcnJvcik7XG4gICAgfVxuICB9O1xuXG4gIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCBsaXN0ZW5lck9wdHMgPSB7c2lnbmFsOiBhYm9ydC5zaWduYWx9O1xuICBjb25zdCBkb2MgPSAoZ2xvYmFsVGhpcyBhcyB7ZG9jdW1lbnQ/OiBEb2N1bWVudH0pLmRvY3VtZW50O1xuICBjb25zdCB3aW4gPSAoZ2xvYmFsVGhpcyBhcyB7d2luZG93PzogV2luZG93fSkud2luZG93O1xuICBkb2M/LmFkZEV2ZW50TGlzdGVuZXIoXG4gICAgJ3Zpc2liaWxpdHljaGFuZ2UnLFxuICAgICgpID0+IHtcbiAgICAgIGlmIChkb2M/LnZpc2liaWxpdHlTdGF0ZSA9PT0gJ2hpZGRlbicpIHZvaWQgcnVuKCd2aXNpYmlsaXR5Y2hhbmdlJyk7XG4gICAgfSxcbiAgICBsaXN0ZW5lck9wdHMsXG4gICk7XG4gIHdpbj8uYWRkRXZlbnRMaXN0ZW5lcigncGFnZWhpZGUnLCAoKSA9PiB2b2lkIHJ1bigncGFnZWhpZGUnKSwgbGlzdGVuZXJPcHRzKTtcblxuICBjb25zdCByYXdJbnRlcnZhbCA9IG9wdGlvbnMuaW50ZXJ2YWxNcyA/PyAxMDAwMDtcbiAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRJbnRlcnZhbD4gfCBudWxsID0gbnVsbDtcbiAgaWYgKE51bWJlci5pc0Zpbml0ZShyYXdJbnRlcnZhbCkgJiYgcmF3SW50ZXJ2YWwgPiAwKSB7XG4gICAgY29uc3QgY2xhbXBlZE1zID0gTWF0aC5tYXgoMTAwMCwgcmF3SW50ZXJ2YWwpO1xuICAgIHRpbWVyID0gc2V0SW50ZXJ2YWwoKCkgPT4gdm9pZCBydW4oJ2ludGVydmFsJyksIGNsYW1wZWRNcyk7XG4gIH1cblxuICByZXR1cm4gKCkgPT4ge1xuICAgIGRpc3Bvc2VkID0gdHJ1ZTtcbiAgICBhYm9ydC5hYm9ydCgpO1xuICAgIGlmICh0aW1lciAhPT0gbnVsbCkgY2xlYXJJbnRlcnZhbCh0aW1lcik7XG4gIH07XG59XG5cbi8qKlxuICogU2hvd3Mgb3IgdXBkYXRlcyB0b3VjaCBjb250cm9scyBvbiBwaG9uZXMsIG9yIGhpZGVzIHRoZW0gd2hlbiBgbnVsbGAuXG4gKiBTYWZlIG5vLW9wIHdoZW4gdGhlIHRvdWNoLWdhbWVwYWQgc2NyaXB0IGlzIG5vdCBsb2FkZWQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzZXRUb3VjaENvbnRyb2xzKGNvbnRyb2xzOiBHYW1lcGFkQ29udHJvbHMgfCBudWxsKTogdm9pZCB7XG4gIHRyeSB7XG4gICAgKFxuICAgICAgZ2xvYmFsVGhpcyBhcyB7cGlsbG93Zm9ydD86IFBpbGxvd2ZvcnRHbG9iYWx9XG4gICAgKS5waWxsb3dmb3J0Py5nYW1lcGFkPy5zZXRDb250cm9scyhjb250cm9scyk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBpZiB0b3VjaC1nYW1lcGFkIGhvc3Qgc2NyaXB0IGlzIHVuYXZhaWxhYmxlLlxuICB9XG59XG4iLCAiLyoqXG4gKiBAZmlsZW92ZXJ2aWV3IEVuZ2luZS1hZ25vc3RpYyBXZWIgQXVkaW8gcGx1bWJpbmcgZm9yIFBpbGxvd2ZvcnQgV2ViIGdhbWVzLlxuICpcbiAqIEhhbmRsZXMgZmlyc3QtZ2VzdHVyZSBBdWRpb0NvbnRleHQgdW5sb2NrLCBpZnJhbWUtc2FmZSBgZmV0Y2goc3RyaW5nKWAgYXVkaW9cbiAqIGxvYWRpbmcsIGxvb3BpbmcgQkdNIHdpdGggY3Jvc3NmYWRlL3N0b3AsIHJhdGUtbGltaXRlZCBvbmUtc2hvdCBTRlgsIHZvbHVtZVxuICogYnVzZXMsIGFuZCBvcHRpb25hbCBtdXRlIHBlcnNpc3RlbmNlLiBDb250YWlucyBubyBwcmVzZXQgc291bmRzOyBleHBvc2VzXG4gKiBgY29udGV4dGAgYW5kIGBzZnhHYWluYC9gYmdtR2FpbmAgc28gZ2FtZXMgd2l0aCBjdXN0b20gV2ViIEF1ZGlvIHN5bnRocyBjYW5cbiAqIGNvbm5lY3QgaW50byB0aGUgc2FtZSB1bmxvY2tlZCwgbXV0ZS1hd2FyZSBidXMuXG4gKi9cblxuaW1wb3J0IHtsb2FkU3RhdGUsIHNhdmVTdGF0ZX0gZnJvbSAnQHBpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybSc7XG5cbi8qKiBPcHRpb25zIGZvciBjcmVhdGVBdWRpbygpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpb09wdGlvbnMge1xuICAvKiogSW5pdGlhbCBCR00gYnVzIGdhaW4gaW4gWzAsIDFdLiBEZWZhdWx0IDAuNS4gKi9cbiAgYmdtVm9sdW1lPzogbnVtYmVyO1xuICAvKiogSW5pdGlhbCBTRlggYnVzIGdhaW4gaW4gWzAsIDFdLiBEZWZhdWx0IDAuOC4gKi9cbiAgc2Z4Vm9sdW1lPzogbnVtYmVyO1xuICAvKiogSW5pdGlhbCBtdXRlIHN0YXRlIChvdmVycmlkZGVuIGlmIGBtdXRlU3RvcmFnZUtleWAgaGFzIGEgc2F2ZWQgdmFsdWUpLiAqL1xuICBtdXRlZD86IGJvb2xlYW47XG4gIC8qKiBXaGVuIHNldCwgbG9hZHMgYW5kIHBlcnNpc3RzIHRoZSBtdXRlIGJvb2xlYW4gdW5kZXIgdGhpcyBzdG9yYWdlIGtleS4gKi9cbiAgbXV0ZVN0b3JhZ2VLZXk/OiBzdHJpbmc7XG4gIC8qKiBEZWZhdWx0IG1pbmltdW0gbXMgYmV0d2VlbiBpZGVudGljYWwgU0ZYIHBsYXlzLiBEZWZhdWx0IDQwLiAqL1xuICBkZWZhdWx0U2Z4TWluR2FwTXM/OiBudW1iZXI7XG4gIC8qKiBUZXN0IGhvb2sgZm9yIHN1cHBseWluZyBhIGZha2UgQXVkaW9Db250ZXh0LiAqL1xuICBjcmVhdGVDb250ZXh0PzogKCkgPT4gQXVkaW9Db250ZXh0O1xuICAvKiogVGVzdCBob29rIGZvciB0aGUgbW9ub3RvbmljIGNsb2NrIChtcykuIERlZmF1bHRzIHRvIGBwZXJmb3JtYW5jZS5ub3dgLiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXI7XG59XG5cbi8qKiBPcHRpb25zIGZvciBwbGF5QmdtKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEJnbVBsYXlPcHRpb25zIHtcbiAgbG9vcD86IGJvb2xlYW47XG4gIC8qKiBQZXItdHJhY2sgZ2FpbiBtdWx0aXBsaWVyIGluIFswLCAxXS4gRGVmYXVsdCAxLiAqL1xuICB2b2x1bWU/OiBudW1iZXI7XG4gIC8qKiBPcHRpb25hbCBmYWRlLWluL291dCBkdXJhdGlvbiBpbiBtcy4gRGVmYXVsdCAwLiAqL1xuICBmYWRlTXM/OiBudW1iZXI7XG59XG5cbi8qKiBPcHRpb25zIGZvciBwbGF5U2Z4KCkuICovXG5leHBvcnQgaW50ZXJmYWNlIFNmeFBsYXlPcHRpb25zIHtcbiAgLyoqIFBlci1wbGF5IGdhaW4gbXVsdGlwbGllciBpbiBbMCwgMV0uIERlZmF1bHQgMS4gKi9cbiAgdm9sdW1lPzogbnVtYmVyO1xuICAvKiogQmFzZSBwbGF5YmFjayByYXRlLiBEZWZhdWx0IDEuICovXG4gIHJhdGU/OiBudW1iZXI7XG4gIC8qKiBSYW5kb20gXHUwMEIxIHBsYXliYWNrIHJhdGUgc3ByZWFkIChlLmcuIDAuMDggXHUyMTkyIFtyYXRlLTAuMDgsIHJhdGUrMC4wOF0pLiAqL1xuICBqaXR0ZXI/OiBudW1iZXI7XG4gIC8qKiBNaW5pbXVtIG1zIGJldHdlZW4gcGxheXMgb2YgdGhlIHNhbWUga2V5LiBEZWZhdWx0cyB0byBgZGVmYXVsdFNmeE1pbkdhcE1zYC4gKi9cbiAgbWluR2FwTXM/OiBudW1iZXI7XG59XG5cbi8qKiBIYW5kbGUgcmV0dXJuZWQgYnkgY3JlYXRlQXVkaW8oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9NYW5hZ2VyIHtcbiAgLyoqIFVubG9ja2VkIEF1ZGlvQ29udGV4dCAobnVsbCBiZWZvcmUgZmlyc3QgdW5sb2NrIG9yIHdoZW4gdW5zdXBwb3J0ZWQpLiAqL1xuICByZWFkb25seSBjb250ZXh0OiBBdWRpb0NvbnRleHQgfCBudWxsO1xuICAvKiogQkdNIGdhaW4gYnVzIGZvciBjdXN0b20gcm91dGluZy4gKi9cbiAgcmVhZG9ubHkgYmdtR2FpbjogR2Fpbk5vZGUgfCBudWxsO1xuICAvKiogU0ZYIGdhaW4gYnVzIGZvciBjdXN0b20gV2ViIEF1ZGlvIHN5bnRocy4gKi9cbiAgcmVhZG9ubHkgc2Z4R2FpbjogR2Fpbk5vZGUgfCBudWxsO1xuICAvKiogTGF6aWx5IGNyZWF0ZXMgYW5kIHJlc3VtZXMgdGhlIEF1ZGlvQ29udGV4dDsgc2FmZSB0byBjYWxsIHJlcGVhdGVkbHkuICovXG4gIHVubG9jaygpOiBQcm9taXNlPHZvaWQ+O1xuICAvKiogUHJlbG9hZHMgbmFtZWQgYXVkaW8gVVJMcyBpbiBwYXJhbGxlbDsgbmV2ZXIgcmVqZWN0cyBvbiBtaXNzaW5nIGZpbGVzLiAqL1xuICBsb2FkKFxuICAgIHRyYWNrczogUmVjb3JkPHN0cmluZywgc3RyaW5nIHwgVVJMPixcbiAgKTogUHJvbWlzZTx7bG9hZGVkOiBzdHJpbmdbXTsgZmFpbGVkOiBzdHJpbmdbXX0+O1xuICAvKiogUGxheXMgYSBwcmVsb2FkZWQga2V5IG9yIFVSTCBhcyBsb29waW5nIEJHTS4gKi9cbiAgcGxheUJnbShrZXlPclVybDogc3RyaW5nLCBvcHRpb25zPzogQmdtUGxheU9wdGlvbnMpOiB2b2lkO1xuICAvKiogU3RvcHMgYWN0aXZlIEJHTSAod2l0aCBvcHRpb25hbCBmYWRlLW91dCBpbiBtcykuICovXG4gIHN0b3BCZ20oZmFkZU1zPzogbnVtYmVyKTogdm9pZDtcbiAgLyoqIFBsYXlzIGEgcHJlbG9hZGVkIGtleSBvciBVUkwgYXMgYSBvbmUtc2hvdCBTRlguICovXG4gIHBsYXlTZngoa2V5T3JVcmw6IHN0cmluZywgb3B0aW9ucz86IFNmeFBsYXlPcHRpb25zKTogdm9pZDtcbiAgc2V0TXV0ZWQobXV0ZWQ6IGJvb2xlYW4pOiB2b2lkO1xuICB0b2dnbGVNdXRlKCk6IGJvb2xlYW47XG4gIGlzTXV0ZWQoKTogYm9vbGVhbjtcbiAgc2V0QmdtVm9sdW1lKHZvbHVtZTogbnVtYmVyKTogdm9pZDtcbiAgc2V0U2Z4Vm9sdW1lKHZvbHVtZTogbnVtYmVyKTogdm9pZDtcbiAgLyoqIFN0b3BzIGF1ZGlvLCByZW1vdmVzIGdlc3R1cmUgbGlzdGVuZXJzLCBhbmQgY2xvc2VzIHRoZSBBdWRpb0NvbnRleHQuICovXG4gIGRpc3Bvc2UoKTogdm9pZDtcbn1cblxuZnVuY3Rpb24gY2xhbXAwMSh2OiBudW1iZXIpOiBudW1iZXIge1xuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHYpID8gTWF0aC5taW4oMSwgTWF0aC5tYXgoMCwgdikpIDogMDtcbn1cblxuYXN5bmMgZnVuY3Rpb24gcmVhZFNhdmVkTXV0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbiB8IG51bGw+IHtcbiAgY29uc3QgdmFsID0gYXdhaXQgbG9hZFN0YXRlPGJvb2xlYW4gfCBudWxsPihrZXksIG51bGwpO1xuICByZXR1cm4gdHlwZW9mIHZhbCA9PT0gJ2Jvb2xlYW4nID8gdmFsIDogbnVsbDtcbn1cblxuZnVuY3Rpb24gd3JpdGVTYXZlZE11dGUoa2V5OiBzdHJpbmcsIG11dGVkOiBib29sZWFuKTogdm9pZCB7XG4gIHZvaWQgc2F2ZVN0YXRlKGtleSwgbXV0ZWQpO1xufVxuXG4vKiogQ3JlYXRlcyBhbiBlbmdpbmUtYWdub3N0aWMgV2ViIEF1ZGlvIG1hbmFnZXIgd2l0aCBhdXRvbWF0aWMgZ2VzdHVyZSB1bmxvY2suICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQXVkaW8ob3B0aW9uczogQXVkaW9PcHRpb25zID0ge30pOiBBdWRpb01hbmFnZXIge1xuICBsZXQgYmdtVm9sdW1lID0gY2xhbXAwMShvcHRpb25zLmJnbVZvbHVtZSA/PyAwLjUpO1xuICBsZXQgc2Z4Vm9sdW1lID0gY2xhbXAwMShvcHRpb25zLnNmeFZvbHVtZSA/PyAwLjgpO1xuICBsZXQgbXV0ZWQgPSBCb29sZWFuKG9wdGlvbnMubXV0ZWQgPz8gZmFsc2UpO1xuICBjb25zdCBtdXRlU3RvcmFnZUtleSA9IG9wdGlvbnMubXV0ZVN0b3JhZ2VLZXk7XG4gIGNvbnN0IGRlZmF1bHRTZnhNaW5HYXBNcyA9IE1hdGgubWF4KDAsIG9wdGlvbnMuZGVmYXVsdFNmeE1pbkdhcE1zID8/IDQwKTtcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gKCgpID0+IHBlcmZvcm1hbmNlLm5vdygpKTtcblxuICBsZXQgY3R4OiBBdWRpb0NvbnRleHQgfCBudWxsID0gbnVsbDtcbiAgbGV0IG1hc3RlckdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZ21HYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgc2Z4R2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IGRpc3Bvc2VkID0gZmFsc2U7XG4gIGxldCBtdXRlRXhwbGljaXRseVNldCA9IGZhbHNlO1xuXG4gIGNvbnN0IHJhd0J5dGVzID0gbmV3IE1hcDxzdHJpbmcsIEFycmF5QnVmZmVyPigpO1xuICBjb25zdCBkZWNvZGVkID0gbmV3IE1hcDxzdHJpbmcsIEF1ZGlvQnVmZmVyPigpO1xuICBjb25zdCBwZW5kaW5nTG9hZHMgPSBuZXcgTWFwPHN0cmluZywgUHJvbWlzZTx2b2lkPj4oKTtcbiAgY29uc3QgcmVnaXN0ZXJlZEtleXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgY29uc3QgcGVuZGluZ0RlY29kZXMgPSBuZXcgTWFwPHN0cmluZywgUHJvbWlzZTxBdWRpb0J1ZmZlciB8IG51bGw+PigpO1xuICBjb25zdCBsYXN0U2Z4QXQgPSBuZXcgTWFwPHN0cmluZywgbnVtYmVyPigpO1xuXG4gIGxldCBjdXJyZW50QmdtOiB7XG4gICAga2V5OiBzdHJpbmc7XG4gICAgc291cmNlOiBBdWRpb0J1ZmZlclNvdXJjZU5vZGU7XG4gICAgZ2FpbjogR2Fpbk5vZGU7XG4gIH0gfCBudWxsID0gbnVsbDtcbiAgbGV0IHBlbmRpbmdCZ206IHtrZXk6IHN0cmluZzsgb3B0czogQmdtUGxheU9wdGlvbnN9IHwgbnVsbCA9IG51bGw7XG4gIGxldCBsb2FkaW5nQmdtS2V5OiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbiAgbGV0IGJnbUdlbmVyYXRpb24gPSAwO1xuXG4gIGlmIChtdXRlU3RvcmFnZUtleSkge1xuICAgIHZvaWQgcmVhZFNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSkudGhlbigoc2F2ZWQpID0+IHtcbiAgICAgIGlmICghZGlzcG9zZWQgJiYgIW11dGVFeHBsaWNpdGx5U2V0ICYmIHNhdmVkICE9PSBudWxsKSB7XG4gICAgICAgIG11dGVkID0gc2F2ZWQ7XG4gICAgICAgIHN5bmNHYWlucygpO1xuICAgICAgfVxuICAgIH0pO1xuICB9XG5cbiAgZnVuY3Rpb24gc3luY0dhaW5zKCk6IHZvaWQge1xuICAgIGlmIChtYXN0ZXJHYWluKSBtYXN0ZXJHYWluLmdhaW4udmFsdWUgPSBtdXRlZCA/IDAgOiAxO1xuICAgIGlmIChiZ21HYWluKSBiZ21HYWluLmdhaW4udmFsdWUgPSBiZ21Wb2x1bWU7XG4gICAgaWYgKHNmeEdhaW4pIHNmeEdhaW4uZ2Fpbi52YWx1ZSA9IHNmeFZvbHVtZTtcbiAgfVxuXG4gIGZ1bmN0aW9uIGVuc3VyZUNvbnRleHQoKTogQXVkaW9Db250ZXh0IHwgbnVsbCB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICBpZiAoY3R4KSByZXR1cm4gY3R4O1xuICAgIGNvbnN0IGN0b3IgPVxuICAgICAgb3B0aW9ucy5jcmVhdGVDb250ZXh0ID8/XG4gICAgICAoKCkgPT4ge1xuICAgICAgICBjb25zdCBBdWRpb0N0eCA9XG4gICAgICAgICAgZ2xvYmFsVGhpcy5BdWRpb0NvbnRleHQgPz9cbiAgICAgICAgICAoZ2xvYmFsVGhpcyBhcyB7d2Via2l0QXVkaW9Db250ZXh0PzogdHlwZW9mIEF1ZGlvQ29udGV4dH0pXG4gICAgICAgICAgICAud2Via2l0QXVkaW9Db250ZXh0O1xuICAgICAgICBpZiAoIUF1ZGlvQ3R4KSB0aHJvdyBuZXcgRXJyb3IoJ0F1ZGlvQ29udGV4dCB1bmF2YWlsYWJsZScpO1xuICAgICAgICByZXR1cm4gbmV3IEF1ZGlvQ3R4KCk7XG4gICAgICB9KTtcbiAgICB0cnkge1xuICAgICAgY3R4ID0gY3RvcigpO1xuICAgICAgbWFzdGVyR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBiZ21HYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIHNmeEdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgYmdtR2Fpbi5jb25uZWN0KG1hc3RlckdhaW4pO1xuICAgICAgc2Z4R2Fpbi5jb25uZWN0KG1hc3RlckdhaW4pO1xuICAgICAgbWFzdGVyR2Fpbi5jb25uZWN0KGN0eC5kZXN0aW5hdGlvbik7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIHJldHVybiBjdHg7XG4gICAgfSBjYXRjaCB7XG4gICAgICBjdHggPSBudWxsO1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gZmV0Y2hCeXRlcyh1cmw6IHN0cmluZyB8IFVSTCk6IFByb21pc2U8QXJyYXlCdWZmZXIgfCBudWxsPiB7XG4gICAgdHJ5IHtcbiAgICAgIC8vIFBsYWluIHN0cmluZyBmZXRjaCgpIHdvcmtzIGluc2lkZSB0aGUgYmxvYjogcHJldmlldyBpZnJhbWUgYnJpZGdlLlxuICAgICAgY29uc3QgcmVzID0gYXdhaXQgZmV0Y2goU3RyaW5nKHVybCkpO1xuICAgICAgaWYgKCFyZXMub2spIHJldHVybiBudWxsO1xuICAgICAgcmV0dXJuIGF3YWl0IHJlcy5hcnJheUJ1ZmZlcigpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gcmVzb2x2ZUJ1ZmZlcihrZXlPclVybDogc3RyaW5nKTogUHJvbWlzZTxBdWRpb0J1ZmZlciB8IG51bGw+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgIGNvbnN0IGNhY2hlZCA9IGRlY29kZWQuZ2V0KGtleU9yVXJsKTtcbiAgICBpZiAoY2FjaGVkKSByZXR1cm4gY2FjaGVkO1xuICAgIGNvbnN0IGluZmxpZ2h0ID0gcGVuZGluZ0RlY29kZXMuZ2V0KGtleU9yVXJsKTtcbiAgICBpZiAoaW5mbGlnaHQpIHJldHVybiBpbmZsaWdodDtcblxuICAgIGNvbnN0IHRhc2sgPSAoYXN5bmMgKCkgPT4ge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgcGVuZGluZ0xvYWQgPSBwZW5kaW5nTG9hZHMuZ2V0KGtleU9yVXJsKTtcbiAgICAgICAgaWYgKHBlbmRpbmdMb2FkKSB7XG4gICAgICAgICAgYXdhaXQgcGVuZGluZ0xvYWQ7XG4gICAgICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICBjb25zdCBhZnRlckxvYWQgPSBkZWNvZGVkLmdldChrZXlPclVybCk7XG4gICAgICAgICAgaWYgKGFmdGVyTG9hZCkgcmV0dXJuIGFmdGVyTG9hZDtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICAgICAgaWYgKCFhdWRpb0N0eCkgcmV0dXJuIG51bGw7XG4gICAgICAgIGxldCBieXRlcyA9IHJhd0J5dGVzLmdldChrZXlPclVybCk7XG4gICAgICAgIGlmICghYnl0ZXMpIHtcbiAgICAgICAgICBpZiAocmVnaXN0ZXJlZEtleXMuaGFzKGtleU9yVXJsKSkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgY29uc3QgZmV0Y2hlZCA9IGF3YWl0IGZldGNoQnl0ZXMoa2V5T3JVcmwpO1xuICAgICAgICAgIGlmICghZmV0Y2hlZCB8fCBkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgYnl0ZXMgPSBmZXRjaGVkO1xuICAgICAgICB9XG4gICAgICAgIC8vIFNsaWNlIHNvIGRlY29kZUF1ZGlvRGF0YSBkZXRhY2hpbmcgdGhlIGJ1ZmZlciBkb2VzIG5vdCBjb3JydXB0IGNhY2hlLlxuICAgICAgICBjb25zdCBidWYgPSBhd2FpdCBhdWRpb0N0eC5kZWNvZGVBdWRpb0RhdGEoYnl0ZXMuc2xpY2UoMCkpO1xuICAgICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICByYXdCeXRlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgICBkZWNvZGVkLnNldChrZXlPclVybCwgYnVmKTtcbiAgICAgICAgcmV0dXJuIGJ1ZjtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICByYXdCeXRlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgICByZXR1cm4gbnVsbDtcbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHBlbmRpbmdEZWNvZGVzLmRlbGV0ZShrZXlPclVybCk7XG4gICAgICB9XG4gICAgfSkoKTtcbiAgICBwZW5kaW5nRGVjb2Rlcy5zZXQoa2V5T3JVcmwsIHRhc2spO1xuICAgIHJldHVybiB0YXNrO1xuICB9XG5cbiAgZnVuY3Rpb24gc3RvcEJnbShmYWRlTXMgPSAwKTogdm9pZCB7XG4gICAgYmdtR2VuZXJhdGlvbisrO1xuICAgIHBlbmRpbmdCZ20gPSBudWxsO1xuICAgIGxvYWRpbmdCZ21LZXkgPSBudWxsO1xuICAgIGlmICghY3VycmVudEJnbSkgcmV0dXJuO1xuICAgIGNvbnN0IGFjdGl2ZSA9IGN1cnJlbnRCZ207XG4gICAgY3VycmVudEJnbSA9IG51bGw7XG4gICAgdHJ5IHtcbiAgICAgIGlmIChmYWRlTXMgPiAwICYmIGN0eCAmJiBhY3RpdmUuZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKSB7XG4gICAgICAgIGNvbnN0IHQgPSBjdHguY3VycmVudFRpbWU7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4uY2FuY2VsU2NoZWR1bGVkVmFsdWVzPy4odCk7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4uc2V0VmFsdWVBdFRpbWU/LihhY3RpdmUuZ2Fpbi5nYWluLnZhbHVlLCB0KTtcbiAgICAgICAgYWN0aXZlLmdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSgwLCB0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICAgIGFjdGl2ZS5zb3VyY2Uuc3RvcCh0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBhY3RpdmUuc291cmNlLnN0b3AoKTtcbiAgICAgIH1cbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIFNvdXJjZSBtYXkgYWxyZWFkeSBoYXZlIGVuZGVkLlxuICAgIH1cbiAgfVxuXG4gIGZ1bmN0aW9uIHN0YXJ0QmdtTm93KGtleTogc3RyaW5nLCBvcHRzOiBCZ21QbGF5T3B0aW9ucywgZ2VuOiBudW1iZXIpOiB2b2lkIHtcbiAgICBsb2FkaW5nQmdtS2V5ID0ga2V5O1xuICAgIHZvaWQgcmVzb2x2ZUJ1ZmZlcihrZXkpLnRoZW4oKGJ1ZmZlcikgPT4ge1xuICAgICAgaWYgKGdlbiA9PT0gYmdtR2VuZXJhdGlvbiAmJiBsb2FkaW5nQmdtS2V5ID09PSBrZXkpIHtcbiAgICAgICAgbG9hZGluZ0JnbUtleSA9IG51bGw7XG4gICAgICB9XG4gICAgICBpZiAoZGlzcG9zZWQgfHwgZ2VuICE9PSBiZ21HZW5lcmF0aW9uIHx8ICFidWZmZXIgfHwgIWN0eCB8fCAhYmdtR2Fpbikge1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBpZiAoY3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgICBwZW5kaW5nQmdtID0ge2tleSwgb3B0c307XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHNvdXJjZSA9IGN0eC5jcmVhdGVCdWZmZXJTb3VyY2UoKTtcbiAgICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgY29uc3QgdGFyZ2V0Vm9sID0gY2xhbXAwMShvcHRzLnZvbHVtZSA/PyAxKTtcbiAgICAgIHNvdXJjZS5idWZmZXIgPSBidWZmZXI7XG4gICAgICBzb3VyY2UubG9vcCA9IG9wdHMubG9vcCA/PyB0cnVlO1xuICAgICAgc291cmNlLmNvbm5lY3QoZ2Fpbik7XG4gICAgICBnYWluLmNvbm5lY3QoYmdtR2Fpbik7XG4gICAgICBjb25zdCBmYWRlTXMgPSBNYXRoLm1heCgwLCBvcHRzLmZhZGVNcyA/PyAwKTtcbiAgICAgIGlmIChmYWRlTXMgPiAwICYmIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSkge1xuICAgICAgICBjb25zdCB0ID0gY3R4LmN1cnJlbnRUaW1lO1xuICAgICAgICBnYWluLmdhaW4uc2V0VmFsdWVBdFRpbWU/LigwLCB0KTtcbiAgICAgICAgZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKHRhcmdldFZvbCwgdCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgZ2Fpbi5nYWluLnZhbHVlID0gdGFyZ2V0Vm9sO1xuICAgICAgfVxuICAgICAgc291cmNlLm9uZW5kZWQgPSAoKSA9PiB7XG4gICAgICAgIGlmIChjdXJyZW50QmdtPy5zb3VyY2UgPT09IHNvdXJjZSkge1xuICAgICAgICAgIGN1cnJlbnRCZ20gPSBudWxsO1xuICAgICAgICB9XG4gICAgICB9O1xuICAgICAgc291cmNlLnN0YXJ0KCk7XG4gICAgICBjdXJyZW50QmdtID0ge2tleSwgc291cmNlLCBnYWlufTtcbiAgICB9KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHBsYXlCZ20oa2V5T3JVcmw6IHN0cmluZywgb3B0czogQmdtUGxheU9wdGlvbnMgPSB7fSk6IHZvaWQge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIGlmIChjdXJyZW50QmdtPy5rZXkgPT09IGtleU9yVXJsIHx8IGxvYWRpbmdCZ21LZXkgPT09IGtleU9yVXJsKSByZXR1cm47XG4gICAgc3RvcEJnbShvcHRzLmZhZGVNcyA/PyAwKTtcbiAgICBjb25zdCBnZW4gPSArK2JnbUdlbmVyYXRpb247XG4gICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgaWYgKCFhdWRpb0N0eCB8fCBhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgIHBlbmRpbmdCZ20gPSB7a2V5OiBrZXlPclVybCwgb3B0c307XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHN0YXJ0QmdtTm93KGtleU9yVXJsLCBvcHRzLCBnZW4pO1xuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gdW5sb2NrKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgIGlmICghYXVkaW9DdHgpIHJldHVybjtcbiAgICBpZiAoYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBhdWRpb0N0eC5yZXN1bWUoKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgfVxuICAgIGlmIChhdWRpb0N0eC5zdGF0ZSA9PT0gJ3J1bm5pbmcnKSB7XG4gICAgICBhYm9ydC5hYm9ydCgpO1xuICAgICAgaWYgKHBlbmRpbmdCZ20gJiYgIWRpc3Bvc2VkKSB7XG4gICAgICAgIGNvbnN0IHtrZXksIG9wdHN9ID0gcGVuZGluZ0JnbTtcbiAgICAgICAgcGVuZGluZ0JnbSA9IG51bGw7XG4gICAgICAgIHN0YXJ0QmdtTm93KGtleSwgb3B0cywgYmdtR2VuZXJhdGlvbik7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgY29uc3QgYWJvcnQgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IHdpbiA9IChnbG9iYWxUaGlzIGFzIHt3aW5kb3c/OiBXaW5kb3d9KS53aW5kb3c7XG4gIGlmICh3aW4/LmFkZEV2ZW50TGlzdGVuZXIpIHtcbiAgICBjb25zdCBvbkdlc3R1cmUgPSAoKSA9PiB7XG4gICAgICB2b2lkIHVubG9jaygpO1xuICAgIH07XG4gICAgd2luLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgb25HZXN0dXJlLCB7c2lnbmFsOiBhYm9ydC5zaWduYWx9KTtcbiAgICB3aW4uYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIG9uR2VzdHVyZSwge3NpZ25hbDogYWJvcnQuc2lnbmFsfSk7XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGdldCBjb250ZXh0KCkge1xuICAgICAgcmV0dXJuIGN0eDtcbiAgICB9LFxuICAgIGdldCBiZ21HYWluKCkge1xuICAgICAgcmV0dXJuIGJnbUdhaW47XG4gICAgfSxcbiAgICBnZXQgc2Z4R2FpbigpIHtcbiAgICAgIHJldHVybiBzZnhHYWluO1xuICAgIH0sXG4gICAgdW5sb2NrLFxuICAgIGFzeW5jIGxvYWQodHJhY2tzKSB7XG4gICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiB7bG9hZGVkOiBbXSwgZmFpbGVkOiBPYmplY3Qua2V5cyh0cmFja3MpfTtcbiAgICAgIGNvbnN0IGxvYWRlZDogc3RyaW5nW10gPSBbXTtcbiAgICAgIGNvbnN0IGZhaWxlZDogc3RyaW5nW10gPSBbXTtcbiAgICAgIGF3YWl0IFByb21pc2UuYWxsKFxuICAgICAgICBPYmplY3QuZW50cmllcyh0cmFja3MpLm1hcCgoW2tleSwgdXJsXSkgPT4ge1xuICAgICAgICAgIHJlZ2lzdGVyZWRLZXlzLmFkZChrZXkpO1xuICAgICAgICAgIGNvbnN0IHRhc2sgPSAoYXN5bmMgKCkgPT4ge1xuICAgICAgICAgICAgY29uc3QgYnl0ZXMgPSBhd2FpdCBmZXRjaEJ5dGVzKHVybCk7XG4gICAgICAgICAgICBpZiAoIWJ5dGVzIHx8IGRpc3Bvc2VkKSB7XG4gICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGlmIChjdHgpIHtcbiAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICBjb25zdCBidWYgPSBhd2FpdCBjdHguZGVjb2RlQXVkaW9EYXRhKGJ5dGVzLnNsaWNlKDApKTtcbiAgICAgICAgICAgICAgICBpZiAoZGlzcG9zZWQpIHtcbiAgICAgICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGRlY29kZWQuc2V0KGtleSwgYnVmKTtcbiAgICAgICAgICAgICAgICBsb2FkZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgICAgICAgZmFpbGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIHJhd0J5dGVzLnNldChrZXksIGJ5dGVzKTtcbiAgICAgICAgICAgIGxvYWRlZC5wdXNoKGtleSk7XG4gICAgICAgICAgfSkoKTtcbiAgICAgICAgICBjb25zdCB0cmFja2VkID0gdGFzay5maW5hbGx5KCgpID0+IHtcbiAgICAgICAgICAgIGlmIChwZW5kaW5nTG9hZHMuZ2V0KGtleSkgPT09IHRyYWNrZWQpIHtcbiAgICAgICAgICAgICAgcGVuZGluZ0xvYWRzLmRlbGV0ZShrZXkpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH0pO1xuICAgICAgICAgIHBlbmRpbmdMb2Fkcy5zZXQoa2V5LCB0cmFja2VkKTtcbiAgICAgICAgICByZXR1cm4gdHJhY2tlZDtcbiAgICAgICAgfSksXG4gICAgICApO1xuICAgICAgcmV0dXJuIHtsb2FkZWQsIGZhaWxlZH07XG4gICAgfSxcbiAgICBwbGF5QmdtLFxuICAgIHN0b3BCZ20sXG4gICAgcGxheVNmeChrZXlPclVybCwgb3B0cyA9IHt9KSB7XG4gICAgICBpZiAoZGlzcG9zZWQgfHwgbXV0ZWQpIHJldHVybjtcbiAgICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgICAgaWYgKCFhdWRpb0N0eCB8fCBhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcgfHwgIXNmeEdhaW4pIHJldHVybjtcbiAgICAgIGNvbnN0IG1pbkdhcCA9IG9wdHMubWluR2FwTXMgPz8gZGVmYXVsdFNmeE1pbkdhcE1zO1xuICAgICAgY29uc3QgdCA9IG5vdygpO1xuICAgICAgY29uc3QgcHJldiA9IGxhc3RTZnhBdC5nZXQoa2V5T3JVcmwpO1xuICAgICAgaWYgKG1pbkdhcCA+IDAgJiYgcHJldiAhPT0gdW5kZWZpbmVkICYmIHQgLSBwcmV2IDwgbWluR2FwKSByZXR1cm47XG4gICAgICBsYXN0U2Z4QXQuc2V0KGtleU9yVXJsLCB0KTtcblxuICAgICAgdm9pZCByZXNvbHZlQnVmZmVyKGtleU9yVXJsKS50aGVuKChidWZmZXIpID0+IHtcbiAgICAgICAgaWYgKGRpc3Bvc2VkIHx8IG11dGVkIHx8ICFidWZmZXIgfHwgIWN0eCB8fCAhc2Z4R2FpbikgcmV0dXJuO1xuICAgICAgICBjb25zdCBzb3VyY2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgICBzb3VyY2UuYnVmZmVyID0gYnVmZmVyO1xuICAgICAgICBjb25zdCBiYXNlUmF0ZSA9IG9wdHMucmF0ZSA/PyAxO1xuICAgICAgICBjb25zdCBqaXR0ZXIgPSBvcHRzLmppdHRlciA/PyAwO1xuICAgICAgICBpZiAoc291cmNlLnBsYXliYWNrUmF0ZSkge1xuICAgICAgICAgIHNvdXJjZS5wbGF5YmFja1JhdGUudmFsdWUgPVxuICAgICAgICAgICAgaml0dGVyID4gMFxuICAgICAgICAgICAgICA/IE1hdGgubWF4KDAuMjUsIGJhc2VSYXRlICsgKE1hdGgucmFuZG9tKCkgKiAyIC0gMSkgKiBqaXR0ZXIpXG4gICAgICAgICAgICAgIDogYmFzZVJhdGU7XG4gICAgICAgIH1cbiAgICAgICAgZ2Fpbi5nYWluLnZhbHVlID0gY2xhbXAwMShvcHRzLnZvbHVtZSA/PyAxKTtcbiAgICAgICAgc291cmNlLmNvbm5lY3QoZ2Fpbik7XG4gICAgICAgIGdhaW4uY29ubmVjdChzZnhHYWluKTtcbiAgICAgICAgc291cmNlLnN0YXJ0KCk7XG4gICAgICB9KTtcbiAgICB9LFxuICAgIHNldE11dGVkKG5leHQpIHtcbiAgICAgIG11dGVFeHBsaWNpdGx5U2V0ID0gdHJ1ZTtcbiAgICAgIG11dGVkID0gQm9vbGVhbihuZXh0KTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgaWYgKG11dGVTdG9yYWdlS2V5KSB3cml0ZVNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSwgbXV0ZWQpO1xuICAgIH0sXG4gICAgdG9nZ2xlTXV0ZSgpIHtcbiAgICAgIG11dGVFeHBsaWNpdGx5U2V0ID0gdHJ1ZTtcbiAgICAgIG11dGVkID0gIW11dGVkO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHdyaXRlU2F2ZWRNdXRlKG11dGVTdG9yYWdlS2V5LCBtdXRlZCk7XG4gICAgICByZXR1cm4gbXV0ZWQ7XG4gICAgfSxcbiAgICBpc011dGVkOiAoKSA9PiBtdXRlZCxcbiAgICBzZXRCZ21Wb2x1bWUodm9sdW1lKSB7XG4gICAgICBiZ21Wb2x1bWUgPSBjbGFtcDAxKHZvbHVtZSk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICB9LFxuICAgIHNldFNmeFZvbHVtZSh2b2x1bWUpIHtcbiAgICAgIHNmeFZvbHVtZSA9IGNsYW1wMDEodm9sdW1lKTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgIH0sXG4gICAgZGlzcG9zZSgpIHtcbiAgICAgIGRpc3Bvc2VkID0gdHJ1ZTtcbiAgICAgIHN0b3BCZ20oKTtcbiAgICAgIGFib3J0LmFib3J0KCk7XG4gICAgICBjb25zdCB0b0Nsb3NlID0gY3R4O1xuICAgICAgY3R4ID0gbnVsbDtcbiAgICAgIG1hc3RlckdhaW4gPSBudWxsO1xuICAgICAgYmdtR2FpbiA9IG51bGw7XG4gICAgICBzZnhHYWluID0gbnVsbDtcbiAgICAgIHZvaWQgdG9DbG9zZT8uY2xvc2U/LigpLmNhdGNoKCgpID0+IHt9KTtcbiAgICB9LFxuICB9O1xufVxuIiwgImltcG9ydCB0eXBlIHsgUHJvamVjdERhdGEsIFNlY3Rpb25JZCwgVGVjaENhdGVnb3J5LCBUZWNoTm9kZURhdGEsIFpvbmVDYW1lcmFDb25maWcgfSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGNvbnN0IFBST0ZJTEUgPSB7XG4gIG5hbWU6ICdTYWxlayBNYXN1ZCBQYXJ2ZXonLFxuICBicmFuZDogJ1BBUlZFWi5ERVYnLFxuICB3b3Jrc3BhY2VUaXRsZTogJ1BhcnZleiBOZXVyYWwgV29ya3NwYWNlJyxcbiAgYXZhaWxhYmlsaXR5OiAnT3BlbiB0byBBSS9NTCAmIEZ1bGwtU3RhY2sgUm9sZXMnLFxuICBsb2NhdGlvbjogJ1JlbW90ZSAvIEh5YnJpZCBcdTAwQjcgR2xvYmFsIENvbGxhYm9yYXRpb24nLFxuICB0YWdsaW5lOiAnQUkvTUwgRW5naW5lZXIgfCBGdWxsLVN0YWNrIERldmVsb3BlciB8IE1MT3BzJyxcbiAgYmlvOiAnQXJjaGl0ZWN0aW5nIHByb2R1Y3Rpb24gQUkvTUwgcGlwZWxpbmVzLCBoaWdoLXRocm91Z2hwdXQgYXN5bmMgRmFzdEFQSSBiYWNrZW5kcywgYW5kIHJlc3BvbnNpdmUgTmV4dC5qcyAmIFJlYWN0IHdlYiBhcHBsaWNhdGlvbnMgYnVpbHQgZm9yIHNjYWxlLicsXG4gIGltcGFjdEhpZ2hsaWdodHM6IFtcbiAgICB7IHZhbHVlOiAnPCAxOG1zJywgbGFiZWw6ICdBc3luYyBBUEkgUDk1JyB9LFxuICAgIHsgdmFsdWU6ICdQeVRvcmNoJywgbGFiZWw6ICdFbmQtdG8tRW5kIE1MT3BzJyB9LFxuICAgIHsgdmFsdWU6ICc5OC8xMDAnLCBsYWJlbDogJ05leHQuanMgV2ViIFBlcmYnIH0sXG4gIF0sXG4gIGNvbnRhY3Q6IHtcbiAgICB3ZWJzaXRlOiAncGFydmV6LmRldicsXG4gICAgd2Vic2l0ZVVybDogJ2h0dHBzOi8vcGFydmV6LmRldicsXG4gICAgZW1haWw6ICdzYWxla21hc3VkcGFydmV6QGdtYWlsLmNvbScsXG4gICAgd2hhdHNhcHA6ICcrODgwMTgyOTEzNDg0NCcsXG4gICAgd2hhdHNhcHBVcmw6ICdodHRwczovL3dhLm1lLzg4MDE4MjkxMzQ4NDQnLFxuICB9LFxuICByZXN1bWU6IHtcbiAgICBoZWFkbGluZTogJ0FJL01MIEVuZ2luZWVyIFx1MDBCNyBGdWxsLVN0YWNrIERldmVsb3BlciBcdTAwQjcgTUxPcHMgU3BlY2lhbGlzdCcsXG4gICAgc3VtbWFyeTpcbiAgICAgICdQcm9kdWN0aW9uLWZvY3VzZWQgZW5naW5lZXIgYnJpZGdpbmcgZGVlcCBsZWFybmluZyBzeXN0ZW1zIGFuZCBmdWxsLXN0YWNrIHdlYiBwcm9kdWN0cy4gRXhwZXJpZW5jZWQgaW4gZGVzaWduaW5nIGxvdy1sYXRlbmN5IGFzeW5jIEZhc3RBUEkgKyBQb3N0Z3JlU1FMIGFyY2hpdGVjdHVyZXMsIGNvbnRhaW5lcml6ZWQgUHlUb3JjaCB0cmFpbmluZyAmIHNlcnZpbmcgcGlwZWxpbmVzLCBhbmQgaGlnaC1jb252ZXJ0aW5nIE5leHQuanMvVHlwZVNjcmlwdCB3ZWIgcGxhdGZvcm1zIHdpdGggcmVhbC13b3JsZCBwYXltZW50IGludGVncmF0aW9ucy4nLFxuICAgIGNvcmVTa2lsbHM6IFtcbiAgICAgIHtcbiAgICAgICAgZ3JvdXA6ICdBSSAvIE1MICYgTUxPcHMnLFxuICAgICAgICBpdGVtczogJ1B5VG9yY2gsIERlZXAgTGVhcm5pbmcgUGlwZWxpbmVzLCBUb3JjaFNjcmlwdC9PTk5YIFNlcnZpbmcsIEV4cGVyaW1lbnQgVHJhY2tpbmcsIE1vZGVsIEV2YWx1YXRpb24gJiBEcmlmdCBNb25pdG9yaW5nJyxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGdyb3VwOiAnQmFja2VuZCAmIERhdGEnLFxuICAgICAgICBpdGVtczogJ1B5dGhvbiwgRmFzdEFQSSwgQXN5bmMgU1FMQWxjaGVteSAyLjAsIFBvc3RncmVTUUwsIEFsZW1iaWMsIFByaXNtYSBPUk0sIE5vZGUuanMsIEpXVC9PQXV0aDIsIFJlZGlzIFJhdGUgTGltaXRpbmcnLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgZ3JvdXA6ICdGcm9udGVuZCAmIFByb2R1Y3QnLFxuICAgICAgICBpdGVtczogJ05leHQuanMgKEFwcCBSb3V0ZXIgLyBTU1IgLyBJU1IpLCBSZWFjdCwgVHlwZVNjcmlwdCwgVGFpbHdpbmQgQ1NTLCBQYXltZW50IEdhdGV3YXkgSW50ZWdyYXRpb24gKE5hZ2FkIE1lcmNoYW50IEFQSSknLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgZ3JvdXA6ICdJbmZyYXN0cnVjdHVyZSAmIFRvb2xpbmcnLFxuICAgICAgICBpdGVtczogJ0RvY2tlciwgUm9vdGxlc3MgUG9kbWFuLCBMaW51eCAoRmVkb3JhKSwgR2l0IENJL0NELCBWZXJjZWwsIFJlbmRlciwgU3RydWN0dXJlZCBPYnNlcnZhYmlsaXR5JyxcbiAgICAgIH0sXG4gICAgXSxcbiAgICBleHBlcmllbmNlSGlnaGxpZ2h0czogW1xuICAgICAge1xuICAgICAgICB0aXRsZTogJ1Byb2R1Y3Rpb24gRmFzdEFQSSArIFBvc3RncmVTUUwgQmFja2VuZCcsXG4gICAgICAgIHJvbGU6ICdMZWFkIEJhY2tlbmQgJiBJbmZyYXN0cnVjdHVyZSBFbmdpbmVlcicsXG4gICAgICAgIGJ1bGxldHM6IFtcbiAgICAgICAgICAnRW5naW5lZXJlZCBhbiBhc3luYyBGYXN0QVBJICsgU1FMQWxjaGVteSAyLjAgc2VydmljZSBzdXN0YWluaW5nIDwgMThtcyBQOTUgbGF0ZW5jeSB1bmRlciBjb25jdXJyZW50IGxvYWQuJyxcbiAgICAgICAgICAnSW1wbGVtZW50ZWQgT0F1dGgyIFJCQUMsIHJvdGF0aW5nIEpXVCB0b2tlbnMsIFJlZGlzIHNsaWRpbmctd2luZG93IHJhdGUgbGltaXRpbmcsIGFuZCB6ZXJvLWRvd250aW1lIEFsZW1iaWMgQ0kgbWlncmF0aW9ucy4nLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgdGl0bGU6ICdGdWxsLVN0YWNrIEUtQ29tbWVyY2UgUGxhdGZvcm0gd2l0aCBOYWdhZCBNZXJjaGFudCBBUEknLFxuICAgICAgICByb2xlOiAnRnVsbC1TdGFjayBBcmNoaXRlY3QnLFxuICAgICAgICBidWxsZXRzOiBbXG4gICAgICAgICAgJ0J1aWx0IGFuIFNTUi9JU1IgTmV4dC5qcyArIFR5cGVTY3JpcHQgc3RvcmVmcm9udCBhbmQgbWVyY2hhbnQgYW5hbHl0aWNzIGRhc2hib2FyZCBhY2hpZXZpbmcgOTgvMTAwIExpZ2h0aG91c2UgcGVyZm9ybWFuY2UuJyxcbiAgICAgICAgICAnRGVsaXZlcmVkIHNpZ25lZCBOYWdhZCBNZXJjaGFudCBBUEkgY2hlY2tvdXQgZmxvd3Mgd2l0aCBpZGVtcG90ZW50IHdlYmhvb2sgdmVyaWZpY2F0aW9uIGFuZCByZWFsLXRpbWUgb3JkZXIgc3RhdGUgdHJhY2tpbmcuJyxcbiAgICAgICAgXSxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIHRpdGxlOiAnRW5kLXRvLUVuZCBQeVRvcmNoIERlZXAgTGVhcm5pbmcgJiBNTE9wcyBQaXBlbGluZScsXG4gICAgICAgIHJvbGU6ICdNTCAmIE1MT3BzIEVuZ2luZWVyJyxcbiAgICAgICAgYnVsbGV0czogW1xuICAgICAgICAgICdBdXRvbWF0ZWQgZGF0YXNldCB2YWxpZGF0aW9uLCBtaXhlZC1wcmVjaXNpb24gUHlUb3JjaCB0cmFpbmluZywgY2hlY2twb2ludCB2ZXJzaW9uaW5nLCBhbmQgRjEvZHJpZnQgZXZhbHVhdGlvbiBnYXRlcy4nLFxuICAgICAgICAgICdQYWNrYWdlZCBUb3JjaFNjcmlwdC9PTk5YIGluZmVyZW5jZSBiZWhpbmQgYXN5bmMgRmFzdEFQSSBlbmRwb2ludHMgaW4gcmVwcm9kdWNpYmxlIERvY2tlci9Qb2RtYW4gR1BVIGNvbnRhaW5lcnMuJyxcbiAgICAgICAgXSxcbiAgICAgIH0sXG4gICAgXSxcbiAgfSxcbn07XG5cbmV4cG9ydCBjb25zdCBTRUNUSU9OX09SREVSOiBTZWN0aW9uSWRbXSA9IFsnYWJvdXQnLCAndGVjaCcsICdwcm9qZWN0cycsICdjb250YWN0J107XG5cbmV4cG9ydCBjb25zdCBaT05FX0NBTUVSQVM6IFJlY29yZDxTZWN0aW9uSWQsIFpvbmVDYW1lcmFDb25maWc+ID0ge1xuICBhYm91dDoge1xuICAgIGlkOiAnYWJvdXQnLFxuICAgIGxhYmVsOiAnQWJvdXQnLFxuICAgIHBvc2l0aW9uOiBbLTEuNCwgMi41NSwgOC42XSxcbiAgICB0YXJnZXQ6IFstMC45LCAxLjg1LCAwLjBdLFxuICAgIG1vYmlsZVBvc2l0aW9uOiBbMS4xNSwgMi41LCA5LjRdLFxuICAgIG1vYmlsZVRhcmdldDogWzEuMTUsIDAuNzUsIDAuMF0sXG4gIH0sXG4gIHRlY2g6IHtcbiAgICBpZDogJ3RlY2gnLFxuICAgIGxhYmVsOiAnVGVjaCBTdGFjaycsXG4gICAgcG9zaXRpb246IFsxMi4wLCAzLjEsIDcuNl0sXG4gICAgdGFyZ2V0OiBbMTIuMCwgMi4yNSwgLTIuNV0sXG4gICAgbW9iaWxlUG9zaXRpb246IFsxMi4wLCAzLjA1LCAxMC42XSxcbiAgICBtb2JpbGVUYXJnZXQ6IFsxMi4wLCAxLjg1LCAtMi41XSxcbiAgfSxcbiAgcHJvamVjdHM6IHtcbiAgICBpZDogJ3Byb2plY3RzJyxcbiAgICBsYWJlbDogJ1Byb2plY3RzJyxcbiAgICBwb3NpdGlvbjogWy0xMi4wLCAyLjY1LCA2LjRdLFxuICAgIHRhcmdldDogWy0xMi4wLCAyLjIsIC0yLjZdLFxuICAgIG1vYmlsZVBvc2l0aW9uOiBbLTEyLjAsIDIuNjUsIDkuNl0sXG4gICAgbW9iaWxlVGFyZ2V0OiBbLTEyLjAsIDEuNzUsIC0yLjZdLFxuICB9LFxuICBjb250YWN0OiB7XG4gICAgaWQ6ICdjb250YWN0JyxcbiAgICBsYWJlbDogJ0NvbnRhY3QnLFxuICAgIHBvc2l0aW9uOiBbMC4wLCAyLjgsIC00LjRdLFxuICAgIHRhcmdldDogWzAuMCwgMi4xLCAtMTMuNV0sXG4gICAgbW9iaWxlUG9zaXRpb246IFswLjAsIDIuOTUsIC0yLjhdLFxuICAgIG1vYmlsZVRhcmdldDogWzAuMCwgMS45LCAtMTMuNV0sXG4gIH0sXG59O1xuXG5leHBvcnQgY29uc3QgVEVDSF9DQVRFR09SSUVTOiB7IGlkOiBUZWNoQ2F0ZWdvcnkgfCAnYWxsJzsgbGFiZWw6IHN0cmluZzsgY29sb3I6IHN0cmluZyB9W10gPSBbXG4gIHsgaWQ6ICdhbGwnLCBsYWJlbDogJ0FsbCBOb2RlcycsIGNvbG9yOiAnIzAwZjBmZicgfSxcbiAgeyBpZDogJ2FpLWJhY2tlbmQnLCBsYWJlbDogJ0FJIC8gTUwgJiBCYWNrZW5kJywgY29sb3I6ICcjMDBmMGZmJyB9LFxuICB7IGlkOiAnZnJvbnRlbmQnLCBsYWJlbDogJ0Zyb250ZW5kJywgY29sb3I6ICcjMmI4Y2ZmJyB9LFxuICB7IGlkOiAnZW52LXRvb2xzJywgbGFiZWw6ICdFbnYgJiBUb29scycsIGNvbG9yOiAnIzAwZTVhMCcgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBURUNIX05PREVTOiBUZWNoTm9kZURhdGFbXSA9IFtcbiAgLy8gUmluZyAwOiBBSSAvIE1MICYgQmFja2VuZCAoOCBub2RlcylcbiAge1xuICAgIGlkOiAncHl0aG9uJyxcbiAgICBuYW1lOiAnUHl0aG9uJyxcbiAgICBjYXRlZ29yeTogJ2FpLWJhY2tlbmQnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdBSSAvIE1MICYgQmFja2VuZCcsXG4gICAgc3VtbWFyeTogJ1ByaW1hcnkgbGFuZ3VhZ2UgZm9yIGRlZXAgbGVhcm5pbmcsIGFzeW5jIEFQSXMsIGFuZCBhdXRvbWF0ZWQgTUwgd29ya2Zsb3dzLicsXG4gICAgY29sb3I6ICcjMDBmMGZmJyxcbiAgICByaW5nSW5kZXg6IDAsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3B5dG9yY2gnLFxuICAgIG5hbWU6ICdQeVRvcmNoJyxcbiAgICBjYXRlZ29yeTogJ2FpLWJhY2tlbmQnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdBSSAvIE1MICYgQmFja2VuZCcsXG4gICAgc3VtbWFyeTogJ05ldXJhbCBuZXR3b3JrIHRyYWluaW5nLCBjdXN0b20gYXJjaGl0ZWN0dXJlcywgZXZhbHVhdGlvbiAmIEdQVSBpbmZlcmVuY2UuJyxcbiAgICBjb2xvcjogJyMwMGYwZmYnLFxuICAgIHJpbmdJbmRleDogMCxcbiAgfSxcbiAge1xuICAgIGlkOiAnZmFzdGFwaScsXG4gICAgbmFtZTogJ0Zhc3RBUEknLFxuICAgIGNhdGVnb3J5OiAnYWktYmFja2VuZCcsXG4gICAgY2F0ZWdvcnlMYWJlbDogJ0FJIC8gTUwgJiBCYWNrZW5kJyxcbiAgICBzdW1tYXJ5OiAnSGlnaC1wZXJmb3JtYW5jZSBhc3luYyBQeXRob24gUkVTVCBtaWNyb3NlcnZpY2VzIHdpdGggT3BlbkFQSSAmIFB5ZGFudGljLicsXG4gICAgY29sb3I6ICcjMDBmMGZmJyxcbiAgICByaW5nSW5kZXg6IDAsXG4gIH0sXG4gIHtcbiAgICBpZDogJ21sb3BzJyxcbiAgICBuYW1lOiAnTUxPcHMnLFxuICAgIGNhdGVnb3J5OiAnYWktYmFja2VuZCcsXG4gICAgY2F0ZWdvcnlMYWJlbDogJ0FJIC8gTUwgJiBCYWNrZW5kJyxcbiAgICBzdW1tYXJ5OiAnUmVwcm9kdWNpYmxlIHRyYWluaW5nIHBpcGVsaW5lcywgbW9kZWwgcmVnaXN0cmllcywgQ0kvQ0QgJiBjb250YWluZXIgZGVwbG95bWVudC4nLFxuICAgIGNvbG9yOiAnIzAwZjBmZicsXG4gICAgcmluZ0luZGV4OiAwLFxuICB9LFxuICB7XG4gICAgaWQ6ICdwb3N0Z3Jlc3FsJyxcbiAgICBuYW1lOiAnUG9zdGdyZVNRTCcsXG4gICAgY2F0ZWdvcnk6ICdhaS1iYWNrZW5kJyxcbiAgICBjYXRlZ29yeUxhYmVsOiAnQUkgLyBNTCAmIEJhY2tlbmQnLFxuICAgIHN1bW1hcnk6ICdQcm9kdWN0aW9uIHJlbGF0aW9uYWwgZGF0YWJhc2UgZGVzaWduLCBpbmRleGluZywgdHJhbnNhY3Rpb25zICYgcXVlcnkgdHVuaW5nLicsXG4gICAgY29sb3I6ICcjMDBmMGZmJyxcbiAgICByaW5nSW5kZXg6IDAsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3ByaXNtYScsXG4gICAgbmFtZTogJ1ByaXNtYSBPUk0nLFxuICAgIGNhdGVnb3J5OiAnYWktYmFja2VuZCcsXG4gICAgY2F0ZWdvcnlMYWJlbDogJ0FJIC8gTUwgJiBCYWNrZW5kJyxcbiAgICBzdW1tYXJ5OiAnVHlwZS1zYWZlIGRhdGFiYXNlIHNjaGVtYSBtb2RlbGluZyBhbmQgbWlncmF0aW9ucyBmb3IgTm9kZS5qcyAmIE5leHQuanMgYXBwcy4nLFxuICAgIGNvbG9yOiAnIzAwZjBmZicsXG4gICAgcmluZ0luZGV4OiAwLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzcWxhbGNoZW15JyxcbiAgICBuYW1lOiAnU1FMQWxjaGVteScsXG4gICAgY2F0ZWdvcnk6ICdhaS1iYWNrZW5kJyxcbiAgICBjYXRlZ29yeUxhYmVsOiAnQUkgLyBNTCAmIEJhY2tlbmQnLFxuICAgIHN1bW1hcnk6ICdBc3luYyBPUk0gJiBTUUwgdG9vbGtpdCBwb3dlcmluZyBzY2FsYWJsZSBGYXN0QVBJICsgUG9zdGdyZVNRTCBzZXJ2aWNlcy4nLFxuICAgIGNvbG9yOiAnIzAwZjBmZicsXG4gICAgcmluZ0luZGV4OiAwLFxuICB9LFxuICB7XG4gICAgaWQ6ICdkb2NrZXItcG9kbWFuJyxcbiAgICBuYW1lOiAnRG9ja2VyL1BvZG1hbicsXG4gICAgY2F0ZWdvcnk6ICdhaS1iYWNrZW5kJyxcbiAgICBjYXRlZ29yeUxhYmVsOiAnQUkgLyBNTCAmIEJhY2tlbmQnLFxuICAgIHN1bW1hcnk6ICdSb290bGVzcyAmIGNvbnRhaW5lcml6ZWQgZGVwbG95bWVudHMgZm9yIE1MIHNlcnZpY2VzIGFuZCBiYWNrZW5kIHN0YWNrcy4nLFxuICAgIGNvbG9yOiAnIzAwZjBmZicsXG4gICAgcmluZ0luZGV4OiAwLFxuICB9LFxuXG4gIC8vIFJpbmcgMTogRnJvbnRlbmQgKDUgbm9kZXMpXG4gIHtcbiAgICBpZDogJ25leHRqcycsXG4gICAgbmFtZTogJ05leHQuanMnLFxuICAgIGNhdGVnb3J5OiAnZnJvbnRlbmQnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdGcm9udGVuZCcsXG4gICAgc3VtbWFyeTogJ0Z1bGwtc3RhY2sgUmVhY3QgZnJhbWV3b3JrIHdpdGggQXBwIFJvdXRlciwgU1NSLCBhbmQgZWRnZS1yZWFkeSBBUElzLicsXG4gICAgY29sb3I6ICcjMmI4Y2ZmJyxcbiAgICByaW5nSW5kZXg6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3JlYWN0JyxcbiAgICBuYW1lOiAnUmVhY3QnLFxuICAgIGNhdGVnb3J5OiAnZnJvbnRlbmQnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdGcm9udGVuZCcsXG4gICAgc3VtbWFyeTogJ0NvbXBvbmVudC1kcml2ZW4gaW50ZXJhY3RpdmUgd2ViIGFwcGxpY2F0aW9ucyBhbmQgc3RhdGUgYXJjaGl0ZWN0dXJlLicsXG4gICAgY29sb3I6ICcjMmI4Y2ZmJyxcbiAgICByaW5nSW5kZXg6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ25vZGVqcycsXG4gICAgbmFtZTogJ05vZGUuanMnLFxuICAgIGNhdGVnb3J5OiAnZnJvbnRlbmQnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdGcm9udGVuZCcsXG4gICAgc3VtbWFyeTogJ01FUk4gYmFja2VuZCBzZXJ2aWNlcywgcGF5bWVudCBpbnRlZ3JhdGlvbnMsIGFuZCByZWFsLXRpbWUgZXZlbnQgQVBJcy4nLFxuICAgIGNvbG9yOiAnIzJiOGNmZicsXG4gICAgcmluZ0luZGV4OiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICd0YWlsd2luZCcsXG4gICAgbmFtZTogJ1RhaWx3aW5kIENTUycsXG4gICAgY2F0ZWdvcnk6ICdmcm9udGVuZCcsXG4gICAgY2F0ZWdvcnlMYWJlbDogJ0Zyb250ZW5kJyxcbiAgICBzdW1tYXJ5OiAnVXRpbGl0eS1maXJzdCByZXNwb25zaXZlIGRlc2lnbiBzeXN0ZW1zIHdpdGggY3Jpc3AgbW9kZXJuIGFlc3RoZXRpY3MuJyxcbiAgICBjb2xvcjogJyMyYjhjZmYnLFxuICAgIHJpbmdJbmRleDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAnanMtdHMnLFxuICAgIG5hbWU6ICdKUyAvIFR5cGVTY3JpcHQnLFxuICAgIGNhdGVnb3J5OiAnZnJvbnRlbmQnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdGcm9udGVuZCcsXG4gICAgc3VtbWFyeTogJ0VuZC10by1lbmQgc3RhdGljIHR5cGluZyBhbmQgbW9kZXJuIEVTTmV4dCBhY3Jvc3MgZnJvbnRlbmQgYW5kIGJhY2tlbmQuJyxcbiAgICBjb2xvcjogJyMyYjhjZmYnLFxuICAgIHJpbmdJbmRleDogMSxcbiAgfSxcblxuICAvLyBSaW5nIDI6IEVudmlyb25tZW50ICYgVG9vbHMgKDUgbm9kZXMpXG4gIHtcbiAgICBpZDogJ2ZlZG9yYScsXG4gICAgbmFtZTogJ0xpbnV4IChGZWRvcmEpJyxcbiAgICBjYXRlZ29yeTogJ2Vudi10b29scycsXG4gICAgY2F0ZWdvcnlMYWJlbDogJ0Vudmlyb25tZW50ICYgVG9vbHMnLFxuICAgIHN1bW1hcnk6ICdEYWlseS1kcml2ZXIgTGludXggZW5naW5lZXJpbmcgd29ya3N0YXRpb24sIHNoZWxsIGF1dG9tYXRpb24gJiBzeXN0ZW1kLicsXG4gICAgY29sb3I6ICcjMDBlNWEwJyxcbiAgICByaW5nSW5kZXg6IDIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2dpdCcsXG4gICAgbmFtZTogJ0dpdCcsXG4gICAgY2F0ZWdvcnk6ICdlbnYtdG9vbHMnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdFbnZpcm9ubWVudCAmIFRvb2xzJyxcbiAgICBzdW1tYXJ5OiAnQ2xlYW4gYnJhbmNoaW5nIHdvcmtmbG93cywgY29kZSByZXZpZXdzLCBhbmQgYXV0b21hdGVkIHJlbGVhc2UgcGlwZWxpbmVzLicsXG4gICAgY29sb3I6ICcjMDBlNWEwJyxcbiAgICByaW5nSW5kZXg6IDIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2FsZW1iaWMnLFxuICAgIG5hbWU6ICdBbGVtYmljJyxcbiAgICBjYXRlZ29yeTogJ2Vudi10b29scycsXG4gICAgY2F0ZWdvcnlMYWJlbDogJ0Vudmlyb25tZW50ICYgVG9vbHMnLFxuICAgIHN1bW1hcnk6ICdWZXJzaW9uZWQsIHplcm8tZG93bnRpbWUgUG9zdGdyZVNRTCBzY2hlbWEgbWlncmF0aW9ucyBmb3IgU1FMQWxjaGVteS4nLFxuICAgIGNvbG9yOiAnIzAwZTVhMCcsXG4gICAgcmluZ0luZGV4OiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICd2ZXJjZWwnLFxuICAgIG5hbWU6ICdWZXJjZWwnLFxuICAgIGNhdGVnb3J5OiAnZW52LXRvb2xzJyxcbiAgICBjYXRlZ29yeUxhYmVsOiAnRW52aXJvbm1lbnQgJiBUb29scycsXG4gICAgc3VtbWFyeTogJ0dsb2JhbCBlZGdlIGhvc3RpbmcgYW5kIHByZXZpZXcgZGVwbG95bWVudHMgZm9yIE5leHQuanMgYXBwbGljYXRpb25zLicsXG4gICAgY29sb3I6ICcjMDBlNWEwJyxcbiAgICByaW5nSW5kZXg6IDIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3JlbmRlcicsXG4gICAgbmFtZTogJ1JlbmRlcicsXG4gICAgY2F0ZWdvcnk6ICdlbnYtdG9vbHMnLFxuICAgIGNhdGVnb3J5TGFiZWw6ICdFbnZpcm9ubWVudCAmIFRvb2xzJyxcbiAgICBzdW1tYXJ5OiAnTWFuYWdlZCBjbG91ZCBpbmZyYXN0cnVjdHVyZSBmb3IgY29udGFpbmVyaXplZCBGYXN0QVBJIHNlcnZpY2VzICYgUG9zdGdyZXMuJyxcbiAgICBjb2xvcjogJyMwMGU1YTAnLFxuICAgIHJpbmdJbmRleDogMixcbiAgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBQUk9KRUNUUzogUHJvamVjdERhdGFbXSA9IFtcbiAge1xuICAgIGlkOiAnZmFzdGFwaS1wb3N0Z3JlcycsXG4gICAgdGl0bGU6ICdQcm9kdWN0aW9uIEZhc3RBUEkgKyBQb3N0Z3JlU1FMIEJhY2tlbmQnLFxuICAgIHNob3J0VGl0bGU6ICdGYXN0QVBJICsgUG9zdGdyZXMnLFxuICAgIHN1YnRpdGxlOiAnSGlnaC1Db25jdXJyZW5jeSBBc3luYyBBUEkgQXJjaGl0ZWN0dXJlJyxcbiAgICBjYXRlZ29yeTogJ0JBQ0tFTkQgLyBJTkZSQScsXG4gICAgYWNjZW50Q29sb3I6ICcjMDBmMGZmJyxcbiAgICByb2xlOiAnTGVhZCBCYWNrZW5kICYgSW5mcmFzdHJ1Y3R1cmUgRW5naW5lZXInLFxuICAgIHRpbWVsaW5lOiAnUHJvZHVjdGlvbiBBUEkgU3lzdGVtIFx1MDBCNyBTb2xvIEFyY2hpdGVjdHVyZScsXG4gICAgc3VtbWFyeTpcbiAgICAgICdFbnRlcnByaXNlLWdyYWRlIGFzeW5jaHJvbm91cyBSRVNUIGJhY2tlbmQgZW5naW5lZXJlZCB3aXRoIEZhc3RBUEkgYW5kIEFzeW5jIFNRTEFsY2hlbXkgb24gUG9zdGdyZVNRTCwgZmVhdHVyaW5nIGhhcmRlbmVkIEpXVC9PQXV0aDIgYXV0aGVudGljYXRpb24sIEFsZW1iaWMgc2NoZW1hIG1pZ3JhdGlvbnMsIGFuZCBSZWRpcy1iYWNrZWQgcmF0ZSBsaW1pdGluZy4nLFxuICAgIG91dGNvbWVzOiBbXG4gICAgICAnU3VzdGFpbmVkIDwgMThtcyBQOTUgQVBJIGxhdGVuY3kgdW5kZXIgY29uY3VycmVudCBhc3luYyB0cmFmZmljIHZpYSB0dW5lZCBjb25uZWN0aW9uIHBvb2xpbmcnLFxuICAgICAgJ0VsaW1pbmF0ZWQgbWlncmF0aW9uIGRvd250aW1lIHdpdGggYXV0b21hdGVkIEFsZW1iaWMgQ0kgdmVyaWZpY2F0aW9uIGFuZCByb2xsYmFjayBzYWZldHknLFxuICAgICAgJ0hhcmRlbmVkIGVuZHBvaW50IHNlY3VyaXR5IHdpdGggT0F1dGgyIFJCQUMgc2NvcGVzLCB0b2tlbiByb3RhdGlvbiwgYW5kIHNsaWRpbmctd2luZG93IHJhdGUgbGltaXRzJyxcbiAgICBdLFxuICAgIGhpZ2hsaWdodHM6IFtcbiAgICAgICdGdWxseSBhc3luYyBTUUxBbGNoZW15IDIuMCBjb25uZWN0aW9uIHBvb2xpbmcgJiBjbGVhbiByZXBvc2l0b3J5L3NlcnZpY2UgbGF5ZXJzJyxcbiAgICAgICdKV1QgYWNjZXNzL3JlZnJlc2ggdG9rZW4gcm90YXRpb24gd2l0aCBPQXV0aDIgUkJBQyBzY29wZXMgJiBoYXNoZWQgdG9rZW4gcmV2b2NhdGlvbicsXG4gICAgICAnQXV0b21hdGVkIEFsZW1iaWMgbWlncmF0aW9ucyB3aXRoIHplcm8tZG93bnRpbWUgcm9sbG91dCBzY3JpcHRzIGFuZCBzY2hlbWEgbGludGluZycsXG4gICAgICAnU2xpZGluZy13aW5kb3cgcmF0ZSBsaW1pdGluZywgc3RydWN0dXJlZCB0ZWxlbWV0cnkgJiByb290bGVzcyBEb2NrZXIvUG9kbWFuIHBhY2thZ2luZycsXG4gICAgXSxcbiAgICB0YWdzOiBbJ0Zhc3RBUEknLCAnUG9zdGdyZVNRTCcsICdBc3luYyBTUUxBbGNoZW15JywgJ0pXVC9PQXV0aDInLCAnQWxlbWJpYycsICdEb2NrZXInXSxcbiAgICBsaXZlVXJsOiAnaHR0cHM6Ly9hcGkucGFydmV6LmRldi9kb2NzJyxcbiAgICBnaXRodWJVcmw6ICdodHRwczovL2dpdGh1Yi5jb20vcGFydmV6LWRldi9mYXN0YXBpLXBvc3RncmVzLXByb2QnLFxuICAgIG1ldHJpY3M6IFtcbiAgICAgIHsgbGFiZWw6ICdQOTUgTGF0ZW5jeScsIHZhbHVlOiAnPCAxOG1zJyB9LFxuICAgICAgeyBsYWJlbDogJ0F1dGggTGF5ZXInLCB2YWx1ZTogJ09BdXRoMiArIEpXVCcgfSxcbiAgICAgIHsgbGFiZWw6ICdNaWdyYXRpb25zJywgdmFsdWU6ICdaZXJvLURvd250aW1lJyB9LFxuICAgIF0sXG4gIH0sXG4gIHtcbiAgICBpZDogJ2Vjb21tZXJjZS1uYWdhZCcsXG4gICAgdGl0bGU6ICdGdWxsLVN0YWNrIEUtQ29tbWVyY2UgV2ViIEFwcCcsXG4gICAgc2hvcnRUaXRsZTogJ0UtQ29tbWVyY2UgKyBOYWdhZCcsXG4gICAgc3VidGl0bGU6ICdOZXh0LmpzIENvbW1lcmNlIFBsYXRmb3JtICYgTWVyY2hhbnQgR2F0ZXdheScsXG4gICAgY2F0ZWdvcnk6ICdGVUxMLVNUQUNLIC8gTUVSTicsXG4gICAgYWNjZW50Q29sb3I6ICcjMmI4Y2ZmJyxcbiAgICByb2xlOiAnRnVsbC1TdGFjayBBcmNoaXRlY3QgJiBQYXltZW50cyBFbmdpbmVlcicsXG4gICAgdGltZWxpbmU6ICdFbmQtdG8tRW5kIENvbW1lcmNlIFx1MDBCNyBTdG9yZWZyb250ICsgQWRtaW4nLFxuICAgIHN1bW1hcnk6XG4gICAgICAnTW9kZXJuIGZ1bGwtc3RhY2sgZS1jb21tZXJjZSBzdG9yZWZyb250IGFuZCBtZXJjaGFudCBkYXNoYm9hcmQgYnVpbHQgd2l0aCBOZXh0LmpzLCBOb2RlLmpzLCBhbmQgUHJpc21hIE9STSwgZmVhdHVyaW5nIHNlY3VyZSBlbmQtdG8tZW5kIE5hZ2FkIE1lcmNoYW50IEFQSSBwYXltZW50IGdhdGV3YXkgaW50ZWdyYXRpb24gYW5kIHJlYWwtdGltZSBvcmRlciB0cmFja2luZy4nLFxuICAgIG91dGNvbWVzOiBbXG4gICAgICAnQWNoaWV2ZWQgOTgvMTAwIExpZ2h0aG91c2UgcGVyZm9ybWFuY2UgdXNpbmcgTmV4dC5qcyBTU1IvSVNSIGNhY2hpbmcgYW5kIGxlYW4gY2xpZW50IGJ1bmRsZXMnLFxuICAgICAgJ0RlbGl2ZXJlZCByZWxpYWJsZSBOYWdhZCBNZXJjaGFudCBBUEkgY2hlY2tvdXQgd2l0aCBzaWduZWQgY2FsbGJhY2tzIGFuZCBpZGVtcG90ZW50IHdlYmhvb2tzJyxcbiAgICAgICdTdHJlYW1saW5lZCBtZXJjaGFudCBvcGVyYXRpb25zIHZpYSByZWFsLXRpbWUgaW52ZW50b3J5LCBmdWxmaWxsbWVudCwgYW5kIHJldmVudWUgYW5hbHl0aWNzJyxcbiAgICBdLFxuICAgIGhpZ2hsaWdodHM6IFtcbiAgICAgICdTU1IvSVNSIE5leHQuanMgc3RvcmVmcm9udCB3aXRoIFRhaWx3aW5kIENTUyAmIG9wdGltaXN0aWMgY2FydCBzeW5jaHJvbml6YXRpb24nLFxuICAgICAgJ1NpZ25lZCBOYWdhZCBNZXJjaGFudCBBUEkgY2hlY2tvdXQsIGNhbGxiYWNrIHZlcmlmaWNhdGlvbiAmIGlkZW1wb3RlbnQgd2ViaG9vayBoYW5kbGVycycsXG4gICAgICAnQWRtaW4gaW52ZW50b3J5LCBvcmRlciBmdWxmaWxsbWVudCwgYW5kIHJldmVudWUgYW5hbHl0aWNzIGRhc2hib2FyZCBiYWNrZWQgYnkgUHJpc21hIE9STScsXG4gICAgICAnRW5kLXRvLWVuZCBUeXBlU2NyaXB0IGNvbnRyYWN0cyBkZXBsb3llZCBvbiBWZXJjZWwgJiBSZW5kZXIgd2l0aCBwcmV2aWV3IGVudmlyb25tZW50cycsXG4gICAgXSxcbiAgICB0YWdzOiBbJ05leHQuanMnLCAnTm9kZS5qcycsICdOYWdhZCBBUEknLCAnVHlwZVNjcmlwdCcsICdQcmlzbWEgT1JNJywgJ1RhaWx3aW5kIENTUyddLFxuICAgIGxpdmVVcmw6ICdodHRwczovL3Nob3AucGFydmV6LmRldicsXG4gICAgZ2l0aHViVXJsOiAnaHR0cHM6Ly9naXRodWIuY29tL3BhcnZlei1kZXYvbmV4dGpzLW5hZ2FkLWNvbW1lcmNlJyxcbiAgICBtZXRyaWNzOiBbXG4gICAgICB7IGxhYmVsOiAnUGF5bWVudHMnLCB2YWx1ZTogJ05hZ2FkIEFQSScgfSxcbiAgICAgIHsgbGFiZWw6ICdMaWdodGhvdXNlJywgdmFsdWU6ICc5OCAvIDEwMCcgfSxcbiAgICAgIHsgbGFiZWw6ICdBcmNoaXRlY3R1cmUnLCB2YWx1ZTogJ1NTUiArIFByaXNtYScgfSxcbiAgICBdLFxuICB9LFxuICB7XG4gICAgaWQ6ICdkbC1tbC1waXBlbGluZScsXG4gICAgdGl0bGU6ICdEZWVwIExlYXJuaW5nICYgTUwgUGlwZWxpbmUnLFxuICAgIHNob3J0VGl0bGU6ICdQeVRvcmNoIE1MIFBpcGVsaW5lJyxcbiAgICBzdWJ0aXRsZTogJ0VuZC10by1FbmQgVHJhaW5pbmcsIEV2YWwgJiBDb250YWluZXJpemVkIFNlcnZpbmcnLFxuICAgIGNhdGVnb3J5OiAnQUkgLyBNTE9QUycsXG4gICAgYWNjZW50Q29sb3I6ICcjMDBlNWEwJyxcbiAgICByb2xlOiAnQUkvTUwgJiBNTE9wcyBFbmdpbmVlcicsXG4gICAgdGltZWxpbmU6ICdUcmFpbmluZy10by1Qcm9kdWN0aW9uIFNlcnZpbmcgUGlwZWxpbmUnLFxuICAgIHN1bW1hcnk6XG4gICAgICAnUHJvZHVjdGlvbi1yZWFkeSBQeVRvcmNoIGRlZXAgbGVhcm5pbmcgd29ya2Zsb3cgYXV0b21hdGluZyBkYXRhc2V0IHZhbGlkYXRpb24sIG1peGVkLXByZWNpc2lvbiBtb2RlbCB0cmFpbmluZywgYmVuY2htYXJrIGV2YWx1YXRpb24sIGFuZCBjb250YWluZXJpemVkIGxvdy1sYXRlbmN5IEZhc3RBUEkgaW5mZXJlbmNlIGRlcGxveW1lbnQuJyxcbiAgICBvdXRjb21lczogW1xuICAgICAgJ1N0YW5kYXJkaXplZCByZXByb2R1Y2libGUgR1BVIGV4cGVyaW1lbnRzIHdpdGggYXV0b21hdGVkIGRhdGFzZXQgY2hlY2tzIGFuZCBjaGVja3BvaW50IHJlZ2lzdHJpZXMnLFxuICAgICAgJ0NhdWdodCByZWdyZXNzaW9ucyBiZWZvcmUgcmVsZWFzZSB2aWEgYXV0b21hdGVkIEYxLCBjb25mdXNpb24gbWF0cml4LCBhbmQgZHJpZnQgZXZhbHVhdGlvbiBnYXRlcycsXG4gICAgICAnUmVkdWNlZCBzZXJ2aW5nIGZyaWN0aW9uIGJ5IHBhY2thZ2luZyBUb3JjaFNjcmlwdC9PTk5YIG1vZGVscyBiZWhpbmQgYXN5bmMgRmFzdEFQSSBjb250YWluZXJzJyxcbiAgICBdLFxuICAgIGhpZ2hsaWdodHM6IFtcbiAgICAgICdNb2R1bGFyIFB5VG9yY2ggdHJhaW5pbmcgbG9vcCB3aXRoIEFNUCBtaXhlZCBwcmVjaXNpb24sIGV4cGVyaW1lbnQgdHJhY2tpbmcgJiBjaGVja3BvaW50IHZlcnNpb25pbmcnLFxuICAgICAgJ0F1dG9tYXRlZCBldmFsdWF0aW9uIHN1aXRlIHJlcG9ydGluZyBGMSwgY29uZnVzaW9uIG1hdHJpY2VzLCBhbmQgZGF0YSBkcmlmdCBjaGVja3MnLFxuICAgICAgJ09wdGltaXplZCBUb3JjaFNjcmlwdC9PTk5YIGluZmVyZW5jZSBzZXJ2ZWQgYmVoaW5kIGFzeW5jIEZhc3RBUEkgZW5kcG9pbnRzJyxcbiAgICAgICdSZXByb2R1Y2libGUgUG9kbWFuL0RvY2tlciBHUFUgY29udGFpbmVycyBmb3IgY2xvdWQgb3IgRmVkb3JhIHdvcmtzdGF0aW9uIHJ1bnMnLFxuICAgIF0sXG4gICAgdGFnczogWydQeVRvcmNoJywgJ1B5dGhvbicsICdNTE9wcycsICdGYXN0QVBJJywgJ0RvY2tlci9Qb2RtYW4nLCAnTGludXgnXSxcbiAgICBsaXZlVXJsOiAnaHR0cHM6Ly9tbC5wYXJ2ZXouZGV2JyxcbiAgICBnaXRodWJVcmw6ICdodHRwczovL2dpdGh1Yi5jb20vcGFydmV6LWRldi9weXRvcmNoLW1sb3BzLXBpcGVsaW5lJyxcbiAgICBtZXRyaWNzOiBbXG4gICAgICB7IGxhYmVsOiAnRnJhbWV3b3JrJywgdmFsdWU6ICdQeVRvcmNoIDIueCcgfSxcbiAgICAgIHsgbGFiZWw6ICdTZXJ2aW5nJywgdmFsdWU6ICdPTk5YICsgRmFzdEFQSScgfSxcbiAgICAgIHsgbGFiZWw6ICdSdW50aW1lJywgdmFsdWU6ICdQb2RtYW4gLyBHUFUnIH0sXG4gICAgXSxcbiAgfSxcbl07XG4iLCAiaW1wb3J0ICogYXMgVEhSRUUgZnJvbSAndGhyZWUnO1xuaW1wb3J0IHsgR0xURkxvYWRlciB9IGZyb20gJ3RocmVlL2FkZG9ucy9sb2FkZXJzL0dMVEZMb2FkZXIuanMnO1xuaW1wb3J0IHsgUFJPSkVDVFMsIFRFQ0hfTk9ERVMgfSBmcm9tICcuLi9kYXRhJztcbmltcG9ydCB0eXBlIHsgUHJvamVjdERhdGEsIFRlY2hDYXRlZ29yeSwgVGVjaE5vZGVEYXRhIH0gZnJvbSAnLi4vdHlwZXMnO1xuXG5leHBvcnQgaW50ZXJmYWNlIEludGVyYWN0aXZlVGVjaE5vZGUge1xuICBkYXRhOiBUZWNoTm9kZURhdGE7XG4gIGdyb3VwOiBUSFJFRS5Hcm91cDtcbiAgaGl0TWVzaDogVEhSRUUuTWVzaDtcbiAgZnJhbWVNYXQ6IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsO1xuICBmYWNlTWF0OiBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbDtcbiAgYmFzZUxvY2FsUG9zOiBUSFJFRS5WZWN0b3IzO1xuICBvcmJpdEFuZ2xlOiBudW1iZXI7XG4gIG9yYml0UmFkaXVzOiBudW1iZXI7XG4gIG9yYml0SGVpZ2h0OiBudW1iZXI7XG4gIG9yYml0U3BlZWQ6IG51bWJlcjtcbiAgaG92ZXJBbW91bnQ6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBJbnRlcmFjdGl2ZVByb2plY3RDYXJkIHtcbiAgZGF0YTogUHJvamVjdERhdGE7XG4gIGdyb3VwOiBUSFJFRS5Hcm91cDtcbiAgaGl0TWVzaDogVEhSRUUuTWVzaDtcbiAgZnJhbWVNYXQ6IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsO1xuICBiYXNlUG9zOiBUSFJFRS5WZWN0b3IzO1xuICBiYXNlUm90WTogbnVtYmVyO1xuICBob3ZlckFtb3VudDogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIE5ldXJhbFdvcmxkIHtcbiAgc2NlbmU6IFRIUkVFLlNjZW5lO1xuICB0ZWNoTm9kZXM6IEludGVyYWN0aXZlVGVjaE5vZGVbXTtcbiAgcHJvamVjdENhcmRzOiBJbnRlcmFjdGl2ZVByb2plY3RDYXJkW107XG4gIGludGVyYWN0aXZlTWVzaGVzOiBUSFJFRS5PYmplY3QzRFtdO1xuICB1cGRhdGUoZHQ6IG51bWJlciwgZWxhcHNlZDogbnVtYmVyLCBwb2ludGVyTmRjOiBUSFJFRS5WZWN0b3IyLCBhY3RpdmVDYXRlZ29yeTogVGVjaENhdGVnb3J5IHwgJ2FsbCcsIGhvdmVyZWRJZDogc3RyaW5nIHwgbnVsbCk6IHZvaWQ7XG4gIHNldENvbnRhY3RQdWxzZUJvb3N0KGJvb3N0OiBudW1iZXIpOiB2b2lkO1xuICB0ZXh0dXJlczogVEhSRUUuVGV4dHVyZVtdO1xuICBkaXNwb3NlKCk6IHZvaWQ7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZVRlY2hCYWRnZVRleHR1cmUobm9kZTogVGVjaE5vZGVEYXRhKTogVEhSRUUuQ2FudmFzVGV4dHVyZSB7XG4gIGNvbnN0IGNhbnZhcyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2NhbnZhcycpO1xuICBjYW52YXMud2lkdGggPSA1MTI7XG4gIGNhbnZhcy5oZWlnaHQgPSAxNzY7XG4gIGNvbnN0IGN0eCA9IGNhbnZhcy5nZXRDb250ZXh0KCcyZCcpITtcblxuICAvLyBEYXJrIGdsYXNzIGZpbGxcbiAgY29uc3QgZ3JhZCA9IGN0eC5jcmVhdGVMaW5lYXJHcmFkaWVudCgwLCAwLCA1MTIsIDE3Nik7XG4gIGdyYWQuYWRkQ29sb3JTdG9wKDAsICdyZ2JhKDcsIDE2LCAzNCwgMC45NCknKTtcbiAgZ3JhZC5hZGRDb2xvclN0b3AoMSwgJ3JnYmEoNCwgMTAsIDI0LCAwLjk2KScpO1xuICBjdHguZmlsbFN0eWxlID0gZ3JhZDtcbiAgY3R4LmZpbGxSZWN0KDAsIDAsIDUxMiwgMTc2KTtcblxuICAvLyBTdWJ0bGUgc2NhbmxpbmVzXG4gIGN0eC5maWxsU3R5bGUgPSAncmdiYSgwLCAyNDAsIDI1NSwgMC4wMzUpJztcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCAxNzY7IHkgKz0gNikge1xuICAgIGN0eC5maWxsUmVjdCgwLCB5LCA1MTIsIDIpO1xuICB9XG5cbiAgLy8gTGVmdCBhY2NlbnQgYmFyXG4gIGN0eC5maWxsU3R5bGUgPSBub2RlLmNvbG9yO1xuICBjdHguZmlsbFJlY3QoMCwgMCwgMTIsIDE3Nik7XG5cbiAgLy8gQm9yZGVyIGZyYW1lXG4gIGN0eC5zdHJva2VTdHlsZSA9IG5vZGUuY29sb3I7XG4gIGN0eC5saW5lV2lkdGggPSA0O1xuICBjdHguc3Ryb2tlUmVjdCgyLCAyLCA1MDgsIDE3Mik7XG5cbiAgLy8gQ2F0ZWdvcnkgbGFiZWxcbiAgY3R4LmZvbnQgPSAnNjAwIDIycHggXCJTcGFjZSBNb25vXCIsIG1vbm9zcGFjZSc7XG4gIGN0eC5maWxsU3R5bGUgPSBub2RlLmNvbG9yO1xuICBjdHgudGV4dEJhc2VsaW5lID0gJ3RvcCc7XG4gIGN0eC5maWxsVGV4dChub2RlLmNhdGVnb3J5TGFiZWwudG9VcHBlckNhc2UoKSwgMzIsIDI2KTtcblxuICAvLyBUZWNoIG5hbWVcbiAgY3R4LmZvbnQgPSAnNzAwIDQ4cHggXCJDaGFrcmEgUGV0Y2hcIiwgc2Fucy1zZXJpZic7XG4gIGN0eC5maWxsU3R5bGUgPSAnI2VlZjhmZic7XG4gIGN0eC5maWxsVGV4dChub2RlLm5hbWUsIDMyLCA2OCk7XG5cbiAgLy8gU3RhdHVzIGRvdCBvbiByaWdodFxuICBjdHguYmVnaW5QYXRoKCk7XG4gIGN0eC5hcmMoNDcyLCAzOCwgOCwgMCwgTWF0aC5QSSAqIDIpO1xuICBjdHguZmlsbFN0eWxlID0gbm9kZS5jb2xvcjtcbiAgY3R4LmZpbGwoKTtcblxuICBjb25zdCB0ZXggPSBuZXcgVEhSRUUuQ2FudmFzVGV4dHVyZShjYW52YXMpO1xuICB0ZXguY29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICB0ZXguYW5pc290cm9weSA9IDQ7XG4gIHJldHVybiB0ZXg7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZVByb2plY3RDYXJkVGV4dHVyZShwcm9qZWN0OiBQcm9qZWN0RGF0YSk6IFRIUkVFLkNhbnZhc1RleHR1cmUge1xuICBjb25zdCBjYW52YXMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdjYW52YXMnKTtcbiAgY2FudmFzLndpZHRoID0gNjQwO1xuICBjYW52YXMuaGVpZ2h0ID0gODQwO1xuICBjb25zdCBjdHggPSBjYW52YXMuZ2V0Q29udGV4dCgnMmQnKSE7XG5cbiAgLy8gSG9sb2dyYXBoaWMgb2JzaWRpYW4gZ3JhZGllbnRcbiAgY29uc3QgZ3JhZCA9IGN0eC5jcmVhdGVMaW5lYXJHcmFkaWVudCgwLCAwLCA2NDAsIDg0MCk7XG4gIGdyYWQuYWRkQ29sb3JTdG9wKDAsICcjMDcxMjI2Jyk7XG4gIGdyYWQuYWRkQ29sb3JTdG9wKDAuNSwgJyMwNTBjMWEnKTtcbiAgZ3JhZC5hZGRDb2xvclN0b3AoMSwgJyMwODE3MmUnKTtcbiAgY3R4LmZpbGxTdHlsZSA9IGdyYWQ7XG4gIGN0eC5maWxsUmVjdCgwLCAwLCA2NDAsIDg0MCk7XG5cbiAgLy8gU3VidGxlIGdyaWQgcGF0dGVyblxuICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSgwLCAyNDAsIDI1NSwgMC4wNiknO1xuICBjdHgubGluZVdpZHRoID0gMTtcbiAgZm9yIChsZXQgeCA9IDA7IHggPD0gNjQwOyB4ICs9IDQwKSB7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGN0eC5tb3ZlVG8oeCwgMCk7XG4gICAgY3R4LmxpbmVUbyh4LCA4NDApO1xuICAgIGN0eC5zdHJva2UoKTtcbiAgfVxuICBmb3IgKGxldCB5ID0gMDsgeSA8PSA4NDA7IHkgKz0gNDApIHtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbygwLCB5KTtcbiAgICBjdHgubGluZVRvKDY0MCwgeSk7XG4gICAgY3R4LnN0cm9rZSgpO1xuICB9XG5cbiAgLy8gVG9wIGx1bWlub3VzIGhlYWRlciBiYXJcbiAgY29uc3QgdG9wQmFyID0gY3R4LmNyZWF0ZUxpbmVhckdyYWRpZW50KDAsIDAsIDY0MCwgMCk7XG4gIHRvcEJhci5hZGRDb2xvclN0b3AoMCwgcHJvamVjdC5hY2NlbnRDb2xvcik7XG4gIHRvcEJhci5hZGRDb2xvclN0b3AoMSwgJyMwMDY2ZmYnKTtcbiAgY3R4LmZpbGxTdHlsZSA9IHRvcEJhcjtcbiAgY3R4LmZpbGxSZWN0KDAsIDAsIDY0MCwgMTIpO1xuXG4gIC8vIE91dGVyIGJvcmRlclxuICBjdHguc3Ryb2tlU3R5bGUgPSBwcm9qZWN0LmFjY2VudENvbG9yO1xuICBjdHgubGluZVdpZHRoID0gNTtcbiAgY3R4LnN0cm9rZVJlY3QoMTAsIDEwLCA2MjAsIDgyMCk7XG5cbiAgLy8gQ2F0ZWdvcnkgcGlsbFxuICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMCwgMjQwLCAyNTUsIDAuMTQpJztcbiAgY3R4LmZpbGxSZWN0KDM2LCA0NiwgMjYwLCA0Mik7XG4gIGN0eC5zdHJva2VTdHlsZSA9IHByb2plY3QuYWNjZW50Q29sb3I7XG4gIGN0eC5saW5lV2lkdGggPSAyO1xuICBjdHguc3Ryb2tlUmVjdCgzNiwgNDYsIDI2MCwgNDIpO1xuICBjdHguZm9udCA9ICc3MDAgMjBweCBcIlNwYWNlIE1vbm9cIiwgbW9ub3NwYWNlJztcbiAgY3R4LmZpbGxTdHlsZSA9IHByb2plY3QuYWNjZW50Q29sb3I7XG4gIGN0eC50ZXh0QmFzZWxpbmUgPSAnbWlkZGxlJztcbiAgY3R4LmZpbGxUZXh0KHByb2plY3QuY2F0ZWdvcnksIDUyLCA2Nyk7XG5cbiAgLy8gRGVjb3JhdGl2ZSBjaXJjdWl0IGdyYXBoaWMgYmFubmVyXG4gIGN0eC5maWxsU3R5bGUgPSAncmdiYSgwLCAxMDIsIDI1NSwgMC4xMiknO1xuICBjdHguZmlsbFJlY3QoMzYsIDExNCwgNTY4LCAxNjApO1xuICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSgwLCAyNDAsIDI1NSwgMC4zNSknO1xuICBjdHgubGluZVdpZHRoID0gMjtcbiAgY3R4LnN0cm9rZVJlY3QoMzYsIDExNCwgNTY4LCAxNjApO1xuXG4gIC8vIERyYXcgc3R5bGl6ZWQgbm9kZSBuZXR3b3JrIGluc2lkZSBiYW5uZXJcbiAgY29uc3QgcHRzOiBbbnVtYmVyLCBudW1iZXJdW10gPSBbXG4gICAgWzk1LCAxOTVdLFxuICAgIFsxOTUsIDE1Ml0sXG4gICAgWzIyNSwgMjMyXSxcbiAgICBbMzM1LCAxNzVdLFxuICAgIFs0MzAsIDIzMF0sXG4gICAgWzQ4MCwgMTU1XSxcbiAgICBbNTUwLCAyMDBdLFxuICBdO1xuICBjdHguc3Ryb2tlU3R5bGUgPSBwcm9qZWN0LmFjY2VudENvbG9yO1xuICBjdHgubGluZVdpZHRoID0gMi41O1xuICBjdHguYmVnaW5QYXRoKCk7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgcHRzLmxlbmd0aCAtIDE7IGkrKykge1xuICAgIGN0eC5tb3ZlVG8ocHRzW2ldWzBdLCBwdHNbaV1bMV0pO1xuICAgIGN0eC5saW5lVG8ocHRzW2kgKyAxXVswXSwgcHRzW2kgKyAxXVsxXSk7XG4gIH1cbiAgY3R4Lm1vdmVUbyhwdHNbMV1bMF0sIHB0c1sxXVsxXSk7XG4gIGN0eC5saW5lVG8ocHRzWzNdWzBdLCBwdHNbM11bMV0pO1xuICBjdHgubW92ZVRvKHB0c1syXVswXSwgcHRzWzJdWzFdKTtcbiAgY3R4LmxpbmVUbyhwdHNbNF1bMF0sIHB0c1s0XVsxXSk7XG4gIGN0eC5zdHJva2UoKTtcblxuICBmb3IgKGNvbnN0IFtweCwgcHldIG9mIHB0cykge1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguYXJjKHB4LCBweSwgOSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5maWxsU3R5bGUgPSAnIzA3MTIyNic7XG4gICAgY3R4LmZpbGwoKTtcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSBwcm9qZWN0LmFjY2VudENvbG9yO1xuICAgIGN0eC5saW5lV2lkdGggPSAzO1xuICAgIGN0eC5zdHJva2UoKTtcbiAgfVxuXG4gIC8vIFRpdGxlICh3b3JkLXdyYXBwZWQgY2xlYW5seSlcbiAgY3R4LmZvbnQgPSAnNzAwIDQwcHggXCJDaGFrcmEgUGV0Y2hcIiwgc2Fucy1zZXJpZic7XG4gIGN0eC5maWxsU3R5bGUgPSAnI2YyZjlmZic7XG4gIGN0eC50ZXh0QmFzZWxpbmUgPSAndG9wJztcbiAgY29uc3Qgd29yZHMgPSBwcm9qZWN0LnRpdGxlLnNwbGl0KCcgJyk7XG4gIGNvbnN0IGxpbmVzOiBzdHJpbmdbXSA9IFtdO1xuICBsZXQgY3VyID0gJyc7XG4gIGZvciAoY29uc3QgdyBvZiB3b3Jkcykge1xuICAgIGNvbnN0IHRlc3QgPSBjdXIgPyBgJHtjdXJ9ICR7d31gIDogdztcbiAgICBpZiAoY3R4Lm1lYXN1cmVUZXh0KHRlc3QpLndpZHRoID4gNTYwKSB7XG4gICAgICBsaW5lcy5wdXNoKGN1cik7XG4gICAgICBjdXIgPSB3O1xuICAgIH0gZWxzZSB7XG4gICAgICBjdXIgPSB0ZXN0O1xuICAgIH1cbiAgfVxuICBpZiAoY3VyKSBsaW5lcy5wdXNoKGN1cik7XG4gIGxldCB5ID0gMzA0O1xuICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMuc2xpY2UoMCwgMykpIHtcbiAgICBjdHguZmlsbFRleHQobGluZSwgMzYsIHkpO1xuICAgIHkgKz0gNDg7XG4gIH1cblxuICAvLyBTdWJ0aXRsZVxuICBjdHguZm9udCA9ICc0MDAgMjRweCBcIkNoYWtyYSBQZXRjaFwiLCBzYW5zLXNlcmlmJztcbiAgY3R4LmZpbGxTdHlsZSA9ICcjOGVjNWU4JztcbiAgY3R4LmZpbGxUZXh0KHByb2plY3Quc3VidGl0bGUsIDM2LCB5ICsgOCk7XG5cbiAgLy8gS2V5IG1ldHJpY3Mgcm93XG4gIGNvbnN0IG1ldHJpY1kgPSB5ICsgNjY7XG4gIGNvbnN0IGNvbFcgPSAxODA7XG4gIHByb2plY3QubWV0cmljcy5mb3JFYWNoKChtLCBpZHgpID0+IHtcbiAgICBjb25zdCBteCA9IDM2ICsgaWR4ICogKGNvbFcgKyAxNCk7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDAsIDI0MCwgMjU1LCAwLjA4KSc7XG4gICAgY3R4LmZpbGxSZWN0KG14LCBtZXRyaWNZLCBjb2xXLCA4Mik7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMCwgMjQwLCAyNTUsIDAuMjUpJztcbiAgICBjdHgubGluZVdpZHRoID0gMS41O1xuICAgIGN0eC5zdHJva2VSZWN0KG14LCBtZXRyaWNZLCBjb2xXLCA4Mik7XG4gICAgY3R4LmZvbnQgPSAnNDAwIDE2cHggXCJTcGFjZSBNb25vXCIsIG1vbm9zcGFjZSc7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjN2JhOGM3JztcbiAgICBjdHguZmlsbFRleHQobS5sYWJlbC50b1VwcGVyQ2FzZSgpLCBteCArIDEyLCBtZXRyaWNZICsgMTQpO1xuICAgIGN0eC5mb250ID0gJzcwMCAyMnB4IFwiQ2hha3JhIFBldGNoXCIsIHNhbnMtc2VyaWYnO1xuICAgIGN0eC5maWxsU3R5bGUgPSBwcm9qZWN0LmFjY2VudENvbG9yO1xuICAgIGN0eC5maWxsVGV4dChtLnZhbHVlLCBteCArIDEyLCBtZXRyaWNZICsgNDIpO1xuICB9KTtcblxuICAvLyBUYWdzXG4gIGxldCB0eCA9IDM2O1xuICBsZXQgdHkgPSBtZXRyaWNZICsgMTA4O1xuICBjdHguZm9udCA9ICc2MDAgMThweCBcIlNwYWNlIE1vbm9cIiwgbW9ub3NwYWNlJztcbiAgZm9yIChjb25zdCB0YWcgb2YgcHJvamVjdC50YWdzLnNsaWNlKDAsIDYpKSB7XG4gICAgY29uc3QgdyA9IGN0eC5tZWFzdXJlVGV4dCh0YWcpLndpZHRoICsgMjY7XG4gICAgaWYgKHR4ICsgdyA+IDYwNCkge1xuICAgICAgdHggPSAzNjtcbiAgICAgIHR5ICs9IDQyO1xuICAgIH1cbiAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTUsIDM2LCA2OCwgMC45KSc7XG4gICAgY3R4LmZpbGxSZWN0KHR4LCB0eSwgdywgMzIpO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDAsIDI0MCwgMjU1LCAwLjQpJztcbiAgICBjdHgubGluZVdpZHRoID0gMS41O1xuICAgIGN0eC5zdHJva2VSZWN0KHR4LCB0eSwgdywgMzIpO1xuICAgIGN0eC5maWxsU3R5bGUgPSAnI2Q3ZjNmZic7XG4gICAgY3R4LmZpbGxUZXh0KHRhZywgdHggKyAxMywgdHkgKyA2KTtcbiAgICB0eCArPSB3ICsgMTA7XG4gIH1cblxuICAvLyBGb290ZXIgQ1RBXG4gIGN0eC5maWxsU3R5bGUgPSAncmdiYSgwLCAyNDAsIDI1NSwgMC4xNiknO1xuICBjdHguZmlsbFJlY3QoMzYsIDc1MCwgNTY4LCA1Mik7XG4gIGN0eC5zdHJva2VTdHlsZSA9IHByb2plY3QuYWNjZW50Q29sb3I7XG4gIGN0eC5saW5lV2lkdGggPSAyO1xuICBjdHguc3Ryb2tlUmVjdCgzNiwgNzUwLCA1NjgsIDUyKTtcbiAgY3R4LmZvbnQgPSAnNzAwIDIycHggXCJTcGFjZSBNb25vXCIsIG1vbm9zcGFjZSc7XG4gIGN0eC5maWxsU3R5bGUgPSAnI2ZmZmZmZic7XG4gIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgY3R4LmZpbGxUZXh0KCdbIENMSUNLIENBUkQgVE8gSU5TUEVDVCBBUkNISVRFQ1RVUkUgXScsIDMyMCwgNzY0KTtcbiAgY3R4LnRleHRBbGlnbiA9ICdsZWZ0JztcblxuICBjb25zdCB0ZXggPSBuZXcgVEhSRUUuQ2FudmFzVGV4dHVyZShjYW52YXMpO1xuICB0ZXguY29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICB0ZXguYW5pc290cm9weSA9IDQ7XG4gIHJldHVybiB0ZXg7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBidWlsZE5ldXJhbFdvcmxkKHJlbmRlcmVyOiBUSFJFRS5XZWJHTFJlbmRlcmVyKTogUHJvbWlzZTxOZXVyYWxXb3JsZD4ge1xuICBjb25zdCBzY2VuZSA9IG5ldyBUSFJFRS5TY2VuZSgpO1xuICBzY2VuZS5iYWNrZ3JvdW5kID0gbmV3IFRIUkVFLkNvbG9yKCcjMDQwODEyJyk7XG4gIHNjZW5lLmZvZyA9IG5ldyBUSFJFRS5Gb2dFeHAyKCcjMDUwYjE4JywgMC4wMjIpO1xuXG4gIGNvbnN0IHRleHR1cmVzOiBUSFJFRS5UZXh0dXJlW10gPSBbXTtcbiAgY29uc3QgZGlzcG9zYWJsZUdlb3M6IFRIUkVFLkJ1ZmZlckdlb21ldHJ5W10gPSBbXTtcbiAgY29uc3QgZGlzcG9zYWJsZU1hdHM6IFRIUkVFLk1hdGVyaWFsW10gPSBbXTtcblxuICAvLyAxLiBFcXVpcmVjdGFuZ3VsYXIgZGFyayBzdHVkaW8gcmVmbGVjdGlvbiBlbnZpcm9ubWVudCAoUE1SRU0pXG4gIGNvbnN0IHRleExvYWRlciA9IG5ldyBUSFJFRS5UZXh0dXJlTG9hZGVyKCk7XG4gIHRyeSB7XG4gICAgY29uc3QgZW52VGV4ID0gYXdhaXQgdGV4TG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL3RleHR1cmVzL25ldXJhbF9lbnYucG5nJyk7XG4gICAgZW52VGV4Lm1hcHBpbmcgPSBUSFJFRS5FcXVpcmVjdGFuZ3VsYXJSZWZsZWN0aW9uTWFwcGluZztcbiAgICBlbnZUZXguY29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICAgIGNvbnN0IHBtcmVtID0gbmV3IFRIUkVFLlBNUkVNR2VuZXJhdG9yKHJlbmRlcmVyKTtcbiAgICBjb25zdCBlbnZSVCA9IHBtcmVtLmZyb21FcXVpcmVjdGFuZ3VsYXIoZW52VGV4KTtcbiAgICBzY2VuZS5lbnZpcm9ubWVudCA9IGVudlJULnRleHR1cmU7XG4gICAgc2NlbmUuZW52aXJvbm1lbnRJbnRlbnNpdHkgPSAwLjY1O1xuICAgIHBtcmVtLmRpc3Bvc2UoKTtcbiAgICBlbnZUZXguZGlzcG9zZSgpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBGYWxsYmFjayBncmFjZWZ1bGx5IGlmIHRleHR1cmUgZmFpbHNcbiAgfVxuXG4gIC8vIDIuIEF0bW9zcGhlcmljIEdyYWRpZW50IFNreSBEb21lIFNoYWRlclxuICBjb25zdCBza3lHZW8gPSBuZXcgVEhSRUUuU3BoZXJlR2VvbWV0cnkoOTUsIDMyLCAyMCk7XG4gIGNvbnN0IHNreU1hdCA9IG5ldyBUSFJFRS5TaGFkZXJNYXRlcmlhbCh7XG4gICAgc2lkZTogVEhSRUUuQmFja1NpZGUsXG4gICAgZGVwdGhXcml0ZTogZmFsc2UsXG4gICAgdW5pZm9ybXM6IHtcbiAgICAgIHVaZW5pdGg6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignIzA2MGYyNCcpIH0sXG4gICAgICB1SG9yaXpvbjogeyB2YWx1ZTogbmV3IFRIUkVFLkNvbG9yKCcjMTMyYzU4JykgfSxcbiAgICAgIHVHcm91bmQ6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignIzA0MDkxNycpIH0sXG4gICAgfSxcbiAgICB2ZXJ0ZXhTaGFkZXI6IGBcbiAgICAgIHZhcnlpbmcgdmVjMyB2V29ybGREaXI7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIHZlYzQgd3AgPSBtb2RlbE1hdHJpeCAqIHZlYzQocG9zaXRpb24sIDEuMCk7XG4gICAgICAgIHZXb3JsZERpciA9IG5vcm1hbGl6ZShtYXQzKG1vZGVsTWF0cml4KSAqIHBvc2l0aW9uKTtcbiAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogdmlld01hdHJpeCAqIHdwO1xuICAgICAgfVxuICAgIGAsXG4gICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgIHVuaWZvcm0gdmVjMyB1WmVuaXRoO1xuICAgICAgdW5pZm9ybSB2ZWMzIHVIb3Jpem9uO1xuICAgICAgdW5pZm9ybSB2ZWMzIHVHcm91bmQ7XG4gICAgICB2YXJ5aW5nIHZlYzMgdldvcmxkRGlyO1xuICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICBmbG9hdCBoID0gY2xhbXAodldvcmxkRGlyLnksIC0xLjAsIDEuMCk7XG4gICAgICAgIHZlYzMgY29sID0gaCA+PSAwLjBcbiAgICAgICAgICA/IG1peCh1SG9yaXpvbiwgdVplbml0aCwgcG93KG1heChoLCAxZS00KSwgMC41OCkpXG4gICAgICAgICAgOiBtaXgodUhvcml6b24sIHVHcm91bmQsIHBvdyhtYXgoLWgsIDFlLTQpLCAwLjQ1KSk7XG4gICAgICAgIGdsX0ZyYWdDb2xvciA9IHZlYzQoY29sLCAxLjApO1xuICAgICAgICAjaW5jbHVkZSA8dG9uZW1hcHBpbmdfZnJhZ21lbnQ+XG4gICAgICAgICNpbmNsdWRlIDxjb2xvcnNwYWNlX2ZyYWdtZW50PlxuICAgICAgfVxuICAgIGAsXG4gIH0pO1xuICBjb25zdCBza3lEb21lID0gbmV3IFRIUkVFLk1lc2goc2t5R2VvLCBza3lNYXQpO1xuICBzY2VuZS5hZGQoc2t5RG9tZSk7XG4gIGRpc3Bvc2FibGVHZW9zLnB1c2goc2t5R2VvKTtcbiAgZGlzcG9zYWJsZU1hdHMucHVzaChza3lNYXQpO1xuXG4gIC8vIDMuIEJhbGFuY2VkIEhpZ2gtVGVjaCBNb29keSBMaWdodGluZyAoY29uc3RhbnQgbGlnaHQgY291bnQgLT4gemVybyBydW50aW1lIHJlY29tcGlsZXMpXG4gIGNvbnN0IGhlbWlMaWdodCA9IG5ldyBUSFJFRS5IZW1pc3BoZXJlTGlnaHQoJyM3MGM2ZmYnLCAnIzBjMWEzNicsIDEuNjUpO1xuICBzY2VuZS5hZGQoaGVtaUxpZ2h0KTtcblxuICBjb25zdCBrZXlMaWdodCA9IG5ldyBUSFJFRS5EaXJlY3Rpb25hbExpZ2h0KCcjYmZlOWZmJywgMi4yKTtcbiAga2V5TGlnaHQucG9zaXRpb24uc2V0KDEwLCAxOCwgMTIpO1xuICBzY2VuZS5hZGQoa2V5TGlnaHQpO1xuXG4gIGNvbnN0IHJpbUxpZ2h0ID0gbmV3IFRIUkVFLkRpcmVjdGlvbmFsTGlnaHQoJyMwMDY2ZmYnLCAxLjI1KTtcbiAgcmltTGlnaHQucG9zaXRpb24uc2V0KC0xNCwgOCwgLTEyKTtcbiAgc2NlbmUuYWRkKHJpbUxpZ2h0KTtcblxuICBjb25zdCBjb3JlUG9pbnRMaWdodCA9IG5ldyBUSFJFRS5Qb2ludExpZ2h0KCcjMDBmMGZmJywgMTQsIDIyLCAxLjgpO1xuICBjb3JlUG9pbnRMaWdodC5wb3NpdGlvbi5zZXQoMCwgMi41LCAwKTtcbiAgc2NlbmUuYWRkKGNvcmVQb2ludExpZ2h0KTtcblxuICBjb25zdCBhY2NlbnRQb2ludExpZ2h0ID0gbmV3IFRIUkVFLlBvaW50TGlnaHQoJyMwMDY2ZmYnLCAxMCwgMjgsIDEuOCk7XG4gIGFjY2VudFBvaW50TGlnaHQucG9zaXRpb24uc2V0KDAsIDMuMCwgLTEzLjUpO1xuICBzY2VuZS5hZGQoYWNjZW50UG9pbnRMaWdodCk7XG5cbiAgLy8gNC4gR2xvd2luZyBOZXVyYWwtR3JpZCBGbG9vciBTaGFkZXJcbiAgY29uc3QgZmxvb3JHZW8gPSBuZXcgVEhSRUUuUGxhbmVHZW9tZXRyeSgxMTAsIDExMCwgMSwgMSk7XG4gIGZsb29yR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgY29uc3QgZmxvb3JNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgIHVuaWZvcm1zOiB7XG4gICAgICB1VGltZTogeyB2YWx1ZTogMCB9LFxuICAgICAgdUN5YW46IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignIzAwZjBmZicpIH0sXG4gICAgICB1Qmx1ZTogeyB2YWx1ZTogbmV3IFRIUkVFLkNvbG9yKCcjMDA2NmZmJykgfSxcbiAgICB9LFxuICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgdmFyeWluZyB2ZWMzIHZXb3JsZFBvcztcbiAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgdmVjNCB3cCA9IG1vZGVsTWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgdldvcmxkUG9zID0gd3AueHl6O1xuICAgICAgICBnbF9Qb3NpdGlvbiA9IHByb2plY3Rpb25NYXRyaXggKiB2aWV3TWF0cml4ICogd3A7XG4gICAgICB9XG4gICAgYCxcbiAgICBmcmFnbWVudFNoYWRlcjogYFxuICAgICAgdW5pZm9ybSBmbG9hdCB1VGltZTtcbiAgICAgIHVuaWZvcm0gdmVjMyB1Q3lhbjtcbiAgICAgIHVuaWZvcm0gdmVjMyB1Qmx1ZTtcbiAgICAgIHZhcnlpbmcgdmVjMyB2V29ybGRQb3M7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIHZlYzIgcCA9IHZXb3JsZFBvcy54ejtcbiAgICAgICAgZmxvYXQgZGlzdCA9IGxlbmd0aChwKTtcbiAgICAgICAgZmxvYXQgZmFkZSA9IHNtb290aHN0ZXAoNDIuMCwgNC4wLCBkaXN0KTtcblxuICAgICAgICAvLyBQcmltYXJ5IDEuNW0gZ3JpZCArIHN1Yi1ncmlkXG4gICAgICAgIHZlYzIgZzEgPSBhYnMoZnJhY3QocCAvIDEuNSAtIDAuNSkgLSAwLjUpIC8gZndpZHRoKHAgLyAxLjUpO1xuICAgICAgICBmbG9hdCBsaW5lMSA9IDEuMCAtIG1pbihtaW4oZzEueCwgZzEueSksIDEuMCk7XG5cbiAgICAgICAgdmVjMiBnMiA9IGFicyhmcmFjdChwIC8gNi4wIC0gMC41KSAtIDAuNSkgLyBmd2lkdGgocCAvIDYuMCk7XG4gICAgICAgIGZsb2F0IGxpbmUyID0gMS4wIC0gbWluKG1pbihnMi54LCBnMi55KSwgMS4wKTtcblxuICAgICAgICAvLyBSYWRpYWwgbmV1cmFsIHB1bHNlIHdhdmVcbiAgICAgICAgZmxvYXQgd2F2ZSA9IGV4cCgtcG93KGZyYWN0KGRpc3QgKiAwLjA2IC0gdVRpbWUgKiAwLjE0KSAtIDAuNSwgMi4wKSAqIDkwLjApO1xuICAgICAgICB2ZWMzIGNvbCA9IG1peCh1Qmx1ZSwgdUN5YW4sIGNsYW1wKGxpbmUyICsgd2F2ZSAqIDAuOSwgMC4wLCAxLjApKTtcbiAgICAgICAgZmxvYXQgYWxwaGEgPSAobGluZTEgKiAwLjE4ICsgbGluZTIgKiAwLjM0ICsgd2F2ZSAqIDAuMTYpICogZmFkZTtcblxuICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCAqICgwLjg1ICsgd2F2ZSAqIDAuOSksIGFscGhhKTtcbiAgICAgIH1cbiAgICBgLFxuICB9KTtcbiAgY29uc3QgZmxvb3JNZXNoID0gbmV3IFRIUkVFLk1lc2goZmxvb3JHZW8sIGZsb29yTWF0KTtcbiAgZmxvb3JNZXNoLnBvc2l0aW9uLnkgPSAwLjA7XG4gIHNjZW5lLmFkZChmbG9vck1lc2gpO1xuICBkaXNwb3NhYmxlR2Vvcy5wdXNoKGZsb29yR2VvKTtcbiAgZGlzcG9zYWJsZU1hdHMucHVzaChmbG9vck1hdCk7XG5cbiAgLy8gNS4gR1BVLUFuaW1hdGVkIEFtYmllbnQgTmV1cmFsIERhdGEgUGFydGljbGVzXG4gIGNvbnN0IHBhcnRpY2xlQ291bnQgPSA0MjA7XG4gIGNvbnN0IHBQb3MgPSBuZXcgRmxvYXQzMkFycmF5KHBhcnRpY2xlQ291bnQgKiAzKTtcbiAgY29uc3QgcFNlZWQgPSBuZXcgRmxvYXQzMkFycmF5KHBhcnRpY2xlQ291bnQpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IHBhcnRpY2xlQ291bnQ7IGkrKykge1xuICAgIHBQb3NbaSAqIDMgKyAwXSA9IChNYXRoLnJhbmRvbSgpIC0gMC41KSAqIDQ4O1xuICAgIHBQb3NbaSAqIDMgKyAxXSA9IDAuNCArIE1hdGgucmFuZG9tKCkgKiA5LjU7XG4gICAgcFBvc1tpICogMyArIDJdID0gKE1hdGgucmFuZG9tKCkgLSAwLjUpICogNDQgLSA0O1xuICAgIHBTZWVkW2ldID0gTWF0aC5yYW5kb20oKSAqIDYuMjgzMTtcbiAgfVxuICBjb25zdCBwR2VvID0gbmV3IFRIUkVFLkJ1ZmZlckdlb21ldHJ5KCk7XG4gIHBHZW8uc2V0QXR0cmlidXRlKCdwb3NpdGlvbicsIG5ldyBUSFJFRS5CdWZmZXJBdHRyaWJ1dGUocFBvcywgMykpO1xuICBwR2VvLnNldEF0dHJpYnV0ZSgnYVNlZWQnLCBuZXcgVEhSRUUuQnVmZmVyQXR0cmlidXRlKHBTZWVkLCAxKSk7XG4gIGNvbnN0IHBNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgIGJsZW5kaW5nOiBUSFJFRS5BZGRpdGl2ZUJsZW5kaW5nLFxuICAgIHVuaWZvcm1zOiB7XG4gICAgICB1VGltZTogeyB2YWx1ZTogMCB9LFxuICAgICAgdVBpeGVsUmF0aW86IHsgdmFsdWU6IE1hdGgubWluKHdpbmRvdy5kZXZpY2VQaXhlbFJhdGlvIHx8IDEsIDEuNSkgfSxcbiAgICB9LFxuICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgYXR0cmlidXRlIGZsb2F0IGFTZWVkO1xuICAgICAgdW5pZm9ybSBmbG9hdCB1VGltZTtcbiAgICAgIHVuaWZvcm0gZmxvYXQgdVBpeGVsUmF0aW87XG4gICAgICB2YXJ5aW5nIGZsb2F0IHZBbHBoYTtcbiAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgdmVjMyBwb3MgPSBwb3NpdGlvbjtcbiAgICAgICAgcG9zLnkgKz0gc2luKHVUaW1lICogMC42NSArIGFTZWVkKSAqIDAuMzU7XG4gICAgICAgIHBvcy54ICs9IGNvcyh1VGltZSAqIDAuMzUgKyBhU2VlZCAqIDEuNykgKiAwLjIyO1xuICAgICAgICB2ZWM0IG12ID0gbW9kZWxWaWV3TWF0cml4ICogdmVjNChwb3MsIDEuMCk7XG4gICAgICAgIGdsX1Bvc2l0aW9uID0gcHJvamVjdGlvbk1hdHJpeCAqIG12O1xuICAgICAgICBnbF9Qb2ludFNpemUgPSBjbGFtcCgoMTguMCAqIHVQaXhlbFJhdGlvKSAvIG1heCgtbXYueiwgMS4wKSwgMi4wLCA5LjApO1xuICAgICAgICB2QWxwaGEgPSAwLjM1ICsgMC41NSAqICgwLjUgKyAwLjUgKiBzaW4odVRpbWUgKiAxLjQgKyBhU2VlZCAqIDMuMCkpO1xuICAgICAgfVxuICAgIGAsXG4gICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgIHZhcnlpbmcgZmxvYXQgdkFscGhhO1xuICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICBmbG9hdCBkID0gbGVuZ3RoKGdsX1BvaW50Q29vcmQgLSAwLjUpO1xuICAgICAgICBpZiAoZCA+IDAuNSkgZGlzY2FyZDtcbiAgICAgICAgZmxvYXQgZ2xvdyA9IHNtb290aHN0ZXAoMC41LCAwLjA1LCBkKTtcbiAgICAgICAgdmVjMyBjb2wgPSBtaXgodmVjMygwLjAsIDAuNCwgMS4wKSwgdmVjMygwLjAsIDAuOTQsIDEuMCksIGdsb3cpO1xuICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCwgZ2xvdyAqIHZBbHBoYSAqIDAuNzUpO1xuICAgICAgfVxuICAgIGAsXG4gIH0pO1xuICBjb25zdCBwYXJ0aWNsZXMgPSBuZXcgVEhSRUUuUG9pbnRzKHBHZW8sIHBNYXQpO1xuICBzY2VuZS5hZGQocGFydGljbGVzKTtcbiAgZGlzcG9zYWJsZUdlb3MucHVzaChwR2VvKTtcbiAgZGlzcG9zYWJsZU1hdHMucHVzaChwTWF0KTtcblxuICAvLyA2LiBDZW50cmFsIDNEIE5ldXJhbCBDb3JlIChCbGVuZGVyIEdMQiArIFN5bmFwdGljIFdlYilcbiAgY29uc3QgY29yZVBpdm90ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIGNvcmVQaXZvdC5wb3NpdGlvbi5zZXQoMS4xNSwgMC4wLCAwLjApO1xuICBzY2VuZS5hZGQoY29yZVBpdm90KTtcblxuICBsZXQgZ3lyb091dGVyOiBUSFJFRS5PYmplY3QzRCB8IG51bGwgPSBudWxsO1xuICBsZXQgZ3lyb01pZDogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcbiAgbGV0IGd5cm9Jbm5lcjogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcbiAgbGV0IGNvcmVTaGVsbDogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcblxuICBjb25zdCBnbHRmTG9hZGVyID0gbmV3IEdMVEZMb2FkZXIoKTtcbiAgdHJ5IHtcbiAgICBjb25zdCBnbHRmID0gYXdhaXQgZ2x0ZkxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvbmV1cmFsX2NvcmUuZ2xiJyk7XG4gICAgY29uc3QgbW9kZWwgPSBnbHRmLnNjZW5lO1xuICAgIG1vZGVsLnNjYWxlLnNldFNjYWxhcigxLjA4KTtcbiAgICBjb3JlUGl2b3QuYWRkKG1vZGVsKTtcbiAgICBneXJvT3V0ZXIgPSBtb2RlbC5nZXRPYmplY3RCeU5hbWUoJ0d5cm9SaW5nT3V0ZXInKSA/PyBudWxsO1xuICAgIGd5cm9NaWQgPSBtb2RlbC5nZXRPYmplY3RCeU5hbWUoJ0d5cm9SaW5nTWlkJykgPz8gbnVsbDtcbiAgICBneXJvSW5uZXIgPSBtb2RlbC5nZXRPYmplY3RCeU5hbWUoJ0d5cm9SaW5nSW5uZXInKSA/PyBudWxsO1xuICAgIGNvcmVTaGVsbCA9IG1vZGVsLmdldE9iamVjdEJ5TmFtZSgnQ29yZVNoZWxsJykgPz8gbnVsbDtcbiAgfSBjYXRjaCAoZXJyKSB7XG4gICAgY29uc29sZS53YXJuKCdDb3VsZCBub3QgbG9hZCBuZXVyYWxfY29yZS5nbGIsIGNyZWF0aW5nIGZhbGxiYWNrIGNvcmU6JywgZXJyKTtcbiAgICBjb25zdCBmYkdlbyA9IG5ldyBUSFJFRS5JY29zYWhlZHJvbkdlb21ldHJ5KDEuMSwgMSk7XG4gICAgY29uc3QgZmJNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6ICcjMDkxNTI5JyxcbiAgICAgIGVtaXNzaXZlOiAnIzAwZjBmZicsXG4gICAgICBlbWlzc2l2ZUludGVuc2l0eTogMC43LFxuICAgICAgd2lyZWZyYW1lOiB0cnVlLFxuICAgIH0pO1xuICAgIGNvbnN0IGZiID0gbmV3IFRIUkVFLk1lc2goZmJHZW8sIGZiTWF0KTtcbiAgICBmYi5wb3NpdGlvbi55ID0gMi4wO1xuICAgIGNvcmVQaXZvdC5hZGQoZmIpO1xuICAgIGNvcmVTaGVsbCA9IGZiO1xuICAgIGRpc3Bvc2FibGVHZW9zLnB1c2goZmJHZW8pO1xuICAgIGRpc3Bvc2FibGVNYXRzLnB1c2goZmJNYXQpO1xuICB9XG5cbiAgLy8gU3luYXB0aWMgTmV1cmFsIE5ldHdvcmsgSGFsbyBhcm91bmQgdGhlIENvcmVcbiAgY29uc3Qgc3luYXBzZUdyb3VwID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIHN5bmFwc2VHcm91cC5wb3NpdGlvbi5zZXQoMCwgMi4xNSwgMCk7XG4gIGNvcmVQaXZvdC5hZGQoc3luYXBzZUdyb3VwKTtcblxuICBjb25zdCBzeW5Qb2ludHM6IFRIUkVFLlZlY3RvcjNbXSA9IFtdO1xuICBjb25zdCBzeW5Ob2RlQ291bnQgPSAyNjtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBzeW5Ob2RlQ291bnQ7IGkrKykge1xuICAgIGNvbnN0IHBoaSA9IE1hdGguYWNvcygxIC0gKDIgKiAoaSArIDAuNSkpIC8gc3luTm9kZUNvdW50KTtcbiAgICBjb25zdCB0aGV0YSA9IE1hdGguUEkgKiAoMSArIE1hdGguc3FydCg1KSkgKiBpO1xuICAgIGNvbnN0IHIgPSAyLjI1ICsgKGkgJSAzKSAqIDAuMzI7XG4gICAgc3luUG9pbnRzLnB1c2goXG4gICAgICBuZXcgVEhSRUUuVmVjdG9yMyhcbiAgICAgICAgciAqIE1hdGguc2luKHBoaSkgKiBNYXRoLmNvcyh0aGV0YSksXG4gICAgICAgIHIgKiBNYXRoLmNvcyhwaGkpICogMC44MixcbiAgICAgICAgciAqIE1hdGguc2luKHBoaSkgKiBNYXRoLnNpbih0aGV0YSlcbiAgICAgIClcbiAgICApO1xuICB9XG5cbiAgY29uc3Qgc3luU3BoZXJlR2VvID0gbmV3IFRIUkVFLlNwaGVyZUdlb21ldHJ5KDAuMDU1LCAxMCwgMTApO1xuICBjb25zdCBzeW5TcGhlcmVNYXQgPSBuZXcgVEhSRUUuTWVzaEJhc2ljTWF0ZXJpYWwoeyBjb2xvcjogJyMwMGYwZmYnIH0pO1xuICBjb25zdCBzeW5JbnN0ID0gbmV3IFRIUkVFLkluc3RhbmNlZE1lc2goc3luU3BoZXJlR2VvLCBzeW5TcGhlcmVNYXQsIHN5bk5vZGVDb3VudCk7XG4gIGNvbnN0IGR1bW15ID0gbmV3IFRIUkVFLk9iamVjdDNEKCk7XG4gIHN5blBvaW50cy5mb3JFYWNoKChwdCwgaWR4KSA9PiB7XG4gICAgZHVtbXkucG9zaXRpb24uY29weShwdCk7XG4gICAgZHVtbXkudXBkYXRlTWF0cml4KCk7XG4gICAgc3luSW5zdC5zZXRNYXRyaXhBdChpZHgsIGR1bW15Lm1hdHJpeCk7XG4gIH0pO1xuICBzeW5JbnN0Lmluc3RhbmNlTWF0cml4Lm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgc3luYXBzZUdyb3VwLmFkZChzeW5JbnN0KTtcbiAgZGlzcG9zYWJsZUdlb3MucHVzaChzeW5TcGhlcmVHZW8pO1xuICBkaXNwb3NhYmxlTWF0cy5wdXNoKHN5blNwaGVyZU1hdCk7XG5cbiAgY29uc3QgZWRnZVZlcnRzOiBudW1iZXJbXSA9IFtdO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IHN5blBvaW50cy5sZW5ndGg7IGkrKykge1xuICAgIGZvciAobGV0IGogPSBpICsgMTsgaiA8IHN5blBvaW50cy5sZW5ndGg7IGorKykge1xuICAgICAgaWYgKHN5blBvaW50c1tpXS5kaXN0YW5jZVRvKHN5blBvaW50c1tqXSkgPCAyLjA1KSB7XG4gICAgICAgIGVkZ2VWZXJ0cy5wdXNoKFxuICAgICAgICAgIHN5blBvaW50c1tpXS54LFxuICAgICAgICAgIHN5blBvaW50c1tpXS55LFxuICAgICAgICAgIHN5blBvaW50c1tpXS56LFxuICAgICAgICAgIHN5blBvaW50c1tqXS54LFxuICAgICAgICAgIHN5blBvaW50c1tqXS55LFxuICAgICAgICAgIHN5blBvaW50c1tqXS56XG4gICAgICAgICk7XG4gICAgICB9XG4gICAgfVxuICB9XG4gIGNvbnN0IGVkZ2VHZW8gPSBuZXcgVEhSRUUuQnVmZmVyR2VvbWV0cnkoKTtcbiAgZWRnZUdlby5zZXRBdHRyaWJ1dGUoJ3Bvc2l0aW9uJywgbmV3IFRIUkVFLkZsb2F0MzJCdWZmZXJBdHRyaWJ1dGUoZWRnZVZlcnRzLCAzKSk7XG4gIGNvbnN0IGVkZ2VNYXQgPSBuZXcgVEhSRUUuTGluZUJhc2ljTWF0ZXJpYWwoe1xuICAgIGNvbG9yOiAnIzAwYjdmZicsXG4gICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgb3BhY2l0eTogMC4zNCxcbiAgfSk7XG4gIHN5bmFwc2VHcm91cC5hZGQobmV3IFRIUkVFLkxpbmVTZWdtZW50cyhlZGdlR2VvLCBlZGdlTWF0KSk7XG4gIGRpc3Bvc2FibGVHZW9zLnB1c2goZWRnZUdlbyk7XG4gIGRpc3Bvc2FibGVNYXRzLnB1c2goZWRnZU1hdCk7XG5cbiAgLy8gQ29ubmVjdGluZyBEYXRhIFBhdGh3YXlzIG9uIHRoZSBGbG9vciBmcm9tIENlbnRyYWwgQ29yZSB0byBlYWNoIFpvbmVcbiAgY29uc3QgY29uZHVpdFRhcmdldHMgPSBbXG4gICAgbmV3IFRIUkVFLlZlY3RvcjMoMTIuMCwgMC4wNCwgLTIuNSksXG4gICAgbmV3IFRIUkVFLlZlY3RvcjMoLTEyLjAsIDAuMDQsIC0yLjYpLFxuICAgIG5ldyBUSFJFRS5WZWN0b3IzKDAuMCwgMC4wNCwgLTEzLjUpLFxuICBdO1xuICBjb25zdCBjb25kdWl0TWF0ID0gbmV3IFRIUkVFLkxpbmVCYXNpY01hdGVyaWFsKHtcbiAgICBjb2xvcjogJyMwMGYwZmYnLFxuICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgIG9wYWNpdHk6IDAuMzgsXG4gIH0pO1xuICBkaXNwb3NhYmxlTWF0cy5wdXNoKGNvbmR1aXRNYXQpO1xuICBmb3IgKGNvbnN0IGRlc3Qgb2YgY29uZHVpdFRhcmdldHMpIHtcbiAgICBjb25zdCBjdXJ2ZSA9IG5ldyBUSFJFRS5RdWFkcmF0aWNCZXppZXJDdXJ2ZTMoXG4gICAgICBuZXcgVEhSRUUuVmVjdG9yMygxLjE1LCAwLjA0LCAwLjApLFxuICAgICAgbmV3IFRIUkVFLlZlY3RvcjMoKDEuMTUgKyBkZXN0LngpICogMC41LCAwLjA0LCBkZXN0LnogKiAwLjI1KSxcbiAgICAgIGRlc3RcbiAgICApO1xuICAgIGNvbnN0IHB0cyA9IGN1cnZlLmdldFBvaW50cygyOCk7XG4gICAgY29uc3QgY0dlbyA9IG5ldyBUSFJFRS5CdWZmZXJHZW9tZXRyeSgpLnNldEZyb21Qb2ludHMocHRzKTtcbiAgICBzY2VuZS5hZGQobmV3IFRIUkVFLkxpbmUoY0dlbywgY29uZHVpdE1hdCkpO1xuICAgIGRpc3Bvc2FibGVHZW9zLnB1c2goY0dlbyk7XG4gIH1cblxuICAvLyA3LiBURUNIIFNUQUNLIDNEIFpPTkUgKE9yYml0aW5nIDMtQ2F0ZWdvcnkgQ29uc3RlbGxhdGlvbiBhdCBbMTIsIDIuMjUsIC0yLjVdKVxuICBjb25zdCB0ZWNoWm9uZUdyb3VwID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIHRlY2hab25lR3JvdXAucG9zaXRpb24uc2V0KDEyLjAsIDIuMjUsIC0yLjUpO1xuICBzY2VuZS5hZGQodGVjaFpvbmVHcm91cCk7XG5cbiAgLy8gR2xvd2luZyBwZWRlc3RhbCByaW5ncyBmb3IgVGVjaCBTdGFjayB6b25lXG4gIGNvbnN0IHJpbmdDb25maWdzID0gW1xuICAgIHsgcmFkaXVzOiA0LjE1LCB5OiAxLjM1LCBjb2xvcjogJyMwMGYwZmYnIH0sXG4gICAgeyByYWRpdXM6IDMuNDUsIHk6IDAuMCwgY29sb3I6ICcjMmI4Y2ZmJyB9LFxuICAgIHsgcmFkaXVzOiAzLjg1LCB5OiAtMS4zNSwgY29sb3I6ICcjMDBlNWEwJyB9LFxuICBdO1xuICBmb3IgKGNvbnN0IHJjIG9mIHJpbmdDb25maWdzKSB7XG4gICAgY29uc3QgckdlbyA9IG5ldyBUSFJFRS5Ub3J1c0dlb21ldHJ5KHJjLnJhZGl1cywgMC4wMiwgMTAsIDgwKTtcbiAgICByR2VvLnJvdGF0ZVgoTWF0aC5QSSAvIDIpO1xuICAgIGNvbnN0IHJNYXQgPSBuZXcgVEhSRUUuTWVzaEJhc2ljTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IHJjLmNvbG9yLFxuICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICBvcGFjaXR5OiAwLjMyLFxuICAgIH0pO1xuICAgIGNvbnN0IHJNZXNoID0gbmV3IFRIUkVFLk1lc2gockdlbywgck1hdCk7XG4gICAgck1lc2gucG9zaXRpb24ueSA9IHJjLnkgLSAwLjQyO1xuICAgIHRlY2hab25lR3JvdXAuYWRkKHJNZXNoKTtcbiAgICBkaXNwb3NhYmxlR2Vvcy5wdXNoKHJHZW8pO1xuICAgIGRpc3Bvc2FibGVNYXRzLnB1c2gock1hdCk7XG4gIH1cblxuICAvLyBDZW50cmFsIG1pbmkgYmVhY29uIGluc2lkZSBUZWNoIFN0YWNrIGNsdXN0ZXJcbiAgY29uc3QgdGVjaENvcmVHZW8gPSBuZXcgVEhSRUUuT2N0YWhlZHJvbkdlb21ldHJ5KDAuNjUsIDApO1xuICBjb25zdCB0ZWNoQ29yZU1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgY29sb3I6ICcjMDcxNDJiJyxcbiAgICBlbWlzc2l2ZTogJyMwMDY2ZmYnLFxuICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjEsXG4gICAgbWV0YWxuZXNzOiAwLjg1LFxuICAgIHJvdWdobmVzczogMC4yLFxuICB9KTtcbiAgY29uc3QgdGVjaENvcmVNZXNoID0gbmV3IFRIUkVFLk1lc2godGVjaENvcmVHZW8sIHRlY2hDb3JlTWF0KTtcbiAgdGVjaFpvbmVHcm91cC5hZGQodGVjaENvcmVNZXNoKTtcbiAgZGlzcG9zYWJsZUdlb3MucHVzaCh0ZWNoQ29yZUdlbyk7XG4gIGRpc3Bvc2FibGVNYXRzLnB1c2godGVjaENvcmVNYXQpO1xuXG4gIGNvbnN0IHRlY2hOb2RlczogSW50ZXJhY3RpdmVUZWNoTm9kZVtdID0gW107XG4gIGNvbnN0IGludGVyYWN0aXZlTWVzaGVzOiBUSFJFRS5PYmplY3QzRFtdID0gW107XG5cbiAgY29uc3QgYmFkZ2VHZW8gPSBuZXcgVEhSRUUuUGxhbmVHZW9tZXRyeSgxLjc4LCAwLjYyKTtcbiAgY29uc3QgZnJhbWVHZW8gPSBuZXcgVEhSRUUuQm94R2VvbWV0cnkoMS44NiwgMC43MCwgMC4wOCk7XG4gIGRpc3Bvc2FibGVHZW9zLnB1c2goYmFkZ2VHZW8sIGZyYW1lR2VvKTtcblxuICBjb25zdCBub2Rlc0J5UmluZzogVGVjaE5vZGVEYXRhW11bXSA9IFtbXSwgW10sIFtdXTtcbiAgZm9yIChjb25zdCBuIG9mIFRFQ0hfTk9ERVMpIG5vZGVzQnlSaW5nW24ucmluZ0luZGV4XS5wdXNoKG4pO1xuXG4gIG5vZGVzQnlSaW5nLmZvckVhY2goKHJpbmdOb2RlcywgcklkeCkgPT4ge1xuICAgIGNvbnN0IHJjID0gcmluZ0NvbmZpZ3NbcklkeF07XG4gICAgY29uc3QgY291bnQgPSByaW5nTm9kZXMubGVuZ3RoO1xuICAgIGNvbnN0IHNwZWVkID0gcklkeCA9PT0gMCA/IDAuMTIgOiBySWR4ID09PSAxID8gLTAuMTUgOiAwLjExO1xuXG4gICAgcmluZ05vZGVzLmZvckVhY2goKG5vZGVEYXRhLCBpZHgpID0+IHtcbiAgICAgIC8vIFNwcmVhZCBuaWNlbHkgYWNyb3NzIHRoZSBmcm9udC9zaWRlcyBzbyBhbGwgbm9kZXMgYXJlIHZpc2libGUgJiBvcmJpdGluZ1xuICAgICAgY29uc3QgYW5nbGUgPSAoaWR4IC8gY291bnQpICogTWF0aC5QSSAqIDIgKyBySWR4ICogMC40NTtcbiAgICAgIGNvbnN0IGcgPSBuZXcgVEhSRUUuR3JvdXAoKTtcblxuICAgICAgY29uc3QgdGV4ID0gY3JlYXRlVGVjaEJhZGdlVGV4dHVyZShub2RlRGF0YSk7XG4gICAgICB0ZXh0dXJlcy5wdXNoKHRleCk7XG5cbiAgICAgIGNvbnN0IGZyYW1lTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgICAgY29sb3I6ICcjMDYxMjI0JyxcbiAgICAgICAgZW1pc3NpdmU6IG5ldyBUSFJFRS5Db2xvcihub2RlRGF0YS5jb2xvciksXG4gICAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAwLjQ1LFxuICAgICAgICBtZXRhbG5lc3M6IDAuOCxcbiAgICAgICAgcm91Z2huZXNzOiAwLjI1LFxuICAgICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgICAgb3BhY2l0eTogMC45NixcbiAgICAgIH0pO1xuICAgICAgY29uc3QgZmFjZU1hdCA9IG5ldyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbCh7XG4gICAgICAgIG1hcDogdGV4LFxuICAgICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgICAgb3BhY2l0eTogMC45OCxcbiAgICAgIH0pO1xuICAgICAgZGlzcG9zYWJsZU1hdHMucHVzaChmcmFtZU1hdCwgZmFjZU1hdCk7XG5cbiAgICAgIGNvbnN0IGZyYW1lTWVzaCA9IG5ldyBUSFJFRS5NZXNoKGZyYW1lR2VvLCBmcmFtZU1hdCk7XG4gICAgICBmcmFtZU1lc2gudXNlckRhdGEgPSB7IGtpbmQ6ICd0ZWNoJywgaWQ6IG5vZGVEYXRhLmlkIH07XG4gICAgICBnLmFkZChmcmFtZU1lc2gpO1xuXG4gICAgICBjb25zdCBmcm9udEZhY2UgPSBuZXcgVEhSRUUuTWVzaChiYWRnZUdlbywgZmFjZU1hdCk7XG4gICAgICBmcm9udEZhY2UucG9zaXRpb24ueiA9IDAuMDQ0O1xuICAgICAgZnJvbnRGYWNlLnVzZXJEYXRhID0geyBraW5kOiAndGVjaCcsIGlkOiBub2RlRGF0YS5pZCB9O1xuICAgICAgZy5hZGQoZnJvbnRGYWNlKTtcblxuICAgICAgY29uc3QgYmFja0ZhY2UgPSBuZXcgVEhSRUUuTWVzaChiYWRnZUdlbywgZmFjZU1hdCk7XG4gICAgICBiYWNrRmFjZS5wb3NpdGlvbi56ID0gLTAuMDQ0O1xuICAgICAgYmFja0ZhY2Uucm90YXRpb24ueSA9IE1hdGguUEk7XG4gICAgICBiYWNrRmFjZS51c2VyRGF0YSA9IHsga2luZDogJ3RlY2gnLCBpZDogbm9kZURhdGEuaWQgfTtcbiAgICAgIGcuYWRkKGJhY2tGYWNlKTtcblxuICAgICAgY29uc3QgbHggPSBNYXRoLnNpbihhbmdsZSkgKiByYy5yYWRpdXM7XG4gICAgICBjb25zdCBseiA9IE1hdGguY29zKGFuZ2xlKSAqIHJjLnJhZGl1cyAqIDAuNTU7XG4gICAgICBnLnBvc2l0aW9uLnNldChseCwgcmMueSwgbHopO1xuICAgICAgdGVjaFpvbmVHcm91cC5hZGQoZyk7XG5cbiAgICAgIGludGVyYWN0aXZlTWVzaGVzLnB1c2goZnJhbWVNZXNoLCBmcm9udEZhY2UpO1xuICAgICAgdGVjaE5vZGVzLnB1c2goe1xuICAgICAgICBkYXRhOiBub2RlRGF0YSxcbiAgICAgICAgZ3JvdXA6IGcsXG4gICAgICAgIGhpdE1lc2g6IGZyYW1lTWVzaCxcbiAgICAgICAgZnJhbWVNYXQsXG4gICAgICAgIGZhY2VNYXQsXG4gICAgICAgIGJhc2VMb2NhbFBvczogbmV3IFRIUkVFLlZlY3RvcjMobHgsIHJjLnksIGx6KSxcbiAgICAgICAgb3JiaXRBbmdsZTogYW5nbGUsXG4gICAgICAgIG9yYml0UmFkaXVzOiByYy5yYWRpdXMsXG4gICAgICAgIG9yYml0SGVpZ2h0OiByYy55LFxuICAgICAgICBvcmJpdFNwZWVkOiBzcGVlZCxcbiAgICAgICAgaG92ZXJBbW91bnQ6IDAsXG4gICAgICB9KTtcbiAgICB9KTtcbiAgfSk7XG5cbiAgLy8gOC4gUFJPSkVDVFMgM0QgWk9ORSAoSG9sb2dyYXBoaWMgVHJhZGluZyBDYXJkcyBhdCBbLTEyLCAyLjIsIC0yLjZdKVxuICBjb25zdCBwcm9qZWN0c1pvbmVHcm91cCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBwcm9qZWN0c1pvbmVHcm91cC5wb3NpdGlvbi5zZXQoLTEyLjAsIDIuMiwgLTIuNik7XG4gIHNjZW5lLmFkZChwcm9qZWN0c1pvbmVHcm91cCk7XG5cbiAgY29uc3QgcHJvamVjdENhcmRzOiBJbnRlcmFjdGl2ZVByb2plY3RDYXJkW10gPSBbXTtcbiAgY29uc3QgY2FyZEZhY2VHZW8gPSBuZXcgVEhSRUUuUGxhbmVHZW9tZXRyeSgyLjQ1LCAzLjIyKTtcbiAgY29uc3QgY2FyZEZyYW1lR2VvID0gbmV3IFRIUkVFLkJveEdlb21ldHJ5KDIuNTgsIDMuMzUsIDAuMSk7XG4gIGRpc3Bvc2FibGVHZW9zLnB1c2goY2FyZEZhY2VHZW8sIGNhcmRGcmFtZUdlbyk7XG5cbiAgUFJPSkVDVFMuZm9yRWFjaCgocHJvaiwgaWR4KSA9PiB7XG4gICAgY29uc3Qgb2Zmc2V0ID0gaWR4IC0gMTsgLy8gLTEsIDAsICsxXG4gICAgY29uc3QgYmFzZVBvcyA9IG5ldyBUSFJFRS5WZWN0b3IzKG9mZnNldCAqIDMuMSwgMC4wLCBNYXRoLmFicyhvZmZzZXQpICogMC40NSk7XG4gICAgY29uc3QgYmFzZVJvdFkgPSAtb2Zmc2V0ICogMC4yMjtcblxuICAgIGNvbnN0IGcgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgICBnLnBvc2l0aW9uLmNvcHkoYmFzZVBvcyk7XG4gICAgZy5yb3RhdGlvbi55ID0gYmFzZVJvdFk7XG5cbiAgICBjb25zdCB0ZXggPSBjcmVhdGVQcm9qZWN0Q2FyZFRleHR1cmUocHJvaik7XG4gICAgdGV4dHVyZXMucHVzaCh0ZXgpO1xuXG4gICAgY29uc3QgZnJhbWVNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6ICcjMDYxMjI0JyxcbiAgICAgIGVtaXNzaXZlOiBuZXcgVEhSRUUuQ29sb3IocHJvai5hY2NlbnRDb2xvciksXG4gICAgICBlbWlzc2l2ZUludGVuc2l0eTogMC41NSxcbiAgICAgIG1ldGFsbmVzczogMC44NSxcbiAgICAgIHJvdWdobmVzczogMC4yLFxuICAgIH0pO1xuICAgIGNvbnN0IGZhY2VNYXQgPSBuZXcgVEhSRUUuTWVzaEJhc2ljTWF0ZXJpYWwoe1xuICAgICAgbWFwOiB0ZXgsXG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIG9wYWNpdHk6IDAuOTgsXG4gICAgfSk7XG4gICAgZGlzcG9zYWJsZU1hdHMucHVzaChmcmFtZU1hdCwgZmFjZU1hdCk7XG5cbiAgICBjb25zdCBmcmFtZU1lc2ggPSBuZXcgVEhSRUUuTWVzaChjYXJkRnJhbWVHZW8sIGZyYW1lTWF0KTtcbiAgICBmcmFtZU1lc2gudXNlckRhdGEgPSB7IGtpbmQ6ICdwcm9qZWN0JywgaWQ6IHByb2ouaWQgfTtcbiAgICBnLmFkZChmcmFtZU1lc2gpO1xuXG4gICAgY29uc3QgZnJvbnRGYWNlID0gbmV3IFRIUkVFLk1lc2goY2FyZEZhY2VHZW8sIGZhY2VNYXQpO1xuICAgIGZyb250RmFjZS5wb3NpdGlvbi56ID0gMC4wNTU7XG4gICAgZnJvbnRGYWNlLnVzZXJEYXRhID0geyBraW5kOiAncHJvamVjdCcsIGlkOiBwcm9qLmlkIH07XG4gICAgZy5hZGQoZnJvbnRGYWNlKTtcblxuICAgIHByb2plY3RzWm9uZUdyb3VwLmFkZChnKTtcbiAgICBpbnRlcmFjdGl2ZU1lc2hlcy5wdXNoKGZyYW1lTWVzaCwgZnJvbnRGYWNlKTtcblxuICAgIHByb2plY3RDYXJkcy5wdXNoKHtcbiAgICAgIGRhdGE6IHByb2osXG4gICAgICBncm91cDogZyxcbiAgICAgIGhpdE1lc2g6IGZyYW1lTWVzaCxcbiAgICAgIGZyYW1lTWF0LFxuICAgICAgYmFzZVBvcyxcbiAgICAgIGJhc2VSb3RZLFxuICAgICAgaG92ZXJBbW91bnQ6IDAsXG4gICAgfSk7XG4gIH0pO1xuXG4gIC8vIFN1YnRsZSBob2xvZ3JhcGhpYyBwbGF0Zm9ybSByaW5nIHVuZGVyIFByb2plY3RzXG4gIGNvbnN0IHByb2pCYXNlR2VvID0gbmV3IFRIUkVFLlJpbmdHZW9tZXRyeSg0LjIsIDQuNDUsIDQ4KTtcbiAgcHJvakJhc2VHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICBjb25zdCBwcm9qQmFzZU1hdCA9IG5ldyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbCh7XG4gICAgY29sb3I6ICcjMDBmMGZmJyxcbiAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICBvcGFjaXR5OiAwLjI4LFxuICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gIH0pO1xuICBjb25zdCBwcm9qQmFzZSA9IG5ldyBUSFJFRS5NZXNoKHByb2pCYXNlR2VvLCBwcm9qQmFzZU1hdCk7XG4gIHByb2pCYXNlLnBvc2l0aW9uLnNldCgwLCAtMi4xNSwgMC4yKTtcbiAgcHJvamVjdHNab25lR3JvdXAuYWRkKHByb2pCYXNlKTtcbiAgZGlzcG9zYWJsZUdlb3MucHVzaChwcm9qQmFzZUdlbyk7XG4gIGRpc3Bvc2FibGVNYXRzLnB1c2gocHJvakJhc2VNYXQpO1xuXG4gIC8vIDkuIENPTlRBQ1QgM0QgWk9ORSAoSG9sb2dyYXBoaWMgVGVybWluYWwgUG9ydGFsIEFyY2ggYXQgWzAsIDIuMSwgLTEzLjVdKVxuICBjb25zdCBjb250YWN0Wm9uZUdyb3VwID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIGNvbnRhY3Rab25lR3JvdXAucG9zaXRpb24uc2V0KDAuMCwgMi4xLCAtMTMuNSk7XG4gIHNjZW5lLmFkZChjb250YWN0Wm9uZUdyb3VwKTtcblxuICBjb25zdCBwb3J0YWxPdXRlckdlbyA9IG5ldyBUSFJFRS5Ub3J1c0dlb21ldHJ5KDMuNCwgMC4wNiwgMTIsIDcyKTtcbiAgY29uc3QgcG9ydGFsT3V0ZXJNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgIGNvbG9yOiAnIzA3MTQyOCcsXG4gICAgZW1pc3NpdmU6ICcjMDBmMGZmJyxcbiAgICBlbWlzc2l2ZUludGVuc2l0eTogMS4yNSxcbiAgICBtZXRhbG5lc3M6IDAuOSxcbiAgICByb3VnaG5lc3M6IDAuMixcbiAgfSk7XG4gIGNvbnN0IHBvcnRhbE91dGVyID0gbmV3IFRIUkVFLk1lc2gocG9ydGFsT3V0ZXJHZW8sIHBvcnRhbE91dGVyTWF0KTtcbiAgY29udGFjdFpvbmVHcm91cC5hZGQocG9ydGFsT3V0ZXIpO1xuXG4gIGNvbnN0IHBvcnRhbElubmVyR2VvID0gbmV3IFRIUkVFLlRvcnVzR2VvbWV0cnkoMi44NSwgMC4wMzUsIDEwLCA2NCk7XG4gIGNvbnN0IHBvcnRhbElubmVyTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICBjb2xvcjogJyMwNzE0MjgnLFxuICAgIGVtaXNzaXZlOiAnIzAwNjZmZicsXG4gICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuNCxcbiAgICBtZXRhbG5lc3M6IDAuOSxcbiAgICByb3VnaG5lc3M6IDAuMixcbiAgfSk7XG4gIGNvbnN0IHBvcnRhbElubmVyID0gbmV3IFRIUkVFLk1lc2gocG9ydGFsSW5uZXJHZW8sIHBvcnRhbElubmVyTWF0KTtcbiAgcG9ydGFsSW5uZXIucG9zaXRpb24ueiA9IC0wLjM1O1xuICBjb250YWN0Wm9uZUdyb3VwLmFkZChwb3J0YWxJbm5lcik7XG5cbiAgY29uc3QgcG9ydGFsUHVsc2VHZW8gPSBuZXcgVEhSRUUuVG9ydXNHZW9tZXRyeSgyLjM1LCAwLjAyNSwgMTAsIDQ4KTtcbiAgY29uc3QgcG9ydGFsUHVsc2VNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgIGNvbG9yOiAnIzAwZmY5ZCcsXG4gICAgZW1pc3NpdmU6ICcjMDBmZjlkJyxcbiAgICBlbWlzc2l2ZUludGVuc2l0eTogMC45LFxuICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgIG9wYWNpdHk6IDAuNzUsXG4gIH0pO1xuICBjb25zdCBwb3J0YWxQdWxzZSA9IG5ldyBUSFJFRS5NZXNoKHBvcnRhbFB1bHNlR2VvLCBwb3J0YWxQdWxzZU1hdCk7XG4gIHBvcnRhbFB1bHNlLnBvc2l0aW9uLnogPSAtMC42NTtcbiAgY29udGFjdFpvbmVHcm91cC5hZGQocG9ydGFsUHVsc2UpO1xuXG4gIGRpc3Bvc2FibGVHZW9zLnB1c2gocG9ydGFsT3V0ZXJHZW8sIHBvcnRhbElubmVyR2VvLCBwb3J0YWxQdWxzZUdlbyk7XG4gIGRpc3Bvc2FibGVNYXRzLnB1c2gocG9ydGFsT3V0ZXJNYXQsIHBvcnRhbElubmVyTWF0LCBwb3J0YWxQdWxzZU1hdCk7XG5cbiAgbGV0IGNvbnRhY3RQdWxzZUJvb3N0ID0gMDtcblxuICByZXR1cm4ge1xuICAgIHNjZW5lLFxuICAgIHRlY2hOb2RlcyxcbiAgICBwcm9qZWN0Q2FyZHMsXG4gICAgaW50ZXJhY3RpdmVNZXNoZXMsXG4gICAgdGV4dHVyZXMsXG4gICAgc2V0Q29udGFjdFB1bHNlQm9vc3QoYm9vc3Q6IG51bWJlcikge1xuICAgICAgY29udGFjdFB1bHNlQm9vc3QgPSBib29zdDtcbiAgICB9LFxuICAgIHVwZGF0ZShkdCwgZWxhcHNlZCwgcG9pbnRlck5kYywgYWN0aXZlQ2F0ZWdvcnksIGhvdmVyZWRJZCkge1xuICAgICAgZmxvb3JNYXQudW5pZm9ybXMudVRpbWUudmFsdWUgPSBlbGFwc2VkO1xuICAgICAgcE1hdC51bmlmb3Jtcy51VGltZS52YWx1ZSA9IGVsYXBzZWQ7XG5cbiAgICAgIC8vIENlbnRyYWwgTmV1cmFsIENvcmUgZ2VudGxlIHJvdGF0aW9uICsgbW91c2UgcGFyYWxsYXggcmVzcG9uc2VcbiAgICAgIGNvcmVQaXZvdC5yb3RhdGlvbi55ICs9IGR0ICogMC4xNjtcbiAgICAgIGNvbnN0IHRhcmdldFRpbHRYID0gcG9pbnRlck5kYy55ICogMC4xNjtcbiAgICAgIGNvbnN0IHRhcmdldFRpbHRaID0gLXBvaW50ZXJOZGMueCAqIDAuMTY7XG4gICAgICBjb3JlUGl2b3Qucm90YXRpb24ueCArPSAodGFyZ2V0VGlsdFggLSBjb3JlUGl2b3Qucm90YXRpb24ueCkgKiBNYXRoLm1pbigxLCBkdCAqIDQuNSk7XG4gICAgICBjb3JlUGl2b3Qucm90YXRpb24ueiArPSAodGFyZ2V0VGlsdFogLSBjb3JlUGl2b3Qucm90YXRpb24ueikgKiBNYXRoLm1pbigxLCBkdCAqIDQuNSk7XG5cbiAgICAgIGlmIChneXJvT3V0ZXIpIHtcbiAgICAgICAgZ3lyb091dGVyLnJvdGF0aW9uLnogKz0gZHQgKiAwLjM0O1xuICAgICAgICBneXJvT3V0ZXIucm90YXRpb24ueCArPSBkdCAqIDAuMTg7XG4gICAgICB9XG4gICAgICBpZiAoZ3lyb01pZCkge1xuICAgICAgICBneXJvTWlkLnJvdGF0aW9uLnkgLT0gZHQgKiAwLjQ4O1xuICAgICAgICBneXJvTWlkLnJvdGF0aW9uLnogKz0gZHQgKiAwLjE0O1xuICAgICAgfVxuICAgICAgaWYgKGd5cm9Jbm5lcikge1xuICAgICAgICBneXJvSW5uZXIucm90YXRpb24ueCArPSBkdCAqIDAuNjU7XG4gICAgICAgIGd5cm9Jbm5lci5yb3RhdGlvbi55ICs9IGR0ICogMC4zMjtcbiAgICAgIH1cbiAgICAgIGlmIChjb3JlU2hlbGwpIHtcbiAgICAgICAgY29yZVNoZWxsLnJvdGF0aW9uLnkgLT0gZHQgKiAwLjI1O1xuICAgICAgfVxuICAgICAgc3luYXBzZUdyb3VwLnJvdGF0aW9uLnkgLT0gZHQgKiAwLjExO1xuICAgICAgc3luYXBzZUdyb3VwLnJvdGF0aW9uLnggPSBNYXRoLnNpbihlbGFwc2VkICogMC40KSAqIDAuMTI7XG5cbiAgICAgIC8vIFRlY2ggU3RhY2sgb3JiaXRpbmcgbm9kZXMgKyBob3ZlciBoaWdobGlnaHQgLyBmbG9hdC1mb3J3YXJkXG4gICAgICB0ZWNoQ29yZU1lc2gucm90YXRpb24ueSArPSBkdCAqIDAuNjtcbiAgICAgIHRlY2hDb3JlTWVzaC5yb3RhdGlvbi54ICs9IGR0ICogMC4zNTtcblxuICAgICAgZm9yIChjb25zdCBub2RlIG9mIHRlY2hOb2Rlcykge1xuICAgICAgICBjb25zdCBpc0hvdmVyZWQgPSBob3ZlcmVkSWQgPT09IGB0ZWNoOiR7bm9kZS5kYXRhLmlkfWA7XG4gICAgICAgIGNvbnN0IG1hdGNoZXNDYXQgPSBhY3RpdmVDYXRlZ29yeSA9PT0gJ2FsbCcgfHwgbm9kZS5kYXRhLmNhdGVnb3J5ID09PSBhY3RpdmVDYXRlZ29yeTtcblxuICAgICAgICAvLyBQYXVzZSB0aGlzIG5vZGUncyBvcmJpdCBzbGlnaHRseSB3aGVuIGhvdmVyZWQgc28gaXQgaXMgZWFzeSB0byByZWFkXG4gICAgICAgIGlmICghaXNIb3ZlcmVkKSB7XG4gICAgICAgICAgbm9kZS5vcmJpdEFuZ2xlICs9IGR0ICogbm9kZS5vcmJpdFNwZWVkICogKG1hdGNoZXNDYXQgPyAxLjAgOiAwLjQ1KTtcbiAgICAgICAgfVxuXG4gICAgICAgIGNvbnN0IHRhcmdldEhvdmVyID0gaXNIb3ZlcmVkID8gMSA6IDA7XG4gICAgICAgIG5vZGUuaG92ZXJBbW91bnQgKz0gKHRhcmdldEhvdmVyIC0gbm9kZS5ob3ZlckFtb3VudCkgKiBNYXRoLm1pbigxLCBkdCAqIDEwKTtcblxuICAgICAgICBjb25zdCBseCA9IE1hdGguc2luKG5vZGUub3JiaXRBbmdsZSkgKiBub2RlLm9yYml0UmFkaXVzO1xuICAgICAgICBjb25zdCBseiA9IE1hdGguY29zKG5vZGUub3JiaXRBbmdsZSkgKiBub2RlLm9yYml0UmFkaXVzICogMC41NjtcbiAgICAgICAgY29uc3QgYm9iID0gTWF0aC5zaW4oZWxhcHNlZCAqIDEuNCArIG5vZGUub3JiaXRBbmdsZSAqIDIuMCkgKiAwLjA4O1xuXG4gICAgICAgIC8vIEZsb2F0IGZvcndhcmQgKCtaIHRvd2FyZCBUZWNoIFN0YWNrIGNhbWVyYSkgJiBzY2FsZSB1cCBvbiBob3ZlclxuICAgICAgICBub2RlLmdyb3VwLnBvc2l0aW9uLnNldChcbiAgICAgICAgICBseCxcbiAgICAgICAgICBub2RlLm9yYml0SGVpZ2h0ICsgYm9iICsgbm9kZS5ob3ZlckFtb3VudCAqIDAuMTIsXG4gICAgICAgICAgbHogKyBub2RlLmhvdmVyQW1vdW50ICogMC44NVxuICAgICAgICApO1xuICAgICAgICBjb25zdCBzID0gKG1hdGNoZXNDYXQgPyAxLjAgOiAwLjg2KSArIG5vZGUuaG92ZXJBbW91bnQgKiAwLjE4O1xuICAgICAgICBub2RlLmdyb3VwLnNjYWxlLnNldFNjYWxhcihzKTtcblxuICAgICAgICAvLyBHZW50bHkgZmFjZSB0aGUgdmlld2VyXG4gICAgICAgIG5vZGUuZ3JvdXAucm90YXRpb24ueSA9IE1hdGguc2luKG5vZGUub3JiaXRBbmdsZSkgKiAwLjI1ICogKDEgLSBub2RlLmhvdmVyQW1vdW50KTtcblxuICAgICAgICBjb25zdCBiYXNlRW1pc3NpdmUgPSBtYXRjaGVzQ2F0ID8gMC40OCA6IDAuMTQ7XG4gICAgICAgIG5vZGUuZnJhbWVNYXQuZW1pc3NpdmVJbnRlbnNpdHkgPSBiYXNlRW1pc3NpdmUgKyBub2RlLmhvdmVyQW1vdW50ICogMS4zNTtcbiAgICAgICAgbm9kZS5mYWNlTWF0Lm9wYWNpdHkgPSBtYXRjaGVzQ2F0ID8gMC45OCA6IDAuMzQ7XG4gICAgICAgIG5vZGUuZnJhbWVNYXQub3BhY2l0eSA9IG1hdGNoZXNDYXQgPyAwLjk2IDogMC4zMjtcbiAgICAgIH1cblxuICAgICAgLy8gUHJvamVjdHMgaG9sb2dyYXBoaWMgY2FyZHMgZ2VudGxlIGZsb2F0ICsgdHJhZGluZy1jYXJkIGhvdmVyIHB1bGxcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgcHJvamVjdENhcmRzLmxlbmd0aDsgaSsrKSB7XG4gICAgICAgIGNvbnN0IGNhcmQgPSBwcm9qZWN0Q2FyZHNbaV07XG4gICAgICAgIGNvbnN0IGlzSG92ZXJlZCA9IGhvdmVyZWRJZCA9PT0gYHByb2plY3Q6JHtjYXJkLmRhdGEuaWR9YDtcbiAgICAgICAgY29uc3QgdGFyZ2V0SG92ZXIgPSBpc0hvdmVyZWQgPyAxIDogMDtcbiAgICAgICAgY2FyZC5ob3ZlckFtb3VudCArPSAodGFyZ2V0SG92ZXIgLSBjYXJkLmhvdmVyQW1vdW50KSAqIE1hdGgubWluKDEsIGR0ICogOSk7XG5cbiAgICAgICAgY29uc3QgYm9iID0gTWF0aC5zaW4oZWxhcHNlZCAqIDEuMzUgKyBpICogMS42KSAqIDAuMDk7XG4gICAgICAgIGNhcmQuZ3JvdXAucG9zaXRpb24uc2V0KFxuICAgICAgICAgIGNhcmQuYmFzZVBvcy54LFxuICAgICAgICAgIGNhcmQuYmFzZVBvcy55ICsgYm9iICsgY2FyZC5ob3ZlckFtb3VudCAqIDAuMTgsXG4gICAgICAgICAgY2FyZC5iYXNlUG9zLnogKyBjYXJkLmhvdmVyQW1vdW50ICogMC43MlxuICAgICAgICApO1xuICAgICAgICBjYXJkLmdyb3VwLnJvdGF0aW9uLnkgPVxuICAgICAgICAgIGNhcmQuYmFzZVJvdFkgKiAoMSAtIGNhcmQuaG92ZXJBbW91bnQgKiAwLjY1KSArIHBvaW50ZXJOZGMueCAqIDAuMSAqIGNhcmQuaG92ZXJBbW91bnQ7XG4gICAgICAgIGNhcmQuZ3JvdXAucm90YXRpb24ueCA9IC1wb2ludGVyTmRjLnkgKiAwLjA4ICogY2FyZC5ob3ZlckFtb3VudDtcbiAgICAgICAgY2FyZC5ncm91cC5zY2FsZS5zZXRTY2FsYXIoMSArIGNhcmQuaG92ZXJBbW91bnQgKiAwLjA3KTtcbiAgICAgICAgY2FyZC5mcmFtZU1hdC5lbWlzc2l2ZUludGVuc2l0eSA9IDAuNTUgKyBjYXJkLmhvdmVyQW1vdW50ICogMS4xNTtcbiAgICAgIH1cblxuICAgICAgLy8gQ29udGFjdCBwb3J0YWwgcmluZ3Mgcm90YXRpb24gJiBzdWNjZXNzIHB1bHNlXG4gICAgICBjb250YWN0UHVsc2VCb29zdCA9IE1hdGgubWF4KDAsIGNvbnRhY3RQdWxzZUJvb3N0IC0gZHQgKiAwLjg1KTtcbiAgICAgIHBvcnRhbE91dGVyLnJvdGF0aW9uLnogKz0gZHQgKiAoMC4yMiArIGNvbnRhY3RQdWxzZUJvb3N0ICogMS4yKTtcbiAgICAgIHBvcnRhbElubmVyLnJvdGF0aW9uLnogLT0gZHQgKiAoMC4zNSArIGNvbnRhY3RQdWxzZUJvb3N0ICogMS42KTtcbiAgICAgIHBvcnRhbFB1bHNlLnJvdGF0aW9uLnogKz0gZHQgKiAoMC41NSArIGNvbnRhY3RQdWxzZUJvb3N0ICogMi4wKTtcbiAgICAgIHBvcnRhbFB1bHNlTWF0LmVtaXNzaXZlSW50ZW5zaXR5ID0gMC45NSArIE1hdGguc2luKGVsYXBzZWQgKiAyLjUpICogMC4zNSArIGNvbnRhY3RQdWxzZUJvb3N0ICogMS44O1xuICAgIH0sXG4gICAgZGlzcG9zZSgpIHtcbiAgICAgIGZvciAoY29uc3QgdCBvZiB0ZXh0dXJlcykgdC5kaXNwb3NlKCk7XG4gICAgICBmb3IgKGNvbnN0IGcgb2YgZGlzcG9zYWJsZUdlb3MpIGcuZGlzcG9zZSgpO1xuICAgICAgZm9yIChjb25zdCBtIG9mIGRpc3Bvc2FibGVNYXRzKSBtLmRpc3Bvc2UoKTtcbiAgICB9LFxuICB9O1xufVxuIiwgImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB0eXBlIHsgRWZmZWN0Q29tcG9zZXIgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvRWZmZWN0Q29tcG9zZXIuanMnO1xuXG5leHBvcnQgaW50ZXJmYWNlIFdhcm11cE9wdGlvbnMge1xuICByZW5kZXJlcjogVEhSRUUuV2ViR0xSZW5kZXJlcjtcbiAgc2NlbmU6IFRIUkVFLlNjZW5lO1xuICBjYW1lcmE6IFRIUkVFLkNhbWVyYTtcbiAgY29tcG9zZXI/OiBFZmZlY3RDb21wb3NlcjtcbiAgdGV4dHVyZXM/OiBUSFJFRS5UZXh0dXJlW107XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB3YXJtdXBTaGFkZXJzKHtcbiAgcmVuZGVyZXIsXG4gIHNjZW5lLFxuICBjYW1lcmEsXG4gIGNvbXBvc2VyLFxuICB0ZXh0dXJlcyA9IFtdLFxufTogV2FybXVwT3B0aW9ucyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBzYXZlZFN0YXRlOiBBcnJheTx7XG4gICAgb2JqOiBUSFJFRS5PYmplY3QzRDtcbiAgICB2aXNpYmxlOiBib29sZWFuO1xuICAgIGZydXN0dW1DdWxsZWQ6IGJvb2xlYW47XG4gIH0+ID0gW107XG5cbiAgY29uc3QgbGl2ZVZpc2libGVMaWdodHMgPSBuZXcgU2V0PFRIUkVFLkxpZ2h0PigpO1xuICBzY2VuZS50cmF2ZXJzZVZpc2libGUoKG9iaikgPT4ge1xuICAgIGlmIChvYmogaW5zdGFuY2VvZiBUSFJFRS5MaWdodCkgbGl2ZVZpc2libGVMaWdodHMuYWRkKG9iaik7XG4gIH0pO1xuXG4gIGNvbnN0IHByZXZUYXJnZXQgPSByZW5kZXJlci5nZXRSZW5kZXJUYXJnZXQoKTtcbiAgY29uc3QgdXNlc09mZnNjcmVlblBhc3MgPVxuICAgIGNvbXBvc2VyICE9PSB1bmRlZmluZWQgJiZcbiAgICBjb21wb3Nlci5wYXNzZXMuZmlsdGVyKChwYXNzKSA9PiBwYXNzLmVuYWJsZWQpLmxlbmd0aCA+IDE7XG5cbiAgdHJ5IHtcbiAgICBzY2VuZS50cmF2ZXJzZSgob2JqKSA9PiB7XG4gICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTGlnaHQpIHtcbiAgICAgICAgaWYgKG9iai52aXNpYmxlICYmICFsaXZlVmlzaWJsZUxpZ2h0cy5oYXMob2JqKSkge1xuICAgICAgICAgIHNhdmVkU3RhdGUucHVzaCh7XG4gICAgICAgICAgICBvYmosXG4gICAgICAgICAgICB2aXNpYmxlOiBvYmoudmlzaWJsZSxcbiAgICAgICAgICAgIGZydXN0dW1DdWxsZWQ6IG9iai5mcnVzdHVtQ3VsbGVkLFxuICAgICAgICAgIH0pO1xuICAgICAgICAgIG9iai52aXNpYmxlID0gZmFsc2U7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKG9iaiBpbnN0YW5jZW9mIFRIUkVFLkNhbWVyYSkgcmV0dXJuO1xuICAgICAgaWYgKCFvYmoudmlzaWJsZSB8fCBvYmouZnJ1c3R1bUN1bGxlZCkge1xuICAgICAgICBzYXZlZFN0YXRlLnB1c2goe1xuICAgICAgICAgIG9iaixcbiAgICAgICAgICB2aXNpYmxlOiBvYmoudmlzaWJsZSxcbiAgICAgICAgICBmcnVzdHVtQ3VsbGVkOiBvYmouZnJ1c3R1bUN1bGxlZCxcbiAgICAgICAgfSk7XG4gICAgICAgIG9iai52aXNpYmxlID0gdHJ1ZTtcbiAgICAgICAgb2JqLmZydXN0dW1DdWxsZWQgPSBmYWxzZTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIGZvciAoY29uc3QgdGV4IG9mIHRleHR1cmVzKSByZW5kZXJlci5pbml0VGV4dHVyZSh0ZXgpO1xuXG4gICAgaWYgKHVzZXNPZmZzY3JlZW5QYXNzICYmIGNvbXBvc2VyKSB7XG4gICAgICByZW5kZXJlci5zZXRSZW5kZXJUYXJnZXQoY29tcG9zZXIucmVhZEJ1ZmZlcik7XG4gICAgfVxuICAgIGF3YWl0IHJlbmRlcmVyLmNvbXBpbGVBc3luYyhzY2VuZSwgY2FtZXJhKTtcbiAgICBpZiAodXNlc09mZnNjcmVlblBhc3MpIHJlbmRlcmVyLnNldFJlbmRlclRhcmdldChwcmV2VGFyZ2V0KTtcblxuICAgIGlmIChjb21wb3NlcikgY29tcG9zZXIucmVuZGVyKCk7XG4gICAgZWxzZSByZW5kZXJlci5yZW5kZXIoc2NlbmUsIGNhbWVyYSk7XG5cbiAgICBhd2FpdCBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCgpID0+IHJlc29sdmUoKSkpO1xuICB9IGZpbmFsbHkge1xuICAgIGlmICh1c2VzT2Zmc2NyZWVuUGFzcykgcmVuZGVyZXIuc2V0UmVuZGVyVGFyZ2V0KHByZXZUYXJnZXQpO1xuICAgIGZvciAoY29uc3QgZW50cnkgb2Ygc2F2ZWRTdGF0ZSkge1xuICAgICAgZW50cnkub2JqLnZpc2libGUgPSBlbnRyeS52aXNpYmxlO1xuICAgICAgZW50cnkub2JqLmZydXN0dW1DdWxsZWQgPSBlbnRyeS5mcnVzdHVtQ3VsbGVkO1xuICAgIH1cbiAgfVxufVxuIiwgImltcG9ydCB7IFBST0ZJTEUsIFBST0pFQ1RTLCBTRUNUSU9OX09SREVSLCBURUNIX0NBVEVHT1JJRVMsIFRFQ0hfTk9ERVMgfSBmcm9tICcuLi9kYXRhJztcbmltcG9ydCB0eXBlIHsgUHJvamVjdERhdGEsIFNlY3Rpb25JZCwgVGVjaENhdGVnb3J5LCBUZWNoTm9kZURhdGEgfSBmcm9tICcuLi90eXBlcyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgT3ZlcmxheUNhbGxiYWNrcyB7XG4gIG9uU2VsZWN0U2VjdGlvbihzZWN0aW9uOiBTZWN0aW9uSWQpOiB2b2lkO1xuICBvblNlbGVjdENhdGVnb3J5KGNhdDogVGVjaENhdGVnb3J5IHwgJ2FsbCcpOiB2b2lkO1xuICBvblNlbGVjdFByb2plY3QocHJvamVjdElkOiBzdHJpbmcpOiB2b2lkO1xuICBvbkNsb3NlUHJvamVjdCgpOiB2b2lkO1xuICBvbk9wZW5SZXN1bWUoKTogdm9pZDtcbiAgb25DbG9zZVJlc3VtZSgpOiB2b2lkO1xuICBvblRvZ2dsZU11dGUoKTogdm9pZDtcbiAgb25Gb3JtU3VibWl0KG5hbWU6IHN0cmluZywgZW1haWw6IHN0cmluZywgbWVzc2FnZTogc3RyaW5nKTogdm9pZDtcbiAgb25Ib3ZlclVpKCk6IHZvaWQ7XG4gIG9uQ2xpY2tVaSgpOiB2b2lkO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIE92ZXJsYXlDb250cm9sbGVyIHtcbiAgc2V0UmVhZHkoKTogdm9pZDtcbiAgc2V0U2VjdGlvbihzZWN0aW9uOiBTZWN0aW9uSWQpOiB2b2lkO1xuICBzZXRDYXRlZ29yeShjYXQ6IFRlY2hDYXRlZ29yeSB8ICdhbGwnKTogdm9pZDtcbiAgc2hvd1Rvb2x0aXAobm9kZTogVGVjaE5vZGVEYXRhIHwgbnVsbCwgc2NyZWVuWDogbnVtYmVyLCBzY3JlZW5ZOiBudW1iZXIpOiB2b2lkO1xuICBvcGVuUHJvamVjdE1vZGFsKHByb2plY3Q6IFByb2plY3REYXRhKTogdm9pZDtcbiAgY2xvc2VQcm9qZWN0TW9kYWwoKTogdm9pZDtcbiAgb3BlblJlc3VtZU1vZGFsKCk6IHZvaWQ7XG4gIGNsb3NlUmVzdW1lTW9kYWwoKTogdm9pZDtcbiAgc2V0TXV0ZWQobXV0ZWQ6IGJvb2xlYW4pOiB2b2lkO1xuICBzaG93VG9hc3QobXNnOiBzdHJpbmcpOiB2b2lkO1xufVxuXG5mdW5jdGlvbiBjb3B5VGV4dFRvQ2xpcGJvYXJkKHZhbDogc3RyaW5nKTogdm9pZCB7XG4gIGlmIChuYXZpZ2F0b3IuY2xpcGJvYXJkPy53cml0ZVRleHQpIHtcbiAgICBuYXZpZ2F0b3IuY2xpcGJvYXJkLndyaXRlVGV4dCh2YWwpLmNhdGNoKCgpID0+IHt9KTtcbiAgICByZXR1cm47XG4gIH1cbiAgY29uc3QgdGEgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCd0ZXh0YXJlYScpO1xuICB0YS52YWx1ZSA9IHZhbDtcbiAgdGEuc2V0QXR0cmlidXRlKCdyZWFkb25seScsICcnKTtcbiAgdGEuc3R5bGUucG9zaXRpb24gPSAnZml4ZWQnO1xuICB0YS5zdHlsZS5vcGFjaXR5ID0gJzAnO1xuICBkb2N1bWVudC5ib2R5LmFwcGVuZENoaWxkKHRhKTtcbiAgdGEuc2VsZWN0KCk7XG4gIHRyeSB7XG4gICAgZG9jdW1lbnQuZXhlY0NvbW1hbmQoJ2NvcHknKTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gaWdub3JlIGZhbGxiYWNrIGZhaWx1cmVcbiAgfVxuICBkb2N1bWVudC5ib2R5LnJlbW92ZUNoaWxkKHRhKTtcbn1cblxuZnVuY3Rpb24gYnVpbGRQbGFpblRleHRSZXN1bWUoKTogc3RyaW5nIHtcbiAgY29uc3QgciA9IFBST0ZJTEUucmVzdW1lO1xuICBjb25zdCBsaW5lczogc3RyaW5nW10gPSBbXG4gICAgYCR7UFJPRklMRS5uYW1lLnRvVXBwZXJDYXNlKCl9YCxcbiAgICBgJHtyLmhlYWRsaW5lfWAsXG4gICAgYCR7UFJPRklMRS5hdmFpbGFiaWxpdHl9IHwgJHtQUk9GSUxFLmxvY2F0aW9ufWAsXG4gICAgYFdlYnNpdGU6ICR7UFJPRklMRS5jb250YWN0LndlYnNpdGVVcmx9IHwgRW1haWw6ICR7UFJPRklMRS5jb250YWN0LmVtYWlsfSB8IFdoYXRzQXBwOiAke1BST0ZJTEUuY29udGFjdC53aGF0c2FwcH1gLFxuICAgICcnLFxuICAgICdFWEVDVVRJVkUgU1VNTUFSWScsXG4gICAgJy0tLS0tLS0tLS0tLS0tLS0tJyxcbiAgICByLnN1bW1hcnksXG4gICAgJycsXG4gICAgJ0NPUkUgVEVDSE5JQ0FMIENPTVBFVEVOQ0lFUycsXG4gICAgJy0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLScsXG4gICAgLi4uci5jb3JlU2tpbGxzLm1hcCgocykgPT4gYFx1MjAyMiAke3MuZ3JvdXB9OiAke3MuaXRlbXN9YCksXG4gICAgJycsXG4gICAgJ0ZFQVRVUkVEIEVOR0lORUVSSU5HIElNUEFDVCcsXG4gICAgJy0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLScsXG4gICAgLi4uci5leHBlcmllbmNlSGlnaGxpZ2h0cy5mbGF0TWFwKChleHApID0+IFtcbiAgICAgIGAke2V4cC50aXRsZX0gXHUyMDE0ICR7ZXhwLnJvbGV9YCxcbiAgICAgIC4uLmV4cC5idWxsZXRzLm1hcCgoYikgPT4gYCAgLSAke2J9YCksXG4gICAgICAnJyxcbiAgICBdKSxcbiAgXTtcbiAgcmV0dXJuIGxpbmVzLmpvaW4oJ1xcbicpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlT3ZlcmxheShjYWxsYmFja3M6IE92ZXJsYXlDYWxsYmFja3MpOiBPdmVybGF5Q29udHJvbGxlciB7XG4gIGNvbnN0IGxvYWRpbmdFbCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdsb2FkaW5nLXNjcmVlbicpIGFzIEhUTUxFbGVtZW50O1xuICBjb25zdCBuYXZCdXR0b25zID0gQXJyYXkuZnJvbShkb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxCdXR0b25FbGVtZW50PignW2RhdGEtbmF2XScpKTtcbiAgY29uc3QgbXV0ZUJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tbXV0ZScpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuICBjb25zdCBoZXJvUGFuZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnem9uZS1hYm91dCcpIGFzIEhUTUxFbGVtZW50O1xuICBjb25zdCB0ZWNoUGFuZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnem9uZS10ZWNoJykgYXMgSFRNTEVsZW1lbnQ7XG4gIGNvbnN0IHByb2plY3RzUGFuZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnem9uZS1wcm9qZWN0cycpIGFzIEhUTUxFbGVtZW50O1xuICBjb25zdCBjb250YWN0UGFuZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnem9uZS1jb250YWN0JykgYXMgSFRNTEVsZW1lbnQ7XG4gIGNvbnN0IHRvb2x0aXBFbCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdub2RlLXRvb2x0aXAnKSBhcyBIVE1MRWxlbWVudDtcbiAgY29uc3QgbW9kYWxCYWNrZHJvcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdwcm9qZWN0LW1vZGFsLWJhY2tkcm9wJykgYXMgSFRNTEVsZW1lbnQ7XG4gIGNvbnN0IG1vZGFsQ29udGVudCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdwcm9qZWN0LW1vZGFsLWJvZHknKSBhcyBIVE1MRWxlbWVudDtcbiAgY29uc3QgcmVzdW1lQmFja2Ryb3AgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncmVzdW1lLW1vZGFsLWJhY2tkcm9wJykgYXMgSFRNTEVsZW1lbnQ7XG4gIGNvbnN0IHJlc3VtZUNvbnRlbnQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncmVzdW1lLW1vZGFsLWJvZHknKSBhcyBIVE1MRWxlbWVudDtcbiAgY29uc3QgdG9hc3RFbCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd0b2FzdC1iYW5uZXInKSBhcyBIVE1MRWxlbWVudDtcbiAgY29uc3Qgc2Nyb2xsSGludEVsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Njcm9sbC1oaW50JykgYXMgSFRNTEVsZW1lbnQ7XG4gIGNvbnN0IHByb2plY3RzSGludEVsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Byb2plY3RzLWhpbnQtdGV4dCcpO1xuXG4gIGxldCB0b2FzdFRpbWVyOiBudW1iZXIgfCBudWxsID0gbnVsbDtcbiAgbGV0IGNvcHlCdG5UaW1lcjogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG5cbiAgZnVuY3Rpb24gc2hvd1RvYXN0KG1zZzogc3RyaW5nKTogdm9pZCB7XG4gICAgdG9hc3RFbC50ZXh0Q29udGVudCA9IG1zZztcbiAgICB0b2FzdEVsLmNsYXNzTGlzdC5hZGQoJ3Zpc2libGUnKTtcbiAgICBpZiAodG9hc3RUaW1lciAhPT0gbnVsbCkgd2luZG93LmNsZWFyVGltZW91dCh0b2FzdFRpbWVyKTtcbiAgICB0b2FzdFRpbWVyID0gd2luZG93LnNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgdG9hc3RFbC5jbGFzc0xpc3QucmVtb3ZlKCd2aXNpYmxlJyk7XG4gICAgfSwgMjYwMCk7XG4gIH1cblxuICAvLyBCaW5kIFRvcCBOYXZpZ2F0aW9uXG4gIG5hdkJ1dHRvbnMuZm9yRWFjaCgoYnRuKSA9PiB7XG4gICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ21vdXNlZW50ZXInLCAoKSA9PiBjYWxsYmFja3Mub25Ib3ZlclVpKCkpO1xuICAgIGJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIGNvbnN0IHNlYyA9IGJ0bi5kYXRhc2V0Lm5hdiBhcyBTZWN0aW9uSWQ7XG4gICAgICBjYWxsYmFja3Mub25TZWxlY3RTZWN0aW9uKHNlYyk7XG4gICAgfSk7XG4gIH0pO1xuXG4gIG11dGVCdG4uYWRkRXZlbnRMaXN0ZW5lcignbW91c2VlbnRlcicsICgpID0+IGNhbGxiYWNrcy5vbkhvdmVyVWkoKSk7XG4gIG11dGVCdG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiBjYWxsYmFja3Mub25Ub2dnbGVNdXRlKCkpO1xuXG4gIC8vIEhlcm8gQ1RBcyAoUmVjcnVpdGVyLWZpcnN0ICsgM0QgZXhwbG9yYXRpb24pXG4gIGNvbnN0IGN0YVJlc3VtZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdjdGEtcmVzdW1lJyk7XG4gIGNvbnN0IGN0YUNvcHlFbWFpbCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdjdGEtY29weS1lbWFpbCcpO1xuICBjb25zdCBjdGFUZWNoID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2N0YS10ZWNoJyk7XG4gIGNvbnN0IGN0YVByb2plY3RzID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2N0YS1wcm9qZWN0cycpO1xuXG4gIGN0YVJlc3VtZT8uYWRkRXZlbnRMaXN0ZW5lcignbW91c2VlbnRlcicsICgpID0+IGNhbGxiYWNrcy5vbkhvdmVyVWkoKSk7XG4gIGN0YVJlc3VtZT8uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiBjYWxsYmFja3Mub25PcGVuUmVzdW1lKCkpO1xuXG4gIGN0YUNvcHlFbWFpbD8uYWRkRXZlbnRMaXN0ZW5lcignbW91c2VlbnRlcicsICgpID0+IGNhbGxiYWNrcy5vbkhvdmVyVWkoKSk7XG4gIGN0YUNvcHlFbWFpbD8uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgY2FsbGJhY2tzLm9uQ2xpY2tVaSgpO1xuICAgIGNvcHlUZXh0VG9DbGlwYm9hcmQoUFJPRklMRS5jb250YWN0LmVtYWlsKTtcbiAgICBzaG93VG9hc3QoYEVtYWlsIGNvcGllZDogJHtQUk9GSUxFLmNvbnRhY3QuZW1haWx9YCk7XG4gICAgaWYgKGN0YUNvcHlFbWFpbCkge1xuICAgICAgY3RhQ29weUVtYWlsLnRleHRDb250ZW50ID0gJ0VtYWlsIENvcGllZCBcdTI3MTMnO1xuICAgICAgY3RhQ29weUVtYWlsLmNsYXNzTGlzdC5hZGQoJ2NvcGllZCcpO1xuICAgICAgaWYgKGNvcHlCdG5UaW1lciAhPT0gbnVsbCkgd2luZG93LmNsZWFyVGltZW91dChjb3B5QnRuVGltZXIpO1xuICAgICAgY29weUJ0blRpbWVyID0gd2luZG93LnNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgICBjdGFDb3B5RW1haWwudGV4dENvbnRlbnQgPSAnQ29weSBFbWFpbCc7XG4gICAgICAgIGN0YUNvcHlFbWFpbC5jbGFzc0xpc3QucmVtb3ZlKCdjb3BpZWQnKTtcbiAgICAgIH0sIDIyMDApO1xuICAgIH1cbiAgfSk7XG5cbiAgY3RhVGVjaD8uYWRkRXZlbnRMaXN0ZW5lcignbW91c2VlbnRlcicsICgpID0+IGNhbGxiYWNrcy5vbkhvdmVyVWkoKSk7XG4gIGN0YVRlY2g/LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gY2FsbGJhY2tzLm9uU2VsZWN0U2VjdGlvbigndGVjaCcpKTtcbiAgY3RhUHJvamVjdHM/LmFkZEV2ZW50TGlzdGVuZXIoJ21vdXNlZW50ZXInLCAoKSA9PiBjYWxsYmFja3Mub25Ib3ZlclVpKCkpO1xuICBjdGFQcm9qZWN0cz8uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiBjYWxsYmFja3Mub25TZWxlY3RTZWN0aW9uKCdwcm9qZWN0cycpKTtcblxuICAvLyBDb250YWN0IHBhbmVsIFJlc3VtZSBDVEFcbiAgY29uc3QgY29udGFjdFJlc3VtZUJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tY29udGFjdC1yZXN1bWUnKTtcbiAgY29udGFjdFJlc3VtZUJ0bj8uYWRkRXZlbnRMaXN0ZW5lcignbW91c2VlbnRlcicsICgpID0+IGNhbGxiYWNrcy5vbkhvdmVyVWkoKSk7XG4gIGNvbnRhY3RSZXN1bWVCdG4/LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gY2FsbGJhY2tzLm9uT3BlblJlc3VtZSgpKTtcblxuICAvLyBCdWlsZCBUZWNoIFN0YWNrIENhdGVnb3J5IEZpbHRlciBQaWxsc1xuICBjb25zdCBjYXRCYXIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgndGVjaC1jYXRlZ29yeS1iYXInKSBhcyBIVE1MRWxlbWVudDtcbiAgY29uc3QgY2F0QnV0dG9uczogSFRNTEJ1dHRvbkVsZW1lbnRbXSA9IFtdO1xuICBmb3IgKGNvbnN0IGNhdCBvZiBURUNIX0NBVEVHT1JJRVMpIHtcbiAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBidG4udHlwZSA9ICdidXR0b24nO1xuICAgIGJ0bi5jbGFzc05hbWUgPSAnY2F0LXBpbGwnICsgKGNhdC5pZCA9PT0gJ2FsbCcgPyAnIGFjdGl2ZScgOiAnJyk7XG4gICAgYnRuLmRhdGFzZXQuY2F0ID0gY2F0LmlkO1xuICAgIGJ0bi5pbm5lckhUTUwgPSBgPHNwYW4gY2xhc3M9XCJjYXQtZG90XCIgc3R5bGU9XCJiYWNrZ3JvdW5kOiR7Y2F0LmNvbG9yfTtib3gtc2hhZG93OjAgMCA4cHggJHtjYXQuY29sb3J9XCI+PC9zcGFuPiR7Y2F0LmxhYmVsfWA7XG4gICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ21vdXNlZW50ZXInLCAoKSA9PiBjYWxsYmFja3Mub25Ib3ZlclVpKCkpO1xuICAgIGJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IGNhbGxiYWNrcy5vblNlbGVjdENhdGVnb3J5KGNhdC5pZCkpO1xuICAgIGNhdEJhci5hcHBlbmRDaGlsZChidG4pO1xuICAgIGNhdEJ1dHRvbnMucHVzaChidG4pO1xuICB9XG5cbiAgLy8gQnVpbGQgUHJvamVjdHMgUXVpY2stU2VsZWN0IFBpbGxzIChncmVhdCBmb3IgQW5kcm9pZCB0b3VjaCAmIHF1aWNrIHJlY3J1aXRlciBhY2Nlc3MpXG4gIGNvbnN0IHByb2pCYXIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncHJvamVjdHMtcXVpY2stYmFyJykgYXMgSFRNTEVsZW1lbnQ7XG4gIGZvciAoY29uc3QgcHJvaiBvZiBQUk9KRUNUUykge1xuICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgIGJ0bi50eXBlID0gJ2J1dHRvbic7XG4gICAgYnRuLmNsYXNzTmFtZSA9ICdwcm9qLXBpbGwnO1xuICAgIGJ0bi5pbm5lckhUTUwgPSBgPHNwYW4gY2xhc3M9XCJjYXQtZG90XCIgc3R5bGU9XCJiYWNrZ3JvdW5kOiR7cHJvai5hY2NlbnRDb2xvcn1cIj48L3NwYW4+JHtwcm9qLnNob3J0VGl0bGV9YDtcbiAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignbW91c2VlbnRlcicsICgpID0+IGNhbGxiYWNrcy5vbkhvdmVyVWkoKSk7XG4gICAgYnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gY2FsbGJhY2tzLm9uU2VsZWN0UHJvamVjdChwcm9qLmlkKSk7XG4gICAgcHJvakJhci5hcHBlbmRDaGlsZChidG4pO1xuICB9XG5cbiAgLy8gUHJvamVjdCBNb2RhbCBDbG9zZSBoYW5kbGVyc1xuICBjb25zdCBtb2RhbENsb3NlQnRuID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Byb2plY3QtbW9kYWwtY2xvc2UnKSBhcyBIVE1MQnV0dG9uRWxlbWVudDtcbiAgbW9kYWxDbG9zZUJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IGNhbGxiYWNrcy5vbkNsb3NlUHJvamVjdCgpKTtcbiAgbW9kYWxCYWNrZHJvcC5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIChlKSA9PiB7XG4gICAgaWYgKGUudGFyZ2V0ID09PSBtb2RhbEJhY2tkcm9wKSBjYWxsYmFja3Mub25DbG9zZVByb2plY3QoKTtcbiAgfSk7XG5cbiAgLy8gUmVzdW1lIE1vZGFsIENsb3NlIGhhbmRsZXJzXG4gIGNvbnN0IHJlc3VtZUNsb3NlQnRuID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Jlc3VtZS1tb2RhbC1jbG9zZScpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuICByZXN1bWVDbG9zZUJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IGNhbGxiYWNrcy5vbkNsb3NlUmVzdW1lKCkpO1xuICByZXN1bWVCYWNrZHJvcC5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIChlKSA9PiB7XG4gICAgaWYgKGUudGFyZ2V0ID09PSByZXN1bWVCYWNrZHJvcCkgY2FsbGJhY2tzLm9uQ2xvc2VSZXN1bWUoKTtcbiAgfSk7XG5cbiAgLy8gUG9wdWxhdGUgUmVzdW1lIFN1bW1hcnkgTW9kYWwgb25jZVxuICBmdW5jdGlvbiByZW5kZXJSZXN1bWVNb2RhbENvbnRlbnQoKTogdm9pZCB7XG4gICAgY29uc3QgciA9IFBST0ZJTEUucmVzdW1lO1xuICAgIHJlc3VtZUNvbnRlbnQuaW5uZXJIVE1MID0gYFxuICAgICAgPGRpdiBjbGFzcz1cInJtLWhlYWRlclwiPlxuICAgICAgICA8ZGl2IGNsYXNzPVwiYXZhaWxhYmlsaXR5LWJhZGdlXCI+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJhdmFpbC1kb3RcIj48L3NwYW4+XG4gICAgICAgICAgPHNwYW4+JHtQUk9GSUxFLmF2YWlsYWJpbGl0eX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8aDIgY2xhc3M9XCJybS1uYW1lXCI+JHtQUk9GSUxFLm5hbWV9PC9oMj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInJtLWhlYWRsaW5lXCI+JHtyLmhlYWRsaW5lfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicm0tY29udGFjdC1yb3dcIj5cbiAgICAgICAgICA8c3Bhbj4ke1BST0ZJTEUuY29udGFjdC53ZWJzaXRlfTwvc3Bhbj5cbiAgICAgICAgICA8c3Bhbj5cdTAwQjc8L3NwYW4+XG4gICAgICAgICAgPHNwYW4+JHtQUk9GSUxFLmNvbnRhY3QuZW1haWx9PC9zcGFuPlxuICAgICAgICAgIDxzcGFuPlx1MDBCNzwvc3Bhbj5cbiAgICAgICAgICA8c3Bhbj4ke1BST0ZJTEUuY29udGFjdC53aGF0c2FwcH08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgPC9kaXY+XG5cbiAgICAgIDxkaXYgY2xhc3M9XCJybS1zZWN0aW9uXCI+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS1zZWN0aW9uLWxhYmVsXCI+RVhFQ1VUSVZFIFNVTU1BUlk8L2Rpdj5cbiAgICAgICAgPHAgY2xhc3M9XCJybS1zdW1tYXJ5XCI+JHtyLnN1bW1hcnl9PC9wPlxuICAgICAgPC9kaXY+XG5cbiAgICAgIDxkaXYgY2xhc3M9XCJybS1zZWN0aW9uXCI+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS1zZWN0aW9uLWxhYmVsXCI+Q09SRSBURUNITklDQUwgQ09NUEVURU5DSUVTPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJybS1za2lsbHMtZ3JpZFwiPlxuICAgICAgICAgICR7ci5jb3JlU2tpbGxzXG4gICAgICAgICAgICAubWFwKFxuICAgICAgICAgICAgICAoc2spID0+IGBcbiAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJybS1za2lsbC1jYXJkXCI+XG4gICAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJybS1za2lsbC1ncm91cFwiPiR7c2suZ3JvdXB9PC9kaXY+XG4gICAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJybS1za2lsbC1pdGVtc1wiPiR7c2suaXRlbXN9PC9kaXY+XG4gICAgICAgICAgICA8L2Rpdj5gXG4gICAgICAgICAgICApXG4gICAgICAgICAgICAuam9pbignJyl9XG4gICAgICAgIDwvZGl2PlxuICAgICAgPC9kaXY+XG5cbiAgICAgIDxkaXYgY2xhc3M9XCJybS1zZWN0aW9uXCI+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS1zZWN0aW9uLWxhYmVsXCI+RkVBVFVSRUQgRU5HSU5FRVJJTkcgSU1QQUNUPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJybS1leHAtbGlzdFwiPlxuICAgICAgICAgICR7ci5leHBlcmllbmNlSGlnaGxpZ2h0c1xuICAgICAgICAgICAgLm1hcChcbiAgICAgICAgICAgICAgKGV4cCkgPT4gYFxuICAgICAgICAgICAgPGRpdiBjbGFzcz1cInJtLWV4cC1pdGVtXCI+XG4gICAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJybS1leHAtdG9wXCI+XG4gICAgICAgICAgICAgICAgPHN0cm9uZz4ke2V4cC50aXRsZX08L3N0cm9uZz5cbiAgICAgICAgICAgICAgICA8c3Bhbj4ke2V4cC5yb2xlfTwvc3Bhbj5cbiAgICAgICAgICAgICAgPC9kaXY+XG4gICAgICAgICAgICAgIDx1bCBjbGFzcz1cInBtLWhpZ2hsaWdodHMgcm0tYnVsbGV0c1wiPlxuICAgICAgICAgICAgICAgICR7ZXhwLmJ1bGxldHMubWFwKChiKSA9PiBgPGxpPiR7Yn08L2xpPmApLmpvaW4oJycpfVxuICAgICAgICAgICAgICA8L3VsPlxuICAgICAgICAgICAgPC9kaXY+YFxuICAgICAgICAgICAgKVxuICAgICAgICAgICAgLmpvaW4oJycpfVxuICAgICAgICA8L2Rpdj5cbiAgICAgIDwvZGl2PlxuXG4gICAgICA8ZGl2IGNsYXNzPVwicG0tYWN0aW9ucyBybS1hY3Rpb25zIG5vLXByaW50XCI+XG4gICAgICAgIDxidXR0b24gdHlwZT1cImJ1dHRvblwiIGlkPVwicm0tYnRuLXByaW50XCIgY2xhc3M9XCJwbS1idG4gcG0tYnRuLXByaW1hcnlcIj5QcmludCAvIFNhdmUgUERGPC9idXR0b24+XG4gICAgICAgIDxidXR0b24gdHlwZT1cImJ1dHRvblwiIGlkPVwicm0tYnRuLWRvd25sb2FkXCIgY2xhc3M9XCJwbS1idG4gcG0tYnRuLXNlY29uZGFyeVwiPkRvd25sb2FkIC5UWFQ8L2J1dHRvbj5cbiAgICAgICAgPGJ1dHRvbiB0eXBlPVwiYnV0dG9uXCIgaWQ9XCJybS1idG4tY29weS1lbWFpbFwiIGNsYXNzPVwicG0tYnRuIHBtLWJ0bi1zZWNvbmRhcnlcIj5Db3B5IEVtYWlsPC9idXR0b24+XG4gICAgICAgIDxidXR0b24gdHlwZT1cImJ1dHRvblwiIGlkPVwicm0tYnRuLWNvbnRhY3RcIiBjbGFzcz1cInBtLWJ0biBwbS1idG4tc2Vjb25kYXJ5XCI+Q29udGFjdCBOb3c8L2J1dHRvbj5cbiAgICAgIDwvZGl2PlxuICAgIGA7XG5cbiAgICBjb25zdCBwcmludEJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdybS1idG4tcHJpbnQnKTtcbiAgICBjb25zdCBkbEJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdybS1idG4tZG93bmxvYWQnKTtcbiAgICBjb25zdCBybUNvcHlCdG4gPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncm0tYnRuLWNvcHktZW1haWwnKTtcbiAgICBjb25zdCBybUNvbnRhY3RCdG4gPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncm0tYnRuLWNvbnRhY3QnKTtcblxuICAgIHByaW50QnRuPy5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIGNhbGxiYWNrcy5vbkNsaWNrVWkoKTtcbiAgICAgIHdpbmRvdy5wcmludCgpO1xuICAgIH0pO1xuXG4gICAgZGxCdG4/LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgY2FsbGJhY2tzLm9uQ2xpY2tVaSgpO1xuICAgICAgY29uc3QgYmxvYiA9IG5ldyBCbG9iKFtidWlsZFBsYWluVGV4dFJlc3VtZSgpXSwgeyB0eXBlOiAndGV4dC9wbGFpbjtjaGFyc2V0PXV0Zi04JyB9KTtcbiAgICAgIGNvbnN0IHVybCA9IFVSTC5jcmVhdGVPYmplY3RVUkwoYmxvYik7XG4gICAgICBjb25zdCBhID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYScpO1xuICAgICAgYS5ocmVmID0gdXJsO1xuICAgICAgYS5kb3dubG9hZCA9ICdTYWxla19NYXN1ZF9QYXJ2ZXpfUmVzdW1lLnR4dCc7XG4gICAgICBkb2N1bWVudC5ib2R5LmFwcGVuZENoaWxkKGEpO1xuICAgICAgYS5jbGljaygpO1xuICAgICAgZG9jdW1lbnQuYm9keS5yZW1vdmVDaGlsZChhKTtcbiAgICAgIHdpbmRvdy5zZXRUaW1lb3V0KCgpID0+IFVSTC5yZXZva2VPYmplY3RVUkwodXJsKSwgMTAwMCk7XG4gICAgICBzaG93VG9hc3QoJ1Jlc3VtZSBzdW1tYXJ5IGRvd25sb2FkZWQgKC50eHQpJyk7XG4gICAgfSk7XG5cbiAgICBybUNvcHlCdG4/LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgY2FsbGJhY2tzLm9uQ2xpY2tVaSgpO1xuICAgICAgY29weVRleHRUb0NsaXBib2FyZChQUk9GSUxFLmNvbnRhY3QuZW1haWwpO1xuICAgICAgc2hvd1RvYXN0KGBFbWFpbCBjb3BpZWQ6ICR7UFJPRklMRS5jb250YWN0LmVtYWlsfWApO1xuICAgIH0pO1xuXG4gICAgcm1Db250YWN0QnRuPy5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIGNhbGxiYWNrcy5vbkNsb3NlUmVzdW1lKCk7XG4gICAgICBjYWxsYmFja3Mub25TZWxlY3RTZWN0aW9uKCdjb250YWN0Jyk7XG4gICAgfSk7XG4gIH1cbiAgcmVuZGVyUmVzdW1lTW9kYWxDb250ZW50KCk7XG5cbiAgLy8gQ29udGFjdCBEaXJlY3QgTGlua3MgQ29weSAvIE9wZW4gZmVlZGJhY2tcbiAgY29uc3QgY29weUxpbmtzID0gQXJyYXkuZnJvbShkb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxFbGVtZW50PignW2RhdGEtY29weV0nKSk7XG4gIGNvcHlMaW5rcy5mb3JFYWNoKChlbCkgPT4ge1xuICAgIGVsLmFkZEV2ZW50TGlzdGVuZXIoJ21vdXNlZW50ZXInLCAoKSA9PiBjYWxsYmFja3Mub25Ib3ZlclVpKCkpO1xuICAgIGNvbnN0IHRyaWdnZXJDb3B5ID0gKCkgPT4ge1xuICAgICAgY2FsbGJhY2tzLm9uQ2xpY2tVaSgpO1xuICAgICAgY29uc3QgdmFsID0gZWwuZGF0YXNldC5jb3B5ID8/ICcnO1xuICAgICAgY29weVRleHRUb0NsaXBib2FyZCh2YWwpO1xuICAgICAgc2hvd1RvYXN0KGBDb3BpZWQgdG8gY2xpcGJvYXJkOiAke3ZhbH1gKTtcbiAgICB9O1xuICAgIGVsLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgdHJpZ2dlckNvcHkpO1xuICAgIGVsLmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCAoZSkgPT4ge1xuICAgICAgaWYgKGUua2V5ID09PSAnRW50ZXInIHx8IGUua2V5ID09PSAnICcpIHtcbiAgICAgICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgICB0cmlnZ2VyQ29weSgpO1xuICAgICAgfVxuICAgIH0pO1xuICB9KTtcblxuICAvLyBDb250YWN0IEZvcm0gU3VibWlzc2lvbiAoTG9jYWwgU2ltdWxhdGVkIFRyYW5zbWlzc2lvbiB3aXRoIEdsb3dpbmcgQ2hlY2ttYXJrKVxuICBjb25zdCBjb250YWN0Rm9ybSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdjb250YWN0LWZvcm0nKSBhcyBIVE1MRm9ybUVsZW1lbnQ7XG4gIGNvbnN0IGZvcm1TdWNjZXNzID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2NvbnRhY3Qtc3VjY2VzcycpIGFzIEhUTUxFbGVtZW50O1xuICBjb25zdCByZXNldEZvcm1CdG4gPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLXJlc2V0LWZvcm0nKSBhcyBIVE1MQnV0dG9uRWxlbWVudDtcblxuICBjb250YWN0Rm9ybS5hZGRFdmVudExpc3RlbmVyKCdzdWJtaXQnLCAoZSkgPT4ge1xuICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICBjb25zdCBuYW1lSW5wdXQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnZmllbGQtbmFtZScpIGFzIEhUTUxJbnB1dEVsZW1lbnQ7XG4gICAgY29uc3QgZW1haWxJbnB1dCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdmaWVsZC1lbWFpbCcpIGFzIEhUTUxJbnB1dEVsZW1lbnQ7XG4gICAgY29uc3QgbXNnSW5wdXQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnZmllbGQtbWVzc2FnZScpIGFzIEhUTUxUZXh0QXJlYUVsZW1lbnQ7XG5cbiAgICBjb25zdCBuYW1lID0gbmFtZUlucHV0LnZhbHVlLnRyaW0oKTtcbiAgICBjb25zdCBlbWFpbCA9IGVtYWlsSW5wdXQudmFsdWUudHJpbSgpO1xuICAgIGNvbnN0IG1lc3NhZ2UgPSBtc2dJbnB1dC52YWx1ZS50cmltKCk7XG4gICAgaWYgKCFuYW1lIHx8ICFlbWFpbCB8fCAhbWVzc2FnZSkge1xuICAgICAgc2hvd1RvYXN0KCdQbGVhc2UgZmlsbCBpbiBOYW1lLCBFbWFpbCwgYW5kIE1lc3NhZ2UuJyk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY2FsbGJhY2tzLm9uRm9ybVN1Ym1pdChuYW1lLCBlbWFpbCwgbWVzc2FnZSk7XG4gICAgY29udGFjdEZvcm0uY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgZm9ybVN1Y2Nlc3MuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgY29uc3Qgc3VtbWFyeUVsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3N1Y2Nlc3Mtc2VuZGVyLW5hbWUnKTtcbiAgICBpZiAoc3VtbWFyeUVsKSBzdW1tYXJ5RWwudGV4dENvbnRlbnQgPSBuYW1lO1xuICB9KTtcblxuICByZXNldEZvcm1CdG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgY2FsbGJhY2tzLm9uQ2xpY2tVaSgpO1xuICAgIGNvbnRhY3RGb3JtLnJlc2V0KCk7XG4gICAgZm9ybVN1Y2Nlc3MuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgY29udGFjdEZvcm0uY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gIH0pO1xuXG4gIC8vIFVwZGF0ZSBtb2JpbGUgdnMgZGVza3RvcCBoaW50IGNvcHlcbiAgY29uc3QgaXNDb2Fyc2UgPSB3aW5kb3cubWF0Y2hNZWRpYT8uKCcocG9pbnRlcjogY29hcnNlKScpLm1hdGNoZXM7XG4gIHNjcm9sbEhpbnRFbC50ZXh0Q29udGVudCA9IGlzQ29hcnNlXG4gICAgPyAnVGFwIG5hdiBcdTAwQjcgRHJhZyB0byBvcmJpdCBcdTAwQjcgVGFwIDNEIG5vZGVzICYgY2FyZHMnXG4gICAgOiAnU2Nyb2xsIG9yIGNsaWNrIG5hdiBcdTAwQjcgTW92ZSBtb3VzZSBmb3IgcGFyYWxsYXggXHUwMEI3IEhvdmVyIG5vZGVzICYgY2xpY2sgY2FyZHMnO1xuICBpZiAocHJvamVjdHNIaW50RWwpIHtcbiAgICBwcm9qZWN0c0hpbnRFbC50ZXh0Q29udGVudCA9IGlzQ29hcnNlXG4gICAgICA/ICdUQVAgQU5ZIDNEIENBUkQgVE8gSU5TUEVDVCdcbiAgICAgIDogJ0NMSUNLIEFOWSAzRCBDQVJEIFRPIElOU1BFQ1QnO1xuICB9XG5cbiAgLy8gUG9wdWxhdGUgSGVybyB0ZXh0ICYgcmVjcnVpdGVyIGltcGFjdCBoaWdobGlnaHRzIGZyb20gUFJPRklMRVxuICBjb25zdCBoZXJvQXZhaWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaGVyby1hdmFpbGFiaWxpdHknKTtcbiAgY29uc3QgaGVyb05hbWUgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaGVyby1uYW1lJyk7XG4gIGNvbnN0IGhlcm9UYWdsaW5lID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2hlcm8tdGFnbGluZScpO1xuICBjb25zdCBoZXJvQmlvID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2hlcm8tYmlvJyk7XG4gIGNvbnN0IGhlcm9JbXBhY3RTdHJpcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdoZXJvLWltcGFjdC1zdHJpcCcpO1xuICBpZiAoaGVyb0F2YWlsKSBoZXJvQXZhaWwudGV4dENvbnRlbnQgPSBQUk9GSUxFLmF2YWlsYWJpbGl0eTtcbiAgaWYgKGhlcm9OYW1lKSBoZXJvTmFtZS50ZXh0Q29udGVudCA9IFBST0ZJTEUubmFtZTtcbiAgaWYgKGhlcm9UYWdsaW5lKSBoZXJvVGFnbGluZS50ZXh0Q29udGVudCA9IFBST0ZJTEUudGFnbGluZTtcbiAgaWYgKGhlcm9CaW8pIGhlcm9CaW8udGV4dENvbnRlbnQgPSBQUk9GSUxFLmJpbztcbiAgaWYgKGhlcm9JbXBhY3RTdHJpcCkge1xuICAgIGhlcm9JbXBhY3RTdHJpcC5pbm5lckhUTUwgPSBQUk9GSUxFLmltcGFjdEhpZ2hsaWdodHNcbiAgICAgIC5tYXAoXG4gICAgICAgIChpdGVtKSA9PiBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJpbXBhY3QtY2hpcFwiPlxuICAgICAgICAgIDxzcGFuIGNsYXNzPVwiaW1wYWN0LXZhbFwiPiR7aXRlbS52YWx1ZX08L3NwYW4+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJpbXBhY3QtbGFiZWxcIj4ke2l0ZW0ubGFiZWx9PC9zcGFuPlxuICAgICAgICA8L2Rpdj5gXG4gICAgICApXG4gICAgICAuam9pbignJyk7XG4gIH1cblxuICAvLyBQb3B1bGF0ZSBUZWNoIGNvdW50IHJlYWRvdXRcbiAgY29uc3QgdGVjaENvdW50RWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgndGVjaC1ub2RlLWNvdW50Jyk7XG4gIGlmICh0ZWNoQ291bnRFbCkgdGVjaENvdW50RWwudGV4dENvbnRlbnQgPSBgJHtURUNIX05PREVTLmxlbmd0aH0gQUNUSVZFIE5PREVTYDtcblxuICBjb25zdCBzZWN0aW9uUGFuZWxzOiBSZWNvcmQ8U2VjdGlvbklkLCBIVE1MRWxlbWVudD4gPSB7XG4gICAgYWJvdXQ6IGhlcm9QYW5lbCxcbiAgICB0ZWNoOiB0ZWNoUGFuZWwsXG4gICAgcHJvamVjdHM6IHByb2plY3RzUGFuZWwsXG4gICAgY29udGFjdDogY29udGFjdFBhbmVsLFxuICB9O1xuXG4gIHJldHVybiB7XG4gICAgc2V0UmVhZHkoKSB7XG4gICAgICBsb2FkaW5nRWwuc2V0QXR0cmlidXRlKCdkYXRhLWdhdGUnLCAncmVhZHknKTtcbiAgICAgIGxvYWRpbmdFbC5jbGFzc0xpc3QuYWRkKCdmYWRlLW91dCcpO1xuICAgICAgd2luZG93LnNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgICBsb2FkaW5nRWwuc3R5bGUuZGlzcGxheSA9ICdub25lJztcbiAgICAgIH0sIDQ1MCk7XG4gICAgfSxcblxuICAgIHNldFNlY3Rpb24oc2VjdGlvbjogU2VjdGlvbklkKSB7XG4gICAgICBuYXZCdXR0b25zLmZvckVhY2goKGJ0bikgPT4ge1xuICAgICAgICBjb25zdCBhY3RpdmUgPSBidG4uZGF0YXNldC5uYXYgPT09IHNlY3Rpb247XG4gICAgICAgIGJ0bi5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBhY3RpdmUpO1xuICAgICAgICBidG4uc2V0QXR0cmlidXRlKCdhcmlhLWN1cnJlbnQnLCBhY3RpdmUgPyAncGFnZScgOiAnZmFsc2UnKTtcbiAgICAgIH0pO1xuXG4gICAgICBmb3IgKGNvbnN0IGlkIG9mIFNFQ1RJT05fT1JERVIpIHtcbiAgICAgICAgc2VjdGlvblBhbmVsc1tpZF0uY2xhc3NMaXN0LnRvZ2dsZSgnYWN0aXZlJywgaWQgPT09IHNlY3Rpb24pO1xuICAgICAgfVxuXG4gICAgICBpZiAoc2VjdGlvbiAhPT0gJ3RlY2gnKSB7XG4gICAgICAgIHRvb2x0aXBFbC5jbGFzc0xpc3QucmVtb3ZlKCd2aXNpYmxlJyk7XG4gICAgICB9XG4gICAgfSxcblxuICAgIHNldENhdGVnb3J5KGNhdDogVGVjaENhdGVnb3J5IHwgJ2FsbCcpIHtcbiAgICAgIGNhdEJ1dHRvbnMuZm9yRWFjaCgoYnRuKSA9PiB7XG4gICAgICAgIGJ0bi5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBidG4uZGF0YXNldC5jYXQgPT09IGNhdCk7XG4gICAgICB9KTtcbiAgICB9LFxuXG4gICAgc2hvd1Rvb2x0aXAobm9kZTogVGVjaE5vZGVEYXRhIHwgbnVsbCwgc2NyZWVuWDogbnVtYmVyLCBzY3JlZW5ZOiBudW1iZXIpIHtcbiAgICAgIGlmICghbm9kZSkge1xuICAgICAgICB0b29sdGlwRWwuY2xhc3NMaXN0LnJlbW92ZSgndmlzaWJsZScpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBjb25zdCBjb21wYWN0VG91Y2ggPSB3aW5kb3cuaW5uZXJXaWR0aCA8IDgyMCB8fCB3aW5kb3cubWF0Y2hNZWRpYT8uKCcocG9pbnRlcjogY29hcnNlKScpLm1hdGNoZXM7XG4gICAgICB0b29sdGlwRWwuaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwidHQtY2F0XCIgc3R5bGU9XCJjb2xvcjoke25vZGUuY29sb3J9XCI+JHtub2RlLmNhdGVnb3J5TGFiZWx9PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJ0dC10aXRsZVwiPiR7bm9kZS5uYW1lfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwidHQtZGVzY1wiPiR7bm9kZS5zdW1tYXJ5fTwvZGl2PlxuICAgICAgYDtcbiAgICAgIHRvb2x0aXBFbC5zdHlsZS5ib3JkZXJDb2xvciA9IG5vZGUuY29sb3I7XG4gICAgICB0b29sdGlwRWwuY2xhc3NMaXN0LmFkZCgndmlzaWJsZScpO1xuXG4gICAgICBjb25zdCBwYWQgPSAxNDtcbiAgICAgIGNvbnN0IHcgPSBNYXRoLm1pbigyNjAsIHdpbmRvdy5pbm5lcldpZHRoIC0gcGFkICogMik7XG4gICAgICBjb25zdCBoID0gdG9vbHRpcEVsLm9mZnNldEhlaWdodCB8fCAxMTY7XG5cbiAgICAgIGxldCB0YXJnZXRYID0gc2NyZWVuWCArIDE4O1xuICAgICAgbGV0IHRhcmdldFkgPSBzY3JlZW5ZIC0gMjQ7XG5cbiAgICAgIGlmIChjb21wYWN0VG91Y2gpIHtcbiAgICAgICAgLy8gQ2VudGVyIGhvcml6b250YWxseSBuZWFyIHRhcCBhbmQgcGxhY2UgYWJvdmUgZmluZ2VyIHNvIGl0J3MgcmVhZGFibGUgb24gQW5kcm9pZFxuICAgICAgICB0YXJnZXRYID0gc2NyZWVuWCAtIHcgKiAwLjU7XG4gICAgICAgIHRhcmdldFkgPSBzY3JlZW5ZIC0gaCAtIDI0O1xuICAgICAgICBpZiAodGFyZ2V0WSA8IDc0KSB7XG4gICAgICAgICAgdGFyZ2V0WSA9IE1hdGgubWluKHNjcmVlblkgKyAyNCwgd2luZG93LmlubmVySGVpZ2h0IC0gaCAtIDEzMCk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgY29uc3QgbWF4WSA9IGNvbXBhY3RUb3VjaCA/IHdpbmRvdy5pbm5lckhlaWdodCAtIGggLSAxMjAgOiB3aW5kb3cuaW5uZXJIZWlnaHQgLSBoIC0gcGFkO1xuICAgICAgY29uc3QgY2xhbXBlZFggPSBNYXRoLm1pbihNYXRoLm1heCh0YXJnZXRYLCBwYWQpLCBNYXRoLm1heChwYWQsIHdpbmRvdy5pbm5lcldpZHRoIC0gdyAtIHBhZCkpO1xuICAgICAgY29uc3QgY2xhbXBlZFkgPSBNYXRoLm1pbihNYXRoLm1heCh0YXJnZXRZLCA3MiksIE1hdGgubWF4KDcyLCBtYXhZKSk7XG4gICAgICB0b29sdGlwRWwuc3R5bGUudHJhbnNmb3JtID0gYHRyYW5zbGF0ZTNkKCR7Y2xhbXBlZFh9cHgsICR7Y2xhbXBlZFl9cHgsIDApYDtcbiAgICB9LFxuXG4gICAgb3BlblByb2plY3RNb2RhbChwcm9qZWN0OiBQcm9qZWN0RGF0YSkge1xuICAgICAgbW9kYWxDb250ZW50LmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInBtLWtpY2tlclwiIHN0eWxlPVwiY29sb3I6JHtwcm9qZWN0LmFjY2VudENvbG9yfVwiPiR7cHJvamVjdC5jYXRlZ29yeX08L2Rpdj5cbiAgICAgICAgPGgyIGNsYXNzPVwicG0tdGl0bGVcIj4ke3Byb2plY3QudGl0bGV9PC9oMj5cbiAgICAgICAgPHAgY2xhc3M9XCJwbS1zdWJ0aXRsZVwiPiR7cHJvamVjdC5zdWJ0aXRsZX08L3A+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS1yb2xlLXJvd1wiPlxuICAgICAgICAgIDxzcGFuIGNsYXNzPVwicG0tcm9sZS1waWxsXCI+Uk9MRTogJHtwcm9qZWN0LnJvbGV9PC9zcGFuPlxuICAgICAgICAgIDxzcGFuIGNsYXNzPVwicG0tdGltZWxpbmUtcGlsbFwiPiR7cHJvamVjdC50aW1lbGluZX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8cCBjbGFzcz1cInBtLXN1bW1hcnlcIj4ke3Byb2plY3Quc3VtbWFyeX08L3A+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS1zZWN0aW9uLWxhYmVsXCI+S0VZIElNUEFDVCAmYW1wOyBNRVRSSUNTPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS1tZXRyaWNzXCI+XG4gICAgICAgICAgJHtwcm9qZWN0Lm1ldHJpY3NcbiAgICAgICAgICAgIC5tYXAoXG4gICAgICAgICAgICAgIChtKSA9PiBgXG4gICAgICAgICAgICA8ZGl2IGNsYXNzPVwicG0tbWV0cmljLWJveFwiPlxuICAgICAgICAgICAgICA8c3BhbiBjbGFzcz1cInBtLW1ldHJpYy1sYWJlbFwiPiR7bS5sYWJlbH08L3NwYW4+XG4gICAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwicG0tbWV0cmljLXZhbFwiIHN0eWxlPVwiY29sb3I6JHtwcm9qZWN0LmFjY2VudENvbG9yfVwiPiR7bS52YWx1ZX08L3NwYW4+XG4gICAgICAgICAgICA8L2Rpdj5gXG4gICAgICAgICAgICApXG4gICAgICAgICAgICAuam9pbignJyl9XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicG0tc2VjdGlvbi1sYWJlbFwiPlJPTEUgJmFtcDsgT1VUQ09NRVM8L2Rpdj5cbiAgICAgICAgPHVsIGNsYXNzPVwicG0taGlnaGxpZ2h0cyBwbS1vdXRjb21lc1wiPlxuICAgICAgICAgICR7cHJvamVjdC5vdXRjb21lcy5tYXAoKG8pID0+IGA8bGk+JHtvfTwvbGk+YCkuam9pbignJyl9XG4gICAgICAgIDwvdWw+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS1zZWN0aW9uLWxhYmVsXCI+QVJDSElURUNUVVJFIEhJR0hMSUdIVFM8L2Rpdj5cbiAgICAgICAgPHVsIGNsYXNzPVwicG0taGlnaGxpZ2h0c1wiPlxuICAgICAgICAgICR7cHJvamVjdC5oaWdobGlnaHRzLm1hcCgoaCkgPT4gYDxsaT4ke2h9PC9saT5gKS5qb2luKCcnKX1cbiAgICAgICAgPC91bD5cbiAgICAgICAgPGRpdiBjbGFzcz1cInBtLXNlY3Rpb24tbGFiZWxcIj5URUNIIFNUQUNLPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwbS10YWdzXCI+XG4gICAgICAgICAgJHtwcm9qZWN0LnRhZ3MubWFwKCh0KSA9PiBgPHNwYW4gY2xhc3M9XCJwbS10YWdcIj4ke3R9PC9zcGFuPmApLmpvaW4oJycpfVxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInBtLWFjdGlvbnNcIj5cbiAgICAgICAgICA8YSBjbGFzcz1cInBtLWJ0biBwbS1idG4tcHJpbWFyeVwiIGhyZWY9XCIke3Byb2plY3QubGl2ZVVybH1cIiB0YXJnZXQ9XCJfYmxhbmtcIiByZWw9XCJub29wZW5lciBub3JlZmVycmVyXCI+XG4gICAgICAgICAgICBMaXZlIERlcGxveW1lbnQgXHUyMTk3XG4gICAgICAgICAgPC9hPlxuICAgICAgICAgIDxhIGNsYXNzPVwicG0tYnRuIHBtLWJ0bi1zZWNvbmRhcnlcIiBocmVmPVwiJHtwcm9qZWN0LmdpdGh1YlVybH1cIiB0YXJnZXQ9XCJfYmxhbmtcIiByZWw9XCJub29wZW5lciBub3JlZmVycmVyXCI+XG4gICAgICAgICAgICBHaXRIdWIgUmVwb3NpdG9yeSBcdTIxOTdcbiAgICAgICAgICA8L2E+XG4gICAgICAgIDwvZGl2PlxuICAgICAgYDtcbiAgICAgIG1vZGFsQmFja2Ryb3AuY2xhc3NMaXN0LmFkZCgnb3BlbicpO1xuICAgICAgbW9kYWxCYWNrZHJvcC5zZXRBdHRyaWJ1dGUoJ2FyaWEtaGlkZGVuJywgJ2ZhbHNlJyk7XG4gICAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgndWktb3ZlcmxheScpPy5jbGFzc0xpc3QuYWRkKCdtb2RhbC1oaWRkZW4nKTtcbiAgICB9LFxuXG4gICAgY2xvc2VQcm9qZWN0TW9kYWwoKSB7XG4gICAgICBtb2RhbEJhY2tkcm9wLmNsYXNzTGlzdC5yZW1vdmUoJ29wZW4nKTtcbiAgICAgIG1vZGFsQmFja2Ryb3Auc2V0QXR0cmlidXRlKCdhcmlhLWhpZGRlbicsICd0cnVlJyk7XG4gICAgICBpZiAoIXJlc3VtZUJhY2tkcm9wLmNsYXNzTGlzdC5jb250YWlucygnb3BlbicpKSB7XG4gICAgICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd1aS1vdmVybGF5Jyk/LmNsYXNzTGlzdC5yZW1vdmUoJ21vZGFsLWhpZGRlbicpO1xuICAgICAgfVxuICAgIH0sXG5cbiAgICBvcGVuUmVzdW1lTW9kYWwoKSB7XG4gICAgICByZXN1bWVCYWNrZHJvcC5jbGFzc0xpc3QuYWRkKCdvcGVuJyk7XG4gICAgICByZXN1bWVCYWNrZHJvcC5zZXRBdHRyaWJ1dGUoJ2FyaWEtaGlkZGVuJywgJ2ZhbHNlJyk7XG4gICAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgndWktb3ZlcmxheScpPy5jbGFzc0xpc3QuYWRkKCdtb2RhbC1oaWRkZW4nKTtcbiAgICB9LFxuXG4gICAgY2xvc2VSZXN1bWVNb2RhbCgpIHtcbiAgICAgIHJlc3VtZUJhY2tkcm9wLmNsYXNzTGlzdC5yZW1vdmUoJ29wZW4nKTtcbiAgICAgIHJlc3VtZUJhY2tkcm9wLnNldEF0dHJpYnV0ZSgnYXJpYS1oaWRkZW4nLCAndHJ1ZScpO1xuICAgICAgaWYgKCFtb2RhbEJhY2tkcm9wLmNsYXNzTGlzdC5jb250YWlucygnb3BlbicpKSB7XG4gICAgICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd1aS1vdmVybGF5Jyk/LmNsYXNzTGlzdC5yZW1vdmUoJ21vZGFsLWhpZGRlbicpO1xuICAgICAgfVxuICAgIH0sXG5cbiAgICBzZXRNdXRlZChtdXRlZDogYm9vbGVhbikge1xuICAgICAgbXV0ZUJ0bi5jbGFzc0xpc3QudG9nZ2xlKCdtdXRlZCcsIG11dGVkKTtcbiAgICAgIG11dGVCdG4uc2V0QXR0cmlidXRlKCdhcmlhLWxhYmVsJywgbXV0ZWQgPyAnVW5tdXRlIGFtYmllbnQgYXVkaW8nIDogJ011dGUgYW1iaWVudCBhdWRpbycpO1xuICAgICAgbXV0ZUJ0bi5pbm5lckhUTUwgPSBtdXRlZFxuICAgICAgICA/ICc8c3BhbiBjbGFzcz1cImF1ZGlvLWZ1bGxcIj5BVURJTyBPRkY8L3NwYW4+PHNwYW4gY2xhc3M9XCJhdWRpby1zaG9ydFwiPk9GRjwvc3Bhbj4nXG4gICAgICAgIDogJzxzcGFuIGNsYXNzPVwiYXVkaW8tZnVsbFwiPkFVRElPIE9OPC9zcGFuPjxzcGFuIGNsYXNzPVwiYXVkaW8tc2hvcnRcIj5PTjwvc3Bhbj4nO1xuICAgIH0sXG5cbiAgICBzaG93VG9hc3QsXG4gIH07XG59XG4iXSwKICAibWFwcGluZ3MiOiAiO0FBQUEsWUFBWUEsWUFBVztBQUN2QixTQUFTLHNCQUFzQjtBQUMvQixTQUFTLGtCQUFrQjtBQUMzQixTQUFTLHVCQUF1QjtBQUNoQyxTQUFTLGtCQUFrQjs7O0FDd0QzQixJQUFNLDBCQUEwQjtBQUdoQyxJQUFNLG1CQUFtQixvQkFBSSxRQUEyQjtBQUV4RCxTQUFTLGdCQUE4QztBQUNyRCxTQUFRLFdBQStDO0FBQ3pEO0FBRUEsU0FBUyxnQkFDUCxTQUNBLElBQ1k7QUFDWixNQUFJLGlCQUFpQixJQUFJLE9BQU8sR0FBRztBQUNqQyxXQUFPLFFBQVEsT0FBTyxJQUFJLE1BQU0sd0JBQXdCLENBQUM7QUFBQSxFQUMzRDtBQUNBLFNBQU8sSUFBSSxRQUFXLENBQUMsU0FBUyxXQUFXO0FBQ3pDLFFBQUksVUFBVTtBQUNkLFVBQU0sUUFBUSxXQUFXLE1BQU07QUFDN0IsVUFBSSxRQUFTO0FBQ2IsZ0JBQVU7QUFDVix1QkFBaUIsSUFBSSxPQUFPO0FBQzVCLGNBQVE7QUFBQSxRQUNOO0FBQUEsTUFDRjtBQUNBLGFBQU8sSUFBSSxNQUFNLHdCQUF3QixDQUFDO0FBQUEsSUFDNUMsR0FBRyx1QkFBdUI7QUFFMUIsWUFBUSxRQUFRLEVBQ2IsS0FBSyxFQUFFLEVBQ1A7QUFBQSxNQUNDLENBQUMsVUFBVTtBQUNULHFCQUFhLEtBQUs7QUFDbEIsWUFBSSxDQUFDLFNBQVM7QUFDWixvQkFBVTtBQUNWLGtCQUFRLEtBQUs7QUFBQSxRQUNmO0FBQUEsTUFDRjtBQUFBLE1BQ0Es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
