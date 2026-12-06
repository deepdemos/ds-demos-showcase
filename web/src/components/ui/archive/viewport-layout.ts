/** Reference coordinates remain exact at 1920 × 1080. */
export function viewportLayout(width: number, height: number, coarse: boolean) {
  width = Math.max(1, width);
  height = Math.max(1, height);
  const aspect = width / height;
  const orientation = aspect < 1.05 ? ('portrait' as const) : ('landscape' as const);
  const desktop = !coarse && width >= 1200 && height >= 640 && aspect >= 1.15;
  const phone =
    (orientation === 'portrait' && Math.min(width, height) < 600) ||
    (orientation === 'landscape' && height < 540);
  const kind = desktop ? ('desktop' as const) : phone ? ('phone' as const) : ('tablet' as const);
  const scale = desktop ? height / 1080 : 1;
  return {
    width: width / scale,
    height: height / scale,
    scale,
    kind,
    orientation,
  };
}

/** Preserve the long-lens perspective. Reframe only the camera, never the card. */
export function archiveFraming(width: number, height: number, span: number) {
  const aspect = Math.max(0.01, width / height);
  const portrait = aspect < 1.05;
  const overviewWidthSpan = aspect < 0.65 ? 7.56 : 8.4;
  const viewSpan = portrait
    ? Math.max(span, overviewWidthSpan / aspect)
    : Math.max(span, (span * (16 / 9)) / aspect);
  return {
    span: viewSpan,
    portrait,
    // Portrait selection sits cleanly between the top-right cover and bottom dock.
    previewY: portrait ? 0.44 : 0.5,
  };
}
