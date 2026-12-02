// Small line icons, drawn on a 20px grid. Decorative unless given a title.
type P = { size?: number };
const S = ({ size = 18, children }: P & { children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

export const IconCheck = (p: P) => (
  <S {...p}>
    <path d="M4.5 10.5l3.5 3.5 7.5-8" />
  </S>
);
export const IconX = (p: P) => (
  <S {...p}>
    <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />
  </S>
);
export const IconClock = (p: P) => (
  <S {...p}>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 6v4l2.5 2" />
  </S>
);
export const IconAlert = (p: P) => (
  <S {...p}>
    <path d="M10 3l7.5 13h-15L10 3z" />
    <path d="M10 8.5v3.5M10 14.5v.01" />
  </S>
);
export const IconInfo = (p: P) => (
  <S {...p}>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 9v5M10 6.5v.01" />
  </S>
);
export const IconMenu = (p: P) => (
  <S {...p}>
    <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />
  </S>
);
export const IconExternal = (p: P) => (
  <S {...p} size={p.size ?? 13}>
    <path d="M8 4H4.5v11.5H16V12M11 4h5v5M16 4l-7 7" />
  </S>
);
export const IconOverview = (p: P) => (
  <S {...p}>
    <rect x="3" y="3" width="6" height="6" rx="1.5" />
    <rect x="11" y="3" width="6" height="6" rx="1.5" />
    <rect x="3" y="11" width="6" height="6" rx="1.5" />
    <rect x="11" y="11" width="6" height="6" rx="1.5" />
  </S>
);
export const IconPlus = (p: P) => (
  <S {...p}>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 7v6M7 10h6" />
  </S>
);
export const IconLive = (p: P) => (
  <S {...p}>
    <path d="M2.5 10h3l2-5 3 10 2-5h5" />
  </S>
);
export const IconHistory = (p: P) => (
  <S {...p}>
    <path d="M3.5 10a6.5 6.5 0 1 0 2-4.7" />
    <path d="M3 3.5v3h3M10 7v3.5l2.5 1.5" />
  </S>
);
export const IconRoute = (p: P) => (
  <S {...p}>
    <circle cx="4" cy="10" r="2" />
    <circle cx="16" cy="10" r="2" />
    <circle cx="10" cy="10" r="2" />
    <path d="M6 10h2M12 10h2" />
  </S>
);
export const IconSolvers = (p: P) => (
  <S {...p}>
    <circle cx="7" cy="7" r="2.5" />
    <circle cx="14" cy="8" r="2" />
    <path d="M2.5 16c.6-2.6 2.3-4 4.5-4s3.9 1.4 4.5 4M12 12.2c.6-.2 1.3-.3 2-.2 1.9.2 3 1.6 3.5 4" />
  </S>
);
export const IconChart = (p: P) => (
  <S {...p}>
    <path d="M3.5 16.5h13M6 13.5V9M10 13.5V5M14 13.5v-6" />
  </S>
);

/** The SNAPFILL mark: three stations on one line, the middle one filled (Reactive). */
export const Mark = () => (
  <svg className="mark" viewBox="0 0 24 24" aria-hidden>
    <path d="M3 12h18" stroke="#10B981" strokeWidth="2" />
    <circle cx="4" cy="12" r="3" fill="#101512" stroke="#10B981" strokeWidth="2" />
    <circle cx="12" cy="12" r="3.6" fill="#34D399" />
    <circle cx="20" cy="12" r="3" fill="#101512" stroke="#10B981" strokeWidth="2" />
  </svg>
);
