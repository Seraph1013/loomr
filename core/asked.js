export const ASKED = Object.freeze({
  changed: "Not sent: the question in the terminal is not the one on this card, so no key was pressed. Your choices are kept. Open the terminal to answer there.",
  cut: "Not sent: the terminal is too small to show the whole question, so it could not be checked and no key was pressed. Your choices are kept. Make the window taller, or open the terminal to answer there.",
  partly: "Stopped halfway: the terminal did not show what was expected after a key, so the answer may be only partly filled in. Open the terminal, look, and finish it there.",
  noOwn: "Not sent: this question has no line for an answer of your own. Choose one of its options, or open the terminal.",
  busy: "An answer is already on its way to this terminal. Look at it before you send again.",
});
const FILLED = [
  'Option "{0}" contains a comma that the terminal\'s question screen cannot show.', 'Option "{0}" contains a mark that the terminal\'s question screen cannot show.',
  'Option "{0}" contains an arrow that the terminal\'s question screen cannot show.', 'Two options are both named "{0}"; the terminal\'s question screen cannot tell them apart.',
  "Your own answer to question {0} contains a comma that the terminal's question screen cannot show.", "Your own answer to question {0} contains a mark that the terminal's question screen cannot show.",
  "Your own answer to question {0} contains an arrow that the terminal's question screen cannot show.", "Your own answer to question {0} has a line break that the terminal's question screen cannot show.",
  "Your own answer to question {0} has a control character that the terminal's question screen cannot show.",
].map((text) => ({ text, re: new RegExp("^" + text.split("{0}").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("([\\s\\S]*)") + "$") }));
export function sayAsked(message, tr) {
  for (const { text, re } of FILLED) { const m = re.exec(String(message ?? "")); if (m) return tr(text, m[1]); }
  return message ? tr(message) : message;
}
