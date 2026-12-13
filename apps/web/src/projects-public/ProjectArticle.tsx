import { lazy, Suspense } from 'react';
import './project-article.css';

const Markdown = lazy(() => import('react-markdown'));
const elements = [
  'p',
  'br',
  'strong',
  'em',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'blockquote',
  'a',
  'h2',
  'h3',
];

/** Leave plain descriptions and their line breaks alone. The server stores
 * the same bounded text for approval, publishing and editing. */
export function isArticle(text: string): boolean {
  return /(?:^|\n) {0,3}(?:#{2,3} |[-*+] |\d+\. |> )|\*[^*\n]+\*|\[[^\]\n]+\]\(|`[^`\n]+`/u.test(
    text,
  );
}

export function articleLink(value: string): URL | null {
  if (!/^https:\/\//i.test(value) || /[\s\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function ProjectArticle({ text }: { readonly text: string }) {
  if (!isArticle(text)) return <div className="project-article-plain">{text}</div>;
  return (
    <div className="project-article-content">
      <Suspense fallback={<div className="project-article-plain">{text}</div>}>
        <Markdown
          skipHtml
          allowedElements={elements}
          unwrapDisallowed
          urlTransform={(url) => articleLink(url)?.href ?? ''}
          components={{
            h2: ({ children }) => <h3>{children}</h3>,
            h3: ({ children }) => <h4>{children}</h4>,
            a: ({ href, children }) => {
              const url = articleLink(href ?? '');
              return url ? (
                <a href={url.href} target="_blank" rel="noopener noreferrer nofollow ugc">
                  {children}
                  <span className="project-article-domain"> ↗ {url.hostname}</span>
                </a>
              ) : (
                <>{children}</>
              );
            },
          }}
        >
          {text}
        </Markdown>
      </Suspense>
    </div>
  );
}
