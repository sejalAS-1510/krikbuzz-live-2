import { useState } from 'react';
import { MessageCircle, Sparkles } from 'lucide-react';
import FanChat from '../chat/FanChat.jsx';
import AskMatch from '../ai/AskMatch.jsx';

export default function EngagementPanel({
  match,
  matchId = 'demo',
  chatMessages = [],
  chatState = null,
  chatAvailable = false,
  chatError = '',
  aiUnavailable = true,
  aiUnavailableMessage = '',
  isPreview = false,
}) {
  const [activeTab, setActiveTab] = useState('chat');

  return (
    <section
      aria-label="Fan Chat and Ask AI"
      className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111827]"
    >
      <div
        role="tablist"
        aria-label="Community and AI tools"
        className="grid grid-cols-2 border-b border-white/[0.08]"
      >
        <button
          type="button"
          role="tab"
          id="engagement-tab-chat"
          aria-selected={activeTab === 'chat'}
          aria-controls="engagement-panel-chat"
          onClick={() => setActiveTab('chat')}
          className={`relative flex min-h-[46px] items-center justify-center gap-2 px-3 text-sm font-semibold transition-colors ${
            activeTab === 'chat'
              ? 'text-[#10B981]'
              : 'text-[#A8B5C7] hover:bg-white/[0.02] hover:text-[#F8FAFC]'
          }`}
        >
          <MessageCircle className="h-4 w-4" aria-hidden="true" />
          <span>Fan Chat</span>
          {activeTab === 'chat' && (
            <span
              className="absolute inset-x-0 bottom-0 h-0.5 bg-[#10B981]"
              aria-hidden="true"
            />
          )}
        </button>

        <button
          type="button"
          role="tab"
          id="engagement-tab-ai"
          aria-selected={activeTab === 'ai'}
          aria-controls="engagement-panel-ai"
          onClick={() => setActiveTab('ai')}
          className={`relative flex min-h-[46px] items-center justify-center gap-2 px-3 text-sm font-semibold transition-colors ${
            activeTab === 'ai'
              ? 'text-[#A78BFA]'
              : 'text-[#A8B5C7] hover:bg-white/[0.02] hover:text-[#F8FAFC]'
          }`}
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span>Ask AI</span>
          {activeTab === 'ai' && (
            <span
              className="absolute inset-x-0 bottom-0 h-0.5 bg-[#A78BFA]"
              aria-hidden="true"
            />
          )}
        </button>
      </div>

      <div
        role="tabpanel"
        id={`engagement-panel-${activeTab}`}
        aria-labelledby={`engagement-tab-${activeTab}`}
      >
        {activeTab === 'chat' ? (
          <FanChat
            initialMessages={chatMessages}
            chatState={chatState}
            available={chatAvailable}
            error={chatError}
            previewMode={isPreview}
            embedded
          />
        ) : (
          <AskMatch
            match={match}
            matchId={matchId}
            unavailable={aiUnavailable}
            unavailableMessage={aiUnavailableMessage}
            isPreview={isPreview}
            embedded
          />
        )}
      </div>
    </section>
  );
}
