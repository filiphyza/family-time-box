import React from 'react';

// Shapes of a typical archive page (landscape and portrait prints), so the grid doesn't jump when photos arrive.
const ASPECTS = [1.5, 0.75, 1.33, 1, 1.45, 0.8, 1.25, 1.5, 0.7, 1.33, 1.05, 1.5, 0.78, 1.4, 1.2, 0.75];

/** Rieky Skeleton for the gallery: vellum-deep prints with caption lines, gently pulsing while the archive loads. */
export const PhotoGallerySkeleton: React.FC<{ label: string }> = ({ label }) => (
  <div role="status" aria-live="polite" className="rk-skeleton">
    <p className="rk-skeleton-label">{label}</p>
    <div className="rk-grid" aria-hidden="true">
      {ASPECTS.map((aspect, index) => (
        <div key={index} className="rk-tile" style={{ '--ar': aspect, cursor: 'default', animationDelay: `${(index % 6) * 120}ms` } as React.CSSProperties}>
          <span className="rk-frame" />
          <span className="rk-skeleton-line" style={{ width: '45%' }} />
          <span className="rk-skeleton-line" style={{ width: '70%' }} />
        </div>
      ))}
    </div>
  </div>
);
