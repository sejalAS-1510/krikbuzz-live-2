import { AlertTriangle, RefreshCw } from 'lucide-react';

export default function ErrorState({
  title = 'Unable to load match data',
  description = 'Something went wrong while preparing the match centre.',
  onRetry = null,
  headingTag = 'h3',
}) {
  const Heading = headingTag;

  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center rounded-xl border border-[#F43F5E]/35 bg-[#111C2B] px-6 py-10 text-center"
    >
      <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[#F43F5E]/40 bg-[#F43F5E]/10 text-[#FDA4AF]">
        <AlertTriangle className="h-5 w-5" aria-hidden="true" />
      </div>
      <Heading className="mt-3 text-sm font-semibold text-[#F8FAFC]">{title}</Heading>
      <p className="mt-1 max-w-md text-xs leading-relaxed text-[#94A3B8]">{description}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#2A3E59] bg-[#0C1523] px-4 text-xs font-semibold text-[#F8FAFC] transition-colors hover:border-[#10B981] hover:text-[#10B981]"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Try again
        </button>
      )}
    </div>
  );
}
