export default function Logo({ compact = false }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width="32"
        height="32"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-7 w-7 shrink-0 md:h-8 md:w-8"
        aria-hidden="true"
      >
        <rect
          width="32"
          height="32"
          rx="9"
          fill="#0D1523"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1.25"
        />
        {/* Crisp stylized stumps */}
        <path
          d="M11 22.5V12.5M15.5 22.5V10.5M20 22.5V12.5"
          stroke="#F8FAFC"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        {/* Emerald bails arc */}
        <path
          d="M10.5 9.8C13.5 8.5 17.5 8.5 20.5 9.8"
          stroke="#10B981"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {/* Cricket ball accent */}
        <circle cx="22.8" cy="19.5" r="4" fill="#10B981" />
        <path
          d="M20.4 17.7C21.8 18.8 23.2 20.2 24.4 21.8"
          stroke="#080D17"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
      </svg>
      {!compact && (
        <span className="text-[17px] font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap md:text-[18px]">
          Krikbuzz <span className="text-[#10B981]">Live</span>
        </span>
      )}
    </span>
  );
}
