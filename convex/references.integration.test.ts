// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// Reference integrity: R1-05 (vendor delete), R1-07 (expense delete cascades
// receipts), R1-08 (receipt attach only takes the caller's fresh uploads),
// R1-14 (vehicle delete clears shift and recurring refs through indexes).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { expectCode, setup, stubAuth } from "./test.helpers";

beforeEach(stubAuth);

const A = "user_a";
const B = "user_b";

describe("R1-05: deleting a charging vendor", () => {
  it("clears vendorId on the owner's expenses but keeps the rate snapshot", async () => {
    const { t, as } = setup();
    const a = as(A);
    const vendorId = await a.mutation(api.chargingVendors.add, {
      label: "Home",
      unitRateMinor: 25,
      unitRateUnit: "kwh",
    });
    const id = await a.mutation(api.expenses.add, {
      expenseType: "fuel_charging",
      amountMinor: 1000,
      date: "2026-01-10",
      vendorId,
      unitRateMinor: 25,
      unitRateUnit: "kwh",
    });
    await a.mutation(api.chargingVendors.remove, { id: vendorId });
    const exp = await t.run((ctx) => ctx.db.get(id));
    expect(exp?.vendorId).toBeUndefined();
    expect(exp?.unitRateMinor).toBe(25);
    expect(exp?.unitRateUnit).toBe("kwh");
  });

  it("an expense still carrying a deleted vendor id stays editable", async () => {
    const { t, as } = setup();
    const a = as(A);
    // A row left dangling before this fix: the vendor is gone, the id stays.
    const { id, vendorId } = await t.run(async (ctx) => {
      const vendorId = await ctx.db.insert("chargingVendors", {
        userId: A,
        label: "Old",
        unitRateMinor: 25,
        unitRateUnit: "kwh",
        createdAt: 0,
        updatedAt: 0,
      });
      const id = await ctx.db.insert("expenses", {
        userId: A,
        expenseType: "fuel_charging",
        amountMinor: 1000,
        date: "2026-01-10",
        vendorId,
        unitRateMinor: 25,
        unitRateUnit: "kwh",
        createdAt: 0,
        updatedAt: 0,
      });
      await ctx.db.delete(vendorId);
      return { id, vendorId };
    });
    // The expense form resends the vendor id it loaded.
    await a.mutation(api.expenses.update, {
      id,
      expenseType: "fuel_charging",
      amountMinor: 1200,
      date: "2026-01-10",
      vendorId,
      unitRateMinor: 25,
      unitRateUnit: "kwh",
    });
    const exp = await t.run((ctx) => ctx.db.get(id));
    expect(exp?.amountMinor).toBe(1200);
    expect(exp?.vendorId).toBeUndefined();
    expect(exp?.unitRateMinor).toBe(25);
  });

  it("a deleted vendor id the row doesn't carry is still NOT_FOUND", async () => {
    const { t, as } = setup();
    const a = as(A);
    const id = await a.mutation(api.expenses.add, {
      expenseType: "fuel_charging",
      amountMinor: 1000,
      date: "2026-01-10",
    });
    const gone = await t.run(async (ctx) => {
      const v = await ctx.db.insert("chargingVendors", {
        userId: A,
        label: "Gone",
        unitRateMinor: 1,
        unitRateUnit: "kwh",
        createdAt: 0,
        updatedAt: 0,
      });
      await ctx.db.delete(v);
      return v;
    });
    await expectCode(
      a.mutation(api.expenses.update, {
        id,
        expenseType: "fuel_charging",
        amountMinor: 1000,
        date: "2026-01-10",
        vendorId: gone,
      }),
      "NOT_FOUND",
    );
  });

  it("doesn't touch another user's expenses", async () => {
    const { t, as } = setup();
    const vendorId = await as(A).mutation(api.chargingVendors.add, {
      label: "Home",
      unitRateMinor: 25,
      unitRateUnit: "kwh",
    });
    // B's row pointing at A's vendor can only exist via direct db writes.
    const bExpense = await t.run((ctx) =>
      ctx.db.insert("expenses", {
        userId: B,
        expenseType: "fuel_charging",
        amountMinor: 1,
        date: "2026-01-10",
        vendorId,
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    await as(A).mutation(api.chargingVendors.remove, { id: vendorId });
    expect((await t.run((ctx) => ctx.db.get(bExpense)))?.vendorId).toBe(
      vendorId,
    );
  });
});

// Upload a blob as `userId`: generate an upload URL, then store the file.
async function upload(
  t: ReturnType<typeof setup>["t"],
  as: ReturnType<typeof setup>["as"],
  userId: string,
) {
  await as(userId).mutation(api.receipts.generateUploadUrl, {});
  return t.run((ctx) => ctx.storage.store(new Blob([`receipt of ${userId}`])));
}

async function addExpense(as: ReturnType<typeof setup>["as"], userId: string) {
  return as(userId).mutation(api.expenses.add, {
    expenseType: "parking",
    amountMinor: 100,
    date: "2026-01-10",
  });
}

describe("R1-07: deleting an expense removes its receipts", () => {
  it("deletes the receipt rows and their stored files", async () => {
    const { t, as } = setup();
    const expenseId = await addExpense(as, A);
    const storageId = await upload(t, as, A);
    const receiptId = await as(A).mutation(api.receipts.attach, {
      expenseId,
      storageId,
      mime: "image/png",
    });
    await as(A).mutation(api.expenses.remove, { id: expenseId });
    expect(await t.run((ctx) => ctx.db.get(receiptId))).toBeNull();
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).toBeNull();
  });
});

describe("R1-08: receipts.attach only takes the caller's own fresh upload", () => {
  it("attaches the caller's own upload", async () => {
    const { t, as } = setup();
    const expenseId = await addExpense(as, A);
    const storageId = await upload(t, as, A);
    await as(A).mutation(api.receipts.attach, {
      expenseId,
      storageId,
      mime: "image/png",
    });
    const receipts = await as(A).query(api.receipts.getForExpense, {
      expenseId,
    });
    expect(receipts).toHaveLength(1);
  });

  it("refuses a storage id that is already attached (another user's)", async () => {
    const { t, as } = setup();
    const aExpense = await addExpense(as, A);
    const aBlob = await upload(t, as, A);
    await as(A).mutation(api.receipts.attach, {
      expenseId: aExpense,
      storageId: aBlob,
      mime: "image/png",
    });
    const bExpense = await addExpense(as, B);
    await as(B).mutation(api.receipts.generateUploadUrl, {});
    await expectCode(
      as(B).mutation(api.receipts.attach, {
        expenseId: bExpense,
        storageId: aBlob,
        mime: "image/png",
      }),
      "INVALID_INPUT",
    );
  });

  it("refuses the caller's own upload attached twice", async () => {
    const { t, as } = setup();
    const e1 = await addExpense(as, A);
    const e2 = await addExpense(as, A);
    const blob = await upload(t, as, A);
    await as(A).mutation(api.receipts.generateUploadUrl, {});
    await as(A).mutation(api.receipts.attach, {
      expenseId: e1,
      storageId: blob,
      mime: "image/png",
    });
    await expectCode(
      as(A).mutation(api.receipts.attach, {
        expenseId: e2,
        storageId: blob,
        mime: "image/png",
      }),
      "INVALID_INPUT",
    );
  });

  it("refuses an unattached blob the caller never asked to upload", async () => {
    const { t, as } = setup();
    // Someone else's in-flight upload: stored, not yet attached.
    const foreign = await upload(t, as, A);
    const bExpense = await addExpense(as, B);
    await expectCode(
      as(B).mutation(api.receipts.attach, {
        expenseId: bExpense,
        storageId: foreign,
        mime: "image/png",
      }),
      "FORBIDDEN",
    );
  });

  it("two uploads in flight attach in either order", async () => {
    const { t, as } = setup();
    vi.useFakeTimers();
    // Move forward only: convex-test keeps _creationTime monotonic.
    const t0 = Date.now() + 60_000;
    try {
      const e1 = await addExpense(as, A);
      const e2 = await addExpense(as, A);
      vi.setSystemTime(t0);
      await as(A).mutation(api.receipts.generateUploadUrl, {}); // ticket 1
      vi.setSystemTime(t0 + 1000);
      const b1 = await t.run((ctx) => ctx.storage.store(new Blob(["one"])));
      vi.setSystemTime(t0 + 2000);
      await as(A).mutation(api.receipts.generateUploadUrl, {}); // ticket 2
      vi.setSystemTime(t0 + 3000);
      const b2 = await t.run((ctx) => ctx.storage.store(new Blob(["two"])));
      // The second upload finishes attaching first.
      await as(A).mutation(api.receipts.attach, {
        expenseId: e2,
        storageId: b2,
        mime: "image/png",
      });
      await as(A).mutation(api.receipts.attach, {
        expenseId: e1,
        storageId: b1,
        mime: "image/png",
      });
      const tickets = await t.run((ctx) =>
        ctx.db.query("uploadTickets").collect(),
      );
      expect(tickets).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a storage id that no longer exists is NOT_FOUND", async () => {
    const { t, as } = setup();
    const expenseId = await addExpense(as, A);
    const blob = await upload(t, as, A);
    await t.run((ctx) => ctx.storage.delete(blob));
    await expectCode(
      as(A).mutation(api.receipts.attach, {
        expenseId,
        storageId: blob as Id<"_storage">,
        mime: "image/png",
      }),
      "NOT_FOUND",
    );
  });
});

describe("R1-14: deleting a vehicle", () => {
  it("clears the vehicle from the owner's shifts and recurring expenses", async () => {
    const { t, as } = setup();
    const a = as(A);
    const vehicleId = await a.mutation(api.vehicles.add, {
      label: "Car",
      vehicleType: "EV",
      isDefault: true,
    });
    const shiftId = await a.mutation(api.shifts.add, {
      date: "2026-01-10",
      startMinutes: 60,
      endMinutes: 120,
      vehicleId,
    });
    const recurringId = await a.mutation(api.recurring.add, {
      expenseType: "insurance",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2099-01-01",
      vehicleId,
    });
    await a.mutation(api.vehicles.remove, { id: vehicleId });
    expect((await t.run((ctx) => ctx.db.get(shiftId)))?.vehicleId).toBe(
      undefined,
    );
    expect((await t.run((ctx) => ctx.db.get(recurringId)))?.vehicleId).toBe(
      undefined,
    );
  });

  it("reads shifts and recurring expenses through the by_vehicle index", async () => {
    // vehicles.remove used to scan every user's shifts and recurring
    // expenses; it now reads these indexes (a full-table scan past the read
    // limit is too slow to reproduce here, so this pins the indexes exist).
    const { t } = setup();
    await t.run(async (ctx) => {
      await ctx.db
        .query("shifts")
        .withIndex("by_vehicle", (q) => q.eq("vehicleId", undefined))
        .first();
      await ctx.db
        .query("recurringExpenses")
        .withIndex("by_vehicle", (q) => q.eq("vehicleId", undefined))
        .first();
    });
  });
});
