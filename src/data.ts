import type { ProjectData, SectionId, TechCategory, TechNodeData, ZoneCameraConfig } from './types';

export const PROFILE = {
  name: 'Salek Masud Parvez',
  brand: 'PARVEZ.DEV',
  workspaceTitle: 'Parvez Neural Workspace',
  availability: 'Open to AI/ML & Full-Stack Roles',
  location: 'Remote / Hybrid · Global Collaboration',
  tagline: 'AI/ML Engineer | Full-Stack Developer | MLOps',
  bio: 'Architecting production AI/ML pipelines, high-throughput async FastAPI backends, and responsive Next.js & React web applications built for scale.',
  impactHighlights: [
    { value: '< 18ms', label: 'Async API P95' },
    { value: 'PyTorch', label: 'End-to-End MLOps' },
    { value: '98/100', label: 'Next.js Web Perf' },
  ],
  contact: {
    website: 'parvez.dev',
    websiteUrl: 'https://parvez.dev',
    email: 'salekmasudparvez@gmail.com',
    whatsapp: '+8801829134844',
    whatsappUrl: 'https://wa.me/8801829134844',
  },
  resume: {
    headline: 'AI/ML Engineer · Full-Stack Developer · MLOps Specialist',
    summary:
      'Production-focused engineer bridging deep learning systems and full-stack web products. Experienced in designing low-latency async FastAPI + PostgreSQL architectures, containerized PyTorch training & serving pipelines, and high-converting Next.js/TypeScript web platforms with real-world payment integrations.',
    coreSkills: [
      {
        group: 'AI / ML & MLOps',
        items: 'PyTorch, Deep Learning Pipelines, TorchScript/ONNX Serving, Experiment Tracking, Model Evaluation & Drift Monitoring',
      },
      {
        group: 'Backend & Data',
        items: 'Python, FastAPI, Async SQLAlchemy 2.0, PostgreSQL, Alembic, Prisma ORM, Node.js, JWT/OAuth2, Redis Rate Limiting',
      },
      {
        group: 'Frontend & Product',
        items: 'Next.js (App Router / SSR / ISR), React, TypeScript, Tailwind CSS, Payment Gateway Integration (Nagad Merchant API)',
      },
      {
        group: 'Infrastructure & Tooling',
        items: 'Docker, Rootless Podman, Linux (Fedora), Git CI/CD, Vercel, Render, Structured Observability',
      },
    ],
    experienceHighlights: [
      {
        title: 'Production FastAPI + PostgreSQL Backend',
        role: 'Lead Backend & Infrastructure Engineer',
        bullets: [
          'Engineered an async FastAPI + SQLAlchemy 2.0 service sustaining < 18ms P95 latency under concurrent load.',
          'Implemented OAuth2 RBAC, rotating JWT tokens, Redis sliding-window rate limiting, and zero-downtime Alembic CI migrations.',
        ],
      },
      {
        title: 'Full-Stack E-Commerce Platform with Nagad Merchant API',
        role: 'Full-Stack Architect',
        bullets: [
          'Built an SSR/ISR Next.js + TypeScript storefront and merchant analytics dashboard achieving 98/100 Lighthouse performance.',
          'Delivered signed Nagad Merchant API checkout flows with idempotent webhook verification and real-time order state tracking.',
        ],
      },
      {
        title: 'End-to-End PyTorch Deep Learning & MLOps Pipeline',
        role: 'ML & MLOps Engineer',
        bullets: [
          'Automated dataset validation, mixed-precision PyTorch training, checkpoint versioning, and F1/drift evaluation gates.',
          'Packaged TorchScript/ONNX inference behind async FastAPI endpoints in reproducible Docker/Podman GPU containers.',
        ],
      },
    ],
  },
};

export const SECTION_ORDER: SectionId[] = ['about', 'tech', 'projects', 'contact'];

export const ZONE_CAMERAS: Record<SectionId, ZoneCameraConfig> = {
  about: {
    id: 'about',
    label: 'About',
    position: [-1.4, 2.55, 8.6],
    target: [-0.9, 1.85, 0.0],
    mobilePosition: [1.15, 2.5, 9.4],
    mobileTarget: [1.15, 0.75, 0.0],
  },
  tech: {
    id: 'tech',
    label: 'Tech Stack',
    position: [12.0, 3.1, 7.6],
    target: [12.0, 2.25, -2.5],
    mobilePosition: [12.0, 3.05, 10.6],
    mobileTarget: [12.0, 1.85, -2.5],
  },
  projects: {
    id: 'projects',
    label: 'Projects',
    position: [-12.0, 2.65, 6.4],
    target: [-12.0, 2.2, -2.6],
    mobilePosition: [-12.0, 2.65, 9.6],
    mobileTarget: [-12.0, 1.75, -2.6],
  },
  contact: {
    id: 'contact',
    label: 'Contact',
    position: [0.0, 2.8, -4.4],
    target: [0.0, 2.1, -13.5],
    mobilePosition: [0.0, 2.95, -2.8],
    mobileTarget: [0.0, 1.9, -13.5],
  },
};

export const TECH_CATEGORIES: { id: TechCategory | 'all'; label: string; color: string }[] = [
  { id: 'all', label: 'All Nodes', color: '#00f0ff' },
  { id: 'ai-backend', label: 'AI / ML & Backend', color: '#00f0ff' },
  { id: 'frontend', label: 'Frontend', color: '#2b8cff' },
  { id: 'env-tools', label: 'Env & Tools', color: '#00e5a0' },
];

export const TECH_NODES: TechNodeData[] = [
  // Ring 0: AI / ML & Backend (8 nodes)
  {
    id: 'python',
    name: 'Python',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'Primary language for deep learning, async APIs, and automated ML workflows.',
    color: '#00f0ff',
    ringIndex: 0,
  },
  {
    id: 'pytorch',
    name: 'PyTorch',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'Neural network training, custom architectures, evaluation & GPU inference.',
    color: '#00f0ff',
    ringIndex: 0,
  },
  {
    id: 'fastapi',
    name: 'FastAPI',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'High-performance async Python REST microservices with OpenAPI & Pydantic.',
    color: '#00f0ff',
    ringIndex: 0,
  },
  {
    id: 'mlops',
    name: 'MLOps',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'Reproducible training pipelines, model registries, CI/CD & container deployment.',
    color: '#00f0ff',
    ringIndex: 0,
  },
  {
    id: 'postgresql',
    name: 'PostgreSQL',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'Production relational database design, indexing, transactions & query tuning.',
    color: '#00f0ff',
    ringIndex: 0,
  },
  {
    id: 'prisma',
    name: 'Prisma ORM',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'Type-safe database schema modeling and migrations for Node.js & Next.js apps.',
    color: '#00f0ff',
    ringIndex: 0,
  },
  {
    id: 'sqlalchemy',
    name: 'SQLAlchemy',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'Async ORM & SQL toolkit powering scalable FastAPI + PostgreSQL services.',
    color: '#00f0ff',
    ringIndex: 0,
  },
  {
    id: 'docker-podman',
    name: 'Docker/Podman',
    category: 'ai-backend',
    categoryLabel: 'AI / ML & Backend',
    summary: 'Rootless & containerized deployments for ML services and backend stacks.',
    color: '#00f0ff',
    ringIndex: 0,
  },

  // Ring 1: Frontend (5 nodes)
  {
    id: 'nextjs',
    name: 'Next.js',
    category: 'frontend',
    categoryLabel: 'Frontend',
    summary: 'Full-stack React framework with App Router, SSR, and edge-ready APIs.',
    color: '#2b8cff',
    ringIndex: 1,
  },
  {
    id: 'react',
    name: 'React',
    category: 'frontend',
    categoryLabel: 'Frontend',
    summary: 'Component-driven interactive web applications and state architecture.',
    color: '#2b8cff',
    ringIndex: 1,
  },
  {
    id: 'nodejs',
    name: 'Node.js',
    category: 'frontend',
    categoryLabel: 'Frontend',
    summary: 'MERN backend services, payment integrations, and real-time event APIs.',
    color: '#2b8cff',
    ringIndex: 1,
  },
  {
    id: 'tailwind',
    name: 'Tailwind CSS',
    category: 'frontend',
    categoryLabel: 'Frontend',
    summary: 'Utility-first responsive design systems with crisp modern aesthetics.',
    color: '#2b8cff',
    ringIndex: 1,
  },
  {
    id: 'js-ts',
    name: 'JS / TypeScript',
    category: 'frontend',
    categoryLabel: 'Frontend',
    summary: 'End-to-end static typing and modern ESNext across frontend and backend.',
    color: '#2b8cff',
    ringIndex: 1,
  },

  // Ring 2: Environment & Tools (5 nodes)
  {
    id: 'fedora',
    name: 'Linux (Fedora)',
    category: 'env-tools',
    categoryLabel: 'Environment & Tools',
    summary: 'Daily-driver Linux engineering workstation, shell automation & systemd.',
    color: '#00e5a0',
    ringIndex: 2,
  },
  {
    id: 'git',
    name: 'Git',
    category: 'env-tools',
    categoryLabel: 'Environment & Tools',
    summary: 'Clean branching workflows, code reviews, and automated release pipelines.',
    color: '#00e5a0',
    ringIndex: 2,
  },
  {
    id: 'alembic',
    name: 'Alembic',
    category: 'env-tools',
    categoryLabel: 'Environment & Tools',
    summary: 'Versioned, zero-downtime PostgreSQL schema migrations for SQLAlchemy.',
    color: '#00e5a0',
    ringIndex: 2,
  },
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'env-tools',
    categoryLabel: 'Environment & Tools',
    summary: 'Global edge hosting and preview deployments for Next.js applications.',
    color: '#00e5a0',
    ringIndex: 2,
  },
  {
    id: 'render',
    name: 'Render',
    category: 'env-tools',
    categoryLabel: 'Environment & Tools',
    summary: 'Managed cloud infrastructure for containerized FastAPI services & Postgres.',
    color: '#00e5a0',
    ringIndex: 2,
  },
];

export const PROJECTS: ProjectData[] = [
  {
    id: 'fastapi-postgres',
    title: 'Production FastAPI + PostgreSQL Backend',
    shortTitle: 'FastAPI + Postgres',
    subtitle: 'High-Concurrency Async API Architecture',
    category: 'BACKEND / INFRA',
    accentColor: '#00f0ff',
    role: 'Lead Backend & Infrastructure Engineer',
    timeline: 'Production API System · Solo Architecture',
    summary:
      'Enterprise-grade asynchronous REST backend engineered with FastAPI and Async SQLAlchemy on PostgreSQL, featuring hardened JWT/OAuth2 authentication, Alembic schema migrations, and Redis-backed rate limiting.',
    outcomes: [
      'Sustained < 18ms P95 API latency under concurrent async traffic via tuned connection pooling',
      'Eliminated migration downtime with automated Alembic CI verification and rollback safety',
      'Hardened endpoint security with OAuth2 RBAC scopes, token rotation, and sliding-window rate limits',
    ],
    highlights: [
      'Fully async SQLAlchemy 2.0 connection pooling & clean repository/service layers',
      'JWT access/refresh token rotation with OAuth2 RBAC scopes & hashed token revocation',
      'Automated Alembic migrations with zero-downtime rollout scripts and schema linting',
      'Sliding-window rate limiting, structured telemetry & rootless Docker/Podman packaging',
    ],
    tags: ['FastAPI', 'PostgreSQL', 'Async SQLAlchemy', 'JWT/OAuth2', 'Alembic', 'Docker'],
    liveUrl: 'https://api.parvez.dev/docs',
    githubUrl: 'https://github.com/parvez-dev/fastapi-postgres-prod',
    metrics: [
      { label: 'P95 Latency', value: '< 18ms' },
      { label: 'Auth Layer', value: 'OAuth2 + JWT' },
      { label: 'Migrations', value: 'Zero-Downtime' },
    ],
  },
  {
    id: 'ecommerce-nagad',
    title: 'Full-Stack E-Commerce Web App',
    shortTitle: 'E-Commerce + Nagad',
    subtitle: 'Next.js Commerce Platform & Merchant Gateway',
    category: 'FULL-STACK / MERN',
    accentColor: '#2b8cff',
    role: 'Full-Stack Architect & Payments Engineer',
    timeline: 'End-to-End Commerce · Storefront + Admin',
    summary:
      'Modern full-stack e-commerce storefront and merchant dashboard built with Next.js, Node.js, and Prisma ORM, featuring secure end-to-end Nagad Merchant API payment gateway integration and real-time order tracking.',
    outcomes: [
      'Achieved 98/100 Lighthouse performance using Next.js SSR/ISR caching and lean client bundles',
      'Delivered reliable Nagad Merchant API checkout with signed callbacks and idempotent webhooks',
      'Streamlined merchant operations via real-time inventory, fulfillment, and revenue analytics',
    ],
    highlights: [
      'SSR/ISR Next.js storefront with Tailwind CSS & optimistic cart synchronization',
      'Signed Nagad Merchant API checkout, callback verification & idempotent webhook handlers',
      'Admin inventory, order fulfillment, and revenue analytics dashboard backed by Prisma ORM',
      'End-to-end TypeScript contracts deployed on Vercel & Render with preview environments',
    ],
    tags: ['Next.js', 'Node.js', 'Nagad API', 'TypeScript', 'Prisma ORM', 'Tailwind CSS'],
    liveUrl: 'https://shop.parvez.dev',
    githubUrl: 'https://github.com/parvez-dev/nextjs-nagad-commerce',
    metrics: [
      { label: 'Payments', value: 'Nagad API' },
      { label: 'Lighthouse', value: '98 / 100' },
      { label: 'Architecture', value: 'SSR + Prisma' },
    ],
  },
  {
    id: 'dl-ml-pipeline',
    title: 'Deep Learning & ML Pipeline',
    shortTitle: 'PyTorch ML Pipeline',
    subtitle: 'End-to-End Training, Eval & Containerized Serving',
    category: 'AI / MLOPS',
    accentColor: '#00e5a0',
    role: 'AI/ML & MLOps Engineer',
    timeline: 'Training-to-Production Serving Pipeline',
    summary:
      'Production-ready PyTorch deep learning workflow automating dataset validation, mixed-precision model training, benchmark evaluation, and containerized low-latency FastAPI inference deployment.',
    outcomes: [
      'Standardized reproducible GPU experiments with automated dataset checks and checkpoint registries',
      'Caught regressions before release via automated F1, confusion matrix, and drift evaluation gates',
      'Reduced serving friction by packaging TorchScript/ONNX models behind async FastAPI containers',
    ],
    highlights: [
      'Modular PyTorch training loop with AMP mixed precision, experiment tracking & checkpoint versioning',
      'Automated evaluation suite reporting F1, confusion matrices, and data drift checks',
      'Optimized TorchScript/ONNX inference served behind async FastAPI endpoints',
      'Reproducible Podman/Docker GPU containers for cloud or Fedora workstation runs',
    ],
    tags: ['PyTorch', 'Python', 'MLOps', 'FastAPI', 'Docker/Podman', 'Linux'],
    liveUrl: 'https://ml.parvez.dev',
    githubUrl: 'https://github.com/parvez-dev/pytorch-mlops-pipeline',
    metrics: [
      { label: 'Framework', value: 'PyTorch 2.x' },
      { label: 'Serving', value: 'ONNX + FastAPI' },
      { label: 'Runtime', value: 'Podman / GPU' },
    ],
  },
];
