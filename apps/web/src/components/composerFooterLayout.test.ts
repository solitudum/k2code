import { describe, expect, it } from "vite-plus/test";
import { resolveRestingComposerControlsLayout } from "./composerFooterLayout";

describe("progressive composer controls", () => {
  const measurement = {
    gap: 4,
    naturalFixedWidth: 140,
    minimumFixedWidth: 80,
    blockWidths: [80, 140],
    iconOnlyBlockWidths: [40, 60],
    overflowWidth: 24,
  };

  it("settles through fractional label-width changes at each threshold", () => {
    for (const hostWidth of [368, 288, 248]) {
      let previous = resolveRestingComposerControlsLayout({ ...measurement, hostWidth });
      for (let index = 0; index < 10; index += 1) {
        const next = resolveRestingComposerControlsLayout({
          ...measurement,
          hostWidth,
          previous,
          naturalFixedWidth: 140 + (index % 2) * 0.5,
        });
        if (index > 1) expect(next).toEqual(previous);
        previous = next;
      }
    }
  });

  it("degrades quota and effort before crowding the model picker, and settles cleanly", () => {
    const withQuotaAndEffort = {
      gap: 2,
      naturalFixedWidth: 220,
      readableFixedWidth: 180,
      minimumFixedWidth: 96,
      compactEffortDelta: 24,
      quotaWidths: { full: 170, compact: 60 },
      blockWidths: [],
      iconOnlyBlockWidths: [],
      overflowWidth: 26,
    };

    expect(
      resolveRestingComposerControlsLayout({ ...withQuotaAndEffort, hostWidth: 420 }),
    ).toMatchObject({ quotaMode: "full", compactEffort: false, visible: true });
    expect(
      resolveRestingComposerControlsLayout({ ...withQuotaAndEffort, hostWidth: 300 }),
    ).toMatchObject({ quotaMode: "compact", compactEffort: false, visible: true });
    expect(
      resolveRestingComposerControlsLayout({ ...withQuotaAndEffort, hostWidth: 200 }),
    ).toMatchObject({ quotaMode: "hidden", compactEffort: false, visible: true });
    expect(
      resolveRestingComposerControlsLayout({ ...withQuotaAndEffort, hostWidth: 165 }),
    ).toMatchObject({ quotaMode: "hidden", compactEffort: true, visible: true });

    for (const hostWidth of [392, 242, 180]) {
      let previous = resolveRestingComposerControlsLayout({ ...withQuotaAndEffort, hostWidth });
      for (let index = 0; index < 10; index += 1) {
        const next = resolveRestingComposerControlsLayout({
          ...withQuotaAndEffort,
          hostWidth,
          previous,
          naturalFixedWidth: 220 + (index % 2) * 0.5,
          readableFixedWidth: 180 + (index % 2) * 0.5,
        });
        if (index > 1) expect(next).toEqual(previous);
        previous = next;
      }
    }
  });
});
