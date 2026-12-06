// The label mark is printed at 210 x 98 px on a 1024 x 440 canvas, so a
// wide wordmark reads as a smudge. This is a compact optical glyph
// drawn for that size: two linked rings on the archive's own axis.
const labelPaths = `<circle cx="34" cy="36" r="26" fill="none" stroke="currentColor" stroke-width="11"/><circle cx="76" cy="36" r="26" fill="none" stroke="currentColor" stroke-width="11"/><circle cx="34" cy="36" r="6" fill="currentColor"/>`;
export const labelMarkSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 72" color="#14201c">${labelPaths}</svg>`;
// The loading wordmark is plain HTML in index.html so the shell can paint it
// without this module; only the label glyph is still shared with the scene.
