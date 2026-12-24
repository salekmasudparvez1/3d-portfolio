import { PROFILE, PROJECTS, SECTION_ORDER, TECH_CATEGORIES, TECH_NODES } from '../data';
import type { ProjectData, SectionId, TechCategory, TechNodeData } from '../types';

export interface OverlayCallbacks {
  onSelectSection(section: SectionId): void;
  onSelectCategory(cat: TechCategory | 'all'): void;
  onSelectProject(projectId: string): void;
  onCloseProject(): void;
  onOpenResume(): void;
  onCloseResume(): void;
  onToggleMute(): void;
  onFormSubmit(name: string, email: string, message: string): void;
  onHoverUi(): void;
  onClickUi(): void;
}

export interface OverlayController {
  setReady(): void;
  setSection(section: SectionId): void;
  setCategory(cat: TechCategory | 'all'): void;
  showTooltip(node: TechNodeData | null, screenX: number, screenY: number): void;
  openProjectModal(project: ProjectData): void;
  closeProjectModal(): void;
  openResumeModal(): void;
  closeResumeModal(): void;
  setMuted(muted: boolean): void;
  showToast(msg: string): void;
}

function copyTextToClipboard(val: string): void {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(val).catch(() => {});
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch {
    // ignore fallback failure
  }
  document.body.removeChild(ta);
}

function buildPlainTextResume(): string {
  const r = PROFILE.resume;
  const lines: string[] = [
    `${PROFILE.name.toUpperCase()}`,
    `${r.headline}`,
    `${PROFILE.availability} | ${PROFILE.location}`,
    `Website: ${PROFILE.contact.websiteUrl} | Email: ${PROFILE.contact.email} | WhatsApp: ${PROFILE.contact.whatsapp}`,
    '',
    'EXECUTIVE SUMMARY',
    '-----------------',
    r.summary,
    '',
    'CORE TECHNICAL COMPETENCIES',
    '---------------------------',
    ...r.coreSkills.map((s) => `• ${s.group}: ${s.items}`),
    '',
    'FEATURED ENGINEERING IMPACT',
    '---------------------------',
    ...r.experienceHighlights.flatMap((exp) => [
      `${exp.title} — ${exp.role}`,
      ...exp.bullets.map((b) => `  - ${b}`),
      '',
    ]),
  ];
  return lines.join('\n');
}

export function createOverlay(callbacks: OverlayCallbacks): OverlayController {
  const loadingEl = document.getElementById('loading-screen') as HTMLElement;
  const navButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-nav]'));
  const muteBtn = document.getElementById('btn-mute') as HTMLButtonElement;
  const heroPanel = document.getElementById('zone-about') as HTMLElement;
  const techPanel = document.getElementById('zone-tech') as HTMLElement;
  const projectsPanel = document.getElementById('zone-projects') as HTMLElement;
  const contactPanel = document.getElementById('zone-contact') as HTMLElement;
  const tooltipEl = document.getElementById('node-tooltip') as HTMLElement;
  const modalBackdrop = document.getElementById('project-modal-backdrop') as HTMLElement;
  const modalContent = document.getElementById('project-modal-body') as HTMLElement;
  const resumeBackdrop = document.getElementById('resume-modal-backdrop') as HTMLElement;
  const resumeContent = document.getElementById('resume-modal-body') as HTMLElement;
  const toastEl = document.getElementById('toast-banner') as HTMLElement;
  const scrollHintEl = document.getElementById('scroll-hint') as HTMLElement;
  const projectsHintEl = document.getElementById('projects-hint-text');

  let toastTimer: number | null = null;
  let copyBtnTimer: number | null = null;

  function showToast(msg: string): void {
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove('visible');
    }, 2600);
  }

  // Bind Top Navigation
  navButtons.forEach((btn) => {
    btn.addEventListener('mouseenter', () => callbacks.onHoverUi());
    btn.addEventListener('click', () => {
      const sec = btn.dataset.nav as SectionId;
      callbacks.onSelectSection(sec);
    });
  });

  muteBtn.addEventListener('mouseenter', () => callbacks.onHoverUi());
  muteBtn.addEventListener('click', () => callbacks.onToggleMute());

  // Hero CTAs (Recruiter-first + 3D exploration)
  const ctaResume = document.getElementById('cta-resume');
  const ctaCopyEmail = document.getElementById('cta-copy-email');
  const ctaTech = document.getElementById('cta-tech');
  const ctaProjects = document.getElementById('cta-projects');

  ctaResume?.addEventListener('mouseenter', () => callbacks.onHoverUi());
  ctaResume?.addEventListener('click', () => callbacks.onOpenResume());

  ctaCopyEmail?.addEventListener('mouseenter', () => callbacks.onHoverUi());
  ctaCopyEmail?.addEventListener('click', () => {
    callbacks.onClickUi();
    copyTextToClipboard(PROFILE.contact.email);
    showToast(`Email copied: ${PROFILE.contact.email}`);
    if (ctaCopyEmail) {
      ctaCopyEmail.textContent = 'Email Copied ✓';
      ctaCopyEmail.classList.add('copied');
      if (copyBtnTimer !== null) window.clearTimeout(copyBtnTimer);
      copyBtnTimer = window.setTimeout(() => {
        ctaCopyEmail.textContent = 'Copy Email';
        ctaCopyEmail.classList.remove('copied');
      }, 2200);
    }
  });

  ctaTech?.addEventListener('mouseenter', () => callbacks.onHoverUi());
  ctaTech?.addEventListener('click', () => callbacks.onSelectSection('tech'));
  ctaProjects?.addEventListener('mouseenter', () => callbacks.onHoverUi());
  ctaProjects?.addEventListener('click', () => callbacks.onSelectSection('projects'));

  // Contact panel Resume CTA
  const contactResumeBtn = document.getElementById('btn-contact-resume');
  contactResumeBtn?.addEventListener('mouseenter', () => callbacks.onHoverUi());
  contactResumeBtn?.addEventListener('click', () => callbacks.onOpenResume());

  // Build Tech Stack Category Filter Pills
  const catBar = document.getElementById('tech-category-bar') as HTMLElement;
  const catButtons: HTMLButtonElement[] = [];
  for (const cat of TECH_CATEGORIES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cat-pill' + (cat.id === 'all' ? ' active' : '');
    btn.dataset.cat = cat.id;
    btn.innerHTML = `<span class="cat-dot" style="background:${cat.color};box-shadow:0 0 8px ${cat.color}"></span>${cat.label}`;
    btn.addEventListener('mouseenter', () => callbacks.onHoverUi());
    btn.addEventListener('click', () => callbacks.onSelectCategory(cat.id));
    catBar.appendChild(btn);
    catButtons.push(btn);
  }

  // Build Projects Quick-Select Pills (great for Android touch & quick recruiter access)
  const projBar = document.getElementById('projects-quick-bar') as HTMLElement;
  for (const proj of PROJECTS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'proj-pill';
    btn.innerHTML = `<span class="cat-dot" style="background:${proj.accentColor}"></span>${proj.shortTitle}`;
    btn.addEventListener('mouseenter', () => callbacks.onHoverUi());
    btn.addEventListener('click', () => callbacks.onSelectProject(proj.id));
    projBar.appendChild(btn);
  }

  // Project Modal Close handlers
  const modalCloseBtn = document.getElementById('project-modal-close') as HTMLButtonElement;
  modalCloseBtn.addEventListener('click', () => callbacks.onCloseProject());
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) callbacks.onCloseProject();
  });

  // Resume Modal Close handlers
  const resumeCloseBtn = document.getElementById('resume-modal-close') as HTMLButtonElement;
  resumeCloseBtn.addEventListener('click', () => callbacks.onCloseResume());
  resumeBackdrop.addEventListener('click', (e) => {
    if (e.target === resumeBackdrop) callbacks.onCloseResume();
  });

  // Populate Resume Summary Modal once
  function renderResumeModalContent(): void {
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
          <span>·</span>
          <span>${PROFILE.contact.email}</span>
          <span>·</span>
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
          ${r.coreSkills
            .map(
              (sk) => `
            <div class="rm-skill-card">
              <div class="rm-skill-group">${sk.group}</div>
              <div class="rm-skill-items">${sk.items}</div>
            </div>`
            )
            .join('')}
        </div>
      </div>

      <div class="rm-section">
        <div class="pm-section-label">FEATURED ENGINEERING IMPACT</div>
        <div class="rm-exp-list">
          ${r.experienceHighlights
            .map(
              (exp) => `
            <div class="rm-exp-item">
              <div class="rm-exp-top">
                <strong>${exp.title}</strong>
                <span>${exp.role}</span>
              </div>
              <ul class="pm-highlights rm-bullets">
                ${exp.bullets.map((b) => `<li>${b}</li>`).join('')}
              </ul>
            </div>`
            )
            .join('')}
        </div>
      </div>

      <div class="pm-actions rm-actions no-print">
        <button type="button" id="rm-btn-print" class="pm-btn pm-btn-primary">Print / Save PDF</button>
        <button type="button" id="rm-btn-download" class="pm-btn pm-btn-secondary">Download .TXT</button>
        <button type="button" id="rm-btn-copy-email" class="pm-btn pm-btn-secondary">Copy Email</button>
        <button type="button" id="rm-btn-contact" class="pm-btn pm-btn-secondary">Contact Now</button>
      </div>
    `;

    const printBtn = document.getElementById('rm-btn-print');
    const dlBtn = document.getElementById('rm-btn-download');
    const rmCopyBtn = document.getElementById('rm-btn-copy-email');
    const rmContactBtn = document.getElementById('rm-btn-contact');

    printBtn?.addEventListener('click', () => {
      callbacks.onClickUi();
      window.print();
    });

    dlBtn?.addEventListener('click', () => {
      callbacks.onClickUi();
      const blob = new Blob([buildPlainTextResume()], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Salek_Masud_Parvez_Resume.txt';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Resume summary downloaded (.txt)');
    });

    rmCopyBtn?.addEventListener('click', () => {
      callbacks.onClickUi();
      copyTextToClipboard(PROFILE.contact.email);
      showToast(`Email copied: ${PROFILE.contact.email}`);
    });

    rmContactBtn?.addEventListener('click', () => {
      callbacks.onCloseResume();
      callbacks.onSelectSection('contact');
    });
  }
  renderResumeModalContent();

  // Contact Direct Links Copy / Open feedback
  const copyLinks = Array.from(document.querySelectorAll<HTMLElement>('[data-copy]'));
  copyLinks.forEach((el) => {
    el.addEventListener('mouseenter', () => callbacks.onHoverUi());
    const triggerCopy = () => {
      callbacks.onClickUi();
      const val = el.dataset.copy ?? '';
      copyTextToClipboard(val);
      showToast(`Copied to clipboard: ${val}`);
    };
    el.addEventListener('click', triggerCopy);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerCopy();
      }
    });
  });

  // Contact Form Submission (Local Simulated Transmission with Glowing Checkmark)
  const contactForm = document.getElementById('contact-form') as HTMLFormElement;
  const formSuccess = document.getElementById('contact-success') as HTMLElement;
  const resetFormBtn = document.getElementById('btn-reset-form') as HTMLButtonElement;

  contactForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('field-name') as HTMLInputElement;
    const emailInput = document.getElementById('field-email') as HTMLInputElement;
    const msgInput = document.getElementById('field-message') as HTMLTextAreaElement;

    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const message = msgInput.value.trim();
    if (!name || !email || !message) {
      showToast('Please fill in Name, Email, and Message.');
      return;
    }

    callbacks.onFormSubmit(name, email, message);
    contactForm.classList.add('hidden');
    formSuccess.classList.remove('hidden');
    const summaryEl = document.getElementById('success-sender-name');
    if (summaryEl) summaryEl.textContent = name;
  });

  resetFormBtn.addEventListener('click', () => {
    callbacks.onClickUi();
    contactForm.reset();
    formSuccess.classList.add('hidden');
    contactForm.classList.remove('hidden');
  });

  // Update mobile vs desktop hint copy
  const isCoarse = window.matchMedia?.('(pointer: coarse)').matches;
  scrollHintEl.textContent = isCoarse
    ? 'Tap nav · Drag to orbit · Tap 3D nodes & cards'
    : 'Scroll or click nav · Move mouse for parallax · Hover nodes & click cards';
  if (projectsHintEl) {
    projectsHintEl.textContent = isCoarse
      ? 'TAP ANY 3D CARD TO INSPECT'
      : 'CLICK ANY 3D CARD TO INSPECT';
  }

  // Populate Hero text & recruiter impact highlights from PROFILE
  const heroAvail = document.getElementById('hero-availability');
  const heroName = document.getElementById('hero-name');
  const heroTagline = document.getElementById('hero-tagline');
  const heroBio = document.getElementById('hero-bio');
  const heroImpactStrip = document.getElementById('hero-impact-strip');
  if (heroAvail) heroAvail.textContent = PROFILE.availability;
  if (heroName) heroName.textContent = PROFILE.name;
  if (heroTagline) heroTagline.textContent = PROFILE.tagline;
  if (heroBio) heroBio.textContent = PROFILE.bio;
  if (heroImpactStrip) {
    heroImpactStrip.innerHTML = PROFILE.impactHighlights
      .map(
        (item) => `
        <div class="impact-chip">
          <span class="impact-val">${item.value}</span>
          <span class="impact-label">${item.label}</span>
        </div>`
      )
      .join('');
  }

  // Populate Tech count readout
  const techCountEl = document.getElementById('tech-node-count');
  if (techCountEl) techCountEl.textContent = `${TECH_NODES.length} ACTIVE NODES`;

  const sectionPanels: Record<SectionId, HTMLElement> = {
    about: heroPanel,
    tech: techPanel,
    projects: projectsPanel,
    contact: contactPanel,
  };

  return {
    setReady() {
      loadingEl.setAttribute('data-gate', 'ready');
      loadingEl.classList.add('fade-out');
      window.setTimeout(() => {
        loadingEl.style.display = 'none';
      }, 450);
    },

    setSection(section: SectionId) {
      navButtons.forEach((btn) => {
        const active = btn.dataset.nav === section;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-current', active ? 'page' : 'false');
      });

      for (const id of SECTION_ORDER) {
        sectionPanels[id].classList.toggle('active', id === section);
      }

      if (section !== 'tech') {
        tooltipEl.classList.remove('visible');
      }
    },

    setCategory(cat: TechCategory | 'all') {
      catButtons.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cat === cat);
      });
    },

    showTooltip(node: TechNodeData | null, screenX: number, screenY: number) {
      if (!node) {
        tooltipEl.classList.remove('visible');
        return;
      }
      const compactTouch = window.innerWidth < 820 || window.matchMedia?.('(pointer: coarse)').matches;
      tooltipEl.innerHTML = `
        <div class="tt-cat" style="color:${node.color}">${node.categoryLabel}</div>
        <div class="tt-title">${node.name}</div>
        <div class="tt-desc">${node.summary}</div>
      `;
      tooltipEl.style.borderColor = node.color;
      tooltipEl.classList.add('visible');

      const pad = 14;
      const w = Math.min(260, window.innerWidth - pad * 2);
      const h = tooltipEl.offsetHeight || 116;

      let targetX = screenX + 18;
      let targetY = screenY - 24;

      if (compactTouch) {
        // Center horizontally near tap and place above finger so it's readable on Android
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

    openProjectModal(project: ProjectData) {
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
          ${project.metrics
            .map(
              (m) => `
            <div class="pm-metric-box">
              <span class="pm-metric-label">${m.label}</span>
              <span class="pm-metric-val" style="color:${project.accentColor}">${m.value}</span>
            </div>`
            )
            .join('')}
        </div>
        <div class="pm-section-label">ROLE &amp; OUTCOMES</div>
        <ul class="pm-highlights pm-outcomes">
          ${project.outcomes.map((o) => `<li>${o}</li>`).join('')}
        </ul>
        <div class="pm-section-label">ARCHITECTURE HIGHLIGHTS</div>
        <ul class="pm-highlights">
          ${project.highlights.map((h) => `<li>${h}</li>`).join('')}
        </ul>
        <div class="pm-section-label">TECH STACK</div>
        <div class="pm-tags">
          ${project.tags.map((t) => `<span class="pm-tag">${t}</span>`).join('')}
        </div>
        <div class="pm-actions">
          <a class="pm-btn pm-btn-primary" href="${project.liveUrl}" target="_blank" rel="noopener noreferrer">
            Live Deployment ↗
          </a>
          <a class="pm-btn pm-btn-secondary" href="${project.githubUrl}" target="_blank" rel="noopener noreferrer">
            GitHub Repository ↗
          </a>
        </div>
      `;
      modalBackdrop.classList.add('open');
      modalBackdrop.setAttribute('aria-hidden', 'false');
      document.getElementById('ui-overlay')?.classList.add('modal-hidden');
    },

    closeProjectModal() {
      modalBackdrop.classList.remove('open');
      modalBackdrop.setAttribute('aria-hidden', 'true');
      if (!resumeBackdrop.classList.contains('open')) {
        document.getElementById('ui-overlay')?.classList.remove('modal-hidden');
      }
    },

    openResumeModal() {
      resumeBackdrop.classList.add('open');
      resumeBackdrop.setAttribute('aria-hidden', 'false');
      document.getElementById('ui-overlay')?.classList.add('modal-hidden');
    },

    closeResumeModal() {
      resumeBackdrop.classList.remove('open');
      resumeBackdrop.setAttribute('aria-hidden', 'true');
      if (!modalBackdrop.classList.contains('open')) {
        document.getElementById('ui-overlay')?.classList.remove('modal-hidden');
      }
    },

    setMuted(muted: boolean) {
      muteBtn.classList.toggle('muted', muted);
      muteBtn.setAttribute('aria-label', muted ? 'Unmute ambient audio' : 'Mute ambient audio');
      muteBtn.innerHTML = muted
        ? '<span class="audio-full">AUDIO OFF</span><span class="audio-short">OFF</span>'
        : '<span class="audio-full">AUDIO ON</span><span class="audio-short">ON</span>';
    },

    showToast,
  };
}
