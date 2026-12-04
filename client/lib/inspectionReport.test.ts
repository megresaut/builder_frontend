import { describe, expect, it } from "vitest";
import { buildReportGroups, checklistJsonToNodes } from "./inspectionReport";

const checklist = {
  sections: [
    { id: "ext", title: "Exterior", items: [{ id: "roof", text: "Roof" }] },
    {
      id: "int",
      title: "Interior",
      items: [{ id: "kitchen", text: "Kitchen", items: [{ id: "pantry", text: "Pantry" }] }],
    },
  ],
};

const photo = (id: string, sectionNodeId: string) => ({
  id,
  sectionNodeId,
  url: `/u/${id}.jpg`,
  uploadedAt: "2026-12-01T10:00:00Z",
});

describe("buildReportGroups", () => {
  it("groups item-level photos under their top-level section with an item path", () => {
    const groups = buildReportGroups(checklistJsonToNodes(checklist), [
      photo("1", "pantry"),
      photo("2", "roof"),
      photo("3", "int"),
    ]);
    expect(groups.map((g) => g.title)).toEqual(["Exterior", "Interior"]);
    expect(groups[0].photos[0].subsection).toBe("Roof");
    expect(groups[1].photos.map((p) => p.subsection)).toEqual(["Kitchen › Pantry", ""]);
  });

  it("handles photo-only and orphaned photos", () => {
    const groups = buildReportGroups([], [photo("1", "general"), photo("2", "deleted-node")]);
    expect(groups.map((g) => g.title)).toEqual(["General", "Other photos"]);
  });
});
