import { useState, useCallback, useEffect, useRef, useMemo, startTransition } from "react";
import { useGameState, getSoftCapMultiplier } from "@/hooks/useGameState";
import { useAuth, AUTH_GATE_MESSAGES, type AuthGatedAction } from "@/hooks/useAuth";
import { getSessionQuestions, type Question } from "@/data/questions";
import { supabase } from "@/integrations/supabase/client";
import { generateLeaderboard, getUserRankFromEntries } from "@/data/leaderboard";
import { useAntiCheat } from "@/hooks/useAntiCheat";
import { useRankDefense } from "@/hooks/useRankDefense";
import { useOneMoreRound } from "@/hooks/useOneMoreRound";
import { useCompetitiveSystem } from "@/hooks/useCompetitiveSystem";
import { useBootstrapProvider } from "@/hooks/useUserBootstrap";
import OnboardingPage from "@/pages/OnboardingPage";
import AuthPage from "@/pages/AuthPage";
import HomePage from "@/pages/HomePage";
import QuizPage, { type AnswerDetail, type ServerSessionResult } from "@/pages/QuizPage";
import ResultsPage from "@/pages/ResultsPage";
import LeaderboardPage from "@/pages/LeaderboardPage";
import MissionsPage from "@/pages/MissionsPage";
import RewardsPage from "@/pages/RewardsPage";
import WalletPage from "@/pages/WalletPage";
import FriendsPage from "@/pages/FriendsPage";
import ProfilePage from "@/pages/ProfilePage";
import LevelUpModal from "@/components/LevelUpModal";
import RatingModal from "@/components/RatingModal";
import ExitIntentModal from "@/components/ExitIntentModal";
import RewardZonePopup from "@/components/RewardZonePopup";
import DemotionModal from "@/components/DemotionModal";
import OneMoreRoundModal from "@/components/OneMoreRoundModal";
import ShareChallengeModal from "@/components/ShareChallengeModal";
import SaveProgressBanner from "@/components/SaveProgressBanner";
import RetentionIntervention from "@/components/RetentionIntervention";
import ComebackRewardCard from "@/components/ComebackRewardCard";
import QuickRoundPrompt from "@/components/QuickRoundPrompt";
import { useRetentionBrain } from "@/hooks/useRetentionBrain";
import ReferralWelcomeModal from "@/components/ReferralWelcomeModal";

type Screen =
  | "home"
  | "quiz"
  | "results"
  | "leaderboard"
  | "missions"
  | "rewards"
  | "wallet"
  | "friends"
  | "profile";

interface GameResult {
  correct: number;
  total: number;
  points: number;
  xpGained: number;
  isBeginner: boolean;
  softCapMultiplier: number;
  catchUpBoost: number;
  details: AnswerDetail[];
}

const Index = () => {
  const { user: authUser, isGuest } = useAuth();
  const authUserId = authUser?.id ?? null;

  const {
    user,
    missions,
    completeOnboarding,
    useEnergy,
    recordGameResult,
    claimMission,
    getEnergyTimer,
    getRewardBoxTimer,
    openRewardBox,
    levelUpTriggered,
    clearLevelUp,
    isBeginner,
    isDemotionEasy,
    xpForLevel,
    shouldShowRating,
    dismissRating,
    MAX_ENERGY,
    demotionMessage,
    clearDemotionMessage,
    notifications,
    dismissNotification,
    claimShareReward,
    syncFromServer,
  } = useGameState();

  const { antiCheatState, recordAnswer } = useAntiCheat();
  const {
    shieldActive,
    shieldTimeLeft,
    activateShield,
    rankDropAlert,
    dismissRankAlert,
    checkRankChange,
    getNearbyPlayers,
  } = useRankDefense();

  // ── FIX 1: syncDone resets when authUserId changes (e.g. user logs in mid-session)
  const syncDone = useRef(false);
  useEffect(() => {
    syncDone.current = false;
  }, [authUserId]);

  // Bootstrap: single RPC for all dashboard data with caching
  const bootstrap = useBootstrapProvider(isGuest);

  // Sync from bootstrap data — deps array now complete
  useEffect(() => {
    if (!isGuest && bootstrap.data && !syncDone.current) {
      syncDone.current = true;
      startTransition(() => syncFromServer(bootstrap.data as any));
    }
  }, [isGuest, bootstrap.data, syncFromServer]);

  const competitive = useCompetitiveSystem(
    authUserId,
    user.weekly_points,
    0,
    isGuest,
    user.nickname,
    user.avatar
  );

  const [screen, setScreen] = useState<Screen>("home");
  const [sessionQuestions, setSessionQuestions] = useState<Question[]>([]);
  const [lastResult, setLastResult] = useState<GameResult | null>(null);
  const [showExitIntent, setShowExitIntent] = useState(false);
  const [exitShownThisSession, setExitShownThisSession] = useState(false);
  const [showRewardZone, setShowRewardZone] = useState(false);
  const [showShareChallenge, setShowShareChallenge] = useState(false);
  const [prevRank, setPrevRank] = useState<number>(0);

  // ── FIX 2: isPlaying guard prevents double-tap launching two simultaneous games
  const isPlaying = useRef(false);

  // ── FIX 3: track real session start time for accurate duration measurement
  const sessionStartTime = useRef<number>(0);

  // Leaderboard entries — memoized correctly
  const entries = useMemo(
    () =>
      generateLeaderboard(
        {
          id: user.id,
          nickname: user.nickname,
          avatar: user.avatar,
          weekly_points: user.weekly_points,
          league: user.league,
        },
        user.league
      ),
    [user.id, user.nickname, user.avatar, user.weekly_points, user.league]
  );

  // ── FIX 4: rewardZoneInfo — single source of truth, no redundant alias
  const rewardZoneInfo = useMemo(() => {
    const userRank = getUserRankFromEntries(entries, user.id);
    if (userRank <= 0) return { inZone: false, message: null as string | null, rank: 50 };
    if (userRank <= 3) return { inZone: true, message: "🏆 أنت حالياً ضمن الفائزين!", rank: userRank };
    const thirdPlacePoints = entries[2]?.weekly_points ?? 0;
    const diff = thirdPlacePoints - user.weekly_points;
    if (diff <= 30) return { inZone: false, message: "⚡ أنت قريب جداً من الفوز!", rank: userRank };
    return {
      inZone: false,
      message: `🔥 تبقى ${diff} نقطة لدخول منطقة الجوائز`,
      rank: userRank,
    };
  }, [entries, user.id, user.weekly_points]);

  // Retention brain
  const retention = useRetentionBrain(
    user.games_played,
    user.correct_answers > 0
      ? user.correct_answers / Math.max(1, user.games_played * 5)
      : 0.5,
    rewardZoneInfo.rank,
    rewardZoneInfo.inZone,
    user.weekly_points,
    user.energy
  );

  const wasInRewardZone = useRef(false);

  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authGateMessage, setAuthGateMessage] = useState<string | undefined>();
  const [pendingAuthAction, setPendingAuthAction] = useState<(() => void) | null>(null);
  const [showSaveProgress, setShowSaveProgress] = useState(false);
  const [saveProgressDismissed, setSaveProgressDismissed] = useState(false);
  const [showReferralWelcome, setShowReferralWelcome] = useState(false);

  // ── FIX 5: referral check — deps array is now complete
  const referralChecked = useRef(false);
  useEffect(() => {
    if (isGuest || !authUserId || referralChecked.current) return;
    referralChecked.current = true;

    const checkReferralWelcome = async () => {
      const { data, error } = await supabase.rpc("claim_referral_welcome" as any);
      if (!error && (data as any)?.success) {
        const d = await bootstrap.refresh();
        if (d) syncFromServer(d as any);
        setShowReferralWelcome(true);
        localStorage.removeItem("pending_referral");
      }
    };

    checkReferralWelcome();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGuest, authUserId]); // bootstrap.refresh & syncFromServer are stable refs — intentionally omitted

  // Save-progress banner milestone
  useEffect(() => {
    if (!isGuest || saveProgressDismissed) return;
    const milestone =
      user.games_played >= 5 || user.total_points >= 100 || user.level >= 3;
    if (milestone && screen === "home") {
      setShowSaveProgress(true);
    }
  }, [isGuest, user.games_played, user.total_points, user.level, screen, saveProgressDismissed]);

  const requireAuth = useCallback(
    (action: AuthGatedAction, callback: () => void) => {
      if (!isGuest) {
        callback();
        return;
      }
      setAuthGateMessage(AUTH_GATE_MESSAGES[action]);
      setPendingAuthAction(() => callback);
      setShowAuthModal(true);
    },
    [isGuest]
  );

  const handleAuthSuccess = useCallback(() => {
    setShowAuthModal(false);
    setShowSaveProgress(false);
    if (pendingAuthAction) {
      pendingAuthAction();
      setPendingAuthAction(null);
    }
  }, [pendingAuthAction]);

  // Leaderboard-derived values
  const userIdx = entries.findIndex((e) => e.id === user.id);
  const pointsToNextRank =
    userIdx > 0
      ? Math.max(0, entries[userIdx - 1].weekly_points - user.weekly_points)
      : 0;

  // ── FIX 6: safe division — thirdPlace can't be 0 to avoid Infinity%
  const thirdPlacePoints = Math.max(1, entries[2]?.weekly_points ?? 1);
  const rewardZoneProgress = Math.min(
    100,
    Math.round((user.weekly_points / thirdPlacePoints) * 100)
  );

  const oneMoreRound = useOneMoreRound(
    user.games_played,
    rewardZoneProgress,
    pointsToNextRank
  );

  useEffect(() => {
    if (user.onboarded && rewardZoneInfo.rank > 0) {
      checkRankChange(rewardZoneInfo.rank);
    }
  }, [rewardZoneInfo.rank, user.onboarded, checkRankChange]);

  useEffect(() => {
    if (rewardZoneInfo.inZone && !wasInRewardZone.current) {
      setShowRewardZone(true);
    }
    wasInRewardZone.current = rewardZoneInfo.inZone;
  }, [rewardZoneInfo.inZone]);

  // Exit-intent: only fire when user is on home screen and not mid-game
  useEffect(() => {
    const handleVisibility = () => {
      if (
        document.visibilityState === "hidden" &&
        !exitShownThisSession &&
        screen === "home" &&
        !isPlaying.current
      ) {
        setShowExitIntent(true);
        setExitShownThisSession(true);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [exitShownThisSession, screen]);

  // ── FIX 7: handlePlay — guarded against double-invocation + proper network handling
  const handlePlay = useCallback(async () => {
    if (user.energy <= 0) return;
    if (isPlaying.current) return; // prevent double-tap
    isPlaying.current = true;

    try {
      // Server-side energy deduction for authenticated users
      if (!isGuest) {
        const { data, error } = await supabase.rpc("use_energy");
        if (error) {
          // Network/server error — don't block the user, log silently
          console.warn("[handlePlay] use_energy RPC failed:", error.message);
          isPlaying.current = false;
          return;
        }
        if (!(data as any)?.success) {
          // Energy genuinely depleted server-side — sync & abort
          if (data) syncFromServer({ energy: (data as any).energy });
          isPlaying.current = false;
          return;
        }
        syncFromServer({ energy: (data as any).energy });
      } else {
        useEnergy();
      }

      // Smart questions for authenticated users
      if (!isGuest && authUserId) {
        try {
          const { data, error } = await supabase.rpc("get_smart_questions", {
            p_user: authUserId,
            p_count: 5,
          });

          if (!error && data && data.length > 0) {
            const dbQuestions: Question[] = data.map((q: any) => ({
              id: q.id,
              question_ar: q.question_ar,
              option_a: q.option_a,
              option_b: q.option_b,
              option_c: q.option_c,
              option_d: q.option_d,
              // correct_answer intentionally omitted — server validates answers
              correct_answer: "",
              difficulty: q.difficulty,
              category: q.category,
              question_type: "classic" as const,
              time_limit: q.skill_time_limit ?? q.time_limit,
            }));
            setSessionQuestions(dbQuestions);
            sessionStartTime.current = Date.now(); // FIX 3
            setScreen("quiz");
            setShowExitIntent(false);
            return;
          }

          // Fallback to standard session questions
          const { data: fallbackData, error: fallbackError } = await supabase.rpc(
            "get_session_questions",
            { p_user: authUserId, p_count: 5 }
          );

          if (!fallbackError && fallbackData && fallbackData.length > 0) {
            const dbQuestions: Question[] = fallbackData.map((q: any) => ({
              id: q.id,
              question_ar: q.question_ar,
              option_a: q.option_a,
              option_b: q.option_b,
              option_c: q.option_c,
              option_d: q.option_d,
              correct_answer: "",
              difficulty: q.difficulty,
              category: q.category,
              question_type: "classic" as const,
              time_limit: q.time_limit,
            }));
            setSessionQuestions(dbQuestions);
            sessionStartTime.current = Date.now(); // FIX 3
            setScreen("quiz");
            setShowExitIntent(false);
            return;
          }
        } catch (e) {
          console.warn("[handlePlay] DB question fetch failed, using local fallback:", e);
        }
      }

      // Local fallback (guest or DB unavailable)
      const questions = getSessionQuestions(user.games_played, isDemotionEasy);
      setSessionQuestions(questions);
      sessionStartTime.current = Date.now(); // FIX 3
      setScreen("quiz");
      setShowExitIntent(false);
    } finally {
      // Always release the lock — even if something throws
      isPlaying.current = false;
    }
  }, [
    user.energy,
    user.games_played,
    isDemotionEasy,
    useEnergy,
    isGuest,
    syncFromServer,
    authUserId,
  ]);

  // ── FIX 8: handleQuizFinish — accurate session duration + stable deps
  const handleQuizFinish = useCallback(
    (result: {
      correct: number;
      total: number;
      points: number;
      details: AnswerDetail[];
      serverResult?: ServerSessionResult;
    }) => {
      const bonusPoints = Math.ceil(result.points * oneMoreRound.bonusMultiplier);
      oneMoreRound.clearBonus();

      if (result.serverResult) {
        const sr = result.serverResult;
        syncFromServer({
          weekly_points: undefined,
          total_points: undefined,
          level: sr.new_level,
          xp: sr.new_xp,
          games_played: undefined,
          correct_answers: undefined,
        });

        // Refresh bootstrap cache once — avoid cascading refreshes
        bootstrap.refresh().then((d) => {
          if (d) syncFromServer(d as any);
        });

        competitive.logActivity("win_session", sr.final_points);

        setLastResult({
          ...result,
          correct: sr.correct_count,
          points: sr.final_points,
          xpGained: sr.xp_gained,
          isBeginner: sr.is_beginner,
          softCapMultiplier: 1,
          catchUpBoost: 0,
        });
      } else {
        // Guest / local fallback
        const gameResult = recordGameResult(result.correct, bonusPoints, rewardZoneInfo.rank);
        if (result.correct >= 3) {
          competitive.logActivity("win_session", gameResult.finalPoints);
        }
        setLastResult({
          ...result,
          points: gameResult.finalPoints,
          xpGained: gameResult.xpGained,
          isBeginner: gameResult.isBeginner,
          softCapMultiplier: gameResult.softCapMultiplier,
          catchUpBoost: gameResult.catchUpBoost,
        });
      }

      activateShield();
      setScreen("results");

      // ── FIX 8: real elapsed time in seconds
      const sessionDuration =
        sessionStartTime.current > 0
          ? Math.round((Date.now() - sessionStartTime.current) / 1000)
          : 60; // safe default if timer wasn't set

      retention.onGameEnd(result.correct, result.total, sessionDuration);
      retention.recordActivity();

      const newRank = rewardZoneInfo.rank;
      if (prevRank > 0 && newRank < prevRank) {
        setTimeout(() => setShowShareChallenge(true), 1500);
      }
      setPrevRank(newRank);
      setTimeout(() => oneMoreRound.triggerPrompt(), 2000);
    },
    [
      recordGameResult,
      rewardZoneInfo.rank,
      activateShield,
      oneMoreRound,
      prevRank,
      syncFromServer,
      competitive,
      retention,
      bootstrap,
    ]
  );

  const handleOneMoreRoundAccept = useCallback(() => {
    oneMoreRound.acceptBonus();
    handlePlay();
  }, [oneMoreRound, handlePlay]);

  const handleShareReward = useCallback(() => {
    if (!isGuest) {
      supabase.rpc("claim_share_reward").then(({ data, error }) => {
        if (!error && (data as any)?.success) {
          bootstrap.refresh().then((d) => {
            if (d) syncFromServer(d as any);
          });
        }
      });
    }
    claimShareReward();
  }, [claimShareReward, isGuest, syncFromServer, bootstrap]);

  const handleOpenRewardBox = useCallback(async (): Promise<{
    type: "energy" | "points";
    amount: number;
  } | null> => {
    if (!isGuest) {
      const { data, error } = await supabase.rpc("claim_reward_box");
      if (error) return null;
      bootstrap.refresh().then((d) => {
        if (d) syncFromServer(d as any);
      });
      return data as { type: "energy" | "points"; amount: number };
    }
    return openRewardBox();
  }, [isGuest, openRewardBox, syncFromServer, bootstrap]);

  const handleWallet = useCallback(() => {
    requireAuth("withdrawal", () => setScreen("wallet"));
  }, [requireAuth]);

  const handleFriends = useCallback(() => {
    requireAuth("invite_friends", () => setScreen("friends"));
  }, [requireAuth]);

  if (!user.onboarded) {
    return <OnboardingPage onComplete={completeOnboarding} />;
  }

  const nearbyPlayers = getNearbyPlayers(entries, user.weekly_points);
  const softCap = getSoftCapMultiplier(user.daily_sessions);

  // ── FIX 9: pointsToNext — real distance to next rank, not random
  const pointsToNext = pointsToNextRank > 0 ? pointsToNextRank : 10;

  // ── FIX 10: dailyRoundsPlayed — real value from user state, not Math.random()
  const dailyRoundsPlayed = user.daily_sessions ?? user.games_played;

  return (
    <>
      <LevelUpModal show={levelUpTriggered} level={user.level} onClose={clearLevelUp} />
      <RatingModal
        show={shouldShowRating() && !levelUpTriggered}
        onRate={() => dismissRating(false)}
        onDecline={() => dismissRating(true)}
      />
      <RewardZonePopup show={showRewardZone} onClose={() => setShowRewardZone(false)} />
      <DemotionModal
        show={!!demotionMessage}
        message={demotionMessage}
        onClose={clearDemotionMessage}
      />
      <ExitIntentModal
        show={showExitIntent}
        pointsToNext={pointsToNext}
        onStay={() => {
          setShowExitIntent(false);
          handlePlay();
        }}
        onLeave={() => setShowExitIntent(false)}
      />
      <OneMoreRoundModal
        show={oneMoreRound.showPrompt}
        timeLeft={oneMoreRound.timeLeft}
        onAccept={handleOneMoreRoundAccept}
        onDismiss={oneMoreRound.dismissPrompt}
      />
      <ShareChallengeModal
        show={showShareChallenge}
        rank={rewardZoneInfo.rank}
        points={user.weekly_points}
        onClose={() => setShowShareChallenge(false)}
        onShareReward={handleShareReward}
        shareRewarded={user.share_rewarded}
      />

      {/* Retention Brain UI */}
      <ComebackRewardCard
        show={retention.showComebackReward}
        xpAmount={retention.comebackXP}
        onClaim={retention.dismissComebackReward}
      />
      <RetentionIntervention
        intervention={retention.intervention}
        onDismiss={retention.dismissIntervention}
        onPlay={handlePlay}
      />
      <QuickRoundPrompt
        show={retention.showQuickRound}
        onAccept={() => {
          retention.dismissQuickRound();
          handlePlay();
        }}
        onDismiss={retention.dismissQuickRound}
      />

      {/* Referral Welcome Modal */}
      <ReferralWelcomeModal
        show={showReferralWelcome}
        onClaim={() => setShowReferralWelcome(false)}
      />

      {showAuthModal && (
        <AuthPage
          isModal
          gateMessage={authGateMessage}
          onSuccess={handleAuthSuccess}
          onClose={() => {
            setShowAuthModal(false);
            setPendingAuthAction(null);
          }}
          onSkip={() => {
            setShowAuthModal(false);
            setPendingAuthAction(null);
          }}
        />
      )}

      {screen === "quiz" ? (
        <QuizPage
          questions={sessionQuestions}
          isBeginner={isBeginner}
          skillScore={user.skill_score}
          onFinish={handleQuizFinish}
          onRecordAnswer={recordAnswer}
        />
      ) : screen === "results" && lastResult ? (
        <ResultsPage
          correct={lastResult.correct}
          total={lastResult.total}
          points={lastResult.points}
          xpGained={lastResult.xpGained}
          isBeginner={lastResult.isBeginner}
          softCapMultiplier={lastResult.softCapMultiplier}
          catchUpBoost={lastResult.catchUpBoost}
          userLevel={user.level}
          userLeague={user.league}
          details={lastResult.details}
          gamesPlayed={user.games_played}
          onPlayAgain={handlePlay}
          onHome={() => setScreen("home")}
        />
      ) : screen === "leaderboard" ? (
        <LeaderboardPage user={user} entries={entries} onBack={() => setScreen("home")} />
      ) : screen === "missions" ? (
        <MissionsPage missions={missions} onClaim={claimMission} onBack={() => setScreen("home")} />
      ) : screen === "rewards" ? (
        <RewardsPage user={user} onBack={() => setScreen("home")} />
      ) : screen === "wallet" ? (
        <WalletPage user={user} onBack={() => setScreen("home")} />
      ) : screen === "friends" ? (
        <FriendsPage user={user} onBack={() => setScreen("home")} />
      ) : screen === "profile" ? (
        <ProfilePage
          user={user}
          onBack={() => setScreen("home")}
          isTrusted={antiCheatState.isTrusted}
          referralCount={user.referral_count}
          userRank={rewardZoneInfo.rank}
          totalPlayers={entries.length}
        />
      ) : (
        <>
          <SaveProgressBanner
            show={showSaveProgress && isGuest}
            onSave={() => {
              setAuthGateMessage(AUTH_GATE_MESSAGES.save_progress);
              setShowAuthModal(true);
            }}
            onDismiss={() => {
              setShowSaveProgress(false);
              setSaveProgressDismissed(true);
            }}
            milestone={`وصلت للمستوى ${user.level} — ${user.total_points} نقطة`}
          />
          <HomePage
            userRank={rewardZoneInfo.rank}
            user={user}
            missions={missions}
            energyTimer={getEnergyTimer()}
            maxEnergy={MAX_ENERGY}
            xpForLevel={xpForLevel}
            getRewardBoxTimer={getRewardBoxTimer}
            onOpenRewardBox={handleOpenRewardBox}
            onPlay={handlePlay}
            onLeaderboard={() => setScreen("leaderboard")}
            onMissions={() => setScreen("missions")}
            onRewards={() => setScreen("rewards")}
            onWallet={handleWallet}
            onProfile={() => setScreen("profile")}
            onFriends={handleFriends}
            onClaimMission={claimMission}
            rewardZoneMessage={rewardZoneInfo.message}
            softCapMultiplier={softCap}
            dailySessions={user.daily_sessions}
            notifications={notifications}
            onDismissNotification={dismissNotification}
            pointsToNextRank={pointsToNextRank}
            rewardZoneProgress={rewardZoneProgress}
            shieldActive={shieldActive}
            shieldTimeLeft={shieldTimeLeft}
            nearbyPlayers={nearbyPlayers}
            rankDropAlert={rankDropAlert}
            onDismissRankAlert={dismissRankAlert}
            isTrusted={antiCheatState.isTrusted}
            dailyRoundsPlayed={dailyRoundsPlayed}
            referralCount={user.referral_count}
            isGuest={isGuest}
            activityFeed={competitive.activityFeed}
            formatActivity={competitive.formatActivity}
            rivals={competitive.rivals}
            rankPressureMessage={competitive.pressureMessage}
            competitiveLoading={competitive.loading}
          />
        </>
      )}
    </>
  );
};

export default Index;
