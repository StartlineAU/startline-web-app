import {
  DataSet,
  RegExpMatcher,
  englishDataset,
  englishRecommendedTransformers,
  pattern,
} from "obscenity";


const SUPPLEMENTARY_TERMS: readonly string[] = [
  "spic",
  "wetback",
  "gook",
  "coon",
];

const WHITELISTED_TERMS: readonly string[] = [
  "dickinson",
  "dickens",
  "dickson",
  "dickerson",
  "cummings",
  "cummins",
  "fagan",
  "fagin",
  "penistone",
  "coonabarabran",
  "coonawarra",
  "coonamble",
  "raccoon",
  "racoon",
  "cocoon",
  "tycoon",
  "spice",
  "spices",
  "spicy",
  "spicer",
  "auspicious",
  "suspicious",
  "conspicuous",
  "despicable",
  "gobbledygook",
];

const dataset = new DataSet<{ originalWord: string }>()
  .addAll(englishDataset)
  .addPhrase((phrase) => {
    let p = phrase.setMetadata({ originalWord: "supplementary" });
    for (const term of SUPPLEMENTARY_TERMS) p = p.addPattern(pattern`${term}`);
    for (const term of WHITELISTED_TERMS) p = p.addWhitelistedTerm(term);
    return p;
  });

const matcher = new RegExpMatcher({
  ...dataset.build(),
  ...englishRecommendedTransformers,
});

export function containsProfanity(text: string): boolean {
  if (!text) return false;

  const stripped = text.replace(/[^a-zA-Z0-9]/g, "");

  return matcher.hasMatch(text) || (stripped !== text && matcher.hasMatch(stripped));
}
