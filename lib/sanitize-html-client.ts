
const ALLOWED_TAGS = new Set(["p", "br", "strong", "b", "em", "i", "u", "h3", "h4", "ul", "ol", "li"]);

const DROP_WITH_CONTENT = new Set([
  "script", "style", "template", "noscript", "iframe", "object", "embed",
  "svg", "math", "textarea", "select", "option", "title",
]);

function copyChildren(from: Node, to: Node, doc: Document): void {
  from.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      to.appendChild(doc.createTextNode(child.textContent ?? ""));
      return;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return;

    const tag = (child as Element).localName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) return;

    if (ALLOWED_TAGS.has(tag)) {
      const clean = doc.createElement(tag);
      copyChildren(child, clean, doc);
      to.appendChild(clean);
    } else {
      copyChildren(child, to, doc);
    }
  });
}

export function sanitizeRichTextClient(html: string | null | undefined): string {
  if (!html) return "";
  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    return "";
  }
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const out = document.implementation.createHTMLDocument("");
  const root = out.createElement("div");
  copyChildren(parsed.body, root, out);
  return root.innerHTML;
}
