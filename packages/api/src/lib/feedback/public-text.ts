/**
 * Makes text people typed safe to publish. Removing contact details is best
 * effort: it catches common formats, not every way to write one.
 */

// `%40` is the `@` of an address inside a URL path.
const EMAIL =
  /[\p{L}\p{M}\p{N}_.%+'-]{1,64}(?:@|%40)[\p{L}\p{M}\p{N}_-]{1,63}(?:\.[\p{L}\p{M}\p{N}_-]{1,63})+/giu;
// \u2010-\u2015 are the hyphens and dashes phones and word processors insert.
// Stops at a line break, so it can't take in digits that start the next line.
const INTERNATIONAL_PHONE = /\+\d(?:[\d().\u2010-\u2015-]|[^\S\r\n]){6,18}\d/g;
// Skips a longitude such as 122.4194155: no area code starts with 1.
const NORTH_AMERICAN_PHONE =
  /(?<!\d)(?!\(?1\d{2}\.\d{7}(?!\d))(?:\+?1(?:[.\u2010-\u2015-]|[^\S\r\n])?)?\(?\d{3}\)?(?:[.\u2010-\u2015-]|[^\S\r\n]){0,3}\d{3}(?:[.\u2010-\u2015-]|[^\S\r\n]){0,3}\d{4}(?!\d)/g;

// North American first: the international pattern has no fixed length, so it
// would run on into a number that follows a +1 number.
export const removeContactDetails = (text: string): string =>
  text
    .replace(EMAIL, "[email removed]")
    .replace(NORTH_AMERICAN_PHONE, "[phone removed]")
    .replace(INTERNATIONAL_PHONE, "[phone removed]");

/**
 * Breaks a line at the last space within 100 characters, because GitHub makes
 * readers scroll a longer line in a code block. A longer word stays whole.
 */
const wrapLine = (line: string): string =>
  line.replace(/(.{1,100})(?: |$)/g, "$1\n").replace(/\n$/, "");

/**
 * A Markdown code block that shows the text as plain text. Inside one, GitHub
 * notifies no `@name`, links no `#123` and renders no image, link or HTML. The
 * fence is longer than any run of backticks in the text, so the text can't
 * close it.
 */
export const toCodeBlock = (text: string): string => {
  const longestRun = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  const wrapped = text
    .split(/\r\n|\r|\n/)
    .map(wrapLine)
    .join("\n");
  return `${fence}text\n${wrapped}\n${fence}`;
};
