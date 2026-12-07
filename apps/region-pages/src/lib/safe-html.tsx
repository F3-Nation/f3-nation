import type { ReactElement, ReactNode } from "react";
import { isValidElement, useMemo, useSyncExternalStore } from "react";

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const TEXT_NODE_TYPE = 3;
const ELEMENT_NODE_TYPE = 1;
// Paragraph-closing elements and table row groups supply a boundary even
// when stored HTML omits the closing paragraph or row tag.
const BLOCK_TAGS = new Set([
  "p",
  "div",
  "li",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "hr",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "section",
  "article",
  "aside",
  "main",
  "nav",
  "header",
  "footer",
  "address",
  "figure",
  "figcaption",
  "pre",
  "dl",
  "dt",
  "dd",
  "form",
  "fieldset",
  "details",
  "summary",
  "menu",
  "search",
  "hgroup",
]);

const blockBoundary = Symbol("block boundary");
type ContentNode = string | ReactElement;
type Part = ContentNode | typeof blockBoundary;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
};

/**
 * Decodes a numeric entity or one of the named ones that show up in region
 * text. This is for the server render; the browser path decodes everything via
 * DOMParser. Unknown names stay as written.
 */
const decodeEntity = (entity: string, body: string): string => {
  if (body.startsWith("#")) {
    const hex = body[1]?.toLowerCase() === "x";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }
  return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
};

const isHtmlSpace = (char: string | undefined): boolean =>
  char === " " ||
  char === "\t" ||
  char === "\n" ||
  char === "\f" ||
  char === "\r";

/**
 * Index just past the `>` that ends a tag, reading its attributes from `from`
 * the way a browser does, or -1 if the input ends first. Only a quote that
 * opens an attribute value hides `>`; a quote inside a name or an unquoted
 * value (`data-label=don't`) is an ordinary character. Each attribute is
 * passed to `onAttribute` with its lowercased name and raw value.
 */
const tagEnd = (
  html: string,
  from: number,
  onAttribute?: (name: string, value: string) => void,
): number => {
  let state: "between" | "name" | "afterName" | "value" | "unquoted" =
    "between";
  let nameStart = 0;
  let nameEnd = 0;
  let valueStart = 0;
  const emit = (value: string) =>
    onAttribute?.(html.slice(nameStart, nameEnd).toLowerCase(), value);
  for (let i = from; i < html.length; i++) {
    const char = html[i];
    if (char === ">") {
      if (state === "name") nameEnd = i;
      if (state === "unquoted") emit(html.slice(valueStart, i));
      else if (state !== "between") emit("");
      return i + 1;
    }
    if (state === "value") {
      if (char === '"' || char === "'") {
        const close = html.indexOf(char, i + 1);
        if (close < 0) return -1;
        emit(html.slice(i + 1, close));
        i = close;
        state = "between";
      } else if (!isHtmlSpace(char)) {
        valueStart = i;
        state = "unquoted";
      }
    } else if (state === "unquoted") {
      if (isHtmlSpace(char)) {
        emit(html.slice(valueStart, i));
        state = "between";
      }
    } else if (state === "between") {
      if (char !== "/" && !isHtmlSpace(char)) {
        nameStart = i;
        state = "name";
      }
    } else {
      if (
        state === "name" &&
        (char === "/" || char === "=" || isHtmlSpace(char))
      ) {
        nameEnd = i;
      }
      if (char === "=") {
        state = "value";
      } else if (char === "/") {
        emit("");
        state = "between";
      } else if (isHtmlSpace(char)) {
        state = "afterName";
      } else if (state === "afterName") {
        emit("");
        nameStart = i;
        state = "name";
      }
    }
  }
  return -1;
};

// An end tag's name ends at HTML whitespace, `/` or `>`, so `</script >` and
// `</script x>` close the element but `</script-x>` doesn't.
const BLOCK_END = new Map([
  ["script", /<\/script(?=[\t\n\f\r />])/gi],
  ["style", /<\/style(?=[\t\n\f\r />])/gi],
]);
const COMMENT_END = /--!?>/g;

/** Index just past the end tag of a block whose content starts at `from`. */
const blockEnd = (html: string, from: number, endTag: RegExp): number => {
  endTag.lastIndex = from;
  return endTag.exec(html) ? tagEnd(html, endTag.lastIndex) : -1;
};

/** Index just past a comment whose body starts at `from` (after `<!--`). */
const commentEnd = (html: string, from: number): number => {
  if (html.startsWith(">", from)) return from + 1;
  if (html.startsWith("->", from)) return from + 2;
  COMMENT_END.lastIndex = from;
  return COMMENT_END.exec(html) ? COMMENT_END.lastIndex : -1;
};

const decodeEntities = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, decodeEntity);

/**
 * Plain text of `value`, read in one pass the way a browser tokenizes HTML:
 * `<br>` and the tags in `BLOCK_TAGS` become newlines, other tags and comments drop
 * out, and script and style content is skipped up to its end tag. Text is
 * never rescanned, so removing a tag can't join its neighbours into a new
 * one. An unterminated tag or comment, or a script or style element without
 * an end tag, consumes the rest of the input.
 * `hrefs` holds each `<a>` start tag's first `href`, entities decoded.
 */
const readHtml = (value: string): { text: string; hrefs: string[] } => {
  const hrefs: string[] = [];
  const parts: (string | typeof blockBoundary)[] = [];
  let text = "";
  let i = 0;
  while (i < value.length) {
    const open = value.indexOf("<", i);
    if (open < 0) {
      text += value.slice(i);
      break;
    }
    text += value.slice(i, open);
    const isEndTag = value[open + 1] === "/";
    const nameStart = isEndTag ? open + 2 : open + 1;
    let next: number;
    if (/[a-z]/i.test(value[nameStart] ?? "")) {
      // A tag name runs to whitespace, `/` or `>`, so `<scr<script>` is one tag.
      let nameEnd = nameStart;
      while (
        nameEnd < value.length &&
        !isHtmlSpace(value[nameEnd]) &&
        value[nameEnd] !== "/" &&
        value[nameEnd] !== ">"
      ) {
        nameEnd++;
      }
      const name = value.slice(nameStart, nameEnd).toLowerCase();
      let href: string | undefined;
      next = tagEnd(
        value,
        nameEnd,
        name === "a" && !isEndTag
          ? (attribute, attributeValue) => {
              if (attribute === "href") href ??= attributeValue;
            }
          : undefined,
      );
      if (next >= 0 && href !== undefined) hrefs.push(decodeEntities(href));
      const endTag = BLOCK_END.get(name);
      if (next >= 0 && !isEndTag && endTag) {
        next = blockEnd(value, next, endTag);
      } else if (next >= 0 && (name === "br" || BLOCK_TAGS.has(name))) {
        parts.push(
          ...splitTextEdges(decodeEntities(text)),
          name === "br" ? "\n" : blockBoundary,
        );
        text = "";
      }
    } else if (isEndTag && nameStart === value.length) {
      text += "</";
      next = nameStart;
    } else if (value.startsWith("<!--", open)) {
      next = commentEnd(value, open + 4);
    } else if (isEndTag || value[open + 1] === "!" || value[open + 1] === "?") {
      // `</>`, `<!DOCTYPE …>` and the like are dropped up to the next `>`.
      const close = value.indexOf(">", open + 2);
      next = close < 0 ? -1 : close + 1;
    } else {
      text += "<";
      next = open + 1;
    }
    if (next < 0) break;
    i = next;
  }
  parts.push(...splitTextEdges(decodeEntities(text)));
  return { text: normalizeNodes(parts).join(""), hrefs };
};

const stripHtml = (value: string): string => readHtml(value).text;

/**
 * Longest plain text the server and the hydration pass render. A very long
 * text node can reach the browser split into several nodes, and hydration then
 * fails because React matches the string against only the first one. This cap
 * keeps the text far below 65,536 characters, and below 64 KiB of HTML even
 * if React escapes every character to a six-byte entity such as `&quot;`.
 */
const MAX_PLAIN_TEXT_LENGTH = 10_000;

/**
 * Plain-text rendering of `html`; what the server (no DOMParser) shows. Text
 * longer than `MAX_PLAIN_TEXT_LENGTH` is cut and ends with `…`, which counts
 * toward the limit.
 */
const htmlToPlainText = (html: string | null | undefined): string => {
  const text = html ? stripHtml(html) : "";
  if (text.length <= MAX_PLAIN_TEXT_LENGTH) return text;
  // Drop a high surrogate left alone by the cut, so no broken character shows.
  return `${text
    .slice(0, MAX_PLAIN_TEXT_LENGTH - 1)
    .replace(/[\uD800-\uDBFF]$/, "")}…`;
};

const sanitizeChildNodes = (
  nodes: NodeListOf<ChildNode> | ChildNode[],
  keyPrefix: string,
): Part[] => {
  const safeNodes: Part[] = [];

  Array.from(nodes).forEach((child, index) => {
    for (const part of sanitizeNode(child, `${keyPrefix}-${index}`))
      safeNodes.push(part);
  });

  return safeNodes;
};

const isSafeHref = (href: string): boolean => {
  const trimmed = href.trim();
  if (!trimmed) return false;

  try {
    const url = new URL(trimmed, "https://example.com");
    return ALLOWED_LINK_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
};

const isBreak = (node: Part) => isValidElement(node) && node.type === "br";

const isContent = (part: Part): part is ContentNode =>
  part !== blockBoundary &&
  !isBreak(part) &&
  (typeof part !== "string" || !!part.trim());

// Keep authored breaks on either side of a block boundary. The longer run
// supplies the spacing between the blocks, so touching boundaries add no blank line.
function normalizeGap(gap: Part[]): ContentNode[] {
  let longest: ContentNode[] = [];
  let current: ContentNode[] = [];
  let hasBoundary = false;
  for (const part of gap) {
    if (part === blockBoundary) {
      hasBoundary = true;
      if (current.length > longest.length) longest = current;
      current = [];
    } else if (typeof part === "string") {
      for (const char of part) if (char === "\n") current.push("\n");
    } else {
      current.push(part);
    }
  }
  if (!hasBoundary) return gap.filter((part) => part !== blockBoundary);
  if (current.length > longest.length) longest = current;
  return longest.length ? longest : ["\n"];
}

// Split only the whitespace at text-node edges. Internal newlines belong to
// the text, even when formatting tags split the surrounding paragraph.
function splitTextEdges(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  const content = normalized.trim();
  if (!content) return normalized ? [normalized] : [];
  const start = normalized.length - normalized.trimStart().length;
  return [
    normalized.slice(0, start),
    content,
    normalized.slice(start + content.length),
  ].filter(Boolean);
}

function normalizeNodes(nodes: (string | typeof blockBoundary)[]): string[];
function normalizeNodes(nodes: Part[]): ContentNode[];
function normalizeNodes(nodes: Part[]): ContentNode[] {
  const result: ContentNode[] = [];
  let gap: Part[] = [];
  for (const part of nodes) {
    if (isContent(part)) {
      if (result.length && gap.length) {
        for (const separator of normalizeGap(gap)) result.push(separator);
      }
      result.push(part);
      gap = [];
    } else {
      gap.push(part);
    }
  }
  return result;
}

const sanitizeNode = (node: ChildNode, key: string): Part[] => {
  if (node.nodeType === TEXT_NODE_TYPE) {
    const text = node.textContent ?? "";
    return splitTextEdges(text);
  }

  if (node.nodeType === ELEMENT_NODE_TYPE) {
    const element = node as HTMLElement;
    const tag = element.tagName.toLowerCase();

    if (tag === "script" || tag === "style") {
      return [];
    }

    if (tag === "br") {
      return [<br key={key} />];
    }

    if (tag === "a") {
      const href = element.getAttribute("href") ?? "";
      if (!isSafeHref(href)) {
        return sanitizeChildNodes(element.childNodes, key);
      }

      const parts = sanitizeChildNodes(element.childNodes, `${key}-child`);
      // Let the surrounding paragraph account for spacing at either end of a link.
      let start = 0;
      let end = parts.length;
      while (start < end && !isContent(parts[start]!)) start++;
      while (end > start && !isContent(parts[end - 1]!)) end--;
      const before = parts.slice(0, start);
      const after = parts.slice(end);
      const childContent = normalizeNodes(parts.slice(start, end));
      const safeHref = href.trim();

      return [
        ...before,
        <a key={key} href={safeHref} target="_blank" rel="noopener noreferrer">
          {childContent.length > 0 ? childContent : safeHref}
        </a>,
        ...after,
      ];
    }

    const children = sanitizeChildNodes(element.childNodes, `${key}-child`);
    return BLOCK_TAGS.has(tag)
      ? [blockBoundary, ...children, blockBoundary]
      : children;
  }

  return [];
};

/**
 * Whether `html` renders anything a visitor can see: text, or a link the
 * sanitizer keeps. An empty-text link still shows, because the sanitizer
 * falls back to the URL as its text.
 */
export const hasVisibleContent = (html: string | null | undefined): boolean => {
  if (!html) return false;
  const { text, hrefs } = readHtml(html);
  return text.length > 0 || hrefs.some(isSafeHref);
};

export const sanitizeHtmlToReactNodes = (
  html: string | null | undefined,
): ReactNode[] => {
  if (!html) return [];

  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    const stripped = stripHtml(html);
    return stripped ? [stripped] : [];
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  if (doc.querySelector("parsererror")) {
    const stripped = stripHtml(html);
    return stripped ? [stripped] : [];
  }

  return normalizeNodes(sanitizeChildNodes(doc.body.childNodes, "safe-html"));
};

const subscribeNoop = () => () => undefined;

/**
 * Sanitized nodes for `html`, safe to use in server-rendered client
 * components. The server and the hydration pass both render plain text (the
 * DOMParser path only exists in the browser), then the client swaps in links
 * and line breaks. Calling sanitizeHtmlToReactNodes directly in render would
 * produce different trees on server and client and break hydration.
 */
export function useSanitizedHtml(html: string | null | undefined): ReactNode[] {
  const isClient = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
  return useMemo(() => {
    if (isClient) return sanitizeHtmlToReactNodes(html);
    const text = htmlToPlainText(html);
    return text ? [text] : [];
  }, [html, isClient]);
}
