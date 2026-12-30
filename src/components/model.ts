import type { LucideIcon } from 'lucide-react';
import type { Word, Collocation, ReviewGrade } from '../types';

export type Page = 'accueil' | 'pratique' | 'dictionnaire' | 'statistiques' | 'anthologie';

export const PAGES: { id: Page; label: string; short: string }[] = [
  { id: 'accueil', label: 'Accueil', short: 'Accueil' },
  { id: 'pratique', label: 'Pratique Quotidienne', short: 'Pratique' },
  { id: 'dictionnaire', label: 'Dictionnaire', short: 'Dico' },
  { id: 'statistiques', label: 'Statistiques', short: 'Stats' },
  { id: 'anthologie', label: 'Anthologie', short: 'Anthologie' },
];

export interface Activity {
  key: string;
  title: string;
  desc: string;
  icon: LucideIcon;
  /** Pastel background + matching dark ink, as in the mockups' deck cards */
  tone: string;
  start: () => void;
}

/** Every word of the current language, counted exactly once. */
export interface MemoryState {
  mastered: number;
  remembered: number;
  almost: number;
  forgotten: number;
  fresh: number;
  total: number;
  /** Share of already-seen words whose last grade was a success, 0–100; null before the first review */
  retention: number | null;
}

export interface ForecastDay { ts: number; load: number; backlog: number; seen: number; mastered: number }

export interface ProgressStats {
  total: number;
  seenCount: number;
  unseenCount: number;
  stages: { label: string; days: number | null; color: string; count: number }[];
  forecast: ForecastDay[];
  allSeenDayIdx: number | null;
  allMasteredDayIdx: number | null;
  horizon: number;
}

export type ForecastRange = 30 | 90 | 180 | 365;

export interface Lang { id: string; name: string; flag: string }

export interface AppModel {
  page: Page;
  go: (p: Page) => void;
  lang: Lang;
  isRussian: boolean;
  /** Words of the current target language */
  words: Word[];
  streak: number;
  memory: MemoryState;
  daily: { reviewedToday: number; totalToday: number; progress: number };
  overdueCount: number;
  heldBackCount: number;
  queueLength: number;
  activities: Activity[];

  review: {
    active: boolean;
    paused: boolean;
    word: Word | undefined;
    index: number;
    length: number;
    revealed: boolean;
    commit: 'known' | 'unknown' | null;
    justMastered: string | null;
    /** Days until the next review if the answer is right */
    nextDays: number;
    /** The grade already saved for this card; null until it is answered */
    given: ReviewGrade | null;
    /** Answers the card: grades it and reveals the solution */
    answer: (c: 'known' | 'unknown') => void;
    /** Replaces the grade of a card that was already answered */
    correct: (g: ReviewGrade) => void;
    next: () => void;
    previous: () => void;
    pause: () => void;
    resume: () => void;
    more: () => void;
    /** True while a dialog is open: keyboard shortcuts must not grade the card behind it */
    blocked: boolean;
  };

  speak: (text: string, rate?: number) => void;
  isSpeaking: boolean;
  withArticle: (w: Word) => string;
  example: (w: Word) => string;
  exampleTranslation: (w: Word) => string;
  normalize: (s: string) => string;
  stage: (w: Word) => { label: string; cls: string; title: string };
  nextReview: (w: Word) => { text: string; cls: string };
  edit: (w: Word) => void;
  remove: (id: string) => void;
  openImport: () => void;
  exportCsv: () => void;
  dayKey: (d: Date) => string;
}

export type { Word, Collocation, ReviewGrade };
