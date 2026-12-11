import { describe, expect, it } from "vitest";

import { parseElicitationForm, withRequiredFieldCheck } from "./AcpElicitationForm.ts";

describe("parseElicitationForm", () => {
  it("parses single-choice, multi-choice, text, number, and boolean fields and maps labels or values back", () => {
    const form = parseElicitationForm(
      {
        type: "object",
        required: ["mode", "confirm"],
        properties: {
          mode: {
            type: "string",
            title: "Mode",
            description: "Pick a deployment mode",
            oneOf: [
              { const: "fast", title: "Fast deploy" },
              { const: "safe", title: "Safe deploy" },
            ],
          },
          tags: {
            type: "array",
            title: "Tags",
            description: "Which tags to include?",
            items: {
              anyOf: [
                { const: "a", title: "Alpha" },
                { const: "b", title: "Beta" },
              ],
            },
          },
          retries: {
            type: "integer",
            title: "Retries",
            description: "How many retries?",
          },
          confirm: {
            type: "boolean",
            title: "Confirm",
            description: "Proceed now?",
          },
          note: {
            type: "string",
            title: "Note",
            description: "Optional note",
          },
        },
      },
      "Fallback message",
    );

    expect(form).toBeDefined();
    expect(form?.questions).toEqual([
      {
        id: "mode",
        header: "Mode",
        question: "Pick a deployment mode",
        options: [
          { label: "Fast deploy", description: "Fast deploy" },
          { label: "Safe deploy", description: "Safe deploy" },
        ],
        multiSelect: false,
      },
      {
        id: "tags",
        header: "Tags",
        question: "Which tags to include?",
        options: [
          { label: "Alpha", description: "Alpha" },
          { label: "Beta", description: "Beta" },
        ],
        multiSelect: true,
      },
      {
        id: "retries",
        header: "Retries",
        question: "How many retries?",
        options: [],
        multiSelect: false,
      },
      {
        id: "confirm",
        header: "Confirm",
        question: "Proceed now?",
        options: [
          { label: "Yes", description: "Yes" },
          { label: "No", description: "No" },
        ],
        multiSelect: false,
      },
      {
        id: "note",
        header: "Note",
        question: "Optional note",
        options: [],
        multiSelect: false,
      },
    ]);

    // Accepts Uno Work UI labels.
    expect(
      form?.content({
        mode: "Safe deploy",
        tags: ["Alpha", "Beta"],
        retries: "3",
        confirm: "Yes",
        note: "looks good",
      }),
    ).toEqual({
      mode: "safe",
      tags: ["a", "b"],
      retries: 3,
      confirm: true,
      note: "looks good",
    });

    // Also accepts raw const values directly.
    expect(
      form?.content({
        mode: "fast",
        tags: ["b"],
        confirm: "false",
      }),
    ).toEqual({
      mode: "fast",
      tags: ["b"],
      confirm: false,
    });

    // Missing required field yields undefined.
    expect(form?.content({ mode: "Fast deploy" })).toBeUndefined();
  });

  it("folds single-choice _other companions and splits attached-file notes cleanly", () => {
    const form = parseElicitationForm(
      {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "Choose strategy",
            oneOf: [
              { const: "1", title: "Canary" },
              { const: "2", title: "Blue/Green" },
            ],
          },
          q1_other: {
            type: "string",
            title: "Other",
            description: "Optional free-form answer",
          },
        },
      },
      "Question",
    );

    expect(form?.questions.map((q) => q.id)).toEqual(["q1"]);
    // Selected option + attached files preserves both choice and file note.
    expect(
      form?.content({
        q1: "Canary\n\nAttached files:\n- /Users/mikhail/Uploads/2026-12/shot.png",
      }),
    ).toEqual({
      q1: "1",
      q1_other: "Attached files:\n- /Users/mikhail/Uploads/2026-12/shot.png",
    });
    // Custom free-text goes to q1_other.
    expect(form?.content({ q1: "Rolling restart" })).toEqual({
      q1_other: "Rolling restart",
    });
  });

  it("declines unaskable schemas and enforces required fields in withRequiredFieldCheck", () => {
    expect(parseElicitationForm({ type: "object", properties: {} }, "Empty")).toBeUndefined();
    expect(
      parseElicitationForm(
        { type: "object", properties: { bad: { type: "object" } } },
        "Unsupported",
      ),
    ).toBeUndefined();

    const checked = withRequiredFieldCheck(
      {
        questions: [
          {
            id: "a",
            header: "A",
            question: "Pick A",
            options: [{ label: "One", description: "One" }],
            multiSelect: false,
          },
        ],
        respond: () => ({ action: "accept", content: {} }),
      },
      { type: "object", required: ["a"], properties: { a: { type: "string", enum: ["One"] } } },
    );
    expect(checked.respond({})).toEqual({ action: "cancel" });
    expect(checked.respond({ a: "One" })).toEqual({ action: "accept", content: {} });
  });
});
