(function exposeAuthorUtils(root, factory) {
  const authorUtils = factory();
  if (typeof module === "object" && module.exports) module.exports = authorUtils;
  root.AaheliAuthorUtils = authorUtils;
})(globalThis, function createAuthorUtils() {
  function splitAuthorCredit(credit) {
    return credit.replace(/^\s*edited\s+by\s*:?\s*/i, "")
      .split(/\s*(?:,|&)\s*/)
      .map((name) => name.trim())
      .filter(Boolean);
  }

  function normalizeAuthorName(authorName) {
    return authorName.normalize("NFKC")
      .replace(/\b(?:dr|prof|mr|mrs|ms)\.?\s*/gi, "")
      .replace(/[.'’]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLocaleLowerCase("en");
  }

  function getAuthorImageSlug(authorName) {
    return authorName.normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("en")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "author";
  }

  function catalogueAuthors(books) {
    const authors = new Map();
    for (const book of books) {
      const credit = typeof book.author?.en === "string" ? book.author.en : "";
      for (const name of splitAuthorCredit(credit)) {
        const key = normalizeAuthorName(name);
        if (!key) continue;
        if (!authors.has(key)) authors.set(key, { books: new Map(), variants: new Map() });
        const author = authors.get(key);
        author.books.set(book.id || book, book);
        author.variants.set(name, (author.variants.get(name) || 0) + 1);
      }
    }

    return [...authors].map(([key, author]) => {
      const [name] = [...author.variants].sort(([firstName, firstCount], [secondName, secondCount]) => {
        const firstIsUppercase = firstName === firstName.toLocaleUpperCase("en") &&
          firstName !== firstName.toLocaleLowerCase("en");
        const secondIsUppercase = secondName === secondName.toLocaleUpperCase("en") &&
          secondName !== secondName.toLocaleLowerCase("en");
        return secondCount - firstCount ||
          Number(firstIsUppercase) - Number(secondIsUppercase) ||
          firstName.localeCompare(secondName, "en");
      })[0];
      return { key, name, books: [...author.books.values()] };
    }).sort((first, second) =>
      second.books.length - first.books.length || first.name.localeCompare(second.name, "en"));
  }

  function configuredAuthors(books, profiles) {
    const catalogueByKey = new Map(catalogueAuthors(books).map((author) => [author.key, author]));
    return profiles.map((profile) => {
      const key = normalizeAuthorName(profile.name);
      return {
        key,
        name: profile.name,
        books: catalogueByKey.get(key)?.books || []
      };
    }).sort((first, second) =>
      second.books.length - first.books.length || first.name.localeCompare(second.name, "en"));
  }

  return { splitAuthorCredit, normalizeAuthorName, getAuthorImageSlug, catalogueAuthors, configuredAuthors };
});
