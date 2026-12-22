import { Inbox } from 'lucide-react';

export default function EmptyState({ icon: Icon = Inbox, title, description, action = null }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-[#1E2D42] bg-[#111C2B] px-6 py-10 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[#1E2D42] bg-[#0C1523] text-[#94A3B8]">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </div>
      <h3 className="mt-3 text-sm font-semibold text-[#F8FAFC]">{title}</h3>
      {description && (
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-[#94A3B8]">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
