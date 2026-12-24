import { describe, expect, it } from "vitest";
import {
  computeTaxableProfit,
  estimateTax,
  mileageAllowance,
  mileageAllowanceMinor,
  taxYearLabel,
} from "./tax";

describe("estimateTax — UK", () => {
  it("taxes basic-rate profit with income tax + Class 4 NIC", () => {
    // £30,000 profit: income tax (30000-12570)*20% = £3,486;
    // NIC (30000-12570)*6% = £1,045.80
    const e = estimateTax("UK", 3_000_000);
    expect(e.incomeTaxMinor).toBe(348_600);
    expect(e.secondaryTaxMinor).toBe(104_580);
    expect(e.totalTaxMinor).toBe(453_180);
    expect(e.secondaryLabel).toBe("National Insurance");
  });

  it("charges nothing below the personal allowance", () => {
    const e = estimateTax("UK", 1_000_000); // £10,000
    expect(e.incomeTaxMinor).toBe(0);
    expect(e.secondaryTaxMinor).toBe(0);
    expect(e.totalTaxMinor).toBe(0);
  });

  it("applies higher-rate band above £50,270", () => {
    // £60,000: taxable 47,430 → 37,700@20% + 9,730@40% = £11,432
    // NIC: 37,700@6% + 9,730@2% = £2,456.60
    const e = estimateTax("UK", 6_000_000);
    expect(e.incomeTaxMinor).toBe(1_143_200);
    expect(e.secondaryTaxMinor).toBe(245_660);
  });

  it("starts the 45% band at £125,140 of taxable income (£150k profit)", () => {
    // No allowance left: 37,700@20% + 87,440@40% + 24,860@45%
    // = 7,540 + 34,976 + 11,187 = £53,703
    const e = estimateTax("UK", 15_000_000);
    expect(e.incomeTaxMinor).toBe(5_370_300);
  });

  it("keeps tapered-allowance income in the 40% band (£120k profit)", () => {
    // Allowance 12,570 - (20,000 / 2) = 2,570; taxable 117,430:
    // 37,700@20% + 79,730@40% = 7,540 + 31,892 = £39,432
    const e = estimateTax("UK", 12_000_000);
    expect(e.incomeTaxMinor).toBe(3_943_200);
  });

  it("never reports a negative effective rate at zero profit", () => {
    const e = estimateTax("UK", 0);
    expect(e.totalTaxMinor).toBe(0);
    expect(e.effectiveRate).toBe(0);
  });
});

describe("estimateTax — US", () => {
  it("includes self-employment tax", () => {
    const e = estimateTax("US", 5_000_000, 2024); // $50,000
    expect(e.secondaryLabel).toBe("Self-employment tax");
    // SE tax = 50000*0.9235*0.153 = $7,064.78 → 706478 minor
    expect(e.secondaryTaxMinor).toBe(706_478);
    expect(e.incomeTaxMinor).toBeGreaterThan(0);
    expect(e.totalTaxMinor).toBe(e.incomeTaxMinor + e.secondaryTaxMinor);
  });

  it("takes the 20% QBI deduction below the threshold (2024, $50k)", () => {
    // AGI 50,000 - 3,532.39 = 46,467.61; before QBI 46,467.61 - 14,600
    // = 31,867.61; QBI 20% x 31,867.61 = 6,373.52; taxable 25,494.09:
    // 11,600@10% + 13,894.09@12% = $2,827.29
    const e = estimateTax("US", 5_000_000, 2024);
    expect(e.qbiDeductionMinor).toBe(637_352);
    expect(e.incomeTaxMinor).toBe(282_729);
    expect(e.notes).toEqual([]);
  });

  it("charges no SE tax when net earnings are under $400", () => {
    // $300 profit: 300 x 92.35% = 277.05 < 400 (Schedule SE line 4c)
    const e = estimateTax("US", 30_000, 2024);
    expect(e.secondaryTaxMinor).toBe(0);
    expect(e.totalTaxMinor).toBe(0);
    // $500 profit: 461.75 >= 400, so 461.75 x 15.3% = $70.65
    expect(estimateTax("US", 50_000, 2024).secondaryTaxMinor).toBe(7_065);
  });

  it("adds 0.9% Additional Medicare tax over $200,000 (2024, $300k)", () => {
    // SE income 277,050; (277,050 - 200,000) x 0.9% = $693.45
    const e = estimateTax("US", 30_000_000, 2024);
    expect(e.additionalMedicareMinor).toBe(69_345);
    // SS capped at 168,600: 20,906.40 + 277,050 x 2.9% = 28,940.85
    expect(e.secondaryTaxMinor).toBe(2_894_085);
    expect(e.totalTaxMinor).toBe(
      e.incomeTaxMinor + e.secondaryTaxMinor + e.additionalMedicareMinor,
    );
  });

  it("phases QBI out to nothing above the band (2024, $300k)", () => {
    // Before QBI: 300,000 - 14,470.43 - 14,600 = 270,929.58, above the
    // 191,950 + 50,000 band, so no deduction with no W-2 wages or property.
    // 55,678.50 + 35% x (270,929.58 - 243,725) = $65,200.10
    const e = estimateTax("US", 30_000_000, 2024);
    expect(e.qbiDeductionMinor).toBe(0);
    expect(e.incomeTaxMinor).toBe(6_520_010);
    expect(e.notes.join(" ")).toMatch(
      /above the \$191,950 threshold .*assumes no W-2 wages or qualified property/,
    );
  });

  it("phases QBI in across the 2024 band ($50,000 wide)", () => {
    // $230,000: AGI 216,466.93, before QBI 201,866.93; ratio
    // 9,916.93 / 50,000 = 0.1983; 20% x 216,466.93 x 0.8017 = $34,706.64
    const e = estimateTax("US", 23_000_000, 2024);
    expect(e.qbiDeductionMinor).toBe(3_470_664);
    expect(e.incomeTaxMinor).toBe(3_316_097);
  });

  it("uses the requested year's own rates", () => {
    // $40,000 in 2026: SE 36,940 x 15.3% = 5,651.82; AGI 37,174.09;
    // before QBI 21,074.09; QBI 4,214.82; taxable 16,859.27:
    // 1,240 + 12% x 4,459.27 = $1,775.11
    const e26 = estimateTax("US", 4_000_000, 2026);
    expect(e26.taxYear).toBe("2026");
    expect(e26.ratesTaxYear).toBe("2026");
    expect(e26.secondaryTaxMinor).toBe(565_182);
    expect(e26.incomeTaxMinor).toBe(177_511);
    // Same profit in 2025: before QBI 37,174.09 - 15,750 = 21,424.09;
    // QBI 4,284.82; taxable 17,139.27: 1,192.50 + 12% x 5,214.27 = $1,818.21
    expect(estimateTax("US", 4_000_000, 2025).incomeTaxMinor).toBe(181_821);
  });

  it("has no QBI cliff at the 2026 threshold", () => {
    // $232,400: before QBI 201,748.99, just under 201,750 (full 20%).
    // $232,500: before QBI 201,847.65, just over (ratio 0.0013).
    const below = estimateTax("US", 23_240_000, 2026);
    const above = estimateTax("US", 23_250_000, 2026);
    expect(below.qbiDeductionMinor).toBe(4_034_980);
    expect(above.qbiDeductionMinor).toBe(4_036_953);
    expect(below.notes).toEqual([]);
    // $100 more profit at ~32% income tax + SE + Medicare: about $22 more.
    const jump = above.totalTaxMinor - below.totalTaxMinor;
    expect(jump).toBe(2_245);
    expect(jump).toBeLessThan(100 * 100 * 0.5);
  });

  it("phases QBI in across the 2026 band ($75,000 wide)", () => {
    // $270,000: before QBI 238,845.50; ratio 37,095.50 / 75,000 = 0.4946;
    // 20% x AGI 254,945.50 x 0.5054 = $25,769.55
    const e = estimateTax("US", 27_000_000, 2026);
    expect(e.qbiDeductionMinor).toBe(2_576_955);
    expect(e.incomeTaxMinor).toBe(4_464_030);
    expect(e.notes.join(" ")).toMatch(/assumes no W-2 wages/);
  });

  it("keeps the $400 minimum as the floor at the top of the 2026 band", () => {
    // Near the top 20% x AGI x (1 - ratio) falls under $400; the floor holds,
    // so leaving the band (ratio 1) changes nothing.
    const inside = estimateTax("US", 30_840_000, 2026); // before 276,731.29
    const outside = estimateTax("US", 30_850_000, 2026); // before 276,829.95
    expect(inside.qbiDeductionMinor).toBe(40_000);
    expect(outside.qbiDeductionMinor).toBe(40_000);
    expect(outside.incomeTaxMinor).toBe(6_551_973);
    expect(outside.totalTaxMinor - inside.totalTaxMinor).toBe(3_804);
  });

  it("applies the $400 minimum QBI deduction from 2026", () => {
    // $18,000 in 2026: SE 2,543.32; AGI 16,728.34; before QBI 628.34;
    // 20% = 125.67 < 400 and QBI >= 1,000, so 400; taxable 228.34 → $22.83
    const e = estimateTax("US", 1_800_000, 2026);
    expect(e.qbiDeductionMinor).toBe(40_000);
    expect(e.incomeTaxMinor).toBe(2_283);
    // 2025 has no minimum: before QBI 978.34, QBI 195.67, tax $78.27
    const e25 = estimateTax("US", 1_800_000, 2025);
    expect(e25.qbiDeductionMinor).toBe(19_567);
    expect(e25.incomeTaxMinor).toBe(7_827);
  });

  it("falls back to the nearest table with a 'rates as of' note", () => {
    const later = estimateTax("US", 5_000_000, 2031);
    expect(later.taxYear).toBe("2031");
    expect(later.ratesTaxYear).toBe("2027");
    expect(later.notes).toContain(
      "Rates as of 2027: GigFin has no 2031 rates yet.",
    );
    const earlier = estimateTax("US", 5_000_000, 2020);
    expect(earlier.ratesTaxYear).toBe("2024");
    expect(earlier.notes).toContain(
      "Rates as of 2024: GigFin has no 2020 rates.",
    );
  });
});

describe("estimateTax — UK by tax year", () => {
  it("uses the 9% Class 4 main rate in 2023/24 and 6% from 2024/25", () => {
    // £30,000: 17,430 above the lower profits limit
    expect(estimateTax("UK", 3_000_000, 2023).secondaryTaxMinor).toBe(156_870);
    expect(estimateTax("UK", 3_000_000, 2024).secondaryTaxMinor).toBe(104_580);
  });

  it("notes 2023/24 Class 2 NIC only above the £12,570 lower profits threshold", () => {
    // Profits from the small profits threshold up to and including the Class 2
    // lower profits threshold (£12,570 for 2023/24, SI 2023/236 reg. 3(b))
    // were treated as paid (SSCBA 1992 s11(5A)); none was due.
    const note =
      "Class 2 National Insurance (£3.45 a week in 2023/24) is not included.";
    expect(estimateTax("UK", 3_000_000, 2023).notes).toContain(note);
    expect(estimateTax("UK", 1_257_001, 2023).notes).toContain(note);
    expect(estimateTax("UK", 1_257_000, 2023).notes).toEqual([]);
    expect(estimateTax("UK", 1_256_999, 2023).notes).toEqual([]);
    expect(estimateTax("UK", 672_500, 2023).notes).toEqual([]);
    expect(estimateTax("UK", 3_000_000, 2024).notes).toEqual([]);
  });

  it("notes when a UK tax year has no table", () => {
    const e = estimateTax("UK", 3_000_000, 2027);
    expect(e.taxYear).toBe("2027/28");
    expect(e.ratesTaxYear).toBe("2026/27");
    expect(e.notes).toContain(
      "Rates as of 2026/27: GigFin has no 2027/28 rates yet.",
    );
    expect(estimateTax("UK", 3_000_000, 2026).notes).toEqual([]);
  });
});

describe("mileageAllowanceMinor", () => {
  it("applies UK tiered rates: 45p before 2026/27", () => {
    // 12,000 miles: 10,000@45p + 2,000@25p = £5,000
    expect(mileageAllowanceMinor("UK", 12_000, 2025)).toBe(500_000);
    expect(mileageAllowanceMinor("UK", 5_000, 2024)).toBe(225_000);
  });

  it("applies the 55p UK rate from 2026/27", () => {
    // HMRC's own example: 11,000 miles = 10,000@55p + 1,000@25p = £5,750
    expect(mileageAllowanceMinor("UK", 11_000, 2026)).toBe(575_000);
  });

  it("applies each year's US IRS rate", () => {
    expect(mileageAllowanceMinor("US", 1_000, 2024)).toBe(67_000);
    expect(mileageAllowanceMinor("US", 1_000, 2025)).toBe(70_000);
  });

  it("splits US 2026 miles at 1 July (72.5¢ then 76¢)", () => {
    const miles = [
      { date: "2026-03-01", miles: 1_000 },
      { date: "2026-06-30", miles: 10 },
      { date: "2026-07-01", miles: 1_000 },
    ];
    expect(mileageAllowanceMinor("US", miles, 2026)).toBe(149_225);
  });

  it("notes when the IRS rate for a date is not known yet", () => {
    const a = mileageAllowance(
      "US",
      [{ date: "2027-02-01", miles: 100 }],
      2027,
    );
    expect(a.allowanceMinor).toBe(7_600);
    expect(a.notes).toContain(
      "Mileage rate as of 2026 (76¢ a mile): GigFin has no 2027 IRS rate yet.",
    );
    const b = mileageAllowance(
      "US",
      [{ date: "2026-02-01", miles: 100 }],
      2026,
    );
    expect(b.notes).toEqual([]);
  });

  it("caps the UK 10,000-mile tier across the whole tax year", () => {
    const miles = [
      { date: "2026-05-01", miles: 6_000 },
      { date: "2026-09-01", miles: 6_000 },
    ];
    // 10,000@55p + 2,000@25p = £6,000
    expect(mileageAllowanceMinor("UK", miles, 2026)).toBe(600_000);
  });

  it("returns zero for no miles", () => {
    expect(mileageAllowanceMinor("UK", 0, 2026)).toBe(0);
    expect(mileageAllowanceMinor("US", [], 2026)).toBe(0);
  });
});

describe("computeTaxableProfit", () => {
  // The dataset behind the audited 2026 PDF report.
  const pdfCategories = [
    { expenseType: "insurance", amountMinor: 202_130 },
    { expenseType: "fuel_charging", amountMinor: 116_219 },
    { expenseType: "finance", amountMinor: 98_972 },
    { expenseType: "phone", amountMinor: 41_422 },
    { expenseType: "tyres", amountMinor: 40_600 },
    { expenseType: "fines", amountMinor: 16_000 },
    { expenseType: "mot", amountMinor: 5_485 },
    { expenseType: "platform_fees", amountMinor: 3_994 },
    { expenseType: "cleaning", amountMinor: 2_000 },
  ];

  it("excludes fines and uses actual vehicle costs when they beat mileage", () => {
    const bd = computeTaxableProfit({
      jurisdiction: "UK",
      taxYear: 2025,
      incomeMinor: 740_468,
      byCategory: pdfCategories,
      miles: 5_635,
    });
    expect(bd.grossExpenseMinor).toBe(526_822);
    expect(bd.nonDeductibleMinor).toBe(16_000);
    expect(bd.vehicleActualMinor).toBe(463_406);
    expect(bd.mileageAllowanceMinor).toBe(253_575); // 5,635 mi @ 45p
    expect(bd.vehicleMethod).toBe("actual");
    expect(bd.vehicleDeductionMinor).toBe(463_406);
    expect(bd.allowableExpenseMinor).toBe(510_822);
    expect(bd.taxableProfitMinor).toBe(229_646);
  });

  it("swaps to the mileage allowance when it beats actual vehicle costs", () => {
    const bd = computeTaxableProfit({
      jurisdiction: "UK",
      taxYear: 2025,
      incomeMinor: 5_000_000,
      byCategory: [
        { expenseType: "fuel_charging", amountMinor: 50_000 },
        { expenseType: "phone", amountMinor: 10_000 },
      ],
      miles: 12_000, // 10,000@45p + 2,000@25p = £5,000 = 500,000 minor
    });
    expect(bd.vehicleActualMinor).toBe(50_000);
    expect(bd.mileageAllowanceMinor).toBe(500_000);
    expect(bd.vehicleMethod).toBe("mileage");
    expect(bd.vehicleDeductionMinor).toBe(500_000);
    // other deductible (phone 10,000) + mileage 500,000
    expect(bd.allowableExpenseMinor).toBe(510_000);
    expect(bd.taxableProfitMinor).toBe(4_490_000);
    expect(bd.businessMiles).toBe(12_000);
  });

  it("takes dated miles and reports the mileage notes", () => {
    const bd = computeTaxableProfit({
      jurisdiction: "US",
      taxYear: 2027,
      incomeMinor: 5_000_000,
      byCategory: [],
      miles: [
        { date: "2027-01-10", miles: 600 },
        { date: "2027-03-10", miles: 400 },
      ],
    });
    expect(bd.businessMiles).toBe(1_000);
    expect(bd.mileageAllowanceMinor).toBe(76_000);
    expect(bd.vehicleMethod).toBe("mileage");
    expect(bd.mileageNotes).toHaveLength(1);
  });

  it("counts negative distances as no miles, as the allowance does", () => {
    const bd = computeTaxableProfit({
      jurisdiction: "UK",
      taxYear: 2026,
      incomeMinor: 0,
      byCategory: [],
      miles: [
        { date: "2026-05-01", miles: 100 },
        { date: "2026-05-02", miles: -40 },
      ],
    });
    expect(bd.businessMiles).toBe(100);
    expect(bd.mileageAllowanceMinor).toBe(5_500);
  });

  it("never returns a negative taxable profit", () => {
    const bd = computeTaxableProfit({
      jurisdiction: "UK",
      incomeMinor: 10_000,
      byCategory: [{ expenseType: "insurance", amountMinor: 50_000 }],
      miles: 0,
    });
    expect(bd.taxableProfitMinor).toBe(0);
  });
});

describe("taxYearLabel", () => {
  it("names a UK tax year by the year it starts in", () => {
    expect(taxYearLabel("UK", 2026)).toBe("2026/27");
    expect(taxYearLabel("UK", 2025)).toBe("2025/26");
  });

  it("uses the calendar year itself for the US", () => {
    expect(taxYearLabel("US", 2026)).toBe("2026");
  });
});

describe("estimateTax — tax-year label", () => {
  it("labels the estimate with the requested tax year", () => {
    expect(estimateTax("UK", 3_000_000, 2026).taxYear).toBe("2026/27");
    expect(estimateTax("US", 3_000_000, 2026).taxYear).toBe("2026");
  });

  it("uses the latest table when no year is supplied", () => {
    const e = estimateTax("UK", 3_000_000);
    expect(e.taxYear).toBe("2026/27");
    expect(e.ratesTaxYear).toBe("2026/27");
  });
});
