export * from "./budget";
export * from "./transaction";
export * from "./coach";
export * from "./notifications";

import { z } from "zod";

/** Email validation shared by the login form and invite flows. */
export const emailSchema = z.string().trim().toLowerCase().email().max(255);
