import { forwardRef, type ButtonHTMLAttributes } from 'react';

export type GhostButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

/**
 * Borderless button primitive inside the UI boundary for warm-paper overlays
 * and 44px touch targets that cannot carry Ring UI button chrome.
 */
export const GhostButton = forwardRef<HTMLButtonElement, GhostButtonProps>(function GhostButton(
  { type = 'button', className, ...props },
  ref,
) {
  const mergedClass = className ? `rhine-ghost-btn ${className}` : 'rhine-ghost-btn';
  return <button ref={ref} type={type} className={mergedClass} {...props} />;
});
