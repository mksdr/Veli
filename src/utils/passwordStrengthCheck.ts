import { getTranslations as t } from "../../locales";
import type { TranslationKey } from "../../locales/en_US";

import { ZxcvbnFactory, type Score } from "@zxcvbn-ts/core";
import * as zxcvbnCommonPackage from "@zxcvbn-ts/language-common";
import * as zxcvbnEnPackage from "@zxcvbn-ts/language-en";

const strength: Record<Score, TranslationKey> = {
  // Keep the estimator's scores, but group both guessable bands in the UI.
  0: "weak",
  1: "weak",
  2: "moderate",
  3: "good",
  4: "strong",
};

const options = {
  // The password field is uncapped; preserve v3's full-input synchronous scoring.
  maxLength: Infinity,
  translations: zxcvbnEnPackage.translations,
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
};
const zxcvbn = new ZxcvbnFactory(options);

export function getPasswordStrengthLabel(password: string): string {
  const { score } = zxcvbn.check(password);
  return t(strength[score]);
}
