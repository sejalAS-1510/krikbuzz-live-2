import {
  ClipboardList,
  MessageCircle,
  Radio,
  Sparkles,
  Target,
} from 'lucide-react';

const NAV_ITEMS = [
  { id: 'live', label: 'Live', icon: Radio },
  { id: 'scorecard', label: 'Scorecard', icon: ClipboardList },
  { id: 'predict', label: 'Predict', icon: Target },
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'ai', label: 'Ask AI', icon: Sparkles },
];

export default function MobileBottomNav({ activeTab, onChange }) {
  return (
    <nav
      aria-label="Mobile match navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.08] bg-[#080D17]/95 backdrop-blur-sm lg:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="grid h-[64px] grid-cols-5">
        {NAV_ITEMS.map((item) => {
          const isActive = item.id === activeTab;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChange(item.id)}
              aria-current={isActive ? 'page' : undefined}
              aria-label={item.label}
              className={`relative flex min-h-[44px] flex-col items-center justify-center gap-1 px-1 active:scale-[0.96] motion-safe:transition-[color,transform] focus-visible:outline-offset-[-2px] ${
                isActive ? 'text-[#10B981]' : 'text-[#A8B5C7] hover:text-[#F8FAFC]'
              }`}
            >
              {isActive && (
                <span
                  className="absolute top-0 h-0.5 w-8 rounded-full bg-[#10B981]"
                  aria-hidden="true"
                />
              )}
              <Icon className="h-[22px] w-[22px] shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap text-[10px] font-medium leading-none min-[360px]:text-[11px]">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
