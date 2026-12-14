/** The Lerna mark (desktop/build-resources/icon.svg) without its tile, sized to sit before the wordmark. */
export function LernaMark({ size = 22 }: { size?: number }) {
  return (
    <svg className="lerna-mark" viewBox="380 128 450 744" height={size} width={Math.round((size * 450) / 744)} aria-hidden focusable="false">
      <g transform="translate(60,0)">
        <g fill="none" strokeLinecap="round" strokeLinejoin="round" stroke="#857c6d" strokeWidth="30">
          <path d="M400 410 C400 340 470 320 560 320 L690 320" />
          <path d="M400 570 C400 500 470 480 560 480 L650 480" />
          <path d="M400 730 C400 660 470 640 540 640 L600 640" />
        </g>
        <path d="M400 850 L400 214" fill="none" stroke="#23201b" strokeWidth="44" strokeLinecap="round" />
        <circle cx="400" cy="214" r="80" fill="#b5441b" />
        <circle cx="400" cy="410" r="44" fill="#23201b" />
        <circle cx="400" cy="570" r="44" fill="#23201b" />
        <circle cx="400" cy="730" r="44" fill="#23201b" />
        <circle cx="690" cy="320" r="40" fill="#f6f1e7" stroke="#857c6d" strokeWidth="26" />
        <circle cx="650" cy="480" r="40" fill="#f6f1e7" stroke="#857c6d" strokeWidth="26" />
        <circle cx="600" cy="640" r="40" fill="#f6f1e7" stroke="#857c6d" strokeWidth="26" />
      </g>
    </svg>
  );
}
