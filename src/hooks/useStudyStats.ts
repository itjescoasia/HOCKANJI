import { useState, useEffect, useCallback, useRef } from "react";
import { db, auth, removeUndefined } from "../lib/firebase";
import { doc, setDoc, onSnapshot } from "firebase/firestore";
import { getLocalDateString } from "../lib/dateUtils";

import { recordAudioListen } from "../utils/activityTracker";

export interface DailyStats {
  remembered?: number;
  wotdId?: string;
  reviewed: number;
  correct: number;
  mastered: number;
  newLearned: number;
  freeStudyTime?: number;
  wotdUpdatedAt?: number;
  audioListens?: number;
}

export interface UserStats {
  [dateString: string]: DailyStats;
}

export function useStudyStats() {
  const [stats, setStats] = useState<UserStats>(() => {
    try {
      const localStats = localStorage.getItem("kanji_srs_stats");
      return localStats ? JSON.parse(localStats) : {};
    } catch {
      return {};
    }
  });
  const statsRef = useRef<UserStats>(stats);
  statsRef.current = stats;

  const [isStatsLoaded, setIsStatsLoaded] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem("kanji_srs_stats"));
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;

    const unsubscribeAuth = auth.onAuthStateChanged((user) => {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = undefined;
      }

      if (user) {
        const statsRefDoc = doc(db, "users", user.uid, "userStats", "daily");
        unsubscribe = onSnapshot(
          statsRefDoc,
          (docSnap) => {
            if (docSnap.exists()) {
              const data = docSnap.data() as UserStats;
              statsRef.current = data;
              setStats(data);
              try {
                localStorage.setItem("kanji_srs_stats", JSON.stringify(data));
              } catch {}
            } else {
              statsRef.current = {};
              setStats({});
            }
            setIsStatsLoaded(true);
          },
          (error) => {
            console.error("Firestore useStudyStats error:", error);
            setIsStatsLoaded(true);
          },
        );
      } else {
        const localStats = localStorage.getItem("kanji_srs_stats");
        try {
          const parsed = localStats ? JSON.parse(localStats) : {};
          statsRef.current = parsed;
          setStats(parsed);
        } catch (e) {
          console.warn("Could not parse kanji_srs_stats from localStorage:", e);
          statsRef.current = {};
          setStats({});
        }
        setIsStatsLoaded(true);
      }
    });

    const handleAudioRecorded = (e: Event) => {
      const customEvt = e as CustomEvent;
      const date = customEvt.detail?.date || getLocalDateString();
      setStats((prevStats) => {
        const todayStats = prevStats[date] || {
          reviewed: 0,
          correct: 0,
          mastered: 0,
          newLearned: 0,
          remembered: 0,
          freeStudyTime: 0,
          audioListens: 0,
        };
        const next = {
          ...prevStats,
          [date]: {
            ...todayStats,
            audioListens: customEvt.detail?.count ?? ((todayStats.audioListens || 0) + 1),
          },
        };
        statsRef.current = next;
        return next;
      });
    };
    window.addEventListener('app-audio-listen-recorded', handleAudioRecorded);

    return () => {
      unsubscribeAuth();
      if (unsubscribe) unsubscribe();
      window.removeEventListener('app-audio-listen-recorded', handleAudioRecorded);
    };
  }, []);

  const recordReview = useCallback(async (
    isCorrect: boolean,
    isNewlyMastered: boolean,
    isNewCard?: boolean,
    isWellRemembered?: boolean,
  ) => {
    const today = getLocalDateString();
    const prevStats = statsRef.current;
    const todayStats = prevStats[today] || {
      reviewed: 0,
      correct: 0,
      mastered: 0,
      newLearned: 0,
      remembered: 0,
      freeStudyTime: 0,
    };

    const newTodayStats = {
      ...todayStats,
      reviewed: todayStats.reviewed + 1,
      correct: todayStats.correct + (isCorrect ? 1 : 0),
      mastered: todayStats.mastered + (isNewlyMastered ? 1 : 0),
      newLearned: (todayStats.newLearned || 0) + (isNewCard ? 1 : 0),
      remembered: (todayStats.remembered || 0) + (isWellRemembered ? 1 : 0),
    };

    const newStats = {
      ...prevStats,
      [today]: newTodayStats,
    };

    statsRef.current = newStats;
    setStats(newStats);

    if (auth.currentUser) {
      const statsDocRef = doc(
        db,
        "users",
        auth.currentUser.uid,
        "userStats",
        "daily",
      );
      const firestorePayload = {
        reviewed: newTodayStats.reviewed,
        correct: newTodayStats.correct,
        mastered: newTodayStats.mastered,
        newLearned: newTodayStats.newLearned,
        remembered: newTodayStats.remembered,
      };
      setDoc(statsDocRef, { [today]: removeUndefined(firestorePayload) }, { merge: true }).catch(
        (err) => console.error("Error saving stats:", err),
      );
    } else {
      try {
        localStorage.setItem("kanji_srs_stats", JSON.stringify(newStats));
      } catch {}
    }
  }, []);

  const recordFreeStudyTime = useCallback(async (seconds: number) => {
    if (seconds <= 0) return;
    const today = getLocalDateString();
    const prevStats = statsRef.current;
    const todayStats = prevStats[today] || {
      reviewed: 0,
      correct: 0,
      mastered: 0,
      newLearned: 0,
      freeStudyTime: 0,
    };

    const newTodayStats = {
      ...todayStats,
      freeStudyTime: (todayStats.freeStudyTime || 0) + seconds,
    };

    const newStats = {
      ...prevStats,
      [today]: newTodayStats,
    };

    statsRef.current = newStats;
    setStats(newStats);

    if (auth.currentUser) {
      const statsDocRef = doc(
        db,
        "users",
        auth.currentUser.uid,
        "userStats",
        "daily",
      );
      const firestorePayload = {
        freeStudyTime: newTodayStats.freeStudyTime,
      };
      setDoc(statsDocRef, { [today]: removeUndefined(firestorePayload) }, { merge: true }).catch(
        (err) => console.error("Error saving stats:", err),
      );
    } else {
      try {
        localStorage.setItem("kanji_srs_stats", JSON.stringify(newStats));
      } catch {}
    }
  }, []);

  const recordWordOfTheDay = useCallback(async (wotdId: string) => {
    const today = getLocalDateString();
    const prevStats = statsRef.current;
    const todayStats = prevStats[today] || {
      reviewed: 0,
      correct: 0,
      mastered: 0,
      newLearned: 0,
      freeStudyTime: 0,
      remembered: 0,
    };

    // Check if it's already recorded to prevent infinite loops / multiple writes
    if (todayStats.wotdId === wotdId) return;

    const newTodayStats = {
      ...todayStats,
      wotdId,
      wotdUpdatedAt: Date.now(),
    };

    const newStats = {
      ...prevStats,
      [today]: newTodayStats,
    };

    statsRef.current = newStats;
    setStats(newStats);

    if (auth.currentUser) {
      const statsDocRef = doc(
        db,
        "users",
        auth.currentUser.uid,
        "userStats",
        "daily",
      );
      const firestorePayload = {
        wotdId: newTodayStats.wotdId,
        wotdUpdatedAt: newTodayStats.wotdUpdatedAt,
      };
      setDoc(statsDocRef, { [today]: removeUndefined(firestorePayload) }, { merge: true }).catch(
        (err) => {
          console.error("Error saving stats:", err);
        },
      );
    } else {
      try {
        localStorage.setItem("kanji_srs_stats", JSON.stringify(newStats));
      } catch {}
    }
  }, []);

  return {
    stats,
    isStatsLoaded,
    recordReview,
    recordFreeStudyTime,
    recordWordOfTheDay,
    recordAudioListen,
  };
}
