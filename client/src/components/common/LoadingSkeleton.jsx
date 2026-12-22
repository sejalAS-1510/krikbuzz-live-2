export default function LoadingSkeleton() {
  return (
    <div className="space-y-5" role="status" aria-live="polite" aria-label="Loading match centre">
      <div className="rounded-2xl border border-[#1E2D42] bg-[#111C2B] p-5 sm:p-6">
        <div className="flex justify-between gap-4">
          <div className="h-5 w-36 rounded bg-[#1E2D42]/80 animate-pulse" />
          <div className="h-5 w-24 rounded bg-[#1E2D42]/80 animate-pulse" />
        </div>
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <div className="space-y-3">
            <div className="h-8 w-48 rounded bg-[#1E2D42]/80 animate-pulse" />
            <div className="h-12 w-36 rounded bg-[#1E2D42]/80 animate-pulse" />
          </div>
          <div className="space-y-3">
            <div className="h-8 w-44 rounded bg-[#1E2D42]/80 animate-pulse" />
            <div className="h-6 w-56 rounded bg-[#1E2D42]/80 animate-pulse" />
          </div>
        </div>
        <div className="mt-6 h-10 w-full rounded-lg bg-[#0C1523] animate-pulse" />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
        <div className="space-y-5">
          <div className="h-24 rounded-xl border border-[#1E2D42] bg-[#111C2B] animate-pulse" />
          <div className="h-72 rounded-xl border border-[#1E2D42] bg-[#111C2B] animate-pulse" />
        </div>
        <div className="space-y-5">
          <div className="h-52 rounded-xl border border-[#1E2D42] bg-[#111C2B] animate-pulse" />
          <div className="h-64 rounded-xl border border-[#1E2D42] bg-[#111C2B] animate-pulse" />
        </div>
      </div>
      <span className="sr-only">Loading match centre data...</span>
    </div>
  );
}
