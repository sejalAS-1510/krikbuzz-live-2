import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ClipboardList,
  MessageSquareText,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import Navbar from '../components/layout/Navbar.jsx';
import MobileBottomNav from '../components/layout/MobileBottomNav.jsx';
import MatchScoreboard from '../components/match/MatchScoreboard.jsx';
import StickyScoreBar from '../components/match/StickyScoreBar.jsx';
import ActivePlayersBar from '../components/match/ActivePlayersBar.jsx';
import CurrentOver from '../components/match/CurrentOver.jsx';
import Scorecard from '../components/match/Scorecard.jsx';
import CommentaryFeed from '../components/match/CommentaryFeed.jsx';
import PredictionCard from '../components/predictions/PredictionCard.jsx';
import LeaderboardModal from '../components/predictions/LeaderboardModal.jsx';
import EngagementPanel from '../components/engagement/EngagementPanel.jsx';
import AskMatch from '../components/ai/AskMatch.jsx';
import FanChat from '../components/chat/FanChat.jsx';
import LoadingSkeleton from '../components/common/LoadingSkeleton.jsx';
import ErrorState from '../components/common/ErrorState.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useLiveMatch } from '../hooks/useLiveMatch.js';
import { usePredictions } from '../hooks/usePredictions.js';
import { useLeaderboard } from '../hooks/useLeaderboard.js';
import { useChat } from '../hooks/useChat.js';
import { formatOfflineTimestamp } from '../utils/offlineScorecard.js';

const IS_EXPLICIT_DEV_PREVIEW =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('preview') === 'mock';

const DESKTOP_TABS = [
  { id: 'commentary', label: 'Commentary', icon: MessageSquareText },
  { id: 'scorecard', label: 'Scorecard', icon: ClipboardList },
];

const VALID_MOBILE_TABS = new Set(['live', 'scorecard', 'predict', 'chat', 'ai']);

const PREVIEW_OPTIONS = [
  { id: 'secondInningsChase', label: 'Chase' },
  { id: 'firstInnings', label: '1st Inn' },
  { id: 'completed', label: 'Completed' },
  { id: 'empty', label: 'Empty' },
  { id: 'loading', label: 'Loading' },
  { id: 'connectionLost', label: 'Offline' },
  { id: 'error', label: 'Error' },
];

function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(min-width: 1024px)').matches
      : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = (event) => setIsDesktop(event.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  return isDesktop;
}

export default function MatchCentrePage() {
  const { isAuthenticated, token, sessionError, retrySession, logout } = useAuth();
  const isDesktop = useIsDesktop();
  const [searchParams, setSearchParams] = useSearchParams();
  const [desktopTab, setDesktopTab] = useState('commentary');
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [scoreboardInView, setScoreboardInView] = useState(true);
  const [activeLiveEvent, setActiveLiveEvent] = useState(null);
  const [scorecardInningsIndex, setScorecardInningsIndex] = useState(null);
  const scoreboardRef = useRef(null);
  const lastAnimatedSeqRef = useRef(0);
  const eventTimerRef = useRef(null);

  const tabParam = searchParams.get('tab');
  const mobileTab = VALID_MOBILE_TABS.has(tabParam) ? tabParam : 'live';

  const handleMobileTabChange = (nextTab) => {
    if (!VALID_MOBILE_TABS.has(nextTab) || nextTab === mobileTab) return;
    const next = new URLSearchParams(searchParams);
    if (nextTab === 'live') {
      next.delete('tab');
    } else {
      next.set('tab', nextTab);
    }
    setSearchParams(next);
  };

  // Real live match data — single instance across all mobile/desktop views
  const live = useLiveMatch('demo', { enabled: !IS_EXPLICIT_DEV_PREVIEW });

  // Explicit opt-in dev preview mode (?preview=mock in dev only; tree-shaken in prod)
  const [previewModule, setPreviewModule] = useState(null);
  const [previewKey, setPreviewKey] = useState('secondInningsChase');
  const [previewLoading, setPreviewLoading] = useState(IS_EXPLICIT_DEV_PREVIEW);

  useEffect(() => {
    if (!IS_EXPLICIT_DEV_PREVIEW) {
      return undefined;
    }

    let cancelled = false;
    import('../mocks/matchData.js')
      .then((mod) => {
        if (!cancelled) {
          setPreviewModule(mod);
          setPreviewLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Trigger restrained animations strictly once per genuinely new live delivery
  useEffect(() => {
    const evt = live.liveEvent;
    if (!evt) {
      return undefined;
    }
    if (evt.seq <= lastAnimatedSeqRef.current) {
      return undefined;
    }
    lastAnimatedSeqRef.current = evt.seq;
    setActiveLiveEvent(evt);

    if (eventTimerRef.current !== null) {
      window.clearTimeout(eventTimerRef.current);
    }
    eventTimerRef.current = window.setTimeout(() => {
      setActiveLiveEvent(null);
      eventTimerRef.current = null;
    }, 1900);

    return undefined;
  }, [live.liveEvent]);

  useEffect(
    () => () => {
      if (eventTimerRef.current !== null) {
        window.clearTimeout(eventTimerRef.current);
      }
    },
    []
  );

  // Clear temporary event state when leaving the mobile Live screen so returning never replays it
  useEffect(() => {
    if (!isDesktop && mobileTab !== 'live') {
      setActiveLiveEvent(null);
      if (eventTimerRef.current !== null) {
        window.clearTimeout(eventTimerRef.current);
        eventTimerRef.current = null;
      }
    }
  }, [isDesktop, mobileTab]);

  // Reset scroll cleanly when switching mobile bottom-nav destinations
  useEffect(() => {
    if (!isDesktop) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [mobileTab, isDesktop]);

  const previewFixture = (() => {
    if (!IS_EXPLICIT_DEV_PREVIEW || !previewModule) return null;
    if (previewKey === 'connectionLost') {
      return previewModule.MOCK_FIXTURES.secondInningsChase;
    }
    return previewModule.MOCK_FIXTURES[previewKey] || previewModule.MOCK_FIXTURES.secondInningsChase;
  })();

  const activeMatch = IS_EXPLICIT_DEV_PREVIEW ? previewFixture?.match || null : live.match;
  const activeBalls = IS_EXPLICIT_DEV_PREVIEW ? previewFixture?.balls || [] : live.balls;
  const isLoading = IS_EXPLICIT_DEV_PREVIEW
    ? previewLoading || previewKey === 'loading'
    : live.loading;
  const isError = IS_EXPLICIT_DEV_PREVIEW
    ? previewKey === 'error'
    : Boolean(live.error) && !live.match;
  const connectionStatus = IS_EXPLICIT_DEV_PREVIEW
    ? previewKey === 'connectionLost'
      ? 'offline'
      : 'live'
    : live.connectionStatus;

  const predictionState = usePredictions({
    matchId: 'demo',
    match: activeMatch,
    token,
    isAuthenticated,
    connectionStatus,
    lastSettlementEvent: live.lastSettlementEvent,
    enabled: !IS_EXPLICIT_DEV_PREVIEW,
  });

  const leaderboardState = useLeaderboard({
    matchId: 'demo',
    leaderboardUpdate: live.leaderboardUpdate,
    connectionStatus,
    enabled: !IS_EXPLICIT_DEV_PREVIEW,
  });

  const chatState = useChat({
    matchId: 'demo',
    token,
    lastChatMessage: live.lastChatMessage,
    connectionStatus,
    enabled: !IS_EXPLICIT_DEV_PREVIEW,
  });
  const isDisconnected =
    Boolean(activeMatch) &&
    (connectionStatus === 'offline' || connectionStatus === 'reconnecting' || (!IS_EXPLICIT_DEV_PREVIEW && live.isOfflineSnapshot));
  const isOffline =
    connectionStatus === 'offline' || (!IS_EXPLICIT_DEV_PREVIEW && live.isOfflineSnapshot);
  const savedAtLabel = !IS_EXPLICIT_DEV_PREVIEW
    ? formatOfflineTimestamp(live.savedAt || activeMatch?.updatedAt)
    : '';

  // Count available innings to reset preserved selection cleanly on new cycle / match
  const inningsCount =
    (activeMatch?.state?.completedInnings?.length || 0) +
    (activeMatch?.state?.currentInnings && activeMatch?.state?.status !== 'completed' ? 1 : 0);

  useEffect(() => {
    setScorecardInningsIndex(null);
    setActiveLiveEvent(null);
    if (eventTimerRef.current !== null) {
      window.clearTimeout(eventTimerRef.current);
      eventTimerRef.current = null;
    }
  }, [activeMatch?.matchId, activeMatch?.cycleId]);

  // When reopening offline from a saved scorecard (no live commentary buffer), show Scorecard immediately on desktop
  useEffect(() => {
    if (!IS_EXPLICIT_DEV_PREVIEW && live.isOfflineSnapshot && activeBalls.length === 0) {
      setDesktopTab('scorecard');
    }
  }, [live.isOfflineSnapshot, activeBalls.length]);

  const effectiveLiveEvent =
    !IS_EXPLICIT_DEV_PREVIEW && !isDisconnected ? activeLiveEvent : null;

  const effectiveScorecardIndex =
    scorecardInningsIndex !== null && scorecardInningsIndex < inningsCount
      ? scorecardInningsIndex
      : Math.max(0, inningsCount - 1);

  const showMobileFullScreen =
    !isDesktop &&
    !isLoading &&
    !isError &&
    Boolean(activeMatch) &&
    (mobileTab === 'chat' || mobileTab === 'ai');

  const showMobileSubScreenBar =
    !isDesktop && !isLoading && !isError && Boolean(activeMatch) && mobileTab !== 'live';

  useEffect(() => {
    if (showMobileSubScreenBar) {
      setScoreboardInView(false);
      return undefined;
    }

    const node = scoreboardRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setScoreboardInView(true);
      return undefined;
    }

    const getRootMargin = () =>
      window.innerWidth >= 768 ? '-65px 0px 0px 0px' : '-57px 0px 0px 0px';

    const observer = new IntersectionObserver(
      ([entry]) => {
        setScoreboardInView(entry.isIntersecting);
      },
      {
        rootMargin: getRootMargin(),
        threshold: 0,
      }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [activeMatch?.matchId, isLoading, isError, isDesktop, mobileTab, showMobileSubScreenBar]);

  const leaderboardEntries = IS_EXPLICIT_DEV_PREVIEW
    ? previewModule && previewKey !== 'empty'
      ? previewModule.MOCK_LEADERBOARD || []
      : []
    : leaderboardState.entries;

  const chatMessages =
    IS_EXPLICIT_DEV_PREVIEW && previewModule && previewKey !== 'empty'
      ? previewModule.MOCK_CHAT_MESSAGES || []
      : [];

  const aiUnavailable = isDisconnected;
  const aiUnavailableMessage = 'Ask AI is paused while offline.';
  const chatError =
    IS_EXPLICIT_DEV_PREVIEW && isDisconnected ? 'Chat temporarily paused while offline.' : '';

  const handleRetry = () => {
    if (IS_EXPLICIT_DEV_PREVIEW) {
      setPreviewKey('secondInningsChase');
    } else {
      live.retry();
    }
  };

  const renderDisconnectBanner = () =>
    isDisconnected ? (
      <div
        role="alert"
        data-testid="offline-scorecard-banner"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FBBF24]/40 bg-[#FBBF24]/10 px-3.5 py-2.5 text-xs text-[#FDE68A]"
      >
        <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
          <span className="flex items-center gap-2 font-semibold">
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            {isOffline
              ? 'Offline — Last saved scorecard'
              : `Reconnecting to live feed${
                  !IS_EXPLICIT_DEV_PREVIEW && live.reconnectAttempt > 0
                    ? ` (attempt ${live.reconnectAttempt})`
                    : ''
                }`}
          </span>
          {savedAtLabel && (
            <span className="text-[11px] font-normal text-[#FDE68A]/85 sm:pl-1">
              <span className="hidden sm:inline" aria-hidden="true">· </span>
              Updated {savedAtLabel}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleRetry}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-[#FBBF24]/40 bg-[#080F1A] px-2.5 font-semibold hover:bg-[#111C2B]"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Retry now
        </button>
      </div>
    ) : null;

  return (
    <div
      className={`flex flex-col bg-[#080D17] text-[#F8FAFC] ${
        showMobileFullScreen ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
      }`}
    >
      <Navbar onOpenLeaderboard={() => setLeaderboardOpen(true)} />

      {/* Compact live score summary: fixed on scroll (desktop & mobile Live), sticky-flow on mobile sub-screens */}
      {!isLoading && !isError && activeMatch && (
        <StickyScoreBar
          match={activeMatch}
          visible={showMobileSubScreenBar ? true : !scoreboardInView}
          stickyFlow={showMobileSubScreenBar}
          isPreview={IS_EXPLICIT_DEV_PREVIEW}
          connectionStatus={connectionStatus}
        />
      )}

      <main
        className={
          showMobileFullScreen
            ? 'mx-auto flex min-h-0 w-full max-w-[1320px] flex-1 flex-col px-3.5 pt-3 pb-[calc(64px+env(safe-area-inset-bottom,0px)+12px)] sm:px-6'
            : 'mx-auto w-full max-w-[1320px] flex-1 px-3.5 pt-4 pb-[calc(64px+env(safe-area-inset-bottom,0px)+20px)] sm:px-6 sm:pt-5 lg:pb-6'
        }
      >
        {sessionError && !isAuthenticated && !showMobileFullScreen && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/10 px-4 py-3 text-sm text-[#FDE68A]"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" aria-hidden="true" />
              <span>{sessionError}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={retrySession}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#FBBF24]/40 bg-[#080F1A] px-3 text-xs font-semibold text-[#FDE68A] hover:bg-[#111C2B]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry
              </button>
              <button
                type="button"
                onClick={logout}
                className="inline-flex min-h-[36px] items-center rounded-lg px-3 text-xs font-medium text-[#A3B1C6] hover:text-[#F8FAFC]"
              >
                Clear session
              </button>
            </div>
          </div>
        )}

        {/* Opt-in dev-only fixture switcher (?preview=mock in development only) */}
        {IS_EXPLICIT_DEV_PREVIEW && !showMobileFullScreen && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[#2A3E59] bg-[#0C1523] px-3 py-2 text-xs">
            <span className="font-medium text-[#A8B5C7]">
              Dev preview mode <span className="text-[#10B981]">(mock fixtures only)</span>
            </span>
            <div
              className="scroll-thin flex items-center gap-1 overflow-x-auto"
              role="group"
              aria-label="Preview match state"
            >
              {PREVIEW_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={previewKey === opt.id}
                  onClick={() => setPreviewKey(opt.id)}
                  className={`shrink-0 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                    previewKey === opt.id
                      ? 'border-[#10B981] bg-[#10B981]/15 text-[#6EE7B7]'
                      : 'border-white/[0.08] bg-[#111827] text-[#A8B5C7] hover:text-[#F8FAFC]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {isLoading && <LoadingSkeleton />}

        {isError && (
          <ErrorState
            headingTag="h1"
            title={
              !IS_EXPLICIT_DEV_PREVIEW && connectionStatus === 'offline'
                ? 'Offline — No saved scorecard'
                : 'Unable to load live match'
            }
            description={
              IS_EXPLICIT_DEV_PREVIEW
                ? 'Preview error state: verify your connection or retry loading the match centre.'
                : live.error || 'Could not reach the match service right now.'
            }
            onRetry={handleRetry}
          />
        )}

        {!isLoading && !isError && activeMatch && isDesktop && (
          /* Desktop layout (unchanged from Tasks 11.1A & 11.1B) */
          <div className="space-y-5">
            {renderDisconnectBanner()}

            <div ref={scoreboardRef}>
              <MatchScoreboard
                match={activeMatch}
                isPreview={IS_EXPLICIT_DEV_PREVIEW}
                connectionStatus={connectionStatus}
                liveEvent={effectiveLiveEvent}
              />
            </div>

            <CurrentOver match={activeMatch} liveEvent={effectiveLiveEvent} />

            <ActivePlayersBar match={activeMatch} />

            <div className="grid grid-cols-[minmax(0,65fr)_minmax(0,35fr)] items-start gap-6">
              <div className="min-w-0 overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111827]">
                <div
                  role="tablist"
                  aria-label="Match details tabs"
                  className="flex items-center gap-1 border-b border-white/[0.08] px-3 sm:px-5"
                >
                  {DESKTOP_TABS.map((tab, idx) => {
                    const isActive = desktopTab === tab.id;
                    const Icon = tab.icon;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        id={`details-tab-${tab.id}`}
                        tabIndex={isActive ? 0 : -1}
                        aria-selected={isActive}
                        aria-controls={`details-panel-${tab.id}`}
                        onClick={() => setDesktopTab(tab.id)}
                        onKeyDown={(e) => {
                          let nextIdx = null;
                          if (e.key === 'ArrowRight') nextIdx = (idx + 1) % DESKTOP_TABS.length;
                          else if (e.key === 'ArrowLeft')
                            nextIdx = (idx - 1 + DESKTOP_TABS.length) % DESKTOP_TABS.length;
                          else if (e.key === 'Home') nextIdx = 0;
                          else if (e.key === 'End') nextIdx = DESKTOP_TABS.length - 1;
                          if (nextIdx === null) return;
                          e.preventDefault();
                          const nextTab = DESKTOP_TABS[nextIdx].id;
                          setDesktopTab(nextTab);
                          window.setTimeout(() => {
                            document.getElementById(`details-tab-${nextTab}`)?.focus();
                          }, 0);
                        }}
                        className={`relative inline-flex min-h-[48px] items-center gap-2 px-3 text-sm font-semibold transition-colors ${
                          isActive
                            ? 'text-[#10B981]'
                            : 'text-[#A8B5C7] hover:text-[#F8FAFC]'
                        }`}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                        {tab.label}
                        {isActive && (
                          <span
                            className="absolute inset-x-0 bottom-0 h-0.5 bg-[#10B981]"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div
                  role="tabpanel"
                  id={`details-panel-${desktopTab}`}
                  aria-labelledby={`details-tab-${desktopTab}`}
                >
                  {desktopTab === 'commentary' ? (
                    <CommentaryFeed
                      balls={activeBalls}
                      match={activeMatch}
                      embedded
                      liveEvent={effectiveLiveEvent}
                    />
                  ) : (
                    <Scorecard
                      match={activeMatch}
                      embedded
                      selectedIndex={effectiveScorecardIndex}
                      onSelectIndex={setScorecardInningsIndex}
                      inningsSummaries={IS_EXPLICIT_DEV_PREVIEW ? {} : live.inningsSummaries}
                      previousMatchSummary={
                        IS_EXPLICIT_DEV_PREVIEW ? null : live.previousMatchSummary
                      }
                    />
                  )}
                </div>
              </div>

              <aside className="min-w-0 space-y-5" aria-label="Match sidebar">
                <PredictionCard
                  match={activeMatch}
                  previewMode={IS_EXPLICIT_DEV_PREVIEW}
                  predictionState={predictionState}
                  offline={isDisconnected}
                  onOpenLeaderboard={() => setLeaderboardOpen(true)}
                />
                <EngagementPanel
                  match={activeMatch}
                  chatMessages={chatMessages}
                  chatState={chatState}
                  chatAvailable={!isDisconnected}
                  chatError={chatError}
                  aiUnavailable={aiUnavailable}
                  aiUnavailableMessage={aiUnavailableMessage}
                  isPreview={IS_EXPLICIT_DEV_PREVIEW}
                />
              </aside>
            </div>
          </div>
        )}

        {!isLoading && !isError && activeMatch && !isDesktop && (
          /* Mobile-first dedicated destinations navigated by MobileBottomNav */
          <div className={showMobileFullScreen ? 'flex min-h-0 flex-1 flex-col gap-3' : 'space-y-4'}>
            {renderDisconnectBanner()}

            {mobileTab === 'live' && (
              <>
                <div ref={scoreboardRef}>
                  <MatchScoreboard
                    match={activeMatch}
                    isPreview={IS_EXPLICIT_DEV_PREVIEW}
                    connectionStatus={connectionStatus}
                    liveEvent={effectiveLiveEvent}
                  />
                </div>
                <CurrentOver match={activeMatch} liveEvent={effectiveLiveEvent} />
                <ActivePlayersBar match={activeMatch} />
                <CommentaryFeed
                  balls={activeBalls}
                  match={activeMatch}
                  liveEvent={effectiveLiveEvent}
                />
              </>
            )}

            {mobileTab === 'scorecard' && (
              <Scorecard
                match={activeMatch}
                showHeading
                selectedIndex={effectiveScorecardIndex}
                onSelectIndex={setScorecardInningsIndex}
                inningsSummaries={IS_EXPLICIT_DEV_PREVIEW ? {} : live.inningsSummaries}
                previousMatchSummary={
                  IS_EXPLICIT_DEV_PREVIEW ? null : live.previousMatchSummary
                }
              />
            )}

            {mobileTab === 'predict' && (
              <PredictionCard
                match={activeMatch}
                previewMode={IS_EXPLICIT_DEV_PREVIEW}
                predictionState={predictionState}
                offline={isDisconnected}
                onOpenLeaderboard={() => setLeaderboardOpen(true)}
                prominentLeaderboard
                headingTag="h1"
              />
            )}

            {mobileTab === 'chat' && (
              <FanChat
                initialMessages={chatMessages}
                chatState={chatState}
                available={!isDisconnected}
                error={chatError}
                previewMode={IS_EXPLICIT_DEV_PREVIEW}
                mobileFullScreen
                headingTag="h1"
              />
            )}

            {mobileTab === 'ai' && (
              <AskMatch
                match={activeMatch}
                matchId="demo"
                unavailable={aiUnavailable}
                unavailableMessage={aiUnavailableMessage}
                isPreview={IS_EXPLICIT_DEV_PREVIEW}
                mobileFullScreen
                headingTag="h1"
              />
            )}
          </div>
        )}
      </main>

      {!isDesktop && (
        <MobileBottomNav activeTab={mobileTab} onChange={handleMobileTabChange} />
      )}

      <LeaderboardModal
        open={leaderboardOpen}
        onClose={() => setLeaderboardOpen(false)}
        entries={leaderboardEntries}
        loading={!IS_EXPLICIT_DEV_PREVIEW && leaderboardState.loading}
        error={!IS_EXPLICIT_DEV_PREVIEW ? leaderboardState.error : ''}
        onRetry={!IS_EXPLICIT_DEV_PREVIEW ? leaderboardState.refresh : null}
        isPreview={IS_EXPLICIT_DEV_PREVIEW}
      />

      {!showMobileFullScreen && (
        <footer className="hidden border-t border-white/[0.08] bg-[#080D17] lg:block">
          <div className="mx-auto flex w-full max-w-[1320px] flex-wrap items-center justify-between gap-2 px-3.5 py-4 text-xs text-[#A8B5C7] sm:px-6">
            <span>Krikbuzz Live</span>
            <span>Real-time cricket match centre</span>
          </div>
        </footer>
      )}
    </div>
  );
}
