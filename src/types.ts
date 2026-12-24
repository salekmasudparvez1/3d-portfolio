export type SectionId = 'about' | 'tech' | 'projects' | 'contact';

export type TechCategory = 'ai-backend' | 'frontend' | 'env-tools';

export interface TechNodeData {
  id: string;
  name: string;
  category: TechCategory;
  categoryLabel: string;
  summary: string;
  color: string;
  ringIndex: number;
}

export interface ProjectData {
  id: string;
  title: string;
  shortTitle: string;
  subtitle: string;
  category: string;
  accentColor: string;
  role: string;
  timeline: string;
  summary: string;
  outcomes: string[];
  highlights: string[];
  tags: string[];
  liveUrl: string;
  githubUrl: string;
  metrics: { label: string; value: string }[];
}

export interface ZoneCameraConfig {
  id: SectionId;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
  mobilePosition: [number, number, number];
  mobileTarget: [number, number, number];
}

export interface PortfolioState {
  screen: 'title' | 'playing' | 'gameover';
  section: SectionId;
  score: number;
  lives: number;
  player: { x: number; y: number; z: number };
  activeProject: string | null;
  resumeOpen: boolean;
  hoveredNode: string | null;
  activeCategory: TechCategory | 'all';
  formSubmitted: boolean;
  muted: boolean;
  ready: boolean;
  visitedSections: SectionId[];
}

export interface GameHandle {
  state: PortfolioState;
  sim(seconds: number): void;
  goToSection(section: SectionId): void;
  openProject(projectId: string): void;
  closeProject(): void;
  openResume(): void;
  closeResume(): void;
  setCategoryFilter(cat: TechCategory | 'all'): void;
  pause(): void;
  resume(): void;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}
