# Morning report: 2026-12-17

Good morning. Here is what happened while you were asleep.

**10 pages audited on 1 site: 7 issues found (2 accessibility, 5 SEO), 0 pull requests opened, 0 need a human.**

- Started: 2026-12-18T03:23:48.545Z
- Ended: 2026-12-18T03:24:23.005Z
- Duration: 0m 34s
- Resumes: none

## confs.tech

Stage: done. Pages audited: 10 of 10.
Average scores: accessibility 90, SEO 94 (100 minus weighted failing rules).

### Site files

- robots.txt: line 7: "Allow: /" after the Sitemap line looks misplaced (it still belongs to the last User-agent group)
- sitemap.xml: ok

### Issues found (7)

| Impact | Kind | Rule | Issues | Pages | Example | Likely source |
|---|---|---|---|---|---|---|
| serious | a11y | [aria-dialog-name](https://dequeuniversity.com/rules/axe/4.14/aria-dialog-name?application=playwright) | 1 | `/`, `/javascript`, `/ux` +7 | `.CookieConsent_cookieConsent__vPl9e` | `src/components/CookieConsent/CookieConsent.tsx` (high) |
| serious | a11y | [color-contrast](https://dequeuniversity.com/rules/axe/4.14/color-contrast?application=playwright) | 1 | `/`, `/javascript`, `/ux` +7 | `a[href$="ConfsTech"]` | `src/components/TwitterFollowButton/TwitterFollowButton.tsx` (low) |
| serious | seo | seo-title-duplicate | 1 | `/`, `/javascript`, `/ux` +7 | 10 pages share the title "confs.tech". | `public/index.html` (low) |
| moderate | seo | seo-canonical-missing | 1 | `/`, `/javascript`, `/ux` +7 | No <link rel="canonical">. | `public/index.html` (low) |
| moderate | seo | seo-h1-missing | 1 | `/`, `/javascript`, `/ux` +7 | The HTML has no <h1> (crawlers that do not run JavaScript see none). | `public/index.html` (low) |
| moderate | seo | seo-og-image-relative | 1 | `/`, `/javascript`, `/ux` +7 | og:image must be an absolute URL; it is "/logo.png". | `public/index.html` (low) |
| moderate | seo | seo-robots-txt | 1 | `/robots.txt` | line 7: "Allow: /" after the Sitemap line looks misplaced (it still belongs to the last User-agent group) | `public/robots.txt` (high) |

### Screenshots

- [`/`](screenshots/confs.tech/index.png)
- [`/javascript`](screenshots/confs.tech/javascript.png)
- [`/ux`](screenshots/confs.tech/ux.png)
- [`/ruby`](screenshots/confs.tech/ruby.png)
- [`/android`](screenshots/confs.tech/android.png)
- [`/ios`](screenshots/confs.tech/ios.png)
- [`/python`](screenshots/confs.tech/python.png)
- [`/data`](screenshots/confs.tech/data.png)
- [`/pages/about`](screenshots/confs.tech/pages_about.png)
- [`/pages/sponsorships`](screenshots/confs.tech/pages_sponsorships.png)

## Fixes opened as pull requests

None yet.

## Needs a human

None yet.
