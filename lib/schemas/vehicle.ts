import { z } from "zod";
import { VEHICLE_TYPES } from "../../convex/lib/constants";

// Vehicle input contract: labels are bounded like charging vendor labels.
export const vehicleFields = {
  label: z.string().trim().min(1, "Enter a label").max(80),
  vehicleType: z.enum(VEHICLE_TYPES),
  isDefault: z.boolean(),
};

export const vehicleSchema = z.object(vehicleFields);
