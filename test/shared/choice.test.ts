import { expect, test } from "bun:test";
import { plainChoice } from "../../src/shared/choice";

test("only a plain choice becomes an option; anything else is the owner's own words", () => {
  for (const said of ["Green", "green, please", "I'd go with the green one", "Let\u2019s take green."]) expect(plainChoice(said, ["Blue", "Green"])).toBe("Green");
  for (const [said, options] of [
    ["not blue, green", ["Blue", "Green"]], ["not green", ["Blue", "Green"]], ["green but darker", ["Blue", "Green"]], ["whatever is cheapest", ["Blue", "Green"]],
    ["don't delete", ["Delete", "Keep"]], ["Do not deploy.", ["Deploy", "Wait"]], ["never merge it", ["Merge", "Close"]], ["no idea", ["Yes", "No"]],
  ] as const) expect(plainChoice(said, options)).toBeNull();
});
