import { z } from "zod";
import { UNIT_RATE_UNITS } from "../../convex/lib/constants";
import { minorUnits } from "./common";

// Charging / fuel vendor input contract (R1-09). The unit rate is integer minor
// units per unit, like every other money field.
export const chargingVendorFields = {
  label: z.string().trim().min(1, "Enter a label").max(80),
  unitRateMinor: minorUnits,
  unitRateUnit: z.enum(UNIT_RATE_UNITS),
};

export const chargingVendorSchema = z.object(chargingVendorFields);
