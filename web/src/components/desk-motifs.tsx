export type DeskTheme =
  'auth' | 'catalog' | 'rankings' | 'models' | 'benchmarks' | 'studio' | 'workspace' | 'editorial';

/** 左侧留白区的主题专属装饰件（与竖排区号呼应，纯线条几何 + 磨砂档案室语言）。 */
export function DeskLeftMotif({ theme }: { theme: DeskTheme }) {
  switch (theme) {
    case 'auth':
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <rect
            x="10"
            y="6"
            width="44"
            height="124"
            rx="8"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          <circle cx="32" cy="24" r="5" stroke="currentColor" strokeWidth="1" />
          <path d="M18 46H46M18 54H38M18 62H42" stroke="currentColor" strokeWidth="1" />
          <path d="M10 82H54" stroke="currentColor" strokeWidth="1" strokeDasharray="2 3" />
          <path
            d="M20 96V116M25 96V116M28 96V116M34 96V116M39 96V116M44 96V116"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        </svg>
      );
    case 'rankings':
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <path
            d="M32 10L35 22L47 25L35 28L32 40L29 28L17 25L29 22Z"
            stroke="currentColor"
            strokeWidth="1"
          />
          <rect x="12" y="84" width="12" height="38" rx="2" stroke="currentColor" strokeWidth="1" />
          <rect
            x="26"
            y="62"
            width="12"
            height="60"
            rx="2"
            stroke="currentColor"
            strokeWidth="1.1"
          />
          <rect x="40" y="96" width="12" height="26" rx="2" stroke="currentColor" strokeWidth="1" />
          <path d="M8 122H56" stroke="currentColor" strokeWidth="1" />
        </svg>
      );
    case 'models':
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <path
            d="M20 20L44 38L24 68L48 94L22 118M44 38L48 94M20 20L24 68"
            stroke="currentColor"
            strokeWidth="0.9"
          />
          <circle cx="20" cy="20" r="3.5" fill="var(--canvas-paper)" stroke="currentColor" />
          <circle cx="44" cy="38" r="4.5" fill="var(--canvas-paper)" stroke="currentColor" />
          <circle cx="24" cy="68" r="3.5" fill="var(--canvas-paper)" stroke="currentColor" />
          <circle cx="48" cy="94" r="4" fill="var(--canvas-paper)" stroke="currentColor" />
          <circle cx="22" cy="118" r="3" fill="var(--canvas-paper)" stroke="currentColor" />
        </svg>
      );
    case 'benchmarks':
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <polygon
            points="32,12 52,24 52,48 32,60 12,48 12,24"
            stroke="currentColor"
            strokeWidth="0.95"
          />
          <polygon
            points="32,22 44,29 44,43 32,50 20,43 20,29"
            stroke="currentColor"
            strokeWidth="0.8"
            strokeDasharray="2 2"
          />
          <path
            d="M32 12V60M12 24L52 48M52 24L12 48"
            stroke="currentColor"
            strokeWidth="0.7"
            opacity="0.7"
          />
          <path
            d="M14 82H50M14 94H42M14 106H46M14 118H32"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'studio':
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <circle cx="24" cy="22" r="7" stroke="currentColor" strokeWidth="1" />
          <circle cx="24" cy="68" r="7" stroke="currentColor" strokeWidth="1" />
          <circle cx="24" cy="114" r="7" stroke="currentColor" strokeWidth="1" />
          <path
            d="M44 10V126M39 22H49M39 68H49M39 114H49"
            stroke="currentColor"
            strokeWidth="0.9"
            strokeDasharray="2 3"
          />
        </svg>
      );
    case 'workspace':
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <path
            d="M24 22V66C24 72 30 76 35 76C41 76 46 71 46 65V26C46 18 40 12 32 12C24 12 18 18 18 26V72"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d="M22 92H44V124L33 116L22 124V92Z"
            stroke="currentColor"
            strokeWidth="1"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'editorial':
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <text
            x="32"
            y="46"
            textAnchor="middle"
            fill="currentColor"
            fontSize="30"
            fontFamily="var(--font-display)"
          >
            §
          </text>
          <path d="M16 64H48M22 74H42" stroke="currentColor" strokeWidth="1" />
          <path
            d="M18 92H46M18 102H46M18 112H36"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="3 2"
          />
        </svg>
      );
    default:
      return (
        <svg className="pp-desk__motif-svg" viewBox="0 0 64 136" fill="none">
          <rect x="14" y="14" width="36" height="24" rx="4" stroke="currentColor" strokeWidth="1" />
          <rect
            x="14"
            y="48"
            width="36"
            height="24"
            rx="4"
            stroke="currentColor"
            strokeWidth="1"
            opacity="0.78"
          />
          <rect
            x="14"
            y="82"
            width="36"
            height="24"
            rx="4"
            stroke="currentColor"
            strokeWidth="1"
            opacity="0.58"
          />
          <circle cx="22" cy="26" r="2.5" fill="var(--band-genre)" />
          <circle cx="22" cy="60" r="2.5" fill="var(--band-technique)" />
          <circle cx="22" cy="94" r="2.5" fill="var(--band-subject)" />
          <path d="M29 26H43M29 60H41M29 94H39" stroke="currentColor" strokeWidth="1" />
        </svg>
      );
  }
}

/** 右上角的主题专属印章/刻度仪水印（滚动时随 `pp-desk__seal` 轻微缓转）。 */
export function DeskRightSeal({ theme }: { theme: DeskTheme }) {
  if (theme === 'studio') {
    return (
      <svg className="pp-desk__seal pp-desk__seal--stamp" viewBox="0 0 180 180" fill="none">
        <rect
          x="22"
          y="46"
          width="136"
          height="88"
          rx="12"
          stroke="currentColor"
          strokeWidth="1.2"
        />
        <rect
          x="30"
          y="54"
          width="120"
          height="72"
          rx="8"
          stroke="currentColor"
          strokeWidth="0.9"
          strokeDasharray="4 3"
        />
        <path d="M36 90H144" stroke="currentColor" strokeWidth="0.8" />
        <text
          x="90"
          y="80"
          textAnchor="middle"
          fill="currentColor"
          fontSize="10"
          letterSpacing="3"
          fontFamily="var(--font-mono)"
        >
          INTAKE DESK
        </text>
        <text
          x="90"
          y="108"
          textAnchor="middle"
          fill="currentColor"
          fontSize="8.5"
          letterSpacing="2.4"
          fontFamily="var(--font-mono)"
        >
          SPECIMEN FILED
        </text>
      </svg>
    );
  }

  const labelMap: Record<Exclude<DeskTheme, 'studio'>, [string, string]> = {
    auth: ['ENTRY PASS', 'ARCHIVE GATE'],
    catalog: ['DEEPDEMOS', 'ARCHIVE DESK'],
    rankings: ['HONOR ROLL', 'TOP SPECIMENS'],
    models: ['MODEL ATLAS', 'TAXONOMY'],
    benchmarks: ['BENCHMARK', 'CALIBRATED'],
    workspace: ['EX LIBRIS', 'MY FOLIO'],
    editorial: ['CATALOGUE', 'OFFICE DESK'],
  };
  const [topText, bottomText] = labelMap[theme];

  return (
    <svg className="pp-desk__seal" viewBox="0 0 180 180" fill="none">
      <circle cx="90" cy="90" r="82" stroke="currentColor" strokeWidth="1" />
      <circle
        cx="90"
        cy="90"
        r="73"
        stroke="currentColor"
        strokeWidth="0.9"
        strokeDasharray={theme === 'benchmarks' ? '1.5 4.5' : '3 4'}
      />
      <circle cx="90" cy="90" r="48" stroke="currentColor" strokeWidth="0.8" />
      <path d="M90 16V28M90 152V164M16 90H28M152 90H164" stroke="currentColor" strokeWidth="1" />

      {theme === 'rankings' ? (
        <path
          d="M90 58L96 84L122 90L96 96L90 122L84 96L58 90L84 84Z"
          stroke="currentColor"
          strokeWidth="1"
        />
      ) : theme === 'models' ? (
        <>
          <ellipse
            cx="90"
            cy="90"
            rx="32"
            ry="13"
            transform="rotate(-28 90 90)"
            stroke="currentColor"
            strokeWidth="0.9"
          />
          <ellipse
            cx="90"
            cy="90"
            rx="32"
            ry="13"
            transform="rotate(28 90 90)"
            stroke="currentColor"
            strokeWidth="0.9"
          />
          <circle cx="90" cy="90" r="4" stroke="currentColor" strokeWidth="1" />
        </>
      ) : theme === 'benchmarks' ? (
        <>
          <path d="M64 104A30 30 0 0 1 116 104" stroke="currentColor" strokeWidth="1" />
          <path d="M90 94L108 74" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="90" cy="94" r="3.5" stroke="currentColor" strokeWidth="1" />
        </>
      ) : theme === 'auth' ? (
        <>
          <rect x="74" y="74" width="32" height="32" rx="6" stroke="currentColor" strokeWidth="1" />
          <circle cx="90" cy="87" r="4" stroke="currentColor" strokeWidth="1" />
          <path d="M90 91V99" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
        </>
      ) : theme === 'workspace' ? (
        <path
          d="M78 70H102V112L90 103L78 112V70Z"
          stroke="currentColor"
          strokeWidth="1"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M90 64L94 86L116 90L94 94L90 116L86 94L64 90L86 86Z"
          stroke="currentColor"
          strokeWidth="0.9"
        />
      )}

      <text
        x="90"
        y="44"
        textAnchor="middle"
        fill="currentColor"
        fontSize="8.5"
        letterSpacing="2.4"
        fontFamily="var(--font-mono)"
      >
        {topText}
      </text>
      <text
        x="90"
        y="142"
        textAnchor="middle"
        fill="currentColor"
        fontSize="8"
        letterSpacing="2.2"
        fontFamily="var(--font-mono)"
      >
        {bottomText}
      </text>
    </svg>
  );
}
