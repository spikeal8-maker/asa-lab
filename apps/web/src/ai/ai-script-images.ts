// Generated galleries may store photo URLs in a JS array. Only complete
// quoted HTTPS literals are candidates. Never evaluate code or fetch a literal.
export function scriptImageLiterals(
  source: string,
  resolve: (url: string) => string | undefined,
  charge: (bytes: number) => void,
): string {
  return source.replace(
    /(["'])(https:\/\/[^\s"'<>\\]+)\1/g,
    (literal, quote: string, url: string) => {
      const data = resolve(url);
      if (!data || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(data))
        return literal;
      charge(data.length);
      return quote + data + quote;
    },
  );
}
