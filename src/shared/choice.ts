/** Said around an option without changing it. A "don't", a "but" or anything else unknown keeps the owner's own words. */
const FILLER = new Set("a the please yes ok okay um uh well option one that i i'd i'll say choose pick want would like take use go with let's do it's is my answer think".split(" "));

/** The option the owner plainly named, as the agent spells it; null when their own words say more than that. */
export function plainChoice(text: string, options: readonly string[]): string | null {
  const plain = (s: string) => s.toLowerCase().replace(/[\u2019]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();
  const said = ` ${plain(text)} `;
  const named = options.filter((o) => plain(o) && said.includes(` ${plain(o)} `));
  if (named.length !== 1) return null;
  const rest = said.replace(` ${plain(named[0]!)} `, " ").trim().split(" ").filter(Boolean);
  return rest.every((w) => FILLER.has(w)) ? named[0]! : null;
}
