export default function SvgFilters() {
  return (
    <svg
      width="0"
      height="0"
      style={{ position: 'absolute', pointerEvents: 'none' }}
      aria-hidden="true"
    >
      <defs>
        {/* Turns white pixels transparent while keeping colored pixels opaque.
            new_alpha = A*3 - R - G - B  (so white=0, red=2 -> clamped 1) */}
        <filter id="remove-white" colorInterpolationFilters="sRGB">
          <feColorMatrix
            type="matrix"
            values="1 0 0 0 0
                    0 1 0 0 0
                    0 0 1 0 0
                    -1 -1 -1 3 0"
          />
        </filter>
      </defs>
    </svg>
  );
}
