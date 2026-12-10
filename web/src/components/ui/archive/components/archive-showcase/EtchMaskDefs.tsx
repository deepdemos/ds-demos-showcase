import type { MutableRefObject } from 'react';
import { MIST_ETCH_STRATA } from '../../mist-etch-dissolve';

export interface DeclarativeEtchMask {
  id: string;
  buckets: string[];
  maskRef: MutableRefObject<SVGMaskElement | null>;
  pathRefs: MutableRefObject<(SVGPathElement | null)[]>;
}

export function EtchMaskDefs({ masks }: { masks: readonly DeclarativeEtchMask[] }) {
  return (
    <svg className="clean-dissolve-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        {masks.map((m) => (
          <mask
            key={m.id}
            id={m.id}
            ref={m.maskRef}
            maskUnits="objectBoundingBox"
            maskContentUnits="objectBoundingBox"
            x="-0.18"
            y="-0.28"
            width="1.36"
            height="1.56"
            shapeRendering="crispEdges"
          >
            {Array.from({ length: MIST_ETCH_STRATA }, (_, i) => (
              <path
                key={i}
                ref={(el) => {
                  m.pathRefs.current[i] = el;
                }}
                fill="#ffffff"
                fillOpacity="1"
                d={m.buckets[i] || undefined}
              />
            ))}
          </mask>
        ))}
      </defs>
    </svg>
  );
}
