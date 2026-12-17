/** Plain names for the rule ids the Auditor reports (axe-core and the crew's own SEO checks). */
const RULE_TITLES: Readonly<Record<string, string>> = {
  "aria-allowed-attr": "ARIA attributes not allowed here",
  "aria-dialog-name": "Dialogs without an accessible name",
  "aria-hidden-focus": "Focusable content hidden from screen readers",
  "aria-required-attr": "Missing required ARIA attributes",
  "button-name": "Buttons without an accessible name",
  "color-contrast": "Low colour contrast",
  "document-title": "Missing page title",
  "duplicate-id": "Duplicate element ids",
  "frame-title": "Frames without a title",
  "heading-order": "Headings out of order",
  "html-has-lang": "Page language not set",
  "image-alt": "Images without alt text",
  label: "Form fields without labels",
  "landmark-one-main": "No main landmark",
  "landmark-unique": "Landmarks that are not unique",
  "link-in-text-block": "Links only told apart by colour",
  "link-name": "Links without discernible text",
  list: "Badly structured lists",
  listitem: "List items outside a list",
  "meta-viewport": "Zooming disabled",
  "nested-interactive": "Nested interactive controls",
  "page-has-heading-one": "No level-one heading",
  region: "Content outside landmarks",
  "scrollable-region-focusable": "Scrollable areas keyboards cannot reach",
  "select-name": "Select menus without labels",
  "svg-img-alt": "SVG images without alt text",
  tabindex: "Positive tabindex values",
  "seo-canonical-missing": "Missing canonical link",
  "seo-canonical-relative": "Relative canonical URL",
  "seo-h1-missing": "No h1 in the HTML",
  "seo-h1-multiple": "More than one h1",
  "seo-html-lang-missing": "Missing lang attribute",
  "seo-img-alt-missing": "Images without alt in the HTML",
  "seo-meta-description-empty": "Empty meta description",
  "seo-meta-description-missing": "Missing meta description",
  "seo-og-image-relative": "Relative Open Graph image",
  "seo-robots-txt": "Problems in robots.txt",
  "seo-title-duplicate": "Duplicate page titles",
  "seo-title-empty": "Empty page title",
  "seo-title-missing": "Missing page title",
  "seo-title-repeated-suffix": "Repeated text in page titles",
};

/** A readable title for a rule id; unknown ids become a sentence (`seo-foo-bar` -> `Foo bar`). */
export function ruleTitle(rule: string): string {
  const known = RULE_TITLES[rule];
  if (known) return known;
  const words = rule.replace(/^seo-/, "").replaceAll(/[-_]+/g, " ").trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : rule;
}
