import { expect, it } from "vitest";

it("the server of these tests has no app page: serving it compiles the whole app", async () => {
  const response = await fetch("/", { headers: { Accept: "text/html" } });
  expect(await response.text()).not.toContain("/src/main.tsx");
});
