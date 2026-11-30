import sanitize from "sanitize-html";

/**
 * Allow-list sanitizer for organiser-authored rich text (bold/italic/underline,
 * h3/h4, paragraphs and bullet lists from the listing wizard).
 *
 * The editor only emits that small subset (components/ui/RichTextEditor.tsx),
 * so everything else is discarded: links, images, inline styles, event handlers
 * and embedded elements. Delegating to sanitize-html instead of stripping tags
 * with regular expressions means malformed or nested payloads cannot slip a
 * tag through.
 */
const RICH_TEXT: sanitize.IOptions = {
  allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "h3", "h4", "ul", "ol", "li"],
  allowedAttributes: {},
  disallowedTagsMode: "discard",
};

export function sanitizeHtml(html: string): string {
  return sanitize(html, RICH_TEXT);
}

/** Flatten rich text to plain text for previews and metadata descriptions. */
export function stripHtml(html: string): string {
  return sanitize(html, {
    allowedTags: [],
    allowedAttributes: {},
    disallowedTagsMode: "discard",
  })
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * Decode the entities sanitize-html escapes on the way out. The input has
 * already been through the allow-list, so only these can appear.
 */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1]?.toLowerCase() === "x"
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/**
 * Rich text as plain text, keeping one line per paragraph, heading and list
 * item. Email bodies are plain text: templates escape what they are given, so
 * the organiser's markup can never become live HTML in a message.
 */
export function richTextToPlainText(html: string): string {
  const withBreaks = sanitizeHtml(html)
    .replace(/<\/(?:p|h3|h4|li)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n");
  const text = sanitize(withBreaks, {
    allowedTags: [],
    allowedAttributes: {},
    disallowedTagsMode: "discard",
  });
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
