/** "a Granary", "an Anchor Platform": the article that fits the name's first sound (names here are the ruleset's own words). */
export const withArticle = (name: string): string => `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
