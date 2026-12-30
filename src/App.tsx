/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Search, 
  Upload, 
  BookOpen, 
  CheckCircle2, 
  AlertCircle, 
  XCircle, 
  ChevronRight,
  FileText,
  Grid2X2,
  X,
  Volume2,
  Book,
  Languages,
  RotateCcw,
  Loader2,
  Sparkles,
  CloudOff,
  Download,
  RefreshCw,
  Trash2,
  Keyboard,
  Edit2,
  BarChart3,
  Zap,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Word, ReviewGrade, CefrLevel, CEFR_LEVELS, Collocation } from './types';
import { Type, ThinkingLevel } from "@google/genai";
import { generateContent, describeGeminiError } from "./lib/gemini";
import { auth, db, googleProvider } from './lib/firebase';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import { doc, setDoc, getDoc, onSnapshot } from 'firebase/firestore';
import { Activity, AppModel, MemoryState, Page, PAGES } from './components/model';
import { BottomNav, Footer, Header, QuickRail } from './components/Shell';
import { btn, Eyebrow, fmt } from './components/ui';
import HomePage from './components/HomePage';
import PracticePage from './components/PracticePage';
import DictionaryPage, { DictionaryModel } from './components/DictionaryPage';
import StatsPage from './components/StatsPage';
// Heavy file-parsing libraries (xlsx, mammoth, pdfjs-dist) are lazy-loaded in handleFileUpload

const STORAGE_KEY = 'mon_francais_vocab';

const pageFromHash = (): Page => {
  const h = window.location.hash.slice(1);
  return PAGES.find(p => p.id === h)?.id ?? 'accueil';
};
// Strict day ladder: a new word is first shown ~10 minutes after being added (learning step),
// then each successful review advances: 1d -> 3d -> 7d -> 14d -> 30d -> mastered (maintenance 60/120/240/365d).
// REVIEW_INTERVALS[review_count] = days until the next review after the (count+1)-th success.
const REVIEW_INTERVALS = [1, 3, 7, 14, 30];
// Days until the next review once a word has passed `step` reviews; past the ladder,
// maintenance doubles from 60 days up to a year.
const stepDays = (step: number) => step < REVIEW_INTERVALS.length
  ? REVIEW_INTERVALS[step]
  : Math.min(365, 30 * Math.pow(2, step - (REVIEW_INTERVALS.length - 1)));
// A lapse drops one rung, and never further up than the 30-day check: a mastered word that
// was forgotten must pass that check again instead of being re-mastered the next day.
const lapsedStep = (step: number) => Math.max(0, Math.min(step, REVIEW_INTERVALS.length) - 1);
const NEW_WORD_FIRST_DELAY = 10 * 60 * 1000; // learning step: first review 10 min after adding
const DAILY_REVIEW_LIMIT = 50; // Max cards per day
const DAILY_NEW_LIMIT = 15;    // Max brand-new words introduced per day
const EXERCISE_SESSION_SIZE = 15; // Words per session in reverse practice / quiz / match / typing
const COMPOSE_SESSION_SIZE = 15;      // Words per standalone compose-a-sentence session
const COMPOSE_COMBO_SESSION_SIZE = 5; // Shorter leg inside the full combo session

// Exercise words are organized into 3 tiers mirroring flashcard grades.
// A word graduates one tier on a correct exercise answer, and repeats within
// its tier (or demotes) on a wrong one. See partitionIntoBuckets/pullFromBuckets/resolveExerciseAnswer.
type ExTier = 'forgotten' | 'almost' | 'remembered';
type ExBuckets = Record<ExTier, Word[]>;
const EMPTY_BUCKETS: ExBuckets = { forgotten: [], almost: [], remembered: [] };

// Keep both lists in sync with ALLOWED_MODELS in api/_gemini.ts — the proxy rejects
// anything not on it. Free-tier limits decide the split: the Flash models allow only
// 20 requests a day each, so they are kept for exercises, where quality matters most.
const FALLBACK_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.7-flash",
  "gemma-4-26b-a4b-it",
];

// Short lookups (dictionary, phrases, CEFR). Measured on the dictionary prompt:
// 3.5 Flash Lite 1.2-2s, 3.1 Flash Lite 4.5-10s (500/day each), Gemma 26B ~4s
// with reasoning off (14,400/day, 16K tokens/min).
const FAST_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemma-4-26b-a4b-it",
];

// Suggested phrases get saved and memorized, so grammar beats speed here. On the hardest
// test word ("pourrais") Gemma 26B made 0 errors in 4 phrases, 3.5 Flash Lite made 3
// ("on pourrais", "si je pourrais"...). Loaded separately, after the translation shows.
const PHRASE_MODELS = [
  "gemma-4-26b-a4b-it",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];

// CEFR helpers — levels come from the AI, so anything outside A1..C2 is treated as unknown
function toCefr(v: unknown): CefrLevel | undefined {
  const s = String(v ?? '').trim().toUpperCase();
  return (CEFR_LEVELS as string[]).includes(s) ? (s as CefrLevel) : undefined;
}
// Level of each French word or phrase, in the same order; undefined where the AI gave nothing usable.
// Numbered list: the AI answers by number, so a respelled word can't break the mapping.
async function classifyCefr(items: string[]): Promise<(CefrLevel | undefined)[]> {
  const list = items.map((t, idx) => `${idx + 1}. ${t}`).join('\n');
  const response = await generateWithFallback({
    contents: `Tu es un expert du CECRL (Cadre européen commun de référence pour les langues).
Pour chaque mot ou expression français ci-dessous, donne le niveau auquel un apprenant le rencontre typiquement : A1, A2, B1, B2, C1 ou C2.
Critères : fréquence d'usage et difficulté. Vocabulaire quotidien de base = A1/A2 ; abstrait ou soutenu = B2+ ; rare, littéraire ou idiomatique = C1/C2.
Pour une expression, juge l'expression entière, pas seulement son mot principal.

${list}

Réponds UNIQUEMENT avec un JSON brut, sans markdown, une entrée par numéro :
{"levels":[{"n":1,"level":"A1"},{"n":2,"level":"B2"}]}`,
    config: {}
  }, { fast: true, hedgeAfterMs: 8000 });
  const result = JSON.parse(extractJson(response) || '{}');
  const out: (CefrLevel | undefined)[] = items.map(() => undefined);
  if (Array.isArray(result.levels)) {
    for (const item of result.levels) {
      const n = Number(item?.n);
      const lv = toCefr(item?.level);
      if (Number.isInteger(n) && n >= 1 && n <= items.length && lv) out[n - 1] = lv;
    }
  }
  return out;
}

// "si" + conditional ("si je pourrais", "s'il voudrait") is a classic error the lite models keep
// making even when the prompt forbids it — so such suggestions are dropped here instead.
const SI_CONDITIONAL = /(?:^|\s)(?:si\s+|s')(?:(?:je|tu|il|ils|elle|elles|on|nous|vous)\s+|j')(?:(?:ne|le|la|les|me|te|se|lui|leur|y|en)\s+|[nlmts]')*\S*(?:rais|rait|rions|riez|raient)\b/i;

// Models sometimes write "null" or "none" as text instead of leaving a field empty,
// which then shows up on the card as "Infinitif: null".
function aiText(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^(null|none|undefined|n\/a|-)$/i.test(s) ? '' : s;
}

function parseCollocations(raw: unknown): Collocation[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c: any) => c && typeof c.phrase === 'string' && c.phrase.trim() && typeof c.translation === 'string')
    .map((c: any) => ({ phrase: c.phrase.trim(), translation: c.translation.trim(), cefr: toCefr(c.cefr) }))
    .filter(c => !SI_CONDITIONAL.test(c.phrase.replace(/’/g, "'")));
}

// A looked-up word is held back this long before entering the base: if the learner
// picks one of its phrases instead, the bare word is never saved.
const DRAFT_DELAY_MS = 30 * 1000;
const DRAFT_STORAGE_KEY = 'francabulaire_dict_draft';
interface DictDraft {
  word: Word;
  query: string;
  deadline: number;
  state: 'pending' | 'skipped' | 'saved';
  owner: string; // uid or 'local' — never commit someone else's draft after an account switch
}

// Unknown level sorts after C2, so already-classified words come first
function cefrRank(w: Word): number {
  return w.cefr ? CEFR_LEVELS.indexOf(w.cefr) : CEFR_LEVELS.length;
}
const CEFR_BADGE: Record<CefrLevel, string> = {
  A1: 'bg-emerald-100 text-emerald-700',
  A2: 'bg-teal-100 text-teal-700',
  B1: 'bg-sky-100 text-sky-700',
  B2: 'bg-indigo-100 text-indigo-700',
  C1: 'bg-violet-100 text-violet-700',
  C2: 'bg-fuchsia-100 text-fuchsia-700',
};

// Edit distance with an early exit once it exceeds `max` — used to spot near-duplicate words
function levenshtein(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// Key-order-independent JSON: Firestore does not preserve field order and drops undefined,
// so a plain JSON.stringify comparison would flag identical data as "different".
function stableStringify(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v)
      .filter(k => v[k] !== undefined)
      .sort()
      .map(k => JSON.stringify(k) + ':' + stableStringify(v[k]))
      .join(',') + '}';
  }
  return JSON.stringify(v);
}

function geminiErrorCode(err: any): number | null {
  try { return JSON.parse(err?.message)?.error?.code ?? null; } catch { return null; }
}
// 404 means the model was retired for this project — keep going,
// otherwise one dead entry kills the rest of the chain.
const RETRYABLE_CODES = new Set([404, 429, 500, 503]);

interface GenerateOptions {
  /** Start the next model in parallel if the current one hasn't answered by then. */
  hedgeAfterMs?: number;
  /** Short lookup: use FAST_MODELS and skip hidden reasoning, which only adds latency. */
  fast?: boolean;
  /** Override the model order (still honours `fast` for reasoning settings). */
  models?: string[];
}

// How to switch reasoning off, per model — each family takes a different setting and
// rejects the others with a 400. The Flash Lite models don't reason, so they get nothing.
// Gemma otherwise spends ~1,900 tokens (~40s) reasoning for a ~160-token answer.
const NO_THINKING: Record<string, object> = {
  "gemini-3.5-flash": { thinkingBudget: 0 },
  "gemini-3.7-flash": { thinkingBudget: 0 },
  "gemma-4-26b-a4b-it": { thinkingLevel: "minimal" },
};

/**
 * Tries the models in order, but never waits on a single one for long: an overloaded
 * model can sit on a request for 90s+ before answering 503. After `hedgeAfterMs` the next
 * model is started alongside it, and the first valid answer wins (the rest are aborted).
 * A retryable failure moves on immediately, as before.
 */
function generateWithFallback(params: any, opts: GenerateOptions = {}): Promise<any> {
  const hedgeAfterMs = opts.hedgeAfterMs ?? 15000;
  const models = opts.models ?? (opts.fast ? FAST_MODELS : FALLBACK_MODELS);

  const attempt = async (model: string, signal: AbortSignal) => {
    const thinkingConfig = opts.fast ? NO_THINKING[model] : undefined;
    const noThinking = !!thinkingConfig;
    const tuned = noThinking
      ? { ...params, config: { ...(params.config ?? {}), thinkingConfig } }
      : params;
    try {
      return await generateContent({ ...tuned, model }, signal);
    } catch (err) {
      // A model that doesn't accept the setting still deserves a plain try
      if (noThinking && !signal.aborted && geminiErrorCode(err) === 400) {
        return generateContent({ ...params, model }, signal);
      }
      throw err;
    }
  };

  return new Promise((resolve, reject) => {
    const controllers: AbortController[] = [];
    let next = 0;
    let pending = 0;
    let settled = false;
    let stopLaunching = false;
    let lastError: any;
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (done: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedgeTimer);
      controllers.forEach(c => c.abort());
      done();
    };

    const launch = () => {
      clearTimeout(hedgeTimer);
      if (settled) return;
      if (stopLaunching || next >= models.length) {
        // Nothing left to start: fail only once every running attempt has failed too
        if (pending === 0) finish(() => reject(lastError));
        return;
      }
      const model = models[next++];
      const ctrl = new AbortController();
      controllers.push(ctrl);
      pending++;
      hedgeTimer = setTimeout(launch, hedgeAfterMs);
      attempt(model, ctrl.signal).then(
        res => { pending--; finish(() => resolve(res)); },
        err => {
          pending--;
          if (settled) return;
          lastError = err;
          // Other errors (bad request, no network) won't be fixed by another model
          if (!RETRYABLE_CODES.has(geminiErrorCode(err) as number)) stopLaunching = true;
          launch();
        }
      );
    };

    launch();
  });
}

function extractJson(response: any): string {
  const parts = response?.candidates?.[0]?.content?.parts;
  let text = '';
  if (parts) {
    text = parts.filter((p: any) => !p.thought).map((p: any) => p.text || '').join('');
  }
  if (!text) text = response?.text || '';
  // Strip markdown code blocks
  const match = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (match) return match[1].trim();
  // Extract first JSON object or array
  const jsonMatch = text.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  if (jsonMatch) return jsonMatch[1];
  return text;
}

export default function App() {
  // Refs declared at the very top so exercise functions can reliably access them
  const batchWrongWordIds = React.useRef<Set<string>>(new Set());
  // Cloud sync bookkeeping — prevents our own write echoes from reverting newer local grades
  const lastSyncedJson = React.useRef<string>('');
  const pendingSave = React.useRef(false);
  const saveSeq = React.useRef(0);
  const matchWrongWordIds = React.useRef<Set<string>>(new Set());
  // Which tier each in-flight word was pulled from, keyed by word id
  const currentExerciseBatchTiers = React.useRef<Record<string, ExTier>>({});
  const matchPoolTiers = React.useRef<Record<string, ExTier>>({});
  // Words already shown in the CURRENT single-word session — a wrong answer requeues the word
  // in its bucket, but it must not reappear within the same session
  const sessionSeenIds = React.useRef<Set<string>>(new Set());

  // Pages live in the URL hash, so the browser's back button and bookmarks work
  const [page, setPage] = useState<Page>(pageFromHash);
  const go = useCallback((p: Page) => {
    if (pageFromHash() !== p) window.location.hash = p;
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);
  useEffect(() => {
    const sync = () => {
      const p = pageFromHash();
      setPage(p);
      window.scrollTo(0, 0);
      // Leaving the library clears its search, as closing the old window did
      if (p !== 'anthologie') { setWordListSearchQuery(''); setShowDuplicates(false); }
    };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  // Cmd/Ctrl + K: straight to the dictionary, from anywhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      go('dictionnaire');
      setTimeout(() => (document.getElementById('fr_word_input') as HTMLInputElement | null)?.select(), 80);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  const [user, setUser] = useState<User | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [words, setWords] = useState<Word[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [showAccents, setShowAccents] = useState(false);
  const [targetLanguage, setTargetLanguage] = useState(() => localStorage.getItem('target_language') || 'Russe');
  const [isTranslatingLibrary, setIsTranslatingLibrary] = useState(false);
  const [isTranslationPromptOpen, setIsTranslationPromptOpen] = useState(false);
  const [pendingTargetLang, setPendingTargetLang] = useState<string | null>(null);

  const languages = [
    { id: 'Russe', name: 'Russe', flag: '🇷🇺', aiName: 'Russian' },
    { id: 'Anglais', name: 'Anglais', flag: '🇬🇧', aiName: 'English' },
    { id: 'Espagnol', name: 'Espagnol', flag: '🇪🇸', aiName: 'Spanish' },
    { id: 'Allemand', name: 'Allemand', flag: '🇩🇪', aiName: 'German' },
    { id: 'Italien', name: 'Italien', flag: '🇮🇹', aiName: 'Italian' },
  ];

  const currentLangObj = languages.find(l => l.id === targetLanguage) || languages[0];

  const installGuideContent = {
    Russe: {
      title: "Установить Francabulaire",
      subtitle: "Как добавить иконку на экран",
      androidTitle: "На Android (Chrome)",
      androidDesc: <>Нажмите на <span className="font-bold">3 точки</span> в углу, затем на <span className="font-bold">"Установить приложение"</span>.</>,
      iosTitle: "На iPhone (Safari)",
      iosDesc: <>Нажмите кнопку <span className="font-bold">"Поделиться"</span> (квадрат со стрелкой), затем <span className="font-bold">"На экран Домой"</span>.</>,
      desktopTitle: "На ПК (Chrome)",
      desktopDesc: <>Нажмите иконку <span className="font-bold">"Установить"</span> в адресной строке.</>,
      button: "ПОНЯТНО"
    },
    Anglais: {
      title: "Install Francabulaire",
      subtitle: "How to add the icon to your screen",
      androidTitle: "On Android (Chrome)",
      androidDesc: <>Tap the <span className="font-bold">3 dots</span> icon, then tap <span className="font-bold">"Install app"</span>.</>,
      iosTitle: "On iPhone (Safari)",
      iosDesc: <>Tap the <span className="font-bold">"Share"</span> button, then <span className="font-bold">"Add to Home Screen"</span>.</>,
      desktopTitle: "On PC (Chrome)",
      desktopDesc: <>Click the <span className="font-bold">"Install"</span> icon in the address bar.</>,
      button: "GOT IT"
    }
  };

  const currentGuide = (installGuideContent as any)[targetLanguage] || installGuideContent.Russe;

  const generateStoryExercise = async () => {
    if (isStoryLoading) return; // guard against double click
    setIsStoryLoading(true);
    setExerciseFeedback(null);
    setUserAnswers([]);
    setWordHintIndex(null);
    batchWrongWordIds.current.clear();

    try {

      // Merge newly-eligible words + return any previous unfinished batch to its tier — commit immediately (safe, non-destructive)
      let buckets = getOrBuildBuckets();
      if (currentExerciseBatch.length > 0) {
        const merged: ExBuckets = { forgotten: [...buckets.forgotten], almost: [...buckets.almost], remembered: [...buckets.remembered] };
        [...currentExerciseBatch].reverse().forEach(w => {
          const tier = currentExerciseBatchTiers.current[w.id] || 'almost';
          merged[tier] = [w, ...merged[tier]];
        });
        buckets = merged;
        setExerciseBuckets(buckets);
        setCurrentExerciseBatch([]);
        currentExerciseBatchTiers.current = {};
      }

      // Pull 5 words locally; only commit the removal once generation succeeds
      const { picked, rest } = pullFromBuckets(buckets, 5, { order: HARD_ORDER });
      if (picked.length < 5) {
        alert("Il vous faut au moins 5 mots révisés en mode cartes pour générer un exercice. Révisez d'abord quelques mots !");
        setIsStoryLoading(false);
        return;
      }
      const selectedWords = picked.map(p => p.word);
      const selectedTiers: Record<string, ExTier> = Object.fromEntries(picked.map(p => [p.word.id, p.tier]));

      const wordListStr = selectedWords.map(w => w.word).join(', ');

      const response = await generateWithFallback({
        contents: `Tu es un professeur de français NATIF et rigoureux. Pour chaque mot de la liste, écris UNE phrase simple et naturelle en français (niveau A2-B1) où ce mot est manquant et doit être deviné grâce au contexte.

Les phrases sont INDÉPENDANTES les unes des autres — pas besoin de les relier en histoire.
Chaque phrase doit rendre le mot manquant ÉVIDENT par le contexte (situation claire, synonyme, antonyme, explication).

Mots : ${wordListStr}

GRAMMAIRE — la phrase complète (le trou rempli par le mot exact) doit être PARFAITEMENT correcte :
- Vérifie l'élision : "l'" seulement devant voyelle ou h muet ; sinon "le"/"la" (ex : "le logea", PAS "l' logea").
- Accorde les articles, déterminants, adjectifs et participes avec le genre et le nombre du mot caché.
- Conjugue correctement les verbes ; respecte les prépositions.
- Relis chaque phrase comme si le trou était déjà rempli : elle doit sonner naturelle pour un francophone natif.
- Garde le mot caché à sa forme EXACTE telle qu'elle apparaît dans la liste (ne le décline pas, ne le conjugue pas).

Retourne UNIQUEMENT un objet JSON (sans markdown) :
{
  "title": "Complétez les phrases",
  "sentences": ["Première phrase avec {{0}}.", "Deuxième phrase avec {{1}}.", "Troisième phrase avec {{2}}."],
  "gaps": ["mot0", "mot1", "mot2"]
}

Règles importantes :
- Le marqueur {{N}} correspond exactement à gaps[N]
- Une seule phrase par mot, une seule lacune par phrase
- Le contexte autour du trou doit clairement indiquer quel mot manque
- Les phrases ne doivent PAS être liées entre elles
- Chaque phrase est un élément séparé du tableau "sentences"`,
        config: {}
      });

      const raw = extractJson(response) || '{}';
      let result: any;
      try {
        result = JSON.parse(raw);
      } catch {
        // Repair common AI JSON issues: raw newlines inside strings, trailing commas
        const repaired = raw
          .replace(/"(?:[^"\\]|\\.)*"/g, (m) => m.replace(/\r/g, '').replace(/\n/g, '\\n'))
          .replace(/,\s*([}\]])/g, '$1');
        try { result = JSON.parse(repaired); } catch { result = {}; }
      }

      // Support both formats: "sentences" array (preferred) or legacy "story" string
      const story = Array.isArray(result.sentences) && result.sentences.length > 0
        ? result.sentences.join('\n')
        : result.story;

      if (story && Array.isArray(result.gaps) && result.gaps.length > 0) {
        // Consume the buckets only now that generation succeeded
        setExerciseBuckets(rest);
        setCurrentExerciseBatch(selectedWords);
        currentExerciseBatchTiers.current = selectedTiers;
        setGeneratedStory({
          title: result.title || 'Complétez les phrases',
          story,
          gaps: result.gaps,
          shuffledGaps: [...result.gaps].sort(() => Math.random() - 0.5)
        });
        setUserAnswers(new Array(result.gaps.length).fill(''));
      } else {
        alert("La génération a échoué, réessayez.");
      }
    } catch (error) {
      console.error("Error generating story:", error);
      alert(describeGeminiError(error, "Erreur de génération. Vérifiez votre connexion et réessayez."));
    } finally {
      setIsStoryLoading(false);
    }
  };

  const translateLibrary = useCallback(async (newLang: string) => {
    const langObj = languages.find(l => l.id === newLang) || languages[0];
    const wordsToTranslate = words.filter(w => w.target_lang !== newLang);
    
    if (wordsToTranslate.length === 0) return;
    
    setIsTranslatingLibrary(true);
    try {

      
      // Process in small batches
      const batchSize = 10;
      const updatedWords = [...words];

      for (let i = 0; i < wordsToTranslate.length; i += batchSize) {
        const batch = wordsToTranslate.slice(i, i + batchSize);
        const wordList = batch.map(w => w.word).join(', ');

        const response = await generateWithFallback({
          contents: `Translate these French words/expressions to ${langObj.aiName}: ${wordList}.
          
          Guidelines:
          1. Return ONLY a JSON object where keys are original French words and values are translations in ${langObj.aiName}.
          2. Use accurate, context-aware translations.
          3. Do not include articles in translations unless necessary for grammar in ${langObj.aiName}.`,
          config: {
              responseMimeType: "application/json",
          }
        });

        const translations = JSON.parse(extractJson(response) || '{}');
        
        batch.forEach(w => {
          const idx = updatedWords.findIndex(uw => uw.id === w.id);
          // Case-insensitive match for keys if necessary
          const translationText = translations[w.word] || translations[w.word.toLowerCase()];
          
          if (idx !== -1 && translationText) {
            updatedWords[idx] = {
              ...updatedWords[idx],
              translation: translationText,
              target_lang: newLang
            };
          }
        });

        // Add a small delay between batches to avoid rate limits
        if (i + batchSize < wordsToTranslate.length) {
          await new Promise(resolve => setTimeout(resolve, 800));
        }
      }

      setWords(updatedWords);
    } catch (error) {
      console.error("Translation library error:", error);
      setError("Désolé, une erreur est survenue lors de la traduction de votre bibliothèque.");
    } finally {
      setIsTranslatingLibrary(false);
    }
  }, [words, languages]);

  const confirmLanguageChange = (newLang: string) => {
    if (words.length > 0) {
      setPendingTargetLang(newLang);
      setIsTranslationPromptOpen(true);
    } else {
      setTargetLanguage(newLang);
    }
  };

  useEffect(() => {
    localStorage.setItem('target_language', targetLanguage);
    lastFetchedQuery.current = '';
    // Exercise buckets hold words of the previous language — reset them
    setExerciseBuckets(EMPTY_BUCKETS);
    setCurrentExerciseBatch([]);
    currentExerciseBatchTiers.current = {};
    setGeneratedStory(null);
    setExerciseFeedback(null);
    setUserAnswers([]);
  }, [targetLanguage]);

  const speak = (text: string, rate = 0.85) => {
    if (!text) return;
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'fr-FR';
    utterance.rate = rate;

    // Pick best French voice: prefer Google/Microsoft online voices
    const voices = window.speechSynthesis.getVoices();
    const frVoices = voices.filter(v => v.lang.startsWith('fr'));
    const preferred = frVoices.find(v => /google|microsoft|thomas|amelie|alain|claire/i.test(v.name))
      || frVoices.find(v => v.localService === false) // online voice = better quality
      || frVoices[0];
    if (preferred) utterance.voice = preferred;

    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);

    // Voices may load async on first call
    if (voices.length === 0) {
      window.speechSynthesis.onvoiceschanged = () => {
        const v2 = window.speechSynthesis.getVoices();
        const fr2 = v2.filter(v => v.lang.startsWith('fr'));
        const best = fr2.find(v => /google|microsoft|thomas|amelie|alain|claire/i.test(v.name))
          || fr2.find(v => v.localService === false) || fr2[0];
        if (best) utterance.voice = best;
        window.speechSynthesis.speak(utterance);
      };
    } else {
      window.speechSynthesis.speak(utterance);
    }
  };
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  // Collocations for the word currently shown in the dictionary — learning in context.
  // Clicking one saves the PHRASE to the base instead of the bare word.
  const [isLoadingCollocations, setIsLoadingCollocations] = useState(false);
  // CEFR level detection for words already in the base
  const [isDetectingLevels, setIsDetectingLevels] = useState(false);
  const [levelProgress, setLevelProgress] = useState({ done: 0, total: 0 });
  // Duplicate finder view inside the word list
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [savedCollocations, setSavedCollocations] = useState<Set<string>>(new Set());
  // Freshly translated word waiting DRAFT_DELAY_MS before it is saved (survives a reload)
  const [dictDraft, setDictDraft] = useState<DictDraft | null>(() => {
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      const d = raw ? JSON.parse(raw) : null;
      return d && d.state === 'pending' && d.word?.id ? d : null;
    } catch { return null; }
  });
  const dictDraftRef = React.useRef<DictDraft | null>(dictDraft);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const pendingTranslations = React.useRef<Set<string>>(new Set());
  const lastFetchedQuery = React.useRef<string>('');

  const normalizeWord = (str: string) => 
    str.normalize("NFD")
       .replace(/[\u0300-\u036f]/g, "")
       .toLowerCase()
       .replace(/œ/g, "oe")
       .replace(/æ/g, "ae")
       .replace(/[’']/g, "'")
       .trim();
  
  const stripArticles = (str: string) => 
    str.replace(/^(le\s|la\s|les\s|l'|l’|un\s|une\s|des\s)/i, '').trim();

  // Identity of a word for duplicate checks: "Le chat", "chat" and "chât" are the same entry
  const dedupeKey = (str: string) => normalizeWord(stripArticles(str.trim()));
  
  const getWordWithArticle = (word: string, gender?: 'm' | 'f' | 'none', isPlural?: boolean) => {
    if (!gender || gender === 'none') return word;
    const trimmed = word.trim();
    const lower = trimmed.toLowerCase();
    // Don't add article to phrases (multiple words) or verb forms
    if (trimmed.includes(' ')) return word;
    const articles = ['le ', 'la ', 'les ', "l'", 'un ', 'une ', 'des '];
    if (articles.some(article => lower.startsWith(article))) return word;
    if (isPlural) return `les ${trimmed}`;
    const firstChar = lower[0];
    const isVowel = ['a', 'e', 'i', 'o', 'u', 'y', 'é', 'è', 'ê', 'ë', 'à', 'â', 'î', 'ï', 'ô', 'û', 'ù'].includes(firstChar);
    if (isVowel) return `l'${trimmed}`;
    return gender === 'm' ? `le ${trimmed}` : `la ${trimmed}`;
  };

  // Where a word stands on the interval ladder, in words the learner can act on.
  // review_count N means the word was last scheduled with REVIEW_INTERVALS[N-1] — that's the
  // interval it is currently living on (1 → 3 → 7 → 14 → 30 days → "Appris").
  const wordStage = (w: Word) => {
    if (!w.last_reviewed_at) {
      return { label: 'Jamais vu', cls: 'bg-slate-100 text-slate-500', title: "Ce mot n'a encore jamais été montré" };
    }
    if (w.status === 'mastered') {
      return { label: 'Appris', cls: 'bg-emerald-100 text-emerald-700', title: 'Toute l\'échelle parcourue — révisions d\'entretien espacées' };
    }
    const c = w.review_count ?? 0;
    if (c === 0) {
      return { label: 'Redémarré', cls: 'bg-red-100 text-red-600', title: 'Oublié — le mot est reparti au début de l\'échelle' };
    }
    const idx = Math.min(c, REVIEW_INTERVALS.length) - 1;
    const days = REVIEW_INTERVALS[idx];
    const palette = [
      'bg-red-100 text-red-600',
      'bg-orange-100 text-orange-600',
      'bg-amber-100 text-amber-700',
      'bg-lime-100 text-lime-700',
      'bg-emerald-100 text-emerald-600',
    ];
    return {
      label: `Palier ${days} j`,
      cls: palette[idx],
      title: `Révisé ${c} fois — intervalle actuel : ${days} jours`,
    };
  };

  // "revoir dans 3 j" / "en retard de 2 j" / "aujourd'hui"
  const nextReviewLabel = (w: Word) => {
    const DAY = 1000 * 60 * 60 * 24;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const diff = Math.round((w.next_review_at - startOfToday.getTime()) / DAY);
    if (diff < 0) return { text: `en retard de ${Math.abs(diff)} j`, cls: 'text-red-500' };
    if (diff === 0) return { text: "à revoir aujourd'hui", cls: 'text-indigo-500' };
    if (diff === 1) return { text: 'à revoir demain', cls: 'text-slate-400' };
    return { text: `à revoir dans ${diff} j`, cls: 'text-slate-400' };
  };

  const cleanExample = (example?: string) => {
    if (!example) return '';
    return example.split(' (')[0].trim();
  };

  const getExampleTranslation = (word: Word) => {
    if (word.exampleTranslation) return word.exampleTranslation;
    if (word.example && word.example.includes(' (')) {
      return word.example.split(' (')[1].replace(')', '').trim();
    }
    return '';
  };

  const [isReviewing, setIsReviewing] = useState(false);
  const [reviewPaused, setReviewPaused] = useState(false);
  // Extra cards the learner explicitly asked for beyond today's limit (resets on reload)
  const [bonusCards, setBonusCards] = useState(0);
  const [sessionQueue, setSessionQueue] = useState<Word[]>([]);
  // Ticks every minute so time-based queues (e.g. "forgotten, retry in 1h") refresh without a reload
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setClockTick(x => x + 1), 60000);
    return () => clearInterval(t);
  }, []);

  // Daily activity logs for streak & statistics (stored locally)
  const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const [activityLog, setActivityLog] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem('francab_activity') || '{}'); } catch { return {}; }
  });
  const [exerciseLog, setExerciseLog] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem('francab_activity_ex') || '{}'); } catch { return {}; }
  });
  const recordActivity = () => {
    const key = dayKey(new Date());
    setActivityLog(prev => {
      const next = { ...prev, [key]: (prev[key] || 0) + 1 };
      localStorage.setItem('francab_activity', JSON.stringify(next));
      return next;
    });
  };
  const recordExerciseActivity = (count = 1) => {
    const key = dayKey(new Date());
    setExerciseLog(prev => {
      const next = { ...prev, [key]: (prev[key] || 0) + count };
      localStorage.setItem('francab_activity_ex', JSON.stringify(next));
      return next;
    });
  };
  const streak = useMemo(() => {
    const active = (key: string) => (activityLog[key] || 0) > 0 || (exerciseLog[key] || 0) > 0;
    let s = 0;
    const d = new Date();
    if (!active(dayKey(d))) d.setDate(d.getDate() - 1); // streak survives if today not started yet
    while (active(dayKey(d))) { s++; d.setDate(d.getDate() - 1); }
    return s;
  }, [activityLog, exerciseLog]);
  const [forecastRange, setForecastRange] = useState<30 | 90 | 180 | 365>(90);
  const [currentReviewIndex, setCurrentReviewIndex] = useState(0);
  // Commit-before-reveal: the learner declares "I know / I don't know" BEFORE seeing the answer.
  // That click is also the grade, saved at once; the revealed card then only offers a correction.
  // `before` is the word as it was before this answer, so a correction replaces the grade instead
  // of stacking a second one on top of it.
  const [answers, setAnswers] = useState<Record<string, { before: Word; commit: 'known' | 'unknown'; grade: ReviewGrade }>>({});
  const [justMastered, setJustMastered] = useState<string | null>(null);
  
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [isTextExerciseModalOpen, setIsTextExerciseModalOpen] = useState(false);
  const [isMatchModalOpen, setIsMatchModalOpen] = useState(false);
  // Exercise words organized into 3 tiers (forgotten / almost / remembered), shared by all activities
  const [exerciseBuckets, setExerciseBuckets] = useState<ExBuckets>(EMPTY_BUCKETS);
  const [currentExerciseBatch, setCurrentExerciseBatch] = useState<Word[]>([]); // text-exercise's in-flight 5-word batch
  const exerciseQueueRestored = React.useRef(false);

  // Restore bucket positions from the previous session (stored as word ids per tier)
  useEffect(() => {
    if (!hasLoaded || exerciseQueueRestored.current) return;
    exerciseQueueRestored.current = true;
    try {
      const saved = JSON.parse(localStorage.getItem('francab_exercise_buckets') || 'null');
      if (saved && saved.lang === targetLanguage && saved.buckets) {
        const byId = new Map(words.map(w => [w.id, w]));
        const restoreTier = (ids: any): Word[] =>
          Array.isArray(ids) ? (ids.map((id: string) => byId.get(id)).filter(Boolean) as Word[]) : [];
        const restored: ExBuckets = {
          forgotten: restoreTier(saved.buckets.forgotten),
          almost: restoreTier(saved.buckets.almost),
          remembered: restoreTier(saved.buckets.remembered),
        };
        if (restored.forgotten.length + restored.almost.length + restored.remembered.length > 0) {
          setExerciseBuckets(restored);
        }
      }
    } catch { /* corrupt data — start fresh */ }
  }, [hasLoaded, words, targetLanguage]);

  // Persist bucket positions on every change (unfinished text-exercise batch words go to the front of their tier)
  useEffect(() => {
    if (!hasLoaded || !exerciseQueueRestored.current) return;
    const withBatch: ExBuckets = { forgotten: [...exerciseBuckets.forgotten], almost: [...exerciseBuckets.almost], remembered: [...exerciseBuckets.remembered] };
    [...currentExerciseBatch].reverse().forEach(w => {
      const tier = currentExerciseBatchTiers.current[w.id] || 'almost';
      withBatch[tier] = [w, ...withBatch[tier]];
    });
    localStorage.setItem('francab_exercise_buckets', JSON.stringify({
      lang: targetLanguage,
      buckets: {
        forgotten: withBatch.forgotten.map(w => w.id),
        almost: withBatch.almost.map(w => w.id),
        remembered: withBatch.remembered.map(w => w.id),
      },
    }));
  }, [exerciseBuckets, currentExerciseBatch, targetLanguage, hasLoaded]);
  const [wordListSearchQuery, setWordListSearchQuery] = useState('');
  const [isStoryLoading, setIsStoryLoading] = useState(false);
  const [generatedStory, setGeneratedStory] = useState<{
    title: string;
    story: string;
    gaps: string[];
    shuffledGaps: string[];
  } | null>(null);
  const [userAnswers, setUserAnswers] = useState<string[]>([]);
  const [exerciseFeedback, setExerciseFeedback] = useState<'success' | 'error' | null>(null);
  const [selectedGapIndex, setSelectedGapIndex] = useState<number | null>(null);
  const [wordHintIndex, setWordHintIndex] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editingWord, setEditingWord] = useState<Word | null>(null);

  // Match Game State
  const [matchPool, setMatchPool] = useState<Word[]>([]);
  const [matchedIds, setMatchedIds] = useState<Set<string>>(new Set());
  const [currentMatchWords, setCurrentMatchWords] = useState<Word[]>([]);
  const [shuffledTranslations, setShuffledTranslations] = useState<{id: string, text: string}[]>([]);
  const [selectedWordId, setSelectedWordId] = useState<string | null>(null);
  const [selectedTranslationId, setSelectedTranslationId] = useState<string | null>(null);
  const [successfullyMatched, setSuccessfullyMatched] = useState<string | null>(null);
  const [wrongMatch, setWrongMatch] = useState<{wordId: string, transId: string} | null>(null);
  const [isProcessingMatch, setIsProcessingMatch] = useState(false);

  // Reverse practice (translation → French) state
  const [isReverseModalOpen, setIsReverseModalOpen] = useState(false);
  const [reverseWord, setReverseWord] = useState<Word | null>(null);
  const [reverseTier, setReverseTier] = useState<ExTier | null>(null);
  const [reverseRevealed, setReverseRevealed] = useState(false);
  const [reverseSession, setReverseSession] = useState({ done: 0, correct: 0 });
  const [reverseSessionOver, setReverseSessionOver] = useState(false);
  const [reverseLimit, setReverseLimit] = useState(EXERCISE_SESSION_SIZE);

  // Quiz (word + 4 choices) state
  const [isQuizModalOpen, setIsQuizModalOpen] = useState(false);
  const [quizWord, setQuizWord] = useState<Word | null>(null);
  const [quizTier, setQuizTier] = useState<ExTier | null>(null);
  const [quizOptions, setQuizOptions] = useState<string[]>([]);
  const [quizSelected, setQuizSelected] = useState<string | null>(null);
  const [quizSession, setQuizSession] = useState({ done: 0, correct: 0 });
  const [quizSessionOver, setQuizSessionOver] = useState(false);

  // Typing activity: translation shown, type the French word
  const [isTypingModalOpen, setIsTypingModalOpen] = useState(false);
  const [typingWord, setTypingWord] = useState<Word | null>(null);
  const [typingTier, setTypingTier] = useState<ExTier | null>(null);
  const [typingInput, setTypingInput] = useState('');
  const [typingResult, setTypingResult] = useState<'correct' | 'wrong' | null>(null);
  const [typingSession, setTypingSession] = useState({ done: 0, correct: 0 });
  const [typingSessionOver, setTypingSessionOver] = useState(false);
  const [typingLimit, setTypingLimit] = useState(EXERCISE_SESSION_SIZE);

  // Compose activity: write your own sentence with the word, AI checks it
  const [isComposeModalOpen, setIsComposeModalOpen] = useState(false);
  const [composeWord, setComposeWord] = useState<Word | null>(null);
  const [composeTier, setComposeTier] = useState<ExTier | null>(null);
  const [composeInput, setComposeInput] = useState('');
  const [composeChecking, setComposeChecking] = useState(false);
  const [composeFeedback, setComposeFeedback] = useState<{ wordOk: boolean; corrected: string; feedback: string } | null>(null);
  const [composeSession, setComposeSession] = useState({ done: 0, correct: 0 });
  const [composeSessionOver, setComposeSessionOver] = useState(false);
  const [composeLimit, setComposeLimit] = useState(COMPOSE_SESSION_SIZE);

  // Combo session: chains all 6 activities —
  // Rappel actif (10) → Relier les mots (15) → Quiz (15) → Écrivez le mot (5) → Phrases (5) → Composez (5) = 55 words
  type ComboPhase = 'reverse' | 'match' | 'quiz' | 'typing' | 'text' | 'compose';
  const [comboMode, setComboMode] = useState<ComboPhase | null>(null);
  const [comboResults, setComboResults] = useState<Record<ComboPhase, { correct: number; total: number }>>({
    reverse: { correct: 0, total: 0 },
    match: { correct: 0, total: 0 },
    quiz: { correct: 0, total: 0 },
    typing: { correct: 0, total: 0 },
    text: { correct: 0, total: 0 },
    compose: { correct: 0, total: 0 },
  });
  const [isComboSummaryOpen, setIsComboSummaryOpen] = useState(false);

  // Exercise words are eligible once reviewed at least once in flashcards, for the current language
  const buildExerciseEligible = useCallback(() => {
    return words.filter(w => {
      const matchesLang = targetLanguage === 'Russe'
        ? (!w.target_lang || w.target_lang === 'Russe')
        : (w.target_lang === targetLanguage);
      return matchesLang && w.word && w.translation && !!w.last_reviewed_at;
    });
  }, [words, targetLanguage]);

  // Split eligible words into 3 tiers by their last flashcard grade.
  // Within a tier: today's words first, then weaker (lower review_count) words first.
  // Ungraded words (reviewed but never explicitly graded — legacy data) default into "almost".
  const partitionIntoBuckets = (eligible: Word[]): ExBuckets => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayTs = startOfToday.getTime();
    const byRecency = (a: Word, b: Word) => {
      const ta = a.last_reviewed_at && a.last_reviewed_at >= todayTs ? 0 : 1;
      const tb = b.last_reviewed_at && b.last_reviewed_at >= todayTs ? 0 : 1;
      if (ta !== tb) return ta - tb;
      return (a.review_count ?? 0) - (b.review_count ?? 0);
    };
    return {
      forgotten: eligible.filter(w => w.last_grade === 'forgotten').sort(byRecency),
      almost: eligible.filter(w => w.last_grade !== 'forgotten' && w.last_grade !== 'remembered').sort(byRecency),
      remembered: eligible.filter(w => w.last_grade === 'remembered').sort(byRecency),
    };
  };

  // Merge newly-eligible words (reviewed since the buckets were last built) into their tier's end.
  // Buckets are otherwise left untouched — in-session promotions must persist across activities.
  const getOrBuildBuckets = (): ExBuckets => {
    const eligible = buildExerciseEligible();
    const total = exerciseBuckets.forgotten.length + exerciseBuckets.almost.length + exerciseBuckets.remembered.length;
    let buckets: ExBuckets;
    if (total === 0) {
      buckets = partitionIntoBuckets(eligible);
    } else {
      const known = new Set([
        ...exerciseBuckets.forgotten.map(w => w.id),
        ...exerciseBuckets.almost.map(w => w.id),
        ...exerciseBuckets.remembered.map(w => w.id),
      ]);
      const fresh = eligible.filter(w => !known.has(w.id));
      if (fresh.length === 0) {
        buckets = exerciseBuckets;
      } else {
        const seeded = partitionIntoBuckets(fresh);
        buckets = {
          forgotten: [...exerciseBuckets.forgotten, ...seeded.forgotten],
          almost: [...exerciseBuckets.almost, ...seeded.almost],
          remembered: [...exerciseBuckets.remembered, ...seeded.remembered],
        };
      }
    }
    setExerciseBuckets(buckets);
    return buckets;
  };

  // Tier orders by activity difficulty:
  // easy activities (reverse, match, quiz) drill weak words first;
  // hard/production activities (typing, phrases, compose) challenge well-known words first.
  const EASY_ORDER: ExTier[] = ['forgotten', 'almost', 'remembered'];
  const HARD_ORDER: ExTier[] = ['remembered', 'almost', 'forgotten'];

  // Pure pull following the given tier order, skipping excluded (already seen this session) words.
  // If buckets run out mid-pull, rebuilds a fresh cycle from all eligible words.
  const pullFromBuckets = (
    buckets: ExBuckets,
    n: number,
    opts?: { order?: ExTier[]; exclude?: Set<string> }
  ): { picked: Array<{ word: Word; tier: ExTier }>; rest: ExBuckets } => {
    const order = opts?.order ?? EASY_ORDER;
    const exclude = opts?.exclude;
    const rest: ExBuckets = { forgotten: [...buckets.forgotten], almost: [...buckets.almost], remembered: [...buckets.remembered] };
    const picked: Array<{ word: Word; tier: ExTier }> = [];
    const takePass = () => {
      for (const key of order) {
        while (picked.length < n) {
          const idx = exclude ? rest[key].findIndex(w => !exclude.has(w.id)) : (rest[key].length > 0 ? 0 : -1);
          if (idx === -1) break;
          picked.push({ word: rest[key][idx], tier: key });
          rest[key].splice(idx, 1);
        }
        if (picked.length >= n) break;
      }
    };
    takePass();
    if (picked.length < n) {
      const remaining = rest.forgotten.length + rest.almost.length + rest.remembered.length;
      if (remaining === 0) {
        // Whole cycle exhausted: reseed from all eligible words (except ones already in hand)
        const eligible = buildExerciseEligible();
        const pickedIds = new Set(picked.map(p => p.word.id));
        const fresh = eligible.filter(w => !pickedIds.has(w.id) && !exclude?.has(w.id));
        if (fresh.length > 0) {
          const seeded = partitionIntoBuckets(fresh);
          rest.forgotten = seeded.forgotten;
          rest.almost = seeded.almost;
          rest.remembered = seeded.remembered;
          takePass();
        }
      }
    }
    return { picked, rest };
  };

  const pullWords = (n: number, order?: ExTier[]): Array<{ word: Word; tier: ExTier }> => {
    const buckets = getOrBuildBuckets();
    const { picked, rest } = pullFromBuckets(buckets, n, { order, exclude: sessionSeenIds.current });
    picked.forEach(p => sessionSeenIds.current.add(p.word.id));
    setExerciseBuckets(rest);
    return picked;
  };

  // Resolve one word's answer in any activity:
  // - correct → promotes one tier (forgotten→almost→remembered); remembered+correct is done for this cycle,
  //   so a word answered right simply stops coming back
  // - wrong → forgotten/almost repeat within their own tier (the reinforcement loop:
  //   keep failing it and it keeps coming back); remembered demotes to almost
  //
  // Scheduling: activities are the ONLY objective signal, so this is where the card ladder is corrected.
  // A wrong answer brakes the word (review tomorrow, one level down, mastered → learning) — without this
  // nothing could stop a poorly-known word from marching to mastered on the fixed ladder.
  // A correct answer advances the ladder only in production activities (`objective: true` — typing the
  // word, composing a sentence); recognition (quiz, matching) stays label-only, since a 1-in-4 guess
  // must not earn progress.
  const resolveExerciseAnswer = (word: Word, tier: ExTier, wasCorrect: boolean, objective = false) => {
    setExerciseBuckets(prev => {
      if (wasCorrect) {
        if (tier === 'forgotten') return { ...prev, almost: [...prev.almost, word] };
        if (tier === 'almost') return { ...prev, remembered: [...prev.remembered, word] };
        return prev; // remembered + correct: fully cleared this cycle
      }
      if (tier === 'remembered') return { ...prev, almost: [...prev.almost, word] };
      return { ...prev, [tier]: [...prev[tier], word] };
    });

    // Objectively verified success = real retrieval → advance the ladder like a flashcard "Retenu"
    if (wasCorrect && objective) {
      setWords(prev => prev.map(w => (w.id === word.id ? applyGrade(w, 'remembered') : w)));
      return;
    }

    const newGrade: ReviewGrade | null = wasCorrect
      ? (tier === 'forgotten' ? 'almost' : tier === 'almost' ? 'remembered' : null)
      : (tier === 'remembered' ? 'almost' : tier);
    if (!newGrade) return;

    setWords(prev => prev.map(w => {
      if (w.id !== word.id) return w;
      if (wasCorrect) {
        return { ...w, last_grade: newGrade }; // label only — recognition doesn't accelerate scheduling
      }
      const DAY = 1000 * 60 * 60 * 24;
      return {
        ...w,
        next_review_at: Math.min(w.next_review_at, Date.now() + DAY),
        review_count: lapsedStep(w.review_count ?? 0),
        status: w.status === 'mastered' ? 'learning' as const : w.status,
        last_grade: newGrade,
      };
    }));
  };

  const startMatchGame = useCallback(() => {
    const buckets = getOrBuildBuckets();
    const total = buckets.forgotten.length + buckets.almost.length + buckets.remembered.length;
    if (total < 5) {
      alert("Il faut au moins 5 mots révisés en mode cartes pour jouer. Révisez d'abord quelques mots !");
      return;
    }
    const { picked, rest } = pullFromBuckets(buckets, EXERCISE_SESSION_SIZE);
    setExerciseBuckets(rest);

    const pool = picked.map(p => p.word);
    matchPoolTiers.current = Object.fromEntries(picked.map(p => [p.word.id, p.tier]));

    matchWrongWordIds.current = new Set();

    setMatchPool(pool);
    setMatchedIds(new Set());

    const initialWords = pool.slice(0, 5);
    setCurrentMatchWords([...initialWords].sort(() => Math.random() - 0.5));

    const initialTranslations = initialWords.map(w => ({ id: w.id, text: w.translation })).sort(() => Math.random() - 0.5);
    setShuffledTranslations(initialTranslations);

    setSelectedWordId(null);
    setSelectedTranslationId(null);
    setSuccessfullyMatched(null);
    setWrongMatch(null);
    setIsMatchModalOpen(true);
  }, [exerciseBuckets, words, targetLanguage]);

  const openTextExercise = () => {
    getOrBuildBuckets();
    setIsTextExerciseModalOpen(true);
  };

  // ===== Reverse practice: translation shown, recall the French word =====
  // Sessions are capped at EXERCISE_SESSION_SIZE words; each new session pulls
  // the NEXT words from the shared buckets (already-seen words never repeat within a cycle).

  const startReversePractice = (limit?: unknown) => {
    const sessionSize = typeof limit === 'number' ? limit : EXERCISE_SESSION_SIZE;
    sessionSeenIds.current = new Set();
    const [pulled] = pullWords(1);
    if (!pulled) { alert("Révisez d'abord quelques mots en mode cartes !"); return; }
    setReverseLimit(sessionSize);
    setReverseWord(pulled.word);
    setReverseTier(pulled.tier);
    setReverseRevealed(false);
    setReverseSession({ done: 0, correct: 0 });
    setReverseSessionOver(false);
    setIsReverseModalOpen(true);
  };

  const nextReverseWord = (wasCorrect: boolean) => {
    const next = { done: reverseSession.done + 1, correct: reverseSession.correct + (wasCorrect ? 1 : 0) };
    setReverseSession(next);
    if (next.done >= reverseLimit) {
      setReverseSessionOver(true);
      setReverseWord(null);
      setReverseTier(null);
      return;
    }
    const [pulled] = pullWords(1);
    if (!pulled) { setReverseSessionOver(true); setReverseWord(null); setReverseTier(null); return; }
    setReverseWord(pulled.word);
    setReverseTier(pulled.tier);
    setReverseRevealed(false);
  };

  // ===== Quiz: French word + 4 translation options of the same part of speech =====

  // Part-of-speech heuristic from stored data: verbs carry an infinitive, nouns a gender
  const posOf = (w: Word): 'verb' | 'noun' | 'other' =>
    (w.infinitive && w.infinitive.trim()) ? 'verb'
      : (w.gender === 'm' || w.gender === 'f') ? 'noun'
      : 'other';

  const buildQuizOptions = (target: Word): string[] => {
    const ml = (w: Word) => targetLanguage === 'Russe'
      ? (!w.target_lang || w.target_lang === 'Russe')
      : w.target_lang === targetLanguage;
    const pool = words.filter(w =>
      w.id !== target.id && ml(w) && w.translation &&
      normalizeWord(w.translation) !== normalizeWord(target.translation)
    );
    // Same part of speech first, so options are not trivially distinguishable
    const samePos = pool.filter(w => posOf(w) === posOf(target)).sort(() => Math.random() - 0.5);
    const others = pool.filter(w => posOf(w) !== posOf(target)).sort(() => Math.random() - 0.5);

    const distractors: string[] = [];
    const seen = new Set([normalizeWord(target.translation)]);
    for (const src of [...samePos, ...others]) {
      const key = normalizeWord(src.translation);
      if (seen.has(key)) continue;
      seen.add(key);
      distractors.push(src.translation);
      if (distractors.length === 3) break;
    }
    if (distractors.length < 3) return [];
    return [target.translation, ...distractors].sort(() => Math.random() - 0.5);
  };

  // AI invents 3 plausible wrong translations of the SAME part of speech and form
  const generateQuizDistractors = async (target: Word): Promise<string[] | null> => {
    try {
      const response = await generateWithFallback({
        contents: `Tu prépares un quiz de vocabulaire français.
Mot français : "${target.word}"
Traduction correcte en ${currentLangObj.aiName} : "${target.translation}"

Invente 3 traductions FAUSSES mais plausibles en ${currentLangObj.aiName} :
- STRICTEMENT la même partie du discours et la même forme grammaticale que la traduction correcte (verbe conjugué → verbes conjugués à la même personne et au même temps ; nom → noms ; adjectif → adjectifs ; expression/phrase → expressions similaires)
- sens clairement différent de la traduction correcte (pas de synonymes !)
- longueur et registre similaires, pour que la bonne réponse ne soit pas évidente

Réponds UNIQUEMENT avec un JSON brut, sans markdown : {"options":["...","...","..."]}`,
        config: {}
      });
      const result = JSON.parse(extractJson(response) || '{}');
      if (Array.isArray(result.options)) {
        const seen = new Set([normalizeWord(target.translation)]);
        const opts = result.options
          .filter((o: any) => typeof o === 'string' && o.trim())
          .filter((o: string) => {
            const k = normalizeWord(o);
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          })
          .slice(0, 3);
        if (opts.length === 3) return opts;
      }
      return null;
    } catch {
      return null;
    }
  };

  const prepareQuizQuestion = async (w: Word, tier: ExTier) => {
    setQuizWord(w);
    setQuizTier(tier);
    setQuizOptions([]); // empty = loading state
    setQuizSelected(null);
    const aiOpts = await generateQuizDistractors(w);
    const opts = aiOpts
      ? [w.translation, ...aiOpts].sort(() => Math.random() - 0.5)
      : buildQuizOptions(w); // offline/quota fallback from the base
    if (opts.length < 4) {
      setExerciseBuckets(prev => ({ ...prev, [tier]: [w, ...prev[tier]] }));
      alert("Impossible de préparer la question. Réessayez.");
      setIsQuizModalOpen(false);
      setQuizWord(null);
      setQuizTier(null);
      return;
    }
    setQuizOptions(opts);
  };

  const startQuizGame = () => {
    sessionSeenIds.current = new Set();
    const [pulled] = pullWords(1);
    if (!pulled) { alert("Révisez d'abord quelques mots en mode cartes !"); return; }
    setQuizSession({ done: 0, correct: 0 });
    setQuizSessionOver(false);
    setIsQuizModalOpen(true);
    prepareQuizQuestion(pulled.word, pulled.tier);
  };

  // Called after the user answers the current question, with whether it was correct
  const advanceQuiz = (wasCorrect: boolean) => {
    const next = { done: quizSession.done + 1, correct: quizSession.correct + (wasCorrect ? 1 : 0) };
    setQuizSession(next);
    if (next.done >= EXERCISE_SESSION_SIZE) {
      setQuizSessionOver(true);
      setQuizWord(null);
      setQuizTier(null);
      return;
    }
    const [pulled] = pullWords(1);
    if (!pulled) { setQuizSessionOver(true); setQuizWord(null); setQuizTier(null); return; }
    prepareQuizQuestion(pulled.word, pulled.tier);
  };

  // ===== Typing activity: translation shown, type the French word (production practice) =====

  const startTypingActivity = (limit?: unknown) => {
    const sessionSize = typeof limit === 'number' ? limit : EXERCISE_SESSION_SIZE;
    sessionSeenIds.current = new Set();
    const [pulled] = pullWords(1, HARD_ORDER);
    if (!pulled) { alert("Révisez d'abord quelques mots en mode cartes !"); return; }
    setTypingLimit(sessionSize);
    setTypingWord(pulled.word);
    setTypingTier(pulled.tier);
    setTypingInput('');
    setTypingResult(null);
    setTypingSession({ done: 0, correct: 0 });
    setTypingSessionOver(false);
    setIsTypingModalOpen(true);
  };

  const checkTypingAnswer = () => {
    if (!typingWord || typingResult !== null || !typingInput.trim()) return;
    const norm = (s: string) => normalizeWord(stripArticles(s));
    const ok = norm(typingInput) === norm(typingWord.word);
    setTypingResult(ok ? 'correct' : 'wrong');
    if (typingTier) resolveExerciseAnswer(typingWord, typingTier, ok, true); // typed = objectively verified
    recordExerciseActivity();
    speak(typingWord.word);
    if (ok) setTimeout(() => nextTypingWord(true), 1200);
  };

  const nextTypingWord = (wasCorrect: boolean) => {
    const next = { done: typingSession.done + 1, correct: typingSession.correct + (wasCorrect ? 1 : 0) };
    setTypingSession(next);
    if (next.done >= typingLimit) {
      setTypingSessionOver(true);
      setTypingWord(null);
      setTypingTier(null);
      return;
    }
    const [pulled] = pullWords(1, HARD_ORDER);
    if (!pulled) { setTypingSessionOver(true); setTypingWord(null); setTypingTier(null); return; }
    setTypingWord(pulled.word);
    setTypingTier(pulled.tier);
    setTypingInput('');
    setTypingResult(null);
  };

  // ===== Compose activity: write your own sentence with the word, AI verifies usage =====

  const startComposeActivity = (limit?: unknown) => {
    const sessionSize = typeof limit === 'number' ? limit : COMPOSE_SESSION_SIZE;
    sessionSeenIds.current = new Set();
    const [pulled] = pullWords(1, HARD_ORDER);
    if (!pulled) { alert("Révisez d'abord quelques mots en mode cartes !"); return; }
    setComposeLimit(sessionSize);
    setComposeWord(pulled.word);
    setComposeTier(pulled.tier);
    setComposeInput('');
    setComposeFeedback(null);
    setComposeSession({ done: 0, correct: 0 });
    setComposeSessionOver(false);
    setIsComposeModalOpen(true);
  };

  // Skip the current word: it goes back to the END of its tier, so it returns in a later cycle,
  // and it stays out of THIS session (sessionSeenIds already holds it). Skips don't count as answers.
  const skipComposeWord = () => {
    if (!composeWord || !composeTier || composeChecking || composeFeedback) return;
    const skipped = composeWord;
    const tier = composeTier;
    setExerciseBuckets(prev => ({ ...prev, [tier]: [...prev[tier], skipped] }));

    const [pulled] = pullWords(1, HARD_ORDER);
    if (!pulled) { setComposeSessionOver(true); setComposeWord(null); setComposeTier(null); return; }
    setComposeWord(pulled.word);
    setComposeTier(pulled.tier);
    setComposeInput('');
    setComposeFeedback(null);
  };

  const checkComposeSentence = async () => {
    if (!composeWord || composeChecking || composeFeedback || composeInput.trim().length < 3) return;
    setComposeChecking(true);
    try {
      const response = await generateWithFallback({
        contents: `Tu es un professeur de français bienveillant. L'apprenant étudie le mot "${composeWord.word}" (traduction : "${composeWord.translation}").
Il a écrit cette phrase pour s'entraîner : "${composeInput.trim()}"

Évalue :
1. "wordOk" : le mot "${composeWord.word}" (ou sa forme conjuguée/accordée) est-il présent ET utilisé avec le bon sens dans la phrase ?
2. "corrected" : la phrase corrigée (orthographe, grammaire, naturel). Si la phrase est déjà parfaite, recopie-la telle quelle.
3. "feedback" : 1-2 phrases d'explication en ${currentLangObj.aiName} — ce qui est bien et ce qu'il faut corriger.

Réponds UNIQUEMENT avec un JSON brut, sans markdown :
{"wordOk": true, "corrected": "...", "feedback": "..."}`,
        config: {}
      });
      const result = JSON.parse(extractJson(response) || '{}');
      if (typeof result.wordOk !== 'boolean') throw new Error('bad response');
      setComposeFeedback({
        wordOk: result.wordOk,
        corrected: result.corrected || composeInput.trim(),
        feedback: result.feedback || '',
      });
      if (composeTier) resolveExerciseAnswer(composeWord, composeTier, result.wordOk, true); // AI-verified production
      recordExerciseActivity();
    } catch (e) {
      console.error('Compose check error:', e);
      alert(describeGeminiError(e, "Erreur de vérification. Réessayez."));
    } finally {
      setComposeChecking(false);
    }
  };

  const nextComposeWord = () => {
    const wasCorrect = !!composeFeedback?.wordOk;
    const next = { done: composeSession.done + 1, correct: composeSession.correct + (wasCorrect ? 1 : 0) };
    setComposeSession(next);
    if (next.done >= composeLimit) {
      setComposeSessionOver(true);
      setComposeWord(null);
      setComposeTier(null);
      return;
    }
    const [pulled] = pullWords(1, HARD_ORDER);
    if (!pulled) { setComposeSessionOver(true); setComposeWord(null); setComposeTier(null); return; }
    setComposeWord(pulled.word);
    setComposeTier(pulled.tier);
    setComposeInput('');
    setComposeFeedback(null);
  };

  // ===== Combo session: runs all 4 activities back-to-back on the same 50-word batch =====

  const startComboSession = () => {
    const buckets = getOrBuildBuckets();
    const total = buckets.forgotten.length + buckets.almost.length + buckets.remembered.length;
    if (total < 5) {
      alert("Révisez d'abord quelques mots en mode cartes !");
      return;
    }
    setComboResults({
      reverse: { correct: 0, total: 0 },
      match: { correct: 0, total: 0 },
      quiz: { correct: 0, total: 0 },
      typing: { correct: 0, total: 0 },
      text: { correct: 0, total: 0 },
      compose: { correct: 0, total: 0 },
    });
    setComboMode('reverse');
    startReversePractice(10);
  };

  // Called when the user bails out of the combo sequence via any modal's close button
  const cancelCombo = () => setComboMode(null);


  useEffect(() => {
    if (selectedWordId && selectedTranslationId && !isProcessingMatch) {
      if (selectedWordId === selectedTranslationId) {
        // MATCH!
        setIsProcessingMatch(true);
        const matchedId = selectedWordId;
        setSuccessfullyMatched(matchedId);

        setTimeout(() => {
          recordExerciseActivity();
          // Resolve this word now: correct if it was never mismatched during this game
          const wordObj = matchPool.find(w => w.id === matchedId);
          const tier = matchPoolTiers.current[matchedId];
          if (wordObj && tier) {
            resolveExerciseAnswer(wordObj, tier, !matchWrongWordIds.current.has(matchedId));
          }

          setMatchedIds(prev => {
            const next = new Set(prev);
            next.add(matchedId);
            return next;
          });
          
          // Update words and shuffle
          setCurrentMatchWords(prev => {
            const nextWords = prev.filter(w => w.id !== matchedId);
            
            const remainingPool = matchPool.filter(w => {
              const inMatched = matchedIds.has(w.id) || w.id === matchedId;
              const inCurrent = prev.some(p => p.id === w.id);
              return !inMatched && !inCurrent;
            });

            if (remainingPool.length > 0) {
              nextWords.push(remainingPool[0]);
            }
            
            // SHUFFLE the whole set to create the "reshuffle" effect
            return [...nextWords].sort(() => Math.random() - 0.5);
          });

          setShuffledTranslations(prev => {
            const nextTrans = prev.filter(t => t.id !== matchedId);
            
            // We need to find which word was just added to currentMatchWords to add its translation here
            // But since we are shuffling, we can just sync it with the NEW pool of words
            // To be safe and simple, let's just find the IDs that ARE in currentMatchWords (after match)
            // and add the one that's missing from translations
            
            const currentIds = currentMatchWords.filter(w => w.id !== matchedId).map(w => w.id);
            const remainingPool = matchPool.filter(w => {
              const inMatched = matchedIds.has(w.id) || w.id === matchedId;
              const inCurrent = currentIds.includes(w.id);
              return !inMatched && !inCurrent;
            });

            if (remainingPool.length > 0) {
              const newWord = remainingPool[0];
              nextTrans.push({ id: newWord.id, text: newWord.translation });
            }
            
            // SHUFFLE translations too
            return [...nextTrans].sort(() => Math.random() - 0.5);
          });

          setSelectedWordId(null);
          setSelectedTranslationId(null);
          setSuccessfullyMatched(null);
          setIsProcessingMatch(false);
        }, 1500); 
      } else {
        // WRONG — remember this word had a mismatch; it affects grading once it's finally matched
        matchWrongWordIds.current.add(selectedWordId);
        setIsProcessingMatch(true);
        setWrongMatch({ wordId: selectedWordId, transId: selectedTranslationId });
        setTimeout(() => {
          setWrongMatch(null);
          setSelectedWordId(null);
          setSelectedTranslationId(null);
          setIsProcessingMatch(false);
        }, 800);
      }
    }
  }, [selectedWordId, selectedTranslationId, matchPool, matchedIds, isProcessingMatch, currentMatchWords]);

  const wordToDelete = useMemo(() => words.find(w => w.id === deletingId), [words, deletingId]);

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingWord) return;
    setWords(prev => prev.map(w => w.id === editingWord.id ? editingWord : w));
    // Show the new text on the card too, keeping its place on the ladder (it decides the card's direction)
    setSessionQueue(prev => prev.map(w => (w.id === editingWord.id ? { ...editingWord, review_count: w.review_count, status: w.status } : w)));
    setEditingWord(null);
  };

  // Handle PWA Install Prompt
  useEffect(() => {
    const handler = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleDeleteWord = (id: string, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    setDeletingId(id);
  };

  const handleHardReset = async () => {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const registration of registrations) {
        await registration.unregister();
      }
    }
    
    if ('caches' in window) {
      const cacheNames = await caches.keys();
      for (const name of cacheNames) {
        await caches.delete(name);
      }
    }
    
    window.location.reload();
  };

  const handleInstallClick = async () => {
    console.log('Install button clicked. Prompt available:', !!deferredPrompt);
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        console.log('User response to install prompt:', outcome);
        if (outcome === 'accepted') {
          setDeferredPrompt(null);
        }
      } catch (err) {
        console.error('Installation error:', err);
        setIsInstallModalOpen(true);
      }
    } else {
      console.log('No prompt available, opening manual guide');
      setIsInstallModalOpen(true);
    }
  };

  // Handle Auth State
  useEffect(() => {
    if (!auth) {
      setIsAuthLoading(false);
      return;
    }
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setIsAuthLoading(false);
      setHasLoaded(false);
    });
    return () => unsubscribe();
  }, []);

  // Load words (Firestore or LocalStorage)
  useEffect(() => {
    if (isAuthLoading) return;

    if (user && db) {
      // Sync with Firestore
      setIsSyncing(true);
      const userDocRef = doc(db, 'users', user.uid);
      
      // Initial load
      getDoc(userDocRef).then((docSnap) => {
        if (docSnap.exists()) {
          const loaded = docSnap.data().words || [];
          lastSyncedJson.current = stableStringify(loaded);
          setWords(loaded);
          setSyncError(null);
        }
        setHasLoaded(true);
        setIsSyncing(false);
      }).catch(err => {
        console.error("Initial load error:", err);
        if (err.message?.includes('permission-denied')) {
          setSyncError("Доступ к базе данных заблокирован правилами Firebase. Пожалуйста, обновите вкладку 'Rules' в консоли.");
        } else {
          setSyncError(`Ошибка загрузки: ${err.message}`);
        }
        setHasLoaded(true);
        setIsSyncing(false);
      });

      // Listen for remote changes
      const unsubscribe = onSnapshot(userDocRef, (docSnap) => {
        // Our own write, echoed back before the server confirms it
        if (docSnap.metadata.hasPendingWrites) return;
        if (!docSnap.exists()) return;
        const remoteWords = docSnap.data().words || [];
        const remoteJson = stableStringify(remoteWords);
        // Echo of what we last saved — local state may already be newer, keep it
        if (remoteJson === lastSyncedJson.current) return;
        // Local grades not yet flushed: they win, and will be written shortly.
        // (Applying remote here is exactly what used to bring reviewed cards back.)
        if (pendingSave.current) return;
        // A genuine change from another device/tab
        lastSyncedJson.current = remoteJson;
        setWords(remoteWords);
        setSyncError(null);
      }, (err) => {
        console.error("Snapshot error:", err);
        if (err.message?.includes('permission-denied')) {
          setSyncError("Доступ заблокирован (Permission Denied). Проверьте правила Firestore.");
        }
      });
      return () => unsubscribe();
    } else {
      // Fallback to LocalStorage
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        try {
          setWords(JSON.parse(saved));
        } catch (e) {
          console.error("Failed to parse words", e);
        }
      }
      setHasLoaded(true);
    }
  }, [user, isAuthLoading]);

  // Save words (Firestore or LocalStorage)
  useEffect(() => {
    if (isAuthLoading || !hasLoaded) return;

    const sanitizeForFirestore = (data: any): any => {
      if (Array.isArray(data)) {
        return data.map(sanitizeForFirestore);
      } else if (data !== null && typeof data === 'object') {
        const sanitized: any = {};
        for (const [key, value] of Object.entries(data)) {
          if (value !== undefined) {
            sanitized[key] = sanitizeForFirestore(value);
          }
        }
        return sanitized;
      }
      return data;
    };

    if (user && db) {
      const json = stableStringify(words);
      if (json === lastSyncedJson.current) {
        // Nothing new to write (e.g. we just applied a remote change). Any earlier timer was
        // cleared by the effect cleanup, so nothing is pending anymore.
        saveSeq.current++;
        pendingSave.current = false;
        return;
      }

      // Debounce: batch rapid changes (e.g. grading cards) into one write
      const seq = ++saveSeq.current;
      pendingSave.current = true;
      const timer = setTimeout(async () => {
        try {
          const userDocRef = doc(db, 'users', user.uid);
          const sanitizedWords = sanitizeForFirestore(words);
          await setDoc(userDocRef, { words: sanitizedWords }, { merge: true });
          lastSyncedJson.current = json;
        } catch (e) {
          console.error("Error saving to Firestore:", e);
        } finally {
          // Only the latest scheduled save may clear the flag
          if (seq === saveSeq.current) pendingSave.current = false;
        }
      }, 1500);
      return () => clearTimeout(timer);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(words));
    }
  }, [words, user, isAuthLoading]);

  const handleLogin = async () => {
    if (!auth) {
      setError("Firebase n'est pas configuré. Veuillez vérifier vos clés API.");
      return;
    }
    setIsLoggingIn(true);
    setError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      console.error("Login failed:", error);
      if (error.code === 'auth/popup-blocked') {
        setError("Le pop-up de connexion a été bloqué par votre navigateur. Veuillez autoriser les pop-ups.");
      } else if (error.code === 'auth/unauthorized-domain') {
        setError("Ce domaine n'est pas autorisé dans Firebase. Ajoutez-le dans 'Authorized domains'.");
      } else {
        setError(`Échec de la connexion: ${error.message || "Veuillez réessayer."}`);
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (!auth) return;
    try {
      await signOut(auth);
      setWords([]); // Clear words on logout
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  // Daily review queue with a single shared limit:
  // - max DAILY_REVIEW_LIMIT cards per day (retries + scheduled reviews + new words all share it)
  // - of which max DAILY_NEW_LIMIT brand-new words
  // - ORDER: most-overdue first. A word due 5 days ago is on the edge of being lost and
  //   must come before everything else; new words enter ONLY when the review backlog fits today.
  const { reviewQueue, overdueCount, heldBackCount } = useMemo(() => {
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayTs = startOfToday.getTime();

    const matchesLang = (w: Word) => targetLanguage === 'Russe'
      ? (!w.target_lang || w.target_lang === 'Russe')
      : (w.target_lang === targetLanguage);

    // Mastered words are included too: they get rare maintenance reviews when due
    const due = words.filter(w => matchesLang(w) && w.next_review_at <= now);

    // Most overdue first — the closer a word is to being forgotten, the sooner it must appear
    const byOverdue = (a: Word, b: Word) => a.next_review_at - b.next_review_at;

    // Same-day retries ("forgotten" earlier today, due again in 1h) — highest priority
    const retries = due.filter(w => w.last_reviewed_at && w.last_reviewed_at >= todayTs).sort(byOverdue);
    // Seen words due for a scheduled review, most overdue first
    const seenDue = due.filter(w => w.last_reviewed_at && w.last_reviewed_at < todayTs).sort(byOverdue);
    // Brand-new words never shown before: easiest CEFR level first (A1 → C2, unknown last),
    // then oldest added first. Reviews are NOT reordered by level — they must stay
    // most-overdue-first, or words slip past their interval and get forgotten.
    const newWords = due
      .filter(w => !w.last_reviewed_at)
      .sort((a, b) => (cefrRank(a) - cefrRank(b)) || (a.created_at - b.created_at));

    const reviewedToday = words.filter(w => matchesLang(w) && w.last_reviewed_at && w.last_reviewed_at >= todayTs).length;
    const newIntroducedToday = words.filter(w => matchesLang(w) && w.first_reviewed_at && w.first_reviewed_at >= todayTs).length;

    // bonusCards = extra cards the learner explicitly requested beyond today's limit
    let budget = Math.max(0, DAILY_REVIEW_LIMIT + bonusCards - reviewedToday);

    const queue: Word[] = [];

    // Retries first, within the shared budget
    const retryTake = retries.slice(0, budget);
    queue.push(...retryTake);
    budget -= retryTake.length;

    // Then scheduled reviews of previously seen words
    const seenTake = seenDue.slice(0, budget);
    queue.push(...seenTake);
    budget -= seenTake.length;

    // New words enter only when the whole review backlog fits in today's budget
    const newBudget = Math.min(budget, Math.max(0, DAILY_NEW_LIMIT + bonusCards - newIntroducedToday));
    const newTake = newWords.slice(0, newBudget);
    queue.push(...newTake);

    // Review debt: due REVIEWS that did NOT fit into today's limit (drives the ⏰ indicator)
    const debt = (retries.length - retryTake.length) + (seenDue.length - seenTake.length);
    // Everything due but held back — how many more cards "continue anyway" could still show
    const heldBack = debt + (newWords.length - newTake.length);

    return { reviewQueue: queue, overdueCount: debt, heldBackCount: heldBack };
  }, [words, isReviewing, targetLanguage, clockTick, bonusCards]);

  const currentWord = sessionQueue[currentReviewIndex];

  const dailyStats = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const timestamp = startOfToday.getTime();

    const reviewedToday = words.filter(w => {
      const matchesLang = targetLanguage === 'Russe'
        ? (!w.target_lang || w.target_lang === 'Russe')
        : (w.target_lang === targetLanguage);
      return matchesLang && w.last_reviewed_at && w.last_reviewed_at >= timestamp;
    }).length;
    // Total target = the daily limit, but never less than what's actually available today
    // (reviewed today + what's still queued). Capped at DAILY_REVIEW_LIMIT so it reads "X / 50".
    const totalToday = Math.min(DAILY_REVIEW_LIMIT, reviewedToday + reviewQueue.length);
    // Bonus cards can push the day past its target: the bar stops at full
    const progress = totalToday > 0 ? Math.min(100, (reviewedToday / totalToday) * 100) : 0;

    return { reviewedToday, totalToday, progress };
  }, [words, reviewQueue, targetLanguage]);


  // Where every word sits on the interval ladder, and a day-by-day forecast of the workload ahead.
  // Both are derived from the words themselves (review_count / next_review_at), so they are accurate
  // from day one and automatically reflect skipped days — a missed day just grows the backlog.
  const progressStats = useMemo(() => {
    const DAY = 1000 * 60 * 60 * 24;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const t0 = todayStart.getTime();

    const langWords = words.filter(w => targetLanguage === 'Russe'
      ? (!w.target_lang || w.target_lang === 'Russe')
      : w.target_lang === targetLanguage);

    // Ladder stage = the interval the word is currently waiting out.
    // review_count N means it was last scheduled with REVIEW_INTERVALS[N-1].
    const stageOf = (w: Word): number => {
      if (!w.last_reviewed_at) return -1;                    // never seen
      const c = w.review_count ?? 0;
      if (c === 0) return 0;                                  // reset by errors → back to 1 day
      if (c >= REVIEW_INTERVALS.length + 1) return REVIEW_INTERVALS.length; // mastered / maintenance
      return c - 1;                                           // 0→1j, 1→3j, 2→7j, 3→14j, 4→30j
    };

    const stages = [
      { label: 'Nouveau', days: null as number | null, color: 'bg-slate-300', count: 0 },
      ...REVIEW_INTERVALS.map(d => ({ label: `${d} j`, days: d, color: '', count: 0 })),
      { label: 'Appris', days: null as number | null, color: 'bg-emerald-500', count: 0 },
    ];
    const ladderColors = ['bg-red-400', 'bg-orange-400', 'bg-amber-400', 'bg-lime-400', 'bg-emerald-400'];
    REVIEW_INTERVALS.forEach((_, i) => { stages[i + 1].color = ladderColors[i]; });

    langWords.forEach(w => {
      const s = stageOf(w);
      stages[s + 1].count += 1;
    });

    const seenCount = langWords.filter(w => !!w.last_reviewed_at).length;
    const unseenCount = langWords.length - seenCount;

    // Forward simulation: replay the real daily rules (50/day, 15 new/day, most-overdue first),
    // assuming every review succeeds — the optimistic bound on how long the queue takes to clear.
    type Sim = { next: number; count: number; seen: boolean; mastered: boolean };
    const sim: Sim[] = langWords.map(w => ({
      next: w.next_review_at,
      count: w.review_count ?? 0,
      seen: !!w.last_reviewed_at,
      mastered: w.status === 'mastered',
    }));

    const HORIZON = 365;
    const forecast: { ts: number; load: number; backlog: number; seen: number; mastered: number }[] = [];
    let allSeenDayIdx: number | null = null;
    let allMasteredDayIdx: number | null = null;

    let seenNow = sim.filter(s => s.seen).length;
    let masteredNow = sim.filter(s => s.mastered).length;

    for (let d = 0; d < HORIZON; d++) {
      const dayEnd = t0 + (d + 1) * DAY - 1;
      const due = sim.filter(s => s.next <= dayEnd).sort((a, b) => a.next - b.next);
      const seenDue = due.filter(s => s.seen);
      const newDue = due.filter(s => !s.seen);

      let budget = DAILY_REVIEW_LIMIT;
      const takeSeen = seenDue.slice(0, budget);
      budget -= takeSeen.length;
      const takeNew = newDue.slice(0, Math.min(budget, DAILY_NEW_LIMIT));

      [...takeSeen, ...takeNew].forEach(s => {
        if (!s.seen) { s.seen = true; seenNow += 1; }
        // A word is mastered once it survives the whole ladder (5 successful reviews)
        if (!s.mastered && s.count >= REVIEW_INTERVALS.length) { s.mastered = true; masteredNow += 1; }
        const interval = s.count < REVIEW_INTERVALS.length
          ? REVIEW_INTERVALS[s.count]
          : Math.min(365, 30 * Math.pow(2, s.count - (REVIEW_INTERVALS.length - 1)));
        s.next = t0 + d * DAY + interval * DAY;
        s.count += 1;
      });

      const load = takeSeen.length + takeNew.length;
      const backlog = due.length - load;
      forecast.push({ ts: t0 + d * DAY, load, backlog, seen: seenNow, mastered: masteredNow });

      if (allSeenDayIdx === null && seenNow >= langWords.length) allSeenDayIdx = d;
      if (allMasteredDayIdx === null && masteredNow >= langWords.length) allMasteredDayIdx = d;
    }

    return {
      total: langWords.length,
      seenCount,
      unseenCount,
      stages,
      forecast,
      allSeenDayIdx,
      allMasteredDayIdx,
      horizon: HORIZON,
    };
    // Keyed on the calendar day, not on clockTick: a full-year simulation must not re-run every minute
  }, [words, targetLanguage, dayKey(new Date())]);

  const startReview = () => {
    setSessionQueue([...reviewQueue]);
    setCurrentReviewIndex(0);
    setAnswers({});
    setIsReviewing(true);
  };

  const stopReview = (pausedByUser = false) => {
    setIsReviewing(false);
    setSessionQueue([]);
    setCurrentReviewIndex(0);
    setAnswers({});
    setReviewPaused(pausedByUser);
  };

  const searchResult = useMemo(() => {
    if (!searchQuery) return null;
    const q = searchQuery.trim().toLowerCase();
    const normalizedQuery = normalizeWord(q);
    const normalizedQueryNoArticle = normalizeWord(stripArticles(q));
    
    // Check if words exist
    if (words.length === 0) return null;

    // 1. First try exact normalized match on French word WITH current language
    const directMatch = words.find(w => 
      normalizeWord(w.word) === normalizedQuery && 
      (w.target_lang === targetLanguage || (!w.target_lang && targetLanguage === 'Russe'))
    );
    if (directMatch) return directMatch;

    // 2. Try match on translation (Current language word). Compare whole meanings,
    //    ignoring case and accents (ё = е): "кот" must not open the entry for "который".
    const meanings = (t: string) => t
      .split(/[,;/]/)
      .map(part => normalizeWord(part.replace(/\([^)]*\)/g, '')))
      .filter(Boolean);
    const langMatch = words.find(w =>
      meanings(w.translation).includes(normalizedQuery) &&
      (w.target_lang === targetLanguage || (!w.target_lang && targetLanguage === 'Russe'))
    );
    if (langMatch) return langMatch;

    // 3. Try match ignoring articles
    const matchNoArticle = words.find(w => normalizeWord(stripArticles(w.word)) === normalizedQueryNoArticle && (w.target_lang === targetLanguage || (!w.target_lang && targetLanguage === 'Russe')));
    if (matchNoArticle) return matchNoArticle;

    return null;
  }, [searchQuery, words, targetLanguage]);

  // What the dictionary shows: a word from the base, or the one just translated and not saved yet
  const draftForQuery = dictDraft && normalizeWord(dictDraft.query) === normalizeWord(searchQuery.trim())
    ? dictDraft : null;
  const shownResult: Word | null = searchResult
    ?? (draftForQuery?.state === 'saved'
      ? words.find(w => w.id === draftForQuery.word.id) ?? null
      : draftForQuery?.word ?? null);
  const shownDraft = shownResult && draftForQuery && draftForQuery.state !== 'saved'
    && shownResult.id === draftForQuery.word.id ? draftForQuery : null;

  // Fetch translation and save automatically
  const fetchTranslation = useCallback(async (query: string) => {
    const trimmedQuery = query.trim().toLowerCase();
    const normalizedQuery = normalizeWord(trimmedQuery);

    if (!trimmedQuery || trimmedQuery.length < 2) return;
    if (lastFetchedQuery.current === trimmedQuery) return;

    lastFetchedQuery.current = trimmedQuery;
    setIsSearching(true);
    setError(null);
    setSuggestions([]);

    // A slow/overloaded service must NOT be reported as "word not found" — that sends the
    // learner hunting for a dictionary problem that doesn't exist.
    let timedOut = false;
    let retryWith: string | undefined;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      setIsSearching(false);
      setError(`Le service de traduction est surchargé. Réessayez — le mot "${trimmedQuery}" n'est probablement pas en cause.`);
    }, 30000);

    try {

      // Detect script: Cyrillic → user is typing in their native language → translate TO French
      const hasCyrillic = /[Ѐ-ӿ]/.test(query.trim());
      const prompt = hasCyrillic
        ? `The user typed "${query.trim()}" in ${currentLangObj.aiName} (Cyrillic script).
Translate this ${currentLangObj.aiName} word or phrase into French.
Return ONLY a raw JSON object, no markdown, no extra text:
{"frenchWord":"the French translation","translation":"${query.trim()}","gender":"m/f/none","isPlural":false,"infinitive":"","infinitiveTranslation":"","example":"short French sentence using the word","exampleTranslation":"translation of example in ${currentLangObj.aiName}","found":true,"suggestions":[],"cefr":"A1|A2|B1|B2|C1|C2 — level of the French word"}`
        : `Translate the word or phrase "${trimmedQuery}" between French and ${currentLangObj.aiName}.
If it's French, translate to ${currentLangObj.aiName}. If it's ${currentLangObj.aiName}, translate to French.

Translation rule:
- For a SINGLE word: give a short accurate translation (1-4 words).
- For a PHRASE or SENTENCE: translate the WHOLE phrase completely — never just one word from it.

Part of speech:
- If "frenchWord" is a VERB (any form, conjugated or already infinitive), ALWAYS fill "infinitive" with its infinitive form. If the word is already the infinitive, set "infinitive" to the SAME word (do not leave it empty).
- Always fill "infinitiveTranslation" too when "infinitive" is set.
- If "frenchWord" is NOT a verb, leave "infinitive" and "infinitiveTranslation" empty.

CEFR level:
- Set "cefr" to the CEFR level (A1, A2, B1, B2, C1 or C2) at which a French learner typically meets this word or phrase.
- Judge the French side, by frequency and difficulty: everyday basics = A1/A2, abstract or formal = B2+, rare/literary/idiomatic = C1/C2.

Capitalization and accents NEVER make a word "not found": "etre", "Ecole", "francais", "deja", "a cote" are the same as "être", "école", "français", "déjà", "à côté". Silently restore the correct spelling (accents, lowercase unless it is a proper noun) in "frenchWord" and set found:true.
Only a real misspelling (wrong, missing or extra letters) of a French word gets found:false with 2-3 correct French spelling suggestions in "suggestions".
If valid, translate it. Output ONLY a raw JSON object, no markdown, no extra text:
{"frenchWord":"...","translation":"complete accurate translation in ${currentLangObj.aiName}","gender":"m/f/none","isPlural":false,"infinitive":"","infinitiveTranslation":"","example":"short French sentence","exampleTranslation":"translation in ${currentLangObj.aiName}","found":true,"suggestions":[],"cefr":"B1"}`;

      const response = await generateWithFallback({
        contents: prompt,
        config: {}
      }, { fast: true, hedgeAfterMs: 3000 });
      const result = JSON.parse(extractJson(response) || '{}');

      // A late but valid answer is better than a stale timeout message — accept it and clear the error
      if (timedOut && result.found && result.frenchWord && result.translation) {
        setError(null);
      } else if (timedOut) {
        return; // late AND unusable — keep the timeout message
      }

      if (result.found && result.frenchWord && result.translation) {
        const finalWord = result.frenchWord;


        const newWord: Word = {
          id: crypto.randomUUID(),
          word: finalWord,
          translation: result.translation,
          target_lang: targetLanguage,
          gender: result.gender as any,
          isPlural: result.isPlural,
          infinitive: aiText(result.infinitive),
          infinitiveTranslation: aiText(result.infinitiveTranslation),
          example: aiText(result.example),
          exampleTranslation: aiText(result.exampleTranslation),
          tags: 'Auto-added',
          created_at: Date.now(),
          next_review_at: Date.now() + NEW_WORD_FIRST_DELAY, // learning step: first review in ~10 min
          status: 'new',
          review_count: 0,
          cefr: toCefr(result.cefr)
        };

        // Already in the base: refresh that entry. Otherwise hold the new word back —
        // if the learner picks one of its phrases, the bare word never enters the base.
        if (!words.some(w => dedupeKey(w.word) === dedupeKey(finalWord))) {
          stageDraft(newWord, trimmedQuery);
        } else setWords(prev => {
          const existingIdx = prev.findIndex(w => dedupeKey(w.word) === dedupeKey(finalWord));
          if (existingIdx !== -1) {
            // Update existing word with new language translation
            const updated = [...prev];
            updated[existingIdx] = {
              ...updated[existingIdx],
              translation: result.translation,
              target_lang: targetLanguage,
              // preserve status if possible or reset if it's a completely different language logic
              // let's keep progress for now as per user's "just option to choose another language"
              gender: result.gender as any || updated[existingIdx].gender,
              isPlural: result.isPlural ?? updated[existingIdx].isPlural,
              infinitive: aiText(result.infinitive) || updated[existingIdx].infinitive,
              infinitiveTranslation: aiText(result.infinitiveTranslation) || updated[existingIdx].infinitiveTranslation,
              example: aiText(result.example) || updated[existingIdx].example,
              exampleTranslation: aiText(result.exampleTranslation) || updated[existingIdx].exampleTranslation,
              cefr: toCefr(result.cefr) ?? updated[existingIdx].cefr,
            };
            return updated;
          }
          return prev;
        });
        
        if (result.suggestions && result.suggestions.length > 0) {
          setSuggestions(result.suggestions);
        }
      } else if (result.found === false && Array.isArray(result.suggestions)
        && result.suggestions.some((sug: unknown) => typeof sug === 'string' && normalizeWord(sug) === normalizedQuery)) {
        // Only the accents or capitals differed ("etre" → "être") — that is not a typo: look it up directly
        retryWith = result.suggestions.find((sug: unknown) => typeof sug === 'string' && normalizeWord(sug) === normalizedQuery);
      } else if (result.found === false && Array.isArray(result.suggestions) && result.suggestions.length > 0) {
        setSuggestions(result.suggestions);
        setError(`Le mot "${trimmedQuery}" n'a pas été trouvé. Vouliez-vous dire :`);
      } else {
        // Answer came back but unusable (missing fields, or found:false with no suggestions).
        // Say so instead of leaving the screen silently stuck.
        lastFetchedQuery.current = ''; // allow an immediate retry of the same word
        setError(`Réponse incomplète du service pour "${trimmedQuery}". Réessayez.`);
      }
    } catch (err: any) {
      console.error("Translation error:", err);
      const raw = String(err?.message || '');
      const code = (() => { try { return JSON.parse(raw)?.error?.code; } catch { return null; } })();
      lastFetchedQuery.current = ''; // a failed call must not block retrying the same word
      setError(
        code === 429 ? "Quota de traduction épuisé pour aujourd'hui. Réessayez plus tard."
        : code === 503 || code === 500 ? "Le service de traduction est momentanément surchargé. Réessayez."
        : `Erreur: ${err.message || 'Erreur inconnue'}`
      );
    } finally {
      clearTimeout(timeoutId);
      setIsSearching(false);
    }
    if (retryWith) fetchTranslation(retryWith);
  }, [targetLanguage, currentLangObj.aiName, words, normalizeWord, user]);

  const triggerSearch = useCallback(() => {
    if (searchQuery.trim().length >= 2 && !shownResult) {
      fetchTranslation(searchQuery);
    }
  }, [searchQuery, shownResult, fetchTranslation]);

  // Load (or extend) the list of collocations for the word currently shown in the dictionary
  // `silent`: started automatically after a lookup — a failure just leaves the retry button
  const fetchCollocations = async (word: Word, silent = false) => {
    if (isLoadingCollocations) return;
    setIsLoadingCollocations(true);
    try {
      const already = (word.collocations ?? []).map(c => c.phrase);
      const response = await generateWithFallback({
        contents: `Donne 4 expressions françaises COURANTES construites autour du mot "${word.word}" (${word.translation}).

Règles :
- 2 à 5 mots par expression, courtes et vraiment usuelles (ce qu'un natif dit réellement).
- Le mot "${word.word}" (ou sa forme fléchie/conjuguée) doit figurer dans chaque expression.
- Pas de phrase complète, pas de ponctuation finale.
- Chaque expression doit être du français correct, tel qu'un natif l'écrirait : jamais « si » + conditionnel (« si je pouvais », pas « si je pourrais »), inversion correcte (« pourriez-vous »), pas de combinaison contradictoire ou vide (« pas encore déjà »).
${already.length > 0 ? `- N'utilise AUCUNE de ces expressions déjà proposées : ${already.join(' ; ')}` : ''}

- "cefr" : niveau CECRL de l'expression ENTIÈRE (A1..C2), souvent plus élevé que celui du mot seul.

Réponds UNIQUEMENT avec un JSON brut, sans markdown :
{"collocations":[{"phrase":"...","translation":"sens en ${currentLangObj.aiName}","cefr":"B1"}]}`,
        config: {}
      }, { fast: true, models: PHRASE_MODELS, hedgeAfterMs: 7000 });
      const result = JSON.parse(extractJson(response) || '{}');
      if (!Array.isArray(result.collocations)) throw new Error('bad response');
      const seen = new Set([normalizeWord(word.word), ...already.map(p => normalizeWord(p))]);
      const fresh = parseCollocations(result.collocations)
        .filter(c => {
          const k = normalizeWord(c.phrase);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      if (fresh.length === 0) throw new Error('no new collocations');
      // Cache on the word itself: fetched once, then shown instantly and offline
      patchWord(word.id, w => ({ ...w, collocations: [...(w.collocations ?? []), ...fresh] }));
    } catch (e) {
      console.error('Collocations error:', e);
      if (!silent) alert(describeGeminiError(e, "Impossible de charger les expressions. Réessayez."));
    } finally {
      setIsLoadingCollocations(false);
    }
  };

  const inCurrentLang = (w: Word) => targetLanguage === 'Russe'
    ? (!w.target_lang || w.target_lang === 'Russe')
    : w.target_lang === targetLanguage;

  // ===== CEFR: classify words already in the base, 40 per AI call =====
  const detectLevels = async () => {
    if (isDetectingLevels) return;
    const targets = words.filter(w => inCurrentLang(w) && !w.cefr);
    if (targets.length === 0) {
      alert('Tous les mots ont déjà un niveau.');
      return;
    }
    setIsDetectingLevels(true);
    setLevelProgress({ done: 0, total: targets.length });
    const BATCH = 40;
    let missed = 0;
    for (let i = 0; i < targets.length; i += BATCH) {
      const batch = targets.slice(i, i + BATCH);
      try {
        const levels = await classifyCefr(batch.map(w => w.word));
        const found: Record<string, CefrLevel> = {};
        batch.forEach((w, idx) => {
          const lv = levels[idx];
          if (lv) found[w.id] = lv;
        });
        missed += batch.length - Object.keys(found).length;
        setWords(prev => prev.map(w => (found[w.id] ? { ...w, cefr: found[w.id] } : w)));
      } catch (e) {
        console.error('CEFR detection error:', e);
        missed += batch.length;
      }
      setLevelProgress({ done: Math.min(i + BATCH, targets.length), total: targets.length });
    }
    setIsDetectingLevels(false);
    if (missed > 0) {
      alert(`${missed} mot(s) n'ont pas pu être classés (service surchargé ou quota). Relancez plus tard : seuls les mots sans niveau seront traités.`);
    }
  };

  // ===== Duplicate finder =====
  type DupKind = 'exact' | 'verb' | 'near' | 'root';
  const duplicateGroups = useMemo(() => {
    if (!showDuplicates) return [] as { kind: DupKind; title: string; words: Word[] }[];
    const pool = words.filter(inCurrentLang);
    const groups: { kind: DupKind; title: string; words: Word[] }[] = [];
    const seenPairs = new Set<string>();
    const pairKey = (a: Word, b: Word) => (a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`);
    const markAll = (ws: Word[]) => {
      for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) seenPairs.add(pairKey(ws[i], ws[j]));
    };
    const hasNewPair = (ws: Word[]) => {
      for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) if (!seenPairs.has(pairKey(ws[i], ws[j]))) return true;
      return false;
    };
    const isPhrase = (w: Word) => stripArticles(w.word.trim()).includes(' ');
    // Outside the exact-duplicate group, show one representative per spelling
    const uniqByKey = (ws: Word[]) => {
      const seenKeys = new Set<string>();
      return ws.filter(w => {
        const k = dedupeKey(w.word);
        if (seenKeys.has(k)) return false;
        seenKeys.add(k);
        return true;
      });
    };

    // 1. Exact duplicates — same word up to article, case and accents
    const byKey = new Map<string, Word[]>();
    pool.forEach(w => {
      const k = dedupeKey(w.word);
      if (k) byKey.set(k, [...(byKey.get(k) ?? []), w]);
    });
    byKey.forEach(ws => {
      if (ws.length > 1) {
        groups.push({ kind: 'exact', title: 'Doublons exacts', words: ws });
        markAll(ws);
      }
    });

    // 2. Several forms of the same verb (shared infinitive)
    const byInf = new Map<string, Word[]>();
    pool.forEach(w => {
      if (!w.infinitive || isPhrase(w)) return;
      const k = normalizeWord(w.infinitive);
      if (k) byInf.set(k, [...(byInf.get(k) ?? []), w]);
    });
    byInf.forEach(ws => {
      const shown = uniqByKey(ws);
      if (shown.length > 1 && hasNewPair(ws)) {
        groups.push({ kind: 'verb', title: `Formes du verbe « ${ws[0].infinitive} »`, words: shown });
        markAll(ws);
      }
    });

    // 3. Near-identical single words (typo, plural/feminine, one changed letter).
    //    Conservative: short words may differ only by one trailing s/e/x.
    const singles = pool
      .filter(w => !isPhrase(w))
      .map(w => ({ w, k: dedupeKey(w.word) }))
      .filter(x => x.k.length >= 4);
    const parent = new Map<string, string>();
    const find = (id: string): string => {
      let r = id;
      while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    const union = (a: string, b: string) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    singles.forEach(x => parent.set(x.w.id, x.w.id));
    const byFirst = new Map<string, typeof singles>();
    singles.forEach(x => byFirst.set(x.k[0], [...(byFirst.get(x.k[0]) ?? []), x]));
    byFirst.forEach(bucket => {
      for (let i = 0; i < bucket.length; i++) {
        for (let j = i + 1; j < bucket.length; j++) {
          const A = bucket[i], B = bucket[j];
          if (A.k === B.k || seenPairs.has(pairKey(A.w, B.w))) continue;
          const minLen = Math.min(A.k.length, B.k.length);
          let near = false;
          if (minLen <= 5) {
            const [short, long] = A.k.length <= B.k.length ? [A.k, B.k] : [B.k, A.k];
            near = long.length === short.length + 1 && long.startsWith(short) && /[sex]$/.test(long);
          } else {
            const max = minLen >= 9 ? 2 : 1;
            near = levenshtein(A.k, B.k, max) <= max;
          }
          if (near) union(A.w.id, B.w.id);
        }
      }
    });
    const nearClusters = new Map<string, Word[]>();
    singles.forEach(x => {
      const r = find(x.w.id);
      nearClusters.set(r, [...(nearClusters.get(r) ?? []), x.w]);
    });
    nearClusters.forEach(ws => {
      const shown = uniqByKey(ws);
      if (shown.length > 1 && hasNewPair(ws)) {
        groups.push({ kind: 'near', title: 'Presque identiques', words: shown });
        markAll(ws);
      }
    });

    // 4. Same root (shared 6-letter stem) — a hint to review, not a verdict
    const byStem = new Map<string, Word[]>();
    singles.forEach(x => {
      if (x.k.length < 6) return;
      const stem = x.k.slice(0, 6);
      byStem.set(stem, [...(byStem.get(stem) ?? []), x.w]);
    });
    byStem.forEach(ws => {
      const shown = uniqByKey(ws);
      if (shown.length > 1 && shown.length <= 8 && hasNewPair(ws)) {
        groups.push({ kind: 'root', title: 'Même racine (à vérifier)', words: shown });
        markAll(ws);
      }
    });

    return groups;
  }, [showDuplicates, words, targetLanguage]);

  // Remove several words at once, keeping every place that holds copies consistent
  const removeWordsById = (ids: Set<string>) => {
    if (ids.size === 0) return;
    setWords(prev => prev.filter(w => !ids.has(w.id)));
    setExerciseBuckets(prev => ({
      forgotten: prev.forgotten.filter(w => !ids.has(w.id)),
      almost: prev.almost.filter(w => !ids.has(w.id)),
      remembered: prev.remembered.filter(w => !ids.has(w.id)),
    }));
    setCurrentExerciseBatch(prev => prev.filter(w => !ids.has(w.id)));
    if (isReviewing) {
      const next = sessionQueue.filter(w => !ids.has(w.id));
      if (next.length === 0) stopReview();
      else {
        setSessionQueue(next);
        setCurrentReviewIndex(ci => Math.min(ci, next.length - 1));
      }
    }
  };

  // Keep the entry with the most learning progress, delete the rest of an exact-duplicate group
  const keepBestOf = (ws: Word[]) => {
    const score = (w: Word) =>
      (w.status === 'mastered' ? 1000 : 0) + (w.review_count ?? 0) * 10 + (w.last_reviewed_at ? 1 : 0);
    const best = [...ws].sort((a, b) => (score(b) - score(a)) || (a.created_at - b.created_at))[0];
    const drop = ws.filter(w => w.id !== best.id);
    if (!window.confirm(`Garder « ${best.word} » (le plus avancé) et supprimer ${drop.length} doublon(s) ?`)) return;
    // Don't lose cached context: merge collocations and a missing level into the survivor
    const mergedColloc = [...(best.collocations ?? [])];
    drop.forEach(w => (w.collocations ?? []).forEach(c => {
      if (!mergedColloc.some(m => normalizeWord(m.phrase) === normalizeWord(c.phrase))) mergedColloc.push(c);
    }));
    const mergedLevel = best.cefr ?? drop.find(w => w.cefr)?.cefr;
    setWords(prev => prev.map(w => (w.id === best.id
      ? { ...w, collocations: mergedColloc.length ? mergedColloc : w.collocations, cefr: mergedLevel }
      : w)));
    removeWordsById(new Set(drop.map(w => w.id)));
  };

  // Phrases come from their own call (PHRASE_MODELS), started as soon as a word is shown —
  // the translation doesn't wait for them. Once per word; the button retries.
  const autoCollocationTried = React.useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!shownResult || isSearching || isLoadingCollocations) return;
    if (shownResult.collocations && shownResult.collocations.length > 0) return;
    if (autoCollocationTried.current.has(shownResult.id)) return;
    autoCollocationTried.current.add(shownResult.id);
    fetchCollocations(shownResult, true);
    // isLoadingCollocations: a word looked up while the previous one's phrases were loading
    // must still get its own once that load ends
  }, [shownResult, isSearching, isLoadingCollocations]);

  // Save a collocation as its own entry — this is the "learn in context" path:
  // the phrase enters the base, not just the bare word
  const saveCollocation = (c: Collocation, source: Word) => {
    const normalizedPhrase = normalizeWord(c.phrase);
    const id = crypto.randomUUID();
    setWords(prev => {
      if (prev.some(w => normalizeWord(w.word) === normalizedPhrase)) return prev;
      const entry: Word = {
        id,
        word: c.phrase,
        translation: c.translation,
        target_lang: targetLanguage,
        gender: 'none',
        isPlural: false,
        infinitive: source.infinitive,
        infinitiveTranslation: source.infinitiveTranslation,
        example: '',
        exampleTranslation: '',
        tags: 'Expression',
        created_at: Date.now(),
        next_review_at: Date.now() + NEW_WORD_FIRST_DELAY,
        status: 'new',
        review_count: 0,
        cefr: c.cefr,
      };
      return [...prev, entry];
    });
    setSavedCollocations(prev => new Set(prev).add(normalizedPhrase));
    // The learner chose the phrase: the bare word it came from stays out of the base
    setDictDraft(d => (d && d.word.id === source.id && d.state === 'pending' ? { ...d, state: 'skipped' } : d));
    // Phrase cached before levels existed: classify it in the background
    if (!c.cefr) {
      classifyCefr([c.phrase])
        .then(([lv]) => { if (lv) setWords(prev => prev.map(w => (w.id === id ? { ...w, cefr: lv } : w))); })
        .catch(e => console.error('CEFR detection error:', e));
    }
    speak(c.phrase);
  };

  // ===== Dictionary draft: the looked-up word enters the base only if no phrase was picked =====
  const commitDraftWord = (w: Word) => {
    const now = Date.now();
    setWords(prev => (prev.some(x => dedupeKey(x.word) === dedupeKey(w.word))
      ? prev
      : [...prev, { ...w, created_at: now, next_review_at: now + NEW_WORD_FIRST_DELAY }]));
  };

  function stageDraft(word: Word, query: string) {
    const prev = dictDraftRef.current;
    if (prev && prev.state === 'pending' && prev.word.id !== word.id) {
      // Still typing ("lanc" → "lancer") or narrowing to a phrase ("lancer" → "lancer la balle"):
      // the earlier lookup was a step on the way, drop it. Anything else was a real lookup — keep it.
      const a = normalizeWord(prev.query), b = normalizeWord(query);
      if (!(a.startsWith(b) || b.startsWith(a))) commitDraftWord(prev.word);
    }
    setNowTick(Date.now());
    setDictDraft({ word, query, deadline: Date.now() + DRAFT_DELAY_MS, state: 'pending', owner: user?.uid ?? 'local' });
  }

  const addDraftNow = () => {
    const d = dictDraftRef.current;
    if (!d) return;
    commitDraftWord(d.word);
    setDictDraft({ ...d, state: 'saved' });
  };
  const skipDraft = () => setDictDraft(d => (d ? { ...d, state: 'skipped' } : d));

  // Update a word wherever it lives — in the base or in the pending draft
  const patchWord = (id: string, fn: (w: Word) => Word) => {
    setWords(prev => prev.map(w => (w.id === id ? fn(w) : w)));
    setDictDraft(d => (d && d.word.id === id ? { ...d, word: fn(d.word) } : d));
  };

  useEffect(() => {
    dictDraftRef.current = dictDraft;
    try {
      if (dictDraft?.state === 'pending') localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(dictDraft));
      else localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch { /* storage unavailable: the draft just won't survive a reload */ }
  }, [dictDraft]);

  // Commit when the delay runs out — only once the base has loaded, so a draft restored after a
  // reload can never be written over a base that isn't there yet
  useEffect(() => {
    if (!dictDraft || dictDraft.state !== 'pending') return;
    if (!hasLoaded || syncError) return;
    if (dictDraft.owner !== (user?.uid ?? 'local')) {
      setDictDraft(null);
      return;
    }
    const t = setTimeout(() => {
      commitDraftWord(dictDraft.word);
      setDictDraft(d => (d && d.word.id === dictDraft.word.id ? { ...d, state: 'saved' } : d));
    }, Math.max(0, dictDraft.deadline - Date.now()));
    return () => clearTimeout(t);
  }, [dictDraft, hasLoaded, syncError, user]);

  // Countdown shown on the draft
  useEffect(() => {
    if (dictDraft?.state !== 'pending') return;
    const i = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(i);
  }, [dictDraft?.state]);

  // Phrases cached before they carried a level: classify them once, in one call
  const collocationLevelsTried = React.useRef<Set<string>>(new Set());
  useEffect(() => {
    const w = shownResult;
    const missing = (w?.collocations ?? []).filter(c => !c.cefr);
    if (!w || missing.length === 0 || collocationLevelsTried.current.has(w.id)) return;
    collocationLevelsTried.current.add(w.id);
    classifyCefr(missing.map(c => c.phrase))
      .then(levels => {
        const byPhrase = new Map(missing.map((c, i) => [c.phrase, levels[i]]));
        patchWord(w.id, x => ({
          ...x,
          collocations: (x.collocations ?? []).map(c => (c.cefr ? c : { ...c, cefr: byPhrase.get(c.phrase) })),
        }));
      })
      .catch(e => console.error('CEFR detection error:', e));
  }, [shownResult?.id, shownResult?.collocations]);

  // Auto-search shortly after the user stops typing (Enter searches immediately)
  useEffect(() => {
    if (!searchQuery) {
      lastFetchedQuery.current = '';
      setIsSearching(false);
      setError(null);
      // Keep the same array when already empty: a new [] on every run re-rendered the app endlessly
      setSuggestions(prev => (prev.length ? [] : prev));
      return;
    }
    if (shownResult) {
      setIsSearching(false);
      return;
    }
    const timer = setTimeout(() => {
      fetchTranslation(searchQuery);
    }, 1200);
    return () => clearTimeout(timer);
  }, [searchQuery, shownResult, fetchTranslation]);

  // Auto-start review if words are due, or refresh if language changes
  useEffect(() => {
    if (reviewQueue.length > 0 && !isReviewing && !reviewPaused) {
      startReview();
    } else if (isReviewing && sessionQueue.length > 0) {
      // If language changed while in review, we might want to refresh the queue
      const allMatch = sessionQueue.every(w => {
        return targetLanguage === 'Russe' 
          ? (!w.target_lang || w.target_lang === 'Russe')
          : (w.target_lang === targetLanguage);
      });
      
      if (!allMatch) {
        setSessionQueue([...reviewQueue]);
        setCurrentReviewIndex(0);
        if (reviewQueue.length === 0) setIsReviewing(false);
      }
    }
  }, [reviewQueue, isReviewing, reviewPaused, targetLanguage, sessionQueue.length]);

  // The SRS ladder: 1d → 3d → 7d → 14d → 30d → mastered (maintenance 60/120/240/365d).
  // Asymmetric on purpose. "Remembered" can be a careless click, so it never does more than the
  // one fixed step — self-assessment can't speed a word up. But nobody claims to have forgotten a
  // word they know, so a miss is trusted: "forgotten" drops a rung and comes back tomorrow,
  // "almost" repeats the current rung. Either way a word can't become mastered on a miss.
  // `last_grade` also routes the word into an activity tier (forgotten → almost → remembered).
  const applyGrade = (w: Word, grade: ReviewGrade): Word => {
    const DAY = 1000 * 60 * 60 * 24;
    const step = w.review_count ?? 0;
    let reviewCount = step;
    let days: number;
    let status: Word['status'];

    if (grade === 'remembered') {
      days = stepDays(step);
      reviewCount = step + 1;
      status = step >= REVIEW_INTERVALS.length ? 'mastered' : 'learning';
    } else if (grade === 'almost') {
      // Same rung again: the interval it was last scheduled with
      days = step === 0 ? REVIEW_INTERVALS[0] : stepDays(step - 1);
      status = w.status === 'mastered' ? 'mastered' : 'learning';
    } else {
      days = 1;
      reviewCount = lapsedStep(step);
      status = 'learning';
    }
    const nextReview = Date.now() + DAY * days;

    if (status === 'mastered' && w.status !== 'mastered') {
      setJustMastered(w.word);
      setTimeout(() => setJustMastered(null), 3000);
    }

    return {
      ...w,
      next_review_at: nextReview,
      status,
      review_count: reviewCount,
      last_grade: grade, // drives activity tier only
      last_reviewed_at: Date.now(),
      first_reviewed_at: w.first_reviewed_at ?? Date.now(),
    };
  };

  // Grade the card on screen, or change the grade already given to it
  const gradeCard = (grade: ReviewGrade, commit: 'known' | 'unknown') => {
    if (!currentWord || !isReviewing) return;
    const live = words.find(w => w.id === currentWord.id);
    const given = answers[currentWord.id];
    if (!live || given?.grade === grade) return;

    const before = given?.before ?? live;
    if (given) setJustMastered(null);
    const { next_review_at, status, review_count, last_grade, last_reviewed_at, first_reviewed_at } = applyGrade(before, grade);
    setWords(prev => prev.map(w => (w.id === live.id
      ? { ...w, next_review_at, status, review_count, last_grade, last_reviewed_at, first_reviewed_at } : w)));
    setAnswers(prev => ({ ...prev, [live.id]: { before, commit, grade } }));
    if (!given) recordActivity();
  };

  const nextCard = () => {
    if (!currentWord || !answers[currentWord.id]) return; // no skipping ahead without an answer
    if (currentReviewIndex + 1 < sessionQueue.length) setCurrentReviewIndex(currentReviewIndex + 1);
    else stopReview();
  };
  const previousCard = () => setCurrentReviewIndex(i => Math.max(0, i - 1));

  const handleBulkAdd = async () => {
    if (!bulkText.trim()) return;
    await processRawTextWithAI(bulkText);
    setBulkText('');
  };

  const processRawTextWithAI = async (text: string) => {
    setIsUploading(true);
    setError(null);
    try {

      const response = await generateWithFallback({
        contents: `Extract French vocabulary from the following text: ${text.substring(0, 5000)}.
        Identify word, translation in ${targetLanguage}, gender (m/f/none), isPlural, infinitive, examples, and cefr (the CEFR level A1/A2/B1/B2/C1/C2 of the French word).
        If a word is a verb, always fill "infinitive" (use the same word if it's already the infinitive) and "infinitiveTranslation". If it's not a verb, leave both empty.
        Respond ONLY with a JSON array of objects. No reasoning allowed.`,
        config: {}
      });

      const result = JSON.parse(extractJson(response) || '[]');
      if (Array.isArray(result) && result.length > 0) {
        const validItems = result.filter(item =>
          item && typeof item.word === 'string' && item.word.trim() &&
          typeof item.translation === 'string' && item.translation.trim()
        );
        const newWords: Word[] = validItems.map(item => ({
          id: crypto.randomUUID(),
          word: item.word.trim(),
          translation: item.translation.trim(),
          gender: item.gender,
          isPlural: item.isPlural,
          infinitive: aiText(item.infinitive),
          infinitiveTranslation: aiText(item.infinitiveTranslation),
          example: aiText(item.example),
          exampleTranslation: aiText(item.exampleTranslation),
          target_lang: targetLanguage,
          tags: 'Imported',
          created_at: Date.now(),
          next_review_at: Date.now() + NEW_WORD_FIRST_DELAY, // learning step: first review in ~10 min
          status: 'new',
          review_count: 0,
          cefr: toCefr(item.cefr)
        }));

        setWords(prev => {
          const existingNormalizedWords = new Set(prev.map(w => dedupeKey(w.word)));
          const uniqueNewWords = newWords.filter(w => {
            const norm = dedupeKey(w.word);
            if (existingNormalizedWords.has(norm)) return false;
            existingNormalizedWords.add(norm);
            return true;
          });
          return [...prev, ...uniqueNewWords];
        });
      }
    } catch (err) {
      console.error("AI Import error:", err);
      const errorMsg = err instanceof Error ? err.message : "Inconnue";
      setError(`Erreur d'analyse IA (${errorMsg}). Veuillez réessayer.`);
    } finally {
      setIsUploading(false);
      setIsUploadModalOpen(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // reset so the same file can be selected again
    if (!file) return;

    const fileType = file.name.split('.').pop()?.toLowerCase();
    let extractedText = "";

    try {
      if (fileType === 'xlsx' || fileType === 'xls') {
        const XLSX = await import('xlsx');
        const data = await file.arrayBuffer();
        const workbook = XLSX.read(data);
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        extractedText = XLSX.utils.sheet_to_txt(firstSheet);
      } else if (fileType === 'docx') {
        const mammoth = (await import('mammoth')).default;
        const arrayBuffer = await file.arrayBuffer();
        const result = await mammoth.extractRawText({ arrayBuffer });
        extractedText = result.value;
      } else if (fileType === 'pdf') {
        const pdfjsLib = await import('pdfjs-dist');
        pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        let fullText = "";
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const content = await page.getTextContent();
          fullText += content.items.map((item: any) => item.str).join(" ") + "\n";
        }
        extractedText = fullText;
      } else if (fileType === 'csv' || fileType === 'txt') {
        extractedText = await file.text();
      } else {
        setError("Format de fichier non supporté.");
        return;
      }

      if (extractedText.trim()) {
        await processRawTextWithAI(extractedText);
      } else {
        setError("Le fichier semble vide.");
      }
    } catch (err) {
      console.error("File processing error:", err);
      setError("Erreur lors de la lecture du fichier.");
    }
  };

  // ===== View model shared by the pages (see src/components) =====
  const langWords = useMemo(() => words.filter(inCurrentLang), [words, targetLanguage]);

  // Every word counted once: learned first, then by its last grade. Seen but never graded
  // (legacy data) counts as fragile, the same default the activities use.
  const memory = useMemo<MemoryState>(() => {
    const c = { mastered: 0, remembered: 0, almost: 0, forgotten: 0, fresh: 0 };
    langWords.forEach(w => {
      if (w.status === 'mastered') c.mastered++;
      else if (!w.last_reviewed_at) c.fresh++;
      else c[w.last_grade ?? 'almost']++;
    });
    const seen = langWords.length - c.fresh;
    return { ...c, total: langWords.length, retention: seen > 0 ? Math.round(((c.mastered + c.remembered) / seen) * 100) : null };
  }, [langWords]);

  const exportCsv = () => {
    const esc = (s: string) => `"${(s || '').replace(/"/g, '""')}"`;
    const header = 'word;translation;gender;example;exampleTranslation;status;review_count;cefr';
    const rows = words.map(w =>
    [w.word, w.translation, w.gender || '', w.example || '', w.exampleTranslation || '', w.status, String(w.review_count ?? 0), w.cefr || ''].map(esc).join(';')
    );
    const csv = '﻿' + [header, ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `francabulaire_${dayKey(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const activities: Activity[] = [
    { key: 'reverse', title: 'Rappel actif', desc: 'De la traduction au français', icon: Languages, tone: 'bg-lilac text-[#2b2450]', start: () => startReversePractice() },
    { key: 'match', title: 'Relier les mots', desc: 'Associez chaque mot à son sens', icon: Grid2X2, tone: 'bg-skyblue text-[#17375f]', start: startMatchGame },
    { key: 'text', title: 'Phrases à compléter', desc: 'Trouvez le mot manquant', icon: FileText, tone: 'bg-coral text-[#531a0e]', start: openTextExercise },
    { key: 'quiz', title: 'Quiz', desc: 'Choisissez la bonne traduction', icon: CheckCircle2, tone: 'bg-sage text-[#28360d]', start: startQuizGame },
    { key: 'typing', title: 'Écrivez le mot', desc: 'Tapez le mot français', icon: Keyboard, tone: 'bg-ochre text-[#4d3809]', start: () => startTypingActivity() },
    { key: 'compose', title: 'Composez une phrase', desc: "L'IA vérifie votre phrase", icon: Edit2, tone: 'bg-mint text-[#153e34]', start: () => startComposeActivity() },
    { key: 'combo', title: 'Session complète', desc: 'Les 6 activités à la suite, 55 mots', icon: Zap, tone: 'bg-ink text-white', start: startComboSession },
  ];

  const currentAnswer = currentWord ? answers[currentWord.id] : undefined;
  const model: AppModel = {
    page, go, lang: currentLangObj, isRussian: targetLanguage === 'Russe',
    words: langWords, streak, memory, daily: dailyStats, overdueCount, heldBackCount,
    queueLength: reviewQueue.length, activities,
    review: {
      active: isReviewing,
      paused: reviewPaused,
      word: currentWord,
      index: currentReviewIndex,
      length: sessionQueue.length,
      revealed: !!currentAnswer,
      commit: currentAnswer?.commit ?? null,
      given: currentAnswer?.grade ?? null,
      justMastered,
      nextDays: stepDays(currentWord?.review_count ?? 0),
      answer: (c) => { if (!currentAnswer) gradeCard(c === 'known' ? 'remembered' : 'forgotten', c); },
      correct: (g) => { if (currentAnswer) gradeCard(g, currentAnswer.commit); },
      next: nextCard,
      previous: previousCard,
      pause: () => stopReview(true),
      resume: () => { setReviewPaused(false); if (!isReviewing && reviewQueue.length > 0) startReview(); },
      more: () => { setBonusCards(b => b + 20); setReviewPaused(false); },
      blocked: !!editingWord || !!deletingId || isUploadModalOpen || isInstallModalOpen || isTextExerciseModalOpen
        || isMatchModalOpen || isReverseModalOpen || isQuizModalOpen || isTypingModalOpen || isComposeModalOpen
        || isComboSummaryOpen || isTranslationPromptOpen || isTranslatingLibrary,
    },
    speak, isSpeaking,
    withArticle: (w) => getWordWithArticle(w.word, w.gender, w.isPlural),
    example: (w) => cleanExample(w.example),
    exampleTranslation: getExampleTranslation,
    normalize: normalizeWord,
    stage: wordStage,
    nextReview: nextReviewLabel,
    // The session holds copies: always edit the live word, or saving would undo a grade just given
    edit: (w) => setEditingWord(words.find(x => x.id === w.id) ?? w),
    remove: (id) => handleDeleteWord(id),
    openImport: () => setIsUploadModalOpen(true),
    exportCsv, dayKey,
  };

  const dictionary: DictionaryModel = {
    query: searchQuery,
    setQuery: (q) => { setSearchQuery(q); setError(null); setSuggestions([]); lastFetchedQuery.current = ''; },
    submit: triggerSearch,
    retry: () => fetchTranslation(searchQuery),
    searching: isSearching,
    error, suggestions,
    accents: showAccents,
    toggleAccents: () => setShowAccents(v => !v),
    result: shownResult,
    draft: shownDraft ? {
      state: shownDraft.state === 'pending' ? 'pending' : 'skipped',
      secondsLeft: Math.max(0, Math.ceil((shownDraft.deadline - nowTick) / 1000)),
    } : null,
    addDraft: addDraftNow,
    skipDraft,
    loadingPhrases: isLoadingCollocations,
    morePhrases: () => { if (shownResult) fetchCollocations(shownResult); },
    isPhraseSaved: (c) => savedCollocations.has(normalizeWord(c.phrase)) || words.some(w => normalizeWord(w.word) === normalizeWord(c.phrase)),
    savePhrase: (c) => { if (shownResult) saveCollocation(c, shownResult); },
    openInLibrary: (w) => { setWordListSearchQuery(w.word); go('anthologie'); },
  };

  return (
    <div className="min-h-screen bg-paper text-ink font-sans selection:bg-apricot-pale">
      {/* Error Notifications */}
      <AnimatePresence>
        {syncError && (
          <motion.div 
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="fixed top-20 left-1/2 -translate-x-1/2 z-[100] w-full max-w-md px-4"
          >
            <div className="bg-red-50 border border-red-200 p-4 rounded-2xl shadow-xl flex items-start gap-3">
              <AlertCircle className="text-red-500 shrink-0" size={20} />
              <div className="flex-1">
                <p className="text-sm font-bold text-red-700">Проблема с базой данных</p>
                <p className="text-xs text-red-600 mt-1">{syncError}</p>
                <button 
                  onClick={() => window.location.reload()}
                  className="mt-2 text-[10px] font-bold uppercase text-red-700 hover:underline"
                >
                  Обновить страницу
                </button>
              </div>
              <button onClick={() => setSyncError(null)} className="text-red-400">
                <X size={16} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Header
        m={model}
        account={{
          name: user?.displayName ?? null,
          signedIn: !!user,
          busy: isLoggingIn,
          syncing: isSyncing,
          error: error && (error.includes('connexion') || error.includes('Firebase')) ? error : null,
          login: handleLogin,
          logout: handleLogout,
        }}
      />

      <main className="overflow-x-clip pb-4">
        {page === 'accueil' && <HomePage m={model} />}
        {page === 'pratique' && <PracticePage m={model} />}
        {page === 'dictionnaire' && <DictionaryPage m={model} d={dictionary} />}
        {page === 'statistiques' && (
          <StatsPage
            m={model}
            ps={progressStats}
            cards={activityLog}
            exercises={exerciseLog}
            range={forecastRange}
            setRange={setForecastRange}
            limits={{ review: DAILY_REVIEW_LIMIT, fresh: DAILY_NEW_LIMIT }}
          />
        )}
        {page === 'anthologie' && (
          <div className="max-w-[1228px] mx-auto px-5 md:px-6">
            <div className="pt-8 md:pt-10 pb-8 flex flex-wrap items-end justify-between gap-6">
              <div className="max-w-2xl">
                <Eyebrow>Ma bibliothèque • {currentLangObj.name}</Eyebrow>
                <h1 className="mt-2 font-serif text-[38px] leading-[46px] md:text-[56px] md:leading-[64px] tracking-tight">Anthologie <span className="italic text-cocoa">personnelle.</span></h1>
                <p className="mt-2 text-[15px] md:text-[17px] leading-7 text-cocoa">
                  {fmt(langWords.length)} mots et expressions{langWords.length !== words.length && ` en ${currentLangObj.name.toLowerCase()}, sur ${fmt(words.length)} enregistrés`}.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setIsUploadModalOpen(true)} className={btn.primary}><Upload size={15} />Importer</button>
                {words.length > 0 && <button onClick={exportCsv} className={btn.secondary} title="Exporter en CSV"><Download size={15} />Exporter (CSV)</button>}
                {words.some(w => w.target_lang !== targetLanguage && !(targetLanguage === 'Russe' && !w.target_lang)) && (
                  <button onClick={() => translateLibrary(targetLanguage)} className={btn.secondary} title="Traduire les mots restants">
                    <RefreshCw size={15} className={isTranslatingLibrary ? 'animate-spin' : ''} />Traduire tout
                  </button>
                )}
              </div>
            </div>
            <div className="bg-white rounded-2xl shadow-soft overflow-hidden">
              <div className="p-4 sm:p-6 pb-3 sm:pb-3">
                <div className="relative">
                  <input 
                    type="text"
                    placeholder="Rechercher un mot..."
                    value={wordListSearchQuery}
                    onChange={(e) => setWordListSearchQuery(e.target.value)}
                    className="w-full pl-12 pr-4 py-3 bg-well rounded-full outline-none focus:ring-2 focus:ring-terracotta/40 transition-all text-[15px]"
                  />
                  <Search className="absolute left-4.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                </div>
                {(() => {
                  const missing = words.filter(w => inCurrentLang(w) && !w.cefr).length;
                  return (
                    <div className="flex items-center gap-2 mt-3 flex-wrap">
                      <button
                        onClick={detectLevels}
                        disabled={isDetectingLevels || missing === 0}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-sky-200 text-sky-700 rounded-full text-xs font-medium hover:bg-sky-50 transition-colors disabled:opacity-60"
                        title="Déterminer le niveau CECRL (A1–C2) des mots qui n'en ont pas"
                      >
                        {isDetectingLevels
                          ? <><Loader2 size={13} className="animate-spin" /> Niveaux {levelProgress.done}/{levelProgress.total}</>
                          : missing > 0
                            ? <><Sparkles size={13} /> Déterminer le niveau ({missing})</>
                            : <><CheckCircle2 size={13} /> Niveaux déterminés</>}
                      </button>
                      <button
                        onClick={() => setShowDuplicates(v => !v)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors border ${
                          showDuplicates
                            ? 'bg-amber-500 border-amber-500 text-white hover:bg-amber-600'
                            : 'bg-white border-amber-200 text-amber-700 hover:bg-amber-50'
                        }`}
                        title="Trouver les doublons et les mots de même racine"
                      >
                        <Grid2X2 size={13} />
                        {showDuplicates ? 'Retour à la liste' : 'Chercher les doublons'}
                      </button>
                    </div>
                  );
                })()}
              </div>

              <div className="p-4 sm:p-6 pt-0 sm:pt-0 space-y-2">
                {showDuplicates && (
                  <div className="space-y-3">
                    {duplicateGroups.length === 0 ? (
                      <div className="text-center py-12">
                        <CheckCircle2 size={40} className="mx-auto text-emerald-300 mb-3" />
                        <p className="text-sm font-medium text-slate-700">Aucun doublon trouvé</p>
                        <p className="text-xs text-slate-400 mt-1">Votre bibliothèque est propre.</p>
                      </div>
                    ) : (
                      <>
                        <p className="text-[11px] text-slate-500 leading-snug">
                          {duplicateGroups.length} groupe(s) trouvé(s). Rien n'est supprimé automatiquement :
                          vérifiez chaque groupe — les mots « de même racine » sont souvent des mots différents à garder.
                        </p>
                        {duplicateGroups.map((g, gi) => {
                          const tone = g.kind === 'exact'
                            ? 'border-red-200 bg-red-50/40'
                            : g.kind === 'verb'
                              ? 'border-purple-200 bg-purple-50/40'
                              : g.kind === 'near'
                                ? 'border-amber-200 bg-amber-50/40'
                                : 'border-slate-200 bg-slate-50/60';
                          const titleTone = g.kind === 'exact' ? 'text-red-600'
                            : g.kind === 'verb' ? 'text-purple-600'
                            : g.kind === 'near' ? 'text-amber-700' : 'text-slate-500';
                          return (
                            <div key={`${g.kind}-${gi}`} className={`border rounded-2xl p-3 space-y-2 ${tone}`}>
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className={`text-[10px] font-bold uppercase tracking-widest ${titleTone}`}>
                                  {g.title} · {g.words.length}
                                </span>
                                {g.kind === 'exact' && (
                                  <button
                                    onClick={() => keepBestOf(g.words)}
                                    className="px-2.5 py-1 bg-white border border-red-200 text-red-600 rounded-lg text-[9px] font-bold uppercase tracking-widest hover:bg-red-50 transition-colors"
                                  >
                                    Garder le plus avancé
                                  </button>
                                )}
                              </div>
                              {g.words.map(w => {
                                const st = wordStage(w);
                                return (
                                  <div key={w.id} className="flex items-center justify-between gap-2 bg-white rounded-xl px-3 py-2 border border-white">
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-bold text-sm text-slate-900 break-words">
                                          {getWordWithArticle(w.word, w.gender, w.isPlural)}
                                        </span>
                                        {w.cefr && (<span title="Niveau CECRL" className={`text-[8px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${CEFR_BADGE[w.cefr]}`}>{w.cefr}</span>)}
                                        <span title={st.title} className={`text-[8px] font-bold uppercase px-1.5 py-0.5 rounded-full shrink-0 ${st.cls}`}>
                                          {st.label}
                                        </span>
                                      </div>
                                      <p className="text-[11px] text-indigo-600 truncate">{w.translation}</p>
                                    </div>
                                    <button
                                      onClick={(e) => handleDeleteWord(w.id, e)}
                                      className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-all shrink-0"
                                      title="Supprimer"
                                    >
                                      <Trash2 size={15} />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                )}

                {!showDuplicates && words
                  .filter(w => {
                    const matchesSearch = w.word.toLowerCase().includes(wordListSearchQuery.toLowerCase()) || 
                                        w.translation.toLowerCase().includes(wordListSearchQuery.toLowerCase());
                    const matchesLang = targetLanguage === 'Russe' 
                                      ? (!w.target_lang || w.target_lang === 'Russe')
                                      : (w.target_lang === targetLanguage);
                    return matchesSearch && matchesLang;
                  })
                  .sort((a, b) => b.created_at - a.created_at)
                  .map((w) => (
                    <div 
                      key={w.id}
                      className="group flex items-start sm:items-center justify-between px-4 py-3.5 gap-3 bg-well rounded-xl hover:bg-well-2 transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_84px]"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-serif text-lg leading-6 text-slate-900 break-words min-w-0">
                            {getWordWithArticle(w.word, w.gender, w.isPlural)}
                          </span>
                          <button 
                            onClick={(e) => {
                              e.stopPropagation();
                              speak(w.word);
                            }}
                            className="p-1 text-indigo-400 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-all shrink-0"
                            title="Écouter"
                          >
                            <Volume2 size={14} />
                          </button>
                          <div className="flex flex-wrap items-center gap-1">
                            {w.gender && w.gender !== 'none' && (
                              <span className={`px-1 py-0.5 rounded-[4px] text-[8px] font-bold uppercase shrink-0 ${
                                w.gender === 'm' ? 'bg-blue-50 text-blue-500' : 'bg-pink-50 text-pink-500'
                              }`}>
                                {w.gender === 'm' ? 'm' : 'f'}
                              </span>
                            )}
                            {w.cefr && (<span title="Niveau CECRL" className={`text-[8px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${CEFR_BADGE[w.cefr]}`}>{w.cefr}</span>)}
                            {(() => {
                              const st = wordStage(w);
                              return (
                                <span
                                  title={st.title}
                                  className={`text-[8px] font-bold uppercase px-1.5 py-0.5 rounded-full shrink-0 ${st.cls}`}
                                >
                                  {st.label}
                                </span>
                              );
                            })()}
                          </div>
                        </div>
                        <p className="text-xs text-indigo-600 font-medium truncate mt-0.5">
                          {w.translation}
                          {w.infinitive && (
                            <span className="text-indigo-400/70 font-normal italic ml-2">
                              (Inf: {w.infinitive}{w.infinitiveTranslation ? ` — ${w.infinitiveTranslation}` : ''})
                            </span>
                          )}
                        </p>
                        {(() => {
                          const nr = nextReviewLabel(w);
                          return (
                            <p className="text-[10px] font-medium mt-0.5 flex items-center gap-1.5 flex-wrap">
                              <span className={nr.cls}>
                                {w.last_reviewed_at ? nr.text : 'jamais montré'}
                              </span>
                              {(w.review_count ?? 0) > 0 && (
                                <span className="text-slate-400">· {w.review_count} {w.review_count > 1 ? 'révisions' : 'révision'}</span>
                              )}
                            </p>
                          );
                        })()}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button 
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingWord(w);
                          }}
                          className="p-2 text-slate-400 hover:text-indigo-500 hover:bg-indigo-50 rounded-lg transition-all border border-transparent hover:border-indigo-100"
                          title="Modifier"
                        >
                          <Edit2 size={16} />
                        </button>
                        <button 
                          onClick={(e) => handleDeleteWord(w.id, e)}
                          className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-all border border-transparent hover:border-red-100"
                          title="Supprimer"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                
                {!showDuplicates && words.length > 0 && words.filter(w => {
                  const matchesSearch = w.word.toLowerCase().includes(wordListSearchQuery.toLowerCase()) || 
                                      w.translation.toLowerCase().includes(wordListSearchQuery.toLowerCase());
                  const matchesLang = targetLanguage === 'Russe' 
                                    ? (!w.target_lang || w.target_lang === 'Russe')
                                    : (w.target_lang === targetLanguage);
                  return matchesSearch && matchesLang;
                }).length === 0 && (
                  <div className="text-center py-12 px-6">
                    <Languages size={40} className="mx-auto text-slate-200 mb-4" />
                    <p className="text-sm font-medium text-slate-900">Aucun mot en {currentLangObj.name}</p>
                    <p className="text-xs text-slate-500 mt-1 mb-6">
                      Vous avez {words.length} mots enregistrés, mais ils sont dans d'autres langues.
                    </p>
                    <button 
                      onClick={() => translateLibrary(targetLanguage)}
                      className="px-6 py-3 bg-ink text-white rounded-full font-medium text-xs hover:bg-ink-2 transition-all inline-flex items-center gap-2"
                    >
                      <RefreshCw size={16} />
                      Traduire tout en {currentLangObj.name}
                    </button>
                  </div>
                )}

                {words.length === 0 && (
                  <div className="text-center py-12">
                    <BookOpen size={48} className="mx-auto text-slate-200 mb-4" />
                    <p className="text-slate-400 font-medium">Votre bibliothèque est vide.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {page !== 'pratique' && <QuickRail m={model} />}
      <Footer m={model} languages={languages} setLanguage={confirmLanguageChange} signedIn={!!user} reset={handleHardReset} />
      <BottomNav m={model} />

      {/* Edit Word Modal */}
      <AnimatePresence>
        {editingWord && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-6">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingWord(null)}
              className="absolute inset-0 bg-ink/40 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                <h3 className="font-serif text-2xl font-medium text-slate-900">Modifier le mot</h3>
                <button onClick={() => setEditingWord(null)} className="text-slate-400 hover:text-slate-600">
                  <X size={24} />
                </button>
              </div>
              
              <form onSubmit={handleSaveEdit} className="p-6 space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase text-slate-400 tracking-widest ml-1">Mot (Français)</label>
                    <input 
                      type="text"
                      value={editingWord.word}
                      onChange={(e) => setEditingWord({ ...editingWord, word: e.target.value })}
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-sm font-medium"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase text-slate-400 tracking-widest ml-1">Traduction ({currentLangObj.name})</label>
                    <input 
                      type="text"
                      value={editingWord.translation}
                      onChange={(e) => setEditingWord({ ...editingWord, translation: e.target.value })}
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-sm font-medium"
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase text-slate-400 tracking-widest ml-1">Genre</label>
                    <div className="flex gap-2">
                      {(['m', 'f', 'none'] as const).map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => setEditingWord({ ...editingWord, gender: g })}
                          className={`flex-1 py-2 rounded-full text-xs font-medium transition-all border ${
                            editingWord.gender === g 
                              ? 'bg-indigo-600 border-indigo-600 text-white shadow-md' 
                              : 'bg-white border-slate-200 text-slate-400 hover:border-indigo-200'
                          }`}
                        >
                          {g === 'none' ? 'Aucun' : g === 'm' ? 'Masc' : 'Fém'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase text-slate-400 tracking-widest ml-1">Nombre</label>
                    <div className="flex gap-2">
                      {[false, true].map((p) => (
                        <button
                          key={String(p)}
                          type="button"
                          onClick={() => setEditingWord({ ...editingWord, isPlural: p })}
                          className={`flex-1 py-2 rounded-full text-xs font-medium transition-all border ${
                            !!editingWord.isPlural === p 
                              ? 'bg-indigo-600 border-indigo-600 text-white shadow-md' 
                              : 'bg-white border-slate-200 text-slate-400 hover:border-indigo-200'
                          }`}
                        >
                          {p ? 'Pluriel' : 'Singulier'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase text-slate-400 tracking-widest ml-1">Infinitif (Optionnel)</label>
                    <input 
                      type="text"
                      value={editingWord.infinitive || ''}
                      onChange={(e) => setEditingWord({ ...editingWord, infinitive: e.target.value })}
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-sm font-medium"
                      placeholder="ex: manger"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold uppercase text-slate-400 tracking-widest ml-1">Trad. Infinitif</label>
                    <input 
                      type="text"
                      value={editingWord.infinitiveTranslation || ''}
                      onChange={(e) => setEditingWord({ ...editingWord, infinitiveTranslation: e.target.value })}
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-sm font-medium"
                      placeholder="ex: есть"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold uppercase text-slate-400 tracking-widest ml-1">Exemple (Optionnel)</label>
                  <textarea 
                    value={editingWord.example || ''}
                    onChange={(e) => setEditingWord({ ...editingWord, example: e.target.value })}
                    className="w-full h-20 px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-sm font-medium resize-none"
                    placeholder="Une phrase d'exemple..."
                  />
                </div>

                <div className="flex gap-3 pt-4">
                  <button 
                    type="button"
                    onClick={() => setEditingWord(null)}
                    className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-full font-medium hover:bg-slate-200 transition-all"
                  >
                    Annuler
                  </button>
                  <button 
                    type="submit"
                    className="flex-1 py-3 bg-ink text-white rounded-full font-medium hover:bg-ink-2 transition-all"
                  >
                    Enregistrer
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Upload Modal */}
      <AnimatePresence>
        {isUploadModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsUploadModalOpen(false)}
              className="absolute inset-0 bg-ink/40 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                <h3 className="font-serif text-2xl font-medium text-slate-900">Importer des mots</h3>
                <button onClick={() => setIsUploadModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                  <X size={24} />
                </button>
              </div>
              
              <div className="p-8 grid grid-cols-1 md:grid-cols-2 gap-8">
                {/* Variant A: Text Input */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-indigo-600">
                    <FileText size={20} />
                    <h4 className="font-bold">Copier-coller</h4>
                  </div>
                  <p className="text-xs text-slate-500">Insérez votre liste (ex : mot - traduction)</p>
                  <textarea 
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                    className="w-full h-48 p-4 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all resize-none text-sm font-mono"
                    placeholder="laisser - оставлять&#10;manger - есть"
                  />
                  <button 
                    onClick={handleBulkAdd}
                    disabled={!bulkText.trim() || isUploading}
                    className="w-full py-3 bg-ink text-white rounded-full font-medium hover:bg-ink-2 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {isUploading ? (
                      <>
                        <Loader2 className="animate-spin" size={18} />
                        Analyse...
                      </>
                    ) : (
                      "Ajouter la liste"
                    )}
                  </button>
                </div>

                {/* Variant B: Document Upload */}
                <div className="space-y-4 border-l border-slate-100 pl-0 md:pl-8">
                  <div className="flex items-center gap-2 text-emerald-600">
                    <Upload size={20} />
                    <h4 className="font-bold">Documents & Tableaux</h4>
                  </div>
                  <p className="text-xs text-slate-500">Word, Excel, PDF, CSV ou TXT</p>
                  <div className="h-48 border-2 border-dashed border-slate-200 rounded-xl flex flex-col items-center justify-center p-6 text-center space-y-4 bg-slate-50/50 relative group hover:border-emerald-300 transition-all">
                    {isUploading ? (
                      <div className="flex flex-col items-center gap-3">
                        <Loader2 className="text-emerald-500 animate-spin" size={32} />
                        <p className="text-xs font-bold text-slate-600 uppercase">Analyse IA en cours...</p>
                      </div>
                    ) : (
                      <>
                        <div className="w-12 h-12 bg-white rounded-full flex items-center justify-center text-slate-300 shadow-sm group-hover:text-emerald-500 transition-all">
                          <Upload size={24} />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-slate-700">Déposer ou cliquer</p>
                          <p className="text-[10px] text-slate-400 uppercase font-bold mt-1">L'IA reconnaîtra les mots</p>
                        </div>
                        <input 
                          type="file" 
                          accept=".csv,.txt,.xlsx,.xls,.docx,.pdf" 
                          onChange={handleFileUpload}
                          className="absolute inset-0 opacity-0 cursor-pointer"
                        />
                      </>
                    )}
                  </div>
                  <div className="pt-4">
                    <p className="text-[10px] text-slate-400 italic">
                      * L'IA extraira automatiquement les mots, traductions et genres.
                    </p>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}

        {/* Installation Guide Modal */}
        {isInstallModalOpen && (
          <div className="fixed inset-0 bg-ink/45 backdrop-blur-sm z-[100] flex items-center justify-center p-6">
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl max-w-md w-full overflow-hidden"
            >
              <div className="p-8">
                <div className="flex justify-between items-start mb-6">
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-slate-900">{currentGuide.title}</h3>
                    <p className="text-sm text-slate-500 mt-1">{currentGuide.subtitle}</p>
                  </div>
                  <button onClick={() => setIsInstallModalOpen(false)} className="p-2 hover:bg-slate-100 rounded-full transition-colors">
                    <X size={20} className="text-slate-400" />
                  </button>
                </div>

                <div className="space-y-6">
                  <div className="flex gap-4">
                    <div className="w-10 h-10 bg-indigo-50 rounded-xl flex items-center justify-center shrink-0">
                      <span className="text-indigo-600 font-bold">A</span>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-800">{currentGuide.androidTitle}</p>
                      <p className="text-xs text-slate-500 mt-1">{currentGuide.androidDesc}</p>
                    </div>
                  </div>

                  <div className="flex gap-4">
                    <div className="w-10 h-10 bg-emerald-50 rounded-xl flex items-center justify-center shrink-0">
                      <span className="text-emerald-600 font-bold">i</span>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-800">{currentGuide.iosTitle}</p>
                      <p className="text-xs text-slate-500 mt-1">{currentGuide.iosDesc}</p>
                    </div>
                  </div>

                  <div className="flex gap-4">
                    <div className="w-10 h-10 bg-slate-50 rounded-xl flex items-center justify-center shrink-0">
                      <span className="text-slate-600 font-bold">M</span>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-800">{currentGuide.desktopTitle}</p>
                      <p className="text-xs text-slate-500 mt-1">{currentGuide.desktopDesc}</p>
                    </div>
                  </div>
                </div>

                <button 
                  onClick={() => setIsInstallModalOpen(false)}
                  className="w-full mt-8 py-4 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 transition-all"
                >
                  {currentGuide.button}
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* Delete Confirmation Modal */}
        {deletingId && wordToDelete && (
          <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-6">
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl max-w-sm w-full p-8 text-center"
            >
              <div className="w-16 h-16 bg-red-50 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                <Trash2 size={32} />
              </div>
              <h3 className="font-serif text-2xl font-medium text-slate-900">Supprimer le mot ?</h3>
              <p className="text-sm text-slate-500 mt-2">
                Voulez-vous vraiment supprimer <span className="font-bold text-slate-700">"{wordToDelete.word}"</span> ?
              </p>
              <div className="grid grid-cols-2 gap-3 mt-8">
                <button 
                  onClick={() => setDeletingId(null)}
                  className="py-3 bg-slate-100 text-slate-600 rounded-full font-medium text-xs hover:bg-slate-200 transition-all"
                >
                  Annuler
                </button>
                <button 
                  onClick={() => {
                    const idToRemove = deletingId;
                    setWords(prev => prev.filter(w => w.id !== idToRemove));
                    setDeletingId(null);

                    // Remove from exercise buckets too (they hold copies)
                    setExerciseBuckets(prev => ({
                      forgotten: prev.forgotten.filter(w => w.id !== idToRemove),
                      almost: prev.almost.filter(w => w.id !== idToRemove),
                      remembered: prev.remembered.filter(w => w.id !== idToRemove),
                    }));
                    setCurrentExerciseBatch(prev => prev.filter(w => w.id !== idToRemove));

                    if (shownResult && shownResult.id === idToRemove) {
                      setSearchQuery('');
                    }

                    // Remove the word from the active review session too
                    if (isReviewing) {
                      const idx = sessionQueue.findIndex(w => w.id === idToRemove);
                      if (idx !== -1) {
                        const next = sessionQueue.filter(w => w.id !== idToRemove);
                        if (next.length === 0) {
                          stopReview();
                        } else {
                          setSessionQueue(next);
                          setCurrentReviewIndex(ci => Math.min(idx < ci ? ci - 1 : ci, next.length - 1));
                        }
                      }
                    }
                  }}
                  className="py-3 bg-red-500 text-white rounded-full font-medium text-xs hover:bg-red-600 transition-all"
                >
                  Supprimer
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* Text Exercise Modal */}
        {isTextExerciseModalOpen && (
          <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl w-[95%] md:w-[80%] max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white z-10">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
                    <FileText size={24} />
                  </div>
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-slate-900">Phrases à compléter</h3>
                    <p className="text-xs text-slate-500">
                      {(() => {
                        const total = exerciseBuckets.forgotten.length + exerciseBuckets.almost.length + exerciseBuckets.remembered.length + currentExerciseBatch.length;
                        return total > 0 ? `${total} mots restants` : 'Devinez le mot manquant dans chaque phrase';
                      })()}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => { setIsTextExerciseModalOpen(false); cancelCombo(); }}
                  className="p-2 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-6 space-y-6">
                {!generatedStory && !isStoryLoading && (
                  <div className="text-center py-12 space-y-6">
                    <div className="w-20 h-20 bg-indigo-50 text-indigo-200 rounded-full flex items-center justify-center mx-auto">
                      <Sparkles size={40} />
                    </div>
                    <div className="space-y-2">
                      <h4 className="font-serif text-xl font-medium text-slate-900">Prêt pour un défi ?</h4>
                      <p className="text-sm text-slate-500 max-w-xs mx-auto">
                        Je vais créer des phrases indépendantes avec vos mots. À vous de trouver le mot manquant dans chaque phrase !
                      </p>
                    </div>
                    <button 
                      onClick={() => generateStoryExercise()}
                      className="px-8 py-4 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 transition-all flex items-center gap-2 mx-auto"
                    >
                      <Sparkles size={18} />
                      Générer les phrases
                    </button>
                  </div>
                )}

                {isStoryLoading && (
                  <div className="text-center py-20">
                    <div className="relative w-16 h-16 mx-auto mb-6">
                      <div className="absolute inset-0 border-4 border-indigo-100 rounded-full"></div>
                      <div className="absolute inset-0 border-4 border-indigo-600 rounded-full border-t-transparent animate-spin"></div>
                    </div>
                    <p className="text-slate-500 font-medium animate-pulse">Création des phrases en cours...</p>
                  </div>
                )}

                {generatedStory && !isStoryLoading && (
                  <div className="space-y-6">
                    <div className="text-center">
                      <h4 className="text-xl font-serif font-bold text-slate-900 mb-2 italic">
                        {generatedStory.title}
                      </h4>
                      <div className="h-1 w-12 bg-indigo-100 mx-auto rounded-full"></div>
                    </div>

                    <div className="space-y-3">
                      {generatedStory.story.split('\n').filter(line => line.trim()).map((line, lineIndex) => (
                        <div key={lineIndex} className="flex items-start gap-3 p-4 bg-slate-50 rounded-2xl">
                          <span className="flex-shrink-0 w-6 h-6 bg-indigo-100 text-indigo-500 rounded-full text-xs font-bold flex items-center justify-center mt-0.5">{lineIndex + 1}</span>
                          <div className="text-base leading-relaxed text-slate-700 font-medium flex-1 flex flex-wrap items-center gap-y-1">
                            {line.split(/(\{\{\d+\}\})/).map((part, partIndex) => {
                              const match = part.match(/\{\{(\d+)\}\}/);
                              if (match) {
                                const gapIndex = parseInt(match[1]);
                                return (
                                  <button
                                    key={partIndex}
                                    onClick={() => {
                                      if (exerciseFeedback === 'success') return;
                                      if (userAnswers[gapIndex]) {
                                        const newAnswers = [...userAnswers];
                                        newAnswers[gapIndex] = '';
                                        setUserAnswers(newAnswers);
                                        setExerciseFeedback(null);
                                        setSelectedGapIndex(gapIndex);
                                      } else {
                                        setSelectedGapIndex(gapIndex === selectedGapIndex ? null : gapIndex);
                                      }
                                    }}
                                    className={`mx-1 px-3 py-1 rounded-lg border-2 transition-all inline-flex items-center justify-center min-w-[80px] h-9 cursor-pointer group hover:scale-105 active:scale-95 ${
                                      exerciseFeedback === 'success'
                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700 font-bold pointer-events-none'
                                        : exerciseFeedback === 'error' && userAnswers[gapIndex] !== generatedStory.gaps[gapIndex]
                                          ? 'bg-red-50 border-red-200 text-red-600 font-bold'
                                          : exerciseFeedback === 'error' && userAnswers[gapIndex] === generatedStory.gaps[gapIndex]
                                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700 font-bold'
                                            : userAnswers[gapIndex]
                                              ? 'bg-indigo-50 border-indigo-200 text-indigo-700 font-bold'
                                              : 'bg-white border-dashed border-slate-300'
                                    } ${selectedGapIndex === gapIndex && !exerciseFeedback ? 'ring-2 ring-indigo-500 ring-offset-2 border-indigo-500' : ''}`}
                                  >
                                    {userAnswers[gapIndex] || (
                                      exerciseFeedback === 'error'
                                        ? <span className="text-red-400 text-xs font-bold">— пропущено —</span>
                                        : <span className="text-slate-300 text-xs font-bold opacity-0 group-hover:opacity-100 transition-opacity">?</span>
                                    )}
                                  </button>
                                );
                              }
                              return <span key={partIndex}>{part}</span>;
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Sticky bottom panel — word bank + verify button */}
              {generatedStory && !isStoryLoading && (
                <div className="border-t border-slate-100 bg-white p-4 space-y-3 flex-shrink-0">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Banque de mots</span>
                    <button
                      onClick={() => { setUserAnswers(new Array(generatedStory.gaps.length).fill('')); setExerciseFeedback(null); }}
                      className="text-[10px] font-bold uppercase text-slate-400 hover:text-red-500 transition-colors"
                    >
                      Effacer tout
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {generatedStory.shuffledGaps.map((word, index) => {
                      const usedCount = userAnswers.filter(a => a === word).length;
                      const totalCount = generatedStory.gaps.filter(g => g === word).length;
                      const isUsed = usedCount >= totalCount;
                      const isShowingHint = wordHintIndex === index;
                      const wordObj = words.find(w =>
                        w.word.toLowerCase() === word.toLowerCase() ||
                        (w.french_word && w.french_word.toLowerCase() === word.toLowerCase())
                      );
                      return (
                        <div key={index} className="relative group">
                          <button
                            disabled={isUsed || exerciseFeedback === 'success'}
                            onClick={() => {
                              if (isShowingHint) { setWordHintIndex(null); return; }
                              const newAnswers = [...userAnswers];
                              const targetIndex = selectedGapIndex !== null && userAnswers[selectedGapIndex] === ''
                                ? selectedGapIndex
                                : userAnswers.indexOf('');
                              if (targetIndex !== -1) {
                                newAnswers[targetIndex] = word;
                                setUserAnswers(newAnswers);
                                setExerciseFeedback(null);
                                if (targetIndex === selectedGapIndex) setSelectedGapIndex(null);
                              }
                            }}
                            className={`px-4 py-2 rounded-xl text-sm font-bold border transition-all min-h-[40px] flex items-center justify-center ${
                              isUsed
                                ? 'bg-slate-100 border-slate-100 text-slate-300 cursor-not-allowed opacity-50'
                                : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 active:scale-95'
                            } ${isShowingHint ? 'bg-indigo-50 border-indigo-400 text-indigo-600 scale-[1.02] z-10 shadow-lg ring-2 ring-indigo-200' : ''}`}
                          >
                            {isShowingHint && wordObj ? wordObj.translation : word}
                          </button>
                          {!isUsed && exerciseFeedback !== 'success' && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setWordHintIndex(isShowingHint ? null : index); }}
                              className={`absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full flex items-center justify-center shadow-sm border transition-all z-20 ${
                                isShowingHint
                                  ? 'bg-indigo-600 border-indigo-600 text-white animate-pulse'
                                  : 'bg-white border-slate-200 text-slate-400 hover:text-indigo-600 hover:border-indigo-300'
                              }`}
                              title="Voir la traduction"
                            >
                              <Languages size={10} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-3 pt-1">
                    <button
                      onClick={() => generateStoryExercise()}
                      className="p-3 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-xl transition-all flex-shrink-0"
                      title="Nouvelles phrases"
                    >
                      <RefreshCw size={20} />
                    </button>

                    <AnimatePresence mode="wait">
                      {exerciseFeedback === 'success' ? (
                        <motion.button
                          key="new"
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          onClick={() => generateStoryExercise()}
                          className="flex-1 py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                        >
                          <Sparkles size={16} />
                          Nouvelles phrases
                        </motion.button>
                      ) : (
                        <motion.button
                          key="verify"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          onClick={() => {
                            const isCorrect = userAnswers.every((ans, i) => ans === generatedStory.gaps[i]);
                            setExerciseFeedback(isCorrect ? 'success' : 'error');

                            // Match batch words to gaps tolerantly (AI may add articles or change case)
                            const matchWord = (gap: string) => currentExerciseBatch.find(w => {
                              const a = normalizeWord(stripArticles(w.word));
                              const b = normalizeWord(stripArticles(gap));
                              return a === b || a.includes(b) || b.includes(a);
                            });

                            // Remember words actually answered wrong (empty gap = not attempted, not an error)
                            generatedStory.gaps.forEach((gap, i) => {
                              if (userAnswers[i] && userAnswers[i] !== gap) {
                                const w = matchWord(gap);
                                if (w) batchWrongWordIds.current.add(w.id);
                              }
                            });

                            // Resolve each word once the whole batch is solved
                            if (isCorrect) {
                              currentExerciseBatch.forEach(w => {
                                const tier = currentExerciseBatchTiers.current[w.id] || 'almost';
                                resolveExerciseAnswer(w, tier, !batchWrongWordIds.current.has(w.id));
                              });
                              const textTotal = currentExerciseBatch.length;
                              const textCorrect = textTotal - batchWrongWordIds.current.size;
                              batchWrongWordIds.current.clear();
                              setCurrentExerciseBatch([]);
                              currentExerciseBatchTiers.current = {};
                              recordExerciseActivity(generatedStory.gaps.length);

                              if (comboMode === 'text') {
                                setComboResults(prev => ({ ...prev, text: { correct: textCorrect, total: textTotal } }));
                                setIsTextExerciseModalOpen(false);
                                setComboMode('compose');
                                startComposeActivity(COMPOSE_COMBO_SESSION_SIZE);
                              }
                            }
                          }}
                          className="flex-1 py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all"
                        >
                          Vérifier
                        </motion.button>
                      )}
                    </AnimatePresence>
                  </div>

                  {exerciseFeedback === 'error' && (
                    <p className="text-center text-xs font-bold text-red-500 flex items-center justify-center gap-1.5">
                      <AlertCircle size={14} />
                      Certains mots ne sont pas à la bonne place.
                    </p>
                  )}
                  {exerciseFeedback === 'success' && (
                    <p className="text-center text-xs font-bold text-emerald-500 flex items-center justify-center gap-1.5">
                      <CheckCircle2 size={14} />
                      Parfait ! Toutes les réponses sont correctes.
                    </p>
                  )}
                </div>
              )}
            </motion.div>
          </div>
        )}

        {isMatchModalOpen && (
          <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl w-[95%] max-w-2xl flex flex-col overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white z-10">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
                    <Grid2X2 size={24} />
                  </div>
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-slate-900">Relier les mots</h3>
                    <p className="text-xs text-slate-500">Associez les mots et leurs traductions</p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    // Mid-game close: already-matched words were resolved live; return the rest to their tier buckets
                    if (matchPool.length > 0 && matchedIds.size < matchPool.length) {
                      const unmatched = matchPool.filter(w => !matchedIds.has(w.id));
                      setExerciseBuckets(prev => {
                        const next: ExBuckets = { forgotten: [...prev.forgotten], almost: [...prev.almost], remembered: [...prev.remembered] };
                        [...unmatched].reverse().forEach(w => {
                          const tier = matchPoolTiers.current[w.id] || 'almost';
                          next[tier] = [w, ...next[tier]];
                        });
                        return next;
                      });
                    }
                    matchWrongWordIds.current.clear();
                    setMatchPool([]);
                    setIsMatchModalOpen(false);
                    cancelCombo();
                  }}
                  className="p-2 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="p-6 flex flex-col gap-8">
                <div className="flex items-center justify-between px-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">Progression</span>
                    <div className="h-2 w-32 bg-slate-100 rounded-full overflow-hidden">
                      <motion.div 
                        initial={{ width: 0 }}
                        animate={{ width: `${(matchedIds.size / matchPool.length) * 100}%` }}
                        className="h-full bg-indigo-500"
                      />
                    </div>
                    <span className="text-xs font-bold text-indigo-600">{matchedIds.size}/{matchPool.length}</span>
                  </div>
                  {matchedIds.size === matchPool.length && matchPool.length > 0 && (
                    <motion.span 
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="text-xs font-bold text-emerald-500 bg-emerald-50 px-3 py-1 rounded-full uppercase tracking-widest"
                    >
                      Terminé !
                    </motion.span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 sm:gap-6 min-h-[400px]">
                  {/* Words Column */}
                  <div className="space-y-3">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 px-2 text-center">Français</p>
                    <AnimatePresence mode="popLayout" initial={false}>
                      {currentMatchWords.map((w) => {
                        const isMatched = matchedIds.has(w.id);
                        const isSelected = selectedWordId === w.id;
                        const isWrong = wrongMatch?.wordId === w.id;
                        const isCorrect = successfullyMatched === w.id;
                        
                        return !isMatched && (
                          <motion.button
                            key={`word-${w.id}`}
                            layout
                            initial={{ opacity: 0, scale: 0.9 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.9 }}
                            transition={{ 
                              opacity: { duration: 0.8 },
                              layout: { type: "spring", stiffness: 150, damping: 25 }
                            }}
                            disabled={isProcessingMatch}
                            onClick={() => {
                              if (isProcessingMatch) return;
                              setSelectedWordId(isSelected ? null : w.id);
                            }}
                            className={`w-full p-2.5 sm:p-4 rounded-2xl border-[3px] sm:border-4 text-[10px] sm:text-sm font-bold transition-all text-left min-h-[60px] sm:min-h-[70px] flex items-center justify-center text-center shadow-md relative ${
                              isCorrect ? 'bg-emerald-50 border-emerald-500 text-emerald-700 ring-8 ring-emerald-500/20 scale-[1.05] z-10' :
                              isWrong ? 'bg-red-50 border-red-500 text-red-700 animate-shake ring-8 ring-red-500/20 z-10' :
                              isSelected ? 'bg-indigo-50 border-indigo-500 text-indigo-700 ring-4 ring-indigo-100' :
                              'bg-white border-slate-100 text-slate-700 hover:border-indigo-200 hover:bg-slate-50'
                            }`}
                          >
                            <span className="break-words line-clamp-3 leading-tight">{getWordWithArticle(w.word, w.gender, w.isPlural)}</span>
                          </motion.button>
                        );
                      })}
                    </AnimatePresence>
                  </div>

                  {/* Translations Column */}
                  <div className="space-y-3">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 px-2 text-center">{currentLangObj.name}</p>
                    <AnimatePresence mode="popLayout" initial={false}>
                      {shuffledTranslations.map((t) => {
                        const isMatched = matchedIds.has(t.id);
                        const isSelected = selectedTranslationId === t.id;
                        const isWrong = wrongMatch?.transId === t.id;
                        const isCorrect = successfullyMatched === t.id;
                        
                        return !isMatched && (
                          <motion.button
                            key={`trans-${t.id}`}
                            layout
                            initial={{ opacity: 0, scale: 0.9 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.9 }}
                            transition={{ 
                              opacity: { duration: 0.8 },
                              layout: { type: "spring", stiffness: 150, damping: 25 }
                            }}
                            disabled={isProcessingMatch}
                            onClick={() => {
                              if (isProcessingMatch) return;
                              setSelectedTranslationId(isSelected ? null : t.id);
                            }}
                            className={`w-full p-2.5 sm:p-4 rounded-2xl border-[3px] sm:border-4 text-[10px] sm:text-sm font-bold transition-all text-left min-h-[60px] sm:min-h-[70px] flex items-center justify-center text-center shadow-md relative ${
                              isCorrect ? 'bg-emerald-50 border-emerald-500 text-emerald-700 ring-8 ring-emerald-500/20 scale-[1.05] z-10' :
                              isWrong ? 'bg-red-50 border-red-500 text-red-700 animate-shake ring-8 ring-red-500/20 z-10' :
                              isSelected ? 'bg-indigo-50 border-indigo-500 text-indigo-700 ring-4 ring-indigo-100' :
                              'bg-white border-slate-100 text-slate-700 hover:border-indigo-200 hover:bg-slate-50'
                            }`}
                          >
                            <span className="break-words line-clamp-3 leading-tight">{t.text}</span>
                          </motion.button>
                        );
                      })}
                    </AnimatePresence>
                  </div>
                </div>

                {matchedIds.size === matchPool.length && matchPool.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="text-center pt-4 space-y-3"
                  >
                    <p className="text-2xl font-black text-slate-900">
                      {Math.round(((matchPool.length - matchWrongWordIds.current.size) / matchPool.length) * 100)}%
                      <span className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-2">du premier coup</span>
                    </p>
                    {comboMode === 'match' ? (
                      <button
                        onClick={() => {
                          setComboResults(prev => ({ ...prev, match: { correct: matchPool.length - matchWrongWordIds.current.size, total: matchPool.length } }));
                          setMatchPool([]);
                          setIsMatchModalOpen(false);
                          setComboMode('quiz');
                          startQuizGame();
                        }}
                        className="px-8 py-4 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 transition-all flex items-center gap-2 mx-auto"
                      >
                        <CheckCircle2 size={18} />
                        Continuer : Quiz
                      </button>
                    ) : (
                      <button
                        onClick={startMatchGame}
                        className="px-8 py-4 bg-emerald-500 text-white rounded-full font-medium text-sm hover:bg-emerald-600 transition-all flex items-center gap-2 mx-auto"
                      >
                        <RotateCcw size={18} />
                        Rejouer
                      </button>
                    )}
                  </motion.div>
                )}
              </div>
            </motion.div>
          </div>
        )}

        {/* Reverse Practice Modal: translation → French */}
        {isReverseModalOpen && (
          <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl w-full max-w-md flex flex-col overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-purple-50 text-purple-600 rounded-xl">
                    <Languages size={24} />
                  </div>
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-slate-900">Rappel actif</h3>
                    <p className="text-xs text-slate-500">
                      {reverseSessionOver ? 'Session terminée' : `${currentLangObj.flag} → 🇫🇷 · Mot ${reverseSession.done + 1} sur ${reverseLimit}`}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    if (reverseWord && reverseTier) {
                      setExerciseBuckets(prev => ({ ...prev, [reverseTier]: [reverseWord, ...prev[reverseTier]] }));
                    }
                    setIsReverseModalOpen(false);
                    setReverseWord(null);
                    setReverseTier(null);
                    cancelCombo();
                  }}
                  className="p-2 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              {reverseSessionOver ? (
                <div className="p-8 flex flex-col items-center gap-6 text-center">
                  <div className="w-16 h-16 bg-purple-50 text-purple-500 rounded-full flex items-center justify-center">
                    <CheckCircle2 size={32} />
                  </div>
                  <div>
                    <p className="text-3xl font-serif text-slate-900">{Math.round((reverseSession.correct / Math.max(1, reverseSession.done)) * 100)}%</p>
                    <p className="text-sm text-slate-500 mt-1">{reverseSession.correct} / {reverseSession.done} mots retrouvés</p>
                  </div>
                  {comboMode === 'reverse' ? (
                    <button
                      onClick={() => {
                        setComboResults(prev => ({ ...prev, reverse: { correct: reverseSession.correct, total: reverseSession.done } }));
                        setIsReverseModalOpen(false);
                        setComboMode('match');
                        startMatchGame();
                      }}
                      className="w-full py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <Grid2X2 size={16} />
                      Continuer : Relier les mots
                    </button>
                  ) : (
                    <button
                      onClick={startReversePractice}
                      className="w-full py-3.5 bg-purple-600 text-white rounded-full font-medium text-sm hover:bg-purple-700 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <Sparkles size={16} />
                      Nouvelle session
                    </button>
                  )}
                </div>
              ) : reverseWord && (
              <div className="p-8 flex flex-col items-center gap-6 text-center">
                <p className="text-[10px] font-bold uppercase text-purple-400 tracking-widest">Comment dit-on en français ?</p>
                <h3 className="text-3xl sm:text-4xl font-serif font-normal text-slate-900 tracking-tight break-words">
                  {reverseWord.translation}
                </h3>

                {!reverseRevealed ? (
                  <button
                    onClick={() => { setReverseRevealed(true); speak(reverseWord.word); }}
                    className="w-full max-w-xs p-6 border-2 border-dashed border-slate-200 hover:border-purple-300 bg-slate-50/50 rounded-2xl text-slate-400 font-medium transition-all"
                  >
                    Cliquez pour voir le mot français
                  </button>
                ) : (
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="w-full space-y-5">
                    <div className="p-6 bg-purple-50/50 border-2 border-purple-200 rounded-2xl space-y-2">
                      <div className="flex items-center justify-center gap-3">
                        <p className="text-2xl font-bold text-purple-700">
                          {getWordWithArticle(reverseWord.word, reverseWord.gender, reverseWord.isPlural)}
                        </p>
                        <button
                          onClick={() => speak(reverseWord.word)}
                          className="p-1.5 bg-purple-100 text-purple-600 rounded-full hover:bg-purple-200 transition-colors"
                          title="Écouter"
                        >
                          <Volume2 size={18} />
                        </button>
                      </div>
                      {reverseWord.example && (
                        <p className="text-xs text-slate-500 italic">"{cleanExample(reverseWord.example)}"</p>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <button
                        onClick={() => { if (reverseTier) resolveExerciseAnswer(reverseWord, reverseTier, false); recordExerciseActivity(); nextReverseWord(false); }}
                        className="flex items-center justify-center gap-2 p-3.5 rounded-xl border border-red-100 hover:bg-red-50 transition-colors text-red-500 font-bold text-xs uppercase tracking-widest"
                      >
                        <XCircle size={18} />
                        À revoir
                      </button>
                      <button
                        onClick={() => { if (reverseTier) resolveExerciseAnswer(reverseWord, reverseTier, true); recordExerciseActivity(); nextReverseWord(true); }}
                        className="flex items-center justify-center gap-2 p-3.5 rounded-xl border border-emerald-100 hover:bg-emerald-50 transition-colors text-emerald-600 font-bold text-xs uppercase tracking-widest"
                      >
                        <CheckCircle2 size={18} />
                        Je savais
                      </button>
                    </div>
                  </motion.div>
                )}
              </div>
              )}
            </motion.div>
          </div>
        )}

        {/* Quiz Modal: French word + 4 translation choices */}
        {isQuizModalOpen && (
          <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl w-full max-w-md flex flex-col overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
                    <CheckCircle2 size={24} />
                  </div>
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-slate-900">Quiz</h3>
                    <p className="text-xs text-slate-500">
                      {quizSessionOver ? 'Session terminée' : `Mot ${quizSession.done + 1} sur ${EXERCISE_SESSION_SIZE}`}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    if (quizWord && quizTier && quizSelected === null) {
                      setExerciseBuckets(prev => ({ ...prev, [quizTier]: [quizWord, ...prev[quizTier]] }));
                    }
                    setIsQuizModalOpen(false);
                    setQuizWord(null);
                    setQuizTier(null);
                    cancelCombo();
                  }}
                  className="p-2 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              {quizSessionOver ? (
                <div className="p-8 flex flex-col items-center gap-6 text-center">
                  <div className="w-16 h-16 bg-emerald-50 text-emerald-500 rounded-full flex items-center justify-center">
                    <CheckCircle2 size={32} />
                  </div>
                  <div>
                    <p className="text-3xl font-serif text-slate-900">{Math.round((quizSession.correct / Math.max(1, quizSession.done)) * 100)}%</p>
                    <p className="text-sm text-slate-500 mt-1">{quizSession.correct} / {quizSession.done} bonnes réponses</p>
                  </div>
                  {comboMode === 'quiz' ? (
                    <button
                      onClick={() => {
                        setComboResults(prev => ({ ...prev, quiz: { correct: quizSession.correct, total: quizSession.done } }));
                        setIsQuizModalOpen(false);
                        setComboMode('typing');
                        startTypingActivity(5);
                      }}
                      className="w-full py-3.5 bg-amber-500 text-white rounded-full font-medium text-sm hover:bg-amber-600 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <Keyboard size={16} />
                      Continuer : Écrivez le mot
                    </button>
                  ) : (
                    <button
                      onClick={startQuizGame}
                      className="w-full py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <Sparkles size={16} />
                      Nouvelle session
                    </button>
                  )}
                </div>
              ) : quizWord && (
              <div className="p-8 flex flex-col items-center gap-6">
                <div className="flex items-center gap-3">
                  <h3 className="text-3xl sm:text-4xl font-serif font-normal text-slate-900 tracking-tight break-words text-center">
                    {getWordWithArticle(quizWord.word, quizWord.gender, quizWord.isPlural)}
                  </h3>
                  <button
                    onClick={() => speak(quizWord.word)}
                    className="p-2 bg-indigo-50 text-indigo-600 rounded-full hover:bg-indigo-100 transition-colors shrink-0"
                    title="Écouter"
                  >
                    <Volume2 size={20} />
                  </button>
                </div>

                {quizOptions.length === 0 && (
                  <div className="w-full py-10 flex flex-col items-center gap-3">
                    <div className="relative w-10 h-10">
                      <div className="absolute inset-0 border-4 border-emerald-100 rounded-full"></div>
                      <div className="absolute inset-0 border-4 border-emerald-500 rounded-full border-t-transparent animate-spin"></div>
                    </div>
                    <p className="text-xs text-slate-400 font-medium animate-pulse">Préparation des options...</p>
                  </div>
                )}

                <div className="w-full grid grid-cols-1 gap-2.5">
                  {quizOptions.map((opt) => {
                    const isCorrectOpt = normalizeWord(opt) === normalizeWord(quizWord.translation);
                    const isChosen = quizSelected === opt;
                    return (
                      <button
                        key={opt}
                        disabled={quizSelected !== null}
                        onClick={() => {
                          setQuizSelected(opt);
                          if (quizTier) resolveExerciseAnswer(quizWord, quizTier, isCorrectOpt);
                          recordExerciseActivity();
                          if (isCorrectOpt) setTimeout(() => advanceQuiz(true), 900);
                        }}
                        className={`w-full p-4 rounded-2xl border-2 font-bold text-sm transition-all text-center ${
                          quizSelected === null
                            ? 'bg-white border-slate-200 text-slate-700 hover:border-emerald-300 hover:bg-emerald-50/50 active:scale-[0.98]'
                            : isCorrectOpt
                              ? 'bg-emerald-50 border-emerald-500 text-emerald-700'
                              : isChosen
                                ? 'bg-red-50 border-red-400 text-red-600'
                                : 'bg-slate-50 border-slate-100 text-slate-300'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>

                {quizSelected !== null && normalizeWord(quizSelected) !== normalizeWord(quizWord.translation) && (
                  <motion.button
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    onClick={() => advanceQuiz(false)}
                    className="w-full py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all"
                  >
                    Suivant
                  </motion.button>
                )}
              </div>
              )}
            </motion.div>
          </div>
        )}

        {/* Typing Modal: type the French word from its translation */}
        {isTypingModalOpen && (
          <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl w-full max-w-md flex flex-col overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-amber-50 text-amber-600 rounded-xl">
                    <Keyboard size={24} />
                  </div>
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-slate-900">Écrivez le mot</h3>
                    <p className="text-xs text-slate-500">
                      {typingSessionOver ? 'Session terminée' : `Mot ${typingSession.done + 1} sur ${typingLimit}`}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    if (typingWord && typingTier && typingResult === null) {
                      setExerciseBuckets(prev => ({ ...prev, [typingTier]: [typingWord, ...prev[typingTier]] }));
                    }
                    setIsTypingModalOpen(false);
                    setTypingWord(null);
                    setTypingTier(null);
                    cancelCombo();
                  }}
                  className="p-2 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              {typingSessionOver ? (
                <div className="p-8 flex flex-col items-center gap-6 text-center">
                  <div className="w-16 h-16 bg-amber-50 text-amber-500 rounded-full flex items-center justify-center">
                    <CheckCircle2 size={32} />
                  </div>
                  <div>
                    <p className="text-3xl font-serif text-slate-900">{Math.round((typingSession.correct / Math.max(1, typingSession.done)) * 100)}%</p>
                    <p className="text-sm text-slate-500 mt-1">{typingSession.correct} / {typingSession.done} mots écrits correctement</p>
                  </div>
                  {comboMode === 'typing' ? (
                    <button
                      onClick={() => {
                        setComboResults(prev => ({ ...prev, typing: { correct: typingSession.correct, total: typingSession.done } }));
                        setIsTypingModalOpen(false);
                        setComboMode('text');
                        openTextExercise();
                        generateStoryExercise();
                      }}
                      className="w-full py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <FileText size={16} />
                      Continuer : Phrases à compléter
                    </button>
                  ) : (
                    <button
                      onClick={startTypingActivity}
                      className="w-full py-3.5 bg-amber-500 text-white rounded-full font-medium text-sm hover:bg-amber-600 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <Sparkles size={16} />
                      Nouvelle session
                    </button>
                  )}
                </div>
              ) : typingWord && (
              <div className="p-8 flex flex-col items-center gap-5 text-center">
                <p className="text-[10px] font-bold uppercase text-amber-500 tracking-widest">Écrivez en français :</p>
                <h3 className="text-3xl font-serif font-normal text-slate-900 tracking-tight break-words">
                  {typingWord.translation}
                </h3>

                <div className="w-full space-y-3">
                  <input
                    type="text"
                    autoFocus
                    value={typingInput}
                    onChange={(e) => setTypingInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && (typingResult === null ? checkTypingAnswer() : typingResult === 'wrong' && nextTypingWord(false))}
                    disabled={typingResult !== null}
                    placeholder="Tapez le mot français..."
                    className={`w-full px-4 py-3.5 border-2 rounded-2xl outline-none transition-all font-semibold text-lg text-center ${
                      typingResult === 'correct'
                        ? 'bg-emerald-50 border-emerald-400 text-emerald-700'
                        : typingResult === 'wrong'
                          ? 'bg-red-50 border-red-300 text-red-600'
                          : 'bg-white border-amber-300 focus:border-amber-500 focus:ring-4 focus:ring-amber-100'
                    }`}
                  />

                  <div className="flex flex-wrap justify-center gap-1">
                    {['é', 'è', 'ê', 'à', 'â', 'ç', 'î', 'ô', 'û', 'ù', 'ë', 'œ'].map(char => (
                      <button
                        key={char}
                        disabled={typingResult !== null}
                        onClick={() => setTypingInput(prev => prev + char)}
                        className="w-8 h-8 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-600 hover:bg-amber-50 hover:border-amber-300 transition-colors disabled:opacity-40"
                      >
                        {char}
                      </button>
                    ))}
                  </div>
                </div>

                {typingResult === 'wrong' && (
                  <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="w-full space-y-3">
                    <div className="p-4 bg-emerald-50 border-2 border-emerald-200 rounded-2xl flex items-center justify-center gap-3">
                      <p className="text-xl font-bold text-emerald-700">
                        {getWordWithArticle(typingWord.word, typingWord.gender, typingWord.isPlural)}
                      </p>
                      <button
                        onClick={() => speak(typingWord.word)}
                        className="p-1.5 bg-emerald-100 text-emerald-600 rounded-full hover:bg-emerald-200 transition-colors"
                        title="Écouter"
                      >
                        <Volume2 size={16} />
                      </button>
                    </div>
                    <button
                      onClick={() => nextTypingWord(false)}
                      className="w-full py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all"
                    >
                      Suivant
                    </button>
                  </motion.div>
                )}

                {typingResult === null && (
                  <button
                    onClick={checkTypingAnswer}
                    disabled={!typingInput.trim()}
                    className={`w-full py-3.5 rounded-full font-medium text-sm transition-all shadow-lg ${
                      typingInput.trim()
                        ? 'bg-amber-500 text-white hover:bg-amber-600 active:scale-[0.98] shadow-amber-100'
                        : 'bg-slate-100 text-slate-400 shadow-none cursor-not-allowed'
                    }`}
                  >
                    Vérifier
                  </button>
                )}
              </div>
              )}
            </motion.div>
          </div>
        )}

        {/* Compose Modal: write a sentence with the word, AI checks it */}
        {isComposeModalOpen && (
          <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl shadow-2xl w-full max-w-md flex flex-col overflow-hidden max-h-[90vh] overflow-y-auto"
            >
              <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-rose-50 text-rose-600 rounded-xl">
                    <Edit2 size={24} />
                  </div>
                  <div>
                    <h3 className="font-serif text-2xl font-medium text-slate-900">Composez une phrase</h3>
                    <p className="text-xs text-slate-500">
                      {composeSessionOver ? 'Session terminée' : `Mot ${composeSession.done + 1} sur ${composeLimit}`}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    if (composeWord && composeTier && !composeFeedback) {
                      setExerciseBuckets(prev => ({ ...prev, [composeTier]: [composeWord, ...prev[composeTier]] }));
                    }
                    setIsComposeModalOpen(false);
                    setComposeWord(null);
                    setComposeTier(null);
                    cancelCombo();
                  }}
                  className="p-2 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              {composeSessionOver ? (
                <div className="p-8 flex flex-col items-center gap-6 text-center">
                  <div className="w-16 h-16 bg-rose-50 text-rose-500 rounded-full flex items-center justify-center">
                    <CheckCircle2 size={32} />
                  </div>
                  <div>
                    <p className="text-3xl font-serif text-slate-900">{Math.round((composeSession.correct / Math.max(1, composeSession.done)) * 100)}%</p>
                    <p className="text-sm text-slate-500 mt-1">{composeSession.correct} / {composeSession.done} phrases réussies</p>
                  </div>
                  {comboMode === 'compose' ? (
                    <button
                      onClick={() => {
                        setComboResults(prev => ({ ...prev, compose: { correct: composeSession.correct, total: composeSession.done } }));
                        setIsComposeModalOpen(false);
                        setComboMode(null);
                        setIsComboSummaryOpen(true);
                      }}
                      className="w-full py-3.5 bg-apricot text-terracotta-deep rounded-full font-medium text-sm active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <Zap size={16} />
                      Voir le bilan
                    </button>
                  ) : (
                    <button
                      onClick={startComposeActivity}
                      className="w-full py-3.5 bg-rose-500 text-white rounded-full font-medium text-sm hover:bg-rose-600 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                    >
                      <Sparkles size={16} />
                      Nouvelle session
                    </button>
                  )}
                </div>
              ) : composeWord && (
              <div className="p-6 sm:p-8 flex flex-col gap-5">
                <div className="text-center space-y-1">
                  <p className="text-[10px] font-bold uppercase text-rose-500 tracking-widest">Écrivez une phrase avec :</p>
                  <div className="flex items-center justify-center gap-2">
                    <h3 className="text-2xl sm:text-3xl font-serif font-normal text-slate-900 tracking-tight break-words">
                      {getWordWithArticle(composeWord.word, composeWord.gender, composeWord.isPlural)}
                    </h3>
                    <button
                      onClick={() => speak(composeWord.word)}
                      className="p-1.5 bg-rose-50 text-rose-500 rounded-full hover:bg-rose-100 transition-colors shrink-0"
                      title="Écouter"
                    >
                      <Volume2 size={16} />
                    </button>
                  </div>
                  <p className="text-sm text-slate-400">({composeWord.translation})</p>
                </div>

                <textarea
                  value={composeInput}
                  onChange={(e) => setComposeInput(e.target.value)}
                  disabled={!!composeFeedback || composeChecking}
                  placeholder="Votre phrase en français..."
                  className={`w-full h-24 px-4 py-3 border-2 rounded-2xl outline-none transition-all font-medium resize-none ${
                    composeFeedback
                      ? composeFeedback.wordOk
                        ? 'bg-emerald-50/50 border-emerald-300'
                        : 'bg-red-50/50 border-red-300'
                      : 'bg-white border-rose-300 focus:border-rose-500 focus:ring-4 focus:ring-rose-100'
                  }`}
                />

                {composeFeedback && (
                  <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
                    <div className={`p-4 rounded-2xl border-2 space-y-2 ${composeFeedback.wordOk ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200'}`}>
                      <p className={`text-xs font-bold uppercase tracking-widest ${composeFeedback.wordOk ? 'text-emerald-600' : 'text-red-500'}`}>
                        {composeFeedback.wordOk ? '✓ Mot bien utilisé' : '✗ À retravailler'}
                      </p>
                      {composeFeedback.corrected && normalizeWord(composeFeedback.corrected) !== normalizeWord(composeInput.trim()) && (
                        <p className="text-sm font-semibold text-slate-700 italic">"{composeFeedback.corrected}"</p>
                      )}
                      {composeFeedback.feedback && (
                        <p className="text-xs text-slate-600 leading-relaxed">{composeFeedback.feedback}</p>
                      )}
                    </div>
                    <button
                      onClick={nextComposeWord}
                      className="w-full py-3.5 bg-ink text-white rounded-full font-medium text-sm hover:bg-ink-2 active:scale-[0.98] transition-all"
                    >
                      Mot suivant
                    </button>
                  </motion.div>
                )}

                {!composeFeedback && (
                  <div className="flex items-center gap-3">
                    <button
                      onClick={skipComposeWord}
                      disabled={composeChecking}
                      className="px-4 py-3.5 rounded-full border-2 border-slate-200 text-slate-500 font-medium text-xs hover:bg-slate-50 hover:border-slate-300 active:scale-[0.98] transition-all shrink-0 disabled:opacity-40 flex items-center gap-1.5"
                      title="Passer ce mot — il reviendra plus tard"
                    >
                      <ChevronRight size={16} />
                      Passer
                    </button>
                    <button
                      onClick={checkComposeSentence}
                      disabled={composeChecking || composeInput.trim().length < 3}
                      className={`flex-1 py-3.5 rounded-full font-medium text-sm transition-all shadow-lg flex items-center justify-center gap-2 ${
                        composeChecking
                          ? 'bg-rose-300 text-white cursor-wait'
                          : composeInput.trim().length >= 3
                            ? 'bg-rose-500 text-white hover:bg-rose-600 active:scale-[0.98] shadow-rose-100'
                            : 'bg-slate-100 text-slate-400 shadow-none cursor-not-allowed'
                      }`}
                    >
                      {composeChecking ? (<><Loader2 size={16} className="animate-spin" /> Vérification...</>) : 'Vérifier ma phrase'}
                    </button>
                  </div>
                )}
              </div>
              )}
            </motion.div>
          </div>
        )}

        {/* Combo Session Summary Modal */}
        {isComboSummaryOpen && (() => {
          const phases: { key: ComboPhase; label: string; icon: React.ReactElement; chip: string }[] = [
            { key: 'reverse', label: 'Rappel actif', icon: <Languages size={16} />, chip: 'bg-purple-100 text-purple-600' },
            { key: 'match', label: 'Relier les mots', icon: <Grid2X2 size={16} />, chip: 'bg-indigo-100 text-indigo-600' },
            { key: 'quiz', label: 'Quiz', icon: <CheckCircle2 size={16} />, chip: 'bg-emerald-100 text-emerald-600' },
            { key: 'typing', label: 'Écrivez le mot', icon: <Keyboard size={16} />, chip: 'bg-amber-100 text-amber-600' },
            { key: 'text', label: 'Phrases à compléter', icon: <FileText size={16} />, chip: 'bg-indigo-100 text-indigo-600' },
            { key: 'compose', label: 'Composez une phrase', icon: <Edit2 size={16} />, chip: 'bg-rose-100 text-rose-600' },
          ];
          const totalCorrect = phases.reduce((s, p) => s + comboResults[p.key].correct, 0);
          const totalDone = phases.reduce((s, p) => s + comboResults[p.key].total, 0);
          const overallPct = Math.round((totalCorrect / Math.max(1, totalDone)) * 100);
          return (
            <div className="fixed inset-0 bg-ink/55 backdrop-blur-md z-[200] flex items-center justify-center p-4 sm:p-6">
              <motion.div
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="bg-white rounded-3xl shadow-2xl w-full max-w-md flex flex-col overflow-hidden"
              >
                <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-apricot text-terracotta-deep rounded-xl">
                      <Zap size={24} />
                    </div>
                    <div>
                      <h3 className="font-serif text-2xl font-medium text-slate-900">Session complète</h3>
                      <p className="text-xs text-slate-500">{totalDone} mots au total</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsComboSummaryOpen(false)}
                    className="p-2 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="p-8 flex flex-col items-center gap-6 text-center">
                  <div>
                    <p className="text-4xl font-black text-slate-900">{overallPct}%</p>
                    <p className="text-sm text-slate-500 mt-1">{totalCorrect} / {totalDone} bonnes réponses au total</p>
                  </div>

                  <div className="w-full space-y-2">
                    {phases.map(p => {
                      const r = comboResults[p.key];
                      const pct = r.total > 0 ? Math.round((r.correct / r.total) * 100) : 0;
                      return (
                        <div key={p.key} className="flex items-center gap-3 p-3 bg-slate-50 rounded-xl">
                          <div className={`p-1.5 rounded-lg ${p.chip}`}>{p.icon}</div>
                          <span className="flex-1 text-left text-sm font-bold text-slate-700">{p.label}</span>
                          <span className="text-xs font-bold text-slate-500">{r.correct}/{r.total}</span>
                          <span className="text-xs font-black text-slate-900 w-10 text-right">{pct}%</span>
                        </div>
                      );
                    })}
                  </div>

                  <button
                    onClick={() => { setIsComboSummaryOpen(false); startComboSession(); }}
                    className="w-full py-3.5 bg-apricot text-terracotta-deep rounded-full font-medium text-sm active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                  >
                    <Zap size={16} />
                    Nouvelle session complète
                  </button>
                </div>
              </motion.div>
            </div>
          );
        })()}

      </AnimatePresence>

      {/* Translation Prompt Modal */}
      <AnimatePresence>
        {isTranslationPromptOpen && pendingTargetLang && (
          <div className="fixed inset-0 z-[1000] flex items-center justify-center p-6">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsTranslationPromptOpen(false)}
              className="absolute inset-0 bg-ink/40 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="relative w-full max-w-sm bg-white rounded-3xl shadow-2xl p-8 text-center"
            >
              <div className="w-16 h-16 bg-indigo-50 text-indigo-600 rounded-2xl flex items-center justify-center mx-auto mb-6">
                <RefreshCw size={32} />
              </div>
              <h3 className="font-serif text-2xl font-medium text-slate-900">Traduire la bibliothèque ?</h3>
              <p className="text-sm text-slate-500 mt-3 leading-relaxed">
                Voulez-vous adapter vos <span className="font-bold text-indigo-600">{words.length} mots</span> pour le <span className="font-bold text-indigo-600">{languages.find(l => l.id === pendingTargetLang)?.name}</span> ?
              </p>
              
              <div className="flex flex-col gap-3 mt-8">
                <button 
                  onClick={() => {
                    const lang = pendingTargetLang;
                    setTargetLanguage(lang);
                    setIsTranslationPromptOpen(false);
                    setPendingTargetLang(null);
                    translateLibrary(lang);
                  }}
                  className="w-full py-4 bg-ink text-white rounded-full font-medium text-xs hover:bg-ink-2 transition-all"
                >
                  Traduire tout maintenant
                </button>
                <button 
                  onClick={() => {
                    setTargetLanguage(pendingTargetLang);
                    setIsTranslationPromptOpen(false);
                    setPendingTargetLang(null);
                  }}
                  className="w-full py-3 bg-slate-50 text-slate-500 rounded-full font-medium text-xs hover:bg-slate-100 transition-all"
                >
                  Changer seulement la langue
                </button>
                <button 
                  onClick={() => {
                    setIsTranslationPromptOpen(false);
                    setPendingTargetLang(null);
                  }}
                  className="w-full py-2 text-slate-400 font-bold text-[10px] uppercase tracking-widest hover:text-slate-600 transition-all"
                >
                  Annuler
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Translating Overlay */}
      <AnimatePresence>
        {isTranslatingLibrary && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-ink/40 backdrop-blur-sm z-[1000] flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white p-8 rounded-3xl shadow-2xl flex flex-col items-center gap-6 max-w-sm text-center"
            >
              <div className="p-4 bg-indigo-50 text-indigo-600 rounded-2xl animate-bounce">
                <Languages size={40} />
              </div>
              <div>
                <h3 className="font-serif text-2xl font-medium text-slate-900 mb-2">Traduction de la bibliothèque</h3>
                <p className="text-sm text-slate-500 leading-relaxed">
                  Nous adaptons vos mots pour le <span className="font-bold text-indigo-600">{currentLangObj.name}</span>. 
                  Cela peut prendre quelques instants selon la taille de votre liste.
                </p>
              </div>
              <div className="flex items-center gap-2 text-indigo-600 font-bold text-xs uppercase tracking-widest">
                <Loader2 size={16} className="animate-spin" />
                En cours...
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
