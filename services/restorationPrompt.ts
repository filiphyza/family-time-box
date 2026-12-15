// Shared by every restoration provider (Gemini, FLUX Kontext) so switching providers keeps the
// same conservative brief.
export const RESTORATION_PROMPT = `Conservatively restore and, if monochrome, naturally colorize this original family photograph.
Remove scratches, dust, tears, scanning marks and fading. Correct exposure and color casts gently; preserve the original photographic texture and natural skin detail.
Preserve every person's identity, facial geometry, age, expression and pose. Preserve clothing, objects, visible text, background, framing, orientation and the original aspect ratio.
Do not beautify, de-age, modernize, add or remove people or objects, crop, recompose, or invent fine detail in damaged or unclear areas. Prefer faithful imperfect detail over fabricated detail.
Use restrained, plausible colors throughout monochrome scenes; retain existing colors in color photographs. Avoid oversaturation, halos, plastic skin and excessive sharpening.
Return one restored image only.`;
