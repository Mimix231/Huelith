/** UAX #29 grapheme segmentation protects emoji ZWJ sequences, flags,
 * modifiers and keycaps during title animations and letter-spacing.
 */
const pictographic = /\p{Extended_Pictographic}/u;
const regionalIndicator = /\p{Regional_Indicator}/u;
const keycap = /[0-9#*]\uFE0F?\u20E3/u;

export function hasEmoji(value: string): boolean {
  return pictographic.test(value) || regionalIndicator.test(value) || keycap.test(value);
}

export function textGraphemes(value: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter(undefined, {granularity:'grapheme'});
    return Array.from(segmenter.segment(value), item => item.segment);
  }
  // Text is kept intact on older WebViews rather than splitting joined emoji
  // into independently rendered glyphs. Modern WebView2 supports Segmenter.
  return Array.from(value);
}

export function takeGraphemes(value: string, count: number): string {
  if (!Number.isFinite(count)) return value;
  return textGraphemes(value).slice(0, Math.max(0, Math.floor(count))).join('');
}
