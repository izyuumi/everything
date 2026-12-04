import { expect, it } from "vitest";
import { htmlToText, capText } from "../src/text";

it("removes hidden blocks, preserves block boundaries and normalizes whitespace", () => {
  expect(htmlToText('<HEAD>hidden</HEAD><p>A   B<br> C</p><style>x</style><script>y</script><div><h2>D</h2></div>'))
    .toBe("A B\nC\n\nD");
  expect(htmlToText('<li>A</li><tr>B <b title=">">bold</b></tr>')).toBe("A\n\nB bold");
});

it("decodes entities once and handles out-of-range code points", () => {
  expect(htmlToText("&amp;lt;&nbsp;&lt;&gt;&quot;&#39;&#65;&#x1f642;&#99999999;"))
    .toBe("&lt; <>\"'A🙂�");
  expect(htmlToText("")).toBe("");
});

it.each([
  ["", 0, "", false],
  ["a", 0, "", true],
  ["é🙂", 6, "é🙂", false],
  ["é🙂z", 5, "é", true],
  ["🙂", 3, "", true],
  ["abc", 2, "ab", true],
] as const)("caps %j at %i UTF-8 bytes", (input, limit, text, truncated) => {
  expect(capText(input, limit)).toEqual({ text, truncated });
});
