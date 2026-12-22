export default function MatchTabs({
  tabs,
  activeTab,
  onChange,
  ariaLabel = 'Match sections',
  idPrefix = 'match',
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="scroll-thin flex items-center gap-1.5 overflow-x-auto rounded-xl border border-[#1E2D42] bg-[#111C2B] p-1"
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeTab;
        const Icon = tab.icon;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.id}`}
            aria-selected={isActive}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            onClick={() => onChange(tab.id)}
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap sm:text-sm ${
              isActive
                ? 'bg-[#10B981] text-[#080F1A]'
                : 'text-[#94A3B8] hover:bg-[#0C1523] hover:text-[#F8FAFC]'
            }`}
          >
            {Icon && <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
