import React, { useState } from 'react';

interface Props { src: string; x: number; y: number; face?: { width: number; height: number }; side?: number }

/** One face cut out of a photo, around a point given in percent. */
export const FaceCutout: React.FC<Props> = ({ src, x, y, face, side = 56 }) => {
  const [size, setSize] = useState<{ src: string; width: number; height: number } | null>(null);
  const { width, height } = size?.src === src ? size : { width: 0, height: 0 };
  const span = face ? 1.5 * Math.max(face.width / 100 * width, face.height / 100 * height) : 0.18 * Math.max(width, height);
  const scale = width ? side / span : 0;
  return <div aria-hidden="true" className="relative shrink-0 overflow-hidden rounded border border-edge bg-black" style={{ width: side, height: side }}>
    <img src={src} alt="" onLoad={({ currentTarget: image }) => setSize({ src, width: image.naturalWidth, height: image.naturalHeight })} className="absolute max-w-none"
      style={{ width: width * scale, height: height * scale, left: side / 2 - x / 100 * width * scale, top: side / 2 - y / 100 * height * scale }} />
  </div>;
};
