export default function Logo({ compact = false }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width="32"
        height="32"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-8 w-8 shrink-0"
        aria-hidden="true"
      >
        <rect width="32" height="32" rx="8" fill="#111C2B" stroke="#1E2D42" strokeWidth="1.5" />
        {/* Three cricket stumps */}
        <path
          d="M11 23V11M16 23V11M21 23V11"
          stroke="#10B981"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {/* Bails */}
        <path
          d="M10.5 9.5H15M17 9.5H21.5"
          stroke="#F8FAFC"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        {/* Crease line */}
        <path d="M8.5 23.5H23.5" stroke="#94A3B8" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      {!compact && (
        <span className="text-base font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap">
          Krikbuzz <span className="text-[#10B981]">Live</span>
        </span>
      )}
    </span>
  );
}
