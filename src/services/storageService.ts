// src/services/storageService.ts
import type { Entry, UserProfile, UserStats } from '../types';

// ---- Backup validation types (security audit RFX-07) ----
const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const MAX_BACKUP_ENTRIES = 50_000;

export interface ValidBackup {
  profile: Partial<UserProfile> | null;
  entries: Entry[];
  stats: Partial<UserStats> | null;
}

export type BackupPreview =
  | { ok: true; incomingEntries: number; currentEntries: number; exportedAt: string | null; data: ValidBackup }
  | { ok: false; reason: string };

const KEYS = {
  profile: 'reflexia.profile.v1',
  entries: 'reflexia.entries.v1',
  stats: 'reflexia.stats.v1',
  recentNames: 'reflexia.recentNames.v1',
};

const DEFAULT_PROFILE: UserProfile = {
  name: '',
  profession: 'NONE',
  guidePersonality: 'ZEN',
  aiEnabled: false,
  gamificationEnabled: false,
  themeMode: 'DARK',
  isOnboarded: false,
  privacyLockEnabled: false,
  blurHistory: false,
  // Show inline disclaimers by default; user can toggle this to reduce onscreen clutter
  showDisclaimers: true,
  // Whether the text input should auto-focus (and trigger keyboard) when opening reflection flows
  autoOpenKeyboard: false,
};

const DEFAULT_STATS: UserStats = {
  totalEntries: 0,
  reflectionStreak: 0,
  cpdMinutesTotal: 0,
  unlockedAchievements: [],
  lastActiveDate: '',
  level: 1,
  currentXP: 0,
  nextLevelXP: 100,
  streak: 0,
  totalReflections: 0,
  achievements: [],
};

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function downloadTextFile(filename: string, text: string) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    console.error(`[storageService] Failed to save ${key}:`, e);
    return false;
  }
}

export const storageService = {
  // ---- Entries ----
  loadEntries(): Entry[] {
    return safeJsonParse<Entry[]>(localStorage.getItem(KEYS.entries), []);
  },

  saveEntries(entries: Entry[]) {
    safeSetItem(KEYS.entries, JSON.stringify(entries));
  },

  saveEntry(entry: Entry) {
    const entries = storageService.loadEntries();
    storageService.saveEntries([entry, ...entries]);
  },

  deleteEntry(entryId: string) {
    const entries = storageService.loadEntries().filter((e) => e.id !== entryId);
    storageService.saveEntries(entries);
  },

  // ---- Profile ----
  loadProfile(): UserProfile {
    return safeJsonParse<UserProfile>(localStorage.getItem(KEYS.profile), DEFAULT_PROFILE);
  },

  saveProfile(profile: Partial<UserProfile> | UserProfile): UserProfile {
    const current = storageService.loadProfile();
    const merged = { ...current, ...(profile as any) } as UserProfile;

    // Ensure defaults always exist (prevents "toggle missing" bugs)
    if (merged.aiEnabled === undefined) merged.aiEnabled = false;
    if (merged.gamificationEnabled === undefined) merged.gamificationEnabled = false;
    if (!merged.themeMode) merged.themeMode = 'DARK';
    if (merged.isOnboarded === undefined) merged.isOnboarded = false;
    if (merged.privacyLockEnabled === undefined) merged.privacyLockEnabled = false;
    if (merged.blurHistory === undefined) merged.blurHistory = false;
    if (merged.showDisclaimers === undefined) merged.showDisclaimers = true;
    if (merged.autoOpenKeyboard === undefined) merged.autoOpenKeyboard = false;

    safeSetItem(KEYS.profile, JSON.stringify(merged));
    return merged;
  },

  /**
   * Patch profile with partial updates (merge with existing)
   */
  patchProfile(partial: Partial<UserProfile>): UserProfile {
    const current = storageService.loadProfile();
    const updated = { ...current, ...partial };
    return storageService.saveProfile(updated);
  },

  /**
   * Set onboarded status without affecting other profile fields
   */
  setOnboarded(value: boolean): UserProfile {
    return storageService.patchProfile({ isOnboarded: value });
  },

  /**
   * Reset all toggles to default (off)
   */
  resetToggles(): UserProfile {
    return storageService.patchProfile({
      aiEnabled: false,
      gamificationEnabled: false,
      privacyLockEnabled: false,
      blurHistory: false,
    });
  },

  resetProfile() {
    localStorage.removeItem(KEYS.profile);
  },

  // ---- Stats (Gamification) ----
  async loadStats(defaultStats?: UserStats): Promise<UserStats> {
    const fallback = defaultStats ?? DEFAULT_STATS;
    const s = safeJsonParse<UserStats>(localStorage.getItem(KEYS.stats), fallback);
    // Hardening: fill required fields if older data exists
    return {
      totalEntries: s.totalEntries ?? fallback.totalEntries,
      reflectionStreak: s.reflectionStreak ?? fallback.reflectionStreak,
      cpdMinutesTotal: s.cpdMinutesTotal ?? fallback.cpdMinutesTotal,
      unlockedAchievements: s.unlockedAchievements ?? fallback.unlockedAchievements,
      lastActiveDate: s.lastActiveDate ?? fallback.lastActiveDate,
      level: s.level ?? fallback.level,
      currentXP: s.currentXP ?? fallback.currentXP,
      nextLevelXP: s.nextLevelXP ?? fallback.nextLevelXP,
      streak: s.streak ?? fallback.streak,
      totalReflections: s.totalReflections ?? fallback.totalReflections,
      achievements: Array.isArray(s.achievements) ? s.achievements : [],
    };
  },

  saveStats(stats: UserStats) {
    safeSetItem(KEYS.stats, JSON.stringify(stats));
  },

  /**
   * Reset stats to default values
   */
  resetStats(): UserStats {
    const reset = { ...DEFAULT_STATS };
    storageService.saveStats(reset);
    return reset;
  },

  /**
   * Patch stats with partial updates
   */
  patchStats(partial: Partial<UserStats>): UserStats {
    const current = safeJsonParse<UserStats>(localStorage.getItem(KEYS.stats), DEFAULT_STATS);
    const updated = { ...current, ...partial };
    storageService.saveStats(updated);
    return updated;
  },

  // ---- Backup / Restore ----
  exportBackup() {
    const backup = {
      profile: storageService.loadProfile(),
      entries: storageService.loadEntries(),
      stats: safeJsonParse<UserStats | null>(localStorage.getItem(KEYS.stats), null),
      exportedAt: new Date().toISOString(),
      version: 1,
    };
    downloadTextFile(`reflexia-backup-${Date.now()}.json`, JSON.stringify(backup, null, 2));
  },

  /**
   * Security audit RFX-07 (28 Nov 2026): read and validate a backup file
   * WITHOUT changing anything, so the UI can show what will be replaced.
   */
  async previewBackup(file: File): Promise<BackupPreview> {
    if (file.size > MAX_BACKUP_BYTES) return { ok: false, reason: 'That file is too large to be a Reflexia backup.' };
    let data: any;
    try {
      data = JSON.parse(await file.text());
    } catch {
      return { ok: false, reason: 'That file is not a Reflexia backup (not valid JSON).' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, reason: 'That file is not a Reflexia backup.' };
    }
    if (!Array.isArray(data.entries)) return { ok: false, reason: 'That backup has no entries list.' };
    if (data.entries.length > MAX_BACKUP_ENTRIES) return { ok: false, reason: 'That backup has too many entries to be genuine.' };
    const validType = (t: unknown) => typeof t === 'string' && ['reflection', 'incident', 'REFLECTION', 'INCIDENT'].includes(t);
    const bad = data.entries.findIndex(
      (e: any) => !e || typeof e !== 'object' || typeof e.id !== 'string' || !e.id || !validType(e.type) || typeof e.date !== 'string'
    );
    if (bad !== -1) return { ok: false, reason: `Entry ${bad + 1} in that backup is damaged or not a Reflexia entry.` };
    if (data.profile != null && (typeof data.profile !== 'object' || Array.isArray(data.profile))) {
      return { ok: false, reason: 'The profile section of that backup is damaged.' };
    }
    if (data.stats != null && (typeof data.stats !== 'object' || Array.isArray(data.stats))) {
      return { ok: false, reason: 'The stats section of that backup is damaged.' };
    }
    return {
      ok: true,
      incomingEntries: data.entries.length,
      currentEntries: storageService.loadEntries().length,
      exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : null,
      data: { profile: data.profile ?? null, entries: data.entries, stats: data.stats ?? null },
    };
  },

  /** Replace current data with a backup that previewBackup() has validated. */
  applyBackup(data: ValidBackup): boolean {
    // Entries first: they're the largest write, so if storage is full nothing
    // else has been touched yet.
    if (!safeSetItem(KEYS.entries, JSON.stringify(data.entries))) return false;
    if (data.profile) safeSetItem(KEYS.profile, JSON.stringify(data.profile));
    if (data.stats) safeSetItem(KEYS.stats, JSON.stringify(data.stats));
    return true;
  },

  /** Kept for existing callers: validate first, then apply. */
  async importBackup(file: File): Promise<boolean> {
    const preview = await storageService.previewBackup(file);
    return preview.ok ? storageService.applyBackup(preview.data) : false;
  },

  // ---- Recent Names ----
  getRecentNames(): string[] {
    return safeJsonParse<string[]>(localStorage.getItem(KEYS.recentNames), []);
  },

  saveRecentName(name: string) {
    const n = name.trim();
    if (!n) return;
    const existing = storageService.getRecentNames().filter((x) => x !== n);
    const next = [n, ...existing].slice(0, 10);
    safeSetItem(KEYS.recentNames, JSON.stringify(next));
  },
};
