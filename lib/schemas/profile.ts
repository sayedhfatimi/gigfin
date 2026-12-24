import { z } from "zod";
import {
  ODOMETER_UNITS,
  TAX_JURISDICTIONS,
  UNIT_SYSTEMS,
  VOLUME_UNITS,
} from "../../convex/lib/constants";
import { currencyCode } from "./common";

// Profile settings contract (R1-09: the currency must be ISO 4217). Every
// field is optional because settings are patch-merged.
export const profileSettingsFields = {
  currency: currencyCode.optional(),
  unitSystem: z.enum(UNIT_SYSTEMS).optional(),
  volumeUnit: z.enum(VOLUME_UNITS).optional(),
  odometerUnit: z.enum(ODOMETER_UNITS).optional(),
  taxJurisdiction: z.enum(TAX_JURISDICTIONS).optional(),
};

export const profileSettingsSchema = z.object(profileSettingsFields);
